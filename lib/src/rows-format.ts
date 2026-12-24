// rows-format — the TEST format of a holder state in a `RecordStore`
// (record-store.ts). Private: not exported from any entry point, and nothing
// in the library uses it yet. It is a throwaway format for test stocks only,
// because the canonical text of the whole state is cut into chunks and what a
// value and a commit carry is bounded (RECORD_LIMITS); a real state is split by
// collection in a later format, under another `format` mark.
//
// Rows of revision <rev>:
//
//   s/<rev>/c/<6 digits>   chunk i of the canonical text of the state (from
//                          000000, at most 999,999 chunks)
//   head                   canonical JSON (jcs) of
//                          { format: 'test-chunks-1', mode: 'single',
//                            rev: { s: <rev> }, codec, commitSeq, chunks,
//                            digest, attempts }
//
// The cut rule (`chunksOf`): greedy by whole code points. Each chunk takes as
// many code points as fit in CHUNK_BYTES of UTF-8; a chunk ends only where
// the next code point would not fit. So every chunk but the last is full in
// that sense, the last is non-empty, and for a given text there is exactly
// one valid chunking. Loading holds the rows read to exactly that chunking
// (`chunksOf(joinChunks(rows))` equal to the rows, one by one), the same
// function the writer uses: the same text re-cut at other boundaries, or
// under shifted keys, does not pass.
//
// Loading (`loadRows`) reads the head, then the chunks of its revision page
// by page under the head's token, checks keys, cut, count and digest, then
// the head's `codec` and `commitSeq` against the stored content, all before
// anything is decoded. It decodes nothing and caches nothing: the caller
// hands `raw` to `decodeState` and keeps token and chunks only after that.
// A stock that is `legacy` or `moving` is refused and never touched.
import { jcs } from './core.js'
import { sha } from './crypto.js'
import type { Dec } from './state.js'
import { RECORD_LIMITS, RecordStoreError, recordTextBytes } from './record-store.js'
import type { RecordRow, RecordStore } from './record-store.js'

/** The bytes of UTF-8 a chunk carries at most (a value carries 256 KiB). */
export const CHUNK_BYTES = 192 * 1024
/** The format mark of the test format. */
export const ROWS_FORMAT = 'test-chunks-1'
/** The one mode of the test format: the whole state as one text. */
export const ROWS_MODE = 'single'
/** How often a load starts again after a conflict before it gives up (`busy`). */
export const LOAD_RESTARTS = 8
/** The lock text handed to `create` and `activate`: a codec no library reads, refused as `codec-newer`. */
export const ROWS_LOCK = '{"codec":9007199254740991}'

const MAX_CHUNKS = 1_000_000

/** Chunk keys sort by index: six digits, from 000000. */
export function chunkKey (revision: number, index: number): string {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new RangeError('rows: a revision is a positive safe integer')
  if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_CHUNKS) throw new RangeError('rows: a chunk index is from 0 to 999999')
  return `s/${revision}/c/${String(index).padStart(6, '0')}`
}

/** The key range of a revision's chunks: from 's/<rev>/c/' up to, not including, 's/<rev>/c0'. */
const rangeOf = (revision: number): { from: string, to: string } => ({ from: `s/${revision}/c/`, to: `s/${revision}/c0` })

/**
 * The canonical chunking of `text` (see the cut rule above): [] for '', else
 * non-empty chunks of at most CHUNK_BYTES, never cut inside a code point.
 * Text that is not well-formed (a lone surrogate) is a TypeError: the
 * canonical text never holds one, and there is no cut rule for it.
 */
export function chunksOf (text: string): string[] {
  return cutByBytes(text, CHUNK_BYTES)
}

/**
 * The cut rule for any limit: greedy by whole code points, each piece as many
 * code points as fit in `limit` bytes of UTF-8 ([] for ''). The one place the
 * rule is written: the chunks of the test format (`chunksOf`) and the
 * fragments of an oversized row (rows-cut.ts `fragmentsOf`) both call it.
 * Text that is not well-formed is a TypeError.
 */
export function cutByBytes (text: string, limit: number): string[] {
  if (typeof text !== 'string' || !(text as unknown as { isWellFormed(): boolean }).isWellFormed()) throw new TypeError('rows: chunks are cut from well-formed text')
  if (!Number.isSafeInteger(limit) || limit < 4) throw new RangeError('rows: a cut limit holds at least one code point (4 bytes)')
  // A UTF-16 unit is at most 3 bytes of UTF-8 (a pair of surrogates is 4 for its two units), so a text of
  // at most limit / 3 units is at most `limit` bytes: the loop below would cut it nowhere.
  if (text.length * 3 <= limit) return text.length === 0 ? [] : [text]
  const out: string[] = []
  let start = 0, bytes = 0
  for (let i = 0; i < text.length;) {
    const c = text.charCodeAt(i)
    const units = c >= 0xd800 && c <= 0xdbff ? 2 : 1
    const size = c < 0x80 ? 1 : c < 0x800 ? 2 : units === 2 ? 4 : 3
    if (bytes + size > limit) { out.push(text.slice(start, i)); start = i; bytes = 0 }
    bytes += size
    i += units
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

export const joinChunks = (chunks: readonly string[]): string => chunks.join('')

/** The head of the test format, as parsed. */
export interface RowsHead {
  readonly format: typeof ROWS_FORMAT
  readonly mode: typeof ROWS_MODE
  readonly rev: { readonly s: number }
  readonly codec: number
  readonly commitSeq: Dec
  readonly chunks: number
  readonly digest: string
  readonly attempts: readonly string[]
}

export type HeadParse =
  | { ok: true, head: RowsHead }
  /** `unknown`: a head of another format or mode, not judged further (build rule 9); `malformed`: not a head */
  | { ok: false, kind: 'unknown' | 'malformed', why: string }

const MEMBERS = ['attempts', 'chunks', 'codec', 'commitSeq', 'digest', 'format', 'mode', 'rev']
/** The most characters of an attempt id: what a key (RECORD_LIMITS.keyLength) has after 'a/'. */
export const ATTEMPT_ID_MAX = 238
const ATTEMPT = new RegExp(`^[A-Za-z0-9_.-]{1,${ATTEMPT_ID_MAX}}$`)
/** Whether `x` is an attempt id the head may list: the part after 'a/' of a key. */
export const isAttemptId = (x: unknown): x is string => typeof x === 'string' && ATTEMPT.test(x)
const DEC = /^(0|[1-9][0-9]{0,17})$/
const HEX64 = /^[0-9a-f]{64}$/
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const count = (x: unknown): boolean => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0

/**
 * Parse a head text strictly; never throws. The format and mode are read
 * first: a head whose `format` or `mode` is a text this library does not
 * know is `unknown` (its other members belong to that format); everything
 * else that is not exactly the head above, in canonical form, is `malformed`.
 */
export function parseHead (headText: unknown): HeadParse {
  const bad = (why: string): HeadParse => ({ ok: false, kind: 'malformed', why })
  try {
    if (typeof headText !== 'string') return bad('the head is no text')
    if (headText.length > RECORD_LIMITS.valueBytes || !(headText as unknown as { isWellFormed(): boolean }).isWellFormed() ||
      recordTextBytes(headText) > RECORD_LIMITS.valueBytes) return bad('the head is no well-formed text within the size of a value')
    let h: unknown
    try { h = JSON.parse(headText) } catch { return bad('the head is no JSON') }
    if (!isObj(h)) return bad('the head is no object')
    if (typeof h.format !== 'string') return bad('format is no text')
    if (typeof h.mode !== 'string') return bad('mode is no text')
    if (h.format !== ROWS_FORMAT) return { ok: false, kind: 'unknown', why: `unknown format ${JSON.stringify(h.format.slice(0, 64))}` }
    if (h.mode !== ROWS_MODE) return { ok: false, kind: 'unknown', why: `unknown mode ${JSON.stringify(h.mode.slice(0, 64))}` }
    const keys = Object.keys(h).sort()
    if (keys.length !== MEMBERS.length || keys.some((k, i) => k !== MEMBERS[i])) return bad(`the members are not exactly ${MEMBERS.join(', ')}`)
    const rev = h.rev
    if (!isObj(rev) || Object.keys(rev).length !== 1 || !Object.hasOwn(rev, 's') || !count(rev.s) || (rev.s as number) < 1) return bad('rev is not { s: <positive safe integer> }')
    if (!count(h.codec)) return bad('codec is no non-negative safe integer')
    if (typeof h.commitSeq !== 'string' || !DEC.test(h.commitSeq)) return bad('commitSeq is no canonical decimal text')
    if (!count(h.chunks) || (h.chunks as number) >= MAX_CHUNKS) return bad('chunks is no whole number from 0 to 999999')
    if (typeof h.digest !== 'string' || !HEX64.test(h.digest)) return bad('digest is not 64 lowercase hex digits')
    const at = h.attempts
    if (!Array.isArray(at) || at.some((a) => !isAttemptId(a))) return bad('attempts is no list of key parts')
    if (new Set(at).size !== at.length) return bad('an attempt stands twice')
    if (jcs(h) !== headText) return bad('the head is not in canonical form')
    return {
      ok: true,
      head: Object.freeze({
        format: ROWS_FORMAT, mode: ROWS_MODE, rev: Object.freeze({ s: rev.s as number }), codec: h.codec as number, commitSeq: h.commitSeq,
        chunks: h.chunks as number, digest: h.digest, attempts: Object.freeze([...at as string[]]),
      }),
    }
  } catch {
    return bad('the head could not be read')
  }
}

const te = new TextEncoder()
/** SHA-256 over the UTF-8 of `text`, lowercase hex (WebCrypto). */
export async function digestOf (text: string, subtle?: SubtleCrypto): Promise<string> {
  const d = await sha(te.encode(text), subtle)
  let out = ''
  for (const b of d) out += b.toString(16).padStart(2, '0')
  return out
}

/**
 * The head text for `text` at revision 1. Checked with `parseHead`, the
 * reader's own parser: a head it would refuse is a TypeError here.
 */
export async function headOf (text: string, codec: number, commitSeq: Dec, attempts: readonly string[], subtle?: SubtleCrypto): Promise<string> {
  const chunks = chunksOf(text).length
  const headText = jcs({ format: ROWS_FORMAT, mode: ROWS_MODE, rev: { s: 1 }, codec, commitSeq, chunks, digest: await digestOf(text, subtle), attempts: [...attempts] })
  const parsed = parseHead(headText)
  if (!parsed.ok) throw new TypeError(`rows: the head built would be refused: ${parsed.why}`)
  return headText
}

export type RowsLoad =
  | { kind: 'empty' }
  /** the token is the caller's: nothing but the head was read */
  | { kind: 'hit', version: string }
  | { kind: 'loaded', version: string, head: RowsHead, text: string, chunks: readonly string[], raw: unknown }
  /** a stock this format does not read: `legacy`, `moving`, a head of an unknown format or mode, a malformed head */
  | { kind: 'refused', reason: 'legacy' | 'moving' | 'unknown' | 'malformed', why: string }
  /** the stock contradicts itself; `cause` is the store's own `RecordStoreError('damaged')` where it said so */
  | { kind: 'damaged', why: string, cause?: unknown }
  /** the token moved during every one of LOAD_RESTARTS + 1 attempts */
  | { kind: 'busy', attempts: number }

/** What the chunks read under one token say against the head; null when they hold. */
async function judge (head: RowsHead, rows: readonly RecordRow[], subtle?: SubtleCrypto): Promise<string | null> {
  const n = Math.min(rows.length, head.chunks)
  for (let i = 0; i < n; i++) {
    const want = chunkKey(head.rev.s, i)
    if (rows[i].key !== want) return `the row ${rows[i].key} stands where ${want} belongs`
  }
  if (rows.length < head.chunks) return `the chunk ${chunkKey(head.rev.s, rows.length)} is missing (the head counts ${head.chunks})`
  if (rows.length > head.chunks) return `a row ${rows[head.chunks].key} beyond the ${head.chunks} chunks the head counts`
  for (const r of rows) {
    if (r.value === '') return `the chunk ${r.key} is empty`
    if (!(r.value as unknown as { isWellFormed(): boolean }).isWellFormed() || recordTextBytes(r.value) > CHUNK_BYTES) return `the chunk ${r.key} is no well-formed text within ${CHUNK_BYTES} bytes`
  }
  const text = joinChunks(rows.map((r) => r.value))
  const canonical = chunksOf(text)
  if (canonical.length !== rows.length || canonical.some((c, i) => c !== rows[i].value)) return 'the chunks are not cut by the cut rule (re-cut or shifted text)'
  if (await digestOf(text, subtle) !== head.digest) return 'the digest of the text differs from the head'
  return null
}

/**
 * Load a stock of the test format. `known`: the token the caller holds the
 * state of, or null. `failed` and `unknown` of a read are thrown as they
 * are; the store's `damaged` is a result. `pageSize` (1 to 500) is for
 * tests that page small stocks.
 */
export async function loadRows (records: RecordStore, known: string | null, options?: { pageSize?: number, subtle?: SubtleCrypto }): Promise<RowsLoad> {
  const limit = options?.pageSize ?? RECORD_LIMITS.scanLimit
  if (!Number.isInteger(limit) || limit < 1 || limit > RECORD_LIMITS.scanLimit) throw new TypeError('rows: a page size is from 1 to 500')
  const subtle = options?.subtle
  try {
    attempt: for (let a = 0; a <= LOAD_RESTARTS; a++) {
      const top = await records.readHead()
      if (top.kind === 'empty') return { kind: 'empty' }
      if (top.kind === 'legacy' || top.kind === 'moving') return { kind: 'refused', reason: top.kind, why: `a ${top.kind} stock is never read or touched by the test format` }
      const parsed = parseHead(top.head)
      if (!parsed.ok) return { kind: 'refused', reason: parsed.kind, why: parsed.why }
      const head = parsed.head
      const version = top.version
      if (known !== null && known === version) return { kind: 'hit', version }
      const { from, to } = rangeOf(head.rev.s)
      const rows: RecordRow[] = []
      let after: string | undefined
      for (;;) {
        const page = await records.scan(after === undefined ? { from, to, limit } : { from, to, after, limit }, version)
        if (!page.ok) continue attempt
        rows.push(...page.rows)
        // one row past the count is enough to judge; a page without rows ends the range whatever `more` says
        if (!page.more || page.rows.length === 0 || rows.length > head.chunks) break
        after = page.rows[page.rows.length - 1].key
      }
      const why = await judge(head, rows, subtle)
      if (why !== null) return { kind: 'damaged', why }
      const chunks = Object.freeze(rows.map((r) => r.value))
      const text = joinChunks(chunks)
      let raw: unknown
      try { raw = JSON.parse(text) } catch { return { kind: 'damaged', why: 'the joined text is no JSON' } }
      if (!isObj(raw)) return { kind: 'damaged', why: 'the stored state is no object' }
      // the text itself, not only what it parses to: JSON.parse keeps the last of two members of one name and
      // ignores white space, so a text that is not the canonical form of its content can hide a second reading
      let canonical: string
      try { canonical = jcs(raw) } catch { return { kind: 'damaged', why: 'the stored text has no canonical form' } }
      if (canonical !== text) return { kind: 'damaged', why: 'the stored text is not the canonical form of its content' }
      if (raw.codec !== head.codec) return { kind: 'damaged', why: `the stored codec ${JSON.stringify(raw.codec)} differs from the head's ${head.codec}` }
      if (raw.commitSeq !== head.commitSeq) return { kind: 'damaged', why: `the stored commitSeq ${JSON.stringify(raw.commitSeq)} differs from the head's ${head.commitSeq}` }
      return { kind: 'loaded', version, head, text, chunks, raw }
    }
    return { kind: 'busy', attempts: LOAD_RESTARTS + 1 }
  } catch (e) {
    if (e instanceof RecordStoreError && e.code === 'damaged') return { kind: 'damaged', why: e.message, cause: e }
    throw e
  }
}
