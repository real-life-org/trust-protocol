// rows-move-logical, memory: what the mover has given up by the time it goes on (src/rows-move-logical.ts, "Memory and
// time"). Seen with `WeakRef` after a forced collection: whether an object the store or the cut handed out can still be
// reached. Exact numbers, no sizes and no times, so nothing here depends on how busy the machine is. Only objects can be
// seen so; the texts cannot (test/measure-move-logical.mjs measures those).
//
// A file of its own: the test runner gives it a process of its own, and the flag that makes collection callable stays in it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import v8 from 'node:v8'
import vm from 'node:vm'
import { CODEC } from '../dist/codec.js'
import { cut } from '../dist/rows-cut.js'
import { moveLogical } from '../dist/rows-move-logical.js'
import { InMemoryRecordStore, emptyState, scriptedEntropy } from '../dist/testing.js'
import { rowKey } from './rows-logical-fixture.mjs'

const T = { timeout: 60_000 }

/** the forced collection, or null where the engine offers none */
function collector () {
  try {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc')
    return typeof gc === 'function' ? gc : null
  } catch { return null }
}
const gc = collector()
/** a target read by `deref` or just made stays until the turn ends: so a turn of the event loop before each collection */
async function collected () { for (let i = 0; i < 3; i++) { await new Promise((resolve) => setImmediate(resolve)); gc() } }
/** why these tests cannot say anything here, or false: judged on an object that has nothing to do with the mover */
async function cannot () {
  if (gc === null) return 'this engine offers no forced garbage collection (--expose-gc)'
  const ref = (() => new WeakRef({ nobody: 'holds this' }))()
  await collected()
  return ref.deref() === undefined ? false : 'a forced garbage collection leaves an unreachable object standing here'
}
const skip = await cannot()

/** the objects of one kind handed to the mover; with `keep` the test holds the first of them itself */
function watched (keep) {
  const refs = [], held = []
  return {
    add: (xs) => { for (const x of xs) { if (keep && refs.length === 0) held.push(x); refs.push(new WeakRef(x)) } },
    /** [still reachable, seen] */
    count: () => [refs.filter((r) => r.deref() !== undefined).length, refs.length],
    held,
  }
}

const state = (note) => ({ ...emptyState(CODEC), commitSeq: '7', profile: { body: { note: note.repeat(4000) }, revision: '1' } })

/** One move in several stages. `seen`: what could still be reached, at each commit. `disturb`: the old value is written
 *  before the activation, so that the call clears its rows and begins again. */
async function run ({ keep = false, disturb = false } = {}) {
  const root = new InMemoryRecordStore(), conn = root.connect(), old = root.connect().oldPort()
  // an object, not a text: the store hands out a copy of it, and that can be watched
  assert.equal((await old.commit(null, state('x'))).ok, true)
  const values = { legacy: watched(keep), moving: watched(keep) }, rows = watched(keep), back = watched(keep), seen = {}
  let activated = false
  const at = async (point) => {
    if (point in seen) return
    seen[point] = null
    await collected()
    seen[point] = { value: values.legacy.count(), moving: values.moving.count(), cut: rows.count(), back: back.count() }
  }
  const records = {
    readHead: async () => { const h = await conn.readHead(); if (h.kind in values && values[h.kind].count()[1] === 0) values[h.kind].add([h.state]); return h },
    get: (...a) => conn.get(...a),
    scan: async (...a) => { const got = await conn.scan(...a); if (!activated && !('activate' in seen)) back.add(got.rows); return got },
    commit: async (version, change) => {
      await at(change.kind)
      if (change.kind === 'activate') {
        if (disturb && !activated) await old.commit((await old.read()).version, state('y'))
        activated = true
      }
      return conn.commit(version, change)
    },
  }
  let cuts = 0
  const res = await moveLogical(records, { rowKey, entropy: scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(1) }), pageBytes: 9000, pageSize: 20 }, { cut: (s) => { const out = cut(s); if (cuts++ === 0) rows.add(out); return out } })
  assert.equal(res.kind, 'moved', JSON.stringify(res))
  assert.ok(res.stages > 1 && rows.count()[1] > 20, 'several stages and several pages')
  return { seen, held: [values.legacy, values.moving, rows, back].map((w) => w.held.length) }
}
const alive = (counts) => { assert.ok(counts[1] > 0, 'nothing was watched'); return counts[0] }

test('memory: at the first stage neither the old value nor a row of the cut can be reached any more, at the activation no row read back; what the test holds itself is seen', { ...T, skip }, async () => {
  const { seen } = await run()
  assert.deepEqual([alive(seen.stage.value), alive(seen.stage.cut), alive(seen.activate.back)], [0, 0, 0], 'the old value, the cut, the rows read back')
  // the counter-check: the same run, one object of each kind held by the test, and exactly that one is seen
  const kept = await run({ keep: true })
  assert.deepEqual([alive(kept.seen.stage.value), alive(kept.seen.stage.cut), alive(kept.seen.activate.back)], [1, 1, 1], 'an object that is held is counted')
  assert.deepEqual(kept.held, [1, 0, 1, 1])
})

test('memory: while a call takes its own rows out again, the old value read with the head cannot be reached; what the test holds itself is seen', { ...T, skip }, async () => {
  assert.equal(alive((await run({ disturb: true })).seen.discard.moving), 0)
  assert.equal(alive((await run({ disturb: true, keep: true })).seen.discard.moving), 1, 'an object that is held is counted')
})
