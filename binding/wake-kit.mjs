// wake-kit.mjs — test-bench tools for live-wake-probe.mjs (dev only).
//
// Not a library building block and not a second wire: the probe needs to
// read what the mediator answers to `messaging/wake/set` and
// `messaging/wake/request` (TSP frames from the mediator's own VID), which
// vti-wire.mjs refuses by design, so the probe's parties run on this kit and
// vti-wire.mjs stays as it is. Deposits are packed with the same two calls and
// the same addressing (`depositAddressing`) as vti-wire.mjs.
//
// Three tools:
//   · `signAuthentication` — an eddsa-jcs-2022 proof with proofPurpose
//     `authentication` (the library's diSign writes `assertionMethod`), built
//     from the library's JCS, hash and base58; checked by `verifyProof`, by the
//     library's diVerify (offline test) and by the mediator itself (probe).
//   · `Party` — one identity at one mediator: ATM login, a socket, Trust Tasks
//     sent bare over TSP to the mediator, deposits, and a record of every frame
//     that arrives (mediator answer, peer mail, DIDComm message of the
//     mediator), each with the queue id it arrived under.
//   · `queueIdOf` — the id the mediator stores a TSP message under,
//     hex(SHA-256(UTF-8(base64url(inner bytes)))).
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { authenticateToMediator, MediatorSession, multibase, didKey, didPeer, identityOfKid, pack as didcommPack, jwk } from "@openvtc/vti-didcomm-js";
import { pack as tspPack, unpack as tspUnpack, packRouted, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { jcs } from "../lib/dist/core.js";
import { sha, base58, fromBase58, b64uOf, rand, cat } from "../lib/dist/crypto.js";
import { peer2Of } from "../lib/dist/shared-connect.js";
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
  accessList: "https://trusttasks.org/spec/messaging/access-list/update/0.1",
  pushWake: "https://trusttasks.org/spec/push/wake/0.2",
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
export function newPeer2(relays = []) {
  const edSecret = rand(32), xSecret = rand(32);
  return identityOf(peer2Of(ed25519.getPublicKey(edSecret), x25519.getPublicKey(xSecret), relays, { assertion: false }), edSecret, xSecret);
}

/** Test-bench signer: eddsa-jcs-2022 under `purpose` (default authentication). */
export async function signAuthentication(doc, id, { purpose = "authentication", created = new Date().toISOString().slice(0, 19) + "Z", vm = id.edVm, key = id.edSecret } = {}) {
  const cfg = { type: "DataIntegrityProof", cryptosuite: "eddsa-jcs-2022", created, verificationMethod: vm, proofPurpose: purpose };
  if ("@context" in doc) cfg["@context"] = doc["@context"];
  const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(doc))));
  return { ...doc, proof: { ...cfg, proofValue: "z" + base58(ed25519.sign(hashData, key)) } };
}
/** Checks an eddsa-jcs-2022 proof against the Ed25519 key `issuer` lists under authentication. */
export async function verifyProof(doc, issuer) {
  try {
    const { proof, ...rest } = doc;
    const k = keysOf(issuer);
    if (proof?.cryptosuite !== "eddsa-jcs-2022" || proof.verificationMethod !== k.edVm) return false;
    const { proofValue, ...cfg } = proof;
    const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(rest))));
    return ed25519.verify(fromBase58(proofValue.slice(1)), hashData, k.edPub);
  } catch { return false; }
}

/** A Trust Task document of `type` from `id` to `mediatorDid`, signed for authentication unless `sign` says otherwise. */
export async function taskDoc(type, payload, id, mediatorDid, { sign = {}, issuedAt = new Date(), issuer = id.did } = {}) {
  const doc = { id: `urn:uuid:${crypto.randomUUID()}`, type, issuer, recipient: mediatorDid, issuedAt: issuedAt.toISOString().slice(0, 19) + "Z", payload };
  return sign === null ? doc : signAuthentication(doc, id, sign);
}

/** `doc` in the Trust Tasks DIDComm envelope, authcrypted from `id` to the mediator (returns the message id and the JWE). */
export async function didcommTask(doc, id, mediatorDid) {
  const med = keysOf(mediatorDid);
  const message = { id: crypto.randomUUID(), type: "https://trusttasks.org/binding/didcomm/0.1/envelope", from: id.did, to: [mediatorDid], created_time: Math.floor(Date.now() / 1000), body: doc };
  return { id: message.id, jwe: await didcommPack({ message, sender: { kid: id.xKid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPub) }, recipient: { kid: med.xKid, publicJwk: jwk.publicJwk("X25519", med.xPub) } }) };
}

/** The mediator's own DIDComm frames get their raw text recorded (for the ack id) before the stock handling. */
class RecordingSession extends MediatorSession {
  async _dispatchFrame(result, text) {
    if (result.senderDid === identityOfKid(this.mediator.did)) await this.onMediatorFrame?.(result.message, text);
    return super._dispatchFrame(result, text);
  }
}

/** One identity at one mediator. `log` receives every event with its time and this party's name. */
export class Party {
  constructor(name, id, mediatorDid, { log = () => {} } = {}) {
    Object.assign(this, { name, id, mediatorDid, log });
    this.peers = new Map();     // did → Ed25519 public key of a counterpart whose mail this party opens
    this.mail = [];             // { qid, from, text, at }
    this.answers = new Map();   // threadId → { doc, at }
    this.mediatorMsgs = [];     // DIDComm from the mediator: { qid, message, at }
    this.unopened = [];         // { qid, sender, why }
    this.medEd = keysOf(mediatorDid).edPub;
  }
  async login() {
    this.auth = await authenticateToMediator({ mediatorDid: this.mediatorDid, clientDid: this.id.did, clientKid: this.id.xKid, clientX25519Private: this.id.xSecret, clientX25519Public: this.id.xPub, netPolicy: LOCAL_ONLY });
    return this;
  }
  async connect() {
    if (!this.auth) await this.login();
    this.session = new RecordingSession({
      mediator: this.auth.mediator, mediatorJwt: this.auth.accessToken, netPolicy: LOCAL_ONLY,
      client: { did: this.id.did, kid: this.id.xKid, privateKey: this.id.xSecret, publicKey: this.id.xPub },
      onTspFrame: (qb2) => this.#tsp(qb2), onError: () => {}, onMediatorMessage: () => {},
    });
    this.session.onMediatorFrame = async (message, text) => {
      this.mediatorMsgs.push({ qid: hex(await sha(te.encode(text))), message, at: Date.now() });
      // a refusal of a task sent over TSP comes back as a DIDComm problem report threaded to it
      if (message.type?.endsWith("/problem-report") && message.pthid) this.answers.set(message.pthid, { doc: { type: "problem-report", payload: { code: message.body?.code } }, at: Date.now() });
    };
    await this.session.connect();
    return this;
  }
  close() { try { this.session?.close(); } catch { /* teardown */ } this.session = null; }
  /** A TSP frame: the mediator's answer, or mail from a known peer; anything else stays queued (throw). */
  async #tsp(qb2) {
    const text = b64uOf(qb2), qid = hex(await sha(te.encode(text)));
    let sender = "unknown";
    try { sender = decodeEnvelope(qb2).envelope.sender; } catch { /* unreadable */ }
    const fromMediator = sender === this.mediatorDid;
    const signPub = fromMediator ? this.medEd : this.peers.get(sender);
    if (!signPub) { this.unopened.push({ qid, sender, why: "unknown sender" }); throw new Error("unknown sender"); }
    const got = await tspUnpack(qb2, { receiverDecryptionKey: this.id.xSecret, senderSigningKey: signPub });
    if (got.receiver !== this.id.did || got.messageType !== "direct") { this.unopened.push({ qid, sender, why: `${got.messageType} for ${got.receiver}` }); throw new Error("not for me"); }
    if (fromMediator) {
      const doc = JSON.parse(td.decode(got.payload));
      this.answers.set(doc.threadId ?? doc.payload?.threadId ?? `?${qid}`, { doc, at: Date.now(), qid });
      this.log(`${this.name} ← mediator ${doc.type?.split("/spec/")[1] ?? doc.type} ${doc.payload?.code ?? ""}`);
    } else {
      this.mail.push({ qid, from: sender, text: td.decode(got.payload), at: Date.now() });
      this.log(`${this.name} ← mail from ${sender.slice(0, 28)}… qid ${qid.slice(0, 12)}`);
    }
  }
  /** Send a Trust Task document bare over TSP to the mediator and wait for the answer threaded to it. */
  async task(doc, { timeoutMs = 5000 } = {}) {
    const m = await tspPack(te.encode(JSON.stringify(doc)), this.id.did, this.mediatorDid, { senderSigningKey: this.id.edSecret, receiverEncryptionKey: this.auth.mediator.x25519Pub });
    this.answers.delete(doc.id);
    const t0 = performance.now();
    this.session.sendBinary(m.bytes);
    for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
      const a = this.answers.get(doc.id);
      if (a) return { doc: a.doc, ms: performance.now() - t0 };
    }
    return { doc: null, ms: performance.now() - t0 };
  }
  /** The same over DIDComm on this party's socket (an administrator signs as its session DID this way). */
  async taskDidcomm(doc, { timeoutMs = 5000 } = {}) {
    const { id, jwe } = await didcommTask(doc, this.id, this.mediatorDid);
    this.session.send(jwe);
    const r = await this.session.waitFor(id, timeoutMs, { from: this.mediatorDid }).catch(() => null);
    return { doc: r ? (r.message.body?.type ? r.message.body : { type: r.message.type, payload: r.message.body }) : null };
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
    if (send) this.session.sendBinary(out);
    return { predicted, innerHash: hex(await sha(inner.bytes)), outerBytes: out };
  }
  /** Re-send exactly these bytes (a deposit packed once, sent twice). */
  resend(bytes) { this.session.sendBinary(bytes); }
}

/** wake_requests_total / wake_rings_total by outcome and messages_forwarded_total, read inside the container (the metrics endpoint answers 127.0.0.1 only). */
export async function metrics(container, docker = (process.env.DOCKER ?? "docker").split(" ")) {
  const { execFileSync } = await import("node:child_process");
  const script = 'exec 3<>/dev/tcp/127.0.0.1/7037; printf "GET /mediator/v1/metrics HTTP/1.0\\r\\nHost: 127.0.0.1\\r\\n\\r\\n" >&3; cat <&3';
  const out = execFileSync(docker[0], [...docker.slice(1), "exec", container, "bash", "-c", script], { encoding: "utf8" });
  const m = {};
  for (const [, name, outcome, n] of out.matchAll(/^(wake_requests_total|wake_rings_total)\{outcome="([^"]+)"\} (\d+)/gm)) m[`${name === "wake_rings_total" ? "ring" : "req"}:${outcome}`] = Number(n);
  for (const [, n] of out.matchAll(/^messages_forwarded_total (\d+)/gm)) m.forwarded = Number(n);
  return m;
}
/** What changed between two metric readings. */
export const delta = (a, b) => Object.fromEntries(Object.keys(b).filter((k) => b[k] !== (a[k] ?? 0)).map((k) => [k, b[k] - (a[k] ?? 0)]));
