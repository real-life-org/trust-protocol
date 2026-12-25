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
import { ATTEMPTS, BESIDE, ROW_MAPS_2, ResumeRoom, budgetOf, costOf, deletionOf, leftOf, storedRows } from '../dist/resume-room.js'
import { CUT, FRAGMENT_BYTES } from '../dist/rows-cut.js'
import { ATTEMPTS_MAX } from '../dist/rows-write.js'
import { freezeDeep } from '../dist/util-freeze.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { starView, viewDeadlines, viewDigest } from '../dist/trust/star.js'
import { InMemoryStore } from '../dist/testing.js'
import { HUB, fixedEntropy, tapped } from './delta-stock.mjs'
import { ALL, DAY, HOUR, admit, contactOf, holder, hubKeys, relOf, run, sizeOf, stock } from './resume-budget-fixture.mjs'
import { state } from './star-fixture.mjs'
import { STOCKS, FLOWS, frozen, thawed, outcomeOf } from './views-flows.mjs'
import { inlined, tabled } from './views-form.mjs'

const T = { timeout: 600_000 }
const RECORDED = JSON.parse(readFileSync(new URL('./fixtures/views-v16/flows.json', import.meta.url), 'utf8')).stocks
const RECORD = { bytes: RECORD_LIMITS.commitBytes, rows: RECORD_LIMITS.commitRows }
const bytes = (x) => Buffer.byteLength(jcs(x))
/** a state as `diff` takes its `before`: canonical and deep frozen */
const diffable = (s) => freezeDeep(JSON.parse(jcs(s)))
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
//
// The views nobody names go as the tick's last step and take what its other changes left of the commit
// (engine.ts #tickDef, resume-room.ts leftOf). Three outcomes wherever a store can refuse: the tick commits, the
// store refuses it (`store-capacity`, the failure these tests are about), or it fails otherwise (thrown on).

const nextHour = (t) => (Math.floor(t / HOUR) + 1) * HOUR
const small = (i, member = 'c0000') => [{ member, head: 'head' + i }]
/** a star view the rows format stores in `n` rows */
const long = (i, n) => [{ member: 'c0000', head: String(i).padStart(8, '0') + 'h'.repeat((n - 1) * FRAGMENT_BYTES) }]
const withViews = (s, views, kind = 'star') => { for (const v of views) s.trustViews[kind][viewDigest(v)] = v; return s }
const ticked = async (H, t) => {
  try { const r = await H.h.tick(t); return r.ok ? 'committed' : 'refused: ' + JSON.stringify(r).slice(0, 200) } catch (e) { if (e.code !== 'store-capacity') throw e; return 'store-capacity: ' + e.message }
}
/** the unnamed views of a state in the order a tick takes them */
const inOrder = (s) => { const u = unnamedIn(s); return [...u.filter((x) => x.startsWith('star ')).sort(), ...u.filter((x) => x.startsWith('groupStar ')).sort()] }
const keptAll = (kept, now, what) => { const n = named(now); for (const k of ['star', 'groupStar']) for (const d of kept[k]) assert.ok(n[k].has(d) && Object.hasOwn(now.trustViews[k], d), `the ${k} view ${d} is named and stands ${what}`) }

/** a stock with a group, the star and the group star in flight toward both, and a baseline toward the first */
async function namedStock () {
  const st = await stock(2, { open: 0, groups: 1 }), H0 = await holder(st.state, 'sent', { budget: ALL })
  await H0.h.resume(st.when)
  const s = structuredClone(await H0.read())
  for (const side of ['starOut', 'groupStarOut']) {
    const o = s.relationships[relOf(0)].tuples[0][side], [salt, f] = Object.entries(o.inflight).at(-1)
    o.hwm = salt; o.snapshotDigest = f.viewDigest; o.inflight = {}
  }
  const kept = named(s)
  assert.ok(kept.star.size >= 1 && kept.groupStar.size >= 1, 'views are named: a baseline and a salt in flight of each kind')
  return { s, kept, when: st.when }
}

test('what a store of rows writes beside the rows of a change is within BESIDE, and the rows of a change are counted as the rows format makes them', T, async () => {
  assert.equal(ATTEMPTS, ATTEMPTS_MAX)
  assert.deepEqual([...ROW_MAPS_2].sort(), CUT.filter((p) => p.kind === 'map2').map((p) => p.tag).sort())
  // the head, the attempt, the settled attempts; commitSeq and lastWhen
  assert.equal(BESIDE.rows, 1 + 1 + ATTEMPTS_MAX + 2)
  assert.deepEqual([storedRows(undefined), storedRows('x'), storedRows(long(0, 3)), storedRows(long(0, 9))], [0, 1, 3, 9])
  assert.deepEqual(deletionOf(long(0, 3)).rows, 3)
  // a row whose number of fragments changes is the old ones deleted and the new ones written; a map that becomes
  // empty or ceases to be is one row more
  const st = await stock(1, { open: 0 }), a = st.state
  const put = (views) => ({ ...a, trustViews: { ...a.trustViews, star: Object.fromEntries(views) } })
  const cases = [
    [a, put([['x', small(1)]]), 'a first view: its row and the marker gone'],
    [put([['x', small(1)]]), a, 'the last view gone: its row and the marker'],
    [put([['x', small(1)]]), put([['x', long(1, 3)]]), 'one row becomes three'],
    [put([['x', long(1, 3)]]), put([['x', long(2, 3)]]), 'three rows rewritten'],
    [put([['x', long(1, 3)], ['y', small(1)]]), put([['y', small(1)]]), 'three rows deleted'],
    [put([['x', long(1, 4)], ['y', small(1)]]), put([['x', long(1, 2)], ['y', small(2)]]), 'four become two beside one rewritten'],
  ]
  for (const [before, after, what] of cases) {
    assert.equal(costOf(before, after).rows, sizeOf(diffable(before), after).rows, what)
  }
  assert.deepEqual(cases.map(([x, y]) => costOf(x, y).rows), [2, 2, 4, 3, 3, 7])
  assert.deepEqual(leftOf({ rows: BESIDE.rows + 5, bytes: RECORD.bytes }, a, put([['x', small(1)]])).rows, 3)
  assert.deepEqual(leftOf({ rows: 3, bytes: 3 }, a, put([['x', small(1)]])), { rows: 0, bytes: 0 }, 'never below nothing')
})

test('more views that nobody names than a commit carries rows (a state the codec takes): each tick takes as many as its commit has room for, in the order of their digests, the star\'s first; while one stands the module names the next full hour and the resume a time no later, and a host that ticks when it is due ends with none; every view a baseline or a salt in flight names stays throughout', T, async () => {
  const { s, kept, when } = await namedStock()
  const stars = 2 * RECORD.rows, groups = 40
  withViews(s, Array.from({ length: stars }, (_, i) => small(i)))
  withViews(s, Array.from({ length: groups }, (_, i) => [{ group: 'g' + i, mode: 'digest' }]), 'groupStar')
  const start = decodeState(encodeState(s))
  const order = inOrder(start)
  assert.equal(order.length, stars + groups)
  const H = await tapped(HUB, start, 'orphans', { logical: true, keys: hubKeys, capture: false })
  let t = when + 1, ticks = 0, left = order
  for (;;) {
    const before = await H.read()
    assert.equal(await ticked(H, t), 'committed', `tick ${ticks + 1} with ${left.length} views left`)
    ticks++
    const now = await H.read()
    stands(now, `after tick ${ticks}`)
    const gone = left.length - unnamedIn(now).length
    assert.ok(gone > 0, `tick ${ticks} took some`)
    left = left.slice(gone)
    assert.deepEqual(inOrder(now), left, `tick ${ticks} took the first ${gone} in order and no other`)
    // the commit: the rows of the change, the head and the attempt; where views stayed, it was full but for the
    // settled attempts BESIDE keeps room for
    const rows = sizeOf(before, now).rows
    assert.equal(costOf(before, now).rows, rows, 'the rows are counted as the rows format makes them')
    assert.ok(rows + 2 <= RECORD.rows, `tick ${ticks}: ${rows} rows`)
    if (left.length) assert.equal(rows, RECORD.rows - BESIDE.rows + 2, `tick ${ticks} filled its commit`)
    keptAll(kept, now, `after tick ${ticks}`)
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
  assert.equal(ticks, 3, 'two commits full and a rest')
  const end = await H.read(), again = jcs(end.trustViews)
  await H.h.tick(t + 1)
  assert.equal(jcs((await H.read()).trustViews), again, 'a further tick takes nothing')
})

test('a tick whose other work nearly fills the commit: 3,601 journal entries past their retention and 512 views nobody names; the journal goes, as many views go as fit beside it, later ticks take the rest, and the named views stay', T, async () => {
  const st = await stock(2, { open: 0, image: 0 }), s = structuredClone(st.state)
  const [, e] = Object.entries(s.acts)[0]
  assert.equal(Object.keys(s.acts).length, 1)
  for (let i = 0; i < 3600; i++) s.acts['copy-' + i] = { ...e, actId: 'copy-' + i, commitSeq: String(1000 + i) }
  const t = st.when + 500 * DAY
  // without the views: the commit the tick's other work needs
  const P = await tapped(HUB, decodeState(encodeState(s)), 'journal', { logical: true, keys: hubKeys, capture: false })
  const p0 = await P.read()
  assert.equal(await ticked(P, t), 'committed')
  const other = sizeOf(p0, await P.read()).rows
  assert.equal(other + 2, 3606, 'the journal alone: 3,606 rows')
  withViews(s, Array.from({ length: 512 }, (_, i) => small(i)))
  const start = decodeState(encodeState(s)), kept = named(start)
  const order = inOrder(start)
  assert.equal(order.length, 512)
  assert.ok(other + 2 + 512 > RECORD.rows, 'all of it is more than a commit carries')
  const H = await tapped(HUB, start, 'journal-orphans', { logical: true, keys: hubKeys, capture: false })
  const before = await H.read()
  assert.equal(await ticked(H, t), 'committed', 'the tick with both')
  const now = await H.read()
  stands(now, 'after the tick')
  assert.equal(Object.keys(now.acts).length, 0, 'the journal went')
  const fit = RECORD.rows - BESIDE.rows - (other - 2)
  assert.deepEqual(inOrder(now), order.slice(fit), `the first ${fit} views went, in order`)
  assert.equal(sizeOf(before, now).rows + 2, RECORD.rows - BESIDE.rows + 4, 'the commit was full but for the settled attempts')
  keptAll(kept, now, 'after the tick')
  assert.deepEqual([...viewDeadlines(now, t)], [nextHour(t)], 'the rest is due at the next full hour')
  const due = (await H.h.resume(t)).nextDueAt
  assert.ok(due > t && due <= nextHour(t), `and the resume names a time no later: ${due}`)
  assert.equal(await ticked(H, nextHour(t)), 'committed')
  const end = await H.read()
  assert.deepEqual([unnamedIn(end), Object.keys(end.acts).length], [[], 0], 'the next tick took the rest')
  keptAll(kept, end, 'at the end')
})

test('views stored in several rows are counted by their rows: a tick takes the views whose rows fit and stops at the first that does not fit whole, also where a smaller one after it would fit', T, async () => {
  const { s, kept, when } = await namedStock()
  // twelve views of three rows and twelve of one, in the order of their digests as it falls
  withViews(s, [...Array.from({ length: 12 }, (_, i) => long(i, 3)), ...Array.from({ length: 12 }, (_, i) => small(i))])
  const start = decodeState(encodeState(s))
  const order = inOrder(start), rowsOf = (x) => storedRows(start.trustViews.star[x.slice(5)])
  assert.deepEqual(order.map(rowsOf).sort(), [...Array(12).fill(1), ...Array(12).fill(3)])
  // a room in which the walk ends at a view of three rows with a view of one row still to come
  let room = -1, expected = -1
  for (let r = 4; r < 40 && room < 0; r++) {
    let left = r, i = 0
    while (i < order.length && rowsOf(order[i]) <= left) left -= rowsOf(order[i++])
    if (i < order.length && left >= 1 && order.slice(i + 1).some((x) => rowsOf(x) <= left)) { room = r; expected = i }
  }
  assert.ok(room > 0 && expected > 0, 'such a room exists in this order')
  const says = { bytes: RECORD.bytes, rows: BESIDE.rows + room }, commits = [], refused = []
  const H = await holder(start, 'fragments', { bound: { says, commits, refused } })
  let t = when + 1, left = order, ticks = 0
  for (;;) {
    const before = await H.read()
    assert.equal(await ticked(H, t), 'committed', `tick ${ticks + 1}`)
    ticks++
    const now = await H.read()
    stands(now, `after tick ${ticks}`)
    // what this tick takes: the prefix whose rows fit the room, counted by fragment
    let fits = room, i = 0
    while (i < left.length && rowsOf(left[i]) <= fits) fits -= rowsOf(left[i++])
    if (ticks === 1) assert.equal(i, expected)
    assert.ok(i > 0, 'a tick takes some')
    const took = left.slice(0, i)
    left = left.slice(i)
    assert.deepEqual(inOrder(now), left, `tick ${ticks} took ${i} views, the first in order, and passed none over`)
    const rows = sizeOf(before, now).rows
    assert.equal(rows, took.reduce((n, x) => n + rowsOf(x), 0) + 2, 'the rows deleted are every fragment of the views taken, beside commitSeq and lastWhen')
    assert.equal(costOf(before, now).rows, rows)
    keptAll(kept, now, `after tick ${ticks}`)
    if (!left.length) break
    t = (await H.h.resume(t)).nextDueAt
    assert.ok(ticks < 50)
  }
  assert.deepEqual(refused, [], 'the store refused no commit')
  assert.ok(commits.every((c) => c.rows <= says.rows))
})

test('a store that carries less than it says: the tick that takes views is refused, and is made again without them; it commits, its other work is done, every view stands, and the next full hour is named again; a tick that does not fit without the views either fails, as does one that took none', T, async () => {
  const { s, kept, when } = await namedStock()
  // other work of the tick: a journal entry past its retention
  const [, e] = Object.entries(s.acts)[0]
  s.acts.old = { ...e, actId: 'old', commitSeq: '1' }
  withViews(s, Array.from({ length: 30 }, (_, i) => small(i)))
  const start = decodeState(encodeState(s)), order = inOrder(start)
  const C = await holder(decodeState(encodeState({ ...structuredClone(s), trustViews: Object.fromEntries(['star', 'groupStar'].map((k) => [k, Object.fromEntries(Object.entries(start.trustViews[k]).filter(([d]) => kept[k].has(d)))])) })), 'plain')
  const t = when + 500 * DAY
  const c0 = await C.read()
  await C.h.tick(t)
  const other = sizeOf(c0, await C.read())
  // it says a commit of a record store and holds what the tick's other work needs, and no more
  const commits = [], refused = []
  const H = await holder(start, 'less', { bound: { says: RECORD, holds: other, commits, refused } })
  assert.equal(await ticked(H, t), 'committed', 'the tick')
  const now = await H.read()
  stands(now, 'after the tick')
  assert.deepEqual([refused.length, commits.length], [1, 1], 'refused once with the views, committed without')
  assert.equal(refused[0].rows, other.rows + 30, 'the refused commit held the views')
  assert.deepEqual(inOrder(now), order, 'every view stands')
  assert.deepEqual(Object.keys(now.acts), Object.keys(await C.read().then((x) => x.acts)), 'the journal went as without the views')
  same({ ...now, trustViews: null }, { ...(await C.read()), trustViews: null }, 'the tick\'s other work is that of a holder without the views')
  keptAll(kept, now, 'after the tick')
  // not due at once: the hour, and at that hour the same again, each time one hour on
  assert.deepEqual([...viewDeadlines(now, t)], [nextHour(t)])
  const soon = (await H.h.resume(t)).nextDueAt
  assert.ok(soon > t && soon <= nextHour(t), `not due at once, and no later than the hour: ${soon}`)
  // (the resume's own commits are this store's to refuse as well: counted from here)
  const due = nextHour(t), had = [refused.length, commits.length]
  assert.equal(await ticked(H, due), 'committed', 'the tick at the hour')
  assert.deepEqual(inOrder(await H.read()), order)
  assert.deepEqual([refused.length - had[0], commits.length - had[1]], [1, 1], 'tried once more, refused, made again without')
  assert.deepEqual([...viewDeadlines(await H.read(), due)], [nextHour(due)], 'the hour after')
  const then = (await H.h.resume(due)).nextDueAt
  assert.ok(then > due && then <= nextHour(due), `again not at once: ${then}`)
  // a tick that does not fit without the views either: the refusal stands
  const none = [], H2 = await holder(start, 'none', { bound: { says: RECORD, holds: { bytes: 0, rows: 0 }, refused: none } })
  assert.match(await ticked(H2, t), /^store-capacity/)
  assert.equal(none.length, 2, 'with the views, then without')
  assert.deepEqual(inOrder(await H2.read()), order)
  // and one that took no view is not made again
  const once = [], H3 = await holder(c0, 'once', { bound: { says: RECORD, holds: { bytes: 0, rows: 0 }, refused: once } })
  assert.match(await ticked(H3, t), /^store-capacity/)
  assert.equal(once.length, 1)
})

test('a tick whose commit has no room left for a view takes none and commits; the next full hour is named again, never the tick\'s own time', T, async () => {
  const { s, kept, when } = await namedStock()
  withViews(s, Array.from({ length: 5 }, (_, i) => small(i)))
  const start = decodeState(encodeState(s)), order = inOrder(start)
  const refused = []
  const H = await holder(start, 'no-room', { bound: { says: { bytes: RECORD.bytes, rows: BESIDE.rows }, refused } })
  let t = when + 7
  for (let i = 0; i < 3; i++) {
    assert.equal(await ticked(H, t), 'committed')
    assert.deepEqual(inOrder(await H.read()), order, 'none went')
    assert.deepEqual([...viewDeadlines(await H.read(), t)], [nextHour(t)], 'the next full hour')
    const due = (await H.h.resume(t)).nextDueAt
    assert.ok(due > t && due <= nextHour(t), `the resume names a time after its own and no later than the hour: ${due}`)
    t = nextHour(t)
  }
  assert.deepEqual(refused, [])
  keptAll(kept, await H.read(), 'at the end')
})

test('over a store without a bound on a commit, one tick takes every view nobody names, however many', T, async () => {
  const { s, kept, when } = await namedStock()
  withViews(s, [...Array.from({ length: 3 * RECORD.rows }, (_, i) => small(i)), long(0, 3)])
  withViews(s, Array.from({ length: 40 }, (_, i) => [{ group: 'g' + i, mode: 'digest' }]), 'groupStar')
  const H = await holder(decodeState(encodeState(s)), 'one-value')
  assert.equal(unnamedIn(await H.read()).length, 3 * RECORD.rows + 41)
  await H.h.tick(when + 1)
  const now = await H.read()
  assert.deepEqual(unnamed(now, 'after the tick'), [])
  keptAll(kept, now, 'after the tick')
  assert.deepEqual([...viewDeadlines(now, when + 1)], [])
})

test('where nothing else is due, the resume names the next full hour while a view nobody names stands, and after the tick that takes the last the time is the one of a holder that never had one; an act or a tick made while one stands names no time for it', T, async () => {
  const st = await stock(0), s = structuredClone(st.state)
  withViews(s, Array.from({ length: 5 }, (_, i) => small(i)))
  const H = await holder(decodeState(encodeState(s)), 'idle'), C = await holder(st.state, 'idle')
  const t = st.when + 7
  const plain = (await C.h.resume(t)).nextDueAt
  assert.ok(plain === undefined || plain > nextHour(t), `nothing else is due within the hour: ${plain}`)
  assert.equal((await H.h.resume(t)).nextDueAt, nextHour(t), 'before any tick')
  const t2 = nextHour(t)
  await H.h.tick(t2); await C.h.tick(t2)
  assert.equal(unnamedIn(await H.read()).length, 0)
  assert.equal((await H.h.resume(t2)).nextDueAt, (await C.h.resume(t2)).nextDueAt, 'none is left: no time of theirs')
  // an act or a tick made while such a view stands does not name the hour: each answers as on a holder without
  // the view, and the resume names it
  const w = await STOCKS.baseline(), base = await state(w.A), at = base.lastWhen + 1
  const answers = []
  for (const n of [0, 1]) {
    const X = await holder(decodeState(encodeState(withViews(structuredClone(base), Array.from({ length: n }, (_, i) => small(i))))), 'act-' + n, { keys: w.A.keys, bound: { says: { bytes: RECORD.bytes, rows: BESIDE.rows } } })
    const act = await X.h.act('trust.depart', { contactId: 'B', relationshipId: 'r-B' }, at, { actId: 'gone' })
    assert.equal(act.ok, true)
    // (a tick without room for the view: it stands after it)
    const tick = await X.h.tick(at + 1)
    assert.equal(unnamedIn(await X.read()).length, n)
    answers.push({ act: act.nextDueAt, tick: tick.nextDueAt, resume: (await X.h.resume(at + 1)).nextDueAt })
  }
  assert.deepEqual([answers[1].act, answers[1].tick], [answers[0].act, answers[0].tick], 'the act and the tick answer as without the view')
  assert.deepEqual([answers[1].act, answers[1].tick], [undefined, undefined], 'which is: no time')
  assert.ok(answers[1].resume > at + 1 && answers[1].resume <= nextHour(at + 1), `the resume names a time no later than the hour: ${answers[1].resume}`)
})

// ── a rename and the views nobody names ───────────────────────────────

test('removing a relationship of an entry renames the entry in the views a sender side names and in no other: with 2,100 views nobody names that name it, the act writes the rows it writes without them, and those views stand as they were', T, async () => {
  const w = await STOCKS.baseline()
  const base = await state(w.A)
  const run = async (n) => {
    const s = withViews(structuredClone(base), Array.from({ length: n }, (_, i) => small(i, 'B')))
    const H = await tapped(HUB, decodeState(encodeState(s)), 'rename-' + n, { logical: true, keys: w.A.keys, capture: false })
    const before = await H.read(), un = inOrder(before)
    let outcome
    try { const r = await H.h.act('trust.depart', { contactId: 'B', relationshipId: 'r-B' }, before.lastWhen + 1, { actId: 'gone' }); outcome = r.ok ? 'committed' : 'refused: ' + JSON.stringify(r) } catch (e) { if (e.code !== 'store-capacity') throw e; outcome = 'store-capacity: ' + e.message }
    const after = await H.read()
    stands(after, `with ${n}`)
    return { outcome, rows: sizeOf(before, after).rows + 2, before, after, un }
  }
  const plain = await run(0), many = await run(2100)
  assert.deepEqual([plain.outcome, plain.rows], ['committed', 20])
  assert.deepEqual([many.outcome, many.rows], ['committed', 20], 'the same 20 rows')
  for (const x of many.un) { const d = x.slice(5); assert.equal(many.after.trustViews.star[d], many.before.trustViews.star[d], `the view ${d} is the object it was`) }
  assert.equal(many.un.every((x) => inOrder(many.after).includes(x)), true, 'every one of them stands, unnamed')
  // the named views are those of the holder without the others, and the sender sides name them
  const namedOf = (r) => Object.fromEntries(Object.entries(r.after.trustViews.star).filter(([d]) => named(r.after).star.has(d)))
  same(namedOf(many), namedOf(plain), 'the named views')
  same(many.after.relationships, plain.after.relationships, 'the relationships')
  // and they leave with the tick
  const H = await holder(many.after, 'rename-tick', { keys: w.A.keys })
  await H.h.tick(many.after.lastWhen + 1)
  assert.deepEqual(unnamed(await H.read(), 'ticked').filter((x) => x.startsWith('star ')), [])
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

test('a rename looks through a view once, however many sender sides name it', async () => {
  const { renameViews } = await import('../dist/trust/entries.js')
  const N = 300
  const view = Array.from({ length: N }, (_, i) => ({ member: `m${String(i).padStart(3, '0')}`, head: `h${i}` }))
  const d = viewDigest(view)
  const relationships = Object.fromEntries(Array.from({ length: N }, (_, i) => [`r${i}`, {
    tuples: [{ starOut: { snapshotDigest: d, inflight: { 7: { viewDigest: d, digests: [], acked: [] } } } }],
  }]))
  const st = { relationships, trustViews: { star: { [d]: view }, groupStar: {} } }
  let calls = 0
  // no member is renamed: every member is asked once, not once per sender side and salt (2 × 300 × 300)
  assert.equal(renameViews(st, () => { calls++; return false }, 'x'), null)
  assert.equal(calls, N)
  // one member is renamed: the view is read once to find it and once to rewrite it
  calls = 0
  const r = renameViews(st, (id) => { calls++; return id === 'm299' }, 'zzz')
  assert.equal(calls, 2 * N)
  assert.deepEqual([...r.moved.keys()], [d])
  assert.deepEqual(Object.keys(r.views), [r.moved.get(d)])
})
