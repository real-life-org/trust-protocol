// The head of the logical rows TEST format and the row families it lists (src/rows-logical.ts `judgeHead`, `gapsOf`,
// `loadLogical`). What must hold:
//
//   - every head gets one answer, the same at every entrance that reads one: the opening, the opening whose create
//     lost, a read of a running engine, a commit that met it, settling, the stock writer;
//   - a head of a library this one does not know is `store-unsupported`, a broken one `store-damaged`, and which of
//     several answers is given follows one order;
//   - none of them writes; only damage locks the engine;
//   - a row outside the listed families and an attempt row that contradicts the head's list are damage at the load.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngineOn } from '../dist/engine.js'
import { seedKeys, CODEC } from '../dist/index.js'
import { InMemoryRecordStore, createLogicalEngine, emptyState, logicalStock, logicalStockFrom, scriptedEntropy, writeLogicalStockFrom } from '../dist/testing.js'
import { encodeKeeping } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { logicalRows } from '../dist/engine-logical.js'
import { LOGICAL_FILLING, gapsOf, judgeHead, loadLogical } from '../dist/rows-logical.js'
import { ROWS_LOCK } from '../dist/rows-format.js'
import { rewrite } from './rows-fixture.mjs'
import { modelRoot } from './rows-tree-model.mjs'
import { LOAD, OTHER_RAW, checkOf, contentsOf, envelope, key, under } from './rows-logical-fixture.mjs'

const T = { timeout: 240_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-24T10:00:00Z')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const code = (c) => (e) => e.code === c
const otherCheck = checkOf({ raw: OTHER_RAW })
const bytesOf = async (stock) => jcs(await contentsOf(stock.connect()))
const headOf = async (stock) => (await stock.connect().readHead()).head

const mod = (hooks = {}) => ({
  name: 'o',
  commands: {
    'o.set': {
      human: true,
      async prepare () { const h = hooks.prepare; hooks.prepare = undefined; if (h) await h() },
      apply: (state, _p, input) => ({ state: { ...state, register: { ...state.register, pairNonces: input } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
  },
})
const open = async (stock, n, hooks) => (await createLogicalEngine({ keys, entropy: ent(n) }, [mod(hooks)], {}, { ...under, stock })).engine
const seeded = async () => {
  const stock = logicalStock()
  const engine = await open(stock, 50)
  await engine.act('o.set', { a: '1' }, T0, { actId: 's1' })
  await engine.close()
  return stock
}
const opsFrom = (stock, from) => stock.calls.slice(from).map((c) => c.op)

// ── the table ───────────────────────────────────────────────────────────

const U = 'store-unsupported', D = 'store-damaged', K = 'store-row-key'
/** a change of the parsed head, written again canonically */
const edit = (fn) => (text) => { const h = JSON.parse(text); return jcs(fn(h) ?? h) }
const drop = (m) => edit((h) => { delete h[m] })
const set = (over) => edit((h) => ({ ...h, ...over }))
const families = (fn) => edit((h) => { h.families = fn(h.families) ?? h.families })
/** the version of the state rows this library writes, and a root of the right form */
const V = 3, ROOT = modelRoot([])
const A = { version: 1 }, R = { version: V, root: ROOT }
/** the entry of `r` changed */
const inR = (over) => families((f) => ({ ...f, r: { ...f.r, ...over } }))
/** the head as the version before the root wrote it */
const rootless = (format) => edit((h) => ({ ...h, format, families: { a: A, r: { version: 1 } } }))

/** label, the head's text made from the one that stands, the one answer */
const HEADS = [
  // a library this one does not know
  ['a newer format name', set({ format: 'test-logical-5' }), U],
  ['a newer format name, every other member another', () => jcs({ format: 'test-logical-9', x: [1] }), U],
  ['the version before the root, as it was written', rootless('test-logical-3'), U],
  ['the version before the root under the name of this format', rootless('test-logical-4'), U],
  ['the version before the root with a root', inR({ version: 1 }), U],
  ['the format before the families', edit((h) => { const { families: _, ...rest } = h; return { ...rest, cut: 1, format: 'test-logical-2' } }), U],
  ['the format before the derived keys', edit((h) => { const { families: _, keyCheck: __, ...rest } = h; return { ...rest, cut: 1, format: 'test-logical-1' } }), U],
  ['another format', set({ format: 'test-chunks-1' }), U],
  ['a stock still being filled by the stock writer', () => LOGICAL_FILLING, U],
  ['a new family', families((f) => ({ ...f, l: { version: 1 } })), U],
  ['a new family with members of its own', families((f) => ({ ...f, l: { version: 3, root: 'x' } })), U],
  ['a new family where r was: its successor, r cleared', families(() => ({ a: A, s: { version: 1 } })), U],
  ['a newer version of r', inR({ version: V + 1 }), U],
  ['the version of r before this one: no device stored it, no reader', inR({ version: V - 1 }), U],
  ['a newer version of r without a root', families((f) => ({ ...f, r: { version: V + 1 } })), U],
  ['a newer version of r with a root of another form', inR({ version: V + 1, root: 'x' }), U],
  ['a newer version of a', families((f) => ({ ...f, a: { version: 2 } })), U],
  ['a root of the family a', families((f) => ({ ...f, a: { version: 1, root: ROOT } })), U],
  ['a known family marked as being filled', inR({ state: 'filling' }), U],
  ['a further member where the root is missing', families((f) => ({ ...f, r: { version: V, state: 'filling' } })), U],
  ['a new family being filled beside r', families((f) => ({ ...f, s: { version: 1, state: 'filling' } })), U],
  ['r marked as being cleared beside its successor', families((f) => ({ ...f, r: { ...f.r, state: 'clearing' }, s: { version: 1 } })), U],
  ['an unknown member', set({ mode: 'single' }), U],
  ['an unknown member that is null', set({ zz: null }), U],
  ['an unknown member called __proto__', (t) => t.replace('{', '{"__proto__":1,'), U],
  // broken
  ['the empty text', () => '', D],
  ['no JSON', (t) => t.slice(0, -1), D],
  ['no object', () => '[]', D],
  ['null', () => 'null', D],
  ['no format', drop('format'), D],
  ['a format that is no text', set({ format: 3 }), D],
  ['white space', (t) => t + ' ', D],
  ['members in another order', (t) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(t)).reverse())), D],
  ['families in another order', (t) => t.replace(/"families":\{("a":\{[^}]*\}),("r":\{[^}]*\})\}/, '"families":{$2,$1}'), D],
  ['a family twice', (t) => t.replace('"families":{', '"families":{"a":{"version":1},'), D],
  ['a family twice, the second unknown', (t) => t.replace(/("r":\{[^}]*\})/, '$1,"r":{"version":3}'), D],
  ['no families', drop('families'), D],
  ['families as a list', set({ families: ['a', 'r'] }), D],
  ['no family at all', set({ families: {} }), D],
  ['r missing', families(() => ({ a: A })), D],
  ['a missing', families(() => ({ r: R })), D],
  ['a family without a version', families((f) => ({ ...f, r: {} })), D],
  ['a new family without a version', families((f) => ({ ...f, l: {} })), D],
  ['no root', families((f) => ({ ...f, r: { version: V } })), D],
  ...['', 'x', 7, null, [], ROOT.slice(1), ROOT + 'A', ROOT + '=', ROOT.slice(1) + '+', 'A'.repeat(42) + 'B', Buffer.from(ROOT, 'base64url').toString('hex')].map((x) => [`the root ${JSON.stringify(x)}`, inR({ root: x }), D]),
  ['a family that is a number', families((f) => ({ ...f, r: 1 })), D],
  ['version 0', families((f) => ({ ...f, r: { version: 0 } })), D],
  ['a version that is no whole number', families((f) => ({ ...f, r: { version: 1.5 } })), D],
  ['a version that is a text', families((f) => ({ ...f, r: { version: '1' } })), D],
  ['a family under an empty name', families((f) => ({ ...f, '': { version: 1 } })), D],
  ['a family under a name of two letters', families((f) => ({ ...f, rr: { version: 1 } })), D],
  ...['attempts', 'codec', 'commitSeq', 'keyCheck'].map((m) => [`no ${m}`, drop(m), D]),
  ['a codec that is a text', set({ codec: '16' }), D],
  ['a commitSeq that is a number', set({ commitSeq: 7 }), D],
  ['a commitSeq with a leading zero', set({ commitSeq: '01' }), D],
  ['attempts that are no list', set({ attempts: {} }), D],
  ['an attempt that is no key part', set({ attempts: ['a/b'] }), D],
  ['an attempt twice', set({ attempts: ['m.1', 'm.1'] }), D],
  ...['', 'x', 7, null, checkOf() + 'A'].map((x) => [`the check value ${JSON.stringify(x)}`, set({ keyCheck: x }), D]),
  // sound, and not this opening's
  ['another row key', set({ keyCheck: otherCheck }), K],
  ['a newer codec', set({ codec: CODEC + 1 }), 'codec-newer'],
  ['an older codec', set({ codec: CODEC - 1 }), 'codec-unknown'],
]
const isCodec = (want) => want.startsWith('codec-')

test('heads: the judgement alone — one answer each, its error with it; the head as written is right', T, async () => {
  const text = await headOf(await seeded())
  assert.equal(judgeHead(text, checkOf()).kind, 'ok')
  for (const [label, make, want] of HEADS) {
    const made = make(text)
    assert.notEqual(made, text, label)
    assert.equal(judgeHead(made, checkOf()).refusal?.code, want, label)
  }
  // what no store hands out
  for (const x of [undefined, null, 7, {}, '\ud800', ' '.repeat(300_000)]) assert.equal(judgeHead(x, checkOf()).refusal.code, D)
})

test('heads: at the opening — the answer from the head alone, nothing written; so for the state of the stock and for an opening whose create lost to such a stock', T, async () => {
  for (const [label, make, want] of HEADS) {
    const stock = await seeded()
    const text = make(await headOf(stock))
    await rewrite(stock.connect(), { head: text })
    const before = await bytesOf(stock), commits = stock.commitsBegun, from = stock.calls.length
    await assert.rejects(open(stock, 1), code(want), label)
    assert.deepEqual(opsFrom(stock, from), ['readHead'], label)
    await assert.rejects(stock.state(under), code(want), label)
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits], label)
    // the race: the store was empty when it was looked at
    const root = new InMemoryRecordStore(), conn = root.connect()
    const racing = {
      readHead: () => conn.readHead(), get: (k, v) => conn.get(k, v), scan: (r, v) => conn.scan(r, v),
      async commit (v, c) { await root.connect().commit(null, { kind: 'create', head: text, lock: ROWS_LOCK, put: [] }); return conn.commit(v, c) },
    }
    await assert.rejects(createEngineOn(logicalRows(racing, under), { keys, entropy: ent(1) }, [mod()]), code(want), `${label}: after a create that lost`)
    assert.deepEqual([root.commitsBegun, (await contentsOf(conn)).head, (await contentsOf(conn)).rows], [2, text, []], label)
  }
})

test('heads: read by a running engine after another instance wrote them — each call refused from the head alone, nothing written; damage locks the engine, no other answer does', T, async () => {
  for (const [label, make, want] of HEADS) {
    const stock = logicalStock()
    const engine = await open(stock, 1)
    await engine.act('o.set', { a: '1' }, T0, { actId: 'a1' })
    const right = await headOf(stock)
    await rewrite(stock.connect(), { head: make(right) })
    const before = await bytesOf(stock), commits = stock.commitsBegun
    for (const [i, call] of [() => engine.act('o.set', { a: '2' }, T0, { actId: 'a2' }), () => engine.snapshot(), () => engine.tick(T0 + 1)].entries()) {
      const from = stock.calls.length
      await assert.rejects(call(), code(want), label)
      assert.deepEqual(opsFrom(stock, from), want === D && i > 0 ? [] : ['readHead'], label)
    }
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits], label)
    // the head put right again
    await rewrite(stock.connect(), { head: right })
    if (want === D) await assert.rejects(engine.snapshot(), code(D), `${label}: locked`)
    else assert.equal((await engine.act('o.set', { a: '3' }, T0, { actId: 'a3' })).ok, true, `${label}: not locked`)
  }
})

test('heads: met by a commit — the head changed after the act read the stock: a conflict, then the answer; nothing written or announced', T, async () => {
  for (const [label, make, want] of HEADS) {
    const stock = logicalStock(), hooks = {}, heard = []
    const engine = await open(stock, 1, hooks)
    await engine.snapshot()
    engine.subscribe((c) => heard.push(c.commitSeq))
    let before, from
    hooks.prepare = async () => {
      await rewrite(stock.connect(), { head: make(await headOf(stock)) })
      before = await bytesOf(stock)
      from = stock.calls.length
    }
    await assert.rejects(engine.act('o.set', { a: '1' }, T0, { actId: 'a1' }), code(want), label)
    assert.deepEqual(opsFrom(stock, from), ['get', 'commit', 'readHead'], label)
    assert.equal(await bytesOf(stock), before, label)
    assert.deepEqual(heard, [], label)
  }
})

test('heads: met by settling a commit of unknown outcome — the answer before the attempt is asked for, nothing written or announced, the attempt open until the head is right; another codec keeps nothing from being settled', T, async () => {
  for (const [label, make, want] of HEADS) for (const written of [true, false]) {
    const stock = logicalStock(), heard = []
    const engine = await open(stock, 1)
    engine.subscribe((c) => heard.push(c.commitSeq))
    await engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.set', { a: '1' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    const right = await headOf(stock)
    await rewrite(stock.connect(), { head: make(right) })
    const before = await bytesOf(stock), what = `${label}, ${written ? 'written' : 'not written'}`
    let from = stock.calls.length
    await assert.rejects(engine.snapshot(), code(want), what)
    assert.deepEqual(opsFrom(stock, from), isCodec(want) ? ['readHead', 'get', 'readHead'] : ['readHead'], what)
    assert.deepEqual(heard, isCodec(want) && written ? ['1'] : [], what)
    from = stock.calls.length
    await assert.rejects(engine.snapshot(), code(want), what)
    assert.deepEqual(opsFrom(stock, from), want === D ? [] : ['readHead'], what)
    assert.equal(await bytesOf(stock), before, what)
    await rewrite(stock.connect(), { head: right })
    if (want === D) await assert.rejects(engine.snapshot(), code(D), what)
    else {
      await engine.snapshot()
      assert.deepEqual(heard, written ? ['1'] : [], what)
    }
  }
})

test('heads: met by the stock writer — the same answer, no commit; a stock it could read is refused as not empty', T, async () => {
  for (const [label, make, want] of [...HEADS, ['the head as written', (t) => t, undefined]]) {
    const stock = await seeded()
    await rewrite(stock.connect(), { head: make(await headOf(stock)) })
    const before = await bytesOf(stock), commits = stock.commitsBegun
    await assert.rejects(writeLogicalStockFrom(stock.connect(), emptyState(CODEC), under), want === undefined ? /empty record store only/ : code(want), label)
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits], label)
  }
})

// ── the order ───────────────────────────────────────────────────────────

/** what can be wrong, in the order it is judged in; the changes of different points touch different places */
const POINTS = [
  [D, { text: (t) => t + ' ' }],
  [U, { format: set({ format: 'test-logical-5' }) }],
  [D, { 'a family without a version': families((f) => ({ ...f, b: {} })), 'a name that is none': families((f) => ({ ...f, B: { version: 1 } })) }],
  [U, { 'a new family': families((f) => ({ ...f, l: { version: 1 } })), 'a newer version': families((f) => ({ ...f, a: { version: 2 } })), 'a mark': families((f) => ({ ...f, a: { version: 1, state: 'filling' } })), 'a member': set({ extra: 1 }) }],
  [D, { 'r missing': families((f) => { const { r: _, ...rest } = f; return rest }), 'attempts missing': drop('attempts'), 'no root': families((f) => ({ ...f, r: { version: V } })), 'a root of another length': inR({ root: ROOT.slice(1) }), 'commitSeq broken': set({ commitSeq: 7 }) }],
  [K, { 'another row key': set({ keyCheck: otherCheck }) }],
  ['codec', { newer: set({ codec: CODEC + 1 }), older: set({ codec: CODEC - 1 }) }],
]

test('heads: the order — every combination of what can be wrong, one of each point: the first point in the order answers', T, async () => {
  const stock = await seeded()
  const right = await headOf(stock)
  let seen = 0
  const walk = (i, chosen) => {
    if (i < POINTS.length) {
      walk(i + 1, chosen)
      for (const [what, make] of Object.entries(POINTS[i][1])) walk(i + 1, [...chosen, [POINTS[i][0], what, make]])
      return
    }
    // applied from the last point to the first: the change of the text itself comes last
    const text = [...chosen].reverse().reduce((t, [, , make]) => make(t), right)
    const got = judgeHead(text, checkOf()), label = chosen.map((c) => c[1]).join(' + ')
    seen++
    if (chosen.length === 0) { assert.equal(got.kind, 'ok'); return }
    const [want, what] = chosen[0]
    assert.equal(got.refusal.code, want === 'codec' ? { newer: 'codec-newer', older: 'codec-unknown' }[what] : want, label)
  }
  walk(0, [])
  assert.equal(seen, 2 * 2 * 3 * 5 * 6 * 2 * 3)
})

test('heads: the order, at the opening — pairs, and a row that is broken besides', T, async () => {
  const both = (...fs) => (t) => fs.reduce((x, f) => f(x), t)
  for (const [label, make, want] of [
    ['a newer format, another row key', both(set({ format: 'test-logical-5' }), set({ keyCheck: otherCheck })), U],
    ['a newer format, no families', both(set({ format: 'test-logical-5' }), drop('families')), U],
    ['a newer format, not canonical', both(set({ format: 'test-logical-5' }), (t) => t + ' '), D],
    ['a new family, a newer codec', both(families((f) => ({ ...f, l: A })), set({ codec: CODEC + 1 })), U],
    ['a new family, another row key', both(families((f) => ({ ...f, l: A })), set({ keyCheck: otherCheck })), U],
    ['a new family, a check value of another form', both(families((f) => ({ ...f, l: A })), set({ keyCheck: 'x' })), U],
    ['a new family, a known one broken', families((f) => ({ ...f, l: A, r: 7 })), D],
    ['an unknown member, a known one missing', both(set({ extra: 1 }), drop('codec')), U],
    ['no root, another row key', both(families((f) => ({ ...f, r: { version: V } })), set({ keyCheck: otherCheck })), D],
    ['no root, a newer codec', both(families((f) => ({ ...f, r: { version: V } })), set({ codec: CODEC + 1 })), D],
    ['a known member broken, another row key', both(set({ commitSeq: 7 }), set({ keyCheck: otherCheck })), D],
    ['another row key, a newer codec', both(set({ keyCheck: otherCheck }), set({ codec: CODEC + 1 })), K],
    ['another row key, an older codec', both(set({ keyCheck: otherCheck }), set({ codec: CODEC - 1 })), K],
    ['a new family', families((f) => ({ ...f, l: A })), U],
    ['a newer codec', set({ codec: CODEC + 1 }), 'codec-newer'],
    ['the head right', (t) => t, D],
  ]) {
    const stock = await seeded()
    const head = make(await headOf(stock))
    await rewrite(stock.connect(), { head, put: [{ key: key('commitSeq'), value: 'x' }, { key: 'l/1', value: '' }] })
    await assert.rejects(open(stock, 1), code(want), label)
  }
})

// ── rows outside the families ───────────────────────────────────────────

const inRange = (k, r) => r.from <= k && (r.to === undefined || k < r.to)

test('gaps: with the ranges of the families they cover every key of the port once, whatever families stand', T, () => {
  const alphabet = [...'-./0123456789ABCXYZ_abcqrstz']
  const keysOf = [...alphabet, ...alphabet.flatMap((x) => alphabet.flatMap((y) => [x + y, `${x}/${y}`, `${x}${y}/${x}`]))]
  for (const fams of [['a', 'r'], ['r', 'a'], [], ['a'], ['a', 'b'], ['y', 'z'], ['a', 'l', 'r', 's', 't']]) {
    const gaps = gapsOf(fams)
    assert.equal(gaps.length, fams.length + 1)
    for (const k of keysOf) {
      const family = k.length > 1 && k[1] === '/' && fams.includes(k[0])
      assert.equal(gaps.filter((g) => inRange(k, g)).length, family ? 0 : 1, `${k} beside ${fams}`)
    }
  }
})

const STRAYS = [
  // before a/
  '-', '.', '/', '0', '9/x', 'A/x', 'Z', '_', 'R/AAAAAAAA', 'a', 'a-', 'a.x',
  // between a/ and r/
  'a0', 'aa/x', 'a_/x', 'b', 'b/x', 'head', 'l/1', 'l/AAAA', 'q', 'q/x', 'r', 'r-x', 'r.x',
  // after r/
  'r0', 'r0/x', 'rr/x', 's', 's/1/c/000000', 't/x', 'z', 'z/x', 'z'.repeat(240),
]

test('a row outside the listed families — in every gap, without a slash, of a family the head does not list — is damage at the opening and at a later read, whatever its value; nothing written', T, async () => {
  const why = (k) => (e) => e.code === D && e.message.includes(`the row ${k} stands in no family the head lists`)
  for (const k of STRAYS) for (const value of ['', envelope({ path: { tag: 'codec', key: [] } }, String(CODEC))]) {
    const stock = logicalStock()
    const engine = await open(stock, 1)
    await engine.act('o.set', { a: '1' }, T0, { actId: 'a1' })
    await rewrite(stock.connect(), { put: [{ key: k, value }] })
    const before = await bytesOf(stock), commits = stock.commitsBegun
    await assert.rejects(open(stock, 2), why(k), k)
    await assert.rejects(engine.act('o.set', { a: '2' }, T0, { actId: 'a2' }), why(k), k)
    await assert.rejects(engine.snapshot(), code(D), k)
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits], k)
    // the control: without it the stock opens, its own rows as they were
    await rewrite(stock.connect(), { del: [k] })
    assert.deepEqual((await (await open(stock, 3)).snapshot()).state.register.pairNonces, { a: '1' }, k)
  }
})

test('a load asks one row in each of the three gaps, once, and the families\' rows in pages: the number does not grow with the stock', T, async () => {
  const pairNonces = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`k${i}`, '1']))
  const big = encodeKeeping({ ...emptyState(CODEC), register: { ...emptyState(CODEC).register, pairNonces } }).decoded()
  for (const [state, pages] of [[emptyState(CODEC), 1], [big, 3]]) {
    const conn = (await logicalStockFrom(state, under)).connect()
    const calls = []
    const spy = { readHead: () => { calls.push('readHead'); return conn.readHead() }, get: () => assert.fail('no get'), commit: () => assert.fail('no commit'), scan: (r, v) => { calls.push(r); return conn.scan(r, v) } }
    const got = await loadLogical(spy, checkOf(), null)
    assert.equal(got.kind, 'loaded')
    assert.deepEqual(calls.slice(0, 5), ['readHead', { from: '-', to: 'a/', limit: 1 }, { from: 'a0', to: 'r/', limit: 1 }, { from: 'r0', limit: 1 }, { from: 'a/', to: 'a0', limit: 500 }])
    assert.equal(calls.length, 5 + pages)
    assert.ok(calls.slice(5).every((r) => r.from === 'r/' && r.to === 'r0' && r.limit === 500))
    if (pages === 1) assert.equal(calls.length, LOAD.length)
    // under the token it holds: the head alone
    calls.length = 0
    assert.equal((await loadLogical(spy, checkOf(), got.version)).kind, 'hit')
    assert.deepEqual(calls, ['readHead'])
  }
})

test('a stock that moves during a load, after any of its calls: the load begins again under the new token and gives the new state, never a mixture or damage', T, async () => {
  for (let at = 1; at <= LOAD.length; at++) {
    const stock = await seeded()
    const writer = await open(stock, 2)
    const conn = stock.connect()
    let n = 0
    const after = async (r) => { if (++n === at) await writer.act('o.set', { b: '2' }, T0, { actId: 'w1' }); return r }
    const moving = { readHead: async () => after(await conn.readHead()), scan: async (r, v) => after(await conn.scan(r, v)) }
    const got = await loadLogical(moving, checkOf(), null)
    assert.equal(got.kind, 'loaded', String(at))
    // after its last call the load is whole: the state before the move
    assert.deepEqual(got.state.register.pairNonces, at === LOAD.length ? { a: '1' } : { b: '2' }, String(at))
    assert.equal(n > LOAD.length, at < LOAD.length, `${at}: begun again`)
  }
})

test('a newer library that adds a family during a load, after any of its calls: the stock is unsupported, its new row never taken for damage', T, async () => {
  for (let at = 1; at < LOAD.length; at++) for (const k of ['-', 'l/1', 't/1']) {
    const stock = await seeded(), conn = stock.connect()
    const head = families((f) => ({ ...f, l: A }))(await headOf(stock))
    let n = 0
    const after = async (r) => { if (++n === at) await rewrite(stock.connect(), { head, put: [{ key: k, value: '' }] }); return r }
    const moving = { readHead: async () => after(await conn.readHead()), scan: async (r, v) => after(await conn.scan(r, v)) }
    const got = await loadLogical(moving, checkOf(), null)
    assert.deepEqual([got.kind, got.refusal?.code], ['head-refused', U], `${at}, ${k}`)
  }
})

// ── attempt rows ────────────────────────────────────────────────────────

test('attempt rows are exactly the ones the head lists: one that is not listed and one that is listed without its row are damage at the load; nothing written', T, async () => {
  const mark = '32'.repeat(16)
  for (const [label, change, why] of [
    ['a row not listed', () => ({ put: [{ key: 'a/m.7', value: '' }] }), /the attempt row a\/m\.7 is not listed/],
    ['a row not listed, before the listed one', () => ({ put: [{ key: 'a/-', value: '' }] }), /the attempt row a\/- is not listed/],
    ['a key of the family alone', () => ({ put: [{ key: 'a/', value: '' }] }), /the attempt row a\/ is not listed/],
    ['a listed one without its row', () => ({ del: [`a/${mark}.1`] }), /lists an attempt without its row a\//],
    ['the head from before the attempt', (h) => ({ head: jcs({ ...h, attempts: [] }) }), /is not listed/],
    ['a head that lists one more', (h) => ({ head: jcs({ ...h, attempts: [...h.attempts, 'm.7'] }) }), /without its row a\/m\.7/],
    ['one exchanged for another', () => ({ del: [`a/${mark}.1`], put: [{ key: 'a/m.7', value: '' }] }), /the attempt row a\/m\.7 is not listed/],
  ]) {
    const stock = await seeded()
    assert.deepEqual(JSON.parse(await headOf(stock)).attempts, [`${mark}.1`])
    await rewrite(stock.connect(), change(JSON.parse(await headOf(stock))))
    const before = await bytesOf(stock), commits = stock.commitsBegun
    await assert.rejects(open(stock, 1), (e) => e.code === D && why.test(e.message), label)
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits], label)
  }
})

test('attempt rows no opening may call damage: a commit whose answer was lost, landed or not, leaves a row and its listing together or neither; the attempts of several openings are carried; any page size', T, async () => {
  const stock = logicalStock()
  for (let n = 1; n <= 6; n++) {
    const engine = await open(stock, n)
    await engine.act('o.set', { a: String(n) }, T0, { actId: `a${n}` })
    stock.connect().fail({ end: 'unknown', written: n % 2 === 0 })
    await assert.rejects(engine.act('o.set', { b: String(n) }, T0, { actId: `b${n}` }), code('unknown-commit-outcome'))
    // the opening ends here without having settled
    const next = await open(stock, 10 + n)
    assert.deepEqual((await next.snapshot()).state.register.pairNonces, n % 2 === 0 ? { b: String(n) } : { a: String(n) })
  }
  const listed = JSON.parse(await headOf(stock)).attempts
  assert.ok(listed.length >= 6)
  assert.deepEqual((await contentsOf(stock.connect())).rows.map((r) => r.key).filter((k) => k.startsWith('a/')), listed.map((id) => `a/${id}`).sort())
  for (const pageSize of [1, 2, listed.length, listed.length + 1, 500]) assert.equal((await loadLogical(stock.connect(), checkOf(), null, { pageSize })).kind, 'loaded', String(pageSize))
})
