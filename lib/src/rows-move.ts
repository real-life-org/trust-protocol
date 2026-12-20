// rows-move — the explicit move of a one-value stock into the rows TEST format (rows-format.ts). Private:
// reachable only through `moveToRows` of `./testing` (rows-testing.ts), on a stock `rowsStock()` made. The
// engine's `open` keeps refusing `legacy` and `moving`: the move is a separate call, made before an engine is
// opened, never automatic.
//
// One call of `moveRows`:
//
//   1. `readHead`. Only `legacy` starts a move. `records` of this format, loadable: nothing to do (`already`).
//      `empty`, another format, damaged: `refused`, nothing written. `moving` found at the start: an earlier
//      move was interrupted; it is cleared (step 6) only when the caller states that no other mover is alive
//      (`predecessorEnded`), else `refused` and nothing touched.
//   2. The old value is decoded through the codec chain (`decodeState`, migration included) and encoded
//      canonically; the text is cut into chunks (`chunksOf`), the final head is built (`headOf`, listing one
//      attempt of this call), and the progress text: canonical JSON of the format, the target revision, the
//      move id, the number of chunks, the digest and how many chunks are staged. The raw source version is
//      not kept: the token of a moving stock covers the old value and the progress together and cannot be
//      taken apart after a restart, so a restart discards and begins again.
//   3. `stage` the chunks under revision 1 in pages: as many chunks as fit one commit together with the progress
//      text, measured on the real request (`recordCommitMeasure`). The first `stage` on `legacy.version`, each
//      further one on the token the previous returned.
//   4. Under exactly the last stage's token, every row of the stock is read back (`scan` with that version, in
//      pages) and held to the chunks: keys, order, content, and the digest of the joined text against the
//      head's. A difference: what is staged is discarded and the call ends with `fault`, the old value in force.
//   5. `activate` on that token: the final head, the lock `ROWS_LOCK`, the attempt row; the chunks are not
//      written again. Postcondition with the reader's own functions: `readHead` says `records` and `loadRows`
//      loads the text that was staged.
//   6. After every `conflict`, and after every `unknown` of `stage`, `discard` or `activate`, the call reads the
//      head again and decides by its kind, never combining a fresh token with something checked before:
//        legacy   nothing of this call is staged: begin again at step 2 with the old value now in force
//        moving   this call's own move (its id in the progress), or any move where `predecessorEnded` was
//                 stated: one `discard` page (a versioned scan, the keys of that page, the progress kept
//                 non-empty, or `null` with the last page), then decide again; another mover's move without
//                 the statement: `refused`, nothing touched (a second mover never clears a living move)
//        records  somebody activated: this call (its attempt listed and its row present under one token:
//                 `moved`) or another mover (`already`); nothing is ever discarded then
//        empty    `fault`; damaged: `fault` (or `refused` while this call has written nothing)
//      `failed` of a commit or of a read: `fault`, nothing more is tried; before activation the old value is in
//      force. A `moving` stock left behind is cleared by a later call with `predecessorEnded`.
//
// Bounds: MOVE_RESTARTS fresh starts at step 2 after the first; then `busy`, found on `legacy`, so nothing of
// this call is staged and the old value is in force. MOVE_STEPS head readings in all; then `busy` too, which may
// leave staged rows (a writer that moves the token before every discard): a later call clears them.
//
// The move id is the writer mark of this call (`writerMark`, entropy purpose `store.writer`: a mover is an
// opening of the stock), its one attempt `<mark>.0`. That id is unused on the stock where it is activated: the
// read-back under the activation's token found nothing but the chunks.
//
// Everything a stock can cause ends in a result value (build rule 11); a programming fault (options of the wrong
// shape, an entropy port that throws) throws, before anything is read.
import { decodeState, encodeKeeping, StateCodecError } from './codec.js'
import { jcs } from './core.js'
import type { Entropy } from './entropy.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordCommitRequest } from './record-store.js'
import type { RecordChange, RecordHead, RecordRow, RecordStore } from './record-store.js'
import { ROWS_FORMAT, ROWS_LOCK, chunkKey, chunksOf, digestOf, headOf, joinChunks, loadRows, parseHead } from './rows-format.js'
import { attemptId, attemptKey, writerMark } from './rows-write.js'

/** Fresh starts at step 2 after the first, before the call gives up (`busy`). */
export const MOVE_RESTARTS = 8
/** Head readings in one call, in all (starts, discard pages, decisions after a conflict). */
export const MOVE_STEPS = 256

export interface MoveOptions {
  /** draws the move id (purpose `store.writer`) */
  readonly entropy: Entropy
  readonly subtle?: SubtleCrypto
  /** the bytes one `stage` may carry, at most RECORD_LIMITS.commitBytes (the default); smaller for tests */
  readonly pageBytes?: number
  /** rows per scan page (read-back and clearing), 1 to 500 (the default); smaller for tests */
  readonly pageSize?: number
  /** the caller states that no other mover is alive on the stock: a move found in progress is cleared */
  readonly predecessorEnded?: boolean
}

export type MoveResult =
  /** the stock is `records` of the test format by this call's activation */
  | { readonly kind: 'moved', readonly version: string, readonly chunks: number, readonly stages: number, readonly restarts: number }
  /** the stock is `records` of the test format, activated by somebody else (or before this call) */
  | { readonly kind: 'already', readonly version: string }
  /** a stock this call does not move; it changed nothing of it (a commit that conflicted writes nothing) */
  | { readonly kind: 'refused', readonly reason: 'empty' | 'format' | 'damaged' | 'undecodable' | 'moving' | 'capacity', readonly why: string }
  /** the bound was met; `staged`: rows of a move may be left (a later call with `predecessorEnded` clears them) */
  | { readonly kind: 'busy', readonly restarts: number, readonly staged: boolean }
  /** the call stopped after writing; before activation the old value is in force */
  | { readonly kind: 'fault', readonly reason: 'failed' | 'damaged' | 'readback' | 'gone' | 'format' | 'postcondition' | 'exists' | 'capacity', readonly why: string, readonly cause?: unknown }

/** The move id named in a progress text of this format, or null for a progress this module did not write. */
export function moveOf (progress: string): string | null {
  try {
    const p = JSON.parse(progress) as unknown
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return null
    const { format, move } = p as { format?: unknown, move?: unknown }
    return format === ROWS_FORMAT && typeof move === 'string' && move !== '' ? move : null
  } catch { return null }
}

/** The progress of a staged move: format, target revision, move id, number of chunks, digest, chunks staged. */
export const stageProgress = (move: string, chunks: number, digest: string, staged: number): string =>
  jcs({ format: ROWS_FORMAT, rev: 1, move, chunks, digest, staged })

/** The progress of a move being cleared by `move`. */
const clearProgress = (move: string): string => jcs({ format: ROWS_FORMAT, move, clearing: true })

/**
 * The stage pages of `chunks`: greedy, each page as many chunks as fit one commit (bytes at most `budget`, rows
 * at most RECORD_LIMITS.commitRows) with its progress text, measured on the request itself. null when one chunk
 * with its progress does not fit (which cannot happen at CHUNK_BYTES under the default budget).
 */
export function stagePages (chunks: readonly string[], progressAt: (staged: number) => string, budget: number): RecordRow[][] | null {
  const pages: RecordRow[][] = []
  const fits = (rows: RecordRow[], staged: number): boolean => {
    const m = recordCommitMeasure('x', { kind: 'stage', progress: progressAt(staged), put: rows })
    return m.bytes <= budget && m.rows <= RECORD_LIMITS.commitRows
  }
  let i = 0
  while (i < chunks.length) {
    const page: RecordRow[] = [{ key: chunkKey(1, i), value: chunks[i] }]
    if (!fits(page, i + 1)) return null
    let j = i + 1
    while (j < chunks.length) {
      const more = [...page, { key: chunkKey(1, j), value: chunks[j] }]
      if (!fits(more, j + 1)) break
      page.push(more[more.length - 1])
      j++
    }
    pages.push(page)
    i = j
  }
  return pages
}

type Step = { readonly kind: 'again' } | { readonly kind: 'done', readonly result: MoveResult }
const AGAIN: Step = Object.freeze({ kind: 'again' })
const done = (result: MoveResult): Step => ({ kind: 'done', result })

/** A stock error that ends the call: thrown inside, mapped once at the top. */
class Stop extends Error {
  constructor (readonly result: MoveResult) { super('rows-move: stop') }
}

/**
 * Move the one-value stock behind `records` into the rows test format (see the header). Never throws for
 * anything the stock can cause.
 */
export async function moveRows (records: RecordStore, options: MoveOptions): Promise<MoveResult> {
  // read and check every option before the first wait (build rule 6)
  if (options === null || typeof options !== 'object') throw new TypeError('rows-move: the options are an object')
  const entropy = options.entropy
  const subtle = options.subtle
  const budget = options.pageBytes ?? RECORD_LIMITS.commitBytes
  const pageSize = options.pageSize ?? RECORD_LIMITS.scanLimit
  const predecessorEnded = options.predecessorEnded === true
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > RECORD_LIMITS.commitBytes) throw new TypeError(`rows-move: pageBytes is from 1 to ${RECORD_LIMITS.commitBytes}`)
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > RECORD_LIMITS.scanLimit) throw new TypeError(`rows-move: pageSize is from 1 to ${RECORD_LIMITS.scanLimit}`)
  const move = writerMark(entropy)
  const attempt = attemptId(move, 0)

  /** whether this call has started a commit: from then on a refusal is a fault */
  let wrote = false
  let starts = 0, stages = 0
  /** a read-back that did not match: cleared first, then reported */
  let readback: string | null = null

  const restarts = (): number => Math.max(0, starts - 1)

  /** one commit; `conflict` and `unknown` mean: decide again from the head */
  const commit = async (expected: string, change: RecordChange): Promise<{ ok: true, version: string } | { ok: false }> => {
    recordCommitRequest(expected, change) // a malformed or oversized request is this module's fault: thrown before the store
    wrote = true
    try {
      const res = await records.commit(expected, change)
      if (res.ok) return { ok: true, version: res.version }
      if (res.reason === 'conflict') return { ok: false }
      throw new Stop({ kind: 'fault', reason: 'exists', why: `a ${change.kind} met the row ${res.key}` })
    } catch (e) {
      if (e instanceof RecordStoreError && e.code === 'unknown') return { ok: false }
      throw e
    }
  }

  /** `records` found: done by this call, done by another, or not this format */
  const finished = async (top: Extract<RecordHead, { kind: 'records' }>): Promise<Step> => {
    const parsed = parseHead(top.head)
    if (!parsed.ok) {
      const why = `a records stock this format does not read (${parsed.kind}): ${parsed.why}`
      return done(wrote ? { kind: 'fault', reason: 'format', why } : { kind: 'refused', reason: 'format', why })
    }
    const got = await loadRows(records, null, subtle === undefined ? { pageSize } : { pageSize, subtle })
    if (got.kind === 'busy') return AGAIN
    if (got.kind !== 'loaded') {
      const why = got.kind === 'damaged' ? got.why : got.kind === 'refused' ? got.why : `a ${got.kind} stock`
      if (got.kind === 'damaged') return done(wrote ? { kind: 'fault', reason: 'damaged', why } : { kind: 'refused', reason: 'damaged', why })
      return AGAIN // the head changed under the load: decide again
    }
    if (got.head.attempts.includes(attempt)) {
      // this call's attempt is listed: its row must stand under the same token (rows-settle.ts, both directions)
      const key = attemptKey(attempt)
      const row = await records.get([key], got.version)
      if (!row.ok) return AGAIN
      if (row.rows.length !== 1) return done({ kind: 'fault', reason: 'damaged', why: `the attempt ${attempt} is listed without its row` })
      return done({ kind: 'moved', version: got.version, chunks: got.head.chunks, stages, restarts: restarts() })
    }
    return done({ kind: 'already', version: got.version })
  }

  /** `moving`: one page of the clearing, or a refusal */
  const clear = async (top: Extract<RecordHead, { kind: 'moving' }>): Promise<Step> => {
    if (moveOf(top.progress) !== move && !predecessorEnded) {
      return done({ kind: 'refused', reason: 'moving', why: 'a move is in progress that this call did not stage, and no statement says its mover has ended' })
    }
    const page = await records.scan({ from: '-', limit: pageSize }, top.version)
    if (!page.ok) return AGAIN
    const del = page.rows.map((r) => r.key)
    const last = !page.more
    // ok, conflict or unknown: either way the head decides what comes next
    await commit(top.version, last ? { kind: 'discard', progress: null, del } : { kind: 'discard', progress: clearProgress(move), del })
    return AGAIN
  }

  /** `legacy`: steps 2 to 5 */
  const start = async (top: Extract<RecordHead, { kind: 'legacy' }>): Promise<Step> => {
    let state
    try { state = decodeState(top.state) } catch (e) {
      if (e instanceof StateCodecError) return done({ kind: 'refused', reason: 'undecodable', why: `the old value does not decode (${e.code}): ${e.message}` })
      throw e
    }
    const encoded = encodeKeeping(state)
    const text = encoded.text
    const chunks = chunksOf(text)
    const digest = await digestOf(text, subtle)
    const head = await headOf(text, state.codec, state.commitSeq, [attempt], subtle)
    const pages = stagePages(chunks, (staged) => stageProgress(move, chunks.length, digest, staged), budget)
    if (pages === null) return done(wrote ? { kind: 'fault', reason: 'capacity', why: 'one chunk with its progress does not fit a commit' } : { kind: 'refused', reason: 'capacity', why: 'one chunk with its progress does not fit a commit' })

    // 3. stage
    let version = top.version, staged = 0
    for (const page of pages) {
      staged += page.length
      const res = await commit(version, { kind: 'stage', progress: stageProgress(move, chunks.length, digest, staged), put: page })
      if (!res.ok) return AGAIN
      version = res.version
      stages++
    }

    // 4. read back under exactly that token
    const back: RecordRow[] = []
    let after: string | undefined
    for (;;) {
      const page = await records.scan(after === undefined ? { from: '-', limit: pageSize } : { from: '-', after, limit: pageSize }, version)
      if (!page.ok) return AGAIN
      back.push(...page.rows)
      if (!page.more || page.rows.length === 0 || back.length > chunks.length) break
      after = page.rows[page.rows.length - 1].key
    }
    const why = await differs(back, chunks, digest, subtle)
    if (why !== null) { readback = why; return AGAIN } // the clearing follows from the head (moving, this call's)

    // 5. activate, the chunks not written again
    const act = await commit(version, { kind: 'activate', head, lock: ROWS_LOCK, add: [{ key: attemptKey(attempt), value: '' }] })
    if (!act.ok) return AGAIN
    // postcondition, with the reader's own functions
    const after5 = await records.readHead()
    if (after5.kind !== 'records') return done({ kind: 'fault', reason: 'postcondition', why: `the stock is ${after5.kind} after the activation` })
    const loaded = await loadRows(records, null, subtle === undefined ? { pageSize } : { pageSize, subtle })
    if (loaded.kind !== 'loaded') return done({ kind: 'fault', reason: 'postcondition', why: `the stock does not load after the activation (${loaded.kind})` })
    if (loaded.version === act.version && loaded.text !== text) return done({ kind: 'fault', reason: 'postcondition', why: 'the stock loads another text than was staged' })
    return done({ kind: 'moved', version: act.version, chunks: chunks.length, stages, restarts: restarts() })
  }

  try {
    for (let step = 0; step < MOVE_STEPS; step++) {
      const top = await records.readHead()
      let next: Step
      if (top.kind === 'empty') {
        next = done(wrote ? { kind: 'fault', reason: 'gone', why: 'the stock became empty during the move' } : { kind: 'refused', reason: 'empty', why: 'an empty stock has nothing to move' })
      } else if (top.kind === 'records') {
        next = await finished(top)
      } else if (top.kind === 'moving') {
        next = await clear(top)
      } else {
        // legacy: nothing of this call is staged
        if (readback !== null) return { kind: 'fault', reason: 'readback', why: `the rows read back differ from the chunks staged: ${readback}` }
        if (starts > MOVE_RESTARTS) return { kind: 'busy', restarts: restarts(), staged: false }
        starts++
        next = await start(top)
      }
      if (next.kind === 'done') return next.result
    }
    const last = await records.readHead()
    return { kind: 'busy', restarts: restarts(), staged: last.kind === 'moving' }
  } catch (e) {
    if (e instanceof Stop) return e.result
    if (e instanceof RecordStoreError) {
      if (e.code === 'damaged') return wrote ? { kind: 'fault', reason: 'damaged', why: e.message, cause: e } : { kind: 'refused', reason: 'damaged', why: e.message }
      return { kind: 'fault', reason: 'failed', why: e.message, cause: e }
    }
    throw e
  }
}

/** What the rows read back say against the chunks to be staged; null when they hold. */
async function differs (back: readonly RecordRow[], chunks: readonly string[], digest: string, subtle?: SubtleCrypto): Promise<string | null> {
  const n = Math.min(back.length, chunks.length)
  for (let i = 0; i < n; i++) {
    const want = chunkKey(1, i)
    if (back[i].key !== want) return `the row ${back[i].key} stands where ${want} belongs`
    if (back[i].value !== chunks[i]) return `the chunk ${want} differs from the one staged`
  }
  if (back.length < chunks.length) return `the chunk ${chunkKey(1, back.length)} is missing`
  if (back.length > chunks.length) return `a row ${back[chunks.length].key} beyond the ${chunks.length} chunks`
  if (await digestOf(joinChunks(back.map((r) => r.value)), subtle) !== digest) return 'the digest of the joined text differs from the head'
  return null
}
