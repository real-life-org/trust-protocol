// The root of the state rows in the head of the logical rows TEST format (src/rows-tree.ts, src/rows-logical.ts), at a
// stock of some hundred rows. What must hold:
//
//   - a load finds that the rows that stand are not the ones the head was written over: a row missing, one too many, an
//     older one, a head put back beside newer rows; damage at every entrance that loads, nothing written;
//   - what it cannot find is held as a test too, named so;
//   - the tree in memory moves on with a commit that landed and with no other: after a conflict, a commit confirmed as
//     not written, a lost answer, the next commit writes the right root;
//   - a digest of the tree that fails has one typed answer in every writer and at a load, the answer the row key's
//     failing HMAC has; nothing is written and nothing in memory moves, so the next call goes on.
// The tree itself: rows-tree.test.mjs. The root after every commit of generated histories: engine-logical-model.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seedKeys, InfraError } from '../dist/index.js'
import { createEngineOn } from '../dist/engine.js'
import { logicalRows } from '../dist/engine-logical.js'
import { RowKeys } from '../dist/rows-key.js'
import { loadLogical, writeLogicalStock } from '../dist/rows-logical.js'
import { InMemoryRecordStore, createLogicalEngine, logicalStock, scriptedEntropy } from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { rewrite } from './rows-fixture.mjs'
import { checkOf, contentsOf, envelope, key, keyOf, opened, rootsSeen, under } from './rows-logical-fixture.mjs'

const T = { timeout: 120_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-24T10:00:00Z')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const code = (c) => (e) => e instanceof InfraError && e.code === c
const byRoot = (e) => code('store-damaged')(e) && /differ from the root/.test(e.message)

/** sets the pair nonces: one row each */
const mod = (hooks = {}) => ({
  name: 'o',
  commands: {
    'o.set': {
      human: true,
      async prepare () { const h = hooks.prepare; hooks.prepare = undefined; if (h) await h() },
      apply: (state, _p, input) => ({ state: { ...state, register: { ...state.register, pairNonces: { ...state.register.pairNonces, ...input } } } }),
    },
    'o.drop': {
      human: true,
      apply: (state, _p, input) => ({ state: { ...state, register: { ...state.register, pairNonces: Object.fromEntries(Object.entries(state.register.pairNonces).filter(([k]) => !input.includes(k))) } } }),
    },
  },
})
const open = async (stock, n) => (await createLogicalEngine({ keys, entropy: ent(n) }, [mod()], {}, { ...under, stock })).engine
const nonce = (k) => key('register.pairNonces', k)
const nonces = async (engine) => (await engine.snapshot()).state.register.pairNonces

/**
 * A stock of some 350 rows and its history: `before` as it stood, `after` as it stands once a commit replaced n7, one
 * added `new` and one deleted n9. The engine that wrote it goes on.
 */
async function history () {
  const stock = logicalStock()
  const engine = await open(stock, 1)
  await engine.act('o.set', Object.fromEntries(Array.from({ length: 330 }, (_, i) => [`n${i}`, 'first'])), T0, { actId: 'a1' })
  const conn = stock.connect(), before = await contentsOf(conn)
  await engine.act('o.set', { n7: 'second' }, T0 + 1, { actId: 'a2' })
  await engine.act('o.set', { new: 'first' }, T0 + 2, { actId: 'a3' })
  await engine.act('o.drop', ['n9'], T0 + 3, { actId: 'a4' })
  const after = await contentsOf(conn)
  assert.ok(after.rows.length > 330)
  const row = (c, k) => c.rows.find((r) => r.key === k)
  return { stock, engine, conn, before, after, row }
}

const attemptsOf = (c) => JSON.parse(c.head).attempts
/** label; the raw write made of the history; which check of the load says it */
const DAMAGE = [
  ['a row deleted', () => ({ del: [nonce('n5')] }), byRoot],
  ['the row an own commit wrote last deleted', () => ({ del: [key('acts', 'a4')] }), byRoot],
  ['a row replaced by an older one of itself', ({ before, row }) => ({ put: [row(before, nonce('n7'))] }), byRoot],
  ['a row that a commit deleted put back', ({ before, row }) => ({ put: [row(before, nonce('n9'))] }), byRoot],
  ['the head of an earlier commit beside the rows that stand', ({ before }) => ({ head: before.head }), /lists? an attempt|is not listed/],
  ['the root of an earlier commit in the head that stands', ({ before, after }) => {
    const h = JSON.parse(after.head)
    h.families.r.root = JSON.parse(before.head).families.r.root
    return { head: jcs(h) }
  }, byRoot],
  ['the head of an earlier commit with the attempts it lists', ({ before, after }) => ({
    head: jcs({ ...JSON.parse(before.head), commitSeq: JSON.parse(after.head).commitSeq }),
    put: attemptsOf(before).map((id) => ({ key: `a/${id}`, value: '' })), del: attemptsOf(after).map((id) => `a/${id}`),
  }), byRoot],
  ['a row put at the key of another path', ({ after, row }) => ({ del: [nonce('n5')], put: [{ key: nonce('elsewhere'), value: row(after, nonce('n5')).value }] }), byRoot],
  ['a row put at a key of another collection', ({ after, row }) => ({ del: [nonce('n5')], put: [{ key: keyOf({ path: { tag: 'elsewhere', key: ['n5'] } }), value: row(after, nonce('n5')).value }] }), byRoot],
  ['a row put at the key of another row key', ({ after, row }) => ({ del: [nonce('n5')], put: [{ key: keyOf({ path: { tag: 'register.pairNonces', key: ['n5'] } }, { raw: new Uint8Array(32) }), value: row(after, nonce('n5')).value }] }), byRoot],
  ['a row copied to a second key', ({ after, row }) => ({ put: [{ key: nonce('elsewhere'), value: row(after, nonce('n5')).value }] }), /names a path another row names/],
  ['a new row nobody committed', () => ({ put: [{ key: nonce('x'), value: envelope({ path: { tag: 'register.pairNonces', key: ['x'] } }, '"1"', '01'.repeat(16) + '.4') }] }), byRoot],
  ['two rows with their ids exchanged', ({ after, row }) => {
    const [a, b] = [row(after, nonce('n5')), row(after, nonce('n7'))].map((r) => ({ ...opened(r.value), key: r.key }))
    return { put: [[a, b.id], [b, a.id]].map(([r, id]) => ({ key: r.key, value: envelope(r, r.text, id) })) }
  }, byRoot],
]
const says = (want) => (e) => (typeof want === 'function' ? want(e) : code('store-damaged')(e) && want.test(e.message))

test('root: rows that are not the ones the head was written over are damage at the next load — at an opening, at a read of the running engine, which then locks; nothing is written', T, async () => {
  for (const [label, change, want] of DAMAGE) {
    const h = await history()
    await rewrite(h.conn, change(h))
    const before = jcs(await contentsOf(h.conn)), commits = h.stock.commitsBegun
    await assert.rejects(open(h.stock, 2), says(want), label)
    await assert.rejects(h.stock.state(under), /cannot be read/, label)
    await assert.rejects(h.engine.act('o.set', { n1: 'x' }, T0 + 9, { actId: 'b1' }), says(want), label)
    for (const call of [() => h.engine.snapshot(), () => h.engine.act('o.set', { n1: 'x' }, T0 + 9, { actId: 'b2' })]) await assert.rejects(call(), code('store-damaged'), `${label}: locked`)
    assert.deepEqual([jcs(await contentsOf(h.conn)), h.stock.commitsBegun], [before, commits], label)
  }
  // the control: the same rows written again as they stand
  const h = await history()
  await rewrite(h.conn, { put: h.after.rows.filter((r) => r.key.startsWith('r/')) })
  assert.equal((await nonces(await open(h.stock, 2))).n7, 'second')
  assert.equal((await h.engine.act('o.set', { n1: 'x' }, T0 + 9, { actId: 'b1' })).ok, true)
})

test('root: NOT found, the limit this format states — the head AND the rows of an earlier time put back together load as valid', T, async () => {
  const h = await history()
  const was = new Set(h.before.rows.map((r) => r.key))
  await rewrite(h.conn, { head: h.before.head, put: h.before.rows, del: h.after.rows.map((r) => r.key).filter((k) => !was.has(k)) })
  const engine = await open(h.stock, 2)
  const got = await nonces(engine)
  assert.deepEqual([got.n7, got.new, got.n9], ['first', undefined, 'first'])
  assert.equal((await engine.act('o.set', { n1: 'x' }, T0 + 9, { actId: 'b1' })).ok, true)
})

test('root: NOT found, the limit this format states — the text of a row changed under its id loads as valid: no text is hashed', T, async () => {
  const h = await history()
  const r = opened(h.row(h.after, nonce('n5')).value)
  await rewrite(h.conn, { put: [{ key: nonce('n5'), value: envelope(r, '"other"', r.id) }] })
  assert.equal((await nonces(await open(h.stock, 2))).n5, 'other')
})

test('root: after a conflict, a commit confirmed as not written and a lost answer, written or not, the root of the next commit is that of the rows — and no root is ever another', T, async () => {
  for (const [label, disturb, ends] of [
    ['a conflict', async ({ b, hooks }) => { hooks.prepare = async () => { await b.act('o.set', { b1: '1', n3: 'b' }, T0, { actId: 'b1' }) } }, ['conflict', 'ok', 'ok']],
    ['not written', async ({ root }) => { root.connect().fail({ end: 'failed' }) }, ['failed', 'ok']],
    ['a lost answer, written', async ({ root }) => { root.connect().fail({ end: 'unknown', written: true }) }, ['unknown', 'ok']],
    ['a lost answer, not written', async ({ root }) => { root.connect().fail({ end: 'unknown', written: false }) }, ['unknown', 'ok']],
  ]) {
    const root = new InMemoryRecordStore(), seen = [], other = [], hooks = {}
    const engineOn = (n, into, h) => createEngineOn(logicalRows(rootsSeen(root, into), under), { keys, entropy: ent(n) }, [mod(h)])
    const a = await engineOn(1, seen, hooks), b = await engineOn(2, other)
    await a.act('o.set', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`n${i}`, '1'])), T0, { actId: 'a0' })
    seen.length = 0
    await disturb({ root, b, hooks })
    await a.act('o.set', { n3: 'a', a1: '1' }, T0 + 1, { actId: 'a1' }).catch(() => {})
    await a.act('o.drop', ['n4'], T0 + 2, { actId: 'a2' })
    assert.deepEqual(seen.map((s) => s.end), ends, label)
    for (const s of [...seen, ...other]) assert.equal(s.head, s.rows, `${label}: ${s.end}`)
    // what a cold load says, and one more commit by an engine that made it
    const c = await engineOn(3, seen)
    assert.equal(jcs((await c.snapshot()).state), jcs((await a.snapshot()).state), label)
    await c.act('o.set', { c1: '1' }, T0 + 3, { actId: 'c1' })
    assert.equal(seen.at(-1).head, seen.at(-1).rows, label)
  }
})

// ── a digest that fails ─────────────────────────────────────────────────

/** whether bytes are an input of the tree: the byte 0, or 1 before the hashes of 16 or 256 children (the engine's probe of
 *  WebCrypto digests 32 bytes 1; its other inputs are JSON) */
const ofTree = (b) => b[0] === 0 || (b[0] === 1 && b.length > 32)
/** A WebCrypto whose digests of the tree are counted in `seen`, the one numbered
 *  `failAt` failing once; and whose HMACs all fail while `failSign`. */
function faulty () {
  const w = { seen: 0, failAt: -1, failSign: false }
  const subtle = new Proxy(crypto.subtle, {
    get (s, name) {
      if (name === 'digest') return async (a, b) => { if (ofTree(new Uint8Array(b)) && w.seen++ === w.failAt) { w.failAt = -1; throw new DOMException('gone', 'OperationError') } return s.digest(a, b) }
      if (name === 'sign') return async (...x) => { if (w.failSign) throw new DOMException('gone', 'OperationError'); return s.sign(...x) }
      return typeof s[name] === 'function' ? s[name].bind(s) : s[name]
    },
  })
  const arm = (n) => { w.seen = 0; w.failAt = n }
  return { w, subtle, arm }
}
const digestFailed = (e) => code('key-provider')(e) && /digest/.test(e.message) && e.cause instanceof DOMException
const faultyEngine = (root, f, n) => createEngineOn(logicalRows(root.connect(), under), { keys, entropy: ent(n), crypto: { subtle: f.subtle } }, [mod()])

test('digest: failing in the preparation of a commit, at each of its digests — key-provider with the cause, as the row key\'s failing HMAC there; no commit begun, the engine as it was, the next act lands with the right root', T, async () => {
  const root = new InMemoryRecordStore(), f = faulty(), heard = []
  const engine = await faultyEngine(root, f, 1)
  engine.subscribe((c) => heard.push(c.commitSeq))
  await engine.act('o.set', { a: '1', b: '1' }, T0, { actId: 'a0' })
  let failed = 0
  for (let at = 0; ; at++) {
    const before = jcs(await contentsOf(root.connect())), state = jcs((await engine.snapshot()).state), begun = root.commitsBegun, said = heard.length
    f.arm(at)
    let e = null
    await engine.act('o.set', { a: `v${at}`, [`new${at}`]: '1' }, T0 + at, { actId: `x${at}` }).catch((x) => { e = x })
    if (f.w.failAt !== -1) { assert.equal(e, null); break }
    failed++
    assert.ok(digestFailed(e), `digest ${at}: ${e?.name} ${e?.code} ${e?.message}`)
    assert.deepEqual([jcs(await contentsOf(root.connect())), jcs((await engine.snapshot()).state), root.commitsBegun, heard.length], [before, state, begun, said], `digest ${at}`)
    // the next act on the same tree and table: replaces, adds and deletes
    await engine.act('o.set', { a: `w${at}`, [`then${at}`]: '1' }, T0 + at, { actId: `y${at}` })
    await engine.act('o.drop', [`then${at}`], T0 + at, { actId: `z${at}` })
    assert.equal(jcs((await loadLogical(root.connect(), checkOf(), null)).state), jcs((await engine.snapshot()).state), `digest ${at}: a cold load`)
  }
  assert.ok(failed >= 3, `${failed} digests failed`)
  // the HMAC of the same preparation
  f.arm(-1)
  f.w.failSign = true
  await assert.rejects(engine.act('o.set', { c: '1' }, T0 + 99, { actId: 'c1' }), code('key-provider'))
  f.w.failSign = false
  assert.equal((await engine.act('o.set', { c: '1' }, T0 + 99, { actId: 'c2' })).ok, true)
})

test('digest: failing in the create of a stock, at each of its digests — key-provider, no commit begun, the store still empty; the next opening creates it', T, async () => {
  const count = faulty()
  await faultyEngine(new InMemoryRecordStore(), count, 1)
  assert.ok(count.w.seen > 5)
  for (let at = 0; at < count.w.seen; at++) {
    const root = new InMemoryRecordStore(), f = faulty()
    f.arm(at)
    await assert.rejects(faultyEngine(root, f, 1), digestFailed, String(at))
    assert.deepEqual([root.commitsBegun, (await root.readHead()).kind], [0, 'empty'])
    const engine = await faultyEngine(root, f, 2)
    assert.equal((await engine.act('o.set', { a: '1' }, T0, { actId: 'a1' })).ok, true)
    assert.equal((await loadLogical(root.connect(), checkOf(), null)).kind, 'loaded')
  }
})

test('digest: failing in the stock writer, at the first and the last — key-provider, no commit begun, the store still empty; the same writer again writes the stock', T, async () => {
  const { stock } = await history()
  const state = await stock.state(under)
  const count = faulty()
  await writeLogicalStock(new InMemoryRecordStore(), state, new RowKeys(under, count.subtle), ent(3))
  for (const at of [0, count.w.seen - 1]) {
    const root = new InMemoryRecordStore(), f = faulty(), rk = new RowKeys(under, f.subtle)
    f.arm(at)
    await assert.rejects(writeLogicalStock(root, state, rk, ent(3)), digestFailed, String(at))
    assert.deepEqual([root.commitsBegun, (await root.readHead()).kind], [0, 'empty'])
    await writeLogicalStock(root, state, rk, ent(3))
    assert.equal(jcs((await loadLogical(root.connect(), checkOf(), null)).state), jcs(state))
  }
})

test('digest: failing in a load, at the first and the last — key-provider, never store-read (the store was read) and never damage; nothing written, the engine is not locked, the next load succeeds', T, async () => {
  const { stock, engine: writer } = await history()
  const conn = stock.connect(), count = faulty()
  await faultyEngine(conn, count, 3)
  const digests = count.w.seen
  for (const [i, at] of [0, digests - 1].entries()) {
    const f = faulty(), before = jcs(await contentsOf(conn)), commits = conn.commitsBegun
    // at an opening
    f.arm(at)
    await assert.rejects(faultyEngine(conn, f, 4), digestFailed, `opening, ${at}`)
    const engine = await faultyEngine(conn, f, 5 + i)
    assert.deepEqual([jcs(await contentsOf(conn)), conn.commitsBegun], [before, commits])
    // at a later read, after another engine's commit
    await writer.act('o.set', { n2: `w${at}` }, T0 + 50 + at, { actId: `w${at}` })
    const after = jcs(await contentsOf(conn))
    f.arm(at)
    await assert.rejects(engine.act('o.set', { n1: 'x' }, T0 + 60, { actId: `r${at}` }), digestFailed, `read, ${at}`)
    assert.equal(jcs(await contentsOf(conn)), after)
    assert.equal((await nonces(engine)).n2, `w${at}`)
    assert.equal((await engine.act('o.set', { n1: `x${at}` }, T0 + 61, { actId: `s${at}` })).ok, true)
    assert.equal(jcs(await stock.state(under)), jcs((await engine.snapshot()).state))
  }
})
