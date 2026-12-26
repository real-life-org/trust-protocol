#!/usr/bin/env node
// measure-move-logical — what the move of a one-value stock into the logical rows test format costs
// (rows-move-logical.ts), at stocks of any size, over an `InMemoryRecordStore`. Not part of `npm test`.
//
//   node test/measure-move-logical.mjs 300                                  (from lib/, after `npm run build`)
//   node test/measure-move-logical.mjs --base 20 --megabytes 5 --runs 3 60
//
// The stock is built as measure-rows-logical.mjs builds it (delta-stock.mjs, through the engine; a size above the base
// is a proxy, rows-proxy.mjs with `ids`). It is then filled to `--megabytes` (default 40, that of an app's stock with
// 300 contacts) with copies of its largest outbox item, an item to send with its envelope, under new keys.
//
// Every run is a process of its own, started cold, as a move at the start of an app is: it takes the text, writes it as
// the one value, drops its own copy, collects, and moves. Per run:
//
//   time       the whole call, and its phases by the progress reports
//   longest    the longest time the event loop did not turn, and the phase it fell into. The reference store answers without a
//              turn, so each of its calls is made after one here, as a store on disk would
//   memory     the resident size before the call and its highest during it (VmHWM, reset before; Linux). The reference store
//              keeps the old value and the rows in the same process: both are in these numbers
import os from 'node:os'
import { fork } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { jcs } from '../dist/core.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { InMemoryRecordStore, moveToLogicalRows } from '../dist/testing.js'
import { rowKey } from './rows-logical-fixture.mjs'

const load = () => os.loadavg().map((x) => x.toFixed(2)).join(' / ')

if (process.env.RLTP_MEASURE_CHILD === '1') {
  // one run, in the child
  let text = await new Promise((resolve) => process.once('message', resolve))
  const root = new InMemoryRecordStore()
  await root.connect().oldPort().commit(null, text)
  const conn = root.connect(), turn = () => new Promise((resolve) => setImmediate(resolve))
  const turning = Object.fromEntries(['readHead', 'get', 'scan', 'commit'].map((m) => [m, async (...a) => { await turn(); return conn[m](...a) }]))
  text = null
  await turn()
  globalThis.gc(); globalThis.gc()
  const mem = (name) => Number(new RegExp(`${name}:\\s+(\\d+) kB`).exec(readFileSync('/proc/self/status', 'utf8'))[1]) / 1024
  const before = mem('VmRSS')
  writeFileSync('/proc/self/clear_refs', '5')
  const t0 = performance.now(), phases = {}
  let phase = 'start', since = t0, longest = 0, where = null, last = t0, on = true, stages = 0
  const turned = () => { const n = performance.now(); if (n - last > longest) { longest = n - last; where = phase } last = n; if (on) setImmediate(turned) }
  setImmediate(turned)
  const onProgress = async (p) => {
    // the report waits for a turn: what ran before it counts to the phase before
    await turn()
    if (p.phase !== phase) { const n = performance.now(); phases[phase] = (phases[phase] ?? 0) + n - since; since = n; phase = p.phase }
    if ('stages' in p) stages = p.stages
  }
  const res = await moveToLogicalRows(turning, { rowKey, onProgress })
  await turn()
  on = false
  const t1 = performance.now()
  phases[phase] = (phases[phase] ?? 0) + t1 - since
  process.send({ kind: res.kind, check: res.check, rows: res.rows, stages, ms: t1 - t0, phases, longest, where, before, peak: mem('VmHWM') })
  process.disconnect()
} else {
  const { measureArgsOrExit } = await import('./measure-args.mjs')
  const { stocks } = await import('./delta-stock.mjs')
  const { inflate } = await import('./rows-proxy.mjs')
  const { base, runs, megabytes, sizes } = measureArgsOrExit('usage: node test/measure-move-logical.mjs [--base <contacts>] [--megabytes <n>] [--runs <n>] <contacts> … (each a multiple of the base, at least the base)', { options: { base: 100, megabytes: 40, runs: 5 } })
  console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus, ${os.cpus()[0].model}; node ${process.version}`)
  for await (const s of stocks([base])) {
    for (const size of sizes) {
      const copies = size / base - 1
      const hub = structuredClone(copies === 0 ? s.hub : inflate(s.hub, s.hub, copies, { ids: true }).before)
      const [name, item] = Object.entries(hub.outbox).filter(([, i]) => i.envelope !== undefined).reduce((a, b) => (jcs(b[1]).length > jcs(a[1]).length ? b : a))
      const own = jcs(hub).length, each = jcs(item).length + name.length + 12
      const added = Math.max(0, Math.ceil((megabytes * 1e6 - own) / each))
      for (let i = 0; i < added; i++) hub.outbox[`${name}~~${i}`] = item
      const text = encodeState(decodeState(hub))
      console.log(`\n## ${size} contacts${copies ? ` (proxy of ${base})` : ''}: ${Buffer.byteLength(text)} bytes of canonical text, ${own} of them before ${added} outbox items of ${each} bytes were added\n`)
      console.log('| run | load (1 min) | result | rows | stages | ms | start | decoding | writing | reading-back | activating | longest block ms | in | RSS before MB | peak MB |')
      console.log('|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|')
      for (let i = 1; i <= runs; i++) {
        const child = fork(fileURLToPath(import.meta.url), [], { execArgv: ['--expose-gc'], env: { ...process.env, RLTP_MEASURE_CHILD: '1' } })
        child.send(text)
        const r = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', (code) => reject(new Error(`the run ended with ${code}`))) })
        const f = (x) => (x ?? 0).toFixed(1)
        console.log(`| ${i} | ${os.loadavg()[0].toFixed(2)} | ${r.kind} (${r.check}) | ${r.rows} | ${r.stages} | ${f(r.ms)} | ${['start', 'decoding', 'writing', 'reading-back', 'activating'].map((p) => f(r.phases[p])).join(' | ')} | ${f(r.longest)} | ${r.where} | ${f(r.before)} | ${f(r.peak)} |`)
      }
    }
  }
  console.log(`\n# load average at the end (1/5/15 min): ${load()}`)
}
