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
//      does not decode, does not cut or does not fit is `refused` with nothing staged. Of its canonical text only the seal
//      is kept (rows-seal.ts: its length and a SHA-256); where a text is compared below, the seals are.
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
//      stock is then loaded once, and the token the load found something under decides what it says of this activation:
//        at its own token  what stands is what this call activated. The head activated and the text of the old value:
//                          `moved`, `check: 'text'`. Another head or another text: `fault` `postcondition`. Damage of any
//                          kind (a head no reader acts on, a row missing or too many, rows that do not join, no records
//                          stock at all): `fault` `damaged`
//        at a later token  it says nothing of this activation: `moved`, `check: 'moved-on'`, whatever was found. What
//                          an opening would refuse there is told in `next` and `why`, unless the stock has moved on again
//        not known         a load that failed, a WebCrypto that fails, a stock that moved under every load: `moved`,
//                          `moved-on`. A failed read is no damage
//      The store's own `damaged` names no token. The head is read once more: at the activation's token, or at the one the
//      load asked under, it was at that token all the while, for no token comes back; else it is not known.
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
//   8. `failed` of a read or a commit ends the call: `fault`; nothing more is tried, but the head read once for what the
//      result says of the stock.
//
// WHAT A HOST DOES WITH A RESULT. A result says two things, and neither is made from the other:
//
// THE VERDICT on what this call did: `kind`, `reason`, `check`. What this call activated is judged at the activation's own
// token (rule 5), and nothing another writes afterwards changes it.
//
// THE ADVICE on the stock that stands, three members on every result:
//
//   inForce    `old-value`, `rows`, `none` (empty), or `unknown` where the store does not say. With `old-value` a host may
//              open the one value as it always did, whatever else the result says: rows of a move beside it are not read, and
//              the first write through the old port makes them unable to be activated
//   next       `open-rows`: the head is one an opening acts on; `later`: nothing speaks against another call at a later
//              start; `stop`: another call, or an opening of the rows, would be refused on this stock
//   leftover   rows of a move may stand beside the old value: before the next call they have to be cleared, by the cleaner,
//              once their mover has ended
//
// The advice is made from one reading of the head, the last thing the call asks the store (`finish` reads it once more where
// the call ended on anything else), and from what this call found out about the stock at exactly the token of that head
// (`known`): a value that does not decode, is not cut, does not fit or does not join; rows that are damaged or not what
// was activated; a row in the way. So a `stop` always speaks of the token last read. A finding under another token does not
// count, whatever the verdict: the head alone is judged then, and rows damaged under it are the opening's to find. A
// finding on the old value goes along with this call's own stages and discards, which leave the value as it is, and with
// nobody else's commit. Beside rows of a move a value not judged at that token is decoded for it: if it does not decode,
// neither a mover nor the cleaner acts on the stock.
//
// Where the last reading fails, `inForce` is `unknown` and `next` is `later`; after an activation the store confirmed it is
// `rows`, for no change leads back from `records`, and what the confirmation found under the last head it read still counts.
// Where the store says at the last reading that it is damaged: `unknown` and `stop`. What another does after that reading
// no result can say.
//
// `why` is the reason of a `refused` or a `fault`, and on any result what makes `next` a `stop` where that is not said yet.
//
// A call that meets another's move (`refused`, `moving`) decodes the whole old value too, to say `next`: at 40 MB about
// a second, and the memory for it. So a host calls again at a later start, and does not poll with this call.
//
// Progress (`onProgress`) says what has happened and no more: how many stages the store has accepted, of how many, and
// what the call does now. Only the result says `moved`. A fresh start begins the count again, under the next `start`.
// A report may return a promise; the call waits for it before it goes on, so that a display can catch up before a step
// that takes long. What a report throws is dropped: a display is no reason to end a move.
//
// Memory and time. No text over the whole stock is held but the one the head was read with, and that until it is parsed:
// the decoded value goes once it is cut, a row of the cut once it stands in a page, a page once it is read back, the rows
// read back once they are joined. The last page staged is the exception: it stays until the activation, STOCK_PAGE_BYTES at
// the most. The work over the stock is done in pieces, the event loop turning between them
// (util-turn.ts). A write in such a pause is found as any other: it moves the token. What is still one piece is a step of the
// decoding (parse, canonical text, validation), the join and the validation of what it gives.
//
// Bounds: MOVE_RESTARTS fresh starts, then `busy`, found on `legacy`, so nothing of the call is left. MOVE_STEPS head
// readings, then `busy` too, which may leave rows.
//
// Everything a stock can cause ends in a result, and so does a WebCrypto that fails (`crypto`). A programming fault
// (options of the wrong shape) throws, before anything is read.
import { decodeStatePieces, StateCodecError } from './codec.js'
import { jcs } from './core.js'
import { platformSubtle } from './crypto.js'
import { admitJoined } from './engine-logical.js'
import type { Entropy } from './entropy.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordHead, RecordRow, RecordStore } from './record-store.js'
import { InfraError } from './results.js'
import { CutError, cutPieces } from './rows-cut.js'
import type { Row } from './rows-cut.js'
import { ROWS_LOCK } from './rows-format.js'
import { RowKeys } from './rows-key.js'
import type { RowKeyOptions } from './rows-key.js'
import { LOGICAL_FORMAT, STOCK_PAGE_BYTES, STOCK_PAGE_ROWS, judgeHead, loadLogical, logicalHeadOf, stateOf, stockPages } from './rows-logical.js'
import type { LogicalHead, LogicalLoad } from './rows-logical.js'
import { MOVE_RESTARTS, MOVE_STEPS, MoveRights } from './rows-move-rights.js'
import type { Sent } from './rows-move-rights.js'
import { sameSeal, sealOf } from './rows-seal.js'
import type { TextSeal } from './rows-seal.js'
import { rootOf } from './rows-tree.js'
import { attemptId, attemptKey, writerMark } from './rows-write.js'
import type { HolderState } from './state.js'
import { inTurns, turn } from './util-turn.js'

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
  /** the cut whose rows are staged, instead of `cutPieces` */
  readonly cut?: (state: HolderState) => Row[]
}

export type LogicalMoveReason =
  | 'empty' | 'format' | 'row-key' | 'codec' | 'damaged' | 'undecodable' | 'uncuttable' | 'capacity' | 'moving' | 'already'
  | 'failed' | 'crypto' | 'unknown' | 'exists' | 'readback' | 'join' | 'postcondition'

/** The advice on the stock that stands, beside the verdict on what the call did (see the head of this file). */
export interface LogicalMoveOutlook {
  readonly inForce: 'old-value' | 'rows' | 'none' | 'unknown'
  readonly next: 'open-rows' | 'later' | 'stop'
  readonly leftover: boolean
}

type End =
  /** this call's activation landed. `check`: `text`, the stock loaded under the activation's token and joined to the text
   *  of the old value; `attempt`, an `unknown` activation recognised by this call's attempt and its row; `moved-on`, the
   *  stock was no longer at the activation's token when it was looked at, or could not be read: see rule 5. `stages`: the
   *  stages this call wrote in all; `rows`: the state rows of the stock activated */
  | { readonly kind: 'moved', readonly version: string, readonly rows: number, readonly stages: number, readonly restarts: number, readonly check: 'text' | 'attempt' | 'moved-on', readonly why?: string }
  /** the head is one of this format this opening acts on, and not by an activation of this call that it knows of */
  | { readonly kind: 'already', readonly version: string, readonly why?: string }
  /** a stock this call does not move; it changed nothing */
  | { readonly kind: 'refused', readonly reason: 'empty' | 'format' | 'row-key' | 'codec' | 'damaged' | 'undecodable' | 'uncuttable' | 'capacity' | 'moving', readonly why: string }
  /** a bound was met */
  | { readonly kind: 'busy', readonly restarts: number, readonly why?: string }
  /** the call stopped. A reason `refused` has, or `already`: what would have been that result, had this call not changed
   *  the stock before (`changed`) */
  | { readonly kind: 'fault', readonly reason: LogicalMoveReason, readonly why: string, readonly changed?: true, readonly cause?: unknown }

export type LogicalMoveResult = End & LogicalMoveOutlook

/** The progress text of a staged move, in the store: a label for who looks at the stock, not a proof of whose it is. */
const stageProgress = (move: string, root: string, staged: number, stages: number): string =>
  jcs({ format: LOGICAL_FORMAT, move, root, staged, stages })
const clearProgress = (move: string): string => jcs({ clearing: true, format: LOGICAL_FORMAT, move })

/** The old value as the move carries it. */
interface Source { readonly seal: TextSeal, readonly codec: number, readonly commitSeq: string, readonly rows: Row[] }

const undecodable = (e: StateCodecError): string => `the old value does not decode (${e.code}): ${e.message}`

/** The old value decoded and cut; or why it is not moved. `held.raw` is given up as soon as it is read. */
async function sourceOf (held: { raw: unknown }, cutOf: LogicalMoveSeams['cut'], subtle: SubtleCrypto): Promise<Source | Extract<End, { kind: 'refused' }>> {
  try {
    // JSON data, validated, its members in canonical order: what a load of the one value gives
    const state = await inTurns(decodeStatePieces(held))
    const seal = await sealOf(state, subtle)
    const rows = cutOf === undefined ? await inTurns(cutPieces(state)) : cutOf(state)
    return { seal, codec: state.codec, commitSeq: state.commitSeq, rows }
  } catch (e) {
    if (e instanceof StateCodecError) return { kind: 'refused', reason: 'undecodable', why: undecodable(e) }
    if (e instanceof CutError) return { kind: 'refused', reason: 'uncuttable', why: `the old value is not cut into rows: ${e.message}` }
    throw e
  }
}

/** The rows, each given up as it is taken. In no order: `stockPages` sorts them. */
function* taken (rows: Row[]): Generator<Row, void, void> {
  for (let r = rows.pop(); r !== undefined; r = rows.pop()) yield r
}

const EMPTY = 'the stock is empty'
const AGAIN = Symbol('decide from the head')
type Step = typeof AGAIN | End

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
  const cutOf = seams.cut
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('rows-move-logical: onProgress is a function')
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > RECORD_LIMITS.commitBytes) throw new TypeError(`rows-move-logical: pageBytes is from 1 to ${RECORD_LIMITS.commitBytes}`)
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > RECORD_LIMITS.scanLimit) throw new TypeError(`rows-move-logical: pageSize is from 1 to ${RECORD_LIMITS.scanLimit}`)
  const move = writerMark(options.entropy)
  /** the call's one attempt, listed by the head it activates; the stages are numbered on from it */
  const attempt = attemptId(move, 0)
  let ids = 1

  /** a commit of this call was accepted, or may have been */
  let changed = false
  /** an activation of this call was accepted: the rows are in force, whatever comes */
  let landed = false
  /** the head as last read, while the call has gone on to nothing else: what a result is said from. Every step that goes on
   *  gives it up, and with it the old value */
  let last: RecordHead | null = null
  /** what this call found out about the stock at one token, and nothing about any other: the value there decodes, and
   *  `against` is what speaks against another call or an opening, or null. The one thing the advice knows beside the head */
  let known: { readonly version: string, readonly against: string | null } | null = null
  const found = (version: string, against: string | null): void => { known = { version, against } }
  /** a read or a commit the store rejected as damaged, and the tokens at one of which the stock was if it is there still
   *  (no token comes back): a finding only once a head read after it has such a token */
  let rejected: { readonly versions: ReadonlyArray<string | null>, readonly why: string } | null = null
  /** the token the store was last asked under */
  let asked: string | null = null
  const rights = new MoveRights()

  let starts = 0, stages = 0, rowCount = 0
  /** a read-back that did not hold: cleared first, then reported */
  let mismatch: { readonly reason: 'readback' | 'join', readonly why: string } | null = null
  const restarts = (): number => Math.max(0, starts - 1)

  const report = async (progress: LogicalMoveProgress): Promise<void> => {
    if (onProgress === undefined) return
    try { await onProgress(Object.freeze(progress)) } catch { /* a display is no reason to end a move */ }
  }

  /** the store, as every step of this call asks it */
  const store: RecordStore = {
    readHead: async () => {
      const top = await records.readHead()
      if (rejected !== null && top.kind !== 'empty' && rejected.versions.includes(top.version)) found(top.version, rejected.why)
      return top
    },
    get: (names, version) => { asked = version ?? null; return records.get(names, version) },
    scan: (range, version) => { asked = version ?? null; return records.scan(range, version) },
    commit: (expected, change) => { asked = expected; return records.commit(expected, change) },
  }

  /** one commit; nothing but its end is decided here */
  const commit = async (expected: string, change: RecordChange): Promise<Sent> => {
    recordCommitRequest(expected, change) // a malformed or oversized request is this module's fault: thrown before the store
    try {
      const res = await store.commit(expected, change)
      if (res.ok) {
        changed = true
        if (change.kind === 'activate') landed = true
        // a stage or a discard leaves the value as it is, and what is known of it; an activation puts something else in force
        if (change.kind !== 'activate' && known?.version === expected) found(res.version, known.against)
        return { end: 'ok', version: res.version }
      }
      if (res.reason === 'conflict') return { end: 'conflict' }
      const why = `a ${change.kind} met the row ${res.key}`
      found(expected, why)
      throw new Stop({ kind: 'fault', reason: 'exists', why })
    } catch (e) {
      if (!(e instanceof RecordStoreError && e.code === 'unknown')) throw e
      changed = true
      return { end: 'unknown' }
    }
  }

  /** `records` found: by this call's activation (only where one is unknown), by somebody else, or not for this opening */
  const finished = async (head: string, version: string): Promise<Step> => {
    const v = judgeHead(head, await keys.check())
    // an activation is told by its attempt, which a head of another codec lists too
    if (rights.activationPending() && (v.kind === 'ok' || v.kind === 'codec')) {
      const row = await store.get([attemptKey(attempt)], version)
      if (!row.ok) return AGAIN
      const listed = v.head.attempts.includes(attempt), present = row.rows.length === 1
      if (listed && present) return { kind: 'moved', version, rows: rowCount, stages, restarts: restarts(), check: 'attempt' }
      if (listed !== present) {
        const why = `the attempt ${attempt} is ${listed ? 'listed without its row' : 'a row without a listing'}`
        found(version, why)
        return { kind: 'fault', reason: 'damaged', why }
      }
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
    last = null // the old value is not kept through the clearing
    await report({ phase: 'clearing', start: starts })
    let version = moving
    for (;;) {
      const page = await store.scan({ from: '-', limit: pageSize }, version)
      if (!page.ok) return AGAIN
      const del = page.rows.map((r) => r.key), final = !page.more
      const sent = await commit(version, { kind: 'discard', progress: final ? null : clearProgress(move), del })
      rights.discarded(sent.end, final)
      if (sent.end !== 'ok' || final) return AGAIN
      version = sent.version
    }
  }

  /** rules 3 to 5, on the token of the `legacy` head the source was read with */
  const carry = async (legacy: string, source: Source): Promise<Step> => {
    const { seal, codec, commitSeq, rows } = source, size = rows.length
    const start = starts, firstId = ids, check = await keys.check()
    // the progress with the longest numbers it can have: a stage holds a row at least
    const progressBytes = recordTextBytes(stageProgress(move, 'A'.repeat(43), size, size))
    /** no stage was sent: the token is still that of the value */
    const tooLarge = (why: string): End => { found(legacy, why); return { kind: 'refused', reason: 'capacity', why } }
    let planned
    try { planned = await stockPages(taken(rows), keys, (n) => attemptId(move, firstId + n), { bytes: budget - progressBytes, rows: STOCK_PAGE_ROWS - 1 }) } catch (e) {
      if (e instanceof InfraError && e.code === 'store-capacity') return tooLarge(e.message)
      throw e
    }
    if (planned === null) return tooLarge('a row with the progress does not fit a stage')
    rowCount = size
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
    if (back === null) return AGAIN
    if (typeof back === 'string') { mismatch = { reason: 'readback', why: `the rows read back differ from the rows staged: ${back}` }; return AGAIN }
    const why = await joins(back, head, seal)
    if (why !== null) {
      mismatch = { reason: 'join', why: `the rows do not give the old value back: ${why}` }
      found(version, mismatch.why)
      return AGAIN
    }

    // 5. activate, the rows not written again
    await report({ phase: 'activating', start, written: all, stages: all })
    const act = await commit(version, { kind: 'activate', head: headText, lock: ROWS_LOCK, add: [{ key: attemptKey(attempt), value: '' }] })
    if (act.end === 'unknown') rights.activationUnknown()
    if (act.end !== 'ok') return AGAIN
    return confirmed(act.version, headText, seal, check)
  }

  /** rule 4a: every row of the store under `version`; what differs from `pages`; or null once the stock has moved. The
   *  pages are given up as they are read back. */
  const readBack = async (version: string, pages: RecordRow[][]): Promise<RecordRow[] | string | null> => {
    const back: RecordRow[] = []
    let page = pages.shift(), i = 0
    for (;;) {
      const got = await store.scan(back.length === 0 ? { from: '-', limit: pageSize } : { from: '-', after: back[back.length - 1].key, limit: pageSize }, version)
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

  /** rule 4b: null, or why the rows do not give the text of `seal`. The rows are given up once they are joined. */
  const joins = async (back: RecordRow[], head: LogicalHead, seal: TextSeal): Promise<string | null> => {
    const got = await stateOf(back, head, subtle, turn)
    back.length = 0
    if (!got.ok) return got.why
    await turn()
    try { admitJoined(got.state) } catch (e) {
      if (e instanceof StateCodecError) return `the joined state is refused (${e.code}): ${e.message}`
      throw e
    }
    await turn()
    return sameSeal(await sealOf(got.state, subtle), seal) ? null : 'the joined state has another canonical text'
  }

  /** After an activation that landed (rule 5): what a load found, decided by the token it was found under alone. The verdict
   *  is on the activation; what speaks against the stock at the token looked at is noted for the advice, whichever it is. */
  const confirmed = async (version: string, head: string, seal: TextSeal, check: string): Promise<End> => {
    const moved = (how: 'text' | 'moved-on'): End => ({ kind: 'moved', version, rows: rowCount, stages, restarts: restarts(), check: how })
    /** something is wrong at the token `at` */
    const wrong = (at: string, reason: 'damaged' | 'postcondition', why: string, cause?: unknown): End => {
      found(at, why)
      if (at !== version) return moved('moved-on')
      return { kind: 'fault', reason, why: `under the activation's own token: ${why}`, ...(cause === undefined ? {} : { cause }) }
    }
    let got, now
    // a read or a digest that failed now says nothing against a commit that landed
    try {
      got = await loadLogical(store, check, null, { subtle, pageSize, pause: turn })
      if (got.kind === 'loaded' && got.version === version) now = await sealOf(got.state, subtle)
    } catch { return moved('moved-on') }
    switch (got.kind) {
      case 'empty': case 'busy': return moved('moved-on')
      case 'foreign': return got.version === version ? wrong(version, 'damaged', 'the stock is not one of rows') : moved('moved-on')
      case 'head-refused': return wrong(got.version, 'damaged', got.refusal.message, got.refusal)
      case 'damaged': {
        const why = `the rows in force are damaged: ${got.why}`
        let at = got.version
        if (got.cause instanceof RecordStoreError) {
          // the store names no token; the head read after it does
          rejected = { versions: [version, got.version], why }
          at = null
          try { last = await store.readHead() } catch { return moved('moved-on') }
          if (last.kind !== 'empty' && rejected.versions.includes(last.version)) at = last.version
        }
        return at === null ? moved('moved-on') : wrong(at, 'damaged', why, got.cause)
      }
      case 'hit': case 'loaded': break
    }
    if (got.kind !== 'loaded' || now === undefined) return moved('moved-on')
    if (jcs(got.head) !== head) return wrong(version, 'postcondition', 'the stock has another head than the one activated')
    if (!sameSeal(now, seal)) return wrong(version, 'postcondition', 'the stock joins to another text than the old value\'s')
    // the load read this very head under this token
    last = { kind: 'records', version, head }
    return moved('text')
  }

  /** The head read, and what follows from it. */
  const step = async (): Promise<Step> => {
    let top: RecordHead | null = last = await store.readHead()
    rights.headRead(top.kind)
    if (top.kind === 'empty') return { kind: 'refused', reason: 'empty', why: `${EMPTY}: there is nothing to move` }
    if (top.kind === 'records') return finished(top.head, top.version)
    const { version } = top
    if (top.kind === 'moving') { top = null; return clear(version) }
    // legacy: nothing of any move stands, this call's included
    if (mismatch !== null) return { kind: 'fault', ...mismatch }
    if (starts > MOVE_RESTARTS) return { kind: 'busy', restarts: restarts() }
    starts++
    const held = { raw: top.state }
    top = last = null
    known = null
    await report({ phase: 'decoding', start: starts })
    const source = await sourceOf(held, cutOf, subtle)
    found(version, 'kind' in source ? source.why : null)
    return 'kind' in source ? source : carry(version, source)
  }

  const run = async (): Promise<End> => {
    try {
      for (let n = 0; n < MOVE_STEPS; n++) {
        const end = await step()
        if (end !== AGAIN) return end
        last = null // read before the step's own calls: not the last thing asked any more
      }
      return { kind: 'busy', restarts: restarts() }
    } catch (e) {
      last = null
      if (e instanceof Stop) return e.end
      if (e instanceof RecordStoreError) {
        if (e.code !== 'damaged') return { kind: 'fault', reason: 'failed', why: e.message, cause: e }
        rejected = { versions: [asked], why: e.message }
        return { kind: 'refused', reason: 'damaged', why: e.message }
      }
      if (e instanceof InfraError && e.code === 'key-provider') return { kind: 'fault', reason: 'crypto', why: e.message, cause: e }
      throw e
    }
  }

  /** `next` on the stock whose head was read as `now`, and why where it is `stop`. */
  const nextOn = async (now: RecordHead): Promise<{ readonly next: LogicalMoveOutlook['next'], readonly why?: string }> => {
    if (now.kind === 'empty') return { next: 'stop', why: EMPTY }
    const here = known?.version === now.version ? known : null
    if (here !== null && here.against !== null) return { next: 'stop', why: here.against }
    if (now.kind === 'records') {
      try {
        const v = judgeHead(now.head, await keys.check())
        return v.kind === 'ok' ? { next: 'open-rows' } : { next: 'stop', why: v.refusal.message }
      } catch (x) {
        if (x instanceof InfraError) return { next: 'later', why: x.message } // the key gives no check value now: whether the rows open is not known
        throw x
      }
    }
    if (now.kind === 'moving' && here === null) {
      try { await inTurns(decodeStatePieces({ raw: now.state })) } catch (x) {
        if (x instanceof StateCodecError) return { next: 'stop', why: `${undecodable(x)}; beside such a value neither a mover nor the cleaner acts` }
        throw x
      }
    }
    return { next: 'later' }
  }

  /** The advice: from the head last read and `known`, and from nothing the verdict says (see the head of this file). */
  const outlook = async (): Promise<{ readonly told: LogicalMoveOutlook, readonly why?: string }> => {
    let now = last
    if (now === null) {
      try { now = await store.readHead() } catch (x) {
        if (!(x instanceof RecordStoreError)) throw x
        if (x.code === 'damaged') return { told: { inForce: 'unknown', next: 'stop', leftover: !landed }, why: x.message }
        if (!landed) return { told: { inForce: 'unknown', next: 'later', leftover: true } }
        // the rows are in force; `known` is of the last head the confirmation read
        const against = known?.against ?? null
        return against === null ? { told: { inForce: 'rows', next: 'open-rows', leftover: false } } : { told: { inForce: 'rows', next: 'stop', leftover: false }, why: against }
      }
    }
    const { next, why } = await nextOn(now)
    return { told: { inForce: now.kind === 'records' ? 'rows' : now.kind === 'empty' ? 'none' : 'old-value', next, leftover: now.kind === 'moving' }, ...(why === undefined ? {} : { why }) }
  }

  /** the one place a result leaves the call */
  const finish = async (end: End): Promise<LogicalMoveResult> => {
    let e = end
    if (mismatch !== null && e.kind !== 'moved' && e.kind !== 'already' && !(e.kind === 'fault' && e.reason === mismatch.reason)) {
      // what ended the clearing is not what ended the move
      e = { kind: 'fault', reason: mismatch.reason, why: `${mismatch.why}; the clearing after it ended early (${'reason' in e ? `${e.reason}: ${e.why}` : e.kind})`, ...('cause' in e ? { cause: e.cause } : {}) }
    } else if (changed && (e.kind === 'refused' || e.kind === 'already')) {
      const [reason, why] = e.kind === 'already' ? ['already' as const, `the stock was activated by another (${e.version})`] : [e.reason, e.why]
      e = { kind: 'fault', reason, why: `${why}; this call had changed the stock before (rows staged or discarded)`, changed: true }
    }
    const { told, why } = await outlook()
    if (why !== undefined) {
      const said = 'why' in e ? e.why : undefined
      if (said === undefined) e = { ...e, why }
      else if (!said.includes(why)) e = { ...e, why: `${said}; ${why}` }
    }
    return { ...e, ...told }
  }

  return finish(await run())
}

/** An answer of the store that ends the call: thrown inside, mapped once at the top. */
class Stop extends Error {
  constructor (readonly end: End) { super('rows-move-logical: stop') }
}
