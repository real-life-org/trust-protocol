#!/usr/bin/env node
// measure-rows-per-act — what each act writes over the logical rows test format at stocks of many contacts, and the
// first write of such a stock: node test/measure-rows-per-act.mjs 20 100 300. A tool, no test; one JSON line per act.
import { writeLogicalStock } from '../dist/rows-logical.js'
import { RowKeys } from '../dist/rows-key.js'
import { cut } from '../dist/rows-cut.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { InMemoryRecordStore } from '../dist/testing.js'
import { measureArgsOrExit } from './measure-args.mjs'
import { fixedEntropy } from './delta-stock.mjs'
import { under } from './rows-logical-fixture.mjs'
import { ACROSS, INSIDE, again, stockOf, summed } from './rows-per-act-fixture.mjs'

const { sizes } = measureArgsOrExit('usage: node test/measure-rows-per-act.mjs <contacts> …')
const say = (n, act, x) => console.log(JSON.stringify({ n, act, ...x }))
for (const n of sizes) {
  const s = await stockOf(n), records = new InMemoryRecordStore(), commits = []
  const store = { readHead: () => records.readHead(), get: (k, v) => records.get(k, v), scan: (r, v) => records.scan(r, v), commit (v, c) { commits.push(recordCommitMeasure(v, c)); return records.commit(v, c) } }
  await writeLogicalStock(store, s, new RowKeys(under, crypto.subtle), fixedEntropy('measure'))
  say(n, 'first write', { commits: commits.length, puts: cut(s).length, rows: commits.map((c) => c.rows), bytes: commits.reduce((k, c) => k + c.bytes, 0) })
  for (const [act, run] of Object.entries(INSIDE)) say(n, act, summed(await run(s, n >> 1)))
  for (const [act, run] of Object.entries(ACROSS)) say(n, act, summed(await run(s, n)))
  const { all, by } = await again(s)
  say(n, 'the same person met again, all of it', summed(all))
  for (const [act, commits] of Object.entries(by)) say(n, act, summed(commits))
}
