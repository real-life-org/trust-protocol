#!/usr/bin/env node
// live-wake-probe.mjs — waking at the mediator (messaging/wake/set/0.1, messaging/wake/request/0.1,
// mediator 0.66.0) against the local test mediators, with an observable test receiver R in place
// of the push gateway. Part 1 of the wake test bench (binding/README.md, "Waking"): F0, F1, F3.
//
// R is a DIDComm account at the mediator (did:peer:2 whose DIDCommMessaging service names the
// mediator), so `wake/set` takes it as gateway. Every case is a sequence of steps (a deposit, a
// request, a connection); each step waits for the events it needs, with an upper bound, then keeps
// its window open QUIET_MS for what must not happen, and writes into the ledger every push/wake
// delivery R was handed in the window (any handle, each checked on its own), the step's answer
// and the change of the counters. wake-ledger.mjs then compares the whole sequence with the
// expected one. A case is pass, fail, open (no conclusion), observed (printed, not judged) or
// not run.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… [MEDIATOR_DID_2=…] [CASES=F1,F3] node live-wake-probe.mjs
//   DOCKER="flatpak-spawn --host docker"   how to reach `docker exec` (metrics, store, mode)
//   ADMIN_KEY_FILE=test-mediator/setup/conf/admin-monitor.json   the local administrator (F1.blocked)
//
// Only the two local instances are spoken to: every endpoint a mediator's DID names must be at
// its origin (127.0.0.1:7037, 127.0.0.1:7038), and wake-kit's net policy admits 127.0.0.1 only.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as k from "./wake-kit.mjs";
import { Ledger, checkRing, checkAnswer, judge, PUSH_WAKE } from "./wake-ledger.mjs";
import { wrapSealed } from "../lib/dist/adapters/vti-mediator.js";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-wake-probe: skipped (set RLTP_LIVE_MEDIATOR=1)"); process.exit(0); }
const env = process.env;
if (!env.MEDIATOR_DID) { console.error("live-wake-probe: MEDIATOR_DID (the local test mediator) is required"); process.exit(2); }
const docker = (env.DOCKER ?? "docker").split(" ");
const QUIET = Number(env.QUIET_MS ?? 1500), WAIT = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}] ${s}`);
const SET_RESPONSE = `${k.T.set}#response`;

/** A mediator, its test receiver R, and the mode its running configuration reports. */
async function mediator(name, did, origin, container) {
  const logs = execFileSync(docker[0], [...docker.slice(1), "logs", container], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
  const mode = [...logs.matchAll(/trust_task_verification: (\w+)/g)].at(-1)?.[1]?.toLowerCase();
  const R = k.newPeer2([{ kind: "didcomm-service", address: did }]);
  const r = await new k.Party(`R@${name}`, R, did, { origin }).connect();
  const { restEndpoint, wsEndpoint, authEndpoint } = r.auth.mediator;
  say(`${name}: DID ${did.length} B, verification ${mode}; targets ${restEndpoint}, ${authEndpoint}, ${wsEndpoint}; R's DID ${R.did.length} B`);
  return { name, did, origin, container, redis: `${container}-redis`, mode, R, r };
}
const M1 = await mediator("M1", env.MEDIATOR_DID, "127.0.0.1:7037", "mediator-test");
const M2 = env.MEDIATOR_DID_2 ? await mediator("M2", env.MEDIATOR_DID_2, "127.0.0.1:7038", "mediator-test-2") : null;
const ledger = new Ledger();
let n = 0;
const party = (m, name, id = k.newDidKey()) => new k.Party(`${name}${++n}`, id, m.did, { origin: m.origin }).connect();

/** One step of a case: act, wait for the awaited events, keep the window open, record. */
async function step(c, m, name, expected, act, { consumesArm = false } = {}) {
  const before = await k.metrics(m.container, docker);
  const mark = m.r.mediatorMsgs.length;
  const res = (await act()) ?? {};
  const need = Object.values(expected.outcomes).reduce((x, y) => x + y, 0);
  await k.until(async () => {
    const d = k.delta(before, await k.metrics(m.container, docker));
    const counted = Object.entries(d).filter(([key]) => key.startsWith("req:") && key !== "req:arm_expired").reduce((x, [, v]) => x + v, 0);
    return counted >= need && m.r.mediatorMsgs.length - mark >= expected.rings.length;
  }, WAIT, 300);
  await sleep(QUIET);
  const delta = k.delta(before, await k.metrics(m.container, docker));
  const deliveries = [];
  for (const x of m.r.mediatorMsgs.slice(mark)) {
    if (/messagepickup\/3\.0\/status|problem-report/.test(x.message.type)) continue;
    deliveries.push({ handle: x.message.body?.payload?.handle, docId: x.message.body?.id, qid: x.qid, why: await checkRing(x, { mediatorDid: m.did, receiverDid: m.R.did }) });
  }
  const answer = res.request ? await checkAnswer(res.reply.doc, res.request, { mediatorDid: m.did }, res.reply.ms) : undefined;
  c.expected.push({ name, ...expected });
  c.steps.push(ledger.record(name, { answer, delta, deliveries, at: Date.now(), consumesArm }));
  return res;
}
const want = (answer, outcomes = {}, rings = []) => ({ answer, outcomes, rings });
/** A request step: `ids` asked for `addressee`, signed as `opts` says. */
const ask = (c, m, a, name, addressee, ids, expected, opts = {}) => step(c, m, name, expected, async () => {
  const request = await k.taskDoc(k.T.request, { addressee, msgIds: ids }, a.id, m.did, opts);
  return { request, reply: await a.task(request) };
});
const deposit = (c, m, a, name, to, text, mode = "routed", expected = want("none"), opts) => step(c, m, name, expected, () => a.deposit(to, text, mode, opts));

/** A fresh account B with a handle at R (or none); not connected afterwards. */
async function recipient(c, m, { handle = true } = {}) {
  const b = await party(m, "B");
  const h = handle ? `h-${n}-${crypto.randomUUID().slice(0, 8)}` : null;
  if (h) {
    const set = (await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: m.R.did, handle: h } }, b.id, m.did))).doc;
    c.fact("wake/set answered #response { wakeCapable: true }", set?.type === SET_RESPONSE && JSON.stringify(set.payload) === '{"wakeCapable":true}');
  }
  b.close();
  return { b, h };
}
/** B collects: the message is in the store under the predicted id for B before, B is handed it under
 *  that id, and it leaves the store once B has acknowledged it. */
async function collect(c, m, b, a, predicted, { close = true } = {}) {
  c.fact("the store holds the message under the predicted id for B", await k.stored(m.redis, predicted, b.id.did, docker));
  b.peers.set(a.id.did, k.keysOf(a.id.did).edPub);
  if (!b.session) await b.connect();
  const got = await k.until(() => b.mail.find((x) => x.from === a.id.did), WAIT);
  c.fact("B is handed it under the predicted id", got?.qid === predicted);
  c.fact("it leaves the store after B's acknowledgement", Boolean(await k.until(async () => !(await k.stored(m.redis, predicted, b.id.did, docker)), WAIT, 100)));
  if (close) b.close();
}

const selected = env.CASES ? env.CASES.split(",") : null;
const results = [];
async function kase(id, title, fn, { observedOnly = false } = {}) {
  if (selected && !selected.some((p) => id.startsWith(p))) { results.push({ id, status: "not run" }); return; }
  const c = { expected: [], steps: [], facts: [], notes: [] };
  c.fact = (label, ok) => c.facts.push({ label, ok: Boolean(ok) });
  c.note = (s) => c.notes.push(s);
  let error = null;
  try { await fn(c); } catch (e) { error = e.message; }
  const j = judge(c.expected, c.steps);
  const failedFacts = c.facts.filter((f) => !f.ok).map((f) => `not so: ${f.label}`);
  const status = error || failedFacts.length || j.status === "fail" ? "fail" : observedOnly ? "observed" : j.status;
  results.push({ id, status });
  const steps = c.steps.map((s) => `${s.name}: ${s.answer ? `${s.answer.kind}${s.answer.code ? " " + s.answer.code : ""}${s.answer.ms !== undefined ? ` ${s.answer.ms.toFixed(0)} ms` : ""}` : "-"} ${JSON.stringify(s.outcomes)} rings ${s.deliveries.map((d) => d.handle).join(",") || "none"}`).join(" | ");
  say(`${{ pass: "✓", fail: "✗", open: "?", observed: "·" }[status]} ${status.toUpperCase()} ${id} ${title} — ${steps}${c.notes.length ? " | " + c.notes.join("; ") : ""}`);
  for (const d of [error && `error: ${error}`, ...failedFacts, ...j.diffs].filter(Boolean)) say(`    ${d}`);
}
const isRung = (h) => want("uniform", { rung: 1 }, [h]);

// ── F0 identities ────────────────────────────────────────────────────────────────────────────
await kase("F0.identities", "lengths of the identities in bytes (gateway limit 512)", async (c) => {
  for (const m of [M1, M2].filter(Boolean)) c.note(`${m.name} ${Buffer.byteLength(m.did)} B, R at ${m.name} ${Buffer.byteLength(m.R.did)} B`);
}, { observedOnly: true });
const plain = (m, mode) => async (c) => {
  const { b, h } = await recipient(c, m);
  const a = await party(m, "A");
  const dep = await deposit(c, m, a, "deposit", b.id.did, "mail", mode);
  await ask(c, m, a, "request", b.id.did, [dep.predicted], isRung(h));
  await collect(c, m, b, a, dep.predicted);
};
if (M2) await kase("F0.short-identity", "the 506-byte mediator identity: A and B at M2, routed", plain(M2, "routed"));

// ── F1 one mediator ──────────────────────────────────────────────────────────────────────────
await kase("F1.routed", "A and B at M1, B offline, routed", plain(M1, "routed"));
await kase("F1.direct", "the same, direct", plain(M1, "direct"));
await kase("F1.online", "B connected, handed the mail and not acknowledging it", async (c) => {
  const { b } = await recipient(c, M1);
  await b.connect();                              // B knows no A: it opens nothing and acknowledges nothing
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  c.fact("B was handed the frame", await k.until(() => b.unopened.some((x) => x.sender === a.id.did), WAIT));
  await ask(c, M1, a, "request", b.id.did, [dep.predicted], want("uniform", { online: 1 }));
  c.fact("the message is still in the store", await k.stored(M1.redis, dep.predicted, b.id.did, docker));
  b.close();
});
await kase("F1.connect-then-ask", "deposit, B connects and collects, then the request (B still connected)", async (c) => {
  const { b } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  await collect(c, M1, b, a, dep.predicted, { close: false });
  await ask(c, M1, a, "request", b.id.did, [dep.predicted], want("uniform", { armed: 1 }));
  b.close();
});
await kase("F1.collected", "mail B collected and acknowledged, B offline again", async (c) => {
  const { b } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  await collect(c, M1, b, a, dep.predicted);
  await ask(c, M1, a, "request", b.id.did, [dep.predicted], want("uniform", { armed: 1 }));
});
await kase("F1.same-id", "a second request naming the same id", async (c) => {
  const { b, h } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  await ask(c, M1, a, "first", b.id.did, [dep.predicted], isRung(h));
  await ask(c, M1, a, "second", b.id.did, [dep.predicted], want("uniform", { already_rung: 1 }));
});
await kase("F1.same-doc", "the same Trust Task document again", async (c) => {
  const { b, h } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  const request = await k.taskDoc(k.T.request, { addressee: b.id.did, msgIds: [dep.predicted] }, a.id, M1.did);
  await step(c, M1, "first", isRung(h), async () => ({ request, reply: await a.task(request) }));
  await step(c, M1, "again", want("error:e.p.idConflict"), async () => ({ request, reply: await a.task(request) }));
});
await kase("F1.unknown", "an id never stored", async (c) => {
  const { b } = await recipient(c, M1);
  await ask(c, M1, await party(M1, "A"), "request", b.id.did, ["0".repeat(64)], want("uniform", { armed: 1 }));
});
await kase("F1.mixed", "one stored id and one unknown", async (c) => {
  const { b } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  await ask(c, M1, a, "request", b.id.did, [dep.predicted, "1".repeat(64)], want("uniform", { armed: 1 }));
});
await kase("F1.no-handle", "B has no handle", async (c) => {
  const { b } = await recipient(c, M1, { handle: false });
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  await ask(c, M1, a, "request", b.id.did, [dep.predicted], want("uniform", { no_handle: 1 }));
});
await kase("F1.no-account", "B has no account", async (c) => {
  await ask(c, M1, await party(M1, "A"), "request", k.newDidKey().did, ["2".repeat(64)], want("uniform", { no_account: 1 }));
});
if (env.ADMIN_KEY_FILE) await kase("F1.blocked", "the administrator puts A on B's access list after the deposit", async (c) => {
  const { b } = await recipient(c, M1);
  const a = await party(M1, "A");
  const dep = await deposit(c, M1, a, "deposit", b.id.did, "mail");
  const key = JSON.parse(readFileSync(env.ADMIN_KEY_FILE, "utf8")).secrets[0].privateKeyJwk.d;
  const admin = await party(M1, "admin", k.newDidKey(new Uint8Array(Buffer.from(key, "base64url"))));
  // the mediator keys accounts by DID hash; an admin task needs a key id to check (BLOCK_REMOTE_ADMIN_MSGS), which TSP lacks
  const update = async () => k.taskDoc(k.T.accessList, { did: await k.didHash(b.id.did), add: [await k.didHash(a.id.did)] }, admin.id, M1.did);
  const overTsp = (await admin.task(await update())).doc;
  c.fact("over TSP the administrator's update is refused (e.p.permissionDenied)", overTsp?.type === "problem-report" && overTsp.payload.code === "e.p.permissionDenied");
  const overDidcomm = (await admin.taskDidcomm(await update())).doc;
  c.fact("over DIDComm it is taken (one entry added)", overDidcomm?.type === `${k.T.accessList}#response` && overDidcomm.payload.added?.length === 1);
  admin.close();
  await ask(c, M1, a, "request", b.id.did, [dep.predicted], want("uniform", { blocked: 1 }));
});
// orders (rule 13): deposit → request is F1.routed; deposit → B connects → request is F1.connect-then-ask
await kase("F1.order.request-first", "request before the deposit (armed, then stored)", async (c) => {
  const { b, h } = await recipient(c, M1);
  const a = await party(M1, "A");
  const pre = await a.deposit(b.id.did, "late", "routed", { send: false });   // packed and predicted, not sent
  await ask(c, M1, a, "request", b.id.did, [pre.predicted], want("uniform", { armed: 1 }));
  await step(c, M1, "deposit", want("none", { rung: 1 }, [h]), () => a.resend(pre.outerBytes), { consumesArm: true });
  await collect(c, M1, b, a, pre.predicted);
});
await kase("F1.order.online-between", "request armed, B connects, then the deposit is stored", async (c) => {
  const { b } = await recipient(c, M1);
  const a = await party(M1, "A");
  const pre = await a.deposit(b.id.did, "late", "routed", { send: false });
  await ask(c, M1, a, "request", b.id.did, [pre.predicted], want("uniform", { armed: 1 }));
  await step(c, M1, "B connects", want("none"), () => b.connect());
  await step(c, M1, "deposit", want("none", { online: 1 }), () => a.resend(pre.outerBytes), { consumesArm: true });
  b.close();
});
// limits: the pair (1 per minute) and the addressee's coalescing (15 s); 10 per day and 30 per hour are not run
await kase("F1.limit.pair", "a second message from the same A within the minute", async (c) => {
  const { b, h } = await recipient(c, M1);
  const a = await party(M1, "A");
  const d1 = await deposit(c, M1, a, "deposit 1", b.id.did, "1");
  await ask(c, M1, a, "request 1", b.id.did, [d1.predicted], isRung(h));
  const d2 = await deposit(c, M1, a, "deposit 2", b.id.did, "2");
  await ask(c, M1, a, "request 2", b.id.did, [d2.predicted], want("uniform", { rate_limited: 1 }));
});
await kase("F1.limit.coalesce", "a second sender for the same B within 15 s", async (c) => {
  const { b, h } = await recipient(c, M1);
  const a1 = await party(M1, "A"), a2 = await party(M1, "A");
  const d1 = await deposit(c, M1, a1, "deposit 1", b.id.did, "1");
  await ask(c, M1, a1, "request 1", b.id.did, [d1.predicted], isRung(h));
  const d2 = await deposit(c, M1, a2, "deposit 2", b.id.did, "2");
  await ask(c, M1, a2, "request 2", b.id.did, [d2.predicted], want("uniform", { coalesced: 1 }));
});

// ── F3 queue id ──────────────────────────────────────────────────────────────────────────────
for (const mode of ["routed", "direct"]) await kase(`F3.ids.${mode}`, `wrong ids one by one, then the predicted one (${mode}, a carried sealed-envelope document)`, async (c) => {
  const { b, h } = await recipient(c, M1);
  const a = await party(M1, "A");
  const seal = { rkid: "k1", epk: k.hex(crypto.getRandomValues(new Uint8Array(32))), nonce: "n", ciphertext: k.hex(crypto.getRandomValues(new Uint8Array(64))) };
  const carried = await wrapSealed(seal, { issuer: a.id.did, recipient: b.id.did, since: Date.now() });
  const text = new TextDecoder().decode(carried.bytes);
  const dep = await deposit(c, M1, a, "deposit", b.id.did, text, mode);
  const repacked = await a.deposit(b.id.did, text, mode, { send: false });
  for (const [name, id] of [["hash of the binary bytes", dep.innerHash], ["id of a second packing", repacked.predicted], ["sealedEnvelopeId", carried.outerId]]) {
    await ask(c, M1, a, name, b.id.did, [id], want("uniform", { armed: 1 }));
  }
  await ask(c, M1, a, "predicted id", b.id.did, [dep.predicted], isRung(h));
  await collect(c, M1, b, a, dep.predicted);
});

// ── F3 proofs, in the mode the running mediator reports ──────────────────────────────────────
const other = k.newDidKey();
const old = new Date(Date.now() - 600_000);
const proofs = {
  valid: [{}, { set: "taken", request: "uniform" }],
  none: [{ sign: null }, { set: { warn: "taken", enforce: "taken" }, request: "error:e.p.proofRequired" }],
  wrongSig: [{ sign: { key: other.edSecret } }, { set: { warn: "taken", enforce: "e.p.proofInvalid" }, request: "error:e.p.proofInvalid" }],
  assertionMethod: [{ sign: { purpose: "assertionMethod" } }, { set: { warn: "taken", enforce: "taken" }, request: "error:e.p.proofInvalid" }],
  foreignIssuer: [{ issuer: other.did, sign: { vm: other.edVm, key: other.edSecret } }, { set: { warn: "taken", enforce: "e.p.identityMismatch" }, request: "error:e.p.identityMismatch" }],
  expired: [{ issuedAt: old, sign: { created: old.toISOString().slice(0, 19) + "Z" } }, { set: { warn: "taken", enforce: "e.p.expired" }, request: "error:e.p.expired" }],
};
for (const [name, [opts, exp]] of Object.entries(proofs)) {
  const setWant = typeof exp.set === "string" ? exp.set : exp.set[M1.mode];
  await kase(`F3.proof.set.${name}`, `wake/set, ${M1.mode}, ${name}`, async (c) => {
    if (!setWant) throw new Error(`no expectation for mode ${M1.mode}`);
    const b = await party(M1, "B");
    const doc = await k.taskDoc(k.T.set, { wakeHandle: { gateway: M1.R.did, handle: `h-${n}` } }, b.id, M1.did, opts);
    const r = (await b.task(doc)).doc;
    b.close();
    c.note(`answer ${r?.type === "problem-report" ? r.payload.code : r?.type === SET_RESPONSE ? JSON.stringify(r.payload) : "none"}`);
    c.fact(`answered ${setWant}`, setWant === "taken" ? r?.type === SET_RESPONSE && r.threadId === doc.id && JSON.stringify(r.payload) === '{"wakeCapable":true}' : r?.type === "problem-report" && r.payload.code === setWant);
  });
  await kase(`F3.proof.request.${name}`, `wake/request, ${M1.mode}, ${name}`, async (c) => {
    const { b } = await recipient(c, M1);
    await ask(c, M1, await party(M1, "A"), "request", b.id.did, ["3".repeat(64)], want(exp.request, exp.request === "uniform" ? { armed: 1 } : {}), opts);
  });
}

// ── what the run says, and what it does not ──────────────────────────────────────────────────
const byOutcome = {};
for (const s of ledger.steps) if (s.answer?.ms !== undefined) (byOutcome[`${s.answer.kind}:${Object.keys(s.outcomes).join("+") || "-"}`] ??= []).push(s.answer.ms);
say(`answer times per request, from the send to the answer's arrival: ${Object.entries(byOutcome).map(([o, xs]) => `${o} ${xs.map((x) => x.toFixed(0)).join("/")} ms`).join("; ")}`);
const count = (s) => results.filter((r) => r.status === s).length;
const ran = results.length - count("not run");
say(`${ran} of ${results.length} cases run: ${count("pass")} pass, ${count("fail")} fail, ${count("open")} open, ${count("observed")} observed only, ${count("not run")} not run; window for what must not happen: ${QUIET} ms after the awaited events`);
for (const m of [M1, M2]) m?.r.close();
if (ran === 0) { console.error("live-wake-probe: CASES selects no case"); process.exit(2); }
process.exit(count("fail") ? 1 : count("open") ? 3 : 0);
