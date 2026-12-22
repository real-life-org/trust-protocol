// The engine's calls into its store, in number and order: every `read`, every access of a snapshot's `state`
// (a store may form it on access, ports.ts) and every `commit`, beside the engine's own steps that lie between
// them (the `check` hook, announcements, a gated act's POST). Each case pins the whole sequence of one
// operation: opening an empty, a stored and a contended store, the first views after each, an ordinary act, a latch write,
// a commit that conflicts and retries, a commit that throws after and before writing with the view that
// settles it, a read failing while it settles, and a gated act closed between `check` and the commit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine } from '../dist/engine.js'
import { seedKeys, InfraError, CODEC } from '../dist/index.js'
import { scriptedEntropy, emptyState } from '../dist/testing.js'

const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-20T10:00:00Z')

/** A store that writes down each call: `read`, `state` (an access of a snapshot's state getter), `commit`. */
function loggingStore () {
  let state = null, version = null, n = 0
  const log = []
  const store = {
    log,
    /** how the next commits end: 'ok' (default), 'conflict' (another writer wrote first), 'throw-landed', 'throw-lost' */
    plan: [],
    /** how the next reads end: 'ok' (default) or 'throw' */
    reads: [],
    peek: () => state,
    /** put a state there, as an earlier opening left it */
    seed (s) { state = structuredClone(s); version = `s${++n}` },
    async read () {
      log.push('read')
      if ((store.reads.shift() ?? 'ok') === 'throw') throw new Error('the store could not be read')
      const s = state, v = version
      return { get state () { log.push('state'); return structuredClone(s) }, version: v }
    },
    async commit (v, next) {
      log.push('commit')
      const how = store.plan.shift() ?? 'ok'
      if (how === 'conflict') {
        // another writer, first: the stored state moves on under a new token
        state = state === null ? emptyState(CODEC) : { ...structuredClone(state), lastWhen: state.lastWhen + 1 }
        version = `x${++n}`
      }
      if (v !== version) return { ok: false, reason: 'conflict' }
      if (how === 'throw-lost') throw new Error('the store failed before it wrote')
      state = structuredClone(next); version = `m${++n}`
      if (how === 'throw-landed') throw new Error('the store failed after it wrote')
      return { ok: true, version }
    },
  }
  return store
}

const module = {
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.text }, revision: String(BigInt(state.profile.revision) + 1n) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
    'o.latch': { human: true, apply: (state) => ({ ok: false, code: 'gate-expired', latch: { ...state } }) },
  },
}

/** An engine over a logging store; `check` and every announcement are written into the same log. */
async function setup (o = {}) {
  const store = o.store ?? loggingStore()
  const engine = await createEngine({ store, keys, entropy: scriptedEntropy({}) }, [module], {
    check: () => { store.log.push('check'); o.check?.() },
    ...(o.gate ? { gate: o.gate } : {}),
  })
  engine.subscribe((c) => { store.log.push(`announce ${c.commitSeq}`) })
  return { store, engine }
}

/** The log of what `fn` does, the log emptied before. */
const during = async (store, fn) => {
  store.log.length = 0
  await fn()
  return [...store.log]
}

const stored = () => { const s = emptyState(CODEC); s.lastWhen = T0 - 1000; return s }

test('opening an empty store: one read, its state looked at once, one commit of the empty state', async () => {
  const store = loggingStore()
  await setup({ store })
  assert.deepEqual(store.log, ['read', 'state', 'commit'])
  assert.equal(store.peek().commitSeq, '0')
})

test('opening a stored state: one read, its state looked at once, no commit', async () => {
  const store = loggingStore()
  store.seed(stored())
  await setup({ store })
  assert.deepEqual(store.log, ['read', 'state'])
})

test('opening an empty store that another writer initialises first: the lost CAS, one more read, the winner decoded', async () => {
  const store = loggingStore()
  store.plan.push('conflict')
  await setup({ store })
  assert.deepEqual(store.log, ['read', 'state', 'commit', 'read', 'state'])
})

test('a view after an opening on a stored state: the opening decoded it, so every view takes the cache by its token and never touches the state', async () => {
  const store = loggingStore()
  store.seed(stored())
  const { engine } = await setup({ store })
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'], 'the opening handed its decoded state over')
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a view after an opening that created the stock: the first decodes what was created, the second takes the cache', async () => {
  const { store, engine } = await setup()
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read', 'state', 'state'], 'its own create is not handed over')
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a view after an opening that lost its create to another writer: the opening decoded the winner, the view takes the cache', async () => {
  const store = loggingStore()
  store.plan.push('conflict')
  const { engine } = await setup({ store })
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('the stored state moves between the opening and the first view: the view decodes the new token', async () => {
  const store = loggingStore()
  store.seed(stored())
  const { engine } = await setup({ store })
  const moved = stored(); moved.lastWhen = T0 - 1
  store.seed(moved)
  store.log.length = 0
  const snap = await engine.snapshot()
  assert.deepEqual(store.log, ['read', 'state', 'state'])
  assert.equal(snap.state.lastWhen, T0 - 1)
})

test('an ordinary act: one read under the cached token, check, one commit, the announcement; the next view takes the cache', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  assert.deepEqual(await during(store, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })), ['read', 'check', 'commit', 'announce 1'])
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a latch write: one read, check, one commit, an empty announcement; the next view takes the cache', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  assert.deepEqual(await during(store, () => engine.act('o.latch', null, T0, { actId: 'l1' })), ['read', 'check', 'commit', 'announce 1'])
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('an act whose commit conflicts once: read, check, commit, read and decode of the new token, check, commit', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  store.plan.push('conflict')
  assert.deepEqual(await during(store, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })),
    ['read', 'check', 'commit', 'read', 'state', 'state', 'check', 'commit', 'announce 1'])
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a commit that throws after writing: the next view reads and decodes the new token, announces once, then reads from the cache', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  store.plan.push('throw-landed')
  let err
  assert.deepEqual(await during(store, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }).catch((e) => { err = e })), ['read', 'check', 'commit'])
  assert.ok(err instanceof InfraError && err.code === 'unknown-commit-outcome')
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read', 'state', 'state', 'announce 1', 'read'])
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a commit that throws before writing: the next view settles from the cached state, announces nothing', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  store.plan.push('throw-lost')
  let err
  assert.deepEqual(await during(store, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }).catch((e) => { err = e })), ['read', 'check', 'commit'])
  assert.ok(err instanceof InfraError && err.code === 'unknown-commit-outcome')
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read', 'read'])
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read'])
})

test('a read that fails while settling: the waiting call fails with store-read before it runs, the commit stays unsettled, the next call settles it', async () => {
  const { store, engine } = await setup()
  await engine.snapshot()
  store.plan.push('throw-landed')
  await assert.rejects(engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }), (e) => e instanceof InfraError && e.code === 'unknown-commit-outcome')
  store.reads.push('throw')
  let err
  assert.deepEqual(await during(store, () => engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' }).catch((e) => { err = e })), ['read'])
  assert.ok(err instanceof InfraError && err.code === 'store-read', 'the waiting act did not run')
  assert.deepEqual(await during(store, () => engine.snapshot()), ['read', 'state', 'state', 'announce 1', 'read'])
  assert.equal(store.peek().profile.body.note, 'a')
})

test('a gated act closed between check and the commit: one read, check, no commit, no POST', async () => {
  const store = loggingStore()
  let engine, closing = false
  const gate = {
    defs: {
      'g.send': {
        apply: (state, _p, input) => ({
          state: { ...state, profile: { body: { note: input.note }, revision: String(BigInt(state.profile.revision) + 1n) } },
          post: { url: 'https://dienst.example/antwort', body: 'b', maxBytes: 8, holds: () => true },
        }),
      },
    },
    transport: { post () { store.log.push('post'); return Promise.resolve({ status: 200, type: 'application/json', text: '{}' }) } },
    now: () => T0,
  }
  ;({ engine } = await setup({ store, gate, check: () => { if (closing) void engine.close() } }))
  await engine.snapshot()
  assert.deepEqual(await during(store, async () => { assert.equal((await engine.gated('g.send', { note: 'a' }, null, 'k1')).sent.state, 'started') }),
    ['read', 'check', 'commit', 'post', 'announce 1'])
  closing = true
  let err
  assert.deepEqual(await during(store, () => engine.gated('g.send', { note: 'b' }, null, 'k2').catch((e) => { err = e })), ['read', 'check'])
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.equal(store.peek().profile.body.note, 'a')
})

test('a gated act closed in a microtask queued by check: the commit has begun before it runs, so it stands, and no POST follows', async () => {
  // nothing may wait between check, the gate's question and the store's commit: a wait there would let the
  // close come first, and the commit would never begin
  const store = loggingStore()
  let engine, closing = false
  const gate = {
    defs: { 'g.send': { apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.note }, revision: String(BigInt(state.profile.revision) + 1n) } }, post: { url: 'https://dienst.example/antwort', body: 'b', maxBytes: 8, holds: () => true } }) } },
    transport: { post () { store.log.push('post'); return Promise.resolve({ status: 200, type: 'application/json', text: '{}' }) } },
    now: () => T0,
  }
  ;({ engine } = await setup({ store, gate, check: () => { if (closing) queueMicrotask(() => { store.log.push('close'); void engine.close() }) } }))
  await engine.snapshot()
  closing = true
  let out
  const log = await during(store, async () => { out = await engine.gated('g.send', { note: 'b' }, null, 'k1').catch((e) => e) })
  assert.deepEqual(log, ['read', 'check', 'commit', 'close', 'announce 1'])
  assert.equal(store.peek().profile.body.note, 'b', 'the commit stands')
  assert.equal(out.ok, true)
  assert.deepEqual(out.sent, { state: 'not-sent', why: 'closed' })
})
