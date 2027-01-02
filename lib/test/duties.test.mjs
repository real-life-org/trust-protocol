#!/usr/bin/env node
// duties (lib Stage 2, PR 3; note §2.1 duties, §4.3 resume): resume runs
// due duties through the handlers registered by kind and version, in a
// fixed order, after the outbox; unknown versions stay and are announced;
// awaitHead waits on the module's pure condition; dueAt feeds nextDueAt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, jcs } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { T0, side, stateOf, read } from './pair-fixture.mjs'

/** nextDueAt names no delivery or duty work: none, or only the expiry work
 *  tick does, which lies at least a day out here (the timer contract) */
const noDutyWake = (t, when) => t === undefined || t - when >= 86_400_000


const KIND = 'test-duty'

/** A module that adds duties and a handler for KIND at version 1. */
const dutyModule = (log = []) => ({
  name: 'dut',
  commands: {
    'duty.add': { human: false, apply: (state, _p, input) => ({ state, duties: input.duties }) },
    'head.set': {
      human: false,
      apply: (state, _p, input) => ({ state: { ...state, relationships: { ...state.relationships, r1: { ...state.relationships.r1, heldCounterpartHead: input.head } } } }),
    },
  },
  duties: {
    [KIND]: {
      v: 1,
      async prepare (ctx, duty) { return { seen: duty.id, at: ctx.when } },
      awaitHolds: (state, duty) => state.relationships.r1.heldCounterpartHead === duty.awaitHead,
      apply (state, duty, ctx, when) {
        log.push([duty.id, ctx.prepared.value, when])
        if (duty.mode === 'not-due') return 'not-due'
        if (duty.mode === 'refuse') return { ok: false, code: 'in-flight' }
        const out = duty.mode === 'send'
          ? [{ digest: 'uDuty' + duty.id, envelope: { rkid: state.relationships.r1.tuples[0].counterpartKeyAgreement, epk: 'e', nonce: 'n', ciphertext: duty.id }, type: 'https://real-life.org/trust-tasks/spec/profile/0.1', threadId: 't-' + duty.id, recipient: { contactId: 'c1', rkid: state.relationships.r1.tuples[0].rkid, keyAgreement: state.relationships.r1.tuples[0].counterpartKeyAgreement }, ...(duty.life !== undefined ? { expiresAt: duty.life } : {}) }]
          : []
        return {
          state: { ...state, relationships: { ...state.relationships, r1: { ...state.relationships.r1, memory: { ...state.relationships.r1.memory, [duty.id]: { done: when } } } } },
          outbound: out,
          events: [{ type: 'profile.updated', contactId: null }],
        }
      },
    },
  },
})

const holder = async (log, retry) => {
  const A = await side(0x07, 0x03)
  const B = await side(0x09, 0x05)
  const store = new InMemoryStore()
  await store.commit(null, stateOf(A, B))
  return { store, h: await createHolder({ store, keys: A.keys, retry }, { modules: [dutyModule(log)] }) }
}
const duty = (id, extra = {}) => ({ kind: KIND, v: 1, id, ...extra })

test('duties: resume runs due duties in order (dueAt, id), prepared against its snapshot, and removes the fulfilled ones', async () => {
  const log = []
  const { store, h } = await holder(log)
  await h.act('duty.add', { duties: [duty('b'), duty('a', { mode: 'send' }), duty('c', { dueAt: T0 - 5 }), duty('d', { dueAt: T0 - 10 })] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log.map(([id]) => id), ['a', 'b', 'd', 'c'], 'by dueAt (absent: always due, first), then id')
  assert.deepEqual(log[0], ['a', { seen: 'a', at: T0 + 1 }, T0 + 1])
  assert.deepEqual(r.outbound.map((o) => [o.digest, o.attempt]), [['uDutya', 1]], 'a duty\'s document enters the outbox at attempt 1')
  assert.deepEqual(r.events.map((e) => e.type), ['profile.updated', 'profile.updated', 'profile.updated', 'profile.updated'])
  const s = await read(store)
  assert.deepEqual(s.duties, {})
  assert.deepEqual(Object.keys(s.relationships.r1.memory).sort(), ['a', 'b', 'c', 'd'])
  assert.equal(s.outbox.uDutya.history[0].status, 'submitted')
  assert.equal(r.nextDueAt, s.outbox.uDutya.nextAttemptAt, 'the new item is due next')
})

test('duties: a resume names the send deadline of a document it issues where that comes before its first retry: the horizon, or its sender lifetime', async () => {
  const DAY = 86_400_000
  for (const [what, life, backoff, due] of [['retry', T0 + 9000, 5000, T0 + 5001], ['lifetime', T0 + 3000, 5000, T0 + 3000], ['horizon', undefined, 2 * DAY, T0 + 1 + DAY]]) {
    const { h } = await holder([], { horizonMs: DAY, backoff: () => backoff })
    await h.act('duty.add', { duties: [duty('a', { mode: 'send', ...(life !== undefined ? { life } : {}) })] }, T0)
    const r = await h.resume(T0 + 1)
    assert.equal(r.outbound.length, 1)
    assert.equal(r.nextDueAt, due, what)
  }
})

test('duties: not-due and a refusal leave the duty; dueAt in the future waits and sets nextDueAt', async () => {
  const log = []
  const { store, h } = await holder(log)
  await h.act('duty.add', { duties: [duty('n', { mode: 'not-due' }), duty('r', { mode: 'refuse' }), duty('later', { dueAt: T0 + 5000 })] }, T0)
  const seq = (await read(store)).commitSeq
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log.map(([id]) => id), ['n', 'r'])
  assert.deepEqual(r, { outbound: [], events: [], nextDueAt: T0 + 5000 })
  const s = await read(store)
  assert.deepEqual(Object.keys(s.duties).sort(), ['later', 'n', 'r'])
  assert.equal(s.commitSeq, String(BigInt(seq) + 1n), 'only the raised lastWhen commits')
  await h.resume(T0 + 1)
  assert.equal((await read(store)).commitSeq, s.commitSeq, 'a resume with nothing done commits nothing')
  await h.resume(T0 + 5000)
  assert.equal(Object.hasOwn((await read(store)).duties, 'later'), false, 'run once due')
})

test('duties: a registered kind at an unknown version stays untouched and is announced once per resume; an unregistered kind stays silent', async () => {
  const log = []
  const { store, h } = await holder(log)
  await h.act('duty.add', { duties: [duty('v2', { v: 2 }), { kind: 'other-kind', v: 1, id: 'o' }] }, T0)
  const r1 = await h.resume(T0 + 1)
  assert.deepEqual(r1.events.map((e) => [e.type, e.dutyId, e.kind, e.v]), [['duty.unsupported', 'v2', KIND, 2]])
  const r2 = await h.resume(T0 + 2)
  assert.equal(r2.events.length, 1, 'again on the next resume, once')
  assert.notEqual(r1.events[0].eventId, r2.events[0].eventId)
  assert.deepEqual(log, [])
  const s = await read(store)
  assert.deepEqual(s.duties.v2, duty('v2', { v: 2 }))
  assert.deepEqual(s.duties.o, { kind: 'other-kind', v: 1, id: 'o' })
})

test('duties: a duty awaiting a head runs only once the module\'s condition holds', async () => {
  const log = []
  const { store, h } = await holder(log)
  await h.act('duty.add', { duties: [duty('w', { awaitHead: 'did:key:z6MkHead' })] }, T0)
  await h.resume(T0 + 1)
  await h.act('head.set', { head: 'did:key:z6MkOther' }, T0 + 2)
  const r = await h.resume(T0 + 3)
  assert.deepEqual(log, [])
  assert.ok(noDutyWake(r.nextDueAt, T0), 'waiting on a head sets no duty timer (only the far expiry work)')
  await h.act('head.set', { head: 'did:key:z6MkHead' }, T0 + 4)
  await h.resume(T0 + 5)
  assert.deepEqual(log.map(([id]) => id), ['w'])
  assert.deepEqual((await read(store)).duties, {})
})

test('duties: handlers register by kind with their version; a missing or bad v throws at construction', async () => {
  const A = await side(0x07, 0x03)
  const mk = (h) => createHolder({ store: new InMemoryStore(), keys: A.keys }, { modules: [{ name: 'm', commands: {}, duties: { [KIND]: h } }] })
  await assert.rejects(mk({ apply: () => 'not-due' }), /version v/)
  await assert.rejects(mk({ v: 0, apply: () => 'not-due' }), /version v/)
  await assert.rejects(mk({ v: 1, awaitHolds: true, apply: () => 'not-due' }), /awaitHolds/)
  assert.equal(typeof (await mk({ v: 1, apply: () => 'not-due' })).resume, 'function')
})

test('duties: the codec keeps dueAt on known kinds and refuses a malformed one', async () => {
  const { decodeState } = await import('../dist/internal.js')
  const A = await side(0x07, 0x03)
  const B = await side(0x09, 0x05)
  const s = stateOf(A, B)
  s.duties.d1 = { kind: 'class-on', v: 1, id: 'd1', contactId: 'c1', relId: 'r1', cls: 'profile', dueAt: T0 }
  assert.equal(jcs(decodeState(s).duties.d1), jcs(s.duties.d1))
  s.duties.d1.dueAt = -1
  assert.throws(() => decodeState(s), /dueAt/)
})

// ── review round 1: duties re-checked against the current state; the
//    timer from the final duty set ─────────────────────────────────────

const seqModule = (log = []) => ({
  name: 'seq',
  commands: {
    'duty.add': { human: false, apply: (state, _p, input) => ({ state, duties: input.duties }) },
    'head.set': {
      human: false,
      apply: (state, _p, input) => ({ state: { ...state, relationships: { ...state.relationships, r1: { ...state.relationships.r1, heldCounterpartHead: input.head } } } }),
    },
  },
  duties: {
    'set-head': {
      v: 1,
      apply: (state, duty) => { log.push(duty.id); return { state: { ...state, relationships: { ...state.relationships, r1: { ...state.relationships.r1, heldCounterpartHead: duty.head } } } } },
    },
    'await-head': {
      v: 1,
      awaitHolds: (state, duty) => state.relationships.r1.heldCounterpartHead === duty.awaitHead,
      apply: (state, duty) => { log.push(duty.id); return { state } },
    },
    edit: {
      v: 1,
      apply: (state, duty) => { log.push(duty.id); return { state: { ...state, duties: { ...state.duties, [duty.target]: { ...state.duties[duty.target], note: 'edited' } } } } },
    },
    spawn: {
      v: 1,
      apply: (state, duty, _ctx, when) => { log.push(duty.id); return { state, duties: [{ kind: KIND, v: 1, id: duty.child, ...(duty.delay === undefined ? {} : { dueAt: when + duty.delay }) }] } },
    },
    later: { v: 1, apply: (_state, duty) => { log.push(duty.id); return 'not-due' } },
    'set-due': {
      v: 1,
      apply: (state, duty, _ctx, when) => { log.push(duty.id); return { state: { ...state, duties: { ...state.duties, [duty.target]: { ...state.duties[duty.target], dueAt: when + duty.delay } } } } },
    },
    retype: {
      v: 1,
      apply: (state, duty) => { log.push(duty.id); return { state: { ...state, duties: { ...state.duties, [duty.target]: { ...state.duties[duty.target], kind: duty.to } } } } },
    },
    mark: { v: 1, apply: (state, duty) => { log.push(['mark', duty.id]); return { state } } },
    [KIND]: {
      v: 1,
      async prepare (ctx, duty) { return { note: duty.note ?? null, head: ctx.snapshot.relationships.r1.heldCounterpartHead } },
      apply: (state, duty, ctx) => { log.push([duty.id, ctx.prepared.value]); return { state } },
    },
  },
})

const seqHolder = async (log) => {
  const A = await side(0x07, 0x03)
  const B = await side(0x09, 0x05)
  const store = new InMemoryStore()
  await store.commit(null, stateOf(A, B))
  return { store, h: await createHolder({ store, keys: A.keys }, { modules: [seqModule(log)] }) }
}

test('duties: a duty whose awaited head an earlier duty of the same resume moved away does not run', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('head.set', { head: 'H' }, T0)
  await h.act('duty.add', { duties: [{ kind: 'set-head', v: 1, id: 'a', head: 'OTHER' }, { kind: 'await-head', v: 1, id: 'b', awaitHead: 'H' }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a'])
  assert.ok((await read(store)).duties.b, 'b still waits')
  assert.ok(noDutyWake(r.nextDueAt, T0), 'waiting on a head sets no duty timer (only the far expiry work)')
})

test('duties: a duty whose awaited head an earlier duty brought about is due at once (nextDueAt = when), and runs on the next resume', async () => {
  const log = []
  const { h } = await seqHolder(log)
  await h.act('head.set', { head: 'OTHER' }, T0)
  await h.act('duty.add', { duties: [{ kind: 'set-head', v: 1, id: 'a', head: 'H' }, { kind: 'await-head', v: 1, id: 'b', awaitHead: 'H' }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a'])
  assert.equal(r.nextDueAt, T0 + 1)
  await h.resume(T0 + 1)
  assert.deepEqual(log, ['a', 'b'])
})

test('duties: a prepared duty whose data changed since its preparation is deferred to the next resume and prepared afresh', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('duty.add', { duties: [{ kind: 'edit', v: 1, id: 'a', target: 'b' }, { kind: KIND, v: 1, id: 'b' }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a'])
  assert.equal(r.nextDueAt, T0 + 1, 'due at once')
  assert.equal((await read(store)).duties.b.note, 'edited')
  await h.resume(T0 + 2)
  assert.deepEqual(log[1], ['b', { note: 'edited', head: null }], 'prepared on the current data')
})

test('duties: nextDueAt comes from the final duty set — a follow-up duty created in this resume sets the timer', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('duty.add', { duties: [{ kind: 'spawn', v: 1, id: 'a', child: 'c1', delay: 1000 }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a'])
  assert.equal(r.nextDueAt, T0 + 1 + 1000)
  assert.equal((await read(store)).duties.c1.dueAt, T0 + 1001)
  await h.act('duty.add', { duties: [{ kind: 'spawn', v: 1, id: 'z', child: 'c2' }] }, T0 + 2)
  const r2 = await h.resume(T0 + 2)
  assert.equal(r2.nextDueAt, T0 + 2, 'follow-up work due at once')
  assert.ok(!log.some((x) => Array.isArray(x) && x[0] === 'c2'), 'not run in the resume that created it')
  await h.resume(T0 + 2)
  assert.ok(log.some((x) => Array.isArray(x) && x[0] === 'c2'))
})

test('duties: a duty with awaitHead whose handler has no awaitHolds never runs', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('duty.add', { duties: [{ kind: 'set-head', v: 1, id: 'w', head: 'X', awaitHead: 'anything' }] }, T0)
  for (const t of [T0 + 1, T0 + 2]) assert.ok(noDutyWake((await h.resume(t)).nextDueAt, t))
  assert.deepEqual(log, [])
  assert.ok((await read(store)).duties.w)
})

// ── review round 2 ────────────────────────────────────────────────────

test('duties: a duty that ran and stayed, then was rescheduled by a later duty, sets the timer from its final dueAt', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('duty.add', { duties: [{ kind: 'later', v: 1, id: 'a' }, { kind: 'set-due', v: 1, id: 'b', target: 'a', delay: 1000 }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a', 'b'])
  assert.equal((await read(store)).duties.a.dueAt, T0 + 1001)
  assert.equal(r.nextDueAt, T0 + 1001)
  // unchanged after its own run, it sets none (no busy loop)
  assert.ok(noDutyWake((await h.resume(T0 + 1001)).nextDueAt, T0 + 1001))
})

test('duties: a duty whose kind an earlier duty replaced is not run by the old handler; the next resume dispatches it to the new one', async () => {
  const log = []
  const { store, h } = await seqHolder(log)
  await h.act('duty.add', { duties: [{ kind: 'retype', v: 1, id: 'a', target: 'b', to: 'mark' }, { kind: 'set-head', v: 1, id: 'b', head: 'X' }] }, T0)
  const r = await h.resume(T0 + 1)
  assert.deepEqual(log, ['a'], 'set-head never saw b')
  const s = await read(store)
  assert.equal(s.duties.b.kind, 'mark')
  assert.equal(s.relationships.r1.heldCounterpartHead, null)
  assert.equal(r.nextDueAt, T0 + 1, 'runnable under its new kind: due at once')
  await h.resume(T0 + 1)
  assert.deepEqual(log, ['a', ['mark', 'b']])
  assert.deepEqual((await read(store)).duties, {})
})
