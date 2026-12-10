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

/**
 * What one state holds, by the fixture's tuple names:
 *   relationships  each with its tuples in the stored order (`-`: deactivated) and its head
 *   candidates     per tuple its prior candidates; `x~P`: x stands in the place of the candidate P it replaced
 *                  (the stored `replaces` names P's counterpart anchor, and nothing else)
 *   flows          per tuple that has candidates: its probe (owed, in flight, acknowledged), what it chose or
 *                  reported, the prior the record side named, what it still owes, and whether it was answered
 *   owes           the tuples with a standing mapping duty
 *   keyGone        the tuples whose address key is a tombstone
 *   entries        how many contact entries there are
 *   asks           the tuples whose encounter request is open
 */
function holds (f, who, state) {
  const name = (label) => { const t = Object.keys(f.tuples).find((x) => f.tuples[x][who] === label); assert.ok(t, `a label the fixture does not name: ${label}`); return t }
  const rels = Object.values(state.relationships).filter((r) => r.tuples.length > 0)
  const tuples = rels.flatMap((r) => r.tuples)
  const ofAnchor = (anchor) => { const t = tuples.find((x) => x.counterpartAnchor === anchor); assert.ok(t, 'an anchor of no tuple held'); return name(t.ownPairLabel) }
  const byName = (rows) => Object.fromEntries(rows.sort(([x], [y]) => (x < y ? -1 : 1)))
  const flow = (t) => {
    const o = t.continuityOut, parts = []
    parts.push(`probe ${t.probeOut.done ? 'acknowledged' : Object.keys(t.probeOut.inflight).length ? 'in flight' : 'owed'}`)
    if (o.chosen !== null) parts.push(`chose ${name(o.chosen)}`)
    if (o.reported !== null) parts.push(`reported ${name(o.reported)}`)
    if (t.continuityIn.recordPrior !== null) parts.push(`record named ${ofAnchor(t.continuityIn.recordPrior)}`)
    if (o.due !== null) parts.push(`owes ${o.due.kind} ${name(o.due.prior)}`)
    if (o.aligned) parts.push('answered')
    return parts.join(', ')
  }
  return {
    relationships: rels.map((r) => `${r.tuples.map((t) => name(t.ownPairLabel) + (t.deactivated ? '-' : '')).join(' ')} / ${name(r.activeHead)}`).sort(),
    candidates: byName(tuples.map((t) => [name(t.ownPairLabel), t.priorCandidates.map((p) => name(p.ownPairLabel) + (p.replaces !== undefined ? '~' + p.replaces.map(ofAnchor).join('+') : ''))])),
    flows: byName(tuples.filter((t) => t.priorCandidates.length > 0).map((t) => [name(t.ownPairLabel), flow(t)])),
    owes: Object.values(state.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping').map((d) => name(d.tuple)).sort(),
    keyGone: tuples.filter((t) => state.addresses.tombstones.includes(t.rkid)).map((t) => name(t.ownPairLabel)).sort(),
    entries: Object.keys(state.contacts).length,
    asks: Object.values(state.prompts).filter((q) => q.kind === 'encounter-confirm').map((q) => name(state.encounter.records[q.id.slice('encounter:'.length)].label)).sort(),
  }
}

// The record side of x is C in every fixture, and A the record side of y (the generator's drawing; each fixture
// says it in `record`). The non-record side reports, the record side chooses.
const NONE = { owes: [], keyGone: [], asks: [] }
const X_ONLY = { P: [], x: ['P'] }
const A_CHAINED = { relationships: ['P- x / x'], candidates: X_ONLY, flows: { x: 'probe acknowledged, reported P, record named P, answered' }, ...NONE, entries: 1 }
const C_CHAINED = { relationships: ['P- x / x'], candidates: X_ONLY, flows: { x: 'probe acknowledged, chose P, answered' }, ...NONE, entries: 1 }
const APART = ['P / P', 'x / x']
const HELD = {
  'chain-closed': { A: A_CHAINED, C: C_CHAINED },
  'chain-key-gone': { A: { ...A_CHAINED, keyGone: ['P'] }, C: { ...C_CHAINED, keyGone: ['P'] } },
  // A chained on C's choice and still owes its alignment; C chose, holds the two apart and waits
  'one-side-booked': {
    A: { ...A_CHAINED, flows: { x: 'probe acknowledged, reported P, record named P' }, owes: ['x'] },
    C: { relationships: APART, candidates: X_ONLY, flows: { x: 'probe acknowledged, chose P' }, ...NONE, owes: ['x'], entries: 1 },
  },
  // C chose, A reported; neither mapping arrived
  'flow-open': {
    A: { relationships: APART, candidates: X_ONLY, flows: { x: 'probe acknowledged, reported P' }, ...NONE, owes: ['x'], entries: 2 },
    C: { relationships: APART, candidates: X_ONLY, flows: { x: 'probe acknowledged, chose P' }, ...NONE, owes: ['x'], entries: 2 },
  },
  // Each side chained the tuple it does not record and put it in P's place in the other one's candidates. Both
  // opened x, then y. A's y named P and x: x now stands for both, and only `replaces` still says P. C's x named
  // P alone and names y in its place; C's y still names P and x. Each record side re-chose on its own head
  'one-sided': {
    A: { relationships: ['P- x / x', 'y / y'], candidates: { P: [], x: ['P'], y: ['x~P'] }, flows: { x: 'probe acknowledged, reported P, record named P', y: 'probe acknowledged, chose x' }, ...NONE, owes: ['x', 'y'], entries: 1 },
    C: { relationships: ['P- y / y', 'x / x'], candidates: { P: [], x: ['y~P'], y: ['P', 'x'] }, flows: { x: 'probe acknowledged, chose y', y: 'probe acknowledged, reported P, record named P' }, ...NONE, owes: ['x', 'y'], entries: 1 },
  },
  'probe-open': {
    A: { relationships: APART, candidates: X_ONLY, flows: { x: 'probe in flight' }, ...NONE, entries: 2 },
    C: { relationships: APART, candidates: X_ONLY, flows: { x: 'probe in flight' }, ...NONE, entries: 2 },
  },
  // two attachments in one chain; A's fresh tuples were opened naming D's tuple too, and only C's was recognised
  'chain-of-three': {
    A: { relationships: ['D / D', 'P- x- y / y'], candidates: { D: [], P: [], x: ['D', 'P'], y: ['D', 'x'] }, flows: { x: 'probe acknowledged, reported P, record named P, answered', y: 'probe acknowledged, chose x, answered' }, ...NONE, entries: 2 },
    C: { relationships: ['P- x- y / y'], candidates: { P: [], x: ['P'], y: ['x'] }, flows: { x: 'probe acknowledged, chose P, answered', y: 'probe acknowledged, reported x, record named x, answered' }, ...NONE, entries: 1 },
  },
  // on A the one chain stands behind two contact entries (2145)
  'two-entries': { A: { ...A_CHAINED, entries: 2 }, C: C_CHAINED },
  'scan-open-request': { A: A_CHAINED, C: { ...C_CHAINED, asks: ['x'] } },
}
// Where two holders started over the states stand after a day, run hourly with nothing lost on the way: the
// relationships, the mapping duties that still stand, the contact entries, the open requests; and what was
// refused on the way.
const ONE = { relationships: ['P- x / x'], owes: [], entries: 1, asks: [] }
const RESTS = {
  'chain-closed': { A: ONE, C: ONE, refused: [] },
  'chain-key-gone': { A: ONE, C: ONE, refused: [] },
  'one-side-booked': { A: ONE, C: ONE, refused: [] },
  'flow-open': { A: ONE, C: ONE, refused: [] },
  // the gap of trust-protocol#271: different relationships on the two sides, and four mapping duties that
  // never end; every resend is refused
  'one-sided': {
    A: { relationships: ['P- x / x', 'y / y'], owes: ['x', 'y'], entries: 1, asks: [] },
    C: { relationships: ['P- y / y', 'x / x'], owes: ['x', 'y'], entries: 1, asks: [] },
    refused: ['A continuity-mapping/0.1 RLTP-TRU-6960', 'C continuity-mapping/0.1 RLTP-TRU-6290', 'C continuity-mapping/0.1 RLTP-TRU-6960'],
  },
  'probe-open': { A: ONE, C: ONE, refused: [] },
  'chain-of-three': { A: { ...ONE, relationships: ['D / D', 'P- x- y / y'], entries: 2 }, C: { ...ONE, relationships: ['P- x- y / y'] }, refused: [] },
  // the two entries stay two: the re-issue that would link them was lost, and nothing in a day sends it again
  'two-entries': { A: { ...ONE, entries: 2 }, C: ONE, refused: [] },
  // the request stays open: only the person answers it
  'scan-open-request': { A: ONE, C: { ...ONE, asks: ['x'] }, refused: [] },
}
const same = (n) => JSON.stringify(RESTS[n].A.relationships.filter((r) => !r.startsWith('D '))) === JSON.stringify(RESTS[n].C.relationships)

test('recognition-legacy: the fixtures are the ones the generator names, each a state of codec 8 that decodes and encodes back byte for byte', () => {
  assert.deepEqual(readdirSync(DIR).sort(), NAMES.map((n) => `${n}.json`).sort())
  assert.deepEqual(Object.keys(HELD).sort(), [...NAMES].sort())
  for (const n of NAMES) {
    const f = fixture(n)
    assert.deepEqual([f.name, f.codec, Object.keys(f.holders)], [n, 8, WHO])
    assert.deepEqual(Object.keys(RESTS).sort(), [...NAMES].sort())
    for (const who of WHO) assert.equal(encodeState(decodeState(structuredClone(f.holders[who]))), JSON.stringify(f.holders[who]), `${n} ${who}`)
  }
})

test('recognition-legacy: while codec 8 is the library\'s, the generator reproduces every fixture byte for byte (gen-recognition-legacy.mjs --check)', { skip: CODEC !== 8 }, async () => {
  const out = await generate()
  for (const n of NAMES) assert.equal(out[`${n}.json`] === text(n), true, `${n}: run node test/fixtures/gen-recognition-legacy.mjs, or, once codec 8 is released history, leave the fixture`)
})

for (const n of NAMES) {
  test(`recognition-legacy: ${n} holds what is written here: relationships and heads, prior candidates and what each replaced, every flow, the standing mapping duties, the keys that are gone, the entries, the open requests`, () => {
    const f = fixture(n)
    for (const who of WHO) assert.deepEqual(holds(f, who, f.holders[who]), HELD[n][who], `${n} ${who}`)
  })

  test(`recognition-legacy: ${n}, two holders started over the states and run for a day: ${same(n) ? 'one relationship on both sides and no mapping owed' : 'the two sides keep different relationships and mapping duties that never end (trust-protocol#271)'}`, async () => {
    const f = fixture(n)
    const people = []
    for (const who of WHO) {
      const store = new InMemoryStore()
      await store.commit(null, structuredClone(f.holders[who]))
      const holder = await createHolder({ store, keys: seedKeys(seedOf(FILLS[who])) }, { modules: [continuityTestModule] })
      const rkids = Object.values(f.holders[who].relationships).flatMap((r) => r.tuples.map((t) => t.rkid))
      people.push({ who, store, holder, rkids })
    }
    // recorded on the way, judged after the run
    const refused = new Set(), strangers = new Set(), restless = []
    const short = (type) => type.slice(type.lastIndexOf('/spec/') + 6)
    const route = async (outbound, when) => {
      for (const o of outbound) {
        const to = people.find((p) => p.rkids.includes(o.envelope.rkid))
        // a document for a third person (D in chain-of-three) goes nowhere
        if (!to) { strangers.add(short(o.type)); continue }
        const r = await to.holder.receive(o.envelope, when)
        if (r.disposition === 'failed' || r.disposition === 'discarded') refused.add(`${to.who} ${short(o.type)} ${r.ref ?? r.reason}`)
        else await route(r.outbound, when)
      }
    }
    const start = Date.UTC(2026, 3, 20, 12, 0, 0)
    for (let h = 0; h <= 24; h++) {
      let quiet = false
      for (let round = 0; round < 12 && !quiet; round++) {
        const out = []
        for (const p of people) out.push(...(await p.holder.resume(start + h * HOUR)).outbound)
        if (out.length) await route(out, start + h * HOUR); else quiet = true
      }
      if (!quiet) restless.push(h)
    }
    assert.deepEqual(restless, [], 'every hour ends with nothing more to send')
    assert.deepEqual([...refused].sort(), RESTS[n].refused)
    assert.deepEqual([...strangers].sort(), n === 'chain-of-three' ? ['group-star/0.1', 'star/0.2'] : [])
    for (const p of people) {
      const { relationships, owes, entries, asks } = holds(f, p.who, (await p.store.read()).state)
      assert.deepEqual({ relationships, owes, entries, asks }, RESTS[n][p.who], `${n} ${p.who}`)
    }
  })
}
