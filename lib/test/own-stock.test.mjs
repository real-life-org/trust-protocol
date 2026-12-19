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
import { ownMisfits, ownModule } from '../dist/own/holder.js'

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
  assert.deepEqual([outcomes(taken), taken.outbound.length, taken.events.map((e) => [e.type, e.assigned, e.adopted])], [[['kept', 'kept'], ['kept']], 0, [['own.assignment', true, true]]])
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
      assert.deepEqual([kind, acked, r.events.filter((e) => e.digest === o.digest && e.record !== undefined).map((e) => [e.type, e.assigned, e.adopted]).slice(0, 1), await status(T, o.digest)], [kind, acked, [['own.assignment', false, false]], []])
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
  // (the record stands and is assigned to its act; no item stands for it)
  assert.deepEqual([outcomes(r), r.events.map((e) => [e.assigned, e.adopted]), await status(T, two.o.digest)], [[['kept'], ['kept']], [[true, false]], []])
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
  assert.deepEqual([r.events.map((e) => [e.assigned, e.adopted]), (await T.read()).outbox[mine.digest].adopted, (await T.read()).own.adoptions], [[[true, false]], undefined, {}])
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

test('a ground that goes and comes back: the adoption is withdrawn with the contradiction and stands again when the contradiction itself loses its ground, with the acknowledgement it had; a holder that is handed everything at once ends the same, and the same real acknowledgement is judged the same by both', async () => {
  for (const ackedEarly of [false, true]) {
    const { T, tk, admit, admitTablet, byFounder, byTablet, write, acknowledged, reopen, tick } = await world(0x91)
    const { o, record } = await write('hello', 'writing-1')
    const before = (await T.store.read()).state
    // the tablet, admitted too, says it sent the same document; then a second admission of the tablet's id contradicts its admission
    const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'writing-t' } }, byTablet)
    const admitTablet2 = await signRecord({ ...unsigned(admitTablet), body: { ...admitTablet.body, attempt: 'pair-7', keyAgreement: admit.body.keyAgreement } }, byFounder)
    let P = T
    const step = async (pieces) => { const r = ok(await P.h.takeOwn(pieces, { when: tick() })); P = await reopen(P); return r }
    await step({ records: [admit, admitTablet, record], envelopes: [o.envelope] })
    assert.deepEqual(await status(P, o.digest), ['submitted'])
    const ack = await acknowledged(o)
    if (ackedEarly) assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
    await step({ records: [tabletSays] })
    assert.deepEqual([await status(P, o.digest), (await sentOf(P)).map((x) => x[1])], [[], ['contradicted', 'contradicted']])
    const back = await step({ records: [admitTablet2] })
    const rid = await recordId(record)
    assert.deepEqual([ackedEarly, await status(P, o.digest), back.events.filter((e) => e.type === 'own.assignment' && e.record === rid).map((e) => [e.assigned, e.adopted])], [ackedEarly, ackedEarly ? ['delivered'] : ['submitted'], [[true, true]]])
    // the other holder: everything at once
    const store = new InMemoryStore()
    await store.commit(null, before)
    const F = await person(0x91, { store })
    ok(await F.h.takeOwn({ records: [admitTablet2, tabletSays, record, admitTablet, admit], envelopes: [o.envelope] }, { when: tick() }))
    assert.deepEqual(await status(F, o.digest), ['submitted'])
    // the same real acknowledgement: taken by both (the first knows it already where it came early)
    const first = await P.h.receive(ack.envelope, tick()), second = await F.h.receive(ack.envelope, tick())
    assert.deepEqual([ackedEarly, first.disposition, second.disposition, await status(P, o.digest), await status(F, o.digest)], [ackedEarly, ackedEarly ? 'duplicate-known' : 'unique', 'unique', ['delivered'], ['delivered']])
    const view = async (X) => (await X.h.ownSent()).sent.map((v) => [v.act, v.stands, v.status, v.acknowledged])
    assert.deepEqual(await view(P), await view(F))
  }
})

test('the ground changes under the same document: the first device\'s admission is contradicted while another admitted device\'s record names the document on another thread. The item of the first is withdrawn, one for the second is filed, and the acknowledgement of the first thread confirms nothing', async () => {
  const { T, tk, admit, admitTablet, byFounder, byTablet, write, acknowledged, tick } = await world(0x92)
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  const ack = await acknowledged(o)
  const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'writing-t', threadId: '33333333-3333-4333-8333-333333333333' } }, byTablet)
  // one call: the laptop's admission is contradicted (a second admission of its id, under a key of its own), the tablet is admitted and says it sent the document on another thread
  const lk2 = await signRecord({ ...unsigned(admit), body: { ...admit.body, attempt: 'pair-8', keyAgreement: tk.keyAgreement } }, byFounder)
  const r = ok(await T.h.takeOwn({ records: [lk2, admitTablet, tabletSays] }, { when: tick() }))
  const item = (await T.read()).outbox[o.digest]
  assert.deepEqual([(await sentOf(T)).map((x) => [x[0], x[1], x[3], x[4]]).sort(), item.threadId, (await T.read()).own.adoptions[o.digest].record === await recordId(tabletSays)],
    [[['writing-1', 'without-ground', null, false], ['writing-t', 'assigned', 'submitted', false]], '33333333-3333-4333-8333-333333333333', true])
  assert.deepEqual(r.events.filter((e) => e.type === 'own.assignment').map((e) => [e.assigned, e.adopted]).sort(), [[false, false], [true, true]])
  // the friend's acknowledgement is of the first thread: it is not one of the document as it is bound now
  const got = await T.h.receive(ack.envelope, tick())
  assert.deepEqual([got.disposition, got.reason, await status(T, o.digest)], ['failed', 'validation-failed', ['submitted']])
})

test('an adoption from before there was a stock (codec 10, 11) stays as it is and is matched to no record: records that name its document, in any order with the acknowledgement, show nothing of it', async () => {
  const ends = new Set()
  for (const order of [['ack', 'records'], ['records', 'ack']]) {
    const { T, admit, write, acknowledged, tick } = await world(0x93)
    const { o, record } = await write('hello', 'writing-1')
    // a codec-12 state as the migration makes it from one that held the adopted item without a record
    const s = structuredClone(await T.read())
    s.outbox[o.digest] = { type: 'https://real-life.org/trust-tasks/spec/message/0.1', threadId: o.threadId, recipient: o.recipient, envelope: o.envelope, attempt: 1, history: [{ status: 'submitted', at: s.lastWhen, attempt: 1 }], expiresAt: (await (async () => record.body.expiresAt)()), adopted: true }
    s.own.adoptions[o.digest] = { legacy: true }
    const store = new InMemoryStore()
    await store.commit(null, s)
    const P = await person(0x93, { store })
    const ack = await acknowledged(o)
    for (const what of order) {
      if (what === 'ack') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
      else ok(await P.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
    }
    const v = await P.h.ownSent()
    ends.add(JSON.stringify([v.sent.map((x) => [x.act, x.stands, x.status, x.acknowledged]), v.legacy.length, await status(P, o.digest), Object.keys((await P.read()).own.acks).length]))
  }
  assert.deepEqual([...ends], [JSON.stringify([[['writing-1', 'assigned', null, false]], 1, ['delivered'], 0])])
})

test('one piece that cannot be read is that piece\'s alone, and a call that hands in too much is read not at all; what cannot be completed yet has a small room of its own: sent records without their admission, envelopes no record names', async () => {
  const { T, admit, byLaptop, write, tick } = await world(0x94)
  const { o, record } = await write('hello', 'writing-1')
  const holes = [admit, , { v: 'x-own-log/0.1', act: 'a\ud800' }, record]   // eslint-disable-line no-sparse-arrays
  const r = ok(await T.h.takeOwn({ records: holes, envelopes: [{ ...o.envelope, epk: 'e\ud800' }, o.envelope] }, { when: tick() }))
  assert.deepEqual([r.detail.records.map((x) => x.outcome), r.detail.envelopes.map((x) => x.outcome), await status(T, o.digest)], [['kept', 'invalid', 'invalid', 'kept'], ['invalid', 'kept'], ['submitted']])
  let readCount = 0
  const watched = Array.from({ length: 65 }, () => { const x = {}; Object.defineProperty(x, 'v', { enumerable: true, get: () => { readCount++; return 'x' } }); return x })
  assert.deepEqual([await T.h.takeOwn({ records: watched }, { when: tick() }), readCount], [{ ok: false, code: 'own-too-many' }, 0])
  // sent records of a device that is not admitted: 32 are kept, and the admission still fits
  const { T: U, tk, admitTablet, byTablet } = await world(0x95)
  const waiting = []
  for (let i = 0; i < 40; i++) waiting.push(await signRecord({ ...unsigned(record), group: admitTablet.group, signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'w' + i, digest: 'u' + String(i).padStart(43, 'A') } }, byTablet))
  const first = ok(await U.h.takeOwn({ records: waiting }, { when: T0 + 9_000_000 }))
  const count = (d) => d.reduce((a, x) => ({ ...a, [x.outcome + (x.limit ? ':' + x.limit : '')]: (a[x.outcome + (x.limit ? ':' + x.limit : '')] ?? 0) + 1 }), {})
  assert.deepEqual(count(first.detail.records), { kept: 32, 'full:pending': 8 })
  const then = ok(await U.h.takeOwn({ records: [admitTablet, ...waiting.slice(32)] }, { when: T0 + 9_001_000 }))
  assert.deepEqual(count(then.detail.records), { kept: 9 })
  // envelopes no record names: 8 are kept; one a record names still fits
  const loose = Array.from({ length: 10 }, (_, i) => ({ ...o.envelope, nonce: 'n' + i }))
  const le = ok(await T.h.takeOwn({ envelopes: loose }, { when: tick() }))
  assert.deepEqual(count(le.detail.envelopes), { kept: 8, 'full:loose': 2 })
  const two = await write('two', 'writing-2')
  ok(await T.h.takeOwn({ records: [two.record] }, { when: tick() }))
  assert.deepEqual(count(ok(await T.h.takeOwn({ envelopes: [two.o.envelope] }, { when: tick() })).detail.envelopes), { kept: 1 })
  assert.deepEqual(await status(T, two.o.digest), ['submitted'])
  void byLaptop
})

test('the rule of the stock, asked of states: an adopted item stands only as the document the stock binds to its record, in every member; a document past its lifetime is not filed; a further acknowledgement of the same document on the same thread and channel adds no fact', async () => {
  const { T, admit, write, acknowledged, tick } = await world(0x96)
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  const good = await T.read()
  assert.deepEqual(ownMisfits(good), [])
  const edit = (f) => { const s = structuredClone(good); f(s); return ownMisfits(s).length }
  assert.deepEqual([
    edit((s) => { s.outbox[o.digest].threadId = '44444444-4444-4444-8444-444444444444' }),
    edit((s) => { s.outbox[o.digest].recipient.rkid = 'z6LSother' }),
    edit((s) => { s.outbox[o.digest].envelope.nonce = 'other' }),
    edit((s) => { s.outbox[o.digest].expiresAt += 1 }),
    edit((s) => { delete s.own.adoptions[o.digest] }),
    edit((s) => { s.own.adoptions[o.digest] = { record: 'own:u' + 'A'.repeat(43) } }),
    edit((s) => { delete s.own.envelopes[Object.keys(s.own.envelopes)[0]] }),
    edit((s) => { s.own.adoptions[o.digest] = { legacy: true } }),
  ], [1, 1, 1, 1, 1, 1, 1, 0])
  // a second, distinct acknowledgement of the same binding: the hook the engine runs keeps one fact
  const ack = await acknowledged(o)
  assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  const held = await T.read()
  assert.equal(Object.keys(held.own.acks).length, 1)
  const [fact] = Object.values(held.own.acks)
  const again = ownModule().accepted(held, { ...fact.doc, id: 'another-id' }, { rkid: fact.rkid, threadId: fact.threadId, digest: 'u' + 'Z'.repeat(43), when: fact.at + 1 })
  assert.equal(Object.keys(again.own.acks).length, 1)
  // a document past its lifetime: the record is kept and assigned, nothing is filed
  const two = await write('two', 'writing-2')
  await T.h.tick(tick(200 * 86_400_000))
  const late = ok(await T.h.takeOwn({ records: [two.record], envelopes: [two.o.envelope] }, { when: tick() }))
  assert.deepEqual([late.events.filter((e) => e.type === 'own.assignment').map((e) => [e.assigned, e.adopted]), await status(T, two.o.digest), Object.hasOwn((await T.read()).own.adoptions, two.o.digest)], [[[true, false]], [], false])
})
