// rows-diff — what one commit changes, in the terms of the cut, and the next admitted snapshot (fine sketch "the
// holder state as rows", 12.1; step 5 of 12.10). Private: in no entry point, and nothing uses it yet. Pure: no
// I/O, no codec, no validation beyond the cut's own refusals (admitting the result is the caller's, a later step).
//
// `diff(before, next)` takes the snapshot an attempt started from (`before`: owned, deep frozen, canonical, the
// tree the engine holds: `JSON.parse(jcs(s))` of an admitted state) and the act's result (`next`: foreign, it may
// share any part of `before` and hold new objects anywhere). It walks the table `CUT` of rows-cut.ts, the same
// table `cut` walks, and gives two things in one pass, from one decision per row:
//
//   changes  the rows that differ between `cut(before)` and `cut(next)`, per logical path: a `put` with the
//            entry's canonical text and its rows as `cut` makes them (fragments included), or a `del`, each naming
//            the old rows it leaves stale, so that a store applies them knowing no old row; in the order of
//            `pathText`. Marker rows of empty maps and empty inner maps appear and go as `cut` has them.
//   state    the next snapshot: observably `JSON.parse(jcs(next))` (members in the same enumeration order at every
//            level), deep frozen; every subtree not on the path of a change is the very object of `before`; the
//            containers on such a path are fresh; a changed entry is the value parsed from its canonical text, so
//            nothing of `next`'s objects is kept; a new key is placed in canonical order among the members that
//            stay, whose values are not rebuilt.
//
// Lists cut into a row per element, and the facts of recognition (rows-cut.ts), are no containers of rows in the state:
// where the object at such a place is another one, its entries are compared with those of `before` (`entries`), as
// `cut` would write them. A list with a change is put into the snapshot whole, fresh; of the facts, a member or an
// entry of a record that did not change stays the object it was.
//
// The one decision (`row`): an entry that is the same object (for a scalar: the same value) as in `before` is
// unchanged, one comparison, and nothing of it is read; a container that is the same object is skipped whole. Any
// other entry is taken over once (rows-cut.ts `owned`: every container read once by its descriptors, no getter
// run, into plain data) and judged on that copy as `cut` judges it (form, id, canonical text); it is unchanged
// when its text equals that of the entry in `before`, else it is put. No object of `next` is read twice or handed
// to `jcs`. So the cost of a commit is a comparison per entry of a container the act replaced, and the take-over
// and canonical text of every entry that is a new object.
//
// Refusals are the cut's: `next` is read at the boundary exactly as `cut` reads it (rows-cut.ts `membersOf`,
// `owned`, `partText`, `entryText`, `Verdict`), so `diff` refuses with the same `CutError` as `cut(next)` would,
// at the same path, `id-differs` included (so `join` never refuses what `diff` gives); only what is the same
// object as in `before` is not read again.
//
// Precondition, not checked: `before` is an admitted snapshot, canonical (`JSON.parse(jcs(s))` of a state `cut`
// accepts, deep frozen). The order of the snapshot relies on it: the keys of a container that stay keep their order
// in `before`, and new keys are merged into it.
import { jcs } from './core.js'
import { freezeDeep } from './util-freeze.js'
import type { HolderState } from './state.js'
import { CUT_VERSION, CutError, Verdict, changedEntries, elementsOf, entryText, factsView, fragmentsOf, isList, isPart, listOf, mayBeLacking, membersOf, owned, partText, pathText, readFacts, rowsOf, show, tableFor, textOf } from './rows-cut.js'
import type { CutPart, Facts, ListKind, Node, Row, RowPath } from './rows-cut.js'

/** The address of one physical row: its path, and its fragment coordinates where it is a fragment. */
export interface RowAddress { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number } }

/**
 * One change of a logical row, enough for a store that does not know the old rows: `put` writes `rows` (the
 * entry's rows as `cut` makes them, fragments included) and removes `stale`, the rows the entry had in `before`
 * whose address none of the new rows takes (a fragment count that changed, a plain row that became fragments or
 * the other way round); `del` removes `stale`, every row the entry had. `replaces`: every row of `rows` stands in
 * `before` at the same address (else none does: the count of an entry's fragments is part of each address), so that
 * a store tells a row it replaces from a new one.
 */
export type Change =
  | { readonly op: 'put', readonly path: RowPath, readonly text: string, readonly rows: readonly Row[], readonly replaces: boolean, readonly stale: readonly RowAddress[] }
  | { readonly op: 'del', readonly path: RowPath, readonly stale: readonly RowAddress[] }

/** What `diff` gives: the changes in `pathText` order, and the next snapshot. */
export interface Diff { readonly changes: readonly Change[], readonly state: Readonly<HolderState> }

/** no member at this place in `before` */
const ABSENT: unique symbol = Symbol('absent')
type Old = unknown

type Rec = Record<string, unknown>

/** JavaScript lists these keys of an ordinary object first, in ascending numeric order, wherever they were
 *  inserted (an array index: a canonical decimal below 2^32 - 1); every other key in insertion order. */
const isIndex = (k: string): boolean => /^(?:0|[1-9][0-9]{0,9})$/.test(k) && Number(k) <= 4294967294
/** the order of `jcs` (code units) */
const less = (a: string, b: string): boolean => a < b

/** a member of a fresh container: `__proto__` as an own member, as JSON.parse makes it */
function put (o: Rec, k: string, v: unknown): void {
  if (k === '__proto__') Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
  else o[k] = v
}

/** the addresses of the rows a text has at `path`: one plain row, or its n fragments */
function addressesOf (path: RowPath, text: string): RowAddress[] {
  const n = fragmentsOf(text).length
  if (n === 1) return [Object.freeze({ path })]
  return Array.from({ length: n }, (_, i) => Object.freeze({ path, frag: Object.freeze({ i, n }) }))
}

class Walk {
  readonly verdict = new Verdict()
  readonly changes: Array<{ pt: string, change: Change }> = []

  /** the entry put (its text in `before`: `was`, or null where it had none): its rows, the rows it leaves stale,
   *  and the value the next snapshot holds, parsed from its text and frozen */
  put (tag: string, key: readonly string[], text: string, was: string | null): unknown {
    const rows = rowsOf(tag, key, text)
    const path = rows[0].path
    // an address carries the number of the entry's rows: the old rows are the new ones' or none of them is
    const had = was === null ? [] : addressesOf(path, was)
    const replaces = had.length === rows.length
    const stale = replaces ? [] : had
    this.changes.push({ pt: pathText(path), change: Object.freeze({ op: 'put', path, text, rows: Object.freeze(rows), replaces, stale: Object.freeze(stale) }) })
    return freezeDeep(JSON.parse(text))
  }

  /** the entry deleted, its text in `before` being `was` */
  del (tag: string, key: readonly string[], was: string): void {
    const path: RowPath = Object.freeze({ tag, key: Object.freeze([...key]) })
    this.changes.push({ pt: pathText(path), change: Object.freeze({ op: 'del', path, stale: Object.freeze(addressesOf(path, was)) }) })
  }

  /**
   * The one decision for one row: the entry at `key` of part `p`, `old` in `before` (or ABSENT), `v` in `next`.
   * Returns `old` when it is unchanged, else the value put.
   */
  row (p: CutPart, key: readonly string[], old: Old, v: unknown): unknown {
    if (old !== ABSENT && Object.is(v, old)) return old
    // taken over once (rows-cut.ts `owned`): form, id and text are judged on the copy, as `cut` judges them
    const text = key.length === 0 ? partText(p, v) : entryText(p, key, v)
    const was = old === ABSENT ? null : jcs(old)
    if (text === was) return old
    return this.put(p.tag, key, text, was)
  }

  /** Every row of `old` (a part or a wrapper of `before`) deleted. */
  drop (m: Node | CutPart, old: unknown): void {
    if (!isPart(m)) {
      if (m.facts) {
        const view = factsView(old as Facts)
        for (const part of ['tuples', 'pairs'] as const) this.entries(m.members.get(part) as CutPart, view[part], null)
        this.del((m.members.get('chainHeads') as CutPart).tag, [], jcs(view.chainHeads))
        return
      }
      for (const [name, x] of m.members) if (Object.hasOwn(old as Rec, name)) this.drop(x, (old as Rec)[name])
      return
    }
    if (m.kind === 'scalar' || m.kind === 'value') { this.del(m.tag, [], jcs(old)); return }
    if (isList(m)) { this.entries(m, elementsOf(m.kind, old as string[]), null); return }
    this.dropMap(m, [], old as Rec)
  }

  /** The rows of a map (or, under `prefix` [outer], an inner map of a map of maps) deleted, its marker included. */
  dropMap (p: CutPart, prefix: readonly string[], old: Rec): void {
    const keys = Object.keys(old)
    if (keys.length === 0) { this.del(p.tag, prefix, '{}'); return }
    for (const k of keys) {
      if (p.kind === 'map2' && prefix.length === 0) this.dropMap(p, [k], old[k] as Rec)
      else this.del(p.tag, [...prefix, k], jcs(old[k]))
    }
  }

  /**
   * A map of part `p` (the outer map under prefix [], an inner map of a map of maps under [outer]): `old` in
   * `before` (or ABSENT), `v` in `next`. Returns `old` when nothing in it changed, else a fresh frozen container.
   */
  map (p: CutPart, prefix: readonly string[], old: Old, v: unknown): unknown {
    if (old !== ABSENT && v === old) return old
    const entries = membersOf(v, [...p.at, ...prefix])
    const o = old === ABSENT ? null : old as Rec
    const oldKeys = o === null ? [] : Object.keys(o)
    const wasEmpty = o !== null && oldKeys.length === 0
    if (entries.length === 0) {
      if (wasEmpty) return o
      if (o !== null) this.dropMap(p, prefix, o)
      return this.put(p.tag, prefix, '{}', null)
    }
    if (wasEmpty) this.del(p.tag, prefix, '{}')
    const inner = p.kind === 'map2' && prefix.length === 0
    const replaced = new Map<string, unknown>()
    const added: Array<[string, unknown]> = []
    const present = new Set<string>()
    for (const [k, e] of entries) {
      present.add(k)
      const had = o !== null && Object.hasOwn(o, k)
      const was = had ? o[k] : ABSENT
      const now = inner ? this.map(p, [k], was, e) : this.row(p, [...prefix, k], was, e)
      if (now === was) continue
      if (had) replaced.set(k, now)
      else added.push([k, now])
    }
    let gone = 0
    if (o !== null) {
      for (const k of oldKeys) {
        if (present.has(k)) continue
        gone++
        if (inner) this.dropMap(p, [k], o[k] as Rec)
        else this.del(p.tag, [...prefix, k], jcs(o[k]))
      }
    }
    if (o !== null && replaced.size === 0 && added.length === 0 && gone === 0) return o
    return rebuild(o === null ? null : { old: o, keys: oldKeys }, present, replaced, added)
  }

  /** The rows of a list or of a map of the facts, by its entries before (null: it was not there) and after (null: it
   *  is not there), the marker of an empty one included. */
  entries (p: CutPart, before: ReadonlyMap<string, unknown> | null, after: ReadonlyMap<string, unknown> | null): void {
    if (before?.size === 0 && after?.size !== 0) this.del(p.tag, [], '{}')
    if (after?.size === 0 && before?.size !== 0) this.put(p.tag, [], '{}', null)
    for (const [k, was, is] of changedEntries(before ?? NOTHING, after ?? NOTHING)) {
      const at = [...p.at, k], had = was === undefined ? null : textOf(was, at)
      if (is === undefined) this.del(p.tag, [k], had!)
      else this.put(p.tag, [k], textOf(is, at), had)
    }
  }

  /** A list cut into a row per element: `old` when it holds the same elements in the same order. */
  list (p: CutPart & { readonly kind: ListKind }, old: Old, v: unknown): unknown {
    if (old !== ABSENT && v === old) return old
    const now = listOf(p, v), n = this.changes.length
    this.entries(p, old === ABSENT ? null : elementsOf(p.kind, old as string[]), elementsOf(p.kind, now))
    return this.changes.length === n ? old : Object.freeze(now)
  }

  /** The facts of recognition: `old` when no row of them changed. */
  facts (n: Node, old: Old, v: unknown): unknown {
    if (old !== ABSENT && v === old) return old
    const was = old === ABSENT ? null : old as Facts
    const now = readFacts(v, this.verdict, was), before = was && factsView(was), after = factsView(now), changes = this.changes.length
    for (const part of ['tuples', 'pairs'] as const) this.entries(n.members.get(part) as CutPart, before && before[part], after[part])
    const chainHeads = this.row(n.members.get('chainHeads') as CutPart, [], was === null ? ABSENT : was.chainHeads, now.chainHeads)
    if (was !== null && this.changes.length === changes) return was
    const next: Rec = {}
    for (const k of Object.keys(now).sort()) put(next, k, k === 'chainHeads' ? chainHeads : kept(was === null ? undefined : was[k as keyof Facts], now[k as keyof Facts]))
    return Object.freeze(next)
  }

  /** A wrapper: `old` in `before` (or ABSENT), `v` in `next`. Walks as `cut` walks, in the table's order. */
  node (n: Node, old: Old, v: unknown): unknown {
    if (old !== ABSENT && v === old) return old
    if (n.facts) return this.facts(n, old, v)
    const have = new Map(membersOf(v, n.at))
    for (const [k, x] of have) {
      if (n.members.has(k)) continue
      // what this cut does not know is unknown only if it is JSON; else the state is malformed (as in `cut`)
      owned(x, [...n.at, k])
      this.verdict.unknown(new CutError('unknown-member', show([...n.at, k]), 'a member the cut does not know'))
    }
    const o = old === ABSENT ? null : old as Rec
    let same = o !== null
    const out: Array<[string, unknown]> = []
    for (const [name, m] of n.members) {
      const was = o !== null && Object.hasOwn(o, name) ? o[name] : ABSENT
      if (!have.has(name)) {
        if (!mayBeLacking(n, name, (k) => have.has(k))) throw new CutError('missing', show([...n.at, name]), 'a member the cut requires')
        if (was !== ABSENT) { this.drop(m, was); same = false }
        continue
      }
      const v2 = have.get(name)
      const now = isPart(m) ? (isList(m) ? this.list(m, was, v2) : m.kind === 'map' || m.kind === 'map2' ? this.map(m, [], was, v2) : this.row(m, [], was, v2)) : this.node(m, was, v2)
      if (now !== was) same = false
      out.push([name, now])
    }
    if (same) return o
    // a wrapper's members are the table's names (none an array index): canonical order is their sorted order
    out.sort((a, b) => (less(a[0], b[0]) ? -1 : less(b[0], a[0]) ? 1 : 0))
    const r: Rec = {}
    for (const [k, x] of out) put(r, k, x)
    return Object.freeze(r)
  }
}

const NOTHING: ReadonlyMap<string, unknown> = new Map()

/** A member of the facts for the next snapshot: `was` where `now` says the same; of a record, every entry that says the
 *  same is the one it was; what is new is parsed from its canonical text. `now` is owned data. */
function kept (was: unknown, now: unknown): unknown {
  if (was === now) return was
  const text = jcs(now)
  if (was !== undefined && jcs(was) === text) return was
  if (Array.isArray(now)) return freezeDeep(JSON.parse(text))
  const old = (was ?? {}) as Rec, out: Rec = {}
  for (const k of Object.keys(now as Rec)) {
    const x = (now as Rec)[k], had = Object.hasOwn(old, k) ? old[k] : undefined
    const same = had !== undefined && (had === x || jcs(had) === jcs(x))
    put(out, k, same ? had : freezeDeep(JSON.parse(jcs(x))))
  }
  return Object.freeze(out)
}

/**
 * A fresh frozen container for a map: the members of `old` that stay, in their order, each with its value or
 * its replacement; the keys added merged in canonical order (an array index anywhere: JavaScript lists those
 * first by itself). `old` is canonical, so its keys that are no array index are in canonical order already.
 */
function rebuild (old: { old: Rec, keys: readonly string[] } | null, present: ReadonlySet<string>, replaced: ReadonlyMap<string, unknown>, added: Array<[string, unknown]>): Rec {
  const r: Rec = {}
  const named = added.filter(([k]) => !isIndex(k)).sort((a, b) => (less(a[0], b[0]) ? -1 : less(b[0], a[0]) ? 1 : 0))
  let i = 0
  if (old !== null) {
    for (const k of old.keys) {
      if (named.length > i && !isIndex(k)) while (i < named.length && less(named[i][0], k)) { put(r, named[i][0], named[i][1]); i++ }
      if (!present.has(k)) continue
      put(r, k, replaced.has(k) ? replaced.get(k) : old.old[k])
    }
  }
  for (; i < named.length; i++) put(r, named[i][0], named[i][1])
  for (const [k, x] of added) if (isIndex(k)) put(r, k, x)
  return Object.freeze(r)
}

/**
 * The change from `before` to `next` (an act's result), and the next snapshot (see the head of this file).
 * Precondition: `before` is an admitted snapshot, canonical and deep frozen; it is not checked. Refuses with a
 * `CutError` where `cut(next)` refuses.
 */
export function diff (before: Readonly<HolderState>, next: unknown, version: number = CUT_VERSION): Diff {
  const table = tableFor(version)
  const w = new Walk()
  const state = w.node(table.root, before, next)
  w.verdict.settle()
  w.changes.sort((a, b) => (a.pt < b.pt ? -1 : a.pt > b.pt ? 1 : 0))
  return Object.freeze({ changes: Object.freeze(w.changes.map((c) => c.change)), state: state as Readonly<HolderState> })
}
