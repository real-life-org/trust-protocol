#!/usr/bin/env node
// trust-continuity (lib Stage 2, PR 4c; Trust §6a, 6.4): continuity on the
// holder — the root builders of the probe and the continuity mapping 0.1
// against the vectors, the probe (sequenced, chunked, padded, blinded; one
// assembly per tuple; its duty and backoff), and what a re-encounter whose
// pair the recognition register unites does to the relationship, the
// entries and the contact memory (the fresh tuple ranks above and leads).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as C from '../dist/index.js'
import { probeKeyOf, buildProbeChunks, assembleContinuityMapping, continuityMacsOk, probeChunkOk, probeChunkMacOk, isRecordSide } from '../dist/continuity.js'
import { visibility } from '../dist/index.js'

const vec = (f) => JSON.parse(readFileSync(new URL('../../vectors/' + f, import.meta.url), 'utf8'))
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))

test('continuity: the root builders reproduce the probe and both continuity mappings of vectors/visibility.json byte for byte', async () => {
  const V = vec('visibility.json')
  const IKM = hex(vec('identity-derivation.json').rootIkm)
  const P = {}
  for (const k of ['A', 'B', 'A2', 'B2']) P[k] = await C.pairContext(IKM, hex(V.parties[k].relationshipNonce))
  const shared = async (from, to) => C.ecdh(P[from].x.priv, C.xRawOfMk(P[to].keyAgreement))
  // the probe A2 → B2 blinding A's prior pair anchor; the padding replayed from the vector
  const kp = await probeKeyOf(await shared('A2', 'B2'), P.A2.anchor, P.B2.anchor)
  const real = await visibility.blindPrior(kp, P.A.anchor)
  const pads = V.artifacts.continuityProbe.body.blinded.filter((x) => x !== real).map((x) => C.fromB64u(x.slice(1)))
  const chunks = await buildProbeChunks(kp, '1', [P.A.anchor], () => pads.shift())
  assert.equal(chunks.length, 1)
  assert.equal(C.jcs(chunks[0]), C.jcs(V.artifacts.continuityProbe))
  assert.ok(probeChunkOk(chunks[0]))
  assert.ok(await probeChunkMacOk(await probeKeyOf(await shared('B2', 'A2'), P.A2.anchor, P.B2.anchor), chunks[0]), 'the recipient recomputes k_p from its side')
  // the mapping A → B (prior A, next A2, to B2) and its reverse
  const m = await assembleContinuityMapping(V.artifacts.continuityMapping.body, await shared('A', 'B'), await shared('A2', 'B2'))
  assert.equal(C.jcs(m), C.jcs(V.artifacts.continuityMapping))
  const r = await assembleContinuityMapping(V.artifacts.continuityMappingReverse.body, await shared('B', 'A'), await shared('B2', 'A2'))
  assert.equal(C.jcs(r), C.jcs(V.artifacts.continuityMappingReverse))
  assert.ok(await continuityMacsOk(m, await shared('B', 'A'), await shared('B2', 'A2')), 'the addressee verifies under its own secrets')
  assert.equal(await continuityMacsOk(m, await shared('B2', 'A2'), await shared('B', 'A')), false, 'mac1 and mac2 are not interchangeable')
  assert.equal(isRecordSide(P.A2.anchor, P.B2.anchor), P.A2.anchor < P.B2.anchor)
})

test('continuity: an empty prior set still sends one all-padding chunk; more than 256 entries are padded to the next multiple and every padding collision resampled (6760–6780)', async () => {
  const k = new Uint8Array(32).fill(7)
  let n = 0
  const pad = () => { const b = new Uint8Array(32); b[0] = n++ % 3; return b }   // collides on purpose
  let fresh = 0
  const uniq = () => { const b = new Uint8Array(32); new DataView(b.buffer).setUint32(0, ++fresh); return b }
  const empty = await buildProbeChunks(k, '1', [], uniq)
  assert.deepEqual([empty.length, empty[0].body.blinded.length, empty[0].body.last], [1, 256, true])
  const priors = Array.from({ length: 300 }, (_, i) => `did:key:z${i}`)
  const big = await buildProbeChunks(k, '2', priors, (() => { let first = true; return () => (first ? (first = false, pad()) : uniq()) })())
  assert.deepEqual(big.map((c) => [c.body.seq, c.body.last, c.body.blinded.length]), [['1', false, 256], ['2', true, 256]])
  const all = big.flatMap((c) => c.body.blinded)
  assert.equal(new Set(all).size, 512, 'no duplicate')
  assert.deepEqual(all, [...all].sort(), 'sorted once across the chunks')
  // a pad source that keeps colliding is called again until it does not
  let calls = 0
  const sticky = () => { calls++; const b = new Uint8Array(32); if (calls > 3) new DataView(b.buffer).setUint32(0, calls); return b }
  const c = await buildProbeChunks(k, '1', [], sticky)
  assert.equal(new Set(c[0].body.blinded).size, 256)
  assert.ok(calls > 256, 'colliding values were resampled')
})

// ── the holder (PR 4c) ─────────────────────────────────────────────────

import { createHolder, communityContext, ecdh, xRawOfMk, labeledContext, iso, seal, unseal, digestDoc, jcs as J } from '../dist/index.js'
import { InMemoryStore, stateBuilder, continuityTestModule } from '../dist/testing.js'
import { decodeState, encodeState, contactView, groupsView } from '../dist/internal.js'
import { makeAnchorRotation, macU } from '../dist/anchor.js'
import { T0 } from './pair-fixture.mjs'
import { person, pairSide, tupleSpec, state, edit, tid } from './star-fixture.mjs'

/** nextDueAt names no delivery or duty work: none, or only the expiry work
 *  tick does, which lies at least a day out here (the timer contract) */
const noDutyWake = (t, when) => t === undefined || t - when >= 86_400_000


const PROBE = 'https://real-life.org/trust-tasks/spec/continuity-probe/0.1'
const MAPPING = 'https://real-life.org/trust-tasks/spec/anchor-mapping/0.3'
const STAR = 'https://real-life.org/trust-tasks/spec/star/0.2'
const T1 = T0 + 3_600_000

/**
 * Persons with one relationship per edge ('r-<other>', contact '<other>'),
 * holders with the continuity test module, a router that delivers to the
 * owner of an envelope's key (`drop` filters what it delivers), and a
 * pump that resumes everyone until nothing goes out.
 */
async function net (persons, edges, { build = {} } = {}) {
  for (const [a, b] of edges) { a.pairs[b.name] = await pairSide(a); b.pairs[a.name] = await pairSide(b) }
  for (const p of persons) {
    const bld = stateBuilder({ at: T0 }).community(p.genesis, '1')
    for (const [other, mine] of Object.entries(p.pairs)) {
      const q = persons.find((x) => x.name === other)
      bld.relationship('r-' + other, { contactId: other, tuples: [tupleSpec(mine, q.pairs[p.name])] })
    }
    if (build[p.name]) build[p.name](bld)
    p.store = new InMemoryStore()
    await p.store.commit(null, bld.build())
    p.holder = await createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule] })
  }
  const owner = (ka) => persons.find((p) => Object.values(p.pairs).some((s) => s.keyAgreement === ka))
  const route = async (outbound, when, { log = [], drop = () => false } = {}) => {
    for (const o of outbound) {
      if (drop(o)) { log.push({ dropped: o.type, digest: o.digest }); continue }
      const to = owner(o.envelope.rkid)
      const r = await to.holder.receive(o.envelope, when)
      log.push({ to: to.name, type: o.type, digest: o.digest, r })
      if (r.disposition !== 'failed' && r.disposition !== 'discarded') await route(r.outbound, when, { log, drop })
    }
    return log
  }
  const pump = async (when, opts = {}) => {
    const log = opts.log ?? []
    for (let i = 0; i < 12; i++) {
      const out = []
      for (const p of persons) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return log
      await route(out, when, { ...opts, log })
    }
    throw new Error('pump: no quiescence')
  }
  return { route, pump, owner }
}

const trust = (p, contactId, when = T0) => p.holder.act('trust.set', { contactId, on: true }, when, { actId: `${p.name}-trusts-${contactId}-${when}` })

/** The record anchor of a tuple: the smaller of its two pair anchors; the
 *  tuple of the greater one ranks above (R9). */
const recordOf = (x, y) => (x.anchor < y.anchor ? x.anchor : y.anchor)

/** A fresh tuple of p toward q (one each side), as the encounter will make
 *  it. Its record anchor ranks above that of every tuple p and q hold
 *  together, so the fresh tuple leads once its pair is united (R13). */
async function meet (p, q, name, when = T1) {
  const held = Object.keys(p.pairs).filter((k) => k === q.name || k.startsWith(`${q.name}#`))
    .map((k) => recordOf(p.pairs[k], q.pairs[k === q.name ? p.name : `${p.name}${k.slice(q.name.length)}`]))
  let mine, theirs
  do { mine = await pairSide(p); theirs = await pairSide(q) } while (held.some((h) => recordOf(mine, theirs) <= h))
  p.pairs[`${q.name}#${name}`] = mine; q.pairs[`${p.name}#${name}`] = theirs
  const open = (x, own, other, otherSide) => x.holder.act('continuity.newTuple', {
    relId: `r-${other.name}-${name}`, contactId: `${other.name}-${name}`, ownPairLabel: own.label, counterpartAnchor: otherSide.anchor, counterpartKeyAgreement: otherSide.keyAgreement,
  }, when)
  assert.equal((await open(p, mine, q, theirs)).ok, true)
  assert.equal((await open(q, theirs, p, mine)).ok, true)
  return { mine, theirs }
}

/** A and B who trust each other, then meet again. */
async function reencounter (fill = 0x51, opts = {}) {
  const A = await person('A', fill), B = await person('B', fill + 1)
  const n = await net([A, B], [[A, B]], opts)
  await trust(A, 'B'); await trust(B, 'A')
  await n.pump(T0)
  return { A, B, n }
}

test('probe to a stranger: no candidate matches — the fresh relationship stays a new one (6260, 6800)', async () => {
  const A = await person('A', 0x61), B = await person('B', 0x62), C = await person('C', 0x63)
  const n = await net([A, B, C], [[A, B]])
  await trust(A, 'B')
  await n.pump(T0)
  await meet(A, C, '1')
  await n.pump(T1)
  const sA = await state(A), sC = await state(C)
  assert.equal(sA.relationships['r-C-1'].chainedInto, null)
  assert.deepEqual(sA.relationships['r-C-1'].tuples.length, 1)
  assert.equal(sA.relationships['r-C-1'].tuples[0].probeIn.hwm, '1', 'C\'s all-padding probe completed (6780)')
  assert.equal(sC.relationships['r-A-1'].tuples[0].probeIn.hwm, '1')
  assert.deepEqual([sA.relationships['r-C-1'].tuples[0].continuityOut.rev, sC.relationships['r-A-1'].tuples[0].continuityOut.rev], ['0', '0'], 'no mapping either way')
  assert.equal(Object.hasOwn(sA.contacts, 'C-1'), true)
  assert.equal(sA.relationships['r-B'].tuples.length, 1, 'the existing relationship is untouched')
})

// ── crafted documents ──────────────────────────────────────────────────

const ctxOf = (p, side) => labeledContext(p.seed, side.label)
const sharedOf = async (p, mine, theirs) => ecdh((await ctxOf(p, mine)).x.priv, xRawOfMk(theirs.keyAgreement))
let padN = 0
const pads = (n) => Array.from({ length: n }, () => { const b = new Uint8Array(32); new DataView(b.buffer).setUint32(0, ++padN); return 'u' + Buffer.from(b).toString('base64url') }).sort()

/** A continuity-probe/0.1 chunk from p's side `mine` to `theirs` (q's side). */
async function probeDoc (p, mine, theirs, { probe = '1', seq = '1', last = true, blinded, threadId = tid('p-1'), mac } = {}) {
  const k = await probeKeyOf(await sharedOf(p, mine, theirs), mine.anchor, theirs.anchor)
  const body = { type: 'continuity-probe@1', probe, seq, last, blinded: blinded ?? pads(256) }
  const doc = { id: crypto.randomUUID(), type: PROBE, issuer: mine.anchor, recipient: theirs.anchor, threadId, issuedAt: iso(T1), payload: { body, proof: { mac: mac ?? await macU(k, J(body)) } } }
  return { envelope: await seal(doc, theirs.keyAgreement), digest: await digestDoc(doc), doc }
}

const at = (r) => [r.disposition, r.stage ?? r.reason, r.ref]

test('probe reception: one assembly per tuple — repeats, conflicts, a higher probe displacing, a lower one refused, the highest completed probe, the resource limit (6690, 6700, 6790, 5340, 5365, 5366)', async () => {
  const A = await person('A', 0x71), B = await person('B', 0x72)
  await net([A, B], [[A, B]])
  const { mine: A2, theirs: B2 } = await meet(A, B, '2')
  const send = async (o) => A.holder.receive((await probeDoc(B, B2, A2, o)).envelope, T1)
  const tupleA = async () => (await state(A)).relationships['r-B-2'].tuples[0].probeIn
  const c1 = await probeDoc(B, B2, A2, { probe: '2', last: false })
  assert.equal((await A.holder.receive(c1.envelope, T1)).disposition, 'unique')
  assert.equal((await A.holder.receive(c1.envelope, T1)).disposition, 'duplicate-known')
  assert.deepEqual(at(await send({ probe: '2', last: false })), ['discarded', 'rejected', 'RLTP-TRU-5260'])
  assert.deepEqual([(await tupleA()).assembly, (await tupleA()).lowerBound], [null, '2'])
  assert.deepEqual(at(await send({ probe: '2', seq: '2' })), ['failed', 8, 'RLTP-TRU-5366'])
  assert.equal((await send({ probe: '3', last: false, threadId: tid('p-3') })).disposition, 'unique')
  const all = pads(512)
  assert.equal((await send({ probe: '4', last: false, threadId: tid('p-4'), blinded: all.slice(0, 256) })).disposition, 'unique', 'a higher probe displaces')
  assert.equal((await tupleA()).assembly.salt, '4')
  assert.deepEqual(at(await send({ probe: '3', seq: '2', threadId: tid('p-3') })), ['failed', 8, 'RLTP-TRU-5340'])
  const bad = await probeDoc(B, B2, A2, { probe: '4', seq: '2', threadId: tid('p-4'), blinded: all.slice(256), mac: 'u' + 'A'.repeat(43) })
  const before = (await state(A)).commitSeq
  assert.deepEqual(at(await A.holder.receive(bad.envelope, T1)), ['failed', 8, 'RLTP-TRU-6670'])
  assert.equal((await state(A)).commitSeq, before, 'an unauthenticated chunk touches nothing')
  const done = await send({ probe: '4', seq: '2', threadId: tid('p-4'), blinded: all.slice(256) })
  assert.equal(done.disposition, 'unique')
  assert.deepEqual([(await tupleA()).hwm, (await tupleA()).assembly], ['4', null], 'the highest completed probe (6690)')
  // kept as it arrived: the values of both chunks, in their order, and so after the state was written and read
  const kept4 = (await tupleA()).kept
  assert.deepEqual([kept4.probe, kept4.blinded.length, kept4.at], ['4', 512, T1])
  assert.equal(kept4.blinded.every((b, i) => b === all[i]), true, 'every value of both chunks')
  const reread = decodeState(encodeState(await state(A))).relationships['r-B-2'].tuples[0].probeIn.kept
  assert.equal(reread.blinded.length === 512 && reread.blinded.every((b, i) => b === all[i]), true, 'and read back from the stored state')
  assert.deepEqual(at(await send({ probe: '4', threadId: tid('p-4b') })), ['failed', 8, 'RLTP-TRU-6700'])
  assert.deepEqual(at(await send({ probe: '3', threadId: tid('p-3b') })), ['failed', 8, 'RLTP-TRU-6700'])
  // a union out of order rejects the delivery; a seq beyond the limit discards it
  const x = pads(512)
  await send({ probe: '5', last: false, threadId: tid('p-5'), blinded: x.slice(256) })
  assert.deepEqual(at(await send({ probe: '5', seq: '2', threadId: tid('p-5'), blinded: x.slice(0, 256) })), ['discarded', 'rejected', 'RLTP-TRU-6760'])
  assert.deepEqual(at(await send({ probe: '6', seq: '65', threadId: tid('p-6') })), ['discarded', 'resource-limit', 'RLTP-TRU-5365'])
  assert.deepEqual([(await tupleA()).hwm, (await tupleA()).lowerBound], ['4', '6'])
  assert.deepEqual([(await tupleA()).kept.probe, (await tupleA()).kept.blinded.length], ['4', 512], 'a probe rejected or discarded leaves the kept one')
  // a deactivated tuple takes nothing (6240)
  await edit(A, (s) => { s.relationships['r-B-2'].tuples[0].deactivated = true })
  assert.deepEqual(at(await send({ probe: '9', threadId: tid('p-9') })), ['failed', 8, 'RLTP-TRU-6240'])
})

test('2145: the appended tuple holds an entry of its own under a later generation — the chain stands behind two entries until the re-issue on the new head (6985) carries the lineage; then they merge (2230, 6560)', async () => {
  const A = await person('A', 0x75), B = await person('B', 0x76)
  const n = await net([A, B], [[A, B]])
  await trust(A, 'B'); await trust(B, 'A'); await n.pump(T0)
  // B rotates its community anchor to generation 2 (set up by hand, without the re-issue rotateAnchor would owe)
  const g = (k) => communityContext(B.seed, B.genesis, k)
  const rot = await makeAnchorRotation(await g(1), await g(2), await g(3))
  await edit(B, (s) => { s.register.community.head = '2'; s.register.lineage = [rot] })
  const markB = contactView(await state(A), 'B').joined
  const { mine: A2 } = await meet(A, B, '2')
  // before the probe runs, B trusts the fresh contact: a mapping under generation 2, with no lineage (6420)
  await trust(B, 'A-2', T1)
  const out = (await B.holder.resume(T1)).outbound
  await n.route(out.filter((o) => o.type === MAPPING), T1)
  let s = await state(A)
  const markB2 = contactView(s, 'B-2').joined
  assert.equal(contactView(s, 'B').joined, markB, 'a fresh contact beside it changes nothing of the mark')
  assert.deepEqual([s.contacts.B.anchorHead, s.contacts['B-2'].anchorHead, s.contacts['B-2'].pos], [(await g(1)).anchor, (await g(2)).anchor, '1'])
  // the probes: A chains, the chain stands behind B (its old tuple) and B-2 (the appended one)
  await n.route(out.filter((o) => o.type !== MAPPING), T1)
  const log = await n.pump(T1, { drop: (o) => o.type === MAPPING })   // hold back B's re-issue
  s = await state(A)
  const chain = s.relationships['r-B']
  assert.deepEqual(chain.tuples.map((t) => t.entryId), ['B', 'B-2'])
  assert.deepEqual([s.contacts.B.relIds, s.contacts['B-2'].relIds], [['r-B'], ['r-B']])
  // no alias on either, yet the chain carries what both relationships held (the block): both marks moved
  assert.notEqual(contactView(s, 'B').joined, markB)
  assert.notEqual(contactView(s, 'B-2').joined, markB2)
  assert.deepEqual(Object.values(s.duties).filter((d) => d.kind === 'merge'), [], 'incomparable heads: no merge yet')
  assert.equal(contactView(s, 'B').id, 'B')
  // B's re-issue on the new head carries the lineage from the chain's earliest generation (6985, 2285)
  const reissue = log.filter((l) => l.dropped === MAPPING)
  assert.ok(reissue.length >= 1)
  const sB = await state(B)
  const headB = sB.relationships['r-A'].tuples.at(-1)
  assert.equal(headB.mappingOut.rev, '2', 'a higher revision on the new head')
  assert.deepEqual(headB.mappingOut.body.lineage, [rot])
  assert.equal(sB.relationships['r-A'].earliestAnchor, (await g(1)).anchor)
  // delivered: the links connect the two heads, the merge runs after the verification
  const resent = (await B.holder.resume(T1 + 60_000)).outbound.filter((o) => o.type === MAPPING)
  assert.ok(resent.length >= 1, 'the outbox retries it')
  await n.route(resent, T1 + 60_000)
  s = await state(A)
  assert.deepEqual(Object.values(s.duties).filter((d) => d.kind === 'merge').map((d) => d.entryIds), [['B', 'B-2']])
  await n.pump(T1 + 60_001)
  s = await state(A)
  assert.deepEqual([Object.keys(s.contacts).sort(), s.contacts.B.aliases, s.contacts.B.pos, s.contacts.B.anchorHead], [['B'], ['B-2'], '0', (await g(2)).anchor])
  assert.deepEqual(s.relationships['r-B'].tuples.map((t) => t.entryId), ['B', 'B'])
  void A2
})

test('2145 and the joined mark: a block that reaches an entry through the relationship it shares with another entry, merged with a blocked third, moves its mark — an unblock taken before is refused (review of #273)', async () => {
  const A = await person('A', 0x7a), B = await person('B', 0x7b), D = await person('D', 0x7c)
  const n = await net([A, B, D], [[A, B], [A, D]])
  await trust(A, 'B'); await trust(B, 'A'); await n.pump(T0)
  const g = (k) => communityContext(B.seed, B.genesis, k)
  const rot = await makeAnchorRotation(await g(1), await g(2), await g(3))
  await edit(B, (s) => { s.register.community.head = '2'; s.register.lineage = [rot] })
  await meet(A, B, '2')
  await trust(B, 'A-2', T1)
  const out = (await B.holder.resume(T1)).outbound
  await n.route(out.filter((o) => o.type === MAPPING), T1)
  await n.route(out.filter((o) => o.type !== MAPPING), T1)
  await n.pump(T1, { drop: (o) => o.type === MAPPING })
  let s = await state(A)
  assert.deepEqual([s.contacts.B.relIds, s.contacts['B-2'].relIds], [['r-B'], ['r-B']], 'one relationship behind two entries (2145)')
  const mark = contactView(s, 'B').joined
  const o = (k, extra = {}) => ({ when: T1 + 1000 + k, actId: `joined-2145-${k}`, ...extra })
  // the third contact is blocked and merged with the other entry: the shared relationship is blocked (6030)
  assert.equal((await A.holder.block('D', o(1))).ok, true)
  assert.equal((await A.holder.merge(['B-2', 'D'], o(2))).ok, true)
  s = await state(A)
  assert.equal(contactView(s, 'B').blocked, true, 'the block reached B through the relationship')
  assert.deepEqual(s.contacts.B.aliases, [], 'nothing was joined into B itself')
  assert.notEqual(contactView(s, 'B').joined, mark)
  assert.deepEqual(await A.holder.unblock('B', o(3, { ifJoined: mark })), { ok: false, code: 'contact-joined' })
  assert.equal(contactView(await state(A), 'B').blocked, true)
})

test('2145 and the roster: while a chain stands behind two entries that are apart, a member proved on it is named as neither, whatever stars its tuples accepted; once the entries merge it is named as the one entry (review of #204)', async () => {
  const A = await person('A', 0x8b), B = await person('B', 0x8c)
  const n = await net([A, B], [[A, B]])
  await trust(A, 'B'); await trust(B, 'A'); await n.pump(T0)
  const g = (k) => communityContext(B.seed, B.genesis, k)
  const rot = await makeAnchorRotation(await g(1), await g(2), await g(3))
  await edit(B, (s) => { s.register.community.head = '2'; s.register.lineage = [rot] })
  // before the chaining: the tuple toward B accepted a group star naming G and H, and its sealed pairs are held
  await edit(A, (s) => {
    const r = s.relationships['r-B']
    r.tuples[0].groupStarIn = { ...r.tuples[0].groupStarIn, accepted: { salt: '1', entries: [], groups: ['G', 'H'] } }
    r.memory = { ...r.memory, groupMembers: { G: { member: 'did:key:zInG', memberOp: '1' }, H: { member: 'did:key:zInH', memberOp: '1' } } }
  })
  const group = (id, member) => ({ id, name: id, phase: 'member', listed: true, rules: { vouchThreshold: '1' }, memberAnchor: 'did:key:zMe', evidence: {}, roster: { [member]: { anchor: member }, 'did:key:zMe': { anchor: 'did:key:zMe' } } })
  const named = (s) => Object.fromEntries(groupsView({ ...s, groups: { G: group('G', 'did:key:zInG'), H: group('H', 'did:key:zInH') } }).map((v) => [v.id, v.members.find((m) => !m.self).contactId ?? null]))
  assert.deepEqual(named(await state(A)), { G: 'B', H: 'B' }, 'one entry behind the relationship: both are B')
  await meet(A, B, '2')
  await trust(B, 'A-2', T1)
  const out = (await B.holder.resume(T1)).outbound
  await n.route(out.filter((o) => o.type === MAPPING), T1)
  await n.route(out.filter((o) => o.type !== MAPPING), T1)
  await n.pump(T1, { drop: (o) => o.type === MAPPING })   // hold back B's re-issue: no merge yet
  let s = await state(A)
  assert.deepEqual(s.relationships['r-B'].tuples.map((t) => t.entryId), ['B', 'B-2'], 'the chain stands behind both entries')
  assert.deepEqual(Object.keys(s.contacts).sort(), ['B', 'B-2'], 'the entries are apart')
  assert.deepEqual(s.relationships['r-B'].memory.groupMembers, { G: { member: 'did:key:zInG', memberOp: '1' }, H: { member: 'did:key:zInH', memberOp: '1' } }, 'the chaining carried the pairs')
  assert.deepEqual(named(s), { G: null, H: null }, 'which entry gave the proof is open: named as neither, and never as the new head\'s')
  // whatever the tuples' star states say: a later star on the new head naming the group, the old tuple's star gone
  for (const [oldGroups, newGroups] of [[['G', 'H'], ['H']], [[], ['G', 'H']], [['G'], []], [[], []]]) {
    const v = structuredClone(s)
    const acc = (groups) => (groups.length ? { salt: '1', entries: [], groups } : null)
    v.relationships['r-B'].tuples[0].groupStarIn = { ...v.relationships['r-B'].tuples[0].groupStarIn, accepted: acc(oldGroups) }
    v.relationships['r-B'].tuples[1].groupStarIn = { ...v.relationships['r-B'].tuples[1].groupStarIn, accepted: acc(newGroups) }
    assert.deepEqual(named(v), { G: null, H: null }, `old tuple ${JSON.stringify(oldGroups)}, new head ${JSON.stringify(newGroups)}`)
  }
  // B's re-issue arrives, the entries merge: one contact, and both proofs are its
  const resent = (await B.holder.resume(T1 + 60_000)).outbound.filter((o) => o.type === MAPPING)
  await n.route(resent, T1 + 60_000)
  await n.pump(T1 + 60_001)
  s = await state(A)
  assert.deepEqual(Object.keys(s.contacts).sort(), ['B'])
  assert.deepEqual(named(s), { G: 'B', H: 'B' })
})

test('N2: failures never bypass the backoff — an immediate transport failure starts no resume→send→failure loop, the gap grows, a superseded probe\'s late failure leaves the duty as it is (6710, 6830)', async () => {
  const A = await person('A', 0x77), B = await person('B', 0x78)
  const n = await net([A, B], [[A, B]])
  await trust(A, 'B'); await trust(B, 'A'); await n.pump(T0)
  const { mine: A2, theirs: B2 } = await meet(A, B, '2')
  const probes = async (when) => (await A.holder.resume(when)).outbound.filter((o) => o.type === PROBE)
  const duty = async () => (await state(A)).duties[`continuity:probe:${A2.label}`]
  const [p1] = await probes(T1)
  const r = await A.holder.report({ digest: p1.digest, status: 'failed', reason: 'unroutable' }, T1 + 1)
  assert.ok(noDutyWake(r.nextDueAt, T0), 'nothing but the far expiry work is due before the backoff')
  assert.deepEqual(await probes(T1 + 2), [], 'no loop')
  assert.equal((await duty()).dueAt, T1 + 30_000)
  const [p2] = await probes(T1 + 30_000)
  assert.equal((await duty()).dueAt, T1 + 90_000, 'the gap grows')
  const [p3] = await probes(T1 + 90_000)
  assert.ok(p2 && p3)
  const before = await duty()
  await A.holder.report({ digest: p2.digest, status: 'failed', reason: 'unroutable' }, T1 + 100_000)
  assert.deepEqual(await duty(), before, 'a superseded probe\'s failure touches nothing')
  const ctx = await labeledContext(B.seed, B2.label)
  const { unseal } = await import('../dist/index.js')
  const open = async (o) => (await unseal(o.envelope, ctx.x.priv)).document.payload.body
  assert.deepEqual([(await open(p1)).probe, (await open(p2)).probe, (await open(p3)).probe], ['1', '2', '3'])
  assert.notDeepEqual((await open(p1)).blinded, (await open(p3)).blinded, 'fresh padding')
})

test('views: the contact after a re-encounter lists the chained relationship with its tuples and the fresh one it took in; provenance unchanged', async () => {
  const { A, B, n } = await reencounter(0x79)
  const before = await A.holder.contact('B')
  await meet(A, B, '2')
  await n.pump(T1)
  const v = await A.holder.contact('B-2')
  assert.equal(v.id, 'B')
  assert.deepEqual(v.aliases, ['B-2'])
  assert.deepEqual(v.relationships, [{ id: 'r-B', tuples: 2, chainedFrom: ['r-B-2'], bindings: [] }])
  assert.deepEqual([v.provenance, v.verification, v.trust.given, v.trust.received], [before.provenance, 'mutual', true, true])
  assert.deepEqual((await A.holder.contacts()).map((c) => c.id), ['B'])
})

test('5810: a new head that completed no delivery before the chaining diverges by definition — its star goes out under the next salt; one that completed keeps its baseline (5820)', async () => {
  const { A, B, n } = await reencounter(0x7b)
  await meet(A, B, '2')
  // every star before the chaining is lost: A gives its fresh tuple's up
  const log = await n.pump(T1, { drop: (o) => o.type === STAR && n.owner(o.envelope.rkid) === B })
  const lost = log.filter((l) => l.dropped === STAR).map((l) => l.digest)
  assert.ok(lost.length >= 1)
  const head = async () => (await state(A)).relationships['r-B'].tuples.at(-1).starOut
  assert.deepEqual([(await head()).hwm, (await head()).snapshotDigest], ['0', null], 'no completed delivery on the new head')
  for (const d of lost) if ((await state(A)).outbox[d]) await A.holder.report({ digest: d, status: 'failed', reason: 'unroutable' }, T1 + 1)
  const after = await n.pump(T1 + 2)
  const stars = after.filter((l) => l.type === STAR && l.to === 'B')
  assert.ok(stars.length >= 1, 'the initial star goes out on the new head')
  const h = await head()
  assert.equal(h.hwm, h.lastSalt)
  assert.ok(BigInt(h.lastSalt) >= 2n, 'under the next unissued salt')
  assert.deepEqual(await n.pump(T1 + 3), [], 'then the baseline holds')
})

test('B1 (6610, 6605, the 6630 copy row through a chaining): the appended tuple\'s entry holds another binding for the chain\'s anchor — the chaining happens, the chain holds both bindings, the entries stay apart: no merge duty, no contact.merged', async () => {
  const { bindingOf, signRaw, assembleAnchorMapping } = await import('../dist/anchor.js')
  const { A, B, n } = await reencounter(0x7d)
  const { mine: A2, theirs: B2 } = await meet(A, B, '2')
  // before the probe runs, a mapping on the fresh tuple: B's anchor under a binding of its own (a copy)
  const g1 = await communityContext(B.seed, B.genesis, 1)
  const other = await communityContext(new Uint8Array(64).fill(0x5c), B.genesis, 1)
  const cardBody = { type: 'self-card@2', anchor: g1.anchor, keyAgreement: g1.keyAgreement, commit: await bindingOf(other.anchor) }
  const card = { body: cardBody, proof: { proofValue: await signRaw(g1, cardBody) } }
  const pair = await labeledContext(B.seed, B2.label)
  const body = { type: 'anchor-mapping@4', pair: B2.anchor, self: g1.anchor, to: A2.anchor, card, lineage: [], revision: '1', issuedAt: iso(T1) }
  const m = await assembleAnchorMapping(body, await ecdh(pair.x.priv, xRawOfMk(A2.keyAgreement)), await ecdh(g1.x.priv, xRawOfMk(A2.keyAgreement)))
  const doc = { id: crypto.randomUUID(), type: MAPPING, issuer: B2.anchor, recipient: A2.anchor, threadId: crypto.randomUUID(), issuedAt: iso(T1), payload: m }
  assert.equal((await A.holder.receive(await seal(doc, A2.keyAgreement), T1)).disposition, 'unique')
  let s = await state(A)
  assert.deepEqual([s.contacts['B-2'].pos, s.contacts['B-2'].anchorHead, s.contacts.B.anchorHead], ['1', B.self, B.self])
  const merged = []
  A.holder.subscribe((c) => merged.push(...c.events.filter((e) => e.type === 'contact.merged')))
  await n.pump(T1)
  await n.pump(T1 + 60_000)
  s = await state(A)
  const chain = s.relationships['r-B']
  assert.equal(chain.activeHead, A2.label, 'chained (6900)')
  assert.deepEqual(chain.tuples.map((t) => t.entryId), ['B', 'B-2'], 'behind both entries (2145)')
  assert.equal(chain.bindings[B.self].length, 2, 'the union holds both bindings (6610)')
  assert.deepEqual([s.contacts.B.pos, s.contacts['B-2'].pos], ['0', '1'])
  assert.deepEqual(Object.values(s.duties).filter((d) => d.kind === 'merge'), [])
  assert.deepEqual(merged, [])
})

test('C5: at a 2145 chaining the re-issues owed on the chain and on the appended relationship move to the chain under the entry that takes its verifications — one re-issue goes out there (2146, 6596)', async () => {
  const A = await person('A', 0x7f), B = await person('B', 0x80)
  const n = await net([A, B], [[A, B]])
  await trust(A, 'B'); await trust(B, 'A'); await n.pump(T0)
  // B rotates (set up by hand, without its re-issue): A will hold B and B-2 under different generations
  const g = (k) => communityContext(B.seed, B.genesis, k)
  const rot = await makeAnchorRotation(await g(1), await g(2), await g(3))
  await edit(B, (s) => { s.register.community.head = '2'; s.register.lineage = [rot] })
  const { mine: A2 } = await meet(A, B, '2')
  await trust(A, 'B-2', T1); await trust(B, 'A-2', T1)
  const outA = (await A.holder.resume(T1)).outbound, outB = (await B.holder.resume(T1)).outbound
  await n.route([...outA, ...outB].filter((o) => o.type === MAPPING), T1)
  let s = await state(A)
  assert.deepEqual([s.contacts.B.pos, s.contacts['B-2'].pos], ['0', '1'])
  // re-issues owed on both relationships, due later (as a rotation of A leaves them)
  const later = T1 + 600_000
  await edit(A, (x) => {
    x.duties.ra = { kind: 'reissue-mapping', v: 1, id: 'ra', dueAt: later, contactId: 'B', relId: 'r-B', awaitHead: 'did:key:z6MkAwaited' }
    x.duties.rb = { kind: 'reissue-mapping', v: 1, id: 'rb', dueAt: later, contactId: 'B-2', relId: 'r-B-2', awaitHead: null }
  })
  await n.route([...outA, ...outB].filter((o) => o.type !== MAPPING), T1, { drop: (o) => o.type === MAPPING })
  await n.pump(T1, { drop: (o) => o.type === MAPPING })
  s = await state(A)
  assert.equal(s.relationships['r-B'].activeHead, A2.label, 'chained')
  assert.deepEqual(s.relationships['r-B'].tuples.map((t) => t.entryId), ['B', 'B-2'], '2145')
  const owed = Object.values(s.duties).filter((d) => d.kind === 'reissue-mapping')
  assert.deepEqual(owed.map((d) => [d.contactId, d.relId, d.awaitHead]), [['B-2', 'r-B', null]], 'one re-issue, the urgent one, on the chain')
  const out = (await A.holder.resume(later)).outbound.filter((o) => o.type === MAPPING)
  assert.deepEqual(out.map((o) => [o.recipient.contactId, o.recipient.rkid]), [['B-2', A2.keyAgreement]])
})

test('M2: silence without any report — the probe duty stands and a fresh probe (next sequence, fresh padding) goes out after the backoff; the outbox never reproduces a probe (6710, 6830)', async () => {
  const A = await person('A', 0x81), B = await person('B', 0x82)
  await net([A, B], [[A, B]])
  const { theirs: B2 } = await meet(A, B, '2')
  const first = (await A.holder.resume(T1)).outbound.filter((o) => o.type === PROBE)
  assert.equal(first.length, 1)
  const d = (await state(A)).duties[`continuity:probe:${A.pairs['B#2'].label}`]
  assert.deepEqual([d.attempt, d.dueAt], [1, T1 + 30_000], 'standing, due after the backoff')
  assert.deepEqual((await A.holder.resume(T1 + 29_000)).outbound.filter((o) => o.type === PROBE), [], 'not before it; no byte-identical retry')
  const second = (await A.holder.resume(T1 + 30_000)).outbound.filter((o) => o.type === PROBE)
  assert.equal(second.length, 1)
  assert.notEqual(second[0].digest, first[0].digest)
  const { unseal } = await import('../dist/index.js')
  const ctx = await labeledContext(B.seed, B2.label)
  const body = async (o) => (await unseal(o.envelope, ctx.x.priv)).document.payload.body
  const [b1, b2] = [await body(first[0]), await body(second[0])]
  assert.deepEqual([b1.probe, b2.probe], ['1', '2'])
  assert.notDeepEqual(b1.blinded, b2.blinded)
  assert.equal((await state(A)).duties[`continuity:probe:${A.pairs['B#2'].label}`].dueAt, T1 + 30_000 + 60_000, 'the backoff grows')
})

test('cost: contacts() and openTuple over 400 contacts stay well inside a generous bound (the quadratic reads)', async () => {
  const { standIns } = await import('./star-fixture.mjs')
  const { openTuple, contactsView } = await import('../dist/internal.js')
  const { candidatesAt } = await import('../dist/trust/openings.js')
  const s = standIns(stateBuilder({ at: T0 }), 400).build()
  let t = performance.now()
  for (let i = 0; i < 5; i++) assert.equal(contactsView(s).length, 400)
  const views = (performance.now() - t) / 5
  t = performance.now()
  const r = openTuple(s, { relId: 'r-new', contactId: 'new', ownPairLabel: 'pair/new', counterpartAnchor: 'did:key:znew', counterpartKeyAgreement: 'z6LSnew' }, 'z6LSownnew', T1)
  const open = performance.now() - t
  assert.equal(candidatesAt(r.state.openings, 'pair/new').length, 400, 'opened with every head as its candidate')
  assert.ok(views < 1000, `contacts() took ${views.toFixed(1)} ms`)
  assert.ok(open < 1000, `openTuple took ${open.toFixed(1)} ms`)
})

test('m1: chaining merges contact memory per key — the chain\'s introducedName and vouchedBy win; the group-star pairs merge per group, the appended head\'s newer pair winning (2280, 5580, 5770)', async () => {
  const { A, B, n } = await reencounter(0x97)
  await meet(A, B, '2')
  await edit(A, (s) => {
    s.relationships['r-B'].memory = { introducedName: 'Old', vouchedBy: 'M', groupMembers: { G1: { member: 'old', memberOp: '1' }, G0: { member: 'kept', memberOp: '1' } } }
    s.relationships['r-B-2'].memory = { introducedName: 'New', groupMembers: { G1: { member: 'new', memberOp: '2' }, G2: { member: 'x', memberOp: '1' } } }
  })
  await n.pump(T1)
  const chain = (await state(A)).relationships['r-B']
  assert.equal(chain.activeHead, A.pairs['B#2'].label, 'chained')
  assert.deepEqual(chain.memory, {
    introducedName: 'Old', vouchedBy: 'M',
    groupMembers: { G0: { member: 'kept', memberOp: '1' }, G1: { member: 'new', memberOp: '2' }, G2: { member: 'x', memberOp: '1' } },
  })
})


