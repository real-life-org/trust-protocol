// rows-logical — the LOGICAL rows TEST format of a holder state in a `RecordStore` (record-store.ts): one record
// row per row of the cut (rows-cut.ts), so that a commit writes only the rows an act changed (rows-diff.ts).
// Private: in no entry point; engine-logical.ts uses it, opened through `./rows` (rows.ts) and the test factories
// (rows-logical-testing.ts).
//
// A commit over the port's limits is refused, not divided. The engine divides a resume and a tick by the capacity this
// format states (resume-room.ts, tick-room.ts); an act or a document received is one commit or none.
//
// The move of a one-value stock into this format is rows-move-logical.ts.
//
// What this format does NOT do: no reader for a stock of another codec. And no digest over the whole state: it would cost
// the whole text on every commit.
//
// What a load finds. The head carries the root of the tree over the pairs (key, id) of the state rows (rows-tree.ts),
// and a load compares it with the root of the rows that stand, before it joins them. So it finds a row missing, a row
// too many (a deleted one put back, one copied or moved to another key), an older sealing of a row (another id), and a
// head put back beside newer rows. Beside that: a damaged row (a value that is no envelope, a text that is not
// canonical, anything `join` refuses), a row outside the families the head lists, an attempt row that contradicts the
// head's list. It does NOT find, and nothing in the store can tell:
//   - the whole stock as it was at an earlier time, the old head AND its rows: it is a stock this format wrote. To put
//     back the rows that changed since is enough
//   - a stock emptied: it opens as a new one
//   - a row whose text was changed under its id. The tree holds no hash of a text: who can write an envelope is for the
//     store below the port to say, which seals what it keeps
// And a commit does not look at the rows it replaces: a row put back while an engine runs is found at the next load.
//
// Codecs. Rows are cut with the table of the version the head names for `r`, and that table belongs to the codec the
// rows were written at: a codec that changes the set of parts gets a new cut version. This format reads and writes
// the current codec only (`codecRefusal`, the one rule, applied by `judgeHead` before any row is read): a stock of
// a newer codec is refused as `codec-newer`, one of an older codec as `codec-unknown` (this library has no way from
// it), both as the codec's refusals, apart from damage. No device has stored rows, so there is no older stock to
// read. What the first released codec change needs: a reader of the older cut version with its own table, the
// joined state migrated whole (decodeState), cut with the new table, and the difference taken between the two ROW
// SETS (not `diff` of two states: its `before` must be canonical under the current table); built with that change,
// not before.
//
// Rows:
//
//   r/…       one row of the cut: the key derived from its path under the host's row key (rows-key.ts),
//             the value the envelope (rows-envelope.ts): canonical JSON of [path, id], a line break, the row's text
//   a/<id>    an attempt (rows-write.ts, rows-settle.ts), empty, as in the test format
//
// and the head, which the port keeps apart from the rows (a row under the key `head` is a row like any other):
// canonical JSON of
//
//   { attempts, codec, commitSeq, families: { a: { version }, r: { root, version } }, format: 'test-logical-4', keyCheck }
//
// Families. The first segment of a key is its family; the head lists the families the stock holds. An entry names the
// family's version, and the version says how the head binds the family's rows, so that a load can tell that they are
// all there and no other:
//
//   a   version 1: bound by the head's `attempts`: its rows are exactly `a/<id>` for the ids listed (`loadLogical`)
//   r   the version is the cut version (rows-cut.ts CUT_VERSION), one number for the family and the cut. Version 4:
//       bound by `root`, the root of the tree over its rows (rows-tree.ts), required of an empty family too (the root of
//       no rows is a value like any other), so an entry without it is broken. This library
//       knows the version it writes and no other: it never opens a stock without a root, which its next commit would
//       otherwise seal as if its rows had been checked.
//
// Nothing else may stand in the store: a load asks one row in each gap between the ranges of the listed families
// (`gapsOf`), and a hit is damage. A family this library does not know is refused before that, from the head alone.
//
// A family being filled (a rule for a later version; nothing here writes it). A change too large for one commit, such as a
// new cut or codec over every row, is staged into a new family beside `r`: the head lists the new family with a further
// member in its entry that marks it as being filled, while `r` stays in force; its rows are written in as many commits
// as they need; one commit then switches the head (the mark goes, `r` is marked as being cleared); `r` is cleared in
// pages and its entry removed with the last. A library that does not know the family, or the member, refuses the stock
// at every one of these points as `store-unsupported` (`judgeHead`) and writes nothing.
//
// Whether a stock belongs to a single holder or to one device of several (`mode`) is not said in this head: it is left
// to the design of several devices, which adds its member.
//
// `id` is the attempt id of the commit that writes the row, so (key, id) names one written text. It is given where a
// write is prepared and nowhere else: `logicalWrite` (the engine's attempt), `logicalCreate` (its first attempt) and
// `writeLogicalStock` (a writer mark drawn per run, a counter per page). The diff, the candidate and the cut know no id.
//
// The row key and the stock. A key opens nothing: the load takes each path from its envelope, so a stock would load
// under any row key, and a commit under another one would delete nothing and write a second row beside each it
// replaces. Two things exclude that. The head carries `keyCheck`, the check value of the row key the stock is
// written under, judged with every head read (`judgeHead`), before any row and before settling. And a write names a
// row that stands only by the key it was READ at (`RowTable`): only a new row's key is derived, and a change of a
// row the table does not hold is a defect of this library, refused before the store is called (`RowTableError`).
//
// The format name is a test name: no format number is allocated before delivery. The lock handed to `create` is
// the test format's (rows-format.ts ROWS_LOCK). A stock being filled by `writeLogicalStock` carries the head
// `{"format":"test-logical-4-filling"}` until its last page: every reader of this format refuses it (`store-unsupported`).
// The head of the last page carries the root over the rows of all pages.
//
// Loading (`loadLogical`) reads the head and judges it; then, all under the head's token, one row in each gap between
// the families, every `a/` row (held to the head's list) and every `r/` row in pages. It takes each
// path from its envelope (refusing a value that is none, and two rows of one path), compares the root, joins the rows
// (rows-cut.ts `join`, which refuses non-canonical text, unknown tags, contradictions) and checks the head's `codec` and `commitSeq`
// against the joined state. It derives no key and validates nothing with the codec: the caller admits the state.
import { jcs } from './core.js'
import { CODEC, StateCodecError } from './codec.js'
import { platformSubtle } from './crypto.js'
import type { Entropy } from './entropy.js'
import { InfraError } from './results.js'
import type { Dec, HolderState } from './state.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordCommitRequest, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordRow, RecordStore } from './record-store.js'
import { CUT_VERSION, CutError, cut, join } from './rows-cut.js'
import type { Row } from './rows-cut.js'
import type { Change } from './rows-diff.js'
import { PATH_BYTES, RowTable, envelopeOf, readEnvelope } from './rows-envelope.js'
import type { RowPlace } from './rows-envelope.js'
import { LOAD_RESTARTS, ROWS_LOCK, isAttemptId } from './rows-format.js'
import { addressText, isKeyCheck, isRowKey, keyPlaceholder } from './rows-key.js'
import type { RowKeys } from './rows-key.js'
import { RowTree, isTreeRoot } from './rows-tree.js'
import { ATTEMPTS_MAX, attemptFree, attemptId, attemptKey, writerMark } from './rows-write.js'
import type { RowsProof } from './rows-write.js'
import type { HeadAttempts } from './rows-settle.js'
import { turn } from './util-turn.js'

/** The format mark (a test name). */
export const LOGICAL_FORMAT = 'test-logical-4'
/** The head of a stock that `writeLogicalStock` is still filling: an unknown format to every reader. */
export const LOGICAL_FILLING = jcs({ format: 'test-logical-4-filling' })

// ── the families ───────────────────────────────────────────────────────

/** The families this library knows, each with the one version it reads and writes and the members of its entry. */
const FAMILIES = Object.freeze({
  a: { version: 1, members: ['version'] },
  r: { version: CUT_VERSION, members: ['root', 'version'] },
})
/** The entries of the families in a head this library acts on. */
export interface LogicalFamilies {
  readonly a: { readonly version: number }
  /** `root`: the root of the tree over the state rows (rows-tree.ts) */
  readonly r: { readonly version: number, readonly root: string }
}

/** What this library knows of the family `name`, null for one it does not know. */
const familyOf = (name: string): { readonly version: number, readonly members: readonly string[] } | null =>
  (Object.hasOwn(FAMILIES, name) ? FAMILIES[name as keyof typeof FAMILIES] : null)

interface KeyRange { readonly from: string, readonly to?: string }
/** Every key of a family and nothing else: '0' follows '/' in ASCII. */
const rangeOf = (family: string): { readonly from: string, readonly to: string } => ({ from: `${family}/`, to: `${family}0` })
/** The first key of the port's alphabet (record-store.ts): no key sorts before it. */
const FIRST_KEY = '-'

/** The key ranges no listed family covers, in key order: before the first family, between two, after the last.
 *  Together with the families' own ranges they cover every key once. `families` are single letters. */
export function gapsOf (families: readonly string[]): KeyRange[] {
  const gaps: KeyRange[] = []
  let from = FIRST_KEY
  for (const family of [...families].sort()) {
    const own = rangeOf(family)
    gaps.push({ from, to: own.from })
    from = own.to
  }
  return [...gaps, { from }]
}

// ── the head ───────────────────────────────────────────────────────────

export interface LogicalHead {
  readonly format: typeof LOGICAL_FORMAT
  readonly families: LogicalFamilies
  readonly codec: number
  readonly commitSeq: Dec
  readonly attempts: readonly string[]
  /** the check value of the row key the stock is written under (rows-key.ts) */
  readonly keyCheck: string
}

const MEMBERS = ['attempts', 'codec', 'commitSeq', 'families', 'format', 'keyCheck']
const FAMILY = /^[a-z]$/
const DEC = /^(0|[1-9][0-9]{0,17})$/
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const quoted = (x: string): string => JSON.stringify(x.slice(0, 64))

/** The one rule on a stock's codec (see the head of this file): null for the current codec, else the codec's
 *  refusal: `codec-newer` for a newer one, `codec-unknown` for an older one (no reader of its cut). */
export function codecRefusal (codec: number): StateCodecError | null {
  if (codec === CODEC) return null
  if (codec > CODEC) return new StateCodecError('codec-newer', `codec ${codec} is newer than ${CODEC}`)
  return new StateCodecError('codec-unknown', `logical: a stock of codec ${codec}; this format reads codec ${CODEC} only (no reader of an older cut)`)
}

/** What `judgeHead` answers. */
export type HeadVerdict =
  | { readonly kind: 'ok', readonly head: LogicalHead }
  /** the head breaks what every head of this line of formats keeps, or what this format says: `store-damaged` */
  | { readonly kind: 'damaged', readonly refusal: InfraError }
  /** a head this library has no rule for: `store-unsupported`. The version of the family `r` is the one number for
   *  everything a reader of state rows must know: the cut, the derivation of the keys (rows-key.ts), the envelope
   *  (rows-envelope.ts) and the binding by a root (rows-tree.ts). A change of any of them takes the next version. */
  | { readonly kind: 'unsupported', readonly refusal: InfraError }
  /** the stock is written under another row key: `store-row-key` */
  | { readonly kind: 'row-key', readonly refusal: InfraError }
  /** the stock is under this row key and of another codec (`codecRefusal`) */
  | { readonly kind: 'codec', readonly head: LogicalHead, readonly refusal: StateCodecError }

/**
 * The one judgement of a head, for everyone who reads one (opening, reading, settling, the writers), before any row is
 * read. `check`: the check value of the row key the caller holds. It never throws; every verdict but `ok` carries the
 * error the caller answers with. The first point that does not hold is the answer:
 *
 *   1. the text: canonical JSON of an object with a `format`. DAMAGED. Every head of this line of formats keeps this,
 *      whatever its version, so a text that breaks it was written by no library
 *   2. the format name: another one is UNSUPPORTED, an older one of this line too. No other point is judged: what a
 *      member means belongs to the format
 *   3. the list of families: an object of entries, each under one small letter, each an object with a positive whole
 *      `version`. DAMAGED otherwise. Within this format name every later library keeps this form
 *   4. what stands in the head beyond this library: a family it does not know, a version of a family it does not know,
 *      a further member of an entry or of the head. UNSUPPORTED
 *   5. what must stand in it: the families `a` and `r`, the exact members, the root of `r` among them, each in its
 *      form. DAMAGED otherwise
 *   6. the row key: a stock under another key is not this opening's, and nothing more of its head is acted on
 *   7. the codec
 *
 * Why 4 before 5: a later library may also have dropped a family (`r`, once a staged one replaced it), or given a
 * member a form it did not have. Under a head this library does not know in one place, a member it would call broken
 * is not known to be broken, and "damaged" would be a claim about a sound stock. A text that JSON and the canonical
 * form hold together does not gain a member by a defect of the disk. Nothing is lost by it: neither verdict writes.
 * Why 5 and not 4 for a member that is missing, with nothing unknown beside it: no later library drops a member
 * without a sign of itself (another format name, another version, a further member), so nobody wrote that head.
 * Why 6 after 5: a check value is compared only where it is known to mean what this library means by it.
 * Why 6 before 7: the codec concerns only who reads rows. Settling reads none and goes on under another codec
 * (`logicalHeadAttempts`), but never under another row key; so `codec` is said only of a stock whose key was found right.
 */
export function judgeHead (headText: unknown, check: string): HeadVerdict {
  const damaged = (why: string): HeadVerdict => ({ kind: 'damaged', refusal: new InfraError('store-damaged', `logical: the head is malformed: ${why}`) })
  const unsupported = (why: string): HeadVerdict => ({ kind: 'unsupported', refusal: new InfraError('store-unsupported', `logical: this library has no rule for the stock (${why}); nothing was written`) })
  try {
    // 1. the text
    if (typeof headText !== 'string') return damaged('it is no text')
    if (headText.length > RECORD_LIMITS.valueBytes || !(headText as unknown as { isWellFormed(): boolean }).isWellFormed() ||
      recordTextBytes(headText) > RECORD_LIMITS.valueBytes) return damaged('it is no well-formed text within the size of a value')
    let h: unknown
    try { h = JSON.parse(headText) } catch { return damaged('it is no JSON') }
    if (!isObj(h)) return damaged('it is no object')
    if (jcs(h) !== headText) return damaged('it is not in canonical form')
    if (typeof h.format !== 'string') return damaged('format is no text')
    // 2. the format
    if (h.format !== LOGICAL_FORMAT) return unsupported(`the format ${quoted(h.format)}`)
    // 3. the form of the list of families
    if (!isObj(h.families)) return damaged('families is no object')
    const families: Array<readonly [name: string, version: number, entry: Readonly<Record<string, unknown>>]> = []
    for (const [name, entry] of Object.entries(h.families)) {
      if (!FAMILY.test(name)) return damaged(`${quoted(name)} is no name of a family`)
      if (!isObj(entry) || !count(entry.version) || entry.version === 0) return damaged(`the family ${name} has no version`)
      families.push([name, entry.version, entry])
    }
    // 4. what this library does not know
    for (const [name, version, entry] of families) {
      const known = familyOf(name)
      if (known === null || version !== known.version) return unsupported(`the family ${name} of version ${version}`)
      const further = Object.keys(entry).find((m) => !known.members.includes(m))
      if (further !== undefined) return unsupported(`the member ${quoted(further)} of the family ${name}`)
    }
    const further = Object.keys(h).find((m) => !MEMBERS.includes(m))
    if (further !== undefined) return unsupported(`the member ${quoted(further)}`)
    // 5. what must stand in it: every family listed is a known one here, so the names are compared by their number
    if (families.length !== Object.keys(FAMILIES).length) return damaged(`the families are not exactly ${Object.keys(FAMILIES).join(', ')}`)
    const missing = MEMBERS.find((m) => !Object.hasOwn(h, m))
    if (missing !== undefined) return damaged(`the member ${missing} is missing`)
    const root = families.find(([name]) => name === 'r')?.[2].root
    if (!isTreeRoot(root)) return damaged('the family r has no root of its rows')
    if (!count(h.codec)) return damaged('codec is no non-negative safe integer')
    if (typeof h.commitSeq !== 'string' || !DEC.test(h.commitSeq)) return damaged('commitSeq is no canonical decimal text')
    const at = h.attempts
    if (!Array.isArray(at) || at.some((a) => !isAttemptId(a))) return damaged('attempts is no list of key parts')
    if (new Set(at).size !== at.length) return damaged('an attempt stands twice')
    if (!isKeyCheck(h.keyCheck)) return damaged('keyCheck is no check value')
    // 6. the row key
    if (h.keyCheck !== check) return { kind: 'row-key', refusal: new InfraError('store-row-key', 'logical: the stock is written under another row key; nothing was read or written') }
    // 7. the codec
    const known: LogicalFamilies = Object.freeze({ a: Object.freeze({ version: FAMILIES.a.version }), r: Object.freeze({ version: FAMILIES.r.version, root }) })
    const head: LogicalHead = Object.freeze({ format: LOGICAL_FORMAT, families: known, codec: h.codec, commitSeq: h.commitSeq, attempts: Object.freeze([...at as string[]]), keyCheck: h.keyCheck })
    const refusal = codecRefusal(head.codec)
    return refusal === null ? { kind: 'ok', head } : { kind: 'codec', head, refusal }
  } catch {
    return damaged('it could not be read')
  }
}

/** The head text of a stock of the current codec whose state rows have the root `root`, judged as every reader judges
 *  it: a head it would refuse is a TypeError. */
export function logicalHeadOf (codec: number, commitSeq: Dec, attempts: readonly string[], root: string, keyCheck: string): { text: string, head: LogicalHead } {
  const families: LogicalFamilies = { a: { version: FAMILIES.a.version }, r: { version: FAMILIES.r.version, root } }
  const text = jcs({ format: LOGICAL_FORMAT, families, codec, commitSeq, attempts: [...attempts], keyCheck })
  const v = judgeHead(text, keyCheck)
  if (v.kind !== 'ok') throw new TypeError(`logical: the head built would be refused: ${v.refusal.message}`)
  return { text, head: v.head }
}

/** The attempts a head of this format lists, for settling (rows-settle.ts) under the row key with the check value
 *  `check`. A codec is no matter of settling; damage is settling's own, every other refusal is the head's. */
export const logicalHeadAttempts = (check: string): HeadAttempts => (headText) => {
  const v = judgeHead(headText, check)
  if (v.kind === 'ok' || v.kind === 'codec') return { ok: true, attempts: v.head.attempts }
  const why = v.refusal.message
  return v.kind === 'damaged' ? { ok: false, why } : { ok: false, why, refusal: v.refusal }
}

// ── loading ────────────────────────────────────────────────────────────

/** `version`: the token the outcome was found under. Every outcome that says something of a stock has it, so that who
 *  knows a token (rows-move-logical.ts) can tell what was found at it from what was found later. */
export type LogicalLoad =
  | { kind: 'empty' }
  /** the token is the caller's: nothing but the head was read */
  | { kind: 'hit', version: string }
  /** `state`: what the rows say, joined (observably `JSON.parse(jcs(state))`), not validated, not frozen; `table`:
   *  where each of its rows stands; `tree`: the tree over them, its root the head's */
  | { kind: 'loaded', version: string, head: LogicalHead, state: HolderState, table: RowTable, tree: RowTree }
  /** a head this opening does not act on (`judgeHead`): no row was read; the refusal is the caller's answer */
  | { kind: 'head-refused', version: string, refusal: InfraError | StateCodecError }
  /** a stock of the old port, or one being moved: no records stock */
  | { kind: 'foreign', version: string, reason: 'legacy' | 'moving', why: string }
  /** where the store itself rejects a read as damaged (`cause` a RecordStoreError), `version` is the token asked under,
   *  null where the head could not be read: a store says so before it compares the token, so that its damage may be later */
  | { kind: 'damaged', version: string | null, why: string, cause?: unknown }
  | { kind: 'busy', attempts: number }

/** Every row of a range under the token `version`, in pages of `limit`; null once the store has moved past it. */
async function rowsIn (records: RecordStore, range: KeyRange, version: string, limit: number): Promise<RecordRow[] | null> {
  const rows: RecordRow[] = []
  for (;;) {
    const page = await records.scan(rows.length === 0 ? { ...range, limit } : { ...range, after: rows[rows.length - 1].key, limit }, version)
    if (!page.ok) return null
    for (const r of page.rows) rows.push(r)
    if (!page.more || page.rows.length === 0) return rows
  }
}

/**
 * The state the state rows `found` say under `head`: each a row of the format, their root the head's, joined, codec and
 * commitSeq the head's. The one way from rows to a state: a load goes it, and the move of a one-value stock before it
 * activates (rows-move-logical.ts). Not validated by the codec, as a load is not. `pause`: waited for between the steps
 * that go over all rows, by who must not hold the event loop.
 */
export async function stateOf (found: readonly RecordRow[], head: LogicalHead, subtle: SubtleCrypto, pause?: () => Promise<void>): Promise<
  { readonly ok: true, readonly state: HolderState, readonly table: RowTable, readonly tree: RowTree } | { readonly ok: false, readonly why: string, readonly cause?: unknown }> {
  const bad = (why: string, cause?: unknown): { ok: false, why: string, cause?: unknown } => ({ ok: false, why, cause })
  const rows: Row[] = []
  const table = new RowTable()
  const places: RowPlace[] = []
  for (const r of found) {
    if (!isRowKey(r.key)) return bad(`the row ${r.key} stands under no row key`)
    const e = readEnvelope(r.value)
    if (e === null) return bad(`the row ${r.key} holds no envelope`)
    const place: RowPlace = { key: r.key, id: e.id }
    if (!table.add(e.address, place)) return bad(`the row ${r.key} names a path another row names`)
    rows.push(e.row)
    places.push(place)
  }
  await pause?.()
  const tree = await RowTree.of(places, subtle)
  if (tree.root !== head.families.r.root) return bad('the state rows that stand differ from the root in the head: one is missing, too many, or not the one last written')
  let state: HolderState
  try { state = join(rows, head.families.r.version) } catch (e) {
    if (!(e instanceof CutError)) throw e
    return bad(`the rows do not join: ${e.message}`, e)
  }
  if (state.codec !== head.codec) return bad(`the stored codec ${JSON.stringify(state.codec)} differs from the head's ${head.codec}`)
  if (state.commitSeq !== head.commitSeq) return bad(`the stored commitSeq ${JSON.stringify(state.commitSeq)} differs from the head's ${head.commitSeq}`)
  return { ok: true, state, table, tree }
}

/**
 * Load a stock of the format. `check`: the check value of the row key the caller holds (no key is derived here).
 * `known`: the token the caller holds the state of, or null. `failed` and `unknown`
 * of a read are thrown as they are; the store's `damaged` is a result. `subtle` (the platform's by default) hashes the
 * tree; `pageSize` (1 to 500) for tests; `pause` as in `stateOf`.
 */
export async function loadLogical (records: RecordStore, check: string, known: string | null, options?: { subtle?: SubtleCrypto, pageSize?: number, pause?: () => Promise<void> }): Promise<LogicalLoad> {
  const limit = options?.pageSize ?? RECORD_LIMITS.scanLimit
  if (!Number.isInteger(limit) || limit < 1 || limit > RECORD_LIMITS.scanLimit) throw new TypeError('logical: a page size is from 1 to 500')
  /** the token of the head read last; null while a head is read */
  let at: string | null = null
  try {
    attempt: for (let a = 0; a <= LOAD_RESTARTS; a++) {
      at = null
      const top = await records.readHead()
      if (top.kind === 'empty') return { kind: 'empty' }
      const version = at = top.version
      if (top.kind === 'legacy' || top.kind === 'moving') return { kind: 'foreign', version, reason: top.kind, why: `a ${top.kind} stock is never read or touched by the logical test format` }
      const verdict = judgeHead(top.head, check)
      if (verdict.kind !== 'ok') return { kind: 'head-refused', version, refusal: verdict.refusal }
      if (known !== null && known === version) return { kind: 'hit', version }
      const head = verdict.head
      // nothing stands outside the families the head lists
      for (const gap of gapsOf(Object.keys(head.families))) {
        const got = await records.scan({ ...gap, limit: 1 }, version)
        if (!got.ok) continue attempt
        if (got.rows.length > 0) return { kind: 'damaged', version, why: `the row ${got.rows[0].key} stands in no family the head lists` }
      }
      // the attempt rows are the ones the head lists
      const attempts = await rowsIn(records, rangeOf('a'), version, limit)
      if (attempts === null) continue
      const listed = new Set(head.attempts.map(attemptKey))
      for (const r of attempts) if (!listed.delete(r.key)) return { kind: 'damaged', version, why: `the attempt row ${r.key} is not listed in the head` }
      for (const key of listed) return { kind: 'damaged', version, why: `the head lists an attempt without its row ${key}` }
      // the state rows are the ones the head was written over
      const found = await rowsIn(records, rangeOf('r'), version, limit)
      if (found === null) continue
      const got = await stateOf(found, head, options?.subtle ?? platformSubtle(), options?.pause)
      if (!got.ok) return { kind: 'damaged', version, why: got.why, ...(got.cause === undefined ? {} : { cause: got.cause }) }
      const { state, table, tree } = got
      return { kind: 'loaded', version, head, state, table, tree }
    }
    return { kind: 'busy', attempts: LOAD_RESTARTS + 1 }
  } catch (e) {
    if (e instanceof RecordStoreError && e.code === 'damaged') return { kind: 'damaged', version: at, why: e.message, cause: e }
    throw e
  }
}

// ── writing ────────────────────────────────────────────────────────────

/**
 * A change that does not fit the rows that stand: it replaces or deletes a row the table does not hold (`row-unknown`)
 * or adds one the table holds already (`row-known`). A defect of this library, not a state of the store; refused
 * before the store is called.
 */
export class RowTableError extends Error {
  readonly code: 'row-unknown' | 'row-known'
  constructor (code: 'row-unknown' | 'row-known', address: string) {
    super(`logical: ${code === 'row-unknown' ? 'a change of a row that does not stand' : 'a new row where one stands'}: ${short(address)}`)
    this.name = 'RowTableError'
    this.code = code
  }
}

const short = (address: string): string => (address.length > 120 ? `${address.slice(0, 120)}…` : address)

/** What a writer holds from its last load or commit: the stock under one token. The table and the tree say the same
 *  rows; both move on in one place, the `next` of a write prepared here, called once its commit answered `ok`. */
export interface LogicalBase { readonly version: string, readonly head: LogicalHead, readonly table: RowTable, readonly tree: RowTree }

export interface LogicalWriteInput {
  readonly base: LogicalBase
  /** the row key; `base` was read or written under it */
  readonly keys: RowKeys
  /** the diff of the attempt (rows-diff.ts), in `pathText` order */
  readonly changes: readonly Change[]
  /** codec and commitSeq of the next state */
  readonly codec: number
  readonly commitSeq: Dec
  /** a fresh id, not in the base's list; every row put carries it */
  readonly attempt: string
  /** ids of the base's list whose rows go (rows-attempts.ts) */
  readonly settled: readonly string[]
}

export type LogicalWritePrepared =
  | {
    readonly ok: true
    readonly change: RecordChange
    readonly proof: RowsProof
    /** the base of the following write, once the commit answered `ok` with `version`; it takes the table over */
    readonly next: (version: string) => LogicalBase
    readonly bytes: number
    readonly rows: number
    readonly puts: number
    readonly dels: number
  }
  /** over RECORD_LIMITS */
  | { readonly ok: false, readonly reason: 'capacity', readonly bytes: number, readonly rows: number }
  /** the head would list more than ATTEMPTS_MAX attempts */
  | { readonly ok: false, readonly reason: 'attempts', readonly listed: number }
  /** a new row's derived key is one this very commit replaces or deletes for another path: damage (see `logicalWrite`) */
  | { readonly ok: false, readonly reason: 'taken', readonly key: string }
  /** a row whose path is over what an envelope carries (rows-envelope.ts PATH_BYTES) */
  | { readonly ok: false, readonly reason: 'path', readonly path: string }

/**
 * One write on `base`: the rows that stand put, the new rows added, the stale and deleted rows and the settled attempt
 * rows deleted, the attempt row added, the new head. Everything that can refuse the changes comes first, without a
 * wait; then capacity (the request as measured by the port, a key's length standing for a new row's key); then the
 * row key is judged and the keys of the new rows are derived; then the root of the rows as they will stand is formed
 * from the base's tree, and the head with it; then the port's own check of the whole request. Nothing is read from or
 * written to the store, and nothing of the base is changed. A malformed input is a TypeError.
 *
 * A new row is an `add`, never a `put`: a row the table does not know may stand at its derived key (a load does not
 * derive, so it takes a row under another row's key), and a `put` would destroy it and answer `ok`. The store answers
 * `exists` and writes nothing; under the token the table was read at, that is no race but damage, and the engine takes
 * it as such: it locks and retries nothing (rows-attempts.ts `bind`). Where the row in the way is one this commit
 * itself replaces or deletes, no request can be formed: `taken`, the same damage, found before the store is called.
 */
export async function logicalWrite (input: LogicalWriteInput): Promise<LogicalWritePrepared> {
  const { base, keys, changes, codec, commitSeq, attempt } = input
  const { version, table, tree } = base
  const settled = [...input.settled]
  const listed = [...base.head.attempts]
  if (!isAttemptId(attempt)) throw new TypeError('logical: an attempt id is a key part')
  if (!attemptFree(base, attempt)) throw new TypeError(`logical: the attempt ${attempt} is listed already`)
  const settledSet = new Set(settled)
  if (settledSet.size !== settled.length) throw new TypeError('logical: a settled id stands twice')
  for (const id of settled) if (!listed.includes(id)) throw new TypeError(`logical: the settled id ${String(id)} is not in the base's list`)
  const attempts = [...listed.filter((id) => !settledSet.has(id)), attempt]
  if (attempts.length > ATTEMPTS_MAX) return { ok: false, reason: 'attempts', listed: attempts.length }
  // the head without its root yet: the base's stands for it, a text of the same length
  const headWith = (root: string): { text: string, head: LogicalHead } => logicalHeadOf(codec, commitSeq, attempts, root, base.head.keyCheck)
  const draft = headWith(tree.root).text
  // the rows put, each with the key it stands under, or null for a new one
  const rows: Array<{ readonly tag: string, readonly address: string, readonly key: string | null, readonly value: string }> = []
  const gone: string[] = []
  const del: string[] = []
  for (const c of changes) {
    if (c.op === 'put') {
      for (const r of c.rows) {
        const envelope = envelopeOf(r, attempt)
        if (envelope === null) return { ok: false, reason: 'path', path: short(addressText(r)) }
        const { address, value } = envelope
        const place = table.get(address)
        if (c.replaces !== (place !== undefined)) throw new RowTableError(c.replaces ? 'row-unknown' : 'row-known', address)
        rows.push({ tag: r.path.tag, address, key: place?.key ?? null, value })
      }
    }
    for (const a of c.stale) {
      const address = addressText(a)
      const place = table.get(address)
      if (place === undefined) throw new RowTableError('row-unknown', address)
      gone.push(address)
      del.push(place.key)
    }
  }
  const puts = rows.length, dels = del.length
  const goneKeys = [...del]
  for (const id of settled) del.push(attemptKey(id))
  // from here on nothing of the input is read again
  /** The request with the keys of the new rows as `keyOf` gives them, in the order of `rows`, and the head `text`. */
  const requestOf = (keyOf: (i: number) => string, text: string): RecordChange => {
    const put: RecordRow[] = [], add: RecordRow[] = []
    for (const [i, r] of rows.entries()) {
      if (r.key !== null) put.push({ key: r.key, value: r.value })
      else add.push({ key: keyOf(i), value: r.value })
    }
    return { kind: 'write', head: text, put, add: [...add, { key: attemptKey(attempt), value: '' }], del }
  }
  // capacity first: it needs only the length of a key, and a request over it derives none
  const size = recordCommitMeasure(version, requestOf((i) => keyPlaceholder(i), draft))
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return { ok: false, reason: 'capacity', bytes: size.bytes, rows: size.rows }
  // `keys` is the row key of the base: judged where the write is formed, by the one judgement of a head
  const judged = judgeHead(draft, await keys.check())
  if (judged.kind !== 'ok') throw judged.refusal
  const named = new Set([...del, ...rows.flatMap((r) => r.key ?? [])])
  const at: string[] = []
  for (const r of rows) {
    if (r.key === null) {
      const key = await keys.derive(r.tag, r.address)
      if (named.has(key)) return { ok: false, reason: 'taken', key }
      at.push(key)
    } else at.push(r.key)
  }
  const set = rows.map((r, i): readonly [string, RowPlace] => [r.address, { key: at[i], id: attempt }])
  const nextTree = await tree.after({ set: set.map(([, place]) => place), del: goneKeys })
  const { text, head } = headWith(nextTree.root)
  const change = requestOf((i) => at[i], text)
  // another request than the one measured: with the derived keys and the new root
  recordCommitRequest(version, change)
  return {
    ok: true,
    change,
    proof: Object.freeze({ attempt, commitSeq, base: version }),
    next: (v) => { table.apply({ set, gone }); return { version: v, head, table, tree: nextTree } },
    bytes: size.bytes,
    rows: size.rows,
    puts,
    dels,
  }
}

const pathRefusal = (address: string): InfraError => new InfraError('store-capacity', `logical: the path of a row is over what its envelope carries (${PATH_BYTES} bytes): ${short(address)}`)

/**
 * The `create` of a fresh stock holding `state` in one commit, its first attempt added; null where it is over what
 * one commit carries (`writeLogicalStock` pages it). `state` is one the cut accepts.
 */
export async function logicalCreate (state: HolderState, attempt: string, keys: RowKeys): Promise<{ change: RecordChange, next: (version: string) => LogicalBase } | null> {
  const rows = cut(state)
  const table = new RowTable()
  const places: RowPlace[] = []
  const put: RecordRow[] = []
  for (const r of rows) {
    const envelope = envelopeOf(r, attempt)
    if (envelope === null) throw pathRefusal(addressText(r))
    const { address, value } = envelope
    const key = await keys.derive(r.path.tag, address)
    const place: RowPlace = { key, id: attempt }
    table.add(address, place)
    places.push(place)
    put.push({ key, value })
  }
  const tree = await RowTree.of(places, keys.subtle)
  const { text, head } = logicalHeadOf(state.codec, state.commitSeq, [attempt], tree.root, await keys.check())
  const change: RecordChange = { kind: 'create', head: text, lock: ROWS_LOCK, put, add: [{ key: attemptKey(attempt), value: '' }] }
  const size = recordCommitMeasure(null, change)
  // measured, this request has passed every other check of the port (`recordCommitRequest` is the measure and these two)
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return null
  return { change, next: (version) => ({ version, head, table, tree }) }
}

/**
 * The most one page of `writeLogicalStock` carries. Far below what one commit may (RECORD_LIMITS): an act's rows
 * must land together, the rows of a stock being filled need not, for no reader opens it before its last page. So a
 * page is only as large as is cheap, and a large stock is not written in one transaction.
 */
export const STOCK_PAGE_BYTES = 4 * 1024 * 1024
export const STOCK_PAGE_ROWS = 2000

/** What one page may carry of its rows: what stands beside them in its commit is taken off already. */
export interface PageRoom { readonly bytes: number, readonly rows: number }

/**
 * The rows of a whole stock in pages, in key order (by code unit, as the port orders keys): a stock is cheaper for a
 * store that keeps its rows in pages when it is written so (in the cut's order every commit touches pages over the whole
 * key range). Each page as many rows as fit `room`, each row under the id its page's commit has (`idOf`, by the page's
 * number from 0). `places`: where every row stands, for the root. null where a row alone does not fit; a path over what an
 * envelope carries is a `store-capacity`. Nothing of it is written. Each row is let go once it stands in a page, so `rows`
 * may be an iterable that gives its rows up; the event loop turns after each page.
 */
export async function stockPages (rows: Iterable<Row>, keys: RowKeys, idOf: (page: number) => string, room: PageRoom): Promise<{ readonly pages: RecordRow[][], readonly places: RowPlace[] } | null> {
  const keyed: Array<{ readonly key: string, readonly row: Row } | null> = []
  for (const row of rows) keyed.push({ key: await keys.derive(row.path.tag, addressText(row)), row })
  keyed.sort((a, b) => (a!.key < b!.key ? -1 : 1))
  const pages: RecordRow[][] = [[]]
  const places: RowPlace[] = []
  let bytes = 0
  for (let i = 0; i < keyed.length; i++) {
    const { key, row } = keyed[i]!
    keyed[i] = null
    /** the row as page `n` writes it, its place, and its size */
    const onPage = (n: number): { row: RecordRow, place: RowPlace, size: number } => {
      const id = idOf(n)
      const envelope = envelopeOf(row, id)
      if (envelope === null) throw pathRefusal(addressText(row))
      return { row: { key, value: envelope.value }, place: { key, id }, size: recordTextBytes(key) + recordTextBytes(envelope.value) }
    }
    let at = onPage(pages.length - 1)
    const page = pages[pages.length - 1]
    if (page.length > 0 && (page.length + 1 > room.rows || bytes + at.size > room.bytes)) {
      pages.push([])
      bytes = 0
      await turn()
      at = onPage(pages.length - 1)
    }
    if (at.size > room.bytes || room.rows < 1) return null
    pages[pages.length - 1].push(at.row)
    places.push(at.place)
    bytes += at.size
  }
  return { pages, places }
}

/**
 * Write `state` (one the cut accepts) as a stock of the format into an EMPTY record store, in as many commits as
 * pages of STOCK_PAGE_BYTES and STOCK_PAGE_ROWS need: a `create` under the head LOGICAL_FILLING, `write`s of
 * further pages under it, the format's head (no attempt listed) with the last page. The rows of a page carry the id `<mark>.<page>`, the mark
 * drawn from `entropy` for this run. Not a move (rows-move-logical.ts): no `moving` state, no old value; a store that is not empty is
 * refused before anything is written, and a conflict on any page ends with an error (a stock left `filling` is never
 * opened by this format). Returns the token and the number of commits.
 */
export async function writeLogicalStock (records: RecordStore, state: HolderState, keys: RowKeys, entropy: Entropy): Promise<{ version: string, commits: number }> {
  // the one rule on the codec, as a reader applies it: rows of another codec are never written
  const refusal = codecRefusal(state.codec)
  if (refusal !== null) throw refusal
  const check = await keys.check()
  const headWith = (root: string): string => logicalHeadOf(state.codec, state.commitSeq, [], root, check).text
  const mark = writerMark(entropy)
  // pages within STOCK_PAGE_ROWS and STOCK_PAGE_BYTES, the larger of the two heads and the lock counted in every page
  // (a root's length is the same whatever it is)
  const overhead = recordTextBytes(ROWS_LOCK) + Math.max(recordTextBytes(headWith('A'.repeat(43))), recordTextBytes(LOGICAL_FILLING)) + 2
  const written = await stockPages(cut(state), keys, (n) => attemptId(mark, n), { bytes: STOCK_PAGE_BYTES - overhead, rows: STOCK_PAGE_ROWS - 2 })
  if (written === null) throw new TypeError('logical: a row does not fit a page') // a value is far below a page
  const { pages, places } = written
  // the root over the rows of all pages: known before the first is written, said by the head of the last
  const head = headWith((await RowTree.of(places, keys.subtle)).root)
  const top = await records.readHead()
  if (top.kind === 'records') {
    // refused either way; a head that is refused itself is told as every reader tells it
    const v = judgeHead(top.head, check)
    if (v.kind !== 'ok') throw v.refusal
  }
  if (top.kind !== 'empty') throw new Error(`logical: a stock is written into an empty record store only, not a ${top.kind} one`)
  let version: string | null = null
  for (const [i, page] of pages.entries()) {
    const last = i === pages.length - 1
    const change: RecordChange = i === 0
      ? { kind: 'create', head: last ? head : LOGICAL_FILLING, lock: ROWS_LOCK, put: page }
      : { kind: 'write', head: last ? head : LOGICAL_FILLING, put: page }
    recordCommitRequest(version, change)
    const res = await records.commit(version, change)
    if (!res.ok) throw new Error(`logical: page ${i + 1} of ${pages.length} was not written (${res.reason}); the stock is left filling`)
    version = res.version
  }
  return { version: version as string, commits: pages.length }
}
