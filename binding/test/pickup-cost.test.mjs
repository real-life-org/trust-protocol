// The judge of live-pickup-cost-probe.mjs (pickup-cost.mjs), without a mediator. Every result has three ways out:
// each block passes real values, and a missing or malformed piece of evidence must end undetermined (no-answer,
// open), never in a yes or a no. test/pickup-cost-io.test.mjs runs the same through the functions on the wire.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readDeposit, firstUnconfirmed, depositSummary, setupEstablished, countOf, readFetch, judgeFetch, judgeSocket, judgeStatus, socketComplete, judgePresence, judgeAbort, judgeAbortStep,
  tallyCarried, judgeControl, summarize, shuffled, percentile,
} from "../pickup-cost.mjs";

const A = "did:key:zA", B = "did:key:zB";
const hA = "aaaa", hB = "bbbb";                       // the accounts' addresses as the mediator names them
const item = (id, to, digestOk = true) => ({ id, to, digestOk });
const page = (...items) => ({ ok: true, limit: 100, items });
const all = (...items) => ({ ok: true, items });    // every page of an inbox: no limit
const st = (count, did = A) => ({ recipient_did: did, message_count: count });
const sock = (frames, status) => ({ opened: true, frames, status, unthreaded: 0 });
const INVALID_COUNTS = [null, false, true, "", "2", [], [2], -1, 1.5, Number.NaN, Infinity, 2 ** 53, undefined];

// ── 1. a status's count is a non-negative safe integer as sent, or no count ───────────────────────────────────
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
test("socket: real 0 without frames is empty, 2 with both frames is mail; every invalid count is no-answer, also for the stop rule", () => {
  assert.equal(judgeSocket(A, new Set(), sock([], st(0))).outcome, "empty");
  assert.equal(judgeSocket(A, new Set(["a", "b"]), sock(["a", "b"], st(2))).outcome, "mail");
  for (const c of INVALID_COUNTS) {
    assert.equal(judgeSocket(A, new Set(), sock([], st(c))).outcome, "no-answer", `count ${JSON.stringify(c)}`);
    assert.equal(socketComplete(st(c), []), false, `stop rule, count ${JSON.stringify(c)}`);
  }
  assert.equal(judgeSocket(A, new Set(), sock([], null)).outcome, "no-answer");
});

// ── 2. the abort: observed, seen not to happen, or undetermined ────────────────────────────────────────────────
const shown = { firstFrameAt: 300, killSentAt: 500, gaveUpAt: null, exit: { code: null, signal: "SIGKILL", at: 502 } };
test("abort: first frame, kill after the set time, end by SIGKILL is an observed abort", () => {
  assert.equal(judgeAbort(shown, 200).state, "observed");
});
test("abort: a child seen to end on its own is not-aborted; a missing frame, kill or end is undetermined", () => {
  assert.equal(judgeAbort({ firstFrameAt: null, killSentAt: null, gaveUpAt: null, exit: { code: 1, signal: null, at: 40 } }, 200).state, "not-aborted");
  assert.equal(judgeAbort({ ...shown, exit: { code: 1, signal: null, at: 480 } }, 200).state, "not-aborted");
  assert.equal(judgeAbort({ firstFrameAt: null, killSentAt: null, gaveUpAt: 20000, exit: { code: null, signal: "SIGKILL", at: 20001 } }, 200).state, "undetermined");
  assert.equal(judgeAbort({ ...shown, killSentAt: null, gaveUpAt: 900 }, 200).state, "undetermined");
  assert.match(judgeAbort({ firstFrameAt: null, killSentAt: 300, gaveUpAt: null, exit: { code: null, signal: "SIGKILL", at: 301 } }, 200).why, /no stored test message reached the child/);   // a kill without a frame is no abort
  assert.equal(judgeAbort({ ...shown, killSentAt: 350 }, 200).state, "undetermined");
  assert.equal(judgeAbort({ ...shown, exit: undefined }, 200).state, "undetermined");
  assert.equal(judgeAbort(undefined, 200).state, "undetermined");
});
test("abort step: passes only after an observed abort; open after not-aborted or undetermined; a shown loss fails", () => {
  const pass = { verdict: "pass", missing: [] }, fail = { verdict: "fail", missing: [{ acct: 0, id: "a" }] };
  assert.equal(judgeAbortStep(judgeAbort(shown, 200), pass).verdict, "pass");
  assert.equal(judgeAbortStep(judgeAbort({ firstFrameAt: null, killSentAt: null, gaveUpAt: null, exit: { code: 1, signal: null, at: 40 } }, 200), pass).verdict, "open");
  assert.equal(judgeAbortStep(judgeAbort({ firstFrameAt: null, gaveUpAt: 20000, exit: { signal: "SIGKILL", at: 20001 } }, 200), pass).verdict, "open");
  assert.equal(judgeAbortStep(judgeAbort(undefined, 200), fail).verdict, "fail");
});

// ── 3. socket counting, redelivery, status per account ─────────────────────────────────────────────────────────
test("socket: two frames a, a for stored a and b are no mail; a, b are", () => {
  const ab = new Set(["a", "b"]);
  assert.equal(judgeSocket(A, ab, sock(["a", "a"], st(2))).outcome, "no-answer");
  assert.equal(socketComplete(st(2), ["a", "a"]), false);
  assert.equal(judgeSocket(A, ab, sock(["a", "b"], st(2))).outcome, "mail");
  assert.equal(judgeSocket(A, ab, sock(["a", "b", "a"], st(2))).repeats, 1);
});
test("socket: a complete answer that differs from what was stored is a mismatch, never mail or empty", () => {
  assert.equal(judgeSocket(A, new Set(["a", "b"]), sock(["a", "c"], st(2))).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(["a"]), sock(["a", "c"], st(2))).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(["a"]), sock([], st(0))).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(), sock(["x"], st(1))).outcome, "mismatch");
});
test("status: a count that differs from what was stored for this account is a mismatch, both ways", () => {
  assert.equal(judgeStatus(A, 2, st(1)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 0, st(2)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 2, st(0)).outcome, "mismatch");
});
test("status and socket: a status of another recipient or without one is foreign", () => {
  assert.equal(judgeSocket(A, new Set(), sock([], st(0, B))).outcome, "foreign");
  assert.equal(judgeSocket(A, new Set(), sock([], { message_count: 0 })).outcome, "foreign");
  assert.equal(judgeStatus(A, 0, st(0, B)).outcome, "foreign");
});
test("redelivery: per stored id and pass seen, not seen in a complete look, or undetermined; repeats apart", () => {
  const stored = new Map([[0, new Set(["a", "b"])], [1, new Set(["c"])]]);
  const passes = [
    new Map([[0, { outcome: "mismatch", carried: [["a", 10], ["a", 10], ["a", 10], ["a", 10], ["a", 10], ["a", 10]] }], [1, { outcome: "mail", carried: [["c", 10]] }]]),
    new Map([[0, { outcome: "mismatch", carried: [["a", 10]] }], [1, { outcome: "no-answer", carried: [["a", 10]] }]]),   // c: no answer; a under the wrong account is unknown there
  ];
  const t = tallyCarried(stored, passes);
  assert.equal(t.messages, 3); assert.equal(t.passes, 2);
  assert.equal(t.seenInPassesMin, 0); assert.equal(t.seenInPassesMax, 2);
  assert.equal(t.seenInEveryPass, 1);
  assert.equal(t.notSeenInACompleteLook, 2);      // b in both passes, read whole
  assert.equal(t.undeterminedIdPasses, 1);       // c in the pass without an answer: not "not seen"
  assert.equal(t.transmissions, 9); assert.equal(t.repeatsWithinALook, 5); assert.equal(t.unknownTransmissions, 1); assert.equal(t.bytes, 90);
});

// ── the deposit and the setup ───────────────────────────────────────────────────────────────────────────────────
const D = "did:key:zR", ID = "f".repeat(64);
// bodies as recorded from the test mediator 0.66.0 on 23 December 2026 (ids shortened): the status is named again in `httpCode`
const ok = (data, httpCode = 200) => JSON.stringify({ sessionId: "s", httpCode, errorCode: 0, errorCodeStr: "NA", message: "Success", data });
const err = (httpCode, code, { errorCode = 95, type = "DIDCommProblemReport" } = {}) => JSON.stringify({ sessionId: "s", httpCode, errorCode, errorCodeStr: type, message: JSON.stringify({ code, comment: "Too many messages already waiting for this recipient" }) });
const storedBody = (list = [[D, ID]], errors = [], httpCode = 200) => ok({ Stored: { messages: list, errors } }, httpCode);
const read = (status, text) => readDeposit({ status, text }, D, ID);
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
  undetermined(readDeposit({ error: "no complete answer within 10000 ms" }, D, ID), /no answer read/);
  undetermined(read(502, "<html>"), /unreadable/); undetermined(read(200, "null"), /unreadable/);
  undetermined(readDeposit(undefined, D, ID), /no answer read/);
});
test("boundary row: a refused deposit is first not stored; an undetermined one only first not confirmed", () => {
  const s = { k: 1, state: "stored" };
  assert.match(firstUnconfirmed([s, { k: 2, state: "refused", code: "e.p.x", httpStatus: 503 }]).text, /^first not stored: #2, refused e\.p\.x, HTTP 503/);
  const u = firstUnconfirmed([s, { k: 2, state: "undetermined", why: "no answer read (x)" }]).text;
  assert.match(u, /^first not confirmed: #2, undetermined: no answer read/); assert.doesNotMatch(u, /not stored/);
  assert.equal(firstUnconfirmed([s]), null);
});
test("setup: established only where every deposit is shown stored; refused and undetermined stay apart", () => {
  const acct = (...states) => ({ deposits: states.map((state) => ({ state, code: state === "refused" ? "e.p.x" : undefined, why: state === "undetermined" ? "timeout" : undefined })) });
  assert.equal(setupEstablished(depositSummary([acct("stored", "stored")])).established, true);
  const d = depositSummary([acct("stored", "refused", "undetermined")]);
  assert.deepEqual([d.stored, d.refused, d.undetermined], [1, 1, 1]);
  assert.equal(setupEstablished(d).established, false);
  assert.equal(setupEstablished(depositSummary([acct("stored", "undetermined")])).established, false);   // a lost answer is no storage
  assert.equal(setupEstablished(depositSummary([])).established, false);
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

// ── the presence step ───────────────────────────────────────────────────────────────────────────────────────────
const stored = () => new Map([[0, new Set(["a1", "a2"])], [1, new Set(["b1"])], [2, new Set()]]);
const after = (over = {}) => new Map([
  [0, { owner: hA, answer: all(item("a1", hA), item("a2", hA)) }],
  [1, { owner: hB, answer: all(item("b1", hB)) }],
  [2, { owner: "cccc", answer: all() }],
  ...Object.entries(over).map(([k, v]) => [Number(k), v]),
]);
test("presence: every stored id under its own account passes", () => {
  const r = judgePresence(stored(), after());
  assert.equal(r.verdict, "pass"); assert.equal(r.present, 3); assert.equal(r.total, 3);
});
test("presence: one id gone fails and names it (the step an acknowledgement breaks)", () => {
  const r = judgePresence(stored(), after({ 0: { owner: hA, answer: all(item("a1", hA)) } }));
  assert.equal(r.verdict, "fail"); assert.deepEqual(r.missing, [{ acct: 0, id: "a2" }]);
});
test("presence: a failed fetch, one without a list, or a missing one leaves it open, never passed", () => {
  assert.equal(judgePresence(stored(), after({ 1: { owner: hB, answer: { ok: false, why: "timeout" } } })).verdict, "open");
  assert.equal(judgePresence(stored(), after({ 1: { owner: hB, answer: { ok: true } } })).verdict, "open");
  const m = after(); m.delete(2);
  assert.equal(judgePresence(stored(), m).verdict, "open");
});
test("presence: the two accounts' fetches delivered crosswise fail (rule 23), although the same ids were found", () => {
  const r = judgePresence(stored(), after({
    0: { owner: hA, answer: all(item("b1", hB)) },
    1: { owner: hB, answer: all(item("a1", hA), item("a2", hA)) },
  }));
  assert.equal(r.verdict, "fail"); assert.equal(r.foreign.length, 2);
});

// ── 4. a control on the socket ──────────────────────────────────────────────────────────────────────────────────
const status = (thid, did = A, count = 1) => ({ type: "https://didcomm.org/messagepickup/3.0/status", thid, body: { recipient_did: did, message_count: count } });
const ctl = (o) => ({ live: false, connected: true, error: null, closedEarly: false, sent: true, changeAnswered: false, replies: [], ...o });
test("control: answered only by a status for this account threaded to the request", () => {
  assert.equal(judgeControl(ctl({ replies: [status("q")] }), "q", A, 2000).state, "answered");
  for (const replies of [[status("other")], [status("q", B)], [status("q", A, "1")], [null]]) assert.equal(judgeControl(ctl({ replies }), "q", A, 2000).state, "not answered");
});
test("control: not answered only after the request went out on a socket open for the whole wait; else undetermined", () => {
  assert.equal(judgeControl(ctl({}), "q", A, 2000).state, "not answered");
  assert.equal(judgeControl(ctl({ connected: false, error: "ECONNREFUSED" }), "q", A, 2000).state, "undetermined");
  assert.equal(judgeControl(ctl({ closedEarly: true, error: "closed" }), "q", A, 2000).state, "undetermined");
  assert.equal(judgeControl(ctl({ sent: false }), "q", A, 2000).state, "undetermined");
  assert.equal(judgeControl(ctl({ live: true, changeAnswered: false, sent: false }), "q", A, 2000).state, "undetermined");
});

// ── the sums ──────────────────────────────────────────────────────────────────────────────────────────────────────
test("summarize: the budget counts only confirmed answers that ended inside it", () => {
  const s = summarize([
    { outcome: "mail", ms: 10, endedAt: 100, out: 5, in: 50 },
    { outcome: "empty", ms: 20, endedAt: 31000, out: 5, in: 10 },
    { outcome: "no-answer", ms: 30, endedAt: 200, out: 5, in: 0 },
    { outcome: "mismatch", ms: 30, endedAt: 200, out: 5, in: 0 },
  ], 30000);
  assert.equal(s.inBudget, 1); assert.equal(s.mail, 1); assert.equal(s["no-answer"], 1); assert.equal(s.mismatch, 1);
  assert.equal(s.mailIn, 50); assert.equal(s.emptyIn, 10); assert.equal(s.passMs, 31000);
});
test("percentile and order", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3); assert.equal(percentile([], 50), null);
  let i = 0; const seq = [0.9, 0.1, 0.5, 0.3];
  const o = shuffled(5, () => seq[i++ % seq.length]);
  assert.deepEqual([...o].sort(), [0, 1, 2, 3, 4]);
});
