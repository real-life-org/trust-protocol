#!/usr/bin/env node
// measure-forgotten-probes — the first tick after 91 days, in which every kept probe goes, of a holder that keeps a
// probe on the tuple of each contact. Not part of `npm test`.
//
//   node test/measure-forgotten-probes.mjs 300            (from lib/, after `npm run build`)
//
// Two stocks per size: with the candidate list on every tuple (opened before codec 15; n(n−1)/2 names), and without.
// Per stock: letting the probes go alone (`retainKept`), the whole tick over the store of one value and over the
// logical rows test format until none is due at once (there a tick is cut, tick-room.ts), each the median of three by
// the clock and, in brackets, of the processor (the steadier of the two on a busy machine), invariant checks off, over
// a store in memory: the disk is not in it.
import { loadavg } from 'node:os'
import { retainKept } from '../dist/trust/continuity.js'
import { tapped, HUB } from './delta-stock.mjs'
import { hubKeys } from './resume-budget-fixture.mjs'
import { keptStock } from './forgotten-stock.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { sizes } = measureArgsOrExit('usage: node test/measure-forgotten-probes.mjs <contacts> …', {})
/** the median of three runs, by the clock and of the processor; `f` answers what it did between its two marks */
const median = async (f) => {
  const xs = []
  for (let i = 0; i < 3; i++) xs.push(await f())
  const mid = (k) => xs.map((x) => x[k]).sort((a, b) => a - b)[1].toFixed(0)
  return `${mid(0)} (${mid(1)})`
}
const timed = async (f) => {
  const t0 = performance.now(), c0 = process.cpuUsage()
  await f()
  return [performance.now() - t0, Object.values(process.cpuUsage(c0)).reduce((a, b) => a + b) / 1000]
}
const load = () => loadavg().map((x) => x.toFixed(1)).join(' ')

console.log(`load ${load()}\n\n| contacts | names in lists | probes alone ms | tick, one value ms | tick, rows ms |\n|---:|---:|---:|---:|---:|`)
for (const n of sizes) {
  for (const lists of [true, false]) {
    const { state, when } = await keptStock(n, { lists })
    const tick = async (logical) => {
      const over = await tapped(HUB, state, 'measure', { capture: false, logical, keys: hubKeys })
      const took = await timed(async () => { while ((await over.h.tick(when)).nextDueAt === when); })
      if (Object.keys((await over.read()).recognition.register.facts.probes).length) throw new Error('the tick left a probe')
      return took
    }
    const alone = await median(() => timed(() => retainKept(state, when)))
    console.log(`| ${n} | ${Object.values(state.recognition.register.facts.candidates).flat().length} | ${alone} | ${await median(() => tick(false))} | ${await median(() => tick(true))} |`)
  }
}
console.log(`\nload at the end ${load()}`)
