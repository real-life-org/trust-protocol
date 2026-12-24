// The engine on the logical rows test format (src/engine-logical.ts) against the engine on the old `Store` as its
// model, with the drivers of engine-model-drive.mjs (the same as for the rows test format): generated sequences
// of acts, repeats, latch writes, views, foreign commits, conflicts, faults of the record store and failing reads,
// the same returns, announcements and states; and here after EVERY step a restart: a fresh opening on each stock
// reads the same state (every restart point of the history).
import { test } from 'node:test'
import { createLogicalEngine, logicalStock } from '../dist/testing.js'
import { run, coverage } from './engine-model-drive.mjs'
import { rowKey } from './rows-logical-fixture.mjs'

const SEQUENCES = 200
const logical = { stock: logicalStock, engine: (ports, modules, opts, opening) => createLogicalEngine(ports, modules, opts, { rowKey, ...opening }) }

test(`logical rows against the old store as model: ${SEQUENCES} generated sequences of 10 to 20 steps — the same returns, announcements per engine, the same state at every restart point and after reopening`, { timeout: 900_000 }, async () => {
  const all = []
  for (let seed = 1; seed <= SEQUENCES; seed++) all.push(await run(logical, seed, { restarts: true }))
  coverage(all)
})
