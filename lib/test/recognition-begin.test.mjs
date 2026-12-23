#!/usr/bin/env node
// trust/recognition-begin.ts: a holder begins to keep the recognition
// register on the stock the earlier rule left (trust-protocol#271, step
// 4b-3c c-2b). The stocks are those the earlier rule leaves, made by real
// holders of the published 0.51.0 (test/fixtures/gen-recognition-legacy.mjs,
// the scenarios alive); the start is the resume of this library opened over
// such a stock with the invariants on (the steps `recognition.settle` and
// `recognition.start`), and the documents are carried between the two.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, digestBytes, labeledContext, ecdh, unseal } from '../dist/index.js'
import { blindPrior, probeKeyOf } from '../dist/continuity.js'
import { xRawOfMk } from '../dist/crypto.js'
import { hitEntry } from '../dist/continuity-mapping.js'
import { continuityTestModule, InMemoryStore, stateBuilder } from '../dist/testing.js'
import { applyStart, prepareStart, recognitionOpening } from '../dist/trust/recognition-begin.js'
import { stateViolations, transitionViolations, decodeState, encodeState, depart as departPure } from '../dist/internal.js'
import { projected, readOwed, termsFor, withDeparted, withDuty } from '../dist/trust/recognition-wire.js'
import { withHits, withUpgrade } from '../dist/trust/recognition.js'
import { candidatesOf } from '../dist/trust/state.js'
import { SCENARIOS, NAMES, T0, T1, seedOf } from './fixtures/gen-recognition-legacy.mjs'

import { DAY, HOUR, MAPPING_1, open, read, tuplesOf, nameOf, shape, contactIds, carry, opened, begins } from './fixtures/begin-bench.mjs'
import { assertEnd, STARTS } from './fixtures/recognition-ends.mjs'

/** The state a store holds as this library reads it: a stock no commit of this library has written yet is decoded. */
const held = async (store) => decodeState(JSON.stringify((await store.read()).state))
/** A holder of this library over `store` resumes at `when` and makes the start. What the store held before (as this
 *  library reads it), the state the commit of the start wrote (before the resume's own commits), and the resume's
 *  result. */
async function started (store, keys, when) {
  const before = await held(store)
  const commits = []
  const recording = { read: () => store.read(), commit: async (v, st) => { commits.push(structuredClone(st)); return store.commit(v, st) } }
  const h = await createHolder({ store: recording, keys }, { modules: [continuityTestModule], invariants: true })
  const result = await h.resume(when)
  const at = commits.findIndex((st) => st.recognition.phase === 'active')
  assert.ok(at >= 0, 'the resume made the start')
  return { before, after: commits[at], result }
}
/** What the start step reads, for a call of it by itself (as the engine hands it over). */
const ctxOf = (snapshot, keys, when) => ({ snapshot, keys, when, crypto: globalThis.crypto, release: (k) => ({ status: 'live', label: snapshot.addresses.keys[k].label }) })

for (const name of NAMES) {
  for (const order of ['A', 'C']) {
    test(`recognition-begin: ${name}, ${order} begins first — each side begins on the state the earlier rule left: no relationship, contact or head moves by it, the rules hold and the holder opens again. With one side begun nothing breaks and no contact splits; with both, carried without loss, each side holds the other in one relationship, both lead the same tuple, and no contact was added`, { timeout: 240_000 }, async () => {
      const { w } = await SCENARIOS[name]()
      const people = order === 'A' ? [w.A, w.C] : [w.C, w.A]
      // soon after the scenario ended, while the probes the earlier rule kept are still kept
      let t = (name === 'chain-key-gone' ? T1 + 101 * DAY : T1 + HOUR)
      const at0 = {}
      for (const p of people) at0[p.name] = { contacts: (await contactIds(p)).length, rels: (await shape(p)).length }
      const shown0 = { A: await contactIds(w.A), C: await contactIds(w.C) }
      if (name === 'one-sided') assert.deepEqual([at0.A.rels, at0.C.rels], [2, 2], 'the two further meetings booked crosswise: each side holds the other in two relationships (trust-protocol#271)')
      await begins(people[0], t += 1000, `${name}: ${people[0].name}`, STARTS[name][people[0].name])
      // one side keeps the register, the other (the holder of 0.51.0) follows the earlier rule
      await carry(people, t += 1000)
      await carry(people, t += HOUR)
      for (const p of people) {
        assert.ok((await contactIds(p)).length <= at0[p.name].contacts && (await shape(p)).length <= at0[p.name].rels, `${name}: ${p.name} split nothing while one side had begun`)
        assert.deepEqual(stateViolations(await held(p.store)), [])
      }
      await begins(people[1], t += 1000, `${name}: ${people[1].name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 4; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
      // the end as it is written out per person (fixtures/recognition-ends.mjs): every shared tuple in one
      // relationship under the head the rule states, the other person shown once, everyone else as before
      await assertEnd(w, name, shown0)
    })
  }
}

// ── the probe that goes out once more ──────────────────────────────────

const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const probeDuty = (s, label) => Object.values(s.duties).find((d) => d.kind === 'continuity' && d.step === 'probe' && d.tuple === label)
const tupleOf = (s, label) => tuplesOf(s).find((q) => q.ownPairLabel === label)
const mappingsOpen = (s) => Object.keys(s.outbox).filter((d) => s.outbox[d].type === MAPPING_1 && open(s.outbox[d]))
const probesOn = (s, label) => Object.entries(s.outbox).filter(([, it]) => it.type === PROBE && it.recipient.rkid === tupleOf(s, label).rkid)

test('recognition-begin: begin, the probe once more, restart, the acknowledgement of the probe sent before, its acknowledgement — both sides sent their probe under the earlier rule and nothing arrived. A begins: the duty of its head says the first sequence that fulfils it, one above the one sent, and the tuple\'s probe state is as it was in the commit of the start; the resume that started sends the probe of the next sequence. The probe sent before reaches C and its acknowledgement comes back: recorded, and it completes nothing; the duty stands. C acknowledges the probe of the next sequence: the probe is completed and the duty ends. The contacts are those from before the start throughout, and every commit is one the rules take', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['probe-open']()
  const { A, C } = w
  let t = T1 + HOUR
  const x = A.sides.x.label
  const s0 = await read(A)
  const old = probesOn(s0, x)
  assert.deepEqual([tupleOf(s0, x).probeOut.seq, tupleOf(s0, x).probeOut.done, old.length], ['1', false, 1], 'a probe of sequence 1, one chunk, is under way')
  const ids = await contactIds(A)
  await begins(C, t += 1000, 'C')
  const { after: start, result } = await started(A.store, A.keys, t += 1000)
  assert.deepEqual([probeDuty(start, x).from, probeDuty(start, x).dueAt, tupleOf(start, x).probeOut], ['2', t, tupleOf(s0, x).probeOut], 'the duty names sequence 2; the probe state of the tuple is untouched')
  A.holder = await opened(A)                                                  // (the restart)
  let s = await read(A)
  const sent = result.outbound.filter((o) => o.type === PROBE)
  assert.deepEqual([sent.length > 0, tupleOf(s, x).probeOut.seq, Object.keys(tupleOf(s, x).probeOut.inflight).includes('2'), probeDuty(s, x).from], [true, '2', true, '2'], 'the probe of sequence 2 goes out in the resume that started')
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
  await deliverOld()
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

test('recognition-begin: a head that completed its probe long ago sends it once more — both chained under the earlier rule and the probes they kept have aged out. Each begins: the head, whose probe is done, owes it again from the next sequence; it goes out, and its acknowledgement ends the duty on a tuple whose probe was done before', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + 100 * DAY
  // (the holders of 0.51.0 the scenario left let the probes go)
  for (const p of w.both) await p.holder.tick(t)
  assert.deepEqual((await Promise.all(w.both.map(read))).flatMap(tuplesOf).filter((q) => q.probeIn.kept !== null), [], 'no probe is kept any more')
  const x = A.sides.x.label
  assert.deepEqual([tupleOf(await read(A), x).probeOut.done, tupleOf(await read(A), x).probeOut.seq], [true, '1'])
  await begins(C, t += 1000, 'C')
  const { result } = await begins(A, t += 1000, 'A')
  assert.deepEqual([probeDuty(await read(A), x).from, probeDuty(await read(A), A.sides.P.label)], ['2', undefined], 'the head owes its probe again, the tuple it replaced does not')
  // (the resume that started sends it)
  const sent = result.outbound.filter((o) => o.type === PROBE)
  assert.ok(sent.length > 0)
  const acks = []
  for (const o of sent) acks.push(...(await C.holder.receive(o.envelope, t += 1000)).outbound.filter((y) => y.type === ACK))
  for (const a of acks) assert.equal((await A.holder.receive(a.envelope, t += 1000)).disposition, 'unique')
  const s = await read(A)
  assert.deepEqual([tupleOf(s, x).probeOut.done, tupleOf(s, x).probeOut.seq, probeDuty(s, x), stateViolations(s)], [true, '2', undefined, []])
  assert.ok(tupleOf(await read(C), C.sides.x.label).probeIn.kept !== null, 'and the counterpart keeps it')
})

// ── eight an hour ──────────────────────────────────────────────────────

test('recognition-begin: thirty heads send their probe once more, eight an hour — a holder with thirty relationships whose tuples were opened with a candidate begins: every head owes its probe from sequence 1, the first eight at once, eight more each hour, in the order of their labels. The resume that starts sends the probes of eight tuples and names a time no later than the next hour; an hour later eight more have gone', { timeout: 240_000 }, async () => {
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
  const t = T0 + DAY
  const { after: s, result: first } = await started(store, keys, t)
  const h = await createHolder({ store, keys }, { modules: [continuityTestModule], invariants: true })
  const owing = labels.slice(1).sort()
  assert.deepEqual(owing.map((l) => [probeDuty(s, l)?.from, probeDuty(s, l)?.dueAt]), owing.map((_, i) => ['1', t + Math.floor(i / 8) * HOUR]))
  assert.equal(probeDuty(s, labels[0]), undefined, 'a head opened with no candidate sends nothing')
  const to = (out) => [...new Set(out.filter((o) => o.type === PROBE).map((o) => o.recipient.rkid))].length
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
  for (const p of w.both) assert.deepEqual(stateViolations(await held(p.store)), [])
  await begins(C, t += 1000, 'C')
  for (let k = 0; k < 4; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
  for (let k = 0; k < 2; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) }
  const [a, c] = [await shape(A), await shape(C)]
  assert.deepEqual([a.map((r) => r.tuples), c.map((r) => r.tuples), a[0].head], [[['P', 'x']], [['P', 'x']], c[0].head])
})

// ── the rules of the commit ────────────────────────────────────────────

test('recognition-begin: what the rules of the commit refuse — the start as the holder writes it is taken (from the stock before the resume, with what the settling ended in it); a start that leaves a mapping 0.1 under way or a duty of it standing, that writes a relationship, or that is not the start the state before gives is not; an act fails a document of the holder only in the steps that open a resume on a state whose start is pending, only a mapping 0.1, with its envelope and history kept; a probe duty says "once more" only from the start on and says the same while it stands; a duty of the mapping 0.1 leaves by no other act', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['flow-open']()
  const A = w.A
  const t = T1 + HOUR
  // the start as one commit on the stock: the settling and the start the resume committed, which is what the
  // commit of the start alone writes on a stock nothing settled (applyStart ends the earlier rule's mapping too)
  const one = (x) => ({ ...x.after, commitSeq: String(BigInt(x.before.commitSeq) + 1n) })
  const flow = await started(A.store, A.keys, t)
  const before = flow.before, after = one(flow)
  const op = { kind: 'act', command: 'recognition.start', human: false, events: [] }
  const other = { kind: 'act', command: 'unrelated', human: false, events: [] }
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
  const chain = await started(K.store, K.keys, t)
  const b3 = chain.before, a3 = one(chain)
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
  // a mapping 0.1 ended by an act that is not a step of the start
  has(said(before, { ...before, commitSeq: after.commitSeq, lastWhen: after.lastWhen, outbox: { ...before.outbox, [d0]: after.outbox[d0] } }, other), `${d0}: failed by the act unrelated`)
  // the duty of a mapping 0.1 leaves by no other act
  const { [gone[0].id]: __, ...fewer } = before.duties
  has(said(before, { ...before, commitSeq: after.commitSeq, lastWhen: after.lastWhen, duties: fewer }, other), `${gone[0].id} (continuity) disappeared`)
  // "once more": from the start on, and the same while it stands (a state whose start owes a probe once more)
  const C = (await SCENARIOS['probe-open']()).w.C
  const probe = await started(C.store, C.keys, t)
  const b2 = probe.before, a2 = one(probe)
  const next = { ...a2, commitSeq: String(BigInt(a2.commitSeq) + 1n) }
  const dz = Object.values(a2.duties).find((d) => d.from !== undefined)
  assert.ok(dz !== undefined, 'the start owes a probe once more')
  assert.deepEqual([said(b2, a2), said(a2, next, { kind: 'tick' })], [[], []])
  // (and another document of the holder ended in the commit of the start)
  const underway = Object.keys(b2.outbox).find((d) => b2.outbox[d].type !== MAPPING_1 && open(b2.outbox[d]))
  assert.ok(underway !== undefined)
  const { nextAttemptAt: _, ...rest } = b2.outbox[underway]
  has(said(b2, { ...a2, outbox: { ...a2.outbox, [underway]: { ...rest, history: [...rest.history, last] } } }), `${underway}: failed by the act`)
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

test('recognition-begin: a kept probe that cannot be read stops the start — the key of a tuple that keeps a probe does not answer, though it is not retired: the preparation of the start fails with that reason and the step names a day to come back; the resume succeeds, the start stays pending and nothing changes but what the resume does besides (the acknowledgements due go out again): the start is not built on a probe nobody read, and nothing of the earlier rule is left to settle', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const A = w.A
  const s = await held(A.store)
  const kept = tuplesOf(s).find((q) => q.probeIn.kept !== null)
  assert.ok(kept !== undefined)
  const keys = { ...A.keys, agree: (rkid, ...rest) => (rkid === kept.rkid ? Promise.resolve({ status: 'unavailable' }) : A.keys.agree(rkid, ...rest)) }
  const when = T1 + HOUR
  await assert.rejects(prepareStart(ctxOf(s, keys, when)), /cannot be read, the key of the tuple does not answer/)
  assert.deepEqual(await recognitionOpening['recognition.start'].prepare(ctxOf(s, keys, when)), { kind: 'later', again: when + 86_400_000 })
  const h = await createHolder({ store: A.store, keys }, { modules: [continuityTestModule], invariants: true })
  const r = await h.resume(when)
  assert.deepEqual(r.outbound.filter((o) => o.type !== ACK), [], 'only acknowledgements go out')
  const after = await held(A.store)
  const but = ({ commitSeq: _c, lastWhen: _l, effects: _e, ...rest }) => rest
  assert.deepEqual([after.recognition, but(after)], [{ phase: 'pending' }, but(s)], 'the start pending, nothing else changed')
})

test('recognition-begin: the duty of a probe that goes out once more is not overwritten where the relationships follow the register — a state in which a tuple with such a duty still standing does not lead and has not completed its probe, while the register names it the head: the projection lets it lead and leaves the duty with its first sequence (a duty that ran while its tuple did not lead has ended, and is not opened again for a tuple that completed a probe)', { timeout: 120_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const A = w.A
  const t = T1 + 100 * DAY
  await A.holder.tick(t)                                                     // (the holder of 0.51.0 lets the probes go)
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

test('recognition-begin: a duty of a version this library does not know, at the start — in the place of a mapping duty of the earlier rule it is left as it is, byte for byte, and the holder begins. Where it stands under an id the start needs, the probe duty of a head that is to probe once more or the duty that hands the mappings over, the commit of the start refuses with that reason: the resume succeeds, the start stays pending and the state is as before apart from what the settling ended, the foreign duty as it was', { timeout: 120_000 }, async () => {
  for (const [name, step] of [['flow-open', 'mapping'], ['probe-open', 'probe'], ['flow-open', 'recognition']]) {
    const { w } = await SCENARIOS[name]()
    const A = w.A
    const { state, version } = await A.store.read()
    const d = step === 'recognition' ? { kind: 'recognition', id: 'recognition' } : Object.values(state.duties).find((x) => x.kind === 'continuity' && x.step === step)
    assert.ok(d !== undefined, `${name}: a ${step} duty stands`)
    const foreign = { ...d, v: 2, more: 'of a later version' }
    assert.equal((await A.store.commit(version, { ...state, duties: { ...state.duties, [d.id]: foreign } })).ok, true)
    const h = await opened(A)
    const before = await held(A.store)
    if (step === 'mapping') {
      await h.resume(T1 + HOUR)
      const s = await read(A)
      assert.deepEqual([s.duties[d.id], s.recognition.phase === 'active', stateViolations(s)], [foreign, true, []], name)
      continue
    }
    // the reason, at the commit of the start
    const prep = await prepareStart(ctxOf(before, A.keys, T1 + HOUR))
    assert.throws(() => applyStart(before, prep, T1 + HOUR), /the start cannot begin, a duty/, `${name}: ${step}`)
    await h.resume(T1 + HOUR)
    const s = await held(A.store)
    // what the settling ends: the duties of the mapping 0.1 (of this library's version) and its documents under way
    const unsettled = (x) => ({ relationships: x.relationships, contacts: x.contacts, entryOrder: x.entryOrder, addresses: x.addresses, openings: x.openings, recognition: x.recognition, duties: Object.fromEntries(Object.entries(x.duties).filter(([, y]) => !(y.kind === 'continuity' && y.step === 'mapping' && y.v === 1))) })
    assert.deepEqual([unsettled(s), mappingsOpen(s)], [unsettled(before), []], `${name}: ${step}: pending, nothing else changed`)
    assert.equal(s.recognition.phase, 'pending')
    // (and a later resume leaves the foreign duty as it is)
    await h.resume(T1 + 2 * HOUR)
    assert.deepEqual((await held(A.store)).duties[d.id], foreign)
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

test('recognition-begin: the acknowledgement of a probe sent before does not touch a duty this library does not know — a probe of sequence 1 is under way, the holder begins, and the probe duty of its head is then one of version 2 (once plain, once with something of its own under `from`; written into the state of the commit of the start, before the resume sent anything). The probe reaches the counterpart and its acknowledgement comes back: it is taken and the probe is completed, and the duty stands as it was, byte for byte; every commit is one the rules take', { timeout: 120_000 }, async () => {
  for (const more of [{ more: 'of a later version' }, { from: 'future' }]) {
    const { w } = await SCENARIOS['probe-open']()
    const { A, C } = w
    const { state, version } = await A.store.read()
    const x = A.sides.x.label
    void version
    const old = probesOn(state, x)
    let t = T1 + HOUR
    const { after: began } = await started(A.store, A.keys, t)
    // (as a later library would leave it: the duty of the head in another version)
    const d = probeDuty(began, x)
    const foreign = { ...d, v: 2, ...more }
    assert.equal((await A.store.commit((await A.store.read()).version, { ...began, duties: { ...began.duties, [d.id]: foreign } })).ok, true)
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
  const { after: began } = await started(A.store, A.keys, T1 + HOUR)
  const d = probeDuty(began, A.sides.x.label)
  const foreign = { ...d, v: 2, more: 'of a later version' }
  assert.equal((await A.store.commit((await A.store.read()).version, { ...began, duties: { ...began.duties, [d.id]: foreign } })).ok, true)
  A.holder = await opened(A)
  await A.holder.resume(T1 + 8 * DAY)
  const s = await read(A)
  assert.deepEqual([probesOn(s, A.sides.x.label).map(([, it]) => it.history.at(-1).status), s.duties[d.id]], [['failed'], foreign])
  // the register's own writers leave a duty they do not know under their id
  const other = { ...s, duties: { ...s.duties, recognition: { kind: 'recognition', v: 2, id: 'recognition', more: 'x' } } }
  assert.deepEqual([readOwed(other) === other, withDuty(other, T1 + 9 * DAY) === other], [true, true])
})

// ── a candidate that left ──────────────────────────────────────────────

/** A stock of the earlier rule with three relationships, each of one tuple, with counterparts nobody runs: the second
 *  was opened with the first as its candidate, the third with the first and the second (the state builder writes it
 *  with the start pending), and a holder of this library over it. */
async function three () {
  const keys = seedKeys(seedOf(0x41)), theirs = seedKeys(seedOf(0x42)), store = new InMemoryStore()
  const b = stateBuilder({ at: T0 }).community(await digestBytes(new Uint8Array(32).fill(0x72)), '1')
  const sides = []
  for (let i = 0; i < 3; i++) {
    const n = new Uint8Array(32); new DataView(n.buffer).setUint32(0, 0xa000 + i)
    const label = 'pair/' + await digestBytes(n)
    const own = await keys.anchorOf(label), cp = await theirs.anchorOf(label)
    sides.push({ label, own, cp })
    b.relationship(`r-${i}`, { contactId: `c-${i}`, tuples: [{ ownPairLabel: label, counterpartAnchor: cp.anchor, counterpartKeyAgreement: cp.keyAgreement, rkid: own.keyAgreement, candidates: sides.slice(0, i).map((x) => x.label).sort() }] })
  }
  await store.commit(null, b.build())
  return { store, keys, sides, seed: seedOf(0x41), theirSeed: seedOf(0x42), holder: await createHolder({ store, keys }, { modules: [continuityTestModule], invariants: true }) }
}

test('recognition-begin: a holder of the earlier rule that let a contact go begins — a later tuple was opened with the departed one as a candidate and still says so. The register holds the candidates that are held and no other; the tuple keeps its list as it was written. A head whose only candidate left sends no probe again; one with a candidate that stays sends its probe, and that probe names the candidate that stays and not the one that left', { timeout: 120_000 }, async () => {
  const w = await three()
  const [l0, l1, l2] = w.sides.map((x) => x.label)
  assert.equal((await w.holder.act('trust.depart', { contactId: 'c-0' }, T0 + 1000, { actId: 'gone-0' })).ok, true)
  const t = T0 + DAY
  const { after: s, result } = await started(w.store, w.keys, t)
  assert.deepEqual([tuplesOf(s).map((q) => q.candidates), s.recognition.register.facts.tuples, s.recognition.register.facts.candidates, stateViolations(s)],
    [[[l0], [l0, l1].sort()], [l1, l2].sort(), { [l1]: [], [l2]: [l1] }, []], 'the list at the tuple is history; the register names what is held')
  assert.deepEqual(Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => d.tuple), [l2], 'only the head with a candidate that stays')
  // the probe that goes out in the resume that started: opened with the counterpart's key, its values are the
  // blinded anchor of l1 and filling
  const out = result.outbound.filter((o) => o.type === 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1')
  assert.equal(out.length, 1)
  const cp = await labeledContext(w.theirSeed, l2), own = await labeledContext(w.seed, l2)
  const doc = (await unseal(out[0].envelope, cp.x.priv)).document
  const k = await probeKeyOf(await ecdh(own.x.priv, xRawOfMk(w.sides[2].cp.keyAgreement)), own.anchor, w.sides[2].cp.anchor)
  const blinded = async (label) => blindPrior(k, (await labeledContext(w.seed, label)).anchor)
  assert.deepEqual([doc.payload.body.blinded.includes(await blinded(l1)), doc.payload.body.blinded.includes(await blinded(l0))], [true, false])
})

test('recognition-begin: the register without the tuples of a relationship that left is a state the holder opens — three relationships kept apart under the register; the first, which the others were opened with, is taken from the register (`withDeparted`): the register and the own anchors lose its tuple, the candidates of the others no longer name it, and with the relationship gone too the state passes the rules and the codec, and a holder opens over it and runs', { timeout: 120_000 }, async () => {
  const w = await three()
  await w.holder.resume(T0 + DAY)
  const { state, version } = await w.store.read()
  assert.equal(state.recognition.phase, 'active')
  const [l0, l1, l2] = w.sides.map((x) => x.label)
  // the register alone: with the relationship still there it is not a state
  const { state: bare, docs } = withDeparted(state, [l0])
  assert.deepEqual([bare.recognition.register.facts.tuples, Object.keys(bare.recognition.anchors).sort(), bare.recognition.register.facts.candidates, docs], [[l1, l2].sort(), [l1, l2].sort(), { [l1]: [], [l2]: [l1] }, []])
  assert.ok(stateViolations(bare).some((v) => v.invariant === 'recognition'), 'the register without the tuple and the relationships with it: not a state')
  assert.equal(withDeparted(bare, [l0]).state, bare, 'departed again: the state it was')
  // the departure as the holder's function gives it
  const clean = departPure(state, { contactId: 'c-0' }, 10n ** 18n - 1n).state
  assert.deepEqual([clean.recognition, stateViolations(clean)], [bare.recognition, []])
  assert.deepEqual(decodeState(encodeState(clean)), clean)
  assert.equal((await w.store.commit(version, clean)).ok, true)
  const again = await createHolder({ store: w.store, keys: w.keys }, { modules: [continuityTestModule], invariants: true })
  await again.resume(T0 + 2 * DAY); await again.tick(T0 + 3 * DAY)
  assert.deepEqual(stateViolations((await w.store.read()).state), [])
})
