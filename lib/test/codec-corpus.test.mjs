// The codec's accept and reject corpus (codec-corpus.mjs): today's decodeState and encodeState say, for every
// case, exactly what fixtures/codec-corpus/outcomes.json recorded: the SHA-256 of the canonical text where they accept,
// the error class, code and path where they refuse. A baseline for any later admission path of the state, which
// must say the same. To change the file on purpose: `node test/fixtures/gen-codec-corpus.mjs`, and read its diff.
//
// Beside the comparison, the acceptances a cut of the state into rows would have to keep are pinned by name
// (review "§§4–5": what a cut can erase).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeState, encodeState } from '../dist/codec.js'
import { corpusCases, generate, outcomeOf, MUTATIONS, EXPECTED } from './codec-corpus.mjs'

const file = JSON.parse(readFileSync(EXPECTED, 'utf8'))
let cases, uncovered

// the setup runs at the top level, before any test is registered: node:test of Node 20.0.0 never runs a `before`
// hook at the top level of a file (20.0 is the smallest version the package names)
{
  cases = []
  for await (const c of corpusCases()) cases.push(c)
  uncovered = (await generate()).uncovered
}

test('the corpus file holds exactly the cases the tables generate, counted per kind', () => {
  const names = cases.map((c) => c.name)
  assert.equal(new Set(names).size, names.length, 'case names are unique')
  assert.deepEqual(names.filter((n) => !Object.hasOwn(file.cases, n)), [], 'cases the file does not hold')
  assert.deepEqual(Object.keys(file.cases).filter((n) => !names.includes(n)), [], 'cases in the file no table generates')
  const counts = Object.fromEntries(Object.keys(MUTATIONS).map((k) => [k, cases.filter((c) => c.kind === k).length]))
  assert.deepEqual(counts, file.counts)
  assert.deepEqual(uncovered, file.uncovered)
  for (const k of Object.keys(MUTATIONS)) assert.ok(counts[k] > 0, `no case of ${k}`)
})

for (const kind of Object.keys(MUTATIONS)) {
  test(`today's codec says what the corpus recorded: ${kind}`, () => {
    const differ = []
    for (const c of cases.filter((x) => x.kind === kind)) {
      const got = outcomeOf(c)
      if (JSON.stringify(got) !== JSON.stringify(c.expect)) differ.push(`${c.name}: ${JSON.stringify(got)}, recorded ${JSON.stringify(c.expect)}`)
    }
    assert.deepEqual(differ, [])
  })
}

test('every stored fixture decodes through the migration chain (or is refused as recorded)', () => {
  const fixtures = cases.filter((c) => c.kind === 'fixture' && c.name.startsWith('fixture/state-v'))
  assert.ok(fixtures.length >= 60)
  // the clean cut of lib 0.8 (codec.ts): its Type URIs are refused after the migration
  assert.deepEqual(fixtures.filter((c) => !c.expect.ok).map((c) => [c.name, c.expect.code]), [['fixture/state-v3-lib-0.8.json/decode', 'codec-type-uri']])
})

// ── what a cut of the state would have to keep (today's codec accepts it) ──

const caseNamed = (name) => { const c = cases.find((x) => x.name === name); assert.ok(c, name); return c }

test('an empty inner map of messages.records is accepted and kept: a table of rows would hold no row for it', () => {
  const c = caseNamed('empty-inner-map/messages.records.x@live/decode')
  assert.equal(c.expect.ok, true)
  assert.deepEqual(decodeState(c.input()).messages.records.x, {})
  assert.notEqual(c.expect.sha256, caseNamed('fixture/base@live/decode').expect.sha256)
})

test('every keyed collection takes an entry under __proto__, constructor, the empty string and a numeric key where its id says the same', () => {
  const c = caseNamed('special-key/contacts.proto@register/decode')
  assert.equal(c.expect.ok, true)
  const s = decodeState(c.input())
  assert.ok(Object.hasOwn(s.contacts, '__proto__'), 'an own member, not the prototype')
  assert.equal(Object.getPrototypeOf(s.contacts), Object.prototype)
  // a lone surrogate in a key is never JSON
  assert.equal(caseNamed('special-key/contacts.surrogate@register/decode').expect.code, 'not-json')
})

test('collections without an id rule take an entry under any key: outbox, effects, rates, records, own envelopes and own records', () => {
  for (const path of ['outbox', 'effects', 'messages.rates', 'messages.records', 'own.envelopes', 'own.records', 'addresses.keys', 'openings.led', 'register.pairNonces']) {
    const c = cases.find((x) => x.name.startsWith(`key-differs/${path}@`) && x.via === 'decode')
    assert.equal(c.expect.ok, true, path)
  }
})

test('numbers: text forms are canonicalised, -0 is read as 0, and an unsafe integer inside an open JSON value changes its value', () => {
  for (const site of ['lastWhen', 'openings.count', 'profile.body']) {
    assert.equal(caseNamed(`number/${site}.text-one-point-zero@register/decode`).expect.ok, true)
    assert.equal(caseNamed(`number/${site}.text-minus-zero@register/decode`).expect.ok, true)
  }
  assert.equal(caseNamed('number/lastWhen.text-unsafe@register/decode').expect.code, 'shape')
  const c = caseNamed('number/profile.body.text-unsafe@register/decode')
  assert.equal(c.expect.ok, true)
  assert.equal(decodeState(c.input()).profile.body, 9007199254740992)
})

test('a Type URI of the form before Delivery 0.84: decodeState refuses it, and encodeState refuses it alike, at the same path', () => {
  for (const site of ['outbox.*.type', 'joining.invites.*.invite.type']) {
    const d = cases.find((x) => x.name.startsWith(`type-uri/${site}@`) && x.via === 'decode')
    const e = cases.find((x) => x.name.startsWith(`type-uri/${site}@`) && x.via === 'encode')
    assert.equal(d.expect.code, 'codec-type-uri', site)
    assert.equal(e.expect.code, 'codec-type-uri', site)
    assert.equal(e.expect.path, d.expect.path, site)
    assert.throws(() => encodeState(e.input()), { code: 'codec-type-uri' })
  }
})

test('the own stock: legacy may name items that are gone or not adopted; a record under its own: key is not checked against its digest', () => {
  assert.equal(caseNamed('cross/legacy-names-an-item-gone@transport/decode').expect.ok, true)
  assert.equal(caseNamed('cross/legacy-names-an-item-not-adopted@transport/decode').expect.ok, true)
  assert.equal(caseNamed('cross/legacy-misses-an-adopted-item@transport/decode').expect.path, '$.own.legacy')
  assert.equal(caseNamed('key-differs/own.records@transport/decode').expect.ok, true)
})

test('an array kept as a set without order takes any order; a sorted set does not', () => {
  for (const name of ['register.labels', 'entryOrder.heads', 'addresses.tombstones', 'recognition.register.pairs.*.out.docs']) {
    assert.equal(cases.find((x) => x.name.startsWith(`order/${name}.unique`) && x.via === 'decode').expect.ok, true, name)
  }
  for (const name of ['messages.ready', 'joining.surfaced', 'own.legacy', 'recognition.register.facts.tuples']) {
    assert.equal(cases.find((x) => x.name.startsWith(`order/${name}.sorted`) && x.via === 'decode').expect.ok, false, name)
  }
})
