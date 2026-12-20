#!/usr/bin/env node
// The recognition register against the published library (trust-protocol#271,
// step 4b-3c c-3). The other side of these runs is not a switch in this
// library: it is @real-life/trust-protocol 0.51.0 as npm serves it (the dev
// dependency `rltp-0-51`), the last published version, which follows the
// earlier rule and writes codec 13. The scenarios are those of
// test/fixtures/gen-recognition-legacy.mjs, each person on the library the
// run names.
//
//   - published against published, this library without the register against
//     itself, and one of each: the same end on both sides, in all nine
//     scenarios (a holder that does not begin does what 0.51.0 does)
//   - a holder of 0.51.0 is opened by this library over the store it wrote
//     (codec 13, read through the migrations) and begins; the other stays on
//     0.51.0: nothing breaks, nothing splits. Then the other begins too: one
//     relationship on both sides, in both orders
//   - a holder that keeps the register before the two meet again, against
//     0.51.0: each refuses the mapping of the other rule
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import * as publishedInternal from 'rltp-0-51/internal'
import { stateViolations, CODEC } from '../dist/internal.js'
import { SCENARIOS, NAMES, world, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, MAPPING_1, begins, carry, contactIds, read, shape, tuplesOf } from './fixtures/begin-bench.mjs'

const OLD = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder, continuityTestModule: publishedTesting.continuityTestModule }
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const nameOf = (p, label) => Object.entries(p.sides).find(([, t]) => t.label === label)?.[0] ?? label

test('recognition-versions: the other side is the published library — 0.51.0, which writes codec 13 and knows no register; this library writes a later codec', () => {
  assert.deepEqual([publishedInternal.CODEC, CODEC > publishedInternal.CODEC, typeof publishedTesting.RECOGNITION_BEGIN], [13, true, 'string'])
})

/** What a scenario left on one side, in the names of its world: the relationships, the mapping duties of the
 *  earlier rule that stand, the documents of the outbox by type and state, the contacts. */
async function left (p) {
  const s = await read(p)
  return {
    relationships: await shape(p),
    owes: Object.values(s.duties).filter((d) => d.kind === 'continuity').map((d) => `${d.step} ${nameOf(p, d.tuple)}`).sort(),
    outbox: Object.values(s.outbox).map((it) => `${it.type.split('/spec/')[1]} ${it.history.map((h) => h.status).join('>')}`).sort(),
    contacts: (await contactIds(p)).length,
    flows: tuplesOf(s).map((q) => [nameOf(p, q.ownPairLabel), q.probeOut.done, q.probeIn.kept !== null, q.continuityOut.aligned, q.deactivated]).sort(),
  }
}

for (const name of NAMES) {
  test(`recognition-versions: ${name} without the register — run by the published library on both sides, by this library on both sides, and by one of each either way, the scenario ends the same on both sides: a holder that does not begin does what 0.51.0 does`, { timeout: 240_000 }, async () => {
    const ends = []
    for (const libs of [{ A: OLD, C: OLD }, {}, { A: OLD }, { C: OLD }]) {
      const { w } = await SCENARIOS[name](libs)
      ends.push({ A: await left(w.A), C: await left(w.C) })
    }
    for (const e of ends.slice(1)) assert.deepEqual(e, ends[0])
  })
}

for (const name of NAMES) {
  for (const order of ['A', 'C']) {
    test(`recognition-versions: ${name}, written by 0.51.0, ${order} upgrades first — the holder is opened by this library over the store the published one wrote and begins: nothing of its relationships and contacts moves and the rules hold. While the other side stays on 0.51.0 nothing breaks and no contact splits on either side. When it upgrades too, carried without loss, each side holds the other in one relationship and both lead the same tuple`, { timeout: 240_000 }, async () => {
      const { w } = await SCENARIOS[name]({ A: OLD, C: OLD })
      const people = order === 'A' ? [w.A, w.C] : [w.C, w.A]
      for (const p of people) assert.equal((await read(p)).codec, 13, 'a state of the published library')
      let t = (name === 'chain-key-gone' ? T1 + 101 * DAY : T1 + HOUR)
      const at0 = {}
      for (const p of people) at0[p.name] = { contacts: (await contactIds(p)).length, rels: (await shape(p)).length }
      await begins(people[0], t += 1000, `${name}: ${people[0].name}`)
      assert.deepEqual([(await read(people[0])).codec, (await read(people[1])).codec], [CODEC, 13])
      const refused = { [people[0].name]: new Set(), [people[1].name]: new Set() }
      const mixed = async (when) => {
        for (let round = 0; round < 12; round++) {
          const out = []
          for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
          if (!out.length) return
          while (out.length) {
            const o = out.shift()
            let to = null
            for (const p of people) if (Object.hasOwn((await read(p)).addresses.keys, o.envelope.rkid)) { to = p; break }
            if (!to) continue
            const got = await to.holder.receive(o.envelope, when)
            if (got.disposition === 'failed' && got.reason === 'unknown-type') refused[to.name].add(o.type)
            if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
          }
        }
        throw new Error('no quiescence')
      }
      for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += HOUR); await mixed(t) }
      for (const p of people) assert.ok((await contactIds(p)).length <= at0[p.name].contacts && (await shape(p)).length <= at0[p.name].rels, `${name}: ${p.name} split nothing while one side had upgraded`)
      assert.deepEqual(stateViolations(await read(people[0])), [])
      // what crossed between the two rules was refused as a type, and only that
      assert.ok([...refused[people[0].name]].every((x) => x === MAPPING_1) && [...refused[people[1].name]].every((x) => x === MAPPING_2), JSON.stringify([[...refused[people[0].name]], [...refused[people[1].name]]]))
      await begins(people[1], t += 1000, `${name}: ${people[1].name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 4; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
      const other = { A: 'C', C: 'A' }
      const toOther = async (p) => (await shape(p)).filter((r) => r.tuples.every((x) => Object.hasOwn(w[other[p.name]].sides, x)))
      const [a, c] = [await toOther(w.A), await toOther(w.C)]
      assert.deepEqual([a.length, c.length], [1, 1], `${name}: one relationship on each side: ${JSON.stringify([a, c])}`)
      assert.deepEqual(a, c, `${name}: the same tuples, the same head`)
      for (const p of people) {
        assert.ok((await contactIds(p)).length <= at0[p.name].contacts, `${name}: ${p.name} holds no more contacts than before`)
        assert.deepEqual(stateViolations(await read(p)), [])
      }
    })
  }
}

test('recognition-versions: a holder that keeps the register meets a holder of 0.51.0 again — A begins on its one relationship before the two meet again; they meet, and each refuses the mapping of the other rule: A the 0.1 of the published library, the published library the 0.2 of A. Both hold the two tuples apart, and nothing else is refused. When C upgrades and begins, the two tuples become one relationship on both sides', { timeout: 240_000 }, async () => {
  const w = await world('versions-meet', { libs: { C: OLD } })
  const { A, C } = w
  let t = T1
  await begins(A, t - 1000, 'A')
  await w.meet('x', t)
  const refused = { A: new Set(), C: new Set() }
  for (let k = 0; k < 4; k++) {
    for (let round = 0; round < 12; round++) {
      const out = []
      for (const p of w.both) out.push(...(await p.holder.resume(t)).outbound)
      if (!out.length) break
      while (out.length) {
        const o = out.shift()
        const to = w.owner(o.envelope.rkid)
        const got = await to.holder.receive(o.envelope, t)
        if (got.disposition === 'failed') refused[to.name].add(`${o.type.split('/spec/')[1]} ${got.reason}`)
        else out.push(...got.outbound)
      }
    }
    t += HOUR
  }
  assert.deepEqual([[...refused.A], [...refused.C]], [['continuity-mapping/0.1 unknown-type'], ['continuity-mapping/0.2 unknown-type']])
  assert.deepEqual([(await shape(A)).map((r) => r.tuples), (await shape(C)).map((r) => r.tuples)], [[['P'], ['x']], [['P'], ['x']]], 'apart on both sides')
  assert.deepEqual(stateViolations(await read(A)), [])
  await begins(C, t += 1000, 'C')
  for (let k = 0; k < 6; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
  for (let k = 0; k < 3; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) }
  const [a, c] = [await shape(A), await shape(C)]
  assert.deepEqual([a.map((r) => r.tuples), c.map((r) => r.tuples), a[0].head], [[['P', 'x']], [['P', 'x']], c[0].head])
})
