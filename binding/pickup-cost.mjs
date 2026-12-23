// pickup-cost.mjs — the one judge of live-pickup-cost-probe.mjs, pure, so it is tested without a mediator
// (test/pickup-cost.test.mjs).
//
// One rule for every verdict here: a verdict rests on an observation that is shown. "mail", "empty" and "pass"
// need the mediator's own answer, checked field by field against what was stored for exactly this account; a
// missing, malformed or unmatched piece of evidence gives "no-answer" (a look) or "open" (a step), never a
// confirmed result.
//
// The probe looks at many recipient accounts side by side. Every observation keeps two things apart: the account
// that was asked (the place), and whom what was found belongs to, read from the thing itself (the `to_address` a
// fetch names, the `recipient_did` of a status, the id of a frame against what was stored for that account). A
// set of ids found anywhere is never compared with a set stored anywhere.

/** The outcome of one look at one account:
 *    mail       the mediator's complete answer names exactly the test messages stored for this account (at least one)
 *    empty      the mediator's complete answer names none, and none was stored for this account
 *    mismatch   a complete answer of the mediator that does not match what was stored for this account (a message
 *               missing, an unknown one, a count that differs): a finding, not a confirmation
 *    no-answer  no complete, well-formed answer within the deadline (`why`)
 *    foreign    the answer names something that does not belong to this account (`why`) */
export const OUTCOMES = Object.freeze(["mail", "empty", "mismatch", "no-answer", "foreign"]);
const CONFIRMED = new Set(["mail", "empty"]);

/** The count a `status` names, or null where it is not a non-negative safe integer as the mediator sent it
 *  (no conversion: null, false, "", [] and true are no count). */
export function countOf (status) {
  const c = status?.message_count;
  return typeof c === "number" && Number.isSafeInteger(c) && c >= 0 ? c : null;
}

/** Reads one account's fetch, all pages: whether it can be read as this account's, and the ids it names.
 *  `owner`: the account's address as the mediator names it in `to_address` (the SHA-256 of its DID, hex);
 *  `answer`: { ok, items: [{ id, to, digestOk }], limit? }. The one place where a fetch is read. */
export function readFetch (owner, answer) {
  if (!answer || answer.ok !== true || !Array.isArray(answer.items)) return { state: "no-answer", why: answer?.why ?? "no answer" };
  const ids = new Set();
  for (const it of answer.items) {
    if (it?.to !== owner) return { state: "foreign", why: `a message for ${String(it?.to).slice(0, 24)}… in this account's fetch` };
    if (it.digestOk !== true) return { state: "foreign", why: `message ${String(it.id).slice(0, 12)}… is not named by the SHA-256 of its text` };
    if (typeof it.id !== "string" || ids.has(it.id)) return { state: "foreign", why: `message ${String(it.id).slice(0, 12)}… named twice or without an id` };
    ids.add(it.id);
  }
  if (typeof answer.limit === "number" && answer.items.length >= answer.limit) return { state: "no-answer", why: `a full page of ${answer.limit}: more may wait` };
  return { state: "read", ids };
}

/** Compares the ids an answer named with the ids stored for the account: mail or empty only on an exact match. */
function compare (stored, ids) {
  const own = [...ids].filter((id) => stored.has(id));
  const unknown = ids.size - own.length;
  const missing = [...stored].filter((id) => !ids.has(id)).length;
  if (unknown || missing) return { outcome: "mismatch", why: `${missing} stored message(s) not named, ${unknown} unknown`, own: own.length, unknown, missing, ids: own };
  return { outcome: own.length ? "mail" : "empty", own: own.length, unknown: 0, missing: 0, ids: own };
}

/** One account's answer to `/fetch` (one page): `stored` the ids its sender's deposits were stored under. */
export function judgeFetch (owner, stored, answer) {
  const r = readFetch(owner, answer);
  if (r.state !== "read") return { outcome: r.state, why: r.why, own: 0, unknown: 0, missing: stored.size, ids: [] };
  return compare(stored, r.ids);
}

/** Whether a socket look has its whole answer: a `status` with a valid count, and at least that many different
 *  frames. The probe stops waiting on this, and the judge reads it: one rule in one place. */
export function socketComplete (status, frames) {
  const c = countOf(status);
  return c !== null && new Set(frames).size >= c;
}

/** One account's look over the socket with live delivery. `frames`: the ids (SHA-256 of the frame text) of the
 *  TSP frames that came on this account's socket, in order, repeats included; `status`: the body of the
 *  mediator's `status` threaded to this socket's live-delivery-change, or null. The frames are never opened. */
export function judgeSocket (did, stored, frames, status, why) {
  const seen = new Set(frames);
  const repeats = frames.length - seen.size;
  if (status && status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  if (!status) return { outcome: "no-answer", why: why ?? "no status within the deadline", own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  const count = countOf(status);
  if (count === null) return { outcome: "no-answer", why: "a status without a valid message count", own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  if (!socketComplete(status, frames)) return { outcome: "no-answer", why: why ?? `the status names ${count}, ${seen.size} different frame(s) came within the deadline`, own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  const r = compare(stored, seen);
  if (r.outcome !== "mismatch" && count !== seen.size) return { ...r, outcome: "mismatch", why: `the status names ${count}, ${seen.size} different frame(s) came`, repeats };
  return { ...r, repeats };
}

/** One account's answer to a status-request: says how many wait, not which. `expected`: how many were stored
 *  for this account. mail or empty only where the count named is exactly that. */
export function judgeStatus (did, expected, status, why) {
  if (!status) return { outcome: "no-answer", why: why ?? "no status", own: 0, unknown: 0, missing: expected, ids: [] };
  if (status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", own: 0, unknown: 0, missing: expected, ids: [] };
  const count = countOf(status);
  if (count === null) return { outcome: "no-answer", why: "a status without a valid message count", own: 0, unknown: 0, missing: expected, ids: [] };
  if (count !== expected) return { outcome: "mismatch", why: `the status names ${count}, ${expected} stored`, own: count, unknown: 0, missing: 0, ids: [], count };
  return { outcome: count ? "mail" : "empty", own: count, unknown: 0, missing: 0, ids: [], count };
}

/** The counter-run's verdict: is every stored message still at the mediator?
 *  `stored`: Map account → Set of ids; `after`: Map account → { owner, answer }: the account's address and a full
 *  fetch of its inbox (all pages, no `limit`), read by `readFetch`. One verdict for the whole step:
 *    fail  a fetch read as the account's lacks one of its stored ids, or names something that is not its own
 *    open  no account lacks anything, but at least one fetch could not be read: its presence is not determined
 *    pass  every account's fetch was read, and every stored id is there under its own account */
export function judgePresence (stored, after) {
  const missing = [], undetermined = [], foreign = [];
  let present = 0, total = 0;
  for (const [acct, ids] of stored) {
    total += ids.size;
    const f = after.get(acct);
    const r = readFetch(f?.owner, f?.answer);
    if (r.state === "no-answer") { undetermined.push(acct); continue; }
    if (r.state === "foreign") { foreign.push({ acct, why: r.why }); continue; }
    for (const id of ids) { if (r.ids.has(id)) present++; else missing.push({ acct, id }); }
  }
  const verdict = missing.length || foreign.length ? "fail" : undetermined.length ? "open" : "pass";
  return { verdict, present, total, missing, undetermined, foreign };
}

/** Whether the abort step was observed: a first frame that is a stored test message of the account it came for,
 *  then the kill sent no earlier than `abortMs` after it, then the child's end by that SIGKILL. Times in ms from
 *  the child's start. Without every piece the abort is not shown. */
export function judgeAbort (ev, abortMs) {
  if (!ev || ev.firstFrameAt == null) return { observed: false, why: "no stored test message reached the child" };
  if (ev.killSentAt == null) return { observed: false, why: "no kill was sent after the first frame" };
  if (ev.killSentAt - ev.firstFrameAt < abortMs - 1) return { observed: false, why: `the kill came ${ev.killSentAt - ev.firstFrameAt} ms after the first frame, not ${abortMs}` };
  if (ev.exit?.signal !== "SIGKILL" || !(ev.exit.at >= ev.killSentAt)) return { observed: false, why: `the child ended by ${ev.exit?.signal ?? `code ${ev.exit?.code}`}, not by the kill` };
  return { observed: true };
}

/** The presence step after the abort: a message shown to be gone fails whatever else; otherwise the step is only
 *  as good as the abort it follows (open where the abort was not observed). */
export function judgeAbortStep (abort, presence) {
  if (presence.verdict === "fail") return presence;
  if (!abort.observed) return { ...presence, verdict: "open", why: abort.why };
  return presence;
}

/** How often each stored message was carried again, over the passes of one method. `stored`: Map account → Set of
 *  ids; `passes`: one Map per pass, account → [[id, bytes], …] as that account's look received them (repeats
 *  included). Every stored id counts, also one never seen (0 passes); an id counts only under its own account. */
export function tallyCarried (stored, passes) {
  let messages = 0, inEvery = 0, never = 0, min = Infinity, max = 0, transmissions = 0, repeats = 0, unknown = 0, bytes = 0;
  for (const [acct, ids] of stored) {
    for (const id of ids) {
      messages++;
      const seenIn = passes.filter((p) => (p.get(acct) ?? []).some(([x]) => x === id)).length;
      min = Math.min(min, seenIn); max = Math.max(max, seenIn);
      if (seenIn === passes.length) inEvery++;
      if (seenIn === 0) never++;
    }
  }
  for (const p of passes) {
    for (const [acct, carried] of p) {
      const own = stored.get(acct) ?? new Set();
      const counted = new Set();
      for (const [id, b] of carried) {
        transmissions++; bytes += b;
        if (!own.has(id)) unknown++; else if (counted.has(id)) repeats++; else counted.add(id);
      }
    }
  }
  return { messages, passes: passes.length, seenInPassesMin: messages ? min : 0, seenInPassesMax: max, seenInEveryPass: inEvery, neverSeen: never, transmissions, repeatsWithinALook: repeats, unknownTransmissions: unknown, bytes };
}

/** What a control on a socket shows for one request: "answered" only by a `status` for this account threaded to
 *  that request; a connection that failed is kept apart from a wait that ran out. */
export function judgeControl ({ connected, error, replies }, reqId, did, waitedMs) {
  if (!connected) return { state: "connection failed", why: error ?? "the socket did not open" };
  if (replies.some((m) => m?.type === "https://didcomm.org/messagepickup/3.0/status" && m.thid === reqId && m.body?.recipient_did === did && countOf(m.body) !== null)) return { state: "answered" };
  if (error) return { state: "connection failed", why: error };
  return { state: `no answer within ${waitedMs} ms`, other: replies.map((m) => m?.type ?? "unreadable") };
}

/** p-th percentile (nearest rank) of a list of numbers; null for an empty list. */
export function percentile (xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** A pass over many accounts, summed up. `rows`: [{ outcome, ms, endedAt, out, in }] (endedAt: ms after the pass
 *  began). `budgetMs`: accounts whose look ended inside it with a confirmed answer (mail or empty). */
export function summarize (rows, budgetMs) {
  const by = Object.fromEntries(OUTCOMES.map((o) => [o, rows.filter((r) => r.outcome === o).length]));
  const ms = rows.map((r) => r.ms);
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  return {
    accounts: rows.length, ...by,
    inBudget: rows.filter((r) => CONFIRMED.has(r.outcome) && r.endedAt <= budgetMs).length,
    passMs: rows.length ? Math.max(...rows.map((r) => r.endedAt)) : 0,
    medianMs: percentile(ms, 50), p95Ms: percentile(ms, 95),
    bytesOut: sum("out"), bytesIn: sum("in"),
    perAccountOut: rows.length ? Math.round(sum("out") / rows.length) : 0,
    perAccountIn: rows.length ? Math.round(sum("in") / rows.length) : 0,
    ...Object.fromEntries(["mail", "empty"].flatMap((o) => {
      const of = rows.filter((r) => r.outcome === o);
      const mean = (k) => (of.length ? Math.round(of.reduce((a, r) => a + (r[k] ?? 0), 0) / of.length) : null);
      return [[`${o}Out`, mean("out")], [`${o}In`, mean("in")], [`${o}MedianMs`, percentile(of.map((r) => r.ms), 50)]];
    })),
  };
}

/** A new order of the accounts for every pass, so no account is always last (Fisher–Yates over `rand`). */
export function shuffled (n, rand) {
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
