// login/given: the one rule for a name and a picture that go with a login,
// on both sides. The form of a picture, its content (a single still picture
// of the kind named, read from its header), and its size, each of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PICTURE_MAX, givenOf, nameTaken, pictureDimensions, pictureKind, pictureTaken, pngDimensions, readProfileClaims } from '../dist/login-service.js'
import { profileGiven } from '../dist/login/holder.js'
import { WEBP, PNG, JPEG, png, jpeg, b64, chunk, ihdr, pngBytes, jpegBytes, PNG_SIGNATURE } from './login-pictures.mjs'

const uri = (kind, bytes) => `data:image/${kind};base64,${b64(bytes)}`

test('the three kinds: a small picture of each is taken, with the dimensions its header declares', () => {
  assert.deepEqual([pictureKind(WEBP), pictureKind(PNG), pictureKind(JPEG)], ['webp', 'png', 'jpeg'])
  assert.deepEqual([pictureDimensions(WEBP), pictureDimensions(PNG), pictureDimensions(JPEG)], [{ width: 8, height: 8 }, { width: 8, height: 8 }, { width: 8, height: 8 }])
  assert.deepEqual([pictureTaken(WEBP), pictureTaken(PNG), pictureTaken(JPEG)], [true, true, true])
  assert.deepEqual(pictureDimensions(png(640, 480)), { width: 640, height: 480 })
})

test('the form: a data URI of one of the three kinds with base64 in its one spelling, within the length; anything else has no kind', () => {
  const data = 'A'.repeat(40)
  for (const kind of ['webp', 'png', 'jpeg']) for (const d of ['AAAA', 'AA==', 'AAA=', `${data}/+8=`, `${data}Zg==`]) assert.equal(pictureKind(`data:image/${kind};base64,${d}`), kind, d)
  for (const d of ['', 'A', 'AA', 'AAA', 'AAAAA', 'A===', 'AA=', 'AAA==', 'AAAA=', 'AAAA==', `${data}==`, 'AB==', 'AAB=', '=', '====', 'AA==AAAA', 'AA=A', 'AAA=AAAA', 'AA-_', 'AA\n==']) {
    assert.equal(pictureKind(`data:image/png;base64,${d}`), null, JSON.stringify(d))
  }
  // every spelling taken decodes to bytes and back to itself, and none that is refused does
  for (const d of ['AAAA', 'AA==', 'AAA=', 'Zg==', 'Zm8=', 'Zm9v', 'A', 'AB==', 'AAB=', 'AA=', 'Zh==', 'Zm9=']) {
    assert.equal(pictureKind(`data:image/png;base64,${d}`) !== null, Buffer.from(d, 'base64').toString('base64') === d, d)
  }
  const head = 'data:image/png;base64,'
  const longest = head + 'A'.repeat(Math.floor((PICTURE_MAX - head.length) / 4) * 4)
  assert.equal(pictureKind(longest), 'png')
  assert.ok(longest.length <= PICTURE_MAX && longest.length + 4 > PICTURE_MAX)
  for (const x of ['https://example.org/a.png', 'data:image/svg+xml;base64,AAAA', 'data:image/gif;base64,AAAA', 'data:image/png,AAAA', ` ${PNG}`, `${PNG}\n`, 'DATA:image/png;base64,AAAA', `${longest}AAAA`, 5, null, undefined, {}, [PNG]]) {
    assert.equal(pictureKind(x), null, String(x).slice(0, 40))
  }
})

test('the content: the bytes are a single still picture of the kind named; a picture under another kind\'s name, and bytes that are none, are not taken', () => {
  const [w, p, j] = [WEBP, PNG, JPEG].map((u) => u.slice(u.indexOf(',') + 1))
  // each picture under the two other names
  for (const [kind, data] of [['png', w], ['jpeg', w], ['webp', p], ['jpeg', p], ['webp', j], ['png', j]]) {
    const u = `data:image/${kind};base64,${data}`
    assert.equal(pictureKind(u), kind)
    assert.deepEqual([pictureDimensions(u), pictureTaken(u)], [null, false], `${kind} over other bytes`)
  }
  for (const kind of ['webp', 'png', 'jpeg']) for (const bytes of [[0], [1, 2, 3, 4, 5, 6], new Array(64).fill(0), [...'<svg xmlns="http://www.w3.org/2000/svg"/>'].map((c) => c.charCodeAt(0))]) {
    assert.equal(pictureTaken(uri(kind, bytes)), false)
  }
})

test('PNG: the signature, IHDR first and once, at least one IDAT, IEND last and empty, every chunk within the data; an animation is no still picture', () => {
  const idat = chunk('IDAT', [1, 2, 3]), iend = chunk('IEND')
  assert.deepEqual(pngDimensions(pngBytes(ihdr(3, 5), idat, iend)), { width: 3, height: 5 })
  assert.deepEqual(pngDimensions(pngBytes(ihdr(3, 5), chunk('tEXt', [65, 0, 66]), idat, idat, iend)), { width: 3, height: 5 }, 'other chunks and several IDAT')
  const broken = {
    'another signature': Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b, ...ihdr(3, 5), ...idat, ...iend]),
    'no IHDR first': pngBytes(chunk('tEXt', new Array(13).fill(0)), ihdr(3, 5), idat, iend),
    'IHDR of another length': pngBytes(chunk('IHDR', new Array(12).fill(1)), idat, iend, chunk('tEXt', [0])),
    'a second IHDR': pngBytes(ihdr(3, 5), ihdr(3, 5), idat, iend),
    'no IDAT': pngBytes(ihdr(3, 5), chunk('tEXt', new Array(20).fill(0)), iend),
    'no IEND': pngBytes(ihdr(3, 5), idat, chunk('tEXt', new Array(20).fill(0))),
    'IEND with data': pngBytes(ihdr(3, 5), idat, chunk('IEND', [0])),
    'bytes after IEND': Uint8Array.from([...pngBytes(ihdr(3, 5), idat, iend), 0]),
    'a chunk longer than the data': Uint8Array.from([...PNG_SIGNATURE, ...ihdr(3, 5), 0, 0, 1, 0, 73, 68, 65, 84, 1, 2, 3, 0, 0, 0, 0, ...iend]),
    'a chunk of 2^31 bytes': Uint8Array.from([...PNG_SIGNATURE, ...ihdr(3, 5), 0x80, 0, 0, 0, 73, 68, 65, 84, ...new Array(40).fill(0)]),
    'cut in a chunk head': pngBytes(ihdr(3, 5), idat, iend).subarray(0, 8 + 25 + 15 + 6),
    'acTL (APNG)': pngBytes(ihdr(3, 5), chunk('acTL', new Array(8).fill(0)), idat, iend),
    'fcTL (APNG)': pngBytes(ihdr(3, 5), idat, chunk('fcTL', new Array(26).fill(0)), iend),
    'fdAT (APNG)': pngBytes(ihdr(3, 5), idat, chunk('fdAT', new Array(8).fill(0)), iend),
    'too short': Uint8Array.from(PNG_SIGNATURE),
    'empty': new Uint8Array(0),
  }
  // the reader works on its own copy: an array that lies about its length, and what is no array of bytes
  class Lying extends Uint8Array { get length () { return 8 + 25 + 15 + 12 + 400 } }
  const good = pngBytes(ihdr(3, 5), idat, iend)
  assert.deepEqual(pngDimensions(new Lying(good)), { width: 3, height: 5 }, 'read from the copy, whatever the array says of its length')
  assert.equal(pngDimensions(new Lying(good.subarray(0, 40))), null)
  for (const x of [null, undefined, 'x', [...good], { length: 60 }]) assert.equal(pngDimensions(x), null)
  // an array whose buffer was handed away cannot be copied: no picture, and no throw
  const detached = new Uint8Array(good)
  structuredClone(detached.buffer, { transfer: [detached.buffer] })
  assert.equal(pngDimensions(detached), null)
  for (const [name, bytes] of Object.entries(broken)) {
    assert.equal(pngDimensions(bytes), null, name)
    assert.equal(pictureTaken(uri('png', bytes)), false, name)
  }
})

test('the size: every declared dimension from 1 to 1024; a picture outside is not taken, of any kind', () => {
  for (const [w, h, ok] of [[1, 1, true], [1024, 1024, true], [1024, 1, true], [1025, 8, false], [8, 1025, false], [0, 8, false], [8, 0, false], [65535, 65535, false]]) {
    assert.equal(pictureTaken(png(w, h)), ok, `png ${w} x ${h}`)
    assert.equal(pictureTaken(jpeg(w, h)), ok, `jpeg ${w} x ${h}`)
  }
  assert.equal(pictureTaken(png(0x80000000, 8)), false)
  assert.equal(pictureTaken(png(0xffffffff, 0xffffffff)), false)
})

test('the name: text, not empty, at most 64 code points', () => {
  for (const [name, ok] of [['A', true], ['<b>Anton</b>', true], ['x'.repeat(64), true], ['x'.repeat(65), false], ['𠮷'.repeat(64), true], ['𠮷'.repeat(65), false], ['', false], [5, false], [null, false], [undefined, false], [['A'], false], [{}, false]]) {
    assert.equal(nameTaken(name), ok, JSON.stringify(name)?.slice(0, 20))
  }
})

test('both sides read by this rule: what the wallet gives of a profile is what a service takes out of the claims, and the other way round', () => {
  const cases = [
    { name: 'Anton', image: WEBP }, { name: 'Anton', image: PNG }, { name: 'Anton', image: JPEG }, { name: 'Anton' }, { image: PNG },
    { name: 'Anton', image: png(2000, 8) }, { name: 'x'.repeat(65), image: PNG }, { name: 'Anton', image: `data:image/png;base64,${WEBP.slice(WEBP.indexOf(',') + 1)}` },
    { name: 5, image: 'https://example.org/a.png' }, {},
  ]
  for (const body of cases) {
    const given = profileGiven(body)
    const taken = readProfileClaims({ name: given.name, picture: given.picture, other: 1 })
    assert.deepEqual(taken, given, JSON.stringify(body).slice(0, 60))
    // and a service takes out of the same values exactly what the wallet would have given
    assert.deepEqual(readProfileClaims({ name: body.name, picture: body.image }), given)
    assert.ok(Object.isFrozen(given) && Object.isFrozen(taken))
  }
  assert.deepEqual(profileGiven({ name: 'Anton', image: png(2000, 8) }), { name: 'Anton' })
  assert.deepEqual(givenOf('Anton', PNG), { name: 'Anton', picture: PNG })
  // nothing throws, and nothing inherited counts
  for (const x of [null, undefined, 5, 'x', [], [{ name: 'A' }], Object.create({ name: 'inherited', picture: PNG, image: PNG })]) {
    assert.deepEqual(readProfileClaims(x), {})
    assert.deepEqual(profileGiven(x), {})
  }
  // a getter that throws is no name and no picture
  const hostile = { get name () { throw new Error('x') }, get picture () { throw new Error('x') }, get image () { throw new Error('x') } }
  assert.deepEqual([readProfileClaims(hostile), profileGiven(hostile)], [{}, {}])
  assert.equal(jpegBytes().length > 0, true)
})
