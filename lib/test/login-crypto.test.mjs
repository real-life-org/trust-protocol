// The login runs on the WebCrypto handle the holder was given
// (`ports.crypto`), and on no other: a runtime without `globalThis.crypto`
// whose app injects a handle opens a valid signed request, keeps a
// deactivated head, confirms a login and declines one. The fixtures are written first,
// on the platform's WebCrypto; then the global is taken away for the rest
// of this file (its own process).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, CODEC } from '../dist/index.js'
import { emptyState } from '../dist/testing.js'
import { fromJsonl, loginKeys, toJsonl, verify, vh, webvh } from '../dist/did-log.js'
import { serviceOf, verifyService, checkRequestObject, jwsVerify, edVerify, REQUEST_MEDIA_TYPE } from '../dist/login.js'
import { admit } from '../dist/login/state.js'
import { service, claims, requestObject, NOW, NOW_S, ORIGIN, HOST } from './login-fixture.mjs'
import { heldStore } from './held-store.mjs'

const APP = 'https://web-of-trust.de/a'
const T0 = NOW.getTime()
const enc = encodeURIComponent
const LOG_URL = `${ORIGIN}/.well-known/did.jsonl`

// written with the platform's WebCrypto, before it is taken away
const svc = await service()
const first = await service({ label: 'held service' }), gone = await service({ label: 'held service', deactivated: true })
const jwt = await requestObject(svc, claims(svc))
const goneJwt = await requestObject(gone, claims(gone))
const seeded = (() => {
  const identity = { log: [{ versionId: '1-me', versionTime: '2026-01-01T00:00:00Z', parameters: {}, state: { id: 'did:vh:me' }, proof: [{}] }], index: 0 }
  const r = admit({ services: {} }, serviceOf(first.service), identity)
  assert.equal(r.ok, true)
  return { ...emptyState(CODEC), logins: r.logins }
})()

const handle = globalThis.crypto
delete globalThis.crypto
assert.equal(typeof globalThis.crypto, 'undefined')

/** a holder on the injected handle alone, and a service that serves `s` */
async function world (s, text, seed) {
  const store = heldStore()
  if (seed) store.seed(seed)
  const posts = []
  const uri = `${ORIGIN}/r/1`
  const transport = {
    async get (url) { return url === LOG_URL ? { status: 200, type: 'text/jsonl', text: toJsonl(s.log) } : url === uri ? { status: 200, type: REQUEST_MEDIA_TYPE, text } : { status: 404, type: '', text: '' } },
    async post (url, body) { posts.push({ url, body }); return { status: 200, type: 'application/json', text: '{}' } },
  }
  const holder = await createHolder({ store, keys: seedKeys(new Uint8Array(64).fill(5), handle), crypto: handle }, { login: { transport, now: () => T0, appLink: APP } })
  return { holder, store, posts, link: `${APP}#client_id=${enc(s.clientId)}&request_uri=${enc(uri)}` }
}

test('without the platform\'s WebCrypto the parts of the login answer that on their own, and take a handle', async () => {
  const log = toJsonl(svc.log)
  assert.equal((await verifyService(svc.did, log, NOW)).ok, false)
  const v = await verifyService(svc.did, log, NOW, handle.subtle)
  assert.equal(v.ok, true)
  assert.equal((await verify(svc.log, { profile: webvh(HOST), now: NOW, subtle: handle.subtle })).ok, true)
  assert.equal((await checkRequestObject(jwt, { clientId: svc.clientId, service: v.service, nowS: NOW_S })).ok, false)
  assert.equal((await checkRequestObject(jwt, { clientId: svc.clientId, service: v.service, nowS: NOW_S, subtle: handle.subtle })).ok, true)
  assert.equal((await jwsVerify(jwt, svc.auth.pubRaw)).ok, false)
  assert.equal((await jwsVerify(jwt, svc.auth.pubRaw, handle.subtle)).ok, true)
  assert.equal(await edVerify(svc.auth.pubRaw, new Uint8Array(1), new Uint8Array(64)), false)
  // what is no SubtleCrypto is the caller's error
  await assert.rejects(verify(svc.log, { profile: webvh(HOST), now: NOW, subtle: {} }), /subtle is not a WebCrypto SubtleCrypto/)
})

test('a holder with ports.crypto alone opens a valid signed request and decides it', async () => {
  const w = await world(svc, jwt)
  const opened = await w.holder.login.open(w.link)
  assert.deepEqual(opened, { ok: true, request: { host: HOST, name: 'Dienst', expiresAt: (NOW_S + 300) * 1000, profile: {} } })
  const d = await w.holder.login.cancel(opened.request)
  assert.deepEqual([d.ok, d.decided, d.sent.state], [true, 'now', 'started'])
  assert.equal(w.posts.length, 1)
  assert.deepEqual(await w.holder.login.open(w.link), { ok: false, reason: 'request-decided' })
})

test('a holder with ports.crypto alone confirms a login: the identifier is written, the token signed and checked, and a service reads both', async () => {
  const w = await world(svc, jwt)
  const opened = await w.holder.login.open(w.link)
  const d = await w.holder.login.confirm(opened.request)
  assert.deepEqual([d.ok, d.decided, d.sent.state], [true, 'now', 'started'])
  const form = new URLSearchParams(w.posts[0].body)
  const log = await verify(fromJsonl(form.get('did_log')), { profile: vh, now: NOW, subtle: handle.subtle })
  assert.equal(log.ok, true)
  assert.equal((await jwsVerify(form.get('id_token'), loginKeys(log.head.doc)[0].raw, handle.subtle)).ok, true)
  assert.equal(Object.keys(w.store.peek().logins.services).length, 1)
})

test('a holder with ports.crypto alone keeps the deactivated head of a service the person logged into', async () => {
  const w = await world(gone, goneJwt, seeded)
  assert.deepEqual(await w.holder.login.open(w.link), { ok: false, reason: 'service-deactivated' })
  assert.equal(w.store.peek().logins.services[serviceOf(first.service).scid].deactivated, true)
})
