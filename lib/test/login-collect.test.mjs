// login/attempts: handing the admitted login to the browser. One step hands over, at most once per attempt (S3),
// only where the identifier still stands at that step (S4), never after a closing that was written (S5), only
// within the time from the admission, and only to the call that is entitled: an id, a code, a way or a binding
// that is not the attempt's changes nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deactivate, vh } from '../dist/did-log.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { createLoginService, CODE_LIFETIME_MS, PICKUP_LIFETIME_MS } from '../dist/login/attempts.js'
import { genesis, change, signerOf } from './did-log-fixture.mjs'
import { T0, genesisOf, pause, instance, scope, rowsOf, opened, answerOf, drawnBytes, madeId } from './login-service-world.mjs'
import { PNG } from './login-pictures.mjs'

const idOf = (person) => person.log[0].state.id
const headOf = (person) => person.log[person.log.length - 1].versionId
/** a service, an attempt, and a login admitted for it */
async function admitted (mode = 'cross-device', o = {}) {
  const { g, stock, a } = await opened(o)
  const started = await a.service.start(mode, o.binding ? { binding: o.binding } : undefined)
  const person = o.person ?? await genesis(vh, o.who ?? 'owner')
  const received = await a.service.receive(await answerOf(a.service, g, started, person, { claims: { name: 'Ada' } }))
  assert.equal(received.kind, 'admitted')
  a.k.calls.length = 0; a.gate.transacts = 0; a.gate.reads = 0
  return { g, stock, a, started, person, code: received.code }
}
/** another login of a person (or of what a thief made of the person's identifier) at the same service */
const loginOf = async (a, g, who) => { const s = await a.service.start('cross-device'); return a.service.receive(await answerOf(a.service, g, s, who)) }

test('collect: nothing while the attempt waits; then the admitted login, once; what stays says that it was handed out, and no more', async () => {
  const { g, stock, a } = await opened()
  const started = await a.service.start('cross-device')
  assert.deepEqual(await a.service.collect(started.attempt), { kind: 'pending' })
  await a.service.receive({ state: started.state, error: 'user_cancelled' })
  assert.deepEqual(await a.service.collect(started.attempt), { kind: 'pending', notice: 'user_cancelled' })
  const person = await genesis(vh, 'owner')
  assert.equal((await a.service.receive(await answerOf(a.service, g, started, person, { claims: { name: 'Ada' } }))).kind, 'admitted')
  a.gate.reads = 0; a.gate.transacts = 0; a.k.calls.length = 0
  const r = await a.service.collect(started.attempt)
  assert.deepEqual(r, { kind: 'login', did: idOf(person), versionId: headOf(person), name: 'Ada' })
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual([a.gate.reads, a.gate.transacts, a.k.calls.length], [2, 1, 0], 'two reads, one step, no key')
  const row = (await rowsOf(stock, g, started)).attempt
  assert.deepEqual([row.handed, row.admitted], [true, { did: idOf(person), versionId: headOf(person), at: T0 }], 'the name does not lie about')
  // no second time, by either way; the row is one the other calls still read
  assert.deepEqual(await a.service.collect(started.attempt), { kind: 'gone' })
  assert.deepEqual(await a.service.redeem(started.attempt, madeId('code', '1.0', drawnBytes(9))), { kind: 'unknown' })
  assert.deepEqual(await a.service.receive({ state: started.state, error: 'x' }), { kind: 'closed' })
  assert.deepEqual(await a.service.forget(started.attempt), { kind: 'forgotten' })
  assert.deepEqual(await a.service.collect(started.attempt), { kind: 'gone' })
  // an attempt that ran out without an answer has nothing to wait for
  const empty = await a.service.start('cross-device')
  a.clock.now = empty.expiresAt
  assert.deepEqual(await a.service.collect(empty.attempt), { kind: 'gone' })
})

test('redeem: the code of the admission, once, on the same device; the code goes with it', async () => {
  const { g, stock, a, started, person, code } = await admitted('same-device')
  const C = `${scope(g)}code/${code}`
  const r = await a.service.redeem(started.attempt, code)
  assert.deepEqual(r, { kind: 'login', did: idOf(person), versionId: headOf(person), name: 'Ada' })
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual([a.gate.reads, a.gate.transacts], [2, 1])
  assert.equal(await stock.connect().read(C), undefined)
  const row = (await rowsOf(stock, g, started)).attempt
  assert.deepEqual([row.handed, row.admitted], [true, { did: idOf(person), versionId: headOf(person), at: T0 }])
  assert.deepEqual(await a.service.redeem(started.attempt, code), { kind: 'unknown' }, 'the code names nothing any more')
  // each way is the way of its attempts: an attempt of the same device is not collected, one of another device not redeemed
  const { a: b, started: s2, code: c2 } = await admitted('same-device')
  assert.deepEqual(await b.service.collect(s2.attempt), { kind: 'unknown' })
  assert.equal((await b.service.redeem(s2.attempt, c2)).kind, 'login')
})

test('the time a login can be picked up in runs from its admission, not from the start, half-open, by the clock of the step: 300 s on another device, 60 s for the code', async () => {
  for (const [mode, lifetime] of [['cross-device', PICKUP_LIFETIME_MS], ['same-device', CODE_LIFETIME_MS]]) {
    // started at T0, admitted 100 s later: a time counted from the start would end 100 s too early
    const { g, stock, a } = await opened()
    const started = await a.service.start(mode)
    const answer = await answerOf(a.service, g, started, await genesis(vh, 'owner'), { claims: { name: 'Ada' } })
    const at = T0 + 100_000
    a.clock.now = at
    const { code } = await a.service.receive(answer)
    assert.equal((await rowsOf(stock, g, started)).attempt.admitted.at, at)
    const take = () => (mode === 'cross-device' ? a.service.collect(started.attempt) : a.service.redeem(started.attempt, code))
    const before = JSON.stringify(await rowsOf(stock, g, started))
    // from the admission (included) to the lifetime after it (excluded): outside it, nothing, and nothing written
    for (const now of [at + lifetime, at + lifetime + 1, at - 1, T0, at + 86_400_000]) {
      a.clock.now = now
      a.gate.writes.length = 0
      assert.deepEqual(await take(), { kind: 'gone' }, `${mode} ${now - at}`)
      assert.deepEqual(a.gate.writes.flat(), [], 'the step wrote no row')
      assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before, 'it is said of that moment')
    }
    a.clock.now = at + lifetime - 1
    assert.equal((await take()).kind, 'login', `${mode}: the last millisecond, ${lifetime - 1} ms after the admission and ${lifetime - 1 + 100_000} ms after the start`)
  }
  // and the first one: the moment of the admission itself
  const { a, started } = await admitted()
  assert.equal((await a.service.collect(started.attempt)).kind, 'login')
})

test('only the call that is entitled changes anything: another binding, another attempt\'s code, an id that names nothing leave the login where it is', async () => {
  const { g, stock, a, started, person, code } = await admitted('same-device', { binding: 'cookie-1' })
  const other = await a.service.start('same-device', { binding: 'cookie-2' })
  const second = await a.service.receive(await answerOf(a.service, g, other, await genesis(vh, 'someone else')))
  const before = JSON.stringify([await rowsOf(stock, g, started), await rowsOf(stock, g, other), await stock.connect().read(`${scope(g)}code/${code}`)])
  // nothing changed: the rows are as they were, and no run of a step handed the store a row (a row written back
  // as it was would read the same)
  const unchanged = async (what) => {
    assert.equal(JSON.stringify([await rowsOf(stock, g, started), await rowsOf(stock, g, other), await stock.connect().read(`${scope(g)}code/${code}`)]), before, what)
    assert.deepEqual(a.gate.writes.flat(), [], `${what}: an empty set of writes`)
  }
  a.gate.writes.length = 0
  // another binding, none, one of another kind
  for (const o of [{ binding: 'cookie-2' }, {}, undefined, null, { binding: 7 }, { get binding () { throw new Error('getter') } }]) {
    assert.deepEqual(await a.service.redeem(started.attempt, code, o), { kind: 'refused' })
    await unchanged('binding')
  }
  // the code of this attempt with the id of another one (two tabs whose ways back crossed), and the other way round
  assert.deepEqual(await a.service.redeem(other.attempt, code, { binding: 'cookie-2' }), { kind: 'unknown' })
  assert.deepEqual(await a.service.redeem(started.attempt, second.code, { binding: 'cookie-1' }), { kind: 'unknown' })
  // ids and codes that name nothing, or are of no form (no read at all)
  assert.deepEqual(await a.service.redeem(madeId('attempt', '9.0', drawnBytes(1)), code, { binding: 'cookie-1' }), { kind: 'unknown' })
  assert.deepEqual(await a.service.redeem(started.attempt, madeId('code', '9.0', drawnBytes(1)), { binding: 'cookie-1' }), { kind: 'unknown' })
  assert.deepEqual(await a.service.collect(started.state, { binding: 'cookie-1' }), { kind: 'unknown' })
  await unchanged('ids')
  for (const bad of [undefined, null, 7, '', 'x', started.attempt + 'x', { toString: () => started.attempt }]) {
    a.gate.reads = 0
    assert.deepEqual(await a.service.redeem(bad, code, { binding: 'cookie-1' }), { kind: 'unknown' })
    assert.deepEqual(await a.service.redeem(started.attempt, bad, { binding: 'cookie-1' }), { kind: 'unknown' })
    assert.deepEqual(await a.service.collect(bad, { binding: 'cookie-1' }), { kind: 'unknown' })
    assert.equal(a.gate.reads, 0, String(bad))
  }
  for (const given of [undefined, null, 7, new Proxy({}, { get () { throw new Error('getter') } })]) assert.deepEqual(await a.service.collect(given, given), { kind: 'unknown' })
  await unchanged('forms')
  // after all of that both logins are handed to the browsers that began them (the control: this one does write)
  assert.deepEqual(await a.service.redeem(started.attempt, code, { binding: 'cookie-1' }), { kind: 'login', did: idOf(person), versionId: headOf(person), name: 'Ada' })
  assert.deepEqual(a.gate.writes.flat().sort(), [`${scope(g)}attempt/${started.state}`, `${scope(g)}code/${code}`].sort())
  assert.equal((await a.service.redeem(other.attempt, second.code, { binding: 'cookie-2' })).kind, 'login')
  // an attempt begun without a binding is picked up by its id alone, whatever binding comes with it
  const { a: b, started: bare } = await admitted()
  assert.equal((await b.service.collect(bare.attempt, { binding: 'anything' })).kind, 'login')
})

test('S4: the identifier is asked about in the step that hands over: contested or deactivated by then, no login, now or later; a key change is none of that', async () => {
  // a key change that came in through another login: the login is handed out, under the head it was admitted with
  {
    const { g, a, started, person } = await admitted()
    assert.equal((await loginOf(a, g, await change(person, 'owner', 1, 1))).kind, 'admitted')
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'login', did: idOf(person), versionId: headOf(person), name: 'Ada' })
  }
  // a second continuation of the first entry (through another attempt): contested
  {
    const { g, stock, a, started, person } = await admitted()
    assert.equal((await loginOf(a, g, await change(person, 'owner', 1, 1))).kind, 'admitted')
    assert.equal((await loginOf(a, g, await change(person, 'thief', 1, 2))).didLogResult, 'contested')
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'blocked' })
    const row = (await rowsOf(stock, g, started)).attempt
    assert.deepEqual([row.handed, Object.keys(row.admitted)], [true, ['at', 'did', 'versionId']], 'used up, and the name is gone')
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'gone' })
  }
  // a deactivation (through another attempt), on the same device: the code is used up too
  {
    const { g, stock, a, started, person, code } = await admitted('same-device')
    const ended = { ...person, log: await deactivate(person.log, { profile: vh, signer: signerOf(person.next), time: '2026-11-03T10:00:00Z' }) }
    assert.match((await loginOf(a, g, ended)).reason, /deactivated/)
    assert.deepEqual(await a.service.redeem(started.attempt, code), { kind: 'blocked' })
    assert.equal(await stock.connect().read(`${scope(g)}code/${code}`), undefined)
    assert.deepEqual(await a.service.redeem(started.attempt, code), { kind: 'unknown' })
  }
  // the row of the identifier is gone (a store that lost it): no login
  {
    const { g, stock, a, started, person } = await admitted()
    const ID = `${scope(g)}id/${idOf(person)}`
    await stock.connect().transact([ID], () => ({ [ID]: null }))
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'blocked' })
  }
})

test('S5, the order of the steps decides: after a closing that was written nothing is handed out; a handing-over that was written stands', async () => {
  // closed before the pickup
  {
    const { a, started } = await admitted()
    await a.service.forget(started.attempt)
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'gone' })
  }
  // the pickup has read and waits before its step; the closing is written; the pickup hands out nothing
  for (const mode of ['cross-device', 'same-device']) {
    const { g, stock, a, started, code } = await admitted(mode)
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.some((k) => k.includes('/id/'))) { a.gate.transact = null; await hold.wait() } }
    const taking = mode === 'cross-device' ? a.service.collect(started.attempt) : a.service.redeem(started.attempt, code)
    await hold.reached
    assert.deepEqual(await a.service.forget(started.attempt), { kind: 'forgotten' })
    hold.open()
    assert.deepEqual(await taking, { kind: 'gone' }, mode)
    assert.equal((await rowsOf(stock, g, started)).attempt.handed, undefined)
    // what is left of the code entitles to nothing
    if (mode === 'same-device') assert.deepEqual(await a.service.redeem(started.attempt, code), { kind: 'gone' })
  }
  // the closing has read and waits; the pickup is written; then the closing closes what was handed out
  {
    const { g, stock, a, started } = await admitted()
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.length === 3 && !keys.some((k) => k.includes('/id/'))) { a.gate.transact = null; await hold.wait() } }
    const forgetting = a.service.forget(started.attempt)
    await hold.reached
    assert.equal((await a.service.collect(started.attempt)).kind, 'login')
    hold.open()
    assert.deepEqual(await forgetting, { kind: 'forgotten' })
    const row = (await rowsOf(stock, g, started)).attempt
    assert.deepEqual([row.handed, row.closed], [true, true])
  }
  // the answer arrives between the two readings of a pickup and its step: the browser asks again
  {
    const { g, a } = await opened()
    const started = await a.service.start('cross-device')
    const answer = await answerOf(a.service, g, started, await genesis(vh, 'owner'))
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.length === 1) { a.gate.transact = null; await hold.wait() } }
    const collecting = a.service.collect(started.attempt)
    await hold.reached
    assert.equal((await a.service.receive(answer)).kind, 'admitted')
    hold.open()
    assert.deepEqual(await collecting, { kind: 'pending' })
    assert.equal((await a.service.collect(started.attempt)).kind, 'login')
  }
})

test('S3: two pickups at once hand out one login; a step that failed handed out nothing, one whose end is not known may have', async () => {
  for (const mode of ['cross-device', 'same-device']) {
    const { g, stock, a, started, code } = await admitted(mode)
    const b = instance(g, stock, { tag: 2 })
    const take = (i) => (mode === 'cross-device' ? i.service.collect(started.attempt) : i.service.redeem(started.attempt, code))
    const hold = pause(); let waiting = 0
    a.gate.transact = b.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait() }
    const both = await Promise.all([take(a), take(b)])
    assert.deepEqual(both.map((r) => r.kind).sort(), mode === 'cross-device' ? ['gone', 'login'] : ['gone', 'login'], mode)
  }
  for (const how of ['failed', 'unknown-lost', 'unknown-written']) {
    const { g, stock, a, started } = await admitted()
    a.gate.transact = async () => { a.gate.transact = null; stock.plan.push(how) }
    await assert.rejects(a.service.collect(started.attempt), (e) => e instanceof LoginStoreError && e.code === (how === 'failed' ? 'failed' : 'unknown'))
    assert.equal((await rowsOf(stock, g, started)).attempt.handed, how === 'unknown-written' ? true : undefined)
    assert.equal((await a.service.collect(started.attempt)).kind, how === 'unknown-written' ? 'gone' : 'login', how)
  }
})

test('a store that runs the handing-over again decides anew: a login computed in a run that does not count is handed to no one', async () => {
  const { g, stock, a, started } = await admitted()
  const raw = stock.connect()
  const other = instance(g, stock, { tag: 2 })
  const inner = a.options.store
  let first
  const twice = {
    read: (key) => inner.read(key),
    sweep: (prefix, now) => inner.sweep(prefix, now),
    transact: async (keys, change) => {
      const seen = new Map()
      for (const k of keys) { const row = await raw.read(k); if (row !== undefined) seen.set(k, row) }
      first = change(seen)
      // before the run that counts, another instance picks the login up
      assert.equal((await other.service.collect(started.attempt)).kind, 'login')
      return inner.transact(keys, change)
    },
  }
  const again = createLoginService({ ...a.options, store: twice })
  assert.deepEqual(await again.collect(started.attempt), { kind: 'gone' })
  assert.equal(Object.values(first).some((row) => row?.handed === true), true, 'the first run would have handed it out')
})

test('what is left over entitles to nothing: a code after a closing, a code that was swept, a code for an attempt of another device', async () => {
  // the code ran out and was swept; the attempt still names it
  const { g, stock, a, started, code } = await admitted('same-device')
  a.clock.now = T0 + CODE_LIFETIME_MS
  assert.equal(await a.service.sweep(), 1)
  assert.equal((await rowsOf(stock, g, started)).attempt.admitted.code, code)
  a.clock.now = T0 + 1000
  assert.deepEqual(await a.service.redeem(started.attempt, code), { kind: 'unknown' }, 'a clock set back does not bring the code back')
  // the same, with the redemption already past its reading: its step finds no code
  {
    const { g: g2, stock: st, a: b, started: s2, code: c2 } = await admitted('same-device')
    const hold = pause()
    b.gate.transact = async () => { b.gate.transact = null; await hold.wait() }
    const redeeming = b.service.redeem(s2.attempt, c2)
    await hold.reached
    assert.equal(await st.connect().sweep(scope(g2), T0 + CODE_LIFETIME_MS), 1)
    hold.open()
    assert.deepEqual(await redeeming, { kind: 'gone' })
    assert.equal((await rowsOf(st, g2, s2)).attempt.handed, undefined)
  }
  // a row of a code that names an attempt of the same device, and is not the code of its admission, redeems nothing
  {
    const { g: g4, stock: st4, a: d, started: s4, code: c4 } = await admitted('same-device')
    const forged = madeId('code', '1.0', drawnBytes(7))
    const F = `${scope(g4)}code/${forged}`
    await st4.connect().transact([F], () => ({ [F]: { state: s4.state, serial: '1.0', expires: T0 + 60_000 } }))
    assert.deepEqual(await d.service.redeem(s4.attempt, forged), { kind: 'unknown' })
    assert.equal((await d.service.redeem(s4.attempt, c4)).kind, 'login')
  }
  // a row of a code that names an attempt of another device (written by something else) redeems nothing
  const { g: g3, stock: st3, a: c, started: s3 } = await admitted('cross-device')
  const fake = madeId('code', '1.0', drawnBytes(7))
  const C = `${scope(g3)}code/${fake}`
  await st3.connect().transact([C], () => ({ [C]: { state: s3.state, serial: '1.0', expires: T0 + 60_000 } }))
  assert.deepEqual(await c.service.redeem(s3.attempt, fake), { kind: 'unknown' })
  assert.equal((await c.service.collect(s3.attempt)).kind, 'login')
})

test('a pickup acts on the attempt it read, by its serial: a row of another serial under the same state hands out nothing', async () => {
  for (const mode of ['cross-device', 'same-device']) {
    const { g, stock, a, started, code } = await admitted(mode)
    const raw = stock.connect()
    const A = `${scope(g)}attempt/${started.state}`
    const mine = await raw.read(A)
    a.gate.transact = async () => { a.gate.transact = null; await raw.transact([A], () => ({ [A]: { ...mine, serial: '7.0' } })) }
    const r = mode === 'cross-device' ? await a.service.collect(started.attempt) : await a.service.redeem(started.attempt, code)
    assert.deepEqual(r, { kind: 'unknown' }, mode)
    assert.equal((await raw.read(A)).handed, undefined)
  }
})

test('what the step of the handing-over finds decides: an identifier blocked, a time run out, a closing, each between the reading and the step or after it', async () => {
  // the identifier is deactivated (through another attempt) after the pickup read and before its step
  {
    const { g, stock, a, started, person } = await admitted()
    const ended = { ...person, log: await deactivate(person.log, { profile: vh, signer: signerOf(person.next), time: '2026-11-03T10:00:00Z' }) }
    const b = instance(g, stock, { tag: 2 })
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.some((k) => k.includes('/id/'))) { a.gate.transact = null; await hold.wait() } }
    const collecting = a.service.collect(started.attempt)
    await hold.reached
    assert.match((await loginOf(b, g, ended)).reason, /deactivated/)
    hold.open()
    assert.deepEqual(await collecting, { kind: 'blocked' })
    assert.equal((await rowsOf(stock, g, started)).attempt.handed, true)
  }
  // the time runs out between the reading and the step: the first millisecond after it
  {
    const { g, stock, a, started } = await admitted()
    a.gate.transact = async () => { a.gate.transact = null; a.clock.now = T0 + PICKUP_LIFETIME_MS }
    assert.deepEqual(await a.service.collect(started.attempt), { kind: 'gone' })
    assert.equal((await rowsOf(stock, g, started)).attempt.handed, undefined)
  }
  // the handing-over is written and only its confirmation waits; a closing and a deactivation are written meanwhile:
  // the login was handed out by the step, and stands
  {
    const { g, stock, a, started, person } = await admitted()
    const b = instance(g, stock, { tag: 2 })
    const ended = { ...person, log: await deactivate(person.log, { profile: vh, signer: signerOf(person.next), time: '2026-11-03T10:00:00Z' }) }
    const hold = pause()
    a.gate.after = async (keys) => { if (keys.some((k) => k.includes('/id/'))) { a.gate.after = null; await hold.wait() } }
    const collecting = a.service.collect(started.attempt)
    await hold.reached
    assert.deepEqual(await b.service.forget(started.attempt), { kind: 'forgotten' })
    assert.match((await loginOf(b, g, ended)).reason, /deactivated/)
    hold.open()
    assert.equal((await collecting).kind, 'login')
  }
})

test('the browser\'s way: a bound attempt stays for its browser whatever others ask; the picture arrives and does not stay; the request is served no more', async () => {
  const { g, stock, a } = await opened()
  const started = await a.service.start('cross-device', { binding: 'cookie-1' })
  const person = await genesis(vh, 'owner')
  assert.equal((await a.service.receive(await answerOf(a.service, g, started, person, { claims: { name: 'Ada', picture: PNG } }))).kind, 'admitted')
  assert.equal((await rowsOf(stock, g, started)).attempt.admitted.picture, PNG)
  const before = JSON.stringify(await rowsOf(stock, g, started))
  a.gate.writes.length = 0
  for (const o of [undefined, {}, { binding: 'cookie-2' }, { binding: '' }]) {
    assert.deepEqual(await a.service.collect(started.attempt, o), { kind: 'refused' })
    assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before)
  }
  assert.deepEqual(a.gate.writes.flat(), [], 'no row was handed to the store')
  assert.deepEqual(await a.service.collect(started.attempt, { binding: 'cookie-1' }), { kind: 'login', did: idOf(person), versionId: headOf(person), name: 'Ada', picture: PNG })
  const row = (await rowsOf(stock, g, started)).attempt
  assert.deepEqual(Object.keys(row.admitted).sort(), ['at', 'did', 'versionId'])
  assert.equal(await a.service.requestObject(started.requestUri.split('/').at(-1)), null)
})

// ── orders ───────────────────────────────────────────────────────────────
// Three instances on one stock: attempts of both ways are started, answered, given up, picked up (rightly, and with
// the id or the code of another attempt), swept; the identifiers of the people are continued, forked and
// deactivated through further logins; every read and every step parked and released in a seeded order, steps
// failing or ending unknown, the clock moving both ways. What must hold:
//   - at most one call is answered `login` for an attempt, with the identifier the attempt was admitted with (S3);
//   - a login is never handed out by a call begun while the store held the attempt closed (whether or not the
//     closing heard of its own step), nor by one begun while the verifier held the identifier the attempt is
//     admitted with as contested or deactivated (S5, S4);
//   - a row that says `handed` says it for good, and keeps neither name nor picture nor code;
//   - a call with another attempt's code is answered `unknown` and changes nothing.
function lcg (seed) { let s = seed >>> 0; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 2 ** 32 * n) } }

async function runOrder (seed, people) {
  const rnd = lcg(seed)
  const g = await genesisOf(), stock = memoryLoginStock(), raw = stock.connect()
  let running = 0, wake = null
  const parked = []
  const quiet = () => (running === 0 ? Promise.resolve() : new Promise((r) => { wake = r }))
  const settle = () => { if (--running === 0 && wake) { const w = wake; wake = null; w() } }
  const park = () => new Promise((r) => { parked.push(() => { running++; r() }); settle() })
  const clock = { now: T0 }
  const problems = [], ends = [], attempts = []
  /** whether the verifier holds an identifier as contested or deactivated at this moment (it never takes that back) */
  const blockedNow = async (did) => { const held = did === undefined ? undefined : await raw.read(`${scope(g)}id/${did}`); return held !== undefined && (held.contested || held.deactivated) }
  const threads = [0, 1, 2].map((i) => {
    const inst = instance(g, stock, { clock, tag: i + 1 })
    const script = ['open', 'start', ...Array.from({ length: 12 }, () => ['start', 'answer', 'answer', 'answer', 'spoil', 'spoil', 'forget', 'take', 'take', 'take', 'take', 'crossed', 'sweep'][rnd(13)])]
    const thread = (async () => {
      for (const op of script) {
        await park()
        const of = attempts[rnd(attempts.length)]
        try {
          if (op === 'open') { await inst.service.open({ log: g.text }); continue }
          if (op === 'start') { const mode = rnd(2) ? 'cross-device' : 'same-device'; const r = await inst.service.start(mode); if (r.kind === 'started') attempts.push({ ...r, mode, logins: 0, forgotten: false, row: await raw.read(`${scope(g)}attempt/${r.state}`) }); continue }
          if (op === 'sweep') { await inst.service.sweep(); ends.push('swept'); continue }
          if (of === undefined) continue
          if (op === 'forget') { const r = await inst.service.forget(of.attempt); if (r.kind === 'forgotten') of.forgotten = true; ends.push(r.kind); continue }
          if (op === 'answer' || op === 'spoil') {
            // an answer by one of the people; `spoil` brings a fork or a deactivation of an identifier in
            const who = people[rnd(people.length)]
            const person = op === 'spoil' ? who.spoiled[rnd(who.spoiled.length)] : who.plain[rnd(who.plain.length)]
            const r = await inst.service.receive(await signed(g, of, person, clock.now))
            ends.push(`${op} ${r.kind}`)
            if (r.kind === 'admitted') { of.did = idOf(person); if (r.code !== undefined) of.code = r.code }
            continue
          }
          // a pickup: by the attempt's own way, or with the code of another attempt
          // (judged by what the store holds at the call: a closing or an admission whose confirmation was lost counts)
          const held = await raw.read(`${scope(g)}attempt/${of.state}`)
          const wasForgotten = of.forgotten || held?.closed === true, wasBlocked = await blockedNow(held?.admitted?.did)
          const other = attempts.find((x) => x !== of && x.code !== undefined)
          const r = op === 'crossed'
            ? (other ? await inst.service.redeem(of.attempt, other.code) : { kind: 'skipped' })
            : of.mode === 'cross-device' ? await inst.service.collect(of.attempt) : await inst.service.redeem(of.attempt, of.code ?? madeId('code', '0.0', drawnBytes(1)))
          ends.push(`${op} ${r.kind}`)
          if (op === 'crossed' && other) {
            if (r.kind !== 'unknown') problems.push(`a code of another attempt was answered ${r.kind}`)
          }
          if (r.kind === 'login') {
            of.logins++
            if (r.did !== (await raw.read(`${scope(g)}attempt/${of.state}`))?.admitted?.did) problems.push('a login was handed out with another identifier than the attempt holds')
            if (wasForgotten) problems.push('a login was handed out by a call begun after a closing')
            if (wasBlocked) problems.push('a login was handed out by a call begun after its identifier was seen blocked')
          }
        } catch (e) {
          ends.push(e instanceof LoginStoreError ? e.code : 'thrown')
          if (!(e instanceof LoginStoreError) && !/no log is kept|does not verify at the service's clock/.test(e.message)) problems.push(`${op}: ${e.message}`)
        }
      }
    })()
    inst.gate.read = park
    inst.gate.transact = async () => { await park(); const how = ['failed', 'unknown-written', 'unknown-lost'][rnd(20)]; if (how) stock.plan.push(how) }
    running++
    thread.then(settle, (e) => { problems.push(String(e)); settle() })
    return thread
  })
  for (;;) {
    await quiet()
    for (const of of attempts) {
      const row = await raw.read(`${scope(g)}attempt/${of.state}`)
      if (row === undefined) continue
      if (of.was?.handed === true && row.handed !== true) problems.push('an attempt that was handed out is not any more')
      if (row.handed === true && (Object.keys(row.admitted).sort().join() !== 'at,did,versionId' || row.notice !== undefined)) problems.push('a handed attempt keeps more than its identifier')
      if (row.handed === true && row.mode === 'same-device' && of.code !== undefined && (await raw.read(`${scope(g)}code/${of.code}`)) !== undefined) problems.push('a handed attempt still has its code')
      of.was = row
    }
    if (parked.length === 0) break
    clock.now = T0 + [0, 0, 0, 0, 1000, 2000, -2000, 30_000, 59_000, 61_000, 250_000, -50_000][rnd(12)]
    parked.splice(rnd(parked.length), 1)[0]()
  }
  await Promise.all(threads)
  stock.plan.length = 0
  for (const of of attempts) if (of.logins > 1) problems.push('two logins were handed out for one attempt')
  return { problems, ends }
}
/** An answer for an attempt, signed by a person at a time, from what the test knows of the attempt. */
async function signed (g, of, person, now) {
  const { jwsSignWith } = await import('../dist/login.js')
  const did = idOf(person), iat = Math.floor(now / 1000)
  const claims = { iss: did, sub: did, aud: 'decentralized_identifier:' + g.did, nonce: of.row.nonce, iat, exp: iat + 300, name: 'Ada' }
  return { state: of.state, id_token: await jwsSignWith({ typ: 'JWT', kid: `${did}?versionId=${headOf(person)}#key-1` }, claims, signerOf(person.auth).sign), did_log: person.log.map((e) => JSON.stringify(e) + '\n').join('') }
}

test('orders: pickups, closings, answers, forks and deactivations of three instances in a drawn order: one login per attempt, none after a closing, none for an identifier that does not stand', async () => {
  const people = []
  for (const who of ['owner']) {
    const first = await genesis(vh, who), next = await change(first, who, 1, 1)
    const fork = await change(first, `${who}'s thief`, 1, 2)
    const ended = { ...first, log: await deactivate(next.log, { profile: vh, signer: signerOf(next.next), time: '2026-11-05T10:00:00Z' }) }
    people.push({ plain: [first, first, next], spoiled: [fork, ended] })
  }
  const seen = {}
  for (let seed = 1; seed <= 30; seed++) {
    const r = await runOrder(seed, people)
    assert.deepEqual(r.problems, [], `seed ${seed}`)
    for (const end of r.ends) seen[end] = (seen[end] ?? 0) + 1
  }
  for (const end of ['take login', 'take gone', 'take pending', 'take blocked', 'take unknown', 'crossed unknown', 'answer admitted', 'forgotten', 'swept', 'failed', 'unknown']) assert.equal(seen[end] > 0, true, `${end}: ${JSON.stringify(seen)}`)
})
