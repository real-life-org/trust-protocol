// wake-judge.mjs — the three statements of the wake bench that are judged (dev only). Pure:
// it reads the parties' records (wake-kit Party.log) and the store readings, nothing else.
//
//   judgeQueueId   the queue id A predicted is the store's key for the message held for B
//                  (MSG:<id>:<hash of B>), and B is handed the message under that id
//   judgeRings     every DIDComm message the receiver was handed, at each arrival, passes the ring
//                  checks (outer message and document) or, if of the pickup status type, the
//                  status checks (checkStatus); every arrival was read. How many rings came is
//                  not part of it: that is printed as an observation
//   judgeOutcome   a request that was written to the socket once has exactly one answer, which
//                  arrived after it and is the one expected (an answer document or a refusal code)
//   judgeEffect    a push/provision sent to the gateway over DIDComm through the mediator, and by
//                  no other way, takes effect: a wake for the handle posted over HTTP before it
//                  was written is refused (permissionDenied), one posted after it is delivered.
//                  The gateway can act on it only if it opened it (its key-agreement secret) and
//                  took it from its queue at the mediator: logged in and receiving
//
// Each gives pass, fail (an observation contradicts it) or open (evidence missing or ambiguous).
// Everything else the bench sees (no ring for a wrong id, exactly one ring, accounts, HTTP
// statuses, relays) is printed as an observation and never judged.
import { checkDocument, checkRing, checkRefusal, checkAnswer, show } from "./wake-check.mjs";
import { didHash, docKey } from "./wake-kit.mjs";

const PICKUP_STATUS = "https://didcomm.org/messagepickup/3.0/status";
const STATUS_BODY = new Set(["recipient_did", "message_count", "total_bytes", "live_delivery", "longest_waited_seconds", "newest_received_time", "oldest_received_time"]);
const verdict = (fails, opens, lines = []) => ({ status: fails.length ? "fail" : opens.length ? "open" : "pass", lines: [...fails, ...opens, ...lines] });
const ingressOf = (log, qid) => log.filter((e) => e.kind === "in" && e.qid === qid);
const READ = new Set(["tsp", "didcomm", "unopened", "error"]);

/**
 * The one pairing of arrivals and readings: the n-th reading of a frame belongs to its n-th
 * arrival at the socket. `arrivalOf(e)` is a reading's own arrival (or none on record);
 * `arrivalsOf(qid)` every arrival of a frame, read or not, for the rules that depend on time
 * (a repeat is reported, but its arrival counts);
 * `unread` lists the frames that came in more often than they were read, with `read` the number
 * of readings (0: never read, its content unknown; more: the same bytes again, which the client
 * library hands over only once for a TSP frame).
 */
export function pairing(log) {
  const count = new Map(), arrival = new Map();
  for (const e of log) {
    if (!READ.has(e.kind) || e.qid === undefined) continue;
    const n = count.get(e.qid) ?? 0;
    count.set(e.qid, n + 1);
    arrival.set(e, ingressOf(log, e.qid)[n] ?? null);
  }
  const unread = [];
  for (const q of new Set(log.filter((x) => x.kind === "in").map((x) => x.qid))) {
    const came = ingressOf(log, q).length, read = count.get(q) ?? 0;
    if (came > read) unread.push({ qid: q, came, read });
  }
  return { arrivalOf: (e) => arrival.get(e) ?? null, arrivalsOf: (qid) => ingressOf(log, qid), unread };
}
/** Frames of a party that came in and were never read: their content is unknown, so a judgement that
 *  rests on that party's record stays open. Repeats of bytes already read are only reported. */
function unreadOpens(log, opens, lines) {
  for (const u of pairing(log).unread) {
    if (u.read === 0) opens.push(`frame ${u.qid.slice(0, 12)} came in ${u.came}× and was never read`);
    else lines.push(`frame ${u.qid.slice(0, 12)} came in ${u.came}×, read ${u.read}× (the same bytes again)`);
  }
}

const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
/** Every document id that two different documents of the case carry, sent or received: different
 *  by their canonical content (docKey), not by the frame or envelope they came in. The same
 *  document again, in another envelope, is a repeat and no conflict. */
export function reusedIds(logs) {
  const byId = new Map();
  const add = (id, key) => { if (typeof id === "string") byId.set(id, new Set([...(byId.get(id) ?? []), key])); };
  for (const log of Object.values(logs)) for (const e of log) {
    if (e.kind === "sent" && e.docId !== undefined) { add(e.docId, e.docKey); continue; }
    const http = e.kind === "http-out" || e.kind === "http-in" ? parse(e.body) : null; // documents in HTTP bodies count too
    const doc = e.kind === "tsp" ? e.doc : e.kind === "didcomm" ? e.message?.body : http && typeof http.type === "string" ? http : null;
    if (doc && typeof doc === "object") add(doc.id, docKey(doc));
  }
  return new Set([...byId].filter(([, keys]) => keys.size > 1).map(([id]) => id));
}

/** The records as handed in; `judge` below has copied them (a judge never sees an entry written while it runs). */
const snapshot = (log, logs) => ({ log, logs: logs ?? {} });

async function queueId({ readings, log: live, sender, recipient, predicted }) {
  const { log } = snapshot(live);
  const fails = [], opens = [];
  const key = `MSG:${predicted}:${await didHash(recipient)}`;
  if (readings.length !== 1) opens.push(`the store was read ${readings.length}× for the predicted id`);
  else if (readings[0].state !== "present" && readings[0].state !== "absent") opens.push(`the store reading failed: ${show(readings[0].why)}`);
  else if (readings[0].key !== key) fails.push(`the store reading is of ${show(readings[0].key)}, not ${key}`);
  else if (readings[0].state === "absent") fails.push(`the store holds no ${key}`);
  const handed = log.filter((e) => e.kind === "tsp" && e.from === sender);
  const qids = [...new Set(handed.map((e) => e.qid))];
  if (qids.some((q) => q !== predicted)) fails.push(`B was handed A's mail under ${show(qids)}, predicted ${predicted}`);
  else if (qids.length === 0) opens.push("B was not seen handed A's mail");
  else if (ingressOf(log, predicted).length === 0) opens.push("B's socket did not record the frame it read");
  const lines = [];
  unreadOpens(log, opens, lines);
  return verdict(fails, opens, lines);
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

async function rings({ log: live, logs: all, mediatorDid, receiverDid }) {
  const { log, logs } = snapshot(live, all);
  const fails = [], opens = [], lines = [];
  const reused = reusedIds(logs);
  const pairs = pairing(log);
  for (const e of log.filter((x) => READ.has(x.kind))) {
    if (e.kind !== "didcomm") { opens.push(`${e.kind} at the receiver: ${show(e.why ?? e.message)}`); continue; }
    const arrived = pairs.arrivalOf(e);
    if (!arrived) { opens.push(`message ${e.qid.slice(0, 12)} read without its frame on record`); continue; }
    if (e.message?.type === PICKUP_STATUS) {
      const why = checkStatus(e, { mediatorDid, receiverDid });
      if (why.length) fails.push(`pickup status ${e.qid.slice(0, 12)}: ${why.join("; ")}`);
      continue;
    }
    const why = await checkRing(e, { mediatorDid, receiverDid, arrived: Math.floor(arrived.at / 1000) });
    if (reused.has(e.message?.body?.id)) why.push("its document id is used by another document");
    if (why.length) fails.push(`ring ${show(e.message?.body?.id)}: ${why.join("; ")}`);
  }
  // a ring is checked at each arrival (its expiry depends on it), and every DIDComm arrival is
  // read: any arrival without its reading is open, so no arrival escapes the expiry rule. Whether
  // a ring came before or after a request is not part of this statement (it names no request):
  // that is an observation
  for (const u of pairs.unread) opens.push(`frame ${u.qid.slice(0, 12)} came in ${u.came}×, read ${u.read}×`);
  return verdict(fails, opens, lines);
}

/** `want`: "uniform" (#response, {}), { set: boolean } (#response), or { refusal: code }. */
async function outcome({ log: live, logs: all, request, want, mediatorDid }) {
  const { log, logs } = snapshot(live, all);
  const fails = [], opens = [], lines = [];
  // the verdict on an answer waits for every frame the requester was handed: one never read may be another answer
  unreadOpens(log, opens, lines);
  const sent = log.filter((e) => e.kind === "sent" && e.docId === request.id);
  if (sent.length !== 1) return verdict(sent.length ? [`the request was sent ${sent.length}×`] : [], sent.length ? [] : ["the request was not seen sent"]);
  const out = log.filter((e) => e.kind === "out" && e.qid === sent[0].frame);
  if (out.length !== 1) return verdict(out.length > 1 ? [`its frame was written ${out.length}×`] : [], out.length ? [] : ["its frame was not seen written"]);
  if (sent[0].docKey !== docKey(request)) return verdict(["the request judged is not the document sent under its id"], []);
  const answers = log.filter((e) => (e.kind === "tsp" && e.doc?.threadId === request.id) || (e.kind === "didcomm" && e.message?.pthid === request.id));
  const distinct = [...new Map(answers.map((e) => [e.qid, e])).values()];
  if (distinct.length === 0) return verdict([], [...opens, "no answer seen"], lines);
  if (distinct.length > 1) return verdict([`${distinct.length} different answers`], opens, lines);
  const [a] = distinct;
  // every arrival of the answer's frame counts, a repeat of the same bytes too: any of them before
  // the request was written is a contradiction
  const arrivals = pairing(log).arrivalsOf(a.qid), arrived = arrivals[0];
  if (!arrived) opens.push("the answer's frame is not on record");
  else if (arrivals.some((x) => x.seq < out[0].seq)) fails.push("the answer arrived before the request was written");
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
  return verdict(fails, opens, [...lines, `answered ${(arrived ? arrived.t - out[0].t : NaN).toFixed(0)} ms after the write`]);
}

/** One rule for every judgement that rests on preconditions: a missing precondition comes first
 *  and leaves the statement open; it fails only when every precondition is shown and the
 *  observation contradicts it. */
const preconditioned = (opens, v) => (opens.length ? { status: "open", lines: [...opens, ...v.lines] } : v);
/** The one HTTP exchange for document `doc` posted by party `http`, read from the bodies as
 *  written: exactly one request body is `doc` (by its JCS key), the first answer after it is
 *  threaded to it, and it is the only answer threaded to `doc` in the whole case. Every reason it
 *  is not that is a gap (open). */
function posted(logs, http, doc, opens) {
  const log = logs[http];
  const out = log.filter((e) => e.kind === "http-out" && docKey(parse(e.body)) === docKey(doc));
  if (out.length !== 1) { opens.push(`${show(doc?.id)} was not seen posted once`); return null; }
  const back = log.find((e) => e.kind === "http-in" && e.seq > out[0].seq);
  const a = parse(back?.body);
  if (a?.threadId !== doc.id) { opens.push(`no answer to ${show(doc.id)} on record`); return null; }
  const threaded = Object.values(logs).flat().filter((e) => e.kind === "http-in" && parse(e.body)?.threadId === doc.id);
  if (threaded.length !== 1) { opens.push(`${threaded.length} answers threaded to ${show(doc.id)} in the case`); return null; }
  return { seq: out[0].seq, a, status: back.status };
}
/** The mediator's own logins, the only requests a judge does not read: at its origin, these paths. */
const LOGINS = new Set(["/mediator/v1/authenticate/challenge", "/mediator/v1/authenticate"]);
/** Every document of `type` that the parties sent, read from the bytes: each HTTP body (anywhere
 *  but the mediator's own logins, `mediatorOrigin` and exactly those paths) and each DIDComm body
 *  as packed. A body that is no document is a gap: it may carry one. */
function sentOfType(logs, type, mediatorOrigin, opens) {
  const found = [];
  for (const [name, log] of Object.entries(logs)) for (const e of log) {
    if (e.kind === "sent" && e.via === "didcomm") { const d = parse(e.body); if (d?.type === type) found.push({ via: "didcomm", party: name, e, d }); continue; }
    if (e.kind !== "http-out") continue;
    let url = null;
    try { url = new URL(e.url); } catch { /* unreadable */ }
    if (url && url.host === mediatorOrigin && LOGINS.has(url.pathname)) continue;
    const d = parse(e.body);
    if (d === null || typeof d !== "object") { opens.push(`${name} sent a request the judge cannot read (${show(e.url)})`); continue; }
    if (d.type === type) found.push({ via: "http", party: name, e, d });
  }
  return found;
}
/** The handle the gateway issued for `register` and the controller the registration named, only
 *  when G2 passes for that registration (its answer names the gateway's DID); null and a gap
 *  otherwise. The one place the gateway statements bind a handle to the gateway that issued it. */
async function issued(logs, http, register, gatewayDid, opens) {
  const r = await exchange({ logs, http, request: register, want: "success", gatewayDid });
  if (r.v.status !== "pass") { opens.push(`the registration: ${r.v.lines.join("; ")}`); return null; }
  return { handle: r.a.payload.wakeHandle.handle, controller: register.payload?.controllerVtaDid };
}

async function effect({ logs: all, http, didcomm, gatewayDid, mediatorOrigin, register, provision, before, after }) {
  const { logs } = snapshot([], all);
  const fails = [], opens = [], lines = [];
  for (const name of [http, didcomm]) unreadOpens(logs[name], opens, lines);
  const iss = await issued(logs, http, register, gatewayDid, opens);
  // the provision, read from the bytes: sent once in all, over DIDComm, as judged, by the
  // controller, to this gateway, for the issued handle, allowing the controller
  const provisions = sentOfType(logs, provision.type, mediatorOrigin, opens);
  const viaDidcomm = provisions.filter((p) => p.via === "didcomm" && p.party === didcomm);
  if (provisions.length !== viaDidcomm.length || provisions.length > 1) opens.push(`provisions were sent ${provisions.length}×: ${provisions.map((p) => `${p.party} over ${p.via}`).join(", ")}`);
  const written = viaDidcomm.length === 1 ? logs[didcomm].filter((e) => e.kind === "out" && e.qid === viaDidcomm[0].e.frame) : [];
  if (written.length !== 1) opens.push("the provision was not seen written once over DIDComm");
  else {
    const w = viaDidcomm[0].e, why = [];
    if (docKey(viaDidcomm[0].d) !== docKey(provision)) why.push("it is not the document judged");
    if (w.to !== gatewayDid) why.push("it went to another DID");
    if (!iss || w.from !== iss.controller || provision.issuer !== iss.controller) why.push("it is not the controller's");
    if (!iss || provision.payload?.handle !== iss.handle) why.push("it is for another handle");
    if (!iss || !provision.payload?.policy?.allowedTriggers?.includes(iss.controller)) why.push("it does not allow the controller");
    if (why.length) opens.push(`the provision written: ${why.join(", ")}`);
  }
  for (const [what, w] of [["first", before], ["second", after]]) {
    if (!iss || w.payload?.handle !== iss.handle || w.issuer !== iss.controller || w.recipient !== gatewayDid) opens.push(`the ${what} wake is not the controller's, for the issued handle, to this gateway`);
  }
  // each wake judged by G2's one rule (exchange): the first refused, the second delivered
  const b = await exchange({ logs, http, request: before, want: { error: "permissionDenied" }, gatewayDid });
  const a = await exchange({ logs, http, request: after, want: "success", gatewayDid });
  if (b.seq && written[0] && b.seq > written[0].seq) opens.push("the first wake was posted after the provision was written");
  if (a.seq && written[0] && a.seq < written[0].seq) opens.push("the second wake was posted before the provision was written");
  if (b.v.status !== "pass") {
    if ((await exchange({ logs, http, request: before, want: "success", gatewayDid })).v.status === "pass") fails.push("the wake before the provision was delivered");
    else opens.push(`the wake before the provision: ${b.v.lines.join("; ")}`);
  }
  if (a.v.status !== "pass") opens.push(`the wake after the provision: ${a.v.lines.join("; ")}`);
  return preconditioned(opens, verdict(fails, [], lines));
}

/** judgeOutcome for a wake/set expected `wakeCapable: true`, and the set names the handle the
 *  gateway issued for `register` (C's records) and that gateway. */
async function setIssued({ log, logs, http, register, set, gatewayDid, mediatorDid }) {
  const v = await outcome({ log, logs, request: set, want: { set: true }, mediatorDid });
  const opens = [];
  const iss = await issued(logs, http, register, gatewayDid, opens);
  const wh = set.payload?.wakeHandle;
  if (iss && (wh?.handle !== iss.handle || wh?.gateway !== gatewayDid)) opens.push("the set names another handle or gateway than the one issued");
  return preconditioned(opens, v);
}

/** G2: the gateway's one answer to `request`, posted directly by party `http` (read from the bytes:
 *  the request body as posted, the answer body as received), is in its answer profile
 *  (checkAnswer) with HTTP 200, and its id is no other document's. */
async function exchange({ logs, http, request, want, gatewayDid }) {
  const fails = [], opens = [], lines = [];
  unreadOpens(logs[http], opens, lines);
  const r = posted(logs, http, request, opens);
  if (r) {
    if (r.status !== 200) fails.push(`HTTP ${r.status}`);
    const why = await checkAnswer(r.a, { request, gatewayDid, want });
    if (why.length) fails.push(why.join("; "));
    if (reusedIds(logs).has(r.a.id)) fails.push("its id is used by another document");
  }
  return { v: verdict(fails, opens, lines), a: r?.a, seq: r?.seq };
}
const answerFor = async (o) => (await exchange(o)).v;

/** G3: `request` (a wake from a DID not allowed) is refused with permissionDenied, after the
 *  controller's provision of that handle with the controller alone took effect (its answer in the
 *  profile, posted before the wake). Without that evidence the statement is open. */
async function notAllowed({ logs, http, provision, request, gatewayDid }) {
  const opens = [];
  // the prerequisite is G2's own verdict on the provision, nothing judged a second way
  const p = await exchange({ logs, http, request: provision, want: "success", gatewayDid });
  const w = await exchange({ logs, http, request, want: { error: "permissionDenied" }, gatewayDid });
  const triggers = provision.payload?.policy?.allowedTriggers;
  if (p.v.status !== "pass") opens.push(`the provision did not take effect on record: ${p.v.lines.join("; ")}`);
  if (p.seq && w.seq && w.seq < p.seq) opens.push("the wake was posted before the provision");
  if (provision.payload?.handle !== request.payload?.handle) opens.push("the provision is for another handle");
  if (!Array.isArray(triggers) || triggers.length !== 1 || triggers[0] !== provision.issuer || provision.issuer === request.issuer) opens.push("the provision does not allow its controller alone");
  const v = w.v;
  return preconditioned(opens, v);
}

/** A statement about the gateway's holding of a handle, judged on its preconditions: every
 *  document in `before` (the registration and provisions it rests on) passes G2 and was posted
 *  before the probe, and every recorded fact (a sweep, a restart, a time) is shown. Then the probe's
 *  answer by G2's rule: held, or taskFailed with the message "unknown handle". Any missing
 *  precondition leaves it open. */
async function held({ logs, http, probe, holds, want, before = [], facts = [], gatewayDid }) {
  const opens = [];
  const p = await exchange({ logs, http, request: probe, want: want ?? (holds ? "success" : { error: "taskFailed", message: "unknown handle" }), gatewayDid });
  for (const item of before) {
    // a precondition is a document C posted, or { doc, http } posted by another party
    const doc = item?.doc ?? item, by = item?.http ?? http;
    const r = await exchange({ logs, http: by, request: doc, want: item?.want ?? "success", gatewayDid });
    if (r.v.status !== "pass") opens.push(`precondition ${show(doc.type?.split("/spec/")[1])} ${show(doc.id)}: ${r.v.lines.join("; ")}`);
    else if (p.seq && r.seq > p.seq) opens.push(`precondition ${show(doc.id)} was posted after the probe`);
  }
  for (const f of facts) if (!f.ok) opens.push(`precondition ${f.name}: ${f.why}`);
  return preconditioned(opens, p.v);
}

/** Every judge works on a deep copy of its input, taken when it is called, before it first waits
 *  (rule 6): a record or document changed meanwhile changes nothing in the verdict. This is the
 *  one place the copy is made. */
const judge = (fn) => (input) => fn(structuredClone(input));
export const judgeQueueId = judge(queueId);
export const judgeRings = judge(rings);
export const judgeOutcome = judge(outcome);
export const judgeEffect = judge(effect);
export const judgeSetIssued = judge(setIssued);
export const judgeAnswer = judge(answerFor);
export const judgeNotAllowed = judge(notAllowed);
export const judgeHeld = judge(held);
/** For an observation: the label of the first `wants` entry ([label, want]) whose expectation G2's
 *  rule shows for the answer to `request`; otherwise "not measured" with the reasons. */
export const classifyAnswer = judge(async ({ logs, http, request, gatewayDid, wants }) => {
  const why = [];
  for (const [label, want] of wants) {
    const v = (await exchange({ logs, http, request, want, gatewayDid })).v;
    if (v.status === "pass") return label;
    why.push(`${label}: ${v.lines.join("; ")}`);
  }
  return `not measured (${why.join(" | ").slice(0, 300)})`;
});

/**
 * A case's statements, settled. `announced`: the names the case gave before it began;
 * `judged`: Map name → verdict of those it reached; `error`: why it stopped, if it did. An
 * announced statement it did not reach is open; one it judged without announcing fails.
 */
export function settle(announced, judged, error) {
  const out = announced.map((name) => (judged.has(name) ? { name, ...judged.get(name) }
    : { name, status: "open", lines: [error ? `the case did not finish: ${show(error)}` : "the case did not reach it"] }));
  for (const [name, v] of judged) if (!announced.includes(name)) out.push({ name, ...v, status: "fail", lines: ["judged without being announced", ...v.lines] });
  return out;
}
/** The run's tally and exit code: 1 on a fail, 3 on an open, 2 when nothing was judged, else 0. */
export function summary(statuses) {
  const n = (s) => statuses.filter((x) => x === s).length;
  return { pass: n("pass"), fail: n("fail"), open: n("open"), exit: n("fail") ? 1 : n("open") ? 3 : statuses.length ? 0 : 2 };
}
