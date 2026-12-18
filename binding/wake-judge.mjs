// wake-judge.mjs — the one judge of a wake case (dev only). Pure: it reads the recorders'
// logs (wake-kit Party.log), the store readings and the statements the case made before it
// ran, and nothing else; metrics never enter it.
//
// Three values. fail: an observation contradicts a statement, or an observation in the case's
// window is explained by none. open: evidence is missing or ambiguous (no answer seen, a gap
// in the receiver's connection, an error the session reported, a frame that did not open).
// pass: every statement is borne out and every observation explained. "No ring" holds only
// for a window the receiver's log shows open from start to end with no error in it.
import { checkDocument, checkRefusal } from "./wake-check.mjs";

const PICKUP_STATUS = "https://didcomm.org/messagepickup/3.0/status";
const ENVELOPE = "https://trusttasks.org/binding/didcomm/0.1/envelope";
const INBOUND = new Set(["tsp", "unopened", "didcomm", "error"]);
const within = (e, a, b) => e.t >= a && e.t <= b;

/** Whether `log` shows the connection open at `a` and nothing breaking it until `b`. */
export function complete(log, a, b) {
  const before = log.filter((e) => (e.kind === "open" || e.kind === "close") && e.t <= a).at(-1);
  return before?.kind === "open" && !log.some((e) => within(e, a, b) && e.t > a && (e.kind === "close" || e.kind === "error"));
}

/**
 * statements:
 *   { kind: "answer", party, request, want: "uniform" | { set: boolean } | { refusal: code } }
 *   { kind: "rings", party, receiverDid, from, to, handles: [handle, …] }   exactly these, each once
 *   { kind: "stored", id, recipient }                                        read from the store
 *   { kind: "received", party, sender, qid, from, to }                       exactly this mail from sender
 *   { kind: "evidence", name, want }                                         a recorded value (an HTTP status)
 * logs: { [party]: log }; evidence: [{ kind: "store", id, recipient, present }]; [from, to] the case.
 */
export async function judge({ statements, logs, evidence = [], from, to, mediatorDid }) {
  const fails = [], opens = [], notes = [];
  const claimed = new Set();
  const claim = (es) => { for (const e of es) claimed.add(e); return es; };
  const inbound = (party, a, b) => (logs[party] ?? []).filter((e) => INBOUND.has(e.kind) && within(e, a, b));

  for (const s of statements) {
    const at = `${s.kind}${s.request ? ` ${s.request.id}` : ""}${s.handles ? ` [${s.handles.join(",")}]` : ""}`;
    if (s.kind === "answer") {
      const es = claim(inbound(s.party, from, to).filter((e) =>
        (e.kind === "tsp" && e.doc?.threadId === s.request.id) || (e.kind === "didcomm" && e.message?.pthid === s.request.id)));
      const distinct = [...new Map(es.map((e) => [e.qid, e])).values()];
      if (es.length > distinct.length) notes.push(`${at}: the same answer handed ${es.length}×`);
      if (distinct.length === 0) { opens.push(`${at}: no answer seen`); continue; }
      if (distinct.length > 1) { fails.push(`${at}: ${distinct.length} different answers`); continue; }
      const [e] = distinct;
      if (s.want.refusal) {
        if (e.kind !== "didcomm") { fails.push(`${at}: answered, expected the refusal ${s.want.refusal}`); continue; }
        const why = checkRefusal(e, { mediatorDid, pthid: s.request.id });
        if (e.message?.body?.code !== s.want.refusal) why.push(`code ${e.message?.body?.code}, expected ${s.want.refusal}`);
        if (why.length) fails.push(`${at}: ${why.join("; ")}`);
        continue;
      }
      if (e.kind !== "tsp" || !e.doc) { fails.push(`${at}: refused (${e.message?.body?.code ?? e.kind}), expected an answer`); continue; }
      const task = s.want === "uniform" ? "request" : "set";
      const why = await checkDocument(e.doc, { task, answer: true, issuer: mediatorDid, recipient: s.request.issuer, threadId: s.request.id });
      if (task === "set" && e.doc.payload?.wakeCapable !== s.want.set) why.push(`wakeCapable ${e.doc.payload?.wakeCapable}`);
      if (why.length) fails.push(`${at}: ${why.join("; ")}`);
    } else if (s.kind === "rings") {
      const es = claim(inbound(s.party, s.from, s.to).filter((e) => e.kind === "didcomm" && e.message?.type !== PICKUP_STATUS));
      for (const e of es) {
        const why = e.from !== mediatorDid ? ["not sent by the mediator"] : e.message?.type !== ENVELOPE ? [`type ${e.message?.type}`]
          : await checkDocument(e.message.body, { task: "ring", issuer: mediatorDid, recipient: s.receiverDid });
        if (why.length) fails.push(`${at}: invalid delivery ${e.message?.body?.id ?? e.qid}: ${why.join("; ")}`);
      }
      const byDoc = new Map();
      for (const e of es) byDoc.set(e.message?.body?.id ?? e.qid, [...(byDoc.get(e.message?.body?.id ?? e.qid) ?? []), e]);
      for (const [id, ds] of byDoc) if (ds.length > 1) fails.push(`${at}: ring ${id} handed ${ds.length}×`);
      const got = [...byDoc.values()].map((ds) => ds[0].message?.body?.payload?.handle);
      const missing = [...s.handles], extra = [];
      for (const h of got) { const i = missing.indexOf(h); if (i >= 0) missing.splice(i, 1); else extra.push(h); }
      const whole = complete(logs[s.party] ?? [], s.from, s.to);
      if (extra.length) fails.push(`${at}: rings for ${JSON.stringify(extra)} beyond the expected`);
      else if (missing.length) (whole ? fails : opens).push(`${at}: no ring for ${JSON.stringify(missing)} in the window`);
      else if (!whole) opens.push(`${at}: the receiver's connection was not seen open through the window`);
    } else if (s.kind === "stored") {
      const r = evidence.find((x) => x.kind === "store" && x.id === s.id && x.recipient === s.recipient);
      if (!r) opens.push(`stored ${s.id}: not read`);
      else if (!r.present) fails.push(`stored ${s.id}: the store holds no such message for the recipient`);
    } else if (s.kind === "received") {
      const es = claim(inbound(s.party, s.from, s.to).filter((e) => e.kind === "tsp" && e.from === s.sender));
      const qids = [...new Set(es.map((e) => e.qid))];
      if (qids.length > 1 || (qids.length === 1 && qids[0] !== s.qid)) fails.push(`received ${s.qid}: handed ${JSON.stringify(qids)}`);
      else if (qids.length === 0) (complete(logs[s.party] ?? [], s.from, s.to) ? fails : opens).push(`received ${s.qid}: not handed in the window`);
    } else if (s.kind === "evidence") {
      const r = evidence.find((x) => x.kind === "evidence" && x.name === s.name);
      if (!r) opens.push(`${s.name}: not recorded`);
      else if (r.value !== s.want) fails.push(`${s.name}: ${r.value}, expected ${s.want}`);
    } else fails.push(`unknown statement ${s.kind}`);
  }
  // every observation in the case's window is explained by a statement, or it decides
  for (const [party, log] of Object.entries(logs)) {
    for (const e of log.filter((x) => INBOUND.has(x.kind) && within(x, from, to) && !claimed.has(x))) {
      if (e.kind === "didcomm" && e.message?.type === PICKUP_STATUS) continue;
      if (e.kind === "error" || e.kind === "unopened") opens.push(`${party}: ${e.kind} ${e.why ?? e.message ?? ""}`);
      else fails.push(`${party}: ${e.kind} from ${e.from} not explained (${e.doc?.type ?? e.message?.type ?? "mail"})`);
    }
  }
  return { status: fails.length ? "fail" : opens.length ? "open" : "pass", lines: [...fails, ...opens, ...notes] };
}
