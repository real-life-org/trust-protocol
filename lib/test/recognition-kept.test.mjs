#!/usr/bin/env node
// recognition-kept: what a tuple keeps from codec 9 on for recognition as a
// rule over facts (trust/recognition.ts): its candidates as opened, and the
// counterpart's highest completed probe. Here: a later probe takes the
// kept one's place and an earlier one does not; a kept probe leaves with
// the first tick after its time; and the invariants that
// hold both (invariants.ts, `tuples` and `salts`), each seen broken on a
// state that breaks exactly it. The runs of two holders that meet again
// are in recognition-legacy.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stateViolations, transitionViolations } from '../dist/testing.js'
import { KEPT_PROBE_MS, retainKept, keptDeadlines } from '../dist/trust/continuity.js'
import { world, T1, NOW } from './fixtures/gen-recognition-legacy.mjs'

const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const DAY = 86_400_000
const tupleOf = async (p, name) => Object.values((await p.store.read()).state.relationships).flatMap((r) => r.tuples).find((t) => t.ownPairLabel === p.sides[name].label)
const details = (vs) => vs.map((v) => `${v.invariant}: ${v.detail}`)

/** A and C, both on this library, met again (x); A's first probe reached C and its acknowledgement was lost. */
async function probed (tag) {
  const w = await world(tag, { libs: { A: NOW, C: NOW } })
  await w.meet('x', T1)
  const first = (await w.A.holder.resume(T1)).outbound.filter((o) => o.type === PROBE)
  assert.equal(first.length, 1, 'one chunk')
  const got = await w.C.holder.receive(first[0].envelope, T1 + 1)
  assert.equal(got.disposition, 'unique')
  return { w, first }
}

test('recognition-kept: the probe that completes is kept with its sequence and the time it completed; the sender\'s next probe takes its place, and the earlier one, delivered again, changes nothing', async () => {
  const { w, first } = await probed('kept-again')
  const one = (await tupleOf(w.C, 'x')).probeIn
  assert.deepEqual([one.hwm, one.kept.probe, one.kept.at, one.kept.blinded.length], ['1', '1', T1 + 1, 256])
  assert.equal((await tupleOf(w.C, 'P')).probeIn.kept, null, 'no probe arrived on P')
  // nothing came back to A: its probe duty sends a fresh probe, the next sequence, fresh padding (6710, 6830)
  let second = []
  for (let d = 1; d <= 30 && !second.length; d++) second = (await w.A.holder.resume(T1 + d * DAY)).outbound.filter((o) => o.type === PROBE)
  assert.equal(second.length, 1, 'a second probe went out')
  const got = await w.C.holder.receive(second[0].envelope, T1 + 40 * DAY)
  assert.equal(got.disposition, 'unique')
  const two = (await tupleOf(w.C, 'x')).probeIn
  assert.deepEqual([two.hwm, two.kept.probe, two.kept.at, two.kept.blinded.length], ['2', '2', T1 + 40 * DAY, 256])
  const shared = two.kept.blinded.filter((b) => one.kept.blinded.includes(b))
  assert.equal(shared.length, 1, 'the two probes share the one blinded candidate, P; the padding is fresh')
  // the first probe again, as a retry of its document and as a document of its own digest would be: nothing moves
  await w.C.holder.receive(first[0].envelope, T1 + 41 * DAY)
  const after = (await tupleOf(w.C, 'x')).probeIn
  assert.deepEqual([after.hwm, after.kept.probe, after.kept.at], ['2', '2', T1 + 40 * DAY])
  assert.equal(JSON.stringify(after.kept.blinded) === JSON.stringify(two.kept.blinded), true)
})

test('recognition-kept: a kept probe leaves with the first tick after KEPT_PROBE_MS (90 days) since it completed, and the timer names that moment; the highest completed sequence stays, and a probe of that sequence is still refused', async () => {
  const { w, first } = await probed('kept-leaves')
  const at = (await tupleOf(w.C, 'x')).probeIn.kept.at
  const end = at + KEPT_PROBE_MS
  assert.equal(KEPT_PROBE_MS, 90 * DAY)
  await w.C.holder.tick(end)
  assert.equal((await tupleOf(w.C, 'x')).probeIn.kept.at, at, 'at its time it is still kept')
  // the timer contract: among the times the holder asks to be woken at is the first moment after
  let due = (await w.C.holder.resume(end)).nextDueAt
  for (let i = 0; i < 50 && due !== null && due <= end; i++) { await w.C.holder.tick(due); due = (await w.C.holder.resume(due)).nextDueAt }
  assert.equal(due, end + 1, 'the next thing due is the kept probe\'s end')
  await w.C.holder.tick(end + 1)
  const after = (await tupleOf(w.C, 'x')).probeIn
  assert.deepEqual([after.kept, after.hwm], [null, '1'])
  const again = await w.C.holder.receive(first[0].envelope, end + 2)
  assert.notEqual(again.disposition, 'unique', 'the probe of the sequence already completed completes nothing again')
  assert.equal((await tupleOf(w.C, 'x')).probeIn.kept, null)
})

test('recognition-kept: many probes whose time is over leave in one tick; a relationship that lets none go is the object it was', async () => {
  const { w } = await probed('kept-many')
  const state = structuredClone((await w.C.store.read()).state)
  const relX = state.relationships['r-A-x']
  const kept = relX.tuples[0].probeIn.kept
  // 400 more relationships like x, each with a kept probe of its own time; every second one is not over yet
  const N = 2000
  for (let i = 0; i < N; i++) {
    const r = structuredClone(relX)
    r.id = `r-more-${i}`
    r.tuples[0].ownPairLabel = `pair/more-${i}`
    r.tuples[0].probeIn.kept.at = kept.at + (i % 2 ? 10 * DAY : 0)
    state.relationships[r.id] = r
  }
  const when = kept.at + KEPT_PROBE_MS + 1
  // how often the relationships are gone through as a whole, counted instead of timed: a copy of them for every
  // probe let go would be a thousand passes
  let passes = 0
  const counted = { ...state, relationships: new Proxy(state.relationships, { ownKeys: (o) => { passes++; return Reflect.ownKeys(o) } }) }
  retainKept(counted, when)
  const after = retainKept(state, when)
  const left = Object.values(after.relationships).filter((r) => r.tuples[0].probeIn.kept !== null).map((r) => r.id)
  assert.equal(left.length, N / 2)
  assert.equal(left.every((id) => after.relationships[id] === state.relationships[id]), true, 'untouched relationships are not copied')
  assert.equal(after.relationships['r-A'] === state.relationships['r-A'], true)
  assert.equal(state.relationships['r-A-x'].tuples[0].probeIn.kept !== null, true, 'the state given is not written')
  assert.equal(retainKept(after, when) === after, true, 'nothing over: the same state object')
  assert.deepEqual([...new Set(keptDeadlines(after))], [kept.at + 10 * DAY + KEPT_PROBE_MS + 1])
  assert.ok(passes <= 8, `retainKept over ${N + 2} relationships went through all of them ${passes} times`)
  // and no copy of what it has made so far for every probe either, which the count above does not see (after the
  // first copy the passes are over plain objects): eight times the relationships take about eight times the work, not
  // sixty-four times. Measured as the processor time of this process, the least of three runs each, and held as a
  // ratio: other work on the machine moves both alike
  const large = structuredClone(state)
  for (let i = N; i < 8 * N; i++) {
    const r = structuredClone(relX)
    r.id = `r-more-${i}`
    r.tuples[0].ownPairLabel = `pair/more-${i}`
    r.tuples[0].probeIn.kept.at = kept.at + (i % 2 ? 10 * DAY : 0)
    large.relationships[r.id] = r
  }
  const cpu = (st) => Math.min(...[0, 1, 2].map(() => { const c = process.cpuUsage(); retainKept(st, when); const d = process.cpuUsage(c); return d.user + d.system }))
  const small = cpu(state), big = cpu(large)
  assert.ok(big < 32 * small, `retainKept over eight times the relationships took ${(big / small).toFixed(1)} times the processor time (${(small / 1000).toFixed(1)} ms, ${(big / 1000).toFixed(1)} ms)`)
})

test('recognition-kept: the invariants hold what is kept. A kept probe is the highest completed one; it is not dropped, lowered or rewritten; the candidates of a held tuple do not change; a tuple opens with the labels of its prior-candidate set and no kept probe', async () => {
  const { w } = await probed('kept-invariants')
  const state = (await w.C.store.read()).state
  const x = w.C.sides.x.label
  const op = { kind: 'resume' }
  /** the next commit over the state, with C's tuple x changed */
  const withX = (fn) => {
    const s = structuredClone(state)
    s.commitSeq = String(BigInt(s.commitSeq) + 1n)
    for (const r of Object.values(s.relationships)) for (const t of r.tuples) if (t.ownPairLabel === x) fn(t, s)
    return s
  }
  assert.deepEqual(details(stateViolations(state)), [], 'the state as the library left it')
  assert.deepEqual(details(transitionViolations(state, withX(() => {}), op)), [], 'and a commit that changes nothing')

  // one state
  const lower = withX((t) => { t.probeIn.kept.probe = '0' })
  assert.deepEqual(details(stateViolations(withX(() => {}))), [])
  assert.deepEqual(details(stateViolations(lower)).filter((d) => d.includes('kept')), [`salts: r-A-x/${x}: the kept probe 0 is not the highest completed one (1)`])

  // a commit over a held tuple
  const broken = (after) => details(transitionViolations(state, after, op))
  assert.deepEqual(broken(withX((t) => { t.candidates = [] })), [`tuples: ${x}: the candidates as opened changed`])
  assert.deepEqual(broken(withX((t) => { t.candidates = ['pair/another'] })), [`tuples: ${x}: the candidates as opened changed`])
  assert.deepEqual(broken(withX((t) => { t.probeIn.kept = null })), [`salts: ${x}: the kept probe was dropped before its time`], 'dropped by something that is no tick')
  // a tick drops it after its time and not at it
  const kept = state.relationships['r-A-x'].tuples[0].probeIn.kept
  const ticked = (lastWhen) => details(transitionViolations(state, withX((t, s) => { t.probeIn.kept = null; s.lastWhen = lastWhen }), { kind: 'tick' }))
  assert.deepEqual(ticked(kept.at + KEPT_PROBE_MS), [`salts: ${x}: the kept probe was dropped before its time`])
  assert.deepEqual(ticked(kept.at + KEPT_PROBE_MS + 1), [])
  assert.deepEqual(broken(withX((t) => { t.probeIn.kept.at += 1 })), [`salts: ${x}: the kept probe 1 changed`])
  assert.deepEqual(broken(withX((t) => { t.probeIn.kept.blinded = t.probeIn.kept.blinded.slice(1) })), [`salts: ${x}: the kept probe 1 changed`])
  // any one value of it, the sequence, the time, the length and the first value left as they were
  assert.deepEqual(broken(withX((t) => { t.probeIn.kept.blinded[1] += 'x' })), [`salts: ${x}: the kept probe 1 changed`])
  assert.deepEqual(broken(withX((t) => { t.probeIn.kept.blinded[255] += 'x' })), [`salts: ${x}: the kept probe 1 changed`])
  // a probe that left does not come back: only a probe that completes is kept, and that raises the sequence
  const left = withX((t) => { t.probeIn.kept = null })
  left.commitSeq = String(BigInt(state.commitSeq) - 1n)
  assert.deepEqual(details(transitionViolations(left, state, op)), [`salts: ${x}: a probe is kept that did not complete in this commit`])
  assert.deepEqual(details(transitionViolations(left, state, { kind: 'tick' })), [`salts: ${x}: a probe is kept that did not complete in this commit`])
  // from a kept probe 2 back to 1
  const higher = withX((t) => { t.probeIn.hwm = '2'; t.probeIn.kept.probe = '2' })
  higher.commitSeq = String(BigInt(state.commitSeq) - 1n)
  assert.deepEqual(details(transitionViolations(higher, state, op)).filter((d) => d.includes('kept')), [`salts: ${x}: the kept probe fell`])
  // and forward is a commit like any: the next probe completed
  const next = Array.from({ length: 256 }, (_, i) => 'u' + String(i).padStart(3, '0'))
  assert.deepEqual(details(transitionViolations(state, withX((t) => { t.probeIn.hwm = '2'; t.probeIn.kept = { probe: '2', blinded: next, at: t.probeIn.kept.at + 5 } }), op)), [])
  // whole chunks, and at least one
  for (const blinded of [[], next.slice(1)]) {
    assert.deepEqual(details(stateViolations(withX((t) => { t.probeIn.kept.blinded = blinded }))), [`salts: r-A-x/${x}: the kept probe holds ${blinded.length} blinded values, not whole chunks of 256 (6670)`])
  }

  // a tuple new in the commit: the state before is the one without x
  const before = structuredClone(state)
  for (const [id, r] of Object.entries(before.relationships)) if (r.tuples.some((t) => t.ownPairLabel === x)) delete before.relationships[id]
  const fresh = (fn) => details(transitionViolations(before, withX((t) => {
    // as opened: every scope empty
    t.probeIn = { hwm: '0', lowerBound: '0', assembly: null, kept: null }
    t.continuityOut = { rev: '0', body: null, proof: null, sent: [], align: false, chosen: null, reported: null, aligned: false, due: null }
    fn(t)
  }), op)).filter((d) => d.startsWith('tuples: ') && d.includes('a new tuple carries'))
  assert.deepEqual(fresh(() => {}), [], 'opened with its candidates and no probe')
  assert.deepEqual(fresh((t) => { t.candidates = [] }), [`tuples: ${x}: a new tuple carries candidates (6250)`])
  assert.deepEqual(fresh((t) => { t.probeIn.kept = { probe: '0', blinded: [], at: 1 } }), [`tuples: ${x}: a new tuple carries probeIn (6250)`])
})
