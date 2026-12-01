// login/holder — the login on the holder: opening a request a service
// shows, and deciding it. Experimental.
//
// What one call can cause:
//
//   open(link)       two GETs (the service's log, then the Request Object),
//                    outside the engine's queue; once the holder is closed
//                    `open` begins neither, reads no clock and hands out
//                    nothing (`step`). For a service the person
//                    logged into whose log is now deactivated, the gated act
//                    `login.deactivated`: after a conflict the engine may
//                    begin more than one commit, at most one lands, and
//                    with it a journal entry, commitSeq and lastWhen. No
//                    POST. Nothing else is written and nothing is sent.
//                    Where the store fails that commit (an unknown outcome,
//                    conflicts past the bound), `open` throws the engine's
//                    error, as a decision does; the next `open` reads what
//                    the store then holds.
//   confirm(request, give)
//                    no GET; the gated act `login.confirm`: per attempt of
//                    the engine, of the key provider: for a first login
//                    four keys and two signatures (the first entry of the
//                    identifier's log, the token), for a later one one key
//                    and one signature; commits
//                    begun as above, at most one landing (the journal entry
//                    of the decision; for a first login the service and the
//                    person's identifier toward it, for a later one the
//                    service's head), and after it at most one POST: the
//                    ID token, the `state` and the identifier's log
//                    A key provider that fails, or that does not hold
//                    the key of the identifier kept, is not an answer but
//                    a throw; nothing is written or sent
//   cancel(request)  no GET; the gated act `login.cancel`: commits begun as
//                    above, at most one landing (the journal entry of the
//                    decision, and for a service the person logged into
//                    its head), and after it at most one POST,
//                    `user_cancelled`
//   logins()         a read
//
// A commit that lands is announced to the holder's listeners, as every
// commit is (after the POST of the act has started); and any call of the
// engine first settles a commit of unknown outcome that an earlier call
// left, which may announce that one.
//
// Every commit and every POST goes through `Engine.gated`; this module has
// no other way to the store or to the transport's `post`.
//
// An attempt is what the service calls one: its `state` under the SCID of
// its verified log. The decision about an attempt is kept in the act
// journal, in the commit of the act, under a key the app does not choose:
// a hash of the SCID and the `state`, so that the journal does not say in
// the clear at which service the person decided. The engine keeps the ids
// of gated acts to itself (`GATED_PREFIX`) and marks their journal entries;
// an entry an app's act left under such an id in an earlier journal is told
// apart (`request-blocked`), not taken for a decision. So the engine itself holds
// that an attempt is decided once per store, for as long as the journal
// keeps the act: the same decision again is answered from the journal and
// sends nothing, another decision is refused (`request-decided`), across
// two handles on one request, a restart and a new scan. `open` does not
// show an attempt that is decided, where it gets that far: a service that
// cannot be reached or a request that has run out is refused for that.
//
// From `open` to the POST one rule says whether a checked request may be
// acted on at a time (`actable`): the window of its claims, and the time
// from which the service's verified log holds. A clock set back behind
// either opens nothing. The answer of a confirmation stands under the
// window of its token as well (`iat` up to but excluding `exp`).
//
// The person's identifier toward a service is written at the first
// confirmation and kept in the commit of that act, with the service; every
// later login signs under the identifier kept. Its keys come from the key
// provider (`loginLogKey`), which is handed the verified service of the
// checked request and nothing a caller names.
//
// Name and picture go into the token from the own profile of the state the
// commit follows, never from the caller, each only where the person left
// it on, and only as they were shown when the request was opened
// (`profileGiven`, `profile-changed`).
//
// What a transport answers (to a GET, to the POST) is taken once (`taken`):
// each part read a single time into a value of this module, and that value
// is what is checked and what is used.
//
// A handle is a frozen object with what the app shows; what was checked
// (the verified service, the claims) is kept in a table of this holder and
// reached through the handle alone. After a restart the table is empty.
//
// A service that takes none of the wallet's DID methods gets no error
// response: `open` refuses and nothing is sent or written, so that a scan
// alone never posts and a signed code never fills the journal. (The login
// profile names `subject_syntax_types_not_supported`; it is not sent.)
//
// Every hash and every signature check of the login runs on the WebCrypto
// handle the holder resolved (`ports.crypto`), never on the platform's
// beside it.
//
// The person's identifier is did:vh, fixed.

import { b64uOf, jcs } from '../core.js'
import { isBytes } from '../caller-input.js'
import { create, loginKeys, multikey, toJsonl } from '../did-log/log.js'
import { vh } from '../did-log/profiles.js'
import { jwsSignWith, jwsVerify } from '../jws.js'
import { PROFILE_LIMITS } from '../profile.js'
import { InfraError } from '../results.js'
import type { ActError } from '../results.js'
import { GATED_PREFIX } from '../engine.js'
import type { Engine, Gate, GatedApplied, GatedDef, GatedRefusal, GatedResult, PrepareCtx, Prepared } from '../engine.js'
import type { HolderState, LoginIdentity, Millis } from '../state.js'
import { admit, advance, refusal } from './state.js'
import { DID_LOG_FIELD, REQUEST_MEDIA_TYPE, SERVICE_KEY_FRAGMENT, checkRequestObject, onOrigin, readLink, subjectSupported, windowHolds, type RequestClaims } from './profile.js'
import type { LoginLogKey } from './keys.js'
import { locate, serviceOf, verifyService, type ServiceFacts, type VerifiedService } from './service.js'
import { LOGIN_LIMITS, type Fetched, type Transport } from './transport.js'

/** The method of the person's identifier toward a service. */
export const SUBJECT_METHOD = 'did:vh'

/** What the login needs beside the holder's ports: the way to reach a service, the clock (one time base with
 *  the `when` of the app's other calls), and the wallet's address a login link starts with. */
export interface LoginPorts {
  transport: Transport
  now: () => Millis
  appLink: string
}

/** What of the own profile a login gives a service: the name, and the picture as an embedded image. Frozen. */
export interface LoginProfile { readonly name?: string, readonly picture?: string }

/** A request a service showed, as the app may show it: the service's host, the name the service gives itself
 *  (its own statement, where it gives one), the end of the attempt, and what of the own profile a confirmation
 *  gives the service unless the person turns it off (`confirm`). Frozen; nothing in it leads back to what was
 *  checked. */
export interface LoginRequest {
  readonly host: string
  readonly name?: string
  readonly expiresAt: Millis
  readonly profile: LoginProfile
}

/** Which of name and picture a confirmation gives; each is given unless it is `false`. */
export interface LoginGive { name?: boolean, picture?: boolean }

export type OpenRefusal =
  /** the holder is closed */
  | 'closed'
  /** not a login link of this wallet */
  | 'link-invalid'
  /** the service's log could not be fetched */
  | 'log-unavailable'
  /** the log is not a valid log of the service's DID */
  | 'service-invalid'
  /** the log may be valid, and this code does not support something in it */
  | 'service-unsupported'
  /** the log is not the one held for this service and does not continue it */
  | 'service-newer'
  /** the service is held under another DID */
  | 'service-moved'
  | 'service-deactivated'
  /** the Request Object could not be fetched, or not as `application/oauth-authz-req+jwt` */
  | 'request-unavailable'
  | 'request-invalid'
  /** the service takes none of the wallet's DID methods */
  | 'method-unsupported'
  /** this attempt was decided before (in this opening or an earlier one) */
  | 'request-decided'
  /** the journal holds an act of the app under the id of this attempt (written before such ids were kept) */
  | 'request-blocked'
  | 'outside-window'

export type Opened =
  | { ok: true, request: LoginRequest }
  | { ok: false, reason: OpenRefusal, detail?: string }

/** What a service answered to a POST, read by `readReply`: its status; for a 200 the return address, only where
 *  it lies on the service's own origin; for a refusal its verdict on the person's log where it gave one. Or
 *  the transport's error: the service's confirmation is missing, which is not a failed login. */
export type LoginReply =
  | { status: number, returnTo?: string, didLogResult?: string, heldVersionId?: string }
  | { error: string }

export type LoginSent =
  | { state: 'started', reply: LoginReply }
  | { state: 'not-sent', why: 'nothing-to-send' | 'closed' | 'window' | 'clock' }
  | { state: 'unknown' }

/**
 * The answer to a decision, four things apart:
 * - refused (`ok: false`): nothing was written and nothing sent;
 * - decided: by this call (`now`) or by an earlier one (`before`: the same
 *   decision again; nothing is sent, and whether the earlier call sent is
 *   not known here);
 * - sent: whether the transport's `post` was called;
 * - the service's reply, for `started` alone.
 * A commit of unknown outcome is not an answer but a throw
 * (`InfraError('unknown-commit-outcome')`): this call sent nothing, and
 * whether the attempt is decided the next `open` of the same code says,
 * where the service can be reached and the request has not run out.
 */
export type LoginDecision =
  | { ok: true, decided: 'now' | 'before', sent: LoginSent }
  | { ok: false, code: 'unknown-request' | 'request-decided' | 'request-blocked' | 'service-newer' | 'service-moved' | 'service-deactivated' | 'outside-window' | 'profile-changed' | 'keys-missing' }

export interface HolderLogin {
  open (link: unknown): Promise<Opened>
  /** The person said yes. `give` turns the name or the picture off (both are given by default); anything in it
   *  but booleans is the caller's error and rejects with a TypeError. `profile-changed`: the name or the picture
   *  that would be given is not the one the request showed any more, nothing was written or sent, and the app
   *  opens the request again. `keys-missing`: the key provider has no `loginLogKey`. */
  confirm (request: unknown, give?: LoginGive): Promise<LoginDecision>
  cancel (request: unknown): Promise<LoginDecision>
}

/** One service the person logged into, as the app shows it. */
export interface LoginView { host: string, service: string, identifier: string, deactivated: boolean }

// ── the attempt ────────────────────────────────────────────────────────

const te = new TextEncoder()
const hashOf = async (subtle: SubtleCrypto, x: unknown): Promise<string> => b64uOf(new Uint8Array(await subtle.digest('SHA-256', te.encode(jcs(x)))))
/** The key of an attempt: what the service calls one, under the SCID of its verified log, as a hash of both.
 *  `state` is 1 to 512 visible ASCII characters (`checkRequestObject`), so `jcs` takes it. */
export const attemptKey = (subtle: SubtleCrypto, scid: string, state: string): Promise<string> => hashOf(subtle, { scid, state })
/** The key of the act that decides an attempt, and the base of the key of the one that keeps a deactivated head
 *  (`keepDeactivated` takes the first one free in the journal). */
const decisionKey = (attempt: string): string => `login:attempt:${attempt}`
const deactivationKey = async (subtle: SubtleCrypto, scid: string, head: string): Promise<string> =>
  `login:deactivated:${await hashOf(subtle, { head, scid })}`

/** What was checked for one request, reached through its handle alone. */
interface Checked {
  readonly service: VerifiedService
  readonly claims: Readonly<RequestClaims>
  /** the key of the attempt, computed when the request was opened from the verified SCID and the checked `state` */
  readonly attempt: string
  /** what of the own profile the handle showed */
  readonly profile: LoginProfile
}

// ── name and picture ───────────────────────────────────────────────────

/** Login profile, section 7: the longest picture, in characters of its data URI. */
export const PICTURE_MAX = 100_000
/**
 * The data URI of a picture: one of the three kinds, and base64 in its one
 * spelling (RFC 4648, section 4), so that it decodes to at least one byte
 * and to nothing else: whole groups of four characters, the last one padded
 * where the bytes do not fill it, and no bits left over in a padded group.
 * Whether the bytes are a picture of the kind named is the service's to
 * check (login profile, section 7).
 */
const PICTURE = /^data:image\/(?:webp|png|jpeg);base64,(?:(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)$/

/**
 * The one rule for what of an own profile a login can give a service: the
 * name, where it is text within the profile's bound, counted as the
 * profile counts it (code points); the picture, only as
 * `data:image/(webp|png|jpeg);base64,...` whose base64 decodes, of at most
 * `PICTURE_MAX`
 * characters, never a remote address. What does not fit is left out. The
 * handle of an opened request shows this, and the token is written from
 * it. Never throws; the result is frozen.
 */
export function profileGiven (body: unknown): LoginProfile {
  const b = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const name = Object.hasOwn(b, 'name') ? b.name : undefined
  const image = Object.hasOwn(b, 'image') ? b.image : undefined
  return Object.freeze({
    ...(typeof name === 'string' && name !== '' && [...name].length <= PROFILE_LIMITS.name ? { name } : {}),
    ...(typeof image === 'string' && image.length <= PICTURE_MAX && PICTURE.test(image) ? { picture: image } : {}),
  })
}

// ── the answer ─────────────────────────────────────────────────────────

/** Login profile, section 4: an ID token holds for this long after its `iat`, in seconds. */
export const TOKEN_LIFETIME_S = 300

/** The last millisecond a did:vh log can write as a `versionTime`: its year has four digits (did-log `timeOf`). */
const LAST_LOG_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
/**
 * A time of a preparation at which no answer is prepared: at or past the
 * request's end (the decision is never earlier than its preparation, so it
 * lies outside the window too), or one no log entry can carry.
 */
const tooLate = (claims: Pick<RequestClaims, 'exp'>, ms: Millis): boolean => Math.floor(ms / 1000) >= claims.exp || ms > LAST_LOG_MS

/** A time in whole seconds, as a did:vh log writes it. */
const isoSeconds = (ms: Millis): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z')

/** What `login.confirm` prepared against one state: the answer, or why there is none to prepare. */
type Answer =
  /** the state refuses the confirmation; `apply` says why, by the same rule */
  | { readonly kind: 'none' }
  | { readonly kind: 'keys-missing' }
  /** the time of the preparation is one at which none is prepared (`tooLate`) */
  | { readonly kind: 'late' }
  /** the identifier the token is signed under (the one held, or the one written for a first login), the token,
   *  and its window in whole seconds */
  | { readonly kind: 'answer', readonly identity: LoginIdentity, readonly token: string, readonly iat: number, readonly exp: number }

/** The switches of a confirmation, from its bound input. */
const gives = (input: unknown): { name: boolean, picture: boolean } => {
  const i = input as { name?: unknown, picture?: unknown } | null
  return { name: i?.name === true, picture: i?.picture === true }
}

/**
 * The one rule for "this state takes the confirmation of this checked
 * request": the rule for the service's head (`refusal`), and for what is
 * given of the own profile that it is what the request showed. The
 * preparation asks it before it derives a key, and `apply` decides with it.
 */
function confirmRefusal (state: Readonly<HolderState>, facts: ServiceFacts, checked: Checked, input: unknown): ActError | null {
  const why = refusal(state.logins, facts)
  if (why !== null) return `service-${why}`
  const now = profileGiven(state.profile.body), give = gives(input)
  if ((give.name && now.name !== checked.profile.name) || (give.picture && now.picture !== checked.profile.picture)) return 'profile-changed'
  return null
}

/**
 * A key as a preparation holds it, from what the provider answered: the
 * public key copied, the signing function read once and applied to the
 * object it came on (`Reflect.apply`: nothing is read from the function). What is no key (32 bytes and a function) throws.
 */
function heldKey (who: string, k: unknown): LoginLogKey {
  const o = k as { publicKey?: unknown, sign?: unknown } | null
  const publicKey = o?.publicKey, sign = o?.sign
  if (!isBytes(publicKey) || publicKey.length !== 32 || typeof sign !== 'function') throw new Error(`${who}: the key provider answered no key`)
  return Object.freeze({ publicKey: new Uint8Array(publicKey), sign: (bytes: Uint8Array) => Reflect.apply(sign, o, [bytes]) as Promise<Uint8Array> })
}

/**
 * The preparation of `login.confirm`, against one state: the person's
 * identifier toward the service (the one held; for a first login its first
 * log entry, written at `ctx.when` under the keys `update 0`, `update 1`
 * and `auth 0`), and the ID token under the head of that identifier's log,
 * signed by its authentication key. `iat` is the second of `ctx.when`.
 *
 * What the provider answers is read once (`heldKey`): the public key is
 * copied, the signing function bound to the object it came on.
 *
 * What it returns the login can use, else it throws: the head of the
 * identifier's log names exactly one key for the login (`loginKeys`, the
 * rule a service's verifier reads the key by), it is the one the provider
 * answered with, and the token verifies under that key as the log names
 * it, not under anything the provider says after it signed.
 */
async function prepareAnswer (ctx: PrepareCtx, input: unknown, carry: unknown): Promise<Answer> {
  const who = 'login.confirm'
  const { facts, checked } = checkedOf(who, input, carry)
  const state = ctx.snapshot
  if (confirmRefusal(state, facts, checked, input) !== null) return { kind: 'none' }
  const provider = ctx.keys
  if (typeof provider.loginLogKey !== 'function') return { kind: 'keys-missing' }
  if (tooLate(checked.claims, ctx.when)) return { kind: 'late' }
  // the provider is handed the verified service of the checked request, and nothing else names the service
  const key = async (role: 'update' | 'auth', index: number): Promise<LoginLogKey> => heldKey(who, await provider.loginLogKey!(checked.service, SUBJECT_METHOD, role, index))
  const subtle = ctx.crypto.subtle
  const held = Object.hasOwn(state.logins.services, facts.scid) ? state.logins.services[facts.scid]!.identity : undefined
  let identity: LoginIdentity
  if (held !== undefined) identity = held
  else {
    const [u0, u1, a0] = await Promise.all([key('update', 0), key('update', 1), key('auth', 0)])
    const log = await create({ profile: vh, updateKey: u0, next: [u1.publicKey], authKey: a0.publicKey, time: isoSeconds(ctx.when), subtle })
    identity = { log: log as unknown as LoginIdentity['log'], index: 0 }
  }
  const auth = await key('auth', identity.index)
  const first = identity.log[0] as { state?: { id?: unknown } } | undefined
  const head = identity.log[identity.log.length - 1] as { versionId?: unknown, state?: Record<string, unknown> } | undefined
  const did = first?.state?.id, versionId = head?.versionId
  if (typeof did !== 'string' || typeof versionId !== 'string' || head?.state === undefined) throw new Error(`${who}: the identifier kept for this service has no log to sign under`)
  // what a service's verifier will read: exactly one key for the login at the head, `<DID>#key-1`, and it is the provider's
  const usable = loginKeys(head.state)
  if (usable.length !== 1 || usable[0]!.id !== `${did}#${SERVICE_KEY_FRAGMENT}` || multikey(usable[0]!.raw) !== multikey(auth.publicKey)) {
    throw new Error(`${who}: the key provider does not hold the key of the identifier kept for this service`)
  }
  const iat = Math.floor(ctx.when / 1000), exp = iat + TOKEN_LIFETIME_S
  const own = profileGiven(state.profile.body), give = gives(input)
  const token = await jwsSignWith(
    { typ: 'JWT', kid: `${did}?versionId=${versionId}#${SERVICE_KEY_FRAGMENT}` },
    {
      iss: did, sub: did, aud: checked.claims.client_id, nonce: checked.claims.nonce, iat, exp,
      ...(give.name && own.name !== undefined ? { name: own.name } : {}),
      ...(give.picture && own.picture !== undefined ? { picture: own.picture } : {}),
    },
    auth.sign,
  )
  const signed = await jwsVerify(token, usable[0]!.raw, subtle)
  if (!signed.ok) throw new Error(`${who}: the token does not verify under the key of the identifier: ${signed.reason}`)
  return Object.freeze({ kind: 'answer' as const, identity, token, iat, exp })
}

/**
 * The one rule for "this checked request may be acted on at `ms`": the
 * window of its claims holds, and the service's verified log holds (a clock
 * set back behind the time from which it verifies would refuse the log that
 * was taken). `open` asks it when it hands a request out; the engine asks
 * it, as the post's `holds`, at the decision and right before the POST.
 */
const actable = (facts: ServiceFacts, claims: Pick<RequestClaims, 'iat' | 'exp' | 'nbf'>, ms: Millis): boolean =>
  windowHolds(claims, ms) && ms >= facts.validFrom

// ── the gated acts ─────────────────────────────────────────────────────

const refused = (code: ActError): GatedRefusal => ({ ok: false, code })
const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString()

/** The verified service of a carry, read through `serviceOf` (it throws for anything this library instance did
 *  not issue), and the attempt it was opened as, held against the bound input. */
function checkedOf (who: string, input: unknown, carry: unknown): { facts: ServiceFacts, checked: Checked } {
  const checked = carry as Checked
  const facts = serviceOf(checked?.service)
  const attempt = (input as { attempt?: unknown } | null)?.attempt
  if (typeof checked.attempt !== 'string' || checked.attempt === '' || attempt !== checked.attempt) {
    throw new Error(`${who}: the input does not name the attempt of the checked request`)
  }
  return { facts, checked }
}

/**
 * The gated acts of the login, for `EngineOptions.gate`.
 *
 * `login.confirm`: the person said yes. Under the one rule for the state
 * (`confirmRefusal`); a first login keeps the service with the head it was
 * verified under and the identifier written for it (`admit`), a later one
 * moves the service on to the log that was verified (`advance`) and signs
 * under the identifier kept; then the ID token, the `state` and the
 * identifier's log to the checked `redirect_uri`, within the request's
 * window and the token's.
 *
 * `login.cancel`: the person said no. Under the one rule for the service's
 * head (`refusal`); a service the person logged into moves on to the log
 * that was verified, for one the person never confirmed nothing is kept;
 * then `user_cancelled` to the checked `redirect_uri`, within the
 * request's window.
 *
 * `login.deactivated`: a verified, deactivated head of a service the person
 * logged into is kept, at a time at which its log holds. Nothing is sent.
 * The act decides on the state its commit follows: a head on another
 * branch than the one held is refused as that, and a service held as
 * deactivated already is not written a second time.
 */
export function loginGate (): Record<string, GatedDef> {
  return {
    'login.confirm': {
      prepare: prepareAnswer,
      apply (state: Readonly<HolderState>, prepared: Prepared<Answer>, input, carry): GatedApplied | GatedRefusal {
        const who = 'login.confirm'
        const { facts, checked } = checkedOf(who, input, carry)
        const no = confirmRefusal(state, facts, checked, input)
        if (no !== null) return refused(no)
        const answer = prepared.value
        if (answer.kind === 'keys-missing') return refused('keys-missing')
        if (answer.kind === 'late') return refused('outside-window')
        // a preparation is bound to the state it ran against, and this is that state: it takes the confirmation
        if (answer.kind !== 'answer') throw new Error(`${who}: no answer was prepared for a state that takes one`)
        const held = Object.hasOwn(state.logins.services, facts.scid) ? state.logins.services[facts.scid]! : undefined
        // signed under the identifier this commit keeps: the one held, or for a first login the one just written
        if (held !== undefined && answer.identity !== held.identity) throw new Error(`${who}: the answer was not prepared under the identifier held`)
        const step = held === undefined ? admit(state.logins, facts, answer.identity) : advance(state.logins, facts)
        if (!step.ok) throw new Error(`${who}: the state took the confirmation and does not take its change: ${step.why}`)
        const claims = checked.claims
        const inToken = (ms: Millis): boolean => { const s = Math.floor(ms / 1000); return s >= answer.iat && s < answer.exp }
        return {
          state: step.logins === state.logins ? state : { ...state, logins: step.logins },
          post: {
            url: claims.redirect_uri,
            body: form({ id_token: answer.token, state: claims.state, [DID_LOG_FIELD]: toJsonl(answer.identity.log as never) }),
            maxBytes: LOGIN_LIMITS.replyBytes,
            holds: (ms: Millis) => actable(facts, claims, ms) && inToken(ms),
          },
        }
      },
    },
    'login.cancel': {
      apply (state: Readonly<HolderState>, _prepared, input, carry): GatedApplied | GatedRefusal {
        const { facts, checked } = checkedOf('login.cancel', input, carry)
        const why = refusal(state.logins, facts)
        if (why !== null) return refused(`service-${why}`)
        const step = advance(state.logins, facts)
        const logins = step.ok ? step.logins : state.logins
        const claims = checked.claims
        return {
          state: logins === state.logins ? state : { ...state, logins },
          post: {
            url: claims.redirect_uri,
            body: form({ error: 'user_cancelled', state: claims.state }),
            maxBytes: LOGIN_LIMITS.replyBytes,
            holds: (ms: Millis) => actable(facts, claims, ms),
          },
        }
      },
    },
    'login.deactivated': {
      apply (state: Readonly<HolderState>, _prepared, _input, carry): GatedApplied | GatedRefusal {
        const facts = serviceOf((carry as { service?: unknown } | null)?.service)
        if (!facts.deactivated) throw new Error('login.deactivated: the verified head is not deactivated')
        // decided here, on the state this commit would follow, whatever was read before the act began
        if (!Object.hasOwn(state.logins.services, facts.scid)) return refused('service-unknown')
        // the head shown against the head held: another branch, or under another DID, is said as that
        const why = refusal(state.logins, facts)
        if (why === 'newer' || why === 'moved') return refused(`service-${why}`)
        // held as deactivated already, under a head the shown log carries: nothing to write, and nothing is written
        if (state.logins.services[facts.scid]!.deactivated === true) return refused('service-deactivated')
        const step = advance(state.logins, facts)
        if (!step.ok) return refused(step.why === 'unknown' ? 'service-unknown' : `service-${step.why}`)
        // nothing is sent, and the act still stands under the time from which the verified log holds
        return { state: { ...state, logins: step.logins }, holds: (ms: Millis) => ms >= facts.validFrom }
      },
    },
  }
}

// ── the reply ──────────────────────────────────────────────────────────

/**
 * What a transport answered, as this module's own value: each part read
 * once, so that what is checked is what is used. An error is handed on as
 * its text; a status that is no integer, or anything that is no answer, is
 * the transport's failure (`unreachable`); a type or a text that is no
 * string, or cannot be read, is empty. Never throws; the result is frozen.
 */
export function taken (answer: unknown): Fetched | { error: string } {
  const failed = Object.freeze({ error: 'unreachable' })
  try {
    if (answer === null || typeof answer !== 'object') return failed
    if ('error' in answer) {
      const error: unknown = (answer as { error: unknown }).error
      return typeof error === 'string' ? Object.freeze({ error }) : failed
    }
    const status: unknown = (answer as { status?: unknown }).status
    if (!Number.isInteger(status)) return failed
    const part = (name: 'type' | 'text'): string => {
      try { const v: unknown = (answer as Record<string, unknown>)[name]; return typeof v === 'string' ? v : '' } catch { return '' }
    }
    return Object.freeze({ status: status as number, type: part('type'), text: part('text') })
  } catch {
    return failed
  }
}

/**
 * Read what a service answered to a POST. Never throws. The answer is
 * taken once (`taken`). The return address of a 200 is handed on only
 * where it lies on the service's own origin (`onOrigin`); `did_log_result`
 * and `held_version_id` only where they are text and the status is 400.
 * Anything else in the body is not handed on.
 */
export function readReply (reply: unknown, origin: string): LoginReply {
  try {
    const r = taken(reply)
    if ('error' in r) return { error: r.error }
    let body: unknown
    try { body = JSON.parse(r.text) } catch { body = null }
    const b = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const own = (k: string): unknown => (Object.hasOwn(b, k) ? b[k] : undefined)
    const back = own('redirect_uri'), result = own('did_log_result'), held = own('held_version_id')
    return {
      status: r.status,
      ...(r.status === 200 && typeof back === 'string' && onOrigin(origin, back) ? { returnTo: new URL(back).href } : {}),
      // the service's verdict belongs to its refusal, 400, and to no other status
      ...(r.status === 400 && typeof result === 'string' ? { didLogResult: result } : {}),
      ...(r.status === 400 && typeof held === 'string' ? { heldVersionId: held } : {}),
    }
  } catch {
    return { error: 'unreachable' }
  }
}

// ── the entry ──────────────────────────────────────────────────────────

const isClosed = (e: unknown): boolean => e instanceof InfraError && e.code === 'closed'

/** Type and subtype of a Content-Type, without parameters, in lower case. */
const mediaType = (type: unknown): string => (typeof type === 'string' ? (type.split(';')[0] as string).trim().toLowerCase() : '')

/** The ports of the login as the holder uses them: each part read once, checked, and bound to the object it
 *  came on. */
export interface BoundLoginPorts {
  readonly transport: Transport
  readonly now: () => Millis
  readonly appLink: string
}

/**
 * Read the ports of the login: once, before anything is awaited, so that
 * the engine's gate (the POST, the clock) and `open` (the GETs, the clock)
 * use the same transport and the same clock whatever happens to the
 * caller's object afterwards. What is not a transport with `get` and
 * `post`, a clock and an address `readLink` takes is the caller's error.
 */
export function readLoginPorts (ports: unknown): BoundLoginPorts {
  const bad = (): never => { throw new TypeError('login needs a transport with get and post, a clock, and the wallet\'s address') }
  if (ports === null || typeof ports !== 'object') return bad()
  const p = ports as { transport?: unknown, now?: unknown, appLink?: unknown }
  const transport = p.transport, now = p.now, appLink = p.appLink
  if (transport === null || typeof transport !== 'object' || typeof now !== 'function' || typeof appLink !== 'string') return bad()
  const get = (transport as { get?: unknown }).get, post = (transport as { post?: unknown }).post
  if (typeof get !== 'function' || typeof post !== 'function') return bad()
  // an address readLink does not take throws here
  readLink('', appLink)
  return Object.freeze({
    transport: Object.freeze({ get: get.bind(transport) as Transport['get'], post: post.bind(transport) as Transport['post'] }),
    now: now.bind(ports) as () => Millis,
    appLink,
  })
}

/** The gate of the engine for a holder with the login: the login's acts, its transport and its clock. */
export const loginGateOf = (ports: BoundLoginPorts): Gate => ({ defs: loginGate(), transport: ports.transport, now: ports.now })

/** The login of one holder over its engine: the table of opened requests and the two calls. */
export function loginEntry (engine: Engine, ports: BoundLoginPorts, subtle: SubtleCrypto): HolderLogin {
  const get = ports.transport.get, now = ports.now, address = ports.appLink

  /** the requests this holder opened */
  const table = new WeakMap<object, Checked>()
  const no = (reason: OpenRefusal, detail?: string): Opened => ({ ok: false, reason, ...(detail !== undefined ? { detail } : {}) })
  const time = (): Millis => {
    const t = now()
    if (!Number.isSafeInteger(t) || t < 0) throw new TypeError(`the login's clock gave no time: ${String(t)}`)
    return t
  }
  /** the stored state, or null where the holder is closed */
  const read = async (): Promise<Readonly<HolderState> | null> => {
    try { return (await engine.snapshot()).state } catch (e) { if (isClosed(e)) return null; throw e }
  }

  /**
   * Keep a verified, deactivated head of a service the person logged into: null where the state holds it as
   * deactivated when this returns (by this act or already), or why not. What is kept and what is refused the
   * act decides, on the state its commit follows; here only an id for it is found. The deactivation is a fact
   * of the state, not of the journal: the act runs under an id that is free in the journal as it is read, and
   * where that id is taken by the time the act runs, the journal is read again and another is chosen. The
   * journal is finite, so a free id is found.
   */
  async function keepDeactivated (service: VerifiedService, facts: ServiceFacts): Promise<OpenRefusal | null> {
    const base = await deactivationKey(subtle, facts.scid, facts.head)
    for (let round = 0; round < 64; round++) {
      const state = await read()
      if (state === null) return 'closed'
      let n = 0
      while (Object.hasOwn(state.acts, GATED_PREFIX + (n === 0 ? base : `${base}:${n}`))) n++
      let r: GatedResult
      try { r = await engine.gated('login.deactivated', { scid: facts.scid, head: facts.head }, { service }, n === 0 ? base : `${base}:${n}`) } catch (e) { if (isClosed(e)) return 'closed'; throw e }
      // kept by this act; or held as deactivated already; or nothing is held for the service any more
      if (r.ok || r.code === 'service-deactivated' || r.code === 'service-unknown') return null
      // the id was taken between the reading and the act: read again
      if (r.code === 'actid-foreign' || r.code === 'actid-conflict') continue
      if (r.code === 'service-newer' || r.code === 'service-moved' || r.code === 'outside-window') return r.code
      throw new Error(`login: the act login.deactivated refused with ${r.code}`)
    }
    throw new Error('login: no free id for the act login.deactivated: the journal keeps changing')
  }

  /** what `step` answers where the holder is closed */
  const CLOSED = Symbol('closed')
  /**
   * The one place at which `open` waits, and at which a waiting reads the
   * clock (as it begins). A closed holder begins nothing
   * (no GET, no reading of the clock, no reading of the state), and where
   * the holder was closed while `open` waited, what came back is dropped:
   * `open` goes on with nothing and answers `closed`, also where the thing
   * it waited for failed because the app took it down with the holder (a
   * transport that rejects, a clock that throws).
   */
  async function step<T> (begin: () => Promise<T>): Promise<T | typeof CLOSED> {
    if (engine.closed) return CLOSED
    let value: T
    try { value = await begin() } catch (e) { if (engine.closed) return CLOSED; throw e }
    return engine.closed ? CLOSED : value
  }
  /**
   * The clock, where `open` reads it in a step of its own (not at the
   * beginning of a waiting, where `step` asks): the same rule without a
   * waiting. Between the end of a waiting and the step of `open` that
   * follows it the holder can be closed, so the holder is asked before the
   * clock is; and the clock is the app's function, so the holder is asked
   * again once it has answered or failed.
   */
  function clock (): Millis | typeof CLOSED {
    if (engine.closed) return CLOSED
    let t: Millis
    try { t = time() } catch (e) { if (engine.closed) return CLOSED; throw e }
    return engine.closed ? CLOSED : t
  }

  async function open (link: unknown): Promise<Opened> {
    const read1 = readLink(link, address)
    if (!read1.ok) return no('link-invalid', read1.reason)
    const { clientId, did, requestUri, location } = read1

    const log = await step(async () => taken(await get(location.logUrl, { maxBytes: LOGIN_LIMITS.logBytes })))
    if (log === CLOSED) return no('closed')
    if ('error' in log) return no('log-unavailable', log.error)
    if (log.status !== 200) return no('log-unavailable', `HTTP ${log.status}`)
    const verified = await step(() => verifyService(did, log.text, new Date(time()), subtle))
    if (verified === CLOSED) return no('closed')
    if (!verified.ok) return no(verified.kind === 'unsupported' ? 'service-unsupported' : 'service-invalid', verified.reason)
    const service = verified.service
    const facts = serviceOf(service)

    // the state held against the verified log, before anything else is fetched
    const before = await step(read)
    if (before === CLOSED || before === null) return no('closed')
    const standing = refusal(before.logins, facts)
    if (standing === 'newer' || standing === 'moved') return no(`service-${standing}`)
    if (facts.deactivated) {
      // a service the person logged into is kept as deactivated at once; for any other nothing is kept
      if (Object.hasOwn(before.logins.services, facts.scid) && before.logins.services[facts.scid]!.deactivated !== true) {
        const kept = await step(() => keepDeactivated(service, facts))
        if (kept === CLOSED) return no('closed')
        if (kept !== null) return no(kept)
      }
      return no('service-deactivated')
    }
    if (standing !== null) return no(`service-${standing}`)

    const fetched = await step(async () => taken(await get(requestUri, { maxBytes: LOGIN_LIMITS.requestBytes, accept: REQUEST_MEDIA_TYPE })))
    if (fetched === CLOSED) return no('closed')
    if ('error' in fetched) return no('request-unavailable', fetched.error)
    if (fetched.status !== 200) return no('request-unavailable', `HTTP ${fetched.status}`)
    if (mediaType(fetched.type) !== REQUEST_MEDIA_TYPE) return no('request-unavailable', `served as ${mediaType(fetched.type) || 'no type'}, not as ${REQUEST_MEDIA_TYPE}`)
    // the window is checked at the time after the fetch
    const request = await step(() => checkRequestObject(fetched.text.trim(), { clientId, service, nowS: Math.floor(time() / 1000), subtle }))
    if (request === CLOSED) return no('closed')
    if (!request.ok) return no('request-invalid', request.reason)
    const claims = request.claims
    if (!subjectSupported(claims, SUBJECT_METHOD)) return no('method-unsupported')
    const attempt = await step(() => attemptKey(subtle, facts.scid, claims.state))
    if (attempt === CLOSED) return no('closed')

    // the moment the request is handed out: the state as it is now, then the window on the clock read now, with
    // nothing awaited between the two and the return. What happens from here to the decision the decision checks.
    const state = await step(read)
    if (state === CLOSED || state === null) return no('closed')
    const entry = Object.hasOwn(state.acts, GATED_PREFIX + decisionKey(attempt)) ? state.acts[GATED_PREFIX + decisionKey(attempt)] : undefined
    if (entry !== undefined) return no(entry.inputHash.startsWith(GATED_PREFIX) ? 'request-decided' : 'request-blocked')
    const still = refusal(state.logins, facts)
    if (still !== null) return no(`service-${still}`)
    // at the clock and at the holder's time, which the decision will be held against as well
    const t = clock()
    if (t === CLOSED) return no('closed')
    if (!actable(facts, claims, t) || !actable(facts, claims, Math.max(t, state.lastWhen))) return no('outside-window')
    const name = claims.client_metadata.client_name
    // what a confirmation would give of the own profile, as this state holds it
    const profile = profileGiven(state.profile.body)
    const handle: LoginRequest = Object.freeze({
      host: new URL(facts.origin).host,
      ...(typeof name === 'string' && name !== '' ? { name } : {}),
      expiresAt: claims.exp * 1000,
      profile,
    })
    table.set(handle, Object.freeze({ service, claims, attempt, profile }))
    return { ok: true, request: handle }
  }

  /** One decision through the gate, and its answer read for the app. */
  async function decide (act: string, checked: Checked, input: Record<string, unknown>): Promise<LoginDecision> {
    const facts = serviceOf(checked.service)
    const r: GatedResult = await engine.gated(act, { attempt: checked.attempt, ...input }, checked, decisionKey(checked.attempt))
    if (!r.ok) {
      // the journal holds another decision about this attempt
      if (r.code === 'actid-conflict') return { ok: false, code: 'request-decided' }
      // or an act of the app under its id, from an earlier journal
      if (r.code === 'actid-foreign') return { ok: false, code: 'request-blocked' }
      if (r.code === 'service-newer' || r.code === 'service-moved' || r.code === 'service-deactivated' || r.code === 'outside-window' || r.code === 'profile-changed' || r.code === 'keys-missing') return { ok: false, code: r.code }
      throw new Error(`login: the act ${act} refused with ${r.code}`)
    }
    const sent: LoginSent = r.sent.state === 'started' ? { state: 'started', reply: readReply(r.sent.reply, facts.origin) } : r.sent
    return { ok: true, decided: r.replayed ? 'before' : 'now', sent }
  }

  async function cancel (request: unknown): Promise<LoginDecision> {
    const checked = request !== null && typeof request === 'object' ? table.get(request) : undefined
    if (checked === undefined) return { ok: false, code: 'unknown-request' }
    return decide('login.cancel', checked, { decision: 'cancel' })
  }

  async function confirm (request: unknown, give?: LoginGive): Promise<LoginDecision> {
    // the switches are read once, before anything waits; each is on unless it is `false`
    if (give !== undefined && (give === null || typeof give !== 'object')) throw new TypeError('login.confirm: give is not an object')
    const name: unknown = give?.name, picture: unknown = give?.picture
    if ((name !== undefined && typeof name !== 'boolean') || (picture !== undefined && typeof picture !== 'boolean')) throw new TypeError('login.confirm: give.name and give.picture are booleans')
    const checked = request !== null && typeof request === 'object' ? table.get(request) : undefined
    if (checked === undefined) return { ok: false, code: 'unknown-request' }
    return decide('login.confirm', checked, { decision: 'confirm', name: name !== false, picture: picture !== false })
  }

  return Object.freeze({ open, confirm, cancel })
}

/** The services the person logged into, in the order of their hosts. */
export function loginsView (state: Readonly<HolderState>): LoginView[] {
  const out: LoginView[] = []
  for (const s of Object.values(state.logins.services)) {
    const where = locate(s.did)
    const first = s.identity.log[0] as { state?: { id?: unknown } } | undefined
    out.push({
      host: 'error' in where ? s.did : new URL(where.origin).host,
      service: s.did,
      identifier: typeof first?.state?.id === 'string' ? first.state.id : '',
      deactivated: s.deactivated === true,
    })
  }
  return out.sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : a.service < b.service ? -1 : a.service > b.service ? 1 : 0))
}
