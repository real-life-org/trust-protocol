// login/self — the service's own identifier: the did:webvh log a service
// logs people in under, kept in the service's store, and the two changes a
// service makes to it (a key change, the deactivation). Experimental.
//
// The DID is given, not made here. The operator writes the first entry
// once (`create` of `./did-log`, with keys of the provider below) and hands
// it to `open`; from then on the log lives in the store, in one row, and
// every instance of the service on that store reads it there.
//
//   the row    `login/<client_id>/self` holds `{ log, index }`: the log as
//              the text that is served (JSON Lines), and which of the
//              service's keys the head names. It has no `expires`: no
//              sweep removes it. The head and whether it is deactivated
//              are never fields of the row: each call verifies the log it
//              read (`verifyService`, at the service's clock) and takes
//              them from there.
//   the keys   one sequence per role, by number (`ServiceKeys`): the head
//              of a log with index n names `auth(n)` as its one login key
//              and `update(n)` as its one update key, and commits to
//              `update(n + 1)`. The first entry has index 0 and every key
//              change adds one; a log whose keys were numbered otherwise
//              is not one this module opens, and neither is one whose
//              head fits more than one number (keys that repeat): a log
//              opened on an empty store is continued with the same keys
//              as in the store it came from, or it is not installed. `open` holds the keys against
//              the head and throws where they differ; a change checks,
//              before anything signs, that the key it signs with is the one
//              the head committed to. So nothing here signs with a key the
//              head does not name.
//   the head   a head that is not deactivated is taken only where the
//              service can use it: its one login key is `<DID>#key-1`, the
//              key the wallet reads a request by (`requestKeyOf`), and its
//              document is one a key change can continue (one verification
//              method, the only entry of `authentication`). A log of
//              another form is not installed.
//   its size   what is kept is what a wallet fetches: a log is installed
//              or published only within the bytes a wallet reads of a
//              service's log (`LOGIN_LIMITS.logBytes`), and one that is
//              not deactivated only with room left for its deactivation
//              (two entries, each the head's document and under a
//              kilobyte beside it). A key
//              change that would leave no such room answers `full`: the
//              service can still deactivate, and moves to a new DID.
//
// What holds for every instance on one store (E12): the log kept never
// goes back and never forks. The row is written by two steps only. One
// installs a log where there is none. The other replaces the log by one
// that continues it, and only where the row still holds the very text the
// change was built on; of two changes built on one head, one is kept and
// the other answers `moved` and is not published. A new head is published
// only where it verifies at the time of the step, and that step is the one
// place that decides it (`early`). Before that, a signature is refused
// where the clock, read as the signer is about to be called, is behind the
// entries of the change (`early` as well); the continued log itself is
// checked at its own time, so a clock that moves while a change is under
// way makes no defect of it.
//
// What holds within one instance, beyond that: its calls of `open`,
// `rotateKey` and `deactivate` run one after the other, each from its
// reading of the row to its end (an order of the instance; what else a
// service signs, the requests of its attempts, runs between them and
// never beside one of them). So once this
// instance has published the deactivation, it calls nothing of the keys
// any more. Across instances this does not hold: an instance that read
// the row before another one deactivated may still call a key and sign;
// what it signed is not published (`moved`). Whoever needs the strong form
// makes the changes at the one instance that signs. A key that never
// answers holds up every later call of this instance, a deactivation
// among them; there is no time limit (one would free the queue while the
// signature is still under way).
//
// A deactivated service is an end state: `open` succeeds and `didLog`
// serves the log, `rotateKey` and `deactivate` answer `deactivated`, and no
// key is called.
//
// What one call can cause (the store's reads and steps; the calls of the
// keys, in this order; nothing is sent):
//
//   open       a read. Where a log is kept: `auth(n)`, `update(n)`,
//              `update(n + 1)` against its head (none for a deactivated
//              one). At a first opening before that: for every n below
//              the number of entries, `auth(n)` and, where it is the
//              head's, `update(n)`, `update(n + 1)`; one step that
//              installs the log (or
//              finds one installed meanwhile); a second read. No signature.
//   didLog     a read, without a verification.
//   rotateKey  a read; `update(n + 1)`, `update(n + 2)`, `auth(n + 1)`; one
//              signature by `update(n + 1)`; one step.
//   deactivate a read; `update(n + 1)`; two signatures by it (the first
//              turns pre-rotation off); one step.
//   Each of the two changes ends after its read for a deactivated log,
//   and before its step where a signature was refused or the log would
//   outgrow what a wallet fetches.
//
// A step whose end is not known rejects (`LoginStoreError('unknown')`): the
// change may be published, and the next call reads what holds. Nothing is
// repeated here on its own.

import type { Json } from '../core.js'
import { isBytes } from '../caller-input.js'
import { authKeyChangeProblem, deactivate as deactivateLog, fromJsonl, keyHash, multikey, rotate, toJsonl, type Entry, type Signer, type Version } from '../did-log/log.js'
import { webvh } from '../did-log/profiles.js'
import { CLIENT_ID_PREFIX, requestKeyOf, SERVICE_KEY_FRAGMENT } from './profile.js'
import { locate, serviceOf, validFromOf, verifyService, type ServiceFacts, type VerifiedService } from './service.js'
import { clockOf, step as stepOn, storeOf } from './store.js'
import { LOGIN_LIMITS } from './transport.js'
import type { LoginStore, StepOutcome } from './store.js'
import { scopeOf } from './verifier.js'

/**
 * The service's keys: one sequence of update keys and one of login keys,
 * by number from 0. Each call answers the signing capability of that key
 * (its Ed25519 public key, 32 bytes, and a function that signs), at once
 * or as a Promise. The same number always answers the same key. How the
 * keys are held is the service's own matter (a seed, an HSM).
 */
export interface ServiceKeys {
  update (n: number): Signer | Promise<Signer>
  auth (n: number): Signer | Promise<Signer>
}

/** What the service's own identifier is made from. */
export interface SelfOptions {
  /** the service's did:webvh, as its first entry made it */
  did: string
  keys: ServiceKeys
  /** the service's clock, in milliseconds */
  now: () => number
  store: LoginStore
  /** the WebCrypto handle every hash and every check runs on; the platform's when absent. It is held as the
   *  object it is: its methods are called on it at each use (a handle is trusted like the platform's own) */
  subtle?: SubtleCrypto
}

/** What the service's log says, from a verified reading of the row. */
export interface ServiceState {
  readonly did: string
  /** the `versionId` of the head */
  readonly head: string
  /** the number of entries */
  readonly versions: number
  readonly deactivated: boolean
}

export type KeyChange =
  /** the new head is kept: it is what `didLog` serves from now on */
  | { readonly kind: 'published', readonly head: string, readonly versions: number, readonly deactivated: boolean }
  /** the DID is deactivated: nothing changes any more, and no key was called */
  | { readonly kind: 'deactivated' }
  /** another change was kept first; this one is not published. A new call builds on what holds now. */
  | { readonly kind: 'moved' }
  /** the service's clock is behind the entry that would be written: at `from` (ms) it is not. Not published. */
  | { readonly kind: 'early', readonly from: number }
  /** the log would outgrow what a wallet fetches, or leave no room for the deactivation. Not published (the
   *  signature was made); `deactivate` still works. */
  | { readonly kind: 'full' }

/** The service's own identifier: its log, and the changes a service makes to it. */
export interface ServiceSelf {
  /**
   * Open the service on its store. At the first opening `log` is the log
   * the operator wrote (JSON Lines) and is installed; later the log kept
   * holds, and a `log` handed in must be that log or a beginning of it.
   * Throws where no log is kept and none is given, where a log does not
   * verify as the log of the service's DID, where a log handed in is not
   * the one kept, and where the keys are not the keys of the head.
   */
  open (o?: { log?: string }): Promise<ServiceState>
  /** The log as it is served at the did:webvh location (JSON Lines), or null where none is kept. */
  didLog (): Promise<string | null>
  /** The key change: the committed update key signs, and the document names the next login key. */
  rotateKey (): Promise<KeyChange>
  /** The end of the DID (did:webvh 1.0, Deactivate). */
  deactivate (): Promise<KeyChange>
}

/** The row of the service's own log. */
interface SelfRow { log: string, index: number }
/** A signing capability as this module holds it: its own copy of the key, the function bound to its object. */
type HeldSigner = Readonly<Signer>
/** A log verified as the log of the service's DID: the handle `verifyService` issued, what it stands for, and the head. */
export interface Checked { service: VerifiedService, facts: ServiceFacts, head: Version }
/** The row as read and verified at the service's clock. `text` is what a later step holds the row against. */
export interface Reading extends Checked { text: string, index: number }

/**
 * The parts the service's attempts build on (login/attempts): the same
 * four calls, the queue of the instance, a verified reading of the row and
 * a held key. Not part of the entry point.
 */
export interface SelfCore extends ServiceSelf {
  /** run `job` alone: after every call of this instance that began before it, whatever those came to, and before
   *  every call that begins after it (`open`, a key change) */
  queued<T> (job: () => Promise<T>): Promise<T>
  /** run `job` beside other jobs of its kind (the start of an attempt), but never beside one that runs alone:
   *  after every such job that began before it, and before every one that begins after it */
  shared<T> (job: () => Promise<T>): Promise<T>
  /** the store and the clock, as held; the scope of the service's rows; the origin of its DID */
  readonly store: LoginStore
  readonly now: () => number
  readonly scope: string
  readonly origin: string
  readonly did: string
  /** the WebCrypto handle of the options, as read once */
  readonly subtle: SubtleCrypto | undefined
  /** the row, verified at the clock of now, or undefined where there is none; throws where it does not verify */
  current (): Promise<Reading | undefined>
  key (role: 'update' | 'auth', n: number): Promise<HeldSigner>
  /** whether a row of the service, as a step sees it, still holds the very log of a reading */
  holds (row: Json | undefined, reading: Reading): boolean
  /** the key of the row */
  readonly selfKey: string
  readonly clientId: string
}

/**
 * More bytes than an entry of a deactivation has beside its document: the
 * version id and time, the parameters (one update key at most), one proof,
 * the names and the line's end. They come to under 700 bytes for a DID of
 * the longest form this code resolves; the test holds the bound.
 */
export const ENTRY_BESIDE_DOCUMENT = 1024

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isoSeconds = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z')

/**
 * The service's own identifier over a store, with what the attempts build
 * on. The options are read once; a `did` that is no did:webvh this code
 * resolves, and `keys`, `now` or `store` of another kind than they must
 * be, are the caller's error and throw a TypeError here. Making it reads
 * nothing from the store.
 */
export function selfCore (options: SelfOptions): SelfCore {
  const who = 'createLoginService'
  if (!isObj(options)) throw new TypeError(`${who}: the options are not an object`)
  const did = options.did, keys = options.keys, nowOf = options.now, storeGiven = options.store, subtle = options.subtle
  if (typeof did !== 'string') throw new TypeError(`${who}: did is not text`)
  const where = locate(did)
  if ('error' in where) throw new TypeError(`${who}: did: ${where.error}`)
  if (!isObj(keys)) throw new TypeError(`${who}: keys is not an object`)
  const updateOf: unknown = keys.update, authOf: unknown = keys.auth
  if (typeof updateOf !== 'function' || typeof authOf !== 'function') throw new TypeError(`${who}: keys has no update and auth`)
  const now = clockOf(who, nowOf, options)
  const store = storeOf(who, storeGiven)
  const profile = webvh(where.rest)
  const clientId = CLIENT_ID_PREFIX + did
  const SELF = `${scopeOf(clientId)}self`
  const crypto = subtle !== undefined ? { subtle } : {}

  /** One key of the service: asked once per use, its parts read once. An answer of another kind is the keys' defect. */
  async function key (role: 'update' | 'auth', n: number): Promise<HeldSigner> {
    const given: unknown = await Reflect.apply(role === 'update' ? updateOf as () => unknown : authOf as () => unknown, keys, [n])
    if (!isObj(given)) throw new TypeError(`login service: keys.${role}(${n}) answered no signing capability`)
    const publicKey: unknown = given.publicKey, sign: unknown = given.sign
    if (!isBytes(publicKey) || publicKey.length !== 32 || typeof sign !== 'function') throw new TypeError(`login service: keys.${role}(${n}) answered no signing capability`)
    return Object.freeze({ publicKey: new Uint8Array(publicKey), sign: (bytes: Uint8Array) => Reflect.apply(sign, given, [bytes]) as Promise<Uint8Array> })
  }

  /** A row as this module wrote it, or undefined; a row of another form is a defect of the store. */
  function rowOf (row: Json | undefined): SelfRow | undefined {
    if (row === undefined) return undefined
    if (!isObj(row) || typeof row.log !== 'string' || !Number.isSafeInteger(row.index) || (row.index as number) < 0) throw new Error('login service: the row of the service is not one this module wrote')
    return { log: row.log, index: row.index as number }
  }

  /** A log verified as the log of the service's DID at a time (the clock of now where none is given), or why not. */
  async function verified (text: string, at: number = now()): Promise<Checked | { error: string }> {
    const check = await verifyService(did, text, new Date(at), subtle)
    return check.ok ? { service: check.service, facts: serviceOf(check.service), head: check.head } : { error: check.reason }
  }

  async function current (): Promise<Reading | undefined> {
    const row = rowOf(await store.read(SELF))
    if (row === undefined) return undefined
    const check = await verified(row.log)
    if ('error' in check) throw new Error(`login service: the log kept does not verify at the service's clock: ${check.error}`)
    return { text: row.log, index: row.index, ...check }
  }

  const stateOf = (r: { facts: ServiceFacts }): ServiceState => Object.freeze({ did: r.facts.did, head: r.facts.head, versions: r.facts.versions, deactivated: r.facts.deactivated })

  /**
   * Why a text is not a log to keep, by its size, or null: more bytes than
   * a wallet fetches; or, not deactivated, no room for the two entries of
   * its deactivation. Each of those is the head's document as did-log
   * writes it (`JSON.stringify`: the text handed in may spell the same
   * document shorter) and, beside it, members of a bounded length
   * (`ENTRY_BESIDE_DOCUMENT`).
   */
  function outgrown (text: string, r: Checked): string | null {
    const bytes = (t: string): number => new TextEncoder().encode(t).length
    const size = bytes(text)
    if (size > LOGIN_LIMITS.logBytes) return `the log is longer than the ${LOGIN_LIMITS.logBytes} bytes a wallet fetches`
    if (r.facts.deactivated) return null
    const entry = bytes(JSON.stringify(r.head.doc)) + ENTRY_BESIDE_DOCUMENT
    return size + 2 * entry > LOGIN_LIMITS.logBytes ? `the log leaves no room for its deactivation within the ${LOGIN_LIMITS.logBytes} bytes a wallet fetches` : null
  }

  /** Whether the head committed to `next`, and to nothing else. */
  const committedTo = async (head: Version, next: HeldSigner): Promise<boolean> =>
    head.nextKeyHashes.length === 1 && head.nextKeyHashes[0] === await keyHash(multikey(next.publicKey), subtle)

  /**
   * Why the service cannot use a head that is not deactivated, whatever its
   * keys, or null: the rule the wallet reads a request by, and the rule a
   * key change continues a document by.
   */
  function unusable (r: Checked): string | null {
    if (requestKeyOf(r.facts) === null) return `the head does not name exactly one login key, #${SERVICE_KEY_FRAGMENT}`
    const problem = authKeyChangeProblem(r.head.doc)
    return problem === null ? null : `a key change cannot continue the head: ${problem}`
  }

  /** Why the keys of index n are not the keys of a head, or null: all three are held, in the order named in the header. */
  async function misfit (r: Checked, n: number): Promise<string | null> {
    if (requestKeyOf(r.facts)?.multikey !== multikey((await key('auth', n)).publicKey)) return `the login key of the head is not keys.auth(${n})`
    if (r.head.updateKeys.length !== 1 || r.head.updateKeys[0] !== multikey((await key('update', n)).publicKey)) return `the update key of the head is not keys.update(${n})`
    if (!await committedTo(r.head, await key('update', n + 1))) return `the head does not commit to keys.update(${n + 1}), and to that alone`
    return null
  }

  /** The keys of index n against a head that is not deactivated; throws where the service cannot use it. */
  async function holdKeys (r: Checked, n: number): Promise<void> {
    const why = unusable(r) ?? await misfit(r, n)
    if (why !== null) throw new Error(`login service: ${why}`)
  }

  /**
   * Which of the service's keys a head names: the one number below the
   * number of entries whose three keys are the head's. Throws where there
   * is none, and where there is more than one (keys that repeat): the
   * next key change would then depend on the number guessed, and two
   * stores opened on one log would continue it with different keys.
   */
  async function indexOf (r: Checked): Promise<number> {
    const why = unusable(r)
    if (why !== null) throw new Error(`login service: ${why}`)
    let found: number | undefined
    for (let n = 0; n < r.facts.versions; n++) {
      if (await misfit(r, n) !== null) continue
      if (found !== undefined) throw new Error(`login service: the head fits more than one number of the service keys (${found} and ${n}); which keys continue the log cannot be told from it`)
      found = n
    }
    if (found === undefined) throw new Error('login service: the head names none of the service keys: for no n below the number of entries are keys.auth(n), keys.update(n) and keys.update(n + 1) its login key, its update key and its commitment')
    return found
  }

  /** Whether `shorter` is `longer` or a beginning of it (each entry hash covers the entry before it). */
  const beginsWith = (longer: ServiceFacts, shorter: ServiceFacts): boolean =>
    shorter.versions <= longer.versions && longer.versionIds[shorter.versions - 1] === shorter.head

  // ── the order of the instance ────────────────────────────────────────
  // A job that runs alone (an opening, a key change) waits for every job begun before it and holds up every job
  // begun after it. Jobs that share (starts of attempts) run beside each other in between.
  const settled = (p: Promise<unknown>): Promise<void> => p.then(() => undefined, () => undefined)
  let alone: Promise<void> = Promise.resolve()
  const sharing = new Set<Promise<void>>()
  function queued<T> (job: () => Promise<T>): Promise<T> {
    const run = Promise.all([alone, ...sharing]).then(job)
    alone = settled(run)
    return run
  }
  function shared<T> (job: () => Promise<T>): Promise<T> {
    const run = alone.then(job)
    const done = settled(run)
    sharing.add(done)
    void done.then(() => sharing.delete(done))
    return run
  }

  async function openNow (given: string | undefined): Promise<ServiceState> {
    let handed: Checked | undefined
    if (given !== undefined) {
      const check = await verified(given)
      if ('error' in check) throw new Error(`login service: the log handed in does not verify as the log of ${did}: ${check.error}`)
      handed = check
    }
    let kept = await current()
    if (kept === undefined) {
      if (handed === undefined || given === undefined) throw new Error('login service: no log is kept; the first opening takes the log the operator wrote')
      // a log is installed only where the service can use its head and continue it; a deactivated one names no key that signs
      const index = handed.facts.deactivated ? 0 : await indexOf(handed)
      const from = handed.facts.validFrom
      const row: SelfRow = { log: given.endsWith('\n') ? given : `${given}\n`, index }
      const size = outgrown(row.log, handed)
      if (size !== null) throw new Error(`login service: the log handed in is not installed: ${size}`)
      const how = await stepOn(store, [SELF], now, (rows, at): StepOutcome<'kept' | 'early' | 'installed'> => {
        // a log another opening installed first holds; it is held against the one handed in below
        if (rows.has(SELF)) return { result: 'kept' }
        if (at < from) return { result: 'early' }
        return { write: { [SELF]: row as unknown as Json }, result: 'installed' }
      })
      if (how === 'early') throw new Error('login service: the head of the log handed in lies in the future at the time of the step')
      kept = await current()
      if (kept === undefined) throw new Error('login service: the row of the service is gone')
    }
    if (handed !== undefined && !beginsWith(kept.facts, handed.facts)) throw new Error('login service: the log handed in is not the log kept, nor a beginning of it')
    if (!kept.facts.deactivated) await holdKeys(kept, kept.index)
    return stateOf(kept)
  }

  /** The time of an entry after `head`: the second of now, and at least one second after the head. */
  const nextTime = (head: Version): string => isoSeconds(Math.max(now(), Date.parse(head.versionTime) + 1000))

  /**
   * One change: built on a reading of the row, published in a step that
   * holds the row against that reading. `write` signs and answers the
   * continued log; it is called only for a head that is not deactivated,
   * with a key the head committed to. The signer it is handed asks the
   * clock as it is called, and refuses where the latest entry of the change
   * (`last`) lies further ahead than a verifier at that clock tolerates.
   */
  async function change (index: (n: number) => number, last: (time: string) => string, write: (entries: Entry[], signer: HeldSigner, n: number, time: string) => Promise<Entry[]>): Promise<KeyChange> {
    const from = await current()
    if (from === undefined) throw new Error('login service: no log is kept; open the service first')
    if (from.facts.deactivated) return Object.freeze({ kind: 'deactivated' })
    const n = from.index
    const signer = await key('update', n + 1)
    if (!await committedTo(from.head, signer)) throw new Error(`login service: the head does not commit to keys.update(${n + 1}), and to that alone`)
    const time = nextTime(from.head)
    const end = last(time)
    // a time a log cannot carry (a year of more than four digits) is a clock that is wrong, before anything signs
    if (!/^\d{4}-/.test(time) || !/^\d{4}-/.test(end)) throw new Error(`login service: the service's clock gives a time a log cannot carry: ${end}`)
    const early = validFromOf(end)
    // the one way to the key's signature: asked at the call itself, for every signature of the change
    // (did-log reports whatever a signer throws as the signer's failure: what the clock said is kept here)
    let refused: { clock: unknown } | 'early' | undefined
    const asked: HeldSigner = Object.freeze({
      publicKey: signer.publicKey,
      sign: async (bytes: Uint8Array) => {
        let at: number
        try { at = now() } catch (clock) { refused = { clock }; throw clock }
        if (at < early) { refused = 'early'; throw new Error('login service: the entry lies ahead of the service\'s clock') }
        return signer.sign(bytes)
      },
    })
    const entries = fromJsonl(from.text) as Entry[]
    let out: Entry[]
    try { out = await write(entries, asked, n, time) } catch (e) {
      const why = refused as { clock: unknown } | 'early' | undefined
      if (why === 'early') return Object.freeze({ kind: 'early', from: early })
      // a clock that gave no time is the clock's error (a TypeError), as everywhere else
      if (why !== undefined) throw why.clock
      throw e
    }
    // what is published is the text kept and, after it, the new entries: what was served stays as it was served
    const text = from.text + toJsonl(out.slice(entries.length))
    // the continued log is checked at its own time: whether the clock takes it is decided in the step, and only there
    const next = await verified(text, Date.parse(end))
    if ('error' in next) throw new Error(`login service: the continued log does not verify: ${next.error}`)
    if (!beginsWith(next.facts, from.facts) || next.facts.versions <= from.facts.versions || next.facts.validFrom !== early) throw new Error('login service: the continued log does not continue the log kept')
    if (outgrown(text, next) !== null) return Object.freeze({ kind: 'full' })
    const row: SelfRow = { log: text, index: index(n) }
    const how = await stepOn(store, [SELF], now, (rows, at): StepOutcome<'moved' | 'early' | 'published'> => {
      const kept = rowOf(rows.get(SELF))
      if (kept === undefined || kept.log !== from.text) return { result: 'moved' }
      if (at < early) return { result: 'early' }
      return { write: { [SELF]: row as unknown as Json }, result: 'published' }
    })
    if (how === 'moved') return Object.freeze({ kind: 'moved' })
    if (how === 'early') return Object.freeze({ kind: 'early', from: early })
    return Object.freeze({ kind: 'published', head: next.facts.head, versions: next.facts.versions, deactivated: next.facts.deactivated })
  }

  const secondAfter = (time: string): string => isoSeconds(Date.parse(time) + 1000)

  const rotateNow = (): Promise<KeyChange> => change((n) => n + 1, (time) => time, async (entries, signer, n, time) => {
    const next = await key('update', n + 2)
    const auth = await key('auth', n + 1)
    return rotate(entries, { profile, signer, next: [next.publicKey], authKey: auth.publicKey, time, ...crypto })
  })

  // under pre-rotation the deactivation is two entries, the second one second after the first (did-log `deactivate`)
  const deactivateNow = (): Promise<KeyChange> => change((n) => n, secondAfter, (entries, signer, _n, time) =>
    deactivateLog(entries, { profile, signer, time, ...crypto }))

  async function didLog (): Promise<string | null> {
    return rowOf(await store.read(SELF))?.log ?? null
  }

  async function open (o?: { log?: string }): Promise<ServiceState> {
    // the caller's value is read here, once, before anything waits
    if (o !== undefined && !isObj(o)) throw new TypeError('login service: open takes { log? }')
    const given: unknown = o?.log
    if (given !== undefined && typeof given !== 'string') throw new TypeError('login service: the log handed to open is not text (JSON Lines)')
    return queued(() => openNow(given))
  }

  return {
    open,
    didLog,
    rotateKey: () => queued(rotateNow),
    deactivate: () => queued(deactivateNow),
    queued,
    shared,
    current,
    holds: (row, reading) => rowOf(row)?.log === reading.text,
    key,
    selfKey: SELF,
    clientId,
    store,
    now,
    scope: scopeOf(clientId),
    origin: where.origin,
    did,
    subtle,
  }
}
