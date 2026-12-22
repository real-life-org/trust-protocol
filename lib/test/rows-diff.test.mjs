// rows-diff — the change of one commit in the terms of the cut and the next snapshot (rows-diff.ts; fine sketch
// "the holder state as rows", 12.1, step 5 of 12.10). One oracle, run on every pair it is given:
//
//   1. the changes are the logical difference of `cut(before)` and `cut(next)`: a put for every path whose rows
//      differ or are new, with exactly the rows `cut(next)` has there (fragments included), a del for every path
//      gone, nothing else, in `pathText` order;
//   2. the snapshot is `join(cut(next))` by `jcs` and by the enumeration order of every object at every level,
//      and is deep frozen;
//   3. `join` of `cut(before)` with the changes applied is the snapshot (same check as 2);
//   4. sharing: every object not on the path of a change is the very object of `before`, every container on such
//      a path is fresh, and no object of `next` that `before` does not hold is in the snapshot.
//
// The pairs: every commit of every act kind of delta-stock.mjs on stocks of 5 and 20 contacts, with and without
// the recognition register, also chained (the snapshot of one commit as the base of the next); and seeded
// mutations over every part of the table (ROWS_DIFF_SEED, ROWS_DIFF_CASES to change them; the seed is in every
// failure message). Beside it: the row counts per act kind, and that `diff` refuses exactly where `cut` refuses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { diff } from '../dist/rows-diff.js'
import { CUT, CutError, FRAGMENT_BYTES, cut, join, pathText, fragText, rowsEqual } from '../dist/rows-cut.js'
import { CODEC, decodeState } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { emptyState } from '../dist/state.js'
import { freezeDeep } from '../dist/util-freeze.js'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { stateDelta } from './state-delta.mjs'

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const isRef = (x) => x !== null && typeof x === 'object'
const byTag = new Map(CUT.map((p) => [p.tag, p]))
/** the admitted snapshot of a state, as the engine holds it */
const admitted = (s) => freezeDeep(JSON.parse(jcs(s)))
const emptyRecognition = () => ({
  phase: 'active',
  register: { old: false, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} },
  anchors: {},
})
const recognitionFixture = () => decodeState(readFileSync(new URL('./fixtures/state-v16-recognition.json', import.meta.url), 'utf8'))

/** Two values side by side: the same values, and every object with the same own members in the same enumeration
 *  order, plain, all data properties. The first difference, or null. */
function sameObservably (a, b, at = '$') {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return `${at}: arrays differ`
    for (let i = 0; i < a.length; i++) { const d = sameObservably(a[i], b[i], `${at}[${i}]`); if (d) return d }
    return null
  }
  if (isObj(a) || isObj(b)) {
    if (!isObj(a) || !isObj(b)) return `${at}: an object and no object`
    if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return `${at}: not a plain object`
    const ka = Reflect.ownKeys(a), kb = Reflect.ownKeys(b)
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return `${at}: members or their order differ: ${JSON.stringify(ka.slice(0, 8))} / ${JSON.stringify(kb.slice(0, 8))}`
    for (const k of ka) {
      const da = Object.getOwnPropertyDescriptor(a, k), db = Object.getOwnPropertyDescriptor(b, k)
      if (!da.enumerable || !db.enumerable || !('value' in da) || !('value' in db)) return `${at}.${k}: not an enumerable data property`
      const d = sameObservably(da.value, db.value, `${at}.${k}`)
      if (d) return d
    }
    return null
  }
  return Object.is(a, b) ? null : `${at}: ${String(a)} / ${String(b)}`
}

/** every object reachable from `x` */
function objectsOf (x, into = new Set()) {
  if (!isRef(x) || into.has(x)) return into
  into.add(x)
  for (const v of Object.values(x)) objectsOf(v, into)
  return into
}

/** the rows of a cut per logical path: { path, rows, text } */
function byPath (rows) {
  const m = new Map()
  for (const r of rows) {
    const pt = pathText(r.path)
    const g = m.get(pt) ?? { path: r.path, rows: [] }
    g.rows.push(r)
    m.set(pt, g)
  }
  for (const g of m.values()) g.text = g.rows.map((r) => r.text).join('')
  return m
}

/** the physical address of a row: path and fragment coordinates (what a store keys a row by) */
const addressOf = (a) => (a.frag === undefined ? pathText(a.path) : fragText(a.path, a.frag))

/**
 * The cut of `before` with the changes applied as a store applies them, row by row and knowing no old row: every
 * address a change names stale is removed, every row a put writes is written (over a row at the same address).
 */
function apply (rows, changes) {
  const gone = new Set()
  for (const c of changes) for (const a of c.stale) gone.add(addressOf(a))
  const by = new Map(rows.filter((r) => !gone.has(addressOf(r))).map((r) => [addressOf(r), r]))
  for (const c of changes) if (c.op === 'put') for (const r of c.rows) by.set(addressOf(r), r)
  // the order of `cut`: by path, the fragments of a path by index
  return [...by.values()].sort((a, b) => { const x = pathText(a.path), y = pathText(b.path); return x < y ? -1 : x > y ? 1 : (a.frag?.i ?? 0) - (b.frag?.i ?? 0) })
}

/** the place of a path in the state: the part's segments and the key */
const placeOf = (path) => [...byTag.get(path.tag).at, ...path.key]

/**
 * The oracle (see the head of this file). Returns the diff. `name` is in every message.
 */
function check (name, before, next) {
  const r = diff(before, next)
  // 1. the changes are the logical difference of the two cuts
  const B = byPath(cut(before)), N = byPath(cut(next))
  const want = []
  for (const [pt, g] of N) if (!B.has(pt) || B.get(pt).text !== g.text || !rowsEqual(B.get(pt).rows, g.rows)) want.push({ pt, op: 'put', g })
  for (const [pt, g] of B) if (!N.has(pt)) want.push({ pt, op: 'del', g })
  want.sort((a, b) => (a.pt < b.pt ? -1 : a.pt > b.pt ? 1 : 0))
  assert.deepEqual(r.changes.map((c) => `${c.op} ${pathText(c.path)}`), want.map((w) => `${w.op} ${w.pt}`), `${name}: the changes`)
  for (const [i, c] of r.changes.entries()) {
    if (c.op !== 'put') continue
    assert.ok(rowsEqual(c.rows, want[i].g.rows), `${name}: the rows of ${want[i].pt}`)
    assert.equal(c.text, want[i].g.text, `${name}: the text of ${want[i].pt}`)
  }
  // 2. the snapshot is the join of the cut of next, observably, and deep frozen
  const text = jcs(next)
  assert.equal(jcs(r.state), text, `${name}: jcs`)
  assert.equal(sameObservably(r.state, join(cut(next))), null, `${name}: observably join(cut(next))`)
  assert.equal(sameObservably(r.state, JSON.parse(text)), null, `${name}: observably JSON.parse(jcs(next))`)
  // 3. the changes applied row by row to the cut of before are the cut of next, and join to the snapshot; what a
  // change names stale is a row of before that no new row of it replaces
  const rowsBefore = cut(before), rowsNext = cut(next)
  const applied = apply(rowsBefore, r.changes)
  assert.ok(rowsEqual(applied, rowsNext), `${name}: the changes applied row by row are cut(next)`)
  const had = new Set(rowsBefore.map(addressOf))
  for (const c of r.changes) {
    const written = new Set(c.op === 'put' ? c.rows.map(addressOf) : [])
    for (const a of c.stale) assert.ok(had.has(addressOf(a)) && !written.has(addressOf(a)) && pathText(a.path) === pathText(c.path), `${name}: stale ${addressOf(a)}`)
  }
  assert.equal(sameObservably(join(applied), r.state), null, `${name}: join(apply(cut(before), changes))`)
  // 4. sharing
  const onPath = new Set(), leaves = new Set()
  for (const c of r.changes) {
    const at = placeOf(c.path)
    for (let i = 0; i < at.length; i++) onPath.add(JSON.stringify(at.slice(0, i)))
    if (c.op === 'put') leaves.add(JSON.stringify(at))
  }
  const visit = (s, b, at) => {
    const key = JSON.stringify(at)
    if (isRef(s)) assert.ok(Object.isFrozen(s), `${name}: ${key} is frozen`)
    if (leaves.has(key)) {
      if (isRef(b)) assert.notEqual(s, b, `${name}: ${key} is put and fresh`)
      for (const o of objectsOf(s)) assert.ok(Object.isFrozen(o), `${name}: inside ${key} is frozen`)
      return
    }
    if (!onPath.has(key)) { assert.ok(Object.is(s, b), `${name}: ${key} is not on a changed path and is the object of before`); return }
    if (isRef(b)) assert.notEqual(s, b, `${name}: ${key} is on a changed path and fresh`)
    for (const k of Object.keys(s)) visit(s[k], isObj(b) && Object.hasOwn(b, k) ? b[k] : undefined, [...at, k])
  }
  visit(r.state, before, [])
  if (r.changes.length === 0) assert.equal(r.state, before, `${name}: no change, the same snapshot`)
  const ofBefore = objectsOf(before), ofNext = objectsOf(next)
  for (const o of objectsOf(r.state)) assert.ok(!ofNext.has(o) || ofBefore.has(o), `${name}: an object of next that before does not hold is in the snapshot`)
  return r
}

/** what an entrance gives for an input: 'ok', or the class, code and path of a CutError */
function outcome (fn) {
  try { fn(); return 'ok' } catch (e) {
    if (e instanceof CutError) return `${e.kind}:${e.code}:${e.path}`
    assert.fail(`not a CutError: ${Object.prototype.toString.call(e)} ${e?.stack ?? ''}`)
  }
}

// ── the histories ──────────────────────────────────────────────────────
// the setup runs at the top level, before any test is registered: node:test of Node 20.0.0 never runs a `before`
// hook at the top level of a file (20.0 is the smallest version the package names)

/** per series, size and scenario: the hub's commits { before, next } */
const histories = { plain: {}, recognition: {} }
{
  for (const recognition of [false, true]) {
    for await (const s of stocks([5, 20], { recognition })) {
      const by = (histories[recognition ? 'recognition' : 'plain'][s.size] = {})
      for (const [name, run] of Object.entries(SCENARIOS)) by[name] = (await run(s)).map((c) => ({ before: c.before, next: c.next }))
    }
  }
}
const allCommits = () => Object.entries(histories).flatMap(([series, bySize]) => Object.entries(bySize).flatMap(([size, by]) =>
  Object.entries(by).flatMap(([name, commits]) => commits.map((c, i) => ({ name: `${series} ${size} ${name} #${i}`, ...c })))))

test('every commit of every act kind: the changes are the difference of the cuts, the snapshot is the canonical next, shared and frozen', (t) => {
  const commits = allCommits()
  assert.ok(commits.length >= 4 * 30, `${commits.length} commits`)
  let changes = 0
  for (const c of commits) {
    assert.ok(Object.isFrozen(c.before), `${c.name}: before is the admitted snapshot`)
    changes += check(c.name, c.before, c.next).changes.length
  }
  t.diagnostic(`${commits.length} commits, ${changes} changes`)
})

test('chained: the snapshot of one commit is the base of the next, through every act kind', () => {
  for (const [series, bySize] of Object.entries(histories)) {
    for (const [size, by] of Object.entries(bySize)) {
      for (const [name, commits] of Object.entries(by)) {
        let base = commits[0].before
        for (const [i, c] of commits.entries()) base = check(`${series} ${size} ${name} #${i} chained`, base, c.next).state
      }
    }
  }
})

// ── rows per act kind ──────────────────────────────────────────────────

/** a marker row: fewer key segments than an entry of its map */
const isMarker = (c) => { const p = byTag.get(c.path.tag); return (p.kind === 'map' && c.path.key.length === 0) || (p.kind === 'map2' && c.path.key.length < 2) }
/** puts and dels of a scenario's commits, summed */
function counts (commits) {
  let put = 0, del = 0
  for (const c of commits) for (const x of diff(c.before, c.next).changes) x.op === 'put' ? put++ : del++
  return { put, del }
}

/**
 * Puts and dels per scenario (all commits of the act), the same at every size or per size. send, receive, trust
 * and the idle acts do not grow with the stock: the baselines of act-deltas.test.mjs (send 4 entries, receive 6,
 * trust 5, an idle tick 2), plus the marker rows of maps that become empty or stop being empty.
 */
const SAME = {
  send: { put: 4, del: 0 },
  // the inbox of the stock is empty: its marker goes when the first entry comes; so do the duties' at trust and
  // the enactments' at show; the latch's challenge goes and leaves the challenges empty
  receive: { put: 6, del: 1 },
  'report-accepted': { put: 3, del: 0 },
  'receive-receipt': { put: 4, del: 0 },
  trust: { put: 5, del: 1 },
  'set-class-same': { put: 3, del: 0 },
  show: { put: 7, del: 1 },
  latch: { put: 3, del: 1 },
  'tick-idle': { put: 2, del: 0 },
  'resume-idle': { put: 2, del: 0 },
  'resume-held': { put: 2, del: 0 },
}
const ROWS = {
  plain: { ...SAME, encounter: { put: 68, del: 2 }, 'tick-expire': { 5: { put: 11, del: 90 }, 20: { put: 26, del: 360 } } }, // tick-expire: grows with the stock
  recognition: { ...SAME, encounter: { put: 72, del: 3 }, 'tick-expire': { 5: { put: 12, del: 90 }, 20: { put: 27, del: 360 } } }, // tick-expire: grows with the stock
}

test('rows per act kind: every act kind pinned; all but the expiring tick the same at every size', () => {
  for (const [series, bySize] of Object.entries(histories)) {
    assert.deepEqual(Object.keys(ROWS[series]).sort(), Object.keys(SCENARIOS).sort())
    for (const [name, want] of Object.entries(ROWS[series])) {
      for (const [size, by] of Object.entries(bySize)) assert.deepEqual(counts(by[name]), want.put === undefined ? want[size] : want, `${series} ${size} ${name}`)
    }
  }
})

test('rows per act kind agree with the baseline inventory: puts and dels other than markers are the entries changed, per commit', () => {
  for (const c of allCommits()) {
    const changes = diff(c.before, c.next).changes.filter((x) => !isMarker(x))
    let entries = 0
    for (const d of Object.values(stateDelta(c.before, c.next))) entries += d.added + d.removed + d.changed
    assert.equal(changes.length, entries, c.name)
  }
  // an entry rebuilt equal (a new contact object for the setting it has) is no change
  for (const bySize of Object.values(histories)) for (const by of Object.values(bySize)) {
    const [c] = by['set-class-same']
    assert.ok(c.next.contacts !== c.before.contacts)
    assert.equal(diff(c.before, c.next).changes.some((x) => x.path.tag === 'contacts'), false)
  }
})

// ── adversarial equivalence ────────────────────────────────────────────

const SEED = Number(process.env.ROWS_DIFF_SEED ?? 20261221)
const CASES = Number(process.env.ROWS_DIFF_CASES ?? 600)

/** mulberry32 */
function rng (seed) {
  let a = seed >>> 0
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (n) => Math.floor(next() * n)
  const pick = (xs) => xs[int(xs.length)]
  return { next, int, pick }
}

/** keys that the order of a parsed object treats specially, or that sort apart in code units and code points */
const KEYS = ['a', 'b', 'z', 'Z', '0', '7', '10', '123', '4294967294', '4294967295', '01', '-1', '1.0', '', '__proto__', 'constructor', 'toString', '｡', '\u{1f600}', 'é', 'é', 'a\u0000']
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
/** a plain copy, `__proto__` as an own member, members in the order given */
const recordOf = (entries) => { const o = {}; for (const [k, v] of entries) put(o, k, v); return o }

function generator (R) {
  const key = () => (R.next() < 0.7 ? R.pick(KEYS) : 'k' + R.int(50))
  const scalar = () => R.pick([0, -0, 1, -1.5, 1e21, 0.1, 2 ** 53, 'x', '', 'é', '\u{1f600}', '｡', true, false, null])
  const value = (depth = 0) => {
    const r = R.next()
    if (depth > 2 || r < 0.35) return scalar()
    if (r < 0.6) return Array.from({ length: R.int(4) }, () => value(depth + 1))
    return recordOf(Array.from({ length: R.int(5) }, () => [key(), value(depth + 1)]))
  }
  /** a value that crosses the fragment bound or sits just below it */
  const big = () => 'b'.repeat(FRAGMENT_BYTES + R.pick([-40, -20, 0, 20, 5000, FRAGMENT_BYTES]))
  /** an entry of part `p` under `k`: a record carrying its key where the table names an id field */
  const entry = (p, k) => {
    const v = R.next() < 0.1 ? recordOf([['x', big()]]) : value()
    if (p.id === undefined) return v
    const o = isObj(v) ? v : recordOf([['v', v]])
    // now and then an id that is not the key, or none: cut, join and diff refuse it alike
    const r = R.next()
    if (r < 0.03) put(o, p.id, k + '-x')
    else if (r >= 0.06) put(o, p.id, k)
    return o
  }
  /** a value for a value or scalar row, of the form the table names */
  const top = (p) => {
    const v = R.next() < 0.1 ? big() : value()
    if (p.shape === 'array') return Array.isArray(v) ? v : [v]
    if (p.shape === 'record') return isObj(v) ? v : recordOf([['v', v]])
    return v
  }
  return { key, value, entry, top }
}

/** `next` from `before` with the parts named changed, wrappers copied along the way only (as acts spread) */
function edit (s, at, fn) {
  if (at.length === 0) return fn(s)
  const copy = recordOf(Object.entries(s))
  put(copy, at[0], edit(s[at[0]], at.slice(1), fn))
  return copy
}
/** a copy of a record with its members in another order, values kept */
const reordered = (o, R) => {
  const e = Object.entries(o)
  return recordOf(R.next() < 0.5 ? e.reverse() : e.sort(() => R.next() - 0.5))
}

/** One mutation of one part of the table on `next`. */
function mutate (next, R, g) {
  if (R.next() < 0.06) {
    // the register and the anchors as a whole (they stand together): gone with the phase off, or there (empty)
    const active = next.recognition.phase === 'active'
    return recordOf(Object.entries(next).map(([k, v]) => [k, k === 'recognition' ? (active ? { phase: 'off' } : emptyRecognition()) : v]))
  }
  const p = R.pick(CUT)
  if (p.optional && next.recognition.phase !== 'active') next = recordOf(Object.entries(next).map(([k, v]) => [k, k === 'recognition' ? emptyRecognition() : v]))
  const op = R.int(10)
  if (p.kind === 'scalar' || p.kind === 'value') {
    return edit(next, p.at, (v) => {
      if (op < 4) return g.top(p)
      if (op < 7) return isRef(v) ? structuredClone(v) : v // the same text in a new object (or the same scalar)
      if (op < 9 && isObj(v)) return reordered(v, R)
      return p.kind === 'value' && p.shape === undefined ? g.value() : g.top(p)
    })
  }
  const mapOp = (m, inner, mk) => {
    const keys = Object.keys(m)
    const k = keys.length ? R.pick(keys) : null
    const entries = Object.entries(m)
    switch (inner ? R.int(9) : op) {
      case 0: case 1: { const nk = g.key(); return recordOf([...entries.filter(([x]) => x !== nk), [nk, mk(nk)]]) } // add (or replace)
      case 2: return k === null ? m : recordOf(entries.filter(([x]) => x !== k)) // remove
      case 3: return k === null ? m : recordOf(entries.map(([x, v]) => [x, x === k ? mk(k) : v])) // replace
      case 4: return k === null ? m : recordOf(entries.map(([x, v]) => [x, x === k ? structuredClone(v) : v])) // the same text in a new object
      case 5: return {} // empty
      case 6: return keys.length ? m : recordOf(Array.from({ length: 1 + R.int(3) }, () => g.key()).map((x) => [x, mk(x)])) // fill an empty map
      case 7: return reordered(m, R) // the same entries in another order
      default: return recordOf(entries) // a new container, the same entries
    }
  }
  return edit(next, p.at, (m) => {
    if (p.kind === 'map') return mapOp(m, false, (k) => g.entry(p, k))
    // a map of maps: the outer map, or one inner map
    const outer = Object.keys(m)
    if (outer.length && R.next() < 0.5) {
      const k = R.pick(outer)
      return recordOf(Object.entries(m).map(([x, v]) => [x, x === k ? mapOp(v, true, () => g.value()) : v]))
    }
    return mapOp(m, false, () => (R.next() < 0.3 ? {} : recordOf(Array.from({ length: 1 + R.int(3) }, () => [g.key(), g.value()]))))
  })
}

/** the bases: admitted snapshots of the empty state with and without the register, the richest fixture, a stock */
const bases = []
{
  bases.push({ name: 'empty', state: admitted(emptyState(CODEC)) })
  bases.push({ name: 'empty with the register', state: admitted({ ...emptyState(CODEC), recognition: emptyRecognition() }) })
  bases.push({ name: 'fixture v16 recognition', state: admitted(recognitionFixture()) })
  bases.push({ name: 'recognition 5 hub', state: histories.recognition[5].send[0].before })
}

test(`adversarial equivalence: seeded mutations over every part of the table (seed ${SEED}, ${CASES} cases)`, (t) => {
  const R = rng(SEED)
  const g = generator(R)
  const tags = new Set()
  let changes = 0, frags = 0, staleFrags = 0, stalePuts = 0
  const refused = new Set()
  for (let i = 0; i < CASES; i++) {
    const base = bases[i % bases.length]
    let next = base.state
    const n = 1 + R.int(4)
    for (let j = 0; j < n; j++) next = mutate(next, R, g)
    const name = `seed ${SEED} case ${i} (${base.name})`
    let r
    try {
      // what cut refuses (an id that is not the key) diff refuses alike; what cut accepts, join accepts after diff
      const want = outcome(() => cut(next))
      if (want !== 'ok') { assert.equal(outcome(() => diff(base.state, next)), want, name); refused.add(want.split(':')[1]); continue }
      r = check(name, base.state, next)
    } catch (e) { e.message = `ROWS_DIFF_SEED=${SEED}, case ${i}: ${e.message}`; throw e }
    for (const c of r.changes) { tags.add(c.path.tag); changes++; if (c.op === 'put' && c.rows.length > 1) frags++; if (c.stale.some((a) => a.frag)) staleFrags++; if (c.op === 'put' && c.stale.length) stalePuts++ }
    // and back: from the mutated state to its base, as an admitted snapshot
    let back
    try { back = check(`${name} back`, admitted(next), base.state) } catch (e) { e.message = `ROWS_DIFF_SEED=${SEED}, case ${i} back: ${e.message}`; throw e }
    for (const c of back.changes) { if (c.stale.some((x) => x.frag)) staleFrags++; if (c.op === 'put' && c.stale.length) stalePuts++ }
  }
  t.diagnostic(`${changes} changes over ${tags.size} of ${CUT.length} tags, ${frags} fragmented puts, ${staleFrags} changes leaving fragments stale, ${stalePuts} puts leaving rows stale, refused: ${[...refused].join(', ')}`)
  assert.ok(refused.has('id-differs') && staleFrags > 0 && stalePuts > 0)
  // every part of the table was changed, and the fragment bound crossed
  assert.equal(tags.size, CUT.length, `tags never changed: ${CUT.filter((p) => !tags.has(p.tag)).map((p) => p.tag).join(', ')}`)
  assert.ok(frags > 0)
})

test('the order of a new key: integer-like keys, __proto__, and keys that sort apart in code units and code points', () => {
  const before = admitted(emptyState(CODEC))
  const keys = ['b', '__proto__', '', 'constructor', '123', 'a', '7', '4294967294', '4294967295', '01', '｡', '\u{1f600}', 'é', 'é']
  // added one by one onto a map that holds the others, in every rotation of the list
  for (let r = 0; r < keys.length; r++) {
    const order = [...keys.slice(r), ...keys.slice(0, r)]
    let base = before
    for (const k of order) {
      const next = edit(base, ['encounter', 'designators'], (m) => recordOf([...Object.entries(m), [k, 'c-' + k]]))
      base = check(`add ${JSON.stringify(k)} after ${r}`, base, next).state
    }
    assert.deepEqual(Object.keys(base.encounter.designators), Object.keys(JSON.parse(jcs(Object.fromEntries(keys.map((k) => [k, 1]))))))
  }
  // all at once, and in a next whose members stand in reverse order
  const next = edit(before, ['encounter', 'designators'], () => recordOf([...keys].reverse().map((k) => [k, 'c-' + k])))
  const r = check('all at once', before, next)
  assert.deepEqual(Object.keys(r.state.encounter.designators).slice(0, 4), ['7', '123', '4294967294', ''])
  assert.ok(Object.hasOwn(r.state.encounter.designators, '__proto__'))
  assert.equal(Object.getPrototypeOf(r.state.encounter.designators), Object.prototype)
})

test('markers: a map emptied, an empty map filled, an inner map of messages.records emptied and filled, the register gone and back', () => {
  const s = admitted(recognitionFixture())
  const rec = Object.keys(s.messages.records)[0]
  assert.ok(rec)
  const cases = {
    'contacts emptied': edit(s, ['contacts'], () => ({})),
    'records emptied': edit(s, ['messages', 'records'], () => ({})),
    'an inner map emptied': edit(s, ['messages', 'records'], (m) => recordOf(Object.entries(m).map(([k, v]) => [k, k === rec ? {} : v]))),
    'an empty inner map added': edit(s, ['messages', 'records'], (m) => recordOf([...Object.entries(m), ['new', {}]])),
    'the register gone': recordOf(Object.entries(s).map(([k, v]) => [k, k === 'recognition' ? { phase: 'off' } : v])),
  }
  for (const [name, next] of Object.entries(cases)) {
    const r = check(name, s, next)
    check(`${name}, back`, r.state, s)
  }
  const emptied = diff(s, cases['an inner map emptied']).changes
  assert.ok(emptied.some((c) => c.op === 'put' && c.text === '{}' && c.path.key.length === 1 && c.path.key[0] === rec))
  const gone = diff(s, cases['the register gone']).changes
  // the phase is put, every row of the register and the anchors is deleted, nothing else moves
  assert.deepEqual(gone.filter((c) => c.op === 'put').map((c) => [c.path.tag, c.text]), [['recognition.phase', '"off"']])
  assert.ok(gone.length >= 6 && gone.every((c) => c.path.tag.startsWith('recognition.')) && gone.filter((c) => c.op === 'del').length === gone.length - 1)
  assert.deepEqual(diff(s, cases['the register gone']).state.recognition, { phase: 'off' })
  // the optional members of the wrapper stand together: one without the other is refused, as cut refuses it
  for (const lone of ['register', 'anchors']) {
    const half = recordOf(Object.entries(s).map(([k, v]) => [k, k === 'recognition' ? recordOf(Object.entries(v).filter(([m]) => m === 'phase' || m === lone)) : v]))
    const say = (fn) => { try { fn(); return 'ok' } catch (e) { return `${e.constructor.name}:${e.code}:${e.path}` } }
    assert.match(say(() => cut(half)), /^CutError:missing:/, lone)
    assert.equal(say(() => diff(s, half)), say(() => cut(half)), lone)
  }
})

test('nothing changes: the same object, a fresh copy, a reordered copy, -0 for 0: the snapshot is before itself', () => {
  for (const b of bases) {
    const s = b.state
    assert.equal(diff(s, s).state, s)
    for (const next of [structuredClone(s), JSON.parse(jcs(s)), recordOf(Object.entries(s).reverse())]) {
      const r = check(`${b.name}: a copy`, s, next)
      assert.equal(r.changes.length, 0)
      assert.equal(r.state, s)
    }
  }
  const s = admitted({ ...emptyState(CODEC), encounter: { ...emptyState(CODEC).encounter, designators: { a: 0 } } })
  assert.equal(diff(s, edit(s, ['encounter', 'designators'], () => ({ a: -0 }))).state, s)
})

test('a value past the bound, smaller again, and across: fragments put and gone with the entry', () => {
  const s = admitted(emptyState(CODEC))
  const L = FRAGMENT_BYTES
  for (const n of [L - 40, L, L + 1, L + 50, 2 * L + 3]) {
    const big = edit(s, ['effects'], () => ({ e: { x: 'b'.repeat(n) } }))
    const r = check(`effect of ${n}`, s, big)
    const back = check(`effect of ${n} back`, r.state, s)
    assert.equal(back.changes.find((c) => c.path.key[0] === 'e')?.op, 'del')
    const other = check(`effect of ${n} to ${n - 30}`, r.state, edit(s, ['effects'], () => ({ e: { x: 'c'.repeat(n - 30) } })))
    assert.equal(other.changes.filter((c) => c.path.tag === 'effects').length, 1)
    // to one plain row: the put names every old fragment stale; from one plain row: the plain row is stale
    const small = check(`effect of ${n} to a small one`, r.state, edit(s, ['effects'], () => ({ e: { x: 'c' } }))).changes.find((c) => c.path.tag === 'effects')
    const n0 = r.changes.find((c) => c.path.tag === 'effects').rows.length
    assert.deepEqual(small.stale.map((a) => a.frag ?? null), n0 === 1 ? [] : Array.from({ length: n0 }, (_, i) => ({ i, n: n0 })))
    const grown = check(`a small effect to ${n}`, admitted(edit(s, ['effects'], () => ({ e: { x: 'c' } }))), big).changes.find((c) => c.path.tag === 'effects')
    assert.deepEqual(grown.stale.map((a) => a.frag ?? null), n0 === 1 ? [] : [null])
  }
})

// ── refusals ───────────────────────────────────────────────────────────

const odd = () => Object.create(null)
const hostile = () => {
  const revoked = Proxy.revocable({}, {}); revoked.revoke()
  return {
    null: null, undefined, zero: 0, nan: NaN, text: 'x', surrogate: '\ud800', array: [], record: {}, bool: true, big: 1n, fn: () => 1, symbol: Symbol('s'),
    'proxy get': new Proxy({}, { get () { throw odd() } }),
    'proxy ownKeys': new Proxy({}, { ownKeys () { throw odd() } }),
    'proxy descriptor': new Proxy({ a: 1 }, { getOwnPropertyDescriptor () { throw odd() } }),
    'proxy prototype': new Proxy({}, { getPrototypeOf () { throw odd() } }),
    revoked: revoked.proxy,
    'throwing getter': Object.defineProperty({}, 'a', { get () { throw odd() }, enumerable: true }),
    accessor: Object.defineProperty({}, 'a', { get () { return 1 }, enumerable: true }),
    hidden: Object.defineProperty({}, 'a', { value: 1, enumerable: false }),
    'symbol key': { [Symbol('k')]: 1 },
    map: new Map(),
    cycle: (() => { const c = {}; c.self = c; return c })(),
  }
}

test('diff refuses what cut refuses, with the same class, code and path, at the root, every wrapper, every part and inside every map', () => {
  const before = admitted({ ...emptyState(CODEC), recognition: emptyRecognition() })
  const places = [[], ...new Set(CUT.flatMap((p) => p.at.map((_, i) => p.at.slice(0, i + 1).join('.'))))].map((p) => (Array.isArray(p) ? p : p.split('.')))
  let n = 0, refused = 0
  for (const at of places) {
    for (const [name, v] of Object.entries(hostile())) {
      for (const from of ['a fresh state', 'before']) {
        const base = from === 'before' ? before : { ...emptyState(CODEC), recognition: emptyRecognition() }
        const targets = [at.length === 0 ? v : edit(base, at, () => v)]
        if (at.length > 0 && CUT.some((p) => p.tag === at.join('.') && (p.kind === 'map' || p.kind === 'map2'))) targets.push(edit(base, at, () => ({ k: v })))
        for (const target of targets) {
          const want = outcome(() => cut(target))
          assert.equal(outcome(() => diff(before, target)), want, `${name} at $.${at.join('.')} from ${from}`)
          n++
          if (want !== 'ok') refused++
        }
      }
    }
  }
  assert.ok(n > 2000 && refused > 1500, `${n} inputs, ${refused} refused`)
  // an unknown member is reported after a malformed one, as by cut
  const s = admitted(emptyState(CODEC))
  assert.equal(outcome(() => diff(s, { ...s, extra: 1 })), 'unknown:unknown-member:$.extra')
  assert.equal(outcome(() => diff(s, { ...s, extra: 1, lastWhen: undefined })), outcome(() => cut({ ...s, extra: 1, lastWhen: undefined })))
  assert.equal(outcome(() => diff(s, s, 2)), 'unknown:version-unknown:$')
  // a member that cannot be read is named by its own path (formed only for the refusal)
  const unreadable = () => ({ ...s, contacts: new Proxy({ a: 1 }, { getOwnPropertyDescriptor () { throw odd() } }) })
  assert.equal(outcome(() => diff(s, unreadable())), 'malformed:unreadable:$.contacts.a')
  assert.equal(outcome(() => cut(unreadable())), 'malformed:unreadable:$.contacts.a')
  // a member missing, an optional one included only as a whole
  const { contacts, ...noContacts } = s
  void contacts
  assert.equal(outcome(() => diff(s, noContacts)), 'malformed:missing:$.contacts')
})

test('what diff reads of next it reads once: an accessor of the cut is refused and never invoked; a proxy that answers otherwise the second time', () => {
  const s = admitted(emptyState(CODEC))
  let reads = 0
  const withAccessor = () => edit(s, ['effects'], () => ({ e: { v: Object.defineProperty({}, 'a', { get () { reads++; return 1 }, enumerable: true }) } }))
  // inside an entry, at any depth, an accessor is refused and never run (the entry is taken over once), as by cut
  assert.equal(outcome(() => diff(s, withAccessor())), 'malformed:not-json:$.effects.e.v.a')
  assert.equal(outcome(() => cut(withAccessor())), 'malformed:not-json:$.effects.e.v.a')
  assert.equal(reads, 0)
  // an accessor as an entry of a map is refused without being invoked, as by cut
  reads = 0
  const entryAccessor = () => edit(s, ['effects'], () => Object.defineProperty({}, 'e', { get () { reads++; return {} }, enumerable: true }))
  assert.equal(outcome(() => diff(s, entryAccessor())), 'malformed:not-json:$.effects.e')
  assert.equal(outcome(() => cut(entryAccessor())), 'malformed:not-json:$.effects.e')
  assert.equal(reads, 0)
  // a proxy entry whose member answers once with the truth and then with something else: the snapshot is the truth
  let n = 0
  const p = new Proxy({ x: 1 }, { get (t, k) { if (k === 'x' && n++ > 0) return 2; return Reflect.get(t, k) } })
  const r = diff(s, edit(s, ['effects'], () => ({ e: p })))
  assert.equal(r.state.effects.e.x, 1)
  assert.equal(r.changes.find((c) => c.path.tag === 'effects').text, '{"x":1}')
})

test('by identity: a container or an entry that is the same object as in before is not read at all', () => {
  const s = admitted(recognitionFixture())
  const traps = []
  /** a frozen view of `o` that notes every trap (a proxy of a frozen target is frozen) */
  const watched = (o, name) => new Proxy(o, Object.fromEntries(['get', 'ownKeys', 'getOwnPropertyDescriptor', 'has', 'getPrototypeOf'].map((t) => [t, (...a) => { traps.push(`${name}.${t}`); return Reflect[t](...a) }])))
  const contact = Object.keys(s.contacts)[0]
  const entry = watched(s.contacts[contact], 'entry')
  const effects = watched(s.effects, 'effects')
  const register = watched(s.recognition.register, 'register')
  // the base holds the watched objects (it is trusted: built here by hand, as the engine would hold it)
  const before = recordOf(Object.entries(s).map(([k, v]) => [k,
    k === 'contacts' ? Object.freeze(recordOf(Object.entries(v).map(([c, x]) => [c, c === contact ? entry : x])))
      : k === 'effects' ? effects
        : k === 'recognition' ? Object.freeze(recordOf([['anchors', v.anchors], ['phase', v.phase], ['register', register]])) : v]))
  Object.freeze(before)
  // next: every container spread anew down to the entries, the watched ones kept, one other contact changed
  const other = { ...s.contacts[Object.keys(s.contacts)[1] ?? contact], id: 'new-contact' }
  const next = { ...before, contacts: { ...before.contacts, 'new-contact': other }, recognition: { ...before.recognition }, lastWhen: before.lastWhen }
  traps.length = 0
  const r = diff(before, next)
  assert.deepEqual(traps, [])
  assert.deepEqual(r.changes.map((c) => `${c.op} ${pathText(c.path)}`), [`put ${pathText({ tag: 'contacts', key: ['new-contact'] })}`])
  assert.equal(r.state.contacts[contact], entry)
  assert.equal(r.state.effects, effects)
  assert.equal(r.state.recognition.register, register)
})

test('what join refuses, diff never gives: an entry whose id is not its key is refused by cut and diff alike, and every refusal of join a state can cause', () => {
  const s = admitted(emptyState(CODEC))
  const ids = CUT.filter((p) => p.id !== undefined)
  assert.ok(ids.length >= 10)
  for (const p of ids) {
    for (const [name, v] of Object.entries({ other: { [p.id]: 'other' }, none: {}, list: [], number: 1, nested: { x: { [p.id]: 'k' } } })) {
      const next = edit(s, p.at, (m) => recordOf([...Object.entries(m), ['k', v]]))
      const want = `malformed:id-differs:$.${p.tag}.k`
      assert.equal(outcome(() => cut(next)), want, `cut: ${p.tag} ${name}`)
      assert.equal(outcome(() => diff(s, next)), want, `diff: ${p.tag} ${name}`)
    }
    // the key carried, the entry is put and join takes it
    const next = edit(s, p.at, (m) => recordOf([...Object.entries(m), ['k', { [p.id]: 'k' }]]))
    check(`${p.tag} with its id`, s, next)
  }
  // the other refusals of join that a state (not a row list) can cause: a value row of the wrong form, a part
  // missing; the rest (a row twice, a fragment, a marker beside entries, text not canonical, an unknown tag, key
  // segments) only a row list can cause, and the oracle joins every row list diff gives
  for (const p of CUT.filter((x) => x.shape !== undefined && !x.optional)) {
    const next = edit(s, p.at, () => (p.shape === 'array' ? {} : []))
    const want = outcome(() => cut(next))
    assert.match(want, /^malformed:not-(array|object):/, p.tag)
    assert.equal(outcome(() => diff(s, next)), want, p.tag)
  }
  const { acts, ...noActs } = s
  void acts
  assert.equal(outcome(() => diff(s, noActs)), 'malformed:missing:$.acts')
})

/** A deep proxy over `value` that answers every question about every object truthfully once and falsely
 *  afterwards, and counts the questions asked twice and the members read by `get` (rows-cut.test.mjs, review 4).
 *  The objects in `shared` (those `next` shares with `before`) are handed out as they are, so that identity with
 *  `before` holds; every other object is a fresh copy behind the proxy (a proxy may not lie about a frozen target). */
function onceOnly (value, shared, asked = { twice: 0, got: 0 }) {
  const wrap = (v) => {
    if (v === null || typeof v !== 'object' || shared.has(v)) return v
    const target = Array.isArray(v) ? [...v] : recordOf(Object.entries(v))
    let keys = 0
    const seen = new Set()
    return new Proxy(target, {
      ownKeys (t) { if (++keys > 1) { asked.twice++; return Array.isArray(t) ? ['length'] : [] } return Reflect.ownKeys(t) },
      getOwnPropertyDescriptor (t, k) {
        const d = Reflect.getOwnPropertyDescriptor(t, k)
        if (k === 'length' && Array.isArray(t)) return d
        if (seen.has(k)) { asked.twice++; return undefined }
        seen.add(k)
        return d === undefined || !('value' in d) ? d : { ...d, value: wrap(d.value) }
      },
      get (t, k, r) { if (typeof k === 'string') asked.got++; return Reflect.get(t, k, r) },
    })
  }
  return { next: wrap(value), asked }
}

test('review 4 for the diff: next behind a proxy that answers once gives the same changes and snapshot; nothing is asked twice, nothing read by get', () => {
  const show = (r) => JSON.stringify(r.changes)
  let n = 0
  const pairs = [...allCommits(), ...bases.map((b) => ({ name: `${b.name}, a copy`, before: b.state, next: JSON.parse(jcs(b.state)) }))]
  for (const c of pairs) {
    const plain = diff(c.before, c.next)
    const { next, asked } = onceOnly(c.next, objectsOf(c.before))
    const r = diff(c.before, next)
    assert.equal(show(r), show(plain), `${c.name}: the same changes`)
    assert.equal(sameObservably(r.state, plain.state), null, `${c.name}: the same snapshot`)
    assert.deepEqual(asked, { twice: 0, got: 0 }, `${c.name}: nothing asked twice, no member read by get`)
    // what is shared stays shared through the proxy
    for (const k of Object.keys(plain.state)) if (plain.state[k] === c.before[k]) assert.equal(r.state[k], c.before[k], `${c.name}: ${k} shared`)
    n++
  }
  assert.ok(n > 120)
})

// ── the measuring script's arguments ───────────────────────────────────

test('measure-rows-diff: the arguments are read strictly and refused before any stock is built; one run runs', async () => {
  const { spawnSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const script = fileURLToPath(new URL('./measure-rows-diff.mjs', import.meta.url))
  const run = (args, timeout) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout })
  const refused = {
    // --runs and --base: a positive safe integer in plain digits
    ...Object.fromEntries(['Infinity', '2.5', '0', '-1', 'NaN', 'abc', '9007199254740992', '1e1', '0x2', ' 2', '02', ''].flatMap((v) => [
      [`--runs ${JSON.stringify(v)}`, ['--base', '2', '--runs', v, '2']],
      [`--base ${JSON.stringify(v)}`, ['--base', v, '--runs', '1', '2']],
    ])),
    // an option without its operand, at the end and before another option
    'a trailing --runs': ['--base', '2', '2', '--runs'],
    'a trailing --base': ['2', '--base'],
    '--runs before an option': ['--runs', '--base', '2', '2'],
    // an option or a switch twice, an unknown option, a size that is no number, no size, a size off the base
    '--runs twice': ['--base', '2', '--runs', '1', '--runs', '1', '2'],
    '--check twice': ['--base', '2', '--runs', '1', '--check', '--check', '2'],
    'an unknown option': ['--base', '2', '--runs', '1', '--fast', '2'],
    'a size that is no number': ['--base', '2', '--runs', '1', 'two'],
    'no size': ['--base', '2', '--runs', '1'],
    'a size under the base': ['--base', '4', '--runs', '1', '2'],
    'a size that is no multiple of the base': ['--base', '2', '--runs', '1', '3'],
  }
  for (const [name, args] of Object.entries(refused)) {
    const r = run(args, 20000)
    assert.equal(r.status, 2, name)
    assert.equal(r.stdout, '', `${name}: measures nothing`)
    assert.match(r.stderr, /^usage:/, name)
  }
  const ok = run(['--base', '2', '--runs', '1', '2'], 120000)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /\| send \|/)
})
