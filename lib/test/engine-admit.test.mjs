// The engine's calls into its persistence around a commit, in number and order: `admit` (the next state
// validated and made into the candidate snapshot), the `check` hook, `prepareWrite`, the store's `commit`, and
// the candidate's `snapshot()` (installed as the engine's cache), beside the store's own reads and the
// announcements. A logging persistence wraps `oneValue` over a logging store, through the internal
// createEngineOn. Each case pins one operation: an ordinary act, a latch write, a conflict with its retry, a
// commit that throws, a gated act closed in `check`, a snapshot that throws. Beside them: `before` handed to
// `admit` is the very state the act received, and the timing of the refusal of earlier Type URIs on the commit
// path (in `admit`, before anything is written).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngineOn } from '../dist/engine.js'
import { oneValue } from '../dist/engine-persistence.js'
import { seedKeys, InfraError } from '../dist/index.js'
import { scriptedEntropy } from '../dist/testing.js'

const keys = seedKeys(new Uint8Array(64).fill(6))
const T0 = Date.parse('2026-12-21T10:00:00Z')
const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc'
const OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'
/** a task type in the form before Delivery 0.84: the task root without its `/spec/` segment */
const EARLIER_TYPE = 'https://real-life.org/trust-tasks/profile/0.1'

/** A store that writes down `read`, `state` (an access of a snapshot's state getter) and `commit` into `log`. */
function loggingStore (log) {
  let state = null, version = null, n = 0
  const store = {
    /** how the next commits end: 'ok' (default), 'conflict' (another writer wrote first), 'throw-landed' */
    plan: [],
    peek: () => state,
    async read () {
      log.push('read')
      const s = state, v = version
      return { get state () { log.push('state'); return structuredClone(s) }, version: v }
    },
    async commit (v, next) {
      log.push('commit')
      const how = store.plan.shift() ?? 'ok'
      if (how === 'conflict') {
        state = { ...structuredClone(state), lastWhen: state.lastWhen + 1 }
        version = `x${++n}`
      }
      if (v !== version) return { ok: false, reason: 'conflict' }
      state = structuredClone(next); version = `m${++n}`
      if (how === 'throw-landed') throw new Error('the store failed after it wrote')
      return { ok: true, version }
    },
  }
  return store
}

/**
 * `oneValue` over `store`, each seam call written into `log`: `admitted` (a miss admitted), `admit`,
 * `prepare`, `snapshot`. The candidate handed to the engine is a wrapper of the one `oneValue` admitted, so a
 * `prepareWrite` with anything but the candidate of this attempt fails. `seen.before` collects what `admit`
 * received; `seen.snapshotThrows` makes the next `snapshot()` throw.
 */
function loggingPersistence (store, log, seen) {
  return () => {
    const p = oneValue(store)
    return {
      open: () => p.open(),
      settle: (u, read) => p.settle(u, read),
      async read (known) {
        const got = await p.read(known)
        if (got.hit) return got
        return { hit: false, version: got.version, admitted: () => { log.push('admitted'); return got.admitted() } }
      },
      admit (before, next) {
        log.push('admit')
        seen.before.push(before)
        const inner = p.admit(before, next)
        return {
          inner,
          snapshot () {
            log.push('snapshot')
            if (seen.snapshotThrows) { seen.snapshotThrows = false; throw new Error('a snapshot that fails') }
            return inner.snapshot()
          },
        }
      },
      prepareWrite (version, candidate) {
        log.push('prepare')
        return p.prepareWrite(version, candidate.inner)
      },
    }
  }
}

const noteOf = (state, text) => ({ ...state, profile: { body: { note: text }, revision: String(BigInt(state.profile.revision) + 1n) } })

const module = (seen) => ({
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      apply: (state, _p, input) => { seen.applied.push(state); return { state: noteOf(state, input.text), events: [{ type: 'profile.updated', contactId: null }] } },
    },
    'o.latch': { human: true, apply: (state) => { seen.applied.push(state); return { ok: false, code: 'gate-expired', latch: { ...state } } } },
    'o.earlier': {
      human: true,
      apply: (state, _p, input) => ({
        state,
        outbound: [{ digest: 'u' + input.id, envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: input.id }, type: EARLIER_TYPE, threadId: input.id, recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA } }],
      }),
    },
  },
})

async function setup (o = {}) {
  const log = []
  const store = loggingStore(log)
  const seen = { before: [], applied: [], snapshotThrows: false }
  const engine = await createEngineOn(loggingPersistence(store, log, seen), { keys, entropy: scriptedEntropy({}) }, [module(seen)], {
    check: () => { log.push('check'); o.check?.() },
    ...(o.gate ? { gate: o.gate } : {}),
  })
  engine.subscribe((c) => { log.push(`announce ${c.commitSeq}`) })
  // the cache filled: an operation below starts from a hit
  await engine.snapshot()
  return { log, store, seen, engine }
}

const during = async (log, fn) => { log.length = 0; await fn(); return [...log] }

test('an ordinary act: admit before check, then prepare, the commit, the snapshot once after ok, the announcement', async () => {
  const { log, seen, engine } = await setup()
  assert.deepEqual(await during(log, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })),
    ['read', 'admit', 'check', 'prepare', 'commit', 'snapshot', 'announce 1'])
  assert.equal(seen.before.length, 1)
  assert.equal(seen.before[0], seen.applied[0], 'admit receives the very state the act received')
  assert.ok(Object.isFrozen(seen.before[0]))
  // the snapshot installed is the cache: the next view does not read the stored state
  assert.deepEqual(await during(log, () => engine.snapshot()), ['read'])
  assert.equal((await engine.snapshot()).state.profile.body.note, 'a')
})

test('a latch write: admit before check, then prepare, the commit, the snapshot, the empty announcement', async () => {
  const { log, seen, engine } = await setup()
  let r
  assert.deepEqual(await during(log, async () => { r = await engine.act('o.latch', null, T0, { actId: 'l1' }) }),
    ['read', 'admit', 'check', 'prepare', 'commit', 'snapshot', 'announce 1'])
  assert.equal(r.code, 'gate-expired')
  assert.equal(seen.before.length, 1)
  assert.equal(seen.before[0], seen.applied[0], 'admit receives the very state the act received')
  assert.deepEqual(await during(log, () => engine.snapshot()), ['read'])
})

test('a commit that conflicts once: admit twice, each with its attempt\'s state; the snapshot once, after the commit that landed', async () => {
  const { log, store, seen, engine } = await setup()
  store.plan.push('conflict')
  assert.deepEqual(await during(log, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })),
    ['read', 'admit', 'check', 'prepare', 'commit', 'read', 'admitted', 'state', 'state', 'admit', 'check', 'prepare', 'commit', 'snapshot', 'announce 1'])
  assert.equal(seen.before.length, 2)
  assert.equal(seen.before[0], seen.applied[0])
  assert.equal(seen.before[1], seen.applied[1])
  assert.notEqual(seen.before[0], seen.before[1], 'the retry starts from the state read anew')
  assert.deepEqual(await during(log, () => engine.snapshot()), ['read'])
})

test('a commit that throws: admit, check, prepare, the commit, and no snapshot; the view that settles reads the stock', async () => {
  const { log, store, engine } = await setup()
  store.plan.push('throw-landed')
  let err
  assert.deepEqual(await during(log, () => engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }).catch((e) => { err = e })),
    ['read', 'admit', 'check', 'prepare', 'commit'])
  assert.ok(err instanceof InfraError && err.code === 'unknown-commit-outcome')
  assert.deepEqual(await during(log, () => engine.snapshot()), ['read', 'admitted', 'state', 'state', 'announce 1', 'read'])
})

test('a gated act closed in check: admit, check, prepare (it lies before the gate\'s question), no commit, no snapshot', async () => {
  const log0 = []
  let engine, closing = false
  const gate = {
    defs: { 'g.send': { apply: (state, _p, input) => ({ state: noteOf(state, input.note), post: { url: 'https://dienst.example/antwort', body: 'b', maxBytes: 8, holds: () => true } }) } },
    transport: { post () { log0.push('post'); return Promise.resolve({ status: 200, type: 'application/json', text: '{}' }) } },
    now: () => T0,
  }
  const s = await setup({ gate, check: () => { if (closing) void engine.close() } })
  engine = s.engine
  closing = true
  let err
  const log = await during(s.log, () => engine.gated('g.send', { note: 'b' }, null, 'k2').catch((e) => { err = e }))
  assert.deepEqual(log, ['read', 'admit', 'check', 'prepare'])
  assert.ok(err instanceof InfraError && err.code === 'closed')
  assert.deepEqual(log0, [])
})

test('a snapshot that throws: the commit stands, the act answers ok, the cache is empty and the next view loads the stock', async () => {
  const { log, store, seen, engine } = await setup()
  seen.snapshotThrows = true
  let r
  assert.deepEqual(await during(log, async () => { r = await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' }) }),
    ['read', 'admit', 'check', 'prepare', 'commit', 'snapshot', 'announce 1'])
  assert.equal(r.ok, true)
  assert.equal(store.peek().profile.body.note, 'a')
  assert.deepEqual(await during(log, () => engine.snapshot()), ['read', 'admitted', 'state', 'state'])
  assert.equal((await engine.snapshot()).state.profile.body.note, 'a')
})

test('an earlier Type URI on the commit path: admit refuses it before the check and the write, nothing is stored, and the holder goes on reading and acting', async () => {
  // `decodeState` refuses the earlier form on load; a state written with it would lock the holder out of its own
  // store, so the refusal runs where the next state is admitted
  const { log, store, engine } = await setup()
  await engine.act('o.note', { text: 'a' }, T0, { actId: 'a1' })
  const before = store.peek().commitSeq
  let thrown
  assert.deepEqual(await during(log, async () => { try { await engine.act('o.earlier', { id: 'd1' }, T0, { actId: 'e1' }) } catch (e) { thrown = e } }),
    ['read', 'admit'], 'no check, no prepare, no commit, no announcement')
  assert.equal(thrown?.code, 'codec-type-uri')
  assert.equal(thrown?.path, '$.outbox.ud1.type')
  assert.equal(store.peek().commitSeq, before, 'nothing is written')
  assert.equal(store.peek().outbox.ud1, undefined)
  // the holder is not locked out: it reads, and the next act commits
  assert.equal((await engine.snapshot()).state.profile.body.note, 'a')
  const r = await engine.act('o.note', { text: 'b' }, T0, { actId: 'a2' })
  assert.equal(r.ok, true)
  assert.equal(store.peek().profile.body.note, 'b')
  // the refused act left no trace: the same act id is free and refuses again
  await assert.rejects(engine.act('o.earlier', { id: 'd1' }, T0, { actId: 'e1' }), (e) => e.code === 'codec-type-uri')
})
