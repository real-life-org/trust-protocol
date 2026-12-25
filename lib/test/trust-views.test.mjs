#!/usr/bin/env node
// The views of the star and the group star stand once in the state (codec 17, `trustViews`): a sender side names
// its baseline and every salt in flight by the digest of the view, and the content is kept once under that
// digest, for every tuple and salt that names it.
//
// - What a holder does is what it did while every sender side kept its own copies: the stocks a library of
//   codec 16 wrote (fixtures/views-v16/flows.json) are opened through the migration and every flow of
//   views-flows.mjs is run from them; what it leaves is what that library left. The same flows from stocks today's
//   library builds leave the same. Among them: an answer completes a salt, a late one too, before a tick and after
//   it; an entry is renamed between a salt and its answer; a contact is removed with salts in flight; the group
//   star, whose view differs by recipient, beside the star.
// - The table: what a sender side names stands; a view nobody names any more may stay, and goes with the tick.
// - The room of a resume counts the row of a new view once, however many recipients name it, and a piece is
//   taken whole: the relationship, its documents and the view it names, or nothing.
// - Sizes: 50 contacts that never answer, the app opened every day for 98 days, keep one view of each kind; an
//   admission among 300 contacts writes one view and 300 small rows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeState, encodeState, trustModule } from '../dist/internal.js'
import { jcs } from '../dist/core.js'
import { diff } from '../dist/rows-diff.js'
import { oneValue } from '../dist/engine-persistence.js'
import { ResumeRoom, budgetOf } from '../dist/resume-room.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { VIEWS_SWEPT, starView, viewDeadlines, viewDigest } from '../dist/trust/star.js'
import { InMemoryStore } from '../dist/testing.js'
import { HUB, fixedEntropy, tapped } from './delta-stock.mjs'
import { ALL, DAY, HOUR, admit, contactOf, holder, hubKeys, relOf, run, stock } from './resume-budget-fixture.mjs'
import { state } from './star-fixture.mjs'
import { STOCKS, FLOWS, frozen, thawed, outcomeOf } from './views-flows.mjs'
import { inlined, tabled } from './views-form.mjs'

const T = { timeout: 600_000 }
const RECORDED = JSON.parse(readFileSync(new URL('./fixtures/views-v16/flows.json', import.meta.url), 'utf8')).stocks
const RECORD = { bytes: RECORD_LIMITS.commitBytes, rows: RECORD_LIMITS.commitRows }
const bytes = (x) => Buffer.byteLength(jcs(x))
const tuplesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
/** the digests the sender sides of a state name, by kind (said here from the state alone) */
const named = (s) => {
  const of = (side) => new Set(tuplesOf(s).flatMap((t) => [t[side].snapshotDigest, ...Object.values(t[side].inflight).map((f) => f.viewDigest)]).filter((d) => d !== null))
  return { star: of('starOut'), groupStar: of('groupStarOut') }
}
/** what holds of every state of codec 17: every view named stands, every view stands under its digest */
function stands (s, what) {
  const n = named(s)
  for (const kind of ['star', 'groupStar']) {
    for (const d of n[kind]) assert.ok(Object.hasOwn(s.trustViews[kind], d), `${what}: the ${kind} view ${d} a sender side names stands`)
    for (const [d, v] of Object.entries(s.trustViews[kind])) assert.equal(viewDigest(v), d, `${what}: a ${kind} view under its digest`)
  }
  return n
}
/** the views nobody names (of a state that stands) */
const unnamed = (s, what = 'the state') => { stands(s, what); return unnamedIn(s) }
const unnamedIn = (s) => { const n = named(s); return ['star', 'groupStar'].flatMap((k) => Object.keys(s.trustViews[k]).filter((d) => !n[k].has(d)).map((d) => `${k} ${d}`)) }
const same = (a, b, what) => assert.equal(jcs(a) === jcs(b), true, `${what}: ${jcs(a).slice(0, 600)} against ${jcs(b).slice(0, 600)}`)

// ── the flows, from the stocks of codec 16 and from today's ────────────

test('the stocks a library of codec 16 wrote hold what the flows need: baselines, two salts in flight under views of their own, views that name a renamed entry, the group star under two views', () => {
  for (const [name, { world }] of Object.entries(RECORDED)) for (const p of Object.values(world.persons)) assert.deepEqual([p.state.codec, Object.hasOwn(p.state, 'trustViews')], [16, false], name)
  const sidesOf = (stock, rel) => RECORDED[stock].world.persons.A.state.relationships[rel].tuples[0]
  const members = (v) => v.map((p) => p.member)
  assert.deepEqual([sidesOf('fresh', 'r-B').starOut.snapshot, sidesOf('fresh', 'r-B').starOut.inflight], [null, {}])
  for (const rel of ['r-B', 'r-B2', 'r-C']) {
    assert.deepEqual(members(sidesOf('baseline', rel).starOut.snapshot), ['B', 'C'], `baseline ${rel}`)
    const o = sidesOf('flights', rel).starOut
    assert.deepEqual([o.hwm, Object.keys(o.inflight), new Set([o.snapshotDigest, o.inflight[2].viewDigest, o.inflight[3].viewDigest]).size], ['1', ['2', '3'], 3], `flights ${rel}: a baseline and two salts, three views`)
  }
  assert.deepEqual([sidesOf('baseline', 'r-B').groupStarOut.snapshot[0].mode, sidesOf('baseline', 'r-C').groupStarOut.snapshot[0].mode], ['sealed', 'digest'], 'the group star differs by recipient')
  assert.deepEqual(Object.keys(RECORDED.renamed.world.persons.A.state.contacts).sort(), ['B2', 'C'])
  for (const rel of ['r-B2', 'r-C']) {
    const o = sidesOf('renamed', rel).starOut
    assert.deepEqual([members(o.snapshot), members(o.inflight[2].view)], [['B2', 'C'], ['B2', 'C']], `renamed ${rel}: the baseline and the salt in flight name the entry as it is called now`)
  }
  // what the library of codec 16 left, in the cases the flows are named for
  const left = (stock, flow) => RECORDED[stock].left[flow]
  assert.deepEqual(left('baseline', 'an entry renamed').said, { contacts: ['B2', 'C'], departed: 1, issued: [] }, 'a rename issues no salt')
  assert.deepEqual(left('flights', 'salt 3 given up, a day passes, then its answers come').said.events, Array(3).fill('delivery.status delivered true'), 'the late answers')
  assert.deepEqual(left('flights', 'salt 3 given up, a day passes, then its answers come').sides['r-C'][0].star.hwm, '3', 'a late answer completes')
  assert.deepEqual(left('flights', 'an entry renamed between a salt and its answer').sides['r-C'][0].star.baseline.map((p) => p.member), ['B2', 'C'])
})

for (const [stock, flows] of Object.entries(FLOWS)) {
  test(`stock "${stock}": opened from codec 16, every sender side names what it held; every flow leaves what the library of codec 16 left, from that stock and from the one today's library builds`, T, async () => {
    const { world, left } = RECORDED[stock]
    assert.deepEqual(Object.keys(left).sort(), Object.keys(flows).sort(), 'a recorded outcome for every flow')
    // the migration, on every person's state: the views tabled, nothing else
    const opened = await thawed(world)
    for (const [n, p] of Object.entries(world.persons)) {
      const s = await state(opened[n])
      assert.equal(s.codec, 17, n)
      same(JSON.parse(encodeState(s)), tabled({ ...p.state, codec: 17 }), `${n}: the stock as codec 17 keeps it`)
      assert.deepEqual(unnamed(s, n), [], `${n}: the migration writes no view nobody names`)
    }
    for (const [name, flow] of Object.entries(flows)) {
      for (const [from, start] of [['the stock of codec 16', () => thawed(world)], ['today\'s stock', async () => thawed(await frozen(await STOCKS[stock]()))], ['today\'s stock, its holders as they ran', () => STOCKS[stock]()]]) {
        const w = await start()
        const what = `${name}, from ${from}`
        const got = await outcomeOf(w, await flow(w))
        same(got, left[name], what)
        // the table after it: what is named stands; a tick leaves exactly that
        const s = await state(w.A)
        stands(s, what)
        assert.equal(decodeState(encodeState(s)).codec, 17, `${what}: the state reads back`)
        await w.A.holder.tick(s.lastWhen + 1)
        const after = await state(w.A)
        stands(after, `${what}, after a tick`)
        assert.deepEqual(unnamed(after), [], `${what}: after a tick no view stands that nobody names`)
        same((await outcomeOf(w, got.said)).sides, got.sides, `${what}: the tick changes no sender side`)
      }
    }
  })
}

test('a view nobody names any more stays until the tick: removing the one contact a group star view went to leaves it standing, the state valid; the tick takes it, and the star\'s earlier view with it once its last salt is answered', T, async () => {
  const w = await STOCKS.baseline()
  const before = await state(w.A)
  assert.deepEqual([Object.keys(before.trustViews.star).length, Object.keys(before.trustViews.groupStar).length], [1, 2], 'one star view for three recipients, two group star views')
  const toC = before.relationships['r-C'].tuples[0].groupStarOut.snapshotDigest
  assert.equal((await w.A.holder.act('trust.depart', { contactId: 'C' }, before.lastWhen + 1, { actId: 'gone' })).ok, true)
  const s = await state(w.A)
  assert.deepEqual(unnamed(s, 'removed'), [`groupStar ${toC}`], 'the view toward C stands, named by nobody')
  assert.equal(decodeState(encodeState(s)).trustViews.groupStar[toC].length, 1, 'and the state is one the codec takes')
  // the changed star goes out: the earlier view is the baseline still
  const out = (await w.A.holder.resume(s.lastWhen + 1)).outbound
  const mid = await state(w.A)
  assert.equal(Object.keys(mid.trustViews.star).length, 2, 'the baseline\'s view and the one in flight')
  await w.A.holder.tick(mid.lastWhen + 1)
  const ticked = await state(w.A)
  assert.deepEqual([unnamed(ticked, 'ticked'), Object.hasOwn(ticked.trustViews.groupStar, toC), Object.keys(ticked.trustViews.star).length], [[], false, 2], 'the tick takes the unnamed view and nothing a salt in flight or a baseline names')
  await w.net.deliver(out, ticked.lastWhen + 1)
  const done = await state(w.A)
  assert.equal(unnamed(done, 'answered').length, 1, 'the earlier star view, named by nobody after the answers')
  await w.A.holder.tick(done.lastWhen + 1)
  const end = await state(w.A)
  assert.deepEqual([unnamed(end), Object.keys(end.trustViews.star).length, Object.keys(end.trustViews.groupStar).length], [[], 1, 1])
})

// ── what one tick takes ────────────────────────────────────────────────

const nextHour = (t) => (Math.floor(t / HOUR) + 1) * HOUR

test('more views that nobody names than a commit carries rows (a state the codec takes): a tick takes VIEWS_SWEPT of them, in the order of their digests, the star\'s first; while one stands the module names the next full hour and the resume a time no later, and a host that ticks when it is due ends with none; every view a baseline or a salt in flight names stands throughout, the star\'s and the group star\'s; then the module names nothing', T, async () => {
  assert.ok(VIEWS_SWEPT <= RECORD_LIMITS.commitRows / 4, 'a tick takes at most a quarter of the rows a commit carries')
  // a stock with a group, the star and the group star in flight toward both, and a baseline toward the first
  const st = await stock(2, { open: 0, groups: 1 }), H0 = await holder(st.state, 'sent', { budget: ALL })
  await H0.h.resume(st.when)
  const s = structuredClone(await H0.read())
  for (const side of ['starOut', 'groupStarOut']) {
    const o = s.relationships[relOf(0)].tuples[0][side], [salt, f] = Object.entries(o.inflight).at(-1)
    o.hwm = salt; o.snapshotDigest = f.viewDigest; o.inflight = {}
  }
  const kept = named(s)
  assert.ok(kept.star.size >= 1 && kept.groupStar.size >= 1, 'views are named: a baseline and a salt in flight of each kind')
  const stars = 4096, groups = 40
  for (let i = 0; i < stars; i++) { const v = [{ member: 'c0000', head: 'head' + i }]; s.trustViews.star[viewDigest(v)] = v }
  for (let i = 0; i < groups; i++) { const v = [{ group: 'g' + i, mode: 'digest' }]; s.trustViews.groupStar[viewDigest(v)] = v }
  const start = decodeState(encodeState(s))
  const order = [...unnamedIn(start).filter((x) => x.startsWith('star ')).sort(), ...unnamedIn(start).filter((x) => x.startsWith('groupStar ')).sort()]
  assert.equal(order.length, stars + groups)
  const H = await tapped(HUB, start, 'orphans', { logical: true, keys: hubKeys, capture: false })
  let t = st.when + 1, ticks = 0, left = order
  for (;;) {
    // three outcomes: the tick commits, the store refuses it (the failure this test is about), or it fails otherwise
    let outcome
    try { const r = await H.h.tick(t); outcome = r.ok ? 'committed' : 'refused: ' + JSON.stringify(r).slice(0, 200) } catch (e) { if (e.code !== 'store-capacity') throw e; outcome = 'store-capacity: ' + e.message }
    assert.equal(outcome, 'committed', `tick ${ticks + 1} with ${left.length} views left`)
    ticks++
    const now = await H.read()
    stands(now, `after tick ${ticks}`)
    left = left.slice(VIEWS_SWEPT)
    assert.deepEqual(unnamedIn(now).sort(), [...left].sort(), `tick ${ticks} took the next ${VIEWS_SWEPT} in order and no other`)
    const n = named(now)
    for (const k of ['star', 'groupStar']) for (const d of kept[k]) assert.ok(n[k].has(d) && Object.hasOwn(now.trustViews[k], d), `the ${k} view ${d} is named and stands after tick ${ticks}`)
    const due = (await H.h.resume(t)).nextDueAt
    if (!left.length) {
      assert.deepEqual([...viewDeadlines(await H.read(), t)], [], 'nothing is named once no view is left over')
      break
    }
    assert.deepEqual([...viewDeadlines(await H.read(), t)], [nextHour(t)], `while ${left.length} stand, the module names the next full hour`)
    assert.ok(due !== undefined && due > t && due <= nextHour(t), `and the resume a time no later: ${due}`)
    assert.ok(ticks < 100)
    t = due
  }
  assert.equal(ticks, Math.ceil((stars + groups) / VIEWS_SWEPT), 'as many ticks as the bound says')
  const end = await H.read(), again = jcs(end.trustViews)
  await H.h.tick(t + 1)
  assert.equal(jcs((await H.read()).trustViews), again, 'a further tick takes nothing')
})

test('where nothing else is due, the resume names the next full hour while a view nobody names stands, and after the tick that takes the last the time is the one of a holder that never had one', T, async () => {
  const st = await stock(0), s = structuredClone(st.state)
  const n = VIEWS_SWEPT + 5
  for (let i = 0; i < n; i++) { const v = [{ member: 'c0000', head: 'head' + i }]; s.trustViews.star[viewDigest(v)] = v }
  const H = await holder(decodeState(encodeState(s)), 'idle'), C = await holder(st.state, 'idle')
  const t = st.when + 7
  const plain = (await C.h.resume(t)).nextDueAt
  assert.ok(plain === undefined || plain > nextHour(t), `nothing else is due within the hour: ${plain}`)
  assert.equal((await H.h.resume(t)).nextDueAt, nextHour(t), 'before any tick')
  await H.h.tick(t)
  assert.equal(unnamedIn(await H.read()).length, 5)
  assert.equal((await H.h.resume(t)).nextDueAt, nextHour(t), 'five are left')
  const t2 = nextHour(t)
  await H.h.tick(t2); await C.h.tick(t2)
  assert.equal(unnamedIn(await H.read()).length, 0)
  assert.equal((await H.h.resume(t2)).nextDueAt, (await C.h.resume(t2)).nextDueAt, 'none is left: no time of theirs')
})

// ── a piece set aside for its size, and the view another piece wrote ───

/** a stock of two, the group star off, the first relationship holding an accepted star of `m` values */
async function twoWithAccepted (m) {
  const st = await stock(2, { open: 0 }), s = structuredClone(st.state)
  for (const c of Object.values(s.contacts)) c.settings.groupStar = 'off'
  s.relationships[relOf(0)].tuples[0].starIn = { hwm: '1', lowerBound: '0', assembly: null, accepted: { salt: '1', blinded: Array.from({ length: m }, (_, k) => 'u' + Buffer.from(String(k).padStart(32, '0')).toString('base64url')).sort(), matches: [] } }
  const state = decodeState(encodeState(s))
  const view = starView(state), viewRow = Buffer.byteLength(JSON.stringify(view)) + 256
  const wide = { bytes: 1e9, rows: 1e6 }, fresh = await prepared(state, st.when, wide, wide)
  const size = (i) => [...fresh.room.taken.values()].find((a) => a.piece.contactId === contactOf(i)).rows.reduce((n, [, , is]) => n + Buffer.byteLength(JSON.stringify(is)) + 256, 0)
  return { state, when: st.when, viewRow, first: size(0), second: size(1) }
}
const starsTo = (out) => out.filter((o) => o.type.endsWith('star/0.2')).map((o) => o.recipient.contactId)

test('a piece set aside as too large that fits once the view it names stands: the commit of another piece writes the view, and the resume is due at once and sends it', T, async () => {
  const w = await twoWithAccepted(1)
  // the first piece with the view is over the commit, the second is not, and the first without the view is not
  const says = { bytes: w.first - 1, rows: Infinity }
  assert.ok(w.second <= says.bytes && w.first - w.viewRow <= says.bytes, JSON.stringify(w, ['viewRow', 'first', 'second']))
  const H = await holder(w.state, 'fits', { bound: { says, holds: ALL } })
  const r1 = await H.h.resume(w.when)
  assert.deepEqual(starsTo(r1.outbound), [contactOf(1)], 'the first is set aside, the second goes with the view')
  assert.equal(r1.nextDueAt, w.when, 'due at once: what the first would write is smaller by the view that stands now')
  const r2 = await H.h.resume(w.when)
  assert.deepEqual(starsTo(r2.outbound), [contactOf(0)], 'and the next resume sends it')
  assert.notEqual(r2.nextDueAt, w.when)
})

test('a piece set aside as too large also without the view it names: the view written by another piece makes nothing due at once, and no round goes by without progress', T, async () => {
  const w = await twoWithAccepted(400)
  const says = { bytes: w.first - w.viewRow - 1, rows: Infinity }
  assert.ok(w.second <= says.bytes, JSON.stringify(w, ['viewRow', 'first', 'second']))
  const H = await holder(w.state, 'large', { bound: { says, holds: ALL } })
  const res = await run(H, w.when)
  assert.deepEqual(starsTo(res.out), [contactOf(1)])
  assert.deepEqual(res.rounds.map((x) => x.changed), [true], 'one round, which made progress; the piece waits for its time')
  assert.ok(res.nextDueAt === undefined || res.nextDueAt > w.when, `not due at once: ${res.nextDueAt}`)
  const idle = await H.h.resume(w.when)
  assert.deepEqual([idle.outbound.length, idle.nextDueAt === w.when], [0, false], 'a further resume at that time finds nothing')
})

// ── the room of a resume ───────────────────────────────────────────────

/** the star's sweep prepared over a state, in a room */
async function prepared (s, when, budget, capacity) {
  const room = new ResumeRoom(budget, capacity, s, when)
  const ctx = { snapshot: s, keys: hubKeys, entropy: fixedEntropy('room'), crypto: { subtle: crypto.subtle }, subtle: crypto.subtle, when, release: (rkid) => ({ status: 'live', label: tuplesOf(s).find((u) => u.rkid === rkid).ownPairLabel }) }
  const out = await trustModule().sweeps['trust.star'].prepare(ctx, room)
  return { room, out }
}

test('the room counts the row of a new view once, however many recipients name it; where the view stands already it counts none; a piece is its relationship, its documents and the view, taken together or left', T, async () => {
  const n = 12, st = await stock(n, { open: 0 })
  const s = structuredClone(st.state)
  for (const c of Object.values(s.contacts)) c.settings.groupStar = 'off'
  const view = starView(s), digest = viewDigest(view)
  assert.equal(view.length, n)
  const wide = { bytes: 1e9, rows: 1e6 }
  const fresh = await prepared(s, st.when, wide, wide)
  assert.equal(fresh.out.length, n, 'a star to everyone')
  assert.ok(fresh.out.every((p) => p.viewDigest === digest))
  // the same state with the view standing already (as after a first round of the same resume)
  const standing = { ...s, trustViews: { ...s.trustViews, star: { [digest]: view } } }
  const later = await prepared(standing, st.when, wide, wide)
  assert.equal(later.out.length, n)
  // one row more, of the view's size: its text and what is written beside a row (resume-room.ts ROW_OVER)
  const viewRow = Buffer.byteLength(JSON.stringify(view)) + 256
  assert.deepEqual([fresh.room.rows - later.room.rows, fresh.room.bytes - later.room.bytes], [1, viewRow], `the view once, not ${n} times`)
  assert.equal(fresh.room.rows, 2 * n + 1, 'a relationship and a document for each recipient, and the view')
  // every piece names the view, so whichever is taken first brings it; where it stands no piece names it
  const naming = (r) => [...r.room.taken.values()].map((a) => a.rows.filter(([p]) => p[0] === 'trustViews').map(([p, was, is]) => [p.join('.'), was, is === view || jcs(is) === jcs(view)]))
  assert.deepEqual(naming(fresh), Array(n).fill([[`trustViews.star.${digest}`, undefined, true]]))
  assert.deepEqual(naming(later), Array(n).fill([]))
  for (const a of fresh.room.taken.values()) assert.deepEqual(a.rows.map(([p]) => p[0]), ['relationships', 'trustViews', 'outbox'], 'a piece: the relationship, the view, the document')
  // a commit that carries two pieces and a half: two are taken whole, the third closes the room, nothing of it stands
  const piece = (fresh.room.bytes - viewRow) / n
  const tight = await prepared(s, st.when, wide, { bytes: Math.floor(viewRow + 2.5 * piece), rows: 1e6 })
  assert.deepEqual([tight.out.length, tight.room.taken.size, tight.room.left, tight.room.rows], [2, 2, true, 5], 'two pieces and the view: five rows')
  assert.ok(Math.abs(tight.room.bytes - (viewRow + 2 * piece)) < 64, `${tight.room.bytes} bytes counted for two pieces of about ${piece} and the view of ${viewRow}`)
  // a commit that carries a piece without the view but not with it: the first piece is set aside, it does not go without its view
  const none = await prepared(s, st.when, wide, { bytes: Math.floor(piece + viewRow / 2), rows: 1e6 })
  assert.deepEqual([none.out.length, none.room.taken.size, none.room.bytes], [0, 0, 0], 'no piece without the view it names')
  const fits = await prepared(standing, st.when, wide, { bytes: Math.floor(piece + viewRow / 2), rows: 1e6 })
  assert.equal(fits.out.length, 1, 'the same commit carries a piece once the view stands')
})

test('over a store with a bound, a star to 40 contacts in rounds: the view is written by the first commit alone, and every commit holds, for each relationship it gave the salt, its documents and the view it names', T, async () => {
  const n = 40, st = await stock(n, { open: 0 })
  const s = structuredClone(st.state)
  for (const c of Object.values(s.contacts)) c.settings.groupStar = 'off'
  const digest = viewDigest(starView(s))
  const one = bytes(s.relationships[relOf(0)]) + 4000
  const H = await holder(s, 'rounds', { budget: { bytes: 6 * one, rows: Infinity }, bound: { says: RECORD, commits: [] } })
  const res = await run(H, st.when)
  assert.ok(res.rounds.length >= 3, `${res.rounds.length} rounds`)
  let prev = s, given = 0
  res.rounds.forEach((r, i) => {
    assert.equal(r.violations, 0, `round ${i + 1}`)
    const changes = diff(prev, r.state).changes.filter((c) => c.op === 'put').flatMap((c) => c.rows.map((row) => row.path))
    const views = changes.filter((p) => p.tag === 'trustViews.star')
    assert.deepEqual(views.map((p) => p.key), i === 0 ? [[digest]] : [], `round ${i + 1}: the view row`)
    const rels = changes.filter((p) => p.tag === 'relationships').map((p) => p.key[0])
    const docs = new Set(changes.filter((p) => p.tag === 'outbox').map((p) => p.key[0]))
    for (const id of rels) {
      const o = r.state.relationships[id].tuples[0].starOut
      assert.deepEqual([o.lastSalt, o.inflight[1].viewDigest, o.inflight[1].digests.every((d) => docs.has(d))], ['1', digest, true], `round ${i + 1}, ${id}: the salt, the view named and the documents in one commit`)
    }
    assert.equal(docs.size, rels.length, `round ${i + 1}: no document without its relationship`)
    assert.equal(Object.hasOwn(r.state.trustViews.star, digest), true)
    given += rels.length
    prev = r.state
  })
  assert.equal(given, n)
  assert.equal(res.out.length, n)
})

// ── sizes ──────────────────────────────────────────────────────────────

/** a holder over one value whose commits are recorded as the rows they change, by part */
async function tapping (s, tag, opts = {}) {
  const store = new InMemoryStore(), commits = [], sizes = new WeakMap()
  await store.commit(null, s)
  const persistence = () => {
    const p = oneValue(store)
    return {
      capacity: RECORD, read: (k) => p.read(k), open: () => p.open(), settle: (u, read) => p.settle(u, read),
      admit (before, next) {
        const c = p.admit(before, next), by = {}
        for (const x of diff(before, next).changes) {
          if (x.op !== 'put') continue
          for (const row of x.rows) { const e = by[row.path.tag] ??= { rows: 0, bytes: 0 }; e.rows++; e.bytes += Buffer.byteLength(row.text) }
        }
        sizes.set(c, by)
        return c
      },
      prepareWrite (version, candidate) { commits.push(sizes.get(candidate)); return p.prepareWrite(version, candidate) },
    }
  }
  return { ...(await holder(s, tag, { ...opts, persistence })), commits }
}
const part = (commits, tag) => commits.reduce((m, c) => ({ rows: m.rows + (c[tag]?.rows ?? 0), bytes: m.bytes + (c[tag]?.bytes ?? 0) }), { rows: 0, bytes: 0 })

test('50 contacts that never answer, the app opened every day for 98 days: one view of the star and one of the group star stand throughout, the sender sides grow by a digest for each salt, and the state keeps none of the copies the earlier form kept', T, async (t) => {
  const n = 50, st = await stock(n, { open: 0 })
  const H = await tapping(st.state, 'dormant')
  const view = starView(st.state), digest = viewDigest(view)
  const seen = []
  for (let d = 0; d <= 98; d++) {
    const w = st.when + HOUR + d * DAY
    await H.h.tick(w)
    for (let i = 0; i < 40; i++) { const r = await H.h.resume(w); if (r.nextDueAt !== w) break }
    if (d % 14 !== 0) continue
    const s = await H.read()
    const salts = tuplesOf(s).map((u) => Object.keys(u.starOut.inflight).length)
    assert.deepEqual([Object.keys(s.trustViews.star), Object.keys(s.trustViews.groupStar).length], [[digest], 1], `day ${d}: one view of each kind`)
    assert.equal(Math.min(...salts), Math.max(...salts), `day ${d}`)
    seen.push({ d, salts: salts[0], views: bytes(s.trustViews), relationships: bytes(s.relationships), earlier: bytes(inlined(s).relationships), state: bytes(s) })
  }
  const first = seen[0], last = seen.at(-1)
  for (const x of seen) t.diagnostic(`day ${x.d}: ${x.salts} salts in flight per contact, views ${x.views} B, relationships ${x.relationships} B (the earlier form: ${x.earlier} B), state ${x.state} B`)
  assert.ok(last.salts >= 10, `${last.salts} salts in flight per contact on day 98: nobody answered`)
  assert.equal(last.views, first.views, 'the views take the room of one of each, whatever is in flight')
  // a salt in flight costs a sender side its digest, its documents' digests and the salt: far under the view
  const perSalt = (last.relationships - first.relationships) / (2 * n * (last.salts - first.salts))
  assert.ok(perSalt < 250 && perSalt * 10 < bytes(view), `${perSalt.toFixed(0)} bytes for a salt at a sender side, the view ${bytes(view)}`)
  // what the earlier form kept beside it: the view at every salt of every contact
  assert.ok(last.earlier - last.relationships > n * last.salts * bytes(view), `${last.earlier - last.relationships} bytes of copies`)
  // a day's commits: the sender sides and the documents of a salt, never a view again
  const after = H.commits.slice(3)
  assert.deepEqual(part(after, 'trustViews.star'), { rows: 0, bytes: 0 }, 'no view written after the first day')
  assert.deepEqual(part(after, 'trustViews.groupStar'), { rows: 0, bytes: 0 })
})

test('300 contacts, four admitted one after another, nobody answers: each admission writes one view and 300 relationships that grow by a digest; the earlier form wrote the view into every one of them, once more for every admission before', T, async (t) => {
  const n = 300, open = 4, st = await stock(n, { open })
  let s = structuredClone(st.state)
  for (const c of Object.values(s.contacts)) c.settings.groupStar = 'off'
  // the steady state: everybody admitted holds the star (written, not sent)
  const v0 = starView(s), d0 = viewDigest(v0)
  for (let i = 0; i < n - open; i++) Object.assign(s.relationships[relOf(i)].tuples[0].starOut, { lastSalt: '1', hwm: '1', snapshotDigest: d0 })
  s.trustViews.star[d0] = v0
  const seen = []
  for (let k = 0; k < open; k++) {
    await admit(s, n - open + k)
    const view = starView(s), digest = viewDigest(view)
    assert.equal(view.length, n - open + k + 1)
    const H = await tapping(s, 'admission' + k, { invariants: false })
    const out = []
    for (;;) { const r = await H.h.resume(st.when + k); out.push(...r.outbound); if (r.nextDueAt !== st.when + k) break }
    assert.deepEqual([out.length, new Set(out.map((o) => o.recipient.contactId)).size], [n, n], `admission ${k + 1}: the star to everyone`)
    const next = await H.read()
    const views = part(H.commits, 'trustViews.star'), rels = part(H.commits, 'relationships'), docs = part(H.commits, 'outbox')
    assert.deepEqual(views, { rows: 1, bytes: bytes(view) }, `admission ${k + 1}: the view, once`)
    assert.deepEqual([rels.rows, docs.rows], [n, n], `admission ${k + 1}`)
    assert.equal(Object.keys(next.trustViews.star).length, k + 2, 'the baseline\'s view and one for each admission, each once')
    // the rows of the relationships as the earlier form held them: the view at every salt in flight
    const earlier = Object.values(inlined(next).relationships).reduce((m, r) => m + bytes(r), 0)
    seen.push({ k: k + 1, view: views.bytes, relationships: rels.bytes, earlier, documents: docs.bytes, commits: H.commits.length, digest })
    s = structuredClone(next)
  }
  for (const x of seen) t.diagnostic(`admission ${x.k}: view ${x.view} B in one row, relationships ${x.relationships} B in ${n} rows (the earlier form: ${x.earlier} B), documents ${x.documents} B, ${x.commits} commit(s)`)
  const [a, , , d] = seen
  // a relationship's row grows by one salt in flight for each admission: about a hundred bytes
  const growth = (d.relationships - a.relationships) / (3 * n)
  assert.ok(growth > 0 && growth < 250, `${growth.toFixed(0)} bytes more for a relationship with each admission`)
  for (const x of seen) assert.ok(x.earlier > 10 * x.relationships, `admission ${x.k}: ${x.earlier} bytes in the earlier form against ${x.relationships}`)
  assert.ok(d.earlier - a.earlier > 3 * n * a.view * 0.9, 'the earlier form grew by the view for every relationship with each admission')
})
