#!/usr/bin/env node
// live-wake-probe.mjs — a measurement protocol of `messaging/wake/set/0.1` and
// `messaging/wake/request/0.1` at mediator 0.66.0, where they concern our TSP wire, against the
// local test mediators with a test receiver R in place of the push gateway
// (binding/README.md, "Waking").
//
// Three statements are judged (wake-judge.mjs), pass, fail or open:
//   queue id   the id A predicts before sending is the store's key for the message held for B,
//              and B is handed the message under that id                      (qid.* cases)
//   rings      every DIDComm message R is handed is a valid ring (outer message, document,
//              proof, parties) or a valid pickup status, and nothing it was handed went unread
//                                                                             (qid.* cases)
//   outcome    each proof case's request, written once, has one answer that came after it: the
//              answer document or the refusal code expected                  (proof.* cases)
// Everything else is printed as observed, with its sequence number and time, and judged by
// nobody: whether a wrong id rang (the ring names no id; the mediator decides asynchronously;
// the receiver's record starts at its socket), how many rings came, accounts, metrics.
//
//   guest cases (MEDIATOR_DID_2): the queue id and ring statements at M2 for an A whose home is M1,
//   under the shared-connect did:peer:2 and under a carrier-derived did:key; and a DID that never
//   logged in at M2 naming another party's queue id over TSP and over DIDComm without a session
//   (its HTTP statuses, rings and account are observed, not judged)
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… [MEDIATOR_DID_2=…] [CASES=qid,guest,proof] node live-wake-probe.mjs
//   DOCKER="flatpak-spawn --host docker"   for `docker exec` / `docker logs` (store, mode, metrics)
//
// Every party's network ways are bound to its mediator's host:port before the first contact
// (wake-kit localTransport): 127.0.0.1:7037 for M1, 127.0.0.1:7038 for M2.
import { execFileSync } from "node:child_process";
import * as k from "./wake-kit.mjs";
import { judgeQueueId, judgeRings, judgeOutcome, settle, summary } from "./wake-judge.mjs";
import { wrapSealed } from "../lib/dist/adapters/vti-mediator.js";
import { pack as tspPack, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities } from "./vti-wire.mjs";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-wake-probe: skipped (set RLTP_LIVE_MEDIATOR=1)"); process.exit(0); }
const env = process.env;
if (!env.MEDIATOR_DID) { console.error("live-wake-probe: MEDIATOR_DID (the local test mediator) is required"); process.exit(2); }
const docker = (env.DOCKER ?? "docker").split(" ");
const QUIET = Number(env.QUIET_MS ?? 1500), WAIT = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = k.now();
const say = (s) => console.log(s);

function mediator(name, did, origin, container) {
  const logs = execFileSync(docker[0], [...docker.slice(1), "logs", container], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
  const mode = [...logs.matchAll(/trust_task_verification: (\w+)/g)].at(-1)?.[1]?.toLowerCase();
  say(`${name}: ${origin}, DID ${Buffer.byteLength(did)} B, verification ${mode} (from its log)`);
  return { name, did, origin, container, redis: `${container}-redis`, mode };
}
const M1 = mediator("M1", env.MEDIATOR_DID, "127.0.0.1:7037", "mediator-test");
const M2 = env.MEDIATOR_DID_2 ? mediator("M2", env.MEDIATOR_DID_2, "127.0.0.1:7038", "mediator-test-2") : null;

/** One record line: sequence number, time since the start, party, kind, and what it carries
 *  (a document or message by its type, thread, payload or handle). */
const line = (party, { seq, t, at, kind, doc, message, body, ...rest }) => `      #${String(seq).padStart(4)} +${(t - T0).toFixed(0).padStart(6)} ms ${party.padEnd(2)} ${kind} ${JSON.stringify({
  ...rest, ...(doc ? { type: doc.type, threadId: doc.threadId, payload: doc.payload } : {}),
  ...(message ? { type: message.type, pthid: message.pthid, code: message.body?.code, ring: message.body?.type ? message.body.payload : undefined, live_delivery: message.body?.live_delivery } : {}) })}`;

const selected = env.CASES ? env.CASES.split(",") : null;
const judged = [], observed = { n: 0 }, notRun = [];
/** A case announces its statements before it begins; each of them gets a verdict, also when the
 *  case stops early (open), and its records are printed either way. */
async function kase(id, title, m, announced, fn) {
  if (selected && !selected.some((p) => id.startsWith(p))) { notRun.push(id); return; }
  const c = { parties: {}, statements: [], notes: [] };
  c.party = async (name, pid = k.newDidKey(), at = m) => (c.parties[name] = await new k.Party(name, pid, at.did, { origin: at.origin }).connect());
  c.judge = (name, run) => c.statements.push({ name, run });
  c.note = (s) => c.notes.push(s);
  let before = null;
  try { before = await k.metrics(m.container, docker); } catch { /* reported as unavailable */ }
  let error = null;
  try { await fn(c); } catch (e) { error = e; }
  for (const p of Object.values(c.parties)) p.close();
  // every frame handed over is read before anything is judged (bounded; what stays unread is open)
  const readAll = (p) => p.log.filter((e) => e.kind === "in").every((e) => p.log.filter((x) => ["tsp", "didcomm", "unopened", "error"].includes(x.kind) && x.qid === e.qid).length >= p.log.filter((x) => x.kind === "in" && x.qid === e.qid).length);
  await k.until(() => Object.values(c.parties).every(readAll), 2000, 50);
  const logs = Object.fromEntries(Object.entries(c.parties).map(([n, p]) => [n, p.log]));
  say(`\n${id}: ${title}`);
  if (error) say(`   the case did not finish: ${error.message}`);
  const reached = new Map();
  for (const s of c.statements) reached.set(s.name, await s.run(logs));
  for (const v of settle(announced, reached, error?.message)) {
    judged.push(v.status);
    say(`   ${{ pass: "✓", fail: "✗", open: "?" }[v.status]} ${v.status.toUpperCase()}  ${v.name}${v.lines.length ? ` — ${v.lines.join("; ")}` : ""}`);
  }
  say("   observed, not judged:");
  for (const n of c.notes) { observed.n++; say(`      ${n}`); }
  try { if (before) { observed.n++; say(`      metrics of ${m.name}: ${JSON.stringify(k.delta(before, await k.metrics(m.container, docker)))}`); } } catch { say("      metrics: unavailable"); }
  const all = Object.entries(c.parties).flatMap(([n, p]) => p.log.map((e) => [n, e])).sort((a, b) => a[1].seq - b[1].seq);
  for (const [n, e] of all) { observed.n++; say(line(n, e)); }
}
const next = (p, mark, pred, ms = WAIT) => k.until(() => p.log.find((e) => e.seq > mark && pred(e)), ms);
const lastSeq = (p) => p.log.at(-1)?.seq ?? 0;
const answerOf = (id) => (e) => (e.kind === "tsp" && e.doc?.threadId === id) || (e.kind === "didcomm" && e.message?.pthid === id);
async function send(p, doc) { const mark = lastSeq(p); await p.send(doc); await next(p, mark, answerOf(doc.id)); return doc; }
const isRing = (e) => e.kind === "didcomm" && e.message?.body?.type === k.T.pushWake;
const handleOf = () => `h-${crypto.randomUUID().slice(0, 8)}`;
/** B collects A's mail; the queue id statement on it. */
async function collect(c, m, B, A, predicted) {
  const readings = [await k.stored(m.redis, predicted, B.id.did, docker)];
  c.note(`store ${readings[0].key}: ${readings[0].state}${readings[0].why ? ` (${readings[0].why})` : ""}`);
  B.peers.set(A.id.did, k.keysOf(A.id.did).edPub);
  const mark = lastSeq(B);
  await B.connect();
  await next(B, mark, (e) => e.kind === "tsp" && e.from === A.id.did);
  await sleep(QUIET);
  c.judge(QUEUE_ID, (logs) => judgeQueueId({ readings, log: logs.B, sender: A.id.did, recipient: B.id.did, predicted }));
}
/** B with a handle at R; not connected afterwards. */
async function wakeable(c, m, R) {
  const B = await c.party("B");
  const handle = handleOf();
  const set = await send(B, await k.taskDoc(k.T.set, { wakeHandle: { gateway: R.id.did, handle } }, B.id, m.did));
  B.close();
  return { B, handle, set };
}
const receiver = (c, m) => c.party("R", k.newPeer2([{ kind: "didcomm-service", address: m.did }]));

// ── queue id and rings ───────────────────────────────────────────────────────────────────────
const QUEUE_ID = "queue id: the predicted id is the store's key for B and B's id on receipt";
const RINGS = "rings: each DIDComm message R was handed is a ring that passes its checks, or a pickup status that passes the status checks; none went unread";
const OUTCOME = "outcome: one answer to the request as written, after it, the one expected";
const qid = (m, mode, sender = (c) => c.party("A")) => async (c) => {
  const R = await receiver(c, m);
  const { B, handle } = await wakeable(c, m, R);
  const A = await sender(c);
  const seal = { rkid: "k1", epk: k.hex(crypto.getRandomValues(new Uint8Array(32))), nonce: "n", ciphertext: k.hex(crypto.getRandomValues(new Uint8Array(64))) };
  const carried = await wrapSealed(seal, { issuer: A.id.did, recipient: B.id.did, since: Date.now() });
  const text = new TextDecoder().decode(carried.bytes);
  const dep = await A.deposit(B.id.did, text, mode);
  const repacked = await A.deposit(B.id.did, text, mode, { send: false });
  for (const [what, id] of [["hash of the binary bytes", dep.innerHash], ["id of a second packing", repacked.predicted], ["sealedEnvelopeId", carried.outerId], ["predicted id", dep.predicted]]) {
    const mark = k.currentSeq();
    const doc = await send(A, await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [id] }, A.id, m.did));
    if (what === "predicted id") await next(R, mark, isRing);
    await sleep(QUIET);
    const rings = R.log.filter((e) => e.seq > mark && isRing(e)).map((e) => `${e.message.body.payload?.handle} #${e.seq}`);
    c.note(`${what} (request ${doc.id}): rings at R between #${mark + 1} and #${k.currentSeq()}: ${rings.length ? rings.join(", ") : "none"}; B's handle is ${handle}`);
  }
  await collect(c, m, B, A, dep.predicted);
  c.judge(RINGS, (logs) => judgeRings({ log: logs.R, logs, mediatorDid: m.did, receiverDid: R.id.did }));
};
for (const mode of ["routed", "direct"]) await kase(`qid.${mode}`, `the predicted queue id, ${mode}, at M1`, M1, [QUEUE_ID, RINGS], qid(M1, mode));
if (M2) await kase("qid.routed.M2", `the same at M2 (its ${Buffer.byteLength(M2.did)}-byte identity)`, M2, [QUEUE_ID, RINGS], qid(M2, "routed"));

// ── the guest at a foreign mediator: A's home is M1, B's is M2, no relay configured between them ─
const rand32 = () => crypto.getRandomValues(new Uint8Array(32));
/** Sender and receiver read from a body exactly as the transport logged it at the send: a TSP
 *  frame's envelope, or a JWE's sender and recipient key ids. What is sealed inside is not readable. */
function sentAs(e) {
  try { const env = decodeEnvelope(Buffer.from(e.body, "base64url")).envelope; return `TSP, sender ${env.sender.slice(0, 24)}…, receiver ${env.receiver.slice(0, 24)}…`; } catch { /* not TSP */ }
  try {
    const jwe = JSON.parse(e.body), h = JSON.parse(Buffer.from(jwe.protected, "base64url").toString("utf8"));
    return `DIDComm, sender ${String(h.skid).split("#")[0].slice(0, 24)}…, receiver ${jwe.recipients.map((r) => String(r.header?.kid).split("#")[0].slice(0, 24)).join(", ")}…`;
  } catch { return "unreadable"; }
}
/** A at M1 (its home) and A at M2 (as a guest): two recorded parties under one connection DID. */
const guest = (form) => async (c) => {
  const aId = form === "peer2" ? k.newPeer2([{ kind: "tsp-mediator", address: M1.did }]) : k.newDidKey((await deriveWireIdentities(rand32(), M2.did, rand32())).conn.edSecret);
  const home = await c.party("A@M1", aId, M1);
  home.close();
  const before = await k.account(M2.redis, aId.did, docker);
  const A = await c.party("A", aId, M2);
  const after = await k.account(M2.redis, aId.did, docker);
  c.note(`A's DID (${form}, ${Buffer.byteLength(aId.did)} B) logged in at ${home.origin} as A@M1 and at ${A.origin} as A: the same DID ${home.id.did === A.id.did}`);
  c.note(`A's account at M2: before ${before.state}, after the login ${after.state}${after.role !== undefined ? ` (role ${after.role}, ACLS ${after.acls})` : ""}`);
  return A;
};
if (M2) {
  await kase("guest.peer2", "A as a guest at M2 under the shared-connect did:peer:2 (relay M1)", M2, [QUEUE_ID, RINGS], qid(M2, "routed", guest("peer2")));
  await kase("guest.didkey", "A as a guest at M2 under the did:key derived for carrier M2 (used at M1 too)", M2, [QUEUE_ID, RINGS], qid(M2, "routed", guest("didkey")));
  await kase("guest.accountless", "a DID that never logged in at M2 names G's queue id, over TSP and then over DIDComm, without a session", M2, [RINGS, QUEUE_ID], async (c) => {
    const R = await receiver(c, M2);
    const { B, handle } = await wakeable(c, M2, R);
    const G = await c.party("G");
    const dep = await G.deposit(B.id.did, "mail");
    // F is recorded (its HTTP requests and their status) but never logs in or connects at M2
    const F = k.newPeer2([{ kind: "didcomm-service", address: M1.did }]);
    const Fp = (c.parties.F = new k.Party("F", F, M2.did, { origin: M2.origin }));
    c.note(`F ${F.did.slice(0, 40)}… is not G ${G.id.did.slice(0, 40)}…: ${F.did !== G.id.did}; F has no login at M2 on record: ${!Fp.log.some((e) => e.kind === "http-out" && e.url.includes("/authenticate"))}`);
    const inbound = `${R.auth.mediator.restEndpoint}/inbound`;
    const post = (body, type) => Fp.transport.fetch(inbound, { method: "POST", headers: { "content-type": type }, body, redirect: "error" });
    // over TSP first, while G's id is not spent
    const viaTsp = await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, F, M2.did);
    let mark = k.currentSeq();
    await post((await tspPack(new TextEncoder().encode(JSON.stringify(viaTsp)), F.did, M2.did, { senderSigningKey: F.edSecret, receiverEncryptionKey: k.keysOf(M2.did).xPub })).bytes, "application/octet-stream");
    const sentTsp = Fp.log.filter((e) => e.kind === "http-out").at(-1);
    c.note(`F's first request, read from the body as sent (#${sentTsp.seq}): ${sentAs(sentTsp)}; of the generated request, sealed in it: document ${viaTsp.id}, queue id ${dep.predicted.slice(0, 12)}`);
    await sleep(QUIET);
    c.note(`rings at R between #${mark + 1} and #${k.currentSeq()}: ${R.log.filter((e) => e.seq > mark && isRing(e)).map((e) => e.message.body.payload?.handle).join(", ") || "none"}`);
    const viaDidcomm = await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, F, M2.did);
    const { id: messageId, jwe } = await k.didcommTask(viaDidcomm, F, M2.did);
    mark = k.currentSeq();
    await post(jwe, "application/didcomm-encrypted+json");
    const sentDidcomm = Fp.log.filter((e) => e.kind === "http-out").at(-1);
    c.note(`F's second request, read from the body as sent (#${sentDidcomm.seq}): ${sentAs(sentDidcomm)}; of the generated request, sealed in it: message ${messageId}, document ${viaDidcomm.id}, queue id ${dep.predicted.slice(0, 12)}`);
    await next(R, mark, isRing);
    await sleep(QUIET);
    c.note(`rings at R between #${mark + 1} and #${k.currentSeq()}: ${R.log.filter((e) => e.seq > mark && isRing(e)).map((e) => e.message.body.payload?.handle).join(", ") || "none"}; B's handle is ${handle}`);
    const fAcct = await k.account(M2.redis, F.did, docker);
    c.note(`F's account at M2 afterwards: ${fAcct.state}; the answer to F's DIDComm request: not observed, no receiving path is set up`);
    await collect(c, M2, B, G, dep.predicted);
    c.judge(RINGS, (logs) => judgeRings({ log: logs.R, logs, mediatorDid: M2.did, receiverDid: R.id.did }));
  });
}

// ── proofs, in the mode the running mediator reports; a fresh foreign key and handle per case ─
const variants = {
  valid: [() => ({}), { set: { warn: "taken", enforce: "taken" }, request: "uniform" }],
  none: [() => ({ sign: null }), { set: { warn: "taken", enforce: "taken" }, request: "e.p.proofRequired" }],
  wrongSig: [(o) => ({ sign: { key: o.edSecret } }), { set: { warn: "taken", enforce: "e.p.proofInvalid" }, request: "e.p.proofInvalid" }],
  assertionMethod: [() => ({ sign: { purpose: "assertionMethod" } }), { set: { warn: "taken", enforce: "taken" }, request: "e.p.proofInvalid" }],
  foreignIssuer: [(o) => ({ issuer: o.did, sign: { vm: o.edVm, key: o.edSecret } }), { set: { warn: "taken", enforce: "e.p.identityMismatch" }, request: "e.p.identityMismatch" }],
  expired: [() => { const old = new Date(Date.now() - 600_000); return { issuedAt: old, sign: { created: old.toISOString().slice(0, 19) + "Z" } }; }, { set: { warn: "taken", enforce: "e.p.expired" }, request: "e.p.expired" }],
};
const wantOf = (x) => (x === "taken" ? { set: true } : x === "uniform" ? "uniform" : { refusal: x });
for (const [name, [opts, exp]] of Object.entries(variants)) {
  await kase(`proof.set.${name}`, `wake/set, ${M1.mode}, ${name}, expected ${exp.set[M1.mode]}`, M1, [OUTCOME], async (c) => {
    const want = exp.set[M1.mode];
    if (!want) throw new Error(`no expectation for mode ${M1.mode}`);
    const B = await c.party("B");
    const gateway = k.newPeer2([{ kind: "didcomm-service", address: M1.did }]).did;
    const doc = await send(B, await k.taskDoc(k.T.set, { wakeHandle: { gateway, handle: handleOf() } }, B.id, M1.did, opts(k.newDidKey())));
    await sleep(QUIET);
    c.judge(OUTCOME, (logs) => judgeOutcome({ log: logs.B, logs, request: doc, want: wantOf(want), mediatorDid: M1.did }));
  });
  await kase(`proof.request.${name}`, `wake/request, ${M1.mode}, ${name}, expected ${exp.request}`, M1, [OUTCOME], async (c) => {
    const R = await receiver(c, M1);
    const { B } = await wakeable(c, M1, R);
    const A = await c.party("A");
    const doc = await send(A, await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [k.hex(crypto.getRandomValues(new Uint8Array(32)))] }, A.id, M1.did, opts(k.newDidKey())));
    await sleep(QUIET);
    c.judge(OUTCOME, (logs) => judgeOutcome({ log: logs.A, logs, request: doc, want: wantOf(exp.request), mediatorDid: M1.did }));
    c.note(`rings at R: ${R.log.filter(isRing).length}`);
  });
}

// ── what the run says ────────────────────────────────────────────────────────────────────────
const tally = summary(judged);
say(`\n${judged.length} statements judged (${tally.pass} pass, ${tally.fail} fail, ${tally.open} open); ${observed.n} observations printed, judged by nobody; ${notRun.length} cases not run`);
if (judged.length === 0) console.error("live-wake-probe: CASES selects no case");
process.exit(tally.exit);
