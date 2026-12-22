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
import { inflate } from './rows-proxy.mjs'
import { jcs } from '../dist/core.js'
import { measureArgsOrExit } from './measure-args.mjs'

/** `--check`: the snapshot of every proxy commit is compared with jcs(next) (slow at large sizes) */
const { recognition, check, base, runs, sizes } = measureArgsOrExit('usage: node test/measure-rows-diff.mjs [--recognition] [--check] [--base <contacts>] [--runs <n>] <contacts> … (each a multiple of the base, at least the base)', { switches: ['recognition', 'check'], options: { base: 100, runs: 15 } })

const MAPS = CUT.filter((p) => p.kind === 'map' || p.kind === 'map2')
const get = (s, at) => at.reduce((v, k) => (v === undefined ? undefined : v[k]), s)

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
