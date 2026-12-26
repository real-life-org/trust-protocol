// rows-generator — seeded states for the tests of the rows: values, entries and mutations over every part of the
// table of the cut (rows-diff.test.mjs, engine-logical-keys.test.mjs). A mutated state is one `cut` accepts, or
// refuses for an id that is not its key; the codec is not asked.
import { CUT, FACTS, FRAGMENT_BYTES, isList } from '../dist/rows-cut.js'
import { jcs } from '../dist/core.js'
import { freezeDeep } from '../dist/util-freeze.js'

/** The table by where its parts stand in the state: the facts of recognition as the one member they are there
 *  (`kind: 'facts'`), every other part as the table has it. */
export const PARTS = Object.freeze([...CUT.filter((p) => !p.tag.startsWith(`${FACTS}.`)), Object.freeze({ tag: FACTS, at: FACTS.split('.'), kind: 'facts', optional: true, shape: 'record' })])
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
export const isRef = (x) => x !== null && typeof x === 'object'
/** the admitted snapshot of a state, as the engine holds it */
export const admitted = (s) => freezeDeep(JSON.parse(jcs(s)))
export const emptyRecognition = () => ({
  phase: 'active',
  register: { old: false, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} },
  anchors: {},
})

/** mulberry32 */
export function rng (seed) {
  let a = seed >>> 0
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const int = (n) => Math.floor(next() * n)
  const pick = (xs) => xs[int(xs.length)]
  return { next, int, pick }
}

/** keys that the order of a parsed object treats specially, or that sort apart in code units and code points. None is
 *  exactly one character that JSON escapes (a quote, a backslash, a control character): `JSON.parse` of Node 24.21.0
 *  reads such a member name now and then as another one */
const KEYS = ['a', 'b', 'z', 'Z', '0', '7', '10', '123', '4294967294', '4294967295', '01', '-1', '1.0', '', '__proto__', 'constructor', 'toString', '｡', '\u{1f600}', 'é', 'é', 'a\u0000']
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
/** a plain copy, `__proto__` as an own member, members in the order given */
export const recordOf = (entries) => { const o = {}; for (const [k, v] of entries) put(o, k, v); return o }

export function generator (R) {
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
  /** a list of texts, each once: in ascending order for a `set` */
  const names = (n, kind) => { const xs = [...new Set(Array.from({ length: R.int(n) }, key))]; return kind === 'set' ? xs.sort(byText) : xs }
  /** a list cut by its elements after one change: added at the end, removed anywhere, put in the place of another, in
   *  another order, or new */
  const listed = (xs, kind) => {
    const op = R.int(10), k = key(), i = R.int(xs.length + 1)
    let out = xs
    if (op < 3) out = [...xs.filter((x) => x !== k), k]
    else if (op < 5) out = xs.filter((_, j) => j !== i)
    else if (op < 6) out = xs.includes(k) ? [...xs] : xs.map((x, j) => (j === i ? k : x))
    else if (op < 7) out = [...xs].reverse()
    else if (op < 8) out = []
    else if (op < 9) out = [...xs]
    else return names(12, kind)
    return kind === 'set' ? [...out].sort(byText) : out
  }
  /** the facts of recognition with one of their nine members changed: any that the cut takes, also ones the codec refuses */
  const facts = (f) => {
    const name = R.pick(Object.keys(f))
    const now = (v) => recordOf(Object.entries(f).map(([k, x]) => [k, k === name ? v : x]))
    if (name === 'chainHeads') return now(names(6, 'set'))
    if (Array.isArray(f[name])) return now(listed(f[name], 'set'))
    const es = Object.entries(f[name]), op = R.int(6), k = es.length && op > 1 ? R.pick(es)[0] : key()
    const v = R.next() < 0.3 ? [] : R.next() < 0.1 ? [big()] : R.next() < 0.2 ? value() : names(5, 'set')
    if (op < 3) return now(recordOf([...es.filter(([x]) => x !== k), [k, v]]))
    if (op < 4) return now(recordOf(es.filter(([x]) => x !== k)))
    if (op < 5) return now(structuredClone(f[name]))
    return now({})
  }
  /** flags with one of their lists changed: often to a name another of them holds, so that a name stands in several */
  const flags = (f) => {
    const name = R.pick(Object.keys(f)), others = Object.values(f).flat()
    const xs = others.length && R.next() < 0.5 ? [...new Set([...f[name], R.pick(others)])].sort(byText) : listed(f[name], 'set')
    return recordOf(Object.entries(f).map(([k, x]) => [k, k === name ? xs : x]))
  }
  return { key, value, entry, top, listed, facts, flags }
}

/** `next` from `before` with the parts named changed, wrappers copied along the way only (as acts spread) */
export function edit (s, at, fn) {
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
export function mutate (next, R, g) {
  if (R.next() < 0.06) {
    // the register and the anchors as a whole (they stand together): gone with the phase pending, or there (empty)
    const active = next.recognition.phase === 'active'
    return recordOf(Object.entries(next).map(([k, v]) => [k, k === 'recognition' ? (active ? { phase: 'pending' } : emptyRecognition()) : v]))
  }
  const p = R.pick(PARTS)
  if (p.optional && next.recognition.phase !== 'active') next = recordOf(Object.entries(next).map(([k, v]) => [k, k === 'recognition' ? emptyRecognition() : v]))
  const op = R.int(10)
  if (p.kind === 'flags') return edit(next, p.at, (f) => { for (let i = 0; i < 2; i++) f = g.flags(f); return f })
  if (isList(p)) return edit(next, p.at, (xs) => g.listed(xs, p.kind))
  if (p.kind === 'facts') return edit(next, p.at, (f) => { for (let i = 0; i < 4; i++) f = g.facts(f); return f })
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
