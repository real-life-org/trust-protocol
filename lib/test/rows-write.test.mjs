// rows-write: the write request of the private test format (src/rows-write.ts)
// on the reference store: the chunk diff as a class, the head and its attempt
// list, capacity apart from every other refusal and from a full disk, the
// append-only commit as one transaction under every abort, a conflict that
// leaves nothing of the attempt, and the attempt ids.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore, scriptedEntropy } from '../dist/testing.js'
import { RECORD_LIMITS, RecordStoreError, randomEntropy } from '../dist/index.js'
import { jcs } from '../dist/core.js'
import { CHUNK_BYTES, ROWS_LOCK, chunkKey, chunksOf, headOf, loadRows, parseHead } from '../dist/rows-format.js'
import {
  ATTEMPTS_MAX, attemptFree, attemptId, attemptKey, baseOf, prepareRowsWrite, writerMark, writerOf,
} from '../dist/rows-write.js'
import { chunkRows, padded, rewrite } from './rows-fixture.mjs'

const T = { timeout: 120_000 }
const enc = (state) => ({ text: jcs(state), decoded: () => state })

/** A stock of `state` whose head lists `attempts`, each with its row. */
async function seedWith (records, state, attempts = []) {
  const text = jcs(state)
  const head = await headOf(text, state.codec, state.commitSeq, attempts)
  const r = await records.commit(null, { kind: 'create', head, lock: ROWS_LOCK, put: chunkRows(chunksOf(text)), add: attempts.map((id) => ({ key: attemptKey(id), value: '' })) })
  assert.equal(r.ok, true)
  return r.version
}

async function loadBase (records) {
  const l = await loadRows(records, null)
  assert.equal(l.kind, 'loaded', l.why)
  return baseOf(l)
}

/** Every row of the stock, by key. */
async function allRows (conn) {
  const out = new Map()
  let after
  for (;;) {
    const p = await conn.scan(after === undefined ? { from: '-', limit: 500 } : { from: '-', after, limit: 500 })
    for (const r of p.rows) out.set(r.key, r.value)
    if (!p.more) return out
    after = p.rows[p.rows.length - 1].key
  }
}

/** A store that records the change of every commit before handing it on. */
function recording (inner) {
  const commits = []
  return {
    commits,
    store: {
      readHead: (...a) => inner.readHead(...a),
      get: (...a) => inner.get(...a),
      scan: (...a) => inner.scan(...a),
      commit: (expected, change) => { commits.push(structuredClone(change)); return inner.commit(expected, change) },
    },
  }
}

const W = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const prep = (records, base, state, over = {}) => prepareRowsWrite({
  records, base, encoded: enc(state), codec: state.codec, commitSeq: state.commitSeq, attempt: attemptId(W, 1), settled: [], ...over,
})

// ── the diff as a class ─────────────────────────────────────────────────

/** Pairs of states: before and after, named by where the text changes. */
function pairs () {
  const at = (s, i, c) => s.slice(0, i) + c + s.slice(i + 1)
  const base = padded(4 * CHUNK_BYTES + 5000)
  const p = base.pad
  return [
    ['identical', base, base],
    ['the first chunk', base, { ...base, pad: at(p, 10, 'y') }],
    ['a middle chunk', base, { ...base, pad: at(p, 2 * CHUNK_BYTES + 7, 'y') }],
    ['the last chunk', base, { ...base, pad: at(p, p.length - 3, 'y') }],
    ['the first and the last chunk', base, { ...base, pad: at(at(p, 10, 'y'), p.length - 3, 'y') }],
    ['growth by one chunk', base, { ...base, pad: p + 'z'.repeat(CHUNK_BYTES) }],
    ['shrinking by one chunk', base, { ...base, pad: p.slice(0, p.length - CHUNK_BYTES) }],
    ['shrinking by many chunks', base, { ...base, pad: p.slice(0, 100) }],
    ['a shift at the front (every chunk moves)', base, { ...base, pad: 'y' + p }],
    ['a four-byte character on a cut', base, { ...base, pad: at(p, CHUNK_BYTES - 30, '😀') }],
    ['from one chunk to five', padded(100), base],
  ]
}

test('write: the rows written are exactly the chunks that changed, and a fresh load returns the new text', T, async () => {
  for (const [label, before, after] of pairs()) {
    const s = new InMemoryRecordStore()
    await seedWith(s, before)
    const base = await loadBase(s)
    const { commits, store } = recording(s)
    const p = await prep(store, base, after)
    assert.equal(p.ok, true, label)
    const r = await p.call()
    assert.equal(r.ok, true, label)
    assert.equal(commits.length, 1)
    const was = chunksOf(jcs(before)), now = chunksOf(jcs(after))
    const changed = now.map((c, i) => (c !== was[i] ? chunkKey(1, i) : null)).filter((k) => k !== null)
    const gone = was.slice(now.length).map((_, i) => chunkKey(1, now.length + i))
    const c = commits[0]
    assert.deepEqual((c.put ?? []).map((x) => x.key), changed, `${label}: put`)
    assert.deepEqual(c.del, gone, `${label}: del`)
    assert.deepEqual(c.add, [{ key: attemptKey(attemptId(W, 1)), value: '' }], `${label}: add`)
    if (label === 'identical') assert.equal(c.put.length, 0)
    if (label === 'the first chunk') assert.deepEqual(changed, [chunkKey(1, 0)])
    if (label === 'a middle chunk') assert.deepEqual(changed, [chunkKey(1, 2)])
    if (label === 'the last chunk') assert.deepEqual(changed, [chunkKey(1, was.length - 1)])
    const l = await loadRows(s, null)
    assert.equal(l.kind, 'loaded', `${label}: ${l.why}`)
    assert.ok(l.text === jcs(after), `${label}: the text loaded`)
    assert.equal(l.version, r.version)
    // the base the write hands on is the stock just loaded
    const next = p.next(r.version)
    assert.equal(next.version, l.version)
    assert.equal(next.chunks.length, l.chunks.length)
    assert.ok(next.chunks.every((x, i) => x === l.chunks[i]), label)
    assert.equal(jcs({ ...next.head }), jcs({ ...l.head }))
  }
})

test('write: the head after the write; a second write on `next` needs no load', T, async () => {
  const s = new InMemoryRecordStore()
  const st = padded(300_000, '3')
  await seedWith(s, st)
  const base = await loadBase(s)
  const after = { ...padded(500_000, '4'), extra: 'é😀' }
  const p = await prep(s, base, after)
  const r = await p.call()
  const top = await s.readHead()
  const h = parseHead(top.head)
  assert.equal(h.ok, true)
  assert.equal(h.head.commitSeq, '4')
  assert.equal(h.head.codec, 15)
  assert.equal(h.head.chunks, chunksOf(jcs(after)).length)
  assert.deepEqual([...h.head.attempts], [attemptId(W, 1)])
  assert.equal(top.head, await headOf(jcs(after), 15, '4', [attemptId(W, 1)]))
  assert.deepEqual(p.proof, { attempt: attemptId(W, 1), commitSeq: '4', base: base.version })
  // on the handed-on base, with the own previous attempt settled
  const q = await prep(s, p.next(r.version), padded(500_000, '5'), { attempt: attemptId(W, 2), settled: [attemptId(W, 1)] })
  assert.equal((await q.call()).ok, true)
  const rows = await allRows(s)
  assert.equal(rows.has(attemptKey(attemptId(W, 1))), false)
  assert.equal(rows.has(attemptKey(attemptId(W, 2))), true)
  assert.equal((await loadRows(s, null)).text, jcs(padded(500_000, '5')))
})

// ── attempts carried and removed ────────────────────────────────────────

const subsets = (xs) => xs.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]])

test('write: attempts: base list × settled × foreign ids — settled go with their rows, the rest is carried', T, async () => {
  const own = [attemptId(W, 1), attemptId(W, 2)]
  const foreign = [attemptId('bbbb', 7), attemptId('cccc', 0)]
  let cases = 0
  for (const listed of subsets([...own, ...foreign])) {
    for (const settled of subsets(listed.filter((id) => own.includes(id)))) {
      const s = new InMemoryRecordStore()
      const st = padded(1000)
      await seedWith(s, st, listed)
      const base = await loadBase(s)
      const { commits, store } = recording(s)
      const fresh = attemptId(W, 3)
      const p = await prep(store, base, st, { attempt: fresh, settled })
      assert.equal((await p.call()).ok, true)
      const want = [...listed.filter((id) => !settled.includes(id)), fresh]
      const h = parseHead((await s.readHead()).head).head
      assert.deepEqual([...h.attempts], want, `listed ${listed} settled ${settled}`)
      assert.deepEqual(commits[0].del, settled.map(attemptKey))
      const rows = await allRows(s)
      for (const id of [...own, ...foreign, fresh]) assert.equal(rows.has(attemptKey(id)), want.includes(id), `row of ${id}`)
      cases++
    }
  }
  assert.ok(cases > 30)
})

test('write: refusals of the caller: a listed attempt id, a settled id not listed, twice, a bad id', T, async () => {
  const s = new InMemoryRecordStore()
  const st = padded(1000)
  await seedWith(s, st, [attemptId(W, 1)])
  const base = await loadBase(s)
  assert.equal(attemptFree(base, attemptId(W, 1)), false)
  assert.equal(attemptFree(base, attemptId(W, 2)), true)
  for (const over of [
    { attempt: attemptId(W, 1) },
    { attempt: attemptId(W, 2), settled: [attemptId(W, 9)] },
    { attempt: attemptId(W, 2), settled: [attemptId(W, 2)] },
    { attempt: attemptId(W, 2), settled: [attemptId(W, 1), attemptId(W, 1)] },
    { attempt: 'a/b' }, { attempt: '' }, { attempt: 7 },
  ]) await assert.rejects(prep(s, base, st, over), TypeError, JSON.stringify(over))
  assert.equal(s.commitsBegun, 1)
})

test(`write: the list is bounded at ${ATTEMPTS_MAX}; nothing is displaced for room`, T, async () => {
  const s = new InMemoryRecordStore()
  const st = padded(1000)
  const listed = Array.from({ length: ATTEMPTS_MAX - 1 }, (_, i) => attemptId('ffff', i))
  await seedWith(s, st, listed)
  const base = await loadBase(s)
  const ok = await prep(s, base, st)
  assert.equal(ok.ok, true)
  const s2 = new InMemoryRecordStore()
  await seedWith(s2, st, [...listed, attemptId('ffff', 999)])
  const full = await prep(s2, await loadBase(s2), st)
  assert.deepEqual(full, { ok: false, reason: 'attempts', listed: ATTEMPTS_MAX + 1 })
  assert.equal(s2.commitsBegun, 1)
})

// ── capacity ────────────────────────────────────────────────────────────

const filler = (n, bytes) => {
  const rows = []
  let left = bytes, i = 0
  while (left > 0) {
    const key = `l/f${String(i++).padStart(4, '0')}`
    const v = Math.min(left - key.length, RECORD_LIMITS.valueBytes)
    assert.ok(v >= 0)
    rows.push({ key, value: 'v'.repeat(v) })
    left -= key.length + v
  }
  assert.ok(rows.length <= n)
  return rows
}

test('capacity: exactly the limit in bytes and in rows passes; one byte or one row over is refused without an adapter call', T, async () => {
  const st = padded(1000)
  const fresh = async () => { const s = new InMemoryRecordStore(); await seedWith(s, st); return { s, base: await loadBase(s) } }
  // bytes
  {
    const { s, base } = await fresh()
    const probe = await prep(s, base, st)
    const room = RECORD_LIMITS.commitBytes - probe.bytes
    const exact = await prep(s, base, st, { extra: { add: filler(100, room) } })
    assert.equal(exact.ok, true)
    assert.equal(exact.bytes, RECORD_LIMITS.commitBytes)
    const over = await prep(s, base, st, { extra: { add: filler(100, room + 1) } })
    assert.equal(over.ok, false); assert.equal(over.reason, 'capacity'); assert.equal(over.bytes, RECORD_LIMITS.commitBytes + 1)
    assert.equal(s.commitsBegun, 1)
    assert.equal((await exact.call()).ok, true)
    assert.equal(s.commitsBegun, 2)
  }
  // rows
  {
    const { s, base } = await fresh()
    const probe = await prep(s, base, st)
    const n = RECORD_LIMITS.commitRows - probe.rows
    const rows = (k) => Array.from({ length: k }, (_, i) => ({ key: `t/${String(i).padStart(5, '0')}`, value: '' }))
    const exact = await prep(s, base, st, { extra: { add: rows(n) } })
    assert.equal(exact.ok, true); assert.equal(exact.rows, RECORD_LIMITS.commitRows)
    const over = await prep(s, base, st, { extra: { add: rows(n + 1) } })
    assert.deepEqual(over, { ok: false, reason: 'capacity', bytes: over.bytes, rows: RECORD_LIMITS.commitRows + 1 })
    assert.equal(s.commitsBegun, 1)
    assert.equal((await exact.call()).ok, true)
  }
  // a real full disk is the store's failure, not a refusal
  {
    const { s, base } = await fresh()
    const p = await prep(s, base, st)
    assert.equal(p.ok, true)
    s.fail({ end: 'full' })
    await assert.rejects(p.call(), (e) => e instanceof RecordStoreError && e.code === 'failed')
    assert.equal(s.commitsBegun, 2)
    assert.equal((await loadRows(s, null)).version, base.version)
  }
  // every other malformed request throws, also when it is over capacity too
  {
    const { s, base } = await fresh()
    await assert.rejects(prep(s, base, st, { extra: { add: [{ key: 'l/x', value: 'v'.repeat(RECORD_LIMITS.valueBytes + 1) }] } }), TypeError)
    await assert.rejects(prep(s, base, st, { extra: { add: [{ key: 'l/x', value: 'a\ud800' }] } }), TypeError)
    await assert.rejects(prep(s, base, st, { extra: { add: [{ key: 'l/ x', value: '' }] } }), TypeError)
    await assert.rejects(prep(s, base, st, { extra: { add: [{ key: 'l/x', value: '' }, { key: 'l/x', value: '' }] } }), TypeError)
    assert.equal(s.commitsBegun, 1)
  }
})

// ── an append with an unchanged state ───────────────────────────────────

test('append: unchanged text plus one l/ row is one commit with a new head; every abort leaves nothing of it', T, async () => {
  const st = padded(300_000)
  const row = { key: 'l/0001', value: 'entry' }
  // the number of writes of the commit: head, attempt row, the extra row
  const writes = 3
  for (let n = 0; n <= writes + 1; n++) {
    const s = new InMemoryRecordStore()
    await seedWith(s, st)
    const base = await loadBase(s)
    const before = await allRows(s)
    const p = await prep(s, base, st, { extra: { add: [row] } })
    s.fail({ end: 'abort', after: n })
    await assert.rejects(p.call(), (e) => e instanceof RecordStoreError && e.code === 'failed', `abort after ${n}`)
    const top = await s.readHead()
    assert.equal(top.version, base.version, `abort after ${n}: the head stands`)
    const now = await allRows(s)
    assert.equal(now.size, before.size, `abort after ${n}: no row added`)
    assert.equal(now.has(row.key), false)
  }
  const s = new InMemoryRecordStore()
  await seedWith(s, st)
  const base = await loadBase(s)
  const { commits, store } = recording(s)
  const p = await prep(store, base, st, { extra: { add: [row] } })
  const r = await p.call()
  assert.equal(r.ok, true)
  assert.equal(commits.length, 1)
  assert.deepEqual(commits[0].put, [])
  assert.notEqual(r.version, base.version)
  const now = await allRows(s)
  assert.equal(now.get(row.key), 'entry')
  assert.deepEqual([...parseHead((await s.readHead()).head).head.attempts], [attemptId(W, 1)])
  assert.ok((await loadRows(s, null)).text === jcs(st))
})

test('append: a row in s/, a/ or any other area is refused (l/ and t/ only)', T, async () => {
  const s = new InMemoryRecordStore()
  const st = padded(1000)
  await seedWith(s, st)
  const base = await loadBase(s)
  for (const key of ['s/1/c/000000', 's/9', 'a/x', 'head', 'x/1', 'l', 'L/1']) {
    await assert.rejects(prep(s, base, st, { extra: { add: [{ key, value: '' }] } }), TypeError, key)
  }
  assert.equal((await prep(s, base, st, { extra: { add: [{ key: 't/1', value: '' }, { key: 'l/1', value: '' }] } })).ok, true)
  assert.equal(s.commitsBegun, 1)
})

// ── conflict ────────────────────────────────────────────────────────────

test('conflict: a second connection committed in between; nothing of the attempt is left, a retry from a fresh load succeeds', T, async () => {
  const s = new InMemoryRecordStore()
  const b = s.connect()
  const st = padded(300_000)
  await seedWith(s, st)
  const base = await loadBase(s)
  const p = await prep(s, base, padded(300_000, '8'))
  const foreign = await rewrite(b, { put: [{ key: 'l/b', value: 'b' }] })
  const headBefore = (await s.readHead()).head
  assert.deepEqual(await p.call(), { ok: false, reason: 'conflict' })
  const top = await s.readHead()
  assert.equal(top.version, foreign)
  assert.equal(top.head, headBefore)
  assert.equal((await allRows(s)).has(attemptKey(attemptId(W, 1))), false)
  const again = await loadBase(s)
  const q = await prep(s, again, padded(300_000, '8'), { attempt: attemptId(W, 2) })
  assert.equal((await q.call()).ok, true)
  const rows = await allRows(s)
  assert.equal(rows.has(attemptKey(attemptId(W, 2))), true)
  assert.equal(rows.has(attemptKey(attemptId(W, 1))), false)
  assert.equal((await loadRows(s, null)).head.commitSeq, '8')
})

// ── attempt ids ─────────────────────────────────────────────────────────

test('attempt ids: a writer mark from the entropy port, once per opening; ids are mark and counter', () => {
  const m = writerMark(scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(0xab) }))
  assert.equal(m, 'ab'.repeat(16))
  assert.match(writerMark(randomEntropy()), /^[0-9a-f]{32}$/)
  assert.notEqual(writerMark(randomEntropy()), writerMark(randomEntropy()))
  assert.equal(attemptId(m, 0), `${m}.0`)
  assert.equal(writerOf(attemptId(m, 41)), m)
  assert.equal(writerOf('nodot'), null)
  assert.equal(writerOf(`${m}.01`), null)
  // injective: distinct (mark, counter) give distinct ids
  const seen = new Set()
  for (const w of ['a', 'a1', 'a_', 'b', m]) for (const c of [0, 1, 10, 11, 101]) seen.add(attemptId(w, c))
  assert.equal(seen.size, 25)
  for (const [w, c] of [['', 0], ['a.b', 0], ['a/b', 0], ['x'.repeat(65), 0], ['a', -1], ['a', 1.5], ['a', 2 ** 53], [7, 0]]) {
    assert.throws(() => attemptId(w, c), TypeError, `${w} ${c}`)
  }
  assert.throws(() => scriptedEntropy({ 'store.writer': new Uint8Array(15) }).bytes('store.writer', 16))
})
