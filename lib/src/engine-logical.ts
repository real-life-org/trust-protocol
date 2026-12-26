// engine-logical — the engine's state in the LOGICAL rows test format (rows-logical.ts) of a `RecordStore`: a
// persistence behind the seam (engine-persistence.ts) whose commit writes only the rows of the cut that the act
// changed. Private: opened through `createHolderOnRecords` of `./rows` (rows.ts) and the test factories of `./testing`
// (rows-logical-testing.ts). What the format does not do and does not find is said in the head of rows-logical.ts.
//
// The seam, as it is used here:
//   - admit (before, next): `diff(before, next)` (rows-diff.ts) gives the changes and the next snapshot in one walk;
//     then the snapshot is admitted as today's formats admit a next state: the current codec's whole-state
//     validator and the refusal of earlier Type URIs, on the snapshot itself, so no whole-state text is formed; in
//     the memoising form (codec.ts `admitFrozenCanonical`): what the snapshot shares with `before` passed an
//     earlier admission and is not validated again, the verdict is `admitCanonical`'s. Where the cut refuses
//     `next`, `encodeKeeping(next)` runs to throw today's refusal (the codec's error and path); only where the
//     codec would accept what the cut refuses is the CutError thrown.
//     The candidate's `snapshot()` is the diff's state, so the engine's next `before` is the very tree the next
//     diff starts from. An earlier Type URI is refused here, before the write, as `oneValue` refuses it.
//   - prepareWrite: one `write` with the rows put, the stale and deleted rows and the settled attempt rows deleted,
//     the attempt row added and the new head with the root over the rows as they then stand, under the head's token; a request over the port's limits is
//     `store-capacity` before the store is asked anything (rows-logical.ts `logicalWrite`). The keys of new rows are
//     derived here, under the host's row key (rows-key.ts); a row that stands keeps the key it was read at. A new row
//     is an `add`: where a row stands at its key already the commit is refused as damage, never written over it.
//   - read / open: a cold load looks for rows where none may stand, pages through every row, joins them,
//     freezes the result and admits it (the whole-state validator, as a load of the one value does, in the memoising form, so that the first commit
//     after the opening validates only what it changed); a read under the token this opening holds reads the
//     head only.
//     The opening hands the state it admitted, under the token of its load, to the engine's cache, so the first
//     read is a hit; after its own create it hands over nothing, and the first read loads.
//     Every head read is judged by the one rule of rows-logical.ts (`judgeHead`), at `open`, at every read and at
//     settling, and its refusal is thrown as it is, nothing written:
//       `store-damaged`       a broken head; the engine locks
//       `store-unsupported`   a stock of a library this one does not know, a newer one's above all
//       `store-row-key`       a stock written under another row key
//       the codec's refusal   a stock of another codec (`codec-newer`, `codec-unknown`; there is no migration);
//                             settling goes on under it
//     Only damage locks the engine. The other three are no doubt about the stock, and no lock is needed to keep the
//     engine from writing: a write is prepared only on a token whose head was read and found right, a commit on a
//     token the stock has left is a conflict, and the read that follows is refused again, from the head alone. A lock
//     would also answer every later call as damage. This is the way of `codec-newer`, which says the same of the
//     codec: a stock this library is too old for.
//   - settle, the attempts and their ownership: rows-attempts.ts, shared with the rows test format.
//
// Errors as in engine-rows.ts, under the label `logical`; and `key-provider` where WebCrypto fails, for an HMAC of the row
// key or a digest of the tree, at a load and before a commit begins: nothing is written, and the next call goes on.
import { CODEC, admitFrozenCanonical, encodeKeeping } from './codec.js'
import { emptyState } from './state.js'
import type { HolderState } from './state.js'
import { freezeDeep } from './util-freeze.js'
import { InfraError } from './results.js'
import { RECORD_LIMITS } from './record-store.js'
import type { RecordStore } from './record-store.js'
import { CutError } from './rows-cut.js'
import { diff } from './rows-diff.js'
import { PATH_BYTES } from './rows-envelope.js'
import type { Diff } from './rows-diff.js'
import { loadLogical, logicalCreate, logicalHeadAttempts, logicalWrite } from './rows-logical.js'
import type { LogicalBase, LogicalLoad, LogicalWritePrepared } from './rows-logical.js'
import { RowKeys } from './rows-key.js'
import type { RowKeyOptions } from './rows-key.js'
import { AttemptLedger, formatErrors, isDamage } from './rows-attempts.js'
import { OverCapacity } from './engine-persistence.js'
import type { Candidate, Opened, Persistence, PersistenceCtx, PreparedWrite, Stored, Unsettled } from './engine-persistence.js'

export interface LogicalOptions extends RowKeyOptions {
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
  // the diff's state is deep frozen and shares every unchanged subtree with `before`, which an earlier admission
  // (this one, or the cold load's) admitted: only what the act changed is validated again (codec.ts
  // `admitFrozenCanonical`, the same verdict as `admitCanonical`)
  admitFrozenCanonical(d.state)
  return new LogicalCandidate(before, d)
}

/** The admission of a joined state of the current codec (a cold load): frozen, then the codec's checks in their
 *  memoising form, so that the first commit after the opening validates only what it changed. Freezing first is
 *  safe: the joined tree is this library's own (rows-logical.ts `join`), referenced by nothing else; a refused
 *  load throws and the frozen tree is dropped, the engine as it was. The move of a one-value stock admits with it what
 *  it is about to activate (rows-move-logical.ts). */
export const admitJoined = (state: HolderState): Readonly<HolderState> => admitFrozenCanonical(freezeDeep(state))

/** The refusals of a write before the store is called, as the engine's error. */
function refusalOf (p: Exclude<LogicalWritePrepared, { ok: true }>): InfraError {
  if (p.reason === 'taken') return damaged(`a new row's key ${p.key} is one another row stands at`)
  // no smaller commit lists fewer attempts
  if (p.reason === 'attempts') return new InfraError('store-capacity', `logical: the head would list ${p.listed} attempts`)
  return new OverCapacity(p.reason === 'capacity'
    ? `logical: a commit of ${p.bytes} bytes in ${p.rows} rows is over what a record store carries`
    : `logical: the path of a row is over what its envelope carries (${PATH_BYTES} bytes): ${p.path}`)
}

class Logical implements Persistence {
  readonly capacity = Object.freeze({ bytes: RECORD_LIMITS.commitBytes, rows: RECORD_LIMITS.commitRows })
  readonly #records: RecordStore
  readonly #entropy: PersistenceCtx['entropy']
  readonly #ledger: AttemptLedger
  readonly #keys: RowKeys
  readonly #subtle: SubtleCrypto
  /** token, head, row table and tree of the stock as this opening last loaded or wrote it: replaced as one, by a load or
   *  by an own commit that answered `ok`, and dropped as one when an outcome is unknown */
  #base: LogicalBase | null = null

  constructor (records: RecordStore, ctx: PersistenceCtx, options: LogicalOptions) {
    this.#records = records
    this.#entropy = ctx.entropy
    this.#subtle = ctx.subtle
    this.#ledger = new AttemptLedger(ERRORS, options.predecessorEnded === true)
    this.#keys = new RowKeys(options, ctx.subtle)
  }

  /** loadLogical, its throws as `store-read` (but a failing WebCrypto as rows-key.ts and rows-tree.ts say it: the store
   *  was read), `busy` as `store-read`, `damaged` as `store-damaged`, a head that is refused as the refusal it is */
  async #load (known: string | null): Promise<Exclude<LogicalLoad, { kind: 'busy' } | { kind: 'damaged' } | { kind: 'head-refused' }>> {
    const check = await this.#keys.check()
    let got: LogicalLoad
    try { got = await loadLogical(this.#records, check, known, { subtle: this.#subtle }) } catch (e) {
      if (isDamage(e)) throw damaged('the store says the stock is damaged', e)
      if (e instanceof InfraError && e.code === 'key-provider') throw e
      throw unreadable('the stock could not be read', e)
    }
    if (got.kind === 'busy') throw unreadable(`busy: the stock changed under each of ${got.attempts} loads`, got)
    if (got.kind === 'damaged') throw damaged(got.why, got.cause)
    if (got.kind === 'head-refused') throw got.refusal
    return got
  }

  async read (known: string | null): Promise<Stored> {
    const base = this.#base
    const got = await this.#load(known !== null && base !== null && base.version === known ? known : null)
    if (got.kind === 'hit') return { hit: true, version: got.version }
    if (got.kind === 'empty' || got.kind === 'foreign') throw damaged(got.kind === 'empty' ? 'the stock is empty after it was opened' : `the stock is no longer of the logical test format (${got.reason}: ${got.why})`)
    this.#base = { version: got.version, head: got.head, table: got.table, tree: got.tree }
    if (known !== null && got.version === known) return { hit: true, version: got.version }
    const state = got.state
    return { hit: false, version: got.version, admitted: () => admitJoined(state) }
  }

  async open (): Promise<Opened | null> {
    this.#ledger.draw(this.#entropy)
    const first = await this.#load(null)
    if (first.kind === 'loaded') return this.#take(first)
    if (first.kind === 'foreign') throw unreadable(`the logical test format never opens this stock (${first.reason}): ${first.why}`, first)
    if (first.kind !== 'empty') throw damaged('a load without a known token answered a hit')
    // empty: one create with the empty state's rows, its first attempt and the lock
    const id = this.#ledger.nextId()
    const created = await logicalCreate(encodeKeeping(emptyState(CODEC)).decoded(), id, this.#keys)
    if (created === null) throw new TypeError('logical: the empty state does not fit one commit')
    let cause: unknown
    try {
      const res = await this.#records.commit(null, created.change)
      if (res.ok) { this.#base = created.next(res.version); this.#ledger.know(id); return null }
      cause = res
    } catch (e) { cause = e }
    // a conflict, an `exists` or a throw: someone, maybe this call, created it. Read once more and take a stock
    // of this format; whether this create landed or not, its outcome is known from the head
    const again = await this.#load(null)
    if (again.kind !== 'loaded') {
      if (again.kind === 'foreign') throw unreadable(`the logical test format never opens this stock (${again.reason}): ${again.why}`, again)
      throw new InfraError('store-commit', 'logical: could not create the stock', { cause })
    }
    this.#ledger.know(id)
    return this.#take(again)
  }

  /** an existing stock, admitted as a load of the one value is and handed over under the load's token; its attempts
   *  are carried unless taken over */
  #take (got: Extract<LogicalLoad, { kind: 'loaded' }>): Opened {
    const state = admitJoined(got.state)
    this.#ledger.takeOver(got.head.attempts)
    this.#base = { version: got.version, head: got.head, table: got.table, tree: got.tree }
    return { version: got.version, state }
  }

  admit (before: Readonly<HolderState>, next: HolderState): LogicalCandidate { return admitLogical(before, next) }

  async prepareWrite (version: string | null, candidate: LogicalCandidate): Promise<PreparedWrite> {
    const base = this.#base
    if (base === null || version !== base.version) throw new Error('logical: a write on a token this opening did not read')
    const records = this.#records
    const start = this.#ledger.begin(base)
    const next = candidate.diff.state
    // the request first (no store call): a request over capacity is refused before the store is asked anything
    const prepared = await logicalWrite({ base, keys: this.#keys, changes: candidate.diff.changes, codec: next.codec, commitSeq: next.commitSeq, attempt: start.id, settled: start.settled })
    if (!prepared.ok) throw refusalOf(prepared)
    await this.#ledger.checkUnused(records, base, start.id)
    const change = prepared.change
    const commit = records.commit
    return {
      proof: { kind: 'rows', rows: prepared.proof },
      // the adapter's commit begins in the first step of the bound call: nothing before it
      commit: this.#ledger.bind(() => commit.call(records, base.version, change), start, (v) => { this.#base = prepared.next(v) }, () => { this.#base = null }),
    }
  }

  async settle (u: Unsettled): Promise<boolean> {
    return this.#ledger.settle(this.#records, u, logicalHeadAttempts(await this.#keys.check()))
  }
}

/** The options of an opening out of what a caller gave: read once; a missing row key is refused by `RowKeys`. */
export const logicalOptions = (o: LogicalOptions | undefined): LogicalOptions => ({ rowKey: o?.rowKey as CryptoKey, predecessorEnded: o?.predecessorEnded === true })

/** The logical rows test format over `records`. */
export const logicalRows = (records: RecordStore, options: LogicalOptions) => (ctx: PersistenceCtx): Persistence => new Logical(records, ctx, options)
