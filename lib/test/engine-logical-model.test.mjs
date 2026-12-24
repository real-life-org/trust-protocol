// The engine on the logical rows test format (src/engine-logical.ts) against the engine on the old `Store` as its
// model, with the drivers of engine-model-drive.mjs (the same as for the rows test format): generated sequences
// of acts, repeats, latch writes, views, foreign commits, conflicts, faults of the record store and failing reads,
// the same returns, announcements and states; and here after EVERY step a restart: a fresh opening on each stock
// reads the same state (every restart point of the history). And after every commit of every engine on the stock
// (the engine, the foreign one, each restarted one), landed, lost, in conflict or refused, the root in the stored
// head is the root of the stored rows (rows-tree-model.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore } from '../dist/testing.js'
import { createEngineOn } from '../dist/engine.js'
import { logicalRows } from '../dist/engine-logical.js'
import { run, coverage } from './engine-model-drive.mjs'
import { rootsSeen, rowKey } from './rows-logical-fixture.mjs'

const SEQUENCES = 200
const roots = []
const logical = {
  stock: () => new InMemoryRecordStore(),
  engine: async (ports, modules, opts, { stock, ...opening }) => ({ engine: await createEngineOn(logicalRows(rootsSeen(stock, roots), { rowKey, ...opening }), ports, modules, opts) }),
}

test(`logical rows against the old store as model: ${SEQUENCES} generated sequences of 10 to 20 steps — the same returns, announcements per engine, the same state at every restart point and after reopening; after every commit the head's root is that of the rows`, { timeout: 900_000 }, async (t) => {
  const all = []
  for (let seed = 1; seed <= SEQUENCES; seed++) all.push(await run(logical, seed, { restarts: true }))
  coverage(all)
  const ends = {}
  for (const r of roots) ends[r.end] = (ends[r.end] ?? 0) + 1
  t.diagnostic(`commits by their end: ${JSON.stringify(ends)}`)
  assert.equal(roots.filter((r) => r.head !== r.rows).length, 0, 'the root in the head is that of the rows after every commit')
  assert.ok(ends.ok > 1000 && ends.conflict > 100 && ends.unknown > 100 && ends.failed > 100, JSON.stringify(ends))
})
