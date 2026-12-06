#!/usr/bin/env node
// Generates vectors/login-cases.json: what a reader of the login profile
// `x-anmeldung-log/1` takes and refuses, case by case, beside the one whole
// run of vectors/login.json. Every case is that run with one property
// changed; a signed part is signed anew with the key of the run, so a case
// about a claim does not fail at the signature. Four families:
//
//   links            the outer link (QR code or app link), read without a fetch
//   request_objects  the service's signed request, read by a wallet under
//                    the service log of the run, at `at` (seconds)
//   id_tokens        the person's token, read by a service under the person
//                    log of the run, the audience and the nonce of the run,
//                    at `at` (seconds)
//   forms            the body of the wallet's POST
//
// A case says `accepted`, and where it is refused the `stage` it fails at:
//   link       the outer link
//   form       the compact JWS or the form body as such (parts, base64url,
//              JSON, `alg`, `crit`, `b64`, the length of the signature)
//   header     `typ` or `kid`
//   signature  the signature under the key the head names
//   claims     a claim
//   window     the time
//   origin     where `redirect_uri` points
//
// What is not here: everything that needs state (a known service, a held
// identifier, a nonce that was spent, a log that forks). Those are runs, not
// single inputs.
//
// The expectations are written here by hand. The generator asks the library
// for each case and fails where the library disagrees; the conformance
// runner asks an oracle of its own, written from the profile's rules.
//
//   usage: node scripts/gen-login-cases-vector.mjs [--check]   (from repo root;
//          requires lib/dist: build the library first)
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')
const { readLink, checkRequestObject, verifyService } = await import(join(ROOT, 'lib/dist/login.js'))
const { checkIdToken, tokenWindowHolds, readAnswerForm } = await import(join(ROOT, 'lib/dist/login-service.js'))
const { verify, fromJsonl, vh } = await import(join(ROOT, 'lib/dist/did-log.js'))

const V = JSON.parse(readFileSync(join(ROOT, 'vectors/login.json'), 'utf8'))
const APP = V.outer_link.slice(0, V.outer_link.indexOf('#'))
const hex = (h) => Buffer.from(h, 'hex')
const hkdf = (ikm, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), 32))
const priv = (seed) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' })
const infoOf = (list, role, index) => list.find((k) => k.role === role && k.index === index).hkdf_info
const SERVICE_AUTH = priv(hkdf(hex(V.inputs.service.seed), infoOf(V.service_derivation, 'auth', 0)))
const SERVICE_UPDATE = priv(hkdf(hex(V.inputs.service.seed), infoOf(V.service_derivation, 'update', 0)))
const PERSON_AUTH = priv(hkdf(hex(V.inputs.person.secret), infoOf(V.derivation, 'auth', 0)))
const PERSON_UPDATE = priv(hkdf(hex(V.inputs.person.secret), infoOf(V.derivation, 'update', 0)))

const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf8').toString('base64url')
/** a compact JWS over the two parts as given (objects are written as JSON, texts as they are) */
const jws = (header, payload, key) => {
  const input = `${b64u(header)}.${b64u(payload)}`
  return `${input}.${crypto.sign(null, Buffer.from(input, 'utf8'), key).toString('base64url')}`
}
const clone = (o) => JSON.parse(JSON.stringify(o))
const changed = (o, f) => { const c = clone(o); f(c); return c }

// ── links ────────────────────────────────────────────────────────────────
const CLIENT_ID = V.request_object.payload.client_id
const enc = encodeURIComponent
const link = (parts) => `${APP}#${parts.join('&')}`
const cid = `client_id=${enc(CLIENT_ID)}`, ruri = `request_uri=${enc(V.request_uri)}`
const portDid = V.service_did.replace(':dienst.example', ':dienst.example%3A8443')
const links = [
  ['link-of-the-run', 'none', V.outer_link, true],
  ['link-other-order', 'request_uri before client_id', link([ruri, cid]), true],
  ['link-port', 'a service DID with a port, and the request_uri on that port', link([`client_id=${enc('decentralized_identifier:' + portDid)}`, `request_uri=${enc('https://dienst.example:8443/r/1')}`]), true],
  ['link-broken-percent', 'a percent sign that begins no sequence at the end of request_uri', `${V.outer_link}%zz`, false],
  ['link-not-utf8', 'percent-encoded bytes that are no UTF-8 at the end of request_uri', `${V.outer_link}%FF`, false],
  ['link-broken-percent-after-wide-character', 'a character outside ASCII in request_uri and, after it, a percent sign that begins no sequence (a platform form reader gives another character here)', link([cid, `request_uri=${enc('https://dienst')}\u3002example/r%zz`]), false],
  ['link-old-form', 'the first form of the login: the whole request, unsigned, in an openid:// link', `openid://?response_type=id_token&scope=openid&id_token_type=subject_signed&client_id=${enc('https://dienst.example')}&response_mode=direct_post&response_uri=${enc('https://dienst.example/antwort')}&nonce=n&state=s`, false],
  ['link-other-scheme', 'the two parameters behind another scheme', `openid://?${cid}&${ruri}`, false],
  ['link-empty-path-segment', 'a service DID that ends with a colon', link([`client_id=${enc(CLIENT_ID + ':')}`, ruri]), false],
  ['link-one-label-host', 'a service DID on a host name without a dot', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':localhost'))}`, `request_uri=${enc('https://localhost/r/1')}`]), false],
  ['link-port-0', 'a service DID with the port 0', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':dienst.example%3A0'))}`, `request_uri=${enc('https://dienst.example:0/r/1')}`]), false],
  ['link-encoded-dot', 'a service DID whose host name has its only dot percent-encoded', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':dienst%2Eexample'))}`, ruri]), false],
  ['link-byte-order-mark', 'a byte order mark in front of the first name', `${APP}#%EF%BB%BF${cid}&${ruri}`, false],
  ['link-punycode-host', 'a service on a host name with a label in Punycode, the DID and the request_uri alike: a host name like any other, whatever a URL parser makes of the label', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':xn--a.example'))}`, `request_uri=${enc('https://xn--a.example/r/1')}`]), true],
  ['link-port-443', 'a service DID that names the port 443, and the request_uri without a port: the port of https is not written', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':dienst.example%3A443'))}`, ruri]), true],
  ['link-request-uri-port-443', 'request_uri with the port 443 written', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'dienst.example:443'))}`]), false],
  ['link-host-in-capitals', 'request_uri with the host in capitals', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'DIENST.example'))}`]), false],
  ['link-scheme-in-capitals', 'request_uri with the scheme in capitals', link([cid, `request_uri=${enc(V.request_uri.replace('https:', 'HTTPS:'))}`]), false],
  ['link-look-alike-letter', 'request_uri on a host with a letter outside ASCII that some URL parsers map to the s of the host', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'dien\ua7f1t.example'))}`]), false],
  ['link-wide-dot', 'request_uri whose host has an ideographic full stop for its dot', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'dienst\u3002example'))}`]), false],
  ['link-trailing-dot', 'request_uri whose host ends with a dot', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'dienst.example.'))}`]), false],
  ['link-tab-in-host', 'request_uri with a tab within the host, which a URL parser strips', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'die\tnst.example'))}`]), false],
  ['link-blank-in-front', 'request_uri with a blank in front, which a URL parser strips', link([cid, `request_uri=${enc(' ' + V.request_uri)}`]), false],
  ['link-backslashes', 'request_uri with backslashes for its slashes', link([cid, `request_uri=${enc(V.request_uri.replaceAll('/', '\\\\'))}`]), false],
  ['link-one-slash', 'request_uri with one slash after the scheme', link([cid, `request_uri=${enc(V.request_uri.replace('https://', 'https:/'))}`]), false],
  ['link-no-slash', 'request_uri with no slash after the scheme', link([cid, `request_uri=${enc(V.request_uri.replace('https://', 'https:'))}`]), false],
  ['link-path-not-ascii', 'request_uri with a letter outside ASCII in its path', link([cid, `request_uri=${enc(V.request_uri + '/\u00e4')}`]), false],
  ['link-dot-segments', 'request_uri with dot segments in its path: the text is taken as it is', link([cid, `request_uri=${enc(V.request_uri + '/../x')}`]), true],
  ['link-ip-host', 'a service DID on an IP address', link([`client_id=${enc('decentralized_identifier:' + V.service_did.replace(':dienst.example', ':192.0.2.1'))}`, `request_uri=${enc('https://192.0.2.1/r/1')}`]), false],
  ['link-old-form-in-fragment', 'an openid:// link as the fragment', `${APP}#openid://?${cid}&${ruri}`, false],
  ['link-other-wallet', 'another address in front of the fragment', `${APP}x#${cid}&${ruri}`, false],
  ['link-query', 'the parameters in the query, not the fragment', `${APP}?${cid}&${ruri}`, false],
  ['link-no-request-uri', 'no request_uri', link([cid]), false],
  ['link-no-client-id', 'no client_id', link([ruri]), false],
  ['link-request-by-value', 'a request by value beside the two', link([cid, ruri, 'request=x.y.z']), false],
  ['link-unknown-parameter', 'a third parameter', link([cid, ruri, 'state=abc']), false],
  ['link-client-id-twice', 'client_id given twice', link([cid, cid, ruri]), false],
  ['link-request-uri-twice', 'request_uri given twice', link([cid, ruri, ruri]), false],
  ['link-empty-parameter', 'an empty parameter between the two', link([cid, '', ruri]), false],
  ['link-empty-request-uri', 'request_uri without a value', link([cid, 'request_uri=']), false],
  ['link-no-prefix', 'client_id without the decentralized_identifier prefix', link([`client_id=${enc(V.service_did)}`, ruri]), false],
  ['link-did-web', 'a service DID of another method', link([`client_id=${enc('decentralized_identifier:did:web:dienst.example')}`, ruri]), false],
  ['link-did-with-fragment', 'a service DID with a fragment', link([`client_id=${enc(CLIENT_ID + '#key-1')}`, ruri]), false],
  ['link-other-host', 'request_uri on another host', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'anderer.example'))}`]), false],
  ['link-other-port', 'request_uri on another port of the host', link([cid, `request_uri=${enc(V.request_uri.replace('dienst.example', 'dienst.example:8443'))}`]), false],
  ['link-http', 'request_uri over http', link([cid, `request_uri=${enc(V.request_uri.replace('https:', 'http:'))}`]), false],
  ['link-credentials', 'request_uri with credentials', link([cid, `request_uri=${enc(V.request_uri.replace('https://', 'https://u:p@'))}`]), false],
  ['link-not-a-url', 'request_uri that is no URL', link([cid, 'request_uri=anfrage']), false],
  ['link-twice-encoded', 'the fragment percent-encoded twice', `${APP}#${enc(`${cid}&${ruri}`)}`, false],
].map(([id, change, value, accepted]) => ({ id, change, link: value, accepted, ...(accepted ? {} : { stage: 'link' }) }))

// ── request objects ──────────────────────────────────────────────────────
const RH = V.request_object.header, RP = V.request_object.payload
const AT = RP.iat
const ro = (id, change, compact, accepted, stage, more = {}) => ({ id, change, compact, at: AT, accepted, ...(accepted ? {} : { stage }), ...more })
const roClaim = (id, change, f, accepted = false, stage = 'claims') => ro(id, change, jws(RH, changed(RP, f), SERVICE_AUTH), accepted, stage)
const roHead = (id, change, f, stage = 'header') => ro(id, change, jws(changed(RH, f), RP, SERVICE_AUTH), false, stage)
const signedR = (h, p) => jws(h, p, SERVICE_AUTH)
const [r0h, r0p, r0s] = V.request_object.compact.split('.')
const requestObjects = [
  ro('request-of-the-run', 'none', V.request_object.compact, true),
  ro('request-type-list', 'id_token_type a list that holds the value', signedR(RH, changed(RP, (c) => { c.id_token_type = 'attester_signed_id_token subject_signed_id_token' })), true),
  ro('request-no-nbf', 'no nbf', signedR(RH, changed(RP, (c) => { delete c.nbf })), true),
  ro('request-no-client-name', 'no client_name', signedR(RH, changed(RP, (c) => { delete c.client_metadata.client_name })), true),
  ro('request-no-iss', 'no iss', signedR(RH, changed(RP, (c) => { delete c.iss })), true),
  ro('request-short-window', 'a window of ten seconds', signedR(RH, changed(RP, (c) => { c.exp = c.iat + 10 })), true),
  ro('request-further-claim', 'a claim the profile does not name', signedR(RH, changed(RP, (c) => { c.display = 'page' })), true),
  ro('request-state-with-blank', 'a state with a blank', signedR(RH, changed(RP, (c) => { c.state = 'a b' })), true),
  ro('request-state-512', 'a state of 512 characters', signedR(RH, changed(RP, (c) => { c.state = 's'.repeat(512) })), true),
  ro('request-client-name-200', 'a client_name of 200 characters', signedR(RH, changed(RP, (c) => { c.client_metadata.client_name = 'n'.repeat(200) })), true),
  ro('request-any-did', 'subject_syntax_types_supported names did', signedR(RH, changed(RP, (c) => { c.client_metadata.subject_syntax_types_supported = ['did'] })), true),
  // the compact form and the header rule of the JWS reader
  ro('request-two-parts', 'no signature part', `${r0h}.${r0p}`, false, 'form'),
  ro('request-four-parts', 'a fourth part', `${V.request_object.compact}.x`, false, 'form'),
  ro('request-padded', 'the payload in base64url with its padding, signed over that spelling: only the padding can refuse it', (() => { const padded = r0p + '='.repeat((4 - r0p.length % 4) % 4); if (padded === r0p) throw new Error('the payload of the run needs no padding'); const input = `${r0h}.${padded}`; return `${input}.${crypto.sign(null, Buffer.from(input), SERVICE_AUTH).toString('base64url')}` })(), false, 'form'),
  ro('request-base64', 'the payload in base64 with + and /', (() => { const input = `${r0h}.${Buffer.from(JSON.stringify({ ...RP, state: '~~~>>>???' })).toString('base64').replace(/=+$/, '')}`; return `${input}.${crypto.sign(null, Buffer.from(input), SERVICE_AUTH).toString('base64url')}` })(), false, 'form'),
  ro('request-payload-array', 'a payload that is an array', signedR(RH, [RP]), false, 'form'),
  ro('request-payload-not-json', 'a payload that is no JSON', signedR(RH, '{"aud":'), false, 'form'),
  ro('request-member-twice', 'a claim named twice', signedR(RH, JSON.stringify(RP).replace('{', '{"nonce":"first",')), false, 'form'),
  ro('request-header-member-twice', 'a header member named twice', signedR(JSON.stringify(RH).replace('{', '{"typ":"JWT",'), RP), false, 'form'),
  ro('request-short-signature', 'a signature of 63 bytes', `${r0h}.${r0p}.${Buffer.from(r0s, 'base64url').subarray(0, 63).toString('base64url')}`, false, 'form'),
  roHead('request-alg-none', 'alg none', (h) => { h.alg = 'none' }, 'form'),
  roHead('request-alg-es256', 'alg ES256', (h) => { h.alg = 'ES256' }, 'form'),
  roHead('request-crit', 'a crit member', (h) => { h.crit = ['exp'] }, 'form'),
  roHead('request-b64', 'a b64 member', (h) => { h.b64 = false }, 'form'),
  roHead('request-kid-number', 'a kid that is no text', (h) => { h.kid = 1 }, 'form'),
  roHead('request-typ-number', 'a typ that is no text', (h) => { h.typ = 7 }, 'form'),
  ro('request-unused-bits', 'the last character of the payload with other unused bits (the same bytes, another spelling)', (() => { const tail = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; const p = r0p.slice(0, -1) + tail[tail.indexOf(r0p.slice(-1)) + 1]; if (Buffer.from(p, 'base64url').equals(Buffer.from(r0p, 'base64url')) === false || p === r0p) throw new Error('the payload of the run has no unused bits to change'); const input = `${r0h}.${p}`; return `${input}.${crypto.sign(null, Buffer.from(input), SERVICE_AUTH).toString('base64url')}` })(), false, 'form'),
  ro('request-not-utf8', 'a payload with one byte that is no UTF-8 in a further claim, all else as in the run', (() => { const t = JSON.stringify({ ...RP, x: 'X' }); const cut = t.lastIndexOf('X'); const input = `${r0h}.${Buffer.concat([Buffer.from(t.slice(0, cut)), Buffer.from([0xff]), Buffer.from(t.slice(cut + 1))]).toString('base64url')}`; return `${input}.${crypto.sign(null, Buffer.from(input), SERVICE_AUTH).toString('base64url')}` })(), false, 'form'),
  ro('request-byte-order-mark', 'a payload that begins with a byte order mark', (() => { const input = `${r0h}.${Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(RP))]).toString('base64url')}`; return `${input}.${crypto.sign(null, Buffer.from(input), SERVICE_AUTH).toString('base64url')}` })(), false, 'form'),
  // typ and kid
  roHead('request-no-typ', 'no typ', (h) => { delete h.typ }),
  roHead('request-typ-jwt', 'typ JWT', (h) => { h.typ = 'JWT' }),
  roHead('request-kid-other-fragment', 'kid with another fragment', (h) => { h.kid = `${V.service_did}#key-2` }),
  roHead('request-kid-with-version', 'kid with a versionId', (h) => { h.kid = `${V.service_did}?versionId=${JSON.parse(V.service_log.split('\n')[0]).versionId}#key-1` }),
  roHead('request-no-kid', 'no kid', (h) => { delete h.kid }),
  // the signature
  ro('request-other-key', 'signed with another key of the service (its update key)', jws(RH, RP, SERVICE_UPDATE), false, 'signature'),
  ro('request-payload-changed', 'a claim the profile does not name added after signing, all else as in the run: only the signature can refuse it', `${r0h}.${b64u({ ...RP, display: 'page' })}.${r0s}`, false, 'signature'),
  // the claims
  ro('request-outer-client-id', 'the client_id of the link differs from the signed one', V.request_object.compact, false, 'claims', { outer_client_id: `${CLIENT_ID}x` }),
  { ...roClaim('request-other-did', 'client_id of another service DID, in the link and in the signed claims alike', (c) => { c.client_id = c.client_id.replace('dienst.example', 'anderer.example') }), outer_client_id: CLIENT_ID.replace('dienst.example', 'anderer.example') },
  roClaim('request-inner-client-id', 'the signed client_id of another service DID, the link as it was', (c) => { c.client_id = c.client_id.replace('dienst.example', 'anderer.example') }),
  roClaim('request-iss-number', 'an iss that is no text', (c) => { c.iss = 7 }),
  roClaim('request-aud', 'another aud', (c) => { c.aud = c.client_id }),
  roClaim('request-in-request', 'a request inside the Request Object', (c) => { c.request = 'x.y.z' }),
  roClaim('request-uri-in-request', 'a request_uri inside the Request Object', (c) => { c.request_uri = V.request_uri }),
  roClaim('request-response-uri', 'a response_uri', (c) => { c.response_uri = c.redirect_uri }),
  roClaim('request-response-type', 'response_type code', (c) => { c.response_type = 'code' }),
  roClaim('request-response-mode', 'response_mode fragment', (c) => { c.response_mode = 'fragment' }),
  roClaim('request-scope', 'scope openid profile', (c) => { c.scope = 'openid profile' }),
  roClaim('request-token-type', 'id_token_type attester_signed_id_token alone', (c) => { c.id_token_type = 'attester_signed_id_token' }),
  roClaim('request-no-nonce', 'no nonce', (c) => { delete c.nonce }),
  roClaim('request-empty-state', 'an empty state', (c) => { c.state = '' }),
  roClaim('request-state-not-ascii', 'a state outside visible ASCII', (c) => { c.state = 'zustand-ä' }),
  roClaim('request-state-513', 'a state of 513 characters', (c) => { c.state = 's'.repeat(513) }),
  roClaim('request-no-metadata', 'no client_metadata', (c) => { delete c.client_metadata }),
  roClaim('request-methods-text', 'subject_syntax_types_supported a text', (c) => { c.client_metadata.subject_syntax_types_supported = 'did:vh' }),
  roClaim('request-methods-number', 'subject_syntax_types_supported with an entry that is no text', (c) => { c.client_metadata.subject_syntax_types_supported = ['did:vh', 7] }),
  roClaim('request-client-name-number', 'a client_name that is no text', (c) => { c.client_metadata.client_name = 5 }),
  roClaim('request-client-name-201', 'a client_name of 201 characters', (c) => { c.client_metadata.client_name = 'n'.repeat(201) }),
  roClaim('request-nested-31', 'a claim nested to the depth still taken', (c) => { c.extra = Array.from({ length: 31 }).reduce((v) => [v], 'x') }, true),
  roClaim('request-nested-32', 'a claim nested one level deeper than taken', (c) => { c.extra = Array.from({ length: 32 }).reduce((v) => [v], 'x') }),
  roClaim('request-no-redirect-uri', 'no redirect_uri', (c) => { delete c.redirect_uri }),
  // the window
  { ...roClaim('request-exp-is-iat', 'exp equal to iat, read one second before both', (c) => { c.exp = c.iat }, false, 'window'), at: RP.iat - 1 },
  roClaim('request-nbf-61-ahead', 'nbf alone 61 seconds ahead', (c) => { c.nbf = c.iat + 61 }, false, 'window'),
  roClaim('request-nbf-60-ahead', 'nbf alone 60 seconds ahead', (c) => { c.nbf = c.iat + 60 }, true),
  { ...roClaim('request-iat-61-ahead', 'iat 61 seconds ahead, no nbf', (c) => { delete c.nbf }, false, 'window'), at: RP.iat - 61 },
  roClaim('request-301-seconds', 'a window of 301 seconds', (c) => { c.exp = c.iat + 301 }, false, 'window'),
  roClaim('request-iat-fraction', 'iat with a fraction', (c) => { c.iat += 0.5 }, false, 'window'),
  roClaim('request-nbf-text', 'nbf as text', (c) => { c.nbf = String(c.nbf) }, false, 'window'),
  roClaim('request-no-exp', 'no exp', (c) => { delete c.exp }, false, 'window'),
  { ...ro('request-61-early', 'read 61 seconds before iat', V.request_object.compact, false, 'window'), at: RP.iat - 61 },
  { ...ro('request-60-early', 'read 60 seconds before iat', V.request_object.compact, true), at: RP.iat - 60 },
  { ...ro('request-last-second', 'read one second before exp', V.request_object.compact, true), at: RP.exp - 1 },
  { ...ro('request-at-exp', 'read at exp', V.request_object.compact, false, 'window'), at: RP.exp },
  // where the answer goes
  roClaim('request-redirect-other-host', 'redirect_uri on another host', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'anderer.example') }, false, 'origin'),
  roClaim('request-redirect-http', 'redirect_uri over http', (c) => { c.redirect_uri = c.redirect_uri.replace('https:', 'http:') }, false, 'origin'),
  roClaim('request-redirect-credentials', 'redirect_uri with credentials', (c) => { c.redirect_uri = c.redirect_uri.replace('https://', 'https://u:p@') }, false, 'origin'),
  roClaim('request-redirect-host-in-capitals', 'redirect_uri with the host in capitals', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'DIENST.example') }, false, 'origin'),
  roClaim('request-redirect-port-443', 'redirect_uri with the port 443 written', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'dienst.example:443') }, false, 'origin'),
  roClaim('request-redirect-look-alike-letter', 'redirect_uri on a host with a letter outside ASCII that some URL parsers map to the s of the host', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'dien\ua7f1t.example') }, false, 'origin'),
  roClaim('request-redirect-tab', 'redirect_uri with a tab within the host', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'die\tnst.example') }, false, 'origin'),
  roClaim('request-redirect-backslash', 'redirect_uri with a backslash after the host', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example/', 'dienst.example\\\\') }, false, 'origin'),
  roClaim('request-redirect-other-suffix', 'redirect_uri on a host that begins with the service\'s', (c) => { c.redirect_uri = c.redirect_uri.replace('dienst.example', 'dienst.example.anderer.example') }, false, 'origin'),
  roClaim('request-redirect-query', 'redirect_uri with a query and a fragment', (c) => { c.redirect_uri += '?a=1#b' }, true),
  roClaim('request-redirect-not-a-url', 'redirect_uri that is no URL', (c) => { c.redirect_uri = 'antwort' }, false, 'origin'),
]

// ── ID tokens ────────────────────────────────────────────────────────────
const TH = V.id_token.header, TP = V.id_token.payload
const PERSON_HEAD = JSON.parse(V.person_log.split('\n')[0]).versionId
const tk = (id, change, compact, accepted, stage) => ({ id, change, compact, at: TP.iat, accepted, ...(accepted ? {} : { stage }) })
const tkClaim = (id, change, f, accepted = false, stage = 'claims') => tk(id, change, jws(TH, changed(TP, f), PERSON_AUTH), accepted, stage)
const tkHead = (id, change, f, stage = 'header') => tk(id, change, jws(changed(TH, f), TP, PERSON_AUTH), false, stage)
const deep = (n) => Array.from({ length: n }).reduce((v) => [v], 'x')
const [t0h, t0p, t0s] = V.id_token.compact.split('.')
const idTokens = [
  tk('token-of-the-run', 'none', V.id_token.compact, true),
  tkClaim('token-name', 'with a name', (c) => { c.name = 'Ada Lovelace' }, true),
  tkClaim('token-further-claim', 'a claim the profile does not name', (c) => { c.locale = 'de' }, true),
  tkClaim('token-nested-31', 'a claim nested to the depth still taken', (c) => { c.extra = deep(31) }, true),
  tk('token-two-parts', 'no signature part', `${t0h}.${t0p}`, false, 'form'),
  tkHead('token-alg-none', 'alg none', (h) => { h.alg = 'none' }, 'form'),
  tkHead('token-crit', 'a crit member', (h) => { h.crit = ['nonce'] }, 'form'),
  tkHead('token-no-typ', 'no typ', (h) => { delete h.typ }),
  tkHead('token-typ-request', 'the typ of a Request Object', (h) => { h.typ = 'oauth-authz-req+jwt' }),
  tkHead('token-kid-no-version', 'kid without versionId', (h) => { h.kid = `${V.person_did}#key-1` }),
  tkHead('token-kid-other-version', 'kid under another versionId', (h) => { h.kid = `${V.person_did}?versionId=1-${V.service_scid}#key-1` }),
  tkHead('token-kid-other-fragment', 'kid with another fragment', (h) => { h.kid = `${V.person_did}?versionId=${PERSON_HEAD}#key-2` }),
  tk('token-other-key', 'signed with the update key of the identifier', jws(TH, TP, PERSON_UPDATE), false, 'signature'),
  tk('token-payload-changed', 'a claim the profile does not name added after signing, all else as in the run: only the signature can refuse it', `${t0h}.${b64u({ ...TP, locale: 'de' })}.${t0s}`, false, 'signature'),
  tkClaim('token-iss', 'iss of another DID', (c) => { c.iss = V.service_did }),
  tkClaim('token-sub', 'sub of another DID', (c) => { c.sub = V.service_did }),
  tkClaim('token-aud-no-prefix', 'aud without the prefix of the client_id', (c) => { c.aud = V.service_did }),
  tkClaim('token-other-nonce', 'another nonce', (c) => { c.nonce = 'bm9uY2UtdmVrdG9yLTAy' }),
  tkClaim('token-no-nonce', 'no nonce', (c) => { delete c.nonce }),
  tkClaim('token-299-seconds', 'exp 299 seconds after iat', (c) => { c.exp = c.iat + 299 }),
  tkClaim('token-301-seconds', 'exp 301 seconds after iat', (c) => { c.exp = c.iat + 301 }),
  tkClaim('token-iat-text', 'iat as text', (c) => { c.iat = String(c.iat) }),
  tkClaim('token-no-exp', 'no exp', (c) => { delete c.exp }),
  tkClaim('token-nested-32', 'a claim nested one level deeper than taken', (c) => { c.extra = deep(32) }),
  tk('token-lone-surrogate', 'a claim with a lone surrogate: JSON, but without a canonical form', jws(TH, JSON.stringify({ ...TP, name: 'X' }).replace('"X"', '"\\ud800"'), PERSON_AUTH), false, 'claims'),
  tk('token-number-that-is-none', 'a claim with a number JSON reads as infinite', jws(TH, JSON.stringify({ ...TP, extra: 0 }).replace('"extra":0', '"extra":1e400'), PERSON_AUTH), false, 'claims'),
  tkHead('token-typ-number', 'a typ that is no text', (h) => { h.typ = 7 }, 'form'),
  { ...tk('token-61-early', 'read 61 seconds before iat', V.id_token.compact, false, 'window'), at: TP.iat - 61 },
  { ...tk('token-60-early', 'read 60 seconds before iat', V.id_token.compact, true), at: TP.iat - 60 },
  { ...tk('token-last-second', 'read one second before exp', V.id_token.compact, true), at: TP.exp - 1 },
  { ...tk('token-at-exp', 'read at exp', V.id_token.compact, false, 'window'), at: TP.exp },
]

// ── forms ────────────────────────────────────────────────────────────────
const F = V.post.body
const fm = (id, change, body, accepted, fields, values) => ({ id, change, body, accepted, ...(accepted ? { fields, ...(values ? { values } : {}) } : { stage: 'form' }) })
const forms = [
  fm('form-of-the-run', 'none', F, true, ['id_token', 'state', 'did_log']),
  fm('form-cancelled', 'an error answer', `error=user_cancelled&state=${enc(V.inputs.state)}`, true, ['error', 'state'], { error: 'user_cancelled', state: V.inputs.state }),
  fm('form-further-field', 'a field the profile does not name', `${F}&vp_token=x`, true, ['id_token', 'state', 'did_log']),
  fm('form-plus', 'a blank written as +, and a plus as %2B', 'state=a+b%2Bc', true, ['state'], { state: 'a b+c' }),
  fm('form-state-twice', 'state given twice', `${F}&state=x`, false),
  fm('form-state-twice-encoded', 'state given twice, once with an encoded name', `${F}&st%61te=x`, false),
  fm('form-broken-percent', 'a percent sequence that is none', 'state=%zz', false),
  fm('form-not-utf8', 'percent-encoded bytes that are no UTF-8', 'state=%ff%fe', false),
  fm('form-further-field-broken', 'a field the profile does not name, broken', `${F}&x=%zz`, false),
]

// ── the library's word on every case ─────────────────────────────────────
const service = await verifyService(V.service_did, V.service_log, new Date(V.inputs.time))
if (!service.ok) throw new Error('the service log of vectors/login.json does not verify')
const person = await verify(fromJsonl(V.person_log), { profile: vh, now: new Date(V.inputs.time) })
if (!person.ok) throw new Error('the person log of vectors/login.json does not verify')
const disagree = []
const hold = (c, taken) => { if (taken !== c.accepted) disagree.push(`${c.id}: declared ${c.accepted ? 'accepted' : 'refused'}, the library says ${taken ? 'accepted' : 'refused'}`) }
for (const c of links) hold(c, readLink(c.link, APP).ok)
for (const c of requestObjects) hold(c, (await checkRequestObject(c.compact, { clientId: c.outer_client_id ?? CLIENT_ID, service: service.service, nowS: c.at })).ok)
for (const c of idTokens) {
  const r = await checkIdToken(c.compact, { did: V.person_did, head: person.head, audience: CLIENT_ID, nonce: V.inputs.nonce })
  hold(c, r.ok && tokenWindowHolds(r, c.at * 1000))
}
for (const c of forms) {
  const r = readAnswerForm(c.body)
  hold(c, r !== null)
  if (r !== null && JSON.stringify(Object.keys(r)) !== JSON.stringify(c.fields)) disagree.push(`${c.id}: declared the fields ${c.fields}, the library reads ${Object.keys(r)}`)
  if (r !== null) for (const [k, v] of Object.entries(c.values ?? {})) if (r[k] !== v) disagree.push(`${c.id}: declared ${k} = ${JSON.stringify(v)}, the library reads ${JSON.stringify(r[k])}`)
}
const ids = [...links, ...requestObjects, ...idTokens, ...forms].map((c) => c.id)
if (new Set(ids).size !== ids.length) disagree.push('an id is used twice')
if (disagree.length) { console.error(disagree.join('\n')); process.exit(1) }

const vector = {
  profile: V.profile,
  description: 'What a reader of the login profile takes and refuses: the run of vectors/login.json with one property changed per case. Signed parts are signed anew with the keys of that run. `accepted` says whether the reader takes the input; `stage` where it refuses it (link, form, header, signature, claims, window, origin). Request Objects are read by a wallet under the service log of the run with the client_id of its link (or `outer_client_id`), ID tokens by a service under the person log, the client_id and the nonce of the run, each at `at` (seconds since 1970); a form that is taken names its `fields` in order and, where stated, their `values`. Nothing here needs state. Not among the cases: the bound on the length of a JWS (262 144 characters; the case would be most of this file), and a head that names no login key or is deactivated (every case is read under the two heads of the run).',
  base: 'vectors/login.json',
  app_link: APP,
  links,
  request_objects: requestObjects,
  id_tokens: idTokens,
  forms,
}
const text = JSON.stringify(vector, null, 1) + '\n'
const path = join(ROOT, 'vectors/login-cases.json')
if (CHECK) {
  if (readFileSync(path, 'utf8') !== text) { console.error('vectors/login-cases.json is not what the generator produces'); process.exit(1) }
  console.log('vectors/login-cases.json reproduces byte for byte')
} else {
  writeFileSync(path, text)
  console.log(`vectors/login-cases.json written: ${links.length} links, ${requestObjects.length} request objects, ${idTokens.length} ID tokens, ${forms.length} forms`)
}
