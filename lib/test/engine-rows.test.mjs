// The engine on the rows TEST format (src/engine-rows.ts), opened only through the test factories of
// `./testing` (src/rows-testing.ts). Each case logs the record store calls of the engine's own connection as
// they enter the adapter, beside the engine's own steps (`check`, announcements, a gated act's POST, close):
// the scenarios of engine-store-calls.test.mjs on rows, the review's sequences through the real queue
// (an `unknown` and a second writer, a conflict after it, a read failing while settling, a repeat of a human
// act), closing at every wait before the commit, refusals before any mutation, a damaged stock that locks the
// engine (also where the caller swallows the error), capacity, the public entrances, and the parse counts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine } from '../dist/engine.js'
import { createHolder, seedKeys, InfraError, CODEC, StateCodecError } from '../dist/index.js'
import { decodeState } from '../dist/internal.js'
import { InMemoryStore, createRowsEngine, createRowsHolder, rowsStock, scriptedEntropy, emptyState } from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { ROWS_LOCK, chunkKey, chunksOf, headOf } from '../dist/rows-format.js'
import { chunkRows, rewrite } from './rows-fixture.mjs'
import { noteModule, side, stateOf } from './pair-fixture.mjs'

const T = { timeout: 120_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-20T10:00:00Z')

/** the writer mark an engine draws from `ent(n)` */
const mark = (n) => Buffer.alloc(16, n).toString('hex')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const attempt = (n, i) => `a/${mark(n)}.${i}`

const revision = (state) => String(BigInt(state.profile.revision) + 1n)
const mod = (hooks = {}) => ({
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      async prepare () { const h = hooks.prepare; hooks.prepare = undefined; if (h) await h() },
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { ...state.profile.body, note: input.text }, revision: revision(state) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
    'o.latch': { human: true, apply: (state) => ({ ok: false, code: 'gate-expired', latch: { ...state } }) },
    /** non-human: a note of the same length, so only the chunk that holds it changes */
    'o.touch': { human: false, apply: (state, _p, input) => ({ state: { ...state, profile: { body: { ...state.profile.body, note: input.text }, revision: state.profile.revision } } }) },
    /** a profile body padded to `size` bytes after the note */
    'o.pad': { human: true, apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.note, zpad: 'x'.repeat(input.size) }, revision: revision(state) } } }) },
  },
})

const openings = new WeakMap()
/** An engine over rows. Its markers (check, announce, post, close) go into the stock's call log under its opening. */
async function setup (o = {}) {
  const stock = o.stock ?? rowsStock()
  const n = (openings.get(stock) ?? 0) + 1
  openings.set(stock, n)
  const hooks = o.hooks ?? {}
  const mark = (op) => stock.calls.push({ opening: n, op })
  const { engine } = await createRowsEngine({ keys, entropy: o.entropy ?? ent(n), ...(o.crypto ? { crypto: o.crypto } : {}) }, [mod(hooks)], {
    check: () => { mark('check'); o.check?.() },
    ...(o.gate ? { gate: o.gate(mark) } : {}),
  }, { stock, ...(o.predecessorEnded ? { predecessorEnded: true } : {}) })
  const announced = []
  engine.subscribe((c) => { announced.push(c); mark(`announce ${c.commitSeq}`) })
  return { stock, engine, n, hooks, announced, mark }
}

const fmt = (c) => (c.op === 'get' ? `get ${c.keys.join(' ')}` : c.op === 'commit' ? `commit ${c.kind}` : c.op)
/** The calls and markers of opening `n` while `fn` runs. */
async function during (stock, n, fn) {
  const from = stock.calls.length
  await fn()
  return stock.calls.slice(from).filter((c) => c.opening === n).map(fmt)
}
const lastCommit = (stock, n) => stock.calls.filter((c) => c.opening === n && c.op === 'commit').at(-1)

/** Head, token and every row of a stock, read through a raw connection of its own. */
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
  return { kind: top.kind, version: top.version, head: top.head ?? null, progress: top.progress ?? null, state: jcs(top.state ?? null), rows: jcs(rows) }
}

const listed = async (stock) => { const top = await stock.connect().readHead(); return JSON.parse(top.head).attempts }
const rowOf = async (stock, key) => (await stock.connect().get([key])).rows.length === 1
const code = (c) => (e) => e instanceof InfraError && e.code === c
/** what a fresh engine on the same stock decodes */
const fresh = async (stock) => { const { engine } = await setup({ stock, entropy: ent(99) }); return jcs((await engine.snapshot()).state) }

// ── the oracle's scenarios on rows ──────────────────────────────────────

test('rows: opening an empty stock — one readHead and one create with the empty state, its first attempt and the lock; the old port reads the lock, which decodeState and an engine over the old port refuse', T, async () => {
  const { stock, engine } = await setup()
  assert.deepEqual(stock.calls.map(fmt), ['readHead', 'commit create'])
  const c = stock.calls[1]
  assert.deepEqual([c.put, c.add, c.del], [[chunkKey(1, 0)], [attempt(1, 0)], []])
  assert.deepEqual(await listed(stock), [`${mark(1)}.0`])
  assert.equal((await engine.snapshot()).state.commitSeq, '0')
  const raw = stock.connect()
  const old = raw.oldPort()
  const snap = await old.read()
  assert.equal(snap.state, ROWS_LOCK)
  assert.throws(() => decodeState(snap.state), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  const before = await everything(raw)
  await assert.rejects(createEngine({ store: old, keys }, []), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.deepEqual(await everything(raw), before, 'an engine over the old port neither initialises nor writes over the lock')
  assert.equal(stock.commitsBegun, 1)
})

test('rows: reopening the created stock — readHead and the chunks, no commit; a view twice reads the head only the second time', T, async () => {
  const { stock, engine } = await setup()
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  const commits = stock.commitsBegun
  const b = await setup({ stock })
  assert.deepEqual(stock.calls.filter((c) => c.opening === b.n).map(fmt), ['readHead', 'scan'])
  assert.equal(stock.commitsBegun, commits, 'reopening writes nothing')
  assert.deepEqual(await during(stock, b.n, () => b.engine.snapshot()), ['readHead'], 'the opening hands its state over: the first view reads the head only')
  assert.deepEqual(await during(stock, b.n, () => b.engine.snapshot()), ['readHead'])
  assert.equal((await b.engine.snapshot()).state.profile.body.note, 'a')
})

test('rows: an ordinary act — readHead under the cached token, check, the fresh attempt checked, one write: only the changed chunk, the attempt row added, the previous own attempt removed; the next view reads the head only', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.act('o.pad', { note: 'a', size: 600_000 }, T0, { actId: 'p1' })
  assert.equal(lastCommit(stock, n).put.length, 4, 'the padded state: four chunks')
  await engine.snapshot()
  assert.deepEqual(await during(stock, n, () => engine.act('o.touch', { text: 'b' }, T0)), ['readHead', 'check', `get ${attempt(n, 2)}`, 'commit write', 'announce 2'])
  const c = lastCommit(stock, n)
  assert.deepEqual([c.put, c.add, c.del], [[chunkKey(1, 0)], [attempt(n, 2)], [attempt(n, 1)]], 'one of four chunks; the attempt of the act before goes')
  assert.deepEqual(await listed(stock), [`${mark(n)}.2`])
  assert.equal(await rowOf(stock, attempt(n, 1)), false)
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
  assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
})

test('rows: an act that only grows the stock and one that shrinks it — chunks put and the surplus deleted', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.act('o.pad', { note: 'a', size: 600_000 }, T0, { actId: 'p1' })
  await engine.act('o.pad', { note: 'a', size: 100 }, T0, { actId: 'p2' })
  const c = lastCommit(stock, n)
  assert.deepEqual(c.del.filter((k) => k.startsWith('s/')), [chunkKey(1, 1), chunkKey(1, 2), chunkKey(1, 3)])
  assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
})

test('rows: a latch write — readHead, check, the attempt, one write, an empty announcement; the next view reads the head only', T, async () => {
  const { stock, engine, n, announced } = await setup()
  await engine.snapshot()
  assert.deepEqual(await during(stock, n, () => engine.act('o.latch', null, T0, { actId: 'l1' })), ['readHead', 'check', `get ${attempt(n, 1)}`, 'commit write', 'announce 1'])
  assert.deepEqual(announced, [{ commitSeq: '1', events: [] }])
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
})

test('rows: a conflict from a second connection — the retry reads anew, checks and commits under a new attempt id; nothing of the first attempt exists', T, async () => {
  const stock = rowsStock()
  const a = await setup({ stock })
  const b = await setup({ stock })
  await a.engine.snapshot()
  a.hooks.prepare = async () => { await b.engine.act('o.note', { text: 'between' }, T0, { actId: 'b1' }) }
  const log = await during(stock, a.n, () => a.engine.act('o.note', { text: 'mine' }, T0, { actId: 'a1' }))
  assert.deepEqual(log, ['readHead', 'check', `get ${attempt(a.n, 1)}`, 'commit write', 'readHead', 'scan', 'check', `get ${attempt(a.n, 2)}`, 'commit write', 'announce 2'])
  assert.equal(await rowOf(stock, attempt(a.n, 1)), false, 'the first attempt left no row')
  assert.deepEqual((await listed(stock)).sort(), [`${mark(a.n)}.2`, `${mark(b.n)}.0`].sort(), 'B\'s attempt is carried by A')
  assert.equal((await a.engine.snapshot()).state.profile.body.note, 'mine')
  assert.equal(await fresh(stock), jcs((await a.engine.snapshot()).state))
})

for (const written of [true, false]) {
  test(`rows: a commit of unknown outcome, ${written ? 'written' : 'not written'} — the next view settles by the head and the attempt row, ${written ? 'announces once' : 'announces nothing'}; the state is a fresh engine's`, T, async () => {
    const { stock, engine, n, announced } = await setup()
    await engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    const log = await during(stock, n, () => engine.snapshot())
    if (written) assert.deepEqual(log, ['readHead', `get ${attempt(n, 1)}`, 'announce 1', 'readHead', 'scan'])
    else assert.deepEqual(log, ['readHead', `get ${attempt(n, 1)}`, 'readHead', 'scan'])
    assert.deepEqual(announced.map((c) => [c.commitSeq, c.events.length]), written ? [['1', 1]] : [])
    assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
    assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
    // the next own write removes the settled attempt where it landed
    await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })
    // written: the landed attempt (its write already removed the create's); not written: the create's
    assert.deepEqual(lastCommit(stock, n).del, written ? [attempt(n, 1)] : [attempt(n, 0)])
    assert.deepEqual(await listed(stock), [`${mark(n)}.2`])
    assert.equal(announced.length, written ? 2 : 1)
  })
}

test('rows: a read that fails while settling — the waiting act fails with store-read before it runs, the attempt stays open; the next call settles and announces once', T, async () => {
  const { stock, engine, n, announced } = await setup()
  await engine.snapshot()
  stock.connect().fail({ end: 'unknown', written: true })
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
  stock.connect().failRead()
  let err
  assert.deepEqual(await during(stock, n, () => engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' }).catch((e) => { err = e })), ['readHead'])
  assert.ok(err instanceof InfraError && err.code === 'store-read', 'the waiting act did not run')
  assert.deepEqual(announced, [])
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead', `get ${attempt(n, 1)}`, 'announce 1', 'readHead', 'scan'])
  assert.equal((await engine.snapshot()).state.profile.body.note, 'a')
  assert.equal(announced.length, 1)
})

// ── closing before the commit ───────────────────────────────────────────

/** A gate whose POST is logged; `onPost` may close. */
const gateOf = (posts) => (mark) => ({
  defs: {
    'g.send': {
      apply: (state, _p, input) => ({
        state: { ...state, profile: { body: { note: input.note }, revision: revision(state) } },
        post: { url: 'https://dienst.example/antwort', body: 'b', maxBytes: 8, holds: () => true },
      }),
    },
  },
  transport: { post () { posts.push(1); mark('post'); return Promise.resolve({ status: 200, type: 'application/json', text: '{}' }) } },
  now: () => T0,
})

test('rows: a gated act closed in check — readHead, check, no commit, no POST', T, async () => {
  const posts = []
  let closing = false
  let engine
  const s = await setup({ gate: gateOf(posts), check: () => { if (closing) void engine.close() } })
  engine = s.engine
  assert.equal((await engine.gated('g.send', { note: 'a' }, null, 'k1')).sent.state, 'started')
  closing = true
  const commits = s.stock.commitsBegun
  let err
  // the preparation still reads (the fresh attempt); the gate's question before the commit ends the run
  assert.deepEqual(await during(s.stock, s.n, () => engine.gated('g.send', { note: 'b' }, null, 'k2').catch((e) => { err = e })), ['readHead', 'check', `get ${attempt(s.n, 2)}`])
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(s.stock.commitsBegun, commits)
  assert.equal(posts.length, 1)
})

test('rows: a gated act closed in a microtask queued by check — the close comes during the preparation\'s wait, so the run ends closed before the commit: no commit, no POST', T, async () => {
  const posts = []
  let closing = false
  let engine
  const s = await setup({ gate: gateOf(posts), check: () => { if (closing) queueMicrotask(() => { s.mark('close'); void engine.close() }) } })
  engine = s.engine
  await engine.snapshot()
  closing = true
  const commits = s.stock.commitsBegun
  let err
  const log = await during(s.stock, s.n, () => engine.gated('g.send', { note: 'b' }, null, 'k1').catch((e) => { err = e }))
  assert.deepEqual(log.filter((x) => !x.startsWith('get')), ['readHead', 'check', 'close'])
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(s.stock.commitsBegun, commits, 'no commit began')
  assert.deepEqual(posts, [])
})

/** WebCrypto whose digest of a text that starts like a state may close the engine first. */
function closingCrypto (onDigest) {
  const real = globalThis.crypto
  const subtle = new Proxy(real.subtle, {
    get (t, k) {
      if (k === 'digest') return async (alg, data) => { onDigest(data); return t.digest(alg, data) }
      const v = t[k]
      return typeof v === 'function' ? v.bind(t) : v
    },
  })
  return { subtle, getRandomValues: real.getRandomValues.bind(real), randomUUID: real.randomUUID.bind(real) }
}

test('rows: a gated act closed while the head\'s digest is computed — the run ends closed, no commit, no POST', T, async () => {
  const posts = []
  let armed = false
  let engine
  const crypto = closingCrypto((data) => {
    // the digest of the state's canonical text (the head), not of an act's input
    if (armed && new TextDecoder().decode(data.slice(0, 9)) === '{"acts":{') { armed = false; void engine.close() }
  })
  const s = await setup({ gate: gateOf(posts), crypto, check: () => { armed = true } })
  engine = s.engine
  await engine.snapshot()
  const commits = s.stock.commitsBegun
  let err
  const log = await during(s.stock, s.n, () => engine.gated('g.send', { note: 'b' }, null, 'k1').catch((e) => { err = e }))
  assert.equal(armed, false, 'the digest ran')
  assert.deepEqual(log, ['readHead', 'check', `get ${attempt(s.n, 1)}`], 'the read of the attempt after the digest, no commit')
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(s.stock.commitsBegun, commits)
  assert.deepEqual(posts, [])
})

test('rows: a gated act closed while the fresh attempt is checked against the store — the run ends closed, no commit, no POST', T, async () => {
  const posts = []
  const stock = rowsStock()
  const conn = stock.connect()
  let armed = false
  let hold
  // the barrier is set in check, so it holds the first read after it: the get of the fresh attempt
  const s = await setup({ stock, gate: gateOf(posts), check: () => { if (armed) { armed = false; hold = conn.hold('read') } } })
  await s.engine.snapshot()
  const commits = stock.commitsBegun
  armed = true
  let err
  const p = s.engine.gated('g.send', { note: 'b' }, null, 'k1').catch((e) => { err = e })
  while (hold === undefined) await new Promise((r) => setTimeout(r, 1))
  await hold.reached
  void s.engine.close()
  hold.release()
  await p
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(stock.commitsBegun, commits, 'no commit began')
  assert.deepEqual(posts, [])
  assert.deepEqual(stockTail(stock, s.n), ['readHead', 'check', `get ${attempt(s.n, 1)}`])
})
const stockTail = (stock, n) => { const all = stock.calls.filter((c) => c.opening === n).map(fmt); const i = all.lastIndexOf('readHead'); return all.slice(i) }

test('rows: a gated act closed while its commit runs — the commit stands, no POST', T, async () => {
  const posts = []
  const s = await setup({ gate: gateOf(posts) })
  await s.engine.snapshot()
  const conn = s.stock.connect()
  const hold = conn.hold('commit')
  const commits = s.stock.commitsBegun
  const p = s.engine.gated('g.send', { note: 'b' }, null, 'k1')
  await hold.reached
  void s.engine.close()
  hold.release()
  const out = await p
  assert.equal(out.ok, true)
  assert.deepEqual(out.sent, { state: 'not-sent', why: 'closed' })
  assert.equal(s.stock.commitsBegun, commits + 1, 'one commit began and stands')
  assert.equal((await s.stock.state()).profile.body.note, 'b')
  assert.deepEqual(posts, [])
})

test('rows: the opening\'s draw of the writer mark happens before the engine exists — an entropy port that throws there leaves the stock untouched', T, async () => {
  const stock = rowsStock()
  const throwing = { bytes () { throw new Error('no entropy') }, id () { throw new Error('no entropy') } }
  await assert.rejects(createRowsEngine({ keys, entropy: throwing }, [mod()], {}, { stock }), /no entropy/)
  assert.deepEqual(stock.calls, [])
  assert.equal(await stock.state(), null)
})

// ── the review's sequences through the real queue ───────────────────────

test('rows (review 5): A\'s commit is `unknown` but written; B on a second connection commits before A\'s next call and carries A\'s attempt; A settles it as landed and announces once', T, async () => {
  const stock = rowsStock()
  const a = await setup({ stock })
  const b = await setup({ stock })
  await a.engine.snapshot()
  stock.connect().fail({ end: 'unknown', written: true })
  await assert.rejects(a.engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
  await b.engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'b1' })
  assert.ok((await listed(stock)).includes(`${mark(a.n)}.1`), 'B never dropped A\'s id')
  assert.equal(await rowOf(stock, attempt(a.n, 1)), true)
  await a.engine.snapshot()
  assert.deepEqual(a.announced.map((c) => c.commitSeq), ['1'], 'announced once, with its own commitSeq')
  await a.engine.snapshot()
  await a.engine.act('o.note', { text: 'c' }, T0 + 2, { actId: 'a2' })
  assert.deepEqual(a.announced.map((c) => c.commitSeq), ['1', '3'])
  assert.ok(!(await listed(stock)).includes(`${mark(a.n)}.1`), 'A removed its settled attempt with its own write')
  assert.ok((await listed(stock)).includes(`${mark(b.n)}.0`), 'and carried B\'s')
})

for (const written of [true, false]) {
  test(`rows (review 5): an \`unknown\` ${written ? 'written' : 'not written'}, then the next act conflicts with a second writer — settled first, the act retries under a fresh id`, T, async () => {
    const stock = rowsStock()
    const a = await setup({ stock })
    const b = await setup({ stock })
    await a.engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(a.engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    a.hooks.prepare = async () => { await b.engine.act('o.note', { text: 'between' }, T0 + 1, { actId: 'b1' }) }
    const r = await a.engine.act('o.note', { text: 'c' }, T0 + 2, { actId: 'a2' })
    assert.equal(r.ok, true)
    assert.deepEqual(a.announced.map((c) => c.commitSeq), written ? ['1', '3'] : ['2'])
    assert.equal(await rowOf(stock, attempt(a.n, 2)), false, 'the conflicting attempt left nothing')
    assert.equal(await fresh(stock), jcs((await a.engine.snapshot()).state))
  })
}

for (const written of [true, false]) {
  test(`rows (review 6): two acts by the same human act id around an \`unknown\` ${written ? 'written' : 'not written'} — ${written ? 'the repeat answers from the journal and announces nothing again' : 'the repeat runs the act once'}`, T, async () => {
    const { stock, engine, announced } = await setup()
    await engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    const again = await engine.act('o.note', { text: 'a' }, T0 + 5, { actId: 'a1' })
    assert.equal(again.ok, true)
    assert.equal(announced.length, 1, 'once: the late announcement of the landed commit, or the act run anew')
    assert.deepEqual(again.events, announced[0].events)
    assert.equal((await engine.snapshot()).state.commitSeq, '1')
    assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
  })
}

test('rows: a listener that throws, rejects or starts a view while a landed commit is announced — announced exactly once', T, async () => {
  const { stock, engine } = await setup()
  await engine.snapshot()
  const seen = []
  engine.subscribe((c) => { seen.push(['throw', c.commitSeq]); throw new Error('listener') })
  engine.subscribe(async (c) => { seen.push(['reject', c.commitSeq]); throw new Error('listener') })
  engine.subscribe((c) => { seen.push(['view', c.commitSeq]); void engine.snapshot() })
  stock.connect().fail({ end: 'unknown', written: true })
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
  await engine.snapshot()
  await engine.snapshot()
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(seen, [['throw', '1'], ['reject', '1'], ['view', '1']])
})

// ── refusals before any mutation ────────────────────────────────────────

/** A padded real state of three chunks on a fresh stock. */
async function seeded (size = 500_000) {
  const stock = rowsStock()
  const s = emptyState(CODEC)
  s.profile = { body: { zpad: 'x'.repeat(size) }, revision: '1' }
  s.commitSeq = '7'
  await stock.seed(s)
  const text = jcs(decodeState(s))
  return { stock, text, chunks: chunksOf(text), head: await headOf(text, CODEC, '7', []) }
}

const refusedUnchanged = async (stock, check) => {
  const raw = stock.connect()
  const before = await everything(raw)
  const commits = stock.commitsBegun
  await assert.rejects(createRowsEngine({ keys, entropy: ent(1) }, [mod()], {}, { stock }), check)
  assert.deepEqual(await everything(raw), before, 'token and rows unchanged')
  assert.equal(stock.commitsBegun, commits, 'no commit began')
}

test('rows: a legacy stock, a moving stock, a head of another format, of another mode, a malformed head — refused before any mutation', T, async () => {
  const legacy = rowsStock()
  assert.equal((await legacy.connect().oldPort().commit(null, emptyState(CODEC))).ok, true)
  await refusedUnchanged(legacy, (e) => code('store-read')(e) && /legacy/.test(e.message))
  const moving = rowsStock()
  const raw = moving.connect()
  await raw.oldPort().commit(null, emptyState(CODEC))
  assert.equal((await raw.commit((await raw.readHead()).version, { kind: 'stage', progress: 'p', put: [{ key: chunkKey(1, 0), value: '{}' }] })).ok, true)
  await refusedUnchanged(moving, (e) => code('store-read')(e) && /moving/.test(e.message))
  for (const [over, why] of [[{ format: 'test-chunks-2' }, /unknown format/], [{ mode: 'split' }, /unknown mode/], [{ chunks: -1 }, /malformed/]]) {
    const { stock, head } = await seeded()
    await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(head), ...over }) })
    await refusedUnchanged(stock, (e) => code('store-read')(e) && why.test(e.message))
  }
})

test('rows: every kind of damage a raw commit can make, and damage of the store itself — refused before any mutation as store-damaged', T, async () => {
  const hex = async (t) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))).toString('hex')
  const head = (sd, over) => jcs({ ...JSON.parse(sd.head), ...over })
  const cases = [
    ['a missing chunk in the middle', (b) => rewrite(b, { del: [chunkKey(1, 1)] })],
    ['a missing last chunk', (b) => rewrite(b, { del: [chunkKey(1, 2)] })],
    ['an extra chunk beyond the count', (b) => rewrite(b, { put: [{ key: chunkKey(1, 3), value: 'x' }] })],
    ['the same text under shifted keys', (b, sd) => rewrite(b, { del: [chunkKey(1, 0)], put: chunkRows(sd.chunks, 1) })],
    ['two chunks swapped', (b, sd) => rewrite(b, { put: [{ key: chunkKey(1, 0), value: sd.chunks[1] }, { key: chunkKey(1, 1), value: sd.chunks[0] }] })],
    ['a wrong digest', (b, sd) => rewrite(b, { head: head(sd, { digest: 'f'.repeat(64) }) })],
    ['a count one too small', (b, sd) => rewrite(b, { head: head(sd, { chunks: 2 }) })],
    ['a head whose commitSeq differs', (b, sd) => rewrite(b, { head: head(sd, { commitSeq: '8' }) })],
    ['a head whose codec differs', (b, sd) => rewrite(b, { head: head(sd, { codec: CODEC - 1 }) })],
    ['an empty chunk', (b) => rewrite(b, { put: [{ key: chunkKey(1, 1), value: '' }] })],
    ['content not in canonical form', async (b, sd) => { const t = sd.text + '\n'; return rewrite(b, { head: head(sd, { digest: await hex(t), chunks: chunksOf(t).length }), put: chunkRows(chunksOf(t)) }) }],
    ['the store: a head without the lock', (_b, _sd, stock) => stock.connect().damage('drop-lock')],
    ['the store: the lock without a head', (_b, _sd, stock) => stock.connect().damage('drop-head')],
  ]
  for (const [label, spoil] of cases) {
    const sd = await seeded()
    await spoil(sd.stock.connect(), sd, sd.stock)
    const raw = sd.stock.connect()
    const damagedStore = label.startsWith('the store')
    const before = damagedStore ? null : await everything(raw)
    const commits = sd.stock.commitsBegun
    await assert.rejects(createRowsEngine({ keys, entropy: ent(1) }, [mod()], {}, { stock: sd.stock }), (e) => code('store-damaged')(e), label)
    if (!damagedStore) assert.deepEqual(await everything(raw), before, `${label}: unchanged`)
    assert.equal(sd.stock.commitsBegun, commits, `${label}: no commit began`)
  }
  // the control: the seeded stock itself opens
  const ok = await seeded()
  await createRowsEngine({ keys, entropy: ent(1) }, [mod()], {}, { stock: ok.stock })
})

test('rows: a stock of the format whose state does not decode is refused as the codec refuses it, before any mutation', T, async () => {
  const { stock } = await seeded()
  const t = jcs({ codec: CODEC + 1, commitSeq: '7' })
  await rewrite(stock.connect(), { head: await headOf(t, CODEC + 1, '7', []), put: chunkRows(chunksOf(t)), del: [chunkKey(1, 1), chunkKey(1, 2)] })
  await refusedUnchanged(stock, (e) => e instanceof StateCodecError && e.code === 'codec-newer')
})

// ── damage found later locks the engine ─────────────────────────────────

test('rows: a second opening under the writer mark of the first — its fresh attempt is listed already: store-damaged, the engine locks, nothing is committed (review 393)', T, async () => {
  const first = await setup({ entropy: ent(1) })
  // the same entropy again: the same writer mark, so the same first attempt id, which the head lists
  const { stock, engine } = await setup({ stock: first.stock, entropy: ent(1) })
  assert.deepEqual(await listed(stock), [`${mark(1)}.0`])
  const before = await everything(stock.connect())
  const commits = stock.commitsBegun
  const from = stock.calls.length
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('store-damaged'))
  // found in the list the opening holds: the act's own read (the head only: the opening handed its state over)
  // and its check; nothing is asked of the store for the attempt, and there is no commit
  assert.deepEqual(stock.calls.slice(from).map(fmt), ['readHead', 'check'])
  // not a slip that the next id gets past: every later call rejects
  for (const call of [() => engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'a2' }), () => engine.snapshot(), () => engine.tick(T0 + 2)]) {
    await assert.rejects(call(), code('store-damaged'))
  }
  assert.equal(stock.commitsBegun, commits)
  assert.deepEqual(await everything(stock.connect()), before)
})

test('rows: damage found between two acts (a raw commit of a second connection) — the engine locks: every later call rejects store-damaged, nothing more is written', T, async () => {
  const { stock, engine } = await setup()
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  const raw = stock.connect()
  const top = await raw.readHead()
  await rewrite(raw, { head: jcs({ ...JSON.parse(top.head), digest: 'f'.repeat(64) }) })
  const commits = stock.commitsBegun
  // a view queued behind the act that finds the damage: it rejects without asking the store anything
  const from = stock.calls.length
  const [act, queued] = await Promise.allSettled([engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'a2' }), engine.snapshot()])
  assert.ok(code('store-damaged')(act.reason) && code('store-damaged')(queued.reason))
  assert.deepEqual(stock.calls.slice(from).map(fmt), ['readHead', 'scan'], 'the act\'s load alone')
  // repaired meanwhile: the lock holds all the same, it is the engine's, not the stock's
  await rewrite(raw, { head: top.head })
  for (const call of [() => engine.snapshot(), () => engine.act('o.note', { text: 'c' }, T0 + 2, { actId: 'a3' }), () => engine.tick(T0 + 3), () => engine.resume(T0 + 3), () => engine.replay('a1', T0 + 3), () => engine.pendingTransport(T0 + 3)]) {
    await assert.rejects(call(), code('store-damaged'))
  }
  assert.equal(stock.commitsBegun, commits + 1, 'only the repair')
})

test('rows: damage found where the caller swallows the error (the answered mark after a duplicate\'s hand-over) — the hand-over stands, the engine is locked for every later call', T, async () => {
  const A = await side(0x07, 0x03)
  const B = await side(0x09, 0x05)
  const storeA = new InMemoryStore()
  await storeA.commit(null, stateOf(A, B))
  const holderA = await createHolder({ store: storeA, keys: A.keys }, { modules: [noteModule()] })
  const stock = rowsStock()
  await stock.seed(stateOf(B, A))
  const { holder: holderB } = await createRowsHolder({ keys: B.keys }, { modules: [noteModule()] }, { stock })
  const out = (await holderA.act('note.send', {}, T0)).outbound[0]
  const ack = (await holderB.receive(out.envelope, T0 + 1)).outbound[0]
  await holderB.report({ digest: ack.digest, status: 'accepted' }, T0 + 2)
  await holderB.receive(out.envelope, T0 + 3)
  await holderB.resume(T0 + 3)
  const [due] = (await holderB.pendingTransport(T0 + 3)).entries
  assert.deepEqual([due.digest, due.resend], [ack.digest, 1])
  const raw = stock.connect()
  const top = await raw.readHead()
  const bad = jcs({ ...JSON.parse(top.head), digest: 'f'.repeat(64) })
  let started = 0
  // the start of the hand-over damages the stock (its commit queued before the engine's next read): the answered
  // mark that follows finds the damage, and its caller swallows the error
  const handed = await holderB.handOver(due, T0 + 4, () => { started++; void raw.commit(top.version, { kind: 'write', head: bad }); return true })
  assert.equal(handed, true, 'the hand-over has begun and stays begun')
  assert.equal(started, 1)
  for (const call of [() => holderB.contacts(), () => holderB.resume(T0 + 5), () => holderB.pendingTransport(T0 + 5), () => holderB.tick(T0 + 5)]) {
    await assert.rejects(call(), code('store-damaged'))
  }
  await assert.rejects(holderB.handOver(due, T0 + 5, () => true), code('store-damaged'))
})

// ── capacity ───────────────────────────────────────────────────────────

test('rows: a state grown past 4 MiB — store-capacity before the store is called, nothing left behind; a smaller act goes through after it', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.snapshot()
  const before = await everything(stock.connect())
  let err
  const log = await during(stock, n, () => engine.act('o.pad', { note: 'a', size: 4 * 1024 * 1024 + 1 }, T0, { actId: 'p1' }).catch((e) => { err = e }))
  assert.ok(err instanceof InfraError && err.code === 'store-capacity', String(err))
  assert.deepEqual(log, ['readHead', 'check'], 'no store call after check')
  assert.deepEqual(await everything(stock.connect()), before)
  // just under: 21 chunks of 192 KiB fit
  const r = await engine.act('o.pad', { note: 'a', size: 3 * 1024 * 1024 }, T0, { actId: 'p2' })
  assert.equal(r.ok, true)
  assert.equal((await stock.state()).profile.body.zpad.length, 3 * 1024 * 1024)
})

// ── the public entrances ───────────────────────────────────────────────

test('rows: createHolder and createEngine refuse a record store — `records` alone, beside `store`, and neither; the test factories refuse a store and stocks they did not make', T, async () => {
  const { InMemoryRecordStore } = await import('../dist/testing.js')
  const records = new InMemoryRecordStore()
  for (const make of [(p) => createHolder(p), (p) => createEngine(p, [])]) {
    await assert.rejects(make({ records, keys }), TypeError)
    await assert.rejects(make({ records, store: new InMemoryStore(), keys }), TypeError)
    await assert.rejects(make({ keys }), TypeError)
    await assert.rejects(make({ records: undefined, store: new InMemoryStore(), keys }), TypeError, 'a records member at all')
  }
  assert.equal(records.commitsBegun, 0)
  await assert.rejects(createRowsHolder({ keys, store: new InMemoryStore() }), TypeError)
  await assert.rejects(createRowsEngine({ keys, records }, []), TypeError)
  await assert.rejects(createRowsEngine({ keys }, [], {}, { stock: { connect: () => records, calls: [] } }), TypeError, 'a look-alike handle')
  await assert.rejects(createRowsEngine({ keys }, [], {}, { stock: records }), TypeError, 'a record store as the stock')
})

// ── parse counts ───────────────────────────────────────────────────────

/** Full parses of a holder state and of a rows head (JSON.parse whose result is one) while `fn` runs. */
const countingParses = async (fn) => {
  const parse = JSON.parse
  const n = { state: 0, head: 0 }
  JSON.parse = function (...args) {
    const r = parse.apply(this, args)
    if (r !== null && typeof r === 'object' && Object.hasOwn(r, 'codec') && Object.hasOwn(r, 'commitSeq') && Object.hasOwn(r, 'acts')) n.state++
    if (r !== null && typeof r === 'object' && Object.hasOwn(r, 'format') && Object.hasOwn(r, 'attempts')) n.head++
    return r
  }
  try { await fn() } finally { JSON.parse = parse }
  return n
}

test('rows: parse counts per commit — an ordinary act, a latch write, a view on the cache, a conflict and its retry, a load of a new token', T, async () => {
  const stock = rowsStock()
  const a = await setup({ stock })
  const b = await setup({ stock })
  await a.engine.snapshot()
  const counts = {
    act: await countingParses(() => a.engine.act('o.note', { text: 'a' }, T0, { actId: 'p1' })),
    view: await countingParses(() => a.engine.snapshot()),
    latch: await countingParses(() => a.engine.act('o.latch', null, T0, { actId: 'p2' })),
  }
  a.hooks.prepare = async () => { await b.engine.act('o.note', { text: 'between' }, T0, { actId: 'b1' }) }
  // b's act is counted with it: run it alone first to subtract
  const bAlone = await countingParses(() => b.engine.act('o.note', { text: 'b2' }, T0, { actId: 'b2' }))
  const conflict = await countingParses(() => a.engine.act('o.note', { text: 'c' }, T0, { actId: 'p3' }))
  counts.conflict = { state: conflict.state - bAlone.state, head: conflict.head - bAlone.head }
  await b.engine.act('o.note', { text: 'd' }, T0, { actId: 'b3' })
  counts.load = await countingParses(() => a.engine.snapshot())
  assert.deepEqual(counts, {
    act: { state: 1, head: 3 },
    view: { state: 0, head: 1 },
    latch: { state: 1, head: 3 },
    // the first attempt's encoding, the load of the new token (the format's own parse and the decode), the
    // second attempt's encoding; heads: per attempt the read, the head built and its check
    conflict: { state: 4, head: 6 },
    // the format's parse to check codec and commitSeq against the head, and decodeState's
    load: { state: 2, head: 1 },
  })
})
