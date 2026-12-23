#!/usr/bin/env node
// measure-recognition-start — what the start of the recognition register costs on a stock that has none
// (trust/recognition-begin.ts, run by `resume`): the time of the first resume of a holder whose state says
// `recognition: { phase: 'pending' }`, the phase it reaches, the commits it makes and the bytes they write, beside
// the same resume of the same stock with the register already kept. Not part of `npm test`.
//
//   node test/measure-recognition-start.mjs 30 100 300            (from lib/, after `npm run build`)
//   node test/measure-recognition-start.mjs --runs 5 30
//
// The stock is built through the engine (delta-stock.mjs): the hub has met each contact once and exchanged a
// message with it, so every relationship is one tuple with its kept probe. Its pending form is that state with
// the register taken away, which is what the migration of a stock of 0.51.0 writes where no chain was made. A
// stock with chained pairs is not measured here: this library makes none (the fixtures of recognition-legacy
// carry them). Keys are derived in Node (`seedKeys`); a platform key store answers more slowly. Times are medians
// of `--runs` runs after one warm-up run. The machine is shared: the load average is printed.
import os from 'node:os'
import { stocks, tapped, HUB } from './delta-stock.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { runs, sizes } = measureArgsOrExit('usage: node test/measure-recognition-start.mjs [--runs <n>] <contacts> …', { options: { runs: 3 } })

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
const ms = (x) => x.toFixed(x < 10 ? 2 : 1)
const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' / ')
const tuplesOf = (state) => Object.values(state.relationships).reduce((n, r) => n + r.tuples.length, 0)

/** one resume of a fresh holder over `state`: its time, the phase reached, its commits and their bytes */
async function resumed (state, tag, when) {
  const H = await tapped(HUB, state, tag)
  const t0 = performance.now()
  await H.h.resume(when)
  const time = performance.now() - t0
  const after = await H.snapshot()
  return { time, phase: after.recognition.phase, commits: H.commits.length, bytes: H.commits.reduce((n, c) => n + c.bytes, 0), pairs: Object.keys(after.recognition.register?.pairs ?? {}).length }
}

console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus; ${runs} runs per median`)
console.log('\n| contacts | tuples | first resume, start pending | phase reached | commits | bytes written | the same resume, register kept | commits |')
console.log('|---|---|---|---|---|---|---|---|')
for await (const s of stocks(sizes)) {
  const pending = { ...s.hub, recognition: { phase: 'pending' } }
  const when = s.when + 60_000
  const cold = [], warm = []
  let a = null, b = null
  for (let i = 0; i <= runs; i++) {
    a = await resumed(pending, `start/${s.size}/${i}`, when)
    b = await resumed(s.hub, `kept/${s.size}/${i}`, when)
    if (i > 0) { cold.push(a.time); warm.push(b.time) }
  }
  console.log(`| ${s.size} | ${tuplesOf(s.hub)} | ${ms(median(cold))} ms | ${a.phase} | ${a.commits} | ${a.bytes} | ${ms(median(warm))} ms | ${b.commits} |`)
}
console.log(`\n# load average at end: ${load()}`)
