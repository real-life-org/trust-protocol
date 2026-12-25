// rows-move — the explicit move of a one-value stock into the rows TEST format (rows-format.ts). Private:
// reachable only through `moveToRows` of `./testing` (rows-testing.ts), on a stock `rowsStock()` made. The
// engine's `open` keeps refusing `legacy` and `moving`: the move is a separate call, made before an engine is
// opened, never automatic. A move left behind by a mover that has ended is cleared by a call of its own,
// `clearMoveRows` (rows-clear.ts), bound to the version at which it was observed.
//
// Who may discard what. A token proves continuity from a read to a commit; it says nothing about the time between
// a caller's decision and that read. So a statement about a mover ("it has ended") holds only for the stock the
// caller observed, at the version it observed, and never for whatever a later read finds:
//
//   the mover (this module)   discards only rows of its own accepted stage chain, and only to retry after an
//                             old-port write; it never clears a `moving` stock it did not stage, and refuses one
//                             met at entry
//   the cleaner (rows-clear)  discards only the move observed at `expectedMovingVersion`, continuing only on the
//                             version its own partial discard returned; a successful final discard ends it
//
// One call of `moveRows`:
//
//   1. `readHead`. Only `legacy` starts a move. `records` of this format: nothing to do (`already`). `moving`:
//      a move in progress, never this call's at entry: `refused`, nothing touched. `empty`, another format,
//      damaged: `refused`, nothing written.
//   2. The old value is decoded through the codec chain (`decodeState`, migration included) and encoded
//      canonically; the text is cut into chunks (`chunksOf`), the final head is built (`headOf`, listing one
//      attempt of this call), and the progress text: canonical JSON of the format, the target revision, the
//      move id, the number of chunks, the digest and how many chunks are staged. The raw source version is
//      not kept: the token of a moving stock covers the old value and the progress together and cannot be
//      taken apart after a restart, so a restart discards and begins again.
//   3. `stage` the chunks under revision 1 in pages: as many chunks as fit MOVE_STAGE_BYTES together with the
//      progress text, as the port measures them (`recordCommitMeasure`). The first `stage` on `legacy.version`, each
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
//        legacy   nothing of any move stands, this call's included: begin again at step 2 with the old value
//                 now in force
//        moving   by `MoveRights` (below): this call's own move is cleared page by page (a versioned scan, a
//                 `discard` of that page's keys with the progress kept non-empty, `null` with the last page),
//                 then the call decides again; a move that may be another's after an unknown outcome: `fault`
//                 (`unknown`), nothing touched; any other move: `refused` (`moving`), nothing touched
//        records  `moved` only where this call's `activate` ended `unknown` and no head of another kind was read
//                 since (`MoveRights`, below), and the head lists this call's attempt with its row present, under
//                 one token (the text is not compared: a writer may have written on since). Otherwise `already`.
//                 Nothing is ever discarded then.
//        empty    `refused`; damaged: `refused`
//      `failed` of a commit or of a read: `fault`, nothing more is tried; before activation the old value is in
//      force. A `moving` stock left behind is cleared by `clearMoveRows` at the version observed.
//
// Whose move it is. Ownership never rests on an id read from the stock: two callers can draw the same marks, so a
// move id, a writer mark or an attempt id in the progress or the head proves nothing (build rule 10). The call
// holds it in `MoveRights`, changed only by the store's answers to this call and asked at one place (the decision
// on a `moving` head):
//
//   own      may clear rows of this call's stage chain. Set only by a `stage` of this call that ended `ok` (the
//            first on a legacy token it read, each further one on the token the previous returned); released at
//            a head reading of `legacy` and by this call's final `discard` (`progress: null`) ending `ok` or
//            `unknown`.
//   unsure   an `unknown` first `stage` or an `unknown` final `discard`: a `moving` stock found next may be this
//            call's or another mover's, and no read can tell; the call has no right over it. Cleared by a head
//            reading of `legacy`.
//
//   activation  an `activate` of this call ended `unknown`. Decided by the head readings that follow: while they
//            say `records`, it is this call's activation (nothing else ends a move whose mover lives) and is
//            confirmed by its attempt and row under one token; the first head of another kind shows it did not
//            land, and the memory is gone.
//
//   answer to this call                      own          unsure       activation
//   head reading: legacy                     false        false        false
//   head reading: moving, empty              -            -            false
//   head reading: records                    -            -            -
//   stage ok                                 true         -            -
//   stage unknown, first page                -            true         -
//   activate unknown                         -            -            true
//   discard ok, the last (progress null)     false        -            -
//   discard unknown, the last                false        true         -
//   anything else (conflict, other pages)    -            -            -
//
// The decision on a `moving` head: own → clear one page; unsure → `fault` (`unknown`); otherwise `refused`
// (`moving`). Among cooperating callers no one else ends a move while its mover lives: other movers refuse it,
// and a cleaner acts only on a version observed after its mover ended. So of two movers on one stock only the one
// whose first `stage` landed on a legacy token can activate; the other's first `stage` conflicts, it holds no
// right over that move, and it ends `refused`, `already` or `busy` (or `fault` where it had changed the stock
// before). Never two `moved`. A raw connection outside this discipline can stage on any `moving` stock: that is
// not prevented by the port.
//
// `refused` and `already` say that this call changed nothing: the stock is exactly what it was. The call keeps
// one flag, set by every commit of it that was accepted or may have been (`ok` or `unknown`; a conflict writes
// nothing), and every result leaves through one function (`finish`): once the flag is set, a `refused` or an
// `already` becomes a `fault` with the same reason and `changed: true`. So after a call's first accepted commit
// its result is `moved`, `busy` or `fault`, on every path.
//
// Bounds: MOVE_RESTARTS fresh starts at step 2 after the first; then `busy`, found on `legacy`, so nothing of
// this call is staged and the old value is in force. MOVE_STEPS head readings in all; then `busy` too, which may
// leave staged rows (a writer that moves the token before every discard): `clearMoveRows` clears them.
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
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordHead, RecordRow, RecordStore } from './record-store.js'
import { ROWS_FORMAT, ROWS_LOCK, chunkKey, chunksOf, digestOf, headOf, joinChunks, loadRows, parseHead } from './rows-format.js'
import { attemptId, attemptKey, writerMark } from './rows-write.js'

/** Fresh starts at step 2 after the first, before the call gives up (`busy`). */
export const MOVE_RESTARTS = 8
/**
 * The bytes one `stage` carries unless `pageBytes` says otherwise. Far below what one commit may
 * (RECORD_LIMITS.commitBytes): the stages of a move need not land together, the old value stays in force until
 * `activate`, so a stage is only as large as is cheap for the store. Full chunks meet the bytes long before
 * MOVE_STAGE_ROWS, the most rows of a stage, its progress counted.
 */
export const MOVE_STAGE_BYTES = 4 * 1024 * 1024
export const MOVE_STAGE_ROWS = 2000
/** Head readings in one call, in all (starts, discard pages, decisions after a conflict). */
export const MOVE_STEPS = 256

export interface MoveOptions {
  /** draws the move id (purpose `store.writer`) */
  readonly entropy: Entropy
  readonly subtle?: SubtleCrypto
  /** the bytes one `stage` may carry, at most RECORD_LIMITS.commitBytes; MOVE_STAGE_BYTES by default, smaller for tests */
  readonly pageBytes?: number
  /** rows per scan page (read-back and clearing), 1 to 500 (the default); smaller for tests */
  readonly pageSize?: number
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
  /** the bound was met; `staged`: rows of a move may be left (`clearMoveRows` clears them) */
  | { readonly kind: 'busy', readonly restarts: number, readonly staged: boolean }
  /** the call stopped; before activation the old value is in force. `unknown`: whether the move in progress is
   *  this call's cannot be told (`clearMoveRows` clears it once its mover has ended). A reason of `refused` or
   *  `already` (`empty`, `format`, `undecodable`, `moving`, `already` …): what would have been that result, after
   *  this call had changed the stock (`changed`: it staged or discarded rows) */
  | { readonly kind: 'fault', readonly reason: 'failed' | 'damaged' | 'readback' | 'postcondition' | 'exists' | 'capacity' | 'unknown' | 'empty' | 'format' | 'undecodable' | 'moving' | 'already', readonly why: string, readonly changed?: true, readonly cause?: unknown }

/** The progress of a staged move: format, target revision, move id, number of chunks, digest, chunks staged. */
export const stageProgress = (move: string, chunks: number, digest: string, staged: number): string =>
  jcs({ format: ROWS_FORMAT, rev: 1, move, chunks, digest, staged })

/** The progress of a move being cleared by `move`. */
const clearProgress = (move: string): string => jcs({ format: ROWS_FORMAT, move, clearing: true })

/**
 * The stage pages of `chunks`: greedy, each page as many chunks as fit one stage (bytes at most `budget`, rows
 * at most MOVE_STAGE_ROWS) with its progress text. The port measures each chunk once, as a stage of its own,
 * and a page is the sum: the bytes of a request are those of its texts. null when one chunk with its progress does
 * not fit (which cannot happen at CHUNK_BYTES under the default budget).
 */
export function stagePages (chunks: readonly string[], progressAt: (staged: number) => string, budget: number): RecordRow[][] | null {
  const pages: RecordRow[][] = []
  /** the rows of the last page: their bytes and number, without the progress */
  let bytes = 0, rows = 0
  for (const [i, value] of chunks.entries()) {
    const row: RecordRow = { key: chunkKey(1, i), value }
    const progress = progressAt(i + 1)
    // a stage of this chunk alone, with the progress as it stands once this chunk is staged
    const alone = recordCommitMeasure('x', { kind: 'stage', progress, put: [row] })
    const fits = (bytesBefore: number, rowsBefore: number): boolean => bytesBefore + alone.bytes <= budget && rowsBefore + alone.rows <= MOVE_STAGE_ROWS
    if (pages.length === 0 || !fits(bytes, rows)) {
      if (!fits(0, 0)) return null
      pages.push([])
      bytes = rows = 0
    }
    pages[pages.length - 1].push(row)
    bytes += alone.bytes - recordTextBytes(progress)
    rows += 1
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

/** The decision on a `moving` head (see the header). */
export type MovingDecision = 'own' | 'unsure' | 'other'

/**
 * What a call may clear (the table in the header): one right and one doubt, changed only by the store's answers
 * to this call. Internal; exported for its own test.
 */
export class MoveRights {
  #own = false
  #unsure = false
  #activation = false

  /** a head reading of the main loop */
  headRead (kind: RecordHead['kind']): void {
    if (kind === 'legacy') { this.#own = false; this.#unsure = false }
    // only an activation turns `moving` into `records`, and nothing turns it back: a head of any other kind after
    // this call's unknown activation shows that it did not land
    if (kind !== 'records') this.#activation = false
  }

  /** this call's `activate` ended `unknown` */
  activationUnknown (): void { this.#activation = true }

  /** whether a `records` head may be this call's own activation: one ended `unknown`, and every head read since
   *  was `records` (while its mover lives, no one else ends this call's move) */
  activationPending (): boolean { return this.#activation }

  /** a `stage` of this call ended; `first`: its first page, on a legacy token */
  staged (end: Sent['end'], first: boolean): void {
    if (end === 'ok') this.#own = true
    else if (end === 'unknown' && first) this.#unsure = true
  }

  /** a `discard` of this call ended; `last`: with `progress: null` */
  discarded (end: Sent['end'], last: boolean): void {
    if (!last || end === 'conflict') return
    this.#own = false
    if (end === 'unknown') this.#unsure = true
  }

  /** the decision on a `moving` head */
  decide (): MovingDecision {
    if (this.#own) return 'own'
    if (this.#unsure) return 'unsure'
    return 'other'
  }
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
  const budget = options.pageBytes ?? MOVE_STAGE_BYTES
  const pageSize = options.pageSize ?? RECORD_LIMITS.scanLimit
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
  /** what this call may clear (see the header): the only state that decides it */
  const rights = new MoveRights()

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
    if (rights.activationPending()) {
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
    const decision = rights.decide()
    if (decision === 'other') {
      return done({ kind: 'refused', reason: 'moving', why: 'a move is in progress that this call did not stage; once its mover has ended, clearMoveRows clears it at the version observed' })
    }
    if (decision === 'unsure') {
      return done({ kind: 'fault', reason: 'unknown', why: 'a move is in progress and an unknown outcome leaves it open whose it is; once its mover has ended, clearMoveRows clears it at the version observed' })
    }
    const page = await records.scan({ from: '-', limit: pageSize }, top.version)
    if (!page.ok) return AGAIN
    const del = page.rows.map((r) => r.key)
    const last = !page.more
    const sent = await commit(top.version, last ? { kind: 'discard', progress: null, del } : { kind: 'discard', progress: clearProgress(move), del })
    rights.discarded(sent.end, last)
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
      rights.staged(sent.end, first)
      if (sent.end !== 'ok') return AGAIN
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
    if (act.end === 'unknown') { rights.activationUnknown(); return AGAIN }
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
        rights.headRead(top.kind)
        let next: Step
        if (top.kind === 'empty') {
          next = done({ kind: 'refused', reason: 'empty', why: 'an empty stock has nothing to move' })
        } else if (top.kind === 'records') {
          next = await finished(top)
        } else if (top.kind === 'moving') {
          next = await clear(top)
        } else {
          // legacy: nothing of any move stands, this call's included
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
