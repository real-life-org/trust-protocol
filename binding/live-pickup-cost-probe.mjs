#!/usr/bin/env node
// live-pickup-cost-probe.mjs — what it costs a device to look whether mail waits at the mediator, for N relationship
// accounts, over HTTP, without collecting it and without opening a TSP envelope; and whether the mail is still there
// afterwards. Against the LOCAL test mediator only (README, "A local test mediator").
//
// Every recipient account has its own identity, sign-in (ATM), token and connections, and its own sender, also a
// fresh identity. Nothing is shared towards the mediator.
//
// For each N in COUNTS: every account signs in once; the sender of every third account deposits two test messages
// over `/inbound`; all mail is fetched and compared; then every account is looked at by `fetch` (`/fetch`,
// `DoNotDelete`) and by `status` (a Message Pickup 3.0 `status-request` over `/inbound`), each with a full sign-in and
// with the account's token, 1, 8 and 32 at a time; then all mail is fetched and compared again.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=did:peer:2… node live-pickup-cost-probe.mjs
//   COUNTS=10,300   CHECK_MS=10000 (the deadline of a sign-in, a deposit, a look)   OUT=<file> (the JSON)
//
// Exit: 0 every test message was still in its own account; 1 one was not; 3 that is open; 2 bad settings, or the
// run broke off. Bytes are what the probe's TCP sockets wrote and read (HTTP included; no TCP/IP headers, no TLS).

import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { authenticateToMediator, pack as didcommPack, unpack as didcommUnpack, jwk } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, packRouted } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities, peerKeys } from "./vti-wire.mjs";
import { conclude, finish, openLog, readSettings, shuffled, summarize } from "./pickup-cost.mjs";
import { depositOne, each, firstSignIn, httpMeter, localMediator, look, readInbox } from "./pickup-cost-io.mjs";

const METHODS = ["fetch", "status"], AUTH = ["full", "token"], PARALLEL = [1, 8, 32];
const MAIL_EVERY = 3, MAIL_PER = 2, MSG_BYTES = 1100;

if (process.env.RLTP_LIVE_MEDIATOR !== "1") {
  console.log("live-pickup-cost-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against the local test mediator)");
  process.exit(0);
}
const stop = (e) => { console.error(`live-pickup-cost-probe: no verdict: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(2); };
process.on("unhandledRejection", stop); process.on("uncaughtException", stop);   // else exit 1, which reads as FAIL
const { settings: S, error } = readSettings(process.env);
if (error) stop(error);
await localMediator(S.MEDIATOR_DID);

const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const keyOf = (id) => ({ kid: id.kid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPublic) });
const wire = {
  sha, now: () => performance.now(), checkMs: S.CHECK_MS, meter: httpMeter,
  signIn: (id, fetch) => authenticateToMediator({ mediatorDid: S.MEDIATOR_DID, clientDid: id.did, clientX25519Private: id.xSecret, clientX25519Public: id.xPublic, fetch, netPolicy: { allowInsecure: true, allowPrivate: true } }),
  async toMediator (id, med, type, body) {
    const t = Math.floor(Date.now() / 1000);
    const message = { id: `urn:uuid:${randomUUID()}`, typ: "application/didcomm-plain+json", type, from: id.did, to: [med.did], created_time: t, expires_time: t + 300, return_route: "all", body };
    return { id: message.id, packed: await didcommPack({ message, sender: keyOf(id), recipient: { kid: med.kid, publicJwk: jwk.publicJwk("X25519", med.x25519Pub) } }) };
  },
  async fromMediator (id, med, text) {
    try { const u = await didcommUnpack(text, keyOf(id), { publicJwk: jwk.publicJwk("X25519", med.x25519Pub) }); return u.authenticated ? u.message : null; } catch { return null; }
  },
};
/** A fresh identity: a connection DID of a fresh root and carrier nonce at this mediator, as the app derives it. */
const identity = async () => (await deriveWireIdentities(rand(32), S.MEDIATOR_DID, rand(32))).conn;
/** `fn` with connections of its own, closed afterwards. */
const metered = async (fn) => { const m = httpMeter(); try { return await fn(m); } finally { m.close(); } };

/** A recipient, signed in once, and `count` test messages of a sender of its own in the routed form. */
async function account (io, key, count) {
  const id = await identity();
  const acct = { key, id, stored: new Set(), ...await metered((m) => firstSignIn(io, m, id, key)) };
  const sender = await identity(), peer = peerKeys(id.did);
  if (count) await metered(async (m) => {
    const s = await firstSignIn(io, m, sender);
    for (let k = 0; k < count; k++) {
      const inner = await tspPack(rand(MSG_BYTES), sender.did, id.did, { senderSigningKey: sender.edSecret, receiverEncryptionKey: peer.encPub });
      const outer = await packRouted(inner.bytes, [id.did], sender.did, s.med.did, { senderSigningKey: sender.edSecret, receiverEncryptionKey: s.med.x25519Pub });
      await depositOne(io, m, s, acct, { bytes: outer.bytes, expected: sha(Buffer.from(inner.bytes).toString("base64url")) });
    }
  });
  return acct;
}

const report = { probe: "live-pickup-cost-probe", date: new Date().toISOString(), node: process.version, settings: S, runs: [], conclusions: [] };
const ms = (x) => (x === null ? "-" : x.toFixed(1)), cost = (c) => (c.out === null ? "-" : `${ms(c.medianMs)} ms ${c.out}/${c.in}`);
for (const n of S.COUNTS) {
  console.log(`── ${n} accounts ──`);
  const io = { ...wire, log: openLog() }, accounts = [];
  for (let i = 0; i < n; i++) accounts.push(await account(io, String(i), i % MAIL_EVERY ? 0 : MAIL_PER));
  const run = { accounts: n, signIn: summarize(io.log.entries.filter((e) => e.kind === "signin")), passes: [], log: io.log.entries };
  report.runs.push(run);
  const check = async (step) => {
    await each(accounts, 8, (a) => readInbox(io, a, step));
    const c = { name: `${step} the looks (${n})`, ...conclude(io.log.entries, step, METHODS) };
    report.conclusions.push(c);
    console.log(`  ${c.verdict.toUpperCase()} ${c.name}: ${c.there} of ${c.stored} stored messages in their own accounts${c.why.length ? ` — ${c.why.slice(0, 3).join("; ")}` : ""}`);
  };
  await check("before");
  for (const method of METHODS) for (const auth of AUTH) for (const parallel of PARALLEL) {
    const rows = [];
    await each(shuffled(n, Math.random), parallel, async (i) => rows.push(await look(io, method, accounts[i], auth, parallel)));
    run.passes.push({ method, auth, parallel, ...summarize(rows), why: [...new Set(rows.map((r) => r.why).filter(Boolean))].slice(0, 3) });
  }
  await check("after");
  console.log(`  first sign-in: ${cost(run.signIn.all)} B (median, out/in)`);
  console.log("  method auth  par  mail empty mismatch no-answer foreign  pass ms  p95 ms  empty: median, B out/in   mail: median, B out/in");
  for (const p of run.passes) console.log(`  ${p.method.padEnd(6)} ${p.auth.padEnd(5)} ${String(p.parallel).padStart(3)}  ${String(p.mail).padStart(4)} ${String(p.empty).padStart(5)} ${String(p.mismatch).padStart(8)} ${String(p["no-answer"]).padStart(9)} ${String(p.foreign).padStart(7)}  ${String(p.passMs).padStart(7)}  ${ms(p.p95Ms).padStart(6)}  ${cost(p.ofEmpty).padEnd(23)}  ${cost(p.ofMail)}${p.why.length ? `  (${p.why.join(" | ")})` : ""}`);
}
const end = finish(report.conclusions);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ ...report, end }));
console.log(end.text);
process.exit(end.exit);
