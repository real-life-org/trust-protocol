#!/usr/bin/env node
// A holder whose start is pending settles and starts before every resume
// (trust/recognition-begin.ts `recognitionOpening`, engine
// `HolderModule.opening`; trust-protocol#271, step 4c).
//
// The promise: the start holds nothing else up, and it is whole or not at
// all. Where it cannot be made the resume succeeds, what is due goes out,
// the phase stays `pending`, and the next resume tries again on the state
// it finds. No document of the earlier rule's mapping is handed over once
// that rule has ended, also on a state that was written pending with that
// rule's work still standing (what a migration leaves).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import { createHolder } from '../dist/index.js'
import { continuityTestModule, RECOGNITION_BEGIN } from '../dist/testing.js'
import { stateViolations, transitionViolations, decodeState, phaseOf, CODEC } from '../dist/internal.js'
import { START_RETRY_MS, START_UNREAD_MS } from '../dist/trust/recognition-begin.js'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, MAPPING_1, open, read, tuplesOf, nameOf, opened } from './fixtures/begin-bench.mjs'

const OLD = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder, continuityTestModule: publishedTesting.continuityTestModule }
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const MESSAGE = 'https://real-life.org/trust-tasks/spec/message/0.1'
const mappingDuties = (s) => Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping')
const openMappings = (s) => Object.entries(s.outbox).filter(([, it]) => it.type === MAPPING_1 && open(it)).map(([d]) => d)
const tupleOf = (s, label) => tuplesOf(s).find((q) => q.ownPairLabel === label)

/** The state of `p` as this library reads it, with the start pending and everything of the earlier rule left as
 *  it stands: what a migration that writes the phase leaves. Written into the store; the holder is opened over it. */
async function migratedPending (p) {
  const { state, version } = await p.store.read()
  const s = decodeState(JSON.stringify(state))
  assert.equal(phaseOf(s), 'off')
  assert.equal((await p.store.commit(version, { ...s, recognition: { phase: 'pending' } })).ok, true)
  p.holder = await opened(p)
  return (await p.store.read()).state
}
/** What a start gave, as far as two starts can be compared (the documents it issued carry fresh ids). */
const startOf = (s) => ({
  facts: s.recognition.register.facts, pairs: Object.keys(s.recognition.register.pairs).sort(), anchors: s.recognition.anchors,
  again: Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => [d.id, d.from, d.dueAt]).sort(),
})
/** The start a holder makes at once on the same scenario, at `when` (the testing command). */
async function direct (name, libs, when) {
  const { w } = await SCENARIOS[name](libs)
  w.A.holder = await opened(w.A)
  assert.equal((await w.A.holder.act(RECOGNITION_BEGIN, {}, when)).ok, true)
  return startOf(await read(w.A))
}

for (const [what, libs] of [['written by 0.51.0', { A: OLD, C: OLD }], ['written by this library', {}]]) {
  test(`recognition-resume: a stock ${what} with a mapping 0.1 under way, its start pending as a migration leaves it — the first resume ends what the earlier rule left before the outbox tries anything: no mapping 0.1 goes out and none is offered for hand-over, each is ended once and announced once, its duties are gone; in the same resume the holder starts, with the register a start at once gives, and hands its mapping 0.2 over`, { timeout: 120_000 }, async () => {
    const { w } = await SCENARIOS['flow-open'](libs)
    const { A } = w
    const at = T1 + HOUR
    const s0 = await migratedPending(A)
    assert.equal(s0.codec, CODEC)
    const was = openMappings(s0)
    assert.ok(was.length > 0 && mappingDuties(s0).length + was.length > 0, 'the earlier rule left a mapping under way')
    const r = await A.holder.resume(at)
    assert.deepEqual(r.outbound.filter((o) => o.type === MAPPING_1), [], 'no mapping 0.1 goes out')
    const view = await A.holder.pendingTransport(at)
    assert.deepEqual([view.ok, view.entries.filter((e) => e.type === MAPPING_1)], [true, []], 'none is offered')
    const s = await read(A)
    for (const d of was) assert.deepEqual([s.outbox[d].history.at(-1).status, s.outbox[d].history.at(-1).reason, s.outbox[d].nextAttemptAt, JSON.stringify(s.outbox[d].envelope)], ['failed', 'task-expired', undefined, JSON.stringify(s0.outbox[d].envelope)], d)
    assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status' && was.includes(e.digest)).map((e) => [e.digest, e.status]).sort(), was.map((d) => [d, 'failed']).sort(), 'each announced once')
    assert.deepEqual([mappingDuties(s), phaseOf(s), stateViolations(s)], [[], 'active', []])
    assert.deepEqual(startOf(s), await direct('flow-open', libs, at), 'the start a holder makes at once')
    assert.ok(r.outbound.some((o) => o.type === MAPPING_2) || Object.keys(s.recognition.register.facts.owed).length === 0, 'what it took on is handed over in this resume')
    // again: nothing more is ended, nothing announced twice
    const r2 = await A.holder.resume(at + 1000)
    assert.deepEqual(r2.events.filter((e) => e.type === 'delivery.status' && was.includes(e.digest)), [])
    assert.deepEqual(startOf(await read(A)).facts.tuples, startOf(s).facts.tuples)
  })
}

/** A key store for `p` that fails where `fails(p)` says so, told by the caller's place in the start. */
const keysOf = (p, how) => {
  const real = p.keys
  const inStart = () => new Error().stack.includes('prepareStart')
  return {
    ...real,
    anchorOf: (...a) => { if (how() === 'throws' && inStart()) throw new Error('the key store does not answer'); return real.anchorOf(...a) },
    agree: async (...a) => (how() === 'unread' && inStart() ? { status: 'unavailable' } : real.agree(...a)),
  }
}

test('recognition-resume: the start holds nothing else up — the key store fails for the start: the resume succeeds, a message written before goes out again and is offered for hand-over, the earlier rule\'s mapping is ended all the same, the phase stays pending and the result names a time to come back; a restart changes nothing of that. With the key store answering, the next resume starts, with the register a start at once gives on the state as it then stands', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  let t = T1 + HOUR
  let how = 'throws'
  const keys = keysOf(A, () => how)
  const reopen = async () => { A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true }) }
  const s0 = await migratedPending(A)
  await reopen()
  const was = openMappings(s0)
  const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'while the start waits', { when: t += 1000, actId: 'resume-msg-1' })
  assert.equal(said.ok, true)
  for (const round of ['first', 'after a restart']) {
    if (round !== 'first') await reopen()
    const r = await A.holder.resume(t += 2 * HOUR)
    const s = await read(A)
    assert.deepEqual([phaseOf(s), openMappings(s), mappingDuties(s), stateViolations(s)], ['pending', [], [], []], round)
    assert.ok(r.outbound.some((o) => o.digest === said.outbound[0].digest), `${round}: the message goes out again`)
    assert.deepEqual(r.outbound.filter((o) => o.type === MAPPING_1 || o.type === MAPPING_2), [], round)
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt > t && r.nextDueAt <= t + START_RETRY_MS, `${round}: a time to come back for the start, ${r.nextDueAt - t} ms on`)
    assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status' && was.includes(e.digest)).length, round === 'first' ? was.length : 0, `${round}: ended and announced once`)
    const view = await A.holder.pendingTransport(t)
    assert.ok(view.ok && view.entries.some((e) => e.digest === said.outbound[0].digest) && view.entries.every((e) => e.type !== MAPPING_1), `${round}: the transport is open`)
  }
  // the key store answers: the start, on the state as it stands
  how = 'answers'
  const before = await read(A)
  const r = await A.holder.resume(t += HOUR)
  const s = await read(A)
  assert.deepEqual([phaseOf(s), stateViolations(s)], ['active', []])
  assert.deepEqual([s.relationships, s.contacts], [before.relationships, before.contacts], 'nothing moved by the start')
  // (a second reader of the same state: the testing command on a copy of the store as it stood)
  const copy = new (await import('../dist/testing.js')).InMemoryStore()
  assert.equal((await copy.commit(null, before)).ok, true)
  const twin = await createHolder({ store: copy, keys: A.keys }, { modules: [continuityTestModule], invariants: true })
  // (the copy is pending too: its own resume starts it, at the same time)
  await twin.resume(t)
  assert.deepEqual(startOf(s), startOf((await copy.read()).state))
  assert.ok(r.outbound.some((o) => o.type === MAPPING_2), 'and its mapping 0.2 goes out')
})

test('recognition-resume: a key that does not answer for a kept probe leaves the start pending, whole or not at all — the probe is not counted as read with no names: the holder stays pending, keeps the probe and every key, and names a day to come back; once the key answers the start reads the probe', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  let t = T1 + HOUR
  let how = 'unread'
  const keys = keysOf(A, () => how)
  await migratedPending(A)
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const kept = tuplesOf(await read(A)).filter((q) => q.probeIn.kept !== null).map((q) => q.ownPairLabel)
  assert.ok(kept.length > 0, 'a probe is kept')
  const r = await A.holder.resume(t += 1000)
  const s = await read(A)
  assert.deepEqual([phaseOf(s), tuplesOf(s).filter((q) => q.probeIn.kept !== null).map((q) => q.ownPairLabel), stateViolations(s)], ['pending', kept, []])
  assert.ok(r.nextDueAt !== undefined && r.nextDueAt <= t + START_UNREAD_MS && r.nextDueAt > t)
  await A.holder.tick(t += 100 * DAY)
  assert.deepEqual(tuplesOf(await read(A)).filter((q) => q.probeIn.kept !== null).map((q) => q.ownPairLabel), kept, 'a hundred days on the probe is still kept')
  how = 'answers'
  await A.holder.resume(t += 1000)
  const f = (await read(A)).recognition.register.facts
  assert.deepEqual([phaseOf(await read(A)), Object.keys(f.probes).sort()], ['active', [...kept].sort()], 'the start names the probes it read')
})

test('recognition-resume: a duty of another library where the start needs one leaves the start pending and names no time — under the id of the probe that is to go out once more stands a duty of a version this library does not know: the resume succeeds, the duty is as it was, the holder waits; once that duty is gone the next resume starts', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['probe-open']()
  const { A } = w
  let t = T1 + HOUR
  const s0 = await migratedPending(A)
  const head = Object.values(s0.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === A.sides.x.label)).activeHead
  const id = `continuity:probe:${head}`
  const foreign = { kind: 'continuity', v: 99, id, note: 'of another library' }
  const { state, version } = await A.store.read()
  assert.equal((await A.store.commit(version, { ...state, duties: { ...state.duties, [id]: foreign } })).ok, true)
  A.holder = await createHolder({ store: A.store, keys: A.keys }, { modules: [continuityTestModule] })
  const r = await A.holder.resume(t += 1000)
  const s = await read(A)
  assert.deepEqual([phaseOf(s), s.duties[id]], ['pending', foreign], 'waiting, the foreign duty as it was')
  assert.ok(Array.isArray(r.outbound))
  const { [id]: _, ...duties } = s.duties
  assert.equal((await A.store.commit((await A.store.read()).version, { ...s, duties })).ok, true)
  A.holder = await createHolder({ store: A.store, keys: A.keys }, { modules: [continuityTestModule] })
  await A.holder.resume(t += 1000)
  assert.equal(phaseOf(await read(A)), 'active')
})

test('recognition-resume: two resumes at once, and a store that moved under the start — two resumes called together start once: one register, each probe to send once more owed once, the mappings ended once. A contact removed by another holder over the same store between the preparation of the start and its commit: the start is prepared again on the state it finds, and nothing of the contact that left is in the register', { timeout: 120_000 }, async () => {
  const two = (await SCENARIOS['flow-open']()).w
  let t = T1 + HOUR
  const s0 = await migratedPending(two.A)
  const was = openMappings(s0)
  const [r1, r2] = await Promise.all([two.A.holder.resume(t += 1000), two.A.holder.resume(t)])
  const s = await read(two.A)
  assert.deepEqual([phaseOf(s), stateViolations(s)], ['active', []])
  assert.deepEqual([...r1.events, ...r2.events].filter((e) => e.type === 'delivery.status' && was.includes(e.digest)).length, was.length, 'each mapping ended once')
  const again = Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => d.id)
  assert.equal(new Set(again).size, again.length)
  assert.deepEqual(startOf(s), await direct('flow-open', {}, t))
  // the store moves between the preparation and the commit of the start
  const moved = (await SCENARIOS['chain-of-three']()).w
  const { A } = moved
  await migratedPending(A)
  const d = tupleOf(await read(A), A.sides.D.label)
  let once = false
  const real = A.keys
  const other = await createHolder({ store: A.store, keys: real }, { modules: [continuityTestModule] })
  // (the last key the start asks for: after it the preparation is done; then the other holder removes the contact)
  const keys = { ...real, anchorOf: async (...a) => { const out = await real.anchorOf(...a); if (!once && new Error().stack.includes('prepareStart')) { once = true; assert.equal((await other.act('trust.depart', { contactId: 'D' }, t + 500, { actId: 'moved-depart' })).ok, true) } return out } }
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  await A.holder.resume(t += 1000)
  const sm = await read(A)
  assert.deepEqual([phaseOf(sm), stateViolations(sm), once], ['active', [], true])
  const f = sm.recognition.register.facts
  assert.equal(f.tuples.includes(d.ownPairLabel), false, 'the tuple that left is not in the register')
  assert.ok(!Object.hasOwn(sm.recognition.anchors, d.ownPairLabel) && Object.values(f.candidates).every((l) => !l.includes(d.ownPairLabel)) && Object.values(f.probes).every((l) => !l.includes(d.ownPairLabel)), 'nor anything prepared on the state before')
  assert.deepEqual(f.tuples.map((l) => nameOf(A, l)).sort(), ['P', 'x', 'y'])
})

test('recognition-resume: a permission to hand a mapping 0.1 over, given before the earlier rule ended, is not honoured after — the transport view offered the mapping; the rule ends in the next resume; the hand-over of that entry is refused and its start is never called', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  let t = T1 + HOUR
  A.holder = await opened(A)
  await A.holder.resume(t += 2 * HOUR)
  const view = await A.holder.pendingTransport(t)
  const entry = view.entries.find((e) => e.type === MAPPING_1)
  assert.ok(view.ok && entry, 'under the earlier rule the mapping is offered')
  await migratedPending(A)
  await A.holder.resume(t += 1000)
  let started = 0
  const yes = await A.holder.handOver(entry, t += 1000, () => { started++; return true })
  assert.deepEqual([yes, started], [false, 0])
})

test('recognition-resume: the rules of the commit hold the settling — on a state whose start is pending a duty of the earlier rule\'s mapping that is not due yet may leave and a mapping 0.1 under way may be ended; a message may not be ended by it, a duty of another library may not leave, and a start that leaves out a probe the state keeps is refused', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  const t = T1 + HOUR
  const s0 = await migratedPending(A)
  const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'not the rule\'s to end', { when: t, actId: 'settle-msg' })
  assert.equal(said.ok, true)
  const before = await read(A)
  assert.ok(mappingDuties(before).length > 0 || openMappings(before).length > 0)
  // (with the invariants on: the engine checked the settling and the start itself)
  await A.holder.resume(t + 1000)
  assert.equal(phaseOf(await read(A)), 'active')
  const op = { kind: 'act', command: 'recognition.settle', human: false, events: [] }
  const said2 = (b, a) => transitionViolations(b, a, op).map((v) => v.detail)
  const has = (list, part) => assert.ok(list.some((x) => x.includes(part)), `${part} in ${JSON.stringify(list)}`)
  const ended = (it, at) => { const { nextAttemptAt: _, ...rest } = it; return { ...rest, history: [...it.history, { status: 'failed', at, reason: 'task-expired' }] } }
  // the settling itself, as the rules see it: the mapping duties gone (one not due yet among them), the mappings ended
  const duties = Object.fromEntries(Object.entries(before.duties).filter(([, d]) => !(d.kind === 'continuity' && d.step === 'mapping')))
  const outbox = Object.fromEntries(Object.entries(before.outbox).map(([d, it]) => [d, it.type === MAPPING_1 && open(it) ? ended(it, t + 1) : it]))
  const settled = { ...before, duties, outbox, commitSeq: String(BigInt(before.commitSeq) + 1n), lastWhen: t + 1 }
  const notDue = { ...before, duties: Object.fromEntries(Object.entries(before.duties).map(([k, d]) => [k, d.kind === 'continuity' && d.step === 'mapping' ? { ...d, dueAt: t + 30 * DAY } : d])) }
  assert.deepEqual(said2(notDue, settled).filter((x) => /dut|outbox|failed by the act/.test(x)), [], 'the settling is taken, also of a duty not due yet')
  // a message ended the same way
  const m = said.outbound[0].digest
  has(said2(before, { ...settled, outbox: { ...settled.outbox, [m]: ended(before.outbox[m], t + 1) } }), `${m}: failed by the act recognition.settle without a rule`)
  // a duty of another library that leaves
  const foreign = { kind: 'continuity', v: 99, id: 'continuity:mapping:foreign', step: 'mapping' }
  assert.ok(said2({ ...before, duties: { ...before.duties, [foreign.id]: foreign } }, settled).some((x) => x.includes(foreign.id)), 'a duty of another version does not leave by it')
  // a start that leaves out a kept probe (the state the rules were asked about above started with all of them)
  const kept = (await SCENARIOS['chain-closed']()).w
  const k0 = await migratedPending(kept.A)
  await kept.A.holder.resume(t + 1000)
  const k1 = await read(kept.A)
  const named = Object.keys(k1.recognition.register.facts.probes)
  assert.ok(named.length > 0)
  const without = { ...k1, recognition: { ...k1.recognition, register: { ...k1.recognition.register, facts: { ...k1.recognition.register.facts, probes: {} } } } }
  has(transitionViolations(k0, without, { kind: 'act', command: 'recognition.start', human: false, events: [] }).map((v) => v.detail), 'the register began')
  assert.ok(s0)
})

test('recognition-resume: a message given up in the resume in which the start cannot be made is given up once — the message reaches its horizon while the key store fails for the start: the resume succeeds, the message fails and is announced once, the holder waits; the start later changes nothing of it', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  let t = T1 + HOUR
  let how = 'throws'
  const keys = keysOf(A, () => how)
  await migratedPending(A)
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'never delivered', { when: t += 1000, actId: 'horizon-msg' })
  const m = said.outbound[0].digest
  const r = await A.holder.resume(t += 30 * DAY)
  const s = await read(A)
  assert.deepEqual([phaseOf(s), s.outbox[m]?.history.at(-1).status ?? 'gone', r.events.filter((e) => e.type === 'delivery.status' && e.digest === m).map((e) => e.status)], ['pending', 'failed', ['failed']])
  how = 'answers'
  const r2 = await A.holder.resume(t += 1000)
  assert.deepEqual([phaseOf(await read(A)), r2.events.filter((e) => e.digest === m), r2.outbound.filter((o) => o.type === MESSAGE)], ['active', [], []])
})

// ── the two steps by themselves, and the engine's part ─────────────────

test('recognition-resume: the start step says when to come back, and asks nothing where no start is pending — a key store that fails: ten minutes on; a key that does not answer for a kept probe: a day on; a duty of another library in the way: no time; on a state of the earlier rule and on one that keeps the register no key is asked at all', { timeout: 120_000 }, async () => {
  const { recognitionOpening } = await import('../dist/trust/recognition-begin.js')
  const step = recognitionOpening['recognition.start']
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  const when = T1 + HOUR
  const pending = await migratedPending(A)
  const ctxOf = (snapshot, keys) => ({ snapshot, keys, when, crypto: globalThis.crypto, release: (k) => ({ status: 'live', label: snapshot.addresses.keys[k].label }) })
  let how = 'throws'
  const keys = keysOf(A, () => how)
  assert.deepEqual(await step.prepare(ctxOf(pending, keys)), { kind: 'later', again: when + START_RETRY_MS })
  how = 'unread'
  const unread = await step.prepare(ctxOf(pending, keys))
  assert.deepEqual(unread, { kind: 'later', again: when + START_UNREAD_MS })
  assert.deepEqual(step.apply(pending, { value: unread }, undefined, when), { state: pending, nextDueAt: when + START_UNREAD_MS })
  assert.deepEqual(step.apply(pending, { value: { kind: 'later', again: null } }, undefined, when), { state: pending })
  // a duty of another library where the start needs one: the commit leaves the state and names no time
  how = 'answers'
  const head = Object.values(pending.relationships).find((r) => r.tuples.length > 1).activeHead
  const probeOpen = (await SCENARIOS['probe-open']()).w
  const po = await migratedPending(probeOpen.A)
  const id = `continuity:probe:${Object.values(po.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === probeOpen.A.sides.x.label)).activeHead}`
  const blocked = { ...po, duties: { ...po.duties, [id]: { kind: 'continuity', v: 99, id } } }
  const ready = await step.prepare(ctxOf(blocked, probeOpen.A.keys))
  assert.equal(ready.kind, 'ready')
  assert.deepEqual(step.apply(blocked, { value: ready }, undefined, when), { state: blocked })
  // no start pending: nothing is asked of the key store
  const never = { anchorOf: () => { throw new Error('asked') }, agree: () => { throw new Error('asked') } }
  const off = { ...pending, recognition: { phase: 'off' } }
  assert.deepEqual(await step.prepare(ctxOf(off, never)), { kind: 'none' })
  assert.deepEqual(step.apply(off, { value: { kind: 'none' } }, undefined, when), { state: off })
  await A.holder.resume(when)
  const active = await read(A)
  assert.equal(phaseOf(active), 'active')
  assert.deepEqual(await step.prepare(ctxOf(active, never)), { kind: 'none' })
  assert.ok(head)
})

test('recognition-resume: the engine runs a module\'s opening steps before every resume, in order, each in a commit of its own — what a step ends and announces is in the resume\'s result before the resume\'s own events, the earliest time a step names is the result\'s where the resume names none earlier, a step that throws fails the resume and leaves nothing to hand over, and a step under the name of a command, or one that is human, is refused when the module is registered', { timeout: 60_000 }, async () => {
  const { InMemoryStore } = await import('../dist/testing.js')
  const { seedKeys } = await import('../dist/index.js')
  const keys = seedKeys(new Uint8Array(64).fill(7))
  const seen = []
  let fail = false
  const mod = (opening, commands = {}) => ({ name: 'opening-test', commands, opening })
  const steps = {
    'test.first': { human: false, apply: (state, _p, _i, when) => { seen.push(['first', state.commitSeq]); return { state: { ...state, profile: { ...state.profile } }, events: [{ type: 'test.first' }], nextDueAt: when + 5000 } } },
    'test.second': { human: false, prepare: async () => { if (fail) throw new Error('the step failed'); return 'prepared' }, apply: (state, p, _i, when) => { seen.push(['second', state.commitSeq, p.value]); return { state: state, nextDueAt: when + 3000 } } },
  }
  const h = await createHolder({ store: new InMemoryStore(), keys }, { modules: [mod(steps)] })
  const t = 1_800_000_000_000
  const r = await h.resume(t)
  assert.deepEqual(seen.map((x) => [x[0], x[2]]), [['first', undefined], ['second', 'prepared']], 'in order, the preparation handed to the commit')
  assert.ok(BigInt(seen[1][1]) > BigInt(seen[0][1]), 'the second step runs on the state the first committed')
  assert.deepEqual([r.events.map((e) => e.type)[0], r.nextDueAt], ['test.first', t + 3000])
  assert.equal((await h.pendingTransport(t)).ok, true)
  fail = true
  await assert.rejects(h.resume(t + 1), /the step failed/)
  assert.deepEqual(await h.pendingTransport(t + 1), { ok: false, code: 'not-resumed' })
  fail = false
  assert.ok(Array.isArray((await h.resume(t + 2)).outbound))
  await assert.rejects(createHolder({ store: new InMemoryStore(), keys }, { modules: [mod({ 'test.cmd': steps['test.first'] }, { 'test.cmd': { human: false, apply: (s) => ({ state: s }) } })] }), /duplicate opening step test\.cmd/)
  await assert.rejects(createHolder({ store: new InMemoryStore(), keys }, { modules: [mod({ 'test.human': { human: true, apply: (s) => ({ state: s }) } })] }), /is not human/)
})
