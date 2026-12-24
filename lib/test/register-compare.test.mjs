// The comparisons of the pair register (trust/pair-register.ts `advance`,
// `commit`; trust/recognition-wire.ts `withLife`): whether an event changed
// the facts, whether it changed the register, whether a sign of life
// changed the state. The facts hold the candidates of every tuple opened
// before codec 15 and, laid over them, the openings of the holder: they grow
// with the contacts, and a document that is taken must not serialise them.
//
// Held here: that they are not read where an event leaves them alone (they
// refuse every access in those tests), and that every answer is the value it
// was when each comparison serialised the whole register (a digest of
// generated runs taken from that code, and that comparison as the reference).

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { jcs } from '../dist/index.js'
import { carriedOver, commit, due, noRegister, plan } from '../dist/trust/pair-register.js'
import { termsFor, withLife } from '../dist/trust/recognition-wire.js'
import { RECOGNITION_GAP as GAP, RECOGNITION_RETENTION as RETENTION, recognitionOf } from '../dist/trust/recognition-holder.js'

const TERMS = { above: (x, y) => x > y, retention: RETENTION, gap: GAP }
const NAMES = ['a', 'b', 'c', 'd', 'e', 'f']

/** One event, planned, issued (`bytes`: null leaves a hit unissued) and committed. */
function step (reg, e, now, bytes = (w) => `m:${w.pair}:${w.via}`) {
  const issued = plan(reg, e, now, TERMS).map((w) => ({ ...w, artifact: w.names === 'prior' ? `m:${w.pair}:${w.via}` : bytes(w) }))
  const out = commit(reg, e, now, TERMS, issued)
  assert.equal(out.ok, true, JSON.stringify(e))
  return { ...out, wants: issued }
}
const run = (reg, ...events) => events.reduce((r, [now, e]) => step(r, e, now).register, reg)

/** An object that refuses to be read: every access to it, by whatever means, is a failure that names it. */
const sealed = (name) => new Proxy({}, Object.fromEntries(
  ['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf', 'isExtensible', 'set', 'deleteProperty', 'defineProperty', 'setPrototypeOf', 'preventExtensions']
    .map((trap) => [trap, () => { throw new Error(`${name} was read (${trap})`) }])))
/** the register with the large parts of its facts sealed: the candidates, the openings, the names of the probes */
const withSealed = (reg) => ({ ...reg, facts: { ...reg.facts, candidates: sealed('candidates'), probes: sealed('probes'), openings: sealed('openings') } })

/** Two pairs taken on, a+b by a hit and c+d by a hit, and a tuple e in no pair. */
const taken = () => run(noRegister(),
  [1, { kind: 'opened', tuple: 'a', namedBy: [] }], [1, { kind: 'opened', tuple: 'b', namedBy: [] }], [1, { kind: 'opened', tuple: 'c', namedBy: [] }],
  [1, { kind: 'opened', tuple: 'd', namedBy: [] }], [1, { kind: 'opened', tuple: 'e', namedBy: [] }],
  [2, { kind: 'probe', on: 'b', names: ['a'] }], [2, { kind: 'probe', on: 'd', names: ['c'] }])
const LATE = 2 + RETENTION
/** the same with both pairs at rest */
const atRest = () => run(taken(), [LATE, { kind: 'time' }])

/** A state that holds the register: what withLife reads of a holder, one relationship per tuple. */
const stateOf = (reg, openings = { count: 0, led: {} }) => {
  const { openings: _, ...facts } = reg.facts
  return {
    relationships: Object.fromEntries(facts.tuples.map((t) => [`r-${t}`, { id: `r-${t}`, tuples: [{ ownPairLabel: t, rkid: `k-${t}`, counterpartAnchor: `z-${t}` }] }])),
    recognition: { phase: 'active', register: { ...reg, facts }, anchors: Object.fromEntries(facts.tuples.map((t) => [t, `y-${t}`])) },
    openings, duties: {},
  }
}

test('register-compare: a sign of life, the clock, a hand-over and its failure do not read the candidates, the openings or the probes, and the facts come back as the same object, whether the event changes the register or not', () => {
  assert.throws(() => jcs(withSealed(atRest()).facts), /was read/, 'a facts object that is serialised is seen')
  const now = LATE + 1
  const cases = [
    ['nothing rests', taken(), { kind: 'life', on: 'a' }, 3, false],
    ['a tuple of no pair', atRest(), { kind: 'life', on: 'e' }, now, false],
    ['a tuple not held', atRest(), { kind: 'life', on: 'nowhere' }, now, false],
    ['a pair woken', atRest(), { kind: 'life', on: 'a', issued: 5 }, now, true],
    ['awake already', run(atRest(), [now, { kind: 'life', on: 'a', issued: 5 }]), { kind: 'life', on: 'b', issued: 6 }, now, false],
    ['the clock, nothing to do', taken(), { kind: 'time' }, 3, false],
    ['the clock ends a term', taken(), { kind: 'time' }, LATE, true],
    ['a hand-over', taken(), { kind: 'submit', pair: 'a+b', doc: 'd1' }, 3, true],
    ['its failure', run(taken(), [3, { kind: 'submit', pair: 'a+b', doc: 'd1' }]), { kind: 'failed', doc: 'd1' }, 4, true],
    ['the failure of a document nobody knows', taken(), { kind: 'failed', doc: 'd9' }, 4, false],
  ]
  for (const [name, reg, e, at, effect] of cases) {
    const s = withSealed(reg)
    assert.deepEqual(plan(s, e, at, TERMS), [], name)
    const out = commit(s, e, at, TERMS, [])
    assert.deepEqual([out.ok, out.effect], [true, effect], name)
    assert.ok(out.register.facts === s.facts, `${name}: the facts are the same object`)
    // the sealed register ends as the open one does
    const open = commit(reg, e, at, TERMS, [])
    assert.equal(jcs([out.register.old, out.register.rest, out.register.pairs]), jcs([open.register.old, open.register.rest, open.register.pairs]), name)
    assert.equal(open.effect, jcs(open.register) !== jcs(reg), name)
  }
})

test('register-compare: withLife gives the very state back where the register stays as it is, and the woken pair with its duty where it does not; in neither case are the candidates, the openings or the probes read', () => {
  const now = LATE + 1
  const hold = (reg) => stateOf(withSealed(reg), sealed('openings'))
  for (const [name, reg, rkid, at] of [['nothing rests', taken(), 'k-a', 3], ['a tuple of no pair', atRest(), 'k-e', now], ['no tuple', atRest(), 'k-nowhere', now]]) {
    const s = hold(reg)
    const got = withLife(s, rkid, undefined, at)
    assert.ok(got === s, `${name}: the state given`)
    assert.ok(got.recognition.register === s.recognition.register, `${name}: with its register`)
  }
  const s = hold(atRest()), before = s.recognition.register
  const got = withLife(s, 'k-a', 5, now), after = got.recognition.register
  assert.ok(got !== s)
  assert.deepEqual(after.rest, { dormant: [], lapsed: ['a+b', 'c+d'], awake: ['a+b'] })
  assert.deepEqual(after.pairs, { ...before.pairs, 'a+b': { ...before.pairs['a+b'], woke: now, sign: 5 } })
  assert.deepEqual(got.duties, { recognition: { kind: 'recognition', v: 1, id: 'recognition' } })
  assert.ok(after.facts.candidates === before.facts.candidates && after.facts.probes === before.facts.probes && !Object.hasOwn(after.facts, 'openings'))
  // and the state given is left as it was
  assert.deepEqual([before.rest.awake, before.pairs['a+b'].woke, s.duties], [[], null, {}])
})

test('register-compare: a change of the facts is seen — an acknowledgement that proves a pair has the kept probes read again and a hit taken on; a probe let go is an effect though nothing but the facts moved; a probe that says the same again is none', () => {
  // b leads with the pair a+b united; the probe kept on c names b, and a, not b, is a candidate of c: b is a hit only
  // once a+b is proven, which the acknowledgement does
  const facts = (more) => ({ ...noRegister().facts, tuples: ['a', 'b', 'c'], candidates: { a: [], b: ['a'], c: ['a'] }, ...more })
  let reg = { ...noRegister(), facts: facts({}) }
  reg = run(reg, [1, { kind: 'probe', on: 'b', names: ['a'] }], [2, { kind: 'submit', pair: 'a+b', doc: 'd1' }], [3, { kind: 'mapping', other: 'a', arrival: 'b', revision: '1', body: 'm' }], [4, { kind: 'probe', on: 'c', names: ['b'] }])
  assert.deepEqual(Object.keys(reg.pairs), ['a+b'], 'no hit yet')
  const got = step(reg, { kind: 'delivered', doc: 'd1' }, 5)
  assert.deepEqual([got.effect, got.wants.map((w) => [w.pair, w.via, w.names])], [true, [['b+c', 'c', 'entry']]])
  assert.deepEqual([got.register.facts.owed, got.register.pairs['b+c'].since], [{ 'a+b': ['b'], 'b+c': ['c'] }, 5])
  assert.deepEqual(reg.facts.owed, { 'a+b': ['b'] }, 'the register given is left as it was')
  const same = step(taken(), { kind: 'probe', on: 'b', names: ['a'] }, 3)
  assert.equal(same.effect, false, 'the same names again')
  const gone = step(taken(), { kind: 'forgotten', on: 'b' }, 3)
  assert.deepEqual([gone.effect, gone.register.facts.probes], [true, { d: ['c'] }])
})

// ── generated runs ─────────────────────────────────────────────────────

const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
// every holder's openings, one after the other (an odd seed): the candidates follow from them and no list is written
const OPENINGS = { count: NAMES.length, led: Object.fromEntries(NAMES.map((n, i) => [n, [i + 1]])) }

/** The events of one generated run, each with the register before it, the time and the answer. */
function * generated (seed, steps) {
  const rand = rng(seed), pick = (xs) => xs[Math.floor(rand() * xs.length)], some = (xs) => xs.filter(() => rand() < 0.5)
  let reg = noRegister(), now = 1, docs = 0
  // every fifth run begins as a start carried over: a chain a, b and a kept probe on it, waiting for `upgraded`
  if (seed % 5 === 0) reg = carriedOver({ ...reg.facts, tuples: ['a', 'b', 'c'], candidates: { a: [], b: ['a'], c: ['b'] }, probes: { c: ['b'] }, chained: { 'a+b': 'b' }, chainHeads: ['b'] })
  if (seed % 2) reg = { ...reg, facts: { ...reg.facts, openings: OPENINGS } }
  for (let i = 0; i < steps; i++) {
    now += pick([0, 0, 1, 1, GAP / 2, GAP, RETENTION / 2, RETENTION])
    const t = pick(NAMES), u = pick(NAMES.filter((n) => n !== t)), held = reg.facts.tuples
    const all = Object.values(reg.pairs).flatMap((r) => r.out.docs), ready = due(reg, now, TERMS)
    const e = pick([
      () => ({ kind: 'opened', tuple: t, namedBy: some(held) }), () => ({ kind: 'opened', tuple: t, namedBy: [] }),
      () => ({ kind: 'probe', on: t, names: some(held) }), () => ({ kind: 'probe', on: t, names: [...held] }),
      () => ({ kind: 'read', names: Object.fromEntries(some(held).map((on) => [on, some(held)])) }),
      () => ({ kind: 'forgotten', on: t }),
      () => ({ kind: 'mapping', other: u, arrival: t, revision: pick(['1', '1', '2']), body: 'm' }), () => ({ kind: 'mapping', other: u, arrival: t, revision: '1', body: 'm' }),
      () => (ready.length ? { kind: 'submit', pair: pick(ready).pair, doc: `d${++docs}` } : { kind: 'submit', pair: 'a+b', doc: 'none' }), () => (ready.length ? { kind: 'submit', pair: pick(ready).pair, doc: `d${++docs}` } : { kind: 'time' }),
      () => ({ kind: 'delivered', doc: pick([...all, 'none']) }), () => ({ kind: 'failed', doc: pick([...all, 'none']) }),
      () => ({ kind: 'life', on: t }), () => ({ kind: 'life', on: t, issued: Math.max(0, now + pick([-GAP, 0, GAP, GAP + 1])) }), () => ({ kind: 'life', on: t, issued: now }),
      () => (rand() < 0.2 ? { kind: 'gone', tuple: t } : { kind: 'time' }), () => ({ kind: 'upgraded' }),
    ])()
    const refused = rand() < 0.2
    const out = step(reg, e, now, (w) => (refused ? null : `m:${w.pair}:${w.via}`))
    yield { reg, e, now, out }
    reg = out.register
  }
}

// the digests of the answers of the code that serialised both registers whole at every comparison (0.52.0)
const ANSWERS = '60089daa488f8cbbb430c1916c0ec62374ed182774e5a93778096c29951ddfce'
const STATES = '720f9208aa57925e4888de912b10e6531f0ff1977be14d7daf1631390f353b91'

test('register-compare: generated runs of every event — each answer, value for value and in the order of its members, is the one given when every comparison serialised the whole register, and `effect` says what that comparison says', () => {
  const sum = createHash('sha256'), seen = {}
  for (let seed = 1; seed <= 300; seed++) {
    for (const { reg, e, out } of generated(seed, 60)) {
      assert.equal(out.effect, jcs(out.register) !== jcs(reg), `seed ${seed}: ${JSON.stringify(e)}`)
      if (jcs(out.register.facts) === jcs(reg.facts) && !['probe', 'read'].includes(e.kind)) assert.ok(out.register.facts === reg.facts, `seed ${seed}: ${JSON.stringify(e)}: facts that stay are the same object`)
      sum.update(JSON.stringify(out) + '\n')
      seen[`${e.kind} ${out.effect}`] = (seen[`${e.kind} ${out.effect}`] ?? 0) + 1
    }
  }
  for (const k of ['opened', 'probe', 'read', 'forgotten', 'mapping', 'submit', 'delivered', 'failed', 'life', 'gone', 'time']) for (const effect of [true, false]) assert.ok(seen[`${k} ${effect}`] >= 20, `${k}, effect ${effect}: ${seen[`${k} ${effect}`]}`)
  assert.ok(seen['upgraded true'] >= 20 && seen['upgraded false'] >= 20, 'a start carried over is among them')
  assert.equal(sum.digest('hex'), ANSWERS)
})

test('register-compare: generated registers — withLife gives the state itself exactly where the register it would write is the one held, and else the state it gave when it compared the two by their texts', () => {
  const sum = createHash('sha256'), seen = { same: 0, other: 0 }
  for (let seed = 1; seed <= 40; seed++) {
    for (const { reg, now } of generated(seed, 40)) {
      const state = stateOf(reg, reg.facts.openings)
      for (const t of reg.facts.tuples) {
        for (const issued of [undefined, now]) {
          const got = withLife(state, `k-${t}`, issued, now + 1)
          const rec = recognitionOf(state)
          const would = commit(rec.register, issued === undefined ? { kind: 'life', on: t } : { kind: 'life', on: t, issued }, now + 1, termsFor(state, rec.anchors), []).register
          const same = jcs(would) === jcs(rec.register)
          assert.equal(got === state, same, `seed ${seed}, ${t}`)
          seen[same ? 'same' : 'other']++
          sum.update(JSON.stringify(got) + '\n')
        }
      }
    }
  }
  assert.ok(seen.same >= 100 && seen.other >= 100, JSON.stringify(seen))
  assert.equal(sum.digest('hex'), STATES)
})

// ── orders ─────────────────────────────────────────────────────────────

const orders = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])))

test('register-compare: events of one instant that concern different pairs and tuples end in the same register in every order, those that leave the facts alone mixed with those that change them, each effect what the whole registers say; and signs of life through withLife end in the same state', () => {
  const now = LATE + 1
  const start = run(atRest(), [LATE, { kind: 'life', on: 'c' }], [LATE, { kind: 'submit', pair: 'c+d', doc: 'd1' }])
  const events = [
    { kind: 'life', on: 'a', issued: 5 }, { kind: 'life', on: 'e' }, { kind: 'failed', doc: 'd1' },
    { kind: 'opened', tuple: 'f', namedBy: [] }, { kind: 'forgotten', on: 'd' }, { kind: 'gone', tuple: 'e' },
  ]
  const ends = new Set()
  for (const order of orders(events)) {
    let reg = start
    for (const e of order) {
      const out = step(reg, e, now)
      assert.equal(out.effect, jcs(out.register) !== jcs(reg), JSON.stringify([order, e]))
      reg = out.register
    }
    ends.add(jcs(reg))
  }
  assert.equal(ends.size, 1, `${ends.size} different ends`)
  const lives = [['k-a', 5], ['k-c', 6], ['k-e', undefined], ['k-a', 5]]
  const states = new Set(orders(lives).map((order) => jcs(order.reduce((s, [rkid, issued]) => withLife(s, rkid, issued, now), stateOf(atRest())))))
  assert.equal(states.size, 1, `${states.size} different states`)
})
