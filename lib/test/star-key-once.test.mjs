#!/usr/bin/env node
// A star and a probe are each blinded under one key: the key is imported once for the whole list, not once per anchor, and the
// values are those `blindAnchor` and `blindPrior` give.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildStarChunks, blindAnchor, starChunkMacOk, STAR_STEP } from '../dist/star.js'
import { buildProbeChunks, blindPrior, probeChunkMacOk, PROBE_CHUNK } from '../dist/continuity.js'

function counting () {
  const S = globalThis.crypto.subtle, calls = { importKey: 0, sign: 0 }
  return { calls, subtle: { importKey: (...x) => { calls.importKey++; return S.importKey(...x) }, sign: (...x) => { calls.sign++; return S.sign(...x) }, verify: (...x) => S.verify(...x) } }
}
const k = new Uint8Array(32).fill(9)
const anchors = (n) => Array.from({ length: n }, (_, i) => `did:key:z6Mk${String(i).padStart(5, '0')}`)
let pads = 0
const pad = () => { const b = new Uint8Array(32); new DataView(b.buffer).setUint32(0, ++pads); return b }

test('the chunks of a star: one import, one MAC per anchor and per chunk; the entries are blindAnchor of each anchor', async () => {
  for (const n of [1, 40, STAR_STEP, 1100]) {
    const c = counting(), list = anchors(n)
    const chunks = await buildStarChunks(k, 'salt', list, pad, c.subtle)
    assert.deepEqual(c.calls, { importKey: 1, sign: n + chunks.length }, `${n} anchors`)
    const all = new Set(chunks.flatMap((x) => x.body.blinded))
    for (const a of [list[0], list[n - 1], list[n >> 1]]) assert.ok(all.has(await blindAnchor(k, a)))
    for (const x of chunks) assert.equal(await starChunkMacOk(k, x), true)
  }
})

test('the chunks of a probe: one import, one MAC per prior anchor and per chunk; the entries are blindPrior of each anchor', async () => {
  for (const n of [1, 40, PROBE_CHUNK, 700]) {
    const c = counting(), list = anchors(n)
    const chunks = await buildProbeChunks(k, '7', list, pad, c.subtle)
    assert.deepEqual(c.calls, { importKey: 1, sign: n + chunks.length }, `${n} anchors`)
    const all = new Set(chunks.flatMap((x) => x.body.blinded))
    for (const a of [list[0], list[n - 1], list[n >> 1]]) assert.ok(all.has(await blindPrior(k, a)))
    for (const x of chunks) assert.equal(await probeChunkMacOk(k, x), true)
  }
})

// The list a caller hands over is read at the call: what the caller changes while the key is imported is not in
// the chunks (the import is the first await, the copy of the list comes before it).
for (const [name, build, blind] of [
  ['star', (list, s) => buildStarChunks(k, 'salt', list, pad, s), blindAnchor],
  ['probe', (list, s) => buildProbeChunks(k, '7', list, pad, s), blindPrior]
]) {
  test(`the chunks of a ${name} hold the anchors of the call, whatever the caller does to its list meanwhile`, async () => {
    const [A, B, C] = anchors(3)
    for (const change of [(l) => { l[0] = B }, (l) => { l.push(C) }, (l) => { l.length = 0 }]) {
      const list = [A]
      const pending = build(list, globalThis.crypto.subtle)
      change(list)
      const all = new Set((await pending).flatMap((x) => x.body.blinded))
      assert.equal(all.has(await blind(k, A)), true, 'the anchor of the call')
      assert.equal(all.has(await blind(k, B)), false, 'an anchor put in its place')
      assert.equal(all.has(await blind(k, C)), false, 'an anchor added')
    }
  })
}
