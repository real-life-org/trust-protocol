// The person's own local name for a contact (trust.rename, codec 11): set, kept, cleared, refused when it is not a
// name; the name the view shows ranks it before the verified profile's and the one stated when the contact was met;
// a merge keeps the survivor's name, else the first one of the merged entries; nothing of it is sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { petnameOf, PETNAME_MAX } from '../dist/state.js'
import { T0, ev, opts, met, communityPerson } from './holder-fixture.mjs'

test('petnameOf: NFC, trimmed, 1 to PETNAME_MAX code points, no control or bidi characters', () => {
  assert.equal(PETNAME_MAX, 64)
  assert.equal(petnameOf('Mama'), 'Mama')
  assert.equal(petnameOf('  Mama  '), 'Mama')
  assert.equal(petnameOf('René'), 'René', 'composed to NFC')
  assert.equal(petnameOf('🙂'.repeat(64)), '🙂'.repeat(64), '64 code points, not 64 UTF-16 units')
  assert.equal(petnameOf('👨\u200d👩\u200d👧'), '👨\u200d👩\u200d👧', 'the joiner of an emoji sequence stays')
  assert.equal(petnameOf('Ali\u200b'), 'Ali\u200b', 'a zero-width space beside visible letters is kept as given')
  assert.equal(petnameOf('…'), '…', 'punctuation alone is visible')
  for (const bad of ['', '   ', 'x'.repeat(65), 'a\u0000b', 'a\nb', 'a\u0085b', 'a‮b', 'a⁦b', 'a‏b', '\u061c', 'Mama\u061c', '\u061cMama', '\u200b', '\u200b\u200d', '\u2060', '\ufeff', 'a\u2028b', null, 42, undefined]) {
    assert.equal(petnameOf(bad), null, JSON.stringify(bad))
  }
})

test('trust.rename: the name is kept and shown first; the same name again changes nothing; null clears it', async () => {
  const A = await communityPerson(0x41), B = await communityPerson(0x42)
  const { b } = await met(A, B)
  const before = await B.h.contact(b.id)
  assert.equal(before.petname, undefined)
  const stated = before.displayName
  const r = await B.h.rename(b.id, '  Mama ', opts(T0 + 10_000))
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(ev(r, 'contact.renamed').map((e) => e.contactId), [b.id])
  const named = await B.h.contact(b.id)
  assert.equal(named.petname, 'Mama')
  assert.equal(named.displayName, 'Mama', 'the own name is shown first')
  // the other sources stay readable beside it
  assert.equal(named.profileName ?? named.statedName, stated)
  // the same name again: nothing to record
  const again = await B.h.rename(b.id, 'Mama', opts(T0 + 11_000))
  assert.equal(again.ok, true); assert.equal(ev(again, 'contact.renamed').length, 0)
  // nothing goes out
  assert.equal((again.outbound ?? []).length, 0); assert.equal((r.outbound ?? []).length, 0)
  // cleared: the view falls back to what it showed before
  const cleared = await B.h.rename(b.id, null, opts(T0 + 12_000))
  assert.equal(cleared.ok, true); assert.equal(ev(cleared, 'contact.renamed').length, 1)
  const back = await B.h.contact(b.id)
  assert.equal(back.petname, undefined); assert.equal(back.displayName, stated)
  assert.ok(!Object.hasOwn((await B.read()).contacts[b.id], 'petname'), 'cleared means absent, not empty')
})

test('trust.rename: refusals; a refused name leaves the stored name as it was', async () => {
  const A = await communityPerson(0x43), B = await communityPerson(0x44)
  const { b } = await met(A, B)
  assert.equal((await B.h.rename(b.id, 'Mama', opts(T0 + 10_000))).ok, true)
  for (const bad of ['', '  ', 'x'.repeat(65), 'a‮b', '\u061c', '\u200b']) {
    assert.deepEqual(await B.h.rename(b.id, bad, opts(T0 + 11_000)), { ok: false, code: 'bad-name' }, JSON.stringify(bad))
  }
  assert.equal((await B.h.contact(b.id)).petname, 'Mama')
  assert.deepEqual(await B.h.rename('no-such-contact', 'X', opts(T0 + 12_000)), { ok: false, code: 'unknown-contact' })
})

test('trust.rename: a contact found under an alias is named under its entry id', async () => {
  const A = await communityPerson(0x45), B = await communityPerson(0x46), D = await communityPerson(0x47)
  const { b } = await met(A, B)
  const { b: bd } = await met(D, B, T0 + 20_000)
  assert.equal((await B.h.merge([b.id, bd.id], opts(T0 + 30_000))).ok, true)
  const merged = await B.h.contact(bd.id)
  const alias = merged.id === b.id ? bd.id : b.id
  const r = await B.h.rename(alias, 'Beide', opts(T0 + 31_000))
  assert.equal(r.ok, true)
  assert.deepEqual(ev(r, 'contact.renamed').map((e) => e.contactId), [merged.id])
  assert.equal((await B.h.contact(merged.id)).petname, 'Beide')
})

test('merge: the survivor keeps its name; without one it takes the name of a merged entry', async () => {
  for (const named of ['survivor', 'merged', 'both']) {
    const A = await communityPerson(0x48), B = await communityPerson(0x49), D = await communityPerson(0x4a)
    const { b } = await met(A, B)
    const { b: bd } = await met(D, B, T0 + 20_000)
    // which one survives is the merge's rule (entry order); read it from a probe merge on a copy of the names
    if (named !== 'merged') assert.equal((await B.h.rename(b.id, 'Anna', opts(T0 + 21_000))).ok, true)
    if (named !== 'survivor') assert.equal((await B.h.rename(bd.id, 'Dora', opts(T0 + 22_000))).ok, true)
    assert.equal((await B.h.merge([b.id, bd.id], opts(T0 + 30_000))).ok, true)
    const merged = await B.h.contact(b.id)
    const survivorWasB = merged.id === b.id
    const expect = named === 'both' ? (survivorWasB ? 'Anna' : 'Dora') : named === 'survivor' ? 'Anna' : 'Dora'
    assert.equal(merged.petname, expect, `${named}: survivor ${survivorWasB ? 'A' : 'D'}`)
    assert.equal(merged.displayName, expect)
  }
})
