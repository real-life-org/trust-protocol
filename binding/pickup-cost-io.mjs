// pickup-cost-io.mjs — what live-pickup-cost-probe.mjs does on the wire, with the wire handed in, so the tests run
// these very functions over a simulated mediator (test/pickup-cost-io.test.mjs). Every function here writes to the
// log what it sent, received or saw (the entries are listed in pickup-cost-log.mjs) and draws no verdict. Silence, a
// deadline, a failed connection or an unreadable answer is written as such and never turned into a yes or a no.
//
// `io` is what the probe hands in:
//   WebSocket                      the socket class (`ws`)
//   toMediator(id, med, type, body) → { id, packed }      a DIDComm message to the mediator
//   fromMediator(id, med, text)     → message | null       a DIDComm message of the mediator, or null
//   isTsp(text), sha(text)          the TSP frame test and SHA-256 (hex)
//   signIn(id, m) → { mediator, accessToken }             ATM over the look's own meter
//   meter(until?) → { fetch, add, bytes, close }          one look's own connections (httpMeter)
//   log                                                   where the entries go (openLog)
//   now(), checkMs, abortMs                               the clock, the deadline of a look, the abort's delay
//   ack                                                   the counter-run's switch: a look acknowledges what it found

import http from "node:http";
import { resolveMediator } from "@openvtc/vti-didcomm-js";
import { judgeFetch, judgeSocket, judgeStatus, readAnswer, readDeposit, readFetch, socketComplete, countOf } from "./pickup-cost.mjs";

export const LIVE = "https://didcomm.org/messagepickup/3.0/live-delivery-change";
export const STATUS_REQ = "https://didcomm.org/messagepickup/3.0/status-request";
export const STATUS = "https://didcomm.org/messagepickup/3.0/status";
export const RECEIVED = "https://didcomm.org/messagepickup/3.0/messages-received";

const restOf = (med) => med.restEndpoint.replace(/\/+$/, "");
const asText = async (r) => (typeof r.text === "function" ? r.text() : "");
const errText = (e) => String(e?.message ?? e).slice(0, 160);

/** The hosts the probe may reach: the loopback address alone (an allow list, rule 8). */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export function assertLocal (url) {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname) || !["http:", "ws:"].includes(u.protocol)) throw new Error(`${u.origin} is not the local test mediator; the probe runs on the loopback address only`);
}
/** The mediator a DID names, read before anything is asked over the network: only a did:peer:2, which carries its
 *  endpoints itself, and only with every endpoint on the loopback address. */
export async function localMediator (did, resolve = resolveMediator) {
  if (!/^did:peer:2\./.test(did)) throw new Error("the mediator's DID is no did:peer:2; it is not resolved");
  const med = await resolve(did, { netPolicy: { allowInsecure: true, allowPrivate: true } });
  for (const url of [med.restEndpoint, med.authEndpoint, med.wsEndpoint]) assertLocal(url);
  return med;
}

/** Runs `fn` once at least `ms` have passed by `io.now` (a timer may fire a little early); gives the way to call it off. */
function after (io, ms, fn) {
  const t = io.now(); let h;
  const tick = () => { const left = ms - (io.now() - t); if (left > 0) h = setTimeout(tick, Math.ceil(left)); else fn(); };
  h = setTimeout(tick, Math.max(0, ms));
  return () => clearTimeout(h);
}

/** `promise`, given up at `until` with an error that names `what`. What comes later is dropped. Without `until` the
 *  promise has to end by itself (its requests each have a deadline). */
async function within (io, until, what, promise) {
  if (until === undefined) return promise;
  let off;
  const late = new Error(`${what} had no end within the deadline of ${io.checkMs} ms`);
  try {
    const v = await Promise.race([promise, new Promise((_, reject) => { off = after(io, until - io.now(), () => reject(late)); })]);
    if (io.now() >= until) throw late;   // it came late, only the timer was later still
    return v;
  } finally { off?.(); }
}

/** Connections of its own and what they carried: an HTTP agent (never shared between accounts or looks) and the
 *  sockets it opened, a WebSocket's included. `until`: the deadline all its requests share, by `now`; without one
 *  each request has `checkMs`. */
export function httpMeter ({ checkMs, now }, until) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Set();
  let closed = false;
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    assertLocal(url);
    if (closed) throw new Error("the connections of this look are closed");
    const u = new URL(url), left = until === undefined ? checkMs : until - now();
    if (left <= 0) throw new Error(`the deadline of ${checkMs} ms had passed`);
    const req = http.request({ hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port, path: u.pathname + u.search, method: init.method ?? "GET", headers: init.headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { clearTimeout(timer); const text = Buffer.concat(chunks).toString("utf8"); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, type: "basic", body: null, text: async () => text, json: async () => JSON.parse(text) }); });
      res.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`no complete answer within the deadline of ${checkMs} ms`)), left);
    req.on("socket", (s) => sockets.add(s));
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    if (init.body !== undefined) req.write(typeof init.body === "string" ? init.body : Buffer.from(init.body));
    req.end();
  });
  return {
    fetch, add: (s) => s && sockets.add(s),
    bytes: () => { let out = 0, inn = 0; for (const s of sockets) { out += s.bytesWritten ?? 0; inn += s.bytesRead ?? 0; } return { out, in: inn }; },
    close: () => { closed = true; agent.destroy(); },
  };
}

/** Closes a socket: the closing handshake for `graceMs`, then the connection is cut. */
function closeSocket (io, ws, graceMs) {
  return new Promise((resolve) => {
    if (ws.readyState === 3) return resolve();
    if (graceMs <= 0) { ws.terminate(); return resolve(); }
    const off = after(io, graceMs, () => { ws.terminate(); resolve(); });
    ws.once("close", () => { off(); resolve(); });
    try { ws.close(); } catch { ws.terminate(); }   // `off` still ends the wait
  });
}

/** One HTTP request through the look's meter: what was read ({ status, text }) or why nothing was ({ error }). */
async function request (m, url, init) {
  try { const r = await m.fetch(url, init); return { status: r.status, text: await asText(r) }; } catch (e) { return { error: errText(e) }; }
}

/** The look's `fetch` for the sign-in: hands an answer on only where it is a success of the mediator whose status
 *  and body agree (readAnswer), so a token is never taken from an answer that says otherwise. */
export const checkedFetch = (m) => async (url, init) => {
  const r = await m.fetch(url, init);
  const a = readAnswer({ status: r.status, text: await asText(r) });
  if (a.kind !== "success") throw new Error(`sign-in answer: ${a.why}`);
  return r;
};

/** Deposit `k` for the account over `/inbound` under the sender's session `sess` ({ mediator, accessToken }): the
 *  frame's bytes and the id the probe computed for it. What the answer shows is `readDeposit`'s. */
export async function depositOne (io, m, sess, acct, k, frame) {
  io.log.add("sent", { acct: acct.key, what: "deposit", k });
  const res = await request(m, `${restOf(sess.mediator)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${sess.accessToken}`, "content-type": "application/octet-stream" }, body: frame.bytes });
  const d = readDeposit(res, acct.id.did, frame.expected);
  if (d.state === "stored") acct.stored.add(frame.expected);
  return io.log.add("deposit", { acct: acct.key, k, ...d, ...(d.state === "stored" ? { id: frame.expected } : {}), httpStatus: res.status ?? null });
}

/** An account's first sign-in, with its time and bytes in the log, or the reason it was not shown to succeed. Never a guess:
 *  a sign-in that threw, timed out or gave no token is `{ why }`, and the setup then has no verdict. */
export async function firstSignIn (io, id, acct) {
  const m = io.meter(); const t = io.now();
  try {
    const a = await io.signIn(id, m);
    if (typeof a?.accessToken !== "string" || !a.accessToken || !a.mediator) return { why: "a sign-in answer without a token" };
    const b = m.bytes();
    io.log.add("signin", { acct, ms: Math.round(io.now() - t), out: b.out, in: b.in });
    return { a };
  } catch (e) { return { why: errText(e) }; } finally { m.close(); }
}

/** The account's session for a look: a full sign-in, given up at the look's deadline `until`, or the token of its
 *  first sign-in. */
export async function session (io, acct, auth, m, until) {
  if (auth === "token") return { med: acct.med, token: acct.token };
  const a = await within(io, until, "the sign-in", io.signIn(acct.id, m));
  return { med: a.mediator, token: a.accessToken };
}

/** one `/fetch` (DoNotDelete) of up to `limit`, from `startId`: the items as the mediator named them */
export async function fetchPage (io, m, med, token, limit = 100, startId) {
  const r = await request(m, `${restOf(med)}/fetch`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ limit, delete_policy: "DoNotDelete", ...(startId ? { start_id: startId } : {}) }) });
  const a = readAnswer(r);
  if (a.kind !== "success") return { ok: false, why: a.why };
  const got = a.data.success;
  if (!Array.isArray(got)) return { ok: false, why: `a success without a list: ${r.text.slice(0, 80)}` };
  const errors = ["get_errors", "delete_errors"].filter((k) => a.data[k]?.length);
  if (errors.length) return { ok: false, why: `a list with ${errors.join(" and ")}: the page may not be whole` };
  return { ok: true, limit, items: got.map((x) => ({ id: x?.msg_id, to: x?.to_address, at: x?.receive_id, digestOk: typeof x?.msg === "string" && x.msg_id === io.sha(x.msg), bytes: String(x?.msg ?? "").length })) };
}
/** every page of an account's inbox, nothing released (pages of 100, `start_id` the last `receive_id`) */
export async function fetchAll (io, m, med, token) {
  const items = [];
  for (let start, i = 0; i < 20; i++) {
    const p = await fetchPage(io, m, med, token, 100, start);
    if (!p.ok) return p;
    items.push(...p.items);
    if (p.items.length < 100) return { ok: true, items };
    start = p.items.at(-1).at;
  }
  return { ok: false, why: "more than 20 pages" };
}

/** The counter-run's switch, in this one place: with `io.ack` a look acknowledges the messages it found. An entry is
 *  written for each only once the acknowledgement is out: written to the socket, or answered with a success, before
 *  the look's deadline `until`. It never throws: what the look saw before stays as it is, and the look's entry says
 *  apart whether the acknowledgement went out (`acked`: how many, or `ackWhy`: why not). */
async function acknowledge (io, acct, step, med, token, m, ids, until, ws) {
  if (!io.ack || !ids.length) return {};
  const some = ids.slice(0, 100);
  try {
    const { packed } = await within(io, until, "packing the acknowledgement", io.toMediator(acct.id, med, RECEIVED, { message_id_list: some }));
    if (ws) await within(io, until, "writing the acknowledgement", new Promise((resolve, reject) => ws.send(packed, (e) => (e ? reject(e) : resolve()))));
    else {
      const a = readAnswer(await within(io, until, "the acknowledgement", request(m, `${restOf(med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: packed })));
      if (a.kind !== "success") throw new Error(a.why);
    }
  } catch (e) { return { ackWhy: errText(e) }; }
  for (const id of some) io.log.add("ack", { acct: acct.key, step, id });
  if (ws) await new Promise((r) => setTimeout(r, Math.max(0, Math.min(150, until - io.now()))));   // the mediator reads it before the socket closes
  return { acked: some.length };
}

export const LOOKS = {
  async fetch (io, acct, auth, m, step, until) {
    const s = await session(io, acct, auth, m, until);
    const a = await fetchPage(io, m, s.med, s.token);
    const j = judgeFetch(io.sha(acct.id.did), acct.stored, a);
    const ack = await acknowledge(io, acct, step, s.med, s.token, m, j.ids, until);
    return { ...j, ...ack, carried: a.ok ? a.items.map((x) => [x.id, x.bytes]) : [] };
  },
  async status (io, acct, auth, m, step, until) {
    const s = await session(io, acct, auth, m, until);
    const q = await within(io, until, "packing the request", io.toMediator(acct.id, s.med, STATUS_REQ, {}));
    const r = await request(m, `${restOf(s.med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json" }, body: q.packed });
    const a = readAnswer(r);
    if (a.kind !== "success") return { ...judgeStatus(acct.id.did, acct.stored.size, null, a.why), carried: [] };
    const eph = a.data.Ephemeral;
    const msg = typeof eph === "string" ? await within(io, until, "reading the status", io.fromMediator(acct.id, s.med, eph)) : null;
    const st = msg?.type === STATUS && msg.thid === q.id ? msg.body : null;   // only the status threaded to this request
    return { ...judgeStatus(acct.id.did, acct.stored.size, st, msg ? `an answer of type ${msg.type}${msg.thid === q.id ? "" : " not threaded to the request"}` : "no readable status in the HTTP answer"), carried: [] };
  },
  /** Takes down what the socket showed and nothing else: whether it opened, how it failed, the threaded status, the
   *  frames, and whether the deadline ran out. The judge names every reason that applies. */
  async socket (io, acct, auth, m, step, until) {
    const s = await session(io, acct, auth, m, until);
    const obs = { opened: false, error: null, closedEarly: false, deadline: false, status: null, unthreaded: 0, frames: [] };
    const carried = [];
    let change, done = false;
    const ws = new io.WebSocket(s.med.wsEndpoint, [`bearer.${s.token}`, "didcomm"]);
    try {
      await new Promise((resolve) => {
        const end = () => { if (!done) { done = true; off(); resolve(); } };   // after it, nothing is taken down or written
        const off = after(io, until - io.now(), () => { obs.deadline = true; end(); });
        const failed = (why) => { if (!done) obs.error ??= why; end(); };
        const check = () => { if (socketComplete(obs.status, obs.frames)) end(); };
        ws.on("open", async () => {
          if (done) return;
          obs.opened = true; m.add(ws._socket);
          try { change = await io.toMediator(acct.id, s.med, LIVE, { live_delivery: true }); if (!done) ws.send(change.packed); } catch (e) { failed(`the change did not go out (${errText(e)})`); }
        });
        ws.on("message", async (data) => {
          if (done) return;
          const text = String(data);
          if (io.isTsp(text)) { const id = io.sha(text); obs.frames.push(id); carried.push([id, text.length]); io.log.add("frame", { acct: acct.key, step, id }); check(); return; }
          let msg; try { msg = await io.fromMediator(acct.id, s.med, text); } catch (e) { return failed(`a message could not be read (${errText(e)})`); }
          if (done || msg?.type !== STATUS) return;
          if (change && msg.thid === change.id) { obs.status = msg.body; check(); } else obs.unthreaded++;   // only the status threaded to this socket's change
        });
        ws.on("unexpected-response", (_q, res) => failed(`upgrade refused (${res?.statusCode})`));
        ws.on("error", (e) => failed(errText(e)));
        ws.on("close", () => { if (!done) obs.closedEarly = true; failed("closed"); });
      });
      const j = judgeSocket(acct.id.did, acct.stored, obs);
      const ack = ws.readyState === 1 ? await acknowledge(io, acct, step, s.med, s.token, m, j.ids, until, ws) : {};
      return { ...j, ...ack, carried };
    } finally { await closeSocket(io, ws, Math.min(1000, until - io.now())); }   // after the deadline: cut at once
  },
};

/** One look, measured, with its entry in the log. One deadline covers all of it, the sign-in included: `io.checkMs`
 *  from its start. Its own connections, closed afterwards. A look never throws: a failure is its outcome, with its
 *  reason. `tag`: what the entry carries besides (parallel, group). */
export async function look (io, method, acct, auth, step, tag = {}) {
  const startedAt = io.now(), until = startedAt + io.checkMs;
  const m = io.meter(until);
  let r;
  try { r = await LOOKS[method](io, acct, auth, m, step, until); } catch (e) { r = { outcome: "no-answer", why: errText(e), kinds: ["error"], own: 0, unknown: 0, missing: acct.stored.size, carried: [] }; } finally { m.close(); }
  const b = m.bytes(), { ids: _ids, ...seen } = r;
  return io.log.add("look", { acct: acct.key, step, method, auth, ...tag, ...seen, startedAt, ms: Math.round(io.now() - startedAt), out: b.out, in: b.in });
}

/** Reads every account's whole inbox again, under a full sign-in, and writes down which ids are there. A sign-in or
 *  a fetch that fails is written with its reason. */
export async function readInboxes (io, accounts, step) {
  await Promise.all(accounts.map(async (acct) => {
    const m = io.meter();
    let answer;
    try { const s = await session(io, acct, "full", m); answer = await fetchAll(io, m, s.med, s.token); } catch (e) { answer = { ok: false, why: `sign-in failed (${errText(e)})` }; } finally { m.close(); }
    const f = readFetch(io.sha(acct.id.did), answer);
    io.log.add("inbox", { acct: acct.key, step, state: f.state, ids: [...(f.ids ?? [])], ...(f.why ? { why: f.why } : {}) });
  }));
}

/** Watches a child that looks over the socket (`child`: stdin, stdout, kill, "exit"). The child writes its log's
 *  frames and acknowledgements as lines of JSON; they enter this log when they are read. At least `io.abortMs` after
 *  the first frame that is a stored test message of the account it came for, SIGKILL goes out. A child that brings
 *  none is killed after 2 x `io.checkMs`, marked as given up. Its output is read to the end, for at most a second after
 *  its exit; nothing enters the log once this function has returned. */
export async function watchChild (io, child, group, step, accounts, input) {
  const byKey = new Map(accounts.map((a) => [a.key, a]));
  let rest = "", offKill = null, offLost = null, ended = false, over = false;
  const kill = (more) => {
    if (ended) return;
    ended = true; io.log.add("kill", { group, step, ...more }); child.kill("SIGKILL");
    offLost = after(io, io.checkMs, () => gone());   // no end seen after the kill: no "end" entry, and the check is not run
  };
  let gone; const isGone = new Promise((resolve) => { gone = resolve; });
  child.on("exit", (code, signal) => { if (over) return; ended = true; io.log.add("end", { group, step, code, signal }); offLost?.(); offLost = after(io, Math.min(1000, io.checkMs), () => gone()); });
  child.on("close", () => gone());                   // its output is read to the end
  child.on("error", (e) => { if (!over && !ended) io.log.add("end", { group, step, code: errText(e), signal: null }); ended = true; gone(); });
  child.stdin.on?.("error", () => {});               // it ended before it read its input: "exit" says so
  child.stdout.on("data", (d) => {
    if (over) return;
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const line of lines) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      const acct = byKey.get(e?.acct);
      if (!acct || !["frame", "ack"].includes(e.kind) || !/^[0-9a-f]{64}$/.test(e.id)) continue;
      io.log.add(e.kind, { acct: acct.key, step, id: e.id });
      if (e.kind === "frame" && !offKill && !ended && acct.stored.has(e.id)) offKill = after(io, io.abortMs, () => kill({}));
    }
  });
  const offGiveUp = after(io, io.checkMs * 2, () => { if (!offKill) kill({ gaveUp: true }); });
  try { child.stdin.end(input); await isGone; } finally {
    if (!ended) child.kill("SIGKILL");
    over = ended = true; offGiveUp(); offKill?.(); offLost?.();
  }
}

/** A status-request on a socket, with live delivery on (`live`, sent after the change's own status) or off, and a
 *  wait of at least `waitMs` after it for a status threaded to it. */
export async function socketControl (io, acct, live, waitMs) {
  const note = (kind, fields) => io.log.add(kind, { acct: acct.key, step: "control", ...fields });
  const until = io.now() + io.checkMs;
  const change = await within(io, until, "packing the change", io.toMediator(acct.id, acct.med, LIVE, { live_delivery: true }));
  const q = await within(io, until, "packing the request", io.toMediator(acct.id, acct.med, STATUS_REQ, {}));
  const ws = new io.WebSocket(acct.med.wsEndpoint, [`bearer.${acct.token}`, "didcomm"]);
  try {
    await new Promise((resolve) => {
      let done = false, asked = false, changed = false, off = after(io, until - io.now(), () => finish());
      const finish = (state, why) => { if (done) return; done = true; off(); if (state) note("socket", { state, why }); resolve(); };
      const send = (packed, then) => { try { ws.send(packed, (e) => { if (done) return; if (e) finish("failed", errText(e)); else then?.(); }); } catch (e) { finish("failed", errText(e)); } };
      const ask = () => send(q.packed, () => {
        note("sent", { what: "status-request" }); asked = true;
        off(); const from = io.now(); off = after(io, waitMs, () => { if (!done) note("waited", { ms: io.now() - from }); finish(); });
      });
      ws.on("open", () => { if (done) return; note("socket", { state: "open" }); if (live) send(change.packed); else ask(); });
      ws.on("message", async (d) => {
        const t = String(d); if (done || io.isTsp(t)) return;
        let msg; try { msg = await io.fromMediator(acct.id, acct.med, t); } catch (e) { return finish("failed", `a message could not be read (${errText(e)})`); }
        if (done) return;
        if (live && !changed && msg?.type === STATUS && msg.thid === change.id) { changed = true; note("change"); return ask(); }
        const threaded = asked && msg?.type === STATUS && msg.thid === q.id && msg.body?.recipient_did === acct.id.did && countOf(msg.body) !== null;
        note("reply", { type: msg?.type ?? "unreadable", threaded });
        if (threaded) finish();
      });
      ws.on("unexpected-response", (_q, res) => finish("failed", `upgrade refused (${res?.statusCode})`));
      ws.on("error", (e) => finish("failed", errText(e)));
      ws.on("close", () => finish("closed", "closed during the wait"));
    });
  } finally { await closeSocket(io, ws, 1000); }
}
