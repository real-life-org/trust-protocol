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
import { createHolder, InfraError } from '../dist/index.js'
import { continuityTestModule } from '../dist/testing.js'
import { stateViolations, transitionViolations, decodeState, phaseOf, CODEC } from '../dist/internal.js'
import { START_RETRY_MS, START_UNREAD_MS, START_WAIT_MS } from '../dist/trust/recognition-begin.js'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, MAPPING_1, open, read, tuplesOf, nameOf, opened, begins } from './fixtures/begin-bench.mjs'
import { STARTS, startShown } from './fixtures/recognition-ends.mjs'
import { seedKeys } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { stocks, seedOf, fixedEntropy, HUB } from './delta-stock.mjs'

const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const MESSAGE = 'https://real-life.org/trust-tasks/spec/message/0.1'
const mappingDuties = (s) => Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping')
const openMappings = (s) => Object.entries(s.outbox).filter(([, it]) => it.type === MAPPING_1 && open(it)).map(([d]) => d)
const tupleOf = (s, label) => tuplesOf(s).find((q) => q.ownPairLabel === label)

/** The stock of 0.51.0 of `p` as this library reads it (the migration writes the start pending and leaves
 *  everything of the earlier rule as it stands), committed as decoded; the holder is opened over it. */
async function migratedPending (p) {
  const { state, version } = await p.store.read()
  const s = decodeState(JSON.stringify(state))
  assert.equal(phaseOf(s), 'pending')
  assert.equal((await p.store.commit(version, s)).ok, true)
  p.holder = await opened(p)
  return (await p.store.read()).state
}

test('recognition-resume: a stock written by 0.51.0 with a mapping 0.1 under way, its start pending as the migration leaves it — the first resume ends what the earlier rule left before the outbox tries anything: no mapping 0.1 goes out and none is offered for hand-over, each is ended once and announced once, its duties are gone; in the same resume the holder starts, with the register written out for the scenario, and hands its mapping 0.2 over', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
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
  // and the start as it is written out for the scenario (fixtures/recognition-ends.mjs): not read from a start
  assert.deepEqual(startShown(A, s), STARTS['flow-open'].A)
  assert.equal(r.outbound.filter((o) => o.type === MAPPING_2).length, Object.keys(STARTS['flow-open'].A.owed).length, 'the mapping it took on is handed over in this resume')
  // again: nothing more is ended, nothing announced twice
  const r2 = await A.holder.resume(at + 1000)
  assert.deepEqual(r2.events.filter((e) => e.type === 'delivery.status' && was.includes(e.digest)), [])
  assert.deepEqual((await read(A)).recognition.register.facts.tuples, s.recognition.register.facts.tuples)
})

/** A key store for `p` that fails where `fails(p)` says so, told by the caller's place in the start. */
const keysOf = (p, how) => {
  const real = p.keys
  const inStart = () => new Error().stack.includes('prepareStart')
  return {
    ...real,
    anchorOf: (...a) => { if (how() === 'throws' && inStart()) throw new Error('the key store does not answer'); return real.anchorOf(...a) },
    agree: async (...a) => ((how() === 'unread' && inStart()) || (how() === 'no mapping' && new Error().stack.includes('issuedFor')) ? { status: 'unavailable' } : real.agree(...a)),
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
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt > t && r.nextDueAt <= t + 600_000, `${round}: a time to come back for the start, ${r.nextDueAt - t} ms on`)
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
  // a second reader of the state as it stood: a copy of it begins with a key store that answers, and the bench
  // reads the start with the keys itself (the names of the kept probes, the mappings taken on, the probes to send
  // once more; test/fixtures/begin-bench.mjs) and holds it against the start as it is written out
  const copy = new (await import('../dist/testing.js')).InMemoryStore()
  assert.equal((await copy.commit(null, before)).ok, true)
  const twin = { ...A, store: copy, keys: A.keys }
  await begins(twin, t, 'the copy', STARTS['flow-open'].A)
  assert.deepEqual(startShown(A, s), STARTS['flow-open'].A, 'the start as it is written out for the scenario')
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

test('recognition-resume: a key that does not answer for a mapping the start takes on leaves the start pending, and is told from a hit that is not there — the probe kept on x names P and can be read; the key of P, the other end of the pair, does not answer: no start with a register that holds no pair and hands no mapping over. The holder waits and names a day; with that one key back the next resume starts with the pair and hands its mapping 0.2 over, as a holder whose keys all answered does at once', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  let t = T1 + HOUR
  const s0 = await migratedPending(A)
  const p = tupleOf(s0, A.sides.P.label), x = tupleOf(s0, A.sides.x.label)
  assert.deepEqual([p.probeIn.kept === null, x.probeIn.kept === null], [true, false], 'the probe is kept on x; P keeps none')
  let answers = false
  const asked = []
  const keys = { ...A.keys, agree: async (rkid, ...a) => { if (new Error().stack.includes('prepareStart')) asked.push(rkid); return !answers && rkid === p.rkid ? { status: 'unavailable' } : A.keys.agree(rkid, ...a) } }
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const r1 = await A.holder.resume(t += 1000)
  const s1 = await read(A)
  assert.ok(asked.includes(p.rkid), 'the start asked for the key of P')
  assert.deepEqual([phaseOf(s1), r1.outbound.filter((o) => o.type === MAPPING_2), stateViolations(s1)], ['pending', [], []], 'no start without the mapping it is to take on')
  assert.ok(r1.nextDueAt !== undefined && r1.nextDueAt > t && r1.nextDueAt <= t + START_UNREAD_MS, 'a time to come back')
  // again, still without the key: still waiting, nothing half done
  await A.holder.resume(t += 1000)
  assert.equal(phaseOf(await read(A)), 'pending')
  // that one key answers again
  answers = true
  const r2 = await A.holder.resume(t += 1000)
  const s2 = await read(A)
  const f = s2.recognition.register.facts
  assert.deepEqual([phaseOf(s2), Object.keys(s2.recognition.register.pairs).length, Object.keys(f.owed).length, r2.outbound.filter((o) => o.type === MAPPING_2).length, stateViolations(s2)], ['active', 1, 1, 1, []], 'one pair taken on, its mapping handed over')
  assert.deepEqual(startShown(A, s2), STARTS['flow-open'].A, 'the start as it is written out for the scenario')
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
  assert.deepEqual(startShown(two.A, s), STARTS['flow-open'].A, 'the start as it is written out for the scenario')
  // the store moves between the preparation and the commit of the start
  const moved = (await SCENARIOS['chain-of-three']()).w
  const { A } = moved
  await migratedPending(A)
  const d = tupleOf(await read(A), A.sides.D.label)
  let once = false
  const real = A.keys
  const other = await createHolder({ store: A.store, keys: real }, { modules: [continuityTestModule] })
  // (the last key the start asks for: after it the preparation is done; then the other holder removes the contact)
  const keys = { ...real, anchorOf: async (...a) => { const forStart = new Error().stack.includes('prepareStart'); const out = await real.anchorOf(...a); if (!once && forStart) { once = true; assert.equal((await other.act('trust.depart', { contactId: 'D' }, t + 500, { actId: 'moved-depart' })).ok, true) } return out } }
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  await A.holder.resume(t += 1000)
  const sm = await read(A)
  assert.deepEqual([phaseOf(sm), stateViolations(sm), once], ['active', [], true])
  const f = sm.recognition.register.facts
  assert.equal(f.tuples.includes(d.ownPairLabel), false, 'the tuple that left is not in the register')
  assert.ok(!Object.hasOwn(sm.recognition.anchors, d.ownPairLabel) && Object.values(f.candidates).every((l) => !l.includes(d.ownPairLabel)) && Object.values(f.probes).every((l) => !l.includes(d.ownPairLabel)), 'nor anything prepared on the state before')
  assert.deepEqual(f.tuples.map((l) => nameOf(A, l)).sort(), ['P', 'x', 'y'])
})

test('recognition-resume: no mapping 0.1 is offered for hand-over on a state whose start is pending, also before it is settled — an engine of this library resumed over the stock: settled and started. A holder of 0.51.0 over the same store writes its stock back, with the mapping 0.1 under way and nothing settled: the engine, still resumed, offers the other documents and no mapping 0.1; an engine opened over it says not-resumed until it has resumed, and settles then', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  let t = T1 + HOUR
  const stock = (await A.store.read()).state
  const was = openMappings(stock)
  assert.ok(was.length > 0, 'the stock has a mapping 0.1 under way')
  const running = await opened(A)
  await running.resume(t += 1000)
  assert.equal(phaseOf(await read(A)), 'active')
  // the stock of 0.51.0, written again over the same store
  assert.equal((await A.store.commit((await A.store.read()).version, stock)).ok, true)
  const s = decodeState(JSON.stringify((await A.store.read()).state))
  assert.deepEqual([phaseOf(s), openMappings(s)], ['pending', was], 'pending, and the mapping 0.1 under way again')
  const view = await running.pendingTransport(t += 1000)
  assert.ok(view.ok && view.entries.length > 0, 'the transport is open and offers documents')
  assert.deepEqual(view.entries.filter((e) => e.type === MAPPING_1 || was.includes(e.digest)), [], 'no mapping 0.1 is offered')
  const fresh = await opened(A)
  assert.deepEqual(await fresh.pendingTransport(t), { ok: false, code: 'not-resumed' })
  await fresh.resume(t += 1000)
  const after = await read(A)
  assert.deepEqual([phaseOf(after), openMappings(after), (await fresh.pendingTransport(t)).entries.filter((e) => e.type === MAPPING_1)], ['active', [], []])
})

/** Runs `start()` under mocked timers. The clock moves a second at a time, and only while `waiting()` says the
 *  start waits for a port: what the machine needs for the work between two answers is not counted, so a loaded
 *  machine does not run the start's time out. Ends when the promise settles either way: its value with the time
 *  waited, or its rejection thrown on. The timers are put back in any case. */
async function driven (tc, start, waiting) {
  tc.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let settled = null, waited = 0
    start().then((result) => { settled = { result } }, (error) => { settled = { error } })
    while (settled === null) {
      for (let k = 0; k < 20; k++) await new Promise((resolve) => setImmediate(resolve))
      if (settled === null && waiting()) { tc.mock.timers.tick(1_000); waited += 1_000 }
    }
    if ('error' in settled) throw settled.error
    return { result: settled.result, waited }
  } finally {
    tc.mock.timers.reset()
  }
}

test('recognition-resume: a key store that answers slowly does not leave the start pending — every call of the start is answered after six tenths of START_WAIT_MS, so the start takes longer than that time as a whole: it is made in the one resume, since the time is for one answer and not for the attempt', async (tc) => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  let t = T1 + HOUR
  await migratedPending(A)
  let asked = 0, open = 0
  const slow = (f) => (...a) => {
    if (!new Error().stack.includes('prepareStart')) return f(...a)
    asked++
    open++
    return new Promise((resolve) => { setTimeout(() => { open--; resolve(f(...a)) }, 6_000) })
  }
  assert.equal(START_WAIT_MS, 10_000)
  const keys = { ...A.keys, anchorOf: slow((...a) => A.keys.anchorOf(...a)), agree: slow((...a) => A.keys.agree(...a)) }
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const { waited } = await driven(tc, () => A.holder.resume(t += 2 * HOUR), () => open > 0)
  assert.ok(asked >= 2 && waited > 10_000, `the start asked ${asked} times and took ${waited} ms`)
  assert.equal(phaseOf(await read(A)), 'active')
})

test('recognition-resume: WebCrypto fails once in a start that has waited for the key store — two answers of the key store take six tenths of START_WAIT_MS each, then an operation of WebCrypto fails (OperationError): the resume succeeds, the message due goes out, the start stays pending with ten minutes named, and the next resume makes it; a fault of the same call (TypeError) fails the resume', { timeout: 120_000 }, async (tc) => {
  for (const fault of ['OperationError', 'TypeError']) {
    const { w } = await SCENARIOS['chain-closed']()
    const { A } = w
    let t = T1 + HOUR
    await migratedPending(A)
    let asked = 0, open = 0, failed = 0
    const slow = (f) => (...a) => {
      if (!new Error().stack.includes('prepareStart')) return f(...a)
      asked++
      open++
      return new Promise((resolve) => { setTimeout(() => { open--; resolve(f(...a)) }, 6_000) })
    }
    const keys = { ...A.keys, anchorOf: slow((...a) => A.keys.anchorOf(...a)), agree: (...a) => A.keys.agree(...a) }
    // WebCrypto as the holder is handed it: `importKey` fails once, in the start, after the key store answered twice
    const real = globalThis.crypto.subtle
    const subtle = {}
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(real))) if (typeof real[name] === 'function') subtle[name] = (...a) => real[name](...a)
    subtle.importKey = (...a) => {
      if (failed > 0 || asked < 2 || !new Error().stack.includes('prepareStart')) return real.importKey(...a)
      failed++
      return Promise.reject(fault === 'TypeError' ? new TypeError('a fault of the caller') : new DOMException('the operation failed', 'OperationError'))
    }
    const crypto = { subtle, getRandomValues: (x) => globalThis.crypto.getRandomValues(x), randomUUID: () => globalThis.crypto.randomUUID() }
    const reopen = async () => { A.holder = await createHolder({ store: A.store, keys, crypto }, { modules: [continuityTestModule], invariants: true }) }
    await reopen()
    const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'while the start waits', { when: t += 1000, actId: 'resume-msg-3' })
    assert.equal(said.ok, true)
    if (fault === 'TypeError') {
      await assert.rejects(driven(tc, () => A.holder.resume(t += 2 * HOUR), () => open > 0), /a fault of the caller/)
      assert.equal(failed, 1)
      continue
    }
    const at = t += 2 * HOUR
    const { result: r, waited } = await driven(tc, () => A.holder.resume(at), () => open > 0)
    assert.deepEqual([failed, asked >= 2, waited > 10_000], [1, true, true], `the start asked ${asked} times and took ${waited} ms`)
    assert.equal(phaseOf(await read(A)), 'pending')
    assert.ok(r.outbound.some((o) => o.digest === said.outbound[0].digest), 'the message goes out')
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt > at && r.nextDueAt <= at + 600_000)
    await driven(tc, () => A.holder.resume(t += 2 * HOUR), () => open > 0)
    assert.equal(phaseOf(await read(A)), 'active', 'the next resume makes the start')
  }
})

test('recognition-resume: a crypto provider that carries two MACs at a time does not keep the start from being made — a stock of eight contacts, its start pending; while two HMAC operations are open the provider refuses a third (OperationError, which leaves a start pending): the first resume makes the start, and nothing was refused, since the start never has more than one MAC open', async () => {
  let stock = null
  for await (const s of stocks([8])) stock = s
  const store = new InMemoryStore()
  assert.equal((await store.commit((await store.read()).version, { ...stock.hub, recognition: { phase: 'pending' } })).ok, true)
  const real = globalThis.crypto.subtle
  const subtle = {}
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(real))) if (typeof real[name] === 'function') subtle[name] = (...a) => real[name](...a)
  let open = 0, most = 0, refused = 0
  subtle.sign = (alg, ...a) => {
    if ((alg?.name ?? alg) !== 'HMAC') return real.sign(alg, ...a)
    if (open >= 2) { refused++; return Promise.reject(new DOMException('too many operations', 'OperationError')) }
    most = Math.max(most, ++open)
    return real.sign(alg, ...a).finally(() => { open-- })
  }
  const crypto = { subtle, getRandomValues: (x) => globalThis.crypto.getRandomValues(x), randomUUID: () => globalThis.crypto.randomUUID() }
  const holder = await createHolder({ store, keys: seedKeys(seedOf(HUB)), entropy: fixedEntropy('limited-provider'), crypto })
  await holder.resume(stock.when + 60_000)
  const s = (await holder.snapshot()).state
  assert.deepEqual([phaseOf(s), refused, most, stateViolations(s)], ['active', 0, 1, []])
})

test('recognition-resume: a key store that never answers does not hold the resume up, and an attempt that was given up asks for nothing more — its answer to the start never comes: after the time the start gives it (START_WAIT_MS) the resume goes on without the start, the message due goes out, the transport is open and the holder waits, with a time to come back. The answer that was outstanding comes after all: the attempt it belonged to asks its key store nothing further. The next resume starts, on its own questions', { timeout: 120_000 }, async (tc) => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  let t = T1 + HOUR
  await migratedPending(A)
  let asked = 0, hangs = true
  const held = []
  const keys = {
    ...A.keys,
    anchorOf: (...a) => { if (new Error().stack.includes('prepareStart')) { asked++; if (hangs) return new Promise((resolve) => { held.push(() => resolve(A.keys.anchorOf(...a))) }) } return A.keys.anchorOf(...a) },
    agree: (...a) => { if (new Error().stack.includes('prepareStart')) asked++; return A.keys.agree(...a) },
  }
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'while the key store hangs', { when: t += 1000, actId: 'hang-msg' })
  tc.mock.timers.enable({ apis: ['setTimeout'] })
  let done = null
  const running = A.holder.resume(t += 2 * HOUR).then((r) => { done = r })
  for (let i = 0; i < 200 && asked === 0; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(asked > 0 && done === null, 'the start asked the key store and waits')
  tc.mock.timers.tick(START_WAIT_MS - 1)
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(done, null, 'a millisecond before the time: still waiting')
  tc.mock.timers.tick(1)
  await running
  tc.mock.timers.reset()
  assert.ok(done.outbound.some((o) => o.digest === said.outbound[0].digest), 'the message goes out')
  assert.ok(done.nextDueAt !== undefined && done.nextDueAt > t && done.nextDueAt <= t + 600_000)
  assert.deepEqual([phaseOf(await read(A)), (await A.holder.pendingTransport(t)).ok], ['pending', true])
  // the answer that was outstanding arrives now: the attempt is over, and nothing more is asked for it
  const before = asked
  assert.equal(held.length, 1, 'one call of the attempt was outstanding')
  held[0]()
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(asked, before, 'the attempt that was given up asks its key store nothing more')
  assert.equal(phaseOf(await read(A)), 'pending')
  // a fresh resume, with a key store that answers, starts
  hangs = false
  await A.holder.resume(t += 1000)
  assert.ok(asked > before, 'the new attempt asks for itself')
  assert.deepEqual([phaseOf(await read(A)), stateViolations(await read(A))], ['active', []])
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
  const begun = await read(A)
  assert.equal(phaseOf(begun), 'active')
  const op = { kind: 'act', command: 'recognition.settle', human: false, events: [] }
  const said2 = (b, a) => transitionViolations(b, a, op).map((v) => v.detail)
  const has = (list, part) => assert.ok(list.some((x) => x.includes(part)), `${part} in ${JSON.stringify(list)}`)
  const ended = (it, at) => { const { nextAttemptAt: _, ...rest } = it; return { ...rest, history: [...it.history, { status: 'failed', at, reason: 'task-expired' }] } }
  // the settling itself, as the rules see it: the mapping duties gone (one not due yet among them), the mappings ended
  const duties = Object.fromEntries(Object.entries(before.duties).filter(([, d]) => !(d.kind === 'continuity' && d.step === 'mapping')))
  const outbox = Object.fromEntries(Object.entries(before.outbox).map(([d, it]) => [d, it.type === MAPPING_1 && open(it) ? ended(it, t + 1) : it]))
  const settled = { ...before, duties, outbox, commitSeq: String(BigInt(before.commitSeq) + 1n), lastWhen: t + 1 }
  const notDue = { ...before, duties: Object.fromEntries(Object.entries(before.duties).map(([k, d]) => [k, d.kind === 'continuity' && d.step === 'mapping' ? { ...d, dueAt: t + 30 * DAY } : d])) }
  assert.ok(mappingDuties(notDue).length > 0 && openMappings(notDue).length > 0, 'a duty and a document of the mapping stand')
  assert.deepEqual(said2(notDue, settled), [], 'the settling is taken whole, also of a duty not due yet')
  // the same ending by an act that is not the settling, and on a state that keeps the register by any act
  has(transitionViolations(notDue, settled, { kind: 'act', command: 'unrelated', human: false, events: [] }).map((v) => v.detail), 'failed by the act unrelated without a rule')
  assert.ok(transitionViolations(notDue, settled, { kind: 'act', command: 'unrelated', human: false, events: [] }).some((v) => v.invariant === 'duties'), 'nor does its duty leave by another act')
  // and the settling ends nothing where no start is pending (the same two states keeping the register the holder
  // began with)
  const active = (x) => ({ ...x, recognition: begun.recognition })
  has(said2(active(notDue), active(settled)), 'failed by the act recognition.settle without a rule')
  assert.ok(transitionViolations(active(notDue), active(settled), op).some((v) => v.invariant === 'duties'))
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

test('recognition-resume: a resume in which the start cannot be made does everything else a resume does, once — the key store fails for the start; in that one resume a message reaches its horizon and is given up, announced once; another message that is due goes out again; an acknowledgement the holder earned goes out; the holder waits. The start later changes nothing of any of them', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + HOUR
  let how = 'throws'
  const keys = keysOf(A, () => how)
  await migratedPending(A)
  A.holder = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  C.holder = await opened(C)
  const to = (await A.holder.contacts())[0].id
  const old = await A.holder.sendMessage(to, 'never delivered', { when: t += 1000, actId: 'horizon-msg' })
  const m1 = old.outbound[0].digest
  const sent = t
  // near the horizon of the first (seven days): a second message, and one of C that A takes and acknowledges
  const late = await A.holder.sendMessage(to, 'still under way', { when: t = sent + 7 * DAY - 2 * HOUR, actId: 'due-msg' })
  const m2 = late.outbound[0].digest
  const fromC = await C.holder.sendMessage((await C.holder.contacts())[0].id, 'to be acknowledged', { when: t, actId: 'from-c' })
  const got = await A.holder.receive(fromC.outbound[0].envelope, t += HOUR)
  const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
  const ack = got.outbound.find((o) => o.type === ACK)
  assert.deepEqual([got.disposition, ack !== undefined], ['unique', true])
  const r = await A.holder.resume(t = sent + 7 * DAY + 1000)
  const s = await read(A)
  assert.equal(phaseOf(s), 'pending')
  assert.deepEqual([s.outbox[m1].history.at(-1).status, r.events.filter((e) => e.type === 'delivery.status' && e.digest === m1).map((e) => e.status)], ['failed', ['failed']], 'given up and announced once')
  assert.deepEqual([r.outbound.some((o) => o.digest === m1), r.outbound.some((o) => o.digest === m2), r.outbound.filter((o) => o.type === ACK).map((o) => o.digest)], [false, true, [ack.digest]], 'the message that is due and the acknowledgement go out, the one given up does not')
  assert.deepEqual(stateViolations(s), [])
  how = 'answers'
  const r2 = await A.holder.resume(t += 1000)
  assert.deepEqual([phaseOf(await read(A)), r2.events.filter((e) => e.digest === m1), (await read(A)).outbox[m2].history.at(-1).status === 'failed'], ['active', [], false])
})

test('recognition-resume: a due mapping 0.1 and a start that cannot be made — a stock of 0.51.0 with a mapping 0.1 under way and due for its retry; the key store fails for the start, and a message A wrote is due as well. In one resume every mapping 0.1 that was under way ends once, failed and announced once, none goes out, the start stays pending, and the message goes out', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  const s0 = await migratedPending(A)
  const was = openMappings(s0)
  // one mapping 0.1 under way, its retry due 30 seconds after the scenario ended
  assert.deepEqual(was.map((d) => [s0.outbox[d].history.at(-1).status, s0.outbox[d].nextAttemptAt]), [['submitted', T1 + 30_000]])
  A.holder = await createHolder({ store: A.store, keys: keysOf(A, () => 'throws') }, { modules: [continuityTestModule], invariants: true })
  const said = await A.holder.sendMessage((await A.holder.contacts())[0].id, 'due beside the mapping', { when: T1 + HOUR, actId: 'due-beside-mapping' })
  assert.equal(said.ok, true)
  const m = said.outbound[0].digest
  const at = T1 + 3 * HOUR
  assert.ok((await read(A)).outbox[m].nextAttemptAt <= at, 'the message is due at the resume')
  const r = await A.holder.resume(at)
  const s = await read(A)
  assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status' && was.includes(e.digest)).map((e) => [e.digest, e.status]), was.map((d) => [d, 'failed']), 'each mapping 0.1 ended and announced exactly once')
  assert.deepEqual(was.map((d) => [s.outbox[d].history.at(-1).status, s.outbox[d].history.at(-1).reason, s.outbox[d].history.length - s0.outbox[d].history.length, s.outbox[d].nextAttemptAt]), was.map(() => ['failed', 'task-expired', 1, undefined]))
  assert.deepEqual(r.outbound.filter((o) => o.type === MAPPING_1 || was.includes(o.digest)), [], 'no mapping 0.1 goes out')
  assert.deepEqual([phaseOf(s), mappingDuties(s), stateViolations(s)], ['pending', [], []], 'the start is still pending')
  assert.deepEqual(r.outbound.filter((o) => o.digest === m).length, 1, 'the message goes out')
  assert.ok(r.nextDueAt !== undefined && r.nextDueAt <= at + 600_000, 'a time to come back for the start')
})

test('recognition-resume: a fresh holder keeps the register before its first act — opened over an empty store, before any act and before a resume, the stored state keeps the empty register; one encounter with another fresh holder enters its tuple into the register', { timeout: 60_000 }, async () => {
  const { person, met, T0 } = await import('./holder-fixture.mjs')
  const A = await person(0x71), B = await person(0x72)
  const s0 = await A.read()
  assert.deepEqual([s0.recognition.phase, s0.recognition.register.facts.tuples, s0.recognition.anchors, stateViolations(s0)], ['active', [], {}, []])
  await met(A, B, T0)
  const s = await A.read()
  const labels = Object.values(s.relationships).flatMap((r) => r.tuples.map((q) => q.ownPairLabel))
  assert.equal(labels.length, 1, 'the encounter opened one tuple')
  assert.deepEqual([s.recognition.phase, s.recognition.register.facts.tuples, stateViolations(s)], ['active', labels, []])
})

// ── the two steps by themselves, and the engine's part ─────────────────

test('recognition-resume: the start step says when to come back, and asks nothing where no start is pending — a key store that fails: ten minutes on; a key that does not answer for a kept probe: a day on; a duty of another library in the way: no time; on a state that keeps the register no key is asked at all', { timeout: 120_000 }, async (tc) => {
  const { recognitionOpening } = await import('../dist/trust/recognition-begin.js')
  const step = recognitionOpening['recognition.start']
  const { w } = await SCENARIOS['chain-closed']()
  const { A } = w
  const when = T1 + HOUR
  const pending = await migratedPending(A)
  const ctxOf = (snapshot, keys) => ({ snapshot, keys, when, crypto: globalThis.crypto, release: (k) => ({ status: 'live', label: snapshot.addresses.keys[k].label }) })
  let how = 'answers'
  const keys = keysOf(A, () => how)
  // (the engine hands a port's failure on as an InfraError; anything else is a fault and is not taken for one)
  const failing = { ...A.keys, anchorOf: () => { throw new InfraError('key-provider', 'the key store does not answer') } }
  // ten minutes, said here and not read from the holder: a time taken from what is tested would move with it
  assert.deepEqual(await step.prepare(ctxOf(pending, failing)), { kind: 'later', again: when + 600_000 })
  assert.equal(START_RETRY_MS, 600_000)
  await assert.rejects(step.prepare(ctxOf(pending, { ...A.keys, anchorOf: () => { throw new TypeError('a fault') } })), /a fault/)
  // a key store that never answers: when the time the start gives it is over, ten minutes on as well (a branch of
  // its own; the earliest time of a whole resume would not show it, something else is due before)
  tc.mock.timers.enable({ apis: ['setTimeout'] })
  let hung = null
  const hanging = step.prepare(ctxOf(pending, { ...A.keys, anchorOf: () => new Promise(() => {}) })).then((r) => { hung = r })
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  tc.mock.timers.tick(9_999)
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(hung, null, 'a millisecond before the ten seconds: still waiting')
  tc.mock.timers.tick(1)
  await hanging
  tc.mock.timers.reset()
  assert.deepEqual(hung, { kind: 'later', again: when + 600_000 })
  how = 'unread'
  const unread = await step.prepare(ctxOf(pending, keys))
  assert.deepEqual(unread, { kind: 'later', again: when + START_UNREAD_MS })
  assert.deepEqual(step.apply(pending, { value: unread }, undefined, when), { state: pending, nextDueAt: when + START_UNREAD_MS })
  assert.deepEqual(step.apply(pending, { value: { kind: 'later', again: null } }, undefined, when), { state: pending })
  // the probes are read, and a key does not answer for the mapping over the chained pair: a day on as well
  how = 'no mapping'
  assert.deepEqual(await step.prepare(ctxOf(pending, keys)), { kind: 'later', again: when + START_UNREAD_MS })
  // a mapping the start is to take on that was not issued: the commit leaves the state pending, a day on
  how = 'answers'
  const whole = await step.prepare(ctxOf(pending, keys))
  assert.ok(whole.kind === 'ready' && whole.prep.issued.length > 0 && whole.prep.issued.every((i) => typeof i.artifact === 'string'))
  const holed = { kind: 'ready', prep: { ...whole.prep, issued: whole.prep.issued.map((i, n) => (n === 0 ? { ...i, artifact: null } : i)) } }
  assert.deepEqual(step.apply(pending, { value: holed }, undefined, when), { state: pending, nextDueAt: when + START_UNREAD_MS })
  assert.equal(phaseOf(step.apply(pending, { value: whole }, undefined, when).state), 'active')
  // a duty of another library where the start needs one: the commit leaves the state and names no time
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
  await A.holder.resume(when)
  const active = await read(A)
  assert.equal(phaseOf(active), 'active')
  assert.deepEqual(await step.prepare(ctxOf(active, never)), { kind: 'none' })
  assert.deepEqual(step.apply(active, { value: { kind: 'none' } }, undefined, when), { state: active })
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
  // whichever is registered first: a module with the command after the module with the step
  await assert.rejects(createHolder({ store: new InMemoryStore(), keys }, { modules: [mod({ 'test.cmd': steps['test.first'] }), { name: 'later', commands: { 'test.cmd': { human: false, apply: (s) => ({ state: s }) } } }] }), /duplicate opening step test\.cmd/)
  // a step writes no act into the journal and hands nothing over: the resume fails before anything is written
  for (const [what, bad] of [
    ['the journal', (state) => ({ state: { ...state, acts: { ...state.acts, forged: { actId: 'forged', commitSeq: '1', at: t, inputHash: 'x', events: [], outboundDigests: [] } } } })],
    ['a document', (state) => ({ state, outbound: [{ digest: 'uForged', envelope: {}, type: 'x', threadId: 'y', recipient: {} }] })],
  ]) {
    const store = new InMemoryStore()
    const hb = await createHolder({ store, keys }, { modules: [mod({ 'test.bad': { human: false, apply: bad } })] })
    const v0 = (await store.read()).version
    await assert.rejects(hb.resume(t), /an opening step wrote the act journal or handed something over/, what)
    assert.equal((await store.read()).version, v0, `${what}: nothing is written`)
    assert.deepEqual(await hb.replay('forged', t), { ok: false, code: 'unknown-act' })
  }
  await assert.rejects(createHolder({ store: new InMemoryStore(), keys }, { modules: [mod({ 'test.human': { human: true, apply: (s) => ({ state: s }) } })] }), /is not human/)
})
