// pickup-cost-io.mjs — what live-pickup-cost-probe.mjs does on the wire, with the wire handed in, so the tests run
// these very functions over a simulated mediator (test/pickup-cost-io.test.mjs). Every function here records what
// it saw and leaves the verdict to the judge (pickup-cost.mjs). Silence, a deadline, a failed connection or an
// unreadable answer is recorded as such and never turned into a yes or a no.
//
// `io` is what the probe hands in:
//   WebSocket                      the socket class (`ws`)
//   toMediator(id, med, type, body) → { id, packed }      a DIDComm message to the mediator
//   fromMediator(id, med, text)     → message | null       a DIDComm message of the mediator, or null
//   isTsp(text), sha(text)          the TSP frame test and SHA-256 (hex)
//   signIn(id, m) → { mediator, accessToken }             ATM over the look's own meter
//   meter() → { fetch, add, bytes, close }                one look's own connections
//   now(), checkMs, abortMs, ack                          the clock, the deadline of a look, the abort's delay,
//                                                         and the counter-check's switch

import { judgeFetch, judgeSocket, judgeStatus, judgePresence, judgeControl, readAnswer, readDeposit, socketComplete } from "./pickup-cost.mjs";

export const LIVE = "https://didcomm.org/messagepickup/3.0/live-delivery-change";
export const STATUS_REQ = "https://didcomm.org/messagepickup/3.0/status-request";
export const STATUS = "https://didcomm.org/messagepickup/3.0/status";
export const RECEIVED = "https://didcomm.org/messagepickup/3.0/messages-received";

const restOf = (med) => med.restEndpoint.replace(/\/+$/, "");
const asText = async (r) => (typeof r.text === "function" ? r.text() : "");
const errText = (e) => String(e?.message ?? e).slice(0, 160);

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

/** One deposit over `/inbound` under the sender's session `sess` ({ mediator, accessToken }): the frame's bytes and
 *  the id the probe computed for it. What the answer shows is `readDeposit`'s. */
export async function depositOne (m, sess, recipientDid, frame) {
  const res = await request(m, `${restOf(sess.mediator)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${sess.accessToken}`, "content-type": "application/octet-stream" }, body: frame.bytes });
  return { ...readDeposit(res, recipientDid, frame.expected), httpStatus: res.status ?? null };
}

/** A sign-in the setup needs: its time and bytes, or the reason it was not shown to succeed. Never a guess:
 *  a sign-in that threw, timed out or gave no token is `{ why }`, and the setup then has no verdict. */
export async function firstSignIn (io, id) {
  const m = io.meter(); const t = io.now();
  try {
    const a = await io.signIn(id, m);
    if (typeof a?.accessToken !== "string" || !a.accessToken || !a.mediator) return { why: "a sign-in answer without a token" };
    const b = m.bytes();
    return { a, row: { outcome: "sign-in", ms: Math.round(io.now() - t), endedAt: 0, out: b.out, in: b.in } };
  } catch (e) { return { why: errText(e) }; } finally { m.close(); }
}

/** The account's session for a look: a full sign-in, or the token of its first sign-in. */
export async function session (io, acct, auth, m) {
  if (auth === "token") return { med: acct.med, token: acct.token };
  const a = await io.signIn(acct.id, m);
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

/** The counter-check's switch, in this one place: with `io.ack` a look acknowledges what it found. */
async function acknowledge (io, acct, med, token, m, ids, ws) {
  if (!io.ack || !ids.length) return;
  const { packed } = await io.toMediator(acct.id, med, RECEIVED, { message_id_list: ids.slice(0, 100) });
  if (ws) { ws.send(packed); await new Promise((r) => setTimeout(r, 150)); return; }
  await request(m, `${restOf(med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: packed });
}

export const LOOKS = {
  async fetch (io, acct, auth, m) {
    const s = await session(io, acct, auth, m);
    const a = await fetchPage(io, m, s.med, s.token);
    const j = judgeFetch(io.sha(acct.id.did), acct.stored, a);
    await acknowledge(io, acct, s.med, s.token, m, j.ids);
    return { ...j, carried: a.ok ? a.items.map((x) => [x.id, x.bytes]) : [] };
  },
  async status (io, acct, auth, m) {
    const s = await session(io, acct, auth, m);
    const q = await io.toMediator(acct.id, s.med, STATUS_REQ, {});
    const r = await request(m, `${restOf(s.med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json" }, body: q.packed });
    const a = readAnswer(r);
    if (a.kind !== "success") return { ...judgeStatus(acct.id.did, acct.stored.size, null, a.why), carried: [] };
    const eph = a.data.Ephemeral;
    const msg = typeof eph === "string" ? await io.fromMediator(acct.id, s.med, eph) : null;
    const st = msg?.type === STATUS && msg.thid === q.id ? msg.body : null;   // only the status threaded to this request
    return { ...judgeStatus(acct.id.did, acct.stored.size, st, msg ? `an answer of type ${msg.type}${msg.thid === q.id ? "" : " not threaded to the request"}` : "no readable status in the HTTP answer"), carried: [] };
  },
  /** Records what the socket showed and nothing else: whether it opened, how it failed, the threaded status, the
   *  frames, and whether the deadline ran out. The judge names every reason that applies. */
  async socket (io, acct, auth, m, onFrame) {
    const s = await session(io, acct, auth, m);
    const obs = { opened: false, error: null, closedEarly: false, deadline: false, status: null, unthreaded: 0, frames: [] };
    const carried = [];
    let change, done = false;
    const ws = new io.WebSocket(s.med.wsEndpoint, [`bearer.${s.token}`, "didcomm"]);
    await new Promise((resolve) => {
      const end = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
      const timer = setTimeout(() => { obs.deadline = true; end(); }, io.checkMs);
      const check = () => { if (socketComplete(obs.status, obs.frames)) end(); };
      ws.on("open", async () => {
        obs.opened = true; m.add(ws._socket);
        try { change = await io.toMediator(acct.id, s.med, LIVE, { live_delivery: true }); ws.send(change.packed); } catch (e) { obs.error ??= `the change did not go out (${errText(e)})`; end(); }
      });
      ws.on("message", async (data) => {
        if (done) return;
        const text = String(data);
        if (io.isTsp(text)) { const id = io.sha(text); obs.frames.push(id); carried.push([id, text.length]); onFrame?.(id); check(); return; }
        const msg = await io.fromMediator(acct.id, s.med, text);
        if (msg?.type !== STATUS) return;
        if (change && msg.thid === change.id) { obs.status = msg.body; check(); } else obs.unthreaded++;   // only the status threaded to this socket's change
      });
      ws.on("unexpected-response", (_q, res) => { obs.error ??= `upgrade refused (${res?.statusCode})`; end(); });
      ws.on("error", (e) => { obs.error ??= errText(e); end(); });
      ws.on("close", () => { if (!done) { obs.closedEarly = true; obs.error ??= "closed"; } end(); });
    });
    const j = judgeSocket(acct.id.did, acct.stored, obs);
    if (ws.readyState === 1) await acknowledge(io, acct, s.med, s.token, m, j.ids, ws);
    await new Promise((r) => { if (ws.readyState === 3) return r(); ws.once("close", r); ws.close(); setTimeout(r, 1000); });
    return { ...j, carried };
  },
};

/** One look, measured. Its own connections, closed afterwards. A look never throws: a failure is its outcome,
 *  with its reason. */
export async function look (io, method, acct, auth, t0, onFrame) {
  const m = io.meter(); const start = io.now();
  let r;
  try { r = await LOOKS[method](io, acct, auth, m, onFrame); } catch (e) { r = { outcome: "no-answer", why: errText(e), kinds: ["error"], own: 0, unknown: 0, missing: acct.stored.size, ids: [], carried: [] }; }
  m.close();
  const b = m.bytes();
  return { ...r, ms: Math.round(io.now() - start), endedAt: Math.round(io.now() - t0), out: b.out, in: b.in };
}

/** The presence step: every account's whole inbox under a full sign-in, read by the judge. A sign-in or a fetch
 *  that fails leaves that account undetermined, with its reason. */
export async function presence (io, accounts) {
  const stored = new Map(), after = new Map();
  await Promise.all(accounts.map(async (acct, i) => {
    stored.set(i, acct.stored);
    const m = io.meter();
    let answer;
    try { const s = await session(io, acct, "full", m); answer = await fetchAll(io, m, s.med, s.token); } catch (e) { answer = { ok: false, why: `sign-in failed (${errText(e)})` }; }
    after.set(i, { owner: io.sha(acct.id.did), answer });
    m.close();
  }));
  const r = judgePresence(stored, after);
  return { ...r, reasons: [...new Set(r.undetermined.map((i) => after.get(i).answer.why))].slice(0, 3) };
}

/** The abort step's watch over a child that looks over the socket (`child`: stdin, stdout, kill, "exit"). It
 *  records the first frame that is a stored test message of the account it came for, sends SIGKILL `io.abortMs`
 *  later, and waits for the child's end. A child that brings no such frame is killed after 2 x `io.checkMs` as a
 *  give-up, which is recorded apart. The judge (`judgeAbort`) reads the record. */
export async function watchAbort (io, child, accounts, input) {
  const t0 = io.now();
  const at = () => Math.round(io.now() - t0);
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, at: at() })));
  child.stdin.end(input);
  let frames = 0, firstFrameAt = null, killSentAt = null, gaveUpAt = null, rest = "", ended = false;
  child.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const line of lines) {
      const mm = /^frame (\d+) ([0-9a-f]{64})$/.exec(line);
      if (!mm) continue;
      frames++;
      if (firstFrameAt === null && accounts[Number(mm[1])]?.stored.has(mm[2])) {
        firstFrameAt = at();
        setTimeout(() => { if (!ended && gaveUpAt === null) { killSentAt = at(); child.kill("SIGKILL"); } }, io.abortMs);
      }
    }
  });
  const give = setTimeout(() => { if (!ended && killSentAt === null && firstFrameAt === null) { gaveUpAt = at(); child.kill("SIGKILL"); } }, io.checkMs * 2);
  const exit = await exited;
  ended = true;
  clearTimeout(give);
  return { framesBeforeKill: frames, firstFrameAt, killSentAt, gaveUpAt, exit };
}

/** A status-request on a socket, with live delivery on (`live`, sent after the change's own status) or off. It
 *  records whether the socket opened, failed or closed during the wait, whether the request went out, and every
 *  reply; `judgeControl` reads it. */
export async function socketControl (io, acct, live, waitMs) {
  const change = await io.toMediator(acct.id, acct.med, LIVE, { live_delivery: true });
  const q = await io.toMediator(acct.id, acct.med, STATUS_REQ, {});
  const obs = { live, connected: false, error: null, closedEarly: false, sent: false, changeAnswered: false, replies: [] };
  const ws = new io.WebSocket(acct.med.wsEndpoint, [`bearer.${acct.token}`, "didcomm"]);
  let sentAt = null, finished = false;
  await new Promise((resolve) => {
    const finish = () => { if (!finished) { finished = true; resolve(); } };
    const send = () => { ws.send(q.packed); obs.sent = true; sentAt = io.now(); setTimeout(finish, waitMs); };
    ws.on("open", () => { obs.connected = true; if (live) ws.send(change.packed); else send(); });
    ws.on("message", async (d) => {
      const t = String(d); if (io.isTsp(t)) return;
      const msg = await io.fromMediator(acct.id, acct.med, t);
      if (live && !obs.changeAnswered && msg?.type === STATUS && msg.thid === change.id) { obs.changeAnswered = true; return send(); }
      if (!finished) obs.replies.push(msg);
    });
    ws.on("unexpected-response", (_q, res) => { obs.error ??= `upgrade refused (${res?.statusCode})`; finish(); });
    ws.on("error", (e) => { obs.error ??= errText(e); finish(); });
    ws.on("close", () => { if (!finished) { obs.closedEarly = true; obs.error ??= "closed"; } finish(); });
    setTimeout(() => { if (!obs.sent) finish(); }, io.checkMs);
  });
  try { ws.close(); } catch { /* already closed */ }
  return { ...judgeControl(obs, q.id, acct.id.did, waitMs), waitedMs: waitMs, sentAfterMs: sentAt };
}
