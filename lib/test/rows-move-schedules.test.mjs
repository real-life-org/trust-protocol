// rows-move-schedules: every schedule within a bound of movers (src/rows-move.ts, and src/rows-move-logical.ts over the
// same configurations), cleaners (src/rows-clear.ts) and
// one old-port writer on one stock, judged from the transaction history (test/move-schedules.mjs).
//
// Phase 1: one chunk, one page each. Phase 2: two pages (a leftover of two rows cleared page by page; a state of
// two chunks staged in two stages). Each configuration names its bound: every interleaving of the actors' store
// calls ("every interleaving"), or every schedule with at most two preemptions; and at most one injected
// `unknown` (written or not) at any commit, unless named otherwise. Each is a test of its own. RLTP_MOVE_SWEEP=1 adds the unknown to the
// configurations that run without it and raises the bound of the three-actor movers (a larger sweep, by hand).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { explore } from './move-schedules.mjs'
import { emptyState } from '../dist/testing.js'
import { CODEC, encodeState } from '../dist/internal.js'
import { CHUNK_BYTES, chunkKey } from '../dist/rows-format.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { stageProgress } from '../dist/rows-move.js'

const SWEEP = process.env.RLTP_MOVE_SWEEP === '1'
const SWITCHES = 2
const T = { timeout: 1_200_000 }

const st = (note, pad = 2000) => ({ ...emptyState(CODEC), profile: { body: { note, zpad: 'x'.repeat(pad) }, revision: '1' } })
const BROKEN = '{"codec":'
const mover = (mark, options) => ({ kind: 'mover', mark, ...(options ? { options } : {}) })
const cleaner = (options) => ({ kind: 'cleaner', ...(options ? { options } : {}) })
const writer = (value) => ({ kind: 'writer', value })

/** a state of exactly two chunks, and the page budget of one chunk per stage */
const twoChunks = (note) => { const base = encodeState(st(note, 0)).length; return st(note, 2 * CHUNK_BYTES - base) }
const oneChunkPage = recordCommitMeasure('x', { kind: 'stage', progress: stageProgress('0'.repeat(32), 2, 'f'.repeat(64), 2), put: [{ key: chunkKey(1, 0), value: 'x'.repeat(CHUNK_BYTES) }] }).bytes
const two = { pageBytes: oneChunkPage, pageSize: 1 }

const ALL = Infinity // no bound on switches: every interleaving
const PHASE1 = {
  'legacy: two movers, same marks (every interleaving)': { start: 'legacy', value: st('a'), actors: [mover(40), mover(40)], switches: ALL, unknowns: SWEEP ? 1 : 0 },
  'legacy: two movers, same marks': { start: 'legacy', value: st('a'), actors: [mover(40), mover(40)] },
  'legacy: two movers, distinct marks (every interleaving)': { start: 'legacy', value: st('a'), actors: [mover(40), mover(41)], switches: ALL, unknowns: 0 },
  'legacy: two movers, distinct marks': { start: 'legacy', value: st('a'), actors: [mover(40), mover(41)] },
  'legacy: a mover and a valid old write (every interleaving)': { start: 'legacy', value: st('a'), actors: [mover(40), writer(st('b'))], switches: ALL },
  'legacy: a mover and a malformed old write (every interleaving)': { start: 'legacy', value: st('a'), actors: [mover(40), writer(BROKEN)], switches: ALL },
  'legacy: two movers (same marks) and a valid old write': { start: 'legacy', value: st('a'), actors: [mover(40), mover(40), writer(st('b'))], switches: SWEEP ? 3 : 2 },
  'leftover: a cleaner and a mover (every interleaving)': { start: 'leftover', value: st('a'), actors: [cleaner(), mover(40)], switches: ALL },
  'leftover: two cleaners (every interleaving)': { start: 'leftover', value: st('a'), actors: [cleaner(), cleaner()], switches: ALL },
  'leftover: two cleaners and a mover (every interleaving)': { start: 'leftover', value: st('a'), actors: [cleaner(), cleaner(), mover(40)], switches: ALL, unknowns: SWEEP ? 1 : 0 },
  'leftover: two cleaners and a mover': { start: 'leftover', value: st('a'), actors: [cleaner(), cleaner(), mover(40)] },
  'leftover: a cleaner, a mover and a malformed old write': { start: 'leftover', value: st('a'), actors: [cleaner(), mover(40), writer(BROKEN)] },
  'leftover: a cleaner and two movers (same marks)': { start: 'leftover', value: st('a'), actors: [cleaner(), mover(40), mover(40)] },
}

const PHASE2 = {
  'leftover of two rows: two cleaners, a page each (every interleaving)': { start: 'leftover', leftRows: 2, value: st('a'), actors: [cleaner({ pageSize: 1 }), cleaner({ pageSize: 1 })], switches: ALL },
  'leftover of two rows: two cleaners and a mover, a page each': { start: 'leftover', leftRows: 2, value: st('a'), actors: [cleaner({ pageSize: 1 }), cleaner({ pageSize: 1 }), mover(40, { pageSize: 1 })] },
  'leftover of two rows: a cleaner, a mover and a valid old write': { start: 'leftover', leftRows: 2, value: st('a'), actors: [cleaner({ pageSize: 1 }), mover(40, { pageSize: 1 }), writer(st('b'))] },
  'two chunks in two stages: two movers, same marks': { start: 'legacy', value: twoChunks('a'), actors: [mover(40, two), mover(40, two)], unknowns: SWEEP ? 1 : 0 },
  'two chunks in two stages: a mover and a valid old write': { start: 'legacy', value: twoChunks('a'), actors: [mover(40, two), writer(twoChunks('b'))], unknowns: SWEEP ? 1 : 0 },
}

/** The same configurations over the logical mover: a small state in one stage, the second of the two-stage ones cut in two. */
const LOGICAL_TWO = { pageBytes: 6500, pageSize: 40 }
const logical = (configs) => Object.fromEntries(Object.entries(configs).map(([name, c]) => {
  const stages = name.startsWith('two chunks')
  const of = (v) => (typeof v === 'string' ? v : st(v.profile.body.note, 500))
  const actors = c.actors.map((a) => ({ ...a, ...(a.value === undefined ? {} : { value: of(a.value) }), ...(a.kind === 'mover' && a.options ? { options: stages ? LOGICAL_TWO : {} } : {}) }))
  // the largest by far: without an unknown unless swept
  const unknowns = name === 'legacy: two movers (same marks) and a valid old write' && !SWEEP ? { unknowns: 0 } : {}
  return [`logical, ${name.replace('two chunks in', 'rows in')}`, { ...c, ...unknowns, format: 'logical', value: of(c.value), actors }]
}))

/** One test per configuration, each with the whole time limit: swept on a machine under load, the largest takes most of it. */
function sweep (phase, configs) {
  for (const [name, config] of Object.entries(configs)) {
    test(`move schedules, ${phase} — ${name}: every schedule within the bound holds every invariant`, T, async (t) => {
      const bound = { switches: config.switches ?? SWITCHES, unknowns: config.unknowns ?? 1, maxViolations: 3 }
      const r = await explore(config, bound)
      t.diagnostic(`${r.runs} schedules (${bound.switches === ALL ? 'every interleaving' : `switches ≤ ${bound.switches}`}, ${config.failed ? 'unknown or failed' : 'unknowns'} ≤ ${bound.unknowns}) in ${r.ms} ms`)
      assert.ok(r.complete, `${name}: the enumeration ran to its end`)
      assert.deepEqual(r.violations.map((v) => `${v.message} | ${v.log.join(' ')}`), [], name)
    })
  }
}

/** A commit that fails while another mover, a cleaner or an old writer goes on: what each result says is in force is what the
 *  stock then was (the chunk mover's results say nothing of it). */
const failed = { failed: true, unknowns: 1 }
const FAILED = {
  'legacy: two movers, same marks, a failed commit': { start: 'legacy', value: st('a'), actors: [mover(40), mover(40)], ...failed },
  'legacy: two movers, distinct marks, a failed commit': { start: 'legacy', value: st('a'), actors: [mover(40), mover(41)], ...failed },
  'leftover: a cleaner and a mover, a failed commit': { start: 'leftover', value: st('a'), actors: [cleaner(), mover(40)], ...failed },
  'legacy: a mover and a malformed old write, a failed commit': { start: 'legacy', value: st('a'), actors: [mover(40), writer(BROKEN)], ...failed },
}

sweep('phase 1 (one chunk, one page)', PHASE1)
sweep('phase 2 (two pages, two stages)', PHASE2)
sweep('the logical mover, phase 1', logical(PHASE1))
sweep('the logical mover, phase 2', logical(PHASE2))
sweep('the logical mover', logical(FAILED))
