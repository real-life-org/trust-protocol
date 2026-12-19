// own-versions — the profile x-own-log changes its version (0.1 → 0.2), and
// a reader for the old stock. The device that reads 0.1 alone is the
// published library 0.50.0 (the dev dependency `rltp-0-50`), not a switch in
// this one: its holder founds, meets and keeps under codec 13, and this
// library opens what it wrote.
//
// What is shown: a record of 0.2 names a parent of 0.1 by the parent's own
// id; a device of this library takes the whole stock of a device of 0.50.0
// and shows the message once; what 0.50.0 kept unchecked is read by the
// next takeOwn, of the time of that act; one sending said in both versions
// is one row; a contradiction across the versions is one, in every order;
// and the friend's late acknowledgement finds the message throughout.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as old from 'rltp-0-50'
import * as oldTesting from 'rltp-0-50/testing'
import * as oldOwn from 'rltp-0-50/own-log'
import * as lib from '../dist/index.js'
import * as libTesting from '../dist/testing.js'
import { OWN_LOG, OWN_LOG_2, envelopeHash, read, recordId, signRecord } from '../dist/own-log.js'
import { jcs } from '../dist/core.js'
import { T0, met, opts } from './holder-fixture.mjs'
import { MSG, forger, ok, perms, sentAtOf } from './own-fixture.mjs'

const NEW = { ...lib, ...libTesting }
const OLD = { ...old, ...oldTesting }
const te = new TextEncoder()
const DAY = 24 * 60 * 60 * 1000

/** A holder of one library over a store of that library. */
async function person (L, fill, state) {
  const store = new L.InMemoryStore()
  if (state !== undefined) await store.commit(null, state)
  const keys = L.seedKeys(new Uint8Array(64).fill(fill))
  const h = await L.createHolder({ store, keys }, { invariants: true })
  return { h, store, keys, fill, L, read: async () => (await store.read()).state }
}
/** The same store opened again, by the library named (the same one, or after an update the new one). */
const reopened = async (P, L = P.L) => person(L, P.fill, (await P.store.read()).state)
const rows = async (P) => (await P.h.ownSent()).sent.map((s) => [s.act, s.stands, s.bound, s.acknowledged, s.statements.map((st) => st.records.map((r) => [r.v, r.stands]).sort())])
const brief = async (P) => (await P.h.ownSent()).sent.map((s) => [s.act, s.stands, s.bound, s.acknowledged])
const assignments = (r) => r.events.filter((e) => e.type === 'own.assignment').map((e) => [e.act, e.stands, e.bound, e.acknowledged])
const outcomes = (xs) => xs.map((x) => x.outcome + (x.why ? ':' + x.why : '') + (x.limit ? ':' + x.limit : ''))
/** what can be asked of a holder about the own devices' messages, and the facts under it, but for times */
const asked = async (P) => { const s = await P.read(); return jcs([Object.entries(s.own.records).map(([k, r]) => [k, r.raw, r.v]).sort(), Object.keys(s.own.envelopes).sort(), Object.keys(s.own.acks).sort(), await P.h.ownSent(), Object.keys(s.outbox).sort()]) }

/** The phone T of 0.50.0 founded its community, met the friend B and named
 *  its devices; nothing is in its stock yet. `phone`, `laptop`, `tablet`
 *  open a copy of T's store from then, each with the library named. */
async function world (fill) {
  let clock = T0 + 1_000_000
  const tick = (n = 10_000) => (clock += n)
  const T = await person(OLD, fill)
  ok(await T.h.foundPersonalCommunity({ name: 'T' }, opts(T0)))
  const B = await person(NEW, fill + 1)
  ok(await B.h.foundPersonalCommunity({ name: 'B' }, opts(T0)))
  const { a } = await met(T, B, T0 + 10_000)
  ok(await T.h.addDevice('laptop', opts(tick())))
  ok(await T.h.addDevice('tablet', opts(tick())))
  const start = await T.read()
  assert.equal(start.codec, 13, 'the published library writes codec 13')
  const root = oldOwn.ownRootOf(start)
  const context = OLD.communityLabel(root.group, 1)
  const dk = ok(await T.h.deviceKey('laptop', context))
  const tk = ok(await T.h.deviceKey('tablet', context))
  const founderLabel = start.groups[root.group].memberLabel
  const by = { founder: (b) => T.keys.sign(founderLabel, b), laptop: (b) => T.keys.sign(dk.label, b), tablet: (b) => T.keys.sign(tk.label, b) }
  const admitOf = (v, k, deviceId, attempt) => signRecord({ v, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: k.device, keyAgreement: k.keyAgreement, deviceId, attempt } }, by.founder)
  const admit = await admitOf(OWN_LOG, dk, 'dev-laptop', 'pair-1')
  const device = (L) => person(L, fill, start)
  /** a device seals a message; `said` is everything a sent record says of it, from what the holder holds */
  async function send (P, text, act) {
    const sent = ok(await P.h.sendMessage(a.id, text, opts(tick(), { actId: act })))
    const o = sent.outbound.find((x) => x.type === MSG)
    return { o, said: await saidOf(P, act, text) }
  }
  /** what a sent record says of an act, from the holder's own state alone (and the text, which the app holds):
   *  the same whenever it is asked, and whichever library opened the store */
  async function saidOf (P, act, text) {
    const replay = await P.h.replay(act, clock)
    const e = replay.result.events.find((x) => x.type === 'message.sent')
    const item = (await P.read()).outbox[e.digest]
    return {
      act, contactId: e.contactId, digest: e.digest, threadId: item.threadId, rkid: item.recipient.rkid, keyAgreement: item.envelope.rkid,
      envelope: await envelopeHash(item.envelope), expiresAt: item.expiresAt, mid: e.mid, sentAt: sentAtOf(item.history[0].at), text: await lib.digestBytes(te.encode(text)),
    }
  }
  const sentOf = async (v, said, parent = admit, key = dk, sign = by.laptop) => signRecord({ v, kind: 'message.sent', group: root.group, parents: [await recordId(parent)], signer: key.device, body: said }, sign)
  /** the friend takes an envelope and gives its acknowledgement */
  async function acknowledged (o) {
    const got = await B.h.receive(o.envelope, tick())
    return got.outbound.find((x) => x.type.includes('delivery-ack'))
  }
  return { T, B, a, root, dk, tk, by, admit, admitOf, device, send, saidOf, sentOf, acknowledged, tick, now: () => clock, at: (t) => (clock = t) }
}

test('the same record in both versions: other bytes, another id, one reading; a record of 0.2 is closed in its own form, and signRecord signs the version the draft names', async () => {
  const { admit, admitOf, dk, device, send, sentOf } = await world(0x21)
  const L = await device(NEW)
  const { said } = await send(L, 'hello', 'writing-1')
  const r1 = await sentOf(OWN_LOG, said), r2 = await sentOf(OWN_LOG_2, said)
  assert.deepEqual([Object.keys(r1).sort(), Object.keys(r2).sort()], [['body', 'group', 'kind', 'parents', 'sig', 'signer', 'v'], ['by', 'claims', 'community', 'prev', 'proof', 'type', 'v']])
  assert.deepEqual([r2.type, r2.prev, r2.claims.expiresAtMs, 'expiresAt' in r2.claims], ['sent', [await recordId(admit)], said.expiresAt, false])
  assert.notEqual(await recordId(r1), await recordId(r2))
  const a = read(r1), b = read(r2)
  assert.deepEqual([a.form, b.form, b.record.v, b.record.kind], ['ok', 'ok', OWN_LOG_2, 'message.sent'])
  assert.deepEqual(b.record.body, a.record.body, 'one content, whatever the version names its members')
  assert.equal(new TextDecoder().decode(b.bytes).startsWith(OWN_LOG_2 + '\n{'), true)
  const a2 = await admitOf(OWN_LOG_2, dk, 'dev-laptop', 'pair-1')
  assert.deepEqual([a2.type, read(a2).record.body], ['admit', read(admit).record.body])
  // closed: the names of the other version, a member more, the content's member under the old name
  for (const bad of [{ ...r2, kind: 'message.sent' }, { ...r2, sig: r2.proof }, { ...r1, v: OWN_LOG_2 }, { ...r2, v: OWN_LOG }, { ...r2, claims: { ...r2.claims, expiresAt: 1 } },
    { ...r2, claims: { ...said } }, { ...r2, type: 'message.sent' }, { ...r2, prev: [] }, { ...a2, prev: r2.prev }]) assert.equal(read(bad).form, 'malformed', JSON.stringify(Object.keys(bad)))
  // the published library keeps a record of 0.2 as one it does not read
  assert.deepEqual([oldOwn.read(r2).form, oldOwn.read(r1).form], ['unsupported', 'ok'])
})

test('a sent record of 0.2 names the admission of 0.1 by its own id. Admission, sent record, envelope and the friend\'s acknowledgement in every order, each alone, the holder opened again after every step: one row, bound and acknowledged; the laptop has its own record in its own stock, and the message is one row there too', async () => {
  const ends = new Set()
  let orders = 0
  const { admit, device, send, sentOf, acknowledged, tick } = await world(0x22)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const record = await sentOf(OWN_LOG_2, said)
  const ack = await acknowledged(o)
  for (const p of perms(['admit', 'record', 'envelope', 'ack'])) {
    let P = await device(NEW)
    let again = false
    for (const x of p) {
      if (x === 'ack') {
        // (before the stock holds an admission the holder receives as one without other devices does: the carrier keeps it)
        const got = await P.h.receive(ack.envelope, tick())
        if (p.indexOf('admit') < p.indexOf('ack')) assert.equal(got.disposition, 'unique', p.join()); else { assert.notEqual(got.disposition, 'unique'); again = true }
      } else ok(await P.h.takeOwn(x === 'envelope' ? { envelopes: [o.envelope] } : { records: [x === 'admit' ? admit : record] }, { when: tick() }))
      P = await reopened(P)
      if (x === 'record' && p.indexOf('admit') > p.indexOf('record')) assert.deepEqual((await rows(P))[0].slice(0, 2), ['writing-1', 'waiting'])
    }
    if (again) assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique', p.join())
    assert.deepEqual(await rows(P), [['writing-1', 'assigned', true, true, [[[OWN_LOG_2, 'assigned']]]]], p.join())
    assert.deepEqual([Object.hasOwn((await P.read()).outbox, o.digest), (await P.h.resume(tick())).outbound.filter((x) => x.digest === o.digest).length], [false, 0])
    const view = (await P.h.ownSent()).sent[0]
    assert.deepEqual([view.digest, view.statements[0].records[0].parent, view.statements[0].records[0].id], [o.digest, await recordId(admit), await recordId(record)])
    ends.add(await asked(P))
    orders++
    // the laptop: its own record in its own stock; one row, the document its own outbox item's
    if (orders === 1) {
      ok(await L.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
      assert.deepEqual(await brief(L), [['writing-1', 'assigned', true, false]])
      assert.equal((await L.h.receive(ack.envelope, tick())).disposition, 'unique')
      assert.deepEqual([await brief(L), Object.keys((await L.read()).own.acks).length], [[['writing-1', 'assigned', true, true]], 0])
    }
  }
  assert.deepEqual([orders, ends.size], [24, 1])
})

test('a fresh device takes the stock of a device of 0.50.0: the old admission, the old sent record, the original envelope, byte for byte as the phone holds them; it shows the message once, and the friend\'s acknowledgement that comes to it afterwards is judged there', async () => {
  const { T, a, admit, device, send, sentOf, acknowledged, tick } = await world(0x23)
  const L = await device(OLD)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const record = await sentOf(OWN_LOG, said)
  const took = ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual(took.events.filter((e) => e.type === 'own.assignment').map((e) => [e.record, e.stands]), [[await recordId(record), 'assigned']])
  const held = (await T.read()).own
  // the tablet: this library, its own store; it writes 0.2 from now on, and reads what the phone holds
  let Tab = await device(NEW)
  ok(await Tab.h.takeOwn({ records: Object.values(held.records).map((r) => JSON.parse(r.raw)), envelopes: Object.values(held.envelopes).map((e) => e.envelope) }, { when: tick() }))
  Tab = await reopened(Tab)
  const mine = (await Tab.read()).own
  assert.deepEqual(Object.fromEntries(Object.entries(mine.records).map(([k, r]) => [k, [r.raw, r.v]])), Object.fromEntries(Object.entries(held.records).map(([k, r]) => [k, [r.raw, r.v]])))
  assert.deepEqual(Object.keys(mine.envelopes), Object.keys(held.envelopes))
  assert.deepEqual(await rows(Tab), [['writing-1', 'assigned', true, false, [[[OWN_LOG, 'assigned']]]]])
  assert.equal((await Tab.h.receive((await acknowledged(o)).envelope, tick())).disposition, 'unique')
  Tab = await reopened(Tab)
  assert.deepEqual(await rows(Tab), [['writing-1', 'assigned', true, true, [[[OWN_LOG, 'assigned']]]]])
  // and the phone, updated. Its journal of codec 13 holds an assignment in the form of that codec (the contact
  // left, an act of the person): the state opens, the act replays as it was journaled, and the next commit keeps it
  const left = ok(await T.h.depart(a.id, opts(tick(), { actId: 'leaving' })))
  assert.deepEqual(left.events.filter((e) => e.type === 'own.assignment').map((e) => [e.record, e.bound]), [[await recordId(record), false]])
  let P = await reopened(T, NEW)
  const replayed = async () => (await P.h.replay('leaving', tick())).result.events.filter((e) => e.type === 'own.assignment').map((e) => [e.record, e.device, e.bound])
  assert.deepEqual(await replayed(), [[await recordId(record), undefined, false]])
  assert.deepEqual(await brief(P), [['writing-1', 'assigned', false, false]])
  ok(await P.h.addDevice('desk', opts(tick())))
  P = await reopened(P)
  assert.deepEqual([(await P.read()).codec, await replayed(), await brief(P)], [lib.CODEC, [[await recordId(record), undefined, false]], [['writing-1', 'assigned', false, false]]])
})

test('a device of 0.50.0 is handed a sent record of 0.2: it keeps it unchecked, shows no row, and takes the friend\'s acknowledgement as a fact that waits. The same store opened by this library: the next takeOwn reads the record, and the message is there once, bound and acknowledged; a second takeOwn changes nothing. The same with the acknowledgement after the update', async () => {
  for (const ackAt of ['before', 'after']) {
    const { T, admit, device, send, sentOf, acknowledged, tick } = await world(0x24)
    const L = await device(NEW)
    const { o, said } = await send(L, 'hello', 'writing-1')
    const record = await sentOf(OWN_LOG_2, said)
    const ack = await acknowledged(o)
    const took = ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
    assert.deepEqual([outcomes(took.detail.records), took.detail.records[1].key.slice(0, 4)], [['kept', 'kept'], 'raw:'])
    assert.deepEqual([(await T.h.ownSent()).unread, (await T.h.ownSent()).sent], [1, []])
    if (ackAt === 'before') assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
    // the update
    let P = await reopened(T, NEW)
    const before = await P.h.ownSent()
    assert.deepEqual([before.unread, before.unreadVersions, before.sent], [1, { [OWN_LOG_2]: 1 }, []])
    const when = tick()
    const reread = ok(await P.h.takeOwn({}, { when }))
    assert.deepEqual([reread.detail.records, reread.detail.reread.map((x) => [x.raw, x.outcome, x.key])], [[], [[took.detail.records[1].key, 'kept', await recordId(record)]]])
    assert.deepEqual(assignments(reread), [['writing-1', 'assigned', true, ackAt === 'before']])
    P = await reopened(P)
    assert.equal((await P.read()).codec, lib.CODEC)
    const stored = (await P.read()).own.records[await recordId(record)]
    assert.deepEqual([stored.raw, stored.v, stored.at, Object.keys((await P.read()).own.records).filter((k) => k.startsWith('raw:'))], [jcs(record), OWN_LOG_2, when, []])
    if (ackAt === 'after') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
    assert.deepEqual([await rows(P), (await P.h.ownSent()).unread], [[['writing-1', 'assigned', true, true, [[[OWN_LOG_2, 'assigned']]]]], 0])
    const seq = (await P.read()).commitSeq
    const again = ok(await P.h.takeOwn({}, { when: tick() }))
    assert.deepEqual([again.detail.reread, again.events, (await P.read()).commitSeq - seq <= 1, await brief(P)], [[], [], true, [['writing-1', 'assigned', true, true]]])
    assert.deepEqual([Object.hasOwn((await P.read()).outbox, o.digest), (await P.h.resume(tick())).outbound.filter((x) => x.digest === o.digest).length], [false, 0])
  }
})

test('a record read again is of the time it was checked: an acknowledgement that waited confirms where the update comes within its wait, to the millisecond, and not after it, whether or not tick ran before the update, on the old library or the new', async () => {
  const WAIT = lib.ACK_LIMITS.waitMs
  for (const [late, expected] of [[0, true], [1, false], [DAY, false]]) {
    const ends = new Set()
    for (const ticked of ['never', 'old', 'new']) {
      const { T, admit, device, send, sentOf, acknowledged, tick, at } = await world(0x25)
      const L = await device(NEW)
      const { o, said } = await send(L, 'hello', 'writing-1')
      const record = await sentOf(OWN_LOG_2, said)
      const ack = await acknowledged(o)
      ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
      const ackedAt = tick()
      assert.equal((await T.h.receive(ack.envelope, ackedAt)).disposition, 'unique')
      const update = at(ackedAt + WAIT + late)
      if (ticked === 'old') await T.h.tick(update)
      let P = await reopened(T, NEW)
      if (ticked === 'new') await P.h.tick(update)
      ok(await P.h.takeOwn({}, { when: update }))
      P = await reopened(P)
      assert.deepEqual([late, ticked, await brief(P)], [late, ticked, [['writing-1', 'assigned', true, expected]]])
      await P.h.tick(update + 1)
      ends.add(JSON.stringify([await brief(P), Object.keys((await P.read()).own.acks).length]))
    }
    assert.equal(ends.size, 1, `the same end whenever tick ran (${late})`)
  }
})

test('one sending said in both versions (the laptop completes its record again after its update, from what its holder holds): one row with two records, in every order with the envelope and the acknowledgement; the second record says nothing new. Said otherwise in the other version it is a contradiction, in both orders, also after the acknowledgement confirmed it', async () => {
  const ends = new Set()
  const { B, admit, device, send, saidOf, sentOf, acknowledged, tick } = await world(0x26)
  // the laptop of 0.50.0 seals and writes its record; it is updated, and completes the record of the same act again
  let L = await device(OLD)
  tick(123)   // (a clock between two seconds: the message says whole seconds)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const r1 = await sentOf(OWN_LOG, said)
  const ack = await acknowledged(o)
  // what the record says of the message is what the friend received
  const got = Object.values((await B.read()).messages.inbox).map((m) => m.body).find((m) => m.mid === said.mid)
  assert.deepEqual([said.sentAt, said.text, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(said.sentAt)], [got.sentAt, await lib.digestBytes(te.encode(got.text)), true])
  L = await reopened(L, NEW)
  tick(3 * DAY)
  const saidAgain = await saidOf(L, 'writing-1', 'hello')
  assert.deepEqual(saidAgain, said, 'what a sent record says is in the holder, whenever it is asked')
  const r2 = await sentOf(OWN_LOG_2, saidAgain)
  for (const p of perms(['r1', 'r2', 'envelope', 'ack'])) {
    let P = await device(NEW)
    ok(await P.h.takeOwn({ records: [admit] }, { when: tick() }))
    let records = 0
    for (const x of p) {
      if (x === 'ack') assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
      else {
        const r = ok(await P.h.takeOwn(x === 'envelope' ? { envelopes: [o.envelope] } : { records: [x === 'r1' ? r1 : r2] }, { when: tick() }))
        if (x !== 'envelope' && ++records === 2) assert.deepEqual(assignments(r), [], 'the same said again')
      }
      P = await reopened(P)
    }
    assert.deepEqual(await rows(P), [['writing-1', 'assigned', true, true, [[[OWN_LOG, 'assigned'], [OWN_LOG_2, 'assigned']]]]], p.join())
    ends.add(await asked(P))
    // said otherwise in the other version, after the delivery was confirmed: the act is contradicted, and says so
    if (p.join() === 'r1,r2,envelope,ack') {
      const other = await sentOf(OWN_LOG_2, { ...said, threadId: '11111111-1111-4111-8111-111111111111' })
      const late = ok(await P.h.takeOwn({ records: [other] }, { when: tick() }))
      assert.deepEqual(assignments(late), [['writing-1', 'contradicted', false, false]])
      const view = (await P.h.ownSent()).sent[0]
      assert.deepEqual([view.digest, view.why, view.statements.length, view.statements.map((st) => st.records.map((r) => r.stands)).flat().sort()], [undefined, 'act', 2, ['contradicted', 'contradicted', 'contradicted']])
    }
  }
  assert.equal(ends.size, 1)
  // the contradiction alone, across the versions, in both orders
  const cross = new Set()
  const w = await world(0x27)
  const L7 = await w.device(NEW)
  const sent7 = await w.send(L7, 'hello', 'writing-1')
  const pair = [await w.sentOf(OWN_LOG, sent7.said), await w.sentOf(OWN_LOG_2, { ...sent7.said, contactId: 'c-someone-else' })]
  const ack7 = await w.acknowledged(sent7.o)
  for (const order of [[0, 1], [1, 0]]) {
    let P = await w.device(NEW)
    ok(await P.h.takeOwn({ records: [w.admit], envelopes: [sent7.o.envelope] }, { when: w.tick() }))
    assert.equal((await P.h.receive(ack7.envelope, w.tick())).disposition, 'unique')
    for (const i of order) { ok(await P.h.takeOwn({ records: [pair[i]] }, { when: w.tick() })); P = await reopened(P) }
    assert.deepEqual(await brief(P), [['writing-1', 'contradicted', false, false]])
    cross.add(await asked(P))
  }
  assert.equal(cross.size, 1)
})

test('each record by its own parent: of two records that say the same, one names the admission and one a parent that is not there. The act is assigned by the first, the second waits; when its parent comes and is another device\'s admission it has no ground, and the first carries the act as before', async () => {
  const { admit, admitOf, tk, device, send, sentOf, tick } = await world(0x28)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const admitTablet = await admitOf(OWN_LOG_2, tk, 'dev-tablet', 'pair-2')
  const good = await sentOf(OWN_LOG, said), astray = await sentOf(OWN_LOG_2, said, admitTablet)
  for (const order of [[good, astray], [astray, good]]) {
    let P = await device(NEW)
    ok(await P.h.takeOwn({ records: [admit], envelopes: [o.envelope] }, { when: tick() }))
    for (const r of order) ok(await P.h.takeOwn({ records: [r] }, { when: tick() }))
    assert.deepEqual(await rows(P), [['writing-1', 'assigned', true, false, [[[OWN_LOG, 'assigned'], [OWN_LOG_2, 'waiting']]]]])
    const came = ok(await P.h.takeOwn({ records: [admitTablet] }, { when: tick() }))
    assert.deepEqual(assignments(came), [])
    P = await reopened(P)
    assert.deepEqual(await rows(P), [['writing-1', 'assigned', true, false, [[[OWN_LOG, 'assigned'], [OWN_LOG_2, 'without-ground']]]]])
  }
  // alone, the record with the parent that is not there grounds nothing
  const P = await device(NEW)
  ok(await P.h.takeOwn({ records: [admit, astray], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual(await brief(P), [['writing-1', 'waiting', false, false]])
})

test('one admission said in both versions is one admission: a sent record may name either record of it. Another key for the device in the other version is a contradiction, in both orders, and no sent record of the device has a ground', async () => {
  const { admit, admitOf, dk, tk, device, send, sentOf, tick } = await world(0x29)
  const L = await device(NEW)
  const one = await send(L, 'hello', 'writing-1'), two = await send(L, 'again', 'writing-2')
  const admit2 = await admitOf(OWN_LOG_2, dk, 'dev-laptop', 'pair-1')
  const records = [await sentOf(OWN_LOG_2, one.said, admit), await sentOf(OWN_LOG, two.said, admit2)]
  const ends = new Set()
  for (const p of perms([admit, admit2, ...records])) {
    let P = await device(NEW)
    ok(await P.h.takeOwn({ envelopes: [one.o.envelope, two.o.envelope] }, { when: tick() }))
    for (const r of p) { ok(await P.h.takeOwn({ records: [r] }, { when: tick() })); P = await reopened(P) }
    const v = await P.h.ownSent()
    assert.deepEqual([v.devices.map((d) => [d.deviceId, d.admits]), await brief(P)], [[['dev-laptop', [await recordId(admit), await recordId(admit2)].sort()]], [['writing-1', 'assigned', true, false], ['writing-2', 'assigned', true, false]]])
    ends.add(await asked(P))
  }
  assert.equal(ends.size, 1)
  const other = await admitOf(OWN_LOG_2, { device: dk.device, keyAgreement: tk.keyAgreement }, 'dev-laptop', 'pair-9')
  const cross = new Set()
  for (const order of [[admit, other], [other, admit]]) {
    let P = await device(NEW)
    ok(await P.h.takeOwn({ records: [records[0]], envelopes: [one.o.envelope] }, { when: tick() }))
    for (const r of order) { ok(await P.h.takeOwn({ records: [r] }, { when: tick() })); P = await reopened(P) }
    assert.deepEqual([(await P.h.ownSent()).devices, await brief(P)], [[], [['writing-1', 'without-ground', false, false]]])
    cross.add(await asked(P))
  }
  assert.equal(cross.size, 1)
})

test('what a device of 0.50.0 kept unchecked and is no record leaves the stock when it is read, and the result says why; a version still not read stays; the same original handed in with the call is in the stock once. Where the stock is at a limit the piece stays unchecked and nothing is lost', async () => {
  const { T, admit, device, send, sentOf, tick } = await world(0x2a)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const record = await sentOf(OWN_LOG_2, said)
  const forged = { ...record, claims: { ...record.claims, contactId: 'c-someone-else' } }
  const formless = { v: OWN_LOG_2, anything: 1 }
  const newer = { ...record, v: 'x-own-log/0.3' }
  const took = ok(await T.h.takeOwn({ records: [admit, record, forged, formless, newer], envelopes: [o.envelope] }, { when: tick() }))
  assert.deepEqual([outcomes(took.detail.records), (await T.h.ownSent()).unread], [['kept', 'kept', 'kept', 'kept', 'kept'], 4])
  let P = await reopened(T, NEW)
  assert.deepEqual((await P.h.ownSent()).unreadVersions, { [OWN_LOG_2]: 3, 'x-own-log/0.3': 1 })
  const r = ok(await P.h.takeOwn({ records: [record] }, { when: tick() }))
  assert.deepEqual([outcomes(r.detail.records), outcomes(r.detail.reread).sort()], [['duplicate'], ['invalid:malformed', 'invalid:signature', 'kept']])
  P = await reopened(P)
  const s = await P.read()
  assert.deepEqual([Object.keys(s.own.records).filter((k) => k.startsWith('raw:')).length, (await P.h.ownSent()).unreadVersions, await brief(P)], [1, { 'x-own-log/0.3': 1 }, [['writing-1', 'assigned', true, false]]])
  assert.deepEqual(ok(await P.h.takeOwn({}, { when: tick() })).detail.reread, [])

  // at a limit: 32 sent records wait for an admission that is not in the stock, and a 33rd was kept unchecked
  const w = await world(0x2b)
  const admitTablet = await w.admitOf(OWN_LOG, w.tk, 'dev-tablet', 'pair-2')
  const L2 = await w.device(NEW)
  const sent = await w.send(L2, 'hello', 'writing-1')
  const waiting = []
  for (let i = 0; i < lib.OWN_LIMITS.pending; i++) waiting.push(await w.sentOf(OWN_LOG, { ...sent.said, act: 'w' + i, digest: 'u' + String(i).padStart(43, 'A') }, admitTablet, w.tk, w.by.tablet))
  const last = await w.sentOf(OWN_LOG_2, { ...sent.said, act: 'last' }, admitTablet, w.tk, w.by.tablet)
  ok(await w.T.h.takeOwn({ records: [w.admit, ...waiting, last] }, { when: w.tick() }))
  let Q = await reopened(w.T, NEW)
  const full = ok(await Q.h.takeOwn({}, { when: w.tick() }))
  assert.deepEqual([outcomes(full.detail.reread), (await Q.h.ownSent()).unread], [['full:pending'], 1])
  // its admission comes: nothing waits any more, and the next takeOwn reads it
  const came = ok(await Q.h.takeOwn({ records: [admitTablet] }, { when: w.tick() }))
  assert.deepEqual([outcomes(came.detail.reread), (await Q.h.ownSent()).unread, (await Q.h.ownSent()).sent.length], [['kept'], 0, lib.OWN_LIMITS.pending + 1])
  Q = await reopened(Q)
  assert.equal((await Q.h.ownSent()).sent.find((x) => x.act === 'last').stands, 'assigned')
})

test('an admission a device of 0.50.0 kept unchecked admits nothing there: the friend\'s acknowledgement is not taken and can come again. After the update and the reading it is taken, and the message is acknowledged', async () => {
  const { T, admitOf, dk, device, send, sentOf, acknowledged, tick } = await world(0x2c)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const admit2 = await admitOf(OWN_LOG_2, dk, 'dev-laptop', 'pair-1')
  const record = await sentOf(OWN_LOG_2, said, admit2)
  const ack = await acknowledged(o)
  ok(await T.h.takeOwn({ records: [admit2, record], envelopes: [o.envelope] }, { when: tick() }))
  assert.notEqual((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  let P = await reopened(T, NEW)
  assert.notEqual((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
  const r = ok(await P.h.takeOwn({}, { when: tick() }))
  assert.deepEqual([outcomes(r.detail.reread), assignments(r)], [['kept', 'kept'], [['writing-1', 'assigned', true, false]]])
  assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
  P = await reopened(P)
  assert.deepEqual(await brief(P), [['writing-1', 'assigned', true, true]])
})

test('at the limit of the records the piece read again stays unchecked, and nothing is lost; with room it is read', async () => {
  const { T, admit, device, send, sentOf, tick } = await world(0x2d)
  const L = await device(NEW)
  const { said } = await send(L, 'hello', 'writing-1')
  const fill = []
  for (let i = 0; i < lib.OWN_LIMITS.records - 1; i++) fill.push(await sentOf(OWN_LOG, { ...said, act: 'f' + i, digest: 'u' + String(i).padStart(43, 'A') }))
  const last = await sentOf(OWN_LOG_2, said)
  ok(await T.h.takeOwn({ records: [admit, ...fill.slice(0, 60)] }, { when: tick() }))
  ok(await T.h.takeOwn({ records: fill.slice(60, 120) }, { when: tick() }))
  ok(await T.h.takeOwn({ records: [...fill.slice(120), last] }, { when: tick() }))
  assert.deepEqual([Object.keys((await T.read()).own.records).length, (await T.h.ownSent()).unread], [lib.OWN_LIMITS.records + 1, 1])
  let P = await reopened(T, NEW)
  const before = await P.read()
  const full = ok(await P.h.takeOwn({}, { when: tick() }))
  assert.deepEqual([outcomes(full.detail.reread), (await P.h.ownSent()).unread, jcs((await P.read()).own.records) === jcs(before.own.records)], [['full:records'], 1, true])
  P = await reopened(P)
  assert.deepEqual(outcomes(ok(await P.h.takeOwn({ records: [last] }, { when: tick() })).detail.records), ['full:records'])
})

test('a check that could not be run says so, for a piece handed in, for a piece read again and for judge alike: nothing is kept of the one, the other stays unchecked, and with the check back both are read', async () => {
  const { T, root, admit, device, send, sentOf, tick } = await world(0x2e)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const record = await sentOf(OWN_LOG_2, said), second = await sentOf(OWN_LOG_2, { ...said, act: 'writing-2', digest: 'u' + 'B'.repeat(43) })
  ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
  let P = await reopened(T, NEW)
  const subtle = globalThis.crypto.subtle, verify = subtle.verify
  let failing
  try {
    subtle.verify = async () => { throw new Error('the verification is out') }
    failing = ok(await P.h.takeOwn({ records: [record, second] }, { when: tick() }))
    assert.deepEqual((await (await import('../dist/own-log.js')).judge(root, [admit, record])).verdicts.map((v) => v.verdict.status), ['unchecked', 'unchecked'])
  } finally { subtle.verify = verify }
  assert.deepEqual([outcomes(failing.detail.records), outcomes(failing.detail.reread), failing.events, (await P.h.ownSent()).unread, (await P.h.ownSent()).sent], [['unchecked', 'unchecked'], ['unchecked'], [], 1, []])
  P = await reopened(P)
  const then = ok(await P.h.takeOwn({ records: [record, second] }, { when: tick() }))
  assert.deepEqual([outcomes(then.detail.records), outcomes(then.detail.reread), await brief(P)], [['duplicate', 'kept'], ['kept'], [['writing-1', 'assigned', true, false], ['writing-2', 'assigned', true, false]]])
})

test('the invariant of the stock over one commit: an unchecked piece leaves only by the own.take that says what it found, a record only with its original under the id named, and a piece of a version not read never', async () => {
  const { T, admit, device, send, sentOf, tick } = await world(0x2f)
  const L = await device(NEW)
  const { said } = await send(L, 'hello', 'writing-1')
  const record = await sentOf(OWN_LOG_2, said)
  const forged = { ...record, claims: { ...record.claims, contactId: 'c-someone-else' } }
  ok(await T.h.takeOwn({ records: [admit, record, forged, { ...record, v: 'x-own-log/0.3' }] }, { when: tick() }))
  const P = await reopened(T, NEW)
  // the states of the real commit (it ran with the invariants on), and what the act answered
  const b = lib.decodeState((await P.store.read()).state)
  const r = ok(await P.h.takeOwn({}, { when: tick() }))
  assert.deepEqual(outcomes(r.detail.reread).sort(), ['invalid:signature', 'kept'])
  const a = await P.read()
  const op = { kind: 'act', command: 'own.take', events: r.events, detail: r.detail }
  const own = (x) => NEW.transitionViolations(b, x, op).filter((v) => v.invariant === 'own').length
  const raws = Object.keys(b.own.records).filter((k) => k.startsWith('raw:'))
  const without = (state, keys) => ({ ...state, own: { ...state.own, records: Object.fromEntries(Object.entries(state.own.records).filter(([k]) => !keys.includes(k))) } })
  assert.deepEqual([raws.length, own(a)], [3, 0])
  // everything unchecked gone: the piece of 0.3 is not accounted for
  assert.equal(own(without(a, raws)), 1)
  // the record gone without its original under its id
  assert.equal(own(without(a, [r.detail.reread.find((x) => x.outcome === 'kept').key])), 1)
  // the same loss by an act that says nothing of it, or by another act
  assert.equal(NEW.transitionViolations(b, a, { ...op, detail: { records: [], envelopes: [], reread: [] } }).filter((v) => v.invariant === 'own').length, 2)
  assert.equal(NEW.transitionViolations(b, a, { kind: 'tick' }).filter((v) => v.invariant === 'own').length >= 2, true)
  // "no record" without a reason, or with one that is none, accounts for nothing
  const gone = r.detail.reread.find((x) => x.outcome === 'invalid')
  for (const why of [undefined, 'unbound-writer']) assert.equal(NEW.transitionViolations(b, a, { ...op, detail: { ...op.detail, reread: op.detail.reread.map((x) => (x === gone ? { raw: x.raw, outcome: 'invalid', ...(why ? { why } : {}) } : x)) } }).filter((v) => v.invariant === 'own').length, 1)
  // a result that names the piece of 0.3 as no record does not let it go
  const kept03 = raws.find((k) => Object.hasOwn(a.own.records, k))
  assert.equal(NEW.transitionViolations(b, without(a, [kept03]), { ...op, detail: { ...op.detail, reread: [...op.detail.reread, { raw: kept03, outcome: 'invalid', why: 'signature' }] } }).filter((v) => v.invariant === 'own').length, 1)
})

test('eight acknowledgements of the document that waited out their time and eight that came after, across the update: the record read again names the eight alive and none of the others, whether tick ran before the update, on the old library or the new, or not at all; the limit of a document holds, and read before the new ones came the record confirms nothing', async () => {
  const WAIT = lib.ACK_LIMITS.waitMs
  const thread = (i) => `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`
  const ends = new Set()
  for (const ticked of ['never', 'old', 'new']) {
    for (const reading of ['after', 'before']) {
      const { T, admit, device, send, sentOf, tick, at, now } = await world(0x30)
      const L = await device(NEW)
      const { o, said } = await send(L, 'hello', 'writing-1')
      const record = await sentOf(OWN_LOG_2, said)
      ok(await T.h.takeOwn({ records: [admit, record], envelopes: [o.envelope] }, { when: tick() }))
      const make = await forger(T, said.rkid, tick)
      for (let i = 0; i < 8; i++) assert.equal((await T.h.receive(await make({ threadId: thread(i), ref: o.digest }), tick())).disposition, 'unique')
      at(now() + WAIT + DAY)
      if (ticked === 'old') await T.h.tick(now())
      // the new ones, the first on the thread of the message; taken by the old library or, read first, by the new
      const fresh = []
      for (let i = 0; i < 8; i++) fresh.push(await make({ threadId: i === 0 ? o.threadId : thread(100 + i), ref: o.digest }))
      if (reading === 'after') for (const e of fresh) assert.equal((await T.h.receive(e, tick())).disposition, 'unique')
      let P = await reopened(T, NEW)
      if (ticked === 'new') await P.h.tick(tick())
      assert.deepEqual(outcomes(ok(await P.h.takeOwn({}, { when: tick() })).detail.reread), ['kept'])
      P = await reopened(P)
      if (reading === 'before') {
        assert.deepEqual(await brief(P), [['writing-1', 'assigned', true, false]], 'those that waited out their time confirm nothing')
        for (const e of fresh) { assert.equal((await P.h.receive(e, tick())).disposition, 'unique'); P = await reopened(P) }
      }
      assert.deepEqual([ticked, reading, await brief(P)], [ticked, reading, [['writing-1', 'assigned', true, true]]])
      // a ninth of the document on the channel is not taken: the eight alive are its limit, the others take no room
      assert.equal((await P.h.receive(await make({ threadId: thread(200), ref: o.digest }), tick())).reason, 'rate-limited')
      await P.h.tick(tick())
      const facts = Object.values((await P.read()).own.acks)
      assert.deepEqual([facts.length, facts.filter((f) => f.threadId === o.threadId).length], [8, 1])
      // (each run has a world of its own: what is equal is said without its ids)
      ends.add(jcs([await brief(P), facts.map((f) => (f.threadId === o.threadId ? 'the message\'s' : f.threadId)).sort()]))
    }
  }
  assert.equal(ends.size, 1)
})

test('an answer of ownSent is the caller\'s own: changed, it changes no later answer at the same commit, by the single read or by views(), whichever was asked first; and what views() answers is frozen', async () => {
  const { admit, admitOf, dk, device, send, sentOf, acknowledged, tick } = await world(0x31)
  const L = await device(NEW)
  const { o, said } = await send(L, 'hello', 'writing-1')
  const pieces = { records: [admit, await admitOf(OWN_LOG_2, dk, 'dev-laptop', 'pair-1'), await sentOf(OWN_LOG, said), await sentOf(OWN_LOG_2, said)], envelopes: [o.envelope] }
  const ack = await acknowledged(o)
  /** every object and list of an answer, changed in place as far as it lets itself be */
  const spoil = (x) => {
    if (x === null || typeof x !== 'object') return
    for (const k of Object.keys(x)) { spoil(x[k]); try { x[k] = Array.isArray(x[k]) ? [] : typeof x[k] === 'object' ? {} : typeof x[k] === 'boolean' ? !x[k] : 'changed' } catch {} }
    try { if (Array.isArray(x)) x.length = 0 } catch {}
  }
  for (const first of ['single', 'views']) {
    const P = await device(NEW)
    ok(await P.h.takeOwn(pieces, { when: tick() }))
    assert.equal((await P.h.receive(ack.envelope, tick())).disposition, 'unique')
    const seq = (await P.read()).commitSeq
    const ask = { single: () => P.h.ownSent(), views: async () => (await P.h.views()).ownSent() }
    const fresh = jcs(await ask[first]())
    assert.deepEqual([JSON.parse(fresh).sent.map((r) => [r.acknowledged, r.statements[0].records.length]), JSON.parse(fresh).devices[0].admits.length], [[[true, 2]], 2])
    for (const how of [first, 'single', 'views', 'single']) {
      const answer = await ask[how]()
      assert.equal(jcs(answer), fresh, `${first}, then ${how}`)
      if (how === 'views') assert.equal(Object.isFrozen(answer.sent[0].statements[0].body) && Object.isFrozen(answer.devices[0].admits), true)
      spoil(answer)
    }
    assert.deepEqual([jcs(await P.h.ownSent()), jcs((await P.h.views()).ownSent()), (await P.read()).commitSeq], [fresh, fresh, seq])
  }
})
