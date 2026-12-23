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
// Every result has three ways out (pickup-cost.mjs): observed yes, observed no, or undetermined with every reason
// that applies. A deposit is stored or refused only by the mediator's answer, a look is mail or empty only where
// the mediator's complete answer matches exactly what was stored for that account, a step passes only on a fetch
// of every account that was read. Silence, a deadline or a failed connection is never a yes or a no. What runs on
// the wire is in pickup-cost-io.mjs, tested over a simulated mediator.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=... node live-pickup-cost-probe.mjs
//   COUNTS=10,300  PARALLEL=1,8,32  METHODS=fetch,socket,status  AUTH=full,token
//   MAIL_EVERY=3 MAIL_PER=2 MSG_BYTES=1100  BUDGET_MS=30000  CHECK_MS=10000 (deadline of one look)
//   ABORT_MS=200 (0: no abort step)  EDGE=99,100,101 (empty: none)  OUT=<file> (the JSON)
//   ACK=1  the counter-check: every look acknowledges what it found (`messages-received`, on the socket or
//          posted to `/inbound`). The presence step after the first look must then fail.
//
// Exit: 0 every judged step passed; 1 a judged step failed; 3 a judged step stayed open; 2 the setup could not be
// established (a sign-in or a deposit not shown to be stored) or the run broke off: no verdict.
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
import { judgeFetch, judgeAbort, judgeAbortStep, tallyCarried, summarize, shuffled, depositSummary, setupEstablished } from "./pickup-cost.mjs";
import { depositOne, fetchAll, firstSignIn, look, presence, watchAbort, socketControl } from "./pickup-cost-io.mjs";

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
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64u = (b) => Buffer.from(b).toString("base64url");
const sha = (s) => createHash("sha256").update(s).digest("hex");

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

/** A fresh identity: a connection DID of a fresh root and carrier nonce at this mediator, as the app derives it. */
async function identity () { return (await deriveWireIdentities(rand(32), MEDIATOR_DID, rand(32))).conn; }
async function signIn (id, m) {
  const a = await authenticateToMediator({ mediatorDid: MEDIATOR_DID, clientDid: id.did, clientX25519Private: id.xSecret, clientX25519Public: id.xPublic, fetch: m.fetch, netPolicy });
  assertLocal(a.mediator.restEndpoint); if (a.mediator.wsEndpoint) assertLocal(a.mediator.wsEndpoint);
  return a;
}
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
const io = { WebSocket, toMediator, fromMediator, isTsp: isTspFrameText, sha, signIn, meter, now, checkMs: CHECK_MS, abortMs: ABORT_MS, ack: ACK };

/** One pass over all accounts in a new order, `par` looks at a time. */
async function pass (method, accounts, auth, par) {
  const order = shuffled(accounts.length, Math.random);
  const rows = new Array(accounts.length);
  let next = 0; const t0 = now();
  await Promise.all(Array.from({ length: Math.min(par, accounts.length) }, async () => {
    while (next < order.length) { const i = order[next++]; rows[i] = { acct: i, ...(await look(io, method, accounts[i], auth, t0)) }; }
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
    await Promise.all(Array.from({ length: 8 }, async () => { while (next < accounts.length) { const i = next++; await look(io, "socket", accounts[i], "token", now(), (id) => process.stdout.write(`frame ${i} ${id}\n`)); } }));
    process.stdout.write("round\n");
  }
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────
const report = { probe: "live-pickup-cost-probe", date: new Date().toISOString(), host: { cpus: os.cpus().length, cpu: os.cpus()[0]?.model, node: process.version, platform: `${os.type()} ${os.release()}` }, settings: { COUNTS, PARALLEL, METHODS, AUTH: AUTHS, MAIL_EVERY, MAIL_PER, MSG_BYTES, BUDGET_MS, CHECK_MS, ABORT_MS, EDGE, ACK }, steps: [], runs: [] };
let worst = 0; // 0 pass, 3 open, 1 fail
const judged = (name, res) => {
  report.steps.push({ step: name, ...res, missing: res.missing.length, missingFirst: res.missing.slice(0, 3) });
  const reasons = [res.why, ...(res.reasons ?? [])].filter(Boolean);
  say(`  ${res.verdict === "pass" ? "PASS" : res.verdict === "fail" ? "FAIL" : "OPEN"} ${name}: ${res.present} of ${res.total} stored messages there under their own account${res.missing.length ? `, ${res.missing.length} missing` : ""}${res.undetermined.length ? `, ${res.undetermined.length} account(s) not determined` : ""}${res.foreign.length ? `, ${res.foreign.length} account(s) with a foreign answer` : ""}${reasons.length ? ` (${reasons.join("; ")})` : ""}`);
  worst = res.verdict === "fail" ? 1 : res.verdict === "open" && worst !== 1 ? 3 : worst;
};
/** No verdict: the setup was not established, or the run broke off. Exit 2 with the reason. */
const broken = (why) => { console.error(`live-pickup-cost-probe: no verdict: ${why}`); if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ ...report, broken: why }, null, 2)); process.exit(2); };

/** `count` test messages of the account's sender to the account, over HTTP `/inbound` in the routed form. Each
 *  deposit is stored, refused or undetermined, as the mediator's answer shows (readDeposit); only a stored one
 *  joins the account's stored ids. */
async function deposit (acct, count) {
  const m = meter();
  try {
    const a = await signIn(acct.sender, m);
    const peer = peerKeys(acct.id.did);
    for (let k = 0; k < count; k++) {
      const inner = await tspPack(rand(MSG_BYTES), acct.sender.did, acct.id.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: peer.encPub });
      const outer = await packRouted(inner.bytes, [acct.id.did], acct.sender.did, a.mediator.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: a.mediator.x25519Pub });
      const expected = sha(b64u(inner.bytes));
      const d = await depositOne(m, a, acct.id.did, { bytes: outer.bytes, expected });
      if (d.state === "stored") acct.stored.add(expected);
      acct.deposits.push({ k: k + 1, frameBytes: inner.bytes.length, ...d });
    }
  } catch (e) { acct.deposits.push({ k: null, state: "undetermined", why: `the sender's sign-in or packing failed (${String(e?.message ?? e).slice(0, 120)})` }); }
  m.close();
}

/** N accounts, each with its sender; deposits; the setup cost of the recipients' first sign-in. */
async function setup (n) {
  const accounts = [];
  const signInRows = [];
  for (let i = 0; i < n; i++) {
    const id = await identity(), sender = await identity();
    const s = await firstSignIn(io, id);
    if (!s.a) broken(`setup: the first sign-in of account ${i} was not shown to succeed (${s.why})`);
    signInRows.push(s.row);
    accounts.push({ id, sender, med: s.a.mediator, token: s.a.accessToken, stored: new Set(), deposits: [] });
  }
  for (let i = 0; i < n; i += MAIL_EVERY || n + 1) await deposit(accounts[i], MAIL_PER);
  return { accounts, setupCost: summarize(signInRows, Infinity) };
}

/** The abort step: a child process looks over the socket; watchAbort records, judgeAbort reads. */
async function abort (accounts) {
  const child = spawn(process.execPath, [new URL(import.meta.url).pathname], { env: { ...process.env, PICKUP_CHILD: "1" }, stdio: ["pipe", "pipe", "inherit"] });
  const hex = (u) => Buffer.from(u).toString("hex");
  return watchAbort(io, child, accounts, JSON.stringify(accounts.map((a) => ({ did: a.id.did, kid: a.id.kid, x: hex(a.id.xSecret), xp: hex(a.id.xPublic), token: a.token, med: { ...a.med, x25519Pub: hex(a.med.x25519Pub) }, stored: [...a.stored] }))));
}

// An error nothing caught would end the process with code 1, which reads as FAIL: it is no verdict.
process.on("unhandledRejection", (e) => broken(`an error nothing caught: ${String(e?.stack ?? e).slice(0, 300)}`));
process.on("uncaughtException", (e) => broken(`an error nothing caught: ${String(e?.stack ?? e).slice(0, 300)}`));
const fmt = (x) => (x === null || x === undefined ? "-" : String(x));
const reasonText = (r) => Object.entries(r ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
try {
  for (const n of COUNTS) {
    say(`── ${n} accounts ──`);
    const run = { accounts: n, passes: [] };
    report.runs.push(run);
    const { accounts, setupCost } = await setup(n);
    const dep = depositSummary(accounts);
    run.setup = { firstSignIn: setupCost, mailAccounts: accounts.filter((a) => a.deposits.length).length, ...dep, frameBytes: accounts.find((a) => a.deposits.length)?.deposits[0]?.frameBytes ?? null };
    say(`  setup: first sign-in per account median ${setupCost.medianMs} ms, p95 ${setupCost.p95Ms} ms, ${setupCost.perAccountOut} B out / ${setupCost.perAccountIn} B in; of ${dep.deposited} deposits ${dep.stored} stored, ${dep.refused} refused, ${dep.undetermined} undetermined, for ${run.setup.mailAccounts} accounts (frame ${run.setup.frameBytes} B)`);
    const est = setupEstablished(dep);
    if (!est.established) broken(`setup: ${est.why}`);
    judged(`presence before looking (${n})`, await presence(io, accounts));
    if (ABORT_MS > 0) {
      run.abort = await abort(accounts);
      run.abort.judged = judgeAbort(run.abort, ABORT_MS);
      const a = run.abort;
      say(`  abort: the child was handed ${a.framesBeforeKill} frame(s); first stored test message ${fmt(a.firstFrameAt)} ms, kill sent ${fmt(a.killSentAt)} ms${a.gaveUpAt != null ? `, given up ${a.gaveUpAt} ms` : ""}, ended by ${a.exit.signal ?? `code ${a.exit.code}`} at ${a.exit.at} ms after it started: abort ${a.judged.state}${a.judged.why ? ` (${a.judged.why})` : ""}`);
      judged(`presence after the aborted look (${n})`, judgeAbortStep(a.judged, await presence(io, accounts)));
    }
    const carried = { fetch: [], socket: [], status: [] };
    for (const method of METHODS) for (const auth of AUTHS) for (const par of PARALLEL) {
      const rows = await pass(method, accounts, auth, par);
      carried[method].push(new Map(rows.map((r) => [r.acct, { outcome: r.outcome, carried: r.carried }])));
      const sum = summarize(rows, BUDGET_MS);
      const whyNot = [...new Set(rows.filter((r) => !["mail", "empty"].includes(r.outcome)).map((r) => r.why))].slice(0, 3);
      run.passes.push({ method, auth, parallel: par, ...sum, mailFound: rows.filter((r) => r.outcome === "mail").length, mailExpected: accounts.filter((a) => a.stored.size).length, whyNot });
    }
    judged(`presence after the matrix (${n})`, await presence(io, accounts));
    const storedBy = new Map(accounts.map((a, i) => [i, a.stored]));
    run.redelivery = Object.fromEntries(Object.entries(carried).filter(([, ps]) => ps.length).map(([k, ps]) => [k, tallyCarried(storedBy, ps)]));
    say("  method  auth   par  accounts  mail/expected  empty  mismatch  no-answer  in " + BUDGET_MS / 1000 + " s  pass ms  median ms  p95 ms  B out/in empty acct  B out/in mail acct");
    for (const p of run.passes) say(`  ${p.method.padEnd(7)} ${p.auth.padEnd(6)} ${String(p.parallel).padStart(3)}  ${String(p.accounts).padStart(8)}  ${`${p.mailFound}/${p.mailExpected}`.padStart(13)}  ${String(p.empty).padStart(5)}  ${String(p.mismatch).padStart(8)}  ${String(p["no-answer"] + p.foreign).padStart(9)}  ${String(p.inBudget).padStart(7)}  ${String(p.passMs).padStart(7)}  ${fmt(p.medianMs).padStart(9)}  ${fmt(p.p95Ms).padStart(6)}  ${`${fmt(p.emptyOut)}/${fmt(p.emptyIn)}`.padStart(19)}  ${`${fmt(p.mailOut)}/${fmt(p.mailIn)}`.padStart(18)}${p["no-answer"] + p.foreign ? `  (reasons: ${reasonText(p.reasons)}; ${p.whyNot.join(" | ")})` : ""}`);
    for (const [k, r] of Object.entries(run.redelivery)) say(`  carried by ${k}: ${r.messages} stored message(s) over ${r.passes} passes; each seen in ${r.seenInPassesMin}–${r.seenInPassesMax} passes (in every pass: ${r.seenInEveryPass}); not seen in a complete look: ${r.notSeenInACompleteLook}, undetermined: ${r.undeterminedIdPasses} (id x pass); ${r.transmissions} transmissions, ${r.repeatsWithinALook} repeated within a look, ${r.unknownTransmissions} unknown; ${r.bytes} B of message text`);
  }

  // ── the boundary: C messages of one sender to one account ─────────────────────────────────────────────────
  for (const c of EDGE) {
    const acct = { id: await identity(), sender: await identity(), stored: new Set(), deposits: [] };
    const s = await firstSignIn(io, acct.id);
    if (!s.a) broken(`edge ${c}: the account's sign-in was not shown to succeed (${s.why})`);
    acct.med = s.a.mediator; acct.token = s.a.accessToken;
    await deposit(acct, c);
    const dep = depositSummary([acct]);
    const firstNot = acct.deposits.find((d) => d.state !== "stored");
    const fm = meter(); const all = await fetchAll(io, fm, acct.med, acct.token); fm.close();
    const f = judgeFetch(sha(acct.id.did), acct.stored, all);
    const st = await look(io, "status", acct, "token", now());
    const so = await look(io, "socket", acct, "token", now());
    const row = { count: c, ...dep, firstNotStored: firstNot ? { k: firstNot.k, state: firstNot.state, code: firstNot.code, httpStatus: firstNot.httpStatus, why: firstNot.why ?? firstNot.comment } : null, fetch: { outcome: f.outcome, own: f.own, why: f.why }, status: { outcome: st.outcome, named: st.own, why: st.why }, socket: { outcome: so.outcome, own: so.own, why: so.why } };
    (report.edge ??= []).push(row);
    const said = (x, what) => (["mail", "empty"].includes(x.outcome) ? `${x.own ?? x.named} ${what} (${x.outcome}: exactly the stored ones)` : `${x.outcome}${x.why ? ` (${x.why})` : ""}`);
    say(`  edge ${c}: ${dep.stored} stored, ${dep.refused} refused, ${dep.undetermined} undetermined${firstNot ? ` (first not stored: #${firstNot.k}, ${firstNot.state}${firstNot.code ? ` ${firstNot.code}, HTTP ${firstNot.httpStatus}` : ""}${firstNot.why ? `: ${firstNot.why}` : ""})` : ""}; fetch (paged) ${said(row.fetch, "messages")}; status ${said(row.status, "named")}; socket ${said(row.socket, "frames")}`);
  }

  // ── a status-request on a socket, without and with live delivery ──────────────────────────────────────────
  if (process.env.SOCKET_STATUS !== "0") {
    report.socketStatus = {};
    for (const live of [false, true]) {
      const acct = { id: await identity(), sender: await identity(), stored: new Set(), deposits: [] };
      const s = await firstSignIn(io, acct.id);
      if (!s.a) broken(`control: the account's sign-in was not shown to succeed (${s.why})`);
      acct.med = s.a.mediator; acct.token = s.a.accessToken;
      await deposit(acct, 1);
      const r = await socketControl(io, acct, live, 2000);
      report.socketStatus[live ? "withLiveDelivery" : "withoutLiveDelivery"] = r;
      say(`  a status-request on a socket ${live ? "with" : "without"} live delivery: ${r.state}${r.why ? ` (${r.why})` : ""}${r.other?.length ? ` (other messages: ${r.other.join(", ")})` : ""}`);
    }
  }
} catch (e) { broken(`the run broke off: ${String(e?.stack ?? e).slice(0, 300)}`); }

if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(report, null, 2));
say(worst === 0 ? "PICKUP-COST PASS — every stored test message was still there after every look" : worst === 1 ? "PICKUP-COST FAIL — a stored test message was gone after a look (see the step above)" : "PICKUP-COST OPEN — a presence step could not be determined");
process.exit(worst);
