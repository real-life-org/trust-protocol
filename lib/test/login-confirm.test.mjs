// login/holder, the confirmation: the person's identifier toward a service
// is written at the first confirmation and kept with the service; every
// login signs an ID token under the head of that identifier's log; name and
// picture come from the own profile as the request showed them; the answer
// stands under the window of the request and of the token. Each answer is
// read here the way a service reads it: the log verified with `verify`, the
// key taken from its head with `loginKeys`, the token checked with
// `jwsVerify`. And the test bench's vector, byte for byte.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHolder, InfraError } from '../dist/index.js'
import { jcs } from '../dist/core.js'
import { fromJsonl, loginKeys, toJsonl, verify, vh } from '../dist/did-log.js'
import { isVerifiedService, jwsRead, jwsVerify, serviceOf, REQUEST_MEDIA_TYPE } from '../dist/login.js'
import { PICTURE_MAX, TOKEN_LIFETIME_S, profileGiven } from '../dist/login/holder.js'
import { keyFromSecret, loginKeyContext } from '../dist/login/keys.js'
import { service, NOW_S, ORIGIN, HOST } from './login-fixture.mjs'
import { heldStore } from './held-store.mjs'
import { world, loggedIn, stored, journal, decisionIdOf, keys, APP, T0, closed } from './login-world.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const json = (...f) => JSON.parse(readFileSync(join(here, ...f), 'utf8'))
const V = json('login-log-vector.json')
/** a still picture the profile takes (the profile vector's) */
const IMAGE = json('..', '..', 'vectors', 'profile.json').inputs.body.image
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))
const subtle = globalThis.crypto.subtle

/** One POST as a service reads it: the form, the person's log verified at the time of the POST, the token under the key of its head. */
async function answerOf (post) {
  const form = new URLSearchParams(post.body)
  const log = fromJsonl(form.get('did_log'))
  const v = await verify(log, { profile: vh, now: new Date(post.at) })
  assert.equal(v.ok, true, `the person's log verifies: ${v.reason}`)
  const usable = loginKeys(v.head.doc)
  assert.equal(usable.length, 1)
  const token = form.get('id_token')
  const read = jwsRead(token)
  assert.equal(read.ok, true)
  return { fields: [...form.keys()], state: form.get('state'), did: v.did, head: v.head.versionId, log, logText: form.get('did_log'), header: read.header, payload: read.payload, verified: (await jwsVerify(token, usable[0].raw)).ok, keyId: usable[0].id }
}

/** the key provider of the tests, with every call for a login key recorded */
const watchedKeys = (calls, hook) => ({
  ...keys,
  async loginLogKey (svc, method, role, index) {
    calls.push({ verified: isVerifiedService(svc), scid: isVerifiedService(svc) ? serviceOf(svc).scid : null, method, role, index })
    if (hook) await hook(role, index)
    return keys.loginLogKey(svc, method, role, index)
  },
})

test('confirm, the first login: the identifier is written and kept with the service in one commit, then one POST with a token under its head, the state and its log', async () => {
  const calls = []
  const w = await world({ keys: watchedKeys(calls) })
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  const d = await w.holder.login.confirm(request)
  assert.deepEqual(d, { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  assert.equal(w.store.begun - begun, 1)
  assert.equal(w.posts.length, 1)
  const post = w.posts[0]
  assert.deepEqual([post.url, post.opts], [`${ORIGIN}/antwort`, { maxBytes: 16384 }])
  const a = await answerOf(post)
  assert.deepEqual(a.fields, ['id_token', 'state', 'did_log'])
  assert.equal(a.state, 's-1')
  assert.ok(a.did.startsWith('did:vh:'))
  assert.equal(a.log.length, 1)
  assert.equal(a.log[0].versionTime, new Date(T0).toISOString().replace('.000Z', 'Z'))
  assert.deepEqual(a.header, { alg: 'EdDSA', typ: 'JWT', kid: `${a.did}?versionId=${a.head}#key-1` })
  assert.deepEqual(a.payload, { iss: a.did, sub: a.did, aud: w.svc.clientId, nonce: 'n-1', iat: NOW_S, exp: NOW_S + TOKEN_LIFETIME_S })
  assert.equal(a.verified, true)
  assert.equal(a.keyId, `${a.did}#key-1`)
  // what the store held at the moment of the POST: the service under its verified head, and exactly this identifier
  const facts = serviceOf(w.svc.service)
  const kept = post.stored.logins.services[facts.scid]
  assert.deepEqual([kept.did, kept.versions, kept.head, kept.identity.index], [facts.did, 1, facts.head, 0])
  assert.deepEqual(kept.identity.log.map(jcs), a.log.map(jcs))
  assert.ok(journal(w).includes(await decisionIdOf(w.svc, 's-1')))
  assert.deepEqual(await w.holder.logins(), [{ host: HOST, service: facts.did, identifier: a.did, deactivated: false }])
  // the provider was asked for the three keys of the first entry and the key that signs, each with a verified service
  assert.deepEqual(calls.map((c) => `${c.role} ${c.index}`).sort(), ['auth 0', 'auth 0', 'update 0', 'update 1'])
  assert.ok(calls.every((c) => c.verified && c.scid === facts.scid && c.method === 'did:vh'))
})

test('confirm, a later login: the same identifier and its log as kept, a new token; a service that changed its key meanwhile moves on to the log that was verified', async () => {
  const w = await world()
  const one = await w.holder.login.open(await w.show())
  await w.holder.login.confirm(one.request)
  const first = await answerOf(w.posts[0])
  // the service changes its key: the same SCID, a log one entry longer, requests signed by the new key
  const rotated = await service({ rotated: true })
  w.log = { status: 200, type: 'text/jsonl', text: toJsonl(rotated.log) }
  w.clock.now = T0 + 10_000
  const two = await w.holder.login.open(await w.show({ state: 's-2', nonce: 'n-2' }, { svc: rotated }))
  assert.equal(two.ok, true)
  const d = await w.holder.login.confirm(two.request)
  assert.equal(d.sent.state, 'started')
  const second = await answerOf(w.posts[1])
  assert.equal(second.did, first.did)
  // the same entries; the store keeps them in its canonical form, so the order of their members is the store's
  assert.deepEqual(second.log.map(jcs), first.log.map(jcs))
  assert.deepEqual([second.payload.iat, second.payload.exp, second.payload.nonce, second.state], [NOW_S + 10, NOW_S + 10 + TOKEN_LIFETIME_S, 'n-2', 's-2'])
  assert.equal(second.verified, true)
  const kept = stored(w).logins.services[serviceOf(rotated.service).scid]
  assert.deepEqual([kept.versions, kept.head, kept.identity.index], [2, serviceOf(rotated.service).head, 0])
  assert.deepEqual(kept.identity.log.map(jcs), first.log.map(jcs))
})

test('name and picture: from the own profile, shown on the handle, given unless turned off, never from the caller', async () => {
  const w = await world()
  assert.equal((await w.holder.setProfile({ name: 'Anton', image: IMAGE, text: 'about me' }, { when: T0, actId: 'p-1' })).ok, true)
  const a = await w.holder.login.open(await w.show())
  assert.deepEqual(a.request.profile, { name: 'Anton', picture: IMAGE })
  assert.ok(Object.isFrozen(a.request.profile))
  await w.holder.login.confirm(a.request)
  const both = (await answerOf(w.posts[0])).payload
  assert.deepEqual([both.name, both.picture], ['Anton', IMAGE])
  assert.deepEqual(Object.keys(both), ['iss', 'sub', 'aud', 'nonce', 'iat', 'exp', 'name', 'picture'])
  const b = await w.holder.login.open(await w.show({ state: 's-2' }))
  await w.holder.login.confirm(b.request, { picture: false })
  assert.deepEqual(Object.keys((await answerOf(w.posts[1])).payload), ['iss', 'sub', 'aud', 'nonce', 'iat', 'exp', 'name'])
  const c = await w.holder.login.open(await w.show({ state: 's-3' }))
  await w.holder.login.confirm(c.request, { name: false, picture: false, other: 'ignored' })
  assert.deepEqual(Object.keys((await answerOf(w.posts[2])).payload), ['iss', 'sub', 'aud', 'nonce', 'iat', 'exp'])
  // switches that are no booleans are the caller's error; nothing is written or sent for them
  const e = await w.holder.login.open(await w.show({ state: 's-4' }))
  const begun = w.store.begun
  for (const give of ['x', 5, null, { name: 'yes' }, { picture: 1 }, { name: null }]) await assert.rejects(w.holder.login.confirm(e.request, give), TypeError, JSON.stringify(give))
  assert.deepEqual([w.store.begun - begun, w.posts.length], [0, 3])
})

test('the confirmation holds for the name and the picture that were shown: a profile changed since is refused, nothing is written or sent, and the request opens again', async () => {
  const w = await world()
  await w.holder.setProfile({ name: 'Anton', image: IMAGE }, { when: T0, actId: 'p-1' })
  const link = await w.show()
  const shown = await w.holder.login.open(link)
  await w.holder.setProfile({ name: 'Anders', image: IMAGE }, { when: T0, actId: 'p-2' })
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.confirm(shown.request), { ok: false, code: 'profile-changed' })
  assert.deepEqual(await w.holder.login.confirm(shown.request, { picture: false }), { ok: false, code: 'profile-changed' })
  assert.deepEqual([w.store.begun - begun, w.posts.length, Object.keys(stored(w).logins.services).length], [0, 0, 0])
  assert.equal(journal(w).includes(await decisionIdOf(w.svc, 's-1')), false)
  // what changed is not given: the confirmation goes
  const d = await w.holder.login.confirm(shown.request, { name: false })
  assert.equal(d.sent.state, 'started')
  assert.deepEqual([(await answerOf(w.posts[0])).payload.name, (await answerOf(w.posts[0])).payload.picture], [undefined, IMAGE])
  // a part of the profile no login gives changes nothing: the handle shown before the change is confirmed
  const t = await world()
  await t.holder.setProfile({ name: 'Anton', text: 'one' }, { when: T0, actId: 'p-1' })
  const before = await t.holder.login.open(await t.show())
  await t.holder.setProfile({ name: 'Anton', text: 'two' }, { when: T0, actId: 'p-2' })
  assert.equal(stored(t).profile.body.text, 'two')
  assert.deepEqual(await t.holder.login.confirm(before.request), { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  assert.equal((await answerOf(t.posts[0])).payload.name, 'Anton')
  // after a refusal the attempt is not used up: the request opens again with what holds now, and is confirmed
  const m = await world()
  await m.holder.setProfile({ name: 'Anton' }, { when: T0, actId: 'p-1' })
  const ml = await m.show()
  const first = await m.holder.login.open(ml)
  await m.holder.setProfile({ name: 'Anders' }, { when: T0, actId: 'p-2' })
  assert.deepEqual(await m.holder.login.confirm(first.request), { ok: false, code: 'profile-changed' })
  const again = await m.holder.login.open(ml)
  assert.deepEqual(again.request.profile, { name: 'Anders' })
  assert.equal((await m.holder.login.confirm(again.request)).sent.state, 'started')
  assert.equal((await answerOf(m.posts[0])).payload.name, 'Anders')
})

test('two requests shown at once have two addresses', async () => {
  const w = await world()
  const [a, b] = await Promise.all([w.show({ state: 's-a' }), w.show({ state: 's-b' })])
  assert.notEqual(a, b)
  const [ra, rb] = [await w.holder.login.open(a), await w.holder.login.open(b)]
  assert.deepEqual([ra.ok, rb.ok], [true, true])
  assert.equal((await w.holder.login.cancel(ra.request)).ok, true)
  assert.equal((await w.holder.login.cancel(rb.request)).ok, true)
  assert.deepEqual(w.posts.map((p) => new URLSearchParams(p.body).get('state')), ['s-a', 's-b'])
})

test('profileGiven: the name as text within the profile\'s bound, the picture only as an embedded image of the three kinds whose base64 decodes, within the profile\'s length; what does not fit is left out, and nothing throws', () => {
  const b64 = 'A'.repeat(40)
  assert.deepEqual(profileGiven({ name: 'A', image: `data:image/png;base64,${b64}`, text: 't', revision: '3' }), { name: 'A', picture: `data:image/png;base64,${b64}` })
  // base64 in its one spelling (RFC 4648 section 4): whole groups of four, the last one padded, no bits left over
  for (const kind of ['webp', 'png', 'jpeg']) {
    for (const data of ['AAAA', 'AA==', 'AAA=', `${b64}/+8=`, `${b64}Zg==`]) assert.equal(profileGiven({ image: `data:image/${kind};base64,${data}` }).picture, `data:image/${kind};base64,${data}`, data)
  }
  for (const data of ['A', 'AA', 'AAA', 'AAAAA', 'A===', 'AA=', 'AAA==', 'AAAA=', 'AAAA==', `${b64}==`, 'AB==', 'AAB=', '=', '====', 'AA==AAAA', 'AA=A', 'AAA=AAAA', 'AA-_', 'AA\n==']) {
    assert.deepEqual(profileGiven({ name: 'A', image: `data:image/png;base64,${data}` }), { name: 'A' }, JSON.stringify(data))
  }
  // every spelling taken decodes to bytes and back to itself, and none that is refused does
  for (const data of ['AAAA', 'AA==', 'AAA=', 'Zg==', 'Zm8=', 'Zm9v', 'A', 'AB==', 'AAB=', 'AA=', 'Zh==', 'Zm9=']) {
    const round = Buffer.from(data, 'base64').toString('base64') === data
    assert.equal(profileGiven({ image: `data:image/png;base64,${data}` }).picture !== undefined, round, data)
  }
  const head = 'data:image/png;base64,'
  const longest = head + 'A'.repeat(Math.floor((PICTURE_MAX - head.length) / 4) * 4)
  for (const image of ['https://example.org/a.png', 'data:image/svg+xml;base64,AAAA', 'data:image/gif;base64,AAAA', 'data:image/png;base64,', 'data:image/png;base64,AA AA', 'data:image/png,AAAA', ` data:image/png;base64,${b64}`, `data:image/png;base64,${b64}\n`, `${longest}AAAA`, 5, null, {}]) {
    assert.deepEqual(profileGiven({ name: 'A', image }), { name: 'A' }, String(image).slice(0, 40))
  }
  assert.equal(profileGiven({ image: longest }).picture.length, longest.length)
  assert.ok(longest.length <= PICTURE_MAX && longest.length + 4 > PICTURE_MAX)
  for (const name of ['', 'x'.repeat(65), 5, null, ['A'], {}]) assert.deepEqual(profileGiven({ name }), {})
  for (const body of [null, undefined, 5, 'x', [], [{ name: 'A' }], Object.create({ name: 'inherited' })]) assert.deepEqual(profileGiven(body), {})
  assert.ok(Object.isFrozen(profileGiven({ name: 'A' })))
})

test('a picture in the stored profile whose base64 does not decode is neither shown nor signed: the handle has none, and the token has none', async () => {
  const w = await world()
  assert.equal((await w.holder.setProfile({ name: 'Anton' }, { when: T0, actId: 'p-1' })).ok, true)
  // a state the codec takes, with a picture no one can decode
  w.store.outside((st) => ({ ...st, profile: { ...st.profile, body: { ...st.profile.body, image: 'data:image/png;base64,A' } } }))
  const opened = await w.holder.login.open(await w.show())
  assert.deepEqual(opened.request.profile, { name: 'Anton' })
  assert.equal((await w.holder.login.confirm(opened.request)).sent.state, 'started')
  assert.deepEqual(Object.keys((await answerOf(w.posts[0])).payload), ['iss', 'sub', 'aud', 'nonce', 'iat', 'exp', 'name'])
})

test('an attempt is decided once, whatever the decision: the same confirmation again answers from the journal and sends nothing, another decision is refused', async () => {
  const w = await world()
  const link = await w.show()
  const one = await w.holder.login.open(link), two = await w.holder.login.open(link)
  assert.equal((await w.holder.login.confirm(one.request, { picture: false })).decided, 'now')
  assert.deepEqual(await w.holder.login.confirm(two.request, { picture: false }), { ok: true, decided: 'before', sent: { state: 'unknown' } })
  assert.deepEqual(await w.holder.login.confirm(one.request), { ok: false, code: 'request-decided' }, 'other switches are another decision')
  assert.deepEqual(await w.holder.login.cancel(two.request), { ok: false, code: 'request-decided' })
  assert.equal(w.posts.length, 1)
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'request-decided' })
  // and the other way round
  const c = await world()
  const { request } = await c.holder.login.open(await c.show())
  await c.holder.login.cancel(request)
  assert.deepEqual(await c.holder.login.confirm(request), { ok: false, code: 'request-decided' })
  assert.deepEqual([c.posts.length, Object.keys(stored(c).logins.services).length], [1, 0])
})

test('the window of the request: one that runs out while the keys are derived writes nothing, no service, no identifier, no journal entry, and sends nothing', async () => {
  const calls = []
  let w = null
  w = await world({ keys: watchedKeys(calls, async () => { w.clock.now = T0 + 300_000 }) })
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.confirm(request), { ok: false, code: 'outside-window' })
  assert.ok(calls.length > 0)
  assert.deepEqual([w.store.begun - begun, w.posts.length, Object.keys(stored(w).logins.services).length], [0, 0, 0])
  assert.equal(journal(w).includes(await decisionIdOf(w.svc, 's-1')), false)
})

test('the window of the token: a clock set back behind its iat while it is signed writes nothing; a token that runs out during the commit, inside the request\'s window, is not sent', async () => {
  // the request's own window is open a minute into the past (the skew), the token's is not
  const calls = []
  let w = null
  w = await world({ keys: watchedKeys(calls, async () => { w.clock.now = T0 - 1000 }) })
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.confirm(request), { ok: false, code: 'outside-window' })
  assert.deepEqual([w.store.begun - begun, w.posts.length, Object.keys(stored(w).logins.services).length], [0, 0, 0])
  // a request issued "50 s from now" by the service's clock ends 50 s after the token signed now
  const m = await world()
  const opened = await m.holder.login.open(await m.show({ iat: NOW_S + 50, nbf: NOW_S + 50, exp: NOW_S + 350 }))
  assert.equal(opened.ok, true)
  m.store.gate = async (what) => { if (what === 'commit') m.clock.now = T0 + 310_000 }
  assert.deepEqual(await m.holder.login.confirm(opened.request), { ok: true, decided: 'now', sent: { state: 'not-sent', why: 'window' } })
  assert.equal(m.posts.length, 0)
  assert.equal(Object.keys(stored(m).logins.services).length, 1, 'the commit stands')
})

test('a conflict: the answer prepared against the state that lost is dropped, the token is signed again, and one POST carries the identifier the store holds', async () => {
  const calls = []
  const w = await world({ keys: watchedKeys(calls) })
  const { request } = await w.holder.login.open(await w.show())
  w.store.plan.push('conflict')
  const d = await w.holder.login.confirm(request)
  assert.equal(d.sent.state, 'started')
  assert.equal(calls.length, 8, 'prepared twice')
  assert.equal(w.posts.length, 1)
  const a = await answerOf(w.posts[0])
  assert.equal(a.verified, true)
  assert.deepEqual(w.posts[0].stored.logins.services[serviceOf(w.svc.service).scid].identity.log.map(jcs), a.log.map(jcs))
})

test('a commit of unknown outcome: the confirmation throws and sent nothing; the next open says that the attempt is decided', async () => {
  const w = await world()
  const link = await w.show()
  const { request } = await w.holder.login.open(link)
  w.store.plan.push('throw-landed')
  await assert.rejects(w.holder.login.confirm(request), (e) => e instanceof InfraError && e.code === 'unknown-commit-outcome')
  assert.equal(w.posts.length, 0)
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'request-decided' })
  assert.equal(Object.keys(stored(w).logins.services).length, 1)
})

test('the key provider: without loginLogKey the confirmation is refused keys-missing; one that does not hold the key of the identifier kept ends in an error; nothing is written or sent either way', async () => {
  const { loginLogKey: _none, ...without } = keys
  const w = await world({ keys: without })
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.confirm(request), { ok: false, code: 'keys-missing' })
  assert.deepEqual([w.store.begun - begun, w.posts.length, Object.keys(stored(w).logins.services).length], [0, 0, 0])
  // the request can still be declined
  assert.equal((await w.holder.login.cancel(request)).sent.state, 'started')
  // an identifier in the state whose key this provider does not hold (another seed)
  const svc = await service()
  const k = await world({ svc, seed: loggedIn(svc) })
  const opened = await k.holder.login.open(await k.show())
  const b = k.store.begun
  await assert.rejects(k.holder.login.confirm(opened.request), /does not hold the key of the identifier kept/)
  assert.deepEqual([k.store.begun - b, k.posts.length], [0, 0])
})

test('the decision checks again: a service that moved on and was deactivated since the request was opened, a handle that is none, a closed holder', async () => {
  const first = await service(), gone = await service({ deactivated: true })
  const w = await world({ svc: first })
  const one = await w.holder.login.open(await w.show())
  await w.holder.login.confirm(one.request)
  const two = await w.holder.login.open(await w.show({ state: 's-2' }))
  w.log = { status: 200, type: 'text/jsonl', text: toJsonl(gone.log) }
  assert.deepEqual(await w.holder.login.open(await w.show({ state: 's-3' })), { ok: false, reason: 'service-deactivated' })
  // the log the request was checked under is behind the one kept now
  assert.deepEqual(await w.holder.login.confirm(two.request), { ok: false, code: 'service-newer' })
  assert.equal(w.posts.length, 1)
  for (const h of [undefined, null, 'x', 5, {}, { ...two.request }, structuredClone(two.request)]) assert.deepEqual(await w.holder.login.confirm(h), { ok: false, code: 'unknown-request' })
  const c = await world()
  const { request } = await c.holder.login.open(await c.show())
  await c.holder.close()
  await assert.rejects(c.holder.login.confirm(request), closed)
  assert.equal(c.posts.length, 0)
})

test('what the provider answers is read once: a key whose bytes change while it signs, and that signs with another key, sends nothing; the token is checked under the key the head of the log names', async () => {
  const provider = {
    ...keys,
    async loginLogKey (svc, method, role, index) {
      const real = await keys.loginLogKey(svc, method, role, index)
      if (role !== 'auth') return real
      const wrong = await keys.loginLogKey(svc, method, 'auth', index + 7)
      const publicKey = new Uint8Array(real.publicKey)
      // while signing, the object turns into the other key: its bytes, and the signature
      return { publicKey, sign: async (bytes) => { publicKey.set(wrong.publicKey); return wrong.sign(bytes) } }
    },
  }
  const w = await world({ keys: provider })
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  await assert.rejects(w.holder.login.confirm(request), /does not verify under the key of the identifier/)
  assert.deepEqual([w.store.begun - begun, w.posts.length, Object.keys(stored(w).logins.services).length], [0, 0, 0])
})

test('a key of the provider is used as the object it came as: a signer that reads a private member through this signs the log and the token', async () => {
  class Key {
    #inner
    constructor (inner) { this.#inner = inner; this.publicKey = inner.publicKey; Object.freeze(this) }
    sign (bytes) { return this.#inner.sign(bytes) }
  }
  const provider = { ...keys, loginLogKey: async (...a) => new Key(await keys.loginLogKey(...a)) }
  const w = await world({ keys: provider })
  const { request } = await w.holder.login.open(await w.show())
  assert.equal((await w.holder.login.confirm(request)).sent.state, 'started')
  assert.equal((await answerOf(w.posts[0])).verified, true)
  // a signing function whose own `call` is not Function's: it is applied, not asked for a method
  const odd = { ...keys, loginLogKey: async (...a) => { const k = await keys.loginLogKey(...a); const sign = (bytes) => k.sign(bytes); sign.call = undefined; return { publicKey: k.publicKey, sign } } }
  const o = await world({ keys: odd })
  assert.equal((await o.holder.login.confirm((await o.holder.login.open(await o.show())).request)).sent.state, 'started')
  // what is no key ends in an error, and nothing is written or sent
  for (const bad of [null, {}, { publicKey: new Uint8Array(31), sign: async () => new Uint8Array(64) }, { publicKey: new Uint8Array(32) }]) {
    const b = await world({ keys: { ...keys, loginLogKey: async () => bad } })
    const opened = await b.holder.login.open(await b.show())
    const begun = b.store.begun
    await assert.rejects(b.holder.login.confirm(opened.request))
    assert.deepEqual([b.store.begun - begun, b.posts.length], [0, 0])
  }
})

test('a name the profile takes is given: its length is counted as the profile counts it, in code points', async () => {
  const name = '𠮷'.repeat(33)
  const w = await world()
  assert.equal((await w.holder.setProfile({ name }, { when: T0, actId: 'p-1' })).ok, true)
  const { request } = await w.holder.login.open(await w.show())
  assert.deepEqual(request.profile, { name })
  await w.holder.login.confirm(request)
  assert.equal((await answerOf(w.posts[0])).payload.name, name)
  assert.deepEqual(profileGiven({ name: '𠮷'.repeat(64) }), { name: '𠮷'.repeat(64) })
  assert.deepEqual(profileGiven({ name: '𠮷'.repeat(65) }), {})
})

test('a clock at a time no log entry can carry: the confirmation is refused outside-window, it does not throw, and nothing is written', async () => {
  for (const now of [Number.MAX_SAFE_INTEGER, 8.64e15 + 1, T0 + 301_000]) {
    const w = await world()
    const { request } = await w.holder.login.open(await w.show())
    const begun = w.store.begun
    w.clock.now = now
    assert.deepEqual(await w.holder.login.confirm(request), { ok: false, code: 'outside-window' }, String(now))
    assert.deepEqual([w.store.begun - begun, w.posts.length], [0, 0])
  }
  // a did:vh log writes a year in four digits: a request opened in the last second of the year 9999 and still in
  // its window in the first of the year 10000 is refused there, and confirmed a second before
  const END = Date.UTC(9999, 11, 31, 23, 59, 59)
  const far = await service({ label: 'a service of the year 9999', time: new Date(END - 86_400_000).toISOString().replace('.000Z', 'Z'), now: new Date(END) })
  for (const [at, expect] of [[END + 1000, { ok: false, code: 'outside-window' }], [END + 999, 'started']]) {
    const w = await world({ svc: far, now: END })
    const opened = await w.holder.login.open(await w.show({ iat: END / 1000, nbf: END / 1000, exp: END / 1000 + 300 }))
    assert.equal(opened.ok, true, JSON.stringify(opened))
    w.clock.now = at
    const d = await w.holder.login.confirm(opened.request)
    if (expect === 'started') assert.equal(d.sent?.state, 'started', JSON.stringify(d)); else assert.deepEqual(d, expect)
  }
})

// ── the test bench's vector ─────────────────────────────────────────────

test('vector: with the vector\'s secret as the key provider, its time as the clock and its service, the person\'s log, the ID token and the body of the POST come out byte for byte', async () => {
  const secret = hex(V.inputs.person.secret)
  const vkeys = { ...keys, loginLogKey: async (svc, method, role, index) => keyFromSecret(secret, loginKeyContext(svc, method, role, index), subtle) }
  const store = heldStore()
  const posts = []
  const transport = {
    async get (url) {
      if (url === V.service_log_url) return { status: 200, type: 'text/jsonl', text: V.service_log }
      if (url === V.request_uri) return { status: 200, type: REQUEST_MEDIA_TYPE, text: V.request_object.compact }
      return { status: 404, type: '', text: '' }
    },
    async post (url, body) { posts.push({ url, body }); return { status: V.service_reply.status, type: 'application/json', text: JSON.stringify(V.service_reply.body) } },
  }
  const holder = await createHolder({ store, keys: vkeys }, { login: { transport, now: () => Date.parse(V.inputs.time), appLink: APP } })
  const opened = await holder.login.open(V.outer_link)
  assert.deepEqual(opened, { ok: true, request: { host: V.inputs.service.host, name: V.inputs.service.name, expiresAt: V.request_object.payload.exp * 1000, profile: {} } })
  const d = await holder.login.confirm(opened.request)
  assert.deepEqual(d, { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, V.post.url)
  const form = new URLSearchParams(posts[0].body)
  assert.equal(form.get('did_log'), V.person_log)
  assert.equal(form.get('id_token'), V.id_token.compact)
  assert.equal(posts[0].body === V.post.body, true, 'the body of the POST, byte for byte')
  const kept = store.peek().logins.services[V.service_scid]
  assert.equal(kept.did, V.service_did)
  assert.equal(kept.identity.log[0].state.id, V.person_did)
  assert.deepEqual(kept.identity.log.map(jcs), fromJsonl(V.person_log).map(jcs))
})
