// The judge of live-pickup-cost-probe.mjs (pickup-cost.mjs), without a mediator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeFetch, judgeSocket, judgeStatus, judgePresence, summarize, shuffled, percentile } from "../pickup-cost.mjs";

const A = "did:key:zA", B = "did:key:zB";
const hA = "aaaa", hB = "bbbb";                       // the accounts' addresses as the mediator names them
const item = (id, to, digestOk = true) => ({ id, to, digestOk });
const fetchOf = (...items) => ({ ok: true, limit: 100, items });

test("fetch: own stored ids are mail, an empty list is a confirmed empty inbox, a failure is no answer", () => {
  assert.equal(judgeFetch(hA, new Set(["1", "2"]), fetchOf(item("1", hA), item("2", hA))).outcome, "mail");
  assert.equal(judgeFetch(hA, new Set(["1", "2"]), fetchOf(item("1", hA), item("2", hA))).own, 2);
  assert.equal(judgeFetch(hA, new Set(), fetchOf()).outcome, "empty");
  assert.equal(judgeFetch(hA, new Set(["1"]), { ok: false, why: "status 401" }).outcome, "no-answer");
});
test("fetch: a message addressed to another account, or not named by its digest, is foreign", () => {
  assert.equal(judgeFetch(hA, new Set(["1"]), fetchOf(item("1", hB))).outcome, "foreign");
  assert.equal(judgeFetch(hA, new Set(["1"]), fetchOf(item("1", hA, false))).outcome, "foreign");
});
test("fetch: a message for this account that is no stored test message is unknown, not mail (G8)", () => {
  const j = judgeFetch(hA, new Set(["1"]), fetchOf(item("9", hA)));
  assert.equal(j.outcome, "no-answer"); assert.equal(j.unknown, 1); assert.equal(j.own, 0);
});

test("socket: empty only on the mediator's status of zero; a quiet socket without status is no answer", () => {
  assert.equal(judgeSocket(A, new Set(), [], { recipient_did: A, message_count: 0 }).outcome, "empty");
  assert.equal(judgeSocket(A, new Set(), [], null).outcome, "no-answer");
});
test("socket: fewer frames than the status names is no answer; all of them is mail", () => {
  assert.equal(judgeSocket(A, new Set(["1", "2"]), ["1"], { recipient_did: A, message_count: 2 }).outcome, "no-answer");
  assert.equal(judgeSocket(A, new Set(["1", "2"]), ["1", "2"], { recipient_did: A, message_count: 2 }).outcome, "mail");
});
test("socket and status: a status of another recipient is foreign", () => {
  assert.equal(judgeSocket(A, new Set(), [], { recipient_did: B, message_count: 0 }).outcome, "foreign");
  assert.equal(judgeSocket(A, new Set(), [], { message_count: 0 }).outcome, "foreign");
  assert.equal(judgeStatus(A, { recipient_did: B, message_count: 0 }).outcome, "foreign");
});
test("status: the count named, zero is empty, a missing count is no answer", () => {
  assert.deepEqual([judgeStatus(A, { recipient_did: A, message_count: 3 }).outcome, judgeStatus(A, { recipient_did: A, message_count: 3 }).own], ["mail", 3]);
  assert.equal(judgeStatus(A, { recipient_did: A, message_count: 0 }).outcome, "empty");
  assert.equal(judgeStatus(A, { recipient_did: A }).outcome, "no-answer");
  assert.equal(judgeStatus(A, null).outcome, "no-answer");
});

const stored = () => new Map([[0, new Set(["a1", "a2"])], [1, new Set(["b1"])], [2, new Set()]]);
const after = (over = {}) => new Map([
  [0, { owner: hA, answer: fetchOf(item("a1", hA), item("a2", hA)) }],
  [1, { owner: hB, answer: fetchOf(item("b1", hB)) }],
  [2, { owner: "cccc", answer: fetchOf() }],
  ...Object.entries(over).map(([k, v]) => [Number(k), v]),
]);

test("presence: every stored id under its own account passes", () => {
  const r = judgePresence(stored(), after());
  assert.equal(r.verdict, "pass"); assert.equal(r.present, 3); assert.equal(r.total, 3);
});
test("presence: one id gone fails and names it (the step an acknowledgement breaks)", () => {
  const r = judgePresence(stored(), after({ 0: { owner: hA, answer: fetchOf(item("a1", hA)) } }));
  assert.equal(r.verdict, "fail"); assert.deepEqual(r.missing, [{ acct: 0, id: "a2" }]);
});
test("presence: a failed fetch leaves it open, never passed", () => {
  const r = judgePresence(stored(), after({ 1: { owner: hB, answer: { ok: false, why: "timeout" } } }));
  assert.equal(r.verdict, "open"); assert.deepEqual(r.undetermined, [1]);
});
test("presence: the two accounts' fetches delivered crosswise fail (rule 23), although the same ids were found", () => {
  const r = judgePresence(stored(), after({
    0: { owner: hA, answer: fetchOf(item("b1", hB)) },
    1: { owner: hB, answer: fetchOf(item("a1", hA), item("a2", hA)) },
  }));
  assert.equal(r.verdict, "fail"); assert.equal(r.foreign.length, 2);
});
test("presence: an id stored for one account and found addressed to it under another's name is missing there", () => {
  const r = judgePresence(stored(), after({ 1: { owner: hB, answer: fetchOf() }, 2: { owner: "cccc", answer: fetchOf(item("b1", "cccc")) } }));
  assert.equal(r.verdict, "fail"); assert.deepEqual(r.missing, [{ acct: 1, id: "b1" }]);
});

test("summarize: the budget counts confirmed answers that ended inside it", () => {
  const s = summarize([
    { outcome: "mail", ms: 10, endedAt: 100, out: 5, in: 50 },
    { outcome: "empty", ms: 20, endedAt: 31000, out: 5, in: 10 },
    { outcome: "no-answer", ms: 30, endedAt: 200, out: 5, in: 0 },
  ], 30000);
  assert.equal(s.inBudget, 1); assert.equal(s.mail, 1); assert.equal(s["no-answer"], 1);
  assert.equal(s.mailIn, 50); assert.equal(s.emptyIn, 10); assert.equal(s.passMs, 31000);
});
test("percentile and order", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3); assert.equal(percentile([], 50), null);
  let i = 0; const seq = [0.9, 0.1, 0.5, 0.3];
  const o = shuffled(5, () => seq[i++ % seq.length]);
  assert.deepEqual([...o].sort(), [0, 1, 2, 3, 4]);
});
