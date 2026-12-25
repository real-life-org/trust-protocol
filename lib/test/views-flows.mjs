// views-flows — a small world around the views of the star and the group star, the stocks it is left in, and
// what can happen from each of them (trust-views.test.mjs, fixtures/views-v16/gen-flows.mjs).
//
// The world: A holds the contact B over two relationships (r-B, whose identity the entry carries, and r-B2, an
// alias: another holder on the other side), the contact C over one, and one group, sealed toward B by a setting
// and filler toward C: the star's view is one for every recipient, the group star's is not. Every other person is
// a real holder that receives and acknowledges.
//
// Nothing here reads the form a state keeps its views in but `sides`, which gives every sender side with its
// contents beside it, whichever form the state has. So the same stocks and flows run under a library of codec 16
// and under this one, and what they leave can be compared.
import { digestBytes, b64uOf, createHolder, decodeState } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { T0, DAY } from './pair-fixture.mjs'
import { STAR, GSTAR, person, network, router, state, edit } from './star-fixture.mjs'
import { inlined } from './views-form.mjs'

export const HOUR = 3_600_000
const FILLS = { A: 0xe1, B: 0xe2, B2: 0xe3, C: 0xe4 }
const HB = 'did:key:zHeadOfB'
const HC = ['did:key:zHeadOfC', 'did:key:zHeadOfC2', 'did:key:zHeadOfC3']

/** The world, nothing sent yet. */
export async function world () {
  const A = await person('A', FILLS.A), B = await person('B', FILLS.B), B2 = await person('B2', FILLS.B2), C = await person('C', FILLS.C)
  const gid = await digestBytes(new Uint8Array(32).fill(0x1c)), memberLabel = 'group/' + gid
  const m = await A.keys.anchorOf(memberLabel), memberOp = 'oid:' + b64uOf(new Uint8Array(32).fill(0x1c))
  const net = await network([A, B, B2, C], [[A, B], [A, B2], [A, C]], {
    build: {
      A: (b) => b.entry('B').contact('B', { anchorHead: HB }).entry('C').contact('C', { anchorHead: HC[0] }).with((s) => {
        // r-B2 is a second relationship of the entry B: its own identity, B2, is an alias of the entry
        delete s.contacts.B2
        Object.assign(s.contacts.B, { relIds: ['r-B', 'r-B2'], aliases: ['B2'], groupSettings: { [gid]: 'on' } })
        s.relationships['r-B2'].tuples[0].entryId = 'B'
        for (const r of ['r-B', 'r-B2']) s.relationships[r].heldCounterpartHead = HB
        s.relationships['r-C'].heldCounterpartHead = HC[0]
        s.groups[gid] = { id: gid, memberLabel, rules: { vouchThreshold: '1' }, listed: true, name: 'G', roster: {}, phase: 'member', invitations: {}, evidence: {}, preludes: {}, syncs: {}, memberAnchor: m.anchor, memberOp }
      }),
    },
  })
  return { A, B, B2, C, net, gid, held: {} }
}

/** The world as a text can carry it: every person's pair sides and stored state, and the documents held back. */
export async function frozen (w) {
  const persons = {}
  for (const n of Object.keys(FILLS)) persons[n] = { pairs: Object.fromEntries(Object.entries(w[n].pairs).map(([k, { seed: _s, ...side }]) => [k, side])), state: JSON.parse(JSON.stringify(await state(w[n]))) }
  return { gid: w.gid, persons, held: JSON.parse(JSON.stringify(w.held)) }
}
/** The world a text carried, opened: each stored state is decoded as an app decodes it (through the migrations
 *  where it is of an earlier codec) and a holder opened over it. */
export async function thawed (f) {
  const w = { gid: f.gid, held: structuredClone(f.held) }
  for (const [n, fill] of Object.entries(FILLS)) {
    const p = await person(n, fill)
    p.pairs = Object.fromEntries(Object.entries(f.persons[n].pairs).map(([k, side]) => [k, { ...side, seed: p.seed }]))
    p.store = new InMemoryStore()
    await p.store.commit(null, decodeState(JSON.stringify(f.persons[n].state)))
    p.holder = await createHolder({ store: p.store, keys: p.keys })
    w[n] = p
  }
  w.net = router([w.A, w.B, w.B2, w.C])
  return w
}

let acts = 0
const ok = (r, what) => { if (r.ok !== true) throw new Error(`${what}: ${JSON.stringify(r).slice(0, 300)}`); return r }
const depart = async (w, input, when) => ok(await w.A.holder.act('trust.depart', input, when, { actId: `views-${++acts}` }), 'trust.depart')
const kinds = (outbound) => outbound.filter((o) => o.type === STAR || o.type === GSTAR).map((o) => `${o.type === STAR ? 'star' : 'group-star'} to ${o.recipient.contactId}`).sort()
/** C presents another anchor head: the star's view changes */
const moveC = (w, i) => edit(w.A, (s) => { s.contacts.C.anchorHead = HC[i]; s.relationships['r-C'].heldCounterpartHead = HC[i] })
/** what of `outbound` goes to a relationship A still holds */
const stillHeld = async (w, outbound) => { const s = await state(w.A); return outbound.filter((o) => Object.values(s.relationships).some((r) => r.tuples.some((t) => t.rkid === o.recipient.rkid))) }

/**
 * The stocks: how the world stands before a flow.
 *   fresh     nothing sent
 *   baseline  every star and group star sent and acknowledged
 *   flights   after `baseline`, C's head moved twice: the star stands under salts 2 and 3 toward everyone, both in
 *             flight, their documents held back (`held.s2`, `held.s3`)
 *   renamed   after `baseline`, the relationship r-B was removed (the entry B is B2 from then on), then C's head
 *             moved: salt 2 in flight toward r-B2 and r-C, its documents held back (`held.s2`)
 */
export const STOCKS = {
  async fresh () { return world() },
  async baseline () { const w = await world(); await w.net.pump(T0); return w },
  async flights () {
    const w = await STOCKS.baseline()
    await moveC(w, 1); w.held.s2 = (await w.A.holder.resume(T0 + 10)).outbound
    await moveC(w, 2); w.held.s3 = (await w.A.holder.resume(T0 + 20)).outbound
    return w
  },
  async renamed () {
    const w = await STOCKS.baseline()
    await depart(w, { contactId: 'B', relationshipId: 'r-B' }, T0 + 5)
    await moveC(w, 1); w.held.s2 = (await w.A.holder.resume(T0 + 10)).outbound
    return w
  },
}

/**
 * The flows, by the stock they start from. Each returns what it has to say beside the state it leaves: the stars
 * and group stars a resume handed out (`issued`), the events of a delivery (`events`).
 */
export const FLOWS = {
  fresh: {
    /** the first star goes out; the contact C is removed before anyone answers; then everyone answers */
    async 'a contact removed with its first salt in flight' (w) {
      const first = (await w.A.holder.resume(T0)).outbound
      await depart(w, { contactId: 'C' }, T0 + 1)
      await w.net.deliver(await stillHeld(w, first), T0 + 2)
      const next = (await w.A.holder.resume(T0 + 3)).outbound
      await w.net.deliver(next, T0 + 4)
      return { first: kinds(first), issued: kinds(next) }
    },
    /** the first star goes out, a tick passes, then everyone answers */
    async 'a tick, then the answers' (w) {
      const first = (await w.A.holder.resume(T0)).outbound
      await w.A.holder.tick(T0 + HOUR)
      await w.net.deliver(first, T0 + HOUR + 1)
      return { issued: kinds((await w.A.holder.resume(T0 + HOUR + 2)).outbound) }
    },
    /** the first star goes out, everyone answers, then a tick passes */
    async 'the answers, then a tick' (w) {
      const first = (await w.A.holder.resume(T0)).outbound
      await w.net.deliver(first, T0 + 1)
      await w.A.holder.tick(T0 + HOUR)
      return { issued: kinds((await w.A.holder.resume(T0 + HOUR + 2)).outbound) }
    },
  },
  baseline: {
    /** r-B, whose identity the entry B carries, is removed: the entry is B2 from then on, and nothing else changed */
    async 'an entry renamed' (w) {
      const r = await depart(w, { contactId: 'B', relationshipId: 'r-B' }, T0 + 100)
      const issued = kinds((await w.A.holder.resume(T0 + 101)).outbound)
      await w.net.pump(T0 + 102)
      return { contacts: Object.keys((await state(w.A)).contacts).sort(), departed: r.events.filter((e) => e.type === 'contact.departed').length, issued }
    },
    /** the contact C is removed: the view changes, a new salt goes to those who stay */
    async 'a contact removed' (w) {
      await depart(w, { contactId: 'C' }, T0 + 100)
      const out = (await w.A.holder.resume(T0 + 101)).outbound
      await w.net.deliver(out, T0 + 102)
      return { issued: kinds(out) }
    },
  },
  flights: {
    async 'salt 3 answered, then salt 2' (w) {
      await w.net.deliver(w.held.s3, T0 + 30)
      const late = await w.net.deliver(w.held.s2, T0 + 31)
      return { below: late.filter((l) => l.type === STAR).map((l) => l.r.disposition), issued: kinds((await w.A.holder.resume(T0 + 32)).outbound) }
    },
    async 'salt 2 answered, then salt 3' (w) {
      await w.net.deliver(w.held.s2, T0 + 30)
      await w.net.deliver(w.held.s3, T0 + 31)
      return { issued: kinds((await w.A.holder.resume(T0 + 32)).outbound) }
    },
    /** salt 3 is reported failed and a day passes; then its answers come */
    async 'salt 3 given up, a day passes, then its answers come' (w) {
      for (const o of w.held.s3) await w.A.holder.report({ digest: o.digest, status: 'failed', reason: 'unroutable' }, T0 + 30)
      await w.A.holder.tick(T0 + DAY)
      const log = await w.net.deliver(w.held.s3, T0 + DAY + 1)
      return { events: log.filter((l) => l.to === 'A').flatMap((l) => l.r.events.map((e) => [e.type, e.status, e.late].join(' '))).sort() }
    },
    async 'a tick, then salt 3 answered' (w) {
      await w.A.holder.tick(T0 + HOUR)
      await w.net.deliver(w.held.s3, T0 + HOUR + 1)
      return { issued: kinds((await w.A.holder.resume(T0 + HOUR + 2)).outbound) }
    },
    async 'salt 3 answered, then a tick' (w) {
      await w.net.deliver(w.held.s3, T0 + 30)
      await w.A.holder.tick(T0 + HOUR)
      return { issued: kinds((await w.A.holder.resume(T0 + HOUR + 2)).outbound) }
    },
    /** the entry is renamed while salts 2 and 3 are in flight; then those who stay answer salt 3 */
    async 'an entry renamed between a salt and its answer' (w) {
      await depart(w, { contactId: 'B', relationshipId: 'r-B' }, T0 + 30)
      await w.net.deliver(await stillHeld(w, w.held.s3), T0 + 31)
      return { issued: kinds((await w.A.holder.resume(T0 + 32)).outbound) }
    },
    /** the contact C is removed while salts 2 and 3 are in flight; those who stay answer salt 3; the changed view goes out */
    async 'a contact removed with salts in flight' (w) {
      await depart(w, { contactId: 'C' }, T0 + 30)
      await w.net.deliver(await stillHeld(w, w.held.s3), T0 + 31)
      const out = (await w.A.holder.resume(T0 + 32)).outbound
      await w.net.deliver(out, T0 + 33)
      return { issued: kinds(out) }
    },
  },
  renamed: {
    async 'the salt in flight answered' (w) {
      await w.net.deliver(w.held.s2, T0 + 30)
      return { issued: kinds((await w.A.holder.resume(T0 + 31)).outbound) }
    },
    /** r-B2 was the last relationship of the entry: nothing is left of it but in the views already sent */
    async 'the renamed entry removed, then the answers' (w) {
      await depart(w, { contactId: 'B2' }, T0 + 30)
      await w.net.deliver(await stillHeld(w, w.held.s2), T0 + 31)
      const out = (await w.A.holder.resume(T0 + 32)).outbound
      await w.net.deliver(out, T0 + 33)
      return { issued: kinds(out) }
    },
  },
}

const sideOf = (o) => ({
  lastSalt: o.lastSalt, hwm: o.hwm, baseline: o.snapshot,
  inflight: Object.fromEntries(Object.entries(o.inflight).map(([salt, f]) => [salt, { view: f.view, documents: f.digests.length, acked: f.acked.length }])),
})
/** Every sender side of a state with its contents beside it, by relationship; the same of either form. */
export function sides (s) {
  const old = Object.hasOwn(s, 'trustViews') ? inlined(s) : s
  return Object.fromEntries(Object.keys(old.relationships).sort().map((id) => [id, old.relationships[id].tuples.map((t) => ({ star: sideOf(t.starOut), groupStar: sideOf(t.groupStarOut) }))]))
}
/** What a flow left: what it said, and A's sender sides. */
export const outcomeOf = async (w, said) => ({ said, sides: sides(await state(w.A)) })
