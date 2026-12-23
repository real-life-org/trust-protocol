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

/** A `DELETE /delete` answer, per id asked: `deleted` (named under success), `refused` (named under errors,
 *  with the mediator's words), `open` (named nowhere, or no readable answer). */
export function readDelete(res, ids) {
  const e = envelope(res);
  if (e.fail) return ids.map((id) => ({ id, ...e.fail }));
  const ok = e.json?.data?.success, errs = e.json?.data?.errors;
  if (res.status !== 200 || !Array.isArray(ok) || !Array.isArray(errs)) return ids.map((id) => ({ id, ...open(`HTTP ${res.status}, no success and error lists`) }));
  return ids.map((id) => {
    if (ok.includes(id)) return { id, ...seen(YES) };
    const err = errs.find((x) => Array.isArray(x) && x[0] === id);
    if (err) return { id, ...seen(NO, { code: String(err[1]).match(/code: ([\w.]+)/)?.[1] ?? String(err[1]).slice(0, 80) }) };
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

/** A complete `POST /fetch` of one page (limit `limit`): `{ state: "read", items }` where every item is the
 *  account's (`to_address` its DID hash) and the page is not full, otherwise `open`. */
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
  const foreign = items.filter((x) => x.to !== ownerHash).length;
  return { state: "read", items, foreign };
}

/** Is every stored id still there? pass: the fetch was read and holds all; fail: it was read and lacks one;
 *  open: it could not be read. */
export function presence(stored, fetched) {
  if (!fetched || fetched.state !== "read") return { verdict: OPEN, why: fetched?.why ?? "no fetch" };
  const have = new Set(fetched.items.map((x) => x.id));
  const missing = [...stored].filter((id) => !have.has(id));
  if (missing.length) return { verdict: "fail", why: `${missing.length} of ${stored.size} stored message(s) gone`, missing };
  return { verdict: "pass", why: `all ${stored.size} stored message(s) there` };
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

/** A count seen against the count expected: pass, fail (another count) or open (no count). */
export function judgeCount(name, expected, observation) {
  if (observation?.seen !== YES || !isCount(observation.count)) return Object.freeze({ name, expect: expected, seen: observation?.seen ?? OPEN, verdict: OPEN, why: observation?.why ?? (observation?.code ? `refused: ${observation.code}` : "no count") });
  return Object.freeze({ name, expect: expected, seen: YES, count: observation.count, verdict: observation.count === expected ? "pass" : "fail" });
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
