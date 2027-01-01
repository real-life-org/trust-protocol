// did-log: writing a did:webvh-format log through a signing capability and
// verifying it, under did:webvh, did:vh and did:scid:vh:1. The cases of the
// port-experimente test bench (tests/kennung-log.test.ts, without the
// service's verifier), and the library's own: broken input through every
// entrance, the postcondition of create and rotate (loginKeys) and of every
// writer (verify takes what it returns), the byte equality with
// the test bench's diSign, and inputs changed by the caller during a call.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { edFromSeed, diSign, anchorOfEd } from '../dist/crypto.js'
import { create, rotate, deactivate, verify, toJsonl, fromJsonl, keyHash, multikey, loginKeys, didDocument, vh, scidVh, webvh, webvhSyntax } from '../dist/did-log.js'
import { append, createUnchecked, assertLoginKeys, assertVerifies, MAX_DEPTH } from '../dist/did-log/log.js'
import { keyOf, signerOf, at, NOW, genesis, change } from './did-log-fixture.mjs'

const EXPECTED = JSON.parse(readFileSync(new URL('./did-log-scenarios.expected.json', import.meta.url), 'utf8'))
const fresh = () => edFromSeed(new Uint8Array(randomBytes(32)))
/** The members of `r` that `want` names. */
const pick = (r, want) => Object.fromEntries(Object.keys(want).map((k) => [k, r[k]]))
const committedTo = async (keys) => Promise.all(keys.map((k) => keyHash(multikey(k))))

// ── the cases of the test bench ─────────────────────────────────────────

test('write, change keys and deactivate under each name, with keys drawn at random; the log survives JSON Lines', async () => {
  for (const p of [webvh('example.com'), vh, scidVh]) {
    const [u0, u1, u2, a0, a1] = await Promise.all([fresh(), fresh(), fresh(), fresh(), fresh()])
    let log = await create({ profile: p, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
    log = await rotate(log, { profile: p, signer: signerOf(u1), next: [u2.pubRaw], authKey: a1.pubRaw, time: at(1) })
    log = await deactivate(log, { profile: p, signer: signerOf(u2), time: at(2) })
    const back = fromJsonl(toJsonl(log))
    const r = await verify(back, { profile: p, now: NOW })
    assert.deepEqual(r.ok && r.versions.map((v) => [v.versionNumber, v.deactivated]), [[1, false], [2, false], [3, false], [4, true]])
    assert.equal(r.ok && r.did, p.did.replace('{SCID}', log[0].parameters.scid))
  }
})

test('the same keys and time under three names give three SCIDs, each valid only under its own name', async () => {
  const ps = [webvh('example.com'), vh, scidVh]
  const logs = await Promise.all(ps.map(async (p) => (await genesis(p)).log))
  assert.equal(new Set(logs.map((l) => l[0].parameters.scid)).size, 3)
  for (const [i, log] of logs.entries()) for (const [j, p] of ps.entries()) assert.equal((await verify(log, { profile: p, now: NOW })).ok, i === j)
})

test('the caller can require the DID it asked for', async () => {
  const log = (await genesis(vh)).log
  const did = log[0].state.id
  assert.equal((await verify(log, { profile: vh, now: NOW, did })).ok, true)
  const want = { ok: false, reason: 'the log is not the log of this DID' }
  assert.deepEqual(pick(await verify(log, { profile: vh, now: NOW, did: did.slice(0, -1) + 'x' }), want), want)
})

test('updateKeys [] with new nextKeyHashes while pre-rotation is off: every later entry fails under did:vh (Authorized Keys)', async () => {
  for (const p of [vh, webvh('example.com')]) {
    const o1 = await genesis(p)
    const n2 = await keyOf('owner update 2')
    const st = o1.log[0].state
    const off = await append(o1.log, { parameters: { updateKeys: [multikey(o1.next.pubRaw)], nextKeyHashes: [] }, state: st, signer: signerOf(o1.next), time: at(1) })
    const empty = await append(off, { parameters: { updateKeys: [], nextKeyHashes: await committedTo([n2.pubRaw]) }, state: st, signer: signerOf(o1.next), time: at(2) })
    assert.equal((await verify(empty, { profile: p, now: NOW })).ok, true)
    const revived = await append(empty, { parameters: { updateKeys: [multikey(n2.pubRaw)], nextKeyHashes: [] }, state: st, signer: signerOf(n2), time: at(3) })
    const r = await verify(revived, { profile: p, now: NOW })
    // did:vh says so; did:webvh 1.0 has no such rule, and the entry verifies there under pre-rotation
    if (p === vh) assert.deepEqual(r, { ok: false, kind: 'invalid', at: 3, reason: 'no key is authorized after updateKeys [] while pre-rotation was off' })
    else assert.equal(r.ok, true)
  }
})

test('several update keys declared at once', async () => {
  const [u0, u0b, u1, u1b, u2, x, a0] = await Promise.all(['u0', 'u0b', 'u1', 'u1b', 'u2', 'x', 'a0'].map((l) => keyOf(`several ${l}`)))
  // no pre-rotation: two keys in the first entry, the second signs the next entry
  let log = await create({ profile: vh, updateKey: signerOf(u0), moreUpdateKeys: [u0b.pubRaw], next: [], authKey: a0.pubRaw, time: at(0) })
  assert.deepEqual(log[0].parameters.updateKeys, [multikey(u0.pubRaw), multikey(u0b.pubRaw)])
  log = await append(log, { parameters: {}, state: log[0].state, signer: signerOf(u0b), time: at(1) })
  assert.equal((await verify(log, { profile: vh, now: NOW })).ok, true)
  // pre-rotation: two keys committed, both declared, the second signs
  const pre = await create({ profile: vh, updateKey: signerOf(u0), next: [u1.pubRaw, u1b.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const st = pre[0].state
  const both = await append(pre, { parameters: { updateKeys: [multikey(u1.pubRaw), multikey(u1b.pubRaw)], nextKeyHashes: await committedTo([u2.pubRaw]) }, state: st, signer: signerOf(u1b), time: at(1) })
  assert.equal((await verify(both, { profile: vh, now: NOW })).ok, true)
  // one committed key and one that was not: rejected, whichever signs
  for (const signer of [u1, x]) {
    const mixed = await append(pre, { parameters: { updateKeys: [multikey(u1.pubRaw), multikey(x.pubRaw)], nextKeyHashes: await committedTo([u2.pubRaw]) }, state: st, signer: signerOf(signer), time: at(1) })
    const want = { ok: false, at: 1, reason: 'an update key was not committed to by the previous entry' }
    assert.deepEqual(pick(await verify(mixed, { profile: vh, now: NOW }), want), want)
  }
})

test('did:webvh: state.id is parsed by the method-specific-id ABNF; an empty host is rejected', async () => {
  const empty = { ...webvh(''), did: 'did:webvh:{SCID}:' }
  const log = (await genesis(empty, 'owner', createUnchecked)).log
  assert.deepEqual(await verify(log, { profile: empty, now: NOW }), { ok: false, kind: 'invalid', at: 0, reason: 'state.id is not a did:webvh DID: the domain is not a dotted name' })
  for (const [host, ok] of [['example.com', true], ['example.com%3A8443:dids:alice', true], ['localhost', false], ['example.com%3A0', false], ['example.com%3A65536', false], ['ex%3Aample.com', false], ['1.2.3.4', false], ['example..com', false], ['example.com:..', false], ['example.com:%2e%2e', false], ['example.com:a%2Fb', false], ['example.com:%zz', false], ['-example.com', false], ['exa%20mple.com', false], ['example.com%20', false], ['ex%2Fample.com', false], ['ex%00ample.com', false]]) {
    const p = webvh(host)
    assert.equal((await verify((await genesis(p, 'owner', createUnchecked)).log, { profile: p, now: NOW })).ok, ok, host)
  }
})

test('versionTime: fractional seconds under did:webvh, whole seconds under did:vh', async () => {
  for (const [p, ok] of [[webvh('example.com'), true], [vh, false]]) {
    const [u0, u1, a0] = await Promise.all(['u0', 'u1', 'a0'].map((l) => keyOf(`time ${l}`)))
    let log = await createUnchecked({ profile: p, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0).replace('Z', '.500Z') })
    assert.equal((await verify(log, { profile: p, now: NOW })).ok, ok)
    // strictly later, to the fraction
    log = await createUnchecked({ profile: p, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0).replace('Z', '.5Z') })
    const st = log[0].state
    const later = await append(log, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [] }, state: st, signer: signerOf(u1), time: at(0).replace('Z', '.5000001Z'), created: at(1) })
    const same = await append(log, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [] }, state: st, signer: signerOf(u1), time: at(0).replace('Z', '.50Z'), created: at(1) })
    assert.equal((await verify(later, { profile: p, now: NOW })).ok, ok)
    assert.equal((await verify(same, { profile: p, now: NOW })).ok, false)
  }
})

test('a well-formed log with an unknown version or a feature not built is unsupported, not invalid', async () => {
  const o1 = await genesis(vh)
  const st = o1.log[0].state
  const n2 = await keyOf('owner update 2')
  const committed = { updateKeys: [multikey(o1.next.pubRaw)], nextKeyHashes: await committedTo([n2.pubRaw]) }
  const next = (parameters) => append(o1.log, { parameters: { ...committed, ...parameters }, state: st, signer: signerOf(o1.next), time: at(1) })
  const kind = async (log, p = vh) => { const r = await verify(log, { profile: p, now: NOW }); return r.ok ? 'ok' : `${r.kind}: ${r.reason}` }
  assert.equal(await kind(await next({ method: 'did:vh:1.1' })), 'unsupported: method did:vh:1.1 is not supported')
  assert.equal(await kind(await next({ method: 'did:vh:99.0' })), 'unsupported: method did:vh:99.0 is not supported')
  assert.equal(await kind(await next({ method: 'did:vh:0.9' })), 'invalid: method changes to a lower version')
  assert.equal(await kind(await next({ method: 'did:vh:01.0' })), 'invalid: method is not of the form did:vh:<major>.<minor>')
  assert.equal(await kind(await next({ method: 'did:webvh:1.0' })), 'invalid: method is not of the form did:vh:<major>.<minor>')
  assert.equal(await kind(await next({ witness: { threshold: 1, witnesses: [{ id: 'did:key:' + multikey(n2.pubRaw) }] } })), 'unsupported: witnesses are not supported here')
  assert.equal(await kind(await next({ witness: {} })), 'ok')
  // a non-empty but malformed witness configuration is invalid; only a well-formed one is unsupported
  const wid = 'did:key:' + multikey(n2.pubRaw), wid2 = 'did:key:' + multikey(o1.auth.pubRaw)
  for (const bad of [{ witnesses: [{ id: wid }] }, { threshold: 0, witnesses: [{ id: wid }] }, { threshold: 1.5, witnesses: [{ id: wid }] }, { threshold: '1', witnesses: [{ id: wid }] }, { threshold: 2, witnesses: [{ id: wid }] },
    { threshold: 1, witnesses: [{ id: wid }, { id: wid }] }, { threshold: 2, witnesses: [{ id: wid }, { id: wid }] }, { threshold: 1, witnesses: [] }, { threshold: 1 }, { threshold: 1, witnesses: [{}] }, { threshold: 1, witnesses: [{ id: 'did:web:example.com' }] }, { threshold: 1, witnesses: ['x'] }]) {
    assert.match(await kind(await next({ witness: bad })), /^invalid: (witness|a witness)/, JSON.stringify(bad))
  }
  assert.equal(await kind(await next({ witness: { threshold: 2, witnesses: [{ id: wid }, { id: wid2 }] } })), 'unsupported: witnesses are not supported here')
  assert.equal(await kind(await next({ witness: [] })), 'invalid: witness is not an object')
  assert.equal(await kind(await next({ watchers: ['https://watcher.example'] })), 'unsupported: watchers are not supported here')
  assert.equal(await kind(await next({ watchers: ['not a URL'] })), 'invalid: watchers is not a list of http(s) URLs')
  assert.equal(await kind(await next({ watchers: [] })), 'ok')
  // a first entry with an unknown version
  const u0 = await keyOf('owner update 0')
  const v99 = await createUnchecked({ profile: { ...vh, method: 'did:vh:99.0' }, updateKey: signerOf(u0), next: [o1.next.pubRaw], authKey: o1.auth.pubRaw, time: at(0) })
  assert.equal(await kind(v99), 'unsupported: method did:vh:99.0 is not supported')
  // a tampered entry that also carries a feature not built is invalid
  const bad = structuredClone(await next({ watchers: ['https://watcher.example'] })); bad[1].state.id += 'x'
  assert.match(await kind(bad), /^invalid: /)
  // did:webvh: portable true in the first entry is taken (test/did-resolve.test.mjs has the move); in a later entry it is invalid
  const w = webvh('example.com')
  const wo = await genesis(w)
  const portable = await createUnchecked({ profile: w, updateKey: signerOf(u0), next: [wo.next.pubRaw], authKey: wo.auth.pubRaw, time: at(0), extraParameters: { portable: true } })
  assert.equal((await verify(portable, { profile: w, now: NOW })).ok, true)
  const later = await append(wo.log, { parameters: { updateKeys: [multikey(wo.next.pubRaw)], nextKeyHashes: [], portable: true }, state: wo.log[0].state, signer: signerOf(wo.next), time: at(1) })
  assert.equal(await kind(later, w), 'invalid: portable true in a later entry')
})

test('did:webvh host: a percent-encoded ASCII character no host has is invalid; only a non-ASCII name is unsupported', async () => {
  const kind = async (host) => {
    const p = webvh(host)
    const r = await verify((await genesis(p, 'owner', createUnchecked)).log, { profile: p, now: NOW })
    return r.ok ? 'ok' : r.kind
  }
  for (const h of ['exa%20mple.com', 'example.com%20', 'ex%7Fample.com', 'ex%00ample.com', 'ex%2Fample.com', 'ex%20%C3%BCmple.com']) assert.equal(await kind(h), 'invalid', h)
  for (const h of ['b%C3%BCcher.example', 'xn--bcher-kva.example']) assert.equal(await kind(h), h.startsWith('xn') ? 'ok' : 'unsupported', h)
})

test('did:webvh: the future limit compares to the fraction (now plus tolerance ends at .250)', async () => {
  const p = webvh('example.com')
  const [u0, a0] = await Promise.all([keyOf('fut u0'), keyOf('fut a0')])
  const now = new Date('2026-11-20T00:00:00.250Z'), tol = 300
  const edge = (frac) => createUnchecked({ profile: p, updateKey: signerOf(u0), next: [], authKey: a0.pubRaw, time: `2026-11-20T00:05:00${frac}Z` })
  for (const [frac, ok] of [['', true], ['.2', true], ['.250', true], ['.2500000001', false], ['.900', false]]) {
    assert.equal((await verify(await edge(frac), { profile: p, now, toleranceSec: tol })).ok, ok, frac)
  }
})

test('a key change keeps every other member of the DID document, and refuses a shape it cannot continue', async () => {
  const [u0, u1, u2, u3, a0, a1, a2] = await Promise.all([fresh(), fresh(), fresh(), fresh(), fresh(), fresh(), fresh()])
  const p = webvh('example.com')
  const first = await create({ profile: p, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const head = first[0]
  const did = head.state.id
  const extra = {
    service: [{ id: `${did}#hub`, type: 'LinkedDomains', serviceEndpoint: 'https://example.com/hub' }],
    alsoKnownAs: ['https://example.com/alice'],
  }
  // A document with a service endpoint, written under pre-rotation.
  const params = { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: [await keyHash(multikey(u2.pubRaw))] }
  let log = await append(first, { parameters: params, state: { ...head.state, ...extra }, signer: signerOf(u1), time: at(1) })
  assert.equal((await verify(log, { profile: p, now: NOW })).ok, true)
  log = await rotate(log, { profile: p, signer: signerOf(u2), next: [u3.pubRaw], authKey: a1.pubRaw, time: at(2) })
  const state = log[log.length - 1].state
  assert.deepEqual(state.service, extra.service)
  assert.deepEqual(state.alsoKnownAs, extra.alsoKnownAs)
  assert.deepEqual(state.authentication, head.state.authentication)
  assert.equal(state.verificationMethod[0].publicKeyMultibase, multikey(a1.pubRaw))
  assert.equal((await verify(log, { profile: p, now: NOW })).ok, true)

  // Two verification methods: which one is replaced is unclear, so it is refused.
  const vm = head.state.verificationMethod[0]
  const two = { ...head.state, verificationMethod: [vm, { ...vm, id: `${did}#key-2` }] }
  const odd = await append(first, { parameters: params, state: two, signer: signerOf(u1), time: at(1) })
  await assert.rejects(rotate(odd, { profile: p, signer: signerOf(u2), next: [u3.pubRaw], authKey: a2.pubRaw, time: at(2) }), /verification method/)
  // Without a new authentication key the document is carried over as it is.
  assert.deepEqual((await rotate(odd, { profile: p, signer: signerOf(u2), next: [u3.pubRaw], time: at(2) })).at(-1).state, two)
})

test('JSON Lines: exactly one trailing newline is allowed, every other line holds a JSON value', async () => {
  const [u0, a0] = await Promise.all([fresh(), fresh()])
  const log = await create({ profile: webvh('example.com'), updateKey: signerOf(u0), next: [], authKey: a0.pubRaw, time: at(0) })
  const two = await append(log, { parameters: {}, state: log[0].state, signer: signerOf(u0), time: at(1) })
  const [l1, l2] = toJsonl(two).split('\n')
  assert.deepEqual(fromJsonl(`${l1}\n${l2}\n`), two)
  assert.deepEqual(fromJsonl(`${l1}\n${l2}`), two)
  for (const bad of [`\n${l1}\n${l2}\n`, `${l1}\n\n${l2}\n`, `${l1}\n${l2}\n\n`, `${l1}\n   \n${l2}\n`, `${l1}\n${l2}\n  `, '', '\n']) {
    assert.equal(fromJsonl(bad), null)
  }
})

// ── the library's own ───────────────────────────────────────────────────

test('broken input through verify and fromJsonl ends in a result, never a throw (no input makes them throw)', async () => {
  const good = (await genesis(vh)).log
  const circular = []; circular.push(circular)
  const throwing = { toJSON () { throw new Error('boom') } }
  const proxy = new Proxy([], { get () { throw new Error('trap') } })
  const deep = []; let d = deep; for (let i = 0; i < 20_000; i++) { const n = []; d.push(n); d = n }
  const entry = (patch) => [{ ...structuredClone(good[0]), ...patch }]
  const inputs = [
    undefined, null, 0, -1, NaN, '', 'x', true, Symbol('s'), () => 1, 10n, {}, [], [null], [1], ['x'], [[]], [{}],
    circular, throwing, [throwing], proxy, deep, [new Date(0)], [new Map()], new Uint8Array(3),
    entry({ parameters: [] }), entry({ parameters: null }), entry({ parameters: { method: 5 } }), entry({ parameters: { ...good[0].parameters, updateKeys: [5] } }),
    entry({ parameters: { ...good[0].parameters, updateKeys: 'z6Mk' } }), entry({ parameters: { ...good[0].parameters, nextKeyHashes: [null] } }),
    entry({ parameters: { ...good[0].parameters, scid: 5 } }), entry({ parameters: { ...good[0].parameters, witness: { witnesses: [{ id: 5 }], threshold: 1 } } }),
    entry({ parameters: { ...good[0].parameters, watchers: [5] } }), entry({ parameters: { ...good[0].parameters, ttl: 1e400 } }),
    entry({ state: null }), entry({ state: [] }), entry({ state: { id: 5 } }), entry({ versionId: 5 }), entry({ versionId: '1-' }), entry({ versionTime: 5 }),
    entry({ versionTime: '9999-99-99T99:99:99Z' }), entry({ proof: null }), entry({ proof: [null] }), entry({ proof: [{}] }), entry({ proof: [{ ...good[0].proof[0], verificationMethod: 5 }] }),
    entry({ proof: [{ ...good[0].proof[0], proofValue: 5 }] }), entry({ proof: [{ ...good[0].proof[0], proofValue: 'z' }] }), entry({ proof: [{ ...good[0].proof[0], created: 5 }] }),
    [...good, ...good], [good[0], null], [good[0], { ...good[0], parameters: { scid: 1 } }],
  ]
  for (const p of [vh, webvh('example.com'), scidVh]) {
    for (const [i, x] of inputs.entries()) {
      const r = await verify(x, { profile: p, now: NOW })
      assert.equal(r.ok, false, `input ${i}`)
      assert.ok(r.kind === 'invalid' || r.kind === 'unsupported', `input ${i}`)
    }
  }
  // far deeper than any rule allows: still a result
  for (const n of [3000, 100_000]) {
    let st = {}; const top = st; for (let i = 0; i < n; i++) { st.x = {}; st = st.x }
    assert.equal((await verify(entry({ state: top }), { profile: vh, now: NOW })).ok, false, `depth ${n}`)
  }
  for (const [i, x] of [undefined, null, 5, {}, [], Symbol('s'), 10n, throwing, proxy, new Uint8Array(3), '', '\n', '\n\n', '{', '{}\n{', '\u0000', 'x'.repeat(100_000), '['.repeat(20_000)].entries()) {
    assert.doesNotThrow(() => fromJsonl(x), `input ${i}`)
    assert.equal(fromJsonl(x), null, `input ${i}`)
  }
})

test('postcondition: create and rotate write no document the login cannot read as exactly the new key', async () => {
  const [u0, u1, u2, a0] = await Promise.all([keyOf('post u0'), keyOf('post u1'), keyOf('post u2'), keyOf('post a0')])
  let signed = 0
  const counting = (kp) => { const s = signerOf(kp); return { publicKey: s.publicKey, sign: (b) => { signed++; return s.sign(b) } } }
  // a DID with a path: the method id <did>/x#key-1 is not one the login can use
  const withPath = { ...vh, did: 'did:vh:{SCID}/x' }
  await assert.rejects(create({ profile: withPath, updateKey: counting(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }), /create: the login cannot use the resulting document/)
  assert.equal(signed, 0, 'create signed nothing')
  // rotate without a new authentication key, on a head document the login cannot use:
  // an authorized key wrote a document whose method is a JWK, not a Multikey
  const first = await create({ profile: vh, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const did = first[0].state.id
  const jwk = { ...first[0].state, verificationMethod: [{ id: `${did}#key-1`, type: 'JsonWebKey', controller: did, publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'AA' } }] }
  const log = await append(first, { parameters: { updateKeys: [multikey(u1.pubRaw)], nextKeyHashes: await committedTo([u2.pubRaw]) }, state: jwk, signer: signerOf(u1), time: at(1) })
  assert.equal((await verify(log, { profile: vh, now: NOW })).ok, true)
  assert.deepEqual(loginKeys(jwk), [])
  await assert.rejects(rotate(log, { profile: vh, signer: counting(u2), next: [], time: at(2) }), /rotate: the login cannot use the resulting document/)
  assert.equal(signed, 0, 'rotate signed nothing')
  // deactivate does not ask for a login key: a deactivated identifier logs no one in
  const off = await deactivate(log, { profile: vh, signer: signerOf(u2), time: at(2) })
  const r = await verify(off, { profile: vh, now: NOW })
  assert.equal(r.ok && r.head.deactivated, true)
})

test('signing through the capability gives the template\'s bytes: diSignWith equals diSign, and the pinned log is reproduced', async () => {
  const o1 = await genesis(vh)
  const o2 = await change(o1, 'owner', 1, 1)
  const log = await deactivate(o2.log, { profile: vh, signer: signerOf(o2.next), time: at(2) })
  assert.equal(toJsonl(log), EXPECTED['a did:vh log as the template writes it: genesis, key change, pre-rotation off, deactivation'])
  // the same entry body signed with the private key (diSign) and through the capability
  const { proof: _p, ...body } = log[1]
  const viaKey = await diSign({ anchor: anchorOfEd(o1.next.pubRaw), ed: { priv: o1.next.priv } }, body, body.versionTime)
  assert.deepEqual(log[1].proof[0], viaKey.proof)
})

test('key bytes changed by the caller while a call waits: the written log stays valid', async () => {
  for (const wrap of [(b) => new Uint8Array(b), (b) => Buffer.from(b)]) {
    const [u0, u1, u2, a0, a1] = await Promise.all(['u0', 'u1', 'u2', 'a0', 'a1'].map((l) => keyOf(`mut ${l}`)))
    const s0 = { publicKey: wrap(u0.pubRaw), sign: signerOf(u0).sign }
    const next1 = wrap(u1.pubRaw), auth0 = wrap(a0.pubRaw)
    const pending = create({ profile: vh, updateKey: s0, next: [next1], authKey: auth0, time: at(0) })
    s0.publicKey.fill(0); next1.fill(0); auth0.fill(0)
    let log = await pending
    assert.equal((await verify(log, { profile: vh, now: NOW })).ok, true, 'create')
    assert.equal(log[0].parameters.updateKeys[0], multikey(u0.pubRaw))
    assert.equal(loginKeys(log[0].state)[0].id.endsWith('#key-1'), true)
    assert.equal(multikey(loginKeys(log[0].state)[0].raw), multikey(a0.pubRaw))

    const s1 = { publicKey: wrap(u1.pubRaw), sign: signerOf(u1).sign }
    const next2 = wrap(u2.pubRaw), auth1 = wrap(a1.pubRaw)
    const rotating = rotate(log, { profile: vh, signer: s1, next: [next2], authKey: auth1, time: at(1) })
    s1.publicKey.fill(0); next2.fill(0); auth1.fill(0)
    log = await rotating
    assert.equal((await verify(log, { profile: vh, now: NOW })).ok, true, 'rotate')
    assert.equal(multikey(loginKeys(log[1].state)[0].raw), multikey(a1.pubRaw))

    const s2 = { publicKey: wrap(u2.pubRaw), sign: signerOf(u2).sign }
    const ending = deactivate(log, { profile: vh, signer: s2, time: at(2) })
    s2.publicKey.fill(0)
    log = await ending
    const r = await verify(log, { profile: vh, now: NOW })
    assert.equal(r.ok && r.head.deactivated, true, 'deactivate')
  }
})

test('didDocument and loginKeys agree on the document create writes', async () => {
  const a0 = await keyOf('doc a0')
  const doc = didDocument('did:vh:abc', a0.pubRaw)
  assert.deepEqual(loginKeys(doc).map((k) => [k.id, k.fragment, multikey(k.raw)]), [['did:vh:abc#key-1', 'key-1', multikey(a0.pubRaw)]])
})

// ── the writers' postcondition: what they return, verify takes ──────────

/** A rejection with a plain Error (no TypeError) whose message matches `re`. */
const plain = (re) => (e) => e?.constructor === Error && re.test(e.message)

test('writers: a result verify refuses is never returned (create, rotate, deactivate)', async () => {
  const [u0, u1, u2, x, a0, a1] = await Promise.all(['u0', 'u1', 'u2', 'x', 'a0', 'a1'].map((l) => keyOf(`writer ${l}`)))
  // create: the publicKey is not the signer's key
  const lying = { publicKey: u0.pubRaw, sign: signerOf(x).sign }
  await assert.rejects(create({ profile: vh, updateKey: lying, next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }),
    plain(/^create: the written log does not verify: invalid at entry 1: signature does not verify$/))
  const log = await create({ profile: vh, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  // rotate: a signer the head did not commit to
  await assert.rejects(rotate(log, { profile: vh, signer: signerOf(x), next: [u2.pubRaw], authKey: a1.pubRaw, time: at(1) }),
    plain(/^rotate: the written log does not verify: invalid at entry 2: an update key was not committed to by the previous entry$/))
  // rotate: a time not later than the head's
  await assert.rejects(rotate(log, { profile: vh, signer: signerOf(u1), next: [u2.pubRaw], time: at(0) }),
    plain(/^rotate: the written log does not verify: invalid at entry 2: versionTime is not later than the previous entry's$/))
  // a day earlier: with `now` at the new entry's time, the head lies ahead of it
  await assert.rejects(rotate(log, { profile: vh, signer: signerOf(u1), next: [u2.pubRaw], time: at(-1) }),
    plain(/^rotate: the written log does not verify: invalid at entry 1: versionTime is in the future$/))
  // a deactivated log: neither rotate nor deactivate continues it
  const off = await deactivate(log, { profile: vh, signer: signerOf(u1), time: at(1) })
  assert.equal(off.length, 3)
  await assert.rejects(rotate(off, { profile: vh, signer: signerOf(u1), next: [], time: at(3) }),
    plain(/^rotate: the written log does not verify: invalid at entry 4: entry after deactivation$/))
  await assert.rejects(deactivate(off, { profile: vh, signer: signerOf(u1), time: at(3) }),
    plain(/^deactivate: the written log does not verify: invalid at entry 4: entry after deactivation$/))
  // deactivate under pre-rotation with a signer the head did not commit to: nothing, not the first of the two entries
  await assert.rejects(deactivate(log, { profile: vh, signer: signerOf(x), time: at(1) }),
    plain(/^deactivate: the written log does not verify: invalid at entry 2: an update key was not committed to by the previous entry$/))
  // the same under another profile than the log's: refused before anything is written
  await assert.rejects(rotate(log, { profile: scidVh, signer: signerOf(u1), next: [], time: at(1) }), plain(/^rotate: the log to continue does not verify: invalid at entry 1: state.id is not the DID$/))
})

test('writers: a changed, empty or broken log to continue ends in a plain Error, never a log', async () => {
  const [u0, u1, a0] = await Promise.all(['u0', 'u1', 'a0'].map((l) => keyOf(`cont ${l}`)))
  const log = await create({ profile: vh, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) })
  const changed = structuredClone(log); changed[0].state.alsoKnownAs = ['https://example.com/x']
  for (const input of [changed, [], null, undefined, 'x', [null], [{}], { length: 1 }]) {
    await assert.rejects(rotate(input, { profile: vh, signer: signerOf(u1), next: [], time: at(1) }), plain(/^rotate: the log to continue does not verify: invalid at entry 1: /))
    await assert.rejects(deactivate(input, { profile: vh, signer: signerOf(u1), time: at(1) }), plain(/^deactivate: the log to continue does not verify: invalid at entry 1: /))
  }
})

test('writers: every public key of the input is 32 bytes, else a plain Error before anything is signed', async () => {
  const [u0, u1, a0] = await Promise.all(['u0', 'u1', 'a0'].map((l) => keyOf(`len ${l}`)))
  let signed = 0
  const s = (pub, kp = u0) => ({ publicKey: pub, sign: (b) => { signed++; return signerOf(kp).sign(b) } })
  const short = u0.pubRaw.subarray(0, 31), long = new Uint8Array(33)
  const base = { profile: vh, updateKey: s(u0.pubRaw), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }
  for (const [patch, re] of [
    [{ updateKey: s(short) }, /^create: the signer's publicKey is not a 32-byte Ed25519 public key$/],
    [{ updateKey: s([...u0.pubRaw]) }, /^create: the signer's publicKey is not a 32-byte Ed25519 public key$/],
    [{ updateKey: { publicKey: u0.pubRaw } }, /^create: the signer has no sign function$/],
    [{ next: [long] }, /^create: next\[0\] is not a 32-byte Ed25519 public key$/],
    [{ next: u1.pubRaw }, /^create: next is not a list of public keys$/],
    [{ next: 32 }, /^create: next is not a list of public keys$/],
    [{ moreUpdateKeys: [short] }, /^create: moreUpdateKeys\[0\] is not a 32-byte Ed25519 public key$/],
    [{ authKey: short }, /^create: authKey is not a 32-byte Ed25519 public key$/],
    [{ authKey: 32 }, /^create: authKey is not a 32-byte Ed25519 public key$/],
  ]) await assert.rejects(create({ ...base, ...patch }), plain(re), JSON.stringify(Object.keys(patch)))
  const log = await create({ ...base, updateKey: signerOf(u0) })
  for (const [patch, re] of [
    [{ signer: s(long, u1) }, /^rotate: the signer's publicKey is not a 32-byte Ed25519 public key$/],
    [{ next: [short] }, /^rotate: next\[0\] is not a 32-byte Ed25519 public key$/],
    [{ authKey: long }, /^rotate: authKey is not a 32-byte Ed25519 public key$/],
  ]) await assert.rejects(rotate(log, { profile: vh, signer: s(u1.pubRaw, u1), next: [], time: at(1), ...patch }), plain(re))
  await assert.rejects(deactivate(log, { profile: vh, signer: s(short, u1), time: at(1) }), plain(/^deactivate: the signer's publicKey is not a 32-byte Ed25519 public key$/))
  assert.equal(signed, 0)
})

test('writers: a versionTime with more than three fractional digits writes no log (proof.created takes at most three, diVerify)', async () => {
  const p = webvh('example.com')
  const [u0, a0] = await Promise.all([keyOf('fut u0'), keyOf('fut a0')])
  const o = (frac) => ({ profile: p, updateKey: signerOf(u0), next: [], authKey: a0.pubRaw, time: `2026-11-20T00:05:00${frac}Z` })
  assert.equal((await create(o('.250'))).length, 1)
  await assert.rejects(create(o('.2500000001')), plain(/^create: the written log does not verify: invalid at entry 1: signature does not verify$/))
  // what the template's future-limit case '.2500000001' refuses for: the proof, not the limit
  const r = await verify(await createUnchecked(o('.2500000001')), { profile: p, now: new Date('2027-01-01T00:00:00Z') })
  assert.equal(r.ok === false && r.reason, 'signature does not verify')
})

// ── the caller's objects are read once; the checks that hold the writers' promise ──

test('assertLoginKeys: the expected key bytes decide, not only the number of keys', async () => {
  const [a, b] = await Promise.all([keyOf('alk a'), keyOf('alk b')])
  const doc = didDocument('did:vh:abc', a.pubRaw)
  assertLoginKeys('t', doc, a.pubRaw)
  assert.throws(() => assertLoginKeys('t', doc, b.pubRaw), plain(/^t: the login cannot use the resulting document/))
  assertLoginKeys('t', doc, loginKeys(doc))
  assert.throws(() => assertLoginKeys('t', doc, [{ ...loginKeys(doc)[0], raw: b.pubRaw }]), plain(/^t: the login cannot use the resulting document/))
})

test('assertVerifies: the expected DID decides', async () => {
  const log = (await genesis(vh)).log
  const did = log[0].state.id
  await assertVerifies('t', log, vh, did)
  await assert.rejects(assertVerifies('t', log, vh, did.slice(0, -1) + 'x'), plain(/^t: the written log does not verify: invalid at entry 1: the log is not the log of this DID$/))
})

test('deactivate under pre-rotation: a valid first and a wrong second signature return nothing', async () => {
  const o1 = await genesis(vh)
  const x = await keyOf('second x')
  const good = signerOf(o1.next), wrong = signerOf(x)
  let calls = 0
  const flaky = { publicKey: o1.next.pubRaw, sign: (b) => (++calls === 1 ? good : wrong).sign(b) }
  await assert.rejects(deactivate(o1.log, { profile: vh, signer: flaky, time: at(1) }),
    plain(/^deactivate: the written log does not verify: invalid at entry 3: signature does not verify$/))
  assert.equal(calls, 2)
})

test('deactivate: the second entry is exactly one second after time, the fraction kept', async () => {
  const p = webvh('example.com')
  const o1 = await genesis(p)
  const off = await deactivate(o1.log, { profile: p, signer: signerOf(o1.next), time: '2026-11-02T10:00:00.750Z' })
  assert.deepEqual(off.slice(1).map((e) => e.versionTime), ['2026-11-02T10:00:00.750Z', '2026-11-02T10:00:01.750Z'])
  assert.equal((await verify(off, { profile: p, now: NOW })).ok, true)
})

test('create: extraParameters is not an option of create', async () => {
  const [u0, a0] = await Promise.all([keyOf('ex u0'), keyOf('ex a0')])
  await assert.rejects(create({ profile: vh, updateKey: signerOf(u0), next: [], authKey: a0.pubRaw, time: at(0), extraParameters: { ttl: 60 } }),
    plain(/^create: extraParameters is not an option of create$/))
})

test('a signer that fails, with anything, ends every writer in an Error with the failure as its cause', async () => {
  const o1 = await genesis(vh)
  const offline = (kp) => ({ publicKey: kp.pubRaw, sign: () => Promise.reject('offline') })
  const throwing = (kp) => ({ publicKey: kp.pubRaw, sign: () => { throw 42 } })
  const short = (kp) => ({ publicKey: kp.pubRaw, sign: async () => new Uint8Array(63) })
  const [u0, a0] = await Promise.all([keyOf('fail u0'), keyOf('fail a0')])
  for (const [make, cause] of [[offline, 'offline'], [throwing, 42], [short, undefined]]) {
    const isFailure = (who) => (e) => e?.constructor === Error && e.message === `${who}: the signer failed` && (cause === undefined || e.cause === cause)
    await assert.rejects(create({ profile: vh, updateKey: make(u0), next: [], authKey: a0.pubRaw, time: at(0) }), isFailure('create'))
    await assert.rejects(rotate(o1.log, { profile: vh, signer: make(o1.next), next: [], time: at(1) }), isFailure('rotate'))
    await assert.rejects(deactivate(o1.log, { profile: vh, signer: make(o1.next), time: at(1) }), isFailure('deactivate'))
  }
})

test('writers: time, profile and sign changed by the caller after the call begins change nothing', async () => {
  const [u0, u1, u2, a0, a1] = await Promise.all(['u0', 'u1', 'u2', 'a0', 'a1'].map((l) => keyOf(`late ${l}`)))
  const x = await keyOf('late x')
  const spoil = (o) => {
    o.time = at(9)
    Object.assign(o.profile, { did: 'did:other:{SCID}', method: 'did:other:2.0', family: 'webvh', syntax: () => { throw new Error('late') } })
    o.profile.parameters.length = 0
    const s = o.updateKey ?? o.signer
    s.sign = signerOf(x).sign
    s.publicKey = x.pubRaw
  }
  const fresh = () => ({ ...vh, parameters: [...vh.parameters] })
  const c0 = { profile: fresh(), updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }
  const want0 = toJsonl(await create({ ...c0, profile: fresh(), updateKey: signerOf(u0) }))
  const pc = create(c0); spoil(c0)
  const log = await pc
  assert.equal(toJsonl(log), want0, 'create')
  const r0 = { profile: fresh(), signer: signerOf(u1), next: [u2.pubRaw], authKey: a1.pubRaw, time: at(1) }
  const want1 = toJsonl(await rotate(log, { ...r0, profile: fresh(), signer: signerOf(u1) }))
  const pr = rotate(log, r0); spoil(r0)
  const log1 = await pr
  assert.equal(toJsonl(log1), want1, 'rotate')
  const d0 = { profile: fresh(), signer: signerOf(u2), time: at(2) }
  const want2 = toJsonl(await deactivate(log1, { ...d0, profile: fresh(), signer: signerOf(u2) }))
  const pd = deactivate(log1, d0); spoil(d0)
  assert.equal(toJsonl(await pd), want2, 'deactivate')
  // a signer that changes the caller's options and profile while it signs
  const c1 = { profile: fresh(), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }
  c1.updateKey = { publicKey: u0.pubRaw, sign: (b) => { spoil({ ...c1, updateKey: {} }); return signerOf(u0).sign(b) } }
  assert.equal(toJsonl(await create(c1)), want0, 'create, changed while signing')
})

test('verify: profile, clock and DID changed by the caller during the check change nothing', async () => {
  const p = webvh('example.com')
  const log = (await change(await change(await genesis(p), 'owner', 1, 1), 'owner', 2, 2)).log
  const did = log[0].state.id
  const want = await verify(log, { profile: p, now: NOW, did })
  assert.equal(want.ok, true)
  const opts = { now: new Date(NOW), did, toleranceSec: 300 }
  opts.profile = { ...p, parameters: [...p.parameters], syntax: (id) => {
    Object.assign(opts.profile, { did: 'did:other:{SCID}', method: 'did:other:2.0', family: 'vh', syntax: () => { throw new Error('late') } })
    opts.profile.parameters.length = 0
    opts.did = 'did:other:x'; opts.now.setTime(0); opts.toleranceSec = -1
    return webvhSyntax(id)
  } }
  assert.deepEqual(await verify(log, opts), want)
})

test('a profile syntax check is asked once per id in a call; one that throws or answers nonsense makes the entry invalid', async () => {
  const p = webvh('example.com')
  const log = (await change(await change(await genesis(p), 'owner', 1, 1), 'owner', 2, 2)).log
  let n = 0
  const fickle = { ...p, syntax: () => (++n === 1 ? null : { kind: 'invalid', reason: 'changed its mind' }) }
  assert.equal((await verify(log, { profile: fickle, now: NOW })).ok, true)
  assert.equal(n, 1)
  // a writer asks it once for the log it continues and the log it returns
  n = 0
  const more = await rotate(log, { profile: fickle, signer: signerOf(await keyOf('owner update 3')), next: [], time: at(3) })
  assert.equal(more.length, 4)
  assert.equal(n, 1)
  for (const syntax of [() => { throw new Error('x') }, () => { throw 'x' }, () => 'x', () => ({ kind: 'bad', reason: 'r' }), () => ({ kind: 'invalid' }), () => undefined, () => false]) {
    assert.deepEqual(await verify(log, { profile: { ...p, syntax }, now: NOW }), { ok: false, kind: 'invalid', at: 0, reason: 'state.id: the syntax check of the profile failed' })
  }
})

test('a profile is read once and checked: without {SCID} the DID is not bound to the first entry', async () => {
  const o1 = await genesis(vh)
  const [u0, a0] = await Promise.all([keyOf('nos u0'), keyOf('nos a0')])
  const fixed = { ...vh, did: 'did:vh:alice' }
  const re = (who) => plain(new RegExp(`^${who}: profile.did has no \\{SCID\\}`))
  await assert.rejects(create({ profile: fixed, updateKey: signerOf(u0), next: [], authKey: a0.pubRaw, time: at(0) }), re('create'))
  await assert.rejects(rotate(o1.log, { profile: fixed, signer: signerOf(o1.next), next: [], time: at(1) }), re('rotate'))
  await assert.rejects(deactivate(o1.log, { profile: fixed, signer: signerOf(o1.next), time: at(1) }), re('deactivate'))
  await assert.rejects(verify(o1.log, { profile: fixed, now: NOW }), re('verify'))
  for (const [patch, what] of [[{ method: 'did:vh' }, 'profile.method'], [{ method: 5 }, 'profile.method'], [{ parameters: 'x' }, 'profile.parameters'], [{ parameters: [1] }, 'profile.parameters'], [{ family: 'web' }, 'profile.family'], [{ syntax: 5 }, 'profile.syntax']]) {
    await assert.rejects(verify(o1.log, { profile: { ...vh, ...patch }, now: NOW }), plain(new RegExp(`^verify: ${what.replace('.', '\\.')} `)), what)
  }
  await assert.rejects(verify(o1.log, { profile: null, now: NOW }), plain(/^verify: the profile is not an object$/))
})

test('verify: unusable options are the caller\'s error and throw; a log is never ok under them', async () => {
  const log = (await genesis(vh)).log
  for (const [opts, re] of [
    [{ now: new Date(NaN) }, /^verify: now is not a Date with a finite time$/],
    [{ now: null }, /^verify: now is not a Date with a finite time$/],
    [{ now: NOW.getTime() }, /^verify: now is not a Date with a finite time$/],
    [{ now: '2026-11-20T00:00:00Z' }, /^verify: now is not a Date with a finite time$/],
    [{ now: NOW, toleranceSec: NaN }, /^verify: toleranceSec is not a finite number from 0$/],
    [{ now: NOW, toleranceSec: -1 }, /^verify: toleranceSec is not a finite number from 0$/],
    [{ now: NOW, toleranceSec: Infinity }, /^verify: toleranceSec is not a finite number from 0$/],
    [{ now: NOW, toleranceSec: '300' }, /^verify: toleranceSec is not a finite number from 0$/],
    [{ now: NOW, did: 5 }, /^verify: did is not a string$/],
  ]) await assert.rejects(verify(log, { profile: vh, ...opts }), plain(re), JSON.stringify(opts))
  await assert.rejects(verify(log, null), plain(/^verify: the options are not an object$/))
  await assert.rejects(verify(log, { profile: vh, get now () { throw 'x' } }), plain(/^verify: the input cannot be read$/))
})

test('unsupported only once the rest holds: an IDNA host with an invalid path, an IDNA id that is not the DID', async () => {
  const scid = 'Q'.repeat(46)
  assert.deepEqual(webvhSyntax(`did:webvh:${scid}:b%C3%BCcher.example`), { kind: 'unsupported', reason: 'a domain that needs IDNA processing is not supported here' })
  assert.deepEqual(webvhSyntax(`did:webvh:${scid}:b%C3%BCcher.example:..`), { kind: 'invalid', reason: 'a path segment is not allowed' })
  assert.equal(webvhSyntax(`did:webvh:${scid}:-b%C3%BCcher.example`)?.kind, 'invalid')
  // a log under one IDNA host, verified under another: the id is not the DID, invalid
  const written = (await genesis(webvh('b%C3%BCcher.example'), 'owner', createUnchecked)).log
  assert.deepEqual(await verify(written, { profile: webvh('b%C3%BCcher.example'), now: NOW }), { ok: false, kind: 'unsupported', at: 0, reason: 'a domain that needs IDNA processing is not supported here' })
  assert.deepEqual(await verify(written, { profile: webvh('m%C3%BCller.example'), now: NOW }), { ok: false, kind: 'invalid', at: 0, reason: 'state.id is not the DID' })
})

test('an entry nests at most MAX_DEPTH levels: a signed log at the limit verifies, one level deeper is invalid by that rule', async () => {
  const h = await genesis(vh)
  /** `k` nested objects. */
  const nest = (k) => { let o = {}; for (let i = 1; i < k; i++) o = { x: o }; return o }
  // the entry is level 1, its state level 2, `extra` level 3
  const withDepth = (levels) => append(h.log, { parameters: { updateKeys: [multikey(h.next.pubRaw)], nextKeyHashes: [] }, state: { ...h.log[0].state, extra: nest(levels - 2) }, signer: signerOf(h.next), time: at(1) })
  const atLimit = await verify(await withDepth(MAX_DEPTH), { profile: vh, now: NOW })
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit))
  assert.deepEqual(await verify(await withDepth(MAX_DEPTH + 1), { profile: vh, now: NOW }), { ok: false, kind: 'invalid', at: 1, reason: `entry is nested deeper than ${MAX_DEPTH} levels` })
})

test('the future limit with a tolerance that is not whole milliseconds', async () => {
  const p = webvh('example.com')
  const [u, a] = await Promise.all([fresh(), fresh()])
  const log = await createUnchecked({ profile: p, updateKey: signerOf(u), next: [], authKey: a.pubRaw, time: '2026-11-20T00:00:00.090Z' })
  const now = new Date('2026-11-20T00:00:00Z')
  // 90 ms ahead: beyond 10.5 ms, within 90 ms
  assert.equal((await verify(log, { profile: p, now, toleranceSec: 0.0105 })).reason, 'versionTime is in the future')
  assert.equal((await verify(log, { profile: p, now, toleranceSec: 0.09 })).ok, true)
})

test('lists of the caller are read element by element into an array of the module: a subclass that keeps the copy changes nothing', async () => {
  let kept
  class Keeping extends Array { static get [Symbol.species] () { return function (n) { kept = new Array(n); return kept } } }
  const h = await genesis(vh)
  const [n2, a1] = await Promise.all([keyOf('owner update 2'), keyOf('owner auth 1')])
  const next = Keeping.from([n2.pubRaw])
  const pending = rotate(h.log, { profile: vh, signer: signerOf(h.next), next, authKey: a1.pubRaw, time: at(1) })
  next.length = 0
  if (kept) kept.length = 0
  const out = await pending
  assert.deepEqual(out[1].parameters.nextKeyHashes, await committedTo([n2.pubRaw]))
  const parameters = Keeping.from(vh.parameters)
  const r = verify(out, { profile: { ...vh, parameters }, now: NOW })
  parameters.length = 0
  if (kept) kept.length = 0
  assert.equal((await r).ok, true)
})

test('a profile\'s syntax check is called with the caller\'s profile as this', async () => {
  const h = await genesis(vh)
  const refusing = { ...vh, refuse: true, syntax (id) { return this.refuse ? { kind: 'invalid', reason: 'refused' } : null } }
  const r = await verify(h.log, { profile: refusing, now: NOW })
  assert.equal(r.ok, false)
  assert.match(r.reason, /refused/)
})

test('an input whose getter throws something that throws when looked at ends in the module\'s Error', async () => {
  const nasty = { get message () { throw 'inner' } } // eslint-disable-line no-throw-literal
  Object.setPrototypeOf(nasty, Error.prototype)
  const options = { get profile () { throw nasty }, now: NOW }
  await assert.rejects(verify([], options), (e) => e instanceof Error && e.message === 'verify: the input cannot be read' && e.cause === nasty)
})

test('did:webvh: with a label that needs IDNA, a label that is ASCII already still follows the host rules', async () => {
  const scid = 'Q'.repeat(46)
  const long = 'a'.repeat(64)
  assert.equal(webvhSyntax(`did:webvh:${scid}:b%C3%BCcher.${long}.example`).kind, 'invalid')
  assert.equal(webvhSyntax(`did:webvh:${scid}:b%C3%BCcher.${'a'.repeat(63)}.example`).kind, 'unsupported')
})

test('writers take public keys made in another realm', async () => {
  const { runInNewContext } = await import('node:vm')
  const foreign = (bytes) => runInNewContext('new Uint8Array(a)', { a: [...bytes] })
  const [u0, u1, a0] = await Promise.all([keyOf('realm update 0'), keyOf('realm update 1'), keyOf('realm auth 0')])
  const s = signerOf(u0)
  const log = await create({ profile: vh, updateKey: { publicKey: foreign(s.publicKey), sign: s.sign }, next: [foreign(u1.pubRaw)], authKey: foreign(a0.pubRaw), time: at(0) })
  assert.equal((await verify(log, { profile: vh, now: NOW })).ok, true)
})
