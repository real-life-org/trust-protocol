#!/usr/bin/env node
// What a room counts (resume-room.ts, json-size.ts) is what the store is asked to write: a row is counted where its
// text is another one than when the round began, with the length of that text and the fragments it is cut into, and
// no text is formed to know it. Held against the functions that make the texts (JSON.stringify, `jcs`, `fragmentsOf`)
// over drawn values, against the commits themselves over drawn stocks, with the very room the engine asked, and by
// counting what is read of a large row that many pieces rewrite.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsonBytes, sameJson } from '../dist/json-size.js'
import { ResumeRoom, differ, storedRows } from '../dist/resume-room.js'
import { FRAGMENT_BYTES, fragmentsOf } from '../dist/rows-cut.js'
import { diff } from '../dist/rows-diff.js'
import { ATTEMPTS_MAX } from '../dist/rows-write.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { jcs } from '../dist/core.js'
import { freezeDeep } from '../dist/util-freeze.js'
import { KEPT_PROBE_MS, retainKept } from '../dist/trust/continuity.js'
import { noRegister } from '../dist/trust/pair-register.js'
import { HUB, tapped } from './delta-stock.mjs'
import { givenUpStock, keptStock } from './forgotten-stock.mjs'
import { ALL, besideRows, canonical, differs, draws, holder, hubKeys, run, stock } from './resume-budget-fixture.mjs'
import * as ticks from './tick-budget-fixture.mjs'

const T = { timeout: 300_000 }
/** what is written beside a row (resume-room.ts ROW_OVER) */
const OVER = 256
const utf8 = (s) => Buffer.byteLength(s)
const roomOf = (budget = ALL, capacity, state = {}) => new ResumeRoom(budget, capacity, state, 0)

// ── the size and the comparison, over drawn values ─────────────────────

const TEXTS = ['', 'a', 'plain text', ' !#[]~', '"', '\\', '\n\t\u0000\u001f', '\u007f', 'é', 'ß\u07ff', '\u0800€', '\u2028', '😀', 'a😀b"', '__proto__', 'toString', '0', '10']
const NUMBERS = [0, -0, 1, -1, 1.5, 1e21, 1e-7, 123456789012, Number.MAX_SAFE_INTEGER]
/** a drawn JSON value; `frozen`: how often a container is frozen, in tenths, by itself alone */
function value (d, depth, frozen = 0) {
  const k = depth === 0 ? d(4) : d(8)
  if (k === 0) return [null, true, false][d(3)]
  if (k === 1) return NUMBERS[d(NUMBERS.length)]
  if (k < 4) return TEXTS[d(TEXTS.length)] + TEXTS[d(TEXTS.length)]
  const n = d(5)
  const v = k < 6 ? Array.from({ length: n }, () => value(d, depth - 1, frozen)) : Object.fromEntries(Array.from({ length: n }, () => [TEXTS[d(TEXTS.length)], value(d, depth - 1, frozen)]))
  return d(10) < frozen ? Object.freeze(v) : v
}
const containers = (v, out = []) => { if (v !== null && typeof v === 'object') { out.push(v); Object.values(v).forEach((x) => containers(x, out)) } return out }
/** the same value in other objects, the members of every object in the other order */
const turned = (v) => (Array.isArray(v) ? v.map(turned) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v)

test('room count: the size of a value is the length of its text, whatever of it is frozen, and stays so when what is not frozen is written into after it was measured', () => {
  const seen = { written: 0, under: 0, frozen: 0 }
  for (let seed = 1; seed <= 4000; seed++) {
    const d = draws(seed), v = value(d, 4, seed % 11), is = (what) => { assert.equal(jsonBytes(v), utf8(JSON.stringify(v)), `seed ${seed}, ${what}`); assert.equal(jsonBytes(v), utf8(jcs(v)), `seed ${seed}, ${what}: canonical`) }
    is('first'); is('again')
    const all = containers(v), open = all.filter((x) => !Object.isFrozen(x))
    if (open.length === 0) { if (all.length > 1) seen.frozen++; continue }
    for (let i = 0; i < 3; i++) {
      const x = open[d(open.length)]
      if (Array.isArray(x)) x.push('written'); else x['written' + i] = TEXTS[d(TEXTS.length)]
      seen.written++
      if (all.some((a) => Object.isFrozen(a) && containers(a).includes(x))) seen.under++
      is('written into')
    }
  }
  assert.ok(seen.under > 100 && seen.written > 1000 && seen.frozen > 100, `${JSON.stringify(seen)}: also below an object that is itself frozen`)
  assert.deepEqual([jsonBytes({ a: undefined, b: 1 }), jsonBytes([undefined])], [7, 6], 'what JSON.stringify leaves out, and what it writes as null')
})

test('room count: two values are the same exactly where their canonical texts are, whatever objects hold them and in whatever order', () => {
  const seen = { same: 0, other: 0 }
  for (let seed = 1; seed <= 4000; seed++) {
    const d = draws(seed), a = value(d, 3), b = turned(a), at = containers(b)
    assert.equal(sameJson(a, b), true, `seed ${seed}`)
    if (!at.length) continue
    // one member changed, put, taken away, or written again as it is
    const x = at[d(at.length)], keys = Object.keys(x), k = keys[d(keys.length || 1)], how = d(4)
    if (how === 0 || k === undefined) { if (Array.isArray(x)) x.push(null); else x.more = 1 }
    else if (how === 1) Object.defineProperty(x, k, { value: value(d, 1), enumerable: true, configurable: true, writable: true })
    else if (how === 2) { if (Array.isArray(x)) x.pop(); else delete x[k] }
    const want = jcs(a) === jcs(b)
    assert.deepEqual([sameJson(a, b), sameJson(b, a)], [want, want], `seed ${seed}: ${jcs(a)} and ${jcs(b)}`)
    seen[want ? 'same' : 'other']++
  }
  assert.ok(seen.same > 300 && seen.other > 1500, JSON.stringify(seen))
  for (const [a, b] of [[[], {}], [{}, null], [null, 0], ['1', 1], [[1], { 0: 1 }], [undefined, null], [undefined, {}], [{ a: 1 }, { b: 1 }], [{ a: undefined, b: 1 }, { a: 1 }], [JSON.parse('{"__proto__":{}}'), { b: 1 }]]) assert.deepEqual([sameJson(a, b), sameJson(b, a)], [false, false])
  assert.deepEqual([sameJson({ a: undefined }, {}), sameJson({}, { a: undefined }), sameJson(undefined, undefined), sameJson(0, -0)], [true, true, true, true])
})

test('room count: a value is stored in as many rows as the cut makes fragments of its text, also a few bytes beside every multiple, where the characters at the end of each fragment decide', () => {
  let decided = 0
  const counts = new Set()
  for (const unit of ['x', 'é', '€', '😀', 'a€', 'x😀€', '"']) for (let k = 1; k <= 5; k++) {
    const each = utf8(JSON.stringify(unit)) - 2
    for (let more = -4; more <= 4 * k; more++) {
      const bytes = k * FRAGMENT_BYTES + more - 2, n = Math.floor(bytes / each)
      const v = 'y'.repeat(bytes - n * each) + unit.repeat(n), want = fragmentsOf(jcs(v)).length
      assert.equal(storedRows(v), want, `${unit}, ${k} fragments and ${more} bytes`)
      if (want > Math.ceil((bytes + 2) / FRAGMENT_BYTES)) decided++
      counts.add(want)
    }
  }
  assert.ok(decided > 10, `${decided}: more fragments than the bytes alone would take`)
  assert.deepEqual([...counts].sort(), [1, 2, 3, 4, 5, 6])
})

test('room count: a long row that changes, comes or goes is counted by the rows the commit writes and removes, whatever number of fragments it had and gets', T, async () => {
  const { state } = await stock(3), id = Object.keys(state.relationships)[0], path = ['relationships', id]
  const { [id]: held, ...rest } = state.relationships
  const sized = (n, c) => (n === 0 ? undefined : { ...held, pad: c.repeat((n - 0.5) * FRAGMENT_BYTES) })
  const having = (row) => freezeDeep(JSON.parse(jcs({ ...state, relationships: row === undefined ? rest : { ...rest, [id]: row } })))
  for (let had = 0; had <= 3; had++) for (let gets = 0; gets <= 3; gets++) for (const c of ['a', 'b']) {
    const before = having(sized(had, 'a')), after = having(sized(gets, c)), room = roomOf()
    room.count([[path, before.relationships[id], after.relationships[id]]])
    const written = diff(before, after).changes.flatMap((x) => [...(x.op === 'put' ? x.rows : []), ...x.stale]).length
    assert.equal(room.rows, written, `${had} fragments, then ${gets} of ${c}`)
    assert.equal(written, had === gets ? (c === 'a' || had === 0 ? 0 : had) : had + gets)
  }
})

// ── which rows are counted ─────────────────────────────────────────────

test('room count: a row that is another object with the same text is not counted, whoever says so and however; one that is written back to what it was when the round began is counted no more', () => {
  const state = freezeDeep({ duties: { a: { x: 1, y: [2] } }, outbox: {}, recognition: { phase: 'active', register: { old: false, facts: { tuples: ['a'], candidates: { a: [] }, probes: {}, gone: [], united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: ['a'] }, rest: { dormant: ['a+b'], lapsed: [], awake: [] }, pairs: { u: { z: 1 } } }, anchors: {} } })
  const copy = turned(state), moved = { ...copy, duties: { ...copy.duties, a: { x: 1, y: [3] } } }
  const room = new ResumeRoom(undefined, undefined, state, 0), wide = roomOf(ALL, undefined, state)
  assert.deepEqual([wide.changed(state, copy), differ(state, copy), differ(state, moved), room.changed(state, moved)], [[], false, true, []])
  assert.deepEqual(wide.changed(state, moved).map(([p]) => p.join('.')), ['duties.a'])
  // named by hand
  const row = ['duties', 'a'], was = state.duties.a, piece = { work: 'document', ref: 'p' }
  assert.equal(wide.take(piece, [[row, was, copy.duties.a]]), true)
  assert.deepEqual([wide.rows, wide.bytes, wide.holds(row)], [0, 0, false])
  wide.count([[row, was, moved.duties.a], [['duties', 'b'], undefined, 1]])
  assert.deepEqual([wide.rows, wide.bytes, wide.holds(row)], [2, utf8('{"x":1,"y":[3]}') + 1 + 2 * OVER, true])
  // changed, and changed back by a later piece
  wide.count([[row, moved.duties.a, copy.duties.a]])
  assert.deepEqual([wide.rows, wide.bytes, wide.holds(row)], [1, 1 + OVER, false])
  wide.count([[['duties', 'b'], 1, undefined]])
  assert.deepEqual([wide.rows, wide.bytes, wide.holds(['duties', 'b'])], [0, 0, false], 'made and gone in one round')
  // by a hook: nothing it copied is a piece or counted, what it changed is
  const hooked = roomOf(ALL, undefined, state)
  assert.equal(hooked.through(piece, state, () => copy), copy)
  assert.deepEqual([hooked.rows, hooked.taken.size], [0, 0])
  assert.equal(hooked.through(piece, state, () => moved), moved)
  assert.deepEqual([hooked.rows, hooked.taken.size, [...hooked.taken.values()][0].rows.length], [1, 1, 1])
})

/** the rooms asked since the last commit of a run over the logical rows, by commit */
const asked = []
for (const m of ['begin', 'take', 'count', 'through']) {
  const f = ResumeRoom.prototype[m]
  ResumeRoom.prototype[m] = function (...a) { if (!asked.includes(this)) asked.push(this); return f.apply(this, a) }
}
/** A holder over the logical rows, and per commit the room of the engine that prepared it. */
async function watched (state, engine) {
  const over = await tapped(HUB, state, 'counted', { logical: true, keys: hubKeys, engine }), rooms = [], push = over.commits.push
  asked.length = 0
  over.commits.push = function (c) { rooms.push(asked.filter((r) => r.rows > 0).at(-1)); asked.length = 0; return push.call(this, c) }
  return { over, rooms }
}

test('room count: over drawn stocks, resumed and ticked over the logical rows in rounds of many sizes, the room the engine asked has counted exactly the rows of the commit, but for its number and its time; the request the store is given is no larger than what was counted, those two, the head and the attempts, no commit is over the capacity, and the end is that of the undivided run', T, async (t) => {
  const seen = { commits: 0, rows: 0, most: 0, past: -Infinity }
  const go = async (what, state, when, op, budget, runs) => {
    const { over, rooms } = await watched(state, budget ? { [op + 'Budget']: budget } : {})
    const res = await runs({ h: over.h, read: over.read }, when)
    assert.equal(rooms.length, over.commits.length)
    over.commits.forEach((c, i) => {
      const room = rooms[i], full = roomOf(), rows = full.changed(c.before, c.next)
      // the number and the time of the commit: two rows no piece asks for, for which the budget leaves room
      const its = rows.filter(([[p]]) => p === 'commitSeq' || p === 'lastWhen'), pieces = rows.filter((r) => !its.includes(r))
      if (room === undefined) { assert.deepEqual(pieces, [], `${what}: rows no room was asked for`); return }
      for (const [p] of pieces) assert.ok(room.holds(p), `${what}: ${p.join('.')} is written and was not counted`)
      full.count(pieces)
      assert.equal(room.rows, full.rows, `${what}: rows counted, and rows written`)
      // a document counted as drafted gets its attempt and its first entry of history at the commit
      const drafts = pieces.filter(([p, was]) => p[0] === 'outbox' && was === undefined).length
      assert.ok(room.bytes <= full.bytes && room.bytes >= full.bytes - 60 * drafts, `${what}: ${room.bytes} bytes counted, ${full.bytes} with ${drafts} documents as they are written`)
      const counted = full.bytes
      full.count(its)
      const own = full.bytes - counted
      // beside them the head and the rows of attempts
      const rest = besideRows(c, full), beside = own + rest * OVER
      assert.ok(rest <= 2 + ATTEMPTS_MAX, `${what}: ${rest} rows beside those counted`)
      assert.ok(c.logical.bytes <= room.bytes + beside, `${what}: a request of ${c.logical.bytes} bytes, ${room.bytes} counted and ${beside} for what no piece asks for`)
      assert.ok(c.logical.bytes <= RECORD_LIMITS.commitBytes && c.logical.rows <= RECORD_LIMITS.commitRows, what)
      seen.commits++; seen.rows += room.rows; seen.most = Math.max(seen.most, room.rows); seen.past = Math.max(seen.past, c.logical.bytes - room.bytes)
    })
    return res
  }
  const sameEnd = (what, a, b) => assert.equal(differs(a, b), null, `${what}: the state at the end`)
  const resumes = async (what, state, when, budgets) => {
    const whole = canonical(state, await run(await holder(state, 'counted', { budget: ALL }), when))
    for (const b of budgets) {
      const name = `${what}, resume, ${JSON.stringify(b)}`, got = canonical(state, await go(name, state, when, 'resume', b, run))
      sameEnd(name, whole.state, got.state)
      assert.deepEqual(got.events, whole.events, name)
    }
  }
  const ticked = async (what, state, when, budgets) => {
    const whole = await ticks.run(await ticks.holder(state, 'counted', { budget: ALL }), when)
    for (const b of budgets) { const name = `${what}, tick, ${JSON.stringify(b)}`; sameEnd(name, whole.bare, (await go(name, state, when, 'tick', b, ticks.run)).bare) }
  }
  for (let seed = 1; seed <= 8; seed++) {
    const d = draws(seed), every = (k) => { const m = 1 + d(k), o = d(m); return (i) => i % m === o }
    const s = await stock([3, 6, 14, 22][seed % 4], { open: d(3), groups: d(3), trusted: every(4), image: [undefined, 0, 9000][d(3)], probe: every(4), retries: d(9), late: d(9), acks: d(9), lateAcks: d(9), unknown: d(2) === 0 })
    await resumes(`seed ${seed}`, s.state, s.when, [undefined, { bytes: 20_000 + d(60_000), rows: 1e9 }, { bytes: 1e12, rows: 2 + d(20) }])
    const counts = {}
    for (const k of Object.keys(ticks.KINDS)) counts[k] = d(3) === 0 ? 0 : d(12)
    await ticked(`seed ${seed}`, await ticks.aged(counts), ticks.LATE, [undefined, { bytes: 2000 + d(20_000), rows: 1e9 }, { bytes: 1e12, rows: 2 + d(20) }])
  }
  for (const [n, pairs, ended] of [[12, 60, 6], [20, 150, 5]]) {
    const g = await givenUpStock(n, pairs, ended)
    await resumes(`${pairs} pairs`, g.state, g.when, [undefined, { bytes: 1e12, rows: 3 }, { bytes: 1e12, rows: 12 }])
  }
  for (const lists of [true, false]) {
    const k = await keptStock(20, { lists })
    await ticked(`kept probes, lists ${lists}`, k.state, k.when, [undefined, { bytes: 1e12, rows: 3 }, { bytes: 40_000, rows: 1e9 }])
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.commits > 300 && seen.most > 100, JSON.stringify(seen))
})

// ── what one question costs ────────────────────────────────────────────

/** `value` frozen, every reading of a member and every listing of the members counted */
function counted (value, tally) {
  if (value === null || typeof value !== 'object') return value
  const inner = Object.freeze(Array.isArray(value) ? value.map((v) => counted(v, tally)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, counted(v, tally)])))
  return new Proxy(inner, { ownKeys (t) { tally.n++; return Reflect.ownKeys(t) }, get (t, k, r) { tally.n++; return Reflect.get(t, k, r) } })
}

test('room count: a row that many pieces of a round rewrite is read in what it says of the tuple of the piece alone, however many they are: probes let go beside large candidate lists', () => {
  // (long names: the row is stored in more than one fragment)
  const tuples = Array.from({ length: 60 }, (_, i) => `t${String(i).padStart(3, '0')}${'x'.repeat(240)}`)
  /** `n` of the tuples keep a probe; what is read of the lists while all of them go */
  const reads = (n, room) => {
    const tally = { n: 0 }, probed = tuples.slice(0, n), reg = noRegister()
    const state = {
      relationships: freezeDeep(Object.fromEntries(tuples.map((t) => [`r-${t}`, { id: `r-${t}`, contactId: `c-${t}`, tuples: [{ ownPairLabel: t, probeIn: { hwm: '1', kept: probed.includes(t) ? { probe: '1', blinded: [], at: 0 } : null } }] }]))),
      recognition: { phase: 'active', anchors: {}, register: { ...reg, facts: Object.freeze({ ...reg.facts, tuples: Object.freeze([...tuples]), probes: freezeDeep(Object.fromEntries(probed.map((t) => [t, []]))), candidates: counted(Object.fromEntries(tuples.map((t, i) => [t, tuples.slice(0, i)])), tally) }) } },
      openings: { count: 0, led: {} }, duties: {}, outbox: {},
    }
    const after = retainKept(state, KEPT_PROBE_MS + 1, room)
    assert.deepEqual(after.recognition.register.facts.probes, {})
    return { n: tally.n, facts: [state, after].map((s) => s.recognition.register.facts) }
  }
  const wide = () => roomOf(ALL, { bytes: 1e12, rows: 1e9 })
  assert.equal(reads(5, undefined).n, 0, 'without a room nothing of the lists is read')
  const [one, five, all] = [1, 5, 60].map((n) => reads(n, wide()).n)
  // a probe that goes is the row of its tuple: its own list is read, and none of another tuple
  const own = (n) => tuples.slice(0, n).reduce((k, _, i) => k + i, 0)
  assert.ok(five - 5 * one <= 3 * own(5) && all - 60 * one <= 3 * own(60), `${[one, five, all]}`)
  // and the size is that of the text all the same
  const room = wide(), { facts } = reads(60, room), at = (t) => ['recognition', 'register', 'facts', 'tuples', t]
  assert.ok(tuples.every((t) => room.holds(at(t))))
  const said = tuples.map((t, i) => jcs({ held: true, gone: false, candidates: facts[1].candidates[t] })), alone = wide()
  alone.count(alone.changed(...facts.map((f) => ({ recognition: { register: { facts: f } } }))))
  assert.deepEqual([alone.rows, alone.bytes], [60, said.reduce((k, x) => k + utf8(x) + OVER, 0)])
})
