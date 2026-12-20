#!/usr/bin/env node
// trust/recognition-begin.ts: a holder of the earlier rule begins to keep
// the recognition register (trust-protocol#271, step 4b-3c c-2b). The
// states are those the earlier rule leaves, made by real holders
// (test/fixtures/gen-recognition-legacy.mjs, the scenarios alive); the
// start is the testing command `recognition.begin` over createHolder with
// the invariants on, and the documents are carried between the two.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, digestBytes, labeledContext, ecdh } from '../dist/index.js'
import { xRawOfMk } from '../dist/crypto.js'
import { hitEntry } from '../dist/continuity-mapping.js'
import { continuityTestModule, InMemoryStore, RECOGNITION_BEGIN, stateBuilder } from '../dist/testing.js'
import { stateViolations, transitionViolations } from '../dist/internal.js'
import { projected, readOwed, termsFor, withDuty } from '../dist/trust/recognition-wire.js'
import { withHits, withUpgrade } from '../dist/trust/recognition.js'
import { candidatesOf } from '../dist/trust/state.js'
import { SCENARIOS, NAMES, T0, T1, seedOf } from './fixtures/gen-recognition-legacy.mjs'

const DAY = 86_400_000, HOUR = 3_600_000
const MAPPING_1 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const open = (it) => !['delivered', 'failed'].includes(it.history.at(-1).status)
const read = async (p) => (await p.store.read()).state
const tuplesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
const nameOf = (p, label) => Object.entries(p.sides).find(([, t]) => t.label === label)?.[0] ?? label
/** The relationships of a holder in the names of its world: per relationship the tuples and the one that leads. */
const shape = async (p) => Object.values((await read(p)).relationships).filter((r) => r.tuples.length > 0)
  .map((r) => ({ tuples: r.tuples.map((t) => nameOf(p, t.ownPairLabel)).sort(), head: nameOf(p, r.activeHead) })).sort((a, b) => (a.head < b.head ? -1 : 1))
const contactIds = async (p) => (await p.holder.contacts()).map((c) => c.id).sort()

/** Every document the holders have to hand over is carried until nothing goes out; one for a key neither holds
 *  (a person nobody runs) is lost. `drop` loses more. */
async function carry (people, when, drop = () => false) {
  for (let round = 0; round < 16; round++) {
    const out = []
    for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
    if (!out.length) return
    while (out.length) {
      const o = out.shift()
      if (drop(o)) continue
      let to = null
      for (const p of people) if (Object.hasOwn((await read(p)).addresses.keys, o.envelope.rkid)) { to = p; break }
      if (!to) continue
      const got = await to.holder.receive(o.envelope, when)
      if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
    }
  }
  throw new Error('carry: no quiescence')
}
const opened = (p) => createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule], invariants: true })

/** `p` begins at `when`: nothing of its relationships, contacts and heads moves, the rules hold, the earlier
 *  rule's machine is ended, and the holder opens again. */
async function begins (p, when, what) {
  p.holder = await opened(p)
  const before = { state: await read(p), shape: await shape(p), contacts: await contactIds(p) }
  const r = await p.holder.act(RECOGNITION_BEGIN, {}, when)
  assert.equal(r.ok, true, what)
  const s = await read(p)
  assert.deepEqual([await shape(p), await contactIds(p)], [before.shape, before.contacts], `${what}: nothing moved`)
  assert.deepEqual([s.relationships, s.contacts, s.entryOrder], [before.state.relationships, before.state.contacts, before.state.entryOrder], `${what}: no relationship, contact or entry is written`)
  assert.deepEqual(stateViolations(s), [], what)
  assert.deepEqual([Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping'), Object.values(s.outbox).filter((it) => it.type === MAPPING_1 && open(it))], [[], []], `${what}: the earlier rule's machine is ended`)
  assert.deepEqual(s.recognition.register.facts.tuples, tuplesOf(s).map((t) => t.ownPairLabel).sort(), what)
  // a second reader with the keys, written here: every anchor held is the tuple's own, and the names the
  // register starts with are those the kept bytes give (the entry of each other tuple's counterpart anchor under
  // the probe's key), for every tuple that keeps a probe and whose key is there, and for no other
  const f = s.recognition.register.facts, named = {}
  for (const q of tuplesOf(s)) {
    const ctx = await labeledContext(p.seed, q.ownPairLabel)
    assert.equal(s.recognition.anchors[q.ownPairLabel], ctx.anchor, `${what}: the own anchor of ${nameOf(p, q.ownPairLabel)}`)
    if (q.probeIn.kept === null || s.addresses.tombstones.includes(q.rkid)) continue
    const shared = await ecdh(ctx.x.priv, xRawOfMk(q.counterpartKeyAgreement))
    const listed = []
    for (const u of tuplesOf(s)) if (u !== q && (await hitEntry(shared, { own: ctx.anchor, counterpart: q.counterpartAnchor }, u.counterpartAnchor, q.probeIn.kept.blinded)) !== null) listed.push(u.ownPairLabel)
    named[q.ownPairLabel] = listed.sort()
  }
  assert.deepEqual(f.probes, named, `${what}: the names of the kept probes`)
  // what the start takes on, by the rule over the facts as this reader has them: the mapping over every chained
  // pair with both keys and over every hit of a kept probe, and nothing else
  const facts = { ...f, owed: {}, united: [], acknowledged: [], probes: named, openings: s.openings }
  const above = termsFor(before.state, s.recognition.anchors).above
  for (const [pair, via] of Object.entries(f.chained)) if (pair.split('+').every((l) => !f.gone.includes(l))) assert.deepEqual(f.owed[pair], [via], `${what}: the mapping over the chained pair is taken on`)
  assert.deepEqual(Object.keys(f.owed).sort(), Object.keys(withHits(withUpgrade(facts), above).owed).sort(), `${what}: the mappings taken on`)
  for (const pair of Object.keys(f.owed)) assert.ok(typeof s.recognition.register.pairs[pair]?.out.artifact === 'string', `${what}: the mapping over ${pair} is issued`)
  // the probe once more: the duty of every head that is not gone, keeps no probe of its counterpart and was
  // opened with a candidate, from the sequence above the one the tuple sent, and of no other tuple
  const again = Object.values(before.state.relationships).filter((r) => r.tuples.length > 0).map((r) => ({ r, q: r.tuples.find((x) => x.ownPairLabel === r.activeHead) }))
    .filter(({ q }) => !s.addresses.tombstones.includes(q.rkid) && !Object.hasOwn(named, q.ownPairLabel) && candidatesOf(before.state, q).length > 0)
  assert.deepEqual(Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => [d.id, d.kind, d.step, d.tuple, d.relId, d.from]).sort(),
    again.map(({ r, q }) => [`continuity:probe:${q.ownPairLabel}`, 'continuity', 'probe', q.ownPairLabel, r.id, String(BigInt(q.probeOut.seq) + 1n)]).sort(), `${what}: the probes that go out once more`)
  p.holder = await opened(p)
  return { before, result: r }
}

for (const name of NAMES) {
  for (const order of ['A', 'C']) {
    test(`recognition-begin: ${name}, ${order} begins first — each side begins on the state the earlier rule left: no relationship, contact or head moves by it, the rules hold and the holder opens again. With one side begun nothing breaks and no contact splits; with both, carried without loss, each side holds the other in one relationship, both lead the same tuple, and no contact was added`, { timeout: 240_000 }, async () => {
      const { w } = await SCENARIOS[name]()
      const people = order === 'A' ? [w.A, w.C] : [w.C, w.A]
      // soon after the scenario ended, while the probes the earlier rule kept are still kept
      let t = (name === 'chain-key-gone' ? T1 + 101 * DAY : T1 + HOUR)
      const at0 = {}
      for (const p of people) at0[p.name] = { contacts: (await contactIds(p)).length, rels: (await shape(p)).length }
      if (name === 'one-sided') assert.deepEqual([at0.A.rels, at0.C.rels], [2, 2], 'the two further meetings booked crosswise: each side holds the other in two relationships (trust-protocol#271)')
      await begins(people[0], t += 1000, `${name}: ${people[0].name}`)
      // one side keeps the register, the other follows the earlier rule
      await carry(people, t += 1000)
      await carry(people, t += HOUR)
      for (const p of people) {
        assert.ok((await contactIds(p)).length <= at0[p.name].contacts && (await shape(p)).length <= at0[p.name].rels, `${name}: ${p.name} split nothing while one side had begun`)
        assert.deepEqual(stateViolations(await read(p)), [])
      }
      await begins(people[1], t += 1000, `${name}: ${people[1].name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 4; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
      const other = { A: 'C', C: 'A' }
      const toOther = async (p) => (await shape(p)).filter((r) => r.tuples.every((x) => Object.hasOwn(w[other[p.name]].sides, x)))
      const [a, c] = [await toOther(w.A), await toOther(w.C)]
      assert.deepEqual([a.length, c.length], [1, 1], `${name}: one relationship on each side: ${JSON.stringify([a, c])}`)
      assert.deepEqual(a, c, `${name}: the same tuples, the same head`)
      for (const p of people) {
        assert.ok((await contactIds(p)).length <= at0[p.name].contacts, `${name}: ${p.name} holds no more contacts than before`)
        assert.deepEqual(stateViolations(await read(p)), [])
      }
    })
  }
}

// ── the probe that goes out once more ──────────────────────────────────

const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const probeDuty = (s, label) => Object.values(s.duties).find((d) => d.kind === 'continuity' && d.step === 'probe' && d.tuple === label)
const tupleOf = (s, label) => tuplesOf(s).find((q) => q.ownPairLabel === label)
const probesOn = (s, label) => Object.entries(s.outbox).filter(([, it]) => it.type === PROBE && it.recipient.rkid === tupleOf(s, label).rkid)

for (const order of ['the old acknowledgement first', 'the new probe first']) {
  test(`recognition-begin: begin, restart, the acknowledgement of the probe sent before, the probe once more, its acknowledgement (${order}) — both sides sent their probe under the earlier rule and nothing arrived. A begins: the duty of its head says the first sequence that fulfils it, one above the one sent, and the tuple's probe state is as it was. The probe sent before reaches C and its acknowledgement comes back: recorded, and it completes nothing; the duty stands. The probe of the next sequence goes out, C acknowledges it: the probe is completed and the duty ends. The contacts are those from before the start throughout, and every commit is one the rules take`, { timeout: 240_000 }, async () => {
    const { w } = await SCENARIOS['probe-open']()
    const { A, C } = w
    let t = T1 + HOUR
    const x = A.sides.x.label
    const s0 = await read(A)
    const old = probesOn(s0, x)
    assert.deepEqual([tupleOf(s0, x).probeOut.seq, tupleOf(s0, x).probeOut.done, old.length], ['1', false, 1], 'a probe of sequence 1, one chunk, is under way')
    const ids = await contactIds(A)
    await begins(C, t += 1000, 'C')
    await begins(A, t += 1000, 'A')                                             // (opens the holder again: the restart)
    let s = await read(A)
    assert.deepEqual([probeDuty(s, x).from, probeDuty(s, x).dueAt, tupleOf(s, x).probeOut], ['2', t, tupleOf(s0, x).probeOut], 'the duty names sequence 2; the probe state of the tuple is untouched')
    const deliverOld = async () => {
      const acks = []
      for (const [, it] of old) { const got = await C.holder.receive(it.envelope, t += 1000); assert.equal(got.disposition, 'unique'); acks.push(...got.outbound.filter((o) => o.type === ACK)) }
      const b = await read(A)
      for (const a of acks) assert.equal((await A.holder.receive(a.envelope, t += 1000)).disposition, 'unique')
      s = await read(A)
      // (the rules: a commit in which that acknowledgement ended the duty is not taken)
      if (old.length === 1) {
        const { [probeDuty(s, x).id]: _, ...fewer } = s.duties
        const ended = { ...s, duties: fewer, relationships: Object.fromEntries(Object.entries(s.relationships).map(([id, r]) => [id, { ...r, tuples: r.tuples.map((q) => (q.ownPairLabel === x ? { ...q, probeOut: { ...q.probeOut, done: true, inflight: {} } } : q)) }])) }
        const said = transitionViolations(b, ended, { kind: 'receive', disposition: 'unique', type: ACK, ref: old[0][0] }).map((v) => v.detail)
        assert.ok(said.some((d) => d.includes('(continuity) disappeared by receive without a rule')), JSON.stringify(said))
      }
      const f = tupleOf(s, x).probeOut.inflight['1']
      assert.deepEqual([f.acked.length, f.digests.length, tupleOf(s, x).probeOut.done, probeDuty(s, x)?.from], [old.length, old.length, false, '2'], 'acknowledged in full, and it completes nothing: the duty stands')
    }
    if (order === 'the old acknowledgement first') await deliverOld()
    const sent = (await A.holder.resume(t += 1000)).outbound.filter((o) => o.type === PROBE)
    s = await read(A)
    assert.deepEqual([sent.length > 0, tupleOf(s, x).probeOut.seq, Object.keys(tupleOf(s, x).probeOut.inflight).includes('2')], [true, '2', true], 'the probe of sequence 2 goes out')
    if (order === 'the new probe first') await deliverOld()
    const acks = []
    for (const o of sent) { const got = await C.holder.receive(o.envelope, t += 1000); assert.equal(got.disposition, 'unique'); acks.push(...got.outbound.filter((y) => y.type === ACK)) }
    for (const a of acks) assert.equal((await A.holder.receive(a.envelope, t += 1000)).disposition, 'unique')
    s = await read(A)
    assert.deepEqual([tupleOf(s, x).probeOut.done, tupleOf(s, x).probeOut.inflight, probeDuty(s, x)], [true, {}, undefined], 'completed, and the duty ended')
    assert.deepEqual([await contactIds(A), stateViolations(s)], [ids, []])
    // carried on, the two tuples are one relationship on both sides
    for (let k = 0; k < 4; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
    assert.deepEqual([await shape(A), await shape(C)], [[{ tuples: ['P', 'x'], head: (await shape(A))[0].head }], [{ tuples: ['P', 'x'], head: (await shape(A))[0].head }]])
  })
}

test('recognition-begin: a head that completed its probe long ago sends it once more — both chained under the earlier rule and the probes they kept have aged out. Each begins: the head, whose probe is done, owes it again from the next sequence; it goes out, and its acknowledgement ends the duty on a tuple whose probe was done before', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + 100 * DAY
  for (const p of w.both) { p.holder = await opened(p); await p.holder.tick(t) }
  assert.deepEqual((await Promise.all(w.both.map(read))).flatMap(tuplesOf).filter((q) => q.probeIn.kept !== null), [], 'no probe is kept any more')
  const x = A.sides.x.label
  assert.deepEqual([tupleOf(await read(A), x).probeOut.done, tupleOf(await read(A), x).probeOut.seq], [true, '1'])
  await begins(C, t += 1000, 'C'); await begins(A, t += 1000, 'A')
  assert.deepEqual([probeDuty(await read(A), x).from, probeDuty(await read(A), A.sides.P.label)], ['2', undefined], 'the head owes its probe again, the tuple it replaced does not')
  const sent = (await A.holder.resume(t += 1000)).outbound.filter((o) => o.type === PROBE)
  assert.ok(sent.length > 0)
  const acks = []
  for (const o of sent) acks.push(...(await C.holder.receive(o.envelope, t += 1000)).outbound.filter((y) => y.type === ACK))
  for (const a of acks) assert.equal((await A.holder.receive(a.envelope, t += 1000)).disposition, 'unique')
  const s = await read(A)
  assert.deepEqual([tupleOf(s, x).probeOut.done, tupleOf(s, x).probeOut.seq, probeDuty(s, x), stateViolations(s)], [true, '2', undefined, []])
  assert.ok(tupleOf(await read(C), C.sides.x.label).probeIn.kept !== null, 'and the counterpart keeps it')
})

// ── eight an hour ──────────────────────────────────────────────────────

test('recognition-begin: thirty heads send their probe once more, eight an hour — a holder with thirty relationships whose tuples were opened with a candidate begins: every head owes its probe from sequence 1, the first eight at once, eight more each hour, in the order of their labels. A resume at the start sends the probes of eight tuples and names a time no later than the next hour; an hour later eight more have gone', { timeout: 240_000 }, async () => {
  const seedA = seedOf(0x31), seedB = seedOf(0x32)
  const keys = seedKeys(seedA), theirs = seedKeys(seedB)
  const store = new InMemoryStore()
  const b = stateBuilder({ at: T0 }).community(await digestBytes(new Uint8Array(32).fill(0x71)), '1')
  const labels = []
  for (let i = 0; i <= 30; i++) {
    const n = new Uint8Array(32); new DataView(n.buffer).setUint32(0, 0x9000 + i)
    const label = 'pair/' + await digestBytes(n)
    const own = await keys.anchorOf(label), cp = await theirs.anchorOf(label)
    labels.push(label)
    // the first tuple was opened with nobody to name; every later one names it
    b.relationship(`r-${i}`, { contactId: `c-${i}`, tuples: [{ ownPairLabel: label, counterpartAnchor: cp.anchor, counterpartKeyAgreement: cp.keyAgreement, rkid: own.keyAgreement, candidates: i === 0 ? [] : [labels[0]] }] })
  }
  await store.commit(null, b.build())
  const h = await createHolder({ store, keys }, { modules: [continuityTestModule], invariants: true })
  const t = T0 + DAY
  assert.equal((await h.act(RECOGNITION_BEGIN, {}, t)).ok, true)
  const s = (await store.read()).state
  const owing = labels.slice(1).sort()
  assert.deepEqual(owing.map((l) => [probeDuty(s, l)?.from, probeDuty(s, l)?.dueAt]), owing.map((_, i) => ['1', t + Math.floor(i / 8) * HOUR]))
  assert.equal(probeDuty(s, labels[0]), undefined, 'a head opened with no candidate sends nothing')
  const to = (out) => [...new Set(out.filter((o) => o.type === PROBE).map((o) => o.recipient.rkid))].length
  const first = await h.resume(t)
  assert.deepEqual([to(first.outbound), first.nextDueAt <= t + HOUR], [8, true])
  const sentTo = (x) => new Set(Object.values(x.outbox).filter((it) => it.type === PROBE).map((it) => it.recipient.rkid)).size
  assert.equal(sentTo((await store.read()).state), 8)
  await h.resume(t + HOUR)
  assert.equal(sentTo((await store.read()).state), 16)
  assert.deepEqual(stateViolations((await store.read()).state), [])
})

// ── one side alone ─────────────────────────────────────────────────────

test('recognition-begin: one side begins and the other follows the earlier rule — nothing heals and nothing breaks: what the side with the register hands over is a type the other does not take, and the mapping 0.1 of the other is one it does not take; each stays with the relationships it had. When the second begins too, the two tuples become one relationship on both sides', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const { A, C } = w
  let t = T1 + HOUR
  const at0 = [await shape(A), await shape(C)]
  await begins(A, t += 1000, 'A')
  const refused = { A: new Set(), C: new Set() }
  const seen = async (when) => {
    for (let round = 0; round < 8; round++) {
      const out = []
      for (const p of w.both) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return
      for (const o of out) {
        const to = w.owner(o.envelope.rkid)
        const got = await to.holder.receive(o.envelope, when)
        if (got.disposition === 'failed' && got.reason === 'unknown-type') refused[to.name].add(o.type)
        else if (got.disposition !== 'failed') for (const a of got.outbound) await w.owner(a.envelope.rkid).holder.receive(a.envelope, when)
      }
    }
  }
  for (let k = 0; k < 3; k++) await seen(t += HOUR)
  assert.deepEqual([[...refused.A], [...refused.C]], [[MAPPING_1], ['https://real-life.org/trust-tasks/spec/continuity-mapping/0.2']], 'each refuses the mapping of the other rule')
  assert.deepEqual([await shape(A), await shape(C)], at0, 'as it was on both sides')
  for (const p of w.both) assert.deepEqual(stateViolations(await read(p)), [])
  await begins(C, t += 1000, 'C')
  for (let k = 0; k < 4; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
  for (let k = 0; k < 2; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) }
  const [a, c] = [await shape(A), await shape(C)]
  assert.deepEqual([a.map((r) => r.tuples), c.map((r) => r.tuples), a[0].head], [[['P', 'x']], [['P', 'x']], c[0].head])
})

// ── the rules of the commit ────────────────────────────────────────────

test('recognition-begin: what the rules of the commit refuse — the start as the holder writes it is taken; a start that leaves a mapping 0.1 under way or a duty of it standing, that writes a relationship, or that is not the start the state before gives is not; an act fails a document of the holder only at the start, only a mapping 0.1, with its envelope and history kept; a probe duty says "once more" only from the start on and says the same while it stands; a duty of the mapping 0.1 leaves by no other act', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const A = w.A
  const t = T1 + HOUR
  A.holder = await opened(A)
  const before = await read(A)
  assert.equal((await A.holder.act(RECOGNITION_BEGIN, {}, t)).ok, true)
  const after = await read(A)
  const op = { kind: 'act', command: RECOGNITION_BEGIN, human: false, events: [] }
  const said = (b, a, o = op) => transitionViolations(b, a, o).map((v) => `${v.invariant}: ${v.detail}`)
  assert.deepEqual(said(before, after), [], 'the start as written')
  const closed = Object.keys(after.outbox).filter((d) => after.outbox[d].type === MAPPING_1 && open(before.outbox[d]) && !open(after.outbox[d]))
  const gone = Object.values(before.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping')
  assert.deepEqual([closed.length > 0, gone.length > 0], [true, true], 'the start closed a mapping 0.1 and ended a duty of it')
  const has = (list, part) => assert.ok(list.some((x) => x.includes(part)), `${part} — said: ${JSON.stringify(list)}`)
  const d0 = closed[0]
  // the start itself, doctored
  has(said(before, { ...after, outbox: { ...after.outbox, [d0]: before.outbox[d0] } }), `the mapping 0.1 ${d0} is still under way`)
  has(said(before, { ...after, duties: { ...after.duties, [gone[0].id]: gone[0] } }), 'a duty of the mapping 0.1 stands')
  const relId = Object.keys(after.relationships)[0]
  has(said(before, { ...after, relationships: { ...after.relationships, [relId]: { ...after.relationships[relId], memory: { note: 'x' } } } }), 'the start of the register wrote a relationship')
  const cId = Object.keys(after.contacts)[0]
  has(said(before, { ...after, contacts: { ...after.contacts, [cId]: { ...after.contacts[cId], petname: 'x' } } }), 'the start of the register wrote a contact')
  const { recognition: gone2, ...noDuty } = after.duties
  assert.ok(gone2 !== undefined, 'the start has a mapping to hand over')
  has(said(before, { ...after, duties: noDuty }), 'the register has a mapping to hand over and no duty stands for it')
  const f = after.recognition.register.facts
  has(said(before, { ...after, recognition: { ...after.recognition, register: { ...after.recognition.register, facts: { ...f, chainHeads: [f.tuples[0]] } } } }), 'began with other chainHeads')
  has(said(before, { ...after, recognition: { ...after.recognition, register: { ...after.recognition.register, facts: { ...f, probes: {} } } } }), 'it cannot be the start of')
  // what the start owes: the mapping over a chained pair whose keys are there (a state that holds a chain)
  const K = (await SCENARIOS['chain-closed']()).w.A
  K.holder = await opened(K)
  const b3 = await read(K)
  assert.equal((await K.holder.act(RECOGNITION_BEGIN, {}, t)).ok, true)
  const a3 = await read(K)
  const f3 = a3.recognition.register.facts, pair0 = Object.keys(f3.chained)[0]
  assert.ok(pair0 !== undefined && Object.hasOwn(f3.owed, pair0))
  const { [pair0]: _o, ...owed } = f3.owed
  const { [pair0]: _p, ...pairs } = a3.recognition.register.pairs
  const { recognition: _d, ...dutiesLess } = a3.duties
  // nothing is taken on that is no chained pair and no hit
  has(said(b3, { ...a3, recognition: { ...a3.recognition, register: { ...a3.recognition.register, facts: { ...f3, owed: { ...f3.owed, 'pair/zy+pair/zz': ['pair/zz'] } } } } }), 'taken on, which is no chained pair and no hit')
  assert.deepEqual([said(b3, a3), said(b3, { ...a3, duties: dutiesLess, recognition: { ...a3.recognition, register: { ...a3.recognition.register, pairs, facts: { ...f3, owed } } } })], [[], [`recognition: the register began without the mapping over ${pair0} taken on`]])
  // how the document ends
  const last = after.outbox[d0].history.at(-1)
  assert.deepEqual([last.status, last.reason, after.outbox[d0].nextAttemptAt, after.outbox[d0].envelope, after.outbox[d0].history.slice(0, -1)], ['failed', 'task-expired', undefined, before.outbox[d0].envelope, before.outbox[d0].history])
  const ended = (item) => said(before, { ...after, outbox: { ...after.outbox, [d0]: item } })
  has(ended({ ...after.outbox[d0], history: [...before.outbox[d0].history, { ...last, reason: 'unroutable' }] }), `${d0}: failed by the act`)
  has(ended({ ...after.outbox[d0], nextAttemptAt: t + HOUR }), `${d0}: failed by the act`)
  has(ended({ ...after.outbox[d0], history: [last] }), `${d0}: failed by the act`)
  has(ended({ ...after.outbox[d0], envelope: { ...after.outbox[d0].envelope, nonce: 'AAAAAAAAAAAAAAAA' } }), `${d0}: failed by the act`)
  // a mapping 0.1 ended by an act that begins nothing
  has(said(before, { ...before, commitSeq: after.commitSeq, lastWhen: after.lastWhen, outbox: { ...before.outbox, [d0]: after.outbox[d0] } }), `${d0}: failed by the act`)
  // the duty of a mapping 0.1 leaves by no other act
  const { [gone[0].id]: __, ...fewer } = before.duties
  has(said(before, { ...before, commitSeq: after.commitSeq, lastWhen: after.lastWhen, duties: fewer }), `${gone[0].id} (continuity) disappeared`)
  // "once more": from the start on, and the same while it stands (a state whose start owes a probe once more)
  const C = (await SCENARIOS['probe-open']()).w.C
  C.holder = await opened(C)
  const b2 = await read(C)
  assert.equal((await C.holder.act(RECOGNITION_BEGIN, {}, t)).ok, true)
  const a2 = await read(C)
  const next = { ...a2, commitSeq: String(BigInt(a2.commitSeq) + 1n) }
  const dz = Object.values(a2.duties).find((d) => d.from !== undefined)
  assert.ok(dz !== undefined, 'the start owes a probe once more')
  assert.deepEqual([said(b2, a2), said(a2, next, { kind: 'tick' })], [[], []])
  // (and another document of the holder ended in the commit of the start)
  const other = Object.keys(b2.outbox).find((d) => b2.outbox[d].type !== MAPPING_1 && open(b2.outbox[d]))
  assert.ok(other !== undefined)
  const { nextAttemptAt: _, ...rest } = b2.outbox[other]
  has(said(b2, { ...a2, outbox: { ...a2.outbox, [other]: { ...rest, history: [...rest.history, last] } } }), `${other}: failed by the act`)
  has(said(a2, { ...next, duties: { ...next.duties, [dz.id]: { ...dz, from: '7' } } }, { kind: 'tick' }), 'the first sequence of the probe that goes out once more changed')
  // the start itself names the sequence above the one the tuple sent, on the heads the rule names, and no other
  for (const from of ['1', '999']) has(said(b2, { ...a2, duties: { ...a2.duties, [dz.id]: { ...dz, from } } }), `the probe goes out once more from ${from}, and the start names 2`)
  has(said(b2, { ...a2, duties: { ...a2.duties, [dz.id]: (({ from: _f, ...d }) => d)(dz) } }), 'the probe goes out once more from nowhere, and the start names 2')
  // the duty is the probe duty of that head in its relationship
  const idle = tuplesOf(a2).find((q) => q.ownPairLabel !== dz.tuple)
  has(said(b2, { ...a2, duties: { ...a2.duties, [dz.id]: { ...dz, tuple: idle.ownPairLabel } } }), 'is not the probe duty of the head')
  has(said(b2, { ...a2, duties: { ...a2.duties, [dz.id]: { ...dz, relId: 'r-nowhere' } } }), 'is not the probe duty of the head')
  // a duty this library does not know: replaced by the start it is a violation; one that appears, and one that
  // stands with whatever it says under `from`, is none (and the rules do not throw on it)
  const foreign = { ...b2.duties[dz.id], v: 2, from: { opaque: 1 } }
  const b2f = { ...b2, duties: { ...b2.duties, [dz.id]: foreign } }
  has(said(b2f, a2), `${dz.id}: a duty the start does not know was rewritten by it`)
  assert.deepEqual(said(b2f, { ...a2, duties: { ...a2.duties, [dz.id]: structuredClone(foreign) } }), [])
  assert.deepEqual(said(a2, { ...next, duties: { ...next.duties, 'continuity:probe:pair/zz': { kind: 'continuity', v: 2, id: 'continuity:probe:pair/zz', from: { opaque: 1 } } } }, { kind: 'tick' }), [])
  // (a rule of the start alone: a module's duty of a kind the codec does not know is rewritten by its handler in any later commit)
  const bump = (n) => ({ kind: 'bump', v: 1, id: 'b1', n })
  assert.deepEqual(said({ ...a2, duties: { ...a2.duties, b1: bump(1) } }, { ...next, duties: { ...next.duties, b1: bump(2) } }, { kind: 'act', command: 'bump.more', human: false, events: [] }), [])
  has(said(b2, { ...a2, duties: { ...a2.duties, [`continuity:probe:${idle.ownPairLabel}`]: { ...dz, id: `continuity:probe:${idle.ownPairLabel}`, tuple: idle.ownPairLabel, from: '1' } } }), 'and the start names no such probe')
  const { from: ___, ...plain } = dz
  has(said(a2, { ...next, duties: { ...next.duties, [dz.id]: plain } }, { kind: 'tick' }), 'lost its first sequence')
  has(said({ ...a2, duties: { ...a2.duties, [dz.id]: plain } }, next, { kind: 'tick' }), 'a probe goes out once more without the start of the register')
})

test('recognition-begin: the engine closes what a transition names, and the rules say which — a command that names a document already terminal, or one that is not in the outbox, fails and commits nothing; one that names a document still under way that is no mapping 0.1 at the start is closed by the engine and refused by the rules of the commit', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['probe-open']()
  const A = w.A
  const closing = { name: 'closing-test', commands: { 'test.close': { human: false, apply: (state, _p, input) => ({ state, close: input.digests }) } } }
  const h = await createHolder({ store: A.store, keys: A.keys }, { modules: [continuityTestModule, closing], invariants: true })
  const s = await read(A)
  const done = Object.keys(s.outbox).find((d) => !open(s.outbox[d])), under = Object.keys(s.outbox).find((d) => open(s.outbox[d]))
  assert.ok(done !== undefined && under !== undefined)
  const t = T1 + HOUR
  await assert.rejects(h.act('test.close', { digests: [done] }, t), /cannot be closed/)
  await assert.rejects(h.act('test.close', { digests: ['uEiAAAA'] }, t), /cannot be closed/)
  await assert.rejects(h.act('test.close', { digests: [under, under] }, t), /cannot be closed/)
  await assert.rejects(h.act('test.close', { digests: [under] }, t), /failed by the act test.close without a rule/)
  assert.deepEqual((await read(A)).outbox, s.outbox, 'nothing was committed')
})

// ── what the start does not take, and what stands through a head that moves ──

test('recognition-begin: a kept probe that cannot be read stops the start — the key of a tuple that keeps a probe does not answer, though it is not retired: the command fails and nothing is committed (the start is not built on a probe nobody read)', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const A = w.A
  const s = await read(A)
  const kept = tuplesOf(s).find((q) => q.probeIn.kept !== null)
  assert.ok(kept !== undefined)
  const keys = { ...A.keys, agree: (rkid, ...rest) => (rkid === kept.rkid ? Promise.resolve({ status: 'unavailable' }) : A.keys.agree(rkid, ...rest)) }
  const h = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const v = (await A.store.read()).version
  await assert.rejects(h.act(RECOGNITION_BEGIN, {}, T1 + HOUR), /cannot be read, the key of the tuple does not answer/)
  assert.equal((await A.store.read()).version, v)
})

test('recognition-begin: the duty of a probe that goes out once more is not overwritten where the relationships follow the register — a state in which a tuple with such a duty still standing does not lead and has not completed its probe, while the register names it the head: the projection lets it lead and leaves the duty with its first sequence (a duty that ran while its tuple did not lead has ended, and is not opened again for a tuple that completed a probe)', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const A = w.A
  const t = T1 + 100 * DAY
  A.holder = await opened(A); await A.holder.tick(t)
  await begins(A, t + 1000, 'A')
  const s = await read(A)
  const x = A.sides.x.label, P = A.sides.P.label
  assert.equal(probeDuty(s, x).from, '2')
  // the same state with the other tuple leading and x's probe not yet completed: the register names x
  const relId = Object.keys(s.relationships).find((id) => s.relationships[id].tuples.length === 2)
  const rel = s.relationships[relId]
  const moved = { ...s, relationships: { ...s.relationships, [relId]: { ...rel, activeHead: P, tuples: rel.tuples.map((q) => (q.ownPairLabel === x ? { ...q, deactivated: true, probeOut: { ...q.probeOut, done: false } } : { ...q, deactivated: false })) } } }
  const p = projected(moved, 10n ** 18n - 1n)
  assert.deepEqual([p.state.relationships[relId].activeHead, probeDuty(p.state, x)], [x, probeDuty(s, x)])
  // and so is a duty this library does not know under that id
  const { from: _from, ...rest } = probeDuty(s, x)
  const foreign = { ...rest, v: 2, more: 'of a later version' }
  const p2 = projected({ ...moved, duties: { ...moved.duties, [foreign.id]: foreign } }, 10n ** 18n - 1n)
  assert.deepEqual([p2.state.relationships[relId].activeHead, p2.state.duties[foreign.id]], [x, foreign])
})

test('recognition-begin: a duty of a version this library does not know, at the start — in the place of a mapping duty of the earlier rule it is left as it is, byte for byte, and the holder begins. Where it stands under an id the start needs, the probe duty of a head that is to probe once more or the duty that hands the mappings over, the start fails and nothing is committed: the earlier rule is not ended where what replaces it could not run', { timeout: 120_000 }, async () => {
  for (const [name, step] of [['flow-open', 'mapping'], ['probe-open', 'probe'], ['flow-open', 'recognition']]) {
    const { w } = await SCENARIOS[name]()
    const A = w.A
    const { state, version } = await A.store.read()
    const d = step === 'recognition' ? { kind: 'recognition', id: 'recognition' } : Object.values(state.duties).find((x) => x.kind === 'continuity' && x.step === step)
    assert.ok(d !== undefined, `${name}: a ${step} duty stands`)
    const foreign = { ...d, v: 2, more: 'of a later version' }
    assert.equal((await A.store.commit(version, { ...state, duties: { ...state.duties, [d.id]: foreign } })).ok, true)
    const h = await opened(A)
    const v0 = (await A.store.read()).version
    if (step === 'mapping') {
      assert.equal((await h.act(RECOGNITION_BEGIN, {}, T1 + HOUR)).ok, true, name)
      const s = await read(A)
      assert.deepEqual([s.duties[d.id], s.recognition !== undefined, stateViolations(s)], [foreign, true, []], name)
      continue
    }
    await assert.rejects(h.act(RECOGNITION_BEGIN, {}, T1 + HOUR), /the start cannot begin, a duty/, `${name}: ${step}`)
    assert.deepEqual([(await A.store.read()).version, (await read(A)).recognition], [v0, undefined], 'nothing committed')
    // (the earlier rule goes on as it did)
    await h.resume(T1 + 2 * HOUR)
    assert.deepEqual((await read(A)).duties[d.id], foreign)
  }
})

test('recognition-begin: the two sides kept unlike probes and begin far apart — under the earlier rule one probe arrived and the other was lost: one side keeps a probe, the other none. One begins, the other 91 days later, in either order: carried, both hold the two tuples in one relationship under the same head', { timeout: 240_000 }, async () => {
  for (const first of ['A', 'C']) {
    const { w } = await SCENARIOS['probe-open']()
    const { A, C } = w
    let t = T1 + HOUR
    // A's probe reaches C and is acknowledged; C's is lost
    const sA = await read(A)
    const acks = []
    for (const [, it] of Object.entries(sA.outbox).filter(([, it]) => it.type === PROBE)) acks.push(...(await C.holder.receive(it.envelope, t)).outbound)
    for (const a of acks) await A.holder.receive(a.envelope, t)
    assert.deepEqual([tuplesOf(await read(A)).filter((q) => q.probeIn.kept !== null).length, tuplesOf(await read(C)).filter((q) => q.probeIn.kept !== null).length], [0, 1])
    const people = first === 'A' ? [A, C] : [C, A]
    await begins(people[0], t += 1000, `${first} first`)
    for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
    t += 91 * DAY
    for (const p of people) await p.holder.tick(t)
    await carry(people, t)
    await begins(people[1], t += 1000, `${first} first, the other`)
    for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
    for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
    const [a, c] = [await shape(A), await shape(C)]
    assert.deepEqual([a.map((r) => r.tuples), c.map((r) => r.tuples), a[0].head], [[['P', 'x']], [['P', 'x']], c[0].head], `${first} first`)
  }
})

test('recognition-begin: the acknowledgement of a probe sent before does not touch a duty this library does not know — a probe of sequence 1 is under way, the holder begins, and the probe duty of its head is then one of version 2 (once plain, once with something of its own under `from`). The probe reaches the counterpart and its acknowledgement comes back: it is taken and the probe is completed, and the duty stands as it was, byte for byte; every commit is one the rules take', { timeout: 120_000 }, async () => {
  for (const more of [{ more: 'of a later version' }, { from: 'future' }]) {
    const { w } = await SCENARIOS['probe-open']()
    const { A, C } = w
    const { state, version } = await A.store.read()
    const x = A.sides.x.label
    void version
    const old = probesOn(state, x)
    A.holder = await opened(A)
    let t = T1 + HOUR
    assert.equal((await A.holder.act(RECOGNITION_BEGIN, {}, t)).ok, true)
    // (as a later library would leave it: the duty of the head in another version)
    const began = await A.store.read()
    const d = probeDuty(began.state, x)
    const foreign = { ...d, v: 2, ...more }
    assert.equal((await A.store.commit(began.version, { ...began.state, duties: { ...began.state.duties, [d.id]: foreign } })).ok, true)
    A.holder = await opened(A)
    const acks = []
    for (const [, it] of old) acks.push(...(await C.holder.receive(it.envelope, t += 1000)).outbound.filter((o) => o.type === ACK))
    assert.ok(acks.length > 0)
    for (const a of acks) assert.equal((await A.holder.receive(a.envelope, t += 1000)).disposition, 'unique')
    const s = await read(A)
    assert.deepEqual([s.duties[d.id], tupleOf(s, x).probeOut.done, stateViolations(s)], [foreign, true, []], JSON.stringify(more))
    // and a resume leaves it too
    await A.holder.resume(t += HOUR)
    assert.deepEqual((await read(A)).duties[d.id], foreign)
  }
  // the probe sent before fails instead (the horizon): the duty is not made due, it stands as it was
  const { w } = await SCENARIOS['probe-open']()
  const A = w.A
  const { state, version } = await A.store.read()
  void state; void version
  A.holder = await opened(A)
  assert.equal((await A.holder.act(RECOGNITION_BEGIN, {}, T1 + HOUR)).ok, true)
  const began = await A.store.read()
  const d = probeDuty(began.state, A.sides.x.label)
  const foreign = { ...d, v: 2, more: 'of a later version' }
  assert.equal((await A.store.commit(began.version, { ...began.state, duties: { ...began.state.duties, [d.id]: foreign } })).ok, true)
  A.holder = await opened(A)
  await A.holder.resume(T1 + 8 * DAY)
  const s = await read(A)
  assert.deepEqual([probesOn(s, A.sides.x.label).map(([, it]) => it.history.at(-1).status), s.duties[d.id]], [['failed'], foreign])
  // the register's own writers leave a duty they do not know under their id
  const held = { ...s, duties: { ...s.duties, recognition: { kind: 'recognition', v: 2, id: 'recognition', more: 'x' } } }
  assert.deepEqual([readOwed(held) === held, withDuty(held, T1 + 9 * DAY) === held], [true, true])
})
