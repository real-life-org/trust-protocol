// rows-move-logical: the move of a one-value stock into the logical rows TEST format (src/rows-move-logical.ts), through
// `moveToLogicalRows` and `clearMoveOn` of `./testing` and, where a test needs a seam, through the private `moveLogical`,
// over connections wrapped by the test. The wrapper only records and interleaves; every judgement is made after the run
// (build rule 18).
//
// What must hold after ANY interruption and a reopening (`oneInForce`): exactly one of the two stocks is in force and
// readable. Either the old value opens through the old port and the format refuses the stock, or the rows open and an old
// library refuses the lock, and an old library's write made before is not taken.
//
// The enumeration is that of rows-move.test.mjs, case by case, and beside it: a wrong cut, an activation that writes more
// than it should, a mover that dies before each of its calls, a failing read at each read, a failing WebCrypto, progress,
// counters, what a host is told, and the acts of a holder on a moved stock. All interruptions are simulated, over the
// reference store in memory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createEngine } from '../dist/engine.js'
import { InfraError, StateCodecError, createHolder, seedKeys } from '../dist/index.js'
import * as root from '../dist/index.js'
import { CODEC, decodeState, encodeState } from '../dist/codec.js'
import { InMemoryRecordStore, InMemoryStore, clearMoveOn, createLogicalHolderOn, emptyState, moveToLogicalRows, scriptedEntropy } from '../dist/testing.js'
import { createEngineOn } from '../dist/engine.js'
import { logicalRows } from '../dist/engine-logical.js'
import { jcs } from '../dist/core.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure } from '../dist/record-store.js'
import { cut } from '../dist/rows-cut.js'
import { ROWS_LOCK } from '../dist/rows-format.js'
import { RowKeys } from '../dist/rows-key.js'
import { STOCK_PAGE_BYTES, STOCK_PAGE_ROWS, loadLogical, stockPages } from '../dist/rows-logical.js'
import { moveLogical } from '../dist/rows-move-logical.js'
import { MOVE_RESTARTS, MOVE_STEPS, MoveRights } from '../dist/rows-move-rights.js'
import { canonicalParts, sameSeal, sealOf } from '../dist/rows-seal.js'
import { TURN_WORK, drained, inTurns } from '../dist/util-turn.js'
import { SCENARIOS, stocks } from './delta-stock.mjs'
import { run as drive } from './engine-model-drive.mjs'
import { rewrite } from './rows-fixture.mjs'
import { checkOf, contentsOf, envelope, key, opened, otherRowKey, pairsOf, rewriteRooted, rootsSeen, rowKey, under } from './rows-logical-fixture.mjs'
import { modelRoot } from './rows-tree-model.mjs'
import { hub, pendingOf, stockOf, WHEN } from './rows-per-act-fixture.mjs'

const T = { timeout: 600_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-20T10:00:00Z')
const mark = (n) => Buffer.alloc(16, n).toString('hex')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const MOVER = 40
const moverAttempt = `${mark(MOVER)}.0`
/** many small stages, small scan pages */
const SMALL = Object.freeze({ pageBytes: 3000, pageSize: 30 })
const LOAD_CALLS = 6 // of a small stock: the head, three gaps, two families (rows-logical-fixture.mjs LOAD)

const stateWith = (note, pad = 500) => ({ ...emptyState(CODEC), commitSeq: '7', lastWhen: T0 - 1000, profile: { body: { note, zpad: 'x'.repeat(pad) }, revision: '1' } })
/** the canonical text a value is moved as */
const textOf = (value) => encodeState(decodeState(value))

/** a record store whose one value is `value`, written through the old port */
async function legacy (value) {
  const root = new InMemoryRecordStore()
  const old = root.connect().oldPort()
  assert.equal((await old.commit(null, value)).ok, true)
  return { root, old }
}
const overwrite = async (old, value) => { const s = await old.read(); return old.commit(s.version, value) }

/** a connection that records each call as it enters; the test acts before and after it, and changes a request or an answer */
function wrapped (conn, { before, after, change, answer } = {}) {
  const log = []
  const run = async (entry, fn) => {
    log.push(entry)
    if (before) await before(entry, log.length - 1)
    let out, err
    try { out = await fn() } catch (e) { err = e }
    entry.end = err === undefined ? (out?.ok === false ? out.reason : 'ok') : (err.code ?? String(err))
    if (answer && err === undefined) out = answer(entry, out)
    if (after) await after(entry, log.length - 1)
    if (err !== undefined) throw err
    return out
  }
  return {
    log,
    readHead: () => run({ op: 'readHead' }, () => conn.readHead()),
    get: (k, v) => run({ op: 'get' }, () => conn.get(k, v)),
    scan: (r, v) => run({ op: 'scan' }, () => conn.scan(r, v)),
    commit: (x, c) => {
      const c2 = change ? change(c) : c
      return run({ op: 'commit', kind: c2.kind, put: (c2.put ?? []).length, progress: c2.progress, bytes: recordCommitMeasure(x, c2).bytes, rows: recordCommitMeasure(x, c2).rows, expected: x }, () => conn.commit(x, c2))
    },
  }
}
const fmt = (e) => (e.op === 'commit' ? `${e.kind}:${e.end}` : e.op)
const isCommit = (kind) => (e) => e.op === 'commit' && (kind === undefined || e.kind === kind)
const move = async (records, options = {}, seams) => parted(await moveLogical(records, { rowKey, entropy: ent(MOVER), ...options }, seams))
/** The form of every result: the verdict and, in `stock`, the advice, each with its own members and its own `why`. */
function parted (res) {
  const { stock, ...verdict } = res
  const members = { moved: ['kind', 'version', 'rows', 'stages', 'restarts', 'check'], already: ['kind', 'version'], busy: ['kind', 'restarts'], refused: ['kind', 'reason', 'why'], fault: ['kind', 'reason', 'why', 'changed', 'cause'] }[res.kind]
  assert.deepEqual(Object.keys(verdict).filter((m) => !members.includes(m)), [], res.kind)
  assert.equal(typeof res.why, res.kind === 'refused' || res.kind === 'fault' ? 'string' : 'undefined')
  assert.deepEqual(Object.keys(stock).sort(), ['inForce', 'leftover', 'next', ...(stock.next === 'stop' ? ['why'] : [])], jcs(stock))
  return res
}
const gate = () => { let open; const p = new Promise((r) => { open = r }); return { p, open } }

/** a stock in short: small fields only (build rule 15) */
async function everything (conn) {
  const { kind, version, head, rows } = await contentsOf(conn)
  const top = await conn.readHead()
  return { kind, version: version ?? null, head, progress: top.progress ?? null, state: jcs(top.state ?? null).slice(0, 5000), rows: rows.length, digest: jcs(rows.map((r) => [r.key, r.value.length, r.value.slice(0, 200)])) }
}

/** The rows of a moved stock, judged from the format as the fixtures state it, apart from the mover. */
async function holdsExactly (root, value, attempts = [moverAttempt]) {
  const conn = root.connect(), text = textOf(value)
  const { kind, head, rows } = await contentsOf(conn)
  assert.equal(kind, 'records')
  const h = JSON.parse(head), state = rows.filter((r) => r.key.startsWith('r/'))
  assert.deepEqual([h.attempts, h.codec, h.commitSeq, h.keyCheck], [attempts, CODEC, JSON.parse(text).commitSeq, checkOf()])
  assert.deepEqual(rows.filter((r) => !r.key.startsWith('r/')).map((r) => [r.key, r.value]), attempts.map((a) => [`a/${a}`, '']).sort())
  assert.equal(h.families.r.root, modelRoot(pairsOf(state)), 'the root is that of the rows')
  assert.ok(state.every((r) => { const o = opened(r.value); return o.frag !== undefined || r.key === key(o.path.tag, ...o.path.key) }), 'every row stands at its key')
  const got = await loadLogical(conn, checkOf(), null)
  assert.equal(got.kind, 'loaded')
  assert.ok(jcs(got.state) === text, 'the rows join to the old value')
  assert.equal((await conn.oldPort().read()).state, ROWS_LOCK)
  assert.equal(new Set(state.map((r) => opened(r.value).path.tag + jcs([opened(r.value).path.key, opened(r.value).frag ?? null]))).size, state.length, 'no row of another start is left')
}

const mod = {
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { ...(state.profile.body ?? {}), note: input.text }, revision: String(BigInt(state.profile.revision) + 1n) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
  },
}
const engineOnRows = (conn, n, o = {}) => createEngineOn(logicalRows(conn, { rowKey, ...o }), { keys, entropy: ent(n) }, [mod], {})
const refusal = async (p) => { try { await p } catch (e) { return e.code ?? String(e) } return 'opened' }

/**
 * Exactly one of the two stocks is in force and readable, whatever happened: with the old value, an engine on the old port
 * opens it at `value`'s text and the format refuses the stock; with the rows, they load as `value`'s text and an engine on
 * the old port is refused the lock as newer. Reads only (an opening writes nothing). Returns which.
 */
async function oneInForce (root, value, label = '') {
  const conn = root.connect(), top = await conn.readHead(), text = textOf(value)
  const byOld = await refusal(createEngine({ store: conn.oldPort(), keys }, [mod])), byRows = await refusal(engineOnRows(root.connect(), 99))
  assert.deepEqual(await conn.readHead(), top, `${label}: an opening wrote`)
  if (top.kind === 'records') {
    assert.deepEqual([byOld, byRows], ['codec-newer', 'opened'], label)
    const got = await loadLogical(conn, checkOf(), null)
    assert.ok(got.kind === 'loaded' && jcs(got.state) === text, `${label}: the rows hold the old value`)
    return 'rows'
  }
  assert.ok(top.kind === 'legacy' || top.kind === 'moving', label)
  assert.deepEqual([byOld, byRows], ['opened', 'store-read'], label)
  assert.ok(textOf((await conn.oldPort().read()).state) === text, `${label}: the old value reads as it was`)
  return 'old-value'
}

/** What the result says to a host, held to the stock it left. */
async function told (root, res, label = '') {
  const kind = await root.connect().readHead().then((t) => t.kind, () => 'damaged')
  if (res.stock.inForce === 'old-value') assert.ok(kind === 'legacy' || kind === 'moving', `${label}: told old-value, the stock is ${kind}`)
  if (res.stock.inForce === 'rows') assert.equal(kind, 'records', label)
  if (res.stock.inForce === 'none') assert.equal(kind, 'empty', label)
  if (!res.stock.leftover) assert.notEqual(kind, 'moving', `${label}: a move is left and was not told`)
  if (res.kind === 'moved' || res.kind === 'already') assert.deepEqual([res.stock.inForce, res.stock.next, res.stock.leftover], ['rows', 'open-rows', false], label)
}
/** `refused` and `already` only where no commit of the call was accepted, or may have been */
function unchangedUnlessSaid (res, log, label = '') {
  const n = log.filter((e) => isCommit()(e) && (e.end === 'ok' || e.end === 'unknown')).length
  assert.equal(res.kind === 'refused' || res.kind === 'already' ? n : 0, 0, `${label}: ${res.kind} after ${n} accepted commits`)
}

/** what a host does once it knows every mover on the stock has ended */
async function recover (root, options = {}) {
  const top = await root.connect().readHead()
  if (top.kind === 'moving') {
    const c = await clearMoveOn(root.connect(), { expectedMovingVersion: top.version, predecessorEnded: true })
    assert.equal(c.kind, 'cleared', JSON.stringify(c))
  }
  return move(root.connect(), { entropy: ent(MOVER + 1), ...options })
}
const RECOVERED = `${mark(MOVER + 1)}.0`

// ── a small and a multi-page move, and the holder after it ─────────────

test('move: a small state in one stage — old readers refuse the lock, a holder on rows opens it, and its first act has the next commitSeq and gives the state an engine on the old value gives', T, async () => {
  for (const predecessorEnded of [false, true]) {
    const value = stateWith('first')
    const { root, old } = await legacy(value)
    const res = await moveToLogicalRows(root.connect(), { rowKey, entropy: ent(MOVER) })
    const rows = cut(decodeState(value)).length
    assert.deepEqual(res, { kind: 'moved', version: res.version, rows, stages: 1, restarts: 0, check: 'text', stock: { inForce: 'rows', next: 'open-rows', leftover: false } })
    await holdsExactly(root, value)
    assert.equal(await oneInForce(root, value), 'rows')
    assert.throws(() => decodeState(ROWS_LOCK), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
    const engine = await engineOnRows(root.connect(), 1, { predecessorEnded })
    const before = await engine.snapshot()
    assert.deepEqual([before.commitSeq, before.state.lastWhen], ['7', T0 - 1000], 'the counters where the one value stood')
    const heard = []
    engine.subscribe((c) => heard.push(c.commitSeq))
    assert.equal((await engine.act('o.note', { text: 'after' }, T0, { actId: 'm1' })).ok, true)
    const reference = await (async () => { const store = new InMemoryStore(); await store.commit(null, value); return createEngine({ store, keys, entropy: ent(1) }, [mod]) })()
    await reference.act('o.note', { text: 'after' }, T0, { actId: 'm1' })
    const a = await engine.snapshot(), b = await reference.snapshot()
    assert.ok(jcs(a.state) === jcs(b.state), 'the same state as on the old value after the same act')
    assert.deepEqual([a.commitSeq, a.state.lastWhen, heard], ['8', T0, ['8']])
    // an opening carries an attempt it does not own, unless told that its predecessor ended
    assert.deepEqual(JSON.parse((await root.connect().readHead()).head).attempts, predecessorEnded ? [`${mark(1)}.0`] : [moverAttempt, `${mark(1)}.0`])
    // an old library that read before the move does not write after it
    assert.equal((await old.commit('s1', value)).ok, false)
  }
})

test('move: stages of real size — a state of over 8 MiB in three stages, each within 4 MiB and 2,000 rows with its progress counted, in key order over all of them; every stage has an id of its own', T, async () => {
  const value = stateWith('large', 0)
  value.profile.body.zpad = 'x'.repeat(8.5 * 1024 * 1024)
  const { root } = await legacy(value)
  const conn = wrapped(root.connect())
  const res = await move(conn)
  assert.deepEqual([res.kind, res.stages, res.check], ['moved', 3, 'text'])
  const staged = conn.log.filter(isCommit('stage'))
  assert.ok(staged.every((e) => e.bytes <= STOCK_PAGE_BYTES && e.rows <= STOCK_PAGE_ROWS), jcs(staged.map((e) => [e.bytes, e.rows])))
  assert.ok(staged[0].bytes > STOCK_PAGE_BYTES - 200 * 1024 || staged[1].bytes > STOCK_PAGE_BYTES - 200 * 1024, 'a stage is filled')
  await holdsExactly(root, value)
  const ids = (await contentsOf(root.connect())).rows.filter((r) => r.key.startsWith('r/')).map((r) => opened(r.value).id)
  assert.deepEqual([...new Set(ids)], [1, 2, 3].map((n) => `${mark(MOVER)}.${n}`), 'the ids rise with the keys')
})

test('move: small stages and pages — staged on the chain of tokens, the progress in the store says how far; the read-back pages; nothing is written again at the activation', T, async () => {
  const value = stateWith('small')
  const { root } = await legacy(value)
  const conn = wrapped(root.connect())
  const res = await move(conn, SMALL)
  const commits = conn.log.filter(isCommit()), n = res.stages
  assert.ok(n >= 3, `${n} stages`)
  assert.deepEqual(commits.map((e) => e.kind), [...Array(n).fill('stage'), 'activate'])
  assert.equal(commits[n].put, 0)
  assert.ok(commits.every((e) => e.bytes <= 3000 || e.kind === 'activate'))
  assert.deepEqual(commits.slice(0, n).map((e) => JSON.parse(e.progress)).map((p) => [p.staged, p.stages, p.move]), Array.from({ length: n }, (_, i) => [i + 1, n, mark(MOVER)]))
  assert.equal(conn.log.slice(conn.log.indexOf(commits[n - 1]), conn.log.indexOf(commits[n])).filter((e) => e.op === 'scan').length, Math.ceil(res.rows / 30))
  await holdsExactly(root, value)
})

test('move: the pages of a stock — each as full as its room, bytes and rows; a row that fits none; the same rows whatever the room', T, async () => {
  const rows = cut(decodeState(stateWith('pages'))), rk = new RowKeys(under, crypto.subtle)
  const size = (r) => Buffer.byteLength(r.key) + Buffer.byteLength(r.value)
  const whole = (await stockPages(rows, rk, () => 'w.1', { bytes: 1e9, rows: 1e9 })).pages
  assert.equal(whole.length, 1)
  assert.deepEqual(whole[0].map((r) => r.key), whole[0].map((r) => r.key).toSorted())
  for (const room of [{ bytes: 3000, rows: 1e9 }, { bytes: 1e9, rows: 7 }, { bytes: 2000, rows: 9 }, { bytes: size(whole[0][0]) + size(whole[0][1]), rows: 1e9 }]) {
    let pages
    try { ({ pages } = await stockPages(rows, rk, () => 'w.1', room)) } catch { pages = null }
    if (pages === null || pages === undefined) { assert.ok(whole[0].some((r) => size(r) > room.bytes)); continue }
    assert.ok(jcs(pages.flat()) === jcs(whole[0]))
    for (const [i, p] of pages.entries()) {
      const bytes = p.reduce((n, r) => n + size(r), 0)
      assert.ok(bytes <= room.bytes && p.length <= room.rows)
      if (i + 1 < pages.length) assert.ok(p.length === room.rows || bytes + size(pages[i + 1][0]) > room.bytes, 'the next row would not have fitted')
    }
  }
  const most = Math.max(...whole[0].map(size))
  assert.equal(await stockPages(rows, rk, () => 'w.1', { bytes: most - 1, rows: 1e9 }), null)
  assert.ok((await stockPages(rows, rk, () => 'w.1', { bytes: most, rows: 1e9 })).pages.length > 1)
  assert.equal(await stockPages(rows, rk, () => 'w.1', { bytes: 1e9, rows: 0 }), null)
})

// ── real stocks ─────────────────────────────────────────────────────────

test('move: every state fixture of every codec the library reads — the joined state is the decoded old value, byte for byte; the ones it does not read are refused, untouched', T, async (t) => {
  const dir = new URL('./fixtures/', import.meta.url)
  const seen = { moved: 0, refused: 0, codecs: new Set() }
  for (const f of readdirSync(dir).filter((x) => /^state-v\d+.*\.json$/.test(x)).sort()) {
    const text = readFileSync(new URL(f, dir), 'utf8')
    let readable = true
    try { decodeState(text) } catch { readable = false }
    // as an object and as a text: an adapter may keep either
    for (const value of [JSON.parse(text), text]) {
      const { root } = await legacy(value)
      const res = await move(root.connect())
      await told(root, res, f)
      if (!readable) { assert.deepEqual([res.kind, res.reason, res.stock.next], ['refused', 'undecodable', 'stop'], f); seen.refused++; continue }
      assert.deepEqual([res.kind, res.check], ['moved', 'text'], f)
      await holdsExactly(root, value)
      seen.moved++
      seen.codecs.add(JSON.parse(text).codec)
    }
  }
  t.diagnostic(`moved ${seen.moved}, refused ${seen.refused}, codecs ${[...seen.codecs].sort((a, b) => a - b)}`)
  assert.ok(seen.moved >= 130 && seen.refused >= 2 && seen.codecs.size >= 10, jcs([seen.moved, seen.refused, seen.codecs.size]))
})

test('move: stocks of an earlier version whose tuples keep the candidates they were opened with, before and after the start of the register; 300 and 2,000 contacts', T, async (t) => {
  for (const [n, start] of [[1, false], [20, false], [20, true], [60, true], [300, false], [2000, false]]) {
    let value = await stockOf(n)
    if (n < 100) value = pendingOf(value)
    if (start) { const { H } = await hub(value, 'earlier'); await H.h.resume(WHEN); value = await H.snapshot(); assert.equal(Object.keys(value.recognition.register.facts.candidates).length, n) }
    const { root } = await legacy(value)
    const res = await move(root.connect())
    assert.deepEqual([res.kind, res.check], ['moved', 'text'], `${n} ${start}`)
    const got = await loadLogical(root.connect(), checkOf(), null)
    assert.ok(jcs(got.state) === textOf(value), `${n}: byte for byte`)
    t.diagnostic(`${n} contacts${start ? ', register started' : ''}: ${res.rows} rows in ${res.stages} stages`)
  }
})

// ── an old writer in between ────────────────────────────────────────────

test('move: an old-port write before each call of a move that writes or reads back — the next step conflicts, what was staged is taken out, and the move ends with the new value; no counter of it goes back', T, async () => {
  for (const [label, options] of [['one stage', {}], ['several', SMALL]]) {
    const v1 = stateWith('first'), v2 = { ...stateWith('second'), commitSeq: '8', lastWhen: T0 }
    const clean = wrapped((await legacy(v1)).root.connect())
    assert.equal((await move(clean, options)).kind, 'moved')
    const activation = clean.log.findIndex(isCommit('activate')), first = clean.log.findIndex(isCommit())
    for (let at = 0; at <= activation; at++) {
      const { root, old } = await legacy(v1)
      const ids = []
      const conn = wrapped(root.connect(), { change: (c) => { if (c.kind === 'stage') ids.push(...new Set(c.put.map((r) => opened(r.value).id))); return c }, before: async (_e, i) => { if (i === at) await overwrite(old, v2) } })
      const res = await move(conn, options), what = `${label}, before ${at} ${fmt(clean.log[at])}`
      assert.deepEqual([res.kind, res.restarts], ['moved', at === 0 ? 0 : 1], what)
      if (at > 0) assert.equal(conn.log[at].end, 'conflict', what)
      assert.equal(conn.log.some(isCommit('discard')), at > first, `${what}: cleared only where something was staged`)
      const discards = conn.log.filter(isCommit('discard'))
      if (discards.length) assert.ok(discards.at(-1).progress === null && discards.slice(0, -1).every((d) => typeof d.progress === 'string'))
      await holdsExactly(root, v2)
      assert.equal(new Set(ids).size, ids.length, `${what}: no two stages asked for carry one id, ${ids}`)
    }
  }
})

test('move: an old-port writer that never stops — busy after the bound, nothing left, the old value in force and as last written; the same with a writer before every discard: busy, a leftover told', T, async () => {
  for (const during of ['stage', 'discard']) {
    const { root, old } = await legacy(stateWith('w0'))
    let n = 0
    const conn = wrapped(root.connect(), { before: async (e) => { if (isCommit(during)(e) || (during === 'discard' && isCommit('activate')(e))) await overwrite(old, stateWith(`w${++n}`)) } })
    const res = await move(conn)
    assert.deepEqual(res, { kind: 'busy', restarts: during === 'stage' ? MOVE_RESTARTS : 0, stock: { inForce: 'old-value', next: 'later', leftover: during === 'discard' } })
    await told(root, res)
    assert.equal(await oneInForce(root, stateWith(`w${n}`)), 'old-value')
    if (during === 'stage') assert.equal((await contentsOf(root.connect())).rows.length, 0)
    assert.equal((await recover(root)).kind, 'moved')
    await holdsExactly(root, stateWith(`w${n}`), [RECOVERED])
  }
})

test('move: the bound of head readings met right after another changed the stock — the result says what stands then, not what the last step had read', T, async () => {
  // `clearing`: every discard conflicts with an old write, the last one with a cleaner that took the rows out
  {
    const { root, old } = await legacy(stateWith('w0'))
    let n = 0, reads = 0
    const conn = wrapped(root.connect(), {
      before: async (e) => {
        if (e.op === 'readHead') reads++
        if (!isCommit('discard')(e) && !isCommit('activate')(e)) return
        if (reads < MOVE_STEPS) return overwrite(old, stateWith(`w${++n}`))
        assert.equal((await clearMoveOn(root.connect(), { expectedMovingVersion: (await root.connect().readHead()).version, predecessorEnded: true })).kind, 'cleared')
      },
    })
    const res = await move(conn)
    assert.equal(reads, MOVE_STEPS + 1, 'the bound, and the reading the result is said from')
    assert.deepEqual(res, { kind: 'busy', restarts: 0, stock: { inForce: 'old-value', next: 'later', leftover: false } })
    await told(root, res)
    assert.equal(await oneInForce(root, stateWith(`w${n}`)), 'old-value')
  }
  // `settling`: every reading of the attempt conflicts with a write to the rows, the last one with that of a newer library
  {
    const { root } = await legacy(stateWith('a')), raw = root.connect()
    let reads = 0
    const conn = wrapped(root.connect(), {
      before: async (e) => {
        if (e.op === 'readHead') reads++
        if (isCommit('activate')(e)) raw.fail({ end: 'unknown', written: true })
        if (e.op !== 'get') return
        await rewrite(raw, reads < MOVE_STEPS ? {} : { head: jcs({ ...JSON.parse((await raw.readHead()).head), codec: CODEC + 1 }) })
      },
    })
    const res = await move(conn)
    assert.equal(reads, MOVE_STEPS + 1)
    assert.deepEqual(res, { kind: 'busy', restarts: 0, stock: { inForce: 'rows', next: 'stop', leftover: false, why: `codec-newer: codec ${CODEC + 1} is newer than ${CODEC}` } })
    assert.equal(await refusal(engineOnRows(root.connect(), 1)), 'codec-newer')
  }
})

// ── faults at every commit and every read ───────────────────────────────

const FAULTS = [{ end: 'failed' }, { end: 'unknown', written: true }, { end: 'unknown', written: false }, { end: 'abort', after: 1 }, { end: 'full' }]

test('move: every fault of the reference at every commit (stages, discards, activation) and a failing read at every read — after each call the stock is one of the two, and after the call and a recovery it is moved', T, async (t) => {
  const v1 = stateWith('first'), v2 = stateWith('other')
  /** a run with an old-port write before the first activation, so that rows are cleared; `inject(log entry, index, raw)` */
  const go = async (inject) => {
    const { root, old } = await legacy(v1)
    const raw = root.connect()
    let current = v1, written = false, broken = null, commits = 0
    const conn = wrapped(root.connect(), {
      before: async (e, i) => {
        if (isCommit('activate')(e) && !written) { written = true; current = v2; await overwrite(old, v2) }
        inject(e, i, raw, isCommit()(e) ? commits++ : -1)
      },
      after: async () => { // at every point: the old value until the activation, the lock after it
        const top = await raw.readHead(), s = (await raw.oldPort().read()).state
        if (top.kind === 'records' ? s !== ROWS_LOCK : jcs(s) !== jcs(current)) broken ??= `after ${conn.log.length} calls: ${top.kind}`
      },
    })
    const res = await move(conn, SMALL)
    assert.equal(broken, null)
    return { root, res, log: conn.log, current }
  }
  const clean = await go(() => {})
  assert.equal(clean.res.kind, 'moved')
  const kinds = clean.log.filter(isCommit()).map((e) => e.kind), starts = kinds.flatMap((k, i) => (k === 'stage' && kinds[i - 1] !== 'stage' ? [i] : []))
  assert.ok(starts.length === 2 && kinds.filter((k) => k === 'discard').length >= 2, jcs(kinds))
  const lastDiscard = kinds.lastIndexOf('discard'), conflicting = kinds.indexOf('activate')
  let runs = 0
  const after = async (r, label) => {
    runs++
    unchangedUnlessSaid(r.res, r.log, label)
    await told(r.root, r.res, label)
    await oneInForce(r.root, r.current, label)
    if (r.res.kind === 'moved') return holdsExactly(r.root, r.current)
    const again = await recover(r.root)
    assert.ok(again.kind === 'moved' || again.kind === 'already', `${label}: ${jcs(again)}`)
    await holdsExactly(r.root, r.current, [again.kind === 'moved' ? RECOVERED : moverAttempt])
  }
  for (let at = 0; at < kinds.length; at++) {
    for (const fault of FAULTS) {
      const label = `${kinds[at]} #${at} ${jcs(fault)}`
      const r = await go((_e, _i, raw, n) => { if (n === at) raw.fail(fault) })
      // whose move it is cannot be told after an unknown first stage that was written, or an unknown last discard that was not
      const unsure = fault.end === 'unknown' && (fault.written ? starts.includes(at) : at === lastDiscard)
      // the first activation conflicts: the token is checked before a transaction can abort or meet a full disk
      const passed = fault.end === 'unknown' || (at === conflicting && fault.end !== 'failed')
      if (unsure) assert.deepEqual([r.res.kind, r.res.reason, r.res.stock.next, r.res.stock.leftover], ['fault', 'unknown', 'later', true], label)
      else if (passed) assert.equal(r.res.kind, 'moved', label)
      else assert.deepEqual([r.res.kind, r.res.reason, r.res.stock.inForce, r.res.stock.next], ['fault', 'failed', 'old-value', 'later'], label)
      if (at === kinds.length - 1 && fault.end === 'unknown' && fault.written) {
        assert.equal(r.res.check, 'attempt', label)
        assert.deepEqual(r.log.slice(-3).map(fmt), ['activate:unknown', 'readHead', 'get'], `${label}: decided by the head and the attempt`)
      }
      await after(r, label)
    }
  }
  // a read that fails: the call ends; after the activation landed it says nothing against it
  const landed = clean.log.findLastIndex(isCommit('activate'))
  for (let at = 0; at < clean.log.length; at++) {
    if (isCommit()(clean.log[at])) continue
    const r = await go((_e, i, raw) => { if (i === at) raw.failRead() }), label = `read ${at}`
    if (at > landed) assert.deepEqual([r.res.kind, r.res.check], ['moved', 'moved-on'], label)
    // the head is read once more for what the result says, also where a head is what failed
    else assert.deepEqual([r.res.kind, r.res.reason, r.res.stock.inForce, r.res.stock.next], ['fault', 'failed', 'old-value', 'later'], label)
    assert.equal(r.log.at(-1).op, 'readHead', label)
    await after(r, label)
    // where that reading fails too, nothing is said to be in force that the store did not confirm to this call
    const s = await go((_e, i, raw) => { if (i === at || i === at + 1) raw.failRead() })
    if (at > landed) assert.deepEqual([s.res.kind, s.res.check, s.res.stock.inForce, s.res.stock.next, s.res.stock.leftover], ['moved', 'moved-on', 'rows', 'open-rows', false], label)
    else assert.deepEqual([s.res.kind, s.res.reason, s.res.stock.inForce, s.res.stock.next, s.res.stock.leftover], ['fault', 'failed', 'unknown', 'later', true], label)
    assert.equal(s.log.length, at + 2, `${label}: one reading more, and no other`)
    await after(s, label)
  }
  t.diagnostic(`${runs} interrupted moves`)
})

test('move: an activation of unknown outcome and a head that cannot be read after it — what is in force is read once more; where that fails too it is told as unknown; a later call says which', T, async () => {
  for (const [written, reads] of [[true, 1], [false, 1], [true, 2], [false, 2]]) {
    const value = stateWith('a')
    const { root } = await legacy(value)
    const raw = root.connect()
    const conn = wrapped(root.connect(), { before: (e) => { if (isCommit('activate')(e)) raw.fail({ end: 'unknown', written }) }, after: (e) => { if (isCommit('activate')(e)) for (let i = 0; i < reads; i++) raw.failRead() } })
    const res = await move(conn)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', 'failed', ...(reads === 2 ? ['unknown', 'later', true] : written ? ['rows', 'open-rows', false] : ['old-value', 'later', true])])
    if (reads === 1) await told(root, res)
    assert.equal(await oneInForce(root, value), written ? 'rows' : 'old-value')
    assert.equal((await recover(root)).kind, written ? 'already' : 'moved')
  }
})

// ── what a result says of the stock, while others go on ─────────────────

/** ways a call ends after it read `legacy`, each at its first commit or before it: hooks and options for A, given what the
 *  others do meanwhile */
const ENDS = {
  'the first commit fails': (raw, others) => ({ hooks: { before: async (e) => { if (isCommit()(e)) { await others(); raw.fail({ end: 'failed' }) } } }, is: ['fault', 'failed'] }),
  'the head after a conflict fails': (raw, others) => {
    let n = 0
    return { hooks: { before: async (e) => { if (isCommit()(e) && n++ === 0) await others(); if (e.op === 'readHead' && n === 1) { n++; raw.failRead() } } }, is: ['fault', 'failed'] }
  },
  'WebCrypto fails': (_raw, others) => ({ options: { subtle: { sign: async (...a) => { await others(); throw new Error(`gone ${a.length}`) }, digest: (...a) => crypto.subtle.digest(...a) } }, is: ['fault', 'crypto'] }),
  'no row fits a stage': (_raw, others) => ({ options: { pageBytes: 600, onProgress: others }, is: ['refused', 'capacity'] }),
  'the value is not cut': (_raw, others) => ({ options: { onProgress: others }, seams: { cut: () => cut({}) }, is: ['refused', 'uncuttable'] }),
}

test('move: A read `legacy`, B moves the stock (whole, or part of it), and A ends without a commit accepted — A says what is in force now, not what it read; also where B moved it under another row key', T, async () => {
  for (const [end, make] of Object.entries(ENDS)) {
    for (const [others, inForce, next, leftover] of [['nothing', 'old-value', null, false], ['moved', 'rows', 'open-rows', false], ['another key', 'rows', 'stop', false], ['staged', 'old-value', 'later', true]]) {
      const value = stateWith('a'), { root } = await legacy(value), raw = root.connect()
      let done = false
      const { hooks, options = {}, seams, is } = make(raw, async () => {
        if (done) return
        done = true
        if (others === 'staged') await pausable(root, 2, {}, { entropy: ent(2) }).stopped
        else if (others !== 'nothing') assert.equal((await move(root.connect(), { entropy: ent(2), ...(others === 'moved' ? {} : { rowKey: otherRowKey }) })).kind, 'moved')
      })
      if (others === 'nothing' && end.startsWith('the head')) continue // no conflict
      const conn = wrapped(root.connect(), hooks), res = await move(conn, options, seams), label = `${end}, ${others}`
      assert.ok(done, label)
      assert.deepEqual([res.kind, res.reason], is, label)
      // a judgement of the value holds while it is the value in force under the token it was read with
      const same = next === null ? (is[0] === 'refused' ? 'stop' : 'later')
        // a WebCrypto that goes on failing gives no check value: whether the rows open under this key is not known
        : inForce === 'rows' && is[1] === 'crypto' ? 'later' : next
      assert.deepEqual([res.stock.inForce, res.stock.next, res.stock.leftover], [inForce, same, leftover], label)
      assert.equal(conn.log.at(-1).op, 'readHead', `${label}: said from a reading of the head, the last thing asked`)
      await told(root, res, label)
      unchangedUnlessSaid(res, conn.log, label)
    }
  }
})

test('move: a value that does not decode, replaced by one that does before the call ends — the refusal does not say that a later call would end the same way', T, async () => {
  for (const replaced of [false, true]) {
    const { root, old } = await legacy('{"codec":')
    const res = await move(root.connect(), { onProgress: async () => { if (replaced) await overwrite(old, stateWith('b')) } })
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['refused', 'undecodable', 'old-value', replaced ? 'later' : 'stop', false])
    assert.equal((await move(root.connect())).kind, replaced ? 'moved' : 'refused')
  }
})

test('move: the stock is damaged after the call read a sound head — `damaged`, and nothing is said to be in force', T, async () => {
  for (const at of ['stage', 'activate', 'get']) {
    const { root } = await legacy(stateWith('a')), raw = root.connect()
    // `get`: the row of the call's attempt, asked for on a head that said `records`
    const conn = wrapped(root.connect(), { before: (e) => {
      if (at === 'get' && isCommit('activate')(e)) raw.fail({ end: 'unknown', written: true })
      if (at === e.op || isCommit(at)(e)) root.damage(at === 'stage' ? 'stray-row' : 'drop-lock')
    } })
    const res = await move(conn)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], [at === 'stage' ? 'refused' : 'fault', 'damaged', 'unknown', 'stop', true], at)
    await assert.rejects(root.connect().readHead(), (e) => e.code === 'damaged')
  }
  // found only by the reading a result is said from
  const { root } = await legacy(stateWith('a')), raw = root.connect()
  const res = await move(wrapped(root.connect(), { before: (e) => { if (isCommit()(e)) raw.fail({ end: 'failed' }) }, after: (e) => { if (isCommit()(e)) root.damage('stray-row') } }))
  assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', 'failed', 'unknown', 'stop', true])
})

test('move: an activation of unknown outcome that landed, and a newer library writes before the head is read — `moved` by the attempt; the rows are in force and none this library opens', T, async () => {
  const { root } = await legacy(stateWith('a')), raw = root.connect()
  const res = await move(wrapped(root.connect(), {
    before: (e) => { if (isCommit('activate')(e)) raw.fail({ end: 'unknown', written: true }) },
    after: async (e) => { if (isCommit('activate')(e)) await rewrite(raw, { head: jcs({ ...JSON.parse((await raw.readHead()).head), codec: CODEC + 1 }) }) },
  }))
  assert.deepEqual([res.kind, res.check, res.stock.inForce, res.stock.next, res.stock.leftover], ['moved', 'attempt', 'rows', 'stop', false])
  assert.equal(await refusal(engineOnRows(root.connect(), 1)), 'codec-newer')
})

test('rights: the table in the head of rows-move-rights.ts, line by line, from every state a call can hold', T, () => {
  // own, unsure, activation; null: as it was
  const LINES = [
    ['head reading: legacy', (r) => r.headRead('legacy'), [false, false, false]],
    ['head reading: moving', (r) => r.headRead('moving'), [null, null, false]],
    ['head reading: empty', (r) => r.headRead('empty'), [null, null, false]],
    ['head reading: records', (r) => r.headRead('records'), [null, null, null]],
    ['stage ok, first', (r) => r.staged('ok', true), [true, null, null]],
    ['stage ok, further', (r) => r.staged('ok', false), [true, null, null]],
    ['stage unknown, first page', (r) => r.staged('unknown', true), [null, true, null]],
    ['stage unknown, further', (r) => r.staged('unknown', false), [null, null, null]],
    ['stage conflict', (r) => { r.staged('conflict', true); r.staged('conflict', false) }, [null, null, null]],
    ['activate unknown', (r) => r.activationUnknown(), [null, null, true]],
    ['discard ok, the last', (r) => r.discarded('ok', true), [false, null, null]],
    ['discard unknown, the last', (r) => r.discarded('unknown', true), [false, true, null]],
    ['discard conflict, the last', (r) => r.discarded('conflict', true), [null, null, null]],
    ['discard, not the last', (r) => { r.discarded('ok', false); r.discarded('unknown', false); r.discarded('conflict', false) }, [null, null, null]],
  ]
  for (let state = 0; state < 8; state++) {
    const from = [Boolean(state & 1), Boolean(state & 2), Boolean(state & 4)]
    const make = () => { const r = new MoveRights(); if (from[0]) r.staged('ok', true); if (from[1]) r.staged('unknown', true); if (from[2]) r.activationUnknown(); return r }
    for (const [line, act, to] of LINES) {
      const [own, unsure, activation] = to.map((x, i) => x ?? from[i]), r = make(), label = `${line} from ${from}`
      act(r)
      assert.equal(r.activationPending(), activation, label)
      assert.equal(r.decide(), own ? 'own' : unsure ? 'unsure' : 'other', label)
      // the doubt behind a right: taken away by a last discard that landed
      if (own) { r.discarded('ok', true); assert.equal(r.decide(), unsure ? 'unsure' : 'other', label) }
    }
  }
})

// ── a cleaner told that a mover has ended which lives ───────────────────

test('move: A lives and a cleaner is told that it ended, with and without an old write after the clearing; then B moves (in part, or whole) — work is lost, never the last old value, and no two are `moved`', T, async () => {
  for (const second of [MOVER, 7]) {
    for (const writes of [false, true]) {
      for (const until of ['a stage', 'done']) {
        const v1 = stateWith('first'), v2 = stateWith('second'), { root, old } = await legacy(v1), label = `${second} ${writes} ${until}`
        const a = pausable(root, 3, {}, SMALL) // the head and two stages of several
        await a.stopped
        assert.equal((await clear(root.connect(), (await root.connect().readHead()).version)).kind, 'cleared', label)
        if (writes) await overwrite(old, v2)
        const value = writes ? v2 : v1
        const b = pausable(root, until === 'done' ? -1 : 2, {}, { ...SMALL, entropy: ent(second) })
        await b.stopped
        a.release()
        const ra = await a.result
        b.release()
        const rb = await b.result
        for (const [r, x] of [[ra, a], [rb, b]]) { unchangedUnlessSaid(r, x.conn.log, label); await told(root, r, label) }
        // B in the middle: A, whose right over a chain of its own no `legacy` ended, clears it and moves the stock itself
        const [won, lost] = until === 'done' ? [rb, ra] : [ra, rb]
        assert.deepEqual([won.kind, won.stock.inForce, won.stock.next], ['moved', 'rows', 'open-rows'], label)
        assert.deepEqual([lost.kind, lost.reason, lost.changed, lost.stock.inForce, lost.stock.next], ['fault', 'already', true, 'rows', 'open-rows'], label)
        assert.equal(await oneInForce(root, value, label), 'rows')
        await holdsExactly(root, value, [`${mark(won === ra ? MOVER : second)}.0`])
      }
    }
  }
})

test('move: A read `legacy` after its rows were cleared, and B with the same marks stages — A holds no right over them: it says so and touches nothing', T, async () => {
  const value = stateWith('first'), { root } = await legacy(value)
  let b = null, mid = null, stages = 0
  const a = wrapped(root.connect(), {
    before: async (e) => {
      if (!isCommit('stage')(e)) return
      stages++
      if (stages === 2) assert.equal((await clear(root.connect(), (await root.connect().readHead()).version)).kind, 'cleared')
      if (stages === 3) { b = pausable(root, 2, {}, SMALL); await b.stopped; mid = await everything(root.connect()) }
    },
  })
  const ra = await move(a, SMALL)
  assert.deepEqual(a.log.map(fmt), ['readHead', 'stage:ok', 'stage:conflict', 'readHead', 'stage:conflict', 'readHead'])
  assert.deepEqual([ra.kind, ra.reason, ra.changed, ra.stock.inForce, ra.stock.next, ra.stock.leftover], ['fault', 'moving', true, 'old-value', 'later', true])
  assert.deepEqual(await everything(root.connect()), mid)
  b.release()
  assert.equal((await b.result).kind, 'moved')
  await holdsExactly(root, value)
})

// ── a mover that dies ───────────────────────────────────────────────────

test('move: the mover dies before each of its calls (after everything before it) — one stock in force; an old library may go on with the old value; the leftover is refused by a mover, also with the marks of the dead one, cleared at the version observed, and moved', T, async (t) => {
  const v1 = stateWith('first'), clean = wrapped((await legacy(v1)).root.connect())
  await move(clean, SMALL)
  const activation = clean.log.findIndex(isCommit('activate')), seen = {}
  for (let at = 0; at < clean.log.length; at++) {
    for (const goesOn of [false, true]) {
      const { root, old } = await legacy(v1)
      const dead = gate(), never = new Promise(() => {})
      move(wrapped(root.connect(), { before: (_e, i) => { if (i === at) { dead.open(); return never } } }), SMALL)
      await dead.p
      const label = `dead before call ${at} (${fmt(clean.log[at])}), ${goesOn}`
      const which = await oneInForce(root, v1, label)
      assert.equal(which, at > activation ? 'rows' : 'old-value', label)
      let value = v1
      if (which === 'old-value' && goesOn) {
        // the way of a host that gives the move up for now: the one value opens and is written, the leftover beside it
        const engine = await createEngine({ store: old, keys, entropy: ent(9) }, [mod])
        assert.equal((await engine.act('o.note', { text: 'meanwhile' }, T0, { actId: 'x' })).ok, true)
        value = (await old.read()).state
        await oneInForce(root, value, label)
      }
      const top = await root.connect().readHead()
      seen[top.kind] = (seen[top.kind] ?? 0) + 1
      if (top.kind === 'moving') {
        const before = await everything(root.connect())
        for (const n of [MOVER, 7]) {
          const res = await move(root.connect(), { entropy: ent(n) })
          assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['refused', 'moving', 'old-value', 'later', true], label)
        }
        assert.deepEqual(await everything(root.connect()), before, `${label}: untouched`)
        assert.equal((await clearMoveOn(root.connect(), { expectedMovingVersion: top.version, predecessorEnded: true, pageSize: 20 })).kind, 'cleared', label)
        assert.deepEqual([(await root.connect().readHead()).kind, (await contentsOf(root.connect())).rows.length], ['legacy', 0], label)
      }
      const res = await move(root.connect(), { entropy: ent(MOVER + 1) })
      assert.equal(res.kind, which === 'rows' ? 'already' : 'moved', label)
      await holdsExactly(root, value, [which === 'rows' ? moverAttempt : RECOVERED])
    }
  }
  t.diagnostic(`${clean.log.length} calls: ${jcs(seen)}`)
  assert.ok(seen.legacy && seen.moving && seen.records)
})

// ── two movers ──────────────────────────────────────────────────────────

/** a mover that stops before its `at`-th call until released */
function pausable (root, at, hooks = {}, options = {}) {
  const reached = gate(), go = gate()
  const conn = wrapped(root.connect(), { ...hooks, before: async (e, i) => { if (hooks.before) await hooks.before(e, i); if (i === at) { reached.open(); await go.p } } })
  const result = move(conn, options)
  return { conn, result, stopped: Promise.race([reached.p.then(() => 'paused'), result.then(() => 'done')]), release: go.open }
}

test('move: two movers with the SAME marks, interleaved at every call of each, both release orders — never two `moved`; the one that does not move changed nothing or says so; the stock ends moved', T, async (t) => {
  const value = stateWith('two'), options = { pageBytes: 6500 }
  const clean = wrapped((await legacy(value)).root.connect())
  await move(clean, options)
  const n = clean.log.length, seen = {}
  assert.deepEqual(clean.log.map(fmt), ['readHead', 'stage:ok', 'stage:ok', 'scan', 'activate:ok', ...Array(LOAD_CALLS).fill('x').map((_, i) => (i ? 'scan' : 'readHead'))])
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (const aFirst of [true, false]) {
        const { root } = await legacy(value)
        const a = pausable(root, i, {}, options)
        await a.stopped
        const b = pausable(root, j, {}, options)
        await b.stopped
        const [x, y] = aFirst ? [a, b] : [b, a]
        x.release(); await x.result
        y.release(); await y.result
        const res = [await a.result, await b.result], label = `A at ${i}, B at ${j}, ${aFirst}: ${jcs(res.map((r) => [r.kind, r.reason ?? null]))}`
        for (const [k, r] of res.entries()) unchangedUnlessSaid(r, [a, b][k].conn.log, label)
        const won = res.filter((r) => r.kind === 'moved').length
        assert.ok(won <= 1, label)
        assert.ok(res.every((r) => ['moved', 'already', 'busy'].includes(r.kind) || r.reason === 'moving' || (r.kind === 'fault' && r.changed)), label)
        const what = res.map((r) => r.kind).sort().join('+')
        seen[what] = (seen[what] ?? 0) + 1
        await oneInForce(root, value, label)
        if (won === 0) { assert.equal((await recover(root)).kind, 'moved', label); await holdsExactly(root, value, [RECOVERED]) } else await holdsExactly(root, value)
      }
    }
  }
  t.diagnostic(jcs(seen))
  assert.ok(seen['already+moved'] && seen['moved+refused'])
})

test('move: two movers, B held before its first stage while A moves: `already`, nothing written; B meets A\'s staged rows: refused, A completes', T, async () => {
  for (const until of ['done', 'staged']) {
    const value = stateWith('two')
    const { root } = await legacy(value)
    const b = pausable(root, 1, {}, { entropy: ent(2) })
    await b.stopped
    const a = pausable(root, until === 'done' ? -1 : 2)
    await a.stopped
    const mid = await everything(root.connect())
    b.release()
    const rb = await b.result
    assert.deepEqual([rb.kind, rb.reason, rb.stock.next], until === 'done' ? ['already', undefined, 'open-rows'] : ['refused', 'moving', 'later'])
    assert.deepEqual(b.conn.log.filter(isCommit()).map(fmt), ['stage:conflict'])
    assert.deepEqual(await everything(root.connect()), mid)
    a.release()
    assert.equal((await a.result).kind, 'moved')
    await holdsExactly(root, value)
  }
})

test('move: an old-port write makes the first mover clear and begin again while a second with the same mark waits at each of its calls — never two `moved`', T, async () => {
  const v1 = stateWith('first'), v2 = stateWith('other'), options = { pageSize: 25 }
  const writes = (old) => { let w = false; return { before: async (e) => { if (isCommit('activate')(e) && !w) { w = true; await overwrite(old, v2) } } } }
  const probe = await legacy(v1), clean = wrapped(probe.root.connect(), writes(probe.old))
  assert.equal((await move(clean, options)).restarts, 1)
  for (let i = 0; i < clean.log.length; i++) {
    for (const j of [0, 1, 2]) {
      const { root, old } = await legacy(v1)
      const a = pausable(root, i, writes(old), options)
      await a.stopped
      const b = pausable(root, j, {}, options)
      await b.stopped
      a.release(); const ra = await a.result
      b.release(); const rb = await b.result
      const label = `A at ${i}, B at ${j}: ${jcs([ra.kind, ra.reason ?? null, rb.kind, rb.reason ?? null])}`
      unchangedUnlessSaid(ra, a.conn.log, label); unchangedUnlessSaid(rb, b.conn.log, label)
      assert.ok([ra, rb].filter((r) => r.kind === 'moved').length <= 1, label)
      const now = (await root.connect().readHead()).kind === 'records' ? null : textOf((await old.read()).state)
      if (now !== null) assert.equal((await recover(root)).kind, 'moved', label)
      const got = await loadLogical(root.connect(), checkOf(), null)
      assert.ok(got.kind === 'loaded' && [textOf(v1), textOf(v2)].includes(jcs(got.state)) && (now === null || jcs(got.state) === now), label)
    }
  }
})

test('move: A\'s first stage ends `unknown` and B with the same mark stages before A reads again — A cannot tell the move from its own, stops and touches nothing', T, async () => {
  for (const written of [false, true]) {
    const value = stateWith('u')
    const { root } = await legacy(value)
    const raw = root.connect()
    let b = null, mid = null
    const a = wrapped(root.connect(), {
      before: (e) => { if (isCommit('stage')(e) && b === null) raw.fail({ end: 'unknown', written }) },
      after: async (e) => { if (isCommit('stage')(e) && b === null) { b = pausable(root, 2); await b.stopped; mid = await everything(raw) } },
    })
    const ra = await move(a)
    assert.deepEqual([ra.kind, ra.reason, ra.stock.leftover], ['fault', 'unknown', true])
    assert.deepEqual(await everything(raw), mid)
    b.release()
    const rb = await b.result
    assert.deepEqual([rb.kind, rb.reason], written ? ['refused', 'moving'] : ['moved', undefined])
    if (written) await recover(root)
    await holdsExactly(root, value, [written ? RECOVERED : moverAttempt])
  }
})

test('move: A\'s activation ends `unknown` unwritten, A clears its own move, B with the same marks activates — A never says `moved` for it', T, async () => {
  const value = stateWith('m')
  const { root } = await legacy(value)
  const raw = root.connect()
  let b = null
  const a = wrapped(root.connect(), {
    before: (e) => { if (isCommit('activate')(e)) raw.fail({ end: 'unknown', written: false }) },
    after: async (e) => { if (isCommit('discard')(e) && e.progress === null && b === null) b = await move(root.connect()) },
  })
  const ra = await move(a)
  assert.equal(b.kind, 'moved')
  assert.deepEqual([ra.kind, ra.reason, ra.changed, ra.stock.inForce, ra.stock.next], ['fault', 'already', true, 'rows', 'open-rows'])
  await holdsExactly(root, value)
})

test('move: an old-port write between the reading of the call\'s own rows and their discard — the discard conflicts, the rows are read again under the new token and taken out, and the stock moves', T, async () => {
  const { root, old } = await legacy(stateWith('first'))
  let n = 0
  const conn = wrapped(root.connect(), { before: async (e) => { if ((isCommit('activate')(e) && n === 0) || (isCommit('discard')(e) && n === 1)) await overwrite(old, stateWith(`w${++n}`)) } })
  assert.deepEqual([(await move(conn)).kind, n], ['moved', 2])
  assert.deepEqual(conn.log.slice(0, 9).map(fmt), ['readHead', 'stage:ok', 'scan', 'activate:conflict', 'readHead', 'scan', 'discard:conflict', 'readHead', 'scan'])
  await holdsExactly(root, stateWith('w2'))
})

test('move: an activation of unknown outcome, and then the attempt listed without its row, or a row the head does not list — damage, not `moved`', T, async () => {
  for (const change of [() => ({ del: [`a/${moverAttempt}`] }), (h) => ({ head: jcs({ ...h, attempts: [] }) })]) {
    const { root } = await legacy(stateWith('a'))
    const raw = root.connect()
    const res = await move(wrapped(root.connect(), {
      before: (e) => { if (isCommit('activate')(e)) raw.fail({ end: 'unknown', written: true }) },
      after: async (e) => { if (isCommit('activate')(e)) await rewrite(raw, change(JSON.parse((await raw.readHead()).head))) },
    }))
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next], ['fault', 'damaged', 'rows', 'stop'])
  }
})

test('move: legacy at A\'s decision, B stages before A\'s first read — A refuses it, whatever marks it has', T, async () => {
  for (const n of [2, MOVER]) {
    const value = stateWith('race')
    const { root } = await legacy(value)
    const a = pausable(root, 0)
    await a.stopped
    const b = pausable(root, 2, {}, { entropy: ent(n) })
    await b.stopped
    const mid = await everything(root.connect())
    a.release()
    const ra = await a.result
    assert.deepEqual([ra.kind, ra.reason], ['refused', 'moving'])
    assert.deepEqual(await everything(root.connect()), mid)
    b.release()
    assert.equal((await b.result).kind, 'moved')
    await holdsExactly(root, value, [`${mark(n)}.0`])
  }
})

// ── the seal and the pieces ─────────────────────────────────────────────

test('seal: the parts are the canonical text, for every state fixture and at any depth; one character more, less or other anywhere is another seal, also at the edge of a piece and in a pair', T, async () => {
  const dir = new URL('./fixtures/', import.meta.url)
  let n = 0
  for (const f of readdirSync(dir).filter((x) => /^state-v\d+.*\.json$/.test(x))) {
    let state
    try { state = decodeState(readFileSync(new URL(f, dir), 'utf8')) } catch { continue }
    for (const depth of [0, 1, 2, 3, 50]) assert.ok([...canonicalParts(state, depth)].join('') === jcs(state), `${f} ${depth}`)
    n++
  }
  assert.ok(n > 50)
  for (const x of [{}, [], { a: {} }, { b: 1, a: [{ d: null, c: 'x' }], 10: 1, 9: { __proto__: null } }, JSON.parse('{"__proto__":{"a":1},"é😀":"😀"}'), 'x', 0, null]) assert.equal([...canonicalParts(x)].join(''), jcs(x))
  const long = (s) => ({ a: { b: 'x'.repeat(TURN_WORK - 9), c: s }, d: s }), base = await sealOf(long('🌻y'), crypto.subtle)
  assert.equal(base.length, jcs(long('🌻y')).length)
  assert.ok(sameSeal(base, await sealOf(structuredClone(long('🌻y')), crypto.subtle)))
  for (const other of ['🌼y', '🌻z', '🌻', 'y🌻', '🌻yy', 'xxy']) assert.equal(sameSeal(base, await sealOf(long(other), crypto.subtle)), false, other)
  // every piece counts, and their order
  const three = (...x) => sealOf({ a: x[0].repeat(TURN_WORK), b: x[1].repeat(TURN_WORK), c: x[2] }, crypto.subtle), whole = await three('x', 'y', 'z')
  for (const other of [['w', 'y', 'z'], ['x', 'w', 'z'], ['x', 'y', 'w'], ['y', 'x', 'z']]) assert.equal(sameSeal(whole, await three(...other)), false, other.join())
  assert.equal(sameSeal(await sealOf({ a: 'b' }, crypto.subtle), await sealOf({ b: 'a' }, crypto.subtle)), false)
})

test('pieces: the same result and the same throw with turns as without; the event loop turns once for each TURN_WORK done, and not for less', T, async () => {
  const work = function* (n, size) { let sum = 0; for (let i = 0; i < n; i++) { sum += i; yield size } if (n === 13) throw new Error('at the end'); return sum }
  for (const [n, size, turns] of [[0, 0, 0], [5, 10, 0], [6, TURN_WORK, 6], [8, TURN_WORK / 4, 2]]) {
    let turned = 0, on = true
    const count = () => { turned++; if (on) setImmediate(count) }
    setImmediate(count)
    assert.equal(await inTurns(work(n, size)), drained(work(n, size)))
    on = false
    assert.ok(turns === 0 ? turned === 0 : turned >= turns - 1, `${n} of ${size}: ${turned} turns`)
  }
  await assert.rejects(inTurns(work(13, TURN_WORK)), /at the end/)
})

// ── the read-back and the join ──────────────────────────────────────────

const clearedAfter = async (root, old, version, value) => {
  const all = await everything(root.connect())
  assert.deepEqual([all.kind, all.rows], ['legacy', 0])
  assert.equal((await old.read()).version, version, 'the old value untouched')
  assert.equal(await oneInForce(root, value), 'old-value')
}

test('move: a raw commit that replaces a staged row by a text of the same length before the read-back moves the token — the move begins again', T, async () => {
  const value = stateWith('aaaa')
  const { root } = await legacy(value)
  const other = root.connect()
  let swapped = false
  const conn = wrapped(root.connect(), {
    before: async (e) => {
      if (e.op !== 'scan' || swapped) return
      swapped = true
      const { version, rows } = await contentsOf(other), at = rows.find((r) => r.value.includes('aaaa'))
      await other.commit(version, { kind: 'stage', progress: 'x', put: [{ key: at.key, value: at.value.replace('aaaa', 'bbbb') }] })
    },
  })
  const res = await move(conn)
  assert.deepEqual([res.kind, res.restarts], ['moved', 1])
  assert.equal(conn.log.find((e) => e.op === 'scan').end, 'conflict')
  await holdsExactly(root, value)
})

/** the first stage of a request with its rows changed by `fn` */
const inStage = (fn) => () => { let done = false; return (c) => { if (c.kind !== 'stage' || done) return c; done = true; return { ...c, put: fn(c.put) } } }
const valueOf = (r, text) => ({ key: r.key, value: r.value.slice(0, r.value.indexOf('\n') + 1) + text })
const STORE_FAULTS = {
  'a row left out': inStage((put) => put.slice(1)),
  'the last row left out': inStage((put) => put.slice(0, -1)),
  'a row too many, a well-formed one': inStage((put) => [...put, { key: key('zz', 'more'), value: envelope({ path: { tag: 'zz', key: ['more'] } }, '1') }]),
  'a row outside the family': inStage((put) => [...put, { key: 'z/stray', value: 'x' }]),
  'two rows with their values changed about': inStage((put) => put.map((r, i) => (i < 2 ? { key: r.key, value: put[1 - i].value } : r))),
  'a text changed under its id': inStage((put) => put.map((r) => (r.value.includes('faulty') ? { key: r.key, value: r.value.replace('faulty', 'Faulty') } : r))),
  'a key changed, its place in the order kept': inStage((put) => put.map((r, i) => (i < put.length - 1 ? r : { key: r.key.slice(0, -1) + (r.key.endsWith('f') ? 'g' : 'f'), value: r.value }))),
  'an id changed': inStage((put) => put.map((r, i) => (i ? r : { key: r.key, value: r.value.replace(mark(MOVER), mark(1)) }))),
}

test('move: a store that does not hold what it was given — caught by the read-back: what is staged is cleared, a `readback` fault, never an activation; also where only the answer of a scan is wrong', T, async () => {
  const value = stateWith('faulty')
  for (const [label, make] of Object.entries(STORE_FAULTS)) {
    const { root, old } = await legacy(value), version = (await old.read()).version
    const conn = wrapped(root.connect(), { change: make() })
    const res = await move(conn)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', 'readback', 'old-value', 'later', false], `${label}: ${jcs(res)}`)
    assert.equal(conn.log.some(isCommit('activate')), false, label)
    await clearedAfter(root, old, version, value)
  }
  for (const [label, answer] of [['a page short of a row', (rows) => rows.slice(1)], ['no row at all', () => []], ['a row twice', (rows) => [rows[0], ...rows]], ['another text', (rows) => rows.map((r, i) => (i ? r : valueOf(r, '0')))]]) {
    const { root, old } = await legacy(value), version = (await old.read()).version
    let once = false
    const conn = wrapped(root.connect(), { answer: (e, out) => { if (e.op !== 'scan' || once) return out; once = true; return { ok: true, more: false, rows: answer(out.rows) } } })
    const res = await move(conn)
    assert.deepEqual([res.kind, res.reason], ['fault', 'readback'], label)
    await clearedAfter(root, old, version, value)
  }
})

const alter = (tag, fn) => (rows) => { const i = rows.findIndex((r) => r.path.tag === tag && fn(r.text) !== r.text); assert.ok(i >= 0, tag); return rows.map((r, j) => (j === i ? { ...r, text: fn(r.text) } : r)) }
const WRONG_CUTS = {
  // only the comparison of the texts finds these: a map entry gone, a list cut short, an entry changed
  'an entry of a map left out': (rows) => { const i = rows.findIndex((r) => r.path.tag === 'relationships' && r.path.key.length); assert.ok(i >= 0); return rows.toSpliced(i, 1) },
  'the last of a chain left out': (rows) => {
    const chain = rows.filter((r) => r.path.tag === 'entryOrder.heads'), named = new Set(chain.map((r) => JSON.parse(r.text)))
    const last = chain.find((r) => !named.has(r.path.key[0]))
    return rows.filter((r) => r !== last)
  },
  'two elements of a chain changed about': (rows) => {
    // the same names in another order: a chain that joins
    const chain = rows.filter((r) => r.path.tag === 'entryOrder.heads'), next = new Map(chain.map((r) => [JSON.parse(r.text), r.path.key[0]]))
    const order = []
    for (let x = null; next.has(x); x = next.get(x)) order.push(next.get(x))
    order.reverse()
    return rows.map((r) => (r.path.tag === 'entryOrder.heads' ? { ...r, text: jcs(order.indexOf(r.path.key[0]) === 0 ? null : order[order.indexOf(r.path.key[0]) - 1]) } : r))
  },
  'a counter one back': alter('lastWhen', (t) => String(Number(t) - 1)),
  'an entry changed to another the codec takes': alter('messages.records', (t) => t.replace(/"sentAt":(\d+)/, (_, n) => `"sentAt":${Number(n) + 1}`)),
  // these the way a load goes refuses already: the head, the join, the codec
  'commitSeq one back': alter('commitSeq', (t) => jcs(String(BigInt(JSON.parse(t)) - 1n))),
  'a value part left out': (rows) => rows.filter((r) => r.path.tag !== 'profile'),
  'an entry that is not canonical': alter('profile', (t) => ' ' + t),
  'an entry the codec refuses': alter('lastWhen', () => '"soon"'),
}

test('move: a wrong cut (an entry dropped, reordered or altered) — the store holds exactly what was staged and the read-back passes; the join against the old value fails before the activation; the old value opens as before', T, async (t) => {
  let value
  for await (const s of stocks([3])) value = s.hub
  value = structuredClone(value)
  assert.ok(value.entryOrder.heads.length === 3)
  for (const [label, wrong] of Object.entries(WRONG_CUTS)) {
    const { root, old } = await legacy(value), version = (await old.read()).version
    const conn = wrapped(root.connect())
    const res = await move(conn, { pageSize: 100 }, { cut: (s) => wrong(cut(s)) })
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', 'join', 'old-value', 'stop', false], `${label}: ${jcs(res)}`)
    t.diagnostic(`${label}: ${res.why.slice(0, 140)}`)
    assert.match(res.why, /commitSeq one back/.test(label) ? /differs from the head/ : /value part|not canonical/.test(label) ? /do not join/ : /codec refuses/.test(label) ? /is refused \(shape\)/ : /another canonical text/, label)
    assert.equal(conn.log.some(isCommit('activate')), false, label)
    await clearedAfter(root, old, version, value)
    // and the stock can be moved by a library whose cut is right
    assert.deepEqual([(await move(root.connect())).kind], ['moved'])
    await holdsExactly(root, value)
  }
  // no entrance passes a cut on
  const { root } = await legacy(value)
  assert.equal((await moveToLogicalRows(root.connect(), { rowKey, cut: () => [], seams: { cut: () => [] } })).kind, 'moved')
  assert.equal(await oneInForce(root, value), 'rows')
})

test('move: a difference found and then a clearing that fails, or a writer in it — the result still names the difference, and that rows are left', T, async () => {
  const value = stateWith('x')
  for (const [seams, hooks, reason, next] of [[{ cut: (s) => cut(s).map((r) => (r.path.tag === 'lastWhen' ? { ...r, text: '1' } : r)) }, {}, 'join', 'stop'], [undefined, { change: STORE_FAULTS['a row left out']() }, 'readback', 'later']]) {
    const { root, old } = await legacy(value)
    const raw = root.connect()
    const res = await move(wrapped(root.connect(), { ...hooks, before: (e) => { if (isCommit('discard')(e)) raw.fail({ end: 'failed' }) } }), {}, seams)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', reason, 'old-value', next, true])
    assert.match(res.why, /the clearing after it ended early \(failed/)
    assert.equal(await oneInForce(root, value), 'old-value')
    const top = await raw.readHead()
    assert.equal((await clearMoveOn(raw, { expectedMovingVersion: top.version, predecessorEnded: true })).kind, 'cleared')
    // a write of the old port during the clearing: cleared on the new token, and the call does not begin again
    let w = false
    const again = wrapped(root.connect(), { ...(hooks.change ? { change: STORE_FAULTS['a row left out']() } : {}), before: async (e) => { if (isCommit('discard')(e) && !w) { w = true; await overwrite(old, stateWith('y')) } } })
    const res2 = await move(again, {}, seams)
    assert.deepEqual([res2.reason, res2.stock.leftover], [reason, false])
    assert.equal(again.log.filter(isCommit('stage')).length, 1)
    assert.equal(await oneInForce(root, stateWith('y')), 'old-value')
  }
})

test('move: an activation that wrote more than was asked — found under its own token: another text is a `postcondition` fault, a row gone is damage; the rows are told as in force', T, async () => {
  const value = stateWith('faulty')
  for (const [label, more, reason] of [
    ['a text', (rows) => { const r = rows.find((x) => x.value.includes('faulty')); return { put: [{ key: r.key, value: r.value.replace('faulty', 'Faulty') }] } }, 'postcondition'],
    ['a row gone', (rows) => ({ del: [rows[0].key] }), 'damaged'],
  ]) {
    const { root } = await legacy(value)
    let rows = []
    const conn = wrapped(root.connect(), { before: async (e) => { if (isCommit('stage')(e)) rows = [] }, answer: (e, out) => { if (e.op === 'scan' && rows.length === 0) rows = out.rows; return out }, change: (c) => (c.kind === 'activate' ? { ...c, ...more(rows) } : c) })
    const res = await move(conn)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next], ['fault', reason, 'rows', 'stop'], label)
  }
})

// ── after the activation ────────────────────────────────────────────────

// The confirmation: what it finds, and under which token. A fault is a change of a sound stock, made either in the very
// commit that activates (the store holds something else than it was given) or in a commit of its own after it.
const rootedOver = (h, rows) => ({ ...h, families: { ...h.families, r: { ...h.families.r, root: modelRoot(pairsOf(rows)) } } })
/** [name, the change given the head and the state rows, what a load calls it at the activation's own token] */
const FOUND = [
  ['the attempt listed without its row', () => ({ del: [`a/${moverAttempt}`] }), 'damaged', /lists an attempt without its row/],
  ['the attempt row not listed', (h) => ({ head: jcs({ ...h, attempts: [] }) }), 'damaged', /is not listed in the head/],
  ['a row in no family', () => ({ put: [{ key: 'l/1', value: '' }] }), 'damaged', /stands in no family/],
  ['a state row gone', (_h, rows) => ({ del: [rows[0].key] }), 'damaged', /differ from the root/],
  ['a state row without an envelope', (_h, rows) => ({ put: [{ key: rows[0].key, value: 'x' }] }), 'damaged', /holds no envelope/],
  ['a state row under no row key', () => ({ put: [{ key: 'r/x', value: 'x' }] }), 'damaged', /stands under no row key/],
  ['a path twice', (_h, rows) => ({ put: [{ key: `${rows[0].key.slice(0, -4)}AAAA`, value: rows[0].value }] }), 'damaged', /names a path another row names/],
  ['rows that do not join', (h, rows) => { const at = rows.findIndex((r) => opened(r.value).path.tag === 'codec'); return { head: jcs(rootedOver(h, rows.filter((_r, i) => i !== at))), del: [rows[at].key] } }, 'damaged', /do not join/],
  ['another commitSeq in the head', (h) => ({ head: jcs({ ...h, commitSeq: '8' }) }), 'damaged', /commitSeq .* differs from the head/],
  ['a head that is malformed', (h) => ({ head: jcs({ ...h, attempts: 'x' }) }), 'damaged', /attempts is no list/],
  ['a head that is no JSON', () => ({ head: '{' }), 'damaged', /no JSON/],
  ['a head of another format', (h) => ({ head: jcs({ ...h, format: 'later' }) }), 'damaged', /the format "later"/],
  ['a head with a further family', (h) => ({ head: jcs({ ...h, families: { ...h.families, l: { version: 1 } } }) }), 'damaged', /the family l/],
  ['a head under another row key', (h) => ({ head: jcs({ ...h, keyCheck: checkOf({ raw: new Uint8Array(32).fill(9) }) }) }), 'damaged', /another row key/],
  ['a head of a newer codec', (h) => ({ head: jcs({ ...h, codec: CODEC + 1 }) }), 'damaged', /is newer than/],
  // what an opening takes: wrong only as what this call activated
  ['the attempt gone from the head and the rows', (h) => ({ head: jcs({ ...h, attempts: [] }), del: [`a/${moverAttempt}`] }), 'postcondition', null],
  ['another text in a row', (_h, rows) => { const r = rows.find((x) => x.value.includes('"faulty"')); return { put: [{ key: r.key, value: r.value.replace('faulty', 'Faulty') }] } }, 'postcondition', null],
]
/** A move whose activation is followed by `after(raw)`, or is itself changed by `own`; `seen(call, raw)` may throw or answer in place of a read made after it. */
async function confirmedWith ({ own, after, seen } = {}) {
  const { root } = await legacy(stateWith('faulty')), raw = root.connect(), conn = root.connect()
  const rowsOf = async (v) => (await raw.scan({ from: 'r/', to: 'r0', limit: 500 }, v)).rows
  let activated = null, calls = 0
  const read = (op, fn) => async (...a) => { if (activated !== null && seen) { const says = await seen({ op, n: ++calls, activated }, raw); if (says) return says } return fn(...a) }
  const res = await move({
    readHead: read('readHead', () => conn.readHead()),
    get: read('get', (...a) => conn.get(...a)),
    scan: read('scan', (...a) => conn.scan(...a)),
    commit: async (version, c) => {
      if (c.kind !== 'activate') return conn.commit(version, c)
      const { head = c.head, put = [], del = [] } = own ? own(JSON.parse(c.head), await rowsOf(version)) : {}
      const done = await conn.commit(version, { ...c, head, put, del, add: c.add.filter((r) => !del.includes(r.key)) })
      assert.equal(done.ok, true)
      if (after) await after(raw, JSON.parse(head), await rowsOf())
      activated = done.version
      return done
    },
  })
  assert.equal(res.kind === 'moved' ? res.version : activated, activated, 'the version told is that of the activation')
  return { res, root, raw }
}
const brief = (r) => [r.kind, r.kind === 'moved' ? r.check : r.reason, r.stock.inForce, r.stock.next, r.stock.leftover]
const opens = async (root) => (await refusal(engineOnRows(root.connect(), 1))) === 'opened'

test('confirmation: every kind of damage a load knows, under the activation\'s own token — a fault, by whatever outcome of the load it is told', T, async () => {
  for (const [name, change, reason, why] of FOUND) {
    const { res, root } = await confirmedWith({ own: change })
    assert.deepEqual(brief(res), ['fault', reason, 'rows', 'stop', false], name)
    if (why !== null) assert.match(res.why, why, name)
    assert.equal(await opens(root), why === null, name)
  }
})

test('confirmation: the same made by a commit after the activation — the activation stands, `moved` and moved on; what an opening refuses there is told in `next` and `why`', T, async () => {
  const sound = await confirmedWith({ after: (raw) => rewrite(raw, {}) })
  assert.deepEqual(brief(sound.res), ['moved', 'moved-on', 'rows', 'open-rows', false])
  for (const [name, change, , why] of FOUND) {
    const { res, root } = await confirmedWith({ after: (raw, h, rows) => rewrite(raw, change(h, rows)) })
    assert.deepEqual(brief(res), ['moved', 'moved-on', 'rows', why === null ? 'open-rows' : 'stop', false], name)
    if (why !== null) assert.match(res.stock.why, why, name)
    assert.equal(await opens(root), why === null, name)
  }
})

// The two things a result says, held apart: the verdict on this call's own act, and the advice on the stock last read. Every
// finding is met with every way the stock can stand at the closing reading of the head. What is expected is written out here.

/** the verdict and its reason, by what stands at the activation's own token; `why` names it */
const AT_OWN = {
  'the attempt listed without its row': ['fault', 'damaged', /lists an attempt without its row/],
  'the attempt row not listed': ['fault', 'damaged', /is not listed in the head/],
  'a row in no family': ['fault', 'damaged', /stands in no family/],
  'a state row gone': ['fault', 'damaged', /differ from the root/],
  'a state row without an envelope': ['fault', 'damaged', /holds no envelope/],
  'a state row under no row key': ['fault', 'damaged', /stands under no row key/],
  'a path twice': ['fault', 'damaged', /names a path another row names/],
  'rows that do not join': ['fault', 'damaged', /do not join/],
  'another commitSeq in the head': ['fault', 'damaged', /commitSeq .* differs from the head/],
  'a head that is malformed': ['fault', 'damaged', /attempts is no list/],
  'a head that is no JSON': ['fault', 'damaged', /no JSON/],
  'a head of another format': ['fault', 'damaged', /the format "later"/],
  'a head with a further family': ['fault', 'damaged', /the family l/],
  'a head under another row key': ['fault', 'damaged', /another row key/],
  'a head of a newer codec': ['fault', 'damaged', /is newer than/],
  'the attempt gone from the head and the rows': ['fault', 'postcondition', /another head than the one activated/],
  'another text in a row': ['fault', 'postcondition', /joins to another text/],
}
/** Found by a load at a later token: the verdict is `moved`, `moved-on`, whatever it is. These two an opening takes. */
const TAKEN_LATER = ['the attempt gone from the head and the rows', 'another text in a row']
const FOUND_WHY = Symbol('what was found')
/** the advice, by what stands at the closing reading: [inForce, next, leftover, what `why` says for `next`] */
const CLOSING = {
  'nothing has changed': ['rows', 'stop', false, FOUND_WHY],
  'a later commit has made the stock whole': ['rows', 'open-rows', false, null],
  // the head is one an opening acts on; that the rows under it are damaged nobody has looked at
  'a later commit has damaged the rows in another way': ['rows', 'open-rows', false, null],
  'a later commit has a head of another format': ['rows', 'stop', false, /the format "still later"/],
  // the port allows none of these three after an activation; a store that says so is believed about the stock
  'the store says legacy': ['old-value', 'later', false, null],
  'the store says moving': ['old-value', 'later', true, null],
  'the store says empty': ['none', 'stop', false, /the stock is empty/],
  'the head is not readable': ['rows', 'stop', false, FOUND_WHY],
  'the store says it is damaged': ['unknown', 'stop', false, /a head without the lock/],
}

for (const found of ['at the activation\'s own token', 'at a later token']) {
  test(`verdict and advice: each thing the confirmation can find ${found}, and each way the stock can stand at the closing reading`, T, async () => {
    const own = found === 'at the activation\'s own token'
    assert.deepEqual(Object.keys(AT_OWN), FOUND.map((f) => f[0]))
    let cells = 0, first
    for (const [name, change] of FOUND) for (const [closing, [inForce, next, leftover, stop]] of Object.entries(CLOSING)) {
      const label = `${name}; ${closing}`
      let whole, broken, heads = 0
      const change2 = (h, rows) => { const c = change(h, rows); whole = { h, rows }; broken = c; return c }
      const { res } = await confirmedWith({
        ...(own ? { own: change2 } : { after: (raw, h, rows) => rewrite(raw, change2(h, rows)) }),
        // the load reads the head once, the closing reading is the second
        seen: async ({ op }, raw) => {
          if (op !== 'readHead' || ++heads !== 2) return
          const { h, rows } = whole, all = [...rows, { key: `a/${moverAttempt}`, value: '' }]
          const undo = { head: jcs(h), put: all.filter((r) => broken.del?.includes(r.key) || broken.put?.some((p) => p.key === r.key)), del: (broken.put ?? []).filter((p) => !all.some((r) => r.key === p.key)).map((p) => p.key) }
          if (closing === 'a later commit has made the stock whole') await rewrite(raw, undo)
          if (closing === 'a later commit has damaged the rows in another way') await rewrite(raw, { ...undo, put: [...undo.put, { key: 'z/1', value: '' }] })
          if (closing === 'a later commit has a head of another format') await rewrite(raw, { ...undo, head: jcs({ ...h, format: 'still later' }) })
          if (closing === 'the head is not readable') raw.failRead()
          if (closing === 'the store says it is damaged') raw.damage('drop-lock')
          const says = { 'the store says legacy': { kind: 'legacy', version: 'x', state: stateWith('a') }, 'the store says moving': { kind: 'moving', version: 'x', state: stateWith('a'), progress: 'p' }, 'the store says empty': { kind: 'empty' } }[closing]
          if (says) return says
        },
      })
      const taken = !own && TAKEN_LATER.includes(name)
      const [kind, reason, why] = own ? AT_OWN[name] : ['moved', 'moved-on', AT_OWN[name][2]]
      const nextIs = taken && stop === FOUND_WHY ? 'open-rows' : next
      assert.deepEqual(brief(res), [kind, reason, inForce, nextIs, leftover], label)
      assert.equal(heads, 2, label)
      if (own) assert.match(res.why, why, label)
      // the verdict is to the letter the same, whatever stands at the closing reading
      const { stock, ...verdict } = res
      if (closing === 'nothing has changed') first = verdict; else assert.deepEqual(verdict, first, label)
      if (nextIs === 'stop') assert.match(stock.why, stop === FOUND_WHY ? why : stop, label)
      if (stop !== FOUND_WHY) assert.doesNotMatch(stock.why ?? '', why, `${label}: said of a stock it was not found in`)
      assert.doesNotMatch(stock.why ?? '', /the activation's own token/, `${label}: the verdict in the advice`)
      cells++
    }
    assert.equal(cells, 17 * 9)
  })
}

/** Before an activation: what ends the call. `heads`: the reading of the head that is the closing one; `staged`: the call's
 *  rows are left then; `verdict` at every closing, but `activated` where the stock was activated by another before a call that
 *  still had to look; `same`: the advice where nothing has changed, and what `why` says for it. */
const ENDED = {
  'the value does not decode': { value: '{"codec":', heads: 2, staged: false, verdict: ['refused', 'undecodable'], same: ['stop', /does not decode/] },
  'the value is not cut': { seams: { cut: () => cut({}) }, heads: 2, staged: false, verdict: ['refused', 'uncuttable'], same: ['stop', /is not cut into rows/] },
  'no row fits a stage': { options: { pageBytes: 600 }, heads: 2, staged: false, verdict: ['refused', 'capacity'], same: ['stop', /does not fit/] },
  'the rows do not join to the value': { seams: { cut: (s) => cut({ ...s, commitSeq: '6' }) }, heads: 3, staged: false, verdict: ['fault', 'join'], activated: ['fault', 'already'], same: ['stop', /do not give the old value back/] },
  'the rows read back differ': { once: ['scan', (r) => ({ ...r, rows: r.rows.slice(1) })], heads: 3, staged: false, verdict: ['fault', 'readback'], activated: ['fault', 'already'], same: ['later', null] },
  'a row in the way of the activation': { once: ['activate', () => ({ ok: false, reason: 'exists', key: 'a/x' })], instead: true, heads: 2, staged: true, verdict: ['fault', 'exists'], same: ['stop', /met the row a\/x/] },
  'the store rejects a scan as damaged': { once: ['scan', () => { throw new RecordStoreError('damaged', 'a row does not open') }], instead: true, heads: 2, staged: true, verdict: ['fault', 'damaged'], same: ['stop', /a row does not open/] },
  'the store rejects a stage as damaged': { once: ['stage', () => { throw new RecordStoreError('damaged', 'a row does not open') }], instead: true, heads: 2, staged: false, verdict: ['refused', 'damaged'], same: ['stop', /a row does not open/] },
  'a commit fails': { once: ['stage', () => { throw new RecordStoreError('failed', 'gone') }], instead: true, heads: 2, staged: false, verdict: ['fault', 'failed'], same: ['later', null] },
  'the store rejects a head as damaged': { once: ['readHead', () => { throw new RecordStoreError('damaged', 'a row does not open') }], instead: true, heads: 2, staged: false, verdict: ['refused', 'damaged'], same: ['later', null] },
}
/** the advice by what another did before the closing reading: where no row of a move was left, and where rows were */
const BEFORE_CLOSING = {
  'the value written again, one that can be moved': { clean: ['old-value', 'later', false, null], staged: ['old-value', 'later', true, null] },
  // beside rows of a move the value is decoded for the advice; alone, it is what the next call finds
  'the value written again, one that does not decode': { clean: ['old-value', 'later', false, null], staged: ['old-value', 'stop', true, /shape.*neither a mover nor the cleaner acts/] },
  'another mover has staged beside a good value': { clean: ['old-value', 'later', true, null], staged: ['old-value', 'later', true, null] },
  'another mover has activated a good value': { clean: ['rows', 'open-rows', false, null], staged: ['rows', 'open-rows', false, null] },
  'a newer library has activated': { clean: ['rows', 'stop', false, /is newer than/], staged: ['rows', 'stop', false, /is newer than/] },
  'the head is not readable any more': { clean: ['unknown', 'later', true, null], staged: ['unknown', 'later', true, null] },
  'the store says it is damaged': { clean: ['unknown', 'stop', true, /the stock is damaged: /], staged: ['unknown', 'stop', true, /the stock is damaged: /] },
}

test('verdict and advice: each thing that ends a call before an activation, and each way the stock can stand at the closing reading', T, async () => {
  const good = stateWith('good'), broken = { ...good, codec: CODEC, commitSeq: 'x' }
  let first
  for (const [name, end] of Object.entries(ENDED)) for (const closing of ['nothing has changed', ...Object.keys(BEFORE_CLOSING)]) {
    const label = `${name}; ${closing}`
    const { root, old } = await legacy(end.value ?? stateWith('a')), raw = root.connect(), conn = root.connect()
    let heads = 0, done = false
    const act = async () => {
      if (closing === 'the value written again, one that can be moved') await overwrite(old, good)
      if (closing === 'the value written again, one that does not decode') await overwrite(old, broken)
      if (closing === 'another mover has staged beside a good value') { await overwrite(old, good); await raw.commit((await raw.readHead()).version, { kind: 'stage', progress: 'p', put: [{ key: 'r/other', value: 'x' }] }) }
      if (/activated/.test(closing)) {
        await overwrite(old, good)
        assert.equal((await recover(root)).kind, 'moved', label)
        if (closing === 'a newer library has activated') await rewrite(raw, { head: jcs({ ...JSON.parse((await raw.readHead()).head), codec: CODEC + 1 }) })
      }
      if (closing === 'the store says it is damaged') raw.damage((await raw.readHead()).kind === 'moving' ? 'drop-lock' : 'stray-row')
    }
    const call = async (op, fn) => {
      if (op === 'readHead' && ++heads === end.heads) await act()
      if (heads >= end.heads && closing === 'the head is not readable any more') raw.failRead()
      if (end.once?.[0] !== op || done) return fn()
      done = true
      return end.instead ? end.once[1]() : end.once[1](await fn())
    }
    const res = await move({ readHead: () => call('readHead', () => conn.readHead()), get: (...a) => call('get', () => conn.get(...a)), scan: (...a) => call('scan', () => conn.scan(...a)), commit: (v, c) => call(c.kind, () => conn.commit(v, c)) }, end.options, end.seams)
    const [inForce, next, leftover, stop] = closing === 'nothing has changed' ? ['old-value', end.same[0], end.staged, end.same[1]] : BEFORE_CLOSING[closing][end.staged ? 'staged' : 'clean']
    const verdict = /activated/.test(closing) && end.activated ? (closing === 'a newer library has activated' ? end.verdict : end.activated) : end.verdict
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, res.stock.leftover], [...verdict, inForce, next, leftover], label)
    const { stock, ...did } = res
    if (stop !== null) assert.match(stock.why, stop, label)
    // where nothing of the call follows the closing reading, the verdict is to the letter the same whatever that reading says;
    // where the call still decides from it, the verdict names what ended it, and never what the advice says of the stock
    if (closing === 'nothing has changed') first = did
    else if (end.heads === 2) assert.deepEqual(did, first, label)
    if (end.same[1] !== null && closing !== 'nothing has changed') assert.doesNotMatch(stock.why ?? '', end.same[1], `${label}: said of a stock it was not found in`)
    if (closing !== 'nothing has changed' && stop !== null && end.heads === 2) assert.doesNotMatch(did.why, stop, `${label}: the advice in the verdict`)
    assert.ok(heads >= end.heads, label)
  }
})

test('verdict and advice: a finding goes along with the call\'s own commits only while the value is the one it was made on; a head rejected as damaged counts at the token asked under before, if the stock is still there', T, async () => {
  // the rows do not join, and the value is written again before they are taken out: the discard is the call's own, the value is not
  for (const written of [false, true]) {
    const { root, old } = await legacy(stateWith('a'))
    let heads = 0
    const res = await move(wrapped(root.connect(), { before: async (e) => { if (e.op === 'readHead' && ++heads === 2 && written) await overwrite(old, stateWith('b')) } }), {}, { cut: (s) => cut({ ...s, commitSeq: '6' }) })
    assert.deepEqual([...brief(res), heads], ['fault', 'join', 'old-value', written ? 'later' : 'stop', false, 3])
  }
  for (const written of [false, true]) {
    const { root, old } = await legacy(stateWith('a')), raw = root.connect()
    let heads = 0
    const res = await move(wrapped(root.connect(), {
      before: async (e) => {
        if (isCommit('stage')(e)) raw.fail({ end: 'unknown', written: false })
        if (e.op !== 'readHead') return
        if (++heads === 2) throw new RecordStoreError('damaged', 'a row does not open')
        if (heads === 3 && written) await overwrite(old, stateWith('b'))
      },
    }))
    assert.deepEqual([...brief(res), heads], ['fault', 'damaged', 'old-value', written ? 'later' : 'stop', false, 3])
  }
})

test('confirmation: a read that fails is no damage — at every read, at the activation\'s token or a later one, sound or damaged: `moved`, moved on', T, async () => {
  const damage = FOUND[0][1]
  for (const later of [null, () => ({}), damage]) {
    for (let at = 1; at <= LOAD_CALLS; at++) {
      let failed = false
      const { res } = await confirmedWith({
        after: later === null ? undefined : (raw, h, rows) => rewrite(raw, later(h, rows)),
        seen: ({ n }, raw) => { if (n === at) { failed = true; raw.failRead() } },
      })
      // the damage of the attempt row is found with the fifth call; a failure before it leaves it unseen
      const seen = later === damage && at > 5
      assert.equal(failed, true, `${at}`)
      assert.deepEqual(brief(res), ['moved', 'moved-on', 'rows', seen ? 'stop' : 'open-rows', false], `${at}`)
    }
  }
})

test('confirmation: the store itself rejects a read as damaged — proven at the activation\'s token where the head is still at it, at a later one where the stock stayed there, else not known; a store that stays damaged says nothing is in force', T, async () => {
  const reject = () => { throw new RecordStoreError('damaged', 'a row does not open') }
  for (let at = 1; at <= LOAD_CALLS; at++) {
    const own = (await confirmedWith({ seen: ({ n }) => { if (n === at) reject() } })).res
    assert.deepEqual(brief(own), ['fault', 'damaged', 'rows', 'stop', false], `${at}`)
    assert.match(own.why, /a row does not open/)
    // a later commit stands before the load: where the head could not be read, no token is known
    const later = (await confirmedWith({ after: (raw) => rewrite(raw, {}), seen: ({ n }) => { if (n === at) reject() } })).res
    assert.deepEqual(brief(later), ['moved', 'moved-on', 'rows', at === 1 ? 'open-rows' : 'stop', false], `${at}`)
    if (at > 1) assert.match(later.stock.why, /damaged: a row does not open/)
    // a commit between the rejection and the head read after it: the damage may be of either
    const between = (await confirmedWith({ seen: async ({ n }, raw) => { if (n === at) reject(); if (n === at + 1) await rewrite(raw, {}) } })).res
    assert.deepEqual(brief(between), ['moved', 'moved-on', 'rows', 'open-rows', false], `${at}`)
    // no head can be read after it
    const blind = (await confirmedWith({ seen: ({ n }, raw) => { if (n === at) reject(); if (n > at) raw.failRead() } })).res
    assert.deepEqual(brief(blind), ['moved', 'moved-on', 'rows', 'open-rows', false], `${at}`)
    for (const what of ['drop-lock', 'drop-head']) {
      const { res, root } = await confirmedWith({ seen: ({ n }, raw) => { if (n === at) raw.damage(what) } })
      assert.deepEqual(brief(res), ['moved', 'moved-on', 'unknown', 'stop', false], `${at} ${what}`)
      assert.match(res.stock.why, /the stock is damaged/)
      await assert.rejects(root.connect().readHead(), (e) => e.code === 'damaged')
    }
  }
})

test('confirmation: a store that says another kind of stock after it accepted the activation — a fault under the activation\'s token; `empty`, which has no token, proves nothing', T, async () => {
  for (const kind of ['legacy', 'moving', 'empty']) {
    for (const own of kind === 'empty' ? [false] : [true, false]) {
      const { root } = await legacy(stateWith('a')), conn = root.connect()
      let activated = null
      const res = await move({
        readHead: async () => (activated === null ? conn.readHead() : kind === 'empty' ? { kind } : { kind, version: own ? activated : 'later', state: stateWith('a'), ...(kind === 'moving' ? { progress: 'p' } : {}) }),
        get: (...a) => conn.get(...a),
        scan: (...a) => conn.scan(...a),
        commit: async (v, c) => { const r = await conn.commit(v, c); if (c.kind === 'activate') activated = r.version; return r },
      })
      const told = kind === 'empty' ? ['none', 'stop', false] : ['old-value', own ? 'stop' : 'later', kind === 'moving']
      assert.deepEqual(brief(res), [...(own ? ['fault', 'damaged'] : ['moved', 'moved-on']), ...told], `${kind} ${own}`)
    }
  }
})

test('move: a commit of an engine right after the activation, before the confirmation or before an unknown activation is settled — `moved` by the attempt or as moved on; where the opening took the attempt over, a fault that says it was activated', T, async () => {
  for (const unknown of [false, true]) {
    for (const predecessorEnded of [false, true]) {
      const { root } = await legacy(stateWith('a'))
      const raw = root.connect()
      const conn = wrapped(root.connect(), {
        before: (e) => { if (unknown && isCommit('activate')(e)) raw.fail({ end: 'unknown', written: true }) },
        after: async (e) => {
          if (!isCommit('activate')(e)) return
          const engine = await engineOnRows(root.connect(), 1, { predecessorEnded })
          await engine.act('o.note', { text: 'foreign' }, T0, { actId: 'f' })
        },
      })
      const res = await move(conn), label = `${unknown} ${predecessorEnded}`
      if (unknown && predecessorEnded) assert.deepEqual([res.kind, res.reason, res.changed, res.stock.next, res.stock.inForce], ['fault', 'already', true, 'open-rows', 'rows'], label)
      else assert.deepEqual([res.kind, res.check], ['moved', unknown ? 'attempt' : 'moved-on'], label)
      const got = await loadLogical(raw, checkOf(), null)
      assert.deepEqual([got.kind, got.state.profile.body.note, got.state.commitSeq], ['loaded', 'foreign', '8'], label)
    }
  }
})

test('move: a writer before each load of the confirmation — `moved`, moved on', T, async () => {
  const { root } = await legacy(stateWith('a'))
  const other = root.connect()
  let activated = false, writes = 0
  const conn = wrapped(root.connect(), {
    before: async (e) => { if (activated && e.op === 'scan') { writes++; await rewrite(other, {}) } },
    after: (e) => { if (isCommit('activate')(e)) activated = true },
  })
  const res = await move(conn)
  assert.deepEqual([res.kind, res.check, res.stock.inForce], ['moved', 'moved-on', 'rows'])
  assert.equal(writes, 9)
  assert.equal(await oneInForce(root, stateWith('a')), 'rows')
})

// ── any order ───────────────────────────────────────────────────────────

test('move: generated schedules — one to three movers, an old writer, cleaners told falsely that a mover ended, commits that fail or end unknown, reads that fail — every result says what the stock was when the store last answered it; one activation, of the last old value; whatever is left can be cleared and moved', T, async (t) => {
  const generator = (s) => () => { s = s + 0x6D2B79F5 | 0; let x = Math.imul(s ^ s >>> 15, 1 | s); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 2 ** 32 }
  const tally = {}, wrong = []
  for (let seed = 1; seed <= 600; seed++) {
    const r = generator(seed), { root } = await legacy(stateWith('w0')), obs = root.connect()
    const say = (m) => wrong.push(`seed ${seed}: ${m}`)
    let lastOld = textOf(stateWith('w0')), kind = 'legacy'
    const waiting = [], actors = []
    /** one call of an actor, made when the schedule names it; then the stock is looked at, before the actor hears the answer */
    const actor = (name, run) => {
      const raw = root.connect(), a = { name, accepted: 0, last: null, done: false }
      const call = (op, fn) => new Promise((resolve, reject) => waiting.push(async () => {
        const p = r()
        if (op === 'commit') { if (p < 0.05) raw.fail({ end: 'unknown', written: p < 0.025 }); else if (p < 0.12) raw.fail({ end: 'failed' }) } else if (op === 'read' && p < 0.02) raw.failRead()
        let out, err
        try { out = await fn() } catch (e) { err = e }
        if (op === 'commit' && (err?.code === 'unknown' || out?.ok)) a.accepted++
        const top = await obs.readHead()
        if (top.kind === 'records' && kind !== 'records') {
          const got = await loadLogical(root.connect(), checkOf(), null)
          if (got.kind !== 'loaded' || jcs(got.state) !== lastOld) say('activated something else than the last old value')
        }
        if (top.kind !== 'records') { if (kind === 'records') say(`back from records to ${top.kind}`); lastOld = textOf(top.state) }
        a.last = kind = top.kind
        if (err === undefined) resolve(out); else reject(err)
      }))
      a.conn = { readHead: () => call('read', () => raw.readHead()), get: (...x) => call('read', () => raw.get(...x)), scan: (...x) => call('read', () => raw.scan(...x)), commit: (...x) => call('commit', () => raw.commit(...x)) }
      actors.push(a)
      run(a, raw, call).then((res) => { a.res = res }, (e) => { say(`${name} threw ${e.stack}`) }).finally(() => { a.done = true })
    }
    const same = r() < 0.5, options = r() < 0.5 ? { pageBytes: 3000, pageSize: 20 } : {}
    for (let i = 0, n = 1 + Math.floor(r() * 3); i < n; i++) actor('mover', (a) => move(a.conn, { ...options, entropy: ent(same ? MOVER : 50 + i) }))
    if (r() < 0.6) {
      actor('old', async (_a, raw, call) => {
        const port = raw.oldPort()
        for (let i = 1; i <= 2; i++) {
          const s = await call('old', () => port.read())
          if (s.state === ROWS_LOCK) return
          await call('old', () => port.commit(s.version, stateWith(`w${i}`)))
        }
      })
    }
    if (r() < 0.5) {
      actor('cleaner', async (a) => {
        for (let i = 0; i < 4; i++) {
          let top
          try { top = await a.conn.readHead() } catch { continue }
          if (top.kind === 'records') return
          const before = a.accepted
          if (top.kind === 'moving') { const c = await clear(a.conn, top.version, { pageSize: options.pageSize ?? 500 }); if ((c.kind === 'refused' || c.changed === false) && a.accepted !== before) say(`the cleaner says ${c.kind} after a commit`) }
        }
      })
    }
    for (let steps = 0; ; steps++) {
      // every actor waits at a call or has ended: private work between two calls takes WebCrypto and turns
      const from = performance.now()
      while (waiting.length < actors.filter((a) => !a.done).length && performance.now() - from < 30_000) await new Promise((resolve) => setImmediate(resolve))
      if (waiting.length === 0 || steps > 10_000) { if (waiting.length || actors.some((a) => !a.done)) say('no end'); break }
      await waiting.splice(Math.floor(r() * waiting.length), 1)[0]()
    }
    const results = actors.filter((a) => a.name === 'mover' && a.res)
    for (const { res, last, accepted } of results) {
      const said = `${res.kind} ${res.reason ?? res.check ?? ''} ${res.stock.inForce} ${res.stock.next} ${res.stock.leftover}`
      tally[said] = (tally[said] ?? 0) + 1
      if ((res.kind === 'refused' || res.kind === 'already') && accepted) say(`${said} after a commit`)
      const was = { records: 'rows', legacy: 'old-value', moving: 'old-value' }[last]
      if (res.stock.inForce !== was && res.stock.inForce !== 'unknown') say(`${said}, the stock was ${last}`)
      if (res.stock.leftover !== (last === 'moving') && res.stock.inForce !== 'unknown') say(`${said}, the stock was ${last}`)
      if (last === 'records' && res.stock.inForce === 'rows' && res.stock.next !== 'open-rows') say(`${said}, and the rows open`)
    }
    if (results.filter((a) => a.res.kind === 'moved').length > 1) say('two moved')
    if (kind !== 'records') { const res = await recover(root, { entropy: ent(99) }); if (res.kind !== 'moved') say(`not moved after it: ${res.kind}`) }
    const got = await loadLogical(root.connect(), checkOf(), null)
    if (got.kind !== 'loaded' || jcs(got.state) !== lastOld) say('not the last old value at the end')
  }
  for (const [k, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) t.diagnostic(`${n} ${k}`)
  assert.deepEqual(wrong.slice(0, 10), [])
  // the case the reading before a result is for did come up
  assert.ok(tally['fault failed rows open-rows false'] > 0, jcs(tally))
})

// ── refusals ────────────────────────────────────────────────────────────

test('move: refused with nothing written — empty, damaged, an old value that does not decode, a budget no row fits, a path too long; records under another key, format, codec or a broken head; records of this format are `already`, from the head alone', T, async () => {
  const refused = async (root, reason, inForce, options = {}) => {
    const before = await everything(root.connect()).catch((e) => e.code), commits = root.commitsBegun
    const conn = wrapped(root.connect()), res = await move(conn, options)
    assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next], ['refused', reason, inForce, 'stop'], jcs(res))
    assert.deepEqual(await everything(root.connect()).catch((e) => e.code), before)
    assert.equal(root.commitsBegun, commits)
    // from the head alone; where the value or the store was judged, the head is read again for what the result says
    assert.deepEqual(conn.log.map(fmt), Array(['undecodable', 'capacity', 'uncuttable'].includes(reason) || inForce === 'unknown' ? 2 : 1).fill('readHead'), reason)
    if (reason !== 'damaged') await told(root, res)
    return res
  }
  await refused(new InMemoryRecordStore(), 'empty', 'none')
  for (const [value, code] of [['{"codec":', 'not-json'], [{ ...emptyState(CODEC), codec: CODEC + 1 }, 'codec-newer'], [ROWS_LOCK, 'codec-newer'], [{ codec: 1 }, 'codec-unknown']]) {
    assert.match((await refused((await legacy(value)).root, 'undecodable', 'old-value')).why, new RegExp(code))
  }
  await refused((await legacy(stateWith('c'))).root, 'capacity', 'old-value', { pageBytes: 600 })
  const long = stateWith('l')
  long.acts = { ['k'.repeat(70_000)]: { actId: 'k'.repeat(70_000), inputHash: 'uEi' + 'A'.repeat(43), commitSeq: '1', outboundDigests: [], events: [], at: T0 } }
  decodeState(long)
  assert.match((await refused((await legacy(long)).root, 'capacity', 'old-value')).why, /path/)
  const uncut = await legacy(stateWith('c'))
  const res = await move(uncut.root.connect(), {}, { cut: () => cut({}) })
  assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next, uncut.root.commitsBegun], ['refused', 'uncuttable', 'old-value', 'stop', 0])

  const moved = async () => { const { root } = await legacy(stateWith('r')); assert.equal((await move(root.connect())).kind, 'moved'); return root }
  const root = await moved(), conn = wrapped(root.connect())
  assert.deepEqual(await move(conn), { kind: 'already', version: (await root.connect().readHead()).version, stock: { inForce: 'rows', next: 'open-rows', leftover: false } })
  assert.deepEqual(conn.log.map(fmt), ['readHead'])
  await refused(root, 'row-key', 'rows', { rowKey: otherRowKey })
  for (const [change, reason] of [[(h) => ({ ...h, format: 'later' }), 'format'], [(h) => ({ ...h, codec: CODEC + 1 }), 'codec'], [(h) => ({ ...h, attempts: 'x' }), 'damaged']]) {
    const other = await moved(), top = await other.connect().readHead()
    await rewrite(other.connect(), { head: jcs(change(JSON.parse(top.head))) })
    await refused(other, reason, 'rows')
  }
  for (const what of ['drop-lock', 'drop-head']) { const other = await moved(); other.damage(what); await refused(other, 'damaged', 'unknown') }
  const stray = (await legacy(stateWith('s'))).root
  stray.damage('stray-row')
  await refused(stray, 'damaged', 'unknown')
})

test('move: an old value written meanwhile that does not decode — the call\'s own rows are cleared; a fault that names it, never `refused`; beside a dead mover\'s rows mover and cleaner refuse, untouched', T, async () => {
  const BROKEN = '{"codec":'
  const { root, old } = await legacy(stateWith('a'))
  let w = false
  const conn = wrapped(root.connect(), { before: async (e) => { if (isCommit('activate')(e) && !w) { w = true; await overwrite(old, BROKEN) } } })
  const res = await move(conn)
  assert.deepEqual([res.kind, res.reason, res.changed, res.stock.inForce, res.stock.next, res.stock.leftover], ['fault', 'undecodable', true, 'old-value', 'stop', false])
  assert.deepEqual(conn.log.filter(isCommit()).map(fmt), ['stage:ok', 'activate:conflict', 'discard:ok'])
  assert.deepEqual([(await old.read()).state, (await contentsOf(root.connect())).rows.length], [BROKEN, 0])

  const dead = await leftOver()
  await overwrite(dead.old, BROKEN)
  const before = await everything(dead.root.connect())
  const r = await move(dead.root.connect())
  // no later call of this library helps here, and it is said (review N-4)
  assert.deepEqual([r.kind, r.reason, r.stock.inForce, r.stock.next, r.stock.leftover], ['refused', 'moving', 'old-value', 'stop', true])
  assert.match(r.stock.why, /does not decode \(not-json\).*neither a mover nor the cleaner/)
  const c = await clearMoveOn(dead.root.connect(), { expectedMovingVersion: before.version, predecessorEnded: true })
  assert.deepEqual([c.kind, c.reason], ['refused', 'undecodable'])
  assert.deepEqual(await everything(dead.root.connect()), before)
  // a value that decodes written over it: cleaned and moved
  await overwrite(dead.old, stateWith('b'))
  assert.equal((await recover(dead.root)).kind, 'moved')
})

test('move: a WebCrypto that fails at each of its calls — a fault `crypto`, to be tried later, one stock in force, and the next call moves it', T, async (t) => {
  const value = stateWith('w')
  const failing = (at) => { let n = 0; const s = crypto.subtle, call = (name) => (...a) => (n++ === at ? Promise.reject(new Error('gone')) : s[name](...a)); return { sign: call('sign'), digest: call('digest'), get calls () { return n } } }
  const clean = failing(-1)
  assert.equal((await move((await legacy(value)).root.connect(), { ...SMALL, subtle: clean })).kind, 'moved')
  let rows = 0
  for (let at = 0; at < clean.calls; at++) {
    const { root } = await legacy(value)
    const res = await move(root.connect(), { ...SMALL, subtle: failing(at) })
    await told(root, res, `${at}`)
    if ((await oneInForce(root, value, `${at}`)) === 'rows') { rows++; assert.deepEqual([res.kind, res.check], ['moved', 'moved-on'], `${at}`) } else assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next], ['fault', 'crypto', 'old-value', 'later'], `${at}`)
    if (res.kind !== 'moved') assert.equal((await recover(root)).kind, 'moved')
  }
  t.diagnostic(`${clean.calls} calls, ${rows} of them after the activation`)
  assert.ok(rows > 0 && rows < clean.calls)
})

// ── progress ────────────────────────────────────────────────────────────

test('progress: every report says what the store has accepted by then, through a restart; the total is there from the first stage; nothing says moved; what a report throws, or how long it takes, changes nothing', T, async () => {
  const v1 = stateWith('first'), v2 = stateWith('second', 1500)
  for (const mode of ['plain', 'throws', 'rejects', 'slow']) {
    const { root, old } = await legacy(v1)
    const seen = [], wrong = []
    let w = false, stagedNow = 0, done = false
    const conn = wrapped(root.connect(), {
      before: async (e) => {
        const p = seen.at(-1)?.phase
        const fits = isCommit('stage')(e) ? p === 'writing' : isCommit('discard')(e) ? p === 'clearing' : isCommit('activate')(e) ? p === 'activating' : true
        if (!fits) wrong.push(`${e.kind} under ${p}`)
        if (isCommit('activate')(e) && !w) { w = true; await overwrite(old, v2) }
      },
      after: (e) => { if (e.end === 'ok' && isCommit('stage')(e)) stagedNow++; if (isCommit('discard')(e)) stagedNow = 0 },
    })
    const onProgress = (p) => {
      if (done) wrong.push('a report after the result')
      seen.push(p)
      if ('written' in p && p.written !== stagedNow) wrong.push(`${jcs(p)} with ${stagedNow} accepted`)
      if (mode === 'throws') throw new Error('display')
      if (mode === 'rejects') return Promise.reject(new Error('display'))
      if (mode === 'slow') return new Promise((r) => setTimeout(r, 1))
    }
    const res = await move(conn, { ...SMALL, onProgress })
    done = true
    assert.deepEqual([res.kind, res.restarts, wrong], ['moved', 1, []], mode)
    const phases = seen.map((p) => `${p.start}:${p.phase}`)
    const n = [1, 2].map((s) => seen.find((p) => p.start === s && p.phase === 'writing').stages)
    assert.equal(n[0] + n[1], res.stages)
    assert.deepEqual(phases, [1, 2].flatMap((s) => [`${s}:decoding`, ...Array(n[s - 1] + 1).fill(`${s}:writing`), `${s}:reading-back`, `${s}:activating`, ...(s === 1 ? ['1:clearing'] : [])]))
    for (const s of [1, 2]) assert.deepEqual(seen.filter((p) => p.start === s && p.phase === 'writing').map((p) => [p.written, p.stages]), Array.from({ length: n[s - 1] + 1 }, (_, i) => [i, n[s - 1]]))
    assert.ok(!seen.some((p) => 'stages' in p && (p.phase === 'decoding' || p.phase === 'clearing')), 'no number where none is known')
    assert.ok(seen.every(Object.isFrozen))
    await holdsExactly(root, v2)
  }
  // a stage the store did not confirm is not counted
  const { root } = await legacy(v1), raw = root.connect(), seen = []
  let n = 0
  const res = await move(wrapped(root.connect(), { before: (e) => { if (isCommit('stage')(e) && n++ === 1) raw.fail({ end: 'unknown', written: true }) } }), { ...SMALL, onProgress: (p) => { seen.push(p) } })
  assert.equal(res.kind, 'moved')
  assert.deepEqual(seen.filter((p) => p.start === 1 && p.phase === 'writing').map((p) => p.written), [0, 1])
})

// ── the cleaner, over rows of this format ───────────────────────────────

/** a stock beside whose old value a mover that died left its rows */
async function leftOver (value = stateWith('left')) {
  const { root, old } = await legacy(value)
  const dead = gate()
  move(wrapped(root.connect(), { before: (e) => { if (e.op === 'scan') { dead.open(); return new Promise(() => {}) } } }), { ...SMALL, entropy: ent(3) })
  await dead.p
  return { root, old, value, version: (await root.connect().readHead()).version }
}
const clear = (conn, version, options = {}) => clearMoveOn(conn, { expectedMovingVersion: version, predecessorEnded: true, ...options })

test('clear: a stale observation (an old write, another cleaner, another cleaner and a new mover) — refused, nothing touched', T, async () => {
  for (const act of [
    async ({ old }) => { await overwrite(old, stateWith('w')) },
    async ({ root, version }) => { await clear(root.connect(), version) },
    async ({ root, version }) => { await clear(root.connect(), version); const b = pausable(root, 2); await b.stopped },
  ]) {
    const left = await leftOver()
    await act(left)
    const before = await everything(left.root.connect()), commits = left.root.commitsBegun
    const c = await clear(left.root.connect(), left.version)
    assert.deepEqual([c.kind, c.reason], ['refused', before.kind === 'moving' ? 'stale' : 'not-moving'])
    assert.deepEqual(await everything(left.root.connect()), before)
    assert.equal(left.root.commitsBegun, commits)
  }
})

test('clear: every fault at each page, and a cleaner that dies before each of its calls — the old value in force throughout; a fresh observation clears, and the stock moves', T, async () => {
  const options = { pageSize: 25 }, probe = await leftOver(), clean = wrapped(probe.root.connect())
  const pages = (await clear(clean, probe.version, options)).pages
  assert.ok(pages >= 3)
  const finish = async ({ root, value }, label) => {
    assert.equal(await oneInForce(root, value, label), 'old-value')
    assert.equal((await recover(root)).kind, 'moved', label)
    await holdsExactly(root, value, [RECOVERED])
  }
  for (let at = 0; at < pages; at++) {
    for (const fault of FAULTS) {
      const left = await leftOver(), raw = left.root.connect(), label = `page ${at} ${jcs(fault)}`
      let n = 0
      const conn = wrapped(left.root.connect(), { before: (e) => { if (isCommit()(e) && n++ === at) raw.fail(fault) } })
      const c = await clear(conn, left.version, options), unknown = fault.end === 'unknown'
      assert.deepEqual([c.kind, c.reason, c.changed, c.pages], ['stopped', unknown ? 'unknown' : 'failed', unknown || at > 0, at], label)
      assert.equal(conn.log.filter(isCommit()).length, at + 1, `${label}: nothing after the fault`)
      await finish(left, label)
    }
  }
  for (let at = 0; at < clean.log.length; at++) {
    const left = await leftOver(), dead = gate()
    clear(wrapped(left.root.connect(), { before: (_e, i) => { if (i === at) { dead.open(); return new Promise(() => {}) } } }), left.version, options)
    await dead.p
    await finish(left, `the cleaner dead before call ${at}`)
  }
})

test('clear: the stock is damaged after pages were cleared — `stopped`, changed; before the first, `refused`', T, async () => {
  for (const pages of [0, 1, 2]) {
    const left = await leftOver()
    let n = 0
    const conn = wrapped(left.root.connect(), { before: (e) => { if (isCommit()(e) && n++ === pages) left.root.damage('drop-lock') } })
    const c = await clear(conn, left.version, { pageSize: 25 })
    if (pages === 0) assert.deepEqual([c.kind, c.reason], ['refused', 'damaged'])
    else assert.deepEqual([c.kind, c.reason, c.changed, c.pages], ['stopped', 'damaged', true, pages])
  }
})

test('clear: a mover that stages right after the last discard is never touched; the acknowledgement and the version are required, before anything is read', T, async () => {
  const left = await leftOver()
  let b = null, mid = null
  const conn = wrapped(left.root.connect(), { after: async (e) => { if (isCommit('discard')(e) && e.progress === null) { b = pausable(left.root, 2); await b.stopped; mid = await everything(left.root.connect()) } } })
  assert.equal((await clear(conn, left.version, { pageSize: 25 })).kind, 'cleared')
  assert.deepEqual(await everything(left.root.connect()), mid)
  assert.equal(mid.kind, 'moving')
  b.release()
  assert.equal((await b.result).kind, 'moved')
  await holdsExactly(left.root, left.value)
  const other = await leftOver(), log = wrapped(other.root.connect())
  for (const o of [{ expectedMovingVersion: other.version }, { expectedMovingVersion: other.version, predecessorEnded: 'yes' }, { predecessorEnded: true }]) await assert.rejects(clearMoveOn(log, o), TypeError)
  assert.equal(log.log.length, 0)
})

// ── entrances ───────────────────────────────────────────────────────────

test('entrances: no public one moves or opens rows; options of the wrong shape throw before anything is read; an opening refuses `legacy` and `moving`; a holder opens a moved stock under the same key only', T, async () => {
  for (const name of ['moveToLogicalRows', 'moveLogical', 'clearMoveOn']) assert.equal(root[name], undefined)
  await assert.rejects(createHolder({ records: new InMemoryRecordStore(), keys }), TypeError)
  const { root: stock } = await legacy(stateWith('e')), conn = wrapped(stock.connect())
  for (const o of [undefined, null, {}, { rowKey: 'k' }, { rowKey, onProgress: 1 }, { rowKey, pageBytes: 0 }, { rowKey, pageBytes: RECORD_LIMITS.commitBytes + 1 }, { rowKey, pageSize: 501 }]) await assert.rejects(moveToLogicalRows(conn, o), TypeError, String(o))
  assert.equal(conn.log.length, 0)
  const open = (o = under) => createLogicalHolderOn(stock.connect(), { keys }, {}, o)
  await assert.rejects(open(), (e) => e instanceof InfraError && /legacy/.test(e.message))
  const top = await stock.connect().readHead()
  await stock.connect().commit(top.version, { kind: 'stage', progress: 'p' })
  await assert.rejects(open(), (e) => e instanceof InfraError && /moving/.test(e.message))
  await clearMoveOn(stock.connect(), { expectedMovingVersion: (await stock.connect().readHead()).version, predecessorEnded: true })
  assert.equal((await moveToLogicalRows(stock.connect(), { rowKey })).kind, 'moved')
  await assert.rejects(open({ rowKey: otherRowKey }), (e) => e instanceof InfraError && e.code === 'store-row-key')
  assert.ok(await open())
})

// ── a holder on a moved stock ───────────────────────────────────────────

test('holder: every act of the scenarios on a moved stock gives, commit by commit, the state it gives on a stock written as rows; no counter goes back; every commit loads cold as it was admitted', T, async (t) => {
  for await (const stock of stocks([3])) {
    const start = BigInt(stock.hub.commitSeq)
    for (const [name, scenario] of Object.entries(SCENARIOS)) {
      const moved = await scenario({ ...stock, logical: 'moved', checkLoads: true }), written = await scenario({ ...stock, logical: true })
      assert.deepEqual(moved.loads.differed, [], name)
      assert.deepEqual(moved.map((c) => c.next.commitSeq), written.map((c) => c.next.commitSeq), name)
      assert.ok(moved.every((c, i) => jcs(c.next) === jcs(written[i].next)), `${name}: the same states`)
      let seq = null, when = stock.hub.lastWhen
      for (const c of moved) {
        assert.ok(BigInt(c.next.commitSeq) > start && (seq === null || BigInt(c.next.commitSeq) === seq + 1n) && c.next.lastWhen >= when, `${name}: a counter`)
        seq = BigInt(c.next.commitSeq); when = c.next.lastWhen
      }
      t.diagnostic(`${name}: ${moved.length} commits from ${start}`)
    }
  }
})

test('holder: generated sequences of acts, conflicts, faults and restarts on moved stocks against the old store as the model', T, async () => {
  const all = [], roots = []
  for (let seed = 1; seed <= 60; seed++) {
    const { root } = await legacy(emptyState(CODEC))
    assert.equal((await move(root.connect(), { entropy: ent(200) })).kind, 'moved')
    all.push(await drive({
      stock: () => root,
      engine: async (ports, modules, opts, { stock, ...opening }) => ({ engine: await createEngineOn(logicalRows(rootsSeen(stock, roots), { rowKey, ...opening }), ports, modules, opts) }),
    }, seed, { restarts: true }))
  }
  assert.equal(all.length, 60)
  assert.equal(roots.filter((r) => r.head !== r.rows).length, 0)
  assert.ok(roots.length > 500)
})
