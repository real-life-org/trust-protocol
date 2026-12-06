// login/profile: the outer link (readLink), the Request Object against a
// VerifiedService (checkRequestObject), the one window rule (checkWindow,
// windowHolds), subjectSupported and onOrigin. The refusals of the
// port-experimente test bench (tests/anmeldung-log.test.ts) with their
// reasons, the profile's stricter rules, a table with one violation per
// rule and the order of two, the window's boundaries, and a list of broken
// inputs through every entry that ends in a value, never a throw.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  readLink, checkRequestObject, checkWindow, windowHolds, subjectSupported, onOrigin, serviceOf, verifyService,
  CLIENT_ID_PREFIX, SIOP_AUD, REQUEST_TYP, REQUEST_MEDIA_TYPE, ID_TOKEN_TYPE, DID_LOG_FIELD, REQUEST_LIFETIME_S, CLOCK_SKEW_S, CLIENT_NAME_MAX,
} from '../dist/login.js'
import { toJsonl } from '../dist/did-log.js'
import { service, claims, requestObject, rawJws, NOW, NOW_S, ORIGIN } from './login-fixture.mjs'
import { keyOf } from './did-log-fixture.mjs'

const APP = 'https://web-of-trust.de/a'
const SCID = 'QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ'
const DID = `did:webvh:${SCID}:dienst.example`
const CID = CLIENT_ID_PREFIX + DID
const RURI = `${ORIGIN}/r/abc`
const enc = encodeURIComponent
const link = (fragment) => `${APP}#${fragment}`
const good = link(`client_id=${enc(CID)}&request_uri=${enc(RURI)}`)
/** a label for an assertion message that never throws */
const label = (x) => { try { return typeof x === 'string' ? x.slice(0, 80) : JSON.stringify(x) ?? String(x) } catch { return '(unprintable)' } }
/** the reason of a refusal, or 'ok' */
const why = (r) => r.ok ? 'ok' : r.reason

test('the profile\'s fixed values', () => {
  assert.deepEqual(
    [CLIENT_ID_PREFIX, SIOP_AUD, REQUEST_TYP, REQUEST_MEDIA_TYPE, ID_TOKEN_TYPE, DID_LOG_FIELD, REQUEST_LIFETIME_S, CLOCK_SKEW_S, CLIENT_NAME_MAX],
    ['decentralized_identifier:', 'https://self-issued.me/v2', 'oauth-authz-req+jwt', 'application/oauth-authz-req+jwt', 'subject_signed_id_token', 'did_log', 300, 60, 200])
})

// ---- readLink

test('readLink: a link with exactly client_id and request_uri gives the DID, its location and the request_uri; the result is frozen', () => {
  const r = readLink(good, APP)
  assert.equal(r.ok, true)
  assert.deepEqual([r.clientId, r.did, r.requestUri, r.location.origin, r.location.logUrl], [CID, DID, RURI, ORIGIN, `${ORIGIN}/.well-known/did.jsonl`])
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.location))
  // either order of the two parameters; the value is decoded once
  assert.equal(readLink(link(`request_uri=${enc(RURI)}&client_id=${enc(CID)}`), APP).did, DID)
  assert.equal(why(readLink(link(`client_id=${enc(enc(CID))}&request_uri=${enc(RURI)}`), APP)), 'client_id has no decentralized_identifier prefix')
  // the request_uri is the text of the link, the text that was checked: nothing is written anew
  assert.equal(readLink(link(`client_id=${enc(CID)}&request_uri=${enc('https://dienst.example/r/%7e/../x')}`), APP).requestUri, 'https://dienst.example/r/%7e/../x')
  // and a host written otherwise than the DID's origin is another host here, whatever a URL parser would make of it
  assert.equal(why(readLink(link(`client_id=${enc(CID)}&request_uri=${enc('https://DIENST.example/r/1')}`), APP)), 'request_uri is not on the origin of the service DID')
  // the app link is the caller's; a link for another app is not this wallet's
  assert.equal(readLink(good.replace(APP, 'https://wallet.example/login'), 'https://wallet.example/login').ok, true)
  assert.equal(why(readLink(good, 'https://wallet.example/login')), 'not a login link')
})

test('readLink: the refusals of the test bench, in its order, and the profile\'s stricter rules (sections 2, 3.1, 3.2, 8)', () => {
  const c = claims({ clientId: CID, origin: ORIGIN })
  const byValue = link(new URLSearchParams(Object.entries(c).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])).toString())
  const cases = [
    // the test bench's
    [link(`client_id=x&request=${'e'.repeat(10)}&request_uri=${enc(RURI)}`), 'a request by value is not accepted'],
    [link(`client_id=${enc(CID)}`), 'no request_uri: an unsigned request is not accepted'],
    [link(`request_uri=${enc(RURI)}`), 'no client_id'],
    [link(`client_id=${enc(CID)}&client_id=${enc(CID)}&request_uri=${enc(RURI)}`), 'a parameter is given twice'],
    [link(`client_id=${enc(CID)}&request_uri=${enc(RURI)}&request_uri=${enc(RURI)}`), 'a parameter is given twice'],
    [link(`client_id=${enc(DID)}&request_uri=${enc(RURI)}`), 'client_id has no decentralized_identifier prefix'],
    [link(`client_id=${enc(CLIENT_ID_PREFIX + 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK')}&request_uri=${enc(RURI)}`), 'the service DID is not a did:webvh'],
    [link(`client_id=${enc(CID)}&request_uri=${enc('https://anderer.example/r')}`), 'request_uri is not on the origin of the service DID'],
    [link(`client_id=${enc(CID)}&request_uri=${enc('https://user:secret@dienst.example/r')}`), 'request_uri is not on the origin of the service DID'],
    [link(`client_id=${enc(CID)}&request_uri=${enc('https://dienst.example:8443/r')}`), 'request_uri is not on the origin of the service DID'],
    [link(`client_id=${enc(CID)}&request_uri=${enc('http://dienst.example/r')}`), 'request_uri is not on the origin of the service DID'],
    [link(`client_id=${enc(CID)}&request_uri=${enc('https://user@dienst.example/r')}`), 'request_uri is not on the origin of the service DID'],
    [link(`client_id=${enc(CID)}&request_uri=r`), 'request_uri is not a URL'],
    [link(`client_id=${enc(CLIENT_ID_PREFIX + `did:webvh:${SCID}:127.0.0.1`)}&request_uri=${enc(RURI)}`), readLink(link(`client_id=${enc(CLIENT_ID_PREFIX + `did:webvh:${SCID}:127.0.0.1`)}&request_uri=x`), APP).reason],
    // stricter than the test bench: every further parameter is refused, nothing is ignored
    [byValue, 'a parameter other than client_id and request_uri'],
    [good + '&' + new URLSearchParams({ redirect_uri: 'https://evil.example/x', nonce: 'other' }).toString(), 'a parameter other than client_id and request_uri'],
    [good + '&state=s', 'a parameter other than client_id and request_uri'],
    [good + '&client_id', 'a parameter is given twice'],
    [good + '&', 'an empty parameter'],
    [link(`client_id=${enc(CID)}&&request_uri=${enc(RURI)}`), 'an empty parameter'],
    [link(`&client_id=${enc(CID)}&request_uri=${enc(RURI)}`), 'an empty parameter'],
    [link(`client_id=&request_uri=${enc(RURI)}`), 'no client_id'],
    [link(`client_id=${enc(CID)}&request_uri=`), 'no request_uri: an unsigned request is not accepted'],
    [link(`client_id&request_uri=${enc(RURI)}`), 'no client_id'],
    [link(''), 'no request_uri: an unsigned request is not accepted'],
    // a leading `?` is part of the first name (URLSearchParams alone would drop it)
    [link(`?client_id=${enc(CID)}&request_uri=${enc(RURI)}`), 'a parameter other than client_id and request_uri'],
    // the link is exactly the app link, `#`, the fragment: no query, no other path, no other spelling
    [`${APP}?x=1#client_id=${enc(CID)}&request_uri=${enc(RURI)}`, 'not a login link'],
    [`${APP}/#client_id=${enc(CID)}&request_uri=${enc(RURI)}`, 'not a login link'],
    [`${APP}b#client_id=${enc(CID)}&request_uri=${enc(RURI)}`, 'not a login link'],
    [good.replace('https://web-of-trust.de', 'HTTPS://WEB-OF-TRUST.DE'), 'not a login link'],
    [good.replace('https://', 'http://'), 'not a login link'],
    [APP, 'not a login link'],
    // the old form (section 8): a bare openid:// link, and a fragment that begins with it
    [`openid://?client_id=${enc(CID)}&request_uri=${enc(RURI)}`, 'not a login link'],
    [link(`openid://?client_id=${enc(CID)}&request_uri=${enc(RURI)}`), 'a parameter other than client_id and request_uri'],
  ]
  for (const [l, reason] of cases) assert.deepEqual([l, why(readLink(l, APP))], [l, reason])
})

test('readLink: of two problems the earlier one is reported (the order of the test bench\'s open)', () => {
  const pairs = [
    // request by value before a missing request_uri, before an unknown parameter
    [link(`client_id=${enc(CID)}&request=x&x=1`), 'a request by value is not accepted'],
    // an unknown parameter before a parameter given twice, before a missing one
    [link(`client_id=a&client_id=b&x=1`), 'a parameter other than client_id and request_uri'],
    // a missing request_uri before a missing client_id
    [link('x='), 'a parameter other than client_id and request_uri'],
    [link('client_id='), 'no request_uri: an unsigned request is not accepted'],
    // the prefix before the method, the method before the location, the location before the request_uri
    [link(`client_id=${enc('did:key:x')}&request_uri=x`), 'client_id has no decentralized_identifier prefix'],
    [link(`client_id=${enc(CLIENT_ID_PREFIX + 'did:key:x')}&request_uri=x`), 'the service DID is not a did:webvh'],
    [link(`client_id=${enc(CID)}&request_uri=x`), 'request_uri is not a URL'],
  ]
  for (const [l, reason] of pairs) assert.deepEqual([l, why(readLink(l, APP))], [l, reason])
})

test('readLink: an appLink with a query or fragment, or not a string, is the caller\'s error and throws a TypeError', () => {
  for (const app of [`${APP}#`, `${APP}?x=1`, `${APP}#x`, '', undefined, null, 42, new String(APP)]) {
    assert.throws(() => readLink(good, app), TypeError, String(app))
  }
})

const BROKEN_DIDS = [
  `did:webvh:${SCID}:example.\ncom`, `did:webvh:${SCID}:xn--.example`, `did:webvh:${SCID}:exa%mple.com`,
  `did:webvh:${SCID}:example.com%3A99999`, `did:webvh:${SCID}:example.com:%ZZ`, `did:webvh:${SCID}:`, `did:webvh:${SCID}:example.com:..`,
  'did:webvh:\n', `did:webvh:${SCID}:a.b%00`, `did:webvh:${SCID}:example.com%3A`, `did:webvh:${SCID}:\u0000.example`,
  `did:webvh:${SCID}:example.com#key-1`, `did:webvh:${SCID}:example.com/x`,
]

test('readLink: broken links end in a refusal, never a throw', () => {
  const links = [undefined, null, 42, {}, [good], new String(good), '', '#', `${APP}#`, `${APP}#%`, `${APP}#=`, `${APP}#==&==`, `${APP}#%ZZ=1`,
    `${APP}#client_id=${enc(CID)}&request_uri=%`, `${APP}#client_id=%FF%FE&request_uri=${enc(RURI)}`, `${APP}#client_id=${enc(CID)}&request_uri=${enc('https://[::1/')}`,
    `${APP}#client_id=${enc(CID)}&request_uri=${'a'.repeat(100_000)}`, APP + '#' + '&'.repeat(10_000),
    `${APP}#client_id=${enc(CID)}\u0000&request_uri=${enc(RURI)}`, `${APP}#client_id=${enc(CID + '\n')}&request_uri=${enc(RURI)}`,
    ...BROKEN_DIDS.map((did) => link(`client_id=${enc(CLIENT_ID_PREFIX + did)}&request_uri=${enc('https://example.com/r')}`))]
  // a fragment of the request_uri is part of its text; what a URL parser would strip (a blank in front, a line
  // break, a tab within) makes it no URL here
  assert.equal(readLink(link(`client_id=${enc(CID)}&request_uri=${enc(`${RURI}#x`)}`), APP).requestUri, `${RURI}#x`)
  assert.equal(readLink(`${good}#x`, APP).requestUri, `${RURI}#x`)
  for (const text of [` ${RURI}`, `${RURI}\n`, RURI.replace('dienst', 'die\tnst')]) links.push(link(`client_id=${enc(CID)}&request_uri=${enc(text)}`))
  for (const l of links) {
    const r = readLink(l, APP)
    assert.equal(r.ok, false, String(l).slice(0, 80))
    assert.equal(typeof r.reason, 'string')
  }
})

// ---- onOrigin

test('onOrigin: https, exactly this origin, no credentials; anything else is false and never a throw', () => {
  const yes = ['https://dienst.example/antwort', 'https://dienst.example', 'https://dienst.example/x?y#z', 'https://dienst.example?y', 'https://dienst.example#z', 'https://dienst.example//x/../y']
  // what a URL parser would mend into the origin is not on it: parsers do not mend alike
  const mended = ['https://DIENST.example/x', 'HTTPS://dienst.example/x', 'https://dienst.example:443/x', 'https://dienst.example./x', 'https:dienst.example/x', 'https:/dienst.example/x', 'https:\\\\dienst.example\\x', 'https://dienst.example\\x',
    ' https://dienst.example/x', 'https://dienst.example/x ', 'https://die\tnst.example/x', 'https://dienst.example/x\n', 'https://dien\ua7f1t.example/x', 'https://dienst\u3002example/x', 'https://dienst.example/\u00e4', 'https://dienst.example:/x', 'https://dienst.example:0443/x']
  for (const u of mended) assert.equal(onOrigin(ORIGIN, u), false, JSON.stringify(u))
  // an origin with a port is written with it, and only so
  assert.deepEqual(['https://dienst.example:8443/x', 'https://dienst.example/x', 'https://dienst.example:84430/x', 'https://dienst.example:8443'].map((u) => onOrigin('https://dienst.example:8443', u)), [true, false, false, true])
  // a host in Punycode is a host name like any other: no parser is asked whether it decodes
  assert.equal(onOrigin('https://xn--a.example', 'https://xn--a.example/x'), true)
  const no = ['http://dienst.example/antwort', 'https://dienst.example:8443/x', 'https://anderer.example/x', 'https://dienst.example.evil/x', 'https://user@dienst.example/x',
    'https://:pw@dienst.example/x', 'https://u:p@dienst.example/x', '/antwort', '', 'not a url', 'wss://dienst.example/x', undefined, null, 42, {}, new String('https://dienst.example/x'),
    { toString: () => { throw new Error('x') } }]
  for (const u of yes) assert.equal(onOrigin(ORIGIN, u), true, u)
  for (const u of no) assert.equal(onOrigin(ORIGIN, u), false, label(u))
  for (const o of [undefined, null, 'null', 'https://dienst.example/', 42, 'https://DIENST.example', 'https://dienst.example:443', 'https://dienst.example:08443', 'https://u@dienst.example', 'https://dienst.example#', 'https://', 'https://dienst.example:65536', 'https://dienst.example:0']) assert.equal(onOrigin(o, 'https://dienst.example/x'), false, String(o))
  // https whatever the origin given: an http origin and a URL on it are not taken
  assert.equal(onOrigin('http://dienst.example', 'http://dienst.example/x'), false)
})

// ---- checkRequestObject

test('checkRequestObject: a valid request is taken; its claims are the call\'s own and deeply frozen', async () => {
  const svc = await service()
  const jwt = await requestObject(svc)
  const r = await checkRequestObject(jwt, { clientId: svc.clientId, service: svc.service, nowS: NOW_S })
  assert.equal(why(r), 'ok')
  assert.deepEqual([r.claims.nonce, r.claims.state, r.claims.redirect_uri, r.claims.client_metadata.client_name], ['n-1', 's-1', `${ORIGIN}/antwort`, 'Dienst'])
  assert.ok(Object.isFrozen(r.claims) && Object.isFrozen(r.claims.client_metadata) && Object.isFrozen(r.claims.client_metadata.subject_syntax_types_supported))
  const again = await checkRequestObject(jwt, { clientId: svc.clientId, service: svc.service, nowS: NOW_S })
  assert.notEqual(again.claims, r.claims)
  // the keys come from the service's facts: the kid is the id of its one key
  assert.deepEqual(serviceOf(svc.service).keys.map((k) => k.id), [svc.kid])
  // iss and nbf may be left out; a client_name of exactly CLIENT_NAME_MAX code units is taken
  const { iss: _i, nbf: _n, ...bare } = claims(svc)
  assert.equal(why(await checkRequestObject(await requestObject(svc, bare), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })), 'ok')
  const long = claims(svc, { client_metadata: { subject_syntax_types_supported: ['did:vh'], client_name: '\u{1F600}'.repeat(CLIENT_NAME_MAX / 2) } })
  assert.equal(why(await checkRequestObject(await requestObject(svc, long), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })), 'ok')
  // id_token_type may name further types; a service that names no method of the wallet is not refused here
  const more = claims(svc, { id_token_type: 'attester_signed_id_token subject_signed_id_token', client_metadata: { subject_syntax_types_supported: ['did:other'] } })
  assert.equal(why(await checkRequestObject(await requestObject(svc, more), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })), 'ok')
})

/** one violation per rule, from a valid request; each with the reason expected */
async function violations () {
  const svc = await service()
  const other = await service({ label: 'other service', host: 'anderer.example' })
  const c = (over) => claims(svc, over)
  const ro = (over, o) => requestObject(svc, c(over), o)
  const [h, , s] = (await ro({})).split('.')
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const md = { subject_syntax_types_supported: ['did:vh'] }
  return { svc, other, rows: [
    // form and header (jwsRead)
    ['not three parts', async () => (await ro({})).split('.').slice(0, 2).join('.'), 'not three parts'],
    ['an unsigned request (alg none)', async () => `${b64({ alg: 'none', typ: REQUEST_TYP })}.${b64(c({}))}.`, 'a part is not base64url without padding'],
    ['alg none with a signature', async () => rawJws({ alg: 'none', typ: REQUEST_TYP, kid: svc.kid }, JSON.stringify(c({})), svc.auth), 'alg is not EdDSA'],
    ['crit', async () => rawJws({ alg: 'EdDSA', typ: REQUEST_TYP, kid: svc.kid, crit: ['exp'] }, JSON.stringify(c({})), svc.auth), 'crit names an extension this code does not understand'],
    ['typ not a string', async () => rawJws({ alg: 'EdDSA', typ: 1, kid: svc.kid }, JSON.stringify(c({})), svc.auth), 'typ is not a string'],
    ['kid not a string', async () => rawJws({ alg: 'EdDSA', typ: REQUEST_TYP, kid: ['x'] }, JSON.stringify(c({})), svc.auth), 'kid is not a string'],
    // typ and kid
    ['a request without typ', async () => ro({}, { header: { typ: undefined } }), 'typ is not oauth-authz-req+jwt'],
    ['typ JWT', async () => ro({}, { header: { typ: 'JWT' } }), 'typ is not oauth-authz-req+jwt'],
    ['a request without kid', async () => ro({}, { header: { kid: undefined } }), 'kid is not the key of the service DID at its current head'],
    ['a kid that is not in the document', async () => ro({}, { header: { kid: `${svc.did}#key-2` } }), 'kid is not the key of the service DID at its current head'],
    ['a kid of another DID', async () => ro({}, { header: { kid: other.kid } }), 'kid is not the key of the service DID at its current head'],
    ['a kid with versionId', async () => ro({}, { header: { kid: `${svc.did}?versionId=1#key-1` } }), 'kid is not the key of the service DID at its current head'],
    ['a kid that is the fragment only', async () => ro({}, { header: { kid: '#key-1' } }), 'kid is not the key of the service DID at its current head'],
    // the signature
    ['a changed request (signature no longer matches)', async () => `${h}.${b64(c({ redirect_uri: `${ORIGIN}/anders` }))}.${s}`, 'the signature does not verify'],
    ['a request signed with another key under the right kid', async () => ro({}, { key: await keyOf('someone else') }), 'the signature does not verify'],
    // the claims, in the test bench's order
    ['client_id outside and inside differ', async () => ro({ client_id: CLIENT_ID_PREFIX + 'did:webvh:other' }), 'client_id outside and inside differ'],
    ['client_id inside without the prefix', async () => ro({ client_id: svc.did }), 'client_id outside and inside differ'],
    ['client_id missing', async () => ro({ client_id: undefined }), 'client_id outside and inside differ'],
    ['a request whose iss is not text', async () => ro({ iss: 42 }), 'iss is not text'],
    ['iss null', async () => ro({ iss: null }), 'iss is not text'],
    ['a request for the wrong audience', async () => ro({ aud: 'https://wallet.example' }), 'aud is not https://self-issued.me/v2'],
    ['aud as a list', async () => ro({ aud: [SIOP_AUD] }), 'aud is not https://self-issued.me/v2'],
    ['request inside', async () => ro({ request: 'x' }), 'a Request Object must not hold request or request_uri'],
    ['request_uri inside', async () => ro({ request_uri: `${ORIGIN}/r` }), 'a Request Object must not hold request or request_uri'],
    ['a request with response_uri (OpenID4VP) instead of redirect_uri', async () => ro({ response_uri: `${ORIGIN}/antwort` }), 'response_uri is not part of this profile (redirect_uri with direct_post)'],
    ['response_type code', async () => ro({ response_type: 'code' }), 'response_type is not id_token'],
    ['response_mode fragment', async () => ro({ response_mode: 'fragment' }), 'response_mode is not direct_post'],
    ['scope openid profile', async () => ro({ scope: 'openid profile' }), 'scope is not openid'],
    ['a request with id_token_type subject_signed (the OpenID4VP example value)', async () => ro({ id_token_type: 'subject_signed' }), 'id_token_type does not ask for subject_signed_id_token'],
    ['id_token_type not text', async () => ro({ id_token_type: [ID_TOKEN_TYPE] }), 'id_token_type does not ask for subject_signed_id_token'],
    ['redirect_uri missing', async () => ro({ redirect_uri: undefined }), 'redirect_uri is missing'],
    ['redirect_uri empty', async () => ro({ redirect_uri: '' }), 'redirect_uri is missing'],
    ['nonce not text', async () => ro({ nonce: 1 }), 'nonce is missing'],
    ['state empty', async () => ro({ state: '' }), 'state is missing'],
    ['client_metadata missing', async () => ro({ client_metadata: undefined }), 'client_metadata.subject_syntax_types_supported is missing'],
    ['subject_syntax_types_supported as text', async () => ro({ client_metadata: { subject_syntax_types_supported: 'did:vh' } }), 'client_metadata.subject_syntax_types_supported is missing'],
    ['subject_syntax_types_supported with a number', async () => ro({ client_metadata: { subject_syntax_types_supported: ['did:vh', 1] } }), 'client_metadata.subject_syntax_types_supported is missing'],
    ['client_metadata as a list', async () => ro({ client_metadata: [md] }), 'client_metadata.subject_syntax_types_supported is missing'],
    ['client_name not text', async () => ro({ client_metadata: { ...md, client_name: {} } }), 'client_metadata.client_name is not text'],
    ['client_name null', async () => ro({ client_metadata: { ...md, client_name: null } }), 'client_metadata.client_name is not text'],
    ['client_name one code unit too long', async () => ro({ client_metadata: { ...md, client_name: 'x'.repeat(CLIENT_NAME_MAX + 1) } }), 'client_metadata.client_name is longer than 200 characters'],
    ['iat missing', async () => ro({ iat: undefined }), 'iat or exp is missing'],
    ['iat as text', async () => ro({ iat: String(NOW_S) }), 'iat or exp is missing'],
    ['exp not whole', async () => ro({ exp: NOW_S + 0.5 }), 'iat or exp is missing'],
    ['a request whose exp is not later than its iat', async () => ro({ exp: NOW_S }), 'exp is not later than iat'],
    ['nbf null', async () => ro({ nbf: null }), 'nbf is not a number'],
    ['nbf as text', async () => ro({ nbf: '0' }), 'nbf is not a number'],
    ['a request valid for longer than the profile allows', async () => ro({ exp: NOW_S + 3600 }), 'valid for longer than this profile allows'],
    ['valid for one second longer than REQUEST_LIFETIME_S', async () => ro({ exp: NOW_S + 301 }), 'valid for longer than this profile allows'],
    ['an expired request', async () => ro({ iat: NOW_S - 400, nbf: NOW_S - 400, exp: NOW_S - 100 }), 'expired'],
    ['iat too far ahead', async () => ro({ iat: NOW_S + 61, nbf: NOW_S + 61, exp: NOW_S + 300 }), 'not yet valid'],
    ['nbf too far ahead', async () => ro({ nbf: NOW_S + 61 }), 'not yet valid'],
    // the origin of redirect_uri (the test bench checks it in the wallet, after the Request Object)
    ['redirect_uri not a URL', async () => ro({ redirect_uri: 'not a url' }), 'redirect_uri is not a URL'],
    ['redirect_uri on another host', async () => ro({ redirect_uri: 'https://anderer.example/antwort' }), 'redirect_uri is not on the HTTPS origin of the service DID'],
    ['redirect_uri on another port', async () => ro({ redirect_uri: 'https://dienst.example:8443/antwort' }), 'redirect_uri is not on the HTTPS origin of the service DID'],
    ['redirect_uri over http', async () => ro({ redirect_uri: 'http://dienst.example/antwort' }), 'redirect_uri is not on the HTTPS origin of the service DID'],
    ['redirect_uri with credentials', async () => ro({ redirect_uri: 'https://user:pw@dienst.example/antwort' }), 'redirect_uri is not on the HTTPS origin of the service DID'],
  ] }
}

test('checkRequestObject: from a valid request, one violation per rule, each with its reason', async () => {
  const { svc, rows } = await violations()
  for (const [name, make, reason] of rows) {
    const r = await checkRequestObject(await make(), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })
    assert.deepEqual([name, why(r)], [name, reason])
  }
})

test('checkRequestObject: of two violations the earlier one is reported', async () => {
  const { svc, rows } = await violations()
  // the claims rows can be combined: each pair of two claim violations reports the one earlier in the table
  const claimRows = [
    ['client_id', { client_id: svc.did }, 'client_id outside and inside differ'],
    ['iss', { iss: 1 }, 'iss is not text'],
    ['aud', { aud: 'x' }, 'aud is not https://self-issued.me/v2'],
    ['request', { request: 'x' }, 'a Request Object must not hold request or request_uri'],
    ['response_uri', { response_uri: 'x' }, 'response_uri is not part of this profile (redirect_uri with direct_post)'],
    ['response_type', { response_type: 'code' }, 'response_type is not id_token'],
    ['response_mode', { response_mode: 'query' }, 'response_mode is not direct_post'],
    ['scope', { scope: 'x' }, 'scope is not openid'],
    ['id_token_type', { id_token_type: 'x' }, 'id_token_type does not ask for subject_signed_id_token'],
    ['redirect_uri', { redirect_uri: '' }, 'redirect_uri is missing'],
    ['nonce', { nonce: '' }, 'nonce is missing'],
    ['state', { state: '' }, 'state is missing'],
    ['client_metadata', { client_metadata: {} }, 'client_metadata.subject_syntax_types_supported is missing'],
    ['client_name', { client_metadata: { subject_syntax_types_supported: [], client_name: 1 } }, 'client_metadata.client_name is not text'],
    ['iat', { iat: 'x' }, 'iat or exp is missing'],
    ['exp <= iat', { exp: NOW_S - 1 }, 'exp is not later than iat'],
    ['nbf', { nbf: 'x' }, 'nbf is not a number'],
    ['lifetime', { iat: NOW_S - 1000 }, 'valid for longer than this profile allows'],
    ['window', { iat: NOW_S - 300, nbf: NOW_S - 300, exp: NOW_S }, 'expired'],
    ['redirect origin', { redirect_uri: 'https://anderer.example/x' }, 'redirect_uri is not on the HTTPS origin of the service DID'],
  ]
  // pairs whose two changes touch different claims (exp, iat and the window share claims, so those pairs are left out)
  const touches = (o) => Object.keys(o)
  for (let i = 0; i < claimRows.length; i++) {
    for (let j = i + 1; j < claimRows.length; j++) {
      const [a, oa, ra] = claimRows[i], [b, ob] = claimRows[j]
      if (touches(oa).some((k) => touches(ob).includes(k))) continue
      if (['lifetime', 'window', 'exp <= iat'].includes(a) && ['lifetime', 'window', 'exp <= iat'].includes(b)) continue
      const r = await checkRequestObject(await requestObject(svc, claims(svc, { ...oa, ...ob })), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })
      assert.deepEqual([a, b, why(r)], [a, b, ra])
    }
  }
  // the form before typ, typ before kid, kid before the signature, the signature before every claim
  const bad = claims(svc, { aud: 'x' })
  const pairs = [
    [await rawJws({ alg: 'none', typ: 'JWT' }, JSON.stringify(bad), svc.auth), 'alg is not EdDSA'],
    [await requestObject(svc, bad, { header: { typ: 'JWT', kid: 'x' } }), 'typ is not oauth-authz-req+jwt'],
    [await requestObject(svc, bad, { header: { kid: 'x' }, key: await keyOf('someone else') }), 'kid is not the key of the service DID at its current head'],
    [await requestObject(svc, bad, { key: await keyOf('someone else') }), 'the signature does not verify'],
  ]
  for (const [jwt, reason] of pairs) assert.equal(why(await checkRequestObject(jwt, { clientId: svc.clientId, service: svc.service, nowS: NOW_S })), reason)
  assert.ok(rows.length > 40)
})

test('checkRequestObject: the DID, the origin and the keys are the verified service\'s, never the caller\'s', async () => {
  const svc = await service()
  const other = await service({ label: 'other service', host: 'anderer.example' })
  const jwt = await requestObject(svc)
  // another verified service: its keys do not hold this kid
  assert.equal(why(await checkRequestObject(jwt, { clientId: svc.clientId, service: other.service, nowS: NOW_S })), 'kid is not the key of the service DID at its current head')
  // a request the other service signed for itself, handed in with our client_id: the client_id differs
  const theirs = await requestObject(other)
  assert.equal(why(await checkRequestObject(theirs, { clientId: svc.clientId, service: other.service, nowS: NOW_S })), 'client_id outside and inside differ')
  // a request the other service signed naming our client_id, with that client_id outside: not the verified service's client_id
  const naming = await requestObject(other, claims(other, { client_id: svc.clientId, redirect_uri: `${other.origin}/antwort` }))
  assert.equal(why(await checkRequestObject(naming, { clientId: svc.clientId, service: other.service, nowS: NOW_S })), 'client_id is not that of the verified service')
  // the redirect_uri on the other service's origin, signed by ours: not on our origin
  assert.equal(why(await checkRequestObject(await requestObject(svc, claims(svc, { redirect_uri: `${other.origin}/antwort` })), { clientId: svc.clientId, service: svc.service, nowS: NOW_S })),
    'redirect_uri is not on the HTTPS origin of the service DID')
})

test('checkRequestObject: after a key change only the head\'s key counts; a deactivated service has no key', async () => {
  const rotated = await service({ rotated: true })
  const opts = { clientId: rotated.clientId, service: rotated.service, nowS: NOW_S }
  assert.equal(why(await checkRequestObject(await requestObject(rotated), opts)), 'ok')
  assert.equal(why(await checkRequestObject(await requestObject(rotated, claims(rotated), { key: rotated.previous }), opts)), 'the signature does not verify')
  const gone = await service({ deactivated: true })
  assert.deepEqual([...serviceOf(gone.service).keys], [])
  assert.equal(why(await checkRequestObject(await requestObject(gone), { clientId: gone.clientId, service: gone.service, nowS: NOW_S })), 'the service DID does not name exactly one authentication key, #key-1, at its current head')
})

test('checkRequestObject: a nowS that is not a safe integer and a service this instance did not issue are the caller\'s errors, before anything else', async () => {
  const svc = await service()
  const jwt = await requestObject(svc)
  for (const nowS of [undefined, null, NaN, Infinity, 1.5, String(NOW_S), 2 ** 53, -(2 ** 53), new Number(NOW_S)]) {
    await assert.rejects(checkRequestObject(jwt, { clientId: svc.clientId, service: svc.service, nowS }), (e) => e instanceof TypeError && /nowS/.test(e.message), String(nowS))
    // before the JWS is looked at
    await assert.rejects(checkRequestObject('garbage', { clientId: svc.clientId, service: svc.service, nowS }), TypeError)
  }
  const copy = await import('../dist/login/service.js?profile-second-instance')
  const foreign = await copy.verifyService(svc.did, toJsonl(svc.log), NOW)
  for (const s of [undefined, null, {}, Object.freeze(Object.create(null)), structuredClone(svc.service), new Proxy(svc.service, {}), Object.create(svc.service), foreign.service, serviceOf(svc.service)]) {
    await assert.rejects(checkRequestObject(jwt, { clientId: svc.clientId, service: s, nowS: NOW_S }), (e) => e instanceof TypeError && /not a VerifiedService/.test(e.message))
    await assert.rejects(checkRequestObject(42, { clientId: svc.clientId, service: s, nowS: NOW_S }), TypeError)
  }
  for (const o of [undefined, null, 42, 'x', [svc.service]]) await assert.rejects(checkRequestObject(jwt, o), (e) => e instanceof TypeError && /the options are not an object/.test(e.message))
  // a second verification of the same log is a handle of this instance, and takes the request
  const again = await verifyService(svc.did, toJsonl(svc.log), NOW)
  assert.equal(why(await checkRequestObject(jwt, { clientId: svc.clientId, service: again.service, nowS: NOW_S })), 'ok')
})

test('checkRequestObject: broken input ends in a refusal, never a throw', async () => {
  const svc = await service()
  const opts = { clientId: svc.clientId, service: svc.service, nowS: NOW_S }
  const head = { alg: 'EdDSA', typ: REQUEST_TYP, kid: svc.kid }
  const jwts = [
    undefined, null, 42, {}, [], ['a', 'b', 'c'], new String(await requestObject(svc)), Symbol('x'), () => 'x',
    '', '.', '..', '...', 'a.b.c', 'x'.repeat(300_000), `${'a'.repeat(200_000)}.${'b'.repeat(100_000)}.c`, (await requestObject(svc)) + '.',
    // a valid signature over claims that are not an object
    await rawJws(head, 'null', svc.auth), await rawJws(head, '[1]', svc.auth), await rawJws(head, '"x"', svc.auth), await rawJws(head, '1', svc.auth),
    await rawJws(head, '', svc.auth), await rawJws(head, '{', svc.auth), await rawJws(head, '{"a":1,"a":2}', svc.auth), await rawJws(head, '﻿{}', svc.auth),
    await rawJws(head, '{}', svc.auth),
  ]
  for (const jwt of jwts) {
    const r = await checkRequestObject(jwt, opts)
    assert.equal(r.ok, false, typeof jwt === 'string' ? jwt.slice(0, 60) : String(typeof jwt))
    assert.equal(typeof r.reason, 'string')
  }
  // claims with a wrong type at every place, each signed validly
  const base = claims(svc)
  const wrong = [undefined, null, 0, -1, 1.5, 1e400, '', 'x', true, [], [1], {}, { a: 1 }]
  for (const k of Object.keys(base)) {
    for (const v of wrong) {
      // values of the right type that the profile allows are no broken input
      if (v === undefined && ['iss', 'nbf'].includes(k)) continue
      if ((k === 'iss' && typeof v === 'string') || (['nonce', 'state'].includes(k) && v === 'x') || (k === 'nbf' && Number.isInteger(v))) continue
      const r = await checkRequestObject(await requestObject(svc, { ...base, [k]: v }), opts)
      assert.equal(r.ok, false, `${k}: ${JSON.stringify(v)}`)
      assert.equal(typeof r.reason, 'string')
    }
  }
  for (const k of ['subject_syntax_types_supported', 'client_name']) {
    for (const v of wrong) {
      if ((k === 'client_name' && (v === undefined || typeof v === 'string')) || (k === 'subject_syntax_types_supported' && Array.isArray(v) && v.length === 0)) continue
      const r = await checkRequestObject(await requestObject(svc, { ...base, client_metadata: { ...base.client_metadata, [k]: v } }), opts)
      assert.equal(r.ok, false, `client_metadata.${k}: ${JSON.stringify(v)}`)
    }
  }
  // the client_id from the link: anything but the verified service's is a refusal
  for (const clientId of [undefined, null, 42, {}, '', svc.did, svc.clientId + ' ']) {
    const r = await checkRequestObject(await requestObject(svc), { ...opts, clientId })
    assert.equal(r.ok, false, String(clientId))
  }
})

// ---- the window

test('the window: exactly at its boundaries, and checkRequestObject decides as checkWindow does at each', async () => {
  const svc = await service()
  const iat = NOW_S, exp = NOW_S + 300
  const w = { iat, nbf: iat, exp }
  const at = [
    [exp - 1, null], [exp, 'expired'], [exp + 1, 'expired'],
    [iat - 60, null], [iat - 61, 'not yet valid'],
  ]
  for (const [nowS, want] of at) assert.deepEqual([nowS - iat, checkWindow(w, nowS)], [nowS - iat, want])
  // iat at most CLOCK_SKEW_S ahead: + 60 holds, + 61 does not; nbf likewise, also when iat holds
  assert.equal(checkWindow({ iat: NOW_S + 60, exp: NOW_S + 300 }, NOW_S), null)
  assert.equal(checkWindow({ iat: NOW_S + 61, exp: NOW_S + 300 }, NOW_S), 'not yet valid')
  assert.equal(checkWindow({ iat: NOW_S, nbf: NOW_S + 60, exp: NOW_S + 300 }, NOW_S), null)
  assert.equal(checkWindow({ iat: NOW_S, nbf: NOW_S + 61, exp: NOW_S + 300 }, NOW_S), 'not yet valid')
  // the Request Object at the same boundaries
  const cases = [
    [{ iat, nbf: iat, exp }, exp - 1], [{ iat, nbf: iat, exp }, exp], [{ iat, nbf: iat, exp }, iat - 60], [{ iat, nbf: iat, exp }, iat - 61],
    [{ iat: NOW_S + 60, nbf: NOW_S + 60, exp: NOW_S + 300 }, NOW_S], [{ iat: NOW_S + 61, nbf: NOW_S + 61, exp: NOW_S + 300 }, NOW_S],
    [{ iat: NOW_S, nbf: NOW_S + 60, exp: NOW_S + 300 }, NOW_S], [{ iat: NOW_S, nbf: NOW_S + 61, exp: NOW_S + 300 }, NOW_S],
    [{ iat: NOW_S + 60, exp: NOW_S + 300, nbf: undefined }, NOW_S], [{ iat: NOW_S + 61, exp: NOW_S + 300, nbf: undefined }, NOW_S],
  ]
  for (const [c, nowS] of cases) {
    const r = await checkRequestObject(await requestObject(svc, claims(svc, c)), { clientId: svc.clientId, service: svc.service, nowS })
    const expect = checkWindow(c, nowS)
    assert.deepEqual([c, nowS, why(r)], [c, nowS, expect ?? 'ok'])
  }
  // windowHolds: the whole second decides; the last millisecond before exp holds, exp itself does not
  assert.equal(windowHolds(w, exp * 1000 - 1), true)
  assert.equal(windowHolds(w, exp * 1000), false)
  assert.equal(windowHolds(w, (iat - 60) * 1000), true)
  assert.equal(windowHolds(w, (iat - 60) * 1000 - 1), false)
})

test('the window: broken input never holds and never throws', () => {
  const w = { iat: NOW_S, nbf: NOW_S, exp: NOW_S + 300 }
  const windows = [undefined, null, 42, 'x', [], [NOW_S, NOW_S + 300], {}, { iat: NOW_S }, { exp: NOW_S + 300 }, { iat: String(NOW_S), exp: NOW_S + 300 },
    { iat: NOW_S, exp: Infinity }, { iat: -Infinity, exp: NOW_S + 300 }, { iat: NaN, exp: NOW_S + 300 }, { iat: NOW_S, exp: NOW_S + 300.5 }, { iat: NOW_S, nbf: null, exp: NOW_S + 300 },
    { iat: NOW_S, nbf: 'x', exp: NOW_S + 300 }, { iat: NOW_S, nbf: NaN, exp: NOW_S + 300 },
    { get iat () { throw new Error('x') }, exp: NOW_S + 300 }, new Proxy({}, { get () { throw new Error('x') } }),
    Object.assign([], { iat: NOW_S, exp: NOW_S + 300 })]
  for (const c of windows) {
    assert.equal(typeof checkWindow(c, NOW_S), 'string', label(c))
    assert.equal(windowHolds(c, NOW_S * 1000), false)
  }
  for (const nowS of [undefined, null, NaN, Infinity, -Infinity, 1.5, String(NOW_S), 2 ** 53, new Number(NOW_S)]) assert.equal(typeof checkWindow(w, nowS), 'string', String(nowS))
  for (const nowMs of [undefined, null, NaN, Infinity, -Infinity, String(NOW_S * 1000), new Number(NOW_S * 1000), 2 ** 64]) assert.equal(windowHolds(w, nowMs), false, String(nowMs))
})

// ---- subjectSupported

test('subjectSupported: `did`, or did:<name> of the wallet\'s method', () => {
  const md = (list) => ({ client_metadata: { subject_syntax_types_supported: list } })
  const cases = [
    [['did:vh'], 'did:vh', true], [['did:vh'], 'did:scid:vh:1', false], [['did:scid'], 'did:scid:vh:1', true], [['did:webvh'], 'did:webvh', true],
    [['did'], 'did:vh', true], [['did'], 'did:scid:vh:1', true], [['did:key', 'did:vh'], 'did:vh', true], [['did:key'], 'did:vh', false], [[], 'did:vh', false],
    [['did:vh:1'], 'did:vh', false], [['did:VH'], 'did:vh', false], [['urn:ietf:params:oauth:jwk-thumbprint'], 'did:vh', false], [['did:'], 'did:', false],
  ]
  for (const [list, method, want] of cases) assert.deepEqual([list, method, subjectSupported(md(list), method)], [list, method, want])
})

test('subjectSupported: broken input is false, never a throw', () => {
  const md = (list) => ({ client_metadata: { subject_syntax_types_supported: list } })
  const claimsList = [undefined, null, 42, 'did', [], {}, { client_metadata: null }, { client_metadata: [] }, { client_metadata: { subject_syntax_types_supported: 'did' } },
    md(['did', 1]), md([null, 'did']), md({ 0: 'did', length: 1 }), { get client_metadata () { throw new Error('x') } }, new Proxy({}, { get () { throw new Error('x') } }),
    md(new Proxy(['did'], { get () { throw new Error('x') } }))]
  for (const c of claimsList) assert.equal(subjectSupported(c, 'did:vh'), false, label(c))
  for (const m of [undefined, null, 42, '', 'did', 'did:', 'vh', 'DID:vh', 'did:VH', ':did:vh', ' did:vh', ['did:vh'], new String('did:vh')]) {
    assert.equal(subjectSupported(md(['did']), m), false, String(m))
  }
})

// ── the service's key: exactly one, #key-1 (profile section 2) ─────────

import { append } from '../dist/did-log/log.js'
import * as didLog from '../dist/did-log.js'
import * as loginEntry from '../dist/login.js'
import * as logFixture from './did-log-fixture.mjs'
const { multikey, keyHash } = didLog
const keyOfLabel = logFixture.keyOf, signWith = logFixture.signerOf, day = logFixture.at

/** The fixture's service after one more entry whose document names `methods` for authentication. */
async function serviceWithKeys (label, methodsOf, extraOf) {
  const svc = await service({ label })
  const [u1, u2] = await Promise.all(['update 1', 'update 2'].map((l) => keyOfLabel(`${label} ${l}`)))
  const keys = await Promise.all(['mobile', 'second'].map((l) => keyOfLabel(`${label} ${l}`)))
  const methods = methodsOf(svc.did, keys).map(([fragment, key]) => ({ id: `${svc.did}#${fragment}`, type: 'Multikey', controller: svc.did, publicKeyMultibase: multikey(key.pubRaw) }))
  const extra = extraOf ? [extraOf(svc.did)] : []
  const state = { ...svc.log[0].state, verificationMethod: [...methods, ...extra.filter((x) => typeof x === 'object')], authentication: [...methods.map((m) => m.id), ...extra.map((x) => (typeof x === 'object' ? x.id : x))] }
  const log = await append(svc.log, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [await keyHash(multikey(u2.pubRaw))] }, state, signer: signWith(u1), time: day(1) })
  const r = await loginEntry.verifyService(svc.did, didLog.toJsonl(log), NOW)
  assert.equal(r.ok, true, r.reason)
  return { ...svc, service: r.service, keys }
}

test('checkRequestObject: the service signs with the one authentication key of its head, #key-1; another fragment or a second key is refused, whoever signs', async () => {
  const NONE = 'the service DID does not name exactly one authentication key, #key-1, at its current head'
  const signed = (svc, kid, key) => loginEntry.jwsSignWith({ typ: 'oauth-authz-req+jwt', kid }, claims(svc), signWith(key).sign)
  const opts = (svc) => ({ clientId: svc.clientId, service: svc.service, nowS: NOW_S })
  // one key under another fragment: a request signed with exactly that key is refused
  const mobile = await serviceWithKeys('svc mobile', (did, [m]) => [['mobile', m]])
  assert.deepEqual(serviceOf(mobile.service).keys.map((k) => k.id), [`${mobile.did}#mobile`])
  assert.equal(why(await checkRequestObject(await signed(mobile, `${mobile.did}#mobile`, mobile.keys[0]), opts(mobile))), NONE)
  // two keys, one of them #key-1: refused under either
  const two = await serviceWithKeys('svc two', (did, [m, k]) => [['key-1', k], ['mobile', m]])
  assert.equal(serviceOf(two.service).keys.length, 2)
  assert.equal(why(await checkRequestObject(await signed(two, `${two.did}#key-1`, two.keys[1]), opts(two))), NONE)
  assert.equal(why(await checkRequestObject(await signed(two, `${two.did}#mobile`, two.keys[0]), opts(two))), NONE)
  // a second entry the login cannot use (an X25519 key, an embedded method of another type, a bare id that names nothing)
  // is an entry all the same: counted as written, before anything is left out
  for (const [what, second] of [
    ['an X25519 key', (did) => ({ id: `${did}#key-2`, type: 'Multikey', controller: did, publicKeyMultibase: 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc' })],
    ['a method of another type', (did) => ({ id: `${did}#key-2`, type: 'JsonWebKey2020', controller: did, publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'AA' } })],
    ['an id that names no method', (did) => `${did}#nothing`],
  ]) {
    const mixed = await serviceWithKeys(`svc mixed ${what}`, (did, [, k]) => [['key-1', k]], second)
    assert.deepEqual([serviceOf(mixed.service).keys.length, serviceOf(mixed.service).authenticationEntries], [1, 2], what)
    assert.equal(why(await checkRequestObject(await signed(mixed, `${mixed.did}#key-1`, mixed.keys[1]), opts(mixed))), NONE, what)
  }
  // the same entry with #key-1 alone is taken: the refusals above are the rule, not the way the log was written
  const one = await serviceWithKeys('svc one', (did, [, k]) => [['key-1', k]])
  assert.equal(why(await checkRequestObject(await signed(one, `${one.did}#key-1`, one.keys[1]), opts(one))), 'ok')
})

test('the window is one rule: its form is part of checkWindow, and checkRequestObject, checkWindow and windowHolds decide alike', async () => {
  const svc = await service()
  const cases = [
    [{ iat: 101, exp: 101 }, 100, 'exp is not later than iat'],
    [{ iat: 101, exp: 100 }, 100, 'exp is not later than iat'],
    [{ iat: 100, exp: 401 }, 100, 'valid for longer than this profile allows'],
    [{ iat: 100, exp: 400 }, 100, null],
    [{ iat: 100, exp: 400, nbf: 'x' }, 100, 'nbf is not a number'],
    [{ iat: 100, exp: 99, nbf: 'x' }, 100, 'exp is not later than iat'],
    [{ iat: 100, exp: 401, nbf: 'x' }, 100, 'nbf is not a number'],
  ]
  for (const [w, nowS, want] of cases) {
    assert.equal(checkWindow(w, nowS), want, JSON.stringify(w))
    assert.equal(windowHolds(w, nowS * 1000), want === null, JSON.stringify(w))
    const { nbf: _n, ...base } = claims(svc)
    const r = await checkRequestObject(await requestObject(svc, { ...base, ...w }), { clientId: svc.clientId, service: svc.service, nowS })
    assert.equal(why(r), want ?? 'ok', JSON.stringify(w))
  }
})

test('checkRequestObject: state is 1 to 512 visible ASCII characters (RFC 6749 A.5); anything else is refused, never thrown', async () => {
  const svc = await service()
  const opts = { clientId: svc.clientId, service: svc.service, nowS: NOW_S }
  const REASON = 'state is not 1 to 512 visible ASCII characters'
  for (const state of ['a', ' ', '~', 'x'.repeat(512), 'c3RhdGUtdmVrdG9yLTAx', 'a:b/c?d=e&f']) assert.equal(why(await checkRequestObject(await requestObject(svc, claims(svc, { state })), opts)), 'ok', state.slice(0, 20))
  for (const state of ['\ud800', 'a\udc00b', 'z\u00fc', 'a\tb', 'a\nb', '\u007f', '\u0000', 'x'.repeat(513), '\u{1f600}']) assert.equal(why(await checkRequestObject(await requestObject(svc, claims(svc, { state })), opts)), REASON, JSON.stringify(state).slice(0, 20))
})
