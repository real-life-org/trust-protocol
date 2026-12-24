// The opening hands what it admitted to the engine's cache (engine-persistence.ts `Opened`, engine.ts `load`): on
// both row formats, an opening on an existing stock loads and admits it once, and the first read after it is a
// hit under the token of that load (the head only), serving the very object the opening admitted. A stock that
// moved between the opening and the first read is loaded by its new token. An opening whose last step is its own
// create hands over nothing (the first read loads what it created); an opening that loads after its create (a
// conflict, an unknown outcome) hands over that load. The one value does the same with its one decode; the store's
// calls of its openings and first views are pinned in engine-store-calls.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngineOn } from '../dist/engine.js'
import { seedKeys, CODEC } from '../dist/index.js'
import { InMemoryRecordStore, InMemoryStore, scriptedEntropy, emptyState } from '../dist/testing.js'
import { oneValue } from '../dist/engine-persistence.js'
import { rows } from '../dist/engine-rows.js'
import { logicalRows } from '../dist/engine-logical.js'
import { LOAD, under } from './rows-logical-fixture.mjs'

const T = { timeout: 120_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-22T10:00:00Z')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })

const mod = {
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.text }, revision: String(BigInt(state.profile.revision) + 1n) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
  },
}

/** a connection on `root` that writes down each call; `beforeCommit` runs once before the next commit */
function logging (root) {
  const conn = root.connect()
  const c = {
    log: [],
    beforeCommit: null,
    readHead: () => { c.log.push('readHead'); return conn.readHead() },
    get: (k, v) => { c.log.push('get'); return conn.get(k, v) },
    scan: (r, v) => { c.log.push('scan'); return conn.scan(r, v) },
    async commit (v, change) {
      const hook = c.beforeCommit
      c.beforeCommit = null
      if (hook) await hook()
      c.log.push(`commit ${change.kind}`)
      return conn.commit(v, change)
    },
  }
  return c
}

/** the persistence `of(records)`, with what its `open` handed over kept in `seen.opened` */
const watched = (of, records, seen) => (ctx) => {
  const p = of(records)(ctx)
  return {
    read: (k) => p.read(k),
    async open () { const o = await p.open(); seen.opened = o; return o },
    admit: (b, n) => p.admit(b, n),
    prepareWrite: (v, c) => p.prepareWrite(v, c),
    settle: (u, r) => p.settle(u, r),
  }
}

const FORMATS = [
  ['rows', (records, o) => rows(records, o)],
  ['logical', (records, o) => logicalRows(records, { ...under, ...o })],
]

/** the calls of one load of a small stock, per format */
const LOADS = { rows: ['readHead', 'scan'], logical: LOAD }

/** an engine of `format` on `root` through a logging connection; `seen.opened` is what its opening handed over */
async function open (format, root, n, o = {}) {
  const conn = logging(root)
  if (o.beforeCommit) conn.beforeCommit = o.beforeCommit
  const seen = {}
  const engine = await createEngineOn(watched((r) => format(r, o.options ?? {}), conn, seen), { keys, entropy: ent(n) }, [mod])
  return { engine, conn, seen }
}

const during = async (conn, fn) => { conn.log.length = 0; const r = await fn(); return { calls: [...conn.log], r } }
const headVersion = async (root) => (await root.connect().readHead()).version

for (const [name, format] of FORMATS) {
  // a stock with one act on it, written by a first opening
  const stocked = async () => {
    const root = new InMemoryRecordStore()
    const a = await open(format, root, 1)
    await a.engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
    await a.engine.close()
    return root
  }

  test(`${name}: an opening on an existing stock loads it once; the first view reads the head only and serves the very state the opening admitted`, T, async () => {
    const root = await stocked()
    const b = await open(format, root, 2)
    assert.deepEqual(b.conn.log, LOADS[name], 'one load')
    assert.notEqual(b.seen.opened, null)
    assert.equal(b.seen.opened.version, await headVersion(root), 'under the token it was read at')
    assert.ok(Object.isFrozen(b.seen.opened.state) && Object.isFrozen(b.seen.opened.state.profile), 'admitted: deep-frozen')
    const first = await during(b.conn, () => b.engine.snapshot())
    assert.deepEqual(first.calls, ['readHead'], 'no second load')
    assert.equal(first.r.state, b.seen.opened.state, 'the object the opening admitted')
    assert.equal(first.r.state.profile.body.note, 'a')
    // and the first act writes on that state, under that token
    const act = await during(b.conn, () => b.engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'b1' }))
    assert.deepEqual(act.calls, ['readHead', 'get', 'commit write'])
    assert.equal(act.r.ok, true)
  })

  test(`${name}: the stock moves between the opening and the first read (a second connection commits) — the first view loads the new token and sees the new state`, T, async () => {
    const root = await stocked()
    const b = await open(format, root, 2)
    const handed = b.seen.opened
    const c = await open(format, root, 3)
    await c.engine.act('o.note', { text: 'c' }, T0 + 1, { actId: 'c1' })
    const first = await during(b.conn, () => b.engine.snapshot())
    assert.deepEqual(first.calls, LOADS[name], 'loaded by the new token')
    assert.notEqual(first.r.state, handed.state)
    assert.equal(first.r.state.profile.body.note, 'c')
    assert.equal(first.r.commitSeq, '2')
    const act = await b.engine.act('o.note', { text: 'b' }, T0 + 2, { actId: 'b1' })
    assert.equal(act.ok, true)
    assert.equal((await b.engine.snapshot()).state.profile.body.note, 'b')
  })

  test(`${name}: an opening that creates the stock hands over nothing; the first view loads once what it created`, T, async () => {
    const root = new InMemoryRecordStore()
    const a = await open(format, root, 1)
    assert.deepEqual(a.conn.log, ['readHead', 'commit create'])
    assert.equal(a.seen.opened, null)
    const first = await during(a.conn, () => a.engine.snapshot())
    assert.deepEqual(first.calls, LOADS[name])
    assert.equal(first.r.commitSeq, '0')
    assert.deepEqual(await during(a.conn, () => a.engine.snapshot()).then((x) => x.calls), ['readHead'])
  })

  test(`${name}: an opening whose create loses to another opening's hands over the stock it loaded after the conflict`, T, async () => {
    const root = new InMemoryRecordStore()
    let other
    const a = await open(format, root, 1, { beforeCommit: async () => { other = await open(format, root, 2) } })
    assert.deepEqual(other.conn.log, ['readHead', 'commit create'])
    assert.deepEqual(a.conn.log, ['readHead', 'commit create', ...LOADS[name]])
    assert.equal(a.seen.opened.version, await headVersion(root))
    const first = await during(a.conn, () => a.engine.snapshot())
    assert.deepEqual(first.calls, ['readHead'], 'no second load')
    assert.equal(first.r.state, a.seen.opened.state)
    assert.equal(first.r.commitSeq, '0')
    assert.equal((await a.engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })).ok, true)
  })

  for (const written of [true, false]) {
    test(`${name}: an opening whose create ends unknown, ${written ? 'written' : 'not written'} — ${written ? 'it hands over the stock it loaded after the create; the first view reads the head only' : 'the opening fails as today, nothing handed over'}`, T, async () => {
      const root = new InMemoryRecordStore()
      root.fail({ end: 'unknown', written })
      if (!written) {
        await assert.rejects(open(format, root, 1), (e) => e.code === 'store-commit')
        return
      }
      const a = await open(format, root, 1)
      assert.deepEqual(a.conn.log, ['readHead', 'commit create', ...LOADS[name]])
      assert.equal(a.seen.opened.version, await headVersion(root))
      const first = await during(a.conn, () => a.engine.snapshot())
      assert.deepEqual(first.calls, ['readHead'])
      assert.equal(first.r.state, a.seen.opened.state)
      assert.equal((await a.engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })).ok, true)
    })
  }

  test(`${name}: an opening that takes over its predecessor's attempts writes nothing at the opening; the first view reads the head only, the first act deletes them`, T, async () => {
    const root = await stocked()
    const listed = async () => JSON.parse((await root.connect().readHead()).head).attempts
    assert.equal((await listed()).length, 1, 'the predecessor left its attempt listed')
    const b = await open(format, root, 2, { options: { predecessorEnded: true } })
    assert.deepEqual(b.conn.log, LOADS[name])
    const first = await during(b.conn, () => b.engine.snapshot())
    assert.deepEqual(first.calls, ['readHead'])
    assert.equal(first.r.state, b.seen.opened.state)
    assert.equal((await b.engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'b1' })).ok, true)
    const after = await listed()
    assert.equal(after.length, 1, 'only the act\'s own attempt is listed')
    assert.ok(after[0].startsWith(Buffer.alloc(16, 2).toString('hex')), 'the taken-over attempt is gone')
  })
}

test('oneValue: an opening on a stored state hands over the state it decoded, frozen, under the token it read; one that creates the stock hands over nothing', T, async () => {
  for (const seed of [true, false]) {
    const store = new InMemoryStore()
    let version = null
    if (seed) { const s = emptyState(CODEC); s.lastWhen = T0; const r = await store.commit(null, s); assert.equal(r.ok, true); version = r.version }
    const seen = {}
    const engine = await createEngineOn(watched(() => () => oneValue(store), null, seen), { keys, entropy: ent(1) }, [mod])
    const first = await engine.snapshot()
    assert.equal(first.commitSeq, '0')
    if (!seed) { assert.equal(seen.opened, null); continue }
    assert.equal(seen.opened.version, version)
    assert.ok(Object.isFrozen(seen.opened.state) && Object.isFrozen(seen.opened.state.profile), 'admitted: deep-frozen')
    assert.equal(first.state, seen.opened.state, 'the object the opening decoded')
    const act = await engine.act('o.note', { text: 'a' }, T0 + 1, { actId: 'a1' })
    assert.equal(act.ok, true)
    assert.equal((await engine.snapshot()).state.profile.body.note, 'a')
  }
})
