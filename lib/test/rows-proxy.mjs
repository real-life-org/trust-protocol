// rows-proxy — a proxy of a larger stock (measure-rows-diff.mjs, measure-rows-logical.mjs): `before` and `next` of
// one commit with every entry of every map of the cut copied `copies` times under new keys, `next` sharing the
// copies with `before` exactly as it shares the originals, and copies of an entry the act removed removed with it.
// What the act changes stays the same; what a walk compares, the rows a load reads and what a whole-state check
// reads grow with the size.
//
// `ids: true` makes a proxy the codec accepts: a copy of an entry whose map names an id field (rows-cut.ts `id`)
// carries its new key there (a new object, made once and shared by `before` and `next`). Without it the copies keep
// the original's id, which only the diff (which never reads an unchanged entry) tolerates. The maps of the
// recognition register (`recognition.anchors`, `recognition.register.pairs`) are not copied then: their keys are
// tuples the register's facts name, and a copy under a new key is one the facts do not know. The proxy's register
// is that of the stock as built. Nor are the views of the star and the group star (`trustViews`): a view stands
// under the digest of its content, and a copy under a new key is not one.
import { PARTS } from './rows-generator.mjs'

const MAPS = PARTS.filter((p) => p.kind === 'map' || p.kind === 'map2')
const define = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })

/** a canonical frozen record of `entries` (sorted, so that an array index comes first by itself) */
function canonical (entries) {
  const o = {}
  for (const [k, v] of entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) define(o, k, v)
  return Object.freeze(o)
}

const WRAPPERS = new Set(['', ...PARTS.flatMap((p) => p.at.slice(0, -1).map((_, i) => p.at.slice(0, i + 1).join('.')))])
const MAP_AT = new Map(MAPS.map((p) => [p.tag, p]))
/** the maps whose keys the content fixes: tuples of the recognition register's facts, digests of views (see the
 *  head of this file) */
const REGISTER_MAPS = new Set(['recognition.anchors', 'recognition.register.pairs', 'trustViews.star', 'trustViews.groupStar'])

/** `before` and `next` of one commit with every map entry copied `copies` times (see the head of this file) */
export function inflate (before, next, copies, { ids = false } = {}) {
  if (copies === 0) return { before, next }
  /** before' of each object of before, made once, so that next shares exactly what it shares with before */
  const made = new Map()
  /** the copy of an entry under a new key: the entry itself, or with its id field set to the key */
  const copied = new Map()
  const copyOf = (p, k, v) => {
    if (!ids || p.id === undefined || p.kind !== 'map' || v === null || typeof v !== 'object') return v
    let byKey = copied.get(v)
    if (byKey === undefined) { byKey = new Map(); copied.set(v, byKey) }
    if (!byKey.has(k)) byKey.set(k, Object.freeze({ ...v, [p.id]: k }))
    return byKey.get(k)
  }
  /** [before', next'] at `at`; next' is before' wherever next is before */
  const at2 = (b, n, at) => {
    const dotted = at.join('.')
    if (MAP_AT.has(dotted) && !(ids && REGISTER_MAPS.has(dotted))) {
      const p = MAP_AT.get(dotted)
      if (b === undefined) return [b, n]
      const extra = []
      for (const k of Object.keys(b)) for (let i = 1; i <= copies; i++) extra.push([`${k}~${i}`, copyOf(p, `${k}~${i}`, b[k]), k])
      if (!made.has(b)) made.set(b, canonical([...Object.entries(b), ...extra.map(([k, v]) => [k, v])]))
      const b2 = made.get(b)
      if (n === b) return [b2, b2]
      if (n === undefined || n === null || typeof n !== 'object') return [b2, n]
      const n2 = { ...n }
      for (const [k, v, of] of extra) if (Object.hasOwn(n, of)) define(n2, k, v)
      return [b2, n2]
    }
    if (!WRAPPERS.has(dotted)) return [b, n]
    let b2 = b === undefined ? undefined : made.get(b)
    if (b !== undefined && b2 === undefined) {
      b2 = {}
      for (const k of Object.keys(b)) define(b2, k, at2(b[k], b[k], [...at, k])[0])
      made.set(b, Object.freeze(b2))
    }
    if (n === b) return [b2, b2]
    if (n === undefined || n === null || typeof n !== 'object') return [b2, n]
    const n2 = {}
    for (const k of Object.keys(n)) {
      const bk = b !== undefined && Object.hasOwn(b, k) ? b[k] : undefined
      define(n2, k, n[k] === bk && b2 !== undefined ? b2[k] : at2(bk, n[k], [...at, k])[1])
    }
    return [b2, n2]
  }
  const [b2, n2] = at2(before, next, [])
  return { before: b2, next: n2 }
}
