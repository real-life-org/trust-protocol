#!/usr/bin/env node
// A lifting act (unblock, resume, trust, a class not off) may carry the
// contact's `joined` mark as its caller read it (`ifJoined`): it is
// refused with contact-joined once an entry was merged into the contact
// or a relationship chained onto one of its, since the caller did not see
// what that brought. A restricting act runs whatever the mark says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { T0, ev, opts, settle, met, scanned, communityPerson } from './holder-fixture.mjs'

/** A and B met; A scans B again and B books the bundle: B holds the known
 *  contact and a fresh one, not yet chained. `chain()` accepts and settles. */
async function metAgain (seedA, seedB) {
  const A = await communityPerson(seedA), B = await communityPerson(seedB)
  const { b } = await met(A, B)
  const { bundle } = await scanned(A, B, T0 + 100_000)
  const got = await B.h.receive(bundle.envelope, T0 + 102_000)
  const fresh = ev(got, 'contact.added')[0].contactId
  const chain = async () => {
    const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm')
    const d = await B.h.decide(prompt.id, 'accept', opts(T0 + 103_000))
    await settle([A, B], [...got.outbound, ...d.outbound], T0 + 104_000)
    assert.equal((await B.h.contacts()).length, 1, 'the re-encounter chained')
  }
  return { A, B, known: b.id, fresh, chain }
}
const joined = async (P, id) => (await P.h.contact(id)).joined
const T = T0 + 200_000

test('lifting acts: an unblock of the known contact taken before the fresh one, blocked, was chained into it is refused — the block of the fresh contact holds for the person; with the mark read after the join it runs', async () => {
  const { B, known, fresh, chain } = await metAgain(0x51, 0x52)
  const before = await joined(B, known)
  assert.equal((await B.h.block(fresh, opts(T0 + 102_500))).ok, true)
  assert.equal(await joined(B, known), before, 'a block of another contact changes nothing of the mark')
  await chain()
  assert.equal((await B.h.contact(known)).blocked, true)
  assert.deepEqual(await B.h.unblock(known, opts(T, { ifJoined: before })), { ok: false, code: 'contact-joined' })
  assert.equal((await B.h.contact(known)).blocked, true)
  const now = await joined(B, known)
  assert.notEqual(now, before)
  assert.equal(await joined(B, fresh), now, 'read under the alias: the same mark')
  assert.equal((await B.h.unblock(known, opts(T + 1000, { ifJoined: now }))).ok, true)
  assert.equal((await B.h.contact(known)).blocked, false)
})

test('lifting acts: an unblock taken for the fresh contact before it was chained into a blocked one is refused under its alias', async () => {
  const { B, known, fresh, chain } = await metAgain(0x53, 0x54)
  const before = await joined(B, fresh)
  assert.equal((await B.h.block(known, opts(T0 + 102_500))).ok, true)
  await chain()
  assert.deepEqual(await B.h.unblock(fresh, opts(T, { ifJoined: before })), { ok: false, code: 'contact-joined' })
  assert.equal((await B.h.contact(known)).blocked, true)
})

test('lifting acts: every lifting act is refused on a mark read before the join — resume, trust, a class on or default, a group class on or default; nothing of the contact changes', async () => {
  const { B, known, fresh, chain } = await metAgain(0x55, 0x56)
  const before = await joined(B, known)
  assert.equal((await B.h.pauseTrust(fresh, true, opts(T0 + 102_500))).ok, true)
  await chain()
  const view = async () => { const c = await B.h.contact(known); return { trust: c.trust, classes: c.classes, blocked: c.blocked } }
  const was = await view()
  const o = (n) => opts(T + n, { ifJoined: before })
  const no = { ok: false, code: 'contact-joined' }
  assert.deepEqual(await B.h.pauseTrust(known, false, o(1)), no)
  assert.deepEqual(await B.h.trust(known, o(2)), no)
  assert.deepEqual(await B.h.setClass(known, 'star', 'on', o(3)), no)
  assert.deepEqual(await B.h.setClass(known, 'star', 'default', o(4)), no)
  assert.deepEqual(await B.h.setGroupClass(known, 'g1', 'on', o(5)), no)
  assert.deepEqual(await B.h.setGroupClass(known, 'g1', 'default', o(6)), no)
  assert.deepEqual(await view(), was)
})

test('lifting acts: a restricting act runs on a mark read before the join — block, pause, trust withdrawn, a class off, a group class off', async () => {
  const { B, known, chain } = await metAgain(0x57, 0x58)
  const before = await joined(B, known)
  await chain()
  const o = (n) => opts(T + n, { ifJoined: before })
  for (const r of [
    await B.h.block(known, o(1)), await B.h.pauseTrust(known, true, o(2)), await B.h.untrust(known, o(3)),
    await B.h.setClass(known, 'profile', 'off', o(4)), await B.h.setGroupClass(known, 'g1', 'off', o(5)),
  ]) assert.equal(r.ok, true, JSON.stringify(r))
  const c = await B.h.contact(known)
  assert.equal(c.blocked, true)
  assert.equal(c.trust.paused, true)
  assert.equal(c.classes.profile.setting, 'off')
})

test('lifting acts: the mark changes with a manual merge and with nothing a setting, a block or a message does; without ifJoined a lifting act runs as before', async () => {
  const A = await communityPerson(0x59), B = await communityPerson(0x5a), D = await communityPerson(0x5b)
  const { b } = await met(A, B)
  const m0 = await joined(B, b.id)
  assert.equal(typeof m0, 'string')
  assert.equal((await B.h.block(b.id, opts(T0 + 10_000))).ok, true)
  assert.equal((await B.h.pauseTrust(b.id, true, opts(T0 + 11_000))).ok, true)
  assert.equal((await B.h.unblock(b.id, opts(T0 + 12_000, { ifJoined: m0 }))).ok, true)
  assert.equal(await joined(B, b.id), m0)
  const { b: bd } = await met(D, B, T0 + 40_000)
  const md = await joined(B, bd.id)
  assert.notEqual(md, m0, 'two contacts, two marks')
  assert.equal((await B.h.merge([b.id, bd.id], opts(T0 + 50_000))).ok, true)
  const merged = await B.h.contact(b.id)
  assert.notEqual(merged.joined, m0)
  assert.notEqual(merged.joined, md)
  assert.deepEqual(await B.h.pauseTrust(b.id, false, opts(T0 + 51_000, { ifJoined: m0 })), { ok: false, code: 'contact-joined' })
  assert.deepEqual(await B.h.pauseTrust(bd.id, false, opts(T0 + 52_000, { ifJoined: md })), { ok: false, code: 'contact-joined' })
  assert.equal((await B.h.pauseTrust(b.id, false, opts(T0 + 53_000))).ok, true)
})

test('lifting acts: ifJoined that is not a string is a caller error', async () => {
  const A = await communityPerson(0x5c), B = await communityPerson(0x5d)
  const { b } = await met(A, B)
  await assert.rejects(B.h.unblock(b.id, opts(T0 + 10_000, { ifJoined: 7 })), TypeError)
  await assert.rejects(B.h.pauseTrust(b.id, false, opts(T0 + 11_000, { ifJoined: null })), TypeError)
})

test('lifting acts: the mark says what the contact is made of — once the merged-in relationship has left again it is the mark from before, and a lifting act taken before the merge runs on the contact as it was taken for (review of #273)', async () => {
  const A = await communityPerson(0x5e), B = await communityPerson(0x5f), D = await communityPerson(0x60)
  const { b } = await met(A, B)
  const { b: bd } = await met(D, B, T0 + 40_000)
  const rel = (await B.h.contact(bd.id)).relationships[0].id
  assert.equal((await B.h.block(b.id, opts(T0 + 45_000))).ok, true)
  const mark = await joined(B, b.id)
  assert.equal((await B.h.merge([b.id, bd.id], opts(T0 + 50_000))).ok, true)
  const merged = (await B.h.contact(b.id)).id
  assert.deepEqual(await B.h.unblock(b.id, opts(T0 + 51_000, { ifJoined: mark })), { ok: false, code: 'contact-joined' })
  assert.equal((await B.h.depart(merged, opts(T0 + 52_000, { relationshipId: rel }))).ok, true)
  const back = (await B.h.contacts()).find((c) => c.joined === mark)
  assert.ok(back, 'the contact as it was before the merge')
  assert.equal((await B.h.unblock(back.id, opts(T0 + 53_000, { ifJoined: mark }))).ok, true)
})
