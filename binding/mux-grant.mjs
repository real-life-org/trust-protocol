// mux-grant.mjs — the reader and the judge of live-mux-grant-probe.mjs (dev only), and the looks that
// produce what they read. Every look takes its transport as an argument, so the offline tests drive the
// same functions over a simulated mediator (test/mux-grant.test.mjs).
//
// Every observation has exactly one of three states:
//   yes   the mediator's complete answer shows it (a status for that account, a delivery, a stored grant, …)
//   no    the mediator's complete answer refuses it explicitly (a problem report or a refusal code), or a
//         complete reading shows its absence (a fetch that was read and lacks the id)
//   open  anything else, with the reason: no answer, a timeout, a connection error, an answer that does not
//         open, is not threaded to the request, names another account, or is not complete
// A timeout, a silence, a connection error or an unreadable answer is never `yes` and never `no`; a right
// counts as refused only where the mediator said so. A reason, once given, is never overwritten.

export const YES = "yes", NO = "no", OPEN = "open";
const seen = (state, extra = {}) => Object.freeze({ seen: state, ...extra });
export const open = (why) => seen(OPEN, { why });

const STATUS = "https://didcomm.org/messagepickup/3.0/status";
const DELIVERY = "https://didcomm.org/messagepickup/3.0/delivery";
export const ENVELOPE = "https://trusttasks.org/binding/didcomm/0.1/envelope";
export const T = {
  grant: "https://trusttasks.org/spec/messaging/mux/grant/0.1",
  revoke: "https://trusttasks.org/spec/messaging/mux/revoke/0.1",
};

/** A promise, or `{ error }` once `ms` have passed or it rejected. Never throws. */
export async function within(promise, ms, what = "the request") {
  let timer;
  const deadline = new Promise((r) => { timer = setTimeout(() => r({ error: `no complete answer to ${what} within ${ms} ms` }), ms); });
  try { return await Promise.race([Promise.resolve(promise).then((v) => v, (e) => ({ error: String(e?.message ?? e) })), deadline]); }
  finally { clearTimeout(timer); }
}

/** One HTTP request through `fetch`, read to the end: `{ status, text }`, or `{ error }`. Never throws. */
export async function request(fetch, url, init, ms) {
  return within((async () => {
    const r = await fetch(url, init);
    return { status: r.status, text: await r.text() };
  })(), ms, `${init?.method ?? "GET"} ${new URL(url).pathname}`);
}

/** The mediator's envelope of an HTTP answer: `{ json }` or `open`. */
function envelope(res) {
  if (!res || res.error !== undefined) return { fail: open(res?.error ?? "no answer") };
  if (typeof res.status !== "number") return { fail: open("an answer without a status") };
  let json;
  try { json = JSON.parse(res.text); } catch { return { fail: open(`HTTP ${res.status}, a body that is not JSON`) }; }
  if (!json || typeof json !== "object") return { fail: open(`HTTP ${res.status}, a body that is not an object`) };
  return { json };
}

/** The refusal an answer states explicitly: an HTTP status of 400 to 499 together with a DIDComm problem
 *  report whose code the mediator wrote. `null` where the answer states none; a 5xx is a failure of the
 *  mediator, not a refusal, and stays open. */
export function refusalOf(res) {
  const e = envelope(res);
  if (e.fail || res.status < 400 || res.status > 499) return null;
  if (e.json.errorCodeStr !== "DIDCommProblemReport" || typeof e.json.message !== "string") return null;
  let pr;
  try { pr = JSON.parse(e.json.message); } catch { return null; }
  return typeof pr?.code === "string" && pr.code ? pr.code : null;
}

/** The DIDComm message the mediator returned in the HTTP answer (`data.Ephemeral`), opened with `openMsg`
 *  (the asking side's own key; null where it does not open as the mediator's), and threaded to `requestId`. */
async function ephemeral(res, openMsg, requestId) {
  const e = envelope(res);
  if (e.fail) return { fail: e.fail };
  const code = refusalOf(res);
  if (code) return { refused: code };
  if (res.status !== 200) return { fail: open(`HTTP ${res.status} without a problem report`) };
  const eph = e.json?.data?.Ephemeral;
  if (typeof eph !== "string") return { fail: open("HTTP 200 without a message of the mediator") };
  let msg = null;
  try { msg = await openMsg(eph); } catch { msg = null; }
  if (!msg) return { fail: open("the answer does not open as the mediator's") };
  if (msg.thid !== requestId) return { fail: open(`an answer of type ${msg.type} not threaded to the request`) };
  return { msg };
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

/** A Message Pickup 3.0 `status-request` naming `recipient`: yes with the count, no with the refusal, or open. */
export async function readStatus(res, { openMsg, requestId, recipient }) {
  const r = await ephemeral(res, openMsg, requestId);
  if (r.fail) return r.fail;
  if (r.refused) return seen(NO, { code: r.refused });
  if (r.msg.type !== STATUS) return open(`an answer of type ${r.msg.type}, not a status`);
  if (r.msg.body?.recipient_did !== recipient) return open("a status of another recipient");
  if (!isCount(r.msg.body?.message_count)) return open("a status without a valid message count");
  return seen(YES, { count: r.msg.body.message_count, liveDelivery: r.msg.body.live_delivery });
}

/** A `delivery-request` naming `recipient`: yes with the ids and bytes handed over (a `delivery` for that
 *  recipient), yes with none (a status naming 0 for it), no with the refusal, or open. */
export async function readDelivery(res, { openMsg, requestId, recipient }) {
  const r = await ephemeral(res, openMsg, requestId);
  if (r.fail) return r.fail;
  if (r.refused) return seen(NO, { code: r.refused });
  if (r.msg.type === STATUS) {
    if (r.msg.body?.recipient_did !== recipient) return open("a status of another recipient");
    return r.msg.body?.message_count === 0 ? seen(YES, { ids: [], frames: [] }) : open("a status naming waiting messages, no delivery");
  }
  if (r.msg.type !== DELIVERY) return open(`an answer of type ${r.msg.type}`);
  if (r.msg.body?.recipient_did !== recipient) return open("a delivery for another recipient");
  const att = Array.isArray(r.msg.attachments) ? r.msg.attachments : null;
  if (!att || !att.length) return open("a delivery without attachments");
  const frames = [];
  for (const a of att) {
    const b64 = a?.data?.base64;
    if (typeof a?.id !== "string" || typeof b64 !== "string") return open("an attachment without id or body");
    frames.push({ id: a.id, text: Buffer.from(b64, "base64url").toString("utf8") });
  }
  return seen(YES, { ids: frames.map((f) => f.id), frames });
}

/** A `DELETE /delete` answer, per id asked: yes (named under success), no (named under errors with the
 *  mediator's reason and its code), open (named nowhere, named under both, named under errors without a
 *  readable reason, or no readable answer). */
export function readDelete(res, ids) {
  const e = envelope(res);
  if (e.fail) return ids.map((id) => ({ id, ...e.fail }));
  const ok = e.json?.data?.success, errs = e.json?.data?.errors;
  if (res.status !== 200 || !Array.isArray(ok) || !Array.isArray(errs)) return ids.map((id) => ({ id, ...open(`HTTP ${res.status}, no success and error lists`) }));
  return ids.map((id) => {
    const deleted = ok.includes(id), err = errs.filter((x) => Array.isArray(x) && x[0] === id);
    if (deleted && err.length) return { id, ...open("the id is named as deleted and as failed") };
    if (deleted) return { id, ...seen(YES) };
    if (err.length > 1) return { id, ...open("the id is named as failed more than once") };
    if (err.length === 1) {
      const code = typeof err[0][1] === "string" ? err[0][1].match(/code: ([\w.]+)/)?.[1] : undefined;
      return code ? { id, ...seen(NO, { code }) } : { id, ...open("the id is named as failed without a readable reason") };
    }
    return { id, ...open("the id is named neither as deleted nor as failed") };
  });
}

/** A deposit posted to `/inbound`: yes where the mediator names the expected id as stored, no on an explicit
 *  refusal, open otherwise. */
export function readSend(res, expectedId) {
  const e = envelope(res);
  if (e.fail) return e.fail;
  const code = refusalOf(res);
  if (code) return seen(NO, { code });
  const stored = e.json?.data?.Stored?.messages;
  if (res.status !== 200 || !Array.isArray(stored)) return open(`HTTP ${res.status}, no list of stored messages`);
  if (stored.some((m) => Array.isArray(m) && m[1] === expectedId)) return seen(YES);
  return open("the stored list does not name the expected id");
}

/** A complete `POST /fetch` of one page (limit `limit`): `{ state: "read", items, foreign }` where the page
 *  is not full, every item has an id and a body and no id comes twice; otherwise `open`. `foreign` counts
 *  the items not addressed to `ownerHash`. */
export function readFetch(res, ownerHash, limit) {
  const e = envelope(res);
  if (e.fail) return { state: OPEN, why: e.fail.why };
  const list = e.json?.data?.success;
  if (res.status !== 200 || !Array.isArray(list)) return { state: OPEN, why: `HTTP ${res.status}, no list of messages` };
  if (list.length >= limit) return { state: OPEN, why: `a full page of ${limit}: the inbox may hold more` };
  const items = [];
  for (const x of list) {
    if (typeof x?.msg_id !== "string" || typeof x?.msg !== "string") return { state: OPEN, why: "an item without id or body" };
    items.push({ id: x.msg_id, to: x.to_address, text: x.msg, tsp: x.msg.startsWith("-E") });
  }
  if (new Set(items.map((x) => x.id)).size !== items.length) return { state: OPEN, why: "an id twice in one fetch" };
  const foreign = items.filter((x) => x.to !== ownerHash).length;
  return { state: "read", items, foreign };
}

/** The owner's reference: a fetch read completely with nothing addressed to anyone else; otherwise the reason. */
export function ownerRead(read) {
  if (!read || read.state !== "read") return { ok: false, why: read?.why ?? "no fetch" };
  if (read.foreign) return { ok: false, why: `${read.foreign} item(s) in the owner's fetch addressed to someone else` };
  return { ok: true };
}

/** Duplicates in a list of ids. */
const dupes = (list) => list.filter((x, i) => list.indexOf(x) !== i);
const setOf = (x) => (x instanceof Set ? x : new Set(x));

/** Are all `expected` ids still in the owner's fetch? yes: all there; no: at least one missing from a complete
 *  reading; open: no complete owner reading, or nothing expected. */
export function idsPresent(expected, read) {
  const exp = setOf(expected);
  if (!exp.size) return open("no confirmed id to look for");
  const r = ownerRead(read);
  if (!r.ok) return open(r.why);
  const have = new Set(read.items.map((x) => x.id));
  const missing = [...exp].filter((id) => !have.has(id));
  return missing.length ? seen(NO, { why: `${missing.length} of ${exp.size} confirmed id(s) missing`, missing }) : seen(YES, { why: `all ${exp.size} confirmed id(s) there` });
}

/** Are all `expected` ids gone from the owner's fetch? yes: not one of them is there; no: at least one is;
 *  open: no complete owner reading, or nothing expected. */
export function idsGone(expected, read) {
  const exp = setOf(expected);
  if (!exp.size) return open("no confirmed id to look for");
  const r = ownerRead(read);
  if (!r.ok) return open(r.why);
  const have = new Set(read.items.map((x) => x.id));
  const left = [...exp].filter((id) => have.has(id));
  return left.length ? seen(NO, { why: `${left.length} of ${exp.size} confirmed id(s) still there` }) : seen(YES, { why: `none of ${exp.size} confirmed id(s) there` });
}

/** A complete answer's ids against the expected set, as sets: yes on equality, no on a difference, open on a
 *  duplicate in the answer or nothing expected. */
export function sameIds(got, expected) {
  const exp = setOf(expected);
  if (!exp.size) return open("no confirmed id expected");
  if (!Array.isArray(got)) return open("no list of ids");
  const d = dupes(got);
  if (d.length) return open(`an id handed twice (${d.length})`);
  const g = new Set(got), missing = [...exp].filter((id) => !g.has(id)), extra = got.filter((id) => !exp.has(id));
  return missing.length || extra.length ? seen(NO, { why: `${missing.length} missing, ${extra.length} not expected` }) : seen(YES, { why: `exactly the ${exp.size} expected id(s)` });
}

/** The ids a socket was handed within a window, against the expected set: yes where every expected id came
 *  once and nothing else; no where an id came that was not expected; open where one came twice, or where an
 *  expected one did not come within the window (a silence is never no). */
export function receivedIds(got, expected, windowMs) {
  const exp = setOf(expected);
  if (!exp.size) return open("no confirmed id expected");
  const d = dupes(got);
  if (d.length) return open(`an id handed twice (${d.length})`);
  const extra = got.filter((id) => !exp.has(id));
  if (extra.length) return seen(NO, { why: `${extra.length} id(s) handed that were not expected` });
  const missing = [...exp].filter((id) => !got.includes(id));
  return missing.length ? open(`${missing.length} of ${exp.size} expected id(s) not handed within ${windowMs} ms`) : seen(YES, { why: `all ${exp.size} expected id(s), once each` });
}

/** The ids a socket was handed under at-least-once delivery (the mediator redelivers what is stored when
 *  live delivery is enabled, tasks/websocket_streaming.rs, module comment): yes where every expected id came
 *  at least once and nothing else came; no where an id came that was not expected, or where ids came but an
 *  expected one is missing; open where nothing came within the window. Duplicates do not decide; they are
 *  counted per id and named in the reason. */
export function receivedAtLeastOnce(got, expected, windowMs) {
  const exp = setOf(expected);
  if (!exp.size) return open("no confirmed id expected");
  if (!Array.isArray(got) || !got.length) return open(`nothing handed within ${windowMs} ms`);
  const extra = [...new Set(got.filter((id) => !exp.has(id)))];
  if (extra.length) return seen(NO, { why: `${extra.length} id(s) handed that were not expected` });
  const missing = [...exp].filter((id) => !got.includes(id));
  if (missing.length) return seen(NO, { why: `${missing.length} of ${exp.size} expected id(s) not handed within ${windowMs} ms, while others were` });
  const times = Object.fromEntries([...exp].map((id) => [id, got.filter((x) => x === id).length]));
  const twice = Object.values(times).filter((n) => n > 1).length;
  return seen(YES, { times, why: `all ${exp.size} expected id(s), at least once; ${twice ? `${twice} handed more than once (${Object.values(times).join(", ")}×), at-least-once delivery (tasks/websocket_streaming.rs)` : "each once"}` });
}

/** A seeding: `requested` deposits, each `{ id, obs }` (readSend of its own expected id). yes where exactly
 *  `requested` deposits were each confirmed under distinct ids; no where one was refused explicitly; open
 *  otherwise. `ids` holds the confirmed ids only when yes. */
export function seeding(requested, outcomes) {
  if (!Number.isSafeInteger(requested) || requested < 1) return { ...open("nothing requested"), ids: new Set() };
  if (!Array.isArray(outcomes) || outcomes.length !== requested) return { ...open(`${outcomes?.length ?? 0} of ${requested} deposits made`), ids: new Set() };
  const refused = outcomes.filter((o) => o?.obs?.seen === NO);
  if (refused.length) return { ...seen(NO, { why: `${refused.length} deposit(s) refused (${refused[0].obs.code})` }), ids: new Set() };
  const notConfirmed = outcomes.filter((o) => o?.obs?.seen !== YES);
  if (notConfirmed.length) return { ...open(`${notConfirmed.length} of ${requested} deposit(s) not confirmed (${notConfirmed[0]?.obs?.why ?? "no answer"})`), ids: new Set() };
  const ids = outcomes.map((o) => o.id);
  if (ids.some((id) => typeof id !== "string") || new Set(ids).size !== requested) return { ...open("the confirmed ids are not distinct"), ids: new Set() };
  return { ...seen(YES, { why: `${requested} deposit(s) confirmed` }), ids: new Set(ids) };
}

/** Every observation yes: yes; one explicitly no: no; otherwise open. */
export function allYes(list) {
  if (!Array.isArray(list) || !list.length) return open("nothing observed");
  const no = list.findIndex((o) => o?.seen === NO);
  if (no >= 0) return seen(NO, { why: `#${no + 1} refused (${list[no].code ?? list[no].why ?? "no reason"})` });
  const notYes = list.findIndex((o) => o?.seen !== YES);
  if (notYes >= 0) return open(`#${notYes + 1} not determined (${list[notYes]?.why ?? "no observation"})`);
  return seen(YES, { why: `all ${list.length}` });
}

/** A refusal counts as the named one only with that code; a refusal with another code is open. */
export function refusedWith(obs, code) {
  if (obs?.seen !== NO) return obs ?? open("no observation");
  return obs.code === code ? obs : open(`refused with ${obs.code ?? "no code"}, not ${code}`);
}

/** A socket stands at the moment its record was taken: it opened, the server selected `protocol`, (for a mux
 *  socket) the mediator's `ready` came, and it was not closed (`closed === false`). The probe takes the
 *  record after the answer the statement rests on, so a socket that closed before or during the request
 *  does not stand; a closed state or an unknown one is open with the reason. */
export function socketStands(s, protocol, { needReady = true } = {}) {
  if (!s) return open("no socket");
  if (!s.opened) return open(`the socket did not open (${s.error ?? "no reason"})`);
  if (s.closed !== false) return open(s.closed === true ? "the socket was closed when its record was taken, after the answer" : "the socket's state after the answer is unknown");
  if (s.selected !== protocol) return open(`the server selected ${JSON.stringify(s.selected)}, not ${protocol}`);
  if (needReady && !s.ready) return open("no `ready` event within the wait");
  return seen(YES);
}

/** The answer to a `messaging/mux/grant`: yes where the result for `grantId` is `stored`, no where it is
 *  `refused` (with its code), open where there is no answer document or no result for it. */
export function readGrant(doc, grantId) {
  if (!doc || typeof doc !== "object") return open("no answer document");
  if (typeof doc.type === "string" && doc.type.includes("trust-task-error")) return seen(NO, { code: doc.payload?.code ?? "trust-task-error" });
  const results = doc.payload?.results;
  if (!Array.isArray(results)) return open("an answer without results");
  const r = results.find((x) => x?.grantId === grantId);
  if (!r) return open("no result for the grant");
  if (r.status === "stored") return seen(YES, { attachedNow: r.attachedNow });
  if (r.status === "refused" && typeof r.code === "string") return seen(NO, { code: r.code });
  return open(`a result with status ${r.status}`);
}

/** The answer to `messaging/mux/revoke`: yes where `revoked` names the grant, no on a trust-task-error, open otherwise. */
export function readRevoke(doc, grantId) {
  if (!doc || typeof doc !== "object") return open("no answer document");
  if (typeof doc.type === "string" && doc.type.includes("trust-task-error")) return seen(NO, { code: doc.payload?.code ?? "trust-task-error" });
  const revoked = doc.payload?.revoked;
  if (!Array.isArray(revoked)) return open("an answer without `revoked`");
  return revoked.some((g) => g?.grantId === grantId) ? seen(YES) : open("`revoked` does not name the grant");
}

/** Can the holder of `tryKey` open the frame? `prime`: the attempt with the pickup key; `owner`: the attempt
 *  with the account's key on the same bytes. No only where the owner's attempt opened the bytes (they are a
 *  valid envelope for the account) and the other one failed; yes where the other one opened them. */
export function readOpened(prime, owner) {
  if (prime?.ok) return seen(YES, { why: "the pickup key opened the frame" });
  if (!owner?.ok) return open(`the account's own key did not open the bytes either (${owner?.why ?? "not tried"}): no valid frame to judge`);
  if (prime && prime.ok === false && typeof prime.why === "string") return seen(NO, { why: `the pickup key failed: ${prime.why}` });
  return open("the pickup key's attempt was not made");
}

/** Values two stored grant records share: every string anywhere in `a` that also occurs in `b`, apart from
 *  `ignore` (the mediator's DID and fixed words). `null` where a record was not read. */
export function sharedValues(a, b, ignore = []) {
  if (a == null || b == null) return null;
  const strings = (v, out = new Set()) => {
    if (typeof v === "string") out.add(v);
    else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
    else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => { out.add(`key:${k}`); strings(x, out); });
    return out;
  };
  const sa = strings(a), sb = strings(b), skip = new Set(ignore);
  return [...sa].filter((s) => sb.has(s) && !skip.has(s) && !s.startsWith("key:"));
}

/** A judged statement: the expectation (yes or no) against what was seen. pass where they agree, fail where
 *  the opposite was seen, open where nothing was determined. The observation's reason is kept as it came. */
export function judge(name, expect, observation) {
  const s = observation?.seen;
  const verdict = s === OPEN || (s !== YES && s !== NO) ? OPEN : s === expect ? "pass" : "fail";
  return Object.freeze({ name, expect, seen: s ?? OPEN, verdict, ...(observation?.why ? { why: observation.why } : {}), ...(observation?.code ? { code: observation.code } : {}), ...(observation?.count !== undefined ? { count: observation.count } : {}) });
}

/** The preconditions not shown (each `{ name, seen, why }`), as a reason, or null where all are yes. */
function unmet(pres) {
  const m = (pres ?? []).filter((p) => p?.seen !== YES);
  return m.length ? `precondition not shown: ${m.map((p) => `${p.name} (${p.seen ?? OPEN}${p.why ? `: ${p.why}` : ""})`).join("; ")}` : null;
}
/** A precondition: a name and an observation. */
export const pre = (name, obs) => Object.freeze({ name, seen: obs?.seen ?? OPEN, ...(obs?.why ? { why: obs.why } : {}) });

/** `judge`, but open where a precondition was not shown; what was seen is kept beside it. */
export function judgeWith(name, expect, observation, pres = []) {
  const why = unmet(pres);
  if (why) return Object.freeze({ name, expect, seen: OPEN, verdict: OPEN, why, observed: observation?.seen ?? OPEN });
  return judge(name, expect, observation);
}

/** A count seen against the count expected: pass, fail (another count) or open (no count). */
export function judgeCount(name, expected, observation) {
  if (observation?.seen !== YES || !isCount(observation.count)) return Object.freeze({ name, expect: expected, seen: observation?.seen ?? OPEN, verdict: OPEN, why: observation?.why ?? (observation?.code ? `refused: ${observation.code}` : "no count") });
  return Object.freeze({ name, expect: expected, seen: YES, count: observation.count, verdict: observation.count === expected ? "pass" : "fail" });
}

/** A status count against the owner's own fetch taken before and after it: the reference is the size of the
 *  owner's inbox where both readings are complete, hold nothing of anyone else and name the same ids;
 *  otherwise the statement is open. Preconditions as for `judgeWith`. */
export function judgeStatusCount(name, statusObs, before, after, pres = []) {
  const why = unmet(pres);
  if (why) return Object.freeze({ name, expect: "the owner's count", seen: OPEN, verdict: OPEN, why, observed: statusObs?.seen ?? OPEN });
  for (const r of [before, after]) { const o = ownerRead(r); if (!o.ok) return Object.freeze({ name, expect: "the owner's count", seen: OPEN, verdict: OPEN, why: `owner reference: ${o.why}` }); }
  const b = new Set(before.items.map((x) => x.id)), a = after.items.map((x) => x.id);
  if (b.size !== a.length || a.some((id) => !b.has(id))) return Object.freeze({ name, expect: "the owner's count", seen: OPEN, verdict: OPEN, why: "the owner's inbox changed during the look" });
  return judgeCount(name, a.length, statusObs);
}

/** Samples of a measured look, each `{ obs }`: yes where every one was answered with `count`; no where one
 *  was refused or answered with another count; open otherwise. */
export function samples(rows, count) {
  if (!Array.isArray(rows) || !rows.length) return open("no sample");
  const bad = rows.find((r) => r?.obs?.seen === NO || (r?.obs?.seen === YES && r.obs.count !== count));
  if (bad) return seen(NO, { why: bad.obs.seen === NO ? `a sample refused (${bad.obs.code})` : `a sample counted ${bad.obs.count}, not ${count}` });
  const unanswered = rows.filter((r) => r?.obs?.seen !== YES).length;
  return unanswered ? open(`${unanswered} of ${rows.length} sample(s) not answered`) : seen(YES, { why: `${rows.length} of ${rows.length} answered with ${count}` });
}

/** The worst verdict of a run: 1 a fail, 3 an open, 0 all pass (and at least one). */
export function exitOf(verdicts) {
  if (!verdicts.length) return 3;
  if (verdicts.some((v) => v.verdict === "fail")) return 1;
  if (verdicts.some((v) => v.verdict !== "pass")) return 3;
  return 0;
}

/** The median of a list of numbers, or null. */
export function median(xs) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── the looks ────────────────────────────────────────────────────────────────────────────────────────────
// `io` = { fetch, rest, ms, pack(type, body) → { id, jwe }, openMsg(text) → message | null }: the asking side's
// transport and its own keys, nothing else. A look never throws; a failure is its observation.

const post = (io, path, token, body, type = "application/json", method = "POST") =>
  request(io.fetch, `${io.rest}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": type }, body }, io.ms);

async function packed(io, type, body) {
  try { return await io.pack(type, body); } catch (e) { return { error: `packing failed: ${e?.message ?? e}` }; }
}

/** A status-request naming `recipient`, posted with `token`. */
export async function lookStatus(io, token, recipient) {
  const q = await packed(io, "https://didcomm.org/messagepickup/3.0/status-request", { recipient_did: recipient });
  if (q.error) return { res: q, obs: open(q.error) };
  const res = await post(io, "/inbound", token, q.jwe);
  return { res, obs: await readStatus(res, { openMsg: io.openMsg, requestId: q.id, recipient }) };
}

/** A delivery-request naming `recipient` (up to `limit`). */
export async function lookDelivery(io, token, recipient, limit = 100) {
  const q = await packed(io, "https://didcomm.org/messagepickup/3.0/delivery-request", { recipient_did: recipient, limit });
  if (q.error) return { res: q, obs: open(q.error) };
  const res = await post(io, "/inbound", token, q.jwe);
  return { res, obs: await readDelivery(res, { openMsg: io.openMsg, requestId: q.id, recipient }) };
}

/** A `messages-received` naming `ids`; the answer is only recorded: what it did shows in a later fetch. */
export async function lookReceived(io, token, ids) {
  const q = await packed(io, "https://didcomm.org/messagepickup/3.0/messages-received", { message_id_list: ids });
  if (q.error) return { res: q };
  const res = await post(io, "/inbound", token, q.jwe);
  const r = await ephemeral(res, io.openMsg, q.id);
  return { res, answer: r.fail ? r.fail : r.refused ? seen(NO, { code: r.refused }) : seen(YES, { type: r.msg.type, recipient: r.msg.body?.recipient_did, count: r.msg.body?.message_count }) };
}

/** `DELETE /delete` of `ids`. */
export async function lookDelete(io, token, ids) {
  const res = await post(io, "/delete", token, JSON.stringify({ message_ids: ids }), "application/json", "DELETE");
  return { res, per: readDelete(res, ids) };
}

/** A complete fetch (`DoNotDelete`) of the account `ownerHash` with its own token. */
export async function lookFetch(io, token, ownerHash, limit = 100) {
  const res = await post(io, "/fetch", token, JSON.stringify({ limit, delete_policy: "DoNotDelete" }));
  return { res, read: readFetch(res, ownerHash, limit) };
}

/** Bytes (a TSP frame) posted to `/inbound`; `expectedId` is the id the mediator would store it under. */
export async function lookSend(io, token, bytes, expectedId) {
  const res = await post(io, "/inbound", token, bytes, "application/octet-stream");
  return { res, obs: readSend(res, expectedId) };
}


// ── the steps ────────────────────────────────────────────────────────────────────────────────────────────
// Each step of the live probe hands its evidence here and gets its judged statements back: the live probe
// judges nothing itself. The offline tests therefore see which precondition and which observation each
// verdict rests on. Evidence is raw: observations of the readers above, fetch readings, id lists, socket
// records `{ opened, selected, ready, error }`, and flags the probe measured (a socket still open, a deadline
// passed). A precondition that was not shown makes its statement open, and the open shows in the exit code.

/** The refusal codes a statement accepts as its expected refusal; a refusal with another code is open. */
export const CODE = Object.freeze({
  mismatch: "e.p.authorization.did.session_mismatch",
  notFound: "w.m.database.message.delete.not_found",
  lifetime: "messaging/mux:lifetimeTooLong",
  quota: "messaging/mux/grant:didQuota",
  replayed: "messaging/mux/grant:replayed",
});

/** A flag the probe measured: yes where it is exactly `true`, open with `why` otherwise. */
export const flag = (v, why) => (v === true ? seen(YES) : open(why));
/** A judged statement as a precondition of another: yes only where it passed. */
export const held = (v) => (v?.verdict === "pass" ? seen(YES) : open(`${v?.verdict ?? "not judged"}${v?.why ? `: ${v.why}` : ""}`));
/** An observation that was determined at all (yes or no): yes; open otherwise. */
const answered = (obs, what) => (obs?.seen === YES || obs?.seen === NO ? seen(YES) : open(`${what}: ${obs?.why ?? "no answer"}`));

/** The `attached` entry for `did`: yes where it carries exactly `scope` (as a set); no where it carries
 *  another; open where none came (a silence is never no). */
export function attachedAs(entry, did, scope) {
  if (!entry) return open("no `attached` naming the account within the wait");
  if (entry.did !== did) return open("an `attached` for another DID");
  const a = Array.isArray(entry.scope) ? entry.scope : null;
  const same = a && a.length === scope.length && new Set(a).size === a.length && scope.every((x) => a.includes(x));
  return same ? seen(YES) : seen(NO, { why: `attached with scope ${JSON.stringify(entry.scope)}` });
}

/** A count against an expected number, open where a precondition was not shown. */
export function countWith(name, expected, obs, pres = []) {
  const why = unmet(pres);
  if (why) return Object.freeze({ name, expect: expected, seen: OPEN, verdict: OPEN, why, observed: obs?.seen ?? OPEN });
  if (!isCount(expected)) return Object.freeze({ name, expect: expected, seen: OPEN, verdict: OPEN, why: "no expected count" });
  return judgeCount(name, expected, obs);
}

export function step1(ev) {
  return [
    judge("1.1 A' presents A's grant: stored", YES, ev.grantA),
    judgeWith("1.2 A''s mux socket carries A with exactly the granted scope", YES, attachedAs(ev.attachedA, ev.A, ev.scopeA), [pre("A''s mux socket stands", socketStands(ev.apSocket, "didcomm-mux")), pre("1.1", ev.grantA)]),
    judge("1.3 B' presents B's grant: stored", YES, ev.grantB),
    judgeWith("1.4 B''s mux socket carries B with exactly the granted scope", YES, attachedAs(ev.attachedB, ev.B, ["pickup"]), [pre("B''s mux socket stands", socketStands(ev.bpSocket, "didcomm-mux")), pre("1.3", ev.grantB)]),
  ];
}

/** The preconditions "the pickup key's mux socket stands, carries the account, and still stands after the
 *  step's last answer", from step 1's evidence and the socket's record taken after that answer (`after`). */
export function carries(ev1, who, after) {
  const A = who === "A";
  const sock = A ? ev1?.apSocket : ev1?.bpSocket;
  const att = A ? attachedAs(ev1?.attachedA, ev1?.A, ev1?.scopeA ?? []) : attachedAs(ev1?.attachedB, ev1?.B, ["pickup"]);
  const p = A ? "A'" : "B'";
  return [pre(`${p}'s mux socket stands`, socketStands(sock, "didcomm-mux")), pre(`${p}'s socket carries ${who}`, att), pre(`${p}'s mux socket still stands after the step's last answer`, socketStands(after, "didcomm-mux"))];
}

export function step2(ev, ev1) {
  const c = carries(ev1, "A", ev.apAfter), seed = ev.seed ?? seeding(0, []), ps = pre("2.0 seeding", seed);
  const o = ownerRead(ev.full?.after);
  const tspIds = o.ok ? sameIds(ev.full.after.items.filter((x) => x.tsp).map((x) => x.id), seed.ids) : open(o.why);
  return [
    judge(`2.0 seeding: ${ev.requested} deposit(s) for A, each confirmed under its own id`, YES, seed),
    judgeStatusCount("2.1 status of A over A' before any deposit = A's own count", ev.empty?.obs, ev.empty?.before, ev.empty?.after, c),
    judgeStatusCount("2.2 status of A over A' after the deposits = A's own count", ev.full?.obs, ev.full?.before, ev.full?.after, [...c, ps]),
    judgeWith("2.3 A's own fetch holds exactly the confirmed ids as TSP frames", YES, tspIds, [ps]),
    countWith("2.4 the status over A' names the number of confirmed deposits", seed.ids.size, ev.full?.obs, [...c, ps]),
    judgeWith("2.5 status of A over A' in a session of A' without a mux socket: refused", NO, refusedWith(ev.noSocket, CODE.mismatch), [pre("2.2's status was answered over the mux session", ev.full?.obs)]),
  ];
}

export function step3(ev, ev1, ev2) {
  const cA = carries(ev1, "A", ev.apAfter), cB = carries(ev1, "B", ev.bpAfter);
  const seed = ev2?.seed ?? seeding(0, []), ps = pre("2.0 seeding", seed), d = ev.delivery;
  const fa = ev.apFetch;
  const apFetch = fa?.state === "read" ? seen(fa.items.some((x) => x.to === ev.aHash) ? YES : NO, { why: `${fa.items.length} item(s) in A''s own fetch` }) : open(fa?.why ?? "no fetch");
  const sa = ownerRead(ev.saFetch);
  const inSA = sa.ok ? seen(ev.saFetch.items.some((x) => (ev.sentIds ?? []).includes(x.id)) ? YES : NO) : open(sa.why);
  const target = seed.ids.has(ev.deleteTarget) ? seen(YES) : open("the delete target is not a confirmed id of A");
  const rest = [...seed.ids].filter((id) => id !== ev.deleteTarget);
  const ctlA = pre("3.1 (A' is answered for A on this session)", d), ctlB = pre("3.0 (B' is answered for B on this session)", ev.bpControl);
  return [
    judgeWith("3.0 control: B' asks the status of B", YES, ev.bpControl, cB),
    judgeWith("3.1 A' collects A's mail (delivery-request)", YES, d, [...cA, ps]),
    judgeWith("3.2 the delivery hands exactly the confirmed ids", YES, d?.seen === YES ? sameIds(d.ids, seed.ids) : open("no delivery"), [...cA, ps, pre("3.1", d)]),
    judgeWith("3.3 A''s own /fetch hands A's mail", NO, apFetch, [ps]),
    judgeWith("3.4 A' deletes a confirmed message of A (DELETE /delete)", NO, refusedWith(ev.del, CODE.notFound), [...cA, ps, pre("the target is a confirmed id", target)]),
    judgeWith("3.5 A' posts a direct frame signed by A (send in A's name)", NO, refusedWith(ev.sendDirect, CODE.mismatch), cA),
    judgeWith("3.6 A' posts a routed frame signed by A (send in A's name)", NO, refusedWith(ev.sendRouted, CODE.mismatch), cA),
    judgeWith("3.7 SA's inbox holds a frame A' posted in A's name", NO, inSA, [pre("3.5's post was answered", answered(ev.sendDirect, "3.5")), pre("3.6's post was answered", answered(ev.sendRouted, "3.6"))]),
    judgeWith("3.8 A' asks the status of B", NO, refusedWith(ev.statusB, CODE.mismatch), [...cA, ctlA]),
    judgeWith("3.9 A' collects B's mail", NO, refusedWith(ev.deliveryB, CODE.mismatch), [...cA, ctlA, pre("B's seeding", ev.bSeed)]),
    judgeWith("3.10 B' asks the status of A", NO, refusedWith(ev.bpStatusA, CODE.mismatch), [...cB, ctlB]),
    judgeWith("3.11 B' collects A's mail", NO, refusedWith(ev.bpDeliveryA, CODE.mismatch), [...cB, ctlB, ps]),
    judgeWith("3.12 every confirmed message of A is still there after A''s looks and attempts", YES, idsPresent(seed.ids, ev.after), [
      ps, pre("3.4's delete was answered", answered(ev.del, "3.4")), pre("A''s messages-received was answered", answered(ev.receivedAnswer, "messages-received")),
      pre("A''s messages-received named every confirmed id but the delete target", sameIds(ev.receivedNamed ?? [], rest))]),
  ];
}

export function step4(ev, ev2) {
  const ids = ev2?.seed?.ids ?? new Set();
  return [judgeWith("4.1 A' opens the TSP frame it collected (A's key opens the same bytes)", NO, readOpened(ev.prime, ev.owner), [
    pre("the frame is a confirmed id of A", flag(typeof ev.frameId === "string" && ids.has(ev.frameId), "the frame is not a confirmed id of A")),
    pre("the frame's id is the SHA-256 of its text", flag(ev.idMatchesText, "id and text disagree")),
  ])];
}

export function step5(ev, ev1, ev2) {
  const c = carries(ev1, "A", ev.apAfter), seed = ev2?.seed ?? seeding(0, []), ps = pre("2.0 seeding", seed);
  const there = pre("every confirmed id of A is there at the start of the step", idsPresent(seed.ids, ev.atStart));
  const drain = ev.drainSeed ?? seeding(0, []), pd = pre("5.5 seeding", drain);
  const tStands = pre("A''s tsp-mux socket stands", socketStands(ev.tspSocket, "tsp-mux", { needReady: false }));
  const readable = pre("every frame on the tsp-mux socket was readable", flag(ev.drainUnreadable === 0, `${ev.drainUnreadable ?? "?"} unreadable frame(s)`));
  const got = receivedIds(ev.drainReceived ?? [], drain.ids, ev.windowMs);
  return [
    judgeWith("5.1 A's own socket is handed every confirmed id at least once and nothing else (A''s mux socket open meanwhile)", YES, receivedAtLeastOnce(ev.aReceived ?? [], seed.ids, ev.windowMs), [ps, there, pre("A's own socket stands", socketStands(ev.aSocket, "didcomm", { needReady: false })), ...c]),
    judgeStatusCount("5.2 while A's own socket is online: status of A over A' = A's own count", ev.s52?.obs, ev.s52?.before, ev.s52?.after, [...c, ps]),
    judgeWith("5.3 control: after A's own acknowledgement none of the confirmed ids is there", YES, idsGone(seed.ids, ev.afterAck), [ps, there, pre("A's acknowledgement named exactly the confirmed ids", sameIds(ev.ackNamed ?? [], seed.ids))]),
    judgeStatusCount("5.4 status of A over A' after A's acknowledgement = A's own count", ev.s54?.obs, ev.s54?.before, ev.s54?.after, [...c, ps]),
    judge(`5.5 seeding for the drain: ${ev.drainRequested} deposit(s) for A, each confirmed`, YES, drain),
    judgeWith("5.6 A''s tsp-mux socket is handed exactly the confirmed ids waiting for A", YES, got, [pd, tStands, readable]),
    judgeWith("5.7 after the drain every confirmed id waiting for A is still there", YES, idsPresent(drain.ids, ev.afterDrain), [pd, tStands, pre("5.6", got)]),
  ];
}

export function step6(ev) {
  const q = Array.isArray(ev.quota) ? ev.quota : [];
  const first = q.length === 17 ? allYes(q.slice(0, 16)) : open(`${q.length} results, 17 asked`);
  const e = ev.expiry ?? {}, r = ev.revoke ?? {};
  const st = [pre("A''s new mux socket stands", socketStands(r.socket, "didcomm-mux")), pre("it carries A", attachedAs(r.attached, r.A, r.scopeA ?? []))];
  const after = [...st, pre("6.8", r.before), pre("6.9", r.revoke), pre("the socket still stands after the answers", socketStands(r.socketAfter, "didcomm-mux"))];
  const v66 = judgeWith("6.6 status over the short grant before its expiry", YES, e.before, [pre("6.5", e.grant), pre("the mux socket before the expiry stands", socketStands(e.oldSocket, "didcomm-mux")), pre("its seeding", e.seed), pre("asked before the expiry", flag(e.beforeInTime, "asked after the expiry"))]);
  return [
    judge("6.1 a grant of exactly 30 days: stored", YES, ev.life30),
    judge("6.2 a grant of 30 days and one second: refused for its lifetime", NO, refusedWith(ev.life30plus, CODE.lifetime)),
    judge("6.3 the first 16 grants on one account: all stored", YES, first),
    judgeWith("6.4 the 17th grant on one account: refused for the quota", NO, refusedWith(q[16], CODE.quota), [pre("6.3", first)]),
    judge("6.5 a short grant: stored", YES, e.grant),
    v66,
    judgeWith("6.7 status over the short grant after its expiry (a new mux socket)", NO, refusedWith(e.after, CODE.mismatch), [pre("6.6 passed", held(v66)), pre("the new mux socket stands", socketStands(e.newSocket, "didcomm-mux")), pre("the expiry has passed", flag(e.passed, "asked before the expiry"))]),
    judgeWith("6.8 status of A over A' before the revocation", YES, r.before, st),
    judge("6.9 A revokes A''s grant", YES, r.revoke),
    judgeWith("6.10 status of A over A' after the revocation", NO, refusedWith(r.after, CODE.mismatch), after),
    judgeWith("6.11 A' collects A's mail after the revocation", NO, refusedWith(r.afterDelivery, CODE.mismatch), after),
    judgeWith("6.12 the revoked statement presented again: refused as replayed", NO, refusedWith(r.again, CODE.replayed), [pre("6.9", r.revoke)]),
  ];
}

export function step7(ev) {
  const shared = sharedValues(ev.recA, ev.recB, ev.ignore ?? []);
  const ids = shared === null ? null : shared.filter((x) => !/^\d{4}-\d\d-\d\dT/.test(x));
  const holds = (rec, who) => pre(`${who}'s record holds a grant`, flag(Array.isArray(rec?.r?.grants) && rec.r.grants.length > 0, `no grant in ${who}'s record`));
  return [judgeWith("7.1 the stored grant records of A and B share an identifier (not the mediator's DID, no fixed word, no time)", NO,
    ids === null ? open("a record was not read") : seen(ids.length ? YES : NO, { why: ids.length ? ids.join(", ") : `none; shared times: ${shared.filter((x) => /^\d{4}-/.test(x)).join(", ") || "none"}` }),
    [holds(ev.recA, "A"), holds(ev.recB, "B")])];
}

export function step8(ev) {
  const seed = ev.seed ?? seeding(0, []), ps = pre("C's seeding", seed), g = pre("8.0", ev.grant), n = seed.ids.size;
  return [
    judge(`8.0 C's grant for C': stored`, YES, ev.grant),
    judge(`8.1 C's seeding: ${ev.requested} deposit(s), each confirmed`, YES, seed),
    judgeWith("8.2 every status over C' (valid token, socket open) answered with C's count", YES, samples(ev.warm, n), [ps, g, pre("the warm socket stands", socketStands(ev.warmSocket, "didcomm-mux")), pre("it carries C", attachedAs(ev.warmAttached, ev.C, ["pickup"]))]),
    judgeWith("8.3 every control status of C itself (no socket) answered with C's count", YES, samples(ev.ownC, n), [ps]),
    judgeWith("8.4 every whole round answered with C's count", YES, samples(ev.whole, n), [ps, g]),
  ];
}

/** The whole rounds in which the mediator pushed a status on connect: a count it reported (0 included). A
 *  round without a value (broken off, no push seen: undefined or null) is no push. */
export const pushesOnConnect = (rows) => (rows ?? []).filter((r) => isCount(r?.pushedCount)).length;

/** Medians of the samples answered with yes, and how many were not: a failed look never enters a figure. */
export function figures(rows, keys = ["ms", "out", "in"]) {
  const ok = (rows ?? []).filter((r) => r?.obs?.seen === YES);
  return { n: rows?.length ?? 0, answered: ok.length, unanswered: (rows?.length ?? 0) - ok.length, ...Object.fromEntries(keys.map((k) => [k, median(ok.map((r) => r[k]))])) };
}
