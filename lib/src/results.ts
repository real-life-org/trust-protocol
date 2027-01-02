// results — one closed result type for acts, one for reception, one error
// class for infrastructure (lib Stage 2, note §4.4).
//
// "Nothing to do" is ok with empty outbound. A committed act with open
// follow-up work is success plus a duty. Store and provider failures are
// InfraError; programming errors and broken invariants throw. Human text
// is the app's, made from the code.
import type { HolderEvent } from './events.js'
import type { Outbound } from './ports.js'

/** What resume(when) hands out: retries and due duties, in the engine's
 *  fixed order, and when to call again (absent: nothing is due). While work is
 *  left it names the time it was called with, and is to be called again at once:
 *  over a store that bounds a commit, one resume does no more than fits into one. */
export interface ResumeResult { outbound: Outbound[], events: HolderEvent[], nextDueAt?: number }

/** Why an act was refused; `ref` on the result may name the rule. */
export type ActError =
  // shared-connect (shared-connect-holder.ts)
  | 'link-invalid' | 'enactment-unknown' | 'enactment-closed' | 'not-pending' | 'concurrent' | 'keys-missing'
  /** sharedconnect.back: the link this side answered carried no card of the inviter, so nothing opens without a carrier */
  | 'no-card'
  /** sharedconnect.back: the back-code would not fit one QR code (`BACK_BUDGET`; a long name in the proposal) */
  | 'code-too-long'
  | 'unknown-contact'
  /** a lifting contact act with `ifJoined`: an entry or a relationship was joined into the contact since the caller read it */
  | 'contact-joined'
  | 'no-own-channel'
  | 'tuple-deactivated'
  | 'already-given'
  | 'in-flight'
  | 'scope-exhausted'
  | 'stale-issuance'
  | 'actid-conflict'
  /** an act came with an actId under the prefix the engine keeps for gated acts (engine.ts `GATED_PREFIX`) */
  | 'actid-reserved'
  /** a gated act: the journal holds an entry under its id that is not a gated act's (an app's act, written
   *  before the prefix was kept) */
  | 'actid-foreign'
  /** a gated act (engine.ts): the request it answers was outside its window at the time of the decision */
  | 'outside-window'
  /** login.confirm (login/holder.ts): the name or the picture the person was shown is no longer the one of the
   *  own profile */
  | 'profile-changed'
  /** a login act (login/holder.ts): the service's verified log is not the one held and does not continue it */
  | 'service-newer'
  /** a login act: the service is held under another DID */
  | 'service-moved'
  /** a login act: the service, as verified or as held, is deactivated */
  | 'service-deactivated'
  /** login.deactivated: nothing is held for this service, and nothing is kept for one the person never confirmed */
  | 'service-unknown'
  /** a human act came without the actId the app must mint (note §4.2) */
  | 'actid-missing'
  | 'log-missing'
  /** the anchor mapping needs the holder's community anchor (register.community, Identity §5.4) */
  | 'no-community'
  /** trust.set / trust.setClass anchorMapping on: the contact came from a shared-connect enactment over a link, the two never met (A3) */
  | 'not-met'
  /** membership.foundPersonal: the personal community exists (register.community is set) */
  | 'already-founded'
  /** membership.invite: the personal community takes no member but its founder (Identity §2, Access 5950) */
  | 'personal-community'
  | 'unknown-digest'
  /** own.take: more records or envelopes in one call than it takes */
  | 'own-too-many'
  /** prompt.decide: no open prompt has this id */
  | 'unknown-prompt'
  /** prompt.decide: the prompt's expiresAt is not after when; tick removes it */
  | 'prompt-expired'
  /** trust.merge: the manual merge joins at most one entry (6640), and
   *  never relationships the binding rule keeps apart (6605) */
  | 'not-mergeable'
  /** `trust.rename`: the name is empty, longer than PETNAME_MAX code points, or holds control characters */
  | 'bad-name'
  /** sharedconnect.rename: the enactment opened a contact; name the contact (`trust.rename`) */
  | 'has-contact'
  /** sharedconnect.rename: the enactment did not complete, so it has no party to name */
  | 'not-complete'
  /** identity.addDevice: not a device name of 6.2 (Identity §5.5) */
  | 'device-name-invalid'
  /** identity.addDevice: the register already holds the name (Identity §5.5, SHOULD) */
  | 'device-name-held'
  /** identity.addDevice: a revoked name is never given again (Identity §5.5) */
  | 'device-name-revoked'
  /** identity.revokeDevice: the register holds no such device name */
  | 'unknown-device'
  /** identity.rotate: the log replica does not hold the lineage through the
   *  current generation (Identity §5.4, Access RLTP-ACC-5980); the rotation
   *  stays pending until it does */
  | 'log-behind'
  /** identity.rotate: the log's head is no generation of this register's
   *  lineage (another genesis, or a head the register does not follow) */
  | 'log-diverged'
  /** identity.rotate: the log answered failure; the rotation stays pending */
  | 'log-failure'
  /** setProfile: the body breaks 6430/6435 or its image 6475 */
  | 'profile-invalid'
  /** encounter: a card that fails Encounter 6 (schema, version, challenge,
   *  keys, proof) or is not of the profile the act needs (displayed for a
   *  scan, sent and addressed to an own challenge's anchor for a capture) */
  | 'card-invalid'
  /** encounter.show, encounter.scan: the carrier nonce of the offer is not
   *  32 bytes in canonical base64url, or the register already holds it as
   *  a carrier or pair nonce (Identity §7a.3: fresh) */
  | 'carrier-nonce-invalid'
  /** encounter.scan: this displayed code was scanned already: its
   *  challenge is in a record (5.3, 5170) */
  | 'already-scanned'
  /** encounter.capture: the bound challenge resolves unknown (5460) */
  | 'gate-expired'
  /** encounter: the own challenge is future-dated beyond the skew (5390) */
  | 'gate-future'
  /** encounter.capture: the challenge was consumed by another enactment (5440) */
  | 'consumed-challenge'
  /** encounter.capture: the same counterparty with other material (5450) */
  | 'card-mismatch'
  /** encounter.counter: no enactment record of the contact to issue on */
  | 'no-record'
  /** encounter.counter: the own step credential is issued already */
  | 'already-issued'
  /** membership: no such group, or the holder holds no role in it the act needs */
  | 'unknown-group'
  /** membership.vouch: no consent pair held for this member (Access 5.3) */
  | 'no-evidence'
  /** membership.vouch: the admitting member's own vouch never counts beside its admission */
  | 'own-admission'
  /** membership.found: a genesis admits under the rule of one; a stricter rule needs policy.change */
  | 'threshold-unsupported'
  /** membership: the holder is not (yet, or no longer) a member by its own log, and only a member authors */
  | 'not-yet-canonical'
  /** membership: the operation would exceed the entry bound (Access 5330) */
  | 'oversize'
  /** introduction: no such act, or not in a state that allows the step */
  | 'unknown-act'
  /** introduction.request: the mediator's ack-delay declaration is not held (Delivery 4.4) */
  | 'no-declaration'
  /** a message, an invitation or the start of an introduction act toward
   *  a relationship the holder has blocked (Message Tasks RLTP-MSG-6410) */
  | 'blocked'
  /** message.send: the tuple is not ready — no document of the
   *  counterpart was accepted on it yet (Message Tasks RLTP-MSG-5020); the
   *  app keeps the message unsent and sends it once the contact view says
   *  `canMessage` */
  | 'not-ready'
  /** message.send: the text is not 1 to 4096 code points, or replyTo is no
   *  lowercase UUID v4 (Message Tasks 3.2) */
  | 'message-invalid'

export type ActResult =
  /** nextDueAt: duty work this act opened or unblocked, or the first retry
   *  or send deadline of a document it issued (a repeat: of its live
   *  documents), or of the acknowledgement a receipt hands out, is due then (`when`: now) — call resume at that time
   *  (engine.ts). Of a tick `when` also where something over is left for
   *  want of room in one commit: call tick again at once, then resume */
  | { ok: true, outbound: Outbound[], events: HolderEvent[], nextDueAt?: number,
    /** what became of each thing handed in, where an act takes several (takeOwn: `TakeDetail`) */
    detail?: unknown }
  | { ok: false, code: ActError, ref?: string }

/** What `reportBatch` answers: `taken`, how many reports from the front were applied and committed together, and one
 *  result for each of them, in order: what `report` would have answered it. The reports after them are not applied;
 *  the caller hands them in again. There are such where the batch was longer than `REPORT_BATCH_MAX`, or larger than
 *  the store's one commit carries; at least one is taken of a batch that has one, or the call rejects. */
export interface ReportBatchResult { taken: number, results: ActResult[] }

/** One document of a journaled act, as replay(actId, when) sees it:
 *  `live` is whether a repeat of the act at `when` would hand it out again
 *  (neither delivered nor failed, and not past its sender lifetime or the
 *  horizon at max(when, lastWhen)); deliveryStatus(digest) has the rest. */
export interface ReplayOutbound { readonly digest: string, readonly live: boolean }

/** The journaled result of one human act (note §4.2): what the act's
 *  commit answered. For sendMessage, the `message.sent` event carries
 *  `mid` and `digest`; `at` is the commit time the message's `sentAt` was
 *  taken from (whole seconds below it). */
export interface ActReplay {
  readonly actId: string
  /** the act's commit */
  readonly commitSeq: string
  /** the holder time of the act's commit (max(when, lastWhen) then) */
  readonly at: number
  /** the act's events as the commit announced them */
  readonly events: readonly HolderEvent[]
  /** the act's documents, in the act's order */
  readonly outbound: readonly ReplayOutbound[]
}

/** replay(actId, when): the journaled result, or `unknown-act` when the
 *  journal holds no act under the id — never committed, or past the
 *  journal's retention. A pure read: nothing runs, nothing commits. */
export type ReplayResult =
  | { readonly ok: true, readonly result: ActReplay }
  | { readonly ok: false, readonly code: 'unknown-act' | 'actid-missing' }

/** Receiver failure dispositions (Delivery §6.2), by the stage that names them. */
export type ReceiveFailure =
  | 'oversize'             // stage 1
  | 'malformed'            // stages 2, 4, 5, 7
  | 'decryption-failed'    // stage 3
  | 'wrong-recipient'      // stage 5
  | 'unknown-type'         // stage 6
  | 'validation-failed'    // stages 6 (the entry's proof declaration), 8, 9
  | 'stale-issuance'       // stages 8, 9
  | 'gate-future'          // stage 9
  | 'consumed-challenge'   // stage 9
  /** the one transient failure (Delivery RLTP-DEL-5820, 6270, 6280): nothing
   *  committed, no ack, no cache entry; the carrier keeps the document and the
   *  receiver evaluates it afresh when it is delivered again, never concluded
   *  (`concludable()` of the VTI adapter). Every other failure is terminal. */
  | 'rate-limited'         // stage 8

export type ReceiveStageNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/**
 * The outcome of receive(env, when). `unique`: the effect committed,
 * with its ack first among `outbound` where the type acknowledges (a
 * delivery-ack itself is terminal and earns none), then the documents
 * the effect issued. `duplicate-known`: the stored ack is re-sent
 * byte-identical (none for a terminal document); nothing commits beyond
 * a raised lastWhen. `failed`: nothing took effect and nothing commits.
 * `discarded`: the document's chunk met a receiver resource limit (Trust
 * 5365, reason `resource-limit`) or, authenticated, violated the assembly
 * rules so that its whole delivery is rejected (5260–5310, 5500, 5510,
 * reason `rejected`): the open assembly is dropped and the discarded
 * delivery's salt held as the lower bound (5366), committed; no cache entry, no ack, no event
 * (Delivery 6290–6305).
 */
export type ReceiveResult =
  | { disposition: 'unique', digest: string, type: string, outbound: Outbound[], events: HolderEvent[], /** as on ActResult */ nextDueAt?: number }
  | { disposition: 'duplicate-known', digest: string, outbound: Outbound[] }
  | { disposition: 'discarded', digest: string, type: string, reason: 'resource-limit' | 'rejected', ref?: string, /** as on ActResult, where the state left behind set a time */ nextDueAt?: number }
  | {
    disposition: 'failed', reason: ReceiveFailure, stage: ReceiveStageNo, digest?: string,
    /** local diagnosis of a key failure, never a disposition of its own
     *  (Delivery §5, §6.2): 'unknown' — an rkid this holder never issued,
     *  failed(malformed) at stage 2; 'retired' — a tombstone (or a key
     *  marked retired), failed(decryption-failed) at stage 3 */
    key?: 'unknown' | 'retired'
    /** the rule the document failed, where its task handler names one
     *  (TaskRefusal.ref), e.g. RLTP-TRU-6118 */
    ref?: string
    /** as on ActResult, where the refusal committed something that set a time (a refused document that was
     *  a sign of life, Trust 6a) */
    nextDueAt?: number
  }

export type InfraErrorCode =
  | 'store-read'
  | 'store-commit'
  /** experimental, rows test stocks only (testing.ts): a commit would be larger than a record store carries
   *  (RECORD_LIMITS); refused before the store was called, nothing was written. A resume answers it by doing less
   *  (engine.ts) and throws it only where nothing smaller helps */
  | 'store-capacity'
  /** `reportBatch`, where commits have a bound: too large for one commit were all of the reports, a half, a quarter and
   *  so on, and every number up to REPORT_SEARCH_MAX (32); at least one number was not tried and may fit, so this is
   *  no `store-capacity`. That takes 34 reports or more: of fewer every number is tried. Nothing was
   *  written. Hand the reports in again at most 32 at a time, in order; the same batch again costs the same and is answered the same on the same stock */
  | 'batch-search-limit'
  /** experimental, rows test stocks only (testing.ts): the stock contradicts itself; the engine is locked and
   *  rejects every later call with this code */
  | 'store-damaged'
  /** experimental, logical rows test stocks only (testing.ts): the stock is written under another row key than the
   *  one handed in; nothing was written, and the stock opens under its own key */
  | 'store-row-key'
  /** experimental, logical rows test stocks only (testing.ts): this library has no rule for the stock's head (a
   *  format, a row family, a version of one or a member it does not know); nothing was written. Usually another
   *  version of the library wrote it and opens it. Not always: a stock whose first filling never ended answers so
   *  too and opens nowhere, and whether the rest of such a head is sound is not judged. The engine is not locked:
   *  every later call reads the head anew and is refused before anything runs, for as long as the stock is so */
  | 'store-unsupported'
  /** the commit may or may not have landed; re-read and consult the act journal */
  | 'unknown-commit-outcome'
  /** the store kept answering `conflict` past the retry bound (RetryPolicy.commitAttempts) */
  | 'commit-conflict'
  | 'key-provider'
  | 'log'
  | 'access'
  /** testing mode only (createHolder's `invariants: true`): a commit would
   *  break an invariant of invariants.ts; nothing committed, the
   *  violations are the cause */
  | 'invariant-violated'
  /** the holder was closed (a lock, the end of a process): it runs nothing
   *  more, and nothing it issued authorizes a hand-over (Delivery
   *  RLTP-DEL-6125, 6130) */
  | 'closed'

/** A failure of a port the host provides, never of the protocol. */
export class InfraError extends Error {
  readonly code: InfraErrorCode
  constructor (code: InfraErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? code, options)
    this.name = 'InfraError'
    this.code = code
  }
}

/** The WebCrypto handle lacks what the library needs; raised when a
 *  holder is built, never at import (note §3 Crypto). */
export class CryptoUnavailableError extends Error {
  /** the algorithms (or 'subtle' itself) that are missing, in a fixed order */
  readonly missing: readonly string[]
  constructor (missing: readonly string[]) {
    super(`WebCrypto lacks: ${missing.join(', ')} (needs Ed25519, X25519, HKDF, HMAC, AES-GCM, SHA-256)`)
    this.name = 'CryptoUnavailableError'
    this.missing = Object.freeze([...missing])
  }
}
