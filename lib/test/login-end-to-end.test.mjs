// The wallet against the service: `holder.login` of this library against `createLoginService` of this library,
// over a transport that lays the wallet's three exchanges on the service and adds nothing (the log, the request,
// the POST through `receiveForm`). What each side holds at the end of a flow is asked of both. And the wire to the
// wallet by itself: the form, the statuses, the bodies, the vector of the test bench.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHolder, seedKeys } from '../dist/index.js'
import { vh, webvh, fromJsonl } from '../dist/did-log.js'
import { REQUEST_MEDIA_TYPE, LOGIN_LIMITS } from '../dist/login.js'
import { readReply } from '../dist/login/holder.js'
import { memoryLoginStock } from '../dist/login/store.js'
import { createLoginService, readAnswerForm, LOGIN_PATHS } from '../dist/login/attempts.js'
import { createVerifier, nonceKey } from '../dist/login/verifier.js'
import { LOGIN_SERVICE_LIMITS } from '../dist/login/http.js'
import { genesis, change } from './did-log-fixture.mjs'
import { heldStore } from './held-store.mjs'
import { WEBP } from './login-pictures.mjs'
import { T0, genesisOf, instance, scope, rowsOf, opened, answerOf, APP, ORIGIN } from './login-service-world.mjs'

const LOG_URL = `${ORIGIN}/.well-known/did.jsonl`
const formOf = (fields) => new URLSearchParams(fields).toString()

/**
 * A service and a wallet with one clock, and the wire between them. `wire` records every exchange as it went
 * over it; `net.lose` makes the answer of the next POST not arrive (the service has answered it).
 */
async function both (o = {}) {
  const { g, stock, a } = await opened(o.service ?? {})
  const net = { gets: [], posts: [], lose: false, beforePost: null }
  const transport = {
    async get (url) {
      net.gets.push(url)
      if (url === LOG_URL) { const text = await a.service.didLog(); return text === null ? { status: 404, type: 'text/plain', text: '' } : { status: 200, type: 'text/jsonl', text } }
      const base = ORIGIN + LOGIN_PATHS.request
      const jwt = url.startsWith(base) ? await a.service.requestObject(url.slice(base.length)) : null
      return jwt === null ? { status: 404, type: 'text/plain', text: '' } : { status: 200, type: REQUEST_MEDIA_TYPE, text: jwt }
    },
    async post (url, body) {
      if (url !== ORIGIN + LOGIN_PATHS.response) return { status: 404, type: 'text/plain', text: '' }
      if (net.beforePost) await net.beforePost()
      const reply = await a.service.receiveForm(body)
      net.posts.push({ body, reply })
      if (net.lose) { net.lose = false; return { error: 'unreachable' } }
      return { status: reply.status, type: 'application/json', text: reply.body }
    },
  }
  const stores = []
  const walletOf = async (seed = 5) => { const store = heldStore(); stores.push(store); return createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(seed)) }, { login: { transport, now: () => a.clock.now, appLink: APP } }) }
  const wallet = await walletOf()
  /** the head of the service's log the (first) wallet holds, as its store has it */
  const headHeld = () => Object.values(stores[0].peek().logins.services)[0]?.head
  return { g, stock, a, net, wallet, walletOf, headHeld, service: a.service, clock: a.clock }
}
/** one login from the start to the wallet's decision */
async function loginBy (w, wallet, mode = 'cross-device', give) {
  const started = await w.service.start(mode, { binding: 'cookie' })
  const opened = await wallet.login.open(started.link)
  assert.equal(opened.ok, true, opened.reason)
  const decision = await wallet.login.confirm(opened.request, give)
  return { started, decision, request: opened.request }
}

test('QR: the wallet opens the link the service handed out, confirms, and the browser that waits picks the login up: both sides hold the same identifier', async () => {
  const w = await both()
  assert.equal((await w.wallet.setProfile({ name: 'Anton', image: WEBP, text: 'about me' }, { when: T0, actId: 'p-1' })).ok, true)
  const { started, decision, request } = await loginBy(w, w.wallet)
  assert.deepEqual(request.profile, { name: 'Anton', picture: WEBP })
  assert.deepEqual(decision, { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  // what went over the wire: one POST, answered 200 with an empty JSON object
  assert.equal(w.net.posts.length, 1)
  assert.deepEqual(w.net.posts[0].reply, { status: 200, body: '{}' })
  const [held] = await w.wallet.logins()
  assert.deepEqual([held.service, held.deactivated], [w.g.did, false])
  // the browser: nothing for another browser, the login for the one that began
  assert.deepEqual(await w.service.collect(started.attempt), { kind: 'refused' })
  const login = await w.service.collect(started.attempt, { binding: 'cookie' })
  assert.deepEqual([login.kind, login.did, login.name, login.picture], ['login', held.identifier, 'Anton', WEBP])
  assert.deepEqual(await w.service.collect(started.attempt, { binding: 'cookie' }), { kind: 'gone' })

  // again, the same person: the same identifier, without a name where the person turns it off
  const second = await loginBy(w, w.wallet, 'cross-device', { name: false, picture: false })
  assert.equal(second.decision.sent.reply.status, 200)
  assert.deepEqual(await w.service.collect(second.started.attempt, { binding: 'cookie' }), { kind: 'login', did: held.identifier, versionId: login.versionId })
  assert.equal((await w.wallet.logins()).length, 1)
  // another person at the same service: another identifier
  const other = await w.walletOf(9)
  const third = await loginBy(w, other)
  const theirs = await w.service.collect(third.started.attempt, { binding: 'cookie' })
  assert.equal(theirs.kind, 'login')
  assert.notEqual(theirs.did, held.identifier)
})

test('the same device: the answer carries the way back with the code, on the service\'s origin and its path, and the browser redeems it once', async () => {
  const w = await both()
  const { started, decision } = await loginBy(w, w.wallet, 'same-device')
  const back = decision.sent.reply.returnTo
  const url = new URL(back)
  assert.deepEqual([decision.sent.reply.status, url.origin, url.pathname, [...url.searchParams.keys()]], [200, 'https://dienst.example', '/login/return', ['response_code']])
  // on the wire: exactly that address, and nothing else
  assert.deepEqual(JSON.parse(w.net.posts[0].reply.body), { redirect_uri: back })
  const code = url.searchParams.get('response_code')
  // another browser (no binding), then the right one, then again
  assert.deepEqual(await w.service.redeem(started.attempt, code), { kind: 'refused' })
  const login = await w.service.redeem(started.attempt, code, { binding: 'cookie' })
  assert.deepEqual([login.kind, login.did], ['login', (await w.wallet.logins())[0].identifier])
  assert.deepEqual(await w.service.redeem(started.attempt, code, { binding: 'cookie' }), { kind: 'unknown' })
  // the code is good for 60 s from the admission, by the service's clock
  const again = await loginBy(w, w.wallet, 'same-device')
  const code2 = new URL(again.decision.sent.reply.returnTo).searchParams.get('response_code')
  // (60 s, as the profile says it: written out here, not taken from the service's constant)
  w.clock.now = T0 + 60_000
  assert.deepEqual(await w.service.redeem(again.started.attempt, code2, { binding: 'cookie' }), { kind: 'gone' })
  w.clock.now = T0 + 59_999
  assert.equal((await w.service.redeem(again.started.attempt, code2, { binding: 'cookie' })).kind, 'login')

  // a service with paths of its own: the way back is on its path, and the whole flow runs over them
  const paths = { response: '/oidc/answer', request: '/oidc/r/', return: '/oidc/back' }
  const g = await genesisOf(), stock = memoryLoginStock(), own = instance(g, stock)
  const service = createLoginService({ ...own.options, paths })
  await service.open({ log: g.text })
  const wallet = await createHolder({ store: heldStore(), keys: seedKeys(new Uint8Array(64).fill(5)) }, { login: { now: () => T0, appLink: APP, transport: {
    get: async (url) => (url === LOG_URL ? { status: 200, type: 'text/jsonl', text: await service.didLog() } : url.startsWith(`${ORIGIN}/oidc/r/`) ? { status: 200, type: REQUEST_MEDIA_TYPE, text: await service.requestObject(url.slice(`${ORIGIN}/oidc/r/`.length)) } : { status: 404, type: '', text: '' }),
    post: async (url, body) => { if (url !== `${ORIGIN}/oidc/answer`) return { status: 404, type: '', text: '' }; const r = await service.receiveForm(body); return { status: r.status, type: 'application/json', text: r.body } },
  } } })
  const s = await service.start('same-device')
  const o = await wallet.login.open(s.link)
  const d = await wallet.login.confirm(o.request)
  const way = new URL(d.sent.reply.returnTo)
  assert.deepEqual([way.origin, way.pathname], ['https://dienst.example', '/oidc/back'])
  assert.equal((await service.redeem(s.attempt, way.searchParams.get('response_code'))).kind, 'login')
})

test('the person declines: the wallet says so through its gate, and the browser that waits is told; a request for a method the wallet has not is not answered at all', async () => {
  const w = await both()
  const started = await w.service.start('cross-device', { binding: 'cookie' })
  const { request } = await w.wallet.login.open(started.link)
  const d = await w.wallet.login.cancel(request)
  assert.deepEqual(d, { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  assert.deepEqual(Object.keys(readAnswerForm(w.net.posts[0].body)).sort(), ['error', 'state'])
  assert.deepEqual(await w.service.collect(started.attempt, { binding: 'cookie' }), { kind: 'pending', notice: 'user_cancelled' })
  assert.deepEqual(await w.wallet.logins(), [])
  // decided is decided: the same request does not open again in the wallet
  assert.equal((await w.wallet.login.open(started.link)).ok, false)

  // a service that takes another method than the wallet has: the wallet opens nothing and sends nothing; the
  // attempt stays open, without a notice
  const g = await genesisOf('another service'), stock = memoryLoginStock()
  const other = instance(g, stock, { who: 'another service' })
  const webOnly = createLoginService({ ...other.options, profile: webvh('person.example') })
  await webOnly.open({ log: g.text })
  const s = await webOnly.start('cross-device')
  const posts = []
  const wallet = await createHolder({ store: heldStore(), keys: seedKeys(new Uint8Array(64).fill(5)) }, { login: { now: () => T0, appLink: APP, transport: {
    get: async (url) => (url.endsWith('did.jsonl') ? { status: 200, type: 'text/jsonl', text: await webOnly.didLog() } : { status: 200, type: REQUEST_MEDIA_TYPE, text: await webOnly.requestObject(url.split('/').at(-1)) }),
    post: async (url, body) => { posts.push(body); return { status: 200, type: 'application/json', text: '{}' } },
  } } })
  assert.deepEqual(await wallet.login.open(s.link), { ok: false, reason: 'method-unsupported' })
  assert.equal(posts.length, 0)
  assert.deepEqual(await webOnly.collect(s.attempt), { kind: 'pending' })
})

test('the service changes its key between two logins: the wallet follows the new head; a deactivated service is refused by the wallet, which remembers it', async () => {
  const w = await both()
  const first = await loginBy(w, w.wallet)
  assert.equal((await w.service.collect(first.started.attempt, { binding: 'cookie' })).kind, 'login')
  assert.equal((await w.service.rotateKey()).kind, 'published')
  const before = w.headHeld()
  assert.equal(before, w.g.log[0].versionId, 'the wallet holds the head it first met')
  const rotated = (await w.service.open()).head
  const second = await loginBy(w, w.wallet)
  assert.equal(second.decision.sent.reply.status, 200)
  assert.equal((await w.service.collect(second.started.attempt, { binding: 'cookie' })).kind, 'login')
  assert.deepEqual([w.headHeld(), w.headHeld() !== before], [rotated, true], 'and after the second confirmation the head the service has now')
  // an attempt is started; then the service ends its DID; the wallet opens the link
  const last = await w.service.start('cross-device', { binding: 'cookie' })
  assert.equal((await w.service.deactivate()).kind, 'published')
  assert.deepEqual(await w.wallet.login.open(last.link), { ok: false, reason: 'service-deactivated' })
  assert.equal((await w.wallet.logins())[0].deactivated, true)
  assert.deepEqual(await w.service.start('cross-device'), { kind: 'deactivated' })
  assert.equal(w.net.posts.length, 2, 'nothing was sent for the last attempt')

  // a service that serves no log (its row is gone): the address answers 404, and the wallet opens nothing
  const v = await both()
  const started = await v.service.start('cross-device')
  const SELF = `${scope(v.g)}self`
  await v.stock.connect().transact([SELF], () => ({ [SELF]: null }))
  assert.equal(await v.service.didLog(), null)
  assert.deepEqual(await v.wallet.login.open(started.link), { ok: false, reason: 'log-unavailable', detail: 'HTTP 404' })
  assert.equal(v.net.posts.length, 0)
})

test('the two sides and the time: an attempt that ran out is not answered; an answer sent in the window\'s last moment and decided after it admits nothing', async () => {
  // the person confirms after the window: the wallet's gate sends nothing
  {
    const w = await both()
    const started = await w.service.start('cross-device', { binding: 'cookie' })
    const { request } = await w.wallet.login.open(started.link)
    w.clock.now = started.expiresAt
    const d = await w.wallet.login.confirm(request)
    assert.equal(d.ok === false || d.sent.state === 'not-sent', true, JSON.stringify(d))
    assert.equal(w.net.posts.length, 0)
    assert.deepEqual(await w.service.collect(started.attempt, { binding: 'cookie' }), { kind: 'gone' })
  }
  // sent a millisecond before the end, decided at the end
  {
    const w = await both()
    const started = await w.service.start('cross-device', { binding: 'cookie' })
    const { request } = await w.wallet.login.open(started.link)
    w.clock.now = started.expiresAt - 1
    w.net.beforePost = async () => { w.clock.now = started.expiresAt }
    const d = await w.wallet.login.confirm(request)
    assert.deepEqual(d.sent, { state: 'started', reply: { status: 400 } })
    assert.deepEqual(JSON.parse(w.net.posts[0].reply.body), { error: 'invalid_request', error_description: 'the request is not open' })
    assert.equal((await rowsOf(w.stock, w.g, started)).attempt.admitted, undefined)
    assert.deepEqual(await w.service.collect(started.attempt, { binding: 'cookie' }), { kind: 'gone' })
  }
  // the browser gave up, then the person confirms: the wallet is told 400, nothing is admitted
  {
    const w = await both()
    const started = await w.service.start('cross-device', { binding: 'cookie' })
    const { request } = await w.wallet.login.open(started.link)
    assert.deepEqual(await w.service.forget(started.attempt, { binding: 'cookie' }), { kind: 'forgotten' })
    const d = await w.wallet.login.confirm(request)
    assert.deepEqual(d.sent, { state: 'started', reply: { status: 400 } })
    assert.equal((await rowsOf(w.stock, w.g, started)).attempt.admitted, undefined)
  }
})

test('the answer of the service does not arrive: the wallet knows that it does not know; the login is admitted, picked up over QR, and lost with its code on the same device', async () => {
  const w = await both()
  w.net.lose = true
  const qr = await loginBy(w, w.wallet)
  assert.deepEqual(qr.decision, { ok: true, decided: 'now', sent: { state: 'started', reply: { error: 'unreachable' } } })
  assert.equal((await w.service.collect(qr.started.attempt, { binding: 'cookie' })).kind, 'login')
  w.net.lose = true
  const same = await loginBy(w, w.wallet, 'same-device')
  assert.deepEqual(same.decision.sent.reply, { error: 'unreachable' })
  const row = (await rowsOf(w.stock, w.g, same.started)).attempt
  assert.equal(typeof row.admitted.code, 'string', 'admitted, with a code no one was handed')
  assert.deepEqual(await w.service.collect(same.started.attempt, { binding: 'cookie' }), { kind: 'unknown' }, 'not the way of this attempt')
  // the person starts again
  const again = await loginBy(w, w.wallet, 'same-device')
  assert.equal(typeof again.decision.sent.reply.returnTo, 'string')
})

test('the wire of a refusal: the service\'s verdict on the log reaches the wallet where there is one, the head kept with stale alone, and never the reason of an attempt that is not open', async () => {
  const { g, stock, a } = await opened()
  const person = await genesis(vh, 'owner'), next = await change(person, 'owner', 1, 1), fork = await change(person, 'thief', 1, 2)
  const post = async (who, o) => { const s = await a.service.start('cross-device'); const answer = await answerOf(a.service, g, s, who, o); const wire = await a.service.receiveForm(formOf(answer)); return { s, answer, wire, body: JSON.parse(wire.body), read: readReply({ status: wire.status, type: 'application/json', text: wire.body }, ORIGIN) } }
  assert.deepEqual((await post(person)).wire, { status: 200, body: '{}' })
  assert.equal((await post(next)).wire.status, 200)
  // a device with the older log
  const stale = await post(person)
  assert.deepEqual(stale.body, { error: 'invalid_request', error_description: 'the log is behind the one kept', did_log_result: 'stale', held_version_id: next.log[1].versionId })
  assert.deepEqual(stale.read, { status: 400, didLogResult: 'stale', heldVersionId: next.log[1].versionId })
  // a token that does not hold: no verdict on the log
  const token = await post(next, { claims: { aud: 'someone else' } })
  assert.deepEqual(token.body, { error: 'invalid_request', error_description: 'token: another audience' })
  assert.deepEqual(token.read, { status: 400 })
  // a fork: contested, without a head
  const contested = await post(fork)
  assert.deepEqual([contested.body.did_log_result, 'held_version_id' in contested.body, contested.read.didLogResult], ['contested', false, 'contested'])
  // closed, unknown, and an instance made for another method: one body, whatever the answer carried
  const NOT_OPEN = { status: 400, body: JSON.stringify({ error: 'invalid_request', error_description: 'the request is not open' }) }
  await a.service.forget(stale.s.attempt)
  assert.deepEqual(await a.service.receiveForm(formOf(stale.answer)), NOT_OPEN)
  assert.deepEqual(await a.service.receiveForm(formOf({ ...stale.answer, state: token.s.attempt })), NOT_OPEN)
  assert.deepEqual(await a.service.receiveForm(formOf({ state: 'no such state' })), NOT_OPEN)
  const elsewhere = createLoginService({ ...instance(g, stock, { tag: 2 }).options, profile: webvh('person.example') })
  assert.deepEqual(await elsewhere.receiveForm(formOf(token.answer)), NOT_OPEN)
  // a reason that quotes what the answer carried is cut, and the whole answer is one a wallet reads
  const entry = JSON.parse(token.answer.did_log.trimEnd().split('\n')[0])
  entry.parameters = { ...entry.parameters, ['x'.repeat(5000)]: 1 }
  const long = await a.service.receiveForm(formOf({ ...token.answer, did_log: JSON.stringify(entry) + '\n' }))
  assert.equal(JSON.parse(long.body).error_description.length, 200)
  assert.equal(long.body.length < LOGIN_LIMITS.replyBytes, true)
  assert.equal(Object.isFrozen(long), true)
})

test('the form: decoded once, each field of the profile at most once, an error answer a code and nothing beside it; what is no form of the profile is answered 400 and reaches nothing', async () => {
  // the reader by itself
  assert.deepEqual(readAnswerForm('state=a%2Bb+c&id_token=x.y.z&did_log=%7B%7D%0A&extra=1&extra=2'), { state: 'a+b c', id_token: 'x.y.z', did_log: '{}\n' })
  assert.deepEqual(readAnswerForm(''), {})
  for (const none of [undefined, null, 7, {}, ['state=a'], new Uint8Array(3)]) assert.equal(readAnswerForm(none), null)
  assert.deepEqual(readAnswerForm('&&state=a&'), { state: 'a' })
  assert.deepEqual(readAnswerForm('state'), { state: '' })
  assert.deepEqual(readAnswerForm('error=a%3Db'), { error: 'a=b' })
  for (const bad of ['state=a&state=b', 'state=a&%73tate=b', 'error=x&error=x', 'state=%', 'state=%zz', 'state=%ff', '%ff=1', 'did_log=%E0%A4']) assert.equal(readAnswerForm(bad), null, bad)
  // what the wallet of this library writes is read back as it was written
  const { g, stock, a } = await opened()
  const started = await a.service.start('cross-device')
  const answer = await answerOf(a.service, g, started, await genesis(vh, 'owner'))
  assert.deepEqual(readAnswerForm(formOf(answer)), answer)
  // on the wire: bodies that are no form of the profile, each 400, none reaching the attempt
  const before = JSON.stringify(await rowsOf(stock, g, started))
  const not = (description) => ({ status: 400, body: JSON.stringify({ error: 'invalid_request', error_description: description }) })
  for (const body of [undefined, null, 7, {}, new Uint8Array(3)]) assert.deepEqual(await a.service.receiveForm(body), not('the answer is not a form'))
  assert.deepEqual(await a.service.receiveForm(formOf(answer) + '&state=' + started.state), not('the answer is not a form of the profile'))
  assert.deepEqual(await a.service.receiveForm('state=%ff'), not('the answer is not a form of the profile'))
  assert.deepEqual(await a.service.receiveForm('x'.repeat(LOGIN_SERVICE_LIMITS.answerBytes + 1)), not('the answer is longer than this service reads'))
  assert.deepEqual(await a.service.receiveForm('state=' + started.state + '&did_log=' + 'ä'.repeat(LOGIN_SERVICE_LIMITS.answerBytes / 2)), not('the answer is longer than this service reads'), 'bytes, not characters')
  // an error beside a token, an empty error
  for (const fields of [{ ...answer, error: 'user_cancelled' }, { state: started.state, error: '' }]) {
    const r = await a.service.receiveForm(formOf(fields))
    assert.equal(r.status, 400)
    assert.match(JSON.parse(r.body).error_description, /not an answer of the profile/)
  }
  assert.equal(JSON.stringify(await rowsOf(stock, g, started)), before)
  // an error answer of another wallet for a method it has not: taken note of, 200
  assert.deepEqual(await a.service.receiveForm(formOf({ state: started.state, error: 'subject_syntax_types_not_supported' })), { status: 200, body: '{}' })
  assert.deepEqual(await a.service.collect(started.attempt), { kind: 'pending' })
  assert.equal((await a.service.receiveForm(formOf(answer))).status, 200)
})

test('the vector of the test bench, from the service\'s side: its form is read, and its log and token are admitted under its nonce at its time', async () => {
  const V = JSON.parse(readFileSync(new URL('../../vectors/login.json', import.meta.url), 'utf8'))
  const fields = readAnswerForm(V.post.body)
  assert.deepEqual(Object.keys(fields), ['id_token', 'state', 'did_log'])
  assert.deepEqual([fields.id_token, fields.state, fields.did_log], [V.id_token.compact, V.inputs.state, V.person_log])
  // the verifier of the vector's service, at the vector's time. The nonce of the vector is one this library never
  // issues (15 bytes): its row is laid down here, as the service of the test bench held it.
  const stock = memoryLoginStock(), at = Date.parse(V.inputs.time)
  const audience = V.request_object.payload.client_id
  const N = nonceKey(audience, V.inputs.nonce)
  await stock.connect().transact([N], () => ({ [N]: { expires: V.request_object.payload.exp * 1000, spent: false, owner: 'verifier' } }))
  const verifier = createVerifier({ profile: vh, audience, now: () => at, store: stock.connect() })
  const r = await verifier.login({ log: fromJsonl(fields.did_log), token: fields.id_token, nonce: V.inputs.nonce })
  assert.deepEqual([r.kind, r.did, r.step, r.claims.nonce], ['ok', V.person_did, 'first contact', V.inputs.nonce])
  assert.equal((await verifier.holding(V.person_did)).head, V.id_token.header.kid.split('versionId=')[1].split('#')[0])
  assert.deepEqual(await verifier.login({ log: fromJsonl(fields.did_log), token: fields.id_token, nonce: V.inputs.nonce }), { kind: 'invalid', reason: 'nonce: already used' })
})
