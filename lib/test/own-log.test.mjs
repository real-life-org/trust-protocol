#!/usr/bin/env node
// own-log (experimental): the private profile x-own-log/0.1, as a pure
// judgement of sets of records. The records are made by two real holders
// over one seed (own-fixture.mjs); what a holder does with them is in
// own-stock.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OWN_LOG, OWN_RECORD_BOUND, formOf, judge, read, recordId, relate, signRecord, standsAlone } from '../dist/own-log.js'
import { perms, unsigned, world } from './own-fixture.mjs'

const te = new TextEncoder()
const said = (j) => j.verdicts.map((v) => v.verdict.status + (v.verdict.why ? ':' + v.verdict.why : ''))
const verdictsOf = (j) => Object.fromEntries(j.verdicts.filter((v) => v.id !== null && v.verdict.status !== 'duplicate').map((v) => [v.id, v.verdict.status + (v.verdict.why ? ':' + v.verdict.why : '')]))

test('judged as a set: every order of the same records gives each the same verdict; a child before its parent waits; of two renderings of one record the one that stands counts, wherever it comes', async () => {
  const { root, admit, admitTablet, write } = await world(0x72)
  const one = await write('one', 'writing-1')
  const two = await write('two', 'writing-2')
  const records = [admit, one.record, two.record, admitTablet]
  const want = verdictsOf(await judge(root, records))
  assert.deepEqual(Object.values(want), ['valid', 'valid', 'valid', 'valid'])
  for (const p of perms(records)) assert.deepEqual(verdictsOf(await judge(root, p)), want)
  assert.deepEqual(said(await judge(root, [one.record, two.record])), ['held:missing-parent', 'held:missing-parent'])
  const forged = { ...one.record, sig: two.record.sig }
  assert.equal(await recordId(forged), await recordId(one.record))
  for (const p of perms([admit, one.record, forged])) {
    const j = await judge(root, p)
    assert.deepEqual([j.sent.map((x) => x.body.digest), said(j).sort()], [[one.o.digest], ['invalid:signature', 'valid', 'valid']])
  }
  for (const p of perms([admit, one.record, one.record, forged])) assert.deepEqual(said(await judge(root, p)).sort(), ['duplicate', 'invalid:signature', 'valid', 'valid'])
})

test('what does not stand, each with its reason: another community, a signature over other bytes, an admission not by the founder, a writer without an admission, an admission of another key as parent, another version, and what is no record at all', async () => {
  const { root, dk, tk, admit, admitTablet, byLaptop, byTablet, write } = await world(0x73)
  const { record } = await write('hello', 'act-w1')
  const admitId = await recordId(admit)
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
  const forms = [
    [{ ...record, v: 'x-own-log/0.3' }, 'unsupported'], [{ ...record, v: 'something/1' }, 'malformed'], [null, 'malformed'], [[], 'malformed'], ['x', 'malformed'],
    [{ ...record, extra: 1 }, 'malformed'], [{ ...record, parents: [] }, 'malformed'], [{ ...record, parents: ['x'] }, 'malformed'], [{ ...admit, parents: [admitId] }, 'malformed'],
    [{ ...record, body: { ...record.body, expiresAt: '1' } }, 'malformed'], [{ ...record, body: { ...record.body, more: 1 } }, 'malformed'], [{ ...record, signer: 'did:key:zNotAKey' }, 'malformed'],
    [{ ...record, kind: 'message.read' }, 'malformed'], [record, 'ok'], [admit, 'ok'],
  ]
  for (const [x, want] of forms) assert.equal(formOf(x), want)
  // size is counted in the bytes of the canonical form with the signature, not in characters
  const fill = (ch) => (n) => ch.repeat(n)
  const sized = (z) => ({ ...record, group: 'u' + 'z'.repeat(128), parents: ['own:u' + 'z'.repeat(128)], body: { act: z(128), contactId: z(256), digest: 'u' + 'z'.repeat(128), threadId: z(64), rkid: z(256), keyAgreement: z(256), envelope: 'u' + 'z'.repeat(128), expiresAt: Number.MAX_SAFE_INTEGER, mid: z(64), sentAt: z(40), text: 'u' + 'z'.repeat(128) } })
  const bytes = (r) => te.encode(JSON.stringify(r)).length
  assert.deepEqual([formOf(sized(fill('z'))), bytes(sized(fill('z'))) <= OWN_RECORD_BOUND], ['ok', true])
  assert.deepEqual([formOf(sized(fill('€'))), bytes(sized(fill('€'))) > OWN_RECORD_BOUND], ['oversize', true])
  assert.equal(formOf(sized(fill('\u0001'))), 'oversize')
  assert.equal(formOf({ ...sized(fill('€')), v: 'x-own-log/0.3' }), 'oversize', 'a record of another version is bounded too')
  assert.equal(formOf({ ...record, body: { ...record.body, contactId: 'z'.repeat(257) } }), 'malformed')
  // what cannot be written canonically is no record, and stops nothing else from being judged
  const lone = { ...record, body: { ...record.body, act: 'a\ud800' } }
  assert.equal(formOf(lone), 'malformed')
  assert.deepEqual(said(await judge(root, [lone, admit, record])), ['invalid:malformed', 'valid', 'valid'])
  await assert.rejects(() => signRecord({ ...unsigned(record), body: { ...record.body, act: 'a\ud800' } }, byLaptop), TypeError)
  await assert.rejects(() => signRecord({ ...unsigned(record), body: { ...record.body, extra: 1 } }, byLaptop), TypeError)
  await assert.rejects(() => signRecord(unsigned(record), async () => new Uint8Array(0)), TypeError)
  assert.deepEqual(said(await judge(root, [{ ...record, v: 'x-own-log/0.3' }, null, admit, record, record])), ['held:unsupported', 'invalid:malformed', 'valid', 'valid', 'duplicate'])
  // a record of another version is handed back as it came, in its canonical form
  const other = read({ ...record, v: 'x-own-log/0.3' })
  assert.deepEqual([other.form, other.v, JSON.parse(other.raw).sig], ['unsupported', 'x-own-log/0.3', record.sig])
})

test('two records that contradict each other: two admissions of one device id, two sent records for one act, two for one document, also of two admitted devices; neither has an effect, in either order', async () => {
  const { root, tk, admit, admitTablet, byFounder, byLaptop, byTablet, write } = await world(0x74)
  const { record } = await write('hello', 'act-w1')
  const admitAgain = await signRecord({ ...unsigned(admit), body: { device: tk.device, keyAgreement: tk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-9' } }, byFounder)
  const sameAct = await signRecord({ ...unsigned(record), body: { ...record.body, digest: 'u' + 'D'.repeat(43), threadId: '11111111-1111-4111-8111-111111111111' } }, byLaptop)
  const sameDoc = await signRecord({ ...unsigned(record), body: { ...record.body, act: 'act-w2', threadId: '22222222-2222-4222-8222-222222222222' } }, byLaptop)
  const tabletSays = await signRecord({ ...unsigned(record), signer: tk.device, parents: [await recordId(admitTablet)], body: { ...record.body, act: 'act-t1' } }, byTablet)
  for (const [name, set, want] of [
    ['device', [admit, admitAgain, record], ['conflict:device', 'conflict:device', 'invalid:unbound-writer']],
    ['act', [admit, record, sameAct], ['valid', 'conflict:act', 'conflict:act']],
    ['document', [admit, record, sameDoc], ['valid', 'conflict:document', 'conflict:document']],
    ['document, two devices', [admit, admitTablet, record, tabletSays], ['valid', 'valid', 'conflict:document', 'conflict:document']],
  ]) {
    const ids = await Promise.all(set.map((r) => recordId(r)))
    for (const p of perms(set.map((_, i) => i))) {
      const j = await judge(root, p.map((i) => set[i]))
      const got = verdictsOf(j)
      assert.deepEqual([name, ids.map((id) => got[id]), j.sent.length], [name, want, 0])
    }
  }
})

test('what is judged is a copy taken before anything waits: a record, a root or a member that reads differently each time changes nothing; and the two halves of the judgement are the whole', async () => {
  const { root, admit, write } = await world(0x77)
  const { record } = await write('hello', 'act-w1')
  const mine = structuredClone(record), mineRoot = { ...root }
  const judging = judge(mineRoot, [admit, mine])
  mine.body.contactId = 'c-someone-else'; mine.sig = 'zzz'; mineRoot.founder = record.signer; mineRoot.group = 'u' + 'X'.repeat(43)
  assert.deepEqual(said(await judging), ['valid', 'valid'])
  let n = 0
  const shifty = { ...record }
  Object.defineProperty(shifty, 'v', { enumerable: true, get: () => (++n === 1 ? 'x-own-log/0.3' : OWN_LOG) })
  assert.deepEqual([read(shifty).form, n], ['unsupported', 1])
  // standsAlone for each, relate for the set: the same as judge
  const standing = new Map()
  for (const x of [admit, record]) { const r = read(x); const { id, fault } = await standsAlone(root, r); assert.equal(fault, null); standing.set(id, r.record) }
  const related = relate(standing)
  assert.deepEqual([[...related.verdicts.values()].map((v) => v.status), related.sent.map((s) => s.body.act)], [['valid', 'valid'], ['act-w1']])
})
