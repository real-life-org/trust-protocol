// login/verifier: the verifier of a service. Of each identifier one copy of
// its log; a login in one step over the row of the DID and the row of the
// nonce. Keeping (a continuation, a fork, a deactivation) and admitting
// (which spends the nonce) are apart. What is kept never goes back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deactivate, rotate, vh } from '../dist/did-log.js'
import { jwsSignWith } from '../dist/login.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { createVerifier, verifierCore, idKey, nonceKey, EVIDENCE_MAX, NONCE_MAX } from '../dist/login/verifier.js'
import { genesis, change, signerOf, keyOf, at as day, NOW } from './did-log-fixture.mjs'

const AUD = 'decentralized_identifier:did:webvh:QmService:dienst.example'
const T0 = NOW.getTime(), S0 = Math.floor(T0 / 1000)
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
  // the clock stands at T0 until the log is verified, and has moved on when the step reads it
  let reads = 0
  p.clock.now = () => (reads++ < 2 ? T0 : T0 + 300_000)
  assert.deepEqual(await p.verifier.login(a.input), { kind: 'invalid', reason: 'token: outside its time' })
  assert.equal(reads, 3, 'the look at the nonce before anything is verified, the check of the log, the step')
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
  for (const h of [mine, theirs, g, await change(mine, 'owner', 2, 2)]) assert.equal((await login(p, h)).kind, 'contested')
  // further branches up to the bound; one beyond it is contested and not kept
  const stock = p.stock.size()
  for (let i = 0; i < 6; i++) assert.equal((await login(p, await change(g, `branch ${i}`, 1, 1))).kind, 'contested')
  held = await p.verifier.holding(didOf(g))
  assert.equal(held.evidence.length, EVIDENCE_MAX)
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
  assert.deepEqual(await q.verifier.login({ log: gone.log, token: await token(gone, 'made-up'), nonce: 'made-up' }), { kind: 'invalid', reason: 'nonce: not issued here' })
  assert.equal(await q.verifier.holding(didOf(g)), undefined)
  assert.equal(q.stock.size(), 1, 'the one nonce that was issued')
})

test('what a stranger sends costs one step that writes nothing: for an identifier the service does not keep, under a nonce that is not open, no log is verified and nothing is kept', async () => {
  const g = await genesis(vh)
  let work = 0
  const real = globalThis.crypto.subtle
  const subtle = new Proxy(real, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { work++; return t[k](...a) } : t[k]) })
  const stock = memoryLoginStock()
  let n = 0
  const v = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), subtle, random: (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b } })
  for (const nonce of ['made-up', 'x'.repeat(NONCE_MAX + 1), '', 5]) {
    const r = await v.login({ log: g.log, token: await token(g, typeof nonce === 'string' && nonce !== '' ? nonce : 'n'), nonce })
    assert.equal(r.kind, 'invalid', String(nonce).slice(0, 10))
  }
  assert.equal(work, 0, 'no hash and no signature check')
  assert.equal(stock.size(), 0)
  // the bound of that promise: an answer that names an identifier the service keeps is verified, whoever sends it
  // with an open nonce the log is verified; and for an identifier the service keeps, whatever the nonce
  const nonce = await v.issueNonce()
  assert.equal((await v.login({ log: g.log, token: await token(g, nonce), nonce })).kind, 'ok')
  const before = work
  assert.ok(before > 0)
  assert.equal((await v.login({ log: g.log, token: await token(g, 'made-up'), nonce: 'made-up' })).reason, 'nonce: not issued here')
  assert.ok(work > before, 'a known identifier is verified')
})

test('the look before the check sees the identifier and the nonce at one moment: a continuation that arrives while another answer spends the same nonce is kept', async () => {
  const g = await genesis(vh), c = await change(g, 'owner', 1, 1)
  // every reading and every step of the answer with the continuation is held; the answer with the first head runs between them
  for (let pauseAt = 1; pauseAt <= 4; pauseAt++) {
    const stock = memoryLoginStock(), inner = stock.connect()
    let n = 0, calls = 0, release = null
    const gate = () => (++calls === pauseAt ? new Promise((go) => { release = go }) : Promise.resolve())
    const held = { ...inner, step: async (...a) => { await gate(); return inner.step(...a) }, read: async (...a) => { await gate(); return inner.read(...a) } }
    const random = (bytes) => { const b = new Uint8Array(bytes); b[0] = ++n; return b }
    const va = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: held, random })
    const vb = createVerifier({ profile: vh, audience: AUD, now: () => T0, store: stock.connect(), random })
    const nonce = await vb.issueNonce()
    const a = va.login({ log: c.log, token: await token(c, nonce), nonce })
    for (let i = 0; i < 50 && release === null; i++) await new Promise((ok) => setImmediate(ok))
    const b = await vb.login({ log: g.log, token: await token(g, nonce), nonce })
    if (release !== null) release()
    const ra = await a
    const kept = await vb.holding(didOf(g))
    // whichever came first, the service ends with the continuation, and the nonce was spent once
    assert.equal(kept.head, headOf(c), `paused at ${pauseAt}: a ${ra.kind} ${ra.reason ?? ra.step}, b ${b.kind} ${b.reason ?? b.step}`)
    assert.equal([ra, b].filter((r) => r.kind === 'ok').length, 1, `paused at ${pauseAt}`)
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
  // the look and the check of the log at T0, the step a second earlier
  p.clock.now = () => (reads++ < 2 ? T0 : T0 - 1000)
  const r = await p.verifier.login(a.input)
  assert.deepEqual(r, { kind: 'invalid', reason: 'log: the head lies in the future at the time of the step' })
  p.clock.now = T0
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g), 'not kept')
  assert.equal((await p.verifier.login(a.input)).step, 'continued', 'and with the clock where it was, it is')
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
  await p.store.step([nonceKey('of-an-attempt')], () => T0, () => ({ write: { [nonceKey('of-an-attempt')]: { expires: T0 + 300_000, spent: false, owner: 'attempt' } }, result: null }))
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
  assert.deepEqual(await p.core.loginAs('verifier', a.input, { before: () => 'the request is no longer open' }), { kind: 'invalid', reason: 'the request is no longer open' })
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g))
  // refused by the caller: the continuation is kept, the nonce stays open
  assert.deepEqual(await p.core.loginAs('verifier', a.input, { admit: () => ({ refuse: 'no account' }) }), { kind: 'invalid', reason: 'no account' })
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
  await assert.rejects(p.core.loginAs('verifier', d.input, { admit: () => ({ write: { [nonceKey(d.nonce)]: { expires: 0, spent: false, owner: 'verifier' } } }) }), /a row of the verifier/)
  await assert.rejects(p.core.loginAs('verifier', d.input, { admit: (ok) => ({ write: { [idKey(ok.did)]: null } }) }), /a row of the verifier/)
  assert.equal((await p.store.read(nonceKey(d.nonce))).spent, false)
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(c))
})

test('the three ends of the step: failed changed nothing; unknown rejects, and a reading says what holds', async () => {
  const p = party(), g = await genesis(vh)
  const a = await answer(p, g)
  // the look before the check is a step too: where it fails, the login rejects, and nothing was verified or written
  p.stock.plan.push('failed')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'failed')
  // the step of the decision (the look before it ends as usual)
  p.stock.plan.push(undefined, 'failed')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'failed')
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  p.stock.plan.push(undefined, 'unknown-lost')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal(await p.verifier.holding(didOf(g)), undefined)
  p.stock.plan.push(undefined, 'unknown-written')
  await assert.rejects(p.verifier.login(a.input), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal((await p.verifier.holding(didOf(g))).head, headOf(g), 'it was written')
  assert.deepEqual(await p.verifier.login(a.input), { kind: 'invalid', reason: 'nonce: already used' })
})

test('a store that runs the decision again: only the last run counts, with the rows and the time of then', async () => {
  const stock = memoryLoginStock(), inner = stock.connect()
  let runs = 0
  // the first run of each step is thrown away, as after a conflict in a database
  const twice = { ...inner, step: (keys, clock, decide) => inner.step(keys, clock, (rows, now) => { runs++; decide(new Map(rows), now - 1); return decide(rows, now) }) }
  const p = party({ stock, store: twice }), g = await genesis(vh)
  const calls = []
  const a = await answer(p, g)
  runs = 0
  const r = await p.core.loginAs('verifier', a.input, { keys: ['mine'], admit: (ok, rows, now) => { calls.push(now); return { write: { mine: calls.length } } } })
  assert.deepEqual([r.kind, runs, calls], ['ok', 2, [T0 - 1, T0]], 'two steps (the look, the decision), each decided twice by this store; admit ran in both runs of the decision')
  assert.equal(await inner.read('mine'), 2)
  assert.equal((await inner.read(nonceKey(a.nonce))).spent, true)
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
  const other = await genesis({ ...vh, method: 'did:vh:2.0' }, 'future').catch(() => null)
  if (other !== null) assert.equal((await login(p, other)).kind, 'unsupported')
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
    // a store that notes, for the run of each decision that was written, the result and the row of the identifier as
    // that commit left it
    const commits = []
    const noting = () => {
      const inner = stock.connect()
      return { ...inner, step: async (keys, clock, decide) => { let last; const out = await inner.step(keys, clock, (rows, now) => { const o = decide(rows, now); const id = keys.find((k) => k.startsWith('login/id/')); last = { result: o.result, row: id === undefined ? undefined : (o.write && Object.hasOwn(o.write, id) ? o.write[id] : rows.get(id)) }; return o }); commits.push(last); return out } }
    }
    const [va, vb] = [createVerifier(options(noting())), createVerifier(options(noting()))]
    const reader = stock.connect()
    // the states of the identifier this run may show, and the answers under them
    const logs = pick(3) === 0 ? [g, c1, c2, fork] : pick(2) === 0 ? [g, c1, gone] : [g, c1, c2]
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
      const res = await (pick(2) === 0 ? va : vb).login(a.input)
      results.push({ a, res })
      history.push(await reader.read(idKey(didOf(g))))
    }
    await Promise.all(answers.flatMap((a) => (pick(3) === 0 ? [send(a), send(a)] : [send(a)])))
    const where = `run ${run}`
    // S6: a nonce is admitted at most once
    for (const a of answers) assert.ok(results.filter((x) => x.a === a && x.res.kind === 'ok').length <= 1, `${where}: a nonce was admitted twice`)
    // an admitted login was signed under the head the service then kept or under one it continued to
    for (const { a, res } of results) {
      outcomes[res.kind] = (outcomes[res.kind] ?? 0) + 1
      if (res.kind === 'ok') assert.equal(res.versionId, headOf(a.h), `${where}: admitted under another head than the token's`)
    }
    // an admitted login is under the head the same commit kept
    for (const c of commits) if (c?.result?.kind === 'ok') assert.equal(c.row?.head, c.result.versionId, `${where}: admitted under ${c.result.versionId}, the commit kept ${c.row?.head}`)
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
  for (const k of ['ok', 'stale', 'contested', 'invalid']) assert.ok(outcomes[k] > 0, `the orders reach ${k}: ${JSON.stringify(outcomes)}`)
  assert.ok(typeof keyOf === 'function')
})
