// The pair register (trust/pair-register.ts): recognition over time for
// one holder. Checked against the model's traces with one device per
// person (two registers and a carrier between them), through a restart
// after every step, in generated orders, and case by case.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { groups, heads, noFacts, outstanding, pairOf, reprobes, travelsOn, tuplesOf, withoutTuples } from '../dist/trust/recognition.js'
import { carriedOver, checkInputOf, commit, departed, due, dutyOf, noRegister, plan } from '../dist/trust/pair-register.js'
import { checkMapping, hitEntry, issueMapping } from '../dist/continuity-mapping.js'
import { blindPrior, probeKeyOf } from '../dist/continuity.js'
import { jcs } from '../dist/index.js'

const DIR = new URL('./fixtures/recognition/', import.meta.url)
const traces = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')))
const single = traces.filter((t) => t.setup.single)
const other = (p) => (p === 'a' ? 'b' : 'a')
const sortedList = (xs) => [...xs].sort()
const add = (xs, x) => (xs.includes(x) ? xs : [...xs, x].sort())
const RETENTION = 1000, GAP = 10
/** a restart: the register is plain data */
const restart = (r) => JSON.parse(JSON.stringify(r))
const DUTIES = ['none', 'hit', 'sent', 'united', 'moot', 'dormant', 'lapsed']

/** One holder: a register, its clock, and the one way an event reaches it
 *  (plan, issue, commit, restart). */
function holder (name, above, start = noRegister()) {
  const h = {
    name, reg: start, now: 1, last: 1, terms: { above, retention: RETENTION, gap: GAP }, issued: [],
    step (e) {
      const wants = plan(h.reg, e, h.now, h.terms)
      const bytes = wants.map((w) => ({ ...w, artifact: `${name}:${w.pair}:${w.via}:${w.names}` }))
      if (!['opened', 'probe', 'mapping', 'delivered', 'upgraded'].includes(e?.kind)) assert.deepEqual(wants, [], `${e?.kind} takes no mapping on`)
      const out = commit(h.reg, e, h.now, h.terms, bytes)
      assert.equal(out.ok, true, `${name} ${JSON.stringify(e)}: what plan names, commit takes`)
      assert.equal(out.effect, JSON.stringify(out.register) !== JSON.stringify(h.reg) || !sameKeys(out.register, h.reg), 'an effect exactly where the register changed')
      for (const w of wants) { assert.equal(out.register.pairs[w.pair].out.artifact, `${name}:${w.pair}:${w.via}:${w.names}`); h.issued.push(w) }
      assert.deepEqual(Object.keys(out.register.pairs).sort(), Object.keys(out.register.facts.owed).sort(), 'a record for every pair taken on, and for no other')
      // what plan asks bytes for on a hit, commit takes on as a mapping to be sent: never one that is ended already
      for (const w of wants) if (w.names === 'entry') assert.equal(dutyOf(out.register, w.pair), 'hit', `${w.pair}: asked for, so owed`)
      for (const p of out.register.rest.awake) assert.ok(out.register.rest.dormant.includes(p) || out.register.rest.lapsed.includes(p), 'only a resting pair has a permission')
      const was = h.reg, is = out.register
      // the timer alone decides nothing: told the time just before the event, the register ends the same
      const ticked = commit(h.reg, { kind: 'time' }, h.now, h.terms)
      const after = commit(ticked.register, e, h.now, h.terms, bytes)
      assert.deepEqual([after.ok, JSON.stringify(after.register), after.ack, after.redeliver, after.reprobe], [true, JSON.stringify(is), out.ack, out.redeliver, out.reprobe], `${JSON.stringify(e)}: the same with the time told first`)
      assert.deepEqual(due(ticked.register, h.now, h.terms), due(was, h.now, h.terms), 'and the same is due')
      assert.equal(commit(is, { kind: 'time' }, h.now, h.terms).effect, false, 'after an event the clock has nothing left to do at its time')
      // nor does it matter when the register was told the time before: at any instant since the last event
      for (const at of new Set([h.last, h.last + Math.floor((h.now - h.last) / 2), h.now - 1])) {
        if (!(at >= h.last && at <= h.now)) continue
        const between = commit(commit(h.reg, { kind: 'time' }, at, h.terms).register, e, h.now, h.terms, bytes)
        assert.equal(JSON.stringify(between.register), JSON.stringify(is), `${JSON.stringify(e)} at ${h.now}: the same with the time told at ${at}`)
      }
      h.last = h.now
      // what never happens (sketch 15.6)
      if (!['opened', 'mapping', 'delivered', 'upgraded', 'gone'].includes(e?.kind)) {
        assert.deepEqual([groups(is.facts), heads(is.facts, above)], [groups(was.facts), heads(was.facts, above)], `${e?.kind} changes no relationship and no head`)
      }
      for (const [p, rec] of Object.entries(is.pairs)) {
        const prev = was.pairs[p]
        assert.ok(DUTIES.includes(dutyOf(is, p)))
        if (rec.wakeAt !== null) assert.ok((is.rest.dormant.includes(p) || is.rest.lapsed.includes(p)) && !is.rest.awake.includes(p) && outstanding(is.facts, is.facts.tuples, { ...is.rest, awake: [...is.rest.awake, p] }).includes(p), 'a later attempt is noted only for a pair at rest that a sign of life could wake')
        assert.ok(rec.out.artifact.length > 0, 'no pair taken on without its bytes')
        assert.ok(rec.out.flight === null || rec.out.docs.includes(rec.out.flight))
        if (!prev) continue
        if (rec.since !== prev.since) assert.ok(e.kind === 'mapping' ? prev.held === null && rec.by === 'verified' : e.kind === 'probe' && ticked.register.rest.lapsed.includes(p), `the term of ${p} begins again only at the first verification or a fresh hit on a lapsed pair`)
        if (prev.held) assert.ok(BigInt(rec.held.revision) >= BigInt(prev.held.revision), 'a held revision never goes back')
        if (prev.closed !== null) assert.deepEqual(rec.closed, prev.closed, 'a duty that ended stays ended, for its first reason')
        if (rec.closed !== null) assert.ok(!is.rest.dormant.includes(p) && !is.rest.lapsed.includes(p) && rec.wakeAt === null, 'what ended does not rest and has no attempt noted')
        assert.equal(rec.out.artifact, prev.out.artifact, 'one mapping per pair, the same bytes')
      }
      assert.equal(new Set(Object.values(is.pairs).flatMap((r) => r.out.docs)).size, Object.values(is.pairs).flatMap((r) => r.out.docs).length, 'no document carries two pairs')
      h.reg = restart(out.register)
      return out
    },
    owes: (all) => (h.reg.old ? [] : outstanding(h.reg.facts, all ?? h.reg.facts.tuples, h.reg.rest)),
  }
  return h
}
const sameKeys = (a, b) => JSON.stringify(Object.keys(a.pairs)) === JSON.stringify(Object.keys(b.pairs))

/** The model's world with one device per person, run on two registers. */
function world (setup) {
  const rank = setup.rank ?? setup.tuples
  const above = (x, y) => rank.indexOf(x) > rank.indexOf(y)
  const people = {}, waiting = { a: [], b: [] }, ackWaiting = { a: [], b: [] }, left = { a: [], b: [] }, late = { a: {}, b: {} }
  // what the counterpart's probe on a tuple lists, held or not: the candidates its sender had for the tuple when
  // the probe went out (at the opening, or once more at the upgrade). A probe that is under way is not rewritten
  // by what its sender does afterwards: a tuple it named and then left is still named
  const sentProbe = { a: {}, b: {} }
  const listed = (p, t) => sortedList(sentProbe[other(p)][t] ?? people[other(p)].reg.facts.candidates[t] ?? [])
  let docs = 0
  for (const p of ['a', 'b']) {
    const side = setup.begin?.[p]
    if (!side) { people[p] = holder(p, above); continue }
    const them = setup.begin[other(p)]
    const chained = {}, chainHeads = []
    for (const chain of side.chains) {
      for (let i = 1; i < chain.length; i++) chained[pairOf(chain[i - 1], chain[i])] = chain[i]
      if (chain.length > 1) chainHeads.push(chain[chain.length - 1])
    }
    const tuples = sortedList(side.chains.flat())
    people[p] = holder(p, above, carriedOver({
      ...noFacts(), tuples, gone: sortedList(side.gone ?? []), chained, chainHeads: sortedList(chainHeads),
      candidates: Object.fromEntries(tuples.map((t) => [t, sortedList(side.candidates[t] ?? [])])),
      probes: Object.fromEntries((side.kept ?? []).map((t) => [t, sortedList(them.candidates[t] ?? [])])),
    }))
  }
  const model = () => JSON.stringify([people.a.reg.facts, people.a.reg.rest, people.b.reg.facts, people.b.reg.rest, ackWaiting])

  function apply (e) {
    if ('open' in e) {
      const me = e.on[0], h = people[me], f = h.reg.facts
      const namedBy = Object.keys(f.probes).filter((t) => listed(me, t).includes(e.open))
      assert.equal(h.step({ kind: 'opened', tuple: e.open, namedBy }).effect, true)
      sentProbe[me][e.open] = [...h.reg.facts.candidates[e.open]]
      if (!left[other(me)].includes(e.open)) waiting[other(me)] = add(waiting[other(me)], e.open)
      return true
    }
    if ('fetchProbe' in e) {
      const me = e.on[0], h = people[me]
      assert.ok(waiting[me].includes(e.fetchProbe) && h.reg.facts.tuples.includes(e.fetchProbe), 'the probe waits and its tuple is held')
      waiting[me] = waiting[me].filter((t) => t !== e.fetchProbe)
      if (h.reg.old) {
        // the earlier version keeps the probe (its state, not the register's)
        h.reg = restart({ ...h.reg, facts: { ...h.reg.facts, probes: { ...h.reg.facts.probes, [e.fetchProbe]: listed(me, e.fetchProbe) } } })
        return true
      }
      // the holder names what it holds; a tuple opened later is named by `opened`
      h.step({ kind: 'probe', on: e.fetchProbe, names: listed(me, e.fetchProbe).filter((t) => h.reg.facts.tuples.includes(t)) })
      return true
    }
    if ('depart' in e) {
      // R15: no event of the register; the holder restricts it to the tuples that stay
      const me = e.on[0], h = people[me]
      assert.ok(!h.reg.old && h.reg.facts.tuples.includes(e.depart), 'a person on this version departs a relationship it holds')
      const gone = groups(h.reg.facts).find((g) => g.includes(e.depart))
      const ends = (p) => tuplesOf(p).some((t) => gone.includes(t))
      // what it still owed over a pair with such an end may be under way already: the bytes it had issued
      for (const p of h.owes(setup.tuples)) if (ends(p)) late[me][p] = { via: travelsOn(h.reg.facts, p), body: h.reg.pairs[p].out.artifact }
      const was = h.reg, out = departed(h.reg, gone)
      // exactly the tuples named leave; every record, rest and fact over tuples that stay is what it was
      assert.deepEqual(out.register.facts.tuples, was.facts.tuples.filter((t) => !gone.includes(t)))
      for (const [p, rec] of Object.entries(was.pairs)) assert.deepEqual(out.register.pairs[p], ends(p) ? undefined : rec, `${p}: its record`)
      assert.deepEqual(out.docs, [...new Set(Object.entries(was.pairs).filter(([p]) => ends(p)).flatMap(([, r]) => r.out.docs))].sort(), 'the documents of the pairs that go')
      for (const k of ['dormant', 'lapsed', 'awake']) assert.deepEqual(out.register.rest[k], was.rest[k].filter((p) => !ends(p)))
      assert.deepEqual([groups(out.register.facts), heads(out.register.facts, above)], [groups(was.facts).filter((g) => g !== gone && !g.some((t) => gone.includes(t))), heads(was.facts, above).filter((t) => !gone.includes(t))], 'the other relationships and their heads')
      assert.equal(departed(out.register, gone).register, out.register, 'departed again: the register it was')
      h.reg = restart(out.register)
      left[me] = sortedList([...left[me], ...gone])
      waiting[me] = waiting[me].filter((t) => !gone.includes(t))
      ackWaiting[me] = ackWaiting[me].filter((a) => !ends(a.pair))
      return true
    }
    if ('lose' in e) { assert.ok(e.lose in late[e.of]); delete late[e.of][e.lose]; return true }
    if ('fetchMapping' in e && e.fetchMapping in late[other(e.on[0])]) {
      // a mapping of a person that has left an end of the pair: delivered once, verified like any other, answered to nobody
      const me = e.on[0], rx = people[me], { via, body } = late[other(me)][e.fetchMapping], [x, y] = tuplesOf(e.fetchMapping)
      assert.ok(rx.reg.facts.tuples.includes(via), 'its tuple is held')
      delete late[other(me)][e.fetchMapping]
      if (!rx.reg.old) rx.step({ kind: 'mapping', other: via === x ? y : x, arrival: via, revision: '1', body })
      return true
    }
    if ('fetchMapping' in e) {
      const me = e.on[0], rx = people[me], tx = people[other(me)], p = e.fetchMapping
      const via = travelsOn(tx.reg.facts, p)
      assert.ok(tx.owes(setup.tuples).includes(p) && rx.reg.facts.tuples.includes(via), 'the mapping is owed and its tuple is held')
      const before = model(), wasWoken = tx.reg.rest.awake.includes(p)
      const mine = due(tx.reg, tx.now, tx.terms).find((d) => d.pair === p)
      assert.ok(mine, `${p} is due where the model says it is owed`)
      assert.equal(mine.via, via)
      const doc = `doc-${++docs}`
      assert.equal(tx.step({ kind: 'submit', pair: p, doc }).effect, true)
      const [x, y] = tuplesOf(p)
      const got = rx.reg.old ? { ack: false } : rx.step({ kind: 'mapping', other: via === x ? y : x, arrival: via, revision: '1', body: mine.artifact })
      if (!got.ack) { tx.step({ kind: 'failed', doc }); tx.now += GAP; return wasWoken }
      if (setup.ackApart) ackWaiting[tx.name] = [...ackWaiting[tx.name].filter((a) => a.pair !== p), { pair: p, doc }]
      else tx.step({ kind: 'delivered', doc })
      tx.now += GAP
      return !setup.ackApart || model() !== before
    }
    if ('fetchAck' in e || 'dropAck' in e) {
      const h = people[e.on[0]], p = e.fetchAck ?? e.dropAck, a = ackWaiting[h.name].find((x) => x.pair === p)
      assert.ok(a, 'the acknowledgement is on its way')
      ackWaiting[h.name] = ackWaiting[h.name].filter((x) => x.pair !== p)
      h.step({ kind: 'dropAck' in e ? 'failed' : 'delivered', doc: a.doc })
      return true
    }
    if ('upgrade' in e) {
      const h = people[e.upgrade]
      assert.ok(h.reg.old, 'only a person on the earlier version upgrades')
      const out = h.step({ kind: 'upgraded' })
      for (const t of out.reprobe) { sentProbe[e.upgrade][t] = [...h.reg.facts.candidates[t]]; if (!left[other(e.upgrade)].includes(t)) waiting[other(e.upgrade)] = add(waiting[other(e.upgrade)], t) }
      return true
    }
    if ('tick' in e) {
      const h = people[e.tick]
      assert.ok(h.owes(setup.tuples).length > 0, 'something is owed when the time passes')
      h.now += RETENTION
      h.step({ kind: 'time' })
      return true
    }
    if ('wake' in e) {
      const h = people[e.of]
      h.now += GAP
      const out = h.step({ kind: 'life', on: travelsOn(h.reg.facts, e.wake) })
      assert.ok(out.register.rest.awake.includes(e.wake), 'a sign of life wakes the resting pair')
      return true
    }
    assert.fail(`an event of two devices: ${JSON.stringify(e)}`)
  }
  const shows = (p) => groups(people[p].reg.facts)
  const headsOf = (p) => heads(people[p].reg.facts, above)
  return { apply, shows, headsOf, people, above, left, owes: (p) => people[p].owes(setup.tuples) }
}

const eventOf = ({ effect, after, ...event }) => event
const personAt = (e) => ('on' in e ? e.on[0] : e.upgrade ?? e.tick ?? e.of)

test('pair register: twenty-one traces of the model have one device per person, seven of them with a departure', () => {
  assert.equal(traces.length, 33)
  assert.equal(single.length, 21)
  assert.equal(single.filter((t) => t.steps.some((s) => 'depart' in s)).length, 7)
})

for (const t of single) {
  test(`pair register, trace ${t.name}: every step's effect, the relationships, what is still owed, the heads; what rests at the end`, () => {
    const w = world(t.setup)
    for (const [i, s] of t.steps.entries()) {
      const event = eventOf(s), p = personAt(event), name = `step ${i + 1} ${JSON.stringify(event)}`
      assert.equal(w.apply(event), s.effect, `${name}: effect`)
      assert.deepEqual(w.shows(p), s.after.relationships, `${name}: relationships`)
      assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, s.after.stillOwed, `${name}: still owed`)
      if (s.after.heads) assert.deepEqual(w.headsOf(p), s.after.heads, `${name}: heads`)
    }
    for (const p of ['a', 'b']) {
      assert.deepEqual(w.shows(p), t.expect.relationships[p + '1'], `at rest: ${p}`)
      // (the register holds the candidates of the tuples held, as far as they are held; the trace gives what each
      // tuple was opened with, which is history and stays after a departure)
      const held = (x) => w.people[p].reg.facts.tuples.includes(x)
      assert.deepEqual(w.people[p].reg.facts.candidates, Object.fromEntries(Object.entries(t.expect.candidates[p]).filter(([x]) => held(x)).map(([x, cs]) => [x, cs.filter(held)])))
      assert.deepEqual(w.left[p], t.expect.left?.[p] ?? [], `at rest: what ${p} left`)
      if (t.expect.heads) assert.deepEqual(w.headsOf(p), t.expect.heads[p], `at rest: heads of ${p}`)
      if (t.expect.closed) assert.deepEqual({ dormant: [...w.people[p].reg.rest.dormant], lapsed: [...w.people[p].reg.rest.lapsed] }, t.expect.closed[p], `at rest: resting pairs of ${p}`)
    }
    assert.deepEqual({ a: w.owes('a'), b: w.owes('b') }, t.expect.stillOwed)
  })
}

// A schedule no trace has: the probe was under way when its sender left a tuple it names.
test('pair register: a probe that was under way when its sender left a tuple it names still names it — both open p and x, a departs p, and only then b fetches a\'s probe on x: it lists p, which b holds, so b has its hit and owes the mapping; a holds x alone', () => {
  const w = world({ tuples: ['p', 'x'], single: true })
  for (const e of [{ open: 'p', on: 'a1' }, { open: 'p', on: 'b1' }, { open: 'x', on: 'a1' }, { open: 'x', on: 'b1' }, { depart: 'p', on: 'a1' }, { fetchProbe: 'x', on: 'b1' }]) w.apply(e)
  assert.deepEqual([w.shows('a'), w.shows('b'), w.owes('a'), w.owes('b'), w.left.a], [[['x']], [['p'], ['x']], [], ['p+x'], ['p']])
})

// ── case by case ───────────────────────────────────────────────────────

const up = (x, y) => x > y
/** two holders that met twice, each tuple opened on both and probed both ways: each owes its mapping over p+x on x */
function metTwice () {
  const a = holder('a', up), b = holder('b', up)
  for (const h of [a, b]) { h.step({ kind: 'opened', tuple: 'p', namedBy: [] }); h.step({ kind: 'opened', tuple: 'x', namedBy: [] }) }
  for (const h of [a, b]) { h.step({ kind: 'probe', on: 'p', names: [] }); h.step({ kind: 'probe', on: 'x', names: ['p'] }) }
  return { a, b }
}
/** a holder the earlier version left with the chain p→x, upgraded: it owes its mapping over p+x */
function upgraded (name = 'a', facts = {}) {
  const h = holder(name, up, carriedOver({ ...noFacts(), tuples: ['p', 'x'], candidates: { p: [], x: ['p'] }, chained: { 'p+x': 'x' }, chainHeads: ['x'], ...facts }))
  h.step({ kind: 'upgraded' })
  return h
}
const theirs = (h, revision = '1', body = 'theirs') => h.step({ kind: 'mapping', other: 'p', arrival: 'x', revision, body })
let n = 0
const hand = (h, pair = 'p+x') => { const doc = `d${++n}`; return { doc, out: h.step({ kind: 'submit', pair, doc }) } }

test('pair register: a hit is taken on with its bytes, named by entry on the probe\'s tuple; its duty from none to united', () => {
  const { a } = metTwice()
  assert.deepEqual(a.issued, [{ pair: 'p+x', via: 'x', other: 'p', names: 'entry' }])
  assert.deepEqual([dutyOf(a.reg, 'p+x'), dutyOf(a.reg, 'p+q')], ['hit', 'none'])
  assert.deepEqual(due(a.reg, a.now, a.terms), [{ pair: 'p+x', via: 'x', artifact: 'a:p+x:x:entry' }])
  const { doc } = hand(a)
  assert.deepEqual([dutyOf(a.reg, 'p+x'), due(a.reg, a.now, a.terms), due(a.reg, a.now + GAP, a.terms)], ['sent', [], []], 'with Delivery: not due, the gap over or not')
  assert.equal(a.reg.pairs['p+x'].closed, null)
  a.now += 5
  assert.equal(a.step({ kind: 'delivered', doc }).effect, true)
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].closed, groups(a.reg.facts)], ['united', { at: a.now, why: 'acknowledged' }, [['p'], ['x']]], 'acknowledged: the duty ended; an acknowledgement unites nothing')
  assert.equal(a.reg.pairs['p+x'].out.flight, null)
  assert.equal(a.step({ kind: 'delivered', doc }).effect, false, 'the proof a second time')
})

test('pair register: the answer to a verified mapping names prior, and is the one mapping over the pair', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'p', namedBy: [] }); a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  const out = theirs(a)
  assert.deepEqual([out.ack, a.issued, groups(a.reg.facts)], [true, [{ pair: 'p+x', via: 'x', other: 'p', names: 'prior' }], [['p', 'x']]])
  assert.deepEqual(a.reg.pairs['p+x'].held, { revision: '1', body: 'theirs' })
  // a probe that hits the same pair afterwards issues nothing more
  a.step({ kind: 'probe', on: 'x', names: ['p'] })
  assert.equal(a.issued.length, 1)
  // a mapping over a pair that is not admitted and was never taken on is not verified here
  a.step({ kind: 'opened', tuple: 'y', namedBy: [] }); a.step({ kind: 'opened', tuple: 'z', namedBy: [] })
  const far = a.step({ kind: 'mapping', other: 'p', arrival: 'z', revision: '1', body: 'm' })
  assert.deepEqual([far.ack, far.effect], [false, false], 'z was opened with the head x as its candidate, not p')
})

test('pair register: revisions 8 and 9 over one pair arrive together: 9 stands in either order; a lower one and another body under the same are refused', () => {
  for (const order of [['8', '9'], ['9', '8']]) {
    const { a } = metTwice()
    // both passed the check against the standing of before (none): the register decides again at the commit
    const outs = order.map((revision) => theirs(a, revision, `body-${revision}`))
    assert.equal(a.reg.pairs['p+x'].held.revision, '9', `order ${order}`)
    assert.deepEqual(outs.map((o) => o.ack), order[0] === '8' ? [true, true] : [true, false])
    assert.deepEqual(checkInputOf(a.reg, 'x'), { held: [{ pair: ['p', 'x'], revision: '9', body: 'body-9' }], takenOver: ['p'] })
    const same = theirs(a, '9', 'another body')
    assert.deepEqual([same.ack, same.effect, a.reg.pairs['p+x'].held.body], [false, false, 'body-9'])
    assert.equal(theirs(a, '9', 'body-9').ack, true, 'the repeat is acknowledged again')
    for (const bad of ['0', '09', '', '1e3', '1234567890123456789', 9]) assert.equal(theirs(a, bad, 'x').effect, false, `revision ${bad}`)
  }
})

test('pair register: commit writes only with exactly the bytes plan named', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'p', namedBy: [] }); a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  const e = { kind: 'probe', on: 'x', names: ['p'] }
  assert.deepEqual(plan(a.reg, e, a.now, a.terms), [{ pair: 'p+x', via: 'x', other: 'p', names: 'entry' }])
  const w = { pair: 'p+x', via: 'x', other: 'p', names: 'entry' }
  const wrong = [[], [{ ...w, artifact: '' }], [{ ...w, artifact: 7 }], [{ ...w }], [{ ...w, artifact: 'm' }, { ...w, pair: 'p+y', artifact: 'm' }], [{ ...w, artifact: 'm' }, { ...w, artifact: 'm' }],
    // issued for another reading of the same pair: another naming, another travelling tuple
    [{ ...w, names: 'prior', artifact: 'm' }], [{ ...w, via: 'p', other: 'x', artifact: 'm' }], [null], { 'p+x': 'm' }, null, 'm']
  for (const issued of wrong) assert.deepEqual(commit(a.reg, e, a.now, a.terms, issued), { ok: false }, JSON.stringify(issued))
  assert.deepEqual(commit(a.reg, e, a.now, a.terms), { ok: false })
  assert.equal(commit(a.reg, e, a.now, a.terms, [{ ...w, artifact: 'm' }]).ok, true)
  // and where the event takes nothing on, bytes for a pair are refused too
  assert.deepEqual(commit(a.reg, { kind: 'time' }, a.now, a.terms, [{ ...w, artifact: 'm' }]), { ok: false })
})

test('pair register: a hand-over only where the pair is due: not twice at once, not within the gap, not after the term, no document twice', () => {
  const { a } = metTwice()
  assert.equal(a.step({ kind: 'submit', pair: 'p+q', doc: 'q1' }).effect, false, 'a pair not taken on')
  const first = hand(a)
  assert.equal(hand(a).out.effect, false, 'a document of it is with Delivery')
  a.step({ kind: 'failed', doc: first.doc })
  assert.deepEqual([dutyOf(a.reg, 'p+x'), due(a.reg, a.now, a.terms)], ['hit', []], 'failed: owed still, the gap not over')
  assert.equal(hand(a).out.effect, false)
  a.now += GAP
  assert.equal(a.step({ kind: 'submit', pair: 'p+x', doc: first.doc }).effect, false, 'the same document again')
  const second = hand(a)
  assert.equal(second.out.effect, true)
  assert.equal(a.step({ kind: 'failed', doc: first.doc }).effect, false, 'the old document is not the one in flight')
  a.step({ kind: 'failed', doc: second.doc })
  // the term is over before the clock says so to the register: not due all the same
  a.now = a.reg.pairs['p+x'].since + RETENTION
  assert.deepEqual(due(a.reg, a.now, a.terms), [])
  const late = hand(a)
  assert.deepEqual([a.reg.pairs['p+x'].out.docs.includes(late.doc), a.reg.pairs['p+x'].out.flight, dutyOf(a.reg, 'p+x')], [false, null, 'lapsed'], 'no hand-over; the event found the term over')
  // a late acknowledgement of the first document sets the fact (6845.9)
  assert.equal(a.step({ kind: 'delivered', doc: first.doc }).effect, true)
  assert.equal(dutyOf(a.reg, 'p+x'), 'united')
})

test('pair register: the term of a pair, and what rests after it (R14)', () => {
  const { a } = metTwice()
  const since = a.reg.pairs['p+x'].since
  a.now = since + RETENTION - 1
  assert.equal(a.step({ kind: 'time' }).effect, false, 'one tick before the term ends')
  a.now += 1
  assert.equal(a.step({ kind: 'time' }).effect, true)
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.rest.lapsed, a.reg.pairs['p+x'].closed], ['lapsed', ['p+x'], null], 'only ever a hit: lapsed')
  // a kept probe read again does not bring it back; a probe that has just arrived does, and its term begins again
  a.step({ kind: 'opened', tuple: 'q', namedBy: [] })
  assert.equal(dutyOf(a.reg, 'p+x'), 'lapsed')
  a.now += 7
  a.step({ kind: 'probe', on: 'x', names: ['p'] })
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].since], ['hit', a.now])
  // verified first: its own term from then, though the hit is old; it rests dormant
  a.now += RETENTION - 1
  theirs(a)
  assert.deepEqual([a.reg.pairs['p+x'].since, a.reg.pairs['p+x'].by], [a.now, 'verified'])
  a.now += RETENTION - 1
  theirs(a)
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'hit', 'a repeat does not move the term, and the term is not over')
  a.now += 1
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'dormant')
  // a document still with Delivery does not keep the pair from resting, and its proof ends the duty
  const b = metTwice().b
  const { doc } = hand(b)
  b.now += RETENTION
  b.step({ kind: 'time' })
  assert.deepEqual(b.reg.rest.lapsed, ['p+x'])
  b.step({ kind: 'delivered', doc })
  assert.deepEqual([b.reg.rest.lapsed, dutyOf(b.reg, 'p+x')], [[], 'united'])
})

test('pair register: the first verification gives a pair carried over its own term too', () => {
  const a = upgraded()
  assert.deepEqual([a.issued, a.reg.pairs['p+x'].by], [[{ pair: 'p+x', via: 'x', other: 'p', names: 'prior' }], 'carried'])
  a.now += RETENTION
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'dormant', 'chained: it rests dormant though never verified')
  a.now += 50
  const out = theirs(a)
  assert.deepEqual([out.ack, dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].since, a.reg.pairs['p+x'].by], [true, 'hit', a.now, 'verified'])
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'hit', 'back, and not at rest again with the next tick')
  assert.equal(due(a.reg, a.now, a.terms).length, 1)
})

test('pair register: a repeat on a resting pair permits one sending and leaves the term', () => {
  const a = upgraded()
  theirs(a)
  const since = a.reg.pairs['p+x'].since
  a.now += RETENTION
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'dormant')
  a.now += 3
  const out = theirs(a)
  assert.deepEqual([out.ack, a.reg.rest.awake, a.reg.rest.dormant, a.reg.pairs['p+x'].since], [true, ['p+x'], ['p+x'], since])
  assert.equal(theirs(a).ack, true)
  assert.deepEqual(a.reg.rest.awake, ['p+x'], 'a second repeat adds nothing')
  const { doc } = hand(a)
  assert.deepEqual([a.reg.rest.awake, dutyOf(a.reg, 'p+x')], [[], 'sent'])
  a.step({ kind: 'failed', doc })
  a.now += GAP
  assert.deepEqual([dutyOf(a.reg, 'p+x'), due(a.reg, a.now, a.terms)], ['dormant', []], 'that was the one sending')
})

test('pair register: a sign of life wakes what rests in its relationship, once per gap, with one later attempt noted', () => {
  const a = upgraded()
  a.step({ kind: 'opened', tuple: 'q', namedBy: [] })
  assert.equal(a.step({ kind: 'life', on: 'x' }).effect, false, 'nothing rests yet')
  a.now += RETENTION
  // the term is over when the next event comes, whatever the event
  assert.equal(a.step({ kind: 'life', on: 'q' }).effect, true)
  assert.deepEqual([a.reg.rest.dormant, a.reg.rest.awake], [['p+x'], []], 'a sign of life in another relationship wakes nothing')
  assert.equal(a.step({ kind: 'life', on: 'q' }).effect, false)
  assert.equal(a.step({ kind: 'life', on: 'nowhere' }).effect, false)
  // on the tuple that is not the head here: it counts (the heads may be apart)
  assert.deepEqual(heads(a.reg.facts, up), ['q', 'x'])
  assert.equal(a.step({ kind: 'life', on: 'p' }).effect, true)
  assert.deepEqual([a.reg.rest.awake, a.reg.pairs['p+x'].woke, dutyOf(a.reg, 'p+x')], [['p+x'], a.now, 'hit'])
  assert.equal(a.step({ kind: 'life', on: 'x' }).effect, false, 'awake already')
  const woke = a.now, { doc } = hand(a)
  a.step({ kind: 'failed', doc })
  // within the gap: one later attempt is noted, and no second
  a.now += GAP - 1
  assert.equal(a.step({ kind: 'life', on: 'x' }).effect, true)
  assert.deepEqual([a.reg.rest.awake, a.reg.pairs['p+x'].wakeAt], [[], woke + GAP])
  assert.equal(a.step({ kind: 'life', on: 'x' }).effect, false)
  assert.equal(a.step({ kind: 'time' }).effect, false, 'its time has not come')
  a.now += 1
  a.step({ kind: 'time' })
  assert.deepEqual([a.reg.rest.awake, a.reg.pairs['p+x'].wakeAt, a.reg.pairs['p+x'].woke], [['p+x'], null, a.now])
  // the tick that redeems the note, and the ticks after it, leave the permission: it is measured from itself
  a.now += 1
  a.step({ kind: 'time' })
  assert.deepEqual([a.reg.rest.awake, due(a.reg, a.now, a.terms).map((d) => d.pair)], [['p+x'], ['p+x']])
  a.now -= 1
  // a permission not used within a term is over
  a.now += RETENTION - 1
  a.step({ kind: 'time' })
  assert.deepEqual(a.reg.rest.awake, ['p+x'])
  a.now += 1
  a.step({ kind: 'time' })
  assert.deepEqual([a.reg.rest.awake, dutyOf(a.reg, 'p+x')], [[], 'dormant'])
  // after the gap a sign of life wakes at once
  a.step({ kind: 'life', on: 'x' })
  assert.deepEqual(a.reg.rest.awake, ['p+x'])
})

// Three cases at the narrow end of what an earlier version leaves: a chain and nothing else (no probe kept, no
// candidates, no history of openings). Each is a rule that held in every broader case and was pinned in none.

/** a holder the earlier version left with these facts, upgraded */
const left = (name, facts) => { const h = holder(name, up, carriedOver({ ...noFacts(), ...facts })); h.step({ kind: 'upgraded' }); return h }
const dueOf = (h) => due(h.reg, h.now, h.terms).map((d) => [d.pair, d.via])

test('pair register: a chain carried over with no probe kept and no candidates — the mapping that arrives is booked where it arrives (the pair united, its bytes held) and only then acknowledged; the sender has its proof after that, not before', () => {
  const bare = { tuples: ['p', 'x'], chained: { 'p+x': 'x' }, chainHeads: ['x'] }
  const a = left('a', bare), b = left('b', bare)
  assert.deepEqual([b.reg.facts.probes, b.reg.facts.candidates.x ?? []], [{}, []], 'nothing but the chain')
  const { doc } = hand(a)
  assert.deepEqual([a.reg.facts.acknowledged, dutyOf(a.reg, 'p+x')], [[], 'sent'], 'handed over is not acknowledged')
  assert.deepEqual([b.reg.facts.united, b.reg.pairs['p+x'].held ?? null], [[], null])
  const out = b.step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'from-a' })
  assert.deepEqual([out.ack, b.reg.facts.united, b.reg.pairs['p+x'].held, b.reg.pairs['p+x'].by], [true, ['p+x'], { revision: '1', body: 'from-a' }, 'verified'])
  assert.deepEqual(a.reg.facts.acknowledged, [], 'the sender knows nothing of it yet')
  a.step({ kind: 'delivered', doc })
  assert.deepEqual([a.reg.facts.acknowledged, dutyOf(a.reg, 'p+x')], [['p+x'], 'united'])
})

test('pair register: a debt carried over outlives a hand-over that failed — the other side, whose chains ran otherwise, cannot check the mapping and does not acknowledge it; after the gap the same mapping is due again on the same tuple', () => {
  // both hold x, y, z and lost the key of z; A was left z–x–y, B x–z–y: x+y is A's chain and none of B's
  const both = { tuples: ['x', 'y', 'z'], chainHeads: ['y'], gone: ['z'] }
  const a = left('a', { ...both, chained: { 'x+z': 'x', 'x+y': 'y' } }), b = left('b', { ...both, chained: { 'x+z': 'z', 'y+z': 'y' } })
  for (const h of [a, b]) assert.deepEqual([groups(h.reg.facts), heads(h.reg.facts, up)], [[['x', 'y', 'z']], ['y']], h.name)
  assert.deepEqual([dueOf(a), dueOf(b)], [[['x+y', 'y']], []])
  assert.deepEqual([a.reg.pairs['x+y'].by, a.reg.facts.candidates, a.reg.facts.openings], ['carried', {}, undefined], 'a debt with nothing behind it but the chain')
  // what is due, whole: the pair, the tuple and the bytes
  const first = due(a.reg, a.now, a.terms)
  assert.deepEqual(first, [{ pair: 'x+y', via: 'y', artifact: 'a:x+y:y:prior' }])
  const { doc } = hand(a, 'x+y')
  const out = b.step({ kind: 'mapping', other: 'x', arrival: 'y', revision: '1', body: 'from-a' })
  assert.deepEqual([out.ack, b.reg.facts.united], [false, []], 'B has no ground to check it on')
  a.step({ kind: 'failed', doc })
  assert.deepEqual([a.reg.facts.acknowledged, dutyOf(a.reg, 'x+y'), dueOf(a)], [[], 'hit', []], 'owed still; not due within the gap')
  a.now += GAP - 1
  assert.deepEqual(dueOf(a), [])
  a.now += 1
  assert.deepEqual(due(a.reg, a.now, a.terms), first, 'the same mapping: pair, tuple and bytes')
  a.now += RETENTION
  a.step({ kind: 'time' })
  assert.deepEqual([a.reg.facts.acknowledged, dutyOf(a.reg, 'x+y')], [[], 'dormant'], 'its term over, it rests; settled it is not')
})

test('pair register: a key that is gone parts nothing it is not in — with the key of an unrelated tuple lost, the chain carried over stays one relationship, with its head and its debt', () => {
  const a = left('a', { tuples: ['x', 'y', 'z'], chained: { 'x+y': 'y' }, chainHeads: ['y'], gone: ['z'], candidates: { x: [], y: ['x'], z: [] } })
  assert.deepEqual(groups(a.reg.facts), [['x', 'y'], ['z']])
  assert.deepEqual(heads(a.reg.facts, up), ['y', 'z'])
  assert.deepEqual([Object.keys(a.reg.pairs), dutyOf(a.reg, 'x+y'), dueOf(a)], [['x+y'], 'hit', [['x+y', 'y']]])
  // the same holder with every key: nothing differs but the tuple that is gone
  const whole = left('a', { tuples: ['x', 'y', 'z'], chained: { 'x+y': 'y' }, chainHeads: ['y'], candidates: { x: [], y: ['x'], z: [] } })
  assert.deepEqual([groups(whole.reg.facts), heads(whole.reg.facts, up), dueOf(whole)], [groups(a.reg.facts), heads(a.reg.facts, up), dueOf(a)])
})

test('pair register: a key gone ends the duty over every pair it is in: not due, not woken, the note of a later attempt dropped (R12, #290)', () => {
  const a = upgraded()
  a.now += RETENTION
  a.step({ kind: 'time' })
  a.step({ kind: 'life', on: 'x' })
  const { doc } = hand(a)
  a.step({ kind: 'failed', doc })
  a.step({ kind: 'life', on: 'x' })
  assert.notEqual(a.reg.pairs['p+x'].wakeAt, null)
  assert.equal(a.step({ kind: 'gone', tuple: 'p' }).effect, true)
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].wakeAt, a.reg.pairs['p+x'].closed, Object.keys(a.reg.facts.owed), a.reg.rest], ['moot', null, { at: a.now, why: 'key' }, ['p+x'], { dormant: [], lapsed: [], awake: [] }])
  // the acknowledgement of the document that was out arrives after the key went: its fact is set, the duty stays moot
  assert.equal(a.step({ kind: 'delivered', doc }).effect, true)
  assert.deepEqual([a.reg.facts.acknowledged, dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].closed.why], [['p+x'], 'moot', 'key'])
  a.now += GAP
  assert.equal(a.step({ kind: 'life', on: 'x' }).effect, false)
  assert.equal(a.step({ kind: 'time' }).effect, false)
  assert.equal(theirs(a).ack, false, 'and no mapping over it is verified')
  assert.equal(a.step({ kind: 'gone', tuple: 'p' }).effect, false)
  assert.equal(a.step({ kind: 'life', on: 'p' }).effect, false, 'no sign of life on a tuple without keys')
  // a sign of life on a tuple without keys wakes nothing, also not the pairs of its relationship that have theirs
  const c = holder('c', up, carriedOver({ ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { p: [], x: ['p'], y: ['x'] }, chained: { 'p+x': 'x', 'x+y': 'y' }, chainHeads: ['y'], gone: ['p'] }))
  c.step({ kind: 'upgraded' })
  c.now += RETENTION
  c.step({ kind: 'time' })
  assert.deepEqual([Object.keys(c.reg.pairs), c.reg.rest.dormant], [['x+y'], ['x+y']])
  assert.equal(c.step({ kind: 'life', on: 'p' }).effect, false)
  assert.equal(c.step({ kind: 'life', on: 'x' }).effect, true)
  // woken, then the key goes before the hand-over
  const b = upgraded('b')
  b.now += RETENTION
  b.step({ kind: 'time' }); b.step({ kind: 'life', on: 'x' })
  assert.equal(due(b.reg, b.now, b.terms).length, 1)
  b.step({ kind: 'gone', tuple: 'x' })
  assert.deepEqual(due(b.reg, b.now, b.terms), [])
  assert.equal(hand(b).out.effect, false)
})

test('pair register: the reason to send the classes of the head once more is set with the union or the change of head, and given once with the acknowledgement', () => {
  // two relationships become one
  const { a } = metTwice()
  theirs(a)
  assert.equal(a.reg.pairs['p+x'].redeliver, 'union')
  const first = hand(a)
  const out = a.step({ kind: 'delivered', doc: first.doc })
  assert.deepEqual([out.redeliver, a.reg.pairs['p+x'].redeliver], [[{ pair: 'p+x', why: 'union' }], 'none'])
  // one relationship, the head changes: the chain's head was x, the verified pair makes it the higher of its ends
  const c = holder('c', (x, y) => x < y, carriedOver({ ...noFacts(), tuples: ['p', 'x'], candidates: { p: [], x: ['p'] }, chained: { 'p+x': 'x' }, chainHeads: ['x'] }))
  c.step({ kind: 'upgraded' })
  theirs(c)
  assert.deepEqual([heads(c.reg.facts, c.terms.above), c.reg.pairs['p+x'].redeliver], [['p'], 'head-change'])
  // one relationship, the head stays: no reason
  const d = upgraded('d')
  theirs(d)
  assert.equal(d.reg.pairs['p+x'].redeliver, 'none')
  // the acknowledgement was there first: the union sets no reason
  const { b } = metTwice()
  b.step({ kind: 'delivered', doc: hand(b).doc })
  theirs(b)
  assert.equal(b.reg.pairs['p+x'].redeliver, 'none')
})

test('pair register: a probe dropped takes nothing back that was taken on; a tuple opened later is named by the probes that list it', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  a.step({ kind: 'probe', on: 'x', names: [] })
  assert.equal(a.step({ kind: 'opened', tuple: 'p', namedBy: ['x', 'nowhere'] }).effect, true)
  // p was opened with x as its candidate: the pair is admitted, the kept probe on x now names p
  assert.deepEqual([a.reg.facts.probes, a.issued.map((w) => w.pair)], [{ x: ['p'] }, ['p+x']])
  assert.equal(a.step({ kind: 'forgotten', on: 'x' }).effect, true)
  assert.deepEqual([a.reg.facts.probes, dutyOf(a.reg, 'p+x')], [{}, 'hit'])
  assert.equal(a.step({ kind: 'forgotten', on: 'x' }).effect, false)
})

test('pair register: a start carried over waits for the upgrade; a hit of the earlier version counts where its probe is kept; the heads that probe again', () => {
  const facts = { ...noFacts(), tuples: ['p', 'x', 'y', 'z'], candidates: { p: [], x: ['p'], y: ['x'], z: ['x'] }, chained: { 'p+x': 'x' }, chainHeads: ['x'], owed: { 'p+y': ['y'] }, united: ['p+y'], acknowledged: ['p+y'] }
  const start = carriedOver({ ...facts, probes: { y: ['x'] } })
  assert.deepEqual([start.facts.owed, start.facts.united, start.facts.acknowledged], [{}, [], []], 'the earlier version left no fact of the new rule')
  const a = holder('a', up, start)
  for (const e of [{ kind: 'opened', tuple: 'w', namedBy: [] }, { kind: 'probe', on: 'x', names: ['p'] }, { kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'm' }, { kind: 'time' }, { kind: 'gone', tuple: 'p' }, { kind: 'life', on: 'x' }]) assert.equal(a.step(e).effect, false, e.kind)
  assert.deepEqual(due(a.reg, a.now, a.terms), [])
  // the earlier version had hits on x+y and on x+z; the probe on y is kept, the one on z is not
  const out = a.step({ kind: 'upgraded' })
  assert.deepEqual(a.issued, [{ pair: 'p+x', via: 'x', other: 'p', names: 'prior' }, { pair: 'x+y', via: 'y', other: 'x', names: 'entry' }])
  assert.deepEqual([out.reprobe, a.reg.old, a.reg.pairs['p+x'].by, a.reg.pairs['x+y'].by, dutyOf(a.reg, 'x+z')], [['x', 'z'], false, 'carried', 'hit', 'none'])
  const again = a.step({ kind: 'upgraded' })
  assert.deepEqual([again.effect, again.reprobe], [false, []], 'once')
  // the probe on z arrives again: the pair is taken on then
  a.step({ kind: 'probe', on: 'z', names: ['x'] })
  assert.deepEqual(a.issued[2], { pair: 'x+z', via: 'z', other: 'x', names: 'entry' })
})

// The issuer of continuity-mapping.ts with the keys of the mapping vector: person A holds sigma1, tau1
// and rho, each a tuple with person C. What the register plans, this issuer issues or cannot.
const V = JSON.parse(readFileSync(new URL('../../vectors/continuity-mapping-2.json', import.meta.url), 'utf8'))
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))
const key = (t) => hex(V.tuples[t].shared)
/** C's probe on `on`, as A keeps it: C's own pair anchors of the tuples it lists, blinded under the probe key of its direction */
const probeOfC = async (on, lists) => { const k = await probeKeyOf(key(on), V.tuples[on].C.anchor, V.tuples[on].A.anchor); return Promise.all(lists.map((t) => blindPrior(k, V.tuples[t].C.anchor))) }
/** A's issuer: the mapping a want asks for, or null where it cannot be issued (no kept probe carries the entry) */
async function issueAsA (w, kept) {
  const base = { type: 'continuity-mapping@2', next: V.tuples[w.via].A.anchor, to: V.tuples[w.via].C.anchor, revision: '1', issuedAt: V.now }
  if (w.names === 'prior') return jcs(await issueMapping({ ...base, prior: V.tuples[w.other].A.anchor }, key(w.other), key(w.via)))
  const entry = await hitEntry(key(w.via), { own: V.tuples[w.via].A.anchor, counterpart: V.tuples[w.via].C.anchor }, V.tuples[w.other].C.anchor, kept[w.via] ?? [])
  return entry === null ? null : jcs(await issueMapping({ ...base, entry }, key(w.other), key(w.via)))
}
/** C's check of what A issued, arriving on `via` */
const checkAsC = (artifact, via, list, mutual) => checkMapping({
  artifact: JSON.parse(artifact), arrival: via, list, mutual, takenOver: [], held: [],
  tuples: Object.fromEntries(['sigma1', 'tau1', 'rho'].map((t) => [t, { own: V.tuples[t].C.anchor, counterpart: V.tuples[t].A.anchor, shared: key(t) }])),
})

test('pair register with the real issuer: an upgrade plans only what can be issued; a hit of the earlier version whose probe is gone waits for a probe that arrives', async () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  // the earlier version chained sigma1→tau1 and had a hit on rho+tau1, probe on rho; that probe is not kept
  const start = carriedOver({ ...noFacts(), tuples: ['rho', 'sigma1', 'tau1'], candidates: { sigma1: [], tau1: ['sigma1'], rho: ['tau1'] }, chained: { 'sigma1+tau1': 'tau1' }, chainHeads: ['tau1'] })
  const kept = {}
  const wants = plan(start, { kind: 'upgraded' }, 1, terms)
  assert.deepEqual(wants, [{ pair: 'sigma1+tau1', via: 'tau1', other: 'sigma1', names: 'prior' }])
  const issued = []
  for (const w of wants) { const artifact = await issueAsA(w, kept); assert.notEqual(artifact, null, `${w.pair} can be issued`); issued.push({ ...w, artifact }) }
  const upgradedOut = commit(start, { kind: 'upgraded' }, 1, terms, issued)
  assert.equal(upgradedOut.ok, true)
  let reg = upgradedOut.register
  assert.deepEqual([Object.keys(reg.pairs), upgradedOut.reprobe], [['sigma1+tau1'], ['rho', 'tau1']])
  assert.equal((await checkAsC(reg.pairs['sigma1+tau1'].out.artifact, 'tau1', ['sigma1'], [])).ok, true, 'the counterpart verifies the mapping over the chained pair')
  // no entry for the pair without its probe: the issuer has none, and the register did not ask
  assert.equal(await issueAsA({ pair: 'rho+tau1', via: 'rho', other: 'tau1', names: 'entry' }, kept), null)
  // C's probe on rho arrives, listing tau1: the hit is taken on with the entry that probe carries
  kept.rho = await probeOfC('rho', ['tau1'])
  const e = { kind: 'probe', on: 'rho', names: ['tau1'] }
  const hit = plan(reg, e, 2, terms)
  assert.deepEqual(hit, [{ pair: 'rho+tau1', via: 'rho', other: 'tau1', names: 'entry' }])
  const bytes = await issueAsA(hit[0], kept)
  assert.notEqual(bytes, null)
  const out = commit(reg, e, 2, terms, [{ ...hit[0], artifact: bytes }])
  assert.equal(out.ok, true)
  reg = out.register
  const checked = await checkAsC(reg.pairs['rho+tau1'].out.artifact, 'rho', ['tau1'], [])
  assert.deepEqual([checked.ok, checked.named, checked.other], [true, 'entry', 'tau1'])
  // and with the probe kept at the upgrade, both are planned and both are issued
  const both = carriedOver({ ...start.facts, probes: { rho: ['tau1'] } })
  const two = plan(both, { kind: 'upgraded' }, 1, terms)
  assert.deepEqual(two.map((w) => [w.pair, w.names]), [['rho+tau1', 'entry'], ['sigma1+tau1', 'prior']])
  const made = []
  for (const w of two) made.push({ ...w, artifact: await issueAsA(w, kept) })
  assert.ok(made.every((m) => typeof m.artifact === 'string'))
  assert.equal(commit(both, { kind: 'upgraded' }, 1, terms, made).ok, true)
})

test('pair register: at the instant a term or a permission ends the hand-over is closed, whether the clock was told first or not', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  // a term
  const { a } = metTwice()
  const end = a.reg.pairs['p+x'].since + RETENTION
  assert.equal(due(a.reg, end - 1, terms).length, 1)
  assert.deepEqual(due(a.reg, end, terms), [])
  const ticked = commit(a.reg, { kind: 'time' }, end, terms).register
  const first = commit(a.reg, { kind: 'submit', pair: 'p+x', doc: 'at-the-end' }, end, terms).register
  assert.deepEqual([first.pairs['p+x'].out.docs, JSON.stringify(first)], [[], JSON.stringify(ticked)], 'submit first: no hand-over, the term over')
  assert.equal(commit(ticked, { kind: 'submit', pair: 'p+x', doc: 'at-the-end' }, end, terms).effect, false, 'time first')
  assert.equal(commit(a.reg, { kind: 'submit', pair: 'p+x', doc: 'before' }, end - 1, terms).effect, true)
  // a permission: woken at 1100 for 1000
  const b = upgraded('b')
  b.now = 1001
  b.step({ kind: 'time' })
  b.now = 1100
  b.step({ kind: 'life', on: 'x' })
  assert.equal(due(b.reg, 2099, terms).length, 1)
  assert.deepEqual(due(b.reg, 2100, terms), [])
  const over = commit(b.reg, { kind: 'time' }, 2100, terms).register
  assert.equal(JSON.stringify(commit(b.reg, { kind: 'submit', pair: 'p+x', doc: 'late' }, 2100, terms).register), JSON.stringify(over), 'submit first: no hand-over, the permission over')
  assert.equal(commit(over, { kind: 'submit', pair: 'p+x', doc: 'late' }, 2100, terms).effect, false, 'time first')
  assert.deepEqual(over.rest.awake, [], 'at rest again')
  assert.equal(commit(b.reg, { kind: 'time' }, 2099, terms).effect, false)
  assert.equal(commit(b.reg, { kind: 'submit', pair: 'p+x', doc: 'in time' }, 2099, terms).effect, true)
  for (const now of [NaN, Infinity, undefined, '5']) assert.deepEqual(due(a.reg, now, terms), [], `due at ${now}`)
})

test('pair register: no event throws, and one that does not apply has no effect', () => {
  const { a } = metTwice()
  theirs(a)
  const junk = [null, undefined, 7, 'time', {}, { kind: 'nothing' }, { kind: 'opened' }, { kind: 'opened', tuple: 'p' }, { kind: 'opened', tuple: 'a+b', namedBy: [] }, { kind: 'opened', tuple: 'n', namedBy: 7 },
    { kind: 'probe' }, { kind: 'probe', on: 'nowhere', names: ['p'] }, { kind: 'forgotten', on: 7 }, { kind: 'mapping' }, { kind: 'mapping', other: 'p', arrival: 'p', revision: '2', body: 'm' },
    { kind: 'mapping', other: 'p', arrival: 'x', revision: '2', body: '' }, { kind: 'mapping', other: 'nowhere', arrival: 'x', revision: '2', body: 'm' }, { kind: 'submit' }, { kind: 'submit', pair: 'p+x', doc: '' }, { kind: 'submit', pair: 7, doc: 'd' },
    { kind: 'delivered' }, { kind: 'delivered', doc: 'unknown' }, { kind: 'failed', doc: null }, { kind: 'life' }, { kind: 'gone', tuple: 'nowhere' }, { kind: 'upgraded', found: null },
    // names no register takes: a lone surrogate, a name every object inherits
    { kind: 'opened', tuple: '\uD800', namedBy: [] }, { kind: 'opened', tuple: 'toString', namedBy: [] }, { kind: 'opened', tuple: '__proto__', namedBy: [] }, { kind: 'probe', on: 'toString', names: [] },
    { kind: 'mapping', other: 'p', arrival: 'x', revision: '2', body: '\uDC00' }, { kind: 'submit', pair: 'p+x', doc: '\uD800' }, { kind: 'submit', pair: 'constructor', doc: 'd' }]
  for (const e of junk) {
    let out
    assert.doesNotThrow(() => { plan(a.reg, e, a.now, a.terms); out = commit(a.reg, e, a.now, a.terms) }, JSON.stringify(e))
    assert.deepEqual([out.ok, out.effect, out.ack], [true, false, false], JSON.stringify(e))
  }
  for (const now of [NaN, Infinity, '5', undefined]) assert.equal(commit(a.reg, { kind: 'time' }, now, a.terms).effect, false)
  // what was issued is read once, and whole
  const b = holder('b', up)
  b.step({ kind: 'opened', tuple: 'p', namedBy: [] }); b.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  const e = { kind: 'probe', on: 'x', names: ['p'] }, w = { pair: 'p+x', via: 'x', other: 'p', names: 'entry' }
  for (const issued of [[{ artifact: 'm' }], [{ ...w, artifact: '\uD800' }], [{ ...w, names: 'other', artifact: 'm' }]]) assert.deepEqual(commit(b.reg, e, b.now, b.terms, issued), { ok: false })
  let reads = 0
  const shifty = { ...w, get artifact () { return reads++ === 0 ? 'm' : '' } }
  const out = commit(b.reg, e, b.now, b.terms, [shifty])
  assert.deepEqual([out.ok, out.register.pairs['p+x'].out.artifact, reads], [true, 'm', 1])
  const thrower = { ...w, get artifact () { throw new Error('no') } }
  assert.deepEqual(commit(b.reg, e, b.now, b.terms, [thrower]), { ok: false }, 'bytes that cannot be read: plan again')
  assert.deepEqual(commit(b.reg, { kind: 'time' }, b.now, b.terms, [thrower]), { ok: false }, 'also where nothing was asked for')
})

test('pair register: a probe that arrives brings back only the lapsed pair it hits itself', () => {
  const { a } = metTwice()
  a.now += RETENTION
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'lapsed')
  const since = a.reg.pairs['p+x'].since
  a.now += 5
  // the new probe on x lists nothing held; the one kept before it listed p, and is replaced
  a.step({ kind: 'probe', on: 'x', names: [] })
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].since, a.reg.facts.probes.x], ['lapsed', since, []])
  a.step({ kind: 'probe', on: 'x', names: ['p'] })
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].since], ['hit', a.now])
})

test('pair register: the hand-over is in the register before Delivery has it; an old document\'s proof ends the duty while a newer one is out', () => {
  const { a } = metTwice()
  const first = hand(a)
  // a restart here finds the attempt: nothing is due, the document is named
  assert.deepEqual([due(restart(a.reg), a.now, a.terms), a.reg.pairs['p+x'].out.flight, dutyOf(a.reg, 'p+x')], [[], first.doc, 'sent'])
  a.step({ kind: 'failed', doc: first.doc })
  a.now += GAP
  const second = hand(a)
  assert.equal(a.step({ kind: 'delivered', doc: first.doc }).effect, true, 'the late proof of the first document')
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].out.flight], ['united', second.doc])
  assert.equal(a.step({ kind: 'failed', doc: second.doc }).effect, true)
  assert.deepEqual([dutyOf(a.reg, 'p+x'), a.reg.pairs['p+x'].out.flight, due(a.reg, a.now + GAP, a.terms)], ['united', null, []])
})

test('pair register: two pairs on one travelling tuple share nothing: each its bytes, its document, its acknowledgement', () => {
  const b = holder('b', up)
  // p and q stand apart as two relationships; x is opened with both as candidates
  for (const t of ['p', 'q', 'x']) b.step({ kind: 'opened', tuple: t, namedBy: [] })
  assert.deepEqual(b.reg.facts.candidates.x, ['p', 'q'])
  b.step({ kind: 'probe', on: 'x', names: ['p', 'q'] })
  assert.deepEqual(b.issued.map((w) => [w.pair, w.via]), [['p+x', 'x'], ['q+x', 'x']])
  assert.notEqual(b.reg.pairs['p+x'].out.artifact, b.reg.pairs['q+x'].out.artifact)
  const dp = hand(b, 'p+x'), dq = hand(b, 'q+x')
  assert.equal(b.step({ kind: 'submit', pair: 'q+x', doc: dp.doc }).effect, false)
  b.step({ kind: 'delivered', doc: dq.doc })
  assert.deepEqual([dutyOf(b.reg, 'p+x'), dutyOf(b.reg, 'q+x'), b.reg.facts.acknowledged], ['sent', 'united', ['q+x']])
  // the counterpart's mappings over the two pairs each stand at their own revision 1
  for (const o of ['p', 'q']) assert.equal(b.step({ kind: 'mapping', other: o, arrival: 'x', revision: '1', body: `over ${o}` }).ack, true)
  assert.deepEqual(checkInputOf(b.reg, 'x').held.map((h) => [h.pair, h.revision, h.body]), [[['p', 'x'], '1', 'over p'], [['q', 'x'], '1', 'over q']])
})

test('pair register: a pair settled by a path of proven pairs ends there, resting or not, and a hit on it afterwards is never sent', () => {
  // p, x, y: the pairs p+x and x+y proven; the mapping over p+y, taken on and at rest, is settled by the path
  const a = holder('a', up)
  for (const t of ['p', 'x', 'y']) a.step({ kind: 'opened', tuple: t, namedBy: [] })
  a.reg = restart({ ...a.reg, facts: { ...a.reg.facts, candidates: { p: [], x: ['p'], y: ['p', 'x'] } } })
  a.step({ kind: 'probe', on: 'y', names: ['p'] })
  a.now += RETENTION
  a.step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+y'), 'lapsed')
  for (const [o, at] of [['p', 'x'], ['x', 'y']]) {
    a.step({ kind: 'mapping', other: o, arrival: at, revision: '1', body: 'm' })
    a.step({ kind: 'delivered', doc: hand(a, pairOf(o, at)).doc })
  }
  assert.deepEqual([dutyOf(a.reg, 'p+y'), a.reg.pairs['p+y'].closed, a.reg.rest], ['united', { at: a.now, why: 'path' }, { dormant: [], lapsed: [], awake: [] }])
  assert.equal(a.step({ kind: 'life', on: 'y' }).effect, false)
})

test('pair register: a sign of life and a probe that arrive after a deadline act as if the clock had been told first (#292)', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  const both = (reg, e, now, issued = []) => {
    const direct = commit(reg, e, now, terms, issued)
    const viaTime = commit(commit(reg, { kind: 'time' }, now, terms).register, e, now, terms, issued)
    assert.equal(JSON.stringify(direct.register), JSON.stringify(viaTime.register), `${e.kind} at ${now}`)
    assert.deepEqual(due(direct.register, now, terms), due(viaTime.register, now, terms))
    return direct.register
  }
  // a permission given at 1100 and not used ends at 2100; at 2101 a new sign of life permits one more sending
  const b = upgraded('b')
  b.now = 1001; b.step({ kind: 'time' })
  b.now = 1100; b.step({ kind: 'life', on: 'x' })
  const woken = both(b.reg, { kind: 'life', on: 'x' }, 2101)
  assert.deepEqual([woken.rest.awake, woken.pairs['p+x'].woke, due(woken, 2101, terms).map((d) => d.pair)], [['p+x'], 2101, ['p+x']])
  // a term that began at 1 ends at 1001; at 1002 a probe arrives that hits the pair: a new term from 1002
  const { a } = metTwice()
  assert.equal(a.reg.pairs['p+x'].since, 1)
  const back = both(a.reg, { kind: 'probe', on: 'x', names: ['p'] }, 1002)
  assert.deepEqual([back.pairs['p+x'].since, back.rest.lapsed, due(back, 1002, terms).map((d) => d.pair)], [1002, [], ['p+x']])
  // a noted attempt whose time has come is a permission for whatever comes then
  const c = upgraded('c')
  c.now = 1001; c.step({ kind: 'time' }); c.step({ kind: 'life', on: 'x' })
  const { doc } = hand(c); c.step({ kind: 'failed', doc })
  c.now += 1; c.step({ kind: 'life', on: 'x' })
  assert.equal(c.reg.pairs['p+x'].wakeAt, 1001 + GAP)
  assert.deepEqual(due(c.reg, 1001 + GAP - 1, terms), [])
  assert.deepEqual(due(c.reg, 1001 + GAP, terms).map((d) => d.pair), ['p+x'], 'due reads the register as the clock leaves it')
  assert.equal(commit(c.reg, { kind: 'submit', pair: 'p+x', doc: 'noted' }, 1001 + GAP, terms).effect, true, 'and submit takes it without a tick between')
})

test('pair register: a timer that comes late gives no more than one that came on time', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  // at rest at 1001, woken at 1100, sent and failed; a sign of life at 1105 notes one attempt for 1110
  const c = upgraded('c')
  c.now = 1001; c.step({ kind: 'time' })
  c.now = 1100; c.step({ kind: 'life', on: 'x' })
  const { doc } = hand(c); c.step({ kind: 'failed', doc })
  c.now = 1105; c.step({ kind: 'life', on: 'x' })
  assert.equal(c.reg.pairs['p+x'].wakeAt, 1110)
  // the permission begins at 1110 and ends at 2110, whenever the register hears of the time
  const punctual = commit(commit(c.reg, { kind: 'time' }, 1110, terms).register, { kind: 'time' }, 2110, terms).register
  const late = commit(c.reg, { kind: 'time' }, 2110, terms).register
  assert.equal(JSON.stringify(late), JSON.stringify(punctual))
  assert.deepEqual([late.pairs['p+x'].woke, late.rest.awake], [1110, []])
  assert.deepEqual([due(c.reg, 2109, terms).length, due(c.reg, 2110, terms)], [1, []], 'first asked at 2110: over')
  assert.equal(commit(c.reg, { kind: 'submit', pair: 'p+x', doc: 'late' }, 2110, terms).register.pairs['p+x'].out.flight, null)
  assert.equal(commit(c.reg, { kind: 'submit', pair: 'p+x', doc: 'in time' }, 2109, terms).register.pairs['p+x'].out.flight, 'in time')
})

test('pair register: the probe kept on a tuple is the last that arrived; a hit whose entry cannot be issued is left out and the event stands', () => {
  // p→x chained, y opened with x as its candidate; p ranks highest. A probe on y that lists p hits nothing
  // until p is the proven head (R10)
  const low = (x, y) => x < y
  const start = () => {
    const h = holder('a', low, carriedOver({ ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { p: [], x: ['p'], y: ['x'] }, chained: { 'p+x': 'x' }, chainHeads: ['x'] }))
    h.step({ kind: 'upgraded' })
    h.step({ kind: 'probe', on: 'y', names: ['p'] })
    assert.deepEqual(Object.keys(h.reg.pairs), ['p+x'], 'p is listed and not hit')
    h.step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'theirs' })
    return h
  }
  // the proof of the own mapping makes p the proven head: the kept probe on y hits it now
  const a = start(), d = hand(a).doc, e = { kind: 'delivered', doc: d }
  const want = { pair: 'p+y', via: 'y', other: 'p', names: 'entry' }
  assert.deepEqual(plan(a.reg, e, a.now, a.terms), [want])
  // the issuer has no entry for it (the probe it holds does not carry one): the acknowledgement is recorded all the same
  const out = commit(a.reg, e, a.now, a.terms, [{ ...want, artifact: null }])
  assert.deepEqual([out.ok, out.register.facts.acknowledged, Object.keys(out.register.pairs), Object.keys(out.register.facts.owed)], [true, ['p+x'], ['p+x'], ['p+x']])
  // the hit that was left out waits: the clock and events that do not apply take nothing on, whenever they come
  const pending = out.register
  const idle = [{ kind: 'time' }, { kind: 'probe', on: 'y' }, { kind: 'probe', on: 'y', names: [7] }, { get kind () { throw new Error('no') } }, null, { kind: 'life', on: 'y' }, { kind: 'failed', doc: d }, { kind: 'delivered', doc: d },
    { kind: 'submit', pair: 'p+x', doc: 'again' }, { kind: 'forgotten', on: 'x' }, { kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'theirs' }, { kind: 'upgraded' }]
  for (const ev of idle) {
    for (const at of [a.now, a.now + 1, a.now + RETENTION]) {
      assert.deepEqual(plan(pending, ev, at, a.terms), [], `plan at ${at}`)
      const idled = commit(pending, ev, at, a.terms)
      assert.deepEqual([idled.ok, Object.keys(idled.register.pairs)], [true, ['p+x']])
      assert.deepEqual(commit(pending, ev, at, a.terms, [{ ...want, artifact: 'm' }]), { ok: false }, 'and bytes nobody asked for are refused')
    }
  }
  // the next event that changes the facts reads the probes again: the probe on y arrives anew, the term begins then
  const again = { kind: 'probe', on: 'y', names: ['p'] }
  assert.deepEqual(plan(pending, again, a.now + 7, a.terms), [want])
  const taken = commit(pending, again, a.now + 7, a.terms, [{ ...want, artifact: 'm' }]).register
  assert.deepEqual([taken.pairs['p+y'].out.artifact, taken.pairs['p+y'].since], ['m', a.now + 7])
  // a mapping that names prior is never left out
  const b = holder('b', up)
  b.step({ kind: 'opened', tuple: 'p', namedBy: [] }); b.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  const m = { kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'theirs' }
  assert.deepEqual(commit(b.reg, m, b.now, b.terms, [{ pair: 'p+x', via: 'x', other: 'p', names: 'prior', artifact: null }]), { ok: false })
  // the probe on y replaced by one that lists nothing: nothing is planned from the one before
  const c = start()
  c.step({ kind: 'probe', on: 'y', names: [] })
  assert.deepEqual(c.reg.facts.probes.y, [])
  assert.deepEqual(plan(c.reg, { kind: 'delivered', doc: hand(c).doc }, c.now, c.terms), [])
})

test('pair register: an event is read once; one that cannot be read lets the time pass and nothing else', () => {
  const { a } = metTwice()
  theirs(a)
  // a body that reads well once and badly after
  let reads = 0
  const shifty = { kind: 'mapping', other: 'p', arrival: 'x', revision: '2', get body () { return reads++ === 0 ? 'm' : '\uD800' } }
  let out
  assert.doesNotThrow(() => { out = commit(a.reg, shifty, a.now, a.terms) })
  assert.deepEqual([out.ack, out.register.pairs['p+x'].held, reads], [true, { revision: '2', body: 'm' }, 1])
  // a kind that throws, at the instant the term ends: the same as the clock alone
  const end = a.reg.pairs['p+x'].since + RETENTION
  const broken = { get kind () { throw new Error('no') } }
  assert.doesNotThrow(() => { out = commit(a.reg, broken, end, a.terms) })
  assert.equal(JSON.stringify(out.register), JSON.stringify(commit(a.reg, { kind: 'time' }, end, a.terms).register))
  assert.deepEqual([dutyOf(out.register, 'p+x'), out.ack, plan(a.reg, broken, end, a.terms)], ['dormant', false, []])
})

test('pair register: a probe or an opening without its list is no event; only an empty list says that nothing is listed (#293)', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  a.step({ kind: 'probe', on: 'x', names: [] })
  for (const namedBy of [undefined, null, 'x', { 0: 'x' }, ['x', 7], ['x', '']]) assert.equal(a.step({ kind: 'opened', tuple: 'p', namedBy }).effect, false, `namedBy ${JSON.stringify(namedBy)}`)
  a.step({ kind: 'opened', tuple: 'p', namedBy: ['x'] })
  assert.deepEqual([a.reg.facts.probes.x, Object.keys(a.reg.pairs)], [['p'], ['p+x']])
  const b = holder('b', up)
  b.step({ kind: 'opened', tuple: 'p', namedBy: [] }); b.step({ kind: 'opened', tuple: 'x', namedBy: [] }); b.step({ kind: 'opened', tuple: 'y', namedBy: [] })
  b.step({ kind: 'probe', on: 'y', names: ['p'] })
  assert.deepEqual([b.reg.facts.probes.y, Object.keys(b.reg.pairs)], [['p'], ['p+y']])
  for (const names of [undefined, null, 'p', { length: 0 }, ['p', 7], [null]]) {
    assert.equal(b.step({ kind: 'probe', on: 'y', names }).effect, false, `names ${JSON.stringify(names)}`)
    assert.deepEqual(b.reg.facts.probes.y, ['p'], 'the kept probe stays')
  }
  assert.equal(b.step({ kind: 'probe', on: 'y', names: [] }).effect, true)
  assert.deepEqual(b.reg.facts.probes.y, [], 'the empty list empties it')
})

test('pair register: a woken pair goes to rest again: a permission used, a permission that ran out; a probe that arrives and hits it brings it back', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  // only a hit: lapsed at 1001, woken at 1100 by a sign of life on p
  const { a } = metTwice()
  a.now = 1001; a.step({ kind: 'time' })
  a.now = 1100; a.step({ kind: 'life', on: 'p' })
  assert.deepEqual(a.reg.rest.awake, ['p+x'])
  // the permission used at 1103: at rest again
  const used = commit(a.reg, { kind: 'submit', pair: 'p+x', doc: 'one' }, 1103, terms).register
  assert.deepEqual([used.rest.awake, used.rest.lapsed, used.pairs['p+x'].out.flight], [[], ['p+x'], 'one'])
  // the permission not used: at rest again at its end, whenever the register hears of it
  assert.deepEqual([due(a.reg, 2099, terms).length, due(a.reg, 2100, terms), commit(a.reg, { kind: 'time' }, 2500, terms).register.rest.awake], [1, [], []])
  // a probe that arrives and hits it brings it back
  const over = commit(a.reg, { kind: 'time' }, 2500, terms).register
  assert.equal(dutyOf(over, 'p+x'), 'lapsed')
  assert.equal(dutyOf(commit(over, { kind: 'probe', on: 'x', names: ['p'] }, 2507, terms, plan(over, { kind: 'probe', on: 'x', names: ['p'] }, 2507, terms).map((w) => ({ ...w, artifact: 'b' }))).register, 'p+x'), 'hit')
})

test('pair register: a list from outside is read by its indexes, not by its iterator', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'p', namedBy: [] }); a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  a.step({ kind: 'probe', on: 'x', names: ['p'] })
  const silent = (xs) => { xs[Symbol.iterator] = function * () {}; return xs }
  // a list with a wrong element is no list, whatever its iterator says; the kept probe stays
  assert.equal(commit(a.reg, { kind: 'probe', on: 'x', names: silent([7]) }, a.now, a.terms).effect, false)
  // a good list is read though its iterator gives nothing: the probe on p, where none was kept, lists x
  const read = commit(a.reg, { kind: 'probe', on: 'p', names: silent(['x']) }, a.now, a.terms)
  assert.deepEqual([read.ok, read.effect, read.register.facts.probes.p], [true, true, ['x']])
  // an issued record nobody asked for is seen though the iterator hides it
  assert.deepEqual(commit(a.reg, { kind: 'time' }, a.now, a.terms, silent([{ pair: 'p+y', via: 'y', other: 'p', names: 'entry', artifact: 'm' }])), { ok: false })
  assert.equal(commit(a.reg, { kind: 'time' }, a.now, a.terms, silent([])).ok, true)
})

test('pair register: where the probes on both tuples hit a pair, both directions are planned, and the pair is taken on in the first that can be issued', () => {
  const start = () => {
    const h = holder('a', up)
    h.reg = restart({ ...noRegister(), facts: { ...noFacts(), tuples: ['p', 'x'], candidates: { p: [], x: ['p'] } } })
    return h
  }
  const a = start()
  const first = { kind: 'probe', on: 'p', names: ['x'] }, wp = { pair: 'p+x', via: 'p', other: 'x', names: 'entry' }, wx = { pair: 'p+x', via: 'x', other: 'p', names: 'entry' }
  // the probe on p hits; its entry cannot be issued: left out
  assert.deepEqual(plan(a.reg, first, 1, a.terms), [wp])
  let reg = commit(a.reg, first, 1, a.terms, [{ ...wp, artifact: null }]).register
  assert.deepEqual(Object.keys(reg.pairs), [])
  // the probe on x hits the same pair: both directions are asked, the one that has bytes is taken
  const second = { kind: 'probe', on: 'x', names: ['p'] }
  assert.deepEqual(plan(reg, second, 2, a.terms), [wp, wx])
  assert.deepEqual(commit(reg, second, 2, a.terms, [{ ...wx, artifact: 'via x' }]), { ok: false }, 'each direction is answered')
  const taken = commit(reg, second, 2, a.terms, [{ ...wp, artifact: null }, { ...wx, artifact: 'via x' }]).register
  assert.deepEqual([taken.facts.owed, taken.pairs['p+x'].out.artifact, due(taken, 2, a.terms)], [{ 'p+x': ['x'] }, 'via x', [{ pair: 'p+x', via: 'x', artifact: 'via x' }]])
  // both issued: the first by the name of the travelling tuple, as the rule names it
  const both = commit(reg, second, 2, a.terms, [{ ...wx, artifact: 'via x' }, { ...wp, artifact: 'via p' }]).register
  assert.deepEqual([both.facts.owed, both.pairs['p+x'].out.artifact], [{ 'p+x': ['p'] }, 'via p'])
  // none issued: a hit still, and nothing of the event is lost
  const none = commit(reg, second, 2, a.terms, [{ ...wp, artifact: null }, { ...wx, artifact: null }])
  assert.deepEqual([none.ok, Object.keys(none.register.pairs), none.register.facts.probes], [true, [], { p: ['x'], x: ['p'] }])
})

test('pair register: an event says only what is its own; terms that are not terms do nothing', () => {
  const a = holder('a', up)
  a.step({ kind: 'opened', tuple: 'p', namedBy: [] })
  const inherited = Object.create({ kind: 'opened', tuple: 'inherited', namedBy: [] })
  assert.equal(commit(a.reg, inherited, a.now, a.terms).effect, false)
  const half = Object.assign(Object.create({ namedBy: [] }), { kind: 'opened', tuple: 'x' })
  assert.equal(commit(a.reg, half, a.now, a.terms).effect, false, 'the list is inherited')
  a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  const e = { kind: 'probe', on: 'x', names: ['p'] }, w = { pair: 'p+x', via: 'x', other: 'p', names: 'entry' }
  assert.deepEqual(commit(a.reg, e, a.now, a.terms, [Object.create({ ...w, artifact: 'm' })]), { ok: false })
  // terms are read once
  let reads = 0
  const shifting = { above: up, gap: GAP, get retention () { return reads++ === 0 ? RETENTION : 12 } }
  const out = commit(a.reg, e, a.now, shifting, [{ ...w, artifact: 'm' }])
  assert.deepEqual([out.ok, reads], [true, 1])
  // the shortest term and no gap at all: what the register says of a pair and what it lets be sent agree at once
  const tight = { above: up, retention: 1, gap: 0 }
  const taken = commit(a.reg, e, 5, tight, [{ ...w, artifact: 'm' }]).register
  assert.deepEqual([dutyOf(taken, 'p+x'), due(taken, 5, tight).length, commit(taken, { kind: 'time' }, 5, tight).effect], ['hit', 1, false])
  const over = commit(taken, { kind: 'time' }, 6, tight).register
  assert.deepEqual([dutyOf(over, 'p+x'), due(over, 6, tight), due(taken, 6, tight)], ['lapsed', [], []])
  for (const terms of [{ above: up, retention: 0, gap: GAP }, { above: up, retention: -5, gap: GAP }, { above: up, retention: Infinity, gap: GAP }, { above: up, retention: NaN, gap: GAP }, { above: up, retention: RETENTION, gap: -1 }, { above: null, retention: RETENTION, gap: GAP }, { above: up, gap: GAP, get retention () { throw new Error('no') } }, null]) {
    assert.doesNotThrow(() => {
      assert.deepEqual(plan(a.reg, e, a.now, terms), [])
      assert.equal(commit(a.reg, e, a.now, terms).effect, false)
      assert.deepEqual(due(out.register, a.now, terms), [])
    })
  }
})

test('pair register: a pair a proven path settled before any hit on it is never taken on; one taken on before keeps its record (6845.6)', () => {
  // p, x, y between the same two people; the pairs p+x and x+y get verified and acknowledged, a probe on y lists p
  const start = () => {
    const h = holder('a', up)
    for (const t of ['p', 'x', 'y']) h.step({ kind: 'opened', tuple: t, namedBy: [] })
    h.reg = restart({ ...h.reg, facts: { ...h.reg.facts, candidates: { p: [], x: ['p'], y: ['p', 'x'] } } })
    return h
  }
  const prove = (h) => {
    for (const [o, at] of [['p', 'x'], ['x', 'y']]) {
      h.step({ kind: 'mapping', other: o, arrival: at, revision: '1', body: 'm' })
      h.step({ kind: 'delivered', doc: hand(h, pairOf(o, at)).doc })
    }
  }
  const probe = { kind: 'probe', on: 'y', names: ['p'] }
  // the path first, then the probe: nothing is asked for, nothing is recorded, nothing counts as taken on
  const late = start()
  prove(late)
  assert.deepEqual(plan(late.reg, probe, late.now, late.terms), [])
  assert.deepEqual(commit(late.reg, probe, late.now, late.terms, [{ pair: 'p+y', via: 'y', other: 'p', names: 'entry', artifact: 'm' }]), { ok: false })
  late.step(probe)
  assert.deepEqual([Object.keys(late.reg.pairs), dutyOf(late.reg, 'p+y'), checkInputOf(late.reg, 'y').takenOver, late.reg.facts.probes.y], [['p+x', 'x+y'], 'none', ['x'], ['p']])
  assert.deepEqual(late.issued.map((w) => w.pair), ['p+x', 'x+y'])
  // the probe first, then the path: the pair was taken on with its bytes, and the path ends its duty
  const early = start()
  early.step(probe)
  assert.deepEqual(early.issued, [{ pair: 'p+y', via: 'y', other: 'p', names: 'entry' }])
  prove(early)
  assert.deepEqual([Object.keys(early.reg.pairs).sort(), dutyOf(early.reg, 'p+y'), early.reg.pairs['p+y'].closed.why, checkInputOf(early.reg, 'y').takenOver], [['p+x', 'p+y', 'x+y'], 'united', 'path', ['p', 'x']])
  // both hold the same relationships and the same head
  assert.deepEqual([groups(late.reg.facts), heads(late.reg.facts, up)], [groups(early.reg.facts), heads(early.reg.facts, up)])
})

// ── orders ─────────────────────────────────────────────────────────────

const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

/** Two holders meet three times; every tuple is opened by both in an order
 *  of its own, probes, mappings and acknowledgements are delayed, lost and
 *  repeated, the clocks run, signs of life come. */
function walk (seed, steps) {
  const rand = rng(seed), pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const rank = ['t1', 't2', 't3'].sort(() => rand() - 0.5), above = (x, y) => rank.indexOf(x) > rank.indexOf(y)
  const hs = { a: holder('a', above), b: holder('b', above) }
  const toOpen = { a: ['t1', 't2', 't3'].sort(() => rand() - 0.5), b: ['t1', 't2', 't3'].sort(() => rand() - 0.5) }
  const probes = { a: [], b: [] }, mappings = { a: [], b: [] }, acks = { a: [], b: [] }, seen = { a: [], b: [] }
  let docs = 0
  const deliverMapping = (to, m) => {
    const rx = hs[to]
    const got = rx.reg.facts.tuples.includes(m.via) ? rx.step({ kind: 'mapping', other: m.other, arrival: m.via, revision: '1', body: m.artifact }) : { ack: false }
    if (got.ack) acks[other(to)].push(m.doc)
    return got.ack
  }
  const moves = (p) => {
    const h = hs[p], out = []
    if (toOpen[p].length) out.push(() => { const t = toOpen[p].shift(); h.step({ kind: 'opened', tuple: t, namedBy: Object.keys(h.reg.facts.probes).filter((k) => (h.listed?.[k] ?? []).includes(t)) }); probes[other(p)].push({ on: t, names: [...h.reg.facts.candidates[t]] }) })
    for (const pr of probes[p]) if (h.reg.facts.tuples.includes(pr.on)) out.push(() => { probes[p] = probes[p].filter((x) => x !== pr); h.listed = { ...h.listed, [pr.on]: pr.names }; h.step({ kind: 'probe', on: pr.on, names: pr.names.filter((t) => h.reg.facts.tuples.includes(t)) }) })
    for (const d of due(h.reg, h.now, h.terms)) out.push(() => { const [x, y] = tuplesOf(d.pair), m = { ...d, other: d.via === x ? y : x, doc: `w${++docs}` }; assert.equal(h.step({ kind: 'submit', pair: d.pair, doc: m.doc }).effect, true); mappings[other(p)].push(m) })
    for (const m of mappings[p]) out.push(() => { mappings[p] = mappings[p].filter((x) => x !== m); if (rand() < 0.25) { hs[other(p)].step({ kind: 'failed', doc: m.doc }); return } if (deliverMapping(p, m)) seen[p].push(m); else hs[other(p)].step({ kind: 'failed', doc: m.doc }) })
    for (const m of seen[p]) out.push(() => { deliverMapping(p, m) })
    for (const doc of acks[p]) out.push(() => { acks[p] = acks[p].filter((x) => x !== doc); h.step({ kind: rand() < 0.3 ? 'failed' : 'delivered', doc }) })
    out.push(() => { h.now += pick([1, GAP, RETENTION / 2, RETENTION]); h.step({ kind: 'time' }) })
    if (h.reg.facts.tuples.length) out.push(() => { h.now += 1; h.step({ kind: 'life', on: pick(h.reg.facts.tuples) }) })
    return out
  }
  for (let i = 0; i < steps; i++) pick(moves(pick(['a', 'b'])))()
  // then nothing is lost any more, and no sign of life is missing
  for (let round = 0; round < 12; round++) {
    for (const p of ['a', 'b']) {
      const h = hs[p]
      while (toOpen[p].length || probes[p].some((pr) => h.reg.facts.tuples.includes(pr.on))) moves(p)[0]()
      h.now += GAP
      h.step({ kind: 'time' })
      for (const t of h.reg.facts.tuples) h.step({ kind: 'life', on: t })
      for (const doc of acks[p].splice(0)) h.step({ kind: 'delivered', doc })
    }
    for (const p of ['a', 'b']) {
      for (const m of mappings[p].splice(0)) if (!deliverMapping(p, m)) hs[other(p)].step({ kind: 'failed', doc: m.doc })
      for (const d of due(hs[p].reg, hs[p].now, hs[p].terms)) {
        const [x, y] = tuplesOf(d.pair), m = { ...d, other: d.via === x ? y : x, doc: `w${++docs}` }
        hs[p].step({ kind: 'submit', pair: d.pair, doc: m.doc })
        if (!deliverMapping(other(p), m)) hs[p].step({ kind: 'failed', doc: m.doc })
      }
    }
  }
  return { hs, above }
}

test('pair register: in generated orders with loss, repeats, time and signs of life, both end with one relationship, one head and nothing owed or to be woken', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const { hs, above } = walk(seed, 10 + (seed % 50))
    for (const p of ['a', 'b']) {
      const r = hs[p].reg, name = `seed ${seed}, ${p}`
      assert.deepEqual(groups(r.facts), [['t1', 't2', 't3']], name)
      assert.deepEqual(outstanding(r.facts, r.facts.tuples, { dormant: [], lapsed: [], awake: [] }), [], `${name}: nothing owed, resting or not`)
      for (const pair of Object.keys(r.pairs)) assert.equal(dutyOf(r, pair), 'united', `${name}: ${pair}`)
    }
    assert.deepEqual(heads(hs.a.reg.facts, above), heads(hs.b.reg.facts, above), `seed ${seed}: the same head`)
  }
})

// ── read: the holder's word to read the kept probes again ──────────────

const TERMS = { above: (x, y) => x > y, retention: RETENTION, gap: GAP }
/** One event as the register asks: planned, every want answered by `bytes` (null: not issued), committed. */
function step (reg, e, now, bytes = (w) => `m:${w.pair}:${w.via}`) {
  const issued = plan(reg, e, now, TERMS).map((w) => ({ ...w, artifact: bytes(w) }))
  const out = commit(reg, e, now, TERMS, issued)
  assert.equal(out.ok, true, JSON.stringify(e))
  return { ...out, wants: issued }
}

test('pair register: read — a kept probe that names a tuple opened since is read with the new names and the hit is taken on, with its term from that moment; read again with the same names at the same time it changes nothing', () => {
  // the probe on a arrives while a is the only tuple; b is opened later, and the probe on a turns out to name it
  let r = step(noRegister(), { kind: 'opened', tuple: 'a', namedBy: [] }, 1).register
  r = step(r, { kind: 'probe', on: 'a', names: [] }, 2).register
  r = step(r, { kind: 'opened', tuple: 'b', namedBy: [] }, 3).register
  assert.deepEqual([r.facts.probes, r.facts.owed], [{ a: [] }, {}])
  const read = step(r, { kind: 'read', names: { a: ['b'] } }, 7)
  assert.deepEqual(read.wants.map((w) => [w.pair, w.via, w.other, w.names]), [['a+b', 'a', 'b', 'entry']])
  assert.deepEqual([read.effect, read.register.facts.probes, read.register.facts.owed], [true, { a: ['b'] }, { 'a+b': ['a'] }])
  assert.deepEqual([read.register.pairs['a+b'].since, read.register.pairs['a+b'].by, read.register.pairs['a+b'].out.artifact], [7, 'hit', 'm:a+b:a'])
  const again = step(read.register, { kind: 'read', names: { a: ['b'] } }, 7)
  assert.deepEqual([again.effect, again.wants], [false, []])
})

test('pair register: read — the names given replace what the register held for a tuple, also where it held none (a probe kept before the register named probes); names of tuples the register does not hold, or for a tuple it does not hold, are no event; a pair it cannot issue stays a hit for the next reading', () => {
  let r = step(noRegister(), { kind: 'opened', tuple: 'a', namedBy: [] }, 1).register
  r = step(r, { kind: 'opened', tuple: 'b', namedBy: [] }, 2).register
  // no entry yet for a: the holder says its kept probe names b, and the hit is taken on
  const first = step(r, { kind: 'read', names: { a: ['b'] } }, 3)
  assert.deepEqual([first.register.facts.probes, first.register.facts.owed, first.register.pairs['a+b'].since], [{ a: ['b'] }, { 'a+b': ['a'] }, 3])
  const none = step(r, { kind: 'read', names: { a: [] } }, 3)
  assert.deepEqual([none.effect, none.register.facts.probes, none.wants], [true, { a: [] }, []], 'a probe that names nothing has its entry')
  const elsewhere = step(r, { kind: 'read', names: { z: ['a'] } }, 3)
  assert.deepEqual([elsewhere.effect, elsewhere.register.facts.probes], [false, {}], 'names for a tuple the register does not hold')
  r = step(r, { kind: 'probe', on: 'a', names: [] }, 4).register
  const stranger = step(r, { kind: 'read', names: { a: ['z'] } }, 5)
  assert.deepEqual([stranger.effect, stranger.register.facts.probes], [false, { a: [] }], 'a name of no held tuple: the event does not apply')
  for (const bad of [{ kind: 'read' }, { kind: 'read', names: ['b'] }, { kind: 'read', names: { a: 'b' } }, { kind: 'read', names: { a: [7] } }]) {
    assert.deepEqual(plan(r, bad, 5, TERMS), [], JSON.stringify(bad))
    assert.equal(commit(r, bad, 5, TERMS, []).effect, false, JSON.stringify(bad))
  }
  // not issued: the names stand, nothing is taken on; the next reading plans the hit again and takes it with bytes
  const unissued = step(r, { kind: 'read', names: { a: ['b'] } }, 6, () => null)
  assert.deepEqual([unissued.register.facts.probes, unissued.register.facts.owed, Object.keys(unissued.register.pairs)], [{ a: ['b'] }, {}, []])
  const later = step(unissued.register, { kind: 'read', names: { a: ['b'] } }, 9)
  assert.deepEqual([later.register.facts.owed, later.register.pairs['a+b'].since], [{ 'a+b': ['a'] }, 9])
})

test('pair register: read — it brings no lapsed pair back and begins no term anew (only a probe that arrives does, R14), opens no closed record, and takes a pair on once', () => {
  let r = step(noRegister(), { kind: 'opened', tuple: 'a', namedBy: [] }, 1).register
  r = step(r, { kind: 'opened', tuple: 'b', namedBy: [] }, 2).register
  r = step(r, { kind: 'probe', on: 'b', names: ['a'] }, 3).register
  assert.equal(r.pairs['a+b'].since, 3)
  const twice = step(r, { kind: 'read', names: { b: ['a'] } }, 4)
  assert.deepEqual([twice.wants, twice.register.pairs['a+b'].since], [[], 3], 'taken on already: nothing planned, its term stays')
  // past its term the bare hit lapses; read leaves it so, a probe that arrives takes it up again
  const lapsed = step(r, { kind: 'time' }, 3 + RETENTION).register
  assert.deepEqual(lapsed.rest.lapsed, ['a+b'])
  const read = step(lapsed, { kind: 'read', names: { b: ['a'] } }, 4 + RETENTION)
  assert.deepEqual([read.register.rest.lapsed, read.register.pairs['a+b'].since, due(read.register, 4 + RETENTION, TERMS)], [['a+b'], 3, []])
  const probed = step(lapsed, { kind: 'probe', on: 'b', names: ['a'] }, 4 + RETENTION)
  assert.deepEqual([probed.register.rest.lapsed, probed.register.pairs['a+b'].since], [[], 4 + RETENTION])
  // a record that ended stays ended
  const sent = step(r, { kind: 'submit', pair: 'a+b', doc: 'd1' }, 5).register
  const done = step(step(sent, { kind: 'mapping', other: 'a', arrival: 'b', revision: '1', body: 'x' }, 6).register, { kind: 'delivered', doc: 'd1' }, 7).register
  assert.equal(done.pairs['a+b'].closed.why, 'acknowledged')
  const after = step(done, { kind: 'read', names: { b: ['a'] } }, 8)
  assert.deepEqual([after.effect, after.register.pairs['a+b'].closed], [false, done.pairs['a+b'].closed])
})

test('pair register: a sign of life with the time its document says it was issued — the pair keeps that time apart from its own clock: a document issued no later than the one that last woke the pair or noted an attempt neither wakes it nor notes one, within the gap or after it, also where the counterpart\'s clock is ahead of this one; one issued later does; a time that is no number is an event that does not apply', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  for (const first of [5, 1100, 1102, 1100 + GAP - 1]) {   // issued long before, at, two units ahead of, and almost a gap ahead of the local 1100
    const c = upgraded('c')
    c.now = 1001; c.step({ kind: 'time' })
    c.now = 1100; c.step({ kind: 'life', on: 'x', issued: first })
    assert.deepEqual([c.reg.pairs['p+x'].woke, c.reg.pairs['p+x'].sign, c.reg.rest.awake], [1100, first, ['p+x']], 'never woken before: any document wakes, and its time is kept')
    const { doc } = hand(c); c.step({ kind: 'failed', doc })
    const rest = JSON.stringify(c.reg)
    const after = (issued, now) => commit(c.reg, { kind: 'life', on: 'x', issued }, now, terms).register
    // within the gap: the same document and any older one note nothing, a newer one notes one attempt
    for (const issued of [first - 1, first]) assert.equal(JSON.stringify(after(issued, 1105)), rest, `issued ${issued} after ${first}: nothing noted`)
    const noted = after(first + 1, 1105)
    assert.deepEqual([noted.pairs['p+x'].wakeAt, noted.pairs['p+x'].sign, noted.pairs['p+x'].woke], [1100 + GAP, first + 1, 1100], 'issued later: one attempt noted, its time kept')
    // the document that noted the attempt is used: when its time has come and gone it wakes nothing again
    const used = commit(commit(noted, { kind: 'time' }, 1100 + GAP, terms).register, { kind: 'submit', pair: 'p+x', doc: 'again' }, 1100 + GAP, terms).register
    const spent = commit(used, { kind: 'failed', doc: 'again' }, 1100 + GAP, terms).register
    assert.deepEqual([spent.pairs['p+x'].woke, spent.rest.awake, spent.pairs['p+x'].out.flight], [1100 + GAP, [], null])
    const replayed = commit(spent, { kind: 'life', on: 'x', issued: first + 1 }, 1100 + 3 * GAP, terms).register
    assert.deepEqual([replayed.rest.awake, replayed.pairs['p+x'].woke, replayed.pairs['p+x'].wakeAt], [[], 1100 + GAP, null], 'the document that noted the attempt wakes nothing later')
    // after the gap, however long after
    for (const now of [1100 + GAP, 1100 + 50 * GAP]) {
      for (const issued of [first - 1, first]) assert.deepEqual([after(issued, now).rest.awake, after(issued, now).pairs['p+x'].woke], [[], 1100], `issued ${issued} after ${first} at ${now}: not woken`)
      assert.deepEqual([after(first + 1, now).rest.awake, after(first + 1, now).pairs['p+x'].woke, after(first + 1, now).pairs['p+x'].sign], [['p+x'], now, first + 1], 'issued later: woken')
    }
    for (const issued of [String(first + 1), NaN, Infinity, null, first + 1.5, 2 ** 53]) assert.equal(JSON.stringify(after(issued, 1105)), rest, `issued ${String(issued)}: no event`)
  }
})

test('pair register: a sign of life whose document names a time before 1970 is an event that does not apply — the pair is not woken and keeps no such time, also where it was never woken before; the time 0 is taken', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  const c = upgraded('c')
  c.now = 1001; c.step({ kind: 'time' })
  const rest = JSON.stringify(commit(c.reg, { kind: 'time' }, 1100, terms).register)
  for (const issued of [-1, -86_400_000, -0.5]) assert.equal(JSON.stringify(commit(c.reg, { kind: 'life', on: 'x', issued }, 1100, terms).register), rest, `issued ${issued}`)
  const zero = commit(c.reg, { kind: 'life', on: 'x', issued: 0 }, 1100, terms).register
  assert.deepEqual([zero.pairs['p+x'].woke, zero.pairs['p+x'].sign], [1100, 0])
})

test('pair register: the time a pair keeps of a sign of life is never more than one gap ahead of the clock — a document issued later than that wakes nothing and is not kept; one issued exactly a gap ahead is; and a counterpart whose clock was ahead and is set right is heard again once the clock here has passed the time kept', () => {
  const terms = { above: up, retention: RETENTION, gap: GAP }
  const c = upgraded('c')
  c.now = 1001; c.step({ kind: 'time' })
  const rest = JSON.stringify(commit(c.reg, { kind: 'time' }, 1100, terms).register)
  for (const issued of [1100 + GAP + 1, 1100 + 50 * GAP, Number.MAX_SAFE_INTEGER]) assert.equal(JSON.stringify(commit(c.reg, { kind: 'life', on: 'x', issued }, 1100, terms).register), rest, `issued ${issued}: no sign of life`)
  // the counterpart's clock is a gap ahead: its document wakes the pair, and its time is kept
  c.now = 1100; c.step({ kind: 'life', on: 'x', issued: 1100 + GAP })
  assert.deepEqual([c.reg.pairs['p+x'].woke, c.reg.pairs['p+x'].sign], [1100, 1100 + GAP])
  const { doc } = hand(c); c.step({ kind: 'failed', doc })
  // its clock is set right: what it issues now is not later than the time kept, until the clock here has passed it
  const at = (now) => commit(c.reg, { kind: 'life', on: 'x', issued: now }, now, terms).register
  for (const now of [1101, 1100 + GAP]) assert.deepEqual([at(now).rest.awake, at(now).pairs['p+x'].wakeAt], [[], null], `at ${now}: not yet`)
  assert.deepEqual([at(1100 + GAP + 1).rest.awake, at(1100 + GAP + 1).pairs['p+x'].sign], [['p+x'], 1100 + GAP + 1], 'one gap later: heard again')
})

// ── a departure (R15) ──────────────────────────────────────────────────

test('pair register: a departure is no event — the tuples of a relationship leave with everything that names them, and what stays is exactly what it was, also at the instant a term of another pair has run out: nothing is settled, nothing rests or wakes by it, no kept probe is read again', () => {
  // p+x taken on and handed over twice (one document failed, one under way); q stands alone and keeps a probe that names p
  const h = holder('a', up)
  for (const t of ['p', 'x', 'q', 'y']) h.step({ kind: 'opened', tuple: t, namedBy: [] })
  h.step({ kind: 'probe', on: 'x', names: ['p'] })
  h.step({ kind: 'probe', on: 'q', names: ['p'] })
  h.step({ kind: 'probe', on: 'y', names: ['q'] })
  assert.deepEqual(Object.keys(h.reg.facts.owed).sort(), ['p+q', 'p+x', 'q+y'])
  assert.ok(Object.values(h.reg.facts.candidates).some((cs) => cs.includes('p')), 'a tuple that stays was opened with p as a candidate')
  const d1 = hand(h, 'p+x'); h.step({ kind: 'failed', doc: d1.doc }); h.now += GAP
  const d2 = hand(h, 'p+x')
  const d3 = hand(h, 'q+y')
  // the term of q+y has run out, and the register has not been told the time
  h.now += RETENTION
  const was = restart(h.reg)
  const out = departed(h.reg, ['p'])
  assert.deepEqual(out.docs, [d1.doc, d2.doc].sort(), 'every document of the pairs that go, not only the one under way')
  const f = out.register.facts
  assert.deepEqual([f.tuples, Object.keys(f.owed), Object.keys(out.register.pairs), f.probes, f.candidates], [['q', 'x', 'y'], ['q+y'], ['q+y'], { q: [], x: [], y: ['q'] }, Object.fromEntries(Object.entries(was.facts.candidates).filter(([t]) => t !== 'p').map(([t, cs]) => [t, cs.filter((c) => c !== 'p')]))], 'the pairs with an end that left are gone; a kept probe stays, also where it names nothing now')
  assert.deepEqual([out.register.pairs['q+y'], out.register.rest], [was.pairs['q+y'], was.rest], 'the pair that stays: its record with its document under way, and it does not rest though its term has run out')
  assert.equal(d3.doc, out.register.pairs['q+y'].out.flight)
  // told the time afterwards, the register settles what stays as it would have without the departure
  const after = commit(out.register, { kind: 'time' }, h.now, h.terms), plain = commit(was, { kind: 'time' }, h.now, h.terms)
  assert.deepEqual([after.register.rest.lapsed, plain.register.rest.lapsed.filter((p) => p === 'q+y')], [['q+y'], ['q+y']])
  // nothing held, nothing done
  assert.equal(departed(out.register, ['p']).register, out.register)
  assert.equal(departed(out.register, ['nobody']).register, out.register)
})

test('pair register: a departure takes a pair that was united, acknowledged and ended, a pair two tuples carry, a chain and what rests — and a head whose only candidate left sends no probe again', () => {
  const closed = upgraded('a')
  theirs(closed)
  const d = hand(closed); closed.step({ kind: 'delivered', doc: d.doc })
  assert.equal(closed.reg.pairs['p+x'].closed.why, 'acknowledged')
  const gone = departed(closed.reg, ['p', 'x'])
  assert.deepEqual([gone.register.facts, gone.register.pairs, gone.register.rest, gone.docs], [{ ...noFacts(), candidates: {} }, {}, { dormant: [], lapsed: [], awake: [] }, [d.doc]])
  // a pair two holders took on for two tuples (a union of facts): both carriers go with it
  const two = { ...noRegister(), facts: { ...noFacts(), tuples: ['p', 'x'], candidates: { p: [], x: ['p'] }, owed: { 'p+x': ['p', 'x'] } }, pairs: {} }
  assert.deepEqual(departed(two, ['p']).register.facts.owed, {})
  // what rests
  const resting = upgraded('b')
  resting.now += RETENTION; resting.step({ kind: 'time' })
  assert.deepEqual(resting.reg.rest.dormant, ['p+x'])
  assert.deepEqual(departed(resting.reg, ['p', 'x']).register.rest, { dormant: [], lapsed: [], awake: [] })
  // a pair that lapsed (a hit only, its term run out) and was woken by a sign of life; a tuple whose keys are gone
  const { a: lapsed } = metTwice()
  lapsed.now += RETENTION; lapsed.step({ kind: 'time' })
  lapsed.now += GAP; lapsed.step({ kind: 'life', on: 'x' })
  assert.deepEqual([lapsed.reg.rest.lapsed, lapsed.reg.rest.awake], [['p+x'], ['p+x']])
  assert.deepEqual(departed(lapsed.reg, ['p', 'x']).register.rest, { dormant: [], lapsed: [], awake: [] })
  const keyless = upgraded('c', { gone: ['p'] })
  assert.deepEqual([keyless.reg.facts.gone, departed(keyless.reg, ['p', 'x']).register.facts.gone], [['p'], []])
  // the documents of two pairs that go, in one order whatever the order of the pairs
  const docs = { ...noRegister(), facts: { ...noFacts(), tuples: ['p', 'q', 'x'], owed: { 'p+q': ['q'], 'p+x': ['x'] } }, pairs: { 'p+q': { out: { docs: ['d-z'] } }, 'p+x': { out: { docs: ['d-a', 'd-m'] } } } }
  assert.deepEqual(departed(docs, ['p']).docs, ['d-a', 'd-m', 'd-z'])
  // the head x was opened with the candidate p, which left: no probe once more; with a candidate that stays, one
  const f = { ...noFacts(), tuples: ['p', 'x'], candidates: { p: [], x: ['p'] } }
  assert.deepEqual([reprobes(f, up), reprobes(withoutTuples(f, ['p']), up), reprobes({ ...f, tuples: ['x'] }, up)], [['x'], [], []])
})
