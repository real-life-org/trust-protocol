#!/usr/bin/env node
// A holder whose recognition register carries a chain of the earlier rule
// (trust-protocol#271, step 4b-3c c-1a). No act of a holder brings a chain
// into a register yet (that is the step that takes old stock over): here
// the start a state of the earlier rule gives (trust/recognition-start.ts)
// is upgraded with its mappings issued and written into the store, and the
// holder is opened over it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder } from '../dist/index.js'
import { continuityTestModule } from '../dist/testing.js'
import { stateViolations } from '../dist/internal.js'
import { carriedRegister } from '../dist/trust/recognition-start.js'
import { termsFor, issuedFor, withDuty } from '../dist/trust/recognition-wire.js'
import { withRecognition } from '../dist/trust/recognition-holder.js'
import { plan, commit } from '../dist/trust/pair-register.js'
import { heads } from '../dist/trust/recognition.js'
import { candidatesOf } from '../dist/trust/state.js'
import { world, T1 } from './fixtures/gen-recognition-legacy.mjs'

const DAY = 86_400_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const isMapping = (o) => o.type === MAPPING_2

/** Two holders of the earlier rule that met again and chained (P→x, x leads), then each with the register its
 *  state starts with, upgraded, its mapping over the chained pair issued; opened again with the invariants on. */
async function chained (tag) {
  const w = await world(tag)
  await w.meet('x', T1); await w.pump(T1)
  const now = T1 + 1000
  for (const p of w.both) {
    const { state: s, version } = await p.store.read()
    const anchors = Object.fromEntries(Object.values(p.sides).map((t) => [t.label, t.anchor]))
    const terms = termsFor(s, anchors)
    // the probe kept on x names P (the counterpart opened x with P as its candidate)
    const reg = carriedRegister(s, { [p.sides.x.label]: [p.sides.P.label] })
    const ctx = { keys: p.keys, release: (k) => ({ status: 'live', label: s.addresses.keys[k].label }), crypto: globalThis.crypto }
    const issued = await issuedFor(ctx, s, anchors, plan(reg, { kind: 'upgraded' }, now, terms), now)
    const out = commit(reg, { kind: 'upgraded' }, now, terms, issued)
    assert.equal(out.ok, true)
    assert.equal((await p.store.commit(version, withDuty(withRecognition(s, { anchors, register: out.register }), now))).ok, true)
    p.holder = await createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule], invariants: true })
    p.read = async () => (await p.store.read()).state
    p.label = (name) => p.sides[name].label
    p.leads = async () => { const s2 = await p.read(); return Object.entries(p.sides).filter(([, t]) => Object.values(s2.relationships).some((r) => r.tuples.length > 0 && r.activeHead === t.label)).map(([n]) => n).sort() }
    assert.deepEqual(stateViolations(await p.read()), [], `${p.name}: a chain carried over and upgraded is a state the rules take`)
  }
  return { ...w, now }
}

const ruled = async (p) => { const s = await p.read(); const f = s.recognition.register.facts; return heads({ ...f, openings: s.openings }, termsFor(s, s.recognition.anchors).above).map((l) => Object.entries(p.sides).find(([, t]) => t.label === l)[0]) }
const probeOwedFor = async (p, name) => Object.values((await p.read()).duties).some((d) => d.kind === 'continuity' && d.step === 'probe' && d.tuple === p.label(name))

test('recognition-chain: the counterpart\'s mapping over a chained pair is verified — the pair is united, its two tuples are ends, and the one of the higher rank leads from that commit on: here the tuple the chain had replaced, which owes its probe again; the commit that opens that duty is taken (the projection opens it once), and the relationship and the contact stay one', { timeout: 60_000 }, async () => {
  const w = await chained('chain-verified')
  let t = w.now
  assert.deepEqual([await w.A.leads(), await w.C.leads()], [['x'], ['x']], 'the head of the chain leads until a pair is proven')
  const fromC = (await w.C.holder.resume(t)).outbound.filter(isMapping)
  assert.equal(fromC.length, 1, 'the mapping over the chained pair is handed over')
  const got = await w.A.holder.receive(fromC[0].envelope, t += 1000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 300))
  assert.deepEqual([await w.A.leads(), await ruled(w.A)], [['P'], ['P']], 'P leads: the end of the higher rank')
  assert.equal(await probeOwedFor(w.A, 'P'), true, 'the tuple that leads again owes its probe')
  const s = await w.A.read()
  assert.deepEqual([stateViolations(s), Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => r.tuples.length), (await w.A.holder.contacts()).length], [[], [2], 1])
})

test('recognition-chain: the own mapping over a chained pair is acknowledged — the pair is proven from this side and the relationship follows the register in the commit of the acknowledgement: the end of the higher rank leads, with what a head that moves owes; carried without loss, both sides lead the same tuple, every pair is ended, and the contact is one', { timeout: 60_000 }, async () => {
  const w = await chained('chain-acked')
  let t = w.now
  const fromA = (await w.A.holder.resume(t)).outbound.filter(isMapping), fromC = (await w.C.holder.resume(t)).outbound.filter(isMapping)
  // C's mapping reaches A; A's acknowledgement reaches C before A's own mapping does
  const got = await w.A.holder.receive(fromC[0].envelope, t += 1000)
  const ack = got.outbound.find((o) => o.type === ACK)
  assert.deepEqual([await w.C.leads(), await ruled(w.C)], [['x'], ['x']])
  const acked = await w.C.holder.receive(ack.envelope, t += 1000)
  assert.equal(acked.disposition, 'unique')
  assert.deepEqual([await w.C.leads(), await ruled(w.C)], [['P'], ['P']], 'acknowledged: P leads at C, in the register and in the relationship')
  assert.equal(await probeOwedFor(w.C, 'P'), true)
  assert.deepEqual(stateViolations(await w.C.read()), [])
  // everything carried
  await w.route(fromA, t += 1000)
  for (let k = 0; k < 4; k++) await w.pump(t += DAY)
  for (const p of w.both) {
    const s = await p.read()
    assert.deepEqual([await p.leads(), stateViolations(s), (await p.holder.contacts()).length], [['P'], [], 1], p.name)
    assert.deepEqual(Object.values(s.recognition.register.pairs).map((r) => [r.closed?.why, r.out.flight]), [['acknowledged', null]], `${p.name}: the pair ended by its acknowledgement`)
    assert.equal(Object.hasOwn(s.duties, 'recognition'), false)
  }
})

test('recognition-chain: a hit that arises only by an acknowledgement (R10) — the two sides lead different tuples when they meet again (A leads P, C still x), so the probe C keeps on the new tuple names P, which was no candidate of it: nothing is hit. C verifies A\'s mapping over the chained pair and P leads; the pair is proven only when A\'s acknowledgement arrives, and that commit, which has no keys, owes a reading; the next resume issues the mapping over P and the new tuple and hands it over. Carried, all three tuples are one relationship on both sides', { timeout: 120_000 }, async () => {
  const w = await chained('chain-r10')
  let t = w.now
  const name = (p, label) => Object.entries(p.sides).find(([, x]) => x.label === label)?.[0] ?? '?'
  const pairs = async (p) => Object.entries((await p.read()).recognition.register.pairs).map(([k, r]) => [k.split('+').map((l) => name(p, l)).sort().join('+'), r.closed?.why ?? null, r.out.docs.length]).sort()
  const fromA = (await w.A.holder.resume(t)).outbound.filter(isMapping), fromC = (await w.C.holder.resume(t)).outbound.filter(isMapping)
  // C's mapping reaches A: A verifies and P leads at A. A's acknowledgement is held back, and so is A's mapping
  const got = await w.A.holder.receive(fromC[0].envelope, t += 1000)
  const ackOfA = got.outbound.find((o) => o.type === ACK)
  assert.deepEqual([await w.A.leads(), await w.C.leads()], [['P'], ['x']], 'different heads')
  // they meet again: each opens y with the head it has
  await w.meet('y', t += 1000)
  await w.pump(t += 1000, isMapping)
  const sc = await w.C.read()
  const y = Object.values(sc.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.C.label('y'))
  assert.deepEqual([candidatesOf(sc, y).map((l) => name(w.C, l)), sc.recognition.register.facts.probes[w.C.label('y')].map((l) => name(w.C, l))], [['x'], ['P']], 'C opened y with x; the probe it keeps on y names P')
  assert.deepEqual(await pairs(w.C), [['P+x', null, 1]], 'nothing is hit: P was no candidate of y and is no proven head')
  // A's mapping over the chained pair reaches C: united, P leads, but the pair is not proven yet
  assert.equal((await w.C.holder.receive(fromA[0].envelope, t += 1000)).disposition, 'unique')
  assert.deepEqual([(await w.C.leads()).includes('P'), await pairs(w.C)], [true, [['P+x', null, 1]]], 'united and not acknowledged: still no hit')
  // the acknowledgement of C's own mapping: proven. The commit has no keys and owes a reading
  const acked = await w.C.holder.receive(ackOfA.envelope, t += 1000)
  assert.deepEqual([acked.disposition, acked.nextDueAt], ['unique', t], 'the reception names the time to come back: now')
  const sAck = await w.C.read()
  assert.deepEqual([await pairs(w.C), sAck.duties.recognition, stateViolations(sAck)], [[['P+x', 'acknowledged', 1]], { kind: 'recognition', v: 1, id: 'recognition', read: true }, []])
  const out = await w.C.holder.resume(t += 1000)
  assert.deepEqual([await pairs(w.C), out.outbound.filter(isMapping).length], [[['P+x', 'acknowledged', 1], ['P+y', null, 1]], 1], 'the reading takes the hit on and hands its mapping over')
  assert.deepEqual(stateViolations(await w.C.read()), [])
  // carried without loss
  await w.route(out.outbound, t += 1000)
  for (let k = 0; k < 5; k++) await w.pump(t += DAY)
  for (const p of w.both) {
    const s = await p.read()
    assert.deepEqual([Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => r.tuples.length), (await p.holder.contacts()).length, stateViolations(s)], [[3], 1, []], p.name)
  }
  assert.deepEqual(await w.A.leads(), await w.C.leads(), 'the same tuple leads on both sides')
})
