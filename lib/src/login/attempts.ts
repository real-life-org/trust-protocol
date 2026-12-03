// login/attempts — the attempts of a service: from a browser's start to
// the request a wallet fetches. Experimental. (Receiving the answer and
// handing out the login come with the next steps; this module issues.)
//
// `createLoginService` is the service's own identifier (login/self) and,
// on the same store and in the same order of the instance, the attempts.
//
// One attempt is one request: its own `state`, nonce, request id and
// attempt id (each 16 fresh bytes), one window (`windowFrom`: the request's
// `iat`, `nbf`, `exp` and the life of its nonce from one moment), signed
// under the head the service's log has then. It is kept as four rows,
// written in one step or not at all:
//
//   attempt/<state>       the attempt: ids, window, mode, the signed
//                         request, the head it was signed under, what the
//                         caller binds it to (`binding`)
//   nonce/<nonce>         the verifier's row of the nonce (login/verifier),
//                         owned by the attempts; it runs out with the window
//   request/<request id>  names the attempt, for the wallet's fetch
//   try/<attempt id>      names the attempt, for the browser that began it
//
// An attempt is open while its row is there, is not closed, and its window
// holds at the time of the question.
//
// What makes an attempt this attempt, and no other, is its serial: the
// number of its start's reservation, counted in the store (the row
// `started` counts every reservation the service ever made, and no sweep
// removes it), and the round. It comes from neither the random source nor
// the clock, so nothing here rests on either never repeating itself. The
// attempt carries its serial, and the nonce is owned by
// `attempt/<serial>` (login/verifier admits a login under a nonce only
// for its owner). An id that is taken when an attempt is created names
// another attempt, and none of its rows is touched; a later step acts on
// an attempt only where the row carries this serial (a row that ran out,
// was swept and was made again under the same ids, even with the same
// signed request, is another attempt's), and on a nonce only where it is
// owned by this attempt.
//
// The ids are what the outside names an attempt by, and an id names
// whatever attempt holds it at the time: where the random source draws
// an id again after its rows ran out and were swept, the old address and
// the old link name the later attempt. With 16 fresh bytes per id that
// is as unlikely as guessing one; it is not a thing this module could
// tell.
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
//   sweep          one sweep under the service's rows, alone in the order of
//                  the instance.
//
// A step whose end is not known rejects (`LoginStoreError('unknown')`): the
// attempt may exist; it was not handed out, runs out, and counts until
// then. `start` never repeats such a step. Whoever starts again starts a
// new attempt.
//
// After a key change the attempts signed under the old head are still
// served by `requestObject` until they run out. A wallet reads a request
// by the key of the head it fetches: it declines them where the login key
// changed (a key change of this module always changes it, for keys that
// do not repeat).

import { b64uOf } from '../core.js'
import type { Json } from '../core.js'
import { multikey, type Profile } from '../did-log/log.js'
import { loginLink, requestLength, signRequestObject, windowFrom, type AttemptWindow } from './issue.js'
import { CLIENT_NAME_MAX, REQUEST_LIFETIME_S, namesMethod, requestKeyOf, windowHolds } from './profile.js'
import { selfCore, type SelfOptions, type ServiceSelf } from './self.js'
import { rowCopy, step as stepOn } from './store.js'
import type { StepOutcome } from './store.js'
import { LOGIN_LIMITS } from './transport.js'
import { nonceOwnedBy, nonceRowOf, nonceSpent } from './verifier.js'

/** Where the wallet's two exchanges with a service live, as paths on the origin of its DID, unless the service says otherwise. */
export const LOGIN_PATHS: Readonly<{ response: string, request: string }> = Object.freeze({ response: '/login/response', request: '/login/request/' })
/** How many starts a service takes in 300 s, unless it says otherwise. */
export const ATTEMPTS_MAX = 10_000
/** The longest `binding` of an attempt, in characters. */
export const BINDING_MAX = 128
/** How long the row of an attempt is kept after its window: the time an admitted login can be picked up in. */
export const PICKUP_LIFETIME_MS = 300_000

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
  /** the paths of the answer and of the request on the origin of the service's DID (`LOGIN_PATHS` when absent) */
  paths?: { response: string, request: string }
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
  /** Remove the service's rows that have run out (attempts, nonces), by the service's clock; answers how many.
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
  jwt: string
  /** the `versionId` of the head the request was signed under */
  head: string
  expires: number
  binding?: string
  closed?: true
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isMode = (v: unknown): v is LoginMode => v === 'cross-device' || v === 'same-device'
/** Whether a text is one a row and a request can carry, by the rule the store copies rows with (no lone surrogate):
 *  what a caller hands in is held to it before anything is reserved or signed. */
const isRowText = (text: string): boolean => { try { rowCopy(text); return true } catch { return false } }

/** The row of an attempt as this module wrote it, or undefined; a row of another form is a defect of the store. */
function attemptOf (row: Json | undefined): AttemptRow | undefined {
  if (row === undefined) return undefined
  const w = isObj(row) ? row.window : undefined
  if (!isObj(row) || typeof row.serial !== 'string' || typeof row.id !== 'string' || typeof row.nonce !== 'string' || typeof row.requestId !== 'string' || typeof row.jwt !== 'string' ||
    !isMode(row.mode) || typeof row.head !== 'string' || typeof row.expires !== 'number' || !isObj(w) ||
    (row.binding !== undefined && typeof row.binding !== 'string') || (row.closed !== undefined && row.closed !== true)) {
    throw new Error('login service: the row of an attempt is not one this module wrote')
  }
  return row as unknown as AttemptRow
}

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
  const profile = options.profile, randomOf = options.random, appLink = options.appLink, name = options.name, pathsGiven = options.paths, limitGiven = options.limit
  const { store, now, scope, origin, clientId, did, subtle } = self
  // the method a request names: `did:<name>` of the profile's DID (read once)
  const template: unknown = profile !== null && typeof profile === 'object' ? profile.did : undefined
  const method = typeof template === 'string' ? template.split(':').slice(0, 2).join(':') : undefined
  if (!namesMethod(method) || method === 'did') throw new TypeError(`${who}: profile is not a profile of did-log that names a DID method`)
  const methods: readonly string[] = Object.freeze([method])
  if (typeof randomOf !== 'function') throw new TypeError(`${who}: random is not a function`)
  if (name !== undefined && (typeof name !== 'string' || name.length > CLIENT_NAME_MAX || !isRowText(name))) throw new TypeError(`${who}: name is not well-formed text of at most ${CLIENT_NAME_MAX} characters`)
  if (pathsGiven !== undefined && !isObj(pathsGiven)) throw new TypeError(`${who}: paths is not { response, request }`)
  const response: unknown = pathsGiven === undefined ? LOGIN_PATHS.response : pathsGiven.response
  const request: unknown = pathsGiven === undefined ? LOGIN_PATHS.request : pathsGiven.request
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
  if (!isPath(response, '') || !isPath(request, probe) || !request.endsWith('/')) throw new TypeError(`${who}: paths.response is a path on the origin of the DID, and paths.request one that ends in /, each as the URL parser writes it, without query and fragment`)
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

  /** 16 fresh bytes as text: an id no one can guess, and a segment of a key. */
  function draw (): string {
    const bytes: unknown = Reflect.apply(randomOf, options, [16])
    if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw new TypeError('login service: random did not answer 16 bytes')
    return b64uOf(new Uint8Array(bytes))
  }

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
      const id = draw(), state = draw(), requestId = draw(), nonce = draw()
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
      const serial = `${reserved}.${round}`, owner = attemptOwner(serial)
      const A = attemptKey(state), N = nonceKey(nonce), R = requestKey(requestId), T = tryKey(id)
      const row: AttemptRow = { serial, id, nonce, requestId, window, mode, jwt, head: from.facts.head, expires: expiresAt + PICKUP_LIFETIME_MS, ...(binding !== undefined ? { binding } : {}) }
      const how = await stepOn(store, [self.selfKey, A, N, R, T], now, (rows, at): StepOutcome<'moved' | 'clock' | 'taken' | 'created'> => {
        // the log is the very one the request was signed under, at a time it verifies at and the window holds at
        if (!self.holds(rows.get(self.selfKey), from)) return { result: 'moved' }
        if (!usableAt(at)) return { result: 'clock' }
        // an id that is taken (the random source repeated itself) names another attempt: none of the four is touched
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
    // open, and its window holds, all of it asked of the rows and the clock of one moment. (An id points at a
    // state, and a state may be another attempt's by now; an attempt read a while ago may be closed or gone.)
    return stepOn(store, [R, A], now, (rows, at): StepOutcome<string | null> => {
      const still = rows.get(R)
      const attempt = attemptOf(rows.get(A))
      if (!isObj(still) || still.state !== state || attempt === undefined || attempt.requestId !== requestId || attempt.closed === true) return { result: null }
      return { result: windowHolds(attempt.window, at) ? attempt.jwt : null }
    })
  }

  // alone in the order of the instance: no start of this instance is between its creating step and its answer then
  const sweep = (): Promise<number> => self.queued(async () => store.sweep(scope, now()))

  const { open, didLog, rotateKey, deactivate } = self
  return Object.freeze({ open, didLog, rotateKey, deactivate, start, requestObject, sweep })
}
