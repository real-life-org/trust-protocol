#!/usr/bin/env node
// The phase `pending` of recognition (trust/recognition-holder.ts
// `phaseOf`, trust/recognition-begin.ts `applyPending`; trust-protocol#271,
// step 4c): the earlier rule has ended and the start is pending. The
// states are those the earlier rule leaves, made by real holders
// (test/fixtures/gen-recognition-legacy.mjs); the phase is entered by the
// testing command `recognition.pend`, the start is `recognition.begin`,
// both over createHolder with the invariants on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continuityTestModule, RECOGNITION_BEGIN, RECOGNITION_PEND } from '../dist/testing.js'
import { stateViolations, transitionViolations, phaseOf } from '../dist/internal.js'
import { candidatesOf } from '../dist/trust/state.js'
import { keptDeadlines } from '../dist/trust/continuity.js'
import { SCENARIOS, NAMES, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, MAPPING_1, open, read, tuplesOf, nameOf, shape, contactIds, carry, opened, begins } from './fixtures/begin-bench.mjs'
import { assertEnd } from './fixtures/recognition-ends.mjs'

const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const mappingDuties = (s) => Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping')
const openMappings = (s) => Object.entries(s.outbox).filter(([, it]) => it.type === MAPPING_1 && open(it)).map(([d]) => d)
const tupleOf = (s, label) => tuplesOf(s).find((q) => q.ownPairLabel === label)

/** The key store of `p` does not answer the start while `p.waits` is set (it answers everything else): a holder
 *  whose start is pending tries it before every resume (trust/recognition-begin.ts `recognitionOpening`), so a
 *  holder that is to stay waiting is one whose start cannot be made. */
function waiting (p) {
  if (p.waits === undefined) {
    const real = p.keys
    p.keys = { ...real, anchorOf: (...a) => { if (p.waits && new Error().stack.includes('prepareStart')) throw new Error('the key store does not answer'); return real.anchorOf(...a) } }
  }
  p.waits = true
}
/** `p` begins: its key store answers again. */
const beginsNow = (p, when, what) => { p.waits = false; return begins(p, when, what) }

/** `p` ends the earlier rule at `when` and its start is pending: nothing of its relationships, contacts and heads
 *  moves, no duty of a mapping 0.1 stands and no document of one is under way (each ended as `task-expired`, in
 *  this commit), the rules hold, and the holder opens again. */
async function pends (p, when, what) {
  waiting(p)
  p.holder = await opened(p)
  const before = await read(p)
  const was = openMappings(before)
  const r = await p.holder.act(RECOGNITION_PEND, {}, when)
  assert.equal(r.ok, true, what)
  const s = await read(p)
  assert.equal(phaseOf(s), 'pending', what)
  assert.deepEqual([s.relationships, s.contacts, s.entryOrder], [before.relationships, before.contacts, before.entryOrder], `${what}: no relationship, contact or entry is written`)
  assert.deepEqual([mappingDuties(s), openMappings(s)], [[], []], `${what}: nothing of the earlier rule's mapping is left to run`)
  for (const d of was) assert.deepEqual([s.outbox[d].history.at(-1).status, s.outbox[d].history.at(-1).reason], ['failed', 'task-expired'], `${what}: ${d}`)
  assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status').map((e) => e.digest).sort(), [...was].sort(), `${what}: each ended document is announced`)
  assert.deepEqual(stateViolations(s), [], what)
  p.holder = await opened(p)
  // a second time: the state is left as it is
  const v = (await p.store.read()).version
  assert.equal((await p.holder.act(RECOGNITION_PEND, {}, when + 1)).ok, true)
  assert.deepEqual([phaseOf(await read(p)), (await read(p)).relationships], ['pending', s.relationships])
  return { before, after: s, version: v }
}

for (const name of NAMES) {
  for (const order of ['A', 'C']) {
    test(`recognition-pending: ${name}, ${order} waits — one side ends the earlier rule and its start is pending while the other begins and keeps the register: hours and days of ticks and carried documents break nothing, split no contact and let nothing of the waiting side go. Then it begins, on the state it then has: the start is the one the bench reads from that state, and carried without loss each side holds the other in one relationship`, { timeout: 240_000 }, async () => {
      const { w } = await SCENARIOS[name]()
      const people = order === 'A' ? [w.A, w.C] : [w.C, w.A]
      const [waits, other] = people
      let t = (name === 'chain-key-gone' ? T1 + 101 * DAY : T1 + HOUR)
      const at0 = {}
      for (const p of people) at0[p.name] = { contacts: (await contactIds(p)).length, rels: (await shape(p)).length }
      const shown0 = { A: await contactIds(w.A), C: await contactIds(w.C) }
      const { after } = await pends(waits, t += 1000, `${name}: ${waits.name}`)
      const shape0 = await shape(waits)
      const kept0 = tuplesOf(after).filter((q) => q.probeIn.kept !== null).map((q) => q.ownPairLabel).sort()
      const live0 = Object.entries(after.addresses.keys).filter(([, k]) => k.retiredAt === undefined).map(([r]) => r).sort()
      await begins(other, t += 1000, `${name}: ${other.name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += 40 * DAY); await carry(people, t) }
      // 120 days on (past the time a kept probe and a key that does not lead are let go): the waiting side holds
      // every key it held and every probe it kept, and nothing of either rule ran on it
      const s = await read(waits)
      assert.equal(phaseOf(s), 'pending')
      assert.deepEqual(Object.entries(s.addresses.keys).filter(([, k]) => k.retiredAt === undefined).map(([r]) => r).sort(), live0, `${name}: no key let go`)
      for (const l of kept0) assert.ok(tupleOf(s, l).probeIn.kept !== null, `${name}: the probe kept on ${nameOf(waits, l)} stays`)
      assert.deepEqual([mappingDuties(s), openMappings(s), Object.values(s.outbox).filter((it) => it.type === MAPPING_2), Object.hasOwn(s.duties, 'recognition')], [[], [], [], false], `${name}: no mapping issued or owed while the start is pending`)
      // (two-entries: A shows C under two entries of one relationship until C's anchor mapping arrives, which the
      // carried documents bring. That merge of two entries is the trust module's and runs in every phase)
      const shownWaiting = name === 'two-entries' && waits.name === 'A' ? ['C'] : shown0[waits.name]
      assert.deepEqual([await shape(waits), await contactIds(waits)], [shape0, shownWaiting], `${name}: the same relationships with the same tuples and heads, the contacts shown as written: nothing chained, united or split meanwhile`)
      for (const p of people) assert.deepEqual(stateViolations(await read(p)), [])
      await beginsNow(waits, t += 1000, `${name}: ${waits.name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 4; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
      // the end as it is written out per person (fixtures/recognition-ends.mjs), for every scenario: also where a
      // key is gone, each side holds both tuples and shows the other once
      await assertEnd(w, name, shown0)
    })
  }
}

/** What a start gave, as far as two starts of the same state can be compared (the documents it issued carry
 *  fresh ids): the facts, the pairs taken on, the own anchors, and the duties that send a probe once more. */
const startOf = (s) => ({
  facts: s.recognition.register.facts, pairs: Object.keys(s.recognition.register.pairs).sort(), owed: Object.keys(s.recognition.register.facts.owed).sort(),
  anchors: s.recognition.anchors, again: Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => [d.id, d.from, d.dueAt]).sort(),
  keys: Object.entries(s.addresses.keys).filter(([, k]) => k.retiredAt === undefined).map(([r]) => r).sort(),
})

for (const [name, days] of [['chain-closed', 0], ['chain-closed', 100], ['chain-of-three', 100], ['flow-open', 100], ['probe-open', 100]]) {
  test(`recognition-pending: waiting loses nothing the start reads — ${name}, started ${days} days on: one holder begins at once, another ends the earlier rule first, is opened anew, ticks through the same days and begins at the same time. Both starts give the same facts, the same pairs taken on and the same probes to send once more, and hold the same keys. A holder of the earlier rule that ticks through those days and then begins has let a key and a probe go (the control)`, { timeout: 240_000 }, async () => {
    const at = T1 + HOUR + days * DAY
    const runs = {}
    for (const how of ['at once', 'waited', 'ticked without waiting']) {
      const { w } = await SCENARIOS[name]()
      const p = w.A
      p.holder = await opened(p)
      let t = T1 + HOUR
      if (how === 'waited') await pends(p, t, `${name}: ${how}`)
      if (how !== 'at once') {
        for (let d = 10; d <= days; d += 10) {
          const r = await p.holder.tick(t = T1 + HOUR + d * DAY - 1000)
          // the tick names no time that has passed: a probe kept for the start has no time to be let go at
          if (how === 'waited') assert.ok(r.ok && (r.nextDueAt === undefined || r.nextDueAt > t), `${name}: day ${d}: ${r.nextDueAt} after ${t}`)
        }
      }
      p.waits = false
      assert.equal((await p.holder.act(RECOGNITION_BEGIN, {}, at)).ok, true, how)
      const s = await read(p)
      assert.deepEqual(stateViolations(s), [], how)
      runs[how] = startOf(s)
    }
    assert.deepEqual(runs.waited, runs['at once'])
    if (days > 90 && name !== 'probe-open') assert.notDeepEqual(runs['ticked without waiting'], runs['at once'], 'the control: without the phase the tick lets go what the start reads')
  })
}

test('recognition-pending: a probe that completes while the start is pending is kept and acknowledged, and nothing follows from it — both probes are under way when A ends the earlier rule. C\'s probe reaches A: taken, its sequence the highest completed, kept as it arrived, acknowledged; no choice, no report and no mapping follows on A, and the same chunk again is a known document. A\'s own probe goes out again and is acknowledged as before. Then A begins: the start reads the probe it kept and takes on the mapping over what it names', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['probe-open']()
  const { A, C } = w
  let t = T1 + HOUR
  await pends(A, t += 1000, 'A')
  C.holder = await opened(C)
  const x = A.sides.x.label
  assert.equal(tupleOf(await read(A), x).probeIn.kept, null, 'nothing kept yet')
  // C sends its probe again; A takes it
  const fromC = (await C.holder.resume(t += DAY)).outbound.filter((o) => o.type === PROBE)
  assert.ok(fromC.length > 0, 'C owes its probe')
  const before = await read(A)
  const got = await A.holder.receive(fromC[0].envelope, t += 1000)
  const s = await read(A)
  const q = tupleOf(s, x)
  assert.deepEqual([got.disposition, got.outbound.filter((o) => o.type === ACK).length, got.outbound.length], ['unique', 1, 1], 'taken and acknowledged, nothing else goes out')
  assert.ok(q.probeIn.kept !== null && q.probeIn.hwm === q.probeIn.kept.probe && q.probeIn.kept.at === t, 'kept as it arrived')
  assert.deepEqual([q.continuityOut, q.continuityIn, mappingDuties(s), openMappings(s), phaseOf(s)], [tupleOf(before, x).continuityOut, tupleOf(before, x).continuityIn, [], [], 'pending'], 'nothing of the earlier rule follows')
  assert.deepEqual(stateViolations(s), [])
  assert.equal((await A.holder.receive(fromC[0].envelope, t += 1000)).disposition, 'duplicate-known')
  // no time is named for letting the kept probe go: it stays until the start (under the earlier rule the same
  // state names one)
  assert.deepEqual([keptDeadlines(s), keptDeadlines({ ...s, recognition: { phase: 'off' } })], [[], [q.probeIn.kept.at + 90 * DAY + 1]])
  // the own probe goes out and its acknowledgement completes it
  const own = (await A.holder.resume(t += DAY)).outbound.filter((o) => o.type === PROBE)
  assert.ok(own.length > 0, 'A still owes its probe')
  for (const o of own) { const r = await C.holder.receive(o.envelope, t += 1000); for (const a of r.outbound.filter((y) => y.type === ACK)) await A.holder.receive(a.envelope, t += 1000) }
  assert.equal(tupleOf(await read(A), x).probeOut.done, true, 'the probe of A is acknowledged')
  // the start reads the kept probe
  await beginsNow(A, t += 1000, 'A')
  const f = (await read(A)).recognition.register.facts
  assert.deepEqual([f.probes[x].map((l) => nameOf(A, l)), Object.keys(f.owed).length], [['P'], 1], 'the probe names P, and the mapping over the pair is taken on')
  // a holder that keeps the register is not told to wait again
  assert.equal((await A.holder.act(RECOGNITION_PEND, {}, t += 1000)).ok, true)
  assert.equal(phaseOf(await read(A)), 'active')
})

test('recognition-pending: no mapping is taken while the start is pending, fresh or known — a mapping 0.1 of the earlier rule and a mapping 0.2 of a holder with the register are each refused as an unknown type, with no acknowledgement and nothing committed for them; a mapping 0.1 this holder completed before is refused when it comes again, and the acknowledgement it earned then is still handed over', { timeout: 120_000 }, async () => {
  // fresh 0.1: flow-open, every mapping still under way
  const open1 = (await SCENARIOS['flow-open']()).w
  let t = T1 + HOUR
  const m1 = Object.entries((await read(open1.C)).outbox).filter(([, it]) => it.type === MAPPING_1 && open(it))
  assert.ok(m1.length > 0, 'C has a mapping 0.1 under way')
  await pends(open1.A, t += 1000, 'A')
  const rels0 = (await read(open1.A)).relationships
  const r1 = await open1.A.holder.receive(m1[0][1].envelope, t += 1000)
  assert.deepEqual([r1.disposition, r1.reason, (r1.outbound ?? []).length], ['failed', 'unknown-type', 0])
  assert.deepEqual([(await read(open1.A)).relationships, stateViolations(await read(open1.A))], [rels0, []], 'nothing of it is taken')
  // fresh 0.2: the other side keeps the register and hands its mapping over
  const mixed = (await SCENARIOS['chain-closed']()).w
  await pends(mixed.A, t, 'A')
  await begins(mixed.C, t += 1000, 'C')
  const m2 = (await mixed.C.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.ok(m2.length > 0, 'C hands a mapping 0.2 over')
  const r2 = await mixed.A.holder.receive(m2[0].envelope, t += 1000)
  assert.deepEqual([r2.disposition, r2.reason, (r2.outbound ?? []).length], ['failed', 'unknown-type', 0])
  // known 0.1: chain-closed completed its mappings under the earlier rule; the same envelope again
  const done = (await SCENARIOS['chain-closed']()).w
  const sent = Object.values((await read(done.C)).outbox).filter((it) => it.type === MAPPING_1)
  assert.ok(sent.length > 0 && sent.every((it) => !open(it)), 'C\'s mappings 0.1 were delivered')
  const again0 = await done.A.holder.receive(sent[0].envelope, t)
  assert.equal(again0.disposition, 'duplicate-known', 'under the earlier rule the completed mapping is a known document')
  await pends(done.A, t += 1000, 'A')
  const again = await done.A.holder.receive(sent[0].envelope, t += 1000)
  assert.deepEqual([again.disposition, again.reason], ['failed', 'unknown-type'], 'pending: an unknown type, also from the cache')
  await done.A.holder.resume(t += 1000)
  const view = await done.A.holder.pendingTransport(t)
  assert.equal(view.ok, true)
  assert.ok(view.entries.some((e) => e.kind === 'ack'), 'the acknowledgements earned under the earlier rule are still offered')
  assert.ok(view.entries.every((e) => e.type !== MAPPING_1), 'no mapping 0.1 is offered for hand-over')
})

test('recognition-pending: after the earlier rule ended no mapping 0.1 is handed over — every mapping is under way when A ends the earlier rule; A is opened anew: its resume hands none of them out, the transport view offers none, and none is issued, now and a day on', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A } = w
  let t = T1 + HOUR
  const before = await read(A)
  const was = openMappings(before)
  assert.ok(was.length > 0, 'A has a mapping 0.1 under way')
  await pends(A, t += 1000, 'A')
  for (const dt of [1000, DAY]) {
    A.holder = await opened(A)
    const out = (await A.holder.resume(t += dt)).outbound
    assert.deepEqual(out.filter((o) => o.type === MAPPING_1), [], 'the resume hands no mapping 0.1 out')
    const view = await A.holder.pendingTransport(t)
    assert.deepEqual([view.ok, view.entries.filter((e) => e.type === MAPPING_1)], [true, []], 'the transport view offers none')
    const s = await read(A)
    // none under way, no duty of one, and the mappings in the outbox are those that were there, each ended
    assert.deepEqual([openMappings(s), mappingDuties(s), stateViolations(s)], [[], [], []])
    assert.deepEqual(Object.keys(s.outbox).filter((d) => s.outbox[d].type === MAPPING_1 && was.includes(d)).sort(), [...was].sort())
    assert.deepEqual(Object.keys(s.outbox).filter((d) => s.outbox[d].type === MAPPING_1 && !Object.hasOwn(before.outbox, d)), [], 'none is issued')
  }
})

test('recognition-pending: a mapping 0.2 a holder took before is refused while its start is pending — the form no act leaves (a holder that kept the register, written back to a pending start): the mapping it completed comes again and is an unknown type, with no acknowledgement; with the register the same envelope is a known document', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + HOUR
  await begins(A, t += 1000, 'A')
  await begins(C, t += 1000, 'C')
  const m2 = (await C.holder.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.ok(m2.length > 0, 'C hands a mapping 0.2 over')
  assert.equal((await A.holder.receive(m2[0].envelope, t += 1000)).disposition, 'unique')
  assert.equal((await A.holder.receive(m2[0].envelope, t += 1000)).disposition, 'duplicate-known', 'with the register: a known document')
  const { state, version } = await A.store.read()
  const { recognition: _, ...duties } = state.duties
  assert.equal((await A.store.commit(version, { ...state, duties, recognition: { phase: 'pending' } })).ok, true)
  const { createHolder } = await import('../dist/index.js')
  const waiting = await createHolder({ store: A.store, keys: A.keys }, { modules: [continuityTestModule] })
  const again = await waiting.receive(m2[0].envelope, t += 1000)
  assert.deepEqual([again.disposition, again.reason, (again.outbound ?? []).length], ['failed', 'unknown-type', 0])
})

test('recognition-pending: a tuple opened while the start is pending is opened as a holder with the register opens it — no prior candidates are written, its probe names the candidates the openings give, and the start counts it with them; a contact removed meanwhile is not in the start', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + HOUR
  await pends(A, t += 1000, 'A')
  C.holder = await opened(C)
  await w.meet('y', t += 1000)
  const s = await read(A)
  const y = tupleOf(s, A.sides.y.label)
  assert.deepEqual([y.priorCandidates, candidatesOf(s, y).map((l) => nameOf(A, l)), phaseOf(s), stateViolations(s)], [[], ['x'], 'pending', []], 'opened with no prior candidates; the openings name the head it met')
  // its probe is sent and names a candidate (C, of the earlier rule, finds it)
  const probes = (await A.holder.resume(t += 1000)).outbound.filter((o) => o.type === PROBE && o.envelope.rkid === C.sides.y.keyAgreement)
  assert.ok(probes.length > 0, 'the probe of y goes out')
  for (const o of probes) assert.equal((await C.holder.receive(o.envelope, t += 1000)).disposition, 'unique')
  const cy = tupleOf(await read(C), C.sides.y.label)
  assert.ok(cy.continuityOut.chosen !== null || cy.continuityOut.reported !== null || cy.continuityOut.due !== null, 'C, of the earlier rule, finds a candidate of its own in it: the probe names one')
  await beginsNow(A, t += 1000, 'A')
  const f = (await read(A)).recognition.register.facts
  assert.deepEqual([f.tuples.includes(A.sides.y.label), f.candidates[A.sides.y.label] ?? candidatesOf(await read(A), tupleOf(await read(A), A.sides.y.label))].map((v) => (Array.isArray(v) ? v.map((l) => nameOf(A, l)) : v)), [true, ['x']])
  // a contact removed while pending: its tuples are not in the start
  const gone = (await SCENARIOS['chain-of-three']()).w
  await pends(gone.A, t, 'A')
  const d = tuplesOf(await read(gone.A)).find((q) => q.ownPairLabel === gone.A.sides.D.label)
  assert.equal((await gone.A.holder.act('trust.depart', { contactId: 'D' }, t += 1000, { actId: 'pending-depart' })).ok, true)
  assert.deepEqual([phaseOf(await read(gone.A)), stateViolations(await read(gone.A))], ['pending', []])
  await beginsNow(gone.A, t += 1000, 'A')
  const fg = (await read(gone.A)).recognition.register.facts
  assert.equal(fg.tuples.includes(d.ownPairLabel), false)
  assert.ok(Object.values(fg.candidates).every((list) => !list.includes(d.ownPairLabel)))
})

test('recognition-pending: the rules of the commit — the end of the earlier rule writes no relationship and no contact, leaves no duty of a mapping 0.1 and no document of one under way; a state whose start is pending does not go back to the earlier rule', { timeout: 60_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const before = await read(w.A)
  assert.ok(openMappings(before).length + mappingDuties(before).length > 0, 'the earlier rule has work under way')
  const { after } = await pends(w.A, T1 + HOUR, 'A')
  const op = { kind: 'act', command: RECOGNITION_PEND, human: false, events: [] }
  const said = (b, a) => transitionViolations(b, a, op).map((v) => v.detail)
  const has = (list, part) => assert.ok(list.some((x) => x.includes(part)), `${part} in ${JSON.stringify(list)}`)
  assert.deepEqual(said(before, after).filter((x) => /earlier rule|phase|register/.test(x)), [])
  const [rid] = Object.keys(after.relationships)
  has(said(before, { ...after, relationships: { ...after.relationships, [rid]: { ...after.relationships[rid], memory: { note: 'x' } } } }), 'the end of the earlier rule wrote a relationship')
  const [cid] = Object.keys(after.contacts)
  has(said(before, { ...after, contacts: { ...after.contacts, [cid]: { ...after.contacts[cid], status: after.contacts[cid].status === 'none' ? 'committed' : 'none' } } }), 'the end of the earlier rule wrote a contact')
  const duty = mappingDuties(before)[0] ?? { kind: 'continuity', v: 1, id: 'continuity:mapping:left', relId: rid, tuple: after.relationships[rid].activeHead, step: 'mapping' }
  has(said(before, { ...after, duties: { ...after.duties, [duty.id]: duty } }), 'the earlier rule ended and a duty of its mapping stands')
  const [left] = openMappings(before)
  if (left) has(said(before, { ...after, outbox: { ...after.outbox, [left]: before.outbox[left] } }), 'the earlier rule ended and a document of its mapping is under way')
  has(said(after, { ...after, recognition: { phase: 'off' } }), 'the phase went back from pending to off')
})
