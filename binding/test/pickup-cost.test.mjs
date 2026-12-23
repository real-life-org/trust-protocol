// The pure part of live-pickup-cost-probe.mjs (pickup-cost.mjs), without a mediator. Every result has three ways out:
// each block passes real values, and a missing or malformed piece of evidence must end undetermined.
import { test } from "node:test";
import assert from "node:assert/strict";
import { conclude, countOf, finish, judgeFetch, judgeStatus, openLog, percentile, readAnswer, readDeposit, readFetch, readSettings, shuffled, summarize } from "../pickup-cost.mjs";

const A = "did:key:zA", B = "did:key:zB";
const hA = "aaaa", hB = "bbbb";                       // the accounts' addresses as the mediator names them
const item = (id, to, digestOk = true) => ({ id, to, digestOk });
const page = (...items) => ({ ok: true, limit: 100, items });
const st = (count, did = A) => ({ recipient_did: did, message_count: count });
const INVALID_COUNTS = [null, false, true, "", "2", [], [2], -1, 1.5, Number.NaN, Infinity, 2 ** 53, undefined];

// ── a status's count is a non-negative safe integer as sent, or no count ───────────────────────────────────
test("count: real 0 and 2 are counts; null, false, true, '', '2', [], -1, 1.5, NaN, 2^53, missing are none", () => {
  assert.equal(countOf(st(0)), 0); assert.equal(countOf(st(2)), 2);
  for (const c of INVALID_COUNTS) assert.equal(countOf(st(c)), null, `count ${JSON.stringify(c)}`);
  assert.equal(countOf(null), null);
});
test("status: real 0 is empty and 2 is mail where 0 and 2 were stored; every invalid count is no-answer", () => {
  assert.equal(judgeStatus(A, 0, st(0)).outcome, "empty");
  assert.equal(judgeStatus(A, 2, st(2)).outcome, "mail");
  for (const c of INVALID_COUNTS) for (const expected of [0, 1]) assert.equal(judgeStatus(A, expected, st(c)).outcome, "no-answer", `count ${JSON.stringify(c)}`);
  assert.equal(judgeStatus(A, 0, null).outcome, "no-answer");
});

test("status: a count that differs from what was stored for this account is a mismatch, both ways", () => {
  assert.equal(judgeStatus(A, 2, st(1)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 0, st(2)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 2, st(0)).outcome, "mismatch");
});
test("status: a status of another recipient or without one is foreign", () => {
  assert.equal(judgeStatus(A, 0, st(0, B)).outcome, "foreign"); assert.equal(judgeStatus(A, 0, { message_count: 0 }).outcome, "foreign");
});

// ── the deposit ───────────────────────────────────────────────────────────────────────────────────
const D = "did:key:zR", ID = "f".repeat(64);
// bodies as recorded from the test mediator 0.66.0 on 23 December 2026 (ids shortened): the status is named again in `httpCode`
const ok = (data, httpCode = 200) => JSON.stringify({ sessionId: "s", httpCode, errorCode: 0, errorCodeStr: "NA", message: "Success", data });
const err = (httpCode, code, { errorCode = 95, type = "DIDCommProblemReport" } = {}) => JSON.stringify({ sessionId: "s", httpCode, errorCode, errorCodeStr: type, message: JSON.stringify({ code, comment: "Too many messages already waiting for this recipient" }) });
const storedBody = (list = [[D, ID]], errors = [], httpCode = 200) => ok({ Stored: { messages: list, errors } }, httpCode);
const read = (status, text) => readDeposit(readAnswer({ status, text }), D, ID);
const undetermined = (r, re) => { assert.equal(r.state, "undetermined"); assert.match(r.why, re); };
test("deposit: stored only on HTTP 200 with a success that names exactly this recipient and id", () => {
  assert.equal(read(200, storedBody()).state, "stored");
  undetermined(read(503, storedBody()), /HTTP status 503, but the body names 200/);              // the same body on 503
  undetermined(read(503, storedBody(undefined, [], 503)), /neither a success nor an error/);     // and where the body says 503 too
  undetermined(read(202, storedBody(undefined, [], 202)), /neither a success nor an error/);
  undetermined(read(200, JSON.stringify({ data: { Stored: { messages: [[D, ID]], errors: [] } } })), /names none/);
  undetermined(read(200, storedBody([[D, "0".repeat(64)]])), /not name exactly/);
  undetermined(read(200, storedBody([["did:key:zOther", ID]])), /not name exactly/);
  undetermined(read(200, storedBody([[D, ID]], [[D, "store failed"]])), /with 1 error/);
  undetermined(read(200, ok({ Forwarded: null })), /without a Stored list/);
});
test("deposit: refused only by a DIDComm problem report whose code and status are a refusal", () => {
  for (const code of ["e.p.limits.queue.peer", "e.p.limits.queue.sender", "e.p.limits.queue.recipient"]) {
    const r = read(503, err(503, code)); assert.equal(r.state, "refused"); assert.equal(r.code, code);   // the status the mediator uses for its queue gates
  }
  assert.equal(read(403, err(403, "e.p.authorization.send")).state, "refused");
  undetermined(read(503, err(503, "e.p.limits.queue.peer", { type: "ServiceUnavailable" })), /no refusal of this deposit \(status 503: ServiceUnavailable/);   // the wrong type
  undetermined(read(403, err(403, "e.p.authorization.send", { type: "ACLDenied" })), /no refusal/);
  undetermined(read(200, err(503, "e.p.limits.queue.peer")), /HTTP status 200, but the body names 503/);
  undetermined(read(429, err(503, "e.p.limits.queue.peer")), /HTTP status 429, but the body names 503/);
  undetermined(read(200, err(200, "e.p.limits.queue.peer")), /neither a success nor an error/);
  undetermined(read(503, err(503, "e.p.me.res.storage.error")), /no refusal/);     // the store failed: the message may be there
  undetermined(read(503, err(503, "e.p.authorization.send")), /no refusal/);       // a 4xx code on a 503
  undetermined(read(500, err(500, "e.p.limits.queue.peer")), /no refusal/);
  undetermined(read(400, err(400, "w.m.message.deserialize")), /no refusal/);
});
test("deposit: no answer or an unreadable one is undetermined, never refused", () => {
  undetermined(readDeposit(readAnswer({ error: "no complete answer within 10000 ms" }), D, ID), /no answer read/);
  undetermined(read(502, "<html>"), /unreadable/); undetermined(read(200, "null"), /unreadable/);
  undetermined(readDeposit(readAnswer(undefined), D, ID), /no answer read/);
});
// ── the fetch, read in one place ────────────────────────────────────────────────────────────────────────────────
test("fetch: exactly the stored ids is mail, an empty list with nothing stored is empty, a failure is no answer", () => {
  assert.equal(judgeFetch(hA, new Set(["1", "2"]), page(item("1", hA), item("2", hA))).outcome, "mail");
  assert.equal(judgeFetch(hA, new Set(), page()).outcome, "empty");
  assert.equal(judgeFetch(hA, new Set(["1"]), { ok: false, why: "status 401" }).outcome, "no-answer");
  assert.equal(judgeFetch(hA, new Set(["1"]), { ok: true }).outcome, "no-answer");
});
test("fetch: a stored id not named, or an unknown one, is a mismatch; a full page is no answer", () => {
  assert.equal(judgeFetch(hA, new Set(["1", "2"]), page(item("1", hA))).outcome, "mismatch");
  assert.equal(judgeFetch(hA, new Set(["1"]), page()).outcome, "mismatch");
  assert.equal(judgeFetch(hA, new Set(["1"]), page(item("1", hA), item("9", hA))).outcome, "mismatch");
  assert.equal(judgeFetch(hA, new Set(["1"]), { ok: true, limit: 1, items: [item("1", hA)] }).outcome, "no-answer");
});
test("fetch: another account's message, an id that is not the digest, or an id named twice is foreign", () => {
  assert.equal(judgeFetch(hA, new Set(["1"]), page(item("1", hB))).outcome, "foreign");
  assert.equal(judgeFetch(hA, new Set(["1"]), page(item("1", hA, false))).outcome, "foreign");
  assert.equal(judgeFetch(hA, new Set(["1"]), page(item("1", hA), item("1", hA))).outcome, "foreign");
  assert.equal(readFetch(hA, page(item("1", hA, "yes"))).state, "foreign");
});

// ── the sums ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("percentile and order", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3); assert.equal(percentile([], 50), null);
  let i = 0; const seq = [0.9, 0.1, 0.5, 0.3];
  const o = shuffled(5, () => seq[i++ % seq.length]);
  assert.deepEqual([...o].sort(), [0, 1, 2, 3, 4]);
});
test("summarize: outcomes, the time of the pass, and costs apart for accounts with and without mail; sign-ins have them too", () => {
  const s = summarize([{ outcome: "mail", startedAt: 100, ms: 10, out: 5, in: 50 }, { outcome: "empty", startedAt: 105, ms: 20, out: 5, in: 10 }, { outcome: "no-answer", startedAt: 90, ms: 1, out: 5, in: 0 }]);
  assert.equal(s.mail, 1); assert.equal(s.empty, 1); assert.equal(s["no-answer"], 1); assert.equal(s.passMs, 35);
  assert.deepEqual(s.ofMail, { out: 5, in: 50, medianMs: 10 }); assert.deepEqual(s.ofEmpty, { out: 5, in: 10, medianMs: 20 });
  const signin = summarize([{ startedAt: 1, ms: 7, out: 1, in: 2 }]); assert.equal(signin.passMs, 7); assert.deepEqual(signin.all, { out: 1, in: 2, medianMs: 7 });
  assert.equal(summarize([]).passMs, null); assert.equal(summarize([]).ofMail.medianMs, null);
});

// ── the verdict, from the entries alone ─────────────────────────────────────────────────────────────────────────
const M = ["fetch", "status"];
const green = () => {
  const l = openLog(), box = (step) => { l.add("inbox", { acct: "0", step, state: "read", ids: ["m1", "m2"] }); l.add("inbox", { acct: "1", step, state: "read", ids: [] }); };
  l.add("signin", { acct: "0" }); l.add("signin", { acct: "1" });
  for (const id of ["m1", "m2"]) l.add("deposit", { acct: "0", state: "stored", id });
  box("before"); for (const method of M) { l.add("look", { acct: "0", method, outcome: "mail" }); l.add("look", { acct: "1", method, outcome: "empty" }); } box("after");
  return l.entries;
};
const end = (log) => finish(["before", "after"].map((step) => ({ name: step, ...conclude(log, step, M) })));
test("verdict: with every entry it passes and says only what was found; without one kind of entry it does not", () => {
  const log = green(), e = end(log);
  assert.equal(e.exit, 0); assert.equal(e.text, "PICKUP-COST PASS — every test message was found in its own account: before 2 of 2; after 2 of 2, 4 looks made");
  for (const kind of ["deposit", "look", "inbox"]) assert.equal(end(log.filter((x) => x.kind !== kind)).exit, 3, kind);
  for (const m of M) assert.equal(conclude(log.filter((x) => x.method !== m), "after", M).verdict, "not run", m);
  for (const step of ["before", "after"]) for (const acct of ["0", "1"]) assert.equal(conclude(log.filter((x) => !(x.kind === "inbox" && x.step === step && x.acct === acct)), step, M).verdict, "not run");
  assert.equal(finish([]).exit, 3);
});
test("verdict: mail fetched before the last look says nothing about after it; looks without an answer are none", () => {
  const log = green();
  assert.equal(conclude([...log, { kind: "look", n: 99, acct: "0", method: "fetch", outcome: "mail" }], "after", M).verdict, "not run");
  assert.equal(conclude(log.map((x) => (x.method === "status" ? { ...x, outcome: "no-answer" } : x)), "after", M).verdict, "not run");
});
test("verdict: a message gone, or with another account, fails; an unread inbox or an undetermined deposit leaves it open", () => {
  const box = (f) => green().map((x) => (x.kind === "inbox" && x.step === "after" ? { ...x, ...f(x) } : x)), v = (log) => conclude(log, "after", M);
  const gone = v(box((x) => (x.acct === "0" ? { ids: ["m1"] } : {}))); assert.equal(gone.verdict, "fail"); assert.equal(gone.there, 1);
  assert.equal(v(box((x) => ({ ids: x.acct === "0" ? [] : ["m1", "m2"] }))).verdict, "fail");
  assert.equal(v(box((x) => (x.acct === "1" ? { state: "foreign", why: "x" } : {}))).verdict, "fail");
  assert.equal(v(box((x) => (x.acct === "0" ? { state: "no-answer", ids: [] } : {}))).verdict, "open");
  for (const state of ["undetermined", "refused"]) assert.equal(v([...green(), { kind: "deposit", n: 0, acct: "0", state }]).verdict, "open");
});
test("the most accounts the settings take, with every look of a run: the verdict and the sums are still drawn", () => {
  const N = 9999, MEDIATOR_DID = "did:peer:2.V", l = openLog(), mail = (i) => i % 3 === 0, accts = [...Array(N).keys()];
  assert.deepEqual(readSettings({ MEDIATOR_DID, COUNTS: String(N) }).settings.COUNTS, [N]); assert.ok(readSettings({ MEDIATOR_DID, COUNTS: String(N + 1) }).error);
  const box = (step) => { for (const i of accts) l.add("inbox", { acct: `${i}`, step, state: "read", ids: mail(i) ? [`${i}a`, `${i}b`] : [] }); };
  for (const i of accts) { l.add("signin", { acct: `${i}` }); if (mail(i)) for (const x of ["a", "b"]) l.add("deposit", { acct: `${i}`, state: "stored", id: `${i}${x}` }); }
  box("before");
  for (const method of M) for (let pass = 0; pass < 6; pass++) for (const i of accts) l.add("look", { acct: `${i}`, method, outcome: mail(i) ? "mail" : "empty", startedAt: i, ms: 1, out: 1, in: 1 });
  box("after");
  for (const step of ["before", "after"]) { const c = conclude(l.entries, step, M); assert.equal(c.verdict, "pass"); assert.equal(c.there, 6666); assert.equal(c.looks, step === "after" ? 119988 : 0); }
  assert.equal(conclude(l.entries.filter((e) => !(e.kind === "inbox" && e.step === "after" && e.acct === "9996")), "after", M).verdict, "not run");
  assert.equal(summarize(l.entries.filter((e) => e.kind === "look")).passMs, N);
});
test("settings: only a did:peer:2, and lists and numbers that make a run", () => {
  const D2 = "did:peer:2.V"; assert.deepEqual(readSettings({ MEDIATOR_DID: D2 }).settings, { MEDIATOR_DID: D2, COUNTS: [10, 300], CHECK_MS: 10000 });
  for (const env of [{}, { MEDIATOR_DID: "did:webvh:x" }, { MEDIATOR_DID: D2, COUNTS: "" }, { MEDIATOR_DID: D2, COUNTS: "0" }, { MEDIATOR_DID: D2, CHECK_MS: "0" }]) assert.ok(readSettings(env).error, JSON.stringify(env));
});
