// encounter/ceremony.ts standingRequest: the one request of a relationship
// that stays open to a confirmation once its tuples are one relationship.
// Not asked by anything yet (the chain append decides by the tuple); the
// rule is fixed here before the union as a set uses it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stateBuilder } from '../dist/testing.js'
import { standingRequest } from '../dist/internal.js'

const T0 = 1_700_000_000_000
const tup = (n, more = {}) => ({ ownPairLabel: 'pair/' + n, counterpartAnchor: 'did:key:z' + n, counterpartKeyAgreement: 'z6LS' + n, rkid: 'z6LSown' + n, ...more })
const CRED = { digest: 'sha-256:x', credential: {} }

/** A record on tuple `n`: the own card issued at `tCh`, booked at `at`. */
const rec = (n, tCh, { own = 'c-' + n, at = tCh + 1000, role = 'displayer', out = null } = {}) => ({
  ceremony: 'encounter', own, tCh, peer: 'p-' + n, counterpart: 'did:key:z' + n, card: {}, bind: 'sha-256:b', at, label: 'pair/' + n, relId: 'r-' + n,
  role, out, in: null, thread: null, bundleDigest: null, threads: {}, sentCard: null, counterPending: false,
})

/** One relationship of the tuples x (replaced) and y (the head), a second of z, with `records`. */
const state = (records) => stateBuilder({ at: T0 })
  .relationship('r-x', { contactId: 'c-x', tuples: [tup('x', { deactivated: true }), tup('y')] })
  .relationship('r-z', { contactId: 'c-z', tuples: [tup('z')] })
  .with((s) => { for (const r of records) s.encounter.records[r.own] = r })
  .build()

const pick = (records, relId = 'r-x') => standingRequest(state(records), relId)?.own ?? null

test('standingRequest: of two open requests the one of the newer own card stays, on a replaced tuple too, and whichever was booked first', () => {
  assert.equal(pick([rec('x', T0), rec('y', T0 + 60_000)]), 'c-y')
  assert.equal(pick([rec('x', T0 + 60_000), rec('y', T0)]), 'c-x', 'the newer card is on the replaced tuple')
  assert.equal(pick([rec('x', T0, { at: T0 + 90_000 }), rec('y', T0 + 60_000, { at: T0 + 61_000 })]), 'c-y', 'the older card booked last')
  assert.equal(pick([rec('x', T0 + 60_000, { at: T0 + 61_000 }), rec('y', T0, { at: T0 + 90_000 })]), 'c-x')
})

test('standingRequest: two cards of one time — the greater own challenge value, in either order of the records', () => {
  const a = rec('x', T0, { own: 'c-1' }), b = rec('y', T0, { own: 'c-2' })
  assert.equal(pick([a, b]), 'c-2')
  assert.equal(pick([b, a]), 'c-2')
})

test('standingRequest: a displaced request never comes back — the newest encounter confirmed, or scanned, leaves none, whatever older request is still open', () => {
  assert.equal(pick([rec('x', T0), rec('y', T0 + 60_000, { out: CRED })]), null, 'the newer one is confirmed: the older does not take its place')
  assert.equal(pick([rec('x', T0), rec('y', T0 + 60_000, { role: 'scanner', out: CRED })]), null, 'the newest encounter was scanned')
  assert.equal(pick([rec('x', T0, { out: CRED }), rec('y', T0 + 60_000)]), 'c-y', 'only the older one is confirmed: the newer is asked')
  // confirming the standing one: nothing stands after
  const s = state([rec('x', T0), rec('y', T0 + 60_000)])
  const r = standingRequest(s, 'r-x')
  const after = { ...s, encounter: { ...s.encounter, records: { ...s.encounter.records, [r.own]: { ...r, out: CRED } } } }
  assert.equal(standingRequest(after, 'r-x'), null)
})

test('standingRequest: read per relationship — a newer encounter on another relationship displaces nothing; a relationship without records or unknown has none', () => {
  const rs = [rec('x', T0), rec('z', T0 + 60_000)]
  assert.equal(pick(rs, 'r-x'), 'c-x')
  assert.equal(pick(rs, 'r-z'), 'c-z')
  assert.equal(pick([rec('z', T0)], 'r-x'), null)
  assert.equal(pick(rs, 'r-none'), null)
  assert.equal(pick(rs, '__proto__'), null)
})
