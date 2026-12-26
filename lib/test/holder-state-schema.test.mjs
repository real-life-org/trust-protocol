#!/usr/bin/env node
// The non-normative HolderState schemas of codecs 3 to 17
// (lib/schemas/holder-state-v<n>.schema.json): the generated types are
// fresh, every fixture of a codec is valid under its schema and its codec
// validator, and the two agree on the fixtures and on mutations of them —
// but for the rules a schema cannot state (a record's id equals its key;
// an envelope's rkid equals its recipient's keyAgreement; a set of
// strings is sorted; a tuple is no candidate of itself; an adopted outbox
// item holds no second submitted step; a contact's petname is in NFC,
// trimmed and free of control characters; what the recognition register of
// codec 12 says from one of its fields to another), which the codec alone
// checks. Of the own devices' stock (codec 13) the codec alone checks that a
// stored record reads as one of the version it names (of this profile under
// own:, of another under raw:), that an acknowledgement is kept under what
// it was judged on, and that legacy is sorted, names each digest once and
// names every adopted outbox item; from codec 14 on, a record of either
// version this library reads under own:, and under raw: whatever another
// version than 0.1 names, read or not. What the openings of codec 15 say
// against the relationships the invariants check, neither the schema nor
// the codec.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { makeValidator } from '../dist/core.js'
import { VALIDATORS, StateCodecError } from '../dist/internal.js'
import { renderHolderStateTypes } from '../../scripts/build-holder-state-types.mjs'

const CODECS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]
const SCHEMA = Object.fromEntries(CODECS.map((n) => [n, JSON.parse(readFileSync(new URL(`../schemas/holder-state-v${n}.schema.json`, import.meta.url), 'utf8'))]))
const V = Object.fromEntries(CODECS.map((n) => [n, makeValidator({ [SCHEMA[n].$id]: SCHEMA[n] })]))
const schemaErrs = (n, x) => V[n].validate(x, SCHEMA[n], SCHEMA[n])
const FIX = new URL('./fixtures/', import.meta.url)
/** [file, state, codec]: a fixture is of the codec its name carries */
const fixtures = readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(new URL(f, FIX), 'utf8')), Number(/^state-v(\d+)/.exec(f)[1])])
const codecErr = (n, x) => { try { VALIDATORS[n](x); return null } catch (e) { if (e instanceof StateCodecError) return e; throw e } }
const CODEC_ONLY = /must equal its key|a view stands under its digest|the view named is not among trustViews|must equal its envelope id|must equal recipient\.keyAgreement|a sorted set expected|a tuple is no candidate of itself|an adopted item is never submitted again|a local name as petnameOf keeps it|no record of the profile in its canonical form|no record of another version of the profile|not the version of the record|not under what it was judged on|codec 13 holds records of x-own-log\/0\.1 alone under an id|sorted, each digest once|is not named|login service: |recognition: |due: /

test('holder-state schema: lib/src/holder-state-v<n>.ts is the generator\'s output for every codec (no drift)', () => {
  for (const n of CODECS) {
    assert.equal(readFileSync(new URL(`../src/holder-state-v${n}.ts`, import.meta.url), 'utf8'), renderHolderStateTypes(SCHEMA[n], n),
      'run node scripts/build-holder-state-types.mjs')
  }
})

test('holder-state schema: every fixture is valid under its codec\'s schema and validator', () => {
  for (const n of CODECS) assert.ok(fixtures.some(([, , c]) => c === n), `fixtures of codec ${n}`)
  for (const [f, s, n] of fixtures) {
    assert.deepEqual(schemaErrs(n, s), [], f)
    assert.equal(codecErr(n, s), null, f)
  }
})

// deterministic mutations: every node on the way, each of a few edits
function * paths (x, at = []) {
  yield at
  if (x !== null && typeof x === 'object') for (const k of Object.keys(x)) yield * paths(x[k], [...at, k])
}
const getAt = (x, p) => p.reduce((n, k) => n[k], x)
let seed = 7
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
const EDITS = [
  ['delete', (parent, k) => { if (Array.isArray(parent)) parent.splice(Number(k), 1); else delete parent[k] }],
  ['to-string', (parent, k) => { parent[k] = 'x' }],
  ['to-number', (parent, k) => { parent[k] = -1 }],
  ['to-null', (parent, k) => { parent[k] = null }],
  ['to-object', (parent, k) => { parent[k] = { extra: 1 } }],
  ['to-array', (parent, k) => { parent[k] = [] }],
  ['add-field', (parent, k) => { const v = parent[k]; if (v && typeof v === 'object' && !Array.isArray(v)) v.zzExtra = 1; else parent[k] = true }],
]

test('holder-state schema: the codec and the schema agree on mutations of the fixtures (but for the rules only the codec states)', () => {
  let n = 0, rejected = 0, codecOnly = 0
  for (const [f, s, c] of fixtures) {
    const all = [...paths(s)].filter((p) => p.length >= 1)
    for (let i = 0; i < 400; i++) {
      const p = all[rnd(all.length)]
      const [name, edit] = EDITS[rnd(EDITS.length)]
      const m = structuredClone(s)
      edit(getAt(m, p.slice(0, -1)), p[p.length - 1])
      const ce = codecErr(c, m), se = schemaErrs(c, m)
      n++
      if (ce && !se.length) {
        assert.match(ce.message, CODEC_ONLY, `${f} ${name} at ${p.join('.')}: the codec refuses (${ce.message}) what the schema takes`)
        codecOnly++
      } else {
        assert.equal(!!ce, se.length > 0, `${f} ${name} at ${p.join('.')}: codec ${ce ? ce.message : 'ok'} vs schema ${se.slice(0, 2).join('; ') || 'ok'}`)
      }
      if (ce) rejected++
    }
  }
  assert.ok(rejected > n / 2, `most mutations are refused (${rejected}/${n}, ${codecOnly} by the codec alone)`)
})

test('holder-state schema: the conditional rules — a listed group without memberAnchor, a snapshot without its digest, a known duty in the wrong shape, an attribution half present; an unknown duty kind passes both', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v3.json')
  const [, o] = fixtures.find(([f]) => f === 'state-v3-open.json')
  const both = (m, ok, why) => { assert.equal(codecErr(3, m) === null, ok, `codec: ${why}`); assert.equal(schemaErrs(3, m).length === 0, ok, `schema: ${why}`) }
  const half = structuredClone(o); const cd = Object.keys(half.joining.invites)[0]; delete half.joining.invites[cd].contactId
  both(half, false, 'an invitation with a tuple but no contact')
  const none = structuredClone(o); delete none.joining.invites[cd].contactId; delete none.joining.invites[cd].rkid
  both(none, true, 'an invitation attributed to no relationship (RLTP-MT-3100)')
  const g = structuredClone(s); const gid = Object.keys(g.groups)[0]; delete g.groups[gid].memberAnchor
  both(g, false, 'listed group without memberAnchor')
  const t = structuredClone(s); const tu = Object.values(t.relationships)[0].tuples[0]; tu.starOut.snapshot = null; tu.starOut.snapshotDigest = 'x'
  both(t, false, 'snapshot null, digest set')
  const d = structuredClone(s); d.duties.x = { kind: 'merge', v: 1, id: 'x', relId: 'r' }
  both(d, false, 'a merge duty without entryIds and witness')
  const u = structuredClone(s); u.duties.y = { kind: 'merge', v: 2, id: 'y', anything: [1, 2] }
  both(u, true, 'a merge duty of version 2 is kept as it is')
  const w = structuredClone(s); w.duties.z = { kind: 'future-kind', v: 1, id: 'z', field: { a: 1 } }
  both(w, true, 'an unknown kind is kept as it is')
  // codec 3: a stored ack is sent exactly when it names why, held only while unsent
  const [, tr] = fixtures.find(([f]) => f === 'state-v3-transport.json')
  const sentK = Object.keys(tr.effects).find((k) => tr.effects[k].ack?.sentBy === 'accepted')
  const heldK = Object.keys(tr.effects).find((k) => tr.effects[k].ack?.held !== undefined)
  const a1 = structuredClone(tr); delete a1.effects[sentK].ack.sentBy
  both(a1, false, 'sent without sentBy')
  const a2 = structuredClone(tr); a2.effects[heldK].ack.sentBy = 'horizon'
  both(a2, false, 'unsent with sentBy')
  const a3 = structuredClone(tr); a3.effects[sentK].ack.held = 'offline'
  both(a3, false, 'held and sent')
  const a4 = structuredClone(tr); a4.effects[heldK].ack.held = 'carrier-refused-retriable'
  both(a4, true, 'held for another reason')
  // codec 4: an accepted step may carry held: true (Delivery RLTP-DEL-6140), no other step, no other value; codec 3 knows none
  const [, t4] = fixtures.find(([f]) => f === 'state-v4-transport.json')
  const both4 = (m, ok, why) => { assert.equal(codecErr(4, m) === null, ok, `codec 4: ${why}`); assert.equal(schemaErrs(4, m).length === 0, ok, `schema 4: ${why}`) }
  const [hd] = Object.keys(t4.outbox).filter((k) => t4.outbox[k].history.some((x) => x.held === true))
  both4(t4, true, 'a held step')
  const h1 = structuredClone(t4); h1.outbox[hd].history.at(-1).held = false
  both4(h1, false, 'held false')
  const h2 = structuredClone(t4); h2.outbox[hd].history[0].held = true
  both4(h2, false, 'held on a submitted step')
  const h3 = structuredClone(t4); h3.codec = 3
  both(h3, false, 'held in codec 3')
})

test('holder-state schema: codec 7 — the schema and the validator refuse the same breaks of a logins service, and take a well-formed one', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v7.json')
  const both7 = (m, ok, why) => { assert.equal(codecErr(7, m) === null, ok, `codec 7: ${why}`); assert.equal(schemaErrs(7, m).length === 0, ok, `schema 7: ${why}`) }
  const keys = Object.keys(s.logins.services)
  const scid = keys.find((k) => s.logins.services[k].deactivated !== true)
  const gone = keys.find((k) => s.logins.services[k].deactivated === true)
  const edit = (f) => { const m = structuredClone(s); f(m.logins.services); return m }
  both7(s, true, 'the fixture')
  both7(edit((x) => { x[scid].versions = 0 }), false, 'versions 0')
  both7(edit((x) => { x[gone].deactivated = false }), false, 'deactivated false')
  both7(edit((x) => { x[scid].identity.log = [] }), false, 'an empty identifier log')
  both7(edit((x) => { x[scid].identity.log = ['1-a'] }), false, 'an identifier log entry that is no object')
  both7(edit((x) => { x[scid].identity.index = -1 }), false, 'a key counter of -1')
  both7(edit((x) => { delete x[scid].identity }), false, 'no identity')
  both7(edit((x) => { x[scid].extra = 1 }), false, 'a further member')
  both7(edit((x) => { delete x[gone].deactivated }), true, 'deactivated is optional')
  const noSlice = structuredClone(s); delete noSlice.logins
  both7(noSlice, false, 'no logins slice')
})

test('holder-state schema: codec 8 — the schema and the validator take and refuse the same for outAcked on an encounter record', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v8.json')
  const both8 = (m, ok, why) => { assert.equal(codecErr(8, m) === null, ok, `codec 8: ${why}`); assert.equal(schemaErrs(8, m).length === 0, ok, `schema 8: ${why}`) }
  const own = Object.keys(s.encounter.records).find((k) => s.encounter.records[k].outAcked === true)
  assert.ok(own, 'the fixture holds an acknowledged record')
  const edit = (f) => { const m = structuredClone(s); f(m.encounter.records[own]); return m }
  both8(s, true, 'the fixture: outAcked true')
  both8(edit((r) => { r.outAcked = false }), false, 'outAcked false')
  both8(edit((r) => { delete r.outAcked }), true, 'outAcked absent')
  both8(edit((r) => { r.extra = true }), false, 'a further member')
  // an acknowledgement needs what was acknowledged: a credential issued later would count as acknowledged before its first ack
  both8(edit((r) => { r.out = null; r.counterPending = false }), false, 'outAcked without an own credential')
  both8(edit((r) => { r.out = null; r.counterPending = false; delete r.outAcked }), true, 'no own credential and no acknowledgement')
})

test('holder-state schema: codec 9 — the schema and the validator take and refuse the same for a tuple\'s candidates and its kept probe; order and the own label only the validator states', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v9.json')
  const both9 = (m, ok, why) => { assert.equal(codecErr(9, m) === null, ok, `codec 9: ${why}`); assert.equal(schemaErrs(9, m).length === 0, ok, `schema 9: ${why}`) }
  const codecOnly9 = (m, why) => { assert.notEqual(codecErr(9, m), null, `codec 9: ${why}`); assert.deepEqual(schemaErrs(9, m), [], `schema 9 cannot state it: ${why}`) }
  const at = (pred) => { for (const [id, r] of Object.entries(s.relationships)) { const i = r.tuples.findIndex(pred); if (i >= 0) return [id, i] } return null }
  const named = at((t) => t.candidates.length > 0)
  const kept = at((t) => t.probeIn.kept !== null)
  assert.ok(named, 'the fixture holds a tuple with candidates')
  assert.ok(kept, 'the fixture holds a tuple with a kept probe')
  const edit = ([id, i], f) => { const m = structuredClone(s); f(m.relationships[id].tuples[i]); return m }
  both9(s, true, 'the fixture')
  // candidates
  both9(edit(named, (t) => { delete t.candidates }), false, 'candidates absent')
  both9(edit(named, (t) => { t.candidates = [] }), true, 'no candidates')
  both9(edit(named, (t) => { t.candidates = null }), false, 'candidates null')
  both9(edit(named, (t) => { t.candidates = [1] }), false, 'a candidate not a string')
  both9(edit(named, (t) => { t.candidates = [t.candidates[0], t.candidates[0]] }), false, 'a candidate twice')
  // a schema has no keyword for an order or for a value of a sibling member
  codecOnly9(edit(named, (t) => { t.candidates = ['pair/z', 'pair/a'] }), 'unsorted candidates')
  codecOnly9(edit(named, (t) => { t.candidates = [t.ownPairLabel] }), 'a tuple naming itself')
  // probeIn.kept
  both9(edit(kept, (t) => { delete t.probeIn.kept }), false, 'kept absent')
  both9(edit(kept, (t) => { t.probeIn.kept = null }), true, 'kept null')
  both9(edit(kept, (t) => { t.probeIn.kept.extra = 1 }), false, 'a kept probe with a further member')
  both9(edit(kept, (t) => { delete t.probeIn.kept.at }), false, 'a kept probe without its time')
  both9(edit(kept, (t) => { t.probeIn.kept.at = -1 }), false, 'a negative time')
  both9(edit(kept, (t) => { t.probeIn.kept.at = 1.5 }), false, 'a time not an integer')
  both9(edit(kept, (t) => { t.probeIn.kept.probe = 1 }), false, 'a probe sequence not a string')
  both9(edit(kept, (t) => { t.probeIn.kept.probe = '01' }), false, 'a probe sequence not canonical')
  both9(edit(kept, (t) => { t.probeIn.kept.blinded = [] }), true, 'no blinded values')
  both9(edit(kept, (t) => { const b = t.probeIn.kept.blinded; t.probeIn.kept.blinded = [b[0], b[0]] }), false, 'a blinded value twice')
  codecOnly9(edit(kept, (t) => { const b = t.probeIn.kept.blinded; t.probeIn.kept.blinded = [b[1], b[0]] }), 'unsorted blinded values')
  // neither member is a field of codec 8
  const eight = { ...structuredClone(s), codec: 8 }
  for (const r of Object.values(eight.relationships)) for (const t of r.tuples) delete t.probeIn.kept
  assert.notEqual(codecErr(8, eight), null, 'codec 8: candidates is no field')
  assert.ok(schemaErrs(8, eight).length > 0, 'schema 8: candidates is no field')
})

test('holder-state schema: codec 10 — the schema and the validator take and refuse the same for an adopted outbox item; a second submitted step only the validator states', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v10-transport.json')
  const both10 = (m, ok, why) => { assert.equal(codecErr(10, m) === null, ok, `codec 10: ${why}`); assert.equal(schemaErrs(10, m).length === 0, ok, `schema 10: ${why}`) }
  const codecOnly10 = (m, why) => { assert.notEqual(codecErr(10, m), null, `codec 10: ${why}`); assert.deepEqual(schemaErrs(10, m), [], `schema 10 cannot state it: ${why}`) }
  const d = Object.keys(s.outbox).find((k) => s.outbox[k].adopted === true && s.outbox[k].history.length === 1)
  assert.ok(d, 'the fixture holds an adopted item in flight')
  const at = s.outbox[d].history[0].at
  const edit = (f) => { const m = structuredClone(s); f(m.outbox[d]); return m }
  both10(s, true, 'the fixture')
  both10(edit((it) => { delete it.adopted }), true, 'not adopted')
  both10(edit((it) => { it.adopted = false }), false, 'adopted false')
  both10(edit((it) => { it.attempt = 2 }), false, 'attempt 2')
  both10(edit((it) => { it.nextAttemptAt = at + 1000 }), false, 'a retry time')
  both10(edit((it) => { it.history.push({ status: 'accepted', at: at + 1 }) }), false, 'an accepted step')
  both10(edit((it) => { it.history.push({ status: 'awaiting-transport', at: at + 1, reason: 'offline' }) }), false, 'an awaiting-transport step')
  both10(edit((it) => { it.history = [{ status: 'delivered', at, late: false }] }), false, 'no submitted step')
  both10(edit((it) => { it.history.push({ status: 'delivered', at: at + 1, late: false }) }), true, 'delivered')
  // a schema has no keyword for "at most one" in this validator (no maxContains)
  codecOnly10(edit((it) => { it.history.push({ status: 'submitted', at: at + 1, attempt: 1 }) }), 'two submitted steps')
  // adopted is no field of codec 9
  const nine = { ...structuredClone(s), codec: 9 }
  assert.notEqual(codecErr(9, nine), null, 'codec 9: adopted is no field')
  assert.ok(schemaErrs(9, nine).length > 0, 'schema 9: adopted is no field')
})

test('holder-state schema: codec 11 — the schema and the validator take and refuse the same for the length and type of a contact\'s petname; NFC, surrounding white space and control characters only the validator states', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v11.json')
  const both11 = (m, ok, why) => { assert.equal(codecErr(11, m) === null, ok, `codec 11: ${why}`); assert.equal(schemaErrs(11, m).length === 0, ok, `schema 11: ${why}`) }
  const codecOnly11 = (m, why) => { assert.notEqual(codecErr(11, m), null, `codec 11: ${why}`); assert.deepEqual(schemaErrs(11, m), [], `schema 11 cannot state it: ${why}`) }
  const id = Object.keys(s.contacts).find((k) => s.contacts[k].petname !== undefined)
  assert.ok(id, 'the fixture holds a named contact')
  const named = (v) => { const m = structuredClone(s); m.contacts[id].petname = v; return m }
  both11(s, true, 'the fixture')
  both11((() => { const m = structuredClone(s); delete m.contacts[id].petname; return m })(), true, 'no petname')
  both11(named('x'.repeat(64)), true, '64 code points')
  both11(named('\u{1F600}'.repeat(64)), true, '64 code points beyond the BMP')
  both11(named(''), false, 'the empty name')
  both11(named('x'.repeat(65)), false, '65 code points')
  both11(named('\u{1F600}'.repeat(65)), false, '65 code points beyond the BMP')
  both11(named(7), false, 'a number')
  both11(named(null), false, 'null')
  codecOnly11(named('  Mama'), 'surrounding white space')
  codecOnly11(named('a\u202eb'), 'a bidi override')
  codecOnly11(named('a\u0007b'), 'a C0 control')
  codecOnly11(named('e\u0301'), 'a name not in NFC')
  // petname is no field of codec 10
  const ten = { ...structuredClone(s), codec: 10 }
  assert.notEqual(codecErr(10, ten), null, 'codec 10: petname is no field')
  assert.ok(schemaErrs(10, ten).length > 0, 'schema 10: petname is no field')
})

test('holder-state schema: codec 12 — the schema and the validator take the recognition register of the fixture and refuse the same breaks of its form; what refers from one field to another only the validator states', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v12-recognition.json')
  const both12 = (m, ok, why) => { assert.equal(codecErr(12, m) === null, ok, `codec 12: ${why}`); assert.equal(schemaErrs(12, m).length === 0, ok, `schema 12: ${why}`) }
  const codecOnly12 = (m, why) => { const e = codecErr(12, m); assert.notEqual(e, null, `codec 12: ${why}`); assert.match(e.message, CODEC_ONLY, why); assert.equal(schemaErrs(12, m).length, 0, `schema 12 cannot state it: ${why}`) }
  const reg = s.recognition.register
  const [pair] = Object.keys(reg.pairs)
  const [t0, t1] = reg.facts.tuples
  const edit = (fn) => { const m = structuredClone(s); fn(m.recognition.register, m.recognition); return m }
  both12(s, true, 'the fixture')
  both12((() => { const m = structuredClone(s); delete m.recognition; return m })(), true, 'no recognition register')
  both12(edit((r) => { r.extra = 1 }), false, 'an unknown field of the register')
  both12(edit((r) => { delete r.facts.gone }), false, 'facts.gone missing')
  both12(edit((r) => { r.pairs[pair].by = 'guess' }), false, 'by not one of its values')
  both12(edit((r) => { r.pairs[pair].redeliver = 'always' }), false, 'redeliver not one of its values')
  both12(edit((r) => { r.pairs[pair].held = { revision: '01', body: 'x' } }), false, 'a revision with a leading zero')
  both12(edit((r) => { r.pairs[pair].out.artifact = '' }), false, 'an empty artifact')
  both12(edit((r) => { r.pairs[pair].since = -1 }), false, 'a negative time')
  both12(edit((r) => { r.facts.owed[pair] = [] }), false, 'an empty owed list')
  both12(edit((r) => { r.facts.tuples = [...r.facts.tuples, 'pair/x+y'] }), false, 'a label with "+"')
  both12(edit((r, x) => { x.anchors[t0] = 7 }), false, 'an anchor not a string')
  codecOnly12(edit((r) => { r.facts.gone = ['pair/zz'] }), 'gone names a tuple not held')
  codecOnly12(edit((r) => { r.facts.candidates[t0] = [t0] }), 'a tuple its own candidate')
  codecOnly12(edit((r, x) => { x.anchors['pair/zz'] = 'did:key:z6Mkzz' }), 'an anchor of no tuple')
  codecOnly12(edit((r) => { r.facts.tuples = [t1, t0] }), 'tuples not sorted')
  codecOnly12(edit((r) => { r.rest.dormant = [pair] }), 'dormant and lapsed together')
  codecOnly12(edit((r) => { r.pairs[pair].out.tried = null }), 'tried null with a document out')
  codecOnly12(edit((r) => { r.old = true }), 'a start carried over with a record')
  // the field is no member of codec 11
  const eleven = { ...structuredClone(s), codec: 11 }
  assert.notEqual(codecErr(11, eleven), null, 'codec 11: recognition is no field')
  assert.ok(schemaErrs(11, eleven).length > 0, 'schema 11: recognition is no field')
})

test('holder-state schema: codec 13 — the schema and the validator take and refuse the same for the shape of the own devices\' stock: its four members, a stored record, envelope or acknowledgement with a missing or a further member (a form or a document at an acknowledgement too), legacy a list of digests; what the stored records are, that an acknowledgement is kept under what it was judged on, and that legacy is sorted, once each and names every adopted item only the validator states; own is no field of codec 11 or 12', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v13-transport.json')
  const both13 = (m, ok, why) => { assert.equal(codecErr(13, m) === null, ok, `codec 13: ${why}`); assert.equal(schemaErrs(13, m).length === 0, ok, `schema 13: ${why}`) }
  const codecOnly13 = (m, why) => { assert.notEqual(codecErr(13, m), null, `codec 13: ${why}`); assert.deepEqual(schemaErrs(13, m), [], `schema 13 cannot state it: ${why}`) }
  const [d] = s.own.legacy
  const r = Object.keys(s.own.records).find((k) => k.startsWith('own:') && JSON.parse(s.own.records[k].raw).kind === 'message.sent')
  const [e] = Object.keys(s.own.envelopes)
  const [a] = Object.keys(s.own.acks)
  const [unread] = Object.keys(s.own.records).filter((k) => k.startsWith('raw:'))
  assert.ok(d && s.outbox[d]?.adopted && r && e && a && unread, 'the fixture holds a legacy item, a sent record, an envelope, an acknowledgement and a record of an unread version')
  const later = d.slice(0, -1) + (d.at(-1) === 'z' ? 'y' : 'z')
  const edit = (f) => { const m = structuredClone(s); f(m.own, m); return m }
  both13(s, true, 'the fixture')
  both13(edit((o, m) => { m.outbox[later] = structuredClone(m.outbox[d]); o.legacy = [d, later].sort() }), true, 'two adopted items, named sorted')
  both13(edit((o, m) => { delete m.outbox[d] }), true, 'a named digest whose item is gone')
  both13(edit((o, m) => { o.records = {}; o.envelopes = {}; o.acks = {}; o.legacy = []; for (const x of Object.keys(m.outbox)) if (m.outbox[x].adopted) delete m.outbox[x] }), true, 'an empty stock and no adopted item')
  both13(edit((o) => { delete o.records[r].raw }), false, 'a record without raw')
  both13(edit((o) => { o.records[r].extra = 1 }), false, 'a record with a further member')
  both13(edit((o) => { o.records[r].filed = 1 }), false, 'a record with filed')
  both13(edit((o) => { delete o.envelopes[e].at }), false, 'an envelope without at')
  both13(edit((o) => { o.envelopes[e].extra = 1 }), false, 'an envelope with a further member')
  both13(edit((o) => { delete o.envelopes[e].envelope.epk }), false, 'an envelope without its epk')
  both13(edit((o) => { delete o.acks[a].threadId }), false, 'an acknowledgement without threadId')
  both13(edit((o) => { delete o.acks[a].keyAgreement }), false, 'an acknowledgement without keyAgreement')
  both13(edit((o) => { o.acks[a].form = 'mac' }), false, 'an acknowledgement with its proof form')
  both13(edit((o) => { o.acks[a].doc = { type: 'delivery-ack' } }), false, 'an acknowledgement with its document')
  both13(edit((o) => { o.acks[a].extra = 1 }), false, 'an acknowledgement with a further member')
  both13(edit((o) => { o.legacy = { [d]: { legacy: true } } }), false, 'legacy as a map')
  both13(edit((o) => { o.legacy = [1] }), false, 'legacy naming a number')
  both13(edit((o) => { delete o.acks }), false, 'a stock without acks')
  both13(edit((o) => { delete o.legacy }), false, 'a stock without legacy')
  both13(edit((o) => { o.adoptions = {} }), false, 'a stock with adoptions')
  both13(edit((o) => { o.extra = {} }), false, 'a further member of the stock')
  both13((() => { const m = structuredClone(s); delete m.own; return m })(), false, 'no stock')
  codecOnly13(edit((o) => { o.legacy = [] }), 'an adopted item legacy does not name')
  codecOnly13(edit((o, m) => { m.outbox[later] = structuredClone(m.outbox[d]); o.legacy = [d, later].sort().reverse() }), 'legacy unsorted')
  codecOnly13(edit((o) => { o.legacy = [d, d] }), 'a digest twice in legacy')
  codecOnly13(edit((o) => { o.records[r].raw = '{' }), 'a stored record whose text is no JSON')
  codecOnly13(edit((o) => { o.records[r].v = 'x-own-log/0.2' }), 'a stored v that is not the record\'s')
  codecOnly13(edit((o) => { o.records[unread] = { ...o.records[r] } }), 'a raw: entry of the read version')
  codecOnly13(edit((o) => { o.acks[o.acks[a].ref] = o.acks[a]; delete o.acks[a] }), 'an acknowledgement under the key of its digest')
  codecOnly13(edit((o) => { o.acks[a].threadId += 'x' }), 'an acknowledgement whose thread is not that of its key')
  // own is no field of codec 11 or 12
  for (const c of [11, 12]) {
    const before = { ...structuredClone(s), codec: c }
    assert.notEqual(codecErr(c, before), null, `codec ${c}: own is no field`)
    assert.ok(schemaErrs(c, before).length > 0, `schema ${c}: own is no field`)
  }
})

test('holder-state schema: codec 14 — the schema and the validator take the own.assignment of both forms and refuse the same: both groups of fields, neither, half of one; codec 13 takes its own form alone. What a stored record is (of 0.1 or 0.2 under own:, at codec 13 of 0.1 alone; under raw: canonical, within the bound, another version than 0.1, the one named) only the validator states', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v14-transport.json')
  const [, old] = fixtures.find(([f]) => f === 'state-v13-lib-0.50.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const codecOnly = (n, m, why) => { assert.notEqual(codecErr(n, m), null, `codec ${n}: ${why}`); assert.deepEqual(schemaErrs(n, m), [], `schema ${n} cannot state it: ${why}`) }
  const actOf = (x) => Object.values(x.acts).find((a) => a.events.some((e) => e.type === 'own.assignment'))
  const e14 = actOf(s).events.find((e) => e.type === 'own.assignment')
  const e13 = actOf(old).events.find((e) => e.type === 'own.assignment')
  assert.ok(e14.device && e14.act && !('record' in e14) && e13.record && !('device' in e13), 'the fixtures journal one assignment of each form')
  const withEvent = (base, f) => { const m = structuredClone(base); const a = actOf(m); const i = a.events.findIndex((e) => e.type === 'own.assignment'); a.events[i] = f(a.events[i]); return m }
  const { device: _d, act: _a, digest: _g, ...bare14 } = e14
  const { digest: _g2, record: _r, ...bare13 } = e13
  both(14, s, true, 'the fixture')
  both(13, old, true, 'the state 0.50.0 wrote')
  both(14, withEvent(s, () => ({ ...bare14, digest: e13.digest, record: e13.record })), true, 'an assignment of the form of codec 13 at codec 14')
  both(14, withEvent(s, (e) => { const { digest: _x, ...rest } = e; return rest }), true, 'an assignment of codec 14 without a digest')
  both(13, withEvent(old, () => ({ ...bare13, device: e14.device, act: e14.act, digest: e13.digest })), false, 'an assignment of the form of codec 14 at codec 13')
  for (const n of [13, 14]) {
    const base = n === 14 ? s : old
    const bare = n === 14 ? bare14 : bare13
    for (const [why, extra] of [
      ['both groups of fields', { device: e14.device, act: e14.act, digest: e13.digest, record: e13.record }],
      ['neither group', {}],
      ['a digest alone', { digest: e13.digest }],
      ['a device and a digest, no act', { device: e14.device, digest: e13.digest }],
      ['a record and an act', { record: e13.record, act: e14.act }],
    ]) both(n, withEvent(base, () => ({ ...bare, ...extra })), false, `an assignment with ${why}`)
  }
  // what a stored record is: the codec alone
  const [id2, r2] = Object.entries(s.own.records).find(([k, r]) => k.startsWith('own:') && r.v === 'x-own-log/0.2')
  const [id1, r1] = Object.entries(s.own.records).find(([k, r]) => k.startsWith('own:') && r.v === 'x-own-log/0.1' && JSON.parse(r.raw).kind === 'message.sent')
  const [unchecked] = Object.keys(s.own.records).filter((k) => k.startsWith('raw:'))
  const edit = (base, f) => { const m = structuredClone(base); f(m.own); return m }
  codecOnly(13, edit(old, (o) => { o.records[id2] = { ...r2 } }), 'a record of 0.2 under its id at codec 13')
  codecOnly(14, edit(s, (o) => { o.records[id2].v = 'x-own-log/0.1' }), 'a record of 0.2 named as of 0.1')
  codecOnly(14, edit(s, (o) => { o.records[unchecked] = { ...r1 } }), 'a record of 0.1 under raw:')
  codecOnly(14, edit(s, (o) => { o.records[unchecked].raw = ' ' + o.records[unchecked].raw }), 'an unchecked piece not in its canonical form')
  codecOnly(14, edit(s, (o) => { o.records[unchecked].raw = JSON.stringify({ pad: 'x'.repeat(4096), v: o.records[unchecked].v }) }), 'an unchecked piece over the bound of a record')
  codecOnly(14, edit(s, (o) => { o.records[unchecked].v = 'x-own-log/0.2' }), 'an unchecked piece under a version it does not name')
  both(14, edit(s, (o) => { o.records[unchecked] = { ...r2 } }), true, 'a record of 0.2 under raw: (read by the next own.take)')
  void id1
})

test('holder-state schema: codec 15 — the schema and the validator take and refuse the same for the openings (missing, a bound not an integer or below 1, an empty list of bounds, a count not an integer, a further member) and for a tuple\'s candidates: optional at codec 15, required at codec 14; openings is no field of codec 14', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v15.json')
  const [, s14] = fixtures.find(([f]) => f === 'state-v14.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const [label] = Object.keys(s.openings.led)
  const edit = (base, f) => { const m = structuredClone(base); f(m); return m }
  const tuple = (m) => Object.values(m.relationships)[0].tuples[0]
  both(15, s, true, 'the fixture')
  assert.ok(Object.values(s.relationships).flatMap((r) => r.tuples).every((t) => !Object.hasOwn(t, 'candidates')), 'the fixture\'s tuples keep no list')
  both(15, edit(s, (m) => { delete m.openings }), false, 'no openings')
  both(15, edit(s, (m) => { delete m.openings.led }), false, 'openings without led')
  both(15, edit(s, (m) => { delete m.openings.count }), false, 'openings without count')
  both(15, edit(s, (m) => { m.openings.count = 1.5 }), false, 'a count not an integer')
  both(15, edit(s, (m) => { m.openings.count = -1 }), false, 'a negative count')
  both(15, edit(s, (m) => { m.openings.led[label] = [1.5] }), false, 'a bound not an integer')
  both(15, edit(s, (m) => { m.openings.led[label] = ['1'] }), false, 'a bound as text')
  both(15, edit(s, (m) => { m.openings.led[label] = [0] }), false, 'a bound below 1')
  both(15, edit(s, (m) => { m.openings.led[label] = [] }), false, 'an empty list of bounds')
  both(15, edit(s, (m) => { m.openings.extra = 1 }), false, 'a further member of the openings')
  both(15, edit(s, (m) => { m.openings.led[label] = [...m.openings.led[label], m.openings.count] }), true, 'a closed stretch (what it says of the relationships the invariants check)')
  both(15, edit(s, (m) => { tuple(m).candidates = [] }), true, 'a tuple at codec 15 with a list (opened before codec 15)')
  both(15, edit(s, (m) => { tuple(m).candidates = null }), false, 'candidates null')
  both(14, s14, true, 'the codec-14 fixture')
  both(14, edit(s14, (m) => { delete tuple(m).candidates }), false, 'a tuple at codec 14 without its list')
  both(14, edit(s14, (m) => { m.openings = structuredClone(s.openings) }), false, 'openings at codec 14')
})

test('holder-state schema: codec 16 — the schema and the validator take and refuse the same for the from of a continuity duty (a canonical decimal string, not with a leading zero, not negative, not a number); from is no field of codec 15', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v16-recognition.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const [id] = Object.keys(s.duties).filter((k) => s.duties[k].kind === 'continuity' && s.duties[k].from !== undefined)
  assert.ok(id, 'the fixture holds a probe duty with from')
  const edit = (base, f) => { const m = structuredClone(base); f(m); return m }
  both(16, s, true, 'the fixture')
  both(16, edit(s, (m) => { m.duties[id].from = '0' }), true, 'from 0')
  both(16, edit(s, (m) => { delete m.duties[id].from }), true, 'no from')
  both(16, edit(s, (m) => { m.duties[id].from = '02' }), false, 'from with a leading zero')
  both(16, edit(s, (m) => { m.duties[id].from = '-1' }), false, 'from negative')
  both(16, edit(s, (m) => { m.duties[id].from = 2 }), false, 'from a number')
  // (in the form of codec 15: the field recognition the register and the anchors alone, without the phase)
  const fifteen = edit({ ...s, codec: 15 }, (m) => { delete m.recognition.phase })
  both(15, fifteen, false, 'from at codec 15')
  both(15, edit(fifteen, (m) => { delete m.duties[id].from }), true, 'the same state without from at codec 15')
})

test('holder-state schema: codec 16 — the schema and the validator take and refuse the same for the phase of recognition: pending alone, active with the register and the anchors; off is no phase; the field is required; the phase is no member of codec 15', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v16-recognition.json')
  const [, plain] = fixtures.find(([f]) => f === 'state-v16.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const edit = (base, f) => { const m = structuredClone(base); f(m); return m }
  assert.equal(s.recognition.phase, 'active')
  assert.equal(plain.recognition.phase, 'active')
  const pending = edit(plain, (m) => { m.recognition = { phase: 'pending' } })
  both(16, s, true, 'active, the fixture')
  both(16, plain, true, 'active, the fixture of a holder that kept the register from its first state on')
  both(16, pending, true, 'pending')
  both(16, edit(plain, (m) => { delete m.recognition }), false, 'no field')
  both(16, edit(plain, (m) => { m.recognition = {} }), false, 'no phase')
  both(16, edit(plain, (m) => { m.recognition = { phase: 'started' } }), false, 'an unknown phase')
  both(16, edit(plain, (m) => { m.recognition = { phase: 'off' } }), false, 'off')
  both(16, edit(plain, (m) => { m.recognition = { phase: 'pending', register: structuredClone(s.recognition.register) } }), false, 'pending with a register')
  both(16, edit(plain, (m) => { m.recognition = { phase: 'pending', anchors: {} } }), false, 'pending with anchors')
  both(16, edit(s, (m) => { delete m.recognition.register }), false, 'active without the register')
  both(16, edit(s, (m) => { delete m.recognition.anchors }), false, 'active without the anchors')
  both(16, edit(s, (m) => { m.recognition.extra = 1 }), false, 'active with a further member')
  both(16, edit(s, (m) => { delete m.recognition.phase }), false, 'the register without its phase')
  both(15, edit({ ...s, codec: 15 }, (m) => { delete m.recognition.phase; for (const d of Object.values(m.duties)) delete d.from }), true, 'the register without its phase (and no from) at codec 15')
  both(15, edit({ ...s, codec: 15 }, (m) => { for (const d of Object.values(m.duties)) delete d.from }), false, 'the phase at codec 15')
  both(15, { ...pending, codec: 15 }, false, 'pending at codec 15')
})

test('holder-state schema: codec 17 — the schema and the validator take and refuse the same for the views of the star and the group star: trustViews is required, with both kinds and nothing else; a sender side keeps the digests and no content; the content at a sender side is codec 16, trustViews is no field of it; that a view stands under its digest and that a named view stands, the codec alone says', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v17.json')
  const [, s16] = fixtures.find(([f]) => f === 'state-v16.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const edit = (base, f) => { const m = structuredClone(base); f(m); return m }
  const tuple = (m) => Object.values(m.relationships).flatMap((r) => r.tuples).find((t) => t.starOut.snapshotDigest !== null)
  const d = tuple(s).starOut.snapshotDigest
  assert.ok(Array.isArray(s.trustViews.star[d]), 'the fixture holds a star baseline, its content under the digest')
  both(17, s, true, 'the fixture')
  both(17, edit(s, (m) => { delete m.trustViews }), false, 'no trustViews')
  both(17, edit(s, (m) => { delete m.trustViews.groupStar }), false, 'no group star views')
  both(17, edit(s, (m) => { m.trustViews.extra = {} }), false, 'a further kind')
  both(17, edit(s, (m) => { m.trustViews.star[d] = null }), false, 'a view null')
  both(17, edit(s, (m) => { m.trustViews.star[d] = [{ member: 'c1' }] }), false, 'a star pair without its head')
  both(17, edit(s, (m) => { m.trustViews.groupStar[Object.keys(m.trustViews.groupStar)[0]] = [{ group: 'g', mode: 'sealed' }] }), false, 'a sealed item without its member')
  both(17, edit(s, (m) => { tuple(m).starOut.snapshot = structuredClone(m.trustViews.star[d]) }), false, 'the content at the baseline')
  both(17, edit(s, (m) => { const o = tuple(m).starOut; o.inflight[o.lastSalt] = { view: structuredClone(m.trustViews.star[d]), viewDigest: d, digests: [], acked: [] } }), false, 'the content at a salt in flight')
  both(17, edit(s, (m) => { const o = tuple(m).starOut; o.inflight[o.lastSalt] = { viewDigest: d, digests: [], acked: [] } }), true, 'a salt in flight that names a view')
  both(17, edit(s, (m) => { tuple(m).starOut.snapshotDigest = null }), true, 'no baseline; the view stays, named by no one')
  // the two rules the codec alone states
  const codecAlone = (m, why) => { assert.match(codecErr(17, m)?.message ?? '', CODEC_ONLY, `codec 17: ${why}`); assert.deepEqual(schemaErrs(17, m), [], `schema 17: ${why}`) }
  codecAlone(edit(s, (m) => { m.trustViews.star[d] = [] }), 'a view not under its digest')
  codecAlone(edit(s, (m) => { delete m.trustViews.star[d] }), 'a named view that does not stand')
  codecAlone(edit(s, (m) => { tuple(m).starOut.snapshotDigest = 'x' }), 'a digest that names nothing')
  // codec 16 keeps the content at the sender side, and no trustViews
  both(16, s16, true, 'the codec-16 fixture')
  both(16, edit(s16, (m) => { m.trustViews = { star: {}, groupStar: {} } }), false, 'trustViews at codec 16')
  both(16, edit(s16, (m) => { delete tuple(m).starOut.snapshot }), false, 'a sender side at codec 16 without its content')
  both(16, { ...s, codec: 16 }, false, 'the form of codec 17 under codec 16')
  both(17, { ...s16, codec: 17 }, false, 'the form of codec 16 under codec 17')
})

test('holder-state schema: codec 17 — the schema and the validator take and refuse the same for the envelope of an outbox item: absent at a delivered star or group star alone, late or not; elsewhere it is there, and one that is there is taken and refused as at codec 16; that a step after the delivery opens the item again the codec alone says; codec 16 has it always', () => {
  const [, s] = fixtures.find(([f]) => f === 'state-v17.json')
  const [, s16] = fixtures.find(([f]) => f === 'state-v16.json')
  const both = (n, m, ok, why) => { assert.equal(codecErr(n, m) === null, ok, `codec ${n}: ${why}`); assert.equal(schemaErrs(n, m).length === 0, ok, `schema ${n}: ${why}`) }
  const NS = 'https://real-life.org/trust-tasks/spec/'
  const at = (x, type) => Object.keys(x.outbox).find((d) => x.outbox[d].type === NS + type && x.outbox[d].history.at(-1).status === 'delivered')
  const edit = (base, d, f) => { const m = structuredClone(base); f(m.outbox[d]); return m }
  const otherOf = (x) => Object.keys(x.outbox).find((d) => !/star\/0/.test(x.outbox[d].type) && x.outbox[d].history.at(-1).status === 'delivered')
  const other = otherOf(s), sealed = s.outbox[other].envelope
  for (const type of ['star/0.2', 'group-star/0.1']) {
    const d = at(s, type), whole = (o) => { o.envelope = { ...sealed, rkid: o.recipient.keyAgreement } }
    assert.equal(Object.hasOwn(s.outbox[d], 'envelope'), false, `the fixture holds a delivered ${type} without its envelope`)
    both(17, s, true, 'the fixture')
    both(17, edit(s, d, whole), true, `${type}: delivered before, its envelope beside it`)
    both(17, edit(s, d, (o) => { const when = o.history[0].at; o.history = [o.history[0], { status: 'failed', at: when, reason: 'unroutable' }, { status: 'delivered', at: when, late: true }] }), true, `${type}: delivered late`)
    for (const [status, step] of [['submitted', null], ['accepted', { status: 'accepted', at: 1 }], ['failed', { status: 'failed', at: 1, reason: 'unroutable' }]]) {
      both(17, edit(s, d, (o) => { o.history = [o.history[0], ...(step ? [step] : [])] }), false, `${type}: ${status}, no envelope`)
      both(17, edit(s, d, (o) => { o.history = [o.history[0], ...(step ? [step] : [])]; whole(o) }), true, `${type}: ${status}, its envelope there`)
    }
    const again = edit(s, d, (o) => { o.history.push({ status: 'failed', at: 1, reason: 'unroutable' }) })
    assert.match(codecErr(17, again)?.message ?? '', /only a delivered star or group star/); assert.deepEqual(schemaErrs(17, again), [])
    both(16, edit(s16, at(s16, type), (o) => { delete o.envelope }), false, `${type}: no envelope at codec 16`)
  }
  both(17, edit(s, other, (o) => { delete o.envelope }), false, 'another type delivered, no envelope')
  for (const m of ['rkid', 'epk', 'nonce', 'ciphertext']) {
    for (const [n, x] of [[16, s16], [17, s]]) {
      both(n, edit(x, otherOf(x), (o) => { delete o.envelope[m] }), false, `an envelope without ${m}`)
      if (m !== 'rkid') both(n, edit(x, otherOf(x), (o) => { o.envelope[m] = '' }), true, `an envelope with an empty ${m}`)
    }
  }
})
