#!/usr/bin/env node
// A relationship departs at a holder that keeps the recognition register
// (trust-protocol#271; R15 of the model, trust/pair-register.ts `departed`,
// trust/entries.ts `depart`). Real holders over createHolder with the
// invariants on, on the states the earlier rule leaves
// (test/fixtures/gen-recognition-legacy.mjs) after both began; the act is
// the public `trust.depart`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stateViolations, transitionViolations } from '../dist/internal.js'
import { candidatesOf } from '../dist/trust/state.js'
import { departedFrom } from '../dist/trust/recognition-wire.js'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, begins, carry, opened, read, shape, tuplesOf } from './fixtures/begin-bench.mjs'

const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const last = (it) => it.history.at(-1)
/** the relationship of `p` that holds the tuple it names `name`, and the contact entry it stands behind */
const relOf = async (p, name) => {
  const s = await read(p)
  const rel = Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === p.sides[name].label))
  return { rel, contactId: Object.values(s.contacts).find((c) => c.relIds.includes(rel.id)).id }
}
let acts = 0
const depart = (p, input, when) => p.holder.act('trust.depart', input, when, { actId: `depart-${++acts}` })
/** both begin on what the scenario left; nothing is carried yet */
async function begun (name) {
  const { w } = await SCENARIOS[name]()
  let t = T1 + HOUR
  await begins(w.C, t += 1000, 'C'); await begins(w.A, t += 1000, 'A')
  return { ...w, t }
}
const days = async (w, t, n = 3) => { for (let k = 0; k < n; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) } return t }

test('recognition-depart: a contact is let go — two tuples united on both sides, everything acknowledged. A departs: the relationship, its tuples, their place in the register, their own anchors, their probe duties leave in one commit; nothing of the register names one of them; the counterpart is told nothing and holds what it held. The holder opens again. They meet again: a new contact for A, a second relationship for C, and nothing joins them', { timeout: 240_000 }, async () => {
  const w = await begun('chain-closed')
  const { A, C } = w
  let t = await days(w, w.t)
  assert.deepEqual([(await shape(A)).map((r) => r.tuples), (await shape(C)).map((r) => r.tuples)], [[['P', 'x']], [['P', 'x']]])
  const before = { a: await read(A), c: await read(C) }
  const labels = tuplesOf(before.a).map((q) => q.ownPairLabel)
  const { contactId } = await relOf(A, 'x')
  const r = await depart(A, { contactId }, t += 1000)
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
  assert.deepEqual(r.events.filter((e) => e.type === 'contact.departed').map((e) => [e.contactId, e.removed]), [[contactId, true]])
  const s = await read(A)
  assert.deepEqual([tuplesOf(s), s.recognition.register.facts.tuples, s.recognition.anchors, s.recognition.register.pairs, s.recognition.register.rest, Object.values(s.duties).filter((d) => d.kind === 'continuity'), stateViolations(s)],
    [[], [], {}, {}, { dormant: [], lapsed: [], awake: [] }, [], []])
  assert.ok(labels.every((l) => !JSON.stringify(s.recognition).includes(l)), 'the register names none of the tuples that left')
  assert.deepEqual(await read(C), before.c, 'the counterpart is as it was')
  A.holder = await opened(A)
  await A.holder.resume(t += 1000)
  assert.deepEqual([stateViolations(await read(A)), (await read(A)).duties.recognition], [[], undefined], 'opened again; the duty of the register has nothing left and ended')
  // they meet again
  await w.meet('y', t += HOUR)
  t = await days(w, t)
  assert.deepEqual([(await shape(A)).map((r) => r.tuples), (await shape(C)).map((r) => r.tuples)], [[['y']], [['P', 'x'], ['y']]])
  for (const p of w.both) assert.deepEqual(stateViolations(await read(p)), [])
})

test('recognition-depart: one of two relationships with the same person, with a mapping under way — A holds P and x apart and has handed its mapping over the pair to the transport. It departs the relationship of P alone (`relationshipId`): P leaves with its entry, x stays with its own; the pair is gone from the register and its document is failed in that commit, with the event, and is not handed out again. The transport had it already: it reaches C, which verifies it and unites its two tuples; C\'s acknowledgement and C\'s own mapping come back to an A that holds one tuple: nothing is united, nothing is taken on, the register is as the departure left it', { timeout: 240_000 }, async () => {
  const w = await begun('flow-open')
  const { A, C } = w
  let t = w.t
  const sent = (await A.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.equal(sent.length, 1, 'A hands its mapping over P and x to the transport')
  const pair = Object.keys((await read(A)).recognition.register.pairs)[0]
  assert.equal((await read(A)).recognition.register.pairs[pair].out.flight, sent[0].digest)
  const { rel, contactId } = await relOf(A, 'P')
  const before = await read(A)
  const r = await depart(A, { contactId, relationshipId: rel.id }, t += 1000)
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
  const s = await read(A)
  assert.equal(Object.keys(before.contacts).length, 2, 'the two relationships stand behind two entries')
  assert.deepEqual([(await shape(A)).map((x) => x.tuples), s.recognition.register.facts.tuples, s.recognition.register.pairs, Object.keys(s.recognition.anchors), Object.keys(s.contacts).length, stateViolations(s)],
    [[['x']], [A.sides.x.label], {}, [A.sides.x.label], Object.keys(before.contacts).length - 1, []], 'P left with its entry; x and its entry stay')
  assert.deepEqual([last(s.outbox[sent[0].digest]).status, last(s.outbox[sent[0].digest]).reason, s.outbox[sent[0].digest].nextAttemptAt, s.outbox[sent[0].digest].envelope], ['failed', 'task-expired', undefined, before.outbox[sent[0].digest].envelope])
  assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status').map((e) => [e.digest, e.status]), [[sent[0].digest, 'failed']])
  // the commit is one the rules take, as the act; and not as any other act
  const op = { kind: 'act', command: 'trust.depart', human: true, events: r.events }
  const said = (b, a, o = op) => transitionViolations(b, a, o).map((v) => `${v.invariant}: ${v.detail}`)
  assert.deepEqual(said(before, s), [])
  const has = (list, part) => assert.ok(list.some((x) => x.includes(part)), `${part} — said: ${JSON.stringify(list)}`)
  has(said(before, s, { ...op, command: 'trust.rename' }), 'left the register')
  has(said(before, s, { ...op, command: 'trust.rename' }), `${sent[0].digest}: failed by the act trust.rename`)
  // a mapping 0.2 of a pair that stays, ended by the departure: not one of the documents of the pairs that left
  const stray = { ...before.outbox[sent[0].digest] }
  has(said({ ...before, outbox: { ...before.outbox, uStray: stray } }, { ...s, outbox: { ...s.outbox, uStray: s.outbox[sent[0].digest] } }), 'uStray: failed by the act trust.depart')
  has(said(before, { ...s, outbox: { ...s.outbox, [sent[0].digest]: before.outbox[sent[0].digest] } }), `the mapping ${sent[0].digest} of a pair that left is still under way`)
  has(said(before, { ...s, recognition: { ...s.recognition, anchors: before.recognition.anchors } }), 'the own anchors after a departure are not those before without the tuples that left')
  has(said(before, { ...s, recognition: { ...s.recognition, register: { ...s.recognition.register, rest: { dormant: [], lapsed: [], awake: [] }, facts: { ...s.recognition.register.facts, probes: {} } } } }), 'is not the register before without them')
  // another document of the holder ended by the departure
  const other = Object.keys(before.outbox).find((d) => d !== sent[0].digest && !['delivered', 'failed'].includes(last(before.outbox[d]).status))
  if (other !== undefined) { const { nextAttemptAt: _, ...rest } = before.outbox[other]; has(said(before, { ...s, outbox: { ...s.outbox, [other]: { ...rest, history: [...rest.history, last(s.outbox[sent[0].digest])] } } }), `${other}: failed by the act`) }
  // of the documents a pair that goes had handed over, one the outbox no longer holds (let go by the tick) is nothing to end
  const reg = before.recognition.register
  const older = { ...before, recognition: { ...before.recognition, register: { ...reg, pairs: { ...reg.pairs, [pair]: { ...reg.pairs[pair], out: { ...reg.pairs[pair].out, docs: ['uLongGone', sent[0].digest] } } } } } }
  assert.deepEqual(departedFrom(older, [A.sides.P.label]).close, [sent[0].digest])
  // nothing is handed out for the pair again
  A.holder = await opened(A)
  const again = (await A.holder.resume(t += HOUR)).outbound
  assert.deepEqual(again.filter((o) => o.type === MAPPING_2), [])
  // what the transport had reaches C
  const got = await C.holder.receive(sent[0].envelope, t += 1000)
  assert.equal(got.disposition, 'unique')
  assert.deepEqual((await shape(C)).map((x) => x.tuples), [['P', 'x']], 'C unites its two tuples by it')
  const atA = await read(A)
  for (const o of got.outbound.filter((x) => x.type === ACK)) { const back = await A.holder.receive(o.envelope, t += 1000); assert.notEqual(back.disposition, 'failed', JSON.stringify(back)) }
  const fromC = (await C.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.ok(fromC.length > 0, 'C owes its own mapping over the pair')
  for (const o of fromC) { const back = await A.holder.receive(o.envelope, t += 1000); assert.equal(back.disposition, 'failed', 'a mapping over a tuple that left is not taken') }
  const end = await read(A)
  assert.deepEqual([end.recognition.register.facts, end.recognition.register.pairs, (await shape(A)).map((x) => x.tuples), stateViolations(end)], [atA.recognition.register.facts, {}, [['x']], []])
})

test('recognition-depart: the counterpart\'s mapping first, then the departure — C\'s mapping over P and x reaches A, which unites the two; A departs the contact: both tuples leave, the pair with its record leaves the register, what A had under way for it is ended', { timeout: 240_000 }, async () => {
  const w = await begun('flow-open')
  const { A, C } = w
  let t = w.t
  const fromC = (await C.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.equal(fromC.length, 1)
  assert.equal((await A.holder.receive(fromC[0].envelope, t += 1000)).disposition, 'unique')
  assert.deepEqual((await shape(A)).map((x) => x.tuples), [['P', 'x']])
  const own = (await A.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  const before = await read(A)
  const under = Object.keys(before.outbox).filter((d) => before.outbox[d].type === MAPPING_2 && !['delivered', 'failed'].includes(last(before.outbox[d]).status))
  assert.ok(own.length > 0 && under.length > 0, 'A has its own mapping under way')
  const { contactId } = await relOf(A, 'x')
  const r = await depart(A, { contactId }, t += 1000)
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
  const s = await read(A)
  assert.deepEqual([tuplesOf(s), s.recognition.register.facts.tuples, s.recognition.register.pairs, under.map((d) => last(s.outbox[d]).status), stateViolations(s)], [[], [], {}, under.map(() => 'failed'), []])
})

test('recognition-depart: a third person — A holds D beside the three tuples it shares with C. Letting C go leaves D\'s relationship, its tuple in the register and its key as they were; letting D go instead leaves the relationship with C whole, and nothing of the register names D\'s tuple, while what the tuples that stay were opened with still says so', { timeout: 240_000 }, async () => {
  for (const who of ['C', 'D']) {
    const w = await begun('chain-of-three')
    const { A } = w
    let t = await days(w, w.t + DAY)
    const before = await read(A)
    const dLabel = A.sides.D.label
    const { contactId } = await relOf(A, who === 'C' ? 'y' : 'D')
    const r = await depart(A, { contactId }, t += 1000)
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
    const s = await read(A)
    assert.deepEqual(stateViolations(s), [], who)
    if (who === 'C') {
      assert.deepEqual([tuplesOf(s).map((q) => q.ownPairLabel), s.recognition.register.facts.tuples, s.recognition.register.pairs, s.relationships['r-D'], Object.hasOwn(s.addresses.keys, tuplesOf(s)[0].rkid)], [[dLabel], [dLabel], {}, before.relationships['r-D'], true])
    } else {
      const f = s.recognition.register.facts
      assert.deepEqual([(await shape(A)).map((x) => x.tuples), f.tuples.includes(dLabel), Object.values(f.candidates).flat().includes(dLabel), JSON.stringify(s.recognition).includes(dLabel)], [[['P', 'x', 'y']], false, false, false])
      // what the tuples were opened with is history and still says so (here by the holder's openings)
      assert.ok(tuplesOf(s).some((q) => candidatesOf(s, q).includes(dLabel)), 'a tuple that stays was opened with D\'s as a candidate')
      assert.deepEqual(tuplesOf(s).map((q) => candidatesOf(s, q)), tuplesOf(before).filter((q) => q.ownPairLabel !== dLabel).map((q) => candidatesOf(before, q)))
      assert.deepEqual(s.recognition.register.pairs, before.recognition.register.pairs, 'the pairs of the tuples that stay are what they were')
    }
    A.holder = await opened(A)
    await A.holder.resume(t += HOUR); await A.holder.tick(t += DAY)
    assert.deepEqual(stateViolations(await read(A)), [], who)
  }
})
