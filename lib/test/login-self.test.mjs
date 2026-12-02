// login/self: the service's own identifier. Its did:webvh log is kept in one
// row of the service's store; it never goes back and never forks, whatever
// two instances do (E12); within one instance the calls run one after the
// other, so nothing of the keys is called after its deactivation (S8); a
// deactivated service is an end state.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { create, rotate, toJsonl, webvh, multikey, keyHash } from '../dist/did-log.js'
import { append } from '../dist/did-log/log.js'
import { verifyService, serviceOf, LOGIN_LIMITS } from '../dist/login.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { createLoginService, selfCore, ENTRY_BESIDE_DOCUMENT } from '../dist/login/self.js'
import { createVerifier } from '../dist/login/verifier.js'
import { vh } from '../dist/did-log.js'
import { keyOf, signerOf } from './did-log-fixture.mjs'

const HOST = 'dienst.example'
const T0 = Date.parse('2026-12-02T10:00:00Z')
const iso = (ms) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')

/** The service's keys from labels, with a record of everything asked of them: 'update 1' for the capability, 'sign update 1' for a signature. */
function keysOf (who = 'service') {
  const calls = []
  const hooks = { sign: null, key: null }
  const one = (role) => async (n) => {
    calls.push(`${role} ${n}`)
    if (hooks.key) await hooks.key(`${role} ${n}`)
    const s = signerOf(await keyOf(`${who} ${role} ${n}`))
    return { publicKey: s.publicKey, sign: async (bytes) => { calls.push(`sign ${role} ${n}`); if (hooks.sign) await hooks.sign(`${role} ${n}`); return s.sign(bytes) } }
  }
  return { keys: { update: one('update'), auth: one('auth') }, calls, hooks, signs: () => calls.filter((c) => c.startsWith('sign')) }
}
const pub = async (label) => (await keyOf(label)).pubRaw

/** The first entry of a service's log, as its operator writes it. */
async function genesisOf (who = 'service', time = iso(T0 - 60_000)) {
  const log = await create({ profile: webvh(HOST), updateKey: signerOf(await keyOf(`${who} update 0`)), next: [await pub(`${who} update 1`)], authKey: await pub(`${who} auth 0`), time })
  return { log, text: toJsonl(log), did: log[0].state.id }
}

/** A store whose steps and reads a test can hold: `gate.transact` and `gate.read` are awaited before each. */
function gated (store) {
  const gate = { transact: null, read: null, transacts: 0 }
  return {
    gate,
    store: {
      transact: async (keys, change) => { gate.transacts++; if (gate.transact) await gate.transact(keys); return store.transact(keys, change) },
      read: async (key) => { if (gate.read) await gate.read(key); return store.read(key) },
      sweep: (prefix, now) => store.sweep(prefix, now),
    },
  }
}
/** A pause a test opens: `wait()` resolves once `open()` was called; `reached` resolves once someone waits. */
function pause () {
  let open, arrived
  const opened = new Promise((r) => { open = r }), reached = new Promise((r) => { arrived = r })
  return { wait: () => { arrived(); return opened }, open, reached }
}

/** One instance of a service on a stock, with its own keys record, clock and gate. */
function instance (g, stock, o = {}) {
  const k = o.keysOf ?? keysOf(o.who)
  const clock = o.clock ?? { now: T0 }
  const s = gated(stock.connect())
  const options = { did: g.did, keys: k.keys, now: () => (typeof clock.now === 'function' ? clock.now() : clock.now), store: s.store }
  return { service: createLoginService(options), core: selfCore(options), k, clock, gate: s.gate }
}
const SELF = (g) => `login/${encodeURIComponent('decentralized_identifier:' + g.did)}/self`
/** What a wallet makes of the log served: verified at T0 as the log of the DID. */
async function served (service, g, now = T0) {
  const check = await verifyService(g.did, await service.didLog(), new Date(now))
  assert.equal(check.ok, true, check.reason)
  return serviceOf(check.service)
}
const settled = (p) => { const s = { done: false }; p.then(() => { s.done = true }, () => { s.done = true }); return s }
const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

test('the options: a did that is no did:webvh, keys, a clock or a store of another kind throw when the service is made; nothing is read', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const ok = { did: g.did, keys: keysOf().keys, now: () => T0, store: stock.connect() }
  for (const [over, why] of [
    [{ did: 'did:vh:QmX' }, /did: /], [{ did: 7 }, /did is not text/], [{ did: g.did + '#key-1' }, /did: /],
    [{ keys: null }, /keys/], [{ keys: { update: () => 0 } }, /keys has no update and auth/],
    [{ now: 5 }, /now is not a function/], [{ store: {} }, /store is not a LoginStore/],
  ]) assert.throws(() => createLoginService({ ...ok, ...over }), (e) => e instanceof TypeError && why.test(e.message), JSON.stringify(Object.keys(over)))
  assert.throws(() => createLoginService(null), TypeError)
  const s = createLoginService(ok)
  assert.equal(Object.isFrozen(s), true)
  assert.equal(await s.didLog(), null, 'nothing is kept before the first opening')
  assert.equal(stock.size(), 0)
})

test('the first opening installs the log the operator wrote, as the text handed in; without one, and before it, nothing is kept', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await assert.rejects(a.service.open(), /no log is kept/)
  assert.deepEqual(a.k.calls, [], 'no key is asked where there is no log')
  const state = await a.service.open({ log: g.text })
  assert.deepEqual(state, { did: g.did, head: g.log[0].versionId, versions: 1, deactivated: false })
  assert.equal(Object.isFrozen(state), true)
  assert.equal(await a.service.didLog(), g.text)
  assert.equal(stock.size(), 1)
  assert.deepEqual(await stock.connect().read(SELF(g)), { log: g.text, index: 0 })
  assert.deepEqual(a.k.signs(), [], 'opening signs nothing')
  // the effects of a first opening, in order: find the head's login key, hold the update keys, install, hold all three again
  assert.deepEqual(a.k.calls, ['auth 0', 'update 0', 'update 1', 'auth 0', 'update 0', 'update 1'])
  assert.equal(a.gate.transacts, 1)
  // a log without its final newline is kept with it: later entries are appended to the text
  const stock2 = memoryLoginStock(), b = instance(g, stock2)
  await b.service.open({ log: g.text.slice(0, -1) })
  assert.equal(await b.service.didLog(), g.text)
})

test('a log that is not the log of the DID, that does not verify, or whose keys are not the service\'s is not installed', async () => {
  const g = await genesisOf(), other = await genesisOf('another service'), stock = memoryLoginStock()
  const a = instance(g, stock)
  await assert.rejects(a.service.open({ log: other.text }), /does not verify as the log of/)
  await assert.rejects(a.service.open({ log: 'not a log' }), /does not verify as the log of/)
  const broken = JSON.parse(JSON.stringify(g.log)); broken[0].versionTime = iso(T0 - 61_000)
  await assert.rejects(a.service.open({ log: toJsonl(broken) }), /does not verify as the log of/)
  // a log whose head lies further ahead than the clock tolerates
  const ahead = await genesisOf('service', iso(T0 + 301_000))
  await assert.rejects(instance(ahead, stock).service.open({ log: ahead.text }), /does not verify/)
  // the right log, the keys of someone else
  const b = instance(g, stock, { who: 'stranger' })
  await assert.rejects(b.service.open({ log: g.text }), /the head names none of the service keys/)
  // the login key fits, the commitment is to a key that is not update(1)
  const odd = await create({ profile: webvh(HOST), updateKey: signerOf(await keyOf('service update 0')), next: [await pub('service update 7')], authKey: await pub('service auth 0'), time: iso(T0 - 60_000) })
  const c = instance({ did: odd[0].state.id }, stock)
  await assert.rejects(c.service.open({ log: toJsonl(odd) }), /the head names none of the service keys/)
  for (const bad of [7, {}, null]) await assert.rejects(a.service.open({ log: bad }), TypeError)
  await assert.rejects(a.service.open('log'), TypeError)
  assert.equal(stock.size(), 0, 'nothing was installed')
  assert.equal(a.gate.transacts + b.gate.transacts + c.gate.transacts, 0, 'and no step was begun')
})

test('opening again: the log kept holds; a log handed in must be it or a beginning of it; the keys are held against the head', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  assert.equal((await a.service.rotateKey()).kind, 'published')
  const kept = await a.service.didLog()
  // a second instance, with nothing but the store
  const b = instance(g, stock)
  const state = await b.service.open()
  assert.deepEqual([state.versions, state.deactivated], [2, false])
  assert.deepEqual(b.k.calls, ['auth 1', 'update 1', 'update 2'], 'the keys of the index kept, against the head')
  // the first entry handed in again (a start script that always passes it): the log kept continues it
  assert.equal((await instance(g, stock).service.open({ log: g.text })).versions, 2)
  assert.equal((await instance(g, stock).service.open({ log: kept })).versions, 2)
  // a log that is longer than the one kept, and one that forks from it, are refused; the row stays
  const entries = kept.trimEnd().split('\n').map((l) => JSON.parse(l))
  const longer = await rotate(entries, { profile: webvh(HOST), signer: signerOf(await keyOf('service update 2')), next: [await pub('service update 3')], authKey: await pub('service auth 2'), time: iso(T0 + 5000) })
  await assert.rejects(instance(g, stock).service.open({ log: toJsonl(longer) }), /not the log kept, nor a beginning of it/)
  const fork = await rotate(g.log, { profile: webvh(HOST), signer: signerOf(await keyOf('service update 1')), next: [await pub('service update 2')], authKey: await pub('service auth 1'), time: iso(T0 + 9000) })
  await assert.rejects(instance(g, stock).service.open({ log: toJsonl(fork) }), /not the log kept, nor a beginning of it/)
  assert.equal(await a.service.didLog(), kept)
  // an instance with other keys does not open on the log kept
  await assert.rejects(instance(g, stock, { who: 'stranger' }).service.open(), /the login key of the head is not keys.auth\(1\)/)
  // a row that is not one this module wrote is a defect, not a log
  const raw = stock.connect()
  await raw.transact([SELF(g)], () => ({ [SELF(g)]: { log: kept, index: 'one' } }))
  await assert.rejects(instance(g, stock).service.open(), /not one this module wrote/)
  await assert.rejects(instance(g, stock).service.didLog(), /not one this module wrote/)
})

test('two first openings at once land at one log; an opening whose step ends unknown is opened again and finds what holds', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const a = instance(g, stock), b = instance(g, stock)
  // both have read "no row" before either installs
  const hold = pause(); let waiting = 0
  a.gate.transact = b.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait() }
  const [ra, rb] = await Promise.all([a.service.open({ log: g.text }), b.service.open({ log: g.text })])
  assert.deepEqual(ra, rb)
  assert.equal(stock.size(), 1)
  // the second one handed in a longer log: the one installed first holds, and the longer one is refused
  const stock2 = memoryLoginStock(), c = instance(g, stock2), d = instance(g, stock2)
  const longer = toJsonl(await rotate(g.log, { profile: webvh(HOST), signer: signerOf(await keyOf('service update 1')), next: [await pub('service update 2')], authKey: await pub('service auth 1'), time: iso(T0) }))
  const hold2 = pause(); let first = true
  d.gate.transact = async () => { if (first) { first = false; await hold2.wait() } }
  const late = d.service.open({ log: longer })
  await hold2.reached
  await c.service.open({ log: g.text })
  hold2.open()
  await assert.rejects(late, /not the log kept, nor a beginning of it/)
  assert.equal(await c.service.didLog(), g.text)

  for (const how of ['unknown-written', 'unknown-lost', 'failed']) {
    const st = memoryLoginStock(), e = instance(g, st)
    st.plan.push(how)
    await assert.rejects(e.service.open({ log: g.text }), (err) => err instanceof LoginStoreError && err.code === (how === 'failed' ? 'failed' : 'unknown'))
    assert.equal(st.size(), how === 'unknown-written' ? 1 : 0)
    assert.equal((await e.service.open({ log: g.text })).head, g.log[0].versionId, how)
    assert.equal(await e.service.didLog(), g.text)
  }
})

test('a key change: one entry by the committed update key, the next login key in the document; what was served stays as it was served', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.calls.length = 0; a.gate.transacts = 0
  const r = await a.service.rotateKey()
  assert.equal(r.kind, 'published')
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual(a.k.calls, ['update 1', 'update 2', 'auth 1', 'sign update 1'], 'the effects of one key change, in order')
  assert.equal(a.gate.transacts, 1)
  const facts = await served(a.service, g)
  assert.deepEqual([facts.versions, facts.head, facts.deactivated], [2, r.head, false])
  assert.deepEqual(facts.keys.map((k) => k.multikey), [multikey(await pub('service auth 1'))])
  assert.equal((await a.service.didLog()).startsWith(g.text), true, 'the first entry is the text that was installed')
  assert.deepEqual((await stock.connect().read(SELF(g))).index, 1)
  // again, from the new head; the entry is at least a second after the one before
  const r2 = await a.service.rotateKey()
  assert.deepEqual([r2.kind, r2.versions], ['published', 3])
  const lines = (await a.service.didLog()).trimEnd().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(lines.map((e) => e.versionTime), [iso(T0 - 60_000), iso(T0), iso(T0 + 1000)])
  assert.equal((await instance(g, stock).service.open()).versions, 3, 'another instance opens on it')
  // a first entry the operator serialized in another member order and with a blank stays as those bytes under the entries added
  const other = g.log.map((e) => JSON.stringify(Object.fromEntries(Object.entries(e).reverse())) + ' \n').join('')
  assert.notEqual(other, g.text)
  const stock2 = memoryLoginStock(), b = instance(g, stock2)
  await b.service.open({ log: other })
  assert.equal((await b.service.rotateKey()).kind, 'published')
  assert.equal((await b.service.didLog()).startsWith(other), true)
  assert.equal((await served(b.service, g)).versions, 2)
})

test('the deactivation is an end state: the log is served, opening succeeds, nothing changes any more and no key is called', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.calls.length = 0
  const r = await a.service.deactivate()
  assert.deepEqual([r.kind, r.versions, r.deactivated], ['published', 3, true])
  assert.deepEqual(a.k.calls, ['update 1', 'sign update 1', 'sign update 1'], 'one key, two entries (the first turns pre-rotation off)')
  const facts = await served(a.service, g)
  assert.deepEqual([facts.deactivated, facts.keys.length, facts.head], [true, 0, r.head])
  a.k.calls.length = 0
  const b = instance(g, stock)
  for (const s of [a, b]) {
    assert.deepEqual(await s.service.open(), { did: g.did, head: r.head, versions: 3, deactivated: true })
    assert.deepEqual(await s.service.rotateKey(), { kind: 'deactivated' })
    assert.deepEqual(await s.service.deactivate(), { kind: 'deactivated' })
    assert.deepEqual(s.k.calls, [], 'nothing of the keys is called for a deactivated service')
  }
  // the first entry handed in again still opens; a deactivated log can be the first one installed
  assert.equal((await instance(g, stock).service.open({ log: g.text })).deactivated, true)
  const fresh = memoryLoginStock(), c = instance(g, fresh, { who: 'stranger' })
  assert.equal((await c.service.open({ log: await a.service.didLog() })).deactivated, true)
  assert.deepEqual(c.k.calls, [])
})

test('E12, two instances: of two changes built on one head one is kept, the other is not published; the log never forks', async () => {
  for (const [first, second] of [['rotateKey', 'rotateKey'], ['rotateKey', 'deactivate'], ['deactivate', 'rotateKey']]) {
    const g = await genesisOf(), stock = memoryLoginStock()
    const a = instance(g, stock), b = instance(g, stock)
    await a.service.open({ log: g.text }); await b.service.open()
    // both have read the head and signed before either publishes
    const hold = pause(); let waiting = 0
    const order = []
    a.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait(); order.push('a') }
    b.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait(); order.push('b') }
    const [ra, rb] = await Promise.all([a.service[first](), b.service[second]()])
    assert.deepEqual([ra.kind, rb.kind], order[0] === 'a' ? ['published', 'moved'] : ['moved', 'published'], `${first}, ${second}`)
    const won = ra.kind === 'published' ? ra : rb
    const facts = await served(a.service, g, T0 + 5000)
    assert.deepEqual([facts.head, facts.versions], [won.head, won.versions], 'what is served is the one that was kept')
    assert.equal(facts.versionIds[0], g.log[0].versionId)
    assert.equal(a.k.signs().length > 0 && b.k.signs().length > 0, true, 'both had signed')
    // the one that lost builds on what holds now
    a.gate.transact = b.gate.transact = null
    const again = await (ra.kind === 'moved' ? a.service[first]() : b.service[second]())
    assert.equal(again.kind, won.deactivated ? 'deactivated' : 'published')
    if (again.kind === 'published') assert.equal((await served(b.service, g, T0 + 5000)).versionIds[won.versions - 1], won.head, 'it continues the one kept')
  }
})

test('S8, one instance: its calls run one after the other; after its deactivation nothing of the keys is called', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.calls.length = 0
  // a key change that is under way (its signature waits), then a deactivation, a key change and an opening
  const hold = pause()
  a.k.hooks.sign = async (which) => { a.k.hooks.sign = null; assert.equal(which, 'update 1'); await hold.wait() }
  const r1 = a.service.rotateKey()
  await hold.reached
  const r2 = a.service.deactivate(), r3 = a.service.rotateKey(), r4 = a.service.open()
  const s2 = settled(r2)
  await turns()
  assert.deepEqual(a.k.calls, ['update 1', 'update 2', 'auth 1', 'sign update 1'], 'the deactivation has not begun: it waits for the call before it')
  assert.equal(s2.done, false, 'a signature that does not answer holds up the deactivation of this instance')
  hold.open()
  assert.deepEqual([(await r1).kind, (await r2).kind, (await r3).kind], ['published', 'published', 'deactivated'])
  assert.equal((await r4).deactivated, true)
  // the deactivation was built on the head the key change published: no `moved` within one instance
  assert.deepEqual(a.k.calls, ['update 1', 'update 2', 'auth 1', 'sign update 1', 'update 2', 'sign update 2', 'sign update 2'])
  assert.equal((await served(a.service, g, T0 + 5000)).versions, 4)
})

test('S8, one instance: a call that fails does not hold up the next one', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.hooks.sign = async () => { a.k.hooks.sign = null; throw new Error('the HSM is away') }
  const r1 = a.service.rotateKey(), r2 = a.service.deactivate()
  await assert.rejects(r1, (e) => /the signer failed/.test(e.message) && /the HSM is away/.test(e.cause?.message))
  assert.deepEqual([(await r2).kind, (await r2).versions], ['published', 3], 'the deactivation ran, on the head that still holds')
  // a store that fails a step, and one whose end is not known: the call rejects, the next one reads what holds
  const st = memoryLoginStock(), b = instance(g, st)
  await b.service.open({ log: g.text })
  st.plan.push('failed')
  await assert.rejects(b.service.rotateKey(), (e) => e instanceof LoginStoreError && e.code === 'failed')
  assert.equal(await b.service.didLog(), g.text)
  st.plan.push('unknown-written')
  await assert.rejects(b.service.rotateKey(), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  const next = await b.service.rotateKey()
  assert.deepEqual([next.kind, next.versions], ['published', 3], 'the change of unknown end was kept, and the next one continues it')
  st.plan.push('unknown-lost')
  await assert.rejects(b.service.deactivate(), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal((await b.service.open()).versions, 3, 'the change of unknown end was lost, and the log is as before')
})

test('across two instances the queue does not reach: a key is still called after another instance deactivated, and nothing of it is published', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const a = instance(g, stock), b = instance(g, stock)
  await a.service.open({ log: g.text }); await b.service.open()
  b.k.calls.length = 0
  // b has read the head and asks for its key; a deactivates; only then b signs
  const hold = pause()
  b.k.hooks.key = async () => { b.k.hooks.key = null; await hold.wait() }
  const rb = b.service.rotateKey()
  await hold.reached
  const ra = await a.service.deactivate()
  hold.open()
  assert.deepEqual(await rb, { kind: 'moved' })
  assert.deepEqual(b.k.signs(), ['sign update 1'], 'the named limit: the signature was made, after the deactivation')
  assert.equal((await served(b.service, g, T0 + 5000)).head, ra.head)
  b.k.calls.length = 0
  assert.deepEqual(await b.service.rotateKey(), { kind: 'deactivated' })
  assert.deepEqual(b.k.calls, [])
})

test('nothing signs with a key the head does not name: keys that are not the committed ones end a change before a signature', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  // an instance that was never opened, with the keys of someone else
  const b = instance(g, stock, { who: 'stranger' })
  await assert.rejects(b.service.rotateKey(), /does not commit to keys.update\(1\)/)
  await assert.rejects(b.service.deactivate(), /does not commit to keys.update\(1\)/)
  assert.deepEqual(b.k.signs(), [])
  assert.equal(b.gate.transacts, 0)
  // keys that answer something that is no signing capability
  for (const answer of [null, {}, { publicKey: new Uint8Array(31), sign: async () => new Uint8Array(64) }, { publicKey: new Uint8Array(32) }]) {
    const c = createLoginService({ did: g.did, keys: { update: () => answer, auth: () => answer }, now: () => T0, store: stock.connect() })
    await assert.rejects(c.rotateKey(), (e) => e instanceof TypeError && /answered no signing capability/.test(e.message))
  }
  // before any opening there is nothing to change
  const empty = instance(g, memoryLoginStock())
  await assert.rejects(empty.service.rotateKey(), /no log is kept/)
  await assert.rejects(empty.service.deactivate(), /no log is kept/)
  assert.deepEqual(empty.k.calls, [])
  assert.equal(await a.service.didLog(), g.text)
})

test('the keys are the caller\'s object: its methods are read once and called on it; a key changed after it was answered changes nothing', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), inner = keysOf()
  const keys = {
    tag: 'mine',
    async update (n) { assert.equal(this.tag, 'mine'); return inner.keys.update(n) },
    async auth (n) { assert.equal(this.tag, 'mine'); return inner.keys.auth(n) },
  }
  const s = createLoginService({ did: g.did, keys, now: () => T0, store: stock.connect() })
  keys.update = keys.auth = () => { throw new Error('read again') }
  await s.open({ log: g.text })
  // a provider that overwrites the public key it answered once it is asked for the next key: the key that was held
  // against the head is the one that is written
  let before = null
  const zeroing = { update: async (n) => { before?.fill(0); const k = await inner.keys.update(n); before = k.publicKey; return k }, auth: (n) => inner.keys.auth(n) }
  const z = createLoginService({ did: g.did, keys: zeroing, now: () => T0, store: stock.connect() })
  assert.equal((await z.rotateKey()).kind, 'published')
  await served(z, g)
})

test('the clock: an entry the service\'s clock would refuse is not signed; a clock set back before the step publishes nothing', async () => {
  // the head lies 299 s ahead of the clock (still verifies): the two entries of a deactivation would end 301 s ahead
  const g = await genesisOf('service', iso(T0 + 299_000)), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.calls.length = 0
  assert.deepEqual(await a.service.deactivate(), { kind: 'early', from: T0 + 1000 })
  assert.deepEqual(a.k.signs(), [], 'nothing was signed')
  assert.equal(a.gate.transacts, 1, 'and no step begun (the one of the opening)')
  // one entry ends 300 s ahead: it holds
  assert.equal((await a.service.rotateKey()).kind, 'published')
  // a clock that is set back between the check and the step
  const h = await genesisOf('service', iso(T0 + 200_000)), stock2 = memoryLoginStock(), b = instance(h, stock2)
  await b.service.open({ log: h.text })
  b.gate.transact = async () => { b.clock.now = T0 - 150_000 }
  assert.deepEqual(await b.service.rotateKey(), { kind: 'early', from: T0 + 201_000 - 300_000 })
  assert.equal(await b.service.didLog(), h.text, 'nothing was published')
  // at a clock the log kept does not verify at, nothing is changed
  b.gate.transact = null
  b.clock.now = T0 - 200_000
  await assert.rejects(b.service.rotateKey(), /the log kept does not verify at the service's clock/)
  b.clock.now = () => NaN
  await assert.rejects(b.service.rotateKey(), TypeError)
  // an opening whose clock is set back before its step installs nothing
  const stock3 = memoryLoginStock(), c = instance(h, stock3)
  c.gate.transact = async () => { c.clock.now = T0 - 150_000 }
  await assert.rejects(c.service.open({ log: h.text }), /lies in the future at the time of the step/)
  assert.equal(stock3.size(), 0)
})

test('the row of the service is no row a sweep removes, and it stands beside the rows of the verifier of the same service', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  const audience = 'decentralized_identifier:' + g.did
  let n = 0
  const verifier = createVerifier({ profile: vh, audience, now: () => T0 + 10 * 86_400_000, store: stock.connect(), random: (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b } })
  const early = createVerifier({ profile: vh, audience, now: () => T0, store: stock.connect(), random: (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b } })
  await early.issueNonce()
  assert.equal(stock.size(), 2)
  assert.equal(await verifier.sweep(), 1, 'the nonce went')
  assert.equal(await a.service.didLog(), g.text)
  assert.equal(a.core.selfKey, SELF(g))
  assert.equal(a.core.clientId, audience)
})

/** A log of two entries whose second one has the document `doc(did)` and the keys of index 1. */
async function withDocument (doc) {
  const g = await genesisOf()
  const u1 = await keyOf('service update 1')
  const state = doc(g.did, multikey(await pub('service auth 1')))
  const log = await append(g.log, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [await keyHash(multikey(await pub('service update 2')))] }, state, signer: signerOf(u1), time: iso(T0 - 30_000) })
  return { did: g.did, text: toJsonl(log) }
}
const method = (did, id, mk) => ({ id, type: 'Multikey', controller: did, publicKeyMultibase: mk })

test('a head the service cannot use is not installed: a login key that is not #key-1, a document a key change cannot continue', async () => {
  // the control: the same construction with the document a key change writes opens, with index 1
  const fine = await withDocument((did, mk) => ({ '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'], id: did, verificationMethod: [method(did, `${did}#key-1`, mk)], authentication: [`${did}#key-1`] }))
  const st = memoryLoginStock()
  assert.equal((await instance(fine, st).service.open({ log: fine.text })).versions, 2)
  assert.equal((await st.connect().read(SELF(fine))).index, 1)
  // a valid log with the service's own keys, whose one login key has another id: the wallet reads a request by #key-1
  const other = await withDocument((did, mk) => ({ '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'], id: did, verificationMethod: [method(did, `${did}#other`, mk)], authentication: [`${did}#other`] }))
  // a second verification method beside the login key: a key change would not know what it replaces
  const two = await withDocument((did, mk) => ({ '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'], id: did, verificationMethod: [method(did, `${did}#key-1`, mk), method(did, `${did}#extra`, mk)], authentication: [`${did}#key-1`] }))
  for (const [g, why] of [[other, /does not name exactly one login key, #key-1/], [two, /a key change cannot continue the head/]]) {
    const stock = memoryLoginStock(), a = instance(g, stock)
    assert.equal((await verifyService(g.did, g.text, new Date(T0))).ok, true, 'the log itself verifies')
    await assert.rejects(a.service.open({ log: g.text }), why)
    assert.deepEqual([stock.size(), a.gate.transacts, a.k.calls.length], [0, 0, 0], 'nothing installed, no step, no key asked')
    // and where a row holds such a log all the same (written by something else), the service does not open on it
    await stock.connect().transact([SELF(g)], () => ({ [SELF(g)]: { log: g.text, index: 1 } }))
    await assert.rejects(a.service.open(), why)
  }
})

test('the index of a first opening is the first number whose three keys are the head\'s, not the first whose login key is', async () => {
  // a provider that answers the same login key for 0 and 1 (each number still answers one key)
  const inner = keysOf()
  const keys = { update: (n) => inner.keys.update(n), auth: (n) => inner.keys.auth(n === 1 ? 0 : n) }
  const g = await genesisOf(), stock = memoryLoginStock()
  const a = createLoginService({ did: g.did, keys, now: () => T0, store: stock.connect() })
  await a.open({ log: g.text })
  assert.equal((await a.rotateKey()).kind, 'published')
  const exported = await a.didLog()
  const fresh = memoryLoginStock()
  const b = createLoginService({ did: g.did, keys, now: () => T0, store: fresh.connect() })
  assert.equal((await b.open({ log: exported })).versions, 2)
  assert.equal((await fresh.connect().read(SELF(g))).index, 1)
  assert.equal((await b.rotateKey()).kind, 'published')
})

test('a log whose head fits more than one number of the keys is not installed: the next key change would depend on the store it was opened in', async () => {
  // a provider that answers one update key for 0, 1 and 2, and one login key for 0 and 1
  const inner = keysOf()
  const keys = { update: (n) => inner.keys.update(Math.max(n, 2)), auth: (n) => inner.keys.auth(Math.max(n, 1)) }
  const log = await create({ profile: webvh(HOST), updateKey: signerOf(await keyOf('service update 2')), next: [await pub('service update 2')], authKey: await pub('service auth 1'), time: iso(T0 - 60_000) })
  const g = { did: log[0].state.id, text: toJsonl(log) }
  const stock = memoryLoginStock()
  const a = createLoginService({ did: g.did, keys, now: () => T0, store: stock.connect() })
  // one entry: only the number 0 is asked, and it fits
  await a.open({ log: g.text })
  assert.equal((await a.rotateKey()).kind, 'published')
  assert.equal((await stock.connect().read(SELF(g))).index, 1)
  const exported = await a.didLog()
  // the same log and the same keys on an empty store: the numbers 0 and 1 both fit its head
  const fresh = memoryLoginStock()
  const b = createLoginService({ did: g.did, keys, now: () => T0, store: fresh.connect() })
  await assert.rejects(b.open({ log: exported }), /fits more than one number of the service keys \(0 and 1\)/)
  assert.equal(fresh.size(), 0, 'nothing was installed')
  // the store that made the change knows its number, and opens
  assert.equal((await createLoginService({ did: g.did, keys, now: () => T0, store: stock.connect() }).open({ log: exported })).versions, 2)
})

test('the clock, while a change is under way: asked as the key is about to sign; a clock that moves later makes no defect, the step decides', async () => {
  // the head lies 299 s ahead; the entry of a key change would lie 300 s ahead: at T0 it holds, a millisecond earlier it does not
  const g = await genesisOf('service', iso(T0 + 299_000))
  {
    // the clock is set back while the keys are asked: nothing is signed
    const stock = memoryLoginStock(), a = instance(g, stock)
    await a.service.open({ log: g.text })
    a.k.calls.length = 0
    a.k.hooks.key = async (which) => { if (which === 'update 2') a.clock.now = T0 - 1 }
    assert.deepEqual(await a.service.rotateKey(), { kind: 'early', from: T0 })
    assert.deepEqual(a.k.signs(), [])
    assert.equal(a.gate.transacts, 1, 'no step but the one of the opening')
  }
  {
    // the clock is set back after the signature was made: the continued log is no defect; the step says early
    const stock = memoryLoginStock(), a = instance(g, stock)
    await a.service.open({ log: g.text })
    a.k.hooks.sign = async () => { a.clock.now = T0 - 1 }
    assert.deepEqual(await a.service.rotateKey(), { kind: 'early', from: T0 })
    assert.deepEqual(a.k.signs(), ['sign update 1'])
    assert.equal(await a.service.didLog(), g.text)
    // and with the clock back where it was, the change is published
    a.k.hooks.sign = null; a.clock.now = T0
    assert.equal((await a.service.rotateKey()).kind, 'published')
  }
  {
    // between the two signatures of a deactivation: the second is not made, and nothing is published
    const h = await genesisOf('service', iso(T0 + 298_000)), stock = memoryLoginStock(), a = instance(h, stock)
    await a.service.open({ log: h.text })
    a.k.hooks.sign = async () => { a.clock.now = T0 - 1 }
    assert.deepEqual(await a.service.deactivate(), { kind: 'early', from: T0 })
    assert.deepEqual(a.k.signs(), ['sign update 1'], 'the first of the two was made, the second refused')
    assert.equal(await a.service.didLog(), h.text)
  }
  {
    // a clock that gives no time as a key is about to sign is the clock's error, not the signer's; nothing is published
    for (const which of ['rotateKey', 'deactivate']) {
      const h = await genesisOf(), stock = memoryLoginStock(), a = instance(h, stock)
      await a.service.open({ log: h.text })
      let signed = 0
      a.k.hooks.sign = async () => { if (++signed === (which === 'deactivate' ? 1 : 0)) a.clock.now = 8.64e15 + 1 }
      if (which === 'rotateKey') a.k.hooks.key = async (k) => { if (k === 'auth 1') a.clock.now = 8.64e15 + 1 }
      await assert.rejects(a.service[which](), (e) => e instanceof TypeError && /the clock gave no time/.test(e.message), which)
      assert.equal(a.k.signs().length, which === 'deactivate' ? 1 : 0)
      assert.equal(await a.service.didLog(), h.text)
    }
  }
})

test('a clock that answers a time no log can be verified at decides nothing: a step with it writes nothing', async () => {
  const g = await genesisOf()
  for (const t of [Number.MAX_SAFE_INTEGER, 8.64e15 + 1, -1, 1.5]) {
    const stock = memoryLoginStock(), a = instance(g, stock)
    a.gate.transact = async () => { a.clock.now = t }
    await assert.rejects(a.service.open({ log: g.text }), (e) => e instanceof TypeError && /the clock gave no time/.test(e.message), String(t))
    assert.equal(stock.size(), 0, 'nothing was installed')
    a.gate.transact = null; a.clock.now = T0
    await a.service.open({ log: g.text })
    a.gate.transact = async () => { a.clock.now = t }
    await assert.rejects(a.service.rotateKey(), TypeError)
    assert.equal(await a.service.didLog(), g.text, 'nothing was published')
    // the verifier holds its clock the same way
    let n = 0
    const v = createVerifier({ profile: vh, audience: 'decentralized_identifier:' + g.did, now: () => t, store: stock.connect(), random: (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b } })
    await assert.rejects(v.issueNonce(), TypeError)
    assert.equal(stock.size(), 1)
  }
})

test('what is kept is what a wallet fetches: a log is installed and published only within the bytes a wallet reads, with room for its deactivation', async () => {
  const LIMIT = LOGIN_LIMITS.logBytes
  const bytes = (t) => new TextEncoder().encode(t).length
  const lines = (text) => text.trimEnd().split('\n')
  // a log of two entries, the first with blanks after it (JSON whitespace: the log verifies), up to a size
  const padded = (text, size) => { const [first, second] = lines(text); return first + ' '.repeat(size - bytes(text)) + '\n' + second + '\n' }
  /** the room a log keeps for its deactivation: twice its head's document as JSON.stringify writes it, and the bound beside it */
  const room = (text) => 2 * (bytes(JSON.stringify(JSON.parse(lines(text).at(-1)).state)) + ENTRY_BESIDE_DOCUMENT)
  const plain = await withDocument((did, mk) => ({ '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'], id: did, verificationMethod: [method(did, `${did}#key-1`, mk)], authentication: [`${did}#key-1`] }))
  // a head whose document the operator spelled shorter than did-log will write it: a hundred numbers as 1e6
  const spelled = await withDocument((did, mk) => ({ '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'], id: did, verificationMethod: [method(did, `${did}#key-1`, mk)], authentication: [`${did}#key-1`], sizes: Array(100).fill(1000000) }))
  assert.equal(spelled.text.includes('1000000,1000000'), true)
  spelled.text = spelled.text.replaceAll('1000000', '1e6')
  assert.equal((await verifyService(spelled.did, spelled.text, new Date(T0))).ok, true, 'the same document, spelled shorter')

  for (const g of [plain, spelled]) {
    const R = room(g.text)
    assert.equal(bytes(padded(g.text, LIMIT)), LIMIT)
    assert.equal((await verifyService(g.did, padded(g.text, LIMIT), new Date(T0))).ok, true)
    // longer than a wallet fetches; as long, and one byte short of the room for a deactivation: not installed
    for (const [size, why] of [[LIMIT + 1, /is not installed: the log is longer than/], [LIMIT, /is not installed: the log leaves no room/], [LIMIT - R + 1, /is not installed: the log leaves no room/]]) {
      const stock = memoryLoginStock(), a = instance(g, stock)
      await assert.rejects(a.service.open({ log: padded(g.text, size) }), why, String(size))
      assert.equal(stock.size(), 0)
    }
    // exactly the room: installed, no key change fits, and the deactivation right after the import does
    const stock = memoryLoginStock(), a = instance(g, stock)
    await a.service.open({ log: padded(g.text, LIMIT - R) })
    a.gate.transacts = 0
    assert.deepEqual(await a.service.rotateKey(), { kind: 'full' })
    assert.equal(a.gate.transacts, 0, 'no step was begun')
    const r = await a.service.deactivate()
    assert.deepEqual([r.kind, r.deactivated], ['published', true])
    const kept = await a.service.didLog()
    assert.equal(bytes(kept) <= LIMIT, true)
    await served(a.service, g, T0 + 5000)
    // the bound the room rests on: each entry of the deactivation is its document and less than the bound beside it
    for (const line of lines(kept).slice(2)) assert.equal(bytes(line) + 1 <= R / 2, true, `${bytes(line) + 1} <= ${R / 2}`)
  }

  // room for one key change and the deactivation after it, but not for a second key change
  const R = room(plain.text), entry = bytes(lines(plain.text)[1]) + 1
  const stock = memoryLoginStock(), a = instance(plain, stock)
  await a.service.open({ log: padded(plain.text, LIMIT - R - entry - 40) })
  assert.equal((await a.service.rotateKey()).kind, 'published')
  const kept = await a.service.didLog()
  assert.deepEqual(await a.service.rotateKey(), { kind: 'full' })
  assert.equal(await a.service.didLog(), kept)
  assert.equal((await a.service.deactivate()).kind, 'published')
  assert.equal(bytes(await a.service.didLog()) <= LIMIT, true)
})

test('a clock in a year a log cannot carry signs nothing', async () => {
  const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock)
  await a.service.open({ log: g.text })
  a.k.calls.length = 0
  a.clock.now = Date.UTC(10000, 0, 1)
  await assert.rejects(a.service.rotateKey(), /a time a log cannot carry/)
  await assert.rejects(a.service.deactivate(), /a time a log cannot carry/)
  // the last second of the year 9999: the second entry of a deactivation would lie in the year 10000
  a.clock.now = Date.UTC(10000, 0, 1) - 1000
  await assert.rejects(a.service.deactivate(), /a time a log cannot carry/)
  assert.deepEqual(a.k.signs(), [])
  assert.equal(await a.service.didLog(), g.text)
})

// ── orders ───────────────────────────────────────────────────────────────
// Three instances on one stock, each with a script of calls; every read and every step, every call of a key and
// every signature of every instance parks, and a seeded choice says which parked one goes on. Steps fail and end
// unknown at random; the clock jumps both ways, also further than a log is tolerated ahead; an opening hands in the
// first entry or a longer log of the operator's. What must hold in every order: what the stock holds after each
// move verifies as the log of the DID and is what it held before or a continuation of it (never back, never a
// fork); a change answered `published` is in the log from then on; a change answered `deactivated` called no key;
// an instance that published the deactivation, or was told of it, calls nothing of its keys afterwards.
// What it does not reach by its construction: two calls of one instance at once (each thread waits for its call;
// the two tests of S8 above hold the queue), a store that runs a change twice or confirms a commit late (the
// store's suite and the plan of the stock in memory: the write and its unknown end are one move here).
function lcg (seed) { let s = seed >>> 0; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 2 ** 32 * n) } }

async function runOrder (seed) {
  const rnd = lcg(seed)
  const g = await genesisOf(), stock = memoryLoginStock()
  const longer = toJsonl(await rotate(g.log, { profile: webvh(HOST), signer: signerOf(await keyOf('service update 1')), next: [await pub('service update 2')], authKey: await pub('service auth 1'), time: iso(T0 - 10_000) }))
  let running = 0, wake = null
  const parked = []
  const quiet = () => (running === 0 ? Promise.resolve() : new Promise((r) => { wake = r }))
  const settle = () => { if (--running === 0 && wake) { const w = wake; wake = null; w() } }
  const park = () => new Promise((r) => { parked.push(() => { running++; r() }); settle() })
  const clock = { now: T0 }
  const published = [], problems = [], ends = []
  const threads = [0, 1, 2].map((i) => {
    const inst = instance(g, stock, { clock })
    inst.gate.read = park
    inst.k.hooks.key = park
    inst.k.hooks.sign = park
    inst.gate.transact = async () => { await park(); const how = [undefined, undefined, undefined, 'failed', 'unknown-written', 'unknown-lost'][rnd(6)]; if (how) stock.plan.push(how) }
    const script = ['open-log', ...Array.from({ length: 4 }, () => ['rotateKey', 'rotateKey', 'deactivate', 'open', 'open-log', 'open-longer'][rnd(6)])]
    let quietFrom = null
    const thread = (async () => {
      for (const op of script) {
        await park()
        const asked = inst.k.calls.length
        try {
          const r = await (op === 'open-log' ? inst.service.open({ log: g.text }) : op === 'open-longer' ? inst.service.open({ log: longer }) : inst.service[op]())
          ends.push(r.kind ?? 'opened')
          if (r.kind === 'published') published.push(r.head)
          if (r.kind === 'deactivated' && inst.k.calls.length !== asked) problems.push(`${op} answered deactivated and had called ${inst.k.calls.slice(asked)}`)
          if (r.kind === 'deactivated' || r.deactivated) quietFrom ??= inst.k.calls.length
        } catch (e) {
          // the ends by a throw that an order can bring about: a step that failed or ended unknown; no log yet (the
          // installing step failed); a log handed in that is not the one kept; a clock a log does not verify at
          ends.push(e instanceof LoginStoreError ? e.code : 'thrown')
          if (!(e instanceof LoginStoreError) && !/no log is kept|not the log kept, nor a beginning of it|does not verify at the service's clock|does not verify as the log of|lies in the future at the time of the step/.test(e.message)) problems.push(`${op}: ${e.message}`)
        }
        if (quietFrom !== null && inst.k.calls.length !== quietFrom) problems.push(`instance ${i} called its keys after it knew of the deactivation: ${inst.k.calls.slice(quietFrom)}`)
      }
    })()
    running++
    thread.then(settle, (e) => { problems.push(String(e)); settle() })
    return thread
  })
  let before = null, seen = null
  const raw = stock.connect()
  for (;;) {
    await quiet()
    // what the stock holds now, against what it held before
    const row = await raw.read(SELF(g))
    if (row === undefined) { if (before !== null) problems.push('the row of the service is gone') } else if (row.log !== seen) {
      seen = row.log
      const check = await verifyService(g.did, row.log, new Date(T0 + 3_600_000))
      // a text that was written in this move was written at the clock of this move: it verifies at that clock too
      if (!(await verifyService(g.did, row.log, new Date(clock.now))).ok) problems.push(`a log was written that does not verify at the clock of its step (${clock.now - T0} ms)`)
      if (!check.ok) problems.push(`the log kept does not verify: ${check.reason}`)
      else {
        const facts = serviceOf(check.service)
        if (before !== null && !(before.versions <= facts.versions && facts.versionIds[before.versions - 1] === before.head)) problems.push('the log kept went back or forked')
        if (before !== null && before.deactivated) problems.push('a deactivated log was continued')
        before = facts
      }
    }
    for (const head of published) if (!before?.versionIds.includes(head)) problems.push('a change answered published is not in the log kept')
    if (parked.length === 0) break
    // the clock moves, both ways, now and then further than a head is tolerated ahead
    clock.now = T0 + [0, 0, 0, 2000, -3000, 200_000, -400_000][rnd(7)]
    parked.splice(rnd(parked.length), 1)[0]()
  }
  await Promise.all(threads)
  stock.plan.length = 0
  return { problems, versions: before?.versions ?? 0, ends }
}

test('orders: three instances, every read and step in a drawn order, steps that fail or end unknown: the log never goes back and never forks', async () => {
  let longest = 0
  const seen = {}
  for (let seed = 1; seed <= 30; seed++) {
    const r = await runOrder(seed)
    assert.deepEqual(r.problems, [], `seed ${seed}`)
    longest = Math.max(longest, r.versions)
    for (const end of r.ends) seen[end] = (seen[end] ?? 0) + 1
  }
  assert.equal(longest >= 3, true, 'the orders drawn do change the log')
  // every end a call can come to was drawn
  for (const end of ['opened', 'published', 'moved', 'early', 'deactivated', 'failed', 'unknown', 'thrown']) assert.equal(seen[end] > 0, true, `${end}: ${JSON.stringify(seen)}`)
})
