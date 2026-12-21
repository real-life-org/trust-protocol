#!/usr/bin/env node
// trust/recognition-wire.ts: a holder that keeps the recognition register
// takes the continuity mapping 0.2, unites and names the head
// (trust-protocol#271, step 4b-3a-3a). Real holders with the invariants
// on; the counterpart's mapping is issued here with the counterpart's own
// keys, sealed and delivered: the holder under test answers nothing yet
// (it issues its answer and keeps it; the duty that sends it is the next
// step).
//
// The runs are generated. After every delivery a second reader, written
// here, holds the holder against what the accepted mappings say: the
// relationships are the connected components of the accepted pairs, each
// led by the end of an accepted pair with the greatest record anchor (the
// rank computed here from the keys of both sides), one tuple of each not
// deactivated. The run counts what it reached.
import { fixedEntropy } from './fixtures/gen-recognition-legacy.mjs'
import { candidatesOf } from '../dist/trust/state.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labeledContext, seal, ecdh, iso, digestBytes, jcs } from '../dist/index.js'
import { xRawOfMk } from '../dist/crypto.js'
import { probeKeyOf, blindPrior } from '../dist/continuity.js'
import { issueMapping, checkMapping } from '../dist/continuity-mapping.js'
import { continuityTestModule, RECOGNITION_BEGIN, InMemoryStore } from '../dist/testing.js'
import { stateViolations, transitionViolations, findContact, lead } from '../dist/internal.js'
import { projected, mapping2Task, termsFor } from '../dist/trust/recognition-wire.js'
import { commit } from '../dist/trust/pair-register.js'
import { pairOf, tuplesOf } from '../dist/trust/recognition.js'
import { T0, opts, settle, met, person, ev, scanned } from './holder-fixture.mjs'

const DAY = 86_400_000
const MAPPING_2 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.2'
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const BOUND = 10n ** 18n - 1n

async function holder (fill, store = new InMemoryStore(), entropy) {
  const p = await person(fill, { modules: [continuityTestModule], store, ...(entropy ? { entropy } : {}) })
  if ((await p.read()).recognition.phase !== 'active') assert.equal((await p.h.act(RECOGNITION_BEGIN, {}, T0)).ok, true)
  return Object.assign(p, { fill })
}
const tuplesOfState = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)

// These tests are about the reception alone: the holders here never read a probe and never send a mapping of
// their own. The carrier drops every probe (so no probe completes, nothing is named, no hit is taken on) and
// every mapping 0.2 a holder hands over (the answer it issues stays what it keeps); the mappings that arrive are
// the ones a test issues. Two holders recognising each other by themselves is test/recognition-send.test.mjs.
const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const quiet = (o) => o.type !== PROBE && o.type !== MAPPING_2
const carry = (people, out, when) => settle(people, out, when, { keep: quiet })
/** A scans the card B shows and B confirms, carried quietly. */
async function meet (A, B, t) {
  const seen = new Set((await B.h.prompts()).map((p) => p.id))
  const { bundle } = await scanned(A, B, t)
  const got = await B.h.receive(bundle.envelope, t + 2000)
  assert.equal(got.disposition, 'unique', JSON.stringify(got).slice(0, 200))
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm' && !seen.has(p.id))
  const d = await B.h.decide(prompt.id, 'accept', opts(t + 3000))
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200))
  await carry([A, B], [...got.outbound, ...d.outbound], t + 4000)
}

/** A and B after `n` encounters, alternately scanned: the tuples of each side in the order they were opened,
 *  A's i-th and B's i-th the two ends of one encounter. */
async function pairOfHolders (fa, fb, n, t0 = T0 + 1000) {
  const A = await holder(fa), B = await holder(fb)
  const ends = []
  for (let i = 0; i < n; i++) {
    const before = { a: new Set(tuplesOfState(await A.read()).map((t) => t.ownPairLabel)), b: new Set(tuplesOfState(await B.read()).map((t) => t.ownPairLabel)) }
    if (i % 2 === 0) await meet(A, B, t0 + i * DAY); else await meet(B, A, t0 + i * DAY)
    await carry([A, B], [], t0 + i * DAY + 60_000)
    const a = tuplesOfState(await A.read()).find((t) => !before.a.has(t.ownPairLabel)), b = tuplesOfState(await B.read()).find((t) => !before.b.has(t.ownPairLabel))
    assert.equal(a.counterpartAnchor, (await B.keys.anchorOf(b.ownPairLabel)).anchor, 'the two ends of one encounter')
    ends.push({ a: a.ownPairLabel, b: b.ownPairLabel })
  }
  return { A, B, ends, t: t0 + n * DAY }
}

/** The raw secret of the pair keys of `own`'s tuple `label` (the counterpart's key from the tuple). */
async function sharedOf (P, label) {
  const t = tuplesOfState(await P.read()).find((x) => x.ownPairLabel === label)
  const ctx = await labeledContext(P.seed, label)
  return { tuple: t, anchor: ctx.anchor, shared: await ecdh(ctx.x.priv, xRawOfMk(t.counterpartKeyAgreement)) }
}

/** B's mapping to A over the encounters `other` and `via` (indices into `ends`), travelling on `via`: a sealed
 *  document of the type 0.2. `names`: 'prior' or 'entry'; `break`: a way to spoil it. */
async function mappingFrom (B, ends, other, via, { names = 'prior', revision = '1', when, spoil = null, issuedAt = when } = {}) {
  const o = await sharedOf(B, ends[other].b), v = await sharedOf(B, ends[via].b)
  // `to` is the receiver's anchor of the arrival tuple, `next` the sender's
  const naming = names === 'prior'
    ? { prior: o.anchor }
    // the entry of the receiver's own probe: its own pair anchor of the named tuple under k_p of its sending direction
    : { entry: await blindPrior(await probeKeyOf(v.shared, v.tuple.counterpartAnchor, v.anchor), o.tuple.counterpartAnchor) }
  const body = { type: 'continuity-mapping@2', ...naming, next: v.anchor, to: v.tuple.counterpartAnchor, revision, issuedAt: iso(issuedAt) }
  let m = await issueMapping(body, spoil === 'mac1' ? v.shared : o.shared, spoil === 'mac2' ? o.shared : v.shared)
  if (spoil === 'body') m = { body: { ...m.body, revision: String(BigInt(revision) + 7n) }, proof: m.proof }
  const doc = { id: crypto.randomUUID(), type: MAPPING_2, issuer: v.anchor, recipient: v.tuple.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(when), payload: m }
  const envelope = await seal(doc, v.tuple.counterpartKeyAgreement, { ephSeed: crypto.getRandomValues(new Uint8Array(32)), nonce: crypto.getRandomValues(new Uint8Array(12)) })
  return { envelope, payload: m }
}

/** The record anchor of A's tuple `label`: the smaller of its two pair anchors as strings. */
async function recordAnchor (A, s, label) {
  const own = (await A.keys.anchorOf(label)).anchor, cp = tuplesOfState(s).find((t) => t.ownPairLabel === label).counterpartAnchor
  return own < cp ? own : cp
}

/** The second reader: A's state against the pairs it accepted. */
async function read (name, A, accepted) {
  const s = await A.read()
  const labels = tuplesOfState(s).map((t) => t.ownPairLabel).sort(cmp)
  // connected components of the accepted pairs
  const of = new Map(labels.map((l) => [l, l]))
  const root = (x) => { while (of.get(x) !== x) x = of.get(x); return x }
  for (const p of accepted) { const [x, y] = tuplesOf(p); of.set(root(x), root(y)) }
  const comps = new Map()
  for (const l of labels) comps.set(root(l), [...(comps.get(root(l)) ?? []), l])
  const want = [...comps.values()].map((g) => g.sort(cmp)).sort((a, b) => cmp(a[0], b[0]))
  const rels = Object.values(s.relationships).filter((r) => r.tuples.length > 0)
  assert.deepEqual(rels.map((r) => r.tuples.map((t) => t.ownPairLabel).sort(cmp)).sort((a, b) => cmp(a[0], b[0])), want, `${name}: the relationships are the components of the accepted pairs`)
  for (const r of rels) {
    const g = r.tuples.map((t) => t.ownPairLabel)
    const ends = g.filter((t) => [...accepted].some((p) => tuplesOf(p).includes(t)))
    let head = g[0]
    if (ends.length) {
      const ranked = []
      for (const t of ends) ranked.push([await recordAnchor(A, s, t), t])
      head = ranked.sort((x, y) => cmp(y[0], x[0]))[0][1]
    }
    assert.equal(r.activeHead, head, `${name}: ${r.id} is led by the end of an accepted pair with the greatest record anchor`)
    assert.deepEqual(r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel), [head], `${name}: one tuple of ${r.id} is not deactivated`)
  }
  const rec = s.recognition
  assert.deepEqual([...rec.register.facts.united].sort(cmp), [...accepted].sort(cmp), `${name}: the register's united pairs`)
  for (const [t, a] of Object.entries(rec.anchors)) assert.equal(a, (await A.keys.anchorOf(t)).anchor, `${name}: the anchor held for ${t} is its own`)
  for (const t of tuplesOfState(s)) assert.ok(Object.hasOwn(s.addresses.keys, t.rkid) && !s.addresses.tombstones.includes(t.rkid), `${name}: the key of ${t.ownPairLabel} is held`)
  assert.deepEqual(stateViolations(s), [], name)
  return s
}

test('recognition-wire: generated runs — B sends A mappings 0.2 over drawn pairs of their encounters, good and spoiled, new, repeated and of lower revision, with restarts and ticks between; after every delivery A\'s relationships are the components of the accepted pairs, each led by the greatest record anchor among their ends, and every answer A holds verifies at B', { timeout: 300_000 }, async () => {
  const reached = { accepted: 0, grown: 0, onNonHead: 0, repeatNewDoc: 0, duplicate: 0, lowerRevision: 0, higherRevision: 0, badMac1: 0, badMac2: 0, badBody: 0, afterCacheTaken: 0, afterCacheRefused: 0, refusedAgain: 0, headMovedInUnion: 0, otherBody: 0, notAdmitted: 0, entry: 0, restart: 0, tick: 0, answers: 0 }
  for (let seed = 1; seed <= 5; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    const n = 3 + (seed % 2)
    let { A, B, ends, t } = await pairOfHolders(0x10 + seed, 0x40 + seed, n)
    const accepted = new Set(), revisionOf = new Map(), bodyOf = new Map(), sent = []
    await read(`seed ${seed} start`, A, accepted)
    for (let step = 0; step < 12; step++) {
      t += 60_000
      const ctx = `seed ${seed} step ${step}`
      // the first run begins with a fixed script, so that what needs a particular order is reached whatever the seed
      // draws: two relationships that each grew, then united; a higher revision, then a lower one
      const forced = seed === 1 ? [[0, 1, 'plain'], [2, 3, 'plain'], [1, 2, 'plain'], [0, 1, 'higher'], [0, 1, 'lower'], 'tick', 'first', 'second'][step] : undefined
      if (forced === 'tick') { t += 200 * DAY; await A.h.tick(t); reached.tick++; await read(`${ctx} ticked`, A, accepted); continue }
      const op = forced === 'first' || forced === 'second' ? 2 : forced ? 9 : rnd(10)
      if (op === 0) { A = await holder(A.fill, A.store); reached.restart++; await read(`${ctx} restarted`, A, accepted); continue }
      if (op === 1) { t += [3_600_000, 91 * DAY, 200 * DAY][rnd(3)]; await A.h.tick(t); reached.tick++; await read(`${ctx} ticked`, A, accepted); continue }
      if (op === 2 && sent.length) {
        // the very same document again: the effect cache answers
        // (scripted: the first document, below the revision held by now, and the second, still what A holds)
        const again = forced === 'first' ? sent[0] : forced === 'second' ? sent[1] : sent[rnd(sent.length)], stateBefore = await A.read()
        const r = await A.h.receive(again.envelope, t)
        // a document A took is answered from the effect cache while its entry stands: the stored acknowledgement
        // again, the register as it was. After the cache let it go (a long tick) it is evaluated afresh: a repeat of
        // what A holds is taken and acknowledged, one below the revision A holds by now is refused. One A refused
        // is refused again
        const cached = Object.hasOwn(stateBefore.effects, again.digest ?? '')
        const stillHeld = again.taken && revisionOf.get(again.pair) === again.revision && bodyOf.get(again.pair) === again.body
        const expected = !again.taken ? 'failed' : cached ? 'duplicate-known' : stillHeld ? 'unique' : 'failed'
        assert.equal(r.disposition, expected, `${ctx}: cached ${cached}, still held ${stillHeld}`)
        if (expected === 'failed') assert.equal(r.outbound, undefined, `${ctx}: no acknowledgement`)
        else assert.deepEqual(r.outbound.map((o) => o.type), [ACK], ctx)
        if (expected !== 'unique') assert.equal(jcs((await A.read()).recognition), jcs(stateBefore.recognition), `${ctx}: the register as it was`)
        reached[expected === 'duplicate-known' ? 'duplicate' : expected === 'unique' ? 'afterCacheTaken' : again.taken ? 'afterCacheRefused' : 'refusedAgain']++
        await read(`${ctx} the same document again`, A, accepted)
        continue
      }
      const via = forced ? forced[1] : rnd(n), other = forced ? forced[0] : [...Array(n).keys()].filter((i) => i !== via)[rnd(n - 1)]
      const p = pairOf(ends[other].a, ends[via].a)
      const held = revisionOf.get(p) ?? 0
      const kind = forced ? forced[2] : op === 3 ? 'mac1' : op === 4 ? 'mac2' : op === 5 ? 'body' : op === 6 && held > 1 ? 'lower' : op === 7 && held > 0 ? 'higher' : 'plain'
      const revision = String(kind === 'lower' ? held - 1 : kind === 'higher' ? held + 1 : Math.max(held, 1))
      const names = !forced && rnd(3) === 0 ? 'entry' : 'prior'
      const before = await A.read()
      const m = await mappingFrom(B, ends, other, via, { names, revision, when: t, spoil: ['mac1', 'mac2', 'body'].includes(kind) ? kind : null, issuedAt: T0 })
      const r = await A.h.receive(m.envelope, t)
      // what A must do with it, from the state before: the pair is admitted where one tuple was a candidate of the
      // other, or A took its own mapping over the pair on before; `entry` resolves in the arrival tuple's own list only
      const ta = tuplesOfState(before), viaT = ta.find((q) => q.ownPairLabel === ends[via].a), otherT = ta.find((q) => q.ownPairLabel === ends[other].a)
      const listed = candidatesOf(before, viaT).includes(ends[other].a)
      const admitted = names === 'entry' ? listed : listed || candidatesOf(before, otherT).includes(ends[via].a) || accepted.has(p)
      // under the revision A holds, only the body A holds is taken (6280): the same pair named the other way, or
      // travelling on its other tuple, is another body
      const sameBody = !accepted.has(p) || Number(revision) !== held || bodyOf.get(p) === `${names} ${via}`
      const good = (kind === 'plain' || kind === 'higher') && sameBody
      const repeat = good && accepted.has(p) && Number(revision) === held
      if (!good || !admitted) {
        assert.deepEqual([r.disposition, r.reason, r.ref], ['failed', 'validation-failed', 'RLTP-TRU-6945'], `${ctx}: ${kind} over ${other}/${via} ${names} admitted ${admitted}`)
        assert.equal((await A.read()).commitSeq, before.commitSeq, `${ctx}: a refusal commits nothing`)
        reached[kind === 'mac1' ? 'badMac1' : kind === 'mac2' ? 'badMac2' : kind === 'body' ? 'badBody' : kind === 'lower' ? 'lowerRevision' : !sameBody ? 'otherBody' : 'notAdmitted']++
        assert.equal(r.outbound, undefined, `${ctx}: a refusal is not acknowledged`)
        sent.push({ envelope: m.envelope, taken: false })
      } else {
        // a repeat of the held revision in a new document carries another issuedAt only if the body differs: the body
        // here is the same (issuedAt of the body is fixed), so it is a repeat, acknowledged again
        assert.equal(r.disposition, 'unique', `${ctx}: ${kind} over ${other}/${via} ${names}: ${JSON.stringify(r)}`)
        assert.deepEqual(r.outbound.map((o) => o.type), [ACK], `${ctx}: acknowledged, and nothing of its own sent yet`)
        if (repeat) reached.repeatNewDoc++
        if (kind === 'higher') reached.higherRevision++
        if (names === 'entry') reached.entry++
        if (!accepted.has(p)) {
          reached.accepted++
          if (before.relationships[Object.keys(before.relationships).find((id) => before.relationships[id].tuples.some((q) => q.ownPairLabel === ends[via].a))].activeHead !== ends[via].a) reached.onNonHead++
          const sizes = [ends[via].a, ends[other].a].map((l) => Object.values(before.relationships).find((rr) => rr.tuples.some((q) => q.ownPairLabel === l)).tuples.length)
          if (sizes[0] > 1 && sizes[1] > 1 && !Object.values(before.relationships).some((rr) => rr.tuples.some((q) => q.ownPairLabel === ends[via].a) && rr.tuples.some((q) => q.ownPairLabel === ends[other].a))) reached.grown++
        }
        accepted.add(p); revisionOf.set(p, Number(revision)); bodyOf.set(p, `${names} ${via}`)
        sent.push({ envelope: m.envelope, taken: true, digest: r.digest, pair: p, revision: Number(revision), body: `${names} ${via}` })
        const after = await A.read()
        assert.deepEqual(transitionViolations(before, after, { kind: 'receive' }).filter((v) => v.invariant === 'recognition'), [], ctx)
        for (const c of Object.values(before.contacts)) assert.ok(findContact(after, c.id), `${ctx}: the contact ${c.id} still resolves`)
        // a union in which the relationship that stays is led by another tuple than before
        if (Object.values(before.relationships).some((rr) => rr.tuples.length > 0 && after.relationships[rr.id].tuples.length > rr.tuples.length && after.relationships[rr.id].activeHead !== rr.activeHead)) reached.headMovedInUnion++
      }
      const s = await read(`${ctx} after ${kind} ${names} over ${other}/${via}`, A, accepted)
      // every answer A holds is a mapping B verifies: over the same two encounters, travelling on the arrival tuple
      for (const [pair, rec] of Object.entries(s.recognition.register.pairs)) {
        const [l1, l2] = tuplesOf(pair), viaA = s.recognition.register.facts.owed[pair][0], otherA = viaA === l1 ? l2 : l1
        const iv = ends.findIndex((e) => e.a === viaA), io = ends.findIndex((e) => e.a === otherA)
        const bv = await sharedOf(B, ends[iv].b), bo = await sharedOf(B, ends[io].b)
        const res = await checkMapping({
          artifact: JSON.parse(rec.out.artifact), arrival: ends[iv].b,
          tuples: { [ends[iv].b]: { own: bv.anchor, counterpart: bv.tuple.counterpartAnchor, shared: bv.shared }, [ends[io].b]: { own: bo.anchor, counterpart: bo.tuple.counterpartAnchor, shared: bo.shared } },
          list: [ends[io].b], mutual: [], takenOver: [], held: [],
        })
        assert.equal(res.ok, true, `${ctx}: A's answer over ${pair} verifies at B`)
        assert.deepEqual([rec.out.docs, rec.out.flight, rec.closed], [[], null, null], `${ctx}: the answer is kept, not sent`)
        reached.answers++
      }
    }
  }
  // (a head that moves without a union needs a start carried over or a key gone, which no event of this step
  // brings: a direct test of the projection below)
  for (const [k, v] of Object.entries(reached)) assert.ok(v > 0, `the runs reached "${k}": ${JSON.stringify(reached)}`)
})

test('recognition-wire: the same mappings in every order of arrival end with the same relationships, the same head and the same relationship id; a holder without the register fails the mapping 0.2 as an unknown type', { timeout: 120_000 }, async () => {
  const perms = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((v, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [v, ...p])))
  const pairs = [[0, 1], [1, 2], [0, 2]]
  for (const order of perms(pairs)) {
    // the same seeds: the same keys, labels and anchors in every run
    const { A, B, ends, t } = await pairOfHolders(0x71, 0x72, 3)
    let when = t
    for (const [other, via] of order) {
      const r = await A.h.receive((await mappingFrom(B, ends, other, via, { when: when += 60_000 })).envelope, when)
      assert.equal(r.disposition, 'unique', JSON.stringify(r))
    }
    const s = await read(`order ${JSON.stringify(order)}`, A, new Set(pairs.map(([o, v]) => pairOf(ends[o].a, ends[v].a))))
    const rels = Object.values(s.relationships).filter((r) => r.tuples.length > 0)
    assert.equal(rels.length, 1)
    // labels and anchors are drawn anew in every run, so the runs are compared by what they must share: the head is
    // the one the second reader computed from this run's anchors (above), and the relationship that stays is the
    // one opened first, whatever the order
    assert.equal(rels[0].id, 'r-' + ends[0].a.slice('pair/'.length), `order ${JSON.stringify(order)}: the relationship of the first encounter stays`)
  }
  const O = await person(0x73), P = await holder(0x74)
  await meet(O, P, T0 + 1000); await meet(P, O, T0 + DAY)
  await carry([O, P], [], T0 + DAY + 60_000)
  const lo = tuplesOfState(await O.read()).map((q) => q.ownPairLabel), lp = tuplesOfState(await P.read())
  const pe = []
  for (const a of lo) { const anchor = (await O.keys.anchorOf(a)).anchor; pe.push({ a, b: lp.find((q) => q.counterpartAnchor === anchor).ownPairLabel }) }
  const r = await O.h.receive((await mappingFrom(P, pe, 0, 1, { when: T0 + 2 * DAY })).envelope, T0 + 2 * DAY)
  assert.deepEqual([r.disposition, r.reason, r.stage], ['failed', 'unknown-type', 6])
})

test('recognition-wire: after a union the key of the tuple that no longer leads stays through a restart and a tick far past the retention, and a mapping that arrives on it is still verified', { timeout: 60_000 }, async () => {
  let { A, B, ends, t } = await pairOfHolders(0x75, 0x76, 3)
  assert.equal((await A.h.receive((await mappingFrom(B, ends, 0, 1, { when: t += 1000 })).envelope, t)).disposition, 'unique')
  let s = await A.read()
  const rel = Object.values(s.relationships).find((r) => r.tuples.length === 2)
  const nonHead = rel.tuples.find((q) => q.deactivated)
  A = await holder(A.fill, A.store)
  await A.h.tick(t += 400 * DAY)
  s = await A.read()
  assert.ok(Object.hasOwn(s.addresses.keys, nonHead.rkid) && !s.addresses.tombstones.includes(nonHead.rkid), 'the key of the tuple that does not lead is held')
  // a mapping over the third encounter and the one that does not lead, arriving on the one that does not lead
  const i = ends.findIndex((e) => e.a === nonHead.ownPairLabel)
  const r = await A.h.receive((await mappingFrom(B, ends, 2, i, { when: t += 1000 })).envelope, t)
  assert.equal(r.disposition, 'unique', JSON.stringify(r))
  await read('all three', A, new Set([pairOf(ends[0].a, ends[1].a), pairOf(ends[2].a, ends[i].a)]))
})

test('recognition-wire: projected, directly — three relationships whose tuples the register groups as one become one in one step, under the relationship opened first and led by the rule\'s head; a register that names another head of a grown relationship moves it back to a tuple that led before, and that tuple owes its probe again where it never completed one; the invariants take each result', { timeout: 60_000 }, async () => {
  const { A, ends } = await pairOfHolders(0x77, 0x78, 3)
  const s0 = await A.read()
  const anchors = {}
  for (const e of ends) anchors[e.a] = (await A.keys.anchorOf(e.a)).anchor
  const f = s0.recognition.register.facts
  const p01 = pairOf(ends[0].a, ends[1].a), p12 = pairOf(ends[1].a, ends[2].a)
  const rec = (pairs, extra = {}) => ({ phase: 'active', anchors, register: { ...s0.recognition.register, facts: { ...f, united: pairs.slice().sort(cmp), ...extra } } })
  // three as one: the pairs united with nothing owed is no state a commit writes (the codec asks for owed), but
  // the projection reads groups and heads alone
  const all = projected({ ...s0, recognition: rec([p01, p12]) }, BOUND)
  const live = Object.values(all.state.relationships).filter((r) => r.tuples.length > 0)
  assert.equal(live.length, 1)
  const first = Object.values(s0.relationships).sort((x, y) => x.provenance.at - y.provenance.at || cmp(x.id, y.id))[0]
  assert.equal(live[0].id, first.id, 'the relationship opened first stays')
  const ranked = []
  for (const e of ends) ranked.push([await recordAnchor(A, s0, e.a), e.a])
  const top = ranked.sort((x, y) => cmp(y[0], x[0]))[0][1]
  assert.equal(live[0].activeHead, top)
  assert.deepEqual(live[0].tuples.filter((q) => !q.deactivated).map((q) => q.ownPairLabel), [top])
  assert.equal(all.events.filter((e) => e.type === 'contact.chained').length, 2)
  // a head move without a union: two tuples one relationship, then the register counts the leading tuple's key as
  // gone, and the rule names the other end
  const two = projected({ ...s0, recognition: rec([p01]) }, BOUND).state
  const r2 = Object.values(two.relationships).find((r) => r.tuples.length === 2)
  const led = r2.activeHead, other = r2.tuples.find((q) => q.ownPairLabel !== led).ownPairLabel
  const unprobed = { ...two, relationships: { ...two.relationships, [r2.id]: { ...r2, tuples: r2.tuples.map((q) => (q.ownPairLabel === other ? { ...q, probeOut: { ...q.probeOut, done: false } } : q)) } }, duties: {} }
  const back = projected({ ...unprobed, recognition: rec([p01], { gone: [led] }) }, BOUND)
  const rb = back.state.relationships[r2.id]
  assert.equal(rb.activeHead, other, 'the other end leads')
  assert.deepEqual(rb.tuples.filter((q) => !q.deactivated).map((q) => q.ownPairLabel), [other])
  assert.deepEqual(back.opened.filter((d) => d.kind === 'continuity' && d.step === 'probe').map((d) => d.tuple), [other], 'the tuple that leads again owes its probe')
  assert.ok(Object.hasOwn(back.state.duties, back.opened.find((d) => d.step === 'probe').id), 'and the duty is in the state')
  // projected again changes nothing
  const again = projected(back.state, BOUND)
  assert.equal(again.state, back.state); assert.deepEqual([again.events, again.opened], [[], []])
  void lead; void digestBytes; void opts; void ev; void scanned
})

test('recognition-wire: the one request of a relationship — A displayed twice and confirmed neither; once the two tuples are one relationship only the request of the newer encounter can be confirmed, whichever tuple leads: the older prompt goes at the next resume even where its tuple leads again, and the newer one is confirmed on its own tuple, leading or not, and taken by the counterpart', { timeout: 120_000 }, async () => {
  const seen = { newerLeads: 0, olderLeads: 0 }
  // two runs with fixed entropy: with these labels the newer tuple outranks the older in the first and the older
  // the newer in the second, so each head is reached, every time
  for (let k = 0; k < 2; k++) {
    const A = await holder(0x80 + 2 * k, new InMemoryStore(), fixedEntropy(`one-request/${k}/A`)), B = await holder(0x81 + 2 * k, new InMemoryStore(), fixedEntropy(`one-request/${k}/B`))
    let t = T0 + 1000
    const ends = []
    for (let i = 0; i < 2; i++) {
      const before = { a: new Set(tuplesOfState(await A.read()).map((q) => q.ownPairLabel)), b: new Set(tuplesOfState(await B.read()).map((q) => q.ownPairLabel)) }
      const { bundle } = await scanned(B, A, t)                       // A shows, B scans
      const got = await A.h.receive(bundle.envelope, t + 2000)
      assert.equal(got.disposition, 'unique', JSON.stringify(got))
      await carry([A, B], got.outbound, t + 4000)
      ends.push({ a: tuplesOfState(await A.read()).find((q) => !before.a.has(q.ownPairLabel)).ownPairLabel, b: tuplesOfState(await B.read()).find((q) => !before.b.has(q.ownPairLabel)).ownPairLabel })
      t += DAY
    }
    const confirms = async () => (await A.h.prompts()).filter((p) => p.kind === 'encounter-confirm')
    assert.equal((await confirms()).length, 2, 'two requests, two relationships')
    assert.equal((await A.h.receive((await mappingFrom(B, ends, 0, 1, { when: t })).envelope, t)).disposition, 'unique')
    await carry([A, B], [], t += 60_000)
    const s = await A.read()
    const rel = Object.values(s.relationships).find((r) => r.tuples.length === 2)
    const newer = Object.values(s.encounter.records).find((r) => r.label === ends[1].a), older = Object.values(s.encounter.records).find((r) => r.label === ends[0].a)
    seen[rel.activeHead === ends[1].a ? 'newerLeads' : 'olderLeads']++
    const open = await confirms()
    assert.deepEqual(open.map((p) => p.id), ['encounter:' + newer.own], `the newer request alone stands (head ${rel.activeHead === ends[1].a ? 'newer' : 'older'})`)
    // the older one cannot be confirmed any more, by its prompt or by the contact
    const gone = await A.h.decide('encounter:' + older.own, 'accept', opts(t += 1000))
    assert.equal(gone.ok, false, JSON.stringify(gone))
    const d = await A.h.decide(open[0].id, 'accept', opts(t += 1000))
    assert.equal(d.ok, true, JSON.stringify(d))
    const res = await carry([A, B], d.outbound, t += 1000)
    const delivery = res.find((x) => x.o.type.endsWith('encounter-credential-delivery/0.1'))
    assert.ok(delivery, 'the credential went out')
    assert.equal(delivery.o.recipient.rkid, tuplesOfState(s).find((q) => q.ownPairLabel === ends[1].a).rkid, 'on the tuple of its record')
    assert.equal(delivery.got.disposition, 'unique', `the counterpart takes it: ${JSON.stringify(delivery.got)}`)
    const after = await A.read()
    assert.ok(Object.values(after.encounter.records).find((r) => r.own === newer.own).out !== null)
    assert.equal(Object.values(after.encounter.records).find((r) => r.own === older.own).out, null, 'the older request stays unconfirmed')
    assert.equal((await confirms()).length, 0)
    assert.deepEqual(stateViolations(after), [])
  }
  assert.deepEqual(seen, { newerLeads: 1, olderLeads: 1 }, 'both heads were reached')
})

test('recognition-wire: the rules refuse what the register and the relationships must not show — a head other than the rule\'s, two tuples not deactivated, a missing anchor of a united tuple, an open record of a pair nothing owes, and from one commit to the next a group that split, a union no verified pair explains, an anchor that changed, an end rewritten', { timeout: 60_000 }, async () => {
  const { A, B, ends, t } = await pairOfHolders(0x90, 0x91, 3)
  const s0 = await A.read()
  assert.equal((await A.h.receive((await mappingFrom(B, ends, 0, 1, { when: t + 1000 })).envelope, t + 1000)).disposition, 'unique')
  const s = await A.read()
  assert.deepEqual(stateViolations(s), [])
  const of = (x) => stateViolations(x).filter((v) => v.invariant === 'recognition').map((v) => v.detail)
  const rel = Object.values(s.relationships).find((r) => r.tuples.length === 2)
  const other = rel.tuples.find((q) => q.ownPairLabel !== rel.activeHead).ownPairLabel
  const withRel = (r) => ({ ...s, relationships: { ...s.relationships, [rel.id]: r } })
  const rec = s.recognition, p = pairOf(ends[0].a, ends[1].a)
  const withRec = (r) => ({ ...s, recognition: { ...rec, ...r } })
  assert.ok(of(withRel(lead(s, rel.id, other).state.relationships[rel.id])).some((d) => d.includes('the register names')), 'led by the other tuple')
  assert.ok(of(withRel({ ...rel, tuples: rel.tuples.map((q) => ({ ...q, deactivated: false })) })).some((d) => d.includes('not deactivated')), 'two tuples active')
  const { [other]: _, ...fewer } = rec.anchors
  assert.ok(of(withRec({ anchors: fewer })).some((d) => d.includes('no own anchor is held')))
  const closed = { ...rec.register, pairs: { ...rec.register.pairs, [p]: { ...rec.register.pairs[p], closed: { at: t, why: 'key' } } } }
  assert.ok(of(withRec({ register: closed })).some((d) => d.includes('its record is closed')))
  // the task's commit decides once more against what the register holds (6280), whatever the preparation found: a
  // mapping below the held revision, handed to it as if it had verified, comes back as the refusal (the engine
  // commits nothing for one)
  const task = mapping2Task(BOUND)
  const heldRev = rec.register.pairs[p].held
  const up = commit(rec.register, { kind: 'mapping', other: ends[0].a, arrival: ends[1].a, revision: '5', body: heldRev.body + ' ' }, t + 2000, termsFor(s, rec.anchors), [])
  assert.equal(up.ok && up.ack, true)
  const higher = withRec({ register: up.register })
  const stale = task.apply(higher, { value: { anchors: {}, event: { kind: 'mapping', other: ends[0].a, arrival: ends[1].a, revision: '2', body: 'x' }, issued: [] } }, {}, { when: t + 3000 })
  assert.deepEqual([stale.ok, stale.reason, stale.ref], [false, 'validation-failed', 'RLTP-TRU-6945'])
  // one commit to the next
  const next = (x, from) => transitionViolations(from, { ...x, commitSeq: String(BigInt(from.commitSeq) + 1n) }, { kind: 'receive' }).filter((v) => v.invariant === 'recognition').map((v) => v.detail)
  assert.deepEqual(next(s, s0), [], 'the union a verified pair explains')
  assert.ok(next(s0, s).some((d) => d.includes('split')), 'back to two groups')
  const unexplained = { ...s, recognition: { ...rec, register: { ...rec.register, facts: { ...rec.register.facts, united: [], chained: { [p]: ends[1].a } } } } }
  assert.ok(next(unexplained, s0).some((d) => d.includes('no pair over them was verified')), 'one group, and no pair united')
  const moved = withRec({ anchors: { ...rec.anchors, [other]: 'did:key:z6Mkother' } })
  assert.ok(next(moved, s).some((d) => d.includes('own anchor') && d.includes('changed')))
  assert.ok(next(s, withRec({ register: closed })).some((d) => d.includes('says otherwise now')), 'a record that ended is open again')
  // one mapping unites one pair, and a pair united stays united
  const p12 = pairOf(ends[1].a, ends[2].a), p02 = pairOf(ends[0].a, ends[2].a)
  const three = (pairs) => withRec({ register: { ...rec.register, facts: { ...rec.register.facts, united: pairs.slice().sort(cmp) } } })
  assert.ok(next(three([p, p12, p02]), s).some((d) => d.includes('one mapping unites one pair')), 'two pairs united in one commit')
  assert.ok(next(three([p12]), three([p, p12])).some((d) => d.includes('is not any more')), 'a pair that was united is not any more')
})

test('recognition-wire: a union from the register carries what the relationships held — a block on one of them stands on the one that stays, the completion record of a message taken before stays with its tuple, the assemblies open on the tuple that no longer leads are closed with their lower bound, and every contact id still resolves', { timeout: 60_000 }, async () => {
  const { A, B, ends, t } = await pairOfHolders(0xa0, 0xa1, 2)
  let when = t
  // a message B → A on the second encounter, taken by A; then A blocks the contact of the first
  const cB = (await B.h.contacts()).find((c) => true)
  const sB = await B.read()
  const contactOf = async (P, label) => { const s = await P.read(); const r = Object.values(s.relationships).find((x) => x.tuples.some((q) => q.ownPairLabel === label)); return (await P.h.contacts()).find((c) => findContact(s, c.id).relIds.includes(r.id)) }
  const sent = await B.h.sendMessage((await contactOf(B, ends[1].b)).id, 'before the union', opts(when += 1000))
  assert.equal(sent.ok, true, JSON.stringify(sent))
  await carry([A, B], sent.outbound, when += 1000)
  assert.equal(Object.keys((await A.read()).messages.records[ends[1].a] ?? {}).length, 1, 'A holds the completion record')
  const blocked = await A.h.block((await contactOf(A, ends[0].a)).id, opts(when += 1000))
  assert.equal(blocked.ok, true, JSON.stringify(blocked))
  // an assembly open on each tuple, as a chunked delivery would leave it
  const before0 = await A.read()
  const asm = { salt: '9', chunks: {} }
  const marked = { ...before0, relationships: Object.fromEntries(Object.entries(before0.relationships).map(([id, r]) => [id, { ...r, tuples: r.tuples.map((q) => ({ ...q, starIn: { ...q.starIn, assembly: asm } })) }])) }
  const v = await A.store.read()
  assert.equal((await A.store.commit(v.version, marked)).ok, true)
  const A2 = await holder(A.fill, A.store)
  const before = await A2.read()
  assert.equal((await A2.h.receive((await mappingFrom(B, ends, 0, 1, { when: when += 1000 })).envelope, when)).disposition, 'unique')
  const s = await read('united', A2, new Set([pairOf(ends[0].a, ends[1].a)]))
  const rel = Object.values(s.relationships).find((r) => r.tuples.length === 2)
  assert.ok(s.messages.blocked.includes(rel.id), 'the relationship that stays is blocked')
  assert.equal(Object.keys(s.messages.records[ends[1].a] ?? {}).length, 1, 'the completion record stays with its tuple')
  const off = rel.tuples.find((q) => q.deactivated), on = rel.tuples.find((q) => !q.deactivated)
  assert.deepEqual([off.starIn.assembly, off.starIn.lowerBound], [null, '9'], 'the assembly of the tuple that no longer leads is closed, its salt the lower bound')
  assert.deepEqual(on.starIn.assembly, asm, 'the leading tuple keeps its own')
  for (const c of Object.values(before.contacts)) assert.ok(findContact(s, c.id), c.id)
  void cB; void sB
})

test('recognition-wire: a newer encounter in the other role displaces a request — A displayed and did not confirm, then A scanned; once the two tuples are one relationship no request stands: the prompt goes and the older request cannot be confirmed', { timeout: 60_000 }, async () => {
  const A = await holder(0xa2), B = await holder(0xa3)
  let t = T0 + 1000
  const labels = async (P) => new Set(tuplesOfState(await P.read()).map((q) => q.ownPairLabel))
  const fresh = async (P, was) => tuplesOfState(await P.read()).find((q) => !was.has(q.ownPairLabel)).ownPairLabel
  let wa = await labels(A), wb = await labels(B)
  const { bundle } = await scanned(B, A, t)                           // A shows, B scans; A does not confirm
  const got = await A.h.receive(bundle.envelope, t + 2000)
  await carry([A, B], got.outbound, t + 4000)
  const ends = [{ a: await fresh(A, wa), b: await fresh(B, wb) }]
  wa = await labels(A); wb = await labels(B)
  await meet(A, B, t += DAY)                                           // A scans, B confirms
  await carry([A, B], [], t += 60_000)
  ends.push({ a: await fresh(A, wa), b: await fresh(B, wb) })
  const confirms = async () => (await A.h.prompts()).filter((p) => p.kind === 'encounter-confirm')
  assert.equal((await confirms()).length, 1, 'the request of the first encounter is open')
  const older = Object.values((await A.read()).encounter.records).find((r) => r.label === ends[0].a)
  assert.equal((await A.h.receive((await mappingFrom(B, ends, 0, 1, { when: t += 1000 })).envelope, t)).disposition, 'unique')
  await carry([A, B], [], t += 60_000)
  assert.deepEqual(await confirms(), [], 'no request stands: the newest encounter of the relationship is one A scanned')
  const d = await A.h.decide('encounter:' + older.own, 'accept', opts(t += 1000))
  assert.equal(d.ok, false, JSON.stringify(d))
  assert.equal(Object.values((await A.read()).encounter.records).find((r) => r.own === older.own).out, null)
})
