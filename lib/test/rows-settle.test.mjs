// rows-settle: the proof of an attempt of the private test format
// (src/rows-settle.ts) against two connections on the reference store:
// unknown outcomes settled both ways, the review's two counterexamples with
// their negative controls (a writer that drops foreign ids; a writer that
// skips the id check), an unchanged token, failing and endless reads,
// contradictions, ownership of deletion after landed, absent and a restart,
// and generated sequences of two writers checked against what really landed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore } from '../dist/testing.js'
import { RecordStoreError } from '../dist/index.js'
import { jcs } from '../dist/core.js'
import { ROWS_LOCK, chunksOf, headOf, loadRows, parseHead } from '../dist/rows-format.js'
import { attemptId, attemptKey, baseOf, prepareRowsWrite } from '../dist/rows-write.js'
import {
  RowsDamaged, RowsStillOpen, SETTLE_RESTARTS, attemptUnused, orphanedAttempts, settleRows, settledOwn,
} from '../dist/rows-settle.js'
import { chunkRows, padded } from './rows-fixture.mjs'

const T = { timeout: 120_000 }
const MA = 'aaaa', MB = 'bbbb'
const enc = (state) => ({ text: jcs(state), decoded: () => state })
const state = (seq, size = 2000) => padded(size, String(seq))

async function seed (records, st = state(1), attempts = [], rows = attempts) {
  const text = jcs(st)
  const head = await headOf(text, st.codec, st.commitSeq, attempts)
  const r = await records.commit(null, { kind: 'create', head, lock: ROWS_LOCK, put: chunkRows(chunksOf(text)), add: rows.map((id) => ({ key: attemptKey(id), value: '' })) })
  assert.equal(r.ok, true)
  return r.version
}

async function loadBase (records) {
  const l = await loadRows(records, null)
  assert.equal(l.kind, 'loaded', l.why)
  return baseOf(l)
}

const prep = (records, base, st, attempt, settled = [], extra) => prepareRowsWrite({
  records, base, encoded: enc(st), codec: st.codec, commitSeq: st.commitSeq, attempt, settled, extra,
})

/** A writes with `fault`; the call throws `unknown`. Returns the proof. */
async function unknownWrite (a, written, st = state(2)) {
  const base = await loadBase(a)
  const p = await prep(a, base, st, attemptId(MA, 1))
  a.fail({ end: 'unknown', written })
  await assert.rejects(p.call(), (e) => e instanceof RecordStoreError && e.code === 'unknown')
  return p.proof
}

const marks = async (conn, id) => {
  const top = await conn.readHead()
  const listed = parseHead(top.head).head.attempts.includes(id)
  const got = await conn.get([attemptKey(id)])
  return { listed, present: got.rows.length === 1, version: top.version }
}

test('settle: unknown written is landed, unknown not written is absent', T, async () => {
  for (const written of [true, false]) {
    const a = new InMemoryRecordStore()
    await seed(a)
    const proof = await unknownWrite(a, written)
    assert.equal(await settleRows(a, proof), written ? 'landed' : 'absent')
    assert.equal(await settleRows(a.connect(), proof), written ? 'landed' : 'absent', 'from another connection too')
  }
})

test('settle: an unchanged token after unknown is absent', T, async () => {
  const a = new InMemoryRecordStore()
  const v = await seed(a)
  const proof = await unknownWrite(a, false)
  assert.equal(proof.base, v)
  assert.equal((await a.readHead()).version, v)
  assert.equal(await settleRows(a, proof), 'absent')
})

// ── counterexample 1: a foreign commit between readHead and get ────────

/** A settles while B's prepared call runs between A's readHead and A's get. */
async function settleAcross (a, proof, bCall) {
  const h1 = a.hold('read'), h2 = a.hold('read')
  const settling = settleRows(a, proof)
  await h1.reached; h1.release()
  await h2.reached
  const b = await bCall()
  h2.release()
  return { b, settled: await settling }
}

test('counterexample 1: B commits between A\'s readHead and get and carries A\'s id: the repeat finds A landed', T, async () => {
  const a = new InMemoryRecordStore()
  const b = a.connect()
  await seed(a)
  const proof = await unknownWrite(a, true)
  // B loads after A's commit; it does not know A's outcome, so it settles nothing of A's
  const bBase = await loadBase(b)
  assert.deepEqual([...bBase.head.attempts], [proof.attempt])
  const bId = attemptId(MB, 1)
  assert.equal(await attemptUnused(b, bBase, bId), 'unused')
  const settled = settledOwn(bBase, MB, [proof.attempt])
  assert.deepEqual(settled, [], 'a foreign id is never B\'s to delete, whatever B was told')
  const pb = await prep(b, bBase, state(3), bId, settled)
  let gets = 0
  const counted = { readHead: () => a.readHead(), get: (...x) => { gets++; return a.get(...x) }, scan: () => assert.fail(), commit: () => assert.fail() }
  const h1 = a.hold('read'), h2 = a.hold('read')
  const settling = settleRows(counted, proof)
  await h1.reached; h1.release()
  await h2.reached
  assert.equal((await pb.call()).ok, true)
  h2.release()
  assert.equal(await settling, 'landed')
  assert.equal(gets, 2, 'the first get conflicted, the repeat decided')
  const m = await marks(a, proof.attempt)
  assert.deepEqual([m.listed, m.present], [true, true])
})

test('counterexample 1, negative control: a B that drops foreign ids makes A\'s landed commit look absent', T, async () => {
  const a = new InMemoryRecordStore()
  const b = a.connect()
  await seed(a)
  const proof = await unknownWrite(a, true)
  const top = await b.readHead()
  // the deliberately wrong writer: "the previous attempt is settled" (the sketch's section 4 before the review)
  const st = state(3)
  const wrong = async () => b.commit(top.version, {
    kind: 'write', head: await headOf(jcs(st), st.codec, st.commitSeq, [attemptId(MB, 1)]),
    put: chunkRows(chunksOf(jcs(st))), add: [{ key: attemptKey(attemptId(MB, 1)), value: '' }], del: [attemptKey(proof.attempt)],
  })
  const { b: r, settled } = await settleAcross(a, proof, wrong)
  assert.equal(r.ok, true)
  assert.equal(settled, 'absent', 'A landed, and the wrong writer erased its proof')
})

test('counterexample 1: the real writer never drops an id it was not told is settled (generated base lists and settled sets)', T, async () => {
  let seedN = 7
  const rnd = (n) => { seedN = (seedN * 1103515245 + 12345) % 2147483648; return seedN % n }
  for (let t = 0; t < 120; t++) {
    const pool = Array.from({ length: 8 }, (_, i) => attemptId(['aaaa', 'bbbb', 'cccc'][i % 3], i))
    const listed = pool.filter(() => rnd(2) === 0)
    const settled = listed.filter(() => rnd(3) === 0)
    const s = new InMemoryRecordStore()
    await seed(s, state(1), listed)
    const base = await loadBase(s)
    let change
    const spy = { commit: (e, c) => { change = structuredClone(c); return s.commit(e, c) } }
    const p = await prep(spy, base, state(2 + rnd(3)), attemptId('dddd', t), settled)
    assert.equal((await p.call()).ok, true)
    const head = parseHead(change.head).head
    for (const id of listed) {
      if (settled.includes(id)) {
        assert.ok(!head.attempts.includes(id) && change.del.includes(attemptKey(id)), `${id} settled: gone`)
      } else {
        assert.ok(head.attempts.includes(id), `${id} carried in the head`)
        assert.ok(!change.del.includes(attemptKey(id)), `${id}: its row is not deleted`)
      }
    }
  }
})

// ── counterexample 2: an id in use before the write ─────────────────────

test('counterexample 2: an id whose row exists already is refused by attemptUnused; skipping the check would look landed', T, async () => {
  const id = attemptId(MA, 1)
  // the row stands, unlisted (another opening of the same mark, or a raw writer)
  const a = new InMemoryRecordStore()
  await seed(a, state(1), [], [id])
  const base = await loadBase(a)
  assert.equal(await attemptUnused(a, base, id), 'used')
  assert.equal(await attemptUnused(a, base, attemptId(MA, 2)), 'unused')
  // listed as well: refused before the store is asked
  const l = new InMemoryRecordStore()
  await seed(l, state(1), [id])
  let asked = 0
  assert.equal(await attemptUnused({ get: () => { asked++ } }, await loadBase(l), id), 'used')
  assert.equal(asked, 0)
  // a token the store has moved past
  const b = a.connect()
  const st = state(5)
  const top = await b.readHead()
  assert.equal((await b.commit(top.version, { kind: 'write', head: top.head, put: [{ key: 'l/x', value: '' }] })).ok, true)
  assert.equal(await attemptUnused(a, base, attemptId(MA, 2)), 'stale')
  // negative control: a writer that skipped the check, and an unknown that wrote nothing (the reference reports
  // `unknown` before the `exists` the add would have met)
  const c = new InMemoryRecordStore()
  await seed(c, state(1), [], [id])
  const cBase = await loadBase(c)
  const p = await prep(c, cBase, st, id)
  c.fail({ end: 'unknown', written: false })
  await assert.rejects(p.call(), (e) => e.code === 'unknown')
  const naive = (await c.get([attemptKey(id)])).rows.length === 1 ? 'landed' : 'absent'
  assert.equal(naive, 'landed', 'the row alone says landed, though nothing was written')
  await assert.rejects(settleRows(c, p.proof), RowsDamaged, 'both directions under one token: a contradiction, never landed')
  // and after a foreign commit has moved the token: still a contradiction, never landed
  const d = c.connect()
  const dt = await d.readHead()
  assert.equal((await d.commit(dt.version, { kind: 'write', head: dt.head, put: [{ key: 'l/y', value: '' }] })).ok, true)
  await assert.rejects(settleRows(c, p.proof), RowsDamaged)
})

// ── reads that fail, conflicts that never end ───────────────────────────

test('settle: a failing read is thrown (the attempt stays open) and a second call decides', T, async () => {
  for (const at of ['readHead', 'get']) {
    const a = new InMemoryRecordStore()
    await seed(a)
    const proof = await unknownWrite(a, true)
    const failing = { readHead: () => a.readHead(), get: (...x) => a.get(...x) }
    const orig = failing[at]
    let once = true
    failing[at] = (...x) => { if (once) { once = false; a.failRead() } return orig(...x) }
    await assert.rejects(settleRows(failing, proof), (e) => e instanceof RecordStoreError && e.code === 'failed', at)
    assert.equal(await settleRows(failing, proof), 'landed', at)
  }
  // the store's damaged is thrown on as well
  const a = new InMemoryRecordStore()
  await seed(a)
  const proof = await unknownWrite(a, true)
  a.damage('drop-lock')
  await assert.rejects(settleRows(a, proof), (e) => e instanceof RecordStoreError && e.code === 'damaged')
})

test(`settle: endless conflicts end still open after ${SETTLE_RESTARTS} restarts, never with an answer`, T, async () => {
  for (const written of [true, false]) {
    const a = new InMemoryRecordStore()
    const b = a.connect()
    await seed(a)
    const proof = await unknownWrite(a, written)
    let heads = 0, n = 0
    const busy = {
      readHead: () => { heads++; return a.readHead() },
      get: async (...x) => { const t = await b.readHead(); await b.commit(t.version, { kind: 'write', head: t.head, put: [{ key: 'l/z', value: String(++n) }] }); return a.get(...x) },
    }
    await assert.rejects(settleRows(busy, proof), (e) => e instanceof RowsStillOpen && e.code === 'still-open')
    assert.equal(heads, SETTLE_RESTARTS + 1)
    assert.equal(await settleRows(a, proof), written ? 'landed' : 'absent', 'once the writer stops, it decides')
  }
})

// ── contradictions ──────────────────────────────────────────────────────

test('settle: listed without row, row without listing, and a stock not of this format are damage', T, async () => {
  const cases = [
    ['listed without its row', async (b, proof) => { const t = await b.readHead(); return b.commit(t.version, { kind: 'write', head: t.head, del: [attemptKey(proof.attempt)] }) }],
    ['the row without a listing', async (b, proof) => {
      const t = await b.readHead()
      const h = parseHead(t.head).head
      const st = state(2)
      return b.commit(t.version, { kind: 'write', head: await headOf(jcs(st), h.codec, h.commitSeq, h.attempts.filter((x) => x !== proof.attempt)) })
    }],
    ['a head of another format', async (b) => { const t = await b.readHead(); return b.commit(t.version, { kind: 'write', head: jcs({ format: 'other', mode: 'single' }) }) }],
    ['a head that is no head', async (b) => { const t = await b.readHead(); return b.commit(t.version, { kind: 'write', head: 'x' }) }],
  ]
  for (const [label, spoil] of cases) {
    const a = new InMemoryRecordStore()
    const b = a.connect()
    await seed(a)
    const proof = await unknownWrite(a, true)
    assert.equal((await spoil(b, proof)).ok, true, label)
    await assert.rejects(settleRows(a, proof), RowsDamaged, label)
  }
  // a row and a listing of the attempt on the very stock it was made on
  const a = new InMemoryRecordStore()
  await seed(a, state(1), [], [attemptId(MA, 1)])
  await assert.rejects(settleRows(a, { attempt: attemptId(MA, 1), commitSeq: '2', base: (await a.readHead()).version }), RowsDamaged)
  // a legacy stock where a records stock was written
  const l = new InMemoryRecordStore()
  await l.oldPort().commit(null, { codec: 1 })
  await assert.rejects(settleRows(l, { attempt: attemptId(MA, 1), commitSeq: '2', base: 'r0' }), RowsDamaged)
})

// ── ownership ───────────────────────────────────────────────────────────

test('ownership: after landed A\'s next write removes its row and entry; after absent nothing is left and the next write succeeds', T, async () => {
  for (const written of [true, false]) {
    const a = new InMemoryRecordStore()
    await seed(a)
    const proof = await unknownWrite(a, written)
    const outcome = await settleRows(a, proof)
    const known = [proof.attempt]
    const base = await loadBase(a)
    const settled = settledOwn(base, MA, known)
    assert.deepEqual(settled, outcome === 'landed' ? [proof.attempt] : [])
    const p = await prep(a, base, state(4), attemptId(MA, 2), settled)
    assert.equal((await p.call()).ok, true)
    const m = await marks(a, proof.attempt)
    assert.deepEqual([m.listed, m.present], [false, false], `written ${written}`)
    const n = await marks(a, attemptId(MA, 2))
    assert.deepEqual([n.listed, n.present], [true, true])
  }
})

test('ownership: a new opening takes listed ids over only when told the predecessor ended', T, async () => {
  for (const ended of [true, false]) {
    const a = new InMemoryRecordStore()
    await seed(a)
    const proof = await unknownWrite(a, true) // the predecessor never settled
    // a fresh opening, its own mark
    const c = a.connect()
    const base = await loadBase(c)
    const taken = orphanedAttempts(base, { predecessorEnded: ended })
    assert.deepEqual(taken, ended ? [proof.attempt] : [])
    assert.deepEqual(orphanedAttempts(base, { predecessorEnded: 'yes' }), [])
    assert.deepEqual(orphanedAttempts(base, {}), [])
    const cId = attemptId('cccc', 0)
    assert.equal(await attemptUnused(c, base, cId), 'unused')
    const p = await prep(c, base, state(5), cId, taken)
    assert.equal((await p.call()).ok, true)
    const m = await marks(c, proof.attempt)
    assert.deepEqual([m.listed, m.present], ended ? [false, false] : [true, true])
    if (!ended) assert.equal(await settleRows(a, proof), 'landed', 'the predecessor can still settle')
  }
})

test('ownership: settledOwn names only the writer\'s own ids that it knows and the base lists', () => {
  const ids = [attemptId(MA, 1), attemptId(MA, 2), attemptId(MB, 1), 'nomark']
  const base = { version: 'v', chunks: [], head: { attempts: ids } }
  assert.deepEqual(settledOwn(base, MA, [attemptId(MA, 1), attemptId(MB, 1), 'nomark', attemptId(MA, 9)]), [attemptId(MA, 1)])
  assert.deepEqual(settledOwn(base, MB, ids), [attemptId(MB, 1)])
  assert.deepEqual(settledOwn(base, 'cccc', ids), [])
})

// ── generated sequences of two writers ──────────────────────────────────

test('sequences: two writers following the ownership rule; settling never contradicts what really landed', T, async () => {
  let seedN = 99
  const rnd = (n) => { seedN = (seedN * 1103515245 + 12345) % 2147483648; return seedN % n }
  let settles = 0, landedSeen = 0, absentSeen = 0, across = 0
  for (let run = 0; run < 150; run++) {
    const s = new InMemoryRecordStore()
    const god = s.connect()
    await seed(s)
    const writers = [MA, MB].map((mark) => ({ mark, conn: s.connect(), counter: 0, base: null, known: new Set(), unsettled: null }))
    let seq = 2
    const truthVersion = async () => (await god.readHead()).version

    /** X prepares a write; null when its base turned out stale (it reloads next time). */
    const prepare = async (x) => {
      if (x.base === null) x.base = await loadBase(x.conn)
      const id = attemptId(x.mark, ++x.counter)
      const unused = await attemptUnused(x.conn, x.base, id)
      if (unused === 'stale') { x.base = null; return null }
      assert.equal(unused, 'unused')
      const st = state(seq++, 500 + rnd(3000))
      const p = await prep(x.conn, x.base, st, id, settledOwn(x.base, x.mark, x.known))
      assert.equal(p.ok, true)
      return p
    }
    /** the answer of a call: ok, conflict, failed or unknown, judged against the token */
    const finish = async (x, p, before, r, thrown) => {
      const after = await truthVersion()
      if (thrown === undefined && r.ok) { assert.notEqual(after, before); x.base = p.next(r.version); x.known.add(p.proof.attempt); return }
      if (thrown === undefined) { assert.equal(r.reason, 'conflict'); assert.equal(after, before); x.base = null; return }
      if (thrown.code === 'failed') { assert.equal(after, before); return }
      assert.equal(thrown.code, 'unknown')
      x.unsettled = { proof: p.proof, landed: after !== before }
      x.base = null
    }
    const settle = async (x, interleave) => {
      const u = x.unsettled
      const y = writers.find((w) => w !== x)
      let r
      if (interleave && y.unsettled === null) {
        const py = await prepare(y)
        if (py !== null) {
          // y commits between x's readHead and x's get
          const h1 = x.conn.hold('read'), h2 = x.conn.hold('read')
          const settling = settleRows(x.conn, u.proof)
          await h1.reached; h1.release()
          await h2.reached
          const before = await truthVersion()
          let yr, thrown
          try { yr = await py.call() } catch (e) { thrown = e }
          await finish(y, py, before, yr, thrown)
          h2.release()
          r = await settling
          across++
        }
      }
      if (r === undefined) r = await settleRows(x.conn, u.proof)
      settles++
      assert.equal(r, u.landed ? 'landed' : 'absent', `run ${run}: ${u.proof.attempt}`)
      if (r === 'landed') landedSeen++; else absentSeen++
      x.known.add(u.proof.attempt)
      x.unsettled = null
    }
    for (let step = 0; step < 24; step++) {
      const x = writers[rnd(2)]
      const op = rnd(6)
      if (x.unsettled !== null) { await settle(x, rnd(2) === 0); continue }
      if (op === 5) { x.base = null; continue }
      const p = await prepare(x)
      if (p === null) continue
      const fault = [null, null, { end: 'unknown', written: true }, { end: 'unknown', written: false }, { end: 'failed' }][rnd(5)]
      const before = await truthVersion()
      if (fault !== null) s.fail(fault)
      let r, thrown
      try { r = await p.call() } catch (e) { thrown = e }
      await finish(x, p, before, r, thrown)
    }
    for (const x of writers) if (x.unsettled !== null) await settle(x, false)
  }
  assert.ok(settles > 100 && landedSeen > 20 && absentSeen > 20, `${settles} settles, ${landedSeen} landed, ${absentSeen} absent`)
  assert.ok(across > 20, `${across} settles with a foreign commit inside`)
})
