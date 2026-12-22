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
import { candidatesOf } from '../dist/trust/state.js'
import { T0, settle, person, scanned, opts } from './holder-fixture.mjs'

const DAY = 86_400_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'

async function holder (fill, store = new InMemoryStore(), modules = [continuityTestModule]) {
  const p = await person(fill, { modules, store })
  if ((await p.read()).recognition.phase !== 'active') assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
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

test('recognition-release: two holders united and acknowledged — one term after the pair ended, and not a millisecond before, the tick makes the key of the tuple that no longer leads a tombstone, counts the tuple as gone and drops the probe it kept, in one commit; a caller that follows the times the holder names comes to that tick; the contact stays one and the two keep writing to each other', { timeout: 60_000 }, async () => {
  const seen = []
  const watch = { name: 'watch', released: (state, rkids) => { seen.push([...rkids]); assert.ok(Object.isFrozen(rkids)); return state } }
  let { A, B, encs, t } = await met(0x91, 0x92, 2, () => true, [continuityTestModule, watch])
  const s0 = await A.read()
  assert.deepEqual([pictures(s0), Object.values(s0.recognition.register.pairs).map((r) => r.closed?.why)], [[2], ['acknowledged']])
  const off = encs.find((e) => !keyOf(s0, e.a).leads).a, lead = encs.find((e) => keyOf(s0, e.a).leads).a
  const at = until(s0)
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
  assert.deepEqual([dropped(s0, let_, 'tick'), dropped(s0, let_, 'resume'), dropped(fallen, let_, 'tick'), dropped(s0, { ...let_, recognition: s0.recognition }, 'tick')], [0, 1, 1, 1], 'only the tick that makes the key a tombstone and counts the tuple as gone lets the probe go early')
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
  assert.deepEqual(candidatesOf(s1, tuplesOfState(s1).find((q) => q.ownPairLabel === off)), candidatesOf(s0, tuplesOfState(s0).find((q) => q.ownPairLabel === off)), 'its candidates stay as opened')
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

test('recognition-release: what a module\'s released may not do — replacing the addresses or the effect cache is refused by the engine, writing into either in place fails, and the tick commits nothing', { timeout: 120_000 }, async () => {
  const hooks = [
    [(state) => ({ ...state, addresses: { ...state.addresses } }), /released wrote the addresses or the effect cache/],
    [(state) => ({ ...state, effects: { ...state.effects } }), /released wrote the addresses or the effect cache/],
    [(state) => { state.addresses.tombstones.push('z6LSforged'); return state }, TypeError],
    // the same object back with a member set: the state handed over is frozen
    [(state) => { state.addresses = structuredClone(state.addresses); Object.values(state.addresses.keys)[0].lastShown = 123; return state }, TypeError],
    [(state) => { state.effects = { ...state.effects }; return state }, TypeError],
    // a copy of the state with the addresses replaced
    [(state) => { const next = { ...state }; next.addresses = structuredClone(state.addresses); Object.values(next.addresses.keys)[0].lastShown = 123; return next }, /released wrote the addresses or the effect cache/],
    [(state) => { state.addresses.keys.forged = { label: 'pair/x', lastShown: 0 }; return state }, TypeError],
    [(state) => { state.effects.forged = { ack: null, expiresAt: 0 }; return state }, TypeError],
  ]
  for (const [i, [released, error]] of hooks.entries()) {
    let { A, t } = await met(0xa0 + 2 * i, 0xa1 + 2 * i, 2, () => true, [continuityTestModule, { name: 'bad', released }])
    const before = JSON.stringify([(await A.read()).addresses, Object.keys((await A.read()).effects).sort()])
    await assert.rejects(A.h.tick(t + 300 * DAY), error, `hook ${i}`)
    const s = await A.read()
    assert.equal(JSON.stringify([s.addresses, Object.keys(s.effects).sort()]), before, `hook ${i}: nothing committed`)
  }
  // two hooks in one tick: the second is refused as the first would be
  const first = { name: 'first', released: (state) => ({ ...state }) }
  const second = { name: 'second', released: (state) => ({ ...state, addresses: { ...state.addresses } }) }
  const { A, t } = await met(0xb0, 0xb1, 2, () => true, [continuityTestModule, first, second])
  await assert.rejects(A.h.tick(t + 300 * DAY), /released wrote the addresses or the effect cache/)
})

test('recognition-release: a repeat of the counterpart\'s mapping moves the time — B never gets A\'s acknowledgement and hands its mapping over again in a new document; A takes that repeat 80 days after the first, verifies and acknowledges it again: the key of the tuple that no longer leads outlives the first time it would have gone and goes one term after the repeat', { timeout: 60_000 }, async () => {
  const A = await holder(0x99), B = await holder(0x9a)
  let t = T0 + 1000
  const e1 = await scan(A, B, t += 10_000); await settle([A, B], await take(B, e1, t += 10_000), t += 10_000)
  const e2 = await scan(A, B, t += 10_000)
  const out = await take(B, e2, t += 10_000)
  const mine = new Set(Object.keys((await A.read()).addresses.keys)), held = []
  // every mapping to A is held back, and once A took the first, every acknowledgement to B is lost
  let taken = false
  const hold = { keep: (o) => { if (o.type === MAPPING_2 && mine.has(o.envelope.rkid)) { held.push(o); return false } return !(taken && o.type === ACK && !mine.has(o.envelope.rkid)) } }
  await settle([A, B], out, t += 10_000, hold)
  assert.equal((await A.h.receive(held[0].envelope, t += 1000)).disposition, 'unique')
  taken = true
  const sa = await A.read()
  const first = until(sa)
  const off = [e1.a, e2.a].find((l) => !keyOf(sa, l).leads)
  // B gives its document up and hands the mapping over again, each time in a new document; none reaches A yet
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 42 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, hold) }
  const repeat = held.filter((o) => o.digest !== held[0].digest).pop()
  assert.ok(repeat, 'B handed its mapping over again in a new document')
  const got = await A.h.receive(repeat.envelope, t += 1000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 300))
  const moved = until(await A.read())
  assert.equal(moved, t + 90 * DAY, 'the repeat was verified and acknowledged again: the time moves')
  assert.ok(first < moved)
  for (const at of [first, first + DAY, moved - 1]) { await A.h.tick(at); assert.deepEqual([keyOf(await A.read(), off).live, keyOf(await A.read(), off).gone], [true, false], `held at ${(at - first) / DAY} days after the first time`) }
  await A.h.tick(moved)
  const s1 = await A.read()
  assert.deepEqual([keyOf(s1, off).live, keyOf(s1, off).tomb, keyOf(s1, off).gone, stateViolations(s1)], [false, true, true, []], 'gone one term after the repeat')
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

test('recognition-release: a tuple that no longer leads keeps its key while a tuple of another relationship names it as a candidate — three encounters, the third opened while the first two still led; the first two unite and are acknowledged, the third stays apart: far past the term the key of the tuple that no longer leads is held, and it is not counted as gone', { timeout: 120_000 }, async () => {
  const A = await holder(0x9b), B = await holder(0x9c)
  let t = T0 + 1000
  const encs = [], held = []
  const hold = { keep: (o) => { if (o.type === MAPPING_2) { held.push(o); return false } return true } }
  for (let i = 0; i < 3; i++) {
    const e = await scan(A, B, t += 10_000)
    await settle([A, B], await take(B, e, t += 10_000), t += 10_000, hold)
    encs.push({ a: e.a, b: e.b })
  }
  // only the mappings over the first two encounters are carried, on both sides; every other mapping is lost
  const over01 = (s, side) => Object.entries(s.recognition.register.pairs).filter(([p]) => p.includes(encs[0][side]) && p.includes(encs[1][side])).flatMap(([, r]) => r.out.docs)
  const allowed = new Set([...over01(await A.read(), 'a'), ...over01(await B.read(), 'b')])
  assert.ok(allowed.size >= 2, 'a mapping over the first two encounters on each side')
  const only = { keep: (o) => o.type !== MAPPING_2 || allowed.has(o.digest) }
  await settle([A, B], held.filter((o) => allowed.has(o.digest)), t += 10_000, only)
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += 60_000, only)
  const s0 = await A.read()
  assert.deepEqual(pictures(s0), [1, 2], 'the first two are one relationship, the third apart')
  const p01 = Object.entries(s0.recognition.register.pairs).find(([p]) => p.includes(encs[0].a) && p.includes(encs[1].a))[1]
  assert.equal(p01.closed?.why, 'acknowledged')
  const off = encs.slice(0, 2).map((e) => e.a).find((l) => !keyOf(s0, l).leads)
  const third = tuplesOfState(s0).find((q) => q.ownPairLabel === encs[2].a)
  assert.ok(candidatesOf(s0, third).includes(off), 'the third tuple was opened while it led')
  await A.h.tick(t += 400 * DAY)
  const s1 = await A.read()
  assert.deepEqual([keyOf(s1, off).live, keyOf(s1, off).tomb, keyOf(s1, off).gone], [true, false, false], 'held: the third tuple names it')
  assert.deepEqual(stateViolations(s1), [])
})
