// rows-move: the explicit move of a one-value stock into the rows TEST format (src/rows-move.ts), through
// `moveToRows` of `./testing` and, where a test needs the mover's own connection, through the private `moveRows`
// over a connection wrapped by the test. The wrapper only records and interleaves; every judgement is made after
// the run (build rule 18).
//
// Cases: a small and a multi-page move and what an older reader, an engine on the old port and an engine on the
// new stock make of it; every older codec fixture the library reads; an old-port write before each step; an
// old-port writer that never stops; every fault of the reference at every commit; two movers; the read-back
// against a raw commit and against a wrong mover; refusals with nothing written; exact page boundaries; the
// public entrances.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createEngine } from '../dist/engine.js'
import { InfraError, StateCodecError, seedKeys, createHolder } from '../dist/index.js'
import * as root from '../dist/index.js'
import { CODEC, decodeState, encodeState } from '../dist/internal.js'
import {
  InMemoryStore, InMemoryRecordStore, createRowsEngine, moveToRows, clearMove, rowsStock, scriptedEntropy, emptyState,
} from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { RECORD_LIMITS, recordCommitMeasure } from '../dist/record-store.js'
import { CHUNK_BYTES, ROWS_LOCK, chunkKey, chunksOf, loadRows } from '../dist/rows-format.js'
import { MOVE_STAGE_BYTES, MOVE_STAGE_ROWS, moveRows, stagePages, stageProgress } from '../dist/rows-move.js'
import { MOVE_RESTARTS } from '../dist/rows-move-rights.js'
import { rewrite } from './rows-fixture.mjs'

const T = { timeout: 300_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-20T10:00:00Z')
const mark = (n) => Buffer.alloc(16, n).toString('hex')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const MOVER = 40
const moverAttempt = `${mark(MOVER)}.0`

/** a state of the current codec whose profile body carries `pad` bytes (and a note) */
const stateWith = (pad, note = 'a') => ({ ...emptyState(CODEC), profile: { body: { note, zpad: 'x'.repeat(pad) }, revision: '1' } })
/** the pad that makes the canonical text exactly `bytes` long */
const padFor = (bytes, note = 'a') => bytes - encodeState(stateWith(0, note)).length
/** the canonical text a value is moved as */
const moved = (value) => encodeState(decodeState(value))

/** What a harness does once it knows every mover on the stock has ended: observe the version, clear the move
 *  observed there (clearMove), then move. */
async function recover (stock, entropy, options = {}) {
  const top = await stock.connect().readHead()
  if (top.kind === 'moving') {
    const c = await clearMove(stock, { expectedMovingVersion: top.version, predecessorEnded: true, ...(options.pageSize ? { pageSize: options.pageSize } : {}) })
    assert.equal(c.kind, 'cleared', JSON.stringify(c))
  }
  return moveToRows(stock, { entropy, ...options })
}

/** A stock whose one value is `value`, written through the old port. */
async function legacy (value) {
  const stock = rowsStock()
  const old = stock.connect().oldPort()
  assert.equal((await old.commit(null, value)).ok, true)
  return { stock, old }
}

/** Every row and the head of the stock, read raw; small fields only (build rule 15). */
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
  return { kind: top.kind, version: top.version ?? null, head: top.head ?? null, progress: top.progress ?? null, state: jcs(top.state ?? null), keys: rows.map((r) => r.key), digest: jcs(rows.map((r) => [r.key, r.value.length, r.value.slice(0, 32), r.value.slice(-32)])) }
}

/** The stock holds exactly the chunks of `text`, the lock, a head listing `attempts`, and their rows; nothing else. */
async function holdsExactly (stock, text, attempts = [moverAttempt]) {
  const conn = stock.connect()
  const got = await loadRows(conn, null)
  assert.equal(got.kind, 'loaded')
  assert.ok(got.text === text, 'the stock loads the moved text')
  assert.equal(got.head.codec, CODEC)
  assert.deepEqual([...got.head.attempts], attempts)
  const all = await everything(conn)
  const want = [...chunksOf(text).map((_, i) => chunkKey(1, i)), ...attempts.map((a) => `a/${a}`)].sort()
  assert.deepEqual(all.keys, want, 'no row of an earlier attempt is left')
  assert.equal((await conn.oldPort().read()).state, ROWS_LOCK)
}

/**
 * A connection that records each call as it enters and lets the test act first (`before`) and change the
 * request (`change`); faults and interleavings are made there. `after` runs once each call has answered.
 */
function wrapped (conn, { before, after, change } = {}) {
  const log = []
  const run = async (entry, fn) => {
    log.push(entry)
    if (before) await before(entry, log.length - 1)
    let out, err
    try { out = await fn() } catch (e) { err = e }
    entry.end = err === undefined ? (out?.ok === false ? out.reason : 'ok') : (err.code ?? String(err))
    if (after) await after(entry, log.length - 1)
    if (err !== undefined) throw err
    return out
  }
  return {
    log,
    readHead: () => run({ op: 'readHead' }, () => conn.readHead()),
    get: (k, v) => run({ op: 'get' }, () => conn.get(k, v)),
    scan: (r, v) => run({ op: 'scan', after: r.after ?? null }, () => conn.scan(r, v)),
    commit: (x, c) => {
      const c2 = change ? change(c) : c
      return run({ op: 'commit', kind: c2.kind, put: (c2.put ?? []).length, del: (c2.del ?? []).length, progress: c2.progress === undefined ? undefined : c2.progress === null ? null : 'text' }, () => conn.commit(x, c2))
    },
  }
}
const fmt = (e) => e.op === 'commit' ? `${e.kind}:${e.end}` : e.op

/** this call's commits that were accepted or may have been (`ok`, `unknown`), from its own connection's log */
const accepted = (log) => log.filter((e) => e.op === 'commit' && (e.end === 'ok' || e.end === 'unknown')).length
/** #399: `refused` and `already` only where no commit of the call was accepted; after one, never either */
function unchangedUnlessSaid (res, log, label = '') {
  const n = accepted(log)
  if (res.kind === 'refused' || res.kind === 'already') assert.equal(n, 0, `${label}: ${res.kind} after ${n} accepted commits`)
  if (n > 0) assert.ok(res.kind !== 'refused' && res.kind !== 'already', `${label}: ${res.kind} after ${n} accepted commits`)
}

/** Run the private mover on a wrapped connection of `stock`. */
const moveOn = (stock, hooks, options = {}) => moveRows(wrapped(stock.connect(), hooks), { entropy: ent(MOVER), ...options })

// ── a small and a multi-page move ──────────────────────────────────────

const mod = {
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { ...(state.profile.body ?? {}), note: input.text }, revision: String(BigInt(state.profile.revision) + 1n) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
  },
}

/** After a move: the old reader, an engine on the old port, the loaded text, an engine on rows and its act. */
async function afterMove (stock, value, { predecessorEnded = false } = {}) {
  const raw = stock.connect()
  const old = raw.oldPort()
  const snap = await old.read()
  assert.equal(snap.state, ROWS_LOCK, 'the old port reads the lock')
  assert.throws(() => decodeState(snap.state), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  const before = await everything(raw)
  await assert.rejects(createEngine({ store: old, keys }, []), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.deepEqual(await everything(raw), before, 'an engine over the old port does not initialise over the lock')
  await holdsExactly(stock, moved(value))
  // an engine opens the moved stock and an act commits; the state equals an engine's on the old store after the same act
  const { engine } = await createRowsEngine({ keys, entropy: ent(1) }, [mod], {}, { stock, ...(predecessorEnded ? { predecessorEnded: true } : {}) })
  const r = await engine.act('o.note', { text: 'after the move' }, T0, { actId: 'm1' })
  assert.equal(r.ok, true)
  const store = new InMemoryStore()
  assert.equal((await store.commit(null, value)).ok, true)
  const reference = await createEngine({ store, keys, entropy: ent(1) }, [mod])
  assert.equal((await reference.act('o.note', { text: 'after the move' }, T0, { actId: 'm1' })).ok, true)
  const a = jcs((await engine.snapshot()).state), b = jcs((await reference.snapshot()).state)
  assert.equal(a.length, b.length)
  assert.ok(a === b, 'the same state as an engine on the old store after the same act')
  return JSON.parse((await raw.readHead()).head).attempts
}

test('move: a small state (one chunk) — moved in one stage; the old reader and an engine on the old port refuse the lock; the loaded text is the migrated canonical one; an engine on rows carries the mover\'s attempt and commits', T, async () => {
  const value = emptyState(CODEC)
  const { stock } = await legacy(value)
  const res = await moveToRows(stock, { entropy: ent(MOVER) })
  assert.deepEqual(res, { kind: 'moved', version: res.version, chunks: 1, stages: 1, restarts: 0, check: 'text' })
  assert.equal((await stock.connect().readHead()).version, res.version)
  const attempts = await afterMove(stock, value)
  // engine-rows.ts: an opening without `predecessorEnded` carries every listed attempt it does not own
  assert.deepEqual(attempts, [moverAttempt, `${mark(1)}.0`], 'the mover\'s attempt is carried by an engine that was not told its predecessor ended')
})

test('move: with `predecessorEnded` the engine takes the mover\'s attempt over and its first write deletes it', T, async () => {
  const value = stateWith(1000)
  const { stock } = await legacy(value)
  assert.equal((await moveToRows(stock, { entropy: ent(MOVER) })).kind, 'moved')
  const attempts = await afterMove(stock, value, { predecessorEnded: true })
  assert.deepEqual(attempts, [`${mark(1)}.0`])
  assert.equal((await stock.connect().get([`a/${moverAttempt}`])).rows.length, 0)
})

test('move: a state of three real 4 MiB stages (21, 21, 1 chunks) — each stage measured with its progress; the move and an engine after it', T, async () => {
  const value = stateWith(padFor(43 * CHUNK_BYTES))
  const { stock } = await legacy(value)
  const w = { before: undefined }
  const res = await moveOn(stock, w)
  assert.equal(res.kind, 'moved')
  assert.deepEqual([res.chunks, res.stages], [43, 3])
  await afterMove(stock, value)
})

test('move: a small page budget (pageBytes) gives many stages cheaply; the read-back and the clearing page by pageSize', T, async () => {
  const value = stateWith(padFor(5 * CHUNK_BYTES))
  const { stock } = await legacy(value)
  const hooks = {}
  const conn = wrapped(stock.connect(), hooks)
  const one = recordCommitMeasure('x', { kind: 'stage', progress: stageProgress(mark(MOVER), 5, 'f'.repeat(64), 5), put: [{ key: chunkKey(1, 0), value: 'x'.repeat(CHUNK_BYTES) }] }).bytes
  const res = await moveRows(conn, { entropy: ent(MOVER), pageBytes: one, pageSize: 2 })
  assert.deepEqual([res.kind, res.chunks, res.stages], ['moved', 5, 5])
  assert.deepEqual(conn.log.filter((e) => e.op === 'commit').map((e) => `${e.kind}:${e.put}`), ['stage:1', 'stage:1', 'stage:1', 'stage:1', 'stage:1', 'activate:0'])
  assert.equal(conn.log.filter((e) => e.op === 'scan').length >= 3, true, 'the read-back pages by two rows')
  await holdsExactly(stock, moved(value))
})

// ── older codecs ───────────────────────────────────────────────────────

test('move: every state fixture of an older codec the library still reads — moved, loaded as decodeState migrates it, stored at the current codec', T, async () => {
  const dir = new URL('./fixtures/', import.meta.url)
  const files = readdirSync(dir).filter((f) => /^state-v\d+.*\.json$/.test(f)).sort()
  let read = 0, refused = 0
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8')
    let want
    try { want = encodeState(decodeState(text)) } catch (e) { assert.ok(e instanceof StateCodecError, f); refused++; continue }
    read++
    const { stock } = await legacy(JSON.parse(text))
    const res = await moveToRows(stock, { entropy: ent(MOVER) })
    assert.equal(res.kind, 'moved', f)
    const got = await loadRows(stock.connect(), null)
    assert.equal(got.kind, 'loaded', f)
    assert.ok(got.text === want, `${f}: the loaded state is the fixture migrated`)
    assert.equal(got.raw.codec, CODEC, f)
    assert.equal(got.head.codec, CODEC, f)
  }
  assert.ok(read >= 50, `fixtures read: ${read}`)
  assert.ok(refused >= 1, 'the fixtures the library refuses are refused by the move as well (checked below)')
})

// ── an old-port write before each step ─────────────────────────────────

/** the steps of a clean move: every commit, and the first scan after the last stage (the read-back) */
async function stepsOf (value, options) {
  const { stock } = await legacy(value)
  const conn = wrapped(stock.connect())
  assert.equal((await moveRows(conn, { entropy: ent(MOVER), ...options })).kind, 'moved')
  const steps = []
  let staged = false
  conn.log.forEach((e, i) => {
    if (e.op === 'commit') { steps.push({ i, what: e.kind }); if (e.kind === 'stage') staged = true }
    else if (e.op === 'scan' && staged && !steps.some((s) => s.what === 'read-back')) steps.push({ i, what: 'read-back' })
  })
  return steps
}

for (const [label, options, pad] of [['one page', {}, 2000], ['several pages', { pageBytes: 2 * CHUNK_BYTES + 1000, pageSize: 2 }, 5 * CHUNK_BYTES]]) {
  test(`move (${label}): an old-port write before each step — the next step conflicts, what was staged is discarded, the move begins again from the new old value and ends with it`, T, async () => {
    const v1 = stateWith(pad, 'first')
    const steps = await stepsOf(v1, options)
    assert.ok(steps.length >= (label === 'one page' ? 3 : 5), JSON.stringify(steps))
    for (const step of steps) {
      const { stock, old } = await legacy(v1)
      const v2 = stateWith(pad, 'second')
      let fired = false
      const conn = wrapped(stock.connect(), {
        before: async (e, i) => {
          if (!fired && i === step.i) { fired = true; const s = await old.read(); assert.equal((await old.commit(s.version, v2)).ok, true) }
        },
      })
      const res = await moveRows(conn, { entropy: ent(MOVER), ...options })
      assert.equal(res.kind, 'moved', step.what)
      assert.equal(res.restarts, 1, `${step.what}: one fresh start`)
      const log = conn.log.map(fmt)
      assert.ok(log.includes(step.what === 'read-back' ? 'scan' : `${step.what}:conflict`) || step.what === 'read-back', `${step.what}: ${log}`)
      if (step.what === 'read-back') assert.ok(conn.log.some((e) => e.op === 'scan' && e.end === 'conflict'), 'the read-back conflicts')
      const firstStage = conn.log.findIndex((e) => e.op === 'commit')
      // before the first stage nothing is staged: the stage conflicts and the call begins again without a discard
      assert.equal(conn.log.some((e) => e.op === 'commit' && e.kind === 'discard'), step.i > firstStage, `${step.what}: what was staged is discarded`)
      if (step.i > firstStage) {
        // a discard page keeps a progress; only the last ends the move
        const discards = conn.log.filter((e) => e.op === 'commit' && e.kind === 'discard')
        assert.equal(discards[discards.length - 1].progress, null)
        assert.ok(discards.slice(0, -1).every((d) => d.progress === 'text'))
      }
      await holdsExactly(stock, moved(v2))
    }
  })
}

test('move: an old-port writer that never stops — busy after the bound, the old value in force and readable, no staged row left', T, async () => {
  const { stock, old } = await legacy(stateWith(2000, 'w0'))
  let n = 0
  const conn = wrapped(stock.connect(), {
    before: async (e) => {
      if (e.op === 'commit' && e.kind === 'stage') { const s = await old.read(); assert.equal((await old.commit(s.version, stateWith(2000, `w${++n}`))).ok, true) }
    },
  })
  const res = await moveRows(conn, { entropy: ent(MOVER) })
  assert.deepEqual(res, { kind: 'busy', restarts: MOVE_RESTARTS, staged: false })
  assert.equal(n, MOVE_RESTARTS + 1)
  const all = await everything(stock.connect())
  assert.equal(all.kind, 'legacy')
  assert.deepEqual(all.keys, [])
  const s = await old.read()
  assert.equal(decodeState(s.state).profile.body.note, `w${n}`)
})

// ── faults at every commit ─────────────────────────────────────────────

const FAULTS = [{ end: 'failed' }, { end: 'unknown', written: true }, { end: 'unknown', written: false }, { end: 'abort', after: 1 }, { end: 'full' }]

test('move: every fault of the reference at every commit (stages, discard pages, activation) — the old value stays readable until the activation and the lock stands after it; a second call with predecessorEnded completes; `unknown` written at the activation is recognised by the same call', T, async () => {
  // three chunks, one per stage; clearing pages of two rows: two discards
  const options = { pageBytes: recordCommitMeasure('x', { kind: 'stage', progress: stageProgress(mark(MOVER), 3, 'f'.repeat(64), 3), put: [{ key: chunkKey(1, 0), value: 'x'.repeat(CHUNK_BYTES) }] }).bytes, pageSize: 2 }
  const v1 = stateWith(padFor(3 * CHUNK_BYTES, 'first'), 'first'), v2 = stateWith(padFor(3 * CHUNK_BYTES, 'first'), 'other')
  const texts = new Map([[v1, moved(v1)], [v2, moved(v2)]])
  /** a run with an old-port write before the first activation, so that discard pages happen */
  const run = async (faultAt, fault) => {
    const { stock, old } = await legacy(v1)
    const raw = stock.connect()
    let current = v1, commits = 0, written = false
    const conn = wrapped(stock.connect(), {
      before: async (e) => {
        if (e.op !== 'commit') return
        if (e.kind === 'activate' && !written) { written = true; const s = await old.read(); assert.equal((await old.commit(s.version, v2)).ok, true); current = v2 }
        if (commits++ === faultAt && fault) raw.fail(fault)
      },
      after: async () => {
        // the invariant at every point: the old value until the activation, the lock after it
        const top = await raw.readHead()
        const s = await raw.oldPort().read()
        if (top.kind === 'records') assert.equal(s.state, ROWS_LOCK)
        else assert.ok(encodeState(decodeState(s.state)) === texts.get(current), 'the old value in force is readable')
      },
    })
    const res = await moveRows(conn, { entropy: ent(MOVER), ...options })
    return { stock, res, conn, current: () => current }
  }
  const clean = await run(-1)
  assert.equal(clean.res.kind, 'moved')
  const kinds = clean.conn.log.filter((e) => e.op === 'commit').map((e) => e.kind)
  assert.deepEqual(kinds, ['stage', 'stage', 'stage', 'activate', 'discard', 'discard', 'stage', 'stage', 'stage', 'activate'])
  for (let at = 0; at < kinds.length; at++) {
    for (const fault of FAULTS) {
      const label = `${kinds[at]} #${at} ${JSON.stringify(fault)}`
      const r = await run(at, fault)
      unchangedUnlessSaid(r.res, r.conn.log, `${kinds[at]} #${at} ${JSON.stringify(fault)}`)
      // the activation at #3 conflicts (the old-port write before it): the reference checks the token before an
      // abort or a full disk can happen, so only `failed` (before the transaction) stops the call there
      const conflicting = at === 3 && (fault.end === 'abort' || fault.end === 'full')
      // whose move it is cannot be told after an unknown first stage that was written (on the legacy token) or an
      // unknown final discard that was not: the call stops there and touches nothing (rows-move.ts, "Whose move")
      const unsure = fault.end === 'unknown' && ((fault.written && (at === 0 || at === 6)) || (!fault.written && at === 5))
      if (unsure) assert.deepEqual([r.res.kind, r.res.reason], ['fault', 'unknown'], label)
      else if (fault.end === 'unknown' || conflicting) assert.equal(r.res.kind, 'moved', `${label}: decided from the head, the call goes on`)
      else assert.deepEqual([r.res.kind, r.res.reason], ['fault', 'failed'], label)
      if (unsure) assert.equal((await r.stock.connect().readHead()).kind, 'moving', `${label}: left as it was`)
      if (kinds[at] === 'activate' && at === kinds.length - 1 && fault.end === 'unknown' && fault.written) {
        assert.deepEqual([r.res.kind, r.res.check], ['moved', 'attempt'], `${label}: done, recognised by its attempt`)
        const tail = r.conn.log.slice(r.conn.log.findIndex((e) => e.op === 'commit' && e.kind === 'activate' && e.end === 'unknown')).map(fmt)
        assert.deepEqual([tail[0], tail[1], tail[tail.length - 1]], ['activate:unknown', 'readHead', 'get'], label)
        assert.equal(tail.length, 3, `${label}: the head and the attempt row, nothing else: ${tail}`)
      }
      if (r.res.kind !== 'moved') {
        const again = await recover(r.stock, ent(MOVER + 1))
        assert.ok(again.kind === 'moved' || again.kind === 'already', `${label}: ${JSON.stringify(again)}`)
        if (again.kind === 'moved') { await holdsExactly(r.stock, moved(r.current()), [`${mark(MOVER + 1)}.0`]); continue }
      }
      await holdsExactly(r.stock, moved(r.current()))
    }
  }
})

test('move: a moving stock found at the start (an earlier mover stopped after its stages) — the mover refuses it untouched, also with its own marks; observed and cleared by clearMove, then moved', T, async () => {
  const value = stateWith(padFor(3 * CHUNK_BYTES, 'first'), 'first')
  const { stock } = await legacy(value)
  const raw = stock.connect()
  // an earlier mover (another mark) whose activation failed: its stages stand
  const earlier = wrapped(stock.connect(), { before: (e) => { if (e.op === 'commit' && e.kind === 'activate') raw.fail({ end: 'failed' }) } })
  const first = await moveRows(earlier, { entropy: ent(3), pageBytes: 2 * CHUNK_BYTES + 1000 })
  assert.deepEqual([first.kind, first.reason], ['fault', 'failed'])
  const before = await everything(raw)
  assert.equal(before.kind, 'moving')
  assert.deepEqual(before.keys, [chunkKey(1, 0), chunkKey(1, 1), chunkKey(1, 2)])
  const commits = stock.commitsBegun
  const res = await moveToRows(stock, { entropy: ent(MOVER) })
  assert.deepEqual([res.kind, res.reason], ['refused', 'moving'])
  assert.deepEqual(await everything(raw), before, 'token and rows unchanged')
  assert.equal(stock.commitsBegun, commits)
  // a progress this module never wrote is refused the same way
  const other = rowsStock()
  const o = other.connect()
  await o.oldPort().commit(null, value)
  assert.equal((await o.commit((await o.readHead()).version, { kind: 'stage', progress: 'someone else', put: [{ key: chunkKey(1, 0), value: '{' }] })).ok, true)
  await refusedUnchanged(other, 'moving')
  // the earlier mover's own marks do not make its move this call's
  await refusedUnchanged(stock, 'moving', { entropy: ent(3) })
  for (const s of [stock, other]) {
    const top = await s.connect().readHead()
    const c = await clearMove(s, { expectedMovingVersion: top.version, predecessorEnded: true, pageSize: 2 })
    assert.equal(c.kind, 'cleared')
    assert.equal(c.pages, s === stock ? 2 : 1)
    const r = await moveToRows(s, { entropy: ent(MOVER) })
    assert.deepEqual([r.kind, r.restarts], ['moved', 0])
    await holdsExactly(s, moved(value))
  }
})

// ── two movers ─────────────────────────────────────────────────────────

const gate = () => { let open; const p = new Promise((r) => { open = r }); return { p, open } }

test('move: two movers on two connections — B held before its first stage while A moves: B finds records and reports `already`, discarding nothing', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const g = gate()
  const b = wrapped(stock.connect(), { before: async (e) => { if (e.op === 'commit') await g.p } })
  const pb = moveRows(b, { entropy: ent(2) })
  const a = await moveRows(stock.connect(), { entropy: ent(MOVER) })
  assert.equal(a.kind, 'moved')
  const after = await everything(stock.connect())
  g.open()
  const rb = await pb
  assert.deepEqual(rb, { kind: 'already', version: a.version })
  assert.deepEqual(b.log.filter((e) => e.op === 'commit').map(fmt), ['stage:conflict'], 'B wrote nothing and discarded nothing')
  assert.deepEqual(await everything(stock.connect()), after)
  await holdsExactly(stock, moved(value))
})

test('move: two movers — B\'s stage meets A\'s staged rows: B refuses (A\'s move is alive), touches nothing, and A completes', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const ga = gate(), staged = gate()
  const a = wrapped(stock.connect(), {
    before: async (e) => { if (e.op === 'commit' && e.kind === 'activate') { staged.open(); await ga.p } },
  })
  const gb = gate()
  const b = wrapped(stock.connect(), { before: async (e) => { if (e.op === 'commit') await gb.p } })
  const pa = moveRows(a, { entropy: ent(MOVER) })
  const pb = moveRows(b, { entropy: ent(2) })
  await staged.p
  const mid = await everything(stock.connect())
  assert.equal(mid.kind, 'moving')
  gb.open()
  const rb = await pb
  assert.deepEqual([rb.kind, rb.reason], ['refused', 'moving'])
  assert.deepEqual(b.log.filter((e) => e.op === 'commit').map(fmt), ['stage:conflict'])
  assert.deepEqual(await everything(stock.connect()), mid, 'A\'s staged rows untouched')
  ga.open()
  assert.equal((await pa).kind, 'moved')
  await holdsExactly(stock, moved(value))
})

// ── the read-back ──────────────────────────────────────────────────────

test('move: a raw commit of a second connection that replaces a staged chunk by a text of the same length between the last stage and the read-back moves the token — the read-back conflicts, the move begins again', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const other = stock.connect()
  let swapped = null
  const conn = wrapped(stock.connect(), {
    before: async (e) => {
      if (e.op === 'scan' && swapped === null && conn.log.some((x) => x.op === 'commit' && x.kind === 'stage' && x.end === 'ok')) {
        const top = await other.readHead()
        const chunk = (await other.get([chunkKey(1, 0)])).rows[0].value
        const r = await other.commit(top.version, { kind: 'stage', progress: top.progress, put: [{ key: chunkKey(1, 0), value: chunk.replace('a', 'b') }] })
        assert.equal(r.ok, true)
        assert.notEqual(r.version, top.version, 'the same length, yet the token moves')
        swapped = r.version
      }
    },
  })
  const res = await moveRows(conn, { entropy: ent(MOVER) })
  assert.ok(swapped !== null)
  assert.deepEqual([res.kind, res.restarts], ['moved', 1])
  assert.ok(conn.log.some((e) => e.op === 'scan' && e.end === 'conflict'))
  await holdsExactly(stock, moved(value))
})

for (const [label, change] of [
  ['stages a chunk twice and skips one', (c) => (c.kind === 'stage' && c.put.length > 1 ? { ...c, put: c.put.map((r, i) => (i === 1 ? { key: r.key, value: c.put[0].value } : r)) } : c)],
  ['skips a chunk', (c) => (c.kind === 'stage' && c.put.length > 1 ? { ...c, put: c.put.slice(0, -1) } : c)],
  ['stages a row beyond the chunks', (c) => (c.kind === 'stage' ? { ...c, put: [...c.put, { key: chunkKey(1, 999), value: 'x' }] } : c)],
]) {
  test(`move: a wrong mover that ${label} — caught by the read-back: discarded, a fault, the old value in force and no row left`, T, async () => {
    const value = stateWith(padFor(3 * CHUNK_BYTES))
    const { stock, old } = await legacy(value)
    const before = (await old.read()).version
    const conn = wrapped(stock.connect(), { change })
    const res = await moveRows(conn, { entropy: ent(MOVER) })
    assert.deepEqual([res.kind, res.reason], ['fault', 'readback'], JSON.stringify(res))
    assert.ok(!conn.log.some((e) => e.op === 'commit' && e.kind === 'activate'), 'never activated')
    const all = await everything(stock.connect())
    assert.deepEqual([all.kind, all.keys], ['legacy', []])
    const s = await old.read()
    assert.equal(s.version, before, 'the old value untouched')
  })
}

// ── refusals ───────────────────────────────────────────────────────────

const refusedUnchanged = async (stock, reason, options = {}) => {
  const raw = stock.connect()
  const before = await everything(raw).catch((e) => e.code)
  const commits = stock.commitsBegun
  const res = await moveToRows(stock, { entropy: ent(MOVER), ...options })
  assert.equal(res.kind, 'refused', JSON.stringify(res))
  assert.equal(res.reason, reason)
  assert.deepEqual(await everything(raw).catch((e) => e.code), before, 'token and rows unchanged')
  assert.equal(stock.commitsBegun, commits, 'no commit began')
  return res
}

test('move: refused with nothing written — empty, records of another format, damaged stocks, an old value that does not decode, a page budget no chunk fits; records of this format is `already`', T, async () => {
  await refusedUnchanged(rowsStock(), 'empty')
  {
    const stock = rowsStock()
    await stock.seed(emptyState(CODEC))
    const top = await stock.connect().readHead()
    const res = await moveToRows(stock, { entropy: ent(MOVER) })
    assert.deepEqual(res, { kind: 'already', version: top.version })
    await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), format: 'test-chunks-2' }) })
    assert.match((await refusedUnchanged(stock, 'format')).why, /unknown format/)
  }
  for (const [label, make] of [
    ['drop-lock', async () => { const s = rowsStock(); await s.seed(emptyState(CODEC)); s.connect().damage('drop-lock'); return s }],
    ['drop-head', async () => { const s = rowsStock(); await s.seed(emptyState(CODEC)); s.connect().damage('drop-head'); return s }],
    ['stray-row', async () => { const { stock } = await legacy(emptyState(CODEC)); stock.connect().damage('stray-row'); return stock }],
  ]) {
    const stock = await make()
    assert.match((await refusedUnchanged(stock, 'damaged')).why, /damaged/, label)
  }
  for (const [label, value, code] of [
    ['broken JSON', '{"codec":', 'not-json'],
    ['a newer codec', { ...emptyState(CODEC), codec: CODEC + 1 }, 'codec-newer'],
    ['the lock written by an old port', ROWS_LOCK, 'codec-newer'],
    ['codec 1', { codec: 1 }, 'codec-unknown'],
  ]) {
    const { stock } = await legacy(value)
    assert.match((await refusedUnchanged(stock, 'undecodable')).why, new RegExp(code), label)
  }
  {
    const { stock } = await legacy(stateWith(2000))
    await refusedUnchanged(stock, 'capacity', { pageBytes: 1000 })
  }
})

// ── capacity ───────────────────────────────────────────────────────────

test('move: page boundaries — 21 full chunks with their progress fit one stage, 22 never, though a commit carries more; a text of 21 chunks is one stage, of 22 two (21 and 1); the progress is counted', T, async () => {
  const full = 'x'.repeat(CHUNK_BYTES)
  const progress = stageProgress(mark(MOVER), 22, 'f'.repeat(64), 22)
  const measure = (n) => recordCommitMeasure('x', { kind: 'stage', progress, put: Array.from({ length: n }, (_, i) => ({ key: chunkKey(1, i), value: full })) }).bytes
  assert.ok(measure(21) <= MOVE_STAGE_BYTES)
  assert.ok(measure(22) > MOVE_STAGE_BYTES && measure(22) <= RECORD_LIMITS.commitBytes)
  for (const [n, pages] of [[21, [21]], [22, [21, 1]]]) {
    const value = stateWith(padFor(n * CHUNK_BYTES))
    assert.equal(chunksOf(encodeState(value)).length, n)
    const { stock } = await legacy(value)
    const conn = wrapped(stock.connect())
    const res = await moveRows(conn, { entropy: ent(MOVER) })
    assert.equal(res.kind, 'moved')
    assert.deepEqual(conn.log.filter((e) => e.op === 'commit' && e.kind === 'stage').map((e) => e.put), pages)
    await holdsExactly(stock, moved(value))
  }
  // the progress counted: a budget of exactly two chunks with their progress takes two, one byte less takes one
  const chunks = ['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)]
  const at = (k) => stageProgress('m', 3, 'f'.repeat(64), k)
  const two = recordCommitMeasure('x', { kind: 'stage', progress: at(2), put: chunks.slice(0, 2).map((value, i) => ({ key: chunkKey(1, i), value })) }).bytes
  assert.deepEqual(stagePages(chunks, at, two).map((p) => p.length), [2, 1])
  assert.deepEqual(stagePages(chunks, at, two - 1).map((p) => p.length), [1, 1, 1])
  assert.equal(stagePages(chunks, at, 100), null)
})

/** the planning as it was, the whole page measured again for every chunk: the reference */
function plainStagePages (chunks, progressAt, budget) {
  const pages = []
  const fits = (rows, staged) => {
    const m = recordCommitMeasure('x', { kind: 'stage', progress: progressAt(staged), put: rows })
    return m.bytes <= budget && m.rows <= MOVE_STAGE_ROWS
  }
  let i = 0
  while (i < chunks.length) {
    const page = [{ key: chunkKey(1, i), value: chunks[i] }]
    if (!fits(page, i + 1)) return null
    let j = i + 1
    while (j < chunks.length) {
      const more = [...page, { key: chunkKey(1, j), value: chunks[j] }]
      if (!fits(more, j + 1)) break
      page.push(more[more.length - 1])
      j++
    }
    pages.push(page)
    i = j
  }
  return pages
}

test('move: the stage pages are those of the planning that measured each page whole, over generated chunks, progress texts and budgets; and a page ends at the rows of a stage, not of a commit', T, () => {
  let seed = 11
  const R = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n) }
  const seen = { none: 0, one: 0, many: 0, exact: 0 }
  for (let i = 0; i < 1500; i++) {
    const chunks = Array.from({ length: R(30) }, () => ['a', 'é', '€', '😀', '"'][R(5)].repeat(R(60)))
    // a progress that grows with what is staged, by digits as the real one, by a step, or shrinks
    const at = [(k) => stageProgress('m', chunks.length, 'f'.repeat(64), k), (k) => 'p'.repeat(k > 5 ? 90 : 1), (k) => '€'.repeat(Math.max(0, 40 - k))][R(3)]
    // every third budget is exactly what some run of chunks from the start measures
    let budget = 1 + R(900)
    if (i % 3 === 0 && chunks.length) { const k = 1 + R(chunks.length); budget = recordCommitMeasure('x', { kind: 'stage', progress: at(k), put: chunks.slice(0, k).map((value, c) => ({ key: chunkKey(1, c), value })) }).bytes; seen.exact++ }
    const want = plainStagePages(chunks, at, budget), got = stagePages(chunks, at, budget)
    assert.deepEqual(got, want, `${i}: ${chunks.length} chunks, budget ${budget}`)
    seen[want === null ? 'none' : want.length < 2 ? 'one' : 'many']++
  }
  assert.ok(Object.values(seen).every((n) => n > 100), JSON.stringify(seen))
  const most = MOVE_STAGE_ROWS - 1
  assert.deepEqual(stagePages(Array(most + 5).fill(''), () => 'p', RECORD_LIMITS.commitBytes).map((p) => p.length), [most, 5])
  // a chunk no request may carry is refused as before
  for (const plan of [plainStagePages, stagePages]) assert.throws(() => plan(['a\ud800'], () => 'p', 1000), TypeError)
})

// ── the public entrances ───────────────────────────────────────────────

test('move: the public entrances still refuse rows and know no move; createRowsEngine still refuses legacy and moving; moveToRows takes only a stock rowsStock() made', T, async () => {
  assert.equal(root.moveToRows, undefined)
  assert.equal(root.moveRows, undefined)
  const records = new InMemoryRecordStore()
  await assert.rejects(createHolder({ records, keys }), TypeError)
  await assert.rejects(createEngine({ records, keys }, []), TypeError)
  await assert.rejects(moveToRows(records, { entropy: ent(MOVER) }), TypeError)
  await assert.rejects(moveToRows({ connect: () => records, calls: [] }, { entropy: ent(MOVER) }), TypeError)
  assert.equal(records.commitsBegun, 0)
  const { stock } = await legacy(emptyState(CODEC))
  await assert.rejects(createRowsEngine({ keys, entropy: ent(1) }, [], {}, { stock }), (e) => e instanceof InfraError && /legacy/.test(e.message))
  const raw = stock.connect()
  const top = await raw.readHead()
  assert.equal((await raw.commit(top.version, { kind: 'stage', progress: 'p', put: [{ key: chunkKey(1, 0), value: '{}' }] })).ok, true)
  await assert.rejects(createRowsEngine({ keys, entropy: ent(1) }, [], {}, { stock }), (e) => e instanceof InfraError && /moving/.test(e.message))
})

// ── review of #397: ownership never from an id, success from the activation ──

/** A mover with the shared mark MOVER that stops before its `pauseAt`-th call until released. */
function pausable (stock, pauseAt, hooks = {}, options = {}) {
  const reached = gate(), release = gate()
  const conn = wrapped(stock.connect(), {
    ...hooks,
    before: async (e, i) => { if (hooks.before) await hooks.before(e, i); if (i === pauseAt) { reached.open(); await release.p } },
  })
  const result = moveRows(conn, { entropy: ent(MOVER), ...options })
  const stopped = Promise.race([reached.p.then(() => 'paused'), result.then(() => 'done')])
  return { conn, result, stopped, release: release.open }
}

test('move (review 1): two movers with the SAME marks and ids, interleaved at every call of each (before the first stage, between stages, before and during the read-back, before the activation, during the confirmation), both release orders — never two `moved`; the other ends already, refused or busy; the stock ends moved', T, async () => {
  const options = { pageBytes: recordCommitMeasure('x', { kind: 'stage', progress: stageProgress(mark(MOVER), 2, 'f'.repeat(64), 2), put: [{ key: chunkKey(1, 0), value: 'x'.repeat(CHUNK_BYTES) }] }).bytes, pageSize: 1 }
  const value = stateWith(padFor(2 * CHUNK_BYTES))
  const text = moved(value)
  const probe = await legacy(value)
  const clean = wrapped(probe.stock.connect())
  assert.equal((await moveRows(clean, { entropy: ent(MOVER), ...options })).kind, 'moved')
  const n = clean.log.length
  assert.deepEqual(clean.log.map(fmt), ['readHead', 'stage:ok', 'stage:ok', 'scan', 'scan', 'activate:ok', 'readHead', 'scan', 'scan'])
  const seen = new Set()
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (const order of ['A first', 'B first']) {
        const { stock } = await legacy(value)
        const a = pausable(stock, i, {}, options)
        assert.equal(await a.stopped, 'paused')
        const b = pausable(stock, j, {}, options)
        await b.stopped
        const [x, y] = order === 'A first' ? [a, b] : [b, a]
        x.release(); const rx = await x.result
        y.release(); const ry = await y.result
        const [ra, rb] = order === 'A first' ? [rx, ry] : [ry, rx]
        const label = `A at ${i} (${fmt(a.conn.log[i] ?? {})}), B at ${j}, ${order}: ${JSON.stringify([ra, rb].map((r) => [r.kind, r.reason]))}`
        unchangedUnlessSaid(ra, a.conn.log, `A ${label}`)
        unchangedUnlessSaid(rb, b.conn.log, `B ${label}`)
        const winners = [ra, rb].filter((r) => r.kind === 'moved')
        assert.ok(winners.length <= 1, `never two moved: ${label}`)
        for (const r of [ra, rb]) {
          assert.ok(['moved', 'already', 'busy'].includes(r.kind) || (r.kind === 'refused' && r.reason === 'moving') || (r.kind === 'fault' && r.changed === true), label)
        }
        seen.add([ra, rb].map((r) => r.kind).sort().join('+'))
        if (winners.length === 0) {
          // both stopped short of an activation (one refused while the other was paused, the other refused after it)
          assert.equal((await recover(stock, ent(MOVER + 1))).kind, 'moved', label)
          await holdsExactly(stock, text, [`${mark(MOVER + 1)}.0`])
        } else {
          await holdsExactly(stock, text)
        }
      }
    }
  }
  assert.ok(seen.has('already+moved') && seen.has('moved+refused'), [...seen].join(', '))
})

test('move (review 1): the review\'s reproduction — A paused before its activation, B with the same mark refuses and leaves A\'s rows; after A\'s move a call with the same mark is `already`, never a second `moved` with zero stages', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const a = pausable(stock, 2) // readHead, stage, [activate]
  assert.equal(await a.stopped, 'paused')
  assert.deepEqual(a.conn.log.map(fmt).slice(0, 2), ['readHead', 'stage:ok'])
  const mid = await everything(stock.connect())
  const rb = await moveToRows(stock, { entropy: ent(MOVER) })
  assert.deepEqual([rb.kind, rb.reason], ['refused', 'moving'])
  assert.deepEqual(await everything(stock.connect()), mid, 'A\'s staged rows untouched')
  a.release()
  const ra = await a.result
  assert.equal(ra.kind, 'moved')
  assert.deepEqual(await moveToRows(stock, { entropy: ent(MOVER) }), { kind: 'already', version: ra.version })
  await holdsExactly(stock, moved(value))
})

test('move (review 1): an old-port write makes the first mover clear and begin again while a second mover with the same mark waits at every one of its calls — never two `moved`, never a live move cleared without the statement', T, async () => {
  const options = { pageSize: 1 }
  const v1 = stateWith(2000, 'first'), v2 = stateWith(2000, 'other')
  const probe = await legacy(v1)
  let w = false
  const clean = wrapped(probe.stock.connect(), { before: async (e) => { if (e.op === 'commit' && e.kind === 'activate' && !w) { w = true; const s = await probe.old.read(); await probe.old.commit(s.version, v2) } } })
  assert.equal((await moveRows(clean, { entropy: ent(MOVER), ...options })).kind, 'moved')
  assert.ok(clean.log.some((e) => e.op === 'commit' && e.kind === 'discard'))
  const n = clean.log.length
  for (let i = 0; i < n; i++) {
    for (const j of [0, 1, 2]) {
      const { stock, old } = await legacy(v1)
      let written = false
      const a = pausable(stock, i, { before: async (e) => { if (e.op === 'commit' && e.kind === 'activate' && !written) { written = true; const s = await old.read(); await old.commit(s.version, v2) } } }, options)
      await a.stopped
      const b = pausable(stock, j, {}, options)
      await b.stopped
      a.release(); const ra = await a.result
      b.release(); const rb = await b.result
      const label = `A at ${i}, B at ${j}: ${JSON.stringify([[ra.kind, ra.reason], [rb.kind, rb.reason]])}`
      unchangedUnlessSaid(ra, a.conn.log, `A ${label}`)
      unchangedUnlessSaid(rb, b.conn.log, `B ${label}`)
      assert.ok([ra, rb].filter((r) => r.kind === 'moved').length <= 1, label)
      const top = await stock.connect().readHead()
      if (top.kind === 'records') {
        const got = await loadRows(stock.connect(), null)
        assert.equal(got.kind, 'loaded', label)
      } else {
        assert.equal((await recover(stock, ent(MOVER + 1))).kind, 'moved', label)
      }
    }
  }
})

// writes on the stock after the activation: none of them turns the move into a fault
const noteOf = (raw, note) => ({ ...raw, profile: { ...raw.profile, body: { ...raw.profile.body, note } } })

/** a regular rows write of a second connection through prepareRowsWrite, carrying every listed attempt */
async function rowsWrite (conn, note, attempt = 'f00d.0') {
  const { baseOf, prepareRowsWrite } = await import('../dist/rows-write.js')
  const { encodeKeeping } = await import('../dist/codec.js')
  const got = await loadRows(conn, null)
  assert.equal(got.kind, 'loaded')
  const next = decodeState(noteOf(got.raw, note))
  const p = await prepareRowsWrite({ records: conn, base: baseOf(got), encoded: encodeKeeping(next), codec: next.codec, commitSeq: next.commitSeq, attempt, settled: [] })
  assert.equal(p.ok, true)
  const r = await p.call()
  assert.equal(r.ok, true)
  return r.version
}

test('move (review 2): a regular rows write and an engine act of a second connection right after the activation, before the confirmation — the move is `moved` (moved-on), never a fault', T, async () => {
  for (const which of ['rows write', 'engine act', 'engine act, attempt taken over']) {
    const value = stateWith(2000)
    const { stock } = await legacy(value)
    const conn = wrapped(stock.connect(), {
      after: async (e) => {
        if (e.op === 'commit' && e.kind === 'activate' && e.end === 'ok') {
          if (which === 'rows write') await rowsWrite(stock.connect(), 'foreign')
          else {
            const { engine } = await createRowsEngine({ keys, entropy: ent(1) }, [mod], {}, { stock, ...(which.endsWith('over') ? { predecessorEnded: true } : {}) })
            assert.equal((await engine.act('o.note', { text: 'foreign' }, T0, { actId: 'f1' })).ok, true)
          }
        }
      },
    })
    const res = await moveRows(conn, { entropy: ent(MOVER) })
    assert.deepEqual([res.kind, res.check], ['moved', 'moved-on'], which)
    const got = await loadRows(stock.connect(), null)
    assert.equal(got.raw.profile.body.note, 'foreign', which)
    assert.notEqual(got.version, res.version)
  }
})

test('move (review 2, CodeRabbit): nine append-only writes of a second connection, one before each scan of the confirmation, and a read that fails there — `moved`, never a postcondition fault; the stock loads afterwards', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const other = stock.connect()
  let activated = false, appended = 0
  const conn = wrapped(stock.connect(), {
    before: async (e) => {
      if (activated && e.op === 'scan') await rewrite(other, { put: [{ key: `l/x${++appended}`, value: 'x' }] })
    },
    after: async (e) => { if (e.op === 'commit' && e.kind === 'activate' && e.end === 'ok') activated = true },
  })
  const res = await moveRows(conn, { entropy: ent(MOVER) })
  assert.deepEqual([res.kind, res.check], ['moved', 'moved-on'])
  assert.equal(appended, 9, 'the confirmation met a write before each of its nine loads')
  assert.equal((await loadRows(stock.connect(), null)).kind, 'loaded')
  // a read that fails after the activation
  const s2 = (await legacy(value)).stock
  const raw = s2.connect()
  const c2 = wrapped(s2.connect(), { after: async (e) => { if (e.op === 'commit' && e.kind === 'activate') raw.failRead() } })
  const r2 = await moveRows(c2, { entropy: ent(MOVER) })
  assert.deepEqual([r2.kind, r2.check], ['moved', 'moved-on'])
  await holdsExactly(s2, moved(value))
})

test('move (review 2): `unknown` written at the activation, then a foreign write before the call reads again — `moved` by its attempt and row under one token, the text not compared; an opening that took the attempt over leaves a fault (already, changed)', T, async () => {
  for (const which of ['rows write', 'engine act', 'engine act, attempt taken over']) {
    const value = stateWith(2000)
    const { stock } = await legacy(value)
    const raw = stock.connect()
    const conn = wrapped(stock.connect(), {
      before: (e) => { if (e.op === 'commit' && e.kind === 'activate') raw.fail({ end: 'unknown', written: true }) },
      after: async (e) => {
        if (e.op === 'commit' && e.kind === 'activate') {
          if (which === 'rows write') await rowsWrite(stock.connect(), 'foreign')
          else {
            const { engine } = await createRowsEngine({ keys, entropy: ent(1) }, [mod], {}, { stock, ...(which.endsWith('over') ? { predecessorEnded: true } : {}) })
            assert.equal((await engine.act('o.note', { text: 'foreign' }, T0, { actId: 'f1' })).ok, true)
          }
        }
      },
    })
    const res = await moveRows(conn, { entropy: ent(MOVER) })
    // the attempt was taken over: the call cannot say who activated, and it had changed the stock (#399): a fault
    if (which.endsWith('over')) assert.deepEqual([res.kind, res.reason, res.changed], ['fault', 'already', true], which)
    else assert.deepEqual([res.kind, res.check], ['moved', 'attempt'], which)
    assert.equal((await loadRows(stock.connect(), null)).raw.profile.body.note, 'foreign')
  }
})

test('move (review 1): A\'s first stage ends `unknown` (not written) and B with the same mark stages on the same legacy token before A reads again — A cannot tell the move from its own: it stops (fault unknown) and B\'s live move is untouched and activates', T, async () => {
  for (const written of [false, true]) {
    const value = stateWith(2000)
    const { stock } = await legacy(value)
    const raw = stock.connect()
    let b = null, mid = null
    const a = wrapped(stock.connect(), {
      before: (e) => { if (e.op === 'commit' && e.kind === 'stage') raw.fail({ end: 'unknown', written }) },
      after: async (e) => {
        if (e.op === 'commit' && e.kind === 'stage' && b === null) {
          b = pausable(stock, 2) // readHead, stage, [activate]
          await b.stopped
          mid = await everything(stock.connect())
        }
      },
    })
    const ra = await moveRows(a, { entropy: ent(MOVER) })
    assert.deepEqual([ra.kind, ra.reason], ['fault', 'unknown'], `written ${written}`)
    assert.deepEqual(await everything(stock.connect()), mid, 'A touched nothing after its unknown stage')
    b.release()
    const rb = await b.result
    if (written) {
      // A's stage landed: B met A's move and refused; neither activated, and a call under the statement moves it
      assert.deepEqual([rb.kind, rb.reason], ['refused', 'moving'])
      assert.equal((await recover(stock, ent(MOVER + 1))).kind, 'moved')
      await holdsExactly(stock, moved(value), [`${mark(MOVER + 1)}.0`])
    } else {
      assert.equal(rb.kind, 'moved', 'B\'s live move was not cleared')
      await holdsExactly(stock, moved(value))
    }
  }
})

// ── #399 and the split of roles: the mover clears only its own chain; clearMove only the version observed ──

const BROKEN = '{"codec":'

/** a stock whose old value is `value`, with `n` small rows staged beside it by an earlier mover (another mark) */
async function leftOver (value, n = 1) {
  const { stock, old } = await legacy(value)
  const raw = stock.connect()
  const top = await raw.readHead()
  const put = Array.from({ length: n }, (_, i) => ({ key: chunkKey(1, i), value: `{${i}` }))
  assert.equal((await raw.commit(top.version, { kind: 'stage', progress: stageProgress(mark(3), n, 'f'.repeat(64), n), put })).ok, true)
  return { stock, old, raw, version: (await raw.readHead()).version }
}

/** clearMove on a wrapped connection of `stock` (the private function, for its call log) */
const { clearMoveRows } = await import('../dist/rows-clear.js')
const clearOn = (stock, version, hooks, options = {}) => {
  const conn = wrapped(stock.connect(), hooks)
  return { conn, result: clearMoveRows(conn, { expectedMovingVersion: version, predecessorEnded: true, ...options }) }
}

test('move (#399): an old value that does not decode, unchanged legacy (broken JSON, a newer codec) — refused, the stock identical, no commit begun', T, async () => {
  for (const value of [BROKEN, { ...emptyState(CODEC), codec: CODEC + 1 }]) {
    const { stock } = await legacy(value)
    const conn = wrapped(stock.connect())
    const before = await everything(stock.connect()), commits = stock.commitsBegun
    const res = await moveRows(conn, { entropy: ent(MOVER) })
    assert.deepEqual([res.kind, res.reason], ['refused', 'undecodable'])
    unchangedUnlessSaid(res, conn.log)
    assert.deepEqual(await everything(stock.connect()), before)
    assert.equal(stock.commitsBegun, commits)
  }
})

test('move (#399): the reproduction — a dead mover\'s staged rows beside an old value that no longer decodes: the mover refuses the moving stock and clearMove refuses the undecodable value; both untouched, no commit begun', T, async () => {
  const { stock, old } = await leftOver(stateWith(2000))
  const s = await old.read()
  assert.equal((await old.commit(s.version, BROKEN)).ok, true)
  const before = await everything(stock.connect()), commits = stock.commitsBegun
  assert.equal(before.kind, 'moving')
  const conn = wrapped(stock.connect())
  const res = await moveRows(conn, { entropy: ent(MOVER) })
  assert.deepEqual([res.kind, res.reason], ['refused', 'moving'])
  unchangedUnlessSaid(res, conn.log)
  const c = await clearMove(stock, { expectedMovingVersion: before.version, predecessorEnded: true })
  assert.deepEqual([c.kind, c.reason], ['refused', 'undecodable'])
  assert.deepEqual(await everything(stock.connect()), before)
  assert.equal(stock.commitsBegun, commits)
})

test('move (#399): the mover\'s own rows cleared after an old-port write of a value that does not decode — a fault naming the reason (changed), never refused; the stock legacy with that value and no rows', T, async () => {
  const { stock, old } = await legacy(stateWith(2000))
  let written = false
  const conn = wrapped(stock.connect(), {
    before: async (e) => { if (e.op === 'commit' && e.kind === 'activate' && !written) { written = true; const s = await old.read(); assert.equal((await old.commit(s.version, BROKEN)).ok, true) } },
  })
  const res = await moveRows(conn, { entropy: ent(MOVER) })
  assert.deepEqual([res.kind, res.reason, res.changed], ['fault', 'undecodable', true])
  unchangedUnlessSaid(res, conn.log)
  assert.deepEqual(conn.log.filter((e) => e.op === 'commit').map(fmt), ['stage:ok', 'activate:conflict', 'discard:ok'])
  const all = await everything(stock.connect())
  assert.deepEqual([all.kind, all.keys, all.state], ['legacy', [], jcs(BROKEN)])
})

test('move (review of 111d3fc): a mover B stages in the after-hook of clearMove\'s final discard — clearMove returns `cleared` at once and touches nothing more; B\'s rows untouched; a later moveToRows refuses the moving stock; B activates with its rows unchanged', T, async () => {
  for (const pages of [1, 2]) {
    const value = stateWith(2000)
    const { stock, version } = await leftOver(value, pages)
    let b = null, mid = null
    const { conn, result } = clearOn(stock, version, {
      after: async (e) => {
        if (e.op === 'commit' && e.kind === 'discard' && e.progress === null && e.end === 'ok' && b === null) {
          b = pausable(stock, 2) // B: readHead, stage, [activate]
          assert.equal(await b.stopped, 'paused')
          mid = await everything(stock.connect())
        }
      },
    }, { pageSize: 1 })
    const c = await result
    assert.deepEqual(c, { kind: 'cleared', pages })
    const after = conn.log.findIndex((e) => e.op === 'commit' && e.progress === null)
    assert.equal(after, conn.log.length - 1, 'nothing after the final discard')
    assert.equal(mid.kind, 'moving')
    assert.deepEqual(await everything(stock.connect()), mid, 'B\'s rows untouched')
    await refusedUnchanged(stock, 'moving', { entropy: ent(7) })
    b.release()
    assert.equal((await b.result).kind, 'moved')
    await holdsExactly(stock, moved(value))
  }
})

test('move (Astra\'s entry race): legacy, no mover alive; A paused before its first read, B stages; A resumes — A refuses the moving stock and never clears B; B activates with its rows unchanged', T, async () => {
  for (const same of [false, true]) {
    const value = stateWith(2000)
    const { stock } = await legacy(value)
    const a = pausable(stock, 0) // before its first readHead
    assert.equal(await a.stopped, 'paused')
    const bg = gate(), bat = gate()
    const bconn = wrapped(stock.connect(), { before: async (e) => { if (e.op === 'scan') { bat.open(); await bg.p } } })
    const pb = moveRows(bconn, { entropy: ent(same ? MOVER : 2) })
    await bat.p // B staged, held before its read-back
    const mid = await everything(stock.connect())
    assert.equal(mid.kind, 'moving')
    a.release()
    const ra = await a.result
    assert.deepEqual([ra.kind, ra.reason], ['refused', 'moving'], `same marks ${same}`)
    unchangedUnlessSaid(ra, a.conn.log)
    assert.deepEqual(await everything(stock.connect()), mid, 'B\'s rows untouched')
    bg.open()
    assert.equal((await pb).kind, 'moved')
    await holdsExactly(stock, moved(value), [`${mark(same ? MOVER : 2)}.0`])
  }
})

test('clearMove: a stale observation — an old-port write moved the token; another cleaner finished; another cleaner finished and a new mover staged — refused, nothing touched, no commit begun', T, async () => {
  const cases = {
    'an old-port write': async (stock, old) => { const s = await old.read(); assert.equal((await old.commit(s.version, stateWith(2000, 'other'))).ok, true) },
    'another cleaner finished': async (stock, old, version) => { assert.equal((await clearMove(stock, { expectedMovingVersion: version, predecessorEnded: true })).kind, 'cleared') },
    'another cleaner finished, a new mover staged': async (stock, old, version) => {
      assert.equal((await clearMove(stock, { expectedMovingVersion: version, predecessorEnded: true })).kind, 'cleared')
      const raw = stock.connect()
      const top = await raw.readHead()
      assert.equal((await raw.commit(top.version, { kind: 'stage', progress: 'new mover', put: [{ key: chunkKey(1, 0), value: '{n' }] })).ok, true)
    },
  }
  for (const [label, act] of Object.entries(cases)) {
    const { stock, old, version } = await leftOver(stateWith(2000), 2)
    await act(stock, old, version)
    const before = await everything(stock.connect()), commits = stock.commitsBegun
    const c = await clearMove(stock, { expectedMovingVersion: version, predecessorEnded: true })
    assert.equal(c.kind, 'refused', label)
    assert.equal(c.reason, before.kind === 'moving' ? 'stale' : 'not-moving', label)
    assert.deepEqual(await everything(stock.connect()), before, label)
    assert.equal(stock.commitsBegun, commits, label)
  }
})

test('clearMove: every fault of the reference at each discard page — stops at once, says whether anything may have changed; a fresh observation and clearMove complete', T, async () => {
  for (let at = 0; at < 3; at++) {
    for (const fault of FAULTS) {
      const label = `page ${at} ${JSON.stringify(fault)}`
      const { stock, raw, version } = await leftOver(stateWith(2000), 3)
      let n = 0
      const { conn, result } = clearOn(stock, version, { before: (e) => { if (e.op === 'commit' && n++ === at) raw.fail(fault) } }, { pageSize: 1 })
      const c = await result
      const commits = conn.log.filter((e) => e.op === 'commit')
      assert.equal(commits.length, at + 1, `${label}: nothing after the fault`)
      const isUnknown = fault.end === 'unknown'
      assert.equal(c.kind, 'stopped', label)
      assert.equal(c.reason, isUnknown ? 'unknown' : 'failed', label)
      assert.equal(c.changed, isUnknown || at > 0, label)
      assert.equal(c.pages, at, label)
      const top = await stock.connect().readHead()
      if (top.kind === 'moving') {
        assert.equal((await clearMove(stock, { expectedMovingVersion: top.version, predecessorEnded: true })).kind, 'cleared', label)
      }
      const all = await everything(stock.connect())
      assert.deepEqual([all.kind, all.keys], ['legacy', []], label)
    }
  }
})

test('clearMove: predecessorEnded: true and the observed version are required — a TypeError before anything is read', T, async () => {
  const { stock, version } = await leftOver(stateWith(2000))
  for (const options of [{ expectedMovingVersion: version }, { expectedMovingVersion: version, predecessorEnded: 'yes' }, { expectedMovingVersion: version, predecessorEnded: false }, { predecessorEnded: true }, { expectedMovingVersion: '', predecessorEnded: true }]) {
    await assert.rejects(clearMove(stock, options), TypeError, JSON.stringify(options))
  }
  await assert.rejects(clearMove(new InMemoryRecordStore(), { expectedMovingVersion: version, predecessorEnded: true }), TypeError, 'a stock rowsStock() made')
  assert.equal((await stock.connect().readHead()).version, version)
})

test('move (found by the schedules): A\'s activation ends `unknown` and was not written; A reads its own move, clears it; B with the same marks moves and activates — A never reports `moved` for B\'s activation (the memory of its unknown activation ends at the first head that is not records)', T, async () => {
  const value = stateWith(2000)
  const { stock } = await legacy(value)
  const raw = stock.connect()
  let b = null
  const a = wrapped(stock.connect(), {
    before: (e) => { if (e.op === 'commit' && e.kind === 'activate' && b === null) raw.fail({ end: 'unknown', written: false }) },
    after: async (e) => {
      if (e.op === 'commit' && e.kind === 'discard' && e.progress === null && e.end === 'ok' && b === null) {
        b = await moveRows(wrapped(stock.connect()), { entropy: ent(MOVER) })
      }
    },
  })
  const ra = await moveRows(a, { entropy: ent(MOVER) })
  assert.equal(b.kind, 'moved')
  assert.notEqual(ra.kind, 'moved', JSON.stringify(ra))
  assert.deepEqual([ra.kind, ra.reason, ra.changed], ['fault', 'already', true])
  await holdsExactly(stock, moved(value))
})
