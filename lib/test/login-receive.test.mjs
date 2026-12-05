// login/attempts: the answer of the wallet and giving up. Only a login the verifier admits ends an attempt, in the
// one step that spends its nonce (S2); one login per attempt at most (S3); after a closing nothing is admitted
// (S5); a nonce is spent once, and only for its own attempt (S6); what names no attempt leaves nothing (S9); no
// input throws (S10). Whether an attempt is open is asked in the deciding step, by one rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { vh } from '../dist/did-log.js'
import { memoryLoginStock, LoginStoreError } from '../dist/login/store.js'
import { CODE_LIFETIME_MS } from '../dist/login/attempts.js'
import { genesis, change } from './did-log-fixture.mjs'
import { T0, genesisOf, pause, instance, scope, rowsOf, opened, answerOf, drawnBytes, madeId } from './login-service-world.mjs'

const idOf = (person) => person.log[0].state.id
const headOf = (person) => person.log[person.log.length - 1].versionId
const heldOf = (stock, g, person) => stock.connect().read(`${scope(g)}id/${idOf(person)}`)
const requestIdOf = (started) => started.requestUri.split('/').at(-1)
/** a service, a started attempt, and a person's answer for it */
async function answered (mode = 'cross-device', o = {}) {
  const { g, stock, a } = await opened(o)
  const started = await a.service.start(mode, o.binding ? { binding: o.binding } : undefined)
  const person = await genesis(vh, o.who ?? 'owner')
  const answer = await answerOf(a.service, g, started, person, o.answer)
  a.k.calls.length = 0; a.gate.transacts = 0; a.gate.reads = 0; a.drawn.length = 0
  return { g, stock, a, started, person, answer }
}

test('an answer the verifier admits ends the attempt in one step: the nonce is spent, the login is kept with the attempt, the request is served no more', async () => {
  const { g, stock, a, started, person, answer } = await answered('cross-device', { answer: { claims: { name: 'Ada', picture: 'no picture' } } })
  const r = await a.service.receive(answer)
  assert.deepEqual(r, { kind: 'admitted', mode: 'cross-device' })
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual([a.gate.reads, a.gate.transacts, a.k.calls.length, a.drawn.length], [1, 1, 0, 0], 'one read, one step, no key, no random byte')
  const rows = await rowsOf(stock, g, started)
  assert.deepEqual(rows.attempt.admitted, { did: idOf(person), versionId: headOf(person), at: T0, name: 'Ada' }, 'the name by the rule of login/given; what is no picture is left out')
  assert.equal(rows.nonce.spent, true)
  assert.equal((await heldOf(stock, g, person)).head, headOf(person), 'the verifier keeps the identifier')
  assert.equal(await a.service.requestObject(requestIdOf(started)), null, 'an admitted attempt is not open')
  // the same answer again, and another person's answer for the same attempt: the attempt is not open
  const size = stock.size()
  assert.deepEqual(await a.service.receive(answer), { kind: 'closed' })
  const other = await genesis(vh, 'someone else')
  const late = { ...answer, did_log: other.log.map((e) => JSON.stringify(e) + '\n').join('') }
  assert.deepEqual(await a.service.receive(late), { kind: 'closed' })
  assert.equal(await heldOf(stock, g, other), undefined)
  assert.equal(stock.size(), size)
  assert.deepEqual((await rowsOf(stock, g, started)).attempt.admitted.did, idOf(person))
})

test('on the same device the admission makes the code, in the same step: it names the attempt and runs out 60 s after the admission', async () => {
  const { g, stock, a, started, answer } = await answered('same-device')
  const size = stock.size()
  const r = await a.service.receive(answer)
  assert.deepEqual(Object.keys(r), ['kind', 'mode', 'code'])
  assert.deepEqual([r.kind, r.mode], ['admitted', 'same-device'])
  assert.deepEqual(a.drawn, [16])
  const rows = await rowsOf(stock, g, started)
  assert.equal(r.code, madeId('code', rows.attempt.serial, drawnBytes(5)))
  assert.equal(rows.attempt.admitted.code, r.code)
  assert.deepEqual(await stock.connect().read(`${scope(g)}code/${r.code}`), { state: started.state, serial: rows.attempt.serial, expires: T0 + CODE_LIFETIME_MS })
  assert.equal(stock.size(), size + 2, 'the identifier and the code')
  // the code runs out with a sweep at its time, the attempt stays
  a.clock.now = T0 + CODE_LIFETIME_MS
  assert.equal(await a.service.sweep(), 1)
  assert.equal((await rowsOf(stock, g, started)).attempt.admitted.code, r.code)
})

test('an answer that is refused leaves the attempt and its nonce open; did_log_result says how the log was judged, and only that', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  const open = async () => { const rows = await rowsOf(stock, g, started); return [rows.attempt.admitted, rows.attempt.closed, rows.nonce.spent] }
  const lines = answer.did_log
  const cases = [
    // the log verifies, the login does not: no did_log_result
    [{ ...(await answerOf(a.service, g, started, person, { claims: { aud: 'someone else' } })) }, { kind: 'refused', reason: 'token: another audience' }],
    [{ ...answer, id_token: undefined }, /^token: /],
    [{ ...answer, id_token: 7 }, /^token: /],
    [{ ...answer, id_token: answer.id_token.slice(0, -4) + 'AAAA' }, /^token: /],
    // the log is what is refused
    [{ ...answer, did_log: 'not a log' }, ['invalid', /log/]],
    [{ ...answer, did_log: undefined }, ['invalid', /log/]],
    [{ ...answer, did_log: 7 }, ['invalid', /log/]],
    [{ ...answer, did_log: lines.replace('"versionTime":"2026-11-01', '"versionTime":"2026-11-02') }, ['invalid', /^log: /]],
  ]
  for (const [given, expected] of cases) {
    const r = await a.service.receive(given)
    if (expected instanceof RegExp) { assert.equal(r.kind, 'refused'); assert.match(r.reason, expected); assert.equal('didLogResult' in r, false, r.reason) } else if (Array.isArray(expected)) { assert.deepEqual([r.kind, r.didLogResult], ['refused', expected[0]]); assert.match(r.reason, expected[1]) } else assert.deepEqual(r, expected)
    assert.equal(Object.isFrozen(r), true)
    assert.deepEqual(await open(), [undefined, undefined, false], JSON.stringify(r))
  }
  assert.equal(await heldOf(stock, g, person), undefined, 'nothing is kept for an identifier that was never admitted')
  assert.equal(typeof await a.service.requestObject(requestIdOf(started)), 'string', 'the request is still served')
  // and the right answer is admitted after all of them
  assert.equal((await a.service.receive(answer)).kind, 'admitted')
})

test('stale and contested: the verifier\'s judgement of the log goes to the wallet, with the head kept; a continuation is kept whatever the token', async () => {
  const { g, stock, a } = await opened()
  const person = await genesis(vh, 'owner'), next = await change(person, 'owner', 1, 1), fork = await change(person, 'thief', 1, 2)
  const login = async (who, o) => { const started = await a.service.start('cross-device'); return { started, r: await a.service.receive(await answerOf(a.service, g, started, who, o)) } }
  assert.equal((await login(person)).r.kind, 'admitted')
  // the continuation with a token that does not hold: refused as a login, kept as a log
  const bad = await login(next, { claims: { aud: 'someone else' } })
  assert.deepEqual(bad.r, { kind: 'refused', reason: 'token: another audience' })
  assert.equal((await heldOf(stock, g, person)).head, headOf(next), 'the continuation is kept')
  assert.equal((await rowsOf(stock, g, bad.started)).nonce.spent, false)
  // a device with the old log
  const stale = await login(person)
  assert.deepEqual(stale.r, { kind: 'refused', reason: 'the log is behind the one kept', didLogResult: 'stale', heldVersionId: headOf(next) })
  // a second continuation of the first entry: contested from now on, the owner's login as well
  assert.deepEqual((await login(fork)).r, { kind: 'refused', reason: 'the identifier is contested', didLogResult: 'contested' })
  assert.deepEqual((await login(next)).r, { kind: 'refused', reason: 'the identifier is contested', didLogResult: 'contested' })
  for (const one of [bad, stale]) assert.equal((await rowsOf(stock, g, one.started)).attempt.admitted, undefined)
})

test('S9: a state that names no attempt ends at the first read; for an attempt that is not open nothing is judged, kept or spent', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  const size = stock.size()
  // no state, a state of another form (no read at all), a state that names nothing (one read)
  for (const state of [undefined, null, 7, '', 'x', started.attempt + 'x', started.state.slice(1), { toString: () => started.state }]) {
    a.gate.reads = 0
    assert.deepEqual(await a.service.receive({ ...answer, state }), { kind: 'unknown' }, String(state))
    assert.equal(a.gate.reads, 0)
  }
  for (const state of [started.attempt, requestIdOf(started), madeId('state', '9.0', drawnBytes(1))]) {
    a.gate.reads = 0
    assert.deepEqual(await a.service.receive({ ...answer, state }), { kind: 'unknown' })
    assert.deepEqual([a.gate.reads, a.gate.transacts], [1, 0], 'one read, no step: nothing of a stranger\'s answer is verified')
  }
  assert.equal(stock.size(), size)
  // the window has run out: the attempt is not open, and a log that would be kept for an open one is not
  a.clock.now = started.expiresAt
  assert.deepEqual(await a.service.receive(answer), { kind: 'closed' })
  assert.deepEqual(await a.service.receive({ state: started.state, error: 'user_cancelled' }), { kind: 'closed' })
  a.clock.now = T0
  // given up: the same
  assert.deepEqual(await a.service.forget(started.attempt), { kind: 'forgotten' })
  assert.deepEqual(await a.service.receive(answer), { kind: 'closed' })
  // whatever the log of the answer is: one that is none, that does not verify, that is too long, none at all
  for (const did_log of [undefined, 7, 'not a log', answer.did_log.replace('"versionTime":"2026-11-01', '"versionTime":"2026-11-02'), JSON.stringify({ a: 'x'.repeat(300_000) })]) {
    assert.deepEqual(await a.service.receive({ ...answer, did_log }), { kind: 'closed' }, String(did_log).slice(0, 30))
    assert.deepEqual(await a.service.receive({ state: started.state, did_log }), { kind: 'closed' })
  }
  assert.equal(await heldOf(stock, g, person), undefined)
  assert.equal(stock.size(), size)
  // a held identifier's continuation that comes for a closed attempt is not kept either
  const again = await a.service.start('cross-device')
  assert.equal((await a.service.receive(await answerOf(a.service, g, again, person))).kind, 'admitted')
  const third = await a.service.start('cross-device')
  const next = await change(person, 'owner', 1, 1)
  const late = await answerOf(a.service, g, third, next)
  await a.service.forget(third.attempt)
  assert.deepEqual(await a.service.receive(late), { kind: 'closed' })
  assert.equal((await heldOf(stock, g, person)).head, headOf(person), 'the log kept is as it was')
})

test('an error answer of the wallet is taken note of for an open attempt; a cancellation is noted for the browser that waits on another device', async () => {
  for (const mode of ['cross-device', 'same-device']) {
    const { g, stock, a, started, answer } = await answered(mode)
    const noticeOf = async () => (await rowsOf(stock, g, started)).attempt.notice
    for (const error of ['access_denied', 'subject_syntax_types_not_supported']) {
      const r = await a.service.receive({ state: started.state, error })
      assert.deepEqual(r, { kind: 'acknowledged' })
      assert.equal(Object.isFrozen(r), true)
      assert.equal(await noticeOf(), undefined, String(error))
    }
    // The profile knows two answers. An error answer is a code and nothing beside it: an error that is no text or
    // empty, and an error beside a token or a log, are neither answer; nothing is read, noted or judged for them,
    // whatever attempt they name
    const before = JSON.stringify(await rowsOf(stock, g, started))
    a.gate.reads = 0
    for (const given of [{ state: started.state, error: '' }, { state: started.state, error: 7 }, { state: started.state, error: {} }, { ...answer, error: 'user_cancelled' }, { state: started.state, error: 'user_cancelled', did_log: answer.did_log }, { state: started.state, error: 'user_cancelled', id_token: '' }, { state: 'no state', error: '' },
      // a field that is there is there, whatever it is: null is not absent
      { ...answer, error: null }, { state: started.state, error: 'user_cancelled', id_token: null }, { state: started.state, error: 'user_cancelled', did_log: null }]) {
      const r = await a.service.receive(given)
      assert.deepEqual([r.kind, 'didLogResult' in r], ['refused', false])
      assert.match(r.reason, /not an answer of the profile/)
    }
    assert.deepEqual([a.gate.reads, JSON.stringify(await rowsOf(stock, g, started))], [0, before])
    assert.deepEqual(await a.service.receive({ state: started.state, error: 'user_cancelled' }), { kind: 'acknowledged' })
    assert.equal(await noticeOf(), mode === 'cross-device' ? 'user_cancelled' : undefined)
    assert.equal((await rowsOf(stock, g, started)).nonce.spent, false, 'the attempt and its nonce stay open')
    // the person confirms after all: the admission takes the notice away
    assert.equal((await a.service.receive(answer)).kind, 'admitted')
    assert.equal(await noticeOf(), undefined)
    assert.deepEqual(await a.service.receive({ state: started.state, error: 'user_cancelled' }), { kind: 'closed' })
  }
})

test('forget: the browser that began an attempt closes it, with the binding it began it with; from that step on nothing is admitted and nothing served', async () => {
  const { g, stock, a, started, answer } = await answered('cross-device', { binding: 'cookie-1' })
  const before = JSON.stringify(await rowsOf(stock, g, started))
  // another binding, none, one of another kind: refused, nothing changed
  for (const o of [{ binding: 'cookie-2' }, {}, undefined, null, { binding: 7 }, { get binding () { throw new Error('getter') } }]) {
    assert.deepEqual(await a.service.forget(started.attempt, o), { kind: 'refused' })
    assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before)
  }
  // ids that name no attempt: another form (no read), the state, an id that was never made
  for (const id of [undefined, null, 7, '', 'x', started.attempt + 'x', { toString: () => started.attempt }]) {
    a.gate.reads = 0
    assert.deepEqual(await a.service.forget(id, { binding: 'cookie-1' }), { kind: 'unknown' })
    assert.equal(a.gate.reads, 0, String(id))
  }
  for (const id of [started.state, madeId('attempt', '9.0', drawnBytes(1))]) assert.deepEqual(await a.service.forget(id, { binding: 'cookie-1' }), { kind: 'unknown' })
  assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before)
  a.gate.reads = 0; a.gate.transacts = 0
  const r = await a.service.forget(started.attempt, { binding: 'cookie-1' })
  assert.deepEqual(r, { kind: 'forgotten' })
  assert.equal(Object.isFrozen(r), true)
  assert.deepEqual([a.gate.reads, a.gate.transacts, a.k.calls.length], [2, 1, 0])
  const rows = await rowsOf(stock, g, started)
  assert.deepEqual([rows.attempt.closed, rows.nonce.spent], [true, true])
  assert.equal(await a.service.requestObject(requestIdOf(started)), null)
  assert.deepEqual(await a.service.receive(answer), { kind: 'closed' })
  // again: forgotten, and nothing is written
  const after = JSON.stringify(await rowsOf(stock, g, started))
  assert.deepEqual(await a.service.forget(started.attempt, { binding: 'cookie-1' }), { kind: 'forgotten' })
  assert.equal(JSON.stringify(await rowsOf(stock, g, started)), after)

  // an attempt begun without a binding is closed by its id alone, whatever binding is handed in
  const bare = await a.service.start('cross-device')
  assert.deepEqual(await a.service.forget(bare.attempt, { binding: 'anything' }), { kind: 'forgotten' })
  // an admitted attempt that is given up is closed, and keeps what was admitted (it is never handed out)
  const one = await a.service.start('cross-device', { binding: 'cookie-3' })
  const person = await genesis(vh, 'owner')
  assert.equal((await a.service.receive(await answerOf(a.service, g, one, person))).kind, 'admitted')
  assert.deepEqual(await a.service.forget(one.attempt, { binding: 'cookie-3' }), { kind: 'forgotten' })
  const closed = (await rowsOf(stock, g, one)).attempt
  assert.deepEqual([closed.closed, closed.admitted.did], [true, idOf(person)])
  // a run-out attempt whose rows are still there is closed too; one that was swept names nothing
  const old = await a.service.start('cross-device')
  a.clock.now = old.expiresAt + 1000
  assert.deepEqual(await a.service.forget(old.attempt), { kind: 'forgotten' })
  a.clock.now = old.expiresAt + 400_000
  await a.service.sweep()
  assert.deepEqual(await a.service.forget(old.attempt), { kind: 'unknown' })
})

test('S5, every order of a closing and an answer: whichever step comes first decides; after a closing nothing is admitted', async () => {
  // the answer has read its attempt and waits before its step; the closing runs
  {
    const { g, stock, a, started, person, answer } = await answered()
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.some((k) => k.includes('/id/'))) { a.gate.transact = null; await hold.wait() } }
    const receiving = a.service.receive(answer)
    await hold.reached
    assert.deepEqual(await a.service.forget(started.attempt), { kind: 'forgotten' })
    hold.open()
    assert.deepEqual(await receiving, { kind: 'closed' })
    assert.equal(await heldOf(stock, g, person), undefined, 'nothing was judged or kept')
    assert.equal((await rowsOf(stock, g, started)).attempt.admitted, undefined)
  }
  // the closing has read its attempt and waits before its step; the answer is admitted; then the closing closes it
  {
    const { g, stock, a, started, answer } = await answered()
    const hold = pause()
    a.gate.transact = async (keys) => { if (keys.some((k) => k.includes('/try/'))) { a.gate.transact = null; await hold.wait() } }
    const forgetting = a.service.forget(started.attempt)
    await hold.reached
    assert.equal((await a.service.receive(answer)).kind, 'admitted')
    hold.open()
    assert.deepEqual(await forgetting, { kind: 'forgotten' })
    const row = (await rowsOf(stock, g, started)).attempt
    assert.deepEqual([row.closed, typeof row.admitted.did], [true, 'string'])
  }
  // a closing whose step failed closed nothing; one whose end is not known may have
  for (const how of ['failed', 'unknown-lost', 'unknown-written']) {
    const { g, stock, a, started, answer } = await answered()
    a.gate.transact = async () => { a.gate.transact = null; stock.plan.push(how) }
    await assert.rejects(a.service.forget(started.attempt), (e) => e instanceof LoginStoreError && e.code === (how === 'failed' ? 'failed' : 'unknown'))
    assert.equal((await rowsOf(stock, g, started)).attempt.closed, how === 'unknown-written' ? true : undefined)
    assert.equal((await a.service.receive(answer)).kind, how === 'unknown-written' ? 'closed' : 'admitted', how)
  }
})

test('S3, S6: two answers for one attempt at once admit one login; the attempt carries the identifier of the answer that was admitted', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  const other = await genesis(vh, 'someone else')
  const second = await answerOf(a.service, g, started, other)
  const b = instance(g, stock, { tag: 2 })
  // both have read the open attempt and verified before either decides
  const hold = pause(); let waiting = 0
  a.gate.transact = b.gate.transact = async () => { if (++waiting === 2) hold.open(); await hold.wait() }
  const [ra, rb] = await Promise.all([a.service.receive(answer), b.service.receive(second)])
  assert.deepEqual([ra.kind, rb.kind].sort(), ['admitted', 'closed'])
  const won = ra.kind === 'admitted' ? person : other, lost = ra.kind === 'admitted' ? other : person
  const rows = await rowsOf(stock, g, started)
  assert.equal(rows.attempt.admitted.did, idOf(won))
  assert.equal(rows.nonce.spent, true)
  assert.equal((await heldOf(stock, g, won)).head, headOf(won))
  assert.equal(await heldOf(stock, g, lost), undefined, 'the answer that came second was not judged')
  // a token for the nonce of another attempt is not admitted for this one
  a.gate.transact = null
  const s1 = await a.service.start('cross-device'), s2 = await a.service.start('cross-device')
  const third = await genesis(vh, 'a third')
  const swapped = { ...(await answerOf(a.service, g, s1, third)), state: s2.state }
  const r = await a.service.receive(swapped)
  assert.deepEqual([r.kind, 'didLogResult' in r], ['refused', false])
  assert.match(r.reason, /^token: /)
  assert.deepEqual([(await rowsOf(stock, g, s1)).nonce.spent, (await rowsOf(stock, g, s2)).nonce.spent], [false, false])
})

test('a step acts on the attempt it read, by its serial: a row of another serial under the same state is not this attempt', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  const raw = stock.connect()
  const A = `${scope(g)}attempt/${started.state}`
  const mine = await raw.read(A)
  // between the read and the step the row is another creation's (same ids, same nonce, another serial)
  const swap = async () => { await raw.transact([A], () => ({ [A]: { ...mine, serial: '7.0' } })) }
  a.gate.transact = async (keys) => { if (keys.length > 1) { a.gate.transact = null; await swap() } }
  assert.deepEqual(await a.service.receive(answer), { kind: 'closed' })
  assert.equal(await heldOf(stock, g, person), undefined)
  await raw.transact([A], () => ({ [A]: mine }))
  a.gate.transact = async (keys) => { if (keys.length === 1) { a.gate.transact = null; await swap() } }
  assert.deepEqual(await a.service.receive({ state: started.state, error: 'user_cancelled' }), { kind: 'closed' })
  assert.equal((await raw.read(A)).notice, undefined)
  await raw.transact([A], () => ({ [A]: mine }))
  a.gate.transact = async (keys) => { if (keys.length === 3) { a.gate.transact = null; await swap() } }
  assert.deepEqual(await a.service.forget(started.attempt), { kind: 'unknown' })
  assert.deepEqual([(await raw.read(A)).closed, (await rowsOf(stock, g, started)).nonce.spent], [undefined, false])
})

test('a store that runs the deciding step again: the code is decided anew; a code that is taken in the run that counts admits nothing', async () => {
  const { g, stock, a, started, answer } = await answered('same-device')
  const raw = stock.connect()
  const serial = (await rowsOf(stock, g, started)).attempt.serial
  const C = `${scope(g)}code/${madeId('code', serial, drawnBytes(5))}`
  // the first run of the change sees the code free and would admit; before the run that counts the code is taken
  const inner = a.options.store
  const twice = {
    read: (key) => inner.read(key),
    sweep: (prefix, now) => inner.sweep(prefix, now),
    transact: async (keys, change) => {
      if (!keys.includes(C)) return inner.transact(keys, change)
      const seen = new Map()
      for (const k of keys) { const row = await raw.read(k); if (row !== undefined) seen.set(k, row) }
      const first = change(seen)
      assert.equal(Object.keys(first).includes(C), true, 'the first run made the code')
      await raw.transact([C], () => ({ [C]: { someone: 'else' } }))
      return inner.transact(keys, change)
    },
  }
  const { createLoginService } = await import('../dist/login/attempts.js')
  const again = createLoginService({ ...a.options, store: twice })
  const r = await again.receive(answer)
  assert.deepEqual(r, { kind: 'refused', reason: 'the code is taken' })
  const rows = await rowsOf(stock, g, started)
  assert.deepEqual([rows.attempt.admitted, rows.nonce.spent], [undefined, false], 'neither the admission nor the code of the first run counts')
  assert.deepEqual(await raw.read(C), { someone: 'else' })
  // the next answer draws another code and is admitted
  const ok = await again.receive(answer)
  assert.equal(ok.kind, 'admitted')
  assert.notEqual(`${scope(g)}code/${ok.code}`, C)
})

test('an admission whose step ends unknown rejects; the answer sent again finds the attempt as the store holds it', async () => {
  for (const how of ['failed', 'unknown-lost', 'unknown-written']) {
    const { g, stock, a, started, answer } = await answered()
    a.gate.transact = async () => { a.gate.transact = null; stock.plan.push(how) }
    await assert.rejects(a.service.receive(answer), (e) => e instanceof LoginStoreError && e.code === (how === 'failed' ? 'failed' : 'unknown'))
    const written = how === 'unknown-written'
    assert.equal((await rowsOf(stock, g, started)).attempt.admitted !== undefined, written, how)
    assert.equal((await a.service.receive(answer)).kind, written ? 'closed' : 'admitted', how)
    assert.equal((await rowsOf(stock, g, started)).nonce.spent, true)
  }
})

test('S10: whatever is handed in, receive and forget answer a value; what is judged is what was handed in at the call', async () => {
  const { g, stock, a, started, answer } = await answered()
  const throwing = new Proxy({}, { get () { throw new Error('getter') } })
  for (const given of [undefined, null, 7, 'state', [], {}, throwing, { state: throwing }, { get state () { throw new Error('getter') } }]) {
    assert.deepEqual(await a.service.receive(given), { kind: 'unknown' })
    assert.deepEqual(await a.service.forget(given, given), { kind: 'unknown' })
  }
  // fields that cannot be read are absent: the attempt is known, the answer has no token and no log
  const partly = { state: started.state, get id_token () { throw new Error('getter') }, get did_log () { throw new Error('getter') }, get error () { throw new Error('getter') } }
  assert.equal((await a.service.receive(partly)).kind, 'refused')
  // the answer is read once, at the call: what the caller changes while the read is under way is not judged
  const hold = pause()
  a.gate.read = async () => { a.gate.read = null; await hold.wait() }
  const mine = { ...answer }
  const receiving = a.service.receive(mine)
  await hold.reached
  mine.id_token = 'changed'; mine.did_log = 'changed'; mine.error = 'user_cancelled'; mine.state = 'changed'
  hold.open()
  assert.equal((await receiving).kind, 'admitted')
  assert.equal((await rowsOf(stock, g, started)).attempt.notice, undefined)
})

// ── orders ───────────────────────────────────────────────────────────────
// Three instances on one stock; attempts are started, answered (by the right person, by another one, with a token
// that does not hold), cancelled by the wallet, given up, fetched and swept, every read and every step parked and
// released in a seeded order, steps failing or ending unknown at random, the clock moving both ways. What must hold
// after every move, for every attempt that was started:
//   - its nonce is spent exactly where it is admitted or closed (S2, S6);
//   - what it is admitted with never changes, and is the identifier of an answer that was sent for it (S3);
//   - once a closing of it has answered `forgotten`, it is closed for good and no answer begun after that is
//     admitted for it (S5);
//   - a request that is served is the request of an attempt that is open at that move.
// What it does not reach by its construction: two calls of one instance at once, a store that runs a change twice
// (the test above), ids made twice (they are not).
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
  const problems = [], ends = []
  /** every attempt that was started: what was sent for it, what was answered */
  const attempts = []
  const openNow = (row) => row !== undefined && row.closed !== true && row.admitted === undefined && Math.floor(clock.now / 1000) < row.window.exp && row.window.iat <= Math.floor(clock.now / 1000) + 60
  const threads = [0, 1, 2].map((i) => {
    const inst = instance(g, stock, { clock, tag: i + 1 })
    const script = ['open', 'start', ...Array.from({ length: 7 }, () => ['start', 'answer', 'answer', 'answer', 'wrong', 'cancel', 'forget', 'fetch', 'sweep'][rnd(9)])]
    const thread = (async () => {
      for (const op of script) {
        await park()
        const of = attempts[rnd(attempts.length)]
        try {
          if (op === 'open') { await inst.service.open({ log: g.text }); continue }
          if (op === 'start') { const r = await inst.service.start(rnd(2) ? 'cross-device' : 'same-device'); if (r.kind === 'started') attempts.push({ ...r, sent: new Set(), admitted: 0, forgotten: false, row: await raw.read(`${scope(g)}attempt/${r.state}`) }); ends.push(r.kind); continue }
          if (op === 'sweep') { await inst.service.sweep(); ends.push('swept'); continue }
          if (of === undefined) continue
          if (op === 'fetch') {
            const jwt = await inst.service.requestObject(of.requestUri.split('/').at(-1))
            ends.push(jwt === null ? 'not served' : 'served')
            if (jwt !== null && (jwt !== of.row.jwt || !openNow(await raw.read(`${scope(g)}attempt/${of.state}`)))) problems.push('a request was served for an attempt that is not open')
            continue
          }
          if (op === 'forget') { const r = await inst.service.forget(of.attempt); ends.push(r.kind); if (r.kind === 'forgotten') of.forgotten = true; continue }
          if (op === 'cancel') { const r = await inst.service.receive({ state: of.state, error: 'user_cancelled' }); ends.push(`cancel ${r.kind}`); continue }
          // an answer: built without the service (the nonce is the attempt's), by one of the people
          const person = people[rnd(people.length)]
          const wasForgotten = of.forgotten
          const answer = await signed(g, of, person, op === 'wrong' ? { aud: 'someone else' } : {}, clock.now)
          of.sent.add(idOf(person))
          const r = await inst.service.receive(answer)
          ends.push(`${op} ${r.kind}`)
          if (r.kind === 'admitted') {
            of.admitted++
            if (op === 'wrong') problems.push('an answer whose token does not hold was admitted')
            if (wasForgotten) problems.push('an answer begun after a closing was admitted')
          }
        } catch (e) {
          ends.push(e instanceof LoginStoreError ? e.code : 'thrown')
          if (!(e instanceof LoginStoreError) && !/no log is kept|does not verify at the service's clock/.test(e.message)) problems.push(`${op}: ${e.message}`)
        }
      }
    })()
    inst.gate.read = park
    inst.gate.transact = async () => { await park(); const how = [undefined, undefined, undefined, undefined, undefined, 'failed', 'unknown-written', 'unknown-lost'][rnd(8)]; if (how) stock.plan.push(how) }
    running++
    thread.then(settle, (e) => { problems.push(String(e)); settle() })
    return thread
  })
  for (;;) {
    await quiet()
    for (const of of attempts) {
      const row = await raw.read(`${scope(g)}attempt/${of.state}`)
      if (row === undefined) continue                                  // swept
      const nonce = await raw.read(`${scope(g)}nonce/${row.nonce}`)
      if (nonce !== undefined && nonce.spent !== (row.admitted !== undefined || row.closed === true)) problems.push(`the nonce of an attempt is ${nonce.spent ? 'spent' : 'open'} while it is ${row.admitted ? 'admitted' : row.closed ? 'closed' : 'open'}`)
      if (row.admitted !== undefined && !of.sent.has(row.admitted.did)) problems.push('an attempt is admitted with an identifier no answer for it carried')
      if (of.was?.admitted !== undefined && JSON.stringify(of.was.admitted) !== JSON.stringify(row.admitted)) problems.push('what an attempt was admitted with changed')
      if (of.was?.closed === true && row.closed !== true) problems.push('a closed attempt is open again')
      if (of.forgotten && row.closed !== true) problems.push('a closing answered forgotten and the attempt is not closed')
      if (row.admitted?.code !== undefined && row.mode !== 'same-device') problems.push('a code for an attempt of another device')
      of.was = row
    }
    if (parked.length === 0) break
    clock.now = T0 + [0, 0, 0, 1000, 2000, -2000, 100_000, 250_000, 301_000, -50_000][rnd(10)]
    parked.splice(rnd(parked.length), 1)[0]()
  }
  await Promise.all(threads)
  stock.plan.length = 0
  for (const of of attempts) if (of.admitted > 1) problems.push('two answers were admitted for one attempt')
  return { problems, ends }
}
/** An answer for an attempt, signed by a person at a time, from what the test knows of the attempt (no call of the service). */
async function signed (g, of, person, over, now) {
  const { jwsSignWith } = await import('../dist/login.js')
  const { signerOf } = await import('./did-log-fixture.mjs')
  const did = idOf(person), iat = Math.floor(now / 1000)
  const claims = { iss: did, sub: did, aud: 'decentralized_identifier:' + g.did, nonce: of.row.nonce, iat, exp: iat + 300, ...over }
  return { state: of.state, id_token: await jwsSignWith({ typ: 'JWT', kid: `${did}?versionId=${headOf(person)}#key-1` }, claims, signerOf(person.auth).sign), did_log: person.log.map((e) => JSON.stringify(e) + '\n').join('') }
}

test('orders: answers, cancellations, closings, fetches and sweeps of three instances in a drawn order: one login per attempt, a nonce spent only with it, nothing after a closing', async () => {
  const people = [await genesis(vh, 'owner'), await genesis(vh, 'someone else'), await genesis(vh, 'a third')]
  const seen = {}
  for (let seed = 1; seed <= 30; seed++) {
    const r = await runOrder(seed, people)
    assert.deepEqual(r.problems, [], `seed ${seed}`)
    for (const end of r.ends) seen[end] = (seen[end] ?? 0) + 1
  }
  for (const end of ['started', 'answer admitted', 'answer closed', 'answer refused', 'wrong refused', 'wrong closed', 'cancel acknowledged', 'cancel closed', 'forgotten', 'served', 'not served', 'swept', 'failed', 'unknown']) assert.equal(seen[end] > 0, true, `${end}: ${JSON.stringify(seen)}`)
})

test('the options are read once: the clock and the store an answer is decided with are the ones the attempt was started with', async () => {
  const g = await genesisOf(), stock = memoryLoginStock()
  const base = instance(g, stock).options
  const { createLoginService } = await import('../dist/login/attempts.js')
  // a clock that works on the options object, as the service calls it; a store that is handed out once
  const o2 = { ...base, time: T0, now () { return this.time } }
  let reads = 0
  const store = base.store
  Object.defineProperty(o2, 'store', { get: () => (++reads === 1 ? store : memoryLoginStock().connect()), enumerable: true })
  const service = createLoginService(o2)
  await service.open({ log: g.text })
  const started = await service.start('cross-device')
  const person = await genesis(vh, 'owner')
  const r = await service.receive(await answerOf(service, g, started, person))
  assert.equal(r.kind, 'admitted', 'the answer was decided on the store the attempt lives in, at the service\'s clock')
  assert.equal(reads, 1, 'the store was read off the options once')
  assert.equal((await rowsOf(stock, g, started)).attempt.admitted.at, T0)
})

test('an attempt is answered under the method its request named: an instance made for another method judges nothing of it', async () => {
  const { g, stock, a } = await opened()
  const { webvh } = await import('../dist/did-log.js')
  const { createLoginService } = await import('../dist/login/attempts.js')
  const started = await a.service.start('cross-device')
  assert.equal((await rowsOf(stock, g, started)).attempt.method, 'did:vh')
  const person = await genesis(vh, 'owner')
  const answer = await answerOf(a.service, g, started, person)
  // a second instance of the same service on the same store, made with another profile for the persons' identifiers
  const b = instance(g, stock, { tag: 2 })
  const other = createLoginService({ ...b.options, profile: webvh('person.example') })
  const before = JSON.stringify(await rowsOf(stock, g, started))
  b.gate.transacts = 0
  const r = await other.receive(answer)
  assert.deepEqual(r, { kind: 'misdirected', reason: 'this instance takes did:webvh, the request named did:vh' })
  assert.equal(b.gate.transacts, 0, 'nothing was decided')
  assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before)
  assert.equal(await heldOf(stock, g, person), undefined)
  // the instance of the request's method admits it
  assert.equal((await a.service.receive(answer)).kind, 'admitted')

  // the profile is taken when the service is made: a caller that changes its object afterwards changes neither
  // what a request names nor what an answer is judged under
  const mine = { ...vh, parameters: [...vh.parameters] }
  const st = memoryLoginStock(), c = instance(g, st)
  const service = createLoginService({ ...c.options, profile: mine })
  await service.open({ log: g.text })
  const wrong = webvh('person.example')
  Object.assign(mine, { did: wrong.did, method: wrong.method, family: wrong.family, syntax: wrong.syntax })
  mine.parameters.push('portable')
  const s2 = await service.start('cross-device')
  assert.equal((await rowsOf(st, g, s2)).attempt.method, 'did:vh')
  assert.equal((await service.receive(await answerOf(service, g, s2, person))).kind, 'admitted', 'judged under did:vh, as the request said')
})

test('a clock set back into the window of an attempt whose nonce a sweep removed: no login is admitted, and the attempt is not closed by it', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  a.clock.now = started.expiresAt
  assert.equal(await a.service.sweep(), 2, 'the nonce and the name of the request ran out; the attempt is kept for the pickup time')
  a.clock.now = T0
  // the attempt counts as open by its own row; nothing can be admitted for it, and its request is gone
  const r = await a.service.receive(answer)
  assert.deepEqual([r.kind, r.reason], ['refused', 'nonce: not issued here'])
  assert.equal('didLogResult' in r, false)
  assert.equal(await a.service.requestObject(requestIdOf(started)), null)
  assert.equal((await rowsOf(stock, g, started)).attempt.admitted, undefined)
  assert.equal(await heldOf(stock, g, person), undefined)
  assert.deepEqual(await a.service.forget(started.attempt), { kind: 'forgotten' })
})

test('an attempt written before the method was kept with it is not an attempt of this version: it is not served, answered or closed, and runs out', async () => {
  const { g, stock, a, started, answer } = await answered()
  const raw = stock.connect()
  const A = `${scope(g)}attempt/${started.state}`
  // the row as 0.37.0 wrote it: everything but the method
  const { method: _named, ...old } = await raw.read(A)
  await raw.transact([A], () => ({ [A]: old }))
  const before = JSON.stringify(await rowsOf(stock, g, started))
  assert.equal(await a.service.requestObject(requestIdOf(started)), null)
  assert.deepEqual(await a.service.receive(answer), { kind: 'unknown' })
  assert.deepEqual(await a.service.receive({ state: started.state, error: 'user_cancelled' }), { kind: 'unknown' })
  assert.deepEqual(await a.service.forget(started.attempt), { kind: 'unknown' })
  assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before, 'nothing of it was changed')
  // it runs out like any other
  a.clock.now = started.expiresAt + 300_000
  assert.equal(await a.service.sweep(), 4)
  // a row that is no attempt of any version is still a defect of the store
  await raw.transact([A], () => ({ [A]: { serial: 7 } }))
  await assert.rejects(a.service.receive(answer), /not one this module wrote/)
})

test('what a refusal says is text a store can carry, whatever the answer carried: a log that names a lone surrogate is refused, not thrown', async () => {
  const { g, stock, a, started, person, answer } = await answered()
  // an entry with a parameter whose name is half a surrogate pair (as JSON text: an escape)
  const entry = JSON.parse(answer.did_log.trimEnd())
  entry.parameters = { ...entry.parameters, x: 1 }
  const text = JSON.stringify(entry).replace('"x":1', '"\\ud800":1') + '\n'
  const r = await a.service.receive({ ...answer, did_log: text })
  assert.deepEqual([r.kind, r.didLogResult], ['refused', 'invalid'])
  assert.equal(r.reason, JSON.parse(JSON.stringify(r.reason)), 'the reason is well-formed text')
  assert.equal(/[\ud800-\udfff]/.test(r.reason), false)
  // the same answer for an attempt that is not open says nothing of its log
  const rows = await rowsOf(stock, g, started)
  assert.deepEqual([rows.attempt.admitted, rows.nonce.spent], [undefined, false])
  await a.service.forget(started.attempt)
  assert.deepEqual(await a.service.receive({ ...answer, did_log: text }), { kind: 'closed' })
  assert.equal(await heldOf(stock, g, person), undefined)
})
