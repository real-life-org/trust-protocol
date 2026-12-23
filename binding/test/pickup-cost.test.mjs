// The judge of live-pickup-cost-probe.mjs (pickup-cost.mjs), without a mediator. Every verdict rests on shown
// evidence: each block passes real values and gives a missing or malformed piece of evidence, which must end in
// no-answer or open, never in empty, mail or pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countOf, readFetch, judgeFetch, judgeSocket, judgeStatus, socketComplete, judgePresence, judgeAbort, judgeAbortStep,
  tallyCarried, judgeControl, summarize, shuffled, percentile,
} from "../pickup-cost.mjs";

const A = "did:key:zA", B = "did:key:zB";
const hA = "aaaa", hB = "bbbb";                       // the accounts' addresses as the mediator names them
const item = (id, to, digestOk = true) => ({ id, to, digestOk });
const page = (...items) => ({ ok: true, limit: 100, items });
const all = (...items) => ({ ok: true, items });    // every page of an inbox: no limit
const st = (count, did = A) => ({ recipient_did: did, message_count: count });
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
  assert.equal(judgeSocket(A, new Set(), [], st(0)).outcome, "empty");
  assert.equal(judgeSocket(A, new Set(["a", "b"]), ["a", "b"], st(2)).outcome, "mail");
  for (const c of INVALID_COUNTS) {
    assert.equal(judgeSocket(A, new Set(), [], st(c)).outcome, "no-answer", `count ${JSON.stringify(c)}`);
    assert.equal(socketComplete(st(c), []), false, `stop rule, count ${JSON.stringify(c)}`);
  }
  assert.equal(judgeSocket(A, new Set(), [], null).outcome, "no-answer");
});

// ── 2. the abort is shown, or the step after it stays open ─────────────────────────────────────────────────────
const shown = { firstFrameAt: 300, killSentAt: 500, exit: { code: null, signal: "SIGKILL", at: 502 } };
test("abort: first frame, kill after the set time, end by SIGKILL is an observed abort", () => {
  assert.equal(judgeAbort(shown, 200).observed, true);
});
test("abort: a child that ends with code 1 before any frame, a missing kill, an early kill or another end show none", () => {
  assert.equal(judgeAbort({ firstFrameAt: null, killSentAt: null, exit: { code: 1, signal: null, at: 40 } }, 200).observed, false);
  assert.equal(judgeAbort({ ...shown, killSentAt: null }, 200).observed, false);
  assert.equal(judgeAbort({ ...shown, killSentAt: 350 }, 200).observed, false);
  assert.equal(judgeAbort({ ...shown, exit: { code: 1, signal: null, at: 502 } }, 200).observed, false);
  assert.equal(judgeAbort({ ...shown, exit: { code: null, signal: "SIGKILL", at: 450 } }, 200).observed, false);
  assert.equal(judgeAbort(undefined, 200).observed, false);
});
test("abort step: a full fetch afterwards passes only after an observed abort; a shown loss fails either way", () => {
  const pass = { verdict: "pass", missing: [] }, fail = { verdict: "fail", missing: [{ acct: 0, id: "a" }] };
  assert.equal(judgeAbortStep(judgeAbort(shown, 200), pass).verdict, "pass");
  assert.equal(judgeAbortStep(judgeAbort({ firstFrameAt: null, killSentAt: null, exit: { code: 1, signal: null, at: 40 } }, 200), pass).verdict, "open");
  assert.equal(judgeAbortStep(judgeAbort({ firstFrameAt: null }, 200), fail).verdict, "fail");
});

// ── 3. socket counting, redelivery, status per account ─────────────────────────────────────────────────────────
test("socket: two frames a, a for stored a and b are no mail; a, b are", () => {
  const ab = new Set(["a", "b"]);
  assert.equal(judgeSocket(A, ab, ["a", "a"], st(2)).outcome, "no-answer");
  assert.equal(socketComplete(st(2), ["a", "a"]), false);
  assert.equal(judgeSocket(A, ab, ["a", "b"], st(2)).outcome, "mail");
  assert.equal(judgeSocket(A, ab, ["a", "b", "a"], st(2)).repeats, 1);
});
test("socket: a complete answer that differs from what was stored is a mismatch, never mail or empty", () => {
  assert.equal(judgeSocket(A, new Set(["a", "b"]), ["a", "c"], st(2)).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(["a"]), ["a", "c"], st(2)).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(["a"]), [], st(0)).outcome, "mismatch");
  assert.equal(judgeSocket(A, new Set(), ["x"], st(1)).outcome, "mismatch");
});
test("status: a count that differs from what was stored for this account is a mismatch, both ways", () => {
  assert.equal(judgeStatus(A, 2, st(1)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 0, st(2)).outcome, "mismatch");
  assert.equal(judgeStatus(A, 2, st(0)).outcome, "mismatch");
});
test("status and socket: a status of another recipient or without one is foreign", () => {
  assert.equal(judgeSocket(A, new Set(), [], st(0, B)).outcome, "foreign");
  assert.equal(judgeSocket(A, new Set(), [], { message_count: 0 }).outcome, "foreign");
  assert.equal(judgeStatus(A, 0, st(0, B)).outcome, "foreign");
});
test("redelivery: per stored id the passes it was seen in, unseen ids at 0, repeats within a look apart", () => {
  const stored = new Map([[0, new Set(["a", "b"])], [1, new Set(["c"])]]);
  const passes = [
    new Map([[0, [["a", 10], ["a", 10], ["a", 10], ["a", 10], ["a", 10], ["a", 10]]], [1, [["c", 10]]]]),
    new Map([[0, [["a", 10]]], [1, [["a", 10]]]]),             // a under the wrong account counts as unknown there
  ];
  const t = tallyCarried(stored, passes);
  assert.equal(t.messages, 3); assert.equal(t.passes, 2);
  assert.equal(t.seenInPassesMin, 0); assert.equal(t.seenInPassesMax, 2);   // b never; a in both
  assert.equal(t.neverSeen, 1); assert.equal(t.seenInEveryPass, 1);
  assert.equal(t.transmissions, 9); assert.equal(t.repeatsWithinALook, 5); assert.equal(t.unknownTransmissions, 1); assert.equal(t.bytes, 90);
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
test("control: answered only by a status for this account threaded to the request", () => {
  assert.equal(judgeControl({ connected: true, error: null, replies: [status("q")] }, "q", A, 2000).state, "answered");
  assert.equal(judgeControl({ connected: true, error: null, replies: [status("other")] }, "q", A, 2000).state, "no answer within 2000 ms");
  assert.equal(judgeControl({ connected: true, error: null, replies: [status("q", B)] }, "q", A, 2000).state, "no answer within 2000 ms");
  assert.equal(judgeControl({ connected: true, error: null, replies: [status("q", A, "1")] }, "q", A, 2000).state, "no answer within 2000 ms");
  assert.equal(judgeControl({ connected: true, error: null, replies: [null] }, "q", A, 2000).state, "no answer within 2000 ms");
});
test("control: a socket that did not open or broke is kept apart from a wait that ran out", () => {
  assert.equal(judgeControl({ connected: false, error: "ECONNREFUSED", replies: [] }, "q", A, 2000).state, "connection failed");
  assert.equal(judgeControl({ connected: true, error: "socket closed", replies: [] }, "q", A, 2000).state, "connection failed");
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
