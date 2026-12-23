#!/usr/bin/env node
// The holder's openings (trust/openings.ts, codec 15): a tuple's candidates
// are not kept as a list in it; they follow from the number of its opening
// and the stretches in which the other tuples led.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continuityTestModule, InMemoryStore } from '../dist/testing.js'
import { stateViolations, transitionViolations, encodeState } from '../dist/internal.js'
import { noOpenings, withOpening, withLead, withoutLead, ledAt, leads, candidatesAt, namedAt, openedAs } from '../dist/trust/openings.js'
import { candidatesOf } from '../dist/trust/state.js'
import { seedKeys, digestBytes } from '../dist/index.js'
import { T0, settle, person, scanned, opts } from './holder-fixture.mjs'

const DAY = 86_400_000
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

test('openings: the n-th tuple opened is number n and leads from it; its candidates are the tuples that led just before; a tuple that stops leading after opening k is a candidate of tuples up to number k and of none after', () => {
  let o = noOpenings()
  o = withOpening(o, 'a'); o = withOpening(o, 'b'); o = withOpening(o, 'c')
  assert.deepEqual([o.count, o.led], [3, { a: [1], b: [2], c: [3] }])
  assert.deepEqual([candidatesAt(o, 'a'), candidatesAt(o, 'b'), candidatesAt(o, 'c')], [[], ['a'], ['a', 'b']])
  // b stops leading after the third opening (a union): the bound is 3
  o = withoutLead(o, 'b')
  assert.deepEqual([o.led.b, leads(o, 'b'), leads(o, 'a')], [[2, 3], false, true])
  assert.deepEqual(candidatesAt(o, 'c'), ['a', 'b'], 'what c was opened with stays')
  o = withOpening(o, 'd')
  assert.deepEqual(candidatesAt(o, 'd'), ['a', 'c'], 'd was opened when b no longer led')
  assert.deepEqual([namedAt(o, 'c', 'b'), namedAt(o, 'd', 'b'), namedAt(o, 'd', 'd'), namedAt(o, 'd', 'never'), namedAt(o, 'never', 'a')], [true, false, false, false, false])
  assert.deepEqual([openedAs(o, 'd'), openedAs(o, 'never')], [4, null])
  assert.throws(() => withOpening(o, 'a'), /was opened before/)
  assert.throws(() => withLead(o, 'never'), /was never opened/)
})

test('openings: a tuple that leads again gets a further stretch; a change in the commit of an opening has the bound of that opening; several changes between two openings are the one that stands at the end', () => {
  let o = noOpenings()
  for (const l of ['a', 'b', 'c']) o = withOpening(o, l)
  // after opening 3: b stops, a stops, b leads again: between two openings only the end counts
  o = withoutLead(o, 'b'); o = withoutLead(o, 'a'); o = withLead(o, 'b')
  assert.deepEqual(o.led, { a: [1, 3], b: [2], c: [3] }, 'b never stopped: its stretch goes on')
  o = withOpening(o, 'd')
  assert.deepEqual(candidatesAt(o, 'd'), ['b', 'c'])
  // after opening 4: a leads again, then stops again before the next opening: no stretch of it is left open or added
  o = withLead(o, 'a')
  assert.deepEqual(o.led.a, [1, 3, 4])
  o = withoutLead(o, 'a')
  assert.deepEqual(o.led.a, [1, 3])
  o = withLead(o, 'a'); o = withOpening(o, 'e')
  assert.deepEqual([o.led.a, candidatesAt(o, 'e'), candidatesAt(o, 'd')], [[1, 3, 4], ['a', 'b', 'c', 'd'], ['b', 'c']])
  // a tuple that stops in the commit of its own opening keeps the number of its opening
  o = withoutLead(o, 'e')
  assert.deepEqual([o.led.e, ledAt(o.led.e, 5), openedAs(o, 'e')], [[5, 5], false, 5])
  assert.equal(withoutLead(o, 'e'), o, 'one that does not lead is left as it is')
  assert.equal(withLead(o, 'a'), o, 'one that leads is left as it is')
})

const tuplesOfState = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
async function meet (A, B, t) {
  const { bundle } = await scanned(A, B, t)
  const seen = new Set((await B.h.prompts()).map((p) => p.id))
  const got = await B.h.receive(bundle.envelope, t + 2000)
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 3000))
  await settle([A, B], [...got.outbound, ...d.outbound], t + 4000)
}

test('openings: a holder — a tuple it opens keeps no list of candidates, its candidates by the openings are the tuples that led, and it has no prior candidates; when a contact departs, the tuples opened while it led still have it as a candidate and a tuple opened after does not; the entry of the departed tuple stays, closed', { timeout: 60_000 }, async () => {
  const A = await person(0x41, { modules: [continuityTestModule] })
  const others = [await person(0x42, { modules: [continuityTestModule] }), await person(0x43, { modules: [continuityTestModule] }), await person(0x44, { modules: [continuityTestModule] })]
  let t = T0 + 1000
  await meet(A, others[0], t); await meet(A, others[1], t += DAY)
  const s2 = await A.read()
  const [first, second] = s2.entryOrder.heads.map((id) => s2.relationships[id].tuples[0])
  assert.deepEqual([first.candidates, second.candidates], [undefined, undefined], 'no list in the tuple')
  assert.deepEqual([candidatesOf(s2, first), candidatesOf(s2, second), second.priorCandidates.map((p) => p.ownPairLabel)], [[], [first.ownPairLabel], []])
  assert.deepEqual([s2.openings.count, s2.openings.led[first.ownPairLabel], s2.openings.led[second.ownPairLabel]], [2, [1], [2]])
  // the first contact departs
  const c = (await A.h.contacts()).find((x) => x.id === s2.relationships[s2.entryOrder.heads[0]].contactId)
  assert.equal((await A.h.depart(c.id, opts(t += 1000))).ok, true)
  await meet(A, others[2], t += DAY)
  const s3 = await A.read()
  const third = tuplesOfState(s3).find((q) => q.ownPairLabel !== second.ownPairLabel)
  assert.deepEqual(tuplesOfState(s3).length, 2)
  assert.deepEqual([candidatesOf(s3, tuplesOfState(s3).find((q) => q.ownPairLabel === second.ownPairLabel)), candidatesOf(s3, third)], [[first.ownPairLabel], [second.ownPairLabel]], 'the second still names the departed one, the third does not')
  assert.deepEqual([s3.openings.count, s3.openings.led[first.ownPairLabel]], [3, [1, 2]], 'the entry of the departed tuple stays, closed at the count that stood')
  assert.deepEqual(stateViolations(s3), [])
})

test('openings: what a holder with the register keeps per tuple does not grow with the contacts — 40 contacts that never answer: no tuple and no entry of the register holds a list of candidates, the openings hold one number per tuple, and each further contact adds the same to the encoded state (outbox and journal apart), give or take a little', { timeout: 300_000 }, async () => {
  const A = await person(0x51, { modules: [continuityTestModule], store: new InMemoryStore() })
  assert.equal((await A.read()).recognition.phase, 'active')
  const NEW_TUPLE = 'continuity.newTuple'
  let t = T0 + 1000
  const sizes = []
  for (let i = 0; i < 40; i++) {
    // a counterpart that never answers: its anchor and key from a seed of its own
    const label = 'pair/' + await digestBytes(new Uint8Array(32).fill(i + 1))
    const peer = await seedKeys(new Uint8Array(64).fill(0x60 + i)).anchorOf(label)
    const r = await A.h.act(NEW_TUPLE, { relId: `r-${i}`, contactId: `c-${i}`, ownPairLabel: label, counterpartAnchor: peer.anchor, counterpartKeyAgreement: peer.keyAgreement }, t += 1000)
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300))
    const s = await A.read()
    // (the outbox holds the probes each tuple owes; they are not what is measured here)
    sizes.push(encodeState({ ...s, outbox: {}, acts: {} }).length)
  }
  const s = await A.read()
  const tuples = tuplesOfState(s)
  assert.equal(tuples.length, 40)
  assert.ok(tuples.every((q) => q.candidates === undefined && q.priorCandidates.length === 0), 'no list in any tuple')
  assert.deepEqual(s.recognition.register.facts.candidates, {}, 'no list in the register')
  assert.ok(Object.values(s.openings.led).every((b) => b.length === 1), 'one number per tuple')
  assert.deepEqual(candidatesOf(s, tuples.find((q) => s.openings.led[q.ownPairLabel][0] === 40)).length, 39)
  const steps = sizes.slice(1).map((x, i) => x - sizes[i])
  const early = Math.max(...steps.slice(2, 8)), late = Math.max(...steps.slice(-6))
  assert.ok(late <= early + 64, `the fortieth contact adds as much as the fifth: ${early} then, ${late} now`)
  assert.deepEqual(stateViolations(s), [])
})

test('openings: the invariants hold them — a state whose openings do not say who leads, lack a tuple, or hold bounds that fall or pass the count is refused; so is a commit in which the count falls, an entry leaves, or what an entry said of the time before changes', { timeout: 60_000 }, async () => {
  const A = await person(0x45, { modules: [continuityTestModule] }), B = await person(0x46, { modules: [continuityTestModule] }), C = await person(0x47, { modules: [continuityTestModule] })
  await meet(A, B, T0 + 1000); await meet(A, C, T0 + DAY)
  const s = await A.read()
  const [l1, l2] = s.entryOrder.heads.map((id) => s.relationships[id].tuples[0].ownPairLabel)
  assert.deepEqual(stateViolations(s), [])
  const of = (led, count = s.openings.count) => stateViolations({ ...s, openings: { count, led } }).filter((v) => v.invariant === 'openings').map((v) => v.detail)
  const led = s.openings.led
  assert.ok(of({ ...led, [l1]: [1, 2] }).some((d) => d.includes('leads and its stretch is closed')))
  assert.ok(of({ ...led, 'pair/left': [1] }, 3).some((d) => d.includes('does not lead and its stretch is open')), 'an entry of a tuple no longer held is closed')
  assert.deepEqual(of({ ...led, 'pair/left': [3, 3] }, 3), [], 'closed, it stays')
  assert.ok(of({ [l1]: led[l1] }).some((d) => d.includes('is held and was never opened')))
  assert.ok(of({ ...led, [l2]: [3] }).some((d) => d.includes('pass the count')))
  assert.ok(of({ ...led, [l2]: [2, 1, 2] }).some((d) => d.includes('fall')))
  assert.ok(of({ ...led, [l2]: [1] }).some((d) => d.includes('under the number 1 of another tuple')))
  // from one commit to the next
  const moved = (openings) => transitionViolations(s, { ...s, commitSeq: String(BigInt(s.commitSeq) + 1n), openings }, { kind: 'resume' }).filter((v) => v.invariant === 'openings').map((v) => v.detail)
  assert.deepEqual(moved(s.openings), [])
  assert.ok(moved({ count: 1, led }).some((d) => d.includes('the count fell')))
  assert.ok(moved({ count: 2, led: { [l2]: led[l2] } }).some((d) => d.includes(`the entry of ${l1} left`)))
  assert.ok(moved({ count: 2, led: { ...led, [l1]: [2] } }).some((d) => d.includes('changed')), 'the number of an opening')
  assert.ok(moved({ count: 3, led }).some((d) => d.includes('the count rose by 1')), 'a count that rises without an opening')
  // what an entry said of the time before is not rewritten by bounds added among the old ones: A led when B was
  // opened, and a commit may not say afterwards that it did not
  const rewritten = { count: 2, led: { ...led, [l1]: [1, 1, 2] } }
  assert.deepEqual(of(rewritten.led), [], 'as a state alone it says nothing wrong: who leads now is right')
  assert.ok(moved(rewritten).some((d) => d.includes('changed')), 'the commit that writes it is refused')
  // an entry new in a commit is that of a tuple opened in it
  assert.ok(moved({ count: 3, led: { ...led, 'pair/nobody': [3, 3] } }).some((d) => d.includes('are new, the tuples opened are')))
  // a stretch that ended before the count that stands does not open again as if it had not
  const closed = { ...s, openings: { count: 3, led: { ...led, [l1]: [1, 2], 'pair/x': [3] } } }
  assert.ok(transitionViolations(closed, { ...closed, openings: { count: 3, led: { ...closed.openings.led, [l1]: [1] } } }, { kind: 'resume' }).some((v) => v.invariant === 'openings' && v.detail.includes('changed')))
})

test('openings: against a list kept beside them — tuples opened, two relationships united, the head moved back to a tuple that led before, the state encoded and read again, a contact departed: for every tuple held at the end, its candidates by the openings are the tuples that led when it was opened, as a second reader noted them then', async () => {
  const { openTuple, depart, encodeState: enc, decodeState } = await import('../dist/internal.js')
  const { unite, lead } = await import('../dist/trust/unite.js')
  const BOUND = 10n ** 18n - 1n
  const oracle = {}
  // the openings alone: `unite` and `lead` move the relationships and not the recognition register, so the state
  // is one whose start is pending (it holds no register yet) and nothing here is entered into a register
  let s = { ...(await (await person(0x48, { modules: [continuityTestModule] })).read()), recognition: { phase: 'pending' } }, n = 0, t = T0
  const heads = (st) => Object.values(st.relationships).flatMap((r) => r.tuples.filter((q) => !q.deactivated).map((q) => q.ownPairLabel)).sort(cmp)
  const open = (name) => {
    const label = `pair/${name}`
    oracle[label] = heads(s)
    s = openTuple(s, { relId: `r-${name}`, contactId: `c-${name}`, ownPairLabel: label, counterpartAnchor: `did:key:z6Mk${name}`, counterpartKeyAgreement: `z6LS${name}` }, `z6LSown${name}${n++}`, t += 1000).state
  }
  const check = (when) => {
    for (const q of Object.values(s.relationships).flatMap((r) => r.tuples)) assert.deepEqual(candidatesOf(s, q), oracle[q.ownPairLabel], `${when}: ${q.ownPairLabel}`)
    assert.deepEqual(stateViolations(s).filter((v) => v.invariant === 'openings'), [], when)
  }
  open('a'); open('b'); open('c')
  s = unite(s, 'r-a', 'r-b', 'pair/b', BOUND).state            // a and b one relationship, b leads
  open('d')
  assert.deepEqual(oracle['pair/d'], ['pair/b', 'pair/c'])
  s = lead(s, 'r-a', 'pair/a').state                             // the head moves back to a
  open('e')
  assert.deepEqual(oracle['pair/e'], ['pair/a', 'pair/c', 'pair/d'])
  check('before the restart')
  s = decodeState(enc(s))
  open('f')
  s = lead(s, 'r-a', 'pair/b').state; s = lead(s, 'r-a', 'pair/a').state   // away and back between two openings
  open('g')
  assert.deepEqual(oracle['pair/g'], ['pair/a', 'pair/c', 'pair/d', 'pair/e', 'pair/f'])
  check('after the restart')
  assert.deepEqual(s.openings.led['pair/a'], [1, 3, 4], 'a led, stopped after the third opening, leads again since the fourth')
  s = depart(s, { contactId: 'c-c' }, BOUND, t += 1000).state
  open('h')
  assert.deepEqual([oracle['pair/h'].includes('pair/c'), candidatesOf(s, Object.values(s.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === 'pair/d')).includes('pair/c')], [false, true])
  check('after a departure')
})

test('openings: states built for tests say who leads — the state builder closes the stretch of a tuple a later call replaced, and the sample state counts its tuples; a union of two sides\' facts holds each side\'s candidates as lists', async () => {
  const { stateBuilder } = await import('../dist/testing.js')
  const { sampleState } = await import('../dist/fixtures.js')
  const { unionFacts, admitted, noFacts } = await import('../dist/trust/recognition.js')
  const spec = (l) => ({ contactId: 'c1', tuples: [{ ownPairLabel: l, counterpartAnchor: 'did:key:z6Mkx', counterpartKeyAgreement: 'z6LSx', rkid: 'z6LSown' + l.slice(-1) }] })
  const b = stateBuilder().relationship('r', spec('pair/a')).relationship('r', spec('pair/b')).build()
  assert.deepEqual([b.openings.led, stateViolations(b).filter((v) => v.invariant === 'openings')], [{ 'pair/a': [1, 1], 'pair/b': [2] }, []])
  assert.deepEqual(stateViolations(sampleState()).filter((v) => v.invariant === 'openings'), [])
  const f = { ...noFacts(), tuples: ['a', 'b'], openings: { count: 2, led: { a: [1], b: [2] } } }
  assert.equal(admitted(f, 'a', 'b'), true)
  const u = unionFacts(f, noFacts())
  assert.deepEqual([admitted(u, 'a', 'b'), u.candidates, Object.hasOwn(u, 'openings')], [true, { a: [], b: ['a'] }, false])
})
