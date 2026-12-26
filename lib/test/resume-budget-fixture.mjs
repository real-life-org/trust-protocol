// resume-budget-fixture — generated stocks of a holder that owes many things at once, the loop an app runs over
// `resume`, and the form in which two runs over one stock are compared (resume-budget.test.mjs,
// measure-resume-budget.mjs).
//
// A stock is built from the state builder and real keys, then through the holder's own acts (a group founded,
// trust given, a profile set); unsent documents and unsent acknowledgements are copies of real ones under names
// of their own, the only constructed parts. Every person met has a mirrored state, so that a real holder on the
// other side can receive, acknowledge and send.
import { createHolderOn } from '../dist/holder-api.js'
import { OverCapacity, oneValue } from '../dist/engine-persistence.js'
import { diff } from '../dist/rows-diff.js'
import { CUT } from '../dist/rows-cut.js'
import { byName, factsBy } from './state-delta.mjs'
import { chunkDocument, pairShared } from '../dist/trust/star.js'
import { blindAnchor, starKeyOf } from '../dist/star.js'
import { macU } from '../dist/anchor.js'
import { sha256Hex } from '../dist/sha256.js'
import { seedKeys, digestBytes, communityLabel, jcs } from '../dist/index.js'
import { InMemoryStore, stateBuilder } from '../dist/testing.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { stateViolations } from '../dist/invariants.js'
import { triasOf } from '../dist/state.js'
import { fixedEntropy } from './delta-stock.mjs'

export const T0 = Date.parse('2026-10-15T09:00:00Z')
export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const ALL = Object.freeze({ bytes: Infinity, rows: Infinity })
export const TASK = 'https://real-life.org/trust-tasks/spec/'
const MESSAGE = TASK + 'message/0.1'

export const hubKeys = seedKeys(new Uint8Array(64).fill(0x31)), peerKeys = seedKeys(new Uint8Array(64).fill(0x32))
const label32 = async (hi, n) => { const b = new Uint8Array(32); new DataView(b.buffer).setUint32(0, hi); new DataView(b.buffer).setUint32(4, n); return digestBytes(b) }

/** a small generator of numbers below n, by a seed */
export function draws (seed) {
  let x = (seed * 2654435761) >>> 0 || 1
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
}

const sides = []
/** the two sides of the i-th pair, derived once */
async function side (i) {
  return (sides[i] ??= (async () => {
    const mine = 'pair/' + await label32(0x71, i), theirs = 'pair/' + await label32(0x72, i), genesis = await label32(0x73, i)
    const a = await hubKeys.anchorOf(mine), b = await peerKeys.anchorOf(theirs)
    return {
      genesis, self: (await peerKeys.anchorOf(communityLabel(genesis, 1))).anchor,
      hub: { ownPairLabel: mine, counterpartAnchor: b.anchor, counterpartKeyAgreement: b.keyAgreement, rkid: a.keyAgreement },
      peer: { ownPairLabel: theirs, counterpartAnchor: a.anchor, counterpartKeyAgreement: a.keyAgreement, rkid: b.keyAgreement },
    }
  })())
}
export const contactOf = (i) => 'c' + String(i).padStart(4, '0')
/** the anchor the i-th person presents */
export const selfOf = async (i) => (await side(i)).self
export const relOf = (i) => 'r' + String(i).padStart(4, '0')

/** What a commit's changed rows are over a store of rows: their texts, with about 200 bytes of path and attempt to
 *  each, and their number. */
export function sizeOf (before, next) {
  const rows = diff(before, next).changes.flatMap((c) => [...(c.op === 'put' ? c.rows.map((r) => r.text) : []), ...c.stale.map(() => '')])
  return { bytes: rows.reduce((sum, t) => sum + Buffer.byteLength(t) + 200, 0), rows: rows.length }
}
/** How many rows a request of the logical rows holds beside those a room counts of its change: the head, the attempt
 *  put and those settled. Without the marker of an empty map (rows-cut.ts, Presence), which is put or goes where the
 *  map loses its last entry or gets its first: the room counts the entries of a map, not its marker. So it is of the lists cut by their elements and of
 *  the facts of recognition by tuple and by pair. */
export function besideRows (commit, room) {
  const get = (s, path) => path.reduce((v, k) => v?.[k], s), empty = (x) => x !== undefined && Object.keys(x).length === 0
  const at = (s, p) => {
    const side = /^recognition[.]register[.]facts[.](tuples|pairs)$/.exec(p.tag)?.[1]
    const f = side && get(s, p.at.slice(0, -1))
    const v = side ? f && factsBy(side, f) : get(s, p.at)
    // the pairs at rest are three lists that are always there: what the rows are of is the pairs they name
    return p.kind === 'flags' && v !== undefined ? byName(v) : v
  }
  return commit.logical.rows - room.rows - CUT.filter((p) => p.kind !== 'scalar' && p.kind !== 'value').filter((p) => empty(at(commit.before, p)) !== empty(at(commit.next, p))).length
}

/**
 * The one value under a bound on a commit: it says `says`, and refuses what is over `holds` (what it says, unless
 * another is given: a store whose commits turn out larger than the engine estimates), as the logical rows do,
 * before the store is asked. `commits` receives the size of every commit made, `refused` of every one refused.
 */
export const bounded = (store, says, { holds = says, commits = [], refused = [] } = {}) => () => {
  const p = oneValue(store), sizes = new WeakMap()
  return {
    capacity: says, read: (k) => p.read(k), open: () => p.open(), settle: (u, read) => p.settle(u, read),
    admit (before, next) { const c = p.admit(before, next); sizes.set(c, sizeOf(before, next)); return c },
    prepareWrite (version, candidate) {
      const size = sizes.get(candidate)
      if (size.bytes > holds.bytes || size.rows > holds.rows) { refused.push(size); throw new OverCapacity(`${size.bytes} bytes in ${size.rows} rows`) }
      commits.push(size)
      return p.prepareWrite(version, candidate)
    },
  }
}

/** A holder over one value; `reopen` is another opening of the same store. */
export async function holder (state, tag, { keys = hubKeys, budget, invariants = true, persistence, log, bound } = {}) {
  const store = new InMemoryStore()
  if (persistence === undefined) await store.commit(null, state)
  if (bound) persistence = bounded(store, bound.says, bound)
  let n = 0
  const open = () => createHolderOn(persistence ?? (() => oneValue(store)), { keys, entropy: fixedEntropy(`${tag}/${n++}`), ...(log ? { log } : {}) }, { invariants }, budget ? { resumeBudget: budget } : {})
  const H = { h: await open(), read: async () => (await H.h.snapshot()).state, async reopen () { await H.h.close(); H.h = await open() } }
  return H
}
/** the holder of the i-th person met */
export async function peer (i) {
  const s = await side(i)
  const state = stateBuilder({ at: T0 }).community(s.genesis, '1').relationship('hub', { contactId: 'hub', tuples: [s.peer] }).build()
  return holder(state, 'peer/' + i, { keys: peerKeys, budget: ALL })
}
/**
 * The i-th person sends the hub chunks of a star it never ends, until the hub's row for it is of `target` bytes or
 * the store takes no more of them:
 * what a counterpart can do with nothing but a relationship. `replace` then begins the star anew under the next
 * salt, with one small last chunk: the unfinished one goes. `names`: the anchors a star names that the person
 * completes before.
 */
export async function grown (H, i, target, when, { names = [] } = {}) {
  const P = await peer(i), snapshot = await P.read(), pt = snapshot.relationships.hub.tuples[0], entropy = fixedEntropy('grown/' + i)
  const ctx = { snapshot, keys: peerKeys, entropy, crypto: { subtle: crypto.subtle }, when, release: () => ({ status: 'live', label: pt.ownPairLabel }) }
  const own = (await peerKeys.anchorOf(pt.ownPairLabel)).anchor, shared = await pairShared(ctx, pt)
  const size = async () => Buffer.byteLength(JSON.stringify((await H.read()).relationships[relOf(i)]))
  const send = async (salt, seq, m, last, named = []) => {
    const key = await starKeyOf(shared, own, pt.counterpartAnchor, salt)
    const blinded = [...Array.from({ length: m }, (_, k) => 'u' + Buffer.from(sha256Hex(`${salt}/${seq}/${k}`), 'hex').toString('base64url')), ...await Promise.all(named.map((a) => blindAnchor(key, a)))].sort()
    const body = { type: 'star@2', salt, seq: String(seq), last, blinded }
    const chunk = { body, proof: { mac: await macU(key, jcs(body)) } }
    const doc = await chunkDocument(ctx, TASK + 'star/0.2', own, pt, 'hub', entropy.id('thread.id'), chunk)
    const r = await H.h.receive(doc.envelope, when)
    if (r.disposition !== 'unique') throw new Error(JSON.stringify(r).slice(0, 300))
    return r
  }
  if (names.length) await send('1', 1, 1, true, names)
  const open = names.length ? '2' : '1', again = names.length ? '3' : '2'
  const thread = entropy.id('thread.id')
  entropy.id = ((id) => (label) => (label === 'thread.id' ? thread : id(label)))(entropy.id)
  for (let seq = 1, most = 1024, had; (had = await size()) < target - 1000 && most > 3;) {
    try { await send(open, seq, Math.max(1, Math.min(most, Math.floor((target - had - 500) / 47))), false); seq++ } catch (e) {
      // the store takes no more: smaller chunks, down to a few names
      if (e.code !== 'store-capacity') throw e
      most = most >> 1
    }
  }
  entropy.id = fixedEntropy('grown/again/' + i).id
  return { size, replace: () => send(again, 1, 1, true) }
}

/** the i-th contact admitted, as the entry commit of a verified mapping leaves it */
export async function admit (state, i) {
  const c = state.contacts[contactOf(i)], r = state.relationships[relOf(i)], a = (await side(i)).self
  c.pos = state.entryOrder.nextPos; c.status = 'admitted'; c.anchorHead = a
  state.entryOrder.nextPos = String(BigInt(state.entryOrder.nextPos) + 1n)
  r.heldCounterpartHead = a; r.firstVerified = '1'
}
const ok = (r, what) => { if (r.ok !== true) throw new Error(`${what}: ${JSON.stringify(r).slice(0, 300)}`); return r }

/** A picture of about `n` bytes that the profile takes (a JPEG header with comments). */
export function picture (n) {
  const parts = [Buffer.from([0xff, 0xd8])]
  for (let left = n - 60; left > 0;) {
    const k = Math.min(left, 60000), b = Buffer.alloc(k + 4, 0x20)
    b[0] = 0xff; b[1] = 0xfe; b.writeUInt16BE(k + 2, 2); parts.push(b); left -= k + 4
  }
  parts.push(Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 64, 0, 64, 1, 1, 0x11, 0]), Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]))
  return 'data:image/jpeg;base64,' + Buffer.concat(parts).toString('base64')
}

/**
 * A stock of `n` contacts, all but the last `open` admitted. `starOff(i)`: the star class off toward contact i;
 * `groups`: groups founded; `trusted(i)`: trust given (a mapping owed); `image`: a profile set, with a picture of
 * so many bytes (0: a name alone; undefined: no profile); `probe(i)`: a probe owed; `retries`, `late`, `acks`,
 * `lateAcks`: unsent documents and acknowledgements that are due, and past the horizon. Returns the state and the
 * time of the resume.
 */
export async function stock (n, { open = 1, starOff = () => false, groups = 0, trusted = () => false, image, probe = () => false, retries = 0, late = 0, acks = 0, lateAcks = 0, unknown = false } = {}) {
  const b = stateBuilder({ at: T0 }).community(await label32(0x70, 0), '1')
  for (let i = 0; i < n; i++) {
    b.relationship(relOf(i), { contactId: contactOf(i), tuples: [(await side(i)).hub] })
    if (starOff(i)) b.settings(contactOf(i), { star: 'off' })
  }
  let s = b.build()
  for (let i = 0; i < n - open; i++) await admit(s, i)
  const H = await holder(s, 'setup', { budget: ALL })
  let t = T0 + 1000
  const at = () => ({ when: ++t, actId: 'a' + t })
  for (let g = 0; g < groups; g++) ok(await H.h.foundGroup({ name: 'Group ' + g }, at()), 'foundGroup')
  for (let i = 0; i < n; i++) if (trusted(i)) ok(await H.h.trust(contactOf(i), at()), 'trust')
  if (image !== undefined) ok(await H.h.setProfile({ name: 'Hub', ...(image ? { image: picture(image) } : {}) }, at()), 'setProfile')
  s = structuredClone(await H.read())
  const when = t + HOUR
  for (let i = 0; i < n; i++) {
    if (!probe(i)) continue
    const u = s.relationships[relOf(i)].tuples[0], id = `continuity:probe:${u.ownPairLabel}`
    s.duties[id] = { kind: 'continuity', v: 1, id, relId: relOf(i), tuple: u.ownPairLabel, step: 'probe' }
  }
  if (unknown) s.duties['profile:unknown'] = { kind: 'profile', v: 99, id: 'profile:unknown' }
  if (retries + late + acks + lateAcks > 0) {
    // one real document and one real acknowledgement, copied
    const P = await peer(0), P2 = await holder(s, 'copy', { budget: ALL })
    const doc = (await P2.h.resume(when)).outbound.find((o) => o.recipient.contactId === contactOf(0))
    const got = await P2.h.receive((await P.h.resume(when)).outbound[0].envelope, when)
    const effect = (await P2.read()).effects[got.digest]
    const put = (count, name, make) => { for (let i = 0; i < count; i++) make(`uEi${name}${String(i).padStart(6, '0')}`, i) }
    const item = (sent) => (d, i) => {
      const c = i % n, u = s.relationships[relOf(c)].tuples[0]
      s.outbox[d] = { type: MESSAGE, threadId: doc.threadId, recipient: { contactId: contactOf(c), rkid: u.rkid, keyAgreement: u.counterpartKeyAgreement }, envelope: { ...doc.envelope, rkid: u.counterpartKeyAgreement }, attempt: 1, history: [{ status: 'submitted', at: sent, attempt: 1 }], nextAttemptAt: sent + 1000 + i }
    }
    put(retries, 'Retry', item(when - HOUR)); put(late, 'Late', item(when - 8 * DAY))
    const ack = (sent) => (d) => { s.effects[d] = { expiresAt: when + 50 * DAY, ack: { ...effect.ack, digest: d + 'Ack', at: sent, attempt: 1, nextAttemptAt: sent + 1000, sent: false } } }
    put(acks, 'Ack', ack(when - HOUR)); put(lateAcks, 'OldAck', ack(when - 8 * DAY))
  }
  s = decodeState(encodeState(s))
  const bad = stateViolations(s)
  if (bad.length) throw new Error('the stock breaks an invariant: ' + JSON.stringify(bad.slice(0, 2)))
  return { state: s, when, n }
}

/** Everybody acknowledged everything sent so far: the baselines of a steady state, by hand. */
export function acknowledged (state, at) {
  const s = structuredClone(state)
  for (const r of Object.values(s.relationships)) {
    for (const u of r.tuples) {
      for (const o of [u.starOut, u.groupStarOut]) {
        const e = Object.entries(o.inflight).at(-1)
        if (e) { o.hwm = e[0]; o.snapshotDigest = e[1].viewDigest; o.inflight = {} }
      }
    }
  }
  for (const it of Object.values(s.outbox)) {
    if (triasOf(it) !== 'submitted') continue
    it.history.push({ status: 'accepted', at }, { status: 'delivered', at, late: false }); delete it.nextAttemptAt
  }
  return s
}

const bare = ({ commitSeq, lastWhen, ...s }) => jcs(s)
/**
 * The app's loop: resume while it is due. `between(H, rounds)`: what happens after a round that leaves work, with
 * the rounds so far. Returns the rounds, each with its result, whether it changed anything, the violations of the
 * state it left and whether the transport was open after it.
 */
export async function run (H, when, { between = async () => {}, limit = 5000 } = {}) {
  const rounds = []
  let state = await H.read(), before = bare(state)
  for (;;) {
    const r = await H.h.resume(when)
    state = await H.read()
    const after = bare(state)
    rounds.push({ r, state, changed: after !== before, violations: stateViolations(state).length, open: (await H.h.pendingTransport(when)).ok })
    before = after
    if (r.nextDueAt !== when) break
    if (rounds.length >= limit) throw new Error(`still due after ${limit} rounds`)
    await between(H, rounds)
    before = bare(await H.read())
  }
  return { rounds, state, out: rounds.flatMap((x) => x.r.outbound), events: rounds.flatMap((x) => x.r.events), nextDueAt: rounds.at(-1).r.nextDueAt }
}

/**
 * A run in the form two runs are compared in. The documents issued are named `<recipient>|<type>|<n>`, the n-th of
 * their type to their recipient in the order they were handed out, wherever their digest stands; their envelope,
 * id and thread are drawn and left out. commitSeq and lastWhen are left out.
 * `extra`: further names, by digest. Of the result:
 *   state   the state
 *   issued  per recipient, what was handed out for the first time, in order
 *   again   what was handed out again, retries and acknowledgements apart, in order
 *   events  every event, sorted
 */
export function canonical (start, res, extra = []) {
  const names = new Map(extra), counts = new Map(), issued = {}, again = { documents: [], acks: [] }
  for (const o of res.out) {
    const to = o.recipient.contactId
    if (Object.hasOwn(start.outbox, o.digest)) { again.documents.push([o.digest, o.attempt]); continue }
    if (o.type.includes('delivery-ack')) { again.acks.push([o.digest, o.attempt]); continue }
    const key = `${to}|${o.type}`, k = (counts.get(key) ?? 0) + 1
    if (names.has(o.digest)) throw new Error(`handed out twice: ${o.digest}`)
    counts.set(key, k); names.set(o.digest, `${key}|${k}`)
    ;(issued[to] ??= []).push(`${key}|${k}`)
  }
  const s = structuredClone(res.state)
  delete s.commitSeq; delete s.lastWhen
  for (const [d, it] of Object.entries(s.outbox)) if (names.has(d)) { it.envelope = null; it.threadId = null }
  for (const e of Object.values(s.effects)) if (e.ack && names.has(e.ack.digest)) e.ack.envelope = null
  const named = (x) => jcs(x).replace(/uEi[A-Za-z0-9_-]+/g, (d) => names.get(d) ?? d)
  // the names are sorted anew: the order of the members followed the digests
  const events = res.events.map(({ eventId, commitSeq, threadId, ...e }) => named(e)).sort()
  return { state: jcs(JSON.parse(named(s))), issued, again, events, nextDueAt: res.nextDueAt }
}
/** where two texts of canonical JSON first differ (a whole state never goes into an assertion's report) */
export function differs (a, b) {
  if (a === b) return null
  let i = 0
  while (a[i] === b[i]) i++
  return `at ${i}: …${a.slice(Math.max(0, i - 120), i + 80)}… against …${b.slice(Math.max(0, i - 40), i + 80)}…`
}
