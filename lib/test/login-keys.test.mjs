// The keys of the person's login identifier (KeyProvider.loginLogKey,
// DEVIATIONS.md D8) and the vectors they follow.
//
// test/login-log-vector.json is an unchanged copy of
// port-experimente src/lab/anmeldung-log/vector.json at commit b9e6b3f
// (main at 33a707b, 28.11.2026). There `person.secret` is the secret, an
// input: the inner derivation (keyFromSecret, not exported by the package)
// is recomputed against it, and the token, the Request Object and the
// service log of that vector are read with this library.
// test/login-keys.expected.json fixes the step from the root (seedKeys); it
// was generated once and is recomputed here independently with node:crypto.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPrivateKey, createPublicKey, hkdfSync } from 'node:crypto'
import { seedKeys } from '../dist/index.js'
import { verifyService, serviceOf, keyContext, jwsSignWith, jwsVerify } from '../dist/login.js'
import { create, deactivate, loginKeys, multikey, rawOfMultikey, toJsonl, verify, vh, webvh } from '../dist/did-log.js'
import { keyFromSecret } from '../dist/login/keys.js'
import { LOGIN_LOG_PREFIX } from '../dist/keys-seed.js'
import { keyOf, signerOf, at, NOW } from './did-log-fixture.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const json = (f) => JSON.parse(readFileSync(join(here, f), 'utf8'))
const V = json('login-log-vector.json')
const EXPECTED = json('login-keys.expected.json')
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))
const IKM = hex(JSON.parse(readFileSync(join(here, '..', '..', 'vectors', 'identity-derivation.json'), 'utf8')).rootIkm)
const VNOW = new Date(V.inputs.time)
const S = globalThis.crypto.subtle
const service = async () => (await verifyService(V.service_did, V.service_log, VNOW)).service

/** A second service DID: its own did:webvh log on another host. */
async function otherService () {
  const profile = webvh('andere.example')
  const [u0, u1, a0] = await Promise.all(['u0', 'u1', 'a0'].map((l) => keyOf(`other service ${l}`)))
  const log = await create({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const r = await verifyService(profile.did.replace('{SCID}', log[0].parameters.scid), toJsonl(log), NOW)
  return { service: r.service, log, u1 }
}

// ── the test bench's vector ─────────────────────────────────────────────

test('vector: the inner derivation reproduces every key of the person (the secret is the vector\'s input)', async () => {
  const s = await service()
  const secret = hex(V.inputs.person.secret)
  for (const d of V.derivation) {
    const context = keyContext({ method: serviceOf(s).method, scid: serviceOf(s).scid, subjectMethod: V.subject_method }, d.role, d.index)
    assert.equal(context, d.hkdf_info)
    const k = await keyFromSecret(secret, context, S)
    assert.equal(multikey(k.publicKey), d.public_key_multibase, `${d.role} ${d.index}`)
  }
})

test('vector: the ID token verifies with jwsVerify, and jwsSignWith with the derived key gives it byte for byte', async () => {
  const s = await service()
  const auth = await keyFromSecret(hex(V.inputs.person.secret), keyContext({ method: 'did:webvh', scid: serviceOf(s).scid, subjectMethod: V.subject_method }, 'auth', 0), S)
  const r = await jwsVerify(V.id_token.compact, auth.publicKey)
  assert.deepEqual(r, { ok: true, header: V.id_token.header, payload: V.id_token.payload })
  assert.equal(await jwsSignWith(V.id_token.header, V.id_token.payload, auth.sign), V.id_token.compact)
  // the key the person's log names for the login is that key
  const person = await verify(V.person_log.trimEnd().split('\n').map((l) => JSON.parse(l)), { profile: vh, now: VNOW, did: V.person_did })
  assert.equal(person.ok, true)
  assert.equal(multikey(loginKeys(person.head.doc)[0].raw), multikey(auth.publicKey))
})

test('vector: the Request Object verifies against the key its kid names in the service log; verifyService takes that log', async () => {
  const r = await verifyService(V.service_did, V.service_log, VNOW)
  assert.equal(r.ok, true)
  const key = loginKeys(r.head.doc).find((k) => k.id === V.request_object.header.kid)
  assert.ok(key)
  assert.deepEqual(await jwsVerify(V.request_object.compact, key.raw), { ok: true, header: V.request_object.header, payload: V.request_object.payload })
  assert.equal((await jwsVerify(V.request_object.compact, rawOfMultikey(V.service_derivation[0].public_key_multibase))).ok, false)
})

// ── the step from the root ──────────────────────────────────────────────

test('root vector: seedKeys.loginLogKey gives the fixed keys (login-keys.expected.json), and node:crypto recomputes them', async () => {
  const s = await service()
  assert.equal(serviceOf(s).did, EXPECTED.service_did)
  const keys = seedKeys(IKM)
  // independent: HKDF and Ed25519 of node:crypto
  const secret = new Uint8Array(hkdfSync('sha256', IKM, new Uint8Array(0), 'rltp/v1/x-login-log/', 32))
  assert.equal(LOGIN_LOG_PREFIX, 'rltp/v1/x-login-log/')
  const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
  assert.equal(EXPECTED.keys.length, 4)
  for (const k of EXPECTED.keys) {
    const got = await keys.loginLogKey(s, EXPECTED.subject_method, k.role, k.index)
    assert.equal(multikey(got.publicKey), k.public_key_multibase, `${k.role} ${k.index}`)
    const info = keyContext({ method: 'did:webvh', scid: V.service_scid, subjectMethod: EXPECTED.subject_method }, k.role, k.index)
    const seed = Buffer.from(hkdfSync('sha256', secret, new Uint8Array(0), info, 32))
    const pub = createPublicKey(createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' })).export({ format: 'jwk' }).x
    assert.equal(multikey(new Uint8Array(Buffer.from(pub, 'base64url'))), k.public_key_multibase)
  }
})

// ── the capability ──────────────────────────────────────────────────────

test('loginLogKey refuses a handle built by hand, a structured clone, a deactivated service, and derives nothing for them', async () => {
  let calls = 0
  const spy = new Proxy(S, { get: (t, p) => { const v = Reflect.get(t, p); return typeof v === 'function' ? (...a) => { calls++; return v.apply(t, a) } : v } })
  const keys = seedKeys(IKM, { crypto: { subtle: spy } })
  const s = await service()
  const profile = webvh('alt.example')
  const [u0, u1, a0] = await Promise.all(['u0', 'u1', 'a0'].map((l) => keyOf(`old service ${l}`)))
  const log = await create({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const gone = await deactivate(log, { profile, signer: signerOf(u1), time: at(1) })
  const d = await verifyService(profile.did.replace('{SCID}', log[0].parameters.scid), toJsonl(gone), NOW)
  assert.equal(d.deactivated, true)
  const refused = [
    [Object.freeze(Object.create(null)), TypeError],
    [Object.freeze({ ...serviceOf(s) }), TypeError],
    [structuredClone(s), TypeError],
    [new Proxy(s, {}), TypeError],
    [null, TypeError],
    [d.service, RangeError],
  ]
  for (const [h, kind] of refused) await assert.rejects(keys.loginLogKey(h, 'did:vh', 'auth', 0), kind)
  assert.equal(calls, 0, 'nothing derived for a refused service')
  assert.equal(multikey((await keys.loginLogKey(s, 'did:vh', 'auth', 0)).publicKey), EXPECTED.keys[2].public_key_multibase)
})

test('loginLogKey: every other input is checked before anything waits; TypeError or RangeError as a rejection', async () => {
  let calls = 0
  const spy = new Proxy(S, { get: (t, p) => { const v = Reflect.get(t, p); return typeof v === 'function' ? (...a) => { calls++; return v.apply(t, a) } : v } })
  const keys = seedKeys(IKM, { crypto: { subtle: spy } })
  const s = await service()
  const bad = [
    [[s, 42, 'auth', 0], TypeError], [[s, new String('did:vh'), 'auth', 0], TypeError], [[s, { toString: () => 'did:vh' }, 'auth', 0], TypeError],
    [[s, 'vh', 'auth', 0], RangeError], [[s, 'did:', 'auth', 0], RangeError], [[s, 'did:VH', 'auth', 0], RangeError], [[s, 'did:vh:{SCID}', 'auth', 0], RangeError],
    [[s, 'did:vh:a/b', 'auth', 0], RangeError], [[s, 'did:vh:a?b', 'auth', 0], RangeError], [[s, 'did:vh:a#b', 'auth', 0], RangeError], [[s, 'did:vh:a%b', 'auth', 0], RangeError], [[s, 'did:vh::1', 'auth', 0], RangeError],
    [[s, 'did:vh:', 'auth', 0], RangeError], [[s, 'did:vh ', 'auth', 0], RangeError], [[s, 'did:vh:\ud800', 'auth', 0], RangeError],
    [[s, 'did:vh', 'login', 0], RangeError], [[s, 'did:vh', 'Auth', 0], RangeError], [[s, 'did:vh', undefined, 0], TypeError],
    [[s, 'did:vh', 'auth', -1], RangeError], [[s, 'did:vh', 'auth', 1.5], RangeError], [[s, 'did:vh', 'auth', NaN], RangeError],
    [[s, 'did:vh', 'auth', 2 ** 53], RangeError], [[s, 'did:vh', 'auth', '0'], TypeError], [[s, 'did:vh', 'auth', 0n], TypeError], [[s, 'did:vh', 'auth', new Number(0)], TypeError],
  ]
  for (const [args, kind] of bad) {
    const p = keys.loginLogKey(...args)
    assert.ok(p instanceof Promise)
    await assert.rejects(p, kind, JSON.stringify(args.slice(1), (k, v) => typeof v === 'bigint' ? String(v) : v))
  }
  assert.equal(calls, 0)
  for (const m of ['did:vh', 'did:scid:vh:1', 'did:webvh']) assert.equal((await keys.loginLogKey(s, m, 'update', 0)).publicKey.length, 32)
})

test('loginLogKey: two services, two roles, two counters, two subject methods give pairwise different keys', async () => {
  const keys = seedKeys(IKM)
  const s1 = await service()
  const { service: s2 } = await otherService()
  const seen = new Map()
  for (const s of [s1, s2]) {
    for (const m of ['did:vh', 'did:scid:vh:1']) {
      for (const role of ['update', 'auth']) {
        for (const index of [0, 1]) {
          const mk = multikey((await keys.loginLogKey(s, m, role, index)).publicKey)
          const where = `${serviceOf(s).scid} ${m} ${role} ${index}`
          assert.ok(!seen.has(mk), `${where} equals ${seen.get(mk)}`)
          seen.set(mk, where)
        }
      }
    }
  }
  assert.equal(seen.size, 16)
  // another root, the same request: another key
  const other = await seedKeys(new Uint8Array(64).fill(9)).loginLogKey(s1, 'did:vh', 'auth', 0)
  assert.ok(!seen.has(multikey(other.publicKey)))
})

test('loginLogKey: the same request twice gives the same key in two frozen objects; a changed publicKey changes nothing', async () => {
  const keys = seedKeys(IKM)
  const s = await service()
  const a = await keys.loginLogKey(s, 'did:vh', 'auth', 0)
  const b = await keys.loginLogKey(s, 'did:vh', 'auth', 0)
  assert.notEqual(a, b)
  assert.notEqual(a.publicKey, b.publicKey)
  assert.deepEqual(a.publicKey, b.publicKey)
  assert.ok(Object.isFrozen(a) && Object.isFrozen(b))
  assert.deepEqual(Object.keys(a).sort(), ['publicKey', 'sign'])
  // a second handle for the same verified log derives the same key; a second device with the same root too
  const again = await seedKeys(IKM).loginLogKey(await service(), 'did:vh', 'auth', 0)
  assert.deepEqual(again.publicKey, a.publicKey)
  a.publicKey.fill(0)
  const c = await keys.loginLogKey(s, 'did:vh', 'auth', 0)
  assert.equal(multikey(c.publicKey), EXPECTED.keys[2].public_key_multibase)
  assert.deepEqual(b.publicKey, c.publicKey)
})

test('loginLogKey: inputs changed after the call begins change nothing; sign signs a copy of the bytes', async () => {
  const keys = seedKeys(IKM)
  const s = await service()
  const args = [s, 'did:vh', 'auth', 0]
  const p = keys.loginLogKey(...args)
  args[1] = 'did:other'; args[2] = 'update'; args[3] = 1
  const k = await p
  assert.equal(multikey(k.publicKey), EXPECTED.keys[2].public_key_multibase)
  const bytes = new TextEncoder().encode('message')
  const q = k.sign(bytes)
  bytes.fill(0)
  const sig = await q
  const pub = await S.importKey('raw', k.publicKey, 'Ed25519', false, ['verify'])
  assert.equal(await S.verify('Ed25519', pub, sig, new TextEncoder().encode('message')), true)
})

test('loginLogKey: the result is a did-log Signer and signs the login token; a did:vh log of the person verifies', async () => {
  const keys = seedKeys(IKM)
  const s = await service()
  const [u0, u1, a0] = await Promise.all([keys.loginLogKey(s, 'did:vh', 'update', 0), keys.loginLogKey(s, 'did:vh', 'update', 1), keys.loginLogKey(s, 'did:vh', 'auth', 0)])
  const log = await create({ profile: vh, updateKey: u0, next: [u1.publicKey], authKey: a0.publicKey, time: V.inputs.time })
  const r = await verify(log, { profile: vh, now: VNOW })
  assert.equal(r.ok, true)
  const token = await jwsSignWith({ typ: 'JWT', kid: `${r.did}?versionId=${r.head.versionId}#key-1` }, { iss: r.did, sub: r.did }, a0.sign)
  assert.equal((await jwsVerify(token, loginKeys(r.head.doc)[0].raw)).ok, true)
})

test('the derivation from the raw secret, its context check and the prefix are not reachable through the package', async () => {
  const pkg = json('../package.json')
  const hidden = ['keyFromSecret', 'loginKeyContext', 'LOGIN_LOG_PREFIX']
  for (const sub of Object.keys(pkg.exports)) {
    const mod = await import(pkg.name + sub.slice(1))
    for (const name of hidden) assert.ok(!(name in mod), `${sub} exports ${name}`)
  }
  for (const path of ['dist/login/keys.js', 'dist/keys-seed.js', 'dist/login/service.js', 'dist/login/profile.js', 'dist/login/transport.js', 'dist/jws.js', 'dist/caller-input.js']) {
    await assert.rejects(import(`${pkg.name}/${path}`), (e) => e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', path)
  }
  const login = await import(pkg.name + '/login')
  assert.deepEqual(Object.keys(login).sort(), [
    'CLIENT_ID_PREFIX', 'CLIENT_NAME_MAX', 'CLOCK_SKEW_S', 'DID_LOG_FIELD', 'ID_TOKEN_TYPE', 'LOGIN_LIMITS', 'REQUEST_LIFETIME_S', 'REQUEST_MEDIA_TYPE', 'REQUEST_TYP', 'SERVICE_KEY_FRAGMENT', 'SIOP_AUD', 'STATE_MAX',
    'checkRequestObject', 'checkWindow', 'edVerify', 'fetchSend', 'isVerifiedService', 'jwsRead', 'jwsSignWith', 'jwsVerify', 'keyContext', 'limitedTransport', 'locate',
    'namesMethod', 'onOrigin', 'readLink', 'serviceOf', 'subjectSupported', 'verifyService', 'windowHolds'])
})
