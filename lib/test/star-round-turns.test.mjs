#!/usr/bin/env node
// The sweep that issues a star to every recipient lets the event loop turn between two recipients: a round to many
// contacts is not one block on the thread. What it issues is the same as without the turns.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, randomEntropy } from '../dist/index.js'
import { STAR, person, network, standIns, state, tupleOf } from './star-fixture.mjs'
import { T0 } from './pair-fixture.mjs'

/** Count the turns of the loop (util-turn takes them by a message channel) while `fn` runs. */
async function countingTurns (fn) {
  const Real = globalThis.MessageChannel
  const seen = { turns: 0 }
  globalThis.MessageChannel = class extends Real { constructor () { super(); seen.turns++ } }
  try { return await fn(seen) } finally { globalThis.MessageChannel = Real }
}

for (const n of [1, 2, 5]) {
  test(`a star to ${n} recipient(s): a turn of the loop after each of them, and each gets its star`, async () => {
    const A = await person('A', 0x11)
    const others = await Promise.all(Array.from({ length: n }, (_, i) => person('P' + i, 0x20 + i)))
    // the moments at which the sweep of A takes a thread for a recipient, each with the turns seen until then
    const marks = []
    let seen = null
    const base = randomEntropy()
    const entropy = { bytes: (...x) => base.bytes(...x), id: (purpose, ...x) => { if (purpose === 'thread.id' && seen) marks.push(seen.turns); return base.id(purpose, ...x) } }
    await network([A, ...others], others.map((o) => [A, o]), { build: { A: (b) => standIns(b, 1) }, holder: { A: (p) => createHolder({ store: p.store, keys: p.keys, entropy }) } })
    // the first resume finds a star owed to every recipient
    const r = await countingTurns(async (s) => { seen = s; const out = await A.holder.resume(T0); seen = null; return { out, turns: s.turns } })
    const stars = r.out.outbound.filter((o) => o.type === STAR)
    if (stars.length === 0) return assert.fail('the round issued no star: the test does not reach the sweep')
    const to = new Set(stars.map((o) => o.recipient.contactId))
    assert.equal(to.size, n, 'a star to every recipient')
    assert.equal(marks.length >= n, true, 'a thread per recipient')
    // between the threads of two recipients the loop has turned at least once
    const starMarks = marks.slice(0, n)
    for (let i = 1; i < starMarks.length; i++) assert.ok(starMarks[i] > starMarks[i - 1], `a turn between recipient ${i} and ${i + 1}`)
    assert.ok(r.turns >= n, 'a turn after the last recipient as well: what follows the sweep does not join its block')
    const sA = await state(A)
    for (const o of others) assert.equal(Object.keys(tupleOf(sA, 'r-' + o.name).starOut.inflight).length, 1, 'the star is in flight toward ' + o.name)
  })
}
