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
//   abort     a child process looks over the socket (8 at a time) and is killed (SIGKILL) at least 200 ms after the
//             first frame that is a stored test message; then presence (judged) again.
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
//   control   a status-request on a socket without and with live delivery.
//
// What was sent, received and seen goes into a log, by account and with its time. Every conclusion is drawn from
// that log alone, in one place (`conclude` in pickup-cost-log.mjs), and names the entries it stands on; a check whose
// entries are missing is "not run", whatever the settings asked for. A single answer is read in pickup-cost.mjs; what
// runs on the wire is in pickup-cost-io.mjs, tested over a simulated mediator.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=... node live-pickup-cost-probe.mjs
//   MEDIATOR_DID    the did:peer:2 of the local test mediator; its endpoints are checked before anything is sent
//   COUNTS=10,300  PARALLEL=1,8,32  METHODS=fetch,socket,status  AUTH=full,token
//   MAIL_EVERY=3 MAIL_PER=2 MSG_BYTES=1100  BUDGET_MS=30000  EDGE=99,100,101 (empty: none)
//   CHECK_MS=10000  the deadline of one look, its sign-in included (elsewhere: of one request)
//   OUT=<file>      the JSON, the log included
//   ACK=child|fetch|socket  the counter-run: that one look acknowledges what it found (`messages-received`), and the
//          run ends with the presence check after it, which must then fail. With COUNTS only (default 10).
//
// Exit: 0 every judged check passed; 1 one failed (a counter-run: the loss it provokes was shown); 3 one is open or
// was not run (a counter-run: no loss shown); 2 bad settings, a setup not established, or the run broke off.
// Bytes are what this process's TCP sockets wrote and read (HTTP and WebSocket framing included; no TCP/IP
// headers, no TLS: the test mediator is plain HTTP). The mediator's side is not measured.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import { WebSocket } from "ws";
import { authenticateToMediator, pack as didcommPack, unpack as didcommUnpack, jwk, isTspFrameText } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, packRouted } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities, peerKeys } from "./vti-wire.mjs";
import { judgeFetch, tallyCarried, summarize, shuffled } from "./pickup-cost.mjs";
import { claimsOf, conclude, finish, lineOf, openLog, readSettings } from "./pickup-cost-log.mjs";
import { assertLocal, checkedFetch, depositOne, fetchAll, firstSignIn, httpMeter, localMediator, look, readInboxes, watchChild, socketControl } from "./pickup-cost-io.mjs";

const CHILD = process.env.PICKUP_CHILD === "1";
if (process.env.RLTP_LIVE_MEDIATOR !== "1") {
  console.log("live-pickup-cost-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against the local test mediator)");
  process.exit(0);
}
const { settings: S, error } = readSettings(process.env);
if (error) { console.error(`live-pickup-cost-probe: ${error}`); process.exit(2); }
const { MEDIATOR_DID, CHECK_MS, BUDGET_MS } = S;
try { await localMediator(MEDIATOR_DID); } catch (e) { console.error(`live-pickup-cost-probe: ${e?.message ?? e}`); process.exit(2); }
const netPolicy = { allowInsecure: true, allowPrivate: true };

const say = (...a) => { if (!CHILD) console.log(...a); };
const now = () => performance.now();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64u = (b) => Buffer.from(b).toString("base64url");
const sha = (s) => createHash("sha256").update(s).digest("hex");

/** A fresh identity: a connection DID of a fresh root and carrier nonce at this mediator, as the app derives it. */
async function identity () { return (await deriveWireIdentities(rand(32), MEDIATOR_DID, rand(32))).conn; }
async function signIn (id, m) {
  const a = await authenticateToMediator({ mediatorDid: MEDIATOR_DID, clientDid: id.did, clientX25519Private: id.xSecret, clientX25519Public: id.xPublic, fetch: checkedFetch(m), netPolicy });
  assertLocal(a.mediator.restEndpoint); assertLocal(a.mediator.wsEndpoint);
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
// the child's log goes to the parent, line by line: what came and what was acknowledged
const log = CHILD ? { add: (kind, f) => { if (kind === "frame" || kind === "ack") process.stdout.write(`${JSON.stringify({ kind, acct: f.acct, id: f.id })}\n`); return { kind, ...f }; } } : openLog(now);
const io = { WebSocket, toMediator, fromMediator, isTsp: isTspFrameText, sha, signIn, log, now, checkMs: CHECK_MS, abortMs: S.ABORT_MS, ack: CHILD ? S.ACK === "child" : S.ACK !== null, meter: (until) => httpMeter({ checkMs: CHECK_MS, now }, until) };

/** One pass over all accounts in a new order, `par` looks at a time: the entries of its looks. */
async function pass (method, group, accounts, auth, par) {
  const order = shuffled(accounts.length, Math.random);
  const rows = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(par, accounts.length) }, async () => {
    while (next < order.length) rows.push(await look(io, method, accounts[order[next++]], auth, "matrix", { group, parallel: par }));
  }));
  const from = Math.min(...rows.map((r) => r.startedAt));
  return rows.map((r) => ({ ...r, endedAt: Math.round(r.at - from) }));
}

// ── the child of the abort step ──────────────────────────────────────────────────────────────────────────────
if (CHILD) {
  const input = JSON.parse(await new Promise((r) => { let s = ""; process.stdin.on("data", (c) => (s += c)); process.stdin.on("end", () => r(s)); }));
  const hexTo = (h) => new Uint8Array(Buffer.from(h, "hex"));
  const accounts = input.map((a) => ({ key: a.key, id: { did: a.did, kid: a.kid, xSecret: hexTo(a.x), xPublic: hexTo(a.xp) }, token: a.token, med: { ...a.med, x25519Pub: hexTo(a.med.x25519Pub) }, stored: new Set(a.stored) }));
  for (;;) {
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => { while (next < accounts.length) await look(io, "socket", accounts[next++], "token", "abort"); }));
  }
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────
const report = { probe: "live-pickup-cost-probe", date: new Date().toISOString(), host: { cpus: os.cpus().length, cpu: os.cpus()[0]?.model, node: process.version, platform: `${os.type()} ${os.release()}` }, settings: S, conclusions: [], runs: [] };
const write = (more = {}) => { if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ ...report, ...more, log: log.entries })); };
/** No verdict: the setup was not established, or the run broke off. Exit 2 with the reason. */
const broken = (why) => { console.error(`live-pickup-cost-probe: no verdict: ${why}`); write({ broken: why }); process.exit(2); };
// An error nothing caught would end the process with code 1, which reads as FAIL: it is no verdict.
process.on("unhandledRejection", (e) => broken(`an error nothing caught: ${String(e?.stack ?? e).slice(0, 300)}`));
process.on("uncaughtException", (e) => broken(`an error nothing caught: ${String(e?.stack ?? e).slice(0, 300)}`));

const claims = claimsOf(S);
/** Draws a named conclusion from the log as it stands now, and says it. */
const said = (c) => { const r = conclude(log.entries, c); say(`  ${lineOf(log.entries, r)}`); return r; };
const claim = (group, step) => claims.judged.find((c) => c.group === group && c.step === step);

/** A recipient with its sender, signed in once. */
async function account (key) {
  const id = await identity(), sender = await identity();
  const s = await firstSignIn(io, id, key);
  if (!s.a) broken(`the first sign-in of ${key} was not shown to succeed (${s.why})`);
  return { key, id, sender, med: s.a.mediator, token: s.a.accessToken, stored: new Set() };
}
/** `count` test messages of the account's sender to the account, over HTTP `/inbound` in the routed form. */
async function deposit (acct, count) {
  const m = io.meter();
  try {
    const a = await signIn(acct.sender, m);
    const peer = peerKeys(acct.id.did);
    for (let k = 1; k <= count; k++) {
      const inner = await tspPack(rand(S.MSG_BYTES), acct.sender.did, acct.id.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: peer.encPub });
      const outer = await packRouted(inner.bytes, [acct.id.did], acct.sender.did, a.mediator.did, { senderSigningKey: acct.sender.edSecret, receiverEncryptionKey: a.mediator.x25519Pub });
      await depositOne(io, m, a, acct, k, { bytes: outer.bytes, expected: sha(b64u(inner.bytes)) });
    }
  } catch (e) { broken(`the deposits to ${acct.key} broke off (${String(e?.message ?? e).slice(0, 120)})`); } finally { m.close(); }
}
/** The child of the abort step, over all accounts of a group. */
async function child (group, accounts) {
  const c = spawn(process.execPath, [new URL(import.meta.url).pathname], { env: { ...process.env, PICKUP_CHILD: "1" }, stdio: ["pipe", "pipe", "inherit"] });
  const stop = () => c.kill("SIGKILL"); process.once("exit", stop);   // a run that breaks off leaves no child behind
  const hex = (u) => Buffer.from(u).toString("hex");
  await watchChild(io, c, group, "abort", accounts, JSON.stringify(accounts.map((a) => ({ key: a.key, did: a.id.did, kid: a.id.kid, x: hex(a.id.xSecret), xp: hex(a.id.xPublic), token: a.token, med: { ...a.med, x25519Pub: hex(a.med.x25519Pub) }, stored: [...a.stored] }))));
  process.off("exit", stop);
}

const fmt = (x) => (x === null || x === undefined ? "-" : String(x));
const reasonText = (r) => Object.entries(r ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
try {
  for (const n of S.COUNTS) {
    const group = String(n);
    say(`── ${n} accounts ──`);
    const run = { accounts: n, passes: [] };
    report.runs.push(run);
    const accounts = [];
    for (let i = 0; i < n; i++) accounts.push(await account(`${group}/${i}`));
    for (let i = 0; i < n; i += S.MAIL_EVERY) await deposit(accounts[i], S.MAIL_PER);
    const setup = said({ kind: "setup", name: `setup (${n})`, group });
    if (setup.verdict !== "pass") broken(`the setup is ${setup.verdict}: ${setup.why.join("; ")}`);
    const first = run.firstSignIn = summarize(log.entries.filter((e) => e.kind === "signin" && e.acct.startsWith(`${group}/`)), Infinity);
    say(`  first sign-in per account: median ${first.medianMs} ms, p95 ${first.p95Ms} ms, ${first.perAccountOut} B out / ${first.perAccountIn} B in`);
    await readInboxes(io, accounts, "before");
    said(claim(group, "before"));
    if (S.ACK === null || S.ACK === "child") {
      await child(group, accounts);
      await readInboxes(io, accounts, "abort");
      said(claim(group, "abort"));
    }
    if (S.ACK === "child") continue;
    const carried = { fetch: [], socket: [] };   // a status names no ids, so it shows neither "seen" nor "not seen"
    for (const method of S.METHODS) for (const auth of S.AUTH) for (const par of S.PARALLEL) {
      const rows = await pass(method, group, accounts, auth, par);
      carried[method]?.push(new Map(rows.map((r) => [r.acct, { outcome: r.outcome, carried: r.carried }])));
      const whyNot = [...new Set(rows.filter((r) => !["mail", "empty"].includes(r.outcome)).map((r) => r.why))].slice(0, 3);
      run.passes.push({ method, auth, parallel: par, ...summarize(rows, BUDGET_MS), mailExpected: accounts.filter((a) => a.stored.size).length, whyNot });
    }
    await readInboxes(io, accounts, "matrix");
    said(claim(group, "matrix"));
    run.redelivery = Object.fromEntries(Object.entries(carried).filter(([, ps]) => ps.length).map(([k, ps]) => [k, tallyCarried(new Map(accounts.map((a) => [a.key, a.stored])), ps)]));
    say("  the looks, each by its own answer (mail: the ids of exactly the stored messages; for status, which names no ids: as many as stored)");
    say("  method  auth   par  accounts  mail/expected  empty  mismatch  no-answer  foreign  in " + BUDGET_MS / 1000 + " s  pass ms  median ms  p95 ms  B out/in empty acct  B out/in mail acct");
    for (const p of run.passes) say(`  ${p.method.padEnd(7)} ${p.auth.padEnd(6)} ${String(p.parallel).padStart(3)}  ${String(p.accounts).padStart(8)}  ${`${p.mail}/${p.mailExpected}`.padStart(13)}  ${String(p.empty).padStart(5)}  ${String(p.mismatch).padStart(8)}  ${String(p["no-answer"]).padStart(9)}  ${String(p.foreign).padStart(7)}  ${String(p.inBudget).padStart(7)}  ${String(p.passMs).padStart(7)}  ${fmt(p.medianMs).padStart(9)}  ${fmt(p.p95Ms).padStart(6)}  ${`${fmt(p.emptyOut)}/${fmt(p.emptyIn)}`.padStart(19)}  ${`${fmt(p.mailOut)}/${fmt(p.mailIn)}`.padStart(18)}${p.whyNot.length ? `  (reasons: ${reasonText(p.reasons)}; ${p.whyNot.join(" | ")})` : ""}`);
    for (const [k, r] of Object.entries(run.redelivery)) say(`  carried by ${k}: ${r.messages} stored message(s) over ${r.passes} passes; each seen in ${r.seenInPassesMin}–${r.seenInPassesMax} passes (in every pass: ${r.seenInEveryPass}); not seen in a complete look: ${r.notSeenInACompleteLook}, undetermined: ${r.undeterminedIdPasses} (id x pass); ${r.transmissions} transmissions, ${r.repeatsWithinALook} repeated within a look, ${r.unknownTransmissions} unknown; ${r.bytes} B of message text`);
  }

  for (const c of claims.apart.filter((x) => x.kind === "boundary")) {
    const acct = await account(c.group);
    await deposit(acct, Number(c.group.split(" ")[1]));
    const m = io.meter(); let all; try { all = await fetchAll(io, m, acct.med, acct.token); } finally { m.close(); }
    const { ids: _ids, ...f } = judgeFetch(sha(acct.id.did), acct.stored, all);
    log.add("look", { acct: acct.key, step: "boundary", method: "fetch", ...f });
    await look(io, "status", acct, "token", "boundary");
    await look(io, "socket", acct, "token", "boundary");
    said(c);
  }
  for (const c of claims.apart.filter((x) => x.kind === "control")) {
    const acct = await account(c.group);
    await deposit(acct, 1);
    await socketControl(io, acct, c.live, c.waitMs);
    said(c);
  }
} catch (e) { broken(`the run broke off: ${String(e?.stack ?? e).slice(0, 300)}`); }

// the end is drawn from the whole log, for every check the run was to make
const judged = claims.judged.map((c) => conclude(log.entries, c));
report.conclusions = [...judged, ...claims.apart.map((c) => conclude(log.entries, c))];
const end = finish(judged);
report.end = end;
write();
say(end.text);
process.exit(end.exit);
