// login/verifier: the verifier of a service. Of each identifier one copy of
// its log; a login in one step over the row of the DID and the row of the
// nonce. Keeping (a continuation, a fork, a deactivation) and admitting
// (which spends the nonce) are apart. What is kept never goes back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deactivate, rotate, vh } from '../dist/did-log.js'
import { jwsSignWith } from '../dist/login.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { createVerifier, verifierCore, idKey as idKeyOf, nonceKey as nonceKeyOf, EVIDENCE_MAX, NONCE_MAX } from '../dist/login/verifier.js'
import { genesis, change, signerOf, keyOf, at as day, NOW } from './did-log-fixture.mjs'

const AUD = 'decentralized_identifier:did:webvh:QmService:dienst.example'
const T0 = NOW.getTime(), S0 = Math.floor(T0 / 1000)
/** the rows of the verifier of the audience AUD */
const idKey = (did) => idKeyOf(AUD, did), nonceKey = (nonce) => nonceKeyOf(AUD, nonce)
const didOf = (h) => h.log[0].state.id
const headOf = (h) => h.log[h.log.length - 1].versionId

/** a verifier over a fresh stock, with a clock and a source of nonces under the test's hand */
function party (o = {}) {
  const stock = o.stock ?? memoryLoginStock()
  const clock = { now: T0 }
  let n = 0
  const random = (bytes) => { const b = new Uint8Array(bytes); new DataView(b.buffer).setUint32(0, ++n); return b }
  const options = { profile: vh, audience: AUD, now: () => (typeof clock.now === 'function' ? clock.now() : clock.now), store: o.store ?? stock.connect(), random }
  return { stock, clock, verifier: createVerifier(options), core: verifierCore(options), store: stock.connect() }
}
/** the token a wallet sends for the head of `h`, with `over` laid over its claims and `header` over its header */
async function token (h, nonce, over = {}, o = {}) {
  const did = didOf(h)
  const claims = { iss: did, sub: did, aud: AUD, nonce, iat: S0, exp: S0 + 300, ...over }
  return jwsSignWith({ typ: 'JWT', kid: `${did}?versionId=${headOf(h)}#key-1`, ...(o.header ?? {}) }, claims, signerOf(o.key ?? h.auth).sign)
}
const answer = async (p, h, over = {}, o = {}) => { const nonce = o.nonce ?? await p.verifier.issueNonce(); return { nonce, input: { log: h.log, token: await token(h, nonce, over, o), nonce } } }
const login = async (p, h, over = {}, o = {}) => p.verifier.login((await answer(p, h, over, o)).input)

test('a first login: the log is kept and the nonce spent in one step; the same answer again is refused, a new one meets the same head', async () => {
  const p = party(), g = await genesis(vh)
  const a = await answer(p, g)
  const r = await p.verifier.login(a.input)
  assert.deepEqual([r.kind, r.did, r.versionId, r.step], ['ok', didOf(g), headOf(g), 'first contact'])
  assert.deepEqual([r.claims.sub, r.claims.nonce], [didOf(g), a.nonce])
  const held = await p.verifier.holding(didOf(g))
  assert.deepEqual([held.head, held.deactivated, held.contested, held.evidence.length, held.log.length], [headOf(g), false, false, 0, 1])
  assert.equal(held.log[0].versionId, g.log[0].versionId)
  assert.deepEqual(await p.verifier.login(a.input), { kind: 'invalid', reason: 'nonce: already used' })
  assert.equal((await login(p, g)).step, 'same head')
  assert.equal(await p.verifier.holding('did:vh:unknown'), undefined)
})

test('a key change: the continuation is kept and admitted; a device with the old log is stale and is told the head kept', async () => {
  const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  await login(p, g)
  const r = await login(p, c)
  assert.deepEqual([r.kind, r.step, r.versionId], ['ok', 'continued', headOf(c)])
  assert.equal((await p.verifier.holding(didOf(g))).log.length, 2)
  assert.deepEqual(await login(p, g), { kind: 'stale', did: didOf(g), held: headOf(c) })
  // a token under the old head with the new log: not the head's
  const mixed = await answer(p, c)
  mixed.input.token = await token(g, mixed.nonce)
  assert.match((await p.verifier.login(mixed.input)).reason, /token: .*(kid|signature)/)
})

test('keeping and admitting are apart: a continuation whose token does not hold is kept, and its nonce stays open', async () => {
  const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  await login(p, g)
  const bad = await answer(p, c, { aud: 'someone else' })
  assert.deepEqual(await p.verifier.login(bad.input), { kind: 'invalid', reason: 'token: another audience' })
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c), 'the continuation is kept')
  // the nonce is still open: the right answer under it is admitted
  const r = await p.verifier.login({ log: c.log, token: await token(c, bad.nonce), nonce: bad.nonce })
  assert.deepEqual([r.kind, r.step], ['ok', 'same head'])
})

test('a first contact keeps nothing without an admitted login: a token that does not hold, a nonce not issued, an expired one', async () => {
  const p = party(), g = await genesis(vh)
  const rows = p.stock.size()
  assert.match((await login(p, g, { aud: 'x' })).reason, /another audience/)
  assert.deepEqual(await p.verifier.login({ log: g.log, token: await token(g, 'made-up'), nonce: 'made-up' }), { kind: 'invalid', reason: 'nonce: not issued here' })
  assert.deepEqual(await p.verifier.login({ log: g.log, token: await token(g, 'n'.repeat(NONCE_MAX + 1)), nonce: 'n'.repeat(NONCE_MAX + 1) }), { kind: 'invalid', reason: 'nonce: not issued here' })
  const late = await answer(p, g)
  p.clock.now = T0 + 300_000
  assert.deepEqual(await p.verifier.login({ ...late.input, token: await token(g, late.nonce, { iat: S0 + 300, exp: S0 + 600 }) }), { kind: 'invalid', reason: 'nonce: expired' })
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  assert.equal(p.stock.size(), rows + 2, 'only the two nonces that were issued')
})

test('the time of the decision is the time of the step: a token and a nonce that run out while the log is checked are not admitted', async () => {
  const p = party(), g = await genesis(vh)
  const a = await answer(p, g)
  // the clock stands at T0 when the log is verified, and has moved on when the step reads it
  let reads = 0
  p.clock.now = () => (reads++ < 1 ? T0 : T0 + 300_000)
  assert.deepEqual(await p.verifier.login(a.input), { kind: 'invalid', reason: 'token: outside its time' })
  assert.equal(reads, 2, 'the check of the log, the step')
  p.clock.now = T0
  // a token from the future, beyond the tolerance; and one within it
  assert.match((await login(p, g, { iat: S0 + 61, exp: S0 + 361 })).reason, /outside its time/)
  assert.equal((await login(p, g, { iat: S0 + 60, exp: S0 + 360 })).kind, 'ok')
})

test('a fork: two valid continuations are kept as evidence, the identifier is contested for good, and no login for it is admitted, the owner\'s neither', async () => {
  const p = party(), g = await genesis(vh)
  const mine = await change(g, 'owner', 1, 1), theirs = await change(g, 'thief', 1, 1)
  await login(p, g)
  assert.equal((await login(p, mine)).kind, 'ok')
  // the second branch arrives with a token that does not even hold: it is evidence all the same
  assert.deepEqual(await login(p, theirs, { aud: 'x' }), { kind: 'contested', did: didOf(g), held: headOf(mine) })
  let held = await p.verifier.holding(didOf(g))
  assert.deepEqual([held.contested, held.evidence.map((e) => e[e.length - 1].versionId)], [true, [headOf(theirs)]], 'the other branch is the evidence, beside the log kept')
  assert.equal(held.head, headOf(mine), 'the log kept stays')
  // (a continuation of the log kept is kept all the same; its own test is below)
  for (const h of [mine, theirs, g]) assert.equal((await login(p, h)).kind, 'contested')
  // further branches up to the bound; one beyond it is contested and not kept
  const stock = p.stock.size()
  for (let i = 0; i < 6; i++) assert.equal((await login(p, await change(g, `branch ${i}`, 1, 1))).kind, 'contested')
  held = await p.verifier.holding(didOf(g))
  assert.equal(held.evidence.length, EVIDENCE_MAX)
  assert.equal(new Set(held.evidence.map((e) => e[e.length - 1].versionId)).size, EVIDENCE_MAX, 'four branches, each once')
  assert.equal(headOf({ log: held.evidence[0] }), headOf(theirs), 'the first branch that contradicted stays')
  assert.equal(held.head, headOf(mine))
  assert.ok(p.stock.size() > stock, 'only nonces were added')
})

test('a deactivated identifier: kept, without a login, for an identifier the service keeps, and nothing is admitted for it; for one it never admitted nothing is kept', async () => {
  const g = await genesis(vh)
  const gone = { ...g, log: await deactivate(g.log, { profile: vh, signer: signerOf(g.next), time: day(3) }) }
  // known, then deactivated
  const p = party()
  await login(p, g)
  assert.deepEqual(await login(p, gone), { kind: 'invalid', reason: 'the DID is deactivated' })
  assert.deepEqual([(await p.verifier.holding(didOf(g))).deactivated, (await p.verifier.holding(didOf(g))).head], [true, headOf(gone)])
  assert.equal((await login(p, g)).kind, 'stale')
  assert.equal((await login(p, gone)).reason, 'the DID is deactivated')
  // unknown, and deactivated: refused, and nothing is kept for an identifier the service never admitted, with a
  // nonce of the service or without one
  const q = party()
  assert.deepEqual(await login(q, gone), { kind: 'invalid', reason: 'the DID is deactivated' })
  assert.deepEqual(await q.verifier.login({ log: gone.log, token: await token(gone, 'made-up'), nonce: 'made-up' }), { kind: 'invalid', reason: 'the DID is deactivated' })
  assert.equal(await q.verifier.holding(didOf(g)), undefined)
  assert.equal(q.stock.size(), 1, 'the one nonce that was issued')
})

test('what a stranger sends is verified and keeps nothing: the step is the one place that judges an answer', async () => {
  const g = await genesis(vh), p = party()
  for (const nonce of ['made-up', 'x'.repeat(NONCE_MAX + 1), '', 5, undefined]) {
    const r = await p.verifier.login({ log: g.log, token: await token(g, typeof nonce === 'string' && nonce !== '' ? nonce : 'n'), nonce })
    assert.deepEqual(r, { kind: 'invalid', reason: typeof nonce === 'string' && nonce !== '' ? 'nonce: not issued here' : 'no nonce' }, String(nonce).slice(0, 10))
  }
  assert.equal(p.stock.size(), 0)
})

test('two answers under one nonce, one with the first head and one with its continuation, in both orders of their steps: the continuation is kept, and the nonce is spent once', async () => {
  const g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  const pair = () => {
    const stock = memoryLoginStock()
    let n = 0
    const random = (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b }
    const on = (store) => createVerifier({ profile: vh, audience: AUD, now: () => T0, store, random })
    return { stock, on }
  }
  // the first head first: the answer with the continuation stands at its step until the other one is written
  {
    const { stock, on } = pair(), inner = stock.connect()
    let release = null
    const held = { ...inner, transact: async (...a) => { if (release === null) await new Promise((go) => { release = go }); return inner.transact(...a) } }
    const va = on(held), vb = on(stock.connect())
    const nonce = await vb.issueNonce()
    const a = va.login({ log: c.log, token: await token(c, nonce), nonce })
    // by the clock on the wall: its signatures end on the platform's schedule; not reaching the gate fails the test
    for (const until = Date.now() + 20_000; release === null && Date.now() < until;) await new Promise((ok) => setTimeout(ok, 1))
    assert.ok(release !== null, 'the answer with the continuation reached its step')
    const b = await vb.login({ log: g.log, token: await token(g, nonce), nonce })
    release()
    const ra = await a
    assert.deepEqual([b.kind, b.step, ra.kind, ra.reason], ['ok', 'first contact', 'invalid', 'nonce: already used'])
    assert.equal((await vb.holding(didOf(g))).head, headOf(c), 'the continuation is kept, though its login was not admitted')
  }
  // the continuation first
  {
    const { stock, on } = pair()
    const va = on(stock.connect()), vb = on(stock.connect())
    const nonce = await vb.issueNonce()
    const ra = await va.login({ log: c.log, token: await token(c, nonce), nonce })
    const b = await vb.login({ log: g.log, token: await token(g, nonce), nonce })
    assert.deepEqual([ra.kind, ra.step, b.kind, b.held], ['ok', 'first contact', 'stale', headOf(c)])
    assert.equal((await vb.holding(didOf(g))).head, headOf(c))
  }
})

test('an update of an identifier the service keeps is kept whatever the nonce of the answer: none, an empty one, one too long', async () => {
  for (const nonce of [undefined, '', 'n'.repeat(NONCE_MAX + 1), 5]) {
    const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
    await login(p, g)
    const r = await p.verifier.login({ log: c.log, token: await token(c, 'n'), nonce })
    assert.equal(r.kind, 'invalid', String(nonce).slice(0, 10))
    assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c), `kept under the nonce ${String(nonce).slice(0, 10)}`)
  }
  // a deactivation too
  const p = party(), g = await genesis(vh)
  await login(p, g)
  const gone = await deactivate(g.log, { profile: vh, signer: signerOf(g.next), time: day(3) })
  assert.equal((await p.verifier.login({ log: gone, token: 'x', nonce: '' })).kind, 'invalid')
  assert.equal((await p.verifier.holding(didOf(g))).deactivated, true)
})

test('a clock that runs back between the check of the log and the step: a head that lies in the future at the time of the step is neither kept nor admitted', async () => {
  const p = party(), g = await genesis(vh)
  await login(p, g)
  // a key change dated five minutes after T0: at T0 it is at the edge of the tolerance, a second earlier beyond it
  const soon = new Date(T0 + 300_000).toISOString().replace('.000Z', 'Z')
  const [next, auth] = await Promise.all([keyOf('owner update 2'), keyOf('owner auth 1')])
  const c = { ...g, log: await rotate(g.log, { profile: vh, signer: signerOf(g.next), next: [next.pubRaw], authKey: auth.pubRaw, time: soon }), auth }
  const a = await answer(p, c)
  let reads = 0
  // the check of the log at T0, the step a second earlier
  p.clock.now = () => (reads++ < 1 ? T0 : T0 - 1000)
  const r = await p.verifier.login(a.input)
  assert.deepEqual(r, { kind: 'invalid', reason: 'log: the head lies in the future at the time of the step' })
  p.clock.now = T0
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g), 'not kept')
  assert.equal((await p.verifier.login(a.input)).step, 'continued', 'and with the clock where it was, it is')
})

test('a token is taken only with claims that are canonical JSON: a signed claim that is none is an invalid token, not a throw; the nonce stays open, and a continuation that came with it is kept', async () => {
  const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  // a lone surrogate: JSON text takes it, the canonical form does not
  const odd = { extra: '\ud800' }
  const first = await answer(p, g, odd)
  assert.deepEqual(await p.verifier.login(first.input), { kind: 'invalid', reason: 'token: a claim is not canonical JSON' })
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  assert.equal((await p.store.read(nonceKey(first.nonce))).spent, false)
  assert.equal((await p.verifier.login({ log: g.log, token: await token(g, first.nonce), nonce: first.nonce })).kind, 'ok')
  // nesting: as deep as an entry of a log may be, and no deeper (the claims are level 1)
  const nest = (levels) => { let v = 'x'; for (let i = 0; i < levels; i++) v = [v]; return v }
  const deep = await answer(p, g, { extra: nest(32) })
  assert.deepEqual(await p.verifier.login(deep.input), { kind: 'invalid', reason: 'token: a claim is nested deeper than 32 levels' })
  const very = await answer(p, g, { extra: nest(600) })
  assert.deepEqual(await p.verifier.login(very.input), { kind: 'invalid', reason: 'token: a claim is nested deeper than 32 levels' })
  const fits = await answer(p, g, { extra: nest(31) })
  assert.equal((await p.verifier.login(fits.input)).kind, 'ok')
  const second = await answer(p, c, { nested: { deep: ['\udfff'] } })
  assert.deepEqual(await p.verifier.login(second.input), { kind: 'invalid', reason: 'token: a claim is not canonical JSON' })
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c), 'the continuation is kept')
})

test('what login hands back is its own and frozen, the claims to their depth', async () => {
  const p = party(), g = await genesis(vh)
  const r = await login(p, g, { nested: { list: [1, { a: 'b' }] } })
  assert.equal(r.kind, 'ok')
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.claims) && Object.isFrozen(r.claims.nested) && Object.isFrozen(r.claims.nested.list) && Object.isFrozen(r.claims.nested.list[1]))
  assert.deepEqual(r.claims.nested, { list: [1, { a: 'b' }] })
  assert.ok(Object.isFrozen(await login(p, g, { aud: 'x' })))
})

test('a credential that is no credential never stands in the way of the log: a token that cannot be copied, or longer than a token may be, leaves a verified update kept', async () => {
  const cyclic = {}; cyclic.self = cyclic
  for (const bad of [cyclic, { a: 1 }, 5, null, 'x'.repeat(300_000)]) {
    const p = party(), g = await genesis(vh)
    await login(p, g)
    const gone = await deactivate(g.log, { profile: vh, signer: signerOf(g.next), time: day(3) })
    const nonce = await p.verifier.issueNonce()
    const r = await p.verifier.login({ log: gone, token: bad, nonce })
    assert.equal(r.kind, 'invalid', typeof bad)
    assert.equal((await p.verifier.holding(didOf(g))).deactivated, true, `kept with a token that is ${typeof bad}`)
    // a token and a nonce that cannot even be read
    const t = party()
    await login(t, g)
    const unreadable = { log: gone, get token () { throw new Error('no token') }, get nonce () { throw new Error('no nonce') } }
    assert.equal((await t.verifier.login(unreadable)).kind, 'invalid')
    assert.equal((await t.verifier.holding(didOf(g))).deactivated, true)
    assert.deepEqual(await t.verifier.login({ get log () { throw new Error('no log') }, token: 'x', nonce: 'n' }), { kind: 'invalid', reason: 'the log is not JSON data' })
    // and a nonce that cannot be copied
    const q = party()
    await login(q, g)
    assert.equal((await q.verifier.login({ log: gone, token: 'x', nonce: cyclic })).kind, 'invalid')
    assert.equal((await q.verifier.holding(didOf(g))).deactivated, true)
  }
})

test('the rows of the verifier are its own, all of them: a hook that names an identifier or a nonce, of this login or of another, is the caller\'s error', async () => {
  const p = party(), g = await genesis(vh), other = await genesis(vh, 'second')
  await login(p, other)
  const a = await answer(p, g)
  for (const key of [idKey(didOf(other)), idKey('did:vh:whoever'), nonceKey('another'), idKey(didOf(g)), nonceKey(a.nonce), idKeyOf('another audience', 'did:vh:x'), nonceKeyOf('another audience', 'n'), idKey(''), `${nonceKey('x')}/y`]) {
    await assert.rejects(p.core.loginAs('verifier', a.input, { keys: [key], before: () => null }), TypeError, key)
  }
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  assert.equal((await p.core.loginAs('verifier', a.input, { keys: ['attempt/1', 'login/attempt/1'] })).kind, 'ok', 'keys of the caller\'s own are free')
})

test('a contested identifier still keeps what continues the log kept: a deactivation of its branch is kept, and it stays contested; evidence takes one place per branch', async () => {
  const p = party(), g = await genesis(vh)
  const mine = await change(g, 'owner', 1, 1), theirs = await change(g, 'thief', 1, 1)
  await login(p, g); await login(p, mine)
  assert.equal((await login(p, theirs)).kind, 'contested')
  // the other branch grows: the same place of evidence, with the longer log
  const theirs2 = await change(theirs, 'thief', 2, 2), theirs3 = await change(theirs2, 'thief', 3, 3)
  for (const h of [theirs2, theirs3, theirs, theirs2]) assert.equal((await login(p, h)).kind, 'contested')
  let held = await p.verifier.holding(didOf(g))
  assert.deepEqual(held.evidence.map((e) => e[e.length - 1].versionId), [headOf(theirs3)], 'one branch, one place, its longest log')
  // a third branch still finds a place
  const third = await change(g, 'third', 1, 1)
  await login(p, third)
  held = await p.verifier.holding(didOf(g))
  assert.deepEqual(held.evidence.map((e) => e[e.length - 1].versionId), [headOf(theirs3), headOf(third)])
  // the branch kept is continued and then deactivated: kept, contested as before, nothing admitted
  const mine2 = await change(mine, 'owner', 2, 2)
  assert.deepEqual(await login(p, mine2), { kind: 'contested', did: didOf(g), held: headOf(mine2) })
  const gone = await deactivate(mine2.log, { profile: vh, signer: signerOf(mine2.next), time: day(5) })
  assert.equal((await p.verifier.login({ log: gone, token: 'x', nonce: 'n' })).kind, 'contested')
  held = await p.verifier.holding(didOf(g))
  assert.deepEqual([held.deactivated, held.contested, held.log.length, held.evidence.length], [true, true, gone.length, 2])
  // a shorter log of the branch kept changes nothing
  assert.equal((await login(p, mine)).kind, 'contested')
  assert.equal((await p.verifier.holding(didOf(g))).log.length, gone.length)
})

test('two services on one stock: each audience has its own nonces and its own copies of the identifiers, whatever the adapter does', async () => {
  const stock = memoryLoginStock()
  const OTHER = 'decentralized_identifier:did:webvh:QmOther:andere.example'
  let n = 0
  const random = (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b }
  const one = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random })
  const two = createVerifier({ profile: vh, audience: OTHER, now: () => T0, store: stock.connect(), random })
  const g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  // a nonce of the one service is none of the other's: a token made out to the other, under it, is not admitted there
  const nonce = await one.issueNonce()
  const toOther = await token(g, nonce, { aud: OTHER })
  assert.deepEqual(await two.login({ log: g.log, token: toOther, nonce }), { kind: 'invalid', reason: 'nonce: not issued here' })
  assert.equal((await one.login({ log: g.log, token: await token(g, nonce), nonce })).kind, 'ok')
  // what the one keeps of an identifier the other does not: a first contact there, a fork here is none there
  assert.equal(await two.holding(didOf(g)), undefined)
  const theirs = await two.issueNonce()
  const r = await two.login({ log: c.log, token: await token(c, theirs, { aud: OTHER }), nonce: theirs })
  assert.deepEqual([r.kind, r.step], ['ok', 'first contact'])
  assert.deepEqual([(await one.holding(didOf(g))).head, (await two.holding(didOf(g))).head], [headOf(g), headOf(c)])
  // each service sweeps its own rows, by its own clock: one whose clock runs ahead removes no nonce of the other
  const stock2 = memoryLoginStock()
  const ahead = createVerifier({ profile: vh, audience: AUD, now: () => T0 + 300_500, store: stock2.connect(), random })
  const onTime = createVerifier({ profile: vh, audience: OTHER, now: () => T0, store: stock2.connect(), random })
  const theirNonce = await onTime.issueNonce()
  await ahead.issueNonce()
  assert.equal(await ahead.sweep(), 0, 'its own nonce is fresh, and the other service\'s is not its to judge')
  assert.equal(stock2.size(), 2)
  const admitted = await onTime.login({ log: g.log, token: await token(g, theirNonce, { aud: OTHER }), nonce: theirNonce })
  assert.equal(admitted.kind, 'ok')
  // an audience that only differs in a character that a key could swallow is another audience
  // the audience is one segment of the key, whatever it contains
  assert.equal(idKeyOf('a/b', 'did:vh:x'), 'login/a%2Fb/id/did:vh:x')
  assert.equal(nonceKeyOf('a/id/b', 'n'), 'login/a%2Fid%2Fb/nonce/n')
  assert.equal(idKeyOf(AUD, 'x'), `login/${encodeURIComponent(AUD)}/id/x`)
  // an audience that cannot be a segment of a key (and can be in no token either) is refused when the verifier is made
  for (const audience of ['\ud800', 'a\udfffb']) assert.throws(() => createVerifier({ profile: vh, audience, now: () => T0, store: stock.connect(), random }), TypeError)
})

test('sweep: nonces that have run out are removed, and no identifier', async () => {
  const p = party(), g = await genesis(vh)
  await login(p, g)
  await p.verifier.issueNonce()
  assert.equal(p.stock.size(), 3)
  assert.equal(await p.verifier.sweep(), 0)
  p.clock.now = T0 + 300_000
  assert.equal(await p.verifier.sweep(), 2)
  assert.equal(p.stock.size(), 1)
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g))
})

test('a nonce belongs to who issued it: a login under a nonce of another owner is not admitted by the verifier alone', async () => {
  const p = party(), g = await genesis(vh)
  await p.store.transact([nonceKey('of-an-attempt')], () => ({ [nonceKey('of-an-attempt')]: { expires: T0 + 300_000, spent: false, owner: 'attempt' } }))
  const input = { log: g.log, token: await token(g, 'of-an-attempt'), nonce: 'of-an-attempt' }
  assert.deepEqual(await p.verifier.login(input), { kind: 'invalid', reason: 'nonce: not issued here' })
  assert.equal((await p.core.loginAs('attempt', input)).kind, 'ok')
  // and the other way round
  const own = await answer(p, await genesis(vh, 'second'))
  assert.equal((await p.core.loginAs('attempt', own.input)).reason, 'nonce: not issued here')
})

test('what takes part in the step: before skips an answer whole; admit refuses or writes its own rows with the login; a row not named writes nothing', async () => {
  const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  await login(p, g)
  const a = await answer(p, c)
  // skipped: not even the continuation is kept
  assert.deepEqual(await p.core.loginAs('verifier', a.input, { keys: ['mine'], before: () => 'the request is no longer open' }), { kind: 'skipped', reason: 'the request is no longer open' })
  // a hook that decides whether an answer is considered names the rows it decides by: without one it could not be asked in a step
  await assert.rejects(p.core.loginAs('verifier', a.input, { before: () => null }), (e) => e instanceof TypeError && /before names no row/.test(e.message))
  // and it is asked first whatever the log is: an answer that is not to be considered is told nothing of its log
  for (const log of [undefined, 'not a log', [{ versionId: 'x' }]]) assert.deepEqual(await p.core.loginAs('verifier', { ...a.input, log }, { keys: ['mine'], before: () => 'the request is no longer open' }), { kind: 'skipped', reason: 'the request is no longer open' })
  assert.equal((await p.core.loginAs('verifier', { ...a.input, log: 'not a log' }, { keys: ['mine'], before: () => null })).kind, 'invalid')
  // a reason is text a store can carry, whatever the answer carried: in the verifier's own login as well
  const entry = JSON.parse(JSON.stringify(g.log[0])); entry.parameters['\ud800'] = 1
  for (const hooks of [undefined, { keys: ['mine'], before: () => null }]) {
    const said = await p.core.loginAs('verifier', { ...a.input, log: [entry] }, hooks)
    assert.deepEqual([said.kind, /[\ud800-\udfff]/.test(said.reason)], ['invalid', false])
  }
  assert.equal(/[\ud800-\udfff]/.test((await p.verifier.login({ ...a.input, log: [entry] })).reason), false)
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g))
  // refused by the caller: the continuation is kept, the nonce stays open
  assert.deepEqual(await p.core.loginAs('verifier', a.input, { admit: () => ({ refuse: 'no account' }) }), { kind: 'invalid', reason: 'no account', about: 'login' })
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c))
  // admitted, with a row of the caller written in the same step, and the rows it named handed to both
  const seen = []
  const r = await p.core.loginAs('verifier', a.input, {
    keys: ['attempt/1'],
    before: (rows) => { seen.push([...rows.keys()].sort()); return null },
    admit: (ok, rows, now) => ({ write: { 'attempt/1': { did: ok.did, at: now, known: rows.has('attempt/1') } } }),
  })
  assert.equal(r.kind, 'ok')
  assert.deepEqual(await p.store.read('attempt/1'), { at: T0, did: didOf(g), known: false })
  assert.deepEqual(seen, [[]], 'the hooks are handed the rows they named, and none exists yet')
  // the hooks see their own rows and a view of the login: what they do to either reaches nothing of the verifier
  const m = await answer(p, c)
  const meddled = await p.core.loginAs('verifier', m.input, {
    keys: ['attempt/2'],
    before: (rows) => { for (const row of rows.values()) { try { row.spent = true; row.contested = true; row.log = [] } catch { /* frozen */ } } return rows.has(idKey(didOf(g))) || rows.has(nonceKey(m.nonce)) ? 'the verifier\'s rows were handed out' : null },
    admit: (ok) => { try { ok.versionId = 'another'; ok.did = 'did:vh:other' } catch { /* frozen */ } return {} },
  })
  assert.deepEqual([meddled.kind, meddled.did, meddled.versionId], ['ok', didOf(g), headOf(c)])
  assert.equal((await p.verifier.holding(didOf(g))).contested, false)
  // a write to a row the step did not name: the step fails, and neither the login nor the nonce is written
  const b = await answer(p, c)
  await assert.rejects(p.core.loginAs('verifier', b.input, { admit: () => ({ write: { 'somewhere/else': 1 } }) }), TypeError)
  assert.equal((await p.store.read(nonceKey(b.nonce))).spent, false)
  // the caller's rows cannot stand in for the verifier's
  const d = await answer(p, c)
  await assert.rejects(p.core.loginAs('verifier', d.input, { admit: () => ({ write: { [nonceKey(d.nonce)]: { expires: 0, spent: false, owner: 'verifier' } } }) }), /which was not named/)
  await assert.rejects(p.core.loginAs('verifier', d.input, { admit: (ok) => ({ write: { [idKey(ok.did)]: null } }) }), /which was not named/)
  // what a hook writes is taken once: a hook whose rows read differently the second time writes what was checked
  {
    const e = await answer(p, c)
    let reads = 0
    const shifty = { get write () { return ++reads === 1 ? { 'attempt/9': 1 } : { [idKey(didOf(g))]: null, [nonceKey(e.nonce)]: null } } }
    const r = await p.core.loginAs('verifier', e.input, { keys: ['attempt/9'], admit: () => shifty })
    assert.deepEqual([r.kind, reads], ['ok', 1])
    assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c))
    assert.equal((await p.store.read(nonceKey(e.nonce))).spent, true)
  }
  assert.equal((await p.store.read(nonceKey(d.nonce))).spent, false)
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c))
})

test('the three ends of the step: failed changed nothing; unknown rejects, and a reading says what holds', async () => {
  const p = party(), g = await genesis(vh)
  const a = await answer(p, g)
  p.stock.plan.push('failed')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'failed')
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  p.stock.plan.push('unknown-lost')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  p.stock.plan.push('unknown-written')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g), 'it was written')
  assert.deepEqual(await p.verifier.login(a.input), { kind: 'invalid', reason: 'nonce: already used' })
})

test('a store that runs the change again: the decision is made anew, at the time of that run, and only the last run counts', async () => {
  const stock = memoryLoginStock(), inner = stock.connect()
  // every change is run twice, as after a conflict in a database; the second run is the one that is written
  const twice = { ...inner, transact: (keys, change) => inner.transact(keys, (rows) => { change(new Map(rows)); return change(rows) }) }
  const p = party({ stock, store: twice }), g = await genesis(vh)
  const a = await answer(p, g)
  // the token runs out between the two runs: the first run would admit, the second does not
  let reads = 0
  p.clock.now = () => (reads++ < 2 ? T0 : T0 + 300_000)
  const calls = []
  const r = await p.core.loginAs('verifier', a.input, { keys: ['mine'], admit: (ok, rows, now) => { calls.push(now); return { write: { mine: now } } } })
  assert.deepEqual([r, calls], [{ kind: 'invalid', reason: 'token: outside its time', about: 'login' }, [T0]], 'admitted in the first run at T0, refused in the second')
  assert.equal(await inner.read('mine'), undefined)
  assert.equal((await inner.read(nonceKey(a.nonce))).spent, false)
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  // and the other way round: refused first, admitted in the run that counts
  const b = await answer(p, g, { iat: S0 + 600, exp: S0 + 900 })
  reads = 0
  p.clock.now = () => (reads++ < 2 ? T0 : T0 + 600_000)
  // (the nonce is issued at T0 and would have run out: this one is written by hand, open at both times)
  await inner.transact([nonceKey('long')], () => ({ [nonceKey('long')]: { expires: T0 + 900_000, spent: false, owner: 'verifier' } }))
  const late = await p.verifier.login({ log: g.log, token: await token(g, 'long', { iat: S0 + 600, exp: S0 + 900 }), nonce: 'long' })
  assert.deepEqual([late.kind, late.step], ['ok', 'first contact'])
  assert.equal((await inner.read(nonceKey('long'))).spent, true)
  assert.ok(b.nonce.length > 0)
})

test('nothing in an answer makes the verifier throw: every log, token and nonce ends in a result', async () => {
  const p = party(), g = await genesis(vh)
  const nonce = await p.verifier.issueNonce()
  const good = await token(g, nonce)
  const cyclic = {}; cyclic.self = cyclic
  for (const input of [
    null, undefined, 5, 'x', {}, { log: g.log }, { log: g.log, token: good }, { log: g.log, token: good, nonce: 5 }, { log: g.log, token: good, nonce: '' },
    { log: null, token: good, nonce }, { log: [], token: good, nonce }, { log: [{}], token: good, nonce }, { log: 'x', token: good, nonce }, { log: [g.log[0], g.log[0]], token: good, nonce },
    { log: g.log, token: null, nonce }, { log: g.log, token: 'a.b.c', nonce }, { log: g.log, token: {}, nonce }, { log: cyclic, token: good, nonce },
    { log: [{ ...g.log[0], pad: 'x'.repeat(300_000) }], token: good, nonce },
  ]) {
    const r = await p.verifier.login(input)
    assert.ok(r.kind === 'invalid' || r.kind === 'unsupported', `${Object.keys(input ?? {})} ${r.kind}`)
  }
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  assert.equal((await p.verifier.login({ log: g.log, token: good, nonce })).kind, 'ok', 'the nonce was not used up by any of them')
  // a log of another method than the verifier's
  const other = await genesis({ ...vh, method: 'did:vh:2.0' }, 'future')
  assert.equal(other.log[0].parameters.method, 'did:vh:2.0')
  const unsupported = await login(p, other)
  assert.deepEqual([unsupported.kind, /method did:vh:2.0 is not supported/.test(unsupported.reason)], ['unsupported', true])
})

test('issueNonce: 16 fresh bytes as text, open for 300 s; a nonce that is taken is drawn again; what the options lack is the caller\'s error', async () => {
  const p = party()
  const n = await p.verifier.issueNonce()
  assert.match(n, /^[A-Za-z0-9_-]{22}$/)
  assert.deepEqual(await p.store.read(nonceKey(n)), { expires: T0 + 300_000, owner: 'verifier', spent: false })
  // a source that repeats itself once
  const stock = memoryLoginStock()
  let i = 0
  const v = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random: () => Uint8Array.from({ length: 16 }, () => [1, 1, 2][Math.min(i, 2)]).map((x, k) => (k === 15 ? (i++, x) : x)) })
  const [a, b] = [await v.issueNonce(), await v.issueNonce()]
  assert.notEqual(a, b)
  assert.equal(stock.size(), 2)
  const stuck = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random: () => new Uint8Array(16).fill(1) })
  await assert.rejects(stuck.issueNonce(), /keeps answering nonces that are taken/)
  await assert.rejects(createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect() }).issueNonce(), TypeError)
  await assert.rejects(createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random: () => new Uint8Array(8) }).issueNonce(), TypeError)
  for (const bad of [null, {}, { profile: vh, audience: '', now: () => T0, store: stock.connect() }, { profile: vh, audience: AUD, now: T0, store: stock.connect() }, { profile: vh, audience: AUD, now: () => T0, store: {} }, { profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random: 5 }]) {
    assert.throws(() => createVerifier(bad), TypeError)
  }
  await assert.rejects(createVerifier({ profile: vh, audience: AUD, now: () => NaN, store: stock.connect(), random: () => new Uint8Array(16) }).issueNonce(), TypeError)
})

// ── orders ──────────────────────────────────────────────────────────────

const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }

test('orders: logins of one identifier from several devices, a key change, a second branch, a deactivation and replays, over two connections: a nonce is spent once, and what is kept never goes back', { timeout: 120_000 }, async () => {
  const g = await genesis(vh), c1 = await change(g, 'owner', 1, 1), c2 = await change(c1, 'owner', 2, 2)
  const fork = await change(g, 'thief', 1, 1)
  const gone = { ...c1, log: await deactivate(c1.log, { profile: vh, signer: signerOf(c1.next), time: day(4) }) }
  const outcomes = {}
  for (let run = 0; run < 150; run++) {
    const r = rng(run + 1), pick = (n) => Math.floor(r() * n)
    const stock = memoryLoginStock()
    const clock = { now: T0 }
    let n = 0
    const options = (store) => ({ profile: vh, audience: AUD, now: () => clock.now, store, random: (bytes) => { const b = new Uint8Array(bytes); new DataView(b.buffer).setUint32(0, ++n); return b } })
    // a store of its own for every login sent, which notes the row of the identifier as that login's transaction left it
    const noting = () => {
      const inner = stock.connect()
      const note = { row: undefined, ran: false }
      const store = { ...inner, transact: async (keys, change) => { let last; await inner.transact(keys, (rows) => { const w = change(rows); const id = keys.find((k) => /^login\/[^/]+\/id\//.test(k)); last = id === undefined ? undefined : (Object.hasOwn(w, id) ? w[id] : rows.get(id)); return w }); note.row = last; note.ran = true } }
      return { store, note }
    }
    const [va, vb] = [createVerifier(options(stock.connect())), createVerifier(options(stock.connect()))]
    const reader = stock.connect()
    // the states of the identifier this run may show, and the answers under them
    // the family of the run: a second branch, a deactivation, or key changes alone (by the run, not by the draw)
    const family = ['fork', 'gone', 'plain'][run % 3]
    const logs = family === 'fork' ? [g, c1, c2, fork] : family === 'gone' ? [g, c1, gone] : [g, c1, c2]
    const answers = []
    for (let i = 0; i < 8; i++) {
      const h = logs[pick(logs.length)]
      const nonce = await (pick(2) === 0 ? va : vb).issueNonce()
      answers.push({ h, nonce, input: { log: h.log, token: await token(h, nonce, pick(6) === 0 ? { aud: 'x' } : {}), nonce } })
    }
    // each answer is sent once or twice, over either connection, after a drawn number of turns
    const results = []
    const history = []
    const send = async (a) => {
      for (let t = pick(6); t > 0; t--) await new Promise((ok) => setImmediate(ok))
      const mine = noting()
      const res = await createVerifier(options(mine.store)).login(a.input)
      results.push({ a, res, note: mine.note })
      history.push(await reader.read(idKey(didOf(g))))
    }
    await Promise.all(answers.flatMap((a) => (pick(3) === 0 ? [send(a), send(a)] : [send(a)])))
    const where = `run ${run}`
    // S6: a nonce is admitted at most once
    for (const a of answers) assert.ok(results.filter((x) => x.a === a && x.res.kind === 'ok').length <= 1, `${where}: a nonce was admitted twice`)
    // an admitted login was signed under the head the service then kept or under one it continued to
    if (answers.some((a) => a.h === gone)) outcomes['a deactivation sent'] = (outcomes['a deactivation sent'] ?? 0) + 1
    if ((await reader.read(idKey(didOf(g))))?.deactivated) outcomes['a deactivation kept'] = (outcomes['a deactivation kept'] ?? 0) + 1
    for (const { a, res } of results) {
      outcomes[res.kind] = (outcomes[res.kind] ?? 0) + 1
      if (res.kind === 'ok') assert.equal(res.versionId, headOf(a.h), `${where}: admitted under another head than the token's`)
    }
    // an admitted login is under the head its own transaction kept
    for (const x of results) if (x.res.kind === 'ok') assert.deepEqual([x.note.ran, x.note.row?.head], [true, x.res.versionId], `${where}: admitted under ${x.res.versionId}, its own transaction left ${x.note.row?.head}`)
    // S7: over the readings, the log kept only grows by continuation, and contested and deactivated stay
    let before = null
    for (const row of history.filter((x) => x !== undefined)) {
      if (before !== null) {
        assert.ok(row.log.length >= before.log.length, `${where}: the log kept got shorter`)
        assert.equal(row.log[before.log.length - 1].versionId, before.head, `${where}: the log kept is not a continuation of the one before`)
        assert.ok(!(before.contested && !row.contested), `${where}: contested was cleared`)
        assert.ok(!(before.deactivated && !row.deactivated), `${where}: a deactivation was taken back`)
        assert.ok(row.evidence.length >= before.evidence.length && row.evidence.length <= EVIDENCE_MAX)
      }
      before = row
    }
    // once contested or deactivated, nothing more is admitted: the last word of a run with a fork or a deactivation
    const last = await reader.read(idKey(didOf(g)))
    if (last?.contested || last?.deactivated) assert.notEqual((await va.login((await (async () => { const nonce = await va.issueNonce(); return { input: { log: c1.log, token: await token(c1, nonce), nonce } } })()).input)).kind, 'ok', `${where}: admitted after the end`)
  }
  for (const k of ['ok', 'stale', 'contested', 'invalid', 'a deactivation sent', 'a deactivation kept']) assert.ok(outcomes[k] > 0, `the orders reach ${k}: ${JSON.stringify(outcomes)}`)
  assert.ok(typeof keyOf === 'function')
})

test('standing: one step over the identifier\'s row and the caller\'s; the caller is handed the judgement and its own rows, never the verifier\'s', async () => {
  const p = party(), g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  await login(p, g)
  const did = didOf(g)
  const ask = (versionId, keys = ['mine']) => p.core.standing(did, versionId, keys, (stands, rows, now) => ({ write: { mine: { stands, now, saw: [...rows.keys()] } }, result: stands }))
  assert.equal(await ask(headOf(g)), true)
  assert.deepEqual(await p.store.read('mine'), { stands: true, now: T0, saw: [] }, 'its own row, written in the step, with the time of the step')
  assert.equal(await ask('1-another'), false, 'a head the log kept does not contain')
  assert.equal(await p.core.standing('did:vh:unknown', headOf(g), ['mine'], (stands) => ({ result: stands })), false, 'an identifier that is not held')
  // a later head is kept: the earlier one still stands, and so does the later
  await login(p, c)
  assert.deepEqual([await ask(headOf(g)), await ask(headOf(c)), (await p.store.read('mine')).saw], [true, true, ['mine']])
  // contested: nothing stands
  const fork = await change(g, 'thief', 1, 2)
  assert.equal((await login(p, fork)).kind, 'contested')
  assert.deepEqual([await ask(headOf(g)), await ask(headOf(c))], [false, false])
  // deactivated
  const q = party(), h = await genesis(vh, 'someone else')
  await login(q, h)
  const ended = { ...h, log: await deactivate(h.log, { profile: vh, signer: signerOf(h.next), time: day(2) }) }
  await login(q, ended)
  assert.equal(await q.core.standing(didOf(h), headOf(h), ['mine'], (stands) => ({ result: stands })), false)
  // the rows of the verifier are not the caller's to name or to write; nothing is written then
  const before = JSON.stringify(await p.verifier.holding(did))
  for (const key of [idKey(did), idKey('did:vh:another'), nonceKey('x')]) await assert.rejects(p.core.standing(did, headOf(g), [key], (stands) => ({ result: stands })), (e) => e instanceof TypeError && /name a row of the verifier/.test(e.message))
  await assert.rejects(p.core.standing(did, headOf(g), ['mine'], () => ({ write: { [idKey(did)]: null }, result: 1 })), /which was not named/)
  // what a decision writes is taken once, and held to the rows the caller named: a value that reads differently
  // the second time cannot write the identifier's row (which the step itself names)
  let reads = 0
  const shifty = { result: 1, get write () { return ++reads === 1 ? { mine: 1 } : { [idKey(did)]: null } } }
  assert.equal(await p.core.standing(did, headOf(g), ['mine'], () => shifty), 1)
  assert.equal(reads, 1)
  await assert.rejects(p.core.standing(did, headOf(g), ['mine'], () => ({ write: { 'not/named': 1 }, result: 1 })), TypeError)
  for (const [d, v] of [[7, 'x'], ['', 'x'], [did, 7]]) await assert.rejects(p.core.standing(d, v, ['mine'], () => ({ result: 1 })), TypeError)
  assert.equal(JSON.stringify(await p.verifier.holding(did)), before)
})
