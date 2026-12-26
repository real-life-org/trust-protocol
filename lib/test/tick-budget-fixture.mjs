// tick-budget-fixture — stocks in which everything a tick lets go is over, the loop an app runs over `tick`, and the
// form in which two runs over one stock are compared (tick-budget.test.mjs, measure-tick-budget.mjs).
//
// A stock starts from the holder of resume-budget-fixture.mjs, met and admitted persons with real keys. What is over
// is put in by kind (`KINDS`): copies of real entries, under names of their own, where a form is signed or sealed;
// plain facts else. `sent` and `released` are real: messages and stars sent, reported and acknowledged by the persons
// met, and two holders that met three times and were united.
import { readFileSync } from 'node:fs'
import { decodeState, encodeState } from '../dist/codec.js'
import { stateViolations } from '../dist/invariants.js'
import { continuityTestModule, InMemoryStore } from '../dist/testing.js'
import { createHolderOn } from '../dist/holder-api.js'
import { oneValue } from '../dist/engine-persistence.js'
import { digestBytes, jcs } from '../dist/index.js'
import { sha256Hex } from '../dist/sha256.js'
import { ASSEMBLY_LIMIT, viewDigest } from '../dist/trust/star.js'
import { fixedEntropy } from './delta-stock.mjs'
import { ALL, DAY, TASK, T0, bounded, contactOf, holder as resumeHolder, hubKeys, peer, relOf, stock } from './resume-budget-fixture.mjs'
import { opts, person, scanned, settle } from './holder-fixture.mjs'

export { ALL, DAY, T0, contactOf, relOf }
/** the time by which all of it is over, except where a kind says another */
export const LATE = T0 + 130 * DAY
const fixture = (f) => { const j = JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url))); return decodeState(j.state ?? j) }
const id = (what, i) => 'uEi' + Buffer.from(sha256Hex(`${what}/${i}`), 'hex').toString('base64url')
const tuple = (s, i) => s.relationships[relOf((Number(i) || 0) % Object.keys(s.relationships).length)].tuples[0]
const cid = (s, i) => contactOf((Number(i) || 0) % Object.keys(s.relationships).length)

const open = fixture('state-v16-open.json'), full = fixture('state-v16.json')
const INVITE = Object.values(open.joining.invites)[0], PRELUDE = Object.values(open.joining.preludes).find((p) => p.inviter === INVITE.invite.payload.invite.issuer)
const INTRO = Object.values(full.encounter.introductions)[0], GROUP = Object.values(full.groups)[0]

/** the names of a probe of `n` chunks */
export const blinded = (n) => Array.from({ length: 256 * n }, (_, i) => id('blinded', i).slice(3)).sort().map((x) => 'u' + x.slice(0, 43))
const BLINDED = blinded(1)

/** a document sent and delivered at T0 */
const item = (s, i) => ({
  type: TASK + 'message/0.1', threadId: 'thread', recipient: { contactId: cid(s, i), rkid: tuple(s, i).rkid, keyAgreement: tuple(s, i).counterpartKeyAgreement },
  envelope: { rkid: tuple(s, i).counterpartKeyAgreement, epk: 'e', nonce: 'n', ciphertext: 'c' }, attempt: 1,
  history: [{ status: 'submitted', at: T0, attempt: 1 }, { status: 'accepted', at: T0 }, { status: 'delivered', at: T0, late: false }],
})
const act = (s, actId, outboundDigests) => { s.acts[actId] = { actId, inputHash: id('input', actId), commitSeq: '0', outboundDigests, events: [], at: T0 } }

/**
 * What a tick lets go, by kind: `put` adds the i-th to a state of this fixture; `after`: the time at which it is over;
 * `pieces`: the pieces n of them make (one each, unless said).
 */
export const KINDS = {
  effect: { put (s, i) { s.effects[id('effect', i)] = { ack: null, expiresAt: T0 + 90 * DAY } } },
  // an introduction offered: the offer goes with its prompt
  prompt: { put (s, i) {
    s.prompts['offer/' + i] = { id: 'offer/' + i, kind: 'introduction', contactId: cid(s, i), openedAt: T0, expiresAt: T0 + DAY }
    s.encounter.offers['offer/' + i] = { id: 'offer/' + i, mediatorContactId: cid(s, i), pin: tuple(s, i).ownPairLabel, target: 'target/' + i, at: T0 }
  } },
  // an act that alone names two documents, and names a third with one other act
  act: { put (s, i) {
    const own = [id('act/a', i), id('act/b', i), id('act/shared', i >> 1)]
    for (const d of own) s.outbox[d] = item(s, i)
    act(s, 'act/' + i, own)
  } },
  // an act that sent one message
  ended: { put (s, i) { const d = id('ended', i); s.outbox[d] = item(s, i); act(s, 'ended/' + i, [d]) } },
  // a document of no act
  item: { put (s, i) { s.outbox[id('item', i)] = item(s, i) } },
  message: { put (s, i) { (s.messages.records[tuple(s, i).ownPairLabel] ??= {})['mid/' + i] = { bodyDigest: id('body', i), sentAt: T0 - 400 * DAY } } },
  // the records of a tuple that is gone, whatever their time, and what is noted of it
  departed: { put (s, i) {
    (s.messages.records['pair/' + id('departed', 0)] ??= {})['mid/' + i] = { bodyDigest: id('body', i), sentAt: LATE - DAY }
    s.messages.ready = [...new Set([...s.messages.ready, 'pair/' + id('departed', i)])].sort()
  }, pieces: (n) => n + 1 },
  challenge: { put (s, i) { const v = id('challenge', i).slice(3, 25), label = 'pair/' + id('shown', i); s.register.labels = [...s.register.labels, label].sort(); s.encounter.challenges[v] = { value: v, tCh: T0, label, card: {} } } },
  enactment: { put (s, i) {
    s.sharedConnect.enactments['enactment/' + i] = { id: 'enactment/' + i, role: 'inviter', label: 'pair/' + id('enactment', i), did: 'did:peer:2.x', relays: [], link: { from: 'did:peer:2.x', id: 'l', exp: T0 / 1000, label: null }, channel: 'displayed', openedAt: T0, closedAt: T0, status: 'declined', flow: {}, contactId: null, theirPair: null, name: null }
  } },
  invite: { put (s, i) { const d = id('invite', i); s.joining.invites[d] = { ...INVITE, credDigest: d, contactId: cid(s, i), rkid: tuple(s, i).rkid, promptId: 'invite:' + d, status: 'declined' }; s.joining.surfaced = [...s.joining.surfaced, d].sort() } },
  // a prelude whose relationship is gone and that no invitation rests on
  prelude: { put (s, i) { const g = id('prelude', i); s.joining.preludes[`${g} ${PRELUDE.inviter}`] = { ...PRELUDE, group: g, contactId: 'gone', rkid: 'z6LSgone' + i } } },
  // … and one that an invitation rests on, which is over itself: it goes after that
  resting: { put (s, i) {
    KINDS.prelude.put(s, 'resting/' + i); KINDS.invite.put(s, 'resting/' + i)
    const d = id('invite', 'resting/' + i)
    Object.assign(s.joining.invites[d], { group: id('prelude', 'resting/' + i), contactId: cid(s, i), rkid: tuple(s, i).rkid, status: 'open' })
  }, pieces: (n) => 2 * n },
  ownAck: { put (s, i) {
    const f = { ref: id('ack', i), threadId: 'thread', rkid: tuple(s, i).rkid, issuer: tuple(s, i).counterpartAnchor, keyAgreement: tuple(s, i).counterpartKeyAgreement, at: T0 }
    s.own.acks[JSON.stringify([f.ref, f.threadId, f.rkid, f.keyAgreement, f.issuer])] = f
  } },
  // a star under way of which no document is left, and the view it alone names
  inflight: { perContact: true, put (s, i) {
    const o = tuple(s, i).starOut, d = viewDigest([]); o.lastSalt = '1'; o.inflight = { 1: { viewDigest: d, digests: [id('star', i)], acked: [] } }; s.trustViews.star[d] = []
  }, pieces: (n) => n + 1 },
  // the unfinished star of a counterpart, one chunk of it above the limit
  star: { perContact: true, put (s, i) {
    const inn = tuple(s, i).starIn, open = inn.assembly ?? { salt: '1', chunks: {} }, seq = String(ASSEMBLY_LIMIT.star + 1)
    inn.assembly = { salt: open.salt, chunks: { ...open.chunks, [seq]: { digest: id('chunk', i), threadId: Object.values(open.chunks)[0]?.threadId ?? 'thread', body: { type: 'star@2', salt: open.salt, seq, last: false, blinded: [] } } } }
  } },
  // a view nobody names, of either kind
  view: { put (s, i) { const v = i % 3 === 2 ? [{ group: 'g' + i, mode: 'digest' }] : [{ member: 'c0000', head: 'head' + i }]; s.trustViews[i % 3 === 2 ? 'groupStar' : 'star'][viewDigest(v)] = v } },
  probe: { perContact: true, put (s, i) {
    const t = tuple(s, i)
    t.probeIn = { hwm: '1', lowerBound: '1', assembly: null, kept: { probe: '1', blinded: BLINDED, at: T0 } }
    s.recognition.register.facts.probes[t.ownPairLabel] = []
  } },
  group: { put (s, i) { const g = id('group', i), memberLabel = 'group/' + g; s.register.labels = [...s.register.labels, memberLabel].sort(); s.groups[g] = { ...structuredClone(GROUP), id: g, memberLabel, log: undefined, phase: 'left', listed: false, roster: structuredClone(GROUP.roster), endedAt: T0 }; delete s.groups[g].log } },
  introduction: { put (s, i) { const a = id('intro', i).slice(3); s.encounter.introductions['mediator:' + a] = { ...structuredClone(INTRO), key: 'mediator:' + a, act: a, pins: { requester: tuple(s, i).ownPairLabel, target: tuple(s, i + 1).ownPairLabel }, issuedAt: T0 } } },
  // a request of the holder's own whose time to be answered is over, and not yet the act's
  asked: { put (s, i) { const a = id('asked', i).slice(3); s.encounter.introductions['requester:' + a] = { ...structuredClone(INTRO), key: 'requester:' + a, act: a, role: 'requester', status: 'sent', pins: { mediator: tuple(s, i).ownPairLabel }, ack: null, reply: null, replyCard: null, replyForwarded: false, vouchersSent: false, issuedAt: LATE - DAY, at: LATE - 60 * DAY } } },
  key: { put (s, i) { s.addresses.keys['z6LSshown' + i] = { label: 'persona/' + i, lastShown: T0 } } },
  // a member key goes without a tombstone
  memberKey: { put (s, i) { s.addresses.keys['z6LSmember' + i] = { label: 'group/' + id('member', i), lastShown: T0 } } },
}

const BASE = new Map()
const base = (n) => { if (!BASE.has(n)) BASE.set(n, stock(n, { open: 0 }).then((s) => s.state)); return BASE.get(n).then((s) => structuredClone(s)) }
export function checked (s) {
  const state = decodeState(encodeState(s)), bad = stateViolations(state)
  if (bad.length) throw new Error('the stock breaks an invariant: ' + JSON.stringify(bad.slice(0, 2)).slice(0, 600))
  return state
}
/** `counts`: how many of each kind are over; `contacts`: persons met; `from`: a state they are put in, in place of a
 *  fresh one */
export async function aged (counts, { contacts = 6, from } = {}) {
  const s = from ? structuredClone(from) : await base(contacts)
  for (const [kind, n] of Object.entries(counts)) for (let i = 0; i < many(kind, n, contacts); i++) KINDS[kind].put(s, i)
  return checked(s)
}

/** A holder over one value whose ticks have the budget `budget`; `bound`: as `bounded` takes it, in place of one.
 *  `reopen` is another opening of the same store. */
export async function holder (state, tag, { budget, bound, keys = hubKeys, modules = [], resumeBudget = bound ? undefined : ALL, log } = {}) {
  const store = new InMemoryStore()
  await store.commit(null, state)
  let n = 0
  const persistence = bound ? bounded(store, bound.says, bound) : () => oneValue(store)
  const start = () => createHolderOn(persistence, { keys, entropy: fixedEntropy(`${tag}/${n++}`), ...(log ? { log } : {}) }, { invariants: true, modules }, { ...(budget ? { tickBudget: budget } : {}), ...(resumeBudget ? { resumeBudget } : {}) })
  const H = { h: await start(), read: async () => (await H.h.snapshot()).state, async reopen () { await H.h.close(); H.h = await start() } }
  return H
}

/** A state without what counts commits: commitSeq, the ids of events made of it, and lastWhen. */
export const bare = ({ commitSeq: _c, lastWhen: _l, ...s }) => jcs(JSON.parse(JSON.stringify(s, (k, v) => (k === 'commitSeq' || k === 'eventId' ? undefined : v))))

/** What must hold of a state between two rounds beside the invariants, against the state `start` the ticks began on:
 *  an act kept finds every document it named there; an offer has its prompt; a record of messages holds something. */
export function torn (start, s) {
  const out = []
  for (const a of Object.values(s.acts)) for (const d of a.outboundDigests) if (Object.hasOwn(start.outbox, d) && !Object.hasOwn(s.outbox, d)) out.push(`act ${a.actId} without its document ${d}`)
  for (const o of Object.keys(s.encounter.offers)) if (!Object.hasOwn(s.prompts, o) && Object.hasOwn(start.prompts, o)) out.push(`offer ${o} without its prompt`)
  for (const [l, r] of Object.entries(s.messages.records)) if (!Object.keys(r).length) out.push(`an empty record of ${l}`)
  return out
}

/**
 * The app's loop: tick while it is due at once. `between(H, k)`: what happens after round k, where that round left
 * work. Returns the rounds, each with its result, the state it left, whether it changed anything and what is wrong
 * with that state.
 */
export async function run (H, when, { between = async () => {}, limit = 5000 } = {}) {
  const rounds = [], start = await H.read()
  for (let had = bare(start); ;) {
    const r = await H.h.tick(when), state = await H.read(), now = bare(state)
    const wrong = [...stateViolations(state).map((v) => `${v.invariant}: ${v.detail}`), ...torn(start, state)]
    // a tick that opened work for a resume names the time too: the tick after it changes nothing and is not due
    if (now !== had || r.nextDueAt === when || !rounds.length || r.events.length) rounds.push({ r, changed: now !== had, wrong })
    if (r.nextDueAt !== when) return { rounds, state, bare: now, events: rounds.flatMap((x) => x.r.events), nextDueAt: r.nextDueAt }
    if (rounds.length >= limit) throw new Error(`still due after ${limit} rounds`)
    await between(H, rounds.length)
    had = bare(await H.read())
  }
}

/**
 * An app that does what the README says of the timer and nothing else: one timer at the earliest time it was given,
 * and when it fires `tick`, then `resume`, each again at once while it names the present. Starts at `when`, and ends
 * once nothing is due within a second. `between(H, t, op)`: what else happens at the time t before the call `op`; it
 * returns the times it was given. Returns the last time, the calls, and how often a resume named a time just after
 * its own.
 */
export async function app (H, when, { between = async () => [], limit = 400 } = {}) {
  let t = when, calls = 0, soon = 0
  for (;;) {
    let timer = Infinity
    for (const op of ['tick', 'resume']) for (let again = true; again;) {
      if (++calls > limit) throw new Error(`still due after ${limit} calls`)
      for (const x of await between(H, t, op)) timer = Math.min(timer, x ?? Infinity)
      const r = await H.h[op](t), due = r.nextDueAt ?? Infinity
      if (op === 'resume' && due > t && due <= t + 1000) soon++
      again = due === t
      if (!again) timer = Math.min(timer, due)
    }
    if (timer > t + 1000) return { at: t, calls, soon }
    t = Math.max(t, timer)
  }
}

const many = (kind, n, contacts) => (KINDS[kind].perContact ? Math.min(n, contacts) : n)
/** the pieces `aged(counts)` has over */
export const piecesOf = (counts, contacts = 6) => Object.entries(counts).reduce((sum, [k, n]) => sum + (n === 0 ? 0 : (KINDS[k].pieces ?? ((x) => x))(many(k, n, contacts))), 0)

/** the same where every person met takes messages */
export const ready = (state) => {
  const s = structuredClone(state)
  s.messages.ready = Object.values(s.relationships).map((r) => r.activeHead).sort()
  return checked(s)
}
const must = (r, what) => { if (r.ok !== true && r.disposition !== 'unique') throw new Error(`${what}: ${JSON.stringify(r).slice(0, 300)}`); return r }
/** the same where no star is owed to anybody: an act that changes who the contacts are makes nothing due for a resume */
export const starless = (state) => {
  const s = structuredClone(state)
  for (const c of Object.values(s.contacts)) Object.assign(c.settings, { star: 'off', groupStar: 'off' })
  return checked(s)
}
/**
 * A real stock of `n` persons: a star to each and a message to each, reported delivered at once and acknowledged by
 * nobody yet. The act that sent message i also names the one of message i+1, as an act that named two documents does.
 * `acks[i]`: the acknowledgement of the message to person i, not received; `said(i)`: the act again; `news(i, t)`: a
 * message of person i, sealed at t.
 */
export async function sent (n) {
  const s = await base(n), H = await resumeHolder(s, 'sent', { budget: ALL })
  const ps = await Promise.all(Array.from({ length: n }, (_, i) => peer(i)))
  const news = async (i, t) => must(await ps[i].h.sendMessage('hub', 'news', { when: t, actId: 'news/' + t }), 'news').outbound[0].envelope
  let t = T0 + DAY
  for (const o of (await H.h.resume(t)).outbound) must(await H.h.report({ digest: o.digest, status: 'delivered', late: false }, t), 'report')
  const H1 = await resumeHolder(ready(await H.read()), 'said', { budget: ALL })
  const said = (H, i, when = t) => H.h.sendMessage(contactOf(i), 'hello ' + i, { when, actId: 'said/' + i })
  const acks = [], docs = []
  for (let i = 0; i < n; i++) {
    const o = must(await said(H1, i), 'said').outbound[0]
    docs.push(o.digest)
    must(await H1.h.report({ digest: o.digest, status: 'delivered', late: false }, t), 'report')
    acks.push(must(await ps[i].h.receive(o.envelope, t), 'receive').outbound[0].envelope)
  }
  const state = structuredClone(await H1.read())
  for (let i = 0; i + 1 < n; i += 2) state.acts['said/' + i].outboundDigests = [docs[i], docs[i + 1]]
  return { state: checked(state), acks, docs, said, news, at: t }
}

const tuples = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
/** Two holders that met `n` times and carried everything `keep` lets through: the state of the first, with its keys. */
export async function met (n, { keep = () => true, tag = 0xa1 } = {}) {
  const A = await person(tag, { modules: [continuityTestModule] }), B = await person(tag + 1, { modules: [continuityTestModule] })
  let t = T0 + 1000
  for (let i = 0; i < n; i++) {
    const { bundle } = await scanned(A, B, t += 10_000)
    const got = must(await B.h.receive(bundle.envelope, t += 10_000), 'bundle')
    const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm')
    const d = must(await B.h.decide(prompt.id, 'accept', opts(t += 1000)), 'decide')
    await settle([A, B], [...got.outbound, ...d.outbound], t += 10_000, { keep })
  }
  for (let k = 0; k < 3; k++) await settle([A, B], [], t += 60_000, { keep })
  return { state: await A.read(), keys: A.keys, modules: [continuityTestModule], at: t }
}
export const goneKeys = (s) => tuples(s).filter((t) => s.addresses.tombstones.includes(t.rkid)).length
