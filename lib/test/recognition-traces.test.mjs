#!/usr/bin/env node
// The recognition rule of the library (trust/recognition.ts) against the
// traces of the model (lib/test/fixtures/recognition/*.json, byte-for-byte
// copies of port-experimente src/lab/wiedererkennung/traces at cbba6fb):
// two people with two devices each, or one each with a start carried over
// from chaining; every step's effect, what the device shows after it, what
// each person still owes, the heads where the trace names them, and the
// state at rest. The events and who knows what (a person's candidates,
// acknowledgements and resting pairs at once, a device's tuples, unions,
// probes and intents by sync, whether a person still runs the earlier
// version) are the model's; every decision is the library's.
// A trace's `control` block is the model's outcome under one of its control
// runs (a probe read once, no proven head, no new probe at the upgrade). The
// library has no such switch; the block is reference data of the model and
// is not read here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import {
  admitted, afterFreshProbe, afterTime, back, canVerify, canWake, groups, heads, hitsOn, noFacts, noRest, outstanding, pairOf, reprobes, resting, sent,
  restWithout, travelsOn as sendsOn, tuplesOf, unionFacts, withAcknowledged, withHits, withUnited, withUpgrade, withoutTuples, woken,
} from '../dist/trust/recognition.js'

const DIR = new URL('./fixtures/recognition/', import.meta.url)
const traces = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')))
const DEVICES = ['a1', 'a2', 'b1', 'b2']
const personOf = (d) => d[0], other = (p) => (p === 'a' ? 'b' : 'a'), both = (p) => [p + '1', p + '2']
const sibling = (d) => d[0] + (d[1] === '1' ? '2' : '1')
const add = (xs, x) => (xs.includes(x) ? xs : [...xs, x].sort())
const sortedList = (xs) => [...xs].sort()

function world (setup) {
  const rank = setup.rank ?? setup.tuples
  const above = (x, y) => rank.indexOf(x) > rank.indexOf(y)
  const dev = Object.fromEntries(DEVICES.map((d) => [d, { ...noFacts(), candidates: undefined, acknowledged: undefined }]))
  const people = Object.fromEntries(['a', 'b'].map((p) => [p, { candidates: {}, acknowledged: [], waiting: [], ackWaiting: [], rest: noRest(), found: {}, old: false, left: [], late: {} }]))
  // a start carried over (`begin`): what the earlier version left, on the person's first device
  for (const p of ['a', 'b']) {
    const side = setup.begin?.[p]
    if (!side) continue
    const d = dev[p + '1'], me = people[p], them = setup.begin[other(p)]
    d.tuples = sortedList(side.chains.flat())
    d.gone = sortedList(side.gone ?? [])
    const chained = {}, chainHeads = []
    for (const chain of side.chains) {
      for (let i = 1; i < chain.length; i++) chained[pairOf(chain[i - 1], chain[i])] = chain[i]
      if (chain.length > 1) chainHeads.push(chain[chain.length - 1])
    }
    d.chained = chained; d.chainHeads = sortedList(chainHeads)
    // a kept probe lists what the counterpart's opening of that tuple listed
    d.probes = Object.fromEntries((side.kept ?? []).map((t) => [t, sortedList(them.candidates[t] ?? [])]))
    me.candidates = Object.fromEntries(d.tuples.map((t) => [t, sortedList(side.candidates[t] ?? [])]))
    me.found = { ...(side.found ?? {}) }
    me.old = true
  }
  /** what a device knows, as the library's facts */
  const facts = (d) => ({ ...dev[d], candidates: people[personOf(d)].candidates, acknowledged: people[personOf(d)].acknowledged })
  const keep = (d, f) => { for (const k of ['tuples', 'probes', 'united', 'owed', 'chained', 'chainHeads', 'gone']) dev[d][k] = f[k] }
  /** a device reads the probes it holds; `fresh`, the tuple whose probe has just arrived, brings a lapsed pair it hits back */
  const read = (d, fresh) => {
    const me = people[personOf(d)]
    if (me.old) return
    if (fresh !== undefined) me.rest = afterFreshProbe(facts(d), me.rest, above, fresh)
    keep(d, withHits(facts(d), above))
  }
  const person = (p) => both(p).map(facts).reduce(unionFacts, noFacts())
  const owes = (p) => outstanding(person(p), setup.tuples, people[p].rest)
  const travelsOn = (p, pair) => sendsOn(person(p), pair)
  const snapshot = () => JSON.stringify({ dev, people })

  function apply (e) {
    if ('open' in e) {
      const me = personOf(e.on)
      people[me].candidates = { ...people[me].candidates, [e.open]: heads(facts(e.on), above) }
      dev[e.on].tuples = add(dev[e.on].tuples, e.open)
      // (a probe for a tuple the counterpart left waits for nobody)
      if (!people[other(me)].left.includes(e.open)) people[other(me)].waiting = add(people[other(me)].waiting, e.open)
      read(e.on)
      return true
    }
    if ('fetchProbe' in e) {
      const me = personOf(e.on)
      assert.ok(people[me].waiting.includes(e.fetchProbe) && dev[e.on].tuples.includes(e.fetchProbe), 'the probe waits and its tuple is held')
      people[me].waiting = people[me].waiting.filter((t) => t !== e.fetchProbe)
      dev[e.on].probes = { ...dev[e.on].probes, [e.fetchProbe]: [...people[other(me)].candidates[e.fetchProbe]] }
      read(e.on, e.fetchProbe)
      return true
    }
    if ('depart' in e) {
      // R15: the relationship of the device that holds the tuple leaves the person
      const me = personOf(e.on), mine = people[me]
      assert.ok((setup.single || setup.additive) && !mine.old && dev[e.on].tuples.includes(e.depart), 'a person on this version departs a relationship it holds')
      const gone = groups(facts(e.on)).find((g) => g.includes(e.depart))
      const ends = (p) => tuplesOf(p).some((t) => gone.includes(t))
      // what it still owed over a pair with such an end may be under way already
      for (const p of owes(me)) if (ends(p)) mine.late[p] = travelsOn(me, p)
      mine.left = sortedList([...new Set([...mine.left, ...gone])])
      for (const d of setup.additive ? [e.on] : both(me)) keep(d, withoutTuples(facts(d), gone))
      mine.waiting = mine.waiting.filter((t) => !gone.includes(t))
      mine.acknowledged = withoutTuples({ ...noFacts(), tuples: gone, acknowledged: mine.acknowledged }, gone).acknowledged
      mine.ackWaiting = mine.ackWaiting.filter((p) => !ends(p))
      mine.found = Object.fromEntries(Object.entries(mine.found).filter(([p]) => !ends(p)))
      mine.rest = restWithout(mine.rest, gone)
      return true
    }
    if ('lose' in e) {
      assert.ok(Object.hasOwn(people[e.of].late, e.lose), 'the mapping was owed when its person left an end of the pair')
      delete people[e.of].late[e.lose]
      return true
    }
    if ('fetchMapping' in e && Object.hasOwn(people[other(personOf(e.on))].late, e.fetchMapping)) {
      // a mapping of a person that has left an end of the pair: delivered once, verified like any other, answered to nobody
      const me = personOf(e.on), sender = other(me), via = people[sender].late[e.fetchMapping]
      assert.ok(dev[e.on].tuples.includes(via), 'its tuple is held')
      delete people[sender].late[e.fetchMapping]
      if (people[me].old || !canVerify(facts(e.on), e.fetchMapping)) return true
      keep(e.on, withUnited(facts(e.on), e.fetchMapping, via))
      people[me].rest = back(people[me].rest, e.fetchMapping)
      read(e.on)
      return true
    }
    if ('fetchMapping' in e) {
      const me = personOf(e.on), sender = other(me), via = travelsOn(sender, e.fetchMapping)
      assert.ok(owes(sender).includes(e.fetchMapping) && dev[e.on].tuples.includes(via), 'the mapping is owed and its tuple is held')
      const before = snapshot()
      // a mapping a sign of life woke is sent once: this was the sending, whatever comes of it
      const wasWoken = people[sender].rest.awake.includes(e.fetchMapping)
      people[sender].rest = sent(people[sender].rest, e.fetchMapping)
      if (people[me].old || !canVerify(facts(e.on), e.fetchMapping)) return wasWoken
      keep(e.on, withUnited(facts(e.on), e.fetchMapping, via))
      people[me].rest = back(people[me].rest, e.fetchMapping)
      if (setup.ackApart) people[sender].ackWaiting = add(people[sender].ackWaiting, e.fetchMapping)
      else people[sender].acknowledged = withAcknowledged({ ...noFacts(), acknowledged: people[sender].acknowledged }, e.fetchMapping).acknowledged
      for (const d of [e.on, ...both(sender)]) read(d)
      return !setup.ackApart || snapshot() !== before
    }
    if ('fetchAck' in e || 'dropAck' in e) {
      const me = people[personOf(e.on)], pair = e.fetchAck ?? e.dropAck
      assert.ok(me.ackWaiting.includes(pair), 'the acknowledgement is on its way')
      me.ackWaiting = me.ackWaiting.filter((x) => x !== pair)
      if ('dropAck' in e) return true
      me.acknowledged = withAcknowledged({ ...noFacts(), acknowledged: me.acknowledged }, pair).acknowledged
      me.rest = back(me.rest, pair)
      for (const d of both(personOf(e.on))) read(d)
      return true
    }
    if ('upgrade' in e) {
      const me = people[e.upgrade]
      assert.ok(me.old, 'only a person on the earlier version upgrades')
      me.old = false
      for (const d of both(e.upgrade)) {
        keep(d, withUpgrade(facts(d), d.endsWith('1') ? me.found : {}))
        for (const h of reprobes(facts(d), above)) if (!people[other(e.upgrade)].left.includes(h)) people[other(e.upgrade)].waiting = add(people[other(e.upgrade)].waiting, h)
        read(d)
      }
      return true
    }
    if ('tick' in e) {
      assert.ok(owes(e.tick).length > 0, 'something is owed when the time passes')
      people[e.tick].rest = afterTime(person(e.tick), people[e.tick].rest, setup.tuples)
      return true
    }
    if ('wake' in e) {
      assert.ok(canWake(people[e.of].rest, e.wake), 'a sign of life wakes a resting pair')
      people[e.of].rest = woken(people[e.of].rest, e.wake)
      return true
    }
    assert.equal(e.to, sibling(e.sync))
    // everything the receiving device holds afterwards is what the library's union gives, the probes included
    keep(e.to, unionFacts(facts(e.sync), facts(e.to)))
    read(e.to)
    return true
  }
  const shows = (d) => groups(facts(d))
  return { apply, shows, owes, people, facts, above, headsOf: (d) => heads(facts(d), above) }
}

const at = (e) => ('sync' in e ? e.to : 'on' in e ? e.on : `${e.upgrade ?? e.tick ?? e.of}1`)
const eventOf = ({ effect, after, ...event }) => event

for (const t of traces) {
  test(`recognition, trace ${t.name}: every step's effect, what the device shows after it, what is still owed, the heads; the state at rest`, () => {
    const w = world(t.setup)
    for (const [i, s] of t.steps.entries()) {
      const event = eventOf(s), d = at(event), name = `step ${i + 1} ${JSON.stringify(event)}`
      assert.equal(w.apply(event), s.effect, `${name}: effect`)
      assert.deepEqual(w.shows(d), s.after.relationships, `${name}: relationships`)
      assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, s.after.stillOwed, `${name}: still owed`)
      if (s.after.heads) assert.deepEqual(w.headsOf(d), s.after.heads, `${name}: heads`)
    }
    for (const d of DEVICES) assert.deepEqual(w.shows(d), t.expect.relationships[d], `at rest: ${d}`)
    assert.deepEqual(w.people.a.candidates, t.expect.candidates.a)
    assert.deepEqual(w.people.b.candidates, t.expect.candidates.b)
    assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, t.expect.stillOwed)
    if (t.expect.heads) for (const p of ['a', 'b']) assert.deepEqual(w.headsOf(p + '1'), t.expect.heads[p], `at rest: heads of ${p}`)
    if (t.expect.closed) for (const p of ['a', 'b']) assert.deepEqual({ dormant: [...w.people[p].rest.dormant], lapsed: [...w.people[p].rest.lapsed] }, t.expect.closed[p], `at rest: resting pairs of ${p}`)
    assert.deepEqual({ a: w.people.a.left, b: w.people.b.left }, t.expect.left ?? { a: [], b: [] }, 'at rest: the tuples each person left')
  })
}


/** The traces this file plays, by name, each with the SHA-256 of its bytes: the copies of the model's traces as
 *  they were taken over. A trace replaced by another, one changed in a place this replay does not read (its
 *  `control` block is the model's and is not read here), or one that is missing fails here. Regenerated traces
 *  come with a new table, on purpose. */
const COPIES = {
  'chain-acknowledged-before-the-answer': '712cd371b3362b7b75263ed67147e25a35564272eb750278d8f16032510daf41',
  'chain-acknowledgement-late': '4d88674e7fe392e3432745f24c669619d89b7d3bec3b9022e11731a8d2aaf7d0',
  'chain-acknowledgement-lost': 'be865e78d482fa4dab2423cad0a21e80cd3ea1f71054e90cc5ca00c752fe1f38',
  'chain-keys-gone-on-one-side': '65ac8bfc50a3c03a3c513e533080d9f5a3d494cbf7a8878581607a5ebedacaad',
  'crossed-before-the-upgrade': '7382e8c1b7aae346dda091b3df9e74ba66ba9770d8c8b83cc4466ab8cddd2bfc',
  'crossed-opening': 'e923b2011c7ecf7b8df6b273a736850daddec369e951cec379b531252f050618',
  'departed-a-chain-carried-over': '532d8ac4256a1b49eb3c23838d33ed5ef5d786fa20276f248c10c84fd74c3b50',
  'departed-after-the-answer-left': '6fd979b5399690c2a113cd4478f037efc9019d9995cff7836aba3c774e87ed48',
  'departed-after-uniting': '86aad8e5a152c69d09f42ed000630ad222dc8db8d4784005ab9a8ac6defef93a',
  'departed-and-met-again': 'dac0ff8b989cb5a072e0df2633d522b60d54ceba986593242bfd84918cfd1a5f',
  'departed-before-the-answer-left': '4c62b33fa10ed11a12f320a6ac0385954fbd4245691ccc4f46b256592616cf40',
  'departed-the-tuple-between': '95ed08de511e361fe1c323d3850470a77e580d69b4601e57a66b3f4e268ac0f5',
  'departed-with-a-mapping-under-way': 'cd13264662543a81d4cb43fd39ed566236bdd741da49b67cf008934ec36cd188',
  'departure-undone-by-a-sibling': 'f3435a1a3dab944a283ec20a638876bbabd5da83d89315ee8c68ebb42aa554f2',
  'fresh-ones-first': '4fb816bbe572cb24c6abc2263c9cd42766a97e010200eac122aec766fc1ff593',
  'head-changed-before-the-answer': '8a61cf942814e6fe68c307d3f5585cf53b6f499ef31e2034d4b6191457d3ff6c',
  'heads-apart-until-a-sign-of-life': '4f68696216b5e1c7936ac65411b2ec94a40bcb628a0cd968186f63bcaec994de',
  'joined-by-a-third': '68dbaee0c28ea0cf6b63dc216d8c2da1f23f47b8cd6447636b32432228f0448b',
  'lapsed-and-a-new-probe': '1289aaf9b4ec7f513cb8e9f8c2cd1ad5e79decdd4e955d64dbca0d31df74cf93',
  'lapsed-on-both-sides': '952bfe929599799d9f90dd2eea3dc3a82d746b2e7a742439ce72b5a8e183ddcf',
  'mapping-not-verifiable': '357bc9c120721e44050edc4092866adce081cf38c888baabf6d04a2d5a92cffb',
  'met-again-older-ranks-higher': '519408a600f53974dd1602bbc028bd857d8035fbd5bc356fee9d15ea29a764e6',
  'met-again': 'd6b26ab9ed80ec046af0734b969cc233841807664c84d12d69ef8cead4317cde',
  'probe-read-again': '3f1d6bacbc1af1f4e52f615a3f1f456d61bb0dc7c32f3ee8ad209c6d6d8214d4',
  'proven-by-the-acknowledgement': '1ab067ba545a1e2cbb409efda406d74aa910919f424549b7de0d41f6d0f07f56',
  'proven-head-carried-over-other-rank': 'dcfe06f3c93bdf6d2372a250067f1f0b78920aab890b051a440c21d34f5d82fc',
  'proven-head-carried-over': '9fdf045c5102b8bd61d253ea638a4d09a53a2acf4a2a65e98e1b7b4a120dbc1a',
  'settled-by-a-path': '673e2857de2fd63ee9c96ff32804a36e597224d6189ec85db6d793c04df3e5ea',
  'stale-device-other-rank': 'a0b50efab8f4e59dd7a41157ebc6e1385e464245ea8baf6b9d839a58b292c99f',
  'stale-device': 'b5beafff8186709a244ca1165c078cce53ba482680ef44c490a8c3785c8ba005',
  'two-devices-apart': '271fc348fb0e3db74d965ede38751d4e1545112ebccece9c22c3dea5b9cf5269',
  'two-grown-relationships': 'd26d5ec9a731af907710c291552136dcddae850faa23fd20a249a889b2021f09',
  'upgraded-after-the-pause': '4a0efb605a45c5c688c935626fed2d2a5a990140f9d1a7833393bb5ffb68b29c',
}

test('recognition-traces: the traces are the copies that were taken over — every name, every byte', async () => {
  const { createHash } = await import('node:crypto')
  const found = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => [f.slice(0, -5), createHash('sha256').update(readFileSync(new URL(f, DIR))).digest('hex')]))
  assert.deepEqual(found, COPIES)
  assert.deepEqual(traces.map((t) => t.name).sort(), Object.keys(COPIES).sort(), 'each file holds the trace it is named after')
})

test('recognition: all thirty-three traces of the model are read, fourteen of them with heads and resting pairs, eight with a departure', () => {
  assert.equal(traces.length, 33)
  assert.equal(traces.filter((t) => t.expect.heads && t.expect.closed).length, 14)
  assert.equal(traces.filter((t) => t.steps.some((s) => 'depart' in s)).length, 8)
})

/** a world run through the trace's first `n` steps (all of them by default) */
const runTo = (t, n = t.steps.length) => { const w = world(t.setup); for (const s of t.steps.slice(0, n)) w.apply(eventOf(s)); return w }
const trace = (name) => traces.find((x) => x.name === name)

test('recognition: the head is the tuple of the highest rank, not the one opened last; a pair is admitted either way round', () => {
  const f = { ...noFacts(), tuples: ['t1', 't2'], candidates: { t1: [], t2: ['t1'] }, united: [pairOf('t1', 't2')] }
  assert.deepEqual(heads(f, (x, y) => x > y), ['t2'])
  assert.deepEqual(heads(f, (x, y) => x < y), ['t1'])
  assert.equal(admitted(f, 't1', 't2'), true)
  assert.equal(admitted(f, 't2', 't1'), true)
  assert.deepEqual(tuplesOf(pairOf('t2', 't1')), ['t1', 't2'])
})

test('recognition: the facts of two holders come together in either order, and twice is once', () => {
  const x = { ...noFacts(), tuples: ['t1'], candidates: { t1: [] }, owed: { 't1+t2': ['t2'] }, united: ['t1+t2'], chained: { 't0+t1': 't1' }, gone: ['t0'] }
  const y = { ...noFacts(), tuples: ['t2', 't1'], candidates: { t2: ['t1'] }, probes: { t2: ['t1'] }, owed: { 't1+t2': ['t1'] }, acknowledged: ['t1+t2'], chainHeads: ['t1'] }
  assert.deepEqual(unionFacts(x, y), unionFacts(y, x))
  assert.deepEqual(unionFacts(unionFacts(x, y), y), unionFacts(x, y))
  // two holders took the pair on for two tuples: both stay, and the person sends on the lower
  assert.deepEqual(unionFacts(x, y).owed['t1+t2'], ['t1', 't2'])
  assert.equal(sendsOn(unionFacts(x, y), 't1+t2'), 't1')
  assert.deepEqual(unionFacts(x, y).probes, { t2: ['t1'] })
  assert.deepEqual([unionFacts(x, y).chained, unionFacts(x, y).chainHeads, unionFacts(x, y).gone], [{ 't0+t1': 't1' }, ['t1'], ['t0']])
})

// A probe a sibling fetched is read from the copy the union handed over: a hit on it shows the copy arrived.
test('recognition: a probe the sibling fetched hits on the device that got it by the union of the facts', () => {
  const sib = { ...noFacts(), tuples: ['t2'], candidates: { t1: [], t2: ['t1'] }, probes: { t2: ['t1'] } }
  const here = { ...noFacts(), tuples: ['t1', 't2'], candidates: { t1: [], t2: ['t1'] } }
  const above = (x, y) => x > y
  assert.deepEqual(withHits(here, above).owed, {}, 'no probe kept here: no hit')
  assert.deepEqual(withHits(unionFacts(sib, here), above).owed, { 't1+t2': ['t2'] })
})

// The head after a whole schedule, not rank in isolation: without the trace's rank this would be t2.
test('recognition, trace met-again-older-ranks-higher: the relationship\'s head is the older tuple on both sides; under met-again\'s rank the later one', () => {
  const run = (name) => { const w = runTo(trace(name)); return [w.headsOf('a1'), w.headsOf('b1')] }
  assert.deepEqual(run('met-again-older-ranks-higher'), [['t1'], ['t1']])
  assert.deepEqual(run('met-again'), [['t2'], ['t2']])
})

// R5 with R10: a kept probe is read again when what the holder has grows. Before the sibling's facts arrive the listed
// tuple is not held and nothing is taken on; after them it is the head, joined to a candidate by a proven pair, and hits.
test('recognition: a kept probe that names a tuple not held gives no hit; once the sibling\'s facts bring the proven pair it does', () => {
  const above = (x, y) => x > y
  const stale = { ...noFacts(), tuples: ['t1', 't3'], candidates: { t1: [], t2: ['t1'], t3: ['t1'] }, probes: { t3: ['t2'] } }
  assert.deepEqual(withHits(stale, above).owed, {})
  const sib = { ...noFacts(), tuples: ['t1', 't2'], candidates: stale.candidates, united: ['t1+t2'], owed: { 't1+t2': ['t2'] }, acknowledged: ['t1+t2'] }
  assert.deepEqual(withHits(unionFacts(stale, sib), above).owed, { 't1+t2': ['t2'], 't2+t3': ['t3'] })
  // not proven yet (the acknowledgement missing): no hit
  assert.deepEqual(withHits(unionFacts(stale, { ...sib, acknowledged: [] }), above).owed, { 't1+t2': ['t2'] })
})

// R13: two relationships of two tuples each joined; the other order, the other person verifying first and over another
// pair, ends in the same relationship and the same head.
test('recognition, trace two-grown-relationships: the same relationship and the same head in both orders', () => {
  const t = trace('two-grown-relationships')
  const join = t.steps.findIndex((s) => 'fetchMapping' in s && s.fetchMapping === 't1+t4')
  assert.deepEqual(t.steps[join - 1].after.relationships, [['t1', 't2'], ['t3', 't4']])
  const w = runTo(t, join)
  for (const e of [{ fetchMapping: 't2+t4', on: 'b1' }, { fetchMapping: 't2+t4', on: 'a1' }]) assert.equal(w.apply(e), true)
  // bring it to rest: every mapping still owed is fetched by the other person, every acknowledgement fetched
  for (let moved = true; moved;) {
    moved = false
    for (const p of ['a', 'b']) {
      for (const pair of w.people[p].ackWaiting) { w.apply({ fetchAck: pair, on: p + '1' }); moved = true }
      for (const pair of w.owes(p)) if (w.apply({ fetchMapping: pair, on: other(p) + '1' })) moved = true
    }
  }
  for (const d of ['a1', 'b1']) {
    assert.deepEqual(w.shows(d), [['t1', 't2', 't3', 't4']])
    assert.deepEqual(w.headsOf(d), ['t4'])
  }
  assert.deepEqual([w.owes('a'), w.owes('b')], [[], []])
})

// R13: an acknowledgement over a pair whose tuples are in two relationships gives no head: the two stay as they are.
test('recognition: an acknowledgement over two relationships moves no head', () => {
  const t = trace('upgraded-after-the-pause')
  const w = world({ ...t.setup, rank: ['x', 'p'] })
  for (const e of [{ upgrade: 'a' }, { upgrade: 'b' }, { fetchMapping: 'p+x', on: 'b1' }, { fetchAck: 'p+x', on: 'a1' }]) w.apply(e)
  assert.deepEqual(w.shows('a1'), [['p'], ['x']])
  assert.deepEqual(w.headsOf('a1'), ['p', 'x'])
})

// R14: a sign of life gives one sending. If the time passes before it is sent, that sending is over and the pair rests.
test('recognition: wake, then the time passes before the mapping is sent: the pair rests again and is not sent', () => {
  const t = trace('chain-acknowledgement-late')
  const w = runTo(t, t.steps.findIndex((s) => 'wake' in s) + 1)
  assert.deepEqual(w.owes('b'), ['p+x'])
  w.apply({ tick: 'b' })
  assert.deepEqual([[...w.people.b.rest.awake], [...w.people.b.rest.dormant], w.owes('b')], [[], ['p+x'], []])
  // woken once more, it is sent and verified
  w.apply({ wake: 'p+x', of: 'b' })
  assert.equal(w.apply({ fetchMapping: 'p+x', on: 'a1' }), true)
})

// R14: what a sign of life permits is one sending of a resting pair. When the pair comes back another way, that
// permission is void: the next time the time passes, the pair rests and is not sent.
test('recognition: a lapsed pair woken, then brought back by a new probe: after the time passes again it is not sent', () => {
  const t = trace('lapsed-and-a-new-probe')
  const w = world(t.setup)
  for (const e of [{ upgrade: 'a' }, { fetchMapping: 'p+x', on: 'b1' }, { tick: 'a' }, { wake: 'p+x', of: 'a' }, { upgrade: 'b' }, { fetchProbe: 'x', on: 'a1' }]) w.apply(e)
  assert.deepEqual([[...w.people.a.rest.lapsed], [...w.people.a.rest.awake], w.owes('a')], [[], [], ['p+x']])
  w.apply({ tick: 'a' })
  assert.deepEqual([[...w.people.a.rest.lapsed], [...w.people.a.rest.awake], w.owes('a')], [['p+x'], [], []])
  // and a sign of life then gives one sending again
  w.apply({ wake: 'p+x', of: 'a' })
  assert.deepEqual(w.owes('a'), ['p+x'])
})

test('recognition: what rests, in the functions alone (R14)', () => {
  const f = { ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { x: ['p'], y: ['p'] }, owed: { 'p+x': ['x'], 'p+y': ['y'] }, united: ['p+x'] }
  const r = afterTime(f, noRest())
  assert.deepEqual([[...r.dormant], [...r.lapsed], [...r.awake]], [['p+x'], ['p+y'], []], 'united rests dormant, a hit alone lapsed')
  assert.deepEqual(outstanding(f, f.tuples, r), [])
  assert.equal(resting(r, 'p+x'), true)
  assert.equal(canWake(r, 'p+q'), false, 'a pair that does not rest is not woken')
  const w = woken(r, 'p+y')
  assert.deepEqual(outstanding(f, f.tuples, w), ['p+y'])
  assert.equal(woken(w, 'p+y'), w, 'woken twice is once')
  assert.deepEqual(outstanding(f, f.tuples, sent(w, 'p+y')), [], 'the one sending is done')
  assert.deepEqual(outstanding(f, f.tuples, back(w, 'p+y')), ['p+y'], 'back: owed again')
  assert.deepEqual(afterTime(f, back(w, 'p+y')).lapsed, ['p+y'], 'back and the time passes again: rests again, no permission left')
  // a chained pair rests dormant though it was never united
  assert.deepEqual(afterTime({ ...f, owed: { 'p+y': ['y'] }, chained: { 'p+y': 'y' } }, noRest()).dormant, ['p+y'])
})

test('recognition: a key that goes later takes the pair out of what is sent, the fact that it was taken on stays (R12, R14, #290)', () => {
  // a hit over p+x and a verified pair p+y, both taken on; the time passes, a sign of life wakes both
  const f = { ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { x: ['p'], y: ['p'] }, owed: { 'p+x': ['x'], 'p+y': ['y'] }, united: ['p+y'] }
  const r = afterTime(f, noRest())
  assert.deepEqual([[...r.dormant], [...r.lapsed]], [['p+y'], ['p+x']])
  const w = woken(woken(r, 'p+x'), 'p+y')
  assert.deepEqual(outstanding(f, f.tuples, w), ['p+x', 'p+y'], 'with every key there: each woken pair is sent once more')
  // the same facts after a key went: before the wake, or between the wake and the sending
  for (const [gone, left] of [[['x'], ['p+y']], [['y'], ['p+x']], [['p'], []]]) {
    const g = { ...f, gone }
    assert.deepEqual(outstanding(g, g.tuples, w), left, `gone ${gone}: no sending over a pair it is in`)
    assert.deepEqual(outstanding(g, g.tuples, woken(woken(afterTime(f, noRest()), 'p+x'), 'p+y')), left)
    assert.deepEqual(g.owed, f.owed, 'what was taken on stays')
    // not woken and never resting alike: a pair with a gone end is not sent
    assert.deepEqual(outstanding(g), left)
    // and the time passing does not put it to rest: there is nothing to wake later
    const t = afterTime(g, noRest())
    assert.deepEqual(sortedList([...t.dormant, ...t.lapsed]), left)
  }
  // the facts of two holders as one: the key gone on either is gone
  assert.deepEqual(outstanding(unionFacts(f, { ...noFacts(), tuples: ['x'], gone: ['x'] }), f.tuples, w), ['p+y'])
  // a pair that travels on a tuple outside it is held back by that tuple's key as well
  const v = { ...noFacts(), tuples: ['p', 'x', 'y'], owed: { 'p+x': ['y'] }, united: ['p+x'] }
  assert.deepEqual([outstanding(v), outstanding({ ...v, gone: ['y'] })], [['p+x'], []])
})

test('recognition: a tuple whose keys are gone is a member, never a head by a fact, never hit, never verified, nothing owed over it (R12)', () => {
  const above = (x, y) => x > y
  const f = { ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { p: [], x: ['p'], y: ['x'] }, chained: { 'p+x': 'x' }, chainHeads: ['x'], gone: ['x'], probes: { y: ['x'] } }
  assert.deepEqual(groups(f), [['p', 'x'], ['y']])
  assert.deepEqual(heads(f, above), ['x', 'y'], 'no pair with a fact: the chain\'s head stands')
  assert.deepEqual(hitsOn(f, above, 'y'), [], 'the gone tuple is not hit')
  assert.equal(canVerify(f, 'p+x'), false)
  assert.deepEqual(withUpgrade(f).owed, {}, 'no mapping owed over a chained pair with a gone tuple')
  assert.deepEqual(reprobes(f, above), [], 'neither the gone head nor a head with a kept probe is probed again')
  assert.deepEqual(reprobes({ ...f, probes: {} }, above), ['y'], 'a head without a kept probe, opened with a candidate, is')
  assert.deepEqual(reprobes({ ...f, probes: {}, candidates: { ...f.candidates, y: [] } }, above), [], 'one opened without a candidate is not')
})

// Cases no trace of the model reaches, each the one place a rule of R12 and R13 is held.
test('recognition: a tuple whose keys went after its pair was united is no head by that fact (R12, R13)', () => {
  const above = (x, y) => x > y
  const f = { ...noFacts(), tuples: ['p', 'x'], candidates: { x: ['p'] }, united: ['p+x'], acknowledged: ['p+x'] }
  assert.deepEqual(heads(f, above), ['x'])
  assert.deepEqual(heads({ ...f, gone: ['x'] }, above), ['p'], 'x ranks higher, its keys are gone: p')
})

test('recognition: an acknowledgement over tuples of two relationships does not move the head of a chain (R13)', () => {
  const above = (x, y) => x > y
  // p and x chained, the chain's head x; y apart. An acknowledgement over y+z, z in the chain, ranks z nowhere.
  const f = { ...noFacts(), tuples: ['p', 'x', 'y', 'z'], chained: { 'p+x': 'x', 'x+z': 'z' }, chainHeads: ['x'], acknowledged: ['y+z'] }
  assert.deepEqual(groups(f), [['p', 'x', 'z'], ['y']])
  assert.deepEqual(heads(f, above), ['x', 'y'])
  // over two tuples of the chain it does
  assert.deepEqual(heads({ ...f, acknowledged: ['p+z'] }, above), ['y', 'z'])
})

test('recognition: a probe kept on a tuple whose keys are gone hits nothing (R12)', () => {
  const above = (x, y) => x > y
  const f = { ...noFacts(), tuples: ['p', 'x'], candidates: { x: ['p'] }, probes: { x: ['p'] } }
  assert.deepEqual(hitsOn(f, above, 'x'), ['p+x'])
  assert.deepEqual(hitsOn({ ...f, gone: ['x'] }, above, 'x'), [])
  assert.deepEqual(withHits({ ...f, gone: ['x'] }, above).owed, {})
})

test('recognition: the upgrade takes on every hit the earlier version left unchained, on the tuple its probe came on, where the keys are there (R12)', () => {
  const f = { ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { x: ['p'], y: ['p'] }, chained: { 'p+x': 'x' } }
  assert.deepEqual(withUpgrade(f, { 'p+y': 'y' }).owed, { 'p+x': ['x'], 'p+y': ['y'] })
  assert.deepEqual(withUpgrade({ ...f, gone: ['y'] }, { 'p+y': 'y' }).owed, { 'p+x': ['x'] })
  assert.deepEqual(withUpgrade({ ...f, owed: { 'p+y': ['p'] } }, { 'p+y': 'y' }).owed['p+y'], ['p'], 'a pair taken on already keeps its tuple')
})
