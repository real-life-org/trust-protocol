#!/usr/bin/env node
// recognition-legacy: the states two holders of codec 8 are left with after
// they met again under the chaining of Trust 0.31
// (test/fixtures/recognition-legacy/*.json, written by
// test/fixtures/gen-recognition-legacy.mjs). What each state holds is
// written out here by hand, tuple by tuple, and read from the state, and what
// codec 9 reads from them and keeps beside them: per tuple the candidates as
// opened and the counterpart's completed probe. Then two holders of this
// library are opened over each pair of states (their start is pending, their
// first resume makes it) and run until nothing moves: each scenario ends as
// test/fixtures/recognition-ends.mjs writes it. The same day run by the
// published 0.51.0 pins where the earlier rule came to rest
// (trust-protocol#271): which of these states come to rest with one
// relationship on both sides, and which do not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createHolder, seedKeys, labeledContext, ecdh, xRawOfMk } from '../dist/index.js'
import { probeKeyOf, blindPrior } from '../dist/continuity.js'
import { InMemoryStore, continuityTestModule } from '../dist/testing.js'
import { CODEC, VALIDATORS, decodeState, encodeState } from '../dist/internal.js'
import { candidatesOf } from '../dist/trust/state.js'
import { generate, world, T0, T1, NAMES, FILLS, seedOf } from './fixtures/gen-recognition-legacy.mjs'
import { assertEnd } from './fixtures/recognition-ends.mjs'
import { inlined } from './views-form.mjs'
// the published library, for the same day run by it (the dev dependency `rltp-0-51`: 0.51.0 as npm serves it)
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'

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
// Every expectation here holds for a time. HELD above: the moment the states were saved (January 2026, the
// generator's times). RESTS: two holders of the published 0.51.0 opened over the states on 20 April 2026,
// months later, and run for a day, every hour a tick and then resumes until nothing goes out, with nothing lost
// on the way: the relationships, the mapping duties that still stand, the contact entries, the open requests,
// and what was refused on the way. What has a time limit has run out by then. Two holders of this library run
// the same day to the end recognition-ends.mjs writes (ENDS).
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
  // the request ran out on 2 January 2026: the first tick removes it (the tests below open the state before that)
  'scan-open-request': { A: ONE, C: ONE, refused: [] },
}

// ── what codec 9 keeps per tuple: the candidates as opened, the counterpart's completed probe ──

/** What a state of codec 9 keeps, by the fixture's tuple names: per tuple its candidates, and the tuples that
 *  keep a probe. */
function keeps (f, who, state) {
  const name = (label) => { const t = Object.keys(f.tuples).find((x) => f.tuples[x][who] === label); assert.ok(t, `a label the fixture does not name: ${label}`); return t }
  const tuples = Object.values(state.relationships).flatMap((r) => r.tuples)
  return {
    candidates: Object.fromEntries(tuples.map((t) => [name(t.ownPairLabel), candidatesOf(state, t).map(name).sort()]).sort(([x], [y]) => (x < y ? -1 : 1))),
    kept: tuples.filter((t) => t.probeIn.kept !== null).map((t) => name(t.ownPairLabel)).sort(),
  }
}
/** A state of codec 9 as codec 8 would have written it: without what codec 9 adds, canonical. */
const without9 = (state) => {
  // codec 17 keeps the views of the star apart: back at their sender sides here
  const s = inlined(structuredClone(state))
  assert.deepEqual(Object.keys(state.trustViews).sort(), ['groupStar', 'star'])
  s.codec = 8
  // codec 13 adds the own devices' stock, empty on a migrated state
  assert.deepEqual(s.own, { records: {}, envelopes: {}, acks: {}, legacy: [] })
  delete s.own
  for (const r of Object.values(s.relationships)) for (const t of r.tuples) { delete t.candidates; delete t.probeIn.kept }
  // codec 15 adds the holder's openings
  assert.equal(Object.keys(s.openings.led).length, Object.values(s.relationships).flatMap((r) => r.tuples).length)
  delete s.openings
  // codec 16 adds the phase of recognition, pending on a migrated state without the register
  assert.deepEqual(s.recognition, { phase: 'pending' })
  delete s.recognition
  // codec 16 keeps an ack's one answer due as due: [{ n: answers }], where codec 8 wrote answerDue
  for (const e of Object.values(s.effects)) {
    if (e.ack === null || e.ack.due === undefined) continue
    assert.deepEqual(e.ack.due, [{ n: e.ack.answers }])
    delete e.ack.due
    e.ack.answerDue = true
  }
  return JSON.stringify(s, (_k, v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v))
}

// READ: the candidates the migration reads from a state of codec 8 (codec.ts, MIGRATIONS[8]): what the
// prior-candidate set names, and every held tuple an entry of it says it replaced. OPENED: the candidates the
// same runs leave when this library writes them at the opening. The two differ in one place: C's x of one-sided
// was opened naming P alone; C then chained y onto P and put y in P's place, and the migration cannot tell that y
// came later. Everywhere else what was substituted is read back: A's y of one-sided names P again beside x.
const READ_X = { A: X_ONLY, C: X_ONLY }
const READ = {
  'one-sided': { A: { P: [], x: ['P'], y: ['P', 'x'] }, C: { P: [], x: ['P', 'y'], y: ['P', 'x'] } },
  'chain-of-three': { A: { D: [], P: [], x: ['D', 'P'], y: ['D', 'x'] }, C: { P: [], x: ['P'], y: ['x'] } },
}
const OPENED_AS = { ...READ, 'one-sided': { A: READ['one-sided'].A, C: { P: [], x: ['P'], y: ['P', 'x'] } } }

test('recognition-legacy, read by codec 9 (and on to 10, 11 and 12, the version alone, and to 13, an empty stock of the own devices, to 14, the version alone, to 15, the openings of the holder, to 16, the phase of recognition pending, and to 17, the views of the star apart): every tuple gets its candidates from what is left of them and keeps no probe; nothing else of the state changes', () => {
  assert.equal(CODEC, 17)
  for (const n of NAMES) {
    const f = fixture(n)
    for (const who of WHO) {
      const s = decodeState(structuredClone(f.holders[who]))
      assert.equal(s.codec, 17)
      assert.deepEqual(keeps(f, who, s), { candidates: (READ[n] ?? READ_X)[who], kept: [] }, `${n} ${who}`)
      assert.equal(without9(s) === JSON.stringify(f.holders[who]), true, `${n} ${who}: the rest of the state is as it was`)
    }
  }
})

test('recognition-legacy, read by codec 9: a candidate that was replaced and is no longer held is not read back; the head that took its place is named', () => {
  // A of one-sided holds P→x and y, and y names x in the place of P. The same state without the tuple P:
  const f = fixture('one-sided')
  const s = structuredClone(f.holders.A)
  for (const r of Object.values(s.relationships)) r.tuples = r.tuples.filter((t) => t.ownPairLabel !== f.tuples.P.A)
  VALIDATORS[8](structuredClone(s))
  // x still names P by its label; y knows P only as an anchor x replaced, and no held tuple has that anchor
  assert.deepEqual(keeps(f, 'A', decodeState(s)).candidates, { x: ['P'], y: ['x'] })
})

const anchorsOf = async (who, label) => seedKeys(seedOf(FILLS[who])).anchorOf(label)
/** k_p of the probe that `from` sent to `to` on the tuple `t` (6720). */
async function probeKey (f, t, from, to) {
  const mine = await anchorsOf(from, f.tuples[t][from]), theirs = await anchorsOf(to, f.tuples[t][to])
  const shared = await ecdh((await labeledContext(seedOf(FILLS[from]), f.tuples[t][from])).x.priv, xRawOfMk(theirs.keyAgreement))
  return { k: await probeKeyOf(shared, mine.anchor, theirs.anchor), own: mine.anchor }
}

test('recognition-legacy, the same runs under the published 0.51.0, read by this library: the states are those of codec 8 plus the candidates as opened and the probes kept; a kept probe is the highest completed one and blinds exactly the candidates its sender opened the tuple with', async () => {
  const out = await generate()
  for (const n of NAMES) {
    const f = fixture(n)
    const g = JSON.parse(out[`${n}.json`])
    assert.deepEqual(g.tuples, f.tuples, `${n}: the same tuples`)
    for (const who of WHO) {
      const other = who === 'A' ? 'C' : 'A'
      const s = g.holders[who]
      assert.equal(s.codec, 17)
      assert.equal(without9(s) === JSON.stringify(f.holders[who]), true, `${n} ${who}: but for what codec 9 adds, the state codec 8 wrote`)
      const k9 = keeps(f, who, s)
      assert.deepEqual(k9.candidates, (OPENED_AS[n] ?? READ_X)[who], `${n} ${who}: candidates as opened`)
      for (const r of Object.values(s.relationships)) {
        for (const t of r.tuples) {
          const name = Object.keys(f.tuples).find((x) => f.tuples[x][who] === t.ownPairLabel)
          const kept = t.probeIn.kept
          // kept exactly where a probe completed
          assert.equal(kept !== null, t.probeIn.hwm !== '0', `${n} ${who} ${name}: kept where a probe completed`)
          if (kept === null) continue
          assert.equal(kept.probe, t.probeIn.hwm, `${n} ${who} ${name}`)
          assert.equal(kept.blinded.length, 256, `${n} ${who} ${name}: one chunk`)
          assert.equal(kept.blinded.every((x, i) => i === 0 || kept.blinded[i - 1] < x), true, `${n} ${who} ${name}: ascending`)
          assert.equal(kept.at >= T0 && kept.at <= s.lastWhen, true, `${n} ${who} ${name}: the time it completed`)
          // what it blinds: the own pair anchors of the candidates the sender opened this tuple with, and
          // never the tuple's own (6730, 6740)
          const { k, own } = await probeKey(f, name, other, who)
          const theirs = (OPENED_AS[n] ?? READ_X)[other][name]
          const blinds = []
          for (const c of Object.keys(f.tuples).filter((x) => f.tuples[x][other] !== undefined)) {
            const a = c === name ? own : (await anchorsOf(other, f.tuples[c][other])).anchor
            if (kept.blinded.includes(await blindPrior(k, a))) blinds.push(c)
          }
          assert.deepEqual(blinds.sort(), theirs, `${n} ${who} ${name}: the kept probe blinds the sender's candidates`)
        }
      }
    }
  }
  // a tuple keeps its probe when it is deactivated: A's x of chain-of-three, replaced by y
  const three = JSON.parse(out['chain-of-three.json']).holders.A
  const x = Object.values(three.relationships).flatMap((r) => r.tuples).find((t) => t.ownPairLabel === fixture('chain-of-three').tuples.x.A)
  assert.deepEqual([x.deactivated, x.probeIn.kept !== null, x.probeIn.assembly], [true, true, null])
})

test('recognition-legacy, a retried probe: where a prior was replaced between two probes of one tuple, the later probe blinds the head in its place, and the receiver keeps the later one; the sender\'s candidates as opened still name the prior', async () => {
  // A and C meet twice more (x, then y) before anything chained. A's first probe on y reaches C and nothing
  // comes back; then x runs to its end and is chained onto P on both sides; then A's probe duty sends y's again
  const w = await world('retried-probe')
  await w.meet('x', T1); await w.meet('y', T1)
  const f = { tuples: Object.fromEntries(['P', 'x', 'y'].map((t) => [t, { A: w.A.sides[t].label, C: w.C.sides[t].label }])) }
  const onY = (o) => o.envelope.rkid === w.A.sides.y.keyAgreement || o.envelope.rkid === w.C.sides.y.keyAgreement
  const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
  const first = (await w.A.holder.resume(T1)).outbound
  const probeY = first.filter((o) => o.type === PROBE && onY(o))
  assert.equal(probeY.length, 1)
  assert.equal((await w.C.holder.receive(probeY[0].envelope, T1)).disposition, 'unique')
  await w.route(first.filter((o) => !onY(o)), T1, onY)
  await w.pump(T1, onY)
  const tuple = async (p, t) => Object.values((await p.store.read()).state.relationships).flatMap((r) => r.tuples).find((u) => u.ownPairLabel === p.sides[t].label)
  const blinds = async (kept) => {
    const { k } = await probeKey(f, 'y', 'A', 'C')
    const out = []
    for (const t of ['P', 'x']) if (kept.blinded.includes(await blindPrior(k, (await anchorsOf('A', f.tuples[t].A)).anchor))) out.push(t)
    return out
  }
  const one = (await tuple(w.C, 'y')).probeIn.kept
  assert.deepEqual([one.probe, await blinds(one)], ['1', ['P', 'x']], 'the first probe blinds both candidates')
  assert.deepEqual(holds(f, 'A', (await w.A.store.read()).state).candidates.y, ['x~P'], 'A chained x onto P: x stands in P\'s place in y')
  // A's probe on y was never acknowledged: the duty sends the next one
  let second = []
  for (let d = 1; d <= 30 && !second.length; d++) second = (await w.A.holder.resume(T1 + d * 86_400_000)).outbound.filter((o) => o.type === PROBE && onY(o))
  assert.equal(second.length, 1, 'a second probe on y')
  assert.equal((await w.C.holder.receive(second[0].envelope, T1 + 40 * 86_400_000)).disposition, 'unique')
  const two = (await tuple(w.C, 'y')).probeIn.kept
  assert.deepEqual([two.probe, await blinds(two)], ['2', ['x']], 'the second probe blinds the head alone, and it is the one kept')
  assert.deepEqual(keeps(f, 'A', (await w.A.store.read()).state).candidates.y, ['P', 'x'], 'the candidates as opened are untouched')
})

const OPENED = Date.UTC(2026, 3, 20, 12, 0, 0)
/** Two holders opened over a fixture's states, and a way to deliver between them that records what was refused. */
async function opened (f, lib = { createHolder, InMemoryStore, continuityTestModule }) {
  const people = []
  for (const who of WHO) {
    const store = new lib.InMemoryStore()
    await store.commit(null, structuredClone(f.holders[who]))
    const holder = await lib.createHolder({ store, keys: seedKeys(seedOf(FILLS[who])) }, { modules: [lib.continuityTestModule], ...(lib.createHolder === createHolder ? { invariants: true } : {}) })
    const rkids = Object.values(f.holders[who].relationships).flatMap((r) => r.tuples.map((t) => t.rkid))
    // (`name`, `seed` and `sides`, the tuples by the fixture's names: as recognition-ends.mjs reads a person)
    const sides = Object.fromEntries(Object.entries(f.tuples).filter(([, t]) => t[who] !== undefined).map(([t, l]) => [t, { label: l[who] }]))
    people.push({ who, name: who, seed: seedOf(FILLS[who]), sides, store, holder, rkids })
  }
  // recorded on the way, judged after the run
  const refused = new Set(), strangers = new Set()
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
  /** resumes until nothing goes out; false where the rounds ran out */
  const settle = async (when, first = []) => {
    let out = [...first]
    for (let round = 0; round < 12; round++) {
      for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return true
      await route(out, when); out = []
    }
    return false
  }
  return { A: people[0], C: people[1], people, refused, strangers, route, settle }
}

test('recognition-legacy: the fixtures are the ones the generator names, each a state of codec 8 as encodeState of lib 0.42.0 wrote it, valid under the validator of codec 8', () => {
  assert.deepEqual(readdirSync(DIR).sort(), NAMES.map((n) => `${n}.json`).sort())
  assert.deepEqual(Object.keys(HELD).sort(), [...NAMES].sort())
  for (const n of NAMES) {
    const f = fixture(n)
    assert.deepEqual([f.name, f.codec, Object.keys(f.holders)], [n, 8, WHO])
    assert.deepEqual(Object.keys(RESTS).sort(), [...NAMES].sort())
    for (const who of WHO) {
      assert.equal(f.holders[who].codec, 8, `${n} ${who}`)
      VALIDATORS[8](structuredClone(f.holders[who]))
      assert.equal(encodeState(decodeState(structuredClone(f.holders[who]))) === encodeState(decodeState(encodeState(decodeState(structuredClone(f.holders[who]))))), true, `${n} ${who}: read and written, it reads back the same`)
    }
  }
})

test('recognition-legacy: while codec 8 is the library\'s, the generator reproduces every fixture byte for byte (gen-recognition-legacy.mjs --check)', { skip: CODEC !== 8 }, async () => {
  const out = await generate()
  for (const n of NAMES) assert.equal(out[`${n}.json`] === text(n), true, `${n}: run node test/fixtures/gen-recognition-legacy.mjs, or, once codec 8 is released history, leave the fixture`)
})

for (const n of NAMES) {
  test(`recognition-legacy: ${n} as it was saved, holds what is written here: relationships and heads, prior candidates and what each replaced, every flow, the standing mapping duties, the keys that are gone, the entries, the open requests`, () => {
    const f = fixture(n)
    for (const who of WHO) assert.deepEqual(holds(f, who, f.holders[who]), HELD[n][who], `${n} ${who}`)
  })

  test(`recognition-legacy: ${n}, opened by this library on 20 April 2026 and run for a day, a tick and resumes every hour: each side begins, and the scenario ends as recognition-ends.mjs writes it — the shared tuples in one relationship on both sides, the head the rank names, the contacts, the keys let go; the candidates stay as the migration read them`, async () => {
    const f = fixture(n)
    const w = await opened(f)
    const before = {}
    for (const p of w.people) {
      assert.equal(decodeState(JSON.stringify((await p.store.read()).state)).recognition.phase, 'pending', `${n} ${p.who}: opened with its start pending`)
      before[p.who] = (await p.holder.contacts()).map((c) => c.id)
    }
    const restless = []
    for (let h = 0; h <= 24; h++) {
      for (const p of w.people) await p.holder.tick(OPENED + h * HOUR)
      if (!(await w.settle(OPENED + h * HOUR))) restless.push(h)
    }
    assert.deepEqual(restless, [], 'every hour ends with nothing more to send')
    assert.deepEqual([...w.strangers].sort(), n === 'chain-of-three' ? ['group-star/0.1', 'star/0.2'] : [])
    for (const p of w.people) assert.equal((await p.store.read()).state.recognition.phase, 'active', `${n} ${p.who}: begun`)
    await assertEnd(w, n, before)
    for (const p of w.people) {
      const after = (await p.store.read()).state
      const { owes } = holds(f, p.who, after)
      assert.deepEqual(owes, [], `${n} ${p.who}: no mapping duty of the earlier rule`)
      // codec 9: a day leaves the candidates as the migration read them
      assert.deepEqual(keeps(f, p.who, after).candidates, (READ[n] ?? READ_X)[p.who], `${n} ${p.who}: candidates after the day`)
    }
  })
}

// ── the open request of scan-open-request, by the time the state is opened ──

/** C's open request in the saved state: its id, and when it runs out. */
const requestOf = (f) => { const [q] = Object.values(f.holders.C.prompts); return { id: q.id, expiresAt: q.expiresAt, savedAt: f.holders.C.lastWhen } }
const verificationAtA = async (w) => (await w.A.holder.contacts()).map((c) => c.verification)

test('recognition-legacy: scan-open-request opened a minute after it was saved, before the request runs out: the person can still answer it, and the answer is what verifies C toward A', async () => {
  const f = fixture('scan-open-request')
  const q = requestOf(f)
  const when = q.savedAt + 60_000
  assert.ok(when < q.expiresAt, 'the request has not run out')
  const w = await opened(f)
  for (const p of w.people) await p.holder.tick(when)
  assert.deepEqual((await w.C.holder.prompts()).map((p) => p.id), [q.id], 'a tick before the end leaves the request')
  assert.deepEqual(await verificationAtA(w), ['outgoing'], 'A holds no credential of C: the first one never arrived')
  const d = await w.C.holder.decide(q.id, 'accept', { when, actId: 'legacy-accept' })
  assert.equal(d.ok, true, JSON.stringify(d))
  assert.equal(await w.settle(when + 1000, d.outbound), true)
  assert.deepEqual([...w.refused], [])
  assert.deepEqual(await w.C.holder.prompts(), [])
  assert.deepEqual(await verificationAtA(w), ['mutual'])
})

test('recognition-legacy: scan-open-request opened after the request ran out: it cannot be answered any more, and the first tick removes it; nothing else of the state goes with it', async () => {
  const f = fixture('scan-open-request')
  const q = requestOf(f)
  const w = await opened(f)
  // at the very end of the request, and long after
  for (const when of [q.expiresAt, OPENED]) {
    const v = await opened(f)
    const d = await v.C.holder.decide(q.id, 'accept', { when, actId: `legacy-late-${when}` })
    assert.deepEqual([d.ok, d.code], [false, 'prompt-expired'], `at ${new Date(when).toISOString()}`)
  }
  assert.deepEqual((await w.C.holder.prompts()).map((p) => p.id), [q.id], 'still held until a tick')
  await w.C.holder.tick(q.expiresAt)
  const after = holds(f, 'C', (await w.C.store.read()).state)
  assert.deepEqual(after, { ...HELD['scan-open-request'].C, asks: [] })
  assert.deepEqual(await verificationAtA(w), ['outgoing'], 'and A still waits for C\'s credential')
})

// ── the same day, run by the published library ─────────────────────────

const PUBLISHED = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, continuityTestModule: publishedTesting.continuityTestModule }
for (const n of NAMES) {
  test(`recognition-legacy: ${n}, the same day run by the published library 0.51.0 on both sides, rests as written here: the relationships, the mapping duties that still stand, the entries, the open requests, and what was refused on the way`, { timeout: 240_000 }, async () => {
    const f = fixture(n)
    const w = await opened(f, PUBLISHED)
    const restless = []
    for (let h = 0; h <= 24; h++) {
      for (const p of w.people) await p.holder.tick(OPENED + h * HOUR)
      if (!(await w.settle(OPENED + h * HOUR))) restless.push(h)
    }
    assert.deepEqual(restless, [], 'every hour ends with nothing more to send')
    assert.deepEqual([...w.refused].sort(), RESTS[n].refused)
    assert.deepEqual([...w.strangers].sort(), n === 'chain-of-three' ? ['group-star/0.1', 'star/0.2'] : [])
    for (const p of w.people) {
      const after = (await p.store.read()).state
      assert.equal(after.codec, 13, 'a state of the published library')
      const { relationships, owes, entries, asks } = holds(f, p.who, after)
      assert.deepEqual({ relationships, owes, entries, asks }, RESTS[n][p.who], `${n} ${p.who}`)
    }
  })
}
