// login/issue, login/token, login/http: what a service writes (the window,
// the signed request, the link) and how it reads an ID token. Each writer
// is held against the wallet side's reader, and the reader of tokens against
// what the wallet side writes: the holder's own answers, and the test
// bench's vector byte for byte.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { edFromSeed, hkdf } from '../dist/crypto.js'
import { fromJsonl, multikey, toJsonl, verify, vh } from '../dist/did-log.js'
import { checkRequestObject, jwsRead, jwsSignWith, readLink, serviceOf, subjectSupported, verifyService, CLIENT_ID_PREFIX, REQUEST_LIFETIME_S } from '../dist/login.js'
import { checkIdToken, loginLink, loginResponseHeaders, readProfileClaims, signRequestObject, tokenWindowHolds, windowFrom, LOGIN_SERVICE_LIMITS, TOKEN_LIFETIME_S } from '../dist/login-service.js'
import { service, NOW, NOW_S, ORIGIN } from './login-fixture.mjs'
import { signerOf } from './did-log-fixture.mjs'
import { world, T0 } from './login-world.mjs'
import { WEBP } from './login-pictures.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const V = JSON.parse(readFileSync(join(here, '..', '..', 'vectors', 'login.json'), 'utf8'))
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))
const APP = 'https://web-of-trust.de/a'

/** the options of a valid request of `svc` */
const options = (svc, over = {}) => ({
  service: svc.service, redirectUri: `${svc.origin}/antwort`, nonce: 'n-1', state: 's-1', window: windowFrom(T0),
  subjectSyntaxTypes: ['did:vh'], clientName: 'Dienst', sign: signerOf(svc.auth).sign, ...over,
})

// ── the window and the request ──────────────────────────────────────────

test('windowFrom: iat and nbf the second of the moment, exp 300 s later; no window from a time that is none', () => {
  assert.deepEqual(windowFrom(T0 + 999), { iat: NOW_S, nbf: NOW_S, exp: NOW_S + REQUEST_LIFETIME_S })
  assert.ok(Object.isFrozen(windowFrom(T0)))
  for (const bad of [-1, 1.5, NaN, Infinity, '5', null, undefined, 2 ** 60]) assert.throws(() => windowFrom(bad), TypeError, String(bad))
})

test('signRequestObject: what it writes, checkRequestObject takes, with the claims of the profile in their order', async () => {
  const svc = await service()
  const r = await signRequestObject(options(svc))
  const read = jwsRead(r.jwt)
  assert.deepEqual(read.header, { alg: 'EdDSA', typ: 'oauth-authz-req+jwt', kid: `${svc.did}#key-1` })
  assert.deepEqual(Object.keys(read.payload), ['iss', 'aud', 'client_id', 'response_type', 'response_mode', 'scope', 'id_token_type', 'redirect_uri', 'nonce', 'state', 'client_metadata', 'iat', 'nbf', 'exp'])
  const back = await checkRequestObject(r.jwt, { clientId: svc.clientId, service: svc.service, nowS: NOW_S + 299 })
  assert.equal(back.ok, true)
  assert.deepEqual(back.claims, r.claims)
  assert.ok(Object.isFrozen(r.claims))
  // without a name
  const bare = await signRequestObject(options(svc, { clientName: undefined }))
  assert.deepEqual(Object.keys(bare.claims.client_metadata), ['subject_syntax_types_supported'])
})

test('signRequestObject: what the wallet side would refuse is not handed out, each with its reason', async () => {
  const svc = await service(), other = await service({ host: 'andere.example', label: 'other' }), gone = await service({ deactivated: true })
  const cases = [
    [{ state: 'x'.repeat(513) }, /state is not 1 to 512/],
    [{ state: 'zustandä' }, /state is not 1 to 512/],
    [{ state: '' }, /state is missing/],
    [{ nonce: '' }, /nonce is missing/],
    [{ clientName: 'n'.repeat(201) }, /client_name is longer than 200/],
    [{ clientName: 5 }, /client_name is not text/],
    [{ redirectUri: 'https://andere.example/antwort' }, /redirect_uri is not on the HTTPS origin/],
    [{ redirectUri: `http://dienst.example/antwort` }, /redirect_uri is not on the HTTPS origin/],
    [{ redirectUri: 'antwort' }, /redirect_uri is not a URL/],
    // longer than the wallet fetches: 12 288 characters of nonce alone fill 16 KiB of base64url
    [{ nonce: 'n'.repeat(12_288) }, /longer than the 16384 bytes a wallet fetches/],
    // signed by another key than the head's
    [{ sign: signerOf(other.auth).sign }, /signature does not verify/],
    // a service whose key has changed signs with the old one
    [{ service: (await service({ rotated: true })).service }, /signature does not verify/],
    // a deactivated service names no key
    [{ service: gone.service, sign: signerOf(gone.auth).sign }, /does not name exactly one authentication key/],
  ]
  for (const [over, why] of cases) await assert.rejects(signRequestObject(options(svc, over)), why, JSON.stringify(Object.keys(over)))
  // the caller's errors, before the signer is asked
  let signed = 0
  const counting = async (b) => { signed++; return signerOf(svc.auth).sign(b) }
  for (const over of [{ service: {} }, { service: structuredClone(serviceOf(svc.service)) }, { window: null }, { subjectSyntaxTypes: 'did:vh' }, { sign: null }]) {
    await assert.rejects(signRequestObject(options(svc, { sign: counting, ...over })), TypeError, JSON.stringify(Object.keys(over)))
  }
  await assert.rejects(signRequestObject(null), TypeError)
  // a request longer than a wallet fetches is refused before the signer is asked
  await assert.rejects(signRequestObject(options(svc, { sign: counting, nonce: 'n'.repeat(12_288) })), /longer than the 16384 bytes a wallet fetches/)
  assert.equal(signed, 0)
  // what can be known before signing is refused before signing: a window windowFrom makes from no time, a list
  // that names no method
  const far = Math.floor(Number.MAX_SAFE_INTEGER / 1000)
  for (const window of [{ iat: -1, nbf: -1, exp: 299 }, { iat: far + 1, nbf: far + 1, exp: far + 301 }, { iat: Number.MAX_SAFE_INTEGER, nbf: Number.MAX_SAFE_INTEGER, exp: Number.MAX_SAFE_INTEGER + 300 }, { iat: NOW_S, nbf: NOW_S, exp: NOW_S + 1 }, { iat: NOW_S, exp: NOW_S + 300 }, { iat: NOW_S, nbf: NOW_S + 1, exp: NOW_S + 300 }]) {
    await assert.rejects(signRequestObject(options(svc, { sign: counting, window })), /not one windowFrom makes/, JSON.stringify(window))
  }
  for (const subjectSyntaxTypes of [[], [''], ['did:'], ['DID:vh'], ['vh'], ['did:vh:1'], ['did:vh', ''], ['did:vh', 5], [' did:vh']]) {
    await assert.rejects(signRequestObject(options(svc, { sign: counting, subjectSyntaxTypes })), /names no method|is not the name of a DID method/, JSON.stringify(subjectSyntaxTypes))
  }
  assert.equal(signed, 0)
  // a value that writes itself differently each time it is asked is taken once: what is measured is what is signed
  let asked = 0
  const shifty = { toJSON: () => (++asked === 1 ? 'short' : 'n'.repeat(12_288)) }
  const taken = await signRequestObject(options(svc, { sign: counting, nonce: shifty }))
  assert.deepEqual([taken.claims.nonce, asked, signed], ['short', 1, 1])
  // every list the writer takes, a wallet of one of its methods opens
  for (const list of [['did:vh'], ['did'], ['did:webvh', 'did:vh'], ['did:scid']]) {
    const r = await signRequestObject(options(svc, { subjectSyntaxTypes: list }))
    assert.ok(list.some((m) => subjectSupported(r.claims, m === 'did' ? 'did:vh' : m)), JSON.stringify(list))
  }
})

test('loginLink: what it writes, readLink takes as exactly this client_id and request_uri; anything else is not handed out', async () => {
  const svc = await service()
  const uri = `${ORIGIN}/anfrage/abc_-1`
  const link = loginLink(APP, svc.clientId, uri)
  const read = readLink(link, APP)
  assert.deepEqual([read.ok, read.clientId, read.requestUri, read.did], [true, svc.clientId, uri, svc.did])
  for (const [clientId, requestUri, why] of [
    [svc.clientId, 'https://andere.example/anfrage/1', /not on the origin of the service DID/],
    [svc.clientId, `${ORIGIN}/a b`, /request_uri is not a URL/],              // a blank is no character of a URL
    [svc.clientId, 'https://DIENST.example/anfrage/1', /not on the origin/],     // written otherwise than the origin
    [svc.clientId, `http://dienst.example/anfrage/1`, /not on the origin/],
    [svc.did, uri, /no decentralized_identifier prefix/],
    [`${CLIENT_ID_PREFIX}did:key:z6Mk`, uri, /not a did:webvh/],
    [svc.clientId, '', /no request_uri/],
  ]) assert.throws(() => loginLink(APP, clientId, requestUri), why, `${clientId} ${requestUri}`)
  assert.throws(() => loginLink(APP, 5, uri), TypeError)
  assert.throws(() => loginLink(`${APP}#x`, svc.clientId, uri), TypeError)
})

test('vector: the Request Object and the outer link of the test bench come out byte for byte', async () => {
  const seed = hex(V.inputs.service.seed)
  const auth = await edFromSeed(await hkdf(seed, 'x-anmeldung-log-service/1/auth/0'))
  assert.equal(multikey(auth.pubRaw), V.service_derivation.find((d) => d.role === 'auth' && d.index === 0).public_key_multibase)
  const at = new Date(V.inputs.time)
  const v = await verifyService(V.service_did, V.service_log, at)
  assert.equal(v.ok, true)
  const r = await signRequestObject({
    service: v.service, redirectUri: V.request_object.payload.redirect_uri, nonce: V.inputs.nonce, state: V.inputs.state, window: windowFrom(at.getTime()),
    subjectSyntaxTypes: V.request_object.payload.client_metadata.subject_syntax_types_supported, clientName: V.inputs.service.name, sign: signerOf(auth).sign,
  })
  assert.equal(r.jwt, V.request_object.compact)
  assert.equal(loginLink(APP, CLIENT_ID_PREFIX + V.service_did, V.request_uri), V.outer_link)
})

// ── the token ───────────────────────────────────────────────────────────

/** a holder confirms a request of `svc`; the answer as a service receives it, with the person's verified log */
async function answered (o = {}) {
  const w = await world(o.world ?? {})
  if (o.profile) assert.equal((await w.holder.setProfile(o.profile, { when: T0, actId: 'p-1' })).ok, true)
  const { request } = await w.holder.login.open(await w.show())
  assert.equal((await w.holder.login.confirm(request)).sent.state, 'started')
  const form = new URLSearchParams(w.posts[0].body)
  const log = await verify(fromJsonl(form.get('did_log')), { profile: vh, now: NOW })
  assert.equal(log.ok, true)
  return { w, token: form.get('id_token'), log, expected: { did: log.did, head: log.head, audience: w.svc.clientId, nonce: 'n-1' } }
}

test('checkIdToken: a token the wallet side of this library wrote is taken, with its window and its claims; the vector\'s token too', async () => {
  const a = await answered({ profile: { name: 'Anton', image: WEBP } })
  const r = await checkIdToken(a.token, a.expected)
  assert.deepEqual([r.ok, r.iat, r.exp], [true, NOW_S, NOW_S + TOKEN_LIFETIME_S])
  assert.deepEqual([r.claims.sub, r.claims.aud, r.claims.nonce], [a.log.did, a.w.svc.clientId, 'n-1'])
  assert.ok(Object.isFrozen(r.claims))
  assert.deepEqual(readProfileClaims(r.claims), { name: 'Anton', picture: WEBP })
  const vlog = await verify(fromJsonl(V.person_log), { profile: vh, now: new Date(V.inputs.time) })
  const vr = await checkIdToken(V.id_token.compact, { did: V.person_did, head: vlog.head, audience: CLIENT_ID_PREFIX + V.service_did, nonce: V.inputs.nonce })
  assert.deepEqual([vr.ok, vr.iat], [true, V.id_token.payload.iat])
})

test('checkIdToken: every rule refuses on its own, as a value', async () => {
  const a = await answered()
  const { did, head } = a.log
  const good = jwsRead(a.token)
  // the key of the person's identifier, from the world's key provider, to sign variants with
  const { keys } = await import('./login-world.mjs')
  const key = await keys.loginLogKey(a.w.svc.service, 'did:vh', 'auth', 0)
  const sign = (header, payload, k = key) => jwsSignWith(header, payload, k.sign)
  const H = { typ: 'JWT', kid: good.header.kid }, P = good.payload
  const other = await keys.loginLogKey(a.w.svc.service, 'did:vh', 'auth', 3)
  const cases = [
    ['not a token', 'x', /not three parts/],
    ['no typ', await sign({ kid: H.kid }, P), /typ is not JWT/],
    ['another typ', await sign({ ...H, typ: 'at+jwt' }, P), /typ is not JWT/],
    ['kid without versionId', await sign({ ...H, kid: `${did}#key-1` }, P), /kid is not the key/],
    ['kid under another version', await sign({ ...H, kid: `${did}?versionId=1-Qmother#key-1` }, P), /kid is not the key/],
    ['kid with another fragment', await sign({ ...H, kid: `${did}?versionId=${head.versionId}#key-2` }, P), /kid is not the key/],
    ['kid of another DID', await sign({ ...H, kid: H.kid.replace(did, 'did:vh:other') }, P), /kid is not the key/],
    ['signed by another key', await sign(H, P, other), /signature does not verify/],
    ['another iss', await sign(H, { ...P, iss: 'did:vh:other' }), /iss and sub/],
    ['another sub', await sign(H, { ...P, sub: 'did:vh:other' }), /iss and sub/],
    ['another audience', await sign(H, { ...P, aud: `${P.aud}x` }), /another audience/],
    ['the DID without the prefix as audience', await sign(H, { ...P, aud: a.w.svc.did }), /another audience/],
    ['a list as audience', await sign(H, { ...P, aud: [P.aud] }), /another audience/],
    ['another nonce', await sign(H, { ...P, nonce: 'n-2' }), /another nonce/],
    ['no nonce', await sign(H, { ...P, nonce: undefined }), /another nonce/],
    ['a longer life', await sign(H, { ...P, exp: P.iat + 301 }), /exp is not 300 s after iat/],
    ['a shorter life', await sign(H, { ...P, exp: P.iat + 299 }), /exp is not 300 s after iat/],
    ['a window that runs back', await sign(H, { ...P, iat: P.iat + 30, exp: P.iat + 20 }), /exp is not 300 s after iat/],
    ['iat as text', await sign(H, { ...P, iat: String(P.iat) }), /not a whole number/],
    ['exp a fraction', await sign(H, { ...P, exp: P.exp + 0.5 }), /not a whole number/],
    ['a claim that is no canonical JSON', await sign(H, { ...P, extra: '\ud800' }), /a claim is not canonical JSON/],
    ['a claim nested too deep', await sign(H, { ...P, extra: Array.from({ length: 32 }).reduce((v) => [v], 'x') }), /nested deeper than 32 levels/],
  ]
  for (const [name, token, why] of cases) {
    const r = await checkIdToken(token, a.expected)
    assert.equal(r.ok, false, name)
    assert.match(r.reason, why, name)
  }
  // against another expectation
  assert.match((await checkIdToken(a.token, { ...a.expected, nonce: 'n-2' })).reason, /another nonce/)
  assert.match((await checkIdToken(a.token, { ...a.expected, audience: 'x' })).reason, /another audience/)
  assert.match((await checkIdToken(a.token, { ...a.expected, did: 'did:vh:other' })).reason, /does not name exactly one key/)
  // a head that names another key, a second key, or none; a deactivated head
  const doc = head.doc
  const second = { ...doc, verificationMethod: [...doc.verificationMethod, { ...doc.verificationMethod[0], id: `${did}#key-2` }], authentication: [...doc.authentication, `${did}#key-2`] }
  const renamed = { ...doc, verificationMethod: [{ ...doc.verificationMethod[0], id: `${did}#key-9` }], authentication: [`${did}#key-9`] }
  for (const [name, h, why] of [
    ['a second key', { ...head, doc: second }, /exactly one key/],
    ['a key under another fragment', { ...head, doc: renamed }, /exactly one key/],
    ['no authentication', { ...head, doc: { ...doc, authentication: [] } }, /exactly one key/],
    ['deactivated', { ...head, deactivated: true }, /deactivated/],
  ]) assert.match((await checkIdToken(a.token, { ...a.expected, head: h })).reason, why, name)
  // each part of the head is read once: a head that reads as deactivated and then as not is deactivated
  let asked = 0
  const flipping = { versionId: head.versionId, doc: head.doc, get deactivated () { return asked++ === 0 } }
  assert.match((await checkIdToken(a.token, { ...a.expected, head: flipping })).reason, /deactivated/)
  // nothing in a token throws
  for (const bad of [null, undefined, 5, {}, [], '', 'a.b', 'a.b.c', `${a.token}x`, a.token.slice(0, -4)]) assert.equal((await checkIdToken(bad, a.expected)).ok, false)
  // the caller's errors
  for (const bad of [null, {}, { ...a.expected, did: '' }, { ...a.expected, audience: 5 }, { ...a.expected, nonce: '' }, { ...a.expected, head: null }, { ...a.expected, head: { versionId: 'x' } }]) {
    await assert.rejects(checkIdToken(a.token, bad), TypeError, JSON.stringify(bad)?.slice(0, 40))
  }
})

test('tokenWindowHolds: from 60 s before iat up to but excluding exp, on the clock of the step', () => {
  const t = { iat: NOW_S, exp: NOW_S + 300 }
  for (const [ms, ok] of [[T0, true], [T0 - 60_000, true], [T0 - 60_001, false], [T0 + 299_999, true], [T0 + 300_000, false], [T0 + 1e9, false], [NaN, false], ['x', false]]) assert.equal(tokenWindowHolds(t, ms), ok, String(ms))
  for (const bad of [null, {}, { iat: 1.5, exp: 2 }, { iat: 1 }]) assert.equal(tokenWindowHolds(bad, T0), false)
  // each part is read once: a window whose exp reads as this second and then as a later one has run out
  let reads = 0
  const shifting = { iat: NOW_S - 300, get exp () { return reads++ === 0 ? NOW_S : NOW_S + 300 } }
  assert.equal(tokenWindowHolds(shifting, T0), false)
  assert.equal(tokenWindowHolds({ get iat () { throw new Error('x') }, exp: NOW_S + 300 }, T0), false)
})

// ── who may read which answer ───────────────────────────────────────────

test('loginResponseHeaders: the log and the request for every origin, the answer to the POST only for a wallet\'s origin, and never stored', () => {
  const wallets = ['https://web-of-trust.de', 'https://localhost', 'http://localhost']
  assert.deepEqual(loginResponseHeaders('log'), { 'Access-Control-Allow-Origin': '*' })
  assert.deepEqual(loginResponseHeaders('request', 'https://anyone.example'), { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' })
  assert.deepEqual(loginResponseHeaders('answer', 'https://web-of-trust.de', wallets), { 'Cache-Control': 'no-store', Vary: 'Origin', 'Access-Control-Allow-Origin': 'https://web-of-trust.de' })
  assert.deepEqual(loginResponseHeaders('answer', 'http://localhost', wallets), { 'Cache-Control': 'no-store', Vary: 'Origin', 'Access-Control-Allow-Origin': 'http://localhost' })
  // the origin of a native wallet's WebView is no http(s) origin: it is allowed where the service lists exactly it
  for (const native of ['capacitor://localhost', 'https://localhost', 'app://wallet.example:8443', 'https://wallet.example.', 'https://wallet.example.:8443', 'http://wallet_app.localhost', 'http://wallet_app.localhost:5173', 'https://xn--mnchen-3ya.example', 'http://[::1]:8080', 'http://127.0.0.1:8790']) {
    assert.deepEqual(loginResponseHeaders('answer', native, [native]), { 'Cache-Control': 'no-store', Vary: 'Origin', 'Access-Control-Allow-Origin': native }, native)
    assert.deepEqual(loginResponseHeaders('answer', native, wallets.filter((w) => w !== native)), { 'Cache-Control': 'no-store', Vary: 'Origin' }, native)
  }
  const none = { 'Cache-Control': 'no-store', Vary: 'Origin' }
  for (const origin of ['https://anyone.example', 'https://web-of-trust.de.evil.example', 'https://WEB-OF-TRUST.de', 'https://web-of-trust.de/', 'https://web-of-trust.de:443', 'null', '*', '', undefined, null, 5, ['https://web-of-trust.de']]) {
    assert.deepEqual(loginResponseHeaders('answer', origin, wallets), none, String(origin))
  }
  // a list that names no origins allows nothing, also not the star
  for (const list of [undefined, null, 'https://web-of-trust.de', ['*'], ['https://web-of-trust.de/'], [5], ['https://user@web-of-trust.de'], ['https://web-of-trust.de?x'], ['HTTPS://web-of-trust.de'], ['//web-of-trust.de'], ['web-of-trust.de'], ['https://web-of-trust.de#x'], ['https://web-of-trust.de\\x'], ['https://web-of-trust.de x'], ['https://'], ['null'], ['://x']]) {
    assert.deepEqual(loginResponseHeaders('answer', Array.isArray(list) && typeof list[0] === 'string' ? list[0] : 'https://web-of-trust.de', list), none, JSON.stringify(list))
  }
  // `null` (a sandboxed page, a file) is no origin, also where a list names it
  assert.deepEqual(loginResponseHeaders('answer', 'null', ['null', ...wallets]), none)
  assert.throws(() => loginResponseHeaders('other'), TypeError)
  assert.deepEqual(LOGIN_SERVICE_LIMITS, { answerBytes: 262144, readTimeoutMs: 5000 })
  assert.equal(toJsonl([]).length, 0)
})
