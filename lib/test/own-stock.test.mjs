#!/usr/bin/env node
// own-stock (experimental): the holder keeps the own devices' records, the
// original envelopes and the counterpart's acknowledgements as facts
// (Holder.takeOwn, receive), and derives the rest each time it is asked
// (Holder.ownSent): nothing derived is stored, no outbox item is made for
// what another device sent. Two real holders over one seed
// (own-fixture.mjs); the friend's acknowledgements are real.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryStore, stateBuilder } from '../dist/testing.js'
import { unite, decodeState, encodeState, MIGRATIONS } from '../dist/internal.js'
import { recordId, signRecord } from '../dist/own-log.js'
import { T0, met, opts, person } from './holder-fixture.mjs'
import { MSG, ok, perms, status, unsigned, world } from './own-fixture.mjs'
import { ACK_LIMITS, ownBindings } from '../dist/own/holder.js'
import { sentChannel } from '../dist/message/holder.js'

const DAY = 86_400_000
const outcomes = (r) => [ok(r).detail.records.map((x) => x.outcome), r.detail.envelopes.map((x) => x.outcome)]
// (the envelope: of any statement of the act; the row itself speaks of the assigned statement alone)
const sentOf = async (P) => (await P.h.ownSent()).sent.map((s) => [s.act, s.stands, s.statements.some((st) => st.envelope), s.bound, s.acknowledged])
const assignments = (r) => r.events.filter((e) => e.type === 'own.assignment').map((e) => [e.stands, e.bound, e.acknowledged])
/** what can be asked of a holder about the own devices' messages, and the facts under it */
const asked = async (P) => { const s = await P.read(); return JSON.stringify([Object.keys(s.own.records).sort(), Object.keys(s.own.envelopes).sort(), Object.keys(s.own.acks).sort(), await sentOf(P), Object.values(s.outbox).filter((x) => x.adopted).length]) }
/** a holder over a copy of a stored state */
const over = async (fill, state) => { const store = new InMemoryStore(); await store.commit(null, state); return { ...(await person(fill, { store })), fill } }
/** every envelope a holder names for transport at `when`, by every way it has */
async function handedOut (P, when) {
  const r = await P.h.resume(when)
  const view = await P.h.pendingTransport(when)
  return [...r.outbound.map((x) => x.digest), ...(view.entries ?? []).map((e) => e.digest), ...(view.answerable ?? []).map((e) => e.digest)]
}

test('the laptop sends; the phone takes admission, sent record and envelope into its stock; both are opened again; the friend\'s acknowledgement comes to the phone first and is judged there, and is a fact of the stock; the phone holds no outbox item of the message', async () => {
  const { T, L, admit, write, acknowledged, reopen, tick } = await world(0x81)
  const { o, record } = await write('hello', 'writing-1')
  // before the stock admitted a device: the phone refuses the acknowledgement, as ever
  const ack = await acknowledged(o)
  const early = await T.h.receive(ack.envelope, tick())
  assert.deepEqual([early.disposition, early.reason, Object.keys((await T.read()).own.acks)], ['failed', 'validation-failed', []])
  const taken = await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() })
  assert.deepEqual([outcomes(taken), taken.outbound.length, taken.events.map((e) => [e.type, e.stands, e.bound, e.acknowledged])], [[['kept', 'kept'], ['kept']], 0, [['own.assignment', 'assigned', true, false]]])
  assert.deepEqual(await sentOf(T), [['writing-1', 'assigned', true, true, false]])
  const T2 = await reopen(T), L2 = await reopen(L)
  const got = await T2.h.receive(ack.envelope, tick())
  assert.deepEqual([got.disposition, got.outbound.length, assignments(got)], ['unique', 0, [['assigned', true, true]]])
  assert.deepEqual([await status(T2, o.digest), await status(L2, o.digest), await sentOf(T2)], [[], ['submitted'], [['writing-1', 'assigned', true, true, true]]])
  assert.deepEqual(Object.values((await T2.read()).own.acks).map((a) => [a.ref, a.threadId, a.rkid, a.keyAgreement]), [[o.digest, o.threadId, o.recipient.rkid, o.envelope.rkid]])
  assert.deepEqual([(await T2.h.ownSent()).devices.map((d) => d.deviceId), (await T2.h.ownSent()).sent[0].expiresAt], [['dev-laptop'], record.body.expiresAt])
  // the same acknowledgement again: known
  assert.equal((await T2.h.receive(ack.envelope, tick())).disposition, 'duplicate-known')
})

test('sent record, envelope and the friend\'s acknowledgement in every order, each handed in alone, twice, with the holder opened again after every step: the same facts and the same answer; never an outbox item, never anything for transport', async () => {
  const seen = new Set()
  for (const order of perms(['record', 'envelope', 'ack'])) {
    const { T, admit, write, acknowledged, reopen, tick, now } = await world(0x82)
    const { o, record } = await write('hello', 'writing-1')
    const ack = await acknowledged(o)
    ok(await T.h.takeOwn({ records: [admit] }, { when: tick() }))
    const piece = { record: { records: [record] }, envelope: { envelopes: [o.envelope] } }
    let P = T
    for (const name of order) {
      for (const again of [false, true]) {
        if (name === 'ack') assert.deepEqual([order.join(), (await P.h.receive(ack.envelope, tick())).disposition], [order.join(), again ? 'duplicate-known' : 'unique'])
        else {
          const r = ok(await P.h.takeOwn(piece[name], { when: tick() }))
          assert.deepEqual([order.join(), name, [...r.detail.records, ...r.detail.envelopes].map((x) => x.outcome)], [order.join(), name, [again ? 'duplicate' : 'kept']])
        }
        assert.deepEqual([order.join(), await status(P, o.digest), (await handedOut(P, now())).includes(o.digest)], [order.join(), [], false])
        P = await reopen(P)
      }
    }
    seen.add(JSON.stringify([await sentOf(P), Object.values((await P.read()).own.acks).map((a) => a.ref === o.digest), Object.keys((await P.read()).outbox).includes(o.digest)]))
  }
  assert.deepEqual([...seen], [JSON.stringify([[['writing-1', 'assigned', true, true, true]], [true], false])])
})

test('nothing of a message another device sent is this holder\'s to transport: no outbox item, nothing by resume, pendingTransport or the answerable set at any time and through every reopening; a report of it is refused; the view names its lifetime and gives nothing up; an acknowledgement after the lifetime is a fact as any', async () => {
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
  const ack = await acknowledged(o)
  await T.h.tick(tick(200 * DAY))
  assert.deepEqual([await status(T, o.digest), await sentOf(T), (await T.h.ownSent()).sent[0].expiresAt < now()], [[], [['writing-1', 'assigned', true, true, false]], true])
  assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  assert.deepEqual(await sentOf(T), [['writing-1', 'assigned', true, true, true]])
  const again = ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual([outcomes(again), again.events.length], [[['duplicate', 'duplicate'], ['duplicate']], 0])
})

test('a contradiction: a second sent record for the act, a second for the document, a second admission of the device. With the record, the envelope and the friend\'s acknowledgement in every order, each holder opened again after every step, the facts and the answer are the same; the acknowledgement stays a fact and confirms nothing while the document is bound to no record', async () => {
  for (const kind of ['act', 'document', 'admission']) {
    const { T, tk, admit, byFounder, byLaptop, write, acknowledged } = await world(0x84)
    const { o, record } = await write('hello', 'writing-1')
    const other = kind === 'act' ? await signRecord({ ...unsigned(record), body: { ...record.body, digest: 'u' + 'D'.repeat(43), threadId: '11111111-1111-4111-8111-111111111111' } }, byLaptop)
      : kind === 'document' ? await signRecord({ ...unsigned(record), body: { ...record.body, act: 'writing-9' } }, byLaptop)
        : await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-9' } }, byFounder)
    const ack = await acknowledged(o)
    const before = (await T.store.read()).state
    const ends = new Set()
    let orders = 0
    for (const p of perms(['record', 'other', 'envelope', 'ack'])) {
      let F = await over(0x84, before)
      let t = T0 + 9_000_000
      ok(await F.h.takeOwn({ records: [admit] }, { when: (t += 1000) }))
      for (const x of p) {
        if (x === 'ack') assert.equal((await F.h.receive(ack.envelope, (t += 1000))).disposition, 'unique')
        else ok(await F.h.takeOwn(x === 'envelope' ? { envelopes: [o.envelope] } : { records: [x === 'record' ? record : other] }, { when: (t += 1000) }))
        F = await over(0x84, (await F.store.read()).state)
      }
      // (no statement is assigned to the act: the row names no document; each statement is there with its records)
      const view = (await F.h.ownSent()).sent.find((s) => s.act === 'writing-1')
      assert.deepEqual([view.digest, view.contactId, view.expiresAt, view.envelope], [undefined, undefined, undefined, false])
      assert.deepEqual([kind, p.join(), view.stands, view.bound, view.acknowledged, view.statements.find((st) => st.body.digest === o.digest).envelope, Object.keys((await F.read()).own.acks).length], [kind, p.join(), kind === 'admission' ? 'without-ground' : 'contradicted', false, false, true, 1])
      ends.add(await asked(F))
      orders++
    }
    assert.deepEqual([kind, orders, ends.size], [kind, 24, 1])
  }
})

test('what the stock does not take, and says so: what is no record, a record that does not stand by itself, an envelope that is none or too large; more than a call takes; and at its limits nothing is kept and nothing is dropped', async () => {
  const { T, admit, byLaptop, write, tick } = await world(0x85)
  const { o, record } = await write('hello', 'writing-1')
  const bad = ok(await T.h.takeOwn({ records: [null, { ...record, sig: admit.sig }, { ...record, v: 'x-own-log/0.3' }, admit, admit], envelopes: [null, { ...o.envelope, ciphertext: 'x'.repeat(70_000) }, o.envelope] }, { when: tick() }))
  assert.deepEqual(bad.detail.records.map((x) => x.outcome + (x.why ? ':' + x.why : '')), ['invalid:malformed', 'invalid:signature', 'kept', 'kept', 'duplicate'])
  assert.deepEqual(bad.detail.envelopes.map((x) => x.outcome + (x.why ? ':' + x.why : '')), ['invalid:malformed', 'invalid:oversize', 'kept'])
  assert.deepEqual([(await T.h.ownSent()).unread, await sentOf(T)], [1, []])
  assert.deepEqual(await T.h.takeOwn({ records: new Array(65).fill(admit) }, { when: tick() }), { ok: false, code: 'own-too-many' })
  await assert.rejects(() => T.h.takeOwn({ records: 'x' }, { when: tick() }), TypeError)
  // the limit of records of an unread version: 32
  const others = []
  for (let i = 0; i < 40; i++) others.push({ ...record, v: 'x-own-log/0.3', body: { ...record.body, act: 'a' + i } })
  const full = ok(await T.h.takeOwn({ records: others }, { when: tick() }))
  const counts = full.detail.records.reduce((a, x) => ({ ...a, [x.outcome + (x.limit ? ':' + x.limit : '')]: (a[x.outcome + (x.limit ? ':' + x.limit : '')] ?? 0) + 1 }), {})
  assert.deepEqual([counts, (await T.h.ownSent()).unread], [{ kept: 31, 'full:open': 9 }, 32])
  // the stock is as it was for everything else: the message is bound as before
  assert.deepEqual(outcomes(await T.h.takeOwn({ records: [record] }, { when: tick() })), [['kept'], []])
  assert.deepEqual(await sentOf(T), [['writing-1', 'assigned', true, true, false]])
  // a record that names another key than the envelope is sealed to binds nothing
  const two = await write('two', 'writing-2')
  const wrongKey = await signRecord({ ...unsigned(two.record), body: { ...two.record.body, keyAgreement: 'z6LSsomeOtherKey' } }, byLaptop)
  const r = ok(await T.h.takeOwn({ records: [wrongKey], envelopes: [two.o.envelope] }, { when: tick() }))
  assert.deepEqual([outcomes(r), assignments(r)], [[['kept'], ['kept']], [['assigned', false, false]]])
})

test('a holder without a personal community takes nothing; a document the holder sent itself stays its own: its outbox item decides its acknowledgement, no fact is kept, and the view of a record that claims it counts the delivered item', async () => {
  const P = await person(0x86)
  assert.deepEqual(await P.h.takeOwn({ records: [] }, { when: T0 + 1000 }), { ok: false, code: 'no-community' })
  const { T, a, root, dk, admit, byLaptop, acknowledged, tick } = await world(0x87)
  const own = ok(await T.h.sendMessage(a.id, 'mine', opts(tick())))
  const mine = own.outbound.find((x) => x.type === MSG)
  const { envelopeHash, OWN_LOG } = await import('../dist/own-log.js')
  const claim = await signRecord({ v: OWN_LOG, kind: 'message.sent', group: root.group, parents: [await recordId(admit)], signer: dk.device, body: { act: 'writing-x', contactId: a.id, digest: mine.digest, threadId: mine.threadId, rkid: mine.recipient.rkid, keyAgreement: mine.envelope.rkid, envelope: await envelopeHash(mine.envelope), expiresAt: (await T.read()).outbox[mine.digest].expiresAt, mid: 'm', sentAt: 's', text: 'u' + 'A'.repeat(43) } }, byLaptop)
  const r = ok(await T.h.takeOwn({ records: [admit, claim], envelopes: [mine.envelope] }, { when: tick() }))
  assert.deepEqual([assignments(r), (await T.read()).outbox[mine.digest].adopted, await status(T, mine.digest)], [[['assigned', true, false]], undefined, ['submitted']])
  const got = await T.h.receive((await acknowledged(mine)).envelope, tick())
  assert.deepEqual([got.disposition, await status(T, mine.digest), Object.keys((await T.read()).own.acks).length, await sentOf(T)], ['unique', ['delivered'], 0, [['writing-x', 'assigned', true, true, true]]])
  // both changes are said: with the delivery, and when the holder retains its item and no longer knows of it
  assert.deepEqual([got.events.map((e) => e.type).sort(), assignments(got)], [['delivery.status', 'own.assignment'], [['assigned', true, true]]])
  const kept = await T.h.tick(tick(100 * DAY))
  assert.deepEqual([(await T.read()).outbox[mine.digest], assignments(kept), await sentOf(T)], [undefined, [['assigned', true, false]], [['writing-x', 'assigned', true, true, false]]])
})

test('the channel of a message sent elsewhere (sentChannel): the contact is the entry the tuple names, whichever tuple leads the relationship, apart or united with either head; the other entry behind the relationship and another channel are none', async () => {
  const tup = (n) => ({ ownPairLabel: 'pair/' + n, counterpartAnchor: 'did:key:z' + n, counterpartKeyAgreement: 'z6LS' + n, rkid: 'z6LSown' + n })
  let b = stateBuilder({ at: T0 })
  for (const [i, n] of ['a', 'b'].entries()) b = b.relationship('r-' + n, { contactId: 'c-' + n, tuples: [tup(n)], provenance: { kind: 'ceremony', at: T0 + i } }).entry('c-' + n)
  const apart = b.build()
  const united = (head) => unite(structuredClone(apart), 'r-a', 'r-b', head, 10n ** 18n - 1n).state
  const sent = (n, contactId) => ({ contactId, threadId: '97ab8696-3382-4cfd-91ea-c2008d49dd90', rkid: 'z6LSown' + n, envelope: { rkid: 'z6LS' + n, epk: 'e', nonce: 'n', ciphertext: 'c' } })
  const seen = []
  for (const [name, state] of [['apart', apart], ['united, a leads', united('pair/a')], ['united, b leads', united('pair/b')]]) {
    for (const n of ['a', 'b']) {
      const other = n === 'a' ? 'b' : 'a'
      const wrong = sentChannel(state, sent(n, 'c-' + other)), right = sentChannel(state, sent(n, 'c-' + n))
      seen.push([name, n, wrong.ok ? 'held' : wrong.code, right.ok ? right.contactId : right.code])
    }
  }
  assert.deepEqual(seen, ['apart', 'united, a leads', 'united, b leads'].flatMap((name) => ['a', 'b'].map((n) => [name, n, 'unknown-channel', 'c-' + n])))
  const code = (x) => { const r = sentChannel(apart, x); return r.ok ? 'held' : r.code }
  assert.deepEqual([code({ ...sent('a', 'c-a'), rkid: 'z6LSa' }), code({ ...sent('a', 'c-a'), envelope: { ...sent('a').envelope, rkid: 'z6LSb' } }), code(sent('a', 'c-x')), code({ ...sent('a', 'c-a'), threadId: 'x' })],
    ['unknown-channel', 'unknown-channel', 'unknown-contact', 'message-invalid'])
})

/** a state as the migration makes it from one of codec 12 that held `o` as an adopted item */
async function legacyOf (T, o, record) {
  const s = structuredClone(await T.read())
  s.codec = 12
  delete s.own
  s.outbox[o.digest] = { type: MSG, threadId: o.threadId, recipient: o.recipient, envelope: o.envelope, attempt: 1, history: [{ status: 'submitted', at: s.lastWhen, attempt: 1 }], expiresAt: record.body.expiresAt, adopted: true }
  return JSON.parse(encodeState(decodeState(JSON.parse(JSON.stringify(s)))))
}

test('a document adopted before codec 13 stays an outbox item and is matched to no record: records that name its document, in either order with the acknowledgement, show nothing of it, the item decides its acknowledgement, and once it is retained no acknowledgement of it is taken from the stock; a state whose adopted item an act names, or the stock does not name, is not read', async () => {
  const ends = new Set()
  for (const order of [['ack', 'records'], ['records', 'ack']]) {
    const { T, admit, write, acknowledged, tick } = await world(0x93)
    const { o, record } = await write('hello', 'writing-1')
    const s = await legacyOf(T, o, record)
    assert.deepEqual([s.codec, s.own.legacy], [MIGRATIONS[13] ? 14 : 0, [o.digest]])
    const P = await over(0x93, s)
    const ack = await acknowledged(o)
    for (const what of order) {
      if (what === 'ack') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
      else ok(await P.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
    }
    const v = await P.h.ownSent()
    ends.add(JSON.stringify([v.sent.map((x) => [x.act, x.stands, x.bound, x.acknowledged]), v.legacy.map((l) => l.status), await status(P, o.digest), Object.keys((await P.read()).own.acks).length, ownBindings(await P.read()).size]))
    // the item is retained; a second acknowledgement of the document is not judged from the stock
    await P.h.tick(tick(100 * DAY))
    const ack2 = await acknowledged(o)
    const late = ack2 ? await P.h.receive(ack2.envelope, tick()) : null
    assert.deepEqual([(await P.read()).outbox[o.digest], (await P.h.ownSent()).legacy, late === null || late.disposition === 'failed', Object.keys((await P.read()).own.acks).length], [undefined, [{ digest: o.digest, status: null }], true, 0])
    // not read: an act names the adopted item; the stock does not name it
    const named = structuredClone(s)
    const act = Object.values(named.acts)[0]
    act.outboundDigests.push(o.digest)
    await assert.rejects(() => over(0x93, named), (e) => e.code === 'shape' && /adopted/.test(e.message))
    const unnamed = structuredClone(s)
    unnamed.own.legacy = []
    await assert.rejects(() => over(0x93, unnamed), (e) => e.code === 'shape' && /legacy/.test(e.message))
  }
  assert.deepEqual([...ends], [JSON.stringify([[['writing-1', 'assigned', false, false]], ['delivered'], ['delivered'], 0, 0])])
})

test('a ground that goes and comes back: with the contradiction the document is bound to no record, and when the contradiction itself loses its ground it is bound again, acknowledged where the friend\'s acknowledgement came at any time before or between; a holder that is handed everything at once answers the same, and the same real acknowledgement is judged the same by both', async () => {
  for (const ackAt of ['early', 'between', 'late']) {
    const { T, tk, admit, admitTablet, byFounder, byTablet, write, acknowledged, reopen, tick } = await world(0x91)
    const { o, record } = await write('hello', 'writing-1')
    const before = (await T.store.read()).state
    // the tablet, admitted too, says it sent the same document; then a second admission of the tablet's id contradicts its admission
    const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'writing-t' } }, byTablet)
    const admitTablet2 = await signRecord({ ...unsigned(admitTablet), body: { ...admitTablet.body, attempt: 'pair-7', keyAgreement: admit.body.keyAgreement } }, byFounder)
    const rid = await recordId(record)
    let P = T
    const step = async (pieces) => { const r = ok(await P.h.takeOwn(pieces, { when: tick() })); P = await reopen(P); return r }
    await step({ records: [admit, admitTablet, record], envelopes: [o.envelope] })
    const ack = await acknowledged(o)
    if (ackAt === 'early') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
    const gone = await step({ records: [tabletSays] })
    assert.deepEqual([ackAt, gone.events.filter((e) => e.type === 'own.assignment' && e.act === 'writing-1').map((e) => [e.stands, e.bound, e.acknowledged]), (await sentOf(P)).map((x) => [x[1], x[3], x[4]])], [ackAt, [['contradicted', false, false]], [['contradicted', false, false], ['contradicted', false, false]]])
    if (ackAt === 'between') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
    const back = await step({ records: [admitTablet2] })
    assert.deepEqual([ackAt, back.events.filter((e) => e.type === 'own.assignment' && e.act === 'writing-1').map((e) => [e.stands, e.bound, e.acknowledged])], [ackAt, [['assigned', true, ackAt !== 'late']]])
    // the other holder: everything at once
    const F = await over(0x91, before)
    ok(await F.h.takeOwn({ records: [admitTablet2, tabletSays, record, admitTablet, admit], envelopes: [o.envelope] }, { when: tick() }))
    // the same real acknowledgement: taken by both (the first knows it already where it came before)
    const first = await P.h.receive(ack.envelope, tick()), second = await F.h.receive(ack.envelope, tick())
    assert.deepEqual([ackAt, first.disposition, second.disposition], [ackAt, ackAt === 'late' ? 'unique' : 'duplicate-known', 'unique'])
    assert.equal(await asked(P), await asked(F))
    assert.deepEqual((await sentOf(P)).find((x) => x[0] === 'writing-1'), ['writing-1', 'assigned', true, true, true])
  }
})

test('the ground changes under the same document: the first device\'s admission is contradicted while another admitted device\'s record names the document on another thread. The document is bound to the second record; the friend\'s acknowledgement of the first thread is a fact and confirms nothing of that binding, whether it came before the change or after', async () => {
  const { T, tk, admit, admitTablet, byFounder, byTablet, write, acknowledged } = await world(0x92)
  const { o, record } = await write('hello', 'writing-1')
  const ack = await acknowledged(o)
  const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'writing-t', threadId: '33333333-3333-4333-8333-333333333333' } }, byTablet)
  // one call: the laptop's admission is contradicted (a second admission of its id, under a key of its own), the tablet is admitted and says it sent the document on another thread
  const lk2 = await signRecord({ ...unsigned(admit), body: { ...admit.body, attempt: 'pair-8', keyAgreement: tk.keyAgreement } }, byFounder)
  const before = (await T.store.read()).state
  const ends = new Set()
  for (const ackAt of ['before', 'after']) {
    const F = await over(0x92, before)
    let t = T0 + 9_000_000
    ok(await F.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: (t += 1000) }))
    if (ackAt === 'before') {
      assert.equal((await F.h.receive(ack.envelope, (t += 1000))).disposition, 'unique')
      assert.deepEqual(await sentOf(F), [['writing-1', 'assigned', true, true, true]])
    }
    const r = ok(await F.h.takeOwn({ records: [lk2, admitTablet, tabletSays] }, { when: (t += 1000) }))
    assert.deepEqual([ackAt, assignments(r).sort()], [ackAt, [['assigned', true, false], ['without-ground', false, false]]])
    if (ackAt === 'after') assert.deepEqual([(await F.h.receive(ack.envelope, (t += 1000))).disposition], ['unique'])
    const P = await over(0x92, (await F.store.read()).state)
    assert.deepEqual([(await sentOf(P)).map((x) => [x[0], x[1], x[3], x[4]]).sort(), ownBindings(await P.read()).get(o.digest).threadId, await status(P, o.digest)],
      [[['writing-1', 'without-ground', false, false], ['writing-t', 'assigned', true, false]], '33333333-3333-4333-8333-333333333333', []])
    ends.add(await asked(P))
  }
  assert.equal(ends.size, 1)
})

test('one piece that cannot be read is that piece\'s alone, each piece is read from the list once, and a call that hands in too much is read not at all; what cannot be completed yet has a small room of its own: sent records without their admission, envelopes no record names', async () => {
  const { T, admit, byLaptop, write, tick } = await world(0x94)
  const { o, record } = await write('hello', 'writing-1')
  const holes = [admit, , { v: 'x-own-log/0.1', act: 'a\ud800' }, record]   // eslint-disable-line no-sparse-arrays
  const r = ok(await T.h.takeOwn({ records: holes, envelopes: [{ ...o.envelope, epk: 'e\ud800' }, o.envelope] }, { when: tick() }))
  assert.deepEqual([r.detail.records.map((x) => x.outcome), r.detail.envelopes.map((x) => x.outcome), await sentOf(T)], [['kept', 'invalid', 'invalid', 'kept'], ['invalid', 'kept'], [['writing-1', 'assigned', true, true, false]]])
  let readCount = 0
  const watched = Array.from({ length: 65 }, () => { const x = {}; Object.defineProperty(x, 'v', { enumerable: true, get: () => { readCount++; return 'x' } }); return x })
  assert.deepEqual([await T.h.takeOwn({ records: watched }, { when: tick() }), readCount], [{ ok: false, code: 'own-too-many' }, 0])
  // too many envelopes beside one record: the record is not read either
  assert.deepEqual([await T.h.takeOwn({ records: [watched[0]], envelopes: new Array(65).fill(o.envelope) }, { when: tick() }), readCount], [{ ok: false, code: 'own-too-many' }, 0])
  // a piece that makes its list longer while it is read: only the places counted at first are read
  const growing = []
  const grower = {}
  Object.defineProperty(grower, 'v', { enumerable: true, get: () => { for (let i = 0; i < 65; i++) growing.push(admit); return 'x' } })
  growing.push(grower)
  const grown = ok(await T.h.takeOwn({ records: growing }, { when: tick() }))
  assert.deepEqual([grown.detail.records.length, growing.length], [1, 66])
  // a list that answers differently each time a place is read: every place is read once, and what was read is what is judged
  const reads = [0, 0]
  const shifting = [admit, admit]
  for (const i of [0, 1]) Object.defineProperty(shifting, i, { enumerable: true, get: () => (reads[i]++ === 0 ? admit : undefined) })
  const sh = ok(await T.h.takeOwn({ records: shifting }, { when: tick() }))
  assert.deepEqual([sh.detail.records.map((x) => x.outcome), reads], [['duplicate', 'duplicate'], [1, 1]])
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
  assert.deepEqual((await sentOf(T)).find((x) => x[0] === 'writing-2'), ['writing-2', 'assigned', true, true, false])
  void byLaptop
})

test('the channels change, not the stock: two contacts are merged, and a sent record that names the one with the channel of the other is bound from then on; in either order of merging and taking the answer is the same, the merge says the change, and the same real acknowledgement is judged the same', async () => {
  const { T, a, byLaptop, admit, write, acknowledged, tick } = await world(0x97)
  const C = await person(0x99)
  ok(await C.h.foundPersonalCommunity({ name: 'C' }, opts(T0)))
  const { a: c } = await met(T, C, tick())
  const { o, record } = await write('hello', 'writing-1')
  const crossed = await signRecord({ ...unsigned(record), body: { ...record.body, contactId: c.id } }, byLaptop)
  const ack = await acknowledged(o)
  const before = (await T.store.read()).state
  const ends = new Set()
  for (const order of [['take', 'merge'], ['merge', 'take']]) {
    let F = await over(0x97, before)
    let t = T0 + 9_000_000
    const said = []
    for (const what of order) {
      const r = what === 'take' ? ok(await F.h.takeOwn({ records: [admit, crossed], envelopes: [o.envelope] }, { when: (t += 1000) })) : ok(await F.h.merge([a.id, c.id], opts((t += 1000))))
      said.push(...assignments(r))
      F = await over(0x97, (await F.store.read()).state)
    }
    assert.deepEqual([order.join(), said], [order.join(), order[0] === 'take' ? [['assigned', false, false], ['assigned', true, false]] : [['assigned', true, false]]])
    assert.deepEqual([order.join(), (await F.h.receive(ack.envelope, (t += 1000))).disposition, await sentOf(F), await status(F, o.digest)], [order.join(), 'unique', [['writing-1', 'assigned', true, true, true]], []])
    ends.add(await asked(F))
  }
  assert.equal(ends.size, 1)
})

test('the contact of a message another device sent leaves: the act goes through with the invariants on, the record and an acknowledgement that came before stay facts, the document is bound to nothing, and the departure says so; taking after the departure answers the same. An acknowledgement that comes after the departure has no channel to be judged on and is refused: the one difference, in the facts', async () => {
  const { T, a, admit, write, acknowledged } = await world(0x98)
  const { o, record } = await write('hello', 'writing-1')
  const ack = await acknowledged(o)
  const before = (await T.store.read()).state
  const ends = new Set()
  const facts = []
  for (const order of [['take', 'ack', 'depart'], ['depart', 'take', 'ack'], ['take', 'depart', 'ack']]) {
    let F = await over(0x98, before)
    let t = T0 + 9_000_000
    const said = []
    let left = false
    for (const what of order) {
      if (what === 'ack') assert.deepEqual([order.join(), (({ disposition, reason }) => [disposition, reason])(await F.h.receive(ack.envelope, (t += 1000)))], [order.join(), left ? ['failed', 'validation-failed'] : ['unique', undefined]])
      else said.push(...assignments(what === 'take' ? ok(await F.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: (t += 1000) })) : ok(await F.h.depart(a.id, opts((t += 1000))))))
      if (what === 'depart') left = true
      F = await over(0x98, (await F.store.read()).state)
    }
    assert.deepEqual([order.join(), said], [order.join(), order[0] === 'take' ? [['assigned', true, false], ['assigned', false, false]] : [['assigned', false, false]]])
    assert.deepEqual([order.join(), await sentOf(F), await status(F, o.digest)], [order.join(), [['writing-1', 'assigned', true, false, false]], []])
    const s = await F.read()
    facts.push(Object.keys(s.own.acks).length)
    ends.add(JSON.stringify([Object.keys(s.own.records).sort(), Object.keys(s.own.envelopes), await sentOf(F)]))
  }
  assert.deepEqual([ends.size, facts], [1, [1, 0, 0]])
})

test('after the holder\'s retention (100 days): the acknowledged message stays acknowledged, a contradiction and its resolution handed in together or apart answer the same, and the same acknowledgement, come again after its cache entry was retained, completes again in both as the same fact of the later time, with nothing new said', async () => {
  const { T, tk, admit, admitTablet, byFounder, byTablet, write, acknowledged } = await world(0x9a)
  const { o, record } = await write('hello', 'writing-1')
  const ack = await acknowledged(o)
  const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'writing-t' } }, byTablet)
  const admitTablet2 = await signRecord({ ...unsigned(admitTablet), body: { ...admitTablet.body, attempt: 'pair-7', keyAgreement: admit.body.keyAgreement } }, byFounder)
  const before = (await T.store.read()).state
  const ends = new Set()
  for (const split of [false, true]) {
    const F = await over(0x9a, before)
    let t = T0 + 9_000_000
    ok(await F.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: (t += 1000) }))
    assert.equal((await F.h.receive(ack.envelope, (t += 1000))).disposition, 'unique')
    await F.h.tick((t += 100 * DAY))
    assert.deepEqual([Object.keys((await F.read()).effects).length, Object.keys((await F.read()).own.acks).length, await sentOf(F)], [0, 1, [['writing-1', 'assigned', true, true, true]]])
    if (split) for (const r of [admitTablet, tabletSays, admitTablet2]) ok(await F.h.takeOwn({ records: [r] }, { when: (t += 1000) }))
    else ok(await F.h.takeOwn({ records: [admitTablet, tabletSays, admitTablet2] }, { when: (t += 1000) }))
    const again = await F.h.receive(ack.envelope, (t += 1000))
    assert.deepEqual([split, again.disposition, again.events, Object.keys((await F.read()).own.acks).length, await status(F, o.digest)], [split, 'unique', [], 1, []])
    assert.equal((await F.h.receive(ack.envelope, (t += 1000))).disposition, 'duplicate-known')
    ends.add(await asked(F))
  }
  assert.equal(ends.size, 1)
})

test('an acknowledgement before its record: it is a document of the friend accepted on the tuple, so a tuple that was not ready is ready after it (a real send goes through), whether the record comes before, after or never; it waits 30 days for its record, and a record that comes later than that finds it gone, whenever retention ran', async () => {
  const { T, a, admit, write, acknowledged } = await world(0x9b)
  const { o, record } = await write('hello', 'writing-1')
  const ack = await acknowledged(o)
  // the phone as it would be had no document of the friend been accepted on the tuple yet
  const before = structuredClone((await T.store.read()).state)
  const unready = JSON.parse(encodeState(decodeState(before)))
  unready.messages.ready = []
  const sends = async (F, t) => { const r = await F.h.sendMessage(a.id, 'own words', opts(t)); return r.ok ? 'sent' : r.code }
  const seen = []
  for (const order of [['admit'], ['admit', 'ack'], ['admit', 'ack', 'record'], ['admit', 'record', 'ack']]) {
    const F = await over(0x9b, unready)
    let t = T0 + 9_000_000
    for (const what of order) {
      if (what === 'ack') assert.equal((await F.h.receive(ack.envelope, (t += 1000))).disposition, 'unique')
      else ok(await F.h.takeOwn(what === 'admit' ? { records: [admit] } : { records: [record], envelopes: [o.envelope] }, { when: (t += 1000) }))
    }
    seen.push([order.join(), await sends(F, (t += 1000)), (await sentOf(F)).map((x) => x[4])])
  }
  assert.deepEqual(seen, [['admit', 'not-ready', []], ['admit,ack', 'sent', []], ['admit,ack,record', 'sent', [true]], ['admit,record,ack', 'sent', [true]]])
  // the wait: the record within 30 days, at 30 days, and after; with retention run in between or not
  const ends = []
  for (const [after, ticked] of [[29 * DAY, false], [29 * DAY, true], [ACK_LIMITS.waitMs, false], [ACK_LIMITS.waitMs + 1, false], [ACK_LIMITS.waitMs + 1, true], [31 * DAY, true]]) {
    const F = await over(0x9b, before)
    const t0 = T0 + 9_000_000
    ok(await F.h.takeOwn({ records: [admit] }, { when: t0 - 1000 }))
    assert.equal((await F.h.receive(ack.envelope, t0)).disposition, 'unique')
    if (ticked) await F.h.tick(t0 + after - 1)
    ok(await F.h.takeOwn({ records: [record], envelopes: [o.envelope] }, { when: t0 + after }))
    const acknowledgedThen = (await sentOf(F))[0][4]
    await F.h.tick(t0 + 60 * DAY)
    ends.push([after <= ACK_LIMITS.waitMs, acknowledgedThen, (await sentOf(F))[0][4], Object.keys((await F.read()).own.acks).length])
  }
  assert.deepEqual(ends, [[true, true, true, 1], [true, true, true, 1], [true, true, true, 1], [false, false, false, 0], [false, false, false, 0], [false, false, false, 0]])
})

test('the limits of the acknowledgements: of documents no record names on the channel, eight wait per channel and the ninth is not taken (rate-limited, nothing cached: it can come again, and is taken once the others have gone)', async () => {
  const { T, B, a, admit, write, tick } = await world(0x9c)
  ok(await T.h.takeOwn({ records: [admit] }, { when: tick() }))
  // nine messages of the laptop, none of whose records the phone has; the friend acknowledges each
  const acks = []
  for (let i = 0; i < 9; i++) {
    const { o } = await write('m' + i, 'writing-' + i)
    acks.push((await B.h.receive(o.envelope, tick())).outbound.find((x) => x.type.includes('delivery-ack')))
  }
  const got = []
  const start = tick()
  for (const k of acks) got.push((({ disposition, reason, stage }) => [disposition, reason, stage])(await T.h.receive(k.envelope, tick())))
  assert.deepEqual([got.slice(0, 8).every((g) => g[0] === 'unique'), got[8], Object.keys((await T.read()).own.acks).length], [true, ['failed', 'rate-limited', 9], 8])
  assert.equal(Object.hasOwn((await T.read()).effects, acks[8].digest), false)
  // after the wait of the first eight, retention lets them go, and the ninth is taken
  await T.h.tick(start + ACK_LIMITS.waitMs + DAY)
  assert.equal(Object.keys((await T.read()).own.acks).length, 0)
  assert.equal((await T.h.receive(acks[8].envelope, tick())).disposition, 'unique')
  void a
})

/** acknowledgements made as a counterpart makes them, on the tuple of one of the holder's own receive key ids */
async function forger (T, rkid, tick) {
  const { ackDocument, ackKeyOf, macAck } = await import('../dist/ack.js')
  const { seal } = await import('../dist/delivery.js')
  const { xRawOfMk } = await import('../dist/crypto.js')
  const s = await T.read()
  const tuple = Object.values(s.relationships).flatMap((r) => r.tuples).find((x) => x.rkid === rkid)
  const label = s.addresses.keys[rkid].label
  const mine = (await T.keys.anchorOf(label)).anchor
  const shared = (await T.keys.agree(rkid, xRawOfMk(tuple.counterpartKeyAgreement), () => ({ status: 'live', label }))).shared
  let n = 0
  return async ({ issuer = tuple.counterpartAnchor, key, threadId, ref }) => {
    const doc = await macAck(ackDocument({ id: `00000000-0000-4000-8000-${rkid.length % 10}${String(++n).padStart(11, '0')}`, issuer, recipient: mine, threadId, issuedAt: new Date(tick()).toISOString(), ref }), key ?? await ackKeyOf(shared, issuer, mine))
    return seal(doc, rkid)
  }
}
const res = async (P, env, when) => (({ disposition, reason, stage }) => [disposition, reason, stage])(await P.h.receive(env, when))
const thread = (i) => `5555555${i}-5555-4555-8555-555555555555`

test('an acknowledgement of a document sent elsewhere is judged against the arrival tuple: made as the friend makes it, it is taken; under another key, or with another issuer than the tuple\'s counterpart, it is not. A further one judged on the same is the same fact, of the later time; of one document on one channel eight facts are kept and the next is not taken', async () => {
  const { T, admit, write, tick } = await world(0x9d)
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  const make = await forger(T, o.recipient.rkid, tick)
  const forged = (x = {}) => make({ threadId: o.threadId, ref: o.digest, ...x })
  assert.deepEqual(await res(T, await forged({ key: new Uint8Array(32).fill(7) }), tick()), ['failed', 'validation-failed', 8])
  assert.deepEqual(await res(T, await forged({ issuer: 'did:key:z6Mk' + 'A'.repeat(44) }), tick()), ['failed', 'validation-failed', 8])
  assert.deepEqual([Object.keys((await T.read()).own.acks).length, (await sentOf(T))[0][4]], [0, false])
  assert.deepEqual([await res(T, await forged(), tick()), Object.keys((await T.read()).own.acks).length, (await sentOf(T))[0][4]], [['unique', undefined, undefined], 1, true])
  const first = Object.values((await T.read()).own.acks)[0].at
  // judged on the same again (another document): accepted, the same fact, of the later time
  const again = await T.h.receive(await forged(), tick())
  const facts = Object.values((await T.read()).own.acks)
  assert.deepEqual([again.disposition, again.events, facts.length, facts[0].at > first], ['unique', [], 1, true])
  // of this document on other threads: seven more are kept, the next is not taken
  for (let i = 0; i < 7; i++) assert.deepEqual(await res(T, await forged({ threadId: thread(i) }), tick()), ['unique', undefined, undefined])
  assert.deepEqual([await res(T, await forged({ threadId: thread(8) }), tick()), Object.keys((await T.read()).own.acks).length, (await sentOf(T))[0][4]], [['failed', 'rate-limited', 9], 8, true])  // one judged on the same as a fact that is kept takes no room, also then
  assert.deepEqual([await res(T, await forged(), tick()), Object.keys((await T.read()).own.acks).length], [['unique', undefined, undefined], 8])
})

test('what one counterpart acknowledges takes no room of another\'s: eight acknowledgements of the document on another contact\'s channel, and then the friend\'s real one. With the sent record before them or after, the real one is taken and confirms, the other contact\'s ninth is not taken, and the facts are the same; none of the eight ever counts for the document', async () => {
  const { T, admit, write, acknowledged, tick } = await world(0x9e)
  const C = await person(0xa0)
  ok(await C.h.foundPersonalCommunity({ name: 'C' }, opts(T0)))
  const { a: c } = await met(T, C, tick())
  const { o, record } = await write('hello', 'writing-1')
  const ack = await acknowledged(o)
  ok(await T.h.takeOwn({ records: [admit] }, { when: tick() }))
  const before = (await T.store.read()).state
  const rkidC = Object.values(before.relationships).filter((r) => r.contactId === c.id || (before.contacts[c.id]?.relIds ?? []).includes(r.id)).flatMap((r) => r.tuples)[0].rkid
  assert.notEqual(rkidC, o.recipient.rkid)
  const make = await forger(T, rkidC, tick)
  const others = []
  for (let i = 0; i < 9; i++) others.push(await make({ threadId: thread(i), ref: o.digest }))
  const ends = new Set()
  for (const order of [['record', 'others', 'real'], ['others', 'real', 'record'], ['others', 'record', 'real']]) {
    const F = await over(0x9e, before)
    let t = T0 + 9_000_000
    for (const what of order) {
      if (what === 'record') ok(await F.h.takeOwn({ records: [record], envelopes: [o.envelope] }, { when: (t += 1000) }))
      else if (what === 'real') assert.deepEqual([order.join(), await res(F, ack.envelope, (t += 1000))], [order.join(), ['unique', undefined, undefined]])
      else {
        const got = []
        for (const e of others) got.push((await res(F, e, (t += 1000))).slice(0, 2).join())
        assert.deepEqual([order.join(), got], [order.join(), [...new Array(8).fill('unique,'), 'failed,rate-limited']])
      }
    }
    assert.deepEqual([order.join(), await sentOf(F), Object.keys((await F.read()).own.acks).length], [order.join(), [['writing-1', 'assigned', true, true, true]], 9])
    ends.add(await asked(F))
    // the eight wait their time and go; the real one, named on its channel, stays
    await F.h.tick(t + ACK_LIMITS.waitMs + DAY)
    assert.deepEqual([order.join(), Object.keys((await F.read()).own.acks).length, (await sentOf(F))[0][4]], [order.join(), 1, true])
  }
  assert.equal(ends.size, 1)
})

test('two acknowledgements judged on the same, in either order: one fact, the same in both; and the wait counts from the later of them, so a record that comes 31 days after the first and two days after the second finds the message acknowledged, as it would without the first', async () => {
  const { T, admit, write, tick } = await world(0x9f)
  const { o, record } = await write('hello', 'writing-1')
  ok(await T.h.takeOwn({ records: [admit] }, { when: tick() }))
  const before = (await T.store.read()).state
  const make = await forger(T, o.recipient.rkid, tick)
  const A = await make({ threadId: o.threadId, ref: o.digest }), B = await make({ threadId: o.threadId, ref: o.digest })
  const ends = new Set()
  for (const order of [[A, B], [B, A]]) {
    const F = await over(0x9f, before)
    let t = T0 + 9_000_000
    ok(await F.h.takeOwn({ records: [record], envelopes: [o.envelope] }, { when: (t += 1000) }))
    for (const e of order) assert.equal((await F.h.receive(e, (t += 1000))).disposition, 'unique')
    ends.add(await asked(F))
  }
  assert.equal(ends.size, 1)
  const seen = []
  for (const withFirst of [true, false]) {
    const F = await over(0x9f, before)
    const t0 = T0 + 9_000_000
    if (withFirst) assert.equal((await F.h.receive(A, t0)).disposition, 'unique')
    assert.equal((await F.h.receive(B, t0 + 29 * DAY)).disposition, 'unique')
    ok(await F.h.takeOwn({ records: [record], envelopes: [o.envelope] }, { when: t0 + 31 * DAY }))
    await F.h.tick(t0 + 90 * DAY)
    seen.push([(await sentOf(F))[0][4], Object.keys((await F.read()).own.acks).length])
  }
  assert.deepEqual(seen, [[true, 1], [true, 1]])
})
