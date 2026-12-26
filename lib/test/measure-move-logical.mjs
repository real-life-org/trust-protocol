#!/usr/bin/env node
// measure-move-logical — what the move of a one-value stock into the logical rows test format costs
// (rows-move-logical.ts), at stocks of any size, over an `InMemoryRecordStore`. Not part of `npm test`.
//
//   node test/measure-move-logical.mjs 300                                  (from lib/, after `npm run build`)
//   node test/measure-move-logical.mjs --base 20 --megabytes 5 --runs 3 60
//   node test/measure-move-logical.mjs --live --heap 300                    (beside the times: live heap, smallest heap)
//
// The stock is built as measure-rows-logical.mjs builds it (delta-stock.mjs, through the engine; a size above the base
// is a proxy, rows-proxy.mjs with `ids`). It is then filled to `--megabytes` (default 40, that of an app's stock with
// 300 contacts) with copies of its largest outbox item, an item to send with its envelope, under new keys.
//
// Each size is measured twice: as built, all of it Latin-1, and with an emoji in the name of every card. A JavaScript
// engine keeps a text in one byte per character only while every character of it is Latin-1, so one emoji anywhere
// doubles what each text over the whole stock takes. A stock in use has some.
//
// Every run is a process of its own, started cold, as a move at the start of an app is: it reads the text from a file,
// writes it as the one value, drops its own copy, collects, and moves. Per run:
//
//   time       the whole call, and its phases by the progress reports
//   longest    the longest time the event loop did not turn, and the phase it fell into. The reference store answers without a
//              turn, so each of its calls is made after one here, as a store on disk would
//   memory     the resident size before the call and its highest during it (VmHWM, reset before; Linux). The reference store
//              keeps the old value and the rows in the same process: both are in these numbers
//
// `--live`: further runs, not timed, which collect at every call of the store, every report and at most every 20 ms between
// them, and say the most heap that was live at one of these moments above that before the call. What lives only within one
// step without a turn is not seen by it.
// `--heap`: the smallest `--max-old-space-size`, to 10 MB, with which the stock moves in `--runs` runs one after the other;
// one step below it at least one run fails.
import os from 'node:os'
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { jcs } from '../dist/core.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { InMemoryRecordStore, moveToLogicalRows } from '../dist/testing.js'
import { rowKey } from './rows-logical-fixture.mjs'

const load = () => os.loadavg().map((x) => x.toFixed(2)).join(' / ')

if (process.env.RLTP_MEASURE_CHILD !== undefined) {
  // one run, in the child
  const live = process.env.RLTP_MEASURE_CHILD === 'live'
  const root = new InMemoryRecordStore()
  await root.connect().oldPort().commit(null, readFileSync(process.env.RLTP_MEASURE_TEXT, 'utf8'))
  const conn = root.connect(), turn = () => new Promise((resolve) => setImmediate(resolve))
  await turn()
  const heap = () => { globalThis.gc(); return process.memoryUsage().heapUsed / 2 ** 20 }
  heap()
  const base = heap()
  const mem = (name) => Number(new RegExp(`${name}:\\s+(\\d+) kB`).exec(readFileSync('/proc/self/status', 'utf8'))[1]) / 1024
  const before = mem('VmRSS')
  let phase = 'start', on = true, stages = 0
  const most = {}
  let sampled = 0
  const sample = () => { if (live) { most[phase] = Math.max(most[phase] ?? 0, heap() - base); sampled = performance.now() } }
  const turning = Object.fromEntries(['readHead', 'get', 'scan', 'commit'].map((m) => [m, async (...a) => { await turn(); sample(); return conn[m](...a) }]))
  writeFileSync('/proc/self/clear_refs', '5')
  const t0 = performance.now(), phases = {}
  let since = t0, longest = 0, where = null, last = t0
  const turned = () => {
    const n = performance.now()
    if (n - last > longest) { longest = n - last; where = phase }
    if (live && n - sampled > 20) sample()
    last = n
    if (on) setImmediate(turned)
  }
  setImmediate(turned)
  const onProgress = async (p) => {
    // the report waits for a turn: what ran before it counts to the phase before
    await turn()
    sample()
    if (p.phase !== phase) { const n = performance.now(); phases[phase] = (phases[phase] ?? 0) + n - since; since = n; phase = p.phase }
    if ('stages' in p) stages = p.stages
  }
  const res = await moveToLogicalRows(turning, { rowKey, onProgress })
  await turn()
  on = false
  const t1 = performance.now()
  phases[phase] = (phases[phase] ?? 0) + t1 - since
  process.send({ kind: res.kind, check: res.check, rows: res.rows, stages, ms: t1 - t0, phases, longest, where, before, base, most, peak: mem('VmHWM') })
  process.disconnect()
} else {
  const { measureArgsOrExit } = await import('./measure-args.mjs')
  const { stocks } = await import('./delta-stock.mjs')
  const { inflate } = await import('./rows-proxy.mjs')
  const { base, runs, megabytes, sizes, live, heap } = measureArgsOrExit('usage: node test/measure-move-logical.mjs [--base <contacts>] [--megabytes <n>] [--runs <n>] [--live] [--heap] <contacts> … (each a multiple of the base, at least the base)', { switches: ['live', 'heap'], options: { base: 100, megabytes: 40, runs: 5 } })
  const dir = mkdtempSync(join(os.tmpdir(), 'measure-move-')), file = join(dir, 'state.json')
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
  /** one run in a process of its own: what it says, or null where it ended without a word */
  const run = (mode, argv = [], stdio = 'inherit') => new Promise((resolve) => {
    const child = fork(fileURLToPath(import.meta.url), [], { execArgv: ['--expose-gc', ...argv], env: { ...process.env, RLTP_MEASURE_CHILD: mode, RLTP_MEASURE_TEXT: file }, stdio: ['ignore', stdio, stdio, 'ipc'] })
    let said = null
    child.once('message', (m) => { said = m })
    child.once('exit', () => resolve(said))
  })
  const PHASES = ['start', 'decoding', 'writing', 'reading-back', 'activating'], f = (x) => (x ?? 0).toFixed(1)
  /** an emoji in the name of every card, the one text a person wrote that a stock of this kind holds */
  const withEmoji = (x) => {
    if (x === null || typeof x !== 'object') return x
    if (Array.isArray(x)) return x.map(withEmoji)
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, (k === 'card' || k === 'sentCard') && typeof v?.name === 'string' ? { ...v, name: `${v.name} \u{1F33B}` } : withEmoji(v)]))
  }
  console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus, ${os.cpus()[0].model}; node ${process.version}`)
  for await (const s of stocks([base])) {
    for (const size of sizes) {
      const copies = size / base - 1
      const hub = structuredClone(copies === 0 ? s.hub : inflate(s.hub, s.hub, copies, { ids: true }).before)
      const [name, item] = Object.entries(hub.outbox).filter(([, i]) => i.envelope !== undefined).reduce((a, b) => (jcs(b[1]).length > jcs(a[1]).length ? b : a))
      const own = jcs(hub).length, each = jcs(item).length + name.length + 12
      const added = Math.max(0, Math.ceil((megabytes * 1e6 - own) / each))
      for (let i = 0; i < added; i++) hub.outbox[`${name}~~${i}`] = item
      for (const emoji of [false, true]) {
        const text = encodeState(decodeState(emoji ? withEmoji(hub) : hub))
        if (/[^\u0000-\u00ff]/.test(text) !== emoji) throw new Error('the stock is not the one named')
        writeFileSync(file, text)
        console.log(`\n## ${size} contacts${copies ? ` (proxy of ${base})` : ''}, ${emoji ? 'an emoji in every card\'s name' : 'Latin-1 only'}: ${Buffer.byteLength(text)} bytes of canonical text, ${own} of them before ${added} outbox items of ${each} bytes were added\n`)
        console.log(`| run | load (1 min) | result | rows | stages | ms | ${PHASES.join(' | ')} | longest block ms | in | RSS before MB | peak MB |`)
        console.log('|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|')
        for (let i = 1; i <= runs; i++) {
          const r = await run('time')
          if (r === null) throw new Error('a run ended without a result')
          console.log(`| ${i} | ${os.loadavg()[0].toFixed(2)} | ${r.kind} (${r.check}) | ${r.rows} | ${r.stages} | ${f(r.ms)} | ${PHASES.map((p) => f(r.phases[p])).join(' | ')} | ${f(r.longest)} | ${r.where} | ${f(r.before)} | ${f(r.peak)} |`)
        }
        if (live) {
          console.log(`\n| live run | heap before MB | most above it, MB: ${PHASES.join(' | ')} |\n|---|---:|${PHASES.map(() => '---:|').join('')}`)
          for (let i = 1; i <= Math.min(runs, 3); i++) { const r = await run('live'); console.log(`| ${i} | ${f(r.base)} | ${PHASES.map((p) => f(r.most[p])).join(' | ')} |`) }
        }
        if (heap) {
          const moves = async (mb) => { for (let i = 0; i < runs; i++) if ((await run('heap', [`--max-old-space-size=${mb}`], 'ignore'))?.kind !== 'moved') return false; return true }
          let no = 5, yes = 200 // in steps of 10 MB
          while (yes - no > 1) { const mid = (yes + no) >> 1; if (await moves(mid * 10)) yes = mid; else no = mid }
          console.log(`\nsmallest --max-old-space-size with which it moves in ${runs} runs of ${runs}: ${yes === 200 ? 'none up to 1990' : yes * 10} MB (load ${os.loadavg()[0].toFixed(2)})`)
        }
      }
    }
  }
  console.log(`\n# load average at the end (1/5/15 min): ${load()}`)
}
