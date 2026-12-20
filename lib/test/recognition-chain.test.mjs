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
import { continuityTestModule, InMemoryStore } from '../dist/testing.js'
import { stateViolations } from '../dist/internal.js'
import { carriedRegister, keptToName } from '../dist/trust/recognition-start.js'
import { termsFor, issuedFor, withDuty, projected, nextHandOver } from '../dist/trust/recognition-wire.js'
import { withRecognition } from '../dist/trust/recognition-holder.js'
import { plan, commit } from '../dist/trust/pair-register.js'
import { heads } from '../dist/trust/recognition.js'
import { candidatesOf } from '../dist/trust/state.js'
import { world, T1, fixedEntropy } from './fixtures/gen-recognition-legacy.mjs'
import { T0, settle, person, scanned, opts, met } from './holder-fixture.mjs'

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

test('recognition-chain: a pair carried over that rests keeps both its keys — every mapping over the chained pair is lost for longer than its term: the pair rests on both sides, owed and not ended, and a tick far past the term lets neither key go: the tuple the chain replaced keeps its key, is not counted as gone, and the head of the chain still leads; a mapping that arrives then is still verified', { timeout: 120_000 }, async () => {
  const w = await chained('chain-rest')
  let t = w.now
  const held = []
  const drop = (o) => { if (isMapping(o)) { held.push(o); return true } return false }
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of w.both) await p.holder.tick(t); await w.pump(t, drop) }
  for (const p of w.both) {
    const s = await p.read(), reg = s.recognition.register
    assert.deepEqual([reg.rest.dormant.length, Object.values(reg.pairs).map((r) => [r.closed, r.out.flight]), nextHandOver(s, t), await p.leads()], [1, [[null, null]], null, ['x']], `${p.name}: at rest, owed, the head of the chain leads`)
  }
  for (const p of w.both) await p.holder.tick(t += 400 * DAY)
  for (const p of w.both) {
    const s = await p.read()
    const key = (name) => { const q = Object.values(s.relationships).flatMap((r) => r.tuples).find((x) => x.ownPairLabel === p.label(name)); return [Object.hasOwn(s.addresses.keys, q.rkid), s.addresses.tombstones.includes(q.rkid)] }
    assert.deepEqual([key('P'), key('x'), s.recognition.register.facts.gone, stateViolations(s)], [[true, false], [true, false], [], []], `${p.name}: both keys held, nothing gone`)
  }
  // a mapping handed over before the rest still arrives and is verified: the keys are there
  const toA = held.find((o) => w.owner(o.envelope.rkid) === w.A)
  const got = await w.A.holder.receive(toA.envelope, t += 1000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 300))
  assert.deepEqual(stateViolations(await w.A.read()), [])
})

test('recognition-chain: what the rules and the projection refuse — a chain without its head, a chain with two, and a projection told to unite nothing that finds two relationships of one group', { timeout: 60_000 }, async () => {
  const w = await chained('chain-rules')
  const s = await w.A.read()
  const f = s.recognition.register.facts
  const of = (facts) => stateViolations({ ...s, recognition: { ...s.recognition, register: { ...s.recognition.register, facts: { ...f, ...facts } } } }).filter((v) => v.invariant === 'recognition').map((v) => v.detail)
  assert.deepEqual(of({}), [])
  assert.ok(of({ chainHeads: [] }).some((d) => d.includes('names 0 heads')), 'a chain whose head is lost')
  assert.ok(of({ chainHeads: [w.A.label('P'), w.A.label('x')].sort() }).some((d) => d.includes('names 2 heads')))
  // two relationships whose tuples the register groups as one: the projection unites them, unless told not to
  const rel = Object.values(s.relationships).find((r) => r.tuples.length === 2)
  const [first, second] = rel.tuples
  const apart = {
    ...s,
    relationships: { ...s.relationships, [rel.id]: { ...rel, tuples: [{ ...first, deactivated: false }], activeHead: first.ownPairLabel }, 'r-apart': { ...rel, id: 'r-apart', tuples: [{ ...second, deactivated: false }], activeHead: second.ownPairLabel } },
    openings: { ...s.openings, led: { ...s.openings.led, [first.ownPairLabel]: [s.openings.led[first.ownPairLabel][0]], [second.ownPairLabel]: [s.openings.led[second.ownPairLabel][0]] } },
    entryOrder: { ...s.entryOrder, heads: [...s.entryOrder.heads, 'r-apart'] },
    contacts: Object.fromEntries(Object.entries(s.contacts).map(([id, c]) => [id, c.relIds.includes(rel.id) ? { ...c, relIds: [...c.relIds, 'r-apart'] } : c])),
  }
  assert.throws(() => projected(apart, 10n ** 18n - 1n, { unites: false }), /unites nothing found two relationships of one group/)
  assert.equal(Object.values(projected(apart, 10n ** 18n - 1n).state.relationships).filter((r) => r.tuples.length === 2).length, 1, 'without the bar it unites them')
})

/** A holder of the earlier rule that met through the ceremony, with the register its state starts with: upgraded,
 *  its mappings issued, written into the store, opened again with the invariants on. The probe a tuple keeps
 *  names the tuples of its relationship that were its candidates. */
async function upgradeOver (P, when) {
  const { state: s, version } = await P.store.read()
  const tuples = Object.values(s.relationships).flatMap((r) => r.tuples)
  const anchors = {}
  for (const q of tuples) anchors[q.ownPairLabel] = (await P.keys.anchorOf(q.ownPairLabel)).anchor
  const terms = termsFor(s, anchors)
  const rel = (label) => Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === label))
  const names = Object.fromEntries(keptToName(s).map((k) => [k.tuple, candidatesOf(s, tuples.find((q) => q.ownPairLabel === k.tuple)).filter((c) => rel(c) === rel(k.tuple)).sort()]))
  const reg = carriedRegister(s, names)
  const ctx = { keys: P.keys, release: (k) => ({ status: 'live', label: s.addresses.keys[k].label }), crypto: globalThis.crypto }
  const issued = await issuedFor(ctx, s, anchors, plan(reg, { kind: 'upgraded' }, when, terms), when)
  const out = commit(reg, { kind: 'upgraded' }, when, terms, issued)
  assert.equal(out.ok, true)
  assert.equal((await P.store.commit(version, withDuty(withRecognition(s, { anchors, register: out.register }), when))).ok, true)
  return Object.assign(P, { h: await createHolder({ store: P.store, keys: P.keys, entropy: P.entropy }, { modules: [continuityTestModule], invariants: true }) })
}

test('recognition-chain: a request stands through a head that an acknowledgement moves — A and B met twice under the earlier rule (a chain), both keep the register from then on, and meet a third time: A displayed and has not confirmed. The third tuple joins the chain by B\'s mapping; then the acknowledgement of A\'s mapping over the chained pair makes the first tuple lead. The one request still stands, A confirms it, the credential goes out on the tuple of its record, which does not lead, and B takes it', { timeout: 120_000 }, async () => {
  // (the entropy is fixed: with these labels the first tuple outranks the two others, so the acknowledgement moves the head)
  const mk = async (fill, n) => { const entropy = fixedEntropy(`q3/${n}`); return Object.assign(await person(fill, { modules: [continuityTestModule], store: new InMemoryStore(), entropy }), { entropy }) }
  let A = await mk(0x31, 'A'), B = await mk(0x32, 'B')
  let t = T0 + 1000
  await met(A, B, t); await settle([A, B], [], t += 60_000)
  await met(A, B, t += DAY); for (let k = 0; k < 3; k++) await settle([A, B], [], t += 60_000)
  A = await upgradeOver(A, t += 1000); B = await upgradeOver(B, t)
  assert.deepEqual(stateViolations(await A.read()), [])
  // the third encounter: B scans, A takes the bundle and does not confirm; every mapping is held back
  const { bundle } = await scanned(B, A, t += DAY)
  const got = await A.h.receive(bundle.envelope, t += 2000)
  assert.equal(got.disposition, 'unique')
  const held = []
  const hold = { keep: (o) => { if (isMapping(o)) { held.push(o); return false } return true } }
  await settle([A, B], got.outbound, t += 2000, hold)
  for (let k = 0; k < 2; k++) await settle([A, B], [], t += 60_000, hold)
  const tuplesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
  const byOpening = async (P) => { const s = await P.read(); const [first, second, third] = tuplesOf(s).sort((a, b) => s.openings.led[a.ownPairLabel][0] - s.openings.led[b.ownPairLabel][0]).map((q) => q.ownPairLabel); return { s, first, second, third } }
  const a = await byOpening(A), b = await byOpening(B)
  const docs = (m, x, y) => Object.entries(m.s.recognition.register.pairs).filter(([p]) => p.includes(m[x]) && p.includes(m[y])).flatMap(([, r]) => r.out.docs)
  const carry = (ds) => held.filter((o) => ds.includes(o.digest))
  const leads = async () => { const s = await A.read(); return Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => [r.tuples.length, r.activeHead]) }
  // B's mapping over the second and third tuple reaches A: one relationship of three, led by the second
  for (const o of carry(docs(b, 'second', 'third')).slice(0, 1)) assert.equal((await A.h.receive(o.envelope, t += 1000)).disposition, 'unique')
  assert.deepEqual(await leads(), [[3, a.second]])
  const confirms = async () => (await A.h.prompts()).filter((p) => p.kind === 'encounter-confirm')
  assert.equal((await confirms()).length, 1)
  // A's mapping over the chained pair reaches B, and B's acknowledgement A: the first tuple leads
  const taken = await B.h.receive(carry(docs(a, 'first', 'second'))[0].envelope, t += 1000)
  assert.equal(taken.disposition, 'unique')
  assert.equal((await A.h.receive(taken.outbound.find((o) => o.type === ACK).envelope, t += 1000)).disposition, 'unique')
  assert.deepEqual(await leads(), [[3, a.first]], 'the acknowledgement moved the head to the first tuple')
  assert.deepEqual(stateViolations(await A.read()), [])
  // the request of the third encounter stands, and it alone
  const open = await confirms()
  const record = Object.values((await A.read()).encounter.records).find((r) => r.label === a.third)
  assert.deepEqual(open.map((p) => p.id), ['encounter:' + record.own])
  const d = await A.h.decide(open[0].id, 'accept', opts(t += 1000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300))
  const res = await settle([A, B], d.outbound, t += 1000, hold)
  const delivery = res.find((x) => x.o.type.endsWith('encounter-credential-delivery/0.1'))
  assert.ok(delivery, 'the credential went out')
  assert.equal(delivery.o.recipient.rkid, tuplesOf(await A.read()).find((q) => q.ownPairLabel === a.third).rkid, 'on the tuple of its record, which does not lead')
  assert.equal(delivery.got.disposition, 'unique', `the counterpart takes it: ${JSON.stringify(delivery.got).slice(0, 200)}`)
  assert.equal((await confirms()).length, 0)
  assert.deepEqual(stateViolations(await A.read()), [])
})
