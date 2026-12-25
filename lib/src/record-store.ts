// record-store — the holder's durable data as rows under text keys, behind
// one head that carries the compare-and-swap. EXPERIMENTAL: the port the
// engine will write through; today nothing in the library uses it, and the
// one-value `Store` (ports.ts) stays the engine's port.
//
// The adapter is handed no clock, no codec, no meaning of a key and no rule
// about equality of contents. It knows store states, keys, copies,
// transactions and errors; everything that is a decision stays in the
// library.
//
// What an adapter promises:
//
//   one token     `commit` succeeds only if the store is at `expected`
//                 (`null`: empty). Every successful commit returns a fresh
//                 token, also when the head text is the same, also for an
//                 append only, also for a `discard`. A token is never reused
//                 within the life of the store, across states, connections
//                 and reopening. No negative outcome changes the token.
//   order of      a valid request is first held against the token
//   the checks    (`conflict`), then against the state (a change kind that
//                 does not fit it is a TypeError), then its `add`s in the
//                 order given (`exists` names the first key that has a row).
//                 Nothing is written in any of these cases.
//   all or        head or progress, lock, every `put`, `add` and `del`
//   nothing       become durable together or not at all: also when the
//                 process dies in the middle, when the disk is full, when
//                 the n-th write of the commit fails after earlier ones were
//                 accepted. Success is reported when the transaction has
//                 completed, not when its last request succeeded.
//   three ends    on a sound stock (see "a damaged stock" below): `ok`; or
//                 `RecordStoreError('failed', cause)`: confirmed
//                 that nothing was written, the store stays readable and a
//                 later commit can succeed once the cause is gone; or
//                 `RecordStoreError('unknown')`. Before an adapter reports
//                 `unknown` it has ended the attempt, or it orders every
//                 later read and commit behind the attempt's final outcome,
//                 reopening included: a late write of an abandoned attempt
//                 never overtakes an answer already given.
//   rows          `add` never overwrites; `put` replaces; `del` of a missing
//                 key is no error.
//   copies        the whole request (arrays, rows, range, keys) is copied
//                 and checked before the adapter's first wait. What it hands
//                 out is independent of what it keeps, `legacy.state`
//                 included.
//   binding       a row is returned only under the key, area and store it
//                 was written to. An adapter that seals rows binds store
//                 name, row format and the full key into each seal, and the
//                 head with its token as well. A row that does not open, or
//                 opens under another binding, fails the whole read with
//                 `damaged`: it is never left out and never read as absent.
//   reads         every read call sees one complete stock, the one of some
//                 moment during the call: every row of the range committed
//                 before the call began is returned, with or without
//                 `version`. With `version` the call is a `conflict` unless
//                 the token read in the same read transaction as the rows is
//                 that version. Pages of a scan are separate calls: with
//                 `version` a later page conflicts once the token has moved.
//   order         by code unit of the key, no locale. A scan continues after
//                 the last key returned, exclusively.
//   legacy stock  while the one value of the old `Store` is the stock,
//                 `readHead` says `legacy` or, with a move prepared,
//                 `moving`; in both the old value is in force and an
//                 old-port writer can still change it. The token of these
//                 two states covers the old value's own version and the
//                 move's progress together: a write through the old port
//                 makes every prepared `stage`, read with `version`, and
//                 `activate` conflict. `stage` never touches the old value.
//                 `activate` writes the head and replaces the old value by
//                 `lock` in one transaction (and removes what older builds
//                 kept beside it). After a `discard` with `null` the store is
//                 `legacy` again under a token it never had before.
//   lock          the text the library hands over for readers that know only
//                 the old port: an old-format state that every older library
//                 refuses as newer than itself and never initialises over.
//                 `create` writes it too. An adapter can tell the lock it
//                 wrote from a legacy value without opening or interpreting
//                 the text (for example by a mark on the stored row that
//                 older readers ignore), so that the lock without a head is
//                 found and never read as a legacy stock.
//   one writer    the adapter guarantees one writer per holder for the life
//                 of the engine. The contract still holds two raw
//                 connections to the compare-and-swap, and no cache of one
//                 connection may hide a commit of the other.
//
// A damaged stock: one the store cannot stand behind. A head without the
// lock, the lock without a head, rows without either and without a move in
// progress, and, for an adapter that seals, a row or a head that does not
// open or opens under another binding. While the stock is so, `readHead`,
// every read and every commit reject with `RecordStoreError('damaged',
// cause)` and nothing is written; a damaged stock is never reported as
// `empty` or `legacy`, and nothing is created over it. Repairing it is not
// the port's work.
//
// Capacity an adapter must carry, in one transaction where it is a commit; the
// numbers stand in RECORD_LIMITS: a value (`valueBytes`), a
// commit (`commitBytes` in at most `commitRows` rows; head, lock, progress,
// keys and deletions counted), a `get` (`getKeys`). Sizes are UTF-8 bytes of
// the text before sealing. A request over them is refused as malformed. A scan
// page is bounded by `limit` and by `pageBytes`: the adapter returns at least
// one row and sets `more` when it stopped early. A commit is large because one
// act is one commit; an act that needs more than that is refused, not divided.
// The rows of one commit need not fit one page.
// The old value of a legacy stock is readable whatever its size.
//
// Durability: a persistent adapter survives the loss of the process and asks
// its database for strict durability where there is such a setting. No
// adapter promises anything against loss of power or the removal of the
// site's data.
//
// A malformed request is refused with a TypeError before anything is
// attempted: a key outside the alphabet or the length, a key twice anywhere
// in one commit or one `get`, a limit outside 1 to `scanLimit`, `from > to`, a text
// that is not well-formed Unicode, a member a change kind does not have, a
// value or a commit over RECORD_LIMITS.
// `recordCommitRequest`, `recordGetRequest` and `recordScanRequest` are
// these checks, for adapters: each reads the request once and answers its
// own copy. A change kind that does not fit the state is the one refusal
// that needs the stock: it is a TypeError too, decided in the transaction
// after the token, and writes nothing.
//
// The suite `recordStoreContract` (record-store-contract.ts, in `./testing`)
// holds an adapter to this with two connections on one stock;
// `InMemoryRecordStore` (record-store-memory.ts) is the reference.

/** ASCII letters, digits and `/ _ . -`, 1 to 240 characters; ordered by code unit. */
export type RecordKey = string

/** A row: `value` is well-formed Unicode text, kept exactly (a leading U+FEFF too). */
export interface RecordRow { key: RecordKey, value: string }

/** The state of a store, read before anything else. */
export type RecordHead =
  | { kind: 'empty' }
  /** the one-value stock of `Store` */
  | { kind: 'legacy', version: string, state: unknown }
  /** the legacy stock still in force, a move prepared beside it */
  | { kind: 'moving', version: string, state: unknown, progress: string }
  | { kind: 'records', version: string, head: string }

/** One commit's change; each kind fits one or two states. */
export type RecordChange =
  /** on `records` */
  | { kind: 'write', head: string, put?: RecordRow[], add?: RecordRow[], del?: RecordKey[] }
  /** on `empty` */
  | { kind: 'create', head: string, lock: string, put?: RecordRow[], add?: RecordRow[] }
  /** on `legacy` or `moving` */
  | { kind: 'stage', progress: string, put?: RecordRow[], add?: RecordRow[], del?: RecordKey[] }
  /** on `moving`: `null` ends the move (no row may remain) */
  | { kind: 'discard', progress: string | null, del?: RecordKey[] }
  /** on `moving` */
  | { kind: 'activate', head: string, lock: string, put?: RecordRow[], add?: RecordRow[], del?: RecordKey[] }

export interface RecordScanRange { from: RecordKey, to?: RecordKey, after?: RecordKey, limit: number }

export type RecordGetResult = { ok: true, rows: RecordRow[] } | { ok: false, reason: 'conflict' }
export type RecordScanResult = { ok: true, rows: RecordRow[], more: boolean } | { ok: false, reason: 'conflict' }
export type RecordCommitResult =
  | { ok: true, version: string }
  /** the store is not at `expected` */
  | { ok: false, reason: 'conflict' }
  /** an `add` met a row */
  | { ok: false, reason: 'exists', key: RecordKey }

/** EXPERIMENTAL. What an adapter implements; see the header of record-store.ts for every promise. */
export interface RecordStore {
  /** The head, before anything else is read or written. */
  readHead (): Promise<RecordHead>
  /** Rows by key, each hit once, in the order asked; a key without a row is left out. */
  get (keys: RecordKey[], version?: string): Promise<RecordGetResult>
  /** The first `limit` rows with from <= key < to (no `to`: to the end) and key > after, in key order.
   *  `more`: a further row exists in the range. */
  scan (range: RecordScanRange, version?: string): Promise<RecordScanResult>
  /** One commit: all of it or nothing. */
  commit (expected: string | null, change: RecordChange): Promise<RecordCommitResult>
}

export type RecordStoreErrorCode =
  /** confirmed that nothing was written; the store stays readable */
  | 'failed'
  /** it may have been written: its end is not known */
  | 'unknown'
  /** the stock is one the store cannot stand behind; nothing was written */
  | 'damaged'

export class RecordStoreError extends Error {
  readonly code: RecordStoreErrorCode
  constructor (code: RecordStoreErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? (code === 'failed' ? 'record store: nothing was written' : code === 'unknown' ? 'record store: the end of the commit is not known' : 'record store: the stock is damaged'), options)
    this.name = 'RecordStoreError'
    this.code = code
  }
}

/** What an adapter must carry; sizes in UTF-8 bytes. */
export const RECORD_LIMITS: Readonly<{
  keyLength: number, valueBytes: number, commitBytes: number, commitRows: number, getKeys: number, scanLimit: number, pageBytes: number
}> = Object.freeze({
  keyLength: 240,
  valueBytes: 256 * 1024,
  commitBytes: 32 * 1024 * 1024,
  commitRows: 4096,
  getKeys: 500,
  scanLimit: 500,
  pageBytes: 4 * 1024 * 1024,
})

const KEY = /^[A-Za-z0-9/_.-]{1,240}$/

const te = new TextEncoder()
/** Written over by every count and never read; a text longer than it is counted in pieces. */
const scratch = new Uint8Array(64 * 1024)
/** A host whose TextEncoder has no `encodeInto` counts by `countUnits`. */
const encodes = typeof te.encodeInto === 'function'

/** The count unit by unit: the rule for every text, and the way for ill-formed ones and for hosts without `encodeInto`. */
function countUnits (text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ } // a pair: one code point of four bytes
    else n += 3
  }
  return n
}

/** The UTF-8 length of text whose well-formedness is known: `encodeInto` never ends inside a code point. */
function countWellFormed (text: string): number {
  if (!encodes) return countUnits(text)
  let n = 0
  for (let at = 0; at < text.length;) {
    const { read, written } = te.encodeInto(at === 0 ? text : text.slice(at), scratch)
    at += read
    n += written
  }
  return n
}

/**
 * The UTF-8 length of well-formed text. It needs `String.prototype.isWellFormed`, as every check of a request does,
 * and uses `TextEncoder.encodeInto`; on a host without that it falls back to the count unit by unit. Fast for ASCII,
 * which most of a state is; text mostly of other characters may count slower than unit by unit. An ill-formed text, which no request may carry, has a count too: a high
 * surrogate is taken for the first half of a pair whatever follows it, so the count is not that of an encoder,
 * which writes U+FFFD for it.
 */
export function recordTextBytes (text: string): number {
  return (text as unknown as { isWellFormed(): boolean }).isWellFormed() ? countWellFormed(text) : countUnits(text)
}

const refuse = (what: string): never => { throw new TypeError(`record store: ${what}`) }

const keyOf = (where: string, k: unknown): RecordKey => {
  if (typeof k !== 'string' || !KEY.test(k)) refuse(`${where} is no key (ASCII letters, digits and / _ . -, 1 to 240 characters)`)
  return k as string
}

const textOf = (where: string, v: unknown): string => {
  if (typeof v !== 'string' || !(v as unknown as { isWellFormed(): boolean }).isWellFormed()) refuse(`${where} is no well-formed text`)
  return v as string
}

/** A list as an array read once by index; `undefined` is no list. */
const listOf = (where: string, v: unknown): unknown[] | undefined => {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) refuse(`${where} is no list`)
  const list = v as unknown[]
  const n = list.length
  const out: unknown[] = []
  for (let i = 0; i < n; i++) out.push(list[i])
  return out
}

/** A well-formed text within the size of a value; its bytes are given to `count`, so that no text is counted twice. */
const boundedOf = (where: string, v: unknown, count: (bytes: number) => void): string => {
  const text = textOf(where, v)
  const bytes = countWellFormed(text)
  if (bytes > RECORD_LIMITS.valueBytes) refuse(`${where} is over ${RECORD_LIMITS.valueBytes} bytes`)
  count(bytes)
  return text
}

const rowsOf = (where: string, v: unknown, count: (bytes: number) => void): RecordRow[] => {
  const list = listOf(where, v)
  if (list === undefined) return []
  return list.map((r, i) => {
    if (r === null || typeof r !== 'object') refuse(`${where}[${i}] is no row`)
    const row = r as Record<string, unknown>
    const key = keyOf(`${where}[${i}].key`, row.key)
    const value = boundedOf(`${where}[${i}].value`, row.value, count)
    count(key.length) // a key is ASCII
    return { key, value }
  })
}

const keysOf = (where: string, v: unknown): RecordKey[] => (listOf(where, v) ?? []).map((k, i) => keyOf(`${where}[${i}]`, k))

/** The members a change kind has; anything else is the caller's error. */
const MEMBERS: Readonly<Record<RecordChange['kind'], readonly string[]>> = {
  write: ['kind', 'head', 'put', 'add', 'del'],
  create: ['kind', 'head', 'lock', 'put', 'add'],
  stage: ['kind', 'progress', 'put', 'add', 'del'],
  discard: ['kind', 'progress', 'del'],
  activate: ['kind', 'head', 'lock', 'put', 'add', 'del'],
}

/** A commit request, checked and copied: what an adapter writes. */
export interface RecordCommitRequest {
  readonly expected: string | null
  readonly kind: RecordChange['kind']
  /** the head text (write, create, activate), else null */
  readonly head: string | null
  readonly lock: string | null
  /** the progress text (stage, discard); null for a discard that ends the move and for the other kinds */
  readonly progress: string | null
  readonly put: readonly RecordRow[]
  readonly add: readonly RecordRow[]
  readonly del: readonly RecordKey[]
}

/** A commit request checked and copied, with its size; not yet held to the limits of a commit. */
export interface RecordCommitMeasure {
  readonly request: RecordCommitRequest
  /** UTF-8 bytes: head, lock, progress, every key and value of `put` and `add`, every key of `del` */
  readonly bytes: number
  /** head, lock, progress, and every row of `put`, `add` and `del` */
  readonly rows: number
}

/**
 * Internal, not in the root: `recordCommitRequest` without the two limits of a commit (RECORD_LIMITS.commitBytes,
 * .commitRows), and the size it measures. A malformed request throws a TypeError as there. For a writer that tells a
 * request over capacity apart from every other malformed one; the size is measured here and nowhere else.
 */
export function recordCommitMeasure (expected: unknown, change: unknown): RecordCommitMeasure {
  if (expected !== null && typeof expected !== 'string') refuse('expected is a token or null')
  if (change === null || typeof change !== 'object' || Array.isArray(change)) refuse('a change is an object')
  const c = change as Record<string, unknown>
  const kind = c.kind
  if (typeof kind !== 'string' || !Object.hasOwn(MEMBERS, kind)) refuse(`a change kind is one of ${Object.keys(MEMBERS).join(', ')}`)
  const k = kind as RecordChange['kind']
  for (const m of Object.keys(c)) if (!MEMBERS[k].includes(m)) refuse(`a ${k} has no member ${JSON.stringify(m)}`)
  const has = (m: string): boolean => MEMBERS[k].includes(m)
  let bytes = 0
  const count = (n: number): void => { bytes += n }
  const bounded = (where: string, v: unknown): string => boundedOf(where, v, count)
  const head = has('head') ? bounded('head', c.head) : null
  const lock = has('lock') ? bounded('lock', c.lock) : null
  let progress: string | null = null
  if (k === 'stage') progress = bounded('progress', c.progress)
  if (k === 'discard') { const p = c.progress; progress = p === null ? null : bounded('progress', p) }
  const put = has('put') ? rowsOf('put', c.put, count) : []
  const add = has('add') ? rowsOf('add', c.add, count) : []
  const del = has('del') ? keysOf('del', c.del) : []
  const seen = new Set<string>()
  for (const key of [...put.map((r) => r.key), ...add.map((r) => r.key), ...del]) {
    if (seen.has(key)) refuse(`the key ${key} stands twice in one commit`)
    seen.add(key)
  }
  for (const key of del) count(key.length)
  const rows = put.length + add.length + del.length + (head === null ? 0 : 1) + (lock === null ? 0 : 1) + (k === 'stage' || k === 'discard' ? 1 : 0)
  const request: RecordCommitRequest = Object.freeze({
    expected: expected as string | null, kind: k, head, lock, progress, put: Object.freeze(put), add: Object.freeze(add), del: Object.freeze(del),
  })
  return Object.freeze({ request, bytes, rows })
}

/**
 * A commit request read once, checked and copied (every list, row and text
 * its own); a malformed one throws a TypeError. Whether the kind fits the
 * state is not decided here: that needs the stock.
 */
export function recordCommitRequest (expected: unknown, change: unknown): RecordCommitRequest {
  const { request, bytes, rows } = recordCommitMeasure(expected, change)
  if (bytes > RECORD_LIMITS.commitBytes) refuse(`a commit is over ${RECORD_LIMITS.commitBytes} bytes`)
  if (rows > RECORD_LIMITS.commitRows) refuse(`a commit is over ${RECORD_LIMITS.commitRows} rows`)
  return request
}

const versionOf = (v: unknown): string | undefined => {
  if (v !== undefined && typeof v !== 'string') refuse('a version is a token')
  return v as string | undefined
}

/** A `get` request read once, checked and copied; a malformed one throws a TypeError. */
export function recordGetRequest (keys: unknown, version?: unknown): { readonly keys: readonly RecordKey[], readonly version: string | undefined } {
  if (!Array.isArray(keys)) refuse('the keys of a get are a list')
  const own = keysOf('keys', keys)
  if (own.length > RECORD_LIMITS.getKeys) refuse(`a get asks at most ${RECORD_LIMITS.getKeys} keys`)
  if (new Set(own).size !== own.length) refuse('a get asks each key once')
  return Object.freeze({ keys: Object.freeze(own), version: versionOf(version) })
}

/** A `scan` request read once, checked and copied; a malformed one throws a TypeError. */
export function recordScanRequest (range: unknown, version?: unknown): { readonly range: Readonly<RecordScanRange>, readonly version: string | undefined } {
  if (range === null || typeof range !== 'object' || Array.isArray(range)) refuse('a range is an object')
  const r = range as Record<string, unknown>
  for (const m of Object.keys(r)) if (!['from', 'to', 'after', 'limit'].includes(m)) refuse(`a range has no member ${JSON.stringify(m)}`)
  const from = keyOf('from', r.from)
  const toGiven = r.to, afterGiven = r.after, limit = r.limit
  const to = toGiven === undefined ? undefined : keyOf('to', toGiven)
  const after = afterGiven === undefined ? undefined : keyOf('after', afterGiven)
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > RECORD_LIMITS.scanLimit) refuse(`a limit is a whole number from 1 to ${RECORD_LIMITS.scanLimit}`)
  if (to !== undefined && from > to) refuse('from is after to')
  const own: RecordScanRange = { from, limit: limit as number }
  if (to !== undefined) own.to = to
  if (after !== undefined) own.after = after
  return Object.freeze({ range: Object.freeze(own), version: versionOf(version) })
}

/** Whether a change kind fits a state. */
export function recordKindFits (kind: RecordChange['kind'], state: RecordHead['kind']): boolean {
  switch (kind) {
    case 'write': return state === 'records'
    case 'create': return state === 'empty'
    case 'stage': return state === 'legacy' || state === 'moving'
    case 'discard': case 'activate': return state === 'moving'
  }
}
