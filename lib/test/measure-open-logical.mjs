#!/usr/bin/env node
// measure-open-logical — what a cold opening costs in the logical rows test format (engine-logical.ts): the time
// from the start of the opening until the engine has served its first snapshot, and the rows the record store
// scanned for it, at stocks of any size, over an `InMemoryRecordStore`. Not part of `npm test`.
//
//   node test/measure-open-logical.mjs 100 300 1000            (from lib/, after `npm run build`)
//   node test/measure-open-logical.mjs --base 20 --runs 5 20 60
//   node test/measure-open-logical.mjs --grouped 100 300       (the other form of the row keys, rows-key.ts)
//
// The stock is built as measure-rows-logical.mjs builds it (delta-stock.mjs, through the engine, the hub on the
// logical format; a size above the base is a proxy, rows-proxy.mjs with `ids`). Per size: the opening alone, the
// first snapshot alone, and both, with the scan calls and rows of each. Times are medians of `--runs` runs after
// one warm-up run. The machine is shared: the load average is printed.
import os from 'node:os'
import { stocks } from './delta-stock.mjs'
import { inflate } from './rows-proxy.mjs'
import { logicalRows } from '../dist/engine-logical.js'
import { createEngineOn } from '../dist/engine.js'
import { writeLogicalStock } from '../dist/rows-logical.js'
import { InMemoryRecordStore } from '../dist/testing.js'
import { seedKeys } from '../dist/index.js'
import { RowKeys } from '../dist/rows-key.js'
import { randomEntropy } from '../dist/entropy.js'
import { rowKey } from './rows-logical-fixture.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { base, runs, sizes, grouped } = measureArgsOrExit('usage: node test/measure-open-logical.mjs [--grouped] [--base <contacts>] [--runs <n>] <contacts> … (each a multiple of the base, at least the base)', { switches: ['grouped'], options: { base: 100, runs: 5 } })
const under = { rowKey, keyForm: grouped ? 'grouped' : 'flat' }

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
const ms = (x) => x.toFixed(x < 10 ? 2 : 1)
const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' / ')
const keys = seedKeys(new Uint8Array(64).fill(7))

/** a connection that counts its scan calls and the rows they returned */
function counting (conn) {
  const n = { scans: 0, rows: 0 }
  return {
    n,
    readHead: () => conn.readHead(),
    get: (k, v) => conn.get(k, v),
    async scan (r, v) { const got = await conn.scan(r, v); n.scans++; if (got.ok) n.rows += got.rows.length; return got },
    commit: (v, change) => conn.commit(v, change),
  }
}

async function once (root) {
  const conn = counting(root.connect())
  const t0 = performance.now()
  const engine = await createEngineOn(logicalRows(conn, under), { keys, entropy: { bytes: (_p, n) => crypto.getRandomValues(new Uint8Array(n)), id: () => crypto.randomUUID() } }, [])
  const t1 = performance.now()
  const opening = { ...conn.n }
  const snap = await engine.snapshot()
  const t2 = performance.now()
  await engine.close()
  if (typeof snap.commitSeq !== 'string') throw new Error('no snapshot')
  return { open: t1 - t0, first: t2 - t1, total: t2 - t0, opening, first_: { scans: conn.n.scans - opening.scans, rows: conn.n.rows - opening.rows } }
}

const started = performance.now()
console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus`)
for await (const s of stocks([base], { logical: true })) {
  console.log(`# stock of ${base} contacts built through the engine (hub on the logical format) after ${((performance.now() - started) / 1000).toFixed(1)} s; ${runs} runs per median; row keys ${under.keyForm}`)
  console.log('\n| contacts | load avg | opening ms | first snapshot ms | until first snapshot ms | scans (rows) in the opening | scans (rows) in the first snapshot |')
  console.log('|---|---|---:|---:|---:|---|---|')
  for (const size of sizes) {
    const copies = size / base - 1
    const hub = copies === 0 ? s.hub : inflate(s.hub, s.hub, copies, { ids: true }).before
    const root = new InMemoryRecordStore()
    await writeLogicalStock(root.connect(), hub, new RowKeys(under, crypto.subtle), randomEntropy())
    await once(root)
    const got = []
    for (let i = 0; i < runs; i++) got.push(await once(root))
    const c = got[0]
    console.log(`| ${size}${copies ? ' (proxy)' : ''} | ${load()} | ${ms(median(got.map((g) => g.open)))} | ${ms(median(got.map((g) => g.first)))} | ${ms(median(got.map((g) => g.total)))} | ${c.opening.scans} (${c.opening.rows}) | ${c.first_.scans} (${c.first_.rows}) |`)
  }
}
console.log(`\n# load average at the end (1/5/15 min): ${load()}; ${((performance.now() - started) / 1000).toFixed(0)} s in all`)
