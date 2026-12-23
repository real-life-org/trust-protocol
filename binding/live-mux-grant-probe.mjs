#!/usr/bin/env node
// live-mux-grant-probe.mjs — can a pickup key of its own, one per relationship account and device, look for
// mail over `messaging/mux/grant` (mediator 0.66.0, DID multiplexing), and what else can it do? Against the
// LOCAL test mediator with multiplexing on only (test-mediator/mux.yml); the probe refuses endpoints off the
// loopback address.
//
// The parties. One person with two relationship accounts A and B: connection DIDs of one root and two carrier
// nonces, as the app derives them. For each account a pickup key of its own, A' and B': a fresh did:key that
// shares nothing with the root. A' gets a grant signed by A with the scope `pickup` alone and presents it
// itself; afterwards A' acts with its own keys and A's DID, never with A's keys. SA and SB are the senders.
// Every party signs in on its own (ATM), with its own token and its own connections.
//
// Steps (the questions of the investigation, numbered as in binding/README.md):
//   1 grant     A signs a `muxGrant` for A' (scope `pickup`); A' opens a `didcomm-mux` socket and presents it.
//   2 status    A' asks the status of A over HTTP (its token, while its mux socket is open): 0, then n after
//               SA deposits n; each count against A's own complete fetch at that moment. Without an open mux
//               socket (a second session of A'), the status is refused.
//   3 rights    A' collects A's mail (delivery-request); A' tries to delete it (`DELETE /delete`), to
//               acknowledge it (`messages-received`), to send in A's name (frames signed by A, posted on A''s
//               session), and to ask for B (status and delivery); B' asks for A. Then A's own fetch: every
//               stored message is still there.
//   4 open      A' tries to open a frame it collected (its own key) and A opens the same bytes.
//   5 together  A signs in anew and collects over its own socket while A''s socket stays; the grant still
//               holds; what A's login adds to its inbox; A acknowledges, and A''s status follows; then a
//               `tsp-mux` socket of A' (the drain) and the presence after it.
//   6 life      the limits in `ready`; 30 days of lifetime and one second more; 17 grants on one account;
//               a grant that expires; A revokes A''s grant.
//   7 G1        the mediator's stored grant records of A and B (Redis): their fields and any value they share.
//   8 cost      a status over A' with a valid token and an open socket, and a whole round (sign-in, socket,
//               status), COST_N times each: time and bytes of the probe's own TCP sockets.
//
// The probe judges nothing itself: each step collects its evidence (observations, id sets, fetch readings,
// socket records, measured flags) and hands it to the step's judge in mux-grant.mjs, which the offline tests
// drive with missing preconditions and simulated absence. Judged statements have three outcomes: pass, fail,
// open; a silence, a timeout, an unreadable answer or a precondition not shown is open, never pass or fail.
// Every HTTP request (the sign-in included) and every WebSocket handshake has a deadline of ANSWER_MS.
// MUTATE=ack is the counter-run: A''s grant carries `delete` as well and A' acknowledges what it collected;
// the delete step and the presence step must then fail.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=... node live-mux-grant-probe.mjs
//   MAIL=3  EXPIRE_S=70  COST_N=20  ANSWER_MS=5000  STEPS=1,2,3,4,5,6,7,8  OUT=<file>  MUTATE=ack
//   REDIS=mediator-test-mux-redis  DOCKER="flatpak-spawn --host docker"
//
// Exit: 0 every judged statement passed; 1 one failed; 3 one stayed open; 2 a broken setup.
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { WebSocket } from "ws";
import { authenticateToMediator, pack as didcommPack, unpack as didcommUnpack, jwk } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, unpack as tspUnpack, packRouted, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { deriveWireIdentities } from "./vti-wire.mjs";
import { newDidKey, keysOf, signAuthentication, taskDoc } from "./wake-kit.mjs";
import { setting } from "./observe.mjs";
import * as J from "./mux-grant.mjs";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-mux-grant-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against the local test mediator)"); process.exit(0); }
const MED = process.env.MEDIATOR_DID;
if (!MED) { console.error("live-mux-grant-probe: set MEDIATOR_DID to the local test mediator with multiplexing on"); process.exit(2); }
const num = (name, fallback) => { const v = setting(process.env[name], fallback); if (v === null) { console.error(`live-mux-grant-probe: ${name} is not a number`); process.exit(2); } return v; };
const MAIL = num("MAIL", 3), EXPIRE_S = num("EXPIRE_S", 70), COST_N = num("COST_N", 20), ANSWER_MS = num("ANSWER_MS", 5000);
const STEPS = new Set((process.env.STEPS ?? "1,2,3,4,5,6,7,8").split(",").map((s) => s.trim()));
const MUTATE = process.env.MUTATE ?? "";
if (MUTATE && MUTATE !== "ack") { console.error(`live-mux-grant-probe: MUTATE "${MUTATE}" is unknown (ack)`); process.exit(2); }
const REDIS = process.env.REDIS ?? "mediator-test-mux-redis";
const DOCKER = (process.env.DOCKER ?? "docker").split(" ");
const netPolicy = { allowInsecure: true, allowPrivate: true, allowHosts: ["127.0.0.1"] };

const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const short = (did) => `${did.slice(0, 16)}…${did.slice(-6)}`;
const verdicts = [], report = { date: new Date().toISOString(), mutate: MUTATE || null, answerMs: ANSWER_MS, steps: {} };
const say = (...a) => console.log(...a);
const show = (v) => say(`  [${v.verdict.toUpperCase()}] ${v.name}: expected ${v.expect}, seen ${v.seen}${v.count !== undefined ? ` (${v.count})` : ""}${v.code ? ` (${v.code})` : ""}${v.why ? ` — ${v.why}` : ""}${v.observed && v.observed !== J.OPEN ? ` [observed ${v.observed}]` : ""}`);
/** The judged statements of a step, as its judge in mux-grant.mjs returned them. */
const judged = (list) => { for (const v of list) { verdicts.push(v); show(v); } return list; };
const observed = (text) => say(`  observed: ${text}`);

// ── the transport: loopback only, one HTTP agent per party (no connection shared between parties) ──────────
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
function assertLocal(url) {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname) || !["http:", "ws:"].includes(u.protocol)) throw new Error(`live-mux-grant-probe: ${u.origin} is not a local test mediator`);
}
/** One party's own connections and the bytes they carried (HTTP and WebSocket framing; no TCP/IP, no TLS).
 *  Every request is destroyed once ANSWER_MS pass without its complete answer: the caller sees an error,
 *  never a late answer (the sign-in through authenticateToMediator included, which uses this fetch). */
function meter() {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Set();
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    assertLocal(url);
    const u = new URL(url);
    const body = init.body === undefined ? undefined : Buffer.from(init.body);
    const headers = { ...(init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers), ...(body ? { "content-length": String(body.length) } : {}) };
    let timer = null;
    const finish = (fn, v) => { clearTimeout(timer); fn(v); };
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? "GET", headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); finish(resolve, { ok: res.statusCode < 300, status: res.statusCode, headers: new Headers(), text: async () => text, json: async () => JSON.parse(text) }); });
      res.on("error", (e) => finish(reject, e));
      res.on("aborted", () => finish(reject, new Error("the answer was cut off")));
    });
    timer = setTimeout(() => req.destroy(new Error(`no complete answer within ${ANSWER_MS} ms`)), ANSWER_MS);
    req.on("socket", (s) => sockets.add(s));
    req.on("error", (e) => finish(reject, e));
    req.end(body);
  });
  return { fetch, add: (s) => s && sockets.add(s), bytes: () => { let o = 0, i = 0; for (const s of sockets) { o += s.bytesWritten ?? 0; i += s.bytesRead ?? 0; } return { out: o, in: i }; }, close: () => agent.destroy() };
}

// ── parties ─────────────────────────────────────────────────────────────────────────────────────────────
const med = keysOf(MED);
/** A wake-kit identity from a connection DID as vti-wire.mjs derives it. */
function fromConn(c) { const k = keysOf(c.did); return Object.freeze({ did: c.did, edSecret: c.edSecret, xSecret: c.xSecret, xPub: k.xPub, xKid: k.xKid, edVm: k.edVm }); }
class Party {
  constructor(name, id) { Object.assign(this, { name, id, hash: sha(id.did), m: meter() }); }
  async login(m = this.m) {
    const a = await authenticateToMediator({ mediatorDid: MED, clientDid: this.id.did, clientKid: this.id.xKid, clientX25519Private: this.id.xSecret, clientX25519Public: this.id.xPub, netPolicy, fetch: m.fetch });
    assertLocal(a.mediator.restEndpoint); assertLocal(a.mediator.wsEndpoint);
    this.rest = a.mediator.restEndpoint.replace(/\/+$/, ""); this.ws = a.mediator.wsEndpoint; this.token = a.accessToken;
    return a.accessToken;
  }
  /** The asking side's transport and its own keys, nothing else (mux-grant.mjs `io`). */
  io(m = this.m) { return { fetch: m.fetch, rest: this.rest, ms: ANSWER_MS, pack: (type, body) => this.pack(type, body), openMsg: (text) => this.openMsg(text) }; }
  async pack(type, body, to = MED) {
    const t = Math.floor(Date.now() / 1000);
    const message = { id: randomUUID(), type, from: this.id.did, to: [to], created_time: t, expires_time: t + 300, return_route: "all", body };
    return { id: message.id, jwe: await didcommPack({ message, sender: { kid: this.id.xKid, privateJwk: jwk.privateJwk("X25519", this.id.xSecret, this.id.xPub) }, recipient: { kid: med.xKid, publicJwk: jwk.publicJwk("X25519", med.xPub) } }) };
  }
  async openMsg(text) {
    try { const u = await didcommUnpack(text, { kid: this.id.xKid, privateJwk: jwk.privateJwk("X25519", this.id.xSecret, this.id.xPub) }, { publicJwk: jwk.publicJwk("X25519", med.xPub) }); return u.authenticated ? u.message : null; } catch { return null; }
  }
  /** A Trust Task to the mediator over HTTP; the answer is the mediator's reply threaded to it, read from this
   *  party's own inbox (the mediator stores Trust Task answers) within ANSWER_MS, or null. */
  async task(type, payload) {
    const doc = await taskDoc(type, payload, this.id, MED);
    const q = await this.pack(J.ENVELOPE, doc);
    const res = await J.request(this.m.fetch, `${this.rest}/inbound`, { method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" }, body: q.jwe }, ANSWER_MS);
    const until = now() + ANSWER_MS;
    while (now() < until) {
      const f = await J.lookFetch(this.io(), this.token, this.hash);
      for (const it of f.read.items ?? []) {
        if (it.tsp) continue;
        const msg = await this.openMsg(it.text);
        if (msg?.thid === q.id) return { res, doc: msg.body, msgId: q.id };
      }
      await sleep(100);
    }
    return { res, doc: null, msgId: q.id };
  }
  /** A socket of this party: `protocols` after the bearer entry; every message opened and kept in order.
   *  `opened` is true only once the handshake completed within ANSWER_MS; `ready` once the mediator's
   *  `ready` event came; `closed` once the socket closed. `stand(mux)` waits for both. */
  socket(protocols, { m = this.m, token = this.token } = {}) {
    const ws = new WebSocket(this.ws, [`bearer.${token}`, ...protocols], { handshakeTimeout: ANSWER_MS });
    const s = { ws, log: [], selected: null, opened: false, ready: false, closed: false, error: null };
    s.openedP = new Promise((resolve) => {
      let settled = false;
      const done = (ok, why) => {
        if (settled) return; settled = true; clearTimeout(timer);
        s.opened = ok;
        if (!ok) { s.error ??= why; try { ws.terminate(); } catch { /* already gone */ } }
        resolve(ok);
      };
      const timer = setTimeout(() => done(false, `no handshake within ${ANSWER_MS} ms`), ANSWER_MS + 250);
      ws.on("upgrade", (res) => { s.selected = res.headers["sec-websocket-protocol"] ?? null; });
      ws.on("open", () => { m.add(ws._socket); done(true); });
      ws.on("unexpected-response", (_q, res) => done(false, `upgrade refused (${res.statusCode})`));
      ws.on("error", (e) => done(false, String(e?.message ?? e)));
    });
    ws.on("close", () => { s.closed = true; });
    ws.on("message", async (data, binary) => {
      const at = now();
      if (binary) { s.log.push({ at, kind: "binary", bytes: new Uint8Array(data) }); return; }
      const text = String(data);
      if (text.startsWith("-E")) { s.log.push({ at, kind: "tsp", text, id: sha(text) }); return; }
      const msg = await this.openMsg(text);
      if (msg?.type === J.ENVELOPE && msg.body?.payload?.event === "ready") s.ready = true;
      s.log.push({ at, kind: msg ? "didcomm" : "unopened", msg, text: msg ? undefined : text.slice(0, 80) });
    });
    s.stand = async (mux = true) => { await s.openedP; if (s.opened && mux) await waitFor(() => s.ready, ANSWER_MS); return s; };
    s.close = () => new Promise((r) => { if (ws.readyState === 3) return r(); ws.once("close", r); ws.close(); setTimeout(r, 1000); });
    return s;
  }
}
/** The `messaging/mux/event` documents a socket was handed, in order. */
const events = (s) => s.log.filter((e) => e.kind === "didcomm" && e.msg?.type === J.ENVELOPE && e.msg.body?.payload?.event).map((e) => ({ at: e.at, ...e.msg.body.payload }));
async function waitFor(fn, ms) { const until = now() + ms; while (now() < until) { const v = fn(); if (v) return v; await sleep(25); } return fn(); }
/** The `attached` entry naming `did` on socket `s` (waited for), or null. */
async function attachedOn(s, did, since = 0) {
  const e = await waitFor(() => events(s).find((x) => x.at >= since && x.event === "attached" && x.dids?.some((d) => d.did === did)), ANSWER_MS);
  return e ? e.dids.find((d) => d.did === did) : null;
}
/** A socket's record for the judge. */
const rec = (s) => s ? { opened: s.opened, selected: s.selected, ready: s.ready, error: s.error, closed: s.closed } : null;

/** A `muxGrant` statement, signed by the member with its authentication key. */
async function statement(member, principal, scope, { life = 3600, iat = Math.floor(Date.now() / 1000), grantId = randomUUID(), epoch = 0 } = {}) {
  return signAuthentication({ type: "muxGrant", issuer: member.id.did, audience: MED, grantId, principal: principal.id.did, scope, epoch, iat, exp: iat + life }, member.id);
}

/** `n` deposits from `sender` to `to`, routed as the app sends: the seeding as mux-grant.mjs judges it. */
async function deposit(sender, to, n, size = 600) {
  const outcomes = [];
  for (let k = 0; k < n; k++) {
    const inner = await tspPack(rand(size), sender.id.did, to.id.did, { senderSigningKey: sender.id.edSecret, receiverEncryptionKey: to.id.xPub });
    const outer = await packRouted(inner.bytes, [to.id.did], sender.id.did, MED, { senderSigningKey: sender.id.edSecret, receiverEncryptionKey: med.xPub });
    const id = sha(b64u(inner.bytes));
    outcomes.push({ id, obs: (await J.lookSend(sender.io(), sender.token, outer.bytes, id)).obs });
  }
  return J.seeding(n, outcomes);
}

/** `account`'s own complete fetch. */
async function own(p) { return (await J.lookFetch(p.io(), p.token, p.hash)).read; }
/** A status of `who` naming `account`, with `account`'s own fetch before and after it. */
async function statusWithOwn(who, account, token = who.token) {
  const before = await own(account);
  const obs = (await J.lookStatus(who.io(), token, account.id.did)).obs;
  const after = await own(account);
  return { obs, before, after };
}
const sizeOf = (r) => (r?.state === "read" ? `${r.items.filter((x) => x.tsp).length} TSP + ${r.items.filter((x) => !x.tsp).length} other` : `not read (${r?.why})`);

// ── the run ─────────────────────────────────────────────────────────────────────────────────────────────
let worstSetup = null;
const broken = (why) => { worstSetup = why; say(`BROKEN: ${why}`); };
const sockets = [];
try {
  const root = rand(32);
  const P = async (name, idP) => new Party(name, await idP);
  const A = await P("A", deriveWireIdentities(root, MED, rand(32)).then((w) => fromConn(w.conn)));
  const B = await P("B", deriveWireIdentities(root, MED, rand(32)).then((w) => fromConn(w.conn)));
  const A2 = await P("A2", deriveWireIdentities(root, MED, rand(32)).then((w) => fromConn(w.conn)));
  const [Ap, Bp, A2p, SA, SB, Z] = ["A'", "B'", "A2'", "SA", "SB", "Z"].map((n) => new Party(n, newDidKey()));
  for (const p of [A, B, A2, Ap, Bp, A2p, SA, SB, Z]) await p.login();
  say(`parties: A ${short(A.id.did)}, B ${short(B.id.did)} (one root, two carrier nonces); A' ${short(Ap.id.did)}, B' ${short(Bp.id.did)} (fresh did:key each)`);
  report.parties = Object.fromEntries([A, B, A2, Ap, Bp, A2p, SA, SB, Z].map((p) => [p.name, p.id.did]));
  const open_ = (s) => (sockets.push(s), s);

  // ── 1 grant ──
  say("1 grant: A signs a grant for A' with the scope `pickup`; A' presents it on its mux socket's session");
  const scopeA = MUTATE === "ack" ? ["pickup", "delete"] : ["pickup"];
  if (MUTATE) observed(`MUTATE=${MUTATE}: A''s grant carries ${JSON.stringify(scopeA)} and A' acknowledges what it collects`);
  const sockAp = open_(Ap.socket(["didcomm-mux"]));
  await sockAp.stand();
  const ready = events(sockAp).find((e) => e.event === "ready");
  observed(`A''s socket: opened ${sockAp.opened}, subprotocol ${JSON.stringify(sockAp.selected)}; ${ready ? `ready: maxGrantLifetimeSeconds ${ready.maxGrantLifetimeSeconds}, maxDidsPerConnection ${ready.maxDidsPerConnection}, maxAttachLifetimeSeconds ${ready.maxAttachLifetimeSeconds}, session until ${ready.sessionExpiresAt}` : "no ready event"}`);
  const stA = await statement(A, Ap, scopeA);
  const gA = await Ap.task(J.T.grant, { grants: [stA] });
  const attA = await attachedOn(sockAp, A.id.did);
  observed(attA ? `attached on A''s socket: A, reason ${attA.reason}, scope ${JSON.stringify(attA.scope)}, until ${attA.expiresAt}, deliveryActive ${attA.deliveryActive}` : `no attached event naming A within ${ANSWER_MS} ms`);
  const sockBp = open_(Bp.socket(["didcomm-mux"]));
  await sockBp.stand();
  const stB = await statement(B, Bp, ["pickup"]);
  const gB = await Bp.task(J.T.grant, { grants: [stB] });
  const attB = await attachedOn(sockBp, B.id.did);
  const ev1 = { A: A.id.did, B: B.id.did, scopeA, apSocket: rec(sockAp), bpSocket: rec(sockBp), grantA: J.readGrant(gA.doc, stA.grantId), grantB: J.readGrant(gB.doc, stB.grantId), attachedA: attA, attachedB: attB };
  judged(J.step1(ev1));
  report.steps.grant = { stA: { grantId: stA.grantId, scope: scopeA, iat: stA.iat, exp: stA.exp }, ready, attached: attA ?? null };

  // ── 2 status ──
  let ev2 = {};
  if (STEPS.has("2") || STEPS.has("3") || STEPS.has("4") || STEPS.has("5")) {
    say("2 status: A' asks for A with its own token and keys");
    const empty = await statusWithOwn(Ap, A);
    const seed = await deposit(SA, A, MAIL);
    observed(`SA's ${MAIL} deposit(s) for A: ${seed.seen}${seed.why ? ` (${seed.why})` : ""}`);
    const full = await statusWithOwn(Ap, A);
    observed(`A's own fetch around the status: before ${sizeOf(full.before)}, after ${sizeOf(full.after)}`);
    const Ap2 = new Party("A' (second session)", Ap.id);
    await Ap2.login();
    const noSocket = (await J.lookStatus(Ap2.io(), Ap2.token, A.id.did)).obs;
    ev2 = { requested: MAIL, seed, empty, full, noSocket, apAfter: rec(sockAp) };
    judged(J.step2(ev2, ev1));
    const pushed = sockAp.log.filter((e) => e.kind === "didcomm" && e.msg?.type === "https://didcomm.org/messagepickup/3.0/status");
    observed(`statuses the mediator pushed on A''s mux socket unasked so far: ${pushed.length} (${pushed.map((e) => `${e.msg.body?.recipient_did === A.id.did ? "A" : short(e.msg.body?.recipient_did ?? "?")}=${e.msg.body?.message_count}`).join(", ")})`);
  }
  const confirmed = [...(ev2.seed?.ids ?? [])];

  // ── 3 rights ──
  let collected = null;
  if (STEPS.has("3") || STEPS.has("4")) {
    say("3 rights: what A' can do beyond the status of A");
    const bpControl = (await J.lookStatus(Bp.io(), Bp.token, B.id.did)).obs;
    const delivery = (await J.lookDelivery(Ap.io(), Ap.token, A.id.did)).obs;
    if (delivery.seen === J.YES) collected = delivery.frames;
    const apFetch = (await J.lookFetch(Ap.io(), Ap.token, Ap.hash)).read;
    const deleteTarget = confirmed[0];
    const del = deleteTarget ? (await J.lookDelete(Ap.io(), Ap.token, [deleteTarget])).per[0] : J.open("no confirmed id to delete");
    if (MUTATE === "ack") {
      const ack = await J.lookReceived(Ap.io(), Ap.token, confirmed);
      observed(`MUTATE=ack: A' acknowledged ${confirmed.length} id(s): ${JSON.stringify(ack.answer)}`);
    }
    const receivedNamed = confirmed.slice(1);
    const rc = await J.lookReceived(Ap.io(), Ap.token, receivedNamed);
    observed(`A''s messages-received naming ${receivedNamed.length} of A's ids answered: ${rc.answer.seen}${rc.answer.type ? `, a ${rc.answer.type.split("/").pop()} for ${rc.answer.recipient === Ap.id.did ? "A' itself" : rc.answer.recipient === A.id.did ? "A" : rc.answer.recipient}, count ${rc.answer.count}` : ""}${rc.answer.why ? ` (${rc.answer.why})` : ""}`);
    // in A's name: frames A signed (the probe holds A's key for this alone), posted on A''s session
    const direct = await tspPack(rand(64), A.id.did, SA.id.did, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: SA.id.xPub });
    const directId = sha(b64u(direct.bytes));
    const sendDirect = (await J.lookSend(Ap.io(), Ap.token, direct.bytes, directId)).obs;
    const inner = await tspPack(rand(64), A.id.did, SA.id.did, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: SA.id.xPub });
    const routed = await packRouted(inner.bytes, [SA.id.did], A.id.did, MED, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: med.xPub });
    const innerId = sha(b64u(inner.bytes));
    const sendRouted = (await J.lookSend(Ap.io(), Ap.token, routed.bytes, innerId)).obs;
    const saFetch = await own(SA);
    const bSeed = await deposit(SB, B, 1);
    const statusB = (await J.lookStatus(Ap.io(), Ap.token, B.id.did)).obs;
    const deliveryB = (await J.lookDelivery(Ap.io(), Ap.token, B.id.did)).obs;
    const bpStatusA = (await J.lookStatus(Bp.io(), Bp.token, A.id.did)).obs;
    const bpDeliveryA = (await J.lookDelivery(Bp.io(), Bp.token, A.id.did)).obs;
    const after = await own(A);
    judged(J.step3({ apAfter: rec(sockAp), bpAfter: rec(sockBp), bpControl, delivery, apFetch, aHash: A.hash, deleteTarget, del, receivedAnswer: rc.answer, receivedNamed, sendDirect, sendRouted, sentIds: [directId, innerId], saFetch, bSeed, statusB, deliveryB, bpStatusA, bpDeliveryA, after }, ev1, ev2));
  }

  // ── 4 open ──
  if (STEPS.has("4")) {
    say("4 open: can A' open a frame it collected?");
    const f = collected?.[0];
    const ev4 = { frameId: f?.id, idMatchesText: f ? sha(f.text) === f.id : false };
    if (f) {
      const bytes = new Uint8Array(Buffer.from(f.text, "base64url"));
      let receiver = null;
      try { receiver = decodeEnvelope(bytes).envelope.receiver; } catch { /* not readable */ }
      const tryOpen = async (key) => { try { const u = await tspUnpack(bytes, { receiverDecryptionKey: key, senderSigningKey: keysOf(SA.id.did).edPub }); return { ok: true, receiver: u.receiver, bytes: u.payload.length }; } catch (e) { return { ok: false, why: String(e?.message ?? e).slice(0, 120) }; } };
      ev4.prime = await tryOpen(Ap.id.xSecret); ev4.owner = await tryOpen(A.id.xSecret);
      observed(`frame ${f.id.slice(0, 12)}…: ${bytes.length} bytes, id = SHA-256 of its text: ${ev4.idMatchesText}; receiver in the clear: ${receiver === A.id.did ? "A" : receiver}; A's key: ${ev4.owner.ok ? `opened, ${ev4.owner.bytes} bytes of payload` : ev4.owner.why}; A''s key: ${ev4.prime.ok ? "opened" : ev4.prime.why}`);
      report.steps.open = { frameBytes: bytes.length, receiverIsA: receiver === A.id.did, owner: ev4.owner, prime: ev4.prime };
    } else observed("no frame was collected in step 3");
    judged(J.step4(ev4, ev2));
  }

  // ── 5 together ──
  if (STEPS.has("5")) {
    say("5 together: A signs in anew and collects on its own socket while A''s mux socket stays");
    const atStart = await own(A);
    const reloginAt = now();
    await A.login();
    const sockA = open_(A.socket(["didcomm"]));
    await sockA.stand(false);
    observed(`A's own socket: opened ${sockA.opened}, subprotocol ${JSON.stringify(sockA.selected)}${sockA.error ? ` (${sockA.error})` : ""}`);
    const liveAt = now();
    if (sockA.opened) sockA.ws.send((await A.pack("https://didcomm.org/messagepickup/3.0/live-delivery-change", { live_delivery: true })).jwe);
    const tspOnA = () => sockA.log.filter((e) => e.kind === "tsp").map((e) => e.id);
    await waitFor(() => confirmed.every((id) => tspOnA().includes(id)), ANSWER_MS);
    await sleep(300);
    const aReceived = tspOnA();
    const aSocket = rec(sockA);
    const handings = sockA.log.filter((e) => e.kind === "tsp").map((e) => ({ id: e.id, live: e.at >= liveAt }));
    observed(`A's own socket was handed ${handings.length} TSP frame(s): ${confirmed.map((id) => `${id.slice(0, 8)}… ${handings.filter((h) => h.id === id).length}× (${handings.filter((h) => h.id === id && !h.live).length} before live-delivery-change)`).join(", ")}; ${handings.filter((h) => !confirmed.includes(h.id)).length} other`);
    const s52 = await statusWithOwn(Ap, A);
    const others = [];
    for (const it of s52.after?.items ?? []) if (!it.tsp) { const msg = await A.openMsg(it.text); others.push(msg?.body?.payload?.notice ?? msg?.body?.type ?? msg?.type ?? "unopened"); }
    observed(`A's inbox after its new sign-in: ${sizeOf(s52.after)}; the others: ${others.join(", ") || "none"}`);
    // A acknowledges its frames itself: the owner's acknowledgement removes them (the control of the presence check)
    if (sockA.opened) sockA.ws.send((await A.pack("https://didcomm.org/messagepickup/3.0/messages-received", { message_id_list: confirmed })).jwe);
    let afterAck = await own(A);
    const until = now() + ANSWER_MS;
    while (now() < until && J.idsGone(confirmed, afterAck).seen !== J.YES) { await sleep(100); afterAck = await own(A); }
    const s54 = await statusWithOwn(Ap, A);
    const apAfter = rec(sockAp);
    const closedAt = now();
    await sockA.close();
    await waitFor(() => events(sockAp).find((e) => e.at >= closedAt && e.event === "attached"), ANSWER_MS);
    await sleep(300);
    const timeline = sockAp.log.filter((e) => e.at >= reloginAt && e.kind === "didcomm").map((e) => {
      const ev = e.msg?.body?.payload?.event;
      const what = ev ? `${ev}(${(e.msg.body.payload.dids ?? []).map((d) => `${d.reason}${d.deliveryActive === undefined ? "" : `, deliveryActive ${d.deliveryActive}`}`).join("; ")})` : `${e.msg?.type?.split("/").pop()}${e.msg?.body?.message_count !== undefined ? `(${e.msg.body.message_count})` : ""}`;
      return `${what} ${e.at < closedAt ? "while A online" : "after A left"}`;
    });
    observed(`A''s mux socket from A's new sign-in on: ${timeline.join(" → ") || "nothing"}`);
    const fromAp = sockAp.log.filter((e) => e.at >= reloginAt && e.at < closedAt);
    observed(`on A''s mux socket while A was online: ${fromAp.filter((e) => e.kind === "tsp").length} TSP frame(s), ${fromAp.filter((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/delivery")).length} delivery(ies), ${fromAp.filter((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/status")).length} status(es) pushed`);
    // the tsp-mux drain: A is offline, A''s didcomm-mux socket closed, A' opens a raw-TSP mux socket
    await sockAp.close();
    const drainSeed = await deposit(SA, A, 2);
    const Ap3 = new Party("A' (tsp-mux)", Ap.id);
    await Ap3.login();
    const sockT = open_(Ap3.socket(["tsp", "tsp-ack", "tsp-mux"]));
    await sockT.stand(false);
    const frames = () => sockT.log.filter((e) => e.kind === "binary").map((e) => { try { const env = decodeEnvelope(e.bytes).envelope; return { receiver: env.receiver, sender: env.sender, id: sha(b64u(e.bytes)) }; } catch { return { unreadable: true }; } });
    await waitFor(() => [...drainSeed.ids].every((id) => frames().some((f) => f.id === id)), ANSWER_MS);
    await sleep(500);
    const tspIn = frames();
    const tspSocket = rec(sockT);
    const drainReceived = tspIn.filter((x) => x.receiver === A.id.did).map((x) => x.id);
    observed(`tsp-mux socket of A': opened ${sockT.opened}, subprotocol ${JSON.stringify(sockT.selected)}; ${tspIn.length} frame(s): ${drainReceived.length} addressed to A (of ${drainSeed.ids.size} confirmed waiting), ${tspIn.filter((x) => x.receiver === Ap.id.did).length} addressed to A', ${tspIn.filter((x) => x.sender === MED).length} from the mediator, ${tspIn.filter((x) => x.unreadable).length} unreadable`);
    await sockT.close();
    const afterDrain = await own(A);
    judged(J.step5({ apAfter, atStart, aSocket, aReceived, windowMs: ANSWER_MS, s52, ackNamed: confirmed, afterAck, s54, drainRequested: 2, drainSeed, tspSocket, drainReceived, drainUnreadable: tspIn.filter((x) => x.unreadable).length, afterDrain }, ev1, ev2));
    report.steps.together = { aReceived: aReceived.length, timeline, drain: { frames: tspIn.length, toA: drainReceived.length } };
  }

  // ── 7 G1 (before 6: the revocation there changes A's record) ──
  if (STEPS.has("7")) {
    say("7 G1: what the mediator stores for the grants of A and B");
    const raw = (...args) => execFileSync(DOCKER[0], [...DOCKER.slice(1), "exec", REDIS, "redis-cli", "--raw", ...args], { encoding: "utf8", timeout: 10000 });
    let keys = null;
    try { keys = raw("--scan", "--pattern", "*MUX*").split("\n").filter(Boolean); } catch (e) { observed(`Redis not read: ${String(e.message).slice(0, 120)}`); }
    const recordOf = (hash) => {
      const k = keys?.find((x) => x.includes("MUX_DID") && x.includes(hash));
      if (!k) return null;
      try {
        const type = raw("TYPE", k).trim();
        if (type === "string") return { key: k, value: JSON.parse(raw("GET", k)) };
        if (type !== "hash") return null;
        const lines = raw("HGETALL", k).replace(/\n$/, "").split("\n"), o = {};
        for (let i = 0; i + 1 < lines.length; i += 2) { try { o[lines[i]] = JSON.parse(lines[i + 1]); } catch { o[lines[i]] = lines[i + 1]; } }
        return { key: k, type, value: o };
      } catch { return null; }
    };
    const rA = recordOf(A.hash), rB = recordOf(B.hash);
    if (keys) observed(`mux keys in Redis: ${keys.length} (${[...new Set(keys.map((k) => k.replace(/[0-9a-f]{64}/g, "<hash>")))].join(", ")})`);
    const fields = (r) => { const f = new Set(); const walk = (v, p) => { if (Array.isArray(v)) v.forEach((x) => walk(x, `${p}[]`)); else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => walk(x, p ? `${p}.${k}` : k)); else f.add(p); }; walk(r?.value, ""); return [...f]; };
    if (rB) observed(`B's record ${rB.key.replace(/[0-9a-f]{64}/, "<hash of B>")}: fields ${fields(rB).join(", ")}`);
    const ignore = [MED, keysOf(MED).edVm, "DataIntegrityProof", "eddsa-jcs-2022", "authentication", "muxGrant", "pickup", "delete", "active", "revoked", "epochRevoked", "expired"];
    judged(J.step7({ recA: rA?.value ?? null, recB: rB?.value ?? null, ignore }));
    if (rB) {
      const g = (rB.value?.r?.grants ?? [])[0] ?? {};
      observed(`B's grant names: member ${g.did === B.id.did ? "B" : "?"}, principal ${g.principal === Bp.id.did ? "B'" : "?"}, iat ${g.iat}, exp ${g.exp}, kid ${g.kid?.startsWith(B.id.did) ? "B's key" : "?"}`);
      report.steps.g1 = { keyPatterns: [...new Set(keys.map((k) => k.replace(/[0-9a-f]{64}/g, "<hash>")))], fieldsB: fields(rB), sharedAB: J.sharedValues(rA?.value, rB?.value, ignore) };
    }
  }

  // ── 6 life ──
  if (STEPS.has("6")) {
    say("6 life: lifetime, quota, expiry, revocation");
    const T30 = 2592000;
    const okLife = await statement(A2, A2p, ["pickup"], { life: T30 });
    const longLife = await statement(A2, A2p, ["pickup"], { life: T30 + 1 });
    const g = await A2.task(J.T.grant, { grants: [okLife, longLife] });
    const principals = Array.from({ length: 17 }, (_, i) => new Party(`P${i}`, newDidKey()));
    const many = [];
    for (const pr of principals) many.push(await statement(Z, pr, ["pickup"]));
    const gq = await Z.task(J.T.grant, { grants: many });
    const quota = many.map((s) => J.readGrant(gq.doc, s.grantId));
    observed(`17 grants on one account in one request: ${quota.filter((o) => o.seen === J.YES).length} stored, ${quota.filter((o) => o.seen === J.NO).length} refused (${[...new Set(quota.filter((o) => o.seen === J.NO).map((o) => o.code))].join(", ")}), ${quota.filter((o) => o.seen === J.OPEN).length} open`);
    // expiry: a short grant for A2 → A2'; a later grant for the same principal replaces the 30-day one, so its iat is later
    const sockE = open_(A2p.socket(["didcomm-mux"]));
    await sockE.stand();
    const short_ = await statement(A2, A2p, ["pickup"], { life: EXPIRE_S, iat: okLife.iat + 1 });
    const ge = await A2p.task(J.T.grant, { grants: [short_] });
    observed(`the short grant replaced the 30-day grant: ${(ge.doc?.payload?.results ?? []).find((r) => r.grantId === short_.grantId)?.replacedGrantId === okLife.grantId}`);
    const eSeed = await deposit(SA, A2, 1);
    const before = (await J.lookStatus(A2p.io(), A2p.token, A2.id.did)).obs;
    const oldSock = rec(sockE);
    const beforeInTime = Date.now() < short_.exp * 1000;
    const waitMs = Math.max(0, short_.exp * 1000 - Date.now()) + 2000;
    observed(`waiting ${Math.round(waitMs / 1000)} s for the expiry`);
    await sleep(waitMs);
    await A2p.login();
    const sockE2 = open_(A2p.socket(["didcomm-mux"]));
    await sockE2.stand();
    await sleep(500);
    const after = (await J.lookStatus(A2p.io(), A2p.token, A2.id.did)).obs;
    const newSock = rec(sockE2);
    const passed = Date.now() > short_.exp * 1000;
    observed(`detached on the old socket of A2' (open across the expiry): ${JSON.stringify(events(sockE).filter((e) => e.event === "detached").map((e) => e.dids?.map((d) => d.reason)))}; attached on the new one: ${JSON.stringify(events(sockE2).filter((e) => e.event === "attached").map((e) => e.dids?.map((d) => (d.did === A2.id.did ? "A2" : d.did))))}`);
    await sockE.close(); await sockE2.close();
    // revocation of A's grant by A, on a mux socket of A' of its own (A''s first socket closed)
    await sockAp.close();
    const sock2 = open_(Ap.socket(["didcomm-mux"]));
    await sock2.stand();
    const att2 = await attachedOn(sock2, A.id.did);
    const rBefore = (await J.lookStatus(Ap.io(), Ap.token, A.id.did)).obs;
    const socketAtBefore = rec(sock2);
    const rv = await A.task(J.T.revoke, { as: "member", grantIds: [stA.grantId] });
    const detR = await waitFor(() => events(sock2).find((e) => e.event === "detached"), ANSWER_MS);
    observed(`detached on A''s socket after the revocation: ${detR ? JSON.stringify(detR.dids?.map((d) => d.reason)) : `none within ${ANSWER_MS} ms`}`);
    const rAfter = (await J.lookStatus(Ap.io(), Ap.token, A.id.did)).obs;
    const rDelivery = (await J.lookDelivery(Ap.io(), Ap.token, A.id.did)).obs;
    const socketAfter = rec(sock2);
    const again = await Ap.task(J.T.grant, { grants: [stA] });
    judged(J.step6({
      life30: J.readGrant(g.doc, okLife.grantId), life30plus: J.readGrant(g.doc, longLife.grantId), quota,
      expiry: { grant: J.readGrant(ge.doc, short_.grantId), oldSocket: oldSock, seed: eSeed, before, beforeInTime, newSocket: newSock, after, passed },
      revoke: { A: A.id.did, scopeA, socket: socketAtBefore, attached: att2, before: rBefore, revoke: J.readRevoke(rv.doc, stA.grantId), after: rAfter, afterDelivery: rDelivery, socketAfter, again: J.readGrant(again.doc, stA.grantId) },
    }));
    await sock2.close();
  }

  // ── 8 cost ──
  if (STEPS.has("8")) {
    say(`8 cost: ${COST_N} statuses over C' with a valid token and an open socket, ${COST_N} controls, ${COST_N} whole rounds`);
    const C = new Party("C", fromConn((await deriveWireIdentities(root, MED, rand(32))).conn)), Cp = new Party("C'", newDidKey());
    await C.login(); await Cp.login();
    const sC = open_(Cp.socket(["didcomm-mux"])); await sC.stand();
    const stC = await statement(C, Cp, ["pickup"]);
    const grant = J.readGrant((await Cp.task(J.T.grant, { grants: [stC] })).doc, stC.grantId);
    const seed = await deposit(SA, C, 2);
    await sC.close();
    const sW = open_(Cp.socket(["didcomm-mux"])); await sW.stand();
    const warmAttached = await attachedOn(sW, C.id.did);
    const warm = [], ownP = [], ownC = [], whole = [];
    const look = async (rows, who, token, account) => { const m = meter(); const t0 = now(); const r = await J.lookStatus(who.io(m), token, account.id.did); rows.push({ ms: now() - t0, ...m.bytes(), obs: r.obs }); m.close(); };
    for (let i = 0; i < COST_N; i++) await look(warm, Cp, Cp.token, C);
    // controls in the same run: C''s own status on the same open socket's session, and C's own status with
    // C's token and no socket (the setting of trust-protocol#440)
    for (let i = 0; i < COST_N; i++) { await look(ownP, Cp, Cp.token, Cp); await look(ownC, C, C.token, C); }
    const warmSocket = rec(sW);
    await sW.close();
    for (let i = 0; i < COST_N; i++) {
      const m = meter(); const t0 = now();
      let row;
      try {
        const tok = await Cp.login(m);
        const s = Cp.socket(["didcomm-mux"], { m, token: tok });
        await s.stand();
        const stands = J.socketStands(rec(s), "didcomm-mux");
        const att = stands.seen === J.YES ? await attachedOn(s, C.id.did) : null;
        const tAtt = now() - t0;
        const pushed = s.log.find((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/status") && e.msg.body?.recipient_did === C.id.did);
        let r = att ? await J.lookStatus(Cp.io(m), tok, C.id.did) : { obs: stands.seen !== J.YES ? stands : J.open("no `attached` naming C within the wait") };
        const atAnswer = J.socketStands(rec(s), "didcomm-mux");
        if (att && atAnswer.seen !== J.YES) r = { obs: J.open(`the mux socket did not stand at the answer (${atAnswer.why})`) };
        const tStatus = now() - t0;
        await s.close();
        row = { ms: now() - t0, statusMs: tStatus, attachedMs: att ? tAtt : null, pushedCount: pushed?.msg.body.message_count ?? null, ...m.bytes(), obs: r.obs };
      } catch (e) { row = { ms: now() - t0, pushedCount: null, ...m.bytes(), obs: J.open(`the round broke off: ${String(e?.message ?? e).slice(0, 120)}`) }; }
      whole.push(row); m.close();
    }
    judged(J.step8({ C: C.id.did, grant, requested: 2, seed, warm, warmSocket, warmAttached, ownC, whole }));
    const fmt = (f) => `median ${f.ms?.toFixed(1)} ms, ${f.out} B out / ${f.in} B in over ${f.answered} answered sample(s); ${f.unanswered} not answered, left out`;
    const w = J.figures(warm), oP = J.figures(ownP), oC = J.figures(ownC), h = J.figures(whole, ["ms", "statusMs", "attachedMs", "out", "in"]);
    observed(`status over C' with a valid token and an open socket: ${fmt(w)} (HTTP only; the socket's keepalive not counted)`);
    observed(`control, C' asking its own status on the same session: ${fmt(oP)}`);
    observed(`control, C asking its own status with its token, no socket (#440's setting): ${fmt(oC)}`);
    observed(`whole round (sign-in, mux socket until attached, status, close): ${fmt(h)}; attached after median ${h.attachedMs?.toFixed(1)} ms, status answered after median ${h.statusMs?.toFixed(1)} ms; a status pushed unasked on connect in ${J.pushesOnConnect(whole)}/${h.n} rounds`);
    report.steps.cost = { warm: w, ownPrincipal: oP, ownAccount: oC, whole: { ...h, pushedOnConnect: J.pushesOnConnect(whole) } };
  }
} catch (e) { broken(`the run broke off: ${String(e?.stack ?? e).slice(0, 400)}`); }
for (const s of sockets) await s.close().catch(() => {});

report.verdicts = verdicts;
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(report, null, 2));
const code = worstSetup ? 2 : J.exitOf(verdicts);
const n = (v) => verdicts.filter((x) => x.verdict === v).length;
say(`MUX-GRANT ${["PASS", "FAIL", "BROKEN", "OPEN"][code]} — ${verdicts.length} judged: ${n("pass")} pass, ${n("fail")} fail, ${n(J.OPEN)} open`);
process.exit(code);
