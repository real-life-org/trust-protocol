#!/usr/bin/env node
// The golden fixtures (lib Stage 2, note §2.2) of codec 16 (the release
// after 0.51.0), the codec this library writes: states written by
// test/fixtures/gen-state-v17.mjs before a star was padded, what it writes now
// pinned here by digests; they decode,
// re-encode byte-identically, and load into a holder. The fixtures of
// codec 15 (written after 0.51.0 and before codec 16, by gen-state-v15.mjs),
// codec 14 (written after 0.51.0 and before codec 15, by gen-state-v14.mjs),
// codec 13 (lib 0.50.0; and a state the published 0.50.0 wrote, by
// gen-state-v14.mjs), codec 12 (the same release), codec 11 (lib 0.49.0), codec 10 (lib 0.44.0 to 0.48.0), codec 9 (lib 0.43.0), codec 8 (lib 0.42.0), codec 7 (lib 0.28.0 to 0.41.0), codec 6 (lib 0.16.0 to 0.27.0), codec 5 (lib 0.13.0 to 0.15.0), codec 4 (lib 0.10.0 to 0.12.0) and codec 3 (lib 0.6.0 to 0.9.1) are kept
// as they were written and decode through the migrations. Codecs 1 and 2 (lib 0.4.0, 0.5.0) never
// held a rolled-out app's state and are refused as codec-unknown, as are
// a newer codec and a corrupted copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CODEC, MIGRATIONS, VALIDATORS, decodeState, encodeState, StateCodecError } from '../dist/internal.js'
import { decodeState as decodeOpaque, createHolder, seedKeys } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { decodeChain } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { digestsOf, generate } from './fixtures/gen-state-v17.mjs'
import { ackFactKey } from '../dist/own/holder.js'
import { candidatesAt } from '../dist/trust/openings.js'
import { tabled, inlined } from './views-form.mjs'

const read = (f) => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8')
const V17 = ['state-v17.json', 'state-v17-open.json', 'state-v17-register.json', 'state-v17-transport.json', 'state-v17-recognition.json']
/** what this library writes for the runs the fixtures were written by: they stand as before a star was padded */
const V17_WRITTEN = {
  'state-v17.json': '6bfe079abb269fbde30a942a75fa01e5fa592424bcfb4eb58eb7ec8617588e17',
  'state-v17-open.json': 'b68e5889f252742123f93fd55b3f57ab0910dfd087a87f496fcc3c82b5454789',
  'state-v17-register.json': 'c089baf5ace5176a48c65f274eebf6d7716ff79a2eda3e0a4a08910c76e8fc57',
  'state-v17-transport.json': '56a16b1b7d58b4b6e9dd0b7a0c0a09db52a1cf1438eec1b31b656e11d6124a23',
  'state-v17-recognition.json': '004f2faaf61a6c06dde5e12589b052a94649beba55adf2c9ca22273d70c380d5',
}
/** written by the published library 0.50.0, at codec 13, by gen-state-v14.mjs */
const LIB_050 = 'state-v13-lib-0.50.json'
const TEXT = read('state-v17.json')
const CHAIN = { codec: CODEC, migrations: MIGRATIONS, validators: VALIDATORS }
const EMPTY_OWN = { records: {}, envelopes: {}, acks: {}, legacy: [] }
/** the stock MIGRATIONS[12] writes: empty, and every adopted item of the state named in `legacy`, sorted */
const migratedOwn = (raw) => ({ ...EMPTY_OWN, legacy: Object.keys(raw.outbox).filter((d) => raw.outbox[d].adopted === true).sort() })
/** What 14 → 15 adds, computed from a state of any codec before 15 (no migration changes a tuple's label or
 *  `deactivated`): the openings, every tuple held numbered 1..N in the order of its own pair label, its stretch open
 *  ([i]) where it is not deactivated and closed ([i, i]) where it is, the count N */
const opened = (raw) => {
  const tuples = Object.values(raw.relationships).flatMap((r) => r.tuples)
  const labels = tuples.map((t) => t.ownPairLabel).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const led = {}
  labels.forEach((l, i) => { led[l] = tuples.find((t) => t.ownPairLabel === l).deactivated ? [i + 1, i + 1] : [i + 1] })
  return { openings: { count: labels.length, led } }
}
/** What 15 → 16 does to the stored acks: an answer due (`answerDue`, under the number `answers`) becomes `due` */
const dueOf = (effects) => Object.fromEntries(Object.entries(effects).map(([d, e]) => {
  if (e.ack === null || e.ack.answerDue === undefined) return [d, e]
  const { answerDue: _d, ...ack } = e.ack
  return [d, { ...e, ack: { ...ack, due: [{ n: e.ack.answers }] } }]
}))
/** What 15 → 16 does, applied to a state of the form of codec 15: the field `recognition` gets its phase, pending where
 *  the state carries no register, active with the same register and anchors where it does; and the stored acks'
 *  `answerDue` becomes `due` */
/** The stored acks in the form before codec 16: an answer due is `answerDue` (one alone, under `answers`) */
const answerDueOf = (effects) => Object.fromEntries(Object.entries(effects).map(([d, e]) => {
  if (e.ack === null || e.ack.due === undefined) return [d, e]
  const { due: _d, ...ack } = e.ack
  return [d, { ...e, ack: { ...ack, answerDue: true } }]
}))
const phased = (x) => ({ ...x, recognition: x.recognition === undefined ? { phase: 'pending' } : { phase: 'active', register: x.recognition.register, anchors: x.recognition.anchors }, ...(x.effects === undefined ? {} : { effects: dueOf(x.effects) }) })
/** A state of the form of codec 15 or 16 as the current codec keeps it: the phase and the answers due (15 → 16),
 *  then every view once in `trustViews` (16 → 17) */
const current = (x) => tabled(phased(x))
const codeOf = (fn) => { try { fn() } catch (e) { assert.ok(e instanceof StateCodecError, 'typed error, got ' + e); return e } assert.fail('did not throw') }

// ── codec 17 ───────────────────────────────────────────────────────────

test('a codec-3 state of lib 0.8 is refused: its Type URIs lie outside the namespace (codec-type-uri, Delivery RLTP-DEL-3010)', () => {
  // state-v3-lib-0.8.json is the open fixture as lib 0.8.0 wrote it, kept unchanged
  const old = read('state-v3-lib-0.8.json')
  assert.match(old, /https:\/\/real-life\.org\/trust-tasks\/(?!spec\/)/, 'the sample carries the earlier names')
  const e = codeOf(() => decodeState(old))
  assert.equal(e.code, 'codec-type-uri')
  assert.match(e.path, /^\$\./, 'the path names the first earlier name')
  // the same state with the names under /spec/ decodes: only the names are refused
  const moved = old.replace(/https:\/\/real-life\.org\/trust-tasks\/(?!spec\/)/g, 'https://real-life.org/trust-tasks/spec/')
  assert.equal(decodeState(moved).codec, 17, 'migrated from codec 3')
  // every place the state holds a document's type is read
  const base = JSON.parse(read('state-v17.json'))
  const earlier = 'https://real-life.org/trust-tasks/membership-invite/0.2'
  const at = (mutate) => { const s = structuredClone(base); mutate(s); return codeOf(() => decodeState(s)) }
  // (an item with its envelope: a delivered star without one breaks the shape under any other type)
  const o = Object.keys(base.outbox).find((d) => base.outbox[d].envelope !== undefined)
  assert.equal(at((s) => { s.outbox[o].type = earlier }).path, `$.outbox.${o}.type`)
  const [g] = Object.keys(base.groups)
  const doc = { type: earlier, payload: {} }
  assert.equal(at((s) => { s.groups[g].invitations.t = { invitee: 'a', keyAgreement: 'k', contactId: 'c', rkid: 'r', threadId: 't', credDigest: 'd', invite: doc, validUntil: 1 } }).path, `$.groups.${g}.invitations.t.invite.type`)
  assert.equal(at((s) => { s.groups[g].evidence.x = { invite: { type: 'https://real-life.org/trust-tasks/spec/membership-invite/0.2' }, accept: doc, vouches: [], at: 1 } }).code, 'codec-type-uri')
  assert.equal(at((s) => { s.groups[g].evidence.x = { invite: doc, accept: { type: 'https://real-life.org/trust-tasks/spec/membership-accept/0.2' }, vouches: [], at: 1 } }).path, `$.groups.${g}.evidence.x.invite.type`)
  assert.equal(at((s) => { s.groups[g].evidence.x = { invite: { type: 'https://real-life.org/trust-tasks/spec/membership-invite/0.2' }, accept: doc, vouches: [], at: 1 } }).path, `$.groups.${g}.evidence.x.accept.type`)
  // a received invitation, on the open fixture, which holds one
  const open = JSON.parse(read('state-v17-open.json'))
  const [j] = Object.keys(open.joining.invites)
  open.joining.invites[j].invite.type = earlier
  assert.equal(codeOf(() => decodeState(open)).path, `$.joining.invites.${j}.invite.type`)
})

test('free text that looks like an earlier Type URI never refuses a state: only the places that hold a type are read (review 2 of #129)', () => {
  // a counterpart's message or profile text, a group's name and the own profile are text, not types
  const text = 'https://real-life.org/trust-tasks/foo/0.1'
  const s = JSON.parse(read('state-v17.json'))
  const [m] = Object.keys(s.messages.inbox)
  s.messages.inbox[m].body.text = text
  const tuple = Object.values(s.relationships).flatMap((r) => r.tuples).find((t) => t.profileIn.body !== null)
  tuple.profileIn.body.text = text
  for (const g of Object.values(s.groups)) g.name = text
  s.profile.body.text = text
  const back = decodeState(s)
  assert.equal(back.messages.inbox[m].body.text, text)
  assert.equal(back.profile.body.text, text)
})

test('codec 17: the runs of the fixtures give, byte for byte, the states pinned by their digests; they are read, and their stars are padded where those of the fixtures are not', async () => {
  const out = await generate()
  assert.deepEqual(Object.keys(out).sort(), [...V17].sort())
  const stars = (s) => Object.values(s.relationships).flatMap((r) => r.tuples).flatMap((t) => t.starIn.accepted?.blinded.length ?? [])
  const now = [], then = []
  for (const f of V17) {
    const back = decodeState(out[f])
    assert.equal(encodeState(back) === out[f], true, `${f}: canonical`)
    now.push(...stars(back)); then.push(...stars(decodeState(read(f))))
  }
  assert.ok(now.length > 0 && now.every((n) => n === 256), now.join())
  assert.ok(then.length === now.length && then.every((n) => n < 256), then.join())
  assert.deepEqual(digestsOf(out), V17_WRITTEN, 'a change of what is written: if it is meant, take the digests node test/fixtures/gen-state-v17.mjs prints; the fixtures stay as they are')
})

test('codec 5 fixture: decodes and re-encodes byte-identically', () => {
  assert.equal(CODEC, 17)
  for (const f of V17) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17)
    assert.equal(encodeState(s), read(f), `${f}: encodeState(decodeState(fixture)) is the fixture, byte for byte`)
    assert.equal(encodeState(decodeState(JSON.parse(read(f)))), read(f), 'from the parsed value too')
    assert.equal(encodeState(decodeChain(read(f), CHAIN)), read(f), 'decodeChain over the library chain is decodeState')
  }
})

test('codec 17 transport fixture: acks held, accepted, failed and unsent, an own document held by the adapter, one accepted and held at the recipient', () => {
  const s = decodeState(read('state-v17-transport.json'))
  const acks = Object.values(s.effects).map((e) => e.ack).filter(Boolean)
  assert.ok(acks.some((a) => !a.sent && a.held === 'offline'))
  assert.ok(acks.some((a) => a.sentBy === 'accepted'))
  assert.ok(acks.some((a) => a.sentBy === 'failed'))
  assert.ok(acks.some((a) => !a.sent && a.held === undefined))
  assert.ok(Object.values(s.outbox).some((it) => it.history.at(-1).status === 'awaiting-transport'))
  const held = Object.values(s.outbox).filter((it) => it.history.some((x) => x.status === 'accepted' && x.held === true))
  assert.equal(held.length, 1, 'one document accepted and held (Delivery RLTP-DEL-6140)')
  assert.deepEqual(held[0].history.slice(-2).map((x) => [x.status, x.held]), [['accepted', undefined], ['accepted', true]])
})

// ── codec 3: kept as written, read through the migration ──────────────

const V3 = ['state-v3.json', 'state-v3-open.json', 'state-v3-register.json', 'state-v3-transport.json']

// What the earlier codecs need is that their states still read, which the
// migration checks below carry.
test('codec 3 fixtures: each decodes, migrates to the current codec, and re-encodes stably; 3 → 4 changes the version alone', () => {
  for (const f of V3) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    assert.equal(jcs(MIGRATIONS[3](JSON.parse(read(f)))), jcs({ ...JSON.parse(read(f)), codec: 4 }), `${f}: 3 → 4 changes the version alone`)
  }
})

// ── codec 4: kept as written, read through the migration ──────────────

const V4 = ['state-v4.json', 'state-v4-open.json', 'state-v4-register.json', 'state-v4-transport.json']

test('codec 4 fixtures: each decodes and migrates through codec 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 and 16 to 17 — a group loses the genesis of the earlier form and stands as a member\'s group without a log, its roster kept; nothing else changes', () => {
  let groups = 0
  for (const f of V4) {
    const v4 = JSON.parse(read(f))
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    for (const [id, g] of Object.entries(s.groups)) {
      groups++
      assert.deepEqual([g.phase, g.syncs, g.log, g.genesis], ['member', {}, undefined, undefined], `${f}: ${id}`)
      assert.deepEqual(g.roster, v4.groups[id].roster)
      const { genesis: _g, ...kept } = v4.groups[id]
      assert.deepEqual({ ...g }, { ...kept, phase: 'member', syncs: {} })
    }
    // the views are back at their sender sides (16 → 17 has its own test)
    const { groups: _a, codec: _b, sharedConnect: _sc, logins: _l, own: _o, openings: _op, recognition: _rc, ...rest } = inlined(structuredClone(s))
    const { groups: _c, codec: _d, ...was } = { ...v4, effects: dueOf(v4.effects) }
    assert.deepEqual(_rc, { phase: 'pending' }, `${f}: the codec-16 phase is pending`)
    assert.deepEqual(_sc, { enactments: {} }, `${f}: the codec-6 slice is empty`)
    assert.deepEqual(_l, { services: {} }, `${f}: the codec-7 slice is empty`)
    assert.deepEqual(_o, EMPTY_OWN, `${f}: the codec-13 slice is empty`)
    assert.equal(jcs(_op), jcs(opened(v4).openings), `${f}: the codec-15 openings number every tuple held`)
    // codec 9 adds a tuple's candidates and its kept probe (none): taken out here, the migration's own test reads them
    for (const r of Object.values(rest.relationships)) for (const t of r.tuples) { assert.equal(t.probeIn.kept, null, `${f}: no kept probe`); delete t.candidates; delete t.probeIn.kept }
    assert.equal(jcs(rest), jcs(was), `${f}: everything but the groups, the new slices, the openings, the phase, the answers due and the codec-9 tuple members is as written`)
  }
  assert.ok(groups >= 1)
})

test('codec 4 fixture: a group of the earlier form loads into a holder and is shown; it issues no invitation (no log)', async () => {
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(read('state-v4.json')))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xa1)) })
  const [g] = await h.groups()
  assert.deepEqual([g.name, g.members.length], ['Garden', 2])
  const [c] = await h.contacts()
  const r = await h.invite(g.id, c.id, { when: Date.parse('2026-10-16T09:00:00Z'), actId: 'late-invite' })
  assert.deepEqual([r.ok, r.code], [false, 'unknown-group'])
})

test('codec 3 fixtures: a codec-3 state with a held step is refused — held exists from codec 4 on', () => {
  const x = JSON.parse(read('state-v3-transport.json'))
  const [d] = Object.keys(x.outbox)
  x.outbox[d].history.push({ status: 'accepted', at: 1, held: true })
  const e = codeOf(() => decodeState(x))
  assert.deepEqual([e.code, e.path], ['shape', `$.outbox.${d}.history[${x.outbox[d].history.length - 1}].held`])
})

test('codec 3 transport fixture (the Play release, lib 0.9.1) loads into a holder; its outbox and acks are intact', async () => {
  const text = read('state-v3-transport.json')
  const v3 = JSON.parse(text)
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(text))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xb2)) })
  const items = []
  for (const d of Object.keys(v3.outbox)) items.push(...(await h.deliveryStatus(d)).items)
  assert.equal(items.length, Object.keys(v3.outbox).length)
  assert.ok(items.length >= 1)
  for (const i of items) assert.equal(i.status, v3.outbox[i.digest].history.findLast((x) => x.status !== 'awaiting-transport')?.status ?? 'submitted')
  assert.ok(items.every((i) => i.held === undefined))
})

test('codec 5 fixture: it holds what the generator ran — encounters, trust, a group, an introduction, a rotation, a profile', () => {
  const s = decodeState(TEXT)
  assert.equal(Object.keys(s.contacts).length, 2)
  assert.equal(Object.keys(s.encounter.records).length, 2)
  assert.ok(Object.values(s.contacts).some((c) => c.settings.anchorMapping === 'on'), 'trust given')
  assert.ok(Object.values(s.relationships).some((r) => r.tuples.some((t) => t.mappingIn.body !== null && t.starIn.accepted !== null)), 'a mapping and a star received')
  assert.deepEqual(Object.values(s.groups).map((g) => [g.name, Object.keys(g.roster).length]), [['Garden', 2]])
  assert.deepEqual(Object.values(s.encounter.introductions).map((a) => [a.role, a.status]), [['mediator', 'completed']])
  assert.equal(s.register.community.head, '2')
  assert.equal(s.register.lineage.length, 1)
  assert.equal(s.profile.revision, '1')
  assert.ok(Object.keys(s.outbox).length && Object.keys(s.effects).length && Object.keys(s.acts).length)
  assert.deepEqual(Object.values(s.messages.records).map((r) => Object.keys(r).length), [2], 'two messages of B recorded')
  assert.equal(Object.keys(s.messages.inbox).length, 1, 'one taken over, one in the inbox')
  assert.ok(s.messages.ready.length >= 1)
})

test('codec 5 fixtures: the open state holds the work a restart must not lose — prompts, a joining invite, duties, a rotation at step 2, a block and the register', async () => {
  const s = decodeState(read('state-v17-open.json'))
  assert.deepEqual(Object.values(s.prompts).map((p) => p.kind).sort(), ['encounter-confirm', 'group-invite'])
  assert.deepEqual(Object.values(s.joining.invites).map((i) => i.status), ['open'])
  assert.ok(Object.keys(s.joining.preludes).length >= 1)
  assert.ok(Object.values(s.duties).some((d) => d.kind === 'class-on'))
  assert.deepEqual(Object.values(s.rotations).map((r) => r.step), ['log'])
  assert.ok(Object.values(s.duties).some((d) => d.kind === 'rotation'))
  assert.equal(s.messages.blocked.length, 1)
  assert.equal(s.joining.declined.length, 1)
  assert.equal(s.joining.surfaced.length, 1)
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(read('state-v17-open.json')))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xd4)) })
  assert.deepEqual((await h.prompts()).map((p) => p.kind).sort(), ['encounter-confirm', 'group-invite'])
  assert.equal((await h.contacts()).filter((c) => c.blocked).length, 1)
})

test('codec 5 fixtures: the register state holds a tombstone, a revoked device beside a held one, and carrier entries', () => {
  const s = decodeState(read('state-v17-register.json'))
  assert.equal(s.addresses.tombstones.length, 1)
  assert.deepEqual(s.register.devices, { names: ['laptop', 'phone'], revoked: ['laptop'] })
  assert.deepEqual(Object.values(s.register.carriers).map((c) => c.map((e) => e.generation)), [['1', '2']])
})

test('codec 5 fixture: a holder starts over it and reads its views', async () => {
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(TEXT))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xa1)) })
  assert.equal((await h.contacts()).length, 2)
  assert.deepEqual((await h.groups()).map((g) => g.name), ['Garden'])
  assert.equal((await h.profile()).name, 'A')
})

// ── refusals ───────────────────────────────────────────────────────────

test('codec fixtures: codec 18 is refused as newer, never read best-effort', () => {
  const raw = { ...JSON.parse(TEXT), codec: 18 }
  assert.equal(codeOf(() => decodeChain(raw, CHAIN)).code, 'codec-newer')
  assert.equal(codeOf(() => decodeState(JSON.stringify(raw))).code, 'codec-newer')
})

test('codec fixtures: a codec without a validator (0) is refused as codec-unknown', () => {
  const e = codeOf(() => decodeState({ ...JSON.parse(TEXT), codec: 0 }))
  assert.equal(e.code, 'codec-unknown')
  assert.equal(codeOf(() => decodeOpaque({ ...JSON.parse(TEXT), codec: 0 })).code, 'codec-unknown', 'the root decodeState too')
})

test('codec fixtures: a corrupted copy is refused — truncated text, a mistyped field, an unknown field, an unsorted register', () => {
  assert.equal(codeOf(() => decodeChain(TEXT.slice(0, -10), CHAIN)).code, 'not-json')
  const bad = JSON.parse(TEXT)
  const id = Object.keys(bad.contacts)[0]
  bad.contacts[id].status = 'trusted'
  const e = codeOf(() => decodeChain(bad, CHAIN))
  assert.deepEqual([e.code, e.path], ['shape', `$.contacts.${id}.status`])
  const extra = JSON.parse(TEXT); extra.register.extra = true
  assert.deepEqual([codeOf(() => decodeState(extra)).code, codeOf(() => decodeState(extra)).path], ['shape', '$.register.extra'])
  const swapped = JSON.parse(TEXT); swapped.commitSeq = 74
  assert.equal(codeOf(() => decodeState(swapped)).code, 'shape')
  const unsorted = JSON.parse(read('state-v17-open.json')); unsorted.joining.declined = ['uz', 'ua']
  assert.deepEqual([codeOf(() => decodeState(unsorted)).code, codeOf(() => decodeState(unsorted)).path], ['shape', '$.joining.declined[1]'])
  const half = JSON.parse(read('state-v17-open.json'))
  const [cd] = Object.keys(half.joining.invites); delete half.joining.invites[cd].rkid
  assert.equal(codeOf(() => decodeState(half)).code, 'shape', 'an attribution is a contact and a tuple together')
})

test('codec fixtures: codec 1 and 2 (lib 0.4.0, 0.5.0) are codec-unknown — no migration, a clean cut', () => {
  for (const c of [1, 2]) {
    assert.equal(codeOf(() => decodeState({ ...JSON.parse(TEXT), codec: c })).code, 'codec-unknown', `codec ${c}`)
    assert.equal(codeOf(() => decodeOpaque({ ...JSON.parse(TEXT), codec: c })).code, 'codec-unknown', `codec ${c}, the root decodeState`)
  }
  assert.deepEqual(Object.keys(MIGRATIONS), ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'], 'fourteen migrations: codec 3 to 4, codec 4 to 5, codec 5 to 6, codec 6 to 7, codec 7 to 8, codec 8 to 9, codec 9 to 10, codec 10 to 11, codec 11 to 12, codec 12 to 13, codec 13 to 14, codec 14 to 15, codec 15 to 16, codec 16 to 17')
})

test('codec fixtures (Delivery 0.83): a stored ack is sent exactly when it names why, held only while unsent; report is refused', () => {
  const v3 = JSON.parse(read('state-v17-transport.json'))
  const d = Object.keys(v3.effects).find((k) => v3.effects[k].ack?.held === 'offline')
  const sent = Object.keys(v3.effects).find((k) => v3.effects[k].ack?.sentBy === 'accepted')
  const cases = [
    ['sentBy report', (x) => { x.effects[sent].ack.sentBy = 'report' }, `$.effects.${sent}.ack.sentBy`],
    ['sent without sentBy', (x) => { delete x.effects[sent].ack.sentBy }, `$.effects.${sent}.ack.sentBy`],
    ['unsent with sentBy', (x) => { x.effects[d].ack.sentBy = 'horizon'; delete x.effects[d].ack.held }, `$.effects.${d}.ack.sentBy`],
    ['held and sent', (x) => { x.effects[sent].ack.held = 'offline' }, `$.effects.${sent}.ack.held`],
  ]
  for (const [why, edit, path] of cases) {
    const x = structuredClone(v3); edit(x)
    const e = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([e.code, e.path], ['shape', path], why)
  }
})

// ── codec 5: kept as written, read through the migration ──────────────

const V5 = ['state-v5.json', 'state-v5-open.json', 'state-v5-register.json', 'state-v5-transport.json']

test('codec 5 fixtures: each decodes, migrates through codec 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 and 16 to 17 with an empty shared-connect slice, and re-encodes stably', () => {
  for (const f of V5) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.deepEqual(s.sharedConnect, { enactments: {} })
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const raw = JSON.parse(read(f))
    assert.equal(jcs(MIGRATIONS[5](raw)), jcs({ ...raw, codec: 6, sharedConnect: { enactments: {} } }), `${f}: 5 → 6 adds the slice alone`)
  }
})

// ── codec 6: kept as written, read through the migration ──────────────

const V6 = ['state-v6.json', 'state-v6-open.json', 'state-v6-register.json', 'state-v6-transport.json']

test('codec 6 fixtures: each decodes, migrates through codec 7, 8, 9, 10, 11, 12, 13, 14, 15 and 16 to 17 with an empty logins slice, and re-encodes stably', () => {
  for (const f of V6) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.deepEqual(s.logins, { services: {} })
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const raw = JSON.parse(read(f))
    assert.equal(jcs(MIGRATIONS[6](raw)), jcs({ ...raw, codec: 7, logins: { services: {} } }), `${f}: 6 → 7 adds the slice alone`)
  }
})

// ── codec 7: kept as written, read through the migration ──────────────

const V7 = ['state-v7.json', 'state-v7-open.json', 'state-v7-register.json', 'state-v7-transport.json']

test('codec 7 fixtures: each decodes, migrates through codec 8, 9, 10, 11, 12, 13, 14, 15 and 16 to 17 (7 → 8 the version alone; 15 → 16 the phase of recognition, pending), and re-encodes stably', () => {
  for (const f of V7) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.ok(Object.values(s.encounter.records).every((r) => r.outAcked === undefined), `${f}: no record acknowledged`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const raw = JSON.parse(read(f))
    assert.equal(jcs(MIGRATIONS[7](raw)), jcs({ ...raw, codec: 8 }), `${f}: 7 → 8 changes the version alone`)
  }
})

// ── codec 8: kept as written, read through the migration ──────────────

const V8 = ['state-v8.json', 'state-v8-open.json', 'state-v8-register.json', 'state-v8-transport.json']

test('codec 8 fixtures: each decodes, migrates through codec 9, 10, 11, 12, 13, 14, 15 and 16 to 17 — 8 → 9: every tuple gets its candidates from its prior-candidate set and no kept probe, nothing else changes — and re-encodes stably', () => {
  let named = 0
  for (const f of V8) {
    const raw = JSON.parse(read(f))
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    // the fixtures name no replaces: a tuple's candidates are the sorted labels of its prior-candidate set
    const tuples = Object.values(raw.relationships).flatMap((r) => r.tuples)
    assert.ok(tuples.every((t) => t.priorCandidates.every((pc) => pc.replaces === undefined)), `${f}: no replaces`)
    const expected = structuredClone({ ...raw, codec: 9 })
    for (const r of Object.values(expected.relationships)) {
      for (const t of r.tuples) {
        t.candidates = t.priorCandidates.map((pc) => pc.ownPairLabel).sort()
        t.probeIn.kept = null
        named += t.candidates.length
      }
    }
    assert.equal(jcs(MIGRATIONS[8](raw)) === jcs(expected), true, `${f}: 8 → 9 adds the candidates and kept: null alone`)
    assert.equal(encodeState(s) === jcs(current({ ...expected, codec: 17, own: EMPTY_OWN, ...opened(raw) })), true, `${f}: decodeState is the migration (9 → 10, 10 → 11 and 11 → 12 the version alone, 12 → 13 an empty stock, 13 → 14 the version alone, 14 → 15 the openings, the candidates kept as the list they are, 15 → 16 the phase of recognition, pending)`)
  }
  assert.ok(named > 0, 'a tuple of the codec-8 fixtures names a candidate')
})

// ── codec 9: kept as written, read through the migration ──────────────

const V9 = ['state-v9.json', 'state-v9-open.json', 'state-v9-register.json', 'state-v9-transport.json']

test('codec 9 fixtures: each decodes, migrates through codec 10, 11, 12, 13, 14, 15 and 16 to 17 (the version alone, then an empty stock, the version alone, then the openings, then the phase pending), and re-encodes stably', () => {
  for (const f of V9) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.ok(Object.values(s.outbox).every((it) => it.adopted === undefined), `${f}: no item adopted`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const raw = JSON.parse(read(f))
    assert.equal(jcs(MIGRATIONS[9](raw)) === jcs({ ...raw, codec: 10 }), true, `${f}: 9 → 10 changes the version alone`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, own: EMPTY_OWN, ...opened(raw) })), true, `${f}: decodeState is the migrations`)
  }
})

// ── codec 10: kept as written, read through the migration ─────────────

const V10 = ['state-v10.json', 'state-v10-open.json', 'state-v10-register.json', 'state-v10-transport.json']

test('codec 10 fixtures: each decodes, migrates through codec 11, 12, 13, 14, 15 and 16 to 17 (the version alone, then an empty stock naming exactly each adopted item in legacy, the version alone, then the openings, then the phase pending), and re-encodes stably; an adopted item stays as it is', () => {
  let legacy = 0
  for (const f of V10) {
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.ok(Object.values(s.contacts).every((c) => c.petname === undefined), `${f}: no contact named`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const raw = JSON.parse(read(f))
    assert.equal(jcs(MIGRATIONS[10](raw)) === jcs({ ...raw, codec: 11 }), true, `${f}: 10 → 11 changes the version alone`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, own: migratedOwn(raw), ...opened(raw) })), true, `${f}: decodeState is the migrations`)
    legacy += s.own.legacy.length
  }
  assert.equal(legacy, 2, 'the codec-10 transport fixture\'s two adopted items are named in legacy')
})

// ── codec 11: kept as written, read through the migrations ────────────

const V11 = ['state-v11.json', 'state-v11-open.json', 'state-v11-register.json', 'state-v11-transport.json']

test('codec 11 fixtures: each decodes, migrates through codec 12 (the version alone, no recognition register), 13 (an empty stock of the own devices), 14 (the version alone) and 15 (the openings) to 17 (the phase pending) and nothing else changed, and re-encodes stably; an adopted item of codec 11 stays as it is, named in legacy, and no record is made up for it', () => {
  let adopted = 0
  for (const f of V11) {
    const raw = JSON.parse(read(f))
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.deepEqual(s.recognition, { phase: 'pending' }, `${f}: no recognition register, its start pending`)
    assert.deepEqual([Object.keys(s.own.records).length, Object.keys(s.own.envelopes).length, Object.keys(s.own.acks).length], [0, 0, 0], `${f}: an empty stock`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    assert.equal(jcs(MIGRATIONS[11](raw)) === jcs({ ...raw, codec: 12 }), true, `${f}: 11 → 12 changes the version alone`)
    assert.equal(jcs(MIGRATIONS[12](MIGRATIONS[11](raw))) === jcs({ ...raw, codec: 13, own: migratedOwn(raw) }), true, `${f}: 12 → 13 adds the stock alone, naming each adopted item in legacy`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, own: migratedOwn(raw), ...opened(raw) })), true, `${f}: decodeState is the migrations`)
    const items = Object.keys(raw.outbox).filter((d) => raw.outbox[d].adopted === true).sort()
    assert.deepEqual(s.own.legacy, items, `${f}: legacy names exactly the adopted items, sorted`)
    for (const d of items) {
      adopted++
      assert.equal(jcs(s.outbox[d]), jcs(raw.outbox[d]), `${f}: the adopted item ${d} as it was`)
    }
  }
  assert.equal(adopted, 2, 'the codec-11 transport fixture holds two adopted items')
})

// ── codec 12: kept as written, read through the migration ─────────────

/** What 13 → 14 does to a state with the recognition register: every pair record gains `sign`, null. */
const signed = (raw) => (raw.recognition === undefined ? {} : { recognition: { ...raw.recognition, register: { ...raw.recognition.register, pairs: Object.fromEntries(Object.entries(raw.recognition.register.pairs).map(([p, r]) => [p, { ...r, sign: null }])) } } })

const V12 = ['state-v12.json', 'state-v12-open.json', 'state-v12-register.json', 'state-v12-transport.json', 'state-v12-recognition.json']

test('codec 12 fixtures: each decodes, migrates to codec 13 with an empty stock of the own devices, on to 14 (the version, and `sign` on every pair record of the register), on to 15 (the openings) and on to 17 (the phase), nothing else changed, and re-encodes stably; an adopted item stays as it is, named in legacy (sorted), and the recognition register is kept as it was but for sign, active', () => {
  let adopted = 0, registers = 0
  for (const f of V12) {
    const raw = JSON.parse(read(f))
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.deepEqual([Object.keys(s.own.records).length, Object.keys(s.own.envelopes).length, Object.keys(s.own.acks).length], [0, 0, 0], `${f}: an empty stock`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    assert.equal(jcs(MIGRATIONS[12](raw)) === jcs({ ...raw, codec: 13, own: migratedOwn(raw) }), true, `${f}: 12 → 13 adds the stock alone, naming each adopted item in legacy`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, own: migratedOwn(raw), ...signed(raw), ...opened(raw) })), true, `${f}: decodeState is the migration`)
    const items = Object.keys(raw.outbox).filter((d) => raw.outbox[d].adopted === true).sort()
    assert.deepEqual(s.own.legacy, items, `${f}: legacy names exactly the adopted items, sorted`)
    for (const d of items) {
      adopted++
      assert.equal(jcs(s.outbox[d]), jcs(raw.outbox[d]), `${f}: the adopted item ${d} as it was`)
    }
    assert.equal(s.recognition.phase === 'active', Object.hasOwn(raw, 'recognition'), `${f}: a recognition register neither added nor dropped`)
    if (Object.hasOwn(raw, 'recognition')) { registers++; assert.equal(jcs(s.recognition), jcs(phased(signed(raw)).recognition), `${f}: the recognition register as it was, with sign`) }
  }
  assert.equal(adopted, 2, 'the codec-12 transport fixture holds two adopted items')
  assert.equal(registers, 1, 'the codec-12 recognition fixture holds a register')
})

test('MIGRATIONS[12]: legacy is sorted whatever the order of the outbox, and names the adopted items alone', () => {
  const raw = JSON.parse(read('state-v12-transport.json'))
  const digests = Object.keys(raw.outbox)
  const adopted = digests.filter((d) => raw.outbox[d].adopted === true)
  assert.ok(adopted.length >= 2 && digests.length > adopted.length)
  // the outbox in reverse key order: the migration still names them sorted
  const reversed = { ...raw, outbox: Object.fromEntries(Object.entries(raw.outbox).reverse()) }
  assert.deepEqual(MIGRATIONS[12](reversed).own.legacy, [...adopted].sort())
  assert.notDeepEqual(Object.keys(reversed.outbox).filter((d) => reversed.outbox[d].adopted === true), [...adopted].sort(), 'the reversed outbox lists them unsorted')
  // and nothing beside the version and the stock
  const { own: _o, codec: _c, ...rest } = MIGRATIONS[12](reversed)
  const { codec: _d, ...was } = reversed
  assert.equal(jcs(rest), jcs(was))
})

// ── codec 13: kept as written, read through the migration ─────────────

const V13 = ['state-v13.json', 'state-v13-open.json', 'state-v13-register.json', 'state-v13-transport.json', 'state-v13-recognition.json', LIB_050]

test('codec 13 fixtures, and the state 0.50.0 wrote: each decodes, migrates to codec 14 by the version alone (a pair record of the recognition register gains `sign`, null), on to 15 (the openings) and on to 17 (the phase), and re-encodes stably; what a stock holds unchecked, of a version this library reads or not, stays as it was', () => {
  let unchecked = 0
  for (const f of V13) {
    const raw = JSON.parse(read(f))
    assert.equal(raw.codec, 13, `${f}: of codec 13`)
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(jcs(MIGRATIONS[13](raw)) === jcs({ ...raw, codec: 14, ...signed(raw) }), true, `${f}: 13 → 14 changes the version, and a pair record of the register gains sign`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, ...signed(raw), ...opened(raw) })), true, `${f}: decodeState is the migrations`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    unchecked += Object.keys(s.own.records).filter((k) => k.startsWith('raw:')).length
  }
  assert.equal(unchecked, 4, 'the transport fixture holds one piece unchecked, the state of 0.50.0 three')
})

test('the state 0.50.0 wrote opens with this library: one takeOwn({}) reads what 0.50.0 kept unchecked — the valid sent record of 0.2 is in the stock under its id, as it came, the one whose signature does not hold is gone, the piece of 0.3 stays; the assignment its journal holds in the form of codec 13 stays as it was', async () => {
  const text = read(LIB_050)
  const raw = JSON.parse(text)
  const unchecked = Object.entries(raw.own.records).filter(([k]) => k.startsWith('raw:'))
  assert.deepEqual(unchecked.map(([, r]) => r.v).sort(), ['x-own-log/0.2', 'x-own-log/0.2', 'x-own-log/0.3'])
  const [[validKey, valid]] = unchecked.filter(([, r]) => r.v === 'x-own-log/0.2' && JSON.parse(r.raw).claims.contactId !== 'c-someone-else')
  const [[forgedKey]] = unchecked.filter(([, r]) => r.v === 'x-own-log/0.2' && JSON.parse(r.raw).claims.contactId === 'c-someone-else')
  const [[newerKey, newer]] = unchecked.filter(([, r]) => r.v === 'x-own-log/0.3')
  const journal = () => Object.values(raw.acts).flatMap((a) => a.events).filter((e) => e.type === 'own.assignment')
  assert.deepEqual(journal().map((e) => [Object.hasOwn(e, 'record'), Object.hasOwn(e, 'device'), e.bound]), [[true, false, false]], 'one assignment of the form of codec 13: B left A')
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(text))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xb2)) }, { invariants: true })
  const before = await h.ownSent()
  assert.deepEqual([before.unread, before.unreadVersions, before.sent.map((x) => [x.act, x.stands, x.bound])], [3, { 'x-own-log/0.2': 2, 'x-own-log/0.3': 1 }, [['laptop-1', 'assigned', false]]])
  const r = await h.takeOwn({}, { when: raw.lastWhen + 1000 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.detail.records, [])
  assert.deepEqual(r.detail.reread.map((x) => [x.raw, x.outcome, x.why ?? null]).sort(), [[forgedKey, 'invalid', 'signature'], [validKey, 'kept', null]].sort())
  const key = r.detail.reread.find((x) => x.outcome === 'kept').key
  assert.equal(key.startsWith('own:'), true)
  assert.deepEqual(r.events.filter((e) => e.type === 'own.assignment').map((e) => [e.act, e.stands, e.bound, e.acknowledged]), [['laptop-2', 'assigned', false, false]])
  const s = (await store.read()).state
  assert.equal(s.codec, 17)
  assert.deepEqual([s.own.records[key].raw === valid.raw, s.own.records[key].v, s.own.records[key].at], [true, 'x-own-log/0.2', raw.lastWhen + 1000], 'the original as it came, of the time it was checked')
  assert.deepEqual(Object.keys(s.own.records).filter((k) => k.startsWith('raw:')), [newerKey], 'the piece of 0.3 alone stays unchecked')
  assert.equal(s.own.records[newerKey].raw, newer.raw)
  assert.equal(Object.hasOwn(s.own.records, forgedKey) || Object.hasOwn(s.own.records, validKey), false)
  assert.equal(jcs(Object.values(s.acts).flatMap((a) => a.events).filter((e) => e.type === 'own.assignment')) === jcs(journal()), true, 'the journal of codec 13 as it was')
  assert.deepEqual((await h.ownSent()).sent.map((x) => [x.act, x.stands, x.bound, x.statements[0].records.map((y) => y.v)]), [['laptop-1', 'assigned', false, ['x-own-log/0.1']], ['laptop-2', 'assigned', false, ['x-own-log/0.2']]])
  assert.deepEqual((await h.takeOwn({}, { when: raw.lastWhen + 2000 })).detail.reread, [], 'a second takeOwn reads nothing again')
})

// ── codec 14: kept as written, read through the migration ─────────────

const V14 = ['state-v14.json', 'state-v14-open.json', 'state-v14-register.json', 'state-v14-transport.json', 'state-v14-recognition.json']

test('codec 14 fixtures: each decodes, migrates to codec 15 (the openings: every tuple held numbered in the order of its own pair label, its stretch open) and on to 17 (the phase), nothing else changed, and re-encodes stably; every tuple keeps its candidates as the list it has, and the recognition register as it was, active', () => {
  let named = 0, registers = 0
  for (const f of V14) {
    const raw = JSON.parse(read(f))
    assert.equal(raw.codec, 14, `${f}: of codec 14`)
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(jcs(MIGRATIONS[14](raw)) === jcs({ ...raw, codec: 15, ...opened(raw) }), true, `${f}: 14 → 15 sets the version and adds the openings alone`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17, ...opened(raw) })), true, `${f}: decodeState is the migrations`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    const before = Object.values(raw.relationships).flatMap((r) => r.tuples)
    const after = Object.values(s.relationships).flatMap((r) => r.tuples)
    assert.deepEqual(after.map((t) => t.candidates), before.map((t) => t.candidates), `${f}: the lists as they are`)
    assert.deepEqual(Object.keys(s.openings.led).sort(), before.map((t) => t.ownPairLabel).sort(), `${f}: an entry for every tuple held, and no other`)
    named += after.filter((t) => t.candidates.length > 0).length
    if (Object.hasOwn(raw, 'recognition')) { registers++; assert.equal(jcs(s.recognition), jcs(phased(raw).recognition), `${f}: the recognition register as it was`) }
  }
  assert.ok(named > 0, 'a tuple of the codec-14 fixtures names a candidate')
  assert.equal(registers, 1, 'the codec-14 recognition fixture holds a register')
})

test('MIGRATIONS[14]: a deactivated tuple gets a closed stretch of its own number, one that leads an open one; the numbers follow the own pair labels, not the order of the relationships', () => {
  const raw = JSON.parse(read('state-v14.json'))
  const tuples = Object.values(raw.relationships).flatMap((r) => r.tuples)
  assert.ok(tuples.length >= 2)
  // the first tuple in the order of the relationships deactivated: the migration closes its stretch
  tuples[0].deactivated = true
  const out = MIGRATIONS[14](raw).openings
  assert.equal(jcs(out), jcs(opened(raw).openings))
  const labels = tuples.map((t) => t.ownPairLabel).sort()
  assert.deepEqual(labels.map((l) => out.led[l][0]), labels.map((_, i) => i + 1), 'numbered in the order of the labels')
  assert.deepEqual(out.led[tuples[0].ownPairLabel], [labels.indexOf(tuples[0].ownPairLabel) + 1, labels.indexOf(tuples[0].ownPairLabel) + 1], 'closed where deactivated')
  assert.deepEqual(out.led[tuples[1].ownPairLabel], [labels.indexOf(tuples[1].ownPairLabel) + 1], 'open where it leads')
  assert.equal(out.count, tuples.length)
  // a state without relationships: no openings yet
  assert.deepEqual(MIGRATIONS[14]({ ...raw, relationships: {} }).openings, { count: 0, led: {} })
})

// ── codec 15: kept as written, read through the migration ─────────────

const V15 = ['state-v15.json', 'state-v15-open.json', 'state-v15-register.json', 'state-v15-transport.json', 'state-v15-recognition.json']

test('codec 15 fixtures: each decodes and migrates to codec 17 — the version, and the phase of recognition: a state without the register is pending, the one with it active with the same register and anchors — nothing else changed, and re-encodes stably', () => {
  let registers = 0
  for (const f of V15) {
    const raw = JSON.parse(read(f))
    assert.equal(raw.codec, 15, `${f}: of codec 15`)
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(jcs(MIGRATIONS[15](raw)) === jcs(phased({ ...raw, codec: 16 })), true, `${f}: 15 → 16 sets the version, the phase and the answers due alone`)
    if (Object.hasOwn(raw, 'recognition')) {
      registers++
      assert.equal(s.recognition.phase, 'active', `${f}: active`)
      assert.equal(jcs({ register: s.recognition.register, anchors: s.recognition.anchors }), jcs(raw.recognition), `${f}: the same register and anchors`)
    } else assert.deepEqual(s.recognition, { phase: 'pending' }, `${f}: pending`)
    assert.equal(encodeState(s) === jcs(current({ ...raw, codec: 17 })), true, `${f}: decodeState is the migration`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
  }
  assert.equal(registers, 1, 'the codec-15 recognition fixture holds a register')
})

test('codec 15 → 16: an ack with an answer due (answers 2, answerDue) migrates to due [{ n: 2 }], one with answers 2 alone to no due; the transport fixture\'s ack with answerDue becomes due', () => {
  const raw = JSON.parse(read('state-v15-transport.json'))
  const [d] = Object.keys(raw.effects).filter((k) => raw.effects[k].ack?.answerDue === true)
  assert.ok(d, 'the codec-15 transport fixture holds an ack with an answer due')
  const fixtureAck = decodeState(read('state-v15-transport.json')).effects[d].ack
  assert.deepEqual([fixtureAck.answerDue, fixtureAck.due], [undefined, [{ n: raw.effects[d].ack.answers }]])
  const withAck = (extra) => { const x = structuredClone(raw); const { answerDue: _d, answers: _n, ...a } = x.effects[d].ack; x.effects[d].ack = { ...a, ...extra }; return x }
  const due = decodeState(withAck({ answers: 2, answerDue: true })).effects[d].ack
  assert.deepEqual([due.answers, due.due, Object.hasOwn(due, 'answerDue')], [2, [{ n: 2 }], false])
  assert.deepEqual(MIGRATIONS[15](withAck({ answers: 2, answerDue: true })).effects[d].ack.due, [{ n: 2 }])
  const none = decodeState(withAck({ answers: 2 })).effects[d].ack
  assert.deepEqual([none.answers, Object.hasOwn(none, 'due'), Object.hasOwn(none, 'answerDue')], [2, false, false])
})

// ── codec 16: kept as written, read through the migration ─────────────

const V16 = ['state-v16.json', 'state-v16-open.json', 'state-v16-register.json', 'state-v16-transport.json', 'state-v16-recognition.json']
const sidesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples.flatMap((t) => [['star', t.starOut], ['groupStar', t.groupStarOut]]))

test('codec 16 fixtures: each decodes and migrates to codec 17 — the version, and every view of the star and the group star once in trustViews under its digest, a sender side naming it by the digest it had — nothing else changed, and re-encodes stably', () => {
  let views = 0
  for (const f of V16) {
    const raw = JSON.parse(read(f))
    assert.equal(raw.codec, 16, `${f}: of codec 16`)
    const s = decodeState(read(f))
    assert.equal(s.codec, 17, `${f}: migrated`)
    assert.equal(jcs(MIGRATIONS[16](raw)) === jcs(tabled({ ...raw, codec: 17 })), true, `${f}: 16 → 17 sets the version and moves the views alone`)
    assert.equal(encodeState(s) === jcs(tabled({ ...raw, codec: 17 })), true, `${f}: decodeState is the migration`)
    assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s), `${f}: stable`)
    // said once more from the two states, not through the helper: what a sender side named, it names; the content is the one it held
    const before = sidesOf(raw), after = sidesOf(s)
    assert.equal(after.length, before.length)
    const named = { star: new Set(), groupStar: new Set() }
    before.forEach(([kind, o], i) => {
      const [, n] = after[i]
      assert.deepEqual([Object.hasOwn(n, 'snapshot'), n.snapshotDigest, Object.keys(n.inflight)], [false, o.snapshotDigest, Object.keys(o.inflight)], `${f}: the same baseline and salts`)
      if (o.snapshotDigest !== null) { named[kind].add(o.snapshotDigest); assert.equal(jcs(s.trustViews[kind][o.snapshotDigest]), jcs(o.snapshot), `${f}: the baseline's content`) }
      for (const [salt, fl] of Object.entries(o.inflight)) {
        named[kind].add(fl.viewDigest)
        assert.equal(jcs(n.inflight[salt]), jcs({ viewDigest: fl.viewDigest, digests: fl.digests, acked: fl.acked }), `${f}: salt ${salt} without its content`)
        assert.equal(jcs(s.trustViews[kind][fl.viewDigest]), jcs(fl.view), `${f}: the content of salt ${salt}`)
      }
    })
    for (const kind of ['star', 'groupStar']) {
      assert.deepEqual(Object.keys(s.trustViews[kind]).sort(), [...named[kind]].sort(), `${f}: ${kind} holds what is named and nothing else`)
      views += named[kind].size
    }
  }
  assert.ok(views > 0, 'the codec-16 fixtures hold views')
})

test('codec 16 → 17: a state whose stored digest is not the digest of the content it stands beside is refused with the path of the digest, at a baseline and at a salt in flight; it is not repaired', () => {
  const raw = JSON.parse(read('state-v16.json'))
  const [relId, rel] = Object.entries(raw.relationships).find(([, r]) => r.tuples.some((t) => t.starOut.snapshotDigest !== null))
  const i = rel.tuples.findIndex((t) => t.starOut.snapshotDigest !== null)
  const at = `$.relationships.${relId}.tuples[${i}].starOut`
  const other = 'ab'.repeat(32)
  // the digest names another content
  const wrongDigest = structuredClone(raw); wrongDigest.relationships[relId].tuples[i].starOut.snapshotDigest = other
  // the content is not the one the digest names
  const wrongView = structuredClone(raw); wrongView.relationships[relId].tuples[i].starOut.snapshot = []
  // a salt in flight whose content is another
  const o = raw.relationships[relId].tuples[i].starOut
  const flying = structuredClone(raw)
  flying.relationships[relId].tuples[i].starOut.inflight = { [o.lastSalt]: { view: o.snapshot, viewDigest: o.snapshotDigest, digests: [], acked: [] } }
  assert.equal(decodeState(structuredClone(flying)).codec, 17, 'the state with a salt in flight is one of codec 16')
  const wrongFlight = structuredClone(flying); wrongFlight.relationships[relId].tuples[i].starOut.inflight[o.lastSalt].viewDigest = other
  for (const [why, x, path] of [['baseline, digest', wrongDigest, `${at}.snapshotDigest`], ['baseline, content', wrongView, `${at}.snapshotDigest`], ['in flight', wrongFlight, `${at}.inflight.${o.lastSalt}.viewDigest`]]) {
    const e = codeOf(() => decodeState(structuredClone(x)))
    assert.deepEqual([e.code, e.path], ['shape', path], why)
    assert.equal(codeOf(() => decodeOpaque(JSON.stringify(x))).code, 'shape', `${why}: the root decodeState`)
  }
})

// ── codec 15: the holder's openings ────────────────────────────────────

test('codec 17 fixtures: every tuple held has its number and stretch in the openings and keeps no list of candidates; by the openings the tuple A opened with C names the tuple with B; the tuple of a counterpart B left keeps its entry, closed', () => {
  for (const f of V17) {
    const s = decodeState(read(f))
    const tuples = Object.values(s.relationships).flatMap((r) => r.tuples)
    for (const t of tuples) {
      assert.equal(Object.hasOwn(t, 'candidates'), false, `${f}: ${t.ownPairLabel} keeps no list`)
      assert.equal(s.openings.led[t.ownPairLabel]?.length % 2, t.deactivated ? 0 : 1, `${f}: ${t.ownPairLabel} has its stretch`)
    }
    assert.deepEqual(Object.values(s.openings.led).map((b) => b[0]).sort((a, b) => a - b), Array.from({ length: s.openings.count }, (_, i) => i + 1), `${f}: one number for each opening`)
  }
  const a = decodeState(TEXT)
  // A opened the tuple with B first (number 1), then the one with C (number 2), while the tuple with B led
  const [first, second] = Object.entries(a.openings.led).sort(([, x], [, y]) => x[0] - y[0])
  assert.deepEqual([first[1], second[1], a.openings.count], [[1], [2], 2])
  const s = decodeState(read('state-v17-recognition.json'))
  assert.deepEqual(s.recognition.register.facts.candidates, {}, 'the register keeps no list either')
  assert.deepEqual([...s.recognition.register.facts.tuples].sort(), [first[0], second[0]].sort())
  // B met A, then C, and left C: two openings, one tuple held, C's entry closed at the count that stood
  const b = decodeState(read('state-v17-transport.json'))
  const held = Object.values(b.relationships).flatMap((r) => r.tuples.map((t) => t.ownPairLabel))
  assert.deepEqual([b.openings.count, held.length], [2, 1])
  const [gone] = Object.keys(b.openings.led).filter((l) => !held.includes(l))
  assert.deepEqual(b.openings.led[gone], [2, 2])
})

// ── codec 17: the probe that goes out once more ────────────────────────

test('codec 17 recognition fixture: a continuity probe duty on a tuple that leads its relationship names the first sequence that fulfils it (from), one above the tuple\'s last probe; it re-encodes byte for byte; codec 15 refuses it, by the validator and by decodeState', () => {
  const text = read('state-v17-recognition.json')
  const s = decodeState(text)
  const once = Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.from !== undefined)
  assert.equal(once.length, 1)
  const [d] = once
  assert.equal(d.step, 'probe')
  const rel = s.relationships[d.relId]
  assert.equal(rel.activeHead, d.tuple, 'on the tuple that leads its relationship')
  assert.equal(d.from, (BigInt(rel.tuples.find((t) => t.ownPairLabel === d.tuple).probeOut.seq) + 1n).toString())
  assert.equal(encodeState(s), text)
  // the same state in the form of codec 15 (the field the register and the anchors alone, without the phase)
  const fifteen = { ...inlined(JSON.parse(text)), codec: 15, recognition: { register: s.recognition.register, anchors: s.recognition.anchors } }
  const e = codeOf(() => VALIDATORS[15](fifteen))
  assert.deepEqual([e.code, e.path], ['shape', `$.duties.${d.id}.from`], 'from is no field of codec 15')
  assert.equal(codeOf(() => decodeState(fifteen)).code, 'shape')
  const { from: _f, ...without } = d
  assert.equal(decodeState({ ...fifteen, duties: { ...fifteen.duties, [d.id]: without } }).codec, 17, 'without it the state is one of codec 15')
  for (const bad of ['02', '-1', 2]) {
    const x = JSON.parse(text); x.duties[d.id].from = bad
    assert.deepEqual([codeOf(() => VALIDATORS[17](x)).code, codeOf(() => VALIDATORS[17](x)).path], ['shape', `$.duties.${d.id}.from`], `from ${JSON.stringify(bad)}`)
  }
})

// ── the logins slice (codec 7 on) ──────────────────────────────────────

test('codec 17 fixture: it holds two services the person logged into, one deactivated, each with its identifier', async () => {
  const s = decodeState(TEXT)
  const services = Object.entries(s.logins.services)
  assert.equal(services.length, 2)
  for (const [scid, x] of services) {
    assert.equal(x.did, `did:webvh:${scid}:dienst.example`)
    assert.equal(x.head.startsWith(`${x.versions}-`), true)
    assert.equal(x.identity.index, 0)
    assert.equal(x.identity.log.length, 1)
    assert.equal(x.identity.log[0].state.id.startsWith('did:vh:'), true)
  }
  assert.deepEqual(services.map(([, x]) => x.deactivated === true).sort(), [false, true])
  assert.deepEqual(services.map(([, x]) => x.versions).sort(), [1, 4], 'one as first verified; one rotated, then deactivated')
  // a holder with the runtime check of the invariants starts over it and commits
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(TEXT))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xa1)) }, { invariants: true })
  assert.equal((await h.setProfile({ name: 'A2' }, { when: s.lastWhen + 1, actId: 'logins-1' })).ok, true)
  assert.equal(Object.keys((await store.read()).state.logins.services).length, 2)
})

test('codec 17 validator: a service of the logins slice is refused where it breaks the shape, with the path', () => {
  const base = JSON.parse(TEXT)
  const [scid] = Object.keys(base.logins.services).filter((k) => base.logins.services[k].deactivated !== true)
  const [gone] = Object.keys(base.logins.services).filter((k) => base.logins.services[k].deactivated === true)
  const at = `$.logins.services.${scid}`
  const cases = [
    ['versions 0', (x) => { x.logins.services[scid].versions = 0 }, `${at}.versions`],
    ['deactivated false', (x) => { x.logins.services[gone].deactivated = false }, `$.logins.services.${gone}.deactivated`],
    ['an empty identifier log', (x) => { x.logins.services[scid].identity.log = [] }, `${at}.identity.log`],
    ['a key counter of -1', (x) => { x.logins.services[scid].identity.index = -1 }, `${at}.identity.index`],
    ['no identity', (x) => { delete x.logins.services[scid].identity }, `${at}.identity`],
    ['a further member', (x) => { x.logins.services[scid].extra = 1 }, `${at}.extra`],
  ]
  for (const [why, edit, path] of cases) {
    const x = structuredClone(base); edit(x)
    const e = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([e.code, e.path], ['shape', path], why)
  }
  const none = structuredClone(base); delete none.logins
  assert.deepEqual([codeOf(() => decodeState(none)).code, codeOf(() => decodeState(none)).path], ['shape', '$.logins'], 'the slice is required')
})

test('codec 17: a service that breaks the rules of login/state is refused on reading and on writing, with its path — what loads is what the rules can continue', () => {
  const base = JSON.parse(TEXT)
  const [scid] = Object.keys(base.logins.services).filter((k) => base.logins.services[k].deactivated !== true)
  const other = Object.keys(base.logins.services).find((k) => k !== scid)
  const cases = [
    ['a key counter beyond the log', (x) => { x.identity.index = 1 }, /key counter/],
    ['a versionId that is a number', (x) => { x.identity.log[0].versionId = 1 }, /not numbered 1/],
    ['an entry without state and proof', (x) => { x.identity.log[0] = { versionId: x.identity.log[0].versionId } }, /lacks a member of a log entry/],
    ['a DID of another SCID', (x) => { x.did = `did:webvh:${other}:dienst.example` }, /does not name this SCID/],
    ['a head numbered otherwise', (x) => { x.head = `${x.versions + 1}-x` }, /not the versionId of entry/],
    ['more entries than a log can have', (x) => { x.versions = 2 ** 32; x.head = `${2 ** 32}-x` }, /not the versionId of entry 4294967296/],
  ]
  for (const [why, edit, message] of cases) {
    const x = structuredClone(base); edit(x.logins.services[scid])
    const e = codeOf(() => decodeState(x))
    assert.deepEqual([e.code, e.path], ['shape', `$.logins.services.${scid}`], why)
    assert.match(e.message, message, why)
    assert.equal(codeOf(() => encodeState(x)).code, 'shape', `${why}: not written either`)
  }
})

// ── codec 8: the acknowledged own credential ───────────────────────────

test('codec 17 fixture: the encounter records whose own credential was acknowledged carry outAcked, the one with no own credential does not; the validator takes true and absent, refuses false and refuses it at codec 7', () => {
  const s = decodeState(TEXT)
  const acked = Object.entries(s.encounter.records).filter(([, r]) => r.outAcked === true)
  assert.equal(acked.length, 2, 'a scanner\'s and a displayer\'s record, both acknowledged in the run')
  const open = Object.values(decodeState(read('state-v17-open.json')).encounter.records)
  assert.deepEqual(open.map((x) => [x.out !== null, x.outAcked === true]).sort(), [[false, false], [true, true]], 'no own credential, nothing to acknowledge')
  const [own, r] = acked[0]
  assert.notEqual(r.out, null, 'it holds the own credential')
  const base = JSON.parse(TEXT)
  const x = structuredClone(base); x.encounter.records[own].outAcked = false
  assert.deepEqual([codeOf(() => VALIDATORS[17](x)).code, codeOf(() => VALIDATORS[17](x)).path], ['shape', `$.encounter.records.${own}.outAcked`])
  const none = structuredClone(base); delete none.encounter.records[own].outAcked
  VALIDATORS[17](none)
  const seven = { ...inlined(structuredClone(base)), codec: 7 }; delete seven.own; delete seven.openings; delete seven.recognition; for (const r of Object.values(seven.relationships)) for (const t of r.tuples) { delete t.candidates; delete t.probeIn.kept }
  for (const c of Object.values(seven.contacts)) delete c.petname
  assert.deepEqual([codeOf(() => VALIDATORS[7](seven)).code, codeOf(() => VALIDATORS[7](seven)).path], ['shape', `$.encounter.records.${own}.outAcked`])
})

// ── codec 10: an outbox item adopted from another device of the person ──

test('codec 17 transport fixture: one item adopted before codec 13, named in legacy: one attempt, one submitted step, no retry; the laptop\'s messages of the stock have no outbox item', () => {
  const s = decodeState(read('state-v17-transport.json'))
  const adopted = Object.entries(s.outbox).filter(([, it]) => it.adopted === true)
  assert.equal(adopted.length, 1)
  const [[d, it]] = adopted
  assert.deepEqual([it.attempt, it.nextAttemptAt, it.history.map((x) => x.status).join(','), typeof it.expiresAt], [1, undefined, 'submitted', 'number'])
  assert.deepEqual(s.own.legacy, [d], 'named in legacy')
  // the documents the sent records name, of both versions (0.2 names its content claims)
  const recorded = [...new Set(Object.entries(s.own.records).filter(([k]) => k.startsWith('own:')).map(([, r]) => JSON.parse(r.raw)).filter((r) => r.kind === 'message.sent' || r.type === 'sent').map((r) => (r.body ?? r.claims).digest))]
  assert.equal(recorded.length, 3)
  for (const x of recorded) assert.equal(Object.hasOwn(s.outbox, x), false, 'a document of a sent record has no outbox item')
  assert.equal(recorded.includes(d), false, 'no record names the legacy document')
  assert.ok(Object.values(s.outbox).some((x) => x.adopted === undefined), 'beside the own items')
})

test('codec 17 validator: an adopted item with a second attempt, a retry time, an accepted or awaiting-transport step, or two submitted steps is refused; adopted false, and adopted at codec 9, are refused', () => {
  const base = JSON.parse(read('state-v17-transport.json'))
  const [d] = Object.keys(base.outbox).filter((k) => base.outbox[k].adopted === true && base.outbox[k].history.length === 1)
  const at = base.outbox[d].history[0].at
  const cases = [
    ['attempt 2', (it) => { it.attempt = 2 }, 'attempt'],
    ['a retry time', (it) => { it.nextAttemptAt = at + 1000 }, 'nextAttemptAt'],
    ['an accepted step', (it) => { it.history.push({ status: 'accepted', at: at + 1 }) }, 'history'],
    ['an awaiting-transport step', (it) => { it.history.push({ status: 'awaiting-transport', at: at + 1, reason: 'offline' }) }, 'history'],
    ['two submitted steps', (it) => { it.history.push({ status: 'submitted', at: at + 1, attempt: 1 }) }, 'history'],
    ['adopted false', (it) => { it.adopted = false }, 'adopted'],
  ]
  for (const [why, edit, member] of cases) {
    const x = structuredClone(base); edit(x.outbox[d])
    const e = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([e.code, e.path], ['shape', `$.outbox.${d}.${member}`], why)
    assert.equal(codeOf(() => decodeState(x)).code, 'shape', `${why}: decodeState refuses it`)
  }
  // the same item not adopted takes a second attempt with a retry time: the rules are the adopted item's
  const y = structuredClone(base); delete y.outbox[d].adopted
  y.outbox[d].attempt = 2; y.outbox[d].nextAttemptAt = at + 2000; y.outbox[d].history.push({ status: 'submitted', at: at + 1000, attempt: 2 })
  VALIDATORS[17](y)
  VALIDATORS[17](base)
  const nine = { ...inlined(structuredClone(base)), codec: 9 }; delete nine.own; delete nine.openings; delete nine.recognition; nine.effects = answerDueOf(nine.effects)
  // codec 9 to 14: every tuple keeps its candidates as a list (here none: B's tuple with A was its first)
  for (const r of Object.values(nine.relationships)) for (const t of r.tuples) t.candidates = []
  assert.deepEqual([codeOf(() => VALIDATORS[9](nine)).code, codeOf(() => VALIDATORS[9](nine)).path.startsWith('$.outbox.') && codeOf(() => VALIDATORS[9](nine)).path.endsWith('.adopted')], ['shape', true], 'adopted is no field of codec 9')
  assert.equal(codeOf(() => decodeState(nine)).code, 'shape')
})

// ── codec 11: the person's local name for a contact ────────────────────

test('codec 17 fixture: A calls B "Mama" (petname), journaled as contact.renamed; the validator refuses a petname petnameOf would not keep, and a petname at codec 10', () => {
  const s = decodeState(TEXT)
  const named = Object.entries(s.contacts).filter(([, c]) => c.petname !== undefined)
  assert.equal(named.length, 1)
  const [id, c] = named[0]
  assert.equal(c.petname, 'Mama')
  assert.ok(Object.values(s.acts).some((a) => a.events.some((e) => e.type === 'contact.renamed' && e.contactId === id)), 'the act is journaled')
  const base = JSON.parse(TEXT)
  for (const bad of ['', '  Mama', 'Mama ', 'a\u202eb', 'a\u0007b', 'x'.repeat(65), 'e\u0301', 7, null]) {
    const x = structuredClone(base); x.contacts[id].petname = bad
    const e = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([e.code, e.path], ['shape', `$.contacts.${id}.petname`], JSON.stringify(bad))
  }
  const long = structuredClone(base); long.contacts[id].petname = '\u{1F600}'.repeat(64)
  VALIDATORS[17](long)
  const none = structuredClone(base); delete none.contacts[id].petname
  VALIDATORS[17](none)
  const ten = { ...inlined(structuredClone(base)), codec: 10 }; delete ten.own; delete ten.openings; delete ten.recognition
  // codec 9 to 14: every tuple keeps its candidates as a list, those of A's state as its openings say
  for (const r of Object.values(ten.relationships)) for (const t of r.tuples) t.candidates = candidatesAt(base.openings, t.ownPairLabel)
  const e = codeOf(() => VALIDATORS[10](ten))
  assert.deepEqual([e.code, e.path], ['shape', `$.contacts.${id}.petname`], 'petname is no field of codec 10')
  assert.equal(codeOf(() => decodeState(ten)).code, 'shape')
})

test('decodeEncoded: the state of a state just encoded is the one decodeState returns; earlier Type URIs are refused alike', async () => {
  const { decodeEncoded } = await import('../dist/codec.js')
  for (const f of V11) {
    const s = decodeState(read(f))
    assert.equal(jcs(decodeEncoded(encodeState(s))), jcs(s), f)
  }
  const s = JSON.parse(read('state-v11.json'))
  const [o] = Object.keys(s.outbox)
  s.outbox[o].type = 'https://real-life.org/trust-tasks/membership-invite/0.2'
  const e = codeOf(() => decodeEncoded(jcs(s)))
  assert.deepEqual([e.code, e.path], [codeOf(() => decodeState(s)).code, `$.outbox.${o}.type`])
})

// ── codec 13 on: the own devices' stock ────────────────────────────────

test('codec 17 transport fixture: B\'s stock holds the laptop\'s admission of 0.1; its first message to A in both versions, its second in a record of 0.2 whose parent is that admission, its message to C in one of 0.2, with their envelopes and no outbox item; the counterpart\'s acknowledgement of the first as a fact; a piece of 0.3 kept unchecked; an envelope without a record; B left C, journaled in the form of codec 14; a document adopted before codec 13; a holder over it reads the view', async () => {
  const text = read('state-v17-transport.json')
  const s = decodeState(text)
  const keys = Object.keys(s.own.records)
  assert.deepEqual([keys.filter((k) => k.startsWith('own:')).length, keys.filter((k) => k.startsWith('raw:')).length], [5, 1])
  assert.deepEqual(Object.values(s.own.records).map((r) => r.v).sort(), ['x-own-log/0.1', 'x-own-log/0.1', 'x-own-log/0.2', 'x-own-log/0.2', 'x-own-log/0.2', 'x-own-log/0.3'])
  assert.equal(Object.keys(s.own.envelopes).length, 4)
  const read1 = (k) => { const r = JSON.parse(s.own.records[k].raw); return r.v === 'x-own-log/0.2' ? { v: r.v, kind: r.type === 'sent' ? 'message.sent' : 'device.admit', parents: r.prev, body: r.claims } : r }
  const records = keys.filter((k) => k.startsWith('own:')).map((k) => [k, read1(k)])
  const [[admitId]] = records.filter(([, r]) => r.kind === 'device.admit')
  assert.equal(s.own.records[admitId].v, 'x-own-log/0.1', 'the admission is of 0.1')
  const sent = records.filter(([, r]) => r.kind === 'message.sent')
  assert.equal(sent.length, 4)
  for (const [, r] of sent) {
    assert.deepEqual(r.parents, [admitId], 'every sent record names the admission of 0.1 by its id')
    assert.equal(Object.hasOwn(s.outbox, r.body.digest), false, 'no outbox item of a document of the stock')
  }
  const byAct = {}
  for (const x of sent) (byAct[x[1].body.act] ??= []).push(x)
  assert.deepEqual(Object.entries(byAct).map(([act, rs]) => [act, rs.map(([, r]) => r.v).sort()]).sort(), [['laptop-1', ['x-own-log/0.1', 'x-own-log/0.2']], ['laptop-2', ['x-own-log/0.2']], ['laptop-5', ['x-own-log/0.2']]])
  const acks = Object.entries(s.own.acks)
  assert.equal(acks.length, 1)
  const [[ackKey, k]] = acks
  const [, named] = sent.find(([, r]) => r.body.digest === k.ref) ?? [null, null]
  assert.ok(named, 'the acknowledgement names a document of a sent record')
  assert.equal(named.body.act, 'laptop-1')
  assert.deepEqual([k.threadId, k.rkid, k.keyAgreement], [named.body.threadId, named.body.rkid, named.body.keyAgreement], 'the fact names what it was judged on')
  assert.deepEqual(Object.keys(k).sort(), ['at', 'issuer', 'keyAgreement', 'ref', 'rkid', 'threadId'], 'and nothing more: no form, no document')
  assert.ok(Object.values(s.relationships).some((r) => r.tuples.some((t) => t.counterpartAnchor === k.issuer)), 'the issuer is the counterpart of a tuple')
  assert.equal(ackKey, ackFactKey(k), 'kept under what it was judged on')
  const journaled = Object.values(s.acts).flatMap((a) => a.events).filter((e) => e.type === 'own.assignment')
  assert.deepEqual(journaled.map((e) => [e.act, e.digest === byAct['laptop-5'][0][1].body.digest, e.stands, e.bound, e.acknowledged, 'record' in e]), [['laptop-5', true, 'assigned', false, false, false]], 'one assignment journaled, of the form of codec 14')
  const [legacy] = s.own.legacy
  assert.deepEqual([s.own.legacy.length, s.outbox[legacy]?.adopted], [1, true], 'one document adopted before codec 13')
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, decodeOpaque(text))).ok, true)
  const h = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(0xb2)) })
  const v = await h.ownSent()
  assert.deepEqual(v.devices.map((d) => [d.deviceId, d.admits]), [['dev-laptop', [admitId]]])
  assert.deepEqual([v.unread, v.unreadVersions], [1, { 'x-own-log/0.3': 1 }])
  assert.deepEqual(v.sent.map((x) => [x.act, x.digest === k.ref, x.stands, x.envelope, x.bound, x.acknowledged, typeof x.expiresAt, x.statements.length]), [
    ['laptop-1', true, 'assigned', true, true, true, 'number', 1],
    ['laptop-2', false, 'assigned', true, true, false, 'number', 1],
    ['laptop-5', false, 'assigned', true, false, false, 'number', 1],
  ])
  for (const act of ['laptop-2', 'laptop-5']) assert.deepEqual(v.sent.find((x) => x.act === act).statements[0].records.map((r) => [r.v, r.stands]), [['x-own-log/0.2', 'assigned']], act)
  assert.deepEqual(v.sent.find((x) => x.act === 'laptop-1').statements[0].records.map((r) => [r.v, r.stands]).sort(), [['x-own-log/0.1', 'assigned'], ['x-own-log/0.2', 'assigned']])
  assert.deepEqual(v.legacy, [{ digest: legacy, status: 'submitted' }])
})

test('codec 17 validator: a stored record, envelope or acknowledgement with a missing or a further member is refused with its path, an acknowledgement with a form or a document too; the slice is required; own is no field of codec 11 or 12', () => {
  const base = JSON.parse(read('state-v17-transport.json'))
  const r = Object.keys(base.own.records).find((k) => k.startsWith('own:') && JSON.parse(base.own.records[k].raw).kind === 'message.sent')
  const [e] = Object.keys(base.own.envelopes)
  const [a] = Object.keys(base.own.acks)
  const cases = [
    ['a record without raw', (o) => { delete o.records[r].raw }, `records.${r}.raw`],
    ['a record without v', (o) => { delete o.records[r].v }, `records.${r}.v`],
    ['a record without at', (o) => { delete o.records[r].at }, `records.${r}.at`],
    ['a record with a further member', (o) => { o.records[r].why = 'x' }, `records.${r}.why`],
    ['a record with filed', (o) => { o.records[r].filed = 1 }, `records.${r}.filed`],
    ['an envelope without at', (o) => { delete o.envelopes[e].at }, `envelopes.${e}.at`],
    ['an envelope with a further member', (o) => { o.envelopes[e].from = 'x' }, `envelopes.${e}.from`],
    ['an envelope without its ciphertext', (o) => { delete o.envelopes[e].envelope.ciphertext }, `envelopes.${e}.envelope.ciphertext`],
    ['an acknowledgement without ref', (o) => { delete o.acks[a].ref }, `acks.${a}.ref`],
    ['an acknowledgement with a further member', (o) => { o.acks[a].body = {} }, `acks.${a}.body`],
    ['an acknowledgement without keyAgreement', (o) => { delete o.acks[a].keyAgreement }, `acks.${a}.keyAgreement`],
    ['an acknowledgement without issuer', (o) => { delete o.acks[a].issuer }, `acks.${a}.issuer`],
    ['an acknowledgement with its proof form', (o) => { o.acks[a].form = 'mac' }, `acks.${a}.form`],
    ['an acknowledgement with its document', (o) => { o.acks[a].doc = { type: 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1', issuer: o.acks[a].issuer } }, `acks.${a}.doc`],
    ['a stock without legacy', (o) => { delete o.legacy }, 'legacy'],
    ['legacy as a map', (o) => { o.legacy = { [o.legacy[0]]: { legacy: true } } }, 'legacy'],
    ['legacy naming a number', (o) => { o.legacy = [1] }, 'legacy[0]'],
    ['a stock with adoptions', (o) => { o.adoptions = {} }, 'adoptions'],
    ['a further member of the stock', (o) => { o.judged = {} }, 'judged'],
    ['a stock without acks', (o) => { delete o.acks }, 'acks'],
  ]
  for (const [why, edit, path] of cases) {
    const x = structuredClone(base); edit(x.own)
    const err = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([err.code, err.path], ['shape', `$.own.${path}`], why)
    assert.equal(codeOf(() => decodeState(x)).code, 'shape', `${why}: decodeState refuses it`)
  }
  VALIDATORS[17](base)
  const none = structuredClone(base); delete none.own
  assert.deepEqual([codeOf(() => VALIDATORS[17](none)).code, codeOf(() => VALIDATORS[17](none)).path], ['shape', '$.own'], 'the slice is required')
  const eleven = { ...JSON.parse(read('state-v11-transport.json')), own: EMPTY_OWN }
  assert.deepEqual([codeOf(() => VALIDATORS[11](eleven)).code, codeOf(() => VALIDATORS[11](eleven)).path], ['shape', '$.own'], 'own is no field of codec 11')
  assert.equal(codeOf(() => decodeState(eleven)).code, 'shape')
  const twelve = { ...JSON.parse(read('state-v12-transport.json')), own: EMPTY_OWN }
  assert.deepEqual([codeOf(() => VALIDATORS[12](twelve)).code, codeOf(() => VALIDATORS[12](twelve)).path], ['shape', '$.own'], 'own is no field of codec 12')
  assert.equal(codeOf(() => decodeState(twelve)).code, 'shape')
})

test('codec 17 validator: the stock reads and names every adopted item — legacy unsorted, a digest twice, an adopted item legacy does not name, a raw: entry of the read version, a record whose stored v differs, and an acknowledgement not under what it was judged on are refused with their path; a digest in legacy whose item is gone is taken', () => {
  const base = JSON.parse(read('state-v17-transport.json'))
  const [d] = base.own.legacy
  const [unread] = Object.keys(base.own.records).filter((k) => k.startsWith('raw:'))
  const sent = Object.keys(base.own.records).find((k) => k.startsWith('own:') && JSON.parse(base.own.records[k].raw).kind === 'message.sent')
  const [ack] = Object.keys(base.own.acks)
  const fact = base.own.acks[ack]
  // the same fact under the key of another judgement: each of the five members changed in the key alone
  const elsewhere = ['ref', 'threadId', 'rkid', 'keyAgreement', 'issuer'].map((m) => [m, ackFactKey({ ...fact, [m]: fact[m] + 'x' })])
  // a second adopted item, under a digest that sorts after d, named beside it
  const later = d.slice(0, -1) + (d.at(-1) === 'z' ? 'y' : 'z')
  const two = (x, names) => { x.outbox[later] = structuredClone(x.outbox[d]); x.own.legacy = names }
  const sorted = [d, later].sort()
  const cases = [
    ['legacy unsorted', (x) => { two(x, [...sorted].reverse()) }, '$.own.legacy'],
    ['a digest twice in legacy', (x) => { x.own.legacy = [d, d] }, '$.own.legacy'],
    ['an adopted item legacy does not name', (x) => { x.own.legacy = [] }, '$.own.legacy'],
    ['the second adopted item not named', (x) => { two(x, [d]) }, '$.own.legacy'],
    ['a raw: entry whose text is a record of the read version', (x) => { x.own.records[unread] = { ...x.own.records[sent] } }, `$.own.records.${unread}.raw`],
    ['a record whose stored v is not its own', (x) => { x.own.records[sent].v = 'x-own-log/0.2' }, `$.own.records.${sent}.v`],
    ...elsewhere.map(([m, key]) => [`an acknowledgement under a key whose ${m} is another`, (x) => { delete x.own.acks[ack]; x.own.acks[key] = fact }, `$.own.acks.${key}`]),
    ['an acknowledgement under the key of its digest', (x) => { delete x.own.acks[ack]; x.own.acks[fact.ref] = fact }, `$.own.acks.${fact.ref}`],
    ['an acknowledgement whose thread is not that of its key', (x) => { x.own.acks[ack] = { ...fact, threadId: fact.threadId + 'x' } }, `$.own.acks.${ack}`],
  ]
  for (const [why, edit, path] of cases) {
    const x = structuredClone(base); edit(x)
    const e = codeOf(() => VALIDATORS[17](x))
    assert.deepEqual([e.code, e.path], ['shape', path], why)
    assert.equal(codeOf(() => decodeState(x)).code, 'shape', `${why}: decodeState refuses it`)
  }
  // two adopted items named sorted are taken; a named digest whose item is gone (it ended) is taken
  const both = structuredClone(base); two(both, sorted)
  VALIDATORS[17](both)
  const gone = structuredClone(base); delete gone.outbox[d]
  VALIDATORS[17](gone)
})

// ── encodeKeeping: the validated tree is decodeEncoded's ───────────────

/** Every object reachable from `x`. */
const objectsOf = (x, into = new Set()) => {
  if (x === null || typeof x !== 'object' || into.has(x)) return into
  into.add(x)
  for (const v of Object.values(x)) objectsOf(v, into)
  return into
}

/** encodeKeeping(state) against encodeState and decodeEncoded: the same text; the tree is decodeEncoded(text),
 *  key order included (JSON.stringify keeps it, jcs would not); it re-encodes to the text; it shares no object
 *  with `state`. Returns what differs, by name (strings only: rule 15). */
const keepingDiffers = (encodeKeeping, decodeEncoded, state) => {
  const k = encodeKeeping(state)
  const text = encodeState(state)
  const tree = k.decoded()
  const bad = []
  if (k.text !== text) bad.push('text')
  if (JSON.stringify(tree) !== JSON.stringify(decodeEncoded(text))) bad.push('tree')
  if (jcs(tree) !== text) bad.push('re-encoding')
  const theirs = objectsOf(state)
  for (const o of objectsOf(tree)) if (theirs.has(o)) { bad.push('shared'); break }
  return bad
}

test('encodeKeeping: for every stored fixture that decodes, the tree it keeps is decodeEncoded of its text, re-encodes to it, and shares nothing with the input', async () => {
  const { encodeKeeping, decodeEncoded } = await import('../dist/codec.js')
  const { readdirSync } = await import('node:fs')
  const files = readdirSync(new URL('./fixtures/', import.meta.url)).filter((f) => /^state-v\d+.*\.json$/.test(f))
  let checked = 0
  for (const f of files) {
    let s
    try { s = decodeState(read(f)) } catch (e) { assert.ok(e instanceof StateCodecError, f); continue }
    assert.deepEqual(keepingDiffers(encodeKeeping, decodeEncoded, s), [], f)
    checked++
  }
  assert.ok(checked >= V14.length + V13.length + V12.length, `${checked} fixtures`)
  // an earlier Type URI: the text is written as by encodeState, the tree refused as decodeEncoded refuses it
  const s = decodeState(read('state-v14.json'))
  const [o] = Object.keys(s.outbox)
  const old = { ...s, outbox: { ...s.outbox, [o]: { ...s.outbox[o], type: 'https://real-life.org/trust-tasks/membership-invite/0.2' } } }
  let text = null
  try { text = encodeState(old) } catch { /* the validator refuses it */ }
  if (text !== null) {
    assert.equal(encodeKeeping(old).text, text)
    assert.deepEqual([codeOf(() => encodeKeeping(old).decoded()).code, codeOf(() => decodeEncoded(text)).code], ['codec-type-uri', 'codec-type-uri'])
  } else assert.throws(() => encodeKeeping(old))
})

test('encodeKeeping: for every state a holder commits in the codec 14 fixture run (encounters, trust, groups, messages, the own devices\' stock, recognition), the tree is decodeEncoded of the text and shares nothing with the state the act built', async () => {
  const { encodeKeeping, decodeEncoded } = await import('../dist/codec.js')
  const proto = InMemoryStore.prototype
  const commit = proto.commit
  const states = []
  // records only; judged after the run (rule 18: the engine catches what a store throws)
  proto.commit = function (version, next) { if (next?.codec === CODEC) states.push(next); return commit.call(this, version, next) }
  try {
    await generate()
    // two holders that keep the recognition register meet twice: states with the register's tuples and a pair
    const { continuityTestModule } = await import('../dist/testing.js')
    const { person, met, T0: T } = await import('./holder-fixture.mjs')
    const A = await person(0xe1, { modules: [continuityTestModule] }), B = await person(0xe2, { modules: [continuityTestModule] })
    await met(A, B, T + 1000)
    await met(A, B, T + 100_000)
  } finally { proto.commit = commit }
  let own = 0, recognition = 0, bad = 0
  for (const s of states) {
    const d = keepingDiffers(encodeKeeping, decodeEncoded, s)
    if (d.length) { bad++; if (bad < 4) assert.fail(`commit ${s.commitSeq}: ${d.join(', ')}`) }
    if (Object.keys(s.own.records).length) own++
    if (s.recognition.phase === 'active' && Object.keys(s.recognition.anchors).length && Object.keys(s.recognition.register.pairs).length) recognition++
  }
  assert.equal(bad, 0)
  assert.ok(states.length > 50, `${states.length} commits`)
  assert.ok(own > 0, 'states with own data')
  assert.ok(recognition > 0, 'states with recognition data')
})
