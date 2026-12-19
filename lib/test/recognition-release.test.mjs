#!/usr/bin/env node
// A holder that keeps the recognition register lets the address keys go
// that recognition no longer needs (trust-protocol#271, step 4b-3b-2): the
// tick keeps what trust/recognition-keys.ts names, and the tuple whose key
// it makes a tombstone is gone for the register in the same commit, with
// the probe it kept.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continuityTestModule, RECOGNITION_BEGIN, InMemoryStore } from '../dist/testing.js'
import { stateViolations, transitionViolations } from '../dist/internal.js'
import { withReleased } from '../dist/trust/recognition-wire.js'
import { T0, settle, person, scanned, opts } from './holder-fixture.mjs'

const DAY = 86_400_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'

async function holder (fill, store = new InMemoryStore(), modules = [continuityTestModule]) {
  const p = await person(fill, { modules, store })
  if ((await p.read()).recognition === undefined) assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
  return Object.assign(p, { fill })
}
const tuplesOfState = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
async function scan (A, B, t) {
  const was = new Set(tuplesOfState(await A.read()).map((q) => q.ownPairLabel))
  const { bundle } = await scanned(A, B, t)
  const a = tuplesOfState(await A.read()).find((q) => !was.has(q.ownPairLabel))
  return { bundle, a: a.ownPairLabel, anchorA: (await A.keys.anchorOf(a.ownPairLabel)).anchor }
}
async function take (B, enc, t) {
  const seen = new Set((await B.h.prompts()).map((p) => p.id))
  const got = await B.h.receive(enc.bundle.envelope, t)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 300))
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 1000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300))
  enc.b = tuplesOfState(await B.read()).find((q) => q.counterpartAnchor === enc.anchorA).ownPairLabel
  return [...got.outbound, ...d.outbound]
}
/** A and B after `n` encounters (A scans), everything carried unless `keep` holds it back. */
async function met (fa, fb, n, keep = () => true, modulesA) {
  const A = await holder(fa, new InMemoryStore(), modulesA), B = await holder(fb)
  let t = T0 + 1000
  const encs = []
  for (let i = 0; i < n; i++) {
    const e = await scan(A, B, t += 10_000)
    await settle([A, B], await take(B, e, t += 10_000), t += 10_000, { keep })
    encs.push({ a: e.a, b: e.b })
  }
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += 60_000, { keep })
  return { A, B, encs, t }
}
const keyOf = (s, label) => { const q = tuplesOfState(s).find((x) => x.ownPairLabel === label); return { live: Object.hasOwn(s.addresses.keys, q.rkid), tomb: s.addresses.tombstones.includes(q.rkid), gone: s.recognition.register.facts.gone.includes(label), kept: q.probeIn.kept !== null, leads: !q.deactivated } }
const contactOf = (s, label) => Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === label)).contactId

const until = (s) => Math.max(...Object.values(s.recognition.register.pairs).map((r) => Math.max(r.closed.at, r.answered ?? 0))) + 90 * DAY
const pictures = (s) => Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => r.tuples.length).sort()
async function talk (A, B, encs, t, name) {
  for (const [P, Q, side] of [[A, B, 'a'], [B, A, 'b']]) {
    const s = await P.read()
    const lead = tuplesOfState(s).find((q) => !q.deactivated).ownPairLabel
    const said = await P.h.sendMessage(contactOf(s, lead), 'hello', opts(t += 1000))
    assert.equal(said.ok, true, JSON.stringify(said).slice(0, 300))
    const got = await Q.h.receive(said.outbound[0].envelope, t += 1000)
    assert.equal(got.disposition, 'unique', `${name}: a message ${side === 'a' ? 'A to B' : 'B to A'} is taken`)
    await settle([A, B], got.outbound, t += 1000)
  }
  return t
}

test('recognition-release: two holders united and acknowledged — one term after the pair ended, and not a millisecond before, the tick makes the key of the tuple that no longer leads a tombstone, counts the tuple as gone and drops the probe it kept, in one commit; the holder names that time; the contact stays one and the two keep writing to each other', { timeout: 60_000 }, async () => {
  const seen = []
  const watch = { name: 'watch', released: (state, rkids) => { seen.push([...rkids]); assert.ok(Object.isFrozen(rkids)); return state } }
  let { A, B, encs, t } = await met(0x91, 0x92, 2, () => true, [continuityTestModule, watch])
  const s0 = await A.read()
  assert.deepEqual([pictures(s0), Object.values(s0.recognition.register.pairs).map((r) => r.closed?.why)], [[2], ['acknowledged']])
  const off = encs.find((e) => !keyOf(s0, e.a).leads).a, lead = encs.find((e) => keyOf(s0, e.a).leads).a
  // the pair ended five days later than the documents of its end were taken (written into the store): the time
  // its reason to hold the key ends is then no time the engine names for anything else
  const v = await A.store.read()
  const [pair, r0] = Object.entries(v.state.recognition.register.pairs)[0]
  const later = { ...v.state, recognition: { ...v.state.recognition, register: { ...v.state.recognition.register, pairs: { [pair]: { ...r0, closed: { ...r0.closed, at: r0.closed.at + 5 * DAY }, answered: r0.answered + 5 * DAY } } } } }
  assert.equal((await A.store.commit(v.version, later)).ok, true)
  A = await holder(A.fill, A.store, [continuityTestModule, watch])
  const at = until(await A.read())
  assert.equal(at, until(s0) + 5 * DAY)
  // the probe a tuple keeps goes with its key, also before the probe's own time: the step directly, on the state
  // in which the tuple still keeps one, and the rule of the commit that lets it (a tick that made the key a tombstone)
  const q0 = tuplesOfState(s0).find((q) => q.ownPairLabel === off)
  assert.ok(q0.probeIn.kept !== null)
  const { [q0.rkid]: _, ...keys } = s0.addresses.keys
  const fallen = { ...s0, addresses: { keys, tombstones: [...s0.addresses.tombstones, q0.rkid] } }
  const let_ = withReleased(fallen, [q0.rkid], s0.lastWhen + 1000)
  assert.deepEqual(keyOf(let_, off), { live: false, tomb: true, gone: true, kept: false, leads: false })
  assert.deepEqual(stateViolations(let_), [])
  const dropped = (before, after, kind) => transitionViolations(before, after, { kind }).filter((v) => v.detail.includes('kept probe was dropped')).length
  assert.deepEqual([dropped(s0, let_, 'tick'), dropped(s0, let_, 'resume'), dropped(fallen, let_, 'tick')], [0, 1, 1], 'only the tick that makes the key a tombstone lets the probe go early')
  assert.equal(withReleased(fallen, ['z6LSnoSuchKey'], s0.lastWhen + 1000), fallen, 'a key of no tuple of the register: the state given')
  await A.h.tick(at - 2 * DAY)
  // a caller that follows the times the holder names comes to the tick that lets the key go, at that time
  let now = at - 2 * DAY
  for (let k = 0; k < 60 && keyOf(await A.read(), off).live; k++) {
    const r = await A.h.resume(now)
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt > now, 'the holder names a later time')
    if (r.nextDueAt > at - 1 && now < at - 1) { await A.h.tick(at - 1); const k = keyOf(await A.read(), off); assert.deepEqual([k.live, k.tomb, k.gone], [true, false, false], 'a millisecond before: held') }
    now = r.nextDueAt
    await A.h.tick(now)
  }
  assert.equal(now, at, 'let go at the time the reason ended')
  const s1 = await A.read()
  assert.deepEqual([keyOf(s1, off), keyOf(s1, lead)], [{ live: false, tomb: true, gone: true, kept: false, leads: false }, { live: true, tomb: false, gone: false, kept: keyOf(s1, lead).kept, leads: true }])
  assert.deepEqual(seen, [[tuplesOfState(s1).find((q) => q.ownPairLabel === off).rkid]], 'the engine told the module once, the key it made a tombstone')
  assert.deepEqual([stateViolations(s1), pictures(s1), (await A.h.contacts()).length], [[], [2], 1])
  assert.deepEqual(tuplesOfState(s1).find((q) => q.ownPairLabel === off).candidates, tuplesOfState(s0).find((q) => q.ownPairLabel === off).candidates, 'its candidates stay as opened')
  t = await talk(A, B, encs, Math.max(t, at) + 1000, 'after the key went')
  assert.deepEqual(stateViolations(await A.read()), [])
})

test('recognition-release: a first tick after a long time away — three encounters united and acknowledged, then nothing for 300 days: one tick lets the keys of both tuples that do not lead go and counts both as gone, in one commit; one relationship, one contact, and the two keep writing', { timeout: 60_000 }, async () => {
  let { A, B, encs, t } = await met(0x93, 0x94, 3)
  const s0 = await A.read()
  assert.deepEqual([pictures(s0), Object.values(s0.recognition.register.pairs).every((r) => r.closed !== null)], [[3], true])
  await A.h.tick(t += 300 * DAY)
  const s1 = await A.read()
  const off = encs.filter((e) => !keyOf(s1, e.a).leads)
  assert.equal(off.length, 2)
  for (const e of off) assert.deepEqual(keyOf(s1, e.a), { live: false, tomb: true, gone: true, kept: false, leads: false })
  assert.deepEqual([stateViolations(s1), pictures(s1), (await A.h.contacts()).length, s1.recognition.register.facts.gone.length], [[], [3], 1, 2])
  await B.h.tick(t)
  t = await talk(A, B, encs, t, 'after both keys went')
  for (const P of [A, B]) assert.deepEqual(stateViolations(await P.read()), [])
})

test('recognition-release: what a module\'s released may not do — writing the addresses in it is refused by the engine, and the tick commits nothing', { timeout: 60_000 }, async () => {
  const bad = { name: 'bad', released: (state) => ({ ...state, addresses: { ...state.addresses } }) }
  let { A, t } = await met(0x95, 0x96, 2, () => true, [continuityTestModule, bad])
  const before = JSON.stringify((await A.read()).addresses)
  await assert.rejects(A.h.tick(t + 300 * DAY), /released wrote the addresses or the effect cache/)
  assert.equal(JSON.stringify((await A.read()).addresses), before)
})

test('recognition-release: the last acknowledgement lost — both united, A\'s mapping acknowledged, A\'s acknowledgement of B\'s mapping never reaches B: A lets the key of the tuple that no longer leads go one term after its pair ended, while B\'s pair rests unacknowledged; when B hears from A and hands its mapping over once more, A no longer takes it, nothing breaks on either side, and B\'s pair rests again', { timeout: 60_000 }, async () => {
  const A = await holder(0x97), B = await holder(0x98)
  let t = T0 + 1000
  const e1 = await scan(A, B, t += 10_000); await settle([A, B], await take(B, e1, t += 10_000), t += 10_000)
  const e2 = await scan(A, B, t += 10_000)
  const out = await take(B, e2, t += 10_000)
  const mine = new Set(Object.keys((await A.read()).addresses.keys)), held = []
  await settle([A, B], out, t += 10_000, { keep: (o) => { if (o.type === MAPPING_2 && mine.has(o.envelope.rkid)) { held.push(o); return false } return true } })
  // B's mapping reaches A, A's acknowledgement of it is lost, now and whenever B sends it again
  assert.equal((await A.h.receive(held[0].envelope, t += 1000)).disposition, 'unique')
  const lost = { keep: (o) => !(o.type === ACK && !mine.has(o.envelope.rkid)) }
  const why = (s) => Object.values(s.recognition.register.pairs).map((r) => r.closed?.why ?? null)
  assert.deepEqual([pictures(await A.read()), why(await A.read()), pictures(await B.read()), why(await B.read())], [[2], ['acknowledged'], [2], [null]])
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY, 100 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, lost) }
  const sa = await A.read(), sb = await B.read()
  assert.deepEqual([sa.recognition.register.facts.gone.length, sb.recognition.register.facts.gone.length, sb.recognition.register.rest.dormant.length], [1, 0, 1], 'A let its key go; B keeps both for the pair that rests')
  // B hears from A and hands its mapping over once more
  const lead = tuplesOfState(sa).find((q) => !q.deactivated).ownPairLabel
  const said = await A.h.sendMessage(contactOf(sa, lead), 'hello', opts(t += 1000))
  await settle([A, B], said.outbound, t += 1000, lost)
  const again = Object.values((await B.read()).outbox).filter((it) => it.type === MAPPING_2 && it.history.every((h) => h.status !== 'failed' && h.status !== 'delivered'))
  assert.equal(again.length, 1, 'B handed its mapping over again')
  const before = JSON.stringify((await A.read()).recognition)
  const got = await A.h.receive(again[0].envelope, t += 1000)
  assert.notEqual(got.disposition, 'unique', 'A no longer takes it: the key it was sent to is gone')
  assert.deepEqual(got.outbound ?? [], [], 'and acknowledges nothing')
  assert.equal(JSON.stringify((await A.read()).recognition), before)
  // B gives the document up in time and rests again; both stay as they are
  for (const dt of [10 * DAY, 100 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, lost) }
  for (const [n, P] of [['A', A], ['B', B]]) {
    const s = await P.read()
    assert.deepEqual([stateViolations(s), pictures(s), (await P.h.contacts()).length], [[], [2], 1], n)
    assert.deepEqual(Object.values(s.recognition.register.pairs).map((r) => r.out.flight), [null], `${n}: nothing under way`)
  }
  assert.deepEqual(why(await B.read()), [null], 'B\'s pair stays unacknowledged')
})
