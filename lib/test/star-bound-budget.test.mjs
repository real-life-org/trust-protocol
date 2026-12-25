#!/usr/bin/env node
// star-bound-budget — star data over the bound that an earlier version stored (star-assembly-bound.test.mjs), let go by
// a tick over a store that bounds a commit: a relationship at a time, as far as the room of the tick goes
// (trust/star.ts, starsWithinBound; tick-room.ts), over the logical rows test format, whose requests are measured whole.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { stateViolations } from '../dist/invariants.js'
import { ASIDE_AGAIN } from '../dist/resume-room.js'
import { STAR_CHUNK } from '../dist/star.js'
import { ASSEMBLY_LIMIT } from '../dist/trust/star.js'
import { HUB, tapped } from './delta-stock.mjs'
import { hubKeys, stock } from './resume-budget-fixture.mjs'
import { ALL, DAY, KINDS, LATE, app, contactOf, holder, relOf } from './tick-budget-fixture.mjs'

const T = { timeout: 600_000 }
const LIMIT = ASSEMBLY_LIMIT.star, OPEN = 30

/** n values of the form of a blinded entry, ascending */
const VALUES = []
const values = (n) => {
  while (VALUES.length < n) VALUES.push('u' + createHash('sha256').update('v' + VALUES.length).digest('base64url'))
  return VALUES.slice(0, n).sort()
}
const FULL = values(STAR_CHUNK)
const chunk = (seq, blinded) => ({ digest: 'u' + String(seq).padStart(46, 'A'), threadId: 'thread', body: { type: 'star@2', salt: '5', seq: String(seq), last: false, blinded } })
/** under salt 5 an open assembly of one empty chunk above the limit */
const above = (inn) => { inn.assembly = { salt: '5', chunks: { [LIMIT + 1]: chunk(LIMIT + 1, []) } } }
/** under salt 4 an accepted star of `accepted` full chunks, under salt 5 `OPEN` full chunks of one unfinished */
const full = (accepted) => {
  const all = values(accepted * STAR_CHUNK)
  return (inn) => {
    Object.assign(inn, { hwm: '4', accepted: { salt: '4', blinded: all, matches: [] } })
    inn.assembly = { salt: '5', chunks: Object.fromEntries(Array.from({ length: OPEN }, (_, i) => [i + 2, chunk(i + 2, FULL)])) }
  }
}
/** `n` contacts, none admitted, with `put` on the first tuple of each */
async function stored (n, put) {
  const s = structuredClone((await stock(n, { open: n })).state)
  for (const r of Object.values(s.relationships)) put(r.tuples[0].starIn)
  return s
}
const checked = (s) => { const d = decodeState(encodeState(s)); assert.deepEqual(stateViolations(d).slice(0, 2), []); return d }
const rels = (s) => Object.values(s.relationships)
const over = (s) => rels(s).filter((r) => r.tuples[0].starIn.assembly !== null).length
const oversized = (r) => r.events.filter((e) => e.type === 'work.oversized').map((e) => [e.work, e.ref, e.contactId])

/** The ticks of one time over the logical rows, until none is due at once: after each, how many relationships are left
 *  over the bound; every commit within what the port carries, the head and the attempt rows counted. */
async function ticks (s, when, { between = () => {} } = {}) {
  const H = await tapped(HUB, checked(s), 'star', { logical: true, keys: hubKeys }), left = []
  for (let r; ;) {
    r = await H.h.tick(when)
    assert.equal(r.ok, true)
    assert.deepEqual(oversized(r), [])
    const now = await H.read()
    left.push(over(now))
    between(now)
    if (over(now) > 0) assert.equal(r.nextDueAt, when, `${over(now)} are left, and the host is told to come back`)
    if (r.nextDueAt !== when) break
    assert.ok(left.length < 200, 'the ticks end')
  }
  for (const c of H.commits) {
    assert.ok(c.logical.rows <= RECORD_LIMITS.commitRows && c.logical.bytes <= RECORD_LIMITS.commitBytes, `a commit of ${c.logical.rows} rows, ${c.logical.bytes} bytes`)
  }
  const end = await H.read()
  assert.deepEqual(stateViolations(end), [])
  return { H, left, end, commits: H.commits.map((c) => c.logical) }
}
const falls = (left) => left.every((n, i) => i === 0 || n < left[i - 1])

test('4,096 relationships, each with an unfinished star over the bound: more rows than one commit carries. The ticks let them go in several commits, each within what a store carries, with everything else that is over; the salts stay taken, and the host is told to come back until none is left', T, async (t) => {
  const s = await stored(4096, above)
  // what else a tick lets go: its first pieces, before the stars
  for (let i = 0; i < 20; i++) KINDS.effect.put(s, i)
  for (let i = 0; i < 5; i++) KINDS.key.put(s, i)
  const effects = Object.keys(s.effects), first = []
  const { left, end, commits } = await ticks(s, LATE, { between: (now) => { first.push(effects.filter((d) => Object.hasOwn(now.effects, d)).length) } })
  t.diagnostic(`left over the bound after each tick: ${left.join(', ')}; rows of the commits: ${commits.map((c) => c.rows).join(', ')}`)
  assert.ok(left.length >= 4 && left[0] < 4096 && falls(left) && left.at(-1) === 0, left.join(', '))
  assert.equal(first[0], 0, 'the other retention work commits with the first of them')
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => Object.hasOwn(end.addresses.keys, 'z6LSshown' + i)), Array(5).fill(false))
  for (const r of rels(end)) assert.deepEqual([r.tuples[0].starIn.assembly, r.tuples[0].starIn.lowerBound, r.tuples[0].starIn.hwm], [null, '5', '0'])
})

test('three relationships, each with an unfinished star over the bound: one tick lets all of them go', T, async () => {
  const { left, commits } = await ticks(await stored(3, above), LATE)
  assert.deepEqual([left, commits.length], [[0], 1])
})

test('36 contacts, each with an accepted star of the limit and 30 full chunks of the next one: the rows that stay are more bytes than one commit carries. They clear over several ticks, each accepted star kept', T, async (t) => {
  const { left, end, commits } = await ticks(await stored(36, full(LIMIT)), LATE)
  t.diagnostic(`left over the bound after each tick: ${left.join(', ')}; bytes of the commits: ${commits.map((c) => c.bytes).join(', ')}`)
  assert.ok(left.length > 1 && falls(left) && left.at(-1) === 0, left.join(', '))
  assert.ok(commits.reduce((n, c) => n + c.bytes, 0) > RECORD_LIMITS.commitBytes, 'more than one commit carries')
  for (const r of rels(end)) assert.deepEqual([r.tuples[0].starIn.accepted.blinded.length, r.tuples[0].starIn.lowerBound], [LIMIT * STAR_CHUNK, '5'])
})

test('one relationship with 800 chunks accepted and 30 open, a row larger than one commit carries: what is left of it is small, and one tick lets both go', T, async () => {
  const { left, end } = await ticks(await stored(1, full(800)), LATE)
  const i = end.relationships[relOf(0)].tuples[0].starIn
  assert.deepEqual([left, i.accepted, i.assembly, i.hwm, i.lowerBound], [[0], null, null, '4', '5'])
})

test('star data over the bound in a relationship no commit carries without it either: a tick sets it aside and says so once, no time is named for it but the day after, at which it is tried again; an app that keeps the timer does not run in circles, and the rest goes', T, async () => {
  const s = checked(await stored(3, above).then((s) => { full(LIMIT)(s.relationships[relOf(0)].tuples[0].starIn); return s }))
  const says = { bytes: 200_000, rows: 1000 }
  const H = await holder(s, 'aside', { bound: { says, holds: ALL }, resumeBudget: ALL }), at0 = async () => (await H.read()).relationships[relOf(0)].tuples[0].starIn.assembly
  // (nothing to send, so that no retry is due before the day)
  for (const i of [0, 1, 2]) for (const cls of ['star', 'groupStar']) assert.equal((await H.h.setClass(contactOf(i), cls, 'off', { when: LATE, actId: `${cls}/${i}` })).ok, true)
  assert.equal((await H.h.resume(LATE)).nextDueAt, LATE + 1000, 'a tick has something to do')
  const t = await H.h.tick(LATE + 1000)
  assert.deepEqual([oversized(t), over(await H.read()), t.nextDueAt], [[['expiry', 'star:' + relOf(0), contactOf(0)]], 1, LATE + 1000 + ASIDE_AGAIN])
  // it stands: neither the resume nor another tick names an earlier time for it, on a full hour or off it
  for (const at of [LATE + 1000, LATE + 1001, LATE + DAY / 2]) {
    const due = (await H.h.resume(at)).nextDueAt
    assert.ok(due === undefined || due >= LATE + 1000 + ASIDE_AGAIN, `${due - at} after the resume`)
    const again = await H.h.tick(at)
    assert.deepEqual([oversized(again), again.nextDueAt], [[], LATE + 1000 + ASIDE_AGAIN])
  }
  const day = await app(H, LATE + DAY / 2 + 1)
  assert.deepEqual([day.calls, day.soon], [2, 0], 'one tick and one resume, and nothing due')
  // the day after a commit carries it
  Object.assign(says, { bytes: 4e9 })
  const last = await H.h.tick(LATE + 1000 + ASIDE_AGAIN)
  assert.deepEqual([oversized(last), await at0(), over(await H.read())], [[], null, 0])
  const r = await H.h.resume(LATE + 1000 + ASIDE_AGAIN)
  assert.ok(r.nextDueAt === undefined || r.nextDueAt > LATE + 2000 + ASIDE_AGAIN)
})

test('star data set aside whose contact is removed: it goes with the act, and nothing is named for it any more', T, async () => {
  const s = checked(await stored(1, full(LIMIT))), says = { bytes: 200_000, rows: 1000 }
  const H = await holder(s, 'changed', { bound: { says, holds: ALL }, resumeBudget: ALL })
  assert.equal(oversized(await H.h.tick(LATE)).length, 1)
  assert.equal((await H.h.depart(contactOf(0), { when: LATE + 1, actId: 'gone' })).ok, true)
  assert.equal(over(await H.read()), 0)
  const t = await H.h.tick(LATE + 2)
  assert.ok(t.nextDueAt !== LATE + 2 && oversized(t).length === 0)
})
