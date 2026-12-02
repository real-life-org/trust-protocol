// login/attempts: the start of an attempt and the request a wallet fetches. A link that is handed out is one a
// wallet can take: its request was signed under the log the creating step held, its window holds at the moment of
// the return (S1, E13). An attempt is four rows, written together or not at all. The starts of 300 s are bounded,
// before anything is signed. Within one instance a start and a key change never run beside each other (S8).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { vh } from '../dist/did-log.js'
import { verifyService, serviceOf, readLink, checkRequestObject } from '../dist/login.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { createLoginService, LOGIN_PATHS, BINDING_MAX, PICKUP_LIFETIME_MS } from '../dist/login/attempts.js'
import { requestLength, windowFrom } from '../dist/login/issue.js'
import { windowHolds } from '../dist/login/profile.js'
import { HOST, T0, iso, keysOf, genesisOf, gated, pause, SELF, settled, turns } from './login-service-world.mjs'

const APP = 'https://wallet.example/login'
const ORIGIN = `https://${HOST}`
const S0 = Math.floor(T0 / 1000)

/** One instance of a service on a stock, with its own record of keys and random bytes, its clock and its gate. */
function instance (g, stock, o = {}) {
  const k = o.keysOf ?? keysOf(o.who)
  const clock = o.clock ?? { now: T0 }
  const s = gated(stock.connect())
  const drawn = []
  let n = o.seed ?? 0
  const random = o.random ?? ((bytes) => { drawn.push(bytes); const b = new Uint8Array(bytes); new DataView(b.buffer).setUint32(0, ++n); b[15] = o.tag ?? 0; return b })
  const options = { did: g.did, keys: k.keys, now: () => (typeof clock.now === 'function' ? clock.now() : clock.now), store: s.store, profile: vh, random, appLink: APP, name: 'Dienst', ...(o.limit !== undefined ? { limit: o.limit } : {}) }
  return { service: createLoginService(options), k, clock, gate: s.gate, drawn, options }
}
const scope = (g) => SELF(g).slice(0, -'self'.length)
const rowsOf = async (stock, g, started) => {
  const raw = stock.connect()
  const attempt = await raw.read(`${scope(g)}attempt/${started.state}`)
  return { attempt, nonce: attempt && await raw.read(`${scope(g)}nonce/${attempt.nonce}`), request: attempt && await raw.read(`${scope(g)}request/${attempt.requestId}`), try: await raw.read(`${scope(g)}try/${started.attempt}`), started: await raw.read(`${scope(g)}started`) }
}
/** What a wallet makes of a link at a time: the link read, the request fetched, checked against the log served. Its claims, or why not. */
async function wallet (service, g, started, now) {
  const link = readLink(started.link, APP)
  if (!link.ok) return { error: `link: ${link.reason}` }
  if (link.requestUri !== started.requestUri || !link.requestUri.startsWith(ORIGIN + LOGIN_PATHS.request)) return { error: 'the link names another request' }
  const jwt = await service.requestObject(link.requestUri.slice((ORIGIN + LOGIN_PATHS.request).length))
  if (jwt === null) return { error: 'the request is not served' }
  const log = await verifyService(g.did, await service.didLog(), new Date(now))
  if (!log.ok) return { error: `log: ${log.reason}` }
  if (log.deactivated) return { error: 'the service is deactivated' }
  const check = await checkRequestObject(jwt, { clientId: link.clientId, service: log.service, nowS: Math.floor(now / 1000) })
  return check.ok ? { claims: check.claims, head: serviceOf(log.service).head } : { error: `request: ${check.reason}` }
}
const opened = async (o = {}) => { const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock, o); await a.service.open({ log: g.text }); a.k.calls.length = 0; a.gate.transacts = 0; return { g, stock, a } }

test('the options of the attempts: a profile, a random source, addresses, a name or a limit of another kind throw when the service is made', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const ok = instance(g, stock).options
  // the longest answer path whose request fits with the times of today
  const lengthWith = (n, at) => requestLength({ did: g.did, redirectUri: `${ORIGIN}/${'a'.repeat(n)}`, nonce: 'A'.repeat(22), state: 'A'.repeat(22), window: windowFrom(at), subjectSyntaxTypes: ['did:vh'], clientName: 'Dienst' })
  let edge = 11_000
  while (lengthWith(edge + 1, T0) <= 16_384) edge++
  assert.equal(lengthWith(edge, 8.64e15) > 16_384, true)
  for (const [over, why] of [
    [{ profile: null }, /profile/], [{ profile: { did: 'did', method: 'x' } }, /profile/], [{ profile: { did: 'DID:vh:{SCID}' } }, /profile/],
    [{ random: null }, /random is not a function/],
    [{ appLink: 7 }, /appLink and paths/], [{ appLink: 'https://wallet.example/login?x=1' }, /appLink and paths/],
    [{ paths: 'x' }, /paths/],
    // an answer's address that is no path of the origin as the URL parser writes it, or carries a query or a fragment
    ...['antwort', '/a/../b', '/a#x', '/a#', '/a?x=1', '/a?', '/a b', 7].map((response) => [{ paths: { response, request: '/r/' } }, /paths\.response is a path/]),
    // a request's address whose id would not be the last segment of what the wallet fetches
    ...['r/', '/r', '/r/#', '/r/?', '/r/?id=', '/r/../', '/r#/', null].map((request) => [{ paths: { response: '/a', request } }, /paths\.response is a path/]),
    // a service whose request would not fit into what a wallet fetches: known when it is made, not at every start
    [{ paths: { response: '/' + 'a'.repeat(12_000), request: '/r/' } }, /would be longer than the 16384 bytes/],
    [{ appLink: 'https://wallet.example/login#x' }, /appLink and paths/],
    // (measured with the longest times a clock can give: a request that fits today and not then is refused as well)
    [{ paths: { response: '/' + 'a'.repeat(edge), request: '/r/' } }, /would be longer than the 16384 bytes/],
    [{ name: 'x'.repeat(201) }, /name/], [{ name: 7 }, /name/], [{ name: 'Dienst \ud800' }, /name/],
    [{ limit: 0 }, /limit/], [{ limit: 1.5 }, /limit/], [{ limit: '3' }, /limit/],
    [{ did: 'did:vh:QmX' }, /did: /], [{ store: {} }, /store is not a LoginStore/],
  ]) assert.throws(() => createLoginService({ ...ok, ...over }), (e) => e instanceof TypeError && why.test(e.message), JSON.stringify(over))
  const s = createLoginService({ ...ok, paths: { response: '/a', request: '/r/' }, limit: 1, name: 'x'.repeat(200) })
  assert.equal(Object.isFrozen(s), true)
  assert.deepEqual(Object.keys(s).sort(), ['deactivate', 'didLog', 'open', 'requestObject', 'rotateKey', 'start', 'sweep'])
  assert.equal(stock.size(), 0, 'nothing is read or written')
  await assert.rejects(s.start('cross-device'), /no log is kept/)
})

test('a start: one reservation, one signature, four rows in one step; the link is one a wallet takes at that moment', async () => {
  const { g, stock, a } = await opened()
  const r = await a.service.start('cross-device', { binding: 'cookie-1' })
  assert.equal(r.kind, 'started')
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual(a.k.calls, ['auth 0', 'sign auth 0'], 'the key of the head, one signature')
  assert.deepEqual(a.drawn, [16, 16, 16, 16])
  assert.equal(a.gate.transacts, 2, 'the reservation and the creation')
  assert.equal(r.expiresAt, (S0 + 300) * 1000)
  assert.equal(r.requestUri.startsWith(ORIGIN + LOGIN_PATHS.request), true)
  assert.equal(new Set([r.attempt, r.state, r.requestUri.split('/').at(-1)]).size, 3)
  const rows = await rowsOf(stock, g, r)
  assert.deepEqual([rows.attempt.serial, rows.attempt.id, rows.attempt.mode, rows.attempt.binding, rows.attempt.head, rows.attempt.closed], ['1.0', r.attempt, 'cross-device', 'cookie-1', g.log[0].versionId, undefined])
  assert.deepEqual(rows.attempt.window, { iat: S0, nbf: S0, exp: S0 + 300 })
  assert.deepEqual(rows.nonce, { expires: r.expiresAt, spent: false, owner: 'attempt/1.0' }, 'the nonce runs out with the window, to the millisecond, and is this attempt\'s')
  assert.deepEqual(rows.request, { state: r.state, expires: r.expiresAt })
  assert.deepEqual(rows.try, { state: r.state, expires: r.expiresAt + PICKUP_LIFETIME_MS })
  assert.equal(rows.attempt.expires, r.expiresAt + PICKUP_LIFETIME_MS)
  assert.deepEqual(rows.started, { slices: { [Math.floor(T0 / 30_000)]: 1 }, issued: 1 })
  assert.equal(stock.size(), 6)
  const w = await wallet(a.service, g, r, T0)
  assert.equal(w.error, undefined)
  assert.deepEqual([w.claims.nonce, w.claims.state, w.claims.redirect_uri, w.claims.client_metadata.client_name], [rows.attempt.nonce, r.state, ORIGIN + LOGIN_PATHS.response, 'Dienst'])
  assert.deepEqual(w.claims.client_metadata.subject_syntax_types_supported, ['did:vh'])
  // a second start is another attempt; without a binding none is kept
  const r2 = await a.service.start('same-device')
  assert.equal(r2.kind, 'started')
  assert.notEqual(r2.state, r.state)
  const rows2 = await rowsOf(stock, g, r2)
  assert.deepEqual([rows2.attempt.mode, Object.hasOwn(rows2.attempt, 'binding'), rows2.attempt.serial, rows2.nonce.owner], ['same-device', false, '2.0', 'attempt/2.0'])
  assert.equal((await wallet(a.service, g, r, T0)).error, undefined, 'the first is still served')
})

test('what a caller hands a start: a mode or a binding of another kind is an answer; nothing is reserved, read or signed', async () => {
  const { stock, a } = await opened()
  const throwing = { get binding () { throw new Error('getter') } }
  for (const [mode, o] of [['both', undefined], [undefined, undefined], [null, {}], [7, {}], ['cross-device', { binding: '' }], ['cross-device', { binding: 'x'.repeat(BINDING_MAX + 1) }], ['cross-device', { binding: 7 }], ['same-device', { binding: null }], ['cross-device', throwing], ['cross-device', { binding: 'half \ud800 pair' }], ['cross-device', { binding: '\udc00' }]]) {
    const r = await a.service.start(mode, o)
    assert.equal(r.kind, 'invalid', JSON.stringify([mode]))
    assert.equal(Object.isFrozen(r), true)
  }
  assert.deepEqual([stock.size(), a.gate.transacts, a.k.calls.length, a.drawn.length], [1, 0, 0, 0])
  assert.equal((await a.service.start('cross-device', { binding: 'x'.repeat(BINDING_MAX) })).kind, 'started')
  assert.equal((await a.service.start('cross-device', null)).kind, 'started')
})

test('requestObject: the request while its attempt is open, by the clock of the question; whatever is asked for, nothing is written', async () => {
  const { g, stock, a } = await opened()
  const r = await a.service.start('cross-device')
  const id = r.requestUri.split('/').at(-1)
  const jwt = await a.service.requestObject(id)
  assert.equal(typeof jwt, 'string')
  const size = stock.size()
  for (const asked of [undefined, null, 7, '', {}, [id], id + 'x', id.slice(1), 'x', 'x'.repeat(65), '../self', 'a/b', r.state, r.attempt, 'ä'.repeat(22), { toString: () => id }]) assert.equal(await a.service.requestObject(asked), null, String(asked))
  assert.equal(stock.size(), size)
  // an id of another form than a start draws is not even looked up
  a.gate.reads = 0
  for (const asked of ['x', id.slice(1), id + 'x', 'ä'.repeat(22), id.slice(0, 21) + 'B']) await a.service.requestObject(asked)
  assert.equal(a.gate.reads, 0)
  // the window, both ways: half-open at its end, and from a minute before its beginning (the tolerance `checkWindow` gives a clock)
  for (const [now, served] of [[r.expiresAt - 1, true], [r.expiresAt, false], [T0 + 86_400_000, false], [S0 * 1000, true], [S0 * 1000 - 60_000, true], [S0 * 1000 - 60_001, false], [T0, true]]) {
    a.clock.now = now
    assert.equal(await a.service.requestObject(id) === (served ? jwt : null), true, String(now - T0))
  }
  // the rows and the clock are asked together, in one step that writes nothing: an attempt that is swept while
  // the fetch is under way is not served from a copy read before, whatever the clock says afterwards
  {
    const st = memoryLoginStock(), b = instance(g, st)
    await b.service.open({ log: g.text })
    const rb = await b.service.start('cross-device'), idb = rb.requestUri.split('/').at(-1)
    const before = JSON.stringify([await rowsOf(st, g, rb)])
    b.gate.reads = 0; b.gate.transacts = 0
    assert.equal(typeof await b.service.requestObject(idb), 'string')
    assert.deepEqual([b.gate.reads, b.gate.transacts], [1, 1], 'one read (which attempt), one step (is it open, now)')
    assert.equal(JSON.stringify([await rowsOf(st, g, rb)]), before, 'the step wrote nothing')
    // every pause of a fetch: after its read and before its step
    for (const at of ['read', 'transact']) {
      const hold = pause()
      b.gate[at] = async () => { b.gate[at] = null; await hold.wait() }
      const fetching = b.service.requestObject(idb)
      await hold.reached
      if (at === 'read') { hold.open(); await turns(); }
      b.clock.now = rb.expiresAt + PICKUP_LIFETIME_MS
      const swept = at === 'transact' ? await st.connect().sweep(scope(g), b.clock.now) : 0
      b.clock.now = T0
      hold.open()
      assert.equal(await fetching === null, at === 'transact', at)
      assert.equal(swept, at === 'transact' ? 4 : 0)
    }
    // the clock is the clock of the step: a window that ends while the fetch waits for its step is not served
    const st2 = memoryLoginStock(), c = instance(g, st2)
    await c.service.open({ log: g.text })
    const rc = await c.service.start('cross-device')
    c.gate.transact = async () => { c.gate.transact = null; c.clock.now = rc.expiresAt }
    assert.equal(await c.service.requestObject(rc.requestUri.split('/').at(-1)), null)
  }
  // an id that points at a state which is another attempt's by now does not serve that attempt's request
  const raw = stock.connect()
  const r2 = await a.service.start('cross-device')
  await raw.transact([`${scope(g)}request/${id}`], () => ({ [`${scope(g)}request/${id}`]: { state: r2.state, expires: r.expiresAt } }))
  assert.equal(await a.service.requestObject(id), null)
  assert.equal(typeof await a.service.requestObject(r2.requestUri.split('/').at(-1)), 'string')
  // a closed attempt is not served; a row of another form is a defect of the store
  const A2 = `${scope(g)}attempt/${r2.state}`
  await raw.transact([A2], (rows) => ({ [A2]: { ...rows.get(A2), closed: true } }))
  assert.equal(await a.service.requestObject(r2.requestUri.split('/').at(-1)), null)
  await raw.transact([A2], () => ({ [A2]: { id: 7 } }))
  await assert.rejects(a.service.requestObject(r2.requestUri.split('/').at(-1)), /not one this module wrote/)
})

test('the head: a start signs with the key the head names; after a key change with the next; a deactivated service starts nothing', async () => {
  const { g, stock, a } = await opened()
  const before = await a.service.start('cross-device')
  assert.equal((await a.service.rotateKey()).kind, 'published')
  a.k.calls.length = 0
  const after = await a.service.start('cross-device')
  assert.deepEqual(a.k.calls, ['auth 1', 'sign auth 1'])
  assert.equal((await wallet(a.service, g, after, T0)).error, undefined)
  assert.equal((await rowsOf(stock, g, after)).attempt.head, (await a.service.open()).head)
  // the attempt signed under the old head is still served, and a wallet declines it
  assert.match((await wallet(a.service, g, before, T0)).error, /request: /)
  // keys that are not the head's sign nothing
  const b = instance(g, stock, { who: 'stranger' })
  await assert.rejects(b.service.start('cross-device'), /the login key of the head is not keys.auth\(1\)/)
  assert.deepEqual(b.k.signs(), [])
  assert.equal((await a.service.deactivate()).kind, 'published')
  a.k.calls.length = 0; a.drawn.length = 0
  for (const s of [a, b]) {
    s.k.calls.length = 0
    assert.deepEqual(await s.service.start('cross-device'), { kind: 'deactivated' })
    assert.deepEqual(s.k.calls, [], 'no key is called for a deactivated service')
  }
  assert.equal(a.drawn.length, 0)
})

test('the bound: the starts of 300 s are counted before anything is signed, across instances and across the change of a slice', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const a = instance(g, stock, { limit: 2, tag: 1 }), b = instance(g, stock, { limit: 2, tag: 2 })
  await a.service.open({ log: g.text }); await b.service.open()
  // one place left, two instances at once: one start gets it
  assert.equal((await a.service.start('cross-device')).kind, 'started')
  const hold = pause(); let waiting = 0
  a.gate.transact = b.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait() }
  a.k.calls.length = 0; b.k.calls.length = 0
  const both = await Promise.all([a.service.start('cross-device'), b.service.start('cross-device')])
  a.gate.transact = b.gate.transact = null
  assert.deepEqual(both.map((r) => r.kind).sort(), ['full', 'started'])
  const lost = both[0].kind === 'full' ? a : b
  assert.deepEqual([lost.k.calls.length, lost.drawn.length - (lost === a ? 4 : 0)], [0, 0], 'the one that found no room signed nothing and drew nothing')
  // the starts count for 300 s and the rest of their slice, whatever became of them
  const sliceEnd = (Math.floor(T0 / 30_000) + 1) * 30_000
  for (const [now, kind] of [[T0 + 299_999, 'full'], [sliceEnd + 299_999, 'full'], [sliceEnd + 300_000, 'started']]) {
    a.clock.now = now
    assert.equal((await a.service.start('cross-device')).kind, kind, String(now - T0))
  }
  assert.deepEqual((await stock.connect().read(`${scope(g)}started`)).slices, { [Math.floor(a.clock.now / 30_000)]: 1 }, 'the slices that count no more are gone')

  // one place, two starts on either side of the change of a slice: the second finds the first counted
  const st = memoryLoginStock(), c = instance(g, st, { limit: 1 })
  const edge = (Math.floor(T0 / 30_000) + 1) * 30_000
  c.clock.now = edge - 1
  await c.service.open({ log: g.text })
  assert.equal((await c.service.start('cross-device')).kind, 'started')
  c.clock.now = edge + 1
  assert.deepEqual(await c.service.start('cross-device'), { kind: 'full' })
  // a clock that was ahead and is set back locks nothing: the slices ahead of a step are forgotten by it
  const st3 = memoryLoginStock(), e = instance(g, st3, { limit: 1 })
  await e.service.open({ log: g.text })
  e.clock.now = T0 + 200_000
  assert.equal((await e.service.start('cross-device')).kind, 'started')
  assert.deepEqual(await e.service.start('cross-device'), { kind: 'full' })
  e.clock.now = T0
  assert.equal((await e.service.start('cross-device')).kind, 'started')
  assert.deepEqual((await st3.connect().read(`${scope(g)}started`)).slices, { [Math.floor(T0 / 30_000)]: 1 })
  // a slice that begins at the very time of a step counts
  const begin = Math.floor(T0 / 30_000) * 30_000 + 30_000
  e.clock.now = begin
  assert.deepEqual(await e.service.start('cross-device'), { kind: 'full' }, 'the start of T0 still counts')
  e.clock.now = begin + 330_000
  assert.equal((await e.service.start('cross-device')).kind, 'started')
  e.clock.now = begin + 330_000
  assert.deepEqual(await e.service.start('cross-device'), { kind: 'full' })
  // a start that fails after its reservation counts all the same
  const st2 = memoryLoginStock(), d = instance(g, st2, { limit: 1 })
  await d.service.open({ log: g.text })
  d.k.hooks.sign = async () => { d.k.hooks.sign = null; throw new Error('the HSM is away') }
  await assert.rejects(d.service.start('cross-device'), /the HSM is away|signer/)
  assert.deepEqual(await d.service.start('cross-device'), { kind: 'full' })
  // a count of the starts that cannot go on is said before anything is written or signed
  const st4 = memoryLoginStock(), f = instance(g, st4)
  await f.service.open({ log: g.text })
  const full = { slices: {}, issued: Number.MAX_SAFE_INTEGER }
  await st4.connect().transact([`${scope(g)}started`], () => ({ [`${scope(g)}started`]: full }))
  f.k.calls.length = 0
  await assert.rejects(f.service.start('cross-device'), /the count of the starts cannot go on/)
  assert.deepEqual(await st4.connect().read(`${scope(g)}started`), full)
  assert.deepEqual(f.k.calls, [])
  // a row of the starts of another form is a defect, and nothing is signed
  await st2.connect().transact([`${scope(g)}started`], () => ({ [`${scope(g)}started`]: { slices: { x: 1 }, issued: 1 } }))
  d.k.calls.length = 0
  await assert.rejects(d.service.start('cross-device'), /not one this module wrote/)
  assert.deepEqual(d.k.calls, [])
})

test('E13: a link goes out only while its window holds at the moment of the return; an attempt created too late is closed and the start tries again', async () => {
  const { g, stock, a } = await opened()
  const end = (S0 + 300) * 1000
  // the confirmation of the creating step takes until the window's last millisecond: the link goes out
  let creating = 0
  a.gate.after = async (keys) => { if (keys.length === 5 && ++creating === 1) a.clock.now = end - 1 }
  const r = await a.service.start('cross-device')
  assert.equal(r.kind, 'started')
  assert.equal(a.k.signs().length, 1)
  assert.equal((await wallet(a.service, g, r, a.clock.now)).error, undefined)

  // it takes until the window's end: that attempt is not handed out, it is closed and its nonce spent; the next
  // round has ids, a window and a signature of its own
  a.clock.now = T0; a.k.calls.length = 0; a.gate.transacts = 0; creating = 0
  const sizeBefore = stock.size()
  a.gate.after = async (keys) => { if (keys.length === 5 && ++creating === 1) a.clock.now = end }
  const r2 = await a.service.start('cross-device')
  assert.equal(r2.kind, 'started')
  assert.deepEqual(a.k.signs(), ['sign auth 0', 'sign auth 0'])
  assert.equal(a.gate.transacts, 4, 'reservation, creation, closing, creation')
  assert.equal(r2.expiresAt, end + 300_000, 'a window from the moment of the second round')
  assert.match((await rowsOf(stock, g, r2)).attempt.serial, /^\d+\.1$/, 'the second round of its reservation')
  assert.equal((await wallet(a.service, g, r2, a.clock.now)).error, undefined)
  assert.equal(stock.size(), sizeBefore + 8)
  const raw = stock.connect()
  // the attempt of the first round: found by its state among the rows, closed, its nonce spent, its request not served
  const states = []
  for (const draw of [5, 6, 7, 8]) { const b = new Uint8Array(16); new DataView(b.buffer).setUint32(0, draw); states.push(Buffer.from(b).toString('base64url')) }
  const first = await raw.read(`${scope(g)}attempt/${states[1]}`)
  assert.deepEqual([first.closed, first.id, first.requestId, first.nonce], [true, states[0], states[2], states[3]])
  assert.equal((await raw.read(`${scope(g)}nonce/${first.nonce}`)).spent, true)
  a.clock.now = T0
  assert.equal(await a.service.requestObject(first.requestId), null, 'closed for good: a clock set back opens nothing')

  // a clock outside the window at the time of the creating step: nothing is written in that round
  a.clock.now = T0; a.k.calls.length = 0; creating = 0; a.gate.after = null
  const size2 = stock.size()
  a.gate.transact = async (keys) => { if (keys.length === 5 && ++creating === 1) a.clock.now = T0 - 120_000 }
  a.gate.after = async (keys) => { if (keys.length === 5 && creating === 1) { creating++; a.clock.now = T0 } }
  const r3 = await a.service.start('cross-device')
  assert.equal(r3.kind, 'started')
  assert.equal(a.k.signs().length, 2)
  assert.equal(stock.size(), size2 + 4, 'only the attempt of the second round')

  // a head that lies ahead of the clock (it verifies within the tolerance): a clock set back a second and a millisecond before the
  // creating step is a time the window still takes and the log does not; nothing is written in that round
  {
    const h = await genesisOf('service', iso(T0 + 299_000)), st = memoryLoginStock(), b = instance(h, st)
    await b.service.open({ log: h.text })
    b.k.calls.length = 0
    let created = 0
    b.gate.transact = async (keys) => { if (keys.length === 5 && ++created === 1) b.clock.now = T0 - 1001 }
    b.gate.after = async (keys) => { if (keys.length === 5 && created === 1) { created++; b.clock.now = T0 } }
    const size = st.size()
    assert.equal((await b.service.start('cross-device')).kind, 'started')
    assert.equal(b.k.signs().length, 2)
    assert.equal(st.size(), size + 5, 'the reservation and the attempt of the second round')
  }

  // the same head, and the clock set back after the creating step: the window still holds, the log does not
  // verify; the attempt is not handed out
  {
    const h = await genesisOf('service', iso(T0 + 299_000)), st = memoryLoginStock(), b = instance(h, st)
    await b.service.open({ log: h.text })
    b.gate.after = async (keys) => { if (keys.length === 5) b.clock.now = T0 - 1001 }
    // (the next round finds a clock its own log does not verify at)
    await assert.rejects(b.service.start('cross-device'), /does not verify at the service's clock/)
    assert.equal(b.k.signs().length, 1)
    const b2 = new Uint8Array(16); new DataView(b2.buffer).setUint32(0, 2)
    assert.equal((await st.connect().read(`${scope(h)}attempt/${Buffer.from(b2).toString('base64url')}`)).closed, true)
  }

  // a clock that keeps moving: three rounds, three signatures, no open attempt
  a.clock.now = T0; a.k.calls.length = 0; a.gate.transact = null
  const size3 = stock.size()
  a.gate.after = async (keys) => { if (keys.length === 5) a.clock.now += 300_000 }
  assert.deepEqual(await a.service.start('cross-device'), { kind: 'unsettled' })
  assert.equal(a.k.signs().length, 3)
  assert.equal(stock.size(), size3 + 12)
})

test('what a start does after its creating step, it does to its own attempt: a nonce that is another attempt\'s by then is not spent', async () => {
  const { g, stock, a } = await opened()
  const raw = stock.connect()
  const end = (S0 + 300) * 1000
  // the attempt is created; before its start hears of it the window ends, a sweep removes its nonce, and the same
  // nonce is issued to another attempt
  let created = 0
  const foreign = { expires: end + 300_000, spent: false, owner: 'attempt/another' }
  a.gate.after = async (keys) => {
    if (keys.length !== 5 || ++created !== 1) return
    a.clock.now = end
    assert.equal(await raw.sweep(scope(g), end), 2, 'the nonce and the request of the attempt ran out')
    await raw.transact([keys[2]], (rows) => { assert.equal(rows.has(keys[2]), false); return { [keys[2]]: foreign } })
    foreign.key = keys[2]; foreign.attempt = keys[1]
  }
  const r = await a.service.start('cross-device')
  assert.equal(r.kind, 'started', 'the second round')
  const { key, attempt, ...row } = foreign
  assert.deepEqual(await raw.read(key), row, 'the nonce of the other attempt is as it was')
  assert.equal((await raw.read(attempt)).closed, true, 'its own attempt is closed')
})

test('an attempt that ran out, was swept and was made again under the same ids is another attempt\'s: a late closing leaves it open', async () => {
  const { g, stock, a } = await opened()
  const raw = stock.connect()
  let created = 0, other = null
  a.gate.after = async (keys) => {
    if (keys.length !== 5 || ++created !== 1) return
    // the creating step is written; before its start hears of it everything of the attempt runs out and is swept,
    // and another instance creates an attempt under the same state and attempt id (its request is its own)
    const mine = await raw.read(keys[1])
    a.clock.now = mine.expires
    assert.equal(await raw.sweep(scope(g), a.clock.now), 4)
    // (the same ids, the same signed request, the same nonce: only the serial tells them apart)
    other = { key: keys[1], row: { ...mine, serial: '7.0', binding: 'another browser' }, nonceKey: keys[2], nonce: { expires: mine.window.exp * 1000, spent: false, owner: 'attempt/7.0' } }
    a.clock.now = T0 + 299_000
    await raw.transact([other.key, other.nonceKey], () => ({ [other.key]: other.row, [other.nonceKey]: other.nonce }))
    a.clock.now = mine.window.exp * 1000
  }
  assert.equal((await a.service.start('cross-device')).kind, 'started', 'the second round')
  assert.deepEqual(await raw.read(other.key), other.row, 'the other attempt is as it was: not closed')
  assert.deepEqual(await raw.read(other.nonceKey), other.nonce, 'and its nonce is open')
})

test('a sweep of the instance never runs between the creating step of a start and its answer', async () => {
  const { g, stock, a } = await opened()
  const hold = pause()
  a.gate.after = async (keys) => { if (keys.length === 5) { a.gate.after = null; await hold.wait() } }
  const starting = a.service.start('cross-device')
  await hold.reached
  // the attempt is written, its start has not answered; the clock is far ahead for a moment, and a sweep is asked for
  a.clock.now = T0 + 3_600_000
  const sweeping = a.service.sweep()
  const done = settled(sweeping)
  await turns()
  assert.equal(done.done, false, 'the sweep waits for the start')
  a.clock.now = T0
  hold.open()
  const r = await starting
  assert.equal(r.kind, 'started')
  assert.equal(await sweeping, 0, 'and judges by the clock of its own turn')
  assert.equal((await wallet(a.service, g, r, T0)).error, undefined)
  assert.equal(stock.size(), 6)
})

test('S1 across instances: a start whose log moved before its creating step hands out nothing of that round', async () => {
  for (const change of ['rotateKey', 'deactivate']) {
    const g = await genesisOf(), stock = memoryLoginStock()
    const a = instance(g, stock, { tag: 1 }), b = instance(g, stock, { tag: 2 })
    await a.service.open({ log: g.text }); await b.service.open()
    a.k.calls.length = 0
    // a has signed and is about to create; b changes the log
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.length === 5) { a.gate.transact = null; await hold.wait() } }
    const starting = a.service.start('cross-device')
    await hold.reached
    const size = stock.size()
    assert.equal((await b.service[change]()).kind, 'published')
    hold.open()
    const r = await starting
    if (change === 'deactivate') {
      assert.deepEqual(r, { kind: 'deactivated' })
      assert.deepEqual(a.k.signs(), ['sign auth 0'], 'the one signature of the round that was not handed out')
      assert.equal(stock.size(), size, 'no row of an attempt')
    } else {
      assert.equal(r.kind, 'started')
      assert.deepEqual(a.k.calls, ['auth 0', 'sign auth 0', 'auth 1', 'sign auth 1'])
      assert.equal(stock.size(), size + 4, 'the attempt of the second round alone')
      const w = await wallet(a.service, g, r, T0 + 2000)
      assert.equal(w.error, undefined)
      assert.equal((await rowsOf(stock, g, r)).attempt.head, w.head)
    }
  }
})

test('S8, one instance: starts run beside each other, and never beside a change of the keys', async () => {
  const { g, a } = await opened()
  // two starts are both at their signature at once
  const hold = pause(); let signing = 0
  a.k.hooks.sign = async () => { if (++signing === 2) hold.open(); await hold.wait() }
  const pair = await Promise.all([a.service.start('cross-device'), a.service.start('same-device')])
  assert.deepEqual(pair.map((r) => r.kind), ['started', 'started'])
  // a start is under way (its signature waits); a deactivation, and a start after that
  a.k.calls.length = 0
  const wait = pause()
  a.k.hooks.sign = async () => { a.k.hooks.sign = null; await wait.wait() }
  const s1 = a.service.start('cross-device')
  await wait.reached
  const d = a.service.deactivate(), s2 = a.service.start('cross-device')
  const sd = settled(d)
  await turns()
  assert.deepEqual(a.k.calls, ['auth 0', 'sign auth 0'], 'the deactivation has not begun')
  assert.equal(sd.done, false)
  wait.open()
  const r1 = await s1
  assert.equal(r1.kind, 'started')
  // at the moment the link went out the service was not deactivated: a wallet took it then
  assert.equal((await d).kind, 'published')
  assert.deepEqual(await s2, { kind: 'deactivated' })
  assert.deepEqual(a.k.calls, ['auth 0', 'sign auth 0', 'update 1', 'sign update 1', 'sign update 1'], 'the start after the deactivation called no key')
  assert.match((await wallet(a.service, g, r1, T0 + 5000)).error, /deactivated/)

  // a key change is under way; a start begun meanwhile waits and signs under the new head
  const { g: g2, a: b } = await opened()
  const wait2 = pause()
  b.k.hooks.sign = async () => { b.k.hooks.sign = null; await wait2.wait() }
  const rot = b.service.rotateKey()
  await wait2.reached
  const s3 = b.service.start('cross-device')
  await turns()
  assert.equal(b.k.calls.includes('auth 0'), false, 'the start has not begun')
  wait2.open()
  assert.equal((await rot).kind, 'published')
  const r3 = await s3
  assert.deepEqual(b.k.calls.slice(-2), ['auth 1', 'sign auth 1'])
  assert.equal((await wallet(b.service, g2, r3, T0 + 2000)).error, undefined)
  // a start that fails does not hold up a change
  b.k.hooks.sign = async () => { b.k.hooks.sign = null; throw new Error('the HSM is away') }
  const failing = b.service.start('cross-device'), then = b.service.rotateKey()
  await assert.rejects(failing)
  assert.equal((await then).kind, 'published')
})

test('an attempt is four rows or none: a creating step that fails or ends unknown rejects, and the start does not repeat it', async () => {
  for (const how of ['failed', 'unknown-lost', 'unknown-written']) {
    const { g, stock, a } = await opened()
    const size = stock.size()
    a.gate.transact = async (keys) => { if (keys.length === 5) stock.plan.push(how) }
    await assert.rejects(a.service.start('cross-device'), (e) => e instanceof LoginStoreError && e.code === (how === 'failed' ? 'failed' : 'unknown'), how)
    assert.deepEqual(a.k.signs(), ['sign auth 0'], 'one round')
    assert.equal(stock.size(), size + 1 + (how === 'unknown-written' ? 4 : 0), `${how}: the reservation, and all four rows or none`)
    a.gate.transact = null
    const r = await a.service.start('cross-device')
    assert.equal(r.kind, 'started', 'a new start is a new attempt')
    assert.equal((await wallet(a.service, g, r, T0)).error, undefined)
  }
  // a reservation that ends unknown rejects before anything is signed
  const { stock, a } = await opened()
  stock.plan.push('unknown-written')
  await assert.rejects(a.service.start('cross-device'), LoginStoreError)
  assert.deepEqual(a.k.calls, [])
})

test('ids that are taken name another attempt: none of its rows is touched, and the start draws again', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const a = instance(g, stock)
  await a.service.open({ log: g.text })
  const first = await a.service.start('cross-device', { binding: 'first' })
  const before = await rowsOf(stock, g, first)
  // a second instance whose random source repeats the first one's bytes for one round
  const b = instance(g, stock, { seed: 0 })
  b.k.calls.length = 0
  const r = await b.service.start('cross-device', { binding: 'second' })
  assert.equal(r.kind, 'started')
  assert.notEqual(r.state, first.state)
  assert.equal(b.k.signs().length, 2, 'the round that met taken ids, and the one after it')
  assert.deepEqual(await rowsOf(stock, g, first), { ...before, started: (await rowsOf(stock, g, first)).started })
  // one id alone is taken (the attempt id, the request id, the nonce): the same
  for (const position of [1, 3, 4]) {
    let n = 1000 * position, calls = 0
    const random = (bytes) => { const b = new Uint8Array(bytes); new DataView(b.buffer).setUint32(0, ++calls === position ? position : ++n); return b }
    const c = instance(g, stock, { random })
    const again = await c.service.start('cross-device')
    assert.equal(again.kind, 'started', String(position))
    assert.equal(c.k.signs().length, 2, String(position))
    assert.deepEqual(await rowsOf(stock, g, first), { ...before, started: (await rowsOf(stock, g, first)).started }, String(position))
  }
  // a source that answers something else than 16 bytes
  for (const bad of [() => new Uint8Array(15), () => [1, 2, 3], () => null]) {
    const c = instance(g, stock, { random: bad })
    await assert.rejects(c.service.start('cross-device'), (e) => e instanceof TypeError && /random did not answer 16 bytes/.test(e.message))
    assert.deepEqual(c.k.signs(), [])
  }
})

test('sweep removes what has run out of the service\'s rows, each at its time, and never the log or the count of the starts', async () => {
  const { g, stock, a } = await opened()
  const r = await a.service.start('cross-device')
  const other = await genesisOf('another service')
  const b = instance(other, stock, { who: 'another service', tag: 9 })
  await b.service.open({ log: other.text })
  await b.service.start('cross-device')
  assert.equal(stock.size(), 12)
  for (const [now, gone, left] of [[r.expiresAt - 1, 0, 12], [r.expiresAt, 2, 10], [r.expiresAt + PICKUP_LIFETIME_MS - 1, 0, 10], [r.expiresAt + PICKUP_LIFETIME_MS, 2, 8]]) {
    a.clock.now = now
    assert.equal(await a.service.sweep(), gone, String(now - r.expiresAt))
    assert.equal(stock.size(), left)
  }
  assert.equal(await a.service.didLog(), g.text)
  assert.deepEqual(Object.keys((await stock.connect().read(`${scope(g)}started`)).slices).length, 1)
  assert.equal((await rowsOf(stock, other, { state: 'x', attempt: 'y' })).started.slices !== undefined, true, 'the rows of the other service stay')
})

// ── orders ───────────────────────────────────────────────────────────────
// Three instances on one stock, each with a script of starts, fetches of a request, sweeps, key changes, a
// deactivation; every read and every
// step (before it, and after it was written and before its caller hears of it), every call of a key and every
// signature parks, and a seeded choice says which parked one goes on. Steps fail and end unknown at random; the
// clock moves both ways. What must hold in every order:
//   - at the moment a creating step has written an attempt, the log kept is the one its request was signed under
//     (the request verifies against that log as a wallet reads it), the window holds, and all four rows are there;
//   - at the moment a start answers `started`, its window holds (the clock has not moved since: the answer and
//     the judgement are in one move); and where no other instance has swept or changed the log since the
//     creating step, everything a wallet needs is there: the request under its id, the nonce open and the
//     attempt's own, the request one the wallet takes against the log served;
//   - a request that is served is the request of the attempt that carries the id asked for;
//   - the log kept verifies and continues what was kept before; a key change that answers `deactivated` called no
//     key (a start may have signed in a round before another instance deactivated: the named limit).
// What it does not reach by its construction: two calls of one instance at once (each thread waits for its call;
// the tests of S8 and of the sweep above hold that order), a store that runs a change twice, ids drawn twice
// (the tests above draw them).
function lcg (seed) { let s = seed >>> 0; return (n) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 2 ** 32 * n) } }

async function runOrder (seed) {
  const rnd = lcg(seed)
  const g = await genesisOf(), stock = memoryLoginStock(), raw = stock.connect()
  let running = 0, wake = null
  const parked = []
  const quiet = () => (running === 0 ? Promise.resolve() : new Promise((r) => { wake = r }))
  const settle = () => { if (--running === 0 && wake) { const w = wake; wake = null; w() } }
  const park = () => new Promise((r) => { parked.push(() => { running++; r() }); settle() })
  const clock = { now: T0 }
  const problems = [], ends = [], handed = [], atCommit = new Map()
  let sweeps = 0
  const headOf = async () => { const row = await raw.read(SELF(g)); const check = await verifyService(g.did, row.log, new Date(T0 + 3_600_000)); return check.ok ? { service: check.service, facts: serviceOf(check.service) } : null }
  const threads = [0, 1, 2].map((i) => {
    const inst = instance(g, stock, { clock, tag: i + 1 })
    inst.gate.read = park
    inst.k.hooks.key = park
    inst.k.hooks.sign = park
    inst.gate.transact = async () => { await park(); const how = [undefined, undefined, undefined, undefined, 'failed', 'unknown-written', 'unknown-lost'][rnd(7)]; if (how) stock.plan.push(how) }
    inst.gate.after = async (keys, failed) => {
      if (failed !== undefined) ends.push(`after ${failed.code}`)
      if (keys.length === 5) {
        // a creating step was written (or decided to write nothing): judged now, before anything else moves
        const attempt = await raw.read(keys[1])
        const others = [await raw.read(keys[2]), await raw.read(keys[3]), await raw.read(keys[4])]
        if (attempt === undefined) { if (others.some((row) => row !== undefined)) problems.push('rows of an attempt without the attempt') } else {
          atCommit.set(keys[1], { sweeps, log: (await raw.read(SELF(g))).log })
          if (others.some((row) => row === undefined)) problems.push('an attempt without its four rows')
          const now = await headOf()
          if (now === null || now.facts.head !== attempt.head || now.facts.deactivated) problems.push('an attempt was created while the log kept was not the one its request was signed under')
          else if (!(await checkRequestObject(attempt.jwt, { clientId: 'decentralized_identifier:' + g.did, service: now.service, nowS: Math.floor(clock.now / 1000) })).ok) problems.push('an attempt was created whose request a wallet does not take at that moment')
          if (!windowHolds(attempt.window, clock.now)) problems.push('an attempt was created outside its window')
        }
      }
      await park()
    }
    const script = ['open', ...Array.from({ length: 6 }, () => ['start', 'start', 'start', 'request', 'sweep', 'rotateKey', 'deactivate', 'start'][rnd(i === 0 ? 6 : 8)])]
    const thread = (async () => {
      for (const op of script) {
        await park()
        const asked = inst.k.calls.length
        try {
          if (op === 'sweep') { sweeps++; await inst.service.sweep(); sweeps++; ends.push('swept'); continue }
          if (op === 'request') {
            const of = handed[rnd(handed.length)]
            if (of === undefined) continue
            const jwt = await inst.service.requestObject(of.requestId)
            ends.push(jwt === null ? 'not served' : 'served')
            if (jwt !== null && jwt !== of.jwt) problems.push('a request was served under the id of another attempt')
            continue
          }
          const r = await (op === 'open' ? inst.service.open({ log: g.text }) : op === 'start' ? inst.service.start('cross-device') : inst.service[op]())
          ends.push(op === 'start' ? r.kind : `${op} ${r.kind ?? 'opened'}`)
          if (r.kind === 'deactivated' && op !== 'start' && inst.k.calls.length !== asked) problems.push(`${op} answered deactivated and had called ${inst.k.calls.slice(asked)}`)
          if (r.kind === 'started') {
            // the answer is judged in the move it arrived in: the clock is the clock of the return
            const row = await raw.read(`${scope(g)}attempt/${r.state}`)
            if (row === undefined || row.closed === true || row.id !== r.attempt) problems.push('a link went out for an attempt that is not there or is closed')
            else if (!windowHolds(row.window, clock.now)) problems.push(`a link went out outside its window (${clock.now - T0} ms)`)
            else {
              handed.push({ requestId: row.requestId, jwt: row.jwt })
              const then = atCommit.get(`${scope(g)}attempt/${r.state}`), log = (await raw.read(SELF(g))).log
              if (then !== undefined && then.sweeps === sweeps && then.log === log) {
                // nothing another instance did stands between the creating step and this answer: a wallet can take it now
                const nonce = await raw.read(`${scope(g)}nonce/${row.nonce}`), named = await raw.read(`${scope(g)}request/${row.requestId}`)
                if (nonce === undefined || nonce.spent || nonce.owner !== `attempt/${row.serial}` || nonce.expires <= clock.now) problems.push('a link went out whose nonce is not open and its own')
                if (named?.state !== r.state || r.requestUri !== `${ORIGIN}${LOGIN_PATHS.request}${row.requestId}`) problems.push('a link went out whose request is not found under its id')
                const served = await verifyService(g.did, log, new Date(clock.now))
                if (!served.ok || !(await checkRequestObject(row.jwt, { clientId: 'decentralized_identifier:' + g.did, service: served.service, nowS: Math.floor(clock.now / 1000) })).ok) problems.push('a link went out that a wallet does not take at that moment')
              }
            }
          }
        } catch (e) {
          ends.push(e instanceof LoginStoreError ? e.code : 'thrown')
          if (!(e instanceof LoginStoreError) && !/no log is kept|does not verify at the service's clock|does not verify as the log of|lies in the future at the time of the step/.test(e.message)) problems.push(`${op}: ${e.message}`)
        }
      }
    })()
    running++
    thread.then(settle, (e) => { problems.push(String(e)); settle() })
    return thread
  })
  let before = null, seen = null
  for (;;) {
    await quiet()
    const row = await raw.read(SELF(g))
    if (row === undefined) { if (before !== null) problems.push('the row of the service is gone') } else if (row.log !== seen) {
      seen = row.log
      const check = await verifyService(g.did, row.log, new Date(T0 + 3_600_000))
      if (!check.ok) problems.push(`the log kept does not verify: ${check.reason}`)
      else {
        const facts = serviceOf(check.service)
        if (before !== null && !(before.versions <= facts.versions && facts.versionIds[before.versions - 1] === before.head)) problems.push('the log kept went back or forked')
        before = facts
      }
    }
    if (parked.length === 0) break
    clock.now = T0 + [0, 0, 0, 1000, 2000, -2000, 150_000, 299_000, 301_000, -70_000][rnd(10)]
    parked.splice(rnd(parked.length), 1)[0]()
  }
  await Promise.all(threads)
  stock.plan.length = 0
  return { problems, ends }
}

test('orders: three instances start, change the key and deactivate in a drawn order, the clock moving: what is created and what goes out is usable then', async () => {
  const seen = {}
  for (let seed = 1; seed <= 30; seed++) {
    const r = await runOrder(seed)
    assert.deepEqual(r.problems, [], `seed ${seed}`)
    for (const end of r.ends) seen[end] = (seen[end] ?? 0) + 1
  }
  // every end a start can come to was drawn (but `full` and `invalid`, which need no order)
  for (const end of ['started', 'deactivated', 'unsettled', 'rotateKey published', 'deactivate published', 'failed', 'unknown', 'swept', 'served', 'not served', 'after unknown', 'after failed']) assert.equal(seen[end] > 0, true, `${end}: ${JSON.stringify(seen)}`)
})
