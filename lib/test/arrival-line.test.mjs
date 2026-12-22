#!/usr/bin/env node
// The line a document arrived on (engine `receive`'s `via`, StoredAck.via and
// .due, TransportEntry.via; trust-protocol#271, step 4c).
//
// The promise: an acknowledgement and every answer to a duplicate name, in
// what the holder hands out and keeps for transport, the line their
// document arrived on, where the app named one at reception. That holds
// across a restart, since it is kept in the commit of the reception. With
// the original on line A and a duplicate on line B the acknowledgement
// names A and the duplicate's answer names B, also while both are open; a
// report about the one changes nothing of the other. The value is the
// app's: the library keeps it and hands it back, and it is never on the wire.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder } from '../dist/index.js'
import { ANSWERS_DUE_MAX } from '../dist/engine.js'
import { pair, read, noteModule, T0, ACK } from './pair-fixture.mjs'

const A = { domain: 'r-first', nonce: 'nonce-a' }, B = { domain: 'r-second', nonce: 'nonce-b' }, C = { domain: 'r-third', nonce: 'nonce-c' }
const line = (i) => ({ domain: `r-${i}`, nonce: `n-${i}` })
const reopen = (store, keys) => createHolder({ store, keys }, { modules: [noteModule()] })

/** A sent a note; the envelope, and B over its store. */
async function sent () {
  const p = await pair()
  const out = (await p.holderA.act('note.send', {}, T0)).outbound[0]
  return { ...p, out }
}
const ackOf = async (store) => Object.values((await read(store)).effects).find((e) => e.ack)?.ack
/** The acknowledgement entries the holder keeps for transport: [resend, via] each, the retries first. */
const kept = async (h, when) => { const v = await h.pendingTransport(when); assert.equal(v.ok, true); return v.entries.filter((e) => e.kind === 'ack').map((e) => [e.resend ?? null, e.via ?? null]) }
const entry = async (h, when, resend) => (await h.pendingTransport(when)).entries.find((e) => e.kind === 'ack' && e.resend === resend)

test('arrival-line: the acknowledgement names the line its document arrived on, in what is handed out, kept and offered — the outbound of the reception, the stored acknowledgement, the transport entry, and the retry a resume hands out; across a restart. Without a line named nothing is named', async () => {
  const p = await sent()
  const got = await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })
  assert.equal(got.disposition, 'unique')
  const out = got.outbound.find((o) => o.type === ACK)
  assert.deepEqual(out.via, A, 'handed out with its line')
  assert.equal(JSON.stringify(out.envelope).includes('r-first'), false, 'not on the wire')
  assert.deepEqual((await ackOf(p.storeB)).via, A)
  // a new opening over the same store: the line is there
  const h = await reopen(p.storeB, p.B.keys)
  const r = await h.resume(T0 + 3_600_000)
  assert.deepEqual(r.outbound.filter((o) => o.type === ACK).map((o) => o.via), [A], 'the retry names it')
  assert.deepEqual(await kept(h, T0 + 3_600_000), [[null, A]])
  // without a line
  const q = await sent()
  const plain = await q.holderB.receive(q.out.envelope, T0 + 1)
  assert.deepEqual([Object.hasOwn(plain.outbound.find((o) => o.type === ACK), 'via'), Object.hasOwn(await ackOf(q.storeB), 'via')], [false, false])
  await q.holderB.resume(T0 + 2)
  assert.deepEqual(await kept(q.holderB, T0 + 2), [[null, null]])
})

test('arrival-line: the original on A, a restart, duplicates on B, B and C — one effect; the acknowledgement stays on A, one answer is due for B and one for C, each under its own number; C is handed over before B; an entry of B from before does not use up an answer B earns later', async () => {
  const p = await sent()
  assert.equal((await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })).disposition, 'unique')
  const h = await reopen(p.storeB, p.B.keys)
  await h.resume(T0 + 2)
  for (const [via, n] of [[B, 1], [B, 1], [C, 2]]) {
    const d = await h.receive(p.out.envelope, T0 + 3, { via })
    assert.deepEqual([d.disposition, d.outbound.map((o) => o.via)], ['duplicate-known', [via]], 'answered at once, on the line it arrived on')
    assert.equal((await ackOf(p.storeB)).answers, n)
  }
  assert.equal(Object.keys((await read(p.storeB)).effects).length, 1, 'one effect')
  assert.deepEqual((await ackOf(p.storeB)).due, [{ n: 1, via: B }, { n: 2, via: C }])
  assert.deepEqual(await kept(h, T0 + 4), [[null, A], [1, B], [2, C]])
  // C first
  const oldB = await entry(h, T0 + 4, 1), c = await entry(h, T0 + 4, 2)
  let started = []
  assert.equal(await h.handOver(c, T0 + 5, () => { started.push('C'); return true }), true)
  assert.deepEqual(await kept(h, T0 + 6), [[null, A], [1, B]], 'the answer for C is under way, B and the acknowledgement stay')
  assert.equal(await h.handOver(oldB, T0 + 7, () => { started.push('B'); return true }), true)
  assert.deepEqual(await kept(h, T0 + 8), [[null, A]])
  // a duplicate on B again earns a new number; the entry of before is no leave for it
  assert.equal((await h.receive(p.out.envelope, T0 + 9, { via: B })).disposition, 'duplicate-known')
  assert.deepEqual((await ackOf(p.storeB)).due, [{ n: 3, via: B }])
  assert.equal(await h.handOver(oldB, T0 + 10, () => { started.push('old B'); return true }), false, 'the entry of the answer that was handed over')
  assert.deepEqual([started, await kept(h, T0 + 11)], [['C', 'B'], [[null, A], [3, B]]])
})

test('arrival-line: a report about a duplicate\'s answer changes nothing of the acknowledgement — the acknowledgement on A was never handed over; the answer on B is handed over and reported accepted, or failed, under its number: the acknowledgement is still offered on A. A report without a number is about the acknowledgement, and ends its retries; an answer whose hand-over does not start stays due', async () => {
  for (const report of [{ status: 'accepted' }, { status: 'failed', reason: 'transport-unreachable' }, { status: 'awaiting-transport', reason: 'offline' }]) {
    const p = await sent()
    await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })
    await p.holderB.resume(T0 + 2)
    await p.holderB.receive(p.out.envelope, T0 + 3, { via: B })
    const b = await entry(p.holderB, T0 + 4, 1)
    // (a hand-over that does not start leaves the answer due)
    assert.equal(await p.holderB.handOver(b, T0 + 4, () => false), false)
    assert.deepEqual(await kept(p.holderB, T0 + 4), [[null, A], [1, B]])
    assert.equal(await p.holderB.handOver(b, T0 + 5, () => true), true)
    const before = await ackOf(p.storeB)
    assert.equal((await p.holderB.report({ digest: b.digest, ...report, resend: 1 }, T0 + 6)).ok, true)
    assert.deepEqual(await ackOf(p.storeB), before, `${report.status}: the stored acknowledgement is as it was`)
    assert.deepEqual(await kept(p.holderB, T0 + 7), [[null, A]], `${report.status}: still offered on A`)
  }
  // the control: the same report without a number is the acknowledgement's
  const p = await sent()
  await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })
  await p.holderB.resume(T0 + 2)
  await p.holderB.receive(p.out.envelope, T0 + 3, { via: B })
  const a = await entry(p.holderB, T0 + 4, undefined)
  assert.equal((await p.holderB.report({ digest: a.digest, status: 'accepted' }, T0 + 5)).ok, true)
  assert.deepEqual([(await ackOf(p.storeB)).sent, await kept(p.holderB, T0 + 6)], [true, [[1, B]]], 'the retries ended; the answer on B is its own')
})

test('arrival-line: sent by the app itself — the answer to a duplicate is handed out with its number, also where one is due for its line already; the report that names the number ends that answer alone and leaves the acknowledgement on the other line as it was; a report that it is held ends nothing; without the number the report is the acknowledgement\'s', async () => {
  const p = await sent()
  const first = await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })
  assert.equal(Object.hasOwn(first.outbound.find((o) => o.type === ACK), 'resend'), false, 'the acknowledgement itself has no number')
  await p.holderB.resume(T0 + 2)
  for (const round of ['earned', 'due already']) {
    const dup = await p.holderB.receive(p.out.envelope, T0 + 3, { via: B })
    assert.deepEqual(dup.outbound.map((o) => [o.digest, o.via, o.resend]), [[first.outbound.find((o) => o.type === ACK).digest, B, 1]], round)
  }
  const digest = first.outbound.find((o) => o.type === ACK).digest
  assert.deepEqual(await kept(p.holderB, T0 + 4), [[null, A], [1, B]])
  const before = await ackOf(p.storeB)
  // held: nothing ends
  assert.equal((await p.holderB.report({ digest, status: 'awaiting-transport', reason: 'offline', resend: 1 }, T0 + 5)).ok, true)
  assert.deepEqual(await ackOf(p.storeB), before)
  // a number that is not due: nothing
  assert.equal((await p.holderB.report({ digest, status: 'accepted', resend: 7 }, T0 + 5)).ok, true)
  assert.deepEqual(await ackOf(p.storeB), before)
  // taken by a service: B's answer alone
  assert.equal((await p.holderB.report({ digest, status: 'accepted', resend: 1 }, T0 + 6)).ok, true)
  const after = await ackOf(p.storeB)
  assert.deepEqual([after.sent ?? false, after.due ?? null, after.nextAttemptAt], [false, null, before.nextAttemptAt], 'the acknowledgement on A is unsent and comes again at its time')
  assert.deepEqual(await kept(p.holderB, T0 + 7), [[null, A]])
  // a further duplicate on B earns the next number; failed ends it as well
  const next = await p.holderB.receive(p.out.envelope, T0 + 8, { via: B })
  assert.deepEqual(next.outbound.map((o) => o.resend), [2])
  assert.equal((await p.holderB.report({ digest, status: 'failed', reason: 'expired-by-adapter-policy', resend: 2 }, T0 + 9)).ok, true)
  assert.deepEqual(await kept(p.holderB, T0 + 10), [[null, A]])
  // without the number: the acknowledgement's own
  await p.holderB.receive(p.out.envelope, T0 + 11, { via: B })
  assert.equal((await p.holderB.report({ digest, status: 'accepted' }, T0 + 12)).ok, true)
  assert.deepEqual([(await ackOf(p.storeB)).sent, await kept(p.holderB, T0 + 13)], [true, [[3, B]]])
})

test('arrival-line: as many lines as the holder keeps an answer for, and one more — a duplicate on a further line is turned away for now, with nothing handed out and nothing written, so that whoever fetched it brings it again; one on a line that has its answer is known as before; once an answer is handed over the further line is taken', async () => {
  const p = await sent()
  await p.holderB.receive(p.out.envelope, T0 + 1, { via: A })
  await p.holderB.resume(T0 + 2)
  // four, said here and not read from the holder: a bound taken from what is tested would move with it
  for (let i = 0; i < 4; i++) {
    const r = await p.holderB.receive(p.out.envelope, T0 + 3, { via: line(i) })
    assert.deepEqual([r.disposition, r.outbound.map((o) => o.via)], ['duplicate-known', [line(i)]], `line ${i}`)
  }
  assert.deepEqual((await ackOf(p.storeB)).due.map((d) => d.n), [1, 2, 3, 4])
  const v0 = (await p.storeB.read()).version
  const more = await p.holderB.receive(p.out.envelope, T0 + 4, { via: line(99) })
  assert.deepEqual([more.disposition, more.reason, more.stage, (more.outbound ?? []).length, (await p.storeB.read()).version], ['failed', 'rate-limited', 9, 0, v0])
  assert.equal((await p.holderB.receive(p.out.envelope, T0 + 5, { via: line(0) })).disposition, 'duplicate-known', 'a line that has its answer')
  assert.equal((await ackOf(p.storeB)).due.length, 4)
  assert.equal(await p.holderB.handOver(await entry(p.holderB, T0 + 6, 1), T0 + 6, () => true), true)
  const again = await p.holderB.receive(p.out.envelope, T0 + 7, { via: line(99) })
  assert.deepEqual([again.disposition, again.outbound.map((o) => o.via)], ['duplicate-known', [line(99)]])
  assert.deepEqual((await ackOf(p.storeB)).due.map((d) => [d.n, d.via]), [[2, line(1)], [3, line(2)], [4, line(3)], [5, line(99)]])
  assert.equal(ANSWERS_DUE_MAX, 4, 'the bound the holder names is the one kept')
})

test('arrival-line: what a line is — the same origin under another nonce is another line; duplicates that name none share one answer, apart from those that name one; the value is taken at the call (an object changed afterwards changes nothing kept); what is no line is the caller\'s fault and nothing is received', async () => {
  const p = await sent()
  const mine = { domain: 'r-first', nonce: 'nonce-a' }
  const first = p.holderB.receive(p.out.envelope, T0 + 1, { via: mine })
  mine.domain = 'changed'; mine.nonce = 'changed'
  await first
  assert.deepEqual((await ackOf(p.storeB)).via, A, 'as it was at the call')
  await p.holderB.resume(T0 + 2)
  const rotated = { domain: A.domain, nonce: 'nonce-a2' }
  for (const via of [rotated, undefined, undefined, A]) assert.equal((await p.holderB.receive(p.out.envelope, T0 + 3, via ? { via } : undefined)).disposition, 'duplicate-known')
  assert.deepEqual((await ackOf(p.storeB)).due, [{ n: 1, via: rotated }, { n: 2 }, { n: 3, via: A }])
  assert.deepEqual(await kept(p.holderB, T0 + 4), [[null, A], [1, rotated], [2, null], [3, A]])
  // no line
  const q = await sent()
  const v0 = (await q.storeB.read()).version
  for (const via of [null, 'r-first', {}, { domain: 'd' }, { domain: '', nonce: 'n' }, { domain: 'd', nonce: 7 }, { domain: 'x'.repeat(513), nonce: 'n' }, { domain: 'd\ud800', nonce: 'n' }, { domain: 'd', nonce: '\udc00n' }]) {
    await assert.rejects(q.holderB.receive(q.out.envelope, T0 + 1, { via }), TypeError, JSON.stringify(via))
  }
  await assert.rejects(q.holderB.receive(q.out.envelope, T0 + 1, 'opts'), TypeError)
  assert.equal((await q.storeB.read()).version, v0, 'nothing was received')
  assert.equal((await q.holderB.receive(q.out.envelope, T0 + 1, { via: { domain: 'x'.repeat(512), nonce: 'n' } })).disposition, 'unique')
})

test('arrival-line: a message of a blocked contact is acknowledged and shown nowhere, and its acknowledgement has its way back too — the line named at reception is kept with it and offered, as for any document', async () => {
  const { T0: H0, opts, met, communityPerson } = await import('./holder-fixture.mjs')
  const P = await communityPerson(0x2b), Q = await communityPerson(0x2c)
  const { a, b } = await met(P, Q)
  assert.equal((await Q.h.block(b.id, opts(H0 + 9_000_000))).ok, true)
  const said = await P.h.sendMessage(a.id, 'can you hear me', opts(H0 + 10_000_000))
  const got = await Q.h.receive(said.outbound[0].envelope, H0 + 10_001_000, { via: A })
  assert.deepEqual([got.disposition, got.outbound.map((o) => [o.type, o.via]), (await Q.h.inbox()).length], ['unique', [[ACK, A]], 0])
  await Q.h.resume(H0 + 10_002_000)
  assert.ok((await kept(Q.h, H0 + 10_002_000)).some(([n, via]) => n === null && via?.domain === A.domain && via.nonce === A.nonce), 'offered on the line it arrived on')
})
