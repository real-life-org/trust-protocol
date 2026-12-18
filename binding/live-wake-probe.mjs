#!/usr/bin/env node
// live-wake-probe.mjs — waking at the mediator (messaging/wake/set/0.1, messaging/wake/request/0.1,
// mediator 0.66.0), measured against local test mediators with an observable test receiver in
// place of the push gateway. Part 1 of the wake test bench (binding/README.md, "Waking").
//
// The test receiver R is a DIDComm account at the mediator (did:peer:2, DIDCommMessaging service
// naming the mediator, keyAgreement), so `wake/set` takes it as gateway. It records every
// `push/wake` the mediator sends it, one by one, with the handle it names, the document id, and
// whether issuer, recipient and proof hold. "Rung" is said only of a ring R holds for the handle
// of the account in question, never from a metric alone. The
// mediator's decision is read per case from wake_requests_total{outcome}, one request at a time.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… [MEDIATOR_DID_2=…] [CASES=F1,F3] [LONG=1] node live-wake-probe.mjs
//   DOCKER="flatpak-spawn --host docker"   how to reach `docker exec` for the metrics (default docker)
//   ADMIN_KEY_FILE=test-mediator/setup/conf/admin-monitor.json   the local administrator (F1 block)
//   VERIFICATION=warn|enforce   the mode M1 runs with (TRUST_TASK_VERIFICATION in its compose)
//
// Only 127.0.0.1 is spoken to (wake-kit LOCAL_ONLY; the mediators' DIDs name nothing else).
import { readFileSync } from "node:fs";
import { pack as tspPack } from "@openvtc/vti-tsp-js";
import * as k from "./wake-kit.mjs";
import { deriveWireIdentities } from "./vti-wire.mjs";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-wake-probe: skipped (set RLTP_LIVE_MEDIATOR=1)"); process.exit(0); }
const env = process.env;
if (!env.MEDIATOR_DID) { console.error("live-wake-probe: MEDIATOR_DID (the local test mediator) is required"); process.exit(2); }
const only = env.CASES ? env.CASES.split(",") : null;
const run = (id) => !only || only.some((p) => id.startsWith(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}] ${s}`);
const failures = [];
const timings = [];
const docker = env.DOCKER?.split(" ");

/** One mediator with its own test receiver R. */
async function mediator(name, did, container) {
  const R = k.newPeer2([{ kind: "didcomm-service", address: did }]);
  const r = await new k.Party(`R@${name}`, R, did).connect();
  say(`${name}: ${did.length} B DID; R ${R.did.length} B DID (DIDCommMessaging → ${name})`);
  return { name, did, container, R, r };
}
/** Every push/wake R holds for `handle`, one entry per ring document, with how often it was handed over. */
async function ringsFor(m, handle) {
  const by = new Map();
  for (const x of m.r.mediatorMsgs) {
    const d = x.message.body;
    if (d?.type !== k.T.pushWake || d.payload?.handle !== handle) continue;
    const e = by.get(d.id) ?? { id: d.id, deliveries: 0, qid: x.qid, payload: d.payload, ok: d.issuer === m.did && d.recipient === m.R.did && await k.verifyProof(d, m.did) && x.message.from === m.did };
    e.deliveries++;
    by.set(d.id, e);
  }
  return [...by.values()];
}
const metrics = (m) => k.metrics(m.container, docker);

let n = 0;
/** A fresh account B at `m` with its own handle at R (or none); B is not connected afterwards. */
async function recipient(m, { handle = true, id = k.newDidKey() } = {}) {
  const b = await new k.Party(`B${++n}`, id, m.did).connect();
  const h = handle ? `h-${n}-${crypto.randomUUID().slice(0, 8)}` : null;
  if (h) {
    const set = await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: m.R.did, handle: h } }, id, m.did));
    if (set.doc?.payload?.wakeCapable !== true) throw new Error(`wake/set not taken: ${JSON.stringify(set.doc?.payload)}`);
  }
  b.close();
  return { b, id, h };
}
const sender = async (m, id = k.newDidKey()) => new k.Party(`A${++n}`, id, m.did).connect();
/** Send one wake/request and keep the answer and its time. */
async function ask(a, m, addressee, ids, opts = {}) {
  const res = await a.task(await k.taskDoc(k.T.request, { addressee, msgIds: ids }, a.id, m.did, opts));
  return { type: res.doc?.type?.split("/spec/")[1] ?? res.doc?.type ?? "(none)", payload: res.doc?.payload, ms: res.ms };
}

/**
 * One case: `act` does its steps and returns { m, h, answer?, b?, predicted? }; after `wait` ms the
 * outcome counter and R's rings for this handle are read and compared with `expect`
 * ({ outcome, rings }); `expect` absent: observed only.
 */
async function kase(id, title, act, { expect, wait = 1500 } = {}) {
  if (!run(id)) return;
  const ms = [];
  for (const mm of env.MEDIATOR_DID_2 ? [M1, M2] : [M1]) ms.push(await metrics(mm));
  let r;
  try { r = await act(); } catch (e) { failures.push(id); say(`✗ ${id} ${title}: ${e.message}`); return; }
  await sleep(wait);
  const delta = k.delta(ms[r.m === M2 ? 1 : 0], await metrics(r.m));
  const rings = r.h ? await ringsFor(r.m, r.h) : [];
  if (r.answer) timings.push({ id, ms: r.answer.ms, outcome: Object.keys(delta).filter((x) => x.startsWith("req:")).join("+") });
  let mail = "";
  if (r.b && r.predicted) {
    r.b.peers.set(r.a.id.did, k.keysOf(r.a.id.did).edPub);
    if (!r.b.session) await r.b.connect();
    await sleep(800);
    const got = r.b.mail.filter((x) => x.from === r.a.id.did);
    mail = `; B holds ${got.length} from A, predicted id ${got.some((x) => x.qid === r.predicted) ? "=" : "≠"} stored id`;
    r.b.close();
  }
  const seen = `answer ${r.answer ? `${r.answer.type} ${JSON.stringify(r.answer.payload)} ${r.answer.ms.toFixed(0)} ms` : "-"}; metrics ${JSON.stringify(delta)}; rings for ${r.h ?? "-"}: ${rings.length}${rings.length ? ` (${rings.map((x) => `${x.ok ? "valid" : "INVALID"}, handed ${x.deliveries}×`).join("; ")})` : ""}${mail}${r.note ? "; " + r.note : ""}`;
  let verdict = "observed";
  if (expect) {
    const ok = (expect.outcome === undefined || (delta[`req:${expect.outcome}`] ?? 0) >= 1)
      && (expect.rings === undefined || (rings.length === expect.rings && rings.every((x) => x.ok)))
      && (expect.answer === undefined || r.answer?.type === expect.answer)
      && (!mail || !mail.includes("≠"));
    verdict = ok ? "PASS" : "FAIL";
    if (!ok) failures.push(id);
  }
  say(`${verdict === "FAIL" ? "✗" : verdict === "PASS" ? "✓" : "·"} ${id} ${title} — ${seen}`);
  return { r, delta, rings };
}
const R = "messaging/wake/request/0.1#response";
/** A deposits for B and asks; the common shape of most cases. */
const plain = (m, { mode = "routed", before, between } = {}) => async () => {
  const { b, id, h } = await recipient(m);
  const a = await sender(m);
  await sleep(300);
  const dep = await a.deposit(id.did, `for ${id.did.slice(-6)}`, mode);
  await sleep(300);
  await before?.({ a, b, dep });
  const answer = await ask(a, m, id.did, [dep.predicted]);
  await between?.({ a, b, dep });
  return { m, h, a, b, answer, predicted: dep.predicted };
};

const M1 = await mediator("M1", env.MEDIATOR_DID, env.MEDIATOR_CONTAINER ?? "mediator-test");
const M2 = env.MEDIATOR_DID_2 ? await mediator("M2", env.MEDIATOR_DID_2, env.MEDIATOR_CONTAINER_2 ?? "mediator-test-2") : null;
say(`F0: production mediator DID (web-of-trust deploy/mediator) for comparison: 81 B; gateway limit 512 B`);

// ── F1 one mediator (routed, direct) ─────────────────────────────────────────────────────────
await kase("F1.routed", "A and B at M1, B offline, routed", plain(M1), { expect: { outcome: "rung", rings: 1, answer: R } });
await kase("F1.direct", "the same, direct", plain(M1, { mode: "direct" }), { expect: { outcome: "rung", rings: 1, answer: R } });
await kase("F1.online", "B connected", async () => {
  const { b, id, h } = await recipient(M1);
  await b.connect();
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x");
  await sleep(300);
  const answer = await ask(a, M1, id.did, [dep.predicted]);
  await sleep(500); b.close();
  return { m: M1, h, answer };
}, { expect: { rings: 0, answer: R } });
await kase("F1.same-id", "a second request naming the same queue id", plain(M1, {
  between: async ({ a, b, dep }) => { await sleep(1500); await ask(a, M1, b.id.did, [dep.predicted]); },
}), { expect: { outcome: "already_rung", rings: 1 }, wait: 2000 });
await kase("F1.same-doc", "the same Trust Task document sent again", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x");
  await sleep(300);
  const doc = await k.taskDoc(k.T.request, { addressee: id.did, msgIds: [dep.predicted] }, a.id, M1.did);
  await a.task(doc);
  await sleep(1000);
  const again = await a.task(doc);
  return { m: M1, h, answer: { type: again.doc?.type?.split("/spec/")[1] ?? again.doc?.type, payload: again.doc?.payload, ms: again.ms } };
});
await kase("F1.unknown", "an id that was never stored", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  return { m: M1, h, answer: await ask(a, M1, id.did, ["0".repeat(64)]) };
}, { expect: { outcome: "armed", rings: 0, answer: R } });
await kase("F1.collected", "mail B has collected and acknowledged", plain(M1, {
  before: async ({ a, b }) => { b.peers.set(a.id.did, k.keysOf(a.id.did).edPub); await b.connect(); await sleep(800); b.close(); await sleep(300); },
}), { expect: { rings: 0, answer: R } });
await kase("F1.mixed", "one stored id and one unknown", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x");
  await sleep(300);
  return { m: M1, h, answer: await ask(a, M1, id.did, [dep.predicted, "1".repeat(64)]) };
}, { expect: { outcome: "armed", rings: 0 } });
await kase("F1.no-handle", "B has no handle", async () => {
  const { id } = await recipient(M1, { handle: false });
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x");
  await sleep(300);
  return { m: M1, answer: await ask(a, M1, id.did, [dep.predicted]) };
}, { expect: { outcome: "no_handle", answer: R } });
await kase("F1.no-account", "B has no account", async () => {
  const a = await sender(M1);
  return { m: M1, answer: await ask(a, M1, k.newDidKey().did, ["2".repeat(64)]) };
}, { expect: { outcome: "no_account", answer: R } });
if (env.ADMIN_KEY_FILE) await kase("F1.blocked", "the administrator puts A on B's access list after the deposit", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x");
  await sleep(300);
  const adm = JSON.parse(readFileSync(env.ADMIN_KEY_FILE, "utf8"));
  const admin = await new k.Party("admin", k.newDidKey(new Uint8Array(Buffer.from(adm.secrets[0].privateKeyJwk.d, "base64url"))), M1.did).connect();
  // by DID hash, as the mediator keys its accounts; over TSP the mediator refuses an admin task (no key id to check)
  const upd = await admin.taskDidcomm(await k.taskDoc(k.T.accessList, { did: await k.didHash(id.did), add: [await k.didHash(a.id.did)] }, admin.id, M1.did));
  admin.close();
  return { m: M1, h, answer: await ask(a, M1, id.did, [dep.predicted]), note: `access-list/update answered ${upd.doc?.type?.split("/spec/")[1]} ${JSON.stringify(upd.doc?.payload)}` };
}, { expect: { outcome: "blocked", rings: 0, answer: R } });

// orders (rule 13): request → deposit, deposit → request (F1.routed), B online between deposit and
// request (F1.online), B online between request and the stored message's evaluation
await kase("F1.order.request-first", "request before the deposit (armed, then stored)", async () => {
  const { b, id, h } = await recipient(M1);
  const a = await sender(M1);
  // the predicted id is known before anything is sent: pack, predict, ask, then send the same bytes
  const pre = await a.deposit(id.did, "late", "routed", { send: false });
  const answer = await ask(a, M1, id.did, [pre.predicted]);
  await sleep(1000);
  a.resend(pre.outerBytes);
  return { m: M1, h, a, b, answer, predicted: pre.predicted };
}, { expect: { outcome: "rung", rings: 1 }, wait: 2500 });
await kase("F1.order.online-between", "request armed, B connects, then the deposit is stored", async () => {
  const { b, id, h } = await recipient(M1);
  const a = await sender(M1);
  const pre = await a.deposit(id.did, "late", "routed", { send: false });
  const answer = await ask(a, M1, id.did, [pre.predicted]);
  b.peers.set(a.id.did, k.keysOf(a.id.did).edPub);
  await b.connect();
  a.resend(pre.outerBytes);
  await sleep(1500); b.close();
  return { m: M1, h, answer, note: `B was handed ${b.mail.length}` };
}, { expect: { rings: 0 }, wait: 2000 });

// limits: per pair (1/min) and per addressee coalescing (15 s); 10 per day and 30 per hour are read from the source, not run
await kase("F1.limit.pair", "a second message from the same A within the minute", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const d1 = await a.deposit(id.did, "1"); await sleep(300);
  await ask(a, M1, id.did, [d1.predicted]); await sleep(1500);
  const d2 = await a.deposit(id.did, "2"); await sleep(300);
  return { m: M1, h, answer: await ask(a, M1, id.did, [d2.predicted]) };
}, { expect: { outcome: "rate_limited", rings: 1 } });
await kase("F1.limit.coalesce", "a second sender for the same B within 15 s", async () => {
  const { id, h } = await recipient(M1);
  const a1 = await sender(M1), a2 = await sender(M1);
  const d1 = await a1.deposit(id.did, "1"); await sleep(300);
  await ask(a1, M1, id.did, [d1.predicted]); await sleep(1500);
  const d2 = await a2.deposit(id.did, "2"); await sleep(300);
  return { m: M1, h, answer: await ask(a2, M1, id.did, [d2.predicted]) };
}, { expect: { outcome: "coalesced", rings: 1 } });

// ── F3 queue id and proof ────────────────────────────────────────────────────────────────────
await kase("F3.counter", "wrong ids: hash of the binary bytes, a new packing, a UUID", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "same text"); await sleep(300);
  const repack = await a.deposit(id.did, "same text", "routed", { send: false });
  const wrong = { binary: dep.innerHash, repacked: repack.predicted, uuid: crypto.randomUUID() };
  const answers = [];
  for (const w of Object.values(wrong)) answers.push((await ask(a, M1, id.did, [w])).type);
  await sleep(1500);
  const before = (await ringsFor(M1, h)).length;
  const answer = await ask(a, M1, id.did, [dep.predicted]);
  return { m: M1, h, answer, note: `rings after the three wrong ids: ${before}; their answers ${answers.join(", ")}` };
}, { expect: { outcome: "rung", rings: 1 } });
const mode = env.VERIFICATION ?? "warn";
const variants = (other) => ({
  valid: {}, none: { sign: null }, wrongSig: { sign: { key: other.edSecret } }, assertionMethod: { sign: { purpose: "assertionMethod" } },
  foreignIssuer: { issuer: other.did, sign: { vm: other.edVm, key: other.edSecret } }, expired: { issuedAt: new Date(Date.now() - 600_000), sign: { created: new Date(Date.now() - 600_000).toISOString().slice(0, 19) + "Z" } },
});
if (run("F3.proof")) for (const [name, opts] of Object.entries(variants(k.newDidKey()))) {
  await kase(`F3.proof.set.${name}`, `wake/set, ${mode}, proof ${name}`, async () => {
    const b = await new k.Party(`B${++n}`, k.newDidKey(), M1.did).connect();
    const r = await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: M1.R.did, handle: `h-${n}` } }, b.id, M1.did, opts));
    b.close();
    return { m: M1, answer: { type: r.doc?.type?.split("/spec/")[1] ?? r.doc?.type ?? "(none)", payload: r.doc?.payload, ms: r.ms } };
  }, { wait: 300 });
  await kase(`F3.proof.request.${name}`, `wake/request, ${mode}, proof ${name}`, async () => {
    const { id } = await recipient(M1);
    const a = await sender(M1);
    return { m: M1, answer: await ask(a, M1, id.did, ["3".repeat(64)], opts) };
  }, { wait: 300 });
}

// ── F6 several relationships and devices ───────────────────────────────────────────────────
await kase("F6.one-handle-two-dids", "one device, two connection DIDs, one handle, both written to at once", async () => {
  const h = `h-shared-${crypto.randomUUID().slice(0, 8)}`;
  const set = async (id) => { const b = await new k.Party(`B${++n}`, id, M1.did).connect(); const r = await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: M1.R.did, handle: h } }, id, M1.did)); b.close(); return r.doc?.payload?.wakeCapable; };
  const b1 = k.newDidKey(), b2 = k.newDidKey();
  const caps = [await set(b1), await set(b2)];
  const a1 = await sender(M1), a2 = await sender(M1);
  const [d1, d2] = [await a1.deposit(b1.did, "1"), await a2.deposit(b2.did, "2")];
  await sleep(300);
  await Promise.all([ask(a1, M1, b1.did, [d1.predicted]), ask(a2, M1, b2.did, [d2.predicted])]);
  return { m: M1, h, note: `wakeCapable ${caps.join("/")}` };
}, { expect: { rings: 2 } });
await kase("F6.two-devices-one-did", "two devices, the same connection DID, two handles", async () => {
  const id = k.newDidKey();
  const one = await recipient(M1, { id });
  const two = await recipient(M1, { id });
  const a = await sender(M1);
  const dep = await a.deposit(id.did, "x"); await sleep(300);
  await ask(a, M1, id.did, [dep.predicted]);
  await sleep(1500);
  const first = (await ringsFor(M1, one.h)).length;
  if (first !== 0) throw new Error(`the first device's handle was rung ${first}×`);
  return { m: M1, h: two.h, note: "rings for the first device's handle: 0" };
}, { expect: { rings: 1 } });
await kase("F6.change-clear-reset", "handle changed, cleared, set again after a new login", async () => {
  const { b, id, h } = await recipient(M1);
  await b.login(); await b.connect();
  const h2 = `${h}-2`;
  await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: M1.R.did, handle: h2 } }, id, M1.did));
  await b.task(await k.taskDoc(k.T.set, {}, id, M1.did));
  b.close();
  const a = await sender(M1);
  const d1 = await a.deposit(id.did, "1"); await sleep(300);
  const cleared = await ask(a, M1, id.did, [d1.predicted]);
  await sleep(1000);
  const counts = [(await ringsFor(M1, h)).length, (await ringsFor(M1, h2)).length];
  b.auth = null; await b.connect();
  const h3 = `${h}-3`;
  await b.task(await k.taskDoc(k.T.set, { wakeHandle: { gateway: M1.R.did, handle: h3 } }, id, M1.did));
  b.close();
  const a2 = await sender(M1);
  const d2 = await a2.deposit(id.did, "2"); await sleep(300);
  return { m: M1, h: h3, answer: await ask(a2, M1, id.did, [d2.predicted]), note: `after clearing: answer ${cleared.type}, rings h1/h2 ${counts.join("/")}` };
}, { expect: { outcome: "rung", rings: 1 } });

// ── F7 the test receiver away ────────────────────────────────────────────────────────────────
await kase("F7.receiver-away", "R closed before the deposit, back after the ring", async () => {
  M1.r.close();
  const c = plain(M1);
  const res = await c();
  await sleep(1500);
  const whileAway = (await ringsFor(M1, res.h)).length;
  await M1.r.connect();
  await sleep(1500);
  const after = await ringsFor(M1, res.h);
  // the stock client does not acknowledge an unthreaded mediator message: once more, then acknowledged
  M1.r.close(); await M1.r.connect(); await sleep(1500);
  const again = (await ringsFor(M1, res.h))[0]?.deliveries ?? 0;
  if (after[0]) await M1.r.session._ackReceived([after[0].qid]);
  await sleep(500); M1.r.close(); await M1.r.connect(); await sleep(1500);
  const acked = (await ringsFor(M1, res.h))[0]?.deliveries ?? 0;
  return { ...res, note: `rings while away: ${whileAway}; handed after return ${after[0]?.deliveries ?? 0}×, after a reconnect ${again}×, after an explicit ack and a reconnect ${acked}×` };
}, { expect: { outcome: "rung", rings: 1 } });

// ── F8 unwanted rings ────────────────────────────────────────────────────────────────────────
await kase("F8.ack-wakes", "B's acknowledgement back to A, with a request as a deposit hook would send it", async () => {
  const A = await recipient(M1);                 // A: account with a handle, offline after sending
  const { id: bId } = await recipient(M1);
  const a = await sender(M1, A.id);
  const d = await a.deposit(bId.did, "doc"); await sleep(300); a.close();
  const b = await sender(M1, bId);
  b.peers.set(A.id.did, k.keysOf(A.id.did).edPub); await sleep(800);
  const ack = await b.deposit(A.id.did, "ack"); await sleep(300);
  const answer = await ask(b, M1, A.id.did, [ack.predicted]);
  return { m: M1, h: A.h, answer, note: `B collected ${b.mail.length} (id ${b.mail[0]?.qid === d.predicted ? "=" : "≠"} predicted)` };
}, { expect: { outcome: "rung", rings: 1 } });
await kase("F8.repack", "the same content packed and deposited twice", async () => {
  const { id, h } = await recipient(M1);
  const a = await sender(M1);
  const d1 = await a.deposit(id.did, "same"); const d2 = await a.deposit(id.did, "same"); await sleep(300);
  const answers = [await ask(a, M1, id.did, [d1.predicted]), await ask(a, M1, id.did, [d2.predicted])];
  return { m: M1, h, answer: answers[1], note: `two ids (${d1.predicted !== d2.predicted ? "different" : "SAME"})` };
}, { expect: { outcome: "rate_limited", rings: 1 } });

// ── F2 guest at a foreign mediator (M2), no relay between M1 and M2 ──────────────────────────
async function exists(m, did) {           // the operator's view: no_account vs no_handle for a request naming `did`
  const o = await sender(m); const before = await metrics(m);
  await ask(o, m, did, ["4".repeat(64)]); await sleep(800); o.close();
  const d = k.delta(before, await metrics(m));
  return d["req:no_account"] ? "no account" : d["req:no_handle"] ? "account" : JSON.stringify(d);
}
if (M2) for (const form of ["peer2", "didkey"]) {
  const guestId = async () => form === "peer2"
    ? k.newPeer2([{ kind: "tsp-mediator", address: M1.did }])
    : (await deriveWireIdentities(crypto.getRandomValues(new Uint8Array(32)), M2.did, crypto.getRandomValues(new Uint8Array(32)))).conn;
  await kase(`F2.${form}.guest`, `A (${form}, home M1) as a guest at M2 deposits for B and asks M2`, async () => {
    const raw = await guestId();
    const aId = form === "peer2" ? raw : k.newDidKey(raw.edSecret);   // the carrier-derived connection DID, as a Party takes it
    if (aId.did !== raw.did) throw new Error("the derived did:key and the Party's differ");
    const home = await sender(M1, aId); home.close();
    const { b, id, h } = await recipient(M2);
    const pre = await exists(M2, aId.did);
    const a = await sender(M2, aId);
    await sleep(300);
    const dep = await a.deposit(id.did, "guest mail");
    await sleep(300);
    const answer = await ask(a, M2, id.did, [dep.predicted]);
    a.close();
    await sleep(500);
    return { m: M2, h, a, b, answer, predicted: dep.predicted, note: `A at M2 before login: ${pre}; after logout: ${await exists(M2, aId.did)}; A's DID ${aId.did.length} B` };
  }, { expect: { outcome: "rung", rings: 1, answer: R } });
}
if (M2) await kase("F2.return", "B (home M2) answers as a guest at M1; A (home M1, handle at M1) is rung there", async () => {
  const A = await recipient(M1);
  const bId = k.newDidKey();
  const bHome = await sender(M2, bId); bHome.close();
  const b = await sender(M1, bId);
  const dep = await b.deposit(A.id.did, "answer"); await sleep(300);
  const answer = await ask(b, M1, A.id.did, [dep.predicted]);
  return { m: M1, h: A.h, a: b, b: A.b, answer, predicted: dep.predicted };
}, { expect: { outcome: "rung", rings: 1, answer: R } });
if (M2) await kase("F2.foreign-post", "after the guest login, M2 accepts mail for A", async () => {
  const aId = k.newDidKey();
  (await sender(M2, aId)).close();
  const o = await sender(M2);
  const dep = await o.deposit(aId.did, "to the guest account"); await sleep(500);
  const a = new k.Party("A", aId, M2.did); a.peers.set(o.id.did, k.keysOf(o.id.did).edPub); await a.connect(); await sleep(800); a.close();
  return { m: M2, note: `A, logging in at M2 again, is handed ${a.mail.length} (id ${a.mail[0]?.qid === dep.predicted ? "=" : "≠"} predicted)` };
});
if (M2) await kase("F2.accountless", "a DID that never logged in at M2 asks M2 over DIDComm, and over TSP without a session", async () => {
  const { id, h } = await recipient(M2);
  const g = await sender(M2); const dep = await g.deposit(id.did, "x"); g.close(); await sleep(300);
  const F = k.newPeer2([{ kind: "didcomm-service", address: M1.did }]);
  const f = await sender(M1, F);                 // F's home is M1, where an answer would have to arrive
  const before = await exists(M2, F.did);
  const doc = await k.taskDoc(k.T.request, { addressee: id.did, msgIds: [dep.predicted] }, F, M2.did);
  const med = k.keysOf(M2.did);
  const url = new URL(M2.r.auth.mediator.restEndpoint + "/inbound");
  if (url.hostname !== "127.0.0.1") throw new Error(`not local: ${url}`);
  const packed = (await k.didcommTask(doc, F, M2.did)).jwe;
  const t1 = performance.now();
  const viaDidcomm = await fetch(url, { method: "POST", headers: { "content-type": "application/didcomm-encrypted+json" }, body: packed, redirect: "error" });
  const didcommMs = performance.now() - t1;
  const tsp = await tspPack(new TextEncoder().encode(JSON.stringify(await k.taskDoc(k.T.request, { addressee: id.did, msgIds: [dep.predicted] }, F, M2.did))), F.did, M2.did, { senderSigningKey: F.edSecret, receiverEncryptionKey: med.xPub });
  const viaTsp = await fetch(url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: tsp.bytes, redirect: "error" });
  await sleep(2000);
  f.close();
  return { m: M2, h, note: `DIDComm HTTP ${viaDidcomm.status} ${(await viaDidcomm.text()).slice(0, 120)} (${didcommMs.toFixed(0)} ms); TSP without session HTTP ${viaTsp.status} ${(await viaTsp.text()).slice(0, 160)}; answers F got at M1: ${f.mediatorMsgs.filter((x) => x.message.body?.type?.includes("wake/request")).length + f.answers.size}; F at M2 before ${before}, after ${await exists(M2, F.did)}` };
});

// ── LONG: windows of 120 s, 300 s and 600 s ──────────────────────────────────────────────────
if (env.LONG === "1") {
  await kase("LONG.stale-arm-ringexpiry", "after 610 s: stale id; armed request expired; ring stored while R away", async () => {
    const { id, h } = await recipient(M1);
    const a = await sender(M1);
    const dep = await a.deposit(id.did, "old"); await sleep(300);
    await ask(a, M1, id.did, ["5".repeat(64)]);   // armed, expires after 120 s
    const away = await recipient(M1); M1.r.close();
    const a2 = await sender(M1); const d2 = await a2.deposit(away.id.did, "x"); await sleep(300);
    await ask(a2, M1, away.id.did, [d2.predicted]);
    say("LONG: waiting 610 s");
    await sleep(610_000);
    await M1.r.connect(); await sleep(1500);
    return { m: M1, h, answer: await ask(a, M1, id.did, [dep.predicted]), note: `ring stored for R while away, handed after 610 s: ${(await ringsFor(M1, away.h)).length}` };
  }, { expect: { outcome: "stale", rings: 0 }, wait: 2000 });
}

const by = (o) => { const xs = timings.filter((t) => t.outcome === o).map((t) => t.ms).sort((x, y) => x - y); return xs.length ? `${o || "(none)"} n=${xs.length} min ${xs[0].toFixed(0)} median ${xs[xs.length >> 1].toFixed(0)} max ${xs.at(-1).toFixed(0)} ms` : ""; };
say(`answer times by the outcome counted for the case: ${[...new Set(timings.map((t) => t.outcome))].map(by).join("; ")}`);
say(failures.length ? `✗ ${failures.length} case(s) failed: ${failures.join(", ")}` : "✓ every case with an expectation held");
for (const m of [M1, M2]) m?.r.close();
process.exit(failures.length ? 1 : 0);
