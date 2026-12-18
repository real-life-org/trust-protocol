#!/usr/bin/env node
// live-wake-probe.mjs — what of `messaging/wake/set/0.1` and `messaging/wake/request/0.1` at
// mediator 0.66.0 concerns our wire, measured against the local test mediators with an
// observable test receiver R in place of the push gateway (binding/README.md, "Waking").
//
// Each case states before it runs what it will show and by which observation:
//   qid.<mode>      the queue id A predicts before sending is the one the mediator stores the
//                   message under for B (store read), the one B is handed it under (B's own
//                   computation) and the one that rings: three wrong ids, each alone, ring
//                   nothing in a window R is seen connected through; the predicted id rings once
//   guest.<form>    the same at M2 for an A whose home is M1, logged in at M2 under its connection
//                   DID (the shared-connect did:peer:2, or the carrier-derived did:key)
//   guest.accountless  a DID that never logged in at M2 names another party's queue id over
//                   DIDComm without a session (HTTP status, one ring), then over TSP (HTTP status,
//                   no ring); where the DIDComm answer goes is not observed
//   proof.<task>.*  valid and invalid proofs on wake/set and wake/request: the mediator's answer
//                   (checked against the registry schemas, the profile, its proof and the
//                   request) or its refusal with the code
// Every ring R is handed is checked the same way. Every party is fresh per case and records
// all it sends and receives (wake-kit Party); wake-judge.mjs then decides pass, fail or open
// from those records alone. Metrics are printed, never judged.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… [MEDIATOR_DID_2=…] [CASES=qid,guest,proof] node live-wake-probe.mjs
//   DOCKER="flatpak-spawn --host docker"   for `docker exec` / `docker logs` (store, mode, metrics)
//
// The parties' network ways are bound to the mediator's host:port before the first contact
// (wake-kit localTransport): 127.0.0.1:7037 for M1, 127.0.0.1:7038 for M2.
import { execFileSync } from "node:child_process";
import * as k from "./wake-kit.mjs";
import { judge } from "./wake-judge.mjs";
import { wrapSealed } from "../lib/dist/adapters/vti-mediator.js";
import { pack as tspPack } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities } from "./vti-wire.mjs";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-wake-probe: skipped (set RLTP_LIVE_MEDIATOR=1)"); process.exit(0); }
const env = process.env;
if (!env.MEDIATOR_DID) { console.error("live-wake-probe: MEDIATOR_DID (the local test mediator) is required"); process.exit(2); }
const docker = (env.DOCKER ?? "docker").split(" ");
const QUIET = Number(env.QUIET_MS ?? 1500), WAIT = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}] ${s}`);

function mediator(name, did, origin, container) {
  const logs = execFileSync(docker[0], [...docker.slice(1), "logs", container], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
  const mode = [...logs.matchAll(/trust_task_verification: (\w+)/g)].at(-1)?.[1]?.toLowerCase();
  say(`${name}: ${origin}, DID ${Buffer.byteLength(did)} B, verification ${mode} (from its log)`);
  return { name, did, origin, container, redis: `${container}-redis`, mode };
}
const M1 = mediator("M1", env.MEDIATOR_DID, "127.0.0.1:7037", "mediator-test");
const M2 = env.MEDIATOR_DID_2 ? mediator("M2", env.MEDIATOR_DID_2, "127.0.0.1:7038", "mediator-test-2") : null;

const selected = env.CASES ? env.CASES.split(",") : null;
const results = [];
/** A case: fresh parties, statements made as it goes, judged once from the records. */
async function kase(id, title, m, fn) {
  if (selected && !selected.some((p) => id.startsWith(p))) { results.push({ id, status: "not run" }); return; }
  const c = { statements: [], evidence: [], parties: {}, notes: [] };
  c.party = async (name, id = k.newDidKey(), at = m) => (c.parties[name] = await new k.Party(name, id, at.did, { origin: at.origin }).connect());
  c.state = (s) => c.statements.push(s);
  let before = null;
  try { before = await k.metrics(m.container, docker); } catch { /* printed as unavailable */ }
  const from = k.now();
  let error = null;
  try { await fn(c); } catch (e) { error = e; }
  const to = k.now();
  for (const p of Object.values(c.parties)) p.close();
  const logs = Object.fromEntries(Object.entries(c.parties).map(([n, p]) => [n, p.log]));
  const v = error ? { status: "open", lines: [`the case did not finish: ${error.message}`] } : await judge({ statements: c.statements, logs, evidence: c.evidence, from, to, mediatorDid: m.did });
  let metrics = "unavailable";
  try { if (before) metrics = JSON.stringify(k.delta(before, await k.metrics(m.container, docker))); } catch { /* stays unavailable */ }
  results.push({ id, status: v.status });
  say(`${{ pass: "✓", fail: "✗", open: "?" }[v.status]} ${v.status.toUpperCase()} ${id} ${title} — ${c.statements.length} statements${c.notes.length ? "; " + c.notes.join("; ") : ""}; metrics (not judged) ${metrics}`);
  for (const l of v.lines) say(`    ${l}`);
}
/** The first log entry after `mark` that `pred` takes, waited for at most `ms`. */
const next = (p, mark, pred, ms = WAIT) => k.until(() => p.log.find((e) => e.seq > mark && pred(e)), ms);
const lastSeq = (p) => p.log.at(-1)?.seq ?? 0;
const answerOf = (id) => (e) => (e.kind === "tsp" && e.doc?.threadId === id) || (e.kind === "didcomm" && e.message?.pthid === id);
/** Send `doc` from `p`, state what its answer must be, and wait for one. */
async function request(c, p, name, doc, want) {
  const mark = lastSeq(p);
  c.state({ kind: "answer", party: name, request: doc, want });
  await p.send(doc);
  const a = await next(p, mark, answerOf(doc.id));
  if (a) c.notes.push(`${doc.payload?.msgIds ? "request" : "set"} answered in ${(a.t - p.log.find((e) => e.seq > mark && e.kind === "sent").t).toFixed(0)} ms`);
}
/** B with a handle at R: its wake/set must be answered { wakeCapable: true }. */
async function wakeable(c, m, R) {
  const B = await c.party("B");
  const handle = `h-${crypto.randomUUID().slice(0, 8)}`;
  await request(c, B, "B", await k.taskDoc(k.T.set, { wakeHandle: { gateway: R.id.did, handle } }, B.id, m.did), { set: true });
  B.close();
  return { B, handle };
}
const isRing = (e) => e.kind === "didcomm" && e.message?.body?.type === k.T.pushWake;

// ── queue id ─────────────────────────────────────────────────────────────────────────────────
const qid = (m, mode, guest) => async (c) => {
  const R = await c.party("R", k.newPeer2([{ kind: "didcomm-service", address: m.did }]));
  const { B, handle } = await wakeable(c, m, R);
  let A;
  if (guest) {                       // A's home is M1; it comes to m as a guest under its connection DID
    const aId = await guest();
    (await new k.Party("A@M1", aId, M1.did, { origin: M1.origin }).connect()).close();
    const before = await k.account(m.redis, aId.did, docker);
    A = await c.party("A", aId);
    c.notes.push(`A's DID ${Buffer.byteLength(aId.did)} B; its account at ${m.name} (observed, not judged): before ${before ? "yes" : "none"}, after the login ${JSON.stringify(await k.account(m.redis, aId.did, docker))}`);
  } else A = await c.party("A");
  const seal = { rkid: "k1", epk: k.hex(crypto.getRandomValues(new Uint8Array(32))), nonce: "n", ciphertext: k.hex(crypto.getRandomValues(new Uint8Array(64))) };
  const carried = await wrapSealed(seal, { issuer: A.id.did, recipient: B.id.did, since: Date.now() });
  const text = new TextDecoder().decode(carried.bytes);
  const dep = await A.deposit(B.id.did, text, mode);
  const repacked = await A.deposit(B.id.did, text, mode, { send: false });
  const ask = async (msgId, rings) => {
    const from = k.now(), mark = lastSeq(R);
    await request(c, A, "A", await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [msgId] }, A.id, m.did), "uniform");
    if (rings.length) await next(R, mark, isRing);
    await sleep(QUIET);
    c.state({ kind: "rings", party: "R", receiverDid: R.id.did, from, to: k.now(), handles: rings });
  };
  for (const wrong of [dep.innerHash, repacked.predicted, carried.outerId]) await ask(wrong, []);
  await ask(dep.predicted, [handle]);
  c.evidence.push({ kind: "store", id: dep.predicted, recipient: B.id.did, present: await k.stored(m.redis, dep.predicted, B.id.did, docker) });
  c.state({ kind: "stored", id: dep.predicted, recipient: B.id.did });
  B.peers.set(A.id.did, k.keysOf(A.id.did).edPub);
  const from = k.now(), mark = lastSeq(B);
  await B.connect();
  await next(B, mark, (e) => e.kind === "tsp" && e.from === A.id.did);
  await sleep(QUIET);
  c.state({ kind: "received", party: "B", sender: A.id.did, qid: dep.predicted, from, to: k.now() });
  c.notes.push("wrong ids: hash of the binary bytes, id of a second packing, sealedEnvelopeId");
};
for (const mode of ["routed", "direct"]) await kase(`qid.${mode}`, `the predicted queue id, ${mode}, at M1`, M1, qid(M1, mode));
if (M2) await kase("qid.routed.M2", `the same at M2 (its ${Buffer.byteLength(M2.did)}-byte identity)`, M2, qid(M2, "routed"));

// ── the guest at a foreign mediator: A's home is M1, B's is M2, no relay between them ──────────
const rand32 = () => crypto.getRandomValues(new Uint8Array(32));
if (M2) {
  await kase("guest.peer2", "A as a guest at M2 under the shared-connect did:peer:2 (relay M1)", M2, qid(M2, "routed", () => k.newPeer2([{ kind: "tsp-mediator", address: M1.did }])));
  await kase("guest.didkey", "A as a guest at M2 under the did:key the library derives from a carrier context (carrier M2)", M2,
    qid(M2, "routed", async () => k.newDidKey((await deriveWireIdentities(rand32(), M2.did, rand32())).conn.edSecret)));
  await kase("guest.accountless", "a DID that never logged in at M2 names another party's queue id over DIDComm, then over TSP, without a session", M2, async (c) => {
    const R = await c.party("R", k.newPeer2([{ kind: "didcomm-service", address: M2.did }]));
    const { B, handle } = await wakeable(c, M2, R);
    const G = await c.party("G");
    const dep = await G.deposit(B.id.did, "mail");
    c.evidence.push({ kind: "store", id: dep.predicted, recipient: B.id.did, present: Boolean(await k.until(() => k.stored(M2.redis, dep.predicted, B.id.did, docker), WAIT, 100)) });
    c.state({ kind: "stored", id: dep.predicted, recipient: B.id.did });
    const F = k.newPeer2([{ kind: "didcomm-service", address: M1.did }]);
    const { fetch } = k.localTransport(M2.origin);
    const inbound = `${R.auth.mediator.restEndpoint}/inbound`;
    const post = async (name, body, type) => {
      const res = await fetch(inbound, { method: "POST", headers: { "content-type": type }, body, redirect: "error" });
      c.evidence.push({ kind: "evidence", name, value: res.status });
    };
    let from = k.now(), mark = lastSeq(R);
    const doc = await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, F, M2.did);
    await post("HTTP status of the DIDComm request", (await k.didcommTask(doc, F, M2.did)).jwe, "application/didcomm-encrypted+json");
    c.state({ kind: "evidence", name: "HTTP status of the DIDComm request", want: 200 });
    await next(R, mark, isRing);
    await sleep(QUIET);
    c.state({ kind: "rings", party: "R", receiverDid: R.id.did, from, to: k.now(), handles: [handle] });
    from = k.now();
    const doc2 = await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, F, M2.did);
    await post("HTTP status of the TSP request", (await tspPack(new TextEncoder().encode(JSON.stringify(doc2)), F.did, M2.did, { senderSigningKey: F.edSecret, receiverEncryptionKey: k.keysOf(M2.did).xPub })).bytes, "application/octet-stream");
    c.state({ kind: "evidence", name: "HTTP status of the TSP request", want: 401 });
    await sleep(QUIET);
    c.state({ kind: "rings", party: "R", receiverDid: R.id.did, from, to: k.now(), handles: [] });
    c.notes.push(`F's account at M2 afterwards (observed, not judged): ${JSON.stringify(await k.account(M2.redis, F.did, docker))}; the answer to F's DIDComm request: not observed, no receiving path is set up for it`);
  });
}

// ── proofs, in the mode the running mediator reports ─────────────────────────────────────────
const other = k.newDidKey();
const old = new Date(Date.now() - 600_000);
const variants = {
  valid: [{}, { set: { warn: "taken", enforce: "taken" }, request: "uniform" }],
  none: [{ sign: null }, { set: { warn: "taken", enforce: "taken" }, request: "e.p.proofRequired" }],
  wrongSig: [{ sign: { key: other.edSecret } }, { set: { warn: "taken", enforce: "e.p.proofInvalid" }, request: "e.p.proofInvalid" }],
  assertionMethod: [{ sign: { purpose: "assertionMethod" } }, { set: { warn: "taken", enforce: "taken" }, request: "e.p.proofInvalid" }],
  foreignIssuer: [{ issuer: other.did, sign: { vm: other.edVm, key: other.edSecret } }, { set: { warn: "taken", enforce: "e.p.identityMismatch" }, request: "e.p.identityMismatch" }],
  expired: [{ issuedAt: old, sign: { created: old.toISOString().slice(0, 19) + "Z" } }, { set: { warn: "taken", enforce: "e.p.expired" }, request: "e.p.expired" }],
};
const wantOf = (x) => (x === "taken" ? { set: true } : x === "uniform" ? "uniform" : { refusal: x });
for (const [name, [opts, exp]] of Object.entries(variants)) {
  await kase(`proof.set.${name}`, `wake/set, ${M1.mode}, ${name}`, M1, async (c) => {
    if (!exp.set[M1.mode]) throw new Error(`no expectation for mode ${M1.mode}`);
    const B = await c.party("B");
    const gateway = k.newPeer2([{ kind: "didcomm-service", address: M1.did }]).did;
    await request(c, B, "B", await k.taskDoc(k.T.set, { wakeHandle: { gateway, handle: "h" } }, B.id, M1.did, opts), wantOf(exp.set[M1.mode]));
    await sleep(QUIET);
  });
  await kase(`proof.request.${name}`, `wake/request, ${M1.mode}, ${name}`, M1, async (c) => {
    const R = await c.party("R", k.newPeer2([{ kind: "didcomm-service", address: M1.did }]));
    const { B } = await wakeable(c, M1, R);
    const A = await c.party("A");
    const from = k.now();
    await request(c, A, "A", await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: ["3".repeat(64)] }, A.id, M1.did, opts), wantOf(exp.request));
    await sleep(QUIET);
    c.state({ kind: "rings", party: "R", receiverDid: R.id.did, from, to: k.now(), handles: [] });
  });
}

// ── what the run says, and what it does not ──────────────────────────────────────────────────
const count = (s) => results.filter((r) => r.status === s).length;
const ran = results.length - count("not run");
say(`${ran} of ${results.length} cases run: ${count("pass")} pass, ${count("fail")} fail, ${count("open")} open, ${count("not run")} not run; "no ring" holds for the windows stated (${QUIET} ms after the awaited events)`);
if (ran === 0) { console.error("live-wake-probe: CASES selects no case"); process.exit(2); }
process.exit(count("fail") ? 1 : count("open") ? 3 : 0);
