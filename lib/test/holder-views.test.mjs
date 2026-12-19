#!/usr/bin/env node
// holder-views: Holder.views() — every view from one read of the store, all
// at one commit. One store.read for views() and any number of view calls
// after it, provenance included; the same answers as the single methods on
// the same state; bound to its commit across later commits; deep-frozen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { digestBytes } from '../dist/index.js'
import { InMemoryStore, stateBuilder } from '../dist/testing.js'
import { T0, ACK, ev, opts, met, person, scanned } from './holder-fixture.mjs'

let clock = T0 + 1_000_000
const tick = (n = 10_000) => (clock += n)

/** A person with a personal community over a store that counts its reads. */
async function countedPerson (fill) {
  const inner = new InMemoryStore()
  const genesis = await digestBytes(new Uint8Array(32).fill(fill ^ 0x5a))
  await inner.commit(null, stateBuilder({ at: T0 }).community(genesis, '1').build())
  const counter = { reads: 0 }
  const store = { read: () => { counter.reads++; return inner.read() }, commit: (v, next) => inner.commit(v, next) }
  return { ...(await person(fill, { store })), counter }
}

const ownerOf = async (people, o) => {
  for (const p of people) if (Object.hasOwn((await p.read()).addresses.keys, o.envelope.rkid)) return p
  return null
}

/** Delivers outbound and all it causes; `hold(o, to)` keeps a document back. */
async function route (people, outbound, when, { hold = () => false, rounds = 12 } = {}) {
  let out = [...outbound]
  for (let r = 0; r < rounds; r++) {
    for (const p of people) out.push(...(await p.h.resume(when)).outbound)
    if (!out.length) break
    while (out.length) {
      const o = out.shift()
      const to = await ownerOf(people, o)
      if (!to || hold(o, to)) continue
      const got = await to.h.receive(o.envelope, when)
      if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
    }
  }
}

async function join (people, inviter, invitee, groupId, contactId) {
  const inv = await inviter.h.invite(groupId, contactId, opts(tick()))
  assert.equal(inv.ok, true, JSON.stringify(inv))
  await route(people, inv.outbound, tick())
  const prompt = (await invitee.h.prompts()).find((p) => p.kind === 'group-invite' && p.groupId === groupId)
  const d = await invitee.h.decide(prompt.id, 'accept', opts(tick()))
  assert.equal(d.ok, true, JSON.stringify(d))
  await route(people, d.outbound, tick())
}

const MED = { kind: 'tsp-mediator', address: 'did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de' }

/** Jonas, whose views are read: contacts Noah and Lea, a group with Noah in
 *  it (Lea not yet), a message to Noah whose ack is held back, a message
 *  from Noah in the inbox, a shared-connect invitation shown, his accepted
 *  invitation to Noah's choir not yet sent (a pending join), and Ben's
 *  bundle waiting for his confirmation (an open prompt). */
async function world () {
  const jonas = await countedPerson(0x41)
  const [noah, lea, ben] = await Promise.all([0x42, 0x43, 0x44].map((s) => countedPerson(s)))
  const people = [jonas, noah, lea, ben]
  const jn = await met(jonas, noah, tick()), jl = await met(jonas, lea, tick())
  const f = await jonas.h.foundGroup({ name: 'Garten' }, opts(tick()))
  const groupId = ev(f, 'group.founded')[0].groupId
  await join(people, jonas, noah, groupId, jn.a.id)
  const fromNoah = await noah.h.sendMessage(jn.b.id, 'Tomatoes are in.', opts(tick()))
  await route(people, fromNoah.outbound, tick())
  const toNoah = await jonas.h.sendMessage(jn.a.id, 'Thanks.', opts(tick()))
  const sent = ev(toNoah, 'message.sent')[0]
  await route(people, toNoah.outbound, tick(), { hold: (o) => o.type === ACK })
  await jonas.h.sharedConnectShow({ relays: [MED], name: 'Jonas' }, opts(tick()))
  // Noah's choir: Jonas accepts the invitation, his answer is not yet delivered (a pending join)
  const choir = ev(await noah.h.foundGroup({ name: 'Chor' }, opts(tick())), 'group.founded')[0].groupId
  await route(people, (await noah.h.invite(choir, jn.b.id, opts(tick()))).outbound, tick())
  const invited = (await jonas.h.prompts()).find((p) => p.kind === 'group-invite' && p.groupId === choir)
  const accepted = await jonas.h.decide(invited.id, 'accept', opts(tick()))
  assert.equal(accepted.ok, true, JSON.stringify(accepted))
  const { bundle } = await scanned(ben, jonas, tick())
  await jonas.h.receive(bundle.envelope, tick())
  return { jonas, noah, lea, people, groupId, contactIds: [jn.a.id, jl.a.id], sent, lea2jonas: jl, accepted: accepted.outbound }
}

/** Every view through the single methods: each reads its own snapshot. */
async function single (h, { groupId, contactIds, sent }) {
  return {
    commitSeq: (await h.snapshot()).commitSeq,
    sharedConnect: await h.sharedConnect(),
    contacts: await h.contacts(),
    contact: await Promise.all([...contactIds, 'nope'].map((id) => h.contact(id))),
    groups: await h.groups(),
    pendingJoins: await h.pendingJoins(),
    groupProvenance: await Promise.all([groupId, 'nope'].map((g) => h.groupProvenance(g))),
    profile: await h.profile(),
    prompts: await h.prompts(),
    inbox: await h.inbox(),
    logins: await h.logins(),
    ownSent: await h.ownSent(),
    deliveryStatus: await Promise.all([sent.digest, sent.threadId, 'nope'].map((x) => h.deliveryStatus(x))),
  }
}

/** Every view through one HolderViews, each method called once. */
async function bundled (v, { groupId, contactIds, sent }) {
  return {
    commitSeq: v.commitSeq,
    sharedConnect: v.sharedConnect(),
    contacts: v.contacts(),
    contact: [...contactIds, 'nope'].map((id) => v.contact(id)),
    groups: v.groups(),
    pendingJoins: v.pendingJoins(),
    groupProvenance: await Promise.all([groupId, 'nope'].map((g) => v.groupProvenance(g))),
    profile: v.profile(),
    prompts: v.prompts(),
    inbox: v.inbox(),
    logins: v.logins(),
    ownSent: v.ownSent(),
    deliveryStatus: [sent.digest, sent.threadId, 'nope'].map((x) => v.deliveryStatus(x)),
  }
}

const KEYS = ['commitSeq', 'sharedConnect', 'contacts', 'contact', 'groups', 'pendingJoins', 'groupProvenance', 'profile', 'prompts', 'inbox', 'deliveryStatus', 'logins', 'ownSent']

function sameViews (got, want, what) {
  for (const k of KEYS) assert.deepStrictEqual(got[k], want[k], `${what}: ${k}`)
}

/** Every object and array reachable from x is frozen; a write throws (a module is strict). */
function assertDeepFrozen (x, path) {
  if (x === null || typeof x !== 'object') return
  assert.ok(Object.isFrozen(x), `${path} is frozen`)
  for (const [k, v] of Object.entries(x)) assertDeepFrozen(v, `${path}.${k}`)
}

test('views(): one store.read for views() and any number of view calls after it, provenance included', async () => {
  const w = await world()
  const { jonas, groupId, contactIds, sent } = w
  const before = jonas.counter.reads
  const v = await jonas.h.views()
  assert.equal(jonas.counter.reads - before, 1, 'views() reads the store once')
  for (let i = 0; i < 3; i++) await bundled(v, w)
  for (const id of contactIds) v.contact(id)
  await Promise.all([groupId, groupId, 'nope'].map((g) => v.groupProvenance(g)))
  v.deliveryStatus(sent.digest)
  assert.equal(jonas.counter.reads - before, 1, 'no view of it reads the store again')
  // the single methods read once each
  await jonas.h.contacts()
  await jonas.h.groupProvenance(groupId)
  assert.equal(jonas.counter.reads - before, 3)
})

test('views(): the same answers as the single methods on the same state, unknown ids and empty holders included', async () => {
  const w = await world()
  const { jonas, groupId, sent } = w
  const want = await single(jonas.h, w)
  const v = await jonas.h.views()
  assert.equal(v.commitSeq, want.commitSeq, 'no commit in between')
  // the state carries content in every view but logins
  assert.ok(want.contacts.length >= 2 && want.groups.length === 1 && want.pendingJoins.length === 1 && want.inbox.length === 1 && want.prompts.length >= 1 && want.sharedConnect.length === 1)
  assert.ok(want.contact[0] && want.contact[2] === undefined)
  assert.ok(Object.keys(want.groupProvenance[0]).length === 1 && want.groupProvenance[1] === undefined)
  assert.ok(want.deliveryStatus[0].items.length === 1, 'the sent message has a status')
  sameViews(await bundled(v, w), want, 'jonas')
  assert.deepStrictEqual(v.deliveryStatus(sent.digest), want.deliveryStatus[0])
  assert.deepStrictEqual(await v.groupProvenance(groupId), want.groupProvenance[0])
  // a holder with nothing in it
  const empty = await person(0x49)
  const ctx = { groupId: 'g', contactIds: ['c'], sent: { digest: 'd', threadId: 't' } }
  const e = await single(empty.h, ctx)
  assert.deepStrictEqual([e.contacts, e.groups, e.inbox, e.prompts, e.sharedConnect, e.pendingJoins, e.logins], [[], [], [], [], [], [], []])
  sameViews(await bundled(await empty.h.views(), ctx), e, 'empty')
})

test('views(): bound to its commit: snapshot A, later commits, then every method of A called for the first time still answers A; a later views() answers the newer state', async () => {
  const w = await world()
  const { jonas, noah, people, groupId, sent, lea2jonas } = w
  const atA = await single(jonas.h, w)
  const A = await jonas.h.views()
  assert.equal(A.commitSeq, atA.commitSeq)
  // later commits that move every view but logins: Lea joins the group (groups, provenance), Jonas confirms
  // Ben (prompts, contacts), takes his message (inbox), changes his profile, the held ack arrives (delivery),
  // another invitation is shown (sharedConnect), his answer reaches the choir (pendingJoins)
  await route(people, w.accepted, tick())
  await join(people, jonas, w.lea, groupId, lea2jonas.a.id)
  const prompt = (await jonas.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  await jonas.h.decide(prompt.id, 'accept', opts(tick()))
  await jonas.h.takeMessages((await jonas.h.inbox()).map((m) => m.id), opts(tick()))
  await jonas.h.setProfile({ name: 'Jonas G.' }, opts(tick()))
  await route([jonas, noah], (await noah.h.resume(tick())).outbound, tick())
  await jonas.h.sharedConnectShow({ relays: [MED], name: 'Jonas' }, opts(tick()))
  const atB = await single(jonas.h, w)
  assert.notEqual(atB.commitSeq, atA.commitSeq)
  for (const k of KEYS.filter((k) => k !== 'logins' && k !== 'ownSent')) assert.notDeepStrictEqual(atB[k], atA[k], `${k} moved between A and B`)
  sameViews(await bundled(A, w), atA, 'A after B')
  assert.deepStrictEqual(A.deliveryStatus(sent.digest), atA.deliveryStatus[0])
  const B = await jonas.h.views()
  sameViews(await bundled(B, w), atB, 'a later views()')
})

test('views(): groupProvenance started on A, a commit while it runs: its answer belongs to A', async () => {
  const w = await world()
  const { jonas, people, groupId, lea2jonas } = w
  const A = await jonas.h.views()
  const want = (await single(jonas.h, w)).groupProvenance[0]
  const running = A.groupProvenance(groupId)
  const joined = join(people, jonas, w.lea, groupId, lea2jonas.a.id)
  const [got] = await Promise.all([running, joined])
  assert.deepStrictEqual(got, want)
  const now = await jonas.h.groupProvenance(groupId)
  assert.equal(Object.keys(now).length, Object.keys(want).length + 1, 'Lea is in provenance after the commit')
  assert.deepStrictEqual(await A.groupProvenance(groupId), want, 'and still not in A')
})

test('views(): the object and every answer are deep-frozen, groupProvenance included', async () => {
  const w = await world()
  const { jonas, groupId, contactIds, sent } = w
  const v = await jonas.h.views()
  assertDeepFrozen(v, 'views')
  assert.throws(() => { v.commitSeq = '0' }, TypeError)
  assert.throws(() => { v.contacts = () => [] }, TypeError)
  const got = await bundled(v, w)
  // contact, groupProvenance and deliveryStatus are arrays built here, one answer per id asked
  const perId = ['contact', 'groupProvenance', 'deliveryStatus']
  for (const k of KEYS) {
    if (perId.includes(k)) got[k].forEach((x, i) => assertDeepFrozen(x, `${k}[${i}]`))
    else assertDeepFrozen(got[k], k)
  }
  assertDeepFrozen(v.contact(contactIds[0]), 'contact')
  assertDeepFrozen(v.deliveryStatus(sent.digest), 'deliveryStatus')
  const prov = await v.groupProvenance(groupId)
  assertDeepFrozen(prov, 'groupProvenance')
  const [member] = Object.keys(prov)
  assert.throws(() => { prov[member].push('x') }, TypeError)
  assert.throws(() => { prov.someone = [] }, TypeError)
  const [sc] = v.sharedConnect()
  assert.throws(() => { sc.status = 'x' }, TypeError)
})
