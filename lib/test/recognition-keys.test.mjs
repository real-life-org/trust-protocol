// Which keys recognition holds (trust/recognition-keys.ts, rule 6245 of the
// 0.32 inventory): properties over generated runs of one register, checked
// after every step, and the cases one by one.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { admitted, canVerify, groups, noFacts, pairOf, relationships, tuplesOf } from '../dist/trust/recognition.js'
import { carriedOver, commit, due, dutyOf, noRegister, plan } from '../dist/trust/pair-register.js'
import { holds, keysKept } from '../dist/trust/recognition-keys.js'

const R = 1000, GAP = 10
const up = (x, y) => x > y
const terms = { above: up, retention: R, gap: GAP }
const restart = (r) => JSON.parse(JSON.stringify(r))
const table = (reg) => Object.fromEntries(holds(reg, R).map((h) => [h.tuple, h.until]))

/** One register and the one way an event reaches it. */
function holder (start = noRegister()) {
  const h = {
    reg: start, now: 1,
    step (e) {
      const wants = plan(h.reg, e, h.now, terms)
      const out = commit(h.reg, e, h.now, terms, wants.map((w) => ({ ...w, artifact: `${w.pair}:${w.via}:${w.names}` })))
      assert.equal(out.ok, true)
      h.reg = restart(out.register)
      return out
    },
    at (n) { h.now = n; return h },
  }
  return h
}

/** The reasons a tuple is held for, written a second time and tuple by
 *  tuple: what `holds` says must be exactly what these say. */
function reasons (reg, x) {
  const f = reg.facts, keyed = (t) => f.tuples.includes(t) && !f.gone.includes(t)
  if (!keyed(x)) return []
  const out = []
  for (const y of f.tuples) if (y !== x && keyed(y) && !settled(f, x, y) && admitted(f, x, y)) out.push({ why: 'open', until: null })
  for (const p of Object.keys(f.chained)) {
    if (tuplesOf(p).includes(x) && tuplesOf(p).every(keyed) && !reg.pairs[p]) out.push({ why: 'owed', until: null })
  }
  for (const [p, rec] of Object.entries(reg.pairs)) {
    if (!tuplesOf(p).includes(x) || !tuplesOf(p).every(keyed)) continue
    if (rec.closed) out.push({ why: 'ended', until: (rec.answered !== null && rec.answered > rec.closed.at ? rec.answered : rec.closed.at) + R })
    else if (f.united.includes(p) || p in f.chained) out.push({ why: 'owed', until: null })
    else out.push({ why: 'hit', until: rec.since + R + R })
  }
  return out
}
/** Whether a path of proven pairs (united and acknowledged) joins the two. */
const settled = (f, x, y) => relationships(f.tuples, f.united.filter((p) => f.acknowledged.includes(p))).some((g) => g.includes(x) && g.includes(y))
const untilOf = (rs) => (rs.some((r) => r.until === null) ? null : Math.max(...rs.map((r) => r.until)))

/** What must hold of the keys held, on any register, at any time from `now` on. */
function check (reg, now, note) {
  const f = reg.facts, t = table(reg)
  // K5, K6: only held tuples with keys, each with a reason, and every tuple with a reason
  for (const x of f.tuples) {
    const rs = reasons(reg, x)
    assert.equal(x in t, rs.length > 0, `${note}: ${x} is held exactly where a reason stands`)
    if (rs.length) assert.equal(t[x], untilOf(rs), `${note}: ${x} until its last reason ends`)
  }
  for (const x of Object.keys(t)) assert.ok(f.tuples.includes(x) && !f.gone.includes(x), `${note}: ${x} is held and has its keys`)
  assert.deepEqual(holds(reg, R).map((h) => h.tuple), Object.keys(t).sort(), `${note}: by name, each once`)
  // K3: every admitted pair a counterpart's mapping can still be verified over, and that no proven path has
  // settled, keeps the keys of both for ever: in two relationships or in one, taken on or not, its own duty
  // ended or not. A pair that can be verified only because its mapping was taken on (a hit by a proven head,
  // R10) is not promised that: it is held by its duty alone, without end only while that is owed over a
  // united pair, and for a term once it ended, acknowledged before the counterpart answered included (#300)
  for (const x of f.tuples) {
    for (const y of f.tuples) {
      const p = pairOf(x, y)
      if (x >= y || !canVerify(f, p) || settled(f, x, y)) continue
      if (admitted(f, x, y)) assert.deepEqual([t[x], t[y]], [null, null], `${note}: over ${x} and ${y} a mapping can still be verified`)
      else if (reg.pairs[p].closed === null && f.united.includes(p)) assert.deepEqual([t[x], t[y]], [null, null], `${note}: the mapping over ${x} and ${y} is owed`)
      else for (const u of [x, y]) assert.ok(t[u] === null || t[u] >= (reg.pairs[p].closed ? Math.max(reg.pairs[p].closed.at, reg.pairs[p].answered ?? 0) + R : reg.pairs[p].since + 2 * R), `${note}: ${u} is held at least for the term of ${p}`)
    }
  }
  // the holder lets go of what is not held and says so (`gone`): after that nothing is due, at any time, over
  // a tuple it let go, a lapsed pair included, and no key it let go is asked for again
  {
    let freed = reg
    const free = f.tuples.filter((x) => !f.gone.includes(x) && !keysKept(reg, now, R).includes(x))
    for (const x of free) freed = commit(freed, { kind: 'gone', tuple: x }, now, terms).register
    for (const at of [now, now + GAP, now + R, now + 3 * R]) {
      for (const d of due(freed, at, terms)) for (const x of tuplesOf(d.pair)) assert.ok(!free.includes(x), `${note}: ${d.pair} is not due over ${x}, let go`)
    }
    assert.deepEqual(keysKept(freed, now, R), keysKept(reg, now, R), `${note}: letting go what is not held changes nothing of what is`)
  }
  let before = null
  for (const at of [now, now + 1, now + GAP, now + R - 1, now + R, now + 2 * R, now + 2 * R + 1, now + 50 * R]) {
    const kept = keysKept(reg, at, R)
    // K1: the clock alone changes nothing of it, told at any time
    const told = commit(reg, { kind: 'time' }, at, terms).register
    assert.deepEqual(table(told), t, `${note}: the same table with the time told at ${at}`)
    assert.deepEqual(keysKept(told, at, R), kept)
    // K4: without an event the keys held only get fewer
    if (before) for (const x of kept) assert.ok(before.includes(x), `${note}: ${x} is not held again at ${at}`)
    before = kept
    // K2: no key is let go that a mapping to be sent needs, or one that waits dormant for a sign of life. A
    // lapsed pair is the exception by design: it is sent while the keys are there, and keeps none
    for (const d of due(reg, at, terms)) {
      if (told.rest.lapsed.includes(d.pair)) continue
      for (const x of tuplesOf(d.pair)) assert.ok(kept.includes(x), `${note}: ${x} of ${d.pair}, due at ${at}, has its keys`)
    }
    for (const p of told.rest.dormant) {
      if (dutyOf(told, p) !== 'dormant' && !told.rest.awake.includes(p)) continue
      for (const x of tuplesOf(p)) if (!f.gone.includes(x)) assert.ok(kept.includes(x), `${note}: ${x} of the dormant ${p} has its keys at ${at}`)
    }
  }
}

const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

/** A run of one register under events in a generated order: tuples open, probes arrive and are dropped,
 *  mappings are verified and repeated, documents go out, arrive and fail, keys go, time passes. */
function walk (seed, steps) {
  const rand = rng(seed), pick = (xs) => xs[Math.floor(rand() * xs.length)]
  const names = ['p', 'q', 'r', 's', 't']
  // every third run starts from a chain of the earlier version (one of them with a key gone) and upgrades on the way
  const chain = { ...noFacts(), tuples: ['p', 'q', 'r'], candidates: { p: [], q: ['p'], r: ['q'] }, chained: { 'p+q': 'q', 'q+r': 'r' }, chainHeads: ['r'], gone: seed % 6 === 0 ? ['p'] : [] }
  const h = holder(seed % 3 === 0 ? carriedOver(chain) : noRegister())
  let docs = 0
  const seen = new Set()
  for (let i = 0; i < steps; i++) {
    h.now += pick([0, 1, GAP, GAP + 1, 300, R, R + 1, 2 * R, 3 * R])
    const f = h.reg.facts, held = f.tuples, k = rand()
    const some = () => pick(held.length ? held : names)
    let e
    if (k < 0.14) e = { kind: 'opened', tuple: pick(names), namedBy: Object.keys(f.probes).filter(() => rand() < 0.5) }
    else if (k < 0.30) { const on = some(); e = { kind: 'probe', on, names: held.filter((x) => x !== on && rand() < 0.6) } }
    else if (k < 0.34) e = { kind: 'forgotten', on: some() }
    else if (k < 0.52) { const arrival = some(), other = some(); e = { kind: 'mapping', other, arrival, revision: String(1 + Math.floor(rand() * 3)), body: 'b' } }
    else if (k < 0.68) { const ds = due(h.reg, h.now, terms); e = ds.length ? { kind: 'submit', pair: pick(ds).pair, doc: `d${++docs}` } : { kind: 'time' } }
    else if (k < 0.80) { const out = Object.values(h.reg.pairs).flatMap((r) => r.out.docs); e = out.length ? { kind: 'delivered', doc: pick(out) } : { kind: 'time' } }
    else if (k < 0.85) { const out = Object.values(h.reg.pairs).map((r) => r.out.flight).filter(Boolean); e = out.length ? { kind: 'failed', doc: pick(out) } : { kind: 'time' } }
    else if (k < 0.93) e = { kind: 'life', on: some() }
    else if (k < 0.96) e = { kind: 'gone', tuple: some() }
    else if (k < 0.98) e = { kind: 'unaccepted', tuple: some() }
    else e = { kind: 'time' }
    if (h.reg.old && i === 2) e = { kind: 'upgraded' }
    h.step(e)
    check(h.reg, h.now, `seed ${seed} step ${i} ${JSON.stringify(e)}`)
    for (const [p, rec] of Object.entries(h.reg.pairs)) seen.add((p in h.reg.facts.chained ? 'chained ' : '') + (rec.closed ? `ended:${rec.closed.why}` : dutyOf(h.reg, p)))
    if (h.reg.old) seen.add('before the upgrade')
    if (Object.keys(table(h.reg)).length < h.reg.facts.tuples.length - h.reg.facts.gone.length) seen.add('let go')
  }
  return seen
}

test('recognition keys: in generated runs every key held has its reason, the clock alone changes nothing, and none goes that a mapping to send or a dormant one needs', () => {
  const seen = new Set()
  for (let seed = 1; seed <= 60; seed++) for (const s of walk(seed, 60)) seen.add(s)
  // the runs reach what the properties are about
  for (const s of ['hit', 'sent', 'dormant', 'lapsed', 'ended:acknowledged', 'ended:key', 'ended:path', 'let go', 'before the upgrade', 'chained hit', 'chained dormant', 'chained ended:acknowledged', 'chained ended:key']) assert.ok(seen.has(s), `the runs reach ${s}`)
})

/** p held, then x opened while p was the head (p is a candidate of x). */
function metTwice () {
  const a = holder()
  a.step({ kind: 'opened', tuple: 'p', namedBy: [] })
  a.step({ kind: 'opened', tuple: 'x', namedBy: [] })
  return a
}
let n = 0
const hand = (h, pair) => { const doc = `k${++n}`; h.step({ kind: 'submit', pair, doc }); return doc }

test('recognition keys: two tuples, one a candidate of the other, keep their keys before any hit and without end', () => {
  const a = metTwice()
  assert.deepEqual(table(a.reg), { p: null, x: null })
  assert.deepEqual(keysKept(a.reg, 1e12, R), ['p', 'x'])
  // a tuple nothing names and that names nothing is not recognition's to hold
  const lone = holder()
  lone.step({ kind: 'opened', tuple: 'p', namedBy: [] })
  assert.deepEqual(holds(lone.reg, R), [])
})

test('recognition keys: a candidate replaced as head stays while a tuple of another relationship names it; a lapsed hit over it is sent on a sign of life; with the naming tuple gone it leaves a term later', () => {
  const a = metTwice()
  // the probe on x names p: a hit, its mapping taken on
  a.step({ kind: 'probe', on: 'x', names: ['p'] })
  assert.equal(dutyOf(a.reg, 'p+x'), 'hit')
  // y opens (its candidates the heads p and x) and is united with p: y leads, p is replaced
  a.step({ kind: 'opened', tuple: 'y', namedBy: [] })
  a.at(5).step({ kind: 'mapping', other: 'p', arrival: 'y', revision: '1', body: 'b' })
  assert.deepEqual(groups(a.reg.facts), [['p', 'y'], ['x']])
  a.step({ kind: 'delivered', doc: hand(a, 'p+y') })
  assert.deepEqual([a.reg.pairs['p+y'].closed, a.reg.pairs['p+y'].answered], [{ at: 5, why: 'acknowledged' }, 5])
  // the hit runs out, and long after it and after every term p is still held: x, apart, names it
  a.at(1 + 10 * R).step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'lapsed')
  assert.deepEqual(table(a.reg), { p: null, x: null, y: null })
  // so the sign of life finds the keys, and the lapsed mapping goes once more
  a.step({ kind: 'life', on: 'x' })
  assert.deepEqual(due(a.reg, a.now, terms).map((d) => d.pair), ['p+x'])
  hand(a, 'p+x')
  assert.deepEqual(keysKept(a.reg, a.now, R), ['p', 'x', 'y'])
  // the other way round: the keys of x go. A pair with a key gone holds nothing: what is left is the pair of
  // p and y, proven and ended long ago (recognition holds y no more; the holder keeps it as the head)
  const gone = a.at(20 * R).step({ kind: 'gone', tuple: 'x' }).register
  assert.deepEqual(gone.pairs['p+x'].closed, { at: 20 * R, why: 'key' })
  assert.deepEqual(table(gone), { p: 5 + R, y: 5 + R })
  assert.deepEqual(keysKept(gone, 20 * R, R), [])
})

test('recognition keys: a hit that a path of proven pairs settles has ended: its tuples stay one term from then', () => {
  const a = holder()
  a.step({ kind: 'opened', tuple: 'q', namedBy: [] })
  a.step({ kind: 'opened', tuple: 's', namedBy: [] })
  a.at(10).step({ kind: 'probe', on: 's', names: ['q'] })
  assert.equal(a.reg.pairs['q+s'].since, 10)
  // the two are apart and held without end
  assert.deepEqual(table(a.reg), { q: null, s: null })
  // a third tuple joins both by verified mappings: q and s are one relationship, the hit over them still open
  a.step({ kind: 'opened', tuple: 't', namedBy: [] })
  a.step({ kind: 'mapping', other: 'q', arrival: 't', revision: '1', body: 'b' })
  a.step({ kind: 'mapping', other: 's', arrival: 't', revision: '1', body: 'b' })
  assert.deepEqual(groups(a.reg.facts), [['q', 's', 't']])
  for (const p of ['q+t', 's+t']) a.step({ kind: 'delivered', doc: hand(a, p) })
  // q+s is settled by the path of the two proven pairs: ended, a term to go
  assert.deepEqual(a.reg.pairs['q+s'].closed?.why, 'path')
  assert.deepEqual(table(a.reg), { q: 10 + R, s: 10 + R, t: 10 + R })
})

test('recognition keys: a hit by a proven head alone holds for its term and one more, resting by then or not; no sign of life moves that, and once the holder let the keys go nothing is due over them (Astra 41)', () => {
  // p and x proven, x leading; z opens and names x alone. The keys of x go: p leads again
  const a = metTwice()
  a.at(2).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.step({ kind: 'delivered', doc: hand(a, 'p+x') })
  a.step({ kind: 'opened', tuple: 'z', namedBy: [] })
  assert.deepEqual(a.reg.facts.candidates.z, ['x'])
  a.at(1500).step({ kind: 'gone', tuple: 'x' })
  // the probe on z names p: no candidate of z, but the head now, proven with one (R10). A hit, taken on
  a.at(2000).step({ kind: 'probe', on: 'z', names: ['p'] })
  assert.deepEqual([dutyOf(a.reg, 'p+z'), admitted(a.reg.facts, 'p', 'z'), a.reg.pairs['p+z'].since], ['hit', false, 2000])
  // nothing else holds the two: the pair of p and x has a key gone
  assert.deepEqual(table(a.reg), { p: 2000 + 2 * R, z: 2000 + 2 * R })
  // the hit rests at the end of its term; a sign of life wakes it and it is sent, the keys still there
  a.at(2000 + R).step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+z'), 'lapsed')
  a.at(2000 + R + 500).step({ kind: 'life', on: 'z' })
  assert.deepEqual(keysKept(a.reg, a.now, R), ['p', 'z'])
  const doc = hand(a, 'p+z')
  assert.equal(a.reg.pairs['p+z'].out.flight, doc)
  a.step({ kind: 'failed', doc })
  // none of that moved the end
  assert.deepEqual(table(a.reg), { p: 2000 + 2 * R, z: 2000 + 2 * R })
  assert.deepEqual([keysKept(a.reg, 2000 + 2 * R - 1, R), keysKept(a.reg, 2000 + 2 * R, R)], [['p', 'z'], []])
  // a later sign of life would make the mapping due again: the register does not know the keys are let go
  // until the holder says so, in the commit that lets them go
  a.at(2000 + 2 * R).step({ kind: 'life', on: 'z' })
  assert.deepEqual(due(a.reg, a.now, terms).map((d) => d.pair), ['p+z'])
  const freed = commit(a.reg, { kind: 'gone', tuple: 'z' }, a.now, terms).register
  assert.deepEqual([due(freed, a.now, terms), freed.pairs['p+z'].closed, holds(freed, R)], [[], { at: a.now, why: 'key' }, []])
})

test('recognition keys: a hit by a proven head whose own mapping is acknowledged before the counterpart answers has ended: one term from then (#300)', () => {
  const a = metTwice()
  a.at(2).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.step({ kind: 'delivered', doc: hand(a, 'p+x') })
  a.step({ kind: 'opened', tuple: 'z', namedBy: [] })
  a.at(1500).step({ kind: 'gone', tuple: 'x' })
  a.at(2000).step({ kind: 'probe', on: 'z', names: ['p'] })
  const doc = a.at(2001) && hand(a, 'p+z')
  a.at(2002).step({ kind: 'delivered', doc })
  // acknowledged and not united: the duty has ended, the counterpart's mapping could still be verified
  assert.deepEqual([a.reg.pairs['p+z'].closed, a.reg.facts.united.includes('p+z'), canVerify(a.reg.facts, 'p+z')], [{ at: 2002, why: 'acknowledged' }, false, true])
  assert.deepEqual(table(a.reg), { p: 2002 + R, z: 2002 + R })
  check(a.reg, a.now, 'acknowledged first')
  // it arrives within the term: verified, acknowledged, and the keys stay a term from then
  assert.equal(a.at(2500).step({ kind: 'mapping', other: 'p', arrival: 'z', revision: '1', body: 'b' }).ack, true)
  assert.deepEqual(table(a.reg), { p: 2500 + R, z: 2500 + R })
  check(a.reg, a.now, 'then answered')
})

test('recognition keys: a hit by a proven head that the counterpart answers is owed like any united pair: held without end, whatever else of its tuples has ended', () => {
  const a = metTwice()
  a.at(2).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.step({ kind: 'delivered', doc: hand(a, 'p+x') })
  a.step({ kind: 'opened', tuple: 'z', namedBy: [] })
  a.at(1500).step({ kind: 'gone', tuple: 'x' })
  // o opens, names p and z, and is proven with p (p stays the head): that pair of p has ended, a term to go
  a.step({ kind: 'opened', tuple: 'o', namedBy: [] })
  a.at(1600).step({ kind: 'mapping', other: 'p', arrival: 'o', revision: '1', body: 'b' })
  a.step({ kind: 'delivered', doc: hand(a, 'o+p') })
  assert.equal(table(a.reg).p, 1600 + R)
  a.at(2000).step({ kind: 'probe', on: 'z', names: ['p'] })
  assert.equal(table(a.reg).p, 2000 + 2 * R)
  // the counterpart's mapping over p and z is verified (the hit was taken on, R6): united, the own not acknowledged
  assert.equal(a.at(2200).step({ kind: 'mapping', other: 'p', arrival: 'z', revision: '1', body: 'b' }).ack, true)
  assert.deepEqual([admitted(a.reg.facts, 'p', 'z'), a.reg.pairs['o+p'].closed?.why, a.reg.pairs['p+z'].closed, Object.keys(a.reg.pairs)], [false, 'acknowledged', null, ['p+x', 'o+p', 'p+z']])
  assert.equal(table(a.reg).p, null)
  // and so it stays, dormant
  a.at(2200 + 40 * R).step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+z'), 'dormant')
  assert.ok(keysKept(a.reg, a.now, R).includes('p'))
})

test('recognition keys: after the own mapping is acknowledged the keys stay one term, and a repeat of the counterpart\'s mapping verified within it moves that', () => {
  const a = metTwice()
  a.at(100).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  assert.deepEqual(table(a.reg), { p: null, x: null })
  a.at(200).step({ kind: 'delivered', doc: hand(a, 'p+x') })
  assert.deepEqual(table(a.reg), { p: 200 + R, x: 200 + R })
  // the counterpart did not get the acknowledgement and repeats: verified and acknowledged again
  assert.equal(a.at(900).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' }).ack, true)
  assert.deepEqual(table(a.reg), { p: 900 + R, x: 900 + R })
  assert.deepEqual([keysKept(a.reg, 900 + R - 1, R), keysKept(a.reg, 900 + R, R)], [['p', 'x'], []])
})

test('recognition keys: a dormant pair holds its keys for as long as it waits', () => {
  const a = metTwice()
  a.at(100).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.at(100 + 30 * R).step({ kind: 'time' })
  assert.equal(dutyOf(a.reg, 'p+x'), 'dormant')
  assert.deepEqual(keysKept(a.reg, 1e12, R), ['p', 'x'])
})

test('recognition keys: before the upgrade a chained pair with both keys holds them, one with a key gone holds nothing', () => {
  const facts = { ...noFacts(), tuples: ['p', 'x', 'y'], candidates: { p: [], x: [], y: [] }, chained: { [pairOf('p', 'x')]: 'x', [pairOf('x', 'y')]: 'y' }, chainHeads: ['y'], gone: ['y'] }
  const old = carriedOver(facts)
  assert.deepEqual(table(old), { p: null, x: null })
  const a = holder(old)
  a.step({ kind: 'upgraded' })
  assert.deepEqual([Object.keys(a.reg.pairs), table(a.reg)], [['p+x'], { p: null, x: null }])
  // taken on and acknowledged, the chained pair has ended like any other: one term to go
  a.at(50).step({ kind: 'delivered', doc: hand(a, 'p+x') })
  assert.deepEqual(table(a.reg), { p: 50 + R, x: 50 + R })
  // a chain whose one pair has a key gone: the other tuple is not held for it
  assert.deepEqual(table(carriedOver({ ...facts, tuples: ['x', 'y'], candidates: { x: [], y: [] }, chained: { 'x+y': 'y' } })), {})
})

test('recognition keys: a term that is no term, or a time that is no time, lets no key go', () => {
  const a = metTwice()
  a.at(100).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.at(200).step({ kind: 'delivered', doc: hand(a, 'p+x') })
  a.step({ kind: 'opened', tuple: 'z', namedBy: [] })
  a.step({ kind: 'gone', tuple: 'z' })
  for (const bad of [0, -1, NaN, Infinity, undefined, '1000']) {
    assert.deepEqual(holds(a.reg, bad), [{ tuple: 'p', until: null }, { tuple: 'x', until: null }], `retention ${bad}`)
  }
  for (const bad of [NaN, undefined]) assert.deepEqual(keysKept(a.reg, bad, R), ['p', 'x'])
  assert.deepEqual(keysKept(a.reg, Infinity, R), [])
})

test('recognition keys: two tuples of one relationship that no proven path joins stay held: a mapping over them is still verified (Astra 41)', () => {
  // p, x and y open before anything is united: x names p, y names p and x
  const a = metTwice()
  a.step({ kind: 'opened', tuple: 'y', namedBy: [] })
  // p and x proven; x and y verified, the own mapping over them not acknowledged
  a.at(2).step({ kind: 'mapping', other: 'p', arrival: 'x', revision: '1', body: 'b' })
  a.step({ kind: 'delivered', doc: hand(a, 'p+x') })
  a.at(3).step({ kind: 'mapping', other: 'x', arrival: 'y', revision: '1', body: 'b' })
  assert.deepEqual([groups(a.reg.facts), Object.keys(a.reg.pairs)], [[['p', 'x', 'y']], ['p+x', 'x+y']])
  // long after every term: p and y are one relationship, no pair of them was taken on, and p is still held
  assert.deepEqual(table(a.reg), { p: null, x: null, y: null })
  assert.equal(canVerify(a.reg.facts, 'p+y'), true)
  const out = a.at(30 * R).step({ kind: 'mapping', other: 'p', arrival: 'y', revision: '1', body: 'b' })
  assert.deepEqual([out.ack, a.reg.facts.united.includes('p+y')], [true, true])
  // once the path is proven (x and y acknowledged; long dormant, a sign of life sends it), p is held for
  // its ended pairs alone
  a.step({ kind: 'life', on: 'y' })
  a.step({ kind: 'delivered', doc: hand(a, 'x+y') })
  assert.deepEqual([a.reg.pairs['p+y'].closed, table(a.reg)], [{ at: 30 * R, why: 'path' }, { p: 31 * R, x: 31 * R, y: 31 * R }])
})
