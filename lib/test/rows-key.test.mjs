// rows-key — the row keys the logical rows format derives (rows-key.ts), the values it writes and reads
// (rows-envelope.ts) and the row texts `join` takes as canonical (rows-cut.ts), each held to a reference model: the
// derivation with node:crypto (rows-logical-fixture.mjs), a value read by its plain rule, a text written again with
// `jcs`. The library must give the model's answer to every input.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEY_FORM, RowKeys, addressText, isKeyCheck, isRowKey } from '../dist/rows-key.js'
import { ENVELOPE_RESERVE, HEADER_BYTES, PATH_BYTES, RowTable, envelopeOf, readEnvelope } from '../dist/rows-envelope.js'
import { CutError, FRAGMENT_BYTES, cut, join } from '../dist/rows-cut.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { isAttemptId } from '../dist/rows-format.js'
import { jcs } from '../dist/core.js'
import { stocks } from './delta-stock.mjs'
import { FORMS, OTHER_RAW, RAW, addressOf, checkOf, envelope, hmacKey, keyOf, otherRowKey, rowKey } from './rows-logical-fixture.mjs'

const T = { timeout: 120_000 }

// ── the models ──────────────────────────────────────────────────────────

const bytes = (t) => Buffer.byteLength(t)

/** what a value says, by the plain rule, as [row, id], or null */
function modelValue (value) {
  const [header, ...rest] = value.split('\n')
  if (rest.length === 0) return null
  let h
  try { h = JSON.parse(header) } catch { return null }
  if (!Array.isArray(h) || h.length !== 2 || typeof h[1] !== 'string' || !/^[A-Za-z0-9_.-]{1,238}$/.test(h[1])) return null
  const [at, id] = h
  const segments = (xs) => Array.isArray(xs) && xs.length >= 1 && xs.every((x) => typeof x === 'string')
  const row = segments(at)
    ? { path: { tag: at[0], key: at.slice(1) } }
    : Array.isArray(at) && at.length === 3 && segments(at[0]) && Number.isSafeInteger(at[1]) && Number.isSafeInteger(at[2])
      ? { path: { tag: at[0][0], key: at[0].slice(1) }, frag: { i: at[1], n: at[2] } }
      : null
  if (row === null) return null
  try { if (jcs(h) !== header) return null } catch { return null }
  return [{ ...row, text: rest.join('\n') }, id]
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

/** compares the library with the model on one value; true where it is an envelope */
function sameValue (value) {
  const want = modelValue(value), got = readEnvelope(value)
  if (JSON.stringify(got === null ? null : [got.row, got.id]) !== JSON.stringify(want)) assert.fail(`${JSON.stringify(value.slice(0, 200))}: ${JSON.stringify(got)?.slice(0, 200)}, the model ${JSON.stringify(want)?.slice(0, 200)}`)
  if (got !== null) assert.equal(got.address, addressOf(got.row))
  return got !== null
}

// ── keys ────────────────────────────────────────────────────────────────

const HARD = ['a', '', '__proto__', 'ü/€', '😀', '"', '\\', '\n', '\u0000', '\ufeffa', '\u2028', 'x'.repeat(5000)]
const paths = HARD.flatMap((k) => [{ path: { tag: 'contacts', key: [k] } }, { path: { tag: 'messages.records', key: [k, 'b'] } }, { path: { tag: k || 'codec', key: [] } }, { path: { tag: 'effects', key: [k] }, frag: { i: 1, n: 3 } }])

test('keys: both forms are the HMAC of the one path encoding, cut to 24 bytes, after 6 bytes of the HMAC of the tag in the grouped form; the length does not depend on the path', T, async () => {
  for (const keyForm of FORMS) {
    const keys = new RowKeys({ rowKey, keyForm }, crypto.subtle), other = new RowKeys({ rowKey: otherRowKey, keyForm }, crypto.subtle)
    const seen = new Set()
    for (const p of paths) {
      assert.equal(addressText(p), addressOf(p))
      const k = await keys.derive(p.path.tag, addressText(p))
      assert.equal(k, keyOf(p, { form: keyForm }))
      assert.match(k, keyForm === 'flat' ? /^r\/[A-Za-z0-9_-]{32}$/ : /^r\/[A-Za-z0-9_-]{8}\/[A-Za-z0-9_-]{32}$/)
      assert.ok(isRowKey(k))
      seen.add(k)
      assert.equal(await other.derive(p.path.tag, addressText(p)), keyOf(p, { form: keyForm, raw: OTHER_RAW }))
    }
    assert.equal(seen.size, new Set(paths.map(addressOf)).size)
    assert.equal(await keys.check(), checkOf({ form: keyForm }))
    assert.equal(await keys.check(), checkOf({ form: keyForm }), 'the same value again')
    assert.ok(isKeyCheck(await keys.check()))
  }
  assert.equal(new Set([checkOf({ form: 'flat' }), checkOf({ form: 'grouped' }), checkOf({ raw: OTHER_RAW })]).size, 3)
  // without a form the one choice of the library holds
  assert.equal(await new RowKeys({ rowKey }, crypto.subtle).check(), checkOf({ form: KEY_FORM }))
  for (const k of ['', 'r/', 'r/AAAA', 'a/' + 'A'.repeat(32), 'r/' + 'A'.repeat(31), 'r/' + 'A'.repeat(33), 'r/' + 'A'.repeat(31) + '=', 'r/AAAAAAA/' + 'A'.repeat(32), 'r/' + 'A'.repeat(32) + '\n']) assert.equal(isRowKey(k), false, JSON.stringify(k))
})

test('keys: the three domains — what is authenticated for a path, a tag and the check value never begins alike, whatever the path', T, async () => {
  const inputs = []
  const spy = { sign: (alg, k, data) => { inputs.push(new TextDecoder('utf-8', { ignoreBOM: true }).decode(data)); return crypto.subtle.sign(alg, k, data) } }
  const keys = new RowKeys({ rowKey, keyForm: 'grouped' }, spy)
  await keys.check()
  const domains = { check: new Set(inputs.splice(0)), kind: new Set(), path: new Set() }
  // tags and segments that read like the other domains
  for (const tag of ['contacts', 'check:row-key/grouped', 'kind:contacts', '["contacts"]', '[']) {
    for (const k of ['check:row-key/grouped', 'kind:contacts', '["contacts"]']) {
      const address = addressText({ path: { tag, key: [k] } })
      await keys.derive(tag, address)
      for (const i of inputs.splice(0)) (i === address ? domains.path : domains.kind).add(i)
    }
  }
  assert.deepEqual([domains.check.size, domains.kind.size, domains.path.size], [1, 5, 15], 'one check, one MAC per tag, one per path')
  assert.deepEqual([...domains.check], ['check:row-key/grouped'])
  assert.ok([...domains.kind].every((i) => i.startsWith('kind:')))
  assert.ok([...domains.path].every((i) => i.startsWith('[')))
})

test('keys: a missing or unfit row key is refused when it is handed in, never replaced by a default', T, async () => {
  const unfit = {
    'no options': undefined,
    'no key': {},
    'null': { rowKey: null },
    'bytes': { rowKey: RAW },
    'text': { rowKey: 'k' },
    'an extractable key': { rowKey: await hmacKey(RAW, { extractable: true }) },
    'a key for HMAC with another hash': { rowKey: await hmacKey(RAW, { hash: 'SHA-512' }) },
    'a key that may only verify': { rowKey: await hmacKey(RAW, { usages: ['verify'] }) },
    'an AES key': { rowKey: await crypto.subtle.importKey('raw', RAW, 'AES-GCM', false, ['encrypt']) },
    'an unknown form': { rowKey, keyForm: 'none' },
    'a key of one byte': { rowKey: await hmacKey(RAW.slice(0, 1)) },
    'a key of 31 bytes': { rowKey: await hmacKey(RAW.slice(0, 31)) },
    // told by its members: not every platform makes a key whose bits fill no whole byte
    'a key of 255 bits': { rowKey: { type: 'secret', extractable: false, usages: ['sign'], algorithm: { name: 'HMAC', hash: { name: 'SHA-256' }, length: 255 } } },
  }
  for (const [label, o] of Object.entries(unfit)) assert.throws(() => new RowKeys(o, crypto.subtle), TypeError, label)
  for (const bytes of [32, 64]) assert.ok(await new RowKeys({ rowKey: await hmacKey(new Uint8Array(bytes).fill(7)) }, crypto.subtle).check(), `${bytes} bytes`)
  // an object that only looks like a key: the platform refuses it, told as a failure of the host's key
  const { type, extractable, algorithm, usages } = rowKey
  await assert.rejects(new RowKeys({ rowKey: { type, extractable, algorithm, usages } }, crypto.subtle).check(), (e) => e.name === 'InfraError' && e.code === 'key-provider')
})

// ── values ──────────────────────────────────────────────────────────────

test('values: a header in any other spelling than the one encoding, with other members or an id of the wrong shape is no envelope', () => {
  const addresses = ['["a"]', '["a","b"]', '[["a"],0,2]', '[["a"],-1,2]', '["/"]', '["\\n"]', '["\\u001f"]', '["😀"]', '["\u007f"]', '["\u2028"]', '["\ufeff"]', '["\ufeffa"]', '["__proto__","toJSON"]', '["","",""]', '["\\\\ud800"]']
  const none = [
    '', '[]', '{}', 'null', '1', '"x"', '["a",1]', '[["a"]]', '[["a"],0]', '[["a"],0,2,3]', '[[],0,2]', '[["a",1],0,2]', '[["a"],-0,2]', '[["a"],0.0,2]', '[["a"],1e0,2]',
    '[["a"],1.5,2]', '[["a"],"0",2]', '[["a"],9007199254740992,2]', '[["a"],1e999,2]', '[["a"],null,2]', '[null,0,2]', '[{"0":"a"},0,2]', ' ["a"]', '[ "a"]', '["a", "b"]',
    '["\\u0061"]', '["\\/"]', '["\\u000a"]', '["\\u000A"]', '["\\u001F"]', '["\\ud800"]', '["\\udc00","x"]', '["\\ud83d\\ude00"]', '["\\u007f"]', '["\\u2028"]', '\ufeff["a"]',
  ]
  for (const a of addresses) for (const text of ['1', '', 'a\nb', '\n']) assert.equal(sameValue(`[${a},"m.1"]\n${text}`), true, a)
  for (const a of none) assert.equal(sameValue(`[${a},"m.1"]\n1`), false, a)
  for (const id of ['"m.1"', '"x"', `"${'a'.repeat(238)}"`]) assert.equal(sameValue(`[["a"],${id}]\n1`), true, id)
  for (const id of ['""', '"a/b"', '"a b"', '"ü"', '1', 'null', '["m.1"]', '{}', `"${'a'.repeat(239)}"`, '"\\u006d.1"', '"m.1" ', '"m\\n"']) assert.equal(sameValue(`[["a"],${id}]\n1`), false, id)
  for (const v of ['', '\n', '[["a"],"m.1"]', '1', '[["a"]]\n1', '[["a"],"m.1",1]\n1', '[["a"],"m.1",null]\n1', '{"id":"m.1","path":["a"]}\n1', '\n[["a"],"m.1"]\n1', '[["a"],"m.1"] \n1', '[["a"],"m.1"]\r\n1', '[["a"],"m.1","x"]\n1', '"\n"\n1']) {
    assert.equal(sameValue(v), false, JSON.stringify(v))
  }
  // the text stands as it is, whatever is in it
  for (const text of ['"\\ud800"', '[["b"],"m.2"]\nx', '\ufeff', '{', '"'.repeat(1000)]) assert.equal(readEnvelope(envelope({ path: { tag: 'a', key: [] } }, text)).row.text, text)
})

test('values: seeded random values, whole and damaged', T, () => {
  const rnd = seeded(20260101)
  const below = (n) => Math.floor(rnd() * n)
  const units = ['a', 'Z', '0', '-', '_', '.', '/', '"', '\\', '\n', '\u0001', '\u007f', 'é', '€', '\ufeff', '😀', ',', '[', ']']
  const word = (max) => { let s = ''; for (let i = below(max + 1); i > 0; i--) s += units[below(units.length)]; return s }
  let taken = 0, refused = 0
  const see = (v) => { if (sameValue(v)) taken++; else refused++ }
  for (let i = 0; i < 20_000; i++) {
    const row = { path: { tag: word(8), key: Array.from({ length: below(3) }, () => word(12)) }, ...(rnd() < 0.2 ? { frag: { i: below(9), n: below(9) } } : {}) }
    const text = word(20), { address, value } = envelopeOf({ ...row, text }, `m.${i}`)
    assert.equal(address, addressText(row))
    assert.equal(value, envelope(row, text, `m.${i}`))
    assert.deepEqual(readEnvelope(value).row, { ...row, text })
    see(value)
    const at = below(value.length)
    see(value.slice(0, at) + units[below(units.length)] + value.slice(at + 1))
    see(value.slice(0, at))
    see(value.slice(at))
  }
  assert.ok(taken >= 20_000 && refused > 20_000, `${taken} taken, ${refused} refused`)
})

test('values: the bound of a path — at the bound it is written under any attempt id, as a plain row and as any fragment, and the largest of these is exactly what the port carries; one byte more is refused in every case, whatever the text', () => {
  assert.equal(HEADER_BYTES, 64 * 1024)
  assert.equal(HEADER_BYTES + FRAGMENT_BYTES, RECORD_LIMITS.valueBytes)
  assert.deepEqual([ENVELOPE_RESERVE, PATH_BYTES], [280, 65256])
  const most = Number.MAX_SAFE_INTEGER
  const ids = ['0', `${'f'.repeat(32)}.9`, `${'f'.repeat(32)}.10`, 'f'.repeat(238)]
  assert.equal(isAttemptId('f'.repeat(239)), false, 'no longer id exists')
  const places = [{}, { frag: { i: 0, n: 2 } }, { frag: { i: 99, n: 100 } }, { frag: { i: most, n: most } }]
  const texts = ['', '"'.repeat(FRAGMENT_BYTES)]
  for (const c of ['x', 'é', '€', '😀', '"', '\n', '\u0001']) {
    const size = bytes(JSON.stringify(c)) - 2, room = PATH_BYTES - bytes('["effects",""]')
    const path = (extra) => ({ tag: 'effects', key: [c.repeat(Math.floor(room / size)) + 'y'.repeat(room % size + extra)] })
    assert.equal(bytes(addressOf({ path: path(0) })), PATH_BYTES)
    let largest = 0
    for (const id of ids) for (const at of places) for (const text of texts) {
      const label = `${JSON.stringify(c)}, id of ${id.length}, ${JSON.stringify(at)}, text of ${text.length}`
      const full = envelopeOf({ path: path(0), ...at, text }, id)
      assert.notEqual(full, null, label)
      assert.ok(full.value === envelope({ path: path(0), ...at }, text, id) && readEnvelope(full.value) !== null, label)
      largest = Math.max(largest, bytes(full.value))
      assert.equal(envelopeOf({ path: path(1), ...at, text }, id), null, label)
      assert.equal(readEnvelope(envelope({ path: path(1), ...at }, text, id)), null, `${label}: nor is it read`)
    }
    assert.equal(largest, RECORD_LIMITS.valueBytes, JSON.stringify(c))
  }
})

test('the table: an address stands once; a change deletes and sets', () => {
  const t = new RowTable()
  assert.equal(t.add('["a"]', { key: 'k1', id: 'm.0' }), true)
  assert.equal(t.add('["a"]', { key: 'k2', id: 'm.0' }), false)
  assert.deepEqual(t.get('["a"]'), { key: 'k1', id: 'm.0' })
  t.apply({ set: [['["b"]', { key: 'k3', id: 'm.1' }]], gone: ['["a"]'] })
  assert.deepEqual([t.size, t.get('["a"]'), t.get('["b"]')], [1, undefined, { key: 'k3', id: 'm.1' }])
})

test('values and texts: every row of a generated stock', T, async () => {
  for await (const s of stocks([4], { logical: true })) {
    const rows = cut(s.hub)
    assert.ok(rows.length > 100)
    for (const r of rows) {
      const { value } = envelopeOf(r, 'm.0')
      assert.equal(value, envelope(r, r.text, 'm.0'))
      assert.ok(sameValue(value))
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
