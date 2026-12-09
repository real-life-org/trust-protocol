#!/usr/bin/env node
// The recognition rule of the library (trust/recognition.ts) against the
// traces of the model (lib/test/fixtures/recognition/*.json, taken from
// port-experimente src/lab/wiedererkennung/traces at c71dc13): two people
// with two devices each, every step's effect, what the device shows after
// it, what each person still owes, and the state at rest. The events and
// who knows what (a person's candidates and acknowledgements at once, a
// device's tuples, unions, probes and intents by sync) are the model's;
// every decision is the library's.
// A trace's `control` block is the model's outcome under one of its control
// runs (a probe read once, no proven head). The library has no such switch;
// the block is reference data of the model and is not read here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { admitted, canVerify, heads, noFacts, outstanding, pairOf, relationships, travelsOn as sendsOn, tuplesOf, unionFacts, withHits, withUnited } from '../dist/trust/recognition.js'

const DIR = new URL('./fixtures/recognition/', import.meta.url)
const traces = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')))
const DEVICES = ['a1', 'a2', 'b1', 'b2']
const personOf = (d) => d[0], other = (p) => (p === 'a' ? 'b' : 'a'), both = (p) => [p + '1', p + '2']
const sibling = (d) => d[0] + (d[1] === '1' ? '2' : '1')

function world (setup) {
  const rank = setup.rank ?? setup.tuples
  const above = (x, y) => rank.indexOf(x) > rank.indexOf(y)
  // a device keeps the probes it fetched with what they list: the counterpart's candidates of the tuple, fixed at its opening
  const dev = Object.fromEntries(DEVICES.map((d) => [d, { tuples: [], probes: {}, united: [], owed: {} }]))
  const people = { a: { candidates: {}, acknowledged: [], waiting: [] }, b: { candidates: {}, acknowledged: [], waiting: [] } }
  /** what a device knows, as the library's facts */
  const facts = (d) => {
    const me = personOf(d), x = dev[d]
    return { tuples: x.tuples, candidates: people[me].candidates, probes: x.probes, united: x.united, owed: x.owed, acknowledged: people[me].acknowledged }
  }
  const keep = (d, f) => { dev[d].united = [...f.united]; dev[d].owed = { ...f.owed } }
  const read = (d) => keep(d, withHits(facts(d), above))
  /** a person's facts over both its devices */
  const person = (p) => both(p).map(facts).reduce(unionFacts, noFacts())
  const owes = (p) => outstanding(person(p), setup.tuples)
  const travelsOn = (p, pair) => sendsOn(person(p), pair)
  const add = (xs, x) => (xs.includes(x) ? xs : [...xs, x].sort())

  function apply (e) {
    if ('open' in e) {
      const me = personOf(e.on)
      people[me].candidates = { ...people[me].candidates, [e.open]: heads(facts(e.on), above) }
      dev[e.on].tuples = add(dev[e.on].tuples, e.open)
      people[other(me)].waiting = add(people[other(me)].waiting, e.open)
      read(e.on)
      return true
    }
    if ('fetchProbe' in e) {
      const me = personOf(e.on)
      assert.ok(people[me].waiting.includes(e.fetchProbe) && dev[e.on].tuples.includes(e.fetchProbe), 'the probe waits and its tuple is held')
      people[me].waiting = people[me].waiting.filter((t) => t !== e.fetchProbe)
      dev[e.on].probes = { ...dev[e.on].probes, [e.fetchProbe]: [...people[other(me)].candidates[e.fetchProbe]] }
      read(e.on)
      return true
    }
    if ('fetchMapping' in e) {
      const me = personOf(e.on), sender = other(me), via = travelsOn(sender, e.fetchMapping)
      assert.ok(owes(sender).includes(e.fetchMapping) && dev[e.on].tuples.includes(via), 'the mapping is owed and its tuple is held')
      if (!canVerify(facts(e.on), e.fetchMapping)) return false
      keep(e.on, withUnited(facts(e.on), e.fetchMapping, via))
      people[sender].acknowledged = add(people[sender].acknowledged, e.fetchMapping)
      for (const d of [e.on, ...both(sender)]) read(d)
      return true
    }
    assert.equal(e.to, sibling(e.sync))
    // everything the receiving device holds afterwards is what the library's union gives, the probes included
    const f = unionFacts(facts(e.sync), facts(e.to))
    dev[e.to].tuples = [...f.tuples]
    dev[e.to].probes = { ...f.probes }
    keep(e.to, f)
    read(e.to)
    return true
  }
  const shows = (d) => relationships(dev[d].tuples, dev[d].united)
  return { apply, shows, owes, people, facts, above, headsOf: (d) => heads(facts(d), above) }
}

for (const t of traces) {
  test(`recognition, trace ${t.name}: every step's effect, what the device shows after it, what is still owed; the state at rest`, () => {
    const w = world(t.setup)
    for (const [i, s] of t.steps.entries()) {
      const { effect, after, ...event } = s
      const on = 'sync' in event ? event.to : event.on
      assert.equal(w.apply(event), effect, `step ${i + 1} ${JSON.stringify(event)}: effect`)
      assert.deepEqual(w.shows(on), after.relationships, `step ${i + 1} ${JSON.stringify(event)}: relationships`)
      assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, after.stillOwed, `step ${i + 1} ${JSON.stringify(event)}: still owed`)
    }
    for (const d of DEVICES) assert.deepEqual(w.shows(d), t.expect.relationships[d], `at rest: ${d}`)
    assert.deepEqual(w.people.a.candidates, t.expect.candidates.a)
    assert.deepEqual(w.people.b.candidates, t.expect.candidates.b)
    assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, t.expect.stillOwed)
  })
}

test('recognition: all thirteen traces of the model are read', () => {
  assert.equal(traces.length, 13)
})

test('recognition: the head is the tuple of the highest rank, not the one opened last; a pair is admitted either way round', () => {
  const f = { ...noFacts(), tuples: ['t1', 't2'], candidates: { t1: [], t2: ['t1'] }, united: [pairOf('t1', 't2')] }
  assert.deepEqual(heads(f, (x, y) => x > y), ['t2'])
  assert.deepEqual(heads(f, (x, y) => x < y), ['t1'])
  assert.equal(admitted(f, 't1', 't2'), true)
  assert.equal(admitted(f, 't2', 't1'), true)
  assert.deepEqual(tuplesOf(pairOf('t2', 't1')), ['t1', 't2'])
})

test('recognition: the facts of two holders come together in either order, and twice is once', () => {
  const x = { ...noFacts(), tuples: ['t1'], candidates: { t1: [] }, owed: { 't1+t2': ['t2'] }, united: ['t1+t2'] }
  const y = { ...noFacts(), tuples: ['t2', 't1'], candidates: { t2: ['t1'] }, probes: { t2: ['t1'] }, owed: { 't1+t2': ['t1'] }, acknowledged: ['t1+t2'] }
  assert.deepEqual(unionFacts(x, y), unionFacts(y, x))
  assert.deepEqual(unionFacts(unionFacts(x, y), y), unionFacts(x, y))
  // two holders took the pair on for two tuples: both stay, and the person sends on the lower
  assert.deepEqual(unionFacts(x, y).owed['t1+t2'], ['t1', 't2'])
  assert.equal(sendsOn(unionFacts(x, y), 't1+t2'), 't1')
  assert.deepEqual(unionFacts(x, y).probes, { t2: ['t1'] })
})

// A probe a sibling fetched is read from the copy the union handed over: a hit on it shows the copy arrived.
test('recognition: a probe the sibling fetched hits on the device that got it by the union of the facts', () => {
  const sibling = { ...noFacts(), tuples: ['t2'], candidates: { t1: [], t2: ['t1'] }, probes: { t2: ['t1'] } }
  const here = { ...noFacts(), tuples: ['t1', 't2'], candidates: { t1: [], t2: ['t1'] } }
  const above = (x, y) => x > y
  assert.deepEqual(withHits(here, above).owed, {}, 'no probe kept here: no hit')
  assert.deepEqual(withHits(unionFacts(sibling, here), above).owed, { 't1+t2': ['t2'] })
})

// The head after a whole schedule, not rank in isolation: without the trace's rank this would be t2.
test('recognition, trace met-again-older-ranks-higher: the relationship\'s head is the older tuple on both sides; under met-again\'s rank the later one', () => {
  const run = (name) => {
    const t = traces.find((x) => x.name === name), w = world(t.setup)
    for (const { effect, after, ...event } of t.steps) w.apply(event)
    return [w.headsOf('a1'), w.headsOf('b1')]
  }
  assert.deepEqual(run('met-again-older-ranks-higher'), [['t1'], ['t1']])
  assert.deepEqual(run('met-again'), [['t2'], ['t2']])
})

// R5 with R10: a kept probe is read again when what the holder has grows. Before the sibling's facts arrive the listed
// tuple is not held and nothing is taken on; after them it is the head, joined to a candidate by a proven pair, and hits.
test('recognition: a kept probe that names a tuple not held gives no hit; once the sibling\'s facts bring the proven pair it does', () => {
  const above = (x, y) => x > y
  const stale = { ...noFacts(), tuples: ['t1', 't3'], candidates: { t1: [], t2: ['t1'], t3: ['t1'] }, probes: { t3: ['t2'] } }
  assert.deepEqual(withHits(stale, above).owed, {})
  const sibling = { ...noFacts(), tuples: ['t1', 't2'], candidates: stale.candidates, united: ['t1+t2'], owed: { 't1+t2': ['t2'] }, acknowledged: ['t1+t2'] }
  assert.deepEqual(withHits(unionFacts(stale, sibling), above).owed, { 't1+t2': ['t2'], 't2+t3': ['t3'] })
  // not proven yet (the acknowledgement missing): no hit
  assert.deepEqual(withHits(unionFacts(stale, { ...sibling, acknowledged: [] }), above).owed, { 't1+t2': ['t2'] })
})
