// recognition-start: the start of the pair register for a holder that
// comes from the earlier version (trust/recognition-start.ts), read from
// the nine states two such holders are left with
// (test/fixtures/recognition-legacy, and the same runs under this library,
// which keep the counterpart's probe). What each start holds is written
// out by hand, by the fixture's tuple names; then the two registers are
// upgraded and run until nothing moves.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { seedKeys, labeledContext, ecdh, xRawOfMk } from '../dist/index.js'
import { decodeState } from '../dist/internal.js'
import { hitEntry, keptNames } from '../dist/continuity-mapping.js'
import { candidatesIn, groups, heads, outstanding, pairOf, tuplesOf } from '../dist/trust/recognition.js'
import { commit, due, dutyOf, plan } from '../dist/trust/pair-register.js'
import { carriedFacts, carriedRegister, keptToName } from '../dist/trust/recognition-start.js'
import { generate, NAMES, FILLS, seedOf } from './fixtures/gen-recognition-legacy.mjs'

const DIR = new URL('./fixtures/recognition-legacy/', import.meta.url)
const fixture = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8'))
const WHO = ['A', 'C'], other = (w) => (w === 'A' ? 'C' : 'A')
const sortedList = (xs) => [...xs].sort()

/** the fixture's names for one holder's labels, and back */
const naming = (f, who) => ({
  name: (label) => { const t = Object.keys(f.tuples).find((x) => f.tuples[x][who] === label); assert.ok(t, `a label the fixture does not name: ${label}`); return t },
  label: (name) => f.tuples[name][who],
})
/** facts by the fixture's tuple names */
function named (f, who, facts) {
  const { name } = naming(f, who)
  const pair = (p) => sortedList(tuplesOf(p).map(name)).join('+')
  const lists = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [name(k), sortedList(v.map(name))]).sort(([x], [y]) => (x < y ? -1 : 1)))
  return {
    tuples: sortedList(facts.tuples.map(name)),
    chained: Object.fromEntries(Object.entries(facts.chained).map(([p, v]) => [pair(p), name(v)]).sort(([x], [y]) => (x < y ? -1 : 1))),
    chainHeads: sortedList(facts.chainHeads.map(name)),
    gone: sortedList(facts.gone.map(name)),
    probes: lists(facts.probes),
    // (by the list a tuple keeps, or by the holder's openings)
    candidates: Object.fromEntries(facts.tuples.map((t) => [name(t), sortedList(candidatesIn(facts, t).map(name))]).sort(([x], [y]) => (x < y ? -1 : 1))),
  }
}

// What the start holds. The candidates are those codec 9 reads from a state of codec 8 (recognition-legacy.test.mjs,
// READ); nothing is owed, united or acknowledged in any start.
const PX = { tuples: ['P', 'x'], candidates: { P: [], x: ['P'] } }
const CHAIN = { ...PX, chained: { 'P+x': 'x' }, chainHeads: ['x'], gone: [] }
const APART = { ...PX, chained: {}, chainHeads: [], gone: [] }
const START = {
  'chain-closed': { A: CHAIN, C: CHAIN },
  'chain-key-gone': { A: { ...CHAIN, gone: ['P'] }, C: { ...CHAIN, gone: ['P'] } },
  // A chained on C's choice; C holds the two apart
  'one-side-booked': { A: CHAIN, C: APART },
  'flow-open': { A: APART, C: APART },
  // the gap of trust-protocol#271: each side chained the tuple it does not record
  'one-sided': {
    A: { tuples: ['P', 'x', 'y'], candidates: { P: [], x: ['P'], y: ['P', 'x'] }, chained: { 'P+x': 'x' }, chainHeads: ['x'], gone: [] },
    C: { tuples: ['P', 'x', 'y'], candidates: { P: [], x: ['P', 'y'], y: ['P', 'x'] }, chained: { 'P+y': 'y' }, chainHeads: ['y'], gone: [] },
  },
  'probe-open': { A: APART, C: APART },
  'chain-of-three': {
    A: { tuples: ['D', 'P', 'x', 'y'], candidates: { D: [], P: [], x: ['D', 'P'], y: ['D', 'x'] }, chained: { 'P+x': 'x', 'x+y': 'y' }, chainHeads: ['y'], gone: [] },
    C: { tuples: ['P', 'x', 'y'], candidates: { P: [], x: ['P'], y: ['x'] }, chained: { 'P+x': 'x', 'x+y': 'y' }, chainHeads: ['y'], gone: [] },
  },
  'two-entries': { A: CHAIN, C: CHAIN },
  'scan-open-request': { A: CHAIN, C: CHAIN },
}
// The probes the same runs keep under this library, and the held tuples each names: what its sender opened the
// tuple with. C of one-sided opened x naming P alone (the migration reads y beside it, START above).
const X_NAMES_P = { x: ['P'] }
const KEPT = {
  'one-sided': { A: { x: ['P'], y: ['P', 'x'] }, C: { x: ['P'], y: ['P', 'x'] } },
  'probe-open': { A: {}, C: {} },
  'chain-of-three': { A: { x: ['P'], y: ['x'] }, C: { x: ['P'], y: ['x'] } },
  'scan-open-request': { A: { P: [], x: ['P'] }, C: { P: [], x: ['P'] } },
}
const OPENED_AS = { 'one-sided': { C: { P: [], x: ['P'], y: ['P', 'x'] } } }

test('recognition-start: what a state of the earlier version leaves, tuple by tuple; the relationships and their heads are the ones the state holds', () => {
  for (const n of NAMES) {
    const f = fixture(n)
    for (const who of WHO) {
      const state = decodeState(structuredClone(f.holders[who])), { name } = naming(f, who)
      assert.deepEqual(keptToName(state), [], `${n} ${who}: a state of codec 8 keeps no probe`)
      const facts = carriedFacts(state)
      assert.deepEqual(named(f, who, facts), { ...START[n][who], probes: {} }, `${n} ${who}`)
      assert.deepEqual([facts.owed, facts.united, facts.acknowledged], [{}, [], []])
      // every relationship with its tuples, and its head whatever the rank
      const rels = Object.values(state.relationships).filter((r) => r.tuples.length > 0)
      assert.deepEqual(groups(facts).map((g) => sortedList(g.map(name)).join(' ')).sort(), rels.map((r) => sortedList(r.tuples.map((t) => name(t.ownPairLabel))).join(' ')).sort(), `${n} ${who}: the relationships`)
      for (const above of [(x, y) => x > y, (x, y) => x < y]) assert.deepEqual(heads(facts, above), sortedList(rels.map((r) => r.activeHead)), `${n} ${who}: the heads`)
      // a chained pair is the one the earlier version's flow named: what the appended tuple chose, reported or was told
      for (const r of rels) {
        for (const [i, t] of r.tuples.entries()) {
          if (i === 0) continue
          const prior = r.tuples[i - 1]
          assert.equal(facts.chained[pairOf(prior.ownPairLabel, t.ownPairLabel)], t.ownPairLabel)
          const o = t.continuityOut
          for (const said of [o.chosen, o.reported]) if (said !== null) assert.equal(said, prior.ownPairLabel, `${n} ${who} ${name(t.ownPairLabel)}: appended to the tuple its flow named`)
          if (t.continuityIn.recordPrior !== null) assert.equal(t.continuityIn.recordPrior, prior.counterpartAnchor, `${n} ${who} ${name(t.ownPairLabel)}`)
        }
      }
    }
  }
})

/** What the holder computes with its keys: per kept probe the held tuples it names. */
async function namesOf (who, state) {
  const all = Object.values(state.relationships).flatMap((r) => r.tuples), names = {}
  for (const k of keptToName(state)) {
    const t = all.find((x) => x.ownPairLabel === k.tuple)
    const mine = await seedKeys(seedOf(FILLS[who])).anchorOf(k.tuple)
    const shared = await ecdh((await labeledContext(seedOf(FILLS[who]), k.tuple)).x.priv, xRawOfMk(t.counterpartKeyAgreement))
    const at = { own: mine.anchor, counterpart: k.counterpartAnchor }
    const held = all.filter((x) => x.ownPairLabel !== k.tuple).map((x) => ({ id: x.ownPairLabel, counterpart: x.counterpartAnchor }))
    names[k.tuple] = await keptNames(shared, at, held, k.blinded)
    // named exactly where the issuer has an entry
    for (const h of held) assert.equal(names[k.tuple].includes(h.id), (await hitEntry(shared, at, h.counterpart, k.blinded)) !== null)
    // cost, counted: the probe key once, then one MAC per held tuple (the start reads every kept probe against
    // every tuple, so a derivation per pair is a derivation per contact squared)
    // and one operation at a time: a provider that carries one operation and refuses a second meanwhile (an
    // OperationError, which leaves a start pending) is never refused, so a start cannot fail on its own load
    const calls = { deriveBits: 0, sign: 0 }, S = globalThis.crypto.subtle
    let open = 0
    const one = (f) => (...x) => {
      if (open > 0) return Promise.reject(new DOMException('busy', 'OperationError'))
      open++
      return f(...x).finally(() => { open-- })
    }
    const counting = { importKey: one((...x) => S.importKey(...x)), deriveBits: one((...x) => { calls.deriveBits++; return S.deriveBits(...x) }), sign: one((...x) => { calls.sign++; return S.sign(...x) }) }
    assert.deepEqual(await keptNames(shared, at, held, k.blinded, counting), names[k.tuple])
    if (held.length > 0 && k.blinded.length > 0) assert.deepEqual(calls, { deriveBits: 1, sign: held.length }, 'one derivation per probe')
    assert.deepEqual(await keptNames(new Uint8Array(32), at, held, k.blinded), [], 'no secret, no names')
    for (const bad of [null, 'secret', undefined]) assert.deepEqual(await keptNames(bad, at, held, k.blinded), [])
    assert.deepEqual(await keptNames(shared, at, [null, { id: 7, counterpart: at.own }, ...held], k.blinded), names[k.tuple], 'what is no tuple is passed over')
    assert.deepEqual(await keptNames(shared, { own: at.counterpart, counterpart: at.own }, held, k.blinded), [], 'the probe of the other direction names nothing')
  }
  return names
}

/** Two registers started from the two states, upgraded, and run with nothing lost until nothing moves. The
 *  rank is the order of the fixture's tuple names, the same on both sides. */
function rest (f, regs) {
  const of = { A: naming(f, 'A'), C: naming(f, 'C') }
  const terms = Object.fromEntries(WHO.map((who) => [who, { above: (x, y) => of[who].name(x) > of[who].name(y), retention: 1_000_000, gap: 1 }]))
  let now = 1, docs = 0
  const asked = { A: [], C: [] }
  const step = (who, e) => {
    const wants = plan(regs[who], e, now, terms[who])
    const out = commit(regs[who], e, now, terms[who], wants.map((w) => ({ ...w, artifact: `${who}:${w.pair}:${w.via}:${w.names}` })))
    assert.equal(out.ok, true)
    asked[who].push(...wants.map((w) => `${of[who].name(w.via)}→${of[who].name(w.other)} ${w.names}`))
    regs[who] = JSON.parse(JSON.stringify(out.register))
    return out
  }
  const probes = { A: [], C: [] }
  for (const who of WHO) for (const t of step(who, { kind: 'upgraded' }).reprobe) probes[other(who)].push(of[who].name(t))
  for (let round = 0; round < 8; round++) {
    now += 2
    for (const who of WHO) {
      const them = other(who), held = (name) => f.tuples[name][who] !== undefined && regs[who].facts.tuples.includes(of[who].label(name))
      // the counterpart's probe on a tuple lists what it opened the tuple with
      for (const t of probes[who].splice(0)) {
        if (!held(t)) continue
        const listed = candidatesIn(regs[them].facts, of[them].label(t)).map(of[them].name).filter(held).map(of[who].label)
        step(who, { kind: 'probe', on: of[who].label(t), names: listed })
      }
      for (const d of due(regs[who], now, terms[who])) {
        const doc = `doc-${++docs}`
        step(who, { kind: 'submit', pair: d.pair, doc })
        const [x, y] = tuplesOf(d.pair), via = of[who].name(d.via), o = of[who].name(d.via === x ? y : x)
        const got = f.tuples[via][them] !== undefined && f.tuples[o][them] !== undefined ? step(them, { kind: 'mapping', other: of[them].label(o), arrival: of[them].label(via), revision: '1', body: d.artifact }) : { ack: false }
        step(who, { kind: got.ack ? 'delivered' : 'failed', doc })
      }
    }
  }
  const at = (who) => {
    const r = regs[who], { name } = of[who]
    return {
      relationships: groups(r.facts).map((g) => sortedList(g.map(name)).join(' ')).sort(),
      heads: sortedList(heads(r.facts, terms[who].above).map(name)),
      owed: outstanding(r.facts, r.facts.tuples, { dormant: [], lapsed: [], awake: [] }).map((p) => sortedList(tuplesOf(p).map(name)).join('+')),
      duties: Object.fromEntries(Object.keys(r.pairs).map((p) => [sortedList(tuplesOf(p).map(name)).join('+'), dutyOf(r, p)]).sort(([x], [y]) => (x < y ? -1 : 1))),
      asked: sortedList(asked[who]),
    }
  }
  return { A: at('A'), C: at('C') }
}

// Where the two come to rest. ONE: the pair P+x united on both sides, each having sent one mapping that names prior
// (over the chained pair) or the entry of the kept probe (where it held the two apart).
const one = (asked) => ({ relationships: ['P x'], heads: ['x'], owed: [], duties: { 'P+x': 'united' }, asked })
const PRIOR = one(['x→P prior']), ENTRY = one(['x→P entry'])
const THREE = { relationships: ['P x y'], heads: ['y'], owed: [] }
const RESTS = {
  'chain-closed': { A: PRIOR, C: PRIOR },
  // the keys of P are gone on both sides: the chain stands as it was, nothing is owed and nothing is asked
  'chain-key-gone': { A: { relationships: ['P x'], heads: ['x'], owed: [], duties: {}, asked: [] }, C: { relationships: ['P x'], heads: ['x'], owed: [], duties: {}, asked: [] } },
  'one-side-booked': { A: PRIOR, C: ENTRY },
  'flow-open': { A: ENTRY, C: ENTRY },
  // the gap of trust-protocol#271 closes: one relationship of the three on both sides, the same head
  'one-sided': {
    A: { ...THREE, duties: { 'P+x': 'united', 'P+y': 'united', 'x+y': 'united' }, asked: ['x→P prior', 'y→P entry', 'y→x entry'] },
    C: { ...THREE, duties: { 'P+x': 'united', 'P+y': 'united', 'x+y': 'united' }, asked: ['x→P entry', 'y→P prior', 'y→x entry'] },
  },
  // no probe was kept: A reads C's new probe and sends the entry; C verifies it and answers with prior
  'probe-open': { A: ENTRY, C: PRIOR },
  'chain-of-three': {
    A: { relationships: ['D', 'P x y'], heads: ['D', 'y'], owed: [], duties: { 'P+x': 'united', 'x+y': 'united' }, asked: ['x→P prior', 'y→x prior'] },
    C: { ...THREE, duties: { 'P+x': 'united', 'x+y': 'united' }, asked: ['x→P prior', 'y→x prior'] },
  },
  'two-entries': { A: PRIOR, C: PRIOR },
  'scan-open-request': { A: PRIOR, C: PRIOR },
}

test('recognition-start, the states that keep the counterpart\'s probe: the names the keys give, the start with them, and where two registers come to rest', async () => {
  const out = await generate()
  for (const n of NAMES) {
    const f = fixture(n), g = JSON.parse(out[`${n}.json`]), regs = {}
    for (const who of WHO) {
      const state = g.holders[who], names = await namesOf(who, state)
      const facts = carriedFacts(state, names)
      const candidates = OPENED_AS[n]?.[who] ?? START[n][who].candidates
      assert.deepEqual(named(f, who, facts), { ...START[n][who], candidates, probes: (KEPT[n] ?? { A: X_NAMES_P, C: X_NAMES_P })[who] }, `${n} ${who}`)
      regs[who] = carriedRegister(state, names)
      assert.deepEqual([regs[who].old, regs[who].facts, regs[who].pairs], [true, facts, {}])
    }
    assert.deepEqual(rest(f, regs), RESTS[n], n)
  }
})

test('recognition-start, the states of codec 8, which keep no probe: the upgrade sends the probes once more, and the two come to rest as with the probes kept', () => {
  for (const n of NAMES) {
    const f = fixture(n)
    const regs = Object.fromEntries(WHO.map((who) => [who, carriedRegister(decodeState(structuredClone(f.holders[who])))]))
    const r = rest(f, regs)
    for (const who of WHO) {
      const { asked, ...end } = r[who], { asked: _, ...expected } = RESTS[n][who]
      assert.deepEqual(end, expected, `${n} ${who}`)
    }
  }
})

test('recognition-start: the names are given for every kept probe that can be read and for no other', async () => {
  const out = await generate()
  const f = fixture('one-sided'), state = JSON.parse(out['one-sided.json']).holders.A, { label } = naming(f, 'A')
  const names = await namesOf('A', state)
  assert.deepEqual(keptToName(state).map((k) => naming(f, 'A').name(k.tuple)).sort(), ['x', 'y'])
  assert.notEqual(carriedFacts(state, names), null)
  const wrong = [undefined, {}, null, { [label('x')]: names[label('x')] }, { ...names, [label('P')]: [] }, { ...names, [label('y')]: 'x' }, { ...names, [label('y')]: [label('y')] }, { ...names, [label('y')]: ['pair/unknown'] }, { ...names, [label('y')]: [7] }]
  // a list with an empty place names no tuple there; a list that reads differently the second time is read once
  const sparse = [label('x')]; sparse.length = 2
  wrong.push({ ...names, [label('y')]: sparse }, { ...names, [label('y')]: [undefined] }, { ...names, [label('y')]: [null] })
  let reads = 0
  const shifty = new Proxy([label('x')], { get: (o, k) => (k === '0' ? (reads++ === 0 ? label('x') : null) : Reflect.get(o, k)) })
  const once = carriedFacts(state, { ...names, [label('y')]: shifty })
  assert.deepEqual([once.probes[label('y')], reads], [[label('x')], 1])
  assert.equal(JSON.stringify(carriedRegister(state, names)).includes('null,'), false)
  for (const given of wrong) {
    assert.equal(carriedFacts(state, given), null, JSON.stringify(given)?.slice(0, 60))
    assert.equal(carriedRegister(state, given), null)
  }
  // a label the rule cannot write a pair with, and a label held twice
  for (const broken of [(l) => l + '+', () => label('P')]) {
    const odd = structuredClone(state)
    const t = Object.values(odd.relationships).flatMap((r) => r.tuples).find((x) => x.ownPairLabel === label('P'))
    const twin = Object.values(odd.relationships).flatMap((r) => r.tuples).find((x) => x.ownPairLabel === label('y'))
    if (broken(t.ownPairLabel) === label('P')) twin.ownPairLabel = label('P'); else t.ownPairLabel = broken(t.ownPairLabel)
    assert.equal(carriedFacts(odd, Object.fromEntries(keptToName(odd).map((k) => [k.tuple, []]))), null)
  }
  // a probe kept on a tuple whose key is gone is passed over: no names are asked for it, and none are taken
  const gone = structuredClone(state)
  const x = Object.values(gone.relationships).flatMap((r) => r.tuples).find((t) => t.ownPairLabel === label('x'))
  gone.addresses.tombstones.push(x.rkid)
  assert.deepEqual(keptToName(gone).map((k) => k.tuple), [label('y')])
  assert.equal(carriedFacts(gone, names), null)
  const facts = carriedFacts(gone, { [label('y')]: names[label('y')] })
  assert.deepEqual([facts.gone, Object.keys(facts.probes)], [[label('x')], [label('y')]])
})
