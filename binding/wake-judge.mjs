// wake-judge.mjs — the three statements of the wake bench that are judged (dev only). Pure:
// it reads the parties' records (wake-kit Party.log) and the store readings, nothing else.
//
//   judgeQueueId   the queue id A predicted is the store's key for the message held for B
//                  (MSG:<id>:<hash of B>), and B is handed the message under that id
//   judgeRings     every DIDComm message the receiver was handed is a valid ring (outer message
//                  and document) or a valid pickup status, and nothing it was handed went unread
//   judgeOutcome   a request that was written to the socket once has exactly one answer, which
//                  arrived after it and is the one expected (an answer document or a refusal code)
//
// Each gives pass, fail (an observation contradicts it) or open (evidence missing or ambiguous).
// Everything else the bench sees (no ring for a wrong id, exactly one ring, accounts, HTTP
// statuses, relays) is printed as an observation and never judged.
import { checkDocument, checkRing, checkRefusal, show } from "./wake-check.mjs";

const PICKUP_STATUS = "https://didcomm.org/messagepickup/3.0/status";
const STATUS_BODY = new Set(["recipient_did", "message_count", "total_bytes", "live_delivery", "longest_waited_seconds", "newest_received_time", "oldest_received_time"]);
const verdict = (fails, opens, lines = []) => ({ status: fails.length ? "fail" : opens.length ? "open" : "pass", lines: [...fails, ...opens, ...lines] });
const ingressOf = (log, qid) => log.filter((e) => e.kind === "in" && e.qid === qid);
const READ = new Set(["tsp", "didcomm", "unopened", "error"]);

/** Every document id that two different documents of the case use. */
export function reusedIds(logs) {
  const byId = new Map();
  for (const log of Object.values(logs)) for (const e of log) {
    const doc = e.kind === "tsp" ? e.doc : e.kind === "didcomm" ? e.message?.body : null;
    if (doc && typeof doc === "object" && typeof doc.id === "string") byId.set(doc.id, new Set([...(byId.get(doc.id) ?? []), e.qid]));
  }
  return new Set([...byId].filter(([, qids]) => qids.size > 1).map(([id]) => id));
}

/** The records as they are now: a judge never sees an entry written while it runs. */
const snapshot = (log, logs) => ({ log: [...log], logs: Object.fromEntries(Object.entries(logs ?? {}).map(([n, l]) => [n, [...l]])) });

export function judgeQueueId({ readings, log: live, sender, predicted }) {
  const { log } = snapshot(live);
  const fails = [], opens = [];
  if (readings.length !== 1) opens.push(`the store was read ${readings.length}× for the predicted id`);
  else if (readings[0].state === "absent") fails.push(`the store holds no ${readings[0].key}`);
  else if (readings[0].state !== "present") opens.push(`the store reading failed: ${show(readings[0].why)}`);
  const handed = log.filter((e) => e.kind === "tsp" && e.from === sender);
  const qids = [...new Set(handed.map((e) => e.qid))];
  if (qids.some((q) => q !== predicted)) fails.push(`B was handed A's mail under ${show(qids)}, predicted ${predicted}`);
  else if (qids.length === 0) opens.push("B was not seen handed A's mail");
  else if (ingressOf(log, predicted).length === 0) opens.push("B's socket did not record the frame it read");
  return verdict(fails, opens);
}

/** A pickup status as the mediator writes it (message_pickup.rs): from it, for this receiver, nothing else. */
function checkStatus({ from, message }, { mediatorDid, receiverDid }) {
  const why = [];
  if (from !== mediatorDid) why.push("not sent by the mediator");
  const body = message?.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return [...why, "no body"];
  for (const k of Object.keys(body)) if (!STATUS_BODY.has(k)) why.push(`status member ${show(k)}`);
  if (body.recipient_did !== receiverDid) why.push("recipient_did");
  if (typeof body.live_delivery !== "boolean") why.push("live_delivery");
  return why;
}

export async function judgeRings({ log: live, logs: all, mediatorDid, receiverDid }) {
  const { log, logs } = snapshot(live, all);
  const fails = [], opens = [], lines = [];
  const reused = reusedIds(logs);
  let rings = 0;
  for (const e of log.filter((x) => READ.has(x.kind))) {
    if (e.kind !== "didcomm") { opens.push(`${e.kind} at the receiver: ${show(e.why ?? e.message)}`); continue; }
    const arrived = ingressOf(log, e.qid)[0];
    if (!arrived) { opens.push(`message ${e.qid.slice(0, 12)} read without its frame on record`); continue; }
    if (e.message?.type === PICKUP_STATUS) {
      const why = checkStatus(e, { mediatorDid, receiverDid });
      if (why.length) fails.push(`pickup status ${e.qid.slice(0, 12)}: ${why.join("; ")}`);
      continue;
    }
    rings++;
    const why = await checkRing(e, { mediatorDid, receiverDid, arrived: Math.floor(arrived.at / 1000) });
    if (reused.has(e.message?.body?.id)) why.push("its document id is used by another document");
    if (why.length) fails.push(`ring ${show(e.message?.body?.id)}: ${why.join("; ")}`);
  }
  for (const e of log.filter((x) => x.kind === "in")) {
    if (!log.some((x) => READ.has(x.kind) && x.qid === e.qid)) opens.push(`frame ${e.qid.slice(0, 12)} handed over and never read`);
  }
  if (rings === 0 && !fails.length) opens.push("no ring to check");
  lines.push(`${rings} ring${rings === 1 ? "" : "s"} checked`);
  return verdict(fails, opens, lines);
}

/** `want`: "uniform" (#response, {}), { set: boolean } (#response), or { refusal: code }. */
export async function judgeOutcome({ log: live, logs: all, request, want, mediatorDid }) {
  const { log, logs } = snapshot(live, all);
  const fails = [], opens = [];
  const sent = log.filter((e) => e.kind === "sent" && e.docId === request.id);
  if (sent.length !== 1) return verdict(sent.length ? [`the request was sent ${sent.length}×`] : [], sent.length ? [] : ["the request was not seen sent"]);
  const out = log.filter((e) => e.kind === "out" && e.qid === sent[0].frame);
  if (out.length !== 1) return verdict(out.length > 1 ? [`its frame was written ${out.length}×`] : [], out.length ? [] : ["its frame was not seen written"]);
  const answers = log.filter((e) => (e.kind === "tsp" && e.doc?.threadId === request.id) || (e.kind === "didcomm" && e.message?.pthid === request.id));
  const distinct = [...new Map(answers.map((e) => [e.qid, e])).values()];
  if (distinct.length === 0) return verdict([], ["no answer seen"]);
  if (distinct.length > 1) return verdict([`${distinct.length} different answers`], []);
  const [a] = distinct;
  const arrived = ingressOf(log, a.qid)[0];
  if (!arrived) opens.push("the answer's frame is not on record");
  else if (arrived.seq < out[0].seq) fails.push("the answer arrived before the request was written");
  if (reusedIds(logs).has(a.doc?.id ?? a.message?.id)) fails.push("the answer's id is used by another document");
  if (want.refusal) {
    if (a.kind !== "didcomm") fails.push(`answered, expected the refusal ${want.refusal}`);
    else {
      const why = checkRefusal(a, { mediatorDid, pthid: request.id });
      if (a.message?.body?.code !== want.refusal) why.push(`code ${show(a.message?.body?.code)}`);
      if (why.length) fails.push(why.join("; "));
    }
  } else if (a.kind !== "tsp" || !a.doc) fails.push(`refused (${show(a.message?.body?.code)}), expected an answer`);
  else {
    const task = want === "uniform" ? "request" : "set";
    const why = await checkDocument(a.doc, { task, answer: true, issuer: mediatorDid, recipient: request.issuer, threadId: request.id });
    if (task === "set" && a.doc.payload?.wakeCapable !== want.set) why.push(`wakeCapable ${show(a.doc.payload?.wakeCapable)}`);
    if (why.length) fails.push(why.join("; "));
  }
  return verdict(fails, opens, [`answered ${(arrived ? arrived.t - out[0].t : NaN).toFixed(0)} ms after the write`]);
}
