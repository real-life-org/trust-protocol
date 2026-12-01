// login/verifier — the verifier of a service that holds state: of each
// person's identifier one copy of its log, and of each nonce whether it is
// open. It applies what did:vh calls "Applying Peer-to-Peer Updates" to the
// log that comes with a login, and admits the login where the token holds
// against the head it then holds. Experimental.
//
// A login runs in three parts.
//
//   a look          one step that reads the row the answer's DID names and
//                   the row of its nonce, and writes nothing (see below)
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
// ones up to `EVIDENCE_MAX`; a branch beyond that is contested all the
// same.
//
// At a first contact a log is kept only with a login that is admitted. For
// an identifier the service never admitted nothing is kept, a deactivation
// neither (the test bench keeps that one; here what a stranger sends fills
// nothing). And for an answer that names an identifier the service does
// not keep, under a nonce that is not open, nothing is even verified: it
// costs one step that reads two rows and writes none. (An answer that
// names an identifier the service keeps is verified, whoever sent it; it
// cannot be admitted without an open nonce, and it is kept only where its
// log continues the one kept.)
//
// What one identifier can make a service keep: its log and up to
// `EVIDENCE_MAX` further branches, each of at most `IDENTIFIER_LOG_MAX`
// characters of JSON (UTF-16 code units, not bytes). Nonces are removed by
// `sweep`, which the service calls.
//
// One call of `login` can cause: the look (a step that writes nothing),
// and one step, which writes at most the row of the DID and the row of the
// nonce. `issueNonce`: steps that each write one
// row, until one finds its nonce free. `holding`: a read. Nothing is sent.
// A step whose end is not known rejects (`LoginStoreError('unknown')`):
// the login may have been admitted, and `holding` and a new login say what
// holds; the verifier never repeats a step on its own.
//
// The profile handed in is the caller's object and is read at every login
// (did-log copies what it reads): it must not change while the verifier is
// in use.

import { b64uOf } from '../core.js'
import type { Json } from '../core.js'
import { verify, type Entry, type Profile } from '../did-log/log.js'
import { checkIdToken, tokenWindowHolds, type TokenCheck } from './token.js'
import { REQUEST_LIFETIME_S } from './profile.js'
import type { Decide, LoginStore, StepOutcome } from './store.js'
import { validFromOf } from './service.js'

/** The longest nonce a login is looked up under, in characters. */
export const NONCE_MAX = 128
/** The longest DID an answer's text is looked up under before its log is verified, in characters. */
const DID_HINT_MAX = 512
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
 *   nonce untouched), or null;
 * - `admit`: for a login the verifier would admit, why the caller refuses
 *   it (the nonce untouched, the log still kept), or null, with rows to
 *   write in the same step. A null admits it, and the nonce is spent with
 *   it. A store may run the step again: both run once per run, and only
 *   the last run counts.
 * The rows of the identifier and of the nonce are the verifier's: `keys`
 * must not name them again, and `admit` must not write them.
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
  /** Remove the nonces that have run out (`LoginStore.sweep` at the verifier's clock); answers how many rows went.
   *  Nothing here calls it: a service does, from time to time. */
  sweep (): Promise<number>
}

export const idKey = (did: string): string => `login/id/${did}`
export const nonceKey = (nonce: string): string => `login/nonce/${nonce}`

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
const nonceWhy = (state: NonceState): string => (state === 'spent' ? 'already used' : state === 'expired' ? 'expired' : 'not issued here')
function nonceStateOf (row: Json | undefined, owner: string, now: number): NonceState {
  if (!isObj(row) || typeof row.expires !== 'number' || typeof row.spent !== 'boolean' || row.owner !== owner) return 'unknown'
  return row.spent ? 'spent' : now >= row.expires ? 'expired' : 'open'
}

/** The parts of a verifier a service's attempts build on (login/attempts): the same login, under a nonce of
 *  another owner, with further rows and decisions in its step. Not part of the entry point. */
export interface VerifierCore extends Verifier {
  loginAs (owner: string, input: { log: unknown, token: unknown, nonce: unknown }, hooks?: LoginHooks): Promise<LoginResult>
}

const OWN = 'verifier'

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
  const profile = options.profile, audience = options.audience, nowOf = options.now, store = options.store, randomOf = options.random, subtle = options.subtle
  if (!isObj(profile) || typeof profile.did !== 'string' || typeof profile.method !== 'string') throw new TypeError(`${who}: profile is not a profile of did-log`)
  if (typeof audience !== 'string' || audience === '') throw new TypeError(`${who}: audience is not text`)
  if (typeof nowOf !== 'function') throw new TypeError(`${who}: now is not a function`)
  if (!isObj(store)) throw new TypeError(`${who}: store is not a LoginStore`)
  const stepOf: unknown = store.step, readOf: unknown = store.read, sweepOf: unknown = store.sweep
  if (typeof stepOf !== 'function' || typeof readOf !== 'function' || typeof sweepOf !== 'function') throw new TypeError(`${who}: store is not a LoginStore`)
  if (randomOf !== undefined && typeof randomOf !== 'function') throw new TypeError(`${who}: random is not a function`)
  // each method is called on the object it came on
  const step = <T>(keys: readonly string[], clock: () => number, decide: Decide<T>): Promise<T> => Reflect.apply(stepOf, store, [keys, clock, decide]) as Promise<T>
  const read = (key: string): Promise<Json | undefined> => Reflect.apply(readOf, store, [key]) as Promise<Json | undefined>
  const now = (): number => {
    const t: unknown = Reflect.apply(nowOf, options, [])
    if (!Number.isSafeInteger(t) || (t as number) < 0) throw new TypeError(`login verifier: the clock gave no time: ${String(t)}`)
    return t as number
  }

  async function issueNonce (): Promise<string> {
    if (randomOf === undefined) throw new TypeError('login verifier: issueNonce needs the option random')
    for (let round = 0; round < 8; round++) {
      const bytes: unknown = Reflect.apply(randomOf, options, [16])
      if (!(bytes instanceof Uint8Array) || bytes.length !== 16) throw new TypeError('login verifier: random did not answer 16 bytes')
      const text = b64uOf(new Uint8Array(bytes))
      const free = await step([nonceKey(text)], now, (rows, at): StepOutcome<boolean> => {
        if (rows.has(nonceKey(text))) return { result: false }
        const row: NonceRow = { expires: at + REQUEST_LIFETIME_S * 1000, spent: false, owner: OWN }
        return { write: { [nonceKey(text)]: row as unknown as Json }, result: true }
      })
      if (free) return text
    }
    throw new Error('login verifier: random keeps answering nonces that are taken')
  }

  async function loginAs (owner: string, raw: { log: unknown, token: unknown, nonce: unknown }, hooks: LoginHooks = {}): Promise<LoginResult> {
    const invalid = (reason: string): LoginResult => ({ kind: 'invalid', reason })
    // the hooks' parts, read once
    const keysOf: unknown = hooks.keys, before = hooks.before, admitBy = hooks.admit
    const extra = keysOf === undefined ? [] : [...keysOf as readonly string[]]
    // a private copy before anything else: nothing the caller changes later reaches what is checked or kept
    let input: { log?: unknown, token?: unknown, nonce?: unknown }
    try {
      const text = JSON.stringify({ log: raw?.log, token: raw?.token, nonce: raw?.nonce })
      if (text.length > IDENTIFIER_LOG_MAX * 2) return invalid('the answer is too long')
      input = JSON.parse(text) as typeof input
    } catch { return invalid('the answer is not JSON data') }
    let logText: string
    try { logText = JSON.stringify(input.log) } catch { return invalid('the log is not JSON data') }
    if (typeof logText !== 'string' || logText.length > IDENTIFIER_LOG_MAX) return invalid(`log: longer than ${IDENTIFIER_LOG_MAX} characters`)
    // A nonce names a row: one that is no text, empty, or longer than any this verifier issued names none. The
    // answer is still read: a log that continues one the service keeps is kept whatever the nonce.
    const given = input.nonce
    const nonce = typeof given === 'string' && given !== '' && given.length <= NONCE_MAX ? given : null
    const NONCE = nonce === null ? null : nonceKey(nonce)

    // Before any hash or signature: for an identifier the service does not keep, under a nonce that is not open,
    // the step below would keep nothing and admit nothing, so nothing is verified. Both rows are looked at in one
    // step, at one moment: the refusal is what the whole login would have come to had it run at that moment. (Two
    // readings one after the other could see an identifier not yet kept and then a nonce already spent by the
    // answer that brought it, a pair that never held, and lose a continuation.) The DID here is text of the answer
    // and only finds a row; an answer that names an identifier the service keeps is verified, whoever sent it.
    const named = (input.log as Array<{ state?: { id?: unknown } }> | null)?.[0]?.state?.id
    const hint = typeof named === 'string' && named !== '' && named.length <= DID_HINT_MAX ? idKey(named) : null
    const early = hint === null && NONCE === null
      ? 'unknown' as const
      : await step([...(hint === null ? [] : [hint]), ...(NONCE === null || NONCE === hint ? [] : [NONCE])], now, (rows, at): StepOutcome<NonceState | 'kept'> =>
        ({ result: hint !== null && rows.has(hint) ? 'kept' : NONCE === null ? 'unknown' : nonceStateOf(rows.get(NONCE), owner, at) }))
    if (early !== 'kept' && early !== 'open') return invalid(nonce === null && !(typeof given === 'string' && given !== '') ? 'no nonce' : `nonce: ${nonceWhy(early)}`)

    const check = await verify(input.log, { profile, now: new Date(now()), ...(subtle !== undefined ? { subtle } : {}) })
    if (!check.ok) return { kind: check.kind, reason: `log: ${check.reason} (entry ${check.at + 1})` }
    const { did, log, head } = check
    // the earliest time at which this log verifies (its head is the latest entry): asked again in the step
    const from = validFromOf(head.versionTime)
    // The token against the head of the log that came with it; it is admitted only where that head is the one
    // kept after the step (same or continued).
    const token: TokenCheck = nonce === null
      ? { ok: false, reason: 'no nonce' }
      : await checkIdToken(input.token, { did, head, audience, nonce, ...(subtle !== undefined ? { subtle } : {}) })

    const ID = idKey(did)
    if (extra.includes(ID) || (NONCE !== null && extra.includes(NONCE))) throw new TypeError('login verifier: the hooks name a row of the verifier')
    return step([ID, ...(NONCE === null ? [] : [NONCE]), ...extra], now, (rows, at): StepOutcome<LoginResult> => {
      // the hooks are handed their own rows (the step's own copies, as the store gives them): the rows of the
      // verifier are not theirs to see or to change
      const theirRows = new Map<string, Json>()
      for (const k of extra) { const row = rows.get(k); if (row !== undefined) theirRows.set(k, row) }
      const skip = before === undefined ? null : before(theirRows, at)
      if (skip !== null) return { result: invalid(skip) }
      // a clock set back since the log was checked: at the time of the decision the log must verify as well
      if (at < from) return { result: invalid('log: the head lies in the future at the time of the step') }
      const held = heldOf(rows.get(ID))
      const nonceState: NonceState = NONCE === null ? 'unknown' : nonceStateOf(rows.get(NONCE), owner, at)
      // the nonce is spent only here, with a login that is admitted
      const admit = (next: Held, how: Admitted['step'], keep: boolean): StepOutcome<LoginResult> => {
        const kept: Record<string, Json | null> = keep ? { [ID]: next as unknown as Json } : {}
        const no = (reason: string): StepOutcome<LoginResult> => ({ write: kept, result: invalid(reason) })
        if (next.deactivated) return no('the DID is deactivated')
        if (!token.ok) return no(token.reason === 'no nonce' ? 'no nonce' : `token: ${token.reason}`)
        if (!tokenWindowHolds(token, at)) return no('token: outside its time')
        if (nonceState !== 'open' || NONCE === null) return no(`nonce: ${nonceWhy(nonceState)}`)
        const ok: Admitted = { kind: 'ok', did, versionId: next.head, step: how, claims: token.claims }
        // the caller decides on a view of the login; the result is the verifier's own
        const taken = admitBy === undefined ? {} : admitBy(Object.freeze({ ...ok }), theirRows, at)
        if ('refuse' in taken) return no(taken.refuse)
        // the rows of the identifier and of the nonce are the verifier's: a caller that writes them is a defect, and the step writes nothing
        const theirs = taken.write ?? {}
        if (Object.hasOwn(theirs, ID) || Object.hasOwn(theirs, NONCE)) throw new Error('login verifier: admit writes a row of the verifier')
        const row = rows.get(NONCE) as unknown as NonceRow
        return { write: { ...theirs, ...kept, [NONCE]: { ...row, spent: true } as unknown as Json }, result: ok }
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
        // admitted. The first branch that contradicted is always kept, further ones up to the bound.
        const evidence = [...held.evidence]
        if (evidence.length < EVIDENCE_MAX && !evidence.some((e) => headOf(e) === headOf(log))) evidence.push(log)
        return { write: { [ID]: { ...held, evidence, contested: true } as unknown as Json }, result: { kind: 'contested', did, held: held.head } }
      }
      if (held.contested) return { result: { kind: 'contested', did, held: held.head } }
      if (rel === 'behind') return { result: { kind: 'stale', did, held: held.head } }
      if (rel === 'same') return admit(held, 'same head', false)
      // A verified continuation replaces the log kept, whether or not the login that brought it holds.
      return admit({ ...held, log, head: head.versionId, deactivated: head.deactivated }, 'continued', true)
    })
  }

  async function sweep (): Promise<number> {
    return Reflect.apply(sweepOf as LoginStore['sweep'], store, [now()]) as Promise<number>
  }

  async function holding (did: string): Promise<Held | undefined> {
    if (typeof did !== 'string' || did === '') throw new TypeError('login verifier: the DID is not text')
    return heldOf(await read(idKey(did)))
  }

  return { issueNonce, login: (input) => loginAs(OWN, input), loginAs, holding, sweep }
}
