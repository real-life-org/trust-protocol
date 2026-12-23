// pickup-cost.mjs — reads single answers of the mediator for live-pickup-cost-probe.mjs, draws the verdict on what
// is still there, and sums up what the looks cost. Pure, tested in test/pickup-cost.test.mjs.
//
// Every result has three ways out: observed yes, observed no, or undetermined with its reason. Only an answer that
// was read says yes or no, checked field by field against what was stored for exactly this account. Silence, a
// deadline, a broken connection or an unreadable answer is undetermined ("no-answer" for a look or an inbox,
// "undetermined" for a deposit).

/** The probe's settings, read before anything runs: { settings } or { error }. */
export function readSettings (env) {
  if (!/^did:peer:2\./.test(env.MEDIATOR_DID ?? "")) return { error: "MEDIATOR_DID must be the did:peer:2 of the local test mediator" };
  const COUNTS = (env.COUNTS ?? "10,300").split(",").map((s) => (/^[1-9][0-9]{0,3}$/.test(s) ? Number(s) : null));
  if (COUNTS.includes(null)) return { error: `COUNTS "${env.COUNTS}" is no list of positive numbers` };
  const CHECK_MS = /^[1-9][0-9]{0,5}$/.test(env.CHECK_MS ?? "10000") ? Number(env.CHECK_MS ?? 10000) : null;
  if (CHECK_MS === null) return { error: `CHECK_MS "${env.CHECK_MS}" is no positive number` };
  return { settings: { MEDIATOR_DID: env.MEDIATOR_DID, COUNTS, CHECK_MS } };
}

/** The outcome of one look at one account:
 *    mail       the complete answer matches the test messages stored for this account (at least one): by id for a
 *               fetch, by number for a status, which names no ids
 *    empty      the complete answer names none, and none was stored for this account
 *    mismatch   a complete answer that does not match what was stored for this account (`why`)
 *    no-answer  no complete, well-formed answer within the deadline (`why`)
 *    foreign    the answer names something that does not belong to this account (`why`) */
export const OUTCOMES = Object.freeze(["mail", "empty", "mismatch", "no-answer", "foreign"]);

/** The count a `status` names, or null where it is not a non-negative safe integer as the mediator sent it
 *  (no conversion: null, false, "", [] and true are no count). */
export function countOf (status) {
  const c = status?.message_count;
  return typeof c === "number" && Number.isSafeInteger(c) && c >= 0 ? c : null;
}

/** Reads one account's fetch: whether it can be read as this account's, and the ids it names.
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

/** One account's answer to `/fetch`: `stored` the ids its sender's deposits were stored under. */
export function judgeFetch (owner, stored, answer) {
  const r = readFetch(owner, answer);
  if (r.state !== "read") return { outcome: r.state, why: r.why };
  const missing = [...stored].filter((id) => !r.ids.has(id)).length, unknown = r.ids.size - (stored.size - missing);
  if (unknown || missing) return { outcome: "mismatch", why: `${missing} stored message(s) not named, ${unknown} unknown` };
  return { outcome: r.ids.size ? "mail" : "empty" };
}

/** One account's answer to a status-request: says how many wait, not which. `expected`: how many were stored for
 *  this account; `status`: the body of the `status` threaded to the request, or null with the reason. */
export function judgeStatus (did, expected, status, why) {
  if (!status) return { outcome: "no-answer", why: why ?? "no status" };
  if (status.recipient_did !== did) return { outcome: "foreign", why: "a status of another recipient" };
  const count = countOf(status);
  if (count === null) return { outcome: "no-answer", why: "a status without a valid message count" };
  if (count !== expected) return { outcome: "mismatch", why: `the status names ${count}, ${expected} stored` };
  return { outcome: count ? "mail" : "empty" };
}

/** The one reader of an HTTP answer of the mediator (`res`: { status, text } as read, or { error }), for every
 *  request of the probe: sign-in, `/inbound`, `/fetch`. The contract, as mediator 0.66.0 has it (tag v0.66.0,
 *  `SuccessResponse` / `ErrorResponse` in affinidi-messaging-mediator-common/src/errors.rs, and as recorded from the
 *  test mediator, test/pickup-cost.test.mjs): the body names the HTTP status again in `httpCode`; a success is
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

/** What the mediator's answer to one deposit (`/inbound`), as `readAnswer` read it, shows. Three ways out: "stored" (a success whose `Stored`
 *  names exactly this recipient with the id the probe computed, and no error), "refused" (a DIDComm problem report
 *  with an `e.p.` code, on a 4xx or, for a queue gate, on the 503 the mediator uses there), "undetermined" (every
 *  other answer, with the reason). A deposit whose answer was lost or contradicts itself may well be stored; it is
 *  never counted as refused. */
export function readDeposit (a, did, expected) {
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

/** p-th percentile (nearest rank) of a list of numbers; null for an empty list. */
export function percentile (xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** The highest value of `f` over `xs`, one at a time: a long run has more entries than a call takes arguments. */
const highest = (xs, f) => xs.reduce((top, x) => Math.max(top, f(x)), -Infinity);

/** The entries of one pass (or of the first sign-ins), summed up: outcomes, times, mean bytes per account. */
export function summarize (rows) {
  const mean = (of, k) => (of.length ? Math.round(of.reduce((a, r) => a + r[k], 0) / of.length) : null);
  const ms = rows.map((r) => r.ms);
  const costs = (of) => ({ out: mean(of, "out"), in: mean(of, "in"), medianMs: percentile(of.map((r) => r.ms), 50) });
  return {
    accounts: rows.length,
    ...Object.fromEntries(OUTCOMES.map((o) => [o, rows.filter((r) => r.outcome === o).length])),
    passMs: rows.length ? Math.round(highest(rows, (r) => r.startedAt + r.ms) + highest(rows, (r) => -r.startedAt)) : null,
    p95Ms: percentile(ms, 95), all: costs(rows),
    ofMail: costs(rows.filter((r) => r.outcome === "mail")), ofEmpty: costs(rows.filter((r) => r.outcome === "empty")),
  };
}

/** A new order of the accounts for every pass, so no account is always last (Fisher–Yates over `rand`). */
export function shuffled (n, rand) {
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** What was done, in order. The functions on the wire (pickup-cost-io.mjs) write an entry once something ended:
 *    signin   acct                     an account's first sign-in gave a token
 *    deposit  acct state [id why]      what the answer to a deposit showed (readDeposit)
 *    look     acct method outcome …    what a look showed, and its cost
 *    inbox    acct step state ids      an account's mail fetched again (readFetch), "before" or "after" the looks */
export function openLog () {
  const entries = [];
  return { entries, add (kind, fields) { const e = { ...fields, n: entries.length + 1, kind }; entries.push(e); return e; } };
}

/** Whether every test message shown stored is still in its own account: at `step` "before" the looks, or "after"
 *  them. Read from the entries alone. "fail" where an inbox shows the opposite; "not run" where an entry is missing
 *  (no deposit, no look of a method with an answer, an inbox not fetched after the last of them); "open" where a
 *  deposit or an inbox is undetermined; "pass" otherwise. */
export function conclude (entries, step, methods) {
  const of = (kind) => entries.filter((e) => e.kind === kind);
  const deposits = of("deposit"), looks = of("look"), stored = deposits.filter((d) => d.state === "stored");
  const against = [], absent = [], open = [];
  if (!stored.length) absent.push("no deposit shown stored");
  const unsure = deposits.length - stored.length;
  if (unsure) open.push(`${unsure} deposit(s) not shown stored`);
  const own = Map.groupBy(stored, (d) => d.acct);
  if (step === "after") for (const m of methods) {
    const answered = new Set(looks.filter((l) => l.method === m && l.outcome !== "no-answer").map((l) => l.acct));
    for (const acct of own.keys()) if (!answered.has(acct)) absent.push(`no answered ${m} look at ${acct}`);
  }
  const last = Math.max(highest(deposits, (e) => e.n), step === "after" ? highest(looks, (e) => e.n) : 0);
  const boxes = new Map(of("inbox").filter((e) => e.step === step && e.n > last).map((e) => [e.acct, e]));   // the last one of each account
  let there = 0;
  for (const acct of new Set([...of("signin"), ...stored].map((e) => e.acct))) {
    const box = boxes.get(acct);
    if (!box) { absent.push(`the mail of ${acct} was not fetched`); continue; }
    if (box.state === "foreign") { against.push(`${acct}: ${box.why}`); continue; }
    if (box.state !== "read") { open.push(`the mail of ${acct} could not be read (${box.why})`); continue; }
    const mine = own.get(acct) ?? [], found = mine.filter((d) => box.ids.includes(d.id)).length;
    there += found;
    if (found < mine.length) against.push(`${mine.length - found} stored message(s) not with ${acct}`);
  }
  const verdict = against.length ? "fail" : absent.length ? "not run" : open.length ? "open" : "pass";
  return { step, verdict, stored: stored.length, there, looks: step === "after" ? looks.length : 0, why: [...against, ...absent, ...open] };
}

/** The end of a run from its conclusions: { exit, text }. It says what they show and nothing beyond. */
export function finish (conclusions) {
  const bad = (v) => conclusions.filter((c) => c.verdict === v);
  const why = (cs) => cs.map((c) => `${c.name}: ${c.why.slice(0, 3).join("; ")}`).join(" | ");
  if (bad("fail").length) return { exit: 1, text: `PICKUP-COST FAIL — ${why(bad("fail"))}` };
  const undone = conclusions.filter((c) => c.verdict !== "pass");
  if (undone.length || !conclusions.length) return { exit: 3, text: `PICKUP-COST OPEN — ${why(undone) || "nothing was checked"}` };
  return { exit: 0, text: `PICKUP-COST PASS — every test message was found in its own account: ${conclusions.map((c) => `${c.name} ${c.there} of ${c.stored}${c.looks ? `, ${c.looks} looks made` : ""}`).join("; ")}` };
}
