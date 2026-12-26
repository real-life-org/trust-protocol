#!/usr/bin/env node
// star-assembly-bound — what ONE counterpart can make a holder store through the chunks of a star it never
// completes (trust/star.ts, STAR_ASSEMBLY_BYTES; Trust 5365, 5366). A sender needs a relationship and nothing
// more: the MAC under the pair key. Held here: the open assembly stays within its bytes whatever is sent, a chunk
// over the limit adds no byte, honest stars up to 10 000 contacts are received whole, and star data a state of
// an earlier version holds over the bound, open or accepted, is let go. The resource limit itself, on a small number, is in
// trust-star.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import { createHolder } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { decodeState, encodeState, stateViolations, transitionViolations } from '../dist/internal.js'
import { ASSEMBLY_LIMIT, STAR_ASSEMBLY_BYTES, STAR_HELD_BYTES, assemblyStep } from '../dist/trust/star.js'
import { STAR_CHUNK, STAR_STEP, buildStarChunks, starKeyOf } from '../dist/star.js'
import { T0 } from './pair-fixture.mjs'
import { STAR, MAPPING, tid, person, network, state, tupleOf, edit, sharedOf, starDoc } from './star-fixture.mjs'
import { bytesOf, issued } from './star-assembly-fixture.mjs'

const LIMIT = ASSEMBLY_LIMIT.star
const PUBLISHED = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder }
/** what the row holds beside the star: the tuple, its other scopes, a mapping none of these runs sends */
const ROW_REST = 4_096

let drawn = 0
/** n values of the form of a blinded entry, ascending, none ever drawn before */
const values = (n) => Array.from({ length: n }, () => 'u' + createHash('sha256').update(`v${drawn++}`).digest('base64url')).sort()

let fill = 0x20
async function pair () {
  const A = await person('A', fill++), B = await person('B', fill++)
  await network([A, B], [[A, B]])
  const send = async (o) => {
    const d = await starDoc(A, B, { blinded: [], ...o })
    return { d, r: await B.holder.receive(d.envelope, T0) }
  }
  const row = async () => (await state(B)).relationships['r-A']
  return { A, B, send, row, starIn: async () => tupleOf(await state(B), 'r-A').starIn }
}
const at = (r) => [r.disposition, r.reason, r.ref]
const OVER = ['discarded', 'resource-limit', 'RLTP-TRU-5365']

/** the same numbers in every run */
const random = (seed) => { let x = seed; return (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % n } }

test('star bound: the chunk limit follows from the bytes — the largest chunk a sender can have held takes no more than STAR_HELD_BYTES, and an assembly of the limit with the longest salt stays within STAR_ASSEMBLY_BYTES; twice the star of 10 000 contacts fits', () => {
  const salt = '9'.repeat(18), digest = 'u' + 'A'.repeat(46), threadId = tid('t')
  let open = null
  const sizes = [bytesOf({ salt, chunks: {} })]
  for (let seq = 1; seq <= LIMIT; seq++) {
    const step = assemblyStep(open, salt, { type: 'star@2', salt, seq: String(seq), last: false, blinded: values(STAR_CHUNK) }, threadId, digest, LIMIT)
    assert.equal(step.kind, 'hold')
    open = step.assembly
    sizes.push(bytesOf(open))
  }
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] - sizes[i - 1] <= STAR_HELD_BYTES, `chunk ${i} takes ${sizes[i] - sizes[i - 1]} bytes`)
  assert.ok(sizes.at(-1) <= STAR_ASSEMBLY_BYTES, `${sizes.at(-1)} bytes held`)
  assert.ok(LIMIT >= 2 * Math.ceil(10_000 / STAR_CHUNK))
})

test('star bound: a counterpart that sends full chunks and never the last one — every chunk up to the limit is taken, the next one discards the assembly and adds no byte, and nothing sent under that salt afterwards is taken or stored (5365, 5366)', async () => {
  const { B, send, row, starIn } = await pair()
  const before = bytesOf(await row())
  let most = 0
  const sent = []
  for (let seq = 1; seq <= LIMIT; seq++) {
    const { d, r } = await send({ seq: String(seq), last: false, blinded: values(STAR_CHUNK) })
    assert.equal(r.disposition, 'unique')
    sent.push(d)
    most = Math.max(most, bytesOf(await row()))
    assert.ok(most <= STAR_ASSEMBLY_BYTES + ROW_REST, `the row takes ${most} bytes after ${seq} chunks`)
  }
  assert.ok(most > STAR_ASSEMBLY_BYTES * 0.9, 'the attack fills what the bound leaves it')
  const over = await send({ seq: String(LIMIT + 1), last: false, blinded: values(STAR_CHUNK) })
  assert.deepEqual(over.r, { disposition: 'discarded', digest: over.d.digest, type: STAR, reason: 'resource-limit', ref: 'RLTP-TRU-5365' }, 'no ack, no event, nothing else')
  assert.equal(Object.hasOwn((await state(B)).effects, over.d.digest), false)
  assert.deepEqual([(await starIn()).assembly, (await starIn()).lowerBound, (await starIn()).hwm], [null, '1', '0'])
  assert.ok(bytesOf(await row()) <= before, 'the row is what it was before the first chunk')
  // after the refusal: the same chunk again, a fresh one, the last one, and one already acknowledged
  const settled = bytesOf(await row())
  assert.deepEqual([(await B.holder.receive(over.d.envelope, T0)).ref, (await send({ seq: '1', last: false, blinded: values(9) })).r.ref, (await send({ seq: String(LIMIT), last: true })).r.ref], ['RLTP-TRU-5366', 'RLTP-TRU-5366', 'RLTP-TRU-5366'])
  assert.equal((await B.holder.receive(sent[0].envelope, T0)).disposition, 'duplicate-known')
  assert.equal(bytesOf(await row()), settled)
  // and a higher salt starts anew, from nothing
  assert.equal((await send({ salt: '2', seq: '1', last: true, threadId: tid('t-2') })).r.events[0].type, 'star.accepted')
})

test('star bound: the behaviour at the limit is the one of the limit before it — the same steps through this library and through 0.51.0, whose limit is 1 024 chunks, answer the same at each one\'s own limit', async () => {
  const run = async (lib, limit) => {
    const A = await person('A', 0x61), B = await person('B', 0x62)
    await network([A, B], [[A, B]], { lib: { B: lib } })
    const out = []
    for (const o of [{ seq: '1', last: false }, { seq: String(limit), last: false }, { seq: String(limit + 1), last: true }, { seq: '2', last: false }, { seq: String(limit + 1), last: true }, { salt: '2', seq: '1', last: true, threadId: tid('t-2') }]) {
      const r = await B.holder.receive((await starDoc(A, B, { blinded: [], ...o })).envelope, T0)
      const { assembly, ...scope } = tupleOf(await state(B), 'r-A').starIn
      out.push({ disposition: r.disposition, reason: r.reason ?? null, ref: r.ref ?? null, stage: r.stage ?? null, acks: r.outbound?.length ?? 0, events: r.events?.map((e) => e.type) ?? [], held: assembly === null ? null : Object.keys(assembly.chunks).length, ...scope })
    }
    return out
  }
  const now = await run(undefined, LIMIT), then = await run(PUBLISHED, 1024)
  assert.deepEqual(now, then)
  assert.deepEqual(now.map((x) => x.ref ?? x.disposition), ['unique', 'unique', 'RLTP-TRU-5365', 'RLTP-TRU-5366', 'RLTP-TRU-5366', 'unique'])
})

test('star bound: chunks of any size, in any order, again, beyond the limit, of several salts at once and after a refusal — the open assembly never passes its bytes, a chunk that is not taken never makes the row larger, and the rules of the state hold', { timeout: 240_000 }, async () => {
  let taken = 0, refused = 0, most = 0, full = 0
  for (let seed = 1; seed <= 6; seed++) {
    const { B, send, row, starIn } = await pair()
    const pick = random(seed), old = []
    let size = bytesOf(await row()), salt = 1, closed = 0, seqs = []
    // the salts end at 9, so that a lower bound written is as long as the one before it
    while (salt < 9) {
      let r
      const dice = pick(100)
      if (old.length && dice < 10) r = await B.holder.receive(old[pick(old.length)].envelope, T0)
      else {
        if (!seqs.length) for (let i = 1; i <= LIMIT; i++) seqs.splice(pick(seqs.length + 1), 0, i)
        // mostly a seq not sent yet, in a drawn order; else one of any, one above the limit, or another salt
        const seq = dice < 94 - 2 * seed ? seqs.pop() : dice < 97 ? 1 + pick(LIMIT) : LIMIT + 1 + pick(5_000)
        const under = String(dice === 99 ? salt + 1 : dice === 98 && salt > 1 ? salt - 1 : salt)
        const s = await send({ salt: under, seq: String(seq), last: false, blinded: values([0, 1, 300, STAR_CHUNK, STAR_CHUNK, STAR_CHUNK][pick(6)]), threadId: tid('t-' + under) })
        old.push(s.d)
        r = s.r
      }
      const after = bytesOf(await row()), a = (await starIn()).assembly
      if (r.disposition === 'unique') taken++
      else { refused++; assert.ok(after <= size, `${seed}: ${at(r)} made the row larger by ${after - size} bytes`) }
      if (a !== null) {
        assert.ok(bytesOf(a) <= STAR_ASSEMBLY_BYTES)
        if (Object.keys(a.chunks).length > LIMIT / 2) full++
        salt = Math.max(salt, Number(a.salt))
      } else if (++closed % 4 === 0) { salt++; seqs = [] }   // a few more under the salt just closed, then the next
      assert.ok(after <= STAR_ASSEMBLY_BYTES + ROW_REST)
      most = Math.max(most, after)
      size = after
    }
    assert.deepEqual(stateViolations(await state(B)), [])
  }
  assert.ok(taken > 100 && refused > 100 && full > 20 && most > STAR_ASSEMBLY_BYTES / 2, `the runs reach both sides: ${taken} taken, ${refused} not, ${full} with more than half the chunks open, ${most} bytes at most`)
})

test('star bound: a completed star of the limit and an open assembly beside it — the row holds one of each and no more, however many are completed (5140, 5330)', async () => {
  const { send, row, starIn } = await pair()
  for (const salt of ['1', '2']) {
    const all = values(LIMIT * STAR_CHUNK)
    for (let i = 0; i < LIMIT; i++) {
      const { r } = await send({ salt, seq: String(i + 1), last: i === LIMIT - 1, blinded: all.slice(i * STAR_CHUNK, (i + 1) * STAR_CHUNK), threadId: tid('t-' + salt) })
      assert.equal(r.disposition, 'unique')
      assert.ok(bytesOf(await row()) <= 2 * STAR_ASSEMBLY_BYTES + ROW_REST)
    }
    const inn = await starIn()
    assert.deepEqual([inn.accepted.salt, inn.accepted.blinded.length, inn.assembly], [salt, LIMIT * STAR_CHUNK, null], 'a star of the limit is received whole')
    assert.ok(bytesOf(await row()) <= STAR_ASSEMBLY_BYTES + ROW_REST, 'the accepted star of before is replaced')
  }
})

// ── honest senders ─────────────────────────────────────────────────────

/** the entries of the star of n contacts */
const padded = (n) => Math.max(1, Math.ceil(n / STAR_STEP)) * STAR_STEP

async function whole (n, opts, entries = padded(n)) {
  const { A, B, net, stars, starIn, when } = await issued(n, opts)
  assert.equal(stars.length, Math.ceil(n / STAR_CHUNK))
  // the last chunk first: the order in which the most is held open
  const acks = []
  for (const o of [...stars].reverse()) {
    const r = await B.holder.receive(o.envelope, when)
    assert.equal(r.disposition, 'unique')
    acks.push(...r.outbound)
  }
  const inn = await starIn()
  assert.deepEqual([inn.accepted?.blinded.length, inn.assembly, inn.lowerBound], [entries, null, '0'])
  assert.equal(acks.length, stars.length, 'every chunk is acknowledged')
  // (each ack is a commit of the sender's whole state: with 10 000 contacts that is most of the run, and says no more)
  if (n > 3_000) return
  await net.deliver(acks, when)
  // (0.51.0 keeps the view at the sender side, this library under its digest)
  const sender = await state(A), out = tupleOf(sender, 'r-B').starOut, view = out.snapshot ?? sender.trustViews.star[out.snapshotDigest]
  assert.deepEqual([out.hwm, view?.length, Object.keys(out.inflight).length], ['1', n, 0], 'the sender holds it as delivered')
}

for (const n of [300, 1_000, 10_000]) {
  test(`star bound: the star of a sender with ${n} contacts is received whole and acknowledged`, { timeout: 480_000 }, () => whole(n))
}
// (0.51.0 does not pad)
for (const [who, lib, entries] of [['a sender on 0.51.0 to this library', { A: PUBLISHED }, 3_000], ['this library to a receiver on 0.51.0', { B: PUBLISHED }, padded(3_000)]]) {
  test(`star bound: ${who} — a star of three chunks is received whole and acknowledged`, { timeout: 120_000 }, () => whole(3_000, { lib }, entries))
}

test('star bound: the padding moves nobody over the limit — the limit is a multiple of the step; a star of as many contacts as it carries, and one the padding fills up to it, are 21 chunks and received whole; one contact more is 22 chunks, and the star accepted before stays', { timeout: 240_000 }, async () => {
  const most = LIMIT * STAR_CHUNK
  assert.deepEqual([LIMIT, most, most % STAR_STEP], [21, 21_504, 0])
  const { A, B, send, starIn } = await pair()
  const anchors = Array.from({ length: most + 1 }, (_, i) => 'did:key:z' + i)
  let p = 0
  const pad = () => createHash('sha256').update(`pad${p++}`).digest()
  const star = async (salt, n) => {
    const k = await starKeyOf(await sharedOf(A, B), A.pairs.B.anchor, B.pairs.A.anchor, salt)
    const chunks = await buildStarChunks(k, salt, anchors.slice(0, n), pad), answers = []
    for (const { body } of chunks) answers.push((await send({ ...body, threadId: tid('t-' + salt) })).r)
    return answers
  }
  let salt = 0
  for (const n of [most - STAR_STEP + 1, most]) {
    const answers = await star(String(++salt), n)
    assert.deepEqual([answers.length, answers.filter((r) => r.disposition === 'unique').length], [LIMIT, LIMIT], `${n} contacts`)
    const inn = await starIn()
    assert.deepEqual([inn.hwm, inn.accepted.blinded.length, inn.assembly], [String(salt), most, null], `${n} contacts`)
  }
  const answers = await star('3', most + 1)
  assert.equal(answers.length, LIMIT + 1)
  assert.deepEqual(at(answers.at(-1)), OVER)
  const inn = await starIn()
  assert.deepEqual([inn.hwm, inn.accepted.salt, inn.accepted.blinded.length, inn.assembly, inn.lowerBound], ['2', '2', most, null, '3'])
})

// ── a state written under the limit before ─────────────────────────────

const HOUR = 3_600_000
const trusts = (p, contactId) => p.holder.act('trust.set', { contactId, on: true }, T0, { actId: `trusts-${contactId}` })
/** B's state of an earlier version, read back through the codec and opened by a fresh holder: under salt 5 an open
 *  assembly of `open` full chunks (seqs 2 on: the first is missing), under salt 4 an accepted star of `accepted`
 *  full chunks that hit the contact C. */
async function earlier ({ open = 0, accepted = 0 }) {
  const A = await person('A', fill++), B = await person('B', fill++), C = await person('C', fill++)
  await network([A, B, C], [[A, B], [B, C]])
  await edit(B, (s) => {
    const inn = tupleOf(s, 'r-A').starIn
    if (accepted) Object.assign(inn, { hwm: '4', accepted: { salt: '4', blinded: values(accepted * STAR_CHUNK), matches: ['C'] } })
    if (!open) return
    const chunks = {}
    for (let seq = 2; seq <= open + 1; seq++) chunks[seq] = { digest: 'u' + String(seq).padStart(46, 'A'), threadId: tid('t-5'), body: { type: 'star@2', salt: '5', seq: String(seq), last: false, blinded: values(STAR_CHUNK) } }
    inn.assembly = { salt: '5', chunks }
  })
  assert.equal(encodeState(decodeState(encodeState(await state(B)))), encodeState(await state(B)), 'the codec takes it')
  B.holder = await createHolder({ store: B.store, keys: B.keys, invariants: true })
  const row = async () => (await state(B)).relationships['r-A']
  const doc = (o) => starDoc(A, B, { salt: '5', last: false, blinded: [], threadId: tid('t-' + (o.salt ?? '5')), ...o })
  return {
    A, B, row, doc,
    send: async (o) => B.holder.receive((await doc(o)).envelope, T0),
    starIn: async () => tupleOf(await state(B), 'r-A').starIn,
    shared: async () => (await B.holder.contact('A')).sharedContacts,
  }
}
/** the scope: the salt of the open assembly, the lower bound, the completed salt, the entries accepted */
const scope = (i) => [i.assembly?.salt ?? null, i.lowerBound, i.hwm, i.accepted?.blinded.length ?? null]
const FULL = LIMIT * STAR_CHUNK

// each but the one above the limit would be answered otherwise if the chunk alone were looked at: held, 5290, 5260
for (const [what, o] of [
  ['the chunk that was missing', { seq: '1' }],
  ['a last chunk below what is held', { seq: '1', last: true }],
  ['other bytes for a seq held', { seq: '3' }],
  ['a chunk above the limit', { seq: '40' }],
]) {
  test(`star bound: a stored assembly of 30 chunks, then ${what} — the delivery is discarded as at the limit (5365) and closed (5366)`, async () => {
    const p = await earlier({ open: 30 })
    assert.deepEqual(at(await p.send(o)), OVER)
    assert.deepEqual(scope(await p.starIn()), [null, '5', '0', null])
    assert.ok(bytesOf(await p.row()) < ROW_REST)
    assert.equal((await p.send({ seq: '1' })).ref, 'RLTP-TRU-5366')
    assert.equal((await p.send({ salt: '6', seq: '1' })).disposition, 'unique', 'the next star is taken')
  })
}

test('star bound: a stored assembly of 30 chunks, then one of them again whose acknowledgement is no longer cached — discarded as at the limit, not acknowledged as a repeat (5365 before 5250)', async () => {
  const p = await earlier({ open: 30 })
  const d = await p.doc({ seq: '3' })
  await edit(p.B, (s) => { tupleOf(s, 'r-A').starIn.assembly.chunks['3'].digest = d.digest })
  assert.deepEqual(at(await p.B.holder.receive(d.envelope, T0)), OVER)
  assert.deepEqual(scope(await p.starIn()), [null, '5', '0', null])
})

test('star bound: over the store of one value, which carries any size, an act and a resume run beside a stored assembly of 30 chunks; a wrong MAC discards nothing, a higher salt displaces it, and a tick lets it go', async () => {
  const p = await earlier({ open: 30 })
  assert.equal((await p.B.holder.act('trust.set', { contactId: 'A', on: false }, T0, { actId: 'off' })).ok, true)
  await p.B.holder.resume(T0)
  assert.equal((await p.send({ seq: '1', mac: 'u' + 'A'.repeat(43) })).ref, 'RLTP-TRU-5080')
  assert.equal((await p.starIn()).assembly.salt, '5')
  await p.B.holder.tick(T0)
  assert.deepEqual(scope(await p.starIn()), [null, '5', '0', null])
  assert.ok(bytesOf(await p.row()) < ROW_REST)
  assert.equal((await p.send({ seq: '1' })).ref, 'RLTP-TRU-5366')
  const q = await earlier({ open: 30 })
  assert.equal((await q.send({ salt: '6', seq: '1' })).disposition, 'unique')
  assert.deepEqual([(await q.starIn()).assembly.salt, Object.keys((await q.starIn()).assembly.chunks)], ['6', ['1']])
})

test('star bound: a stored accepted star over the bound — a tick lets it go with its matches: the commit is announced to the subscriber, whose next read of the view states no shared contacts; its salt and the ones below stay taken (5150), and the next star within the limit is accepted', async () => {
  const p = await earlier({ accepted: 30 })
  assert.deepEqual(await p.shared(), ['C'])
  const before = await p.B.holder.contact('A'), told = []
  p.B.holder.subscribe((c) => { told.push(c) })
  const r = await p.B.holder.tick(T0)
  assert.deepEqual([r.ok, r.outbound, r.events], [true, [], []])
  const view = await p.B.holder.contact('A')
  assert.deepEqual(told, [{ commitSeq: view.commitSeq, events: [] }], 'the host is told of the commit the view is read at')
  assert.ok(BigInt(view.commitSeq) > BigInt(before.commitSeq))
  assert.deepEqual(scope(await p.starIn()), [null, '0', '4', null])
  assert.ok(bytesOf(await p.row()) < ROW_REST)
  assert.equal(await p.shared(), undefined, 'as before any star')
  assert.deepEqual(await (await createHolder({ store: p.B.store, keys: p.B.keys })).contact('A').then((c) => c.sharedContacts), undefined, 'and after a restart')
  for (const salt of ['4', '3', '1']) for (const seq of ['1', '30']) assert.equal((await p.send({ salt, seq })).ref, 'RLTP-TRU-5150')
  assert.deepEqual((await p.send({ salt: '5', seq: '1', last: true })).events.map((e) => [e.type, e.salt]), [['star.accepted', '5']])
  assert.deepEqual(await p.shared(), [])
})

test('star bound: a completed salt with no accepted star — the rules of the state and of the commit permit it, and what reads accepted stars runs on it: a mapping that arrives (the re-match), a contact removed (its matches)', async () => {
  const p = await earlier({ accepted: 30 })
  const before = await state(p.B)
  await p.B.holder.tick(T0)
  const after = await state(p.B)
  assert.deepEqual([stateViolations(after), transitionViolations(before, after, { kind: 'tick' })], [[], []])
  // (the rule reads what is there: an accepted star of another salt than the completed one is still refused)
  const wrong = structuredClone(after)
  tupleOf(wrong, 'r-A').starIn.accepted = { salt: '3', blinded: [], matches: [] }
  assert.deepEqual(stateViolations(wrong).map((v) => v.invariant), ['assembly'])
  // the anchor mapping of A arrives: every accepted star is matched against it, this tuple has none
  await trusts(p.A, 'B')
  for (const o of (await p.A.holder.resume(T0)).outbound) if (o.type === MAPPING) assert.equal((await p.B.holder.receive(o.envelope, T0)).disposition, 'unique')
  assert.equal((await state(p.B)).contacts.A.status, 'admitted')
  assert.deepEqual(scope(await p.starIn()), [null, '0', '4', null])
  assert.equal((await p.B.holder.depart('C', { when: T0, actId: 'gone' })).ok, true)
  assert.equal(await p.shared(), undefined)
})

test('star bound: a contact with two heads, one with an accepted star over the bound — the view keeps the shared contacts of the other head', async () => {
  const p = await earlier({ accepted: 30 })
  await edit(p.B, (s) => {
    // a second relationship of the contact A, whose star hit another entry
    const r = structuredClone(s.relationships['r-A']), t = r.tuples[0]
    Object.assign(t, { ownPairLabel: 'pair/two', rkid: 'z6LSowntwo', counterpartAnchor: 'did:key:ztwo', counterpartKeyAgreement: 'z6LStwo' })
    t.starIn.accepted = { salt: '4', blinded: values(3), matches: ['A2'] }
    Object.assign(r, { id: 'r-A2', activeHead: 'pair/two' })
    s.relationships['r-A2'] = r
    s.contacts.A.relIds.push('r-A2')
    s.contacts.A2 = { ...structuredClone(s.contacts.C), id: 'A2', relIds: [] }
  })
  assert.deepEqual(await p.shared(), ['A2', 'C'])
  await createHolder({ store: p.B.store, keys: p.B.keys }).then((h) => h.tick(T0))
  assert.deepEqual(await p.shared(), ['A2'])
})

test('star bound: a stored accepted star over the bound leaves with the next chunk that changes the scope too — one held, one discarded; a refused one changes nothing', async () => {
  const p = await earlier({ accepted: 30 })
  assert.equal((await p.send({ seq: '1', mac: 'u' + 'A'.repeat(43) })).ref, 'RLTP-TRU-5080')
  assert.deepEqual(scope(await p.starIn()), [null, '0', '4', 30 * STAR_CHUNK])
  assert.equal((await p.send({ seq: '1' })).disposition, 'unique')
  assert.deepEqual(scope(await p.starIn()), ['5', '0', '4', null])
  const q = await earlier({ accepted: 30 })
  assert.deepEqual(at(await q.send({ seq: String(LIMIT + 1) })), OVER)
  assert.deepEqual(scope(await q.starIn()), [null, '5', '4', null])
})

test('star bound: 60 chunks accepted and 30 open — one tick clears both, on every tuple of the relationship, and leaves the other relationships as they are', async () => {
  const p = await earlier({ accepted: 60, open: 30 })
  await edit(p.B, (s) => {
    const rel = s.relationships['r-A'], old = structuredClone(rel.tuples[0])
    Object.assign(old, { ownPairLabel: 'pair/old', rkid: 'z6LSold', counterpartAnchor: 'did:key:zold', counterpartKeyAgreement: 'z6LSoldpeer', deactivated: true, starIn: { hwm: '9', lowerBound: '0', assembly: null, accepted: { salt: '9', blinded: values(FULL + 1), matches: [] } } })
    rel.tuples.unshift(old)
    Object.assign(tupleOf(s, 'r-C').starIn, { hwm: '1', accepted: { salt: '1', blinded: values(FULL), matches: [] } })
  })
  p.B.holder = await createHolder({ store: p.B.store, keys: p.B.keys })
  await p.B.holder.tick(T0)
  assert.deepEqual((await p.row()).tuples.map((t) => scope(t.starIn)), [[null, '0', '9', null], [null, '5', '4', null]])
  assert.ok(bytesOf(await p.row()) < 2 * ROW_REST)
  assert.deepEqual(scope(tupleOf(await state(p.B), 'r-C').starIn), [null, '0', '1', FULL], 'a star of exactly the limit stays')
})

test('star bound: while star data over the bound is held, resume names a time a second after its own — a host that follows the timer ticks, and then nothing is named for it', async () => {
  for (const what of [{ open: 30 }, { accepted: 30 }]) {
    const p = await earlier(what)
    // nothing to send, so that no retry is due before it
    await edit(p.B, (s) => { for (const c of Object.values(s.contacts)) Object.assign(c.settings, { star: 'off', groupStar: 'off' }) })
    let due
    for (const when of [T0, T0 + 1, T0 + 5 * HOUR + 7]) {
      const res = await p.B.holder.resume(when)
      due = res.nextDueAt
      assert.deepEqual([res.outbound.length, due - when], [0, 1000])
    }
    await p.B.holder.tick(due)
    assert.equal(scope(await p.starIn())[what.open ? 0 : 3], null)
    assert.notEqual((await p.B.holder.resume(due)).nextDueAt, due + 1000, 'it is not named again')
  }
})

test('star bound: a restart after every chunk of an assembly within the limit, in a drawn order, a tick between — the star of the limit is received whole', { timeout: 240_000 }, async () => {
  for (const seed of [1, 2]) {
    const { B, send, starIn } = await pair()
    const pick = random(seed), all = values(LIMIT * 50), order = []
    for (let i = 1; i <= LIMIT; i++) order.splice(pick(order.length + 1), 0, i)
    for (const [n, seq] of order.entries()) {
      const { r } = await send({ seq: String(seq), last: seq === LIMIT, blinded: all.slice((seq - 1) * 50, seq * 50) })
      assert.equal(r.disposition, 'unique')
      assert.deepEqual(r.events.map((e) => e.type), n === LIMIT - 1 ? ['star.accepted'] : [])
      const again = new InMemoryStore()
      await again.commit(null, decodeState(encodeState(await state(B))))
      B.store = again
      B.holder = await createHolder({ store: again, keys: B.keys, invariants: true })
      await B.holder.tick(T0 + n)
    }
    assert.deepEqual([(await starIn()).assembly, (await starIn()).accepted.blinded.length], [null, LIMIT * 50])
  }
})

test('star bound: tick leaves an open assembly within the limit as it is', async () => {
  const { B, send, starIn } = await pair()
  await send({ seq: String(LIMIT), last: false, blinded: values(3) })
  await B.holder.tick(T0)
  assert.deepEqual(Object.keys((await starIn()).assembly.chunks), [String(LIMIT)])
})
