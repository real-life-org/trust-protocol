// rows-logical — the LOGICAL rows TEST format of a holder state in a `RecordStore` (record-store.ts): one record
// row per row of the cut (rows-cut.ts), so that a commit writes only the rows an act changed (rows-diff.ts).
// Private: in no entry point; engine-logical.ts uses it, reachable only through the test factories
// (rows-logical-testing.ts). A thin version of steps 9 and 10 of the fine sketch "the holder state as rows"
// (section 12.10): load, write, settle, for a first measurement in the app.
//
// What this format does NOT do (each is a later step of the fine sketch, section 12): no hash tree over the rows,
// no derived (HMAC) row keys, no sealed envelope `{ id, path, v }`, no bounded tick or resume (a commit over the
// port's limits is refused, not divided), no revisions, no move of an installation, and no reader for a stock of
// another codec. And no digest over the whole state: it would cost the whole text on every commit. The integrity of
// the row SET is what the tree will add; until then this format detects a damaged row (a key that is no path of the
// cut, a text that is not canonical, anything `join` refuses) but NOT a missing row of a map entry or a stale row
// left from an earlier commit: such a stock loads as a different state.
//
// Codecs. Rows are cut with the table of the cut version the head names, and that table belongs to the codec the
// rows were written at: a codec that changes the set of parts gets a new cut version. This format reads and writes
// the current codec only (`codecRefusal`, the one rule, decided from the head before any row is read): a stock of
// a newer codec is refused as `codec-newer`, one of an older codec as `codec-unknown` (this library has no way from
// it), both as the codec's refusals, apart from damage. No device has stored rows, so there is no older stock to
// read. What the first released codec change needs: a reader of the older cut version with its own table, the
// joined state migrated whole (decodeState), cut with the new table, and the difference taken between the two ROW
// SETS (not `diff` of two states: its `before` must be canonical under the current table); built with that change,
// not before.
//
// Rows:
//
//   r/<b64>   one row of the cut: <b64> is base64url (no padding) of the UTF-8 of the cut's one path encoding,
//             `pathText` ([tag, ...key]) for a plain row and `fragText` ([[tag, ...key], i, n]) for a fragment;
//             the value is the row's text (the canonical JSON of the entry, or the fragment of it). A key over
//             240 characters cannot be written: such an entry is refused (`key`, answered as store-capacity).
//   a/<id>    an attempt (rows-write.ts, rows-settle.ts), empty, as in the test format
//   head      canonical JSON of { format: 'test-logical-1', cut: <cut version>, codec, commitSeq, attempts }
//
// The format name is a test name: no format number is allocated before delivery. The lock handed to `create` is
// the test format's (rows-format.ts ROWS_LOCK). A stock being filled by `writeLogicalStock` carries the head
// `{"format":"test-logical-1-filling"}` until its last page: no reader of this format opens it.
//
// Loading (`loadLogical`) reads the head, decides on its codec (`codecRefusal`), then every `r/` row in pages under the head's token, turns each key back
// into its path (refusing a key that is not the canonical encoding of a path), joins the rows (rows-cut.ts `join`,
// which refuses non-canonical text, unknown tags, contradictions) and checks the head's `codec` and `commitSeq`
// against the joined state. It validates nothing with the codec: the caller admits the state.
import { jcs } from './core.js'
import { CODEC, StateCodecError } from './codec.js'
import type { Dec, HolderState } from './state.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordRow, RecordStore } from './record-store.js'
import { CUT_VERSION, CutError, cut, fragText, join, pathText, tableFor } from './rows-cut.js'
import type { Row, RowPath } from './rows-cut.js'
import type { Change, RowAddress } from './rows-diff.js'
import { LOAD_RESTARTS, ROWS_LOCK, isAttemptId } from './rows-format.js'
import { ATTEMPTS_MAX, attemptFree, attemptKey } from './rows-write.js'
import type { RowsProof } from './rows-write.js'
import type { HeadAttempts } from './rows-settle.js'

/** The format mark (a test name). */
export const LOGICAL_FORMAT = 'test-logical-1'
/** The head of a stock that `writeLogicalStock` is still filling: an unknown format to every reader. */
export const LOGICAL_FILLING = jcs({ format: 'test-logical-1-filling' })
/** The key prefix of the rows of the cut. */
export const LOGICAL_PREFIX = 'r/'
const RANGE = { from: 'r/', to: 'r0' } // '0' follows '/' in ASCII: every key under r/ and nothing else
const MAX_KEY = 240

// ── keys ───────────────────────────────────────────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
/** the six bits of an ASCII character of the alphabet, -1 for every other one */
const SEXTET = new Int8Array(128).fill(-1)
for (let i = 0; i < B64.length; i++) SEXTET[B64.charCodeAt(i)] = i
/** where `bytesOfKey` decodes to: room for the longest key */
const keyBytes = new Uint8Array(Math.floor((MAX_KEY - LOGICAL_PREFIX.length) * 6 / 8))
const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })

function b64 (bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    const left = bytes.length - i
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (left > 1 ? B64[(n >> 6) & 63] : '') + (left > 2 ? B64[n & 63] : '')
  }
  return out
}

/**
 * The bytes the characters of `key` after the prefix encode in base64url, or null where they are not exactly the
 * encoding `b64` writes. Three rules decide that without encoding again: every character is of the alphabet (so no
 * padding), no single character is left over (it carries less than a byte), and the bits of the last character
 * that belong to no byte are zero. A text that keeps them is the only one that decodes to its bytes.
 * `key` has at most MAX_KEY characters. The result is a view of `keyBytes`: good until the next call.
 */
function bytesOfKey (key: string): Uint8Array | null {
  let o = 0, n = 0, bits = 0
  for (let i = LOGICAL_PREFIX.length; i < key.length; i++) {
    const c = key.charCodeAt(i)
    const v = c < 128 ? SEXTET[c] : -1
    if (v < 0) return null
    n = (n << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      keyBytes[o++] = n >> bits
      n &= (1 << bits) - 1 // what is left over belongs to the next byte
    }
  }
  if (bits === 6 || n !== 0) return null
  return keyBytes.subarray(0, o)
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** the bytes the key of a path or fragment encodes: the UTF-8 of its one text */
const rowBytes = (row: { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number } }): Uint8Array =>
  te.encode(row.frag === undefined ? pathText(row.path) : fragText(row.path, row.frag))

/** The key of a row of the cut (a row or an address of one), or null where it would exceed 240 characters. */
export function logicalKey (row: { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number } }): string | null {
  const key = LOGICAL_PREFIX + b64(rowBytes(row))
  return key.length > MAX_KEY ? null : key
}

/** The path (and fragment coordinates) a key of this format names, or null for a key that is not the canonical
 *  encoding of one: base64url of the UTF-8 of `pathText` or `fragText`, in exactly the form they write. */
export function pathOfKey (key: string): { path: RowPath, frag?: { i: number, n: number } } | null {
  if (!key.startsWith(LOGICAL_PREFIX) || key.length > MAX_KEY) return null
  const bytes = bytesOfKey(key)
  if (bytes === null) return null
  let v: unknown
  try { v = JSON.parse(td.decode(bytes)) } catch { return null }
  if (!Array.isArray(v) || v.length === 0) return null
  const segments = (xs: unknown[]): string[] | null => (xs.length >= 1 && xs.every((x) => typeof x === 'string') ? xs as string[] : null)
  let out: { path: RowPath, frag?: { i: number, n: number } }
  if (typeof v[0] === 'string') {
    const s = segments(v)
    if (s === null) return null
    out = { path: { tag: s[0], key: s.slice(1) } }
  } else {
    if (v.length !== 3 || !Array.isArray(v[0]) || !Number.isSafeInteger(v[1]) || !Number.isSafeInteger(v[2])) return null
    const s = segments(v[0])
    if (s === null) return null
    out = { path: { tag: s[0], key: s.slice(1) }, frag: { i: v[1] as number, n: v[2] as number } }
  }
  // the one encoding, judged on the bytes of the key itself and not on the decoded text: the decoder is lenient (it
  // drops a byte order mark), so two keys could otherwise name one path. The bytes stand for the key: `bytesOfKey`
  // gives the same bytes to no two keys. A path the writer cannot encode (text that is not well-formed) is no key
  // of this format either.
  try { return sameBytes(rowBytes(out), bytes) ? out : null } catch { return null }
}

// ── the head ───────────────────────────────────────────────────────────

export interface LogicalHead {
  readonly format: typeof LOGICAL_FORMAT
  readonly cut: number
  readonly codec: number
  readonly commitSeq: Dec
  readonly attempts: readonly string[]
}

export type LogicalHeadParse =
  | { ok: true, head: LogicalHead }
  /** `unknown`: a head of another format or of a cut version this library does not know (build rule 9) */
  | { ok: false, kind: 'unknown' | 'malformed', why: string }

const MEMBERS = ['attempts', 'codec', 'commitSeq', 'cut', 'format']
const DEC = /^(0|[1-9][0-9]{0,17})$/
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const count = (x: unknown): boolean => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0

/** Parse a head text strictly; never throws. Format and cut version first: another is `unknown`. */
export function parseLogicalHead (headText: unknown): LogicalHeadParse {
  const bad = (why: string): LogicalHeadParse => ({ ok: false, kind: 'malformed', why })
  try {
    if (typeof headText !== 'string') return bad('the head is no text')
    if (headText.length > RECORD_LIMITS.valueBytes || !(headText as unknown as { isWellFormed(): boolean }).isWellFormed() ||
      recordTextBytes(headText) > RECORD_LIMITS.valueBytes) return bad('the head is no well-formed text within the size of a value')
    let h: unknown
    try { h = JSON.parse(headText) } catch { return bad('the head is no JSON') }
    if (!isObj(h)) return bad('the head is no object')
    if (typeof h.format !== 'string') return bad('format is no text')
    if (h.format !== LOGICAL_FORMAT) return { ok: false, kind: 'unknown', why: `unknown format ${JSON.stringify(h.format.slice(0, 64))}` }
    if (!count(h.cut)) return bad('cut is no non-negative safe integer')
    try { tableFor(h.cut) } catch { return { ok: false, kind: 'unknown', why: `unknown cut version ${String(h.cut)}` } }
    const keys = Object.keys(h).sort()
    if (keys.length !== MEMBERS.length || keys.some((k, i) => k !== MEMBERS[i])) return bad(`the members are not exactly ${MEMBERS.join(', ')}`)
    if (!count(h.codec)) return bad('codec is no non-negative safe integer')
    if (typeof h.commitSeq !== 'string' || !DEC.test(h.commitSeq)) return bad('commitSeq is no canonical decimal text')
    const at = h.attempts
    if (!Array.isArray(at) || at.some((a) => !isAttemptId(a))) return bad('attempts is no list of key parts')
    if (new Set(at).size !== at.length) return bad('an attempt stands twice')
    if (jcs(h) !== headText) return bad('the head is not in canonical form')
    return { ok: true, head: Object.freeze({ format: LOGICAL_FORMAT, cut: h.cut as number, codec: h.codec as number, commitSeq: h.commitSeq, attempts: Object.freeze([...at as string[]]) }) }
  } catch {
    return bad('the head could not be read')
  }
}

/** The attempts a head of this format lists (for settling, rows-settle.ts). */
export const logicalHeadAttempts: HeadAttempts = (headText) => {
  const parsed = parseLogicalHead(headText)
  return parsed.ok ? { ok: true, attempts: parsed.head.attempts } : { ok: false, why: parsed.why }
}

/** The head text, checked with the reader's own parser: a head it would refuse is a TypeError. */
export function logicalHeadOf (codec: number, commitSeq: Dec, attempts: readonly string[]): { text: string, head: LogicalHead } {
  const text = jcs({ format: LOGICAL_FORMAT, cut: CUT_VERSION, codec, commitSeq, attempts: [...attempts] })
  const parsed = parseLogicalHead(text)
  if (!parsed.ok) throw new TypeError(`logical: the head built would be refused: ${parsed.why}`)
  return { text, head: parsed.head }
}

/** The one rule on a stock's codec (see the head of this file): null for the current codec, else the codec's
 *  refusal: `codec-newer` for a newer one, `codec-unknown` for an older one (no reader of its cut). */
export function codecRefusal (codec: number): StateCodecError | null {
  if (codec === CODEC) return null
  if (codec > CODEC) return new StateCodecError('codec-newer', `codec ${codec} is newer than ${CODEC}`)
  return new StateCodecError('codec-unknown', `logical: a stock of codec ${codec}; this format reads codec ${CODEC} only (no reader of an older cut)`)
}

// ── loading ────────────────────────────────────────────────────────────

export type LogicalLoad =
  | { kind: 'empty' }
  /** the token is the caller's: nothing but the head was read */
  | { kind: 'hit', version: string }
  /** `state`: what the rows say, joined (observably `JSON.parse(jcs(state))`), not validated, not frozen */
  | { kind: 'loaded', version: string, head: LogicalHead, state: HolderState, rows: number }
  /** a head of another codec (`codecRefusal`): no row was read; the refusal belongs to the caller */
  | { kind: 'codec', version: string, head: LogicalHead, refusal: StateCodecError }
  /** a stock this format does not read: `legacy`, `moving`, a head of an unknown format or cut, a malformed head */
  | { kind: 'refused', reason: 'legacy' | 'moving' | 'unknown' | 'malformed', why: string }
  | { kind: 'damaged', why: string, cause?: unknown }
  | { kind: 'busy', attempts: number }

/**
 * Load a stock of the format. `known`: the token the caller holds the state of, or null. `failed` and `unknown`
 * of a read are thrown as they are; the store's `damaged` is a result. `pageSize` (1 to 500) for tests.
 */
export async function loadLogical (records: RecordStore, known: string | null, options?: { pageSize?: number }): Promise<LogicalLoad> {
  const limit = options?.pageSize ?? RECORD_LIMITS.scanLimit
  if (!Number.isInteger(limit) || limit < 1 || limit > RECORD_LIMITS.scanLimit) throw new TypeError('logical: a page size is from 1 to 500')
  try {
    attempt: for (let a = 0; a <= LOAD_RESTARTS; a++) {
      const top = await records.readHead()
      if (top.kind === 'empty') return { kind: 'empty' }
      if (top.kind === 'legacy' || top.kind === 'moving') return { kind: 'refused', reason: top.kind, why: `a ${top.kind} stock is never read or touched by the logical test format` }
      const parsed = parseLogicalHead(top.head)
      if (!parsed.ok) return { kind: 'refused', reason: parsed.kind, why: parsed.why }
      const head = parsed.head
      const version = top.version
      if (known !== null && known === version) return { kind: 'hit', version }
      // another codec's rows are cut by another table: nothing of them is read
      const refusal = codecRefusal(head.codec)
      if (refusal !== null) return { kind: 'codec', version, head, refusal }
      const rows: Row[] = []
      let after: string | undefined
      for (;;) {
        const page = await records.scan(after === undefined ? { ...RANGE, limit } : { ...RANGE, after, limit }, version)
        if (!page.ok) continue attempt
        for (const r of page.rows) {
          const at = pathOfKey(r.key)
          if (at === null) return { kind: 'damaged', why: `the row ${r.key} is no path of the cut` }
          rows.push(at.frag === undefined ? { path: at.path, text: r.value } : { path: at.path, frag: at.frag, text: r.value })
        }
        if (!page.more || page.rows.length === 0) break
        after = page.rows[page.rows.length - 1].key
      }
      let state: HolderState
      try { state = join(rows, head.cut) } catch (e) {
        if (!(e instanceof CutError)) throw e
        return { kind: 'damaged', why: `the rows do not join: ${e.message}`, cause: e }
      }
      if (state.codec !== head.codec) return { kind: 'damaged', why: `the stored codec ${JSON.stringify(state.codec)} differs from the head's ${head.codec}` }
      if (state.commitSeq !== head.commitSeq) return { kind: 'damaged', why: `the stored commitSeq ${JSON.stringify(state.commitSeq)} differs from the head's ${head.commitSeq}` }
      return { kind: 'loaded', version, head, state, rows: rows.length }
    }
    return { kind: 'busy', attempts: LOAD_RESTARTS + 1 }
  } catch (e) {
    if (e instanceof RecordStoreError && e.code === 'damaged') return { kind: 'damaged', why: e.message, cause: e }
    throw e
  }
}

// ── writing ────────────────────────────────────────────────────────────

/** The record rows of rows of the cut; a key too long is `{ key: null, path }`. */
function recordRows (rows: readonly Row[]): { rows: RecordRow[] } | { rows: null, path: string } {
  const out: RecordRow[] = []
  for (const r of rows) {
    const key = logicalKey(r)
    if (key === null) return { rows: null, path: pathText(r.path) }
    out.push({ key, value: r.text })
  }
  return { rows: out }
}

/** What a writer holds from its last load or commit. */
export interface LogicalBase { readonly version: string, readonly head: LogicalHead }

export interface LogicalWriteInput {
  readonly base: LogicalBase
  /** the diff of the attempt (rows-diff.ts), in `pathText` order */
  readonly changes: readonly Change[]
  /** codec and commitSeq of the next state */
  readonly codec: number
  readonly commitSeq: Dec
  /** a fresh id, not in the base's list */
  readonly attempt: string
  /** ids of the base's list whose rows go (rows-attempts.ts) */
  readonly settled: readonly string[]
}

export type LogicalWritePrepared =
  | { readonly ok: true, readonly change: RecordChange, readonly proof: RowsProof, readonly head: LogicalHead, readonly bytes: number, readonly rows: number, readonly puts: number, readonly dels: number }
  /** over RECORD_LIMITS */
  | { readonly ok: false, readonly reason: 'capacity', readonly bytes: number, readonly rows: number }
  /** the head would list more than ATTEMPTS_MAX attempts */
  | { readonly ok: false, readonly reason: 'attempts', readonly listed: number }
  /** a row whose key would exceed 240 characters */
  | { readonly ok: false, readonly reason: 'key', readonly path: string }

/**
 * One write on `base`: the rows put, the stale and deleted rows and the settled attempt rows deleted, the attempt
 * row added, the new head. Capacity first (the request as measured by the port), then the port's own check of the
 * whole request. Pure: nothing is read or written. A malformed input is a TypeError.
 */
export function logicalWrite (input: LogicalWriteInput): LogicalWritePrepared {
  const { base, changes, codec, commitSeq, attempt } = input
  const settled = [...input.settled]
  const listed = [...base.head.attempts]
  if (!isAttemptId(attempt)) throw new TypeError('logical: an attempt id is a key part')
  if (!attemptFree(base, attempt)) throw new TypeError(`logical: the attempt ${attempt} is listed already`)
  const settledSet = new Set(settled)
  if (settledSet.size !== settled.length) throw new TypeError('logical: a settled id stands twice')
  for (const id of settled) if (!listed.includes(id)) throw new TypeError(`logical: the settled id ${String(id)} is not in the base's list`)
  const attempts = [...listed.filter((id) => !settledSet.has(id)), attempt]
  if (attempts.length > ATTEMPTS_MAX) return { ok: false, reason: 'attempts', listed: attempts.length }
  const put: RecordRow[] = []
  const del: string[] = []
  const gone = (a: RowAddress): void => { const k = logicalKey(a); if (k !== null) del.push(k) } // a key too long was never written
  for (const c of changes) {
    if (c.op === 'put') {
      const got = recordRows(c.rows)
      if (got.rows === null) return { ok: false, reason: 'key', path: got.path }
      put.push(...got.rows)
    }
    for (const a of c.stale) gone(a)
  }
  const puts = put.length, dels = del.length
  for (const id of settled) del.push(attemptKey(id))
  const { text, head } = logicalHeadOf(codec, commitSeq, attempts)
  const change: RecordChange = { kind: 'write', head: text, put, add: [{ key: attemptKey(attempt), value: '' }], del }
  const size = recordCommitMeasure(base.version, change)
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return { ok: false, reason: 'capacity', bytes: size.bytes, rows: size.rows }
  recordCommitRequest(base.version, change)
  return { ok: true, change, proof: Object.freeze({ attempt, commitSeq, base: base.version }), head, bytes: size.bytes, rows: size.rows, puts, dels }
}

/**
 * The `create` of a fresh stock holding `state` in one commit, its attempt (if any) added; null where it is over
 * what one commit carries (`writeLogicalStock` pages it). `state` is one the cut accepts; a key too long throws.
 */
export function logicalCreate (state: HolderState, attempt: string | null): { change: RecordChange, head: LogicalHead } | null {
  const got = recordRows(cut(state))
  if (got.rows === null) throw new RangeError(`logical: the row key of ${got.path} would exceed ${MAX_KEY} characters`)
  const { text, head } = logicalHeadOf(state.codec, state.commitSeq, attempt === null ? [] : [attempt])
  const change: RecordChange = { kind: 'create', head: text, lock: ROWS_LOCK, put: got.rows, ...(attempt === null ? {} : { add: [{ key: attemptKey(attempt), value: '' }] }) }
  const size = recordCommitMeasure(null, change)
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return null
  recordCommitRequest(null, change)
  return { change, head }
}

/**
 * Write `state` (one the cut accepts) as a stock of the format into an EMPTY record store, in as many commits as
 * the port's limits need: a `create` under the head LOGICAL_FILLING, `write`s of further pages under it, the
 * format's head (no attempt listed) with the last page. Not a move: no `moving` state, no legacy lock; a store
 * that is not empty is refused before anything is written, and a conflict on any page ends with an error (a
 * stock left `filling` is never opened by this format). Returns the token and the number of commits.
 */
export async function writeLogicalStock (records: RecordStore, state: HolderState): Promise<{ version: string, commits: number }> {
  // the one rule on the codec, as a reader applies it: rows of another codec are never written
  const refusal = codecRefusal(state.codec)
  if (refusal !== null) throw refusal
  const got = recordRows(cut(state))
  if (got.rows === null) throw new RangeError(`logical: the row key of ${got.path} would exceed ${MAX_KEY} characters`)
  const top = await records.readHead()
  if (top.kind !== 'empty') throw new Error(`logical: a stock is written into an empty record store only, not a ${top.kind} one`)
  const { text: head } = logicalHeadOf(state.codec, state.commitSeq, [])
  // pages within the port's limits, the larger of the two heads and the lock counted in every page
  const overhead = recordTextBytes(ROWS_LOCK) + Math.max(recordTextBytes(head), recordTextBytes(LOGICAL_FILLING)) + 2
  const pages: RecordRow[][] = [[]]
  let bytes = overhead
  for (const r of got.rows) {
    const size = recordTextBytes(r.key) + recordTextBytes(r.value)
    const page = pages[pages.length - 1]
    if (page.length > 0 && (page.length + 3 > RECORD_LIMITS.commitRows || bytes + size > RECORD_LIMITS.commitBytes)) { pages.push([]); bytes = overhead }
    pages[pages.length - 1].push(r)
    bytes += size
  }
  let version: string | null = null
  for (const [i, page] of pages.entries()) {
    const last = i === pages.length - 1
    const change: RecordChange = i === 0
      ? { kind: 'create', head: last ? head : LOGICAL_FILLING, lock: ROWS_LOCK, put: page }
      : { kind: 'write', head: last ? head : LOGICAL_FILLING, put: page }
    recordCommitRequest(version, change)
    const res = await records.commit(version, change)
    if (!res.ok) throw new Error(`logical: page ${i + 1} of ${pages.length} was not written (${res.reason}); the stock is left filling`)
    version = res.version
  }
  return { version: version as string, commits: pages.length }
}
