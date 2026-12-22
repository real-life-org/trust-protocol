// The engine on the rows test format against the engine on the old `Store` as its model; the drivers are in
// engine-model-drive.mjs (shared with the logical rows test format).
import { test } from 'node:test'
import { createRowsEngine, rowsStock } from '../dist/testing.js'
import { run, coverage } from './engine-model-drive.mjs'

const SEQUENCES = 200
const rows = { stock: rowsStock, engine: createRowsEngine }

test(`rows against the old store as model: ${SEQUENCES} generated sequences of 10 to 20 steps — the same returns, announcements per engine, and state after reopening`, { timeout: 600_000 }, async () => {
  const all = []
  for (let seed = 1; seed <= SEQUENCES; seed++) all.push(await run(rows, seed))
  // every kind of step ran, each fault on each kind of act
  coverage(all)
})
