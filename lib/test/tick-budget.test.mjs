#!/usr/bin/env node
// tick within what one commit carries (tick-room.ts, engine.ts #tickDef). Over a store with a bound on a commit one
// tick lets go what its room takes, commits that, and is due again at once while something over is left. Held here
// against the undivided tick, the same code without a bound: the ticks of a small budget, one after another at the
// same time, end in the same state, whatever the budget; every state between them holds every invariant, keeps no
// act without its documents, and takes a resume, a document, an acknowledgement, an act or a restart as the state
// before or after the whole tick does. A piece that is larger than a commit carries is set aside, and the tick goes
// on without it. Over the store of one value, which has no bound, one tick is one commit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { ASIDE_AGAIN, ResumeRoom, budgetOf, pieceKey } from '../dist/resume-room.js'
import { ATTEMPTS_MAX } from '../dist/rows-write.js'
import { expiry, goes, leaving, without } from '../dist/tick-room.js'
import { createHolderOn } from '../dist/holder-api.js'
import { oneValue } from '../dist/engine-persistence.js'
import { InMemoryStore } from '../dist/testing.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { HUB, fixedEntropy, tapped } from './delta-stock.mjs'
import { inlined } from './views-form.mjs'
import { jcs } from '../dist/core.js'
import { viewDigest } from '../dist/trust/star.js'
import { messageModule } from '../dist/message/holder.js'
import { besideRows, canonical, differs, draws, grown, hubKeys } from './resume-budget-fixture.mjs'
import { ALL, DAY, KINDS, LATE, T0, aged, app, bare, blinded, checked, contactOf, goneKeys, holder, met, piecesOf, ready, relOf, run, sent, starless } from './tick-budget-fixture.mjs'

const T = { timeout: 300_000 }
const ONE = { bytes: 1, rows: 1 }
const MIB = 1024 * 1024
/** what one commit of the record stores in use carries, and of the smaller one some tests take */
const STORE = { bytes: 32 * MIB, rows: 4096 }, SMALL = { bytes: 400_000, rows: 2000 }
const rows = (n) => ({ bytes: Infinity, rows: n })

/** what holds of every run: at most `most` rounds, each with progress, and every state between them whole */
function rounds (what, res, most) {
  assert.ok(res.rounds.length <= most, `${what}: ${res.rounds.length} rounds, at most ${most}`)
  res.rounds.forEach((r, i) => {
    assert.deepEqual(r.wrong.slice(0, 2), [], `${what}: the state after round ${i + 1}`)
    if (res.rounds.length > 1) assert.equal(r.changed, true, `${what}: round ${i + 1} of ${res.rounds.length} made progress`)
  })
}
const same = (what, a, b) => assert.equal(differs(a, b), null, `${what}: the state at the end`)
const oversized = (r) => r.events.filter((e) => e.type === 'work.oversized').map((e) => [e.work, e.ref, e.contactId])

test('each ready mark of a tuple that is gone is a piece and a row of its own: as many go as the room takes, and one that stands set aside keeps no other', async () => {
  const s = await aged({}, { contacts: 2 }), here = Object.values(s.relationships).map((r) => r.tuples[0].ownPairLabel)
  s.messages.ready = [...here, 'pair/a', 'pair/b', 'pair/c'].sort()
  const retain = (room) => messageModule().retain(s, LATE, room), left = (r) => r.messages.ready.filter((l) => !here.includes(l))
  assert.equal(here.every((l) => retain(undefined).messages.ready.includes(l)), true)
  assert.deepEqual(left(retain(undefined)), [])
  const two = new ResumeRoom(rows(2), rows(100), s, LATE)
  assert.deepEqual(left(retain(two)), ['pair/c'])
  assert.deepEqual([[...two.taken.values()].map((a) => a.piece.ref), two.rows, two.left], [['ready:pair/a', 'ready:pair/b'], 2, true])
  const a = two.taken.values().next().value
  assert.deepEqual(left(retain(new ResumeRoom(rows(100), rows(100), s, LATE, new Map([[pieceKey(a.piece), a]])))), ['pair/a'])
})

test('a contact of three tuples removed: its ready marks go in the order of their labels; where the room ends after a part of them the next tick takes the rest, and the end is that of one tick', T, async () => {
  const m = await met(3), H = await holder(m.state, 'removed', { budget: ALL, keys: m.keys, modules: m.modules })
  const [c] = Object.values(m.state.contacts), labels = Object.values(m.state.relationships).flatMap((r) => r.tuples.map((q) => q.ownPairLabel)).sort()
  assert.deepEqual([Object.keys(m.state.contacts).length, labels.length, m.state.messages.ready], [1, 3, labels])
  const gone = await H.h.depart(c.id, { when: m.at + 1000, actId: 'gone' })
  assert.equal(gone.ok, true, JSON.stringify(gone).slice(0, 300))
  const s = await H.read(), when = m.at + 2000
  assert.deepEqual(s.messages.ready, labels, 'the removal leaves them to the tick')
  const under = (budget) => holder(s, 'removed-tick', { budget, keys: m.keys, modules: m.modules })
  const whole = await run(await under(ALL), when)
  assert.deepEqual([whole.rounds.length, whole.state.messages.ready], [1, []])
  for (const [budget, want] of [[ONE, [2, 1, 0]], [rows(2), [1, 0]]]) {
    const left = [], res = await run(await under(budget), when, { between: async (H) => { left.push((await H.read()).messages.ready) } })
    rounds('removed', res, 5)
    // (the views nobody names any more go after them)
    assert.deepEqual([...left, res.state.messages.ready].filter((x, i, all) => i === 0 || x.length !== all[i - 1].length), want.map((n) => (n ? labels.slice(-n) : [])))
    same('removed', whole.bare, res.bare)
  }
})

test('an entry leaves with what goes beside it or not at all; without a room everything over leaves; where nothing does, the map is the object it was', () => {
  const map = JSON.parse('{"a":1,"b":2,"__proto__":3,"c":4}'), went = []
  const some = (room) => leaving(map, ['duties'], 'effect', (x) => x > 1, room, (x) => ({ rows: [[['outbox', String(x)], x, undefined]], gone: () => { went.push(x) } }))
  assert.deepEqual([Object.entries(some(undefined)), went.splice(0)], [[['a', 1]], [2, 3, 4]])
  const room = new ResumeRoom(rows(4), undefined, {}, 0)
  assert.deepEqual([Object.entries(some(room)), went.splice(0), room.rows, room.left], [[['a', 1], ['c', 4]], [2, 3], 4, true], 'a key such as __proto__ is an entry like any other')
  assert.equal(leaving(map, ['duties'], 'effect', () => false, undefined), map)
  assert.equal(leaving(map, ['duties'], 'effect', () => true, room), map, 'the room is full')
  // a message record is a row of an inner map, a ready mark one of a list; a list that is another object and holds the same is no row
  const before = { messages: { ready: ['p', 'q'], blocked: ['r'], records: { p: { m: 1, n: 2 }, q: { m: 1 } } } }, after = { messages: { ready: ['p', 'r'], blocked: ['r'], records: { p: { n: 2 }, r: { m: 5 } } } }
  assert.deepEqual(room.changed(before, after).map(([p]) => p.join('.')).sort(), ['messages.ready.q', 'messages.ready.r', 'messages.records.p.m', 'messages.records.q.m', 'messages.records.r.m'])
})

test('each kind of thing a tick lets go, alone, with room for one piece: every piece goes, one a tick; each tick but the last is due at once, the last is not; and the end is that of the undivided tick', T, async () => {
  const N = 4
  for (const kind of Object.keys(KINDS)) {
    const s = await aged({ [kind]: N })
    const whole = await run(await holder(s, 'whole', { budget: ALL }), LATE)
    assert.equal(whole.rounds.length, 1, kind)
    assert.equal(whole.rounds[0].changed, true, `${kind}: something was over`)
    const res = await run(await holder(s, 'parts', { budget: ONE }), LATE)
    rounds(kind, res, Infinity)
    assert.equal(res.rounds.length, piecesOf({ [kind]: N }), `${kind}: a round for each piece`)
    same(kind, whole.bare, res.bare)
    assert.deepEqual([res.events, res.nextDueAt], [whole.events, whole.nextDueAt], kind)
  }
})

test('tick in rounds: over generated stocks and budgets from one piece to everything, the ticks one after another do what the undivided one does — bounded rounds, progress in each, a whole state after each, the same end', T, async (t) => {
  let runs = 0, most = 0
  for (let seed = 1; seed <= 12; seed++) {
    const d = draws(seed), counts = {}
    for (const k of Object.keys(KINDS)) counts[k] = d(3) === 0 ? 0 : d(seed % 4 === 0 ? 30 : 7)
    const s = await aged(counts), pieces = piecesOf(counts)
    // a time at which some of it is over, and one at which all of it is
    for (const when of seed % 3 === 0 ? [T0 + 91 * DAY - 1, LATE] : [LATE]) {
      const whole = await run(await holder(s, 'whole', { budget: ALL }), when)
      rounds(`seed ${seed}, whole`, whole, 1)
      const budgets = [rows(2 + d(20)), rows(40 + d(60)), { bytes: 2000 + d(20_000), rows: Infinity }]
      if (pieces < 70) budgets.push(ONE)
      for (const budget of budgets) {
        const what = `seed ${seed}, ${pieces} pieces, budget ${budget.bytes} bytes, ${budget.rows} rows`
        const res = await run(await holder(s, 'parts', { budget }), when)
        rounds(what, res, Math.max(1, pieces))
        same(what, whole.bare, res.bare)
        assert.deepEqual([res.events, res.nextDueAt], [whole.events, whole.nextDueAt], what)
        runs++; most = Math.max(most, res.rounds.length)
      }
    }
  }
  t.diagnostic(`${runs} divided runs, at most ${most} rounds`)
})

test('the keys recognition lets go: two holders met three times and were united; tick by tick a key leaves with its tombstone, with the tuple counted as gone in the register and with the probe it kept, never without', T, async () => {
  const { state, keys, modules, at } = await met(3), when = at + 300 * DAY
  const whole = await run(await holder(state, 'whole', { budget: ALL, keys, modules }), when)
  assert.deepEqual([goneKeys(state), goneKeys(whole.state), whole.state.recognition.register.facts.gone.length], [0, 2, 2])
  const res = await run(await holder(state, 'parts', { budget: ONE, keys, modules }), when)
  rounds('united', res, 200)
  same('united', whole.bare, res.bare)
  // with the probes still kept when their keys go: they leave by the key
  const s = structuredClone(state)
  const kept = (st) => Object.values(st.relationships).flatMap((r) => r.tuples).filter((t) => t.probeIn.kept)
  for (const t of kept(s)) t.probeIn.kept.at = when
  assert.ok(kept(s).some((t) => t.deactivated))
  const a = await run(await holder(checked(s), 'whole', { budget: ALL, keys, modules }), when), b = await run(await holder(checked(s), 'parts', { budget: ONE, keys, modules }), when)
  rounds('probes by the key', b, 200)
  same('probes by the key', a.bare, b.bare)
  assert.equal(kept(b.state).some((t) => t.deactivated), false)
})

test('a document the register has under way ends with its item: the pair is free in the round in which the outbox lets the document go', T, async () => {
  const { state, keys, modules, at } = await met(2, { keep: (o) => !o.type.includes('delivery-ack'), tag: 0xa7 })
  const flights = (s) => Object.values(s.recognition.register.pairs).filter((p) => p.out.flight !== null).length
  assert.equal(flights(state), 1)
  const H0 = await holder(state, 'sent', { keys, modules })
  for (const [digest, it] of Object.entries(state.outbox)) if (!['delivered', 'failed'].includes(it.history.at(-1).status)) await H0.h.report({ digest, status: 'delivered', late: false }, at)
  const s = await H0.read(), when = at + 91 * DAY
  assert.equal(flights(s), 1, 'a report ends nothing')
  const whole = await run(await holder(s, 'whole', { budget: ALL, keys, modules }), when), res = await run(await holder(s, 'parts', { budget: ONE, keys, modules }), when)
  assert.equal(flights(whole.state), 0)
  rounds('flight', res, 100)
  assert.ok(res.rounds.length > 3)
  same('flight', whole.bare, res.bare)
  // a mapping to hand over and no duty for it, as an earlier version left it: the duty is set where the mapping is
  // still to be handed over once all that is over is gone, and not where only a probe that is over asked for it
  for (const stays of [true, false]) {
    const b = structuredClone(s)
    for (const p of Object.values(b.recognition.register.pairs)) p.out.flight = null
    if (stays) for (const r of Object.values(b.relationships)) for (const t of r.tuples) if (t.probeIn.kept) t.probeIn.kept.at = when
    delete b.duties.recognition
    const [one, parts] = await Promise.all([ALL, ONE].map(async (budget) => run(await holder(checked(b), 'duty', { budget, keys, modules }), when)))
    rounds('duty', parts, 100)
    assert.deepEqual([one.rounds.length, parts.rounds.length > 3, Object.hasOwn(one.state.duties, 'recognition')], [1, true, stays])
    same('duty', one.bare, parts.bare)
  }
})

/** The stock of the tests that follow: real messages and stars, half of what is noted of them over at another time,
 *  and beside them something of other kinds; with the state after each round of a tick with room for one piece. */
let between
const cut = () => (between ??= (async () => {
  const S = await sent(6), s = structuredClone(S.state)
  for (const [k, n] of Object.entries({ effect: 2, prompt: 2, probe: 6, message: 3, key: 2 })) for (let i = 0; i < n; i++) KINDS[k].put(s, i)
  // over an hour after the others
  s.effects.uEiSoon = { ack: null, expiresAt: LATE + 3_600_000 }
  const start = checked(s), states = [start]
  const res = await run(await holder(start, 'cut', { budget: ONE }), LATE, { between: async (H) => { states.push(await H.read()) } })
  rounds('the stock', res, 60)
  return { S, start, states, end: res.state }
})())
/** (a departure appends the key it lets go to the tombstones, wherever they stand: an order that says nothing) */
const sorted = (text) => { const s = JSON.parse(text); s.addresses.tombstones.sort(); return JSON.stringify(s) }
/**
 * `op` between any two rounds, against the undivided tick after it and before it. Every run starts from the state
 * after a round, as a restart finds it. Returns for each round whether the end was that of `op` before the tick (b),
 * after it (a) or both (=).
 */
async function against (what, op, { when = LATE } = {}) {
  const { start, states } = await cut()
  const whole = async (steps) => { const H = await holder(start, 'op', { budget: ALL }); let r; for (const f of steps) r = await f(H) ?? r; return { r, end: sorted(bare(await H.read())) } }
  const tick = async (H) => { await H.h.tick(when) }
  const b = await whole([op, tick]), a = await whole([tick, op, tick])
  let line = ''
  for (let k = 1; k < states.length; k++) {
    const H = await holder(states[k], 'op', { budget: rows(4) })
    await op(H)
    const res = await run(H, when)
    res.rounds.forEach((r) => assert.deepEqual(r.wrong, [], `${what} after round ${k}`))
    const end = sorted(res.bare), is = [end === b.end, end === a.end]
    assert.ok(is[0] || is[1], `${what} after round ${k}: neither before the tick (${differs(b.end, end)}) nor after it (${differs(a.end, end)})`)
    line += is[0] && is[1] ? '=' : is[0] ? 'b' : 'a'
  }
  return line
}
const took = (r) => { assert.ok(r.ok === true || r.disposition === 'unique', JSON.stringify(r).slice(0, 200)) }

test('an act repeated between two rounds: while its journal entry stands the repeat gets its documents, all of them, and does nothing; once the entry left the documents it alone named are gone with it, and the act is a new one — as before and after the undivided tick', T, async () => {
  const { S, states } = await cut()
  for (const i of [0, 1]) {
    assert.match(await against(`said ${i}`, async (H) => { took(await S.said(H, i, LATE)) }), /^b+a+$/)
    // act 0 names its document and that of act 1, act 1 its own
    for (const s of states) {
      const mine = i === 0 ? [S.docs[0], S.docs[1]] : [S.docs[1]]
      if (Object.hasOwn(s.acts, 'said/' + i)) for (const d of mine) assert.ok(Object.hasOwn(s.outbox, d), 'the document of an act that is kept')
      const H = await holder(s, 'again', { budget: ONE }), n = Object.keys(s.acts).length
      const r = await S.said(H, i, LATE)
      took(r)
      assert.equal(Object.keys((await H.read()).acts).length - n, Object.hasOwn(s.acts, 'said/' + i) ? 0 : 1)
    }
  }
  assert.ok(states.some((s) => !Object.hasOwn(s.acts, 'said/0') && Object.hasOwn(s.acts, 'said/1') && Object.hasOwn(s.outbox, S.docs[1])), 'a document two acts name stands until the second of them left')
})

test('the other order, an item before its act, is what the cut must not make: a repeat of that act throws', T, async () => {
  const { S, start } = await cut(), s = structuredClone(start)
  delete s.outbox[S.docs[0]]
  const H = await holder(s, 'reverse', {})
  await assert.rejects(S.said(H, 0, LATE), /journaled outbound .* is missing from the outbox/)
})

test('an acknowledgement received between two rounds for a message that is half expired: taken while its document stands, refused as unknown once it left', T, async () => {
  const { S } = await cut()
  for (const i of [0, 3]) assert.match(await against(`ack ${i}`, async (H) => { await H.h.receive(S.acks[i], LATE) }), /^b+a+$/)
})

test('between two rounds a message received, one sent, a contact removed: the end is that of the undivided tick with the same before or after it', T, async () => {
  const { S } = await cut(), news = await S.news(1, LATE)
  assert.match(await against('a message received', async (H) => { took(await H.h.receive(news, LATE)) }), /^=+$/)
  assert.match(await against('a message sent', async (H) => { took(await H.h.sendMessage(contactOf(2), 'new', { when: LATE, actId: 'new' })) }), /^=+$/)
  assert.match(await against('a contact removed', async (H) => { took(await H.h.depart(contactOf(4), { when: LATE, actId: 'gone' })) }), /^b*=*a*$/)
})

test('a resume between two rounds sends again to those whose star is given up by then, the resume after the last round to the others: together each document once, and the end of the undivided tick with a resume before and after it', T, async () => {
  const { start, states } = await cut()
  const after = async (H, first, tick) => {
    const out = [...first ? (await H.h.resume(LATE)).outbound : []]
    await tick(H)
    out.push(...(await H.h.resume(LATE)).outbound)
    const { commitSeq: _, ...state } = JSON.parse(JSON.stringify(await H.read(), (k, v) => (k === 'commitSeq' || k === 'eventId' ? undefined : v)))
    return canonical(start, { out, state, events: [], nextDueAt: undefined })
  }
  const a = await after(await holder(start, 'whole', { budget: ALL }), true, (H) => H.h.tick(LATE))
  const sizes = new Set()
  for (let k = 1; k < states.length; k++) {
    const H = await holder(states[k], 'parts', { budget: rows(4) })
    const b = await after(H, true, async (H) => { const res = await run(H, LATE); res.rounds.forEach((r) => assert.deepEqual(r.wrong, [])) })
    assert.equal(differs(a.state, b.state), null, `after round ${k}`)
    const n = (x) => JSON.stringify(Object.values(x.issued).flat().sort())
    assert.equal(n(b), n(a), `after round ${k}: what was sent`)
    sizes.add(Object.values((await holder(states[k], 'x', {}).then((H) => H.h.resume(LATE))).outbound).length)
  }
  assert.ok(sizes.size > 2, 'the resume between found none, some and all of them given up')
})

test('a restart between any two rounds, a tick at a later time, one at an earlier time: the end is that of one tick at the latest of the times', T, async () => {
  const { start, states } = await cut()
  const at = async (when) => (await run(await holder(start, 'whole', { budget: ALL }), when)).bare
  const one = await at(LATE), later = await at(LATE + DAY)
  assert.notEqual(one, later)
  const H = await holder(start, 'restart', { budget: rows(3) })
  same('a restart after every round', one, (await run(H, LATE, { between: (H) => H.reopen() })).bare)
  for (let k = 1; k < states.length; k += 3) {
    const L = await holder(states[k], 'later', { budget: rows(3) })
    same(`later after round ${k}`, later, (await run(L, LATE + DAY)).bare)
    // a clock set back: the time is that of the last commit, and "at once" is said in the caller's time
    const E = await holder(states[k], 'earlier', { budget: ONE }), early = LATE - 100 * DAY
    const res = await run(E, early)
    same(`earlier after round ${k}`, one, res.bare)
    assert.equal(res.rounds.length, states.length - k, 'one that names the caller\'s time while something is left')
    assert.notEqual(res.nextDueAt, early)
  }
})

test('a room the last piece fills exactly leaves nothing: that tick is not due, and one more commits nothing', T, async () => {
  const s = await aged({ effect: 6 })
  for (const [n, k] of [[6, 1], [3, 2], [2, 3], [5, 2]]) {
    const H = await holder(s, 'exact', { budget: rows(n) }), res = await run(H, LATE), seq = res.state.commitSeq
    assert.equal(res.rounds.length, k, `${n} rows`)
    assert.notEqual((await H.h.tick(LATE)).nextDueAt, LATE)
    assert.equal((await H.read()).commitSeq, seq)
  }
})

test('what follows from a piece counts in the round it is made in: a prompt and its offer fill a room of two rows, and the key waits', T, async () => {
  const s = await aged({ prompt: 1, key: 1 })
  for (const [n, k] of [[2, 2], [3, 1]]) assert.equal((await run(await holder(s, 'follows', { budget: rows(n) }), LATE)).rounds.length, k, `${n} rows`)
})

/** Three rows a commit: one piece of one row, beside the number of the commit and its time (a row where it is another
 *  one than that of the commit before). */
const NARROW = { bytes: SMALL.bytes, rows: 3 }
/** what a store of such commits is asked: `state` ticked with each piece in a round of its own, without a word of one
 *  that no commit carries, and the end that of the undivided tick */
async function narrow (what, state, when, opts, left, bound = NARROW) {
  const commits = [], refused = [], whole = await run(await holder(state, 'whole', { budget: ALL, ...opts }), when)
  const res = await run(await holder(state, 'narrow', { bound: { says: bound, commits, refused }, ...opts }), when)
  rounds(what, res, left)
  assert.deepEqual([oversized(res), res.rounds.length, res.nextDueAt], [[], left, whole.nextDueAt], what)
  assert.ok(commits.every((c) => c.rows <= bound.rows), what)
  same(what, whole.bare, res.bare)
  return { refused, state: res.state }
}

test('what a hook repairs whatever else goes is a piece of its own: a missing duty of recognition and something over that has nothing to do with it fill a commit each, and neither is said to be larger than a commit', T, async () => {
  const { state, keys, modules, at } = await met(2, { keep: (o) => !o.type.includes('delivery-ack'), tag: 0xa7 })
  const H0 = await holder(state, 'sent', { keys, modules })
  for (const [digest, it] of Object.entries(state.outbox)) if (!['delivered', 'failed'].includes(it.history.at(-1).status)) await H0.h.report({ digest, status: 'delivered', late: false }, at)
  const s = structuredClone(await H0.read()), when = at + 91 * DAY
  for (const p of Object.values(s.recognition.register.pairs)) p.out.flight = null
  for (const r of Object.values(s.relationships)) for (const t of r.tuples) if (t.probeIn.kept) t.probeIn.kept.at = when
  const clean = structuredClone((await run(await holder(checked(s), 'clean', { budget: ALL, keys, modules }), when)).state)
  assert.ok(clean.duties.recognition)
  delete clean.duties.recognition
  const [digest, effect] = Object.entries(s.effects).find(([, x]) => x.expiresAt <= when)
  clean.effects[digest] = effect
  const { refused, state: end } = await narrow('duty', checked(clean), when, { keys, modules }, 2)
  assert.deepEqual([refused.length, Object.hasOwn(end.effects, digest), Object.hasOwn(end.duties, 'recognition')], [0, false, true])
})

test('an offer whose prompt a resume let go before is a piece of its own; one whose prompt goes in the same tick goes in its commit', T, async () => {
  const s = await aged({ effect: 2, prompt: 2 })
  for (const p of Object.keys(s.prompts)) delete s.prompts[p]
  await narrow('offers', checked(s), LATE, {}, 4)
  // both beside each other: the one with its prompt takes a commit of five rows (the marker of the prompts, of which
  // none is left, is the fifth), the other one of its own
  const both = await aged({ prompt: 2 })
  delete both.prompts['offer/0']
  const { state } = await narrow('both', checked(both), LATE, {}, 2, { ...NARROW, rows: 5 })
  assert.deepEqual([Object.keys(state.prompts), Object.keys(state.encounter.offers)], [[], []])
})

test('a probe in a relationship that a counterpart let grow to what one commit carries is set aside: everything else goes, the host is told once, no tick is due at once for it; it goes when the row is small again', T, async () => {
  const s = await aged({ probe: 6, effect: 5, key: 3 }), bad = 3, commits = [], refused = []
  // the row is larger than what the store says, also without the probe (12 kB), and the store still takes it
  const H = await holder(s, 'grown', { bound: { says: { ...SMALL }, holds: { ...SMALL, bytes: SMALL.bytes + 40_000 }, commits, refused } })
  const row = await grown(H, bad, SMALL.bytes + 30_000, LATE - 45 * DAY)
  assert.ok(await row.size() > SMALL.bytes)
  refused.length = 0
  const label = (await H.read()).relationships[relOf(bad)].tuples[0].ownPairLabel
  const res = await run(H, LATE)
  rounds('the others', res, 4)
  assert.deepEqual(oversized(res), [['expiry', 'probe:' + label, contactOf(bad)]])
  assert.equal(refused.length, 0, 'found by the estimate')
  const kept = (st) => Object.values(st.relationships).filter((r) => r.tuples[0].probeIn.kept).map((r) => r.contactId)
  assert.deepEqual([kept(res.state), Object.keys(res.state.recognition.register.facts.probes), Object.keys(res.state.effects).filter((d) => s.effects[d]).length, res.state.addresses.tombstones.length], [[contactOf(bad)], [label], 0, 3], 'the probe stands with its names')
  // it is due in its own time, and nothing more is said of it before a fresh opening
  assert.equal(res.nextDueAt, LATE + ASIDE_AGAIN)
  // (tried once more at the same time, because the probes that went after it changed the register, which it rewrites too)
  for (const at of [LATE + 1, LATE + 2, LATE + 3]) {
    const again = await H.h.tick(at)
    assert.deepEqual([again.events, again.nextDueAt], [[], LATE + ASIDE_AGAIN])
  }
  const day = await H.h.tick(LATE + ASIDE_AGAIN)
  assert.deepEqual([oversized(day), day.nextDueAt], [[], LATE + 2 * ASIDE_AGAIN], 'tried, and set aside again')
  await H.reopen()
  assert.equal(oversized(await H.h.tick(LATE + 2 + ASIDE_AGAIN)).length, 1)
  const small = await row.replace()
  assert.equal(small.nextDueAt, (await H.read()).lastWhen, 'the commit that makes the row small names the time')
  const rest = await run(H, small.nextDueAt)
  assert.deepEqual([kept(rest.state), oversized(rest)], [[], []])
})

test('a retired key whose relationship no commit carries is set aside with the name of the contact, and is held past its time until a commit carries it', T, async () => {
  const { state, keys, modules, at } = await met(3), when = at + 300 * DAY
  const says = { bytes: 3000, rows: 2000 }
  const whole = await run(await holder(state, 'whole', { budget: ALL, keys, modules }), when)
  const contactAt = (k) => Object.values(state.relationships).find((r) => r.tuples.some((q) => q.rkid === k))?.contactId
  const gone = whole.state.addresses.tombstones.filter(contactAt)
  const H = await holder(state, 'heldkey', { keys, modules, bound: { says, holds: { bytes: 4e6, rows: 2000 } } })
  const res = await run(H, when), told = oversized(res).filter(([, ref]) => ref.startsWith('key:'))
  assert.equal(gone.length, 2)
  assert.deepEqual(told, gone.map((k) => ['expiry', 'key:' + k, contactAt(k)]))
  assert.deepEqual([gone.every((k) => Object.hasOwn(res.state.addresses.keys, k)), goneKeys(res.state), res.nextDueAt], [true, 0, when + ASIDE_AGAIN])
  Object.assign(says, { bytes: 4e6 })
  const rest = await run(H, when + ASIDE_AGAIN)
  assert.deepEqual([gone.some((k) => Object.hasOwn(rest.state.addresses.keys, k)), goneKeys(rest.state)], [false, 2])
})

test('while a piece stands aside, the earlier of its time and what the tick itself makes due is named', T, async () => {
  const s = await aged({ act: 1, item: 60, effect: 5 }), HOUR = 3_600_000
  s.acts['act/0'].outboundDigests.push(...Object.keys(s.outbox).filter((d) => !s.acts['act/0'].outboundDigests.includes(d)))
  // a module that makes a duty when the last effect is gone
  const later = (dueAt) => ({
    name: 'later', commands: {}, duties: { later: { v: 1, apply: () => 'not-due' } },
    retain: (state, _when, room) => {
      if (Object.keys(state.effects).length || state.duties.later) return state
      const duty = { id: 'later', kind: 'later', v: 1, dueAt }
      room?.count([[['duties', 'later'], undefined, duty]])
      return { ...state, duties: { ...state.duties, later: duty } }
    },
  })
  for (const [dueAt, named] of [[LATE + HOUR, LATE + HOUR], [LATE + 2 * ASIDE_AGAIN, LATE + ASIDE_AGAIN]]) {
    const H = await holder(checked(structuredClone(s)), 'earlier', { modules: [later(dueAt)], bound: { says: { bytes: 4e6, rows: 40 } } })
    const r = await H.h.tick(LATE), state = await H.read()
    assert.deepEqual([oversized({ events: r.events }), Object.keys(state.effects).length, state.duties.later?.dueAt], [[['expiry', 'act:act/0', undefined]], 0, dueAt])
    assert.equal(r.nextDueAt, named)
  }
})

test('the store refuses what the estimate let through: the tick is formed again with less, down to one piece, sets aside what is refused alone, and the next tick takes as much as before', T, async () => {
  const s = await aged({ probe: 6, effect: 8, act: 4 }), bad = 2, commits = [], refused = []
  const holds = { bytes: 60_000, rows: 12 }
  const H = await holder(s, 'lie', { bound: { says: { bytes: 600_000, rows: 80 }, holds, commits, refused } })
  await grown(H, bad, holds.bytes, LATE - 45 * DAY)
  Object.assign(holds, { bytes: 40_000 }); refused.length = 0
  const res = await run(H, LATE)
  rounds('refused', res, 6 + 8 + 4)
  assert.deepEqual(oversized(res).map((x) => x[2]), [contactOf(bad)])
  // each tick as a whole, then with less until it fits: a few turns; and the piece alone, once, and again after each
  // probe that changed the register, which it rewrites too
  assert.ok(refused.length >= 2 && refused.length <= 3 * res.rounds.length + 1 + 6, `${refused.length} refused in ${res.rounds.length} ticks`)
  assert.equal(Object.values(res.state.relationships).filter((r) => r.tuples[0].probeIn.kept).length, 1)
  assert.deepEqual([Object.keys(res.state.acts), Object.keys(res.state.outbox)], [[], []])
  const more = structuredClone(res.state)
  assert.ok(Object.keys(more.effects).length > 1, 'what came in with the star is over later')
  Object.assign(holds, { bytes: 600_000 })
  const end = Math.max(...Object.values(more.effects).map((e) => e.expiresAt))
  const later = await run(H, end)
  assert.deepEqual([later.rounds.length, Object.keys(later.state.effects).length], [1, 0])
  // a refusal that no smaller commit avoids stays one
  const none = await holder(s, 'none', { bound: { says: SMALL, holds: { bytes: 10, rows: 1 } } })
  await assert.rejects(none.h.tick(LATE), { code: 'store-capacity' })
  assert.equal(differs(bare(s), bare(await none.read())), null)
})

test('a hook that may ask for less: what it asked for waits, and nothing that comes later is begun before it', () => {
  const row = (k) => ['effects', k], state = { effects: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['e' + i, { i }])) }
  // rows e0 to e4 asked for, one by one; the last `n` unasked
  const run = (n) => {
    const room = new ResumeRoom(rows(10), { bytes: 1e6, rows: 20 }, state, 0), names = Object.keys(state.effects)
    const next = room.through(expiry('retain', 'm'), state, () => {
      const gone = names.slice(0, 5).filter((k) => goes(room, expiry('effect', k), [[row(k), state.effects[k], undefined]]))
      return { effects: without(state.effects, new Set([...gone, ...names.slice(40 - n)])) }
    })
    return [40 - Object.keys(next.effects).length, room.left, room.begin(expiry('key', 'later')), room.aside.map((a) => a.piece.ref)]
  }
  assert.deepEqual(run(3), [8, false, true, []], 'all of it')
  assert.deepEqual(run(18), [19, true, false, []], 'one of them beside it')
  assert.deepEqual(run(20), [20, true, false, []], 'none')
  assert.deepEqual(run(21), [0, false, true, ['retain:m']], 'no commit carries what it changes unasked')
  // one piece of `asked` rows and `n` unasked, which `follow` from it or go in any case: the room is far from full
  // when the piece waits, and still nothing later is begun; and where nothing goes without it, no round does more
  const large = (asked, n, follow) => {
    const room = new ResumeRoom(rows(10), { bytes: 1e6, rows: 20 }, state, 0), names = Object.keys(state.effects)
    const next = room.through(expiry('retain', 'm'), state, () => {
      const its = names.slice(0, asked), took = goes(room, expiry('effect', 'large'), its.map((k) => [row(k), state.effects[k], undefined]))
      const gone = [...took ? its : [], ...took || !follow ? names.slice(40 - n) : []]
      return gone.length ? { effects: without(state.effects, new Set(gone)) } : state
    })
    return [40 - Object.keys(next.effects).length, room.left, room.begin(expiry('key', 'later')), room.aside.map((a) => a.piece.ref)]
  }
  assert.deepEqual(large(20, 2, false), [2, true, false, []])
  assert.deepEqual(large(20, 2, true), [0, false, true, ['retain:m']])
})

test('a hook whose unasked change may not go leaves the room as it was, but for that piece; one that names all it changes is no piece', () => {
  const row = (k) => ['effects', k], state = { effects: Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['e' + i, { i }])) }
  const drop = (n) => ({ effects: without(state.effects, new Set(Object.keys(state.effects).slice(0, n))) })
  const piece = expiry('retain', 'm'), asked = expiry('effect', 'e0'), before = expiry('effect', 'x')
  // `n`: the rows the hook lets go, the first of them asked for; `first`: whether the room holds a piece before it
  const through = (n, first, known) => {
    const room = new ResumeRoom(rows(10), { bytes: 1e6, rows: 20 }, state, 0, known)
    if (first) assert.equal(room.take(before, [[row('x'), 1, undefined]]), true)
    const had = [room.rows, room.bytes], next = room.through(piece, state, () => { assert.equal(room.take(asked, [[row('e0'), state.effects.e0, undefined]]), true); return drop(n) })
    return { stands: next !== state, had, now: [room.rows, room.bytes], taken: [...room.taken.values()].map((a) => a.piece.ref), aside: room.aside.map((a) => [a.piece.ref, a.rows.length]), left: room.left, again: room.again, room }
  }
  const seen = (r) => [r.stands, r.taken, r.aside, r.left, r.again]
  assert.deepEqual(seen(through(1, true)), [true, ['effect:x', 'effect:e0'], [], false, undefined], 'all named')
  assert.deepEqual(seen(through(19, true)), [true, ['effect:x', 'effect:e0', 'retain:m'], [], false, undefined], 'it fits beside the others')
  assert.equal(through(19, true).room.rows, 20)
  const waits = through(20, true), over = through(30, true), alone = through(21, false)
  assert.deepEqual(seen(waits), [false, ['effect:x'], [], true, undefined], 'it waits for an empty room')
  assert.deepEqual(seen(over), [false, ['effect:x'], [['retain:m', 29]], false, ASIDE_AGAIN], 'no commit carries it')
  assert.deepEqual(seen(alone), [false, [], [['retain:m', 20]], false, ASIDE_AGAIN], 'none carries it beside what the hook asked for')
  for (const r of [waits, over, alone]) {
    assert.deepEqual(r.now, r.had)
    // what the hook had asked for is not counted any more: taken again, it counts
    assert.equal(r.room.take(asked, [[row('e0'), state.effects.e0, undefined]]), true)
    assert.equal(r.room.rows, r.had[0] + 1)
  }
  const known = new Map([['expiry\nretain:m', over.room.aside[0]]])
  assert.deepEqual(seen(through(2, true, known)), [false, ['effect:x'], [], false, ASIDE_AGAIN], 'it stands set aside')
})

/** a module whose hook lets the rates of every relationship `noise/…` go and asks the room for nothing; `asks`:
 *  except for the first `asks`, for each of which it does */
const noises = (s) => Object.keys(s.messages.rates).filter((r) => r.startsWith('noise/'))
const noise = (s) => noises(s).length
const noisy = (asks = 0) => ({
  name: 'noisy',
  commands: {},
  retain: (state, _when, room) => {
    const gone = noises(state).filter((r, i) => i >= asks || room === undefined || goes(room, expiry('item', r), [[['messages', 'rates', r], state.messages.rates[r], undefined]]))
    return gone.length === 0 ? state : { ...state, messages: { ...state.messages, rates: without(state.messages.rates, new Set(gone)) } }
  },
})
async function withNoise (n, counts) {
  const s = await aged(counts)
  for (let i = 0; i < n; i++) s.messages.rates['noise/' + i] = { invites: [], messages: [T0] }
  return checked(s)
}

test('a module hook that asks the room for nothing is one piece: it waits for a round that has room for it, and goes whole', T, async () => {
  const s = await withNoise(30, { effect: 20, prompt: 3, key: 4 }), modules = [noisy()]
  const whole = await run(await holder(s, 'whole', { budget: ALL, modules }), LATE)
  assert.equal(noise(whole.state), 0)
  for (const [says, budget] of [[{ bytes: 400_000, rows: 40 }, 10], [{ bytes: 400_000, rows: 31 }, 7]]) {
    const seen = [], commits = [], refused = []
    const res = await run(await holder(s, 'waits', { modules, bound: { says, holds: { ...says, rows: says.rows + 4 }, commits, refused } }), LATE, { between: async (H) => { seen.push(noise(await H.read())) } })
    rounds('the hook', res, 12)
    same('the hook', whole.bare, res.bare)
    assert.deepEqual([[...new Set(seen)].filter((n) => n !== 0 && n !== 30), seen[0], refused.length, oversized(res)], [[], 30, 0, []], `${budget} rows a round: whole or not at all`)
  }
})

test('a module hook that asks for nothing and that no commit carries is set aside under the name of its module, alone: everything else goes, nothing else is blamed, and it goes once a commit carries it', T, async () => {
  for (const asks of [0, 5]) {
    const s = await withNoise(300, { effect: 60, act: 4, prompt: 3, key: 4 }), modules = [noisy(asks)], refused = [], commits = []
    const H = await holder(s, 'greedy', { modules, bound: { says: { bytes: 4e6, rows: 200 }, refused, commits } })
    const res = await run(H, LATE)
    rounds(`asks ${asks}`, res, 6)
    assert.deepEqual([oversized(res), refused.length], [[['expiry', 'retain:noisy', undefined]], 0])
    assert.deepEqual([noise(res.state), ...['effects', 'acts', 'prompts'].map((m) => Object.keys(res.state[m]).length), res.state.addresses.tombstones.length], [300, 0, 0, 0, 4])
    assert.equal(res.nextDueAt, LATE + ASIDE_AGAIN)
    const n = commits.length
    for (const at of [1, 2]) assert.deepEqual([(await H.h.tick(LATE + at)).events, noise(await H.read())], [[], 300])
    assert.equal(commits.length, n + 2, 'one commit each, of the time')
    assert.equal((await H.h.resume(LATE + 3)).outbound.length > 0, true)
  }
  // the store alone refuses it: less and less, down to one piece, and the hook is the only one blamed, also beside what it asked for
  for (const asks of [0, 1]) {
    const s = await withNoise(300, { effect: 20 }), modules = [noisy(asks)], refused = [], holds = { bytes: 4e6, rows: 100 }
    const H = await holder(s, 'refused', { modules, bound: { says: { bytes: 4e6, rows: 2000 }, holds, refused } })
    const res = await run(H, LATE)
    rounds('refused', { ...res, rounds: res.rounds.slice(0, -1) }, 20)   // the last one only tells
    assert.deepEqual([oversized(res), Object.keys(res.state.effects).length, noise(res.state)], [[['expiry', 'retain:noisy', undefined]], 0, 300])
    Object.assign(holds, { rows: 2000 })
    assert.equal(noise((await run(H, LATE + ASIDE_AGAIN)).state), 0)
  }
})

/** a module whose hook names one view at a star of its own for each of `is`, once: a piece writes the relationship and,
 *  where it does not stand yet, the view */
const VIEW = Array.from({ length: 60 }, (_, i) => ({ member: 'c' + String(i).padStart(4, '0'), head: 'head' + i })), VIEW_DIGEST = viewDigest(VIEW)
const named = (s, i, n) => {
  const rel = s.relationships[relOf(i)], [t] = rel.tuples
  return { ...rel, tuples: [{ ...t, starOut: { ...t.starOut, lastSalt: '1', inflight: { 1: { viewDigest: VIEW_DIGEST, digests: Array.from({ length: n }, (_, k) => viewDigest([i, k])), acked: [] } } } }] }
}
const names = (is) => ({
  name: 'names',
  commands: {},
  retain: (state, _when, room) => is.reduce((s, [i, n]) => {
    const rel = s.relationships[relOf(i)], next = named(s, i, n)
    if (rel.tuples[0].starOut.lastSalt !== '0') return s
    if (!goes(room, expiry('item', 'names/' + i), [[['relationships', rel.id], rel, next], ...(s.trustViews.star[VIEW_DIGEST] ? [] : [[['trustViews', 'star', VIEW_DIGEST], undefined, VIEW]])])) return s
    return { ...s, relationships: { ...s.relationships, [rel.id]: next }, trustViews: { ...s.trustViews, star: { ...s.trustViews.star, [VIEW_DIGEST]: VIEW } } }
  }, state),
})

test('a piece of a tick set aside for the size of the view it writes: another piece writes the view, the next tick tries it and it goes; where it is too large without the view as well, it waits for its time', T, async () => {
  const s = await aged({}), modules = [names([[1, 40], [2, 1]])], when = s.lastWhen + 1
  const size = (path, value) => { const r = new ResumeRoom(undefined, { bytes: 1e9, rows: 1e6 }, s, 0); r.count([[path, undefined, value]]); return r.bytes }
  const first = size(['relationships', relOf(1)], named(s, 1, 40)), second = size(['relationships', relOf(2)], named(s, 2, 1)), view = size(['trustViews', 'star', VIEW_DIGEST], VIEW)
  assert.ok(second + view < first && first - view > 0, JSON.stringify([first, second, view]))
  const done = async (H) => { const x = await H.read(); return [1, 2].map((i) => x.relationships[relOf(i)].tuples[0].starOut.lastSalt === '1') }
  for (const [bytes, fits] of [[first + view - 1, true], [first - 1, false]]) {
    const H = await holder(s, 'names', { modules, budget: ALL, bound: { says: { bytes, rows: 1e6 }, holds: ALL } })
    const r = await H.h.tick(when)
    assert.deepEqual([await done(H), r.nextDueAt, r.events.map((e) => e.ref)], [[false, true], when, ['item:names/1']], `a commit carries ${bytes}`)
    // (due in either case: the star of the second has no document in the outbox, so the next tick ends it, and the
    // view it alone named goes; whether the piece was tried again then, its next time tells)
    const res = await run(H, when + 1)
    assert.deepEqual([await done(H), Object.keys((await H.read()).trustViews.star).includes(VIEW_DIGEST)], [[fits, true], false])
    if (!fits) assert.equal(res.nextDueAt, when + ASIDE_AGAIN, 'not tried again before its time')
    else assert.ok(res.nextDueAt === undefined || res.nextDueAt > when + ASIDE_AGAIN, 'nothing stands set aside')
  }
})

test('a module hook that asks for some pieces and changes more unasked: what it asks for waits where the whole is larger than a commit, and the unasked part goes; nothing is set aside that a later round can do', T, async () => {
  // of `more` rows; the unasked part fits a commit alone, beside one piece, or not at all
  const RATE = { invites: [], messages: [T0] }, left = (s, k) => Object.keys(s.messages.rates).filter((r) => r.startsWith(k)).length
  const mixed = {
    name: 'mixed', commands: {},
    retain: (state, _when, room) => {
      const over = Object.keys(state.messages.rates), gone = over.filter((r) => r.startsWith('unasked/'))
      gone.push(...over.filter((r) => r.startsWith('asked/') && goes(room, expiry('item', r), [[['messages', 'rates', r], state.messages.rates[r], undefined]])))
      return gone.length ? { ...state, messages: { ...state.messages, rates: without(state.messages.rates, new Set(gone)) } } : state
    },
  }
  for (const [unasked, aside] of [[80, false], [99, false], [100, false], [101, true]]) for (const effect of [0, 30]) {
    const s = await aged({ effect }), what = `${unasked} unasked, ${effect} before it`
    for (let i = 0; i < 40; i++) s.messages.rates['asked/' + i] = RATE
    for (let i = 0; i < unasked; i++) s.messages.rates['unasked/' + i] = RATE
    const res = await run(await holder(checked(s), 'mixed', { modules: [mixed], bound: { says: { bytes: 4e6, rows: 100 }, holds: { bytes: 4e6, rows: 104 } } }), LATE)
    assert.deepEqual([oversized(res), left(res.state, 'unasked/'), left(res.state, 'asked/')], aside ? [[['expiry', 'retain:mixed', undefined]], unasked, 40] : [[], 0, 0], what)
    assert.deepEqual(res.rounds.flatMap((r) => r.wrong), [], what)
    assert.ok(res.rounds.length <= 8, `${what}: ${res.rounds.length} ticks`)
  }
})

// ── a hook that fails, and one that says it did something ──────────────
// The hooks of the modules run in every operation, to say whether a tick has something to do.

const STORES = { 'one value': undefined, bounded: { says: STORE } }
const throwing = (when) => ({ name: 'throws', commands: {}, retain: (state) => { if (when()) throw new Error('the hook fails'); return state } })

test('a hook that throws fails the tick and nothing else: act, receipt, report and resume do and answer what they do without it, but for the time, and hand out what they committed; the host is told to tick once a day', T, async () => {
  // nothing is over in it, so that no other reason makes a tick due; and a message is to be reported
  const { S } = await cut(), t = S.at + 1000, news = await S.news(4, t), H0 = await holder(S.state, 'open')
  const [{ digest }] = (await H0.h.sendMessage(contactOf(3), 'open', { when: t, actId: 'open' })).outbound, base = checked(await H0.read()), u = t + 60_000
  const ops = {
    act: (h) => h.sendMessage(contactOf(2), 'new', { when: t, actId: 'new' }),
    receive: (h) => h.receive(news, t),
    report: (h) => h.report({ digest, status: 'delivered', late: false }, t),
    resume: (h) => h.resume(u),   // the first retry of the open message is due
  }
  const timeless = ({ nextDueAt: _, ...r }) => r
  for (const [store, bound] of Object.entries(STORES)) for (const [name, op] of Object.entries(ops)) for (const from of ['always', 'after the commit']) {
    // (the hook fails in every state, or only in one that the operation has written)
    const what = `${store}, ${name}, ${from}`
    const seq = base.commitSeq
    const failing = { name: 'throws', commands: {}, retain: (state) => { if (from === 'always' || state.commitSeq !== seq) throw new Error('the hook fails'); return state } }
    const H = await holder(base, 'fails', { bound, modules: [failing] }), C = await holder(base, 'fails', { bound })
    const r = await op(H.h), c = await op(C.h)
    assert.deepEqual(timeless(r), timeless(c), what)
    if (name !== 'report') assert.ok(r.outbound.length > 0, what)
    assert.equal(bare(await H.read()), bare(await C.read()), what)
    if (name === 'resume') {
      assert.equal(r.nextDueAt, u + 1000, what)
      const n = (await H.read()).commitSeq
      await assert.rejects(H.h.tick(u + 1000), /the hook fails/)
      assert.equal((await H.read()).commitSeq, n)
      // told once: from here on the next day at the latest, and then once more
      for (const at of [u + 1000, u + 2000]) {
        const due = (await H.h.resume(at)).nextDueAt
        assert.ok(due > at + 1000 && due <= u + ASIDE_AGAIN, `${what}: ${due - at}`)
      }
      assert.equal((await H.h.resume(u + 1000 + ASIDE_AGAIN)).nextDueAt, u + 2000 + ASIDE_AGAIN, what)
    }
    // an act that makes the hook fail names its time; one that finds it failing already is not the reason
    if (from !== 'always' && name !== 'resume') assert.equal(r.nextDueAt, t, what)
    if (from === 'always' && name !== 'resume') assert.equal(r.nextDueAt, c.nextDueAt, what)
  }
})

test('a hook that fails now and then, or in the tick alone, makes no host come back at once for ever: whichever of its calls throw, an app that keeps the timer ends', T, async () => {
  for (const [store, bound] of Object.entries({ ...STORES, small: { says: SMALL } })) for (const [k, n] of [[0, 2], [1, 2], [0, 3], [1, 3], [2, 3], [3, 4], ['room', 0]]) {
    let call = 0
    const H = await holder(await aged({ effect: 6, prompt: 2 }), 'now and then', { bound, budget: bound ? undefined : rows(3), modules: [k === 'room' ? { name: 'throws', commands: {}, retain (state, _w, room) { if (call === 0 && !(room.full)) throw new Error('the hook fails'); return state } } : throwing(() => call++ % n === k)] })
    let t = LATE, at = 0
    for (let i = 0; i < 60; i++) {
      let timer = Infinity
      for (const op of ['tick', 'resume']) for (;;) {
        let due
        try { due = (await H.h[op](t)).nextDueAt ?? Infinity } catch (e) { assert.match(e.message, /the hook fails/); due = Infinity }
        if (due !== t) { timer = Math.min(timer, due); break }
        assert.ok(++at < 20, `${store}, every ${n}, ${k}: at once again and again`)
      }
      if (timer > t + 1000) { t = timer; if (t > LATE + 2 * DAY) break } else { t = Math.max(t, timer); assert.ok(i < 40, 'every second again and again') }
    }
    call = NaN   // it fails no more
    assert.equal(Object.keys((await run(H, t)).state.prompts).length, 0)
  }
})

test('a tick that left work for want of room is due at once also where the question after it fails', T, async () => {
  let call = 0
  const H = await holder(await aged({ effect: 6 }), 'left', { budget: rows(3), modules: [throwing(() => ++call === 2)] })
  assert.deepEqual([(await H.h.tick(LATE)).nextDueAt, call], [LATE, 2])
  assert.deepEqual([(await run(H, LATE)).rounds.length, Object.keys((await H.read()).effects)], [1, []])
})

test('a hook that returns another object that holds the same did nothing: no tick is due at once for it and no resume names a time for it, whatever it copies; what else is over goes', T, async () => {
  const copies = { shallow: (s) => ({ ...s }), map: (s) => ({ ...s, contacts: { ...s.contacts } }), entries: (s) => ({ ...s, contacts: structuredClone(s.contacts), messages: structuredClone(s.messages) }) }
  for (const [store, bound] of Object.entries(STORES)) for (const [name, copy] of Object.entries(copies)) for (const hook of ['retain', 'discard']) {
    const what = `${store}, ${name}, ${hook}`, s = await aged({ effect: 3, prompt: 2 })
    const H = await holder(s, 'copy', { bound, modules: [{ name: 'copies', commands: {}, [hook]: copy }] }), C = await holder(s, 'copy', { bound })
    for (const [op, t] of [['resume', LATE], ['tick', LATE + 1000], ['tick', LATE + 1000], ['resume', LATE + 1000], ['resume', LATE + 2000]]) {
      const [r, c] = [await H.h[op](t), await C.h[op](t)]
      assert.equal(r.nextDueAt, c.nextDueAt, `${what}: ${op}`)
      assert.deepEqual(r.events, c.events, what)
    }
    assert.equal(bare(await H.read()), bare(await C.read()), what)
    const act = await Promise.all([H, C].map((x) => x.h.setClass(contactOf(1), 'star', 'on', { when: LATE + 3000, actId: 'a' })))
    assert.equal(act[0].nextDueAt, act[1].nextDueAt, what)
  }
})

// ── a row of a piece set aside changes ─────────────────────────────────
// Whoever changes it, a later piece of the same tick, a hook, a resume, an act or a receipt, and whether the estimate
// or the store found the piece too large: the host is given a time at which its timer calls what does the work.

/** the two ways a piece is too large: the capacity says so, or the store refuses what the capacity let through (it
 *  counts the head and the time of a commit beside its pieces, two rows of some hundred bytes) */
const TIGHT = {
  'the estimate': (now) => ({ says: now, holds: ALL }),
  'the store': (now) => ({ says: { bytes: 4e9, rows: 1e6 }, holds: { get bytes () { return now.bytes + 1000 }, get rows () { return now.rows + 2 } } }),
}
const wide = (now) => Object.assign(now, { bytes: Infinity, rows: Infinity })
const keptOf = (s, i) => s.relationships[relOf(i)].tuples[0].probeIn.kept !== null

/** a module whose hook, which runs after the others, lets the unfinished star of relationship `i` go; `asks`: as a
 *  piece it asks for, or without a word */
const shrinks = (i, asks) => ({
  name: 'shrinks',
  commands: {},
  retain: (state, _when, room) => {
    const rel = state.relationships[relOf(i)], [t] = rel.tuples
    if (!t.starIn.assembly) return state
    const next = { ...rel, tuples: [{ ...t, starIn: { ...t.starIn, assembly: null } }] }
    if (asks && room && !goes(room, expiry('inflight', rel.id, rel.contactId), [[['relationships', rel.id], rel, next]])) return state
    return { ...state, relationships: { ...state.relationships, [rel.id]: next } }
  },
})

/** four persons met, the first of which let its relationship grow to 60 kB with a star it never ends */
let largeStock
const large = () => (largeStock ??= (async () => {
  const W = await holder(await aged({}, { contacts: 4 }), 'large', {})
  await grown(W, 0, 60_000, LATE - 45 * DAY)
  return W.read()
})())

test('a probe is set aside and a hook that runs later in the same tick makes its row small: the tick is due at once, the next one lets the probe go, and the one after finds nothing', T, async () => {
  const start = await aged({ probe: 1 }, { contacts: 4, from: await large() })
  for (const [what, bound] of Object.entries(TIGHT)) for (const asks of [true, false]) {
    const now = { bytes: 40_000, rows: 1000 }, name = `${what}, ${asks ? 'asked for' : 'without a word'}`
    const H = await holder(start, 'shrinks', { modules: [shrinks(0, asks)], bound: bound(now), budget: ONE })
    const r = await H.h.tick(LATE), after = await H.read()
    assert.deepEqual([keptOf(after, 0), after.relationships[relOf(0)].tuples[0].starIn.assembly, r.nextDueAt], [true, null, LATE], name)
    const res = await run(H, LATE)
    assert.equal(keptOf(res.state, 0), false, name)
    assert.ok(res.rounds.length <= 2 && res.nextDueAt !== LATE, name)
    assert.deepEqual(oversized({ events: [...r.events, ...res.events] }).map(([, ref]) => ref.split(':')[0]), ['probe'], `${name}: told once`)
  }
})

test('a probe is set aside and an address key that goes after it in the same tick rewrites a row of it: whatever a commit carries, the ticks of one time end only when no piece set aside would go', T, async () => {
  const { state, keys, modules, at } = await met(3), when = at + 300 * DAY, seen = { overtaken: 0, stood: 0 }, s = structuredClone(state)
  // the tuples whose keys are retired keep a large probe that is not over and leaves with the key; the tuple in use a
  // small one that is over
  for (const t of Object.values(s.relationships).flatMap((r) => r.tuples)) {
    t.probeIn = { hwm: '1', lowerBound: '1', assembly: null, kept: { probe: '1', blinded: blinded(t.deactivated ? 3 : 1), at: t.deactivated ? when : at } }
    s.recognition.register.facts.probes[t.ownPairLabel] = []
  }
  const start = checked(s)
  for (const [what, bound] of Object.entries(TIGHT)) for (let bytes = 6000; bytes <= 158_000; bytes += 4000) {
    const now = { bytes, rows: 1000 }, H = await holder(start, 'keys', { keys, modules, bound: bound(now), budget: ALL }), name = `${what}, ${bytes} bytes`
    // of each tick: what it set aside, and whether a key went in it
    let had = state.addresses.tombstones.length, aside = false, n = 0, r
    do {
      r = await H.h.tick(when)
      const fell = (await H.read()).addresses.tombstones.length
      if (oversized(r).some(([, ref]) => ref.startsWith('probe:'))) aside = true
      if (aside && fell > had) seen.overtaken++
      had = fell
      assert.ok(++n < 60, `${name}: the ticks end`)
    } while (r.nextDueAt === when)
    if (aside) seen.stood++
    wide(now)
    const before = bare(await H.read()), more = await H.h.tick(when)
    assert.equal(differs(before, bare(await H.read())), null, name)
    assert.deepEqual([more.events, more.nextDueAt], [[], r.nextDueAt], name)
  }
  assert.ok(seen.overtaken > 3 && seen.stood > 3, JSON.stringify(seen))
})

test('a resume changes a row of a piece that a tick set aside: the last resume of the series names a time just after its own, at which the tick does the work, and every later resume does until a tick came; resumes alone end', T, async () => {
  for (const [what, bound] of Object.entries(TIGHT)) for (const resumeBudget of [ALL, ONE]) {
    const now = { bytes: 1, rows: 1000 }, H = await holder(await aged({ probe: 3 }, { contacts: 3 }), 'resumed', { bound: bound(now), budget: ALL, resumeBudget })
    // nothing to change yet: a tick that sets the probes aside, and its own time
    const first = await run(H, LATE)
    assert.deepEqual([oversized(first).length, first.nextDueAt], [3, LATE + ASIDE_AGAIN], what)
    wide(now)
    const dues = []
    let sent = 0
    do { const r = await H.h.resume(LATE); dues.push(r.nextDueAt); sent += r.outbound.length } while (dues.at(-1) === LATE && dues.length < 50)
    assert.ok(sent >= 3 && dues.length < 50 && (resumeBudget === ALL || dues.length >= 3), `${what}: ${dues.length} resumes`)
    assert.equal(dues.at(-1), LATE + 1000, what)
    assert.equal((await H.h.resume(LATE + 5)).nextDueAt, LATE + 1005, `${what}: named until a tick came`)
    const t = LATE + 1005
    const { state } = await run(H, t)
    assert.deepEqual([0, 1, 2].map((i) => keptOf(state, i)), [false, false, false], what)
    assert.ok((await H.h.resume(t)).nextDueAt > t + 1000, what)
  }
})

test('a tick that lets a piece go that stood set aside is not due for the row it changed by that', T, async () => {
  const now = { bytes: 1, rows: 1000 }, H = await holder(await aged({ probe: 1 }, { contacts: 1 }), 'went', { bound: { says: now, holds: ALL }, budget: ALL })
  assert.equal((await H.h.tick(LATE)).nextDueAt, LATE + ASIDE_AGAIN)
  wide(now)
  const r = await H.h.tick(LATE + ASIDE_AGAIN)
  assert.deepEqual([keptOf(await H.read(), 0), r.nextDueAt], [false, undefined])
})

test('a contact removed whose probe a tick had set aside: the act names its time, the tick has nothing to do for it, and no resume names it after that', T, async () => {
  const now = { bytes: 1, rows: 1000 }, H = await holder(starless(await aged({ probe: 2 }, { contacts: 2 })), 'departed', { bound: { says: now, holds: ALL } })
  assert.equal(oversized(await run(H, LATE)).length, 2)
  const gone = await H.h.depart(contactOf(0), { when: LATE + 1, actId: 'gone' })
  assert.deepEqual([gone.ok, gone.nextDueAt], [true, LATE + 1])
  await run(H, LATE + 1)
  const r = await H.h.resume(LATE + 1)
  assert.notEqual(r.nextDueAt, LATE + 1001, 'owed by nobody, and looked for by nobody')
  assert.equal(keptOf(await H.read(), 1), true, 'the other stands')
})

test('a contact removed long after its address key was last shown: the key is over from the act on, and the act names its time, over any store; a tick lets the key go, and nothing is due after it', T, async () => {
  for (const what of [{}, { bound: { says: STORE } }]) {
    const H = await holder(starless(ready(await aged({}, { contacts: 3 }))), 'removed', what), key = (await H.read()).relationships[relOf(0)].tuples[0].rkid
    assert.notEqual((await H.h.tick(LATE)).nextDueAt, LATE)
    // an act that makes nothing over names nothing for a tick
    assert.ok((await H.h.sendMessage(contactOf(1), 'hello', { when: LATE + 1, actId: 'hello' })).nextDueAt > LATE + 1)
    const gone = await H.h.depart(contactOf(0), { when: LATE + 2, actId: 'gone' })
    assert.deepEqual([gone.ok, gone.nextDueAt, Object.hasOwn((await H.read()).addresses.keys, key)], [true, LATE + 2, true])
    // what was over before an act is not the act's to name
    assert.notEqual((await H.h.setClass(contactOf(1), 'profile', 'off', { when: LATE + 2, actId: 'other' })).nextDueAt, LATE + 2)
    const t = await H.h.tick(LATE + 2), s = await H.read()
    assert.deepEqual([t.nextDueAt === LATE + 2, s.addresses.tombstones.includes(key)], [false, true])
  }
})

test('a holder opened again after a time at which something was over: its first resume names a time a second after its own, whatever is over and over any store, a tick then lets it go, and the resume after it names none', T, async () => {
  const named = new Set()
  for (const [name, bound] of [['one value', undefined], ['a bound', { says: STORE }]]) for (const kind of Object.keys(KINDS)) {
    const H = await holder(await aged({ [kind]: 1 }), 'opened', { bound }), what = `${name}, ${kind}`
    const soon = (await H.h.resume(LATE + 1)).nextDueAt === LATE + 1001, before = bare(await H.read())
    if (soon) named.add(kind)
    await run(H, LATE + 1001)
    assert.equal(bare(await H.read()) !== before, soon, `${what}: named where a tick has something to do, and nowhere else`)
    assert.ok((await H.h.resume(LATE + 1001)).nextDueAt > LATE + 2001, what)
  }
  // (a resume that issues a star lets the ended ones go itself: the tick is for the view that nobody names then)
  assert.deepEqual(Object.keys(KINDS).filter((k) => !named.has(k)), [])
})

test('a holder opened again with a piece past its time that no commit carries: the resume names a time for it once; the tick sets it aside and says so again, and resumes name it no more', T, async () => {
  const H = await holder(await aged({ probe: 1 }, { contacts: 1 }), 'opened', { bound: { says: { bytes: 1, rows: 1000 }, holds: ALL }, budget: ALL, resumeBudget: ALL })
  assert.equal(oversized(await H.h.tick(LATE)).length, 1)
  await H.h.resume(LATE)
  assert.equal((await H.h.resume(LATE + 1)).nextDueAt > LATE + 1001, true, 'it stands set aside')
  await H.reopen()
  assert.equal((await H.h.resume(LATE + 2)).nextDueAt, LATE + 1002)
  assert.equal(oversized(await H.h.tick(LATE + 1002)).length, 1)
  assert.ok((await H.h.resume(LATE + 1002)).nextDueAt > LATE + 2002)
})

test('a piece set aside inside a hook that is itself set aside for some days: it is owed all the while, and told once; one that nobody owed when its day came is told again when it comes back', T, async () => {
  let many = 0
  // asks for one piece of thirty rows, and lets `many` rows go without a word
  const both = { name: 'both', commands: {}, retain: (state, _when, room) => {
    const all = noises(state), asked = all.slice(0, 30), gone = all.slice(30, 30 + many)
    if (goes(room, expiry('item', 'asked'), asked.map((r) => [['messages', 'rates', r], state.messages.rates[r], undefined]))) gone.push(...asked)
    return gone.length === 0 ? state : { ...state, messages: { ...state.messages, rates: without(state.messages.rates, new Set(gone)) } }
  } }
  const H = await holder(await withNoise(80, {}), 'both', { modules: [both], bound: { says: { bytes: 4e6, rows: 20 }, holds: ALL } }), told = []
  for (const [day, n] of [[0, 0], [1, 40], [2, 40], [3, 40], [4, 0], [5, 0], [7, 40]]) {
    many = n
    for (const [, ref] of oversized(await run(H, LATE + day * DAY))) told.push([day, ref])
  }
  assert.deepEqual([told, noise(await H.read())], [[[0, 'item:asked'], [1, 'retain:both'], [7, 'retain:both']], 80])
})

test('a tick changes a row of a piece that a resume set aside: the tick names the present, and the resume after it does the work', T, async () => {
  for (const [what, bound] of Object.entries(TIGHT)) {
    const now = { bytes: 1, rows: 1000 }, H = await holder(await aged({ probe: 3 }, { contacts: 3 }), 'ticked', { bound: bound(now), budget: ALL, resumeBudget: ALL })
    let r
    for (let i = 0; i < 20; i++) if ((r = await H.h.resume(LATE)).nextDueAt !== LATE) break
    // (the probes are over, and no tick came yet)
    assert.deepEqual([r.outbound.length, r.nextDueAt], [0, LATE + 1000], what)
    wide(now)
    const t = await H.h.tick(LATE + 1), state = await H.read()
    assert.deepEqual([[0, 1, 2].map((i) => keptOf(state, i)), t.nextDueAt], [[false, false, false], LATE + 1], what)
    assert.ok((await H.h.resume(LATE + 1)).outbound.length >= 3, what)
  }
})

test('where the ticks of one time end, one more at that time finds nothing to do, also with all the room there is: over drawn stocks and capacities no row of a piece set aside changed after the piece was last tried', T, async (t) => {
  // `overtaken`: the ticks due at once that let the star go and left the probe of its row set aside
  let asides = 0, runs = 0, overtaken = 0
  for (const [what, bound] of Object.entries(TIGHT)) for (let seed = 1; seed <= 24; seed++) {
    const d = draws(seed), counts = {}
    for (const k of Object.keys(KINDS)) counts[k] = d(4)
    counts.probe = d(5)
    const s = await aged(counts, { contacts: 4, from: await large() })
    // (with the hook that lets the unfinished star go, a capacity below the row with it and above the row without)
    const now = seed % 3 === 2 ? { bytes: 15_000 + d(40_000), rows: 1000 } : seed % 4 === 0 ? { bytes: 1e9, rows: 1 + d(4) } : { bytes: (300 + d(300)) << d(8), rows: 1000 }
    const H = await holder(s, 'ends', { bound: bound(now), budget: [undefined, ALL, ONE][d(3)], modules: [[], [noisy(d(3))], [shrinks(0, d(2) === 1)]][seed % 3] }), name = `${what}, seed ${seed}, ${now.bytes} bytes, ${now.rows} rows`
    const res = await run(H, LATE, { limit: 300, between: async (H) => { const kept = await H.read(); if (seed % 3 === 2 && keptOf(kept, 0) && !kept.relationships[relOf(0)].tuples[0].starIn.assembly) overtaken++ } })
    res.rounds.forEach((r) => assert.deepEqual(r.wrong, [], name))
    asides += oversized(res).length; runs++
    wide(now)
    const before = bare(await H.read()), more = await H.h.tick(LATE)
    assert.equal(differs(before, bare(await H.read())), null, name)
    assert.deepEqual([more.events, more.nextDueAt], [[], res.nextDueAt], name)
  }
  t.diagnostic(`${runs} runs, ${asides} pieces set aside, ${overtaken} ticks due for a row that changed`)
  assert.ok(asides > 80 && overtaken >= 3, `${asides} pieces set aside, ${overtaken} ticks due for a row that changed`)
})

test('an app that keeps the timer as the README says, with acts drawn between its calls and how much a commit carries drawn for each call: when it has nothing to do before the next retry, a tick and a resume at that time, with all the room there is, find nothing either', T, async (t) => {
  // a run in which no resume had anything to name for a tick shows nothing of that: counted apart
  const seen = { runs: 0, named: 0, quiet: 0, calls: 0 }
  for (const [what, bound] of Object.entries(TIGHT)) for (let seed = 1; seed <= 40; seed++) {
    const d = draws(100 + seed), contacts = 2 + d(4), counts = { probe: 1 + d(contacts), star: d(contacts), effect: d(5), act: d(3), key: d(3), inflight: d(3), message: d(3), view: d(4) }
    const now = seed % 4 === 0 ? { bytes: 1e9, rows: 1 + d(4) } : { bytes: (300 + d(300)) << d(7), rows: 1000 }
    const budgets = [undefined, ONE, rows(1 + d(6))]
    const H = await holder(ready(await aged(counts, { contacts })), 'app', { bound: bound(now), budget: budgets[d(3)], resumeBudget: budgets[d(3)] }), name = `${what}, seed ${seed}, ${now.bytes} bytes, ${now.rows} rows`
    let acts = 0
    const tight = { ...now }
    const between = async (H, at) => {
      if (d(2)) wide(now); else Object.assign(now, tight)
      if (acts >= 4 || d(3)) return []
      const n = acts++, opts = { when: at, actId: 'drawn/' + n }, who = contactOf(d(contacts))
      const acting = [() => H.h.sendMessage(who, 'hello', opts), () => H.h.trust(who, opts), () => H.h.setProfile({ name: 'Hub ' + n }, opts), () => H.h.depart(who, opts)]
      try {
        const r = await acting[d(acting.length)]()
        return r.ok ? [r.nextDueAt] : []
      } catch (e) { if (e.code !== 'store-capacity') throw e; return [] }
    }
    let res
    try { res = await app(H, LATE, { between }) } catch (e) { throw new Error(`${name}: ${e.message}`, { cause: e }) }
    seen.runs++; seen.calls = Math.max(seen.calls, res.calls)
    if (res.soon) seen.named++; else seen.quiet++
    wide(now)
    const before = bare(await H.read())
    await H.h.tick(res.at)
    assert.equal(differs(before, bare(await H.read())), null, `${name}: the tick`)
    const more = await H.h.resume(res.at)
    // (where the capacity itself changed between the calls, a star set aside for the view it names, which stands by now,
    // was not to be tried at the capacity of the call that wrote the view)
    const sent = more.outbound.filter((o) => what !== 'the estimate' || !/star\/0\.\d$/.test(o.type))
    assert.deepEqual(sent.map((o) => o.type), [], `${name}: the resume`)
    if (!more.outbound.length) assert.equal(differs(before, bare(await H.read())), null, `${name}: the resume`)
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.named >= 5, `${seen.named} runs in which a resume named a time for a tick`)
})

test('the estimate of a tick against the commit: on the logical rows test format the whole request holds the rows counted, the head, the attempts and the markers of empty maps, and no more; a round holds at most twice its budget and one piece, and no commit is over the capacity', T, async (t) => {
  const ratios = [], CAP = { bytes: RECORD_LIMITS.commitBytes, rows: RECORD_LIMITS.commitRows }
  let fullest = -Infinity, beside = 0
  for (const [what, counts, budget, piece] of [
    ['rows', { effect: 40, act: 12, key: 9, probe: 4, challenge: 20, view: 30 }, { bytes: Infinity, rows: 12 }, 3],
    ['prompts, each with an offer that follows', { prompt: 60, effect: 5 }, { bytes: Infinity, rows: 12 }, 2],
    ['many of them', { prompt: 1500 }, undefined, 2],
    ['bytes', { effect: 40, act: 12, key: 9, probe: 4, challenge: 20, view: 30 }, { bytes: 20_000, rows: Infinity }, 3],
    ['the budget of a record store', { ended: 900, effect: 300, probe: 6 }, undefined, 3],
  ]) {
    const over = await tapped(HUB, await aged(counts), 'estimate', { logical: true, keys: hubKeys, engine: budget ? { tickBudget: budget } : {} })
    const is = budget ?? budgetOf(CAP)
    let n = 1
    while ((await over.h.tick(LATE)).nextDueAt === LATE) assert.ok(++n < 500, what)
    assert.ok(n > 1, `${what}: divided`)
    for (const c of over.commits) {
      const room = new ResumeRoom(is, undefined, {}, 0)
      room.count(room.changed(c.before, c.next))
      ratios.push(c.logical.bytes / room.bytes)
      if (is.rows !== Infinity) fullest = Math.max(fullest, c.logical.rows - is.rows)
      // the head; the attempt put; those settled, deleted
      const rest = besideRows(c, room)
      beside = Math.max(beside, rest)
      assert.ok(rest <= 2 + ATTEMPTS_MAX, `${what}: ${rest} rows beside those counted`)
      // (the number and the time of the commit are two rows that no piece asks for)
      assert.ok(room.rows <= 2 * (is.rows + piece) + 2, `${what}: a round of ${room.rows} rows`)
      assert.ok(c.logical.rows <= CAP.rows && c.logical.bytes <= CAP.bytes, what)
    }
  }
  const [low, high] = [Math.min(...ratios), Math.max(...ratios)]
  t.diagnostic(`${ratios.length} commits, ${low.toFixed(3)} to ${high.toFixed(3)} of the estimate; the fullest is ${fullest} rows over its budget; at most ${beside} rows beside those counted and the markers`)
  assert.ok(fullest > 500, 'a commit was filled by what followed')
  // (what goes counts ROW_OVER, and takes less: the ratios are low)
  assert.ok(high <= 1, `${low} to ${high}`)
})

test('a tick refused for what followed from its pieces: it is formed again with a sixteenth and commits, and the ticks after it take a whole budget again', T, async () => {
  // as many offers follow from the prompts as there are prompts, and they are counted after a large piece was taken: an
  // act and its documents. All three beside each other are over the commit, any two are not
  const docs = 300, prompts = 100, says = { bytes: 1e9, rows: 450 }, commits = [], refused = []
  const s = await aged({ prompt: prompts, ended: docs })
  const [first] = Object.values(s.acts)
  s.acts = { big: { ...first, actId: 'big', outboundDigests: Object.keys(s.outbox) } }
  assert.ok(Object.keys(s.outbox).length >= docs)
  const H = await holder(checked(s), 'again', { bound: { says, commits, refused } }), res = await run(H, LATE)
  assert.deepEqual([Object.keys(res.state.prompts), Object.keys(res.state.acts), Object.keys(res.state.outbox), Object.keys(res.state.encounter.offers), oversized(res)], [[], [], [], [], []])
  assert.ok(refused.length >= 1, 'a tick was refused')
  assert.ok(res.rounds.length <= 6, `${res.rounds.length} ticks for ${prompts + 1} pieces`)
  assert.ok(refused.length < res.rounds.length)
  assert.ok(commits.every((c) => c.rows <= says.rows))
})

test('a round refused that holds a piece larger than any budget, taken for the empty room: what is formed again is less each time, and the piece is set aside', T, async () => {
  for (const asks of [0, 1, 3]) {
    const s = await withNoise(300, { effect: 3 }), refused = []
    const H = await holder(s, 'less', { modules: [noisy(asks)], bound: { says: { bytes: 4e6, rows: 2000 }, holds: { bytes: 4e6, rows: 100 }, refused } })
    const res = await run(H, LATE)
    assert.ok(refused.length <= 16, `${refused.length} refused`)
    assert.deepEqual([oversized(res), Object.keys(res.state.effects)], [[['expiry', 'retain:noisy', undefined]], []])
  }
})

test('a tick and a resume keep apart what they set aside', T, async () => {
  const s = await aged({ probe: 6, effect: 4 }), refused = [], holds = { bytes: 1e6, rows: 5 }
  const H = await holder(s, 'apart', { bound: { says: { bytes: 4e6, rows: 400 }, holds, refused } })
  await H.h.tick(LATE)
  assert.ok(refused.length >= 1, 'a tick refused')
  Object.assign(holds, { rows: 400 })
  const r = await H.h.resume(LATE)
  assert.ok(r.outbound.length >= 6 && r.nextDueAt !== LATE, 'the resume is not bounded by it')
  assert.deepEqual([(await run(H, LATE)).rounds.length, refused.length], [1, 1], 'nor is the next tick')
})

test('the store of one value: a tick is one commit, whatever is over, and byte for byte the one it was before a tick could be divided', T, async () => {
  // (star data over the bound is not in it: that library kept it)
  const counts = Object.fromEntries(Object.keys(KINDS).filter((k) => k !== 'star').map((k) => [k, 5])), s = await aged(counts), texts = []
  const store = new InMemoryStore()
  await store.commit(null, s)
  const p = oneValue(store)
  assert.equal(budgetOf(p.capacity), undefined)
  const h = await createHolderOn(() => ({ read: (k) => p.read(k), open: () => p.open(), settle: (u, r) => p.settle(u, r), admit: (b, n) => p.admit(b, n), prepareWrite (v, c) { const w = p.prepareWrite(v, c); texts.push(w.proof.text); return w } }), { keys: hubKeys, entropy: fixedEntropy('one') }, { invariants: true })
  const r = await h.tick(LATE)
  assert.notEqual(r.nextDueAt, LATE)
  assert.equal(texts.length, 1)
  // the text the library wrote for this stock at codec 17 before a tick could be divided (e20311b9)
  const sha = (text) => createHash('sha256').update(text).digest('hex'), written = JSON.parse(texts[0])
  assert.equal(sha(texts[0]), 'a4071e501523195b3753389cf0ff95e4e34c7def18dc7408f2ebb7f5d1e7374f')
  // and in the form of codec 16, with every view back at the sender sides, the one it wrote at codec 16 (afc7aab3)
  assert.equal(sha(jcs({ ...inlined(written), codec: 16 })), 'a5d46a9a0a26d23ab0604ac1dc9b52e6b696583c365c79712587d8d307e3d1ed')
})

for (const [name, counts, contacts] of [
  ['300 contacts, a tick after 91 days', { effect: 2100, act: 600, probe: 300 }, 300],
  ['5,000 ended messages', { effect: 200, act: 40, probe: 20, ended: 5000 }, 20],
  ['5,000 messages of one contact', { message: 5000 }, 1],
]) {
  test(`${name}: over a store that carries 4,096 rows a commit it is done in commits of the budget, none refused`, T, async (t) => {
    const s = await aged(counts, { contacts }), commits = [], refused = []
    const H = await holder(s, 'large', { bound: { says: STORE, commits, refused } })
    let n = 0, r
    const t0 = performance.now()
    do { r = await H.h.tick(LATE); n++ } while (r.nextDueAt === LATE && n < 100)
    const ms = performance.now() - t0
    const sum = (x) => commits.reduce((m, c) => m + c[x], 0), max = (x) => Math.max(...commits.map((c) => c[x])), budget = budgetOf(STORE)
    t.diagnostic(`${n} rounds of at most ${max('rows')} rows and ${(max('bytes') / 1e6).toFixed(2)} MB, ${sum('rows')} rows in all, ${ms.toFixed(0)} ms with the invariants checked`)
    assert.equal(refused.length, 0)
    assert.ok(sum('rows') > STORE.rows, 'more than one commit carries')
    assert.equal(n, Math.ceil(sum('rows') / budget.rows))
    assert.ok(max('rows') <= budget.rows + 10 && max('bytes') <= budget.bytes)
    const whole = await holder(s, 'whole', { budget: ALL })
    await whole.h.tick(LATE)
    same(name, bare(await whole.read()), bare(await H.read()))
  })
}
