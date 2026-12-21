#!/usr/bin/env node
// A holder that keeps the recognition register hands its mapping over
// (trust-protocol#271, step 4b-3a-3b-2): the duty seals every mapping that
// is due as a document of the type continuity-mapping/0.2 and writes the
// hand-over with it, the acknowledgement proves the pair from this side,
// a failure or a document the outbox let go frees the pair for another
// hand-over. With this two holders with the register recognise each other
// with nothing carried by the test: the case of trust-protocol#271.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { continuityTestModule, RECOGNITION_BEGIN, InMemoryStore, stateBuilder } from '../dist/testing.js'
import { digestBytes } from '../dist/index.js'
import { stateViolations, transitionViolations, findContact } from '../dist/internal.js'
import { nextHandOver, recognitionDuty, withLife } from '../dist/trust/recognition-wire.js'
import { T0, settle, person, scanned, opts } from './holder-fixture.mjs'

const DAY = 86_400_000, HOUR = 3_600_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

async function holder (fill, store = new InMemoryStore()) {
  const p = await person(fill, { modules: [continuityTestModule], store })
  if ((await p.read()).recognition.phase !== 'active') assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
  return Object.assign(p, { fill })
}
const tuplesOfState = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)

/** A scans the card B shows; the bundle is returned undelivered. Each side's tuple of the encounter is found by
 *  the anchors: the scanner's is opened now, the displayer's when the bundle reaches it. */
async function scan (A, B, t) {
  const was = new Set(tuplesOfState(await A.read()).map((q) => q.ownPairLabel))
  const { bundle } = await scanned(A, B, t)
  const a = tuplesOfState(await A.read()).find((q) => !was.has(q.ownPairLabel))
  return { bundle, a: a.ownPairLabel, anchorA: (await A.keys.anchorOf(a.ownPairLabel)).anchor }
}
/** The bundle reaches the displayer, who confirms; what follows is returned to be carried. */
async function take (B, enc, t) {
  const seen = new Set((await B.h.prompts()).map((p) => p.id))
  const got = await B.h.receive(enc.bundle.envelope, t)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 300))
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 1000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300))
  enc.b = tuplesOfState(await B.read()).find((q) => q.counterpartAnchor === enc.anchorA).ownPairLabel
  return [...got.outbound, ...d.outbound]
}

/** What a holder holds, by the encounters: the relationships as sets of encounter indices, each with the index
 *  of its head; `side`: which end of an encounter is this holder's. */
function picture (s, encs, side) {
  const index = (label) => encs.findIndex((e) => e[side] === label)
  return Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => ({ tuples: r.tuples.map((q) => index(q.ownPairLabel)).sort(), head: index(r.activeHead) })).sort((x, y) => x.tuples[0] - y.tuples[0])
}

/** Two holders at rest and agreed: the same relationships by encounter, each led by the tuple of the same
 *  encounter; every pair taken on is ended by its acknowledgement or by a path; no document under way, nothing
 *  to hand over now or later, no duty; the invariants hold. */
async function agreed (name, A, B, encs, t) {
  const sa = await A.read(), sb = await B.read()
  assert.deepEqual(picture(sa, encs, 'a'), picture(sb, encs, 'b'), `${name}: the same relationships and heads on both sides`)
  for (const [n, s] of [['A', sa], ['B', sb]]) {
    for (const [p, r] of Object.entries(s.recognition.register.pairs)) {
      assert.ok(r.closed !== null && ['acknowledged', 'path'].includes(r.closed.why), `${name} ${n}: ${p} ended by its acknowledgement or a path: ${JSON.stringify(r.closed)}`)
      assert.equal(r.out.flight, null, `${name} ${n}: no document of ${p} under way`)
    }
    assert.equal(nextHandOver(s, t), null, `${name} ${n}: nothing to hand over`)
    assert.equal(Object.hasOwn(s.duties, 'recognition'), false, `${name} ${n}: no duty`)
    assert.deepEqual(stateViolations(s), [], `${name} ${n}`)
  }
  return { sa, sb }
}

test('recognition-send: the case of trust-protocol#271 — two encounters of the same two holders, booked in opposite order on the two sides (each bundle reaches its displayer only after the other encounter was scanned): with nothing carried by the test, both end with one relationship of the two tuples, led by the tuple of the same encounter, one contact, every mapping acknowledged', { timeout: 60_000 }, async () => {
  const A = await holder(0xd0), B = await holder(0xd1)
  let t = T0 + 1000
  const e1 = await scan(B, A, t)                 // encounter 1: A shows, B scans; B books it first
  const e2 = await scan(A, B, t += 10_000)       // encounter 2: B shows, A scans; A books it first
  // the tuples by holder: e1 is {a: A's, b: B's}; scan() names the scanner's end `a`
  const out2 = await take(B, e2, t += 10_000)    // B books encounter 2 second
  const out1 = await take(A, e1, t += 10_000)    // A books encounter 1 second
  const encs = [{ a: e1.b, b: e1.a }, { a: e2.a, b: e2.b }]
  const sa0 = await A.read(), sb0 = await B.read()
  assert.deepEqual([sa0.entryOrder.heads.map((id) => sa0.relationships[id].tuples[0].ownPairLabel), sb0.entryOrder.heads.map((id) => sb0.relationships[id].tuples[0].ownPairLabel)], [[encs[1].a, encs[0].a], [encs[0].b, encs[1].b]], 'opposite order')
  const carried = await settle([A, B], [...out1, ...out2], t += 10_000)
  assert.ok(carried.filter((x) => x.o.type === MAPPING_2 && x.got.disposition === 'unique').length >= 1, 'a mapping 0.2 went over the wire and was taken')
  const { sa, sb } = await agreed('after everything was carried', A, B, encs, t)
  assert.deepEqual(picture(sa, encs, 'a').map((r) => r.tuples), [[0, 1]], 'one relationship of both tuples')
  assert.deepEqual([(await A.h.contacts()).length, (await B.h.contacts()).length], [1, 1], 'one contact on each side')
  for (const [was, s] of [[sa0, sa], [sb0, sb]]) for (const c of Object.values(was.contacts)) assert.ok(findContact(s, c.id), 'every contact id ever given resolves')
})

test('recognition-send: generated runs of two holders with the register — encounters in drawn directions, every document lost or doubled at random while the run lasts, restarts between; then everything is carried without loss, and the two agree: the same relationships by encounter, the same heads, every mapping acknowledged, nothing under way and nothing to hand over', { timeout: 300_000 }, async () => {
  const reached = { lost: 0, doubled: 0, mappings: 0, refusedDouble: 0, restart: 0, crossed: 0, three: 0 }
  for (let seed = 1; seed <= 5; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    let A = await holder(0xe0 + seed * 2), B = await holder(0xe1 + seed * 2)
    let t = T0 + 1000
    const encs = [], pending = []
    // the carrier: a document is lost with one chance in three while the run lasts (its sender's outbox sends it
    // again later), and one in four is delivered twice
    const lossy = async (out, when) => {
      // (a bundle not yet taken by its displayer is held back: its sender's outbox would deliver it at the next resume)
      const res = await settle([A, B], out, when, { keep: (o) => { if (pending.some((q) => q.enc.bundle.digest === o.digest)) return false; if (rnd(3) === 0) { reached.lost++; return false } return true } })
      for (const { o, got } of res) {
        if (o.type === MAPPING_2 && got.disposition === 'unique') reached.mappings++
        // every mapping that was taken is delivered a second time, and one other document in four
        if ((o.type === MAPPING_2 && got.disposition === 'unique') || rnd(4) === 0) {
          reached.doubled++
          const owner = Object.hasOwn((await A.read()).addresses.keys, o.envelope.rkid) ? A : B
          const again = await owner.h.receive(o.envelope, when)
          if (o.type === MAPPING_2 && got.disposition === 'unique') { assert.equal(again.disposition, 'duplicate-known', 'a mapping delivered twice is answered from the cache'); reached.refusedDouble++ }
        }
      }
    }
    const n = 2 + (seed % 2)
    for (let i = 0; i < n; i++) {
      const aScans = rnd(2) === 0
      const enc = aScans ? await scan(A, B, t) : await scan(B, A, t)
      pending.push({ enc, aScans })
      t += 10_000
      // the bundle reaches the displayer now, or after the next encounter was scanned (booked in crossed order)
      if ((seed + i) % 2 === 0 && i < n - 1) { reached.crossed++; continue }
      while (pending.length) {
        const q = pending.pop()
        const out = await take(q.aScans ? B : A, q.enc, t)
        encs.push(q.aScans ? { a: q.enc.a, b: q.enc.b } : { a: q.enc.b, b: q.enc.a })
        t += 10_000
        await lossy(out, t)
      }
      // (the number of documents a step carries varies with the keys drawn, and with it the drawings that follow:
      // what must be reached in every run is fixed, not drawn)
      if (i === 0) { A = await holder(A.fill, A.store); B = await holder(B.fill, B.store); reached.restart++ }
      t += HOUR
      await lossy([], t)
    }
    if (n === 3) reached.three++
    // the rest of the run: time passes, the outboxes and the duty send again, still with loss
    for (let k = 0; k < 4; k++) { t += [HOUR, 6 * HOUR, DAY, 2 * DAY][k]; await lossy([], t) }
    // now without loss, until nothing moves
    for (let k = 0; k < 6; k++) { t += DAY; await settle([A, B], [], t) }
    const { sa } = await agreed(`seed ${seed}`, A, B, encs, t)
    assert.deepEqual(picture(sa, encs, 'a').map((r) => r.tuples), [[...Array(n).keys()]], `seed ${seed}: all ${n} encounters are one relationship`)
    assert.equal((await A.h.contacts()).length, 1); assert.equal((await B.h.contacts()).length, 1)
  }
  for (const [k, v] of Object.entries(reached)) assert.ok(v > 0, `the runs reached "${k}": ${JSON.stringify(reached)}`)
})

/** Two holders with one complete encounter and a second one booked on both sides, whose documents of the given
 *  types never arrive while `lost` holds. */
async function twoEncounters (fa, fb, lost) {
  const A = await holder(fa), B = await holder(fb)
  let t = T0 + 1000
  const e1 = await scan(A, B, t)
  await settle([A, B], await take(B, e1, t += 10_000), t += 10_000)
  const e2 = await scan(A, B, t += 10_000)
  const out = await take(B, e2, t += 10_000)
  const mine = new Set(Object.keys((await A.read()).addresses.keys))
  await settle([A, B], out, t += 10_000, { keep: (o) => !lost(o, mine.has(o.envelope.rkid)) })
  return { A, B, encs: [{ a: e1.a, b: e1.b }, { a: e2.a, b: e2.b }], t }
}
/** The id of the contact entry of the relationship that holds the tuple `label`. */
const contactOf = (s, label) => Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === label)).contactId
const flights = (s) => Object.values(s.recognition.register.pairs).map((r) => r.out.flight)
const docsOf = (s) => Object.values(s.recognition.register.pairs).map((r) => r.out.docs)

test('recognition-send: a mapping whose document Delivery gives up is handed over again in a new document — every mapping 0.2 is lost for more than the outbox\'s horizon: the first document fails, the pair is free, the duty seals the same bytes anew, and once the wire carries again the two agree', { timeout: 60_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xd2, 0xd3, (o) => o.type === MAPPING_2)
  const s0 = await A.read()
  assert.deepEqual([docsOf(s0).map((d) => d.length), flights(s0).map((f) => f !== null)], [[1], [true]], 'handed over once, under way')
  const first = docsOf(s0)[0][0], artifact = Object.values(s0.recognition.register.pairs)[0].out.artifact
  assert.equal(s0.outbox[first].type, MAPPING_2)
  for (const dt of [HOUR, DAY, 3 * DAY, 4 * DAY]) await settle([A, B], [], t += dt, { keep: (o) => o.type !== MAPPING_2 })
  // the resume that gave the document up freed the pair and set the duty; the holder is told when to come back
  const given = await A.read()
  assert.deepEqual([flights(given), Object.hasOwn(given.duties, 'recognition')], [[null], true], 'given up: the pair is free and the duty stands')
  await settle([A, B], [], t += HOUR, { keep: (o) => o.type !== MAPPING_2 })
  const s1 = await A.read()
  const r1 = Object.values(s1.recognition.register.pairs)[0]
  assert.equal(r1.out.docs.length, 2, `a second document after the first was given up: ${JSON.stringify(r1.out)}`)
  assert.equal(r1.out.docs[0], first); assert.notEqual(r1.out.docs[1], first)
  assert.equal(r1.out.artifact, artifact, 'the same bytes')
  assert.equal(r1.out.flight, r1.out.docs[1], 'the new one is under way')
  assert.deepEqual(stateViolations(s1), [])
  for (let k = 0; k < 4; k++) await settle([A, B], [], t += DAY)
  await agreed('after the wire carried again', A, B, encs, t)
})

test('recognition-send: a hand-over ends with its document — the adapter reports the mapping delivered, the counterpart\'s acknowledgement never comes, and the tick lets the outbox item go: the pair is no longer waiting for it (no document under way), the document stays in its record, and nothing is handed over while the pair rests', { timeout: 60_000 }, async () => {
  let { A, B, t } = await twoEncounters(0xd4, 0xd5, (o) => o.type === MAPPING_2)
  const s0 = await A.read()
  const doc = flights(s0)[0]
  assert.ok(doc !== null)
  assert.equal((await A.h.report({ digest: doc, status: 'delivered', late: false }, t += 1000)).ok, true)
  assert.equal(flights(await A.read())[0], doc, 'a report of the adapter is no acknowledgement: the pair still waits')
  await A.h.tick(t += 89 * DAY)
  assert.equal(flights(await A.read())[0], doc, 'while the outbox holds the document')
  await A.h.tick(t += 3 * DAY)
  const s = await A.read()
  assert.equal(Object.hasOwn(s.outbox, doc), false, 'the outbox let it go')
  assert.deepEqual([flights(s), docsOf(s)], [[null], [[doc]]], 'the pair waits for nothing; the document is in its record')
  assert.deepEqual(stateViolations(s), [])
  void B
})

test('recognition-send: both sides at rest, and a sign of life — both lose every mapping for longer than a pair\'s term: each pair rests as a hit that lapsed, nothing is under way after the outbox gave up, and carrying without loss moves nothing; then one writes the other a message: the pair of the one who takes it is handed over once more, and both end with one relationship; a third encounter joins it', { timeout: 120_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xd6, 0xd7, (o) => o.type === MAPPING_2)
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, { keep: (o) => o.type !== MAPPING_2 }) }
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += DAY)
  for (const [n, P, side] of [['A', A, 'a'], ['B', B, 'b']]) {
    const s = await P.read(), rec = s.recognition.register
    assert.deepEqual(picture(s, encs, side).map((r) => r.tuples), [[0], [1]], `${n}: still two relationships`)
    assert.equal(rec.rest.lapsed.length, 1, `${n}: the hit lapsed`)
    assert.deepEqual([flights(s), nextHandOver(s, t), Object.hasOwn(s.duties, 'recognition')], [[null], null, false], `${n}: nothing under way, nothing to hand over, no duty`)
    assert.deepEqual(stateViolations(s), [], n)
  }
  // a sign of life: B writes to A on one of its two contacts. A takes the message, its pair may be handed over
  // once more, B verifies A's mapping and answers, and both unite
  const said = await B.h.sendMessage(contactOf(await B.read(), encs[0].b), 'hello', opts(t += 10_000))
  assert.equal(said.ok, true, JSON.stringify(said).slice(0, 300))
  const carried = await settle([A, B], said.outbound, t += 10_000)
  assert.ok(carried.some((x) => x.o.type === MAPPING_2 && x.got.disposition === 'unique'), 'a mapping went over again')
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += DAY)
  const healed = await agreed('after a sign of life', A, B, encs, t)
  assert.deepEqual(picture(healed.sa, encs, 'a').map((r) => r.tuples), [[0, 1]])
  // a third encounter joins as any other
  const e3 = await scan(A, B, t += 10_000)
  await settle([A, B], await take(B, e3, t += 10_000), t += 10_000)
  for (let k = 0; k < 4; k++) await settle([A, B], [], t += DAY)
  encs.push({ a: e3.a, b: e3.b })
  const { sa } = await agreed('after they met again', A, B, encs, t)
  assert.deepEqual(picture(sa, encs, 'a').map((r) => r.tuples), [[0, 1, 2]])
})

test('recognition-send: the gap between two hand-overs — the adapter reports the mapping\'s document failed a second after it was handed over: the pair is free, the duty stands with the time one gap after the hand-over, nothing is handed over before it and a new document at it; and the invariants refuse a pair whose document under way the outbox does not hold, and a commit that leaves a mapping to hand over with no duty', { timeout: 60_000 }, async () => {
  let { A, B, t } = await twoEncounters(0xd8, 0xd9, (o) => o.type === MAPPING_2)
  const s0 = await A.read()
  // before any mapping is taken: two relationships and two contacts on each side, every probe completed and kept
  for (const [n, P] of [['A', A], ['B', B]]) {
    const q = tuplesOfState(await P.read())
    assert.deepEqual([q.length, q.map((x) => x.probeIn.kept !== null), q.map((x) => x.probeOut.done), (await P.h.contacts()).length], [2, [true, true], [true, true], 2], `${n}: both probes completed and kept, two contacts`)
  }
  const [pair, r0] = Object.entries(s0.recognition.register.pairs)[0]
  const doc = r0.out.flight, at = r0.out.tried + DAY
  assert.ok(doc !== null)
  const { [doc]: _, ...outboxWithout } = s0.outbox
  assert.ok(stateViolations({ ...s0, outbox: outboxWithout }).some((v) => v.invariant === 'recognition' && v.detail.includes('not in the outbox')), 'a document under way the outbox does not hold')
  assert.equal((await A.h.report({ digest: doc, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const s1 = await A.read()
  assert.deepEqual([flights(s1), s1.duties.recognition, nextHandOver(s1, t)], [[null], { kind: 'recognition', v: 1, id: 'recognition', dueAt: at }, at], 'free, and due one gap after the hand-over')
  assert.deepEqual(stateViolations(s1), [])
  const { recognition: __, ...dutiesWithout } = s1.duties
  // a rule of the commit: no commit ends the duty while a mapping is to be handed over, and none writes the
  // register into such a state; a state that came so (the version before wrote it) stays one a commit may leave
  const bare = { ...s1, duties: dutiesWithout }
  const refused = (before, after) => transitionViolations(before, after, { kind: 'resume' }).some((v) => v.invariant === 'recognition' && v.detail.includes('no duty stands'))
  assert.deepEqual([stateViolations(bare), refused(s1, bare), refused(s0, bare), refused(bare, bare), refused(bare, { ...bare, lastWhen: bare.lastWhen + 1 })], [[], true, true, false, false], 'a mapping to hand over and no duty')
  // the holder is told when to come back: a caller that follows `nextDueAt` and knows nothing else arrives at the
  // new hand-over, and not before the gap is over
  let r = await A.h.resume(t += 1000)
  for (let k = 0; k < 50 && docsOf(await A.read())[0].length === 1; k++) {
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt <= at, `the holder names a time to come back, not after the gap: ${r.nextDueAt}`)
    assert.ok(r.nextDueAt > t, 'a later time')
    r = await A.h.resume(t = r.nextDueAt)
  }
  assert.equal(t, at, 'handed over when the gap was over, not before')
  const s2 = await A.read(), r2 = s2.recognition.register.pairs[pair]
  assert.equal(r2.out.docs.length, 2, 'a new document when the gap is over')
  assert.deepEqual([r2.out.flight, r2.out.tried, Object.hasOwn(s2.duties, 'recognition')], [r2.out.docs[1], at, false], 'under way, and the duty ended')
  assert.deepEqual(stateViolations(s2), [])
})

test('recognition-send: the duty lets the clock act — a pair whose document failed waits for its gap, and the holder comes back only after the pair\'s term: the run hands nothing over, writes the pair as lapsed and ends, with nothing left to hand over', { timeout: 60_000 }, async () => {
  let { A, t } = await twoEncounters(0xda, 0xdb, (o) => o.type === MAPPING_2)
  const doc = flights(await A.read())[0]
  assert.equal((await A.h.report({ digest: doc, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const out = await A.h.resume(t += 100 * DAY)
  assert.deepEqual(out.outbound.filter((o) => o.type === MAPPING_2), [], 'nothing handed over')
  const s = await A.read()
  assert.deepEqual([s.recognition.register.rest.lapsed.length, docsOf(s), nextHandOver(s, t), Object.hasOwn(s.duties, 'recognition')], [1, [[doc]], null, false], 'lapsed, no new document, nothing to hand over, no duty')
  assert.deepEqual(stateViolations(s), [])
})

test('recognition-send: the duty hands over only what it prepared, on the state it gets — a prepared hand-over is taken with the bytes the register holds on the tuple it travels on, and written with it; with other bytes, or for another address than the tuple\'s, nothing is written or sent and the duty is owed again at once; and a run that reads while a hand-over waits for its gap leaves the duty with that time', { timeout: 60_000 }, async () => {
  let { A, t } = await twoEncounters(0xdc, 0xdd, (o) => o.type === MAPPING_2)
  const first = flights(await A.read())[0]
  assert.equal((await A.h.report({ digest: first, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const s = await A.read()
  const [pair, r] = Object.entries(s.recognition.register.pairs)[0]
  const at = r.out.tried + DAY
  const via = tuplesOfState(s).find((q) => q.ownPairLabel === s.recognition.register.facts.owed[pair][0])
  const duty = recognitionDuty(10n ** 18n - 1n)
  const send = (artifact, rkid) => ({ pair, artifact, outbound: { digest: 'uEiDprepared', envelope: { rkid }, type: MAPPING_2, threadId: 'thread', recipient: { contactId: 'stale', rkid, keyAgreement: via.counterpartKeyAgreement } } })
  const run = (state, value, when) => duty.apply(state, state.duties.recognition, { prepared: { value } }, when)
  const due = { ...s, duties: { ...s.duties, recognition: { kind: 'recognition', v: 1, id: 'recognition' } } }
  const again = [{ kind: 'recognition', v: 1, id: 'recognition' }]
  // as prepared
  const taken = run(due, { anchors: {}, read: null, sends: [send(r.out.artifact, via.rkid)] }, at)
  const rt = taken.state.recognition.register.pairs[pair]
  assert.deepEqual([taken.outbound.map((o) => o.digest), rt.out.flight, rt.out.docs, taken.duties], [['uEiDprepared'], 'uEiDprepared', [first, 'uEiDprepared'], []], 'sent, and written with it')
  assert.equal(taken.outbound[0].recipient.contactId, Object.values(s.relationships).find((x) => x.tuples.some((q) => q.ownPairLabel === via.ownPairLabel)).contactId, 'to the entry the relationship has now')
  // other bytes; another address; before the gap is over
  for (const [name, value, when] of [['other bytes', send(r.out.artifact + ' ', via.rkid), at], ['another address', send(r.out.artifact, via.rkid + 'x'), at], ['before the gap is over', send(r.out.artifact, via.rkid), at - 1]]) {
    const no = run(due, { anchors: {}, read: null, sends: [value] }, when)
    assert.equal(no.state, due, `${name}: the state as it was`)
    assert.deepEqual([no.outbound ?? [], no.duties], [[], again], `${name}: nothing sent, owed again at once`)
  }
  // one package: a second hand-over that does not hold (the pair has its document under way by the first) takes
  // the first with it; and a document the register has seen before is not handed over again
  for (const [name, sends] of [['a second that does not hold', [send(r.out.artifact, via.rkid), { ...send(r.out.artifact, via.rkid), outbound: { ...send(r.out.artifact, via.rkid).outbound, digest: 'uEiDother' } }]], ['a document seen before', [{ ...send(r.out.artifact, via.rkid), outbound: { ...send(r.out.artifact, via.rkid).outbound, digest: first } }]]]) {
    const no = run(due, { anchors: {}, read: null, sends }, at)
    assert.equal(no.state, due, `${name}: the state as it was`)
    assert.deepEqual([no.outbound ?? [], no.duties], [[], again], `${name}: nothing sent, owed again at once`)
  }
  // a reading while the hand-over waits: the successor names the time
  const owing = { ...s, duties: { ...s.duties, recognition: { kind: 'recognition', v: 1, id: 'recognition', read: true } } }
  const probes = Object.fromEntries(tuplesOfState(s).filter((q) => q.probeIn.kept).map((q) => [q.ownPairLabel, q.probeIn.kept.probe]))
  const read = run(owing, { anchors: {}, read: { event: { kind: 'read', names: s.recognition.register.facts.probes }, issued: [], probes }, sends: [] }, t + 1000)
  assert.deepEqual(read.duties, [{ kind: 'recognition', v: 1, id: 'recognition', dueAt: at }], 'read, and the hand-over still owed at its time')
  assert.equal(Object.hasOwn(read.state.duties, 'recognition'), false)
})

test('recognition-send: a state of the version before, which took a hit on and handed nothing over — the pair holds its mapping, no document and no duty: the state opens, a resume alone moves nothing, the tick sets the duty, and the next resume hands the mapping over; carried, the two agree', { timeout: 60_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xde, 0xdf, (o) => o.type === MAPPING_2)
  const v = await A.store.read(), s0 = v.state
  const [pair, r0] = Object.entries(s0.recognition.register.pairs)[0]
  const { [r0.out.flight]: _, ...outbox } = s0.outbox
  const old = { ...s0, outbox, recognition: { ...s0.recognition, register: { ...s0.recognition.register, pairs: { [pair]: { ...r0, out: { artifact: r0.out.artifact, docs: [], flight: null, tried: null } } } } } }
  assert.equal(Object.hasOwn(old.duties, 'recognition'), false)
  assert.equal((await A.store.commit(v.version, old)).ok, true)
  A = await holder(A.fill, A.store)
  assert.deepEqual(stateViolations(await A.read()), [], 'a state the version before wrote is one this version opens')
  assert.deepEqual((await A.h.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2), [], 'no duty, nothing handed over')
  await A.h.tick(t += 1000)
  assert.deepEqual((await A.read()).duties.recognition, { kind: 'recognition', v: 1, id: 'recognition' }, 'the tick sets the duty')
  const out = (await A.h.resume(t += 1000)).outbound.filter((o) => o.type === MAPPING_2)
  assert.equal(out.length, 1, 'handed over')
  for (let k = 0; k < 3; k++) await settle([A, B], k ? [] : out, t += DAY)
  await agreed('after the state of the version before was taken up', A, B, encs, t)
})

test('recognition-send: one side at rest, and a sign of life — A\'s mapping reaches B and is acknowledged, every mapping of B is lost for longer than the pair\'s term: A holds two relationships and a pair ended by its acknowledgement, B one relationship and a pair that rests, and carrying without loss moves nothing; a message of A on the tuple B no longer leads is refused, and it is a sign of life all the same: B hands its mapping over once more and A unites', { timeout: 120_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xe0, 0xe1, (o, toA) => o.type === MAPPING_2 && toA)
  const toA = new Set(Object.keys((await A.read()).addresses.keys))
  const lost = { keep: (o) => !(o.type === MAPPING_2 && toA.has(o.envelope.rkid)) }
  assert.deepEqual([picture(await A.read(), encs, 'a').map((r) => r.tuples), picture(await B.read(), encs, 'b').map((r) => r.tuples)], [[[0], [1]], [[0, 1]]], 'B united by A\'s mapping, A waits for B\'s')
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, lost) }
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += DAY)
  const sa = await A.read(), sb = await B.read()
  assert.deepEqual([picture(sa, encs, 'a').map((r) => r.tuples), picture(sb, encs, 'b').map((r) => r.tuples)], [[[0], [1]], [[0, 1]]], 'still so')
  assert.deepEqual(Object.values(sa.recognition.register.pairs).map((r) => r.closed?.why), ['acknowledged'], 'A: its mapping was acknowledged')
  assert.deepEqual([sb.recognition.register.rest.dormant.length + sb.recognition.register.rest.lapsed.length, Object.values(sb.recognition.register.pairs).map((r) => r.closed)], [1, [null]], 'B: its pair rests, not ended')
  for (const [n, s] of [['A', sa], ['B', sb]]) {
    assert.deepEqual([flights(s), nextHandOver(s, t), Object.hasOwn(s.duties, 'recognition')], [[null], null, false], `${n}: nothing under way, nothing to hand over, no duty`)
    assert.deepEqual(stateViolations(s), [], n)
  }
  // A writes on the contact whose tuple B no longer leads: B refuses the document (a deactivated tuple takes
  // nothing new) and takes nothing of it, but its MAC holds under that tuple's keys: a sign of life. B hands its
  // mapping over once more, A verifies it and unites
  const led = picture(sb, encs, 'b')[0].head
  const off = await A.h.sendMessage(contactOf(sa, encs[1 - led].a), 'on the tuple that does not lead', opts(t += 10_000))
  assert.equal(off.ok, true, JSON.stringify(off).slice(0, 300))
  const refused = await B.h.receive(off.outbound[0].envelope, t += 10_000)
  assert.deepEqual([refused.disposition, refused.ref, refused.nextDueAt], ['failed', 'RLTP-TRU-6240', t], 'refused, and the time to come back')
  assert.deepEqual([(await B.h.inbox()).length, (await B.read()).recognition.register.rest.awake.length], [0, 1], 'nothing of the message is taken; the pair may be handed over once more')
  const carried = await settle([A, B], [], t += 10_000)
  assert.ok(carried.some((x) => x.o.type === MAPPING_2 && x.got.disposition === 'unique'), 'B\'s mapping went over again and was taken')
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += DAY)
  const healed = await agreed('after a sign of life', A, B, encs, t)
  assert.deepEqual(picture(healed.sa, encs, 'a').map((r) => r.tuples), [[0, 1]])
})

/** A value with its members in one order, for comparing what two readings of the store hold. */
const canon = (x) => JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => cmp(a, b))) : v))

test('recognition-send: one hand-over for a sign of life, and the gap between two — A\'s pair rests; a message of B lets it be handed over once, the same message delivered again does nothing, and when that document fails the pair rests again; a second message within a day of the first notes one later attempt for the end of the gap, a third notes no second, and the holder names that time and hands over at it', { timeout: 120_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xe2, 0xe3, (o) => o.type === MAPPING_2)
  const quiet = { keep: (o) => o.type !== MAPPING_2 }
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, quiet) }
  const pairOf = async () => Object.values((await A.read()).recognition.register.pairs)[0]
  const n0 = (await pairOf()).out.docs.length
  assert.deepEqual([(await A.read()).recognition.register.rest.lapsed.length, (await pairOf()).out.flight], [1, null], 'at rest')
  const s0 = await A.read()
  const say = async (text) => { const r = await B.h.sendMessage(contactOf(await B.read(), encs[0].b), text, opts(t += 1000)); assert.equal(r.ok, true); return r.outbound }
  // the first message: one hand-over
  const first = await say('one')
  const woke = t += 1000
  // the reception itself tells the caller to come back at once: the pair is to be handed over
  const got1 = await A.h.receive(first[0].envelope, woke)
  assert.deepEqual([got1.disposition, got1.nextDueAt], ['unique', woke])
  await settle([A, B], got1.outbound, woke, quiet)
  const r1 = await pairOf()
  assert.deepEqual([r1.out.docs.length, r1.out.flight, r1.woke, (await A.read()).recognition.register.rest.awake], [n0 + 1, r1.out.docs[n0], woke, []], 'handed over once more, the permission used')
  // the same message again: answered from the cache, no sign of life
  const before = canon((await A.read()).recognition)
  assert.equal((await A.h.receive(first[0].envelope, t += 1000)).disposition, 'duplicate-known')
  assert.equal(canon((await A.read()).recognition), before)
  // the document fails: the pair rests again, nothing to hand over
  assert.equal((await A.h.report({ digest: r1.out.flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  const s2 = await A.read()
  assert.deepEqual([flights(s2), nextHandOver(s2, t), Object.hasOwn(s2.duties, 'recognition')], [[null], null, false], 'at rest again')
  // the document's own time is kept with the pair: the same time again is no sign of life, a later one is
  const rkid = tuplesOfState(s2).find((q) => q.ownPairLabel === encs[0].a).rkid
  const sign = (await pairOf()).sign
  assert.ok(Number.isSafeInteger(sign) && sign <= woke)
  assert.equal(withLife(s2, rkid, sign, woke + 2 * DAY), s2, 'issued when the message was: nothing')
  assert.equal(withLife(s2, rkid, NaN, woke + 2 * DAY), s2, 'no time: nothing')
  assert.equal(withLife(s2, rkid, woke + 3 * DAY + 1000, woke + 2 * DAY), s2, 'issued more than a day ahead of the clock here: nothing')
  // a time before 1970 is none the state could store: no sign of life, where the pair was woken before and where not
  for (const st of [s2, s0]) for (const at of ['1969-12-31T23:59:59Z', '0001-01-01T00:00:00Z']) assert.equal(withLife(st, tuplesOfState(st).find((q) => q.ownPairLabel === encs[0].a).rkid, Date.parse(at), woke + 2 * DAY), st, `${at}: nothing`)
  assert.deepEqual(Object.values(withLife(s2, rkid, sign + 1000, woke + 2 * DAY).recognition.register.pairs).map((x) => [x.woke, x.sign]), [[woke + 2 * DAY, sign + 1000]], 'issued after it: woken')
  // a second and a third message within the gap: one later attempt, at the end of the gap
  const got2 = await A.h.receive((await say('two'))[0].envelope, t += 1000)
  assert.ok(got2.disposition === 'unique' && got2.nextDueAt !== undefined && got2.nextDueAt <= woke + DAY, `the reception names a time no later than the end of the gap: ${got2.nextDueAt}`)
  await settle([A, B], got2.outbound, t, quiet)
  const s3 = await A.read()
  assert.deepEqual([(await pairOf()).wakeAt, s3.duties.recognition, (await pairOf()).out.docs.length], [woke + DAY, { kind: 'recognition', v: 1, id: 'recognition', dueAt: woke + DAY }, n0 + 1], 'noted for the end of the gap')
  await settle([A, B], await say('three'), t += 1000, quiet)
  // (the pair keeps the time of the newest document that counted; nothing else moves)
  const unsigned = (rec) => canon({ ...rec, register: { ...rec.register, pairs: Object.fromEntries(Object.entries(rec.register.pairs).map(([p, x]) => [p, { ...x, sign: null }])) } })
  assert.equal(unsigned((await A.read()).recognition), unsigned(s3.recognition), 'a third notes no second')
  assert.ok((await pairOf()).sign > Object.values(s3.recognition.register.pairs)[0].sign)
  const s4 = await A.read(), q = tuplesOfState(s4)[0]
  assert.equal(withLife(s4, q.rkid, (await pairOf()).sign, t), s4, 'where the register stays as it is, the state is the one given')
  assert.deepEqual(stateViolations(await A.read()), [])
  let r = await A.h.resume(t += 1000)
  for (let k = 0; k < 50 && (await pairOf()).out.docs.length === n0 + 1; k++) {
    assert.ok(r.nextDueAt !== undefined && r.nextDueAt > t && r.nextDueAt <= woke + DAY, `the holder names a time to come back: ${r.nextDueAt}`)
    r = await A.h.resume(t = r.nextDueAt)
  }
  assert.deepEqual([t, (await pairOf()).out.docs.length], [woke + DAY, n0 + 2], 'handed over at the end of the gap')
  assert.deepEqual(stateViolations(await A.read()), [])
  // carried without loss, the two agree
  for (let k = 0; k < 4; k++) await settle([A, B], [], t += DAY)
  await agreed('at the end', A, B, encs, t)
})

test('recognition-send: a document taken where nothing rests is no event of the register, and a holder without the register is untouched by it — the state after a message is the state before in everything the register holds', { timeout: 60_000 }, async () => {
  const A = await holder(0xe4), B = await holder(0xe5)
  let t = T0 + 1000
  const e1 = await scan(A, B, t)
  await settle([A, B], await take(B, e1, t += 10_000), t += 10_000)
  const before = canon((await A.read()).recognition)
  const said = await B.h.sendMessage(contactOf(await B.read(), e1.b), 'hello', opts(t += 1000))
  const got = await settle([A, B], said.outbound, t += 1000)
  assert.ok(got.some((x) => x.got.disposition === 'unique'))
  assert.equal(canon((await A.read()).recognition), before)
  assert.equal(Object.hasOwn((await A.read()).duties, 'recognition'), false)
  const sA = await A.read()
  assert.equal(withLife(sA, tuplesOfState(sA)[0].rkid, t, t), sA, 'nothing rests: the state given')
  const C = await person(0xe6, { modules: [continuityTestModule] }), D = await person(0xe7, { modules: [continuityTestModule] })
  const { bundle } = await scanned(C, D, t)
  const g = await D.h.receive(bundle.envelope, t += 1000)
  const prompt = (await D.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  await settle([C, D], [...g.outbound, ...(await D.h.decide(prompt.id, 'accept', opts(t += 1000))).outbound], t += 1000)
  for (const P of [C, D]) { const s = await P.read(); assert.deepEqual([s.recognition, Object.hasOwn(s.duties, 'recognition')], [{ phase: 'off' }, false]) }
})

test('recognition-send: a new encounter brings a pair at rest back — both sides lost every mapping for longer than a pair\'s term and nothing was heard since: the probe of a third encounter hits the lapsed pair again, and all three tuples end as one relationship on both sides', { timeout: 120_000 }, async () => {
  let { A, B, encs, t } = await twoEncounters(0xe8, 0xe9, (o) => o.type === MAPPING_2)
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, { keep: (o) => o.type !== MAPPING_2 }) }
  for (const P of [A, B]) assert.equal((await P.read()).recognition.register.rest.lapsed.length, 1)
  const e3 = await scan(A, B, t += 10_000)
  await settle([A, B], await take(B, e3, t += 10_000), t += 10_000)
  for (let k = 0; k < 4; k++) await settle([A, B], [], t += DAY)
  encs.push({ a: e3.a, b: e3.b })
  const { sa } = await agreed('after they met again', A, B, encs, t)
  assert.deepEqual(picture(sa, encs, 'a').map((r) => r.tuples), [[0, 1, 2]])
})

test('recognition-send: a sign of life wakes the pairs of its relationship and no other — three encounters, every mapping lost for longer than a pair\'s term, three relationships and three pairs at rest on A: a message taken on the tuple of one encounter lets the two pairs with that tuple be handed over, and the third, between the two other tuples, stays at rest', { timeout: 120_000 }, async () => {
  const A = await holder(0xea), B = await holder(0xeb)
  const quiet = { keep: (o) => o.type !== MAPPING_2 }
  let t = T0 + 1000
  const encs = []
  for (let i = 0; i < 3; i++) {
    const e = await scan(A, B, t += 10_000)
    await settle([A, B], await take(B, e, t += 10_000), t += 10_000, quiet)
    encs.push({ a: e.a, b: e.b })
  }
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, quiet) }
  const s0 = await A.read(), reg0 = s0.recognition.register
  assert.deepEqual([picture(s0, encs, 'a').map((r) => r.tuples), Object.keys(reg0.pairs).length, reg0.rest.lapsed.length], [[[0], [1], [2]], 3, 3], 'three relationships, three pairs at rest')
  const said = await B.h.sendMessage(contactOf(await B.read(), encs[0].b), 'hello', opts(t += 1000))
  const got = await A.h.receive(said.outbound[0].envelope, t += 1000)
  assert.deepEqual([got.disposition, got.nextDueAt], ['unique', t])
  const reg = (await A.read()).recognition.register
  const withFirst = (p) => p.includes(encs[0].a)
  assert.deepEqual(Object.keys(reg.pairs).sort().map((p) => [withFirst(p), reg.pairs[p].woke]), Object.keys(reg.pairs).sort().map((p) => [withFirst(p), withFirst(p) ? t : null]), 'woken: the pairs with the tuple of the first encounter')
  assert.deepEqual([reg.rest.awake.length, Object.keys(reg.pairs).filter(withFirst).length], [2, 2])
  assert.deepEqual(stateViolations(await A.read()), [])
  // carried without loss, everything ends as one relationship
  await settle([A, B], got.outbound, t += 1000)
  for (let k = 0; k < 5; k++) await settle([A, B], [], t += DAY)
  const { sa } = await agreed('at the end', A, B, encs, t)
  assert.deepEqual(picture(sa, encs, 'a').map((r) => r.tuples), [[0, 1, 2]])
})

test('recognition-send: a document wakes a pair once, whatever the two clocks say — B\'s message lets A\'s pair at rest be handed over; the document fails and the pair rests again; 91 days later, when A no longer holds the message in its cache, the same envelope is taken a second time and wakes nothing, with B\'s clock equal to A\'s and with B\'s clock ahead of it; a message B writes then does wake the pair', { timeout: 180_000 }, async () => {
  for (const [i, ahead] of [0, 2000, 60_000].entries()) {
    let { A, B, encs, t } = await twoEncounters(0xec + 2 * i, 0xed + 2 * i, (o) => o.type === MAPPING_2)
    const quiet = { keep: (o) => o.type !== MAPPING_2 }
    for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, quiet) }
    const pairOf = async () => Object.values((await A.read()).recognition.register.pairs)[0]
    const mappings = (r) => r.outbound.filter((o) => o.type === MAPPING_2).length
    const n0 = (await pairOf()).out.docs.length
    // B issues at its own time, A takes it at A's
    const said = await B.h.sendMessage(contactOf(await B.read(), encs[0].b), 'one', opts(t + 1000 + ahead))
    assert.equal(said.ok, true, JSON.stringify(said).slice(0, 300))
    const woke = t += 1000
    assert.equal((await A.h.receive(said.outbound[0].envelope, woke)).disposition, 'unique', `ahead ${ahead}: taken`)
    assert.equal(mappings(await A.h.resume(woke)), 1, `ahead ${ahead}: handed over once`)
    const r1 = await pairOf()
    assert.deepEqual([r1.woke, r1.sign, r1.out.docs.length], [woke, woke + ahead, n0 + 1], `ahead ${ahead}: the pair keeps its own time and the document's apart`)
    assert.equal((await A.h.report({ digest: r1.out.flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
    // long after: the cache entry is gone, the same envelope is taken anew
    await A.h.tick(t += 91 * DAY); await A.h.resume(t)
    const before = canon((await A.read()).recognition)
    const again = await A.h.receive(said.outbound[0].envelope, t += 1000)
    assert.equal(again.disposition, 'unique', `ahead ${ahead}: taken a second time`)
    assert.equal(canon((await A.read()).recognition), before, `ahead ${ahead}: and it wakes nothing`)
    assert.deepEqual([mappings(await A.h.resume(t)), Object.hasOwn((await A.read()).duties, 'recognition')], [0, false], `ahead ${ahead}: nothing handed over, no duty`)
    // a message B writes now wakes the pair (B's clock still ahead by as much)
    const next = await B.h.sendMessage(contactOf(await B.read(), encs[0].b), 'two', opts(t + 1000 + ahead))
    assert.equal((await A.h.receive(next.outbound[0].envelope, t += 1000)).disposition, 'unique')
    assert.equal(mappings(await A.h.resume(t)), 1, `ahead ${ahead}: a newer document wakes the pair`)
    assert.deepEqual([(await pairOf()).woke, (await pairOf()).sign], [t, t + ahead])
    assert.deepEqual(stateViolations(await A.read()), [])
  }
})

test('recognition-send: a hit over a tuple the counterpart never opened with this holder — A and C scan the same card B shows, B takes C\'s bundle and refuses A\'s (the challenge is used); later A and B meet anew: B\'s probe names its anchor of the card, which A holds as the counterpart of its tuple of the scan nobody took, so A takes the hit on and hands its mapping over; B refuses it every time, nothing unites on any side, and after the pair\'s term A\'s pair rests with nothing under way', { timeout: 120_000 }, async () => {
  const A = await holder(0xc1), B = await holder(0xc2), C = await holder(0xc3)
  const all = [A, B, C]
  let t = T0 + 1000
  const { card, bundle: fromA } = await scanned(A, B, t)
  const scannedByC = await C.h.scan(card, opts(t += 2000, { name: 'Cy' }))
  assert.equal(scannedByC.ok, true, JSON.stringify(scannedByC).slice(0, 300))
  const confirm = async (envelope) => {
    const seen = new Set((await B.h.prompts()).map((p) => p.id))
    const got = await B.h.receive(envelope, t += 1000)
    if (got.disposition !== 'unique') return got
    const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
    const d = await B.h.decide(prompt.id, 'accept', opts(t += 1000))
    assert.equal(d.ok, true)
    return { ...got, outbound: [...got.outbound, ...d.outbound] }
  }
  await settle(all, (await confirm(scannedByC.outbound[0].envelope)).outbound, t += 1000)
  const late = await confirm(fromA.envelope)
  assert.deepEqual([late.disposition, late.reason], ['failed', 'consumed-challenge'], 'B takes one bundle for a card')
  const stray = tuplesOfState(await A.read())[0].ownPairLabel
  // A and B meet anew
  const second = await scanned(A, B, t += DAY)
  const carried = await settle(all, (await confirm(second.bundle.envelope)).outbound, t += 1000)
  const mappings = (res) => res.filter((x) => x.o.type === MAPPING_2).map((x) => [x.got.disposition, x.got.ref])
  const sa = await A.read()
  const pairs = Object.keys(sa.recognition.register.pairs)
  assert.equal(pairs.length, 1, 'A took a hit on')
  assert.ok(pairs[0].includes(stray), 'over the tuple of the scan nobody took')
  assert.deepEqual(mappings(carried), [['failed', 'RLTP-TRU-6945']], 'B refuses the mapping: no tuple of its own answers to it')
  // while the term lasts A hands it over again, and B refuses it again
  let refused = 1
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) {
    t += dt
    for (const p of all) await p.h.tick(t)
    for (const m of mappings(await settle(all, [], t))) { assert.deepEqual(m, ['failed', 'RLTP-TRU-6945']); refused++ }
  }
  assert.ok(refused > 1, `handed over again and refused again: ${refused}`)
  for (let k = 0; k < 3; k++) assert.deepEqual(mappings(await settle(all, [], t += DAY)), [], 'at rest: nothing more is handed over')
  // nothing united anywhere; A's pair rests
  const count = (s) => Object.values(s.relationships).filter((r) => r.tuples.length).map((r) => r.tuples.length)
  assert.deepEqual([count(await A.read()), count(await B.read()), count(await C.read())], [[1, 1], [1, 1], [1]])
  assert.deepEqual([(await A.h.contacts()).length, (await B.h.contacts()).length, (await C.h.contacts()).length], [2, 2, 1])
  const s = await A.read()
  assert.deepEqual([s.recognition.register.facts.united, s.recognition.register.rest.lapsed, flights(s), nextHandOver(s, t), Object.hasOwn(s.duties, 'recognition')], [[], pairs, [null], null, false])
  for (const P of all) assert.deepEqual(stateViolations(await P.read()), [])
  assert.deepEqual(Object.keys((await B.read()).recognition.register.pairs), [], 'B took nothing on')
})

test('recognition-send: a document its handler takes again and changes nothing by is no second sign of life — B changes its profile, A takes it and its pair at rest is handed over once; the document fails and the pair rests again; 91 days later, with the cache entry gone, the same profile is taken again as unique (the revision A holds, the same content): nothing new was taken, and nothing is woken', { timeout: 120_000 }, async () => {
  // two holders with a community each (so they trust and send their profile), the register from the start
  const withCommunity = async (fill) => {
    const store = new InMemoryStore()
    await store.commit(null, stateBuilder({ at: T0 }).community(await digestBytes(new Uint8Array(32).fill(fill ^ 0x5a)), '1').build())
    return holder(fill, store)
  }
  const A = await withCommunity(0xf2), B = await withCommunity(0xf3)
  const quiet = { keep: (o) => o.type !== MAPPING_2 }
  let t = T0 + 1000
  const e1 = await scan(A, B, t)
  await settle([A, B], await take(B, e1, t += 10_000), t += 10_000, quiet)
  const e2 = await scan(A, B, t += 10_000)
  await settle([A, B], await take(B, e2, t += 10_000), t += 10_000, quiet)
  for (const c of await B.h.contacts()) assert.equal((await B.h.act('trust.set', { contactId: c.id, on: true }, t += 1000, { actId: 'trust-' + c.id })).ok, true)
  for (const c of await A.h.contacts()) assert.equal((await A.h.act('trust.set', { contactId: c.id, on: true }, t += 1000, { actId: 'trust-' + c.id })).ok, true)
  await settle([A, B], [], t += 10_000, quiet)
  for (const dt of [DAY, 7 * DAY, 30 * DAY, 60 * DAY]) { t += dt; for (const p of [A, B]) await p.h.tick(t); await settle([A, B], [], t, quiet) }
  const pairOf = async () => Object.values((await A.read()).recognition.register.pairs)[0]
  assert.equal((await A.read()).recognition.register.rest.lapsed.length, 1, 'at rest')
  const set = await B.h.setProfile({ name: 'Bea B.' }, opts(t += 1000))
  assert.equal(set.ok, true, JSON.stringify(set).slice(0, 300))
  const mine = new Set(Object.keys((await A.read()).addresses.keys))
  const out = [...set.outbound, ...(await B.h.resume(t += 1000)).outbound].filter((o) => o.type.includes('profile') && mine.has(o.envelope.rkid))
  assert.ok(out.length > 0, 'a profile document for A')
  const first = await A.h.receive(out[0].envelope, t += 1000)
  assert.deepEqual([first.disposition, first.nextDueAt], ['unique', t], 'taken, and the pair may be handed over')
  const woke = (await pairOf()).woke
  assert.equal(woke, t)
  await A.h.resume(t += 1000)
  assert.equal((await A.h.report({ digest: (await pairOf()).out.flight, status: 'failed', reason: 'oversize' }, t += 1000)).ok, true)
  // long after: the cache entry is gone, the same document is taken again and changes nothing
  await A.h.tick(t += 91 * DAY); await A.h.resume(t)
  const before = canon((await A.read()).recognition)
  const again = await A.h.receive(out[0].envelope, t += 1000)
  assert.equal(again.disposition, 'unique', `taken a second time: ${JSON.stringify(again).slice(0, 200)}`)
  assert.equal(canon((await A.read()).recognition), before, 'and it wakes nothing')
  assert.deepEqual([(await pairOf()).woke, Object.hasOwn((await A.read()).duties, 'recognition')], [woke, false])
})
