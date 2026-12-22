// The displayer's counter-step and its prompts once a second encounter was
// united with the first (Trust 6a.4, 6240: one of the two tuples leads,
// the one of the higher rank). The request that stands is the one of the
// newest encounter, by the time of the own card (standingRequest), whichever
// tuple leads: the step issues on it, also where both records were booked at
// one time; the prompt of the record nothing can accept any more goes with
// the next resume.
// A request is asked only while the relationship is not verified both ways:
// chained onto one that is, it goes the same way.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { T0, opts, scanned, settle, communityPerson } from './holder-fixture.mjs'
import { issuanceEnd } from '../dist/encounter.js'

const records = async (P) => Object.values((await P.read()).encounter.records)
const prompts = async (P) => (await P.h.prompts()).filter((p) => p.kind === 'encounter-confirm')

/** Bea showed two cards, Al scanned both; both bundles reached Bea, at
 *  `at1` and `at2`; neither prompt is answered. Then the continuity chains
 *  the second encounter into the first, without a resume of Bea after it. */
async function twoOpenThenChained ({ at1 = T0 + 2000, at2 = T0 + 62_000 } = {}) {
  const A = await communityPerson(0xa1), B = await communityPerson(0xb1)
  const s1 = await scanned(A, B, T0)
  const s2 = await scanned(A, B, T0 + 60_000)
  const g1 = await B.h.receive(s1.bundle.envelope, at1)
  const g2 = await B.h.receive(s2.bundle.envelope, at2)
  assert.deepEqual([g1.disposition, g2.disposition], ['unique', 'unique'])
  const [first, second] = [s1, s2].map((s) => `encounter:${s.card.challenge.value}`)
  assert.deepEqual((await prompts(B)).map((p) => p.id).sort(), [first, second].sort())
  return { A, B, s1, s2, g1, g2, first, second }
}

/** the continuity runs until Bea holds one contact; returns that contact */
async function chain ({ A, B, g1, g2 }, when) {
  let out = [...g1.outbound, ...g2.outbound]
  for (let i = 0; i < 12 && (await B.h.contacts()).length > 1; i++) {
    await settle([A, B], out, when + i * 60_000)
    out = []
  }
  const cs = await B.h.contacts()
  assert.equal(cs.length, 1, 'chained: one contact')
  assert.equal(cs[0].aliases.length, 1)
  return cs[0]
}
const deactivated = async (B, own) => {
  const s = await B.read()
  const r = s.encounter.records[own]
  return Object.values(s.relationships).flatMap((rel) => rel.tuples).find((t) => t.ownPairLabel === r.label)?.deactivated === true
}

// booked apart, and at one time (then the displaced record stands first)
/** The record of the newer card stands (`live`), the other is displaced (`dead`); one of the two tuples leads */
const standing = async (w) => {
  const own = (p) => p.slice('encounter:'.length)
  assert.deepEqual([await deactivated(w.B, own(w.first)), await deactivated(w.B, own(w.second))].filter(Boolean).length, 1, 'one tuple is the head')
  return { own, live: w.second, dead: w.first }
}
for (const [name, how, tie] of [
  ['', {}, false],
  [', also with both records booked at one time', { at1: T0 + 62_000, at2: T0 + 62_000 }, true],
]) {
  test(`encounter after a re-encounter is united: the counter-step issues on the record of the newest encounter${name}`, async () => {
    const w = await twoOpenThenChained(how)
    const b = await chain(w, T0 + 120_000)
    const { own, live, dead } = await standing(w)
    if (tie) assert.deepEqual((await records(w.B)).map((r) => r.at), [T0 + 62_000, T0 + 62_000])
    // under the entry and under the alias alike
    for (const id of [b.id, b.aliases[0]]) {
      const r = await w.B.h.counter(id, { ...opts(T0 + 900_000), actId: `counter-${id}` })
      // the first call issues, the second finds it issued on the record that takes it
      if (id === b.id) assert.equal(r.ok, true, JSON.stringify(r))
      else assert.deepEqual(r, { ok: false, code: 'tuple-deactivated' }, 'only the displaced record is left')
    }
    const byOwn = Object.fromEntries((await records(w.B)).map((r) => [r.own, r.out !== null]))
    assert.deepEqual([byOwn[own(live)], byOwn[own(dead)]], [true, false], 'issued on the standing record, not on the displaced one')
  })
}

test('encounter after a re-encounter is united: the prompt of the record nothing can accept goes with the next resume; the other stays and accepts', async () => {
  const w = await twoOpenThenChained()
  await chain(w, T0 + 120_000)
  const { own, live, dead } = await standing(w)
  // the continuity's own resumes ran the sweep: only the prompt that can be accepted is open
  await w.B.h.resume(T0 + 900_000)
  assert.deepEqual((await prompts(w.B)).map((p) => p.id), [live])
  // a decision that still names the gone prompt is answered as for any prompt that is gone
  assert.deepEqual(await w.B.h.decide(dead, 'accept', opts(T0 + 901_000)), { ok: false, code: 'unknown-prompt' })
  const d = await w.B.h.decide(live, 'accept', opts(T0 + 902_000))
  assert.equal(d.ok, true, JSON.stringify(d))
  assert.deepEqual(await prompts(w.B), [])
  // the record stays (an invariant names it for no prompt now): nothing else of it changed
  assert.equal((await records(w.B)).find((r) => r.own === own(dead)).out, null)
})

test('encounter after a chaining: the commit that deactivates the tuple wakes the sweep (nextDueAt is that commit\'s time)', async () => {
  const w = await twoOpenThenChained()
  // run the continuity by hand and watch for the commit that leaves a dead prompt
  let out = [...w.g1.outbound, ...w.g2.outbound]
  let woke = null
  const own = (p) => p.slice('encounter:'.length)
  for (let round = 0; round < 40 && woke === null; round++) {
    const when = T0 + 120_000 + round * 30_000
    for (const p of [w.A, w.B]) {
      const r = await p.h.resume(when)
      out.push(...r.outbound)
      if (p === w.B && ((await deactivated(w.B, own(w.first))) || (await deactivated(w.B, own(w.second)))) && (await prompts(w.B)).length === 2) woke = { nextDueAt: r.nextDueAt, when }
    }
    while (out.length && woke === null) {
      const o = out.shift()
      const to = Object.hasOwn((await w.A.read()).addresses.keys, o.envelope.rkid) ? w.A : Object.hasOwn((await w.B.read()).addresses.keys, o.envelope.rkid) ? w.B : null
      if (!to) continue
      const got = await to.h.receive(o.envelope, when)
      if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
      if (to === w.B && ((await deactivated(w.B, own(w.first))) || (await deactivated(w.B, own(w.second)))) && (await prompts(w.B)).length === 2) woke = { nextDueAt: got.nextDueAt, when }
    }
  }
  assert.notEqual(woke, null, 'a commit left a prompt on a deactivated tuple')
  assert.equal(woke.nextDueAt, woke.when, 'the holder asks for a resume now')
  await w.B.h.resume(woke.when)
  assert.equal((await prompts(w.B)).length, 1)
})

// Two contacts merged by hand (Trust 2140): both tuples stay active heads, nothing is deactivated. The
// two records were booked at one time; the window of the earlier encounter ends a minute before the other's.
for (const youngerFirst of [true, false]) {
  test(`encounter, two records of a merged contact booked at one time (${youngerFirst ? 'the later card first' : 'the earlier card first'}): past the earlier window the counter-step issues on the record whose window is open`, async () => {
    const A = await communityPerson(0xa2), B = await communityPerson(0xb2)
    const s1 = await scanned(A, B, T0)
    const s2 = await scanned(A, B, T0 + 60_000)
    const at = T0 + 62_000
    for (const s of youngerFirst ? [s2, s1] : [s1, s2]) assert.equal((await B.h.receive(s.bundle.envelope, at)).disposition, 'unique')
    const two = await B.h.contacts()
    assert.equal(two.length, 2)
    assert.equal((await B.h.merge(two.map((c) => c.id), opts(T0 + 63_000))).ok, true)
    const [b] = await B.h.contacts()
    assert.equal((await B.h.contacts()).length, 1)
    const recs = await records(B)
    assert.deepEqual(recs.map((r) => r.at), [at, at])
    const end = (r) => issuanceEnd(Date.parse(r.card.challenge.issuedAt))
    const [earlier, later] = [...recs].sort((x, y) => end(x) - end(y))
    assert.ok(end(later) > end(earlier))
    // a second past the earlier record's window, inside the later one's
    const when = end(earlier) + 1000
    assert.ok(when < end(later))
    const r = await B.h.counter(b.id, opts(when))
    assert.equal(r.ok, true, JSON.stringify(r))
    const after = Object.fromEntries((await records(B)).map((x) => [x.own, x.out !== null]))
    assert.deepEqual([after[later.own], after[earlier.own]], [true, false])
  })
}

// ── a request only while the relationship is not verified both ways ──

/** Al and Bea met and both confirmed (verified both ways). Bea shows a
 *  card again, Al scans it, the bundle reaches Bea: a fresh contact with
 *  its request. `chain` runs the continuity without answering it. */
async function metThenAgain ({ confirmFirst = true } = {}) {
  const A = await communityPerson(0xa3), B = await communityPerson(0xb3)
  const s1 = await scanned(A, B, T0)
  const g1 = await B.h.receive(s1.bundle.envelope, T0 + 2000)
  const p1 = (await prompts(B))[0]
  let out = [...g1.outbound]
  if (confirmFirst) out.push(...(await B.h.decide(p1.id, 'accept', opts(T0 + 3000))).outbound)
  else assert.equal((await B.h.decide(p1.id, 'decline', opts(T0 + 3000))).ok, true)
  await settle([A, B], out, T0 + 4000)
  const s2 = await scanned(A, B, T0 + 600_000)
  const g2 = await B.h.receive(s2.bundle.envelope, T0 + 602_000)
  const second = `encounter:${s2.card.challenge.value}`
  assert.deepEqual((await prompts(B)).map((p) => p.id), [second], 'the fresh contact has its request: nothing says yet it is the same person')
  const chain = async () => {
    let o = [...g2.outbound]
    for (let i = 0; i < 12 && (await B.h.contacts()).length > 1; i++) { await settle([A, B], o, T0 + 660_000 + i * 60_000); o = [] }
    assert.equal((await B.h.contacts()).length, 1, 'chained: one contact')
  }
  return { A, B, second, chain }
}

test('encounter after a chaining: met and confirmed before, met again — once the continuity shows it is the same relationship the request goes, undecided; both stay verified both ways', async () => {
  const { A, B, second, chain } = await metThenAgain()
  await chain()
  await B.h.resume(T0 + 2_000_000)
  assert.deepEqual(await prompts(B), [], 'no request for a meeting that changes nothing the human sees')
  assert.deepEqual(await B.h.decide(second, 'accept', opts(T0 + 2_001_000)), { ok: false, code: 'unknown-prompt' })
  assert.equal((await B.h.contacts())[0].verification, 'mutual')
  assert.equal((await A.h.contacts())[0].verification, 'mutual')
  const r = (await records(B)).find((x) => `encounter:${x.own}` === second)
  assert.equal(r.out, null, 'nothing was issued for it')
})

test('encounter after a chaining: met before and never confirmed, met again — the request of the second meeting stays through the chaining and its accept verifies both ways', async () => {
  const { A, B, second, chain } = await metThenAgain({ confirmFirst: false })
  await chain()
  await B.h.resume(T0 + 2_000_000)
  assert.deepEqual((await prompts(B)).map((p) => p.id), [second])
  const d = await B.h.decide(second, 'accept', opts(T0 + 2_001_000))
  assert.equal(d.ok, true, JSON.stringify(d))
  await settle([A, B], d.outbound, T0 + 2_002_000)
  assert.equal((await B.h.contacts())[0].verification, 'mutual')
  assert.equal((await A.h.contacts())[0].verification, 'mutual')
})

test('encounter after a chaining: a contact merged by hand into one verified both ways keeps its request — a merge does not show the two are one relationship', async () => {
  const A = await communityPerson(0xa4), B = await communityPerson(0xb4), D = await communityPerson(0xd4)
  const s1 = await scanned(A, B, T0)
  const g1 = await B.h.receive(s1.bundle.envelope, T0 + 2000)
  const d1 = await B.h.decide((await prompts(B))[0].id, 'accept', opts(T0 + 3000))
  await settle([A, B], [...g1.outbound, ...d1.outbound], T0 + 4000)
  const known = (await B.h.contacts())[0]
  assert.equal(known.verification, 'mutual')
  const s2 = await scanned(D, B, T0 + 600_000)
  await B.h.receive(s2.bundle.envelope, T0 + 602_000)
  const other = (await B.h.contacts()).find((c) => c.id !== known.id)
  assert.equal((await B.h.merge([known.id, other.id], opts(T0 + 603_000))).ok, true)
  await B.h.resume(T0 + 604_000)
  assert.deepEqual((await prompts(B)).map((p) => p.id), [`encounter:${s2.card.challenge.value}`])
})

test('encounter after a chaining: confirmed before, but the own credential never arrived — met again, the request stays through the chaining, and its accept is what verifies the counterpart (review of #274)', async () => {
  const A = await communityPerson(0xa5), B = await communityPerson(0xb5)
  const s1 = await scanned(A, B, T0)
  const g1 = await B.h.receive(s1.bundle.envelope, T0 + 2000)
  const d1 = await B.h.decide((await prompts(B))[0].id, 'accept', opts(T0 + 3000))
  const lost = new Set(d1.outbound.map((o) => o.digest))
  // Bea's credential never reaches Al: the carrier loses every sending of it
  const keep = (o) => !lost.has(o.digest)
  await settle([A, B], [...g1.outbound, ...d1.outbound], T0 + 4000, { keep })
  assert.equal((await A.h.contacts())[0].verification, 'outgoing')
  assert.equal((await B.h.contacts())[0].verification, 'mutual')
  const s2 = await scanned(A, B, T0 + 600_000)
  const g2 = await B.h.receive(s2.bundle.envelope, T0 + 602_000)
  const second = `encounter:${s2.card.challenge.value}`
  let o = [...g2.outbound]
  for (let i = 0; i < 12 && (await B.h.contacts()).length > 1; i++) { await settle([A, B], o, T0 + 660_000 + i * 60_000, { keep }); o = [] }
  assert.equal((await B.h.contacts()).length, 1, 'chained: one contact')
  await B.h.resume(T0 + 2_000_000)
  assert.deepEqual((await prompts(B)).map((p) => p.id), [second], 'Al does not hold her credential: the request is what repairs it')
  const d2 = await B.h.decide(second, 'accept', opts(T0 + 2_001_000))
  assert.equal(d2.ok, true, JSON.stringify(d2))
  await settle([A, B], d2.outbound, T0 + 2_002_000, { keep })
  assert.equal((await A.h.contacts())[0].verification, 'mutual')
})

test('encounter after a chaining: a relationship behind two entries (2145) — the request of the entry that shows only the counterpart\'s credential stays, though the other entry of the relationship is verified both ways (review of #274; the state set up by hand)', async () => {
  const { B, second, chain } = await metThenAgain()
  await chain()
  await B.h.resume(T0 + 2_000_000)
  assert.deepEqual(await prompts(B), [])
  // the later tuple under an entry of its own, as where the appended tuple held one (2145), and its request open again
  const { state, version } = await B.store.read()
  const s = structuredClone(state)
  const r2 = s.encounter.records[second.slice('encounter:'.length)]
  const rel = Object.values(s.relationships).find((r) => r.tuples.some((t) => t.ownPairLabel === r2.label))
  const known = Object.values(s.contacts).find((c) => c.relIds.includes(rel.id))
  const alias = known.aliases[0]
  known.aliases = []
  known.pos = known.pos ?? '0'; known.status = 'admitted'
  s.contacts[alias] = { ...structuredClone(known), id: alias, pos: String(Number(known.pos) + 1), aliases: [], relIds: [rel.id] }
  s.entryOrder.nextPos = String(Number(known.pos) + 2)
  rel.tuples.find((t) => t.ownPairLabel === r2.label).entryId = alias
  s.prompts[second] = { id: second, kind: 'encounter-confirm', contactId: alias, openedAt: T0 + 602_000, expiresAt: T0 + 30 * 86_400_000 }
  assert.equal((await B.store.commit(version, s)).ok, true)
  const views = await B.h.contacts()
  assert.deepEqual(views.map((c) => c.verification).sort(), ['incoming', 'mutual'])
  await B.h.resume(T0 + 2_100_000)
  assert.deepEqual((await prompts(B)).map((p) => p.id), [second])
})

test('encounter after a chaining: the carrier\'s report that the own credential was delivered does not end the later request; the counterpart\'s acknowledgement of it does (review of #274)', async () => {
  const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
  const A = await communityPerson(0xa7), B = await communityPerson(0xb7)
  const s1 = await scanned(A, B, T0)
  const g1 = await B.h.receive(s1.bundle.envelope, T0 + 2000)
  const d1 = await B.h.decide((await prompts(B))[0].id, 'accept', opts(T0 + 3000))
  const counter = d1.outbound[0]
  // Al takes Bea's credential, but his acknowledgements of it are held back; the carrier reports it delivered
  const acks = []
  const got = await A.h.receive(counter.envelope, T0 + 3500)
  acks.push(...got.outbound.filter((o) => o.type === ACK))
  assert.equal(acks.length, 1)
  assert.equal((await B.h.report({ digest: counter.digest, status: 'delivered' }, T0 + 3600)).ok, true)
  const held = new Set(acks.map((o) => o.digest))
  const keep = (o) => !held.has(o.digest) && o.digest !== counter.digest
  await settle([A, B], [...g1.outbound, ...got.outbound.filter((o) => o.type !== ACK)], T0 + 4000, { keep })
  assert.equal((await A.h.contacts())[0].verification, 'mutual')
  const s2 = await scanned(A, B, T0 + 600_000)
  const g2 = await B.h.receive(s2.bundle.envelope, T0 + 602_000)
  const second = `encounter:${s2.card.challenge.value}`
  let o = [...g2.outbound]
  for (let i = 0; i < 12 && (await B.h.contacts()).length > 1; i++) { await settle([A, B], o, T0 + 660_000 + i * 60_000, { keep }); o = [] }
  assert.equal((await B.h.contacts()).length, 1, 'chained: one contact')
  await B.h.resume(T0 + 2_000_000)
  assert.deepEqual((await prompts(B)).map((p) => p.id), [second], 'delivered by the carrier\'s word: the request stays')
  // the acknowledgement arrives: the record says so, and the request goes with the next resume
  const r = await B.h.receive(acks[0].envelope, T0 + 2_001_000)
  assert.equal(r.disposition, 'unique', JSON.stringify(r))
  await B.h.resume(T0 + 2_002_000)
  assert.deepEqual(await prompts(B), [])
})
