// rows-entry: the entry point `./rows` (src/rows.ts) as a host has it.
//
// 1. What it loads: the imports of the built dist/rows.js are walked. An app's build check refuses a build that holds
//    `./testing`; so nothing of the test helpers and of the chunk format may be reachable from here. Held twice: a list of
//    what must not be there, and the exact list of what the entry adds to the modules of the root.
// 2. What it does, over the reference store in memory. Every library call on rows goes through the entry; the store in
//    memory is the test's stand-in for a host's adapter and comes from `./testing`, the holder over one value from the
//    root, as a host has them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { InfraError, RecordStoreError, createHolder, seedKeys } from '@real-life/trust-protocol'
import { InMemoryRecordStore } from '@real-life/trust-protocol/testing'
import * as entry from '@real-life/trust-protocol/rows'
import { T0, ev, met, opts, person, settle } from './holder-fixture.mjs'
import { hmacKey, otherRowKey, rowKey } from './rows-logical-fixture.mjs'

const { createHolderOnRecords, moveToRecords, clearMoveToRecords } = entry

// ── what the entry loads ───────────────────────────────────────────────

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')

/** Every module reachable from `file` of dist by a static or dynamic import or re-export; a specifier that is not
 *  relative stands as it is. */
function graphOf (file) {
  const seen = new Set(), queue = [resolve(DIST, file)]
  while (queue.length) {
    const at = queue.pop()
    if (seen.has(at)) continue
    seen.add(at)
    if (!at.startsWith(DIST)) continue
    const code = readFileSync(at, 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) queue.push(m[1].startsWith('.') ? resolve(dirname(at), m[1]) : m[1])
  }
  return new Set([...seen].map((f) => (f.startsWith(DIST) ? relative(DIST, f).split('\\').join('/') : f)))
}

/** test helpers and the chunk format */
const FORBIDDEN = [
  'testing.js', 'rows-testing.js', 'rows-logical-testing.js', 'store-memory.js', 'log-memory.js', 'record-store-memory.js',
  'record-store-contract.js', 'login/store-contract.js', 'fixtures.js', 'forge.js', 'rows-move.js', 'engine-rows.js',
]

test('rows entry: nothing of ./testing and of the chunk format is reachable from it', () => {
  const graph = graphOf('rows.js')
  assert.deepEqual(FORBIDDEN.filter((f) => graph.has(f)), [])
  // the walk sees what it is asked about: every one of them is reachable from ./testing
  const testing = graphOf('testing.js')
  assert.deepEqual(FORBIDDEN.filter((f) => !testing.has(f)), [])
})

test('rows entry: beside modules the root loads too, it loads exactly the logical rows format', () => {
  const root = graphOf('index.js')
  assert.deepEqual([...graphOf('rows.js')].filter((f) => !root.has(f)).sort(), [
    // (rows-diff.js is the root's too: a batch of reports steps through its commit with it, engine-persistence.ts)
    'engine-logical.js', 'rows-attempts.js', 'rows-clear.js', 'rows-envelope.js', 'rows-key.js', 'rows-logical.js',
    'rows-move-logical.js', 'rows-move-rights.js', 'rows-seal.js', 'rows-settle.js', 'rows-tree.js', 'rows-write.js', 'rows.js',
  ])
})

test('rows entry: it offers three calls and nothing else', () => {
  assert.deepEqual(Object.keys(entry).sort(), ['clearMoveToRecords', 'createHolderOnRecords', 'moveToRecords'])
})

// ── what a host does with it ───────────────────────────────────────────

const keysOf = (fill) => seedKeys(new Uint8Array(64).fill(fill))
/** the state of a holder as text; compared with ===, never by deepEqual (a state is large) */
const textOf = async (h) => JSON.stringify((await h.snapshot()).state)
/** a holder as the ceremony helpers take a person */
const as = (h) => ({ h, read: async () => (await h.snapshot()).state })
const kindOf = async (root) => (await root.connect().readHead()).kind

/** A record store whose one value is the state of a holder that met another one; both holders, the first one closed. */
async function legacyStock () {
  const root = new InMemoryRecordStore()
  const old = await createHolder({ store: root.connect().oldPort(), keys: keysOf(1) }, { invariants: true })
  const B = await person(2)
  const { a, b } = await met(as(old), B)
  const text = await textOf(old)
  await old.close()
  return { root, B, a, b, text }
}

/**
 * Whether a holder opens over the rows of the stock, in three outcomes, judged from what a host sees: `yes`; `no`, a
 * refusal that names a reason; `undetermined`, the store did not answer, which says nothing about the stock.
 */
async function opens (records, key = rowKey, fill = 1) {
  try {
    await (await createHolderOnRecords(records, { rowKey: key }, { keys: keysOf(fill) })).close()
    return 'yes'
  } catch (e) {
    if (!(e instanceof InfraError)) throw e
    if (e.cause instanceof RecordStoreError && e.cause.code !== 'damaged') return 'undetermined'
    return `no: ${e.code}`
  }
}

test('rows entry: a one-value stock is moved, opened over rows, acted on, closed and opened again in the same state', async () => {
  const { root, B, a, b, text } = await legacyStock()
  assert.equal(await kindOf(root), 'legacy')
  assert.equal(await opens(root.connect()), 'no: store-read', 'an opening never moves by itself')
  assert.equal(await kindOf(root), 'legacy')

  const phases = []
  const res = await moveToRecords(root.connect(), { rowKey, onProgress: (p) => { phases.push(p.phase) } })
  assert.deepEqual([res.kind, res.check, res.stock], ['moved', 'text', { inForce: 'rows', next: 'open-rows', leftover: false }])
  assert.deepEqual([...new Set(phases)], ['decoding', 'writing', 'reading-back', 'activating'])
  assert.equal(await kindOf(root), 'records')

  const h = await createHolderOnRecords(root.connect(), { rowKey }, { keys: keysOf(1) }, { invariants: true })
  assert.ok(await textOf(h) === text, 'the state is the one of the old value')
  const sent = await h.sendMessage(a.id, 'over rows', opts(T0 + 60_000))
  assert.equal(sent.ok, true)
  await settle([as(h), B], sent.outbound, T0 + 61_000)
  assert.deepEqual((await B.h.inbox()).map((m) => [m.contactId, m.text]), [[b.id, 'over rows']], 'the message arrived')
  const after = await textOf(h)
  assert.ok(after !== text)
  await h.close()

  const again = await createHolderOnRecords(root.connect(), { rowKey, predecessorEnded: true }, { keys: keysOf(1) }, { invariants: true })
  assert.ok(await textOf(again) === after, 'the same state')
  assert.equal((await again.contact(a.id)).id, a.id)
  await again.close()

  // called once more: said from the head, nothing changed
  const { version } = await root.connect().readHead()
  const twice = await moveToRecords(root.connect(), { rowKey })
  assert.deepEqual([twice.kind, twice.version, twice.stock.next], ['already', version, 'open-rows'])
})

test('rows entry: an empty store is opened over rows directly and keeps what is done', async () => {
  const root = new InMemoryRecordStore()
  const res = await moveToRecords(root.connect(), { rowKey })
  assert.deepEqual([res.kind, res.reason, res.stock.inForce], ['refused', 'empty', 'none'])
  const h = await createHolderOnRecords(root.connect(), { rowKey }, { keys: keysOf(3) }, { invariants: true })
  assert.equal(await kindOf(root), 'records')
  const shown = await h.show(opts(T0, { name: 'Al' }))
  assert.equal(ev(shown, 'encounter.shown').length, 1)
  const text = await textOf(h)
  await h.close()
  const again = await createHolderOnRecords(root.connect(), { rowKey }, { keys: keysOf(3) }, { invariants: true })
  assert.ok(await textOf(again) === text)
  await again.close()
})

test('rows entry: a stock written under another row key is refused by the opening and the move, and nothing is written', async () => {
  const { root } = await legacyStock()
  assert.equal((await moveToRecords(root.connect(), { rowKey })).kind, 'moved')
  const { version } = await root.connect().readHead(), begun = root.commitsBegun
  assert.equal(await opens(root.connect(), otherRowKey), 'no: store-row-key')
  const res = await moveToRecords(root.connect(), { rowKey: otherRowKey })
  assert.deepEqual([res.kind, res.reason, res.stock.inForce, res.stock.next], ['refused', 'row-key', 'rows', 'stop'])
  assert.equal(root.commitsBegun, begun)
  assert.equal((await root.connect().readHead()).version, version)
  assert.equal(await opens(root.connect()), 'yes', 'under its own key it opens')
})

test('rows entry: a store that does not answer leaves it undetermined whether the rows open, and the next call decides', async () => {
  const { root } = await legacyStock()
  assert.equal((await moveToRecords(root.connect(), { rowKey })).kind, 'moved')
  root.failRead()
  assert.equal(await opens(root.connect()), 'undetermined')
  assert.equal(await opens(root.connect()), 'yes')
  root.damage('drop-head')
  assert.equal(await opens(root.connect()), 'no: store-damaged')
})

test('rows entry: an activation whose end is not known and a store that then does not answer: the result says so, and the state of the stock leads on', async () => {
  for (const written of [true, false]) {
    const { root, text } = await legacyStock()
    const lost = (p) => { if (p.phase === 'activating') { root.fail({ end: 'unknown', written }); root.failRead(); root.failRead() } }
    const res = await moveToRecords(root.connect(), { rowKey, onProgress: lost })
    // the same in both cases: it cannot be known here
    assert.deepEqual([res.kind, res.reason, res.stock], ['fault', 'failed', { inForce: 'unknown', next: 'later', leftover: true }])
    // at the next start the port says which it is
    const head = await root.connect().readHead()
    assert.equal(head.kind, written ? 'records' : 'moving')
    if (!written) {
      assert.equal(await opens(root.connect()), 'no: store-read')
      const other = await moveToRecords(root.connect(), { rowKey })
      assert.deepEqual([other.kind, other.reason, other.stock], ['refused', 'moving', { inForce: 'old-value', next: 'later', leftover: true }])
      const stale = await clearMoveToRecords(root.connect(), { expectedMovingVersion: `${head.version}x`, predecessorEnded: true })
      assert.deepEqual([stale.kind, stale.reason], ['refused', 'stale'])
      assert.equal((await clearMoveToRecords(root.connect(), { expectedMovingVersion: head.version, predecessorEnded: true })).kind, 'cleared')
      assert.equal(await kindOf(root), 'legacy')
      assert.equal((await moveToRecords(root.connect(), { rowKey })).kind, 'moved')
    }
    const h = await createHolderOnRecords(root.connect(), { rowKey }, { keys: keysOf(1) })
    assert.ok(await textOf(h) === text, `written: ${written}`)
    await h.close()
  }
})

test('rows entry: what a caller gets wrong is a TypeError before the store is asked anything', async () => {
  const root = new InMemoryRecordStore(), keys = keysOf(1), asked = []
  const conn = root.connect()
  const records = Object.fromEntries(['readHead', 'get', 'scan', 'commit'].map((c) => [c, (...args) => { asked.push(c); return conn[c](...args) }]))
  const { get, ...three } = records
  const clear = { expectedMovingVersion: 'r1', predecessorEnded: true }
  const wrong = {
    'open: no store': () => createHolderOnRecords(undefined, { rowKey }, { keys }),
    'open: a one-value store': () => createHolderOnRecords(conn.oldPort(), { rowKey }, { keys }),
    'open: a call is missing': () => createHolderOnRecords(three, { rowKey }, { keys }),
    'open: no options': () => createHolderOnRecords(records, undefined, { keys }),
    'open: no row key': () => createHolderOnRecords(records, {}, { keys }),
    'open: no ports': () => createHolderOnRecords(records, { rowKey }),
    'open: no keys': () => createHolderOnRecords(records, { rowKey }, {}),
    'open: a store beside it': () => createHolderOnRecords(records, { rowKey }, { keys, store: conn.oldPort() }),
    'move: a call is missing': () => moveToRecords(three, { rowKey }),
    'move: no options': () => moveToRecords(records),
    'move: onProgress is no function': () => moveToRecords(records, { rowKey, onProgress: true }),
    'clear: a call is missing': () => clearMoveToRecords(three, clear),
    'clear: no options': () => clearMoveToRecords(records),
    'clear: without the statement': () => clearMoveToRecords(records, { expectedMovingVersion: 'r1' }),
  }
  const extractable = await hmacKey(new Uint8Array(32).fill(1), { extractable: true })
  wrong['open: an extractable row key'] = () => createHolderOnRecords(records, { rowKey: extractable }, { keys })
  wrong['move: an extractable row key'] = () => moveToRecords(records, { rowKey: extractable })
  const ends = {}
  for (const [name, call] of Object.entries(wrong)) ends[name] = await call().then(() => 'accepted', (e) => e.constructor.name)
  assert.deepEqual(Object.entries(ends).filter(([, end]) => end !== 'TypeError'), [])
  assert.deepEqual(asked, [])
})
