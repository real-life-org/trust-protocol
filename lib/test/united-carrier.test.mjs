// The carrier-nonce entry a relationship of several tuples registers anew
// under (identity-state.ts unitedCarrierNonce; row 6987.15 (b) of the 0.32
// inventory): the head's domain first, else the highest-ranking tuple whose
// domain holds an entry, whatever the order the tuples are given in.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalCarrierNonce, unitedCarrierNonce } from '../dist/identity-state.js'

const b64 = (n) => Buffer.alloc(32, n).toString('base64url')
const register = (carriers) => ({ labels: [], pairNonces: {}, carriers, devices: { names: [], revoked: [] }, community: null, lineage: [] })
const up = (x, y) => x > y
const T = (name) => ({ name, domain: 'r-' + name })

function permutations (xs) {
  if (xs.length < 2) return [xs]
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

test('united carrier: the entry of the head\'s domain, and generations of two domains never compared', () => {
  const r = register({ 'r-a': [{ nonce: b64(9), generation: '9' }], 'r-c': [{ nonce: b64(1), generation: '1' }] })
  assert.deepEqual(unitedCarrierNonce(r, 'c', [T('a'), T('b'), T('c')], up), { nonce: b64(1), generation: '1' })
  assert.deepEqual(unitedCarrierNonce(r, 'a', [T('a'), T('b'), T('c')], up), { nonce: b64(9), generation: '9' })
})

test('united carrier: within the head\'s domain the canonical entry, as for one relationship', () => {
  const r = register({ 'r-c': [{ nonce: b64(7), generation: '2' }, { nonce: b64(3), generation: '2' }, { nonce: b64(1), generation: '1' }], 'r-a': [{ nonce: b64(0), generation: '5' }] })
  assert.deepEqual(unitedCarrierNonce(r, 'c', [T('a'), T('c')], up), canonicalCarrierNonce(r, 'r-c'))
  assert.deepEqual(unitedCarrierNonce(r, 'c', [T('a'), T('c')], up), { nonce: b64(3), generation: '2' })
})

test('united carrier: where the head\'s domain holds none, the domain of the highest-ranking tuple that holds one, in every order of the tuples', () => {
  const r = register({ 'r-a': [{ nonce: b64(4), generation: '3' }], 'r-b': [{ nonce: b64(5), generation: '1' }], 'r-z': [{ nonce: b64(6), generation: '8' }] })
  for (const tuples of permutations([T('a'), T('b'), T('c'), T('d')])) {
    // d leads and holds none, c holds none: b is the highest that does. r-z is no domain of this relationship
    assert.deepEqual(unitedCarrierNonce(r, 'd', tuples, up), { nonce: b64(5), generation: '1' })
    // the rank decides, not the names' order: turned round, a is the highest
    assert.deepEqual(unitedCarrierNonce(r, 'd', tuples, (x, y) => x < y), { nonce: b64(4), generation: '3' })
  }
})

test('united carrier: none where no domain of the relationship holds an entry, or the head is not one of its tuples', () => {
  const r = register({ 'r-z': [{ nonce: b64(6), generation: '8' }], 'r-a': [{ nonce: b64(4), generation: '1' }] })
  assert.equal(unitedCarrierNonce(r, 'c', [T('b'), T('c')], up), undefined)
  assert.equal(unitedCarrierNonce(r, 'z', [T('a'), T('b')], up), undefined)
  assert.equal(unitedCarrierNonce(r, 'a', [], up), undefined)
  // a domain named like something every object inherits holds nothing
  assert.equal(unitedCarrierNonce(r, 'c', [{ name: 'c', domain: 'constructor' }], up), undefined)
})

test('united carrier: two tuples of a chain of the earlier version, one entry each: the head\'s, not the smaller nonce of the two', () => {
  // read as one domain (the chain's, as the inventory's transition has it) the smaller nonce would stand; each
  // tuple keeps the domain it opened as, so the entries are never compared and the head's stands
  const r = register({ 'r-a': [{ nonce: b64(1), generation: '1' }], 'r-b': [{ nonce: b64(2), generation: '1' }] })
  assert.deepEqual(unitedCarrierNonce(r, 'b', [T('a'), T('b')], up), { nonce: b64(2), generation: '1' })
})
