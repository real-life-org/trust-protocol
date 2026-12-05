// login/attempts — the attempts of a service: from a browser's start to
// the admitted login in that browser's hands. Experimental.
//
// `createLoginService` is the service's own identifier (login/self) and,
// on the same store and in the same order of the instance, the attempts.
//
// One attempt is one request: its own `state`, nonce, request id and
// attempt id, one window (`windowFrom`: the request's `iat`, `nbf`, `exp`
// and the life of its nonce from one moment), signed under the head the
// service's log has then. It is kept as four rows, written in one step or
// not at all:
//
//   attempt/<state>       the attempt: ids, window, mode, the signed
//                         request, the head it was signed under, what the
//                         caller binds it to (`binding`); later what became
//                         of it (`admitted`, `closed`, `notice`)
//   nonce/<nonce>         the verifier's row of the nonce (login/verifier),
//                         owned by the attempt; it runs out with the window
//   request/<request id>  names the attempt, for the wallet's fetch
//   try/<attempt id>      names the attempt, for the browser that began it
//
// and, with a login admitted for an attempt on the same device,
//
//   code/<code>           names the attempt, for the one redemption
//
// An attempt is **open** while its row is there, is neither closed nor
// admitted, and its window holds at the time of the question. That is one
// rule (`openAt`), asked in a step with the time of that step by
// everything that depends on it: the fetch of the request, the answer of
// the wallet, the notice of a cancellation.
//
// What makes an attempt this attempt, and no other, is its serial: the
// number of its start's reservation, counted in the store (the row
// `started` counts every reservation the service ever made, and no sweep
// removes it), and the round. It comes from neither the random source nor
// the clock, so nothing here rests on either never repeating itself.
// Every id of an attempt is made from 16 fresh bytes and the serial
// together (their SHA-256 with the kind of the id, cut to 16 bytes). With
// a random source that is one, no one can guess an id, and an id says
// nothing of the serial. And whatever the random source does, the ids of
// two attempts differ (as two hashes of different inputs do: up to a
// collision of 128 bits): a row that ran out and was swept is not made
// again under its ids, the nonce a token was signed over is not issued
// again, and an old address, link or token names its own attempt or
// nothing. A source that is known or repeats itself makes ids that can
// be guessed, not ids that meet.
// Beside that the attempt carries its serial, the nonce is owned by
// `attempt/<serial>` (login/verifier admits a login under a nonce only
// for its owner), and a step acts on the rows it finds only where they
// carry the serial that was read before it. What an id handed in from
// outside may do is another matter: the id is the whole authority for
// the fetch of a request, and for giving up an attempt that was begun
// without a binding.
//
// An attempt is kept for the pickup time after its window, its nonce and
// the name of its request only for the window. Where a sweep removed
// those two and the clock is set back into the window, the attempt counts
// as open by its row: a cancellation is noted, and the verifier keeps
// what it keeps for any answer (a continuation of an identifier it
// holds); no login can be admitted for it, and its request is not served.
//
// What is promised of a link `start` hands out.
//
//   service-wide   (any number of instances on one store) The step that
//                  created the attempt held the very log the request was
//                  signed under, and its time was one that log verifies at
//                  and the window holds at.
//   one instance   A start never runs beside a job of this instance that
//                  runs alone (login/self): a change of the service's keys,
//                  an opening, a sweep. So for the instance that makes the
//                  key changes, a link is handed out under the head the
//                  service has then, and after its deactivation nothing is
//                  signed. And the clock is asked once more as the last
//                  thing a start does, with nothing waiting between that
//                  reading and the answer: at that reading the window
//                  holds and the log verifies, and no sweep of this
//                  instance has removed the attempt. An attempt that was
//                  created too late for that is closed, and the start tries
//                  again (at most three rounds, each with fresh ids, a
//                  fresh window and a signature of its own).
//
// Across instances a link may go out shortly after another instance
// deactivated the service or changed its key (the wallet meets a head that
// is not the request's, and declines where the key changed), a request may
// be signed after the deactivation (it is not handed out where the step
// sees the new log), and an instance whose clock is ahead sweeps attempts
// another one still holds open: instances on one store share one time.
//
// The bound. `start` first reserves, in a step over the one row `started`:
// the reservations are counted in slices of 30 s by the time of their
// step, and a start that finds `limit` of them in the slices that began
// within the last 330 s answers `full`, before anything is signed. For
// step times that do not go back, and instances made with one `limit`,
// that is at most `limit` reservations in any 300 s, and at most three
// signatures for each. A reservation counts whether its start created an
// attempt or not: a service whose starts fail keeps new ones out for up
// to 330 s. It is no count of the attempts that are open (starts that
// reserved long ago and waited for a key may create theirs together). A
// reservation forgets the slices that begin after its own time: what a
// clock that was ahead counted there does not lock the service once it
// is set back (the slice of the step itself counts as a whole), and is
// not counted again when the clock is there. The row a reservation writes
// holds at most 11 slices, and the count of all reservations.
//
// What one call can cause (the store's reads and steps; the calls of the
// keys; nothing is sent):
//
//   start          a step (the reservation). Then per round: a read of the
//                  service's row; `auth(n)`; 4 × 16 bytes of `random`; one
//                  signature by `auth(n)`; a step that writes the four rows
//                  or nothing; and where the attempt was created too late,
//                  a step that closes it. At most three rounds.
//   requestObject  a read, and a step that writes nothing. Nothing is written,
//                  whatever is asked for.
//   receive        a read (which attempt); then for an answer with a token:
//                  the checks of the verifier without state (the log, the
//                  token), 16 bytes of `random` for an attempt on the same
//                  device, and at most one step, the verifier's, over the
//                  identifier, the nonce, the attempt and the code. For an
//                  error answer: one step over the attempt. For a state
//                  that names no attempt: nothing more.
//   forget         two reads (which attempt), and at most one step over
//                  the attempt, its name and its nonce.
//   collect        two reads (which attempt), and one step: over the attempt
//                  alone while nothing is admitted, else the verifier's
//                  step over the identifier and the attempt.
//   redeem         two reads (which attempt the code names), and one step,
//                  the verifier's, over the identifier, the attempt and
//                  the code.
//   sweep          one sweep under the service's rows, alone in the order of
//                  the instance.
//
//   receiveForm    what `receive` causes, and nothing more: it reads the
//                  form before and writes the answer after.
//
// `receive`, `forget`, `collect` and `redeem` sign nothing and are no jobs
// in the order of the instance: what they decide, a step decides.
//
// The answer of the wallet (`receive`). Only a login the verifier admits
// ends an attempt: in the verifier's one step, which spends the nonce,
// the attempt is marked admitted (with the identifier, its head, and name
// and picture where the token gives them by the rule of login/given) and,
// on the same device, the code is made. Whether the attempt is open is
// asked in that step, before anything is judged (the verifier's hook
// `before`): an answer for an attempt that is not open is judged, kept
// and spent nowhere. A refused answer leaves the attempt and its nonce
// open (the verifier may still keep a verified continuation, a fork or a
// deactivation of an identifier it holds), and so does an error answer of
// the wallet; `user_cancelled` is noted at an open attempt of the other
// device, for the waiting browser. A state that names no attempt in the
// store ends at the first read: nothing a stranger sends is verified. The
// profile knows two answers and no third: an error answer is a code and
// nothing beside it, and an error beside a token or a log, or an error
// that is no text or empty, is refused before anything is read.
//
// On the wire (`receiveForm`). The body of the POST is read as a form,
// once (`readAnswerForm`), and the answer is a status and a JSON body as
// the wallet side of this library reads it (`readReply`): 200 with `{}`,
// or on the same device with `redirect_uri`, the way back on the
// service's origin with the code; 400 with `error: invalid_request`, and
// `did_log_result` where the log was judged, `held_version_id` with
// `stale` alone. An attempt that is not open, a state that names none and
// an instance made for another method are answered alike, in status and
// body: which of the three it was is not said. (That an attempt is open,
// an answer for it does say: an error answer is acknowledged for an open
// attempt alone.) What a refusal says is cut to 200 characters.
// The library runs no server: reading the body within
// `LOGIN_SERVICE_LIMITS`, the media types, the headers of
// `loginResponseHeaders`, the browser's cookies and the service's session
// are the HTTP part's.
//
// Giving up (`forget`). The browser that began an attempt closes it, with
// the binding it began it with where it has one (an attempt begun without
// a binding is closed by its attempt id alone). From the step of the
// closing on, nothing is admitted for the attempt, its request is not
// served, and its nonce is spent; an attempt that was admitted and not
// yet handed out is closed all the same, and is never handed out. Which
// of a closing and an admission comes first is the order of their steps;
// a closing whose step failed closed nothing.
//
// Handing over (`collect` on another device, `redeem` with the code on the
// same one). An admitted login is handed to the browser at most once, in
// one step, which marks the attempt handed and keeps of the login only
// what says so (the identifier, its head, the time; name, picture and code
// go). The step asks, with its own time: is this the attempt that was
// read, picked up its own way and with its binding; is it neither closed
// nor handed; does the time hold, from the moment of the admission
// (included) to 300 s after it (excluded; 60 s for the code); and, of the
// verifier, does the
// identifier still stand (it holds a log with the admitted head in it,
// neither deactivated nor contested). Where it does not stand the answer
// is `blocked` and the attempt is used up all the same: a login that was
// refused for its identifier is not handed out later. Only the call that
// is entitled changes anything: an id or a code that is not this
// attempt's, another way, another binding write nothing, and the login
// stays for the browser that began the attempt. An attempt begun without
// a binding is picked up by whoever holds its id (and, on the same
// device, its code): a service that binds its attempts to the browser
// gives `start` a binding. `gone` for a time that does not hold is said of
// the moment of the step, and written nowhere.
//
// A service makes its session from a `login`, and from nothing else. A
// step of a handing-over whose end is not known may have used the login
// up without anyone holding it; so may a service that falls over between
// the answer and its session: the person logs in again.
//
// A step whose end is not known rejects (`LoginStoreError('unknown')`), and
// nothing here repeats it. After a start: the attempt may exist; it was
// not handed out, runs out, and counts until then; whoever starts again
// starts a new attempt. After an answer: the login may be admitted; an
// answer sent again finds the attempt admitted (`closed`) or open, and
// the waiting browser finds the login where it was written. On the same
// device the code went with the lost answer: the person starts again.
//
// After a key change the attempts signed under the old head are still
// served by `requestObject` until they run out. A wallet reads a request
// by the key of the head it fetches: it declines them where the login key
// changed (a key change of this module always changes it, for keys that
// do not repeat).

import { b64uOf } from '../core.js'
import { sha } from '../crypto.js'
import type { Json } from '../core.js'
import { fromJsonl, multikey, type Profile } from '../did-log/log.js'
import { loginLink, requestLength, signRequestObject, windowFrom, type AttemptWindow } from './issue.js'
import { CLIENT_NAME_MAX, REQUEST_LIFETIME_S, namesMethod, requestKeyOf, windowHolds } from './profile.js'
import { selfCore, type SelfOptions, type ServiceSelf } from './self.js'
import { rowCopy, step as stepOn } from './store.js'
import type { StepOutcome } from './store.js'
import { LOGIN_SERVICE_LIMITS } from './http.js'
import { LOGIN_LIMITS } from './transport.js'
import { readProfileClaims } from './token.js'
import { nonceOwnedBy, nonceRowOf, nonceSpent, profileHeld, verifierCore, type LoginHooks } from './verifier.js'

/** Where the wallet's two exchanges with a service live, and where the wallet's browser returns to on the same
 *  device, as paths on the origin of its DID, unless the service says otherwise. */
export const LOGIN_PATHS: Readonly<{ response: string, request: string, return: string }> = Object.freeze({ response: '/login/response', request: '/login/request/', return: '/login/return' })
/** How many starts a service takes in 300 s, unless it says otherwise. */
export const ATTEMPTS_MAX = 10_000
/** The longest `binding` of an attempt, in characters. */
export const BINDING_MAX = 128
/** How long the row of an attempt is kept after its window: the time an admitted login can be picked up in. */
export const PICKUP_LIFETIME_MS = 300_000
/** How long the code of a login admitted on the same device can be redeemed, from the time of the admission. */
export const CODE_LIFETIME_MS = 60_000

/** Who owns the nonce of an attempt: a login is admitted under it only for that attempt. */
export const attemptOwner = (serial: string): string => `attempt/${serial}`

const SLICE_MS = 30_000
/** A slice counts while it began less than this before the time of a step: the 300 s of a window, and the slice itself. */
const COUNTED_MS = REQUEST_LIFETIME_S * 1000 + SLICE_MS
const ROUNDS = 3
/** An id as a start draws it: 16 bytes in base64url. */
const ID = /^[A-Za-z0-9_-]{21}[AQgw]$/

export type LoginMode = 'cross-device' | 'same-device'

export interface LoginServiceOptions extends SelfOptions {
  /** the method of the persons' identifiers, e.g. `vh` of `./did-log`: a request names it as the one it takes */
  profile: Profile
  /** fresh random bytes of the length asked, from the service's own generator (the library draws none) */
  random: (bytes: number) => Uint8Array
  /** the wallet's address, without query and fragment: the outer link begins with it */
  appLink: string
  /** the name the service gives itself in a request, at most 200 characters */
  name?: string
  /** the paths of the answer, of the request and of the way back on the origin of the service's DID (`LOGIN_PATHS`
   *  when absent; `return` alone may be left out) */
  paths?: { response: string, request: string, return?: string }
  /** how many starts are taken in 300 s (`ATTEMPTS_MAX` when absent) */
  limit?: number
}

export type Started =
  /** an attempt, and what the browser shows: `link` (as a QR code or a link); `attempt` names it for the browser,
   *  `state` for the answer; `expiresAt` (ms) is the end of its window */
  | { readonly kind: 'started', readonly attempt: string, readonly link: string, readonly requestUri: string, readonly state: string, readonly expiresAt: number }
  /** more starts than the service takes in 300 s; nothing was signed */
  | { readonly kind: 'full' }
  /** the service's DID is deactivated; no link is handed out (and nothing was signed, unless another instance
   *  deactivated it while this start was under way) */
  | { readonly kind: 'deactivated' }
  /** `mode` or `binding` is not what a start takes; nothing was reserved */
  | { readonly kind: 'invalid', readonly reason: string }
  /** the service's log or its clock moved in every round; no attempt is open for this start */
  | { readonly kind: 'unsettled' }

/** What the wallet posted to the answer's address: the fields of the form, each as it came (text, or absent). */
export interface WalletAnswer { state?: unknown, id_token?: unknown, did_log?: unknown, error?: unknown }

export type Received =
  /** the login is admitted and the attempt ended; on the same device `code` is what the wallet's browser returns
   *  with (HTTP 200; with a code, `redirect_uri` carries it) */
  | { readonly kind: 'admitted', readonly mode: LoginMode, readonly code?: string }
  /** an error answer of the wallet for an open attempt, taken note of (HTTP 200) */
  | { readonly kind: 'acknowledged' }
  /** the answer was judged and is not admitted; the attempt stays open. `didLogResult` only where it was the log
   *  that was judged so, `heldVersionId` with `stale` (HTTP 400 `invalid_request`). Also an answer that is none
   *  of the profile's two (an error beside a token or a log, an error that is no text or empty): nothing was read */
  | { readonly kind: 'refused', readonly reason: string, readonly didLogResult?: 'stale' | 'contested' | 'invalid' | 'unsupported', readonly heldVersionId?: string }
  /** the attempt named is not open (admitted, given up, run out): nothing was judged (HTTP 400) */
  | { readonly kind: 'closed' }
  /** the state names no attempt of this service: nothing was read beyond that (HTTP 400) */
  | { readonly kind: 'unknown' }
  /** this instance was made for another method than the request named: it judges nothing of the attempt, open or
   *  not (HTTP 400, as `closed` and `unknown`) */
  | { readonly kind: 'misdirected', readonly reason: string }

/** What a service answers the wallet's POST with: the status, and the JSON body as text. */
export interface LoginReplyOnWire { readonly status: 200 | 400, readonly body: string }

/**
 * The fields of the wallet's answer, from the body of its POST
 * (`application/x-www-form-urlencoded`), or null where the body is no
 * form of the profile (a body that is no text is none). Each pair is decoded once (`+` is a blank, `%2B` a
 * plus); a percent sequence that is none, or bytes that are no UTF-8, are
 * no form (whoever turns the bytes of the body into text refuses bytes
 * that are no UTF-8 there: a replacement character cannot be told from
 * one that was sent). Each of the four fields of the profile is there at most once
 * (twice, which one would hold?). Other fields are decoded like these and
 * then left out (OpenID4VP 1.0
 * allows them).
 */
export function readAnswerForm (body: unknown): WalletAnswer | null {
  if (typeof body !== 'string') return null
  const out: Record<string, string> = {}
  for (const pair of body.split('&')) {
    if (pair === '') continue
    const cut = pair.indexOf('=')
    let name: string, value: string
    try {
      name = decodeURIComponent((cut === -1 ? pair : pair.slice(0, cut)).replaceAll('+', ' '))
      value = decodeURIComponent((cut === -1 ? '' : pair.slice(cut + 1)).replaceAll('+', ' '))
    } catch { return null }
    if (name !== 'state' && name !== 'id_token' && name !== 'did_log' && name !== 'error') continue
    if (Object.hasOwn(out, name)) return null
    out[name] = value
  }
  return out
}

export type Forgotten =
  /** the attempt is closed (by this call or before it) */
  | { readonly kind: 'forgotten' }
  /** the attempt was begun with another binding than the one given: nothing was changed */
  | { readonly kind: 'refused' }
  /** the id names no attempt of this service */
  | { readonly kind: 'unknown' }

/** The login a service makes its session from: the identifier, the head the login was admitted under, and name and
 *  picture where the person gave them. */
export interface HandedLogin { readonly kind: 'login', readonly did: string, readonly versionId: string, readonly name?: string, readonly picture?: string }

export type Collected =
  /** the admitted login, handed out by this call and by no other */
  | HandedLogin
  /** nothing to hand out yet, and the attempt may still come to something: ask again (nothing is admitted and
   *  the attempt is open, or a login was admitted this very moment). `notice` where the person cancelled in the
   *  wallet */
  | { readonly kind: 'pending', readonly notice?: 'user_cancelled' }
  /** the attempt was begun with another binding than the one given: nothing was changed, the login stays for the
   *  browser that began it */
  | { readonly kind: 'refused' }
  /** the identifier is contested or deactivated by now (or no longer held): no login, now or later, for this attempt */
  | { readonly kind: 'blocked' }
  /** nothing to hand out at this moment: given up, handed out before, or outside the time it can be picked up in */
  | { readonly kind: 'gone' }
  /** what was handed in names no attempt of this service that is picked up this way. (Toward a browser, a
   *  service answers this and `refused` alike: the difference says that an id names an attempt.) */
  | { readonly kind: 'unknown' }

export type Redeemed = Exclude<Collected, { kind: 'pending' }>

export interface LoginService extends ServiceSelf {
  /**
   * A browser asks to log in. `mode`: `cross-device` (the link is shown as
   * a QR code and the browser waits) or `same-device` (the browser follows
   * the link). `binding` is what the caller ties the attempt to (a value of
   * the browser's cookie, say), at most 128 characters; it is kept with the
   * attempt. Throws where no log is kept (`open` first), and where the
   * keys are not the head's.
   */
  start (mode: LoginMode, o?: { binding?: string }): Promise<Started>
  /** The signed request of an open attempt, as the wallet fetches it at `requestUri`, or null. `requestId` is the
   *  last segment of that address's path: whatever it is, nothing is written, and an id of another form than a
   *  start draws is null without a read. (The store's errors and the clock's reject, as everywhere.) */
  requestObject (requestId: unknown): Promise<string | null>
  /**
   * The wallet's answer at the answer's address (`direct_post`). Whatever
   * the fields are, the call answers a value, and nothing is kept for a
   * state that names no attempt in the store.
   */
  receive (answer: WalletAnswer): Promise<Received>
  /**
   * The same, on the wire: `body` is the body of the POST as it arrived
   * (text, `application/x-www-form-urlencoded`), and the answer is the
   * status and the JSON body the wallet reads. The HTTP part of a service
   * sends it with `Content-Type: application/json` and the headers of
   * `loginResponseHeaders('answer', …)`. Whatever the body is, the call
   * answers; the store's errors and the clock's reject (a 500 without a
   * body of the service).
   */
  receiveForm (body: unknown): Promise<LoginReplyOnWire>
  /** The browser that began an attempt gives it up: `attempt` as `start` answered it, `binding` as it was given to
   *  `start`. Whatever they are, the call answers a value. */
  forget (attempt: unknown, o?: { binding?: unknown }): Promise<Forgotten>
  /**
   * The browser that waits on another device asks for the login of its
   * attempt: `attempt` as `start` answered it, `binding` as it was given to
   * `start`. An admitted login is handed out once, within 300 s of its
   * admission, and only where the identifier still stands (S3, S4).
   */
  collect (attempt: unknown, o?: { binding?: unknown }): Promise<Collected>
  /** The browser on the same device returns with the code of `receive`: the same, within 60 s of the admission. */
  redeem (attempt: unknown, code: unknown, o?: { binding?: unknown }): Promise<Redeemed>
  /** Remove the service's rows that have run out (attempts, nonces, codes), by the service's clock; answers how many.
   *  Nothing here calls it: a service does, from time to time. */
  sweep (): Promise<number>
}

/** The row of an attempt. */
interface AttemptRow {
  /** which creation this is: the number of the start's reservation and the round, `<n>.<round>` */
  serial: string
  id: string
  nonce: string
  requestId: string
  window: AttemptWindow
  mode: LoginMode
  /** the method of a person's identifier the request named (`subject_syntax_types_supported`) */
  method: string
  jwt: string
  /** the `versionId` of the head the request was signed under */
  head: string
  expires: number
  binding?: string
  closed?: true
  /** the login the verifier admitted for this attempt, at the time of that step; with `code` on the same device */
  admitted?: { did: string, versionId: string, at: number, name?: string, picture?: string, code?: string }
  /** what the waiting browser is told while the attempt is open */
  notice?: 'user_cancelled'
  /** the admitted login was handed to the browser, or finally refused to it: there is no second time */
  handed?: true
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isMode = (v: unknown): v is LoginMode => v === 'cross-device' || v === 'same-device'
/** Whether a text is one a row and a request can carry, by the rule the store copies rows with (no lone surrogate):
 *  what a caller hands in is held to it before anything is reserved or signed. */
const isRowText = (text: string): boolean => { try { rowCopy(text); return true } catch { return false } }

/**
 * The row of an attempt as this module wrote it, or undefined. A row an
 * earlier version wrote, an attempt without the method its request named,
 * is no attempt of this version: it is not served, answered or closed, and
 * runs out. A row of any other form is a defect of the store.
 */
function attemptOf (row: Json | undefined): AttemptRow | undefined {
  if (row === undefined) return undefined
  const w = isObj(row) ? row.window : undefined
  if (!isObj(row) || typeof row.serial !== 'string' || typeof row.id !== 'string' || typeof row.nonce !== 'string' || typeof row.requestId !== 'string' || typeof row.jwt !== 'string' ||
    !isMode(row.mode) || (row.method !== undefined && typeof row.method !== 'string') || typeof row.head !== 'string' || typeof row.expires !== 'number' || !isObj(w) ||
    (row.binding !== undefined && typeof row.binding !== 'string') || (row.closed !== undefined && row.closed !== true) ||
    (row.admitted !== undefined && !(isObj(row.admitted) && typeof row.admitted.did === 'string' && typeof row.admitted.versionId === 'string' && typeof row.admitted.at === 'number')) ||
    (row.notice !== undefined && row.notice !== 'user_cancelled') || (row.handed !== undefined && row.handed !== true)) {
    throw new Error('login service: the row of an attempt is not one this module wrote')
  }
  if (row.method === undefined) return undefined
  return row as unknown as AttemptRow
}

/**
 * The one rule for an attempt that is open at a time: its row is there, it
 * is neither closed nor admitted, and its window holds. Who asks for a
 * particular attempt compares the serial beside it.
 */
const openAt = (row: AttemptRow | undefined, at: number): row is AttemptRow =>
  row !== undefined && row.closed !== true && row.admitted === undefined && windowHolds(row.window, at)

/** The row `started`: the reservations per slice, by the number of the slice, and how many were ever made. */
function startedOf (row: Json | undefined): { slices: Record<string, number>, issued: number } {
  if (row === undefined) return { slices: {}, issued: 0 }
  const slices = isObj(row) ? row.slices : undefined, issued = isObj(row) ? row.issued : undefined
  if (!isObj(slices) || !Number.isSafeInteger(issued) || (issued as number) < 0 || !Object.entries(slices).every(([k, n]) => /^\d+$/.test(k) && Number.isSafeInteger(n) && (n as number) > 0)) throw new Error('login service: the row of the starts is not one this module wrote')
  return { slices: slices as Record<string, number>, issued: issued as number }
}

/**
 * A service that logs people in, over a store. The options are read once;
 * what is no option of the kind it must be is the caller's error and
 * throws a TypeError here: beside those of the service's own identifier
 * (`did`, `keys`, `now`, `store`), a `profile` that names no DID method, a
 * `random` that is no function, an `appLink` and `paths` that give no link
 * and no address a wallet takes, a `name` longer than a request carries, a
 * `limit` that is no count. Making the service reads nothing from the
 * store.
 */
export function createLoginService (options: LoginServiceOptions): LoginService {
  const who = 'createLoginService'
  const self = selfCore(options)
  const randomOf = options.random, appLink = options.appLink, name = options.name, pathsGiven = options.paths, limitGiven = options.limit
  const { store, now, scope, origin, clientId, did, subtle } = self
  // The profile, taken once: the method a request names (`did:<name>` of the profile's DID) and what an answer
  // is judged under are the same copy, whatever the caller does to its object afterwards.
  const profile = profileHeld(who, options.profile)
  const method = profile.did.split(':').slice(0, 2).join(':')
  if (!namesMethod(method) || method === 'did') throw new TypeError(`${who}: profile is not a profile of did-log that names a DID method`)
  const named: string = method
  const methods: readonly string[] = Object.freeze([named])
  if (typeof randomOf !== 'function') throw new TypeError(`${who}: random is not a function`)
  if (name !== undefined && (typeof name !== 'string' || name.length > CLIENT_NAME_MAX || !isRowText(name))) throw new TypeError(`${who}: name is not well-formed text of at most ${CLIENT_NAME_MAX} characters`)
  if (pathsGiven !== undefined && !isObj(pathsGiven)) throw new TypeError(`${who}: paths is not { response, request }`)
  const response: unknown = pathsGiven === undefined ? LOGIN_PATHS.response : pathsGiven.response
  const request: unknown = pathsGiven === undefined ? LOGIN_PATHS.request : pathsGiven.request
  const backGiven: unknown = pathsGiven === undefined ? undefined : pathsGiven.return
  const back: unknown = backGiven === undefined ? LOGIN_PATHS.return : backGiven
  const limit = limitGiven === undefined ? ATTEMPTS_MAX : limitGiven
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError(`${who}: limit is not a count from 1`)
  // The addresses a start will write, held once to what reads them, with ids of the form a start draws: the
  // answer's is a path of the origin; the request's is such a path that ends in `/`, so that the id is the last
  // segment of what the wallet fetches (nothing of it in a query or a fragment, which no server is sent); the
  // link reads back with the wallet's reader; and the request fits into what a wallet fetches.
  const probe = 'A'.repeat(22)
  const isPath = (path: unknown, tail: string): path is string => {
    if (typeof path !== 'string' || !path.startsWith('/')) return false
    try { const url = new URL(origin + path + tail); return url.origin === origin && url.href === origin + path + tail && url.pathname === path + tail } catch { return false }
  }
  if (!isPath(response, '') || !isPath(request, probe) || !request.endsWith('/') || !isPath(back, '')) throw new TypeError(`${who}: paths.response and paths.return are paths on the origin of the DID, and paths.request one that ends in /, each as the URL parser writes it, without query and fragment`)
  /** where the wallet's browser returns to on the same device, with the code of the admission */
  const returnUriOf = (code: string): string => `${origin}${back}?response_code=${code}`
  // the answer that carries the way back fits into what a wallet reads of an answer
  if (new TextEncoder().encode(JSON.stringify({ redirect_uri: returnUriOf(probe) })).length > LOGIN_LIMITS.replyBytes) throw new TypeError(`${who}: paths.return gives an answer longer than the ${LOGIN_LIMITS.replyBytes} bytes a wallet reads`)
  const redirectUri = origin + response
  const requestUriOf = (requestId: string): string => origin + request + requestId
  try {
    if (typeof appLink !== 'string') throw new Error('appLink is not text')
    loginLink(appLink, clientId, requestUriOf(probe))
  } catch (e) {
    throw new TypeError(`${who}: appLink and paths do not give a link a wallet takes: ${e instanceof Error ? e.message : String(e)}`)
  }
  // (measured with the latest window a clock of this module can give: the longest times)
  const length = requestLength({ did, redirectUri, nonce: probe, state: probe, window: windowFrom(8.64e15), subjectSyntaxTypes: methods, ...(name !== undefined ? { clientName: name } : {}) })
  if (length === null || length > LOGIN_LIMITS.requestBytes) throw new TypeError(`${who}: a request of this service would be longer than the ${LOGIN_LIMITS.requestBytes} bytes a wallet fetches (its DID, paths.response, name)`)

  const STARTED = `${scope}started`
  const attemptKey = (state: string): string => `${scope}attempt/${state}`
  const nonceKey = (nonce: string): string => `${scope}nonce/${nonce}`
  const requestKey = (requestId: string): string => `${scope}request/${requestId}`
  const tryKey = (id: string): string => `${scope}try/${id}`

  const codeKey = (code: string): string => `${scope}code/${code}`

  /**
   * An id of the attempt with a serial: 16 fresh bytes and the serial,
   * hashed together and cut to 16 bytes, as text. No one can guess it
   * (the bytes), the ids of two attempts differ whatever the bytes are
   * (the serial), and so do the ids of one attempt (`kind`); it is a
   * segment of a key. (Two codes drawn for one attempt from the same bytes
   * are one code: the step that makes a code finds it taken.)
   */
  async function draw (kind: 'attempt' | 'state' | 'request' | 'nonce' | 'code', serial: string): Promise<string> {
    const bytes: unknown = Reflect.apply(randomOf, options, [16])
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw new TypeError('login service: random did not answer 16 bytes')
    const label = new TextEncoder().encode(`login ${kind} ${serial} `)
    const input = new Uint8Array(label.length + 16)
    input.set(label); input.set(bytes, label.length)
    return b64uOf((await sha(input, subtle)).slice(0, 16))
  }

  // the verifier decides on the store and at the clock the service holds (read once, in login/self)
  const verifier = verifierCore({ profile, audience: clientId, now, store, ...(subtle !== undefined ? { subtle } : {}) })

  /**
   * The reservation of one start: where the reservations counted at the
   * time of the step leave room, one more, and its number among all the
   * service ever made; else null.
   */
  const reserve = (): Promise<number | null> => stepOn(store, [STARTED], now, (rows, at): StepOutcome<number | null> => {
    const kept = startedOf(rows.get(STARTED))
    const counted: Record<string, number> = {}
    let sum = 0
    for (const [slice, n] of Object.entries(kept.slices)) {
      // counted: the slices that began within the last 330 s, by the time of this step, and not after it
      const began = Number(slice) * SLICE_MS
      if (began <= at - COUNTED_MS || began > at) continue
      counted[slice] = n
      sum += n
    }
    if (sum >= limit) return { result: null }
    const mine = String(Math.floor(at / SLICE_MS))
    counted[mine] = (counted[mine] ?? 0) + 1
    // a count that cannot go on is a defect, said before anything is written: the last number stays the last one
    if (kept.issued >= Number.MAX_SAFE_INTEGER) throw new Error('login service: the count of the starts cannot go on')
    const issued = kept.issued + 1
    return { write: { [STARTED]: { slices: counted, issued } }, result: issued }
  })

  async function startNow (mode: LoginMode, binding: string | undefined): Promise<Started> {
    const reserved = await reserve()
    if (reserved === null) return Object.freeze({ kind: 'full' })
    for (let round = 0; round < ROUNDS; round++) {
      const from = await self.current()
      if (from === undefined) throw new Error('login service: no log is kept; open the service first')
      if (from.facts.deactivated) return Object.freeze({ kind: 'deactivated' })
      // the key that signs is the one the head names for requests, held against it before it is asked to sign
      const auth = await self.key('auth', from.index)
      if (requestKeyOf(from.facts)?.multikey !== multikey(auth.publicKey)) throw new Error(`login service: the login key of the head is not keys.auth(${from.index})`)
      const serial = `${reserved}.${round}`, owner = attemptOwner(serial)
      const id = await draw('attempt', serial), state = await draw('state', serial), requestId = await draw('request', serial), nonce = await draw('nonce', serial)
      const window = windowFrom(now())
      // everything that can refuse is made before the attempt is: the link, then the signed request
      const requestUri = requestUriOf(requestId)
      const link = loginLink(appLink, clientId, requestUri)
      const { jwt } = await signRequestObject({
        service: from.service, redirectUri, nonce, state, window, subjectSyntaxTypes: methods, sign: auth.sign,
        ...(name !== undefined ? { clientName: name } : {}), ...(subtle !== undefined ? { subtle } : {}),
      })
      const expiresAt = window.exp * 1000
      /** Whether, at a time, a wallet can take this request: its window holds and the log it was signed under verifies. */
      const usableAt = (at: number): boolean => at >= from.facts.validFrom && windowHolds(window, at)
      const A = attemptKey(state), N = nonceKey(nonce), R = requestKey(requestId), T = tryKey(id)
      const row: AttemptRow = { serial, id, nonce, requestId, window, mode, method: named, jwt, head: from.facts.head, expires: expiresAt + PICKUP_LIFETIME_MS, ...(binding !== undefined ? { binding } : {}) }
      const how = await stepOn(store, [self.selfKey, A, N, R, T], now, (rows, at): StepOutcome<'moved' | 'clock' | 'taken' | 'created'> => {
        // the log is the very one the request was signed under, at a time it verifies at and the window holds at
        if (!self.holds(rows.get(self.selfKey), from)) return { result: 'moved' }
        if (!usableAt(at)) return { result: 'clock' }
        // a row that is there is another attempt's (ids are never made twice; a store that holds one all the same is
        // not written over): none of the four is touched
        if (rows.has(A) || rows.has(N) || rows.has(R) || rows.has(T)) return { result: 'taken' }
        return {
          write: {
            [A]: row as unknown as Json,
            [N]: nonceRowOf(owner, expiresAt),
            [R]: { state, expires: expiresAt },
            [T]: { state, expires: expiresAt + PICKUP_LIFETIME_MS },
          },
          result: 'created',
        }
      })
      if (how !== 'created') continue
      // The step decided at the time it read; its answer arrives here later. This reading of the clock is the last
      // thing the start does: nothing waits between it and the answer.
      if (usableAt(now())) return Object.freeze({ kind: 'started', attempt: id, link, requestUri, state, expiresAt })
      // created too late to be handed out: closed for good, so that a clock that moves again opens nothing
      await stepOn(store, [A, N], now, (rows): StepOutcome<null> => {
        // this very attempt: the row of this reservation and this round
        const kept = attemptOf(rows.get(A))
        if (kept === undefined || kept.serial !== serial) return { result: null }
        // the nonce is spent where its row is still this attempt's (it may have run out, and be another's by now)
        const mine = rows.get(N)
        return { write: { [A]: { ...kept, closed: true } as unknown as Json, ...(mine !== undefined && nonceOwnedBy(mine, owner) ? { [N]: nonceSpent(mine) } : {}) }, result: null }
      })
    }
    return Object.freeze({ kind: 'unsettled' })
  }

  async function start (mode: LoginMode, o?: { binding?: string }): Promise<Started> {
    // what the caller hands in is read here, once, before anything waits; a caller's value of another kind is an answer
    const invalid = (reason: string): Started => Object.freeze({ kind: 'invalid', reason })
    if (!isMode(mode)) return invalid('mode is not cross-device or same-device')
    let binding: unknown
    try { binding = o === undefined || o === null ? undefined : (o as { binding?: unknown }).binding } catch { return invalid('binding cannot be read') }
    if (binding !== undefined && (typeof binding !== 'string' || binding === '' || binding.length > BINDING_MAX || !isRowText(binding))) return invalid(`binding is not well-formed text of 1 to ${BINDING_MAX} characters`)
    return self.shared(() => startNow(mode, binding as string | undefined))
  }

  async function requestObject (requestId: unknown): Promise<string | null> {
    if (typeof requestId !== 'string' || !ID.test(requestId)) return null
    // which attempt the id names is read first: a step names its rows before it runs
    const R = requestKey(requestId)
    const named = await store.read(R)
    if (!isObj(named) || typeof named.state !== 'string') return null
    const state = named.state, A = attemptKey(state)
    // Then one step, which writes nothing: the id still names that attempt, the attempt is this request's and
    // open (`openAt`), all of it asked of the rows and the clock of one moment. (An attempt read a while ago may
    // be closed, admitted or gone.)
    return stepOn(store, [R, A], now, (rows, at): StepOutcome<string | null> => {
      const still = rows.get(R)
      const attempt = attemptOf(rows.get(A))
      if (!isObj(still) || still.state !== state || attempt === undefined || attempt.requestId !== requestId) return { result: null }
      return { result: openAt(attempt, at) ? attempt.jwt : null }
    })
  }

  /** One member of a caller's object, read once; what cannot be read is absent. */
  const member = (from: unknown, name: string): unknown => { try { return from === null || from === undefined ? undefined : (from as Record<string, unknown>)[name] } catch { return undefined } }

  async function receive (answer: WalletAnswer): Promise<Received> {
    // the answer is taken here, each field once, before anything waits: what is judged is what was handed in
    const state = member(answer, 'state'), token = member(answer, 'id_token'), logText = member(answer, 'did_log'), error = member(answer, 'error')
    const unknown: Received = Object.freeze({ kind: 'unknown' }), closed: Received = Object.freeze({ kind: 'closed' })
    // The profile knows two answers: a token with a log, or an error. An error is a code and nothing beside it;
    // what is neither is refused here, whatever attempt it names and before anything is read.
    // (A field that is there is there, whatever it is: only `undefined` is absent.)
    const isError = error !== undefined
    if (isError && (typeof error !== 'string' || error === '' || token !== undefined || logText !== undefined)) {
      return Object.freeze({ kind: 'refused', reason: 'not an answer of the profile: an error answer carries its code and neither a token nor a log' })
    }
    if (typeof state !== 'string' || !ID.test(state)) return unknown
    // Which attempt the state names is read first: its serial, its nonce, its mode. A state that names none ends
    // here. Whether the attempt is open is not judged by this reading: the step asks, with its own time.
    const A = attemptKey(state)
    const read = attemptOf(await store.read(A))
    if (read === undefined) return unknown
    const { serial, nonce, mode } = read
    // The request named a method, and an answer is judged under it. An instance made for another method (the
    // same service on the same store, configured otherwise) judges nothing of this attempt: what the request
    // promised a wallet does not depend on which instance takes the answer.
    if (read.method !== named) return Object.freeze({ kind: 'misdirected', reason: `this instance takes ${named}, the request named ${read.method}` })
    /** this very attempt, open at a time */
    const mine = (row: Json | undefined, at: number): AttemptRow | null => { const kept = attemptOf(row); return openAt(kept, at) && kept.serial === serial ? kept : null }

    if (isError) {
      // an error answer (OpenID4VP 1.0): processed for an open attempt, and a cancellation noted for the browser
      // that waits on another device
      return stepOn(store, [A], now, (rows, at): StepOutcome<Received> => {
        const kept = mine(rows.get(A), at)
        if (kept === null) return { result: closed }
        if (error !== 'user_cancelled' || kept.mode !== 'cross-device' || kept.notice === 'user_cancelled') return { result: { kind: 'acknowledged' } }
        return { write: { [A]: { ...kept, notice: 'user_cancelled' } as unknown as Json }, result: { kind: 'acknowledged' } }
      }).then((r) => Object.freeze(r))
    }

    // the log as data (a text that is none is no log: the verifier says so), and on the same device the code,
    // made before the step: a step decides, it draws nothing
    const log: unknown = typeof logText === 'string' ? fromJsonl(logText) ?? undefined : undefined
    const code = mode === 'same-device' ? await draw('code', serial) : undefined
    const C = code === undefined ? undefined : codeKey(code)
    const hooks: LoginHooks = {
      keys: C === undefined ? [A] : [A, C],
      // not this attempt, or not open at the time of the step: nothing is judged, kept or spent
      before: (rows, at) => (mine(rows.get(A), at) === null ? 'the request is not open' : null),
      // admitted: the attempt ends in the step that spends its nonce, and what the browser will be handed is kept
      admit: (ok, rows, at) => {
        const kept = mine(rows.get(A), at)
        if (kept === null) return { refuse: 'the request is not open' }
        if (C !== undefined && rows.has(C)) return { refuse: 'the code is taken' }
        const { notice: _told, ...rest } = kept
        const admitted = { did: ok.did, versionId: ok.versionId, at, ...readProfileClaims(ok.claims), ...(code !== undefined ? { code } : {}) }
        return {
          write: {
            [A]: { ...rest, admitted } as unknown as Json,
            ...(C !== undefined ? { [C]: { state, serial, expires: at + CODE_LIFETIME_MS } } : {}),
          },
        }
      },
    }
    const r = await verifier.loginAs(attemptOwner(serial), { log, token, nonce }, hooks)
    switch (r.kind) {
      case 'ok': return Object.freeze({ kind: 'admitted', mode, ...(code !== undefined ? { code } : {}) })
      case 'skipped': return closed
      case 'stale': return Object.freeze({ kind: 'refused', reason: 'the log is behind the one kept', didLogResult: 'stale', heldVersionId: r.held })
      case 'contested': return Object.freeze({ kind: 'refused', reason: 'the identifier is contested', didLogResult: 'contested' })
      case 'unsupported': return Object.freeze({ kind: 'refused', reason: r.reason, didLogResult: 'unsupported' })
      // `did_log_result` says how the log was judged: an answer whose log verified and whose login did not has none
      case 'invalid': return Object.freeze({ kind: 'refused', reason: r.reason, ...(r.about === 'log' ? { didLogResult: 'invalid' as const } : {}) })
    }
  }

  /** One answer on the wire: a status and a JSON body, as `readReply` of the wallet side reads it. */
  const onWire = (status: 200 | 400, body: Record<string, unknown>): LoginReplyOnWire => Object.freeze({ status, body: JSON.stringify(body) })
  /** A refusal on the wire. What it says is cut to 200 characters: a reason may quote what the answer carried. */
  const refusal = (description: string, more: Record<string, unknown> = {}): LoginReplyOnWire =>
    onWire(400, { error: 'invalid_request', error_description: Array.from(description).slice(0, 200).join(''), ...more })
  /** The one refusal for everything that says nothing of an attempt: closed, unknown, or not this instance's. */
  const NOT_OPEN = 'the request is not open'

  async function receiveForm (body: unknown): Promise<LoginReplyOnWire> {
    if (typeof body !== 'string') return refusal('the answer is not a form')
    if (new TextEncoder().encode(body).length > LOGIN_SERVICE_LIMITS.answerBytes) return refusal('the answer is longer than this service reads')
    const fields = readAnswerForm(body)
    if (fields === null) return refusal('the answer is not a form of the profile')
    const r = await receive(fields)
    switch (r.kind) {
      case 'admitted': return onWire(200, r.code !== undefined ? { redirect_uri: returnUriOf(r.code) } : {})
      case 'acknowledged': return onWire(200, {})
      // the verdict on the log where the log was judged, and the head kept with `stale` alone
      case 'refused': return refusal(r.reason, { ...(r.didLogResult !== undefined ? { did_log_result: r.didLogResult } : {}), ...(r.didLogResult === 'stale' && r.heldVersionId !== undefined ? { held_version_id: r.heldVersionId } : {}) })
      // one answer for the three: which of them it was is not said
      case 'closed': case 'unknown': case 'misdirected': return refusal(NOT_OPEN)
    }
  }

  async function forget (attempt: unknown, o?: { binding?: unknown }): Promise<Forgotten> {
    const binding = member(o, 'binding')
    const unknown: Forgotten = Object.freeze({ kind: 'unknown' })
    if (typeof attempt !== 'string' || !ID.test(attempt)) return unknown
    // which attempt the id names, and its nonce, are read first: a step names its rows before it runs
    const T = tryKey(attempt)
    const named = await store.read(T)
    if (!isObj(named) || typeof named.state !== 'string') return unknown
    const state = named.state, A = attemptKey(state)
    const read = attemptOf(await store.read(A))
    if (read === undefined || read.id !== attempt) return unknown
    const { serial } = read, N = nonceKey(read.nonce), owner = attemptOwner(serial)
    const done = await stepOn(store, [T, A, N], now, (rows): StepOutcome<Forgotten> => {
      // this very attempt, by its name, its id and its serial, as the step finds them
      const still = rows.get(T), kept = attemptOf(rows.get(A))
      if (!isObj(still) || still.state !== state || kept === undefined || kept.id !== attempt || kept.serial !== serial) return { result: { kind: 'unknown' } }
      // an attempt begun with a binding is given up with that binding
      if (kept.binding !== undefined && kept.binding !== binding) return { result: { kind: 'refused' } }
      if (kept.closed === true) return { result: { kind: 'forgotten' } }
      const { notice: _told, ...rest } = kept
      const nonce = rows.get(N)
      return {
        write: { [A]: { ...rest, closed: true } as unknown as Json, ...(nonce !== undefined && nonceOwnedBy(nonce, owner) ? { [N]: nonceSpent(nonce) } : {}) },
        result: { kind: 'forgotten' },
      }
    })
    return Object.freeze(done)
  }

  /**
   * The one decision that hands an admitted login to a browser, for both
   * ways. It runs in a step over the attempt and (redeeming) the code,
   * with the time of that step, and with the
   * verifier's judgement of the identifier where the step holds its row
   * (`stands`; null where it does not: the login was admitted after the
   * reading that named the rows). Everything is judged here, on the rows
   * of the step: the readings before it only say which rows to name.
   *
   * Only the call that is entitled changes anything: an id or a code that
   * does not name this attempt, another way than the attempt's, another
   * binding than the attempt's write nothing and use nothing up.
   */
  function handOver (way: 'collect' | 'redeem', named: { attempt: string, state: string, serial: string, did?: string, code?: string }, binding: unknown,
    rows: ReadonlyMap<string, Json>, at: number, stands: boolean | null): StepOutcome<Collected> {
    const A = attemptKey(named.state)
    const kept = attemptOf(rows.get(A))
    const mode: LoginMode = way === 'collect' ? 'cross-device' : 'same-device'
    // this very attempt: the row carries the id handed in and the serial that was read, and is picked up this way
    if (kept === undefined || kept.id !== named.attempt || kept.serial !== named.serial || kept.mode !== mode) return { result: { kind: 'unknown' } }
    if (kept.binding !== undefined && kept.binding !== binding) return { result: { kind: 'refused' } }
    if (kept.closed === true || kept.handed === true) return { result: { kind: 'gone' } }
    const admitted = kept.admitted
    if (admitted === undefined) {
      // nothing admitted: the browser that waits asks again while the attempt is open
      return { result: way === 'collect' && openAt(kept, at) ? { kind: 'pending', ...(kept.notice !== undefined ? { notice: kept.notice } : {}) } : { kind: 'gone' } }
    }
    let C: string | undefined
    if (way === 'redeem') {
      // the code handed in is this attempt's, and its row is there and names this attempt
      if (named.code === undefined || admitted.code !== named.code) return { result: { kind: 'unknown' } }
      C = codeKey(named.code)
      const code = rows.get(C)
      if (!isObj(code) || code.state !== named.state || code.serial !== named.serial) return { result: { kind: 'gone' } }
    }
    // the time a login can be picked up in, half-open from its admission, by the time of this step
    const lifetime = way === 'collect' ? PICKUP_LIFETIME_MS : CODE_LIFETIME_MS
    if (at < admitted.at || at >= admitted.at + lifetime) return { result: { kind: 'gone' } }
    // admitted after the rows of this step were named: the identifier was not asked about; the browser asks again
    if (stands === null || named.did !== admitted.did) return { result: way === 'collect' ? { kind: 'pending' } : { kind: 'gone' } }
    // Handed out, or refused for good: either way this was the one time. What stays is what says so; name,
    // picture and code do not lie about.
    const { notice: _told, ...rest } = kept
    const write = {
      [A]: { ...rest, admitted: { did: admitted.did, versionId: admitted.versionId, at: admitted.at }, handed: true } as unknown as Json,
      ...(C !== undefined ? { [C]: null } : {}),
    }
    if (!stands) return { write, result: { kind: 'blocked' } }
    return {
      write,
      result: { kind: 'login', did: admitted.did, versionId: admitted.versionId, ...(admitted.name !== undefined ? { name: admitted.name } : {}), ...(admitted.picture !== undefined ? { picture: admitted.picture } : {}) },
    }
  }

  async function collect (attempt: unknown, o?: { binding?: unknown }): Promise<Collected> {
    const binding = member(o, 'binding')
    const unknown: Collected = Object.freeze({ kind: 'unknown' })
    if (typeof attempt !== 'string' || !ID.test(attempt)) return unknown
    // which attempt the id names, and the identifier admitted for it (if any), are read first: a step names its rows
    const T = tryKey(attempt)
    const pointer = await store.read(T)
    if (!isObj(pointer) || typeof pointer.state !== 'string') return unknown
    const state = pointer.state, A = attemptKey(state)
    const read = attemptOf(await store.read(A))
    if (read === undefined) return unknown
    const named = { attempt, state, serial: read.serial, ...(read.admitted !== undefined ? { did: read.admitted.did } : {}) }
    const result = read.admitted === undefined
      ? await stepOn(store, [A], now, (rows, at) => handOver('collect', named, binding, rows, at, null))
      : await verifier.standing(read.admitted.did, read.admitted.versionId, [A], (stands, rows, at) => handOver('collect', named, binding, rows, at, stands))
    return Object.freeze(result)
  }

  async function redeem (attempt: unknown, code: unknown, o?: { binding?: unknown }): Promise<Redeemed> {
    const binding = member(o, 'binding')
    const unknown: Redeemed = Object.freeze({ kind: 'unknown' })
    if (typeof attempt !== 'string' || !ID.test(attempt) || typeof code !== 'string' || !ID.test(code)) return unknown
    // which attempt the code names is read first, and the attempt: a step names its rows
    const C = codeKey(code)
    const pointer = await store.read(C)
    if (!isObj(pointer) || typeof pointer.state !== 'string' || typeof pointer.serial !== 'string') return unknown
    const state = pointer.state, A = attemptKey(state)
    const read = attemptOf(await store.read(A))
    if (read === undefined || read.admitted === undefined) return unknown
    // (whether the code is the code of the attempt handed in, the step says: a code of another attempt entitles to
    // nothing, and nothing is changed)
    const named = { attempt, state, serial: read.serial, did: read.admitted.did, code }
    const result = await verifier.standing(read.admitted.did, read.admitted.versionId, [A, C], (stands, rows, at) => handOver('redeem', named, binding, rows, at, stands))
    return Object.freeze(result as Redeemed)
  }

  // alone in the order of the instance: no start of this instance is between its creating step and its answer then
  const sweep = (): Promise<number> => self.queued(async () => store.sweep(scope, now()))

  const { open, didLog, rotateKey, deactivate } = self
  return Object.freeze({ open, didLog, rotateKey, deactivate, start, requestObject, receive, receiveForm, forget, collect, redeem, sweep })
}
