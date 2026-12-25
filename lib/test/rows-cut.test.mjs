// rows-cut — the lossless cut of a holder state into logical rows and its join (rows-cut.ts; fine sketch "the
// holder state as rows", 12.2, 12.5, 12.6, step 4 of 12.10). The round trip is held as a class over every state the
// codec's corpus accepts, every fixture, the empty state, the delta stocks and the states their scenarios commit;
// beside it, what a flat cut would erase (review "§§4–5"), what `cut` and `join` refuse, sizes and fragments, the
// table against the inventory of state-delta.mjs, and the path encoding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { CUT, CUT_VERSION, CutError, FRAGMENT_BYTES, cut, join, pathText, fragText, fragmentsOf, rowsEqual } from '../dist/rows-cut.js'
import { CODEC, decodeState, encodeState } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { emptyState } from '../dist/state.js'
import { recordTextBytes } from '../dist/record-store.js'
import { openTuple } from '../dist/trust/continuity.js'
import { corpusCases } from './codec-corpus.mjs'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { INVENTORY } from './state-delta.mjs'

const FIXTURES = new URL('./fixtures/', import.meta.url)
const bytes = (t) => recordTextBytes(t)
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
/** an empty recognition register in the phase that holds one, as the codec accepts it */
const emptyRecognition = () => ({
  phase: 'active',
  register: { old: false, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} },
  anchors: {},
})

/** the review's boundary witness: six of 300 tuples under one relationship, 275,454 bytes (act-deltas.test.mjs); a
 *  stock of an earlier version (the start of the register pending), each tuple with the prior candidates it was
 *  opened with, the head of every relationship held before it, in the order of the heads */
function bigRelationship () {
  let s = { ...emptyState(CODEC), recognition: { phase: 'pending' } }
  for (let i = 1; i <= 300; i++) {
    const heads = s.entryOrder.heads
    const prior = Object.values(s.relationships)
      .sort((x, y) => (heads.indexOf(x.id) - heads.indexOf(y.id)) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .map((r) => r.tuples.find((t) => t.ownPairLabel === r.activeHead))
      .map((t) => ({ ownPairLabel: t.ownPairLabel, counterpartAnchor: t.counterpartAnchor }))
    s = openTuple(s, { ownPairLabel: String(i).padStart(52, 'a'), counterpartAnchor: String(i).padStart(56, 'b'), counterpartKeyAgreement: 'x' + i, relId: 'r' + i, contactId: 'c' + i }, 'k' + i, i).state
    s.relationships['r' + i].tuples[0].priorCandidates = prior
  }
  const r = s.relationships.r300
  for (let i = 299; i >= 295; i--) { r.tuples.push(...s.relationships['r' + i].tuples); s.relationships['r' + i].tuples = [] }
  return s
}

/** Walk two values side by side: the same values, and every object with the same own members in the same
 *  enumeration order, plain, all data properties. Returns the first difference or null. */
function sameObservably (a, b, at = '$') {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return `${at}: arrays differ`
    for (let i = 0; i < a.length; i++) { const d = sameObservably(a[i], b[i], `${at}[${i}]`); if (d) return d }
    return null
  }
  if (isObj(a) || isObj(b)) {
    if (!isObj(a) || !isObj(b)) return `${at}: an object and no object`
    if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return `${at}: not a plain object`
    const ka = Reflect.ownKeys(a), kb = Reflect.ownKeys(b)
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return `${at}: members or their order differ: ${JSON.stringify(ka.slice(0, 8))} / ${JSON.stringify(kb.slice(0, 8))}`
    for (const k of ka) {
      const da = Object.getOwnPropertyDescriptor(a, k), db = Object.getOwnPropertyDescriptor(b, k)
      if (!da.enumerable || !db.enumerable || !('value' in da) || !('value' in db)) return `${at}.${k}: not an enumerable data property`
      const d = sameObservably(da.value, db.value, `${at}.${k}`)
      if (d) return d
    }
    return null
  }
  return Object.is(a, b) ? null : `${at}: ${String(a)} / ${String(b)}`
}

let largest = { bytes: 0, where: '' }
/** The round trip of one state, all five properties; returns the rows. */
function roundTrip (name, s) {
  const rows = cut(s)
  const j = join(rows)
  const text = jcs(s)
  assert.equal(jcs(j), text, `${name}: jcs(join(cut(s)))`)
  const d = sameObservably(j, JSON.parse(text))
  assert.equal(d, null, `${name}: observably as JSON.parse(jcs(s))`)
  assert.equal(encodeState(j), encodeState(s), `${name}: the codec writes the same bytes`)
  assert.ok(rowsEqual(cut(j), rows), `${name}: cut(join(cut(s))) is cut(s)`)
  for (const r of rows) {
    const b = bytes(r.text)
    assert.ok(b <= FRAGMENT_BYTES, `${name}: a row of ${b} bytes`)
    if (b > largest.bytes) largest = { bytes: b, where: `${name} ${pathText(r.path)}${r.frag ? ` ${r.frag.i}/${r.frag.n}` : ''}` }
  }
  return rows
}

/** the error `fn` throws, which must be a CutError */
function refusal (fn) {
  try { fn() } catch (e) { assert.ok(e instanceof CutError, `not a CutError: ${e?.stack ?? e}`); return e }
  return null
}

let corpus
/** every state of the class: { name, state } */
const states = []
let decodeRefused = 0

// the setup runs at the top level, before any test is registered: node:test of Node 20.0.0 never runs a `before`
// hook at the top level of a file (20.0 is the smallest version the package names)
{
  corpus = []
  for await (const c of corpusCases()) corpus.push(c)
  for (const c of corpus) {
    if (!c.expect?.ok) continue
    let s
    // an encode case writes what decodeState may refuse after (a Type URI of the earlier form): no state then
    try { s = decodeState(c.via === 'decode' ? c.input() : encodeState(c.input())) } catch { decodeRefused++; continue }
    states.push({ name: c.name, state: s })
  }
  for (const f of readdirSync(FIXTURES).filter((x) => /^state-v[0-9]+.*\.json$/.test(x)).sort()) {
    try { states.push({ name: f, state: decodeState(readFileSync(new URL(f, FIXTURES), 'utf8')) }) } catch {}
  }
  // the empty state keeps the empty register; the same without it, as a state of an earlier version is opened
  states.push({ name: 'empty', state: emptyState(CODEC) })
  states.push({ name: 'empty, the start of the register pending', state: { ...emptyState(CODEC), recognition: { phase: 'pending' } } })
  for await (const s of stocks([5, 20])) {
    const tag = `${s.size}`
    states.push({ name: `${tag} hub`, state: s.hub }, { name: `${tag} peer`, state: s.peer })
    // the state each scenario commits last: the act's `next`, the object the engine hands its persistence; at 5
    // contacts (building the stock of 20 already takes most of this file's time)
    if (s.size !== 5) continue
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const commits = await run(s)
      states.push({ name: `${tag} ${name}`, state: commits.at(-1).next })
    }
  }
}

// ── the round trip as a class ──────────────────────────────────────────

test('round trip over every accepted corpus case, every fixture, the empty state, the stocks and the scenario states', (t) => {
  const accepted = corpus.filter((c) => c.expect?.ok).length
  assert.ok(states.length >= accepted - decodeRefused + 60, `${states.length} states`)
  for (const { name, state } of states) roundTrip(name, state)
  t.diagnostic(`${states.length} states (${accepted - decodeRefused} accepted corpus cases, ${decodeRefused} written but refused on decode); largest row text ${largest.bytes} bytes: ${largest.where}`)
})

// ── what a flat cut would erase ────────────────────────────────────────

const MAPS = CUT.filter((p) => p.kind === 'map' || p.kind === 'map2')
const ARRAYS = CUT.filter((p) => p.shape === 'array')

test('every map of the table, present and empty, is a marker row; without its marker the join refuses', () => {
  const s = { ...emptyState(CODEC), recognition: emptyRecognition() }
  const rows = roundTrip('empty maps', s)
  for (const p of MAPS) {
    const marker = rows.filter((r) => r.path.tag === p.tag)
    assert.deepEqual(marker.map((r) => [r.path.key, r.text]), [[[], '{}']], p.tag)
    const without = rows.filter((r) => r.path.tag !== p.tag)
    assert.equal(refusal(() => join(without))?.code, 'missing', p.tag)
  }
})

test('an empty inner map of messages.records keeps a marker at [outer]: { x: {} } and an emptied inner map of a real label survive', () => {
  const s = emptyState(CODEC)
  s.messages.records = { x: {} }
  const rows = roundTrip('records x', s)
  assert.deepEqual(rows.filter((r) => r.path.tag === 'messages.records').map((r) => [r.path.key, r.text]), [[['x'], '{}']])
  assert.deepEqual(join(rows).messages.records, { x: {} })
  const c = corpus.find((x) => x.name.startsWith('empty-inner-map/messages.records.<label>@') && x.via === 'decode')
  assert.equal(c.expect.ok, true)
  const real = decodeState(c.input())
  const label = Object.keys(real.messages.records).find((k) => Object.keys(real.messages.records[k]).length === 0)
  assert.ok(label)
  assert.deepEqual(join(roundTrip('emptied label', real)).messages.records[label], {})
})

test('an absent optional part has no row; a present and empty one has its rows', () => {
  const absent = { ...emptyState(CODEC), recognition: { phase: 'pending' } }, present = emptyState(CODEC)
  assert.deepEqual(present.recognition, emptyRecognition(), 'the empty state keeps the empty register')
  const ra = roundTrip('absent', absent), rp = roundTrip('present', present)
  // (the phase is always there; the register and the anchors are the optional part)
  assert.deepEqual(ra.filter((r) => r.path.tag.startsWith('recognition.')).map((r) => r.path.tag), ['recognition.phase'])
  assert.equal(rp.filter((r) => r.path.tag.startsWith('recognition.')).length, 6)
  assert.deepEqual(join(ra).recognition, { phase: 'pending' })
  assert.deepEqual(join(rp).recognition, emptyRecognition())
  // a present part is complete: one of its rows gone is refused, all of them gone is absence
  assert.equal(refusal(() => join(rp.filter((r) => r.path.tag !== 'recognition.register.old')))?.path, '$.recognition.register.old')
})

test('the empty array in every array value row', () => {
  const rows = roundTrip('empty arrays', emptyState(CODEC))
  for (const p of ARRAYS) {
    if (p.optional) continue
    assert.deepEqual(rows.filter((r) => r.path.tag === p.tag).map((r) => r.text), ['[]'], p.tag)
  }
  const j = join(rows)
  for (const p of ARRAYS.filter((x) => !x.optional)) assert.deepEqual(p.at.reduce((v, k) => v[k], j), [], p.tag)
})

test('__proto__, constructor, "" and "123" as a key, in every map where the codec accepts it, keep their place and order', () => {
  const special = corpus.filter((c) => c.kind === 'special-key' && c.expect?.ok && c.via === 'decode')
  const keys = { proto: '__proto__', constructor: 'constructor', empty: '', numeric: '123' }
  const seen = new Set()
  for (const c of special) {
    const [, site, kname] = c.name.match(/^special-key\/(.+)\.(proto|constructor|empty|numeric)@/)
    const p = CUT.find((x) => x.tag === site)
    assert.ok(p, site)
    const s = decodeState(c.input())
    const j = join(roundTrip(c.name, s))
    const m = p.at.reduce((v, k) => v[k], j)
    assert.ok(Object.hasOwn(m, keys[kname]), `${c.name}: an own member`)
    assert.equal(Object.getPrototypeOf(m), Object.prototype)
    seen.add(site)
  }
  // all four keys at once in one map, against the parsed text's order (integer-like first)
  const s = emptyState(CODEC)
  s.encounter.designators = {}
  for (const k of ['b', '__proto__', '', 'constructor', '123', 'a', '7']) put(s.encounter.designators, k, 'c-' + k)
  const j = join(roundTrip('all special keys', s))
  assert.deepEqual(Object.keys(j.encounter.designators), ['7', '123', '', '__proto__', 'a', 'b', 'constructor'])
  // the maps the corpus has an entry to copy in (an empty map in every base has no special-key case)
  assert.equal(seen.size, new Set(special.map((c) => c.name.split('/')[1].replace(/\.(proto|constructor|empty|numeric)@.*$/, ''))).size)
  assert.ok(seen.size >= 20, `${seen.size} maps with special keys`)
})

test('arrays keep their order: the corpus cases of another order that the codec accepts', () => {
  const order = corpus.filter((c) => c.kind === 'order' && c.expect?.ok)
  assert.ok(order.length >= 4)
  for (const c of order) {
    const input = c.input()
    const s = c.via === 'decode' ? decodeState(input) : input
    roundTrip(c.name, s)
  }
})

// ── what cut refuses ───────────────────────────────────────────────────

/** per kind: what `cut` catches, and what it leaves to the codec (a matter inside an entry, not of shape) */
const LEFT_TO_CODEC = {
  'unknown-field': /^unknown-field\/[^@]+\.<entry>@/, // a field inside an entry: the entry is carried whole
  // a value row whose top the table does not fix: `register.community` is null or a record, its form the codec's
  'record-to-array': /^record-to-array\/register\.community@/,
  'array-to-record': null,
  exotic: null,
  'remove-field': null,
}

test('cut refuses the shapes the codec refuses, at the path the codec names; what is inside an entry is left to the codec', (t) => {
  const counts = {}
  for (const kind of Object.keys(LEFT_TO_CODEC)) {
    const cases = corpus.filter((c) => c.kind === kind && c.via === 'encode' && c.expect && !c.expect.ok)
    assert.ok(cases.length > 0, kind)
    const n = (counts[kind] = { refused: 0, caught: 0, left: 0 })
    for (const c of cases) {
      n.refused++
      const input = c.input()
      const e = refusal(() => cut(input))
      if (e) {
        n.caught++
        if (c.expect.code === 'not-json') assert.equal(e.code, 'not-json', c.name)
        else assert.equal(e.path, c.expect.path, `${c.name}: ${e.message}`)
        assert.equal(e.kind, e.code === 'unknown-member' ? 'unknown' : 'malformed')
        continue
      }
      n.left++
      assert.ok(LEFT_TO_CODEC[kind]?.test(c.name), `${c.name} passes cut and is not a kind left to the codec`)
      assert.equal(jcs(join(cut(input))), jcs(input), c.name)
    }
  }
  t.diagnostic(JSON.stringify(counts))
  assert.ok(counts['unknown-field'].left > 0 && counts['unknown-field'].caught > 0)
  for (const k of ['array-to-record', 'exotic', 'remove-field']) assert.equal(counts[k].left, 0, k)
})

test('no corpus case passes cut and join and differs after the round trip', () => {
  // the accepted ones are the class above; here every case the codec refuses
  let passed = 0
  for (const c of corpus.filter((x) => !x.expect?.ok)) {
    let input = c.input()
    if (typeof input === 'string') { try { input = JSON.parse(input) } catch { continue } }
    let back
    try { back = join(cut(input)) } catch (e) { assert.ok(e instanceof CutError, `${c.name}: ${e}`); continue }
    passed++
    assert.equal(jcs(back), jcs(input), c.name)
  }
  assert.ok(passed > 0)
})

test('nothing a state can contain makes cut throw anything but a CutError; unknown is reported after malformed', () => {
  const s = () => emptyState(CODEC)
  const revoked = Proxy.revocable({}, {}); revoked.revoke()
  const inputs = [
    undefined, null, 1, 'x', [], new Map(), Object.create(Array.prototype), revoked.proxy,
    { ...s(), contacts: revoked.proxy },
    { ...s(), contacts: new Proxy({}, { ownKeys () { throw new Error('boom') } }) },
    Object.defineProperty(s(), 'lastWhen', { get () { return 1 }, enumerable: true }),
    { ...s(), acts: { a: { get x () { throw new Error('getter') } } } },
    { ...s(), acts: { a: 1n } },
    { ...s(), acts: { ['\ud800']: { actId: '\ud800' } } },
    { ...s(), messages: { ...s().messages, records: { x: [] } } },
    { ...s(), messages: { ...s().messages, ready: new Set() } },
    { ...s(), register: { ...s().register, devices: [] } },
  ]
  for (const [i, x] of inputs.entries()) assert.ok(refusal(() => cut(x)), `input ${i} passes`)
  // a null-prototype state is a plain record: accepted (jcs accepts it too)
  assert.equal(jcs(join(cut(Object.assign(Object.create(null), s())))), jcs(s()))
  // an accessor is named as one (it is never invoked: its value would be read anew each time)
  let calls = 0
  const got = refusal(() => cut(Object.defineProperty(s(), 'lastWhen', { get () { calls++; return 1 }, enumerable: true })))
  assert.deepEqual([got.code, got.path, calls], ['not-json', '$.lastWhen', 0])
  assert.match(got.message, /an accessor/)
  // unknown and malformed together: the malformed one
  assert.equal(refusal(() => cut({ ...s(), extra: 1, lastWhen: undefined })).code, 'not-json')
  const u = refusal(() => cut({ ...s(), extra: 1 }))
  assert.deepEqual([u.code, u.kind, u.path], ['unknown-member', 'unknown', '$.extra'])
  assert.equal(refusal(() => cut(s(), 4)).code, 'version-unknown')
  for (const v of [1, 2]) assert.equal(refusal(() => cut(s(), v)).code, 'version-unknown', `version ${v}, before this one: no reader`)
  assert.equal(CUT_VERSION, 3)
})

// ── what join refuses ──────────────────────────────────────────────────

const recognitionFixture = () => decodeState(readFileSync(new URL('state-v17-recognition.json', FIXTURES), 'utf8'))
const edit = (rows, fn) => { const out = rows.map((r) => ({ path: { tag: r.path.tag, key: [...r.path.key] }, ...(r.frag ? { frag: { ...r.frag } } : {}), text: r.text })); fn(out); return out }
const code = (rows) => refusal(() => join(rows))?.code

test('join refuses each single edit of a valid cut it can see, and says what it cannot see', () => {
  const s = recognitionFixture()
  const rows = cut(s)
  const at = (tag, key0) => rows.findIndex((r) => r.path.tag === tag && (key0 === undefined || r.path.key[0] === key0))
  const contact = rows[at('contacts')]
  assert.ok(contact && contact.path.key.length === 1)
  // a required singleton removed
  assert.equal(refusal(() => join(rows.filter((r) => r.path.tag !== 'commitSeq')))?.path, '$.commitSeq')
  // a map entry removed: not detectable here, the result lacks the entry (completeness is the tree's, later)
  const less = join(rows.filter((r) => r !== contact))
  assert.equal(Object.hasOwn(less.contacts, contact.path.key[0]), false)
  // a row twice
  assert.equal(code([...rows, contact]), 'duplicate')
  // a marker beside entries, of a map and of an inner map
  assert.equal(code([...rows, { path: { tag: 'contacts', key: [] }, text: '{}' }]), 'contradiction')
  const rec = rows.find((r) => r.path.tag === 'messages.records' && r.path.key.length === 2)
  assert.ok(rec)
  assert.equal(code([...rows, { path: { tag: 'messages.records', key: [rec.path.key[0]] }, text: '{}' }]), 'contradiction')
  // an unknown tag; with a malformed row beside it, the malformed one is reported
  const u = refusal(() => join([...rows, { path: { tag: 'contacts2', key: ['x'] }, text: '{}' }]))
  assert.deepEqual([u.code, u.kind], ['unknown-tag', 'unknown'])
  assert.equal(code([...rows, { path: { tag: 'contacts2', key: ['x'] }, text: '{}' }].filter((r) => r.path.tag !== 'codec')), 'missing')
  // key segments: one too many, one too few
  assert.equal(code(edit(rows, (o) => { o[at('contacts')].path.key.push('x') })), 'key-count')
  assert.equal(code(edit(rows, (o) => { o[at('commitSeq')].path.key.push('x') })), 'key-count')
  assert.equal(code(edit(rows, (o) => { o[at('contacts')].path.key = [] })), 'not-marker')
  assert.equal(code(edit(rows, (o) => { o[rows.indexOf(rec)].path.key.pop() })), 'not-marker')
  // the text not in canonical form
  assert.equal(code(edit(rows, (o) => { o[at('contacts')].text = ' ' + o[at('contacts')].text })), 'not-canonical')
  assert.equal(code(edit(rows, (o) => { o[at('contacts')].text = o[at('contacts')].text.replace('{', `{"id":"x",`) })), 'not-canonical')
  assert.equal(code(edit(rows, (o) => { const v = JSON.parse(o[at('contacts')].text); o[at('contacts')].text = JSON.stringify(Object.fromEntries(Object.entries(v).reverse())) })), 'not-canonical')
  assert.equal(code(edit(rows, (o) => { o[at('lastWhen')].text += '.0' })), 'not-canonical')
  assert.equal(code(edit(rows, (o) => { o[at('lastWhen')].text = 'x' })), 'not-canonical')
  // an entry under another key where the table names an id field; and where it names none, it is taken as written
  assert.equal(code(edit(rows, (o) => { o[at('contacts')].path.key = [contact.path.key[0] + '-x'] })), 'id-differs')
  const eff = at('effects')
  assert.ok(eff >= 0)
  const moved = join(edit(rows, (o) => { o[eff].path.key = ['moved'] }))
  assert.ok(Object.hasOwn(moved.effects, 'moved'))
  // the version
  assert.equal(code(rows), undefined, 'the unedited cut joins')
  assert.equal(refusal(() => join(rows, 4))?.code, 'version-unknown')
  assert.equal(refusal(() => join(rows, 2))?.code, 'version-unknown')
})

test('join refuses fragments that are incomplete, duplicated, swapped, re-cut, or counted otherwise', () => {
  const s = bigRelationship()
  const rows = cut(s)
  const frags = rows.map((r, i) => [r, i]).filter(([r]) => r.frag)
  assert.equal(frags.length, 2)
  const [i0, i1] = frags.map(([, i]) => i)
  assert.equal(code(rows.filter((_, i) => i !== i1)), 'fragment')
  assert.equal(code([...rows, rows[i1]]), 'duplicate')
  assert.equal(code(edit(rows, (o) => { o[i0].frag.i = 1; o[i1].frag.i = 0 })), 'fragment')
  assert.equal(code(edit(rows, (o) => { o[i1].text = o[i0].text.slice(-1) + o[i1].text; o[i0].text = o[i0].text.slice(0, -1) })), 'fragment')
  assert.equal(code(edit(rows, (o) => { o[i0].frag.n = 3 })), 'fragment')
  assert.equal(code(edit(rows, (o) => { o[i0].frag.n = 3; o[i1].frag.n = 3 })), 'fragment')
  assert.equal(code(edit(rows, (o) => { o[i1].frag.i = 2 })), 'fragment')
  // a plain row over the bound, and a small text as one "fragment" of one
  assert.equal(code(edit(rows, (o) => { o[i0].text += o[i1].text; delete o[i0].frag; o.splice(i1, 1) })), 'fragment')
  assert.equal(code(edit(rows, (o) => { o[0].frag = { i: 0, n: 1 } })), 'fragment')
})

test('nothing a row list can contain makes join throw anything but a CutError', () => {
  const rows = cut(emptyState(CODEC))
  const revoked = Proxy.revocable({}, {}); revoked.revoke()
  const lists = [
    undefined, null, 'x', {}, [null], [1], [{}], [{ path: null, text: '1' }], [{ path: { tag: 1, key: [] }, text: '1' }],
    [{ path: { tag: 'codec', key: 'x' }, text: '1' }], [{ path: { tag: 'codec', key: [1] }, text: '1' }], [{ path: { tag: 'codec', key: [] }, text: 1 }],
    [{ path: { tag: 'codec', key: [] }, text: '\ud800' }], [{ path: { tag: 'codec', key: [] }, frag: { i: '0', n: 2 }, text: '1' }],
    [{ path: { tag: 'codec', key: [] }, frag: null, text: '1' }], [revoked.proxy], [...rows, revoked.proxy],
    [{ get path () { throw new Error('getter') }, text: '1' }],
  ]
  for (const [i, l] of lists.entries()) assert.ok(refusal(() => join(l)), `list ${i} passes`)
})

// ── sizes ──────────────────────────────────────────────────────────────

test('the review\'s relationship of 275,454 bytes is two fragments within the bound and joins back to the same bytes', () => {
  const s = bigRelationship()
  const rows = roundTrip('relationship 275,454', s)
  const r300 = rows.filter((r) => r.path.tag === 'relationships' && r.path.key[0] === 'r300')
  assert.deepEqual(r300.map((r) => r.frag), [{ i: 0, n: 2 }, { i: 1, n: 2 }])
  assert.ok(r300.every((r) => bytes(r.text) <= FRAGMENT_BYTES))
  assert.equal(bytes(r300[0].text), FRAGMENT_BYTES)
  assert.equal(r300.map((r) => r.text).join(''), jcs(s.relationships.r300))
  assert.equal(bytes(jcs(join(rows).relationships.r300)), 275_454)
})

test('a text of exactly the bound is one row, one byte more two fragments, never cut inside a code point', () => {
  const L = FRAGMENT_BYTES
  // the profile row: {"body":"<body>","revision":"0"}, 26 bytes around the body
  const profileRows = (body) => cut({ ...emptyState(CODEC), profile: { body, revision: '0' } }).filter((r) => r.path.tag === 'profile')
  for (const ch of ['a', 'é', '€', '😀']) {
    const w = bytes(ch)
    const exact = 'a'.repeat(L - 26 - w) + ch
    const one = profileRows(exact)
    assert.equal(one.length, 1, ch)
    assert.equal(one[0].frag, undefined)
    assert.equal(bytes(one[0].text), L)
    const more = profileRows('a' + exact)
    assert.deepEqual(more.map((r) => r.frag), [{ i: 0, n: 2 }, { i: 1, n: 2 }], ch)
    // the code point across the bound: it opens the second fragment
    const across = profileRows('a'.repeat(L - 9 - 1) + ch)
    if (w > 1) {
      assert.equal(bytes(across[0].text), L - 1, ch)
      assert.ok(across[1].text.startsWith(ch), ch)
    }
    for (const rs of [one, more, across]) {
      assert.ok(rs.every((r) => bytes(r.text) <= L && r.text.isWellFormed()))
      roundTrip(`bound ${ch}`, { ...emptyState(CODEC), profile: JSON.parse(rs.map((r) => r.text).join('')) })
    }
  }
  assert.deepEqual(fragmentsOf('x'), ['x'])
})

// ── the table and the inventory ────────────────────────────────────────

/** what CUT says beyond INVENTORY (state-delta.mjs): the JSON form at the top of a value row. The rows, kinds,
 *  keys, id fields and optional parts are the inventory's, one for one; the tags equal today's dotted paths. */
const REFINEMENTS = {
  array: ['register.labels', 'register.lineage', 'addresses.tombstones', 'entryOrder.heads', 'joining.surfaced', 'joining.declined', 'messages.ready', 'messages.blocked', 'own.legacy'],
  record: ['profile', 'register.devices', 'recognition.register.facts', 'recognition.register.rest'],
}

test('the table and the inventory agree, with the refinements named', () => {
  const inv = new Map(INVENTORY.map((r) => [r.path, r]))
  assert.equal(CUT.length, INVENTORY.length)
  for (const p of CUT) {
    const r = inv.get(p.tag)
    assert.ok(r, `${p.tag} is in the table and not in the inventory`)
    assert.equal(p.at.join('.'), p.tag, 'a tag is today\'s dotted path')
    assert.equal(p.kind, r.kind, p.tag)
    assert.equal(p.id, r.id, p.tag)
    assert.equal(p.optional, r.optional === true, p.tag)
    const shape = Object.entries(REFINEMENTS).find(([, tags]) => tags.includes(p.tag))?.[0]
    assert.equal(p.shape, shape, p.tag)
  }
  for (const path of inv.keys()) assert.ok(CUT.some((p) => p.tag === path), `${path} is in the inventory and not in the table`)
})

test('a state with a root field or a wrapper member the table does not know is refused (no new field is dropped silently)', () => {
  const wrappers = [...new Set(CUT.flatMap((p) => p.at.slice(0, -1).map((_, i) => p.at.slice(0, i + 1).join('.'))))]
  assert.ok(wrappers.includes('recognition.register'))
  for (const w of ['', ...wrappers]) {
    const s = { ...emptyState(CODEC), recognition: emptyRecognition() }
    const o = w === '' ? s : w.split('.').reduce((v, k) => v[k], s)
    o.added = []
    const e = refusal(() => cut(s))
    assert.deepEqual([e?.code, e?.path], ['unknown-member', w === '' ? '$.added' : `$.${w}.added`], w)
  }
})

// ── the path encoding ──────────────────────────────────────────────────

test('pathText is injective and reads back; fragment texts never meet each other or a path text', () => {
  const atoms = ['', '/', '"', ',', '[', ']', '\\', '.', 'a', 'é', '😀', '\u0000', '"]', '","']
  const texts = []
  const paths = []
  for (const tag of atoms) {
    paths.push({ tag, key: [] })
    for (const a of atoms) {
      paths.push({ tag, key: [a] })
      for (const b of atoms) paths.push({ tag, key: [a, b] }, { tag, key: [a + b] })
    }
  }
  for (const p of paths) {
    const t = pathText(p)
    assert.deepEqual(JSON.parse(t), [p.tag, ...p.key])
    texts.push(t)
  }
  const distinct = new Set(paths.map((p) => JSON.stringify([p.tag, ...p.key])))
  assert.equal(new Set(texts).size, distinct.size)
  const frags = paths.flatMap((p) => [[0, 2], [1, 2], [0, 3], [2, 3]].map(([i, n]) => fragText(p, { i, n })))
  assert.equal(new Set(frags).size, distinct.size * 4)
  const all = new Set(texts)
  for (const f of frags) assert.equal(all.has(f), false)
})

// ── what the review of #410 found, each as a class ─────────────────────

/** what an entrance gives for an input: 'ok', or the code and class of a CutError; anything else fails the test */
function outcome (fn) {
  try { fn(); return 'ok' } catch (e) {
    if (e instanceof CutError) return `${e.kind}:${e.code}`
    assert.fail(`not a CutError: ${Object.prototype.toString.call(e)}`)
  }
}
/** a value thrown that cannot be formatted: no message, no prototype, no toString */
const odd = () => Object.create(null)
const hostile = () => {
  const revoked = Proxy.revocable({}, {}); revoked.revoke()
  return {
    null: null, undefined, zero: 0, nan: NaN, text: 'x', surrogate: '\ud800', array: [], record: {}, bool: true, big: 1n, fn: () => 1, symbol: Symbol('s'),
    'proxy get': new Proxy({}, { get () { throw odd() } }),
    'proxy ownKeys': new Proxy({}, { ownKeys () { throw odd() } }),
    'proxy descriptor': new Proxy({ a: 1 }, { getOwnPropertyDescriptor () { throw odd() } }),
    'proxy prototype': new Proxy({}, { getPrototypeOf () { throw odd() } }),
    revoked: revoked.proxy,
    'throwing getter': Object.defineProperty({}, 'a', { get () { throw odd() }, enumerable: true }),
    cycle: (() => { const c = {}; c.self = c; return c })(),
    'cycle array': (() => { const c = []; c.push(c); return c })(),
  }
}

test('review 1: join reads every row once; a key that answers differently on a second read loses no entry', () => {
  const base = cut(emptyState(CODEC)).filter((r) => r.path.tag !== 'outbox')
  let reads = 0
  const tricky = []
  Object.defineProperty(tricky, 0, { get () { return reads++ === 0 ? 'second' : 1 }, enumerable: true, configurable: true })
  const j = join([...base, { path: { tag: 'outbox', key: ['1'] }, text: '"a"' }, { path: { tag: 'outbox', key: tricky }, text: '"b"' }])
  assert.deepEqual(Object.keys(j.outbox), ['1', 'second'])
  assert.deepEqual([j.outbox['1'], j.outbox.second], ['a', 'b'])
  assert.equal(reads, 1)
  // every field of every row answers once with the truth, then with something else: the join is the truth
  const s = recognitionFixture()
  const counts = new Map()
  const once = (o, name) => new Proxy(o, {
    get (t, k) {
      const n = (counts.get(`${name}.${String(k)}`) ?? 0) + 1
      counts.set(`${name}.${String(k)}`, n)
      if (n > 1 && (k === 'text' || k === 'tag' || k === '0' || k === 'i' || k === 'n')) return k === 'text' ? '"other"' : k === 'tag' ? 'contacts' : k === '0' ? 'other' : 0
      return Reflect.get(t, k)
    },
  })
  const rows = cut(s).map((r, i) => once({ path: once({ tag: r.path.tag, key: once([...r.path.key], `${i}.key`) }, `${i}.path`), ...(r.frag ? { frag: once({ ...r.frag }, `${i}.frag`) } : {}), text: r.text }, `${i}`))
  assert.equal(jcs(join(rows)), jcs(s))
  const twice = [...counts].filter(([, n]) => n > 1).map(([k]) => k)
  assert.deepEqual(twice, [])
})

test('review 1, the class: two rows that land on the same member of the joined state are refused', () => {
  const rows = cut(recognitionFixture())
  const contact = rows.find((r) => r.path.tag === 'contacts')
  const rec = rows.find((r) => r.path.tag === 'messages.records' && r.path.key.length === 2)
  const same = (r) => ({ path: { tag: r.path.tag, key: [...r.path.key] }, ...(r.frag ? { frag: { ...r.frag } } : {}), text: r.text })
  assert.equal(code([...rows, same(contact)]), 'duplicate', 'the same path twice, as equal copies')
  assert.equal(code([...rows, { ...same(contact), frag: { i: 0, n: 2 } }]), 'duplicate', 'a row and a fragment of one path')
  assert.equal(code([...rows, { path: { tag: 'contacts', key: [] }, text: '{}' }]), 'contradiction', 'a marker and entries')
  assert.equal(code([...rows, { path: { tag: 'messages.records', key: [rec.path.key[0]] }, text: '{}' }]), 'contradiction', 'an inner marker and entries under it')
  const big = cut(bigRelationship())
  const f = big.filter((r) => r.frag)
  assert.equal(code([...big.filter((r) => !r.frag), same(f[0]), { ...same(f[1]), frag: { i: 1, n: 3 } }]), 'fragment', 'fragments of two counts')
})

test('review 2: the classification is one verdict: unknown only for a well-formed row whose tag is unknown', () => {
  const base = cut(emptyState(CODEC)).filter((r) => r.path.tag !== 'effects')
  const entry = '{"ack":null,"expiresAt":1}'
  const forms = {
    'well-formed': (tag) => ({ path: { tag, key: ['x'] }, text: entry }),
    'not JSON': (tag) => ({ path: { tag, key: ['x'] }, text: 'not JSON' }),
    'not canonical': (tag) => ({ path: { tag, key: ['x'] }, text: ' ' + entry }),
    'broken path': (tag) => ({ path: { tag, key: [1] }, text: entry }),
    'broken frag': (tag) => ({ path: { tag, key: ['x'] }, frag: { i: 0, n: 1 }, text: entry }),
    'frag no number': (tag) => ({ path: { tag, key: ['x'] }, frag: { i: 'x', n: 2 }, text: entry }),
    'lone surrogate in the text': (tag) => ({ path: { tag, key: ['x'] }, text: '"\ud800"' }),
    'lone surrogate in the key': (tag) => ({ path: { tag, key: ['\ud800'] }, text: entry }),
  }
  const got = {}
  for (const [tagName, tag] of [['unknown', 'future'], ['known', 'effects']]) {
    // a known row goes where the base has no effects; an unknown one beside a complete cut
    const rest = tagName === 'known' ? base : cut(emptyState(CODEC))
    for (const [form, row] of Object.entries(forms)) got[`${tagName} / ${form}`] = outcome(() => join([...rest, row(tag)])).split(':')[0]
  }
  got['unknown / surrogate in the tag'] = outcome(() => join([...cut(emptyState(CODEC)), { path: { tag: 'f\ud800', key: [] }, text: '{}' }])).split(':')[0]
  const want = {}
  for (const tagName of ['unknown', 'known']) for (const form of Object.keys(forms)) want[`${tagName} / ${form}`] = 'malformed'
  want['unknown / well-formed'] = 'unknown'
  want['known / well-formed'] = 'ok'
  want['unknown / surrogate in the tag'] = 'malformed'
  assert.deepEqual(got, want)
  // the canonical control stays unknown, and a malformed row anywhere else wins over it
  assert.equal(outcome(() => join([...cut(emptyState(CODEC)), { path: { tag: 'future', key: [] }, text: '{}' }])), 'unknown:unknown-tag')
  assert.equal(outcome(() => join([...cut(emptyState(CODEC)), { path: { tag: 'future', key: [] }, text: 'not JSON' }])), 'malformed:not-canonical')
  // cut: an unknown member that is no JSON is malformed; one that is JSON is unknown
  for (const [name, v] of Object.entries({ number: 1, record: { a: [1] } })) assert.equal(outcome(() => cut({ ...emptyState(CODEC), extra: v })), 'unknown:unknown-member', name)
  for (const [name, v] of Object.entries({ big: 1n, fn: () => 1, undefinedInside: { a: undefined }, surrogate: '\ud800' })) {
    assert.equal(outcome(() => cut({ ...emptyState(CODEC), extra: v })).split(':')[0], 'malformed', name)
  }
  // the version: unknown whatever its type
  for (const v of [undefined, null, '1', 1.5, NaN, -1, 0, 1, 2, 4, Symbol('v'), {}, 1n, hostile()['proxy get'], hostile().revoked]) {
    if (v === undefined) continue
    assert.equal(outcome(() => cut(emptyState(CODEC), v)), 'unknown:version-unknown', String(typeof v))
    assert.equal(outcome(() => join(cut(emptyState(CODEC)), v)), 'unknown:version-unknown', String(typeof v))
  }
})

test('review 3: nothing a state or a row list can contain makes cut or join throw anything but a CutError', () => {
  // the reproductions: a thrown value that cannot be formatted, at both entrances
  assert.equal(outcome(() => cut(new Proxy({}, { ownKeys () { throw odd() } }))).split(':')[0], 'malformed')
  assert.equal(outcome(() => cut(new Proxy({}, { getPrototypeOf () { throw odd() } }))).split(':')[0], 'malformed')
  assert.equal(outcome(() => join([{ get path () { throw odd() }, text: '1' }])).split(':')[0], 'malformed')
  // every hostile value at the root, at every wrapper and at every part of the table, and inside a map
  const places = [[], ...new Set(CUT.flatMap((p) => p.at.map((_, i) => p.at.slice(0, i + 1).join('.'))))].map((p) => (Array.isArray(p) ? p : p.split('.')))
  let n = 0
  for (const at of places) {
    for (const [name, v] of Object.entries(hostile())) {
      const s = { ...emptyState(CODEC), recognition: emptyRecognition() }
      let target = s
      if (at.length === 0) target = v
      else { let o = s; for (const k of at.slice(0, -1)) { o[k] = { ...o[k] }; o = o[k] } o[at.at(-1)] = v }
      outcome(() => cut(target)); n++
      if (at.length > 0 && CUT.some((p) => p.tag === at.join('.') && (p.kind === 'map' || p.kind === 'map2'))) {
        const s2 = { ...emptyState(CODEC), recognition: emptyRecognition() }
        let o = s2; for (const k of at.slice(0, -1)) { o[k] = { ...o[k] }; o = o[k] }
        o[at.at(-1)] = { k: v }
        outcome(() => cut(s2)); n++
      }
      void name
    }
  }
  assert.ok(n > 1000)
  // every hostile value in every field of a row, and as the row and the list themselves
  const rows = cut(emptyState(CODEC))
  const row = { path: { tag: 'effects', key: ['x'] }, frag: { i: 0, n: 2 }, text: '{}' }
  for (const [name, v] of Object.entries(hostile())) {
    outcome(() => join(v))
    outcome(() => join([...rows, v]))
    for (const field of ['path', 'frag', 'text']) outcome(() => join([...rows, { ...row, [field]: v }]))
    for (const field of ['tag', 'key']) outcome(() => join([...rows, { ...row, path: { ...row.path, [field]: v } }]))
    outcome(() => join([...rows, { ...row, path: { ...row.path, key: [v] } }]))
    for (const field of ['i', 'n']) outcome(() => join([...rows, { ...row, frag: { ...row.frag, [field]: v } }]))
    void name
  }
  for (const [i, n2] of [[-1, 2], [0, -2], [0, Number.MAX_SAFE_INTEGER], [2 ** 53, 2], [0.5, 2], [0, Infinity]]) {
    assert.equal(outcome(() => join([...rows, { ...row, frag: { i, n: n2 } }])).split(':')[0], 'malformed', `${i}/${n2}`)
  }
  // frozen and sealed inputs work
  const deepFreeze = (o) => { if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o) } return o }
  const s = recognitionFixture()
  const frozen = deepFreeze(structuredClone(s))
  assert.equal(jcs(join(cut(frozen))), jcs(s))
  assert.equal(jcs(join(cut(Object.seal(structuredClone(s))))), jcs(s))
  assert.equal(jcs(join(deepFreeze(cut(s).map((r) => ({ ...r }))))), jcs(s))
})

test('review (CodeRabbit): join holds a value row to the shape the table names, as cut does', () => {
  const rows = cut(emptyState(CODEC))
  const swap = (tag, text) => rows.map((r) => (r.path.tag === tag ? { ...r, text } : r))
  assert.equal(outcome(() => join(swap('profile', '[]'))), 'malformed:not-object')
  assert.equal(outcome(() => join(swap('register.labels', '{}'))), 'malformed:not-array')
  for (const p of CUT.filter((x) => x.shape && !x.optional)) {
    assert.equal(outcome(() => join(swap(p.tag, p.shape === 'array' ? '{}' : '[]'))).split(':')[0], 'malformed', p.tag)
    assert.equal(outcome(() => join(swap(p.tag, '1'))).split(':')[0], 'malformed', p.tag)
  }
})

// ── review 4: cut takes a value over once ──────────────────────────────

/** A deep proxy that answers every question about every object truthfully once and falsely afterwards (no keys,
 *  no member), and never lets a member be read by `get`. `asked` counts the questions asked twice. */
function onceOnly (value, asked = { twice: 0, got: 0 }) {
  const wrap = (v) => {
    if (v === null || typeof v !== 'object') return v
    let keys = 0
    const seen = new Set()
    return new Proxy(v, {
      ownKeys (t) { if (++keys > 1) { asked.twice++; return Array.isArray(t) ? ['length'] : [] } return Reflect.ownKeys(t) },
      getOwnPropertyDescriptor (t, k) {
        const d = Reflect.getOwnPropertyDescriptor(t, k)
        if (k === 'length' && Array.isArray(t)) return d
        if (seen.has(k)) { asked.twice++; return undefined }
        seen.add(k)
        return d === undefined || !('value' in d) ? d : { ...d, value: wrap(d.value) }
      },
      get (t, k, r) { if (typeof k === 'string') asked.got++; return Reflect.get(t, k, r) },
    })
  }
  return { state: wrap(value), asked }
}

test('review 4: cut takes every value over once; an enumeration that changes on a later read loses nothing', () => {
  // the review's reproduction: the fourth enumeration of the profile leaves its body out
  let calls = 0
  const profile = new Proxy({ body: 'hello', revision: '0' }, { ownKeys (t) { return ++calls === 4 ? ['revision'] : Reflect.ownKeys(t) } })
  const back = join(cut({ ...emptyState(CODEC), profile }))
  assert.deepEqual(back.profile, { body: 'hello', revision: '0' })
  assert.equal(calls, 1, 'the profile is enumerated once')
  // the class: every object of a state, at every depth, answers once
  const plain = { ...bigRelationship(), recognition: emptyRecognition(), profile: { body: { a: [1, { b: 'x', c: [[], {}] }], 2: null }, revision: '0' } }
  const text = encodeState(decodeState(JSON.stringify(plain)))
  for (const s of [JSON.parse(text), ...states.slice(0, 40).map((x) => JSON.parse(jcs(x.state)))]) {
    const { state, asked } = onceOnly(s)
    const rows = cut(state)
    assert.ok(rowsEqual(rows, cut(s)), 'the rows of the state itself')
    assert.deepEqual(asked, { twice: 0, got: 0 }, 'nothing is asked twice, no member is read by get')
  }
})

test('review 4: an accessor inside a value is refused and never run; a read that fails is unreadable; what is no JSON is not-json, at its path', () => {
  const at = (profileBody) => outcome(() => cut({ ...emptyState(CODEC), profile: { body: profileBody, revision: '0' } }))
  let ran = 0
  const getter = (o, k) => Object.defineProperty(o, k, { get () { ran++; return 1 }, enumerable: true, configurable: true })
  assert.equal(outcome(() => cut({ ...emptyState(CODEC), profile: getter({ revision: '0' }, 'body') })), 'malformed:not-json')
  assert.equal(at(getter({}, 'a')), 'malformed:not-json')
  assert.equal(at([getter({}, 'a')]), 'malformed:not-json')
  assert.equal(at(getter([], '0')), 'malformed:not-json')
  assert.equal(ran, 0, 'no getter ran')
  const throwing = (trap) => new Proxy({}, { [trap] () { throw Object.create(null) } })
  for (const trap of ['ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf']) {
    const inner = trap === 'getOwnPropertyDescriptor' ? new Proxy({ a: 1 }, { getOwnPropertyDescriptor () { throw Object.create(null) } }) : throwing(trap)
    assert.equal(outcome(() => cut({ ...emptyState(CODEC), profile: inner })), 'malformed:unreadable', `profile, ${trap}`)
    assert.equal(at(inner), 'malformed:unreadable', `inside, ${trap}`)
    assert.equal(at([[inner]]), 'malformed:unreadable', `in a list, ${trap}`)
  }
  // eslint-disable-next-line no-sparse-arrays
  for (const [name, v] of Object.entries({ hole: [1, , 3], undefinedInList: [undefined], bigint: [1n], fn: { f () {} }, nan: [NaN], infinity: { x: Infinity }, surrogate: ['\ud800'], surrogateKey: { '\ud800': 1 }, date: new Date(0), map: new Map(), boxed: [Object('x')], symbolKey: { [Symbol('s')]: 1 }, hidden: Object.defineProperty({}, 'a', { value: 1, enumerable: false }) })) {
    assert.equal(at(v), 'malformed:not-json', name)
  }
  const cycle = { a: {} }; cycle.a.back = cycle
  assert.equal(at(cycle), 'malformed:not-json')
  const shared = { x: 1 }
  assert.deepEqual(join(cut({ ...emptyState(CODEC), profile: { body: [shared, shared, { s: shared }], revision: '0' } })).profile.body, [{ x: 1 }, { x: 1 }, { s: { x: 1 } }], 'the same object twice is no cycle')
  assert.equal(Object.is(JSON.parse(cut({ ...emptyState(CODEC), profile: { body: -0, revision: '0' } }).find((r) => r.path.tag === 'profile').text).body, 0), true)
})

// ── review 5: what would vanish in the text is refused on the original; every refusal is a CutError ──

test('review 5: a list with a member that is no element is refused, and a nesting deeper than the stack carries is a CutError; ordinary lists and profiles cut as before', () => {
  const withLabels = (labels) => { const s = emptyState(CODEC); s.register = { ...s.register, labels }; return s }
  const nested = (n, leaf = []) => { let v = leaf; for (let i = 0; i < n; i++) v = [v]; return v }
  const nestedRecords = (n) => { let v = {}; for (let i = 0; i < n; i++) v = { a: v }; return v }
  const base = emptyState(CODEC)
  assert.ok(Array.isArray(base.register.labels), 'register.labels is a list')
  // a name or a symbol on a list: encodeState refuses such a state; cut must not write the list without it
  const named = ['a', 'b']; named.extra = 'lost'
  const symbolic = ['a', 'b']; symbolic[Symbol('s')] = 'lost'
  const hidden = Object.defineProperty(['a'], 'extra', { value: 1, enumerable: false })
  for (const [name, labels] of Object.entries({ named, symbolic, hidden })) {
    assert.equal(outcome(() => cut(withLabels(labels))), 'malformed:not-json', name)
  }
  // the same inside a value, at any depth, and in a map entry
  const inner = [1]; inner.extra = 1
  assert.equal(outcome(() => cut({ ...base, profile: { body: { a: [[inner]] }, revision: '0' } })), 'malformed:not-json')
  // deep nesting: a CutError, never a RangeError, as a part, inside a part, as lists and as records
  for (const [name, body] of Object.entries({ lists: nested(5000), records: nestedRecords(5000), deeper: nested(200000) })) {
    const got = outcome(() => cut({ ...base, profile: { body, revision: '0' } }))
    assert.equal(got, 'malformed:not-json', name)
  }
  assert.equal(outcome(() => cut(withLabels(nested(5000)))), 'malformed:not-json')
  // join: a row text nested that deep is refused as a CutError too
  const rows = cut(base).map((r) => (r.path.tag === 'profile' ? { path: r.path, text: `{"body":${'['.repeat(200000)}${']'.repeat(200000)},"revision":"0"}` } : r))
  assert.match(outcome(() => join(rows)), /^malformed:/)
  // what is ordinary stays: a regular list, a nested but shallow one, a normal profile
  const ok = { ...withLabels(['x', 'y', 'z']), profile: { body: { name: 'A', tags: ['a', ['b', { c: [] }]], deep: nested(50, 'leaf') }, revision: '3' } }
  roundTrip('review 5, ordinary', ok)
  assert.deepEqual(join(cut(ok)).register.labels, ['x', 'y', 'z'])
  assert.deepEqual(join(cut(ok)).profile, JSON.parse(jcs(ok.profile)))
})

// ── what join refuses, cut refuses: the id of an entry ─────────────────

test('cut refuses an entry whose id member is not its key, with the code join uses, by the one check both call', () => {
  const s = emptyState(CODEC)
  for (const p of CUT.filter((x) => x.id !== undefined)) {
    const at = (v) => { const c = structuredClone(s); let o = c; for (const k of p.at.slice(0, -1)) o = o[k]; o[p.at.at(-1)] = { k: v }; return c }
    for (const v of [{ [p.id]: 'other' }, {}, [], 1, null]) assert.equal(outcome(() => cut(at(v))), `malformed:id-differs`, `${p.tag} ${JSON.stringify(v)}`)
    const rows = cut(at({ [p.id]: 'k' }))
    assert.equal(join(rows)[p.at[0]] !== undefined, true, p.tag)
  }
})
