#!/usr/bin/env node
// A star is blinded under one key: the key is imported once for the whole star, not once per anchor, and the
// values are those `blindAnchor` gives.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildStarChunks, blindAnchor, starChunkMacOk, STAR_STEP } from '../dist/star.js'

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
