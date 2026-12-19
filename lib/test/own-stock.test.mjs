#!/usr/bin/env node
// own-stock (experimental): the holder keeps the own devices' records and
// original envelopes in its stock (Holder.takeOwn), derives from the whole
// stock which message is assigned to which act, adopts those, and withdraws
// an adoption whose ground is gone. Two real holders over one seed
// (own-fixture.mjs); the friend's acknowledgements are real.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryStore, stateBuilder } from '../dist/testing.js'
import { adoptable, unite } from '../dist/internal.js'
import { recordId, signRecord } from '../dist/own-log.js'
import { T0, opts, person } from './holder-fixture.mjs'
import { MSG, ok, perms, status, unsigned, world } from './own-fixture.mjs'

const DAY = 86_400_000
const outcomes = (r) => [ok(r).detail.records.map((x) => x.outcome), r.detail.envelopes.map((x) => x.outcome)]
const sentOf = async (P) => (await P.h.ownSent()).sent.map((s) => [s.act, s.stands, s.envelope, s.status, s.acknowledged])
/** every envelope a holder names for transport at `when`, by every way it has */
async function handedOut (P, when) {
  const r = await P.h.resume(when)
  const view = await P.h.pendingTransport(when)
  return [...r.outbound.map((x) => x.digest), ...(view.entries ?? []).map((e) => e.digest), ...(view.answerable ?? []).map((e) => e.digest)]
}

test('the laptop sends; the phone takes admission, sent record and envelope into its stock and adopts; both are opened again; the friend\'s acknowledgement comes to the phone first and is judged there, and stays a fact of the stock', async () => {
  const { T, L, root, admit, write, acknowledged, reopen, tick } = await world(0x81)
  const { o, record } = await write('hello', 'writing-1')
  // before: the phone refuses the acknowledgement and holds nothing of the message
  const ack = await acknowledged(o)
  const early = await T.h.receive(ack.envelope, tick())
  assert.deepEqual([early.disposition, early.reason, await status(T, o.digest)], ['failed', 'validation-failed', []])
  const taken = await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() })
  assert.deepEqual([outcomes(taken), taken.outbound.length, taken.events.map((e) => [e.type, e.assigned])], [[['kept', 'kept'], ['kept']], 0, [['own.assignment', true]]])
  assert.deepEqual(await sentOf(T), [['writing-1', 'assigned', true, 'submitted', false]])
  const T2 = await reopen(T), L2 = await reopen(L)
  assert.equal((await T2.h.receive(ack.envelope, tick())).disposition, 'unique')
  assert.deepEqual([await status(T2, o.digest), await status(L2, o.digest), await sentOf(T2)], [['delivered'], ['submitted'], [['writing-1', 'assigned', true, 'delivered', true]]])
  assert.deepEqual(Object.values((await T2.read()).own.acks).map((a) => [a.ref, a.threadId, a.rkid]), [[o.digest, o.threadId, o.recipient.rkid]])
  assert.deepEqual((await T2.h.ownSent()).devices.map((d) => d.deviceId), ['dev-laptop'])
  void root
})

test('admission, sent record and envelope in every order, each handed in alone, twice, with the holder opened again after every step: the same stock, the same assignment, one adopted document; nothing is adopted before all three are there', async () => {
  const seen = new Set()
  for (const order of perms(['admit', 'record', 'envelope'])) {
    const { T, admit, write, reopen, tick } = await world(0x82)
    const { o, record } = await write('hello', 'writing-1')
    const piece = { admit: { records: [admit] }, record: { records: [record] }, envelope: { envelopes: [o.envelope] } }
    let P = T
    for (const [i, name] of order.entries()) {
      for (const again of [false, true]) {
        const r = ok(await P.h.takeOwn(piece[name], { when: tick() }))
        const got = [...r.detail.records, ...r.detail.envelopes].map((x) => x.outcome)
        assert.deepEqual([order.join(), name, got], [order.join(), name, [again ? 'duplicate' : 'kept']])
        assert.deepEqual([order.join(), i, await status(P, o.digest)], [order.join(), i, i === 2 ? ['submitted'] : []])
        P = await reopen(P)
      }
    }
    const s = await P.read()
    seen.add(JSON.stringify([Object.keys(s.own.records).sort().length, Object.keys(s.own.envelopes).length, await sentOf(P), Object.values(s.outbox).filter((x) => x.adopted).length]))
  }
  assert.deepEqual([...seen], [JSON.stringify([2, 1, [['writing-1', 'assigned', true, 'submitted', false]], 1])])
})

test('nothing is ever handed out for an adopted document: not by resume, pendingTransport or the answerable set, at any time up to its end and through every reopening; a report of it is refused; an acknowledgement after the give-up makes it delivered, late', async () => {
  const { T, admit, write, acknowledged, reopen, tick, now } = await world(0x83)
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  const seen = []
  for (const step of [1_000, 30_000, 60_000, 600_000, 3_600_000, DAY, DAY, 3 * DAY, 3 * DAY]) {
    seen.push(...await handedOut(T, tick(step)))
    seen.push(...await handedOut(await reopen(T), now()))
  }
  assert.equal(seen.filter((d) => d === o.digest).length, 0)
  for (const report of [{ digest: o.digest, status: 'accepted' }, { digest: o.digest, status: 'awaiting-transport', reason: 'offline' }, { digest: o.digest, status: 'failed', reason: 'unroutable' }, { digest: o.digest, status: 'delivered' }]) {
    assert.deepEqual(await T.h.report(report, tick()), { ok: false, code: 'unknown-digest' })
  }
  assert.deepEqual([await status(T, o.digest), await sentOf(T)], [['failed'], [['writing-1', 'assigned', true, 'failed', false]]])
  const ack = await acknowledged(o)
  assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  const item = (await T.read()).outbox[o.digest]
  assert.deepEqual([item.adopted, item.attempt, item.history.map((s) => [s.status, s.late])], [true, 1, [['submitted', undefined], ['failed', undefined], ['delivered', true]]])
  // handed in again after all that, nothing is filed anew
  const again = ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual([outcomes(again), again.events.length], [[['duplicate', 'duplicate'], ['duplicate']], 0])
  // and after the holder retained the terminal item away (it forgets it, as its own): a document is filed once
  await T.h.tick(tick(100 * DAY))
  assert.equal((await T.read()).outbox[o.digest], undefined)
  const later = ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual([later.events.length, await status(T, o.digest), await sentOf(T)], [0, [], [['writing-1', 'assigned', true, null, true]]])
})

test('a contradiction that comes later withdraws the adoption, also a delivered one, and the facts stay: a second sent record for the act, a second for the document, a second admission of the device; in every order the stock, the assignments and the adopted documents are the same', async () => {
  for (const kind of ['act', 'document', 'admission']) {
    const ends = new Set()
    let orders = 0
    for (const acked of [false, true]) {
      const { T, tk, admit, byFounder, byLaptop, write, acknowledged, tick } = await world(0x84)
      const { o, record } = await write('hello', 'writing-1')
      const other = kind === 'act' ? await signRecord({ ...unsigned(record), body: { ...record.body, digest: 'u' + 'D'.repeat(43), threadId: '11111111-1111-4111-8111-111111111111' } }, byLaptop)
        : kind === 'document' ? await signRecord({ ...unsigned(record), body: { ...record.body, act: 'writing-9' } }, byLaptop)
          : await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-9' } }, byFounder)
      // (the phone as it is now, before it took anything: every order below starts from a copy of it)
      const before = (await T.store.read()).state
      // first the message stands, adopted (and, in the second run, delivered); then the contradiction
      ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
      if (acked) assert.equal((await T.h.receive((await acknowledged(o)).envelope, tick())).disposition, 'unique')
      const r = ok(await T.h.takeOwn({ records: [other] }, { when: tick() }))
      assert.deepEqual([kind, acked, r.events.map((e) => [e.type, e.digest === o.digest, e.assigned]), await status(T, o.digest)], [kind, acked, [['own.assignment', true, false]], []])
      const view = (await T.h.ownSent()).sent.find((s) => s.act === 'writing-1' && s.digest === o.digest)
      assert.deepEqual([kind, acked, view.stands, view.status, view.acknowledged, view.envelope], [kind, acked, kind === 'admission' ? 'without-ground' : 'contradicted', null, acked, true])
      // the same pieces in every order into a fresh holder: the same end, and never an adopted document
      if (!acked) {
        const pieces = [{ records: [admit] }, { records: [record] }, { records: [other] }, { envelopes: [o.envelope] }]
        for (const p of perms(pieces)) {
          const store = new InMemoryStore()
          await store.commit(null, before)
          const F = await person(0x84, { store })
          let t = T0 + 9_000_000
          for (const x of p) ok(await F.h.takeOwn(x, { when: (t += 1000) }))
          const s = await F.read()
          ends.add(JSON.stringify([Object.keys(s.own.records).sort(), Object.keys(s.own.envelopes), (await F.h.ownSent()).sent.map((v) => [v.act, v.stands, v.status]), Object.values(s.outbox).filter((x) => x.adopted).length]))
          orders++
        }
        const here = await T.read()
        ends.add(JSON.stringify([Object.keys(here.own.records).sort(), Object.keys(here.own.envelopes), (await T.h.ownSent()).sent.map((v) => [v.act, v.stands, v.status]), Object.values(here.outbox).filter((x) => x.adopted).length]))
      }
    }
    assert.deepEqual([kind, orders, ends.size], [kind, 24, 1])
  }
})

test('what the stock does not take, and says so: what is no record, a record that does not stand by itself, an envelope that is none or too large; more than a call takes; and at its limits nothing is kept and nothing is dropped', async () => {
  const { T, admit, byLaptop, write, tick } = await world(0x85)
  const { o, record } = await write('hello', 'writing-1')
  const bad = ok(await T.h.takeOwn({ records: [null, { ...record, sig: admit.sig }, { ...record, v: 'x-own-log/0.2' }, admit, admit], envelopes: [null, { ...o.envelope, ciphertext: 'x'.repeat(70_000) }, o.envelope] }, { when: tick() }))
  assert.deepEqual(bad.detail.records.map((x) => x.outcome + (x.why ? ':' + x.why : '')), ['invalid:malformed', 'invalid:signature', 'kept', 'kept', 'duplicate'])
  assert.deepEqual(bad.detail.envelopes.map((x) => x.outcome + (x.why ? ':' + x.why : '')), ['invalid:malformed', 'invalid:oversize', 'kept'])
  assert.deepEqual([(await T.h.ownSent()).unread, await status(T, o.digest)], [1, []])
  assert.deepEqual(await T.h.takeOwn({ records: new Array(65).fill(admit) }, { when: tick() }), { ok: false, code: 'own-too-many' })
  await assert.rejects(() => T.h.takeOwn({ records: 'x' }, { when: tick() }), TypeError)
  // the limit of records of an unread version: 32
  const others = []
  for (let i = 0; i < 40; i++) others.push({ ...record, v: 'x-own-log/0.2', body: { ...record.body, act: 'a' + i } })
  const full = ok(await T.h.takeOwn({ records: others }, { when: tick() }))
  const counts = full.detail.records.reduce((a, x) => ({ ...a, [x.outcome + (x.limit ? ':' + x.limit : '')]: (a[x.outcome + (x.limit ? ':' + x.limit : '')] ?? 0) + 1 }), {})
  assert.deepEqual([counts, (await T.h.ownSent()).unread], [{ kept: 31, 'full:open': 9 }, 32])
  // the stock is as it was for everything else: the message is adopted as before
  assert.deepEqual(outcomes(await T.h.takeOwn({ records: [record] }, { when: tick() })), [['kept'], []])
  assert.deepEqual(await status(T, o.digest), ['submitted'])
  // a record that names another key than the envelope is sealed to adopts nothing
  const two = await write('two', 'writing-2')
  const wrongKey = await signRecord({ ...unsigned(two.record), body: { ...two.record.body, keyAgreement: 'z6LSsomeOtherKey' } }, byLaptop)
  const r = ok(await T.h.takeOwn({ records: [wrongKey], envelopes: [two.o.envelope] }, { when: tick() }))
  assert.deepEqual([outcomes(r), r.events.length, await status(T, two.o.digest)], [[['kept'], ['kept']], 0, []])
})

test('a holder without a personal community takes nothing; a document the holder sent itself is never adopted', async () => {
  const P = await person(0x86)
  assert.deepEqual(await P.h.takeOwn({ records: [] }, { when: T0 + 1000 }), { ok: false, code: 'no-community' })
  const { T, L, a, root, dk, admit, byLaptop, tick } = await world(0x87)
  // the phone's own message, and a record of the laptop's key that claims it
  const own = ok(await T.h.sendMessage(a.id, 'mine', opts(tick())))
  const mine = own.outbound.find((x) => x.type === MSG)
  const { envelopeHash, OWN_LOG } = await import('../dist/own-log.js')
  const claim = await signRecord({ v: OWN_LOG, kind: 'message.sent', group: root.group, parents: [await recordId(admit)], signer: dk.device, body: { act: 'writing-x', contactId: a.id, digest: mine.digest, threadId: mine.threadId, rkid: mine.recipient.rkid, keyAgreement: mine.envelope.rkid, envelope: await envelopeHash(mine.envelope), expiresAt: (await T.read()).outbox[mine.digest].expiresAt, mid: 'm', sentAt: 's', text: 'u' + 'A'.repeat(43) } }, byLaptop)
  const r = ok(await T.h.takeOwn({ records: [admit, claim], envelopes: [mine.envelope] }, { when: tick() }))
  assert.deepEqual([r.events.length, (await T.read()).outbox[mine.digest].adopted], [0, undefined])
  void L
})

test('the one rule for holding a message sent elsewhere (adoptable): the contact is the entry the tuple names, whichever tuple leads the relationship, apart or united with either head; the other entry behind the relationship, another channel, a past lifetime are refused', async () => {
  const tup = (n) => ({ ownPairLabel: 'pair/' + n, counterpartAnchor: 'did:key:z' + n, counterpartKeyAgreement: 'z6LS' + n, rkid: 'z6LSown' + n })
  let b = stateBuilder({ at: T0 })
  for (const [i, n] of ['a', 'b'].entries()) b = b.relationship('r-' + n, { contactId: 'c-' + n, tuples: [tup(n)], provenance: { kind: 'ceremony', at: T0 + i } }).entry('c-' + n)
  const apart = b.build()
  const united = (head) => unite(structuredClone(apart), 'r-a', 'r-b', head, 10n ** 18n - 1n).state
  const sent = (n, contactId) => ({ contactId, digest: 'u' + 'A'.repeat(42) + n, threadId: '97ab8696-3382-4cfd-91ea-c2008d49dd90', rkid: 'z6LSown' + n, envelope: { rkid: 'z6LS' + n, epk: 'e', nonce: 'n', ciphertext: 'c' }, expiresAt: T0 + DAY })
  const seen = []
  for (const [name, state] of [['apart', apart], ['united, a leads', united('pair/a')], ['united, b leads', united('pair/b')]]) {
    for (const n of ['a', 'b']) {
      const other = n === 'a' ? 'b' : 'a'
      const wrong = adoptable(state, sent(n, 'c-' + other), T0 + 1000), right = adoptable(state, sent(n, 'c-' + n), T0 + 1000)
      seen.push([name, n, wrong.ok ? 'taken' : wrong.code, right.ok ? right.draft.recipient.contactId : right.code])
    }
  }
  assert.deepEqual(seen, ['apart', 'united, a leads', 'united, b leads'].flatMap((name) => ['a', 'b'].map((n) => [name, n, 'unknown-channel', 'c-' + n])))
  const code = (x) => { const r = adoptable(apart, x, T0 + 1000); return r.ok ? 'taken' : r.code }
  assert.deepEqual([code({ ...sent('a', 'c-a'), rkid: 'z6LSa' }), code({ ...sent('a', 'c-a'), envelope: { ...sent('a').envelope, rkid: 'z6LSb' } }), code(sent('a', 'c-x')), code({ ...sent('a', 'c-a'), expiresAt: T0 }), code({ ...sent('a', 'c-a'), threadId: 'x' })],
    ['unknown-channel', 'unknown-channel', 'unknown-contact', 'document-expired', 'message-invalid'])
})

test('a state in which an act names an adopted document as its own is not read', async () => {
  const { T, a, admit, write, tick } = await world(0x88)
  const own = ok(await T.h.sendMessage(a.id, 'mine', opts(tick())))
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  const state = structuredClone(await T.read())
  const act = Object.values(state.acts).find((x) => x.outboundDigests.length === 1 && x.outboundDigests[0] === own.outbound[0].digest)
  act.outboundDigests.push(o.digest)
  const store = new InMemoryStore()
  await store.commit(null, state)
  await assert.rejects(() => person(0x88, { store }), (e) => e.code === 'shape' && /adopted/.test(e.message))
})
