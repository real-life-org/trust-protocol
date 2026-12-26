#!/usr/bin/env node
// measure-report-batch — what it takes to record that a service took many documents: `report` one by one against
// `reportBatch`, over one value and over the logical rows test format. Not part of `npm test`.
//
//   node test/measure-report-batch.mjs [--contacts <n>] [--runs <n>] <reports> …   (from lib/, after `npm run build`)
//
// The stock: `contacts` (300) admitted contacts, and a round of the holder in which a star is to go to everybody. The
// first `reports` of the documents handed out are reported `accepted`. The time by the clock and of the processor
// (garbage collection on other threads included), the median of `runs` (7) with least and most by the clock,
// invariant checks off, over a store in memory: the disk, and what an adapter seals, is not in it. A first run warms
// up and is not counted. The one value's store keeps what it is given by reference. `longest` is the longest time
// the event loop did not turn.
import { loadavg } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { ALL, holder, hubKeys, stock } from './resume-budget-fixture.mjs'
import { tapped, HUB } from './delta-stock.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { contacts, runs, sizes } = measureArgsOrExit('usage: node test/measure-report-batch.mjs [--contacts <n>] [--runs <n>] <reports> …', { options: { contacts: 300, runs: 7 } })
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1]
const { state, when } = await stock(contacts, { open: 0 })
const H = await holder(state, 'measure', { budget: ALL, invariants: false })
const digests = (await H.h.resume(when)).outbound.map((o) => o.digest)
if (digests.length < sizes.at(-1)) throw new Error(`only ${digests.length} documents went out`)
const start = await H.read()

const load = () => loadavg().map((x) => x.toFixed(1)).join(' ')
const WAYS = {
  singly: async (h, reports) => { for (const r of reports) await h.report(r, when) },
  'singly, called at once': (h, reports) => Promise.all(reports.map((r) => h.report(r, when))),
  'one batch': async (h, reports) => { const r = await h.reportBatch(reports, when); if (r.taken !== reports.length) throw new Error(`taken ${r.taken}`) },
}
console.log(`${contacts} contacts; load ${load()}\n\n| reports | over | how | commits | ms | least to most | processor ms | longest ms |\n|---:|---|---|---:|---:|---:|---:|---:|`)
for (const count of sizes) for (const rows of [false, true]) for (const [name, way] of Object.entries(WAYS)) {
  const reports = digests.slice(0, count).map((digest) => ({ digest, status: 'accepted' }))
  const ms = [], cpu = [], longest = []
  let commits = 0
  for (let i = 0; i <= runs; i++) {
    const over = await tapped(HUB, start, 'measure', { capture: false, logical: rows, keys: hubKeys })
    commits = 0
    over.h.subscribe(() => { commits++ })
    await over.h.contacts()
    globalThis.gc?.()
    const loop = monitorEventLoopDelay({ resolution: 1 })
    loop.enable()
    await new Promise((resolve) => setTimeout(resolve, 5))
    const t0 = performance.now(), c0 = process.cpuUsage()
    await way(over.h, reports)
    const t = performance.now() - t0, c = process.cpuUsage(c0)
    await new Promise((resolve) => setTimeout(resolve, 5))
    loop.disable()
    if (i > 0) { ms.push(t); cpu.push((c.user + c.system) / 1000); longest.push(loop.max / 1e6) }
    await over.h.close()
  }
  console.log(`| ${count} | ${rows ? 'rows' : 'one value'} | ${name} | ${commits} | ${mid(ms).toFixed(0)} | ${Math.min(...ms).toFixed(0)} to ${Math.max(...ms).toFixed(0)} | ${mid(cpu).toFixed(0)} | ${mid(longest).toFixed(0)} |`)
}
console.log(`\nload at the end ${load()}`)
