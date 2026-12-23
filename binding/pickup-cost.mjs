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

/** The one reader of an HTTP answer of the mediator (`res`: { status, text } as read, or { error }), for every
 *  request of the probe: sign-in, `/inbound`, `/fetch`. The contract, as mediator 0.66.0 has it (tag v0.66.0,
 *  `SuccessResponse` / `ErrorResponse` in affinidi-messaging-mediator-common/src/errors.rs, and as recorded from the
 *  test mediator, test/pickup-cost-io.test.mjs): the body names the HTTP status again in `httpCode`; a success is
 *  HTTP 200 with `errorCode` 0 and `data`; an error has a 4xx or 5xx status, an `errorCode` other than 0 and its
 *  type in `errorCodeStr`. Ways out: "success" (`data`), "error" (`type`, `report` where the type is a DIDComm
 *  problem report), and "unclear" with the reason: nothing read, unreadable, or a status and a body that do not
 *  agree. Neither the status nor the body counts alone. */
export function readAnswer (res) {
  if (!res || res.error !== undefined) return { kind: "unclear", why: `no answer read (${res?.error ?? "none"})` };
  const { status } = res;
  let j; try { j = JSON.parse(res.text); } catch { return { kind: "unclear", why: `an unreadable answer (status ${status})` }; }
  if (!j || typeof j !== "object") return { kind: "unclear", why: `an unreadable answer (status ${status})` };
  if (j.httpCode !== status) return { kind: "unclear", why: `HTTP status ${status}, but the body names ${j.httpCode ?? "none"}` };
  if (status === 200 && j.errorCode === 0 && j.data && typeof j.data === "object") return { kind: "success", status, data: j.data };
  if (status >= 400 && status <= 599 && Number.isInteger(j.errorCode) && j.errorCode !== 0 && typeof j.errorCodeStr === "string" && !j.data) {
    let report = null;
    if (j.errorCodeStr === "DIDCommProblemReport") { try { report = JSON.parse(j.message); } catch { /* no report */ } }
    return { kind: "error", status, type: j.errorCodeStr, report, why: `status ${status}: ${j.errorCodeStr} ${String(j.message ?? "").slice(0, 160)}`.trim() };
  }
  return { kind: "unclear", why: `an answer that is neither a success nor an error of the mediator (status ${status})` };
}

/** The refusals the mediator answers with 503 although it decided them: its queue gates run before the store
 *  (messages/queue_limits.rs and `store_envelope` in messages/store.rs, v0.66.0). Every other 503 (the store
 *  failed, throttled or unreachable) leaves open whether the message is there. */
const QUEUE_GATES = new Set(["e.p.limits.queue.peer", "e.p.limits.queue.sender", "e.p.limits.queue.recipient"]);

/** What the mediator's answer to one deposit (`/inbound`) shows. Three ways out: "stored" (a success whose `Stored`
 *  names exactly this recipient with the id the probe computed, and no error), "refused" (a DIDComm problem report
 *  with an `e.p.` code, on a 4xx or, for a queue gate, on the 503 the mediator uses there), "undetermined" (every
 *  other answer, with the reason). A deposit whose answer was lost or contradicts itself may well be stored; it is
 *  never counted as refused. */
export function readDeposit (res, did, expected) {
  const a = readAnswer(res);
  if (a.kind === "unclear") return { state: "undetermined", why: a.why };
  if (a.kind === "success") {
    const { messages, errors } = a.data.Stored ?? {};
    if (!Array.isArray(messages) || !Array.isArray(errors)) return { state: "undetermined", why: "a success without a Stored list" };
    if (errors.length) return { state: "undetermined", why: `a Stored answer with ${errors.length} error(s)` };
    if (messages.length === 1 && messages[0]?.[0] === did && messages[0]?.[1] === expected) return { state: "stored" };
    return { state: "undetermined", why: "a Stored answer that does not name exactly this recipient and id" };
  }
  const code = a.report?.code;
  const decided = typeof code === "string" && (a.status < 500 ? /^e\.p\./.test(code) : a.status === 503 && QUEUE_GATES.has(code));
  if (decided) return { state: "refused", code, comment: typeof a.report.comment === "string" ? a.report.comment : undefined };
  return { state: "undetermined", why: `an error that is no refusal of this deposit (${a.why})` };
}

/** The first deposit of a row not shown stored, and what may be said of it: a refused one is not stored, an
 *  undetermined one is only not confirmed (the message may be there). */
export function firstUnconfirmed (deposits) {
  const d = deposits.find((x) => x.state !== "stored");
  if (!d) return null;
  const said = d.state === "refused" ? "first not stored" : "first not confirmed";
  return { said, k: d.k, state: d.state, code: d.code, httpStatus: d.httpStatus, why: d.why ?? d.comment, text: `${said}: #${d.k ?? "-"}, ${d.state}${d.code ? ` ${d.code}` : ""}${d.httpStatus ? `, HTTP ${d.httpStatus}` : ""}${d.why ? `: ${d.why}` : ""}` };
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
