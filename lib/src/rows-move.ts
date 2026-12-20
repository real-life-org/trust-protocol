// rows-move — the explicit move of a one-value stock into the rows TEST format (rows-format.ts). Private:
// reachable only through `moveToRows` of `./testing` (rows-testing.ts), on a stock `rowsStock()` made. The
// engine's `open` keeps refusing `legacy` and `moving`: the move is a separate call, made before an engine is
// opened, never automatic.
//
// One call of `moveRows`:
//
//   1. `readHead`. Only `legacy` starts a move. `records` of this format: nothing to do (`already`). `empty`,
//      another format, damaged: `refused`, nothing written. `moving` found at the start is never this call's: it
//      is cleared (step 6) only when the caller states that its mover has ended (`predecessorEnded`) and its old
//      value decodes (checked before anything is cleared: a value that does not decode leaves nothing to move),
//      else `refused` and nothing touched.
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
//      written again. Its `ok` is the success point: the result is `moved`, whatever happens to the stock after
//      it. A confirmation then loads the stock once with the reader's own `loadRows`; it compares only what cannot
//      legitimately change, the text under the activation's own token (`check: 'text'`). A stock that has moved
//      on (a later token, a load that kept meeting writers, a read that failed now) is `check: 'moved-on'`, never
//      a fault; a different text under that same token is a `fault` (`postcondition`), and so is a stock the
//      store calls damaged.
//   6. After every `conflict`, and after every `unknown` of `stage`, `discard` or `activate`, the call reads the
//      head again and decides by its kind, never combining a fresh token with something checked before:
//        legacy   nothing of any move is staged: begin again at step 2 with the old value now in force
//        moving   cleared page by page (a versioned scan, a `discard` of that page's keys with the progress kept
//                 non-empty, `null` with the last page), then decide again; but only where it is this call's
//                 own (below), or it is the predecessor's move found before this call saw `legacy` and
//                 `predecessorEnded` was stated. Any other move: `refused`, nothing touched (a move begun once
//                 this call has seen `legacy` belongs to a mover that may be alive, statement or not). A move
//                 this call cannot tell (below): `fault` (`unknown`), nothing touched.
//        records  `moved` only where this call sent an `activate` whose outcome it does not know, and the head
//                 lists this call's attempt with its row present, under one token (the text is not compared: a
//                 writer may have written on since). Otherwise `already`. Nothing is ever discarded then.
//        empty    `refused`; damaged: `refused`
//      `failed` of a commit or of a read: `fault`, nothing more is tried; before activation the old value is in
//      force. A `moving` stock left behind is cleared by a later call with `predecessorEnded`.
//
// Whose move it is. Ownership never rests on an id read from the stock: two callers can draw the same marks, so a
// move id, a writer mark or an attempt id in the progress or the head proves nothing (build rule 10). A call
// knows a move is its own from its own memory alone:
//
//   none     it has seen `legacy` since its last commit that could have left rows, or a `discard` with `null`
//            of its own ended `ok`: nothing of this call stands, so a `moving` stock is another mover's
//   own      a `stage` of this call landed (`ok`), or any `stage` or non-final `discard` of this call went out on a
//            `moving` token while it was `own`: the stock was this call's move then, and only its owner, or a
//            caller under `predecessorEnded`, stages, discards or activates on it
//   unsure   the outcome of this call's first `stage` (on a `legacy` token) or of its final `discard` is not
//            known: a `moving` stock found next may be this call's or one another mover began on the same legacy
//            token; no read can tell them apart, so the call stops (`fault`, `unknown`) and touches nothing
//
// A conflict changes none of this: nothing of the commit was written. So of two movers on one stock only the one
// whose first `stage` landed on the legacy token can activate: the other's first `stage` conflicts, it is `none`,
// and it ends `refused` (a move in progress), `already` (the move activated) or `busy`. Never two `moved`.
// `predecessorEnded` is the caller's statement that no other mover is alive; under it every `moving` stock is
// cleared, whoever began it.
//
// `refused` and `already` say that this call changed nothing: the stock is exactly what it was. The call keeps
// one flag, set by every commit of it that was accepted or may have been (`ok` or `unknown`; a conflict writes
// nothing), and every result leaves through one function (`finish`): once the flag is set, a `refused` or an
// `already` becomes a `fault` with the same reason and `changed: true`. So after a call's first accepted commit
// its result is `moved`, `busy` or `fault`, on every path.
//
// Bounds: MOVE_RESTARTS fresh starts at step 2 after the first; then `busy`, found on `legacy`, so nothing of
// this call is staged and the old value is in force. MOVE_STEPS head readings in all; then `busy` too, which may
// leave staged rows (a writer that moves the token before every discard): a later call clears them.
//
// The move id is the writer mark of this call (`writerMark`, entropy purpose `store.writer`), its one attempt
// `<mark>.0`; both are labels for a reader of the stock, not proofs of ownership. The attempt id is unused on
// the stock where it is activated: the read-back under the activation's token found nothing but the chunks.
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
  /** this call's activation landed. `check`: `text`, the stock loaded under the activation's token with the text
   *  staged; `attempt`, an `unknown` activation recognised by this call's attempt and its row under one token;
   *  `moved-on`, the stock was no longer at the activation's token, or could not be read, when it was checked */
  | { readonly kind: 'moved', readonly version: string, readonly chunks: number, readonly stages: number, readonly restarts: number, readonly check: 'text' | 'attempt' | 'moved-on' }
  /** the stock is `records` of the test format, and not by an activation of this call that it knows of; this
   *  call changed nothing (no commit of it was accepted, or may have been) */
  | { readonly kind: 'already', readonly version: string }
  /** a stock this call does not move; this call changed nothing (no commit of it was accepted, or may have been):
   *  the stock is exactly what it was */
  | { readonly kind: 'refused', readonly reason: 'empty' | 'format' | 'damaged' | 'undecodable' | 'moving' | 'capacity', readonly why: string }
  /** the bound was met; `staged`: rows of a move may be left (a later call with `predecessorEnded` clears them) */
  | { readonly kind: 'busy', readonly restarts: number, readonly staged: boolean }
  /** the call stopped; before activation the old value is in force. `unknown`: whether the move in progress is
   *  this call's cannot be told (a later call with `predecessorEnded` clears it). A reason of `refused` or
   *  `already` (`empty`, `format`, `undecodable`, `moving`, `already` …): what would have been that result, after
   *  this call had changed the stock (`changed`: it staged or discarded rows) */
  | { readonly kind: 'fault', readonly reason: 'failed' | 'damaged' | 'readback' | 'postcondition' | 'exists' | 'capacity' | 'unknown' | 'empty' | 'format' | 'undecodable' | 'moving' | 'already', readonly why: string, readonly changed?: true, readonly cause?: unknown }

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

/** How a commit ended: landed, not written (conflict), or not known (unknown). */
type Sent = { readonly end: 'ok', readonly version: string } | { readonly end: 'conflict' } | { readonly end: 'unknown' }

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
  const loadOptions = subtle === undefined ? { pageSize } : { pageSize, subtle }

  /** whether a commit of this call was accepted, or may have been (`ok` or `unknown`): from then on the stock is
   *  not what the call found, and no result says it is (`finish`, the one place) */
  let changed = false
  let starts = 0, stages = 0
  /** a read-back that did not match: cleared first, then reported */
  let readback: string | null = null
  /** whether a `moving` stock is this call's own, from this call's memory only (see the header) */
  let held: 'none' | 'own' | 'unsure' = 'none'
  /** an `activate` of this call whose outcome is not known */
  let activationSent = false
  /** whether this call has seen `legacy`: from then on a move it did not stage is a living mover's, and
   *  `predecessorEnded` (a statement about the move found at the start) no longer clears it */
  let legacySeen = false

  const restarts = (): number => Math.max(0, starts - 1)

  /** one commit; nothing but its end is decided here */
  const commit = async (expected: string, change: RecordChange): Promise<Sent> => {
    recordCommitRequest(expected, change) // a malformed or oversized request is this module's fault: thrown before the store
    try {
      const res = await records.commit(expected, change)
      if (res.ok) { changed = true; return { end: 'ok', version: res.version } }
      if (res.reason === 'conflict') return { end: 'conflict' }
      throw new Stop({ kind: 'fault', reason: 'exists', why: `a ${change.kind} met the row ${res.key}` })
    } catch (e) {
      if (e instanceof RecordStoreError && e.code === 'unknown') { changed = true; return { end: 'unknown' } }
      throw e
    }
  }

  /** `records` found: by this call's activation (only where one is unknown), by somebody else, or not this format */
  const finished = async (top: Extract<RecordHead, { kind: 'records' }>): Promise<Step> => {
    const parsed = parseHead(top.head)
    if (!parsed.ok) {
      const why = `a records stock this format does not read (${parsed.kind}): ${parsed.why}`
      return done({ kind: 'refused', reason: 'format', why })
    }
    if (activationSent) {
      // this call's attempt, listing and row under one token (rows-settle.ts, both directions); the text is not
      // compared, a writer may have written on since the activation
      const key = attemptKey(attempt)
      const row = await records.get([key], top.version)
      if (!row.ok) return AGAIN
      const listed = parsed.head.attempts.includes(attempt), present = row.rows.length === 1
      if (listed && present) return done({ kind: 'moved', version: top.version, chunks: parsed.head.chunks, stages, restarts: restarts(), check: 'attempt' })
      if (listed !== present) return done({ kind: 'fault', reason: 'damaged', why: `the attempt ${attempt} is ${listed ? 'listed without its row' : 'a row without a listing'}` })
      // neither: activated by another, or an opening that took the attempt over deleted it; this call cannot say
      return done({ kind: 'already', version: top.version })
    }
    const got = await loadRows(records, null, loadOptions)
    if (got.kind === 'loaded' || got.kind === 'busy') return done({ kind: 'already', version: got.kind === 'loaded' ? got.version : top.version })
    if (got.kind === 'damaged') return done({ kind: 'refused', reason: 'damaged', why: got.why })
    return AGAIN // the head changed under the load: decide again
  }

  /** `moving`: one page of the clearing, or a refusal */
  const clear = async (top: Extract<RecordHead, { kind: 'moving' }>): Promise<Step> => {
    if (held !== 'own') {
      // the predecessor's move, found before this call saw `legacy`, is cleared under the statement; any other
      // move that is not this call's belongs to a mover that may be alive
      const predecessor = predecessorEnded && !legacySeen
      if (!predecessor && held === 'none') {
        return done({ kind: 'refused', reason: 'moving', why: 'a move is in progress that is not this call\'s, and no statement says its mover has ended' })
      }
      if (!predecessor) {
        return done({ kind: 'fault', reason: 'unknown', why: 'a move is in progress and an unknown outcome leaves it open whether it is this call\'s; a call with predecessorEnded clears it' })
      }
      // validated before anything is cleared: an old value that does not decode leaves nothing to move, and
      // another's leftovers are not cleared for nothing
      try { decodeState(top.state) } catch (e) {
        if (e instanceof StateCodecError) return done({ kind: 'refused', reason: 'undecodable', why: `the old value does not decode (${e.code}): ${e.message}` })
        throw e
      }
    }
    const page = await records.scan({ from: '-', limit: pageSize }, top.version)
    if (!page.ok) return AGAIN
    const del = page.rows.map((r) => r.key)
    const last = !page.more
    const sent = await commit(top.version, last ? { kind: 'discard', progress: null, del } : { kind: 'discard', progress: clearProgress(move), del })
    if (sent.end === 'ok') held = last ? 'none' : 'own'
    else if (sent.end === 'unknown') held = last ? 'unsure' : 'own'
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
    if (pages === null) return done({ kind: 'refused', reason: 'capacity', why: 'one chunk with its progress does not fit a commit' })

    // 3. stage: the first page on the legacy token, each further one on the token the previous returned
    let version = top.version, staged = 0
    for (const page of pages) {
      staged += page.length
      const first = staged === page.length
      const sent = await commit(version, { kind: 'stage', progress: stageProgress(move, chunks.length, digest, staged), put: page })
      if (sent.end === 'unknown') held = first ? 'unsure' : 'own'
      if (sent.end !== 'ok') return AGAIN
      held = 'own'
      version = sent.version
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
    if (why !== null) { readback = why; return AGAIN } // the clearing follows from the head (moving, this call's own)

    // 5. activate, the chunks not written again; its `ok` is the success point
    const act = await commit(version, { kind: 'activate', head, lock: ROWS_LOCK, add: [{ key: attemptKey(attempt), value: '' }] })
    if (act.end === 'unknown') { activationSent = true; return AGAIN }
    if (act.end === 'conflict') return AGAIN
    return done(await confirmed(act.version, chunks.length, text))
  }

  /** after an activation that landed: `moved`, checked only where nothing can legitimately have changed */
  const confirmed = async (version: string, chunks: number, text: string): Promise<MoveResult> => {
    const result = (check: 'text' | 'moved-on'): MoveResult => ({ kind: 'moved', version, chunks, stages, restarts: restarts(), check })
    let got
    try { got = await loadRows(records, null, loadOptions) } catch (e) {
      if (e instanceof RecordStoreError && e.code === 'damaged') throw e
      return result('moved-on') // a read that failed now says nothing against a commit that landed
    }
    if (got.kind === 'damaged') return { kind: 'fault', reason: 'damaged', why: got.why }
    // only the activation's own token is compared: under it nothing can legitimately differ
    if (got.kind === 'loaded' && got.version === version) {
      return got.text === text ? result('text') : { kind: 'fault', reason: 'postcondition', why: 'the stock loads another text than was staged, under the activation\'s own token' }
    }
    return result('moved-on') // a later token, a load that kept meeting writers, a stock no longer of the format
  }

  /** the one place a result leaves the call: `refused` and `already` say the stock is exactly what the call found,
   *  so once a commit of this call was accepted, or may have been, they become a `fault` with the same reason */
  const finish = (result: MoveResult): MoveResult => {
    if (!changed || (result.kind !== 'refused' && result.kind !== 'already')) return result
    const reason = result.kind === 'already' ? 'already' : result.reason
    const why = result.kind === 'already' ? `the stock was activated by another (${result.version})` : result.why
    return { kind: 'fault', reason, why: `${why}; this call had changed the stock before (rows staged or discarded)`, changed: true }
  }

  const run = async (): Promise<MoveResult> => {
    try {
      for (let step = 0; step < MOVE_STEPS; step++) {
        const top = await records.readHead()
        let next: Step
        if (top.kind === 'empty') {
          next = done({ kind: 'refused', reason: 'empty', why: 'an empty stock has nothing to move' })
        } else if (top.kind === 'records') {
          next = await finished(top)
        } else if (top.kind === 'moving') {
          next = await clear(top)
        } else {
          // legacy: nothing of any move stands, this call's included
          held = 'none'
          legacySeen = true
          activationSent = false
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
        if (e.code === 'damaged') return { kind: 'refused', reason: 'damaged', why: e.message }
        return { kind: 'fault', reason: 'failed', why: e.message, cause: e }
      }
      throw e
    }
  }

  return finish(await run())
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
