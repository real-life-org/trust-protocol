// login/verifier — the verifier of a service that holds state: of each
// person's identifier one copy of its log, and of each nonce whether it is
// open. It applies what did:vh calls "Applying Peer-to-Peer Updates" to the
// log that comes with a login, and admits the login where the token holds
// against the head it then holds. Experimental.
//
// A login runs in two parts.
//
//   without state   on a private copy of the input: the log is verified
//                   under the identifier's profile, and the token is
//                   checked against the head of that log (`checkIdToken`:
//                   everything but the time and the state of the nonce).
//   one step        over the row of the DID and the row of the nonce
//                   (login/store.ts): with the time read in the step, the
//                   log is held against the one kept, evidence is kept, and
//                   the login is admitted or not. The nonce is spent only
//                   with an admitted login, in the same step.
//
// Two things happen in that step and are kept apart. Keeping: a verified
// continuation, a fork and a deactivation are kept whatever the token says.
// Admitting: spends the nonce. A refused answer leaves the nonce open, so
// an invalid or misdirected answer cannot use up a request; an invalid log
// keeps and blocks nothing.
//
// What is kept never goes back: a log kept is replaced only by one that
// continues it; an identifier with two valid continuations is contested,
// for good (no login for it is admitted, its owner's neither; nothing here
// clears it, and a service must not delete the row: deleted, one of the
// branches would come back as a first contact). Beside the log kept, the
// first branch that contradicted it is always kept as evidence, further
// ones up to `EVIDENCE_MAX`, one place per branch (its longest log); a
// branch beyond that is contested all the same. A contested identifier
// still keeps what continues the log kept, a deactivation of that branch
// for one.
//
// At a first contact a log is kept only with a login that is admitted. For
// an identifier the service never admitted nothing is kept, a deactivation
// neither (the test bench keeps that one; here what a stranger sends fills
// nothing).
//
// There is one place that judges an answer, the step. Nothing refuses
// earlier on a look at the store: a second place that judged the same
// thing sooner and with less would have to agree with the step in every
// order of two answers, and did not. So every answer of at most
// `IDENTIFIER_LOG_MAX` characters is verified before the step. How many
// answers a sender may make a service verify is the service's to bound,
// in front of the verifier: its HTTP part by size and rate, and its
// attempts, which find no open attempt for an answer and never call the
// verifier.
//
// What one identifier can make a service keep: its log and up to
// `EVIDENCE_MAX` further branches, each of at most `IDENTIFIER_LOG_MAX`
// characters of JSON (UTF-16 code units, not bytes). Nonces are removed by
// `sweep`, which the service calls.
//
// One call of `login` can cause: one step, which writes at most the row of
// the DID and the row of the nonce. (Where a caller's hook `before` takes
// part, a log refused without the store is said in a step over the hook's
// rows, which writes nothing: `before` is asked first there too.) `issueNonce`: steps that each write one
// row, until one finds its nonce free. `holding`: a read. Nothing is sent.
// A step whose end is not known rejects (`LoginStoreError('unknown')`):
// the login may have been admitted, and `holding` and a new login say what
// holds; the verifier never repeats a step on its own.
//
// The rows of a verifier stand under its audience (`idKey`, `nonceKey`):
// several services may share one stock of rows, and none sees a nonce or an
// identifier of another, and `sweep` removes only this verifier's own rows,
// by its own clock (two services on one stock need no common time).
//
// The profile handed in is read once, when the verifier is made, into the
// verifier's own frozen copy (`profileHeld`): its `did`, `method`, `family`
// and parameter names are those of that moment, whatever a caller does to
// its object afterwards. Its `syntax` check is the caller's function,
// called on the caller's object: what that function reads there is its
// own matter (a pure function, as did-log asks, reads nothing that moves).

import { b64uOf } from '../core.js'
import type { Json } from '../core.js'
import { verify, type Entry, type Profile } from '../did-log/log.js'
import { freezeDeep } from '../util-freeze.js'
import { checkIdToken, tokenWindowHolds, type TokenCheck } from './token.js'
import { REQUEST_LIFETIME_S } from './profile.js'
import { clockOf, rowWrites, step as stepOn, storeOf } from './store.js'
import type { Decide, LoginStore, StepOutcome } from './store.js'
import { validFromOf } from './service.js'

/** The longest nonce a login is looked up under, in characters. */
export const NONCE_MAX = 128
/** How many branches of a fork are kept as evidence for one identifier. */
export const EVIDENCE_MAX = 4
/** The longest log of an identifier a verifier takes, in characters of its JSON. */
export const IDENTIFIER_LOG_MAX = 256 * 1024

/** What a service holds of one identifier. */
export interface Held {
  /** the log kept */
  log: Entry[]
  /** the `versionId` of its head */
  head: string
  /** the head is deactivated */
  deactivated: boolean
  /** the other branches of a fork (beside `log`), in the order they arrived; empty while there is none */
  evidence: Entry[][]
  /** two valid continuations were seen; never cleared */
  contested: boolean
}

export type LoginResult =
  | { kind: 'ok', did: string, versionId: string, step: 'first contact' | 'same head' | 'continued', claims: Readonly<Record<string, unknown>> }
  /** a log shorter than the one kept: a device with an old state; `held` is the head the service keeps */
  | { kind: 'stale', did: string, held: string }
  | { kind: 'contested', did: string, held: string }
  | { kind: 'invalid', reason: string }
  /** did:vh `featureNotSupported`: a well-formed log this verifier cannot process */
  | { kind: 'unsupported', reason: string }

export type Admitted = Extract<LoginResult, { kind: 'ok' }>

/** The state of a nonce at the moment of a step. */
export type NonceState = 'open' | 'spent' | 'expired' | 'unknown'

/** The row of a nonce. `owner` says who issued it: a login is admitted under a nonce only by its owner. */
interface NonceRow { expires: number, spent: boolean, owner: string }

/**
 * What takes part in the step of one login beside the verifier: further
 * rows of the same step, and two decisions inside it, both synchronous.
 * Both are handed the rows `keys` names and never a row of the verifier.
 * - `before`: why this answer is not considered at all (nothing kept, the
 *   nonce untouched, nothing said of its log), or null; it needs `keys`;
 * - `admit`: for a login the verifier would admit, why the caller refuses
 *   it (the nonce untouched, the log still kept), or null, with rows to
 *   write in the same step. A null admits it, and the nonce is spent with
 *   it. A store may run the step again: both run once per run, and only
 *   the last run counts.
 * Every row of a verifier (identifiers, nonces; of this audience or of
 * another) is a verifier's: `keys` names none of them, of this login or of
 * another.
 */
export interface LoginHooks {
  keys?: readonly string[]
  before?: (rows: ReadonlyMap<string, Json>, now: number) => string | null
  admit?: (login: Admitted, rows: ReadonlyMap<string, Json>, now: number) => { refuse: string } | { write?: Readonly<Record<string, Json | null>> }
}

export interface VerifierOptions {
  /** the method of the persons' identifiers, e.g. `vh` of `./did-log` */
  profile: Profile
  /** the service's whole `client_id` */
  audience: string
  /** the service's clock, in milliseconds */
  now: () => number
  store: LoginStore
  /** fresh random bytes of the length asked, from the service's own generator (the library draws none);
   *  needed by `issueNonce` alone */
  random?: (bytes: number) => Uint8Array
  /** the WebCrypto handle every check runs on; the platform's when absent */
  subtle?: SubtleCrypto
}

export interface Verifier {
  /** A nonce for one login, open until it is spent or 300 s have passed. */
  issueNonce (): Promise<string>
  /** One login: the log of the person's identifier (parsed JSON Lines), the token, and the nonce the answer is for. */
  login (input: { log: unknown, token: unknown, nonce: unknown }): Promise<LoginResult>
  /** What the service holds of an identifier (a copy), or undefined. */
  holding (did: string): Promise<Held | undefined>
  /** Remove this verifier's own rows that have run out, its nonces (`LoginStore.sweep` under the verifier's
   *  audience, at the verifier's clock: no row of another service on the same stock); answers how many rows went.
   *  Nothing here calls it: a service does, from time to time. */
  sweep (): Promise<number>
}

/**
 * The rows of a verifier stand under its audience: `login/<audience>/id/<DID>` and
 * `login/<audience>/nonce/<nonce>`, the audience percent-encoded so that it is one segment (no `/`). Two
 * services on one stock of rows so have their own nonces and their own copies of the identifiers, whatever the
 * adapter does; nothing a service's adapter must separate.
 */
export const scopeOf = (audience: string): string => `login/${encodeURIComponent(audience)}/`
export const idKey = (audience: string, did: string): string => `${scopeOf(audience)}id/${did}`
export const nonceKey = (audience: string, nonce: string): string => `${scopeOf(audience)}nonce/${nonce}`
/** Every row of a verifier, of whatever audience: no hook names one. */
const VERIFIER_ROW = /^login\/[^/]*\/(?:id|nonce)\//

type Relation = 'same' | 'extends' | 'behind' | 'diverges'
/** How a verified copy stands to the log kept ("Comparing Copies of a DID Log"): one `versionId` decides, because each
 *  entry hash covers the entry before it. */
function relate (held: Entry[], copy: Entry[]): Relation {
  const k = Math.min(held.length, copy.length) - 1
  if (held[k]?.versionId !== copy[k]?.versionId) return 'diverges'
  return copy.length === held.length ? 'same' : copy.length > held.length ? 'extends' : 'behind'
}
const headOf = (log: Entry[]): string => (log[log.length - 1] as Entry).versionId

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** A row of an identifier as this module wrote it, or undefined: a row of another form is a defect of the store. */
function heldOf (row: Json | undefined): Held | undefined {
  if (row === undefined) return undefined
  if (!isObj(row) || !Array.isArray(row.log) || row.log.length < 1 || typeof row.head !== 'string' || typeof row.deactivated !== 'boolean' || !Array.isArray(row.evidence) || typeof row.contested !== 'boolean') {
    throw new Error('login verifier: the row of an identifier is not one this verifier wrote')
  }
  return row as unknown as Held
}
/** The row of a nonce as it is issued: open until `expires`, to be spent by its owner alone. */
export const nonceRowOf = (owner: string, expires: number): Json => ({ expires, spent: false, owner } satisfies NonceRow) as unknown as Json
/** Whether a row is the row of a nonce issued by `owner`. */
export const nonceOwnedBy = (row: Json | undefined, owner: string): boolean => isObj(row) && typeof row.expires === 'number' && typeof row.spent === 'boolean' && row.owner === owner
/** The row of a nonce, spent: nothing is admitted under it any more. */
export const nonceSpent = (row: Json): Json => ({ ...(row as unknown as NonceRow), spent: true }) as unknown as Json
/**
 * The rows a caller's decision writes, read once and copied, and only rows
 * among those the caller named (`rowWrites` refuses any other): what was
 * checked is what the step is handed.
 */
const ownWrites = (named: readonly string[], given: unknown): Record<string, Json | null> => Object.fromEntries(rowWrites(named, given === undefined ? {} : given))

/** A text with every lone surrogate replaced (U+FFFD): text in the domain of a row. */
const wellFormed = (text: string): string => text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
const nonceWhy = (state: NonceState): string => (state === 'spent' ? 'already used' : state === 'expired' ? 'expired' : 'not issued here')
function nonceStateOf (row: Json | undefined, owner: string, now: number): NonceState {
  if (!nonceOwnedBy(row, owner)) return 'unknown'
  const held = row as unknown as NonceRow
  return held.spent ? 'spent' : now >= held.expires ? 'expired' : 'open'
}

/**
 * What `loginAs` answers beyond a `LoginResult`: an answer the hook `before`
 * did not let be considered (`skipped`: nothing was judged, kept or spent),
 * and for an invalid one whether it was the log that was refused (`log`)
 * or, with a log that verified, the login (`login`: the token, the nonce,
 * a deactivated identifier, the hook `admit`).
 */
export type CoreResult =
  | Exclude<LoginResult, { kind: 'invalid' }>
  | { kind: 'invalid', reason: string, about: 'log' | 'login' }
  | { kind: 'skipped', reason: string }

/** The parts of a verifier a service's attempts build on (login/attempts): the same login, under a nonce of
 *  another owner, with further rows and decisions in its step. Not part of the entry point. */
export interface VerifierCore extends Verifier {
  loginAs (owner: string, input: { log: unknown, token: unknown, nonce: unknown }, hooks?: LoginHooks): Promise<CoreResult>
  /**
   * One step over the row of an identifier and rows of the caller's, for
   * a decision that depends on how the identifier stands at that moment.
   * `decide` is handed the verifier's judgement and never its row:
   * `stands` says that the verifier holds a log of `did` that contains the
   * entry `versionId` (the head a login was admitted under, or a head
   * before the one held now), and that the identifier is neither
   * deactivated nor contested. It decides over its own rows (`keys`, none
   * of them a verifier's), synchronously, and may run more than once.
   */
  standing<T> (did: string, versionId: string, keys: readonly string[], decide: (stands: boolean, rows: ReadonlyMap<string, Json>, now: number) => StepOutcome<T>): Promise<T>
}

const OWN = 'verifier'

/**
 * A profile of did-log as a module holds it: each member read once, the
 * list of parameter names copied, the syntax check bound to the object it
 * came on, all of it frozen. A value that is no profile is the caller's
 * error (a TypeError named after `who`).
 */
export function profileHeld (who: string, given: unknown): Profile {
  const no = (): never => { throw new TypeError(`${who}: profile is not a profile of did-log`) }
  if (!isObj(given)) return no()
  const did = given.did, method = given.method, parameters = given.parameters, family = given.family, syntax = given.syntax
  if (typeof did !== 'string' || typeof method !== 'string' || !Array.isArray(parameters) || (family !== 'vh' && family !== 'webvh') || (syntax !== undefined && typeof syntax !== 'function')) return no()
  const names = [...parameters] as unknown[]
  if (!names.every((name) => typeof name === 'string')) return no()
  return Object.freeze({
    did, method, family, parameters: Object.freeze(names as string[]),
    ...(syntax !== undefined ? { syntax: (id: string) => Reflect.apply(syntax as (id: string) => ReturnType<NonNullable<Profile['syntax']>>, given, [id]) } : {}),
  })
}

/**
 * A verifier over a store. The options are read once. `profile`,
 * `audience`, `now` and `store` of another kind than they must be are the
 * caller's error and throw.
 */
export function createVerifier (options: VerifierOptions): Verifier {
  const { issueNonce, login, holding, sweep } = verifierCore(options)
  return Object.freeze({ issueNonce, login, holding, sweep })
}

export function verifierCore (options: VerifierOptions): VerifierCore {
  const who = 'createVerifier'
  if (!isObj(options)) throw new TypeError(`${who}: the options are not an object`)
  const profile = profileHeld(who, options.profile)
  const audience = options.audience, nowOf = options.now, store = options.store, randomOf = options.random, subtle = options.subtle
  if (typeof audience !== 'string' || audience === '') throw new TypeError(`${who}: audience is not text`)
  // the scope of this verifier's rows, made once: an audience that cannot be a segment of a key (a lone
  // surrogate; such an audience can be in no token either) is the caller's error, here and not at the first login
  let scope: string
  try { scope = scopeOf(audience) } catch { throw new TypeError(`${who}: audience is not well-formed text`) }
  const idOf = (did: string): string => `${scope}id/${did}`, nonceOf = (nonce: string): string => `${scope}nonce/${nonce}`
  // each method of the store is read once and called on the store it came on; the clock is called on the options
  const mine = storeOf(who, store)
  const now = clockOf(who, nowOf, options)
  if (randomOf !== undefined && typeof randomOf !== 'function') throw new TypeError(`${who}: random is not a function`)
  const step = <T>(keys: readonly string[], clock: () => number, decide: Decide<T>): Promise<T> => stepOn(mine, keys, clock, decide)
  const read = mine.read

  async function issueNonce (): Promise<string> {
    if (randomOf === undefined) throw new TypeError('login verifier: issueNonce needs the option random')
    for (let round = 0; round < 8; round++) {
      const bytes: unknown = Reflect.apply(randomOf, options, [16])
      if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw new TypeError('login verifier: random did not answer 16 bytes')
      const text = b64uOf(new Uint8Array(bytes))
      const free = await step([nonceOf(text)], now, (rows, at): StepOutcome<boolean> => {
        if (rows.has(nonceOf(text))) return { result: false }
        return { write: { [nonceOf(text)]: nonceRowOf(OWN, at + REQUEST_LIFETIME_S * 1000) }, result: true }
      })
      if (free) return text
    }
    throw new Error('login verifier: random keeps answering nonces that are taken')
  }

  async function loginAs (owner: string, raw: { log: unknown, token: unknown, nonce: unknown }, hooks: LoginHooks = {}): Promise<CoreResult> {
    // What a result says is text a row can carry (a reason may quote what the answer carried, a name that is half
    // a surrogate pair among it): it goes through the step's copy and to whoever keeps or sends it.
    const invalid = (reason: string, about: 'log' | 'login' = 'log'): CoreResult => ({ kind: 'invalid', reason: wellFormed(reason), about })
    // the hooks' parts, read once
    const keysOf: unknown = hooks.keys, before = hooks.before, admitBy = hooks.admit
    const extra = keysOf === undefined ? [] : [...keysOf as readonly string[]]
    // a hook that decides whether an answer is considered decides by rows, in a step: it names at least one
    if (before !== undefined && extra.length === 0) throw new TypeError('login verifier: the hook before names no row to decide by')
    // The verifier's rows are its own, all of them: a hook names none under either of its prefixes, of this login
    // or of another (the caller's error, before anything is read)
    if (extra.some((k) => typeof k !== 'string' || VERIFIER_ROW.test(k))) throw new TypeError('login verifier: the hooks name a row of the verifier')
    // Each part of the answer is taken on its own, before anything waits, so that nothing the caller changes later
    // reaches what is checked or kept, and so that one part cannot stand in the way of another: a token or a nonce
    // that is no text is no token and no nonce, and the log is still read.
    // (each is read in a try of its own: an answer is whatever a caller hands in, a member that throws when it
    // is read among it, and such a token or nonce is none)
    let given: unknown, tokenGiven: unknown
    try { given = raw?.nonce } catch { given = undefined }
    try { tokenGiven = raw?.token } catch { tokenGiven = undefined }
    /**
     * A log that is refused without the store: said at once where no hook asks first; else in a step over the
     * hooks' rows, where `before` decides whether the answer is considered at all. So what a caller is told of
     * a log never depends on the log where its own rows say the answer is not to be considered.
     */
    const refused = async (result: CoreResult): Promise<CoreResult> => {
      if (before === undefined) return result
      // the step decides one thing, whether the answer is considered; what is said of the log is said after it
      const skip = await step(extra, now, (rows, at): StepOutcome<string | null> => ({ result: before(new Map(rows), at) }))
      return skip !== null ? { kind: 'skipped', reason: skip } : result
    }
    let logText: string | undefined
    try { logText = JSON.stringify(raw?.log) } catch { return refused(invalid('the log is not JSON data')) }
    if (typeof logText !== 'string') return refused(invalid('the log is not JSON data'))
    if (logText.length > IDENTIFIER_LOG_MAX) return refused(invalid(`log: longer than ${IDENTIFIER_LOG_MAX} characters`))
    const input = { log: JSON.parse(logText) as unknown, token: typeof tokenGiven === 'string' ? tokenGiven : undefined }
    // A nonce names a row: one that is no text, empty, or longer than any this verifier issued names none. The
    // answer is still read: a log that continues one the service keeps is kept whatever the nonce.
    const nonce = typeof given === 'string' && given !== '' && given.length <= NONCE_MAX ? given : null
    const NONCE = nonce === null ? null : nonceOf(nonce)

    const check = await verify(input.log, { profile, now: new Date(now()), ...(subtle !== undefined ? { subtle } : {}) })
    if (!check.ok) { const reason = `log: ${check.reason} (entry ${check.at + 1})`; return refused(check.kind === 'invalid' ? invalid(reason) : { kind: 'unsupported', reason: wellFormed(reason) }) }
    const { did, log, head } = check
    // the earliest time at which this log verifies (its head is the latest entry): asked again in the step
    const from = validFromOf(head.versionTime)
    // The token against the head of the log that came with it; it is admitted only where that head is the one
    // kept after the step (same or continued).
    const noNonce = typeof given === 'string' && given !== '' ? 'nonce: not issued here' : 'no nonce'
    const token: TokenCheck = nonce === null
      ? { ok: false, reason: noNonce }
      : await checkIdToken(input.token, { did, head, audience, nonce, ...(subtle !== undefined ? { subtle } : {}) })

    const ID = idOf(did)
    return step([ID, ...(NONCE === null ? [] : [NONCE]), ...extra], now, (rows, at): StepOutcome<CoreResult> => {
      // the hooks are handed their own rows (the step's own copies, as the store gives them): the rows of the
      // verifier are not theirs to see or to change
      const theirRows = new Map<string, Json>()
      for (const k of extra) { const row = rows.get(k); if (row !== undefined) theirRows.set(k, row) }
      const skip = before === undefined ? null : before(theirRows, at)
      if (skip !== null) return { result: { kind: 'skipped', reason: wellFormed(skip) } }
      // a clock set back since the log was checked: at the time of the decision the log must verify as well
      if (at < from) return { result: invalid('log: the head lies in the future at the time of the step') }
      const held = heldOf(rows.get(ID))
      const nonceState: NonceState = NONCE === null ? 'unknown' : nonceStateOf(rows.get(NONCE), owner, at)
      // the nonce is spent only here, with a login that is admitted
      const admit = (next: Held, how: Admitted['step'], keep: boolean): StepOutcome<CoreResult> => {
        const kept: Record<string, Json | null> = keep ? { [ID]: next as unknown as Json } : {}
        // (the log verified: what is refused from here on is the login)
        const no = (reason: string): StepOutcome<CoreResult> => ({ write: kept, result: invalid(reason, 'login') })
        if (next.deactivated) return no('the DID is deactivated')
        if (nonce === null) return no(noNonce)
        if (!token.ok) return no(`token: ${token.reason}`)
        if (!tokenWindowHolds(token, at)) return no('token: outside its time')
        if (nonceState !== 'open' || NONCE === null) return no(`nonce: ${nonceWhy(nonceState)}`)
        const ok: Admitted = { kind: 'ok', did, versionId: next.head, step: how, claims: token.claims }
        // the caller decides on a view of the login; the result is the verifier's own
        const taken = admitBy === undefined ? {} : admitBy(Object.freeze({ ...ok }), theirRows, at)
        if ('refuse' in taken) return no(taken.refuse)
        // What the caller writes is taken once, as the verifier's own copy, and held to the rows the caller named:
        // the rows of the identifier and of the nonce are the verifier's, and a caller that writes them, or any
        // row it did not name, is a defect (the step writes nothing).
        const theirs = ownWrites(extra, taken.write)
        return { write: { ...theirs, ...kept, [NONCE]: nonceSpent(rows.get(NONCE) as Json) }, result: ok }
      }

      if (held === undefined) {
        // First contact: the log is kept only with a login that is admitted. A deactivated one admits nothing and
        // so keeps nothing: for an identifier the service never admitted there is nothing to protect.
        const next: Held = { log, head: head.versionId, deactivated: head.deactivated, evidence: [], contested: false }
        const r = admit(next, 'first contact', true)
        return r.result.kind === 'ok' ? r : { result: r.result }
      }
      const rel = relate(held.log, log)
      if (rel === 'diverges') {
        // A second valid continuation: kept as evidence beside the log kept; from now on no login for this DID is
        // admitted. One place per branch: a log that is a branch already kept, or a shorter copy of it, takes none,
        // and a longer one takes its place. The first branch that contradicted always has a place; further
        // branches up to the bound.
        const evidence = [...held.evidence]
        const at = evidence.findIndex((e) => relate(e, log) !== 'diverges')
        if (at === -1) { if (evidence.length < EVIDENCE_MAX) evidence.push(log) } else if (relate(evidence[at] as Entry[], log) === 'extends') evidence[at] = log
        return { write: { [ID]: { ...held, evidence, contested: true } as unknown as Json }, result: { kind: 'contested', did, held: held.head } }
      }
      if (held.contested) {
        // contested stays, and so does the rule that what continues the log kept is kept (a deactivation of that
        // branch, for one); nothing is admitted
        if (rel !== 'extends') return { result: { kind: 'contested', did, held: held.head } }
        return { write: { [ID]: { ...held, log, head: head.versionId, deactivated: head.deactivated } as unknown as Json }, result: { kind: 'contested', did, held: head.versionId } }
      }
      if (rel === 'behind') return { result: { kind: 'stale', did, held: held.head } }
      if (rel === 'same') return admit(held, 'same head', false)
      // A verified continuation replaces the log kept, whether or not the login that brought it holds.
      return admit({ ...held, log, head: head.versionId, deactivated: head.deactivated }, 'continued', true)
    })
  }

  async function sweep (): Promise<number> {
    return mine.sweep(scope, now())
  }

  async function standing<T> (did: string, versionId: string, keys: readonly string[], decide: (stands: boolean, rows: ReadonlyMap<string, Json>, now: number) => StepOutcome<T>): Promise<T> {
    if (typeof did !== 'string' || did === '' || typeof versionId !== 'string') throw new TypeError('login verifier: the DID and the version are text')
    const extra = [...keys]
    if (extra.some((k) => typeof k !== 'string' || VERIFIER_ROW.test(k))) throw new TypeError('login verifier: the keys name a row of the verifier')
    const ID = idOf(did)
    return step([ID, ...extra], now, (rows, at): StepOutcome<T> => {
      const held = heldOf(rows.get(ID))
      const stands = held !== undefined && !held.contested && !held.deactivated && held.log.some((entry) => entry.versionId === versionId)
      // the caller decides over its own rows; the rows of the verifier are not its to see or to write
      const theirs = new Map<string, Json>()
      for (const k of extra) { const row = rows.get(k); if (row !== undefined) theirs.set(k, row) }
      const outcome = decide(stands, theirs, at)
      // (taken once, and held to the caller's rows: the row of the identifier is named by this step, not by it)
      return { write: ownWrites(extra, outcome.write), result: outcome.result }
    })
  }

  async function holding (did: string): Promise<Held | undefined> {
    if (typeof did !== 'string' || did === '') throw new TypeError('login verifier: the DID is not text')
    return heldOf(await read(idOf(did)))
  }

  // what a login hands back is the verifier's own value, frozen to its depth
  const handed = async (owner: string, input: { log: unknown, token: unknown, nonce: unknown }, hooks?: LoginHooks): Promise<CoreResult> => freezeDeep(await loginAs(owner, input, hooks))
  // a verifier's own login has no hooks: nothing is skipped, and an invalid answer says its reason and no more
  const login = async (input: { log: unknown, token: unknown, nonce: unknown }): Promise<LoginResult> => {
    const r = await loginAs(OWN, input)
    if (r.kind === 'skipped') throw new Error('login verifier: a login without hooks was skipped')
    return freezeDeep(r.kind === 'invalid' ? { kind: 'invalid', reason: r.reason } : r) as LoginResult
  }
  return { issueNonce, login, loginAs: handed, standing, holding, sweep }
}
