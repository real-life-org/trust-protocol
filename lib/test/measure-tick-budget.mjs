#!/usr/bin/env node
// measure-tick-budget — what the bound on a commit (tick-room.ts) makes of the ticks that have the most to let go,
// over the logical rows test format. Not part of `npm test`.
//
//   node test/measure-tick-budget.mjs            (from lib/, after `npm run build`)
//
// Two cases, each with the budget that the format's capacity gives (a quarter of RECORD_LIMITS' commit) and with three
// quarters of it. (The whole is none: what a commit writes beside the rows counted, its head and its attempt, is then
// over the capacity, and the engine forms the round again with less.)
//   absence   300 contacts, the first tick after 91 days: 7 effects, 2 acts with 5 documents and a probe to each
//   ended     5,000 messages sent and delivered, their acts and documents, beside 20 contacts of the first case
// Per run: the ticks until none is due at once, the largest commit in bytes as the port measures the request and in
// rows, and the time of all ticks together, by the clock and of the processor (the steadier of the two on a busy
// machine), the median of five runs, invariant checks off, over a store in memory: the disk is not in it. `one value`:
// the same stock over the store of one value, one commit; there the time is that of a tick that is not divided.
import { loadavg } from 'node:os'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { tapped, HUB } from './delta-stock.mjs'
import { hubKeys } from './resume-budget-fixture.mjs'
import { LATE, aged } from './tick-budget-fixture.mjs'

const MIB = 1024 * 1024, RUNS = 5
const MORE = { bytes: RECORD_LIMITS.commitBytes * 3 / 4, rows: RECORD_LIMITS.commitRows * 3 / 4 }
const CASES = {
  absence: [{ effect: 2100, act: 600, probe: 300 }, 300],
  ended: [{ effect: 140, act: 40, probe: 20, ended: 5000 }, 20],
}
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** the ticks over one stock until none is due at once; `rows`: over the logical rows, else over one value */
async function ticks (state, budget, { capture = false, rows = true } = {}) {
  const over = await tapped(HUB, state, 'measure', { capture, logical: rows, keys: hubKeys, engine: budget ? { tickBudget: budget } : {} })
  const t0 = performance.now(), c0 = process.cpuUsage()
  let n = 0
  while ((await over.h.tick(LATE)).nextDueAt === LATE) n++
  return { n: n + 1, ms: performance.now() - t0, cpu: Object.values(process.cpuUsage(c0)).reduce((a, b) => a + b) / 1000, commits: over.commits }
}

console.log(`one commit carries ${RECORD_LIMITS.commitBytes / MIB} MiB in ${RECORD_LIMITS.commitRows} rows; load ${loadavg().map((x) => x.toFixed(1)).join(' ')}\n\n| case | over | budget | ticks | largest commit MB | its rows, most | total ms | processor ms |\n|---|---|---|---:|---:|---:|---:|---:|`)
for (const [name, [counts, contacts]] of Object.entries(CASES)) {
  const s = await aged(counts, { contacts })
  for (const [over, label, budget, rows] of [['one value', 'none', undefined, false], ['rows', 'a quarter', undefined, true], ['rows', 'three quarters', MORE, true]]) {
    const each = rows ? (await ticks(s, budget, { capture: true })).commits.map((c) => [c.logical.bytes, c.logical.rows]) : null
    const timed = []
    for (let i = 0; i < RUNS; i++) timed.push(await ticks(s, budget, { rows }))
    const most = (i) => Math.max(...each.map((x) => x[i]))
    console.log(`| ${name} | ${over} | ${label} | ${timed[0].n} | ${each ? (most(0) / 1e6).toFixed(2) : ''} | ${each ? most(1) : ''} | ${median(timed.map((t) => t.ms)).toFixed(0)} | ${median(timed.map((t) => t.cpu)).toFixed(0)} |`)
  }
}
console.log(`\nload at the end ${loadavg().map((x) => x.toFixed(1)).join(' ')}`)
