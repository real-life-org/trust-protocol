// rows-clear — clearing a move of either row format (rows-move.ts, rows-move-logical.ts) whose mover has ended.
// Private: reachable through `clearMoveToRecords` of `./rows` (rows.ts) and, of `./testing`, `clearMove` (rows-testing.ts),
// on a stock `rowsStock()` made, and `clearMoveOn` (rows-logical-testing.ts), on a record store the caller gives.
//
// One clearing for both formats: it needs nothing of a format. Beside a one-value stock no row stands but those of the
// move in progress (the port has no other way to write one there), so what is cleared is every row, whatever it is; and
// it reads neither a row's value nor the progress, which prove nothing about whose they are.
//
// A token proves continuity from a read to a commit; it says nothing about the time between a caller's decision
// and that read. So the statement "the mover of this move has ended" is bound to the version at which the caller
// observed the `moving` stock (`expectedMovingVersion`), and this call clears that move and nothing else:
//
//   1. `readHead`: the stock must be `moving` at exactly `expectedMovingVersion`; else `refused` (`not-moving`,
//      `stale`), nothing touched. The version is never refreshed under the earlier statement.
//   2. The old value must decode (`decodeState`); else `refused` (`undecodable`), nothing touched: a value that
//      does not decode leaves nothing to move, and another's rows are not cleared for nothing.
//   3. A page of rows is read with that version (`scan`), and discarded against it: the page's keys with a
//      non-empty progress, or with `progress: null` when no row is left after the page. The next page is read and
//      discarded only on the version the previous successful `discard` returned. A successful final discard ends
//      the call at once (`cleared`); the call holds no right over anything after it.
//   4. A `conflict` (of a scan or a discard), `failed` or `unknown` stops the call: nothing is retried, and the
//      result says whether anything may have changed. A conflict breaks the chain: even an innocent old-port
//      write costs the caller a fresh observation and a fresh decision.
//
// So two cleaners on the same version: at most one wins the first page; the loser's next versioned call conflicts
// and it stops, and it can never follow the winner into a later move, whose versions it never received.
//
// `refused` says this call changed nothing (no commit of it was accepted, or may have been): the stock is exactly
// what it was. Every result leaves through one function (`finish`) that turns a `refused` after such a commit
// into a `stopped` with `changed: true`.
//
// `predecessorEnded: true` is required as a literal acknowledgement: the token cannot establish that a mover has
// ended; the caller does, for the stock it observed.
import { decodeState, StateCodecError } from './codec.js'
import { jcs } from './core.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitRequest } from './record-store.js'
import type { RecordChange, RecordStore } from './record-store.js'

export interface ClearOptions {
  /** the version at which the caller observed the `moving` stock (`readHead()`), after its mover ended */
  readonly expectedMovingVersion: string
  /** the caller's acknowledgement that the mover of that observation has ended; must be `true` */
  readonly predecessorEnded: true
  /** rows per scan page, 1 to 500 (the default); smaller for tests */
  readonly pageSize?: number
}

export type ClearResult =
  /** the move observed is gone: the stock is `legacy`, the old value in force */
  | { readonly kind: 'cleared', readonly pages: number }
  /** this call changed nothing: the stock is exactly what it was */
  | { readonly kind: 'refused', readonly reason: 'not-moving' | 'stale' | 'undecodable' | 'damaged', readonly why: string }
  /** the call stopped part way; `changed`: a commit of it was accepted or may have been */
  | { readonly kind: 'stopped', readonly reason: 'conflict' | 'unknown' | 'failed' | 'damaged' | 'not-moving' | 'stale' | 'undecodable', readonly changed: boolean, readonly pages: number, readonly why: string, readonly cause?: unknown }

/** The progress a partial discard leaves: the move is being cleared. */
const CLEARING = jcs({ clearing: true })

/** Clear the move observed at `expectedMovingVersion` (see the header). Never throws for anything the stock can cause. */
export async function clearMoveRows (records: RecordStore, options: ClearOptions): Promise<ClearResult> {
  if (options === null || typeof options !== 'object') throw new TypeError('rows-clear: the options are an object')
  const expected = options.expectedMovingVersion
  const acknowledged = options.predecessorEnded
  const pageSize = options.pageSize ?? RECORD_LIMITS.scanLimit
  if (acknowledged !== true) throw new TypeError('rows-clear: predecessorEnded: true is required: the caller states that the mover of the observed move has ended')
  if (typeof expected !== 'string' || expected === '') throw new TypeError('rows-clear: expectedMovingVersion is the version observed')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > RECORD_LIMITS.scanLimit) throw new TypeError(`rows-clear: pageSize is from 1 to ${RECORD_LIMITS.scanLimit}`)

  /** a commit of this call was accepted, or may have been */
  let changed = false
  let pages = 0

  /** the one place a result leaves the call */
  const finish = (result: ClearResult): ClearResult => {
    if (result.kind !== 'refused' || !changed) return result
    return { kind: 'stopped', reason: result.reason, changed: true, pages, why: `${result.why}; this call had discarded rows before` }
  }
  const stopped = (reason: 'conflict' | 'unknown' | 'failed' | 'damaged', why: string, cause?: unknown): ClearResult =>
    ({ kind: 'stopped', reason, changed, pages, why, ...(cause === undefined ? {} : { cause }) })

  const run = async (): Promise<ClearResult> => {
    try {
      // 1. the observed move, at exactly that version
      const top = await records.readHead()
      if (top.kind !== 'moving') return { kind: 'refused', reason: 'not-moving', why: `the stock is ${top.kind}, not the move observed` }
      if (top.version !== expected) return { kind: 'refused', reason: 'stale', why: 'the stock is no longer at the version observed' }
      // 2. validated before anything is cleared
      try { decodeState(top.state) } catch (e) {
        if (e instanceof StateCodecError) return { kind: 'refused', reason: 'undecodable', why: `the old value does not decode (${e.code}): ${e.message}` }
        throw e
      }
      // 3. page by page, each on the version the previous discard returned
      let version = expected
      for (;;) {
        const page = await records.scan({ from: '-', limit: pageSize }, version)
        if (!page.ok) return changed ? stopped('conflict', 'the stock moved under the clearing') : { kind: 'refused', reason: 'stale', why: 'the stock moved before the first page' }
        const last = !page.more
        const change: RecordChange = last
          ? { kind: 'discard', progress: null, del: page.rows.map((r) => r.key) }
          : { kind: 'discard', progress: CLEARING, del: page.rows.map((r) => r.key) }
        recordCommitRequest(version, change)
        let res
        try { res = await records.commit(version, change) } catch (e) {
          if (e instanceof RecordStoreError && e.code === 'unknown') { changed = true; return stopped('unknown', 'the end of a discard is not known', e) }
          throw e
        }
        if (!res.ok) {
          if (res.reason === 'conflict') return changed ? stopped('conflict', 'the stock moved under the clearing') : { kind: 'refused', reason: 'stale', why: 'the stock moved before the first discard' }
          return stopped('damaged', `a discard met the row ${res.key}`)
        }
        changed = true
        pages++
        if (last) return { kind: 'cleared', pages }
        version = res.version
      }
    } catch (e) {
      if (e instanceof RecordStoreError) {
        if (e.code === 'damaged') return { kind: 'refused', reason: 'damaged', why: e.message }
        return stopped('failed', e.message, e)
      }
      throw e
    }
  }

  return finish(await run())
}
