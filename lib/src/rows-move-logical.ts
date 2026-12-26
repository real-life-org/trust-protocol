// rows-move-logical — the move of a one-value stock into the logical rows TEST format (rows-logical.ts), in place.
// Private: reachable only through `moveToLogicalRows` of `./testing` (rows-logical-testing.ts). A separate call, made
// before a holder is opened, never automatic: an opening keeps refusing `legacy` and `moving`. A move left behind by a
// mover that has ended is cleared by a call of its own (rows-clear.ts), bound to the version at which it was observed.
//
// THE RULES. Until `activate` lands the old value is the stock: it is never written, it can be read and written through
// the old port, and a write through the old port ends the move's right to activate, because the token of a stock with a
// move in progress covers the old value's version and the move's progress together.
//
//   1. Only a stock whose head reads `legacy` is moved. `records` of this format, under this row key and of this codec,
//      is `already` (said from the head; its rows are the opening's to read and judge). `moving` at entry is never
//      continued and never cleared here: `refused`. `empty`, a head this library does not act on, a damaged stock:
//      `refused`. In none of these cases anything is written.
//   2. The old value is decoded through the codec chain, migration included, and cut whole before the first stage. What
//      does not decode, does not cut or does not fit is `refused` with nothing staged.
//   3. The rows go out in key order in stages of STOCK_PAGE_BYTES and STOCK_PAGE_ROWS, the progress counted. The first
//      `stage` is on the token of the `legacy` head whose value was decoded, each further one on the token the one before
//      returned. Every row carries the id of its stage; no two stages of a call have one id, a fresh start included, so
//      (key, id) names one text.
//   4. The read-back, before `activate`, under exactly the token of the last stage, over the whole store:
//        a. every row that stands is one staged, key and value, and none is missing: the store holds what it was given
//        b. the rows read go the way a load goes (rows-logical.ts `stateOf`: envelopes, root, join, codec and commitSeq
//           against the head; engine-logical.ts `admitJoined`: the codec's validator), and the canonical text of the state
//           they join to is that of the decoded old value: the cut lost nothing. `commitSeq` and `lastWhen` are in that
//           text, so no counter moves
//      A difference ends the move: what is staged is cleared, the old value stays, the result is a `fault` (`readback`
//      for a, `join` for b), and the call does not begin again.
//   5. `activate` on that same token, one commit: the head, the lock, the call's attempt row. Its `ok` is the success. The
//      stock is then loaded once; under the activation's own token it must join to the same text (`check: 'text'`, else
//      `fault` `postcondition`). A later token, or a load that failed, is `moved-on`: nothing against a commit that landed.
//   6. After a conflict or an unknown outcome the head is read again and decides by its kind; a fresh token is never
//      combined with something checked before.
//        legacy    begin again at 2 with the value now in force
//        moving    whose move it is, `MoveRights` says (rows-move-rights.ts). This call's own is cleared: pages read and
//                  discarded each on the version the discard before returned, as the cleaner does it. One that may be
//                  another's: `fault` (`unknown`), untouched. Another's: `refused`, untouched
//        records   `moved` where an `activate` of this call ended `unknown`, every head read since was `records`, and the
//                  head lists this call's attempt with its row present under one token (`check: 'attempt'`); else as in 1
//   7. `refused` and `already` say that this call changed nothing. Once a commit of it was accepted, or may have been,
//      they leave as `fault` with the same reason and `changed: true`.
//   8. `failed` of a read or a commit ends the call: `fault`, nothing more is tried.
//
// WHAT A HOST DOES WITH A RESULT. Three members say it, on every result, formed at one place (`finish`):
//
//   inForce    what the stock was when the store last answered this call: `old-value`, `rows`, `none` (empty), or
//              `unknown` where the store never said or its last answer left it open. With `old-value` a host may open the one
//              value as it always did, whatever else the result says: rows of a move beside it are not read, and the
//              first write through the old port makes them unable to be activated
//   next       `open-rows`; `later`: nothing speaks against another call at a later start; `stop`: a call of this library
//              on this stock would end the same way
//   leftover   rows of a move may stand beside the old value: before the next call they have to be cleared, by the cleaner,
//              once their mover has ended
//
// Progress (`onProgress`) says what has happened and no more: how many stages the store has accepted, of how many, and
// what the call does now. Only the result says `moved`. A fresh start begins the count again, under the next `start`.
// A report may return a promise; the call waits for it before it goes on, so that a display can catch up before a step
// that does not pause. What a report throws is dropped: a display is no reason to end a move.
//
// Memory. The stock is held in as few copies as the checks allow: the old value goes once it is cut, the staged rows go
// page by page as they are read back.
//
// Bounds: MOVE_RESTARTS fresh starts, then `busy`, found on `legacy`, so nothing of the call is left. MOVE_STEPS head
// readings, then `busy` too, which may leave rows.
//
// Everything a stock can cause ends in a result, and so does a WebCrypto that fails (`crypto`). A programming fault
// (options of the wrong shape) throws, before anything is read.
import { decodeState, encodeKeeping, StateCodecError } from './codec.js'
import { jcs } from './core.js'
import { platformSubtle } from './crypto.js'
import { admitJoined } from './engine-logical.js'
import type { Entropy } from './entropy.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordHead, RecordRow, RecordStore } from './record-store.js'
import { InfraError } from './results.js'
import { CutError, cut } from './rows-cut.js'
import type { Row } from './rows-cut.js'
import { ROWS_LOCK } from './rows-format.js'
import { RowKeys } from './rows-key.js'
import type { RowKeyOptions } from './rows-key.js'
import { LOGICAL_FORMAT, STOCK_PAGE_BYTES, STOCK_PAGE_ROWS, judgeHead, loadLogical, logicalHeadOf, stateOf, stockPages } from './rows-logical.js'
import type { LogicalHead } from './rows-logical.js'
import { MOVE_RESTARTS, MOVE_STEPS, MoveRights } from './rows-move-rights.js'
import type { Sent } from './rows-move-rights.js'
import { rootOf } from './rows-tree.js'
import { attemptId, attemptKey, writerMark } from './rows-write.js'
import type { HolderState } from './state.js'

/** What a move is doing. `start`: which start it is, from 1; `written`: stages the store has accepted in this start. */
export type LogicalMoveProgress =
  /** the old value is decoded, cut and given its row keys; how many stages it takes is not known yet */
  | { readonly phase: 'decoding', readonly start: number }
  | { readonly phase: 'writing' | 'reading-back', readonly start: number, readonly written: number, readonly stages: number }
  /** the activation is asked for, or being confirmed; whether it stands, the result says */
  | { readonly phase: 'activating', readonly start: number, readonly written: number, readonly stages: number }
  /** rows this call staged are taken out again */
  | { readonly phase: 'clearing', readonly start: number }

export interface LogicalMoveOptions extends RowKeyOptions {
  /** draws the mark of this call (purpose `store.writer`) */
  readonly entropy: Entropy
  readonly subtle?: SubtleCrypto
  readonly onProgress?: (progress: LogicalMoveProgress) => void | Promise<void>
  /** the bytes one `stage` may carry; STOCK_PAGE_BYTES by default, smaller for tests */
  readonly pageBytes?: number
  /** rows per scan page (read-back and clearing), 1 to 500 (the default); smaller for tests */
  readonly pageSize?: number
}

/** Seams for the tests of this module; no entrance passes them on. */
export interface LogicalMoveSeams {
  /** the cut whose rows are staged, instead of `cut` */
  readonly cut?: (state: HolderState) => Row[]
}

export type LogicalMoveReason =
  | 'empty' | 'format' | 'row-key' | 'codec' | 'damaged' | 'undecodable' | 'uncuttable' | 'capacity' | 'moving' | 'already'
  | 'failed' | 'crypto' | 'unknown' | 'exists' | 'readback' | 'join' | 'postcondition'

/** What a host does with a result (see the head of this file). */
export interface LogicalMoveOutlook {
  readonly inForce: 'old-value' | 'rows' | 'none' | 'unknown'
  readonly next: 'open-rows' | 'later' | 'stop'
  readonly leftover: boolean
}

type End =
  /** this call's activation landed. `check`: `text`, the stock loaded under the activation's token and joined to the text
   *  of the old value; `attempt`, an `unknown` activation recognised by this call's attempt and its row; `moved-on`, the
   *  stock was no longer at the activation's token, or could not be read, when it was looked at. `stages`: the stages this
   *  call wrote in all; `rows`: the state rows of the stock activated */
  | { readonly kind: 'moved', readonly version: string, readonly rows: number, readonly stages: number, readonly restarts: number, readonly check: 'text' | 'attempt' | 'moved-on' }
  /** the head is one of this format this opening acts on, and not by an activation of this call that it knows of */
  | { readonly kind: 'already', readonly version: string }
  /** a stock this call does not move; it changed nothing */
  | { readonly kind: 'refused', readonly reason: 'empty' | 'format' | 'row-key' | 'codec' | 'damaged' | 'undecodable' | 'uncuttable' | 'capacity' | 'moving', readonly why: string }
  /** a bound was met */
  | { readonly kind: 'busy', readonly restarts: number }
  /** the call stopped. A reason `refused` has, or `already`: what would have been that result, had this call not changed
   *  the stock before (`changed`) */
  | { readonly kind: 'fault', readonly reason: LogicalMoveReason, readonly why: string, readonly changed?: true, readonly cause?: unknown }

export type LogicalMoveResult = End & LogicalMoveOutlook

/** What a reason says of another call at a later start. `moving` and `unknown`: once the leftover is cleared. */
const NEXT: Readonly<Record<LogicalMoveReason, LogicalMoveOutlook['next']>> = Object.freeze({
  already: 'open-rows',
  moving: 'later', unknown: 'later', failed: 'later', crypto: 'later', readback: 'later',
  empty: 'stop', format: 'stop', 'row-key': 'stop', codec: 'stop', damaged: 'stop', undecodable: 'stop', uncuttable: 'stop', capacity: 'stop', exists: 'stop', join: 'stop', postcondition: 'stop',
})

/** The progress text of a staged move, in the store: a label for who looks at the stock, not a proof of whose it is. */
const stageProgress = (move: string, root: string, staged: number, stages: number): string =>
  jcs({ format: LOGICAL_FORMAT, move, root, staged, stages })
const clearProgress = (move: string): string => jcs({ clearing: true, format: LOGICAL_FORMAT, move })

/** The old value as the move carries it. */
interface Source { readonly text: string, readonly codec: number, readonly commitSeq: string, readonly rows: Row[] }

/** The old value decoded and cut, in one step without a wait; or why it is not moved. */
function sourceOf (raw: unknown, cutOf: (state: HolderState) => Row[]): Source | Extract<End, { kind: 'refused' }> {
  try {
    const encoded = encodeKeeping(decodeState(raw))
    const state = encoded.decoded()
    return { text: encoded.text, codec: state.codec, commitSeq: state.commitSeq, rows: cutOf(state) }
  } catch (e) {
    if (e instanceof StateCodecError) return { kind: 'refused', reason: 'undecodable', why: `the old value does not decode (${e.code}): ${e.message}` }
    if (e instanceof CutError) return { kind: 'refused', reason: 'uncuttable', why: `the old value is not cut into rows: ${e.message}` }
    throw e
  }
}

const AGAIN = Symbol('decide from the head')
type Step = typeof AGAIN | End
/** what to do on the head read */
interface Course { readonly go: () => Promise<Step> }

/**
 * Move the one-value stock behind `records` into the logical rows format (see the head of this file). Never throws for
 * anything the stock can cause.
 */
export async function moveLogical (records: RecordStore, options: LogicalMoveOptions, seams: LogicalMoveSeams = {}): Promise<LogicalMoveResult> {
  // every option is read and checked before the first wait
  if (options === null || typeof options !== 'object') throw new TypeError('rows-move-logical: the options are an object')
  const subtle = options.subtle ?? platformSubtle()
  const keys = new RowKeys(options, subtle)
  const onProgress = options.onProgress
  const budget = options.pageBytes ?? STOCK_PAGE_BYTES
  const pageSize = options.pageSize ?? RECORD_LIMITS.scanLimit
  const cutOf = seams.cut ?? cut
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('rows-move-logical: onProgress is a function')
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > RECORD_LIMITS.commitBytes) throw new TypeError(`rows-move-logical: pageBytes is from 1 to ${RECORD_LIMITS.commitBytes}`)
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > RECORD_LIMITS.scanLimit) throw new TypeError(`rows-move-logical: pageSize is from 1 to ${RECORD_LIMITS.scanLimit}`)
  const move = writerMark(options.entropy)
  /** the call's one attempt, listed by the head it activates; the stages are numbered on from it */
  const attempt = attemptId(move, 0)
  let ids = 1

  // what the store has said to this call: changed at `head`, `commit` and `stale`, read by `finish`
  let changed = false
  let inForce: LogicalMoveOutlook['inForce'] = 'unknown'
  let leftover = true
  const rights = new MoveRights()

  let starts = 0, stages = 0, rowCount = 0
  /** a read-back that did not hold: cleared first, then reported */
  let mismatch: { readonly reason: 'readback' | 'join', readonly why: string } | null = null
  const restarts = (): number => Math.max(0, starts - 1)

  const report = async (progress: LogicalMoveProgress): Promise<void> => {
    if (onProgress === undefined) return
    try { await onProgress(Object.freeze(progress)) } catch { /* a display is no reason to end a move */ }
  }

  const readHead = async (): Promise<RecordHead> => {
    const top = await records.readHead()
    rights.headRead(top.kind)
    inForce = top.kind === 'records' ? 'rows' : top.kind === 'empty' ? 'none' : 'old-value'
    leftover = top.kind === 'moving'
    return top
  }
  /** the stock is not at the token this call held: what it is now, the next head says */
  const stale = (): typeof AGAIN => { inForce = 'unknown'; leftover = true; return AGAIN }

  /** one commit; nothing but its end is decided here */
  const commit = async (expected: string, change: RecordChange): Promise<Sent> => {
    recordCommitRequest(expected, change) // a malformed or oversized request is this module's fault: thrown before the store
    const last = change.kind === 'discard' && change.progress === null
    try {
      const res = await records.commit(expected, change)
      if (res.ok) {
        changed = true
        if (change.kind === 'activate') inForce = 'rows'
        leftover = change.kind !== 'activate' && !last
        return { end: 'ok', version: res.version }
      }
      if (res.reason === 'conflict') { stale(); return { end: 'conflict' } }
      throw new Stop({ kind: 'fault', reason: 'exists', why: `a ${change.kind} met the row ${res.key}` })
    } catch (e) {
      if (!(e instanceof RecordStoreError && e.code === 'unknown')) throw e
      changed = true
      if (change.kind === 'activate') inForce = 'unknown'
      leftover = true
      return { end: 'unknown' }
    }
  }

  /** `records` found: by this call's activation (only where one is unknown), by somebody else, or not for this opening */
  const finished = async (head: string, version: string): Promise<Step> => {
    const v = judgeHead(head, await keys.check())
    // an activation is told by its attempt, which a head of another codec lists too
    if (rights.activationPending() && (v.kind === 'ok' || v.kind === 'codec')) {
      const row = await records.get([attemptKey(attempt)], version)
      if (!row.ok) return stale()
      const listed = v.head.attempts.includes(attempt), present = row.rows.length === 1
      if (listed && present) return { kind: 'moved', version, rows: rowCount, stages, restarts: restarts(), check: 'attempt' }
      if (listed !== present) return { kind: 'fault', reason: 'damaged', why: `the attempt ${attempt} is ${listed ? 'listed without its row' : 'a row without a listing'}` }
      // neither: activated by another, or an opening that took the attempt over deleted it; this call cannot say
    }
    if (v.kind === 'ok') return { kind: 'already', version }
    return { kind: 'refused', reason: v.kind === 'unsupported' ? 'format' : v.kind, why: v.refusal.message }
  }

  /** `moving`: this call's own rows taken out, or a refusal */
  const clear = async (moving: string): Promise<Step> => {
    const decision = rights.decide()
    if (decision === 'other') return { kind: 'refused', reason: 'moving', why: 'a move is in progress that this call did not stage; once its mover has ended, the cleaner clears it at the version observed' }
    if (decision === 'unsure') return { kind: 'fault', reason: 'unknown', why: 'a move is in progress and an unknown outcome leaves it open whose it is; once its mover has ended, the cleaner clears it at the version observed' }
    await report({ phase: 'clearing', start: starts })
    let version = moving
    for (;;) {
      const page = await records.scan({ from: '-', limit: pageSize }, version)
      if (!page.ok) return stale()
      const del = page.rows.map((r) => r.key), last = !page.more
      const sent = await commit(version, { kind: 'discard', progress: last ? null : clearProgress(move), del })
      rights.discarded(sent.end, last)
      if (sent.end !== 'ok' || last) return AGAIN
      version = sent.version
    }
  }

  /** rules 3 to 5, on the token of the `legacy` head the source was read with */
  const carry = async (legacy: string, source: Source): Promise<Step> => {
    const { text, codec, commitSeq, rows } = source
    const start = starts, firstId = ids, check = await keys.check()
    // the progress with the longest numbers it can have: a stage holds a row at least
    const progressBytes = recordTextBytes(stageProgress(move, 'A'.repeat(43), rows.length, rows.length))
    let planned
    try { planned = await stockPages(rows, keys, (n) => attemptId(move, firstId + n), { bytes: budget - progressBytes, rows: STOCK_PAGE_ROWS - 1 }) } catch (e) {
      if (e instanceof InfraError && e.code === 'store-capacity') return { kind: 'refused', reason: 'capacity', why: e.message }
      throw e
    }
    if (planned === null) return { kind: 'refused', reason: 'capacity', why: 'a row with the progress does not fit a stage' }
    rowCount = rows.length
    rows.length = 0 // their texts stand in the pages now
    const { pages, places } = planned
    const all = pages.length
    ids += all
    const root = await rootOf(places, subtle)
    const { text: headText, head } = logicalHeadOf(codec, commitSeq, [attempt], root, check)

    // 3. stage
    let version = legacy
    await report({ phase: 'writing', start, written: 0, stages: all })
    for (const [i, put] of pages.entries()) {
      const sent = await commit(version, { kind: 'stage', progress: stageProgress(move, root, i + 1, all), put })
      rights.staged(sent.end, i === 0)
      if (sent.end !== 'ok') return AGAIN
      version = sent.version
      stages++
      await report({ phase: 'writing', start, written: i + 1, stages: all })
    }

    // 4. read back under exactly that token
    await report({ phase: 'reading-back', start, written: all, stages: all })
    const back = await readBack(version, pages)
    if (back === null) return stale()
    if (typeof back === 'string') { mismatch = { reason: 'readback', why: `the rows read back differ from the rows staged: ${back}` }; return AGAIN }
    const why = await joins(back, head, text)
    if (why !== null) { mismatch = { reason: 'join', why: `the rows do not give the old value back: ${why}` }; return AGAIN }

    // 5. activate, the rows not written again
    await report({ phase: 'activating', start, written: all, stages: all })
    const act = await commit(version, { kind: 'activate', head: headText, lock: ROWS_LOCK, add: [{ key: attemptKey(attempt), value: '' }] })
    if (act.end === 'unknown') rights.activationUnknown()
    if (act.end !== 'ok') return AGAIN
    return confirmed(act.version, text, check)
  }

  /** rule 4a: every row of the store under `version`; what differs from `pages`; or null once the stock has moved. The
   *  pages are given up as they are read back. */
  const readBack = async (version: string, pages: RecordRow[][]): Promise<RecordRow[] | string | null> => {
    const back: RecordRow[] = []
    let page = pages.shift(), i = 0
    for (;;) {
      const got = await records.scan(back.length === 0 ? { from: '-', limit: pageSize } : { from: '-', after: back[back.length - 1].key, limit: pageSize }, version)
      if (!got.ok) return null
      for (const r of got.rows) {
        const want = page?.[i]
        if (page === undefined || want === undefined) return `a row ${r.key} beyond the rows staged`
        if (r.key !== want.key) return `the row ${r.key} stands where ${want.key} belongs`
        if (r.value !== want.value) return `the row ${r.key} differs from the one staged`
        back.push(r)
        if (++i === page.length) { page = pages.shift(); i = 0 }
      }
      if (!got.more || got.rows.length === 0) break
    }
    return page === undefined ? back : `the row ${page[i].key} is missing`
  }

  /** rule 4b: null, or why the rows do not give `text` */
  const joins = async (back: RecordRow[], head: LogicalHead, text: string): Promise<string | null> => {
    const got = await stateOf(back, head, subtle)
    if (!got.ok) return got.why
    try { admitJoined(got.state) } catch (e) {
      if (e instanceof StateCodecError) return `the joined state is refused (${e.code}): ${e.message}`
      throw e
    }
    return jcs(got.state) === text ? null : 'the joined state has another canonical text'
  }

  /** after an activation that landed: `moved`, checked only where nothing can legitimately have changed */
  const confirmed = async (version: string, text: string, check: string): Promise<End> => {
    const moved = (how: 'text' | 'moved-on'): End => ({ kind: 'moved', version, rows: rowCount, stages, restarts: restarts(), check: how })
    let got
    try { got = await loadLogical(records, check, null, { subtle, pageSize }) } catch { return moved('moved-on') } // a read that failed now says nothing against a commit that landed
    if (got.kind === 'damaged') return { kind: 'fault', reason: 'damaged', why: got.why, cause: got.cause }
    if (got.kind !== 'loaded' || got.version !== version) return moved('moved-on')
    return jcs(got.state) === text ? moved('text') : { kind: 'fault', reason: 'postcondition', why: 'the stock joins to another text than the old value\'s, under the activation\'s own token' }
  }

  /** The head read, and what follows from it alone. The old value is not held past this function: no course names it. */
  const decide = async (): Promise<Course | End> => {
    const top = await readHead()
    const version = top.kind === 'empty' ? '' : top.version
    if (top.kind === 'empty') return { kind: 'refused', reason: 'empty', why: 'an empty stock has nothing to move' }
    if (top.kind === 'records') { const { head } = top; return { go: () => finished(head, version) } }
    if (top.kind === 'moving') return { go: () => clear(version) }
    // legacy: nothing of any move stands, this call's included
    if (mismatch !== null) return { kind: 'fault', ...mismatch }
    if (starts > MOVE_RESTARTS) return { kind: 'busy', restarts: restarts() }
    starts++
    await report({ phase: 'decoding', start: starts })
    const source = sourceOf(top.state, cutOf)
    return 'kind' in source ? source : { go: () => carry(version, source) }
  }

  const run = async (): Promise<End> => {
    try {
      for (let step = 0; step < MOVE_STEPS; step++) {
        const course = await decide()
        const end = 'go' in course ? await course.go() : course
        if (end !== AGAIN) return end
      }
      await readHead()
      return { kind: 'busy', restarts: restarts() }
    } catch (e) {
      if (e instanceof Stop) return e.end
      if (e instanceof RecordStoreError) {
        if (e.code !== 'damaged') return { kind: 'fault', reason: 'failed', why: e.message, cause: e }
        inForce = 'unknown'
        return { kind: 'refused', reason: 'damaged', why: e.message }
      }
      if (e instanceof InfraError && e.code === 'key-provider') return { kind: 'fault', reason: 'crypto', why: e.message, cause: e }
      throw e
    }
  }

  /** the one place a result leaves the call */
  const finish = (end: End): LogicalMoveResult => {
    let e = end
    if (mismatch !== null && e.kind !== 'moved' && e.kind !== 'already' && !(e.kind === 'fault' && e.reason === mismatch.reason)) {
      // what ended the clearing is not what ended the move
      e = { kind: 'fault', reason: mismatch.reason, why: `${mismatch.why}; the clearing after it ended early (${'reason' in e ? `${e.reason}: ${e.why}` : e.kind})`, ...('cause' in e ? { cause: e.cause } : {}) }
    } else if (changed && (e.kind === 'refused' || e.kind === 'already')) {
      const [reason, why] = e.kind === 'already' ? ['already' as const, `the stock was activated by another (${e.version})`] : [e.reason, e.why]
      e = { kind: 'fault', reason, why: `${why}; this call had changed the stock before (rows staged or discarded)`, changed: true }
    }
    const next = e.kind === 'moved' ? 'open-rows' : e.kind === 'busy' ? 'later' : NEXT[e.kind === 'already' ? 'already' : e.reason]
    return { ...e, inForce, next, leftover }
  }

  return finish(await run())
}

/** An answer of the store that ends the call: thrown inside, mapped once at the top. */
class Stop extends Error {
  constructor (readonly end: End) { super('rows-move-logical: stop') }
}
