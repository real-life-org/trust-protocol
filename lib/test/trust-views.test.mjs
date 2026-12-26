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
import { ASIDE_AGAIN, ResumeRoom, budgetOf, storedRows } from '../dist/resume-room.js'
import { FRAGMENT_BYTES } from '../dist/rows-cut.js'
import { freezeDeep } from '../dist/util-freeze.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { starView, viewDigest } from '../dist/trust/star.js'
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
// The views nobody names go as the tick's last step, each a piece in the room of the tick (engine.ts #expired,
// tick-room.ts), so over a store with a bound several ticks take them, each within what the store carries, and the
// host is told to come back while one stands. Three outcomes wherever a store can refuse: the tick commits, the
// store refuses it (`store-capacity`, the failure these tests are about), or it fails otherwise (thrown on).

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

test('the rows of a change are counted as the rows format makes them: a row that goes by every fragment it was stored in, one whose number of fragments changes by the old and the new, whatever a round did to it between', T, async () => {
  assert.deepEqual([storedRows(undefined), storedRows('x'), storedRows(long(0, 3)), storedRows(long(0, 9))], [0, 1, 3, 9])
  const st = await stock(1, { open: 0 }), a = st.state
  const put = (views) => ({ ...a, trustViews: { ...a.trustViews, star: Object.fromEntries(views) } })
  const kept = small(1)
  // (`marker`: a map that becomes or ceases to be empty is one row more, which the room does not count)
  const cases = [
    [a, put([['x', small(1)]]), 1, 1, 'a first view: its row and the marker gone'],
    [put([['x', small(1)]]), a, 1, 1, 'the last view gone: its row and the marker'],
    [put([['x', small(1)]]), put([['x', long(1, 3)]]), 4, 0, 'one row becomes three'],
    [put([['x', long(1, 3)]]), put([['x', long(2, 3)]]), 3, 0, 'three rows rewritten'],
    [put([['x', long(1, 3)], ['y', kept]]), put([['y', kept]]), 3, 0, 'three rows deleted'],
    [put([['x', long(1, 4)], ['y', small(1)]]), put([['x', long(1, 2)], ['y', small(2)]]), 7, 0, 'four become two beside one rewritten'],
  ]
  for (const [before, after, rows, marker, what] of cases) {
    const room = new ResumeRoom({ bytes: 1e9, rows: 1e6 }, undefined, before, 0)
    room.count(room.changed(before, after))
    assert.deepEqual([room.rows, sizeOf(diffable(before), after).rows], [rows, rows + marker], what)
  }
  // rewritten twice in one round: from what it was at first to what it is at last
  const room = new ResumeRoom({ bytes: 1e9, rows: 1e6 }, undefined, a, 0), row = ['trustViews', 'star', 'x']
  room.count([[row, long(1, 4), long(1, 2)]])
  room.count([[row, long(1, 2), undefined]])
  assert.equal(room.rows, 4)
})

/** The host's loop: tick while it is due at once; after each tick what stands is checked, the views gone are the first
 *  that stood in the order, and the resume names a time for them a second after its own. `after(now, k)`: more to ask. */
async function sweep (H, t, kept, { after = () => {} } = {}) {
  let left = inOrder(await H.read()), n = 0
  const taken = [], events = []
  for (;;) {
    const r = await H.h.tick(t), now = await H.read(), still = inOrder(now)
    n++
    assert.equal(r.ok, true)
    events.push(...r.events)
    stands(now, `after tick ${n}`)
    keptAll(kept, now, `after tick ${n}`)
    taken.push(left.length - still.length)
    assert.deepEqual(still, left.slice(left.length - still.length), `tick ${n} took the first ${taken.at(-1)} in order and no other`)
    left = still
    after(now, n)
    if (r.nextDueAt !== t) return { taken, left, events, nextDueAt: r.nextDueAt }
    assert.ok(n < 200, 'the ticks end')
  }
}
const within = (commits) => { for (const { logical: c } of commits) assert.ok(c.rows <= RECORD.rows && c.bytes <= RECORD.bytes, `a commit of ${c.rows} rows, ${c.bytes} bytes`) }

test('4,096 views that nobody names, and 40 of the group star (a state the codec takes): the deletions, the head and the attempts are more rows than a commit carries. The ticks of one time take them in the order of their digests, the star\'s first, each commit whole within the store, and a further tick takes nothing', T, async (t) => {
  const { s, kept, when } = await namedStock()
  withViews(s, Array.from({ length: RECORD.rows }, (_, i) => small(i)))
  withViews(s, Array.from({ length: 40 }, (_, i) => [{ group: 'g' + i, mode: 'digest' }]), 'groupStar')
  const H = await tapped(HUB, decodeState(encodeState(s)), 'orphans', { logical: true, keys: hubKeys })
  const res = await sweep(H, when + 1, kept)
  t.diagnostic(`views taken by each tick: ${res.taken.join(', ')}; rows of the commits: ${H.commits.map((c) => c.logical.rows).join(', ')}`)
  assert.deepEqual([res.left, res.events], [[], []])
  assert.ok(res.taken.length >= 4 && res.taken.every((n) => n > 0), res.taken.join(', '))
  within(H.commits)
  const again = jcs((await H.read()).trustViews)
  await H.h.tick(when + 2)
  assert.equal(jcs((await H.read()).trustViews), again, 'a further tick takes nothing')
})

test('a tick whose other work nearly fills the store: 3,601 journal entries past their retention and 512 views nobody names; the journal goes first, the views after it, every commit whole within the store, and the named views stay', T, async (t) => {
  const st = await stock(2, { open: 0, image: 0 }), s = structuredClone(st.state)
  const [, e] = Object.entries(s.acts)[0]
  assert.equal(Object.keys(s.acts).length, 1)
  for (let i = 0; i < 3600; i++) s.acts['copy-' + i] = { ...e, actId: 'copy-' + i, commitSeq: String(1000 + i) }
  withViews(s, Array.from({ length: 512 }, (_, i) => small(i)))
  const start = decodeState(encodeState(s)), kept = named(start)
  const H = await tapped(HUB, start, 'journal-orphans', { logical: true, keys: hubKeys })
  const res = await sweep(H, st.when + 500 * DAY, kept, { after: (now) => {
    if (inOrder(now).length < 512) assert.equal(Object.keys(now.acts).length, 0, 'no view goes while an entry of the journal is left')
  } })
  t.diagnostic(`views taken by each tick: ${res.taken.join(', ')}; rows of the commits: ${H.commits.map((c) => c.logical.rows).join(', ')}`)
  assert.deepEqual([res.left, Object.keys((await H.read()).acts).length], [[], 0])
  within(H.commits)
})

test('views stored in several rows are counted by their rows: a tick takes the next view while it has room, and what it takes is counted by every fragment', T, async () => {
  const { s, kept, when } = await namedStock()
  // twelve views of three rows and twelve of one, in the order of their digests as it falls
  withViews(s, [...Array.from({ length: 12 }, (_, i) => long(i, 3)), ...Array.from({ length: 12 }, (_, i) => small(i))])
  const start = decodeState(encodeState(s))
  const order = inOrder(start), sizes = order.map((x) => storedRows(start.trustViews.star[x.slice(5)]))
  assert.deepEqual([...sizes].sort(), [...Array(12).fill(1), ...Array(12).fill(3)])
  // what the ticks take with room for seven rows: views until seven are counted, the last one whole
  const expected = []
  for (let i = 0; i < sizes.length;) { let rows = 0, n = 0; while (i < sizes.length && rows < 7) { rows += sizes[i++]; n++ } expected.push(n) }
  const says = { bytes: RECORD.bytes, rows: 28 }, commits = [], refused = []
  const H = await holder(start, 'fragments', { bound: { says, commits, refused } })
  assert.equal(budgetOf(says).rows, 7)
  const res = await sweep(H, when + 1, kept)
  assert.deepEqual([res.taken, res.left, refused], [expected, [], []])
  assert.ok(commits.every((c) => c.rows <= says.rows))
})

test('a store that carries less than it says: the tick that is refused is formed again with less; its other work and the views go, nothing is set aside for the refusal of a commit of several', T, async () => {
  const { s, kept, when } = await namedStock()
  // other work of the tick: a journal entry past its retention
  const [, e] = Object.entries(s.acts)[0]
  s.acts.old = { ...e, actId: 'old', commitSeq: '1' }
  withViews(s, Array.from({ length: 30 }, (_, i) => small(i)))
  const start = decodeState(encodeState(s)), t = when + 500 * DAY, refused = []
  const whole = await holder(start, 'whole')
  await whole.h.tick(t)
  const H = await holder(start, 'less', { bound: { says: RECORD, holds: { bytes: RECORD.bytes, rows: 12 }, refused } })
  const res = await sweep(H, t, kept)
  assert.ok(refused.length >= 1, 'refused with everything in it')
  assert.deepEqual([res.left, res.events], [[], []])
  const bare = ({ commitSeq, lastWhen, ...x }) => x
  same(bare(await H.read()), bare(await whole.read()), 'the end is that of one tick')
})

test('no beat without progress: a view no commit of the store carries is set aside, by the estimate or by the refusal, and says so once; the other views go, the ticks end, and neither a resume nor a tick names a time for it before the day after, at which it is tried again', T, async () => {
  const { s, kept, when } = await namedStock()
  withViews(s, [long(0, 9), ...Array.from({ length: 6 }, (_, i) => small(i))])
  const start = decodeState(encodeState(s)), big = `star ${viewDigest(long(0, 9))}`
  // nothing else to do: what a resume owes is sent
  const plain = decodeState(encodeState({ ...structuredClone(start), trustViews: Object.fromEntries(['star', 'groupStar'].map((k) => [k, Object.fromEntries(Object.entries(start.trustViews[k]).filter(([d]) => kept[k].has(d)))])) }))
  for (const [what, bound] of [['the estimate', { says: { bytes: RECORD.bytes, rows: 8 }, holds: ALL }], ['the refusal', { says: RECORD, holds: { bytes: RECORD.bytes, rows: 8 } }]]) {
    const H = await holder(start, 'beat', { budget: ALL, bound }), C = await holder(plain, 'beat', { budget: ALL, bound: { says: ALL } }), t = when + 1
    let left = inOrder(start), n = 0, r
    const told = []
    do { r = await H.h.tick(t); told.push(...r.events); assert.ok(++n < 20, `${what}: the ticks end`) } while (r.nextDueAt === t)
    left = inOrder(await H.read())
    assert.deepEqual([left, told.map((e) => [e.type, e.work, e.ref])], [[big], [['work.oversized', 'expiry', 'view:' + big.replace(' ', '.')]]], what)
    assert.equal(r.nextDueAt, t + ASIDE_AGAIN, what)
    for (const at of [t, t + 1, t + HOUR]) {
      const due = (await H.h.resume(at)).nextDueAt, than = (await C.h.resume(at)).nextDueAt
      assert.equal(due, Math.min(than ?? Infinity, t + ASIDE_AGAIN), `${what}: the resume names what it names without the view, or the day after`)
      const more = await H.h.tick(at)
      assert.deepEqual([more.events, more.nextDueAt], [[], t + ASIDE_AGAIN], what)
    }
    // tried again the day after, set aside again, and not due at once for it
    const later = await H.h.tick(t + ASIDE_AGAIN)
    assert.deepEqual([inOrder(await H.read()), later.events, later.nextDueAt], [[big], [], t + 2 * ASIDE_AGAIN], what)
  }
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
})

test('one view nobody names, and nothing else to do: the resume names a time a second after its own, over a store of one value and over one with a bound; the tick at it takes the view, and from then on the times are those of a holder that never had one', T, async () => {
  const st = await stock(0), t = st.when + 7
  for (const bound of [undefined, { says: RECORD }]) {
    const H = await holder(decodeState(encodeState(withViews(structuredClone(st.state), [small(0)]))), 'idle', { bound }), C = await holder(st.state, 'idle', { bound })
    const plain = (await C.h.resume(t)).nextDueAt
    assert.ok(plain === undefined || plain > t + 1000, `nothing else is due: ${plain}`)
    assert.equal((await H.h.resume(t)).nextDueAt, t + 1000)
    const due = [await H.h.tick(t + 1000), await C.h.tick(t + 1000)].map((r) => r.nextDueAt)
    assert.equal(due[0], due[1])
    assert.equal(unnamedIn(await H.read()).length, 0)
    assert.equal((await H.h.resume(t + 1000)).nextDueAt, (await C.h.resume(t + 1000)).nextDueAt)
  }
})

test('an act that drops the last name of a view names its own time for the tick; one made while such a view stands already names what it names without it', T, async () => {
  const w = await STOCKS.baseline(), base = await state(w.A), at = base.lastWhen + 1
  // (no star is owed for it, so that nothing is due for a resume)
  const quiet = structuredClone(base)
  for (const c of Object.values(quiet.contacts)) Object.assign(c.settings, { star: 'off', groupStar: 'off' })
  const open = async (n) => holder(decodeState(encodeState(withViews(structuredClone(quiet), Array.from({ length: n }, (_, i) => small(i))))), 'act-' + n, { keys: w.A.keys })
  const H = await open(0), gone = await H.h.act('trust.depart', { contactId: 'C' }, at, { actId: 'gone' })
  assert.deepEqual([gone.ok, gone.nextDueAt, unnamedIn(await H.read()).length > 0], [true, at, true])
  const r = await H.h.tick(at)
  assert.deepEqual([r.nextDueAt === at, unnamedIn(await H.read()).length], [false, 0])
  const answers = await Promise.all([0, 3].map(async (n) => (await (await open(n)).h.act('trust.set', { contactId: 'B', on: false }, at, { actId: 'off' })).nextDueAt))
  assert.equal(answers[0], answers[1])
  assert.notEqual(answers[0], at)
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
  // (one of them the row of the relationship opened after it, whose predecessor in entryOrder.heads is gone)
  assert.deepEqual([plain.outcome, plain.rows], ['committed', 21])
  assert.deepEqual([many.outcome, many.rows], ['committed', 21], 'the same 21 rows')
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
