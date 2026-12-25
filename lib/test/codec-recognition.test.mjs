#!/usr/bin/env node
// Codec 12: the recognition register in the holder's state
// (`HolderState.recognition`, trust/recognition-holder.ts), its form
// checked closed by the codec (trust-protocol#271, step 4b-3a-2a).
//
// - A state with the field goes through encodeState and decodeState and
//   back; a codec-11 state carrying it is refused.
// - Every condition of the form has a broken state that is refused, each
//   named after its condition; `closed` with `flight` is taken.
// - Every register the register's own `plan` and `commit` write passes:
//   the registers built here, and a generated run (a fixed seed, several
//   hundred sequences of register events over three or four tuples, every
//   kind of event, the clock included), checked after every commit.
// - A holder whose state carries the field opens it and keeps the register
//   (recognition-holder.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VALIDATORS, decodeState, encodeState, StateCodecError, recognitionOf, withRecognition } from '../dist/internal.js'
import { stateBuilder } from '../dist/testing.js'
import { carriedOver, commit, noRegister, plan } from '../dist/trust/pair-register.js'
import { noFacts, pairOf } from '../dist/trust/recognition.js'
import { jcs } from '../dist/core.js'
import { inlined } from './views-form.mjs'

const T0 = Date.parse('2026-12-19T09:00:00Z')
const TERMS = { above: (x, y) => x > y, retention: 10_000, gap: 1_000 }
const BASE = stateBuilder({ at: T0 }).build()
const anchorsOf = (reg) => Object.fromEntries(reg.facts.tuples.map((t) => [t, 'did:key:z6Mk' + t.replace(/[^A-Za-z0-9]/g, '')]))
/** the small base state with this register and an anchor per tuple */
const stateWith = (register, anchors = anchorsOf(register)) => withRecognition(BASE, { register, anchors })
/** the current codec's validator's error for a state (which keeps the register of codec 12 under the phase active) (a copy of it: the validator is given what it would be given), or null.
 *  Not through jcs: a lone surrogate never passes JSON purity (decodeState refuses it as not-json), the validator
 *  states it all the same */
const errOf = (state, n = 17) => {
  try { VALIDATORS[n](structuredClone(state)); return null } catch (e) { if (e instanceof StateCodecError) return e; throw e }
}
const codeOf = (fn) => { try { fn() } catch (e) { return e } assert.fail('did not throw') }

/** the state in the form of codecs 12 to 15: the field the register and the anchors alone, without the phase, and
 *  the views of the star at their sender sides (codec 17 keeps them apart) */
const before16 = (s0) => { const s = inlined(s0); return ({ ...s, recognition: { register: s.recognition.register, anchors: s.recognition.anchors } }) }

/** The register after these events, each planned and committed as the register asks; `artifact` gives the bytes of a want. */
function run (events, start = noRegister(), artifact = (w) => `mapping ${w.pair} on ${w.via}`) {
  let reg = start
  for (const [e, now] of events) {
    const issued = plan(reg, e, now, TERMS).map((w) => ({ ...w, artifact: artifact(w) }))
    const out = commit(reg, e, now, TERMS, issued)
    assert.equal(out.ok, true, `commit ${e.kind}`)
    reg = out.register
  }
  return reg
}

const [A, B, C] = ['pair/a', 'pair/b', 'pair/c']
const AB = pairOf(A, B)
const opened = (tuple, namedBy = []) => ({ kind: 'opened', tuple, namedBy })
/** a and b opened, b's probe names a: the hit is taken on */
const takenOver = [[opened(A), T0], [opened(B), T0 + 1], [{ kind: 'probe', on: B, names: [A] }, T0 + 2]]
const verifiedAcked = [...takenOver,
  [{ kind: 'mapping', other: A, arrival: B, revision: '1', body: 'their mapping' }, T0 + 3],
  [{ kind: 'submit', pair: AB, doc: 'doc-1' }, T0 + 4],
  [{ kind: 'delivered', doc: 'doc-1' }, T0 + 5]]
const restingWoken = [...takenOver,
  [{ kind: 'mapping', other: A, arrival: B, revision: '1', body: 'their mapping' }, T0 + 3],
  [{ kind: 'time' }, T0 + 3 + TERMS.retention],            // the term over: dormant
  [{ kind: 'life', on: A }, T0 + 4 + TERMS.retention],     // woken: one sending
]
const wokenAgain = [...restingWoken,
  [{ kind: 'submit', pair: AB, doc: 'doc-2' }, T0 + 5 + TERMS.retention],
  [{ kind: 'failed', doc: 'doc-2' }, T0 + 6 + TERMS.retention],
  [{ kind: 'life', on: A }, T0 + 7 + TERMS.retention],     // within the gap of the last waking: noted for later
]
const carriedFacts = { ...noFacts(), tuples: [A, B, C], candidates: { [A]: [], [B]: [A], [C]: [B] }, chained: { [AB]: B }, chainHeads: [B] }
const closedInFlight = [...takenOver, [{ kind: 'submit', pair: AB, doc: 'doc-3' }, T0 + 3], [{ kind: 'gone', tuple: A }, T0 + 4]]

/** the valid registers, each written by the register itself */
const VALID = {
  empty: () => noRegister(),
  'one pair taken over (a hit)': () => run(takenOver),
  'a pair verified and acknowledged': () => run(verifiedAcked),
  'a dormant pair woken': () => run(restingWoken),
  'a dormant pair with a later waking noted (wakeAt)': () => run(wokenAgain),
  'a start carried over (carriedOver)': () => carriedOver(carriedFacts),
  'a start carried over, upgraded': () => run([[{ kind: 'upgraded' }, T0]], carriedOver(carriedFacts)),
  'closed with a document in flight': () => run(closedInFlight),
}

test('codec 12: every register the register writes passes, and goes through encodeState and decodeState and back', () => {
  const reached = new Set()
  for (const [name, make] of Object.entries(VALID)) {
    const reg = make(), s = stateWith(reg)
    assert.equal(errOf(s), null, `${name}: ${errOf(s)?.message}`)
    const text = encodeState(s)
    const back = decodeState(text)
    assert.equal(back.codec, 17)
    assert.equal(jcs(back.recognition) === jcs(s.recognition), true, `${name}: the field comes back as it went`)
    // read by the holder, the facts carry the holder's openings as a view; set again, the view is not stored
    assert.equal(recognitionOf(back).register.facts.openings, back.openings)
    assert.equal(jcs(withRecognition(back, recognitionOf(back)).recognition) === jcs(s.recognition), true, `${name}: read and set again, the field is what it was`)
    assert.equal(encodeState(back) === text, true, `${name}: re-encodes byte for byte`)
    for (const rec of Object.values(reg.pairs)) {
      if (rec.closed && rec.out.flight !== null) reached.add('closed+flight')
      if (rec.wakeAt !== null) reached.add('wakeAt')
      if (rec.held !== null) reached.add('held')
    }
    if (reg.rest.awake.length) reached.add('awake')
    if (reg.old) reached.add('old')
  }
  for (const k of ['closed+flight', 'wakeAt', 'held', 'awake', 'old']) assert.ok(reached.has(k), `the registers reach ${k}`)
})

test('codec 12: recognitionOf and withRecognition read and set the field and leave the state given as it is', () => {
  // a fresh state keeps the empty register
  const fresh = recognitionOf(BASE)
  assert.equal(fresh.register.facts.openings, BASE.openings)
  const { openings: _o, ...freshFacts } = fresh.register.facts
  assert.equal(jcs({ register: { ...fresh.register, facts: freshFacts }, anchors: fresh.anchors }), jcs({ register: noRegister(), anchors: {} }), 'the empty register, no anchors')
  const before = jcs(BASE.recognition)
  const reg = run(takenOver), anchors = anchorsOf(reg)
  const s = withRecognition(BASE, { register: reg, anchors })
  assert.equal(jcs(BASE.recognition), before, 'the input keeps its empty register')
  assert.equal(s.recognition.phase, 'active')
  assert.equal(jcs(s.recognition.register), jcs(reg))
  assert.equal(recognitionOf(s).anchors, anchors)
  // the facts read by the holder carry its openings as a view, and nothing else differs
  const { openings, ...facts } = recognitionOf(s).register.facts
  assert.equal(openings, s.openings)
  assert.equal(jcs(facts), jcs(reg.facts))
  assert.equal(Object.hasOwn(s.recognition.register.facts, 'openings'), false, 'the view is not stored')
})

test('codec 12: a codec-11 state carrying the field is refused, by the validator and by decodeState', () => {
  // the state in the form of codec 11: no stock of the own devices (codec 13), no openings (codec 15)
  const { own: _own, openings: _openings, ...eleven } = before16(stateWith(run(takenOver)))
  const s = { ...eleven, codec: 11 }
  const e = errOf(s, 11)
  assert.ok(e, 'codec 11 refuses it')
  assert.equal(e.code, 'shape')
  assert.equal(e.path, '$.recognition')
  const d = codeOf(() => decodeState(jcs(s)))
  assert.ok(d instanceof StateCodecError)
  assert.equal(d.code, 'shape')
  assert.equal(d.path, '$.recognition')
  // the same state without it reads as the current codec, without the register: its start pending
  const { recognition: _drop, ...without } = s
  assert.deepEqual(decodeState(jcs(without)).recognition, { phase: 'pending' })
})

test('codec 12: closed and flight together are taken (submit, then the key gone: the late acknowledgement must find its document)', () => {
  const reg = run(closedInFlight)
  const rec = reg.pairs[AB]
  assert.equal(rec.closed?.why, 'key')
  assert.equal(rec.out.flight, 'doc-3')
  assert.equal(errOf(stateWith(reg)), null)
})

// ── the broken states, one per condition ───────────────────────────────

const clone = (x) => JSON.parse(JSON.stringify(x))
/** a register over these tuples alone, nothing else held; JSON-built, so a key such as __proto__ is an own field */
const onlyTuples = (labels) => JSON.parse(JSON.stringify({ old: false, facts: { ...noFacts(), tuples: labels, candidates: Object.fromEntries(labels.map((t) => [t, []])) }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} }))
const onlyAnchors = (labels) => JSON.parse(JSON.stringify(Object.fromEntries(labels.map((t) => [t, 'did:key:z6Mkx']))))
/** [condition, the state]: each from a register the register wrote, with one break */
const from = (name, edit) => () => { const reg = clone(VALID[name]()); const anchors = anchorsOf(reg); edit(reg, anchors); return stateWith(reg, anchors) }
const taken = (edit) => from('one pair taken over (a hit)', edit)
const acked = (edit) => from('a pair verified and acknowledged', edit)
const woken = (edit) => from('a dormant pair woken', edit)
const noted = (edit) => from('a dormant pair with a later waking noted (wakeAt)', edit)
const carried = (edit) => from('a start carried over (carriedOver)', edit)
const upgraded = (edit) => from('a start carried over, upgraded', edit)
const labels = (ls) => () => withRecognition(BASE, { register: onlyTuples(ls), anchors: onlyAnchors(ls) })

const BROKEN = [
  // register-internal: closed objects, required fields, enums, null variants
  ['closed object: an unknown field of the state\'s recognition', () => { const s = stateWith(run(takenOver)); s.recognition.extra = 1; return s }],
  ['closed object: an unknown field of the register', taken((r) => { r.extra = true })],
  ['closed object: an unknown field of the facts', taken((r) => { r.facts.extra = [] })],
  ['closed object: an unknown field of the rest', taken((r) => { r.rest.extra = [] })],
  ['closed object: an unknown field of a pair record', taken((r) => { r.pairs[AB].extra = 1 })],
  ['closed object: an unknown field of a record\'s out', taken((r) => { r.pairs[AB].out.extra = 1 })],
  ['closed object: an unknown field of held', acked((r) => { r.pairs[AB].held.extra = 1 })],
  ['closed object: an unknown field of closed', acked((r) => { r.pairs[AB].closed.extra = 1 })],
  ['required field: old missing', taken((r) => { delete r.old })],
  ['required field: facts.gone missing', taken((r) => { delete r.facts.gone })],
  ['required field: rest.awake missing', taken((r) => { delete r.rest.awake })],
  ['required field: a record\'s closed missing', taken((r) => { delete r.pairs[AB].closed })],
  ['required field: a record\'s out.tried missing', taken((r) => { delete r.pairs[AB].out.tried })],
  ['required field: anchors missing', () => { const s = stateWith(run(takenOver)); delete s.recognition.anchors; return s }],
  ['enum: by', taken((r) => { r.pairs[AB].by = 'guess' })],
  ['enum: redeliver', taken((r) => { r.pairs[AB].redeliver = 'always' })],
  ['enum: closed.why', acked((r) => { r.pairs[AB].closed.why = 'tired' })],
  ['type: old not a boolean', taken((r) => { r.old = 0 })],
  ['null variant: held neither null nor a record', acked((r) => { r.pairs[AB].held = 'x' })],
  ['null variant: closed neither null nor a record', taken((r) => { r.pairs[AB].closed = true })],
  ['null variant: flight neither null nor a string', taken((r) => { r.pairs[AB].out.flight = 7 })],
  // register-internal: labels
  ['label: empty', labels([''])],
  ['label: a name a plain object inherits (toString)', labels(['toString'])],
  ['label: a name a plain object inherits (__proto__)', labels(['__proto__'])],
  ['label: holds "+"', labels(['pair/a+b'])],
  ['label: not a string', taken((r) => { r.facts.tuples = [A, 7] })],
  // register-internal: pairs
  ['pair: not in canonical order', taken((r) => { r.facts.owed = { [`${B}+${A}`]: [B] }; r.pairs = { [`${B}+${A}`]: r.pairs[AB] } })],
  ['pair: the same tuple twice', taken((r) => { r.facts.owed = { [`${A}+${A}`]: [A] }; r.pairs = { [`${A}+${A}`]: r.pairs[AB] } })],
  ['pair: a tuple not held', taken((r) => { const p = `${A}+pair/z`; r.facts.owed = { [p]: [A] }; r.pairs = { [p]: r.pairs[AB] } })],
  ['pair: no "+"', taken((r) => { r.facts.chained = { [A]: A } })],
  ['pair: a pair in united not of two held tuples in order', acked((r) => { r.facts.united = [`${B}+${A}`] })],
  ['pair: a pair in rest not of two held tuples', woken((r) => { r.rest.dormant = ['pair/x+pair/y'] })],
  // register-internal: sets sorted, no repetition
  ['set: tuples not sorted', taken((r) => { r.facts.tuples = [B, A] })],
  ['set: tuples repeated', taken((r) => { r.facts.tuples = [A, A, B] })],
  ['set: candidates not sorted', from('a start carried over (carriedOver)', (r) => { r.facts.candidates[C] = [B, A] })],
  ['set: probes not sorted', from('a start carried over (carriedOver)', (r) => { r.facts.probes = { [C]: [B, A] } })],
  ['set: gone not sorted', carried((r) => { r.facts.gone = [B, A] })],
  ['set: gone repeated', carried((r) => { r.facts.gone = [A, A] })],
  ['set: chainHeads not sorted', carried((r) => { r.facts.chainHeads = [C, B] })],
  ['set: owed[p] not sorted', taken((r) => { r.facts.owed[AB] = [B, A] })],
  ['set: owed[p] repeated', taken((r) => { r.facts.owed[AB] = [B, B] })],
  ['set: united repeated', acked((r) => { r.facts.united = [AB, AB] })],
  ['set: lapsed not sorted', () => {
    const reg = clone(run([[opened(A), T0], [opened(B), T0 + 1], [opened(C), T0 + 2], [{ kind: 'probe', on: C, names: [A, B] }, T0 + 3], [{ kind: 'time' }, T0 + 3 + TERMS.retention]]))
    assert.equal(reg.rest.lapsed.length, 2)
    reg.rest.lapsed.reverse()
    return stateWith(reg)
  }],
  // register-internal: keys of candidates and anchors
  ['candidates: a key of no tuple', taken((r) => { r.facts.candidates['pair/z'] = [] })],
  ['anchors: an anchor of no tuple', taken((r, a) => { a['pair/z'] = 'did:key:z6Mkz' })],
  ['anchors: an anchor not a string', taken((r, a) => { a[A] = 7 })],
  // register-internal: what the lists name
  ['candidates: a tuple not held', taken((r) => { r.facts.candidates[B] = [A, 'pair/z'] })],
  ['candidates: the tuple itself', taken((r) => { r.facts.candidates[B] = [A, B] })],
  ['probe names: a tuple not held', taken((r) => { r.facts.probes[B] = [A, 'pair/z'] })],
  ['probe names: the tuple itself', taken((r) => { r.facts.probes[B] = [A, B] })],
  ['probes: kept on a tuple not held', taken((r) => { r.facts.probes['pair/z'] = [A] })],
  ['gone: a tuple not held', taken((r) => { r.facts.gone = ['pair/z'] })],
  ['chainHeads: a tuple not held', carried((r) => { r.facts.chainHeads = ['pair/z'] })],
  ['chained[p]: not an end of p', carried((r) => { r.facts.chained[AB] = C })],
  ['owed[p]: empty', taken((r) => { r.facts.owed[AB] = [] })],
  ['owed[p]: not an end of p', from('a start carried over, upgraded', (r) => { r.facts.owed[AB] = [C] })],
  ['pairs: a record without its pair in owed', taken((r) => { delete r.facts.owed[AB] })],
  ['pairs: a pair in owed without its record', taken((r) => { delete r.pairs[AB] })],
  ['united: a pair not in owed', from('a start carried over, upgraded', (r) => { r.facts.united = [pairOf(B, C)] })],
  ['acknowledged: a pair not in owed', from('a start carried over, upgraded', (r) => { r.facts.acknowledged = [pairOf(B, C)] })],
  // register-internal: old has the form of carriedOver
  ['old: something owed, with its record', upgraded((r) => { r.old = true })],
  ['old: united', carried((r) => { r.facts.united = [AB] })],
  ['old: acknowledged', carried((r) => { r.facts.acknowledged = [AB] })],
  ['old: something rests', woken((r) => { r.old = true; r.facts.owed = {}; r.pairs = {}; r.facts.united = [] })],
  // local bookkeeping
  ['rest: a pair without a record', woken((r) => { r.rest.lapsed = [pairOf(A, B)]; r.rest.dormant = []; r.rest.awake = []; delete r.pairs[AB]; delete r.facts.owed[AB]; r.facts.united = [] })],
  ['rest: a closed record rests', acked((r) => { r.rest.dormant = [AB] })],
  ['rest: dormant and lapsed together', woken((r) => { r.rest.lapsed = [AB] })],
  ['rest: awake, not resting', woken((r) => { r.rest.dormant = [] })],
  ['rest: awake, never woken', woken((r) => { r.pairs[AB].woke = null })],
  ['wakeAt: on a pair that does not rest', taken((r) => { r.pairs[AB].wakeAt = T0 })],
  ['wakeAt: on an awake pair', woken((r) => { r.pairs[AB].wakeAt = T0 })],
  ['wakeAt: on a closed record', acked((r) => { r.pairs[AB].wakeAt = T0 })],
  ['sign: on a pair that was never woken', taken((r) => { r.pairs[AB].sign = T0 })],
  ['revision: a leading zero', acked((r) => { r.pairs[AB].held.revision = '01' })],
  ['revision: zero', acked((r) => { r.pairs[AB].held.revision = '0' })],
  ['revision: nineteen digits', acked((r) => { r.pairs[AB].held.revision = '1'.repeat(19) })],
  ['revision: a number', acked((r) => { r.pairs[AB].held.revision = 1 })],
  ['artifact: empty', taken((r) => { r.pairs[AB].out.artifact = '' })],
  ['docs: a document twice in one record', acked((r) => { r.pairs[AB].out.docs = ['doc-1', 'doc-1'] })],
  ['docs: a document in two records', () => {
    const reg = clone(run([[opened(A), T0], [opened(B), T0 + 1], [opened(C), T0 + 2], [{ kind: 'probe', on: C, names: [A, B] }, T0 + 3],
      [{ kind: 'submit', pair: pairOf(A, C), doc: 'doc-x' }, T0 + 4], [{ kind: 'submit', pair: pairOf(B, C), doc: 'doc-y' }, T0 + 5]]))
    reg.pairs[pairOf(B, C)].out.docs = ['doc-x']; reg.pairs[pairOf(B, C)].out.flight = 'doc-x'
    return stateWith(reg)
  }],
  ['flight: not one of its own docs', acked((r) => { r.pairs[AB].out.flight = 'doc-9' })],
  ['docs: an empty document name (no event of the register could ever name it)', acked((r) => { const o = r.pairs[AB].out; o.docs = [...o.docs, '']; })],
  ['docs: a document named as a plain object inherits', acked((r) => { const o = r.pairs[AB].out; o.docs = [...o.docs, 'toString']; })],
  ['tried: null with a document out', acked((r) => { r.pairs[AB].out.tried = null })],
  ['tried: set with no document out', taken((r) => { r.pairs[AB].out.tried = T0 })],
  ['answered: null while held', acked((r) => { r.pairs[AB].answered = null })],
  ['answered: set while nothing held', taken((r) => { r.pairs[AB].answered = T0 })],
  ['held: null for a united pair', acked((r) => { r.pairs[AB].held = null; r.pairs[AB].answered = null })],
  ['held: set for a pair not united', acked((r) => { r.facts.united = [] })],
  ['time: since negative', taken((r) => { r.pairs[AB].since = -1 })],
  ['time: since not an integer', taken((r) => { r.pairs[AB].since = 1.5 })],
  ['time: since beyond a safe integer', taken((r) => { r.pairs[AB].since = 2 ** 53 })],
  ['time: since a string', taken((r) => { r.pairs[AB].since = String(T0) })],
  ['time: answered negative', acked((r) => { r.pairs[AB].answered = -1 })],
  ['time: tried negative', acked((r) => { r.pairs[AB].out.tried = -1 })],
  ['time: woke negative', woken((r) => { r.pairs[AB].woke = -1 })],
  ['time: wakeAt not an integer', noted((r) => { r.pairs[AB].wakeAt += 0.5 })],
  ['time: sign not an integer', noted((r) => { r.pairs[AB].sign = T0 + 0.5 })],
  ['shape: a pair record without sign', taken((r) => { delete r.pairs[AB].sign })],
  ['time: closed.at negative', acked((r) => { r.pairs[AB].closed.at = -1 })],
]

test('codec 12: every condition of the form refuses a state that breaks it, at $.recognition', () => {
  for (const [condition, make] of BROKEN) {
    const s = make()
    const e = errOf(s)
    assert.ok(e, `${condition}: refused`)
    assert.equal(e.code, 'shape', condition)
    assert.ok(e.path.startsWith('$.recognition'), `${condition}: at ${e.path}`)
  }
})

test('codec 12: a label with a lone surrogate never reaches the validator: decodeState and encodeState refuse it as not-json', () => {
  for (const bad of ['pair/\uD800', '\uDC00pair']) {
    const s = labels([bad])()
    const d = codeOf(() => decodeState(s))
    assert.ok(d instanceof StateCodecError)
    assert.equal(d.code, 'not-json', JSON.stringify(bad))
    const w = codeOf(() => encodeState(s))
    assert.ok(w instanceof StateCodecError)
    assert.equal(w.code, 'not-json', JSON.stringify(bad))
  }
})

test('codec 12: the valid registers the broken cases start from pass as they are (the break is what is refused)', () => {
  const s = stateWith(run(wokenAgain))
  assert.equal(errOf(s), null)
  assert.notEqual(s.recognition.register.pairs[AB].wakeAt, null)
  for (const ls of [['pair/a'], ['pair/😀'], ['a', 'b', 'c']]) assert.equal(errOf(labels(ls)()), null, ls.join(','))
})

// ── the generated run ──────────────────────────────────────────────────

/** a fixed seed: the same sequences on every run */
function rng (seed) {
  let x = seed >>> 0
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32 }
}

test('codec 12: a generated run — after every commit of several hundred sequences of register events, the state with the register passes', () => {
  const r = rng(271)
  const pick = (xs) => xs[Math.floor(r() * xs.length)]
  const some = (xs) => xs.filter(() => r() < 0.5)
  const KINDS = ['opened', 'probe', 'forgotten', 'mapping', 'submit', 'delivered', 'failed', 'life', 'gone', 'upgraded', 'time']
  // drawn more often where an effect needs several events before it (a path of proven pairs, a later waking)
  const DRAWN = [...KINDS, 'opened', 'probe', 'mapping', 'mapping', 'submit', 'submit', 'delivered', 'delivered', 'life', 'life']
  const effect = Object.fromEntries(KINDS.map((k) => [k, 0]))
  const reached = { dormantAndLapsed: 0, closedFlight: 0, wakeAt: 0, awake: 0, dormant: 0, lapsed: 0, closedKey: 0, closedPath: 0, closedAcked: 0, carried: 0, verified: 0, hit: 0, old: 0, redeliver: 0 }
  let commits = 0
  for (let seq = 0; seq < 400; seq++) {
    const pool = ['pair/t1', 'pair/t2', 'pair/t3', 'pair/t4'].slice(0, 3 + Math.floor(r() * 2))
    let reg = noRegister()
    if (r() < 0.2) {
      // a start carried over: some tuples, one chained pair
      const [x, y, z] = pool
      reg = carriedOver({ ...noFacts(), tuples: [x, y, z].sort(), candidates: { [x]: [], [y]: [x], [z]: r() < 0.5 ? [y] : [] }, chained: { [pairOf(x, y)]: y }, chainHeads: [y], gone: r() < 0.2 ? [z] : [] })
    }
    let now = T0, docs = 0
    const length = 20 + Math.floor(r() * 30)
    for (let i = 0; i < length; i++) {
      const held = [...reg.facts.tuples]
      const unheld = pool.filter((t) => !held.includes(t))
      const kind = pick(DRAWN)
      const anyDoc = () => { const all = Object.values(reg.pairs).flatMap((p) => p.out.docs); return all.length && r() < 0.8 ? pick(all) : `doc-${docs}` }
      let e
      switch (kind) {
        case 'opened': e = opened(unheld.length && r() < 0.85 ? pick(unheld) : pick(pool), some(held)); break
        case 'probe': { const on = pick(held.length ? held : pool); e = { kind, on, names: some(held) }; break }
        case 'forgotten': e = { kind, on: pick(Object.keys(reg.facts.probes).length && r() < 0.8 ? Object.keys(reg.facts.probes) : pool) }; break
        case 'mapping': {
          const owed = Object.keys(reg.facts.owed)
          let other, arrival
          if (owed.length && r() < 0.6) { const [x, y] = pick(owed).split('+'); [other, arrival] = r() < 0.5 ? [x, y] : [y, x] } else { other = pick(pool); arrival = pick(pool.filter((t) => t !== other)) }
          e = { kind, other, arrival, revision: String(1 + Math.floor(r() * 3)), body: pick(['body-1', 'body-2']) }
          break
        }
        case 'submit': {
          const pairs = Object.keys(reg.pairs)
          e = { kind, pair: pairs.length && r() < 0.9 ? pick(pairs) : pairOf(pick(pool), pool[0]), doc: r() < 0.85 ? `doc-${++docs}` : anyDoc() }
          break
        }
        case 'delivered': case 'failed': {
          const flights = Object.values(reg.pairs).map((p) => p.out.flight).filter((d) => d !== null)
          e = { kind, doc: flights.length && r() < 0.6 ? pick(flights) : anyDoc() }
          break
        }
        case 'life': e = { kind, on: pick(held.length ? held : pool) }; break
        case 'gone': e = { kind, tuple: pick(held.length && r() < 0.9 ? held : pool) }; break
        default: e = { kind }
      }
      // the clock: not at all, a little, exactly at and just before a gap or a term, or far
      now += pick([0, 0, 1, 1, 7, TERMS.gap - 1, TERMS.gap, TERMS.retention - 1, TERMS.retention, Math.floor(r() * 3 * TERMS.retention)])
      const wants = plan(reg, e, now, TERMS)
      // a want that names the probe's entry may have no bytes in that direction (Issued): sometimes none
      const issued = wants.map((w) => ({ ...w, artifact: w.names === 'entry' && r() < 0.2 ? null : `mapping ${w.pair} on ${w.via} at ${now}` }))
      const out = commit(reg, e, now, TERMS, issued)
      assert.equal(out.ok, true, `seq ${seq} step ${i}: commit ${jcs(e)}`)
      commits++
      if (out.effect) effect[e.kind]++
      reg = out.register
      const err = errOf(stateWith(reg))
      if (err) assert.fail(`seq ${seq} step ${i}: after ${jcs(e)} at ${now} the register refused: ${err.message}\n${jcs(reg)}`)
      for (const rec of Object.values(reg.pairs)) {
        if (rec.closed && rec.out.flight !== null) reached.closedFlight++
        if (rec.wakeAt !== null) reached.wakeAt++
        if (rec.closed?.why === 'key') reached.closedKey++
        if (rec.closed?.why === 'path') reached.closedPath++
        if (rec.closed?.why === 'acknowledged') reached.closedAcked++
        if (rec.redeliver !== 'none') reached.redeliver++
        reached[rec.by]++
      }
      if (reg.rest.awake.length) reached.awake++
      if (reg.rest.dormant.length) reached.dormant++
      if (reg.rest.dormant.length && reg.rest.lapsed.length) reached.dormantAndLapsed++
      if (reg.rest.lapsed.length) reached.lapsed++
      if (reg.old) reached.old++
    }
  }
  // every kind of event changed a register, and the states the form speaks of were reached
  for (const k of KINDS) assert.ok(effect[k] > 0, `an event of kind ${k} had an effect (${jcs(effect)})`)
  for (const [k, n] of Object.entries(reached)) assert.ok(n > 0, `reached ${k} (${jcs(reached)})`)
  assert.ok(commits > 8000, `commits: ${commits}`)
  console.log(`# generated run: ${commits} commits; effects ${jcs(effect)}; reached ${jcs(reached)}`)
})

test('codec 12: a tuple of the register may have no anchor yet (the first step with its keys writes it); an anchor of no tuple is refused', () => {
  const reg = run(takenOver)
  assert.equal(errOf(stateWith(reg, {})), null, 'no anchors at all')
  const some = anchorsOf(reg); delete some[A]
  assert.equal(errOf(stateWith(reg, some)), null, 'one tuple without')
  assert.ok(errOf(stateWith(reg, { ...some, 'pair/z': 'did:key:z6Mkz' })) !== null)
})

test('codec 15: the register holds a list of candidates only for a tuple that keeps one — a tuple without an entry in facts.candidates is taken from codec 15 on and refused at codec 14, which asks for exactly the keys of facts.tuples', () => {
  const make = taken((r) => { delete r.facts.candidates[A] })
  const s = make()
  assert.equal(errOf(s), null, 'codec 17 takes it')
  assert.equal(errOf({ ...inlined(s), codec: 16 }, 16), null, 'codec 16 takes it')
  assert.equal(errOf({ ...before16(s), codec: 15 }, 15), null, 'codec 15 takes it')
  const { openings: _, ...before } = before16(s)
  const e = errOf({ ...before, codec: 14 }, 14)
  assert.ok(e && e.path.endsWith('.facts.candidates'), `codec 14 refuses it: ${e?.path}`)
})
