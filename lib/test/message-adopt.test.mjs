#!/usr/bin/env node
// message-adopt: a holder adopts a message another device of the same
// person sealed and handed out (adoptSentMessage, experimental). What is
// tested: the counterpart's acknowledgement, refused before, is judged by
// the adopting holder itself, also after it is opened again; and nothing is
// ever handed out for the adopted document, by no way a holder hands a
// document out (resume, pendingTransport, the answerable set, a report).
//
// The two devices: T, and L = a holder over the same seed and a copy of
// T's store at that moment, with its clock 13 seconds late (as in
// multi-device-baseline.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryStore } from '../dist/testing.js'
import { stateBuilder } from '../dist/testing.js'
import { unite } from '../dist/internal.js'
import { T0, communityPerson, met, opts, person } from './holder-fixture.mjs'

const DAY = 86_400_000
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r }
const MSG = 'https://real-life.org/trust-tasks/spec/message/0.1'

/** T and the friend B met; L is a copy of T. The laptop wrote `text`. */
async function world (fill) {
  const T = { ...(await communityPerson(fill)), fill }
  const B = await communityPerson(fill + 1)
  const { a } = await met(T, B, T0)
  let clock = T0 + 1_000_000
  const tick = (n = 10_000) => (clock += n)
  const store = new InMemoryStore()
  await store.commit(null, (await T.store.read()).state)
  const L = { ...(await person(fill, { store })), fill }
  const sent = ok(await L.h.sendMessage(a.id, 'hello', opts(tick())))
  const o = sent.outbound.find((x) => x.type === MSG)
  const item = (await L.read()).outbox[o.digest]
  /** what the laptop tells the phone of its message */
  const proof = { contactId: a.id, digest: o.digest, threadId: o.threadId, rkid: o.recipient.rkid, envelope: o.envelope, expiresAt: item.expiresAt }
  // the friend takes the message and acknowledges it
  const got = await B.h.receive(o.envelope, tick())
  assert.equal(got.disposition, 'unique')
  const ack = got.outbound.find((x) => x.type.includes('delivery-ack'))
  return { T, L, B, a, o, proof, ack, tick, now: () => clock }
}
const status = async (P, digest) => (await P.h.deliveryStatus(digest)).items.map((i) => i.status)
/** every envelope a holder names for transport at `when`, by every way it has */
async function handedOut (P, when) {
  const r = await P.h.resume(when)
  const view = await P.h.pendingTransport(when)
  return [...r.outbound.map((x) => x.digest), ...(view.entries ?? []).map((e) => e.digest), ...(view.answerable ?? []).map((e) => e.digest)]
}

test('before: the phone refuses the friend\'s acknowledgement of the laptop\'s message, and holds nothing of it', async () => {
  const { T, o, ack, tick } = await world(0x61)
  const got = await T.h.receive(ack.envelope, tick())
  assert.deepEqual([got.disposition, got.reason], ['failed', 'validation-failed'])
  assert.deepEqual(await status(T, o.digest), [])
})

test('adopted: the phone judges the acknowledgement itself, also one it refused before, and also after it is opened again', async () => {
  const { T, o, proof, ack, tick } = await world(0x62)
  assert.equal((await T.h.receive(ack.envelope, tick())).reason, 'validation-failed')
  const r = ok(await T.h.adoptSentMessage(proof, { when: tick() }))
  assert.deepEqual([r.outbound.length, await status(T, o.digest)], [0, ['submitted']])
  // the holder is opened again over its store
  const T2 = await person(0x62, { store: T.store })
  assert.deepEqual(await status(T2, o.digest), ['submitted'])
  const got = await T2.h.receive(ack.envelope, tick())
  assert.equal(got.disposition, 'unique')
  assert.deepEqual([await status(T2, o.digest), got.events.filter((e) => e.type === 'delivery.status').map((e) => [e.digest === o.digest, e.status])], [['delivered'], [[true, 'delivered']]])
  // the same acknowledgement again is known
  assert.equal((await T2.h.receive(ack.envelope, tick())).disposition, 'duplicate-known')
})

test('nothing is ever handed out for an adopted document: not by resume, pendingTransport or the answerable set, at any time up to its end; a report of it is refused', async () => {
  const { T, o, proof, tick, now } = await world(0x63)
  ok(await T.h.adoptSentMessage(proof, { when: tick() }))
  const seen = []
  // minutes, hours, days: past every retry time an own document would have, past the horizon
  for (const step of [1_000, 30_000, 60_000, 600_000, 3_600_000, DAY, DAY, 3 * DAY, 3 * DAY, 30 * DAY, 200 * DAY]) {
    seen.push(...await handedOut(T, tick(step)))
    const T2 = await person(0x63, { store: T.store })
    seen.push(...await handedOut(T2, now()))
  }
  assert.equal(seen.filter((d) => d === o.digest).length, 0)
  for (const report of [{ digest: o.digest, status: 'accepted' }, { digest: o.digest, status: 'awaiting-transport', reason: 'offline' }, { digest: o.digest, status: 'failed', reason: 'unroutable' }, { digest: o.digest, status: 'delivered' }]) {
    assert.deepEqual(await T.h.report(report, tick()), { ok: false, code: 'unknown-digest' })
  }
  // it was given up like any document, and never stepped through a state only the own transport reaches
  const item = (await T.read()).outbox[o.digest]
  assert.deepEqual(item === undefined ? 'retained away' : [item.adopted, item.attempt, item.history.map((s) => s.status)], [true, 1, ['submitted', 'failed']])
})

test('an acknowledgement after the phone gave the adopted document up makes it delivered, late', async () => {
  const { T, o, proof, ack, tick } = await world(0x64)
  ok(await T.h.adoptSentMessage(proof, { when: tick() }))
  await T.h.resume(tick(8 * DAY))
  assert.deepEqual(await status(T, o.digest), ['failed'])
  assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  const item = (await T.read()).outbox[o.digest]
  assert.deepEqual(item.history.map((s) => [s.status, s.late]), [['submitted', undefined], ['failed', undefined], ['delivered', true]])
})

test('what is not adopted: another channel, another contact, a document the holder sent itself, one past its lifetime, a malformed one; the same document again changes nothing, another under its digest is refused', async () => {
  const { T, L, a, proof, tick } = await world(0x65)
  const refused = async (p, when = tick()) => { const r = await T.h.adoptSentMessage(p, { when }); return r.ok === false ? r.code : 'taken' }
  assert.equal(await refused({ ...proof, rkid: proof.envelope.rkid }), 'unknown-channel')
  assert.equal(await refused({ ...proof, envelope: { ...proof.envelope, rkid: proof.rkid } }), 'unknown-channel')
  assert.equal(await refused({ ...proof, contactId: 'c-unknown' }), 'unknown-contact')
  assert.equal(await refused({ ...proof, expiresAt: T0 }), 'document-expired')
  for (const bad of [null, {}, { ...proof, digest: 'x' }, { ...proof, threadId: 'x' }, { ...proof, envelope: null }, { ...proof, envelope: { ...proof.envelope, extra: '1' } }, { ...proof, envelope: { ...proof.envelope, nonce: 7 } }, { ...proof, expiresAt: '1' }]) {
    assert.equal(await refused(bad), 'message-invalid')
  }
  assert.deepEqual(Object.keys((await T.read()).outbox).filter((d) => d === proof.digest), [])
  // a message the phone sent itself
  const own = ok(await T.h.sendMessage(a.id, 'mine', opts(tick())))
  const mine = own.outbound.find((x) => x.type === MSG)
  assert.equal(await refused({ ...proof, digest: mine.digest, threadId: mine.threadId, envelope: mine.envelope }), 'own-document')
  // taken, and taken again
  assert.equal(await refused(proof), 'taken')
  const before = (await T.read()).outbox[proof.digest]
  assert.equal(await refused(proof), 'taken')
  // (small fields only: an envelope is large)
  const after = (await T.read()).outbox[proof.digest]
  assert.deepEqual([after.history, after.attempt, after.adopted, after.envelope.nonce], [before.history, 1, true, proof.envelope.nonce])
  assert.equal(await refused({ ...proof, threadId: mine.threadId }), 'message-invalid')
  assert.equal(await refused({ ...proof, expiresAt: proof.expiresAt + 1000 }), 'message-invalid')
  assert.equal(await refused({ ...proof, envelope: { ...proof.envelope, ciphertext: mine.envelope.ciphertext } }), 'message-invalid')
  // the laptop, which sent it, does not adopt its own
  const r = await L.h.adoptSentMessage(proof, { when: tick() })
  assert.deepEqual([r.ok, r.code], [false, 'own-document'])
})

test('a state in which an act names an adopted document as its own is not read: the holder does not open over it, and no act repeats it', async () => {
  const { T, a, proof, tick } = await world(0x66)
  const own = ok(await T.h.sendMessage(a.id, 'mine', opts(tick())))
  ok(await T.h.adoptSentMessage(proof, { when: tick() }))
  const state = structuredClone(await T.read())
  const act = Object.values(state.acts).find((x) => x.outboundDigests.length === 1 && x.outboundDigests[0] === own.outbound[0].digest)
  act.outboundDigests.push(proof.digest)
  const store = new InMemoryStore()
  await store.commit(null, state)
  await assert.rejects(() => person(0x66, { store }), (e) => e.code === 'shape' && /adopted/.test(e.message))
})

test('the contact of an adopted message is the entry its tuple names, whichever tuple leads the relationship: before a union, after it, with either head; the other entry behind the relationship is not its contact', async () => {
  const tup = (n) => ({ ownPairLabel: 'pair/' + n, counterpartAnchor: 'did:key:z' + n, counterpartKeyAgreement: 'z6LS' + n, rkid: 'z6LSown' + n })
  let b = stateBuilder({ at: T0 })
  for (const [i, n] of ['a', 'b'].entries()) b = b.relationship('r-' + n, { contactId: 'c-' + n, tuples: [tup(n)], provenance: { kind: 'ceremony', at: T0 + i } }).entry('c-' + n)
  const apart = b.build()
  const united = (head) => {
    const u = unite(structuredClone(apart), 'r-a', 'r-b', head, 10n ** 18n - 1n)
    return { ...u.state, duties: { ...u.state.duties, ...Object.fromEntries(u.duties.map((d) => [d.id, d])) } }
  }
  const sent = (n, contactId) => ({
    contactId, digest: 'u' + 'A'.repeat(42) + n, threadId: '97ab8696-3382-4cfd-91ea-c2008d49dd90', rkid: 'z6LSown' + n,
    envelope: { rkid: 'z6LS' + n, epk: 'e', nonce: 'n', ciphertext: 'c' }, expiresAt: T0 + 86_400_000,
  })
  const seen = []
  for (const [name, state] of [['apart', apart], ['united, a leads', united('pair/a')], ['united, b leads', united('pair/b')]]) {
    const store = new InMemoryStore()
    await store.commit(null, state)
    const P = await person(0x67, { store })
    for (const n of ['a', 'b']) {
      const other = n === 'a' ? 'b' : 'a'
      const wrong = await P.h.adoptSentMessage(sent(n, 'c-' + other), { when: T0 + 1000 })
      const right = await P.h.adoptSentMessage(sent(n, 'c-' + n), { when: T0 + 1000 })
      seen.push([name, n, wrong.ok === false ? wrong.code : 'taken', right.ok === true ? (await P.read()).outbox[sent(n).digest].recipient.contactId : right.code])
    }
  }
  assert.deepEqual(seen, ['apart', 'united, a leads', 'united, b leads'].flatMap((name) => ['a', 'b'].map((n) => [name, n, 'unknown-channel', 'c-' + n])))
})
