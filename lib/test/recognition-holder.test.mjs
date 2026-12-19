#!/usr/bin/env node
// trust/recognition-holder.ts: a holder whose state carries the recognition
// register (codec 12; trust-protocol#271, step 4b-3a-2b). Real holders over
// createHolder with the invariants on, real keys, the documents carried
// between them.
//
// What such a holder does in this step: it enters every tuple it opens into
// the register in the commit that opens it; it takes no continuity mapping
// 0.1, matches a completed probe against nothing, issues no mapping and
// chains nothing, so it recognises nobody yet; it keeps the key of every
// tuple; it refuses a departure. A holder without the register does what it
// did (the rest of the suite, unchanged, holds that).
//
// The runs are generated: a fixed seed draws encounters between two holders
// with the register and one without, further tuples, ticks over short and
// long times, resumes, restarts and departures, and after every step a
// second reader, written here and reading the state alone, checks the
// register against the relationships. The run counts what it reached, and a
// way it did not reach is a failed test, not a silent gap.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, digestBytes, sharedConnect as sc, SC_PROMPT } from '../dist/index.js'
import { InMemoryStore, continuityTestModule, NEW_TUPLE, RECOGNITION_BEGIN } from '../dist/testing.js'
import { stateViolations, transitionViolations, recognitionOf, withRecognition, openTuple, depart as departPure } from '../dist/internal.js'
import { noRegister } from '../dist/trust/pair-register.js'
import { T0, ev, opts, settle, met, person } from './holder-fixture.mjs'

const DAY = 86_400_000, HOUR = 3_600_000
const MAPPING_01 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** A holder with the testing commands; `begin`: it keeps the register from the start. */
async function holder (fill, begin, store = new InMemoryStore()) {
  const p = await person(fill, { modules: [continuityTestModule], store })
  if (begin) assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
  return Object.assign(p, { fill })
}
/** The same holder opened again over its store, as after a restart. */
const restarted = (p) => holder(p.fill, false, p.store)

/**
 * The second reader: the register against the relationships, from the state
 * alone and by its own reading (nothing of invariants.ts is asked). For a
 * holder with the register: its tuples are those of the relationships, one
 * relationship one tuple that leads it, a tuple's candidates are the tuples
 * opened before it (every one of them a head, since nothing unites), both
 * in the tuple and in the register, every tuple's key is an address the
 * holder still has and no tombstone; nothing is united (no mapping 0.2
 * is sent in these runs), and a pair the register took on by a hit holds
 * its mapping unsent.
 */
function read (name, s) {
  const rec = s.recognition
  if (rec === undefined) return false
  const f = rec.register.facts
  const rels = Object.values(s.relationships)
  assert.ok(rels.every((r) => r.tuples.length === 1 && r.chainedInto === null), `${name}: every relationship is its one tuple`)
  const labels = rels.map((r) => r.tuples[0].ownPairLabel)
  assert.deepEqual([...f.tuples], [...labels].sort(cmp), `${name}: the register's tuples`)
  // the order the relationships were opened in (entryOrder.heads only appends here)
  const order = s.entryOrder.heads.map((id) => s.relationships[id].tuples[0].ownPairLabel)
  assert.equal(order.length, labels.length, `${name}: every relationship in the order`)
  for (const [i, label] of order.entries()) {
    const t = rels.find((r) => r.tuples[0].ownPairLabel === label), tuple = t.tuples[0]
    const before = order.slice(0, i).sort(cmp)
    assert.deepEqual(tuple.candidates, before, `${name}: ${label} was opened with the tuples before it`)
    assert.deepEqual(f.candidates[label], before, `${name}: the register's candidates of ${label}`)
    assert.equal(t.activeHead, label, name); assert.equal(tuple.deactivated, false, name)
    assert.ok(Object.hasOwn(s.addresses.keys, tuple.rkid) && s.addresses.keys[tuple.rkid].label === label, `${name}: the key of ${label} is held`)
    assert.ok(!s.addresses.tombstones.includes(tuple.rkid), `${name}: the key of ${label} is no tombstone`)
    assert.equal(s.addresses.keys[tuple.rkid].retiredAt, undefined, `${name}: the key of ${label} is not retired`)
  }
  // nothing is united in these runs (no mapping 0.2 is sent yet): no pair is verified or acknowledged, no key gone
  assert.deepEqual([f.gone, f.united, f.acknowledged, f.chainHeads, Object.keys(f.chained)], [[], [], [], [], []], `${name}: nothing united, nothing gone`)
  assert.equal(rec.register.old, false, name)
  // no pair is united, so none is dormant; nothing wakes a pair here; what rests is a hit past its term
  assert.deepEqual([rec.register.rest.dormant, rec.register.rest.awake], [[], []], name)
  for (const p of rec.register.rest.lapsed) assert.ok(Object.hasOwn(rec.register.pairs, p), `${name}: ${p} lapsed is a pair taken on`)
  // the names the register holds are of probes the tuples keep; a pair taken on by a hit holds its mapping unsent
  for (const on of Object.keys(f.probes)) assert.ok(rels.find((r) => r.tuples[0].ownPairLabel === on).tuples[0].probeIn.kept !== null, `${name}: ${on} keeps the probe the register names`)
  assert.deepEqual(Object.keys(rec.register.pairs).sort(cmp), Object.keys(f.owed).sort(cmp), name)
  for (const [p, r] of Object.entries(rec.register.pairs)) {
    assert.deepEqual([r.by, r.held, r.out.docs, r.out.flight, r.closed], ['hit', null, [], null, null], `${name}: ${p} is a hit taken on, its mapping kept`)
    assert.ok(r.out.artifact.includes('"entry"'), `${name}: ${p} names an entry`)
    for (const t of p.split('+')) assert.ok(Object.hasOwn(rec.anchors, t), `${name}: the anchor of ${t}, an end of ${p}`)
  }
  return true
}

test('recognition-holder: generated runs of two holders that keep the register and one that does not — every tuple a holder with the register opens is in the register with the tuples before it as candidates; it takes no mapping 0.1, chains nothing and every key stays; the holder without the register still issues its mapping; after every step the second reader agrees', { timeout: 240_000 }, async () => {
  const reached = { scan: 0, bundle: 0, command: 0, again: 0, kept: 0, refused01: 0, oldOwes: 0, depart: 0, restart: 0, longTick: 0, atTerm: 0, steps: 0 }
  for (let seed = 1; seed <= 6; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    const P = { N1: await holder(0x10 + seed, true), N2: await holder(0x30 + seed, true), O: await holder(0x50 + seed, false) }
    const names = Object.keys(P)
    const all = () => names.map((n) => P[n])
    const metPairs = new Map()
    let t = T0 + 1000
    const check = async (what) => {
      reached.steps++
      for (const n of names) {
        const s = await P[n].read()
        assert.equal(read(`seed ${seed} ${what}: ${n}`, s), n !== 'O', `seed ${seed} ${what}: ${n} keeps the register exactly if it began`)
        assert.deepEqual(stateViolations(s), [], `seed ${seed} ${what}: ${n}`)
      }
    }
    const carried = (results) => {
      for (const { o, got } of results) {
        if (o.type === MAPPING_01 && got.disposition === 'failed') { assert.deepEqual([got.reason, got.stage], ['unknown-type', 6]); reached.refused01++ }
      }
    }
    await check('begun')
    for (let step = 0; step < 9; step++) {
      const op = step < 2 ? 0 : rnd(7)
      if (op <= 1) {
        // an encounter: the scanner opens its tuple at the scan, the displayer on the bundle
        const a = names[rnd(3)], b = names.filter((n) => n !== a)[rnd(2)]
        const before = { a: Object.keys((await P[a].read()).relationships).length, b: Object.keys((await P[b].read()).relationships).length }
        await met(P[a], P[b], t); t += 60_000
        carried(await settle(all(), [], t)); t += 60_000
        const key = [a, b].sort().join('+')
        metPairs.set(key, (metPairs.get(key) ?? 0) + 1)
        if (a !== 'O') { reached.scan++; assert.equal(Object.keys((await P[a].read()).relationships).length, before.a + 1, 'a further relationship, never a chain') }
        if (b !== 'O') { reached.bundle++; assert.equal(Object.keys((await P[b].read()).relationships).length, before.b + 1) }
        if (metPairs.get(key) > 1 && (a !== 'O' || b !== 'O')) reached.again++
        await check(`step ${step} ${a} met ${b}`)
      } else if (op === 2) {
        // a tuple by the testing command, toward a counterpart that never answers
        const n = names[rnd(2)], other = seedKeys(new Uint8Array(64).fill(0x90 + seed + step))
        const label = 'pair/' + await digestBytes(new Uint8Array(32).fill(seed * 16 + step))
        const peer = await other.anchorOf(label)
        const r = await P[n].h.act(NEW_TUPLE, { relId: 'r-' + label, contactId: 'c-' + label, ownPairLabel: label, counterpartAnchor: peer.anchor, counterpartKeyAgreement: peer.keyAgreement }, t)
        assert.equal(r.ok, true, JSON.stringify(r)); t += 1000
        reached.command++
        await check(`step ${step} ${n} opened by command`)
      } else if (op === 3) {
        const n = names[rnd(3)], dt = [HOUR, 89 * DAY, 90 * DAY, 90 * DAY + 1, 200 * DAY][rnd(5)]
        t += dt
        await P[n].h.tick(t)
        if (dt > 89 * DAY) reached.longTick++
        if (dt === 90 * DAY || dt === 90 * DAY + 1) reached.atTerm++
        carried(await settle(all(), [], t)); t += 1000
        await check(`step ${step} ${n} ticked ${dt}`)
      } else if (op === 4) {
        carried(await settle(all(), [], t)); t += 1000
        await check(`step ${step} resumed`)
      } else if (op === 5) {
        const n = names[rnd(3)]
        P[n] = await restarted(P[n]); reached.restart++
        await check(`step ${step} ${n} restarted`)
      } else {
        const n = names[rnd(2)], cs = await P[n].h.contacts()
        if (!cs.length) continue
        const before = await P[n].read()
        const r = await P[n].h.act('trust.depart', { contactId: cs[rnd(cs.length)].id }, t, { actId: `depart-${seed}-${step}` }); t += 1000
        assert.deepEqual([r.ok, r.code], [false, 'recognition-held'])
        assert.deepEqual(Object.keys((await P[n].read()).relationships), Object.keys(before.relationships), 'nothing left')
        reached.depart++
        await check(`step ${step} ${n} refused a departure`)
      }
    }
    // what the run left: kept probes on the holders with the register (a probe that names a candidate was matched under
    // 0.31; here it is kept and nothing follows), and the holder without it still owing its mapping
    for (const n of ['N1', 'N2']) {
      const s = await P[n].read()
      reached.kept += Object.values(s.relationships).filter((r) => r.tuples[0].probeIn.kept !== null && r.tuples[0].candidates.length > 0).length
      assert.deepEqual(Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping'), [], `${n} owes no mapping`)
    }
    reached.oldOwes += Object.values((await P.O.read()).duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping').length
  }
  for (const [k, n] of Object.entries(reached)) assert.ok(n > 0, `the runs reached "${k}": ${JSON.stringify(reached)}`)
})

test('recognition-holder: two holders with the register meet twice, each scanning once — two relationships on each side, each tuple of the second encounter with the first as its candidate, both probes completed and kept, no mapping sent by either', async () => {
  const A = await holder(0x61, true), B = await holder(0x62, true)
  await met(A, B, T0 + 1000)
  const r1 = await settle([A, B], [], T0 + 60_000)
  await met(B, A, T0 + DAY)
  const r2 = await settle([A, B], [], T0 + DAY + 60_000)
  assert.deepEqual([...r1, ...r2].filter((x) => x.o.type.includes('continuity-mapping')), [], 'no mapping of either version went out')
  for (const [n, p] of [['A', A], ['B', B]]) {
    const s = await p.read()
    assert.equal(read(n, s), true)
    const tuples = s.entryOrder.heads.map((id) => s.relationships[id].tuples[0])
    assert.deepEqual(tuples.map((t) => t.candidates.length), [0, 1], n)
    assert.deepEqual(tuples.map((t) => t.probeIn.kept !== null), [true, true], `${n}: both probes completed and kept`)
    assert.deepEqual(tuples.map((t) => t.probeOut.done), [true, true], `${n}: both own probes acknowledged`)
    assert.equal((await p.h.contacts()).length, 2, `${n}: two contacts, until the mapping 0.2 is taken`)
  }
})

test('recognition-holder: a holder with the register and one without meet twice — the one without matches the probe and sends its mapping 0.1, the one with the register fails it as an unknown type at stage 6 with no acknowledgement and no commit, and stays with two relationships; the one without keeps owing', async () => {
  const N = await holder(0x63, true), O = await holder(0x64, false)
  await met(N, O, T0 + 1000)
  await settle([N, O], [], T0 + 60_000)
  await met(O, N, T0 + DAY)
  const seq = (await N.read()).commitSeq
  const r = await settle([N, O], [], T0 + DAY + 60_000)
  const mappings = r.filter((x) => x.o.type === MAPPING_01)
  assert.ok(mappings.length >= 1, 'the holder without the register sent its mapping')
  for (const m of mappings) assert.deepEqual([m.got.disposition, m.got.reason, m.got.stage, m.got.outbound], ['failed', 'unknown-type', 6, undefined])
  const s = await N.read()
  assert.equal(read('N', s), true)
  assert.equal(Object.keys(s.relationships).length, 2)
  assert.ok(BigInt(s.commitSeq) > BigInt(seq), 'the encounter and the probes committed; the mappings did not (next line)')
  const again = await N.h.receive(mappings[0].o.envelope, T0 + DAY + 120_000)
  assert.deepEqual([again.disposition, again.reason], ['failed', 'unknown-type'], 'redelivered: evaluated afresh, no cache entry')
  assert.equal(Object.values((await O.read()).duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping').length, 1, 'the holder without the register still owes its mapping')
  assert.equal(Object.keys((await O.read()).relationships).length, 2)
})

test('recognition-holder: the register begins only on a state that holds no relationship; begun twice it is the state it was; a departure is refused and removes nothing, while the same state without the register lets the contact go', async () => {
  const A = await holder(0x65, false), B = await holder(0x66, true)
  const { a, b } = await met(A, B, T0 + 1000)
  await settle([A, B], [], T0 + 60_000)
  await assert.rejects(A.h.act(RECOGNITION_BEGIN, {}, T0 + 70_000), /is not a fresh one/)
  assert.equal(recognitionOf(await A.read()), null)
  const before = await B.read()
  assert.equal((await B.h.act(RECOGNITION_BEGIN, {}, T0 + 70_000)).ok, true)
  assert.deepEqual((await B.read()).recognition, before.recognition, 'begun again: the register as it was')
  const refused = await B.h.act('trust.depart', { contactId: b.id }, T0 + 80_000, { actId: 'd-1' })
  assert.deepEqual([refused.ok, refused.code], [false, 'recognition-held'])
  assert.deepEqual(Object.keys((await B.read()).relationships), Object.keys(before.relationships))
  const gone = await A.h.act('trust.depart', { contactId: a.id }, T0 + 80_000, { actId: 'd-2' })
  assert.equal(gone.ok, true, JSON.stringify(gone))
  assert.equal(Object.keys((await A.read()).relationships).length, 0)
})

test('recognition-holder: the register does not begin on what the earlier rule left behind — two holders without it meet twice, a mapping 0.1 is out and its acknowledgement held back, both let every contact go: no relationship is left, and neither begins (the outbox would send the mapping again, the cache would answer a known one)', async () => {
  const A = await holder(0x6f, false), B = await holder(0x70, false)
  await met(A, B, T0 + 1000)
  await settle([A, B], [], T0 + 60_000)
  await met(B, A, T0 + DAY)
  // everything but the acknowledgements of a mapping is carried
  const r = await settle([A, B], [], T0 + DAY + 60_000, { keep: (o) => o.type !== MAPPING_01 })
  void r
  for (const p of [A, B]) {
    let n = 0
    for (const c of await p.h.contacts()) assert.equal((await p.h.act('trust.depart', { contactId: c.id }, T0 + 2 * DAY, { actId: `gone-${p.fill}-${n++}` })).ok, true)
    const s = await p.read()
    assert.equal(Object.keys(s.relationships).length, 0)
    assert.ok(Object.keys(s.outbox).length + Object.keys(s.effects).length > 0, 'the outbox or the cache still holds what went before')
    await assert.rejects(p.h.act(RECOGNITION_BEGIN, {}, T0 + 3 * DAY), /is not a fresh one/)
    assert.equal(recognitionOf(await p.read()), null)
  }
})

test('recognition-holder: the invariants refuse a holder whose register and relationships disagree — a tuple the register does not hold, a relationship removed, a register that left, one begun on relationships, a tuple opened with other candidates than the heads before, and each thing the register does not hold yet', async () => {
  const A = await holder(0x67, true), B = await holder(0x68, true)
  await met(A, B, T0 + 1000); await met(B, A, T0 + DAY)
  await settle([A, B], [], T0 + DAY + 60_000)
  const s = await A.read()
  assert.deepEqual(stateViolations(s), [])
  const rec = s.recognition, f = rec.register.facts
  const [l0, l1] = s.entryOrder.heads.map((id) => s.relationships[id].tuples[0].ownPairLabel)
  const withFacts = (facts, more = {}) => ({ ...s, recognition: { ...rec, ...more, register: { ...rec.register, facts: { ...f, ...facts } } } })
  const of = (x) => stateViolations(x).filter((v) => v.invariant === 'recognition').length
  const broken = {
    'a tuple the register does not hold': withFacts({ tuples: [l0], candidates: { [l0]: [] } }),
    'other candidates in the register': withFacts({ candidates: { ...f.candidates, [l1]: [] } }),
    'a key counted as gone that is held': withFacts({ gone: [l0] }),
    'a chain head named': withFacts({ chainHeads: [l0] }),
    'a key retired that the register counts as there': { ...s, addresses: { ...s.addresses, keys: { ...s.addresses.keys, [s.relationships[s.entryOrder.heads[0]].tuples[0].rkid]: { ...s.addresses.keys[s.relationships[s.entryOrder.heads[0]].tuples[0].rkid], retiredAt: T0 } } } },
    'a start carried over': { ...s, recognition: { ...rec, register: { ...rec.register, old: true } } },
    'a tombstone the register does not count': { ...s, addresses: { ...s.addresses, tombstones: [s.relationships[s.entryOrder.heads[0]].tuples[0].rkid] } },
  }
  for (const [name, x] of Object.entries(broken)) assert.ok(of(x) > 0, name)
  // from one commit to the next
  const next = (x) => ({ ...x, commitSeq: String(BigInt(s.commitSeq) + 1n) })
  const moves = (after, from = s) => transitionViolations(from, next(after), { kind: 'receive' }).filter((v) => v.invariant === 'recognition').map((v) => v.detail)
  assert.deepEqual(moves(s), [])
  const { recognition: _, ...without } = s
  assert.deepEqual(moves(without), ['the register left the state'])
  assert.deepEqual(moves(s, without), ['the register began on a state that was not fresh'])
  const empty = (await (await holder(0x69, false)).read())
  assert.deepEqual(moves(withRecognition(empty, { register: noRegister(), anchors: {} }), empty), [])
  const id0 = s.entryOrder.heads[0]
  const { [id0]: __, ...rest } = s.relationships
  assert.ok(of({ ...s, relationships: rest }) > 0, 'a relationship removed past the register')
  assert.ok(moves(withFacts({ tuples: [l1].sort(cmp) })).some((d) => d.includes('left the register')))
  // a tuple new in the commit, opened with other candidates than the heads before
  const third = { ...s.relationships[id0].tuples[0], ownPairLabel: 'pair/zz', rkid: 'z6LSzz', candidates: [l0] }
  const opened = { ...s, relationships: { ...s.relationships, 'r-zz': { ...s.relationships[id0], id: 'r-zz', activeHead: 'pair/zz', tuples: [third] } } }
  assert.ok(moves(opened).some((d) => d.includes('the heads before were')))
  // openTuple itself: on a state whose register does not hold what the relationships hold, the tuple is not opened
  const input = { relId: 'r-new', contactId: 'c-new', ownPairLabel: 'pair/new', counterpartAnchor: 'did:key:z6Mknew', counterpartKeyAgreement: 'z6LSnew' }
  assert.throws(() => openTuple(withFacts({ tuples: [l0], candidates: { [l0]: [] } }), input, 'z6LSownnew', T0 + 2 * DAY), /other candidates than the heads the register has/)
  assert.throws(() => openTuple(withFacts({ tuples: [...f.tuples, 'pair/new'].sort(cmp), candidates: { ...f.candidates, 'pair/new': [] } }), input, 'z6LSownnew', T0 + 2 * DAY), /holds the tuple pair\/new already/)
  const ok = openTuple(s, input, 'z6LSownnew', T0 + 2 * DAY).state
  assert.deepEqual(ok.recognition.register.facts.candidates['pair/new'], [l0, l1].sort(cmp))
  // the pure departure, called past the act, is what the state rule catches
  const c = (await A.h.contacts())[0]
  const left = departPure(s, { contactId: c.id }, 10n ** 18n - 1n).state
  assert.ok(of(left) > 0, 'a departure past the act leaves a register that holds a tuple no relationship holds')
})

const MED = { kind: 'tsp-mediator', address: 'did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de' }

test('recognition-holder: shared connect between two holders with the register — the relationship each side opens is in its register, with the tuple it held before as the candidate', async () => {
  const A = await holder(0x6a, true), B = await holder(0x6b, true)
  await met(A, B, T0 + 1000)
  await settle([A, B], [], T0 + 60_000)
  let t = T0 + DAY
  const sends = (r) => ev(r, 'sharedconnect.send').flatMap((e) => e.docs.map((d) => ({ to: e.to, doc: d })))
  const shown = await A.h.sharedConnectShow({ relays: [MED], name: 'Al', minutes: 10 }, opts(t))
  assert.equal(shown.ok, true, JSON.stringify(shown))
  const [s] = ev(shown, 'sharedconnect.shown')
  const prop = await B.h.sharedConnectPropose({ link: s.link, relays: [MED], channel: 'scan', name: 'Bea' }, opts(t += 1000))
  assert.equal(prop.ok, true, JSON.stringify(prop))
  const parties = [{ p: A, did: s.did }, { p: B, did: ev(prop, 'sharedconnect.proposed')[0].did }]
  let queue = sends(prop).map((x) => ({ ...x, from: parties[1].did }))
  for (let round = 0; round < 12 && queue.length; round++) {
    const out = []
    for (const { to, doc, from } of queue) {
      const h = parties.find((x) => sc.sameVid(x.did, to))
      const r = await h.p.h.sharedConnectReceive(doc, from, t += 1000)
      assert.equal(r.ok, true, JSON.stringify(r))
      out.push(...sends(r).map((x) => ({ ...x, from: h.did })))
      for (const pe of ev(r, 'sharedconnect.pending')) {
        const d = await h.p.h.decide(pe.promptId, 'accept', opts(t += 1000))
        assert.equal(d.ok, true, JSON.stringify(d))
        out.push(...sends(d).map((x) => ({ ...x, from: h.did })))
      }
    }
    queue = out
  }
  for (const [n, p] of [['A', A], ['B', B]]) {
    const st = await p.read()
    assert.equal(read(n, st), true)
    assert.equal(Object.keys(st.relationships).length, 2, `${n}: the enactment opened a second relationship`)
    assert.deepEqual(st.entryOrder.heads.map((id) => st.relationships[id].tuples[0].candidates.length), [0, 1], n)
    assert.equal(Object.values(st.sharedConnect.enactments)[0].status, 'complete', n)
  }
  void SC_PROMPT; void createHolder
})

test('recognition-holder: an introduction between two holders with the register, by a mediator with it — requester and target each open the introduced relationship into their register', async () => {
  const M = await holder(0x6c, true), R = await holder(0x6d, true), T = await holder(0x6e, true)
  const mr = await met(R, M, T0)
  const mt = await met(T, M, T0 + 10_000)
  const intro = await M.h.introduce(mr.b.id, mt.b.id, opts(T0 + 20_000, { label: 'Tia' }))
  assert.equal(intro.ok, true, JSON.stringify(intro))
  await settle([M, R, T], intro.outbound, T0 + 21_000)
  const [po] = await R.h.prompts()
  const req = await R.h.decide(po.id, 'accept', opts(T0 + 22_000))
  assert.equal(req.ok, true, JSON.stringify(req))
  await settle([M, R, T], req.outbound, T0 + 23_000)
  const [pt] = await T.h.prompts()
  const rep = await T.h.decide(pt.id, 'accept', opts(T0 + 24_000))
  assert.equal(rep.ok, true, JSON.stringify(rep))
  await settle([M, R, T], rep.outbound, T0 + 25_000)
  for (const [n, p] of [['R', R], ['T', T], ['M', M]]) {
    const st = await p.read()
    assert.equal(read(n, st), true)
    assert.deepEqual(stateViolations(st), [], n)
  }
  for (const [n, p] of [['R', R], ['T', T]]) {
    const st = await p.read()
    assert.ok((await p.h.contacts()).some((c) => c.provenance === 'introduced'), `${n}: the introduced contact`)
    assert.deepEqual(st.entryOrder.heads.map((id) => st.relationships[id].tuples[0].candidates.length), [0, 1], `${n}: the introduced tuple names the one before`)
  }
})
