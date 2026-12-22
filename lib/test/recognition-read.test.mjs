#!/usr/bin/env node
// A holder that keeps the recognition register reads the probes it keeps
// (trust-protocol#271, step 4b-3a-3b-1): the names of a probe are written
// with the probe in the commit that completes it, a hit is taken on with
// its mapping 0.2 issued (named by the entry of that probe) and kept, a
// tuple opened later is read against the kept probes by the duty, and a
// probe let go takes its names with it. The mapping is not sent yet: the
// tests carry the bytes a holder keeps to the other one, as the sending
// duty will.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labeledContext, seal, ecdh, iso, jcs } from '../dist/index.js'
import { xRawOfMk } from '../dist/crypto.js'
import { hitEntry, checkMapping } from '../dist/continuity-mapping.js'
import { continuityTestModule, RECOGNITION_BEGIN, InMemoryStore } from '../dist/testing.js'
import { stateViolations } from '../dist/internal.js'
import { tuplesOf } from '../dist/trust/recognition.js'
import { recognitionDuty } from '../dist/trust/recognition-wire.js'
import { T0, settle, met, person, scanned, opts } from './holder-fixture.mjs'

const DAY = 86_400_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

async function holder (fill, store = new InMemoryStore()) {
  const p = await person(fill, { modules: [continuityTestModule], store })
  if ((await p.read()).recognition.phase !== 'active') assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
  return Object.assign(p, { fill })
}
const tuplesOfState = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
const tupleOf = (s, label) => tuplesOfState(s).find((t) => t.ownPairLabel === label)
const labelsOf = async (P) => new Set(tuplesOfState(await P.read()).map((t) => t.ownPairLabel))
const fresh = async (P, was) => tuplesOfState(await P.read()).find((t) => !was.has(t.ownPairLabel)).ownPairLabel

/** A scans the card B shows, B confirms, and everything but what `keep` holds back is carried (holder-fixture's
 *  `met`, with documents held back: its own settle would deliver them at the next resume of their sender). */
async function meet (A, B, t, people, keep = () => true) {
  const seen = new Set((await B.h.prompts()).map((p) => p.id))
  const { bundle } = await scanned(A, B, t)
  const got = await B.h.receive(bundle.envelope, t + 2000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 200))
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 3000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200))
  await settle(people, [...got.outbound, ...d.outbound], t + 4000, { keep })
}

/** The raw secret and the own anchor of P's tuple `label`. */
async function keysOf (P, s, label) {
  const t = tupleOf(s, label), ctx = await labeledContext(P.seed, label)
  return { tuple: t, anchor: ctx.anchor, shared: await ecdh(ctx.x.priv, xRawOfMk(t.counterpartKeyAgreement)) }
}

/**
 * The reader with the keys: for every tuple that keeps a probe, the held tuples the probe names, computed here
 * from the kept bytes (the entry of each other tuple's counterpart anchor under the probe's key), against what
 * the register holds; every anchor held is the tuple's own; every pair taken on by a hit holds a mapping that
 * names an entry. Returns the names by tuple.
 */
async function read (name, P) {
  const s = await P.read(), rec = s.recognition, f = rec.register.facts
  const all = tuplesOfState(s)
  const names = {}
  for (const t of all) {
    if (t.probeIn.kept === null) { assert.ok(!Object.hasOwn(f.probes, t.ownPairLabel), `${name}: no names without a kept probe (${t.ownPairLabel})`); continue }
    const k = await keysOf(P, s, t.ownPairLabel)
    const listed = []
    for (const u of all) {
      if (u.ownPairLabel === t.ownPairLabel) continue
      if ((await hitEntry(k.shared, { own: k.anchor, counterpart: t.counterpartAnchor }, u.counterpartAnchor, t.probeIn.kept.blinded)) !== null) listed.push(u.ownPairLabel)
    }
    names[t.ownPairLabel] = listed.sort(cmp)
    // a kept probe has its entry in the register, also where it names nothing; only while a reading is owed (a
    // tuple just opened, the duty that reads not run yet: `read` on the duty) may the names lag behind the bytes.
    // A duty that only has a mapping to hand over excuses nothing
    if (s.duties.recognition?.read === true) continue
    assert.ok(Object.hasOwn(f.probes, t.ownPairLabel), `${name}: the register holds an entry for the probe kept on ${t.ownPairLabel}`)
    assert.deepEqual(f.probes[t.ownPairLabel], names[t.ownPairLabel], `${name}: the register's names of the probe kept on ${t.ownPairLabel}`)
  }
  for (const [t, a] of Object.entries(rec.anchors)) assert.equal(a, (await P.keys.anchorOf(t)).anchor, `${name}: the anchor held for ${t} is its own`)
  assert.deepEqual(stateViolations(s), [], name)
  return { s, names }
}

/** The mapping P keeps over `pair`, as the document the sending duty will hand over: on the tuple it travels on. */
async function kept (P, pair, when) {
  const s = await P.read(), rec = s.recognition
  const via = rec.register.facts.owed[pair][0], k = await keysOf(P, s, via)
  const doc = { id: crypto.randomUUID(), type: MAPPING_2, issuer: k.anchor, recipient: k.tuple.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(when), payload: JSON.parse(rec.register.pairs[pair].out.artifact) }
  return seal(doc, k.tuple.counterpartKeyAgreement, { ephSeed: crypto.getRandomValues(new Uint8Array(32)), nonce: crypto.getRandomValues(new Uint8Array(12)) })
}

/** The encounter index of P's tuple `label` (`side`: 'a' or 'b' of `ends`). */
const indexOf = (ends, side, label) => ends.findIndex((e) => e[side] === label)

test('recognition-read: two holders with the register meet twice — each names the probe that completes on its second tuple in the commit that keeps it, takes the hit on with a mapping that names the entry, and keeps it; carried over, each mapping is taken by the other, and both end with one relationship led by the same encounter', { timeout: 60_000 }, async () => {
  const A = await holder(0xb0), B = await holder(0xb1)
  const lost = (o) => o.type !== MAPPING_2
  const ends = []
  let t = T0 + 1000
  for (let i = 0; i < 2; i++) {
    const wa = await labelsOf(A), wb = await labelsOf(B)
    // the mappings the two hand over are lost here: what each keeps is looked at first, then carried by the test
    await meet(A, B, t, [A, B], lost); await settle([A, B], [], t + 60_000, { keep: lost })
    ends.push({ a: await fresh(A, wa), b: await fresh(B, wb) }); t += 120_000
  }
  for (const [n, P, side] of [['A', A, 'a'], ['B', B, 'b']]) {
    const { s, names } = await read(n, P)
    const f = s.recognition.register.facts
    assert.deepEqual(names, { [ends[0][side]]: [], [ends[1][side]]: [ends[0][side]] }, `${n}: the probe on the second tuple names the first`)
    assert.deepEqual(f.probes, names, `${n}: and the register holds exactly that`)
    const pair = Object.keys(f.owed)
    assert.equal(pair.length, 1, `${n}: one pair taken on`)
    assert.deepEqual(f.owed[pair[0]], [ends[1][side]], `${n}: its mapping travels on the tuple that keeps the probe`)
    const r = s.recognition.register.pairs[pair[0]]
    assert.deepEqual([r.by, r.held, r.closed], ['hit', null, null], `${n}: a hit taken on, nothing verified yet`)
    assert.ok('entry' in JSON.parse(r.out.artifact).body && !('prior' in JSON.parse(r.out.artifact).body), `${n}: the first mapping names no anchor in clear (N7)`)
    assert.equal(Object.values(s.relationships).filter((x) => x.tuples.length).length, 2, `${n}: nothing is united by a hit`)
    assert.notEqual(s.duties.recognition?.read, true, `${n}: no reading is owed`)
  }
  // each one's kept mapping, carried to the other
  const pa = Object.keys((await A.read()).recognition.register.facts.owed)[0], pb = Object.keys((await B.read()).recognition.register.facts.owed)[0]
  const atB = await B.h.receive(await kept(A, pa, t), t)
  assert.equal(atB.disposition, 'unique', JSON.stringify(atB))
  const atA = await A.h.receive(await kept(B, pb, t + 1000), t + 1000)
  assert.equal(atA.disposition, 'unique', JSON.stringify(atA))
  const heads = []
  for (const [n, P, side] of [['A', A, 'a'], ['B', B, 'b']]) {
    const { s } = await read(`${n} united`, P)
    const rels = Object.values(s.relationships).filter((x) => x.tuples.length)
    assert.equal(rels.length, 1, `${n}: one relationship`)
    heads.push(indexOf(ends, side, rels[0].activeHead))
    assert.deepEqual(s.recognition.register.facts.united.length, 1)
    // the mapping that arrived answers nothing new: the pair was taken on, its own mapping stands as it was
    assert.equal(Object.keys(s.recognition.register.pairs).length, 1, `${n}: no second mapping issued`)
  }
  assert.equal(heads[0], heads[1], 'both are led by the tuple of the same encounter')
})

test('recognition-read: a tuple opened after the probe that names it — the bundle of the first encounter reaches A after the second encounter is complete: the probe kept on A\'s other tuple named nothing; opening owes a reading, the duty survives a restart, and the next resume reads the kept probe with the new tuple\'s key and takes the hit on', { timeout: 60_000 }, async () => {
  let A = await holder(0xb2); const B = await holder(0xb3)
  let t = T0 + 1000
  // encounter 1: A shows, B scans; the bundle is held back
  const first = await scanned(B, A, t)
  const b1 = await fresh(B, new Set())
  // encounter 2, complete: A opens its tuple for it first
  const wb = await labelsOf(B)
  const keep = (o) => o.digest !== first.bundle.digest
  await meet(B, A, t += 60_000, [A, B], keep)                         // A shows, B scans, A confirms
  await settle([A, B], [], t += 60_000, { keep })
  const a2 = await fresh(A, new Set()), b2 = await fresh(B, wb)
  let r = await read('A before the first bundle', A)
  assert.deepEqual(r.names, { [a2]: [] }, 'the probe on A\'s tuple names B\'s first tuple, which A does not hold yet')
  assert.deepEqual(Object.keys(r.s.recognition.register.facts.owed), [])
  // the first bundle arrives: A opens the tuple of encounter 1, with the one it holds as its candidate
  const got = await A.h.receive(first.bundle.envelope, t += 1000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got))
  const a1 = await fresh(A, new Set([a2]))
  let s = await A.read()
  assert.deepEqual(s.duties.recognition, { kind: 'recognition', v: 1, id: 'recognition', read: true }, 'a reading is owed, due at once')
  assert.deepEqual([s.recognition.register.facts.probes, Object.keys(s.recognition.register.facts.owed)], [{ [a2]: [] }, []], 'the register has not read yet')
  assert.ok(got.nextDueAt !== undefined && got.nextDueAt <= t, `the holder is told to resume: ${got.nextDueAt}`)
  A = await holder(A.fill, A.store)                                    // a restart between the opening and the reading
  assert.equal((await A.read()).duties.recognition.read, true, 'the owed reading is in the state')
  const res = await A.h.resume(t += 1000)
  r = await read('A after the reading', A)
  assert.deepEqual(r.names, { [a2]: [a1], ...(tupleOf(r.s, a1).probeIn.kept ? { [a1]: r.names[a1] } : {}) })
  const f = r.s.recognition.register.facts
  assert.deepEqual(Object.keys(f.owed).map((p) => tuplesOf(p)), [[a1, a2].sort(cmp)], 'the hit is taken on')
  assert.deepEqual(f.owed[Object.keys(f.owed)[0]], [a2], 'travelling on the tuple that keeps the probe')
  assert.equal(Object.hasOwn(r.s.duties, 'recognition'), false, 'the reading is done, the duty ended')
  // B takes the mapping A keeps: over B's two tuples
  const atB = await B.h.receive(await kept(A, Object.keys(f.owed)[0], t += 1000), t)
  assert.equal(atB.disposition, 'unique', JSON.stringify(atB))
  const sb = await B.read()
  assert.deepEqual(Object.values(sb.relationships).filter((x) => x.tuples.length).map((x) => x.tuples.map((q) => q.ownPairLabel).sort(cmp)), [[b1, b2].sort(cmp)])
  void res; void opts
})

test('recognition-read: a state of the version before, which kept a probe and named none — the register holds no entry for the probe kept on A\'s tuple and no anchor; a tuple opened then owes a reading, and the reading names that probe from its bytes and takes the hit on, without a probe arriving and without a term beginning anew for anything else', { timeout: 60_000 }, async () => {
  let A = await holder(0xb8); const B = await holder(0xb9)
  let t = T0 + 1000
  const first = await scanned(B, A, t)
  const keep = (o) => o.digest !== first.bundle.digest
  await meet(B, A, t += 60_000, [A, B], keep)
  await settle([A, B], [], t += 60_000, { keep })
  const a2 = await fresh(A, new Set())
  // as lib 0.51.0 left it: the probe is kept on the tuple, the register names no probe and holds no anchor
  const v = await A.store.read()
  const s0 = v.state
  assert.ok(tupleOf(s0, a2).probeIn.kept !== null)
  const old = { ...s0, recognition: { phase: 'active', anchors: {}, register: { ...s0.recognition.register, facts: { ...s0.recognition.register.facts, probes: {} } } } }
  assert.equal((await A.store.commit(v.version, old)).ok, true)
  A = await holder(A.fill, A.store)
  assert.deepEqual(stateViolations(await A.read()), [], 'a state the version before wrote is one this version opens')
  const got = await A.h.receive(first.bundle.envelope, t += 1000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got))
  const a1 = await fresh(A, new Set([a2]))
  assert.equal((await A.read()).duties.recognition.read, true)
  await A.h.resume(t += 1000)
  const { s, names } = await read('A after the reading', A)
  assert.deepEqual(names[a2], [a1])
  assert.deepEqual(Object.keys(s.recognition.register.facts.owed).map((p) => tuplesOf(p)), [[a1, a2].sort(cmp)], 'the hit on the probe kept before is taken on')
  assert.equal(Object.hasOwn(s.duties, 'recognition'), false)
})

test('recognition-read: a kept probe let go takes its names with it — the tick after 90 days drops the probe and the register\'s names of it in one commit; the pair taken on by its hit keeps its record, and a mapping it can no longer issue anew is still the one it keeps', { timeout: 60_000 }, async () => {
  const A = await holder(0xb4), B = await holder(0xb5)
  let t = T0 + 1000
  await met(A, B, t); await settle([A, B], [], t + 60_000)
  await met(A, B, t += 120_000); await settle([A, B], [], t += 60_000)
  const before = (await read('A before', A)).s
  const named = Object.keys(before.recognition.register.facts.probes)
  assert.equal(named.length, 2)
  const pair = Object.keys(before.recognition.register.facts.owed)[0], artifact = before.recognition.register.pairs[pair].out.artifact
  await A.h.tick(t += 89 * DAY)
  assert.deepEqual(Object.keys((await read('A at 89 days', A)).s.recognition.register.facts.probes).sort(cmp), named.sort(cmp), 'kept')
  await A.h.tick(t += 2 * DAY)
  const { s } = await read('A after the probes went', A)
  assert.deepEqual([tuplesOfState(s).map((q) => q.probeIn.kept), s.recognition.register.facts.probes], [[null, null], {}], 'the bytes and the names, together')
  assert.equal(s.recognition.register.pairs[pair].out.artifact, artifact, 'the pair taken on keeps its mapping')
  assert.deepEqual(Object.keys(s.recognition.register.facts.owed), [pair])
})

test('recognition-read: generated meetings of three holders with the register, in drawn directions and with documents held back and delivered later — after every step the names the register holds for a kept probe are the ones its bytes give, and every mapping a holder keeps is one the counterpart verifies', { timeout: 240_000 }, async () => {
  const reached = { hits: 0, readFound: 0, readFoundNothing: 0, verified: 0, heldBack: 0, steps: 0 }
  for (let seed = 1; seed <= 4; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    const P = [await holder(0xc0 + seed * 3), await holder(0xc1 + seed * 3), await holder(0xc2 + seed * 3)]
    let t = T0 + 1000
    const late = [], held = new Set(), pairsSeen = new Set()
    const carry = (out, when) => settle(P, out, when, { keep: (o) => !held.has(o.digest) })
    const check = async (what) => {
      reached.steps++
      for (const [i, p] of P.entries()) {
        const { s } = await read(`seed ${seed} ${what}: holder ${i}`, p)
        for (const pair of Object.keys(s.recognition.register.pairs)) if (!pairsSeen.has(i + ' ' + pair)) { pairsSeen.add(i + ' ' + pair); reached.hits++ }
        // every mapping kept verifies with the keys of the counterpart of its two tuples
        for (const [pair, rec] of Object.entries(s.recognition.register.pairs)) {
          const via = s.recognition.register.facts.owed[pair][0], other = tuplesOf(pair).find((l) => l !== via)
          const tv = tupleOf(s, via), to = tupleOf(s, other)
          const q = P.find((c) => c !== p && true)
          let done = false
          for (const c of P) {
            if (c === p) continue
            const sc = await c.read()
            const cv = tuplesOfState(sc).find((u) => u.counterpartAnchor === s.recognition.anchors[via]), co = tuplesOfState(sc).find((u) => u.counterpartAnchor === s.recognition.anchors[other])
            if (!cv || !co) continue
            const kv = await keysOf(c, sc, cv.ownPairLabel), ko = await keysOf(c, sc, co.ownPairLabel)
            const res = await checkMapping({
              artifact: JSON.parse(rec.out.artifact), arrival: cv.ownPairLabel,
              tuples: { [cv.ownPairLabel]: { own: kv.anchor, counterpart: cv.counterpartAnchor, shared: kv.shared }, [co.ownPairLabel]: { own: ko.anchor, counterpart: co.counterpartAnchor, shared: ko.shared } },
              list: [co.ownPairLabel], mutual: [], takenOver: [], held: [],
            })
            assert.equal(res.ok, true, `seed ${seed} ${what}: the mapping holder ${i} keeps over ${pair} verifies at its counterpart`)
            done = true; reached.verified++
          }
          assert.ok(done, `seed ${seed} ${what}: both tuples of ${pair} are toward one counterpart`)
          void tv; void to; void q
        }
      }
    }
    for (let step = 0; step < 7; step++) {
      // the first run opens with a fixed script, so that a reading that finds a hit is reached whatever the seed
      // draws: an encounter whose bundle is held back, a complete one between the same two, then the late bundle
      const forced = seed === 1 ? [[2, 0, 1], [0, 0, 1], [3]][step] : undefined
      const op = forced ? forced[0] : rnd(4)
      const a = forced && forced.length > 1 ? forced[1] : rnd(3), b = forced && forced.length > 1 ? forced[2] : [0, 1, 2].filter((i) => i !== a)[rnd(2)]
      if (op <= 1) {
        await meet(P[a], P[b], t, P, (o) => !held.has(o.digest)); t += 60_000
        await carry([], t); t += 60_000
        await check(`step ${step} ${a} met ${b}`)
      } else if (op === 2) {
        // b shows, a scans; the bundle is held back and delivered at a later step
        const { bundle } = await scanned(P[a], P[b], t); t += 60_000
        late.push({ to: b, bundle }); held.add(bundle.digest); reached.heldBack++
        await carry([], t); t += 60_000
        await check(`step ${step} ${a} scanned ${b}, the bundle held back`)
      } else if (late.length) {
        const { to, bundle } = late.shift()
        held.delete(bundle.digest)
        const got = await P[to].h.receive(bundle.envelope, t); t += 60_000
        assert.equal(got.disposition, 'unique', JSON.stringify(got))
        // the opening owes a reading; the very next resume of this holder does it, and nothing else arrives between
        const opened = await P[to].read()
        assert.equal(opened.duties.recognition?.read, true, 'a reading is owed')
        const owed = Object.keys(opened.recognition.register.facts.owed).length
        const resumed = await P[to].h.resume(t)
        const after = await P[to].read()
        assert.equal(Object.hasOwn(after.duties, 'recognition'), false, 'the reading is done')
        reached[Object.keys(after.recognition.register.facts.owed).length > owed ? 'readFound' : 'readFoundNothing']++
        await carry([...got.outbound, ...resumed.outbound], t); t += 60_000
        await check(`step ${step} a late bundle reached ${to}`)
      }
    }
    for (const { to, bundle } of late) { held.delete(bundle.digest); const got = await P[to].h.receive(bundle.envelope, t); assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 200)); await carry(got.outbound, t += 60_000) }
    await check('the end')
  }
  for (const [k, v] of Object.entries(reached)) assert.ok(v > 0, `the runs reached "${k}": ${JSON.stringify(reached)}`)
})

test('recognition-read: the duty writes only on the probes it prepared on — handed a state whose kept probe is another one (an earlier duty of the same resume changed it), it writes nothing and owes the reading again at once; and the invariants refuse names the register holds for a tuple that keeps no probe', { timeout: 60_000 }, async () => {
  const A = await holder(0xb6), B = await holder(0xb7)
  let t = T0 + 1000
  await met(A, B, t); await settle([A, B], [], t + 60_000)
  await met(A, B, t += 120_000); await settle([A, B], [], t += 60_000)
  const { s } = await read('A', A)
  const on = Object.keys(s.recognition.register.facts.probes).find((l) => s.recognition.register.facts.probes[l].length > 0)
  const owing = { ...s, duties: { ...s.duties, recognition: { kind: 'recognition', v: 1, id: 'recognition', read: true } } }
  const duty = recognitionDuty(10n ** 18n - 1n)
  const probes = Object.fromEntries(tuplesOfState(s).filter((q) => q.probeIn.kept).map((q) => [q.ownPairLabel, q.probeIn.kept.probe]))
  const prep = { anchors: {}, read: { event: { kind: 'read', names: s.recognition.register.facts.probes }, issued: [], probes }, sends: [] }
  const fits = duty.apply(owing, owing.duties.recognition, { prepared: { value: prep } }, t + 1000)
  assert.deepEqual([fits.duties ?? [], jcs(fits.state.recognition)], [[], jcs(s.recognition)], 'on the probes it prepared on: read, nothing new, no duty again')
  const other = duty.apply(owing, owing.duties.recognition, { prepared: { value: { ...prep, read: { ...prep.read, probes: { ...probes, [on]: String(BigInt(probes[on]) + 1n) } } } } }, t + 1000)
  assert.equal(other.state, owing, 'another probe than prepared on: the state as it was')
  assert.deepEqual(other.duties, [{ kind: 'recognition', v: 1, id: 'recognition', read: true }], 'and the reading owed again, due at once')
  const without = duty.apply(owing, owing.duties.recognition, { prepared: { value: null } }, t + 1000)
  assert.deepEqual(without.duties, [{ kind: 'recognition', v: 1, id: 'recognition', read: true }])
  // names without a kept probe
  const rel = Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === on))
  const dropped = { ...s, relationships: { ...s.relationships, [rel.id]: { ...rel, tuples: rel.tuples.map((q) => (q.ownPairLabel === on ? { ...q, probeIn: { ...q.probeIn, kept: null } } : q)) } } }
  assert.ok(stateViolations(dropped).some((v) => v.invariant === 'recognition' && v.detail.includes('keeps no probe')))
})

test('recognition-read: a probe replaced by a later one of the same tuple — the acknowledgements of the first are lost, the counterpart sends a fresh probe, and the commit that keeps the second writes its names: sequence, bytes and names move together, and the pair taken on by the first keeps its term', { timeout: 60_000 }, async () => {
  const A = await holder(0xba), B = await holder(0xbb)
  const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
  let t = T0 + 1000
  await met(A, B, t); await settle([A, B], [], t + 60_000)
  const wa = await labelsOf(A)
  // the second encounter with every acknowledgement lost: the probes arrive and complete, their senders do not learn it
  // (and every mapping 0.2 is lost throughout: a union would deactivate a tuple, and its probe duty with it)
  await meet(A, B, t += 120_000, [A, B], (o) => o.type !== ACK && o.type !== MAPPING_2)
  const a2 = await fresh(A, wa)
  const one = await read('A after the first probe', A)
  const seq1 = tupleOf(one.s, a2).probeIn.kept.probe, bytes1 = jcs(tupleOf(one.s, a2).probeIn.kept.blinded)
  const pair = Object.keys(one.s.recognition.register.facts.owed)[0], since = one.s.recognition.register.pairs[pair].since
  assert.ok(one.names[a2].length === 1, 'the first probe names the first tuple')
  // later, with nothing lost: the senders' probe duties send afresh
  for (let i = 0; i < 6 && tupleOf(await A.read(), a2).probeIn.kept.probe === seq1; i++) await settle([A, B], [], t += 3_600_000, { keep: (o) => o.type !== MAPPING_2 })
  const two = await read('A after the second probe', A)
  const k = tupleOf(two.s, a2).probeIn.kept
  assert.ok(BigInt(k.probe) > BigInt(seq1), `a later probe is kept: ${seq1} → ${k.probe}`)
  assert.notEqual(jcs(k.blinded), bytes1, 'other bytes (fresh padding)')
  assert.deepEqual(two.s.recognition.register.facts.probes[a2], two.names[a2], 'the names in the register are those of the bytes kept now')
  assert.equal(two.s.recognition.register.pairs[pair].since, since, 'the pair taken on keeps its term: it was not lapsed')
})
