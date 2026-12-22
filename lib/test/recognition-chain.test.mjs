#!/usr/bin/env node
// A holder whose recognition register carries a chain of the earlier rule
// (trust-protocol#271, step 4b-3c c-1a). No act of a holder brings a chain
// into a register yet (that is the step that takes old stock over): here
// the start a state of the earlier rule gives (trust/recognition-start.ts)
// is upgraded with its mappings issued and written into the store, and the
// holder is opened over it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, labeledContext, seal, unseal, iso, ecdh, xRawOfMk } from '../dist/index.js'
import { messageKeyOf, messageMac, MESSAGE_TYPE, INBOX_BOUND } from '../dist/message.js'
import { probeKeyOf, buildProbeChunks } from '../dist/continuity.js'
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
async function chained (tag, extra = []) {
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
    p.holder = await createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule, ...extra], invariants: true })
    p.reopen = async () => { p.holder = await createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule, ...extra], invariants: true }) }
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

const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'

/** The two sides of a chain at rest with different heads: A verified C's mapping and leads P, its acknowledgement
 *  and its own mapping never arrived, C still leads x; both pairs rest. Every document for which `quiet` holds
 *  was lost on the way there. */
async function atRest (tag, quiet, extra = []) {
  const w = await chained(tag, extra)
  let t = w.now
  await w.A.holder.resume(t)
  const fromC = (await w.C.holder.resume(t)).outbound.filter(isMapping)
  assert.equal((await w.A.holder.receive(fromC[0].envelope, t += 1000)).disposition, 'unique')
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of w.both) await p.holder.tick(t); await w.pump(t, quiet) }
  for (const p of w.both) assert.equal((await p.read()).recognition.register.rest.dormant.length, 1, `${p.name}: its pair rests`)
  assert.deepEqual([await w.A.leads(), await w.C.leads()], [['P'], ['x']], 'different heads')
  return { ...w, t }
}
const agreedOnP = async (w) => {
  for (const p of w.both) {
    const s = await p.read()
    assert.deepEqual([await p.leads(), Object.values(s.recognition.register.pairs).map((r) => [r.closed?.why, r.out.flight]), (await p.holder.contacts()).length, stateViolations(s)], [['P'], [['acknowledged', null]], 1, []], p.name)
  }
}

test('recognition-chain: a probe refused at a tuple that no longer leads is a sign of life — the two sides lead different tuples and both pairs rest. A, which leads P, owes P\'s probe and sends it; C still leads x and refuses the chunk (6240), with no acknowledgement, but its handler proves it the counterpart\'s: C\'s pair may be handed over once more, in the commit of the refusal, and the reception names the time to come back. The same chunk again wakes nothing: the tuple closed its sequence. Carried without loss, both lead P and every pair is acknowledged', { timeout: 120_000 }, async () => {
  const w = await atRest('lock-probe', (o) => isMapping(o) || o.type === ACK || o.type === PROBE)
  let t = w.t
  const probes = (await w.A.holder.resume(t += 1000)).outbound.filter((o) => o.type === PROBE)
  assert.ok(probes.length > 0, 'A owes the probe of the tuple that leads again')
  const before = await w.C.read()
  // the chunk with one value changed, sealed anew: its MAC does not hold, and it is no sign of life
  const opened = (await unseal(probes[0].envelope, (await labeledContext(w.C.seed, w.C.label('P'))).x.priv)).document
  const v0 = opened.payload.body.blinded[0]
  const blinded = [...opened.payload.body.blinded.slice(1), (v0[1] === 'A' ? v0[0] + 'B' : v0[0] + 'A') + v0.slice(2)].sort()
  assert.equal(new Set(blinded).size, blinded.length)
  const tampered = { ...opened, id: crypto.randomUUID(), payload: { ...opened.payload, body: { ...opened.payload.body, blinded } } }
  const bad = await w.C.holder.receive(await seal(tampered, probes[0].envelope.rkid), t += 1000)
  assert.deepEqual([bad.disposition, bad.ref, bad.nextDueAt, (await w.C.read()).recognition.register.rest.awake], ['failed', 'RLTP-TRU-6240', undefined, []], 'a chunk whose MAC does not hold: refused, nothing woken')
  const got = await w.C.holder.receive(probes[0].envelope, t += 1000)
  assert.deepEqual([got.disposition, got.reason, got.stage, got.ref, got.nextDueAt, got.outbound], ['failed', 'validation-failed', 8, 'RLTP-TRU-6240', t, undefined], 'refused as before, and the time to come back')
  const s = await w.C.read()
  const p = Object.values(s.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.C.label('P'))
  const p0 = Object.values(before.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.C.label('P'))
  assert.deepEqual([s.recognition.register.rest.awake.length, s.duties.recognition, BigInt(p.probeIn.lowerBound) > BigInt(p0.probeIn.lowerBound), p.probeIn.kept === p0.probeIn.kept, Object.keys(s.effects).length === Object.keys(before.effects).length], [1, { kind: 'recognition', v: 1, id: 'recognition' }, true, true, true], 'woken; the sequence is closed on the tuple; nothing of the probe is taken, no cache entry')
  assert.deepEqual(stateViolations(s), [])
  // the same chunk, and any other chunk of that probe: no sign of life
  for (const o of probes) {
    const again = await w.C.holder.receive(o.envelope, t += 1000)
    assert.deepEqual([again.disposition, again.ref, again.nextDueAt], ['failed', 'RLTP-TRU-6240', undefined])
  }
  assert.equal(JSON.stringify((await w.C.read()).recognition), JSON.stringify(s.recognition))
  for (let k = 0; k < 5; k++) await w.pump(t += DAY)
  await agreedOnP(w)
})

/** Probes as `p` would send them on its tuple `name`: `probeOf(seq, n)` seals the chunks of one probe of that
 *  sequence that blinds `n` anchors (257 make two chunks), for the counterpart's key. */
async function crafted (p, name) {
  const tp = Object.values((await p.store.read()).state.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === p.sides[name].label)
  const own = await labeledContext(p.seed, tp.ownPairLabel)
  const k = await probeKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const probeOf = async (seq, n = 1, at = Date.now()) => {
    const chunks = await buildProbeChunks(k, String(seq), Array.from({ length: n }, (_, i) => `did:key:z6Mkprior${String(i).padStart(4, '0')}`), () => crypto.getRandomValues(new Uint8Array(32)))
    const threadId = crypto.randomUUID()
    return Promise.all(chunks.map((payload) => seal({ id: crypto.randomUUID(), type: PROBE, issuer: own.anchor, recipient: tp.counterpartAnchor, threadId, issuedAt: iso(at), payload }, tp.counterpartKeyAgreement)))
  }
  return { probeOf, base: BigInt(tp.probeOut.seq) + 10n, tp, own }
}

test('recognition-chain: a message on a tuple that no longer leads is taken, and is a sign of life, once — with every probe lost, A writes to C on P, which C no longer leads. A message whose MAC does not hold is refused and wakes nothing. A\'s message is taken on the tuple it arrived on: one entry in C\'s inbox, acknowledged, and C hands its mapping over once more. The same envelope again is a known document and no second sign of life; a later message wakes the pair again. Carried, both lead P', { timeout: 120_000 }, async () => {
  const lost = (o) => o.type === PROBE
  const w = await atRest('lock-message', (o) => isMapping(o) || o.type === ACK || lost(o))
  let t = w.t
  const contact = (await w.A.holder.contacts())[0]
  // a message whose MAC does not hold: refused, and no sign of life
  const sa = await w.A.read()
  const tp = Object.values(sa.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.A.label('P'))
  const own = await labeledContext(w.A.seed, tp.ownPairLabel)
  const key = await messageKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const body = { type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(t / 1000) * 1000), text: 'forged' }
  const forged = { id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: own.anchor, recipient: tp.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(t), payload: { body, proof: { mac: await messageMac(key, { ...body, text: 'another text' }) } } }
  const bad = await w.C.holder.receive((await seal(forged, tp.counterpartKeyAgreement)), t += 1000)
  assert.deepEqual([bad.disposition, bad.ref, (await w.C.read()).recognition.register.rest.awake, (await w.C.holder.inbox()).length], ['failed', 'RLTP-MSG-4020', [], 0], 'a MAC that does not hold: refused, nothing woken, nothing taken')
  // A's message, on the tuple C does not lead
  assert.deepEqual([await w.A.leads(), await w.C.leads()], [['P'], ['x']])
  const said = await w.A.holder.sendMessage(contact.id, 'are you there?', { when: t += 1000, actId: 'lock-message-1' })
  assert.equal(said.ok, true, JSON.stringify(said).slice(0, 300))
  const got = await w.C.holder.receive(said.outbound[0].envelope, t += 1000)
  assert.deepEqual([got.disposition, got.outbound.filter((o) => o.type === ACK).length], ['unique', 1], 'taken and acknowledged')
  const s = await w.C.read()
  const inbox = await w.C.holder.inbox()
  assert.deepEqual([s.recognition.register.rest.awake.length, inbox.length, inbox[0].text, stateViolations(s)], [1, 1, 'are you there?', []], 'in the inbox once, and the pair is woken')
  const handed = (await w.C.holder.resume(t += 1000)).outbound.filter(isMapping)
  assert.equal(handed.length, 1, 'C hands its mapping over once more')
  // C's document fails; the same envelope taken again is no second sign of life and no second entry
  const flight = Object.values((await w.C.read()).recognition.register.pairs)[0].out.flight
  assert.equal((await w.C.holder.report({ digest: flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const again = await w.C.holder.receive(said.outbound[0].envelope, t += 2 * DAY)
  assert.deepEqual([again.disposition, (await w.C.read()).recognition.register.rest.awake, (await w.C.holder.inbox()).length], ['duplicate-known', [], 1], 'the same message again: known, nothing woken')
  // a message A writes now wakes the pair again, and carried without loss (the probes still lost) both lead P
  const more = await w.A.holder.sendMessage(contact.id, 'still there?', { when: t += 1000, actId: 'lock-message-2' })
  assert.equal((await w.C.holder.receive(more.outbound[0].envelope, t += 1000)).disposition, 'unique')
  assert.equal((await w.C.read()).recognition.register.rest.awake.length, 1)
  for (let k = 0; k < 5; k++) await w.pump(t += DAY, lost)
  await agreedOnP(w)
})

test('recognition-chain: a message that is not taken on a tuple that no longer leads is a sign of life all the same — A writes to C on P, which C no longer leads. A message under a mid C knows with another body is refused (4330), and one C does not know is refused by a full inbox (4110): each holds under the tuple\'s keys, so each wakes C\'s pair, in the commit of the refusal, and nothing of it reaches the inbox. The same two refusals with a MAC that does not hold wake nothing, and neither does a message a full inbox refuses on the tuple that leads', { timeout: 120_000 }, async () => {
  const w = await atRest('lock-refused', (o) => isMapping(o) || o.type === ACK || o.type === PROBE)
  let t = w.t
  const tp = Object.values((await w.A.read()).relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.A.label('P'))
  const own = await labeledContext(w.A.seed, tp.ownPairLabel)
  const key = await messageKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const body = (mid, text) => ({ type: 'message@1', mid, sentAt: iso(Math.floor(t / 1000) * 1000), text })
  const sealed = async (b, signed = b, on = { tp, own, key }) => seal({ id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: on.own.anchor, recipient: on.tp.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(t), payload: { body: b, proof: { mac: await messageMac(on.key, signed) } } }, on.tp.counterpartKeyAgreement)
  const awake = async () => (await w.C.read()).recognition.register.rest.awake.length
  /** C's pair rests again: the hand-over the sign of life allowed fails, and the gap between two has passed. */
  const rests = async () => {
    assert.equal((await w.C.holder.resume(t += 1000)).outbound.filter(isMapping).length, 1, 'C hands its mapping over once more')
    const flight = Object.values((await w.C.read()).recognition.register.pairs)[0].out.flight
    assert.equal((await w.C.holder.report({ digest: flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
    t += 2 * DAY
    assert.equal(await awake(), 0, 'the pair rests again')
  }
  assert.deepEqual([await w.A.leads(), await w.C.leads()], [['P'], ['x']])
  // one message is taken (and wakes the pair, as any taken message does)
  const mid = crypto.randomUUID()
  assert.equal((await w.C.holder.receive(await sealed(body(mid, 'once')), t += 1000)).disposition, 'unique')
  await rests()
  // the same mid with another body: a MAC that does not hold wakes nothing, one that holds does
  const forged = await w.C.holder.receive(await sealed(body(mid, 'another'), body(mid, 'signed otherwise')), t += 1000)
  assert.deepEqual([forged.disposition, forged.ref, await awake()], ['failed', 'RLTP-MSG-4020', 0], 'another body, the MAC does not hold: nothing woken')
  const other = await w.C.holder.receive(await sealed(body(mid, 'another')), t += 1000)
  assert.deepEqual([other.disposition, other.ref, other.nextDueAt, await awake(), (await w.C.holder.inbox()).map((m) => m.text), stateViolations(await w.C.read())], ['failed', 'RLTP-MSG-4330', t, 1, ['once'], []], 'another body under a known mid: refused, and a sign of life')
  await rests()
  // the inbox of the relationship at its bound (written into the store)
  const { state, version } = await w.C.store.read()
  const inbox = { ...state.messages.inbox }
  const one = Object.values(inbox)[0]
  for (let i = Object.keys(inbox).length; i < INBOX_BOUND; i++) inbox[`uFill${String(i).padStart(4, '0')}`] = { ...one, id: `uFill${String(i).padStart(4, '0')}`, mid: crypto.randomUUID() }
  assert.equal((await w.C.store.commit(version, { ...state, messages: { ...state.messages, inbox } })).ok, true)
  await w.C.reopen()
  const noise = await w.C.holder.receive(await sealed(body(crypto.randomUUID(), 'new'), body(crypto.randomUUID(), 'signed otherwise')), t += 1000)
  assert.deepEqual([noise.disposition, noise.ref, await awake()], ['failed', 'RLTP-MSG-4020', 0], 'a full inbox, the MAC does not hold: nothing woken')
  // on the tuple C leads the refusal is no sign of life: only what the differing heads keep out is
  const tx = Object.values((await w.A.read()).relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.A.label('x'))
  const ownX = await labeledContext(w.A.seed, tx.ownPairLabel)
  const onX = { tp: tx, own: ownX, key: await messageKeyOf(await ecdh(ownX.x.priv, xRawOfMk(tx.counterpartKeyAgreement)), ownX.anchor, tx.counterpartAnchor) }
  const b = body(crypto.randomUUID(), 'on the tuple that leads')
  const led = await w.C.holder.receive(await sealed(b, b, onX), t += 1000)
  assert.deepEqual([led.disposition, led.ref, await awake()], ['failed', 'RLTP-MSG-4110', 0], 'a full inbox on the tuple that leads: nothing woken')
  const full = await w.C.holder.receive(await sealed(body(crypto.randomUUID(), 'new')), t += 1000)
  assert.deepEqual([full.disposition, full.ref, full.nextDueAt, await awake(), (await w.C.holder.inbox()).length, stateViolations(await w.C.read())], ['failed', 'RLTP-MSG-4110', t, 1, INBOX_BOUND, []], 'a full inbox: refused, and a sign of life')
})

test('recognition-chain: a holder without the register refuses a probe at a tuple that no longer leads as it did — nothing is committed, no time is named, and the refused document is not proven', { timeout: 60_000 }, async () => {
  const w = await world('lock-plain')
  await w.meet('x', T1); await w.pump(T1)
  let t = T1 + 1000
  const s0 = await w.A.store.read()
  // a probe as C would send it on P, which A no longer leads
  const c = await crafted(w.C, 'P')
  const [chunk] = await c.probeOf(c.base, 1, t)
  // (a holder over the same store whose key provider counts what it is asked to agree on)
  let agreed = 0
  const counting = { ...w.A.keys, agree: (...args) => { agreed++; return w.A.keys.agree(...args) } }
  const plain = await createHolder({ store: w.A.store, keys: counting }, { modules: [continuityTestModule] })
  const got = await plain.receive(chunk, t += 1000)
  assert.deepEqual([got.disposition, got.ref, got.nextDueAt], ['failed', 'RLTP-TRU-6240', undefined])
  assert.equal((await w.A.store.read()).version, s0.version, 'nothing committed')
  assert.equal(agreed, 1, 'one agreement, to open the envelope: the refused document is not proven')
})

test('recognition-chain: a holder without the register proves no message it does not take — on the tuple it no longer leads a message under a known mid with another body is refused (4330) with one agreement to open the envelope and one for its MAC, and no more', { timeout: 60_000 }, async () => {
  const w = await world('lock-plain-message')
  await w.meet('x', T1); await w.pump(T1)
  let t = T1 + 1000
  const tp = Object.values((await w.C.store.read()).state.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.C.sides.P.label)
  const own = await labeledContext(w.C.seed, tp.ownPairLabel)
  const key = await messageKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const mid = crypto.randomUUID()
  const sealed = async (text) => { const body = { type: 'message@1', mid, sentAt: iso(Math.floor(t / 1000) * 1000), text }; return seal({ id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: own.anchor, recipient: tp.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(t), payload: { body, proof: { mac: await messageMac(key, body) } } }, tp.counterpartKeyAgreement) }
  let agreed = 0
  const counting = { ...w.A.keys, agree: (...args) => { agreed++; return w.A.keys.agree(...args) } }
  const plain = await createHolder({ store: w.A.store, keys: counting }, { modules: [continuityTestModule] })
  assert.equal((await plain.receive(await sealed('once'), t += 1000)).disposition, 'unique')
  agreed = 0
  const got = await plain.receive(await sealed('another'), t += 1000)
  assert.deepEqual([got.disposition, got.ref, got.nextDueAt, agreed], ['failed', 'RLTP-MSG-4330', undefined, 2])
})

test('recognition-chain: one probe wakes once, whichever of its chunks arrive and whenever — a probe of two chunks on the tuple C no longer leads: the first chunk wakes C\'s pair and closes the sequence on the tuple; C is opened anew, and the second chunk of the same probe wakes nothing, also once the pair rests again; a probe of a higher sequence does', { timeout: 120_000 }, async () => {
  const w = await atRest('lock-chunks', (o) => isMapping(o) || o.type === ACK || o.type === PROBE)
  let t = w.t
  // probes as A would send them on P, of two chunks each (more values than one chunk holds)
  const sa = await w.A.read()
  const tp = Object.values(sa.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === w.A.label('P'))
  const own = await labeledContext(w.A.seed, tp.ownPairLabel)
  const k = await probeKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const priors = Array.from({ length: 257 }, (_, i) => `did:key:z6Mkprior${String(i).padStart(4, '0')}`)
  const probeOf = async (seq) => {
    const chunks = await buildProbeChunks(k, seq, priors, () => crypto.getRandomValues(new Uint8Array(32)))
    assert.equal(chunks.length, 2)
    const threadId = crypto.randomUUID()
    return Promise.all(chunks.map((payload) => seal({ id: crypto.randomUUID(), type: PROBE, issuer: own.anchor, recipient: tp.counterpartAnchor, threadId, issuedAt: iso(t), payload }, tp.counterpartKeyAgreement)))
  }
  const base = BigInt(tp.probeOut.seq) + 10n
  const [first, second] = await probeOf(String(base))
  const flightOf = async () => Object.values((await w.C.read()).recognition.register.pairs)[0].out.flight
  const awake = async () => (await w.C.read()).recognition.register.rest.awake.length
  const a1 = await w.C.holder.receive(first, t += 1000)
  assert.deepEqual([a1.disposition, a1.ref, a1.nextDueAt, await awake()], ['failed', 'RLTP-TRU-6240', t, 1], 'the first chunk wakes')
  await w.C.reopen()
  const a2 = await w.C.holder.receive(second, t += 1000)
  assert.deepEqual([a2.disposition, a2.nextDueAt], ['failed', undefined], 'the second chunk of the same probe: nothing')
  // the hand-over fails, the pair rests again, a day passes: still nothing by either chunk of that probe
  await w.C.holder.resume(t += 1000)
  assert.equal((await w.C.holder.report({ digest: await flightOf(), status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  t += 2 * DAY
  for (const env of [first, second]) assert.deepEqual([(await w.C.holder.receive(env, t += 1000)).nextDueAt, await awake()], [undefined, 0], 'the probe is used')
  // a probe of a higher sequence wakes again
  const [higher] = await probeOf(String(base + 1n))
  const a3 = await w.C.holder.receive(higher, t += 1000)
  assert.deepEqual([a3.disposition, a3.nextDueAt, await awake()], ['failed', t, 1], 'a higher sequence wakes')
  assert.deepEqual(stateViolations(await w.C.read()), [])
})

test('recognition-chain: a second sign of life within a day of the first, refused at the tuple — a probe on the tuple C no longer leads wakes its pair; its hand-over fails; a probe of the next sequence within the day is refused like the first, and the refused result names the time of the one later attempt, the end of the gap, and not now', { timeout: 120_000 }, async () => {
  const lost = (o) => o.type === PROBE
  const w = await atRest('lock-gap', (o) => isMapping(o) || o.type === ACK || lost(o))
  let t = w.t
  const a = await crafted(w.A, 'P')
  const woke = t + 1000
  assert.equal((await w.C.holder.receive((await a.probeOf(a.base, 1, t))[0], t += 1000)).nextDueAt, woke)
  await w.C.holder.resume(t += 1000)
  const flight = Object.values((await w.C.read()).recognition.register.pairs)[0].out.flight
  assert.equal((await w.C.holder.report({ digest: flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const second = await w.C.holder.receive((await a.probeOf(a.base + 1n, 1, t))[0], t += 1000)
  const pair = Object.values((await w.C.read()).recognition.register.pairs)[0]
  assert.deepEqual([second.disposition, second.ref, pair.wakeAt], ['failed', 'RLTP-TRU-6240', woke + DAY], 'refused; one later attempt noted for the end of the gap')
  assert.ok(second.nextDueAt !== undefined && second.nextDueAt > t && second.nextDueAt <= woke + DAY, `the refused result names a later time, no later than the end of the gap: ${second.nextDueAt}`)
})

test('recognition-chain: what a module\'s alive may write — the register, the duties and the relationships; one that writes anything else of the state is refused by the engine and the refusal commits nothing', { timeout: 120_000 }, async () => {
  const bad = { name: 'bad', alive: (state) => ({ ...state, messages: { ...state.messages, ready: [...state.messages.ready] } }) }
  const lost = (o) => o.type === PROBE
  const w = await atRest('lock-bad', (o) => isMapping(o) || o.type === ACK || lost(o), [bad])
  let t = w.t
  const a = await crafted(w.A, 'P')
  const v = (await w.C.store.read()).version
  await assert.rejects(w.C.holder.receive((await a.probeOf(a.base, 1, t))[0], t += 1000), /an alive hook wrote more than the register, the duties and the relationships/)
  assert.equal((await w.C.store.read()).version, v, 'nothing committed')
})

// ── what the earlier rule left behind, at a holder that keeps the register (step c-2a) ──

const MAPPING_1 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const tuplesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
const mappingDuties = (s) => Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping')
const acksOf = (view) => view.entries.filter((e) => e.kind === 'ack').map((e) => [e.digest, e.resend ?? null]).sort()

test('recognition-chain: a mapping 0.1 this holder completed, delivered again once it keeps the register — the type is refused as a fresh one is (unknown-type, stage 6): nothing is committed, nothing is released and no answer becomes due. What the earlier rule earned stays: the acknowledgement of the mapping and an answer that was due before the start are still with the transport, also after the holder is opened anew; an acknowledgement delivered again is a known duplicate as before', { timeout: 120_000 }, async () => {
  const w = await world('old-known')
  await w.meet('x', T1)
  const seen = []
  await w.pump(T1, (o) => { seen.push(o); return false })
  const { A, C } = w
  const taken = (p, type) => seen.filter((o) => o.type === type && w.owner(o.envelope.rkid) === p)
  const mC = taken(C, MAPPING_1)[0], mA = taken(A, MAPPING_1)[0], ackC = taken(C, ACK)[0]
  assert.ok(mC && mA && ackC, 'both took a mapping 0.1 under the earlier rule')
  // before the start: C's is delivered again, and its answer is due
  let t = T1 + 1000
  const early = await C.holder.receive(mC.envelope, t)
  assert.deepEqual([early.disposition, early.outbound.length], ['duplicate-known', 1])
  const earlyAck = (await C.store.read()).state.effects[mC.digest].ack
  assert.deepEqual(earlyAck.due, [{ n: earlyAck.answers }])
  for (const p of w.both) await upgradeOver(p, t += 1000)
  const views = {}
  for (const [p, m] of [[C, mC], [A, mA]]) {
    await p.h.resume(t += 1000)
    views[p.name] = acksOf(await p.h.pendingTransport(t))
    const before = await p.store.read()
    const got = await p.h.receive(m.envelope, t += 1000)
    assert.deepEqual(got, { disposition: 'failed', reason: 'unknown-type', stage: 6, digest: m.digest }, `${p.name}: refused as a fresh one`)
    const after = await p.store.read()
    assert.equal(after.version, before.version, 'nothing committed')
    assert.deepEqual(acksOf(await p.h.pendingTransport(t)), views[p.name], 'what was earned before is still with the transport')
  }
  assert.equal(views.C.filter(([d, n]) => d === (early.outbound[0].digest) && n !== null).length, 1, 'the answer due before the start is with the transport')
  const ackA = (await A.store.read()).state.effects[mA.digest].ack.digest
  assert.ok(views.A.some(([d, n]) => d === ackA && n === null) && views.A.every(([, n]) => n === null), 'the acknowledgement A earned for the mapping is with the transport; A owes no answer, and none became due')
  assert.equal((await A.store.read()).state.effects[mA.digest].ack.due, undefined)
  // opened anew
  const again = await createHolder({ store: C.store, keys: C.keys }, { modules: [continuityTestModule], invariants: true })
  await again.resume(t += 1000)
  assert.deepEqual(acksOf(await again.pendingTransport(t)), views.C, 'and after the holder is opened anew')
  assert.equal((await again.receive(mC.envelope, t += 1000)).reason, 'unknown-type')
  // an acknowledgement delivered again: known, as before
  const known = await again.receive(ackC.envelope, t += 1000)
  assert.deepEqual([known.disposition, known.outbound], ['duplicate-known', []])
})

/** They met again and every acknowledgement of that meeting was lost: the mappings 0.1 stand unanswered in the
 *  outbox and their duties stand. The lost acknowledgements come back with the world. */
async function unanswered (tag) {
  const w = await world(tag)
  await w.meet('x', T1)
  const lost = []
  await w.pump(T1, (o) => { if (o.type === ACK) lost.push(o); return o.type === ACK })
  return { ...w, lost }
}

/** The start of `P` is pending, written into the store with everything of the earlier rule left as it stands.
 *  No act leaves such a state: `recognition.pend` ends the duties and the documents of the mapping 0.1 in its own
 *  commit (test/recognition-pending.test.mjs). These cases hold what the handlers of the earlier rule do should
 *  one be found on it all the same; what the outbox does with a document nobody ended is not promised here. */
async function pendOver (P) {
  const { state: s, version } = await P.store.read()
  assert.equal((await P.store.commit(version, { ...s, recognition: { phase: 'pending' } })).ok, true)
  return Object.assign(P, { h: await createHolder({ store: P.store, keys: P.keys, entropy: P.entropy }, { modules: [continuityTestModule], invariants: true }) })
}

for (const [how, over] of [['that keeps the register', upgradeOver], ['whose start is pending', pendOver]]) {
test(`recognition-chain: the duty of a mapping 0.1 at a holder ${how} — it ends at the next resume and nothing of the earlier rule goes out: no new mapping 0.1 is issued, and what the outbox still holds is tried again as any document is; the commit is one the rules take. Without the register the same duty stands`, { timeout: 120_000 }, async () => {
  const w = await unanswered('old-duty')
  let t = T1 + 1000
  const owing = []
  for (const p of w.both) if (mappingDuties((await p.store.read()).state).length) owing.push(p)
  assert.ok(owing.length > 0, 'a mapping duty of the earlier rule stands')
  const P = owing[0], Q = w.both.find((p) => p !== P)
  await over(Q, t += 1000)
  await over(P, t)
  // an entropy port that fails for whatever the preparation of a mapping 0.1 draws (told by the caller: the
  // probe and the register's own mapping draw under the same purposes): nothing is drawn there, and the resume
  // does not fail
  let drawn = 0
  const real = fixedEntropy('old-duty/after')
  const unless = (f) => (...a) => { if (new Error().stack.includes('prepareMappingWork')) { drawn++; throw new Error('entropy drawn for a mapping 0.1') } return f(...a) }
  P.h = await createHolder({ store: P.store, keys: P.keys, entropy: { bytes: unless(real.bytes), id: unless(real.id) } }, { modules: [continuityTestModule], invariants: true })
  const s0 = (await P.store.read()).state
  assert.ok(mappingDuties(s0).length > 0, 'the duty is still there when the register begins')
  const had = Object.keys(s0.outbox)
  const open1 = had.filter((d) => s0.outbox[d].type === MAPPING_1 && !['delivered', 'failed'].includes(s0.outbox[d].history.at(-1).status))
  const out = (await P.h.resume(t += 30 * 60_000)).outbound
  assert.equal(drawn, 0, 'nothing was prepared for the mapping 0.1')
  // (with the register: what the outbox still holds is tried again as any document is, the stored envelope)
  if (over === upgradeOver) assert.deepEqual(out.filter((o) => o.type === MAPPING_1).map((o) => [o.digest, JSON.stringify(o.envelope)]).sort(), open1.map((d) => [d, JSON.stringify(s0.outbox[d].envelope)]).sort(), 'the outbox hands its own mapping out again, the stored envelope')
  assert.ok(open1.length > 0)
  // (nothing new is issued)
  assert.deepEqual(out.filter((o) => o.type === MAPPING_1 && !had.includes(o.digest)), [], 'no new mapping 0.1 goes out')
  const s = (await P.store.read()).state
  assert.deepEqual(Object.keys(s.outbox).filter((d) => !had.includes(d) && s.outbox[d].type === MAPPING_1), [])
  assert.deepEqual([mappingDuties(s), stateViolations(s)], [[], []], 'the duty ended')
  // the control: the same state without the register
  const c = await unanswered('old-duty')
  const cp = c.both.find((p) => p.name === P.name)
  await cp.holder.resume(T1 + 2000 + 30 * 60_000)
  assert.ok(mappingDuties((await cp.store.read()).state).length > 0, 'under the earlier rule it stands')
})

test(`recognition-chain: the acknowledgement of a mapping 0.1 at a holder ${how} — the delivery is completed and nothing else: the issuance of no tuple changes, none is aligned, and the duty of the earlier rule stays as it was; without the register the same acknowledgement, alone, aligns the tuple`, { timeout: 120_000 }, async () => {
  const alignedOf = (s) => tuplesOf(s).filter((q) => q.continuityOut.aligned).map((q) => q.ownPairLabel)
  const open1 = (s) => Object.keys(s.outbox).filter((d) => s.outbox[d].type === MAPPING_1 && s.outbox[d].history.at(-1).status !== 'delivered')
  // the earlier rule: the first lost acknowledgement that aligns a tuple, and whose it is (the worlds of one tag are the same, byte for byte)
  const c = await unanswered('old-ack')
  let hit = null
  for (const [k, o] of c.lost.entries()) {
    const p = c.owner(o.envelope.rkid)
    const b = (await p.store.read()).state
    await p.holder.receive(o.envelope, T1 + 5000)
    const a = (await p.store.read()).state
    if (alignedOf(a).length > alignedOf(b).length) { hit = { k, who: p.name }; break }
  }
  assert.ok(hit !== null, 'under the earlier rule an acknowledgement aligns a tuple')
  // that acknowledgement alone, without the register
  const c2 = await unanswered('old-ack')
  const cp = c2.both.find((p) => p.name === hit.who)
  const cb = (await cp.store.read()).state
  assert.equal((await cp.holder.receive(c2.lost[hit.k].envelope, T1 + 5000)).disposition, 'unique')
  const ca = (await cp.store.read()).state
  const ref = open1(cb).filter((d) => !open1(ca).includes(d))
  assert.deepEqual([ref.length, alignedOf(ca).length - alignedOf(cb).length], [1, 1], 'alone it completes one mapping 0.1 and aligns its tuple')
  // and with the register
  const w = await unanswered('old-ack')
  let t = T1 + 1000
  for (const p of w.both) await over(p, t += 1000)
  const P = w.both.find((p) => p.name === hit.who)
  const b = (await P.store.read()).state
  assert.equal(JSON.stringify(w.lost[hit.k].envelope), JSON.stringify(c2.lost[hit.k].envelope), 'the same acknowledgement')
  assert.equal((await P.h.receive(w.lost[hit.k].envelope, t += 1000)).disposition, 'unique')
  const a = (await P.store.read()).state
  assert.deepEqual(open1(b).filter((d) => !open1(a).includes(d)), ref, 'the delivery of that mapping is completed')
  const out = (s) => JSON.stringify(tuplesOf(s).map((q) => [q.ownPairLabel, q.continuityOut]))
  assert.deepEqual([out(a), mappingDuties(a), stateViolations(a)], [out(b), mappingDuties(b), []], 'and nothing else: no issuance changed, no tuple aligned, the duty of the earlier rule as it was')
})

test(`recognition-chain: a mapping 0.1 that fails at a holder ${how} is not sent again — past the horizon the documents in the outbox fail and no duty of the earlier rule is opened for them`, { timeout: 120_000 }, async () => {
  const WEEK = 8 * DAY
  const failedMaps = (s) => Object.values(s.outbox).filter((it) => it.type === MAPPING_1 && it.history.at(-1).status === 'failed').length
  const w = await unanswered('old-failed')
  let t = T1 + 1000
  for (const p of w.both) await over(p, t += 1000)
  for (const p of w.both) await p.h.resume(t += 30 * 60_000)
  for (const p of w.both) assert.deepEqual(mappingDuties((await p.store.read()).state), [])
  let failed = 0
  for (const p of w.both) {
    const s0 = (await p.store.read()).state
    const open1 = Object.keys(s0.outbox).filter((d) => s0.outbox[d].type === MAPPING_1 && !['delivered', 'failed'].includes(s0.outbox[d].history.at(-1).status))
    const out = (await p.h.resume(t + WEEK)).outbound
    const s = (await p.store.read()).state
    assert.deepEqual([open1.map((d) => s.outbox[d].history.at(-1).status), out.filter((o) => o.type === MAPPING_1)], [open1.map(() => 'failed'), []], `${p.name}: every mapping 0.1 that was open failed, and none went out`)
    failed += failedMaps(s)
    assert.deepEqual([mappingDuties(s), stateViolations(s)], [[], []], `${p.name}: no duty of the earlier rule`)
  }
  assert.ok(failed > 0, 'mappings 0.1 failed at the horizon')
})
}
