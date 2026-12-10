#!/usr/bin/env node
// recognition-legacy: the states two holders of codec 8 are left with after
// they met again under the chaining of Trust 0.31
// (test/fixtures/recognition-legacy/*.json, written by
// test/fixtures/gen-recognition-legacy.mjs). What each state holds is
// written out here by hand, tuple by tuple, and read from the state; then
// two holders are started over each pair of states and run until nothing
// moves. This pins where the library stands before recognition by union
// (trust-protocol#271): which of these states come to rest with one
// relationship on both sides, and which do not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createHolder, seedKeys } from '../dist/index.js'
import { InMemoryStore, continuityTestModule } from '../dist/testing.js'
import { CODEC, decodeState, encodeState } from '../dist/internal.js'
import { generate, NAMES, FILLS, seedOf } from './fixtures/gen-recognition-legacy.mjs'

const DIR = new URL('./fixtures/recognition-legacy/', import.meta.url)
const text = (name) => readFileSync(new URL(`${name}.json`, DIR), 'utf8')
const fixture = (name) => JSON.parse(text(name))
const HOUR = 3_600_000
const WHO = ['A', 'C']

/** What one state holds, by the fixture's tuple names: the relationships (each with its tuples in the stored
 *  order, the deactivated ones marked `-`, and its head), per tuple its prior candidates (`~` where one stands
 *  in for a candidate it replaced), the tuples whose flow has a mapping duty, and the tuples whose address key
 *  is a tombstone. */
function holds (f, who, state) {
  const name = (label) => { const t = Object.keys(f.tuples).find((x) => f.tuples[x][who] === label); assert.ok(t, `a label the fixture does not name: ${label}`); return t }
  const rels = Object.values(state.relationships).filter((r) => r.tuples.length > 0)
  const tuples = rels.flatMap((r) => r.tuples)
  return {
    relationships: rels.map((r) => `${r.tuples.map((t) => name(t.ownPairLabel) + (t.deactivated ? '-' : '')).join(' ')} / ${name(r.activeHead)}`).sort(),
    candidates: Object.fromEntries(tuples.map((t) => [name(t.ownPairLabel), t.priorCandidates.map((p) => name(p.ownPairLabel) + (p.replaces ? '~' : ''))]).sort(([a], [b]) => (a < b ? -1 : 1))),
    owes: Object.values(state.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping').map((d) => name(d.tuple)).sort(),
    keyGone: tuples.filter((t) => state.addresses.tombstones.includes(t.rkid)).map((t) => name(t.ownPairLabel)).sort(),
  }
}

// The record side of x is C in every fixture, and A the record side of y (the generator's fixed drawing).
const CHAINED = { relationships: ['P- x / x'], candidates: { P: [], x: ['P'] }, owes: [], keyGone: [] }
const APART = { relationships: ['P / P', 'x / x'], candidates: { P: [], x: ['P'] }, owes: ['x'], keyGone: [] }
const HELD = {
  'chain-closed': { A: CHAINED, C: CHAINED },
  'chain-key-gone': { A: { ...CHAINED, keyGone: ['P'] }, C: { ...CHAINED, keyGone: ['P'] } },
  // A, the non-record side, chained on C's choice and still owes its alignment; C chose and waits
  'one-side-booked': { A: { ...CHAINED, owes: ['x'] }, C: APART },
  // C chose, A reported; nothing arrived
  'flow-open': { A: APART, C: APART },
  // each side chained the tuple it does not record, and put it in P's place in the other one's candidates.
  // A opened x, then y: its y named P and x, and names only x now. C's y still names both
  'one-sided': {
    A: { relationships: ['P- x / x', 'y / y'], candidates: { P: [], x: ['P'], y: ['x~'] }, owes: ['x', 'y'], keyGone: [] },
    C: { relationships: ['P- y / y', 'x / x'], candidates: { P: [], x: ['y~'], y: ['P', 'x'] }, owes: ['x', 'y'], keyGone: [] },
  },
}
// Where two holders started over the states come to rest (hourly for a day, nothing lost on the way).
const RESTS = {
  'chain-closed': { A: ['P- x / x'], C: ['P- x / x'] },
  'chain-key-gone': { A: ['P- x / x'], C: ['P- x / x'] },
  'one-side-booked': { A: ['P- x / x'], C: ['P- x / x'] },
  'flow-open': { A: ['P- x / x'], C: ['P- x / x'] },
  // the gap of trust-protocol#271: the two sides keep different relationships
  'one-sided': { A: ['P- x / x', 'y / y'], C: ['P- y / y', 'x / x'] },
}

test('recognition-legacy: the fixtures are the five the generator names, each a state of codec 8 that decodes and encodes back byte for byte', () => {
  assert.deepEqual(readdirSync(DIR).sort(), NAMES.map((n) => `${n}.json`).sort())
  assert.deepEqual(Object.keys(HELD).sort(), [...NAMES].sort())
  for (const n of NAMES) {
    const f = fixture(n)
    assert.deepEqual([f.name, f.codec, Object.keys(f.holders)], [n, 8, WHO])
    for (const who of WHO) assert.equal(encodeState(decodeState(structuredClone(f.holders[who]))), JSON.stringify(f.holders[who]), `${n} ${who}`)
  }
})

test('recognition-legacy: while codec 8 is the library\'s, the generator reproduces every fixture byte for byte (gen-recognition-legacy.mjs --check)', { skip: CODEC !== 8 }, async () => {
  const out = await generate()
  for (const n of NAMES) assert.equal(out[`${n}.json`] === text(n), true, `${n}: run node test/fixtures/gen-recognition-legacy.mjs, or, once codec 8 is released history, leave the fixture`)
})

for (const n of NAMES) {
  test(`recognition-legacy: ${n} holds what is written here: the relationships and their heads, the prior candidates, the flows that owe a mapping, the keys that are gone`, () => {
    const f = fixture(n)
    for (const who of WHO) assert.deepEqual(holds(f, who, f.holders[who]), HELD[n][who], `${n} ${who}`)
  })

  test(`recognition-legacy: ${n}, two holders started over the states and run for a day: ${JSON.stringify(RESTS[n].A) === JSON.stringify(RESTS[n].C) ? 'one relationship on both sides' : 'the two sides keep different relationships (trust-protocol#271)'}`, async () => {
    const f = fixture(n)
    const people = []
    for (const who of WHO) {
      const store = new InMemoryStore()
      await store.commit(null, structuredClone(f.holders[who]))
      const holder = await createHolder({ store, keys: seedKeys(seedOf(FILLS[who])) }, { modules: [continuityTestModule] })
      const rkids = Object.values(f.holders[who].relationships).flatMap((r) => r.tuples.map((t) => t.rkid))
      people.push({ who, store, holder, rkids })
    }
    const route = async (outbound, when) => {
      for (const o of outbound) {
        const to = people.find((p) => p.rkids.includes(o.envelope.rkid))
        assert.ok(to, 'a document for a key neither holds')
        const r = await to.holder.receive(o.envelope, when)
        if (r.disposition !== 'failed' && r.disposition !== 'discarded') await route(r.outbound, when)
      }
    }
    const start = Date.UTC(2026, 3, 20, 12, 0, 0)
    for (let h = 0; h <= 24; h++) {
      for (let round = 0; round < 12; round++) {
        const out = []
        for (const p of people) out.push(...(await p.holder.resume(start + h * HOUR)).outbound)
        if (!out.length) break
        await route(out, start + h * HOUR)
      }
    }
    for (const p of people) assert.deepEqual(holds(f, p.who, (await p.store.read()).state).relationships, RESTS[n][p.who], `${n} ${p.who}`)
  })
}
