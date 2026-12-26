#!/usr/bin/env node
// measure-report-batch — what it takes to record that a service took many documents: `report` one by one against
// `reportBatch`, over one value and over the logical rows test format. Not part of `npm test`.
//
//   node test/measure-report-batch.mjs [--contacts <n>] [--runs <n>] <reports> …   (from lib/, after `npm run build`)
//
// The stock: `contacts` (300) admitted contacts, and a round of the holder in which a star is to go to everybody. The
// first `reports` of the documents handed out are reported `accepted`: one by one, and in batches of 10, 25, 50 and
// all. The time by the clock and of the processor (garbage collection on other threads included), the median of `runs`
// (5) with least and most, invariant checks off, over a store in memory: the disk, and what an adapter seals, is not
// in it. The ways take turns within each run, and a first run warms up and is not counted. The one value's store keeps
// what it is given by reference. Between two calls the event loop turns once, as it does while a persistent store
// writes; `longest` is the longest time it did not turn, the median of the runs with the most. Over one value it
// depends on when the garbage collector comes: with `node --expose-gc` it runs before each run, and the blocks of
// small batches come out shorter than an app sees them.
import { loadavg } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { ALL, holder, hubKeys, stock } from './resume-budget-fixture.mjs'
import { tapped, HUB } from './delta-stock.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { contacts, runs, sizes } = measureArgsOrExit('usage: node test/measure-report-batch.mjs [--contacts <n>] [--runs <n>] <reports> …', { options: { contacts: 300, runs: 5 } })
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]
const { state, when } = await stock(contacts, { open: 0 })
const H = await holder(state, 'measure', { budget: ALL, invariants: false })
const digests = (await H.h.resume(when)).outbound.map((o) => o.digest)
if (digests.length < sizes.at(-1)) throw new Error(`only ${digests.length} documents went out`)
const start = await H.read()

const load = () => loadavg().map((x) => x.toFixed(1)).join(' ')
const turn = () => new Promise((resolve) => setImmediate(resolve))
const inBatches = (size) => async (h, reports) => {
  for (let i = 0; i < reports.length;) { const { taken } = await h.reportBatch(reports.slice(i, i + size), when); i += taken; await turn() }
}
const singly = async (h, reports) => { for (const r of reports) { await h.report(r, when); await turn() } }
console.log(`${contacts} contacts; load ${load()}\n\n| reports | over | how | commits | ms | least to most | processor ms | longest ms | at most |\n|---:|---|---|---:|---:|---:|---:|---:|---:|`)
for (const count of sizes) for (const rows of [false, true]) {
  const reports = digests.slice(0, count).map((digest) => ({ digest, status: 'accepted' }))
  const ways = [['singly', singly], ...[10, 25, 50].filter((n) => n < count).map((n) => [`batches of ${n}`, inBatches(n)]), ['one batch', inBatches(count)]]
    .map(([name, way]) => ({ name, way, ms: [], cpu: [], longest: [], commits: 0 }))
  for (let i = 0; i <= runs; i++) for (const w of ways) {
    const over = await tapped(HUB, start, 'measure', { capture: false, logical: rows, keys: hubKeys })
    w.commits = 0
    over.h.subscribe(() => { w.commits++ })
    await over.h.contacts()
    globalThis.gc?.()
    const loop = monitorEventLoopDelay({ resolution: 1 })
    loop.enable()
    await new Promise((resolve) => setTimeout(resolve, 5))
    const t0 = performance.now(), c0 = process.cpuUsage()
    await w.way(over.h, reports)
    const t = performance.now() - t0, c = process.cpuUsage(c0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    loop.disable()
    if (i > 0) { w.ms.push(t); w.cpu.push((c.user + c.system) / 1000); w.longest.push(loop.max / 1e6) }
    await over.h.close()
  }
  for (const { name, ms, cpu, longest, commits } of ways) console.log(`| ${count} | ${rows ? 'rows' : 'one value'} | ${name} | ${commits} | ${mid(ms).toFixed(0)} | ${Math.min(...ms).toFixed(0)} to ${Math.max(...ms).toFixed(0)} | ${mid(cpu).toFixed(0)} | ${mid(longest).toFixed(0)} | ${Math.max(...longest).toFixed(0)} |`)
}
console.log(`\nload at the end ${load()}`)
