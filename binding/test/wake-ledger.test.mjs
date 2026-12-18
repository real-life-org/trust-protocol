// wake-ledger.mjs offline: the one place that judges a run, fed fixed keys, times and bytes.
// Each delivery and answer checked on its own; the whole sequence compared exactly; swapped,
// late, duplicate and missing events; the two false passes of review 3 (a case passing on a
// counter it did not expect, and an answer with a payload beside {}).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRing, checkAnswer, judge, Ledger, PUSH_WAKE, REQUEST_RESPONSE } from "../wake-ledger.mjs";
import { signAuthentication, newDidKey, newPeer2 } from "../wake-kit.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const MED = newPeer2([{ kind: "didcomm-service", address: "http://127.0.0.1:7037/mediator/v1" }], { edSecret: seed(10), xSecret: seed(11) });
const R = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(12), xSecret: seed(13) });
const A = newDidKey(seed(14));
const AT = "2026-12-18T10:00:00Z";
const ctx = { mediatorDid: MED.did, receiverDid: R.did };
const sign = (d, o = {}) => signAuthentication(d, MED, { created: AT, ...o });

async function ring({ handle = "h-1", id = "urn:uuid:r1", payload = {}, member = {}, signOpts } = {}) {
  const body = await sign({ id, type: PUSH_WAKE, issuer: MED.did, recipient: R.did, issuedAt: AT, payload: { handle, v: 1, mediator: MED.did, ...payload }, "x-errorFormat": "trust-task-error", ...member }, signOpts);
  return { from: MED.did, message: { type: "https://trusttasks.org/binding/didcomm/0.1/envelope", body } };
}
const REQ = { id: "urn:uuid:q1", issuer: A.did };
const answer = (payload = {}, extra = {}) => sign({ id: "a1", type: REQUEST_RESPONSE, threadId: REQ.id, issuer: MED.did, recipient: A.did, issuedAt: AT, payload, ...extra });

test("a ring: valid as the mediator sends it; each departure is named", async () => {
  assert.deepEqual(await checkRing(await ring(), ctx), []);
  const bad = {
    "assertionMethod proof": await ring({ signOpts: { purpose: "assertionMethod" } }),
    "payload member beyond the binding's": await ring({ payload: { sender: A.did } }),
    "mediator field": await ring({ payload: { mediator: A.did } }),
    "v": await ring({ payload: { v: 2 } }),
    "member beyond the ring's": await ring({ member: { reason: "approval" } }),
  };
  for (const [what, r] of Object.entries(bad)) assert.notDeepEqual(await checkRing(r, ctx), [], what);
  const r = await ring();
  assert.notDeepEqual(await checkRing({ ...r, from: A.did }, ctx), [], "not from the mediator");
  assert.notDeepEqual(await checkRing({ ...r, message: { ...r.message, body: { ...r.message.body, proof: { ...r.message.body.proof, proofValue: "x" + r.message.body.proof.proofValue.slice(1) } } } }, ctx), [], "x prefix");
  assert.notDeepEqual(await checkRing(r, { ...ctx, receiverDid: A.did }), [], "another receiver");
});

test("an answer: uniform only as #response, threaded, payload exactly {}, signed by the mediator", async () => {
  assert.equal((await checkAnswer(await answer(), REQ, ctx)).kind, "uniform");
  assert.equal((await checkAnswer(await answer({ unexpected: true }), REQ, ctx)).kind, "deviant");
  assert.equal((await checkAnswer(await answer({}, { threadId: "urn:uuid:other" }), REQ, ctx)).kind, "deviant");
  const { proof, ...unsigned } = await answer();
  assert.equal((await checkAnswer(unsigned, REQ, ctx)).kind, "deviant", "unsigned");
  assert.deepEqual(await checkAnswer({ type: "problem-report", payload: { code: "e.p.proofInvalid" } }, REQ, ctx, 3), { kind: "error", code: "e.p.proofInvalid", ms: 3 });
  assert.equal((await checkAnswer(null, REQ, ctx)).kind, "timeout");
});

const ok = { kind: "uniform", ms: 10 };
const step = (name, o = {}) => ({ name, answer: ok, outcomes: {}, rings: 0, deliveries: [], ...o });
const d = (handle, docId) => ({ handle, docId, why: [] });

test("review 3, first false pass: a case expecting online fails when only blocked was counted", () => {
  const r = judge([{ name: "request", answer: "uniform", outcomes: { online: 1 }, rings: [] }], [step("request", { outcomes: { blocked: 1 } })]);
  assert.equal(r.status, "fail");
});

test("review 3, second false pass: an answer with a payload beside {} fails the case", async () => {
  const a = await checkAnswer(await answer({ unexpected: true }), REQ, ctx);
  const r = judge([{ name: "request", answer: "uniform", outcomes: { rung: 1 }, rings: ["h-1"] }], [step("request", { answer: a, outcomes: { rung: 1 }, rings: 1, deliveries: [d("h-1", "r1")] })]);
  assert.equal(r.status, "fail");
});

test("exact: the expected ring alone; extra outcome, extra ring, duplicate, swapped, missing, out of order all fail", () => {
  const want = [{ name: "r1", answer: "uniform", outcomes: { rung: 1 }, rings: ["h-1"] }, { name: "r2", answer: "uniform", outcomes: { rung: 1 }, rings: ["h-2"] }];
  const good = [step("r1", { outcomes: { rung: 1 }, rings: 1, deliveries: [d("h-1", "x")] }), step("r2", { outcomes: { rung: 1 }, rings: 1, deliveries: [d("h-2", "y")] })];
  assert.equal(judge(want, good).status, "pass");
  const variants = {
    "an outcome beside the expected": [{ ...good[0], outcomes: { rung: 1, rate_limited: 1 } }, good[1]],
    "a ring for another handle in the window": [{ ...good[0], deliveries: [d("h-1", "x"), d("h-9", "z")] }, good[1]],
    "the same ring handed twice": [{ ...good[0], deliveries: [d("h-1", "x"), d("h-1", "x")] }, good[1]],
    "swapped handles": [{ ...good[0], deliveries: [d("h-2", "x")] }, { ...good[1], deliveries: [d("h-1", "y")] }],
    "ring late (after its window)": [{ ...good[0], deliveries: [] }, { ...good[1], deliveries: [d("h-2", "y"), d("h-1", "x")] }],
    "ring missing": [{ ...good[0], deliveries: [] }, good[1]],
    "steps out of order": [good[1], good[0]],
    "a step missing": [good[0]],
    "an invalid delivery": [{ ...good[0], deliveries: [{ ...d("h-1", "x"), why: ["proof does not hold"] }] }, good[1]],
    "a counted ring with no delivery": [{ ...good[0], rings: 2 }, good[1]],
  };
  for (const [what, obs] of Object.entries(variants)) assert.equal(judge(want, obs).status, "fail", what);
});

test("open, not pass or fail: no answer in the window; an arm_expired no arm of the run explains", () => {
  const want = [{ name: "r", answer: "uniform", outcomes: { armed: 1 }, rings: [] }];
  assert.equal(judge(want, [step("r", { answer: { kind: "timeout" }, outcomes: { armed: 1 } })]).status, "open");
  assert.equal(judge(want, [step("r", { outcomes: { armed: 1, arm_expired: 1 } })]).status, "open");
});

test("the ledger explains an expiry by an arm of the run that is due, and by nothing else", () => {
  const l = new Ledger();
  l.record("arming", { answer: ok, delta: { "req:armed": 1 }, at: 1_000 });
  const early = l.record("early", { answer: ok, delta: { "req:rung": 1, "req:arm_expired": 1, "ring:sent": 1 }, at: 60_000 });
  assert.deepEqual(early.outcomes, { rung: 1, arm_expired: 1 }, "not due yet: unexplained");
  const due = l.record("due", { answer: ok, delta: { "req:rung": 1, "req:arm_expired": 1, "ring:sent": 1 }, at: 130_000 });
  assert.deepEqual(due.outcomes, { rung: 1 });
  const again = l.record("again", { answer: ok, delta: { "req:arm_expired": 1 }, at: 400_000 });
  assert.deepEqual(again.outcomes, { arm_expired: 1 }, "each arm explains one expiry");
  const c = new Ledger();
  c.record("arming", { answer: ok, delta: { "req:armed": 1 }, at: 1_000 });
  c.record("stored", { delta: { "req:rung": 1, "ring:sent": 1 }, at: 2_000, consumesArm: true });
  assert.deepEqual(c.record("later", { delta: { "req:arm_expired": 1 }, at: 200_000 }).outcomes, { arm_expired: 1 }, "an arm the store consumed explains nothing");
});

test("loop review, F3 trace: the ring came from a wrong id and the predicted id rang nothing", () => {
  const armed = (name) => ({ name, answer: "uniform", outcomes: { armed: 1 }, rings: [] });
  const want = [{ name: "deposit", answer: "none", outcomes: {}, rings: [] }, armed("binary"), armed("repacked"), armed("sealedEnvelopeId"), { name: "predicted", answer: "uniform", outcomes: { rung: 1 }, rings: ["h-1"] }];
  const seen = [step("deposit", { answer: undefined }), step("binary", { outcomes: { rung: 1 }, rings: 1, deliveries: [d("h-1", "x")] }), step("repacked", { outcomes: { armed: 1 } }), step("sealedEnvelopeId", { outcomes: { armed: 1 } }), step("predicted", { outcomes: { armed: 1 } })];
  const r = judge(want, seen);
  assert.equal(r.status, "fail");
  assert.ok(r.diffs.some((x) => x.startsWith("step 2 (binary)")) && r.diffs.some((x) => x.startsWith("step 5 (predicted)")), r.diffs.join("\n"));
});
