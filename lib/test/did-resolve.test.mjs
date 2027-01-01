// did-resolve: from a DID to its keys. Each method read, each way a DID or
// its log can be wrong, and `portable` in a did:webvh log: taken while the
// DID stays where it is, unsupported once it moves, still refused by the login.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { base58, fromBase58 } from '../dist/core.js'
import { anchorOfEd, mkOfX } from '../dist/crypto.js'
import { resolveDid, keyNamed } from '../dist/did-resolve.js'
import { verify, toJsonl, deactivate, rotate, keyHash, multikey, webvh, vh } from '../dist/did-log.js'
import { append, createUnchecked } from '../dist/did-log/log.js'
import { verifyService } from '../dist/login.js'
import { peer2Of, peer4Of, peer4Short, parsePeer } from '../dist/shared-connect.js'
import { keyOf, signerOf, at, NOW, genesis, change } from './did-log-fixture.mjs'

const te = new TextEncoder()
const hex = (b) => Buffer.from(b).toString('hex')
const opts = { now: NOW }
const ED = (await keyOf('resolve ed')).pubRaw
const ED2 = (await keyOf('resolve ed 2')).pubRaw
const X = new Uint8Array(32).fill(9)
const mkOf = (codec, raw) => 'z' + base58(Uint8Array.from([...codec, ...raw]))
/** What a result says, without the key bytes. */
const said = (r) => r.ok ? 'ok' : `${r.kind}: ${r.reason}`
/** A did:peer:4 over any document. */
async function peer4 (input) {
  const encoded = 'z' + base58(Uint8Array.from([0x80, 0x04, ...te.encode(JSON.stringify(input))]))
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(encoded)))
  return `did:peer:4z${base58(Uint8Array.from([0x12, 0x20, ...h]))}:${encoded}`
}

const HOST = 'example.com'
const P = webvh(HOST)
/** The first entry of a log whose parameters say `portable: true`, and who may sign the next. */
async function portableGenesis () {
  const [u0, u1, a0] = await Promise.all([keyOf('owner update 0'), keyOf('owner update 1'), keyOf('owner auth 0')])
  const log = await createUnchecked({ profile: P, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0), extraParameters: { portable: true } })
  return { profile: P, log, next: u1, auth: a0 }
}
/** `h` continued by its committed key with another document and parameters. */
async function continued (h, state, more = {}, day = 1) {
  const u2 = await keyOf(`owner update ${day + 1}`)
  const parameters = { updateKeys: [multikey(h.next.pubRaw)], nextKeyHashes: [await keyHash(multikey(u2.pubRaw))], ...more }
  return { ...h, log: await append(h.log, { parameters, state, signer: signerOf(h.next), time: at(day) }), next: u2 }
}
const moved = (state, host) => JSON.parse(JSON.stringify(state).replaceAll(`:${HOST}`, `:${host}`))

// ── did:key and did:peer ────────────────────────────────────────────────

test('did:key and did:peer:0: the one key, under both relationships, named by its multikey', async () => {
  const mk = multikey(ED)
  for (const [did, method] of [[`did:key:${mk}`, 'did:key'], [`did:peer:0${mk}`, 'did:peer']]) {
    const r = await resolveDid(did, opts)
    assert.equal(r.ok, true, did)
    assert.equal(r.method, method)
    for (const rel of ['authentication', 'assertionMethod']) {
      assert.deepEqual(r[rel].map((k) => [k.id, k.fragment, hex(k.raw)]), [[`${did}#${mk}`, mk, hex(ED)]])
      assert.equal(hex(keyNamed(r, `${did}#${mk}`, rel)), hex(ED))
    }
    assert.deepEqual([r.deactivated, r.versionId, r.versionTime], [false, null, null])
  }
})

test('did:peer:2 and did:peer:4: the keys each relationship lists, and only those', async () => {
  for (const make of [peer2Of, peer4Of]) {
    const both = await resolveDid(await make(ED, X), opts)
    assert.deepEqual(both.authentication.map((k) => hex(k.raw)), [hex(ED)])
    assert.deepEqual(both.assertionMethod.map((k) => hex(k.raw)), [hex(ED)])
    const login = await resolveDid(await make(ED, X, [], { assertion: false }), opts)
    assert.equal(login.ok, true)
    assert.equal(login.authentication.length, 1)
    assert.equal(login.assertionMethod.length, 0, 'a key for a login is no key for a credential')
  }
  // a DID the ceremony cannot use (two keys for a login, none to agree on) still resolves
  const two = `did:peer:2.V${multikey(ED)}.V${multikey(ED2)}`
  assert.equal(await parsePeer(two), null)
  const r = await resolveDid(two, opts)
  assert.deepEqual(r.authentication.map((k) => [k.fragment, hex(k.raw)]), [['key-1', hex(ED)], ['key-2', hex(ED2)]])
})

test('did:peer:4: the short form needs the long one, and a proof may name the key under either', async () => {
  const long = await peer4Of(ED, X), short = peer4Short(long), other = await peer4Of(ED2, X)
  assert.equal((await resolveDid(short, opts)).kind, 'needs-long-form')
  assert.equal((await resolveDid(short, { ...opts, longForms: [other] })).kind, 'needs-long-form')
  for (const r of [await resolveDid(long, opts), await resolveDid(short, { ...opts, longForms: [other, long] })]) {
    assert.equal(r.ok, true)
    assert.equal(r.assertionMethod[0].id, `${short}#key-1`)
    for (const did of [long, short]) assert.equal(hex(keyNamed(r, `${did}#key-1`, 'assertionMethod')), hex(ED))
    assert.equal(keyNamed(r, `${other}#key-1`, 'assertionMethod'), null)
  }
  // a whole document of somebody else under this hash, asked for directly and as a known long form
  const swapped = short + other.slice(peer4Short(other).length)
  assert.match(said(await resolveDid(swapped, opts)), /^invalid: the hash/)
  assert.match(said(await resolveDid(short, { ...opts, longForms: [swapped] })), /^invalid: the hash/)
})

test('did:peer:4: a key of another controller or another type is left out, whichever form names the DID itself', async () => {
  const own = { id: '#key-1', type: 'Multikey', publicKeyMultibase: multikey(ED) }
  const doc = (extra) => ({ verificationMethod: [own, { id: '#key-2', type: 'Multikey', publicKeyMultibase: multikey(ED2), ...extra }], assertionMethod: ['#key-1', '#key-2'] })
  const keys = async (extra) => (await resolveDid(await peer4(doc(extra)), opts)).assertionMethod.map((k) => k.fragment)
  assert.deepEqual(await keys({}), ['key-1', 'key-2'])
  for (const controller of ['did:example:someone-else', '', null, ['did:example:x'], '?']) assert.deepEqual(await keys({ controller }), ['key-1'], JSON.stringify(controller))
  assert.deepEqual(await keys({ type: 'JsonWebKey2020' }), ['key-1'])
  const embedded = await resolveDid(await peer4({ assertionMethod: [{ ...own, controller: 'did:example:someone-else' }] }), opts)
  assert.equal(embedded.assertionMethod.length, 0)
})

test('one id with two definitions is invalid, wherever they stand; the same one again, and references, are not', async () => {
  const A = { id: '#k', type: 'Multikey', publicKeyMultibase: multikey(ED) }, B = { ...A, publicKeyMultibase: multikey(ED2) }
  const members = ['verificationMethod', 'authentication', 'assertionMethod', 'keyAgreement', 'capabilityInvocation', 'capabilityDelegation']
  const one = await genesis(P), did = one.log[0].state.id
  /** The document over a did:peer:4 and as the head of a did:webvh. */
  const both = async (doc) => {
    const own = JSON.parse(JSON.stringify(doc).replaceAll('"#k"', `"${did}#k"`).replaceAll('"type"', `"controller":"${did}","type"`))
    return [await resolveDid(await peer4(doc), opts), await resolveDid(did, { ...opts, log: toJsonl((await continued(one, { ...own, id: did })).log) })]
  }
  for (const m of members) for (const n of members) {
    const pair = (x, y) => m === n ? { [m]: [x, y] } : { [m]: [x], [n]: [y] }
    for (const r of await both({ assertionMethod: ['#k'], ...pair(A, B) })) assert.match(said(r), /^invalid: /, `${m}, ${n}`)
    for (const r of await both({ assertionMethod: ['#k'], ...pair(A, { ...A }) })) assert.equal(said(r), 'ok', `${m}, ${n}`)
  }
  for (const r of await both({ verificationMethod: [A], authentication: ['#k'], assertionMethod: ['#k'], capabilityDelegation: ['#k', '#k'] })) {
    for (const rel of ['authentication', 'assertionMethod']) assert.deepEqual(r[rel].map((k) => hex(k.raw)), [hex(ED)])
  }
})

test('keyNamed: of a did:peer:4 only the short form and the long form that was checked, whichever was asked for', async () => {
  const long = await peer4Of(ED, X), short = peer4Short(long), other = await peer4Of(ED2, X)
  for (const r of [await resolveDid(long, opts), await resolveDid(short, { ...opts, longForms: [long] })]) {
    assert.deepEqual(r.names, [short, long])
    for (const did of [short, long]) assert.equal(hex(keyNamed(r, `${did}#key-1`, 'assertionMethod')), hex(ED))
    for (const did of [`${short}:`, long.slice(0, -1), long + '1', `${long}:`, `${short}:z`, short + other.slice(peer4Short(other).length), short.slice(0, -1)]) {
      assert.equal(keyNamed(r, `${did}#key-1`, 'assertionMethod'), null, did.slice(0, 90))
    }
  }
})

// ── did:webvh ───────────────────────────────────────────────────────────

test('did:webvh: without its log the result names the address; with it, the keys of the last entry', async () => {
  const one = await genesis(P), two = await change(one, 'owner', 1, 1)
  const did = one.log[0].state.id
  const asked = await resolveDid(did, opts)
  assert.deepEqual([asked.kind, asked.logUrl], ['needs-log', 'https://example.com/.well-known/did.jsonl'])
  const r1 = await resolveDid(did, { ...opts, log: toJsonl(one.log) })
  const r2 = await resolveDid(did, { ...opts, log: toJsonl(two.log) })
  assert.deepEqual([hex(r1.authentication[0].raw), r1.versionId], [hex(one.auth.pubRaw), one.log[0].versionId])
  assert.deepEqual([hex(r2.authentication[0].raw), r2.versionId, r2.versionTime], [hex(two.auth.pubRaw), two.log[1].versionId, two.log[1].versionTime])
  assert.equal(r2.assertionMethod.length, 0, 'the document lists its key for a login only')
  // the log cut off after its first entry resolves to the old key: the result names the version, and no more
  assert.notEqual(r1.versionId, r2.versionId)
})

test('did:webvh: a deactivated DID resolves without keys', async () => {
  const one = await genesis(P)
  const log = await deactivate(one.log, { profile: P, signer: signerOf(one.next), time: at(1) })
  const r = await resolveDid(one.log[0].state.id, { ...opts, log: toJsonl(log) })
  assert.deepEqual([r.ok, r.deactivated, r.authentication.length, r.assertionMethod.length], [true, true, 0, 0])
})

test('did:webvh: the log of another DID, of another location, from the future or changed is invalid', async () => {
  const one = await genesis(P), other = await genesis(P, 'other')
  const did = one.log[0].state.id, log = toJsonl(one.log)
  assert.match(said(await resolveDid(did, { ...opts, log: toJsonl(other.log) })), /^invalid: entry 1: /)
  assert.match(said(await resolveDid(did.replace(HOST, 'example.org'), { ...opts, log })), /^invalid: entry 1: /)
  assert.match(said(await resolveDid(did, { now: new Date(Date.parse(at(0)) - 3_600_000), log })), /^invalid: entry 1: versionTime is in the future/)
  assert.match(said(await resolveDid(did, { ...opts, log: log.replace(multikey(one.auth.pubRaw), multikey(ED)) })), /^invalid: entry 1: /)
})

test('a log as an OpenVTC mediator serves it (portable, pre-rotation, an X25519 key beside) resolves', async () => {
  const log = readFileSync(new URL('./did-resolve-mediator.jsonl', import.meta.url), 'utf8')
  const entry = JSON.parse(log.split('\n')[0])
  assert.equal(entry.parameters.portable, true)
  const did = entry.state.id
  const r = await resolveDid(did, { now: new Date('2027-01-01T00:00:00Z'), log })
  assert.equal(said(r), 'ok')
  const ed = entry.state.verificationMethod.find((m) => m.publicKeyMultibase.startsWith('z6Mk'))
  for (const rel of ['authentication', 'assertionMethod']) assert.deepEqual(r[rel].map((k) => [k.id, multikey(k.raw)]), [[ed.id, ed.publicKeyMultibase]])
})

// ── portable ────────────────────────────────────────────────────────────

test('portable: taken while the DID stays; a move is unsupported from either address; without portable it is invalid', async () => {
  const kind = async (log, host = HOST) => { const r = await verify(log, { profile: webvh(host), now: NOW }); return r.ok ? 'ok' : `${r.kind} at ${r.at + 1}` }
  const one = await portableGenesis()
  const state = one.log[0].state
  assert.equal(await kind(one.log), 'ok')
  // and it can be continued by the library's own writer
  const turned = await rotate(one.log, { profile: P, signer: signerOf(one.next), next: [(await keyOf('owner update 2')).pubRaw], time: at(1) })
  assert.equal(await kind(turned), 'ok')
  const gone = await continued(one, moved(state, 'example.org'))
  assert.equal(await kind(gone.log), 'unsupported at 2')
  assert.equal(await kind(gone.log, 'example.org'), 'unsupported at 1')
  const did = state.id
  for (const d of [did, did.replace(HOST, 'example.org')]) assert.match(said(await resolveDid(d, { ...opts, log: toJsonl(gone.log) })), /^unsupported: entry [12]: the DID has moved/)
  // another SCID is no move
  const scid = one.log[0].parameters.scid
  const stranger = JSON.parse(JSON.stringify(state).replaceAll(scid, (await genesis(P, 'other')).log[0].parameters.scid))
  assert.equal(await kind((await continued(one, stranger)).log), 'invalid at 2')
  // turned off, a later move is invalid; never on, likewise
  const off = await continued(one, state, { portable: false })
  assert.equal(await kind(off.log), 'ok')
  assert.equal(await kind((await continued(off, moved(state, 'example.org'), {}, 2)).log), 'invalid at 3')
  const never = await genesis(P)
  assert.equal(await kind((await continued(never, moved(never.log[0].state, 'example.org'))).log), 'invalid at 2')
  // a move in an entry that breaks another rule is invalid, not unsupported
  const broken = structuredClone(gone.log); broken[1].proof[0].proofValue = broken[0].proof[0].proofValue
  assert.equal(await kind(broken), 'invalid at 2')
})

test('portable: the login refuses such a service as before, and takes the same one without it', async () => {
  const one = await portableGenesis(), plain = await genesis(P)
  const check = async (log) => { const r = await verifyService(log[0].state.id, toJsonl(log), NOW); return r.ok ? 'ok' : `${r.kind}: ${r.reason}` }
  assert.equal(await check(plain.log), 'ok')
  assert.equal(await check(one.log), 'unsupported: entry 1: a portable service DID is not supported here')
  assert.equal(await check((await continued(one, one.log[0].state, { portable: false })).log), 'unsupported: entry 1: a portable service DID is not supported here')
})

// ── what is not a DID this code resolves ────────────────────────────────

test('invalid and unsupported are told apart, and nothing brought from outside throws', async () => {
  const long = await peer4Of(ED, X), nest = (n) => JSON.parse('{"a":'.repeat(n) + '1' + '}'.repeat(n))
  const p256 = mkOf([0x80, 0x24], new Uint8Array(33).fill(2))
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url')
  const invalid = [
    undefined, null, 7, {}, [], '', 'did', 'did:', 'did:key:', 'DID:key:x', 'did:key:zz0', `did:key:${multikey(ED)}#x`, `did:key:${multikey(ED)}?a=b`, ` did:key:${multikey(ED)}`,
    `did:key:${mkOf([0xed, 0x01], ED.subarray(1))}`, 'did:key:u7QE', 'did:peer:0', 'did:peer:0zz0', 'did:peer:2', 'did:peer:2.', 'did:peer:2.Q', 'did:peer:2.Vz', 'did:peer:2.Vabc',
    `did:peer:2.V${mkOfX(X)}`, `did:peer:2.E${multikey(ED)}`, `did:peer:2.V${multikey(ED)}.S!`, `did:peer:2.V${multikey(ED)}.S${b64('{')}`, `did:peer:2.V${multikey(ED)}.S${b64([7])}`,
    `did:peer:2.V${multikey(ED)}.S${b64('['.repeat(200000))}`, 'did:peer:4', 'did:peer:4x', long + '1', long.slice(0, -1),
    await peer4({ id: 'x' }), await peer4([]), await peer4({ verificationMethod: 7 }), await peer4({ verificationMethod: [{ id: 'key-1' }] }), await peer4({ assertionMethod: [7] }), await peer4({ service: 7 }),
    'did:webvh:', 'did:webvh:x', 'did:webvh:x:example.com', `did:webvh:${'Q'.repeat(46)}:127.0.0.1`, `did:webvh:${'Q'.repeat(46)}:localhost`,
  ]
  // a known key type with a key of another length, and a hash that is none, wherever they stand
  for (const [codec, purpose] of [[[0xed, 0x01], 'V'], [[0xec, 0x01], 'E']]) for (const n of [0, 1, 31, 33]) {
    const mk = mkOf(codec, new Uint8Array(n).fill(3))
    invalid.push(`did:key:${mk}`, `did:peer:0${mk}`, `did:peer:2.${purpose}${mk}`, `did:peer:2.V${p256}.${purpose}${mk}`)
  }
  invalid.push('did:peer:4z', 'did:peer:4z0', 'did:peer:4z2', ...[[0x12, 0x20, 31], [0x12, 0x20, 33], [0x13, 0x20, 32]].map(([a, b, n]) => `did:peer:4${mkOf([a, b], new Uint8Array(n))}`))
  for (const d of invalid) assert.match(said(await resolveDid(d, opts)), /^invalid: /, String(d).slice(0, 80))
  const unsupported = [
    'did:web:example.com', 'did:scid:vh:1:x', 'did:vh:x', 'did:peer:1zQm', 'did:peer:3zQm', `did:key:${mkOfX(X)}`, `did:key:${p256}`, `did:peer:0${p256}`, `did:peer:2.V${multikey(ED)}.A${p256}`,
    `did:webvh:${'Q'.repeat(46)}:b%C3%BCcher.example`,
  ]
  for (const d of unsupported) assert.match(said(await resolveDid(d, opts)), /^unsupported: /, d.slice(0, 80))
  // a key that is not read stands beside one that is misplaced: the DID is invalid, in either order
  for (const d of [`did:peer:2.A${p256}.E${multikey(ED)}`, `did:peer:2.E${multikey(ED)}.A${p256}`]) assert.match(said(await resolveDid(d, opts)), /^invalid: /)

  const one = await genesis(P), did = one.log[0].state.id
  for (const log of ['', '\n', '{}', '[]', 'null', '7', '{', null, 7, {}, [], toJsonl(one.log) + '\n', JSON.stringify(nest(3000))]) assert.match(said(await resolveDid(did, { ...opts, log })), /^invalid: /, String(log).slice(0, 40))
  for (const longForms of [7, null, [7, null, {}], ['did:peer:4z'], [peer4Short(long) + ':zz0']]) assert.equal((await resolveDid(peer4Short(long), { ...opts, longForms })).ok, false)
  for (const now of [undefined, 7, new Date(NaN), '2026-01-01']) await assert.rejects(resolveDid(did, { now }), TypeError)
})

test('keyNamed: only under the relationship asked for, the DID resolved and the exact fragment', async () => {
  const did = `did:peer:2.V${multikey(ED)}.A${multikey(ED2)}`
  const r = await resolveDid(did, opts)
  assert.equal(hex(keyNamed(r, `${did}#key-1`, 'authentication')), hex(ED))
  assert.equal(hex(keyNamed(r, `${did}#key-2`, 'assertionMethod')), hex(ED2))
  for (const [vm, rel] of [[`${did}#key-1`, 'assertionMethod'], [`${did}#key-2`, 'authentication'], [`${did}#key-3`, 'authentication'], ['#key-1', 'authentication'], [did, 'authentication'],
    [`${did}#`, 'authentication'], [`${did}?versionId=1#key-1`, 'authentication'], [`did:key:${multikey(ED)}#key-1`, 'authentication'], [undefined, 'authentication'], [{}, 'authentication']]) assert.equal(keyNamed(r, vm, rel), null, String(vm).slice(-20))
})

test('the clock and the long forms are read once, before anything waits', async () => {
  const long = await peer4Of(ED, X), longForms = [long], now = new Date(NOW)
  const p = resolveDid(peer4Short(long), { now, longForms })
  longForms.length = 0
  assert.equal((await p).ok, true)
  const one = await genesis(P)
  const q = resolveDid(one.log[0].state.id, { now, log: toJsonl(one.log) })
  now.setTime(0)
  assert.equal((await q).ok, true)
})
