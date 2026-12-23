// pickup-cost.mjs — the one judge of live-pickup-cost-probe.mjs, pure, so it is tested without a mediator
// (test/pickup-cost.test.mjs).
//
// One rule for every result here: it has three ways out. Observed yes, observed no, or undetermined with its
// reasons. Only an answer that was read says yes or no: the mediator's own answer, checked field by field against
// what was stored for exactly this account. Silence, a deadline, a broken connection, a killed request or an
// unreadable answer is never a yes and never a no; it is undetermined ("no-answer" for a look, "open" for a step,
// "undetermined" elsewhere), and every reason that applies is kept, none replaces another.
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
  if (r.state !== "read") return { outcome: r.state, why: r.why, kinds: [r.state === "foreign" ? "foreign" : "fetch"], own: 0, unknown: 0, missing: stored.size, ids: [] };
  return compare(stored, r.ids);
}

/** Whether a socket look has its whole answer: a `status` with a valid count, and at least that many different
 *  frames. The probe stops waiting on this, and the judge reads it: one rule in one place. */
export function socketComplete (status, frames) {
  const c = countOf(status);
  return c !== null && new Set(frames).size >= c;
}

/** One account's look over the socket with live delivery, from what the socket showed (`obs`):
 *    opened       the socket opened
 *    error        what the socket reported when it failed (an upgrade refused, an error, a close), if it did
 *    closedEarly  it closed before the answer was complete
 *    deadline     the look's deadline ran out before the answer was complete
 *    status       the body of the mediator's `status` threaded to this socket's live-delivery-change, or null
 *    unthreaded   how many `status` messages came that were not threaded to it
 *    frames       the ids (SHA-256 of the frame text) of the TSP frames, in order, repeats included
 *  The frames are never opened. Every reason that applies is kept, each with its kind (socket, status, frames),
 *  so a missing status and missing frames are both named and counted apart. */
export function judgeSocket (did, stored, obs) {
  const frames = obs?.frames ?? [];
  const seen = new Set(frames);
  const repeats = frames.length - seen.size;
  const status = obs?.status ?? null;
  if (status && status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", kinds: ["foreign"], own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  const reasons = [];
  if (!obs?.opened) reasons.push(["socket", `the socket did not open${obs?.error ? ` (${obs.error})` : ""}`]);
  else if (obs.closedEarly) reasons.push(["socket", `the socket closed before the answer was complete${obs.error ? ` (${obs.error})` : ""}`]);
  else if (obs.error) reasons.push(["socket", `the socket failed (${obs.error})`]);
  const count = countOf(status);
  if (!status) reasons.push(["status", `no status threaded to the change${obs?.unthreaded ? ` (${obs.unthreaded} not threaded to it)` : ""}`]);
  else if (count === null) reasons.push(["status", "a status without a valid message count"]);
  const expected = count ?? stored.size;
  if (seen.size < expected) reasons.push(["frames", `${seen.size} of the ${expected} frame(s) ${count !== null ? "the status names" : "stored"} came`]);
  if (reasons.length) {
    const why = `${obs?.deadline ? "deadline passed: " : ""}${reasons.map(([, w]) => w).join("; ")}`;
    return { outcome: "no-answer", why, kinds: reasons.map(([k]) => k), own: 0, unknown: 0, missing: stored.size, repeats, ids: [] };
  }
  const r = compare(stored, seen);
  if (r.outcome !== "mismatch" && count !== seen.size) return { ...r, outcome: "mismatch", why: `the status names ${count}, ${seen.size} different frame(s) came`, repeats };
  return { ...r, repeats };
}

/** One account's answer to a status-request: says how many wait, not which. `expected`: how many were stored
 *  for this account. mail or empty only where the count named is exactly that. */
export function judgeStatus (did, expected, status, why) {
  if (!status) return { outcome: "no-answer", why: why ?? "no status", kinds: ["status"], own: 0, unknown: 0, missing: expected, ids: [] };
  if (status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", kinds: ["foreign"], own: 0, unknown: 0, missing: expected, ids: [] };
  const count = countOf(status);
  if (count === null) return { outcome: "no-answer", why: "a status without a valid message count", kinds: ["status"], own: 0, unknown: 0, missing: expected, ids: [] };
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

/** What the abort step shows, from what was seen of the child (times in ms from its start):
 *    firstFrameAt  when the first frame that is a stored test message of the account it came for was seen
 *    killSentAt    when the probe sent SIGKILL, set only for the abort (ABORT_MS after that frame)
 *    gaveUpAt      when the probe gave up waiting for such a frame and killed the child to end the step
 *    exit          { code, signal, at }: how and when the child ended
 *  Three ways out: "observed" (the frame, then the kill no earlier than `abortMs` after it, then the end by that
 *  signal), "not-aborted" (the child was seen to end on its own, before any kill), "undetermined" (otherwise). */
export function judgeAbort (ev, abortMs) {
  const exit = ev?.exit;
  if (!exit) return { state: "undetermined", why: "the child's end was not seen" };
  const ownEnd = exit.signal !== "SIGKILL" && ev.killSentAt == null && ev.gaveUpAt == null;
  if (ownEnd) return { state: "not-aborted", why: `the child ended by ${exit.signal ?? `code ${exit.code}`} at ${exit.at} ms, before any kill${ev.firstFrameAt == null ? " and before a stored test message reached it" : ""}` };
  if (ev.firstFrameAt == null) return { state: "undetermined", why: `no stored test message reached the child${ev.gaveUpAt != null ? ` within ${ev.gaveUpAt} ms` : ""}` };
  if (ev.killSentAt == null) return { state: "undetermined", why: "no kill was sent after the first frame" };
  if (ev.killSentAt - ev.firstFrameAt < abortMs - 1) return { state: "undetermined", why: `the kill came ${ev.killSentAt - ev.firstFrameAt} ms after the first frame, not ${abortMs}` };
  if (exit.signal !== "SIGKILL" || !(exit.at >= ev.killSentAt)) return { state: "not-aborted", why: `the child ended by ${exit.signal ?? `code ${exit.code}`} at ${exit.at} ms, not by the kill at ${ev.killSentAt} ms` };
  return { state: "observed" };
}

/** The presence step after the abort: a message shown to be gone fails whatever else; otherwise the step is only
 *  as good as the abort it follows (open where the abort was not observed). */
export function judgeAbortStep (abort, presence) {
  if (presence.verdict === "fail") return presence;
  if (abort.state !== "observed") return { ...presence, verdict: "open", why: `abort ${abort.state}: ${abort.why}` };
  return presence;
}

const COMPLETE = new Set(["mail", "empty", "mismatch"]);   // looks whose answer was read whole

/** How often each stored message was carried again, over the passes of one method. `stored`: Map account → Set of
 *  ids; `passes`: one Map per pass, account → { outcome, carried: [[id, bytes], …] } as that account's look ended
 *  and received (repeats included). Per stored id and pass, three ways out: seen; not seen in a look whose answer
 *  was read whole (mail, empty, mismatch); undetermined (a look without a complete answer). An id counts only
 *  under its own account. */
export function tallyCarried (stored, passes) {
  let messages = 0, inEvery = 0, min = Infinity, max = 0, notSeen = 0, undetermined = 0, transmissions = 0, repeats = 0, unknown = 0, bytes = 0;
  for (const [acct, ids] of stored) {
    for (const id of ids) {
      messages++;
      let seenIn = 0;
      for (const p of passes) {
        const look = p.get(acct);
        if ((look?.carried ?? []).some(([x]) => x === id)) seenIn++;
        else if (COMPLETE.has(look?.outcome)) notSeen++;
        else undetermined++;
      }
      min = Math.min(min, seenIn); max = Math.max(max, seenIn);
      if (seenIn === passes.length) inEvery++;
    }
  }
  for (const p of passes) {
    for (const [acct, look] of p) {
      const own = stored.get(acct) ?? new Set();
      const counted = new Set();
      for (const [id, b] of look?.carried ?? []) {
        transmissions++; bytes += b;
        if (!own.has(id)) unknown++; else if (counted.has(id)) repeats++; else counted.add(id);
      }
    }
  }
  return { messages, passes: passes.length, seenInPassesMin: messages ? min : 0, seenInPassesMax: max, seenInEveryPass: inEvery, notSeenInACompleteLook: notSeen, undeterminedIdPasses: undetermined, transmissions, repeatsWithinALook: repeats, unknownTransmissions: unknown, bytes };
}

/** What a control on a socket shows for one status-request (`obs`: connected, error, closedEarly, sent, live,
 *  changeAnswered, replies). Three ways out: "answered" (a `status` for this account threaded to the request),
 *  "not answered" (the request went out and the socket stood open for the whole wait without one), "undetermined"
 *  (the socket did not open or failed, the request did not go out, or with live delivery the change got no status). */
export function judgeControl (obs, reqId, did, waitedMs) {
  const replies = obs?.replies ?? [];
  if (replies.some((m) => m?.type === "https://didcomm.org/messagepickup/3.0/status" && m.thid === reqId && m.body?.recipient_did === did && countOf(m.body) !== null)) return { state: "answered" };
  const other = replies.map((m) => m?.type ?? "unreadable");
  if (!obs?.connected) return { state: "undetermined", why: `the socket did not open${obs?.error ? ` (${obs.error})` : ""}`, other };
  if (obs.live && !obs.changeAnswered) return { state: "undetermined", why: "no status to the live-delivery-change, so the request did not go out", other };
  if (!obs.sent) return { state: "undetermined", why: "the request did not go out", other };
  if (obs.error || obs.closedEarly) return { state: "undetermined", why: `the socket failed during the wait${obs.error ? ` (${obs.error})` : ""}`, other };
  return { state: "not answered", why: `no status threaded to the request within ${waitedMs} ms, the socket open throughout`, other };
}

/** What the mediator's answer to one deposit (`/inbound`) shows (`res`: { status, text } as read, or { error }).
 *  Three ways out: "stored" (the answer names this recipient and the id the probe computed), "refused" (the answer
 *  is the mediator's problem report, with its code), "undetermined" (no answer read, an unreadable one, or one that
 *  says neither). A deposit whose answer was lost may well be stored; it is never counted as refused. */
export function readDeposit (res, did, expected) {
  if (!res || res.error !== undefined) return { state: "undetermined", why: `no answer read (${res?.error ?? "none"})` };
  let j; try { j = JSON.parse(res.text); } catch { return { state: "undetermined", why: `an unreadable answer (status ${res.status})` }; }
  const named = j?.data?.Stored?.messages;
  if (Array.isArray(named)) {
    if (named.some((x) => Array.isArray(x) && x[0] === did && x[1] === expected)) return { state: "stored" };
    return { state: "undetermined", why: "a Stored answer that does not name this recipient and id" };
  }
  let report = null; try { report = typeof j?.message === "string" ? JSON.parse(j.message) : null; } catch { /* not a report */ }
  if (typeof report?.code === "string" && /^e\.p\./.test(report.code)) return { state: "refused", code: report.code, httpStatus: res.status, comment: typeof report.comment === "string" ? report.comment : undefined };
  return { state: "undetermined", why: `an answer that names neither a stored id nor a refusal (status ${res.status})` };
}

/** The deposits of a setup, counted by what the mediator's answers showed: stored, refused, undetermined. */
export function depositSummary (accounts) {
  const all = accounts.flatMap((a) => a.deposits);
  const of = (st) => all.filter((d) => d.state === st);
  return { deposited: all.length, stored: of("stored").length, refused: of("refused").length, undetermined: of("undetermined").length, refusedCodes: [...new Set(of("refused").map((d) => d.code))], undeterminedWhy: [...new Set(of("undetermined").map((d) => d.why))].slice(0, 3) };
}
/** The setup is established only where every deposit was shown to be stored; otherwise the run has no verdict,
 *  and the reason keeps refused and undetermined apart. */
export function setupEstablished (dep) {
  if (dep.deposited > 0 && dep.stored === dep.deposited) return { established: true };
  return { established: false, why: `of ${dep.deposited} deposits ${dep.stored} shown stored, ${dep.refused} refused (${dep.refusedCodes.join(", ") || "none"}), ${dep.undetermined} undetermined (${dep.undeterminedWhy.join("; ") || "none"})` };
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
    reasons: rows.reduce((acc, r) => { for (const k of r.kinds ?? []) acc[k] = (acc[k] ?? 0) + 1; return acc; }, {}),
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
