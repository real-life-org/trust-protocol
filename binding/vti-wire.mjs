// vti-wire.mjs — the concrete MediatorWire over vti-didcomm-js 0.13.0
// and vti-tsp-js 0.4.0, TSP 1.0 (profile 0.29 §7: TSP framing, CESR demux, ack translation and
// the M-2 duty live HERE, below the adapter's byte boundary).
//
// Responsibilities:
//   · take the wire identity's RAW seed from the carrier context's
//     connection (the lib's software key binding, released only by
//     seedKeys with exportConnectionSeed), never from the root, and check
//     that it is the context's connection DID
//   · ATM auth under the CONNECTION DID; one socket per principal; the
//     one wire identity sends and collects (profile 0.29 §1a)
//   · deposit in the sending form of profile 0.29 §3a, in the mode the
//     adapter names (depositAddressing of the lib says who addresses
//     whom), packed anew for every attempt (RLTP-VTI-7110); the payload
//     is the binding envelope the adapter built (RLTP-VTI-3150):
//       routed  inner TSP 1.0 `direct` connection DID → peer's
//               connection DID (HPKE-Base to its key, signed by the
//               connection DID), inside an outer routed message
//               connection DID → C, route [peer's connection DID],
//               sealed to the key C's DID document names first under
//               keyAgreement as resolved at the last authentication or
//               renewal (RLTP-VTI-7120)
//       direct  the inner message alone (RLTP-VTI-3120)
//     both on the connection DID's session
//   · onDeliver hands the adapter the payload bytes of a TSP 1.0
//     `direct` message (M-2: the raw received bytes, passed truthfully)
//     with its authenticated sender VID (RLTP-VTI-7140), and keeps the
//     payload-digest → mediator-queue-id translation for acks; control (XRFI/XRFA/XRFD), padding and any other message
//     type is logged, acked and never delivered; so is a frame of
//     any other major version (Rev 3 included), which the library refuses
//     from its version marker before any key is touched
//   · delete-to-ack stays the ADAPTER's conclude: the stock 0.13.0
//     session acks right after the consumer returns — we override that
//     dispatch so the ack fires only when the adapter says so.

import { WebSocket } from "ws";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import {
  authenticateToMediator, MediatorSession, multibase, didKey, identityOfKid,
} from "@openvtc/vti-didcomm-js";
import { pack as tspPack, unpack as tspUnpack, packRouted, decodeEnvelope } from "@openvtc/vti-tsp-js";
import { depositAddressing, WireError } from "../lib/dist/adapters/vti-mediator.js";
import { sha } from "../lib/dist/crypto.js";
import { seedKeys } from "../lib/dist/keys-seed.js";
import { connectionSeed } from "../lib/dist/adapters/vti-mediator-software-keys.js";

const te = new TextEncoder();
const hexOf = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The raw keys of a connection DID from its 32-byte Ed25519 seed, as vti-tsp-js and
 *  vti-didcomm-js take them (X25519 by toMontgomery). */
function wireIdentityOfSeed(edSecret) {
  const edPublic = ed25519.getPublicKey(edSecret);
  const xSecret = ed25519.utils.toMontgomerySecret(edSecret);
  const xPublic = x25519.getPublicKey(xSecret);
  const did = `did:key:${multibase.encodeMultikey(multibase.MULTICODEC.ED25519_PUB, edPublic)}`;
  const doc = didKey.resolve(did).didDocument;
  const agreementId = doc.keyAgreement?.[0]?.id ?? doc.keyAgreement?.[0];
  return { did, kid: agreementId, edSecret, edPublic, xSecret, xPublic };
}

/** The wire identity of a carrier context's connection: the released seed, checked against the
 *  connection DID the context names. */
function wireIdentityOf(connection, did) {
  const conn = wireIdentityOfSeed(connectionSeed(connection));
  if (conn.did !== did) throw new Error("createVtiWire: the released key is not the connection DID's");
  return conn;
}

/** The wire identity (the connection DID) of one relationship × carrier,
 *  including RAW secrets — for tests that act as the counterpart. Opens
 *  the context through seedKeys, as a host does. */
export async function deriveWireIdentities(rootIkm, mediatorDid, nonce) {
  const context = await seedKeys(rootIkm, { exportConnectionSeed: true }).carrierContext(nonce, mediatorDid);
  return { conn: wireIdentityOf(context.connection, context.connection.did), context };
}

/** Public TSP keys of a peer did:key, resolved offline. */
export function peerKeys(did) {
  const doc = didKey.resolve(did).didDocument;
  const agreementId = doc.keyAgreement?.[0]?.id ?? doc.keyAgreement?.[0];
  const methods = doc.verificationMethod ?? [];
  const agreement = methods.find((vm) => vm.id === agreementId);
  const signing = methods.find((vm) => vm.id !== agreementId);
  return {
    signPub: multibase.decodeMultikey(signing.publicKeyMultibase).key,
    encPub: multibase.decodeMultikey(agreement.publicKeyMultibase).key,
  };
}

/** Delete-to-ack under the ADAPTER's control: the stock session acks
 *  a TSP frame the moment the consumer returns (0.13.0
 *  `_dispatchTspFrame`, with a session-level `_seen` dedup);
 *  here the frame is only handed off — `ackTsp` fires when the
 *  adapter concludes. The adapter's three registers own absorption,
 *  so the session-level dedup is dropped too. */
const PROBLEM_REPORT = "https://didcomm.org/report-problem/2.0/problem-report";
/** Mediator 0.45 with local direct delivery off (RLTP-VTI-3120). */
const DIRECT_DELIVERY_DENIED = "e.p.direct_delivery.denied";

/** The connection DID's session: TSP frames go to the adapter under its
 *  control (above); the mediator's own problem reports — how mediator 0.45
 *  refuses a deposit in mode direct (`e.p.direct_delivery.denied`) — go
 *  to `onProblem` before the stock handling. */
class RltpMediatorSession extends MediatorSession {
  async _dispatchTspFrame(qb2, text) {
    if (!this.onTspFrame) return;
    try { await this.onTspFrame(qb2, text); } catch (e) {
      if (process.env.RLTP_WIRE_DEBUG) console.error("[wire] tsp dispatch failed:", e?.message ?? e);
    }
  }
  async _dispatchFrame(result, text) {
    const m = result.message;
    if (result.senderDid === identityOfKid(this.mediator.did) && m?.type === PROBLEM_REPORT) {
      try { this.onProblem?.(m.body ?? {}); } catch { /* a sink's failure is not the session's */ }
    }
    return super._dispatchFrame(result, text);
  }
  /** Acks in messages-received of at most ACK_BATCH ids each: Message
   *  Pickup 3.0 sets no bound, and a mediator may refuse a long list whole
   *  (Affinidi's from 0.52 on: more than 100, reported as
   *  w.m.protocol.pickup.messages_received.limit), after which every
   *  document is handed again. */
  async ackTsp(ids) {
    for (let i = 0; i < ids.length; i += ACK_BATCH) await this._ackReceived(ids.slice(i, i + ACK_BATCH));
  }
}
const ACK_BATCH = 100;

/**
 * Build the MediatorWire the adapter's factory expects.
 * One wire = one principal's mediation relationship (§5a.10).
 *
 * @param {Object} cfg
 * @param {{did: string, carrier: string}} cfg.connection  the connection side
 *        of the relationship's carrier context (KeyProvider.carrierContext(N, C)),
 *        nothing else of it: C is its `carrier`; its key is released only by a
 *        provider that lets it go (seedKeys with exportConnectionSeed), else the
 *        wire fails here
 * @param {string}     cfg.peerDid       counterpart's CONNECTION did:key, the
 *        `id` without `#tsp` of its delivery hint (profile 0.29 §1b,
 *        RLTP-VTI-1240): the receiver of every message this side sends, the
 *        sender of every message it accepts, the `recipient` of every carried
 *        document (counterpart())
 * @param {(line: string) => void} [cfg.log]  sink for frames that are not
 *        delivered and for the adapter's log (default: stderr)
 * @param {string}     [cfg.depositMode] overrides RLTP_WIRE_DEPOSIT (default
 *        `routed`: follow the adapter's mode; `direct` forces the fallback)
 * @param {Object}     [cfg.transport]   test seam: `{ fetch, resolve,
 *        WebSocketImpl }` replace the network (ATM HTTP, DID resolution,
 *        socket); omitted, the real ones are used
 */
export async function createVtiWire(cfg) {
  if (cfg.rootIkm !== undefined) throw new Error("createVtiWire: takes the carrier context's connection, never the root");
  // the connection read once: the key, the DID and C come from the same reading
  const given = cfg.connection;
  const connection = Object.freeze({ did: given?.did, carrier: given?.carrier });
  const conn = wireIdentityOf(given, connection.did);
  const mediatorDid = connection.carrier;

  let session = null;
  let consumer = null;
  const log = cfg.log ?? ((line) => console.error(line));
  const transport = cfg.transport ?? {};
  const WebSocketImpl = transport.WebSocketImpl ?? WebSocket;
  const atmSeams = {
    ...(transport.fetch ? { fetch: transport.fetch } : {}),
    ...(transport.resolve ? { resolve: transport.resolve } : {}),
  };
  const ackMap = new Map();       // adapter payload-digest → mediator queue-id (sha256 of qb64 text)
  // the counterpart's identity is never this side's own (RLTP-VTI-1227)
  if (typeof cfg.peerDid !== "string") {
    throw new Error("createVtiWire: no peerDid — the counterpart has no wire identity at C (RLTP-VTI-1235)");
  }
  if (cfg.peerDid === conn.did) {
    throw new Error("createVtiWire: the counterpart identity is this side's own connection DID (RLTP-VTI-1227)");
  }
  const peer = peerKeys(cfg.peerDid);
  // net policy for the advertised mediator endpoints (vti-didcomm-js
  // netPolicy; replaces the deprecated `allowInsecure`); the same policy guards the socket
  const netPolicy = process.env.MEDIATOR_ALLOW_INSECURE
    ? { allowInsecure: true, allowPrivate: true } : undefined;
  // Deposit form (RLTP_WIRE_DEPOSIT, or cfg.depositMode):
  //   routed  (default) follow the mode the adapter names on each deposit —
  //           `routed`, or `direct` after the switch of RLTP-VTI-3130
  //   direct  force the fallback for every deposit (measurement)
  const depositMode = cfg.depositMode ?? process.env.RLTP_WIRE_DEPOSIT ?? "routed";
  if (!["routed", "direct"].includes(depositMode)) {
    throw new Error(`RLTP_WIRE_DEPOSIT: unknown mode ${depositMode}`);
  }
  // a refusal of direct delivery the mediator sent on the session (problem
  // report e.p.direct_delivery.denied): the carrier does not carry the
  // fallback form, and the switch is one-way (RLTP-VTI-3130), so every
  // later deposit in mode direct fails as WireError('direct-refused') for
  // the life of this wire, and directRefused() says so from the moment the
  // report arrived; the adapter records it in the relationship's send
  // state, which carries it across openings (RLTP-VTI-3120, Open Issue 2).
  // Any other problem report is logged and consumed (§5)
  let directRefusal = null;
  const onProblem = (body) => {
    const code = body.code ?? "unknown";
    if (code === DIRECT_DELIVERY_DENIED) directRefusal = code;
    log(`[wire] the mediator reported a problem (${code}): ${body.comment ?? ""}${directRefusal ? "; direct deposits refused from now on" : " (consumed)"}`);
  };
  // queueEmpty(): frames the session has received but not yet handed to
  // the adapter, and when the last TSP frame arrived
  let dispatching = 0;
  let lastFrameAt = 0;
  // a frame the adapter did not take since the socket last opened: it waits
  // at the mediator, which offers it again only at the next open; until
  // then queueEmpty() is false, so on a stable socket the switch is held
  // back (fail-safe). One wire serves exactly one adapter instance.
  let leftBehind = false;
  const QUIET_MS = 1000;

  async function ensureSession(accessToken, mediator) {
    if (session) return session;
    session = new RltpMediatorSession({
      mediator,
      mediatorJwt: accessToken,
      client: { did: conn.did, kid: conn.kid, privateKey: conn.xSecret, publicKey: conn.xPublic },
      WebSocketImpl,
      netPolicy,
      onTspFrame: async (qb2, text) => {
        lastFrameAt = Date.now();
        dispatching++;
        try {
          await dispatchFrame(qb2, text);
        } catch (e) {
          if (e?.consumer) {
            leftBehind = true;
            if (process.env.RLTP_WIRE_DEBUG) console.error("[wire] adapter refused a frame:", e.cause?.message ?? e.cause);
            return;
          }
          // a frame that cannot be opened (another major version included),
          // or one from another sender or for another relationship, is
          // refused for good: logged (type and sender VID from the cleartext
          // envelope where it reads, no secrets) and acked, so it does not
          // stay in the queue (RLTP-VTI-7140)
          let sender = "unknown";
          try { sender = decodeEnvelope(qb2).envelope.sender || "unknown"; } catch { /* undecodable */ }
          log(`[wire] TSP frame from ${sender} refused: ${e?.message ?? "unreadable"} (acked and dropped)`);
          try { await session.ackTsp([hexOf(await sha(te.encode(text)))]); } catch { /* the next delivery re-covers */ }
        } finally { dispatching--; lastFrameAt = Date.now(); }
      },
      onError: () => {},
      onClose: () => scheduleReconnect(),
    });
    session.onProblem = onProblem;
    await session.connect();
    // live delivery pushes what the mediator holds from now on: the quiet
    // period of queueEmpty() starts at the open, not at the epoch
    opened();
    return session;
  }

  // A socket that closed under the session is opened again in the
  // background (single-flight); the call that found it closed fails as
  // unreachable, so the adapter keeps the deposit or the ack intent and
  // retries — never a silent success on a dead socket (ws drops a send
  // after close without an error).
  // A drop of the socket (onClose) schedules a reconnect with backoff,
  // so a side that only receives comes back without a send of its own;
  // after close() no timer runs. Every path shares one reconnect.
  let reconnecting = null;
  let reconnectTimer = null;
  let backoff = 0;
  let wireClosed = false;
  function opened() { lastFrameAt = Date.now(); leftBehind = false; backoff = 0; }
  function reconnect() {
    if (session?.isOpen) return Promise.resolve();
    if (!session || wireClosed) return Promise.reject(new WireError("unreachable", "no session"));
    reconnecting ??= session.connect().then(opened).finally(() => { reconnecting = null; });
    return reconnecting;
  }
  function scheduleReconnect() {
    if (wireClosed || reconnectTimer) return;
    const delay = Math.min(50 * 2 ** backoff, 30_000);
    backoff++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      reconnect().catch(() => scheduleReconnect());
    }, delay);
    reconnectTimer.unref?.();
  }
  function openSession() {
    if (session?.isOpen) return session;
    if (session) reconnect().catch(() => scheduleReconnect());
    throw new WireError("unreachable", "the connection DID's socket is closed");
  }

  async function dispatchFrame(qb2, text) {
    if (!consumer) return;
    const mediatorQid = hexOf(await sha(te.encode(text)));
    // strip the TSP frame: the adapter's byte boundary is the payload, the
    // binding envelope, passed truthfully (M-2) with the sender TSP
    // authenticated (RLTP-VTI-7140). TSP 1.0: HPKE-Base to our connection
    // key; the sender is proven by the outer signature under the peer's
    // connection key and the sender VID the confidential payload carries
    // (ESSR; no sender key in the KEM). The library opens major version 1
    // only: any other major version, Rev 3 included, a sender VID in the
    // payload other than the envelope's, and a NULL sender VID are refused
    // here, before the consumer
    const got = await tspUnpack(qb2, {
      receiverDecryptionKey: conn.xSecret,
      senderSigningKey: peer.signPub,
    });
    if (got.sender !== cfg.peerDid || got.receiver !== conn.did) {
      throw new Error("TSP frame for another relationship");
    }
    // The library opens every message kind; only an application message
    // of kind `direct` carrying bytes reaches the adapter. Anything else
    // is authenticated but never delivered: it is logged and acked so it
    // leaves the queue (the stock session's rule for frames refused for
    // good). Relationship frames (XRFI/XRFA/XRFD, referral inside an
    // invite) and padding are not acted on — the binding runs no TSP
    // relationship state.
    const refuse = async (what) => {
      log(`[wire] TSP ${what} from ${got.sender} not delivered (acked and dropped)`);
      await session.ackTsp([mediatorQid]);
    };
    if (got.messageType === "control") {
      const ref = got.control?.referral ? "+referral" : "";
      return refuse(`control/${got.control?.controlType ?? "unknown"}${ref}`);
    }
    if (got.messageType === "padding") return refuse("padding");
    if (got.messageType !== "direct") return refuse(`refused: unsupported message type ${JSON.stringify(got.messageType)}`);
    if (got.payload.length === 0) return refuse("refused: direct message with empty payload");
    const payload = new Uint8Array(got.payload);
    const payloadQid = hexOf(await sha(payload));
    ackMap.set(payloadQid, mediatorQid);
    // the adapter's own failure is not a refusal of the frame: unacked, redelivered
    let took;
    try { took = await consumer(payload, got.sender); } catch (e) { throw Object.assign(new Error("consumer failed"), { consumer: true, cause: e }); }
    // not taken (the adapter's queue is full, or it is retired): the frame
    // stays with the mediator, which offers it again at the next open
    if (took === false) leftBehind = true;
  }

  // C's key as resolved at the last authentication or token renewal of the
  // connection DID's session (RLTP-VTI-7120): every outer layer packed
  // after that is sealed to it
  let mediatorInfo = null;

  /** The last frames' sizes and modes, for the probes' measurements. */
  const sent = [];

  const wire = {
    connectionDid: conn.did,

    async authChallenge() {
      // the ATM handshake is one call in the vti lib; the adapter's
      // two-step shape is satisfied with a staged marker
      return { challenge: "vti-staged", sessionId: "vti-staged" };
    },

    async authenticate() {
      const auth = await authenticateToMediator({
        mediatorDid: mediatorDid,
        clientDid: conn.did,
        clientX25519Private: conn.xSecret,
        clientX25519Public: conn.xPublic,
        netPolicy,
        ...atmSeams,
      });
      mediatorInfo = auth.mediator;
      if (session) {
        // a renewal: the session's own DIDComm traffic (acks, live
        // delivery) and its next reconnect use what was just resolved
        session.mediator = auth.mediator;
        session.mediatorJwt = auth.accessToken;
        // reconnect with the renewed token, joining a reconnect already
        // running (never a second socket); the quiet period starts anew
        if (!session.isOpen) await reconnect();
      }
      await ensureSession(auth.accessToken, auth.mediator);
      return {
        accessToken: auth.accessToken,
        accessExpiresAt: (auth.accessExpiresAt ?? 0) * 1000 || Date.now() + 600_000,
        refreshToken: auth.refreshToken ?? "",
        refreshExpiresAt: (auth.refreshExpiresAt ?? 0) * 1000 || Date.now() + 86_400_000,
      };
    },

    async refresh() {
      // silent renewal = re-run the handshake (decision 4: no port event)
      return this.authenticate();
    },

    async keylistUpdate() {
      // the dev mediator routes on the authenticated connection DID
      // (measured in ref-04); a coordinate-mediation keylist is not
      // required for did:key clients. Recorded as a no-op with note.
    },

    async deposit(_token, bytes, adapterMode = "routed") {
      const mode = depositMode === "routed" ? adapterMode : depositMode;
      const addr = depositAddressing(mode, conn.did, cfg.peerDid, mediatorDid);
      // inner: TSP 1.0 direct, connection DID → peer's connection DID,
      // HPKE-Base to its key, signed by the connection DID (RLTP-VTI-1120, 3110)
      const inner = await tspPack(bytes, addr.inner.sender, addr.inner.receiver, {
        senderSigningKey: conn.edSecret,
        receiverEncryptionKey: peer.encPub,
      });
      if (mode === "routed") {
        if (!mediatorInfo) throw new WireError("unreachable", "not authenticated");
        openSession();
        // outer: routed, connection DID → C, route [peer's connection DID],
        // sealed to C's key as last resolved (RLTP-VTI-1120, 3110, 3115, 7120)
        const outer = await packRouted(inner.bytes, [...addr.outer.route], addr.outer.sender, addr.outer.receiver, {
          senderSigningKey: conn.edSecret,
          receiverEncryptionKey: mediatorInfo.x25519Pub,
        });
        sent.push({ mode, payload: bytes.length, inner: inner.bytes.length, outer: outer.bytes.length });
        if (process.env.RLTP_WIRE_DEBUG) console.error(`[wire] deposit routed ${bytes.length}B → inner ${inner.bytes.length}B → outer ${outer.bytes.length}B`);
        openSession().sendBinary(outer.bytes);
        return;
      }
      // direct: the inner message alone, on the same session (RLTP-VTI-3120)
      if (directRefusal) {
        throw new WireError("direct-refused", `the mediator refuses direct delivery (${directRefusal})`);
      }
      const s = openSession();
      sent.push({ mode, payload: bytes.length, inner: inner.bytes.length, outer: null });
      if (process.env.RLTP_WIRE_DEBUG) console.error(`[wire] deposit direct ${bytes.length}B → ${inner.bytes.length}B`);
      s.sendBinary(inner.bytes);
    },

    /** The statement of RLTP-VTI-7150 (RLTP-VTI-3130's "no frame pending at the mediator"), as far as the
     *  wire can tell: the connection DID's session is open, no received
     *  frame is still on its way to the adapter, no frame the adapter did
     *  not take has been left with the mediator since the socket last
     *  opened, and no TSP frame arrived (nor did the socket open) for
     *  QUIET_MS (1 s) — live delivery pushes what the mediator holds
     *  right after the socket opens, so a quiet open socket is taken as a
     *  drained queue. */
    queueEmpty() {
      return Boolean(session?.isOpen) && dispatching === 0 && !leftBehind && Date.now() - lastFrameAt >= QUIET_MS;
    },

    /** RLTP-VTI-3120: true from the moment the mediator's refusal of
     *  direct delivery arrived (the adapter reads it and records it in the
     *  relationship's send state). */
    directRefused() { return directRefusal !== null; },

    /** RLTP-VTI-1240: the counterpart's connection DID. */
    counterpart() { return cfg.peerDid; },

    log(line) { log(line); },

    /** Sizes of the frames deposited so far (payload, inner, outer bytes). */
    sentFrames() { return sent.map((f) => ({ ...f })); },

    async ackReceived(_token, queueIds) {
      const mediatorIds = queueIds.map((q) => ackMap.get(q)).filter(Boolean);
      if (mediatorIds.length === 0) return;
      // on a closed socket the ack would vanish: fail, so the intent stays
      const s = openSession();
      await s.ackTsp(mediatorIds);
      // the socket may have died while the ack was packed and sent: ws
      // drops it silently, so fail and keep the intent
      if (!s.isOpen) { openSession(); }
      for (const q of queueIds) ackMap.delete(q);
    },

    onDeliver(cb) { consumer = cb; },

    close() {
      wireClosed = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      try { session?.close(); } catch { /* teardown */ }
    },
  };
  // the DID the adapter checks is the one the session runs under, and stays so
  Object.defineProperty(wire, "connectionDid", { value: conn.did, writable: false, configurable: false, enumerable: true });
  return wire;
}
