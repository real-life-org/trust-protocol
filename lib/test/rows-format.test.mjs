// rows-format: the private test format of a holder state in a RecordStore
// (src/rows-format.ts): the canonical chunking as a class, the strict head
// parser over broken heads, and loading against prepared stocks on the
// reference store (paging, restarts after a foreign commit, the bound,
// every kind of damage, refused legacy and moving stocks, the store's own
// errors) and the lock against the library's codec.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { InMemoryRecordStore } from '../dist/testing.js'
import { RecordStoreError } from '../dist/index.js'
import { CODEC, StateCodecError, decodeState, emptyState, encodeState } from '../dist/internal.js'
import { jcs } from '../dist/core.js'
import {
  CHUNK_BYTES, LOAD_RESTARTS, ROWS_LOCK, chunkKey, chunksOf, cutByBytes, headOf, joinChunks, loadRows, parseHead,
} from '../dist/rows-format.js'
import { chunkRows, padded, rewrite, seedRows } from './rows-fixture.mjs'

const T = { timeout: 60_000 }
const bytes = (s) => Buffer.byteLength(s, 'utf8')
const hex = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex')

/** Every property of a chunking, judged independently of the cut code. */
function holds (text, chunks, label) {
  assert.ok(joinChunks(chunks) === text, `${label}: join gives the text`)
  assert.equal(chunks.length === 0, text === '', `${label}: no chunk only for ''`)
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]
    assert.ok(c.length > 0, `${label}: chunk ${i} non-empty`)
    assert.ok(c.isWellFormed(), `${label}: chunk ${i} well-formed`)
    assert.ok(bytes(c) <= CHUNK_BYTES, `${label}: chunk ${i} within the limit`)
    if (i < chunks.length - 1) {
      const next = String.fromCodePoint(chunks[i + 1].codePointAt(0))
      assert.ok(bytes(c) + bytes(next) > CHUNK_BYTES, `${label}: chunk ${i} is full`)
    }
  }
  const again = chunksOf(joinChunks(chunks))
  assert.equal(again.length, chunks.length, `${label}: re-chunking gives as many chunks`)
  for (let i = 0; i < again.length; i++) assert.ok(again[i] === chunks[i], `${label}: re-chunking gives chunk ${i}`)
}

// ── chunks ──────────────────────────────────────────────────────────────

test('chunks: lengths around the limit, in bytes, for 1-, 2-, 3- and 4-byte characters', T, () => {
  for (const [ch, w] of [['a', 1], ['é', 2], ['€', 3], ['😀', 4]]) {
    const at = Math.floor(CHUNK_BYTES / w)
    for (const n of [at - 1, at, at + 1]) {
      const text = ch.repeat(n)
      const chunks = chunksOf(text)
      holds(text, chunks, `${n} × ${ch}`)
      const fit = n * w <= CHUNK_BYTES
      assert.equal(chunks.length, fit ? 1 : 2, `${n} × ${ch}`)
      if (!fit) assert.equal(bytes(chunks[0]), at * w)
    }
  }
  assert.deepEqual(chunksOf(''), [])
  assert.deepEqual(chunksOf('{}'), ['{}'])
})

test('chunks: a 4-byte character at every position around a cut is never split', T, () => {
  for (let k = CHUNK_BYTES - 6; k <= CHUNK_BYTES + 2; k++) {
    const text = 'a'.repeat(k) + '😀' + 'b'.repeat(10)
    const chunks = chunksOf(text)
    holds(text, chunks, `k=${k}`)
    let at = 0
    for (const c of chunks) { at += c.length; assert.notEqual(at, k + 1, `k=${k}: no cut between the two halves of the pair`) }
    assert.equal(chunks[0].includes('😀'), k + 4 <= CHUNK_BYTES, `k=${k}: the pair in the first chunk exactly when it fits`)
  }
})

test('chunks: generated texts of mixed widths, grown and shrunk, keep every property', T, () => {
  let seed = 12345
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const alphabet = ['a', 'Z', '"', 'é', 'ß', '€', '中', '😀', '𝄞', '\u0000', '\u007f', 'ࠀ', '￿']
  for (let t = 0; t < 24; t++) {
    const parts = []
    const n = rnd(200_000) + 1
    for (let i = 0; i < n; i++) parts.push(alphabet[rnd(alphabet.length)])
    const text = parts.join('')
    holds(text, chunksOf(text), `text ${t}`)
    holds('€' + text, chunksOf('€' + text), `text ${t} grown`)
    const cut = String.fromCodePoint(text.codePointAt(0)).length
    holds(text.slice(cut), chunksOf(text.slice(cut)), `text ${t} shrunk`)
  }
})

test('chunks: a lone surrogate is refused (canonical text never holds one); chunk keys', () => {
  assert.throws(() => chunksOf('a\ud800b'), TypeError)
  assert.throws(() => chunksOf('\udc00'), TypeError)
  assert.equal(chunkKey(1, 0), 's/1/c/000000')
  assert.equal(chunkKey(1, 999_999), 's/1/c/999999')
  assert.equal(chunkKey(12, 42), 's/12/c/000042')
  for (const [r, i] of [[1, 1_000_000], [1, -1], [1, 1.5], [0, 0], [-1, 0], [1.5, 0]]) assert.throws(() => chunkKey(r, i), RangeError, `${r}/${i}`)
})

// ── head ────────────────────────────────────────────────────────────────

const goodHead = { format: 'test-chunks-1', mode: 'single', rev: { s: 1 }, codec: CODEC, commitSeq: '3', chunks: 1, digest: 'a'.repeat(64), attempts: [] }

test('head: round trip; the head is canonical JSON with the digest over the UTF-8 of the text', async () => {
  const text = jcs(padded(400_000, '12'))
  const h = await headOf(text, 15, '12', ['x1', 'y.2'])
  assert.equal(h, jcs({ format: 'test-chunks-1', mode: 'single', rev: { s: 1 }, codec: 15, commitSeq: '12', chunks: 3, digest: hex(text), attempts: ['x1', 'y.2'] }))
  const p = parseHead(h)
  assert.equal(p.ok, true)
  assert.deepEqual({ ...p.head, rev: { ...p.head.rev }, attempts: [...p.head.attempts] }, JSON.parse(h))
  assert.equal(JSON.parse(await headOf('é😀', 1, '0', [])).digest, hex('é😀'))
  await assert.rejects(headOf('{}', 1, '01', []), TypeError) // a head its own parser refuses is never built
  await assert.rejects(headOf('{}', 1, '1', ['a', 'a']), TypeError)
})

test('head: the strict parser never throws and tells unknown from malformed', () => {
  const j = (over, drop) => { const h = { ...goodHead, ...over }; if (drop) delete h[drop]; return jcs(h) }
  const malformed = [
    ...Object.keys(goodHead).filter((k) => k !== 'format' && k !== 'mode').map((k) => [`no ${k}`, j({}, k)]),
    ['no format', j({}, 'format')], ['no mode', j({}, 'mode')],
    ['extra member', j({ extra: 1 })],
    ['format a number', j({ format: 1 })], ['mode null', j({ mode: null })],
    ['rev a number', j({ rev: 1 })], ['rev.s 0', j({ rev: { s: 0 } })], ['rev.s negative', j({ rev: { s: -1 } })],
    ['rev.s fraction', j({ rev: { s: 1.5 } })], ['rev extra', j({ rev: { s: 1, t: 2 } })], ['rev.s text', j({ rev: { s: '1' } })],
    ['codec negative', j({ codec: -1 })], ['codec fraction', j({ codec: 1.5 })], ['codec text', j({ codec: '15' })], ['codec unsafe', j({ codec: 2 ** 53 })],
    ['commitSeq number', j({ commitSeq: 3 })], ['commitSeq leading zero', j({ commitSeq: '03' })], ['commitSeq negative', j({ commitSeq: '-1' })],
    ['commitSeq 19 digits', j({ commitSeq: '1'.repeat(19) })],
    ['chunks negative', j({ chunks: -1 })], ['chunks fraction', j({ chunks: 0.5 })], ['chunks a million', j({ chunks: 1_000_000 })],
    ['digest uppercase', j({ digest: 'A'.repeat(64) })], ['digest short', j({ digest: 'a'.repeat(63) })], ['digest no hex', j({ digest: 'g'.repeat(64) })],
    ['attempts no list', j({ attempts: 'a' })], ['attempts duplicate', j({ attempts: ['a', 'a'] })],
    ['attempt with a slash', j({ attempts: ['a/b'] })], ['attempt empty', j({ attempts: [''] })], ['attempt a number', j({ attempts: [1] })],
    ['attempt too long', j({ attempts: ['a'.repeat(239)] })], ['attempt with a space', j({ attempts: ['a b'] })],
    ['not canonical', JSON.stringify(goodHead)], ['not canonical, spaced', ' ' + j({})],
    ['not JSON', '{'], ['empty', ''], ['an array', '[]'], ['null', 'null'], ['a number', '1'], ['a text', '"x"'],
    ['huge', '{"a":"' + 'x'.repeat(300_000) + '"}'], ['huge, unclosed', '['.repeat(200_000)],
    ['lone surrogate', '{"format":"\ud800"}'], ['infinity', j({}).replace(`"codec":${CODEC}`, '"codec":1e400')],
    ['__proto__ member', j({}).replace('{', '{"__proto__":1,')],
  ]
  for (const [label, text] of malformed) {
    let r
    assert.doesNotThrow(() => { r = parseHead(text) }, label)
    assert.equal(r.ok, false, label)
    assert.equal(r.kind, 'malformed', `${label}: ${r.why}`)
  }
  for (const x of [undefined, null, 1, {}, [], Symbol('s'), new Proxy({}, { get () { throw new Error('trap') } })]) {
    const r = parseHead(x)
    assert.equal(r.ok, false); assert.equal(r.kind, 'malformed')
  }
  for (const [label, text] of [
    ['format 1', j({ format: 'test-chunks-2' })], ['mode split', j({ mode: 'split' })],
    ['unknown format with other members', jcs({ format: 'collections-1', mode: 'single', tree: {} })],
    ['unknown mode with other members', jcs({ format: 'test-chunks-1', mode: 'split', rev: { s: 1, l: 2 } })],
  ]) {
    const r = parseHead(text)
    assert.equal(r.ok, false, label)
    assert.equal(r.kind, 'unknown', `${label}: ${r.why}`)
  }
  assert.equal(parseHead(j({})).ok, true)
  assert.equal(parseHead(j({ attempts: ['A-z_0.9', 'b'] })).ok, true)
})

// ── loading ─────────────────────────────────────────────────────────────

/** A store that counts every call before handing it on. */
function counting (inner, before = {}) {
  const calls = []
  const wrap = (name) => async (...args) => { calls.push(name); if (before[name]) await before[name](); return inner[name](...args) }
  return { calls, store: { readHead: wrap('readHead'), get: wrap('get'), scan: wrap('scan'), commit: wrap('commit') } }
}

const loadedOk = (r, text) => {
  assert.equal(r.kind, 'loaded', r.why)
  assert.ok(r.text === text, 'the text loaded')
  assert.equal(r.chunks.length, chunksOf(text).length)
}

test('load: an empty store; a real state of one chunk, decoded by the caller', T, async () => {
  const s = new InMemoryRecordStore()
  assert.deepEqual(await loadRows(s, null), { kind: 'empty' })
  const state = emptyState(CODEC)
  assert.ok(jcs(state) === encodeState(state), 'the fixture writes the canonical text of the codec')
  const seeded = await seedRows(s, state)
  const r = await loadRows(s, null)
  loadedOk(r, seeded.text)
  assert.equal(r.version, seeded.version)
  assert.equal(r.chunks.length, 1)
  assert.equal(r.head.commitSeq, '0')
  assert.ok(jcs(decodeState(r.raw)) === seeded.text)
})

test('load: 1, 2 and 3 pages, exact page boundaries, several chunks', T, async () => {
  for (const [size, chunks] of [[100_000, 1], [300_000, 2], [500_000, 3], [700_000, 4]]) {
    const s = new InMemoryRecordStore()
    const seeded = await seedRows(s, padded(size))
    assert.equal(seeded.chunks.length, chunks)
    for (const pageSize of [1, 2, 3, 500]) {
      const { calls, store } = counting(s)
      const r = await loadRows(store, null, { pageSize })
      loadedOk(r, seeded.text)
      const pages = calls.filter((c) => c === 'scan').length
      // a full last page says `more` only when a row follows: an exact boundary needs no extra page
      assert.equal(pages, Math.max(1, Math.ceil(chunks / pageSize)), `${chunks} chunks, pages of ${pageSize}`)
    }
  }
  await assert.rejects(loadRows(new InMemoryRecordStore(), null, { pageSize: 0 }), TypeError)
  await assert.rejects(loadRows(new InMemoryRecordStore(), null, { pageSize: 501 }), TypeError)
})

test('load: the known token is a hit and nothing but the head is read', T, async () => {
  const s = new InMemoryRecordStore()
  const seeded = await seedRows(s, padded(300_000))
  const { calls, store } = counting(s)
  assert.deepEqual(await loadRows(store, seeded.version), { kind: 'hit', version: seeded.version })
  assert.deepEqual(calls, ['readHead'])
  const other = counting(s)
  loadedOk(await loadRows(other.store, 'r999'), seeded.text)
  assert.ok(other.calls.includes('scan'))
})

test('load: a foreign commit between pages starts the load again; it returns the new stock', T, async () => {
  for (const before of [1, 2]) { // the second page, and the last page
    const s = new InMemoryRecordStore()
    const b = s.connect()
    const seeded = await seedRows(s, padded(500_000))
    const next = await seedText(padded(500_000, '8'))
    const top = await b.readHead()
    const holds = [s.hold('read'), s.hold('read'), s.hold('read'), s.hold('read')] // readHead, pages 1 to 3
    const loading = loadRows(s, null, { pageSize: 1 })
    for (let i = 0; i < 1 + before; i++) { await holds[i].reached; holds[i].release() }
    await holds[1 + before].reached
    const w = await b.commit(top.version, { kind: 'write', head: next.head, put: chunkRows(next.chunks) })
    assert.equal(w.ok, true)
    holds[1 + before].release()
    for (const h of holds) h.release()
    const r = await loading
    loadedOk(r, next.text)
    assert.equal(r.version, w.version)
    assert.equal(r.head.commitSeq, '8')
    assert.notEqual(r.version, seeded.version)
  }
})

/** The rows and head of a text, without a store. */
async function seedText (state, attempts = []) {
  const text = jcs(state)
  return { text, chunks: chunksOf(text), head: await headOf(text, state.codec, state.commitSeq, attempts) }
}

test(`load: a writer that keeps writing ends busy after ${LOAD_RESTARTS} restarts, never loops`, T, async () => {
  const s = new InMemoryRecordStore()
  const b = s.connect()
  await seedRows(s, padded(300_000))
  let n = 0
  const { calls, store } = counting(s, { scan: async () => { await rewrite(b, { put: [{ key: 'z/0', value: String(++n) }] }) } })
  assert.deepEqual(await loadRows(store, null), { kind: 'busy', attempts: LOAD_RESTARTS + 1 })
  assert.equal(calls.filter((c) => c === 'readHead').length, LOAD_RESTARTS + 1)
  assert.equal(calls.filter((c) => c === 'scan').length, LOAD_RESTARTS + 1)
  // a writer that stops before the bound: the load ends with the stock
  let m = 0
  const few = counting(s, { scan: async () => { if (m++ < LOAD_RESTARTS) await rewrite(b, { put: [{ key: 'z/0', value: `m${m}` }] }) } })
  assert.equal((await loadRows(few.store, null)).kind, 'loaded')
})

// ── damage ──────────────────────────────────────────────────────────────

/** A stock of three chunks, a second connection, and the load's answer after `spoil` changed it. */
async function damagedBy (spoil, { size = 500_000 } = {}) {
  const s = new InMemoryRecordStore()
  const b = s.connect()
  const seeded = await seedRows(s, padded(size))
  await spoil(b, seeded)
  const { calls, store } = counting(s)
  const r = await loadRows(store, null, { pageSize: 2 })
  assert.equal(calls.includes('get'), false)
  return r
}

test('load: every kind of damage ends damaged with a reason naming it, and nothing is decoded', T, async () => {
  const head = (over) => async (seeded) => jcs({ ...JSON.parse(seeded.head), ...over })
  const cases = [
    ['a missing chunk in the middle', (b) => rewrite(b, { del: [chunkKey(1, 1)] }), /s\/1\/c\/000002 stands where s\/1\/c\/000001/],
    ['a missing last chunk', (b) => rewrite(b, { del: [chunkKey(1, 2)] }), /chunk s\/1\/c\/000002 is missing/],
    ['an extra chunk beyond the count', (b) => rewrite(b, { put: [{ key: chunkKey(1, 3), value: 'x' }] }), /beyond the 3 chunks/],
    ['an extra row inside the range with another key shape', (b) => rewrite(b, { put: [{ key: 's/1/c/00000', value: 'x' }] }), /s\/1\/c\/00000 stands where s\/1\/c\/000000/],
    ['a row of another shape after the last chunk', (b) => rewrite(b, { put: [{ key: 's/1/c/000002x', value: 'x' }] }), /s\/1\/c\/000002x stands where s\/1\/c\/000002|beyond/],
    ['the same text under shifted keys', (b, sd) => rewrite(b, { del: [chunkKey(1, 0)], put: chunkRows(sd.chunks, 1) }), /s\/1\/c\/000001 stands where s\/1\/c\/000000/],
    ['the same text re-cut, digest right, count adjusted', async (b, sd) => {
      const t = sd.text
      const recut = [t.slice(0, 1000), t.slice(1000, 1000 + CHUNK_BYTES), t.slice(1000 + CHUNK_BYTES, 1000 + 2 * CHUNK_BYTES), t.slice(1000 + 2 * CHUNK_BYTES)]
      assert.ok(joinChunks(recut) === t)
      return rewrite(b, { head: await head({ chunks: 4 })(sd), put: chunkRows(recut) })
    }, /not cut by the cut rule/],
    ['two chunks swapped', (b, sd) => rewrite(b, { put: [{ key: chunkKey(1, 0), value: sd.chunks[1] }, { key: chunkKey(1, 1), value: sd.chunks[0] }] }), /digest/],
    ['an old valid chunk of an earlier commit', async (b, sd) => {
      const newer = await seedText({ ...padded(500_000), pad: 'y' + padded(500_000).pad.slice(1) })
      await rewrite(b, { head: newer.head, put: chunkRows(newer.chunks) })
      return rewrite(b, { put: [{ key: chunkKey(1, 0), value: sd.chunks[0] }] })
    }, /digest/],
    ['a wrong digest', async (b, sd) => rewrite(b, { head: await head({ digest: 'f'.repeat(64) })(sd) }), /digest/],
    ['a count one too small', async (b, sd) => rewrite(b, { head: await head({ chunks: 2 })(sd) }), /beyond the 2 chunks/],
    ['a count one too large', async (b, sd) => rewrite(b, { head: await head({ chunks: 4 })(sd) }), /s\/1\/c\/000003 is missing/],
    ['a head whose commitSeq differs from the content', async (b, sd) => rewrite(b, { head: await head({ commitSeq: '8' })(sd) }), /commitSeq "7" differs from the head's 8/],
    ['a head whose codec differs from the content', async (b, sd) => rewrite(b, { head: await head({ codec: 14 })(sd) }), /codec 15 differs from the head's 14/],
    ['content without commitSeq', async (b) => { const x = await seedText({ codec: 15, commitSeq: '7' }); const t = jcs({ codec: 15 }); return rewrite(b, { head: jcs({ ...JSON.parse(x.head), digest: hex(t) }), put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /commitSeq undefined differs/],
    ['chunks that are no JSON once joined', async (b) => { const t = '{"codec":15,'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows([t]), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /no JSON/],
    ['content that is a list', async (b) => { const t = '[15]'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows([t]), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /no object/],
    ['an empty chunk', (b) => rewrite(b, { put: [{ key: chunkKey(1, 1), value: '' }] }), /chunk s\/1\/c\/000001 is empty/],
    // review 387: a text that parses to the right content and is not its canonical form, each with its own
    // correct digest, count and cut
    ['content with a leading space', async (b) => { const t = ' ' + jcs({ codec: 15, commitSeq: '7' }); const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /not the canonical form/],
    ['content with a trailing line feed', async (b) => { const t = jcs({ codec: 15, commitSeq: '7' }) + '\n'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /not the canonical form/],
    ['content with a member twice, the first another value', async (b) => { const t = '{"codec":0,"codec":15,"commitSeq":"7"}'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /not the canonical form/],
    ['content with its members in another order', async (b) => { const t = '{"commitSeq":"7","codec":15}'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /not the canonical form/],
    ['content with a number written another way', async (b) => { const t = '{"codec":15.0,"commitSeq":"7"}'; const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) }, /not the canonical form/],
    ['an empty range under a head that counts no chunk', async (b) => { const h = await headOf('', 15, '7', []); return rewrite(b, { head: h, del: [0, 1, 2].map((i) => chunkKey(1, i)) }) }, /no JSON/],
  ]
  for (const [label, spoil, why] of cases) {
    const r = await damagedBy(spoil)
    assert.equal(r.kind, 'damaged', `${label}: ${r.kind} ${r.why ?? ''}`)
    assert.match(r.why, why, label)
    assert.equal('raw' in r, false, label)
  }
})

test('load: the canonical form of the same small content loads (the control of the non-canonical cases)', T, async () => {
  const r = await damagedBy(async (b) => { const t = jcs({ codec: 15, commitSeq: '7' }); const h = await headOf(t, 15, '7', []); return rewrite(b, { head: h, put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] }) })
  assert.equal(r.kind, 'loaded', r.why)
  assert.deepEqual(r.raw, { codec: 15, commitSeq: '7' })
})

test('load: a chunk over the size of a chunk, though within the size of a value, is damage', T, async () => {
  const r = await damagedBy(async (b, sd) => {
    const big = sd.chunks[0] + 'x'.repeat(1000)
    const t = big + sd.chunks[1] + sd.chunks[2]
    return rewrite(b, { head: jcs({ ...JSON.parse(sd.head), digest: hex(t) }), put: [{ key: chunkKey(1, 0), value: big }] })
  })
  assert.equal(r.kind, 'damaged'); assert.match(r.why, /within 196608 bytes/)
})

test('load: a head of an unknown format or mode, or a malformed head, is refused', T, async () => {
  for (const [over, reason] of [[{ format: 'test-chunks-2' }, 'unknown'], [{ mode: 'split' }, 'unknown'], [{ chunks: -1 }, 'malformed']]) {
    const r = await damagedBy(async (b, sd) => rewrite(b, { head: jcs({ ...JSON.parse(sd.head), ...over }) }))
    assert.equal(r.kind, 'refused'); assert.equal(r.reason, reason, r.why)
  }
  const r = await damagedBy(async (b) => rewrite(b, { head: 'not json' }))
  assert.equal(r.kind, 'refused'); assert.equal(r.reason, 'malformed')
})

// ── stocks the format does not read; the store's own errors ─────────────

async function everything (conn) {
  const top = await conn.readHead()
  const rows = []
  let after
  for (;;) {
    const p = await conn.scan(after === undefined ? { from: '-', limit: 500 } : { from: '-', after, limit: 500 })
    rows.push(...p.rows)
    if (!p.more) break
    after = p.rows[p.rows.length - 1].key
  }
  return { kind: top.kind, version: top.version, progress: top.progress, state: jcs(top.state ?? null), rows: jcs(rows) }
}

test('load: legacy and moving stocks are refused without any mutation', T, async () => {
  const s = new InMemoryRecordStore()
  const b = s.connect()
  const old = s.oldPort()
  const c = await old.commit(null, emptyState(CODEC))
  assert.equal(c.ok, true)
  const before = await everything(b)
  assert.equal(before.kind, 'legacy')
  const r = await loadRows(s, null)
  assert.equal(r.kind, 'refused'); assert.equal(r.reason, 'legacy')
  assert.deepEqual(await everything(b), before)
  const st = await b.commit(before.version, { kind: 'stage', progress: 'p', put: [{ key: chunkKey(1, 0), value: '{}' }] })
  assert.equal(st.ok, true)
  const moving = await everything(b)
  assert.equal(moving.kind, 'moving')
  const { calls, store } = counting(s)
  const m = await loadRows(store, null)
  assert.equal(m.kind, 'refused'); assert.equal(m.reason, 'moving')
  assert.deepEqual(calls, ['readHead'])
  assert.deepEqual(await everything(b), moving)
  assert.equal(s.commitsBegun, 1)
})

test("load: the store's damaged is a result; a failed read is thrown as it is", T, async () => {
  const s = new InMemoryRecordStore()
  await seedRows(s, padded(300_000))
  s.failRead()
  await assert.rejects(loadRows(s, null), (e) => e instanceof RecordStoreError && e.code === 'failed')
  const { store } = counting(s, { scan: async () => s.failRead() })
  await assert.rejects(loadRows(store, null), (e) => e instanceof RecordStoreError && e.code === 'failed')
  assert.equal((await loadRows(s, null)).kind, 'loaded')
  s.damage('drop-lock')
  const r = await loadRows(s, null)
  assert.equal(r.kind, 'damaged')
  assert.ok(r.cause instanceof RecordStoreError && r.cause.code === 'damaged')
  // the store says damaged on a page, after a sound head
  const t = new InMemoryRecordStore()
  await seedRows(t, padded(300_000))
  const late = counting(t, { scan: async () => t.damage('drop-head') })
  const d = await loadRows(late.store, null)
  assert.equal(d.kind, 'damaged'); assert.equal(d.cause.code, 'damaged')
  // anything else a store throws is thrown on
  const odd = { readHead: async () => { throw new RecordStoreError('unknown') } }
  await assert.rejects(loadRows(odd, null), (e) => e.code === 'unknown')
})

// ── the lock ────────────────────────────────────────────────────────────

test('lock: refused as newer by the codec of this library; an older reader sees it through the old port', T, async () => {
  assert.equal(ROWS_LOCK, '{"codec":9007199254740991}')
  assert.ok(Number.isSafeInteger(JSON.parse(ROWS_LOCK).codec) && JSON.parse(ROWS_LOCK).codec > CODEC)
  assert.throws(() => decodeState(ROWS_LOCK), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.throws(() => decodeState(JSON.parse(ROWS_LOCK)), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  const s = new InMemoryRecordStore()
  await seedRows(s, emptyState(CODEC))
  const read = await s.oldPort().read()
  assert.equal(read.state, ROWS_LOCK)
  assert.notEqual(read.version, null)
})

test('a text short enough to need no count is cut as the count cuts it', () => {
  // the cut rule, written out: greedy by whole code points, each piece at most `limit` bytes
  const model = (text, limit) => {
    const out = []
    let piece = '', bytes = 0
    for (const cp of text) {
      const size = Buffer.byteLength(cp)
      if (bytes + size > limit) { out.push(piece); piece = ''; bytes = 0 }
      piece += cp
      bytes += size
    }
    if (piece !== '') out.push(piece)
    return out
  }
  const units = ['a', 'é', '€', '😀']
  for (const limit of [4, 5, 6, 11, 12, 13, 30]) {
    for (const u of units) {
      // lengths on both sides of limit / 3 units, where the shortcut ends
      for (let n = 0; n <= limit + 2; n++) {
        const text = u.repeat(n)
        assert.deepEqual(cutByBytes(text, limit), model(text, limit), `${JSON.stringify(u)} x ${n} at ${limit}`)
        const mixed = text + '€a😀'
        assert.deepEqual(cutByBytes(mixed, limit), model(mixed, limit), `${JSON.stringify(u)} x ${n} mixed at ${limit}`)
      }
    }
  }
  // exactly at the bound: limit / 3 units of three bytes fill one piece; one unit more is a second piece
  assert.deepEqual(cutByBytes('€'.repeat(4), 12), ['€'.repeat(4)])
  assert.deepEqual(cutByBytes('€'.repeat(5), 12), ['€'.repeat(4), '€'])
  // a short text that is not well-formed is refused as a long one is
  assert.throws(() => cutByBytes('\ud800', 12), TypeError)
  assert.throws(() => cutByBytes('', 3), RangeError)
})
