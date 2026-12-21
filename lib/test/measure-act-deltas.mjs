#!/usr/bin/env node
// measure-act-deltas — the tables of act-deltas.test.mjs for stocks of any size. Not part of `npm test`.
//
//   node test/measure-act-deltas.mjs 100 300          (from lib/, after `npm run build`)
//   node test/measure-act-deltas.mjs --recognition 100
//
// Builds the hub's stock (delta-stock.mjs) up to each size given, runs every scenario on a copy at that size
// and prints, per scenario: the commits, the bytes of the whole state, the bytes and number of entries the
// commits changed, the entries rebuilt equal, and the rows touched; then the largest entry per row. A stock
// of a few hundred contacts takes minutes: each of its commits encodes the whole state.
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { summarize, largestEntries } from './state-delta.mjs'

const args = process.argv.slice(2)
const recognition = args.includes('--recognition')
const unknown = args.filter((a) => a !== '--recognition' && !/^[0-9]+$/.test(a))
// positive safe integers, each once, ascending: `stocks` builds up to each target in turn
const sizes = [...new Set(args.filter((a) => /^[0-9]+$/.test(a)).map(Number))].sort((a, b) => a - b)
if (!sizes.length || unknown.length || sizes.some((n) => !Number.isSafeInteger(n) || n < 1)) {
  console.error('usage: node test/measure-act-deltas.mjs [--recognition] <contacts> [<contacts> …]')
  process.exit(2)
}

const started = performance.now()
for await (const s of stocks(sizes, { recognition })) {
  console.log(`\n## ${s.size} contacts${recognition ? ', recognition register' : ''} (built after ${((performance.now() - started) / 1000).toFixed(1)} s)\n`)
  console.log('| scenario | commits | state bytes | bytes changed | entries changed | rebuilt equal | rows touched |')
  console.log('|---|---:|---:|---:|---:|---:|---|')
  for (const [name, run] of Object.entries(SCENARIOS)) {
    const t = performance.now()
    const m = summarize(await run(s))
    console.log(`| ${name} | ${m.commits} | ${m.stateBytes} | ${m.bytesChanged} | ${m.entriesChanged} | ${m.rebuiltEqual} | ${m.touched.join(', ')}${m.rebuilt.length ? ` (rebuilt equal: ${m.rebuilt.join(', ')})` : ''} | ${process.env.DELTA_TIMES ? ((performance.now() - t) / 1000).toFixed(1) + ' s' : ''}`)
  }
  console.log('\n| row | entries | largest entry bytes |')
  console.log('|---|---:|---:|')
  for (const [path, e] of Object.entries(largestEntries(s.hub))) console.log(`| ${path} | ${e.count} | ${e.bytes} |`)
}
