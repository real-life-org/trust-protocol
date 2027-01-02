// rows-cut — the lossless cut of a holder state into logical rows, and its join (fine sketch "the holder state as
// rows", 12.2, 12.5 and 12.6; step 4 of 12.10). Private: in no entry point; the logical rows test format is its use
// (rows-logical.ts, engine-logical.ts), and the codec and the rooms of a tick and a resume read the table. No physical
// keys, no row ids, no tree (the diff of two states is rows-diff.ts, by this table): what a row IS, logically, and that
// cutting and joining lose nothing.
//
// One table (`CUT`) is the single place that says how a state is cut and joined; `cut` and `join` are generic over
// it. Each row kind has a stable tag (a fixed text, today equal to the dotted path of the field in state.ts, so
// that a later rename of a field moves no row: the tag stays and `at` changes), where it sits in the state, its
// kind and, for keyed collections, the field that repeats the key (the codec's `keyed`):
//
//   scalar  one small value at `at` (a number or a decimal text), a row of its own so that the rows every commit
//           rewrites (`commitSeq`, `lastWhen`) are tiny
//   value   one entry: the whole part at `at`, an array with its order exactly as it stands
//   map     a record: one row per key (key segments: 1)
//   map2    a record of records: one row per (outer key, inner key) (key segments: 2)
//   set     a list of texts, each once and in ascending order: one row per element, the element its key, the text
//           `true` (key segments: 1). The order is that of the keys, so no row says it
//   chain   a list of texts, each once, in an order of its own: one row per element, the element its key, the text
//           its predecessor in the list, `null` for the first (key segments: 1)
//   flags   a record of lists over the same names, each a list as of a `set`: one row per name that any of them
//           holds, the name its key, the entry saying of each list whether it holds the name (key segments: 1)
//
// Why a list is cut so. A list that names every relationship is one row that every encounter would write whole; as
// a row per element an act writes the elements it changes. A chained row names its predecessor and no position:
// with positions the first element gone would write every row after it. What the order costs is one more row: the
// element put or gone, and its successor, which names another predecessor. So removing a contact writes the
// `entryOrder.heads` row of the relationship opened after it, a row of ANOTHER relationship; appending and
// everything done inside one relationship write no row of another. `join` takes the rows of a chain only as exactly
// one chain over all of them. What it cannot see is the last element missing, as with an entry of a map (below).
//
// Which list is which is the codec's word (codec.ts, `codecShape`): `sortedSet` is ascending with no element twice,
// so `messages.ready` and `messages.blocked` are sets; `set(str)` says only that no element stands twice, and
// `register.labels`, `entryOrder.heads` and `addresses.tombstones` are appended to, so they are chains. `cut`
// refuses a list that is not what its kind says (`element`): it would come back another. The three lists of
// `recognition.register.rest` are sorted sets too (`recognitionShape`), over the pairs at rest, so together they are
// `flags`. A pair can stand in two of them: one that a sign of life woke is `awake` and still `dormant` or `lapsed`. So
// an entry says each of the three by itself, true or false, and none of them for another.
//
// The facts of recognition (`recognition.register.facts`) stand in the state as nine lists and records over the
// tuples and the pairs of tuples; in rows they are one entry per tuple, one per pair, and the heads of the chains.
// `readFacts`, `factsBy` and `factsOf` below are the one place that says how (section "the facts of recognition").
//
// Every object on the way to a row is a wrapper (the root, `register`, `messages`, `recognition.register`, …).
// A wrapper has exactly the members the table names; a member is optional when every row below it is optional
// and its wrapper is not optional as a whole. The optional members of one wrapper stand together: all are there or
// none is (so `recognition` always holds its phase, and its register and anchors are there together or not at
// all; which phase holds them is the codec's to say).
//
// Presence. A map that is present and empty is a marker row: its path with no key segment and the text `{}`; a
// non-empty map has none. In a map of maps an inner map that is present and empty is a marker row at [outer]
// with the text `{}`; a set or a chain that is empty, and flags of which every list is, are a marker row like an empty
// map. An absent optional part has no row. A value row carries its value whatever it is, the empty array included. So
// absent, present-empty and present-with-entries are three different sets of rows, and a marker beside entries of the
// same map is a contradiction `join` refuses.
//
// Fragments. A row's text is the canonical JSON (`jcs`) of its entry. An entry whose text is longer than
// FRAGMENT_BYTES of UTF-8 is cut into n ≥ 2 fragments by the one cut rule of the rows (rows-format.ts
// `cutByBytes`: greedy by whole code points), each a row with the same path and `frag: { i, n }`. There is
// exactly one valid fragmentation of a text; `join` holds the fragments to it.
//
// Path encoding. `pathText` (canonical JSON of [tag, ...key]) and `fragText` (canonical JSON of
// [[tag, ...key], i, n]) are the one encoding of a logical path; rows-key.ts derives the physical key of a row from it.
//
// `cut` runs on the ORIGINAL object and checks, before it projects anything, what a flat table would erase:
// unknown and missing members, a record that is an array and the other way round, symbol keys, non-enumerable
// own properties, accessors, exotic containers, `undefined`, keys that are not well-formed Unicode. Each member
// is read once, by its descriptor. What lies inside an entry is not the cut's: it is carried whole as `jcs`
// writes it (which refuses what is not JSON), and judged by the codec. `join` returns what the rows say, in the
// enumeration order `JSON.parse(jcs(state))` has, and does not validate with the codec or migrate: the caller
// admits the state. What `join` cannot see by itself: a map entry, an element of a set or the last element of a
// chain whose row is missing (completeness of a set of rows is the tree's, rows-tree.ts).
//
// Every refusal is a `CutError` with a code, a class (`unknown`: a part or version this library does not know,
// reported only when nothing else is wrong; `malformed`: everything else) and the path, `$`-rooted and dotted as
// the codec names it. Nothing a state or a row list can contain makes `cut` or `join` throw anything else: both
// take what they are given over once, whole, at the boundary, into owned data (`owned` for every value `cut` writes, `readRows` for `join`; a read that fails is `unreadable`, and the
// value it threw is never looked at), and judge only that. `unknown` is one verdict (`Verdict`): a tag, a member
// or a version this cut does not know, in a row or a member that is otherwise well-formed JSON.
import { jcs } from './core.js'
import { sameJson } from './json-size.js'
import { cutByBytes } from './rows-format.js'
import type { HolderState } from './state.js'
import { drained } from './util-turn.js'
import type { Pieces } from './util-turn.js'

/** The version of the cut this library writes and reads. It is the one number for everything a reader of state rows must
 *  know, the version of the family `r` of the logical rows (rows-logical.ts), and rises with any of it: version 4 is
 *  the cut of codec 17 with a row per element of the lists that name every relationship, a row per tuple and per
 *  pair of the facts of recognition, and a row per pair at rest; its rows are bound by the root of a tree. No device
 *  has stored version 1, 2 or 3; they are unknown here. */
export const CUT_VERSION = 4
/** The most bytes of UTF-8 a row's text carries (a value of the record store carries 256 KiB). */
export const FRAGMENT_BYTES = 192 * 1024

export type CutKind = 'scalar' | 'value' | 'map' | 'map2' | ListKind
/** a list cut into a row per element, or lists over the same names cut into a row per name */
export type ListKind = 'set' | 'chain' | 'flags'

/** One row kind of the table. */
export interface CutPart {
  /** the stable collection tag */
  readonly tag: string
  /** where it sits in the state */
  readonly at: readonly string[]
  readonly kind: CutKind
  /** may be absent (with the optional part it belongs to) */
  readonly optional: boolean
  /** map: the field of an entry that must equal its key */
  readonly id?: string
  /** value, set, chain, flags: the JSON form the part must have at its top (an array, a plain record) */
  readonly shape?: 'array' | 'record'
  /** flags: the lists, which are the members of the record and of each entry */
  readonly lists?: readonly string[]
}
/** a part cut by its elements */
export type ListPart = CutPart & { readonly kind: ListKind }

/** A logical path: the collection tag and the logical key segments (0 for a scalar or value, 1 for a map entry
 *  or an element of a list, 2 for an entry of a map of maps; fewer for a marker). */
export interface RowPath { readonly tag: string, readonly key: readonly string[] }
/** A row: its path, its fragment coordinates where the entry is longer than FRAGMENT_BYTES, its text. */
export interface Row { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number }, readonly text: string }

export type CutErrorCode =
  | 'version-unknown' | 'unknown-member' | 'unknown-tag'
  | 'missing' | 'not-object' | 'not-array' | 'not-json' | 'unreadable'
  | 'row-malformed' | 'key-count' | 'duplicate' | 'fragment' | 'not-canonical' | 'not-marker' | 'contradiction' | 'id-differs'
  // element: a list cut by its elements holds one that is no text, stands twice or is out of its order; chain: the
  // rows of a list do not make one chain; entry-form: the entry of a list or of the facts is not of the form its part has
  | 'element' | 'chain' | 'entry-form'

const UNKNOWN: ReadonlySet<CutErrorCode> = new Set(['version-unknown', 'unknown-member', 'unknown-tag'])

/** A state or a row list the cut refuses. `kind`: `unknown` for a part or version this library does not know. */
export class CutError extends Error {
  readonly code: CutErrorCode
  readonly kind: 'unknown' | 'malformed'
  readonly path: string
  constructor (code: CutErrorCode, path: string, message: string) {
    super(`${code} at ${path}: ${message}`)
    this.name = 'CutError'
    this.code = code
    this.kind = UNKNOWN.has(code) ? 'unknown' : 'malformed'
    this.path = path
  }
}

// ── the table ──────────────────────────────────────────────────────────

const part = (tag: string, kind: CutKind, extra: { id?: string, shape?: 'array' | 'record', optional?: true, lists?: readonly string[] } = {}): CutPart =>
  Object.freeze({ tag, at: Object.freeze(tag.split('.')), kind, optional: extra.optional === true, ...(extra.id !== undefined ? { id: extra.id } : {}), ...(extra.shape !== undefined ? { shape: extra.shape } : {}), ...(extra.lists !== undefined ? { lists: Object.freeze([...extra.lists]) } : {}) })
const ARRAY = { shape: 'array' } as const
const RECORD = { shape: 'record' } as const
const OPT = { optional: true } as const

/** Where the facts of recognition stand in the state. The parts below it are not members of the state's object but
 *  of its view by tuple and by pair (`factsBy`). */
export const FACTS = 'recognition.register.facts'

/** The cut of version 4 (codec 17: every field of state.ts). */
export const CUT: readonly CutPart[] = Object.freeze([
  part('codec', 'scalar'),
  part('commitSeq', 'scalar'),
  part('lastWhen', 'scalar'),
  part('profile', 'value', RECORD),
  part('register.labels', 'chain', ARRAY),
  part('register.pairNonces', 'map'),
  part('register.carriers', 'map'),
  part('register.devices', 'value', RECORD),
  part('register.community', 'value'),
  part('register.lineage', 'value', ARRAY),
  part('addresses.keys', 'map'),
  part('addresses.tombstones', 'chain', ARRAY),
  part('contacts', 'map', { id: 'id' }),
  part('relationships', 'map', { id: 'id' }),
  part('entryOrder.nextPos', 'scalar'),
  part('entryOrder.heads', 'chain', ARRAY),
  part('openings.count', 'scalar'),
  part('openings.led', 'map'),
  part('groups', 'map', { id: 'id' }),
  // a view once, under its digest: the row a delivery to many recipients shares
  part('trustViews.star', 'map'),
  part('trustViews.groupStar', 'map'),
  part('effects', 'map'),
  part('outbox', 'map'),
  part('duties', 'map', { id: 'id' }),
  part('rotations', 'map', { id: 'id' }),
  part('prompts', 'map', { id: 'id' }),
  part('acts', 'map', { id: 'actId' }),
  part('encounter.challenges', 'map', { id: 'value' }),
  part('encounter.records', 'map', { id: 'own' }),
  part('encounter.introductions', 'map', { id: 'key' }),
  part('encounter.offers', 'map', { id: 'id' }),
  part('encounter.designators', 'map'),
  part('encounter.declarations', 'map'),
  part('joining.preludes', 'map'),
  part('joining.invites', 'map', { id: 'credDigest' }),
  part('joining.surfaced', 'value', ARRAY),
  part('joining.declined', 'value', ARRAY),
  part('messages.records', 'map2'),
  part('messages.inbox', 'map', { id: 'id' }),
  part('messages.rates', 'map'),
  part('messages.ready', 'set', ARRAY),
  part('messages.blocked', 'set', ARRAY),
  part('sharedConnect.enactments', 'map', { id: 'id' }),
  part('logins.services', 'map'),
  part('own.records', 'map'),
  part('own.envelopes', 'map'),
  part('own.acks', 'map'),
  part('own.legacy', 'value', ARRAY),
  // the phase is always there; the register and the anchors only while it is `active`
  part('recognition.phase', 'scalar'),
  part('recognition.anchors', 'map', OPT),
  part('recognition.register.pairs', 'map', OPT),
  part(`${FACTS}.tuples`, 'map', OPT),
  part(`${FACTS}.pairs`, 'map', OPT),
  part(`${FACTS}.chainHeads`, 'value', { ...ARRAY, ...OPT }),
  part('recognition.register.rest', 'flags', { ...RECORD, ...OPT, lists: ['dormant', 'lapsed', 'awake'] }),
  part('recognition.register.old', 'scalar', OPT),
])

// What rows-diff.ts walks by (the same table, no second one) is exported below for it and marked so; nothing
// else uses it.

/** A wrapper: an object that only holds members of the table; `facts`: it is that of the facts of recognition, and
 *  its members are those of their view. For rows-diff.ts. */
export interface Node { readonly at: readonly string[], readonly members: ReadonlyMap<string, Node | CutPart>, readonly mayLack: ReadonlySet<string>, readonly facts: boolean }
/** For rows-diff.ts. */
export interface Table { readonly root: Node, readonly byTag: ReadonlyMap<string, CutPart> }

/** For rows-diff.ts. */
export const isPart = (m: Node | CutPart): m is CutPart => Object.hasOwn(m, 'kind')
/** Whether a part is cut into a row per element (`ListKind`). For rows-diff.ts and resume-room.ts. */
export const isList = (p: CutPart): p is ListPart => p.kind === 'set' || p.kind === 'chain' || p.kind === 'flags'

/** Whether the member `name` of the wrapper `node` may be lacking, where `has` says which of its members are
 *  there: it is one of the wrapper's optional members and none of them is there. The optional members of one
 *  wrapper stand together, all or none; `cut`, `join` and every other walk of the table ask here. */
export const mayBeLacking = (node: Node, name: string, has: (member: string) => boolean): boolean => {
  if (!node.mayLack.has(name)) return false
  for (const other of node.mayLack) if (has(other)) return false
  return true
}

function tableOf (parts: readonly CutPart[]): Table {
  const under = (at: readonly string[]): CutPart[] => parts.filter((p) => at.every((k, i) => p.at[i] === k))
  const allOptional = (at: readonly string[]): boolean => under(at).every((p) => p.optional)
  /** a member is optional when everything below it is and its wrapper is not optional as a whole */
  const optionalAt = (at: readonly string[]): boolean => allOptional(at) && (at.length === 1 || !allOptional(at.slice(0, -1)))
  const build = (at: readonly string[]): Node => {
    const members = new Map<string, Node | CutPart>()
    const mayLack = new Set<string>()
    for (const p of under(at)) {
      const name = p.at[at.length]
      if (members.has(name)) continue
      members.set(name, p.at.length === at.length + 1 ? p : build([...at, name]))
      if (optionalAt([...at, name])) mayLack.add(name)
    }
    return { at, members, mayLack, facts: at.join('.') === FACTS }
  }
  const byTag = new Map(parts.map((p) => [p.tag, p]))
  if (byTag.size !== parts.length) throw new TypeError('rows-cut: a tag stands twice')
  return { root: build([]), byTag }
}

const TABLES: ReadonlyMap<number, Table> = new Map([[CUT_VERSION, tableOf(CUT)]])

/** The table of a cut version; `version-unknown` for any other value. For rows-diff.ts. */
export function tableFor (version: unknown): Table {
  // the version is never formatted: it may be anything
  const t = typeof version === 'number' ? TABLES.get(version) : undefined
  if (t === undefined) throw new CutError('version-unknown', '$', 'no cut of this version')
  return t
}

// ── paths and fragments ────────────────────────────────────────────────

/** The one text encoding of a logical path: canonical JSON of [tag, ...key]. */
export const pathText = (path: RowPath): string => jcs([path.tag, ...path.key])
/** The one text encoding of a fragment: canonical JSON of [[tag, ...key], i, n]. */
export const fragText = (path: RowPath, frag: { i: number, n: number }): string => jcs([[path.tag, ...path.key], frag.i, frag.n])
/** The canonical fragmentation of a row text: one piece when it fits in FRAGMENT_BYTES, else n ≥ 2. */
export const fragmentsOf = (text: string): string[] => cutByBytes(text, FRAGMENT_BYTES)

/** The path as the codec names it: `$`, then `.segment` for each. For rows-diff.ts. */
export const show = (segments: readonly string[]): string => '$' + segments.map((k) => '.' + k).join('')

/** Whether two row lists are the same, row for row. */
export function rowsEqual (a: readonly Row[], b: readonly Row[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (pathText(x.path) !== pathText(y.path) || x.text !== y.text) return false
    if ((x.frag === undefined) !== (y.frag === undefined)) return false
    if (x.frag !== undefined && (x.frag.i !== y.frag!.i || x.frag.n !== y.frag!.n)) return false
  }
  return true
}


// ── reading at the boundary ────────────────────────────────────────────
// Everything foreign (the state, the row list) is read here and only here, each value once, into owned data. A read
// that fails (a proxy's trap, a revoked proxy, a getter that throws) is `unreadable`; the value thrown is never
// looked at, so nothing it is can escape. Everything after works on owned data, outside any catch.

const wellFormed = (s: string): boolean => (s as unknown as { isWellFormed(): boolean }).isWellFormed()

/** one reflective read of a foreign value: what it gives, or `unreadable` at `at` (a path, or a function that
 *  forms it: formed only for the refusal) */
function read<T> (at: string | (() => string), what: string, fn: () => T): T {
  try { return fn() } catch { throw new CutError('unreadable', typeof at === 'string' ? at : at(), `${what} could not be read`) }
}

const isPlainProto = (proto: unknown): boolean => proto === Object.prototype || proto === null

/**
 * The own members of a plain record, each read once by its descriptor: refuses anything that is not a plain
 * record (an array, null, a primitive, a function, a container of another prototype), and symbol keys,
 * non-enumerable members, accessors, `undefined` and keys that are not well-formed Unicode.
 */
/** For rows-diff.ts too. */
export function membersOf (o: unknown, at: readonly string[]): Array<[string, unknown]> {
  const where = show(at)
  if (o === null || typeof o !== 'object' || read(where, 'the value', () => Array.isArray(o))) throw new CutError('not-object', where, 'a record expected')
  if (!isPlainProto(read(where, 'the prototype', () => Object.getPrototypeOf(o)))) throw new CutError('not-object', where, 'a plain record expected (an exotic container)')
  const keys = read(where, 'the members', () => Reflect.ownKeys(o))
  const out: Array<[string, unknown]> = []
  for (const k of keys) {
    if (typeof k === 'symbol') throw new CutError('not-json', where, 'a symbol key')
    if (!wellFormed(k)) throw new CutError('not-json', where, 'a key that is not well-formed Unicode')
    // the member's path is formed only for a refusal: this runs once per entry of every map a commit replaced
    const d = read(() => show([...at, k]), 'the member', () => Object.getOwnPropertyDescriptor(o, k))
    if (d === undefined) throw new CutError('unreadable', show([...at, k]), 'a member that is listed and not there')
    if (!d.enumerable) throw new CutError('not-json', show([...at, k]), 'a non-enumerable own property')
    if (!Object.hasOwn(d, 'value')) throw new CutError('not-json', show([...at, k]), 'an accessor')
    if (d.value === undefined) throw new CutError('not-json', show([...at, k]), 'undefined')
    out.push([k, d.value])
  }
  return out
}

/**
 * A foreign value taken over once, whole, into owned plain data: every container is read once by its
 * descriptors (never by a getter, never enumerated twice), every primitive is judged, and what comes back shares
 * nothing with the caller. A read that fails is `unreadable`; what is no JSON (an accessor, a hole, a symbol key,
 * `undefined`, a function, a BigInt, a number that is not finite, text that is not well-formed, a container of
 * another prototype, a list with a member beside its elements, a cycle, a nesting deeper than the stack carries)
 * is `not-json`. Everything after works on the copy alone. The one take-over, for `cut` and rows-diff.ts.
 */
export function owned (v: unknown, at: readonly string[]): unknown {
  // every read of the caller's value inside is guarded and ends as a CutError, so anything else that comes out
  // is the walk's own end: a value nested deeper than the stack carries
  try { return ownedIn(v, at, new Set()) } catch (e) {
    if (e instanceof CutError) throw e
    throw new CutError('not-json', show(at), 'nested too deep')
  }
}

function ownedIn (v: unknown, at: readonly string[], above: Set<object>): unknown {
  if (v === null || typeof v === 'boolean') return v
  if (typeof v === 'string') { if (!wellFormed(v)) throw new CutError('not-json', show(at), 'text that is not well-formed Unicode'); return v }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new CutError('not-json', show(at), 'a number that is not finite'); return v }
  if (typeof v !== 'object') throw new CutError('not-json', show(at), 'no JSON value')
  const where = show(at)
  if (above.has(v)) throw new CutError('not-json', where, 'a cycle')
  const array = read(where, 'the value', () => Array.isArray(v))
  const proto: unknown = read(where, 'the prototype', () => Object.getPrototypeOf(v))
  if (array ? proto !== Array.prototype : !isPlainProto(proto)) throw new CutError('not-json', where, 'a container of another prototype')
  above.add(v)
  let out: unknown
  if (array) {
    const length = read(where, 'the length', () => Object.getOwnPropertyDescriptor(v, 'length'))?.value as unknown
    if (!Number.isSafeInteger(length) || (length as number) < 0) throw new CutError('unreadable', where, 'a list without a length')
    // a list holds its elements and its length and nothing else: a further own member (a name, a symbol) has
    // no place in JSON and would vanish in the text
    const keys = read(where, 'the members', () => Reflect.ownKeys(v))
    if (keys.length !== (length as number) + 1) throw new CutError('not-json', where, 'a list with a member that is no element (or with a hole)')
    const list: unknown[] = []
    for (let i = 0; i < (length as number); i++) {
      const here = [...at, String(i)]
      const d = read(() => show(here), 'the member', () => Object.getOwnPropertyDescriptor(v, String(i)))
      if (d === undefined) throw new CutError('not-json', show(here), 'a hole')
      if (!Object.hasOwn(d, 'value')) throw new CutError('not-json', show(here), 'an accessor')
      if (d.value === undefined) throw new CutError('not-json', show(here), 'undefined')
      list.push(ownedIn(d.value, here, above))
    }
    out = list
  } else {
    out = record(membersOf(v, at).map(([k, x]): [string, unknown] => [k, ownedIn(x, [...at, k], above)]), at)
  }
  above.delete(v)
  return out
}

/** the canonical text of owned data (`owned`): nothing of the caller is read here. For rows-diff.ts too. */
export function textOf (own: unknown, at: readonly string[]): string {
  try { return jcs(own) } catch { throw new CutError('not-json', show(at), 'no JSON value') }
}

/** The form the table names at the top of a value row, for `cut` (on the state) and `join` (on the parsed text):
 *  one rule for both (and rows-diff.ts). */
export function checkShape (p: CutPart, v: unknown, where: string): void {
  if (p.shape === undefined) return
  const array = read(where, 'the value', () => Array.isArray(v))
  if (p.shape === 'array') {
    if (!array || read(where, 'the prototype', () => Object.getPrototypeOf(v)) !== Array.prototype) throw new CutError('not-array', where, 'an array expected')
    return
  }
  if (v === null || typeof v !== 'object' || array || !isPlainProto(read(where, 'the prototype', () => Object.getPrototypeOf(v)))) throw new CutError('not-object', where, 'a plain record expected')
}

/** An entry of a map whose table names an id field carries its key there: one rule for `cut` (on the owned copy),
 *  `join` (on the parsed text) and rows-diff.ts. `own` is owned or parsed data, never a caller's object. */
export function checkId (p: CutPart, key: string, own: unknown, where: string): void {
  if (p.id === undefined) return
  if (own === null || typeof own !== 'object' || Array.isArray(own) || !Object.hasOwn(own, p.id) || (own as Record<string, unknown>)[p.id] !== key) {
    throw new CutError('id-differs', where, `the entry's ${p.id} is not its key`)
  }
}

/**
 * The one verdict of a refusal (build rule 9). Something malformed is the answer as soon as it is found; an
 * unknown part (a member, a tag) is held until everything else has been judged and is the answer only then.
 * For rows-diff.ts too.
 */
export class Verdict {
  #unknown: CutError | null = null
  unknown (e: CutError): void { this.#unknown ??= e }
  /** after everything else was judged: the unknown part, if one was found */
  settle (): void { if (this.#unknown !== null) throw this.#unknown }
}

// ── lists cut by their elements ────────────────────────────────────────

const ascending = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** A list of texts (owned), each once, and in ascending order where `sorted` asks for it: what a list cut by its
 *  elements must be, or the rows would give back another one. The rule of the codec's `set(str)` and `sortedSet`. */
function textsOf (own: unknown, at: readonly string[], sorted: boolean): string[] {
  const where = show(at)
  if (!Array.isArray(own)) throw new CutError('not-array', where, 'an array expected')
  own.forEach((x, i) => { if (typeof x !== 'string') throw new CutError('element', `${where}[${i}]`, 'a text expected') })
  if (new Set(own).size !== own.length) throw new CutError('element', where, 'an element stands twice')
  if (sorted) for (let i = 1; i < own.length; i++) if (!(own[i - 1] < own[i])) throw new CutError('element', `${where}[${i}]`, 'ascending order expected')
  return own as string[]
}

/** How much a list of texts is, as work (util-turn.ts). */
const sizeOf = (list: readonly string[]): number => list.reduce((n, x) => n + x.length, 0)

/** The list at part `p` (of flags: the record of them), taken over once and judged. For rows-diff.ts too. */
export const listOf = (p: ListPart, v: unknown, verdict: Verdict): unknown => drained(listPieces(p, v, verdict))
/** What `listOf` does, in pieces: a list is one, whatever its length. */
function* listPieces (p: ListPart, v: unknown, verdict: Verdict): Pieces<unknown> {
  if (p.kind === 'flags') return record(Object.entries(yield* readMembers(v, p.at, Object.fromEntries(p.lists!.map((name) => [name, 'names'])), verdict)), p.at)
  const own = owned(v, p.at)
  checkShape(p, own, show(p.at))
  const list = textsOf(own, p.at, p.kind === 'set')
  yield sizeOf(list)
  return list
}

/** The entries of what `listOf` gives, by element: what each row says. For rows-diff.ts and resume-room.ts too. */
export function elementsOf (p: ListPart, own: unknown): Map<string, unknown> {
  if (p.kind === 'flags') return entriesOf(own as Members, flagsOf(p))
  const list = own as readonly string[]
  return new Map(list.map((x, i) => [x, p.kind === 'set' ? true : i === 0 ? null : list[i - 1]]))
}

/** The inverse of `elementsOf`: what the rows of the part say. */
const listFrom = (p: ListPart, entries: ReadonlyMap<string, unknown>, verdict: Verdict): unknown =>
  p.kind === 'set' ? setOf(p, entries) : p.kind === 'chain' ? chainOf(p, entries) : record(membersFrom(flagsOf(p), entries, p.at, p.at, verdict), p.at)

/** The list of a `set` from its rows. */
function setOf (p: CutPart, entries: ReadonlyMap<string, unknown>): string[] {
  for (const [x, v] of entries) if (v !== true) throw new CutError('entry-form', show([...p.at, x]), 'the row of an element says `true`')
  return [...entries.keys()].sort(ascending)
}

/** The list of a `chain` from its rows: they are taken only as exactly one chain that covers all of them. */
function chainOf (p: CutPart, entries: ReadonlyMap<string, unknown>): string[] {
  const no = (x: string, why: string): never => { throw new CutError('chain', show([...p.at, x]), why) }
  const firsts: string[] = [], successor = new Map<string, string>()
  for (const [x, before] of entries) {
    if (before === null) {
      if (firsts.length > 0) no(x, 'a second first element')
      firsts.push(x)
      continue
    }
    if (typeof before !== 'string') throw new CutError('entry-form', show([...p.at, x]), 'the row of an element names its predecessor, or null')
    if (!entries.has(before)) no(x, 'the predecessor has no row')
    if (successor.has(before)) no(x, 'two elements name one predecessor')
    successor.set(before, x)
  }
  const list: string[] = []
  for (let x = firsts.at(0); x !== undefined; x = successor.get(x)) list.push(x)
  // every element has one predecessor and is one's: what the walk from the first did not reach stands in a cycle
  if (list.length !== entries.size) throw new CutError('chain', show(p.at), 'the rows are not one chain: a cycle')
  return list
}

// ── entries by name ────────────────────────────────────────────────────
// A record whose members are lists of names and records by name, turned into one entry per name that any of them has.
// The facts of recognition are two such records, `flags` are one with lists alone.

/** such a record as read: a member is a list of names, a record by name, or a value that is no part of it */
type Members = Readonly<Record<string, unknown>>
/** What an entry says: `flags`, for each a member of the entry the list it is read from, `true` where the list holds
 *  the name, `false` where it does not; `carried`, the records whose entry stands in it under the record's name. */
interface EntryForm { readonly flags: Readonly<Record<string, string>>, readonly carried: readonly string[] }
const flagsOf = (p: ListPart): EntryForm => ({ flags: Object.fromEntries(p.lists!.map((name) => [name, name])), carried: [] })

/** Such a record of a foreign state, taken over once: `form` says each member it must have. `before`: that of an
 *  admitted snapshot; what is the same object as there is not read again (rows-diff.ts). In pieces: a list of names is
 *  one, whatever its length, and so is an entry of a record. */
function* readMembers (v: unknown, at: readonly string[], forms: Readonly<Record<string, 'names' | 'record' | 'value'>>, verdict: Verdict, before: Members | null = null): Pieces<Members> {
  const have = new Map(membersOf(v, at))
  for (const [k, x] of have) {
    if (Object.hasOwn(forms, k)) continue
    owned(x, [...at, k])
    verdict.unknown(new CutError('unknown-member', show([...at, k]), 'a member the cut does not know'))
  }
  const out: Record<string, unknown> = {}
  for (const [name, form] of Object.entries(forms)) {
    const here = [...at, name]
    if (!have.has(name)) throw new CutError('missing', show(here), 'a member the cut requires')
    const x = have.get(name), was = before === null ? undefined : before[name]
    if (x === was && was !== undefined) { out[name] = was; continue }
    if (form === 'names') { const list = textsOf(owned(x, here), here, true); out[name] = list; yield sizeOf(list) }
    else if (form === 'value') out[name] = owned(x, here)
    else {
      const old = (was ?? {}) as Record<string, unknown>
      const entries: Array<[string, unknown]> = []
      for (const [k, e] of membersOf(x, here)) { entries.push([k, Object.hasOwn(old, k) && old[k] === e ? e : owned(e, [...here, k])]); yield k.length }
      out[name] = record(entries, here)
    }
  }
  return out
}

/** The entries by name, `only`: those of these names. Shares the values the record carries. */
function entriesOf (m: Members, form: EntryForm, only?: ReadonlySet<string>): Map<string, Record<string, unknown>> {
  const entries = new Map<string, Record<string, unknown>>()
  const flags = Object.entries(form.flags)
  const at = (k: string): Record<string, unknown> => {
    let e = entries.get(k)
    if (e === undefined) { e = Object.fromEntries(flags.map(([flag]) => [flag, false])); entries.set(k, e) }
    return e
  }
  for (const [flag, list] of flags) for (const k of m[list] as readonly string[]) if (only === undefined || only.has(k)) at(k)[flag] = true
  for (const name of form.carried) { const r = m[name] as Record<string, unknown>; for (const k of only ?? Object.keys(r)) if (Object.hasOwn(r, k)) at(k)[name] = r[k] }
  return entries
}

/** an entry that differs: its key, what it was and what it is (undefined: no entry) */
type Changed = [key: string, was: unknown, is: unknown]
/** The entries in which two such records differ, as `changedEntries` gives them. Only a member that is another object
 *  is compared, and only the entries that differ are made: a tick asks once for every probe it forgets. */
function changedOf (form: EntryForm, was: Members, is: Members): Changed[] {
  const names = new Set<string>()
  for (const list of Object.values(form.flags)) {
    if (was[list] === is[list]) continue
    const a = new Set(was[list] as readonly string[]), b = new Set(is[list] as readonly string[])
    for (const k of a) if (!b.has(k)) names.add(k)
    for (const k of b) if (!a.has(k)) names.add(k)
  }
  for (const name of form.carried) {
    if (was[name] === is[name]) continue
    const a = was[name] as Record<string, unknown>, b = is[name] as Record<string, unknown>
    for (const k of Object.keys(a)) if (!Object.hasOwn(b, k) || !sameJson(a[k], b[k])) names.add(k)
    for (const k of Object.keys(b)) if (!Object.hasOwn(a, k)) names.add(k)
  }
  if (names.size === 0) return []
  const before = entriesOf(was, form, names), after = entriesOf(is, form, names)
  return [...names].map((k) => [k, before.get(k), after.get(k)])
}

/** The members from the entries of the rows: the inverse of `entriesOf`; the rows stand under `at`, the members under
 *  `to`. An entry that says nothing is refused: nothing is cut to it. */
function membersFrom (form: EntryForm, entries: Iterable<readonly [string, unknown]>, at: readonly string[], to: readonly string[], verdict: Verdict): Array<[string, unknown]> {
  const flags = Object.entries(form.flags), names = new Map(flags.map(([, list]): [string, string[]] => [list, []]))
  const records = new Map(form.carried.map((name): [string, Array<[string, unknown]>] => [name, []]))
  for (const [k, e] of entries) {
    const where = show([...at, k])
    const no = (why: string): never => { throw new CutError('entry-form', where, why) }
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return no('a record expected')
    const entry = e as Record<string, unknown>
    let says = false
    for (const [flag, list] of flags) {
      if (!Object.hasOwn(entry, flag) || typeof entry[flag] !== 'boolean') no(`${flag} says true or false`)
      if (entry[flag] === true) { names.get(list)!.push(k); says = true }
    }
    for (const name of form.carried) if (Object.hasOwn(entry, name)) { records.get(name)!.push([k, entry[name]]); says = true }
    for (const m of Object.keys(entry)) if (!Object.hasOwn(form.flags, m) && !records.has(m)) verdict.unknown(new CutError('unknown-member', `${where}.${m}`, 'a member the cut does not know'))
    if (!says && Object.keys(entry).length === flags.length) no('an entry that says nothing')
  }
  return [...[...names].map(([name, ks]): [string, unknown] => [name, ks.sort(ascending)]), ...[...records].map(([name, es]): [string, unknown] => [name, record(es, [...to, name])])]
}

// ── the facts of recognition ───────────────────────────────────────────
// In the state (trust/recognition.ts `RecognitionFacts`) the facts are lists and records, each over all tuples or all
// pairs of tuples. In rows they are, under FACTS:
//
//   tuples      one entry per tuple that any of these names: whether it is held (`held`: it stands in `tuples`) and
//               gone (`gone`), and what `candidates` and `probes` have under it
//   pairs       one entry per pair that any of these names: whether it is `united` and `acknowledged`, and what `owed`
//               and `chained` have under it
//   chainHeads  one value: the heads of the chains of an earlier version, a list only an upgrade and a removal write
//
// Three places where rows could give back other facts than were cut:
//
//   no entry, or an empty list   a tuple without an entry in `candidates` has the candidates its holder's openings
//               say, one with `[]` has none; and one without an entry in `probes` has no probe kept, one with `[]` a
//               probe that names nothing. So an entry has the member exactly where the record has one: `factsBy` copies it
//               by `hasOwn`, `factsOf` puts it back by `hasOwn`, and nothing reads "no member" as an empty list
//   named and not held   the form lets `candidates`, `probes` and `gone` name a tuple that `tuples` does not. The codec
//               refuses such facts, for each of the three (codec.ts `recognitionOf`; rows-cut-lists.test.mjs shows it);
//               rows that hid them would hand it others that it takes. So `held` is a member of its own, and always
//               there: an entry never means that its tuple is held
//   order       `tuples`, `gone`, `united`, `acknowledged` are ascending with no element twice (codec.ts `recognitionShape`,
//               `sortedSet`; `readFacts` refuses any other), so the order of the keys is theirs. The lists inside an
//               entry, and `chainHeads`, are carried as they stand
//
// A pair is the text `a+b` of its two tuples in the state, and its key in a row is that same text, so two pairs have two
// keys whatever a tuple is named. (And the text names one pair: the codec takes no tuple with a `+` in it, `pairLabel`.)
//
// `pairs` is not `recognition.register.pairs`, which holds exactly one record for each pair owed. The rules between
// entries (an end of a pair is held, a pair united is owed, …) are the codec's, on the joined state.

/** The facts as read: the lists judged, the records' entries carried whole. */
export interface Facts {
  readonly tuples: readonly string[], readonly candidates: Readonly<Record<string, unknown>>, readonly probes: Readonly<Record<string, unknown>>
  readonly united: readonly string[], readonly owed: Readonly<Record<string, unknown>>, readonly acknowledged: readonly string[]
  readonly chained: Readonly<Record<string, unknown>>, readonly chainHeads: unknown, readonly gone: readonly string[]
}
/** the members of the facts, as they are read: a list of names, a record by name, or a value carried whole */
const FACT_MEMBERS: Readonly<Record<keyof Facts, 'names' | 'record' | 'value'>> = Object.freeze({
  tuples: 'names', candidates: 'record', probes: 'record', united: 'names', owed: 'record', acknowledged: 'names', chained: 'record', chainHeads: 'value', gone: 'names',
})
/** the entries of the view, by the part whose rows they are */
const FACT_ENTRIES = Object.freeze({
  tuples: { flags: { held: 'tuples', gone: 'gone' }, carried: ['candidates', 'probes'] },
  pairs: { flags: { united: 'united', acknowledged: 'acknowledged' }, carried: ['owed', 'chained'] },
}) satisfies Readonly<Record<'tuples' | 'pairs', EntryForm>>
export type FactPart = keyof typeof FACT_ENTRIES
/** For rows-diff.ts and resume-room.ts too. */
export const FACT_PARTS = Object.freeze(['tuples', 'pairs'] as const)

/** The facts of a foreign state, taken over once (`readMembers`). */
export const readFacts = (v: unknown, verdict: Verdict, before: Facts | null = null): Facts => drained(factPieces(v, verdict, before))
function* factPieces (v: unknown, verdict: Verdict, before: Facts | null = null): Pieces<Facts> {
  return (yield* readMembers(v, FACTS.split('.'), FACT_MEMBERS, verdict, before as Members | null)) as unknown as Facts
}

/** The facts by tuple or by pair: what is cut into rows. Shares the values the facts carry. */
export const factsBy = (f: Facts, part: FactPart): Map<string, unknown> => entriesOf(f as unknown as Members, FACT_ENTRIES[part])

/** The entries by tuple or by pair in which two facts differ. For resume-room.ts. */
export const changedFacts = (was: Facts, is: Facts, part: FactPart): Changed[] => changedOf(FACT_ENTRIES[part], was as unknown as Members, is as unknown as Members)

/** The facts from the entries of the rows: the inverse of `factsBy`. */
function factsOf (view: Record<string, unknown>, verdict: Verdict): Record<string, unknown> {
  const at = FACTS.split('.')
  return record([['chainHeads', view.chainHeads], ...FACT_PARTS.flatMap((part) => membersFrom(FACT_ENTRIES[part], Object.entries(view[part] as Record<string, unknown>), [...at, part], at, verdict))], at)
}

/** The entries in which two collections of entries differ, each with what it was and is (undefined: no entry). An
 *  entry whose members are the same objects is not read. For rows-diff.ts and resume-room.ts. */
export function changedEntries (before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>): Changed[] {
  const out: Changed[] = []
  for (const [k, is] of after) if (!before.has(k)) out.push([k, undefined, is]); else if (!sameJson(before.get(k), is)) out.push([k, before.get(k), is])
  for (const [k, was] of before) if (!after.has(k)) out.push([k, was, undefined])
  return out
}

// ── cut ────────────────────────────────────────────────────────────────

/** The rows of one entry: its path, and its text as one row or as its canonical fragments; frozen. The one place
 *  that makes rows (cut, and rows-diff.ts for what changed). */
export function rowsOf (tag: string, key: readonly string[], text: string): Row[] {
  const path: RowPath = Object.freeze({ tag, key: Object.freeze([...key]) })
  const parts = fragmentsOf(text)
  if (parts.length === 1) return [Object.freeze({ path, text })]
  return parts.map((t, i) => Object.freeze({ path, frag: Object.freeze({ i, n: parts.length }), text: t }))
}

function emit (out: Array<{ pt: string, row: Row }>, tag: string, key: readonly string[], text: string): void {
  const rows = rowsOf(tag, key, text)
  const pt = pathText(rows[0].path)
  for (const row of rows) out.push({ pt, row })
}

/** A scalar or value part of `cut` and rows-diff.ts: taken over once; the form and the text judged on the copy. */
export function partText (p: CutPart, v: unknown): string {
  const own = owned(v, p.at)
  checkShape(p, own, show(p.at))
  return textOf(own, p.at)
}

/** A map entry of `cut` and rows-diff.ts: taken over once, its id checked on the copy, its canonical text. */
export function entryText (p: CutPart, key: readonly string[], v: unknown): string {
  const at = [...p.at, ...key]
  const own = owned(v, at)
  if (key.length === 1) checkId(p, key[0], own, show(at))
  return textOf(own, at)
}

function* cutPart (p: CutPart, v: unknown, out: Array<{ pt: string, row: Row }>, verdict: Verdict): Pieces<void> {
  if (p.kind === 'scalar' || p.kind === 'value') { const text = partText(p, v); emit(out, p.tag, [], text); yield text.length; return }
  if (isList(p)) { yield* cutEntries(p, elementsOf(p, yield* listPieces(p, v, verdict)), out); return }
  const entries = membersOf(v, p.at)
  if (entries.length === 0) { emit(out, p.tag, [], '{}'); return }
  for (const [k, e] of entries) {
    if (p.kind === 'map') { const text = entryText(p, [k], e); emit(out, p.tag, [k], text); yield text.length; continue }
    const inner = membersOf(e, [...p.at, k])
    if (inner.length === 0) { emit(out, p.tag, [k], '{}'); yield k.length; continue }
    for (const [j, x] of inner) { const text = entryText(p, [k, j], x); emit(out, p.tag, [k, j], text); yield text.length }
  }
}

/** The rows of a list by its elements, or of a map of the facts: `entries` is owned data; none is the marker. The key counts as
 *  work beside the text: the text of an element may be no more than `true`. */
function* cutEntries (p: CutPart, entries: ReadonlyMap<string, unknown>, out: Array<{ pt: string, row: Row }>): Pieces<void> {
  if (entries.size === 0) { emit(out, p.tag, [], '{}'); return }
  for (const [k, x] of entries) { const text = textOf(x, [...p.at, k]); emit(out, p.tag, [k], text); yield k.length + text.length }
}

/**
 * Cut a state into its rows, in the order of their `pathText` (fragments by index). Refuses with a `CutError`
 * (see the head of this file); an unknown member is the answer only when nothing else is wrong.
 */
export function cut (state: unknown, version: number = CUT_VERSION): Row[] { return drained(cutPieces(state, version)) }

/** What `cut` does, in pieces (util-turn.ts): an entry each, whatever kind of part it stands in; a list is read whole in
 *  one, and the rows are sorted in one at the end. `state` is the caller's own and does not change
 *  before the end. Internal: rows-move-logical.ts. */
export function* cutPieces (state: unknown, version: number = CUT_VERSION): Pieces<Row[]> {
  const table = tableFor(version)
  const out: Array<{ pt: string, row: Row }> = []
  const verdict = new Verdict()
  const walk = function* (node: Node, o: unknown): Pieces<void> {
    if (node.facts) {
      const facts = yield* factPieces(o, verdict)
      for (const part of FACT_PARTS) yield* cutEntries(node.members.get(part) as CutPart, factsBy(facts, part), out)
      yield* cutPart(node.members.get('chainHeads') as CutPart, facts.chainHeads, out, verdict)
      return
    }
    const have = new Map(membersOf(o, node.at))
    for (const [k, v] of have) {
      if (node.members.has(k)) continue
      // what this cut does not know is unknown only if it is JSON; else the state is malformed
      owned(v, [...node.at, k])
      verdict.unknown(new CutError('unknown-member', show([...node.at, k]), 'a member the cut does not know'))
    }
    for (const [name, m] of node.members) {
      if (!have.has(name)) {
        if (mayBeLacking(node, name, (k) => have.has(k))) continue
        throw new CutError('missing', show([...node.at, name]), 'a member the cut requires')
      }
      const v = have.get(name)
      if (isPart(m)) yield* cutPart(m, v, out, verdict)
      else yield* walk(m, v)
    }
  }
  yield* walk(table.root, state)
  verdict.settle()
  // a stable sort: the fragments of one path stay in their order
  out.sort((a, b) => (a.pt < b.pt ? -1 : a.pt > b.pt ? 1 : 0))
  return out.map((x) => x.row)
}

// ── join ───────────────────────────────────────────────────────────────

/** A row as read: every field read once into owned data and checked for form. */
interface Read { tag: string, key: string[], frag: { i: number, n: number } | null, text: string, at: string }

/** an object that is not an array, read safely */
const isRecordAt = (x: unknown, where: string): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !read(where, 'the value', () => Array.isArray(x))
/** a member of a foreign object, read once */
const field = (o: Record<string, unknown>, k: string, where: string): unknown => read(where, `the member ${k}`, () => o[k])

function readRow (r: unknown, index: number): Read {
  const where = `rows[${index}]`
  const bad = (why: string): never => { throw new CutError('row-malformed', where, why) }
  if (!isRecordAt(r, where)) return bad('a row is an object')
  const path = field(r, 'path', where), frag = field(r, 'frag', where), text = field(r, 'text', where)
  if (!isRecordAt(path, where)) return bad('a path is an object')
  const tag = field(path, 'tag', where), keyIn = field(path, 'key', where)
  if (typeof tag !== 'string' || !wellFormed(tag)) return bad('a tag is well-formed text')
  if (keyIn === null || typeof keyIn !== 'object' || !read(where, 'the key', () => Array.isArray(keyIn))) return bad('a key is a list')
  const length = read(where, 'the key', () => (keyIn as unknown[]).length)
  if (!Number.isSafeInteger(length) || length < 0) return bad('a key is a list')
  const key: string[] = []
  for (let i = 0; i < length; i++) {
    const k = read(where, 'a key segment', () => (keyIn as unknown[])[i])
    if (typeof k !== 'string' || !wellFormed(k)) return bad('a key segment is well-formed text')
    key.push(k)
  }
  if (typeof text !== 'string' || !wellFormed(text)) return bad('a row text is well-formed text')
  let f: Read['frag'] = null
  if (frag !== undefined) {
    if (!isRecordAt(frag, where)) return bad('fragment coordinates are an object')
    const i = field(frag, 'i', where), n = field(frag, 'n', where)
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(n)) return bad('fragment coordinates are whole numbers')
    f = { i: i as number, n: n as number }
  }
  return { tag, key, frag: f, text, at: show([tag, ...key]) }
}

/** How deep `inOrder` follows a value; a deeper one is left to `jcs`. */
const ORDER_DEPTH = 64

/** Whether every record in a parsed JSON value enumerates its members in the order `jcs` writes them (ascending
 *  UTF-16 units), down to `depth` levels of containers; false for a value nested deeper. */
function inOrder (v: unknown, depth: number): boolean {
  if (v === null || typeof v !== 'object') return true
  if (depth === 0) return false
  if (Array.isArray(v)) {
    for (const x of v) if (typeof x === 'object' && !inOrder(x, depth - 1)) return false
    return true
  }
  let last: string | null = null
  for (const k of Object.keys(v)) {
    if (last !== null && last >= k) return false
    last = k
    const x = (v as Record<string, unknown>)[k]
    if (typeof x === 'object' && !inOrder(x, depth - 1)) return false
  }
  return true
}

/**
 * Whether `text` is the canonical form (`jcs`) of `value`, which was parsed from it. The answer is always that of
 * `jcs(value) === text`; throws where `jcs` throws.
 *
 * Most texts are judged without `jcs`. On what `JSON.parse` returned, `JSON.stringify` differs from `jcs` in three
 * things only: it writes members in enumeration order (excluded by `inOrder`), a string that is not well-formed as
 * an escape `\ud…` where `jcs` throws (excluded where the text holds no such escape), and a number that is not
 * finite (`1e999`) as `null` where `jcs` throws (then it is not the text). Where all three are excluded and it
 * gives the text, `jcs` gives it too. Everything else, a value nested deeper than ORDER_DEPTH included (`jcs` may
 * end on the stack), is judged by `jcs` itself: no text is refused here.
 */
function isCanonical (text: string, value: unknown): boolean {
  if (!text.includes('\\ud') && inOrder(value, ORDER_DEPTH) && JSON.stringify(value) === text) return true
  return jcs(value) === text
}

/** The row list read once, row by row, into owned data. */
function readRows (rows: unknown): Read[] {
  if (rows === null || typeof rows !== 'object' || !read('rows', 'the list', () => Array.isArray(rows))) throw new CutError('row-malformed', 'rows', 'a list of rows expected')
  const length = read('rows', 'the list', () => (rows as unknown[]).length)
  if (!Number.isSafeInteger(length) || length < 0) throw new CutError('row-malformed', 'rows', 'a list of rows expected')
  const out: Read[] = []
  for (let i = 0; i < length; i++) out.push(readRow(read(`rows[${i}]`, 'the row', () => (rows as unknown[])[i]), i))
  return out
}

/** what one part's rows say, gathered */
interface Gathered {
  value?: unknown
  marker: boolean
  entries: Map<string, unknown>
  /** map2: outer key → inner markers and entries */
  inner: Map<string, { marker: boolean, entries: Map<string, unknown> }>
}

/** a record with members inserted in the order `jcs` writes them, so that it enumerates as the parsed text does
 *  (integer-like keys first, as JavaScript lists them); `__proto__` becomes an own member. Two entries for one
 *  member are refused, never one written over the other. */
function record (entries: Iterable<[string, unknown]>, at: readonly string[]): Record<string, unknown> {
  const o: Record<string, unknown> = {}
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  for (const [k, v] of sorted) {
    if (Object.hasOwn(o, k)) throw new CutError('duplicate', show([...at, k]), 'two rows for one member')
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return o
}

/**
 * Join rows into a state: refuses (CutError) what is not the cut of some state, then builds the state, observably
 * identical to `JSON.parse(jcs(state))` of the state they were cut from. No codec, no migration. A map entry whose
 * row is missing is not seen here (see the head of this file).
 */
export function join (rows: readonly Row[], version: number = CUT_VERSION): HolderState {
  const table = tableFor(version)
  const verdict = new Verdict()
  // group by path: one plain row, or the fragments of one text
  const groups = new Map<string, { tag: string, key: string[], at: string, plain: string | null, frags: Map<number, Read> }>()
  for (const r of readRows(rows)) {
    const pt = pathText({ tag: r.tag, key: r.key })
    let g = groups.get(pt)
    if (g === undefined) { g = { tag: r.tag, key: r.key, at: r.at, plain: null, frags: new Map() }; groups.set(pt, g) }
    if (r.frag === null) {
      if (g.plain !== null || g.frags.size > 0) throw new CutError('duplicate', r.at, 'the same path twice')
      g.plain = r.text
    } else {
      if (g.plain !== null) throw new CutError('duplicate', r.at, 'the same path twice (a row and fragments)')
      if (g.frags.has(r.frag.i)) throw new CutError('duplicate', r.at, `fragment ${r.frag.i} twice`)
      g.frags.set(r.frag.i, r)
    }
  }
  const gathered = new Map<CutPart, Gathered>()
  for (const g of groups.values()) {
    // the text: a plain row within the bound, or the canonical fragmentation of one text
    let text: string
    if (g.plain !== null) {
      if (fragmentsOf(g.plain).length !== 1) throw new CutError('fragment', g.at, `a row text over ${FRAGMENT_BYTES} bytes is not cut into fragments`)
      text = g.plain
    } else {
      const fs = [...g.frags.values()]
      const n = fs[0].frag!.n
      if (n < 2) throw new CutError('fragment', g.at, 'a fragmented text has at least two fragments')
      if (fs.some((f) => f.frag!.n !== n)) throw new CutError('fragment', g.at, 'fragments of one text with differing counts')
      if (fs.some((f) => f.frag!.i < 0 || f.frag!.i >= n)) throw new CutError('fragment', g.at, 'a fragment index out of range')
      if (fs.length !== n) throw new CutError('fragment', g.at, `${fs.length} of ${n} fragments`)
      const parts: string[] = []
      for (let i = 0; i < n; i++) parts.push(g.frags.get(i)!.text)
      text = parts.join('')
      const canonical = fragmentsOf(text)
      if (canonical.length !== n || canonical.some((c, i) => c !== parts[i])) throw new CutError('fragment', g.at, 'the fragments are not the canonical cut of their text')
    }
    // the text is the canonical form of what it parses to (no white space, no member twice, numbers as jcs writes
    // them): judged for every row, an unknown tag included, before the tag is looked up
    let value: unknown
    try { value = JSON.parse(text) } catch { throw new CutError('not-canonical', g.at, 'the row text is no JSON') }
    let canonical: boolean
    try { canonical = isCanonical(text, value) } catch { throw new CutError('not-canonical', g.at, 'the row text has no canonical form') }
    if (!canonical) throw new CutError('not-canonical', g.at, 'the row text is not the canonical form of its content')
    const p = table.byTag.get(g.tag)
    if (p === undefined) { verdict.unknown(new CutError('unknown-tag', g.at, 'a tag the cut does not know')); continue }
    const k = g.key.length
    const max = p.kind === 'map' || isList(p) ? 1 : p.kind === 'map2' ? 2 : 0
    if (k > max) throw new CutError('key-count', g.at, `a ${p.kind} row has at most ${max} key segments`)
    let got = gathered.get(p)
    if (got === undefined) { got = { marker: false, entries: new Map(), inner: new Map() }; gathered.set(p, got) }
    if (p.kind === 'scalar' || p.kind === 'value') {
      checkShape(p, value, g.at)
      got.value = value
      continue
    }
    const isMarker = k < max
    if (isMarker && text !== '{}') throw new CutError('not-marker', g.at, 'a row with fewer key segments than an entry is the marker {}')
    if (k === 0) { got.marker = true; continue }
    if (p.kind === 'map' || isList(p)) {
      checkId(p, g.key[0], value, g.at)
      got.entries.set(g.key[0], value)
      continue
    }
    let inner = got.inner.get(g.key[0])
    if (inner === undefined) { inner = { marker: false, entries: new Map() }; got.inner.set(g.key[0], inner) }
    if (k === 1) inner.marker = true
    else inner.entries.set(g.key[1], value)
  }
  // contradictions: a marker beside entries of the same map
  for (const [p, got] of gathered) {
    if (got.marker && (got.entries.size > 0 || got.inner.size > 0)) throw new CutError('contradiction', show(p.at), 'an empty marker beside entries')
    for (const [k, inner] of got.inner) if (inner.marker && inner.entries.size > 0) throw new CutError('contradiction', show([...p.at, k]), 'an empty marker beside entries')
  }
  const present = (node: Node): boolean => [...node.members.values()].some((m) => (isPart(m) ? gathered.has(m) : present(m)))
  const build = (node: Node): Record<string, unknown> => {
    const out: Array<[string, unknown]> = []
    const has = (m: Node | CutPart): boolean => (isPart(m) ? gathered.has(m) : present(m))
    for (const [name, m] of node.members) {
      if (!has(m)) {
        if (mayBeLacking(node, name, (k) => has(node.members.get(k)!))) continue
        throw new CutError('missing', show([...node.at, name]), 'a part the cut requires has no row')
      }
      if (!isPart(m)) { out.push([name, build(m)]); continue }
      const got = gathered.get(m)!
      if (m.kind === 'scalar' || m.kind === 'value') out.push([name, got.value])
      else if (isList(m)) out.push([name, listFrom(m, got.entries, verdict)])
      else if (m.kind === 'map') out.push([name, record(got.entries, m.at)])
      else out.push([name, record([...got.inner].map(([k, inner]) => [k, record(inner.entries, [...m.at, k])]), m.at)])
    }
    const built = record(out, node.at)
    return node.facts ? factsOf(built, verdict) : built
  }
  const state = build(table.root)
  verdict.settle()
  return state as unknown as HolderState
}
