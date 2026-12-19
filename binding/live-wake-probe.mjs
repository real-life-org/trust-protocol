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
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… [MEDIATOR_DID_2=…] [CASES=qid,proof] node live-wake-probe.mjs
//   DOCKER="flatpak-spawn --host docker"   for `docker exec` / `docker logs` (store, mode, metrics)
//
// Every party's network ways are bound to its mediator's host:port before the first contact
// (wake-kit localTransport): 127.0.0.1:7037 for M1, 127.0.0.1:7038 for M2.
import { execFileSync } from "node:child_process";
import * as k from "./wake-kit.mjs";
import { judgeQueueId, judgeRings, judgeOutcome, settle, summary } from "./wake-judge.mjs";
import { wrapSealed } from "../lib/dist/adapters/vti-mediator.js";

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
const line = (party, { seq, t, at, kind, doc, message, ...rest }) => `      #${String(seq).padStart(4)} +${(t - T0).toFixed(0).padStart(6)} ms ${party.padEnd(2)} ${kind} ${JSON.stringify({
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
const qid = (m, mode) => async (c) => {
  const R = await receiver(c, m);
  const { B, handle } = await wakeable(c, m, R);
  const A = await c.party("A");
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
  const readings = [await k.stored(m.redis, dep.predicted, B.id.did, docker)];
  c.note(`store ${readings[0].key}: ${readings[0].state}`);
  B.peers.set(A.id.did, k.keysOf(A.id.did).edPub);
  const mark = lastSeq(B);
  await B.connect();
  await next(B, mark, (e) => e.kind === "tsp" && e.from === A.id.did);
  await sleep(QUIET);
  c.judge(QUEUE_ID, (logs) => judgeQueueId({ readings, log: logs.B, sender: A.id.did, recipient: B.id.did, predicted: dep.predicted }));
  c.judge(RINGS, (logs) => judgeRings({ log: logs.R, logs, mediatorDid: m.did, receiverDid: R.id.did }));
};
for (const mode of ["routed", "direct"]) await kase(`qid.${mode}`, `the predicted queue id, ${mode}, at M1`, M1, [QUEUE_ID, RINGS], qid(M1, mode));
if (M2) await kase("qid.routed.M2", `the same at M2 (its ${Buffer.byteLength(M2.did)}-byte identity)`, M2, [QUEUE_ID, RINGS], qid(M2, "routed"));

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
