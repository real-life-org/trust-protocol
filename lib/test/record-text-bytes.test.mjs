// recordTextBytes: the same count as unit by unit for every string, well-formed or not, with `encodeInto` and on a
// host without it; and that a commit's size is the sum of its texts, each counted once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordCommitMeasure, recordTextBytes } from '../dist/record-store.js'
import { plainTextBytes } from './text-bytes.mjs'

const UNITS = { ascii: ['a', '\0', '\x7f'], two: ['\x80', 'é', '\u07ff'], three: ['\u0800', '€', '\ud7ff', '\ue000', '\uffff'], four: ['😀', '\u{10000}', '\u{10ffff}'], high: ['\ud800', '\udbff'], low: ['\udc00', '\udfff'] }
const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }

/** the strings: every sequence of up to three units, seeded mixes, and long ones around the size of the encoder's buffer */
function * strings () {
  const all = Object.values(UNITS).flat()
  yield ''
  for (const a of all) { yield a; for (const b of all) { yield a + b; for (const c of all) yield a + b + c } }
  const R = seeded(7), pick = (l) => l[Math.floor(R() * l.length)]
  for (let i = 0; i < 2000; i++) {
    const kinds = Object.values(UNITS).filter(() => R() < 0.5)
    if (kinds.length) yield Array.from({ length: Math.floor(R() * 60) }, () => pick(pick(kinds))).join('')
  }
  const K = 64 * 1024
  for (const u of ['a', 'é', '€', '😀']) {
    for (const bytes of [K - 1, K, K + 1, 2 * K, 256 * 1024]) {
      for (let shift = 0; shift < 4; shift++) {
        const body = 'a'.repeat(shift) + u.repeat(Math.ceil(bytes / Buffer.byteLength(u)))
        yield body
        for (const lone of ['\ud800', '\udc00']) { yield lone + body; yield body + lone; yield body.slice(0, body.length >> 1) + lone + body.slice(body.length >> 1) }
      }
    }
  }
}

function holds (count) {
  let wellFormed = 0, illFormed = 0
  for (const s of strings()) {
    if (count(s) !== plainTextBytes(s)) assert.fail(`${JSON.stringify(s.slice(0, 40))} (${s.length} units): ${count(s)}, plainly ${plainTextBytes(s)}`)
    if (s.isWellFormed()) { wellFormed++; if (count(s) !== Buffer.byteLength(s)) assert.fail(`not the UTF-8 length of ${s.length} units`) } else illFormed++
  }
  assert.ok(wellFormed > 1500 && illFormed > 1500, `${wellFormed} well-formed, ${illFormed} not`)
}

test('recordTextBytes: the plain count for every string, lone surrogates included; the UTF-8 length of a well-formed one', () => {
  holds(recordTextBytes)
  // where an encoder would answer otherwise
  assert.deepEqual(['\ud800', '\ud800a', 'a\ud800\ud800', '\udc00'].map(recordTextBytes), [4, 4, 5, 3])
  assert.deepEqual(['\ud800', '\ud800a', 'a\ud800\ud800', '\udc00'].map((s) => Buffer.byteLength(s)), [3, 4, 7, 3])
})

test('recordTextBytes on a host whose TextEncoder has no encodeInto: the same counts', async () => {
  const whole = globalThis.TextEncoder
  try {
    globalThis.TextEncoder = class { encode (s) { return new whole().encode(s) } }
    const { recordTextBytes: count } = await import('../dist/record-store.js?without-encode-into')
    assert.notEqual(count, recordTextBytes)
    holds(count)
  } finally { globalThis.TextEncoder = whole }
})

test('recordCommitMeasure: the bytes are those of every text and key of the request, for each kind', () => {
  const put = [{ key: 'p/1', value: 'é€😀' }, { key: 'p/2', value: '' }], add = [{ key: 'a/12', value: 'x'.repeat(70_000) + '€' }], del = ['d/123', 'd']
  const rows = [...put, ...add].reduce((n, r) => n + Buffer.byteLength(r.key) + Buffer.byteLength(r.value), 0), gone = 6
  for (const [change, bytes, count] of [
    [{ kind: 'write', head: 'h€', put, add, del }, 4 + rows + gone, 6],
    [{ kind: 'create', head: 'h', lock: 'lé', put, add }, 1 + 3 + rows, 5],
    [{ kind: 'stage', progress: 'p😀', put, add, del }, 5 + rows + gone, 6],
    [{ kind: 'discard', progress: 'pp', del }, 2 + gone, 3],
    [{ kind: 'discard', progress: null, del }, gone, 3],
    [{ kind: 'activate', head: 'h', lock: 'l', put, add, del }, 2 + rows + gone, 7],
  ]) {
    const m = recordCommitMeasure('t', change)
    assert.deepEqual([m.bytes, m.rows], [bytes, count], change.kind)
  }
})
