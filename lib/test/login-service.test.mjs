// login/service: locate (did:webvh 1.0, The DID to HTTPS Transformation;
// the cases of the port-experimente test bench, tests/anmeldung-log.test.ts),
// verifyService, the one issuer of a VerifiedService, and serviceOf, which
// throws for every handle this library instance did not issue.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { locate, verifyService, serviceOf, isVerifiedService, keyContext } from '../dist/login.js'
import { create, deactivate, rotate, toJsonl, webvh, loginKeys, multikey } from '../dist/did-log.js'
import { keyOf, signerOf, at, NOW } from './did-log-fixture.mjs'
import { createUnchecked } from '../dist/did-log/log.js'

const V = JSON.parse(readFileSync(new URL('../../vectors/login.json', import.meta.url), 'utf8'))
const VNOW = new Date(V.inputs.time)

test('did:webvh 1.0, The DID to HTTPS Transformation: the examples of the spec', () => {
  const S = 'QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ'
  const has = (r, want) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, r[k]])), want)
  has(locate(`did:webvh:${S}:example.com`), { logUrl: 'https://example.com/.well-known/did.jsonl', origin: 'https://example.com' })
  has(locate(`did:webvh:${S}:issuer.example.com`), { logUrl: 'https://issuer.example.com/.well-known/did.jsonl' })
  has(locate(`did:webvh:${S}:example.com:dids:issuer`), { logUrl: 'https://example.com/dids/issuer/did.jsonl', origin: 'https://example.com' })
  has(locate(`did:webvh:${S}:example.com%3A3000:dids:issuer`), { logUrl: 'https://example.com:3000/dids/issuer/did.jsonl', origin: 'https://example.com:3000' })
  has(locate(`did:webvh:${S}:example.com%3A3000`), { logUrl: 'https://example.com:3000/.well-known/did.jsonl' })
  assert.ok('error' in locate(`did:webvh:${S}:127.0.0.1`))
  assert.deepEqual(locate(`did:webvh:${S}:example.com#key-1`), { error: 'not a bare DID' })
  assert.deepEqual(locate(`did:webvh:${S}:example.com:dids:issuer`), { origin: 'https://example.com', logUrl: 'https://example.com/dids/issuer/did.jsonl', rest: 'example.com:dids:issuer', scidText: S })
})

const SCID = 'QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ'
const BROKEN_DIDS = [
  `did:webvh:${SCID}:example.\ncom`, `did:webvh:${SCID}:xn--a.example`, `did:webvh:${SCID}:xn--.example`, `did:webvh:${SCID}:exa%mple.com`,
  `did:webvh:${SCID}:example.com%3A99999`, `did:webvh:${SCID}:example.com:%ZZ`, `did:webvh:${SCID}:`, `did:webvh:${SCID}:example.com:..`,
  'did:webvh:\n', `did:webvh:${SCID}:a.b%00`, `did:webvh:${SCID}:example.com%3A`, `did:webvh:${SCID}:\u0000.example`,
]

test('locate returns a refusal, never an exception, for a DID that is not one it resolves', () => {
  // A label in Punycode is a label like any other: URL parsers differ on whether `xn--a` decodes (Node 24 takes
  // it, Node 22 and browsers refuse it), so no URL parser is asked. With a parser that takes it, one that
  // refuses it and one that would send it elsewhere, the answer is the same text.
  const punycode = `did:webvh:${SCID}:xn--a.example`
  const Real = globalThis.URL
  const decided = (u) => /\/\/xn--a\./.test(String(u))
  class Lenient { constructor (u, base) { if (!decided(u)) return new Real(u, base); this.origin = 'https://elsewhere.example' } }
  class Strict { constructor (u, base) { if (!decided(u)) return new Real(u, base); throw new TypeError('Invalid URL') } }
  for (const Parser of [Lenient, Strict, Real]) {
    globalThis.URL = Parser
    try {
      for (const did of BROKEN_DIDS) assert.deepEqual([did, 'error' in locate(did)], [did, did !== punycode])
      assert.deepEqual([locate(punycode).origin, locate(punycode).logUrl], ['https://xn--a.example', 'https://xn--a.example/.well-known/did.jsonl'])
    } finally { globalThis.URL = Real }
  }
  // the port the DID names is in the origin in decimal; the port of https is not written
  assert.deepEqual([`example.com%3A8443`, `example.com%3A08443`, `example.com%3A443`, `example.com%3A00443`, 'EXAMPLE.com'].map((d) => { const w = locate(`did:webvh:${SCID}:${d}`); return [w.origin, w.logUrl] }), [
    ['https://example.com:8443', 'https://example.com:8443/.well-known/did.jsonl'], ['https://example.com:8443', 'https://example.com:8443/.well-known/did.jsonl'],
    ['https://example.com', 'https://example.com/.well-known/did.jsonl'], ['https://example.com', 'https://example.com/.well-known/did.jsonl'], ['https://example.com', 'https://example.com/.well-known/did.jsonl']])
  for (const x of [undefined, null, 42, {}, 'did:vh:' + SCID, `did:webvh:${SCID}:example.com/x`, `did:webvh:${SCID}:example.com?v=1`]) assert.ok('error' in locate(x), String(x))
})

test('verifyService: the vector\'s service log is taken; the handle is empty and frozen, its facts are the log\'s', async () => {
  const r = await verifyService(V.service_did, V.service_log, VNOW)
  assert.equal(r.ok, true)
  assert.equal(r.deactivated, false)
  assert.deepEqual([r.head.versionId, r.head.versionNumber, r.head.doc.id], [JSON.parse(V.service_log.split('\n')[0]).versionId, 1, V.service_did])
  assert.ok(Object.isFrozen(r.service))
  assert.deepEqual(Reflect.ownKeys(r.service), [])
  assert.equal(Object.getPrototypeOf(r.service), null)
  const f = serviceOf(r.service)
  assert.ok(Object.isFrozen(f))
  assert.deepEqual({ ...f }, {
    did: V.service_did, scid: V.service_scid, method: 'did:webvh', origin: 'https://dienst.example', logUrl: V.service_log_url,
    versionIds: [r.head.versionId], versions: 1, head: r.head.versionId, deactivated: false, keys: f.keys, authenticationEntries: 1, validFrom: Date.parse(r.head.versionTime) - 300_000,
  })
  assert.ok(Object.isFrozen(f.versionIds))
  // the keys of the head's authentication relation: the one key the vector's service signs with
  assert.deepEqual(f.keys.map((k) => ({ ...k })), [{ id: `${V.service_did}#key-1`, multikey: multikey(loginKeys(r.head.doc)[0].raw) }])
  assert.ok(Object.isFrozen(f.keys) && Object.isFrozen(f.keys[0]))
  assert.equal(isVerifiedService(r.service), true)
  // two verifications, two handles, each its own
  const r2 = await verifyService(V.service_did, V.service_log, VNOW)
  assert.notEqual(r2.service, r.service)
  assert.deepEqual({ ...serviceOf(r2.service) }, { ...f })
})

test('serviceOf throws for every handle this library instance did not issue; isVerifiedService says false', async () => {
  const r = await verifyService(V.service_did, V.service_log, VNOW)
  const facts = serviceOf(r.service)
  const copy = await import('../dist/login/service.js?second-instance')
  const other = await copy.verifyService(V.service_did, V.service_log, VNOW)
  assert.equal(other.ok, true)
  const foreign = {
    'built by hand': Object.freeze(Object.create(null)),
    'built with the facts': Object.freeze({ ...facts }),
    'a structured clone': structuredClone(r.service),
    'a Proxy around a handle': new Proxy(r.service, {}),
    'an object inheriting from a handle': Object.create(r.service),
    'a handle of a second instance of the module': other.service,
    'the facts': facts,
    null: null,
    undefined,
    'a string': V.service_scid,
  }
  for (const [what, h] of Object.entries(foreign)) {
    assert.throws(() => serviceOf(h), (e) => e instanceof TypeError && /not a VerifiedService issued by verifyService/.test(e.message), what)
    assert.equal(isVerifiedService(h), false, what)
  }
  // and the second instance refuses ours
  assert.throws(() => copy.serviceOf(r.service), TypeError)
})

test('verifyService: what is not the log of this DID ends in invalid or unsupported, never a handle and never a throw', async () => {
  const entry = JSON.parse(V.service_log.split('\n')[0])
  const tampered = JSON.stringify({ ...entry, state: { ...entry.state, extra: 1 } }) + '\n'
  const otherHost = V.service_did.replace('dienst.example', 'andere.example')
  const otherScid = V.service_did.replace(V.service_scid, SCID)
  const cases = [
    [42, V.service_log, 'invalid'],
    ['did:vh:' + V.service_scid, V.service_log, 'invalid'],
    // a DID this code does not resolve, with a log that is not its log: invalid, not unsupported
    [`did:webvh:${SCID}:b%C3%BCcher.example`, V.service_log, 'invalid'],
    [V.service_did + '#key-1', V.service_log, 'invalid'],
    [otherHost, V.service_log, 'invalid'],
    [otherScid, V.service_log, 'invalid'],
    [V.service_did, undefined, 'invalid'],
    [V.service_did, JSON.parse(V.service_log), 'invalid'],
    [V.service_did, '', 'invalid'],
    [V.service_did, V.service_log + '\n', 'invalid'],
    [V.service_did, '{', 'invalid'],
    [V.service_did, 'null\n', 'invalid'],
    [V.service_did, tampered, 'invalid'],
    [V.service_did, '['.repeat(10000) + ']'.repeat(10000), 'invalid'],
  ]
  for (const [did, log, kind] of cases) {
    const r = await verifyService(did, log, VNOW)
    assert.equal(r.ok, false, String(did).slice(0, 80))
    assert.equal(r.kind, kind, `${String(did).slice(0, 80)}: ${r.reason}`)
    assert.equal(typeof r.reason, 'string')
  }
  // the clock decides the future: a day before the log was written, it is not taken
  const early = await verifyService(V.service_did, V.service_log, new Date('2026-11-26T12:00:00Z'))
  assert.deepEqual([early.ok, early.kind, early.reason], [false, 'invalid', 'entry 1: versionTime is in the future'])
})

test('verifyService: a clock that is not a Date with a finite time is the caller\'s error and throws', async () => {
  for (const now of [undefined, null, Date.now(), '2026-11-28T12:00:00Z', new Date(NaN), { getTime: () => 0 }]) {
    await assert.rejects(verifyService(V.service_did, V.service_log, now), TypeError)
  }
})

test('verifyService: a deactivated service gets a handle too, marked deactivated; a continued log counts its entries', async () => {
  const profile = webvh('dienst.example')
  const [u0, u1, u2, a0, a1] = await Promise.all(['u0', 'u1', 'u2', 'a0', 'a1'].map((l) => keyOf(`service ${l}`)))
  const first = await create({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const did = profile.did.replace('{SCID}', first[0].parameters.scid)
  const rotated = await rotate(first, { profile, signer: signerOf(u1), next: [u2.pubRaw], authKey: a1.pubRaw, time: at(1) })
  const r = await verifyService(did, toJsonl(rotated), NOW)
  assert.deepEqual([r.ok, r.deactivated, serviceOf(r.service).versions, serviceOf(r.service).head], [true, false, 2, rotated[1].versionId])
  const gone = await deactivate(rotated, { profile, signer: signerOf(u2), time: at(2) })
  const d = await verifyService(did, toJsonl(gone), NOW)
  assert.deepEqual([d.ok, d.deactivated, d.head.deactivated, serviceOf(d.service).deactivated, serviceOf(d.service).versions], [true, true, true, true, 4])
  // the document of the last head still names a key; the deactivated service has none
  assert.equal(loginKeys(d.head.doc).length, 1)
  assert.equal(serviceOf(r.service).keys.length, 1)
  assert.deepEqual([...serviceOf(d.service).keys], [])
  assert.ok(Object.isFrozen(serviceOf(d.service).keys))
})

test('verifyService: the clock changed after the call begins changes nothing; the result is the call\'s own', async () => {
  const p = verifyService(V.service_did, V.service_log, VNOW)
  const r = await p
  r.head.doc.id = 'changed'
  assert.equal(serviceOf(r.service).did, V.service_did)
  // the clock is read once, before anything waits
  const clock = new Date(V.inputs.time)
  const q = verifyService(V.service_did, V.service_log, clock)
  clock.setTime(Date.parse('2026-11-01T00:00:00Z'))
  assert.equal((await q).ok, true)
})

test('keyContext: fixed, versioned and delimited (the test bench\'s expected string)', () => {
  assert.equal(keyContext({ method: 'did:webvh', scid: 'QmX', subjectMethod: 'did:vh' }, 'auth', 0), '{"index":0,"method":"did:webvh","profile":"x-anmeldung-log/1","purpose":"login identifier","role":"auth","scid":"QmX","subject_method":"did:vh"}')
  for (const d of V.derivation) assert.equal(keyContext({ method: 'did:webvh', scid: V.service_scid, subjectMethod: V.subject_method }, d.role, d.index), d.hkdf_info)
})

test('verifyService: unsupported only once the rest holds (a host that needs IDNA, with its own valid log)', async () => {
  const [u0, u1, a0] = await Promise.all([keyOf('idna update 0'), keyOf('idna update 1'), keyOf('idna auth 0')])
  const profile = webvh('b%C3%BCcher.example')
  const log = await createUnchecked({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const did = log[0].state.id
  const own = await verifyService(did, toJsonl(log), NOW)
  assert.equal(own.ok, false)
  assert.equal(own.kind, 'unsupported')
  // the same DID with a log changed after signing: invalid
  const changed = structuredClone(log); changed[0].versionTime = at(1)
  assert.equal((await verifyService(did, toJsonl(changed), NOW)).kind, 'invalid')
  assert.equal((await verifyService(did, 'not json', NOW)).kind, 'invalid')
})

test('verifyService: a log line that names a member twice gets no handle, although JSON.parse would read the valid log', async () => {
  const lines = V.service_log.trimEnd().split('\n')
  const first = JSON.parse(lines[0])
  // the same entry, with an earlier second `versionTime` that JSON.parse drops
  const doubled = lines[0].replace('"versionTime":', '"versionTime":"2020-01-01T00:00:00Z","versionTime":')
  assert.deepEqual(JSON.parse(doubled), first)
  const r = await verifyService(V.service_did, [doubled, ...lines.slice(1)].join('\n') + '\n', VNOW)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'the log is not JSON Lines, or a line names a member twice')
  // nested as well
  const nested = lines[0].replace('"parameters":{', '"parameters":{"ttl":1,"ttl":2,')
  if (nested !== lines[0]) assert.equal((await verifyService(V.service_did, nested + '\n', VNOW)).ok, false)
  assert.equal((await verifyService(V.service_did, V.service_log, VNOW)).ok, true)
})

test('locate: reserved characters of a path segment stay percent-encoded; %3a and a mixed-case host', () => {
  const S = 'QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ'
  assert.equal(locate(`did:webvh:${S}:example.com:a%21b`).logUrl, 'https://example.com/a%21b/did.jsonl')
  assert.equal(locate(`did:webvh:${S}:example.com:a%27%28%29%2Ab`).logUrl, 'https://example.com/a%27%28%29%2Ab/did.jsonl')
  assert.equal(locate(`did:webvh:${S}:example.com%3a8443`).logUrl, 'https://example.com:8443/.well-known/did.jsonl')
  assert.equal(locate(`did:webvh:${S}:Example.COM`).origin, 'https://example.com')
})

test('validFrom is the verifier\'s own bound: at it the log verifies, a millisecond before it does not, for whole seconds, fractions and trailing zeros', async () => {
  const { append } = await import('../dist/did-log/log.js')
  const { keyHash } = await import('../dist/did-log.js')
  const [u0, u1, u2, a0] = await Promise.all(['update 0', 'update 1', 'update 2', 'auth 0'].map((l) => keyOf(`bound ${l}`)))
  const first = await create({ profile: webvh('dienst.example'), updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: '2026-11-19T00:00:00Z' })
  const did = first[0].state.id
  const base = Date.parse('2026-11-20T00:05:00Z')
  // the head's versionTime in each spelling; the proof's `created` is a whole second, which the proof suite asks for
  for (const [time, ceilMs] of [['2026-11-20T00:05:00Z', 0], ['2026-11-20T00:05:00.123Z', 123], ['2026-11-20T00:05:00.1230Z', 123], ['2026-11-20T00:05:00.1000Z', 100], ['2026-11-20T00:05:00.1231Z', 124], ['2026-11-20T00:05:00.0001Z', 1], ['2026-11-20T00:05:00.000Z', 0], ['2026-11-20T00:05:00.9999Z', 1000]]) {
    const log = await append(first, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [await keyHash(multikey(u2.pubRaw))] }, state: first[0].state, signer: signerOf(u1), time, created: '2026-11-20T00:00:00Z' })
    const want = base + ceilMs - 300_000
    const at = await verifyService(did, toJsonl(log), new Date(want))
    assert.equal(at.ok, true, `${time}: ${at.reason}`)
    assert.equal(serviceOf(at.service).validFrom, want, time)
    const before = await verifyService(did, toJsonl(log), new Date(want - 1))
    assert.deepEqual([before.ok, before.ok || /in the future/.test(before.reason)], [false, true], time)
  }
})
