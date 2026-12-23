// pickup-cost.mjs — the one judge of live-pickup-cost-probe.mjs, pure, so it is tested without a mediator
// (test/pickup-cost.test.mjs).
//
// The probe looks at many recipient accounts side by side. Every observation keeps two things apart: the account
// that was asked (the place), and whom what was found belongs to, read from the thing itself (the `to_address` a
// fetch names, the `recipient_did` of a status, the id of a frame against what was stored for that account). A
// set of ids found anywhere is never compared with a set stored anywhere: an id found under the wrong account is
// a finding of its own, never a match.

/** The outcome of one look at one account. Four kinds, kept apart:
 *    mail       the mediator answered and named waiting messages of this account (`own`: how many)
 *    empty      the mediator answered and named none (a confirmed empty inbox, not a quiet socket)
 *    no-answer  no answer that says either within the deadline (`why`)
 *    foreign    the answer names something that does not belong to this account (`why`)
 *  `unknown` counts messages addressed to this account that are none of its stored test messages: they are no
 *  "new message" (G8), and they make the outcome neither mail nor empty by themselves. */
export const OUTCOMES = Object.freeze(["mail", "empty", "no-answer", "foreign"]);

/** One account's answer to `/fetch`. `owner`: the account's address as the mediator names it in `to_address`
 *  (the SHA-256 of its DID, hex); `items`: [{ id, to, digestOk }] as the mediator gave them; `stored`: the ids
 *  the deposits of this account's sender were stored under (a Set). */
export function judgeFetch (owner, stored, answer) {
  if (!answer?.ok) return { outcome: "no-answer", why: answer?.why ?? "no answer", own: 0, unknown: 0, ids: [] };
  const ids = [];
  let unknown = 0;
  for (const it of answer.items) {
    if (it.to !== owner) return { outcome: "foreign", why: `a message for ${String(it.to).slice(0, 24)}… in this account's fetch`, own: 0, unknown: 0, ids: [] };
    if (!it.digestOk) return { outcome: "foreign", why: `message ${String(it.id).slice(0, 12)}… is not named by the SHA-256 of its text`, own: 0, unknown: 0, ids: [] };
    if (stored.has(it.id)) ids.push(it.id); else unknown++;
  }
  return { outcome: answer.items.length ? (ids.length ? "mail" : "no-answer") : "empty", why: answer.items.length && !ids.length ? "only messages that are no stored test message" : undefined, own: ids.length, unknown, ids, pageFull: answer.items.length >= (answer.limit ?? Infinity) };
}

/** One account's look over the socket with live delivery. `frames`: the ids (SHA-256 of the frame text) of the
 *  TSP frames that came on this account's socket; `status`: the body of the mediator's `status` answer to the
 *  live-delivery-change, or null when none came. The frames are never opened: who a frame belongs to is read
 *  from its id against what was stored for this account, and from the status's `recipient_did`. */
export function judgeSocket (did, stored, frames, status, why) {
  if (status && status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", own: 0, unknown: 0, ids: [] };
  const ids = frames.filter((id) => stored.has(id));
  const unknown = frames.length - ids.length;
  if (!status) return { outcome: "no-answer", why: why ?? "no status within the deadline", own: ids.length, unknown, ids };
  const count = Number(status.message_count);
  if (!Number.isInteger(count) || count < 0) return { outcome: "no-answer", why: "a status without a message count", own: ids.length, unknown, ids };
  if (count === 0 && frames.length === 0) return { outcome: "empty", own: 0, unknown: 0, ids };
  if (frames.length < count) return { outcome: "no-answer", why: `the status names ${count}, ${frames.length} frame(s) came within the deadline`, own: ids.length, unknown, ids, count };
  return { outcome: ids.length ? "mail" : "no-answer", why: ids.length ? undefined : "only frames that are no stored test message", own: ids.length, unknown, ids, count };
}

/** One account's answer to a status-request. Says how many wait, not which: `own` is the count named. */
export function judgeStatus (did, status, why) {
  if (!status) return { outcome: "no-answer", why: why ?? "no status", own: 0, unknown: 0, ids: [] };
  if (status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient", own: 0, unknown: 0, ids: [] };
  const count = Number(status.message_count);
  if (!Number.isInteger(count) || count < 0) return { outcome: "no-answer", why: "a status without a message count", own: 0, unknown: 0, ids: [] };
  return { outcome: count ? "mail" : "empty", own: count, unknown: 0, ids: [], count };
}

/** The counter-run's verdict: is every stored message still at the mediator?
 *  `stored`: Map account → Set of ids; `after`: Map account → { owner, answer }: the account's address and a full
 *  fetch of its inbox (all pages), as `judgeFetch` takes them. One verdict for the whole step:
 *    fail  a successful fetch of an account lacks one of its stored ids, or names something that is not its own
 *    open  no account lacks anything, but the fetch of at least one failed: its presence is not determined
 *    pass  every account was fetched, and every stored id is there under its own account */
export function judgePresence (stored, after) {
  const missing = [], undetermined = [], foreign = [];
  let present = 0, total = 0;
  for (const [acct, ids] of stored) {
    total += ids.size;
    const f = after.get(acct);
    if (!f?.answer?.ok) { undetermined.push(acct); continue; }
    const j = judgeFetch(f.owner, ids, f.answer);
    if (j.outcome === "foreign") { foreign.push({ acct, why: j.why }); continue; }
    const got = new Set(j.ids);
    for (const id of ids) { if (got.has(id)) present++; else missing.push({ acct, id }); }
  }
  const verdict = missing.length || foreign.length ? "fail" : undetermined.length ? "open" : "pass";
  return { verdict, present, total, missing, undetermined, foreign };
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
  const answered = (r) => r.outcome === "mail" || r.outcome === "empty";
  const ms = rows.map((r) => r.ms);
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  return {
    accounts: rows.length, ...by,
    inBudget: rows.filter((r) => answered(r) && r.endedAt <= budgetMs).length,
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
