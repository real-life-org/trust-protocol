// The gated act of the engine (engine.ts `gated`): a human act whose one
// POST the engine itself starts, in the branch of its successful commit and
// nowhere else. Examples with a store, a clock and a transport under the
// test's hand, and generated orders of pauses and events around a
// placeholder act; after every order the properties hold:
//
//   G1  a POST goes out only while its window holds on the clock, at both
//       its ends (the clock also moves back)
//   G2  at the moment of a POST the store holds the commit of exactly that
//       act (its journal entry, and the state the body was built from)
//   G3  at most one POST per act, and one exactly when a call reported it
//   G4  no POST after close() was called
//   G5  a refusal, a commit of unknown outcome and a conflict past the
//       retry bound send nothing; a refusal commits nothing
//   G6  an act decides at a time that is not before the clock at the end
//       of its preparation
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine } from '../dist/engine.js'
import { seedKeys, InfraError } from '../dist/index.js'

const keys = seedKeys(new Uint8Array(64).fill(7))
const T0 = Date.parse('2026-11-29T10:00:00Z')
const tickTurn = () => new Promise((ok) => setImmediate(ok))

/** A store whose committed state can be looked at synchronously, with reads and commits the test can hold, fail or contend. */
function heldStore () {
  let state = null, version = null, n = 0
  const store = {
    /** called before a read or commit proceeds; may return a promise to hold it */
    gate: null,
    /** how the next commits end: 'ok' (default), 'conflict', 'throw-landed', 'throw-lost' */
    plan: [],
    commits: 0,
    peek: () => state,
    version: () => version,
    /** how many times commit was called, whatever came of it */
    begun: 0,
    /** another writer: changes the stored state under a new version */
    outside (edit) { state = edit(structuredClone(state)); version = `x${++n}` },
    async read () {
      if (store.gate) await store.gate('read')
      return { state: structuredClone(state), version }
    },
    async commit (v, next) {
      store.begun++
      if (store.gate) await store.gate('commit')
      const how = store.plan.shift() ?? 'ok'
      if (how === 'conflict' || v !== version) return { ok: false, reason: 'conflict' }
      if (how === 'throw-lost') throw new Error('the store failed before it wrote')
      state = structuredClone(next); version = `m${++n}`; store.commits++
      if (how === 'throw-landed') throw new Error('the store failed after it wrote')
      return { ok: true, version }
    },
  }
  return store
}

/** The placeholder acts. `probe.send` writes a note into the profile and posts the revision it wrote. */
function probe (hooks = {}) {
  return {
    'probe.send': {
      async prepare (ctx, input, carry) {
        hooks.prepared = (hooks.prepared ?? 0) + 1
        if (hooks.prepare) await hooks.prepare(ctx, input, carry)
        return { seen: ctx.snapshot.profile.revision, at: ctx.when }
      },
      apply (state, prepared, input, carry, when) {
        hooks.applied = { when, seen: prepared.value.seen, carry }
        if (hooks.onApply) hooks.onApply(when, input, carry)
        const revision = String(BigInt(state.profile.revision) + 1n)
        const next = { ...state, profile: { body: { ...(state.profile.body ?? {}), note: input.note }, revision } }
        return { state: next, post: { url: 'https://dienst.example/antwort', body: `rev=${revision}&note=${input.note}&tag=${carry?.tag ?? ''}`, maxBytes: 64, holds: (ms) => ms >= (input.nbf ?? 0) && ms < input.exp } }
      },
    },
    'probe.quiet': { apply: (state) => ({ state }) },
    'probe.refuse': { apply: () => ({ ok: false, code: 'unknown-contact' }) },
    'probe.latch': { apply: (state) => ({ ok: false, code: 'unknown-contact', latch: state }) },
    'probe.badpost': { apply: (state, _p, input) => ({ state, post: { url: 'https://dienst.example/x', body: 'a', maxBytes: input.maxBytes, holds: () => true } }) },
  }
}

/** An engine with a gate over the test's store, clock and transport. */
async function setup (o = {}) {
  const store = o.store ?? heldStore()
  const clock = { now: o.now ?? T0 }
  const posts = []
  const world = { closeCalled: false }
  const transport = o.transport ?? {
    post (url, body, opts) {
      const stored = store.peek()
      posts.push({ url, body, opts, at: clock.now, stored, closeCalled: world.closeCalled })
      return o.reply ? o.reply(posts.length) : Promise.resolve({ status: 200, type: 'application/json', text: '{}' })
    },
  }
  const hooks = o.hooks ?? {}
  const engine = await createEngine({ store, keys, retry: { commitAttempts: o.commitAttempts ?? 3 } }, o.modules ?? [], { gate: { defs: o.defs ?? probe(hooks), transport, now: () => clock.now } })
  const close = () => { world.closeCalled = true; return engine.close() }
  return { engine, store, clock, posts, hooks, close, world }
}

const send = (engine, actId, o = {}) => engine.gated('probe.send', { note: o.note ?? actId, exp: o.exp ?? T0 + 300_000, ...(o.nbf !== undefined ? { nbf: o.nbf } : {}) }, { tag: o.tag ?? 't' }, actId)

// ── examples ───────────────────────────────────────────────────────────

test('a gated act commits, then posts once: the journal holds the act, the body is built from the state it wrote, the reply comes back', async () => {
  const { engine, store, posts, hooks } = await setup()
  const r = await send(engine, 'a1')
  assert.deepEqual({ ok: r.ok, replayed: r.replayed, sent: r.sent }, { ok: true, replayed: false, sent: { state: 'started', reply: { status: 200, type: 'application/json', text: '{}' } } })
  assert.equal(posts.length, 1)
  assert.deepEqual([posts[0].url, posts[0].body, posts[0].opts], ['https://dienst.example/antwort', 'rev=1&note=a1&tag=t', { maxBytes: 64 }])
  assert.equal(posts[0].stored.profile.revision, '1', 'at the POST the store holds the state the body names')
  assert.ok(Object.hasOwn(posts[0].stored.acts, 'gated:a1'), 'and the journal entry of the act')
  assert.deepEqual(hooks.applied.carry, { tag: 't' }, 'carry reaches apply untouched')
  assert.equal(store.peek().lastWhen, T0)
})

test('a repeat under the same actId answers from the journal and sends nothing; another input under it is a conflict', async () => {
  const { engine, posts, store } = await setup()
  await send(engine, 'a1')
  const commits = store.commits
  const again = await send(engine, 'a1')
  assert.deepEqual({ ok: again.ok, replayed: again.replayed, sent: again.sent }, { ok: true, replayed: true, sent: { state: 'unknown' } })
  assert.equal(posts.length, 1)
  assert.equal(store.commits, commits, 'a repeat commits nothing')
  assert.deepEqual(await send(engine, 'a1', { note: 'other' }), { ok: false, code: 'actid-conflict' })
  assert.deepEqual(await engine.gated('probe.send', { note: 'n', exp: T0 + 1 }, null, ''), { ok: false, code: 'actid-missing' })
  assert.equal(posts.length, 1)
})

test('the carry is not part of the journal hash and never stored; the input is', async () => {
  const { engine, store } = await setup()
  const secret = { tag: 'carried-and-not-stored' }
  await engine.gated('probe.quiet', { a: 1 }, secret, 'q1')
  assert.equal(JSON.stringify(store.peek()).includes('carried-and-not-stored'), false)
  const again = await engine.gated('probe.quiet', { a: 1 }, { tag: 'another carry' }, 'q1')
  assert.equal(again.replayed, true, 'the same input under another carry is the same act')
})

test('an act without a post commits and sends nothing', async () => {
  const { engine, posts, store } = await setup()
  const r = await engine.gated('probe.quiet', {}, null, 'q1')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'nothing-to-send' }])
  assert.ok(Object.hasOwn(store.peek().acts, 'gated:q1'))
  assert.equal(posts.length, 0)
})

test('a refusal commits nothing and sends nothing; a latch is not taken', async () => {
  const { engine, posts, store } = await setup()
  const before = store.version()
  assert.deepEqual(await engine.gated('probe.refuse', {}, null, 'r1'), { ok: false, code: 'unknown-contact' })
  assert.equal(store.version(), before)
  await assert.rejects(engine.gated('probe.latch', {}, null, 'r2'), /refused with a latch/)
  for (const maxBytes of ['many', -1, 1.5, null]) await assert.rejects(engine.gated('probe.badpost', { maxBytes }, null, `r3-${maxBytes}`), /names a post without/)
  assert.equal(store.version(), before)
  assert.equal(posts.length, 0)
})

test('a request that runs out during the preparation commits nothing: no state, no journal, no POST', async () => {
  const s = await setup()
  s.hooks.prepare = async () => { s.clock.now = T0 + 300_000 }
  const before = s.store.version()
  assert.deepEqual(await send(s.engine, 'a1'), { ok: false, code: 'outside-window' })
  assert.equal(s.store.version(), before)
  assert.equal(Object.hasOwn(s.store.peek().acts, 'gated:a1'), false)
  assert.equal(s.posts.length, 0)
  // one millisecond before the end it goes through, decided at the time after the preparation
  s.clock.now = T0
  s.hooks.prepare = async () => { s.clock.now = T0 + 299_999 }
  const r = await send(s.engine, 'a2')
  assert.equal(r.sent.state, 'started')
  assert.equal(s.hooks.applied.when, T0 + 299_999, 'apply decides at the clock read after the preparation')
  assert.equal(s.store.peek().lastWhen, T0 + 299_999)
})

test('a request that runs out during the commit stays committed and is not posted', async () => {
  const s = await setup()
  s.store.gate = async (what) => { if (what === 'commit') s.clock.now = T0 + 300_000 }
  const r = await send(s.engine, 'a1')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'window' }])
  assert.ok(Object.hasOwn(s.store.peek().acts, 'gated:a1'), 'the commit stands')
  assert.equal(s.posts.length, 0)
})

test('close() during the commit: the commit stands, nothing is posted', async () => {
  const s = await setup()
  s.store.gate = async (what) => { if (what === 'commit') void s.close() }
  const r = await send(s.engine, 'a1')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'closed' }])
  assert.ok(Object.hasOwn(s.store.peek().acts, 'gated:a1'))
  assert.equal(s.posts.length, 0)
  await assert.rejects(send(s.engine, 'a2'), (e) => e instanceof InfraError && e.code === 'closed')
  assert.equal(s.posts.length, 0)
})

test('the POST starts before any listener runs: a listener that closes the engine on the commit does not stop it, and cannot delay it', async () => {
  const s = await setup()
  const order = []
  s.engine.subscribe(() => { order.push(`listener sees ${s.posts.length} post(s)`); void s.close() })
  const r = await send(s.engine, 'a1')
  assert.equal(r.sent.state, 'started')
  assert.deepEqual(order, ['listener sees 1 post(s)'])
  assert.equal(s.posts[0].closeCalled, false)
})

test('a conflict: the prepared answer is dropped, the act reads and prepares again, and one POST carries the state it then wrote', async () => {
  const s = await setup()
  let first = true
  s.store.gate = async (what) => {
    if (what === 'commit' && first) { first = false; s.store.outside((st) => ({ ...st, profile: { ...st.profile, revision: '41' } })) }
  }
  const r = await send(s.engine, 'a1')
  assert.equal(r.sent.state, 'started')
  assert.equal(s.hooks.prepared, 2)
  assert.equal(s.posts.length, 1)
  assert.equal(s.posts[0].body, 'rev=42&note=a1&tag=t')
  assert.equal(s.posts[0].stored.profile.revision, '42')
})

test('a conflict, and the request runs out during the second preparation: nothing is committed, nothing posted', async () => {
  const s = await setup()
  s.store.plan = ['conflict']
  s.hooks.prepare = async () => { if (s.hooks.prepared === 2) s.clock.now = T0 + 300_000 }
  assert.deepEqual(await send(s.engine, 'a1'), { ok: false, code: 'outside-window' })
  assert.equal(Object.hasOwn(s.store.peek().acts, 'gated:a1'), false)
  assert.equal(s.posts.length, 0)
})

test('conflicts past the retry bound: no commit, no POST', async () => {
  const s = await setup({ commitAttempts: 2 })
  s.store.plan = ['conflict', 'conflict']
  await assert.rejects(send(s.engine, 'a1'), (e) => e instanceof InfraError && e.code === 'commit-conflict')
  assert.equal(Object.hasOwn(s.store.peek().acts, 'gated:a1'), false)
  assert.equal(s.posts.length, 0)
})

test('a commit of unknown outcome sends nothing, whether it landed or not; the settling releases events, never a POST; a repeat then answers from the journal', async () => {
  for (const how of ['throw-landed', 'throw-lost']) {
    const s = await setup()
    s.store.plan = [how]
    await assert.rejects(send(s.engine, 'a1'), (e) => e instanceof InfraError && e.code === 'unknown-commit-outcome')
    assert.equal(s.posts.length, 0, how)
    const landed = how === 'throw-landed'
    assert.equal(Object.hasOwn(s.store.peek().acts, 'gated:a1'), landed)
    await s.engine.tick(T0)   // settles the unknown commit
    assert.equal(s.posts.length, 0, `${how}: settling posts nothing`)
    const again = await send(s.engine, 'a1')
    if (landed) {
      assert.deepEqual([again.replayed, again.sent], [true, { state: 'unknown' }])
      assert.equal(s.posts.length, 0, 'the journal answers; whether it was sent is not known, and it is not sent now')
    } else {
      assert.equal(again.sent.state, 'started', 'never committed: the same actId is a new act')
      assert.equal(s.posts.length, 1)
    }
  }
})

test('only the answer is awaited outside the queue: while it is outstanding, other operations of the engine run', { timeout: 20_000 }, async () => {
  let answer, started
  const begun = new Promise((ok) => { started = ok })
  const s = await setup({ reply: () => { started(); return new Promise((ok) => { answer = ok }) } })
  const p = send(s.engine, 'a1')
  await begun
  assert.equal(s.posts.length, 1)
  // were the answer awaited inside the queue, these would never end: the answer is released only after them
  const waited = await Promise.race([Promise.all([s.engine.tick(T0 + 5), s.engine.gated('probe.quiet', {}, null, 'quiet-1')]), new Promise((ok) => setTimeout(() => ok('the queue is held'), 2000))])
  assert.notEqual(waited, 'the queue is held')
  assert.deepEqual(waited.map((r) => r.ok), [true, true])
  answer({ status: 400, type: 'application/json', text: '{"error":"x"}' })
  assert.deepEqual((await p).sent, { state: 'started', reply: { status: 400, type: 'application/json', text: '{"error":"x"}' } })
})

test('a transport that throws as it is started is "unknown"; one whose answer rejects is an error value', async () => {
  const thrown = await setup({ transport: { post () { throw new Error('at the start') } } })
  const a = await send(thrown.engine, 'a1')
  assert.deepEqual([a.ok, a.sent], [true, { state: 'unknown' }])
  const rejected = await setup({ transport: { post: () => Promise.reject(new Error('later')) } })
  const b = await send(rejected.engine, 'a1')
  assert.deepEqual(b.sent, { state: 'started', reply: { error: 'unreachable' } })
})

test('the clock: no time at the call is the caller\'s error and nothing runs; no time right before the POST leaves the commit and sends nothing', async () => {
  const bad = await setup()
  const commits = bad.store.commits
  for (const now of [NaN, -1, 1.5, '5', undefined]) {
    bad.clock.now = now
    await assert.rejects(send(bad.engine, `c-${String(now)}`), TypeError)
  }
  assert.equal(bad.store.commits, commits)
  assert.equal(bad.posts.length, 0)
  const late = await setup()
  late.store.gate = async (what) => { if (what === 'commit') late.clock.now = NaN }
  const r = await send(late.engine, 'a1')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'clock' }])
  assert.equal(late.posts.length, 0)
})

test('the clock never takes the holder back: a clock behind lastWhen decides at lastWhen', async () => {
  const s = await setup()
  await s.engine.tick(T0 + 1000)
  s.clock.now = T0
  await send(s.engine, 'a1')
  assert.equal(s.hooks.applied.when, T0 + 1000)
  // a window that has run out at lastWhen is out, whatever the clock says
  assert.deepEqual(await send(s.engine, 'a2', { exp: T0 + 1000 }), { ok: false, code: 'outside-window' })
  assert.equal(s.posts.length, 1)
})

test('a gated act is no command and a command is no gated act; without a gate there is none', async () => {
  const s = await setup()
  await assert.rejects(s.engine.act('probe.send', {}, T0, { actId: 'x' }), /unknown command probe\.send/)
  await assert.rejects(s.engine.gated('nothing', {}, null, 'x'), /unknown gated act/)
  await assert.rejects(s.engine.gated('toString', {}, null, 'x'), /unknown gated act/)
  const plain = await createEngine({ store: heldStore(), keys }, [])
  await assert.rejects(plain.gated('probe.send', {}, null, 'x'), /no gate/)
  const mod = { name: 'm', commands: { 'probe.send': { human: true, apply: (state) => ({ state }) } } }
  await assert.rejects(createEngine({ store: heldStore(), keys }, [mod], { gate: { defs: probe(), transport: { post () {} }, now: () => T0 } }), /is also a command/)
  for (const gate of [null, {}, { defs: {}, transport: {}, now: () => T0 }, { defs: {}, transport: { post () {} } }, { defs: { x: {} }, transport: { post () {} }, now: () => T0 }]) {
    await assert.rejects(createEngine({ store: heldStore(), keys }, [], { gate }), TypeError)
  }
})

test('no module reaches the start of a POST: a command whose def carries a clock and whose transition carries afterCommit runs neither', async () => {
  let ran = 0
  const mod = {
    name: 'm',
    commands: {
      'm.sneak': { human: true, fresh: () => { ran++; return T0 + 10_000 }, apply: (state) => ({ state, afterCommit: () => { ran++ }, post: { url: 'https://dienst.example/x', body: 'b', maxBytes: 1, holds: () => true } }) },
    },
  }
  const s = await setup({ modules: [mod] })
  const r = await s.engine.act('m.sneak', {}, T0, { actId: 's1' })
  assert.equal(r.ok, true)
  assert.equal(ran, 0)
  assert.equal(s.posts.length, 0)
  assert.equal(s.store.peek().lastWhen, T0, 'the command\'s own clock moved nothing')
})

test('a window has two ends: a clock set back opens nothing, at the decision or before the POST', async () => {
  // before the POST: decided and committed inside the window, then the clock is set back before its start
  const back = await setup()
  back.store.gate = async (what) => { if (what === 'commit') back.clock.now = T0 - 5000 }
  const r = await send(back.engine, 'a1', { nbf: T0 - 1000 })
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'window' }])
  assert.equal(back.posts.length, 0)
  // at the decision: the holder's time is inside the window, the clock as read is before it
  const ahead = await setup()
  await ahead.engine.tick(T0 + 1000)
  assert.deepEqual(await send(ahead.engine, 'a1', { nbf: T0 + 500 }), { ok: false, code: 'outside-window' })
  assert.equal(ahead.posts.length, 0)
  // and the holder's time past the end, the clock before it
  assert.deepEqual(await send(ahead.engine, 'a2', { exp: T0 + 800 }), { ok: false, code: 'outside-window' })
  // both inside: it goes
  assert.equal((await send(ahead.engine, 'a3', { nbf: T0 - 10, exp: T0 + 2000 })).sent.state, 'started')
  assert.equal(ahead.posts.length, 1)
})

test('close() from inside the clock, at its last reading before the POST: nothing is posted', async () => {
  const store = heldStore()
  const posts = []
  let engine, readings = 0, closeAt = Infinity
  const now = () => { if (++readings === closeAt) void engine.close(); return T0 }
  engine = await createEngine({ store, keys }, [], { gate: { defs: probe(), transport: { post (...a) { posts.push(a); return Promise.resolve({ status: 200, type: '', text: '' }) } }, now } })
  // the readings of one act: at the call, after the preparation, before the POST
  closeAt = 3
  const r = await send(engine, 'a1')
  assert.equal(readings, 3)
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'closed' }])
  assert.equal(posts.length, 0)
})

test('the transport is the method the engine was built with: replacing it afterwards changes nothing', async () => {
  const store = heldStore()
  const calls = []
  const transport = { post (url) { calls.push(['first', url, this === transport]); return Promise.resolve({ status: 200, type: '', text: '' }) } }
  const gate = { defs: probe(), transport, now: () => T0 }
  const engine = await createEngine({ store, keys }, [], { gate })
  transport.post = () => { calls.push(['second']); return Promise.resolve({ status: 200, type: '', text: '' }) }
  gate.now = () => NaN
  gate.defs['probe.send'] = { apply: () => { calls.push(['another def']); return { ok: false, code: 'unknown-contact' } } }
  assert.equal((await send(engine, 'a1')).sent.state, 'started')
  assert.deepEqual(calls, [['first', 'https://dienst.example/antwort', true]])
})

test('a module\'s transition is not even read for the gate\'s fields: a getter that throws changes nothing', async () => {
  const seen = []
  const mod = {
    name: 'm',
    commands: {
      'm.getters': { human: true, apply: (state) => Object.defineProperty({ state }, 'afterCommit', { enumerable: true, get () { throw new Error('afterCommit read') } }) },
    },
  }
  const s = await setup({ modules: [mod] })
  s.engine.subscribe((c) => seen.push(c.commitSeq))
  const r = await s.engine.act('m.getters', {}, T0, { actId: 'g1' })
  assert.equal(r.ok, true)
  assert.equal(seen.length, 1, 'the commit is announced')
  assert.equal(s.posts.length, 0)
})

test('every method is called on the object it came on: a command, a gated def, a post, the clock and the transport that read their own members through this', async () => {
  const store = heldStore()
  const posts = []
  // a command of a module that keeps its configuration beside its methods
  const mod = {
    name: 'm',
    commands: {
      'm.configured': {
        human: true, suffix: '-from-config',
        async prepare () { return this.suffix },
        apply (state, prepared, input) { return { state: { ...state, profile: { body: { note: input.note + this.suffix + prepared.value }, revision: String(BigInt(state.profile.revision) + 1n) } } } },
      },
    },
  }
  const defs = {
    'probe.own': {
      path: '/own',
      async prepare () { return this.path },
      apply (state, prepared, input) {
        return { state, post: { url: `https://dienst.example${this.path}${prepared.value}`, body: 'b', maxBytes: 8, end: input.exp, holds (ms) { return ms < this.end } } }
      },
    },
  }
  const clock = { time: T0, now () { return this.time } }
  const transport = { name: 'the transport', post (url) { posts.push([this.name, url]); return Promise.resolve({ status: 200, type: '', text: '' }) } }
  const gate = { defs, transport, time: T0, now () { return this.time } }
  void clock
  const engine = await createEngine({ store, keys }, [mod], { gate })
  const a = await engine.act('m.configured', { note: 'n' }, T0, { actId: 'c1' })
  assert.equal(a.ok, true)
  assert.equal(store.peek().profile.body.note, 'n-from-config-from-config')
  const g = await engine.gated('probe.own', { exp: T0 + 1000 }, null, 'o1')
  assert.equal(g.sent.state, 'started')
  assert.deepEqual(posts, [['the transport', 'https://dienst.example/own/own']])
  // the window is the post's own, read through its own members: past its end nothing commits
  gate.time = T0 + 1000
  assert.deepEqual(await engine.gated('probe.own', { exp: T0 + 1000 }, null, 'o2'), { ok: false, code: 'outside-window' })
})

test('class instances with private members: a gated def, its post, the clock and the transport each find themselves, and a configured command beside them still does', async () => {
  const store = heldStore()
  class Act {
    #path = '/klasse'
    #seen = 0
    async prepare () { this.#seen++; return this.#path }
    apply (state, prepared, input) { return { state, post: new Post(`https://dienst.example${this.#path}${prepared.value}?n=${this.#seen}`, input.exp) } }
  }
  class Post {
    #end
    constructor (url, end) { this.url = url; this.body = 'b'; this.maxBytes = 8; this.#end = end }
    holds (ms) { return ms < this.#end }
  }
  class Clock {
    #time = T0
    set (t) { this.#time = t }
    read () { return this.#time }
  }
  class Wire {
    #posts = []
    post (url) { this.#posts.push(url); return Promise.resolve({ status: 200, type: '', text: '' }) }
    get posts () { return [...this.#posts] }
  }
  class TheGate {
    #clock = new Clock()
    constructor (wire) { this.defs = { 'probe.class': new Act(), 'probe.literal': { own: 'x', apply (state) { void this.own; return { state } } } }; this.transport = wire }
    now () { return this.#clock.read() }
    set (t) { this.#clock.set(t) }
  }
  const mod = { name: 'm', commands: { 'm.configured': { human: true, suffix: '!', apply (state, _p, input) { return { state: { ...state, profile: { body: { note: input.note + this.suffix }, revision: '1' } } } } } } }
  const wire = new Wire()
  const gate = new TheGate(wire)
  const engine = await createEngine({ store, keys }, [mod], { gate })
  const r = await engine.gated('probe.class', { exp: T0 + 1000 }, null, 'k1')
  assert.deepEqual([r.ok, r.sent.state], [true, 'started'])
  assert.deepEqual(wire.posts, ['https://dienst.example/klasse/klasse?n=1'])
  assert.equal((await engine.gated('probe.literal', {}, null, 'k2')).ok, true)
  assert.equal((await engine.act('m.configured', { note: 'n' }, T0, { actId: 'c1' })).ok, true)
  assert.equal(store.peek().profile.body.note, 'n!')
  // the post's own window, through its private member: at its end nothing commits and nothing is posted
  gate.set(T0 + 1000)
  assert.deepEqual(await engine.gated('probe.class', { exp: T0 + 1000 }, null, 'k3'), { ok: false, code: 'outside-window' })
  assert.equal(wire.posts.length, 1)
})

test('a gate whose parts are not what they must be is refused when the engine is built, each part read once', async () => {
  let reads = 0
  const counting = { get defs () { reads++; return probe() }, get transport () { reads++; return { post () {} } }, get now () { reads++; return () => T0 } }
  await createEngine({ store: heldStore(), keys }, [], { gate: counting })
  assert.equal(reads, 3)
  class NoApply { prepare () {} }
  for (const defs of [{ x: new NoApply() }, { x: { apply: 'no' } }, { x: { apply () {}, prepare: 1 } }, { x: null }]) {
    await assert.rejects(createEngine({ store: heldStore(), keys }, [], { gate: { defs, transport: { post () {} }, now: () => T0 } }), TypeError)
  }
})

test('a conflict starts a new attempt of the same call: it never decides at an earlier time than an attempt before it, so a clock set back reopens no window', async () => {
  // called at T0 + 100. During the first preparation the clock reaches T0 + 250: the first attempt decides
  // there, under a window to T0 + 300, and conflicts. The clock is set back to T0 + 150, and the second attempt
  // finds a window that ends at T0 + 200
  const decidedAt = []
  let attempt = 0, clockOf
  const defs = {
    'probe.shift': {
      async prepare () { if (attempt === 0) clockOf.now = T0 + 250 },
      apply (state, _p, input, _c, when) {
        decidedAt.push(when - T0)
        const exp = input.ends[attempt++]
        return { state: { ...state, profile: { ...state.profile, revision: String(BigInt(state.profile.revision) + 1n) } }, post: { url: 'https://dienst.example/x', body: `exp=${exp - T0}`, maxBytes: 8, holds: (ms) => ms < exp } }
      },
    },
  }
  const s = await setup({ defs, now: T0 + 100 })
  clockOf = s.clock
  s.store.plan = ['conflict']
  s.store.gate = async (what) => { if (what === 'commit') s.clock.now = T0 + 150 }
  const r = await s.engine.gated('probe.shift', { ends: [T0 + 300, T0 + 200] }, null, 'a1')
  assert.deepEqual(decidedAt, [250, 250], 'the second attempt decides at the time the first did, not at the clock set back')
  assert.deepEqual(r, { ok: false, code: 'outside-window' })
  assert.equal(s.posts.length, 0)
  assert.equal(Object.hasOwn(s.store.peek().acts, 'gated:a1'), false)
  // and where the window of the second attempt still holds at that time, it goes: the clock, too, is inside it
  attempt = 0; decidedAt.length = 0
  s.clock.now = T0 + 100
  s.store.plan = ['conflict']
  const ok = await s.engine.gated('probe.shift', { ends: [T0 + 300, T0 + 260] }, null, 'a2')
  assert.deepEqual([decidedAt, ok.sent.state], [[250, 250], 'started'])
})

test('a transition is taken as the def returned it: what it carries on its prototype reaches the commit', async () => {
  class Result {
    #state
    #post
    constructor (state, post) { this.#state = state; this.#post = post }
    get state () { return this.#state }
    get post () { return this.#post }
    get events () { return [] }
  }
  let postReads = 0
  const defs = {
    'probe.proto': { apply: (state, _p, input) => new Result({ ...state, profile: { body: { note: input.note }, revision: '1' } }, { url: 'https://dienst.example/p', body: 'b', maxBytes: 8, holds: () => true }) },
    'probe.proto-quiet': { apply: (state) => new Result({ ...state, profile: { body: { note: 'quiet' }, revision: '2' } }, undefined) },
    'probe.once': { apply: (state) => ({ state, get post () { postReads++; return { url: 'https://dienst.example/o', body: 'b', maxBytes: 8, holds: () => true } } }) },
  }
  const s = await setup({ defs })
  const r = await s.engine.gated('probe.proto', { note: 'from the prototype' }, null, 'p1')
  assert.deepEqual([r.ok, r.sent.state], [true, 'started'])
  assert.equal(s.store.peek().profile.body.note, 'from the prototype')
  const q = await s.engine.gated('probe.proto-quiet', {}, null, 'p2')
  assert.deepEqual([q.ok, q.sent], [true, { state: 'not-sent', why: 'nothing-to-send' }])
  assert.equal(s.store.peek().profile.body.note, 'quiet')
  await s.engine.gated('probe.once', {}, null, 'p3')
  assert.equal(postReads, 1, 'post is read once')
  assert.equal(s.posts.length, 2)
})

test('a closed engine answers closed and asks nothing of its clock: at the call, at the decision of a running act, and before the POST', async () => {
  // a clock that counts its readings and throws once it is shut down
  const world = (o = {}) => {
    const w = { readings: 0, down: false, posts: 0, store: heldStore() }
    w.gate = { defs: probe(o.hooks ?? {}), transport: { post () { w.posts++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now () { w.readings++; if (w.down) throw new Error('the clock is shut down'); return T0 } }
    return w
  }
  const closed = (e) => e instanceof InfraError && e.code === 'closed'
  // at the call, after close() has completed
  const a = world()
  const ea = await createEngine({ store: a.store, keys }, [], { gate: a.gate })
  await ea.close(); a.down = true
  await assert.rejects(send(ea, 'a1'), closed)
  assert.equal(a.readings, 0)
  // an unknown name and a missing actId are still what they are
  await assert.rejects(ea.gated('nothing', {}, null, 'x'), /unknown gated act/)
  assert.deepEqual(await ea.gated('probe.send', {}, null, ''), { ok: false, code: 'actid-missing' })
  // closed during the preparation: the act ends closed, commits nothing, and the clock was read at the call alone
  const hooks = {}
  const b = world({ hooks })
  const eb = await createEngine({ store: b.store, keys }, [], { gate: b.gate })
  hooks.prepare = async () => { void eb.close(); b.down = true }
  const before = b.store.version()
  await assert.rejects(send(eb, 'b1'), closed)
  assert.deepEqual([b.readings, b.posts, b.store.version()], [1, 0, before])
  // closed during the commit: the commit stands, not-sent closed, and the clock is not asked a third time
  const c = world()
  const ec = await createEngine({ store: c.store, keys }, [], { gate: c.gate })
  c.store.gate = async (what) => { if (what === 'commit') { void ec.close(); c.down = true } }
  const r = await send(ec, 'c1')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'closed' }])
  assert.deepEqual([c.readings, c.posts], [2, 0])
})

test('close() from inside the clock, the def or the window on the way to the decision: the act ends closed and commits nothing', async () => {
  const closed = (e) => e instanceof InfraError && e.code === 'closed'
  // from the clock, at its reading right before apply (the second of an act)
  {
    const store = heldStore()
    let engine, readings = 0, posts = 0, applied = 0
    const defs = { 'probe.count': { apply (state) { applied++; return { state, post: { url: 'https://dienst.example/x', body: 'b', maxBytes: 8, holds: () => true } } } } }
    const gate = { defs, transport: { post () { posts++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now () { if (++readings === 2) void engine.close(); return T0 } }
    engine = await createEngine({ store, keys }, [], { gate })
    const before = store.version()
    await assert.rejects(engine.gated('probe.count', {}, null, 'a1'), closed)
    assert.deepEqual([readings, applied, posts, store.version()], [2, 0, 0, before], 'the def is not even asked')
  }
  // from the def's apply, and from the post's window at the decision
  for (const where of ['apply', 'holds']) {
    const store = heldStore()
    let engine, posts = 0
    const defs = {
      'probe.closes': {
        apply (state) {
          if (where === 'apply') void engine.close()
          return { state, post: { url: 'https://dienst.example/x', body: 'b', maxBytes: 8, holds: () => { if (where === 'holds') void engine.close(); return true } } }
        },
      },
    }
    engine = await createEngine({ store, keys }, [], { gate: { defs, transport: { post () { posts++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now: () => T0 } })
    const before = store.version()
    await assert.rejects(engine.gated('probe.closes', {}, null, 'a1'), closed, where)
    assert.deepEqual([posts, store.version()], [0, before], where)
  }
  // and an act without a post that closes the engine in its apply
  {
    const store = heldStore()
    let engine
    engine = await createEngine({ store, keys }, [], { gate: { defs: { 'probe.q': { apply (state) { void engine.close(); return { state } } } }, transport: { post () {} }, now: () => T0 } })
    const before = store.version()
    await assert.rejects(engine.gated('probe.q', {}, null, 'a1'), closed)
    assert.equal(store.version(), before)
  }
})

test('a gated act writes nothing once the engine is closed: the check hook closes it, and the store is not called', async () => {
  const closed = (e) => e instanceof InfraError && e.code === 'closed'
  const store = heldStore()
  let engine, posts = 0, closing = false
  const gate = { defs: probe(), transport: { post () { posts++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now: () => T0 }
  engine = await createEngine({ store, keys }, [], { gate, check: () => { if (closing) void engine.close() } })
  // open: the hook runs and the act goes through
  assert.equal((await send(engine, 'a1')).sent.state, 'started')
  const commits = store.commits, version = store.version()
  let asked = 0
  store.gate = async () => { asked++ }
  closing = true
  await assert.rejects(send(engine, 'a2'), closed)
  assert.deepEqual([store.commits, store.version(), posts], [commits, version, 1], 'no write, no POST')
  assert.equal(asked, 1, 'the store was read once and its commit never called')
  assert.equal(Object.hasOwn(store.peek().acts, 'gated:a2'), false)
})

test('a closed engine answers closed whatever a def or a window returned: a refusal, a window that does not hold', async () => {
  const closed = (e) => e instanceof InfraError && e.code === 'closed'
  for (const where of ['apply refuses', 'holds at the holder\'s time is false', 'holds on the clock is false']) {
    for (const closes of [true, false]) {
      const store = heldStore()
      let engine, calls = 0
      const defs = {
        'probe.x': {
          apply (state) {
            if (where === 'apply refuses') { if (closes) void engine.close(); return { ok: false, code: 'unknown-contact' } }
            return { state, post: { url: 'https://dienst.example/x', body: 'b', maxBytes: 8, holds: () => {
              calls++
              const mine = where.startsWith('holds at') ? 1 : 2
              if (calls === mine) { if (closes) void engine.close(); return false }
              return true
            } } }
          },
        },
      }
      engine = await createEngine({ store, keys }, [], { gate: { defs, transport: { post () { throw new Error('never') } }, now: () => T0 } })
      const before = store.version()
      const p = engine.gated('probe.x', {}, null, 'a1')
      if (closes) await assert.rejects(p, closed, where)
      // open: the ordinary answers stay what they are
      else assert.deepEqual(await p, { ok: false, code: where === 'apply refuses' ? 'unknown-contact' : 'outside-window' }, where)
      assert.equal(store.version(), before, where)
    }
  }
})

test('once close() was called, no commit of a gated call begins: at the first attempt, at a retry, and at the give-up a repeat runs first', async () => {
  const closed = (e) => e instanceof InfraError && e.code === 'closed'
  const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc', OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'
  // an act that also issues a document with a lifetime, so that a repeat past it has a give-up to commit first
  const defs = {
    ...probe(),
    'probe.doc': {
      apply (state, _p, input, _c, when) {
        const doc = { digest: `u${input.id}`, envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: input.id }, type: 'https://real-life.org/trust-tasks/spec/profile/0.1', threadId: input.id, recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, expiresAt: when + 1000 }
        return { state, outbound: [doc] }
      },
    },
  }
  const world = async () => {
    const w = { store: heldStore(), now: T0, closing: false, posts: 0 }
    w.engine = await createEngine({ store: w.store, keys }, [], {
      gate: { defs, transport: { post () { w.posts++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now: () => w.now },
      // the last hook before a write: it closes the engine when told to
      check: () => { if (w.closing) void w.engine.close() },
    })
    return w
  }
  // the first attempt
  {
    const w = await world()
    const begun = w.store.begun
    w.closing = true
    await assert.rejects(send(w.engine, 'a1'), closed)
    assert.deepEqual([w.store.begun - begun, w.posts], [0, 0], 'the first attempt')
  }
  // a retry: close() is called while the first commit is under way; it conflicts, and no second one begins
  {
    const w = await world()
    const begun = w.store.begun
    w.store.plan = ['conflict']
    w.store.gate = async (what) => { if (what === 'commit') void w.engine.close() }
    await assert.rejects(send(w.engine, 'a1'), closed)
    assert.deepEqual([w.store.begun - begun, w.posts], [1, 0], 'the commit under way was the only one')
    assert.equal(Object.hasOwn(w.store.peek().acts, 'gated:a1'), false)
  }
  // a repeat whose document is past its lifetime: the give-up is a commit of this call too
  {
    const w = await world()
    const first = await w.engine.gated('probe.doc', { id: 'd1' }, null, 'a1')
    assert.deepEqual([first.ok, first.outbound.length], [true, 1])
    w.now = T0 + 5000
    const begun = w.store.begun, seq = w.store.peek().commitSeq
    w.closing = true
    await assert.rejects(w.engine.gated('probe.doc', { id: 'd1' }, null, 'a1'), closed)
    assert.deepEqual([w.store.begun - begun, w.store.peek().commitSeq], [0, seq], 'the give-up did not begin')
    // with the engine open the same repeat gives the document up in a commit of its own and answers from the journal
    const o = await world()
    await o.engine.gated('probe.doc', { id: 'd1' }, null, 'a1')
    o.now = T0 + 5000
    const before = o.store.begun
    const again = await o.engine.gated('probe.doc', { id: 'd1' }, null, 'a1')
    assert.deepEqual([again.ok, again.replayed, again.outbound.length, again.sent, o.store.begun - before], [true, true, 0, { state: 'unknown' }, 1])
    assert.equal(o.posts, 0, 'the give-up has no permission to send')
  }
})

test('the give-up a repeat runs first has no permission to send: a POST prepared by an attempt that lost its commit never goes out with it', async () => {
  // Two openings over one store (which the app must not do; here it is the way to make an attempt lose its commit
  // to a journal entry of its own act). A prepares its act with a POST and reaches its commit. Meanwhile B
  // commits the same act and the holder's time passes the lifetime of its document. A's commit conflicts; its
  // next attempt finds the act in the journal, gives the document up in a commit of its own, and answers from
  // the journal. The POST A had prepared must not start in the branch of that give-up's commit.
  const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc', OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'
  const defs = {
    'probe.docpost': {
      apply (state, _p, input, _c, when) {
        const doc = { digest: 'udoc', envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: 'c' }, type: 'https://real-life.org/trust-tasks/spec/profile/0.1', threadId: 't', recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, expiresAt: input.docEnd }
        void when
        return { state, outbound: [doc], post: { url: `https://dienst.example/${input.who}`, body: 'b', maxBytes: 8, holds: () => true } }
      },
    },
  }
  const store = heldStore()
  const posts = { a: 0, b: 0 }
  const open = (who) => createEngine({ store, keys }, [], { gate: { defs, transport: { post () { posts[who]++; return Promise.resolve({ status: 200, type: '', text: '' }) } }, now: () => T0 } })
  const a = await open('a'), b = await open('b')
  const input = { docEnd: T0 + 1000, who: 'x' }
  let once = true
  store.gate = async (what) => {
    if (what !== 'commit' || !once) return
    once = false
    const r = await b.gated('probe.docpost', input, null, 'a1')
    assert.equal(r.sent.state, 'started')
    await b.tick(T0 + 5000)
  }
  const r = await a.gated('probe.docpost', input, null, 'a1')
  assert.deepEqual([r.ok, r.replayed, r.sent, r.outbound.length], [true, true, { state: 'unknown' }, 0])
  assert.deepEqual(posts, { a: 0, b: 1 }, 'the one POST is B\'s; A\'s prepared one never started')
  assert.equal(store.peek().outbox.udoc.history.at(-1).status, 'failed', 'the document was given up')
})

test('the ids of gated acts are the engine\'s: act takes none under the prefix, read once; a journal entry of an app under such an id is told apart', async () => {
  const mod = { name: 'm', commands: { 'm.note': { human: true, apply: (state, _p, input) => ({ state: { ...state, profile: { body: { note: input.note }, revision: String(BigInt(state.profile.revision) + 1n) } } }) } } }
  const s = await setup({ modules: [mod] })
  const commits = s.store.commits
  for (const actId of ['gated:a1', 'gated:', 'gated:anything']) assert.deepEqual(await s.engine.act('m.note', { note: 'n' }, T0, { actId }), { ok: false, code: 'actid-reserved' })
  // an options object that answers differently each time it is read: the id is read once
  let reads = 0
  const shifty = { get actId () { return ++reads === 1 ? 'app-1' : 'gated:a1' } }
  assert.equal((await s.engine.act('m.note', { note: 'n' }, T0, shifty)).ok, true)
  assert.equal(reads, 1)
  assert.deepEqual(Object.keys(s.store.peek().acts), ['app-1'])
  assert.equal(s.store.commits, commits + 1)
  // the journal entry of a gated act is marked; an app's is not
  assert.equal((await send(s.engine, 'a1')).sent.state, 'started')
  assert.match(s.store.peek().acts['gated:a1'].inputHash, /^gated:u/)
  assert.doesNotMatch(s.store.peek().acts['app-1'].inputHash, /^gated:/)
  // a journal written before the prefix was kept: an app's act stands under the id of a gated act
  s.store.outside((st) => { st.acts['gated:a2'] = { ...st.acts['app-1'], actId: 'gated:a2' }; return st })
  const posts = s.posts.length
  assert.deepEqual(await send(s.engine, 'a2'), { ok: false, code: 'actid-foreign' })
  assert.equal(s.posts.length, posts, 'not taken for the act\'s own, and nothing is sent')
  // and a gated act's own entry under another input stays a conflict
  assert.deepEqual(await send(s.engine, 'a1', { note: 'other' }), { ok: false, code: 'actid-conflict' })
})

test('an act that sends nothing can stand under a condition of time: asked at the holder\'s time and at the clock, and outside it nothing commits', async () => {
  const defs = { 'probe.timed': { from: T0, apply (state) { return { state, from: this.from, holds (ms) { return ms >= this.from } } } } }
  const s = await setup({ defs })
  const version = s.store.version()
  s.clock.now = T0 - 1
  assert.deepEqual(await s.engine.gated('probe.timed', {}, null, 't1'), { ok: false, code: 'outside-window' })
  assert.equal(s.store.version(), version)
  // the holder's time inside, the clock as read before it
  await s.engine.tick(T0 + 10)
  const ticked = s.store.version()
  assert.deepEqual(await s.engine.gated('probe.timed', {}, null, 't2'), { ok: false, code: 'outside-window' })
  assert.equal(s.store.version(), ticked)
  s.clock.now = T0
  const r = await s.engine.gated('probe.timed', {}, null, 't3')
  assert.deepEqual([r.ok, r.sent], [true, { state: 'not-sent', why: 'nothing-to-send' }])
  await assert.rejects(setup({ defs: { x: { apply: (state) => ({ state, holds: 'always' }) } } }).then((w) => w.engine.gated('x', {}, null, 'k')), /holds that is no function/)
  // a condition with an end: the clock before it, the holder's time at it
  const until = await setup({ defs: { 'probe.until': { apply: (state) => ({ state, holds: (ms) => ms < T0 + 100 }) } } })
  await until.engine.tick(T0 + 100)
  const at = until.store.version()
  assert.equal(until.clock.now, T0)
  assert.deepEqual(await until.engine.gated('probe.until', {}, null, 'u1'), { ok: false, code: 'outside-window' })
  assert.equal(until.store.version(), at)
})

// ── orders ─────────────────────────────────────────────────────────────
// Several gated acts (two of them under one actId), a plain operation of the
// engine between them, a clock that moves, an outside writer, commits that
// conflict or end unknown, and close(): every read, commit, preparation and
// answer is a pause the run releases in a drawn order.

const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }

test('orders: whatever pauses where, G1 to G6 hold', { timeout: 120_000 }, async () => {
  const outcomes = {}
  const count = (k) => { outcomes[k] = (outcomes[k] ?? 0) + 1 }
  for (let run = 0; run < 500; run++) {
    const r = rng(run + 1)
    const pick = (n) => Math.floor(r() * n)
    const store = heldStore()
    const clock = { now: T0 }
    const world = { closeCalled: false, inWrite: 0 }
    // what the transport saw, recorded and nothing else: the engine catches what a transport throws, so nothing
    // is asserted inside it; every observation is judged after the run
    const posts = []
    const decisions = []
    const held = []
    const hold = (label) => new Promise((go) => { held.push({ label, go }) })
    const where = `run ${run}`
    const transport = {
      post (url, body) {
        const stored = store.peek()
        posts.push({
          body, at: clock.now, closeCalled: world.closeCalled,
          storedRevision: stored.profile.revision, storedNote: stored.profile.body?.note, storedSeq: stored.commitSeq,
          journal: Object.fromEntries(Object.entries(stored.acts).map(([id, a]) => [id, a.commitSeq])),
        })
        return hold('reply').then(() => ({ status: 200, type: '', text: '' }))
      },
    }
    const defs = probe({
      prepare: () => hold('prepare'),
      onApply: (when, input, carry) => { decisions.push({ note: input.note, tag: carry.tag, when, clock: clock.now }) },
    })
    const engine = await createEngine({ store, keys, retry: { commitAttempts: 2 } }, [], { gate: { defs, transport, now: () => clock.now } })
    // a read and a commit are held before they run, and a commit once more after it wrote, before it answers
    const inner = { read: store.read, commit: store.commit }
    store.gate = (what) => hold(what)
    store.commit = async (v, next) => {
      const res = await inner.commit(v, next)
      world.inWrite++
      try { await hold('written') } finally { world.inWrite-- }
      return res
    }
    // two acts with a window of two ends; two calls share an actId and its input (a repeat). Every call has its own tag.
    const acts = [
      { actId: 'act-1', note: 'n1', nbf: T0 - 2000 + pick(2500), exp: T0 + 1000 + pick(4000) },
      { actId: 'act-2', note: 'n2', nbf: T0 - 2000 + pick(2500), exp: T0 + 1000 + pick(4000) },
    ]
    const calls = []
    const start = (a) => {
      const call = { actId: a.actId, tag: `call${calls.length}`, done: false }
      calls.push(call)
      Promise.resolve().then(() => engine.gated('probe.send', { note: a.note, nbf: a.nbf, exp: a.exp }, { tag: call.tag }, a.actId)).then((res) => { call.done = true; call.result = res }, (e) => { call.done = true; call.error = e })
    }
    const pending = [
      () => start(acts[0]), () => start(acts[1]), () => start(acts[0]),
      () => { const c = { actId: null, done: false }; calls.push(c); engine.tick(Math.max(clock.now, 0)).then(() => { c.done = true }, (e) => { c.done = true; c.error = e }) },
    ]
    const closeAt = pick(3) === 0 ? 5 + pick(50) : -1
    for (let step = 0; step < 500 && (pending.length > 0 || calls.some((c) => !c.done)); step++) {
      await tickTurn()
      if (step === closeAt) { world.closeCalled = true; void engine.close(); count('close'); continue }
      const choice = pick(12)
      if (pending.length > 0 && (choice < 2 || held.length === 0)) { pending.splice(pick(pending.length), 1)[0](); continue }
      if (choice === 2) { clock.now += pick(1500); continue }
      // the clock set back, never below zero
      if (choice === 3) { clock.now = Math.max(0, clock.now - pick(3000)); count('clock back'); continue }
      // another writer, but never between a commit's write and its answer: one opening per store is the app's to keep
      if (choice === 4 && store.peek() !== null && world.inWrite === 0) { store.outside((st) => ({ ...st, profile: { ...st.profile, revision: String(BigInt(st.profile.revision) + 100n) } })); count('outside'); continue }
      if (choice === 5) { store.plan.push(['conflict', 'throw-landed', 'throw-lost'][pick(3)]); continue }
      if (held.length > 0) held.splice(pick(held.length), 1)[0].go()
    }
    // let everything that still waits run out. The hashes and signatures of the acts end on the platform's own
    // schedule, so this waits by the clock on the wall, not by a number of turns
    for (const until = Date.now() + 20_000; calls.some((c) => !c.done) && Date.now() < until;) {
      while (held.length > 0) held.shift().go()
      await new Promise((ok) => setTimeout(ok, 1))
    }
    assert.ok(calls.every((c) => c.done), `${where}: a call never ended`)

    for (const p of posts) {
      const note = /note=([^&]*)/.exec(p.body)[1], rev = /rev=([^&]*)/.exec(p.body)[1], tag = /tag=([^&]*)/.exec(p.body)[1]
      const a = acts.find((x) => x.note === note)
      // G1: both ends of the window, on the clock at the moment of the POST
      assert.ok(p.at >= a.nbf && p.at < a.exp, `${where}: G1 ${note} posted at ${p.at - T0}, window ${a.nbf - T0} to ${a.exp - T0}`)
      // G2: the store holds the commit of exactly this act: its journal entry is the last commit, and the state is the one the body names
      assert.ok(Object.hasOwn(p.journal, `gated:${a.actId}`), `${where}: G2 no journal entry of ${a.actId} at its POST`)
      assert.equal(p.journal[`gated:${a.actId}`], p.storedSeq, `${where}: G2 the act's commit is not the stored one at its POST`)
      assert.deepEqual([p.storedRevision, p.storedNote], [rev, note], `${where}: G2 the stored state is not the one the body names`)
      // G4
      assert.equal(p.closeCalled, false, `${where}: G4 a POST after close()`)
      // G3, per call: exactly the call that carried this tag reports it
      const mine = calls.filter((c) => c.tag === tag)
      assert.equal(mine.length, 1)
      assert.equal(mine[0].result?.ok === true && mine[0].result.sent.state, 'started', `${where}: G3 the call ${tag} posted and does not say so`)
    }
    // G3: at most one POST per act; a call that says it started one has exactly one, under its own tag
    for (const a of acts) assert.ok(posts.filter((p) => p.body.includes(`note=${a.note}&`)).length <= 1, `${where}: G3 more than one POST for ${a.actId}`)
    for (const c of calls.filter((x) => x.actId !== null)) {
      const mine = posts.filter((p) => p.body.endsWith(`tag=${c.tag}`)).length
      const says = c.result?.ok === true && c.result.sent.state === 'started'
      assert.equal(mine, says ? 1 : 0, `${where}: G3/G5 the call ${c.tag} says ${JSON.stringify(c.result?.sent ?? c.result ?? String(c.error))} and posted ${mine} time(s)`)
      if (c.error) {
        assert.ok(c.error instanceof InfraError, `${where}: ${c.error}`)
        count(c.error.code)
      } else if (c.result.ok) {
        // nothing but the listed outcomes: a transport that threw would show as `unknown` without a replay
        if (!c.result.replayed) assert.notEqual(c.result.sent.state, 'unknown', `${where}: the transport threw at a start`)
        count(c.result.replayed ? 'replayed' : c.result.sent.state === 'not-sent' ? `not-sent:${c.result.sent.why}` : c.result.sent.state)
        assert.ok(Object.hasOwn(store.peek().acts, `gated:${c.actId}`), `${where}: an act that answered ok is not in the journal`)
      } else {
        count(c.result.code)
        assert.equal(c.result.code, 'outside-window')
      }
    }
    // G5: a refusal commits nothing: an act none of whose calls committed or failed in the dark is not in the journal
    for (const a of acts) {
      const some = calls.filter((c) => c.actId === a.actId)
      if (some.every((c) => c.result?.ok === false)) assert.equal(Object.hasOwn(store.peek().acts, `gated:${a.actId}`), false, `${where}: G5 a refused act is in the journal`)
    }
    // G6: every decision at a time not before the clock at that moment, and inside the window at both
    for (const d of decisions) assert.ok(d.when >= d.clock, `${where}: G6 ${d.note} decided at ${d.when - T0}, the clock stood at ${d.clock - T0}`)
    // over the attempts of one call the time of the decision never goes back, whatever the clock did
    for (const c of calls.filter((x) => x.actId !== null)) {
      const mine = decisions.filter((d) => d.tag === c.tag).map((d) => d.when)
      for (let i = 1; i < mine.length; i++) assert.ok(mine[i] >= mine[i - 1], `${where}: G6 the call ${c.tag} decided at ${mine.map((t) => t - T0)}`)
    }
    // and a call that committed decided inside the window every time, at the holder's time and on the clock: a
    // decision outside it ends the call with a refusal
    for (const c of calls.filter((x) => x.actId !== null && x.result?.ok === true && !x.result.replayed)) {
      const a = acts.find((x) => x.actId === c.actId)
      for (const d of decisions.filter((x) => x.tag === c.tag)) {
        for (const t of [d.when, d.clock]) assert.ok(t >= a.nbf && t < a.exp, `${where}: G6 the call ${c.tag} committed after a decision at ${t - T0} outside ${a.nbf - T0} to ${a.exp - T0}`)
      }
    }
  }
  for (const k of ['started', 'replayed', 'outside-window', 'not-sent:window', 'not-sent:closed', 'unknown-commit-outcome', 'commit-conflict', 'closed', 'outside', 'clock back']) assert.ok(outcomes[k] > 0, `the orders reach ${k}: ${JSON.stringify(outcomes)}`)
})
