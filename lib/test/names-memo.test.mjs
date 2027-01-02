#!/usr/bin/env node
// What a reading of a kept probe found is kept for the process (NamesMemo): `keptNames` with it answers as
// without it, in every order of readings, and computes only what was not read before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keptNames, hitEntry, NamesMemo } from '../dist/continuity-mapping.js'
import { probeKeyOf, blindPrior } from '../dist/continuity.js'

const anchor = (i) => `did:key:z6Mk${String(i).padStart(6, '0')}`
const secret = (i) => { const b = new Uint8Array(32).fill(i + 1); b[0] = 7; return b }
/** a generator of numbers below n, the same for the same seed */
function random (seed) {
  let x = seed >>> 0 || 1
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
}
/** The probe a counterpart sends on tuple `t`: the anchors `named` blinded under the key of its direction, and
 *  fillers that blind nothing held. */
async function probeOn (t, named, fill = 3) {
  const k = await probeKeyOf(secret(t), anchor(1000 + t), anchor(2000 + t))
  const out = []
  for (const a of named) out.push(await blindPrior(k, a))
  for (let i = 0; i < fill; i++) out.push(await blindPrior(k, `filler-${t}-${i}`))
  return out.sort()
}
const at = (t) => ({ own: anchor(2000 + t), counterpart: anchor(1000 + t) })
/** a provider that counts */
function counting () {
  const S = globalThis.crypto.subtle, calls = { deriveBits: 0, sign: 0 }
  return { calls, subtle: { importKey: (...x) => S.importKey(...x), deriveBits: (...x) => { calls.deriveBits++; return S.deriveBits(...x) }, sign: (...x) => { calls.sign++; return S.sign(...x) } } }
}

test('with what was read before, a reading answers as without it: every order of readings', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const r = random(seed), memo = new NamesMemo()
    const N = 6 + r(6)
    // tuple t is held with the counterpart anchor 1000+t; its probe names some of the others
    const probes = []
    for (let t = 0; t < N; t++) probes.push(await probeOn(t, Array.from({ length: N }, (_, i) => i).filter((i) => i !== t && r(3) === 0).map((i) => anchor(1000 + i))))
    for (let step = 0; step < 60; step++) {
      const t = r(N)
      const held = Array.from({ length: N }, (_, i) => i).filter((i) => i !== t && r(4) !== 0).map((i) => ({ id: `t${i}`, counterpart: anchor(1000 + i) }))
      // now and then: the key of another tuple, the other direction, the probe of another tuple, a probe changed
      const kind = r(8)
      const shared = kind === 0 ? secret((t + 1) % N) : secret(t)
      const where = kind === 1 ? { own: at(t).counterpart, counterpart: at(t).own } : at(t)
      const blinded = kind === 2 ? probes[(t + 1) % N] : kind === 3 ? probes[t].slice(1) : probes[t]
      const plain = await keptNames(shared, where, held, blinded)
      assert.deepEqual(await keptNames(shared, where, held, blinded, undefined, memo), plain, `seed ${seed} step ${step} kind ${kind}`)
      if (kind > 3) for (const h of held) assert.equal(plain.includes(h.id), (await hitEntry(shared, where, h.counterpart, blinded)) !== null)
    }
  }
})

test('a reading computes only what was not read before', async () => {
  const N = 12, memo = new NamesMemo()
  const held = Array.from({ length: N }, (_, i) => ({ id: `t${i + 1}`, counterpart: anchor(1001 + i) }))
  const probe = await probeOn(0, [anchor(1003), anchor(1007), anchor(1013)])
  const first = counting()
  assert.deepEqual(await keptNames(secret(0), at(0), held, probe, first.subtle, memo), ['t3', 't7'])
  assert.deepEqual(first.calls, { deriveBits: 1, sign: 1 + N }, 'the first reading: the probe once, then every tuple')
  const again = counting()
  assert.deepEqual(await keptNames(secret(0), at(0), held, probe, again.subtle, memo), ['t3', 't7'])
  assert.deepEqual(again.calls, { deriveBits: 1, sign: 1 }, 'the same again: the probe once, no tuple')
  const more = counting(), wider = [...held, { id: 't13', counterpart: anchor(1013) }, { id: 't14', counterpart: anchor(1014) }]
  assert.deepEqual(await keptNames(secret(0), at(0), wider, probe, more.subtle, memo), ['t13', 't3', 't7'])
  assert.deepEqual(more.calls, { deriveBits: 1, sign: 3 }, 'two tuples more: those two')
  const other = counting()
  assert.deepEqual(await keptNames(secret(0), at(0), wider, probe.slice(1), other.subtle, memo), (await keptNames(secret(0), at(0), wider, probe.slice(1))))
  assert.equal(other.calls.sign, 1 + wider.length, 'another probe under the same key is another reading')
  const none = counting()
  assert.deepEqual(await keptNames(secret(0), at(0), wider, probe, none.subtle), ['t13', 't3', 't7'])
  assert.deepEqual(none.calls, { deriveBits: 1, sign: wider.length }, 'without it: as before, one MAC per tuple')
})

test('what was read before: answers as set, unknown where not set, and past its bounds it forgets all', () => {
  const m = new NamesMemo(), r = random(5), said = new Map()
  for (let i = 0; i < 20_000; i++) {
    const reading = `r${r(40)}`, a = anchor(r(3000)), hit = r(2) === 0
    m.set(reading, a, hit); said.set(`${reading}|${a}`, hit)
    const probe = `r${r(40)}|${anchor(r(3000))}`, [pr, pa] = probe.split('|')
    assert.equal(m.get(pr, pa), said.get(probe))
  }
  // more anchors than it holds: nothing wrong is answered, earlier answers are unknown again
  for (let i = 0; i < (1 << 14) + 10; i++) m.set('wide', anchor(10_000 + i), i % 2 === 0)
  assert.equal(m.get('r1', [...said.keys()].find((k) => k.startsWith('r1|')).split('|')[1]), undefined)
  assert.equal(m.get('wide', anchor(10_000 + (1 << 14) + 9)), false)
  assert.equal(m.get('wide', anchor(10_000 + (1 << 14) + 8)), true)
  // more readings than it holds
  for (let i = 0; i < (1 << 12) + 2; i++) m.set(`many${i}`, anchor(1), true)
  assert.equal(m.get('wide', anchor(10_000 + (1 << 14) + 8)), undefined)
  assert.equal(m.get(`many${(1 << 12) + 1}`, anchor(1)), true)
  assert.equal(m.get(`many${(1 << 12) + 1}`, anchor(2)), undefined)
})
