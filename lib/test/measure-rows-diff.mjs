#!/usr/bin/env node
// measure-rows-diff — the time of rows-diff.ts `diff` (the changes and the next snapshot, one walk) per act kind,
// at stocks of any size. Not part of `npm test`.
//
//   node test/measure-rows-diff.mjs 100 300 1000                 (from lib/, after `npm run build`)
//   node test/measure-rows-diff.mjs --recognition --base 50 100 300 1000
//   node test/measure-rows-diff.mjs --check --base 5 5 10 20          (the proxy's snapshots checked against jcs(next))
//
// Builds the hub's stock (delta-stock.mjs) through the engine up to `--base` contacts (default 100; the build is
// quadratic: about 6 min at 100, 50 min at 300) and runs every scenario on it. A size above the base is a proxy:
// each commit's `before` and `next` with every entry of every map copied (size / base - 1) times under new keys,
// `next` sharing the copies with `before` exactly as it shares the originals, and copies of an entry the act
// removed removed with it (so a tick that expires entries expires their copies too). What the act changes stays
// the same; what the walk compares and the containers it rebuilds grow with the size.
//
// Per scenario (all its commits): the rows put and deleted, the median time of `diff` over `--runs` runs (after
// three warm-up runs), and as a reference the identity walk alone (every key of every map the act replaced, in
// `next` and in `before`, compared by identity: what the review timed as its "diff"); the difference of the two
// is what the rest costs: the canonical text, rows and parsed value of what changed, the reads at the boundary,
// and the fresh containers of the snapshot.
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { diff } from '../dist/rows-diff.js'
import { CUT } from '../dist/rows-cut.js'
import { jcs } from '../dist/core.js'

/**
 * The arguments, read once and strictly: a switch at most once, an option at most once and with its operand,
 * every number a positive safe integer in plain digits, nothing unknown. Anything else is refused before a
 * stock is built. `--check`: the snapshot of every proxy commit is compared with jcs(next) (slow at large sizes).
 */
function parse (argv) {
  const number = (t) => (typeof t === 'string' && /^[1-9][0-9]*$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : null)
  const got = { recognition: false, check: false, base: null, runs: null, sizes: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--recognition' || a === '--check') {
      const k = a.slice(2)
      if (got[k]) return null
      got[k] = true
    } else if (a === '--base' || a === '--runs') {
      const k = a.slice(2), n = number(argv[++i])
      if (got[k] !== null || n === null) return null
      got[k] = n
    } else {
      const n = number(a)
      if (n === null) return null
      got.sizes.push(n)
    }
  }
  const base = got.base ?? 100, runs = got.runs ?? 15
  const sizes = [...new Set(got.sizes)].sort((x, y) => x - y)
  if (!sizes.length || sizes.some((n) => n < base || n % base !== 0)) return null
  return { recognition: got.recognition, check: got.check, base, runs, sizes }
}
const parsed = parse(process.argv.slice(2))
if (parsed === null) {
  console.error('usage: node test/measure-rows-diff.mjs [--recognition] [--check] [--base <contacts>] [--runs <n>] <contacts> … (each a multiple of the base, at least the base)')
  process.exit(2)
}
const { recognition, check, base, runs, sizes } = parsed

const MAPS = CUT.filter((p) => p.kind === 'map' || p.kind === 'map2')
const get = (s, at) => at.reduce((v, k) => (v === undefined ? undefined : v[k]), s)
const define = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })

/** a canonical frozen record of `entries` (sorted, so that an array index comes first by itself) */
function canonical (entries) {
  const o = {}
  for (const [k, v] of entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) define(o, k, v)
  return Object.freeze(o)
}

const WRAPPERS = new Set(['', ...CUT.flatMap((p) => p.at.slice(0, -1).map((_, i) => p.at.slice(0, i + 1).join('.')))])
const MAP_AT = new Map(MAPS.map((p) => [p.tag, p]))

/** `before` and `next` of one commit with every map entry copied `copies` times (see the head of this file) */
function inflate (before, next, copies) {
  if (copies === 0) return { before, next }
  /** before' of each object of before, made once, so that next shares exactly what it shares with before */
  const made = new Map()
  /** [before', next'] at `at`; next' is before' wherever next is before */
  const at2 = (b, n, at) => {
    const dotted = at.join('.')
    if (MAP_AT.has(dotted)) {
      if (b === undefined) return [b, n]
      const extra = []
      for (const k of Object.keys(b)) for (let i = 1; i <= copies; i++) extra.push([`${k}~${i}`, b[k], k])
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

/** the reference: every key of every map the act replaced, in next and in before, compared by identity */
function identityWalk (before, next) {
  let same = 0
  for (const p of MAPS) {
    const b = get(before, p.at), n = get(next, p.at)
    if (b === n || b === undefined || n === undefined) continue
    for (const k of Object.keys(n)) if (Object.hasOwn(b, k) && b[k] === n[k]) same++
    for (const k of Object.keys(b)) if (!Object.hasOwn(n, k)) same--
  }
  return same
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
function time (fn) {
  for (let i = 0; i < 3; i++) fn()
  const t = []
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); fn(); t.push(performance.now() - t0) }
  return median(t)
}

const started = performance.now()
for await (const s of stocks([base], { recognition })) {
  console.log(`# stock of ${base} contacts${recognition ? ', recognition register' : ''}, built after ${((performance.now() - started) / 1000).toFixed(1)} s; ${runs} runs per median`)
  const scenarios = {}
  for (const [name, run] of Object.entries(SCENARIOS)) scenarios[name] = (await run(s)).map((c) => ({ before: c.before, next: c.next }))
  for (const size of sizes) {
    const copies = size / base - 1
    console.log(`\n## ${size} relationships${copies ? ` (proxy: every map entry of the stock of ${base} copied ${copies} times)` : ' (the stock as built)'}\n`)
    console.log('| scenario | commits | puts | dels | diff and snapshot ms | identity walk alone ms | difference ms |')
    console.log('|---|---:|---:|---:|---:|---:|---:|')
    for (const [name, commits] of Object.entries(scenarios)) {
      let puts = 0, dels = 0, total = 0, walk = 0
      for (const c of commits) {
        const { before, next } = inflate(c.before, c.next, copies)
        const r = diff(before, next)
        for (const x of r.changes) x.op === 'put' ? puts++ : dels++
        if (check && jcs(r.state) !== jcs(next)) throw new Error(`${name} at ${size}: the snapshot is not jcs(next)`)
        total += time(() => diff(before, next))
        walk += time(() => identityWalk(before, next))
      }
      console.log(`| ${name} | ${commits.length} | ${puts} | ${dels} | ${total.toFixed(2)} | ${walk.toFixed(2)} | ${(total - walk).toFixed(2)} |`)
    }
  }
}
