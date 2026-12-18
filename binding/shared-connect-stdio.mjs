#!/usr/bin/env node
// shared-connect over stdio (dev only): one side of the ceremony, run by this
// library's flow machine, carrying TSP 1.0 frames as base64 lines on stdin and
// stdout instead of a mediator socket. A test harness in another implementation
// (Keyring's jest rungs, November 2026) drives it in process, without a network:
// the harness hands each frame its relay would deliver, and sends on what comes back.
//
//   node binding/shared-connect-stdio.mjs inviter   <relay-did> [--name Anton] [--did peer2|peer4] [--no-assertion]
//   node binding/shared-connect-stdio.mjs responder <relay-did> [--name Bea]   [--did peer2|peer4] [--no-assertion] [--propose 0.1|0.2]
//   (--propose: the version of vrc/relationships/propose the responder proposes in, 0.1 by default; the inviter
//   answers in the version it is asked in, and answers a proposal on a spent handle with a decline)
//
// One JSON object per line in, one per line out, in order:
//   inviter:   out {ready, did, link} first; in {frame} -> out {frames, log}
//   responder: in {link} -> out {did}; in {greet} -> out {frames: [XRFI]};
//              in {propose} -> out {frames}; in {frame} -> out {frames, log}
//   both:      in {state} -> out {complete, declined, failure, theirCredential}
//              in {advance: <seconds>} -> out {now}: moves this process's clock (tests of the expiry)
// A line that is not a JSON object is answered {error} and the next line is read as usual.
// The inviter accepts every proposal it can (the person's confirmation is a dev "yes"). Who sent a frame
// and whether it is taken (a first contact only while the link lives, a short-form did:peer:4 against the
// long forms of frames that opened) is the library's decision (sharedConnectCarriage.CarriageGate), the
// same one every other adapter asks; this side only packs, unpacks and answers.
import { createInterface } from "node:readline";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { pack as tspPack, packAccept, packInvite, unpack as tspUnpack, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { sharedConnect as sc, sharedConnectFlow as fl, sharedConnectCarriage as cc } from "../lib/dist/index.js";
import { hkdf, rand, b64uOf } from "../lib/dist/crypto.js";

const [role, relay] = process.argv.slice(2);
const args = process.argv.slice(4);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
if (!["inviter", "responder"].includes(role) || !relay) { console.error("usage: shared-connect-stdio.mjs inviter|responder <relay-did>"); process.exit(2); }
const NAME = opt("--name", role === "inviter" ? "Anton" : "Bea");
const METHOD = opt("--did", "peer2");
const PROPOSE = opt("--propose", "0.1");
if (!["0.1", "0.2"].includes(PROPOSE)) { console.error("--propose: 0.1 or 0.2"); process.exit(2); }
if (!["peer2", "peer4"].includes(METHOD)) { console.error("--did: peer2 or peer4"); process.exit(2); }
let offsetMs = 0;
const now = () => Date.now() + offsetMs;
const ENVELOPE = "https://trusttasks.org/binding/tsp/0.1/envelope";
const te = new TextEncoder(), td = new TextDecoder();
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const b64 = (u8) => Buffer.from(u8).toString("base64");
const newId = () => b64uOf(rand(16));

const msgSeed = rand(32), pairSeed = rand(32);
const party = await sc.partyFromSeeds(msgSeed, pairSeed, [{ kind: "tsp-mediator", address: relay }], NAME, METHOD, { assertion: !args.includes("--no-assertion") });
const edSecret = await hkdf(msgSeed, "shared-connect/messaging/ed25519");
const xSecret = await hkdf(msgSeed, "shared-connect/messaging/x25519");
if (Buffer.compare(ed25519.getPublicKey(edSecret), party.peer.ed) !== 0 || Buffer.compare(x25519.getPublicKey(xSecret), party.peer.x) !== 0) throw new Error("key derivation mismatch");
const myDid = party.messaging.did;

let flow = null, peer = null, form = "envelope";
// the library decides who sent a frame and whether it is taken (lib shared-connect-carriage.ts); this side carries
let gate = null;
const log = [];
const say = (s) => log.push(s);
const packDoc = async (doc) => (await tspPack(te.encode(JSON.stringify(form === "envelope" ? { type: ENVELOPE, document: doc } : doc)), myDid, peer.did, { senderSigningKey: edSecret, receiverEncryptionKey: peer.x })).bytes;

async function framesOf (r) {
  for (const e of r.events) say(`${e.kind}${e.type ? " " + e.type.replace("https://trusttasks.org/spec/", "") : ""}${e.why ? " (" + e.why + ")" : ""}${e.reason ? " (" + e.reason + ")" : ""}${e.code ? " " + e.code + " on " + e.step + (e.message ? ": " + e.message : "") : ""}`);
  const frames = [];
  for (const d of r.send) { frames.push(b64(await packDoc(d))); say(`sent ${d.type.replace("https://trusttasks.org/spec/", "")} ${d.ceremony?.step ?? ""}`); }
  if (role === "inviter" && flow.pending) {
    say(`dev: accepting the proposal from ${flow.pending.name ?? "(no name)"}`);
    frames.push(...(await framesOf(await flow.accept(now(), "displayed"))));
  }
  return frames;
}

async function onFrame (bytes) {
  let sender = "unknown";
  try { sender = decodeEnvelope(bytes).envelope.sender; } catch (e) { say(`unreadable frame: ${e?.message ?? e}`); return []; }
  if (!gate) { say("no enactment yet"); return []; }
  const read = await gate.sender(sender);
  if (!read.ok) { say(`sender ${String(sender).slice(0, 40)}: ${read.reason}`); return []; }
  const p = read.peer;
  let got;
  try { got = await tspUnpack(bytes, { receiverDecryptionKey: xSecret, senderSigningKey: p.ed }); } catch (e) { say(`frame does not open: ${e?.message ?? e}`); return []; }
  if (!sc.sameVid(got.receiver, myDid)) { say("frame not for me"); return []; }
  if (got.messageType === "control") {
    const kind = got.control?.controlType ?? "unknown";
    say(`control ${kind}`);
    const taken = gate.opened(p, String(kind).toLowerCase().includes("invite") ? "invite" : "control");
    if (!taken.ok) { say(taken.reason === "after-expiry" ? "invite from a new sender after the link expired; dropped" : `control dropped: ${taken.reason}`); return []; }
    if (role === "inviter" && taken.answer) {
      peer = p;
      return [b64((await packAccept(got.threadDigest, myDid, p.did, { senderSigningKey: edSecret, receiverEncryptionKey: p.x })).bytes)];
    }
    return [];
  }
  if (got.messageType !== "direct") { say(`${got.messageType} frame not handled`); return []; }
  const taken = gate.opened(p, "direct");
  if (!taken.ok) { say(`document dropped: ${taken.reason}`); return []; }
  let body; try { body = JSON.parse(td.decode(got.payload)); } catch { say("payload not JSON"); return []; }
  form = body?.type === ENVELOPE && body.document ? "envelope" : "bare";
  const doc = form === "envelope" ? body.document : body;
  say(`received ${String(doc.type).replace("https://trusttasks.org/spec/", "")} ${doc.ceremony?.step ?? ""}`);
  if (role === "inviter") peer = p;
  const r = await flow.receive(doc, p.did, gate.now());
  // the sender is recorded only if the flow machine took the document
  gate.took(p, r);
  return framesOf(r);
}

if (role === "inviter") {
  const id = sc.challengeOf16(rand(16));
  const exp = Math.floor(now() / 1000) + 600;
  gate = new cc.CarriageGate({ role: "inviter", exp, now });
  flow = new fl.Inviter(party, { id, exp }, { newId });
  out({ ready: true, did: myDid, link: await sc.sharedConnectLink({ from: myDid, id, exp, label: NAME }) });
}

let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  queue = queue.then(async () => {
    log.length = 0;
    try {
      const m = JSON.parse(line);
      if (!m || typeof m !== "object") throw new Error("not a JSON object");
      if (m.frame) out({ frames: await onFrame(new Uint8Array(Buffer.from(m.frame, "base64"))), log: [...log] });
      else if (m.link) {
        const read = await sc.readSharedConnectLink(m.link, Math.floor(now() / 1000));
        if (!read.ok) { out({ error: `link refused: ${read.reason}` }); return; }
        peer = read.link.from;
        gate = new cc.CarriageGate({ role: "responder", exp: read.link.exp, counterpart: peer.did, now });
        flow = new fl.Responder(party, read.link, sc.challengeOf16(rand(16)), "scan", { newId, proposeVersion: PROPOSE });
        out({ did: myDid, label: read.link.label ?? null });
      } else if (m.greet) out({ frames: [b64((await packInvite(myDid, peer.did, { senderSigningKey: edSecret, receiverEncryptionKey: peer.x })).bytes)] });
      else if (m.propose) out({ frames: await framesOf(await flow.start(now())), log: [...log] });
      else if (typeof m.advance === "number") { offsetMs += m.advance * 1000; out({ now: now() }); }
      else if (m.state) out({ complete: flow.complete, declined: flow.declined, failure: flow.failure, theirPair: flow.theirPair, theirCredential: flow.snapshot().issueTheirs?.payload?.vrc ?? null });
      else out({ error: "unknown command" });
    } catch (e) { out({ error: String(e?.stack ?? e) }); }
  });
});
