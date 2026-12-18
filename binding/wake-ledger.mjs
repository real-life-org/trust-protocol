// wake-ledger.mjs — the one place that judges a run of live-wake-probe.mjs (dev only).
//
// The probe writes what it observed into a Ledger, step by step (one step per action: a
// request, a deposit, a connection): every push/wake delivery the test receiver was handed in
// the step's window, whatever its handle, each checked on its own; the answer to the step's
// request; the change of the mediator's counters across the step. Only then `judge` compares the
// whole observed sequence with the whole expected one: exact counts, exact outcomes, the handle
// of every ring, and the order of the steps. What cannot be told apart stays open.
//
// Pure: no network, no clock of its own (times come in with the observations), so
// test/wake-ledger.test.mjs runs it with fixed keys, times and bytes.
import { verifyProof } from "./wake-kit.mjs";

export const PUSH_WAKE = "https://trusttasks.org/spec/push/wake/0.2";
export const REQUEST_RESPONSE = "https://trusttasks.org/spec/messaging/wake/request/0.1#response";
const DIDCOMM_ENVELOPE = "https://trusttasks.org/binding/didcomm/0.1/envelope";
// push binding §2 and the mediator's ring (ring.rs): nothing else may travel to the gateway
const RING_PAYLOAD = new Set(["handle", "v", "mediator", "count", "urgency"]);
const RING_MEMBERS = new Set(["id", "type", "issuer", "recipient", "issuedAt", "payload", "proof", "x-errorFormat"]);
const ANSWER_MEMBERS = new Set(["id", "type", "issuer", "recipient", "issuedAt", "threadId", "payload", "proof"]);
const only = (obj, allowed) => obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every((key) => allowed.has(key));

/** One push/wake delivery as the receiver was handed it: every reason it is not a valid ring. */
export async function checkRing({ from, message }, { mediatorDid, receiverDid }) {
  const why = [];
  const d = message?.body;
  if (from !== mediatorDid) why.push("not sent by the mediator");
  if (message?.type !== DIDCOMM_ENVELOPE) why.push("not in the Trust Tasks envelope");
  if (d?.type !== PUSH_WAKE) why.push("not push/wake/0.2");
  if (!only(d, RING_MEMBERS)) why.push("members beyond the ring's");
  if (d?.["x-errorFormat"] !== undefined && d["x-errorFormat"] !== "trust-task-error") why.push("unknown error format");
  if (d?.issuer !== mediatorDid) why.push("issuer is not the mediator");
  if (d?.recipient !== receiverDid) why.push("recipient is not the receiver");
  if (typeof d?.id !== "string" || typeof d?.issuedAt !== "string") why.push("no id or issuedAt");
  const p = d?.payload;
  if (!only(p, RING_PAYLOAD)) why.push("payload carries more than handle, v, mediator, count, urgency");
  if (typeof p?.handle !== "string") why.push("no handle");
  if (p?.v !== 1) why.push("v is not 1");
  if (p?.mediator !== mediatorDid) why.push("mediator field is not the mediator");
  if (p?.urgency !== undefined && !["interactive", "background"].includes(p.urgency)) why.push("unknown urgency");
  if (p?.count !== undefined && !Number.isInteger(p.count)) why.push("count is not an integer");
  if (!(await verifyProof(d, mediatorDid))) why.push("proof does not hold (authentication, by the mediator)");
  return why;
}

/** The answer to one wake/request: uniform (`#response`, threaded to the request, payload exactly
 *  {}, signed by the mediator for the requester), an error (a refusal, with its code), timeout, or deviant. */
export async function checkAnswer(answer, request, { mediatorDid }, ms) {
  if (!answer) return { kind: "timeout" };
  if (answer.type === "problem-report") return { kind: "error", code: answer.payload?.code, ms };
  const why = [];
  if (answer.type !== REQUEST_RESPONSE) why.push(`type ${answer.type}`);
  if (answer.threadId !== request.id) why.push("not threaded to the request");
  if (!only(answer, ANSWER_MEMBERS)) why.push("members beyond the answer's");
  if (!only(answer.payload, new Set())) why.push(`payload ${JSON.stringify(answer.payload)}`);
  if (answer.issuer !== mediatorDid || answer.recipient !== request.issuer) why.push("issuer or recipient");
  if (!(await verifyProof(answer, mediatorDid))) why.push("proof does not hold");
  return why.length ? { kind: "deviant", why, ms } : { kind: "uniform", ms };
}

/** What a run observed, step by step, and the armed requests whose expiry a later window may count. */
export class Ledger {
  constructor() { this.steps = []; this.arms = []; }
  /**
   * One step: `answer` (checkAnswer's result, or undefined for a step without a request),
   * `delta` (the counters' change across the window), `deliveries` (every push/wake delivery in the
   * window: { handle, docId, why }), `at` (the end of the window, ms), `consumesArm` (the step
   * stored the message the last armed request waits for, which then never expires).
   */
  record(name, { answer, delta = {}, deliveries = [], at = 0, consumesArm = false } = {}) {
    if (consumesArm) this.arms.pop();
    const outcomes = {};
    for (const [key, n] of Object.entries(delta)) if (key.startsWith("req:")) outcomes[key.slice(4)] = n;
    // an armed request's expiry is counted 120 s later (whole seconds, one sweep every 5 s), in
    // whatever window is open then: explained by an arm of this run that is due, oldest first, and
    // by nothing else
    let expired = outcomes.arm_expired ?? 0, explained = 0;
    while (expired > 0) {
      const i = this.arms.findIndex((a) => a.due <= at);
      if (i < 0) break;
      this.arms.splice(i, 1); expired--; explained++;
    }
    if (expired > 0) outcomes.arm_expired = expired; else delete outcomes.arm_expired;
    const step = { name, answer, outcomes, rings: delta["ring:sent"] ?? 0, deliveries, explainedExpiries: explained };
    if (outcomes.armed) for (let i = 0; i < outcomes.armed; i++) this.arms.push({ due: at + 115_000, step: name });
    this.steps.push(step);
    return step;
  }
}

const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Compare observed steps with expected ones, in order. An expected step: { name, answer:
 * "uniform" | "error:<code>" | "none", outcomes: { label: n }, rings: [handle, …] }.
 * Status: "pass" (every step exactly as expected); "open" (the only differences are an answer
 * that did not come in the window, or an arm_expired no arm of this run explains: no conclusion
 * either way); "fail" (anything else).
 */
export function judge(expected, observed) {
  const fails = [], opens = [];
  if (expected.length !== observed.length) fails.push(`expected ${expected.length} steps, observed ${observed.length}`);
  expected.forEach((e, i) => {
    const o = observed[i];
    if (!o) return;
    const at = `step ${i + 1} (${e.name})`;
    if (o.name !== e.name) fails.push(`${at}: observed step ${o.name}`);
    const answer = o.answer === undefined ? "none" : o.answer.kind === "error" ? `error:${o.answer.code}` : o.answer.kind;
    if (answer === "timeout" && e.answer !== "none") opens.push(`${at}: no answer in the window`);
    else if (answer !== e.answer) fails.push(`${at}: answer ${answer}${o.answer?.why ? ` (${o.answer.why.join(", ")})` : ""}, expected ${e.answer}`);
    const { arm_expired: stray, ...rest } = o.outcomes;
    if (!same(rest, e.outcomes)) fails.push(`${at}: outcomes ${JSON.stringify(o.outcomes)}, expected ${JSON.stringify(e.outcomes)}`);
    else if (stray) opens.push(`${at}: ${stray} arm_expired that no arm of this run explains`);
    if (o.rings !== e.rings.length) fails.push(`${at}: the mediator counted ${o.rings} rings sent, expected ${e.rings.length}`);
    for (const d of o.deliveries) if (d.why.length) fails.push(`${at}: invalid delivery of ${d.docId} for ${d.handle}: ${d.why.join("; ")}`);
    const docs = new Map();
    for (const d of o.deliveries) docs.set(d.docId, [...(docs.get(d.docId) ?? []), d]);
    for (const [id, ds] of docs) {
      if (ds.length > 1) fails.push(`${at}: ring ${id} handed ${ds.length}× in the window`);
      if (new Set(ds.map((d) => d.handle)).size > 1) fails.push(`${at}: ring ${id} handed under different handles`);
    }
    const got = [...docs.values()].map((ds) => ds[0].handle).sort();
    if (JSON.stringify(got) !== JSON.stringify([...e.rings].sort())) fails.push(`${at}: rings for ${JSON.stringify(got)}, expected ${JSON.stringify(e.rings)}`);
  });
  return { status: fails.length ? "fail" : opens.length ? "open" : "pass", diffs: [...fails, ...opens] };
}
