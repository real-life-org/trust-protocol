// wake-kit.mjs — test-bench tools for live-wake-probe.mjs (dev only).
//
// Not a library building block and not a second wire: the probe needs to
// read what the mediator answers to `messaging/wake/set` and
// `messaging/wake/request` (TSP frames from the mediator's own VID), which
// vti-wire.mjs refuses by design, so the probe's parties run on this kit and
// vti-wire.mjs stays as it is. Deposits are packed with the same two calls and
// the same addressing (`depositAddressing`) as vti-wire.mjs.
//
// What it holds:
//   · `signAuthentication` — an eddsa-jcs-2022 proof with proofPurpose
//     `authentication` (the library's diSign writes `assertionMethod`), built
//     from the library's JCS, hash and base58; `verifyProof` checks one.
//   · `Party` — one identity at one mediator (ATM login, a socket, Trust Tasks
//     sent bare over TSP, deposits) and the recorder of all it sends and receives.
//   · `localTransport` — every network way bound to one host:port before contact.
//   · `queueIdOf` — the id the mediator stores a TSP message under,
//     hex(SHA-256(UTF-8(base64url(inner bytes)))).
//   · for the gateway (live-wake-gateway-probe.mjs): `gatewayIdentity`, its identity file;
//     `Party.task`, a Trust Task over DIDComm to another local account; `scrape`, a metrics page.
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { WebSocket } from "ws";
import { createHash } from "node:crypto";
import { authenticateToMediator, MediatorSession, multibase, didKey, didPeer, jwk, pack as didcommPack } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, unpack as tspUnpack, packRouted, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { jcs } from "../lib/dist/core.js";
import { sha, base58, fromBase58, b64uOf, rand, cat } from "../lib/dist/crypto.js";
import { peer2Of, verifyStep } from "../lib/dist/shared-connect.js";
import { depositAddressing } from "../lib/dist/adapters/vti-mediator.js";

const te = new TextEncoder();
const td = new TextDecoder();
export const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
export const queueIdOf = async (innerBytes) => hex(await sha(te.encode(b64uOf(innerBytes))));
/** The hash the mediator keys an account by (hex SHA-256 of the DID). */
export const didHash = async (did) => hex(await sha(te.encode(did)));
export const T = {
  set: "https://trusttasks.org/spec/messaging/wake/set/0.1",
  request: "https://trusttasks.org/spec/messaging/wake/request/0.1",
  pushWake: "https://trusttasks.org/spec/push/wake/0.2",
  register: "https://trusttasks.org/spec/push/register/0.2",
  provision: "https://trusttasks.org/spec/push/provision/0.2",
};
/** Only the local instances: http/ws on 127.0.0.1, nothing else (vti-didcomm-js net-guard). */
export const LOCAL_ONLY = Object.freeze({ allowInsecure: true, allowPrivate: true, allowHosts: ["127.0.0.1"] });

/** The keys a did:key or did:peer:2 names, resolved offline. */
export function keysOf(did) {
  const doc = (did.startsWith("did:key:") ? didKey : didPeer).resolve(did).didDocument;
  const vm = (ref) => doc.verificationMethod.find((m) => m.id === (typeof ref === "string" ? ref : ref.id));
  const auth = vm(doc.authentication[0]);
  const agree = vm(doc.keyAgreement[0]);
  return { did, doc, edVm: auth.id, edPub: multibase.decodeMultikey(auth.publicKeyMultibase).key, xKid: agree.id, xPub: multibase.decodeMultikey(agree.publicKeyMultibase).key };
}

function identityOf(did, edSecret, xSecret) {
  const k = keysOf(did);
  if (hex(k.edPub) !== hex(ed25519.getPublicKey(edSecret)) || hex(k.xPub) !== hex(x25519.getPublicKey(xSecret))) throw new Error(`identity: keys do not match ${did.slice(0, 40)}`);
  return Object.freeze({ did, edSecret, xSecret, xPub: k.xPub, xKid: k.xKid, edVm: k.edVm });
}
/** A fresh did:key (one Ed25519 key; X25519 by toMontgomery, as vti-wire.mjs derives it). */
export function newDidKey(edSecret = rand(32)) {
  const did = `did:key:${multibase.encodeMultikey(multibase.MULTICODEC.ED25519_PUB, ed25519.getPublicKey(edSecret))}`;
  return identityOf(did, edSecret, ed25519.utils.toMontgomerySecret(edSecret));
}
/** A fresh did:peer:2 `.V<ed>.E<x>` plus one `.S` per relay, rendered by the library (shared-connect). */
export function newPeer2(relays = [], { edSecret = rand(32), xSecret = rand(32) } = {}) {
  return identityOf(peer2Of(ed25519.getPublicKey(edSecret), x25519.getPublicKey(xSecret), relays, { assertion: false }), edSecret, xSecret);
}

/** A gateway identity for vti-push-gateway's GATEWAY_IDENTITY_FILE (its src/identity.rs): a
 *  did:peer:2 whose DIDCommMessaging service names `mediatorDid`, its two secrets as multibase
 *  multicodec private keys (ed25519-priv 0x1300, x25519-priv 0x1302) under the ids its DID
 *  document gives them. `id`: the identity (fresh by default). */
export function gatewayIdentity(mediatorDid, id = newPeer2([{ kind: "didcomm-service", address: mediatorDid }])) {
  const priv = (code, secret) => "z" + multibase.base58btcEncode(cat(new Uint8Array(code), secret));
  const file = { did: id.did, signing: { id: id.edVm, privateKeyMultibase: priv([0x80, 0x26], id.edSecret) }, keyAgreement: { id: id.xKid, privateKeyMultibase: priv([0x82, 0x26], id.xSecret) }, mediator: mediatorDid };
  return { did: id.did, id, json: JSON.stringify(file, null, 2) + "\n" };
}

/** Test-bench signer: eddsa-jcs-2022 under `purpose` (default authentication). */
export async function signAuthentication(doc, id, { purpose = "authentication", created = new Date().toISOString().slice(0, 19) + "Z", vm = id.edVm, key = id.edSecret } = {}) {
  if ("proof" in doc) throw new Error("signAuthentication: the document already carries a proof");
  const cfg = { type: "DataIntegrityProof", cryptosuite: "eddsa-jcs-2022", created, verificationMethod: vm, proofPurpose: purpose };
  if ("@context" in doc) cfg["@context"] = doc["@context"];
  const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(doc))));
  return { ...doc, proof: { ...cfg, proofValue: "z" + base58(ed25519.sign(hashData, key)) } };
}
/** Checks an eddsa-jcs-2022 proof made for `purpose` (default authentication) with the Ed25519 key
 *  `issuer` lists under authentication: type, suite, purpose, method, @context, canonical `z`
 *  base58 of 64 bytes, signature; for a did:peer also the library's verifyStep. */
export async function verifyProof(doc, issuer, { purpose = "authentication" } = {}) {
  try {
    const { proof, ...rest } = doc ?? {};
    if (proof?.type !== "DataIntegrityProof" || proof.cryptosuite !== "eddsa-jcs-2022" || proof.proofPurpose !== purpose) return false;
    if (typeof proof.created !== "string" || proof.verificationMethod !== keysOf(issuer).edVm) return false;
    if ("@context" in rest ? jcs(proof["@context"] ?? null) !== jcs(rest["@context"]) : "@context" in proof) return false;
    if (typeof proof.proofValue !== "string" || proof.proofValue[0] !== "z") return false;
    const sig = fromBase58(proof.proofValue.slice(1));
    if (!sig || sig.length !== 64 || "z" + base58(sig) !== proof.proofValue) return false;
    const { proofValue, ...cfg } = proof;
    const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(rest))));
    if (!ed25519.verify(sig, hashData, keysOf(issuer).edPub)) return false;
    return issuer.startsWith("did:peer:") ? await verifyStep(doc) : true;
  } catch { return false; }
}

/** A Trust Task document of `type` from `id` to `mediatorDid`, signed for authentication unless `sign` says otherwise. */
export async function taskDoc(type, payload, id, mediatorDid, { sign = {}, issuedAt = new Date(), issuer = id.did } = {}) {
  const doc = { id: `urn:uuid:${crypto.randomUUID()}`, type, issuer, recipient: mediatorDid, issuedAt: issuedAt.toISOString().slice(0, 19) + "Z", payload };
  return sign === null ? doc : signAuthentication(doc, id, sign);
}

/** `doc` in the Trust Tasks DIDComm envelope, authcrypted from `id` to the mediator (the message id and the JWE). */
export async function didcommTask(doc, id, mediatorDid) {
  const med = keysOf(mediatorDid);
  const message = { id: crypto.randomUUID(), type: "https://trusttasks.org/binding/didcomm/0.1/envelope", from: id.did, to: [mediatorDid], created_time: Math.floor(Date.now() / 1000), body: doc };
  return { id: message.id, jwe: await didcommPack({ message, sender: { kid: id.xKid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPub) }, recipient: { kid: med.xKid, publicJwk: jwk.publicJwk("X25519", med.xPub) } }) };
}

/**
 * Network ways bound to one origin (host:port) before any contact: a fetch and a WebSocket
 * class that refuse every other target without calling the real ones. `tap` sees every frame
 * at the socket itself, before the client library touches it (in: as handed over, synchronously;
 * out: as written), and every HTTP request and its status. `fetch` and `WebSocket` are seams for
 * the offline tests.
 */
export function localTransport(origin, { fetch: f = globalThis.fetch, WebSocket: W = WebSocket, tap } = {}) {
  const allowed = (u, schemes) => { try { const x = new URL(String(u)); return x.host === origin && schemes.includes(x.protocol); } catch { return false; } };
  return {
    fetch: async (u, init) => {
      if (!allowed(u?.url ?? u, ["http:"])) throw new Error(`transport: ${u} is not at ${origin}`);
      tap?.httpOut?.(String(u?.url ?? u), init?.body);
      const res = await f(u, init);
      tap?.httpIn?.(String(u?.url ?? u), res.status, tap.bodies ? await res.clone().text() : undefined);
      return res;
    },
    WebSocketImpl: class extends W {
      constructor(u, ...rest) { if (!allowed(u, ["ws:"])) throw new Error(`transport: ${u} is not at ${origin}`); super(u, ...rest); }
      set onmessage(fn) { super.onmessage = (ev) => { tap?.in?.(ev.data); return fn(ev); }; }
      get onmessage() { return super.onmessage; }
      send(data, ...rest) { tap?.out?.(data); return super.send(data, ...rest); }
    },
  };
}
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
/** A document's identity of content: SHA-256 of its JCS (RFC 8785). The same document in another
 *  envelope or frame has the same key; any other content under the same id has another. */
export const docKey = (doc) => { try { return sha256(jcs(doc)); } catch { return sha256(String(typeof doc)); } };
/** A frame handed in, as the client library reads it: its text (a TSP frame arrives as base64url
 *  text), and the id it acknowledges it under: SHA-256 of that text. */
export const frameIdIn = (data) => sha256(typeof data === "string" ? data : td.decode(data));
/** A frame written: a JWE as text, a TSP frame as bytes, named by SHA-256 of its base64url text. */
export const frameIdOut = (data) => sha256(typeof data === "string" ? data : b64uOf(new Uint8Array(data)));

/** The session hands every DIDComm frame it opened to the recorder, with its raw text, before the stock handling. */
class RecordingSession extends MediatorSession {
  async _dispatchFrame(result, text) {
    await this.onFrame?.(result, text);
    return super._dispatchFrame(result, text);
  }
}
/** One counter across all parties, so the logs of a case can be read in one order. */
let seq = 0;
export const now = () => performance.now();
/** The last sequence number given out, across all parties. */
export const currentSeq = () => seq;

/**
 * One identity at one mediator, and the recorder of everything that goes in and out of it:
 * `log` is append-only; each entry { seq, t, kind, … }:
 *   open / close (by: "us" | "socket")       the connection, as this side saw it
 *   sent { via, docId?, predicted? }         what this side sent
 *   tsp { from, qid, doc | text }            a TSP frame opened: the mediator's (doc) or a peer's (text)
 *   unopened { from, qid, why }              a TSP frame that did not open
 *   didcomm { from, qid, message }           a DIDComm message, any authenticated sender
 *   error { stage, message }                 whatever the session reported
 * Nothing is overwritten or dropped; a frame handed twice is logged twice.
 */
export class Party {
  /** `fetch`, `WebSocket`: seams for the offline tests, passed to localTransport. `bodies`: also
   *  record each HTTP response's body as received (for a party that talks to the gateway). */
  constructor(name, id, mediatorDid, { origin, fetch, WebSocket: W, bodies = false } = {}) {
    if (!origin) throw new Error("Party: the mediator's origin is required");
    Object.assign(this, { name, id, mediatorDid, origin, log: [] });
    // the socket's own record: every frame in and out, synchronously, before the library's
    // first await (so its order and time are the wire's), and every HTTP request with its status
    const tap = {
      in: (data) => this.note({ kind: "in", qid: frameIdIn(data) }),
      out: (data) => this.note({ kind: "out", qid: frameIdOut(data) }),
      httpOut: (url, body) => this.note({ kind: "http-out", url, qid: body == null ? null : frameIdOut(body), body: body == null ? null : typeof body === "string" ? body : b64uOf(new Uint8Array(body)) }),
      httpIn: (url, status, body) => this.note({ kind: "http-in", url, status, ...(body === undefined ? {} : { body }) }),
      bodies,
    };
    this.transport = localTransport(origin, { tap, ...(fetch ? { fetch } : {}), ...(W ? { WebSocket: W } : {}) });
    this.peers = new Map();     // did → Ed25519 public key of a counterpart whose mail this party opens
    this.medEd = keysOf(mediatorDid).edPub;
  }
  note(entry) { this.log.push({ seq: ++seq, t: now(), at: Date.now(), ...entry }); }
  async login() {
    this.auth = await authenticateToMediator({ mediatorDid: this.mediatorDid, clientDid: this.id.did, clientKid: this.id.xKid, clientX25519Private: this.id.xSecret, clientX25519Public: this.id.xPub, netPolicy: LOCAL_ONLY, fetch: this.transport.fetch });
    return this;
  }
  async connect() {
    if (!this.auth) await this.login();
    this.session = new RecordingSession({
      mediator: this.auth.mediator, mediatorJwt: this.auth.accessToken, netPolicy: LOCAL_ONLY, WebSocketImpl: this.transport.WebSocketImpl,
      client: { did: this.id.did, kid: this.id.xKid, privateKey: this.id.xSecret, publicKey: this.id.xPub },
      // every DID this bench knows resolves offline, so a foreign known sender's message opens too
      resolveSender: async (did, skid) => { try { const k = keysOf(did); return k.xKid === skid ? { kid: skid, publicJwk: jwk.publicJwk("X25519", k.xPub) } : null; } catch { return null; } },
      onTspFrame: (qb2) => this.tsp(qb2),
      onError: (e, info) => this.note({ kind: "error", stage: info?.stage ?? "session", message: e?.message ?? String(e) }),
      onClose: () => this.note({ kind: "close", by: "socket" }),
      onMediatorMessage: () => {},
    });
    this.session.onFrame = async (result, text) => this.note({ kind: "didcomm", from: result.senderDid, qid: hex(await sha(te.encode(text))), message: result.message });
    await this.session.connect();
    this.note({ kind: "open" });
    return this;
  }
  close() {
    if (!this.session) return;
    this.note({ kind: "close", by: "us" });
    try { this.session.close(); } catch (e) { this.note({ kind: "error", stage: "close", message: e.message }); }
    this.session = null;
  }
  /** A TSP frame: opened with the mediator's key or a known peer's; one that does not open is logged
   *  and left queued (the throw withholds the acknowledgement). Exported for the offline test. */
  async tsp(qb2) {
    const text = b64uOf(qb2), qid = hex(await sha(te.encode(text)));
    let from = "unknown";
    try { from = decodeEnvelope(qb2).envelope.sender; } catch { /* unreadable */ }
    const signPub = from === this.mediatorDid ? this.medEd : this.peers.get(from);
    let got;
    try {
      if (!signPub) throw new Error("unknown sender");
      got = await tspUnpack(qb2, { receiverDecryptionKey: this.id.xSecret, senderSigningKey: signPub });
      if (got.receiver !== this.id.did || got.messageType !== "direct") throw new Error(`${got.messageType} for ${got.receiver}`);
    } catch (e) { this.note({ kind: "unopened", from, qid, why: e.message }); throw e; }
    const body = td.decode(got.payload);
    if (from !== this.mediatorDid) return this.note({ kind: "tsp", from, qid, text: body });
    let doc = null;
    try { doc = JSON.parse(body); } catch { /* recorded as text */ }
    this.note({ kind: "tsp", from, qid, ...(doc ? { doc } : { text: body }) });
  }
  /** Send a Trust Task document bare over TSP to the mediator; `sent` names the frame the socket
   *  then records as `out`. */
  async send(doc) {
    // one fixed state before the first await: the text packed is the text recorded (rule 6)
    const body = JSON.stringify(doc), sent = JSON.parse(body);
    const m = await tspPack(te.encode(body), this.id.did, this.mediatorDid, { senderSigningKey: this.id.edSecret, receiverEncryptionKey: this.auth.mediator.x25519Pub });
    this.note({ kind: "sent", via: "tsp", docId: sent.id, docKey: docKey(sent), type: sent.type, body, frame: frameIdOut(m.bytes) });
    this.session.sendBinary(m.bytes);
  }
  /** Deposit `text` for `peerDid` as vti-wire.mjs does; the queue id is predicted from the inner bytes before the send
   *  (`send: false` packs and predicts only; `resend` sends those bytes later). */
  async deposit(peerDid, text, mode = "routed", { send = true } = {}) {
    const addr = depositAddressing(mode, this.id.did, peerDid, this.mediatorDid);
    const inner = await tspPack(te.encode(text), addr.inner.sender, addr.inner.receiver, { senderSigningKey: this.id.edSecret, receiverEncryptionKey: keysOf(peerDid).xPub });
    const predicted = await queueIdOf(inner.bytes);
    const out = mode === "routed"
      ? (await packRouted(inner.bytes, [...addr.outer.route], addr.outer.sender, addr.outer.receiver, { senderSigningKey: this.id.edSecret, receiverEncryptionKey: this.auth.mediator.x25519Pub })).bytes
      : inner.bytes;
    if (send) this.resend(out, predicted);
    return { predicted, innerHash: hex(await sha(inner.bytes)), outerBytes: out };
  }
  /** A Trust Task `doc` in the DIDComm envelope, authcrypted from this party to `toDid` and written
   *  on this party's socket as it is (no forward): the mediator delivers it to its local account
   *  `toDid`. `sent` names the document (id, content key, type) and the frame the socket then
   *  records as `out`. */
  async task(toDid, doc) {
    const body = JSON.stringify(doc), sent = JSON.parse(body); // the one state packed and recorded (rule 6)
    const to = keysOf(toDid);
    const message = { id: crypto.randomUUID(), type: "https://trusttasks.org/binding/didcomm/0.1/envelope", from: this.id.did, to: [toDid], created_time: Math.floor(Date.now() / 1000), body: sent };
    const frame = await didcommPack({ message, sender: { kid: this.id.xKid, privateJwk: jwk.privateJwk("X25519", this.id.xSecret, this.id.xPub) }, recipient: { kid: to.xKid, publicJwk: jwk.publicJwk("X25519", to.xPub) } });
    this.note({ kind: "sent", via: "didcomm", docId: sent.id, docKey: docKey(sent), type: sent.type, body, msgId: message.id, from: this.id.did, to: toDid, frame: frameIdOut(frame) });
    this.session.send(frame);
    return message;
  }
  /** A Trust Task `doc` (an answer) to the mediator the way the gateway's messaging service sends
   *  every answer (affinidi-messaging-sdk 0.51 `forward_and_send_message`): the DIDComm envelope
   *  authcrypted to the mediator, base64 in a `forward` whose next hop is the mediator itself,
   *  authcrypted to it again. One state packed and recorded (rule 6). */
  async forwardTask(doc) {
    const body = JSON.stringify(doc), sent = JSON.parse(body);
    const me = { kid: this.id.xKid, privateJwk: jwk.privateJwk("X25519", this.id.xSecret, this.id.xPub) };
    const med = keysOf(this.mediatorDid), to = { kid: med.xKid, publicJwk: jwk.publicJwk("X25519", med.xPub) };
    const now = Math.floor(Date.now() / 1000);
    const inner = await didcommPack({ message: { id: crypto.randomUUID(), type: "https://trusttasks.org/binding/didcomm/0.1/envelope", from: this.id.did, to: [this.mediatorDid], created_time: now, body: sent }, sender: me, recipient: to });
    const forward = { id: crypto.randomUUID(), type: "https://didcomm.org/routing/2.0/forward", from: this.id.did, to: [this.mediatorDid], created_time: now, body: { next: this.mediatorDid }, attachments: [{ data: { base64: b64uOf(te.encode(inner)) } }] };
    const frame = await didcommPack({ message: forward, sender: me, recipient: to });
    this.note({ kind: "sent", via: "forward", docId: sent.id, docKey: docKey(sent), type: sent.type, body, frame: frameIdOut(frame) });
    this.session.send(frame);
  }
  resend(bytes, predicted) { this.note({ kind: "sent", via: "deposit", predicted, frame: frameIdOut(bytes) }); this.session.sendBinary(bytes); }
  /** POST a request over HTTP without a session; `sent` names the document it carries (id and
   *  content key; required, also where it is sealed in the body) and the body the transport then
   *  logs as `http-out`. A judge reads a plain document from that body, not from this note. */
  async post(url, body, type, doc) {
    if (!doc || typeof doc !== "object") throw new Error("post: the document the body carries is required");
    this.note({ kind: "sent", via: "http", docId: doc?.id, docKey: docKey(doc), type: doc?.type, frame: frameIdOut(body) });
    return this.transport.fetch(url, { method: "POST", headers: { "content-type": type }, body, redirect: "error" });
  }
}

/** A metrics page read inside `container` from 127.0.0.1:`port` (neither the mediator's nor the
 *  gateway's answers anyone else). A reading that is not a 200 is retried, never taken for an empty
 *  one (the mediator answers at most 5 requests a second, 429 beyond). */
export async function scrape(container, port, path, docker = (process.env.DOCKER ?? "docker").split(" ")) {
  const { execFileSync } = await import("node:child_process");
  const script = `exec 3<>/dev/tcp/127.0.0.1/${Number(port)}; printf "GET ${path} HTTP/1.0\\r\\nHost: 127.0.0.1\\r\\n\\r\\n" >&3; cat <&3`;
  for (let i = 0; ; i++) {
    const out = execFileSync(docker[0], [...docker.slice(1), "exec", container, "bash", "-c", script], { encoding: "utf8" });
    if (/^HTTP\/1\.[01] 200/.test(out)) return out;
    if (i === 10) throw new Error(`metrics: ${out.split("\n")[0]}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}
/** wake_requests_total / wake_rings_total by outcome and messages_forwarded_total of the mediator in `container`, listening on `port`. */
export async function metrics(container, docker = (process.env.DOCKER ?? "docker").split(" "), port = 7037) {
  const out = await scrape(container, port, "/mediator/v1/metrics", docker);
  const m = {};
  for (const [, name, outcome, n] of out.matchAll(/^(wake_requests_total|wake_rings_total)\{outcome="([^"]+)"\} (\d+)/gm)) m[`${name === "wake_rings_total" ? "ring" : "req"}:${outcome}`] = Number(n);
  for (const [, n] of out.matchAll(/^messages_forwarded_total (\d+)/gm)) m.forwarded = Number(n);
  return m;
}
/** One integer from redis-cli: a reading that is not one is a failed reading, never an absence. */
async function redisInt(container, args, docker) {
  const { execFileSync } = await import("node:child_process");
  try {
    const out = execFileSync(docker[0], [...docker.slice(1), "exec", container, "redis-cli", "--no-raw", ...args], { encoding: "utf8" }).trim();
    const m = /^\(integer\) (\d+)$/.exec(out);
    return m ? Number(m[1]) : { failed: out.slice(0, 120) };
  } catch (e) { return { failed: e.message.slice(0, 120) }; }
}
const DOCKER = () => (process.env.DOCKER ?? "docker").split(" ");
/** The store's key for message `msgId` held for `toDid`: present, absent, or failed. */
export async function stored(redisContainer, msgId, toDid, docker = DOCKER()) {
  if (typeof msgId !== "string" || !/^[0-9a-f]{64}$/.test(msgId)) return { state: "failed", why: "not a queue id" };
  const key = `MSG:${msgId}:${await didHash(toDid)}`;
  const r = await redisInt(redisContainer, ["EXISTS", key], docker);
  return { key, state: typeof r === "number" ? (r === 1 ? "present" : "absent") : "failed", ...(typeof r === "number" ? {} : { why: r.failed }) };
}
/** The account the store holds for `did`: present (with its role and ACL bits), absent, or failed. */
export async function account(redisContainer, did, docker = DOCKER()) {
  const key = `DID:${await didHash(did)}`;
  const r = await redisInt(redisContainer, ["EXISTS", key], docker);
  if (typeof r !== "number") return { key, state: "failed", why: r.failed };
  if (r === 0) return { key, state: "absent" };
  const { execFileSync } = await import("node:child_process");
  try {
    const [role, acls] = execFileSync(docker[0], [...docker.slice(1), "exec", redisContainer, "redis-cli", "HMGET", key, "ROLE_TYPE", "ACLS"], { encoding: "utf8" }).split("\n");
    return { key, state: "present", role, acls };
  } catch (e) { return { key, state: "failed", why: e.message.slice(0, 120) }; }
}
/** The relay settings a mediator was started with, from its container's environment (a list of
 *  `NAME=value`): mode (default blind) and trusted relay peers. */
export function relaySettings(env) {
  if (!Array.isArray(env)) return { mode: "unknown", trusted: [] };
  const v = (n) => env.find((e) => e.startsWith(`${n}=`))?.slice(n.length + 1);
  return { mode: v("PROCESSOR_FORWARDING_RELAY_MODE") ?? "blind (default)", trusted: (v("PROCESSOR_FORWARDING_RELAY_TRUSTED_MEDIATORS") ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
}
/** The gateway's store file and sweep TTL from its container's environment (TTL default 3600). */
export function gatewaySettings(env) {
  if (!Array.isArray(env)) return { readable: false, store: null, ttl: null };
  const v = (n) => env.find((e) => e.startsWith(`${n}=`))?.slice(n.length + 1);
  const raw = v("GATEWAY_UNPROVISIONED_TTL_SECS") ?? "3600";
  return { readable: true, store: v("GATEWAY_STORE_FILE") ?? null, ttl: /^[1-9][0-9]*$/.test(raw.trim()) ? Number(raw.trim()) : null };
}
/** The gateway's sweeps (how many handles each dropped) and snapshot loads (how many handles) in a
 *  log read (readLog), at or after `since` (ms); a failed read is passed on, never no events. */
export function logEvents(read, since) {
  if (!read.ok) return read;
  const after = read.lines.filter((l) => l.at >= since);
  const num = (t, f) => Number(new RegExp(`${f}=(\\d+)`).exec(t)?.[1]);
  return {
    ok: true,
    sweeps: after.filter((l) => l.text.includes("swept handles that were never provisioned")).map((l) => ({ at: l.at, dropped: num(l.text, "dropped") })),
    loads: after.filter((l) => l.text.includes("gateway store loaded from snapshot")).map((l) => ({ at: l.at, handles: num(l.text, "handles") })),
  };
}
/** The one checked stop of a container: `run(args)` runs a docker command and gives
 *  { status, stdout } (spawnSync). The kill must exit 0 before anything waits; then the wait must
 *  exit 0 with the container's exit code, and the container must report it is not running. */
export function stopGateway(run, container, signal) {
  const kill = run(["kill", "-s", signal, container]);
  if (kill.status !== 0) return { ok: false, code: null, why: `docker kill exited ${kill.status}` };
  const wait = run(["wait", container], { timeout: 30000 });
  const code = String(wait.stdout ?? "").trim();
  if (wait.status !== 0 || !/^[0-9]+$/.test(code)) return { ok: false, code: null, why: `docker wait exited ${wait.status}` };
  const running = String(run(["inspect", "--format", "{{.State.Running}}", container]).stdout ?? "").trim();
  if (running !== "false") return { ok: false, code, why: `the container is not reported stopped (${running || "no answer"})` };
  return { ok: true, code, why: "" };
}
/** Whether a gateway restart happened, from what the probe recorded: a checked stop (stopGateway,
 *  or the record of the earlier checked stop), the start succeeded, the container has a new start
 *  time (both known), and the gateway said it was up again. */
export function restartEvidence({ stop, start, startedBefore, startedAfter, up }) {
  const why = [];
  if (!stop?.ok) why.push(`no checked stop: ${stop?.why ?? "none on record"}`);
  if (start !== 0) why.push(`docker start exited ${start}`);
  if (!startedBefore || !startedAfter || startedAfter === startedBefore) why.push("the container has no new start time (both start times needed)");
  if (!up) why.push("the gateway was not seen up again");
  return { ok: why.length === 0, why: why.join("; ") };
}
/** Whether the host file the probe would write is the gateway's store: a mount (docker inspect
 *  .Mounts) of exactly `hostDir` at the store's directory. Unreadable mounts or no store: no. */
export function storeMapping(mounts, storePath, hostDir) {
  if (!Array.isArray(mounts) || typeof storePath !== "string") return { ok: false, why: "no store or its mounts not readable" };
  const i = storePath.lastIndexOf("/"), dir = storePath.slice(0, i), name = storePath.slice(i + 1);
  const m = mounts.find((x) => x.Destination === dir);
  if (!m || m.Source !== hostDir) return { ok: false, why: `the store's directory ${dir} is not mounted from ${hostDir}${m ? ` (from ${m.Source})` : ""}` };
  return { ok: true, hostFile: `${hostDir}/${name}`, why: "" };
}
/** The allowed Web Push hosts the gateway was started with (its default: @default); null when its
 *  environment could not be read. */
export function webpushHosts(env) {
  if (!Array.isArray(env)) return null;
  const v = env.find((e) => e.startsWith("GATEWAY_WEBPUSH_ALLOWED_HOSTS="))?.slice(30);
  return (v ?? "@default").split(",").map((h) => h.trim()).filter(Boolean);
}
/** The gateway's built-in Web Push hosts, what `@default` stands for (its egress.rs). */
const DEFAULT_WEBPUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "*.notify.windows.com"];
/** Whether the gateway's list `hosts` admits `host`, matched as the gateway does: entries
 *  lowercased, `@default` expanded, exact or `*.suffix` strictly below the suffix. Null: unknown. */
export function hostAllowed(hosts, host) {
  if (!Array.isArray(hosts)) return null;
  const h = host.toLowerCase();
  return hosts.flatMap((e) => (e === "@default" ? DEFAULT_WEBPUSH_HOSTS : [e.toLowerCase()])).some((e) => (e.startsWith("*.") ? h.length > e.length - 1 && h.endsWith(e.slice(1)) : h === e));
}
/** Whether the gateway was started in open mode: GATEWAY_ALLOWED_CONTROLLERS is exactly `*`. */
export function openMode(env) {
  if (!Array.isArray(env)) return { ok: false, why: "the gateway's environment is not readable" };
  const v = env.find((e) => e.startsWith("GATEWAY_ALLOWED_CONTROLLERS="))?.slice(28);
  const entries = (v ?? "").split(/[,\s]+/).filter(Boolean);
  return entries.length === 1 && entries[0] === "*" ? { ok: true, why: "" } : { ok: false, why: `GATEWAY_ALLOWED_CONTROLLERS is ${v === undefined ? "unset" : JSON.stringify(v)}` };
}
/** One replacement of the gateway's store: a checked stop (`stop()` gives { ok, why }), then the
 *  store as it is kept (`read()`), `bytes` written, and `start(stopRecord)` (gives { ok, why }).
 *  A failed stop reads, writes and starts nothing. */
export async function replaceStore({ stop, read, write, start }, bytes) {
  const s = stop();
  if (!s.ok) return { ok: false, why: `the gateway was not shown stopped (${s.why}); nothing written, nothing started` };
  const kept = read();
  write(bytes);
  const r = await start(s);
  return r.ok ? { ok: true, kept } : { ok: false, kept, why: `the restart was not shown (${r.why})` };
}
/** A measurement with a restore that runs whatever happens to it: the measurement's error, if
 *  any, and whether the restore succeeded (`restore` gives { ok, why } or throws). */
export async function withRestore(measure, restore) {
  let error = null, restored;
  try { await measure(); } catch (e) { error = e?.message ?? String(e); } finally {
    try { restored = await restore(); } catch (e) { restored = { ok: false, why: e?.message ?? String(e) }; }
  }
  return { error, restored };
}
/** The first sweep that can concern registrations made by `registeredAt` (ms): one that dropped
 *  handles at or after `registeredAt + ttl` seconds. Earlier drops (another run's handles) are not
 *  it; an unknown TTL or an unreadable log is no sweep. */
export function qualifyingSweep(ev, registeredAt, ttl, notBefore = 0) {
  if (!ev.ok) return { ok: false, why: `the gateway's log could not be read: ${ev.why}` };
  if (!Number.isFinite(ttl) || !Number.isFinite(registeredAt)) return { ok: false, why: "the TTL or the registration time is unknown" };
  const s = ev.sweeps.find((x) => x.at >= Math.max(registeredAt + ttl * 1000, notBefore) && x.dropped > 0);
  return s ? { ok: true, at: s.at, why: "" } : { ok: false, why: "no sweep that dropped handles after the registrations aged past the TTL" };
}
/** An account's wake record from HEXISTS (a number, or a failed reading) and HGET of WAKE_HANDLES. */
export function wakeRecordOf(exists, text) {
  if (typeof exists !== "number") return { state: "failed", why: exists?.failed };
  if (exists === 0) return { state: "absent" };
  try { return { state: "present", record: JSON.parse(text) }; } catch { return { state: "failed", why: String(text).slice(0, 120) }; }
}
/** The wake record the mediator holds for `did` (mediator store: HSET WAKE_HANDLES <hash of did>). */
export async function wakeRecord(redisContainer, did, docker = DOCKER()) {
  const h = await didHash(did);
  const exists = await redisInt(redisContainer, ["HEXISTS", "WAKE_HANDLES", h], docker);
  let text = "";
  if (exists === 1) {
    const { execFileSync } = await import("node:child_process");
    try { text = execFileSync(docker[0], [...docker.slice(1), "exec", redisContainer, "redis-cli", "--raw", "HGET", "WAKE_HANDLES", h], { encoding: "utf8" }).trim(); } catch (e) { text = e.message; }
  }
  return wakeRecordOf(exists, text);
}
/** A container's log since `since` (ISO): each line with docker's receive time, ANSI stripped;
 *  or why it could not be read (never an empty log). */
export async function readLog(container, since, docker = DOCKER()) {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(docker[0], [...docker.slice(1), "logs", "--timestamps", "--since", since, container], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error || r.status !== 0) return { ok: false, why: (r.error?.message ?? r.stderr ?? `exit ${r.status}`).trim().slice(0, 120) };
  return { ok: true, lines: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter(Boolean).map((l) => { const i = l.indexOf(" "); return { at: Date.parse(l.slice(0, i)), text: l.slice(i + 1) }; }) };
}
/** The echo sender's lines in a log read (vti-push-gateway sender.rs logs platform, mediator,
 *  count), all of them, each with its time from `writtenAt` (the request's write on the socket):
 *  notes for the record. `names` labels known DIDs. A failed read is said so, never as zero lines. */
export function echoReport(read, writtenAt, names = {}) {
  if (!read.ok) return [`the gateway's log could not be read: ${read.why}`];
  if (!Number.isFinite(writtenAt)) return ["the request's write is not on record: no window"];
  const echo = read.lines.filter((l) => l.text.includes("echo-sender:"));
  const field = (t, f) => new RegExp(`${f}="?([^\\s"]+)`).exec(t)?.[1];
  const after = echo.filter((l) => l.at >= writtenAt).length;
  return [`${echo.length} echo lines in the gateway's log since the case began: ${echo.length - after} before the request was written, ${after} at or after it (${new Date(writtenAt).toISOString()})`,
    ...echo.map((l) => { const m = field(l.text, "mediator"); return `  echo ${l.at >= writtenAt ? "+" : ""}${l.at - writtenAt} ms: platform ${field(l.text, "platform")}, mediator ${names[m] ?? m?.slice(0, 40)}, count ${field(l.text, "count")}`; })];
}
/** Wait until `fn()` gives something truthy, at most `timeoutMs`; its value, or null. */
export async function until(fn, timeoutMs, everyMs = 20) {
  for (const end = performance.now() + timeoutMs; ; await new Promise((r) => setTimeout(r, everyMs))) {
    const v = await fn();
    if (v) return v;
    if (performance.now() >= end) return null;
  }
}
/** What changed between two metric readings; when either reading failed, or a counter went down
 *  (a restart), not measured (never zeros, never totals or negatives taken for a change). */
export const delta = (a, b) => (a?.unavailable !== undefined ? { notMeasured: `before: ${a.unavailable}` } : b?.unavailable !== undefined ? { notMeasured: `after: ${b.unavailable}` }
  : Object.keys(a).some((k) => (b[k] ?? 0) < a[k]) ? { notMeasured: "a counter went down: the process restarted between the readings" }
  : Object.fromEntries(Object.keys(b).filter((k) => b[k] !== (a[k] ?? 0)).map((k) => [k, b[k] - (a[k] ?? 0)])));
/** Wait for an event, at most `ms`: seen with its value, or a note that the wait timed out. */
export async function waitFor(fn, ms, what) {
  const value = await until(fn, ms);
  return value ? { seen: true, value } : { seen: false, note: `timed out after ${ms} ms waiting for ${what}` };
}
/** A counter's rise from a valid starting value read before the act: `read()` gives a metrics
 *  reading, `{ unavailable }` when it failed. A failed reading is no value (never 0); a series
 *  missing from a valid reading is 0. Without a valid start the observation is not measured. */
export async function counterRise(read, name, { tries = 3 } = {}) {
  let start = null, why = "";
  for (let i = 0; i < tries && start === null; i++) {
    const r = await read();
    if (r?.unavailable === undefined) start = r[name] ?? 0;
    else why = r.unavailable;
  }
  if (start === null) return { measured: false, note: `not measured: no valid starting value of ${name} (${why})` };
  return { measured: true, start, rose: async () => { const r = await read(); return (r[name] ?? 0) > start; } };
}
/** The store readings a queue id judgement rests on, from the last reading of a bounded wait:
 *  present or failed is the reading; still absent when the wait ended is no reading (open). */
export const storeEvidence = (r) => (r.state === "absent" ? [] : [r]);
