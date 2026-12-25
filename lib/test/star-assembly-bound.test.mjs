#!/usr/bin/env node
// star-assembly-bound — what ONE counterpart can make a holder store through the chunks of a star it never
// completes (trust/star.ts, STAR_ASSEMBLY_BYTES; Trust 5365, 5366). A sender needs a relationship and nothing
// more: the MAC under the pair key. Held here: the open assembly stays within its bytes whatever is sent, a chunk
// over the limit adds no byte, honest stars up to 10 000 contacts are received whole, and an assembly a state of
// an earlier version holds above the limit is let go. The resource limit itself, on a small number, is in
// trust-star.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import { createHolder } from '../dist/index.js'
import { decodeState, encodeState, stateViolations } from '../dist/internal.js'
import { ASSEMBLY_LIMIT, STAR_ASSEMBLY_BYTES, STAR_HELD_BYTES, assemblyStep } from '../dist/trust/star.js'
import { STAR_CHUNK } from '../dist/star.js'
import { T0 } from './pair-fixture.mjs'
import { STAR, tid, person, network, state, tupleOf, edit, starDoc } from './star-fixture.mjs'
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

async function whole (n, opts) {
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
  assert.deepEqual([inn.accepted?.blinded.length, inn.assembly, inn.lowerBound], [n, null, '0'])
  assert.equal(acks.length, stars.length, 'every chunk is acknowledged')
  // (each ack is a commit of the sender's whole state: with 10 000 contacts that is most of the run, and says no more)
  if (n > 3_000) return
  await net.deliver(acks, when)
  const out = tupleOf(await state(A), 'r-B').starOut
  assert.deepEqual([out.hwm, out.snapshot?.length, Object.keys(out.inflight).length], ['1', n, 0], 'the sender holds it as delivered')
}

for (const n of [300, 1_000, 10_000]) {
  test(`star bound: the star of a sender with ${n} contacts is received whole and acknowledged`, { timeout: 480_000 }, () => whole(n))
}
for (const [who, lib] of [['a sender on 0.51.0 to this library', { A: PUBLISHED }], ['this library to a receiver on 0.51.0', { B: PUBLISHED }]]) {
  test(`star bound: ${who} — a star of three chunks is received whole and acknowledged`, { timeout: 120_000 }, () => whole(3_000, { lib }))
}

// ── a state written under the limit before ─────────────────────────────

/** B holding an open assembly of `n` full chunks under salt 5 (seqs 2 to n + 1: the first is missing), as an
 *  earlier version stored it, read back through the codec and opened by a fresh holder. */
async function overfull (n) {
  const p = await pair()
  await edit(p.B, (s) => {
    const chunks = {}
    for (let seq = 2; seq <= n + 1; seq++) chunks[seq] = { digest: 'u' + String(seq).padStart(46, 'A'), threadId: tid('t-5'), body: { type: 'star@2', salt: '5', seq: String(seq), last: false, blinded: values(STAR_CHUNK) } }
    tupleOf(s, 'r-A').starIn.assembly = { salt: '5', chunks }
  })
  const s = decodeState(encodeState(await state(p.B)))
  assert.equal(Object.keys(tupleOf(s, 'r-A').starIn.assembly.chunks).length, n, 'the codec takes it')
  p.B.holder = await createHolder({ store: p.B.store, keys: p.B.keys, invariants: true })
  assert.ok(bytesOf(await p.row()) > STAR_ASSEMBLY_BYTES)
  return p
}
const LET_GO = [null, '5', '0']
const scope = (i) => [i.assembly, i.lowerBound, i.hwm]

for (const [what, o] of [['a chunk within the limit that was missing', { seq: '1' }], ['a chunk above the limit', { seq: '40' }], ['the last chunk', { seq: '32', last: true }]]) {
  test(`star bound: a stored assembly above the limit, then ${what} of its delivery — it is discarded as at the limit (5365), and the delivery is closed (5366)`, async () => {
    const { send, row, starIn } = await overfull(30)
    const c = { salt: '5', last: false, threadId: tid('t-5'), ...o }
    assert.deepEqual(at((await send(c)).r), OVER)
    assert.deepEqual(scope(await starIn()), LET_GO)
    assert.ok(bytesOf(await row()) < ROW_REST)
    assert.equal((await send({ ...c, seq: '1' })).r.ref, 'RLTP-TRU-5366')
    assert.equal((await send({ salt: '6', threadId: tid('t-6') })).r.disposition, 'unique', 'the next star is taken')
  })
}

test('star bound: a stored assembly above the limit whose sender sends nothing more — an act and a resume run with it, a chunk with a wrong MAC discards nothing, a higher salt displaces it, and the next tick lets it go with its salt as the lower bound', async () => {
  const p = await overfull(30)
  assert.equal((await p.B.holder.act('trust.set', { contactId: 'A', on: false }, T0, { actId: 'off' })).ok, true)
  await p.B.holder.resume(T0)
  assert.equal((await p.send({ salt: '5', seq: '1', last: false, threadId: tid('t-5'), mac: 'u' + 'A'.repeat(43) })).r.ref, 'RLTP-TRU-5080')
  assert.equal((await p.starIn()).assembly.salt, '5')
  await p.B.holder.tick(T0)
  assert.deepEqual(scope(await p.starIn()), LET_GO)
  assert.ok(bytesOf(await p.row()) < ROW_REST)
  assert.equal((await p.send({ salt: '5', seq: '1', last: false, threadId: tid('t-5') })).r.ref, 'RLTP-TRU-5366')
  const q = await overfull(30)
  assert.equal((await q.send({ salt: '6', seq: '1', last: false, threadId: tid('t-6') })).r.disposition, 'unique')
  assert.deepEqual([(await q.starIn()).assembly.salt, Object.keys((await q.starIn()).assembly.chunks)], ['6', ['1']])
})

test('star bound: tick leaves an open assembly within the limit as it is', async () => {
  const { B, send, starIn } = await pair()
  await send({ seq: String(LIMIT), last: false, blinded: values(3) })
  await B.holder.tick(T0)
  assert.deepEqual(Object.keys((await starIn()).assembly.chunks), [String(LIMIT)])
})
