#!/usr/bin/env node
// resume within what one commit carries (resume-room.ts, engine.ts #resumeDef). Over a store with a bound on a
// commit one resume prepares work until its room is full, commits it, and is due again at once while work is left.
// Held here against the undivided resume, the same code without a bound: the resumes of a small budget, one after
// another at the same time, end in the same state, hand out the same documents once each and in the same order per
// recipient, and announce the same events, whatever the budget; every state between them holds every invariant, is
// what a restart finds, and takes an act, a tick or a document as the state after the whole resume does. A piece
// that is larger than a commit carries is set aside, and the resume completes without it; what else has to rewrite
// the same row is refused. Over the store of one value, which has no bound, one resume is one commit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { ASIDE_AGAIN, ROW_MAPS, ResumeRoom, budgetOf, moved as movedBetween, rowsIn } from '../dist/resume-room.js'
import { CUT, FACTS, FRAGMENT_BYTES } from '../dist/rows-cut.js'
import { oneValue } from '../dist/engine-persistence.js'
import { ATTEMPTS_MAX } from '../dist/rows-write.js'
import { logicalRows } from '../dist/engine-logical.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { InMemoryRecordStore, InMemoryStore, continuityTestModule } from '../dist/testing.js'
import { memoryLog } from '../dist/log-memory.js'
import { person, scanned, opts, T0 as PT0 } from './holder-fixture.mjs'
import { under } from './rows-logical-fixture.mjs'
import { tapped, HUB } from './delta-stock.mjs'
import { jcs } from '../dist/core.js'
import { inlined } from './views-form.mjs'
import { ALL, DAY, HOUR, TASK, acknowledged, admit, besideRows, canonical, contactOf, differs, draws, grown, holder, hubKeys, peer, relOf, run, selfOf, stock } from './resume-budget-fixture.mjs'

const T = { timeout: 300_000 }
const STAR = TASK + 'star/0.2', GSTAR = TASK + 'group-star/0.1', PROFILE = TASK + 'profile/0.1', MAPPING = TASK + 'anchor-mapping/0.3'
const ONE = { bytes: 1, rows: Infinity }
/** what one commit of a record store carries, and the budget over it */
const RECORD = { bytes: RECORD_LIMITS.commitBytes, rows: RECORD_LIMITS.commitRows }, RECORD_BUDGET = budgetOf(RECORD)
const roomOf = (budget, capacity, state = {}, when = 0, known) => new ResumeRoom(budget, capacity, state, when, known)
const doc = (ref) => ({ work: 'document', ref })
const name = (b) => `budget ${b.bytes} bytes, ${b.rows} rows`

/** `a` (undivided) and `b` over one stock, in canonical form */
function same (what, a, b, parts = ['state', 'issued', 'again', 'events']) {
  for (const p of parts) assert.equal(differs(typeof a[p] === 'string' ? a[p] : JSON.stringify(a[p]), typeof b[p] === 'string' ? b[p] : JSON.stringify(b[p])), null, `${what}: ${p}`)
  assert.equal(b.nextDueAt, a.nextDueAt, `${what}: the time named at the end`)
}
/** what holds of every run: every round but the last is due at once and made progress, none leaves a state that
 *  breaks an invariant, and the transport is open after each */
function rounds (what, res, most) {
  assert.ok(res.rounds.length <= most, `${what}: ${res.rounds.length} rounds, at most ${most}`)
  res.rounds.forEach((r, i) => {
    assert.equal(r.violations, 0, `${what}: the invariants after round ${i + 1}`)
    assert.equal(r.open, true, `${what}: pendingTransport is open after round ${i + 1}`)
    if (res.rounds.length > 1) assert.equal(r.changed, true, `${what}: round ${i + 1} of ${res.rounds.length} made progress`)
  })
}

const moved = (a, before, after, capacity) => movedBetween(a, rowsIn(before), rowsIn(after), capacity)

test('the rows the room counts are the rows of the cut; the budget is a quarter of what a commit carries, and there is none where nothing bounds one', () => {
  assert.deepEqual([...ROW_MAPS].sort(), CUT.filter((p) => (p.kind === 'map' || p.kind === 'map2') && !p.tag.startsWith(`${FACTS}.`)).map((p) => p.tag).sort())
  assert.deepEqual(budgetOf({ bytes: 4003, rows: 102 }), { bytes: 1000, rows: 25 })
  assert.equal(budgetOf(undefined), undefined)
  const ctx = { entropy: { bytes: () => new Uint8Array(16), id: () => 'x' }, subtle: crypto.subtle }
  assert.equal(oneValue(new InMemoryStore()).capacity, undefined, 'the store of one value writes everything with every commit')
  assert.deepEqual(logicalRows(new InMemoryRecordStore(), under)(ctx).capacity, RECORD)
})

test('the room: empty it is never full, whatever the budget; a row counts once, at its last size; a row that goes counts as a row, a long one as several', () => {
  const room = roomOf({ bytes: 1, rows: 1 })
  assert.deepEqual([room.full, room.begin(doc('a')), room.left], [false, true, false])
  assert.equal(room.take(doc('a'), [[['duties', 'a'], {}, undefined]]), true)
  assert.deepEqual([room.full, room.rows, room.left], [true, 1, false], 'full, and nothing left yet')
  assert.deepEqual([room.begin(doc('b')), room.left], [false, true])
  const wide = roomOf({ bytes: 10_000, rows: 5 })
  wide.count([[['outbox', 'a'], undefined, 'x'.repeat(5000)]]); wide.count([[['outbox', 'a'], undefined, 'x'.repeat(6000)]])
  assert.deepEqual([wide.rows, wide.full], [1, false])
  wide.count([[['outbox', 'b'], undefined, 'ä'.repeat(2000)]])
  assert.equal(wide.full, true, 'counted in UTF-8 bytes')
  const long = roomOf({ bytes: Infinity, rows: 3 })
  long.count([[['relationships', 'a'], undefined, 'x'.repeat(2 * FRAGMENT_BYTES + 1)]])
  assert.deepEqual([long.rows, long.full], [3, true])
  assert.equal(long.bytes, 2 * FRAGMENT_BYTES + 3 + 3 * 256, 'and what is written beside a row, with each of them')
  const paths = roomOf(ONE).changed({ duties: { a: 1, b: 2 }, recognition: { phase: 'x', register: { rest: { dormant: ['p'], lapsed: ['q'], awake: ['q'] }, pairs: { u: 1 } } } }, { duties: { a: 1, c: 3 }, recognition: { phase: 'x', register: { rest: { dormant: ['p', 'q'], lapsed: [], awake: ['q'] }, pairs: { u: 1, w: 2 } } } })
  assert.deepEqual(paths.map(([p]) => p.join('.')).sort(), ['duties.b', 'duties.c', 'recognition.register.pairs.w', 'recognition.register.rest.q'])
})

test('the room and the capacity: a piece that does not fit beside the others is left and closes the room; one that fits no commit is set aside and closes nothing; set aside it stands until a row of it is another one, or a day later', () => {
  const big = 'x'.repeat(8000), state = { outbox: { big, small: 'y' } }
  const room = roomOf({ bytes: 9000, rows: 100 }, { bytes: 10_000, rows: 100 }, state, 50)
  assert.equal(room.take(doc('huge'), [[['outbox', 'big'], big, big + big]]), false)
  assert.deepEqual([room.left, room.full, room.aside.length, room.again], [false, false, 1, 50 + ASIDE_AGAIN])
  assert.equal(room.take(doc('first'), [[['outbox', 'small'], 'y', 'z'.repeat(3000)]]), true)
  assert.equal(room.take(doc('second'), [[['outbox', 'big'], big, 'y'.repeat(8000)]]), false)
  assert.deepEqual([room.left, room.full, room.aside.length, room.rows], [true, true, 1, 1])
  const known = new Map([['document\nhuge', room.aside[0]]])
  const stands = (st, when) => { const r = roomOf(undefined, { bytes: 10_000, rows: 100 }, st, when, known); return [r.begin(doc('huge')), r.left, r.again] }
  assert.deepEqual(stands(state, 60), [false, false, 50 + ASIDE_AGAIN], 'not begun, not left: due in its own time')
  assert.deepEqual(stands(state, 50 + ASIDE_AGAIN), [true, false, undefined])
  assert.deepEqual(stands({ outbox: { big: 'less' } }, 60), [true, false, undefined])
  const CAP = { bytes: 10_000, rows: 100 }
  assert.deepEqual([moved(room.aside[0], state, { ...state }, CAP), moved(room.aside[0], state, { outbox: { ...state.outbox, big: 'less' } }, CAP)], [false, true])
})

test('a piece set aside that names a row under the digest of its content: the row written by another piece makes it due exactly when the piece fits a commit without it; a row of its own that changed makes it due whatever its size', () => {
  const view = 'v'.repeat(3000), before = { outbox: {}, relationships: { r: 'was' }, trustViews: { star: {}, groupStar: {} } }
  const after = { ...before, trustViews: { star: { d1: view }, groupStar: {} } }
  const aside = (rel) => {
    const room = roomOf(undefined, { bytes: 10_000, rows: 100 }, before, 50)
    assert.equal(room.take(doc('p'), [[['relationships', 'r'], 'was', rel], [['trustViews', 'star', 'd1'], undefined, view]]), false)
    return room
  }
  // 8 000 and the view are over 10 000; 8 000 alone are not
  const fits = aside('r'.repeat(8000)), large = aside('r'.repeat(11_000))
  const CAP = { bytes: 10_000, rows: 100 }
  assert.deepEqual([fits.overtaken(after), moved(fits.aside[0], before, after, CAP)], [true, true], 'the view stands: the piece fits without it')
  assert.deepEqual([large.overtaken(after), moved(large.aside[0], before, after, CAP)], [false, false], 'too large without the view as well: no reason to try at once')
  assert.deepEqual([fits.overtaken(before), moved(fits.aside[0], before, before, CAP)], [false, false], 'nothing arrived')
  // one row over the rows a commit carries, the view's: the same in rows
  const rows = roomOf(undefined, { bytes: 1e9, rows: 1 }, before, 50)
  assert.equal(rows.take(doc('p'), [[['relationships', 'r'], 'was', 'is'], [['trustViews', 'star', 'd1'], undefined, view]]), false)
  assert.deepEqual([rows.overtaken(after), moved(rows.aside[0], before, after, { bytes: 1e9, rows: 1 })], [true, true])
  // a view that stood before and stands after is no arrival; another digest's is not this piece's
  assert.equal(moved(fits.aside[0], after, after, CAP), false)
  assert.equal(moved(fits.aside[0], before, { ...before, trustViews: { star: { d2: view }, groupStar: {} } }, CAP), false)
  // a row of its own: due, also where it is too large still
  const renamed = { ...after, relationships: { r: 'another' } }
  assert.deepEqual([large.overtaken(renamed), moved(large.aside[0], before, { ...before, relationships: { r: 'another' } }, CAP)], [true, true])
})

test('resume in rounds: over generated stocks and budgets from one item to everything, the resumes one after another do what the undivided one does — bounded rounds, progress in each, every document once, every invariant after each, the same end state', T, async (t) => {
  let runs = 0, most = 0
  const seen = {}
  for (let seed = 1; seed <= 10; seed++) {
    const d = draws(seed), n = [3, 4, 6, 9, 14, 22, 40][seed % 7]
    const every = (k) => { const m = 1 + d(k), o = d(m); return (i) => i % m === o }
    const mix = {
      open: d(3), starOff: d(3) === 0 ? every(3) : () => false, groups: d(3), trusted: d(3) ? every(4) : () => false,
      image: [undefined, 0, 9000][d(3)], probe: d(2) ? every(4) : () => false, retries: d(3) * d(9), late: d(2) * d(9), acks: d(3) * d(9), lateAcks: d(2) * d(9), unknown: d(2) === 0,
    }
    const s = await stock(n, mix)
    const whole = await run(await holder(s.state, 'whole', { budget: ALL }), s.when)
    rounds(`seed ${seed}, whole`, whole, 1)
    const a = canonical(s.state, whole)
    for (const o of whole.out) seen[o.type.slice(TASK.length)] = (seen[o.type.slice(TASK.length)] ?? 0) + 1
    // a piece is one document or one item that is given up, and what changes without one (a duty that ends) is a
    // duty: no run takes more rounds than there are of those, and one for work found not to be any
    const pieces = whole.out.length + mix.late + mix.lateAcks + Object.keys(s.state.duties).length + 1
    const budgets = [{ bytes: 20_000 + d(60_000), rows: Infinity }, { bytes: 200_000, rows: Infinity }, { bytes: Infinity, rows: 2 + d(20) }, RECORD_BUDGET]
    if (n <= 9) budgets.push(ONE, { bytes: Infinity, rows: 1 })
    for (const budget of budgets) {
      const what = `seed ${seed}, ${n} contacts, ${name(budget)}`
      const res = await run(await holder(s.state, 'parts', { budget }), s.when)
      rounds(what, res, pieces)
      same(what, a, canonical(s.state, res))
      if (budget === ONE) assert.ok(res.rounds.length >= Math.min(3, whole.out.length), `${what}: ${res.rounds.length} rounds for ${whole.out.length} documents`)
      runs++; most = Math.max(most, res.rounds.length)
    }
  }
  t.diagnostic(`${runs} divided runs, at most ${most} rounds; documents of the undivided runs: ${JSON.stringify(seen)}`)
  for (const type of ['star/0.2', 'group-star/0.1', 'profile/0.1', 'anchor-mapping/0.3', 'continuity-probe/0.1', 'message/0.1', 'delivery-ack/0.1']) assert.ok(seen[type] > 0, `the stocks owe ${type}`)
})

test('a round that leaves nothing is not due: the room filled exactly by the last piece ends the loop, and one resume more changes nothing and hands nothing out', T, async () => {
  const s = await stock(5, { starOff: () => false })
  const state = structuredClone(s.state)
  for (const c of Object.values(state.contacts)) c.settings.groupStar = 'off'
  // one star each: a relationship and a document, two rows
  for (const [rows, want] of [[2, 5], [4, 3], [10, 1], [11, 1]]) {
    const H = await holder(state, 'exact', { budget: { bytes: Infinity, rows } })
    const res = await run(H, s.when)
    assert.equal(res.rounds.length, want, `${rows} rows a round`)
    assert.equal(res.out.length, 5)
    const again = await H.h.resume(s.when)
    assert.deepEqual([again.outbound.length, again.events.length, again.nextDueAt === s.when], [0, 0, false])
  }
})

test('a recipient whose key does not answer is no work that is left: the rounds end, the others are served, and it stays owed', T, async () => {
  const s = await stock(6, {})
  const state = structuredClone(s.state)
  for (const c of Object.values(state.contacts)) c.settings.groupStar = 'off'
  for (const dead of [0, 3, 5]) {
    const rkid = state.relationships[relOf(dead)].tuples[0].rkid
    const keys = { ...hubKeys, agree: (own, theirs, release) => (own === rkid ? Promise.resolve({ status: 'retired' }) : hubKeys.agree(own, theirs, release)) }
    const res = await run(await holder(state, 'dead', { budget: ONE, keys }), s.when)
    rounds(`contact ${dead} does not answer`, res, 5)
    assert.deepEqual([res.rounds.length, res.out.length], [5, 5])
  }
})

const MIX = { open: 1, groups: 1, trusted: (i) => i % 2 === 0, image: 3000, probe: (i) => i % 3 === 0, retries: 6, late: 4, acks: 5, lateAcks: 3, unknown: true }

test('a restart between any two rounds: every round by a fresh opening of the store, which hands nothing over before its first round, and the end is the same', T, async () => {
  const s = await stock(8, MIX)
  const a = canonical(s.state, await run(await holder(s.state, 'whole', { budget: ALL }), s.when))
  for (const budget of [ONE, { bytes: 60_000, rows: Infinity }]) {
    const shut = []
    const res = await run(await holder(s.state, 'restart', { budget }), s.when, { between: async (H) => { await H.reopen(); shut.push((await H.h.pendingTransport(s.when)).code) } })
    assert.ok(shut.length > 3 && shut.every((c) => c === 'not-resumed'), name(budget))
    rounds(name(budget), res, 200)
    same(name(budget), a, canonical(s.state, res))
  }
})

/**
 * One thing happens during the work: `act(H, out)` once `ready(out)` holds of what has been handed out, where `out`
 * may be nothing yet. Undivided it happens after the whole resume. Both runs then go on until nothing is due.
 */
async function during (s, budget, ready, act) {
  const H = await holder(s.state, 'during', { budget })
  let names = null, cut = -1
  const all = []
  const between = async (H, so) => {
    const out = so.flatMap((x) => x.r.outbound)
    if (names !== null || !ready(out)) return
    cut = so.length
    names = await act(H, out) ?? []
  }
  const first = await run(H, s.when, { between })
  all.push(...first.rounds)
  let last = first
  if (names === null) {
    assert.equal(budget, ALL, 'the act fell between two rounds')
    names = await act(H, first.out) ?? []
    last = await run(H, s.when)
    all.push(...last.rounds)
  }
  const res = { rounds: all, state: last.state, out: all.flatMap((x) => x.r.outbound), events: all.flatMap((x) => x.r.events), nextDueAt: last.nextDueAt }
  const form = canonical(s.state, res, names)
  // a duty no module reads is announced by the resume that leaves nothing for want of room: undivided that is the
  // one before the act and the one after it, divided the last alone. That it is announced is what is compared
  const unread = form.events.filter((e) => e.includes('duty.unsupported'))
  assert.equal(unread.length > 0, Object.keys(s.state.duties).some((d) => d.endsWith(':unknown')), 'the duty no module reads is announced')
  form.events = [...form.events.filter((e) => !e.includes('duty.unsupported')), ...new Set(unread)]
  return { res, cut, form }
}
const issued = (out, type) => out.filter((o) => o.type === type)
const took = (r) => { assert.equal(r.disposition, 'unique', JSON.stringify(r).slice(0, 300)); return r }

test('between two rounds an acknowledgement, a document of a counterpart, or a tick: the end is that of the undivided resume with the same after it', T, async () => {
  const s = await stock(8, MIX)
  // terminal documents past their retention and an effect at its end: a tick has something to do
  const old = structuredClone(s.state)
  const [k, it] = Object.entries(old.outbox).find(([d]) => d.startsWith('uEiRetry'))
  for (let i = 0; i < 4; i++) old.outbox[`uEiGone${i}`] = { ...structuredClone(it), nextAttemptAt: undefined, history: [{ status: 'submitted', at: s.when - 100 * DAY, attempt: 1 }, { status: 'failed', at: s.when - 95 * DAY, reason: 'expired-by-adapter-policy' }] }
  for (let i = 0; i < 4; i++) delete old.outbox[`uEiGone${i}`].nextAttemptAt
  old.effects.uEiOver = { expiresAt: s.when - 1, ack: null }
  assert.ok(k)
  const cases = {
    'the acknowledgement of a star, while others are still owed theirs': [s, (out) => issued(out, STAR).length >= 3, async (H, out) => {
      const doc = issued(out, STAR)[1], P = await peer(Number(doc.recipient.contactId.slice(1)))
      const got = took(await P.h.receive(doc.envelope, s.when))
      const r = took(await H.h.receive(got.outbound.find((o) => o.type.endsWith('delivery-ack/0.1')).envelope, s.when))
      return [[r.digest, 'the-acknowledgement']]
    }],
    'the star of a counterpart, before the own one went out': [s, (out) => out.length >= 2, async (H) => {
      const P = await peer(6)
      const r = took(await H.h.receive(issued((await P.h.resume(s.when)).outbound, STAR)[0].envelope, s.when))
      return [[r.digest, 'the-star'], [r.outbound.find((o) => o.type.endsWith('delivery-ack/0.1')).digest, 'the-ack-of-the-star']]
    }],
    'a tick': [{ ...s, state: old }, (out) => out.length >= 2, async (H) => { assert.equal((await H.h.tick(s.when)).ok, true) }],
    'a tick, in the middle of the stars': [{ ...s, state: old }, (out) => issued(out, STAR).length >= 3, async (H) => { assert.equal((await H.h.tick(s.when)).ok, true) }],
  }
  for (const [what, [stock, ready, act]] of Object.entries(cases)) {
    const a = await during(stock, ALL, ready, act)
    for (const budget of [ONE, { bytes: 40_000, rows: Infinity }]) {
      const b = await during(stock, budget, ready, act)
      rounds(what, b.res, 200)
      same(`${what}, ${name(budget)}`, a.form, b.form)
    }
  }
})

test('between two rounds an admission or a new profile: who was served before it gets the new one too, as after an undivided resume; who was not gets the new one alone, in place of the old and then the new', T, async () => {
  const s = await stock(8, MIX)
  const admission = async (H) => {
    const P = await peer(7)
    assert.equal((await P.h.trust('hub', { when: s.when - 10, actId: 'trust' })).ok, true)
    took(await H.h.receive(issued((await P.h.resume(s.when)).outbound, MAPPING)[0].envelope, s.when))
    assert.equal((await H.read()).contacts[contactOf(7)].status, 'admitted')
  }
  const profile = async (H) => { assert.equal((await H.h.setProfile({ name: 'Another name' }, { when: s.when, actId: 'again' })).ok, true) }
  const flights = (u, k) => Object.entries(u[k].inflight).sort(([a], [b]) => Number(a) - Number(b))
  for (const [what, type, act, least] of [['an admission', STAR, admission, 3], ['a profile', PROFILE, profile, 2]]) {
    const ready = (out) => issued(out, type).length >= least
    const a = await during(s, ALL, ready, act), b = await during(s, ONE, ready, act)
    rounds(what, b.res, 200)
    const before = new Set(issued(b.res.rounds.slice(0, b.cut).flatMap((x) => x.r.outbound), type).map((o) => o.recipient.contactId))
    const of = (res) => { const m = {}; for (const o of issued(res.out, type)) m[o.recipient.contactId] = (m[o.recipient.contactId] ?? 0) + 1; return m }
    const all = of(a.res), parts = of(b.res)
    assert.ok(before.size >= least && before.size < Object.keys(all).length, `${what}: some were served before it and some were not`)
    for (const c of Object.keys(all)) assert.deepEqual([all[c], parts[c]], [2, before.has(c) ? 2 : 1], `${what}: the documents to ${c}`)
    for (let i = 0; i < s.n; i++) {
      const c = contactOf(i), ua = a.res.state.relationships[relOf(i)].tuples[0], ub = b.res.state.relationships[relOf(i)].tuples[0]
      // the newest of each is the same thing, and what is no longer issued is the superseded one
      const fa = flights(ua, 'starOut'), fb = flights(ub, 'starOut')
      assert.equal(fb.at(-1)[1].viewDigest, fa.at(-1)[1].viewDigest, `${what}: the view under way to ${c}`)
      assert.equal(ub.profileOut.rev, ua.profileOut.rev, `${what}: the revision sent to ${c}`)
      if (type === STAR) assert.deepEqual([fa.length, fb.length], [2, before.has(c) ? 2 : 1], `${what}: the views in flight to ${c}`)
      // nothing else of the two differs for a contact that was served before
      const rest = (st, u) => ({ ...u, starOut: null, groupStarOut: { ...u.groupStarOut, inflight: flights(u, 'groupStarOut').map(([x, f]) => [x, f.viewDigest]) }, probeOut: { ...u.probeOut, inflight: Object.keys(u.probeOut.inflight) }, mappingOut: u.mappingOut.rev })
      assert.equal(differs(JSON.stringify(rest(a.res.state, ua)), JSON.stringify(rest(b.res.state, ub))), null, `${what}: the rest of the tuple of ${c}`)
    }
    const dues = (st) => JSON.stringify(Object.keys(st.duties).sort())
    assert.equal(dues(b.res.state), dues(a.res.state), `${what}: the duties left`)
    same(what, a.form, b.form, ['again', 'events'])
  }
})

test('work a round opens: a rotation ends in one duty and opens a mapping for every trusted contact. Undivided they go out in the next resume, after everything else of the first; divided they are owed beside what is left and may go before it. The same documents, the same state; the order of the kinds toward one recipient is the one thing that differs', T, async () => {
  const s = await stock(6, { ...MIX, trusted: (i) => i % 2 === 0, unknown: false })
  // the mappings of the generation before went out
  const H0 = await holder(s.state, 'before', { budget: ALL })
  await run(H0, s.when)
  const start = structuredClone(acknowledged(await H0.read(), s.when))
  for (const r of Object.values(start.relationships)) for (const u of r.tuples) u.starOut.snapshotDigest = null
  const genesis = start.register.community.genesis, when = s.when + 1000
  const go = async (budget) => {
    const H = await holder(start, 'rotation', { budget, log: memoryLog(genesis) })
    assert.equal((await H.h.rotateAnchor({ when, actId: 'rotate' })).ok, true)
    const st = await H.read(), res = await run(H, when)
    return { res, form: canonical(st, res) }
  }
  const a = await go(ALL)
  assert.equal(a.res.rounds.length, 2)
  assert.equal(issued(a.res.rounds[1].r.outbound, MAPPING).length, 3)
  const sorted = (f) => Object.fromEntries(Object.entries(f.issued).sort().map(([c, l]) => [c, [...l].sort()]))
  for (const budget of [ONE, { bytes: 60_000, rows: Infinity }]) {
    const b = await go(budget)
    rounds(name(budget), b.res, 60)
    if (budget === ONE) assert.ok(b.res.rounds.length > a.res.rounds.length, name(budget))
    same(name(budget), a.form, b.form, ['state', 'again', 'events'])
    assert.deepEqual(sorted(b.form), sorted(a.form))
  }
})

/** A holder that met three people twice each and owes the recognition mappings of the pairs. */
async function handOver () {
  const A = await person(0xb0, { modules: [continuityTestModule] })
  let t = PT0
  const keysOf = async (p, o) => Object.hasOwn((await p.read()).addresses.keys, o.envelope.rkid)
  for (const fill of [0xb1, 0xb2, 0xb3]) {
    // two encounters with each, and everything carried but what a resume of A would send
    const B = await person(fill, { modules: [continuityTestModule] })
    const carry = async (out) => { for (let left = [...out]; left.length;) { const o = left.shift(), to = await keysOf(A, o) ? A : B; const got = await to.h.receive(o.envelope, t); if (got.disposition === 'unique') left.push(...got.outbound.filter((x) => !x.type.endsWith('delivery-ack/0.1'))) } }
    for (let k = 0; k < 2; k++) {
      const { bundle } = await scanned(A, B, t += 10_000)
      await carry([bundle])
      const p = (await B.h.prompts()).find((x) => x.kind === 'encounter-confirm')
      await carry((await B.h.decide(p.id, 'accept', opts(t += 5000))).outbound)
    }
    for (let k = 0; k < 3; k++) await carry((await B.h.resume(t += 1000)).outbound)
  }
  return { state: await A.read(), when: t + 1000, keys: A.keys }
}

test('the duty that hands the recognition mappings over is one duty for all of them: it hands over as many as there is room for and stands again for the rest, each pair once', T, async () => {
  const { state, when, keys } = await handOver()
  const go = async (budget) => run(await holder(state, 'pairs', { budget, keys }), when)
  const whole = await go(ALL), MAPPING_2 = TASK + 'continuity-mapping/0.2'
  const pairs = (res) => Object.entries(res.state.recognition.register.pairs).map(([p, r]) => [p, issued(res.out, MAPPING_2).findIndex((o) => o.digest === r.out.flight)])
  assert.ok(issued(whole.rounds[0].r.outbound, MAPPING_2).length >= 2, `several mappings are due in one resume: ${issued(whole.out, MAPPING_2).length}`)
  const parts = await go(ONE)
  rounds('one hand-over a round', parts, whole.out.length + Object.keys(state.duties).length + 1)
  for (const r of parts.rounds) assert.ok(issued(r.r.outbound, MAPPING_2).length <= 1)
  assert.deepEqual(pairs(parts), pairs(whole), 'every pair handed over once, in the same order')
  assert.equal(differs(canonical(state, whole).state, canonical(state, parts).state), null)
})

test('the estimate against the commit: on the logical rows test format the whole request holds the rows counted, the head, the attempts and the markers of empty maps, and no more; a round ends with the piece that fills it; and the bytes the port measures lie close to the bytes the room counted, and not above them', T, async (t) => {
  const ratios = []
  let fullest = -Infinity
  for (const [n, mix] of [[4, { ...MIX, unknown: false }], [20, { ...MIX, unknown: false }], [40, { groups: 2, trusted: () => true, image: 30_000 }], [40, { retries: 400, acks: 400 }]]) {
    const s = await stock(n, mix)
    for (const [bytes, most] of [[50_000, 100], [Infinity, 12], [undefined, undefined]]) {
      const over = await tapped(HUB, s.state, 'estimate', { logical: true, keys: hubKeys, ...(bytes ? { engine: { resumeBudget: { bytes, rows: most } } } : {}) })
      const is = bytes ? { bytes, rows: most } : RECORD_BUDGET
      for (let i = 0; i < 500; i++) if ((await over.h.resume(s.when)).nextDueAt !== s.when) break
      for (const c of over.commits) {
        const room = roomOf(is)
        room.count(room.changed(c.before, c.next))
        ratios.push(c.logical.bytes / room.bytes)
        // the largest piece here: a star, or a profile with its picture, and the relationship it is issued on
        assert.ok(c.logical.bytes < is.bytes + 130_000, `${n} contacts, budget ${is.bytes}: a commit of ${c.logical.bytes} bytes`)
        fullest = Math.max(fullest, c.logical.rows - is.rows)
        const rest = besideRows(c, room)
        assert.ok(rest <= 2 + ATTEMPTS_MAX, `${rest} rows beside those counted`)
        // a piece here: a document, its relationship, its duty or star, the views of both kinds and the counters of
        // the commit; nothing follows from one uncounted
        assert.ok(room.rows < is.rows + 8, `${n} contacts, budget ${is.rows} rows: a round of ${room.rows} rows`)
      }
    }
  }
  const [low, high] = [Math.min(...ratios), Math.max(...ratios)]
  t.diagnostic(`${ratios.length} commits: the bytes of the request against the estimate, ${low.toFixed(3)} to ${high.toFixed(3)}; the fullest is ${fullest} rows over its budget`)
  assert.ok(fullest > 0, 'a commit was filled by its rows')
  assert.ok(low > 0.7 && high <= 1, `${low} to ${high}`)
})

test('400 contacts, one admitted: the star goes to each once, in commits of the budget and one piece', T, async (t) => {
  // (400: the documents of one star to 300 contacts are under one budget, since a relationship keeps the digest of
  // the view and not the view)
  const n = 400, s = await stock(n, { open: 1 })
  // the steady state, everybody holding the star before: written, not sent
  const st = structuredClone(s.state)
  for (const c of Object.values(st.contacts)) c.settings.groupStar = 'off'
  const { starView, viewDigest } = await import('../dist/trust/star.js')
  const view = starView(st), digest = viewDigest(view)
  for (const r of Object.values(st.relationships)) Object.assign(r.tuples[0].starOut, { lastSalt: '1', hwm: '1', snapshotDigest: digest })
  st.trustViews.star[digest] = view
  await admit(st, n - 1)
  const commits = [], H = await holder(st, 'large', { invariants: false, bound: { says: RECORD, commits } })
  const out = []
  let k = 0
  for (;;) { const r = await H.h.resume(s.when); k++; out.push(...r.outbound); if (r.nextDueAt !== s.when) break }
  const bytes = Math.max(...commits.map((c) => c.bytes)), rows = Math.max(...commits.map((c) => c.rows))
  t.diagnostic(`${k} rounds, largest commit ${bytes} bytes, ${rows} rows`)
  // a full round is over the budget by less than a piece and under it by nothing: so many rounds, by the rows or the bytes
  const sum = (x) => commits.reduce((m, c) => m + c[x], 0), full = Math.max(sum('bytes') / RECORD_BUDGET.bytes, sum('rows') / RECORD_BUDGET.rows)
  assert.ok(k > 1 && Math.abs(k - full) <= 1, `${k} rounds, ${full.toFixed(2)} budgets of work`)
  assert.deepEqual([new Set(out.map((o) => o.recipient.contactId)).size, out.length], [n, n])
  assert.ok(bytes < RECORD_BUDGET.bytes * 1.05 && rows <= RECORD_BUDGET.rows, `${bytes} bytes, ${rows} rows`)
})

test('the store of one value: a resume is one commit, whatever is owed, and byte for byte the one it was before a resume could be divided', T, async () => {
  const s = await stock(8, MIX), texts = []
  const store = new InMemoryStore()
  await store.commit(null, s.state)
  const p = oneValue(store)
  const H = await holder(s.state, 'one', { persistence: () => ({ read: (k) => p.read(k), open: () => p.open(), settle: (u, r) => p.settle(u, r), admit: (b, n) => p.admit(b, n), prepareWrite (v, c) { const w = p.prepareWrite(v, c); texts.push(w.proof.text); return w } }) })
  const r = await H.h.resume(s.when)
  assert.notEqual(r.nextDueAt, s.when)
  assert.equal(texts.length, 1)
  // the text the library wrote for this stock at the commit before (afc7aab3), at codec 16. The state written now
  // is that one in the form of codec 17: with every view back at the sender sides that name it, the same bytes
  const written = JSON.parse(texts[0])
  assert.equal(written.codec, 17)
  assert.ok(Object.keys(written.trustViews.star).length > 0, 'the resume issued a star: its view stands in the table')
  assert.equal(createHash('sha256').update(jcs({ ...inlined(written), codec: 16 })).digest('hex'), 'eab2ce63d1bddccb967b6ee386b826c0de0acd9b7cb4cc7ae75f9019a5a72628')
})

test('ordinary work over a record store, a picture to 40 trusted contacts among it: one resume where it is under the budget, and otherwise no more than it holds budgets', T, async () => {
  const s = await stock(40, { groups: 1, trusted: () => true, image: 44_000 }), whole = [], commits = []
  await run(await holder(s.state, 'whole', { budget: ALL, bound: { says: ALL, commits: whole } }), s.when)
  const res = await run(await holder(s.state, 'ordinary', { bound: { says: RECORD, commits } }), s.when)
  // (each full round is over the budget; what the rounds write twice, or the room estimates higher, is under a tenth)
  const work = Math.max(whole[0].bytes / RECORD_BUDGET.bytes, whole[0].rows / RECORD_BUDGET.rows)
  assert.equal(commits.length, res.rounds.length)
  assert.ok(res.rounds.length <= 1 + Math.floor(work * 1.1), `${res.rounds.length} rounds, ${work.toFixed(2)} budgets of work`)
})

// ── each kind of work alone, one piece a round ─────────────────────────
// What one kind leaves is hidden where others are owed as well: they name the resume due. So each stands alone here.

/** contacts that are owed nothing: nobody admitted, no group */
const quiet = async (n, mix = {}) => { const s = await stock(n, { open: n, ...mix }), state = structuredClone(s.state); for (const c of Object.values(state.contacts)) Object.assign(c.settings, { star: 'off', groupStar: 'off' }); return { ...s, state } }
const failed = (st) => Object.values(st.outbox).filter((o) => o.history.at(-1).status === 'failed').length

test('each kind of work alone, with room for one piece: every piece is done, one a resume, and each resume but the last is due at once', T, async () => {
  const kinds = {
    'documents once more': async () => { const s = await quiet(4, { retries: 5 }); return [s, 5, (st) => Object.values(st.outbox).filter((o) => o.attempt === 2).length] },
    'documents given up': async () => { const s = await quiet(4, { late: 5 }); return [s, 5, failed] },
    'acknowledgements once more': async () => { const s = await quiet(4, { acks: 5 }); return [s, 5, (st) => Object.values(st.effects).filter((e) => e.ack?.attempt === 2).length] },
    'acknowledgements at the horizon': async () => { const s = await quiet(4, { lateAcks: 5 }); return [s, 5, (st) => Object.values(st.effects).filter((e) => e.ack?.sentBy === 'horizon').length] },
    'duties': async () => { const s = await quiet(5, { probe: () => true }); return [s, 5, (st) => Object.values(st.relationships).filter((r) => Object.keys(r.tuples[0].probeOut.inflight).length).length] },
    'stars': async () => { const s = await stock(5, {}), state = structuredClone(s.state); for (const c of Object.values(state.contacts)) c.settings.groupStar = 'off'; return [{ ...s, state }, 5, (st) => Object.values(st.relationships).filter((r) => Object.keys(r.tuples[0].starOut.inflight).length).length] },
    'group stars': async () => { const s = await stock(5, { groups: 1, starOff: () => true }); return [s, 5, (st) => Object.values(st.relationships).filter((r) => Object.keys(r.tuples[0].groupStarOut.inflight).length).length] },
    'dead prompts': async () => { const s = await prompted(5); return [s, 5, (st) => 5 - Object.keys(st.prompts).filter((id) => id.startsWith('encounter:dead')).length] },
  }
  for (const [what, make] of Object.entries(kinds)) {
    const [s, pieces, done] = await make()
    assert.equal(done(s.state), 0, what)
    const res = await run(await holder(s.state, what, { budget: ONE, keys: s.keys, invariants: s.invariants }), s.when)
    let so = 0
    const each = res.rounds.map((x) => { const now = done(x.state); const more = now - so; so = now; return more })
    assert.deepEqual(each, Array(pieces).fill(1), what)
    if (s.invariants !== false) assert.equal(res.rounds.every((r) => r.violations === 0), true, what)
  }
})

test('a piece set aside names the contact it is toward, whatever the work is; a merge of two and a recipient that is no contact name none', T, async () => {
  // no piece fits a commit, so every one is set aside
  const all = async (s) => {
    const H = await holder(s.state, 'named', { bound: { says: { bytes: 1, rows: 1 }, holds: ALL }, keys: s.keys, invariants: s.invariants })
    const r = await H.h.resume(s.when)
    assert.equal((await H.h.pendingTransport(s.when)).ok, true)
    return r.events.filter((e) => e.type === 'work.oversized').map(({ work, ref, contactId }) => ({ work, ref, contactId }))
  }
  const relOfTuple = (st, label) => Object.values(st.relationships).find((r) => r.tuples.some((u) => u.ownPairLabel === label))
  for (const [what, mix] of [['once more', { retries: 3, acks: 3 }], ['at the horizon', { late: 3, lateAcks: 3 }]]) {
    const s = await quiet(3, mix), got = await all(s)
    assert.deepEqual(got.map((e) => e.work), ['document', 'document', 'document', 'ack', 'ack', 'ack'], what)
    for (const e of got) assert.equal(e.contactId, (e.work === 'ack' ? s.state.effects[e.ref].ack : s.state.outbox[e.ref]).recipient.contactId, `${what}: ${e.work}`)
    assert.ok(got.every((e) => Object.hasOwn(s.state.contacts, e.contactId)))
  }
  // duties: a probe names a tuple alone, a class (the mapping of a contact trusted) and a profile name their contact
  const p = await quiet(3, { probe: () => true }), probes = await all(p)
  assert.equal(probes.length, 3)
  for (const e of probes) assert.deepEqual([e.work, e.contactId], ['duty', relOfTuple(p.state, p.state.duties[e.ref].tuple).contactId])
  const m = await quiet(3, { trusted: () => true, image: 0 }), named = await all(m)
  assert.deepEqual([...new Set(named.map((e) => m.state.duties[e.ref].kind))].sort(), ['class-on', 'profile'])
  for (const e of named) assert.deepEqual([e.work, e.contactId], ['duty', m.state.duties[e.ref].contactId])
  const stars = await all(await stock(3, { groups: 1 }))
  assert.deepEqual(stars.map((e) => [e.work, e.contactId]).sort(), ['groupStar', 'star'].flatMap((w) => [0, 1, 2].map((i) => [w, contactOf(i)])))
  const d = await prompted(2), prompts = (await all(d)).filter((e) => e.work === 'prompt')
  assert.equal(prompts.length, 2)
  for (const e of prompts) { assert.ok(d.state.prompts[e.ref].contactId); assert.equal(e.contactId, d.state.prompts[e.ref].contactId) }
  const g = await merging(1, 0)
  assert.deepEqual((await all(g)).map((e) => [e.work, e.contactId]), [['duty', undefined]])
  // an id merged into another entry names that entry; one that no entry has, none
  const k = await quiet(2, { retries: 2 }), [first, second] = Object.values(k.state.outbox)
  k.state.contacts[contactOf(0)].aliases.push('earlier')
  first.recipient.contactId = 'earlier'; second.recipient.contactId = 'member:somebody'
  assert.deepEqual((await all({ ...k, invariants: false })).map((e) => e.contactId), [contactOf(0), undefined])
})

/** A displayer of one encounter whose request stands, with `n` requests more of records on tuples that are gone. */
async function prompted (n) {
  const A = await person(0xc1), B = await person(0xc2)
  const { bundle } = await scanned(A, B, PT0)
  await B.h.receive(bundle.envelope, PT0 + 1000)
  let state = structuredClone(await B.read())
  for (let t = PT0 + 2000; ; t += 1000) { const r = await B.h.resume(t); state = structuredClone(await B.read()); if (r.outbound.length === 0) break }
  const [id, p] = Object.entries(state.prompts).find(([k]) => k.startsWith('encounter:'))
  const record = state.encounter.records[id.slice('encounter:'.length)]
  for (let i = 0; i < n; i++) {
    const own = 'dead' + i
    state.encounter.records[own] = { ...structuredClone(record), own, label: `gone/${i}` }
    state.prompts['encounter:' + own] = { ...p, id: 'encounter:' + own }
  }
  return { state, when: state.lastWhen + 1000, keys: B.keys, invariants: false }
}

test('what a piece changes beside its own row is counted with it: the duty a give-up opens, the acknowledgements a merge renames', T, async () => {
  // twenty probes past the horizon, each of one chunk: an item, and the duty of a fresh one
  const s = await quiet(20, { probe: () => true })
  const H0 = await holder(s.state, 'sent', { budget: ALL })
  await H0.h.resume(s.when)
  const commits = [], late = s.when + 9 * DAY
  const H = await holder(await H0.read(), 'late', { budget: { bytes: Infinity, rows: 10 }, bound: { says: { bytes: Infinity, rows: Infinity }, commits } })
  const res = await run(H, late)
  assert.equal(failed(res.state), 20)
  assert.ok(commits.every((c) => c.rows <= 10 + 2 + 3), `rows a commit: ${commits.map((c) => c.rows)}`)
  // three merges, each with ten stored acknowledgements that follow the contact
  const m = await merging(3, 10), sizes = []
  const M = await holder(m.state, 'merge', { budget: { bytes: Infinity, rows: 12 }, bound: { says: { bytes: Infinity, rows: Infinity }, commits: sizes } })
  const got = await run(M, m.when)
  assert.equal(got.events.filter((e) => e.type === 'contact.merged').length, 3)
  assert.deepEqual(got.rounds.map((x) => x.r.events.filter((e) => e.type === 'contact.merged').length).filter(Boolean), [1, 1, 1], `one merge a round: ${sizes.map((x) => x.rows)}`)
})

/** `pairs` merge duties, each of two contacts that show one anchor, with `acks` stored acknowledgements to the one that goes. */
async function merging (pairs, acks) {
  const s = await quiet(2 * pairs, { acks: 1 }), st = structuredClone(s.state)
  const [[d0, e0]] = Object.entries(st.effects).filter(([d]) => d.startsWith('uEiAck'))
  delete st.effects[d0]
  for (let k = 0; k < pairs; k++) {
    const ids = [contactOf(2 * k), contactOf(2 * k + 1)], head = st.relationships[relOf(2 * k)].tuples[0].counterpartAnchor
    ids.forEach((c, j) => { const r = st.relationships[relOf(2 * k + j)]; st.contacts[c].pos = st.entryOrder.nextPos; st.entryOrder.nextPos = String(BigInt(st.entryOrder.nextPos) + 1n); st.contacts[c].status = 'admitted'; st.contacts[c].anchorHead = head; r.heldCounterpartHead = head; r.firstVerified = '1' })
    const id = `merge:${ids.join('|')}`
    st.duties[id] = { kind: 'merge', v: 1, id, entryIds: ids, relId: relOf(2 * k), witness: { heads: { [ids[0]]: head, [ids[1]]: head }, superseded: { [ids[0]]: [], [ids[1]]: [] } } }
    const u = st.relationships[relOf(2 * k + 1)].tuples[0]
    for (let i = 0; i < acks; i++) {
      const d = `uEiMerge${k}x${i}`
      st.effects[d] = { ...structuredClone(e0), ack: { ...structuredClone(e0.ack), digest: d + 'Ack', recipient: { ...e0.ack.recipient, contactId: ids[1], rkid: u.rkid, keyAgreement: u.counterpartKeyAgreement }, envelope: { ...e0.ack.envelope, rkid: u.counterpartKeyAgreement }, nextAttemptAt: s.when + DAY } }
    }
  }
  return { state: st, when: s.when }
}

// ── more than one commit carries ───────────────────────────────────────

const SMALL = { bytes: 400_000, rows: 400 }
const oversized = (res) => res.events.filter((e) => e.type === 'work.oversized').map((e) => [e.work, e.contactId])

test('a counterpart that lets its row grow to what one commit carries does not stop the resume: everybody else gets what the resume owes, the transport is open, the host is told once, no resume is due at once for it; and when the row is small again the rest goes out', T, async () => {
  const s = await stock(10, { open: 1, groups: 1, trusted: () => true }), bad = 3
  const whole = await run(await holder(s.state, 'whole', { budget: ALL }), s.when)
  const owed = (res) => { const m = {}; for (const o of res.out) (m[o.recipient.contactId] ??= []).push(o.type.slice(TASK.length)); return m }
  const commits = [], refused = []
  const H = await holder(s.state, 'stopped', { bound: { says: SMALL, commits, refused } })
  const row = await grown(H, bad, SMALL.bytes, s.when)
  assert.ok(await row.size() > SMALL.bytes * 0.98, `${await row.size()} bytes`)
  refused.length = 0
  const res = await run(H, s.when)
  rounds('the others', res, 6)
  const want = owed(whole), got = owed(res)
  for (const c of Object.keys(want)) assert.deepEqual(got[c] ?? [], c === contactOf(bad) ? [] : want[c], c)
  assert.deepEqual(oversized(res), ['duty', 'star', 'groupStar'].map((w) => [w, contactOf(bad)]))
  assert.equal(refused.length, 0, 'found by the estimate: the store refused nothing')
  assert.ok(commits.every((c) => c.bytes <= SMALL.bytes))
  // nothing more is said of it, and it is not due at once: again after a day at the latest
  for (let i = 1; i <= 3; i++) {
    const r = await H.h.resume(s.when + i)
    assert.deepEqual([r.outbound, r.events, r.nextDueAt > s.when + i], [[], [], true])
  }
  // a day later it is tried again, without a word, and stays; a fresh opening says it once more
  const later = await run(H, s.when + DAY + 1)
  assert.deepEqual(oversized(later), [])
  assert.equal(later.out.some((o) => o.recipient.contactId === contactOf(bad) && !o.type.includes('delivery-ack')), false)
  await H.reopen()
  const fresh = await run(H, s.when + DAY + 2)
  assert.equal(oversized(fresh).length, 3)
  // the counterpart begins its star anew: the row is small, the reception names the time, the rest goes out
  const small = await row.replace()
  assert.equal(small.nextDueAt, (await H.read()).lastWhen)
  const rest = await run(H, s.when + DAY + 3)
  assert.deepEqual(rest.out.filter((o) => o.attempt === 1 && o.recipient.contactId === contactOf(bad) && !o.type.includes('ack')).map((o) => o.type.slice(TASK.length)), want[contactOf(bad)])
  assert.deepEqual(oversized(rest), [])
})

test('what a resume sets aside is all it passes over: removing another contact whose id the grown row holds is refused, and so is that contact\'s mapping; the resume completes and the transport stays open; once the row is small both go through', T, async () => {
  // the piece set aside before the first one taken, and after it: the star's view, a row that another piece's commit
  // writes too, is no reason to try the piece again at once (every round made progress: `rounds`)
  for (const bad of [0, 3]) {
    const s = await stock(6, { open: 1 }), other = 2, comes = 5
    const H = await holder(s.state, `names-${bad}`, { bound: { says: SMALL } })
    const row = await grown(H, bad, SMALL.bytes, s.when, { names: [await selfOf(other), await selfOf(comes)] }), st = await H.read()
    assert.deepEqual(st.relationships[relOf(bad)].tuples[0].starIn.accepted.matches, [contactOf(other)])
    const P = await peer(comes)
    assert.equal((await P.h.trust('hub', { when: s.when, actId: 'trust' })).ok, true)
    const mapping = (await P.h.resume(s.when)).outbound.find((o) => o.type === MAPPING)
    const before = await H.read()
    await assert.rejects(H.h.depart(contactOf(other), { when: s.when + 1, actId: 'remove' }), { code: 'store-capacity' })
    await assert.rejects(H.h.receive(mapping.envelope, s.when + 1), { code: 'store-capacity' })
    assert.equal(differs(JSON.stringify(before), JSON.stringify(await H.read())), null, 'and nothing of either stands')
    const res = await run(H, s.when + 1)
    rounds('the resume', res, 6)
    assert.ok(oversized(res).length > 0 && oversized(res).every(([, c]) => c === contactOf(bad)))
    assert.ok(new Set(res.out.map((o) => o.recipient.contactId)).size >= 4)
    await row.replace()
    assert.equal((await H.h.receive(mapping.envelope, s.when + 2)).disposition, 'unique')
    assert.equal((await H.h.depart(contactOf(other), { when: s.when + 2, actId: 'remove' })).ok, true)
  }
})

test('a piece that fits a commit of its own but not beside the others waits for the next resume, and goes there', T, async () => {
  for (const bad of [0, 4, 8]) {
    const s = await stock(9, { groups: 1 }), commits = [], refused = []
    const H = await holder(s.state, 'beside', { bound: { says: SMALL, commits, refused } })
    await grown(H, bad, 340_000, s.when)
    commits.length = 0
    const res = await run(H, s.when)
    rounds(`contact ${bad}`, res, 8)
    assert.deepEqual([oversized(res), refused.length], [[], 0])
    assert.equal(issued(res.out, STAR).length, 9)
    assert.equal(issued(res.out, GSTAR).length, 9)
    assert.ok(commits.every((c) => c.bytes <= SMALL.bytes) && commits.some((c) => c.bytes > 330_000))
    assert.ok(res.rounds.length > 1)
  }
})

test('a give-up that does not fit beside the round leaves no trace in it: its item, its event and the duty its failure sets anew come together in the next', T, async () => {
  const s = await quiet(5, { probe: () => true }), H0 = await holder(s.state, 'sent', { budget: ALL })
  await H0.h.resume(s.when)
  // a give-up is two rows, the item and the duty of a fresh probe: two fit beside each other, a third does not
  const H = await holder(await H0.read(), 'late', { budget: ALL, bound: { says: { bytes: Infinity, rows: 5 }, holds: ALL } })
  const was = await H.read(), res = await run(H, s.when + 9 * DAY)
  const at = (st) => Object.entries(st.outbox).filter(([, o]) => o.history.at(-1).status === 'failed').map(([d]) => d)
  const known = new Set(), each = []
  for (const { r, state } of res.rounds) {
    const now = at(state).filter((d) => !known.has(d))
    now.forEach((d) => known.add(d))
    assert.deepEqual(r.events.filter((e) => e.type === 'delivery.status' && e.status === 'failed').map((e) => e.digest).sort(), now.sort(), 'an item that ended is announced by the resume that ended it')
    each.push(now.length)
  }
  assert.deepEqual(each.slice(0, 3), [2, 2, 1])
  // and the duty of each: every tuple sent its probe anew
  assert.deepEqual(Object.values(res.state.relationships).map((r) => r.tuples[0].probeOut.seq), Array(5).fill('2'))
  // the state after the first round: two items ended and their two duties set anew, all others as they were
  const first = res.rounds[0].state, other = (map) => Object.keys(was[map]).filter((k) => JSON.stringify(was[map][k]) !== JSON.stringify(first[map][k])).sort()
  assert.deepEqual(other('outbox'), at(first).sort())
  assert.deepEqual(other('duties'), at(first).map((d) => was.outbox[d].recipient.rkid).map((k) => Object.values(was.duties).find((x) => Object.values(was.relationships).some((r) => r.tuples[0].rkid === k && r.tuples[0].ownPairLabel === x.tuple)).id).sort())
})

test('where nothing else is due, the resume names the time a piece set aside is tried again, and it is tried then', T, async () => {
  const s = await stock(1, { open: 0 }), H = await holder(s.state, 'daily', { bound: { says: { bytes: 1, rows: 1 }, holds: ALL } })
  const r = await H.h.resume(s.when)
  assert.deepEqual([oversized(r), r.nextDueAt], [[['star', contactOf(0)], ['groupStar', contactOf(0)]], s.when + ASIDE_AGAIN])
  assert.equal((await H.h.resume(s.when + HOUR)).nextDueAt, s.when + ASIDE_AGAIN, 'not a day after every resume')
  assert.equal((await H.h.resume(s.when + ASIDE_AGAIN)).nextDueAt, s.when + 2 * ASIDE_AGAIN, 'tried, and set aside again')
})

test('a duty set aside that a full round does not come to, on the day it is tried again, is not announced anew: it was not tried', T, async () => {
  const bad = 0, s = await quiet(4, { probe: (i) => i === bad, retries: 5 })
  // a retry is one row, a probe three
  const H = await holder(s.state, 'unvisited', { budget: ONE, bound: { says: { bytes: Infinity, rows: 2 }, holds: ALL } })
  assert.deepEqual(oversized(await run(H, s.when)), [['duty', contactOf(bad)]])
  // the retries come first, one a round
  const later = await run(H, s.when + 2 * DAY)
  assert.ok(later.rounds.length > 2 && later.rounds[0].r.outbound.length === 1, `${later.rounds.length} rounds`)
  assert.deepEqual(oversized(later), [])
})

// ── a row of a piece set aside changes in a round that has passed the piece ──
// Whoever changes it (a merge that renames, a failure handler, a later duty or sweep), and whether the piece was set
// aside by the estimate or because the store refused it: the next resume tries it, so this one is due at once.

/** the two ways a piece is too large: the capacity says so, or the store refuses what the capacity let through (it
 *  counts the head and the time of a commit beside its pieces, two rows) */
const TIGHT = { 'the estimate': (now) => ({ says: now, holds: ALL }), 'the store': (now) => ({ says: { bytes: Infinity, rows: 4000 }, holds: { bytes: Infinity, get rows () { return now.rows + 2 } } }) }
const wide = (now) => Object.assign(now, { bytes: Infinity, rows: Infinity })

test('a merge renames an acknowledgement and a document that stand set aside: both are due at once, not a day after they were set aside', T, async () => {
  for (const [what, bound] of Object.entries(TIGHT)) for (const kind of ['ack', 'document']) {
    const m = await merging(1, 1), [d] = Object.keys(m.state.effects), ack = m.state.effects[d].ack, late = m.when + 40_000_000
    if (kind === 'ack') ack.nextAttemptAt = late
    else {
      m.state.outbox.uEiAside = { type: TASK + 'message/0.1', threadId: ack.threadId, recipient: ack.recipient, envelope: ack.envelope, attempt: 1, history: [{ status: 'submitted', at: m.when, attempt: 1 }], nextAttemptAt: late }
      Object.assign(ack, { sent: true, sentBy: 'accepted' }); delete ack.nextAttemptAt
    }
    const row = (st) => (kind === 'ack' ? st.effects[d].ack : st.outbox.uEiAside), now = { bytes: Infinity, rows: 0 }
    const H = await holder(m.state, 'renamed', { bound: bound(now) }), at = `${what}, ${kind}`
    assert.deepEqual(oversized(await run(H, m.when)).map(([w]) => w), ['duty'], at)
    assert.deepEqual(oversized(await run(H, late)).map(([w]) => w), [kind], at)
    wide(now)
    const when = m.when + DAY, r = await H.h.resume(when), st = await H.read()
    assert.deepEqual([Object.keys(st.contacts).length, row(st).recipient.contactId, row(st).attempt], [1, contactOf(0), 1], `${at}: merged and renamed, not yet tried`)
    assert.equal(r.nextDueAt, when, at)
    const next = await H.h.resume(when)
    assert.deepEqual([row(await H.read()).attempt, next.outbound.length, next.nextDueAt > when], [2, 1, true], at)
  }
})

test('two entries merged by a person: the acknowledgement that stood set aside is due at once from the act', T, async () => {
  const m = await quiet(2, { acks: 1 }), now = { bytes: Infinity, rows: 0 }
  const [ack] = Object.entries(m.state.effects).filter(([k]) => k.startsWith('uEiAck')).map(([, e]) => e.ack)
  assert.equal(ack.recipient.contactId, contactOf(0))
  const H = await holder(m.state, 'by hand', { bound: { says: now, holds: ALL } })
  assert.deepEqual(oversized(await run(H, m.when)).map(([w]) => w), ['ack'])
  wide(now)
  const r = await H.h.merge([contactOf(0), contactOf(1)], { when: m.when + HOUR, actId: 'merge' })
  assert.deepEqual([r.ok, r.nextDueAt], [true, m.when + HOUR])
  assert.deepEqual((await H.h.resume(m.when + HOUR)).outbound.map((o) => [o.digest, o.recipient.contactId]), [[ack.digest, contactOf(1)]])
})

test('a give-up sets a duty anew that stands set aside: it is due at once', T, async () => {
  for (const [what, bound] of Object.entries(TIGHT)) {
    const s = await quiet(1, { probe: () => true }), H0 = await holder(s.state, 'sent', { budget: ALL })
    await H0.h.resume(s.when)
    const [horizon] = Object.values((await H0.read()).outbox).map((o) => o.history[0].at + 7 * DAY), now = { bytes: Infinity, rows: 0 }
    const H = await holder(await H0.read(), 'anew', { bound: bound(now) })
    assert.deepEqual(oversized(await run(H, horizon - HOUR)).map(([w]) => w), ['duty'], what)
    wide(now)
    const r = await H.h.resume(horizon)
    assert.deepEqual([failed(await H.read()), r.outbound.length, r.nextDueAt], [1, 0, horizon], what)
    assert.equal((await H.h.resume(horizon)).outbound.length, 1, `${what}: the fresh probe`)
  }
})

test('where the resumes of one time end, one more at that time finds nothing to do, also with all the room there is: no row of a piece set aside changed after the piece was last tried', T, async () => {
  let asides = 0
  for (const [what, bound] of Object.entries(TIGHT)) for (const rows of [1, 2, 3, 4]) for (let seed = 1; seed <= 6; seed++) {
    const d = draws(seed), n = 1 + d(4)
    const s = seed === 6 ? await merging(2, 2) : await stock(n, { open: d(2), groups: d(2), trusted: d(2) ? () => true : () => false, image: [undefined, 0][d(2)], probe: d(3) ? () => true : () => false, retries: d(4), late: d(3), acks: d(4), lateAcks: d(3) })
    if (seed === 6) for (const e of Object.values(s.state.effects)) e.ack.nextAttemptAt = s.when
    const now = { bytes: Infinity, rows }, H = await holder(s.state, 'ends', { bound: bound(now) })
    const res = await run(H, s.when, { limit: 300 }), before = jcs(await H.read()), name = `${what}, ${rows} rows, seed ${seed}`
    asides += oversized(res).length
    wide(now)
    const more = await H.h.resume(s.when)
    assert.deepEqual([more.outbound.map((o) => o.type), more.nextDueAt], [[], res.nextDueAt], name)
    assert.equal(differs(before, jcs(await H.read())), null, name)
  }
  assert.ok(asides > 50, `${asides} pieces set aside`)
})

test('a duty that is set aside after what it counted filled the room is due in its own time, not at once', T, async () => {
  const made = await handOver(), { when, keys } = made, state = structuredClone(made.state)
  // nothing but duties: no star, no acknowledgement
  for (const c of Object.values(state.contacts)) Object.assign(c.settings, { star: 'off', groupStar: 'off' })
  for (const e of Object.values(state.effects)) if (e.ack && !e.ack.sent) { Object.assign(e.ack, { sent: true, sentBy: 'accepted' }); delete e.ack.nextAttemptAt }
  const H = await holder(state, 'counted', { keys, bound: { says: { bytes: 1, rows: 1 }, holds: ALL } })
  const r = await H.h.resume(when)
  assert.ok(r.events.some((e) => e.type === 'work.oversized' && e.ref === 'recognition'), JSON.stringify(r.events))
  assert.ok(r.nextDueAt > when, 'everything owed stands aside, so nothing is due at once')
})

test('the store refuses what the estimate let through: the resume is formed again with less, down to one piece, sets aside what is refused alone, and the transport opens', T, async () => {
  const s = await stock(8, { groups: 1, retries: 3, acks: 2 }), bad = 2
  const whole = await run(await holder(s.state, 'whole', { budget: ALL }), s.when)
  // it says ten times what it takes: every full round is refused, and the large row even alone
  const holds = { bytes: 60_000, rows: 400 }, commits = [], refused = []
  const H = await holder(s.state, 'lie', { bound: { says: { bytes: 600_000, rows: 4000 }, holds, commits, refused } })
  await grown(H, bad, holds.bytes, s.when)
  refused.length = 0
  const res = await run(H, s.when)
  rounds('refused', res, whole.out.length + 2)
  assert.ok(refused.length >= 3, `${refused.length} refused`)
  assert.deepEqual(oversized(res).sort(), [['groupStar', contactOf(bad)], ['star', contactOf(bad)]])
  assert.equal(res.out.filter((o) => !o.type.includes('ack')).length, whole.out.filter((o) => !o.type.includes('ack')).length - 2)
  // it stands: the next resume does not try it, and nothing is refused
  refused.length = 0
  const r = await H.h.resume(s.when + 1)
  assert.deepEqual([r.outbound.length, r.events.length, refused.length, (await H.h.pendingTransport(s.when + 1)).ok], [0, 0, 0, true])
  // a resume starts with the whole budget, whatever was refused before it
  Object.assign(holds, { bytes: 600_000 })
  const whole2 = await run(H, s.when + HOUR)
  assert.ok(whole2.out.length > 5 && whole2.rounds.length === 1, `${whole2.out.length} documents in ${whole2.rounds.length} rounds`)
  // a refusal that no smaller commit avoids stays what it was: the resume throws, and the transport is shut
  const none = await holder(s.state, 'none', { bound: { says: SMALL, holds: { bytes: 10, rows: 1 } } })
  await assert.rejects(none.h.resume(s.when), { code: 'store-capacity' })
  assert.equal((await none.h.pendingTransport(s.when)).code, 'not-resumed')
})

test('the start of the recognition register that no commit carries leaves the resume whole: the phase stays pending, what is owed goes out, the transport opens, and it starts once a commit carries it; what the earlier rule left is never passed over, there the resume throws', T, async () => {
  const s = await stock(20, { retries: 2 }), state = { ...structuredClone(s.state), recognition: { phase: 'pending' } }
  const says = { bytes: 400_000, rows: 15 }, refused = [], commits = []
  const H = await holder(state, 'start', { bound: { says, commits, refused } })
  const res = await run(H, s.when)
  rounds('the start refused', res, 60)
  assert.ok(refused.length >= 1 && refused.every((r) => r.rows > says.rows), 'the store refused the start, and nothing else')
  assert.equal(refused.length, res.rounds.length, 'every resume tries it')
  assert.equal(res.state.recognition.phase, 'pending')
  const want = await run(await holder(state, 'whole', { budget: ALL }), s.when)
  assert.equal(want.state.recognition.phase, 'active')
  assert.equal(issued(res.out, STAR).length, 20)
  assert.equal(res.out.length, want.out.filter((o) => !o.type.includes('continuity')).length)
  assert.ok(res.nextDueAt <= s.when + DAY)
  Object.assign(says, { rows: 2000 })
  const later = await H.h.resume(s.when + 1)
  assert.equal(later.nextDueAt > s.when + 1, true)
  assert.equal((await H.read()).recognition.phase, 'active')
  // the duties of the earlier rule's mapping, more than one commit takes away
  const old = structuredClone(state)
  for (const r of Object.values(old.relationships)) { const tuple = r.tuples[0].ownPairLabel, id = `continuity:mapping:${tuple}`; old.duties[id] = { kind: 'continuity', v: 1, id, relId: r.id, tuple, step: 'mapping' } }
  const O = await holder(old, 'settle', { bound: { says: { bytes: 400_000, rows: 15 } } })
  await assert.rejects(O.h.resume(s.when), { code: 'store-capacity' })
  assert.equal((await O.h.pendingTransport(s.when)).code, 'not-resumed')
  assert.deepEqual(Object.keys((await O.read()).duties).sort(), Object.keys(old.duties).sort())
})

test('where nothing else is owed, a start that no commit carries is due again a day later', T, async () => {
  const s = await quiet(20), state = { ...structuredClone(s.state), recognition: { phase: 'pending' } }
  const H = await holder(state, 'daily start', { bound: { says: { bytes: 400_000, rows: 15 } } })
  assert.equal((await H.h.resume(s.when)).nextDueAt, s.when + DAY)
})

test('a clock set back by exactly the day after which a refused start is tried again: that time is a deadline, not work that is due at once, and resumes at one time end', T, async () => {
  const s = await quiet(20), state = { ...structuredClone(s.state), recognition: { phase: 'pending' } }
  const H = await holder(state, 'a day back', { bound: { says: { bytes: 400_000, rows: 15 } } })
  await H.h.resume(s.when)
  const back = s.when - DAY
  assert.equal((await H.read()).lastWhen, back + DAY)
  assert.deepEqual([(await H.h.resume(back)).nextDueAt, (await H.h.resume(back)).nextDueAt], [back + DAY, back + DAY])
})

test('a clock set back: while work is left the resume is due at the time the caller gave, not at the later one the holder keeps', T, async () => {
  const s = await stock(8, { groups: 1 })
  const whole = await run(await holder(s.state, 'whole', { budget: ALL }), s.when)
  const H = await holder(s.state, 'clock', { budget: { bytes: 20_000, rows: Infinity } })
  let now = s.when, documents = 0, k = 0, r
  // the app's loop: again while what is due is not in its future
  do {
    r = await H.h.resume(now)
    documents += r.outbound.length
    if (++k === 1) now -= 3 * HOUR
    else if (r.nextDueAt <= now) assert.equal(r.nextDueAt, now)
  } while (r.nextDueAt <= (k === 1 ? s.when : now))
  assert.ok(k > 3, `${k} resumes`)
  assert.equal(documents, whole.out.length)
})
