// The engine on the logical rows TEST format (src/engine-logical.ts, src/rows-logical.ts), opened only through the
// test factories of `./testing` (src/rows-logical-testing.ts). As engine-rows.test.mjs does for the rows test
// format: the record store calls of each operation in number and order beside the engine's own steps (`check`,
// announcements, a gated act's POST); the seam's calls (`admit`, `prepareWrite`, the snapshot) and that one snapshot
// serves the engine and the next diff; the rows each act writes; damage of every kind refused before any mutation
// and locking the engine later; capacity refused before the store is called; the admission's refusals as today's;
// the refusal of a stock of another codec, by one rule; and `logicalStockFrom`. Row keys and envelopes:
// engine-logical-keys.test.mjs, rows-key.test.mjs. What the root of the rows finds: engine-logical-root.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createEngine, createEngineOn } from '../dist/engine.js'
import { seedKeys, InfraError, CODEC, RECORD_LIMITS, StateCodecError } from '../dist/index.js'
import { decodeState } from '../dist/internal.js'
import { InMemoryRecordStore, InMemoryStore, createLogicalEngine, createLogicalHolder, logicalStock, logicalStockFrom, rowsStock, scriptedEntropy, emptyState } from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { encodeKeeping } from '../dist/codec.js'
import { Whole } from '../dist/engine-persistence.js'
import { admitLogical, logicalRows } from '../dist/engine-logical.js'
import { STOCK_PAGE_BYTES, STOCK_PAGE_ROWS, logicalCreate, logicalHeadOf, writeLogicalStock } from '../dist/rows-logical.js'
import { RowKeys } from '../dist/rows-key.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { cut } from '../dist/rows-cut.js'
import { ROWS_LOCK } from '../dist/rows-format.js'
import { rewrite } from './rows-fixture.mjs'
import { modelRoot } from './rows-tree-model.mjs'
import { LOAD, checkOf, envelope, key, keyOf, record, rewriteRooted, under } from './rows-logical-fixture.mjs'

const T = { timeout: 120_000 }
const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-21T10:00:00Z')
const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc'
const OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'
/** a task type in the form before Delivery 0.84 */
const EARLIER_TYPE = 'https://real-life.org/trust-tasks/profile/0.1'

/** the writer mark an engine draws from `ent(n)` */
const mark = (n) => Buffer.alloc(16, n).toString('hex')
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const attempt = (n, i) => `a/${mark(n)}.${i}`
const stockKeys = () => new RowKeys(under, crypto.subtle)
const PROFILE = { tag: 'profile', key: [] }
const fragments = (n) => Array.from({ length: n }, (_, i) => keyOf({ path: PROFILE, frag: { i, n } })).sort()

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
    /** a profile body padded to `size` bytes after the note: one row, in fragments above 192 KiB */
    'o.pad': { human: true, apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.note, zpad: 'x'.repeat(input.size) }, revision: revision(state) } } }) },
    /** `n` pair nonces under keys of `width` characters: one row each */
    'o.nonces': {
      human: true,
      apply: (state, _p, input) => {
        const pairNonces = { ...state.register.pairNonces }
        for (let i = 0; i < input.n; i++) pairNonces[String(i).padStart(input.width ?? 8, 'k')] = 'n' + i
        return { state: { ...state, register: { ...state.register, pairNonces } } }
      },
    },
    'o.earlier': {
      human: true,
      apply: (state, _p, input) => ({
        state,
        outbound: [{ digest: 'u' + input.id, envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: input.id }, type: EARLIER_TYPE, threadId: input.id, recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA } }],
      }),
    },
  },
})

const openings = new WeakMap()
/** An engine over the logical format. Its markers (check, announce, post) go into the stock's call log. */
async function setup (o = {}) {
  const stock = o.stock ?? logicalStock()
  const n = (openings.get(stock) ?? 0) + 1
  openings.set(stock, n)
  const hooks = o.hooks ?? {}
  const m = (op) => stock.calls.push({ opening: n, op })
  const { engine } = await createLogicalEngine({ keys, entropy: o.entropy ?? ent(n) }, [mod(hooks)], {
    check: () => { m('check'); o.check?.() },
    ...(o.gate ? { gate: o.gate(m) } : {}),
  }, { ...under, stock, ...(o.predecessorEnded ? { predecessorEnded: true } : {}) })
  const announced = []
  engine.subscribe((c) => { announced.push(c); m(`announce ${c.commitSeq}`) })
  return { stock, engine, n, hooks, announced, mark: m }
}

const fmt = (c) => (c.op === 'get' ? `get ${c.keys.join(' ')}` : c.op === 'commit' ? `commit ${c.kind}` : c.op)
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
  return { kind: top.kind, version: top.version, head: top.head ?? null, rows: jcs(rows) }
}

const headOf = async (stock) => JSON.parse((await stock.connect().readHead()).head)
const rowOf = async (stock, k) => (await stock.connect().get([k])).rows.length === 1
const code = (c) => (e) => e instanceof InfraError && e.code === c
/** what a fresh engine on the same stock reads */
const fresh = async (stock) => { const { engine } = await setup({ stock, entropy: ent(99) }); return jcs((await engine.snapshot()).state) }

// ── the oracle's scenarios ─────────────────────────────────────────────

test('logical: opening an empty stock — one readHead and one create with every row of the empty state, its first attempt and the lock; the old port reads the lock and refuses it', T, async () => {
  const { stock, engine } = await setup()
  assert.deepEqual(stock.calls.map(fmt), ['readHead', 'commit create'])
  const c = stock.calls[1]
  const empty = encodeKeeping(emptyState(CODEC)).decoded()
  assert.deepEqual([...c.put].sort(), cut(empty).map((r) => keyOf(r)).sort())
  assert.deepEqual([c.add, c.del], [[attempt(1, 0)], []])
  assert.deepEqual(await headOf(stock), { attempts: [`${mark(1)}.0`], codec: CODEC, commitSeq: '0', families: { a: { version: 1 }, r: { root: modelRoot(cut(empty).map((r) => ({ key: keyOf(r), id: `${mark(1)}.0` }))), version: 2 } }, format: 'test-logical-4', keyCheck: checkOf() })
  assert.equal((await engine.snapshot()).state.commitSeq, '0')
  const raw = stock.connect()
  const snap = await raw.oldPort().read()
  assert.equal(snap.state, ROWS_LOCK)
  const before = await everything(raw)
  await assert.rejects(createEngine({ store: raw.oldPort(), keys }, []), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.deepEqual(await everything(raw), before)
  assert.equal(stock.commitsBegun, 1)
})

test('logical: reopening — readHead and the rows, no commit; a view twice reads the head only the second time', T, async () => {
  const { stock, engine } = await setup()
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  const commits = stock.commitsBegun
  const b = await setup({ stock })
  assert.deepEqual(stock.calls.filter((c) => c.opening === b.n).map(fmt), LOAD)
  assert.equal(stock.commitsBegun, commits)
  assert.deepEqual(await during(stock, b.n, () => b.engine.snapshot()), ['readHead'], 'the opening hands its state over: the first view reads the head only')
  assert.deepEqual(await during(stock, b.n, () => b.engine.snapshot()), ['readHead'])
  assert.equal((await b.engine.snapshot()).state.profile.body.note, 'a')
})

test('logical: an ordinary act — readHead under the cached token, check, the fresh attempt checked, one write of the changed rows only: the journal entry, commitSeq, lastWhen, the profile; the journal\'s marker and the previous attempt deleted', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.snapshot()
  assert.deepEqual(await during(stock, n, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })), ['readHead', 'check', `get ${attempt(n, 1)}`, 'commit write', 'announce 1'])
  const c = lastCommit(stock, n)
  assert.deepEqual([[...c.put].sort(), c.add, c.del], [[key('commitSeq'), key('lastWhen'), key('profile')].sort(), [key('acts', 'a1'), attempt(n, 1)], [key('acts'), attempt(n, 0)]], 'the rows that stand put, the new row added')
  assert.deepEqual((await headOf(stock)).attempts, [`${mark(n)}.1`])
  assert.equal(await rowOf(stock, attempt(n, 0)), false)
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
  // the second act: the journal entry of its own, nothing of the first
  await engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'a2' })
  const d = lastCommit(stock, n)
  assert.deepEqual([[...d.put].sort(), d.add, d.del], [[key('commitSeq'), key('lastWhen'), key('profile')].sort(), [key('acts', 'a2'), attempt(n, 2)], [attempt(n, 1)]])
  assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
})

test('logical: a row above 192 KiB is written as fragments, and a shrink deletes the fragments it no longer has', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.act('o.pad', { note: 'a', size: 600_000 }, T0, { actId: 'p1' })
  assert.deepEqual(lastCommit(stock, n).add.filter((k) => ![key('acts', 'p1'), attempt(n, 1)].includes(k)).sort(), fragments(4))
  assert.deepEqual(lastCommit(stock, n).put, [key('commitSeq'), key('lastWhen')])
  assert.ok(lastCommit(stock, n).del.includes(key('profile')), 'the plain row goes')
  await engine.act('o.pad', { note: 'a', size: 100 }, T0, { actId: 'p2' })
  const c = lastCommit(stock, n)
  assert.ok(c.add.includes(key('profile')))
  assert.deepEqual(c.del.filter((k) => k.startsWith('r/')).sort(), fragments(4))
  assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
})

test('logical: a latch write — readHead, check, the attempt, one write of commitSeq and lastWhen, an empty announcement', T, async () => {
  const { stock, engine, n, announced } = await setup()
  await engine.snapshot()
  assert.deepEqual(await during(stock, n, () => engine.act('o.latch', null, T0, { actId: 'l1' })), ['readHead', 'check', `get ${attempt(n, 1)}`, 'commit write', 'announce 1'])
  assert.deepEqual(lastCommit(stock, n).put, [key('commitSeq'), key('lastWhen')])
  assert.deepEqual(announced, [{ commitSeq: '1', events: [] }])
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
})

test('logical: a conflict from a second connection — the retry reads anew, checks and commits under a new attempt id; nothing of the first attempt exists', T, async () => {
  const stock = logicalStock()
  const a = await setup({ stock })
  const b = await setup({ stock })
  await a.engine.snapshot()
  a.hooks.prepare = async () => { await b.engine.act('o.note', { text: 'between' }, T0, { actId: 'b1' }) }
  const log = await during(stock, a.n, () => a.engine.act('o.note', { text: 'mine' }, T0, { actId: 'a1' }))
  assert.deepEqual(log, ['readHead', 'check', `get ${attempt(a.n, 1)}`, 'commit write', ...LOAD, 'check', `get ${attempt(a.n, 2)}`, 'commit write', 'announce 2'])
  assert.equal(await rowOf(stock, attempt(a.n, 1)), false)
  assert.deepEqual((await headOf(stock)).attempts.sort(), [`${mark(a.n)}.2`, `${mark(b.n)}.0`].sort(), 'B\'s attempt is carried by A')
  assert.equal(await fresh(stock), jcs((await a.engine.snapshot()).state))
})

for (const written of [true, false]) {
  test(`logical: a commit of unknown outcome, ${written ? 'written' : 'not written'} — the next view settles by the head and the attempt row, ${written ? 'landed: announces once' : 'absent: announces nothing'}`, T, async () => {
    const { stock, engine, n, announced } = await setup()
    await engine.snapshot()
    stock.connect().fail({ end: 'unknown', written })
    await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('unknown-commit-outcome'))
    const log = await during(stock, n, () => engine.snapshot())
    assert.deepEqual(log, written ? ['readHead', `get ${attempt(n, 1)}`, 'announce 1', ...LOAD] : ['readHead', `get ${attempt(n, 1)}`, ...LOAD])
    assert.deepEqual(announced.map((c) => c.commitSeq), written ? ['1'] : [])
    assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
    assert.equal(await fresh(stock), jcs((await engine.snapshot()).state))
    await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })
    assert.deepEqual(lastCommit(stock, n).del.filter((k) => k.startsWith('a/')), written ? [attempt(n, 1)] : [attempt(n, 0)])
    assert.deepEqual((await headOf(stock)).attempts, [`${mark(n)}.2`])
  })
}

test('logical: a commit the store confirms as not written — store-commit, nothing to settle, the next view reads the head only', T, async () => {
  const { stock, engine, n, announced } = await setup()
  await engine.snapshot()
  const before = await everything(stock.connect())
  stock.connect().fail({ end: 'failed' })
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), code('store-commit'))
  assert.deepEqual(await everything(stock.connect()), before)
  assert.deepEqual(await during(stock, n, () => engine.snapshot()), ['readHead'])
  assert.deepEqual(announced, [])
})

test('logical: a gated act closed in check — readHead, check, the attempt checked, no commit, no POST', T, async () => {
  const posts = []
  let closing = false
  let engine
  const gate = (m) => ({
    defs: { 'g.send': { apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.note }, revision: revision(state) } }, post: { url: 'https://dienst.example/antwort', body: 'b', maxBytes: 8, holds: () => true } }) } },
    transport: { post () { posts.push(1); m('post'); return Promise.resolve({ status: 200, type: 'application/json', text: '{}' }) } },
    now: () => T0,
  })
  const s = await setup({ gate, check: () => { if (closing) void engine.close() } })
  engine = s.engine
  assert.equal((await engine.gated('g.send', { note: 'a' }, null, 'k1')).sent.state, 'started')
  closing = true
  const commits = s.stock.commitsBegun
  let err
  assert.deepEqual(await during(s.stock, s.n, () => engine.gated('g.send', { note: 'b' }, null, 'k2').catch((e) => { err = e })), ['readHead', 'check', `get ${attempt(s.n, 2)}`])
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(s.stock.commitsBegun, commits)
  assert.equal(posts.length, 1)
})

// ── the seam: admit, prepare, snapshot; one snapshot for the engine and the next diff ─────

/** logicalRows over `records`, each seam call written into `log`; every candidate and what each admit received kept */
function seamLogged (records, log, seen) {
  return (ctx) => {
    const p = logicalRows(records, under)(ctx)
    return {
      open: () => p.open(),
      settle: (u, read) => p.settle(u, read),
      async read (known) {
        const got = await p.read(known)
        if (got.hit) return got
        return { hit: false, version: got.version, admitted: () => { log.push('admitted'); const s = got.admitted(); seen.admitted.push(s); return s } }
      },
      admit (before, next) {
        log.push('admit')
        seen.before.push(before)
        const c = p.admit(before, next)
        seen.candidates.push(c)
        return c
      },
      prepareWrite (version, candidate) { log.push('prepare'); return p.prepareWrite(version, candidate) },
    }
  }
}

test('logical: the seam — admit before check, prepare, the commit; the `before` of every next admit is the very snapshot the last candidate returned, or the tree a load admitted', T, async () => {
  const records = new InMemoryRecordStore()
  const log = []
  const seen = { before: [], candidates: [], admitted: [] }
  const engine = await createEngineOn(seamLogged(records, log, seen), { keys, entropy: ent(1) }, [mod()], { check: () => log.push('check') })
  engine.subscribe((c) => log.push(`announce ${c.commitSeq}`))
  await engine.snapshot()
  log.length = 0
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  assert.deepEqual(log, ['admit', 'check', 'prepare', 'announce 1'])
  await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })
  await engine.act('o.latch', null, T0, { actId: 'l1' })
  await engine.tick(T0 + 1000)
  assert.equal(seen.before[0], seen.admitted[0], 'the first act starts from the tree the load admitted')
  for (let i = 1; i < seen.before.length; i++) assert.equal(seen.before[i], seen.candidates[i - 1].snapshot(), `admit ${i}: the last candidate's snapshot itself`)
  assert.ok(seen.before.length >= 4)
  // a foreign commit: the next act starts from the tree the load of the new token admitted
  const other = await createEngineOn(logicalRows(records.connect(), under), { keys, entropy: ent(2) }, [mod()])
  await other.act('o.note', { text: 'c' }, T0, { actId: 'c1' })
  const k = seen.admitted.length
  await engine.act('o.note', { text: 'd' }, T0, { actId: 'a3' })
  assert.equal(seen.admitted.length, k + 1)
  assert.equal(seen.before.at(-1), seen.admitted.at(-1))
})

// ── admission ──────────────────────────────────────────────────────────

/** what a call threw, as its class, code and message (or 'ok') */
const thrown = (fn) => { try { fn(); return 'ok' } catch (e) { return `${e.name} ${e.code} ${e.message}` } }

test('logical: the admission refuses every invalid next state as today\'s formats do — the same error class, code, path and message', T, () => {
  const before = Object.freeze(encodeKeeping(emptyState(CODEC)).decoded())
  const b = JSON.parse(jcs(before))
  const cases = {
    'a member the cut does not know at the root': { ...b, extra: 1 },
    'a member the cut does not know in a wrapper': { ...b, messages: { ...b.messages, extra: {} } },
    'a required member missing': (() => { const { lastWhen: _, ...rest } = b; return rest })(),
    'a record that is an array': { ...b, contacts: [] },
    'an array that is a record': { ...b, messages: { ...b.messages, ready: {} } },
    'undefined in an entry': { ...b, profile: { body: { note: undefined }, revision: '1' } },
    'a non-finite number': { ...b, lastWhen: Infinity },
    'a contact whose id is not its key': { ...b, contacts: { c1: { id: 'c2' } } },
    'a shape error inside a changed entry': { ...b, profile: { body: {}, revision: 7 } },
    'a wrong commitSeq form': { ...b, commitSeq: '01' },
    'an outbox item of the wrong shape': { ...b, outbox: { d1: { type: 'x' } } },
    // the cut refuses these two on its own (rows-cut.ts `owned`); jcs refuses them as not-json today
    'a list with a member beside its elements': { ...b, messages: { ...b.messages, ready: Object.assign([], { extra: 1 }) } },
    'a value nested too deep': (() => { let d = 'x'; for (let i = 0; i < 20000; i++) d = [d]; return { ...b, profile: { body: { d }, revision: '1' } } })(),
    // an earlier Type URI: refused by both before the write (codec.ts encodeKeeping, admitCanonical)
    'an outbox item with an earlier Type URI': { ...b, outbox: { ud1: { type: EARLIER_TYPE, threadId: 'd1', recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: 'd1' }, attempt: 1, history: [{ status: 'submitted', at: 1, attempt: 1 }], nextAttemptAt: 2 } } },
  }
  for (const [label, next] of Object.entries(cases)) {
    const today = thrown(() => new Whole(next))
    assert.notEqual(today, 'ok', `${label}: today refuses it`)
    assert.equal(thrown(() => admitLogical(before, next)), today, label)
  }
  // and a valid state is admitted by both
  const ok = { ...b, profile: { body: { note: 'x' }, revision: '1' } }
  assert.equal(thrown(() => new Whole(ok)), 'ok')
  assert.equal(thrown(() => admitLogical(before, ok)), 'ok')
})

test('logical: an earlier Type URI is refused at admit, before check and before anything is written (the refusal decodeState makes); the engine goes on', T, async () => {
  const { stock, engine, n } = await setup()
  await engine.snapshot()
  const before = await everything(stock.connect())
  let err
  assert.deepEqual(await during(stock, n, () => engine.act('o.earlier', { id: 'd1' }, T0, { actId: 'e1' }).catch((e) => { err = e })), ['readHead'])
  assert.ok(err instanceof StateCodecError && err.code === 'codec-type-uri', String(err))
  assert.equal(err.path, '$.outbox.ud1.type')
  assert.deepEqual(await everything(stock.connect()), before, 'nothing stored')
  assert.equal((await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })).ok, true)
  assert.equal((await engine.snapshot()).state.outbox.ud1, undefined)
})

// ── capacity ───────────────────────────────────────────────────────────

const capacityCases = [
  ['a state grown past the bytes of a commit in one row (its fragments)', { cmd: 'o.pad', input: { note: 'a', size: RECORD_LIMITS.commitBytes + 1 } }, /bytes in/],
  ['an act that writes more rows than a commit has', { cmd: 'o.nonces', input: { n: RECORD_LIMITS.commitRows + 1 } }, /rows is over/],
  ['an entry whose path leaves no room for its text', { cmd: 'o.nonces', input: { n: 1, width: 65536 } }, /over what its envelope carries/],
]
for (const [label, act, why] of capacityCases) {
  test(`logical: capacity — ${label}: store-capacity before the store is called, the stock unchanged, the engine goes on`, T, async () => {
    const { stock, engine, n } = await setup()
    await engine.snapshot()
    const before = await everything(stock.connect()), commits = stock.commitsBegun
    let err
    const log = await during(stock, n, () => engine.act(act.cmd, act.input, T0, { actId: 'x1' }).catch((e) => { err = e }))
    assert.ok(err instanceof InfraError && err.code === 'store-capacity' && why.test(err.message), String(err))
    assert.deepEqual(log, ['readHead', 'check'], 'no store call after check')
    assert.equal(stock.commitsBegun, commits)
    assert.deepEqual(await everything(stock.connect()), before)
    assert.equal((await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })).ok, true)
  })
}

/** the rows of a logged commit as the port counts them, its head with them */
const rowsIn = (c) => 1 + c.put.length + c.add.length + c.del.length
/** a cold load of the stock gives the engine's state (never compared by a report: the texts are large) */
const loadsEqual = async (stock, engine, label) => assert.ok(await fresh(stock) === jcs((await engine.snapshot()).state), label)

test('logical: an act of 2,001 small rows and one of 5 MiB are each one commit, and load back equal', T, async () => {
  for (const [label, cmd, input] of [['2,001 rows', 'o.nonces', { n: 2001 }], ['5 MiB', 'o.pad', { note: 'a', size: 5 * 1024 * 1024 }]]) {
    const { stock, engine, n } = await setup()
    const commits = stock.commitsBegun
    assert.equal((await engine.act(cmd, input, T0, { actId: 'x1' })).ok, true, label)
    assert.equal(stock.commitsBegun, commits + 1, label)
    const c = lastCommit(stock, n)
    assert.ok(cmd === 'o.nonces' ? c.add.length === 2001 + 2 : c.bytes > 5 * 1024 * 1024, label)
    await loadsEqual(stock, engine, label)
  }
})

test('logical: at the limits — an act of exactly RECORD_LIMITS.commitRows rows is written, one row more is refused before the store is called and the engine goes on; an act just under RECORD_LIMITS.commitBytes is written', T, async () => {
  const probe = await setup()
  await probe.engine.act('o.nonces', { n: 1 }, T0, { actId: 'x1' })
  const most = RECORD_LIMITS.commitRows - rowsIn(lastCommit(probe.stock, probe.n)) + 1
  const { stock, engine, n } = await setup()
  const commits = stock.commitsBegun
  let err
  const log = await during(stock, n, () => engine.act('o.nonces', { n: most + 1 }, T0, { actId: 'x1' }).catch((e) => { err = e }))
  assert.ok(err instanceof InfraError && err.code === 'store-capacity' && err.message.includes(` in ${RECORD_LIMITS.commitRows + 1} rows `), String(err))
  assert.deepEqual([log.filter((op) => op !== 'check' && op !== 'readHead' && op !== 'scan'), stock.commitsBegun], [[], commits], 'only the read of the state before')
  assert.equal((await engine.act('o.nonces', { n: most }, T0, { actId: 'x1' })).ok, true)
  assert.equal(rowsIn(lastCommit(stock, n)), RECORD_LIMITS.commitRows)
  await loadsEqual(stock, engine, 'rows')
  const large = await setup()
  assert.equal((await large.engine.act('o.pad', { note: 'a', size: RECORD_LIMITS.commitBytes - 256 * 1024 }, T0, { actId: 'x1' })).ok, true)
  const { bytes } = lastCommit(large.stock, large.n)
  assert.ok(bytes > RECORD_LIMITS.commitBytes - 256 * 1024 && bytes <= RECORD_LIMITS.commitBytes, `${bytes} bytes`)
  await loadsEqual(large.stock, large.engine, 'bytes')
})

test('logical: a create over what one commit carries is no request: null, one row or one MiB too many; one under it is made', T, async () => {
  const empty = encodeKeeping(emptyState(CODEC)).decoded()
  const withRows = (n) => encodeKeeping({ ...empty, register: { ...empty.register, pairNonces: Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, '1'])) } }).decoded()
  const rowsOf = (c) => recordCommitMeasure(null, c.change).rows
  const other = rowsOf(await logicalCreate(withRows(1), 'm.0', stockKeys())) - 1
  assert.equal(rowsOf(await logicalCreate(withRows(RECORD_LIMITS.commitRows - other), 'm.0', stockKeys())), RECORD_LIMITS.commitRows)
  assert.ok(await logicalCreate(withRows(RECORD_LIMITS.commitRows - other + 1), 'm.0', stockKeys()) === null)
  const wide = encodeKeeping({ ...empty, profile: { ...empty.profile, body: { zpad: 'x'.repeat(RECORD_LIMITS.commitBytes + 1024 * 1024) } } }).decoded()
  assert.ok(await logicalCreate(wide, 'm.0', stockKeys()) === null)
})

// ── damage ─────────────────────────────────────────────────────────────

/** a stock with a few contacts' worth of rows: the note, the journal, a map with entries */
async function seeded () {
  const { stock, engine } = await setup({ entropy: ent(50) })
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  await engine.act('o.nonces', { n: 3 }, T0, { actId: 'a2' })
  await engine.close()
  return { stock, top: await stock.connect().readHead() }
}

const ROOT_DIFFERS = /differ from the root/
const refusedUnchanged = async (stock, check, label) => {
  const raw = stock.connect()
  const before = await everything(raw)
  const commits = stock.commitsBegun
  await assert.rejects(createLogicalEngine({ keys, entropy: ent(1) }, [mod()], {}, { ...under, stock }), check, label)
  assert.deepEqual(await everything(raw), before, `${label}: unchanged`)
  assert.equal(stock.commitsBegun, commits, `${label}: no commit began`)
}

test('logical: every kind of damage a raw commit can make — refused before any mutation as store-damaged, never a wrong state', T, async () => {
  const nonce = key('register.pairNonces', 'kkkkkkk0')
  const cases = [
    ['a row replaced by text that is not canonical', { put: [record('register.pairNonces', ['kkkkkkk0'], '"n0" ')] }],
    ['a row whose text is no JSON', { put: [record('profile', [], '{"body":')] }],
    ['a row of an unknown tag', { put: [record('nope', [], '1')] }],
    ['a row under a key that is no derived one', { put: [{ key: 'r/AAAA', value: envelope({ path: { tag: 'effects', key: ['x'] } }, '1') }], del: [key('effects')] }],
    ['a second row of one path under another key', { put: [{ key: keyOf({ path: PROFILE }, { raw: new Uint8Array(32) }), value: envelope({ path: PROFILE }, jcs({ body: { note: 'a' }, revision: '1' })) }] }],
    ['a row whose value is no envelope', { put: [{ key: nonce, value: '"n0"' }] }],
    ['a marker beside entries (join refuses the contradiction)', { put: [record('register.pairNonces', [], '{}')] }],
    ['an entry whose id is not its key', { put: [record('acts', ['a1'], jcs({ actId: 'zz' }))] }],
    ['a required part without its row', { del: [key('lastWhen')] }],
    ['a commitSeq row that differs from the head', { put: [record('commitSeq', [], '"9"')] }],
    ['a fragment without its siblings', { del: [key('profile')], put: [{ key: keyOf({ path: PROFILE, frag: { i: 0, n: 2 } }), value: envelope({ path: PROFILE, frag: { i: 0, n: 2 } }, '{') }] }],
  ]
  for (const [label, w] of cases) {
    // as the raw commit leaves it, and with the root made right for its rows: what a load judges beside the tree
    for (const [write, by] of [[rewrite, 'as it is'], [rewriteRooted, 'its root right']]) {
      const { stock } = await seeded()
      await write(stock.connect(), w)
      await refusedUnchanged(stock, (e) => code('store-damaged')(e) && (write === rewrite || !ROOT_DIFFERS.test(e.message)), `${label}, ${by}`)
    }
  }
  // a present row, unchanged under its key, whose header names the same path in another spelling, or a path the
  // writer cannot encode (a lone surrogate): damage at the first opening, never a second text for one path
  const header = (text) => `${text}\n${jcs({ body: { note: 'a' }, revision: '1' })}`
  for (const [label, value] of [
    ['a byte order mark before the header', header('\ufeff[["profile"],"test.0"]')],
    ['an escaped lone surrogate as the path', header('[["\\ud800"],"test.0"]')],
    ['an escape where the encoding has none', header('[["\\u0070rofile"],"test.0"]')],
    ['white space inside the path', header('[[ "profile"],"test.0"]')],
  ]) {
    const { stock } = await seeded()
    await rewriteRooted(stock.connect(), { put: [{ key: key('profile'), value }] })
    await refusedUnchanged(stock, code('store-damaged'), label)
  }
  // the control: the same row in the one spelling
  const same = await seeded()
  await rewriteRooted(same.stock.connect(), { put: [{ key: key('profile'), value: header('[["profile"],"test.0"]') }] })
  await createLogicalEngine({ keys, entropy: ent(1) }, [mod()], {}, { ...under, stock: same.stock })
  for (const what of ['drop-lock', 'drop-head']) {
    const { stock } = await seeded()
    stock.connect().damage(what)
    await assert.rejects(createLogicalEngine({ keys, entropy: ent(1) }, [mod()], {}, { ...under, stock }), code('store-damaged'), what)
  }
  // the control: the seeded stock itself opens
  const ok = await seeded()
  await createLogicalEngine({ keys, entropy: ent(1) }, [mod()], {}, { ...under, stock: ok.stock })
})

test('logical: a legacy stock is refused as store-read, a codec row that differs from the head as damage — before any mutation (heads: engine-logical-heads.test.mjs)', T, async () => {
  const { stock } = await seeded()
  await rewriteRooted(stock.connect(), { put: [record('codec', [], String(CODEC - 1))] })
  await refusedUnchanged(stock, (e) => code('store-damaged')(e) && /differs from the head/.test(e.message), 'the codec row')
  const legacy = logicalStock()
  assert.equal((await legacy.connect().oldPort().commit(null, emptyState(CODEC))).ok, true)
  await refusedUnchanged(legacy, (e) => code('store-read')(e) && /legacy/.test(e.message), 'legacy')
})

test('logical: a newer codec whose rows this cut does not know — the codec\'s refusal (codec-newer), not damage', T, async () => {
  const { stock, top } = await seeded()
  await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), codec: CODEC + 1 }), put: [record('codec', [], String(CODEC + 1)), record('future.part', [], '{}')] })
  await refusedUnchanged(stock, (e) => e instanceof StateCodecError && e.code === 'codec-newer', 'newer codec with a new part')
  // under the current codec the same unknown row is damage
  const s2 = await seeded()
  await rewriteRooted(s2.stock.connect(), { put: [record('future.part', [], '{}')] })
  await refusedUnchanged(s2.stock, (e) => code('store-damaged')(e) && /do not join/.test(e.message), 'an unknown row under the current codec')
})

test('logical: damage found between two acts — the engine locks: every later call rejects store-damaged, nothing more is written', T, async () => {
  const { stock, engine } = await setup()
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  const raw = stock.connect()
  await rewriteRooted(raw, { put: [record('profile', [], '{ }')] })
  const commits = stock.commitsBegun
  await assert.rejects(engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'a2' }), code('store-damaged'))
  // repaired meanwhile: the lock is the engine's
  await rewriteRooted(raw, { put: [record('profile', [], jcs({ body: { note: 'a' }, revision: '1' }))] })
  for (const call of [() => engine.snapshot(), () => engine.act('o.note', { text: 'c' }, T0 + 2, { actId: 'a3' }), () => engine.tick(T0 + 3)]) {
    await assert.rejects(call(), code('store-damaged'))
  }
  assert.equal(stock.commitsBegun, commits + 1, 'only the repair')
})

// ── another codec: one rule, no migration ──────────────────────────────

/** a stock of the format whose head and codec row name `codec` (its rows otherwise those of the current codec) */
async function ofCodec (codec) {
  const { stock, top } = await seeded()
  await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), codec }), put: [record('codec', [], String(codec))] })
  return stock
}

test('logical: a stock of an older codec is refused at the opening as codec-unknown (no reader of an older cut), before any row is read; nothing written, the stock unchanged', T, async () => {
  for (const codec of [CODEC - 1, 15, 3]) {
    const stock = await ofCodec(codec)
    const from = stock.calls.length
    await refusedUnchanged(stock, (e) => e instanceof StateCodecError && e.code === 'codec-unknown' && /reads codec/.test(e.message), `codec ${codec}`)
    // the head alone: the rows of another codec are cut by another table and are never read
    assert.deepEqual(stock.calls.slice(from).map(fmt), ['readHead'], `codec ${codec}: the head only`)
  }
})

test('logical: another codec found by a later read is refused by the same rule — codec-unknown for an older one, codec-newer for a newer one; nothing is written, the engine is not locked as for damage', T, async () => {
  for (const [codec, want] of [[CODEC - 1, 'codec-unknown'], [CODEC + 1, 'codec-newer']]) {
    const { stock, engine } = await setup()
    await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
    const top = await stock.connect().readHead()
    await rewrite(stock.connect(), { head: jcs({ ...JSON.parse(top.head), codec }), put: [record('codec', [], String(codec))] })
    const commits = stock.commitsBegun
    await assert.rejects(engine.act('o.note', { text: 'b' }, T0 + 1, { actId: 'a2' }), (e) => e instanceof StateCodecError && e.code === want, `codec ${codec}`)
    assert.equal(stock.commitsBegun, commits)
    // put back: the engine reads again (a codec refusal does not lock it, damage would)
    await rewriteRooted(stock.connect(), { head: top.head, put: [record('codec', [], String(CODEC))] })
    assert.equal((await engine.act('o.note', { text: 'c' }, T0 + 2, { actId: 'a3' })).ok, true)
  }
})

test('logical: writing a stock of another codec is refused by the same rule, before anything is written (the state of an older codec cannot be cut with this table)', T, async () => {
  const text = readFileSync(new URL('./fixtures/state-v15.json', import.meta.url), 'utf8')
  const raw = JSON.parse(jcs(JSON.parse(text)))
  assert.equal(raw.codec, 15)
  const records = new InMemoryRecordStore()
  await assert.rejects(writeLogicalStock(records, raw, stockKeys(), ent(7)), (e) => e instanceof StateCodecError && e.code === 'codec-unknown')
  await assert.rejects(writeLogicalStock(records, { ...raw, codec: CODEC + 1 }, stockKeys(), ent(7)), (e) => e instanceof StateCodecError && e.code === 'codec-newer')
  assert.equal(records.commitsBegun, 0)
  assert.equal((await records.readHead()).kind, 'empty')
  // logicalStockFrom decodes first, as a load of the one value would: the same state migrated is written
  const stock = await logicalStockFrom(JSON.parse(text), under)
  assert.equal(jcs(await stock.state(under)), jcs(decodeState(text)))
})

// ── logicalStockFrom and writing a stock ───────────────────────────────

test('logicalStockFrom: a state decoded (an older codec migrated) and written in paged commits; the engine opens it and reads that state; an empty record store only', T, async () => {
  const text = readFileSync(new URL('./fixtures/state-v13.json', import.meta.url), 'utf8')
  const stock = await logicalStockFrom(JSON.parse(text), under)
  assert.equal(stock.commitsBegun, 1)
  const { engine } = await setup({ stock })
  assert.equal(jcs((await engine.snapshot()).state), jcs(decodeState(text)))
  // a large state: more rows than one page carries, though one commit would carry them
  const big = encodeKeeping(emptyState(CODEC)).decoded()
  const pairNonces = {}
  for (let i = 0; i < 4500; i++) pairNonces[`k${String(i).padStart(5, '0')}`] = 'n' + i
  const s = JSON.parse(jcs({ ...big, register: { ...big.register, pairNonces } }))
  const stock2 = await logicalStockFrom(s, under)
  assert.equal(stock2.commitsBegun, 3)
  assert.equal(jcs(await stock2.state(under)), jcs(s))
  // the same by bytes: nine MiB of profile
  const wide = JSON.parse(jcs({ ...big, profile: { ...big.profile, body: { zpad: 'x'.repeat(9 * 1024 * 1024) } } }))
  const inner = new InMemoryRecordStore(), sizes = []
  const seen = { readHead: () => inner.readHead(), get: (k, v) => inner.get(k, v), scan: (r, v) => inner.scan(r, v), commit (v, c) { sizes.push(recordCommitMeasure(v, c)); return inner.commit(v, c) } }
  assert.equal((await writeLogicalStock(seen, encodeKeeping(wide).decoded(), stockKeys(), ent(7))).commits, 3)
  assert.ok(sizes.every((m) => m.bytes <= STOCK_PAGE_BYTES && m.rows <= STOCK_PAGE_ROWS), sizes.map((m) => `${m.bytes} in ${m.rows}`).join(', '))
  // into a record store that is not empty: refused before anything is written
  const records = new InMemoryRecordStore()
  await writeLogicalStock(records, big, stockKeys(), ent(7))
  const commits = records.commitsBegun
  await assert.rejects(writeLogicalStock(records, big, stockKeys(), ent(7)), /empty record store only/)
  assert.equal(records.commitsBegun, commits)
  // a state the codec refuses is not written
  await assert.rejects(logicalStockFrom({ ...big, extra: 1 }, under), StateCodecError)
})

// ── keys and heads ─────────────────────────────────────────────────────

test('logical: the head is built and judged by one function', T, () => {
  const ROOT = modelRoot([])
  const { text, head } = logicalHeadOf(CODEC, '3', ['m.1'], ROOT, checkOf())
  assert.deepEqual(JSON.parse(text), { attempts: ['m.1'], codec: CODEC, commitSeq: '3', families: { a: { version: 1 }, r: { root: ROOT, version: 2 } }, format: 'test-logical-4', keyCheck: checkOf() })
  assert.equal(head.codec, CODEC)
  assert.equal(head.keyCheck, checkOf())
  for (const bad of ['', checkOf() + 'A', checkOf().slice(1), 7]) assert.throws(() => logicalHeadOf(CODEC, '3', [], ROOT, bad), TypeError)
  for (const bad of ['', ROOT + 'A', ROOT.slice(1), 7]) assert.throws(() => logicalHeadOf(CODEC, '3', [], bad, checkOf()), TypeError)
})

// ── the public entrances ───────────────────────────────────────────────

test('logical: the factories refuse a store, a record store, and stocks they did not make (a rows stock, a look-alike)', T, async () => {
  const records = new InMemoryRecordStore()
  await assert.rejects(createLogicalHolder({ keys, store: new InMemoryStore() }, {}, under), TypeError)
  await assert.rejects(createLogicalEngine({ keys, records }, [], {}, under), TypeError)
  await assert.rejects(createLogicalEngine({ keys }, [], {}, { ...under, stock: rowsStock() }), TypeError, 'a rows stock')
  await assert.rejects(createLogicalEngine({ keys }, [], {}, { ...under, stock: { connect: () => records, calls: [] } }), TypeError, 'a look-alike handle')
  assert.equal(records.commitsBegun, 0)
  const { holder } = await createLogicalHolder({ keys }, {}, under)
  assert.equal((await holder.contacts()).length, 0)
})

test('logical: the fresh attempt\'s row met by the commit (`exists`, behind a store that never showed it) — store-damaged, nothing settled, the engine locks', T, async () => {
  const root = new InMemoryRecordStore()
  const conn = root.connect()
  // a connection that never shows that row: neither the load nor the check before the write finds it, the commit does
  const seen = (got) => (got.ok ? { ...got, rows: got.rows.filter((r) => r.key !== attempt(1, 1)) } : got)
  const blind = {
    readHead: () => conn.readHead(),
    scan: async (r, v) => seen(await conn.scan(r, v)),
    commit: (v, c) => conn.commit(v, c),
    get: async (k, v) => seen(await conn.get(k, v)),
  }
  const engine = await createEngineOn(logicalRows(blind, under), { keys, entropy: ent(1) }, [mod()])
  await engine.snapshot()
  // the row of the next attempt, put there by a raw commit before the act
  const raw = root.connect()
  const top = await raw.readHead()
  assert.equal((await raw.commit(top.version, { kind: 'write', head: top.head, add: [{ key: attempt(1, 1), value: '' }] })).ok, true)
  const commits = root.commitsBegun
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), (e) => code('store-damaged')(e) && /met a row/.test(e.message))
  assert.equal(root.commitsBegun, commits + 1, 'the one commit that met the row')
  await assert.rejects(engine.snapshot(), code('store-damaged'))
  assert.equal(root.commitsBegun, commits + 1)
})

test('logical: over a record store the caller gives — writeLogicalStockFrom into an empty one (refused into one that is not), createLogicalHolderOn opens it and reads that state; ports that name a store are refused', T, async () => {
  const { writeLogicalStockFrom, createLogicalHolderOn } = await import('../dist/testing.js')
  const text = readFileSync(new URL('./fixtures/state-v13.json', import.meta.url), 'utf8')
  const records = new InMemoryRecordStore()
  const w = await writeLogicalStockFrom(records, JSON.parse(text), under)
  assert.equal(w.commits, 1)
  assert.equal(w.version, (await records.readHead()).version)
  const commits = records.commitsBegun
  await assert.rejects(writeLogicalStockFrom(records, JSON.parse(text), under), /empty record store only/)
  assert.equal(records.commitsBegun, commits)
  const holder = await createLogicalHolderOn(records.connect(), { keys }, {}, under)
  assert.equal(jcs((await holder.snapshot()).state), jcs(decodeState(text)))
  assert.equal(records.commitsBegun, commits, 'opening writes nothing')
  await assert.rejects(createLogicalHolderOn(records.connect(), { keys, store: new InMemoryStore() }, {}, under), TypeError)
  await assert.rejects(createLogicalHolderOn(records.connect(), { keys, records }, {}, under), TypeError)
})
