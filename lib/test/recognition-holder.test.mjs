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
// tuple; a departure takes the tuples of the relationship out of the register. Every holder of this library keeps
// the register; the holder without it in these runs is one of the published 0.51.0 (gen-recognition-legacy.mjs
// `PUBLISHED`), which runs the earlier rule.
//
// The runs are generated: a fixed seed draws encounters between two holders
// with the register and one of 0.51.0 without it, further tuples, ticks over short and
// long times, resumes, restarts and departures, and after every step a
// second reader, written here and reading the state alone, checks the
// register against the relationships. The run counts what it reached, and a
// way it did not reach is a failed test, not a silent gap.
import { candidatesOf } from '../dist/trust/state.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, digestBytes, sharedConnect as sc, SC_PROMPT } from '../dist/index.js'
import { continuityTestModule, NEW_TUPLE } from '../dist/testing.js'
import { stateViolations, transitionViolations, recognitionOf, withRecognition, openTuple, depart as departPure } from '../dist/internal.js'
import { noRegister } from '../dist/trust/pair-register.js'
import { T0, ev, opts, settle, met, scanned } from './holder-fixture.mjs'
import { PUBLISHED, NOW } from './fixtures/gen-recognition-legacy.mjs'

const DAY = 86_400_000, HOUR = 3_600_000
const MAPPING_01 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** A holder with the testing commands on `lib`: this library (it keeps the register from the start, invariants on),
 *  or the published 0.51.0 (`PUBLISHED`), which runs the earlier rule and keeps no register. */
async function holder (fill, lib = NOW, store = new lib.InMemoryStore()) {
  const seed = new Uint8Array(64).fill(fill)
  const keys = seedKeys(seed)
  const h = await lib.createHolder({ store, keys }, { modules: [lib.continuityTestModule], ...(lib === NOW ? { invariants: true } : {}) })
  return { h, store, keys, seed, fill, lib, read: async () => (await store.read()).state }
}
/** A scans the card B shows and B confirms; no probe and no mapping 0.2 is carried. */
const quiet = (o) => !o.type.endsWith('/continuity-probe/0.1') && !o.type.endsWith('/continuity-mapping/0.2')
async function meetQuiet (A, B, t, keep = quiet) {
  const { bundle } = await scanned(A, B, t)
  const got = await B.h.receive(bundle.envelope, t + 2000)
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 3000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200))
  await settle([A, B], [...got.outbound, ...d.outbound], t + 4000, { keep })
}

/** The same holder opened again over its store, as after a restart. */
const restarted = (p) => holder(p.fill, p.lib, p.store)

/**
 * The reader of these tests: what holds for a holder with the register whatever it has united (the strict
 * readers, with the keys, are in recognition-read and recognition-send). Its register holds exactly the tuples
 * of its relationships; one tuple of each relationship leads and is the only one not deactivated; every tuple's
 * key is an address the holder still has, live, or (gone for the register) a tombstone of a tuple that does not
 * lead; a tuple opened first has no candidate.
 */
function read (name, s) {
  const rec = s.recognition
  if (rec.phase !== 'active') return false
  const f = rec.register.facts
  const rels = Object.values(s.relationships).filter((r) => r.tuples.length > 0)
  const tuples = rels.flatMap((r) => r.tuples)
  assert.deepEqual([...f.tuples], tuples.map((t) => t.ownPairLabel).sort(cmp), `${name}: the register's tuples`)
  for (const r of rels) assert.deepEqual(r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel), [r.activeHead], `${name}: ${r.id} is led by its one active tuple`)
  for (const t of tuples) {
    // a tuple this library opened keeps no list of its candidates, and the register none for it: they follow from the openings
    assert.deepEqual([t.candidates, Object.hasOwn(f.candidates, t.ownPairLabel)], [undefined, false], `${name}: ${t.ownPairLabel} keeps no list of candidates`)
    assert.ok(candidatesOf(s, t).every((c) => c !== t.ownPairLabel && Object.hasOwn(s.openings.led, c)), `${name}: the candidates of ${t.ownPairLabel} are tuples the holder opened`)
    if (f.gone.includes(t.ownPairLabel)) {
      // a key the tick let go: a tombstone, of a tuple that does not lead and keeps no probe
      assert.ok(!Object.hasOwn(s.addresses.keys, t.rkid) && s.addresses.tombstones.includes(t.rkid), `${name}: the key of ${t.ownPairLabel}, gone for the register, is a tombstone`)
      assert.deepEqual([t.deactivated, t.probeIn.kept], [true, null], `${name}: ${t.ownPairLabel}, its key gone, does not lead and keeps no probe`)
      continue
    }
    assert.ok(Object.hasOwn(s.addresses.keys, t.rkid) && s.addresses.keys[t.rkid].label === t.ownPairLabel && s.addresses.keys[t.rkid].retiredAt === undefined, `${name}: the key of ${t.ownPairLabel} is held live`)
    assert.ok(!s.addresses.tombstones.includes(t.rkid), `${name}: the key of ${t.ownPairLabel} is no tombstone`)
  }
  // (of the tuples still held: one that left stays written in the history of the openings)
  const heldLabels = new Set(tuples.map((t) => t.ownPairLabel))
  assert.ok(tuples.some((t) => candidatesOf(s, t).every((c) => !heldLabels.has(c))) || tuples.length === 0, `${name}: the tuple opened first of those held names none of them`)
  assert.deepEqual([f.chainHeads, Object.keys(f.chained), rec.register.old], [[], [], false], `${name}: no chain`)
  return true
}

test('recognition-holder: generated runs of two holders that keep the register and one of the published 0.51.0 that does not — every tuple a holder with the register opens is in the register with the tuples before it as candidates; it takes no mapping 0.1, chains nothing, and a key is live or, gone for the register, a tombstone; the holder without the register still issues its mapping; after every step the second reader agrees', { timeout: 240_000 }, async () => {
  const reached = { scan: 0, bundle: 0, command: 0, again: 0, kept: 0, refused01: 0, oldOwes: 0, depart: 0, restart: 0, longTick: 0, atTerm: 0, steps: 0 }
  for (let seed = 1; seed <= 6; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    const P = { N1: await holder(0x10 + seed), N2: await holder(0x30 + seed), O: await holder(0x50 + seed, PUBLISHED) }
    const names = Object.keys(P)
    const all = () => names.map((n) => P[n])
    const metPairs = new Map()
    let t = T0 + 1000
    const check = async (what) => {
      reached.steps++
      for (const n of names) {
        const s = await P[n].read()
        // (O's state is the published library's, with that library's rules: it holds no register)
        if (n === 'O') { assert.equal(s.recognition, undefined, `seed ${seed} ${what}: O keeps no register`); continue }
        assert.equal(read(`seed ${seed} ${what}: ${n}`, s), true, `seed ${seed} ${what}: ${n} keeps the register`)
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
        await met(P[a], P[b], t); t += 60_000
        carried(await settle(all(), [], t)); t += 60_000
        const key = [a, b].sort().join('+')
        metPairs.set(key, (metPairs.get(key) ?? 0) + 1)
        if (a !== 'O') reached.scan++
        if (b !== 'O') reached.bundle++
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
        assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
        const after = await P[n].read()
        const gone = Object.keys(before.relationships).filter((id) => !Object.hasOwn(after.relationships, id))
        assert.ok(gone.length > 0, 'a relationship left')
        // its tuples left the register with it, and nothing of the register names one of them
        const lost = gone.flatMap((id) => before.relationships[id].tuples.map((q) => q.ownPairLabel))
        assert.ok(lost.every((l) => !JSON.stringify(after.recognition).includes(l)), 'the register names none of the tuples that left')
        reached.depart++
        await check(`step ${step} ${n} let a contact go`)
      }
    }
    // what the run left: kept probes on the holders with the register (a probe that names a candidate was matched under
    // 0.31; here it is kept and nothing follows), and the holder without it still owing its mapping
    for (const n of ['N1', 'N2']) {
      const s = await P[n].read()
      reached.kept += Object.values(s.relationships).flatMap((r) => r.tuples).filter((q) => q.probeIn.kept !== null && candidatesOf(s, q).length > 0).length
      assert.deepEqual(Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping'), [], `${n} owes no mapping`)
    }
    reached.oldOwes += Object.values((await P.O.read()).duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping').length
  }
  for (const [k, n] of Object.entries(reached)) assert.ok(n > 0, `the runs reached "${k}": ${JSON.stringify(reached)}`)
})

test('recognition-holder: a holder with the register and one of the published 0.51.0 without it meet twice — the one without matches the probe and sends its mapping 0.1, the one with the register fails it as an unknown type at stage 6 with no acknowledgement and no commit, and stays with two relationships; the one without keeps owing', async () => {
  const N = await holder(0x63), O = await holder(0x64, PUBLISHED)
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

test('recognition-holder: a contact is let go with the register — the relationship, its tuple, its place in the register and its own anchor leave together', async () => {
  const A = await holder(0x65), B = await holder(0x66)
  const { a, b } = await met(A, B, T0 + 1000)
  await settle([A, B], [], T0 + 60_000)
  const before = await B.read()
  assert.equal(before.recognition.register.facts.tuples.length, 1)
  const left = await B.h.act('trust.depart', { contactId: b.id }, T0 + 80_000, { actId: 'd-1' })
  assert.equal(left.ok, true, JSON.stringify(left))
  const s = await B.read()
  assert.deepEqual([Object.keys(s.relationships), s.recognition.register.facts.tuples, s.recognition.anchors, s.recognition.register.pairs, stateViolations(s)], [[], [], {}, {}, []])
  const gone = await A.h.act('trust.depart', { contactId: a.id }, T0 + 80_000, { actId: 'd-2' })
  assert.equal(gone.ok, true, JSON.stringify(gone))
  const sa = await A.read()
  assert.deepEqual([Object.keys(sa.relationships), sa.recognition.register.facts.tuples, sa.recognition.anchors, stateViolations(sa)], [[], [], {}, []])
})
test('recognition-holder: the register begins on what the earlier rule left behind after every contact went — two holders of the published 0.51.0 meet twice, the acknowledgements of the second meeting are lost and a mapping 0.1 is still under way, both let every contact go: no relationship is left, the outbox and the cache still hold what went before. Each is opened by this library and resumes: the register is empty, the mapping 0.1 still under way is failed in that resume and is not handed out again', async () => {
  const A = await holder(0x6f, PUBLISHED), B = await holder(0x70, PUBLISHED)
  await met(A, B, T0 + 1000)
  await settle([A, B], [], T0 + 60_000)
  // the second meeting: no acknowledgement is carried, so what the earlier rule sent stays under way
  await meetQuiet(B, A, T0 + DAY, (o) => !o.type.endsWith('/delivery-ack/0.1'))
  let closed = 0
  for (const p of [A, B]) {
    let n = 0
    for (const c of await p.h.contacts()) assert.equal((await p.h.act('trust.depart', { contactId: c.id }, T0 + 2 * DAY, { actId: `gone-${p.fill}-${n++}` })).ok, true)
    const s = await p.read()
    assert.equal(Object.keys(s.relationships).length, 0)
    assert.ok(Object.keys(s.outbox).length + Object.keys(s.effects).length > 0, 'the outbox or the cache still holds what went before')
    const open1 = Object.keys(s.outbox).filter((d) => s.outbox[d].type === MAPPING_01 && !['delivered', 'failed'].includes(s.outbox[d].history.at(-1).status))
    p.h = await createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule], invariants: true })
    const began = await p.h.resume(T0 + 3 * DAY)
    const after = await p.read()
    assert.equal(after.recognition.phase, 'active')
    assert.deepEqual([after.recognition.register.facts.tuples, after.recognition.anchors, stateViolations(after)], [[], {}, []])
    assert.deepEqual(open1.map((d) => [after.outbox[d].history.at(-1).status, after.outbox[d].history.at(-1).reason, after.outbox[d].nextAttemptAt]), open1.map(() => ['failed', 'task-expired', undefined]))
    assert.deepEqual(began.events.filter((e) => e.type === 'delivery.status').map((e) => [e.digest, e.status]).sort(), open1.map((d) => [d, 'failed']).sort())
    // (the resume sends again the documents of the earlier holder still under way, a star, a group star and a
    // credential delivery, and names their next attempt a minute on)
    // what the contacts that went left behind is over: a tick lets it go
    assert.equal(began.nextDueAt, T0 + 3 * DAY + 1000)
    await p.h.tick(T0 + 3 * DAY + 1000)
    assert.equal((await p.h.resume(T0 + 3 * DAY + 1000)).nextDueAt, T0 + 3 * DAY + 60_000, 'the time to come back: the next attempt of what is still under way')
    closed += open1.length
    const out = (await p.h.resume(T0 + 3 * DAY + HOUR)).outbound
    assert.deepEqual(out.filter((o) => o.type === MAPPING_01), [], 'no mapping 0.1 goes out any more')
  }
  assert.ok(closed > 0, 'a mapping 0.1 was still under way when the register began')
})
test('recognition-holder: the invariants refuse a holder whose register and relationships disagree — a tuple the register does not hold, a relationship removed, a register that left, one begun as another start than the state before gives, a tuple opened with other candidates than the heads before, and each thing the register does not hold yet; the departure itself gives a state the rules take', async () => {
  // two relationships that stay two: no probe is carried, so nothing is named and nothing recognised
  const A = await holder(0x67), B = await holder(0x68)
  await meetQuiet(A, B, T0 + 1000); await meetQuiet(B, A, T0 + DAY)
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
  const without = { ...s, recognition: { phase: 'pending' } }
  assert.deepEqual(moves(without), ['the register left the state'])
  // a register that begins on a state with relationships is the start that state gives, and nothing else
  // (this state was not written by a start: its tuples were opened under the register, so the probe its head
  // would owe once more is not there; that rule has its own test, recognition-begin)
  const began = (after) => moves(after, without).filter((d) => !d.includes('the probe goes out once more'))
  assert.deepEqual(moves(s, without).filter((d) => !d.includes('and the start names 2')), [])
  assert.deepEqual(began(s), [], 'the tuples as the relationships hold them, nothing chained, nothing united')
  assert.deepEqual(began(withFacts({ tuples: [l0], candidates: {} })), ['the register began with other tuples than the state before gives'])
  assert.deepEqual(began(withFacts({ chained: { [[l0, l1].sort(cmp).join('+')]: l1 } })), ['the register began with other chained than the state before gives'])
  assert.deepEqual(began(withFacts({ united: [[l0, l1].sort(cmp).join('+')] })).filter((d) => d.includes('began')), ['the register began with a pair united or acknowledged'])
  assert.deepEqual(began({ ...s, recognition: { ...rec, anchors: { [l0]: rec.anchors[l0] } } }), ['the register began without the own anchor of every tuple, or with one of a tuple it does not hold'])
  const empty = { ...(await (await holder(0x69)).read()), recognition: { phase: 'pending' } }
  assert.deepEqual(moves(withRecognition(empty, { register: noRegister(), anchors: {} }), empty), [])
  const id0 = s.entryOrder.heads[0]
  const { [id0]: __, ...rest } = s.relationships
  assert.ok(of({ ...s, relationships: rest }) > 0, 'a relationship removed past the register')
  assert.ok(moves(withFacts({ tuples: [l1].sort(cmp) })).some((d) => d.includes('left the register')))
  // a tuple new in the commit, opened with other candidates than the heads before
  // (the openings say l1 stopped leading before the new tuple opened; the relationships before say it led)
  const third = { ...s.relationships[id0].tuples[0], ownPairLabel: 'pair/zz', rkid: 'z6LSzz' }
  const n = s.openings.count
  const opened = { ...s, relationships: { ...s.relationships, 'r-zz': { ...s.relationships[id0], id: 'r-zz', activeHead: 'pair/zz', tuples: [third] } }, openings: { count: n + 1, led: { ...s.openings.led, 'pair/zz': [n + 1], [l1]: [s.openings.led[l1][0], n] } } }
  assert.ok(transitionViolations(s, next(opened), { kind: 'receive' }).some((v) => v.invariant === 'openings' && v.detail.includes('the tuples that led before were')))
  // openTuple itself: on a state whose register does not hold what the relationships hold, the tuple is not opened
  const input = { relId: 'r-new', contactId: 'c-new', ownPairLabel: 'pair/new', counterpartAnchor: 'did:key:z6Mknew', counterpartKeyAgreement: 'z6LSnew' }
  assert.throws(() => openTuple(withFacts({ tuples: [l0], candidates: { [l0]: [] } }), input, 'z6LSownnew', T0 + 2 * DAY), /other candidates than the heads the register has/)
  assert.throws(() => openTuple(withFacts({ tuples: [...f.tuples, 'pair/new'].sort(cmp), candidates: { ...f.candidates, 'pair/new': [] } }), input, 'z6LSownnew', T0 + 2 * DAY), /holds the tuple pair\/new already/)
  const ok = openTuple(s, input, 'z6LSownnew', T0 + 2 * DAY).state
  assert.deepEqual([candidatesOf(ok, Object.values(ok.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === 'pair/new')), Object.hasOwn(ok.recognition.register.facts.candidates, 'pair/new')], [[l0, l1].sort(cmp), false])
  // the departure takes the register with it: the state it gives is one the rules take
  const c = (await A.h.contacts())[0]
  const left = departPure(s, { contactId: c.id }, 10n ** 18n - 1n).state
  assert.equal(of(left), 0, 'the relationships and the register lose the tuples together')
})

const MED = { kind: 'tsp-mediator', address: 'did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de' }

test('recognition-holder: shared connect between two holders with the register — the relationship each side opens is in its register, with the tuple it held before as the candidate', async () => {
  const A = await holder(0x6a), B = await holder(0x6b)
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
    assert.deepEqual(st.entryOrder.heads.map((id) => candidatesOf(st, st.relationships[id].tuples[0]).length), [0, 1], n)
    assert.equal(Object.values(st.sharedConnect.enactments)[0].status, 'complete', n)
  }
  void SC_PROMPT; void createHolder
})

test('recognition-holder: an introduction between two holders with the register, by a mediator with it — requester and target each open the introduced relationship into their register', async () => {
  const M = await holder(0x6c), R = await holder(0x6d), T = await holder(0x6e)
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
    assert.deepEqual(st.entryOrder.heads.map((id) => candidatesOf(st, st.relationships[id].tuples[0]).length), [0, 1], `${n}: the introduced tuple names the one before`)
  }
})
