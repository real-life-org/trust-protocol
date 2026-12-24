// The derived row keys and the framed envelopes of the logical rows TEST format in a stock (src/rows-logical.ts,
// src/rows-key.ts, src/rows-envelope.ts; the functions themselves: rows-key.test.mjs). What must hold:
//
//   - every state comes back through write and load, in both key forms, and the table a writer carries from commit to
//     commit is the one a cold load finds;
//   - no key of a stock says anything of a path;
//   - a stock under another row key is refused by its own code at the opening, at a read and at settling, before a
//     row is read, and nothing is written;
//   - a change of a row that does not stand is refused before the store is called;
//   - a row that contradicts the format is damage, and the head is judged before any row, in one order;
//   - every row carries the attempt id of the commit that wrote it, and no id is formed anywhere else;
//   - an entry whose text JSON would escape fits, because the text is framed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createEngineOn } from '../dist/engine.js'
import { seedKeys, InfraError, CODEC, StateCodecError } from '../dist/index.js'
import { InMemoryRecordStore, createLogicalEngine, createLogicalHolder, createLogicalHolderOn, emptyState, logicalStock, logicalStockFrom, scriptedEntropy, writeLogicalStockFrom } from '../dist/testing.js'
import { decodeState, encodeKeeping } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { LogicalCandidate, logicalRows } from '../dist/engine-logical.js'
import { loadLogical, logicalWrite, writeLogicalStock } from '../dist/rows-logical.js'
import { RowKeys } from '../dist/rows-key.js'
import { CutError, cut } from '../dist/rows-cut.js'
import { diff } from '../dist/rows-diff.js'
import { attemptKey } from '../dist/rows-write.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { stocks } from './delta-stock.mjs'
import { rewrite } from './rows-fixture.mjs'
import { admitted, edit, emptyRecognition, generator, mutate, recordOf, rng } from './rows-generator.mjs'
import { FORMS, addressOf, checkOf, contentsOf, envelope, key, keyOf, opened, otherRowKey, rowKey, under } from './rows-logical-fixture.mjs'

const T = { timeout: 240_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-24T10:00:00Z')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const mark = (n) => Buffer.alloc(16, n).toString('hex')
const code = (c) => (e) => e instanceof InfraError && e.code === c
const otherKey = code('store-row-key')
const rowKeys = (o = {}) => new RowKeys({ ...under, ...o }, crypto.subtle)
const isRow = (r) => r.key.startsWith('r/')
/** head, token and rows of a stock, as one text */
const bytesOf = async (stock) => jcs(await contentsOf(stock.connect()))
const rowsOf = async (conn) => (await contentsOf(conn)).rows.filter(isRow).map((r) => ({ key: r.key, ...opened(r.value) }))

const mod = (hooks = {}) => ({
  name: 'o',
  commands: {
    'o.set': {
      human: true,
      async prepare () { const h = hooks.prepare; hooks.prepare = undefined; if (h) await h() },
      apply: (state, _p, input) => ({ state: { ...state, register: { ...state.register, pairNonces: input } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
    'o.profile': { human: true, apply: (state, _p, input) => ({ state: { ...state, profile: { body: input, revision: String(BigInt(state.profile.revision) + 1n) } } }) },
  },
})
const open = async (stock, n, o = {}) => (await createLogicalEngine({ keys, entropy: ent(n) }, [mod(o.hooks)], {}, { ...under, stock, ...o.opening })).engine

// ── round trips ─────────────────────────────────────────────────────────

/** every key is the derived one of the path its value names, once, and says nothing of it */
function checkKeys (rows, form, label) {
  for (const r of rows) assert.equal(r.key, keyOf(r, { form }), `${label}: ${addressOf(r)}`)
  assert.equal(new Set(rows.map(addressOf)).size, rows.length, label)
  // text or base64 (at any of the three places in a group) of a segment inside a key; shorter ones occur by chance
  const all = rows.map((r) => r.key).join('\n')
  const segments = new Set(rows.flatMap((r) => [r.path.tag, ...r.path.key]).filter((s) => Buffer.byteLength(s) >= 6))
  for (const s of segments) {
    const forms = [s, ...[0, 1, 2].map((pad) => Buffer.concat([Buffer.alloc(pad), Buffer.from(s)]).toString('base64url').slice(pad === 0 ? 0 : pad + 1, -2))]
    for (const f of forms) assert.ok(!all.includes(f), `${label}: a key holds ${JSON.stringify(f)} of the segment ${JSON.stringify(s)}`)
  }
  return segments.size
}

for (const keyForm of FORMS) {
  const o = { rowKey, keyForm }
  test(`round trip (keys ${keyForm}): every state fixture and a generated stock — written, loaded, the state itself; the keys are the derived ones and hold no segment of a path; the ids are one per commit`, T, async () => {
    const states = readdirSync(new URL('./fixtures/', import.meta.url)).filter((f) => /^state-v\d+.*\.json$/.test(f)).map((f) => [f, JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'))])
    for await (const s of stocks([5])) states.push(['a hub of 5', s.hub])
    states.push(['the empty state', emptyState(CODEC)])
    let segments = 0
    let written = 0
    for (const [name, state] of states) {
      let want
      try { want = jcs(decodeState(state)) } catch (e) {
        // some fixtures hold what the library refuses to load: a Type URI in the form before Delivery 0.84
        assert.equal(e.code, 'codec-type-uri', name)
        await assert.rejects(logicalStockFrom(state, o), (x) => x.code === 'codec-type-uri', name)
        continue
      }
      written++
      const stock = await logicalStockFrom(state, o)
      assert.equal(jcs(await stock.state(o)), want, name)
      const rows = await rowsOf(stock.connect())
      segments += checkKeys(rows, keyForm, name)
      assert.equal(new Set(rows.map((r) => r.id)).size, stock.commitsBegun, `${name}: one id per commit`)
      const { holder } = await createLogicalHolder({ keys }, {}, { ...o, stock })
      assert.equal(jcs((await holder.snapshot()).state), want, `${name}: opened`)
    }
    assert.ok(written > 20 && segments > 500, `${written} states written, ${segments} segments looked for`)
  })

  test(`round trip (keys ${keyForm}): seeded mutations over every part of the table, written one after the other — the cold load gives each state, and the table carried from commit to commit is the loaded one`, T, async (t) => {
    const R = rng(20261224), g = generator(R)
    const rk = rowKeys({ keyForm })
    const check = await rk.check()
    const conn = new InMemoryRecordStore()
    let state = admitted({ ...emptyState(CODEC), recognition: emptyRecognition() })
    await writeLogicalStock(conn, state, rk, ent(1))
    const first = await loadLogical(conn, check, null)
    let base = { version: first.version, head: first.head, table: first.table }
    let puts = 0, fresh = 0, dels = 0, frags = 0, segments = 0, commits = 0
    for (let i = 0; i < 110; i++) {
      let next = mutate(mutate(state, R, g), R, g)
      const seq = String(BigInt(state.commitSeq) + 1n)
      next = recordOf(Object.entries(next).map(([k, v]) => [k, k === 'codec' ? CODEC : k === 'commitSeq' ? seq : v]))
      try { cut(next) } catch (e) { assert.ok(e instanceof CutError); continue }
      const d = diff(state, next)
      const attempt = `m.${i}`
      const w = await logicalWrite({ base, keys: rk, changes: d.changes, codec: CODEC, commitSeq: seq, attempt, settled: base.head.attempts })
      assert.equal(w.ok, true)
      const standing = new Set((await contentsOf(conn)).rows.map((r) => r.key))
      assert.equal(w.bytes, recordCommitMeasure(base.version, w.change).bytes, 'the size judged before the keys were derived is the size sent')
      const added = w.change.add.filter(isRow)
      for (const r of w.change.put) assert.ok(standing.has(r.key), 'only a row that stands is put')
      for (const r of added) assert.ok(!standing.has(r.key), 'a new row is added')
      fresh += added.length
      for (const k of w.change.del) assert.ok(standing.has(k), 'only a row that stands is deleted')
      const res = await conn.commit(base.version, w.change)
      assert.equal(res.ok, true)
      base = w.next(res.version)
      state = d.state
      puts += w.puts; dels += w.dels; commits++
      const got = await loadLogical(conn, check, null)
      assert.equal(got.kind, 'loaded', `${i}: ${got.why}`)
      assert.equal(jcs(got.state), jcs(next), String(i))
      const rows = await rowsOf(conn)
      frags += rows.filter((r) => r.frag).length
      if (i % 20 === 0) segments += checkKeys(rows, keyForm, String(i))
      assert.deepEqual([base.table.size, got.table.size], [rows.length, rows.length])
      for (const r of rows) for (const table of [base.table, got.table]) assert.deepEqual(table.get(addressOf(r)), { key: r.key, id: r.id })
      const changed = new Set([...w.change.put, ...w.change.add].map((r) => r.key))
      for (const r of rows) assert.equal(r.id === attempt, changed.has(r.key), 'the rows of this commit carry its id, and no other')
    }
    t.diagnostic(`${commits} commits, ${puts} rows put (${fresh} new), ${dels} deleted, ${frags} fragments seen, ${segments} segments looked for`)
    assert.ok(commits > 100 && fresh > 50 && puts - fresh > 50 && dels > 30 && frags > 20 && segments > 100)
  })
}

// ── another row key ─────────────────────────────────────────────────────

const OTHERS = [['another key', { rowKey: otherRowKey }], ['the same key in the other form', { rowKey, keyForm: 'grouped' }]]

test('another row key: refused at the opening as store-row-key, from the head alone, nothing written — so no change, deletion or addition of a contact reaches a write', T, async () => {
  for await (const s of stocks([2])) {
    const stock = await logicalStockFrom(s.hub, under)
    const before = await bytesOf(stock)
    const commits = stock.commitsBegun
    for (const [label, o] of OTHERS) {
      const from = stock.calls.length
      await assert.rejects(createLogicalHolder({ keys }, {}, { ...o, stock }), otherKey, label)
      assert.deepEqual(stock.calls.slice(from).map((c) => c.op), ['readHead'], `${label}: no row was read`)
      await assert.rejects(createLogicalHolderOn(stock.connect(), { keys }, {}, o), otherKey, label)
      await assert.rejects(stock.state(o), otherKey, label)
      // the persistence itself, read without an opening: it holds no base, so it prepares no write
      const p = logicalRows(stock.connect(), o)({ entropy: ent(9), subtle: crypto.subtle })
      await assert.rejects(p.read(null), otherKey, label)
      const contact = s.hubContact
      const acts = {
        'a contact changed': edit(s.hub, ['contacts', contact], (c) => ({ ...c, name: 'x' })),
        'a contact deleted': edit(s.hub, ['contacts'], (m) => recordOf(Object.entries(m).filter(([k]) => k !== contact))),
        'a contact added': edit(s.hub, ['contacts'], (m) => ({ ...m, cx: { ...m[contact], id: 'cx' } })),
      }
      const { version } = await stock.connect().readHead()
      for (const [act, next] of Object.entries(acts)) await assert.rejects(p.prepareWrite(version, new LogicalCandidate(s.hub, diff(s.hub, next))), /a token this opening did not read/, `${label}: ${act}`)
    }
    assert.equal(await bytesOf(stock), before)
    assert.equal(stock.commitsBegun, commits)
    // under its own key the same stock opens
    const { holder } = await createLogicalHolder({ keys }, {}, { ...under, stock })
    assert.equal((await holder.contacts()).length, 2)
  }
})

test('another row key: an opening whose create loses to a stock under another key is refused, nothing more written', T, async () => {
  const root = new InMemoryRecordStore()
  const conn = root.connect()
  let first = true
  const racing = {
    readHead: () => conn.readHead(), get: (k, v) => conn.get(k, v), scan: (r, v) => conn.scan(r, v),
    async commit (v, c) { if (first) { first = false; await writeLogicalStockFrom(root.connect(), emptyState(CODEC), { rowKey: otherRowKey }) } return conn.commit(v, c) },
  }
  await assert.rejects(createEngineOn(logicalRows(racing, under), { keys, entropy: ent(1) }, [mod()]), otherKey)
  assert.equal(root.commitsBegun, 2, 'the other\'s create and the one that lost')
  assert.equal(JSON.parse((await contentsOf(conn)).head).keyCheck, checkOf({ raw: new Uint8Array(32).fill(0x4c) }))
})

/** the stock's head with the check value of another row key, as a stock written under it would carry */
const underOther = async (stock) => {
  const top = await stock.connect().readHead()
  await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), keyCheck: checkOf({ form: 'grouped' }) }) })
  return top.head
}

test('another row key: found by a later read — store-row-key, nothing written, the engine is not locked; under its own key again it goes on', T, async () => {
  const stock = logicalStock()
  const engine = await open(stock, 1)
  await engine.act('o.set', { a: '1', b: '1' }, T0, { actId: 'a1' })
  const head = await underOther(stock)
  const before = await bytesOf(stock), commits = stock.commitsBegun
  for (const [i, next] of [{ a: '2', b: '1' }, { b: '1' }, { a: '1', b: '1', c: '1' }].entries()) {
    const from = stock.calls.length
    await assert.rejects(engine.act('o.set', next, T0 + 1, { actId: `b${i}` }), otherKey)
    assert.deepEqual(stock.calls.slice(from).map((c) => c.op), ['readHead'])
  }
  await assert.rejects(engine.snapshot(), otherKey)
  assert.equal(await bytesOf(stock), before)
  assert.equal(stock.commitsBegun, commits)
  await rewrite(stock.connect(), { head })
  assert.equal((await engine.act('o.set', { b: '1' }, T0 + 2, { actId: 'c1' })).ok, true)
  assert.deepEqual((await stock.state(under)).register.pairNonces, { b: '1' })
})

for (const written of [true, false]) {
  test(`another row key: found by settling a commit of unknown outcome (${written ? 'written' : 'not written'}) — store-row-key before the attempt is looked at, nothing written or announced; the attempt stays open and is settled once the head is right`, T, async () => {
    const stock = logicalStock()
    const engine = await open(stock, 1)
    const heard = []
    engine.subscribe((c) => heard.push(c.commitSeq))
    await engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.set', { a: '1' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    const head = await underOther(stock)
    const before = await bytesOf(stock)
    for (let i = 0; i < 2; i++) {
      const from = stock.calls.length
      await assert.rejects(engine.snapshot(), otherKey)
      assert.deepEqual(stock.calls.slice(from).map((c) => c.op), ['readHead'], 'the attempt row is not asked for')
    }
    assert.equal(await bytesOf(stock), before)
    assert.deepEqual(heard, [])
    await rewrite(stock.connect(), { head })
    await engine.snapshot()
    assert.deepEqual(heard, written ? ['1'] : [])
  })
}

test('another codec does not keep a commit from being settled: the attempt is found and announced, then the read is refused by the codec', T, async () => {
  const stock = logicalStock()
  const engine = await open(stock, 1)
  const heard = []
  engine.subscribe((c) => heard.push(c.commitSeq))
  await engine.snapshot()
  stock.connect().fail({ end: 'unknown', written: true })
  await assert.rejects(engine.act('o.set', { a: '1' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
  const top = await stock.connect().readHead()
  await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), codec: CODEC + 1 }) })
  await assert.rejects(engine.snapshot(), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.deepEqual(heard, ['1'])
})

/** a stock whose row of the nonce X stands, unchanged, under the key derived for the nonce Y: what a load cannot see */
async function misplaced () {
  const stock = logicalStock()
  const seed = await open(stock, 9)
  await seed.act('o.set', { X: '1' }, T0, { actId: 's1' })
  const conn = stock.connect(), from = key('register.pairNonces', 'X'), to = key('register.pairNonces', 'Y')
  const { value } = (await conn.get([from])).rows[0]
  await rewrite(conn, { del: [from], put: [{ key: to, value }] })
  return { stock, to }
}

test('a row that stands is replaced and deleted under the key it was read at, never under one derived again', T, async () => {
  const { stock, to } = await misplaced()
  const engine = await open(stock, 1)
  await engine.act('o.set', { X: '2' }, T0, { actId: 'a1' })
  assert.deepEqual(stock.calls.at(-1).put.filter((k) => ![key('commitSeq'), key('lastWhen')].includes(k)), [to])
  await engine.act('o.set', {}, T0, { actId: 'a2' })
  assert.ok(stock.calls.at(-1).del.includes(to))
  assert.equal(jcs(await stock.state(under)), jcs((await engine.snapshot()).state))
})

test('a new row whose derived key another row stands at: the commit is refused as damage, nothing is written over, nothing is tried again, and the row in the way is still there at the next opening', T, async () => {
  for (const [label, input, commits] of [
    ['the row in the way is untouched: the store answers `exists`', { X: '1', Y: '2' }, 1],
    ['the same commit replaces the row in the way', { X: '3', Y: '2' }, 0],
    ['the same commit deletes the row in the way', { Y: '2' }, 0],
  ]) {
    const { stock } = await misplaced()
    const heard = []
    const { engine } = await createLogicalEngine({ keys, entropy: ent(1), announce: (e) => { heard.push(e) } }, [mod()], {}, { ...under, stock })
    assert.deepEqual((await engine.snapshot()).state.register.pairNonces, { X: '1' }, label)
    const before = await bytesOf(stock), begun = stock.commitsBegun
    await assert.rejects(engine.act('o.set', input, T0, { actId: 'a1' }), code('store-damaged'), label)
    assert.equal(stock.commitsBegun - begun, commits, `${label}: no second try`)
    // the engine is locked: no later call reaches the store
    const calls = stock.calls.length
    for (const call of [() => engine.act('o.set', input, T0, { actId: 'a2' }), () => engine.snapshot(), () => engine.tick(T0 + 1)]) await assert.rejects(call(), code('store-damaged'), label)
    assert.equal(stock.calls.length, calls, label)
    assert.equal(await bytesOf(stock), before, `${label}: nothing written`)
    assert.deepEqual(heard, [], label)
    assert.deepEqual((await (await open(stock, 2)).snapshot()).state.register.pairNonces, { X: '1' }, `${label}: X is not lost`)
  }
})

/** a WebCrypto that counts what it signs */
function counting () {
  const seen = { signs: 0 }
  return { seen, subtle: { sign: (...a) => { seen.signs++; return crypto.subtle.sign(...a) } } }
}

test('a write derives no key before it is judged: over capacity none is derived; under a row key that is not the base\'s it is refused as store-row-key', T, async () => {
  const stock = logicalStock()
  const engine = await open(stock, 1)
  await engine.act('o.set', { a: '1', b: '1' }, T0, { actId: 'a1' })
  const got = await loadLogical(stock.connect(), checkOf(), null)
  const base = { version: got.version, head: got.head, table: got.table }
  const write = (pairNonces, k) => {
    const next = edit(edit(got.state, ['register', 'pairNonces'], () => pairNonces), ['commitSeq'], () => '2')
    return logicalWrite({ base, keys: k, changes: diff(got.state, next).changes, codec: CODEC, commitSeq: '2', attempt: 'm.1', settled: [] })
  }
  const many = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`n${i}`, '1']))
  for (const keyForm of FORMS) {
    const c = counting()
    const w = await write(many, new RowKeys({ rowKey, keyForm }, c.subtle))
    assert.deepEqual([w.ok, w.reason, c.seen.signs], [false, 'capacity', 0], keyForm)
  }
  const other = counting()
  await assert.rejects(write({ b: '2', c: '1' }, new RowKeys({ rowKey: otherRowKey }, other.subtle)), otherKey)
  assert.equal(other.seen.signs, 1, 'the check value alone')
  const same = counting()
  assert.equal((await write({ b: '2', c: '1' }, new RowKeys({ rowKey }, same.subtle))).ok, true)
  assert.equal(same.seen.signs, 2, 'the check value and the one new row')
})

test('no entrance has a default row key: each refuses without one, and nothing is written', T, async () => {
  const records = new InMemoryRecordStore()
  const stock = logicalStock()
  for (const o of [undefined, {}, { keyForm: 'flat' }]) {
    await assert.rejects(createLogicalHolder({ keys }, {}, o), TypeError)
    await assert.rejects(createLogicalEngine({ keys }, [], {}, o), TypeError)
    await assert.rejects(createLogicalHolderOn(records, { keys }, {}, o), TypeError)
    await assert.rejects(logicalStockFrom(emptyState(CODEC), o), TypeError)
    await assert.rejects(writeLogicalStockFrom(records, emptyState(CODEC), o), TypeError)
    await assert.rejects(stock.state(o), TypeError)
  }
  await assert.rejects(createLogicalHolder({ keys }, {}, { stock }), TypeError)
  assert.deepEqual([records.commitsBegun, stock.commitsBegun, stock.calls.length], [0, 0, 0])
})

// ── a change that does not fit the rows that stand ──────────────────────

test('a change of a row that does not stand is refused before the store is called, as a defect of its own class; so is a new row where one stands', T, async () => {
  const big = (n) => ({ zpad: 'x'.repeat(n) })
  const root = new InMemoryRecordStore()
  const base = admitted({ ...emptyState(CODEC), register: { ...emptyState(CODEC).register, pairNonces: { a: '1' } } })
  await writeLogicalStock(root.connect(), base, rowKeys(), ent(1))
  const calls = []
  const conn = root.connect()
  const spy = Object.fromEntries(['readHead', 'get', 'scan', 'commit'].map((m) => [m, (...a) => { calls.push(m); return conn[m](...a) }]))
  const p = logicalRows(spy, under)({ entropy: ent(2), subtle: crypto.subtle })
  const { version } = await p.open()
  const before = jcs(await contentsOf(conn))
  const nonces = (x) => admitted(edit(base, ['register', 'pairNonces'], () => x))
  const profile = (n) => admitted(edit(base, ['profile'], () => ({ body: big(n), revision: '1' })))
  const cases = [
    ['a deletion', nonces({ a: '1', gone: '1' }), base, 'row-unknown'],
    ['a replacement', nonces({ a: '1', gone: '1' }), nonces({ a: '1', gone: '2' }), 'row-unknown'],
    ['fragments replaced where one row stands', profile(500_000), profile(500_001), 'row-unknown'],
    ['fragments left stale where one row stands', profile(500_000), profile(10), 'row-known'],
    ['a new entry where one stands', nonces({ b: '1' }), nonces({ a: '1', b: '1' }), 'row-known'],
    ['a deletion of fragments never written', profile(700_000), profile(500_000), 'row-unknown'],
  ]
  calls.length = 0
  for (const [label, from, next, want] of cases) {
    await assert.rejects(p.prepareWrite(version, new LogicalCandidate(from, diff(from, next))), (e) => e.name === 'RowTableError' && e.code === want, label)
    assert.deepEqual(calls, [], `${label}: no store call`)
  }
  assert.equal(jcs(await contentsOf(conn)), before)
  // the control: the change that fits is prepared
  const fits = nonces({ b: '1' })
  assert.equal((await (await p.prepareWrite(version, new LogicalCandidate(base, diff(base, fits)))).commit()).ok, true)
})

// ── damage, and the order a head is judged in ───────────────────────────

/** a stock with an entry in two fragments (the profile) and a map of two entries */
async function seeded () {
  const stock = logicalStock()
  const engine = await open(stock, 50)
  await engine.act('o.profile', { zpad: 'x'.repeat(300_000) }, T0, { actId: 'a1' })
  await engine.act('o.set', { a: '1', b: '1' }, T0, { actId: 'a2' })
  await engine.close()
  return stock
}
const FRAG = (i) => ({ path: { tag: 'profile', key: [] }, frag: { i, n: 2 } })
const valueAt = async (stock, k) => (await stock.connect().get([k])).rows[0].value

test('damage: two rows of one path, a fragment missing or twice, a value that is no envelope, one with extra members or an id of the wrong shape — refused as store-damaged at the opening, nothing written', T, async () => {
  const a = { path: { tag: 'register.pairNonces', key: ['a'] } }
  const elsewhere = keyOf({ path: { tag: 'elsewhere', key: [] } })
  const cases = [
    ['a second row of one path', async () => ({ put: [{ key: elsewhere, value: envelope(a, '"2"') }] }), /names a path another row names/],
    ['the same row twice', async (s) => ({ put: [{ key: elsewhere, value: await valueAt(s, keyOf(a)) }] }), /names a path another row names/],
    ['a second row of one path in the other key form', async () => ({ put: [{ key: keyOf(a, { form: 'grouped' }), value: envelope(a, '"1"') }] }), /names a path another row names/],
    ['a fragment twice', async (s) => ({ put: [{ key: elsewhere, value: await valueAt(s, keyOf(FRAG(1))) }] }), /names a path another row names/],
    ['a fragment missing', async () => ({ del: [keyOf(FRAG(1))] }), /do not join/],
    ['the fragments exchanged', async (s) => ({ put: [{ key: keyOf(FRAG(0)), value: await valueAt(s, keyOf(FRAG(1))) }, { key: keyOf(FRAG(1)), value: envelope(FRAG(0), 'x') }] }), /do not join/],
    ['a value without a line break', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)},"m.1"]` }] }), /holds no envelope/],
    ['the envelope as one JSON text', async () => ({ put: [{ key: keyOf(a), value: jcs([JSON.parse(addressOf(a)), 'm.1', '"1"']) }] }), /holds no envelope/],
    ['an envelope with a third member', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)},"m.1",1]\n"1"` }] }), /holds no envelope/],
    ['an envelope without an id', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)}]\n"1"` }] }), /holds no envelope/],
    ['an id with a character no id has', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)},"m/1"]\n"1"` }] }), /holds no envelope/],
    ['an id that is a number', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)},1]\n"1"` }] }), /holds no envelope/],
    ['an empty id', async () => ({ put: [{ key: keyOf(a), value: `[${addressOf(a)},""]\n"1"` }] }), /holds no envelope/],
  ]
  for (const [label, change, why] of cases) {
    const stock = await seeded()
    await rewrite(stock.connect(), await change(stock))
    const before = await bytesOf(stock), commits = stock.commitsBegun
    await assert.rejects(open(stock, 1), (e) => code('store-damaged')(e) && why.test(e.message), label)
    assert.equal(await bytesOf(stock), before, label)
    assert.equal(stock.commitsBegun, commits, label)
  }
  await open(await seeded(), 1)
})

test('the order a head is judged in: format and form, then the row key, then the codec, and all of it before any row', T, async () => {
  const other = checkOf({ form: 'grouped' })
  const codecCode = (c) => (e) => e instanceof StateCodecError && e.code === c
  const store = (why) => (e) => code('store-read')(e) && why.test(e.message)
  // every combination of what can be wrong; the first of them in the order is the answer
  for (const format of [false, true]) for (const form of [false, true]) for (const rk of [false, true]) for (const codec of [0, 1, -1]) for (const damage of [false, true]) {
    const stock = await seeded()
    const head = JSON.parse((await stock.connect().readHead()).head)
    if (format) head.format = 'test-logical-3'
    if (form) head.extra = 1
    if (rk) head.keyCheck = other
    head.codec += codec
    await rewrite(stock.connect(), { head: jcs(head), put: damage ? [{ key: key('commitSeq'), value: 'x' }] : [] })
    const want = format ? store(/unknown format/) : form ? store(/malformed/) : rk ? otherKey : codec === 1 ? codecCode('codec-newer') : codec === -1 ? codecCode('codec-unknown') : damage ? code('store-damaged') : null
    const label = JSON.stringify({ format, form, rk, codec, damage })
    const from = stock.calls.length, before = await bytesOf(stock)
    if (want === null) await open(stock, 1)
    else await assert.rejects(open(stock, 1), want, label)
    assert.deepEqual(stock.calls.slice(from).map((c) => c.op), format || form || rk || codec ? ['readHead'] : ['readHead', 'scan'], label)
    assert.equal(await bytesOf(stock), before, label)
  }
  for (const keyCheck of ['', 'x', 7, null, checkOf() + 'A']) {
    const stock = await seeded()
    await rewrite(stock.connect(), { head: jcs({ ...JSON.parse((await stock.connect().readHead()).head), keyCheck }) })
    await assert.rejects(open(stock, 1), store(/keyCheck is no check value/))
  }
})

// ── the ids of rows ─────────────────────────────────────────────────────

/** the ids the rows of a stock carry: key → id */
const idsOf = async (stock) => new Map((await rowsOf(stock.connect())).map((r) => [r.key, r.id]))

test('row ids: every row a commit writes carries its attempt id, the others keep theirs; the create, a retry after a conflict and the write after an unknown outcome have ids of their own', T, async () => {
  const stock = logicalStock()
  const hooks = {}
  const engine = await open(stock, 1, { hooks })
  /** the last commit's puts carry `id` and nothing else does */
  const only = async (id, was) => {
    const c = stock.calls.filter((x) => x.op === 'commit').at(-1), now = await idsOf(stock)
    assert.deepEqual(c.add.filter((k) => k.startsWith('a/')), [attemptKey(id)], 'the attempt row of the commit')
    assert.ok(c.put.length > 0)
    for (const [k, v] of now) assert.equal(v, c.put.includes(k) || c.add.includes(k) ? id : was.get(k), k)
    return now
  }
  let ids = await only(`${mark(1)}.0`, new Map())
  await engine.act('o.set', { a: '1', b: '1' }, T0, { actId: 'a1' })
  ids = await only(`${mark(1)}.1`, ids)
  // a conflict: attempt 2 is lost, nothing carries it
  const b = await open(stock, 2)
  hooks.prepare = async () => { await b.act('o.set', { a: '1', b: '2' }, T0, { actId: 'b1' }); ids = await only(`${mark(2)}.0`, ids) }
  await engine.act('o.set', { a: '3' }, T0, { actId: 'a2' })
  ids = await only(`${mark(1)}.3`, ids)
  assert.ok(![...ids.values()].includes(`${mark(1)}.2`))
  // an outcome never known to the act: written (4) or not (6), each settled by the next call, which writes under its own
  for (const [written, lost, next] of [[true, 4, 5], [false, 6, 7]]) {
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.set', { a: `lost ${lost}` }, T0, { actId: `l${lost}` }), code('unknown-commit-outcome'))
    const after = await idsOf(stock)
    assert.equal([...after.values()].includes(`${mark(1)}.${lost}`), written)
    await engine.act('o.set', { a: `then ${next}` }, T0, { actId: `n${next}` })
    ids = await only(`${mark(1)}.${next}`, after)
  }
})

test('row ids: a stock written in pages carries one id per page, of a mark drawn for the run', T, async () => {
  const pairNonces = {}
  for (let i = 0; i < 4500; i++) pairNonces[`k${String(i).padStart(5, '0')}`] = 'n' + i
  const state = encodeKeeping({ ...emptyState(CODEC), register: { ...emptyState(CODEC).register, pairNonces } }).decoded()
  const records = new InMemoryRecordStore()
  const commits = []
  const seen = { readHead: () => records.readHead(), get: (k, v) => records.get(k, v), scan: (r, v) => records.scan(r, v), commit (v, c) { commits.push(c); return records.commit(v, c) } }
  await writeLogicalStock(seen, state, rowKeys(), ent(8))
  assert.equal(commits.length, 3)
  for (const [i, c] of commits.entries()) assert.deepEqual([...new Set(c.put.map((r) => opened(r.value).id))], [`${mark(8)}.${i}`])
  assert.equal(jcs((await loadLogical(records, checkOf(), null)).state), jcs(state))
  const marks = new Set()
  for (let i = 0; i < 3; i++) for (const r of await rowsOf((await logicalStockFrom(emptyState(CODEC), under)).connect())) marks.add(r.id)
  assert.equal(marks.size, 3, 'a run of the factory draws its own')
})

test('row ids: none is formed before the preparation of a write — one candidate prepared twice has two ids, and only the three writers ask for one', T, async () => {
  const draws = []
  const entropy = { bytes: (p, n) => { draws.push(p); return new Uint8Array(n).fill(draws.length) }, id: () => assert.fail('no id is drawn') }
  const puts = []
  const root = new InMemoryRecordStore()
  await writeLogicalStock(root, admitted(emptyState(CODEC)), rowKeys(), ent(1))
  const conn = root.connect()
  const p = logicalRows({ readHead: () => conn.readHead(), get: (k, v) => conn.get(k, v), scan: (r, v) => conn.scan(r, v), commit (v, c) { puts.push(c.put); return Promise.resolve({ ok: false, reason: 'conflict' }) } }, under)({ entropy, subtle: crypto.subtle })
  const { state, version } = await p.open()
  const candidate = p.admit(state, { ...state, commitSeq: '1', lastWhen: 5 })
  assert.ok(!jcs(candidate.diff.changes).includes('01010101'), 'the diff knows no id')
  assert.deepEqual(draws, ['store.writer'], 'the mark of the opening, and nothing by the admission')
  for (let i = 0; i < 2; i++) await (await p.prepareWrite(version, candidate)).commit()
  assert.deepEqual(puts.map((rows) => [...new Set(rows.map((r) => opened(r.value).id))]), [['01'.repeat(16) + '.0'], ['01'.repeat(16) + '.1']])
  // where ids and envelopes are formed in the source: the ledger of an opening and the stock writer, and the three writers
  const src = new URL('../src/', import.meta.url)
  const sites = (re) => readdirSync(src).filter((f) => f.endsWith('.ts')).flatMap((f) => readFileSync(new URL(f, src), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !/^(export )?(function|async function|const|import)/.test(l) && re.test(l)).map(() => f))
  // (rows-move.ts and engine-rows.ts are the other row format's)
  assert.deepEqual(sites(/\battemptId\(/), ['rows-attempts.ts', 'rows-logical.ts', 'rows-move.ts'], 'the ledger\'s nextId, the stock writer')
  assert.deepEqual(sites(/\bnextId\(\)/), ['engine-logical.ts', 'engine-rows.ts', 'rows-attempts.ts'], 'the create at the opening, the start of a write')
  assert.deepEqual(sites(/\benvelopeOf\(/), ['rows-logical.ts', 'rows-logical.ts', 'rows-logical.ts'], 'logicalWrite, logicalCreate, writeLogicalStock')
})

// ── sizes ───────────────────────────────────────────────────────────────

test('sizes: an entry whose text JSON would escape or whose fragments are full is written and read, by an act and by the stock writer', T, async () => {
  const entries = {
    'a string of quotes': '"'.repeat(120_000),
    'a string of line breaks': '\n'.repeat(120_000),
    'JSON kept as a string': JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ({ a: String(i % 10) }))),
    'a list of short strings': Array.from({ length: 60_000 }, () => 'abc'),
    'control characters': '\u0001'.repeat(100_000),
  }
  for (const [label, x] of Object.entries(entries)) {
    const stock = logicalStock()
    const engine = await open(stock, 1)
    assert.equal((await engine.act('o.profile', { x }, T0, { actId: 'a1' })).ok, true, label)
    const state = (await engine.snapshot()).state
    assert.ok(jcs(await stock.state(under)) === jcs(state), label)
    const rows = (await contentsOf(stock.connect())).rows.filter(isRow)
    assert.ok(rows.filter((r) => opened(r.value).frag).length >= 2, `${label}: in fragments`)
    const written = await logicalStockFrom(state, under)
    assert.ok(jcs(await written.state(under)) === jcs(state), `${label}: by the stock writer`)
  }
})

test('sizes: a path over the bound is a capacity answer of every writer before the store is called; at the bound it is written, and stays writable whatever its id and its size become', T, async () => {
  const withKey = (n) => encodeKeeping({ ...emptyState(CODEC), register: { ...emptyState(CODEC).register, pairNonces: { ['k'.repeat(n)]: '1' } } }).decoded()
  // the path alone: ["register.pairNonces","k…"]
  const most = 65256 - '["register.pairNonces",""]'.length
  const calls = []
  const spy = (conn) => Object.fromEntries(['readHead', 'get', 'scan', 'commit'].map((m) => [m, (...a) => { calls.push(m); return conn[m](...a) }]))
  await assert.rejects(writeLogicalStock(spy(new InMemoryRecordStore()), withKey(most + 1), rowKeys(), ent(1)), code('store-capacity'))
  assert.deepEqual(calls, [])
  const records = new InMemoryRecordStore()
  await writeLogicalStock(records, withKey(most), rowKeys(), ent(1))
  assert.equal(jcs((await loadLogical(records, checkOf(), null)).state), jcs(withKey(most)))
  // by acts: the counter of the id grows past one digit and past two, the text grows into fragments and shrinks again
  const stock = logicalStock()
  const engine = await open(stock, 1)
  const at = 'k'.repeat(most), over = 'k'.repeat(most + 1)
  const sizes = [1, 1, 200_000, 1, 400_000]
  for (let n = 1; n <= 101; n++) {
    const size = n % 25 < sizes.length ? sizes[n % 25] : 1
    assert.equal((await engine.act('o.set', { [at]: String(n % 10).repeat(size) }, T0, { actId: `a${n}` })).ok, true, `commit ${n}, a text of ${size}`)
    if (n % 10 !== 9) continue
    const before = await bytesOf(stock), commits = stock.commitsBegun
    await assert.rejects(engine.act('o.set', { [at]: '1', [over]: '1' }, T0, { actId: `o${n}` }), code('store-capacity'))
    assert.deepEqual([await bytesOf(stock), stock.commitsBegun], [before, commits])
  }
  assert.ok([...(await idsOf(stock)).values()].some((id) => /\.\d{3}$/.test(id)), 'ids of three digits')
  // a key segment longer than a record key may be is no matter
  assert.equal(jcs(await stock.state(under)), jcs((await engine.snapshot()).state))
})
