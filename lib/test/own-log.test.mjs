#!/usr/bin/env node
// own-log (experimental): the private profile x-own-log/0.1. A laptop,
// admitted by the founder of the person's own community, says in a signed
// record that it sent a message; the phone judges the records and has its
// holder adopt the message, so that the friend's acknowledgement is judged
// on the phone. Two real holders over one seed; the laptop is a copy of the
// phone's store, taken after the laptop was admitted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryStore } from '../dist/testing.js'
import { communityLabel } from '../dist/index.js'
import { digestBytes } from '../dist/index.js'
import { OWN_LOG, OWN_RECORD_BOUND, adoptJudged, envelopeHash, formOf, judge, ownRootOf, read, recordId, signRecord } from '../dist/own-log.js'
import { T0, met, opts, person } from './holder-fixture.mjs'

const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r }
const MSG = 'https://real-life.org/trust-tasks/spec/message/0.1'
const te = new TextEncoder()
const perms = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])))

/** The phone T founded its community, met the friend B and admitted the
 *  laptop; L is a copy of T's store from then. */
async function world (fill) {
  let clock = T0 + 1_000_000
  const tick = (n = 10_000) => (clock += n)
  const T = await person(fill)
  ok(await T.h.foundPersonalCommunity({ name: 'T' }, opts(T0)))
  const B = await person(fill + 1)
  ok(await B.h.foundPersonalCommunity({ name: 'B' }, opts(T0)))
  const { a } = await met(T, B, T0 + 10_000)
  ok(await T.h.addDevice('laptop', opts(tick())))
  const root = ownRootOf(await T.read())
  const context = communityLabel(root.group, 1)
  const dk = ok(await T.h.deviceKey('laptop', context))
  const founderLabel = (await T.read()).groups[root.group].memberLabel
  const byFounder = (b) => T.keys.sign(founderLabel, b)
  const admit = await signRecord({ v: OWN_LOG, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: dk.device, keyAgreement: dk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-1' } }, byFounder)
  const store = new InMemoryStore()
  await store.commit(null, (await T.store.read()).state)
  const L = await person(fill, { store })
  const byLaptop = (b) => L.keys.sign(dk.label, b)
  /** the laptop writes: its holder seals, and the laptop signs what it sent */
  async function write (text, act) {
    const sent = ok(await L.h.sendMessage(a.id, text, opts(tick(), { actId: act })))
    const o = sent.outbound.find((x) => x.type === MSG)
    const said = sent.events.find((e) => e.type === 'message.sent')
    const item = (await L.read()).outbox[o.digest]
    const body = {
      act, contactId: a.id, digest: o.digest, threadId: o.threadId, rkid: o.recipient.rkid, keyAgreement: o.envelope.rkid,
      envelope: await envelopeHash(o.envelope), expiresAt: item.expiresAt, mid: said.mid, sentAt: new Date(clock).toISOString(), text: await digestBytes(te.encode(text)),
    }
    const record = await signRecord({ v: OWN_LOG, kind: 'message.sent', group: root.group, parents: [await recordId(admit)], signer: dk.device, body }, byLaptop)
    return { o, record }
  }
  return { T, L, B, a, root, dk, admit, byFounder, byLaptop, write, tick, context }
}
const status = async (P, digest) => (await P.h.deliveryStatus(digest)).items.map((i) => i.status)
const verdictsOf = (j) => Object.fromEntries(j.verdicts.filter((v) => v.id !== null && v.verdict.status !== 'duplicate').map((v) => [v.id, v.verdict.status + (v.verdict.why ? ':' + v.verdict.why : '')]))

test('the laptop sends; the phone judges admission and sent record and adopts; both are opened again; the friend\'s acknowledgement comes to the phone first and is judged there; the phone hands nothing out', async () => {
  const { T, L, B, root, admit, write, tick } = await world(0x71)
  const { o, record } = await write('hello', 'act-w1')
  const { judged, outcomes } = await adoptJudged(T.h, root, [admit, record], [o.envelope], tick())
  assert.deepEqual([judged.verdicts.map((v) => v.verdict.status), outcomes.map((x) => x.outcome)], [['valid', 'valid'], ['adopted']])
  const T2 = await person(0x71, { store: T.store })
  const L2 = await person(0x71, { store: L.store })
  const got = await B.h.receive(o.envelope, tick())
  const ack = got.outbound.find((x) => x.type.includes('delivery-ack'))
  assert.equal((await T2.h.receive(ack.envelope, tick())).disposition, 'unique')
  assert.deepEqual([await status(T2, o.digest), await status(L2, o.digest)], [['delivered'], ['submitted']])
  // the phone gave nothing to the friend, then or later
  const out = []
  for (const step of [1000, 60_000, 86_400_000]) { const r = await T2.h.resume(tick(step)); out.push(...r.outbound.map((x) => x.digest)) }
  assert.equal(out.includes(o.digest), false)
  // the device key is the same after reopening, and the record still stands
  const again = ok(await T2.h.deviceKey('laptop', communityLabel(root.group, 1)))
  assert.equal(again.device, record.signer)
  assert.deepEqual((await judge(root, [admit, record])).sent.map((s) => s.body.digest), [o.digest])
})

test('judged as a set: every order of the same records gives each the same verdict; a child before its parent waits', async () => {
  const { T, root, dk, admit, byFounder, byLaptop, write, tick } = await world(0x72)
  const one = await write('one', 'act-1')
  const two = await write('two', 'act-2')
  // a second admission of the same device id under another key: both admissions are contradicted
  const other = ok(await T.h.addDevice('tablet', opts(tick())))
  assert.equal(other.ok, true)
  const tk = ok(await T.h.deviceKey('tablet', communityLabel(root.group, 1)))
  const admitTablet = await signRecord({ v: OWN_LOG, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-tablet', attempt: 'pair-2' } }, byFounder)
  const records = [admit, one.record, two.record, admitTablet]
  const want = verdictsOf(await judge(root, records))
  assert.deepEqual(Object.values(want), ['valid', 'valid', 'valid', 'valid'])
  for (const p of perms(records)) assert.deepEqual(verdictsOf(await judge(root, p)), want)
  // two renderings of one record, one with a signature that does not hold: the one that stands
  // counts, wherever it comes; the other takes nothing from it
  const forged = { ...one.record, sig: two.record.sig }
  assert.equal(await recordId(forged), await recordId(one.record))
  for (const p of perms([admit, one.record, forged])) {
    const j = await judge(root, p)
    assert.deepEqual([j.sent.map((x) => x.body.digest), j.verdicts.map((v) => v.verdict.status).sort()], [[one.o.digest], ['invalid', 'valid', 'valid']])
  }
  for (const p of perms([admit, one.record, one.record, forged])) assert.deepEqual((await judge(root, p)).verdicts.map((v) => v.verdict.status).sort(), ['duplicate', 'invalid', 'valid', 'valid'])
  // without the admission the sent records wait, and nothing is adopted
  const waiting = await adoptJudged(T.h, root, [one.record, two.record], [one.o.envelope, two.o.envelope], tick())
  assert.deepEqual([waiting.judged.verdicts.map((v) => v.verdict.why), waiting.outcomes], [['missing-parent', 'missing-parent'], []])
  assert.deepEqual(await status(T, one.o.digest), [])
  void dk; void byLaptop
})

test('what does not stand, each with its reason: another community, a signature over other bytes, an admission not by the founder, a writer without an admission, an admission of another key as parent, another version, and what is no record at all', async () => {
  const { T, root, dk, admit, byFounder, byLaptop, write, tick } = await world(0x73)
  const { o, record } = await write('hello', 'act-w1')
  const admitId = await recordId(admit)
  const tk = (ok(await T.h.addDevice('tablet', opts(tick()))), ok(await T.h.deviceKey('tablet', communityLabel(root.group, 1))))
  const byTablet = (b) => T.keys.sign(tk.label, b)
  const unsigned = ({ sig, ...r }) => r
  const admitTablet = await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-tablet', attempt: 'pair-2' } }, byFounder)
  const cases = {
    'other-group': await signRecord({ ...unsigned(record), group: 'u' + 'B'.repeat(43) }, byLaptop),
    signature: { ...record, body: { ...record.body, contactId: 'c-someone-else' } },
    'not-the-founder': await signRecord({ ...unsigned(admit), signer: dk.device, body: { ...admit.body, deviceId: 'dev-x' } }, byLaptop),
    // the tablet is admitted, on its own branch; a record of the laptop's key naming that admission is not bound by it
    'unbound-writer': await signRecord({ ...unsigned(record), parents: [await recordId(admitTablet)], body: { ...record.body, act: 'act-other', digest: 'u' + 'C'.repeat(43) } }, byLaptop),
  }
  for (const [why, r] of Object.entries(cases)) {
    const j = await judge(root, [admit, admitTablet, r])
    assert.deepEqual([why, j.verdicts[2].verdict], [why, { status: 'invalid', why }])
    assert.deepEqual(j.sent, [])
  }
  // a writer whose key no admission names: signed by the tablet's key, parent the laptop's admission
  const stranger = await signRecord({ ...unsigned(record), signer: tk.device }, byTablet)
  assert.deepEqual((await judge(root, [admit, stranger])).verdicts[1].verdict, { status: 'invalid', why: 'unbound-writer' })
  // form: never a throw
  const forms = [
    [{ ...record, v: 'x-own-log/0.2' }, 'unsupported'], [{ ...record, v: 'something/1' }, 'malformed'], [null, 'malformed'], [[], 'malformed'], ['x', 'malformed'],
    [{ ...record, extra: 1 }, 'malformed'], [{ ...record, parents: [] }, 'malformed'], [{ ...record, parents: ['x'] }, 'malformed'], [{ ...admit, parents: [admitId] }, 'malformed'],
    [{ ...record, body: { ...record.body, expiresAt: '1' } }, 'malformed'], [{ ...record, body: { ...record.body, more: 1 } }, 'malformed'], [{ ...record, signer: 'did:key:zNotAKey' }, 'malformed'],
    [{ ...record, kind: 'message.read' }, 'malformed'], [record, 'ok'], [admit, 'ok'],
  ]
  for (const [x, want] of forms) assert.equal(formOf(x), want)
  // size is counted in the bytes of the canonical form with the signature, not in characters:
  // every member at its longest in ASCII is within the bound, the same lengths in characters of
  // three bytes, or in characters JSON writes as six, are not
  const fill = (ch) => (n) => ch.repeat(n)
  const sized = (z) => ({ ...record, group: 'u' + 'z'.repeat(128), parents: ['own:u' + 'z'.repeat(128)], body: { act: z(128), contactId: z(256), digest: 'u' + 'z'.repeat(128), threadId: z(64), rkid: z(256), keyAgreement: z(256), envelope: 'u' + 'z'.repeat(128), expiresAt: Number.MAX_SAFE_INTEGER, mid: z(64), sentAt: z(40), text: 'u' + 'z'.repeat(128) } })
  const bytes = (r) => te.encode(JSON.stringify(r)).length
  assert.deepEqual([formOf(sized(fill('z'))), bytes(sized(fill('z'))) <= OWN_RECORD_BOUND], ['ok', true])
  assert.deepEqual([formOf(sized(fill('\u20ac'))), bytes(sized(fill('\u20ac'))) > OWN_RECORD_BOUND], ['oversize', true])
  assert.equal(formOf(sized(fill('\u0001'))), 'oversize')
  assert.equal(formOf({ ...record, body: { ...record.body, contactId: 'z'.repeat(257) } }), 'malformed')
  // what cannot be written canonically is no record, and stops nothing else from being judged
  const lone = { ...record, body: { ...record.body, act: 'a\ud800' } }
  assert.equal(formOf(lone), 'malformed')
  assert.deepEqual((await judge(root, [lone, admit, record])).verdicts.map((v) => v.verdict.status), ['invalid', 'valid', 'valid'])
  await assert.rejects(() => signRecord({ ...unsigned(record), body: { ...record.body, act: 'a\ud800' } }, byLaptop), TypeError)
  await assert.rejects(() => signRecord({ ...unsigned(record), body: { ...record.body, extra: 1 } }, byLaptop), TypeError)
  const j = await judge(root, [{ ...record, v: 'x-own-log/0.2' }, null, admit, record, record])
  assert.deepEqual(j.verdicts.map((v) => v.verdict.status + (v.verdict.why ? ':' + v.verdict.why : '')), ['held:unsupported', 'invalid:malformed', 'valid', 'valid', 'duplicate'])
  void o
})

test('two records that contradict each other: two admissions of one device id, two sent records for one act, two for one document; neither has an effect, in either order', async () => {
  const { T, root, admit, byFounder, byLaptop, write, tick } = await world(0x74)
  const { o, record } = await write('hello', 'act-w1')
  const tk = (ok(await T.h.addDevice('tablet', opts(tick()))), ok(await T.h.deviceKey('tablet', communityLabel(root.group, 1))))
  const unsigned = ({ sig, ...r }) => r
  const admitAgain = await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-9' } }, byFounder)
  const sameAct = await signRecord({ ...unsigned(record), body: { ...record.body, digest: 'u' + 'D'.repeat(43), threadId: '11111111-1111-4111-8111-111111111111' } }, byLaptop)
  const sameDoc = await signRecord({ ...unsigned(record), body: { ...record.body, act: 'act-w2', threadId: '22222222-2222-4222-8222-222222222222' } }, byLaptop)
  // a second admitted device says it sent the same document: a rule of this profile, across devices
  const byTablet = (b) => T.keys.sign(tk.label, b)
  const admitTablet = await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-tablet', attempt: 'pair-2' } }, byFounder)
  const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'act-t1' } }, byTablet)
  const across = await adoptJudged(T.h, root, [admit, admitTablet, record, tabletSays], [o.envelope], tick())
  assert.deepEqual([across.judged.verdicts.map((v) => v.verdict.status + (v.verdict.why ? ':' + v.verdict.why : '')), across.outcomes], [['valid', 'valid', 'conflict:document', 'conflict:document'], []])
  for (const [name, set, want] of [
    ['device', [admit, admitAgain, record], ['conflict:device', 'conflict:device', 'invalid:unbound-writer']],
    ['act', [admit, record, sameAct], ['valid', 'conflict:act', 'conflict:act']],
    ['document', [admit, record, sameDoc], ['valid', 'conflict:document', 'conflict:document']],
  ]) {
    const ids = await Promise.all(set.map((r) => recordId(r)))
    for (const p of perms([0, 1, 2])) {
      const j = await adoptJudged(T.h, root, p.map((i) => set[i]), [o.envelope], tick())
      const got = verdictsOf(j.judged)
      assert.deepEqual([name, ids.map((id) => got[id]), j.outcomes], [name, want, []])
    }
  }
  assert.deepEqual(await status(T, o.digest), [])
})

test('the takeover is complete only with the envelope the record names: without it, with other bytes, nothing is adopted; with it, once, however often it comes', async () => {
  const { T, root, admit, write, tick } = await world(0x75)
  const one = await write('one', 'act-1')
  const two = await write('two', 'act-2')
  const outcomesOf = async (envelopes) => (await adoptJudged(T.h, root, [admit, one.record], envelopes, tick())).outcomes.map((x) => x.outcome)
  assert.deepEqual(await outcomesOf([]), ['envelope-missing'])
  assert.deepEqual(await outcomesOf([two.o.envelope, { ...one.o.envelope, nonce: two.o.envelope.nonce }, null, {}]), ['envelope-missing'])
  assert.deepEqual(await status(T, one.o.digest), [])
  const T2 = await person(0x75, { store: T.store })
  assert.deepEqual((await adoptJudged(T2.h, root, [admit, one.record], [one.o.envelope, one.o.envelope], tick())).outcomes.map((x) => x.outcome), ['adopted'])
  assert.deepEqual((await adoptJudged(T2.h, root, [admit, one.record], [one.o.envelope], tick())).outcomes.map((x) => x.outcome), ['adopted'])
  assert.deepEqual([await status(T2, one.o.digest), Object.values((await T2.read()).outbox).filter((i) => i.adopted).length], [['submitted'], 1])
})

test('stated limits: a contradicting record that comes after the first had its effect adopts nothing more, and what the holder adopted stays, also delivered; and records handed in apart are judged apart', async () => {
  const { T, B, root, admit, byLaptop, write, tick } = await world(0x76)
  const { o, record } = await write('hello', 'act-w1')
  assert.deepEqual((await adoptJudged(T.h, root, [admit, record], [o.envelope], tick())).outcomes.map((x) => x.outcome), ['adopted'])
  const ack = (await B.h.receive(o.envelope, tick())).outbound.find((x) => x.type.includes('delivery-ack'))
  assert.equal((await T.h.receive(ack.envelope, tick())).disposition, 'unique')
  const { sig, ...u } = record
  const sameAct = await signRecord({ ...u, body: { ...record.body, digest: 'u' + 'D'.repeat(43), threadId: '11111111-1111-4111-8111-111111111111' } }, byLaptop)
  const later = await adoptJudged(T.h, root, [admit, record, sameAct], [o.envelope], tick())
  // the whole stock says: a conflict, no effect; the holder still says what the friend acknowledged
  assert.deepEqual([later.judged.sent, later.outcomes, await status(T, o.digest)], [[], [], ['delivered']])
  // handed in alone, the second record is judged without the first
  const alone = await judge(root, [admit, sameAct])
  assert.deepEqual(alone.sent.map((x) => x.body.act), ['act-w1'])
})

test('what is judged and handed on is a copy taken before anything waits: a record or an envelope changed by the caller meanwhile changes nothing', async () => {
  const { T, root, admit, write, tick } = await world(0x77)
  const { o, record } = await write('hello', 'act-w1')
  const mine = structuredClone(record), env = { ...o.envelope }
  const running = adoptJudged(T.h, root, [admit, mine], [env], tick())
  mine.body.contactId = 'c-someone-else'; mine.sig = 'zzz'; env.ciphertext = 'changed'; env.rkid = 'changed'
  const { outcomes } = await running
  assert.deepEqual(outcomes.map((x) => x.outcome), ['adopted'])
  const held = (await T.read()).outbox[o.digest]
  assert.deepEqual([held.envelope.ciphertext === o.envelope.ciphertext, held.envelope.rkid === o.envelope.rkid], [true, true])
  // the root is taken before anything waits, too
  const mineRoot = { ...root }
  const judging = judge(mineRoot, [admit, record])
  mineRoot.founder = record.signer; mineRoot.group = 'u' + 'X'.repeat(43)
  assert.deepEqual((await judging).verdicts.map((v) => v.verdict.status), ['valid', 'valid'])
  // a member that reads differently each time: the version checked is the version of the copy
  let n = 0
  const shifty = { ...record }
  Object.defineProperty(shifty, 'v', { enumerable: true, get: () => (++n === 1 ? 'x-own-log/0.2' : OWN_LOG) })
  assert.deepEqual([read(shifty).form, n], ['unsupported', 1])
  let m = 0
  const shiftyEnv = { epk: o.envelope.epk, nonce: o.envelope.nonce, ciphertext: o.envelope.ciphertext }
  Object.defineProperty(shiftyEnv, 'rkid', { enumerable: true, get: () => (++m > 1 ? 7 : o.envelope.rkid) })
  const T2 = await person(0x77, { store: T.store })
  assert.deepEqual((await adoptJudged(T2.h, root, [admit, record], [shiftyEnv], tick())).outcomes.map((x) => x.outcome), ['adopted'])
  // a signer that gives no signature makes no record
  await assert.rejects(() => signRecord((({ sig, ...r }) => r)(record), async () => new Uint8Array(0)), TypeError)
})

test('the time the holder names is handed on: the earliest of the documents adopted in the call, whatever their order and also where one names none; at that time resume gives the adopted document up and hands nothing out', async () => {
  const { T, root, admit, write, tick } = await world(0x78)
  const one = await write('one', 'act-1')
  const two = await write('two', 'act-2')
  // a holder's stand-in that names a time per document, to see every order
  for (const [times, want] of [[[5000, 3000], 3000], [[3000, 5000], 3000], [[undefined, 4000], 4000], [[4000, undefined], 4000], [[undefined, undefined], undefined]]) {
    let n = 0
    const standIn = { adoptSentMessage: async () => { const t = times[n++]; return { ok: true, outbound: [], events: [], ...(t === undefined ? {} : { nextDueAt: t }) } } }
    const r = await adoptJudged(standIn, root, [admit, one.record, two.record], [one.o.envelope, two.o.envelope], tick())
    assert.deepEqual([r.outcomes.map((x) => x.outcome), r.nextDueAt, Object.hasOwn(r, 'nextDueAt')], [['adopted', 'adopted'], want, want !== undefined])
  }
  // a refusal names no time
  const refusing = { adoptSentMessage: async () => ({ ok: false, code: 'document-expired', nextDueAt: 1 }) }
  assert.equal(Object.hasOwn(await adoptJudged(refusing, root, [admit, one.record], [one.o.envelope], tick()), 'nextDueAt'), false)
  // the real holder: both adopted, one time named; at that time both are given up, and nothing is handed out
  const r = await adoptJudged(T.h, root, [admit, one.record, two.record], [one.o.envelope, two.o.envelope], tick())
  assert.deepEqual([r.outcomes.map((x) => x.outcome), Number.isSafeInteger(r.nextDueAt)], [['adopted', 'adopted'], true])
  assert.deepEqual([await status(T, one.o.digest), await status(T, two.o.digest)], [['submitted'], ['submitted']])
  await T.h.tick(r.nextDueAt)
  const resumed = await T.h.resume(r.nextDueAt)
  assert.deepEqual([await status(T, one.o.digest), await status(T, two.o.digest), resumed.outbound.map((x) => x.digest).filter((d) => d === one.o.digest || d === two.o.digest)], [['failed'], ['failed'], []])
})
