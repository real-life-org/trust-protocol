// The kept probes a tick lets go (trust/continuity.ts `retainKept`, trust/recognition-wire.ts `withForgotten`),
// many at once: the state after it is the one the register gave when every event compared the whole register by its
// text (`byText` below, that transition for a probe let go, kept here as the reference), and no probe costs a
// reading of what the register holds beside it: the candidate lists, the openings, the records of the pairs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jcs } from '../dist/index.js'
import { KEPT_PROBE_MS, retainKept } from '../dist/trust/continuity.js'
import { carriedOver, commit, due, noRegister, plan } from '../dist/trust/pair-register.js'
import { afterTime, back, hitsOn, heads, noRest, outstanding, tuplesOf, woken } from '../dist/trust/recognition.js'
import { RECOGNITION_GAP as GAP, RECOGNITION_RETENTION as RETENTION, recognitionOf, withRecognition } from '../dist/trust/recognition-holder.js'
import { readOwed, termsFor, withDuty, withFlightsEnded, withForgotten } from '../dist/trust/recognition-wire.js'
import { keptStock } from './forgotten-stock.mjs'
import { differs, holder } from './resume-budget-fixture.mjs'

const TERMS = { above: (x, y) => x > y, retention: RETENTION, gap: GAP }
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const own = (o, k) => Object.hasOwn(o, k)

// ── the reference ──────────────────────────────────────────────────────

/** Whether two facts say the same, by their whole texts. */
const sameFacts = (a, b) => a === b || jcs(a) === jcs(b)

/** One probe let go, whole registers compared by text and the records copied at every reading. */
function byText (state, on, when) {
  const rec = recognitionOf(state), s = rec.register, t = termsFor(state, rec.anchors)
  /** the register after the event, and whether a hit was asked for */
  const advance = () => {
    let r = s.rest, f = s.facts, applied = false
    const pairs = JSON.parse(JSON.stringify(s.pairs))
    for (const p of Object.keys(pairs)) {
      if (pairs[p].wakeAt === null || when < pairs[p].wakeAt) continue
      r = woken(r, p)
      pairs[p] = { ...pairs[p], woke: pairs[p].wakeAt, wakeAt: null }
    }
    const before = r
    r = afterTime(f, r, f.tuples, (p) => own(pairs, p) && when >= (before.awake.includes(p) ? pairs[p].woke ?? pairs[p].since : pairs[p].since) + t.retention)
    if (!s.old && own(f.probes, on)) {
      const probes = { ...f.probes }
      delete probes[on]
      f = { ...f, probes }
      applied = true
    }
    let hit = false
    if (applied && !sameFacts(f, s.facts)) {
      const now = heads(f, t.above)
      for (const via of Object.keys(f.probes).sort()) {
        for (const p of hitsOn(f, t.above, via, now)) if (!own(f.owed, p) && outstanding({ ...f, owed: { ...f.owed, [p]: [via] } }, f.tuples, noRest()).includes(p)) hit = true
      }
    }
    return { f, r, pairs, hit }
  }
  const { f, r, pairs, hit } = advance()
  let rest = r
  const open = outstanding(f, f.tuples, noRest())
  for (const p of Object.keys(pairs)) {
    if (pairs[p].closed !== null || open.includes(p)) continue
    const why = f.acknowledged.includes(p) ? 'acknowledged' : tuplesOf(p).some((x) => f.gone.includes(x)) ? 'key' : 'path'
    pairs[p] = { ...pairs[p], closed: { at: when, why }, wakeAt: null }
    rest = back(rest, p)
  }
  const next = withRecognition(state, { ...rec, register: { old: s.old, facts: f, rest, pairs } })
  return { state: withDuty(hit ? readOwed(next) : next, when), hit }
}
function allByText (state, labels, when) {
  let next = state, hits = 0
  for (const on of [...labels].sort(cmp)) {
    if (!own(recognitionOf(next).register.facts.probes, on)) continue
    const out = byText(next, on, when)
    next = out.state
    if (out.hit) hits++
  }
  return { state: next, hits }
}

// ── drawn stocks ───────────────────────────────────────────────────────

const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const NAMES = Array.from({ length: 14 }, (_, i) => String.fromCharCode(97 + i))

/** A register after a drawn run, and the clock then. `lists`: each tuple holds its candidates as a list; else they
 *  follow from the openings. */
function drawn (seed, lists) {
  const rand = rng(seed), pick = (xs) => xs[Math.floor(rand() * xs.length)], some = (xs, share) => xs.filter(() => rand() < share)
  // each tuple leads from its opening on: its candidates are those opened before it
  const order = [...NAMES].sort(() => rand() - 0.5), openings = { count: NAMES.length, led: Object.fromEntries(order.map((n, i) => [n, [i + 1]])) }
  let reg = noRegister(), now = 1, docs = 0
  if (!lists) reg = { ...reg, facts: { ...reg.facts, openings } }
  const step = (e) => {
    const none = rand() < 0.4
    const out = commit(reg, e, now, TERMS, plan(reg, e, now, TERMS).map((w) => ({ ...w, artifact: w.names === 'entry' && none ? null : `m:${w.pair}:${w.via}` })))
    assert.equal(out.ok, true)
    reg = out.register
  }
  for (const n of order) step({ kind: 'opened', tuple: n, namedBy: [] })
  for (let i = 0; i < 40; i++) {
    now += pick([0, 1, GAP / 2, GAP, RETENTION / 4])
    const t = pick(NAMES), u = pick(NAMES.filter((n) => n !== t)), ready = due(reg, now, TERMS)
    step(pick([
      () => ({ kind: 'probe', on: t, names: some(NAMES, 0.15) }), () => ({ kind: 'probe', on: t, names: [] }), () => ({ kind: 'probe', on: t, names: [u] }),
      () => ({ kind: 'mapping', other: u, arrival: t, revision: '1', body: 'm' }),
      () => (ready.length ? { kind: 'submit', pair: pick(ready).pair, doc: `d${++docs}` } : { kind: 'time' }),
      () => ({ kind: 'delivered', doc: `d${1 + Math.floor(rand() * (docs + 1))}` }), () => ({ kind: 'life', on: t }), () => ({ kind: 'life', on: t }),
      () => (rand() < 0.2 ? { kind: 'gone', tuple: t } : { kind: 'time' }),
    ])())
  }
  // every third: the pairs at rest are woken, and a second sign of life within the gap notes a later attempt, which
  // the clock turns into a permission in the very step that lets a probe go
  if (seed % 3 === 0) {
    now += 2 * RETENTION
    for (const at of [0, GAP / 2]) { now += at; for (const on of NAMES) step({ kind: 'life', on }); for (const d of due(reg, now, TERMS)) step({ kind: 'submit', pair: d.pair, doc: `d${++docs}` }) }
  }
  // now and then a start carried over that has not upgraded: no probe of it is let go
  if (seed % 10 === 0) reg = carriedOver(reg.facts)
  const { openings: _, ...facts } = reg.facts
  return { reg: { ...reg, facts }, openings: lists ? { count: 0, led: {} } : openings, now, rand, pick, some }
}
/** The state of a holder with this register, as the retention reads it: a relationship per tuple. */
const stateOf = (reg, openings, keptAt = () => 0) => ({
  relationships: Object.fromEntries(reg.facts.tuples.map((t) => [`r-${t}`, { id: `r-${t}`, tuples: [{ ownPairLabel: t, rkid: `k-${t}`, counterpartAnchor: `z-${t}`, probeIn: { hwm: '1', kept: own(reg.facts.probes, t) ? { probe: '1', blinded: [], at: keptAt(t) } : null } }] }])),
  recognition: { phase: 'active', register: reg, anchors: Object.fromEntries(reg.facts.tuples.map((t) => [t, `y-${t}`])) },
  openings, duties: {}, outbox: {},
})
const shuffled = (xs, rand) => xs.map((x) => [rand(), x]).sort(([a], [b]) => a - b).map(([, x]) => x)

test('forgotten-probes: drawn stocks, with candidate lists and with openings, some or all kept probes let go in any order — the state is, byte for byte and in the order of its members, the one of whole registers compared by text, and so it is through the retention', () => {
  const seen = { runs: 0, many: 0, read: 0, readThenNone: 0, noRead: 0, records: 0, old: 0 }
  for (let seed = 1; seed <= 600; seed++) {
    const { reg, openings, now, rand, pick, some } = drawn(seed, seed % 2 === 0)
    const kept = Object.keys(reg.facts.probes), when = now + pick([0, 1, GAP / 2, GAP, RETENTION / 2, RETENTION, 2 * RETENTION])
    for (const labels of [kept, some(kept, 0.5), ['nowhere', ...some(kept, 0.8)]]) {
      const state = stateOf(reg, openings), text = JSON.stringify(state)
      const want = allByText(state, labels, when), bytes = JSON.stringify(want.state)
      for (const order of [labels, [...labels].reverse(), shuffled(labels, rand)]) {
        const got = JSON.stringify(withForgotten(state, order, when))
        assert.ok(got === bytes, `seed ${seed}: ${differs(got, bytes)}`)
      }
      assert.ok(JSON.stringify(state) === text, `seed ${seed}: the state given is left as it was`)
      seen.runs++
      const gone = labels.filter((l) => own(reg.facts.probes, l)).length
      if (gone > 4) seen.many++
      if (reg.old) seen.old++; else if (want.hits > 0) seen.read++; else if (gone > 0) seen.noRead++
      if (want.hits > 0 && want.hits < gone) seen.readThenNone++
      if (JSON.stringify(want.state.recognition.register.pairs) !== JSON.stringify(reg.pairs)) seen.records++
    }
    // the retention: the probes whose time is over, every other one kept
    const at = when + RETENTION, over = new Set(some(kept, 0.6))
    const state = stateOf(reg, openings, (t) => at - KEPT_PROBE_MS - (over.has(t) ? 1 : 0))
    const relationships = Object.fromEntries(Object.entries(state.relationships).map(([id, r]) => [id, over.has(r.tuples[0].ownPairLabel) ? { ...r, tuples: [{ ...r.tuples[0], probeIn: { ...r.tuples[0].probeIn, kept: null } }] } : r]))
    const want = JSON.stringify(allByText({ ...state, relationships }, [...over], at).state), got = JSON.stringify(retainKept(state, at))
    assert.ok(got === want, `seed ${seed}, the retention: ${differs(got, want)}`)
  }
  for (const k of ['many', 'read', 'readThenNone', 'noRead', 'records', 'old']) assert.ok(seen[k] >= 40, `${k}: ${JSON.stringify(seen)}`)
})

test('forgotten-probes: `effect` and what is read follow the facts of each event — the same names again on one probe or on all are no change, one name more or less, a first naming and an empty one are', () => {
  let reg = noRegister()
  const step = (e) => { const out = commit(reg, e, 5, TERMS, plan(reg, e, 5, TERMS).map((w) => ({ ...w, artifact: null }))); assert.equal(out.ok, true); return out }
  for (const t of ['a', 'b', 'c', 'd']) reg = step({ kind: 'opened', tuple: t, namedBy: [] }).register
  for (const [on, names] of [['c', ['a']], ['d', []]]) reg = step({ kind: 'probe', on, names }).register
  const cases = [
    [{ kind: 'probe', on: 'c', names: ['a'] }, false], [{ kind: 'probe', on: 'c', names: ['a', 'c'] }, false], [{ kind: 'probe', on: 'd', names: [] }, false],
    [{ kind: 'probe', on: 'c', names: ['a', 'b'] }, true], [{ kind: 'probe', on: 'c', names: ['b'] }, true], [{ kind: 'probe', on: 'c', names: [] }, true], [{ kind: 'probe', on: 'a', names: [] }, true],
    [{ kind: 'read', names: {} }, false], [{ kind: 'read', names: { c: ['a'], d: [] } }, false], [{ kind: 'read', names: { nowhere: ['a'] } }, false],
    [{ kind: 'read', names: { c: ['a'], d: ['a'] } }, true], [{ kind: 'read', names: { c: [], d: [] } }, true], [{ kind: 'read', names: { b: [], c: ['a'] } }, true],
    [{ kind: 'forgotten', on: 'd' }, true], [{ kind: 'forgotten', on: 'a' }, false], [{ kind: 'gone', tuple: 'a' }, true],
  ]
  for (const [e, effect] of cases) {
    const out = step(e)
    assert.equal(out.effect, effect, JSON.stringify(e))
    assert.equal(jcs(out.register) !== jcs(reg), effect, `${JSON.stringify(e)}: the registers by text`)
  }
})

test('forgotten-probes: the tick of a holder with a stock of its own keys, with candidate lists and without — one commit lets every probe go, and register and duties are the reference\'s', async () => {
  for (const lists of [true, false]) {
    const { state, when } = await keptStock(12, { lists })
    assert.equal(Object.values(state.recognition.register.facts.candidates).flat().length, lists ? 66 : 0)
    const H = await holder(state, `forgotten/${lists}`)
    await H.h.tick(when)
    const after = await H.read()
    const want = allByText(state, Object.keys(state.recognition.register.facts.probes), when).state
    assert.deepEqual(after.recognition.register.facts.probes, {})
    assert.equal(Object.values(after.relationships).every((r) => r.tuples[0].probeIn.kept === null), true)
    for (const k of ['recognition', 'duties']) assert.ok(jcs(after[k]) === jcs(want[k]), `${k}: ${differs(jcs(after[k]), jcs(want[k]))}`)
    await H.h.close()
  }
})

// ── what one probe costs ───────────────────────────────────────────────

/** A value whose members are counted as they are listed: every serialisation, copy and comparison lists them. */
function counted (value, tally) {
  if (value === null || typeof value !== 'object') return value
  const inner = Array.isArray(value) ? value.map((v) => counted(v, tally)) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, counted(v, tally)]))
  return new Proxy(inner, { ownKeys (t) { tally.n++; return Reflect.ownKeys(t) } })
}
const label = (i) => `t${String(i).padStart(4, '0')}`
/** `n` tuples that keep a probe naming nobody, and `m` pairs taken on over 2m further tuples, the first `lost` with
 *  a document under way that no outbox holds. Every tuple has the list of all before it. */
function large (n, m, lost, tally) {
  const tuples = Array.from({ length: n + 2 * m }, (_, i) => label(i)), pairs = {}, owed = {}
  for (let i = 0; i < m; i++) {
    const x = label(n + 2 * i), y = label(n + 2 * i + 1), doc = i < lost ? `doc-${i}` : null
    owed[`${x}+${y}`] = [y]
    pairs[`${x}+${y}`] = { since: 1, by: 'hit', held: null, answered: null, out: { artifact: 'm', docs: doc ? [doc] : [], flight: doc, tried: doc ? 1 : null }, redeliver: 'none', woke: null, wakeAt: null, sign: null, closed: null }
  }
  const facts = { ...noRegister().facts, tuples, owed, candidates: Object.fromEntries(tuples.map((t, i) => [t, tuples.slice(0, i)])), probes: Object.fromEntries(tuples.slice(0, n).map((t) => [t, []])) }
  const reg = { ...noRegister(), facts: { ...facts, candidates: counted(facts.candidates, tally.lists) }, pairs: Object.fromEntries(Object.entries(pairs).map(([p, r]) => [p, counted(r, tally.records)])) }
  return stateOf(reg, counted({ count: tuples.length, led: Object.fromEntries(tuples.map((t, i) => [t, [i + 1]])) }, tally.openings))
}
const tallies = () => ({ lists: { n: 0 }, openings: { n: 0 }, records: { n: 0 } })

test('forgotten-probes: letting probes go reads none of the candidate lists, the openings and the records of the pairs, however many there are; ending hand-overs reads the records that end and no other', () => {
  {
    // what is counted is seen: a comparison by text lists each of them
    const tally = tallies(), state = large(3, 2, 0, tally)
    byText(state, label(0), 2)
    assert.ok(tally.lists.n >= 7 && tally.openings.n >= 1 && tally.records.n >= 2, JSON.stringify(tally))
  }
  for (const [n, m] of [[5, 5], [5, 40], [40, 5], [40, 40]]) {
    const tally = tallies(), state = large(n, m, 0, tally)
    const after = withForgotten(state, Object.keys(state.recognition.register.facts.probes), 2)
    assert.deepEqual(after.recognition.register.facts.probes, {})
    assert.deepEqual(tally, tallies(), `${n} probes, ${m} pairs`)
  }
  const costs = [[4, 5], [4, 40], [8, 40]].map(([lost, m]) => {
    const tally = tallies(), after = withFlightsEnded(large(3, m, lost, tally), 2)
    assert.equal(Object.values(after.recognition.register.pairs).every((r) => r.out.flight === null), true)
    assert.deepEqual([tally.lists.n, tally.openings.n], [0, 0])
    return tally.records.n
  })
  assert.ok(costs[0] > 0)
  assert.deepEqual([costs[1], costs[2]], [costs[0], 2 * costs[0]], 'by the hand-overs that end, not by the pairs held')
})

test('forgotten-probes: a register handed to an event is not written into, its records are frozen, and a record the event leaves alone is the same object after it', () => {
  const deep = (x) => { if (x !== null && typeof x === 'object') { Object.freeze(x); Object.values(x).forEach(deep) } return x }
  let shared = 0, replaced = 0
  for (let seed = 1; seed <= 60; seed++) {
    if (seed % 10 === 0) continue
    const { reg, now, pick } = drawn(seed, true)
    deep(reg)
    const on = pick(NAMES), other = pick(NAMES.filter((n) => n !== on)), ready = due(reg, now + GAP, TERMS)
    const docs = Object.values(reg.pairs).flatMap((r) => r.out.docs)
    for (const e of [{ kind: 'time' }, { kind: 'life', on }, { kind: 'probe', on, names: [other] }, { kind: 'mapping', other, arrival: on, revision: '1', body: 'm' }, { kind: 'gone', tuple: on }, ...ready.map((d) => ({ kind: 'submit', pair: d.pair, doc: 'new' })), ...docs.flatMap((doc) => [{ kind: 'failed', doc }, { kind: 'delivered', doc }])]) {
      const out = commit(reg, e, now + GAP, TERMS, plan(reg, e, now + GAP, TERMS).map((w) => ({ ...w, artifact: 'm' })))
      assert.equal(out.ok, true)
      assert.equal(out.effect, jcs(out.register) !== jcs(reg), `seed ${seed}: ${JSON.stringify(e)}`)
      for (const p of Object.keys(reg.pairs)) if (out.register.pairs[p] === reg.pairs[p]) shared++; else replaced++
    }
  }
  assert.ok(shared > 100 && replaced > 100, JSON.stringify({ shared, replaced }))
})
