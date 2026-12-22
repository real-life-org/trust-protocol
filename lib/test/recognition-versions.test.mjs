#!/usr/bin/env node
// The recognition register against the published library (trust-protocol#271,
// step 4b-3c c-3). The other side of these runs is not a switch in this
// library: it is @real-life/trust-protocol 0.51.0 as npm serves it (the dev
// dependency `rltp-0-51`), the last published version, which follows the
// earlier rule and writes codec 13. The scenarios are those of
// test/fixtures/gen-recognition-legacy.mjs, each person on the library the
// run names.
//
//   - published against published, this library without the register against
//     itself, and one of each: the same end of the earlier rule's flow on
//     both sides, in all nine scenarios. (That 0.51.0 against itself rests
//     as written, after a day, is in test/recognition-legacy.test.mjs.)
//   - a holder of 0.51.0 is opened by this library over the store it wrote
//     (codec 13, read through the migrations) and begins; the other stays on
//     0.51.0: nothing breaks, nothing splits. Then the other begins too: one
//     relationship on both sides, in both orders
//   - a holder that keeps the register before the two meet again, against
//     0.51.0: each refuses the mapping of the other rule
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import * as publishedInternal from 'rltp-0-51/internal'
import { stateViolations, CODEC } from '../dist/internal.js'
import { SCENARIOS, NAMES, world, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, MAPPING_1, begins, carry, contactIds, read, shape, tuplesOf, said, arrivedOnce } from './fixtures/begin-bench.mjs'
import { assertEnd, ENDS, STARTS } from './fixtures/recognition-ends.mjs'

const OLD = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder, continuityTestModule: publishedTesting.continuityTestModule }
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const nameOf = (p, label) => Object.entries(p.sides).find(([, t]) => t.label === label)?.[0] ?? label

test('recognition-versions: the other side is the published library — 0.51.0, which writes codec 13; this library writes a later codec', () => {
  assert.deepEqual([publishedInternal.CODEC, CODEC > publishedInternal.CODEC], [13, true])
})

/** Carrying between two holders on different rules, with an account of it: what each took, what was
 *  acknowledged to each, and every refusal by who refused what and why. A document for a key neither holds (a
 *  person nobody runs) goes nowhere. */
async function mixedRun (people) {
  const refused = new Set(), taken = {}, acked = {}
  for (const p of people) { taken[p.name] = 0; acked[p.name] = 0 }
  const settle = async (when) => {
    for (let round = 0; round < 12; round++) {
      const out = []
      for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return
      while (out.length) {
        const o = out.shift()
        let to = null
        for (const p of people) if (Object.hasOwn((await read(p)).addresses.keys, o.envelope.rkid)) { to = p; break }
        if (!to) continue
        const got = await to.holder.receive(o.envelope, when)
        if (got.disposition === 'failed' || got.disposition === 'discarded') { refused.add(`${to.name} ${o.type.split('/spec/')[1]} ${got.ref ?? got.reason}`); continue }
        if (got.disposition === 'unique') { if (o.type === ACK) acked[to.name]++; else taken[to.name]++ }
        out.push(...got.outbound)
      }
    }
    throw new Error('no quiescence')
  }
  return { settle, refused, taken, acked }
}

/** The mixed phase by scenario, whichever side upgraded: whether the upgraded side refuses a mapping 0.1 of the
 *  other (`old01`: the earlier rule still has one to send) and the side on 0.51.0 a mapping 0.2 (`new02`: the
 *  register has one to hand over), and the tuples each side leads toward the other. */
const SETTLED = { old01: false, new02: true, heads: { A: ['x'], C: ['x'] } }
const OPEN = { old01: true, new02: true, heads: { A: ['P', 'x'], C: ['P', 'x'] } }
const MIXED = {
  'chain-closed': SETTLED,
  // the key of the tuple the chain replaced is gone on both sides: no mapping over the pair can be issued
  'chain-key-gone': { ...SETTLED, new02: false },
  // the one scenario whose sides lead different tuples: A chained, C holds the two apart
  'one-side-booked': { old01: true, new02: true, heads: { A: ['x'], C: ['P', 'x'] } },
  'flow-open': OPEN,
  'one-sided': { ...OPEN, heads: { A: ['x', 'y'], C: ['x', 'y'] } },
  'probe-open': OPEN,
  'chain-of-three': { ...SETTLED, heads: { A: ['y'], C: ['y'] } },
  'two-entries': SETTLED,
  'scan-open-request': SETTLED,
}

/** The messages of the mixed phase, per scenario and sender: to which contact, on which tuple the envelope
 *  travels, and under which contact the receiver shows it ('*': the one contact, where the app's ceremony gave
 *  the ids). Written out; `said` reads what happened at both ends. */
const BOTH = (on) => ({ A: [['C', on, 'A']], C: [['A', on, 'C']] })
const APART = { A: [['C', 'P', 'A'], ['C-x', 'x', 'A-x']], C: [['A', 'P', 'C'], ['A-x', 'x', 'C-x']] }
const WAYS = {
  'chain-closed': BOTH('x'),
  'chain-key-gone': BOTH('x'),
  'one-side-booked': { A: [['C', 'x', 'A']], C: [['A', 'P', 'C']] },
  'flow-open': APART,
  'one-sided': { A: [['C', 'x', 'A']], C: [['A', 'y', 'C']] },
  'probe-open': APART,
  'chain-of-three': BOTH('y'),
  'two-entries': BOTH('x'),
  'scan-open-request': { A: [['*', 'x', '*']], C: [['*', 'x', '*']] },
}

const reached = []
for (const name of NAMES) {
  for (const order of ['A', 'C']) {
    test(`recognition-versions: ${name}, written by 0.51.0, ${order} upgrades first — the holder is opened by this library over the store the published one wrote and begins: nothing of its relationships and contacts moves and the rules hold. While the other side stays on 0.51.0, for hours and then days, every document is carried, the refusals are exactly those written for the scenario (the mapping of the other rule, as a type), each side leads the tuples written for it, a message of each side reaches the other where both lead the same tuples, and both sides keep the relationships and contacts they had. When it upgrades too, carried without loss, each side holds every tuple the two opened in one relationship under the same head`, { timeout: 240_000 }, async () => {
      const { w } = await SCENARIOS[name]({ A: OLD, C: OLD })
      const people = order === 'A' ? [w.A, w.C] : [w.C, w.A]
      for (const p of people) assert.equal((await read(p)).codec, 13, 'a state of the published library')
      // after the last step of the scenario, while the probes the earlier rule kept are still kept
      let t = name === 'chain-key-gone' ? T1 + 101 * DAY : name === 'chain-of-three' ? T1 + DAY + HOUR : T1 + HOUR
      const at0 = {}
      for (const p of people) at0[p.name] = { contacts: (await contactIds(p)).length, rels: (await shape(p)).length }
      const shown0 = { A: await contactIds(w.A), C: await contactIds(w.C) }
      const asked = name === 'scan-open-request' ? (await w.C.holder.prompts()).filter((x) => x.kind === 'encounter-confirm') : []
      await begins(people[0], t += 1000, `${name}: ${people[0].name}`, STARTS[name][people[0].name])
      assert.deepEqual([(await read(people[0])).codec, (await read(people[1])).codec], [CODEC, 13])
      // a request that was open under 0.51.0 is the same request after the upgrade, and can be decided (it
      // lives a day: checked where C is the one that upgrades now)
      if (asked.length && people[0] === w.C) {
        const now = (await w.C.holder.prompts()).filter((x) => x.kind === 'encounter-confirm')
        const bare = ({ commitSeq: _, ...x }) => x
        assert.deepEqual(now.map(bare), asked.map(bare), 'the request C held is still open, the same')
        const d = await w.C.holder.decide(asked[0].id, 'accept', { when: t += 1000, actId: 'versions-accept' })
        assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200))
        assert.deepEqual([(await w.C.holder.prompts()).filter((x) => x.kind === 'encounter-confirm'), stateViolations(await read(w.C))], [[], []])
      }
      // one side on each rule, for hours and then days: every document is carried, and each has an outcome
      const mix = await mixedRun(people, w)
      for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += HOUR); await mix.settle(t) }
      for (let k = 0; k < 3; k++) { for (const p of people) await p.holder.tick(t += DAY); await mix.settle(t) }
      // nothing unites while one side follows the earlier rule, and nothing is lost: the relationships and the
      // contacts are those from before on both sides
      // (a contact entry may still merge into another under the earlier rule's anchor mappings: two-entries)
      for (const p of people) { const n = (await contactIds(p)).length; assert.deepEqual([(await shape(p)).length, n >= 1 && n <= at0[p.name].contacts], [at0[p.name].rels, true], `${name}: ${p.name} as it was while one side had upgraded`) }
      assert.deepEqual(stateViolations(await read(people[0])), [])
      // what is refused in the mixed phase is written per scenario (MIXED): the mapping of the other rule, as a
      // type, by the side that does not know it, and nothing else, by nobody, for no other reason
      const [up, old] = [people[0].name, people[1].name]
      const expect = MIXED[name]
      assert.deepEqual([...mix.refused].sort(), [...(expect.old01 ? [`${up} continuity-mapping/0.1 unknown-type`] : []), ...(expect.new02 ? [`${old} continuity-mapping/0.2 unknown-type`] : [])].sort(), `${name}: the refusals of the mixed phase`)
      // and the two still reach each other across the rules. The tuples each side leads are written; so is every
      // message of the mixed phase (WAYS): each side writes to every contact it shows of the other, and what is
      // read at both ends is compared: the tuple the envelope travels on, that the text is in the receiver's
      // inbox once, under which contact, and what the sender then says of it. An acknowledgement alone is no
      // arrival. One message of the eighteen runs does not arrive yet: where the sides lead different tuples and
      // the one still on 0.51.0 receives on the tuple it does not lead, it refuses (6240), as that version does;
      // the sender keeps the message, and it arrives once that side has upgraded (below)
      const headsOf = async (p) => (await shape(p)).map((r) => r.head).filter((h) => Object.hasOwn(w.A.sides, h) && Object.hasOwn(w.C.sides, h)).sort()
      assert.deepEqual({ A: await headsOf(w.A), C: await headsOf(w.C) }, expect.heads, `${name}: the tuples each side leads in the mixed phase`)
      const kept = []
      const exchanged = []
      for (const from of people) {
        const to = from === w.A ? w.C : w.A
        const shows = (await contactIds(from)).filter((id) => id !== 'D')
        const ways = WAYS[name][from.name]
        assert.equal(shows.length, ways.length, `${name}: ${from.name} shows ${shows.join(', ')}`)
        for (const [i, [contact, on, under]] of ways.entries()) {
          const id = contact === '*' ? shows[i] : contact
          assert.ok(shows.includes(id), `${name}: ${from.name} shows ${id}`)
          const text = `across the rules, ${from.name} to ${id}`
          const r = await said(from, to, id, text, t += 5000, `versions-msg-${name}-${order}-${from.name}-${i}`)
          const refusedHere = name === 'one-side-booked' && from === w.C && order === 'C'
          const want = refusedHere
            ? { on, disposition: 'failed', ref: 'RLTP-TRU-6240', inbox: 0, under: [], status: 'submitted' }
            : { on, disposition: 'unique', inbox: 1, under: [under === '*' ? (await contactIds(to))[0] : under], status: 'delivered' }
          const { digest, ...saw } = r
          assert.deepEqual(saw, want, `${name}: ${from.name} to ${id}, ${order} upgraded`)
          if (refusedHere) kept.push({ from, to, text, digest, under })
          exchanged.push(`${from.name}>${id}`)
        }
      }
      reached.push(`${name} ${order} ${exchanged.length} ${kept.length}`)
      await begins(people[1], t += 1000, `${name}: ${people[1].name}`)
      for (let k = 0; k < 6; k++) { for (const p of people) await p.holder.tick(t += HOUR); await carry(people, t) }
      for (let k = 0; k < 4; k++) { for (const p of people) await p.holder.tick(t += DAY); await carry(people, t) }
      // the end as it is written out per person (fixtures/recognition-ends.mjs): every tuple the two opened with
      // each other in one relationship under the head the rule states, the other person shown once, and whoever
      // else a side holds as before
      await assertEnd(w, name, shown0)
      // the message the mixed phase kept is in the inbox of the side that had refused it, once, and delivered
      for (const k of kept) {
        // (once, and under the contact written for it in WAYS: where it is shown is part of having arrived)
        await arrivedOnce(k.to, k.text, k.under, `${name}: the message kept in the mixed phase, after the upgrade`)
        assert.equal((await read(k.from)).outbox[k.digest].history.at(-1).status, 'delivered', `${name}: and the sender has it as delivered`)
      }
      // and at the end each side shows the other once and writes to it on the tuple that leads
      for (const from of people) {
        const to = from === w.A ? w.C : w.A
        const [id] = (await contactIds(from)).filter((x) => x !== 'D')
        const { digest: _, ...saw } = await said(from, to, id, `at the end, from ${from.name}`, t += 5000, `versions-end-${name}-${order}-${from.name}`)
        assert.deepEqual(saw, { on: ENDS[name].head, disposition: 'unique', inbox: 1, under: [(await contactIds(to)).filter((x) => x !== 'D')[0]], status: 'delivered' }, `${name}: ${from.name} at the end`)
      }
    })
  }
}

test('recognition-versions: where a kept message is shown is checked — the check of a message that arrived later takes it once, under the contact written for it: the same entry under another contact fails, and so does a second entry', async () => {
  const entry = { text: 'kept', contactId: 'C' }
  const to = (entries) => ({ name: 'A', holder: { inbox: async () => entries } })
  await arrivedOnce(to([entry, { text: 'another', contactId: 'WRONG' }]), 'kept', 'C', 'right')
  await assert.rejects(arrivedOnce(to([{ ...entry, contactId: 'WRONG' }]), 'kept', 'C', 'wrong contact'), /once, under C/)
  await assert.rejects(arrivedOnce(to([entry, entry]), 'kept', 'C', 'twice'), /once, under C/)
  await assert.rejects(arrivedOnce(to([]), 'kept', 'C', 'missing'), /once, under C/)
})

test('recognition-versions: the messages across the rules were exchanged in every run of the matrix — to every contact each side shows of the other; one message of all runs was kept and arrived after the upgrade', () => {
  assert.deepEqual([Object.keys(MIXED).sort(), Object.keys(WAYS).sort()], [[...NAMES].sort(), [...NAMES].sort()])
  assert.equal(reached.length, 2 * NAMES.length)
  assert.ok(reached.every((r) => Number(r.split(' ')[2]) >= 2), reached.join(' | '))
  assert.deepEqual(reached.filter((r) => !r.endsWith(' 0')), ['one-side-booked C 2 1'], reached.join(' | '))
})

for (const [first, second] of [['A', 'C'], ['C', 'A']]) {
  test(`recognition-versions: a holder that keeps the register meets a holder of 0.51.0 again (${first} keeps it) — it begins on its one relationship before the two meet again; they meet, and each refuses the mapping of the other rule: the one with the register the 0.1 of the published library, the published library the 0.2. Both hold the two tuples apart, and nothing else is refused. When the other upgrades and begins, the two tuples become one relationship on both sides`, { timeout: 240_000 }, async () => {
  const w = await world(`versions-meet-${first}`, { libs: { A: OLD, C: OLD } })
  const A = w[first], C = w[second]
  let t = T1
  await begins(A, t - 1000, 'A')
  await w.meet('x', t)
  const refused = { A: new Set(), C: new Set() }
  for (let k = 0; k < 4; k++) {
    for (let round = 0; round < 12; round++) {
      const out = []
      for (const p of w.both) out.push(...(await p.holder.resume(t)).outbound)
      if (!out.length) break
      while (out.length) {
        const o = out.shift()
        const to = w.owner(o.envelope.rkid)
        const got = await to.holder.receive(o.envelope, t)
        if (got.disposition === 'failed') refused[to.name].add(`${o.type.split('/spec/')[1]} ${got.reason}`)
        else out.push(...got.outbound)
      }
    }
    t += HOUR
  }
  assert.deepEqual([[...refused[first]], [...refused[second]]], [['continuity-mapping/0.1 unknown-type'], ['continuity-mapping/0.2 unknown-type']])
  assert.deepEqual([(await shape(A)).map((r) => r.tuples), (await shape(C)).map((r) => r.tuples)], [[['P'], ['x']], [['P'], ['x']]], 'apart on both sides')
  assert.deepEqual(stateViolations(await read(A)), [])
  await begins(C, t += 1000, 'C')
  for (let k = 0; k < 6; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
  for (let k = 0; k < 3; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) }
  const [a, c] = [await shape(A), await shape(C)]
  assert.deepEqual([a.map((r) => r.tuples), c.map((r) => r.tuples), a[0].head], [[['P', 'x']], [['P', 'x']], c[0].head])
})
}

test('recognition-versions: a message under way across the upgrade — two holders of 0.51.0 that chained each write to the other, and nothing is carried. A is opened by this library and begins. A\'s message, sealed by 0.51.0, is still in its outbox and is taken by C; C\'s, written to the A of before, is taken by the A that keeps the register; both are acknowledged and delivered', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']({ A: OLD, C: OLD })
  const { A, C } = w
  let t = T1 + HOUR
  const sent = {}
  for (const [from, text] of [[A, 'from A, before its upgrade'], [C, 'from C, to the A of before']]) {
    const s = await read(from)
    const rel = Object.values(s.relationships).find((r) => r.tuples.length > 0)
    const r = await from.holder.sendMessage(rel.contactId, text, { when: t += 1000, actId: `versions-under-way-${from.name}` })
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
    sent[from.name] = Object.assign({ text }, r.outbound.find((o) => o.type.endsWith('/message/0.1')))
  }
  await begins(A, t += 1000, 'A')
  const stillOut = (await read(A)).outbox[sent.A.digest]
  assert.deepEqual([stillOut.history.at(-1).status, stillOut.envelope], ['submitted', sent.A.envelope], 'the message of before is in the outbox as it was sealed')
  for (const [from, to] of [[A, C], [C, A]]) {
    const got = await to.holder.receive(sent[from.name].envelope, t += 1000)
    assert.equal(got.disposition, 'unique', `${to.name} takes it: ${JSON.stringify(got).slice(0, 200)}`)
    assert.equal((await from.holder.receive(got.outbound.find((o) => o.type === ACK).envelope, t += 1000)).disposition, 'unique')
    assert.equal((await read(from)).outbox[sent[from.name].digest].history.at(-1).status, 'delivered')
    // (arrived is what the receiver's inbox says, not what the acknowledgement says)
    assert.deepEqual((await to.holder.inbox()).filter((m) => m.text === sent[from.name].text).map((m) => m.text), [sent[from.name].text], `${to.name} reads it`)
  }
  assert.deepEqual(stateViolations(await read(A)), [])
})

test('recognition-versions: a message refused in the mixed phase ends as not delivered where the other side upgrades too late — one-side-booked: C has upgraded, A on 0.51.0 leads x and refuses what C writes on P (RLTP-TRU-6240). C tries again for seven days and A refuses each time. A upgrades after that: the message is failed at C (expired-by-adapter-policy), it is in no inbox, and it does not go out again', { timeout: 300_000 }, async () => {
  const { w } = await SCENARIOS['one-side-booked']()
  let t = T1 + HOUR
  await begins(w.C, t += 1000, 'C')
  const text = 'written in the mixed phase, never taken'
  const { digest, ...saw } = await said(w.C, w.A, 'A', text, t += 5000, 'versions-late')
  assert.deepEqual(saw, { on: 'P', disposition: 'failed', ref: 'RLTP-TRU-6240', inbox: 0, under: [], status: 'submitted' })
  // C alone for eight days; every retry of the message is handed to A, which is still on 0.51.0
  let retried = 0
  for (let k = 0; k < 8; k++) {
    await w.C.holder.tick(t += DAY)
    for (const o of (await w.C.holder.resume(t)).outbound) {
      if (o.digest !== digest) continue
      retried++
      const got = await w.A.holder.receive(o.envelope, t)
      assert.deepEqual([got.disposition, got.ref], ['failed', 'RLTP-TRU-6240'])
    }
  }
  assert.ok(retried >= 1, 'the message went out again in those days')
  const last = (await read(w.C)).outbox[digest].history.at(-1)
  assert.deepEqual([last.status, last.reason], ['failed', 'expired-by-adapter-policy'])
  // A upgrades now: too late for this message
  await begins(w.A, t += 1000, 'A')
  let again = 0
  for (let k = 0; k < 4; k++) {
    for (const p of w.both) await p.holder.tick(t += DAY)
    await carry(w.both, t, (o) => { if (o.digest === digest) again++; return false })
  }
  assert.equal(again, 0, 'it does not go out again')
  assert.deepEqual((await w.A.holder.inbox()).filter((m) => m.text === text), [])
  assert.equal((await read(w.C)).outbox[digest].history.at(-1).status, 'failed')
  // and the two are one contact to each other all the same: a message written now arrives
  const [id] = (await contactIds(w.C)).filter((x) => x !== 'D')
  const { digest: _, ...now } = await said(w.C, w.A, id, 'written after both upgraded', t += 5000, 'versions-late-after')
  assert.deepEqual([now.disposition, now.inbox, now.status], ['unique', 1, 'delivered'])
})
