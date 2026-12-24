// rows-logical — the LOGICAL rows TEST format of a holder state in a `RecordStore` (record-store.ts): one record
// row per row of the cut (rows-cut.ts), so that a commit writes only the rows an act changed (rows-diff.ts).
// Private: in no entry point; engine-logical.ts uses it, reachable only through the test factories
// (rows-logical-testing.ts).
//
// What this format does NOT do: no hash tree over the rows, no list of row families in the head, no bounded tick or
// resume (a commit over the port's limits is refused, not divided), no move of an installation, and no reader for a
// stock of another codec. And no digest over the whole state: it would cost the whole text on every commit. The
// integrity of the row SET is what the tree will add; until then this format detects a damaged row (a value that is
// no envelope, a text that is not canonical, anything `join` refuses) but NOT:
//   - a missing row of a map entry, or a stale row left from an earlier commit: such a stock loads as a different state
//   - a row under a key that is not its own: the load takes the path from the envelope and derives no key, so any
//     well-formed row key (rows-key.ts `isRowKey`) is taken. The state is right and the row is replaced and deleted where
//     it stands; a new row whose key it takes is refused as damage (`logicalWrite`).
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
//   r/…       one row of the cut: the key derived from its path under the host's row key (rows-key.ts),
//             the value the envelope (rows-envelope.ts): canonical JSON of [path, id], a line break, the row's text
//   a/<id>    an attempt (rows-write.ts, rows-settle.ts), empty, as in the test format
//   head      canonical JSON of { format: 'test-logical-2', cut: <cut version>, codec, commitSeq, attempts, keyCheck }
//
// `id` is the attempt id of the commit that writes the row, so (key, id) names one written text. It is given where a
// write is prepared and nowhere else: `logicalWrite` (the engine's attempt), `logicalCreate` (its first attempt) and
// `writeLogicalStock` (a writer mark drawn per run, a counter per page). The diff, the candidate and the cut know no id.
//
// The row key and the stock. A key opens nothing: the load takes each path from its envelope, so a stock would load
// under any row key, and a commit under another one would delete nothing and write a second row beside each it
// replaces. Two things exclude that. The head carries `keyCheck`, the check value of the row key the stock is
// written under, judged with every head read (`judgeHead`), before any row and before settling. And a write names a
// row that stands only by the key it was READ at (`RowTable`): only a new row's key is derived, and a change of a
// row the table does not hold is a defect of this library, refused before the store is called (`RowTableError`).
//
// The format name is a test name: no format number is allocated before delivery. The lock handed to `create` is
// the test format's (rows-format.ts ROWS_LOCK). A stock being filled by `writeLogicalStock` carries the head
// `{"format":"test-logical-2-filling"}` until its last page: no reader of this format opens it.
//
// Loading (`loadLogical`) reads the head, judges it, then reads every `r/` row in pages under the head's token, takes
// each path from its envelope (refusing a value that is none, and two rows of one path), joins the rows (rows-cut.ts
// `join`, which refuses non-canonical text, unknown tags, contradictions) and checks the head's `codec` and
// `commitSeq` against the joined state. It derives no key and validates nothing with the codec: the caller admits
// the state.
import { jcs } from './core.js'
import { CODEC, StateCodecError } from './codec.js'
import type { Entropy } from './entropy.js'
import { InfraError } from './results.js'
import type { Dec, HolderState } from './state.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordRow, RecordStore } from './record-store.js'
import { CUT_VERSION, CutError, cut, join, tableFor } from './rows-cut.js'
import type { Row } from './rows-cut.js'
import type { Change } from './rows-diff.js'
import { PATH_BYTES, RowTable, envelopeOf, readEnvelope } from './rows-envelope.js'
import type { RowPlace } from './rows-envelope.js'
import { LOAD_RESTARTS, ROWS_LOCK, isAttemptId } from './rows-format.js'
import { addressText, isKeyCheck, isRowKey, keyPlaceholder } from './rows-key.js'
import type { RowKeys } from './rows-key.js'
import { ATTEMPTS_MAX, attemptFree, attemptId, attemptKey, writerMark } from './rows-write.js'
import type { RowsProof } from './rows-write.js'
import type { HeadAttempts } from './rows-settle.js'

/** The format mark (a test name). */
export const LOGICAL_FORMAT = 'test-logical-2'
/** The head of a stock that `writeLogicalStock` is still filling: an unknown format to every reader. */
export const LOGICAL_FILLING = jcs({ format: 'test-logical-2-filling' })
const RANGE = { from: 'r/', to: 'r0' } // '0' follows '/' in ASCII: every key under r/ and nothing else

// ── the head ───────────────────────────────────────────────────────────

export interface LogicalHead {
  readonly format: typeof LOGICAL_FORMAT
  readonly cut: number
  readonly codec: number
  readonly commitSeq: Dec
  readonly attempts: readonly string[]
  /** the check value of the row key the stock is written under (rows-key.ts) */
  readonly keyCheck: string
}

export type LogicalHeadParse =
  | { ok: true, head: LogicalHead }
  /** `unknown`: a head of another format or of a cut version this library does not know (build rule 9) */
  | { ok: false, kind: 'unknown' | 'malformed', why: string }

const MEMBERS = ['attempts', 'codec', 'commitSeq', 'cut', 'format', 'keyCheck']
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
    if (!isKeyCheck(h.keyCheck)) return bad('keyCheck is no check value')
    if (jcs(h) !== headText) return bad('the head is not in canonical form')
    return { ok: true, head: Object.freeze({ format: LOGICAL_FORMAT, cut: h.cut as number, codec: h.codec as number, commitSeq: h.commitSeq, attempts: Object.freeze([...at as string[]]), keyCheck: h.keyCheck }) }
  } catch {
    return bad('the head could not be read')
  }
}

/** The head text, checked with the reader's own parser: a head it would refuse is a TypeError. */
export function logicalHeadOf (codec: number, commitSeq: Dec, attempts: readonly string[], keyCheck: string): { text: string, head: LogicalHead } {
  const text = jcs({ format: LOGICAL_FORMAT, cut: CUT_VERSION, codec, commitSeq, attempts: [...attempts], keyCheck })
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

export type HeadVerdict =
  | { readonly kind: 'ok', readonly head: LogicalHead }
  /** a head this format does not read (`parseLogicalHead`) */
  | { readonly kind: 'refused', readonly reason: 'unknown' | 'malformed', readonly why: string }
  /** the stock is written under another row key: `store-row-key` */
  | { readonly kind: 'row-key', readonly refusal: InfraError }
  /** the stock is under this row key and of another codec (`codecRefusal`) */
  | { readonly kind: 'codec', readonly head: LogicalHead, readonly refusal: StateCodecError }

/**
 * The one judgement of a head, for every reader (opening, reading, settling), before any row is read. `check`: the
 * check value of the row key the caller holds. The order:
 *
 *   1. format and cut version, then the exact members (`parseLogicalHead`): what is no head of this format says
 *      nothing about a row key
 *   2. the row key: a stock under another key is not this opening's, and nothing more of its head is acted on
 *   3. the codec
 *
 * The row key comes before the codec because the codec concerns only who reads rows: settling reads none and goes on
 * under another codec (`logicalHeadAttempts`), but never under another row key. So the verdict `codec` is given only
 * for a stock whose key was found right.
 */
export function judgeHead (headText: unknown, check: string): HeadVerdict {
  const parsed = parseLogicalHead(headText)
  if (!parsed.ok) return { kind: 'refused', reason: parsed.kind, why: parsed.why }
  const head = parsed.head
  if (head.keyCheck !== check) return { kind: 'row-key', refusal: new InfraError('store-row-key', 'logical: the stock is written under another row key; nothing was read or written') }
  const refusal = codecRefusal(head.codec)
  return refusal === null ? { kind: 'ok', head } : { kind: 'codec', head, refusal }
}

/** The attempts a head of this format lists, for settling (rows-settle.ts) under the row key with the check value
 *  `check`. A codec is no matter of settling. */
export const logicalHeadAttempts = (check: string): HeadAttempts => (headText) => {
  const v = judgeHead(headText, check)
  if (v.kind === 'refused') return { ok: false, why: v.why }
  if (v.kind === 'row-key') return { ok: false, why: v.refusal.message, refusal: v.refusal }
  return { ok: true, attempts: v.head.attempts }
}

// ── loading ────────────────────────────────────────────────────────────

export type LogicalLoad =
  | { kind: 'empty' }
  /** the token is the caller's: nothing but the head was read */
  | { kind: 'hit', version: string }
  /** `state`: what the rows say, joined (observably `JSON.parse(jcs(state))`), not validated, not frozen; `table`:
   *  where each of its rows stands */
  | { kind: 'loaded', version: string, head: LogicalHead, state: HolderState, table: RowTable }
  /** a stock under another row key (`judgeHead`): no row was read; the refusal belongs to the caller */
  | { kind: 'row-key', refusal: InfraError }
  /** a head of another codec (`codecRefusal`): no row was read; the refusal belongs to the caller */
  | { kind: 'codec', version: string, head: LogicalHead, refusal: StateCodecError }
  /** a stock this format does not read: `legacy`, `moving`, a head of an unknown format or cut, a malformed head */
  | { kind: 'refused', reason: 'legacy' | 'moving' | 'unknown' | 'malformed', why: string }
  | { kind: 'damaged', why: string, cause?: unknown }
  | { kind: 'busy', attempts: number }

/**
 * Load a stock of the format. `check`: the check value of the row key the caller holds (no key is derived here).
 * `known`: the token the caller holds the state of, or null. `failed` and `unknown`
 * of a read are thrown as they are; the store's `damaged` is a result. `pageSize` (1 to 500) for tests.
 */
export async function loadLogical (records: RecordStore, check: string, known: string | null, options?: { pageSize?: number }): Promise<LogicalLoad> {
  const limit = options?.pageSize ?? RECORD_LIMITS.scanLimit
  if (!Number.isInteger(limit) || limit < 1 || limit > RECORD_LIMITS.scanLimit) throw new TypeError('logical: a page size is from 1 to 500')
  try {
    attempt: for (let a = 0; a <= LOAD_RESTARTS; a++) {
      const top = await records.readHead()
      if (top.kind === 'empty') return { kind: 'empty' }
      if (top.kind === 'legacy' || top.kind === 'moving') return { kind: 'refused', reason: top.kind, why: `a ${top.kind} stock is never read or touched by the logical test format` }
      const verdict = judgeHead(top.head, check)
      if (verdict.kind === 'refused') return { kind: 'refused', reason: verdict.reason, why: verdict.why }
      if (verdict.kind === 'row-key') return { kind: 'row-key', refusal: verdict.refusal }
      const version = top.version
      if (known !== null && known === version) return { kind: 'hit', version }
      const head = verdict.head
      // another codec's rows are cut by another table: nothing of them is read
      if (verdict.kind === 'codec') return { kind: 'codec', version, head, refusal: verdict.refusal }
      const rows: Row[] = []
      const table = new RowTable()
      let after: string | undefined
      for (;;) {
        const page = await records.scan(after === undefined ? { ...RANGE, limit } : { ...RANGE, after, limit }, version)
        if (!page.ok) continue attempt
        for (const r of page.rows) {
          if (!isRowKey(r.key)) return { kind: 'damaged', why: `the row ${r.key} stands under no row key` }
          const e = readEnvelope(r.value)
          if (e === null) return { kind: 'damaged', why: `the row ${r.key} holds no envelope` }
          if (!table.add(e.address, { key: r.key, id: e.id })) return { kind: 'damaged', why: `the row ${r.key} names a path another row names` }
          rows.push(e.row)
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
      return { kind: 'loaded', version, head, state, table }
    }
    return { kind: 'busy', attempts: LOAD_RESTARTS + 1 }
  } catch (e) {
    if (e instanceof RecordStoreError && e.code === 'damaged') return { kind: 'damaged', why: e.message, cause: e }
    throw e
  }
}

// ── writing ────────────────────────────────────────────────────────────

/**
 * A change that does not fit the rows that stand: it replaces or deletes a row the table does not hold (`row-unknown`)
 * or adds one the table holds already (`row-known`). A defect of this library, not a state of the store; refused
 * before the store is called.
 */
export class RowTableError extends Error {
  readonly code: 'row-unknown' | 'row-known'
  constructor (code: 'row-unknown' | 'row-known', address: string) {
    super(`logical: ${code === 'row-unknown' ? 'a change of a row that does not stand' : 'a new row where one stands'}: ${short(address)}`)
    this.name = 'RowTableError'
    this.code = code
  }
}

const short = (address: string): string => (address.length > 120 ? `${address.slice(0, 120)}…` : address)

/** What a writer holds from its last load or commit. */
export interface LogicalBase { readonly version: string, readonly head: LogicalHead, readonly table: RowTable }

export interface LogicalWriteInput {
  readonly base: LogicalBase
  /** the row key; `base` was read or written under it */
  readonly keys: RowKeys
  /** the diff of the attempt (rows-diff.ts), in `pathText` order */
  readonly changes: readonly Change[]
  /** codec and commitSeq of the next state */
  readonly codec: number
  readonly commitSeq: Dec
  /** a fresh id, not in the base's list; every row put carries it */
  readonly attempt: string
  /** ids of the base's list whose rows go (rows-attempts.ts) */
  readonly settled: readonly string[]
}

export type LogicalWritePrepared =
  | {
    readonly ok: true
    readonly change: RecordChange
    readonly proof: RowsProof
    /** the base of the following write, once the commit answered `ok` with `version`; it takes the table over */
    readonly next: (version: string) => LogicalBase
    readonly bytes: number
    readonly rows: number
    readonly puts: number
    readonly dels: number
  }
  /** over RECORD_LIMITS */
  | { readonly ok: false, readonly reason: 'capacity', readonly bytes: number, readonly rows: number }
  /** the head would list more than ATTEMPTS_MAX attempts */
  | { readonly ok: false, readonly reason: 'attempts', readonly listed: number }
  /** a new row's derived key is one this very commit replaces or deletes for another path: damage (see `logicalWrite`) */
  | { readonly ok: false, readonly reason: 'taken', readonly key: string }
  /** a row whose path is over what an envelope carries (rows-envelope.ts PATH_BYTES) */
  | { readonly ok: false, readonly reason: 'path', readonly path: string }

/**
 * One write on `base`: the rows that stand put, the new rows added, the stale and deleted rows and the settled attempt
 * rows deleted, the attempt row added, the new head. Everything that can refuse the changes comes first, without a
 * wait; then capacity (the request as measured by the port, a key's length standing for a new row's key); then the
 * row key is judged and the keys of the new rows are derived; then the port's own check of the whole request. Nothing
 * is read from or written to the store. A malformed input is a TypeError.
 *
 * A new row is an `add`, never a `put`: a row the table does not know may stand at its derived key (a load does not
 * derive, so it takes a row under another row's key), and a `put` would destroy it and answer `ok`. The store answers
 * `exists` and writes nothing; under the token the table was read at, that is no race but damage, and the engine takes
 * it as such: it locks and retries nothing (rows-attempts.ts `bind`). Where the row in the way is one this commit
 * itself replaces or deletes, no request can be formed: `taken`, the same damage, found before the store is called.
 */
export async function logicalWrite (input: LogicalWriteInput): Promise<LogicalWritePrepared> {
  const { base, keys, changes, codec, commitSeq, attempt } = input
  const { version, table } = base
  const settled = [...input.settled]
  const listed = [...base.head.attempts]
  if (!isAttemptId(attempt)) throw new TypeError('logical: an attempt id is a key part')
  if (!attemptFree(base, attempt)) throw new TypeError(`logical: the attempt ${attempt} is listed already`)
  const settledSet = new Set(settled)
  if (settledSet.size !== settled.length) throw new TypeError('logical: a settled id stands twice')
  for (const id of settled) if (!listed.includes(id)) throw new TypeError(`logical: the settled id ${String(id)} is not in the base's list`)
  const attempts = [...listed.filter((id) => !settledSet.has(id)), attempt]
  if (attempts.length > ATTEMPTS_MAX) return { ok: false, reason: 'attempts', listed: attempts.length }
  const { text, head } = logicalHeadOf(codec, commitSeq, attempts, base.head.keyCheck)
  // the rows put, each with the key it stands under, or null for a new one
  const rows: Array<{ readonly tag: string, readonly address: string, readonly key: string | null, readonly value: string }> = []
  const gone: string[] = []
  const del: string[] = []
  for (const c of changes) {
    if (c.op === 'put') {
      for (const r of c.rows) {
        const envelope = envelopeOf(r, attempt)
        if (envelope === null) return { ok: false, reason: 'path', path: short(addressText(r)) }
        const { address, value } = envelope
        const place = table.get(address)
        if (c.replaces !== (place !== undefined)) throw new RowTableError(c.replaces ? 'row-unknown' : 'row-known', address)
        rows.push({ tag: r.path.tag, address, key: place?.key ?? null, value })
      }
    }
    for (const a of c.stale) {
      const address = addressText(a)
      const place = table.get(address)
      if (place === undefined) throw new RowTableError('row-unknown', address)
      gone.push(address)
      del.push(place.key)
    }
  }
  const puts = rows.length, dels = del.length
  for (const id of settled) del.push(attemptKey(id))
  // from here on nothing of the input is read again
  /** The request with the keys of the new rows as `keyOf` gives them, in the order of `rows`. */
  const requestOf = (keyOf: (i: number) => string): RecordChange => {
    const put: RecordRow[] = [], add: RecordRow[] = []
    for (const [i, r] of rows.entries()) {
      if (r.key !== null) put.push({ key: r.key, value: r.value })
      else add.push({ key: keyOf(i), value: r.value })
    }
    return { kind: 'write', head: text, put, add: [...add, { key: attemptKey(attempt), value: '' }], del }
  }
  // capacity first: it needs only the length of a key, and a request over it derives none
  const size = recordCommitMeasure(version, requestOf((i) => keyPlaceholder(i)))
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return { ok: false, reason: 'capacity', bytes: size.bytes, rows: size.rows }
  // `keys` is the row key of the base: judged where the write is formed, by the one judgement of a head
  const judged = judgeHead(text, await keys.check())
  if (judged.kind === 'row-key') throw judged.refusal
  const named = new Set([...del, ...rows.flatMap((r) => r.key ?? [])])
  const at: string[] = []
  for (const r of rows) {
    if (r.key === null) {
      const key = await keys.derive(r.tag, r.address)
      if (named.has(key)) return { ok: false, reason: 'taken', key }
      at.push(key)
    } else at.push(r.key)
  }
  const set = rows.map((r, i): readonly [string, RowPlace] => [r.address, { key: at[i], id: attempt }])
  const change = requestOf((i) => at[i])
  recordCommitRequest(version, change)
  return {
    ok: true,
    change,
    proof: Object.freeze({ attempt, commitSeq, base: version }),
    next: (v) => { table.apply({ set, gone }); return { version: v, head, table } },
    bytes: size.bytes,
    rows: size.rows,
    puts,
    dels,
  }
}

const pathRefusal = (address: string): InfraError => new InfraError('store-capacity', `logical: the path of a row is over what its envelope carries (${PATH_BYTES} bytes): ${short(address)}`)

/**
 * The `create` of a fresh stock holding `state` in one commit, its first attempt added; null where it is over what
 * one commit carries (`writeLogicalStock` pages it). `state` is one the cut accepts.
 */
export async function logicalCreate (state: HolderState, attempt: string, keys: RowKeys): Promise<{ change: RecordChange, next: (version: string) => LogicalBase } | null> {
  const rows = cut(state)
  const { text, head } = logicalHeadOf(state.codec, state.commitSeq, [attempt], await keys.check())
  const table = new RowTable()
  const put: RecordRow[] = []
  for (const r of rows) {
    const envelope = envelopeOf(r, attempt)
    if (envelope === null) throw pathRefusal(addressText(r))
    const { address, value } = envelope
    const key = await keys.derive(r.path.tag, address)
    table.add(address, { key, id: attempt })
    put.push({ key, value })
  }
  const change: RecordChange = { kind: 'create', head: text, lock: ROWS_LOCK, put, add: [{ key: attemptKey(attempt), value: '' }] }
  const size = recordCommitMeasure(null, change)
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return null
  recordCommitRequest(null, change)
  return { change, next: (version) => ({ version, head, table }) }
}

/**
 * Write `state` (one the cut accepts) as a stock of the format into an EMPTY record store, in as many commits as
 * the port's limits need: a `create` under the head LOGICAL_FILLING, `write`s of further pages under it, the
 * format's head (no attempt listed) with the last page. The rows of a page carry the id `<mark>.<page>`, the mark
 * drawn from `entropy` for this run. Not a move: no `moving` state, no legacy lock; a store that is not empty is
 * refused before anything is written, and a conflict on any page ends with an error (a stock left `filling` is never
 * opened by this format). The rows go out in key order: a stock is cheaper for a store that keeps its rows in pages
 * when it is written so (in the cut's order every commit touches pages over the whole key range). Returns the token and the number of commits.
 */
export async function writeLogicalStock (records: RecordStore, state: HolderState, keys: RowKeys, entropy: Entropy): Promise<{ version: string, commits: number }> {
  // the one rule on the codec, as a reader applies it: rows of another codec are never written
  const refusal = codecRefusal(state.codec)
  if (refusal !== null) throw refusal
  const rows: Array<{ readonly key: string, readonly row: Row }> = []
  for (const row of cut(state)) rows.push({ key: await keys.derive(row.path.tag, addressText(row)), row })
  rows.sort((a, b) => (a.key < b.key ? -1 : 1)) // by code unit, as the port orders keys
  const { text: head } = logicalHeadOf(state.codec, state.commitSeq, [], await keys.check())
  const mark = writerMark(entropy)
  // pages within the port's limits, the larger of the two heads and the lock counted in every page
  const overhead = recordTextBytes(ROWS_LOCK) + Math.max(recordTextBytes(head), recordTextBytes(LOGICAL_FILLING)) + 2
  const pages: RecordRow[][] = [[]]
  let bytes = overhead
  for (const { key, row: r } of rows) {
    /** the row as page `n` writes it, and its size */
    const onPage = (n: number): { row: RecordRow, size: number } => {
      const envelope = envelopeOf(r, attemptId(mark, n))
      if (envelope === null) throw pathRefusal(addressText(r))
      return { row: { key, value: envelope.value }, size: recordTextBytes(key) + recordTextBytes(envelope.value) }
    }
    let at = onPage(pages.length - 1)
    const page = pages[pages.length - 1]
    if (page.length > 0 && (page.length + 3 > RECORD_LIMITS.commitRows || bytes + at.size > RECORD_LIMITS.commitBytes)) {
      pages.push([])
      bytes = overhead
      at = onPage(pages.length - 1)
    }
    pages[pages.length - 1].push(at.row)
    bytes += at.size
  }
  const top = await records.readHead()
  if (top.kind !== 'empty') throw new Error(`logical: a stock is written into an empty record store only, not a ${top.kind} one`)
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
