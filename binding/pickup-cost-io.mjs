// pickup-cost-io.mjs — what live-pickup-cost-probe.mjs does on the wire, with the wire handed in, so the tests run
// these very functions over a simulated mediator (test/pickup-cost-io.test.mjs).
//
// `io` is what the probe hands in:
//   signIn(id, fetch) → { mediator, accessToken }        ATM over the given fetch
//   toMediator(id, med, type, body) → { id, packed }     a DIDComm message to the mediator
//   fromMediator(id, med, text) → message | null         a DIDComm message of the mediator, or null
//   meter() → { fetch, bytes, close }                    connections of its own (httpMeter)
//   sha(text)  now()  checkMs  log                       SHA-256 (hex), the clock, the deadline, openLog

import http from "node:http";
import { resolveMediator } from "@openvtc/vti-didcomm-js";
import { judgeFetch, judgeStatus, readAnswer, readDeposit, readFetch } from "./pickup-cost.mjs";

export const STATUS_REQ = "https://didcomm.org/messagepickup/3.0/status-request";
export const STATUS = "https://didcomm.org/messagepickup/3.0/status";

const errText = (e) => String(e?.message ?? e).slice(0, 160);

/** The hosts the probe may reach: the loopback address alone. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
export function assertLocal (url) {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname) || u.protocol !== "http:") throw new Error(`${u.origin} is not the local test mediator; the probe runs on the loopback address only`);
}
/** The mediator a DID names, checked before anything is asked over the network: only a did:peer:2, which carries
 *  its endpoints itself, and only with these on the loopback address. */
export async function localMediator (did, resolve = resolveMediator) {
  if (!/^did:peer:2\./.test(did)) throw new Error("the mediator's DID is no did:peer:2; it is not resolved");
  const med = await resolve(did, { netPolicy: { allowInsecure: true, allowPrivate: true } });
  for (const url of [med.restEndpoint, med.authEndpoint]) assertLocal(url);
  return med;
}

/** HTTP connections of its own (never shared between accounts or looks) and what they carried. */
export function httpMeter () {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), sockets = new Set();
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    assertLocal(url);
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port, path: u.pathname + u.search, method: init.method ?? "GET", headers: init.headers, agent, signal: init.signal }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, type: "basic", body: null, text: async () => text, json: async () => JSON.parse(text) }); });
      res.on("error", reject);
    });
    req.on("socket", (s) => sockets.add(s));
    req.on("error", reject);
    if (init.body !== undefined) req.write(typeof init.body === "string" ? init.body : Buffer.from(init.body));
    req.end();
  });
  const sum = (k) => [...sockets].reduce((a, s) => a + s[k], 0);
  return { fetch, bytes: () => ({ out: sum("bytesWritten"), in: sum("bytesRead") }), close: () => agent.destroy() };
}

/** The one place where an answer is accepted in time. `work(ask)` makes its requests with `ask` and reads the
 *  answers, unpacking included; its result counts only where all of it ended within `io.checkMs` by `io.now`, also
 *  where the timer is overdue. At the deadline its requests are cut, and what it still brings is dropped: `work`
 *  writes nothing itself. `ask` gives an answer as `readAnswer` reads it, with the response (`res`). */
async function inTime (io, m, work) {
  const until = io.now() + io.checkMs, stop = new AbortController();
  const late = () => new Error(`no end within the deadline of ${io.checkMs} ms`);
  const ask = async (url, init) => {
    try { const res = await m.fetch(url, { ...init, signal: stop.signal }); return { ...readAnswer({ status: res.status, text: await res.text() }), res }; } catch (e) { return readAnswer({ error: errText(e) }); }
  };
  let timer;
  try {
    const r = await Promise.race([work(ask), new Promise((_, reject) => { timer = setTimeout(() => reject(late()), io.checkMs); })]);
    if (io.now() >= until) throw late();
    return r;
  } finally { clearTimeout(timer); stop.abort(); }
}

/** A sign-in through `ask`: a token only from answers that are a success of the mediator. */
async function signIn (io, ask, id) {
  const a = await io.signIn(id, async (url, init) => { const r = await ask(url, init); if (r.kind !== "success") throw new Error(`sign-in answer: ${r.why}`); return r.res; });
  if (typeof a?.accessToken !== "string" || !a.accessToken || !a.mediator) throw new Error("a sign-in answer without a token");
  return { med: a.mediator, token: a.accessToken };
}
const post = (ask, s, path, type, body) => ask(`${s.med.restEndpoint.replace(/\/+$/, "")}${path}`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": type }, body });

/** A session ({ med, token }) of an identity, or an error. With `acct` it is an account's first sign-in, and its
 *  cost is written down. */
export async function firstSignIn (io, m, id, acct) {
  const startedAt = io.now();
  const s = await inTime(io, m, (ask) => signIn(io, ask, id));
  if (acct) io.log.add("signin", { acct, startedAt, ms: io.now() - startedAt, ...m.bytes() });
  return s;
}

/** One deposit for the account over `/inbound` under its sender's session `s`: the frame's bytes and the id the
 *  probe computed for it. An answer that came late is no answer: the message may be there. */
export async function depositOne (io, m, s, acct, frame) {
  let d;
  try { d = await inTime(io, m, async (ask) => readDeposit(await post(ask, s, "/inbound", "application/octet-stream", frame.bytes), acct.id.did, frame.expected)); } catch (e) { d = { state: "undetermined", why: errText(e) }; }
  if (d.state === "stored") acct.stored.add(frame.expected);
  return io.log.add("deposit", { acct: acct.key, ...d, ...(d.state === "stored" ? { id: frame.expected } : {}) });
}

/** One page of the account's mail, nothing released (`DoNotDelete`), as `readFetch` takes it. */
async function fetchPage (io, ask, s) {
  const a = await post(ask, s, "/fetch", "application/json", JSON.stringify({ limit: 100, delete_policy: "DoNotDelete" }));
  if (a.kind !== "success") return { ok: false, why: a.why };
  const { success, get_errors: g, delete_errors: d } = a.data;
  if (!Array.isArray(success)) return { ok: false, why: "a success without a list" };
  if (g?.length || d?.length) return { ok: false, why: "a list with errors: it may not be whole" };
  return { ok: true, limit: 100, items: success.map((x) => ({ id: x?.msg_id, to: x?.to_address, digestOk: typeof x?.msg === "string" && x.msg_id === io.sha(x.msg) })) };
}

const LOOKS = {
  fetch: async (io, ask, s, acct) => judgeFetch(io.sha(acct.id.did), acct.stored, await fetchPage(io, ask, s)),
  async status (io, ask, s, acct) {
    const q = await io.toMediator(acct.id, s.med, STATUS_REQ, {});
    const a = await post(ask, s, "/inbound", "application/json", q.packed);
    if (a.kind !== "success") return judgeStatus(acct.id.did, acct.stored.size, null, a.why);
    const msg = typeof a.data.Ephemeral === "string" ? await io.fromMediator(acct.id, s.med, a.data.Ephemeral) : null;
    const own = msg?.type === STATUS && msg.thid === q.id;                    // only the status threaded to this request
    return judgeStatus(acct.id.did, acct.stored.size, own ? msg.body : null, msg ? `an answer of type ${msg.type}${msg.thid === q.id ? "" : " not threaded to the request"}` : "no readable status in the HTTP answer");
  },
};

/** One look, measured, with its entry: `auth` "full" signs in for it, "token" takes the account's token. One
 *  deadline covers all of it. It never throws: a failure is "no-answer" with its reason. */
export async function look (io, method, acct, auth, parallel) {
  const startedAt = io.now(), m = io.meter();
  let r;
  try { r = await inTime(io, m, async (ask) => LOOKS[method](io, ask, auth === "full" ? await signIn(io, ask, acct.id) : acct, acct)); } catch (e) { r = { outcome: "no-answer", why: errText(e) }; } finally { m.close(); }
  return io.log.add("look", { acct: acct.key, method, auth, parallel, ...r, startedAt, ms: io.now() - startedAt, ...m.bytes() });
}

/** Fetches an account's mail again, under a sign-in of its own, and writes down which ids are there. */
export async function readInbox (io, acct, step) {
  const m = io.meter();
  let answer;
  try { answer = await inTime(io, m, async (ask) => fetchPage(io, ask, await signIn(io, ask, acct.id))); } catch (e) { answer = { ok: false, why: errText(e) }; } finally { m.close(); }
  const { ids, ...f } = readFetch(io.sha(acct.id.did), answer);
  return io.log.add("inbox", { acct: acct.key, step, ...f, ids: [...(ids ?? [])] });
}

/** Runs `fn` over the items, `par` at a time. */
export async function each (items, par, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(par, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}
