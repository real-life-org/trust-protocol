#!/usr/bin/env node
// live-pickup-cost-probe.mjs — what it costs a device to look whether mail waits at the mediator, for N
// relationship accounts, without acknowledging anything and without opening a TSP envelope. Against the LOCAL
// test mediator only (README, "A local test mediator"): the probe refuses a mediator whose endpoints are not on
// the loopback address.
//
// Every recipient account has its own identity (a fresh root and carrier nonce, its connection DID), its own
// authentication (ATM), its own token and its own connections; every account has its own sender, also a fresh
// identity. Nothing is shared towards the mediator: no session, no list of accounts, no connection.
//
// Steps:
//   setup     N recipients authenticate once (the first sign-in, measured apart), N senders authenticate; the
//             sender of every MAIL_EVERY-th account deposits MAIL_PER test messages over HTTP `/inbound` (the
//             routed form, as the app sends). The mediator's answer names the id it stored each under; the probe
//             checks it is the SHA-256 of the inner frame's text it built.
//   presence  (judged) every stored id is in a fetch (`DoNotDelete`) of its own account.
//   abort     a child process looks over the socket (method b, 8 at a time) and is killed (SIGKILL) ABORT_MS
//             after the first frame that is a stored test message; then presence (judged) again. The step is open
//             unless that frame, the kill and the child's end by SIGKILL were all seen (judgeAbort).
//   matrix    for N in COUNTS, each method x {full sign-in, valid token} x PARALLEL, one pass over all accounts
//             in a new order: time, bytes, outcome per account; how many accounts had a confirmed answer within
//             BUDGET_MS.
//               fetch   HTTP `POST /fetch`, `delete_policy: DoNotDelete`, limit 100
//               socket  WebSocket, `live-delivery-change` on, TSP frames counted by id (SHA-256 of the frame
//                       text), never opened, never acknowledged; the mediator's `status` answer to the change
//                       says how many wait, so "empty" is the mediator's word and not a quiet socket
//               status  Message Pickup 3.0 `status-request` posted to `/inbound`; the answer is the mediator's
//                       DIDComm `status`, read from the HTTP answer
//   presence  (judged) after the matrix.
//   redelivery  how often each stored message was carried again, by method, and its bytes.
//   boundary  per C in EDGE: a fresh pair, C deposits of one sender to one account: what the mediator answered
//             to each, what a fetch (paged), a status and a socket show.
//   control   a status-request on a socket without and with live delivery: answered only by a status threaded to
//             it; a socket that failed is kept apart from a wait that ran out.
//
// Every verdict rests on shown evidence (pickup-cost.mjs): a look is mail or empty only where the mediator's
// complete answer matches exactly what was stored for that account; otherwise it is mismatch or no-answer.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=... node live-pickup-cost-probe.mjs
//   COUNTS=10,300  PARALLEL=1,8,32  METHODS=fetch,socket,status  AUTH=full,token
//   MAIL_EVERY=3 MAIL_PER=2 MSG_BYTES=1100  BUDGET_MS=30000  CHECK_MS=10000 (deadline of one look)
//   ABORT_MS=200 (0: no abort step)  EDGE=99,100,101 (empty: none)  OUT=<file> (the JSON)
//   ACK=1  the counter-check: every look acknowledges what it found (`messages-received`, on the socket or
//          posted to `/inbound`). The presence step after the first look must then fail.
//
// Exit: 0 every judged step passed; 1 a judged step failed; 3 a judged step stayed open; 2 a broken setup.
// Bytes are what this process's TCP sockets wrote and read (HTTP and WebSocket framing included; no TCP/IP
// headers, no TLS: the test mediator is plain HTTP). The mediator's side is not measured.

import http from "node:http";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import { WebSocket } from "ws";
import { authenticateToMediator, pack as didcommPack, unpack as didcommUnpack, jwk, isTspFrameText } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, packRouted } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities, peerKeys } from "./vti-wire.mjs";
import { setting } from "./observe.mjs";
import { judgeFetch, judgeSocket, judgeStatus, judgePresence, judgeAbort, judgeAbortStep, judgeControl, socketComplete, tallyCarried, summarize, shuffled } from "./pickup-cost.mjs";

const CHILD = process.env.PICKUP_CHILD === "1";
if (process.env.RLTP_LIVE_MEDIATOR !== "1") {
  console.log("live-pickup-cost-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against the local test mediator)");
  process.exit(0);
}
const MEDIATOR_DID = process.env.MEDIATOR_DID;
if (!MEDIATOR_DID) { console.error("live-pickup-cost-probe: set MEDIATOR_DID to the local test mediator"); process.exit(2); }
const num = (name, fallback) => {
  const v = setting(process.env[name], fallback);
  if (v === null) { console.error(`live-pickup-cost-probe: ${name} is a finite number not below 0, not "${process.env[name]}"`); process.exit(2); }
  return v;
};
const list = (name, fallback, ok) => {
  const v = (process.env[name] ?? fallback).split(",").map((s) => s.trim()).filter(Boolean);
  if (!v.every(ok)) { console.error(`live-pickup-cost-probe: ${name} "${process.env[name]}" names something unknown`); process.exit(2); }
  return v;
};
const isCount = (s) => /^[1-9][0-9]*$/.test(s);
const COUNTS = list("COUNTS", "10,300", isCount).map(Number);
const PARALLEL = list("PARALLEL", "1,8,32", isCount).map(Number);
const METHODS = list("METHODS", "fetch,socket,status", (m) => ["fetch", "socket", "status"].includes(m));
const AUTHS = list("AUTH", "full,token", (m) => ["full", "token"].includes(m));
const EDGE = list("EDGE", "99,100,101", isCount).map(Number);
const MAIL_EVERY = num("MAIL_EVERY", 3), MAIL_PER = num("MAIL_PER", 2), MSG_BYTES = num("MSG_BYTES", 1100);
const BUDGET_MS = num("BUDGET_MS", 30000), CHECK_MS = num("CHECK_MS", 10000), ABORT_MS = num("ABORT_MS", 200);
const ACK = process.env.ACK === "1";
const netPolicy = { allowInsecure: true, allowPrivate: true };

const say = (...a) => { if (!CHILD) console.log(...a); };
const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64u = (b) => Buffer.from(b).toString("base64url");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const LIVE = "https://didcomm.org/messagepickup/3.0/live-delivery-change";
const STATUS_REQ = "https://didcomm.org/messagepickup/3.0/status-request";
const STATUS = "https://didcomm.org/messagepickup/3.0/status";
const RECEIVED = "https://didcomm.org/messagepickup/3.0/messages-received";

/** The endpoints the probe may reach: the loopback address alone (an allow list, rule 8). */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
function assertLocal (url) {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname) || !["http:", "ws:"].includes(u.protocol)) throw new Error(`live-pickup-cost-probe: ${u.origin} is not the local test mediator; the probe runs on the loopback address only`);
}

/** One look's own connections and what they carried: an HTTP agent of its own (never shared between accounts or
 *  looks) and the sockets it opened, WebSocket included. `fetch` is what authenticateToMediator takes. */
function meter () {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Set();
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    assertLocal(url);
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? "GET", headers: init.headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { clearTimeout(timer); const text = Buffer.concat(chunks).toString("utf8"); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, type: "basic", body: null, text: async () => text, json: async () => JSON.parse(text) }); });
      res.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`no complete answer within ${CHECK_MS} ms`)), CHECK_MS);
    req.on("socket", (s) => sockets.add(s));
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    if (init.body !== undefined) req.write(typeof init.body === "string" ? init.body : Buffer.from(init.body));
    req.end();
  });
  return {
    fetch, add: (s) => s && sockets.add(s),
    bytes: () => { let out = 0, inn = 0; for (const s of sockets) { out += s.bytesWritten ?? 0; inn += s.bytesRead ?? 0; } return { out, in: inn }; },
    close: () => agent.destroy(),
  };
}
const asText = async (r) => (typeof r.text === "function" ? r.text() : "");

/** A fresh identity: a connection DID of a fresh root and carrier nonce at this mediator, as the app derives it. */
async function identity () { return (await deriveWireIdentities(rand(32), MEDIATOR_DID, rand(32))).conn; }
async function signIn (id, m) {
  const a = await authenticateToMediator({ mediatorDid: MEDIATOR_DID, clientDid: id.did, clientX25519Private: id.xSecret, clientX25519Public: id.xPublic, fetch: m.fetch, netPolicy });
  assertLocal(a.mediator.restEndpoint); if (a.mediator.wsEndpoint) assertLocal(a.mediator.wsEndpoint);
  return a;
}
const mediatorOf = (a) => a.mediator;
/** a DIDComm message of this account to the mediator, authcrypt-packed */
async function toMediator (id, med, type, body) {
  const t = Math.floor(Date.now() / 1000);
  const message = { id: `urn:uuid:${randomUUID()}`, typ: "application/didcomm-plain+json", type, from: id.did, to: [med.did], created_time: t, expires_time: t + 300, return_route: "all", body };
  const packed = await didcommPack({ message, sender: { kid: id.kid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPublic) }, recipient: { kid: med.kid, publicJwk: jwk.publicJwk("X25519", med.x25519Pub) } });
  return { id: message.id, packed };
}
/** a DIDComm message from the mediator to this account; null where it does not unpack as the mediator's */
async function fromMediator (id, med, text) {
  try {
    const u = await didcommUnpack(text, { kid: id.kid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPublic) }, { publicJwk: jwk.publicJwk("X25519", med.x25519Pub) });
    return u.authenticated ? u.message : null;
  } catch { return null; }
}
const restOf = (med) => med.restEndpoint.replace(/\/+$/, "");
const why = (text) => { try { const j = JSON.parse(text); return `${j.errorCodeStr ?? ""} ${String(j.message ?? "").slice(0, 160)}`.trim(); } catch { return String(text).slice(0, 160); } };

// ── the looks ─────────────────────────────────────────────────────────────────────────────────────────────
// Each look takes one account, opens its own connections, signs in (full) or uses the account's token, asks once
// and closes. With ACK set it acknowledges what it found: the counter-check's switch, in this one place.

async function acknowledge (acct, med, token, m, ids, ws) {
  if (!ACK || !ids.length) return;
  const { packed } = await toMediator(acct.id, med, RECEIVED, { message_id_list: ids.slice(0, 100) });
  if (ws) { ws.send(packed); await sleep(150); return; }
  await m.fetch(`${restOf(med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: packed });
}

async function session (acct, auth, m) {
  if (auth === "token") return { med: acct.med, token: acct.token };
  const a = await signIn(acct.id, m);
  return { med: a.mediator, token: a.accessToken };
}

/** one `/fetch` (DoNotDelete) of up to `limit`, from `startId`: the items as the mediator named them */
async function fetchPage (med, token, m, limit = 100, startId) {
  const r = await m.fetch(`${restOf(med)}/fetch`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ limit, delete_policy: "DoNotDelete", ...(startId ? { start_id: startId } : {}) }) });
  const text = await asText(r);
  if (r.status !== 200) return { ok: false, why: `status ${r.status}: ${why(text)}` };
  let got; try { got = JSON.parse(text)?.data?.success; } catch { /* not JSON */ }
  if (!Array.isArray(got)) return { ok: false, why: `an answer without a list: ${text.slice(0, 80)}` };
  return { ok: true, limit, items: got.map((x) => ({ id: x.msg_id, to: x.to_address, at: x.receive_id, digestOk: x.msg_id === sha(String(x.msg)), bytes: String(x.msg).length })) };
}
/** every page of an account's inbox, nothing released (pages of 100, `start_id` the last `receive_id`) */
async function fetchAll (med, token, m) {
  const items = [];
  for (let start, i = 0; i < 20; i++) {
    const p = await fetchPage(med, token, m, 100, start);
    if (!p.ok) return p;
    items.push(...p.items);
    if (p.items.length < 100) return { ok: true, items };
    start = p.items.at(-1).at;
  }
  return { ok: false, why: "more than 20 pages" };
}

const LOOKS = {
  async fetch (acct, auth, m) {
    const s = await session(acct, auth, m);
    const a = await fetchPage(s.med, s.token, m);
    const j = judgeFetch(sha(acct.id.did), acct.stored, a);
    await acknowledge(acct, s.med, s.token, m, j.ids);
    return { ...j, carried: a.ok ? a.items.map((x) => [x.id, x.bytes]) : [] };
  },
  async status (acct, auth, m) {
    const s = await session(acct, auth, m);
    const q = await toMediator(acct.id, s.med, STATUS_REQ, {});
    const r = await m.fetch(`${restOf(s.med)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json" }, body: q.packed });
    const text = await asText(r);
    if (r.status !== 200) return { ...judgeStatus(acct.id.did, acct.stored.size, null, `status ${r.status}: ${why(text)}`), carried: [] };
    let eph; try { eph = JSON.parse(text)?.data?.Ephemeral; } catch { /* not JSON */ }
    const msg = typeof eph === "string" ? await fromMediator(acct.id, s.med, eph) : null;
    const st = msg?.type === STATUS && msg.thid === q.id ? msg.body : null;   // only the status threaded to this request
    return { ...judgeStatus(acct.id.did, acct.stored.size, st, msg ? `an answer of type ${msg.type}${msg.thid === q.id ? "" : " not threaded to the request"}` : "no status in the HTTP answer"), carried: [] };
  },
  async socket (acct, auth, m, onFrame) {
    const s = await session(acct, auth, m);
    const frames = [], carried = [];
    let status = null, failure;
    const ws = new WebSocket(s.med.wsEndpoint, [`bearer.${s.token}`, "didcomm"]);
    let change;
    const done = new Promise((resolve) => {
      const timer = setTimeout(() => { failure = `no status within ${CHECK_MS} ms (socket ${ws.readyState === 1 ? "open" : "not open"}, change ${change ? "sent" : "not sent"}, ${frames.length} frame(s))`; resolve(); }, CHECK_MS);
      const check = () => { if (socketComplete(status, frames)) { clearTimeout(timer); resolve(); } };
      ws.on("open", async () => { m.add(ws._socket); change = await toMediator(acct.id, s.med, LIVE, { live_delivery: true }); ws.send(change.packed); });
      ws.on("message", async (data) => {
        const text = String(data);
        if (isTspFrameText(text)) { const id = sha(text); frames.push(id); carried.push([id, text.length]); onFrame?.(id); check(); return; }
        const msg = await fromMediator(acct.id, s.med, text);
        if (msg?.type === STATUS && change && msg.thid === change.id) { status = msg.body; check(); }   // only the status threaded to this socket's change
      });
      ws.on("unexpected-response", (_q, res) => { failure = `upgrade refused (${res.statusCode})`; clearTimeout(timer); resolve(); });
      ws.on("error", (e) => { failure ??= String(e?.message ?? e); clearTimeout(timer); resolve(); });
      ws.on("close", () => { failure ??= "socket closed"; clearTimeout(timer); resolve(); });
    });
    await done;
    const j = judgeSocket(acct.id.did, acct.stored, frames, status, failure);
    if (ws.readyState === 1) await acknowledge(acct, s.med, s.token, m, j.ids, ws);
    await new Promise((r) => { if (ws.readyState === 3) return r(); ws.once("close", r); ws.close(); setTimeout(r, 1000); });
    return { ...j, carried };
  },
};

/** One look, measured. Its own connections, closed afterwards. A look never throws: a failure is its outcome. */
async function look (method, acct, auth, t0, onFrame) {
  const m = meter(); const start = now();
  let r;
  try { r = await LOOKS[method](acct, auth, m, onFrame); } catch (e) { r = { outcome: "no-answer", why: String(e?.message ?? e).slice(0, 160), own: 0, unknown: 0, missing: acct.stored.size, ids: [], carried: [] }; }
  m.close();
  const b = m.bytes();
  return { ...r, ms: Math.round(now() - start), endedAt: Math.round(now() - t0), out: b.out, in: b.in };
}

/** One pass over all accounts in a new order, `par` looks at a time. */
async function pass (method, accounts, auth, par) {
  const order = shuffled(accounts.length, Math.random);
  const rows = new Array(accounts.length);
  let next = 0; const t0 = now();
  await Promise.all(Array.from({ length: Math.min(par, accounts.length) }, async () => {
    while (next < order.length) { const i = order[next++]; rows[i] = { acct: i, ...(await look(method, accounts[i], auth, t0)) }; }
  }));
  return rows;
}

// ── the child of the abort step ──────────────────────────────────────────────────────────────────────────────
if (CHILD) {
  const input = JSON.parse(await new Promise((r) => { let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => r(s)); }));
  const hexTo = (h) => new Uint8Array(Buffer.from(h, "hex"));
  const accounts = input.map((a) => ({ id: { did: a.did, kid: a.kid, xSecret: hexTo(a.x), xPublic: hexTo(a.xp) }, token: a.token, med: { ...a.med, x25519Pub: hexTo(a.med.x25519Pub) }, stored: new Set(a.stored) }));
  for (;;) {
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => { while (next < accounts.length) { const i = next++; await look("socket", accounts[i], "token", now(), (id) => process.stdout.write(`frame ${i} ${id}\n`)); } }));
    process.stdout.write("round\n");
  }
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────
const report = { probe: "live-pickup-cost-probe", date: new Date().toISOString(), host: { cpus: os.cpus().length, cpu: os.cpus()[0]?.model, node: process.version, platform: `${os.type()} ${os.release()}` }, settings: { COUNTS, PARALLEL, METHODS, AUTH: AUTHS, MAIL_EVERY, MAIL_PER, MSG_BYTES, BUDGET_MS, CHECK_MS, ABORT_MS, EDGE, ACK }, steps: [], runs: [] };
let worst = 0; // 0 pass, 3 open, 1 fail
const judged = (name, res) => {
  report.steps.push({ step: name, ...res, missing: res.missing.length, missingFirst: res.missing.slice(0, 3) });
  say(`  ${res.verdict === "pass" ? "PASS" : res.verdict === "fail" ? "FAIL" : "OPEN"} ${name}: ${res.present} of ${res.total} stored messages there under their own account${res.missing.length ? `, ${res.missing.length} missing` : ""}${res.undetermined.length ? `, ${res.undetermined.length} account(s) not determined` : ""}${res.foreign.length ? `, ${res.foreign.length} account(s) with a foreign answer` : ""}${res.why ? ` (${res.why})` : ""}`);
  worst = res.verdict === "fail" ? 1 : res.verdict === "open" && worst !== 1 ? 3 : worst;
};

/** N accounts, each with its sender; deposits; the setup cost of the recipients' first sign-in. */
async function setup (n) {
  const accounts = [];
  const signInRows = [];
  for (let i = 0; i < n; i++) {
    const id = await identity(), sender = await identity();
    const m = meter(); const t = now();
    let a; try { a = await signIn(id, m); } catch (e) { m.close(); throw new Error(`setup: account ${i} could not sign in: ${e?.message ?? e}`); }
    m.close(); const b = m.bytes();
    signInRows.push({ outcome: "sign-in", ms: Math.round(now() - t), endedAt: 0, out: b.out, in: b.in });
    accounts.push({ id, sender, med: a.mediator, token: a.accessToken, tokenEnds: a.accessExpiresAt, stored: new Set(), deposits: [] });
  }
  for (let i = 0; i < n; i += MAIL_EVERY || n + 1) await deposit(accounts[i], MAIL_PER);
  return { accounts, setupCost: summarize(signInRows, Infinity) };
}
/** `count` test messages of the account's sender to the account, over HTTP `/inbound` in the routed form. The
 *  id the mediator names as stored is kept only where it is the SHA-256 of the inner frame the probe built and
 *  the mediator names this account as its recipient. */
async function deposit (acct, count) {
  const m = meter();
  const a = await signIn(acct.sender, m);
  const peer = peerKeys(acct.id.did);
  for (let k = 0; k < count; k++) {
    const inner = await tspPack(rand(MSG_BYTES), acct.sender.did, acct.id.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: peer.encPub });
    const outer = await packRouted(inner.bytes, [acct.id.did], acct.sender.did, a.mediator.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: a.mediator.x25519Pub });
    const expected = sha(b64u(inner.bytes));
    let r, text;
    try { r = await m.fetch(`${restOf(a.mediator)}/inbound`, { method: "POST", headers: { authorization: `Bearer ${a.accessToken}`, "content-type": "application/octet-stream" }, body: outer.bytes }); text = await asText(r); } catch (e) { r = { status: 0 }; text = String(e?.message ?? e); }
    let named; try { named = JSON.parse(text)?.data?.Stored?.messages; } catch { /* not JSON */ }
    const mine = Array.isArray(named) ? named.find(([to, id]) => to === acct.id.did && id === expected) : undefined;
    if (mine) acct.stored.add(expected);
    acct.deposits.push({ k: k + 1, status: r.status, stored: Boolean(mine), frameBytes: inner.bytes.length, answer: mine ? "stored" : why(text) });
  }
  m.close();
}

async function presence (accounts) {
  const stored = new Map(), after = new Map();
  await Promise.all(accounts.map(async (acct, i) => {
    stored.set(i, acct.stored);
    const m = meter();
    try { const s = await session(acct, "full", m); after.set(i, { owner: sha(acct.id.did), answer: await fetchAll(s.med, s.token, m) }); } catch (e) { after.set(i, { owner: sha(acct.id.did), answer: { ok: false, why: String(e?.message ?? e) } }); }
    m.close();
  }));
  return judgePresence(stored, after);
}

/** The abort step: a child process looks over the socket and is killed ABORT_MS after the first frame that is a
 *  stored test message of the account it came for. What is returned is what was seen: the first such frame, the
 *  moment the kill was sent, and how the child ended (`exit` event: code, signal, time); `judgeAbort` decides
 *  whether that shows an abort. A child that ends on its own, or a give-up after 2 x CHECK_MS, shows none. */
async function abort (accounts) {
  const child = spawn(process.execPath, [new URL(import.meta.url).pathname], { env: { ...process.env, PICKUP_CHILD: "1" }, stdio: ["pipe", "pipe", "inherit"] });
  const hex = (u) => Buffer.from(u).toString("hex");
  const t0 = now();
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal, at: Math.round(now() - t0) })));
  child.stdin.end(JSON.stringify(accounts.map((a) => ({ did: a.id.did, kid: a.id.kid, x: hex(a.id.xSecret), xp: hex(a.id.xPublic), token: a.token, med: { ...a.med, x25519Pub: hex(a.med.x25519Pub) }, stored: [...a.stored] }))));
  let frames = 0, firstFrameAt = null, killSentAt = null, rest = "";
  child.stdout.on("data", (d) => {
    const lines = (rest + d).split("\n"); rest = lines.pop();
    for (const line of lines) {
      const m = /^frame (\d+) ([0-9a-f]{64})$/.exec(line);
      if (!m) continue;
      frames++;
      if (firstFrameAt === null && accounts[Number(m[1])]?.stored.has(m[2])) {
        firstFrameAt = Math.round(now() - t0);
        setTimeout(() => { killSentAt = Math.round(now() - t0); child.kill("SIGKILL"); }, ABORT_MS);
      }
    }
  });
  const give = setTimeout(() => child.kill("SIGKILL"), CHECK_MS * 2);   // a give-up, not the abort: killSentAt stays null
  const exit = await exited;
  clearTimeout(give);
  return { framesBeforeKill: frames, firstFrameAt, killSentAt, exit };
}

const fmt = (x) => (x === null || x === undefined ? "-" : String(x));
for (const n of COUNTS) {
  say(`── ${n} accounts ──`);
  const run = { accounts: n, passes: [] };
  report.runs.push(run);
  const { accounts, setupCost } = await setup(n);
  run.setup = { firstSignIn: setupCost, mailAccounts: accounts.filter((a) => a.deposits.length).length, deposited: accounts.reduce((s, a) => s + a.deposits.length, 0), stored: accounts.reduce((s, a) => s + a.stored.size, 0), frameBytes: accounts.find((a) => a.deposits.length)?.deposits[0].frameBytes ?? null, refused: accounts.flatMap((a) => a.deposits.filter((d) => !d.stored).map((d) => d.answer)).slice(0, 3) };
  say(`  setup: first sign-in per account median ${setupCost.medianMs} ms, p95 ${setupCost.p95Ms} ms, ${setupCost.perAccountOut} B out / ${setupCost.perAccountIn} B in; ${run.setup.stored} of ${run.setup.deposited} test messages stored for ${run.setup.mailAccounts} accounts (frame ${run.setup.frameBytes} B)`);
  if (run.setup.stored !== run.setup.deposited) { console.error(`live-pickup-cost-probe: setup: not every deposit was stored (${run.setup.refused.join("; ")})`); process.exit(2); }
  judged(`presence before looking (${n})`, await presence(accounts));
  if (ABORT_MS > 0) {
    run.abort = await abort(accounts);
    run.abort.judged = judgeAbort(run.abort, ABORT_MS);
    say(`  abort: the child was handed ${run.abort.framesBeforeKill} frame(s); first stored test message ${fmt(run.abort.firstFrameAt)} ms, kill sent ${fmt(run.abort.killSentAt)} ms, ended by ${run.abort.exit.signal ?? `code ${run.abort.exit.code}`} at ${run.abort.exit.at} ms after it started: ${run.abort.judged.observed ? "abort observed" : `abort not shown (${run.abort.judged.why})`}`);
    judged(`presence after the aborted look (${n})`, judgeAbortStep(run.abort.judged, await presence(accounts)));
  }
  const carried = { fetch: [], socket: [], status: [] };
  for (const method of METHODS) for (const auth of AUTHS) for (const par of PARALLEL) {
    const rows = await pass(method, accounts, auth, par);
    carried[method].push(new Map(rows.map((r) => [r.acct, r.carried])));
    const sum = summarize(rows, BUDGET_MS);
    const whyNot = [...new Set(rows.filter((r) => !["mail", "empty"].includes(r.outcome)).map((r) => r.why))].slice(0, 3);
    run.passes.push({ method, auth, parallel: par, ...sum, mailFound: rows.filter((r) => r.outcome === "mail").length, mailExpected: accounts.filter((a) => a.stored.size).length, whyNot });
  }
  judged(`presence after the matrix (${n})`, await presence(accounts));
  const storedBy = new Map(accounts.map((a, i) => [i, a.stored]));
  run.redelivery = Object.fromEntries(Object.entries(carried).filter(([, ps]) => ps.length).map(([k, ps]) => [k, tallyCarried(storedBy, ps)]));
  say("  method  auth   par  accounts  mail/expected  empty  mismatch  no-answer  in " + BUDGET_MS / 1000 + " s  pass ms  median ms  p95 ms  B out/in empty acct  B out/in mail acct");
  for (const p of run.passes) say(`  ${p.method.padEnd(7)} ${p.auth.padEnd(6)} ${String(p.parallel).padStart(3)}  ${String(p.accounts).padStart(8)}  ${`${p.mailFound}/${p.mailExpected}`.padStart(13)}  ${String(p.empty).padStart(5)}  ${String(p.mismatch).padStart(8)}  ${String(p["no-answer"] + p.foreign).padStart(9)}  ${String(p.inBudget).padStart(7)}  ${String(p.passMs).padStart(7)}  ${fmt(p.medianMs).padStart(9)}  ${fmt(p.p95Ms).padStart(6)}  ${`${fmt(p.emptyOut)}/${fmt(p.emptyIn)}`.padStart(19)}  ${`${fmt(p.mailOut)}/${fmt(p.mailIn)}`.padStart(18)}${p.whyNot.length ? `  (${p.whyNot.join("; ")})` : ""}`);
  for (const [k, r] of Object.entries(run.redelivery)) say(`  carried by ${k}: ${r.messages} stored message(s) over ${r.passes} passes; each seen in ${r.seenInPassesMin}–${r.seenInPassesMax} passes (in every pass: ${r.seenInEveryPass}, never: ${r.neverSeen}); ${r.transmissions} transmissions, ${r.repeatsWithinALook} repeated within a look, ${r.unknownTransmissions} unknown; ${r.bytes} B of message text`);
}

// ── the boundary: C messages of one sender to one account ───────────────────────────────────────────────────
for (const c of EDGE) {
  const acct = { id: await identity(), sender: await identity(), stored: new Set(), deposits: [] };
  const m = meter();
  const a = await signIn(acct.id, m); acct.med = a.mediator; acct.token = a.accessToken;
  m.close();
  await deposit(acct, c);
  const refused = acct.deposits.filter((d) => !d.stored);
  const fm = meter(); const all = await fetchAll(acct.med, acct.token, fm); fm.close();
  const f = judgeFetch(sha(acct.id.did), acct.stored, all);
  const st = await look("status", acct, "token", now());
  const so = await look("socket", acct, "token", now());
  const row = { count: c, stored: acct.stored.size, refused: refused.length, refusedFirstAt: refused[0]?.k ?? null, refusal: refused[0]?.answer ?? null, fetch: { outcome: f.outcome, own: f.own, why: f.why }, status: { outcome: st.outcome, named: st.own, why: st.why }, socket: { outcome: so.outcome, own: so.own, why: so.why } };
  (report.edge ??= []).push(row);
  const said = (x, what) => (["mail", "empty"].includes(x.outcome) ? `${x.own ?? x.named} ${what} (${x.outcome}: exactly the stored ones)` : `${x.outcome}${x.why ? ` (${x.why})` : ""}`);
  say(`  edge ${c}: ${row.stored} stored, ${row.refused} refused${row.refused ? ` (first: #${row.refusedFirstAt}, ${row.refusal})` : ""}; fetch (paged) ${said(row.fetch, "messages")}; status ${said(row.status, "named")}; socket ${said(row.socket, "frames")}`);
}

// ── a status-request on a socket, without and with live delivery: is it answered there? ─────────────────────
// Answered means a `status` for this account threaded to that request (judgeControl); a socket that failed is
// kept apart from a wait that ran out. With live delivery the request goes after the status of the change.
if (process.env.SOCKET_STATUS !== "0") {
  report.socketStatus = {};
  for (const live of [false, true]) {
    const acct = { id: await identity(), sender: await identity(), stored: new Set(), deposits: [] };
    const m = meter(); const a = await signIn(acct.id, m); acct.med = a.mediator; acct.token = a.accessToken; m.close();
    await deposit(acct, 1);
    const change = await toMediator(acct.id, acct.med, LIVE, { live_delivery: true });
    const q = await toMediator(acct.id, acct.med, STATUS_REQ, {});
    const replies = []; let connected = false, error = null, sentAt = null;
    const ws = new WebSocket(acct.med.wsEndpoint, [`bearer.${acct.token}`, "didcomm"]);
    const WAIT = 2000;
    await new Promise((resolve) => {
      const send = () => { ws.send(q.packed); sentAt = now(); setTimeout(resolve, WAIT); };
      ws.on("open", () => { connected = true; if (live) ws.send(change.packed); else send(); });
      ws.on("message", async (d) => {
        const t = String(d); if (isTspFrameText(t)) return;
        const msg = await fromMediator(acct.id, acct.med, t);
        if (live && sentAt === null && msg?.type === STATUS && msg.thid === change.id) return send();
        replies.push(msg);
      });
      ws.on("unexpected-response", (_q, res) => { error = `upgrade refused (${res.statusCode})`; resolve(); });
      ws.on("error", (e) => { error ??= String(e?.message ?? e); resolve(); });
      ws.on("close", () => { if (sentAt === null || now() - sentAt < WAIT) error ??= "socket closed"; resolve(); });
      setTimeout(() => { if (sentAt === null) { error ??= live ? "no status to the live-delivery-change within 10000 ms" : "not sent"; resolve(); } }, 10000);
    });
    ws.close();
    const r = judgeControl({ connected, error, replies }, q.id, acct.id.did, WAIT);
    report.socketStatus[live ? "withLiveDelivery" : "withoutLiveDelivery"] = { ...r, waitedMs: WAIT };
    say(`  a status-request on a socket ${live ? "with" : "without"} live delivery: ${r.state}${r.why ? ` (${r.why})` : ""}${r.other?.length ? ` (other messages: ${r.other.join(", ")})` : ""}`);
  }
}

if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(report, null, 2));
say(worst === 0 ? "PICKUP-COST PASS — every stored test message was still there after every look" : worst === 1 ? "PICKUP-COST FAIL — a stored test message was gone after a look (see the step above)" : "PICKUP-COST OPEN — a presence step could not be determined");
process.exit(worst);
