#!/usr/bin/env node
// A relationship departs at a holder that keeps the recognition register
// (trust-protocol#271; R15 of the model, trust/pair-register.ts `departed`,
// trust/entries.ts `depart`). Real holders over createHolder with the
// invariants on, on the stocks of the published 0.51.0
// (test/fixtures/gen-recognition-legacy.mjs) after the resume of this
// library made the start on both; the act is the public `trust.depart`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stateViolations, transitionViolations } from '../dist/internal.js'
import { candidatesOf } from '../dist/trust/state.js'
import { departedFrom } from '../dist/trust/recognition-wire.js'
import { departed } from '../dist/trust/pair-register.js'
import { continuityTestModule } from '../dist/testing.js'
import { SCENARIOS, T1, world } from './fixtures/gen-recognition-legacy.mjs'
import { T0, met, opts, person, settle } from './holder-fixture.mjs'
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
/** both begin on what the scenario left, each by the resume of this library; nothing is carried yet. `out`: what
 *  each side's resume handed to the transport */
async function begun (name) {
  const { w } = await SCENARIOS[name]()
  let t = T1 + HOUR
  const c = await begins(w.C, t += 1000, 'C'), a = await begins(w.A, t += 1000, 'A')
  return { ...w, t, out: { A: a.result.outbound, C: c.result.outbound } }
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
  // the resume that made A's start handed its mapping to the transport
  const sent = w.out.A.filter((o) => o.type === MAPPING_2)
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
  // the act says which relationships it let go: another contact named, or none, is not this commit
  has(said(before, s, { ...op, events: r.events.map((e) => (e.type === 'contact.departed' ? { ...e, relationshipIds: [] } : e)) }), 'the act let [] go')
  // a record that names a document that is no mapping 0.2 (a stored state could): the departure does not end it, and the rules would not let it
  const starlike = { ...before.outbox[sent[0].digest], type: 'https://real-life.org/trust-tasks/spec/star/0.2' }
  const crafted = { ...before, outbox: { ...before.outbox, [sent[0].digest]: starlike } }
  assert.deepEqual(departedFrom(crafted, [A.sides.P.label]).close, [])
  has(said(crafted, { ...s, outbox: { ...s.outbox, [sent[0].digest]: { ...s.outbox[sent[0].digest], type: starlike.type } } }), `${sent[0].digest}: failed by the act trust.depart`)
  assert.ok(!said(crafted, { ...s, outbox: { ...s.outbox, [sent[0].digest]: starlike } }).some((x) => x.includes('still under way')), 'left as it is, such a document is not one the departure had to end')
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
  const acks = got.outbound.filter((x) => x.type === ACK)
  assert.equal(acks.length, 1, 'C acknowledges the mapping')
  // the acknowledgement of the document the departure ended: taken as late, and the pair it was for is not there
  const back = await A.holder.receive(acks[0].envelope, t += 1000)
  assert.equal(back.disposition, 'unique', JSON.stringify(back))
  const lateItem = (await read(A)).outbox[sent[0].digest]
  assert.deepEqual([last(lateItem).status, last(lateItem).late, (await read(A)).recognition.register.pairs], ['delivered', true, {}])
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
  const fromC = w.out.C.filter((o) => o.type === MAPPING_2)
  assert.equal(fromC.length, 1)
  assert.equal((await A.holder.receive(fromC[0].envelope, t += 1000)).disposition, 'unique')
  assert.deepEqual((await shape(A)).map((x) => x.tuples), [['P', 'x']])
  // A's own mapping: handed to the transport by the resume that made its start, or by this one
  const own = [...w.out.A, ...(await A.holder.resume(t += 1000)).outbound].filter((o) => o.type === MAPPING_2)
  const before = await read(A)
  const under = Object.keys(before.outbox).filter((d) => before.outbox[d].type === MAPPING_2 && !['delivered', 'failed'].includes(last(before.outbox[d]).status))
  assert.ok(own.length > 0 && under.length > 0, 'A has its own mapping under way')
  const { contactId } = await relOf(A, 'x')
  const r = await depart(A, { contactId }, t += 1000)
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
  const s = await read(A)
  assert.deepEqual([tuplesOf(s), s.recognition.register.facts.tuples, s.recognition.register.pairs, under.map((d) => last(s.outbox[d]).status), stateViolations(s)], [[], [], {}, under.map(() => 'failed'), []])
  // the mapping A took before it left, delivered again: a known document, answered from the cache; nothing comes back into the register
  A.holder = await opened(A)
  const dup = await A.holder.receive(fromC[0].envelope, t += 1000)
  assert.deepEqual([dup.disposition, dup.outbound.filter((o) => o.type === ACK).length, (await read(A)).recognition.register.facts.tuples, tuplesOf(await read(A))], ['duplicate-known', 1, [], []])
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

test('recognition-depart: a relationship leaves whole, by the rules — the register and the anchors cut to match, one tuple of a relationship of three taken and the relationship left with two: not a departure', { timeout: 240_000 }, async () => {
  const w = await begun('chain-of-three')
  const { A } = w
  let t = await days(w, w.t + DAY)
  const before = await read(A)
  const { rel, contactId } = await relOf(A, 'y')
  assert.equal(rel.tuples.length, 3)
  const r = await depart(A, { contactId }, t += 1000)
  const after = await read(A)
  const op = { kind: 'act', command: 'trust.depart', human: true, events: r.events }
  assert.deepEqual(transitionViolations(before, after, op), [])
  // the same act said to have taken one tuple that does not lead: relationships, register and anchors agree with each other
  const one = rel.tuples.find((q) => q.ownPairLabel !== rel.activeHead).ownPairLabel
  const cut = departed(before.recognition.register, [one]).register
  const partial = {
    ...before, commitSeq: after.commitSeq, lastWhen: after.lastWhen,
    relationships: { ...before.relationships, [rel.id]: { ...rel, tuples: rel.tuples.filter((q) => q.ownPairLabel !== one) } },
    recognition: { phase: 'active', register: cut, anchors: Object.fromEntries(Object.entries(before.recognition.anchors).filter(([l]) => l !== one)) },
  }
  const said = transitionViolations(before, partial, op).map((v) => v.detail)
  assert.ok(said.some((d) => d.includes(`took 1 of the 3 tuples of ${rel.id}: a relationship leaves whole`)), JSON.stringify(said))
})

test('recognition-depart: two pairs on one tuple, one of them goes — A holds P, x and y apart; its mappings over P and y and over x and y both travel on y. It departs the relationship of P: the mapping of the pair with P is ended, the other is as it was, reaches C, is acknowledged and delivered', { timeout: 240_000 }, async () => {
  // they meet twice more under the earlier rule; the probes arrive and every mapping 0.1 is lost: three relationships on each side
  const w = await world('depart-carrier')
  await w.meet('x', T1); await w.pump(T1, (o) => o.type.endsWith('/continuity-mapping/0.1'))
  await w.meet('y', T1 + HOUR); await w.pump(T1 + HOUR, (o) => o.type.endsWith('/continuity-mapping/0.1'))
  const { A, C } = w
  let t = T1 + 2 * HOUR
  await begins(C, t += 1000, 'C')
  // the resume that makes A's start hands its mappings to the transport
  const out = (await begins(A, t += 1000, 'A')).result.outbound.filter((o) => o.type === MAPPING_2)
  assert.deepEqual((await shape(A)).map((x) => x.tuples), [['P'], ['x'], ['y']])
  const s0 = await read(A)
  const onY = Object.entries(s0.recognition.register.pairs).filter(([p]) => p.includes(A.sides.y.label)).map(([p, r]) => ({ pair: p, doc: r.out.flight, withP: p.includes(A.sides.P.label) }))
  assert.deepEqual(onY.map((x) => [x.withP, typeof x.doc]).sort(), [[false, 'string'], [true, 'string']], 'two mappings under way on y: one over a pair with P, one without')
  const { rel, contactId } = await relOf(A, 'P')
  assert.equal((await depart(A, { contactId, relationshipId: rel.id }, t += 1000)).ok, true)
  const s = await read(A)
  const going = onY.find((x) => x.withP), staying = onY.find((x) => !x.withP)
  assert.deepEqual([last(s.outbox[going.doc]).status, s.outbox[staying.doc], s.recognition.register.pairs[staying.pair], stateViolations(s)], ['failed', s0.outbox[staying.doc], s0.recognition.register.pairs[staying.pair], []])
  const got = await C.holder.receive(out.find((o) => o.digest === staying.doc).envelope, t += 1000)
  assert.equal(got.disposition, 'unique')
  const ack = got.outbound.find((o) => o.type === ACK)
  assert.equal((await A.holder.receive(ack.envelope, t += 1000)).disposition, 'unique')
  assert.equal(last((await read(A)).outbox[staying.doc]).status, 'delivered')
  assert.equal((await read(A)).recognition.register.pairs[staying.pair].closed?.why, 'acknowledged')
})

test('recognition-depart: three people, each a holder that keeps the register — A, B and D met one another. A lets B go: A holds D alone and still reaches it; B and D hold each other as before and reach each other; B still holds A, which is told nothing', { timeout: 240_000 }, async () => {
  const P = {}
  for (const [name, fill] of [['A', 0x51], ['B', 0x52], ['D', 0x53]]) {
    P[name] = await person(fill, { modules: [continuityTestModule] })
    assert.equal((await P[name].read()).recognition.phase, 'active')
  }
  const all = [P.A, P.B, P.D]
  let t = T0 + 1000
  const ab = await met(P.A, P.B, t); await settle(all, [], t += 60_000)
  const ad = await met(P.A, P.D, t += 1000); await settle(all, [], t += 60_000)
  const bd = await met(P.B, P.D, t += 1000); await settle(all, [], t += 60_000)
  const before = { B: await P.B.read(), D: await P.D.read() }
  const gone = await P.A.h.act('trust.depart', { contactId: ab.a.id }, t += 1000, { actId: 'three-depart' })
  assert.equal(gone.ok, true, JSON.stringify(gone).slice(0, 200))
  const a = await P.A.read()
  assert.deepEqual([Object.values(a.relationships).filter((r) => r.tuples.length > 0).length, a.recognition.register.facts.tuples.length, stateViolations(a)], [1, 1, []])
  assert.deepEqual([await P.B.read(), await P.D.read()], [before.B, before.D], 'nothing of the others changed')
  // messages: A to D, and B and D to each other
  for (const [from, to, id] of [[P.A, P.D, ad.a.id], [P.B, P.D, bd.a.id], [P.D, P.B, bd.b.id]]) {
    const sent = await from.h.sendMessage(id, 'still here', opts(t += 1000))
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 200))
    const got = await to.h.receive(sent.outbound.find((o) => o.type.endsWith('/message/0.1')).envelope, t += 1000)
    assert.equal(got.disposition, 'unique')
  }
  assert.equal(Object.values((await P.B.read()).relationships).filter((r) => r.tuples.length > 0).length, 2, 'B still holds A and D')
  for (const p of all) assert.deepEqual(stateViolations(await p.read()), [])
})
