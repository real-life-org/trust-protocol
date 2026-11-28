// jws: the compact JWS of the login (EdDSA, Ed25519 only). The strict form
// (three canonical base64url parts, JSON objects without a name twice, alg
// EdDSA, no crit, 64-byte signature), a list of broken inputs that end in a
// value and never a throw, the writer's checks and its reading of the
// caller's input once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { edFromSeed, b64uOf, fromB64u } from '../dist/crypto.js'
import { jwsSignWith, jwsRead, jwsVerify, edVerify } from '../dist/login.js'
import { JWS_MAX_LENGTH } from '../dist/jws.js'

const te = new TextEncoder()
const S = globalThis.crypto.subtle
const key = async () => {
  const k = await edFromSeed(new Uint8Array(randomBytes(32)))
  return { publicKey: k.pubRaw, sign: async (b) => new Uint8Array(await S.sign('Ed25519', k.priv, b)) }
}
const part = (o) => b64uOf(te.encode(typeof o === 'string' ? o : JSON.stringify(o)))
const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const SIG = b64uOf(new Uint8Array(64).fill(7))
const HEAD = part({ alg: 'EdDSA' })
const BODY = part({ a: 1 })

test('jwsSignWith: alg first, members in the order given, and the result reads and verifies', async () => {
  const k = await key()
  const t = await jwsSignWith({ typ: 'JWT', kid: 'did:x#k' }, { iss: 'a', sub: 'b' }, k.sign)
  const [h, p] = t.split('.')
  assert.equal(new TextDecoder().decode(Uint8Array.from(atob(h.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))), '{"alg":"EdDSA","typ":"JWT","kid":"did:x#k"}')
  assert.equal(p, part('{"iss":"a","sub":"b"}'))
  const r = await jwsVerify(t, k.publicKey)
  assert.deepEqual(r, { ok: true, header: { alg: 'EdDSA', typ: 'JWT', kid: 'did:x#k' }, payload: { iss: 'a', sub: 'b' } })
  // an alg EdDSA given by the caller keeps its place: the text is the same as without it
  assert.equal(await jwsSignWith({ alg: 'EdDSA', typ: 'JWT', kid: 'did:x#k' }, { iss: 'a', sub: 'b' }, k.sign), t)
  // another key does not verify it
  assert.deepEqual(await jwsVerify(t, (await key()).publicKey), { ok: false, reason: 'the signature does not verify' })
})

test('jwsRead: the parts it hands out are its own (signing input and signature as bytes)', async () => {
  const k = await key()
  const t = await jwsSignWith({}, { n: 1 }, k.sign)
  const r = jwsRead(t)
  assert.equal(r.ok, true)
  assert.deepEqual(r.signingInput, te.encode(t.split('.').slice(0, 2).join('.')))
  assert.equal(r.signature.length, 64)
  r.signature.fill(0); r.header.alg = 'none'
  assert.equal((await jwsVerify(t, k.publicKey)).ok, true)
})

test('broken input through jwsRead and jwsVerify ends in a value, never a throw', async () => {
  const k = await key()
  const good = await jwsSignWith({ typ: 'JWT' }, { a: 1 }, k.sign)
  const [gh, gp, gs] = good.split('.')
  const broken = {
    'not a string': [undefined, null, 42, {}, ['a', 'b', 'c'], new String(good)],
    'empty parts': ['', '..', `${HEAD}..${SIG}`, `.${BODY}.${SIG}`, `${HEAD}.${BODY}.`],
    'four parts': [`${good}.${SIG}`, `${HEAD}.${BODY}.${SIG}.`],
    'two parts': [`${HEAD}.${BODY}`],
    padding: [`${part({ alg: 'EdDSA', x: 1 })}=.${BODY}.${SIG}`, `${gh}.${gp}.${gs}==`],
    'plus and slash': [`${gh}.${gp}.${gs.slice(0, -2)}+/`, `${gh.replace(/-/g, '+').replace(/_/g, '/')}+.${gp}.${gs}`],
    // 64 bytes are 86 characters: the last one carries 4 bits that are not part of the bytes
    'non-canonical trailing bits': [`${gh}.${gp}.${gs.slice(0, -1)}${B64U[B64U.indexOf(gs.at(-1)) ^ 1]}`],
    'header not an object': [`${part([1])}.${BODY}.${SIG}`, `${part('null')}.${BODY}.${SIG}`, `${part('"EdDSA"')}.${BODY}.${SIG}`, `${part('x')}.${BODY}.${SIG}`],
    'payload an array': [`${HEAD}.${part([{ a: 1 }])}.${SIG}`, `${HEAD}.${part('7')}.${SIG}`],
    'alg none': [`${part({ alg: 'none' })}.${BODY}.${SIG}`, `${part({ alg: 'none' })}.${BODY}.`],
    'alg eddsa': [`${part({ alg: 'eddsa' })}.${BODY}.${SIG}`, `${part({ alg: 'ES256' })}.${BODY}.${SIG}`, `${part({})}.${BODY}.${SIG}`],
    crit: [`${part({ alg: 'EdDSA', crit: ['b64'], b64: false })}.${BODY}.${SIG}`, `${part({ alg: 'EdDSA', crit: [] })}.${BODY}.${SIG}`],
    'a name twice': [`${part('{"alg":"none","alg":"EdDSA"}')}.${BODY}.${SIG}`, `${part('{"alg":"EdDSA","alg":"EdDSA"}')}.${BODY}.${SIG}`,
      `${HEAD}.${part('{"a":1,"\\u0061":2}')}.${SIG}`, `${HEAD}.${part('{"x":{"b":1,"b":2}}')}.${SIG}`, `${HEAD}.${part('{"x":[{"k":1},{"k":2,"k":3}]}')}.${SIG}`],
    'signature not 64 bytes': [`${HEAD}.${BODY}.${b64uOf(new Uint8Array(63))}`, `${HEAD}.${BODY}.${b64uOf(new Uint8Array(65))}`],
    'not UTF-8 or with a byte order mark': [`${b64uOf(Uint8Array.from([0xff, 0x7b, 0x7d]))}.${BODY}.${SIG}`, `${b64uOf(Uint8Array.from([0xef, 0xbb, 0xbf, ...te.encode('{"alg":"EdDSA"}')]))}.${BODY}.${SIG}`],
    'very long': [`${part({ alg: 'EdDSA', pad: 'x'.repeat(JWS_MAX_LENGTH) })}.${BODY}.${SIG}`, '.'.repeat(1e6), 'a'.repeat(5e6)],
    'Unicode outside base64url': [`${HEAD}.${BODY}.${SIG.slice(0, -1)}é`, `\u{1F600}.${BODY}.${SIG}`, `${HEAD}​.${BODY}.${SIG}`, `${HEAD}.${BODY}.${SIG}\n`, ` ${HEAD}.${BODY}.${SIG}`],
  }
  for (const [what, inputs] of Object.entries(broken)) {
    for (const x of inputs) {
      const r = jwsRead(x)
      assert.equal(r.ok, false, `${what}: ${String(x).slice(0, 60)}`)
      assert.equal(typeof r.reason, 'string')
      const v = await jwsVerify(x, k.publicKey)
      assert.equal(v.ok, false, what)
    }
  }
  // the good one still reads; the well-formed ones above with a fixed signature read but do not verify
  assert.equal(jwsRead(good).ok, true)
  assert.equal(jwsRead(`${HEAD}.${BODY}.${SIG}`).ok, true)
  // depth is bounded by the size alone: 90000 levels within 256 KiB read (and the scan for names twice runs without recursion)
  assert.equal(jwsRead(`${HEAD}.${part('{"a":' + '['.repeat(90000) + ']'.repeat(90000) + '}')}.${SIG}`).ok, true)
  assert.deepEqual(await jwsVerify(`${HEAD}.${BODY}.${SIG}`, k.publicKey), { ok: false, reason: 'the signature does not verify' })
})

test('jwsRead: the size limit is the constant (256 KiB), checked before anything is decoded', async () => {
  assert.equal(JWS_MAX_LENGTH, 262144)
  const filler = (n) => `${HEAD}.${part({ p: 'x'.repeat(n) })}.${SIG}`
  const base = filler(0).length
  // payload length grows by 4/3 per character; find the largest that fits
  let n = Math.floor((JWS_MAX_LENGTH - base) * 3 / 4)
  while (filler(n).length > JWS_MAX_LENGTH) n--
  assert.equal(jwsRead(filler(n)).ok, true)
  let m = n + 1
  while (filler(m).length <= JWS_MAX_LENGTH) m++
  // compared member by member: a failing deepEqual would print the whole 256 KiB result
  const over = jwsRead(filler(m))
  assert.equal(over.ok, false)
  assert.equal(over.reason, `longer than ${JWS_MAX_LENGTH} characters`)
})

test('jwsVerify: a key that is not 32 bytes ends in a value', async () => {
  const k = await key()
  const t = await jwsSignWith({}, { a: 1 }, k.sign)
  for (const pk of [undefined, null, 'key', new Uint8Array(31), new Uint8Array(33), [...k.publicKey], k.publicKey.buffer]) {
    assert.deepEqual(await jwsVerify(t, pk), { ok: false, reason: 'the public key is not 32 bytes' })
  }
})

test('edVerify: raw Ed25519; false, never a throw, for anything of the wrong kind or length', async () => {
  const k = await key()
  const m = te.encode('bytes')
  const sig = await k.sign(m)
  assert.equal(await edVerify(k.publicKey, m, sig), true)
  assert.equal(await edVerify(k.publicKey, te.encode('other'), sig), false)
  const flipped = new Uint8Array(sig); flipped[0] ^= 1
  assert.equal(await edVerify(k.publicKey, m, flipped), false)
  const bad = [
    [new Uint8Array(31), m, sig], [new Uint8Array(33), m, sig], [k.publicKey, m, new Uint8Array(63)], [k.publicKey, m, new Uint8Array(65)],
    [k.publicKey, 'bytes', sig], [k.publicKey, null, sig], [null, m, sig], [k.publicKey, m, null], ['x'.repeat(32), m, sig],
    [new Uint8Array(32), m, sig], [new Uint8Array(32).fill(255), m, sig],
  ]
  for (const [pk, b, s] of bad) assert.equal(await edVerify(pk, b, s), false)
})

test('edVerify and jwsVerify: the inputs are copied before anything waits', async () => {
  const k = await key()
  const m = te.encode('bytes')
  const sig = await k.sign(m)
  const pk = new Uint8Array(k.publicKey), mm = new Uint8Array(m), ss = new Uint8Array(sig)
  const p = edVerify(pk, mm, ss)
  pk.fill(0); mm.fill(0); ss.fill(0)
  assert.equal(await p, true)
  const t = await jwsSignWith({}, { a: 1 }, k.sign)
  const pk2 = new Uint8Array(k.publicKey)
  const q = jwsVerify(t, pk2)
  pk2.fill(0)
  assert.equal((await q).ok, true)
})

test('jwsSignWith: the caller\'s errors throw; a signer that fails or answers wrong ends in an Error', async () => {
  const k = await key()
  await assert.rejects(jwsSignWith({ alg: 'none' }, {}, k.sign), /^Error: jwsSignWith: the header: alg is not EdDSA$/)
  await assert.rejects(jwsSignWith({ alg: 'ES256' }, {}, k.sign), /^Error: jwsSignWith: the header: alg is not EdDSA$/)
  await assert.rejects(jwsSignWith({ crit: ['x'] }, {}, k.sign), /^Error: jwsSignWith: the header: crit names an extension/)
  await assert.rejects(jwsSignWith([], {}, k.sign), /the header is not an object/)
  await assert.rejects(jwsSignWith({}, [], k.sign), /the payload is not an object/)
  await assert.rejects(jwsSignWith({}, null, k.sign), /the payload is not an object/)
  await assert.rejects(jwsSignWith({}, { toJSON: () => [1] }, k.sign), /the payload is not a JSON object/)
  await assert.rejects(jwsSignWith({}, { n: 1n }, k.sign), /the input cannot be read/)
  await assert.rejects(jwsSignWith({}, {}, 'sign'), /sign is not a function/)
  await assert.rejects(jwsSignWith({}, {}, async () => new Uint8Array(63)), /64-byte/)
  await assert.rejects(jwsSignWith({}, {}, async () => 'sig'), /64-byte/)
  const boom = new Error('hardware')
  await assert.rejects(jwsSignWith({}, {}, async () => { throw boom }), (e) => /the signer failed/.test(e.message) && e.cause === boom)
  // refused before the signer is asked
  let asked = 0
  const counting = async (b) => { asked++; return k.sign(b) }
  await assert.rejects(jwsSignWith({}, { p: 'x'.repeat(JWS_MAX_LENGTH) }, counting), /^Error: jwsSignWith: the result would be longer than 262144 characters$/)
  assert.equal(asked, 0)
  const getter = { get kid () { throw new Error('getter') } }
  await assert.rejects(jwsSignWith(getter, {}, k.sign), (e) => /the input cannot be read/.test(e.message) && e.cause?.message === 'getter')
})

test('jwsSignWith: header and payload are read once; changes after the call begins change nothing', async () => {
  const k = await key()
  const want = await jwsSignWith({ typ: 'JWT' }, { n: 1 }, k.sign)
  const h = { typ: 'JWT' }, p = { n: 1 }
  const q = jwsSignWith(h, p, k.sign)
  h.typ = 'other'; p.n = 2
  assert.equal(await q, want)
  // a getter is read once
  let reads = 0
  const counted = { get typ () { reads++; return 'JWT' } }
  assert.equal(await jwsSignWith(counted, { n: 1 }, k.sign), want)
  assert.equal(reads, 1)
})

test('one header rule for reading and writing: b64 is refused with or without crit; kid and typ are strings', async () => {
  const k = await key()
  const te = new TextEncoder()
  const part = (o) => b64uOf(te.encode(JSON.stringify(o)))
  const body = part({ a: 1 }), sig = b64uOf(new Uint8Array(64))
  for (const [header, reason] of [
    [{ b64: false }, 'b64 is an extension this code does not understand'],
    [{ b64: true }, 'b64 is an extension this code does not understand'],
    [{ kid: 42 }, 'kid is not a string'],
    [{ kid: null }, 'kid is not a string'],
    [{ typ: ['JWT'] }, 'typ is not a string'],
  ]) {
    const r = jwsRead(`${part({ alg: 'EdDSA', ...header })}.${body}.${sig}`)
    assert.equal(r.ok, false, JSON.stringify(header))
    assert.equal(r.reason, reason)
    await assert.rejects(jwsSignWith(header, {}, k.sign), new RegExp(`^Error: jwsSignWith: the header: ${reason}$`), JSON.stringify(header))
  }
  assert.equal(jwsRead(await jwsSignWith({ typ: 'JWT', kid: 'did:vh:x?versionId=1-a#key-1' }, {}, k.sign)).ok, true)
})

test('a member named twice: structure characters inside strings, empty objects, a name that is also a value', () => {
  const te = new TextEncoder()
  const head = b64uOf(te.encode('{"alg":"EdDSA"}')), sig = b64uOf(new Uint8Array(64))
  const read = (payloadText) => jwsRead(`${head}.${b64uOf(te.encode(payloadText))}.${sig}`)
  for (const once of ['{"a":"{\\"a\\":1,","b":"a"}', '{"a":{},"b":{},"c":[{},{}]}', '{"a":"a","b":["a","b"],"c":{"a":"a"}}', '{"a\\"b":1,"a":2}', '{"x":[{"k":1},{"k":2}]}']) {
    assert.equal(read(once).ok, true, once)
  }
  for (const twice of ['{"a":"{","a":1}', '{"a":{},"a":{}}', '{"x":{"a":"a","a":"b"}}', '{"a\\"b":1,"a\\u0022b":2}']) {
    assert.equal(read(twice).reason, 'the payload names a member twice', twice)
  }
})

test('a refusal of this module is, to another module, something the caller\'s getter threw', async () => {
  const { verify } = await import('../dist/did-log.js')
  const k = await key()
  const refusal = await jwsSignWith({ alg: 'none' }, {}, k.sign).catch((e) => e)
  assert.match(refusal.message, /^jwsSignWith: /)
  const options = { get profile () { throw refusal }, now: new Date(0) }
  await assert.rejects(verify([], options), (e) => e.message === 'verify: the input cannot be read' && e.cause === refusal)
})

test('jwsSignWith: alg is the first member, whatever the others are called or a toJSON orders', async () => {
  const k = await key()
  const td = new TextDecoder()
  const headerText = (t) => td.decode(fromB64u(t.split('.')[0]))
  assert.equal(headerText(await jwsSignWith({ kid: 'key' }, {}, k.sign)), '{"alg":"EdDSA","kid":"key"}')
  assert.equal(headerText(await jwsSignWith({}, {}, k.sign)), '{"alg":"EdDSA"}')
  // an integer-like name sorts before every other in JSON.stringify
  assert.equal(headerText(await jwsSignWith({ 0: 'extension', kid: 'key' }, {}, k.sign)), '{"alg":"EdDSA","0":"extension","kid":"key"}')
  assert.equal(headerText(await jwsSignWith({ kid: 'key', toJSON () { return { kid: 'key', alg: 'EdDSA' } } }, {}, k.sign)), '{"alg":"EdDSA","kid":"key"}')
})

test('bytes from another realm are bytes: a key, a message and a signature made in a vm context', async () => {
  const { runInNewContext } = await import('node:vm')
  const foreign = (bytes) => runInNewContext('new Uint8Array(a)', { a: [...bytes] })
  const k = await key()
  const pk = foreign(k.publicKey)
  assert.equal(pk instanceof Uint8Array, false)
  const t = await jwsSignWith({}, { a: 1 }, async (b) => foreign(await k.sign(b)))
  assert.equal((await jwsVerify(t, pk)).ok, true)
  const m = new Uint8Array([1, 2, 3])
  assert.equal(await edVerify(pk, foreign(m), foreign(await k.sign(m))), true)
  // other typed arrays, also with a faked name, are not
  const fake = new Float64Array(4); Object.defineProperty(fake, Symbol.toStringTag, { value: 'Uint8Array' })
  const { isBytes } = await import('../dist/caller-input.js')
  for (const x of [new Uint8ClampedArray(32), new DataView(new ArrayBuffer(32)), new ArrayBuffer(32), fake, runInNewContext('new Uint16Array(32)'), { length: 32, [Symbol.toStringTag]: 'Uint8Array' }]) {
    assert.equal(isBytes(x), false)
    assert.equal((await jwsVerify(t, x)).ok, false)
  }
  assert.equal(isBytes(pk), true)
  assert.equal(isBytes(new Uint8Array(0)), true)
})
