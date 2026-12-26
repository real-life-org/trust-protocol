#!/usr/bin/env node
// trust-star (lib Stage 2, PR 4b; Trust 5.1–5.2a, 5.4): star@2 on the
// holder — the root builders against the vectors, the reconciliation
// sweep on resume (view, baseline automaton, salt scope, chunking,
// completion by verified acks) and the reception of star/0.2 (assembly
// per (tuple, salt), repeats, lower salts, the resource limit, the
// accepted snapshot tested against every held anchor).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as C from '../dist/index.js'
import { createHash } from 'node:crypto'
import { STAR_STEP, starKeyOf, buildStarChunks, starChunkOk, strictlyAscending } from '../dist/star.js'
import { buildProbeChunks } from '../dist/continuity.js'

const vec = (f) => JSON.parse(readFileSync(new URL('../../vectors/' + f, import.meta.url), 'utf8'))
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))

test('star: the root builder reproduces the star of vectors/visibility.json byte for byte', async () => {
  const V = vec('visibility.json')
  const IKM = hex(vec('identity-derivation.json').rootIkm)
  const A = await C.pairContext(IKM, hex(V.parties.A.relationshipNonce))
  const shared = await C.ecdh(A.x.priv, C.xRawOfMk(V.parties.B.keyAgreement))
  const k = await starKeyOf(shared, V.parties.A.anchor, V.parties.B.anchor, '1')
  // the padding replayed from the vector
  const real = await macU(k, V.starContact.anchor)
  const pads = V.artifacts.star.body.blinded.filter((x) => x !== real).map((x) => C.fromB64u(x.slice(1)))
  assert.equal(pads.length, STAR_STEP - 1, 'the vector is padded')
  const chunks = await buildStarChunks(k, '1', [V.starContact.anchor], () => pads.shift())
  assert.equal(chunks.length, 1)
  assert.equal(C.jcs(chunks[0]), C.jcs(V.artifacts.star))
})

/** Distinct 32-byte values, spread over the whole range as random ones are. */
const spread = () => { let n = 0; return () => new Uint8Array(createHash('sha256').update(String(++n)).digest()) }
const named = (n) => Array.from({ length: n }, (_, i) => `did:key:z${i}`)

test('star: the number of entries is the next positive multiple of 256, whatever the number of anchors; the entries of the anchors are all in it', async () => {
  const k = new Uint8Array(32).fill(7)
  for (const [n, sizes] of [[0, [256]], [1, [256]], [255, [256]], [256, [256]], [257, [512]], [1024, [1024]], [1025, [1024, 256]], [2048, [1024, 1024]]]) {
    const chunks = await buildStarChunks(k, '1', named(n), spread())
    assert.equal(chunks.map((c) => c.body.blinded.length).join(), sizes.join(), `${n} anchors`)
    assert.equal(chunks.map((c) => `${c.body.seq}${c.body.last ? ' last' : ''}`).join(), sizes.map((_, i) => `${i + 1}${i === sizes.length - 1 ? ' last' : ''}`).join())
    assert.ok(chunks.every(starChunkOk), 'every chunk is of the star schema')
    const union = chunks.flatMap((c) => c.body.blinded)
    assert.ok(strictlyAscending(union), 'sorted once over anchors and padding, no value twice (5050, 5220)')
    const held = new Set(union)
    for (const a of named(n)) assert.ok(held.has(await macU(k, a)))
  }
})

test('star: an anchor named twice counts once, and a padding value already in the union is drawn again', async () => {
  const k = new Uint8Array(32).fill(7)
  const draw = spread()
  const real = C.fromB64u((await macU(k, 'did:key:zX')).slice(1))
  const again = new Uint8Array(32).fill(9)
  const first = [real, again, again]
  let drawn = 0
  const [chunk] = await buildStarChunks(k, '1', ['did:key:zX', 'did:key:zX'], () => { drawn++; return first.shift() ?? draw() })
  assert.equal(new Set(chunk.body.blinded).size, 256)
  assert.equal(drawn, 255 + 2, 'the two collisions, no more')
  await assert.rejects(buildStarChunks(k, '1', [], () => new Uint8Array(31)), RangeError)
})

test('star and probe: a source of padding that repeats itself ends in an error, not in a loop; it may collide up to the bound', async () => {
  const k = new Uint8Array(32).fill(7)
  for (const build of [buildStarChunks, buildProbeChunks]) {
    let calls = 0
    // (a loop would be ended here, by another error)
    const constant = () => { if (++calls > 5000) throw new Error('called without end'); return new Uint8Array(32) }
    await assert.rejects(build(k, '1', ['did:key:zX'], constant), /padding: 16 values in a row were already there/)
    assert.equal(calls, 1 + 16)
    // fifteen repeats and then a new value, for every value
    const draw = spread()
    let n = 0, last = draw()
    const slow = () => (n++ % 16 === 15 ? (last = draw()) : last)
    assert.equal(new Set((await build(k, '1', [], slow))[0].body.blinded).size, 256)
  }
})

test('star: the padding does not stand apart: real entries lie anywhere among it', async () => {
  const k = new Uint8Array(32).fill(7)
  const real = new Set(await Promise.all(named(128).map((a) => macU(k, a))))
  const [chunk] = await buildStarChunks(k, '1', named(128), spread())
  const lower = chunk.body.blinded.slice(0, 128).filter((x) => real.has(x)).length
  assert.ok(lower > 32 && lower < 96, `${lower} of 128 in the lower half`)
})

// ── the holder (PR 4b) ─────────────────────────────────────────────────

import { createEngine, trustModule } from '../dist/internal.js'
import { createHolder as mkHolder } from '../dist/index.js'
import { macU } from '../dist/anchor.js'
import { T0 } from './pair-fixture.mjs'
import { STAR, GSTAR, MAPPING, ACK, tid, person, network, router, state, tupleOf, baselineOf, edit, starDoc, openAt, standIns } from './star-fixture.mjs'

const trust = (p, contactId, when = T0) => p.holder.act('trust.set', { contactId, on: true }, when, { actId: `${p.name}-trusts-${contactId}` })
const ofType = (out, type) => out.filter((o) => o.type === type)
const MAX = '999999999999999999'

test('star: A holds B and C; B and C give A their mappings — A\'s star to B blinds C, and B matches C against the anchor it holds for C (5010, 6160)', async () => {
  const A = await person('A', 0x11), B = await person('B', 0x12), C = await person('C', 0x13)
  const net = await network([A, B, C], [[A, B], [A, C], [B, C]])
  await trust(B, 'A'); await trust(C, 'A'); await trust(C, 'B')
  const log = await net.pump(T0 + 1)
  const sA = await state(A)
  assert.deepEqual(sA.contacts.B.status, 'admitted')
  const outB = tupleOf(sA, 'r-B').starOut
  assert.deepEqual(await baselineOf(A, 'r-B'), [{ member: 'B', head: B.self }, { member: 'C', head: C.self }], 'the baseline is the view sent and acknowledged (5630)')
  assert.equal(outB.hwm, outB.lastSalt)
  assert.deepEqual(outB.inflight, {})
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual(inB.accepted.matches, ['C'], 'B holds C\'s anchor; A\'s star carries it')
  // the view hands the matches out as the contacts A and B share (A's claim, 5.2 no veracity)
  assert.deepEqual((await B.holder.contact('A')).sharedContacts, ['C'], 'the contact view names the shared contact')
  assert.deepEqual((await B.holder.contact('C')).sharedContacts, [], 'C\'s star to B blinds A, but A disclosed no anchor to B: accepted, no hit, the empty list')
  assert.equal(inB.accepted.blinded.length, 256, 'the whole union is kept (B and C among the padding)')
  assert.equal(inB.hwm, outB.hwm)
  assert.equal(inB.assembly, null)
  // the completing chunk announced it, once per completed salt
  const accepted = log.filter((x) => x.to === 'B' && x.type === STAR && x.r.disposition === 'unique').flatMap((x) => x.r.events).filter((e) => e.type === 'star.accepted' && e.contactId === 'A')
  assert.ok(accepted.length >= 1)
  assert.equal(accepted.at(-1).salt, inB.hwm)
  // no raw third-party anchor travels (5020): the star documents carry only MAC values
  for (const x of log.filter((y) => y.type === STAR)) {
    const doc = JSON.stringify(x.r)
    assert.ok(!doc.includes(C.self) && !doc.includes(B.self))
  }
})

test('star: more than 1024 entries — sorted once, sliced into chunks of ≤ 1024 within 65 536 bytes, one salt, one thread; assembled out of order; complete only when every chunk is acked', async () => {
  const A = await person('A', 0x21), B = await person('B', 0x22)
  const net = await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, 1100) } })
  const r = await A.holder.resume(T0)
  const stars = ofType(r.outbound, STAR)
  assert.equal(stars.length, 2)
  const docs = await Promise.all(stars.map((o) => openAt(B, A, o.envelope)))
  for (const d of docs) assert.ok(new TextEncoder().encode(JSON.stringify(d)).length <= 65536, 'within the plaintext limit (5190)')
  assert.deepEqual(docs.map((d) => [d.payload.body.salt, d.payload.body.seq, d.payload.body.last, d.payload.body.blinded.length]), [['1', '1', false, 1024], ['1', '2', true, 256]])
  assert.equal(new Set(docs.map((d) => d.threadId)).size, 1, 'one salt, one thread (Delivery §4.4)')
  const union = docs.flatMap((d) => d.payload.body.blinded)
  assert.ok(union.every((x, i) => i === 0 || union[i - 1] < x), 'the union sorted once, sliced in order (5220)')
  const sA = await state(A)
  assert.equal(tupleOf(sA, 'r-B').starOut.lastSalt, '1', 'the salt is persisted with the outbox items, before anything is sent (5090)')
  assert.deepEqual(tupleOf(sA, 'r-B').starOut.inflight['1'].digests, stars.map((o) => o.digest))
  // B: chunk 2 first, then 1 — every chunk acked, only the completing one announces
  const r2 = await B.holder.receive(stars[1].envelope, T0 + 1)
  assert.equal(r2.disposition, 'unique')
  assert.deepEqual(ofType(r2.outbound, ACK).length, 1)
  assert.deepEqual(r2.events, [])
  assert.equal(tupleOf(await state(B), 'r-A').starIn.assembly.salt, '1')
  const r1 = await B.holder.receive(stars[0].envelope, T0 + 1)
  assert.deepEqual(r1.events.map((e) => [e.type, e.contactId, e.salt]), [['star.accepted', 'A', '1']])
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual([inB.hwm, inB.assembly, inB.accepted.matches], ['1', null, []])
  // A: the ack of chunk 2 alone completes nothing; an adapter report neither
  await A.holder.report({ digest: stars[0].digest, status: 'delivered', late: false }, T0 + 2)
  await net.deliver(r2.outbound, T0 + 2)
  let out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.hwm, out.snapshotDigest, await baselineOf(A, 'r-B'), out.inflight['1'].acked], ['0', null, null, [stars[1].digest]])
  await net.deliver(r1.outbound, T0 + 3)
  out = tupleOf(await state(A), 'r-B').starOut
  assert.equal(out.hwm, '1')
  assert.equal((await baselineOf(A, 'r-B')).length, 1100)
  assert.deepEqual(out.inflight, {})
  assert.deepEqual(ofType((await A.holder.resume(T0 + 4)).outbound, STAR), [], 'converged: nothing to deliver (5720)')
})

test('star: a restart after the production commit — resume re-offers the chunks byte-identical, threadId included; no new salt while the view is in flight', async () => {
  const A = await person('A', 0x31), B = await person('B', 0x32)
  await network([A, B], [[A, B]])
  const first = ofType((await A.holder.resume(T0)).outbound, STAR)
  assert.equal(first.length, 1)
  const h2 = await mkHolder({ store: A.store, keys: A.keys })        // the restart: the outbound was never sent
  assert.deepEqual((await h2.resume(T0 + 1)).outbound, [], 'not due, and no new salt for the same view')
  const due = (await state(A)).outbox[first[0].digest].nextAttemptAt
  const again = ofType((await h2.resume(due)).outbound, STAR)
  assert.deepEqual(again.map((o) => [o.digest, o.attempt, C.jcs(o.envelope), o.threadId]), [[first[0].digest, 2, C.jcs(first[0].envelope), first[0].threadId]])
  assert.equal((await openAt(B, A, again[0].envelope)).threadId, first[0].threadId)
  assert.equal(tupleOf(await state(A), 'r-B').starOut.lastSalt, '1')
})

test('star: the baseline automaton — a later completion of a lower salt changes nothing (5670, no rollback); a failed delivery leaves the divergence for a fresh salt (5680)', async () => {
  const A = await person('A', 0x41), B = await person('B', 0x42)
  const net = await network([A, B], [[A, B]])
  const s1 = ofType((await A.holder.resume(T0)).outbound, STAR)
  // a new member x, admitted (its own relationship, star off toward it)
  await edit(A, (s) => {
    s.contacts.x = { id: 'x', pos: s.entryOrder.nextPos, status: 'admitted', aliases: [], relIds: ['r-x'], anchorHead: 'did:key:zHeadX', settings: { star: 'off', groupStar: 'off', anchorMapping: 'default', sealedGroupStar: 'default', profile: 'default' }, groupSettings: {} }
    s.entryOrder.nextPos = String(BigInt(s.entryOrder.nextPos) + 1n)
    const t = structuredClone(s.relationships['r-B'].tuples[0])
    s.relationships['r-x'] = { ...structuredClone(s.relationships['r-B']), id: 'r-x', contactId: 'x', tuples: [{ ...t, ownPairLabel: 'pair/x', rkid: 'z6LSownx', counterpartAnchor: 'did:key:zx', counterpartKeyAgreement: 'z6LSx', entryId: 'x' }], activeHead: 'pair/x' }
    s.register.labels.push('pair/x')
  })
  const s2 = ofType((await A.holder.resume(T0 + 1)).outbound, STAR)
  assert.equal((await openAt(B, A, s2[0].envelope)).payload.body.salt, '2', 'the changed view goes out under the next salt while salt 1 is in flight')
  // B takes salt 1, then 2; the acks reach A in the other order
  const a1 = (await B.holder.receive(s1[0].envelope, T0 + 2)).outbound
  const a2 = (await B.holder.receive(s2[0].envelope, T0 + 2)).outbound
  await net.deliver(a2, T0 + 3)
  let out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.hwm, await baselineOf(A, 'r-B'), Object.keys(out.inflight)], ['2', [{ member: 'x', head: 'did:key:zHeadX' }], []])
  await net.deliver(a1, T0 + 4)
  out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.hwm, await baselineOf(A, 'r-B')], ['2', [{ member: 'x', head: 'did:key:zHeadX' }]], 's ≤ H: unchanged')
  // a delivery given up (the adapter's verdict) leaves the divergence: the next resume issues a fresh salt
  await edit(A, (s) => { s.contacts.x.anchorHead = 'did:key:zHeadX2' })
  const s3 = ofType((await A.holder.resume(T0 + 5)).outbound, STAR)
  assert.equal(s3.length, 1)
  assert.deepEqual(ofType((await A.holder.resume(T0 + 6)).outbound, STAR), [], 'in flight: no second salt')
  await A.holder.report({ digest: s3[0].digest, status: 'failed', reason: 'unroutable' }, T0 + 7)
  const s4 = ofType((await A.holder.resume(T0 + 8)).outbound, STAR)
  assert.equal((await openAt(B, A, s4[0].envelope)).payload.body.salt, '4', 'consumed salts stay consumed (5130)')
})

test('star: the class off suppresses production and keeps the baseline (5830); turning it on again cues resume and delivers the divergence that stood (5850)', async () => {
  const A = await person('A', 0x51), B = await person('B', 0x52)
  const net = await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, 1) } })
  await net.pump(T0)
  const base = tupleOf(await state(A), 'r-B').starOut
  assert.equal(base.hwm, '1')
  const p = await A.holder.act('trust.pause', { contactId: 'B', paused: true }, T0 + 1, { actId: 'p1' })
  assert.equal(p.ok, true)
  await edit(A, (s) => { s.contacts.x00000.anchorHead = 'did:key:zMoved' })
  assert.deepEqual((await A.holder.resume(T0 + 2)).outbound, [], 'nothing, not even filler')
  assert.deepEqual(tupleOf(await state(A), 'r-B').starOut, base, 'the baseline as it was')
  const on = await A.holder.act('trust.pause', { contactId: 'B', paused: false }, T0 + 3, { actId: 'p2' })
  assert.equal(on.nextDueAt, T0 + 3, 'the divergence that stood is owed again: the cue to resume')
  const r = ofType((await A.holder.resume(T0 + 4)).outbound, STAR)
  const body = (await openAt(B, A, r[0].envelope)).payload.body
  assert.equal(body.salt, '2')
  assert.equal(body.blinded.length, 256)
})

test('star: the scope issues its maximum once and nothing after it (2600, 5700)', async () => {
  const A = await person('A', 0x61), B = await person('B', 0x62)
  await network([A, B], [[A, B]], { build: { A: (b) => b.with((s) => { s.relationships['r-B'].tuples[0].starOut.lastSalt = String(BigInt(MAX) - 1n) }) } })
  const r = ofType((await A.holder.resume(T0)).outbound, STAR)
  assert.equal((await openAt(B, A, r[0].envelope)).payload.body.salt, MAX)
  const out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.lastSalt, out.exhausted], [MAX, true])
  await A.holder.report({ digest: r[0].digest, status: 'failed', reason: 'unroutable' }, T0 + 1)
  assert.deepEqual(ofType((await A.holder.resume(T0 + 2)).outbound, STAR), [], 'exhausted: the duty is suspended (2610)')
})

test('star: up to 256 contacts an envelope has one length whatever their number, and the baseline names contacts only: the padding is no divergence', async () => {
  const lengths = new Set()
  for (const [i, n] of [0, 1, 40, 254].entries()) {
    const A = await person('A', 0x64 + 2 * i), B = await person('B', 0x65 + 2 * i)
    const net = await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, n) } })
    const stars = ofType((await A.holder.resume(T0)).outbound, STAR)
    assert.equal(stars.length, 1)
    lengths.add(stars[0].envelope.ciphertext.length)
    await net.deliver(ofType((await B.holder.receive(stars[0].envelope, T0 + 1)).outbound, ACK), T0 + 1)
    const base = await baselineOf(A, 'r-B')
    assert.ok(Array.isArray(base) && base.length <= n + 1, `${n}: the acknowledged view`)
    assert.deepEqual(ofType((await A.holder.resume(T0 + 2)).outbound, STAR), [], 'nothing is owed')
  }
  assert.equal(lengths.size, 1, [...lengths].join())
})

// ── reception ──────────────────────────────────────────────────────────

const pairAB = async (fillA, fillB, opts) => {
  const A = await person('A', fillA), B = await person('B', fillB)
  const net = await network([A, B], [[A, B]], opts)
  return { A, B, net }
}
const failedAt = (r) => [r.disposition, r.stage, r.ref]

const discardedAt = (r) => [r.disposition, r.reason, r.ref]

test('star reception: a byte-identical repeat is duplicate-known; the same seq in other bytes rejects the whole delivery — assembly dropped, salt held as the lower bound, the delivery never completes (5250, 5260, 5366)', async () => {
  const { A, B } = await pairAB(0x71, 0x72)
  const c1 = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  const r1 = await B.holder.receive(c1.envelope, T0)
  assert.equal(r1.disposition, 'unique')
  assert.equal((await B.holder.receive(c1.envelope, T0)).disposition, 'duplicate-known')
  const other = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  assert.deepEqual(discardedAt(await B.holder.receive(other.envelope, T0)), ['discarded', 'rejected', 'RLTP-TRU-5260'])
  assert.equal(Object.hasOwn((await state(B)).effects, other.digest), false, 'not acknowledged')
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual([inB.assembly, inB.lowerBound, inB.hwm], [null, '3', '0'])
  const c2 = await starDoc(A, B, { salt: '3', seq: '2', last: true, blinded: [] })
  assert.deepEqual(failedAt(await B.holder.receive(c2.envelope, T0)), ['failed', 8, 'RLTP-TRU-5366'], 'the rejected delivery cannot complete')
})

test('star reception: duplicate-known of a chunk cached before its delivery was rejected — the stored ack, byte-identical, and no assembly restored (Delivery 6.2 stage 4, 5366)', async () => {
  const { A, B } = await pairAB(0x9b, 0x9c)
  const c1 = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  const first = await B.holder.receive(c1.envelope, T0)
  assert.equal(first.disposition, 'unique')
  const other = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  assert.deepEqual(discardedAt(await B.holder.receive(other.envelope, T0)), ['discarded', 'rejected', 'RLTP-TRU-5260'])
  const again = await B.holder.receive(c1.envelope, T0)
  assert.equal(again.disposition, 'duplicate-known')
  assert.deepEqual(again.outbound.map((o) => [o.type, o.digest]), first.outbound.map((o) => [o.type, o.digest]))
  assert.deepEqual(again.outbound[0].envelope, first.outbound[0].envelope, 'the stored ack, byte-identical')
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual([inB.assembly, inB.lowerBound, inB.hwm], [null, '3', '0'], 'no assembly restored')
})

test('star reception: the same duplicate-known during a later assembly under a higher salt leaves that assembly untouched', async () => {
  const { A, B } = await pairAB(0x9d, 0x9e)
  const c1 = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  const first = await B.holder.receive(c1.envelope, T0)
  const other = await starDoc(A, B, { salt: '3', seq: '1', last: false, blinded: [] })
  assert.deepEqual(discardedAt(await B.holder.receive(other.envelope, T0)), ['discarded', 'rejected', 'RLTP-TRU-5260'])
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '4', seq: '1', last: false, threadId: tid('t-4') })).envelope, T0)).disposition, 'unique')
  const before = tupleOf(await state(B), 'r-A').starIn
  const again = await B.holder.receive(c1.envelope, T0)
  assert.equal(again.disposition, 'duplicate-known')
  assert.deepEqual(again.outbound[0].envelope, first.outbound[0].envelope, 'the stored ack, byte-identical')
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual(inB, before, 'the open assembly under salt 4 is untouched')
  assert.equal(inB.assembly.salt, '4')
  const done = await B.holder.receive((await starDoc(A, B, { salt: '4', seq: '2', last: true, threadId: tid('t-4') })).envelope, T0)
  assert.deepEqual(done.events.map((e) => [e.type, e.salt]), [['star.accepted', '4']])
})

test('star reception: a completing chunk failing 5300 rejects the delivery; another chunk 2 under that salt is refused; the next salt is taken', async () => {
  const { A, B } = await pairAB(0x7b, 0x7c)
  const recv = async (o) => B.holder.receive((await starDoc(A, B, o)).envelope, T0)
  const k = (await starDoc(A, B, { salt: '1' })).k
  const [lo, hi] = [await macU(k, 'a'), await macU(k, 'b')].sort()
  await recv({ salt: '1', seq: '1', last: false, blinded: [hi] })
  assert.deepEqual(discardedAt(await recv({ salt: '1', seq: '2', last: true, blinded: [lo] })), ['discarded', 'rejected', 'RLTP-TRU-5300'])
  assert.deepEqual(failedAt(await recv({ salt: '1', seq: '2', last: true, blinded: [] })), ['failed', 8, 'RLTP-TRU-5366'])
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual([inB.assembly, inB.lowerBound, inB.hwm, inB.accepted], [null, '1', '0', null], 'no completion')
  assert.deepEqual((await recv({ salt: '2' })).events.map((e) => [e.type, e.salt]), [['star.accepted', '2']])
})

test('star reception: one open assembly per tuple — a higher salt displaces it, a lower one is rejected, a completed salt is never accepted again (5330, 5340, 5150)', async () => {
  const { A, B } = await pairAB(0x73, 0x74)
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '2', seq: '1', last: false })).envelope, T0)).disposition, 'unique')
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '5', seq: '1', last: false, threadId: tid('t-5') })).envelope, T0)).disposition, 'unique')
  assert.equal(tupleOf(await state(B), 'r-A').starIn.assembly.salt, '5')
  assert.deepEqual(failedAt(await B.holder.receive((await starDoc(A, B, { salt: '2', seq: '2', last: true })).envelope, T0)), ['failed', 8, 'RLTP-TRU-5340'])
  const done = await B.holder.receive((await starDoc(A, B, { salt: '5', seq: '2', last: true, threadId: tid('t-5') })).envelope, T0)
  assert.deepEqual(done.events.map((e) => [e.type, e.salt]), [['star.accepted', '5']])
  assert.deepEqual(failedAt(await B.holder.receive((await starDoc(A, B, { salt: '5', seq: '1', last: true, threadId: tid('t-x') })).envelope, T0)), ['failed', 8, 'RLTP-TRU-5150'])
  assert.deepEqual(failedAt(await B.holder.receive((await starDoc(A, B, { salt: '4' })).envelope, T0)), ['failed', 8, 'RLTP-TRU-5150'])
})

test('star reception: another thread, a second last, a seq beyond last reject the delivery (5280, 5270, 5290); a wrong MAC is a plain refusal that touches nothing (5080)', async () => {
  const { A, B } = await pairAB(0x75, 0x76)
  const recv = async (o) => B.holder.receive((await starDoc(A, B, o)).envelope, T0)
  await recv({ salt: '1', seq: '1', last: false })
  assert.deepEqual(discardedAt(await recv({ salt: '1', seq: '2', last: true, threadId: tid('other') })), ['discarded', 'rejected', 'RLTP-TRU-5280'])
  await recv({ salt: '2', seq: '2', last: true, threadId: tid('t2') })
  assert.deepEqual(discardedAt(await recv({ salt: '2', seq: '3', last: true, threadId: tid('t2') })), ['discarded', 'rejected', 'RLTP-TRU-5270'])
  await recv({ salt: '3', seq: '2', last: true, threadId: tid('t3') })
  assert.deepEqual(discardedAt(await recv({ salt: '3', seq: '4', last: false, threadId: tid('t3') })), ['discarded', 'rejected', 'RLTP-TRU-5290'])
  assert.equal(tupleOf(await state(B), 'r-A').starIn.lowerBound, '3')
  await recv({ salt: '4', seq: '1', last: false, threadId: tid('t4') })
  const before = await state(B)
  const bad = await starDoc(A, B, { salt: '4', seq: '2', last: true, threadId: tid('t4'), mac: 'u' + 'A'.repeat(43) })
  assert.deepEqual(failedAt(await B.holder.receive(bad.envelope, T0)), ['failed', 8, 'RLTP-TRU-5080'])
  assert.equal((await state(B)).commitSeq, before.commitSeq, 'an unauthenticated chunk discards nothing')
  assert.deepEqual(Object.keys(tupleOf(await state(B), 'r-A').starIn.assembly.chunks), ['1'])
})

test('star reception: an assembly reaching the resource limit is discarded; the salt is held as the lower bound and no later chunk of it is acked (5365, 5366)', async () => {
  const { A, B } = await pairAB(0x77, 0x78, {
    holder: { B: (p) => createEngine({ store: p.store, keys: p.keys }, [trustModule({ assemblyLimit: 2 })]) },
  })
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '7', seq: '1', last: false })).envelope, T0)).disposition, 'unique')
  const overDoc = await starDoc(A, B, { salt: '7', seq: '3', last: true })
  const over = await B.holder.receive(overDoc.envelope, T0)
  assert.deepEqual(over, { disposition: 'discarded', digest: overDoc.digest, type: STAR, reason: 'resource-limit', ref: 'RLTP-TRU-5365' })
  assert.equal(Object.hasOwn((await state(B)).effects, overDoc.digest), false, 'no cache entry, no ack')
  const inB = tupleOf(await state(B), 'r-A').starIn
  assert.deepEqual([inB.assembly, inB.lowerBound], [null, '7'])
  assert.deepEqual(failedAt(await B.holder.receive((await starDoc(A, B, { salt: '7', seq: '2', last: true })).envelope, T0)), ['failed', 8, 'RLTP-TRU-5366'])
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '8' })).envelope, T0)).disposition, 'unique', 'a higher salt is taken')
})

test('star reception: a deactivated tuple takes no chunk (5360)', async () => {
  const { A, B } = await pairAB(0x79, 0x7a)
  await edit(B, (s) => { s.relationships['r-A'].tuples[0].deactivated = true })
  // the core's tuple binding refuses it first (6240), before the star's own 5360
  assert.deepEqual(failedAt(await B.holder.receive((await starDoc(A, B)).envelope, T0)), ['failed', 8, 'RLTP-TRU-6240'])
})

test('star reception: tested against every anchor held for a contact — a sender that still blinds the generation before a rotation matches (6160, 6390)', async () => {
  const A = await person('A', 0x81), B = await person('B', 0x82), C = await person('C', 0x83)
  const C1 = 'did:key:z6MkhPjg5MgkyGp2WTuWe8cA1nWczN1strK8AcUSVCZpPEnN'
  const C2 = 'did:key:z6MknXvHPd2AimwxPVcptemsQL1eNeizHcujQR4Q3bNkVda7'
  await network([A, B, C], [[A, B], [B, C]], {
    build: {
      B: (b) => b.entry('C').contact('C', { anchorHead: C2 }).with((s) => {
        Object.assign(s.relationships['r-C'], { heldCounterpartHead: C2, links: [{ prev: C1, next: C2 }] })
      }),
    },
  })
  const r = await B.holder.receive((await starDoc(A, B, { anchors: [C1, 'did:key:zSomeoneElse'] })).envelope, T0)
  assert.deepEqual(r.events.map((e) => [e.type, e.contactId]), [['star.accepted', 'A']])
  const acc = tupleOf(await state(B), 'r-A').starIn.accepted
  assert.deepEqual(acc.matches, ['C'])
  assert.equal(acc.blinded.length, 2, 'the unknown entry is kept for a later re-match')
})

test('star: a class-on duty of a star class is discharged by the reconciliation in the same resume (2850, 5850); the profile\'s, its class off toward B, is fulfilled without sending', async () => {
  const A = await person('A', 0x91), B = await person('B', 0x92)
  await network([A, B], [[A, B]], {
    build: {
      A: (b) => b
        .duty({ kind: 'class-on', v: 1, id: 'on-star', contactId: 'B', relId: 'r-B', cls: 'star' })
        .duty({ kind: 'class-on', v: 1, id: 'on-sealed', contactId: 'B', relId: 'r-B', cls: 'sealedGroupStar' })
        .duty({ kind: 'class-on', v: 1, id: 'on-profile', contactId: 'B', relId: 'r-B', cls: 'profile' }),
    },
  })
  const r = await A.holder.resume(T0)
  assert.equal(ofType(r.outbound, STAR).length, 1)
  assert.equal(ofType(r.outbound, GSTAR).length, 1)
  assert.deepEqual(Object.keys((await state(A)).duties), [])
  assert.deepEqual(r.outbound.filter((o) => o.type.includes('/profile/')), [])
})

test('star: a delivery given up at the horizon inside a resume cues the next one at once (nextDueAt = when), which issues the next salt', async () => {
  const A = await person('A', 0xe1), B = await person('B', 0xe2)
  await network([A, B], [[A, B]])
  const first = ofType((await A.holder.resume(T0)).outbound, STAR)
  const horizon = T0 + 7 * 86_400_000
  const gave = await A.holder.resume(horizon)
  assert.ok(gave.events.some((e) => e.type === 'delivery.status' && e.digest === first[0].digest && e.status === 'failed'))
  assert.deepEqual(ofType(gave.outbound, STAR), [], 'prepared before the give-up: nothing issued in this resume')
  assert.equal(gave.nextDueAt, horizon, 'the divergence stands again: due at once')
  const next = ofType((await A.holder.resume(horizon)).outbound, STAR)
  assert.equal((await openAt(B, A, next[0].envelope)).payload.body.salt, '2')
})

test('star: a divergence a duty creates in the same resume is due at once and goes out on the next resume', async () => {
  const moveModule = {
    name: 'move',
    commands: { 'move.queue': { human: false, apply: (s) => ({ state: s, duties: [{ kind: 'move-head', v: 1, id: 'mv' }] }) } },
    duties: { 'move-head': { v: 1, apply: (s) => ({ state: { ...s, contacts: { ...s.contacts, x00000: { ...s.contacts.x00000, anchorHead: 'did:key:zMovedByDuty' } } } }) } },
  }
  const A = await person('A', 0xe3), B = await person('B', 0xe4)
  const net = await network([A, B], [[A, B]], {
    build: { A: (b) => standIns(b, 1) },
    holder: { A: (p) => mkHolder({ store: p.store, keys: p.keys }, { modules: [moveModule] }) },
  })
  await net.pump(T0)
  assert.equal(tupleOf(await state(A), 'r-B').starOut.hwm, '1')
  await A.holder.act('move.queue', null, T0 + 1)
  const r = await A.holder.resume(T0 + 2)
  assert.deepEqual(ofType(r.outbound, STAR), [], 'the sweep was prepared before the duty ran')
  assert.equal(r.nextDueAt, T0 + 2)
  const next = ofType((await A.holder.resume(T0 + 2)).outbound, STAR)
  assert.equal((await openAt(B, A, next[0].envelope)).payload.body.salt, '2')
})

test('star reception: a star that blinds an anchor the holder learns only later — after the mapping that makes it held, the match appears (6160, 6390)', async () => {
  const { communityContext } = await import('../dist/index.js')
  const { makeAnchorRotation } = await import('../dist/anchor.js')
  const { craftMapping, mappingEnvelope } = await import('./pair-fixture.mjs')
  const A = await person('A', 0xf1), B = await person('B', 0xf2), C = await person('C', 0xf3)
  await network([A, B, C], [[A, B], [B, C]])
  const cSide = { ...C.pairs.B, seed: C.seed, genesis: C.genesis, head: 1 }
  const bSide = B.pairs.C
  // B holds C's generation 1
  assert.equal((await B.holder.receive((await mappingEnvelope(cSide, bSide, await craftMapping(cSide, bSide, { revision: '1', gen: 1 }))).envelope, T0)).disposition, 'unique')
  // C rotates; A already blinds C's generation 2 in its star to B
  const g = await Promise.all([1, 2, 3].map((n) => communityContext(C.seed, C.genesis, n)))
  const C2 = g[1].anchor
  const r = await B.holder.receive((await starDoc(A, B, { anchors: [C2, 'did:key:zSomeoneElse'] })).envelope, T0 + 1)
  assert.equal(r.disposition, 'unique')
  assert.deepEqual(tupleOf(await state(B), 'r-A').starIn.accepted.matches, [], 'B holds only generation 1')
  assert.deepEqual((await B.holder.contact('A')).sharedContacts, [], 'a star was accepted and hit nothing: the empty list, not undefined')
  // B verifies C's rotation: C2 is held now, the stored star matches C
  const r12 = await makeAnchorRotation(g[0], g[1], g[2])
  const m2 = await craftMapping(cSide, bSide, { revision: '2', gen: 2, lineage: [r12] })
  assert.equal((await B.holder.receive((await mappingEnvelope(cSide, bSide, m2)).envelope, T0 + 2)).disposition, 'unique')
  const sB = await state(B)
  assert.equal(sB.relationships['r-C'].heldCounterpartHead, C2)
  assert.deepEqual(tupleOf(sB, 'r-A').starIn.accepted.matches, ['C'])
  assert.deepEqual((await B.holder.contact('A')).sharedContacts, ['C'], 'the view follows the re-match')
})

test('star: in-flight entries stay while any of their outbox items exists, failed ones included, and leave with the last of them (tick retention)', async () => {
  const A = await person('A', 0xf5), B = await person('B', 0xf6)
  await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, 1) } })
  let when = T0
  for (let i = 0; i < 5; i++) {
    await edit(A, (s) => { s.contacts.x00000.anchorHead = 'did:key:zHead' + i })
    const out = (await A.holder.resume(when)).outbound.filter((o) => o.type === STAR || o.type === GSTAR)
    for (const o of out) await A.holder.report({ digest: o.digest, status: 'failed', reason: 'unroutable' }, when + 1)
    when += 10
  }
  let t = tupleOf(await state(A), 'r-B')
  assert.equal(t.starOut.lastSalt, '5', 'a failed delivery lets the next production go out')
  assert.deepEqual(Object.keys(t.starOut.inflight), ['1', '2', '3', '4', '5'], 'kept for a late ack while their items are retained')
  await A.holder.tick(when + 400 * 86_400_000)
  t = tupleOf(await state(A), 'r-B')
  assert.deepEqual([t.starOut.inflight, t.groupStarOut.inflight], [{}, {}], 'their outbox items gone: bounded by the key retention')
  assert.equal(t.starOut.lastSalt, '5', 'consumed salts stay consumed')
})

test('star: a late ack after the sender reported failed and ticked still completes the salt — delivered late, H and S advance (5660, 5670)', async () => {
  const A = await person('A', 0xc5), B = await person('B', 0xc6)
  const net = await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, 1) } })
  const s1 = ofType((await A.holder.resume(T0)).outbound, STAR)
  const ack = (await B.holder.receive(s1[0].envelope, T0 + 1)).outbound      // withheld
  await A.holder.report({ digest: s1[0].digest, status: 'failed', reason: 'unroutable' }, T0 + 2)
  await A.holder.tick(T0 + 86_400_000)
  const back = await net.deliver(ack, T0 + 86_400_001)
  assert.deepEqual(back[0].r.events.map((e) => [e.type, e.status, e.late]), [['delivery.status', 'delivered', true]])
  const out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.hwm, await baselineOf(A, 'r-B'), out.inflight], ['1', [{ member: 'x00000', head: 'did:key:zHeadx00000' }], {}])
})

test('star: late completions after the next production — a lower salt with s > H still advances H and S; with s ≤ H it is ignored', async () => {
  const run = async (fillA, fillB, order) => {
    const A = await person('A', fillA), B = await person('B', fillB)
    const net = await network([A, B], [[A, B]], { build: { A: (b) => standIns(b, 1) } })
    const s1 = ofType((await A.holder.resume(T0)).outbound, STAR)
    const ack1 = (await B.holder.receive(s1[0].envelope, T0 + 1)).outbound
    await A.holder.report({ digest: s1[0].digest, status: 'failed', reason: 'unroutable' }, T0 + 2)
    const s2 = ofType((await A.holder.resume(T0 + 3)).outbound, STAR)
    assert.equal((await openAt(B, A, s2[0].envelope)).payload.body.salt, '2', 'the failed delivery lets salt 2 go out')
    const ack2 = (await B.holder.receive(s2[0].envelope, T0 + 4)).outbound
    const hw = async () => tupleOf(await state(A), 'r-B').starOut.hwm
    if (order === 'late-first') {
      await net.deliver(ack1, T0 + 5); assert.equal(await hw(), '1', 's > H: H and S advance')
      await net.deliver(ack2, T0 + 6); assert.equal(await hw(), '2')
    } else {
      await net.deliver(ack2, T0 + 5); assert.equal(await hw(), '2')
      await net.deliver(ack1, T0 + 6); assert.equal(await hw(), '2', 's ≤ H: ignored')
    }
    assert.notEqual(await baselineOf(A, 'r-B'), null)
  }
  await run(0xc7, 0xc8, 'late-first')
  await run(0xc9, 0xca, 'late-last')
})

test('star: views compare by digest — pending over a 400-contact steady state is cheap and keys name the view digest', async () => {
  const { starView, viewDigest, trustModule: tm } = await import('../dist/internal.js')
  const { stateBuilder } = await import('../dist/testing.js')
  const b = standIns(stateBuilder(), 400)
  for (let i = 0; i < 400; i++) b.settings(`x${String(i).padStart(5, '0')}`, { star: 'on', groupStar: 'on' })
  const s = b.build()
  const view = starView(s)
  const d = viewDigest(view), g = viewDigest([])
  for (const rel of Object.values(s.relationships)) {
    const t = rel.tuples[0]
    t.starOut = { ...t.starOut, lastSalt: '1', hwm: '1', snapshotDigest: d }
    t.groupStarOut = { ...t.groupStarOut, lastSalt: '1', hwm: '1', snapshotDigest: g }
  }
  s.trustViews = { star: { [d]: view }, groupStar: { [g]: [] } }
  const { sweeps } = tm()
  const t0 = performance.now()
  assert.deepEqual(sweeps['trust.star'].pending(s, T0), [])
  assert.deepEqual(sweeps['trust.groupStar'].pending(s, T0), [])
  assert.ok(performance.now() - t0 < 500, 'steady state: digests compared, views not re-serialized per recipient')
  s.relationships['r-x00007'].tuples[0].starOut.snapshotDigest = 'stale'
  assert.deepEqual(sweeps['trust.star'].pending(s, T0), [`star|r-x00007|pair/x00007|${d}`])
})

// ── concurrency and expiry at the receiver (review 4b, Codex §8) ──────

/** `s.store` wraps `store`; `s.hook`, set by the test, runs once before the next commit. */
const casStore = (store, s) => {
  s.hook = null
  s.store = { read: () => store.read(), async commit (v, x) { if (s.hook) { const h = s.hook; s.hook = null; await h() } return store.commit(v, x) } }
  return s
}

test('star reception: two chunks of one salt in sequence with a CAS conflict before the second commit — it re-runs on the new state and completes; the other write survives', async () => {
  const cas = {}
  const { A, B } = await pairAB(0x95, 0x96, { holder: { B: (p) => { casStore(p.store, cas); return mkHolder({ store: cas.store, keys: p.keys }) } } })
  assert.equal((await B.holder.receive((await starDoc(A, B, { salt: '2', seq: '1', last: false })).envelope, T0)).disposition, 'unique')
  cas.hook = () => edit(B, (s) => { s.profile = { body: { name: 'Bea' }, revision: '1' } })
  const r = await B.holder.receive((await starDoc(A, B, { salt: '2', seq: '2', last: true })).envelope, T0 + 1)
  assert.deepEqual(r.events.map((e) => [e.type, e.salt]), [['star.accepted', '2']])
  const s = await state(B)
  assert.equal(s.profile.revision, '1', 'the other writer\'s commit survives')
  assert.deepEqual([tupleOf(s, 'r-A').starIn.hwm, tupleOf(s, 'r-A').starIn.assembly], ['2', null])
})

test('star reception: the tuple deactivated between preparation and commit — the re-run refuses the chunk (5360), no assembly opens', async () => {
  const cas = {}
  const { A, B } = await pairAB(0x97, 0x98, { holder: { B: (p) => { casStore(p.store, cas); return mkHolder({ store: cas.store, keys: p.keys }) } } })
  cas.hook = () => edit(B, (s) => { s.relationships['r-A'].tuples[0].deactivated = true })
  const doc = await starDoc(A, B, { salt: '1', seq: '1', last: false })
  // the re-run's tuple binding (6240) refuses it before the star's own 5360
  assert.deepEqual(failedAt(await B.holder.receive(doc.envelope, T0)), ['failed', 8, 'RLTP-TRU-6240'])
  const s = await state(B)
  assert.equal(tupleOf(s, 'r-A').starIn.assembly, null)
  assert.equal(Object.hasOwn(s.effects, doc.digest), false)
})

test('star reception: the cache entry of a held chunk expires while its assembly is open — the redelivery is a repeat (5250), acked again, the assembly unchanged', async () => {
  const { A, B } = await pairAB(0x99, 0x9a)
  const c1 = await starDoc(A, B, { salt: '1', seq: '1', last: false })
  assert.equal((await B.holder.receive(c1.envelope, T0)).disposition, 'unique')
  const later = T0 + 91 * 86_400_000
  await B.holder.tick(later)
  assert.equal(Object.hasOwn((await state(B)).effects, c1.digest), false, 'the cache entry expired')
  const again = await B.holder.receive(c1.envelope, later)
  assert.equal(again.disposition, 'unique')
  assert.deepEqual(again.outbound.map((o) => o.type), [ACK])
  assert.deepEqual(Object.keys(tupleOf(await state(B), 'r-A').starIn.assembly.chunks), ['1'])
  const done = await B.holder.receive((await starDoc(A, B, { salt: '1', seq: '2', last: true })).envelope, later)
  assert.deepEqual(done.events.map((e) => e.type), ['star.accepted'])
})
