#!/usr/bin/env node
// measure-rows-logical — what a commit and a cold load cost in the logical rows test format (engine-logical.ts),
// per act kind, at stocks of any size, over an `InMemoryRecordStore`. Not part of `npm test`.
//
//   node test/measure-rows-logical.mjs 100 300 1000            (from lib/, after `npm run build`)
//   node test/measure-rows-logical.mjs --base 20 --runs 5 20 60
//
// Builds the hub's stock (delta-stock.mjs) through the engine, the hub over the logical format, up to `--base`
// contacts (default 100), and runs every scenario on it. A size above the base is a proxy (rows-proxy.mjs with
// `ids`: every map entry copied under new keys, the copies carrying their key as id, so that the codec accepts the
// proxy and its validation and load can be timed).
//
// Per size: the stock written as rows, its rows and bytes; the cold load (a fresh opening's read: scan and join,
// then the admission: the codec's validator, the Type-URI refusal, the freeze), and in it
// the scans that look for rows where none may stand (each gap between the families, the attempt rows) and the tree over
// the rows (rows-tree.ts: built from the pairs of key and id, its root compared); and today's
// admission of the whole state by the one value (`encodeKeeping`: canonical text, parse, validate), which every
// commit of `oneValue` pays. Per scenario (all its commits): the admission split into the diff (changes and next snapshot) and the
// validation of the next snapshot as the engine runs it (`admitFrozenCanonical`, over a `before` that an earlier
// admission filled the memo with, a fresh diff's state in every run so that nothing of the run before is reused),
// beside the whole-state validation of the same state (`admitCanonical`, what the admission cost before it
// validated only what changed); `prepareWrite` (the request, the head, the capacity check, the `get` of the fresh attempt), in it the tree moved on, and the
// store's commit; the rows put, deleted and added, the bytes of the requests, the largest commit in rows and bytes;
// and a commit over the port's limits, refused as `store-capacity`. A write names rows that stand, so the stock is
// brought to each commit's `before` first, and back to it after every run, by commits that are not measured.
//
// Times are medians of `--runs` runs after one warm-up run. The machine is shared: the load average is printed.
import os from 'node:os'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { inflate } from './rows-proxy.mjs'
import { diff } from '../dist/rows-diff.js'
import { admitCanonical, admitFrozenCanonical, encodeKeeping } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { logicalRows, LogicalCandidate } from '../dist/engine-logical.js'
import { gapsOf, loadLogical, writeLogicalStock } from '../dist/rows-logical.js'
import { InMemoryRecordStore } from '../dist/testing.js'
import { recordCommitMeasure, RECORD_LIMITS } from '../dist/record-store.js'
import { freezeDeep } from '../dist/util-freeze.js'
import { RowKeys } from '../dist/rows-key.js'
import { readEnvelope } from '../dist/rows-envelope.js'
import { RowTree } from '../dist/rows-tree.js'
import { randomEntropy } from '../dist/entropy.js'
import { contentsOf, under } from './rows-logical-fixture.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { base, runs, sizes } = measureArgsOrExit('usage: node test/measure-rows-logical.mjs [--base <contacts>] [--runs <n>] <contacts> … (each a multiple of the base, at least the base)', { options: { base: 100, runs: 7 } })
const rowKeys = new RowKeys(under, crypto.subtle)
const check = await rowKeys.check()

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
async function time (fn, n = runs) {
  await fn()
  const t = []
  for (let i = 0; i < n; i++) { const t0 = performance.now(); await fn(); t.push(performance.now() - t0) }
  return median(t)
}
const ms = (x) => x.toFixed(x < 10 ? 2 : 1)
const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' / ')
const ctx = { entropy: { bytes: (_p, n) => crypto.getRandomValues(new Uint8Array(n)), id: () => crypto.randomUUID() }, subtle: crypto.subtle }

/** a connection that keeps the last commit's request measured */
function recording (conn) {
  const seen = { last: null, pairs: null }
  return {
    seen,
    readHead: () => conn.readHead(),
    get: (k, v) => conn.get(k, v),
    scan: (r, v) => conn.scan(r, v),
    commit (v, change) {
      const m = recordCommitMeasure(v, change)
      seen.last = { puts: [...change.put, ...change.add].filter((r) => r.key.startsWith('r/')).length, dels: change.del.filter((k) => k.startsWith('r/')).length, adds: change.add.filter((r) => r.key.startsWith('a/')).length, bytes: m.bytes, rows: m.rows }
      seen.pairs = { set: [...change.put, ...change.add].filter((r) => r.key.startsWith('r/')).map((r) => ({ key: r.key, id: readEnvelope(r.value).id })), del: change.del.filter((k) => k.startsWith('r/')) }
      return conn.commit(v, change)
    },
  }
}

const started = performance.now()
console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus`)
for await (const s of stocks([base], { logical: true })) {
  console.log(`# stock of ${base} contacts built through the engine (hub on the logical format) after ${((performance.now() - started) / 1000).toFixed(1)} s; ${runs} runs per median`)
  const scenarios = {}
  for (const [name, run] of Object.entries(SCENARIOS)) scenarios[name] = (await run({ ...s, logical: true })).map((c) => ({ before: c.before, next: c.next }))
  for (const size of sizes) {
    const copies = size / base - 1
    const hub = copies === 0 ? s.hub : inflate(s.hub, s.hub, copies, { ids: true }).before
    console.log(`\n## ${size} contacts${copies ? ` (proxy: every map entry of the stock of ${base} copied ${copies} times)` : ' (the stock as built)'}; load ${load()}\n`)
    // the stock
    const root = new InMemoryRecordStore()
    const t0 = performance.now()
    const written = await writeLogicalStock(root.connect(), hub, rowKeys, randomEntropy())
    const writeMs = performance.now() - t0
    const stateBytes = Buffer.byteLength(jcs(hub))
    let rows = 0
    const scan = await loadLogical(root.connect(), check, null)
    if (scan.kind === 'loaded') rows = scan.table.size
    const n = Math.max(1, Math.min(runs, size >= 1000 ? 3 : runs))
    const tScan = await time(async () => { const g = await loadLogical(root.connect(), check, null); if (g.kind !== 'loaded') throw new Error(g.kind) }, n)
    // the scans of a load beside those of the state rows, as `loadLogical` makes them
    const conn = root.connect(), gaps = gapsOf(['a', 'r'])
    const tGaps = await time(async () => { for (const r of [...gaps.map((g) => ({ ...g, limit: 1 })), { from: 'a/', to: 'a0', limit: 500 }]) await conn.scan(r, written.version) }, Math.max(n, 20))
    const pairs = (await contentsOf(root.connect())).rows.filter((r) => r.key.startsWith('r/')).map((r) => ({ key: r.key, id: readEnvelope(r.value).id }))
    const tTree = await time(async () => { if ((await RowTree.of(pairs, crypto.subtle)).root !== scan.head.families.r.root) throw new Error('root') }, Math.max(n, 20))
    const joined = (await loadLogical(root.connect(), check, null)).state
    const tValidate = await time(() => { admitCanonical(joined) }, n)
    const tCold = await time(async () => { (await logicalRows(root.connect(), under)(ctx).read(null)).admitted() }, n)
    const tOne = await time(() => { encodeKeeping(hub) }, n)
    console.log(`stock: ${rows} rows, ${(stateBytes / 1e6).toFixed(1)} MB of canonical text, written in ${written.commits} commits (${ms(writeMs)} ms)`)
    console.log(`cold load: ${ms(tCold)} ms (scan and join ${ms(tScan)} ms, validation ${ms(tValidate)} ms, rest: freeze); in the scan, ${gaps.length} gaps and the attempt rows: ${tGaps.toFixed(3)} ms, the tree: ${ms(tTree)} ms`)
    console.log(`today's admission of the whole state by the one value (encodeKeeping), paid by every commit of oneValue: ${ms(tOne)} ms\n`)
    // the persistence on the stock, its base at the current token
    const rec = recording(root.connect())
    const P = logicalRows(rec, under)(ctx)
    await P.open()
    let version = (await root.connect().readHead()).version
    if (!(await P.read(version)).hit) throw new Error('the opening does not hold the token')
    /** the state the stock holds; `to` brings it to another, not measured, by as many commits as the port's limits
     *  ask for (undoing a cleaning puts back what one commit deleted) */
    let stands = hub
    const to = async (state) => {
      const { changes } = diff(stands, state)
      const parts = [[]]
      let bytes = 0, rows = 0
      for (const c of changes) {
        const b = c.op === 'put' ? 2 * Buffer.byteLength(c.text) + 1024 : 0, r = (c.op === 'put' ? c.rows.length : 0) + c.stale.length
        if (parts.at(-1).length > 0 && (bytes + b > RECORD_LIMITS.commitBytes / 2 || rows + r > RECORD_LIMITS.commitRows / 2)) { parts.push([]); bytes = rows = 0 }
        parts.at(-1).push(c); bytes += b; rows += r
      }
      for (const part of parts) {
        const w = await P.prepareWrite(version, new LogicalCandidate(stands, { changes: part, state }))
        const r = await w.commit()
        if (!r.ok) throw new Error('conflict')
        version = r.version
      }
      stands = state
    }
    console.log('| scenario | commits | diff ms | validate ms | admit ms | whole-state validation ms | prepareWrite ms | in it the tree ms | commit ms | rows put | rows deleted | bytes | largest commit (rows, bytes) |')
    console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|')
    for (const [name, commits] of Object.entries(scenarios)) {
      const m = { diff: 0, validate: 0, whole: 0, prepare: 0, tree: 0, commit: 0, puts: 0, dels: 0, bytes: 0, maxRows: 0, maxBytes: 0, refused: [] }
      for (const c of commits) {
        const { before, next } = copies === 0 ? c : inflate(c.before, c.next, copies, { ids: true })
        freezeDeep(before)
        // the snapshot before, admitted as the engine admitted it (by the commit before, or by the cold load)
        admitFrozenCanonical(before)
        m.diff += await time(() => { diff(before, next) })
        const d = diff(before, next)
        m.whole += await time(() => { admitCanonical(d.state) })
        // the engine's admission: each run on the state of a fresh diff, whose changed containers no run has seen
        const tv = []
        for (let i = 0; i <= runs; i++) {
          const fresh = diff(before, next).state
          const a = performance.now()
          admitFrozenCanonical(fresh)
          if (i > 0) tv.push(performance.now() - a)
        }
        m.validate += median(tv)
        const cand = new LogicalCandidate(before, d)
        let refused = null
        const tp = [], tc = [], tt = []
        await to(before)
        for (let i = 0; i <= runs; i++) {
          const a = performance.now()
          let w
          try { w = await P.prepareWrite(version, cand) } catch (e) {
            if (e.code !== 'store-capacity') throw e
            refused = e.message
            break
          }
          const b = performance.now()
          // the tree as the commit finds it, from the stock; not measured
          const stood = await RowTree.of((await contentsOf(root.connect())).rows.filter((x) => x.key.startsWith('r/')).map((x) => ({ key: x.key, id: readEnvelope(x.value).id })), crypto.subtle)
          const c0 = performance.now()
          const r = await w.commit()
          const e = performance.now()
          if (!r.ok) throw new Error('conflict')
          version = r.version
          stands = d.state
          const l = rec.seen.last
          const t0 = performance.now()
          await stood.after(rec.seen.pairs)
          tt.push(performance.now() - t0)
          await to(before)
          rec.seen.last = l
          if (i > 0) { tp.push(b - a); tc.push(e - c0) } else tt.pop()
        }
        if (refused !== null) { m.refused.push(refused.replace(/^logical: /, '')); continue }
        m.prepare += median(tp); m.tree += median(tt); m.commit += median(tc)
        const l = rec.seen.last
        m.puts += l.puts; m.dels += l.dels; m.bytes += l.bytes
        m.maxRows = Math.max(m.maxRows, l.rows); m.maxBytes = Math.max(m.maxBytes, l.bytes)
      }
      const admit = m.diff + m.validate
      const largest = m.refused.length ? `REFUSED: ${m.refused.join('; ')}` : `${m.maxRows} of ${RECORD_LIMITS.commitRows}, ${m.maxBytes} of ${RECORD_LIMITS.commitBytes}`
      console.log(`| ${name} | ${commits.length} | ${ms(m.diff)} | ${ms(m.validate)} | ${ms(admit)} | ${ms(m.whole)} | ${ms(m.prepare)} | ${ms(m.tree)} | ${ms(m.commit)} | ${m.puts} | ${m.dels} | ${m.bytes} | ${largest} |`)
    }
  }
}
console.log(`\n# load average at the end (1/5/15 min): ${load()}; ${((performance.now() - started) / 1000).toFixed(0)} s in all`)
