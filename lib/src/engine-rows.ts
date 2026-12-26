// engine-rows — the engine's state in the rows TEST format (rows-format.ts) of a `RecordStore`: the second
// implementation of the persistence seam (engine-persistence.ts). Private: reachable only through the test
// factories of testing.ts (rows-testing.ts), over an `InMemoryRecordStore` they create themselves. A real
// stock is never opened with it: the format cuts the canonical text of the whole state into chunks, so a
// state larger than one commit carries (RECORD_LIMITS) cannot be written at all.
//
// What it keeps between calls, all of it keyed by the token it belongs to:
//   - the base: token, chunks and head of the stock as this opening last loaded or wrote it; a write diffs
//     against it (rows-write.ts), and a read under its token reads the head only
//   - the attempts of the opening (rows-attempts.ts, shared with the logical rows test format): the writer
//     mark, the counter, the ids whose outcome it knows and those it took over: the only rows it deletes
//
// Every wait is in `read`, `open`, `prepareWrite` and `settle`; the bound commit starts the adapter's commit
// in its first step and only maps the answer afterwards.
//
// Errors, all InfraError: a read that fails or keeps conflicting is `store-read` (transient, nothing locks); a
// stock that contradicts itself, a head that is no longer this format, an `exists` on a fresh attempt row is
// `store-damaged` (the engine locks); a commit the store confirms as not written is `store-commit`; a request
// over RECORD_LIMITS or over ATTEMPTS_MAX attempts is `store-capacity`, before the store is called; the first is
// `OverCapacity`, since a smaller commit may pass.
import { CODEC, decodeState, encodeKeeping } from './codec.js'
import { emptyState } from './state.js'
import type { HolderState } from './state.js'
import { freezeDeep } from './util-freeze.js'
import { InfraError } from './results.js'
import { recordCommitRequest } from './record-store.js'
import type { RecordChange, RecordStore } from './record-store.js'
import { ROWS_LOCK, chunkKey, chunksOf, headOf, loadRows, parseHead } from './rows-format.js'
import type { RowsLoad } from './rows-format.js'
import { attemptKey, baseOf, prepareRowsWrite } from './rows-write.js'
import type { RowsBase } from './rows-write.js'
import { rowsHeadAttempts } from './rows-settle.js'
import { AttemptLedger, formatErrors, isDamage } from './rows-attempts.js'
import { OverCapacity, Whole } from './engine-persistence.js'
import type { Opened, Persistence, PersistenceCtx, PreparedWrite, Stored, Unsettled } from './engine-persistence.js'

export interface RowsOptions {
  /** the opening knows that the one before it on this stock has ended (the host's exclusive right): the
   *  attempts listed when it opens are taken over and deleted by its first write. Default: carried */
  readonly predecessorEnded?: boolean
}

const ERRORS = formatErrors('rows')
const { damaged, unreadable } = ERRORS

class Rows implements Persistence {
  readonly #records: RecordStore
  readonly #entropy: PersistenceCtx['entropy']
  readonly #subtle: SubtleCrypto
  /** the attempts of this opening and the ownership rule for their rows (rows-attempts.ts, shared) */
  readonly #ledger: AttemptLedger
  #base: RowsBase | null = null

  constructor (records: RecordStore, ctx: PersistenceCtx, options: RowsOptions) {
    this.#records = records
    this.#entropy = ctx.entropy
    this.#subtle = ctx.subtle
    this.#ledger = new AttemptLedger(ERRORS, options.predecessorEnded === true)
  }

  /** loadRows, its throws as `store-read`; `busy` as `store-read` too (transient), `damaged` as `store-damaged` */
  async #load (known: string | null): Promise<Exclude<RowsLoad, { kind: 'busy' } | { kind: 'damaged' }>> {
    let got: RowsLoad
    try { got = await loadRows(this.#records, known, { subtle: this.#subtle }) } catch (e) {
      if (isDamage(e)) throw damaged('the store says the stock is damaged', e)
      throw unreadable('the stock could not be read', e)
    }
    if (got.kind === 'busy') throw unreadable(`busy: the stock changed under each of ${got.attempts} loads`, got)
    if (got.kind === 'damaged') throw damaged(got.why, got.cause)
    return got
  }

  async read (known: string | null): Promise<Stored> {
    // the head only, where this opening holds the chunks of the token the engine knows; else everything
    const base = this.#base
    const got = await this.#load(known !== null && base !== null && base.version === known ? known : null)
    if (got.kind === 'hit') return { hit: true, version: got.version }
    if (got.kind !== 'loaded') throw damaged(got.kind === 'empty' ? 'the stock is empty after it was opened' : `the stock is no longer of the test format (${got.reason}: ${got.why})`)
    // the base is kept before the engine admits the state: a stock whose state does not decode makes every read
    // throw, and a write needs a read that decoded under the same token, so no write is ever made on such a base
    this.#base = baseOf(got)
    if (known !== null && got.version === known) return { hit: true, version: got.version }
    const raw = got.raw
    return { hit: false, version: got.version, admitted: () => freezeDeep(decodeState(raw)) }
  }

  /** Hands over the state of the stock it loaded, under that load's token; after its own create nothing (the
   *  first read loads the stock it created) */
  async open (): Promise<Opened | null> {
    this.#ledger.draw(this.#entropy)
    const first = await this.#load(null)
    if (first.kind === 'loaded') return this.#take(first)
    if (first.kind === 'refused') throw unreadable(`the test format never opens this stock (${first.reason}): ${first.why}`, first)
    if (first.kind !== 'empty') throw damaged('a load without a known token answered a hit')
    // empty: one create with the empty state, its first attempt and the lock
    const encoded = encodeKeeping(emptyState(CODEC))
    const state = encoded.decoded()
    const id = this.#ledger.nextId()
    const chunks = chunksOf(encoded.text)
    const head = await headOf(encoded.text, state.codec, state.commitSeq, [id], this.#subtle)
    const parsed = parseHead(head)
    if (!parsed.ok) throw new TypeError(`rows: the head built would be refused: ${parsed.why}`)
    const change: RecordChange = { kind: 'create', head, lock: ROWS_LOCK, put: chunks.map((value, i) => ({ key: chunkKey(1, i), value })), add: [{ key: attemptKey(id), value: '' }] }
    recordCommitRequest(null, change)
    let cause: unknown
    try {
      const res = await this.#records.commit(null, change)
      if (res.ok) {
        this.#base = Object.freeze({ version: res.version, chunks: Object.freeze(chunks), head: parsed.head })
        this.#ledger.know(id)
        return null
      }
      cause = res
    } catch (e) { cause = e }
    // a conflict, an `exists` or a throw: someone, maybe this call, created it. Read once more and take a stock
    // of this format; whether this create landed or not, its outcome is known from the head
    const again = await this.#load(null)
    if (again.kind !== 'loaded') {
      if (again.kind === 'refused') throw unreadable(`the test format never opens this stock (${again.reason}): ${again.why}`, again)
      throw new InfraError('store-commit', 'rows: could not create the stock', { cause })
    }
    this.#ledger.know(id)
    return this.#take(again)
  }

  /** an existing stock of the format: its state must decode, and is handed over admitted as `read` admits it;
   *  its attempts are carried unless taken over */
  #take (got: Extract<RowsLoad, { kind: 'loaded' }>): Opened {
    const state = freezeDeep(decodeState(got.raw))
    this.#base = baseOf(got)
    this.#ledger.takeOver(got.head.attempts)
    return { version: got.version, state }
  }

  /** the whole next state encoded: this format writes its canonical text in chunks */
  admit (_before: Readonly<HolderState>, next: HolderState): Whole { return new Whole(next) }

  async prepareWrite (version: string | null, candidate: Whole): Promise<PreparedWrite> {
    const { next, encoded } = candidate
    const base = this.#base
    if (base === null || version !== base.version) throw new Error('rows: a write on a token this opening did not read')
    const records = this.#records
    const start = this.#ledger.begin(base)
    // the request first (no store call): a request over capacity is refused before the store is asked anything
    const prepared = await prepareRowsWrite({ records, base, encoded, codec: next.codec, commitSeq: next.commitSeq, attempt: start.id, settled: start.settled, subtle: this.#subtle })
    if (!prepared.ok) {
      // no smaller commit lists fewer attempts
      if (prepared.reason === 'attempts') throw new InfraError('store-capacity', `rows: the head would list ${prepared.listed} attempts`)
      throw new OverCapacity(`rows: a commit of ${prepared.bytes} bytes in ${prepared.rows} rows is over what a record store carries`)
    }
    // then that the fresh id is unused at the base
    await this.#ledger.checkUnused(records, base, start.id)
    return {
      proof: { kind: 'rows', rows: prepared.proof },
      // the adapter's commit begins in the first step of the bound call: nothing before it
      commit: this.#ledger.bind(prepared.call, start, (v) => { this.#base = prepared.next(v) }, () => { this.#base = null }),
    }
  }

  async settle (u: Unsettled): Promise<boolean> {
    return this.#ledger.settle(this.#records, u, rowsHeadAttempts)
  }
}

/** The rows test format over `records` (testing.ts only). */
export const rows = (records: RecordStore, options: RowsOptions = {}) => (ctx: PersistenceCtx): Persistence => new Rows(records, ctx, options)
