// shared-connect-stdio.mjs, driven as a foreign test harness drives it: one JSON line in, one out.
// The regular exchange between two stdio sides; a responder that switches to the short form of its
// did:peer:4 after its introduction; the first-contact cutoff at the link's expiry; a malformed line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { packInvite, pack as tspPack, unpack as tspUnpack, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { sharedConnect as sc, sharedConnectFlow as fl } from "../../lib/dist/index.js";
import { hkdf, rand, b64uOf } from "../../lib/dist/crypto.js";

const SCRIPT = fileURLToPath(new URL("../shared-connect-stdio.mjs", import.meta.url));
const RELAY = "did:web:relay.example.org";
const ENVELOPE = "https://trusttasks.org/binding/tsp/0.1/envelope";
const te = new TextEncoder(), td = new TextDecoder();
const b64 = (u8) => Buffer.from(u8).toString("base64");
const bytes = (s) => new Uint8Array(Buffer.from(s, "base64"));

function side (role, ...args) {
  const child = spawn(process.execPath, [SCRIPT, role, RELAY, ...args], { stdio: ["pipe", "pipe", "pipe"] });
  const waiting = [], early = [], log = [];
  let stderr = "", ended = null;
  child.stderr.on("data", (d) => (stderr += d));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const v = JSON.parse(line);
    if (Array.isArray(v.log)) log.push(...v.log);
    const w = waiting.shift(); if (w) w.resolve(v); else early.push(v);
  });
  // a process that ends (a start that fails, a crash, stop()) rejects every read waiting and every later one,
  // with what it said on stderr, instead of leaving the test to wait
  const end = (why) => {
    if (ended) return;
    ended = new Error(`${role} side ended (${why})${stderr ? ":\n" + stderr : ""}`);
    for (const w of waiting.splice(0)) w.reject(ended);
  };
  child.on("exit", (code, signal) => end(signal ? `signal ${signal}` : `exit ${code}`));
  child.on("error", (e) => end(e.message));
  const next = () => early.length ? Promise.resolve(early.shift()) : ended ? Promise.reject(ended) : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  return {
    log, next,
    raw: (line) => { if (!ended) child.stdin.write(line + "\n"); return next(); },
    ask: async (m) => { if (!ended) child.stdin.write(JSON.stringify(m) + "\n"); const v = await next(); if (v.error) throw new Error(v.error + "\n" + stderr); return v; },
    stop: () => child.kill(),
  };
}

/** deliver frames back and forth until neither side has anything to send */
async function pump (frames, a, b) {
  let q = frames.map((f) => ({ to: a, f }));
  for (let guard = 0; q.length && guard < 50; guard++) {
    const { to, f } = q.shift();
    const r = await to.ask({ frame: f });
    q.push(...r.frames.map((x) => ({ to: to === a ? b : a, f: x })));
  }
}

test("two stdio sides complete the ceremony", async () => {
  const inv = side("inviter"), resp = side("responder");
  try {
    const { link } = await inv.next();
    await resp.ask({ link });
    await pump((await resp.ask({ greet: true })).frames, inv, resp);
    await pump((await resp.ask({ propose: true })).frames, inv, resp);
    assert.equal((await inv.ask({ state: true })).complete, true, inv.log.join("\n"));
    assert.equal((await resp.ask({ state: true })).complete, true, resp.log.join("\n"));
  } finally { inv.stop(); resp.stop(); }
});

test("a responder that names itself by the short form of its did:peer:4 after the propose still completes", async () => {
  const inv = side("inviter");
  try {
    const { link } = await inv.next();
    const read = await sc.readSharedConnectLink(link);
    assert.equal(read.ok, true);
    const inviter = read.link.from;
    const msgSeed = rand(32);
    const me = await sc.partyFromSeeds(msgSeed, rand(32), [{ kind: "tsp-mediator", address: RELAY }], "Bea", "peer4");
    const ed = await hkdf(msgSeed, "shared-connect/messaging/ed25519");
    const x = await hkdf(msgSeed, "shared-connect/messaging/x25519");
    const long = me.messaging.did, short = sc.peer4Short(long);
    assert.ok(short && short !== long);
    const flow = new fl.Responder(me, read.link, sc.challengeOf16(rand(16)), "scan", { newId: () => b64uOf(rand(16)) });
    let sender = long;
    const frameOf = async (doc) => b64((await tspPack(te.encode(JSON.stringify({ type: ENVELOPE, document: doc })), sender, inviter.did, { senderSigningKey: ed, receiverEncryptionKey: inviter.x })).bytes);
    const take = async (frames) => {
      const out = [];
      for (const f of frames) {
        const got = await tspUnpack(bytes(f), { receiverDecryptionKey: x, senderSigningKey: inviter.ed });
        if (got.messageType !== "direct") continue;
        const r = await flow.receive(JSON.parse(td.decode(got.payload)).document, inviter.did, Date.now());
        for (const d of r.send) out.push(await frameOf(d));
      }
      return out;
    };
    const ask = async (f) => (await inv.ask({ frame: f })).frames;
    // the introduction under the long form: XRFI and propose
    await ask(b64((await packInvite(long, inviter.did, { senderSigningKey: ed, receiverEncryptionKey: inviter.x })).bytes));
    let back = [];
    for (const d of (await flow.start(Date.now())).send) back.push(...await ask(await frameOf(d)));
    // from here on the short form
    sender = short;
    for (let guard = 0; back.length && guard < 20; guard++) {
      const mine = await take(back);
      back = [];
      for (const f of mine) {
        assert.equal(decodeEnvelope(bytes(f)).envelope.sender, short);
        back.push(...await ask(f));
      }
    }
    assert.equal(flow.complete, true);
    const st = await inv.ask({ state: true });
    assert.equal(st.complete, true, inv.log.join("\n"));
    assert.ok(!inv.log.some((l) => /not a peer DID/.test(l)), inv.log.join("\n"));
  } finally { inv.stop(); }
});

test("after the link expired the inviter answers its counterpart alone: an invite while live forms no lasting relationship", async () => {
  const inv = side("inviter"), chosen = side("responder"), other = side("responder");
  try {
    const { link } = await inv.next();
    await chosen.ask({ link }); await other.ask({ link });
    const chosenXrfi = (await chosen.ask({ greet: true })).frames[0];
    const otherXrfi = (await other.ask({ greet: true })).frames[0];
    assert.equal((await inv.ask({ frame: chosenXrfi })).frames.length, 1, "XRFA while the link lives");
    assert.equal((await inv.ask({ frame: otherXrfi })).frames.length, 1, "XRFA while the link lives");
    // the chosen one's proposal is taken: it is the counterpart
    for (const f of (await chosen.ask({ propose: true })).frames) await inv.ask({ frame: f });
    // past _exp plus the clock tolerance (the link lives 600 s, the tolerance is 60 s)
    await inv.ask({ advance: 600 + sc.CLOCK_TOLERANCE_S + 1 });
    const refused = await inv.ask({ frame: otherXrfi });
    assert.deepEqual(refused.frames, []);
    assert.ok(refused.log.some((l) => /after the link expired/.test(l)), refused.log.join("\n"));
    assert.equal((await inv.ask({ frame: chosenXrfi })).frames.length, 1, "the counterpart is answered after the expiry");
  } finally { inv.stop(); chosen.stop(); other.stop(); }
});

test("a malformed line is answered with an error and the next line is read", async () => {
  const inv = side("inviter");
  try {
    await inv.next();
    assert.ok((await inv.raw("{")).error);
    assert.ok((await inv.raw("42")).error);
    assert.equal((await inv.ask({ state: true })).complete, false);
  } finally { inv.stop(); }
});

test("a responder whose clock is past the link's expiry refuses the link and sends nothing", async () => {
  const inv = side("inviter"), resp = side("responder");
  try {
    const { link } = await inv.next();
    // the link lives 600 s; past it and the clock tolerance the reader says expired at the simulated time
    await resp.ask({ advance: 600 + sc.CLOCK_TOLERANCE_S + 1 });
    await assert.rejects(resp.ask({ link }), /link refused: expired/);
    await assert.rejects(resp.ask({ greet: true }));
  } finally { inv.stop(); resp.stop(); }
});

test("a side that ends early rejects the read waiting and every later one, with its stderr", async () => {
  const bad = side("inviter", "--did", "peer9");
  await assert.rejects(bad.next(), /inviter side ended \(exit 2\)[\s\S]*--did: peer2 or peer4/);
  await assert.rejects(bad.ask({ state: true }), /inviter side ended/);
});

test("a document the inviter's flow does not take leaves no relationship: after the expiry that sender is a new one", async () => {
  const inv = side("inviter");
  try {
    const { link } = await inv.next();
    const read = await sc.readSharedConnectLink(link);
    const inviter = read.link.from;
    const msgSeed = rand(32);
    const me = await sc.partyFromSeeds(msgSeed, rand(32), [{ kind: "tsp-mediator", address: RELAY }], "Mallory", "peer2");
    const ed = await hkdf(msgSeed, "shared-connect/messaging/ed25519");
    const frame = async (doc) => b64((await tspPack(te.encode(JSON.stringify({ type: ENVELOPE, document: doc })), me.messaging.did, inviter.did, { senderSigningKey: ed, receiverEncryptionKey: inviter.x })).bytes);
    // while the link lives: a document that is no step of the ceremony; the flow refuses it
    const r = await inv.ask({ frame: await frame({ type: "https://example.org/not-a-step", id: "x1" }) });
    assert.deepEqual(r.frames, []);
    assert.ok(r.log.some((l) => /refused|ignored/.test(l)), r.log.join("\n"));
    // past the expiry: that sender has no relationship, its invite is a first contact and is dropped
    await inv.ask({ advance: 600 + sc.CLOCK_TOLERANCE_S + 1 });
    const xrfi = b64((await packInvite(me.messaging.did, inviter.did, { senderSigningKey: ed, receiverEncryptionKey: inviter.x })).bytes);
    const late = await inv.ask({ frame: xrfi });
    assert.deepEqual(late.frames, []);
    assert.ok(late.log.some((l) => /after the link expired/.test(l)), late.log.join("\n"));
  } finally { inv.stop(); }
});

test("propose 0.2 between two stdio sides; a second responder on the spent handle is answered with a decline", async () => {
  const inv = side("inviter"), resp = side("responder", "--propose", "0.2"), late = side("responder", "--propose", "0.2")
  try {
    const { link } = await inv.next()
    await resp.ask({ link }); await late.ask({ link })
    await pump((await resp.ask({ greet: true })).frames, inv, resp)
    await pump((await resp.ask({ propose: true })).frames, inv, resp)
    assert.equal((await inv.ask({ state: true })).complete, true, inv.log.join("\n"))
    assert.equal((await resp.ask({ state: true })).complete, true, resp.log.join("\n"))
    assert.ok(resp.log.some((l) => l.includes("vrc/relationships/propose/0.2#response")), resp.log.join("\n"))
    // the second responder: the inviter forms the relationship while the link lives, then answers its proposal
    await pump((await late.ask({ greet: true })).frames, inv, late)
    await pump((await late.ask({ propose: true })).frames, inv, late)
    const st = await late.ask({ state: true })
    assert.equal(st.declined, true, late.log.join("\n"))
    assert.equal((await inv.ask({ state: true })).complete, true, "the first enactment is untouched")
  } finally { inv.stop(); resp.stop(); late.stop() }
})
