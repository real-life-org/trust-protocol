// rows-key — which keys the logical rows format reads (`pathOfKey` in rows-logical.ts) and which row texts `join`
// takes as canonical (rows-cut.ts), each held to a reference model: the rule in its plain form, which decodes and
// encodes the key again and writes the text again with `jcs`. The library decides both with less work and must
// give the same answer to every input.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { logicalKey, pathOfKey } from '../dist/rows-logical.js'
import { CutError, cut, fragText, join, pathText } from '../dist/rows-cut.js'
import { jcs } from '../dist/core.js'
import { stocks } from './delta-stock.mjs'

const T = { timeout: 120_000 }

// ── the models ──────────────────────────────────────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]))
const te = new TextEncoder()
const td = new TextDecoder('utf-8', { fatal: true })

function b64 (bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    const left = bytes.length - i
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (left > 1 ? B64[(n >> 6) & 63] : '') + (left > 2 ? B64[n & 63] : '')
  }
  return out
}

function unb64 (text) {
  if (text.length % 4 === 1) return null
  const out = []
  for (let i = 0; i < text.length; i += 4) {
    const cs = text.slice(i, i + 4)
    let n = 0
    for (let j = 0; j < 4; j++) {
      const v = j < cs.length ? B64_INDEX.get(cs[j]) : 0
      if (v === undefined) return null
      n = (n << 6) | v
    }
    out.push((n >> 16) & 255)
    if (cs.length > 2) out.push((n >> 8) & 255)
    if (cs.length > 3) out.push(n & 255)
  }
  const bytes = Uint8Array.from(out)
  return b64(bytes) === text ? bytes : null
}

function modelKey (row) {
  const text = row.frag === undefined ? pathText(row.path) : fragText(row.path, row.frag)
  const key = 'r/' + b64(te.encode(text))
  return key.length > 240 ? null : key
}

function modelPath (key) {
  if (!key.startsWith('r/')) return null
  const bytes = unb64(key.slice(2))
  if (bytes === null) return null
  let v
  try { v = JSON.parse(td.decode(bytes)) } catch { return null }
  if (!Array.isArray(v) || v.length === 0) return null
  const segments = (xs) => (xs.length >= 1 && xs.every((x) => typeof x === 'string') ? xs : null)
  let out
  if (typeof v[0] === 'string') {
    const s = segments(v)
    if (s === null) return null
    out = { path: { tag: s[0], key: s.slice(1) } }
  } else {
    if (v.length !== 3 || !Array.isArray(v[0]) || !Number.isSafeInteger(v[1]) || !Number.isSafeInteger(v[2])) return null
    const s = segments(v[0])
    if (s === null) return null
    out = { path: { tag: s[0], key: s.slice(1) }, frag: { i: v[1], n: v[2] } }
  }
  try { return modelKey(out) === key ? out : null } catch { return null }
}

/** what `join` says about the form of a row text: null where it is canonical, else the refusal */
function modelText (text) {
  let value, again
  try { value = JSON.parse(text) } catch { return 'the row text is no JSON' }
  try { again = jcs(value) } catch { return 'the row text has no canonical form' }
  return again === text ? null : 'the row text is not the canonical form of its content'
}

// ── helpers ─────────────────────────────────────────────────────────────

/** a seeded generator (mulberry32): [0, 1) */
function seeded (seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** compares the library with the model on one key; true where the key is taken */
function sameKey (key) {
  const want = modelPath(key), got = pathOfKey(key)
  if (JSON.stringify(got) !== JSON.stringify(want)) assert.fail(`${JSON.stringify(key)}: ${JSON.stringify(got)}, the model ${JSON.stringify(want)}`)
  return got !== null
}

const encoded = (text) => 'r/' + b64(typeof text === 'string' ? te.encode(text) : text)

// ── keys ────────────────────────────────────────────────────────────────

test('keys: a last character with bits that belong to no byte is refused', () => {
  // ["codec"] is 9 bytes and leaves nothing over; ["codec1"] 10 (four bits over), ["codec12"] 11 (two bits over)
  for (const [tag, over] of [['codec1', 4], ['codec12', 2]]) {
    const key = encoded(`["${tag}"]`)
    assert.deepEqual(pathOfKey(key), { path: { tag, key: [] } })
    const last = B64.indexOf(key.at(-1))
    assert.equal(last % (1 << over), 0)
    for (let stray = 1; stray < 1 << over; stray++) assert.equal(pathOfKey(key.slice(0, -1) + B64[last + stray]), null, `${tag} with ${stray}`)
  }
})

test('keys: padding is refused, right or wrong in number', () => {
  for (const tag of ['codec', 'codec1', 'codec12']) {
    const key = encoded(`["${tag}"]`)
    assert.notEqual(pathOfKey(key), null)
    for (const pad of ['=', '==', '===', '====']) assert.equal(pathOfKey(key + pad), null, key + pad)
  }
})

test('keys: every short string is read as the model reads it', T, () => {
  // all strings of up to six characters over letters that occur in keys, the ends of the alphabet, and what is
  // no character of it: padding, the other base64 alphabet, a space, a character over ASCII
  const alphabet = ['A', 'Q', 'W', 'y', 'J', '9', '-', '_', '=', '+', ' ', 'é']
  let n = 0
  const walk = (s, left) => {
    sameKey('r/' + s)
    n++
    if (left > 0) for (const c of alphabet) walk(s + c, left - 1)
  }
  walk('', 5)
  assert.equal(n, (12 ** 6 - 1) / 11)
  // the shortest keys there are, [""] and ["x"], with every last pair of characters: every length mod 4
  let taken = 0
  const ends = [...B64, '=', '+', '/', ' ', '\u0000', '\u007f', '\u0080', 'é', '\u0141', '\ud800']
  for (const text of ['[""]', '["x"]', '["xy"]', '["xyz"]']) {
    const key = encoded(text)
    for (const cut of [0, 1, 2, 3]) {
      const stem = key.slice(0, key.length - cut)
      if (sameKey(stem)) taken++
      for (const a of ends) { if (sameKey(stem + a)) taken++; for (const b of ends) if (sameKey(stem + a + b)) taken++ }
    }
  }
  assert.ok(taken >= 4, `${taken} keys were taken`)
  for (const k of ['', 'r', 'r/', 'R/WyJ4Il0', 's/WyJ4Il0', 'r0WyJ4Il0', ' r/WyJ4Il0']) sameKey(k)
})

test('keys: texts that decode and are not the one encoding of a path are read as the model reads them', () => {
  const yes = [
    '[["a"],0,2]', '[["a"],-1,2]', '[["a"],9007199254740991,9007199254740991]', '["/"]', '["\\n"]', '["\\u001f"]', '["😀"]', '["é"]', '["€","ü"]',
    '["\u007f"]', '["\u2028"]', '["\ufeff"]', '["\ufeffa"]', '["__proto__","toJSON"]', '["a","a"]', '["","",""]',
  ]
  const no = [
    '', '[]', '{}', 'null', '1', '"x"', '["a",1]', '[["a"]]', '[["a"],0]', '[["a"],0,2,3]', '[[],0,2]', '[["a",1],0,2]',
    '[["a"],-0,2]', '[["a"],0.0,2]', '[["a"],1e0,2]', '[["a"],1.5,2]', '[["a"],"0",2]',
    '[["a"],9007199254740992,2]', '[["a"],1e999,2]', '[["a"],null,2]', '[null,0,2]', '[{"0":"a"},0,2]',
    '["a"] ', ' ["a"]', '[ "a"]', '["a", "b"]', '["a"]\n', '["\\u0061"]', '["\\/"]', '["\\u000a"]', '["\\u000A"]', '["\\u001F"]',
    '["\\ud800"]', '["\\udc00","x"]', '["\\ud83d\\ude00"]', '["\\u007f"]', '["\\u2028"]', '\ufeff["a"]',
  ]
  for (const t of yes) assert.equal(sameKey(encoded(t)), true, t)
  for (const t of no) assert.equal(sameKey(encoded(t)), false, t)
  // bytes that are no UTF-8 inside an otherwise right key
  for (const bad of [[0xff], [0xc3], [0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0x80]]) {
    assert.equal(sameKey(encoded(Uint8Array.from([0x5b, 0x22, ...bad, 0x22, 0x5d]))), false)
  }
})

test('keys: the longest key and one longer; a long text that is no key', () => {
  for (const c of ['x', 'é', '€', '😀']) {
    for (let n = 30; n <= 190; n++) {
      const row = { path: { tag: 'contacts', key: [c.repeat(n)] } }
      assert.equal(logicalKey(row), modelKey(row))
      sameKey(encoded(pathText(row.path)))
    }
  }
  const at = (n) => encoded(pathText({ tag: 'x'.repeat(n), key: [] })) // n + 4 bytes
  assert.equal(at(174).length, 240)
  assert.ok(sameKey(at(174)))
  assert.equal(at(175).length, 241)
  assert.equal(sameKey(at(175)), false)
  for (const n of [1000, 100_000]) { assert.equal(sameKey(at(n)), false); assert.equal(sameKey('r/' + '['.repeat(n)), false) }
})

test('keys: seeded random keys, whole and damaged', T, () => {
  const rnd = seeded(20260101)
  const below = (n) => Math.floor(rnd() * n)
  const units = ['a', 'Z', '0', '-', '_', '.', '/', '"', '\\', '\n', '\u0001', '\u007f', 'é', '€', '\ufeff', '😀']
  const word = (max) => { let s = ''; for (let i = below(max + 1); i > 0; i--) s += rnd() < 0.7 ? B64[below(64)] : units[below(units.length)]; return s }
  const chars = [...B64, '=', '+', '/', ' ', 'é', '\ud800']
  let taken = 0, refused = 0
  const see = (k) => { if (sameKey(k)) taken++; else refused++ }
  for (let i = 0; i < 20_000; i++) {
    const row = { path: { tag: word(20), key: Array.from({ length: below(3) }, () => word(60)) }, ...(rnd() < 0.2 ? { frag: { i: below(9), n: below(9) } } : {}) }
    const key = logicalKey(row)
    assert.equal(key, modelKey(row))
    if (key === null) continue
    see(key)
    const at = 2 + below(key.length - 2)
    see(key.slice(0, at) + chars[below(chars.length)] + key.slice(at + 1)) // one character changed
    see(key.slice(0, -1) + B64[below(64)]) // the last one
    see(key.slice(0, at)) // cut off
    see(key + chars[below(chars.length)]) // one more
    // no key at all, at a length keys have
    let noise = 'r/'
    for (let j = below(238); j > 0; j--) noise += rnd() < 0.999 ? B64[below(64)] : chars[below(chars.length)]
    see(noise)
  }
  assert.ok(taken > 20_000 && refused > 40_000, `${taken} taken, ${refused} refused`)
})

test('keys and texts: every row of a generated stock', T, async () => {
  for await (const s of stocks([4], { logical: true })) {
    const rows = cut(s.hub)
    assert.ok(rows.length > 100)
    for (const r of rows) {
      const key = logicalKey(r)
      assert.equal(key, modelKey(r))
      assert.ok(sameKey(key))
      assert.deepEqual(pathOfKey(key).path, { tag: r.path.tag, key: [...r.path.key] })
      sameText(r.text)
    }
    assert.ok(jcs(join(rows)) === jcs(s.hub))
  }
})

// ── row texts ───────────────────────────────────────────────────────────

/** what `join` says about the form of one row text, in the words of the model: a value row without a shape is
 *  judged for its text and then lacks the rest of the state */
function saidOf (text) {
  try { join([{ path: { tag: 'register.community', key: [] }, text }]) } catch (e) {
    if (!(e instanceof CutError)) throw e
    if (e.code === 'missing') return null
    assert.equal(e.code, 'not-canonical')
    return e.message.slice('not-canonical at $.register.community: '.length)
  }
  assert.fail('one row is no state')
}

/** compares the library with the model on one row text; true where the text is canonical */
function sameText (text) {
  const want = modelText(text), got = saidOf(text)
  if (got !== want) assert.fail(`${JSON.stringify(text.slice(0, 200))}: ${got}, the model ${want}`)
  return got === null
}

test('row texts: members out of order, in the order of integers, twice, escapes and numbers in other spellings', () => {
  const yes = [
    '{}', '[]', 'null', 'true', '0', '-1', '1.5', '1e+21', '1e-7', '""', '"é€😀"', '"\\n\\u0001\\"\\\\"', '"\u2028"', '"\\\\ud800"', '{"\\\\ud":1}',
    '{"a":1,"b":{"a":[],"c":null}}', '{"A":1,"a":2}', '{"1":0,"2":0}', '{"10":0,"9":0}', '{"a":{"10":0,"9":0}}', '[{"10":0,"9":0}]', '{"-":0,"1":0}',
    '{"__proto__":{"a":1}}', '{"__proto__":null,"a":1}', '{"toJSON":1}', '{"\uffff":0}', '{"😀":0,"\uffff":0}', '[[],{},[{}]]', '{"":0,"a":0}',
  ]
  const no = [
    ' ', '{', 'undefined', 'NaN', ' {}', '{} ', '[1, 2]', '{"a": 1}', '{"b":1,"a":2}', '{"a":2,"A":1}', '[{"b":1,"a":2}]', '{"a":{"c":1,"b":2}}',
    '{"9":0,"10":0}', '{"1":0,"-":0}', '{"a":1,"a":1}', '{"a":1,"a":2}', '{"\uffff":0,"😀":0}', '{"b":0,"":0}',
    '-0', '0.0', '1.0', '1e0', '1E+21', '1e21', '100000000000000000000000', '1e999', '[1e999]', '{"a":-1e999}', '0.0000001',
    '"\\u0061"', '"\\/"', '"\\u000a"', '"\\u001F"', '"\\u00e9"', '"\\ud83d\\ude00"', '"\\ud800"', '"\\uD800"', '"\\udc00"', '["\\ud800"]', '{"\\ud800":1}', '{"a":"\\udfff"}',
    '{"a":"\\\\ud800","b":"\\ud800"}',
  ]
  for (const t of yes) assert.equal(sameText(t), true, t)
  for (const t of no) assert.equal(sameText(t), false, t)
})

test('row texts: nested to any depth, right and wrong at the bottom', () => {
  for (const d of [1, 2, 62, 63, 64, 65, 66, 200, 1000, 30_000]) {
    for (const [open, close] of [['[', ']'], ['{"a":', '}']]) {
      for (const [inner, ok] of [['1', true], ['{"a":1,"b":2}', true], ['{"b":1,"a":2}', false], ['{"10":1,"9":2}', true], ['{"9":1,"10":2}', false], ['1.0', false]]) {
        const got = sameText(open.repeat(d) + inner + close.repeat(d))
        // at 30,000 `jcs` may end on the stack (no canonical form): there only the model says what is right
        if (d <= 1000) assert.equal(got, ok, `${open} ${d} ${inner}`)
      }
    }
  }
})

test('row texts: seeded random values, written canonically and in other ways', T, () => {
  const rnd = seeded(7)
  const below = (n) => Math.floor(rnd() * n)
  const names = ['a', 'b', 'B', '1', '2', '10', '9', '01', '-1', '', 'é', '\uffff', '😀', '__proto__', 'toJSON', '\\ud', 'constructor']
  const leaves = ['null', 'true', 'false', '0', '-0', '1', '1.0', '1e21', '1e+21', '1e999', '0.1', '"x"', '"\\ud800"', '"\\\\ud800"', '"\\u00e9"', '"é"', '""']
  const good = ['null', 'true', 'false', '0', '1', '1e+21', '0.1', '"x"', '"\\\\ud800"', '"é"', '""']
  const text = (depth, wild) => {
    const kind = depth === 0 ? 0 : below(3)
    if (kind === 0) { const from = wild ? leaves : good; return from[below(from.length)] }
    const parts = Array.from({ length: below(5) }, () => text(depth - 1, wild))
    if (kind === 1) return '[' + parts.join(',') + ']'
    let ks = parts.map(() => names[below(names.length)])
    if (!wild) ks = [...new Set(ks)].sort()
    return '{' + ks.map((k, i) => JSON.stringify(k) + ':' + parts[i]).join(',') + '}'
  }
  let yes = 0, no = 0
  for (let i = 0; i < 60_000; i++) { if (sameText(text(3, i % 2 === 0))) yes++; else no++ }
  assert.ok(yes > 30_000 && no > 5_000, `${yes} canonical, ${no} not`)
})
