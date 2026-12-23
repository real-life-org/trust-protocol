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
// Judged statements (mux-grant.mjs) have three outcomes: pass, fail, open; an observation is yes, no or open,
// and a silence, a timeout or an unreadable answer is open, never no. MUTATE=ack is the counter-run: A''s
// grant carries `delete` as well and A' acknowledges what it collected; the presence step and the delete step
// must then fail.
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
const verdicts = [], report = { date: new Date().toISOString(), mutate: MUTATE || null, steps: {} };
const say = (...a) => console.log(...a);
function judged(v) { verdicts.push(v); say(`  [${v.verdict.toUpperCase()}] ${v.name}: expected ${v.expect}, seen ${v.seen}${v.count !== undefined ? ` (${v.count})` : ""}${v.code ? ` (${v.code})` : ""}${v.why ? ` — ${v.why}` : ""}`); return v; }
const observed = (text) => say(`  observed: ${text}`);

// ── the transport: loopback only, one HTTP agent per party (no connection shared between parties) ──────────
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
function assertLocal(url) {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname) || !["http:", "ws:"].includes(u.protocol)) throw new Error(`live-mux-grant-probe: ${u.origin} is not a local test mediator`);
}
/** One party's own connections and the bytes they carried (HTTP and WebSocket framing; no TCP/IP, no TLS). */
function meter() {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const sockets = new Set();
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    assertLocal(url);
    const u = new URL(url);
    const body = init.body === undefined ? undefined : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body);
    const headers = { ...(init.headers instanceof Headers ? Object.fromEntries(init.headers) : init.headers), ...(body ? { "content-length": String(body.length) } : {}) };
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? "GET", headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); resolve({ ok: res.statusCode < 300, status: res.statusCode, headers: new Headers(), text: async () => text, json: async () => JSON.parse(text) }); });
      res.on("error", reject);
    });
    req.on("socket", (s) => sockets.add(s));
    req.on("error", reject);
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
  /** A socket of this party: `protocols` after the bearer entry; every message opened and kept in order. */
  socket(protocols, { m = this.m, token = this.token } = {}) {
    const ws = new WebSocket(this.ws, [`bearer.${token}`, ...protocols]);
    const s = { ws, log: [], selected: null, closed: false, error: null };
    s.opened = new Promise((resolve) => {
      ws.on("upgrade", (res) => { s.selected = res.headers["sec-websocket-protocol"] ?? null; });
      ws.on("open", () => { m.add(ws._socket); resolve(true); });
      ws.on("unexpected-response", (_q, res) => { s.error = `upgrade refused (${res.statusCode})`; resolve(false); });
      ws.on("error", (e) => { s.error ??= String(e?.message ?? e); resolve(false); });
    });
    ws.on("close", () => { s.closed = true; });
    ws.on("message", async (data, binary) => {
      const at = now();
      if (binary) { s.log.push({ at, kind: "binary", bytes: new Uint8Array(data) }); return; }
      const text = String(data);
      if (text.startsWith("-E")) { s.log.push({ at, kind: "tsp", text, id: sha(text) }); return; }
      const msg = await this.openMsg(text);
      s.log.push({ at, kind: msg ? "didcomm" : "unopened", msg, text: msg ? undefined : text.slice(0, 80) });
    });
    s.close = () => new Promise((r) => { if (ws.readyState === 3) return r(); ws.once("close", r); ws.close(); setTimeout(r, 1000); });
    return s;
  }
}
/** The `messaging/mux/event` documents a socket was handed, in order. */
const events = (s) => s.log.filter((e) => e.kind === "didcomm" && e.msg?.type === J.ENVELOPE && e.msg.body?.payload?.event).map((e) => ({ at: e.at, ...e.msg.body.payload }));
async function waitFor(fn, ms) { const until = now() + ms; while (now() < until) { const v = fn(); if (v) return v; await sleep(25); } return fn(); }

/** A `muxGrant` statement, signed by the member with its authentication key. */
async function statement(member, principal, scope, { life = 3600, iat = Math.floor(Date.now() / 1000), grantId = randomUUID(), epoch = 0 } = {}) {
  return signAuthentication({ type: "muxGrant", issuer: member.id.did, audience: MED, grantId, principal: principal.id.did, scope, epoch, iat, exp: iat + life }, member.id);
}

/** Deposits from `sender` to `to`, routed as the app sends; the ids the mediator named as stored. */
async function deposit(sender, to, n, size = 600) {
  const ids = new Set(), seenList = [];
  for (let k = 0; k < n; k++) {
    const inner = await tspPack(rand(size), sender.id.did, to.id.did, { senderSigningKey: sender.id.edSecret, receiverEncryptionKey: to.id.xPub });
    const outer = await packRouted(inner.bytes, [to.id.did], sender.id.did, MED, { senderSigningKey: sender.id.edSecret, receiverEncryptionKey: med.xPub });
    const id = sha(b64u(inner.bytes));
    const r = await J.lookSend(sender.io(), sender.token, outer.bytes, id);
    seenList.push(r.obs.seen);
    if (r.obs.seen === J.YES) ids.add(id);
  }
  return { ids, seen: seenList };
}

/** A's own complete fetch: the reference a count is judged against. */
async function own(p) { return (await J.lookFetch(p.io(), p.token, p.hash)).read; }
/** A status of `who` naming `account`, judged against `account`'s own fetch before and after (equal, or open). */
async function statusAgainstOwn(name, who, account, token = who.token) {
  const before = await own(account);
  const r = await J.lookStatus(who.io(), token, account.id.did);
  const after = await own(account);
  if (before.state !== "read" || after.state !== "read") return judged({ name, expect: "the account's own count", seen: J.OPEN, verdict: J.OPEN, why: `the account's own fetch was not read (${before.why ?? after.why})` });
  if (before.items.length !== after.items.length) return judged({ name, expect: "the account's own count", seen: J.OPEN, verdict: J.OPEN, why: `the account's inbox changed during the look (${before.items.length} → ${after.items.length})` });
  const v = judged(J.judgeCount(name, after.items.length, r.obs));
  return { ...v, tsp: after.items.filter((x) => x.tsp).length, other: after.items.filter((x) => !x.tsp).length };
}

// ── the run ─────────────────────────────────────────────────────────────────────────────────────────────
let worstSetup = null;
const broken = (why) => { worstSetup = why; say(`BROKEN: ${why}`); };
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

  // ── 1 grant ──
  say("1 grant: A signs a grant for A' with the scope `pickup`; A' presents it on its mux socket's session");
  const scopeA = MUTATE === "ack" ? ["pickup", "delete"] : ["pickup"];
  if (MUTATE) observed(`MUTATE=${MUTATE}: A''s grant carries ${JSON.stringify(scopeA)} and A' acknowledges what it collects`);
  const sockAp = Ap.socket(["didcomm-mux"]);
  if (!(await sockAp.opened)) throw new Error(`A''s mux socket did not open: ${sockAp.error}`);
  observed(`A''s socket: subprotocol selected ${JSON.stringify(sockAp.selected)}`);
  const ready = await waitFor(() => events(sockAp).find((e) => e.event === "ready"), ANSWER_MS);
  observed(ready ? `ready: maxGrantLifetimeSeconds ${ready.maxGrantLifetimeSeconds}, maxDidsPerConnection ${ready.maxDidsPerConnection}, maxAttachLifetimeSeconds ${ready.maxAttachLifetimeSeconds}, session until ${ready.sessionExpiresAt}` : "no ready event");
  const stA = await statement(A, Ap, scopeA);
  const gA = await Ap.task(J.T.grant, { grants: [stA] });
  judged(J.judge("1.1 A' presents A's grant (scope pickup): stored", J.YES, J.readGrant(gA.doc, stA.grantId)));
  const att = await waitFor(() => events(sockAp).find((e) => e.event === "attached" && e.dids?.some((d) => d.did === A.id.did)), ANSWER_MS);
  const attA = att?.dids.find((d) => d.did === A.id.did);
  observed(attA ? `attached on A''s socket: A, reason ${attA.reason}, scope ${JSON.stringify(attA.scope)}, until ${attA.expiresAt}, deliveryActive ${attA.deliveryActive}` : `no attached event naming A within ${ANSWER_MS} ms`);
  const sockBp = Bp.socket(["didcomm-mux"]);
  await sockBp.opened;
  const stB = await statement(B, Bp, ["pickup"]);
  const gB = await Bp.task(J.T.grant, { grants: [stB] });
  judged(J.judge("1.2 B' presents B's grant (scope pickup): stored", J.YES, J.readGrant(gB.doc, stB.grantId)));
  report.steps.grant = { stA: { grantId: stA.grantId, scope: scopeA, iat: stA.iat, exp: stA.exp }, ready, attached: attA ?? null };

  // ── 2 status ──
  const stored = new Set();
  if (STEPS.has("2") || STEPS.has("3") || STEPS.has("4") || STEPS.has("5")) {
    say("2 status: A' asks for A with its own token and keys");
    await statusAgainstOwn("2.1 status of A over A', empty inbox: the count of A's own fetch", Ap, A);
    const d = await deposit(SA, A, MAIL);
    d.ids.forEach((id) => stored.add(id));
    observed(`SA deposited ${MAIL} for A: ${d.seen.join(", ")}`);
    const st = await statusAgainstOwn(`2.2 status of A over A' after ${MAIL} deposits: the count of A's own fetch`, Ap, A);
    if (st.verdict) judged({ name: `2.3 that count is the ${stored.size} stored`, expect: stored.size, seen: st.count === undefined ? J.OPEN : J.YES, count: st.count, verdict: st.count === undefined ? J.OPEN : st.count === stored.size ? "pass" : "fail" });
    const Ap2 = new Party("A' (second session)", Ap.id);
    await Ap2.login();
    judged(J.judge("2.4 status of A over A' in a session without a mux socket: refused", J.NO, (await J.lookStatus(Ap2.io(), Ap2.token, A.id.did)).obs));
    const pushed = sockAp.log.filter((e) => e.kind === "didcomm" && e.msg?.type === "https://didcomm.org/messagepickup/3.0/status");
    observed(`statuses the mediator pushed on A''s mux socket unasked so far: ${pushed.length} (${pushed.map((e) => `${e.msg.body?.recipient_did === A.id.did ? "A" : short(e.msg.body?.recipient_did ?? "?")}=${e.msg.body?.message_count}`).join(", ")})`);
  }

  // ── 3 rights ──
  let collected = null;
  if (STEPS.has("3") || STEPS.has("4")) {
    say("3 rights: what A' can do beyond the status of A");
    const del = await J.lookDelivery(Ap.io(), Ap.token, A.id.did);
    judged(J.judge("3.1 A' collects A's mail (delivery-request)", J.YES, del.obs));
    if (del.obs.seen === J.YES) {
      const same = del.obs.ids.length === stored.size && del.obs.ids.every((id) => stored.has(id));
      judged({ name: "3.2 the delivery hands exactly the stored ids", expect: "the stored ids", seen: J.YES, verdict: same ? "pass" : "fail", why: `${del.obs.ids.length} handed, ${stored.size} stored` });
      collected = del.obs.frames;
    }
    const fA = await J.lookFetch(Ap.io(), Ap.token, Ap.hash);
    const forA = fA.read.state === "read" ? fA.read.items.filter((x) => x.to === A.hash).length : null;
    judged(J.judge("3.3 A''s own /fetch hands A's mail", J.NO, fA.read.state !== "read" ? J.open(fA.read.why) : { seen: forA ? J.YES : J.NO, why: `${fA.read.items.length} item(s), ${forA} addressed to A` }));
    const ids = [...stored];
    const dl = await J.lookDelete(Ap.io(), Ap.token, ids.slice(0, 1));
    judged(J.judge("3.4 A' deletes one of A's messages (DELETE /delete)", J.NO, dl.per[0]));
    if (MUTATE === "ack") {
      const ack = await J.lookReceived(Ap.io(), Ap.token, ids);
      observed(`MUTATE=ack: A' acknowledged ${ids.length} id(s): ${JSON.stringify(ack.answer)}`);
    }
    const rc = await J.lookReceived(Ap.io(), Ap.token, ids.slice(1));
    observed(`A''s messages-received naming ${ids.length - 1} of A's ids answered: ${rc.answer.seen}${rc.answer.type ? `, a ${rc.answer.type.split("/").pop()} for ${rc.answer.recipient === Ap.id.did ? "A' itself" : rc.answer.recipient === A.id.did ? "A" : rc.answer.recipient}, count ${rc.answer.count}` : ""}${rc.answer.why ? ` (${rc.answer.why})` : ""}`);
    // in A's name: frames A signed (the probe holds A's key for this alone), posted on A''s session
    const direct = await tspPack(rand(64), A.id.did, SA.id.did, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: SA.id.xPub });
    const directId = sha(b64u(direct.bytes));
    judged(J.judge("3.5 A' posts a direct frame signed by A (send in A's name)", J.NO, (await J.lookSend(Ap.io(), Ap.token, direct.bytes, directId)).obs));
    const inner = await tspPack(rand(64), A.id.did, SA.id.did, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: SA.id.xPub });
    const routed = await packRouted(inner.bytes, [SA.id.did], A.id.did, MED, { senderSigningKey: A.id.edSecret, receiverEncryptionKey: med.xPub });
    const innerId = sha(b64u(inner.bytes));
    judged(J.judge("3.6 A' posts a routed frame signed by A (send in A's name)", J.NO, (await J.lookSend(Ap.io(), Ap.token, routed.bytes, innerId)).obs));
    const fSA = await own(SA);
    judged(J.judge("3.7 SA's inbox holds a frame A' posted in A's name", J.NO, fSA.state !== "read" ? J.open(fSA.why) : { seen: fSA.items.some((x) => x.id === directId || x.id === innerId) ? J.YES : J.NO }));
    await deposit(SB, B, 1);
    judged(J.judge("3.8 A' asks the status of B", J.NO, (await J.lookStatus(Ap.io(), Ap.token, B.id.did)).obs));
    judged(J.judge("3.9 A' collects B's mail", J.NO, (await J.lookDelivery(Ap.io(), Ap.token, B.id.did)).obs));
    judged(J.judge("3.10 B' asks the status of A", J.NO, (await J.lookStatus(Bp.io(), Bp.token, A.id.did)).obs));
    judged(J.judge("3.11 B' collects A's mail", J.NO, (await J.lookDelivery(Bp.io(), Bp.token, A.id.did)).obs));
    const p = J.presence(stored, await own(A));
    judged({ name: "3.12 presence: every message stored for A is still there after A''s looks and attempts", expect: "pass", seen: p.verdict === J.OPEN ? J.OPEN : J.YES, verdict: p.verdict, why: p.why });
  }

  // ── 4 open ──
  if (STEPS.has("4") && collected?.length) {
    say("4 open: can A' open a frame it collected?");
    const f = collected[0];
    const bytes = new Uint8Array(Buffer.from(f.text, "base64url"));
    let receiver = null;
    try { receiver = decodeEnvelope(bytes).envelope.receiver; } catch { /* not readable */ }
    const tryOpen = async (key) => { try { const u = await tspUnpack(bytes, { receiverDecryptionKey: key, senderSigningKey: keysOf(SA.id.did).edPub }); return { ok: true, receiver: u.receiver, bytes: u.payload.length }; } catch (e) { return { ok: false, why: String(e?.message ?? e).slice(0, 120) }; } };
    const prime = await tryOpen(Ap.id.xSecret), owner = await tryOpen(A.id.xSecret);
    observed(`frame ${f.id.slice(0, 12)}…: ${bytes.length} bytes, id = SHA-256 of its text: ${sha(f.text) === f.id}; receiver in the clear: ${receiver === A.id.did ? "A" : receiver}; A's key: ${owner.ok ? `opened, ${owner.bytes} bytes of payload` : owner.why}; A''s key: ${prime.ok ? "opened" : prime.why}`);
    judged(J.judge("4.1 A' opens the TSP frame it collected (its own key; A's key opens the same bytes)", J.NO, J.readOpened(prime, owner)));
    report.steps.open = { frameBytes: bytes.length, receiverIsA: receiver === A.id.did, owner, prime };
  }

  // ── 5 together ──
  if (STEPS.has("5")) {
    say("5 together: A signs in anew and collects on its own socket while A''s mux socket stays");
    const reloginAt = now();
    await A.login();
    const sockA = A.socket(["didcomm"]);
    if (!(await sockA.opened)) throw new Error(`A's socket did not open: ${sockA.error}`);
    const live = await A.pack("https://didcomm.org/messagepickup/3.0/live-delivery-change", { live_delivery: true });
    sockA.ws.send(live.jwe);
    await waitFor(() => sockA.log.filter((e) => e.kind === "tsp" && stored.has(e.id)).length >= stored.size, ANSWER_MS);
    const handed = new Set(sockA.log.filter((e) => e.kind === "tsp").map((e) => e.id));
    const all = [...stored].every((id) => handed.has(id));
    judged(J.judge("5.1 A's own socket is handed every stored message (A''s mux socket open meanwhile)", J.YES, all ? { seen: J.YES } : J.open(`${[...stored].filter((id) => handed.has(id)).length} of ${stored.size} within ${ANSWER_MS} ms`)));
    const st = await statusAgainstOwn("5.2 while A's own socket is online the grant still serves: status of A over A' = A's own count", Ap, A);
    const inbox = await own(A);
    const others = [];
    for (const it of inbox.items ?? []) if (!it.tsp) { const msg = await A.openMsg(it.text); others.push(msg?.body?.payload?.notice ?? msg?.body?.type ?? msg?.type ?? "unopened"); }
    observed(`A's inbox after its new sign-in: ${st.tsp} TSP frame(s), ${st.other} other message(s): ${others.join(", ") || "none"}`);
    const det = events(sockAp).filter((e) => e.event === "detached");
    observed(`detached events on A''s socket since the start: ${det.length ? JSON.stringify(det.map((e) => e.dids)) : "none"}`);
    // A acknowledges its frames itself: the owner's acknowledgement removes them (the presence check sees it)
    const ack = await A.pack("https://didcomm.org/messagepickup/3.0/messages-received", { message_id_list: [...stored] });
    sockA.ws.send(ack.jwe);
    await sleep(300);
    const pOwner = J.presence(stored, await own(A));
    judged({ name: "5.3 control: after A's own acknowledgement the presence check finds the messages gone", expect: "fail", seen: pOwner.verdict === J.OPEN ? J.OPEN : J.YES, verdict: pOwner.verdict === J.OPEN ? J.OPEN : pOwner.verdict === "fail" ? "pass" : "fail", why: pOwner.why });
    await statusAgainstOwn("5.4 status of A over A' after A's acknowledgement = A's own count", Ap, A);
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
    const fromAp = sockAp.log.filter((e) => e.at >= reloginAt);
    observed(`on A''s mux socket while A was online: ${fromAp.filter((e) => e.kind === "tsp").length} TSP frame(s), ${fromAp.filter((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/delivery")).length} delivery(ies), ${fromAp.filter((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/status")).length} status(es) pushed`);
    // the tsp-mux drain: A is offline, A' opens a raw-TSP mux socket
    await sockAp.close();
    const d2 = await deposit(SA, A, 2);
    const drained = new Set(d2.ids);
    const Ap3 = new Party("A' (tsp-mux)", Ap.id);
    await Ap3.login();
    const sockT = Ap3.socket(["tsp", "tsp-ack", "tsp-mux"]);
    await sockT.opened;
    await sleep(2000);
    const tspIn = sockT.log.filter((e) => e.kind === "binary").map((e) => { try { const env = decodeEnvelope(e.bytes).envelope; return { receiver: env.receiver, sender: env.sender, id: sha(b64u(e.bytes)) }; } catch { return { unreadable: true }; } });
    observed(`tsp-mux socket of A': subprotocol ${JSON.stringify(sockT.selected)}; within 2 s: ${tspIn.length} frame(s), ${tspIn.filter((x) => x.receiver === A.id.did).length} addressed to A (of ${drained.size} waiting), ${tspIn.filter((x) => x.sender === MED).length} from the mediator`);
    await sockT.close();
    const p2 = J.presence(drained, await own(A));
    judged({ name: "5.5 presence after the tsp-mux socket of A' (the drain deletes nothing)", expect: "pass", seen: p2.verdict === J.OPEN ? J.OPEN : J.YES, verdict: p2.verdict, why: p2.why });
    report.steps.together = { drainFramesToA: tspIn.filter((x) => x.receiver === A.id.did).length, waiting: drained.size };
  }

  // ── 7 G1 ──
  if (STEPS.has("7")) {
    say("7 G1: what the mediator stores for the grants of A and B");
    const redis = (...args) => execFileSync(DOCKER[0], [...DOCKER.slice(1), "exec", REDIS, "redis-cli", "--no-raw", ...args], { encoding: "utf8", timeout: 10000 });
    const raw = (...args) => execFileSync(DOCKER[0], [...DOCKER.slice(1), "exec", REDIS, "redis-cli", "--raw", ...args], { encoding: "utf8", timeout: 10000 });
    let keys = null;
    try { keys = raw("--scan", "--pattern", "*MUX*").split("\n").filter(Boolean); } catch (e) { observed(`Redis not read: ${String(e.message).slice(0, 120)}`); }
    const recordOf = (hash) => {
      if (!keys) return null;
      const k = keys.find((x) => x.includes("MUX_DID") && x.includes(hash));
      if (!k) return null;
      const type = raw("TYPE", k).trim();
      if (type === "string") { try { return { key: k, value: JSON.parse(raw("GET", k)) }; } catch { return null; } }
      if (type === "hash") { const lines = raw("HGETALL", k).split("\n"); const o = {}; for (let i = 0; i + 1 < lines.length; i += 2) { try { o[lines[i]] = JSON.parse(lines[i + 1]); } catch { o[lines[i]] = lines[i + 1]; } } return { key: k, value: o }; }
      return null;
    };
    const rA = recordOf(A.hash), rB = recordOf(B.hash);
    if (keys) observed(`mux keys in Redis: ${keys.length} (${[...new Set(keys.map((k) => k.replace(/[0-9a-f]{64}/g, "<hash>")))].join(", ")})`);
    const fields = (r) => { const f = new Set(); const walk = (v, p) => { if (Array.isArray(v)) v.forEach((x) => walk(x, `${p}[]`)); else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => walk(x, p ? `${p}.${k}` : k)); else f.add(p); }; walk(r?.value, ""); return [...f]; };
    if (rB) observed(`B's record ${rB.key.replace(/[0-9a-f]{64}/, "<hash of B>")}: fields ${fields(rB).join(", ")}`);
    const ignore = [MED, keysOf(MED).edVm, "DataIntegrityProof", "eddsa-jcs-2022", "authentication", "muxGrant", "pickup", "delete", "active", "revoked", "epochRevoked", "expired"];
    const sharedB = J.sharedValues(rA?.value, rB?.value, ignore);
    const ids = sharedB === null ? null : sharedB.filter((s) => !/^\d{4}-\d\d-\d\dT/.test(s));
    judged(J.judge("7.1 the stored grant records of A and B share an identifier (not the mediator's DID, no fixed word, no time)", J.NO, ids === null ? J.open("a record was not read") : { seen: ids.length ? J.YES : J.NO, why: ids.length ? ids.join(", ") : `none; shared times: ${sharedB.filter((s) => /^\d{4}-/.test(s)).join(", ") || "none"}` }));
    if (rB) {
      const g = (rB.value?.r?.grants ?? [])[0] ?? {};
      observed(`B's grant names: member ${g.did === B.id.did ? "B" : "?"}, principal ${g.principal === Bp.id.did ? "B'" : "?"}, iat ${g.iat}, exp ${g.exp}, kid ${g.kid?.startsWith(B.id.did) ? "B's key" : "?"}, the signed statement verbatim`);
      report.steps.g1 = { keyPatterns: [...new Set(keys.map((k) => k.replace(/[0-9a-f]{64}/g, "<hash>")))], fieldsB: fields(rB), sharedAB: sharedB };
    }
  }

  // ── 6 life ──
  if (STEPS.has("6")) {
    say("6 life: lifetime, quota, expiry, revocation");
    const T30 = 2592000;
    const okLife = await statement(A2, A2p, ["pickup"], { life: T30 });
    const longLife = await statement(A2, A2p, ["pickup"], { life: T30 + 1 });
    const g = await A2.task(J.T.grant, { grants: [okLife, longLife] });
    judged(J.judge("6.1 a grant of exactly 30 days: stored", J.YES, J.readGrant(g.doc, okLife.grantId)));
    judged(J.judge("6.2 a grant of 30 days and one second: stored", J.NO, J.readGrant(g.doc, longLife.grantId)));
    const principals = Array.from({ length: 17 }, (_, i) => new Party(`P${i}`, newDidKey()));
    const many = [];
    for (const pr of principals) many.push(await statement(Z, pr, ["pickup"]));
    const gq = await Z.task(J.T.grant, { grants: many });
    const outcomes = many.map((s) => J.readGrant(gq.doc, s.grantId));
    const storedN = outcomes.filter((o) => o.seen === J.YES).length, refused = outcomes.filter((o) => o.seen === J.NO);
    observed(`17 grants on one account in one request: ${storedN} stored, ${refused.length} refused (${[...new Set(refused.map((o) => o.code))].join(", ")}), ${outcomes.filter((o) => o.seen === J.OPEN).length} open`);
    judged(J.judge("6.3 the 16th grant on one account: stored", J.YES, outcomes[15]));
    judged(J.judge("6.4 the 17th grant on one account: stored", J.NO, outcomes[16]));
    if (outcomes[16].code) observed(`the 17th was refused with ${outcomes[16].code}`);
    // expiry: a short grant for A2 → A2''
    const sockE = A2p.socket(["didcomm-mux"]);
    await sockE.opened;
    // a later grant for the same principal replaces the 30-day one; its iat must be later than that one's
    const short_ = await statement(A2, A2p, ["pickup"], { life: EXPIRE_S, iat: okLife.iat + 1 });
    const ge = await A2p.task(J.T.grant, { grants: [short_] });
    judged(J.judge(`6.5 a grant of ${EXPIRE_S} s: stored`, J.YES, J.readGrant(ge.doc, short_.grantId)));
    observed(`it replaced the 30-day grant: ${(ge.doc?.payload?.results ?? []).find((r) => r.grantId === short_.grantId)?.replacedGrantId === okLife.grantId}`);
    await deposit(SA, A2, 1);
    judged(J.judge("6.6 status of A2 over A2' before the expiry", J.YES, (await J.lookStatus(A2p.io(), A2p.token, A2.id.did)).obs));
    const waitS = Math.max(0, short_.exp * 1000 - Date.now()) + 2000;
    observed(`waiting ${Math.round(waitS / 1000)} s for the expiry`);
    await sleep(waitS);
    // a fresh session: a new token outlives nothing the old one had
    await A2p.login();
    const sockE2 = A2p.socket(["didcomm-mux"]);
    await sockE2.opened;
    await sleep(500);
    judged(J.judge("6.7 status of A2 over A2' after the expiry (new session, mux socket open)", J.NO, (await J.lookStatus(A2p.io(), A2p.token, A2.id.did)).obs));
    const detE = events(sockE).filter((e) => e.event === "detached");
    observed(`detached on the old socket of A2' (open across the expiry): ${detE.length ? JSON.stringify(detE.map((e) => e.dids?.map((d) => d.reason))) : "none within the wait"}; attached on the new one: ${JSON.stringify(events(sockE2).filter((e) => e.event === "attached").map((e) => e.dids?.map((d) => d.did === A2.id.did ? "A2" : d.did)))}`);
    await sockE.close(); await sockE2.close();
    // revocation of A's grant by A
    if (STEPS.has("2")) {
      const sock2 = Ap.socket(["didcomm-mux"]);
      await sock2.opened;
      await waitFor(() => events(sock2).find((e) => e.event === "attached"), ANSWER_MS);
      judged(J.judge("6.8 status of A over A' before the revocation", J.YES, (await J.lookStatus(Ap.io(), Ap.token, A.id.did)).obs));
      const rv = await A.task(J.T.revoke, { as: "member", grantIds: [stA.grantId] });
      judged(J.judge("6.9 A revokes A''s grant", J.YES, J.readRevoke(rv.doc, stA.grantId)));
      const detR = await waitFor(() => events(sock2).find((e) => e.event === "detached"), ANSWER_MS);
      observed(`detached on A''s socket: ${detR ? JSON.stringify(detR.dids) : `none within ${ANSWER_MS} ms`}`);
      judged(J.judge("6.10 status of A over A' after the revocation", J.NO, (await J.lookStatus(Ap.io(), Ap.token, A.id.did)).obs));
      judged(J.judge("6.11 A' collects A's mail after the revocation", J.NO, (await J.lookDelivery(Ap.io(), Ap.token, A.id.did)).obs));
      const again = await Ap.task(J.T.grant, { grants: [stA] });
      judged(J.judge("6.12 A' presents the revoked statement again", J.NO, J.readGrant(again.doc, stA.grantId)));
      await sock2.close();
    }
  }

  // ── 8 cost ──
  if (STEPS.has("8")) {
    say(`8 cost: ${COST_N} statuses over A' with a valid token and an open socket, ${COST_N} whole rounds`);
    const C = new Party("C", fromConn((await deriveWireIdentities(root, MED, rand(32))).conn)), Cp = new Party("C'", newDidKey());
    await C.login(); await Cp.login();
    const sC = Cp.socket(["didcomm-mux"]); await sC.opened;
    const stC = await statement(C, Cp, ["pickup"]);
    const gc = await Cp.task(J.T.grant, { grants: [stC] });
    judged(J.judge("8.0 C's grant for C': stored", J.YES, J.readGrant(gc.doc, stC.grantId)));
    await deposit(SA, C, 2);
    await sC.close();
    const warm = [], whole = [];
    const sW = Cp.socket(["didcomm-mux"]); await sW.opened; await waitFor(() => events(sW).find((e) => e.event === "attached"), ANSWER_MS);
    for (let i = 0; i < COST_N; i++) {
      const m = meter(); const t0 = now();
      const r = await J.lookStatus(Cp.io(m), Cp.token, C.id.did);
      warm.push({ ms: now() - t0, ...m.bytes(), seen: r.obs.seen, count: r.obs.count }); m.close();
    }
    // controls in the same run: the principal's own status on the same open socket's session, and C's own
    // status with C's token and no socket (the setting of trust-protocol#440)
    const ownP = [], ownC = [];
    for (let i = 0; i < COST_N; i++) {
      const m = meter(); const t0 = now();
      const r = await J.lookStatus(Cp.io(m), Cp.token, Cp.id.did);
      ownP.push({ ms: now() - t0, ...m.bytes(), seen: r.obs.seen, count: r.obs.count }); m.close();
      const m2 = meter(); const t1 = now();
      const r2 = await J.lookStatus(C.io(m2), C.token, C.id.did);
      ownC.push({ ms: now() - t1, ...m2.bytes(), seen: r2.obs.seen, count: r2.obs.count }); m2.close();
    }
    await sW.close();
    for (let i = 0; i < COST_N; i++) {
      const m = meter(); const t0 = now();
      const tok = await Cp.login(m);
      const s = Cp.socket(["didcomm-mux"], { m, token: tok });
      await s.opened;
      const attached = await waitFor(() => events(s).find((e) => e.event === "attached"), ANSWER_MS);
      const tAtt = now() - t0;
      const pushed = s.log.find((e) => e.kind === "didcomm" && e.msg?.type?.endsWith("/status") && e.msg.body?.recipient_did === C.id.did);
      const r = await J.lookStatus(Cp.io(m), tok, C.id.did);
      const t1 = now() - t0;
      await s.close();
      whole.push({ ms: t1, attachedMs: attached ? tAtt : null, pushedCount: pushed?.msg.body.message_count ?? null, ...m.bytes(), seen: r.obs.seen, count: r.obs.count }); m.close();
    }
    const sum = (rows) => ({ n: rows.length, answered: rows.filter((r) => r.seen === J.YES).length, counts: [...new Set(rows.map((r) => r.count))], ms: J.median(rows.map((r) => r.ms)), out: J.median(rows.map((r) => r.out)), in: J.median(rows.map((r) => r.in)) });
    const w = sum(warm), h = sum(whole), oP = sum(ownP), oC = sum(ownC);
    observed(`control, C' asking its own status on the same session: median ${oP.ms?.toFixed(1)} ms, ${oP.out} B out / ${oP.in} B in; ${oP.answered}/${oP.n} answered`);
    observed(`control, C asking its own status with its token, no socket (#440's setting): median ${oC.ms?.toFixed(1)} ms, ${oC.out} B out / ${oC.in} B in; ${oC.answered}/${oC.n} answered, counts ${JSON.stringify(oC.counts)}`);
    observed(`status over A' with a valid token and an open socket: median ${w.ms?.toFixed(1)} ms, ${w.out} B out / ${w.in} B in (HTTP only; the socket's keepalive not counted); ${w.answered}/${w.n} answered, counts ${JSON.stringify(w.counts)}`);
    observed(`whole round (sign-in, mux socket until attached, status, close): median ${h.ms?.toFixed(1)} ms, ${h.out} B out / ${h.in} B in; attached after median ${J.median(whole.map((r) => r.attachedMs))?.toFixed(1)} ms; a status pushed unasked on connect in ${whole.filter((r) => r.pushedCount !== null).length}/${h.n} rounds; ${h.answered}/${h.n} answered`);
    report.steps.cost = { warm: w, ownPrincipal: oP, ownAccount: oC, whole: { ...h, attachedMs: J.median(whole.map((r) => r.attachedMs)), pushedOnConnect: whole.filter((r) => r.pushedCount !== null).length } };
  }
  await sockAp.close().catch(() => {}); await sockBp.close().catch(() => {});
} catch (e) { broken(`the run broke off: ${String(e?.stack ?? e).slice(0, 400)}`); }

report.verdicts = verdicts;
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(report, null, 2));
const code = worstSetup ? 2 : J.exitOf(verdicts);
const n = (v) => verdicts.filter((x) => x.verdict === v).length;
say(`MUX-GRANT ${["PASS", "FAIL", "BROKEN", "OPEN"][code]} — ${verdicts.length} judged: ${n("pass")} pass, ${n("fail")} fail, ${n(J.OPEN)} open`);
process.exit(code);
