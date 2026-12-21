// engine-logical — the engine's state in the LOGICAL rows test format (rows-logical.ts) of a `RecordStore`: a
// persistence behind the seam (engine-persistence.ts) whose commit writes only the rows of the cut that the act
// changed. Private: reachable only through the test factories of testing.ts (rows-logical-testing.ts), over an
// `InMemoryRecordStore` they create themselves. What the format does not do (no tree, no derived keys, no
// envelope, no bounded tick) is said in the head of rows-logical.ts.
//
// The seam, as it is used here:
//   - admit (before, next): `diff(before, next)` (rows-diff.ts) gives the changes and the next snapshot in one walk;
//     then the snapshot is admitted as today's formats admit a next state: the current codec's whole-state
//     validator and the refusal of earlier Type URIs (codec.ts `admitCanonical`), on the snapshot itself, so no
//     whole-state text is formed. Where the cut refuses `next`, `encodeKeeping(next)` runs to throw today's refusal
//     (the codec's error and path); only where the codec would accept what the cut refuses is the CutError thrown.
//     The candidate's `snapshot()` is the diff's state, so the engine's next `before` is the very tree the next
//     diff starts from. Unlike `oneValue` on this branch, an earlier Type URI is refused here, before the write.
//   - prepareWrite: one `write` with the rows put, the stale and deleted rows and the settled attempt rows deleted,
//     the attempt row added and the new head, under the head's token; a request over the port's limits is
//     `store-capacity` before the store is asked anything (rows-logical.ts `logicalWrite`).
//   - read / open: a cold load pages through every row, joins them and admits the result (the whole-state
//     validator, as a load of the one value does); a read under the token this opening holds reads the head only.
//     `open` on a stock of an older codec migrates the joined state whole, admits it, and writes the difference as
//     one migration commit before the engine runs anything; a migration over one commit is refused.
//   - settle, the attempts and their ownership: rows-attempts.ts, shared with the rows test format.
//
// Errors as in engine-rows.ts, under the label `logical`.
import { CODEC, StateCodecError, admitCanonical, decodeState, encodeKeeping } from './codec.js'
import { emptyState } from './state.js'
import type { HolderState } from './state.js'
import { freezeDeep } from './util-freeze.js'
import { InfraError } from './results.js'
import type { RecordStore } from './record-store.js'
import { CutError } from './rows-cut.js'
import { diff } from './rows-diff.js'
import type { Diff } from './rows-diff.js'
import { loadLogical, logicalCreate, logicalHeadAttempts, logicalWrite } from './rows-logical.js'
import type { LogicalBase, LogicalLoad, LogicalWritePrepared } from './rows-logical.js'
import { AttemptLedger, formatErrors, isDamage } from './rows-attempts.js'
import type { Candidate, Persistence, PersistenceCtx, PreparedWrite, Stored, Unsettled } from './engine-persistence.js'

export interface LogicalOptions {
  /** the opening knows that the one before it on this stock has ended: the attempts listed when it opens are
   *  taken over and deleted by its first write. Default: carried */
  readonly predecessorEnded?: boolean
}

const ERRORS = formatErrors('logical')
const { damaged, unreadable } = ERRORS

/** The next state of an attempt, admitted: the diff against the attempt's `before`, its state validated. */
export class LogicalCandidate implements Candidate {
  readonly before: Readonly<HolderState>
  readonly diff: Diff
  constructor (before: Readonly<HolderState>, d: Diff) { this.before = before; this.diff = d }
  /** the diff's state: canonical, deep frozen, the very tree the next diff starts from */
  snapshot (): Readonly<HolderState> { return this.diff.state }
}

/**
 * The admission of a next state (see the head of this file): diff, then the codec's checks on the diff's state.
 * Exported for the measurement and the tests of its refusals.
 */
export function admitLogical (before: Readonly<HolderState>, next: HolderState): LogicalCandidate {
  let d: Diff
  try { d = diff(before, next) } catch (e) {
    // today's refusal of the same state, where the codec has one: its error and path
    if (e instanceof CutError) encodeKeeping(next)
    throw e
  }
  admitCanonical(d.state)
  return new LogicalCandidate(before, d)
}

/** The admission of a joined state of the current codec (a cold load): the codec's checks, then frozen. */
const admitJoined = (state: HolderState): Readonly<HolderState> => freezeDeep(admitCanonical(state))

/** The capacity refusals of a write, as the engine's error. */
function capacityError (p: Exclude<LogicalWritePrepared, { ok: true }>, what: string): InfraError {
  return new InfraError('store-capacity', p.reason === 'capacity'
    ? `logical: ${what} of ${p.bytes} bytes in ${p.rows} rows is over what a record store carries`
    : p.reason === 'attempts' ? `logical: the head would list ${p.listed} attempts` : `logical: the row key of ${p.path} would exceed 240 characters`)
}

class Logical implements Persistence {
  readonly #records: RecordStore
  readonly #entropy: PersistenceCtx['entropy']
  readonly #ledger: AttemptLedger
  /** token and head of the stock as this opening last loaded or wrote it */
  #base: LogicalBase | null = null

  constructor (records: RecordStore, ctx: PersistenceCtx, options: LogicalOptions) {
    this.#records = records
    this.#entropy = ctx.entropy
    this.#ledger = new AttemptLedger(ERRORS, logicalHeadAttempts, options.predecessorEnded === true)
  }

  /** loadLogical, its throws as `store-read`, `busy` as `store-read`, `damaged` as `store-damaged` */
  async #load (known: string | null): Promise<Exclude<LogicalLoad, { kind: 'busy' } | { kind: 'damaged' }>> {
    let got: LogicalLoad
    try { got = await loadLogical(this.#records, known) } catch (e) {
      if (isDamage(e)) throw damaged('the store says the stock is damaged', e)
      throw unreadable('the stock could not be read', e)
    }
    if (got.kind === 'busy') throw unreadable(`busy: the stock changed under each of ${got.attempts} loads`, got)
    if (got.kind === 'damaged') throw damaged(got.why, got.cause)
    return got
  }

  async read (known: string | null): Promise<Stored> {
    const base = this.#base
    const got = await this.#load(known !== null && base !== null && base.version === known ? known : null)
    if (got.kind === 'hit') return { hit: true, version: got.version }
    if (got.kind === 'empty' || got.kind === 'refused') throw damaged(got.kind === 'empty' ? 'the stock is empty after it was opened' : `the stock is no longer of the logical test format (${got.reason}: ${got.why})`)
    // a newer codec is the codec's refusal, as decodeState gives it; an older one is migrated by `open` only
    if (got.kind === 'newer' || got.head.codec > CODEC) throw new StateCodecError('codec-newer', `codec ${got.head.codec} is newer than ${CODEC}`)
    if (got.head.codec < CODEC) throw damaged(`a stock of the older codec ${got.head.codec} appeared after the opening`)
    this.#base = { version: got.version, head: got.head }
    if (known !== null && got.version === known) return { hit: true, version: got.version }
    const state = got.state
    return { hit: false, version: got.version, admitted: () => admitJoined(state) }
  }

  async open (): Promise<void> {
    this.#ledger.draw(this.#entropy)
    const first = await this.#load(null)
    if (first.kind === 'loaded' || first.kind === 'newer') return this.#take(first)
    if (first.kind === 'refused') throw unreadable(`the logical test format never opens this stock (${first.reason}): ${first.why}`, first)
    if (first.kind !== 'empty') throw damaged('a load without a known token answered a hit')
    // empty: one create with the empty state's rows, its first attempt and the lock
    const id = this.#ledger.nextId()
    const created = logicalCreate(encodeKeeping(emptyState(CODEC)).decoded(), id)
    if (created === null) throw new TypeError('logical: the empty state does not fit one commit')
    let cause: unknown
    try {
      const res = await this.#records.commit(null, created.change)
      if (res.ok) { this.#base = { version: res.version, head: created.head }; this.#ledger.know(id); return }
      cause = res
    } catch (e) { cause = e }
    // a conflict, an `exists` or a throw: someone, maybe this call, created it. Read once more and take a stock
    // of this format; whether this create landed or not, its outcome is known from the head
    const again = await this.#load(null)
    if (again.kind !== 'loaded' && again.kind !== 'newer') {
      if (again.kind === 'refused') throw unreadable(`the logical test format never opens this stock (${again.reason}): ${again.why}`, again)
      throw new InfraError('store-commit', 'logical: could not create the stock', { cause })
    }
    this.#ledger.know(id)
    await this.#take(again)
  }

  /** an existing stock: admitted as a load of the one value is (an older codec migrated and written first) */
  async #take (got: Extract<LogicalLoad, { kind: 'loaded' } | { kind: 'newer' }>): Promise<void> {
    if (got.kind === 'newer' || got.head.codec > CODEC) throw new StateCodecError('codec-newer', `codec ${got.head.codec} is newer than ${CODEC}`)
    this.#ledger.takeOver(got.head.attempts)
    this.#base = { version: got.version, head: got.head }
    if (got.head.codec === CODEC) { admitJoined(got.state); return }
    await this.#migrate(got)
  }

  /**
   * An older codec: the joined state migrated whole (decodeState: validate, migrate, validate), and the rows that
   * differ written as one commit before the engine runs anything. Over one commit: refused (`store-capacity`),
   * nothing written; a lost race (conflict, unknown): read again, and take what stands if it is the current codec.
   */
  async #migrate (got: Extract<LogicalLoad, { kind: 'loaded' }>): Promise<void> {
    const migrated = decodeState(got.state)
    const before = freezeDeep(got.state)
    const d = diff(before, migrated)
    admitCanonical(d.state)
    const base = this.#base as LogicalBase
    const start = this.#ledger.begin(base)
    const prepared = logicalWrite({ base, changes: d.changes, codec: CODEC, commitSeq: d.state.commitSeq, attempt: start.id, settled: start.settled })
    if (!prepared.ok) throw capacityError(prepared, `the migration from codec ${got.head.codec}`)
    await this.#ledger.checkUnused(this.#records, base, start.id)
    let cause: unknown
    try {
      await this.#ledger.bind(() => this.#records.commit(base.version, prepared.change), start, (v) => { this.#base = { version: v, head: prepared.head } }, () => { this.#base = null })()
      if (this.#base !== null && this.#base.version !== base.version) return
    } catch (e) { cause = e }
    this.#ledger.know(start.id)
    const again = await this.#load(null)
    if (again.kind !== 'loaded' || again.head.codec !== CODEC) throw new InfraError('store-commit', `logical: could not write the migration from codec ${got.head.codec}`, { cause })
    this.#base = { version: again.version, head: again.head }
    admitJoined(again.state)
  }

  admit (before: Readonly<HolderState>, next: HolderState): LogicalCandidate { return admitLogical(before, next) }

  async prepareWrite (version: string | null, candidate: LogicalCandidate): Promise<PreparedWrite> {
    const base = this.#base
    if (base === null || version !== base.version) throw new Error('logical: a write on a token this opening did not read')
    const records = this.#records
    const start = this.#ledger.begin(base)
    const next = candidate.diff.state
    // the request first (no store call): a request over capacity is refused before the store is asked anything
    const prepared = logicalWrite({ base, changes: candidate.diff.changes, codec: next.codec, commitSeq: next.commitSeq, attempt: start.id, settled: start.settled })
    if (!prepared.ok) throw capacityError(prepared, 'a commit')
    await this.#ledger.checkUnused(records, base, start.id)
    const change = prepared.change
    const commit = records.commit
    return {
      proof: { kind: 'rows', rows: prepared.proof },
      // the adapter's commit begins in the first step of the bound call: nothing before it
      commit: this.#ledger.bind(() => commit.call(records, base.version, change), start, (v) => { this.#base = { version: v, head: prepared.head } }, () => { this.#base = null }),
    }
  }

  async settle (u: Unsettled): Promise<boolean> {
    return this.#ledger.settle(this.#records, u)
  }
}

/** The logical rows test format over `records` (testing.ts only). */
export const logicalRows = (records: RecordStore, options: LogicalOptions = {}) => (ctx: PersistenceCtx): Persistence => new Logical(records, ctx, options)
