// The rows of the lists that name every relationship, of the pairs at rest and of the facts of recognition (rows-cut.ts:
// the kinds `set`, `chain` and `flags`, the section "the facts of recognition"). What must hold:
//
//   - every state the codec admits comes back: drawn ones, every fixture of every codec, stocks of earlier versions whose
//     tuples keep the candidates they were opened with. The rows are held against a second statement of the same cut,
//     written here and in state-delta.mjs (`factsBy`);
//   - no candidates and the empty list of them stay apart, a tuple named and not held stays so, a pair at rest that was
//     woken stays both, every order stays;
//   - rows of a list that are not exactly one chain are refused, at `join` and at the opening of a stock;
//   - two entries never share a path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { CUT, CutError, FACTS, cut, isList, join, pathText } from '../dist/rows-cut.js'
import { diff } from '../dist/rows-diff.js'
import { CODEC, decodeState, encodeState } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { emptyState } from '../dist/state.js'
import { InfraError, seedKeys } from '../dist/index.js'
import { InMemoryRecordStore, createLogicalEngine, logicalStock, scriptedEntropy } from '../dist/testing.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { RowKeys } from '../dist/rows-key.js'
import { PATH_BYTES } from '../dist/rows-envelope.js'
import { ResumeRoom, moved, rowsIn } from '../dist/resume-room.js'
import { writeLogicalStock } from '../dist/rows-logical.js'
import { byName, factsBy } from './state-delta.mjs'
import { admitted, edit, emptyRecognition, generator, mutate, rng } from './rows-generator.mjs'
import { contentsOf, key, record, rewriteRooted, under } from './rows-logical-fixture.mjs'
import { pendingOf, stockOf, hub, WHEN } from './rows-per-act-fixture.mjs'
import { besideRows, sizeOf } from './resume-budget-fixture.mjs'

const T = { timeout: 300_000 }
const FIXTURES = new URL('./fixtures/', import.meta.url)
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const LISTS = CUT.filter((p) => isList(p) && p.kind !== 'flags'), R1 = 'recognition.register.rest', REST = R1.split('.')
/** the tags of all rows this file is about */
const OURS = (tag) => CUT.some((p) => p.tag === tag && isList(p)) || tag.startsWith(`${FACTS}.`)
const get = (s, at) => at.reduce((v, k) => v?.[k], s)
const refusal = (fn) => { try { fn() } catch (e) { assert.ok(e instanceof CutError, `not a CutError: ${e?.stack ?? e}`); return `${e.kind}:${e.code}` } return 'ok' }

/** The rows of the lists and of the facts of `s` as this test states them: path text to row text. */
function stated (s) {
  const out = new Map(), row = (tag, k, v) => out.set(JSON.stringify([tag, ...k]), jcs(v))
  for (const p of LISTS) {
    const xs = get(s, p.at)
    if (!xs.length) row(p.tag, [], {})
    for (const [i, x] of xs.entries()) row(p.tag, [x], p.kind === 'set' ? true : i ? xs[i - 1] : null)
  }
  const f = s.recognition.register?.facts
  if (f) {
    for (const side of ['tuples', 'pairs']) {
      const es = Object.entries(factsBy(side, f))
      if (!es.length) row(`${FACTS}.${side}`, [], {})
      for (const [k, e] of es) row(`${FACTS}.${side}`, [k], e)
    }
    row(`${FACTS}.chainHeads`, [], f.chainHeads)
    const rest = Object.entries(byName(get(s, REST)))
    if (!rest.length) row(R1, [], {})
    for (const [k, e] of rest) row(R1, [k], e)
  }
  return out
}
const seen = { states: 0, noList: 0, emptyList: 0, list: 0, chained: 0, united: 0, unsorted: 0, dormantAwake: 0, lapsedAwake: 0, resting: 0 }
function roundTrip (s, what, { codec = true } = {}) {
  const rows = cut(s), back = join(rows)
  assert.equal(jcs(back) === jcs(s), true, `${what}: join(cut(s)) is s`)
  if (codec) assert.equal(encodeState(back) === encodeState(s), true, `${what}: the same stored text`)
  const mine = new Map(rows.filter((r) => OURS(r.path.tag)).map((r) => [pathText(r.path), r.text]))
  if (rows.every((r) => r.frag === undefined)) assert.deepEqual([...mine].sort(([a], [b]) => byText(a, b)), [...stated(s)].sort(([a], [b]) => byText(a, b)), `${what}: the rows`)
  seen.states++
  const f = s.recognition.register?.facts
  if (f) for (const t of f.tuples) { const c = f.candidates[t]; seen[c === undefined ? 'noList' : c.length ? 'list' : 'emptyList']++ }
  if (f) { seen.chained += Object.keys(f.chained).length; seen.united += f.united.length }
  if (f) { const { dormant, lapsed, awake } = get(s, REST); for (const q of [...dormant, ...lapsed]) seen[!awake.includes(q) ? 'resting' : dormant.includes(q) ? 'dormantAwake' : 'lapsedAwake']++ }
  for (const p of LISTS) { const xs = get(s, p.at); if (xs.some((x, i) => i && xs[i - 1] > x)) seen.unsorted++ }
  return rows
}
const reset = () => { for (const k of Object.keys(seen)) seen[k] = 0 }

// ── the round trip ─────────────────────────────────────────────────────

test('lists: every fixture of every codec, migrated, and both holders of every stock of the earlier rule', T, (t) => {
  reset()
  const codecs = new Set(), refused = []
  const read = (dir) => readdirSync(new URL(dir, FIXTURES)).filter((f) => f.endsWith('.json')).sort().map((f) => [f, JSON.parse(readFileSync(new URL(dir + f, FIXTURES), 'utf8'))])
  for (const [f, j] of read('./').filter(([f]) => f.startsWith('state-v'))) {
    let s
    try { s = decodeState(JSON.stringify(j)) } catch (e) { refused.push(`${f}: ${e.code}`); continue }
    codecs.add(j.codec)
    roundTrip(s, f)
  }
  for (const [f, j] of read('./recognition-legacy/')) for (const [who, x] of Object.entries(j.holders)) { codecs.add(x.codec); roundTrip(decodeState(JSON.stringify(x)), `${f} ${who}`) }
  // (the one the codec itself refuses: a document type in the form of an earlier library)
  assert.deepEqual(refused, ['state-v3-lib-0.8.json: codec-type-uri'])
  assert.deepEqual([...codecs].sort((a, b) => a - b), Array.from({ length: CODEC - 2 }, (_, i) => i + 3), 'every codec that can be read')
  assert.ok(seen.states >= 75)
  t.diagnostic(JSON.stringify(seen))
})

test('lists: stocks of an earlier version, whose tuples keep the candidates they were opened with, before and after the start of the register', T, async (t) => {
  reset()
  for (const n of [1, 5, 20, 60]) {
    const old = pendingOf(await stockOf(n))
    roundTrip(old, `${n}, pending`)
    const { H } = await hub(old, 'earlier')
    await H.h.resume(WHEN)
    const s = await H.snapshot()
    assert.equal(Object.keys(s.recognition.register.facts.candidates).length, n, 'every tuple keeps its list')
    roundTrip(s, `${n}, started`)
  }
  assert.ok(seen.emptyList === 4 && seen.list === 82, JSON.stringify(seen))
  t.diagnostic(JSON.stringify(seen))
})

/** A state the codec admits, drawn over `base`: every list in an order of its own, the facts with lists, empty lists and
 *  none, pairs owed, united, acknowledged and chained, at rest and woken. */
function drawn (base, R, pairRecord) {
  const s = structuredClone(base), some = (xs, p) => xs.filter(() => R.next() < p), mix = (xs) => xs.map((x) => [R.next(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1])
  const labels = Object.values(s.relationships).flatMap((r) => r.tuples.map((q) => q.ownPairLabel)), p = R.next()
  s.entryOrder.heads = mix(some(s.entryOrder.heads, 0.8))
  s.register.labels = mix([...some(s.register.labels, 0.9), ...some(['', '+', 'a', '__proto__', 'é', '10', '9', '"', '\\'], 0.3)])
  s.addresses.tombstones = mix(some(['z1', 'z10', 'z9', '', 'constructor'], p))
  s.messages.ready = some([...labels, ''], p).sort(byText)
  s.messages.blocked = some(['b', 'B', '__proto__', ...labels], p).sort(byText)
  const f = { tuples: some(labels, 0.8).sort(byText), candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }
  const others = (x) => (R.next() < 0.3 ? [] : some(f.tuples.filter((y) => y !== x), 0.4))
  for (const x of mix(f.tuples)) { if (R.next() < p) f.candidates[x] = others(x); if (R.next() < 0.4) f.probes[x] = others(x) }
  f.gone = some(f.tuples, 0.3); f.chainHeads = some(f.tuples, 0.3)
  const register = { old: R.next() < 0.1, facts: f, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} }
  for (const a of f.tuples) for (const b of f.tuples) {
    if (!(a < b)) continue
    const pair = `${a}+${b}`
    if (R.next() < 0.2) f.chained[pair] = R.pick([a, b])
    if (register.old || R.next() < 0.7) continue
    f.owed[pair] = R.pick([[a], [b], [a, b]])
    register.pairs[pair] = { ...structuredClone(pairRecord), out: { artifact: 'x', docs: [], flight: null, tried: null } }
    if (R.next() < 0.5) { f.united.push(pair); Object.assign(register.pairs[pair], { held: { revision: '1', body: 'x' }, answered: 1 }) }
    if (R.next() < 0.4) f.acknowledged.push(pair)
    if (R.next() < 0.5) continue
    register.rest[R.pick(['dormant', 'lapsed'])].push(pair)
    if (R.next() < 0.5) { register.rest.awake.push(pair); register.pairs[pair].woke = 1 }
  }
  for (const xs of [f.united, f.acknowledged, ...Object.values(register.rest)]) xs.sort(byText)
  s.recognition = R.next() < 0.05 ? { phase: 'pending' } : { phase: 'active', register, anchors: {} }
  return s
}
const PAIR = Object.values(decodeState(readFileSync(new URL('state-v17-recognition.json', FIXTURES), 'utf8')).recognition.register.pairs)[0]

test('lists: 1,500 states drawn that the codec admits; the diff between each and the next is the difference of their rows', T, async (t) => {
  reset()
  const R = rng(4), bases = [await stockOf(1), await stockOf(4), await stockOf(9), emptyState(CODEC)]
  const room = new ResumeRoom({ bytes: 1, rows: 1 }, { bytes: 1, rows: 1 }, {}, 0)
  let before = null
  for (let i = 0; i < 1500; i++) {
    const s = decodeState(encodeState(drawn(R.pick(bases), R, PAIR)))
    const rows = roundTrip(s, `state ${i}`), now = new Map(rows.map((r) => [pathText(r.path), r.text]))
    if (before !== null) {
      const d = diff(before.s, s), at = new Map(before.rows)
      // the room of a tick and a resume counts the same rows of the lists and the facts, but for the markers of empty ones
      const counted = room.changed(before.s, s).filter(([path]) => OURS(path.slice(0, 2).join('.')) || path.join('.').startsWith(`${FACTS}.`) || path.join('.').startsWith(`${R1}.`))
      const written = d.changes.map((c) => (c.op === 'put' ? c.rows[0].path : c.path)).filter((q) => OURS(q.tag) && (q.key.length || q.tag === `${FACTS}.chainHeads`))
      // (a register is never given up again: such a step is none of the library's, and the room counts it as one row)
      if (before.s.recognition.phase === 'pending' || s.recognition.phase === 'active') assert.deepEqual(counted.map(([path]) => path.join('.')).sort(byText), written.map((q) => [q.tag, ...q.key].join('.')).sort(byText), `state ${i}: the room`)
      for (const c of d.changes) if (c.op === 'put') { assert.notEqual(at.get(pathText(c.rows[0].path)), c.rows[0].text); at.set(pathText(c.rows[0].path), c.rows[0].text) } else at.delete(pathText(c.path))
      assert.equal(jcs([...at].sort(([a], [b]) => byText(a, b))) === jcs([...now].sort(([a], [b]) => byText(a, b))), true, `state ${i}: the diff`)
      assert.equal(jcs(d.state) === jcs(s), true, `state ${i}: the snapshot`)
    }
    before = { s: admitted(s), rows: now }
  }
  assert.ok(Object.values(seen).every((n) => n > 250), JSON.stringify(seen))
  t.diagnostic(JSON.stringify(seen))
})

test('lists: histories of any change the cut takes, those the codec refuses among them', T, (t) => {
  reset()
  let refused = 0
  for (let seed = 1; seed <= 40; seed++) {
    const R = rng(seed), g = generator(R)
    let s = { ...emptyState(CODEC), recognition: emptyRecognition() }
    for (let k = 0; k < 40; k++) {
      const next = mutate(s, R, g)
      if (refusal(() => cut(next)) !== 'ok') { refused++; continue }
      s = next
      roundTrip(s, `seed ${seed}, step ${k}`, { codec: false })
    }
  }
  assert.ok(seen.states > 1200)
  t.diagnostic(`${JSON.stringify(seen)}, ${refused} refused by the cut`)
})

// ── the three delicate places ──────────────────────────────────────────

const facts = (over) => { const s = { ...emptyState(CODEC), recognition: emptyRecognition() }; Object.assign(s.recognition.register.facts, over); return s }

test('facts: no candidates and an empty list of them, no probe kept and one that names nothing, are four different rows, and come back so', () => {
  const s = facts({ tuples: ['a', 'b', 'c', 'd'], candidates: { b: [], d: ['a'] }, probes: { c: [], d: [] } })
  const rows = roundTrip(s, 'missing and empty')
  assert.deepEqual(rows.filter((r) => r.path.tag === `${FACTS}.tuples`).map((r) => [r.path.key[0], r.text]), [
    ['a', '{"gone":false,"held":true}'], ['b', '{"candidates":[],"gone":false,"held":true}'],
    ['c', '{"gone":false,"held":true,"probes":[]}'], ['d', '{"candidates":["a"],"gone":false,"held":true,"probes":[]}'],
  ])
  const f = join(rows).recognition.register.facts
  assert.deepEqual([Object.keys(f.candidates), Object.keys(f.probes)], [['b', 'd'], ['c', 'd']])
  // the step from one to the other is one row
  for (const [a, b] of [[{}, { a: [] }], [{ a: [] }, {}]]) for (const name of ['candidates', 'probes']) {
    const d = diff(admitted(facts({ tuples: ['a'], [name]: a })), facts({ tuples: ['a'], [name]: b }))
    assert.deepEqual(d.changes.map((c) => [c.op, c.rows.length, c.rows[0].path.key]), [['put', 1, ['a']]])
    assert.deepEqual(d.state.recognition.register.facts[name], b)
  }
})

test('facts: a tuple or a pair that is named and not held stays named and not held', () => {
  const s = facts({ tuples: ['a'], candidates: { x: ['a'] }, probes: { y: [] }, gone: ['z'], owed: { 'a+b': ['a'] }, chained: { 'c+d': 'c' }, united: ['e+f'], acknowledged: ['g+h'] })
  const rows = roundTrip(s, 'not held', { codec: false })
  assert.deepEqual(rows.filter((r) => r.path.tag === `${FACTS}.tuples`).map((r) => [r.path.key[0], JSON.parse(r.text).held]), [['a', true], ['x', false], ['y', false], ['z', false]])
  assert.deepEqual(rows.filter((r) => r.path.tag === `${FACTS}.pairs`).map((r) => [r.path.key[0], JSON.parse(r.text)]), [
    ['a+b', { united: false, acknowledged: false, owed: ['a'] }], ['c+d', { united: false, acknowledged: false, chained: 'c' }],
    ['e+f', { united: true, acknowledged: false }], ['g+h', { united: false, acknowledged: true }],
  ])
  assert.deepEqual(join(rows).recognition.register.facts.tuples, ['a'])
  // the codec refuses each of the three, on what the rows join to as on the state; held, it takes them
  const refused = (x) => { try { decodeState(jcs(x)); return 'ok' } catch (e) { assert.equal(e.name, 'StateCodecError'); return `${e.code} ${e.path}` } }
  for (const [over, at] of [[{ candidates: { x: ['a'] } }, 'candidates.x'], [{ probes: { x: [] } }, 'probes.x'], [{ gone: ['x'] }, 'gone[0]']]) {
    const unheld = facts({ tuples: ['a'], ...over })
    assert.deepEqual([unheld, join(cut(unheld))].map(refused), [`shape $.${FACTS}.${at}`, `shape $.${FACTS}.${at}`])
    assert.equal(refused(join(cut(facts({ tuples: ['a', 'x'], ...over })))), 'ok')
  }
})

test('rest: an entry says each of the three lists by itself; a pair at rest that was woken stands in two, and comes back so', () => {
  const pair = (woke) => ({ ...structuredClone(PAIR), woke, held: null, answered: null, sign: null, wakeAt: null, closed: null, out: { artifact: 'x', docs: [], flight: null, tried: null } })
  const qs = ['a+b', 'a+c', 'a+d', 'b+c'], owed = Object.fromEntries(qs.map((q) => [q, ['a', 'b', 'c', 'd'].filter((x) => q.includes(x))]))
  const at = (rest, records = Object.fromEntries(qs.map((q) => [q, pair(1)]))) => { const s = facts({ tuples: ['a', 'b', 'c', 'd'], owed }); Object.assign(s.recognition.register, { rest, pairs: records }); return s }
  const rest = { dormant: ['a+b', 'a+c'], lapsed: ['a+d', 'b+c'], awake: ['a+c', 'b+c'] }
  const rowsOfRest = (rows) => rows.filter((r) => r.path.tag === R1).map((r) => [...r.path.key, r.text])
  const rows = roundTrip(at(rest), 'all four')
  assert.deepEqual(rowsOfRest(rows), [
    ['a+b', '{"awake":false,"dormant":true,"lapsed":false}'], ['a+c', '{"awake":true,"dormant":true,"lapsed":false}'],
    ['a+d', '{"awake":false,"dormant":false,"lapsed":true}'], ['b+c', '{"awake":true,"dormant":false,"lapsed":true}'],
  ])
  assert.deepEqual(join(rows).recognition.register.rest, rest)
  assert.deepEqual(rowsOfRest(roundTrip(at({ dormant: [], lapsed: [], awake: [] }), 'none')), [['{}']])
  // what the codec refuses is cut and joined as it stands, and refused there: awake and not at rest, and at rest both ways
  for (const odd of [{ dormant: [], lapsed: [], awake: ['a+b'] }, { dormant: ['a+b'], lapsed: ['a+b'], awake: [] }]) {
    const back = join(roundTrip(at(odd), 'odd', { codec: false }))
    assert.deepEqual(back.recognition.register.rest, odd)
    assert.throws(() => decodeState(jcs(back)), (e) => e.name === 'StateCodecError' && e.path.startsWith(`$.${R1}`))
  }
  // going to rest, woken, the sending done, coming back (woken or not): one row each, beside others at rest
  const steps = [[], ['dormant'], ['dormant', 'awake'], ['dormant'], [], ['lapsed'], ['lapsed', 'awake'], []]
  const withPair = (lists) => Object.fromEntries(Object.entries({ dormant: ['a+c'], lapsed: ['b+c'], awake: [] }).map(([k, xs]) => [k, lists.includes(k) ? ['a+b', ...xs] : xs]))
  const kinds = steps.slice(1).map((lists, i) => {
    const d = diff(admitted(at(withPair(steps[i]))), at(withPair(lists)))
    assert.deepEqual(d.state.recognition.register.rest, withPair(lists))
    assert.deepEqual(d.changes.map((c) => [c.path.tag, ...c.path.key]), [[R1, 'a+b']])
    return d.changes[0].op
  })
  assert.deepEqual(kinds, ['put', 'put', 'put', 'del', 'put', 'put', 'del'])
  // the first and the last at rest: beside the row, the marker
  const none = at({ dormant: [], lapsed: [], awake: [] }), one = at({ dormant: ['a+b'], lapsed: [], awake: [] })
  for (const [a, b] of [[none, one], [one, none]]) assert.deepEqual(diff(admitted(a), b).changes.map((c) => c.path.key).sort(), [[], ['a+b']])
})

test('rest: beside the rows a room counts, a commit that names the first pair at rest or lets the last go has no row but the marker of none, which the budget tests leave out; from each of the three lists, both ways', () => {
  const pair = { ...structuredClone(PAIR), woke: 1, held: null, answered: null, sign: null, wakeAt: null, closed: null, out: { artifact: 'x', docs: [], flight: null, tried: null } }
  const qs = ['a+b', 'a+c'], owed = { 'a+b': ['a', 'b'], 'a+c': ['a', 'c'] }
  const at = (rest) => { const s = facts({ tuples: ['a', 'b', 'c'], owed }); Object.assign(s.recognition.register, { rest: { dormant: [], lapsed: [], awake: [], ...rest }, pairs: Object.fromEntries(qs.map((q) => [q, pair])) }); return s }
  const none = {}, steps = []
  for (const list of ['dormant', 'lapsed', 'awake']) steps.push([`none to one in ${list}`, none, { [list]: ['a+b'] }, 1], [`one to two in ${list}`, { [list]: ['a+b'] }, { [list]: ['a+b', 'a+c'] }, 1], [`none to two in ${list}`, none, { [list]: ['a+b', 'a+c'] }, 2])
  steps.push(['one from dormant to lapsed', { dormant: ['a+b'] }, { lapsed: ['a+b'] }, 1], ['none to none', none, none, 0])
  let markers = 0
  for (const [what, from, to, pairs] of steps) for (const [dir, a, b] of [['there', from, to], ['back', to, from]]) {
    const before = at(a), next = at(b), written = sizeOf(before, next).rows
    const marker = (Object.keys(byName(before.recognition.register.rest)).length === 0) !== (Object.keys(byName(next.recognition.register.rest)).length === 0)
    if (marker) markers++
    assert.equal(written, pairs + (marker ? 1 : 0), `${what}, ${dir}: the rows the diff writes and removes`)
    assert.equal(besideRows({ before, next, logical: { rows: written } }, { rows: pairs }), 0, `${what}, ${dir}: beside the pairs`)
  }
  assert.equal(markers, 12, 'the marker came or went')
})

test('lists: what a list cannot say in rows is refused by the cut and by the diff, never written as another list', () => {
  const base = admitted({ ...emptyState(CODEC), recognition: emptyRecognition() })
  const both = (at, v) => { const s = edit(base, at, () => v), a = refusal(() => cut(s)); assert.equal(refusal(() => diff(base, s)), a, at.join('.')); return a }
  for (const p of LISTS) {
    assert.equal(both(p.at, ['b', 'a']), p.kind === 'set' ? 'malformed:element' : 'ok', p.tag)
    for (const v of [['a', 'a'], ['a', 1], [null], [['a']]]) assert.equal(both(p.at, v), 'malformed:element', p.tag)
    assert.equal(both(p.at, { 0: 'a' }), 'malformed:not-array', p.tag)
  }
  for (const name of ['tuples', 'gone', 'united', 'acknowledged']) {
    for (const v of [['b', 'a'], ['a', 'a'], [1]]) assert.equal(both([...FACTS.split('.'), name], v), 'malformed:element', name)
    assert.equal(both([...FACTS.split('.'), name], {}), 'malformed:not-array', name)
  }
  for (const name of ['dormant', 'lapsed', 'awake']) {
    for (const v of [['b', 'a'], ['a', 'a'], [1]]) assert.equal(both([...REST, name], v), 'malformed:element', name)
    assert.equal(both([...REST, name], {}), 'malformed:not-array', name)
  }
  assert.deepEqual([both(REST, []), both(REST, { dormant: [], lapsed: [] }), both([...REST, 'more'], [])], ['malformed:not-object', 'malformed:missing', 'unknown:unknown-member'])
  for (const name of ['candidates', 'probes', 'owed', 'chained']) assert.equal(both([...FACTS.split('.'), name], []), 'malformed:not-object', name)
  assert.equal(both([...FACTS.split('.'), 'chainHeads'], {}), 'malformed:not-array')
  // the lists inside an entry are carried as they stand: their order is the codec's to judge
  roundTrip(facts({ tuples: ['a'], candidates: { a: ['z', 'b', 'b'] }, chainHeads: ['z', 'a'] }), 'inner order', { codec: false })
  assert.equal(both([...FACTS.split('.'), 'more'], []), 'unknown:unknown-member')
})

test('facts and sets: an entry of another form is refused by the join; an unknown member of it is unknown', () => {
  const rows = cut(facts({ tuples: ['a'], owed: { 'a+b': ['a'] } }))
  const join1 = (tag, k, text) => refusal(() => join([...rows.filter((r) => r.path.tag !== tag), { path: { tag, key: [k] }, text }]))
  const T1 = `${FACTS}.tuples`, P1 = `${FACTS}.pairs`
  assert.equal(join1(T1, 'a', '{"gone":false,"held":true}'), 'ok')
  for (const text of ['{"gone":false,"held":false}', '{"held":true}', '{"gone":false}', '{"gone":false,"held":1}', '{"gone":null,"held":true}', '{}', '[]', 'null', 'true']) assert.equal(join1(T1, 'a', text), 'malformed:entry-form', text)
  for (const text of ['{"acknowledged":false,"united":false}', '{"owed":["a"]}', '{"acknowledged":false,"owed":["a"]}', '{"acknowledged":"","united":true}']) assert.equal(join1(P1, 'a+b', text), 'malformed:entry-form', text)
  assert.equal(join1(T1, 'a', '{"gone":false,"held":true,"later":1}'), 'unknown:unknown-member')
  assert.equal(join1(T1, 'a', '{"gone":false,"held":false,"later":1}'), 'unknown:unknown-member')
  for (const text of ['{"awake":false,"dormant":false,"lapsed":false}', '{"awake":true}', '{"dormant":true,"lapsed":false}', '{"awake":1,"dormant":true,"lapsed":false}', '{}', 'true']) assert.equal(join1(R1, 'a+b', text), 'malformed:entry-form', text)
  assert.equal(join1(R1, 'a+b', '{"awake":true,"dormant":true,"lapsed":false}'), 'ok')
  for (const said of [true, false]) assert.equal(join1(R1, 'a+b', `{"awake":false,"dormant":${said},"lapsed":false,"later":1}`), 'unknown:unknown-member')
  for (const tag of ['messages.ready', 'messages.blocked']) for (const [text, want] of [['true', 'ok'], ['false', 'malformed:entry-form'], ['null', 'malformed:entry-form'], ['1', 'malformed:entry-form'], ['"a"', 'malformed:entry-form']]) assert.equal(join1(tag, 'a', text), want, text)
})

// ── the chain ──────────────────────────────────────────────────────────

/** what is done to the rows of a chain a, b, c, d, by element: the predecessor it names (undefined: the row is gone);
 *  and what the refusal says of it */
const BROKEN = {
  'the first row missing': [{ a: undefined }, /no row/],
  'a row in the middle missing': [{ b: undefined }, /no row/],
  'two rows naming one predecessor': [{ c: 'a' }, /two elements/],
  'two rows naming one predecessor, none left out': [{ d: 'b' }, /two elements/],
  'two first rows': [{ c: null }, /second first/],
  'no first row: every row in a cycle': [{ a: 'd' }, /a cycle/],
  'a cycle beside the chain': [{ c: 'd', d: 'c' }, /a cycle/],
  'a row that names itself': [{ d: 'd' }, /a cycle/],
  'a row that names an absent one': [{ c: 'x' }, /no row/],
  'an extra row that names an absent one': [{ x: 'y' }, /no row/],
  'an extra row that names one that has a successor': [{ x: 'a' }, /two elements/],
  'an extra first row': [{ x: null }, /second first/],
  'an extra row that names no text': [{ x: 1 }, /names its predecessor/],
  'an extra row that says what a set says': [{ x: true }, /names its predecessor/],
}
const CHAINS = LISTS.filter((p) => p.kind === 'chain').map((p) => p.tag)

test('chain: rows that are not one chain over all of them are refused by the join', () => {
  assert.deepEqual(CHAINS, ['register.labels', 'addresses.tombstones', 'entryOrder.heads'])
  for (const tag of CHAINS) {
    const at = tag.split('.'), s = edit(emptyState(CODEC), at, () => ['a', 'b', 'c', 'd']), rest = cut(s).filter((r) => r.path.tag !== tag)
    const chain = { a: null, b: 'a', c: 'b', d: 'c' }
    const joined = (m) => join([...rest, ...Object.entries(m).filter(([, v]) => v !== undefined).map(([k, v]) => ({ path: { tag, key: [k] }, text: jcs(v) }))])
    assert.deepEqual(get(joined(chain), at), ['a', 'b', 'c', 'd'])
    for (const [what, [change, why]] of Object.entries(BROKEN)) {
      assert.match(refusal(() => joined({ ...chain, ...change })), /^malformed:(chain|entry-form)$/, `${tag}: ${what}`)
      assert.throws(() => joined({ ...chain, ...change }), why, `${tag}: ${what}`)
    }
    // what no join can see: the last rows missing, or one more at the end. The root of the rows does (below)
    assert.deepEqual(get(joined({ ...chain, d: undefined }), at), ['a', 'b', 'c'])
    assert.deepEqual(get(joined({ ...chain, x: 'd' }), at), ['a', 'b', 'c', 'd', 'x'])
  }
  // every list of up to four elements in every arrangement of predecessors: taken exactly where it is one chain
  let taken = 0, refused = 0
  const names = ['a', 'b', 'c', 'd'], rest = cut(emptyState(CODEC)).filter((r) => r.path.tag !== 'entryOrder.heads')
  for (let n = 1; n <= 4; n++) for (let c = 0; c < (n + 1) ** n; c++) {
    const before = names.slice(0, n).map((_, i) => [null, ...names.slice(0, n)][Math.floor(c / (n + 1) ** i) % (n + 1)])
    const got = refusal(() => join([...rest, ...before.map((b, i) => ({ path: { tag: 'entryOrder.heads', key: [names[i]] }, text: jcs(b) }))]))
    // one first, and from every element the way back ends there without meeting anything twice, each predecessor once
    const once = new Set(before).size === n && before.includes(null)
    const back = names.slice(0, n).every((_, i) => { let k = 0; for (let x = names[i]; x !== null && k <= n; k++) x = before[names.indexOf(x)]; return k <= n })
    assert.equal(got === 'ok', once && back, jcs(before))
    if (got === 'ok') taken++; else refused++
  }
  assert.deepEqual([taken, refused], [1 + 2 + 6 + 24, 2 + 9 + 64 + 625 - 33])
})

const keys = seedKeys(new Uint8Array(64).fill(5))
const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
/** rows of any chain as given, by a commit past the engine; `rooted`: with the root of the head made right for them */
const engineOn = (stock, n, modules = []) => createLogicalEngine({ keys, entropy: ent(n) }, modules, {}, { ...under, stock })
const setLists = { name: 'l', commands: { 'l.set': { human: true, apply: (s, _p, xs) => ({ state: { ...s, register: { ...s.register, labels: xs }, entryOrder: { ...s.entryOrder, heads: xs }, addresses: { ...s.addresses, tombstones: xs } } }) } } }

test('chain: a stock whose rows are not one chain is refused at the opening as damaged, also with a root made right for them; nothing is written', T, async () => {
  const root = (e) => /differ from the root/.test(e.message)
  for (const tag of CHAINS) {
    for (const [what, [change]] of [...Object.entries(BROKEN), ['the last row missing', [{ d: undefined }]], ['an extra row at the end', [{ x: 'd' }]]]) {
      for (const rooted of [false, true]) {
        const stock = logicalStock(), { engine } = await engineOn(stock, 1, [setLists])
        assert.equal((await engine.act('l.set', ['a', 'b', 'c', 'd'], Date.parse('2026-12-26T10:00:00Z'), { actId: 'a1' })).ok, true)
        const conn = stock.connect(), del = [], put = []
        for (const [k, v] of Object.entries(change)) if (v === undefined) del.push(key(tag, k)); else put.push(record(tag, [k], jcs(v)))
        const now = await contentsOf(conn)
        if (rooted) await rewriteRooted(conn, { put, del })
        else assert.equal((await conn.commit(now.version, { kind: 'write', head: now.head, put, del })).ok, true)
        const before = jcs(await contentsOf(conn)), opened = engineOn(stock, 2, [setLists])
        // the end of a chain is the root's alone to find: with a root made for other rows they are another, whole list
        if (rooted && /the last row|at the end/.test(what)) { await opened; continue }
        await assert.rejects(opened, (e) => e instanceof InfraError && e.code === 'store-damaged' && root(e) === !rooted, `${tag}: ${what}, ${rooted ? 'its root right' : 'as it is'}`)
        assert.equal(jcs(await contentsOf(conn)), before, 'nothing written')
      }
    }
  }
})

test('chain: an act writes the rows it changes: one at the end, the one taken out and its successor, whatever the length', () => {
  const R = rng(7)
  for (const n of [2, 20, 300]) {
    const xs = Array.from({ length: n }, (_, i) => `r${R.int(1e9)}-${i}`), before = admitted(edit(emptyState(CODEC), ['entryOrder', 'heads'], () => xs))
    const step = (ys) => diff(before, edit(before, ['entryOrder', 'heads'], () => ys)).changes.map((c) => [c.op, c.op === 'put' ? c.rows[0].path.key[0] : c.path.key[0]]).sort((a, b) => byText(a[1], b[1]))
    const want = (...cs) => cs.sort((a, b) => byText(a[1], b[1]))
    assert.deepEqual(step([...xs, 'new']), [['put', 'new']])
    assert.deepEqual(step(xs.slice(1)), want(['del', xs[0]], ['put', xs[1]]))
    assert.deepEqual(step(xs.slice(0, -1)), [['del', xs.at(-1)]])
    if (n > 2) assert.deepEqual(step(xs.filter((_, i) => i !== n >> 1)), want(['del', xs[n >> 1]], ['put', xs[(n >> 1) + 1]]))
    assert.deepEqual(step(xs.with(0, 'new')), want(['del', xs[0]], ['put', 'new'], ['put', xs[1]]))
    assert.deepEqual(step([...xs]), [])
  }
})

// ── paths ──────────────────────────────────────────────────────────────

test('paths: no two entries share one, whatever the names; the key of a row has one length, and a path has the bound every path has', T, async () => {
  const odd = ['', '+', 'a', 'a+b', 'a+', '+b', 'b', '"', '","', '[]', '{}', '\\', '/', '.', 'tuples', 'null', 'true', '__proto__', 'é', 'e\u0301', '\u0000', '😀'].sort(byText)
  const s = facts({ tuples: odd, united: odd })
  for (const p of LISTS) get(s, p.at.slice(0, -1))[p.at.at(-1)] = p.kind === 'set' ? odd : [...odd].reverse()
  s.recognition.register.rest = { dormant: odd, lapsed: [], awake: odd }
  const rows = roundTrip(s, 'odd names', { codec: false }), paths = new Set(rows.map((r) => pathText(r.path)))
  assert.equal(paths.size, rows.length)
  assert.equal(rows.filter((r) => r.path.key.includes('')).length, LISTS.length + 3, 'the empty name is an element, no marker')
  const rk = new RowKeys(under, crypto.subtle), at = await Promise.all(rows.map((r) => rk.derive(r.path.tag, pathText(r.path))))
  assert.equal(new Set(at).size, rows.length)
  assert.ok(at.every((k) => k.length === 43 && k.length <= RECORD_LIMITS.keyLength && /^r\/[\w-]{8}\/[\w-]{32}$/.test(k)))
  // the longest names the library makes: two pair labels and the '+' between them
  const label = 'pair/uEiAM88kYLVw1QXjMF0kIHl_F6Et0QoqXOfkVn9KL1z13Uw'
  assert.ok(Buffer.byteLength(pathText({ tag: `${FACTS}.pairs`, key: [`${label}+${label}`] })) < PATH_BYTES / 300)
  // a name over the bound of a path is no row: the writer of the stock says so and writes nothing
  const long = 'x'.repeat(PATH_BYTES), store = new InMemoryRecordStore()
  for (const p of LISTS) await assert.rejects(writeLogicalStock(store, edit(emptyState(CODEC), p.at, () => [long]), rk, ent(1)), (e) => e.code === 'store-capacity', p.tag)
  assert.equal((await store.readHead()).kind, 'empty')
})

test('paths: two pairs never share the row of a pair, and the text of one names one: the codec takes no tuple with a + in it', () => {
  // the key is the text the state has the pair under, whatever stands in it: as many rows as names
  const names = ['a+b', 'a+b+c', 'a', '+', 'a+', '+b'].sort(byText), rows = cut(facts({ united: names }))
  assert.deepEqual(rows.filter((r) => r.path.tag === `${FACTS}.pairs`).map((r) => r.path.key), names.map((q) => [q]).sort(([a], [b]) => byText(pathText({ tag: 'x', key: [a] }), pathText({ tag: 'x', key: [b] }))))
  // and with a + in a tuple, ('a', 'b+c') and ('a+b', 'c') would be one name in the state itself: refused there
  for (const t of ['a+b', '+', 'a+', '+b', '']) assert.throws(() => decodeState(jcs(facts({ tuples: [t] }))), (e) => e.name === 'StateCodecError' && e.path === `$.${FACTS}.tuples[0]`, t)
  assert.equal(decodeState(jcs(facts({ tuples: ['a', 'b'] }))).recognition.register.facts.tuples.length, 2)
})

// ── the rows a piece set aside names ───────────────────────────────────

test('a piece set aside that names a row for every contact: whether it may fit reads the facts and each list a fixed number of times, whatever the number of its rows; the answer is that of each row by itself', () => {
  const reads = (n) => {
    const names = Array.from({ length: n }, (_, i) => `t${String(i).padStart(4, '0')}`), pairs = names.slice(1).map((x) => `${names[0]}+${x}`)
    let count = 0
    /** the members of `o` counted as they are read */
    const counted = (o) => new Proxy(o, { get (t, k, r) { if (Object.hasOwn(t, k)) count++; return Reflect.get(t, k, r) } })
    const state = (over = {}, rest = { dormant: pairs, lapsed: [], awake: [] }) => {
      const s = facts({ tuples: names, candidates: Object.fromEntries(names.map((x, i) => [x, names.slice(0, i)])), united: pairs, ...over })
      s.recognition.register = { ...s.recognition.register, facts: counted(s.recognition.register.facts), rest: counted(rest) }
      s.entryOrder.heads = names; s.messages.ready = names
      s.entryOrder = counted(s.entryOrder); s.messages = counted(s.messages)
      return s
    }
    const s = state(), was = rowsIn(s)
    const paths = [...names.flatMap((x) => [[...FACTS.split('.'), 'tuples', x], ['entryOrder', 'heads', x], ['messages', 'ready', x]]), ...pairs.flatMap((q) => [[...FACTS.split('.'), 'pairs', q], [...REST, q]])]
    const rows = paths.map((p) => [p, was(p), undefined])
    assert.ok(rows.every(([, had]) => had !== undefined))
    const room = new ResumeRoom({ bytes: 1, rows: 1 }, { bytes: 1, rows: 1 }, s, 0), piece = { work: 'expiry', ref: 'x' }
    assert.equal(room.take(piece, rows), false, 'set aside')
    const same = state(), later = new ResumeRoom({ bytes: 1, rows: 1 }, { bytes: 1, rows: 1 }, s, 0, new Map([['expiry\nx', room.aside[0]]]))
    count = 0
    assert.equal(later.stands(piece), true)
    assert.equal(later.overtaken(same), false, 'the same rows in other objects')
    assert.equal(moved(room.aside[0], rowsIn(s), rowsIn(same), { bytes: 1, rows: 1 }), false)
    const counts = count
    // one row of the last of them another one: found
    const last = names.at(-1), q = pairs.at(-1)
    for (const other of [state({ gone: [last] }), state({ acknowledged: [q] }), state({}, { dormant: pairs, lapsed: [], awake: [q] })]) assert.equal(later.overtaken(other), true)
    return counts
  }
  const at = [10, 40, 300].map(reads)
  assert.ok(at[0] > 0 && at[0] < 80, `${at}`)
  assert.deepEqual(at, [at[0], at[0], at[0]])
})

test('the room: a piece that changes the facts of one tuple reads what the lists carry of that one alone, however many there are', () => {
  for (const n of [10, 300]) {
    const names = Array.from({ length: n }, (_, i) => `t${String(i).padStart(4, '0')}`), read = []
    const candidates = new Proxy(Object.fromEntries(names.map((x, i) => [x, names.slice(0, i)])), { get (t, k, r) { read.push(k); return Reflect.get(t, k, r) } })
    const s = facts({ tuples: names, candidates, probes: Object.fromEntries(names.map((x) => [x, []])) }), f = s.recognition.register.facts, { [names[5]]: _gone, ...probes } = f.probes
    const next = edit(s, FACTS.split('.'), (x) => ({ ...x, probes }))
    const rows = new ResumeRoom({ bytes: 1, rows: 1 }, undefined, s, 0).changed(s, next)
    assert.deepEqual(rows.map(([path]) => path), [[...FACTS.split('.'), 'tuples', names[5]]])
    assert.deepEqual(rows[0].slice(1).map((e) => Object.keys(e).sort()), [['candidates', 'gone', 'held', 'probes'], ['candidates', 'gone', 'held']])
    assert.deepEqual([...new Set(read)], [names[5]])
  }
})
