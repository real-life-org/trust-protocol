// codec — the HolderState storage format (lib Stage 2, note §2.2).
//
// decodeState is the one way in: JSON purity, then the codec version, then
// the pure migration chain vN → vN+1, each step running between two states
// validated by their codec's own validator (hand-written; no schema engine
// in the published library). The validators check shape and a few local
// consistency rules; referential and domain invariants (active heads,
// register monotony, matching revisions) are the engine's (invariants.ts).
// An unknown or higher codec is refused, never read best-effort. Store
// adapters keep bytes or JSON and never migrate themselves. Wire
// versions and the codec are independent; a migration never re-issues
// stored documents, outbound or acks.
//
// Codec 17 keeps every view of the star and the group star once: `trustViews`, per artifact a view under its
// digest (trust/star.ts viewDigest), and a tuple's sender side (`starOut`, `groupStarOut`) names digests alone
// (`snapshotDigest`, and `viewDigest` per in-flight salt), where codec 16 held the view itself at every tuple and
// salt. Beyond the shape, the codec checks that every digest a sender side names is a key of its artifact's views and
// that every key is the digest of its view (viewsStand). An outbox item of a star or a group star that is delivered
// may stand without its `envelope`; every other item has it, and one that is there is read as codec 16 read it.
// MIGRATIONS[16] leaves the outbox as it is (an item delivered under codec 16 keeps its envelope until it leaves),
// moves each view of a codec-16 state under
// the digest stored beside it and refuses a state in which that digest is not the view's. Its fixtures are
// lib/test/fixtures/state-v17*.json (test/fixtures/gen-state-v17.mjs); those of codec 16 are kept as written and
// decode through the migration.
//
// Codec 16 is codec 15 plus the optional `from` of a continuity duty (the probe that goes out once more,
// trust/recognition-begin.ts), and `recognition` made a required field with a phase (trust/recognition-holder.ts):
// `pending`, the start of the register is pending (what an absent field becomes: a state of a version that kept
// none); `active` with the register and the anchors (what a present field meant).
// A stored ack of codec 16 may name the line its document arrived on (`via`, written where reception named one), and the
// duplicates' answers that are due are a list (`due`, each under its number and, where its arrival named one, for
// its own line), which replaces the flag `answerDue` of codec 15.
// MIGRATIONS[15] sets the version and the phase: `off` for a state without the field, `active` for one with it;
// and an ack with `answerDue` gets `due: [{ n: answers }]` in its place. Its fixtures are
// lib/test/fixtures/state-v16*.json (test/fixtures/gen-state-v16.mjs); those of codec 15 are kept as written and
// decode through the migration.
//
// Codec 13 is the format of 0.50.0: codec 12 plus the slice `own`, the
// stock of the person's own devices' records (own/holder.ts): records as
// they came, original envelopes, the acknowledgement facts, and the
// digests of the outbox items adopted before this codec (`legacy`); and
// the event `own.assignment`. Nothing derived from the stock is stored.
// Beyond the shape, the codec checks that the stock reads and names every
// adopted outbox item (ownStockReads). MIGRATIONS[12] sets the version,
// adds the empty stock and names every adopted outbox item of codec 10, 11
// or 12 in `legacy`; the item stays as it is. Its fixtures are
// lib/test/fixtures/state-v13*.json (test/fixtures/gen-state-v13.mjs);
// those of codec 12 are kept as written and decode through the migration.
//
// Codec 12 is codec 11 plus the
// optional `recognition` of the state (the pair register of trust/pair-register.ts and the own anchor of each
// tuple it holds), its form checked closed here (`recognition`). A holder whose state carries it opens the state and keeps the register
// (trust/recognition-holder.ts, trust-protocol#271).
// MIGRATIONS[11] only sets the version. Its fixtures are lib/test/fixtures/state-v12*.json
// (test/fixtures/gen-state-v12.mjs); those of codec 11 are kept as written and decode through the migration.
//
// Codec 11 is the format of 0.49.0: codec 10 plus the optional `petname`
// of a contact and of a shared-connect enactment (the person's own local name, never sent).
// MIGRATIONS[10] only sets the version. Its fixtures are
// lib/test/fixtures/state-v11*.json (test/fixtures/gen-state-v11.mjs);
// those of codec 10 are kept as written and decode through the migration.
//
// Codec 10 is the format of 0.44.0: codec 9 plus the feature `adopted`
// of an outbox item (a document another device of the same person sealed
// and handed out, held here to judge the counterpart's acknowledgement and
// never handed out: one attempt, no retry time, one submitted step, no
// accepted or awaiting-transport step). MIGRATIONS[9] only sets the
// version. Its fixtures are lib/test/fixtures/state-v10*.json
// (test/fixtures/gen-state-v10.mjs); those of codec 9 are kept as written
// and decode through the migration.
//
// Codec 5 is the format of 0.13.0: codec 4 plus the group's authority log
// at stage 1 (access/log.ts), its phase and its open sync requests, and
// the events of joining and leaving.
//
// Codec 4 is the format of 0.10.0: codec 3 (lib 0.6.0; an acknowledgement
// is sent when a service took it, failed, or its retries ended; it may be
// held by the adapter meanwhile, and it carries the duplicates' answers)
// plus the feature `held` of an accepted outbox step and of its
// delivery.status event (Delivery 0.85 RLTP-DEL-6140). MIGRATIONS[3] only
// sets the version, since codec 4 adds optional fields alone. Codecs 1 and 2 (lib 0.4.0, 0.5.0)
// never held the state of a rolled-out app, so they have neither
// validator nor migration: a state of either is codec-unknown, a clean
// cut. The fixtures of codec 4 are lib/test/fixtures/state-v4*.json
// (deterministic runs, test/fixtures/gen-state-v4.mjs, reproduced in npm
// test); those of codec 3, state-v3*.json, are kept as written and decode
// through the migration. The rule: a newer codec is codec-newer, a codec
// without a validator codec-unknown. A later codec that must read this
// one adds its validator, a migration from codec 4, and its own fixture
// with a migration test. A codec-3 state written by lib 0.8 names its
// types without the /spec/ segment of Delivery 0.84; decodeState refuses
// it as codec-type-uri, a clean cut (fixture
// lib/test/fixtures/state-v3-lib-0.8.json).
import { jcs } from './core.js'
import { TASK_NAMESPACE } from './task-uri.js'
import type { Duty, HolderState, KnownDuty, LoginService, OutboxItem, OwnAck, RecognitionState } from './state.js'
import { ANSWERS_DUE_MAX, adoptedStands, envelopeMayBeAbsent, petnameOf } from './state.js'
import { ackFactKey, ownRecordOf, uncheckedVersionOf } from './own/holder.js'
import { OWN_LOG } from './own-log/record.js'
import { serviceViolations } from './login/state.js'
import type { JournaledEvent } from './events.js'
import { pairOf, tuplesOf } from './trust/recognition.js'
import { viewDigest } from './trust/star.js'
import { CUT, FACTS } from './rows-cut.js'
import type { CutPart } from './rows-cut.js'
import { drained } from './util-turn.js'
import type { Pieces } from './util-turn.js'

/** The codec this library writes. */
export const CODEC = 17

/**
 * Migrations keyed by the codec they read: MIGRATIONS[n] maps a valid
 * codec-n state to a codec-(n+1) state. Pure, never async, never keys.
 * 3 → 4 is the version alone: codec 4 only adds optional fields.
 * 4 → 5: a group loses the genesis of the earlier form (a document signed
 * by the founder alone, no Access envelope) and stands as a member's
 * group without a log: its roster stays as the fact it was, and it takes
 * part in no exchange. No rolled-out app held a group at codec 4.
 * 8 → 9: every tuple gets `candidates`, read from its prior-candidate set
 * (candidatesBefore9), and `probeIn.kept: null`: a probe completed before
 * was matched and dropped, and no migration brings it back.
 * 9 → 10 is the version alone: codec 10 only adds an optional field.
 * 10 → 11 is the version alone: codec 11 only adds an optional field.
 * 11 → 12 is the version alone: codec 12 only adds an optional field.
 * 12 → 13 adds the empty stock of the own devices (`own`).
 * 13 → 14 sets the version and gives every pair record of the recognition register `sign`: codec 14 only widens what the stock and the journal may hold.
 * 14 → 15 adds the holder's openings (trust/openings.ts): every tuple held gets a number, and a stretch that is
 * open where it leads; the candidates a tuple keeps stay as the list they are.
 * 15 → 16 sets the version and gives `recognition` its phase: absent becomes `off`, present becomes `active` with the
 * same register and anchors, and turns a stored ack's `answerDue` into `due: [{ n: answers }]` (codec 16 also adds
 * the optional `from` of a continuity duty and the optional `via` of a stored ack).
 * 16 → 17 moves the views of the star and the group star out of the tuples: each stands once in `trustViews`
 * under its digest, and a sender side keeps the digests (viewsOf16). The outbox stays as it is: codec 17 lets a
 * delivered star or group star stand without its envelope, and trims none that has it.
 */
export const MIGRATIONS: Readonly<Record<number, (state: any) => any>> = Object.freeze({
  3: (state: any) => ({ ...state, codec: 4 }),
  4: (state: any) => ({
    ...state,
    codec: 5,
    groups: Object.fromEntries(Object.entries(state.groups as Record<string, any>).map(([id, g]) => {
      const { genesis: _probe, ...rest } = g
      return [id, { ...rest, phase: 'member', syncs: {} }]
    })),
  }),
  // codec 6 (shared-connect on the holder): the shared-connect enactments slice, empty on a migrated state
  5: (state: any) => ({ ...state, codec: 6, sharedConnect: { enactments: {} } }),
  // codec 7 (lib 0.28.0): the logins slice, empty on a migrated state
  6: (state: any) => ({ ...state, codec: 7, logins: { services: {} } }),
  // codec 8 (lib 0.42.0): an encounter record may carry `outAcked`; the version alone
  7: (state: any) => ({ ...state, codec: 8 }),
  // codec 10 (lib 0.44.0): an outbox item may be `adopted` (sealed and sent by another device of the person); the version alone
  9: (state: any) => ({ ...state, codec: 10 }),
  // codec 11: a contact and a shared-connect enactment may carry `petname`, the person's local name; the version alone
  10: (state: any) => ({ ...state, codec: 11 }),
  // codec 12: the state may carry `recognition`, the pair register; the version alone
  11: (state: any) => ({ ...state, codec: 12 }),
  // codec 13: the stock of the own devices' records, empty on a migrated state. An adopted outbox
  // item of codec 10, 11 or 12 stays as it is and is named in `legacy`: no record is ever matched to it
  12: (state: any) => ({
    ...state,
    codec: 13,
    own: { records: {}, envelopes: {}, acks: {}, legacy: Object.entries(state.outbox as Record<string, any>).filter(([, it]) => it.adopted === true).map(([d]) => d).sort() },
  }),
  // codec 14: the stock may hold records of x-own-log/0.2 under their ids, and the journal the
  // event own.assignment by device and act; the version alone. What a codec-13 stock holds
  // unchecked stays unchecked: the next own.take reads it (own/holder.ts)
  // a pair record of the recognition register gains `sign`, null: no sign of life was taken before
  13: (state: any) => ({
    ...state,
    codec: 14,
    ...(state.recognition === undefined ? {} : { recognition: { ...state.recognition, register: { ...state.recognition.register, pairs: Object.fromEntries(Object.entries(state.recognition.register.pairs as Record<string, any>).map(([p, r]) => [p, { ...r, sign: null }])) } } }),
  }),
  // codec 15: the holder's openings. A tuple found here was opened before them: it keeps its candidates as the
  // list it has, gets a number (in the order of the labels: the order says nothing about when it was opened), and
  // its stretch says what it is now, so that a tuple opened later reads it right
  14: (state: any) => {
    const tuples = Object.values(state.relationships as Record<string, any>).flatMap((r) => r.tuples as any[]).sort((a, b) => (a.ownPairLabel < b.ownPairLabel ? -1 : a.ownPairLabel > b.ownPairLabel ? 1 : 0))
    const led: Record<string, number[]> = {}
    tuples.forEach((t, i) => { Object.defineProperty(led, t.ownPairLabel, { value: t.deactivated ? [i + 1, i + 1] : [i + 1], enumerable: true, writable: true, configurable: true }) })
    return { ...state, codec: 15, openings: { count: tuples.length, led } }
  },
  // codec 16: a continuity duty may carry `from`, the first sequence of a probe that goes out once more; and
  // `recognition` is required and carries its phase: on a state without the register the start is pending (the
  // resume makes it, trust/recognition-begin.ts), one with it keeps the register (active); a stored ack's one answer due (`answerDue`, under the number `answers`)
  // becomes the list of the answers due (`due`)
  15: (state: any) => ({
    ...state,
    codec: 16,
    recognition: state.recognition === undefined ? { phase: 'pending' } : { phase: 'active', register: state.recognition.register, anchors: state.recognition.anchors },
    effects: dueOf15(state.effects),
  }),
  // codec 17: a view of the star or the group star stands once, under its digest
  16: (state: any) => viewsOf16(state),
  // codec 9 (lib 0.43.0): a tuple keeps its candidates as opened and the counterpart's completed probe
  8: (state: any) => {
    // the labels of the held tuples by counterpart anchor, built once
    const held = new Map<string, string[]>()
    for (const r of Object.values(state.relationships as Record<string, any>)) {
      for (const t of r.tuples) held.set(t.counterpartAnchor, [...(held.get(t.counterpartAnchor) ?? []), t.ownPairLabel])
    }
    return {
      ...state,
      codec: 9,
      relationships: Object.fromEntries(Object.entries(state.relationships as Record<string, any>).map(([id, r]) => [id, {
        ...r, tuples: r.tuples.map((t: any) => ({ ...t, candidates: candidatesBefore9(t, held), probeIn: { ...t.probeIn, kept: null } })),
      }])),
    }
  },
})

/** A codec-16 state as codec 17 keeps it (MIGRATIONS[16]): every view a sender side holds (its baseline, its
 *  in-flight deliveries) stands once in `trustViews` under the digest stored beside it, and the sender side keeps
 *  the digest. A digest that is not the digest of its view is refused: under it the view could not be told from
 *  another one. The digest of a text is formed once, however many tuples hold the view. */
function viewsOf16 (state: any): any {
  const digests = new Map<string, string>()
  const digestOf = (view: unknown[]): string => {
    const text = jcs(view)
    let d = digests.get(text)
    if (d === undefined) digests.set(text, (d = viewDigest(view)))
    return d
  }
  const trustViews: Record<'star' | 'groupStar', Record<string, unknown[]>> = { star: {}, groupStar: {} }
  const move = (kind: 'star' | 'groupStar', view: unknown[], stored: string, path: string): void => {
    if (digestOf(view) !== stored) fail(path, 'the stored digest is not the digest of the view')
    // (a digest, so an ordinary key)
    if (!Object.hasOwn(trustViews[kind], stored)) trustViews[kind][stored] = view
  }
  const out = (kind: 'star' | 'groupStar', o: any, path: string): any => {
    const { snapshot, ...rest } = o
    if (snapshot !== null) move(kind, snapshot, o.snapshotDigest, `${path}.snapshotDigest`)
    const inflight = Object.fromEntries(Object.entries(o.inflight as Record<string, any>).map(([salt, f]) => {
      move(kind, f.view, f.viewDigest, `${path}.inflight.${salt}.viewDigest`)
      const { view: _view, ...kept } = f
      return [salt, kept]
    }))
    return { ...rest, inflight }
  }
  const relationships = Object.fromEntries(Object.entries(state.relationships as Record<string, any>).map(([id, r]) => [id, {
    ...r,
    tuples: (r.tuples as any[]).map((t, i) => ({
      ...t,
      starOut: out('star', t.starOut, `$.relationships.${id}.tuples[${i}].starOut`),
      groupStarOut: out('groupStar', t.groupStarOut, `$.relationships.${id}.tuples[${i}].groupStarOut`),
    })),
  }]))
  return { ...state, codec: 17, relationships, trustViews }
}

/** The effects of a codec-15 state with every stored ack's `answerDue` turned into `due` (MIGRATIONS[15]): the
 *  same object where no ack has one; a digest is set as an own data property, whatever its name. */
function dueOf15 (effects: Record<string, any>): Record<string, any> {
  let out = effects
  for (const [d, e] of Object.entries(effects)) {
    if (e.ack === null || e.ack.answerDue === undefined) continue
    if (out === effects) out = { ...effects }
    const { answerDue: _d, ...ack } = e.ack
    Object.defineProperty(out, d, { value: { ...e, ack: { ...ack, due: [{ n: e.ack.answers }] } }, enumerable: true, writable: true, configurable: true })
  }
  return out
}

/**
 * The candidates of a tuple opened before codec 9, read from what is left
 * of them: every tuple its prior-candidate set names today, and every held
 * tuple whose counterpart anchor an entry of that set says it replaced
 * (`replaces`, spec follow-up 17). A rule of this migration, not the set as
 * it was opened: the substitution put a chain's head in the place of the
 * prior it took, so the head is named here also where the tuple was opened
 * before the head existed; and a replaced prior no longer held is not
 * named. The anchor is looked up among all held tuples, whose ever they
 * are: a candidate admits a pair for verification and proves nothing, so
 * a tuple named here by a coincidence of anchors is a pair no mapping
 * verifies. A tuple never names itself. Sorted, each once.
 */
function candidatesBefore9 (t: any, held: ReadonlyMap<string, readonly string[]>): string[] {
  const out = new Set<string>()
  for (const pc of t.priorCandidates) {
    out.add(pc.ownPairLabel)
    for (const anchor of pc.replaces ?? []) for (const label of held.get(anchor) ?? []) out.add(label)
  }
  out.delete(t.ownPairLabel)
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/** A codec's structural validator: throws StateCodecError('shape') or returns. */
export type StateValidator = (raw: unknown) => void

/** One codec chain: the target codec, its migrations and a validator for
 *  every codec from the oldest readable one up to the target. */
export interface CodecChain {
  codec: number
  migrations: Readonly<Record<number, (state: any) => any>>
  validators: Readonly<Record<number, StateValidator>>
}

export type StateCodecErrorCode = 'not-json' | 'codec-unknown' | 'codec-newer' | 'shape' | 'codec-type-uri'

/** A stored state the library will not load (or a state it will not write). */
export class StateCodecError extends Error {
  readonly code: StateCodecErrorCode
  /** JSON path of the offending value, for 'shape' */
  readonly path?: string
  constructor (code: StateCodecErrorCode, message: string, path?: string) {
    super(path === undefined ? `${code}: ${message}` : `${code} at ${path}: ${message}`)
    this.name = 'StateCodecError'
    this.code = code
    if (path !== undefined) this.path = path
  }
}

// ── the validator kit ──────────────────────────────────────────────────
type V = (x: unknown, path: string) => void

const fail = (path: string, msg: string): never => { throw new StateCodecError('shape', msg, path) }
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)

// ── admission by identity ──────────────────────────────────────────────
// An object that already passed a validator as part of a deep-frozen tree is not validated again by that
// validator (`admitFrozenCanonical`). Sound because every validator here is a pure function of the value it is
// given (its `path` only names the place in an error) and a frozen object cannot change; so a skipped subtree
// is one that would pass, and the first violation in traversal order stays the one reported. The memo is kept
// per validator closure: the same object under another validator proves nothing.
//
// Granularity, from the cut (rows-cut.ts `CUT`), where the diff (rows-diff.ts) shares objects with the snapshot
// before: the wrappers on the way to a row, every map (and the inner maps of a map of maps), and every logical
// entry (an entry of a map, a value part), a list cut by its elements and the facts of recognition being one entry
// each here. Nothing inside an entry is recorded or looked up: an unchanged entry costs one lookup and a changed one
// is validated whole. That keeps the memo at about one object per row of the cut. A container combinator (`obj`, `rec`, `arr`) visits each child through
// `visit`, which carries the position in this tree in `position` while a memoising admission runs (null
// otherwise, and below an entry).

/** A position in the cut's tree: the wrapper's members by name, or any key of a map. A leaf has neither. */
interface MemoNode { readonly members?: ReadonlyMap<string, MemoNode>, readonly any?: MemoNode }
const MEMO_LEAF: MemoNode = Object.freeze({})
const MEMO_ROOT: MemoNode = (() => {
  const nodeOf = (p: CutPart): MemoNode => p.kind === 'map' ? { any: MEMO_LEAF } : p.kind === 'map2' ? { any: { any: MEMO_LEAF } } : MEMO_LEAF
  const build = (at: readonly string[]): MemoNode => {
    const members = new Map<string, MemoNode>()
    for (const p of CUT) {
      if (p.at.length <= at.length || !at.every((k, i) => p.at[i] === k)) continue
      const name = p.at[at.length]
      if (!members.has(name)) members.set(name, p.at.length === at.length + 1 ? nodeOf(p) : [...at, name].join('.') === FACTS ? MEMO_LEAF : build([...at, name]))
    }
    return { members }
  }
  return build([])
})()

/** per validator, the frozen objects that passed it inside a memoising admission */
const PASSED = new WeakMap<V, WeakSet<object>>()
/** the position of the value being validated, while a memoising admission runs; null otherwise */
let position: MemoNode | null = null

/** the objects at a position found deep frozen: a container's check stops at them */
const FROZEN_DEEP = new WeakSet<object>()
/** `e` and everything below it is frozen, so nothing of it can change after it passed. The trees are JSON data
 *  (own enumerable string keys alone). Each object below is looked at once per check; what was found deep frozen
 *  at a position is remembered, so the check of a map costs one lookup per entry that passed before. */
function frozenDeep (e: object, top = true): boolean {
  if (FROZEN_DEEP.has(e)) return true
  if (!Object.isFrozen(e)) return false
  for (const k of Object.keys(e)) {
    const c = (e as Record<string, unknown>)[k]
    if (c !== null && typeof c === 'object' && !frozenDeep(c, false)) return false
  }
  if (top) FROZEN_DEEP.add(e)
  return true
}

/** Internal, for the tests of the cost (admit-what-changed.test.mjs): `runs` counts the child validations the
 *  container combinators ran, `hits` those a memoising admission skipped because the object had passed. */
export const admitTally = { runs: 0, hits: 0 }

/** Validate the child `e` (at `key` of its container) with `v`: looked up and recorded where the position says. */
function visit (v: V, e: unknown, key: string, p: string): void {
  const at = position
  if (at === null) { admitTally.runs++; v(e, p); return }
  const next = at.any ?? at.members?.get(key) ?? null
  if (next === null || e === null || typeof e !== 'object') {
    position = null
    admitTally.runs++
    try { v(e, p) } finally { position = at }
    return
  }
  const seen = PASSED.get(v)
  if (seen !== undefined && seen.has(e)) { admitTally.hits++; return }
  position = next
  admitTally.runs++
  try { v(e, p) } finally { position = at }
  // reached only when `v` returned: recorded after it passed, and only what cannot change, at any depth (a
  // frozen entry over an object that is not frozen could change after it passed)
  if (frozenDeep(e)) {
    if (seen === undefined) PASSED.set(v, new WeakSet([e]))
    else seen.add(e)
  }
}

/** A check over two slices, run at most once per pair of frozen slice objects inside memoising admissions. */
function oncePerPair (memo: WeakMap<object, WeakSet<object>> | null, a: unknown, b: unknown, check: () => void): void {
  const pair = memo !== null && a !== null && typeof a === 'object' && b !== null && typeof b === 'object' && frozenDeep(a) && frozenDeep(b)
  if (pair && memo.get(a)?.has(b) === true) { admitTally.hits++; return }
  check()
  if (pair) {
    const seen = memo.get(a)
    if (seen === undefined) memo.set(a, new WeakSet([b]))
    else seen.add(b)
  }
}

/** A check over one slice, run at most once per frozen slice object inside memoising admissions. */
function oncePer (memo: WeakSet<object> | null, a: unknown, check: () => void): void {
  const one = memo !== null && a !== null && typeof a === 'object' && frozenDeep(a)
  if (one && memo.has(a)) { admitTally.hits++; return }
  check()
  if (one) memo.add(a)
}

const str: V = (x, p) => { if (typeof x !== 'string') fail(p, 'string expected') }
const bool: V = (x, p) => { if (typeof x !== 'boolean') fail(p, 'boolean expected') }
const json: V = () => {}                                     // JSON purity is checked once, up front
const dec: V = (x, p) => { if (typeof x !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(x)) fail(p, 'canonical decimal string expected') }
const millis: V = (x, p) => { if (!Number.isSafeInteger(x) || (x as number) < 0) fail(p, 'non-negative integer milliseconds expected') }
const natural: V = (x, p) => { if (!Number.isSafeInteger(x) || (x as number) < 0) fail(p, 'non-negative integer expected') }
const positive: V = (x, p) => { if (!Number.isSafeInteger(x) || (x as number) < 1) fail(p, 'positive integer expected') }
const lit = (...vals: unknown[]): V => (x, p) => { if (!vals.includes(x)) fail(p, 'one of ' + vals.map((v) => JSON.stringify(v)).join(', ') + ' expected') }
const nullable = (v: V): V => (x, p) => { if (x !== null) v(x, p) }
const arr = (v: V): V => (x, p) => {
  if (!Array.isArray(x)) fail(p, 'array expected')
  ;(x as unknown[]).forEach((e, i) => visit(v, e, String(i), `${p}[${i}]`))
}
/** an array used as a set: no duplicates */
const set = (v: V): V => (x, p) => {
  arr(v)(x, p)
  if (new Set((x as unknown[]).map((e) => jcs(e))).size !== (x as unknown[]).length) fail(p, 'duplicate set element')
}
const rec = (v: V): V => (x, p) => {
  if (!isObj(x)) fail(p, 'object expected')
  for (const [k, e] of Object.entries(x as Record<string, unknown>)) visit(v, e, k, `${p}.${k}`)
}
/** a closed object: required fields, optional fields, nothing else */
const obj = (req: Record<string, V>, opt: Record<string, V> = {}): V => (x, p) => {
  if (!isObj(x)) fail(p, 'object expected')
  const o = x as Record<string, unknown>
  for (const k of Object.keys(req)) {
    if (!Object.hasOwn(o, k)) fail(`${p}.${k}`, 'missing')
    visit(req[k], o[k], k, `${p}.${k}`)
  }
  for (const k of Object.keys(o)) {
    if (Object.hasOwn(req, k)) continue
    if (!Object.hasOwn(opt, k)) fail(`${p}.${k}`, 'unknown field')
    visit(opt[k], o[k], k, `${p}.${k}`)
  }
}
/** a record whose values carry their own key in `idField` */
/** a JSON object, contents open */
const anyObj: V = (x, p) => { if (!isObj(x)) fail(p, 'object expected') }
const keyed = (v: V, idField: string): V => (x, p) => {
  rec(v)(x, p)
  for (const [k, e] of Object.entries(x as Record<string, Record<string, unknown>>)) if (e[idField] !== k) fail(`${p}.${k}.${idField}`, 'must equal its key')
}

// ── the HolderState shape (state.ts) ───────────────────────────────────
const setting = lit('default', 'on', 'off')
const trustClass = lit('star', 'groupStar', 'anchorMapping', 'sealedGroupStar', 'profile')
const recipient = obj({ contactId: str, rkid: str, keyAgreement: str }, { anchor: str, via: str })
const envelope = obj({ rkid: str, epk: str, nonce: str, ciphertext: str })
const assembly = obj({ salt: dec, chunks: rec(json) })
const seqOutShape = (item: V): V => obj({
  lastSalt: dec, exhausted: bool, hwm: dec, snapshot: nullable(arr(item)), snapshotDigest: nullable(str),
  inflight: rec(obj({ view: arr(item), viewDigest: str, digests: arr(str), acked: arr(str) })),
})
/** a sender side up to codec 16: it holds its views; the snapshot and its digest are present together */
const seqOut16 = (item: V): V => {
  const shape = seqOutShape(item)
  return (x, p) => {
    shape(x, p)
    const o = x as { snapshot: unknown, snapshotDigest: unknown }
    if ((o.snapshot === null) !== (o.snapshotDigest === null)) fail(`${p}.snapshotDigest`, 'null exactly when snapshot is')
  }
}
/** a sender side from codec 17 on: it names its views by their digests (they stand in `trustViews`) */
const seqOut17: V = obj({
  lastSalt: dec, exhausted: bool, hwm: dec, snapshotDigest: nullable(str),
  inflight: rec(obj({ viewDigest: str, digests: arr(str), acked: arr(str) })),
})
const seqIn = (accepted: V): V => obj({ hwm: dec, lowerBound: dec, assembly: nullable(assembly), accepted: nullable(accepted) })
const starPair = obj({ member: str, head: str })
const groupStarItem: V = (x, p) => {
  if (isObj(x) && x.mode === 'sealed') return obj({ group: str, mode: str, member: str, memberOp: str })(x, p)
  obj({ group: str, mode: lit('digest') })(x, p)
}
const starOut16 = seqOut16(starPair)
const starIn = seqIn(obj({ salt: dec, blinded: arr(str), matches: arr(str) }))
const groupStarOut16 = seqOut16(groupStarItem)
const groupStarIn = seqIn(obj({ salt: dec, entries: arr(obj({ d: str, c: str })), groups: arr(str) }))
const continuityDue: V = (x, p) => {
  if (isObj(x) && x.kind === 'choice') return obj({ kind: str, prior: str, alts: arr(str) })(x, p)
  obj({ kind: lit('report', 'align'), prior: str })(x, p)
}
const logHead: V = (x, p) => {
  if (isObj(x) && Object.hasOwn(x, 'empty')) return obj({ genesis: str, empty: lit(true) })(x, p)
  obj({ genesis: str, entryId: str, gen: positive, next: str, commit: str })(x, p)
}

/** a sorted set of strings */
const sortedSet: V = (x, p) => {
  set(str)(x, p)
  const a = x as string[]
  for (let i = 1; i < a.length; i++) if (!(a[i - 1] < a[i])) fail(`${p}[${i}]`, 'a sorted set expected')
}

/** a tuple of codec n: from codec 9 on with its candidates as opened, a
 *  sorted set that does not name the tuple itself, and with the
 *  counterpart's completed probe kept beside the assembly, its blinded
 *  values a sorted set */
const tupleOf = (n: number): V => {
  const shape = tupleShape(n)
  return (x, p) => {
    shape(x, p)
    const t = x as { ownPairLabel: string, candidates?: string[] }
    if (t.candidates?.includes(t.ownPairLabel)) fail(`${p}.candidates`, 'a tuple is no candidate of itself')
  }
}
const tupleShape = (n: number): V => obj({
  ownPairLabel: str, counterpartAnchor: str, counterpartKeyAgreement: str, rkid: str, entryId: str,
  priorCandidates: arr(obj({ ownPairLabel: str, counterpartAnchor: str }, { replaces: arr(str) })),
  ...(n >= 9 && n < 15 ? { candidates: sortedSet } : {}),
  starOut: n >= 17 ? seqOut17 : starOut16, starIn, groupStarOut: n >= 17 ? seqOut17 : groupStarOut16, groupStarIn,
  probeOut: obj({ seq: dec, inflight: rec(obj({ digests: arr(str), acked: arr(str) })), done: bool }),
  probeIn: obj({ hwm: dec, lowerBound: dec, assembly: nullable(assembly), ...(n >= 9 ? { kept: nullable(obj({ probe: dec, blinded: sortedSet, at: millis })) } : {}) }),
  continuityOut: obj({ rev: dec, body: json, proof: json, sent: arr(str), align: bool, chosen: nullable(str), reported: nullable(str), aligned: bool, due: nullable(continuityDue) }),
  continuityIn: obj({ rev: dec, body: json, recordPrior: nullable(str) }),
  mappingOut: obj({ rev: dec, body: json, underAnchor: nullable(str) }),
  mappingIn: obj({ rev: dec, body: json, self: nullable(str), card: json }),
  profileOut: obj({ rev: dec }),
  profileIn: obj({ rev: dec, body: json, verifiedSeq: dec }),
  deactivated: bool,
  // codec 15: only a tuple opened before it keeps its candidates as a list; those of a later one follow from
  // the holder's openings
}, n >= 15 ? { candidates: sortedSet } : {})

const relationshipOf = (n: number): V => obj({
  id: str, contactId: str, tuples: arr(tupleOf(n)), activeHead: str, earliestAnchor: nullable(str),
  links: arr(obj({ prev: str, next: str })), bindings: rec(set(str)), heldCounterpartHead: nullable(str),
  memory: rec(json), provenance: obj({ kind: lit('ceremony', 'introduced'), at: millis }, { via: str, viaPin: str }),
  chainedInto: nullable(str), firstVerified: nullable(dec),
})

/** a local name as `petnameOf` keeps it, and nothing else (codec 11) */
const petname: V = (x, p) => { if (typeof x !== 'string' || petnameOf(x) !== x) fail(p, 'a local name as petnameOf keeps it') }
/** a contact of codec n: from codec 11 on it may carry `petname` */
const contactOf = (n: number): V => obj({
  id: str, pos: nullable(dec), status: lit('none', 'admitted', 'pending'), aliases: set(str), relIds: set(str),
  anchorHead: nullable(str),
  settings: obj({ star: setting, groupStar: setting, anchorMapping: setting, sealedGroupStar: setting, profile: setting }),
  groupSettings: rec(setting),
}, n >= 11 ? { petname } : {})

const REFUSAL_CODES = ['malformedRequest', 'unsupportedType', 'unsupportedVersion', 'proofRequired', 'proofInvalid', 'permissionDenied', 'wrongRecipient', 'identityMismatch', 'cancelled', 'taskFailed']

/** an outbox step of codec n: from codec 4 on, `accepted` may carry
 *  `held: true` (Delivery RLTP-DEL-6140), and a refusal may carry the
 *  code `unsupportedExtension` of trust-task-error/0.6 (RLTP-VTI-5020;
 *  an added enum value, the codec stays 4) */
const outboxStepOf = (n: number): V => (x, p) => {
  if (!isObj(x)) fail(p, 'object expected')
  const s = x as Record<string, unknown>
  switch (s.status) {
    case 'submitted': return obj({ status: str, at: millis, attempt: positive })(x, p)
    case 'awaiting-transport': return obj({ status: str, at: millis, reason: lit('offline', 'transport-unreachable', 'carrier-refused-retriable') })(x, p)
    case 'accepted': return obj({ status: str, at: millis }, n >= 4 ? { held: lit(true) } : {})(x, p)
    case 'delivered': return obj({ status: str, at: millis, late: bool })(x, p)
    case 'failed': return s.reason === 'rejected-by-receiver'
      ? obj({ status: str, at: millis, reason: str, code: lit(...REFUSAL_CODES, ...(n >= 4 ? ['unsupportedExtension'] : [])) })(x, p)
      : obj({ status: str, at: millis, reason: lit('unroutable', 'oversize', 'expired-by-adapter-policy', 'task-expired') })(x, p)
    default: fail(`${p}.status`, 'unknown outbox status')
  }
}

/** an outbox item with its sender lifetime (expiresAt);
 *  the envelope is sealed to the counterpart key, never to the own rkid.
 *  From codec 17 on a delivered star or group star may stand without its
 *  envelope (state.ts envelopeMayBeAbsent); one that is there is judged as before */
const outboxItemOf = (n: number): V => {
  const shape = obj({
    type: str, threadId: str, recipient, ...(n < 17 ? { envelope } : {}), attempt: positive, history: arr(outboxStepOf(n)),
  }, { ...(n >= 17 ? { envelope } : {}), nextAttemptAt: millis, expiresAt: millis, ...(n >= 10 ? { adopted: lit(true) } : {}) })
  return (x, p) => {
    shape(x, p)
    const o = x as { recipient: { keyAgreement: string }, envelope?: { rkid: string }, adopted?: true, attempt: number, nextAttemptAt?: number, history: Array<{ status: string }> }
    if (o.envelope === undefined) {
      if (!envelopeMayBeAbsent(x as OutboxItem)) fail(`${p}.envelope`, 'missing (only a delivered star or group star stands without it)')
    } else if (o.envelope.rkid !== o.recipient.keyAgreement) fail(`${p}.envelope.rkid`, 'must equal recipient.keyAgreement')
    // codec 10: an adopted item was never handed out here (state.ts adoptedStands)
    if (o.adopted === true) {
      if (o.attempt !== 1) fail(`${p}.attempt`, 'an adopted item has one attempt')
      if (o.nextAttemptAt !== undefined) fail(`${p}.nextAttemptAt`, 'an adopted item has no retry')
      if (!adoptedStands(x as OutboxItem)) fail(`${p}.history`, 'an adopted item is submitted once, then delivered, or given up by the holder and delivered late; no transport reports of it')
    }
  }
}

const DUE = { dueAt: millis }
/** a part of a line a document arrived on (state.ts Via): a non-empty string of at most 512 characters (code
 *  points, as the schema counts them) */
const lineStr: V = (x, p) => { str(x, p); const n = [...(x as string)].length; if (n === 0 || n > 512) fail(p, 'a non-empty string of at most 512 characters expected') }
const via: V = obj({ domain: lineStr, nonce: lineStr })
/** codec 16: the duplicates' answers due, never empty, numbers ascending and within `answers`, one per line (two
 *  without a line count as the same) */
const dueList = (answers: number | undefined): V => (x, p) => {
  arr(obj({ n: positive }, { via }))(x, p)
  const due = x as Array<{ n: number, via?: { domain: string, nonce: string } }>
  if (due.length < 1) fail(p, 'at least one element expected')
  if (due.length > ANSWERS_DUE_MAX) fail(p, `at most ${ANSWERS_DUE_MAX} elements expected`)
  const lines = new Set<string>()
  due.forEach((e, i) => {
    if (i > 0 && !(due[i - 1]!.n < e.n)) fail(`${p}[${i}].n`, 'due: numbers strictly ascending')
    if (answers !== undefined && e.n > answers) fail(`${p}[${i}].n`, 'due: at most answers')
    const line = e.via === undefined ? '' : JSON.stringify([e.via.domain, e.via.nonce])
    if (lines.has(line)) fail(`${p}[${i}]`, 'due: one answer due per line')
    lines.add(line)
  })
}
/** a retained ack: sealed to the counterpart key, like an outbox item */
/** codec 3: sent exactly when it names why; held only while unsent. Codec 16: `due` and `via` in the place of
 *  `answerDue` */
const storedAckOf = (n: number): V => (x, p) => {
  obj({ digest: str, envelope, threadId: str, recipient, at: millis, attempt: positive, sent: bool }, {
    nextAttemptAt: millis, sentBy: lit('accepted', 'failed', 'horizon'), held: lit('offline', 'transport-unreachable', 'carrier-refused-retriable'),
    answers: positive, ...(n >= 16 ? { via, due: dueList(isObj(x) ? (x as { answers?: number }).answers : undefined) } : { answerDue: lit(true) }),
  })(x, p)
  const a = x as { recipient: { keyAgreement: string }, envelope: { rkid: string }, sent: boolean, sentBy?: string, held?: string, answers?: number, answerDue?: true, due?: unknown }
  if (a.answerDue !== undefined && a.answers === undefined) fail(`${p}.answers`, 'present with answerDue')
  if (a.due !== undefined && a.answers === undefined) fail(`${p}.answers`, 'present with due')
  if (a.envelope.rkid !== a.recipient.keyAgreement) fail(`${p}.envelope.rkid`, 'must equal recipient.keyAgreement')
  if (a.sent !== (a.sentBy !== undefined)) fail(`${p}.sentBy`, 'present exactly when sent')
  if (a.sent && a.held !== undefined) fail(`${p}.held`, 'only while unsent')
}

/** The known duties by kind: their version and their shape at codec n. */
const KNOWN_DUTIES: Record<KnownDuty['kind'], { v: number, shape: (n: number) => V }> = {
  'reissue-mapping': { v: 1, shape: () => obj({ kind: str, v: positive, id: str, contactId: str, relId: str, awaitHead: nullable(str) }, DUE) },
  'class-on': { v: 1, shape: () => obj({ kind: str, v: positive, id: str, contactId: str, relId: str, cls: trustClass }, DUE) },
  profile: { v: 1, shape: () => obj({ kind: str, v: positive, id: str, contactId: str, relId: str, rev: dec }, DUE) },
  // codec 16: a probe step may name the first sequence that fulfils it (`from`)
  continuity: { v: 1, shape: (n) => obj({ kind: str, v: positive, id: str, relId: str, tuple: str, step: lit('probe', 'mapping') }, { ...DUE, attempt: natural, lastAt: millis, ...(n >= 16 ? { from: dec } : {}) }) },
  merge: { v: 1, shape: () => obj({ kind: str, v: positive, id: str, entryIds: set(str), relId: str, witness: obj({ heads: rec(str), superseded: rec(set(str)) }) }, DUE) },
  rotation: { v: 1, shape: () => obj({ kind: str, v: positive, id: str, rotationId: str }, { ...DUE, attempt: natural, lastAt: millis }) },
  'intro-ack': { v: 1, shape: () => obj({ kind: str, v: positive, id: str, act: str }, DUE) },
}

/** Is this a duty kind and version this library handles? Unknown ones are kept as they are. */
export const isKnownDuty = (d: Duty): d is KnownDuty =>
  Object.hasOwn(KNOWN_DUTIES, d.kind) && KNOWN_DUTIES[d.kind as KnownDuty['kind']].v === d.v

const dutyOf = (n: number): V => {
  const shapes = Object.fromEntries(Object.entries(KNOWN_DUTIES).map(([k, d]) => [k, d.shape(n)])) as Record<KnownDuty['kind'], V>
  return (x, p) => {
    if (!isObj(x)) fail(p, 'object expected')
    const d = x as Record<string, unknown>
    str(d.kind, `${p}.kind`); natural(d.v, `${p}.v`); str(d.id, `${p}.id`)
    if (isKnownDuty(d as unknown as Duty)) shapes[d.kind as KnownDuty['kind']](x, p)
  }
}

const EVENT_FIELDS: Record<JournaledEvent['type'], [Record<string, V>, Record<string, V>?]> = {
  'contact.added': [{ contactId: str }],
  'contact.verified': [{ contactId: str, relationshipId: str }],
  'contact.chained': [{ contactId: str, from: str, into: str }],
  'contact.merged': [{ contactId: str, merged: arr(str) }],
  'contact.split': [{ contactId: str, leaver: str, relationshipId: str }],
  'contact.departed': [{ contactId: str, relationshipIds: arr(str), removed: bool }],
  'trust.given': [{ contactId: str }],
  'trust.received': [{ contactId: str }],
  'trust.paused': [{ contactId: str, paused: bool }],
  'group.joined': [{ groupId: str }],
  'group.joining': [{ groupId: str }],
  'group.void': [{ groupId: str }],
  'group.left': [{ groupId: str }],
  'group.departed': [{ groupId: str, member: str }],
  'prompt.opened': [{ promptId: str, kind: lit('encounter-confirm', 'group-invite', 'introduction', 'shared-connect-confirm') }],
  'prompt.decided': [{ promptId: str, kind: lit('encounter-confirm', 'group-invite', 'introduction', 'shared-connect-confirm'), choice: lit('accept', 'decline') }],
  'delivery.status': [{ digest: str, threadId: str, status: lit('submitted', 'accepted', 'delivered', 'failed') }, { late: bool }],
  'profile.updated': [{ contactId: nullable(str) }],
  'anchor.rotated': [{ generation: dec }],
  'device.added': [{ name: str }],
  'device.revoked': [{ name: str }],
  'duty.unsupported': [{ dutyId: str, kind: str, v: natural }],
  'star.accepted': [{ contactId: str, relationshipId: str, salt: dec }],
  'groupStar.accepted': [{ contactId: str, relationshipId: str, salt: dec }],
  'encounter.shown': [{ challenge: str, card: anyObj }],
  'encounter.scanned': [{ contactId: str, card: anyObj }],
  'encounter.recorded': [{ contactId: str, relationshipId: str, role: lit('scanner', 'displayer') }],
  'encounter.accepted': [{ contactId: str, relationshipId: str, mutual: bool }],
  'group.founded': [{ groupId: str }],
  'group.admitted': [{ groupId: str, member: str }],
  'group.vouched': [{ groupId: str, member: str }],
  'contact.blocked': [{ contactId: str, blocked: bool }],
  'contact.renamed': [{ contactId: str }],
  'message.sent': [{ contactId: str, mid: str, digest: str }],
  'message.received': [{ contactId: str, inboxId: str }],
  'own.assignment': [{ stands: lit('assigned', 'waiting', 'contradicted', 'without-ground'), bound: bool, acknowledged: bool }, { digest: str, record: str, device: str, act: str }],
  'sharedconnect.shown': [{ id: str, link: str, did: str }],
  'sharedconnect.proposed': [{ id: str, did: str }],
  'sharedconnect.send': [{ id: str, to: str, docs: arr(anyObj) }],
  'sharedconnect.pending': [{ id: str, promptId: str, name: nullable(str) }],
  'sharedconnect.accepted': [{ id: str }],
  'sharedconnect.declined': [{ id: str }],
  'sharedconnect.renamed': [{ id: str }],
  'sharedconnect.credential': [{ id: str, step: lit('issue-inviter', 'issue-responder') }],
  'sharedconnect.complete': [{ id: str, contactId: nullable(str) }],
  'sharedconnect.failed': [{ id: str, code: str }],
  'sharedconnect.refused': [{ id: str, docType: str, reason: str }],
}
/** a journaled event of a type this library emits, in codec n: from
 *  codec 4 on, `delivery.status` may carry `held: true`; `own.assignment`
 *  is an event of codec 13 on (no state before it holds a stock): in codec
 *  13 of one sent record (`digest`, `record`), from codec 14 on of one act
 *  of a device (`device`, `act`, and `digest` where the act has one), and a
 *  journal of codec 14 may still hold events in the form of codec 13 */
const eventOf = (n: number): V => (x, p) => {
  if (!isObj(x)) fail(p, 'object expected')
  const t = (x as Record<string, unknown>).type
  if (typeof t !== 'string' || !Object.hasOwn(EVENT_FIELDS, t) || (t === 'own.assignment' && n < 13)) fail(`${p}.type`, 'unknown event type')
  const [req, opt = {}] = EVENT_FIELDS[t as JournaledEvent['type']]
  const more: Record<string, V> = n >= 4 && t === 'delivery.status' ? { held: lit(true) } : {}
  obj({ type: str, eventId: str, commitSeq: dec, ...req }, { actId: str, ...opt, ...more })(x, p)
  if (t === 'own.assignment') {
    const e = x as Record<string, unknown>
    const has = (k: string): boolean => Object.hasOwn(e, k)
    const of13 = has('record') && has('digest') && !has('device') && !has('act')
    const of14 = n >= 14 && has('device') && has('act') && !has('record')
    if (!of13 && !of14) fail(p, 'an assignment of one sent record (digest, record) or, from codec 14 on, of one act (device, act) expected')
  }
}

const rosterEntry = obj({ anchor: str, op: str, keyAgreement: str, addedAt: millis }, { name: str, contactId: str, rkid: str })
const openInvitation = obj({ invitee: str, keyAgreement: str, contactId: str, rkid: str, threadId: str, credDigest: str, invite: anyObj, validUntil: millis })
const evidence = obj({ invite: anyObj, accept: anyObj, vouches: arr(anyObj), at: millis })
const groupShape = obj({
  id: str, name: str, memberLabel: str, rules: obj({ vouchThreshold: dec }), listed: bool,
  roster: keyed(rosterEntry, 'anchor'), invitations: keyed(openInvitation, 'threadId'), evidence: rec(evidence),
  preludes: rec(obj({ contactId: str, rkid: str, at: millis })),
}, { did: str, genesis: anyObj, memberAnchor: str, memberOp: str, acceptDigest: str })
/** a listed group carries its member anchor and memberOp: the group star
 *  seals them (Trust 5400, 5430), and their absence is no filler condition */
const listedGroup = (shape: V): V => (x, p) => {
  shape(x, p)
  const g = x as { listed: boolean, memberAnchor?: unknown, memberOp?: unknown, phase?: unknown }
  if (g.listed && g.memberAnchor === undefined) fail(`${p}.memberAnchor`, 'missing on a listed group')
  if (g.listed && g.memberOp === undefined) fail(`${p}.memberOp`, 'missing on a listed group')
  if (g.listed && g.phase !== undefined && g.phase !== 'member') fail(`${p}.phase`, 'a listed group is in phase member')
}
const group = listedGroup(groupShape)

/** codec 5: the group with its authority log at stage 1, its phase and
 *  its open sync requests; the genesis lives in the log */
const heldEntry = obj({ env: anyObj, reason: lit('missing-parent', 'ineligible', 'joining', 'unsupported'), source: str, since: millis, bytes: natural })
const groupLog = obj({
  'x-rltp-access-stage': lit(1), genesisDigest: str, accepted: rec(anyObj), held: rec(heldEntry),
  repairs: rec(obj({ source: str, since: millis, active: bool }, { tried: arr(str) })),
})
/** an operation record keyed by its envelope's id (the codec checks what the schema cannot) */
const opKeyed = (x: unknown, p: string): void => {
  for (const [k, e] of Object.entries(x as Record<string, any>)) {
    const env = e?.env ?? e
    if (env?.id !== k) fail(`${p}.${k}`, 'must equal its envelope id')
  }
}
const groupLogKeyed = (shape: V): V => (x, p) => {
  shape(x, p)
  const l = x as { accepted: unknown, held: unknown }
  opKeyed(l.accepted, `${p}.accepted`)
  opKeyed(l.held, `${p}.held`)
}
const group5 = listedGroup(obj({
  id: str, name: str, memberLabel: str, rules: obj({ vouchThreshold: dec }), listed: bool, phase: lit('joining', 'member', 'void', 'left'),
  roster: keyed(rosterEntry, 'anchor'), invitations: keyed(openInvitation, 'threadId'), evidence: rec(evidence),
  preludes: rec(obj({ contactId: str, rkid: str, at: millis })), syncs: rec(obj({ contactId: str, rkid: str, at: millis }, { want: arr(str) })),
}, { did: str, log: groupLogKeyed(groupLog), memberAnchor: str, memberOp: str, acceptDigest: str, issuer: obj({ anchor: str }, { contactId: str, rkid: str }), joinUntil: millis, endedAt: millis }))

const heldCredential = obj({ digest: str, credential: anyObj })
/** an encounter record of codec n: from codec 8 on, it may carry
 *  `outAcked: true` (the counterpart acknowledged the document that
 *  carried the own credential) */
const enactmentRecordShape = (n: number): V => obj({
  ceremony: str, own: str, tCh: millis, peer: str, counterpart: str, card: anyObj, bind: str, at: millis, label: str, relId: str,
  role: lit('scanner', 'displayer'), out: nullable(heldCredential), in: nullable(heldCredential),
  thread: nullable(str), bundleDigest: nullable(str), threads: rec(str), sentCard: nullable(anyObj), counterPending: bool,
}, n >= 8 ? { outAcked: lit(true) } : {})
/** and an acknowledgement needs what was acknowledged: `outAcked` only beside an own credential */
const enactmentRecordOf = (n: number): V => {
  const shape = enactmentRecordShape(n)
  return (x, p) => {
    shape(x, p)
    const r = x as { out: unknown, outAcked?: unknown }
    if (r.outAcked !== undefined && r.out === null) fail(`${p}.outAcked`, 'acknowledged without an own credential')
  }
}

const introAct = obj({
  key: str, act: str, role: lit('requester', 'mediator', 'target'),
  status: lit('sent', 'acked', 'completed', 'failed', 'received', 'forwarded', 'consented', 'refused'),
  issuedAt: millis, request: anyObj, requestCard: anyObj, reply: nullable(anyObj), replyCard: nullable(anyObj),
  pins: obj({}, { requester: str, target: str, mediator: str }), threads: obj({ request: str }, { forward: str }),
  at: millis, ackDelayMs: natural, ownLabel: nullable(str), ack: nullable(anyObj), replyForwarded: bool, vouchersSent: bool,
  pendingVoucher: nullable(anyObj), voucher: nullable(anyObj), vouched: bool, promptId: nullable(str),
}, { peerName: str })

/** an invitation received: attributed to a relationship (contactId and
 *  rkid together) or to none (Membership RLTP-MT-3100) */
const receivedInvite: V = (x, p) => {
  obj({
    credDigest: str, group: str, name: str, memberLabel: str, invite: anyObj, promptId: str, validUntil: millis,
    status: lit('open', 'accepted', 'declined', 'joined'), at: millis,
  }, { acceptDigest: str, contactId: str, rkid: str })(x, p)
  const i = x as { contactId?: unknown, rkid?: unknown }
  if ((i.contactId === undefined) !== (i.rkid === undefined)) fail(`${p}.rkid`, 'present exactly with contactId')
}

// ── codec 12: the recognition register (trust/pair-register.ts) ────────
// The form of `HolderState.recognition`, closed: every field of the
// register (RecognitionFacts, Rest, PairRecord) and of the anchors, and
// what the register says of itself alone (the lists that refer to its
// tuples and pairs, the local bookkeeping of a pair's record). What ties
// the register to the rest of the holder (its tuples are those of the
// relationships, the heads, the keys kept) and its times against
// `lastWhen` are not the codec's: they are the engine's invariants, with
// the step that writes the field. A rule the codec alone states says so
// in its message (`recognition: …`).

/** what the codec alone states of the recognition register */
const RG = 'recognition: '
/** a pair label as the register takes a name (pair-register.ts `str`, and no '+', which joins a pair). Well-formed
 *  is not asked here: a string with a lone surrogate never passes JSON purity, which decodeState and encodeState
 *  check before any validator (not-json) */
const pairLabel: V = (x, p) => {
  str(x, p)
  const s = x as string
  if (s.length === 0 || s in Object.prototype || s.includes('+')) fail(p, RG + 'a pair label expected: non-empty, no "+", no name a plain object inherits')
}
/** a document as the register names it (pair-register.ts `str`): non-empty, no name a plain object inherits. Its
 *  events find a document by this name; one they cannot read would stay with Delivery for ever */
const docName: V = (x, p) => {
  str(x, p)
  const s = x as string
  if (s.length === 0 || s in Object.prototype) fail(p, RG + 'a document name expected: non-empty, no name a plain object inherits')
}
/** a non-empty string */
const filledStr: V = (x, p) => { str(x, p); if ((x as string).length === 0) fail(p, 'a non-empty string expected') }
/** a non-empty array used as a sorted set of strings */
const filledSet: V = (x, p) => { sortedSet(x, p); if ((x as unknown[]).length < 1) fail(p, 'at least one element expected') }
const pairRecord = (n: number): V => obj({
  since: millis,
  by: lit('hit', 'verified', 'carried'),
  held: nullable(obj({ revision: (x, p) => { if (typeof x !== 'string' || !/^[1-9][0-9]{0,17}$/.test(x)) fail(p, 'a revision expected (1 to 18 digits, no leading zero)') }, body: str })),
  answered: nullable(millis),
  out: obj({ artifact: filledStr, docs: set(docName), flight: nullable(str), tried: nullable(millis) }),
  redeliver: lit('none', 'union', 'head-change'),
  woke: nullable(millis),
  wakeAt: nullable(millis),
  // codec 14: the time the document of the last sign of life says it was issued
  ...(n >= 14 ? { sign: nullable(millis) } : {}),
  closed: nullable(obj({ at: millis, why: lit('acknowledged', 'path', 'key') })),
})
const recognitionShape = (n: number): V => obj({
  register: obj({
    old: bool,
    facts: obj({
      tuples: sortedSet, candidates: rec(sortedSet), probes: rec(sortedSet), united: sortedSet, owed: rec(filledSet),
      acknowledged: sortedSet, chained: rec(str), chainHeads: sortedSet, gone: sortedSet,
    }),
    rest: obj({ dormant: sortedSet, lapsed: sortedSet, awake: sortedSet }),
    pairs: rec(pairRecord(n)),
  }),
  anchors: rec(str),
})

/** The recognition register of codec 12: its shape, then what it says of itself. From codec 16 on, the register
 *  and anchors of the phase `active` (`recognitionPhase`). */
const recognition = (n: number): V => {
  // built once per codec: the memo of a memoising admission is kept per validator closure
  const shape = recognitionShape(n)
  return (x, p) => recognitionOf(n, shape, x, p)
}
function recognitionOf (n: number, shape: V, x: unknown, p: string): void {
  shape(x, p)
  const { register: r, anchors } = x as RecognitionState
  const f = r.facts, fp = `${p}.register.facts`, rp = `${p}.register.rest`, pp = `${p}.register.pairs`
  const own = (o: object, k: string): boolean => Object.hasOwn(o, k)
  // the tuples: each a pair label
  f.tuples.forEach((t, i) => pairLabel(t, `${fp}.tuples[${i}]`))
  const known = new Set(f.tuples)
  const tuples = [...f.tuples]
  /** exactly the keys of `tuples` */
  const keysOfTuples = (o: object, at: string): void => {
    const ks = Object.keys(o).sort()
    if (ks.length !== tuples.length || ks.some((k, i) => k !== tuples[i])) fail(at, RG + 'exactly the keys of facts.tuples expected')
  }
  // codec 15: a tuple opened since has no list (its candidates follow from the holder's openings); before it
  // every tuple has one
  if (n >= 15) Object.keys(f.candidates).forEach((t) => { if (!known.has(t)) fail(`${fp}.candidates.${t}`, RG + 'a tuple of facts.tuples expected') })
  else keysOfTuples(f.candidates, `${fp}.candidates`)
  // the own anchor of a tuple is written by the first step that has its keys: a tuple may have none yet
  for (const t of Object.keys(anchors)) if (!known.has(t)) fail(`${p}.anchors.${t}`, RG + 'a tuple of facts.tuples expected')
  /** a held tuple */
  const held = (t: string, at: string): void => { if (!known.has(t)) fail(at, RG + 'a tuple of facts.tuples expected') }
  /** a held tuple other than `t` */
  const other = (t: string, xs: readonly string[], at: string): void => xs.forEach((y, i) => { if (!known.has(y) || y === t) fail(`${at}[${i}]`, RG + 'another tuple of facts.tuples expected') })
  /** a pair: two different held tuples, joined in canonical order (pairOf; a string without '+' is no such join) */
  const pair = (q: string, at: string): void => {
    const [a, b] = tuplesOf(q)
    if (a === b || !known.has(a) || !known.has(b) || pairOf(a, b) !== q) fail(at, RG + 'a pair of two different tuples of facts.tuples in canonical order expected')
  }
  for (const [t, xs] of Object.entries(f.candidates)) other(t, xs, `${fp}.candidates.${t}`)
  for (const [t, xs] of Object.entries(f.probes)) { held(t, `${fp}.probes.${t}`); other(t, xs, `${fp}.probes.${t}`) }
  f.gone.forEach((t, i) => held(t, `${fp}.gone[${i}]`))
  f.chainHeads.forEach((t, i) => held(t, `${fp}.chainHeads[${i}]`))
  for (const [q, t] of Object.entries(f.chained)) {
    pair(q, `${fp}.chained.${q}`)
    if (!tuplesOf(q).includes(t)) fail(`${fp}.chained.${q}`, RG + 'an end of its pair expected')
  }
  for (const [q, ts] of Object.entries(f.owed)) {
    pair(q, `${fp}.owed.${q}`)
    ts.forEach((t, i) => { if (!tuplesOf(q).includes(t)) fail(`${fp}.owed.${q}[${i}]`, RG + 'an end of its pair expected') })
  }
  const owedKeys = Object.keys(f.owed).sort(), pairKeys = Object.keys(r.pairs).sort()
  if (pairKeys.length !== owedKeys.length || pairKeys.some((k, i) => k !== owedKeys[i])) fail(pp, RG + 'exactly the keys of facts.owed expected')
  for (const [name, xs] of [['united', f.united], ['acknowledged', f.acknowledged]] as const) {
    xs.forEach((q, i) => { pair(q, `${fp}.${name}[${i}]`); if (!own(f.owed, q)) fail(`${fp}.${name}[${i}]`, RG + 'a pair of facts.owed expected') })
  }
  // a start carried over (carriedOver): nothing taken on, united or acknowledged, nothing rests, no record
  if (r.old && (owedKeys.length > 0 || f.united.length > 0 || f.acknowledged.length > 0 || r.rest.dormant.length > 0 || r.rest.lapsed.length > 0 || r.rest.awake.length > 0 || pairKeys.length > 0)) {
    fail(`${p}.register`, RG + 'a start carried over takes nothing on, unites and acknowledges nothing, rests nothing and keeps no record')
  }
  // the local bookkeeping: what rests is a pair with an open record; dormant and lapsed apart; awake among them, woken
  const { dormant, lapsed, awake } = r.rest
  for (const [name, xs] of [['dormant', dormant], ['lapsed', lapsed], ['awake', awake]] as const) {
    xs.forEach((q, i) => { if (!own(r.pairs, q) || r.pairs[q]!.closed !== null) fail(`${rp}.${name}[${i}]`, RG + 'a pair with an open record expected') })
  }
  dormant.forEach((q, i) => { if (lapsed.includes(q)) fail(`${rp}.dormant[${i}]`, RG + 'dormant and lapsed are apart') })
  awake.forEach((q, i) => {
    if (!dormant.includes(q) && !lapsed.includes(q)) fail(`${rp}.awake[${i}]`, RG + 'an awake pair rests (dormant or lapsed)')
    if (r.pairs[q]!.woke === null) fail(`${rp}.awake[${i}]`, RG + 'an awake pair was woken (woke)')
  })
  const docs = new Set<string>()
  for (const q of pairKeys) {
    const rec = r.pairs[q]!, at = `${pp}.${q}`
    for (const [i, d] of rec.out.docs.entries()) { if (docs.has(d)) fail(`${at}.out.docs[${i}]`, RG + 'a document of one pair only, once'); docs.add(d) }
    if (rec.out.flight !== null && !rec.out.docs.includes(rec.out.flight)) fail(`${at}.out.flight`, RG + 'a document of its own docs expected')
    if ((rec.out.tried === null) !== (rec.out.docs.length === 0)) fail(`${at}.out.tried`, RG + 'null exactly when no document went out')
    if ((rec.answered === null) !== (rec.held === null)) fail(`${at}.answered`, RG + 'null exactly when held is')
    if ((rec.held !== null) !== f.united.includes(q)) fail(`${at}.held`, RG + 'present exactly when the pair is united')
    // and so never on a closed record, which does not rest
    if (rec.wakeAt !== null && (!(dormant.includes(q) || lapsed.includes(q)) || awake.includes(q))) fail(`${at}.wakeAt`, RG + 'only on a pair that rests and is not awake')
    // (codec 14) a document's time is kept only of a sign of life that woke the pair or noted an attempt after one that did
    if (rec.sign != null && rec.woke === null) fail(`${at}.sign`, RG + 'only on a pair that was woken')
  }
}

/** The field `recognition` of codec 16: exactly one of two closed forms. `pending` carries nothing
 *  else; `active` carries the register and the anchors, checked as the field of codecs 12 to 15 was. */
const recognitionPhase = (n: number): V => {
  const bare = obj({ phase: str })
  const active = recognition(n)
  return (x, p) => {
    if (!isObj(x)) fail(p, 'object expected')
    if (!Object.hasOwn(x as object, 'phase')) fail(`${p}.phase`, 'missing')
    const { phase, ...rest } = x as Record<string, unknown>
    lit('pending', 'active')(phase, `${p}.phase`)
    if (phase === 'active') active(rest, p)
    else bare(x, p)
  }
}

/** the HolderState of codec n (3 to 13): codec 4 adds `held` on an
 *  accepted outbox step and on its delivery.status event; the later
 *  codecs' additions are marked where they apply */
const codecShape = (n: number): V => obj({
  codec: lit(n),
  commitSeq: dec,
  lastWhen: millis,
  register: obj({
    labels: set(str), pairNonces: rec(str),
    carriers: rec(arr(obj({ nonce: str, generation: dec }))),
    devices: obj({ names: set(str), revoked: set(str) }),
    community: nullable(obj({ genesis: str, head: dec })),
    lineage: arr(anyObj),
  }),
  addresses: obj({ keys: rec(obj({ label: str, lastShown: millis }, { retiredAt: millis })), tombstones: set(str) }),
  contacts: keyed(contactOf(n), 'id'),
  relationships: keyed(relationshipOf(n), 'id'),
  entryOrder: obj({ nextPos: dec, heads: set(str) }),
  // codec 15: the openings (trust/openings.ts); what they say against the relationships the invariants hold
  ...(n >= 15 ? { openings: obj({ count: natural, led: rec((x, p) => { arr(positive)(x, p); if ((x as unknown[]).length < 1) fail(p, 'the number of an opening expected') }) }) } : {}),
  groups: keyed(n >= 5 ? group5 : group, 'id'),
  // codec 17: the views of the star and the group star, each once under its digest (viewsStand holds the keys)
  ...(n >= 17 ? { trustViews: obj({ star: rec(arr(starPair)), groupStar: rec(arr(groupStarItem)) }) } : {}),
  profile: obj({ body: json, revision: dec }),
  effects: rec(obj({ ack: nullable(storedAckOf(n)), expiresAt: millis })),
  outbox: rec(outboxItemOf(n)),
  duties: keyed(dutyOf(n), 'id'),
  rotations: keyed(obj({
    id: str, from: dec, to: dec, step: lit('register', 'log', 'duties'), startedAt: millis,
    entry: json, overHead: logHead, awaitHead: rec(nullable(str)),
  }), 'id'),
  prompts: keyed(obj({ id: str, kind: lit('encounter-confirm', 'group-invite', 'introduction', 'shared-connect-confirm'), openedAt: millis }, { contactId: str, groupId: str, expiresAt: millis }), 'id'),
  acts: keyed(obj({ actId: str, inputHash: str, commitSeq: dec, outboundDigests: arr(str), events: arr(eventOf(n)), at: millis }), 'actId'),
  encounter: obj({
    challenges: keyed(obj({ value: str, tCh: millis, label: str, card: anyObj }), 'value'),
    records: keyed(enactmentRecordOf(n), 'own'),
    introductions: keyed(introAct, 'key'),
    offers: keyed(obj({ id: str, mediatorContactId: str, pin: str, target: str, at: millis }, { label: str }), 'id'),
    designators: rec(str),
    declarations: rec(obj({ issuer: str, role: str, revision: dec, constants: rec(str), at: millis })),
  }),
  joining: obj({
    preludes: rec(obj({ group: str, inviter: str, contactId: str, rkid: str, memberLabel: str, at: millis })),
    invites: keyed(receivedInvite, 'credDigest'),
    surfaced: sortedSet,
    declined: sortedSet,
  }),
  messages: obj({
    blocked: sortedSet,
    rates: rec(obj({ invites: arr(millis), messages: arr(millis) })),
    ready: sortedSet,
    records: rec(rec(obj({ bodyDigest: str, sentAt: millis }))),
    inbox: keyed(obj({ id: str, tuple: str, mid: str, body: anyObj, receivedAt: millis, displayAt: millis }), 'id'),
  }),
  // codec 6: the shared-connect enactments (shared-connect-holder.ts)
  ...(n >= 6 ? { sharedConnect: obj({ enactments: keyed(sharedConnectEnactmentOf(n), 'id') }) } : {}),
  // codec 7: the services the person logged into, keyed by SCID, which the value does not repeat (login/state.ts)
  ...(n >= 7 ? { logins: obj({ services: loginServices }) } : {}),
  // codec 13: the stock of the own devices (own/holder.ts)
  ...(n >= 13 ? { own: obj({
    records: rec(obj({ raw: str, v: str, at: millis })),
    envelopes: rec(obj({ envelope, at: millis })),
    acks: rec(obj({ ref: str, threadId: str, rkid: str, issuer: str, keyAgreement: str, at: millis })),
    legacy: arr(str),
  }) } : {}),
  // codec 16: the phase of recognition, required
  ...(n >= 16 ? { recognition: recognitionPhase(n) } : {}),
}, n >= 12 && n < 16 ? { recognition: recognition(n) } : {})
/** a non-empty array */
const filled = (v: V): V => (x, p) => {
  arr(v)(x, p)
  if ((x as unknown[]).length < 1) fail(p, 'at least one element expected')
}
const loginServiceShape: V = obj({
  did: str, versions: positive, head: str,
  identity: obj({ log: filled(anyObj), index: natural }),
}, { deactivated: lit(true) })
/** the shape, then the rules of one service (login/state.ts): what loads is what `admit` and `advance` can continue */
const loginServices: V = (x, p) => {
  rec(loginServiceShape)(x, p)
  for (const [scid, s] of Object.entries(x as Record<string, LoginService>)) {
    const [broken] = serviceViolations(scid, s)
    if (broken !== undefined) fail(`${p}.${scid}`, `login service: ${broken}`)
  }
}
/** an enactment of codec n: from codec 11 on it may carry `petname` */
const sharedConnectEnactmentOf = (n: number): V => obj({
  id: str, role: lit('inviter', 'responder'), label: str, did: str,
  relays: arr(obj({ kind: str, address: str }, { multiaddrs: arr(str) })),
  link: obj({ from: str, id: str, exp: natural, label: nullable(str) }),
  channel: lit('scan', 'displayed', 'link', 'sent'), openedAt: millis, closedAt: nullable(millis),
  status: lit('open', 'complete', 'declined', 'failed'), flow: anyObj,
  contactId: nullable(str), theirPair: nullable(str), name: nullable(str),
}, n >= 11 ? { petname } : {})

/** Structural validators per codec version; every readable codec has one. */
const codec3 = codecShape(3)
const codec4 = codecShape(4)
const codec5 = codecShape(5)
const codec6 = codecShape(6)
const codec7 = codecShape(7)
const codec8 = codecShape(8)
const codec9 = codecShape(9)
const codec10 = codecShape(10)
const codec11 = codecShape(11)
const codec12 = codecShape(12)
const codec13 = codecShape(13)
const codec14 = codecShape(14)
const codec15 = codecShape(15)
const codec16 = codecShape(16)
const codec17 = codecShape(17)
/** codec 10 on: no act names an adopted item among the documents it issued.
 *  An act's documents are handed out again when the act is repeated; an
 *  adopted one was issued by no act of this holder. */
function adoptedNotJournaled (raw: unknown, path: string): void {
  const s = raw as { outbox: Record<string, { adopted?: true }>, acts: Record<string, { outboundDigests: string[] }> }
  for (const [id, a] of Object.entries(s.acts)) {
    for (const d of a.outboundDigests) if (Object.hasOwn(s.outbox, d) && s.outbox[d].adopted === true) fail(`${path}.acts.${id}.outboundDigests`, 'an act names an adopted item as a document it issued')
  }
}
/** codec 13 on: the own devices' stock reads. What it holds under a record
 *  id is a record of the profile in its canonical form, of the version it
 *  says: in codec 13 of x-own-log/0.1, from codec 14 on of any version this
 *  library reads. What it holds under `raw:` is unchecked: canonical JSON
 *  that names another version of the profile than 0.1, whether or not this
 *  library reads that version (a codec-13 state was written by a library
 *  that read 0.1 alone, and what it kept unchecked is read by the next
 *  own.take, not here). An acknowledgement fact is kept under what it was judged on.
 *  `legacy` is sorted, names nothing twice, and names every adopted outbox
 *  item. (That an id is the digest of its record, and a hash that of its
 *  envelope, is checked where they are written: the digest is
 *  asynchronous.) A stock
 *  that does not read is not loaded: nothing later has to guard it. */
function ownStockReads (raw: unknown, path: string, n: number): void {
  const s = raw as { outbox: Record<string, { adopted?: true }>, own: { records: Record<string, { raw: string, v: string }>, legacy: string[] } }
  for (const [key, r] of Object.entries(s.own.records)) {
    const at = `${path}.own.records.${key}`
    if (key.startsWith('raw:')) {
      if (uncheckedVersionOf(r.raw) !== r.v) fail(`${at}.raw`, 'no record of another version of the profile, or not of the version named')
    } else if (!key.startsWith('own:') || ownRecordOf(r.raw) === null) fail(`${at}.raw`, 'no record of the profile in its canonical form')
    else if (ownRecordOf(r.raw)!.v !== r.v) fail(`${at}.v`, 'not the version of the record')
    else if (n === 13 && r.v !== OWN_LOG) fail(`${at}.v`, 'codec 13 holds records of x-own-log/0.1 alone under an id')
  }
  for (const [key, f] of Object.entries((raw as { own: { acks: Record<string, OwnAck> } }).own.acks)) {
    if (key !== ackFactKey(f)) fail(`${path}.own.acks.${key}`, 'not under what it was judged on')
  }
  const l = s.own.legacy
  for (let i = 1; i < l.length; i++) if (!(l[i - 1] < l[i])) fail(`${path}.own.legacy`, 'sorted, each digest once')
  for (const [d, it] of Object.entries(s.outbox)) {
    if (it.adopted === true && !l.includes(d)) fail(`${path}.own.legacy`, `the adopted item ${d} is not named`)
  }
}
export const VALIDATORS: Readonly<Record<number, StateValidator>> = Object.freeze({
  3: (raw: unknown) => codec3(raw, '$'),
  4: (raw: unknown) => codec4(raw, '$'),
  5: (raw: unknown) => codec5(raw, '$'),
  6: (raw: unknown) => codec6(raw, '$'),
  7: (raw: unknown) => codec7(raw, '$'),
  8: (raw: unknown) => codec8(raw, '$'),
  9: (raw: unknown) => codec9(raw, '$'),
  10: (raw: unknown) => { codec10(raw, '$'); adoptedNotJournaled(raw, '$') },
  11: (raw: unknown) => { codec11(raw, '$'); adoptedNotJournaled(raw, '$') },
  12: (raw: unknown) => { codec12(raw, '$'); adoptedNotJournaled(raw, '$') },
  13: (raw: unknown) => { codec13(raw, '$'); adoptedNotJournaled(raw, '$'); ownStockReads(raw, '$', 13) },
  14: (raw: unknown) => { codec14(raw, '$'); adoptedNotJournaled(raw, '$'); ownStockReads(raw, '$', 14) },
  15: (raw: unknown) => { codec15(raw, '$'); adoptedNotJournaled(raw, '$'); ownStockReads(raw, '$', 15) },
  16: (raw: unknown) => { codec16(raw, '$'); adoptedNotJournaled(raw, '$'); ownStockReads(raw, '$', 16) },
  17: (raw: unknown) => { codec17Whole(raw, false) },
})

/** per pair (acts, outbox) and (own, outbox) of frozen slices, the pairs that passed the cross-check */
const ADOPTED_PASSED = new WeakMap<object, WeakSet<object>>()
const OWN_PASSED = new WeakMap<object, WeakSet<object>>()
const VIEWS_PASSED = new WeakMap<object, WeakSet<object>>()
/** a compile-time guard: codec17Whole and the memo's tree (the cut of codec 17) are of the codec this
 *  library writes; a new codec gives its own whole-state validator to VALIDATORS and to admitFrozenCanonical */
const WHOLE_CODEC: 17 = CODEC
/** The whole-state validator of codec 17: the shape, then the cross-checks. `memo`: inside a memoising
 *  admission (`admitFrozenCanonical`), a cross-check is skipped for a pair of slice objects that already passed
 *  it: `adoptedNotJournaled` reads `acts` and `outbox` alone, `ownStockReads` `own` and `outbox` alone,
 *  `viewsStand` `relationships` and `trustViews` alone. */
function codec17Whole (raw: unknown, memo: boolean): void {
  codec17(raw, '$')
  const s = raw as { acts: unknown, outbox: unknown, own: unknown, relationships: unknown, trustViews: unknown }
  oncePerPair(memo ? ADOPTED_PASSED : null, s.acts, s.outbox, () => adoptedNotJournaled(raw, '$'))
  oncePerPair(memo ? OWN_PASSED : null, s.own, s.outbox, () => ownStockReads(raw, '$', 17))
  oncePerPair(memo ? VIEWS_PASSED : null, s.relationships, s.trustViews, () => viewsStand(raw, '$', memo))
}

/** per view of a deep-frozen tree (a memoising admission), its digest: such a view cannot change */
const VIEW_DIGESTS = new WeakMap<object, string>()
/** codec 17 on: every key of `trustViews` is the digest of its view, and every digest a tuple's sender side
 *  names (its baseline, its in-flight deliveries) is a key of its artifact's views. A view that no sender side
 *  names may stand (trust/star.ts namedViews). `memo`: the tree is deep frozen, and a view's digest is formed once. */
function viewsStand (raw: unknown, path: string, memo = false): void {
  const s = raw as { relationships: Record<string, { tuples: Array<Record<'starOut' | 'groupStarOut', { snapshotDigest: string | null, inflight: Record<string, { viewDigest: string }> }>> }>, trustViews: Record<'star' | 'groupStar', Record<string, unknown[]>> }
  for (const kind of ['star', 'groupStar'] as const) {
    for (const [d, view] of Object.entries(s.trustViews[kind])) {
      let is = memo ? VIEW_DIGESTS.get(view) : undefined
      if (is === undefined) { is = viewDigest(view); if (memo) VIEW_DIGESTS.set(view, is) }
      if (is !== d) fail(`${path}.trustViews.${kind}.${d}`, 'a view stands under its digest')
    }
  }
  for (const [id, r] of Object.entries(s.relationships)) {
    r.tuples.forEach((t, i) => {
      for (const [kind, member] of [['star', 'starOut'], ['groupStar', 'groupStarOut']] as const) {
        const o = t[member], views = s.trustViews[kind], at = `${path}.relationships.${id}.tuples[${i}].${member}`
        if (o.snapshotDigest !== null && !Object.hasOwn(views, o.snapshotDigest)) fail(`${at}.snapshotDigest`, 'the view named is not among trustViews')
        for (const [salt, f] of Object.entries(o.inflight)) if (!Object.hasOwn(views, f.viewDigest)) fail(`${at}.inflight.${salt}.viewDigest`, 'the view named is not among trustViews')
      }
    })
  }
}

// ── the codec ──────────────────────────────────────────────────────────

/** Canonical JSON text of a JSON-pure value, or not-json. */
const canonical = (x: unknown): string => {
  try { return jcs(x) } catch (e) { throw new StateCodecError('not-json', (e as Error).message) }
}

const validatorOf = (chain: CodecChain, c: number): StateValidator => {
  const v = chain.validators[c]
  if (!v) throw new StateCodecError('codec-unknown', `no validator for codec ${c}`)
  return v
}

/**
 * Decode under an explicit chain: JSON purity, codec gate, then
 * validate(c) → migrate(c) → validate(c+1) … up to chain.codec. Returns
 * an independent copy. decodeState is this function over the library's
 * own chain; tests drive it with fake chains.
 */
export function decodeChain (raw: unknown, chain: CodecChain): unknown { return drained(decodeChainPieces({ raw }, chain)) }

/** What `decodeChain` does, in pieces. `held.raw` is taken: it is read once and given up, and every form of the state is
 *  given up once the next one is made, so that no more than two stand at a time. */
function* decodeChainPieces (held: { raw: unknown }, chain: CodecChain): Pieces<unknown> {
  let x = held.raw
  held.raw = undefined
  if (typeof x === 'string') {
    const size = x.length
    try { x = JSON.parse(x) } catch (e) { throw new StateCodecError('not-json', (e as Error).message) }
    yield size
  }
  let text = canonical(x)
  x = undefined
  const size = text.length
  yield size
  let s = JSON.parse(text) as unknown
  text = ''
  yield size
  if (!isObj(s)) fail('$', 'object expected')
  const at = (s as { codec?: unknown }).codec
  if (!Number.isSafeInteger(at) || (at as number) < 0) throw new StateCodecError('codec-unknown', 'codec must be a non-negative integer')
  if ((at as number) > chain.codec) throw new StateCodecError('codec-newer', `codec ${at} is newer than ${chain.codec}`)
  validatorOf(chain, at as number)(s)
  yield size
  for (let c = at as number; c < chain.codec; c++) {
    const up = chain.migrations[c]
    if (!up) throw new StateCodecError('codec-unknown', `no migration from codec ${c}`)
    s = JSON.parse(canonical(up(JSON.parse(canonical(s)))))
    if (!isObj(s) || s.codec !== c + 1) fail('$.codec', `migration ${c} must produce codec ${c + 1}`)
    validatorOf(chain, c + 1)(s)
    yield size
  }
  return s
}

/** The task-type namespace without its `/spec/` segment: a stored string
 *  under it and outside TASK_NAMESPACE names a type in the form before
 *  Delivery 0.84 (RLTP-DEL-3010), which lib 0.8 wrote into codec 3. */
const TASK_ROOT = TASK_NAMESPACE.slice(0, -'spec/'.length)

/** A clean cut, fail-closed: a state that names a type in the earlier
 *  form is refused as codec-type-uri, at the first such type; it is never
 *  migrated and never sent on. Only the places where the state holds a
 *  document's type are read (the state schema's OutboxItem.type and the
 *  documents it keeps: a received invitation, an issued invitation, the
 *  invite and accept of buffered evidence). Text a person wrote — a
 *  message, a profile, a group's name — is never read as a type: anyone
 *  could otherwise make a holder's state unreadable by writing it. */
function refuseEarlierTypeUris (state: unknown, path: string, memo = false): void {
  const earlier = (t: unknown): boolean => typeof t === 'string' && t.startsWith(TASK_ROOT) && !t.startsWith(TASK_NAMESPACE)
  const check = (t: unknown, at: string): void => {
    if (earlier(t)) throw new StateCodecError('codec-type-uri', 'a Type URI in the form before Delivery 0.84 (lib 0.8); this library does not load such a state', at)
  }
  const entries = (o: unknown): Array<[string, unknown]> => (isObj(o) ? Object.entries(o) : [])
  const typeOf = (doc: unknown): unknown => (isObj(doc) ? doc.type : undefined)
  const s = isObj(state) ? state : {}
  const invites = isObj(s.joining) ? s.joining.invites : undefined
  // in a memoising admission, a slice object that passed is not read again (TYPES_PASSED)
  oncePer(memo ? TYPES_PASSED.outbox : null, s.outbox, () => {
    for (const [k, item] of entries(s.outbox)) check(typeOf(item), `${path}.outbox.${k}.type`)
  })
  oncePer(memo ? TYPES_PASSED.invites : null, invites, () => {
    for (const [k, inv] of entries(invites)) check(typeOf(isObj(inv) ? inv.invite : undefined), `${path}.joining.invites.${k}.invite.type`)
  })
  oncePer(memo ? TYPES_PASSED.groups : null, s.groups, () => {
    for (const [g, group] of entries(s.groups)) {
      const gr = isObj(group) ? group : {}
      for (const [k, inv] of entries(gr.invitations)) check(typeOf(isObj(inv) ? inv.invite : undefined), `${path}.groups.${g}.invitations.${k}.invite.type`)
      for (const [k, ev] of entries(gr.evidence)) {
        const e = isObj(ev) ? ev : {}
        check(typeOf(e.invite), `${path}.groups.${g}.evidence.${k}.invite.type`)
        check(typeOf(e.accept), `${path}.groups.${g}.evidence.${k}.accept.type`)
      }
    }
  })
}
/** per slice the Type-URI refusal reads, the frozen slice objects that passed it */
const TYPES_PASSED = { outbox: new WeakSet<object>(), invites: new WeakSet<object>(), groups: new WeakSet<object>() }

const LIBRARY_CHAIN: CodecChain = { codec: CODEC, migrations: MIGRATIONS, validators: VALIDATORS }

/**
 * Load a stored state: a JSON string or an already parsed value. Returns
 * an independent copy at the current codec, or throws StateCodecError.
 */
export function decodeState (raw: unknown): HolderState { return drained(decodeStatePieces({ raw })) }

/** What `decodeState` does, in pieces (util-turn.ts), for who must not hold the event loop over a large state; the same
 *  rule, so the same result and the same refusals. `held.raw` is taken: read once, before the first pause, and given up,
 *  so that the caller does not keep the stored text beside the state. Internal: rows-move-logical.ts. */
export function* decodeStatePieces (held: { raw: unknown }): Pieces<HolderState> {
  const s = yield* decodeChainPieces(held, LIBRARY_CHAIN)
  refuseEarlierTypeUris(s, '$')
  return s as HolderState
}

/**
 * The state `decodeState` returns for `tree`, parsed from the output of
 * `encodeState`: canonical JSON of a state that passed the current codec's
 * validation, so canonicalizing and validating it again changes nothing; only
 * the refusal of earlier type URIs is run. Throws as decodeState does. The one
 * rule behind decodeEncoded and encodeKeeping.
 */
function admitEncoded (tree: unknown): HolderState {
  refuseEarlierTypeUris(tree, '$')
  return tree as HolderState
}

/**
 * The checks `decodeState` applies to a state of the current codec, run on a tree that is already canonical JSON
 * data (observably `JSON.parse(jcs(state))`: plain records and arrays, members in that enumeration order, nothing
 * that is not JSON), without forming its text again: the current codec's validator, then the refusal of earlier
 * Type URIs. Throws as `decodeState` does for the same state; a state of another codec is refused as
 * `codec-unknown` (the caller migrates first). Internal: the logical rows test format (engine-logical.ts) admits
 * its next snapshot and its cold load with it.
 */
export function admitCanonical (tree: unknown): HolderState {
  if (!isObj(tree) || tree.codec !== CODEC) throw new StateCodecError('codec-unknown', `admitCanonical takes a state of codec ${CODEC}`)
  validatorOf(LIBRARY_CHAIN, CODEC)(tree)
  return admitEncoded(tree)
}

/**
 * `admitCanonical` over a tree the caller declares deep frozen (the logical rows test format: the diff's next
 * snapshot, and a cold load frozen before it is admitted): the same checks and the same verdict, error and path,
 * but an object that already passed a validator inside such an admission is not validated by it again (see
 * "admission by identity" above), and a cross-check is not run again for the slice objects that passed it. A
 * root that is not frozen is admitted by `admitCanonical`, and nothing is recorded: a tree that is not frozen
 * may change after it passed. Only objects frozen at every depth are recorded, each after its validator returned. Internal:
 * engine-logical.ts.
 */
export function admitFrozenCanonical (tree: unknown): HolderState {
  if (!isObj(tree) || tree.codec !== CODEC) throw new StateCodecError('codec-unknown', `admitCanonical takes a state of codec ${CODEC}`)
  if (!Object.isFrozen(tree)) return admitCanonical(tree)
  // the validators are synchronous: the position is set for this call alone, and reset however it ends
  position = MEMO_ROOT
  try { codec17Whole(tree, true) } finally { position = null }
  refuseEarlierTypeUris(tree, '$', true)
  return tree as unknown as HolderState
}

/** The state `decodeState` returns for a state stored from `text`, the output of `encodeState`. */
export function decodeEncoded (text: string): HolderState {
  return admitEncoded(JSON.parse(text))
}

/** `encodeState`'s text, and what decodeEncoded returns for it. */
export interface Encoded {
  readonly text: string
  /** decodeEncoded(text) without parsing again: the tree parsed from `text`, validated and admitted when the
   *  text was formed. Does not throw. */
  readonly decoded: () => HolderState
}

/**
 * encodeState, keeping the tree it validated (internal: the engine's commit path). Throws as decodeState would
 * for the text (an earlier Type URI included), so nothing is encoded that cannot be loaded. The tree is parsed from
 * the canonical text, so it shares no object with `state` and holds its keys in canonical order; the
 * validator only reads it.
 */
export function encodeKeeping (state: HolderState): Encoded {
  const text = canonical(state)
  const tree = JSON.parse(text) as unknown
  validatorOf(LIBRARY_CHAIN, CODEC)(tree)
  // refused here, before anything is stored: a state written with an earlier Type URI is one no later read loads
  const admitted = admitEncoded(tree)
  return { text, decoded: () => admitted }
}

/** Serialize a state for storage: canonical JSON, validated first; a state `decodeState` would refuse is not
 *  serialized (StateCodecError). */
export function encodeState (state: HolderState): string {
  return encodeKeeping(state).text
}

/** Deterministic equality of two states (their JCS forms). */
export const sameState = (a: HolderState, b: HolderState): boolean => jcs(a) === jcs(b)
