// own/holder — EXPERIMENTAL. The stock of the person's own devices' records
// in the holder (state.own), and what follows from it.
//
// The holder keeps facts only:
//   1. the records of the own devices' log, as they came;
//   2. the original envelopes of what those devices sent;
//   3. that the counterpart acknowledged a document this holder has no
//      outbox item of, and on what that was judged (state.own.acks).
// Nothing derived from them is stored. What the stock binds a document to
// (`ownBindings`: one sent record of an admitted device, with its thread,
// its channel and its envelope), how the records stand to each other, and
// whether a sent message was acknowledged (`ownSentView`), is asked of the
// state each time: a pure function of the stock and of the channels the
// holder holds at that moment. A message another device sent has no outbox
// item here; this holder transports nothing of it and gives nothing up.
//
//   not human   own.take {records, envelopes}
//
// Records and envelopes come in any order and any number of times. Each is
// read once, before anything waits (own-log `read`); a record is kept where
// it stands by itself (form, community, signature, and for an admission
// the founder), under its id: a rendering whose signature does not hold
// takes no id. A record of a version this library does not read is kept
// apart, in a budget of its own, and grounds nothing. The root is the
// holder's own (`ownRootOf` of the snapshot); no caller names one.
//
// The acknowledgement (receive.ts, the engine's `elsewhere`): where the
// outbox holds an item under the acknowledged digest, that item decides
// alone, as ever. Where it holds none, and the stock holds an admission of
// a device (one that stands by itself; before that the holder receives as
// one without other devices does), a MAC-form acknowledgement is judged
// against the arrival tuple (issuer its counterpart anchor, MAC under the
// channel key of the arrival rkid and the tuple's counterpart key): it is a
// document of the counterpart accepted on that tuple, whether or not a sent
// record names its document yet.
//
// The fact kept of it is what it was judged on, and nothing else: the
// document it acknowledges, the thread, the own receive key id it arrived
// on, the tuple's counterpart key and the issuer, with the time of the
// last acknowledgement judged on exactly that. Two acknowledgements judged
// on the same are one fact, whichever came first; the acknowledgement
// document itself is not kept. The fact is kept in the commit that
// completes the receive; where it cannot be kept (ACK_LIMITS) nothing
// completes and the receive answers failed(rate-limited): the carrier
// keeps it.
//
// A fact is alive while a sent record of the stock names its document on
// the channel it arrived on (the record's own receive key id), the record
// taken no later than ACK_LIMITS.waitMs after the fact; or, named by none,
// until that time has passed. Only a fact alive counts, in the view and in
// the limits; tick lets the others go. So when tick lets a fact go changes
// nothing that can be asked. (The holder's retention of its effect cache
// is another matter, as everywhere: an acknowledgement it still knows by
// its digest is a duplicate and is not judged again; see below.) Both limits are of one channel: what one
// counterpart acknowledges takes no room of another's.
//
// What is equal whatever the order in which the same pieces and the same
// acknowledgements arrive, within the limits and the time above: the
// stock, the facts but for their times, the bindings and the view. What is
// not: events already given, and times. Left out:
//   - an acknowledgement that arrives when its channel is gone (the contact
//     left) is refused, as any document on a tuple the holder no longer
//     holds; one that arrived before stays a fact;
//   - a document this holder sent itself (an outbox item of its own under
//     the digest) that a sent record of another device also claims: while
//     the item stands the acknowledgement is the item's; the view counts a
//     delivered item of that channel, but once it is retained the delivery
//     is no longer known here.
// An acknowledgement whose cache entry the holder retained (Delivery 6.2
// stage 4) completes again when it comes again: the same fact, of the later
// time.
//
// Limits (OWN_LIMITS, ACK_LIMITS), stated and not yet measured against use.
// A piece over a limit is not kept and says so in the result; the sender
// keeps its copy. Nothing is dropped to make room. Sent records whose
// admission is not in the stock, and envelopes no record names, have small
// budgets of their own, so that what cannot be completed yet does not take
// the room of what can.
import type { CommandDef, ElsewhereAcks, EventDraft, HolderModule, Refusal } from '../engine.js'
import type { HolderState, Millis, OwnAck, OwnStored, OwnState, OutboxStatus } from '../state.js'
import { triasOf } from '../state.js'
import type { Envelope } from '../delivery.js'
import { jcs } from '../core.js'
import { digestBytes } from '../crypto.js'
import { sentChannel } from '../message/holder.js'
import { OWN_LOG, envelopeHash, read, relate, standsAlone } from '../own-log/record.js'
import type { OwnRecord, Verdict } from '../own-log/record.js'
import { ownRootOf } from '../own-log/root.js'

export const OWN_COMMANDS = Object.freeze({ take: 'own.take' } as const)

/** The stock's limits. `open`: records of a version this library does not
 *  read. `pending`: sent records whose admission is not in the stock.
 *  `loose`: envelopes no sent record of the stock names. */
export const OWN_LIMITS = Object.freeze({
  records: 128, recordsBytes: 512 * 1024,
  open: 32, openBytes: 128 * 1024,
  pending: 32,
  envelopes: 32, envelopeBytes: 64 * 1024, envelopesBytes: 2 * 1024 * 1024,
  loose: 8,
  /** records, and envelopes, in one call */
  perCall: 64,
})

/** The limits of the acknowledgement facts, each of one own receive key
 *  id (the channel a fact arrived on). `waiting`: facts alive that no sent
 *  record names on that channel; `waitMs`: how long such a fact waits for
 *  its record. `perDocument`: facts alive of one document a sent record
 *  names on that channel. */
export const ACK_LIMITS = Object.freeze({ waiting: 8, perDocument: 8, waitMs: 30 * 24 * 60 * 60 * 1000 })

export interface TakeInput { records?: readonly unknown[], envelopes?: readonly unknown[] }
/** What became of one thing handed in. */
export type TakeOutcome =
  | { outcome: 'kept', key: string }
  /** it is in the stock already */
  | { outcome: 'duplicate', key: string }
  | { outcome: 'invalid', why: string }
  /** not kept: the stock is at this limit; hand it in again later */
  | { outcome: 'full', limit: keyof typeof OWN_LIMITS }
export interface TakeDetail { records: TakeOutcome[], envelopes: TakeOutcome[] }

const te = new TextEncoder()
const bytesOf = (s: string): number => te.encode(s).length
const no = (code: Refusal['code']): Refusal => ({ ok: false, code })

/** What `takeOwn` hands the engine: every piece copied by itself, once and
 *  now, so that one piece that cannot be written canonically (or a hole in
 *  the list) is that piece's fault alone; and nothing of a call that hands
 *  in more than a call takes is read at all. Synchronous. */
export function boundPieces (pieces: unknown): TakeInput | 'own-too-many' {
  const p = pieces as { records?: unknown, envelopes?: unknown } | null | undefined
  if (p === null || typeof p !== 'object') throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}')
  // both lists and their lengths first, each read once: nothing of a piece is read before both
  // counts are known to fit, and no more places are read than were counted then
  const lists: Array<{ list: unknown[], n: number }> = []
  for (const x of [p.records, p.envelopes]) {
    if (x === undefined) { lists.push({ list: [], n: 0 }); continue }
    if (!Array.isArray(x)) throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}')
    lists.push({ list: x, n: x.length })
  }
  if (lists.some((l) => l.n > OWN_LIMITS.perCall)) return 'own-too-many'
  const copy = ({ list, n }: { list: unknown[], n: number }): unknown[] => {
    const out: unknown[] = []
    // (each piece is read from the list once)
    for (let i = 0; i < n; i++) { try { const piece: unknown = list[i]; out.push(JSON.parse(jcs(piece === undefined ? null : piece))) } catch { out.push(null) } }
    return out
  }
  return { records: copy(lists[0]), envelopes: copy(lists[1]) }
}

/** A copy of the four members of something handed in as an envelope, each read once, or null. */
function envelopeCopy (e: unknown): Envelope | null {
  try {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return null
    const x = e as Record<string, unknown>
    const c = { rkid: x.rkid, epk: x.epk, nonce: x.nonce, ciphertext: x.ciphertext }
    return typeof c.rkid === 'string' && typeof c.epk === 'string' && typeof c.nonce === 'string' && typeof c.ciphertext === 'string' ? c as Envelope : null
  } catch { return null }
}

/** The record a stored original is, or null: its text parses, reads as a
 *  record of this profile, and is its canonical form. The one reading of a
 *  stored record, for the stock and for the codec. Never throws. */
export function ownRecordOf (raw: string): OwnRecord | null {
  try {
    const r = read(JSON.parse(raw))
    return r.form === 'ok' && r.raw === raw ? r.record : null
  } catch { return null }
}
/** The version of a stored original of a version this library does not
 *  read, or null where the text is no such record in its canonical form. */
export function unreadVersionOf (raw: string): string | null {
  try {
    const r = read(JSON.parse(raw))
    return r.form === 'unsupported' && r.raw === raw ? r.v : null
  } catch { return null }
}

/** The records of a version this library reads, parsed from the stock, by id. */
function standingOf (records: OwnState['records']): Map<string, OwnRecord> {
  const out = new Map<string, OwnRecord>()
  for (const [key, s] of Object.entries(records)) {
    if (key.startsWith('raw:')) continue
    // (what the stock holds under an id was read as a record when it was kept, and the codec
    // reads it again when the state is loaded: ownStockReads)
    const r = ownRecordOf(s.raw)
    if (r !== null) out.set(key, r)
  }
  return out
}

/** What is read of a stock's records, once per stock: the records of a
 *  version this library reads, how they stand to each other, and per
 *  document and own receive key id when the stock first took a sent record
 *  naming both (however that record stands). The stored records are never
 *  changed in place, so this is remembered by the object that holds them;
 *  nothing of it is stored. */
interface Reading { standing: Map<string, OwnRecord>, rel: ReturnType<typeof relate>, names: Map<string, Millis>, admitted: boolean }
const readings = new WeakMap<OwnState['records'], Reading>()
const nameKey = (digest: string, rkid: string): string => jcs([digest, rkid])
function readingOf (records: OwnState['records']): Reading {
  const known = readings.get(records)
  if (known !== undefined) return known
  const standing = standingOf(records)
  const names = new Map<string, Millis>()
  let admitted = false
  for (const [key, r] of standing) {
    if (r.kind === 'device.admit') admitted = true
    if (r.kind !== 'message.sent') continue
    const k = nameKey(r.body.digest, r.body.rkid), at = records[key].at, was = names.get(k)
    if (was === undefined || at < was) names.set(k, at)
  }
  const reading = { standing, rel: relate(standing), names, admitted }
  readings.set(records, reading)
  return reading
}

/** What the stock binds a document to: the one sent record assigned to an
 *  act of an admitted device, with everything the counterpart's
 *  acknowledgement is judged on. */
export interface OwnBinding { record: string, contactId: string, threadId: string, rkid: string, keyAgreement: string, envelope: Envelope, expiresAt: Millis }

/** The bindings of a state, by document digest: a pure function of the
 *  stock and of the channels the holder holds. A document is bound where
 *  one sent record is assigned to it (own-log `relate`), its envelope is in
 *  the stock under the hash the record names and sealed to the key it
 *  names, and the channel is one of the holder's (message `sentChannel`).
 *  A document adopted before codec 13 (`legacy`) is bound to no record.
 *  The one rule for the view and the events. */
export function ownBindings (state: Readonly<HolderState>): Map<string, OwnBinding> {
  const own = state.own
  const out = new Map<string, OwnBinding>()
  for (const s of readingOf(own.records).rel.sent) {
    const b = s.body
    if (own.legacy.includes(b.digest)) continue
    const env = Object.hasOwn(own.envelopes, b.envelope) ? own.envelopes[b.envelope].envelope : undefined
    if (env === undefined || env.rkid !== b.keyAgreement) continue
    const ch = sentChannel(state, { contactId: b.contactId, threadId: b.threadId, rkid: b.rkid, envelope: env })
    if (!ch.ok) continue
    out.set(b.digest, { record: s.id, contactId: ch.contactId, threadId: b.threadId, rkid: b.rkid, keyAgreement: b.keyAgreement, envelope: env, expiresAt: b.expiresAt })
  }
  return out
}

/** The key a fact is kept under: what it was judged on. */
export const ackFactKey = (f: Pick<OwnAck, 'ref' | 'threadId' | 'rkid' | 'issuer' | 'keyAgreement'>): string => jcs([f.ref, f.threadId, f.rkid, f.keyAgreement, f.issuer])

/** A fact a sent record names in time, on the channel it arrived on: it stays, and it counts. */
const named = (f: Readonly<OwnAck>, names: ReadonlyMap<string, Millis>): boolean => {
  const at = names.get(nameKey(f.ref, f.rkid))
  return at !== undefined && at <= f.at + ACK_LIMITS.waitMs
}
/** A fact no record names in time, still waiting for one at `when`. */
const waiting = (f: Readonly<OwnAck>, names: ReadonlyMap<string, Millis>, when: Millis): boolean =>
  !named(f, names) && f.at + ACK_LIMITS.waitMs >= when

/** Whether a fact is alive at `when` in a stock (the header): the one rule
 *  for the view, the limits, retention and the invariants. */
export const ackAlive = (own: OwnState, f: Readonly<OwnAck>, when: Millis): boolean => {
  const { names } = readingOf(own.records)
  return named(f, names) || waiting(f, names, when)
}

/** The acknowledgements of documents this holder has no outbox item of
 *  (engine.ts ElsewhereAcks). */
const elsewhere: ElsewhereAcks = {
  admits (state, ref) {
    // (an admission that stands by itself, however it stands among the others: records never leave, so this never turns back)
    return !state.own.legacy.includes(ref) && readingOf(state.own.records).admitted
  },
  keep (state, fact, when) {
    const own = state.own
    const { names } = readingOf(own.records)
    const key = ackFactKey(fact)
    const now: OwnAck = { ref: fact.ref, threadId: fact.threadId, rkid: fact.rkid, issuer: fact.issuer, keyAgreement: fact.keyAgreement, at: when }
    const held = Object.hasOwn(own.acks, key) ? own.acks[key] : undefined
    // judged on the same as one that is alive: the same fact, now of this time
    if (held === undefined || !(named(held, names) || waiting(held, names, when))) {
      // a new one: both limits are of the channel it arrived on, so no other counterpart's
      // acknowledgements take its room; and since at most `waiting` wait on a channel, no more
      // than that become named at once when their record comes
      const alive = Object.values(own.acks).filter((f) => f.rkid === fact.rkid && (named(f, names) || waiting(f, names, when)))
      const full = named(now, names)
        ? alive.filter((f) => f.ref === fact.ref && named(f, names)).length >= ACK_LIMITS.perDocument
        : alive.filter((f) => !named(f, names)).length >= ACK_LIMITS.waiting
      if (full) return 'full'
    }
    return { state: { ...state, own: { ...own, acks: { ...own.acks, [key]: now } } } }
  },
}

/** tick: the facts that are not alive go (the header). */
function retainAcks (state: Readonly<HolderState>, when: Millis): HolderState {
  const { names } = readingOf(state.own.records)
  const keep = Object.entries(state.own.acks).filter(([, f]) => named(f, names) || waiting(f, names, when))
  return keep.length === Object.keys(state.own.acks).length ? state as HolderState : { ...state, own: { ...state.own, acks: Object.fromEntries(keep) } }
}
function ackDeadlines (state: Readonly<HolderState>): Millis[] {
  const { names } = readingOf(state.own.records)
  return Object.values(state.own.acks).filter((f) => !named(f, names)).map((f) => f.at + ACK_LIMITS.waitMs + 1)
}

type PreparedRecord =
  | { kind: 'standing', key: string, raw: string, v: string, admit: boolean, parent: string | null }
  | { kind: 'open', key: string, raw: string, v: string }
  | { kind: 'invalid', why: string }
type PreparedEnvelope = { kind: 'ok', hash: string, envelope: Envelope, bytes: number } | { kind: 'invalid', why: string }
interface Prepared { records: PreparedRecord[], envelopes: PreparedEnvelope[] }

const takeDef: CommandDef<TakeInput, Prepared | Refusal> = {
  human: false,
  async prepare (ctx, input) {
    const records = input?.records ?? [], envelopes = input?.envelopes ?? []
    if (!Array.isArray(records) || !Array.isArray(envelopes)) throw new TypeError('own.take needs {records?: unknown[], envelopes?: unknown[]}')
    if (records.length > OWN_LIMITS.perCall || envelopes.length > OWN_LIMITS.perCall) return no('own-too-many')
    const root = ownRootOf(ctx.snapshot)
    if (root === null) return no('no-community')
    // everything handed in is read now, before anything waits
    const reads = records.map((x) => read(x))
    const copies = envelopes.map(envelopeCopy)
    const S = ctx.crypto.subtle
    const outR: PreparedRecord[] = []
    for (const x of reads) {
      if (x.form === 'unsupported') { outR.push({ kind: 'open', key: 'raw:' + await digestBytes(te.encode(x.raw), S), raw: x.raw, v: x.v }); continue }
      if (x.form !== 'ok') { outR.push({ kind: 'invalid', why: x.form }); continue }
      const { id, fault } = await standsAlone(root, x, S)
      outR.push(fault !== null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null })
    }
    const outE: PreparedEnvelope[] = []
    for (const e of copies) {
      if (e === null) { outE.push({ kind: 'invalid', why: 'malformed' }); continue }
      let canonical: string
      try { canonical = jcs(e) } catch { outE.push({ kind: 'invalid', why: 'malformed' }); continue }
      const bytes = bytesOf(canonical)
      if (bytes > OWN_LIMITS.envelopeBytes) { outE.push({ kind: 'invalid', why: 'oversize' }); continue }
      outE.push({ kind: 'ok', hash: await envelopeHash(e, S), envelope: e, bytes })
    }
    return { records: outR, envelopes: outE }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if ((p as Refusal).ok === false) return p as Refusal
    const { records: inR, envelopes: inE } = p as Prepared
    const own = state.own
    // 1 — the stock takes what stands and fits; nothing leaves it. Admissions first: a sent
    // record handed in with its admission is not one that waits for it
    const records: Record<string, OwnStored> = { ...own.records }
    const sizes = (open: boolean): { n: number, bytes: number } => {
      const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open)
      return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) }
    }
    const pending = (): number => [...standingOf(records)].filter(([, r]) => r.kind === 'message.sent' && !Object.hasOwn(records, r.parents[0])).length
    const detail: TakeDetail = { records: new Array<TakeOutcome>(inR.length), envelopes: [] }
    const order = [...inR.keys()].sort((a, b) => Number((inR[b] as { admit?: boolean }).admit === true) - Number((inR[a] as { admit?: boolean }).admit === true) || a - b)
    for (const i of order) {
      const r = inR[i]
      if (r.kind === 'invalid') { detail.records[i] = { outcome: 'invalid', why: r.why }; continue }
      if (Object.hasOwn(records, r.key)) { detail.records[i] = { outcome: 'duplicate', key: r.key }; continue }
      const open = r.kind === 'open'
      const now = sizes(open)
      const [maxN, maxB] = open ? [OWN_LIMITS.open, OWN_LIMITS.openBytes] : [OWN_LIMITS.records, OWN_LIMITS.recordsBytes]
      if (now.n >= maxN) { detail.records[i] = { outcome: 'full', limit: open ? 'open' : 'records' }; continue }
      if (now.bytes + bytesOf(r.raw) > maxB) { detail.records[i] = { outcome: 'full', limit: open ? 'openBytes' : 'recordsBytes' }; continue }
      if (r.kind === 'standing' && !r.admit && r.parent !== null && !Object.hasOwn(records, r.parent) && pending() >= OWN_LIMITS.pending) { detail.records[i] = { outcome: 'full', limit: 'pending' }; continue }
      records[r.key] = { raw: r.raw, v: r.v, at: when }
      detail.records[i] = { outcome: 'kept', key: r.key }
    }
    const envelopes: OwnState['envelopes'] = { ...own.envelopes }
    let envBytes = Object.values(envelopes).reduce((a, e) => a + bytesOf(jcs(e.envelope)), 0)
    const namedHashes = (): Set<string> => new Set([...standingOf(records).values()].flatMap((r) => (r.kind === 'message.sent' ? [r.body.envelope] : [])))
    for (const e of inE) {
      if (e.kind === 'invalid') { detail.envelopes.push({ outcome: 'invalid', why: e.why }); continue }
      if (Object.hasOwn(envelopes, e.hash)) { detail.envelopes.push({ outcome: 'duplicate', key: e.hash }); continue }
      if (Object.keys(envelopes).length >= OWN_LIMITS.envelopes) { detail.envelopes.push({ outcome: 'full', limit: 'envelopes' }); continue }
      if (envBytes + e.bytes > OWN_LIMITS.envelopesBytes) { detail.envelopes.push({ outcome: 'full', limit: 'envelopesBytes' }); continue }
      const named = namedHashes()
      if (!named.has(e.hash) && Object.keys(envelopes).filter((h) => !named.has(h)).length >= OWN_LIMITS.loose) { detail.envelopes.push({ outcome: 'full', limit: 'loose' }); continue }
      envelopes[e.hash] = { envelope: e.envelope, at: when }
      envBytes += e.bytes
      detail.envelopes.push({ outcome: 'kept', key: e.hash })
    }
    const changed = Object.keys(records).length !== Object.keys(own.records).length || Object.keys(envelopes).length !== Object.keys(own.envelopes).length
    // (what this changes for a sent record is said by `changed` below, run by the engine on the commit)
    return { state: changed ? { ...state, own: { ...own, records, envelopes } } : state as HolderState, detail }
  },
}

/** What the stock says of the messages the person's devices sent. */
export interface OwnSentView {
  devices: Array<{ device: string, deviceId: string, admit: string }>
  sent: Array<{
    record: string, device: string, act: string, contactId: string, digest: string
    /** how the record stands among the others in the stock now */
    stands: 'assigned' | 'waiting' | 'contradicted' | 'without-ground'
    why?: string
    /** the original envelope is in the stock */
    envelope: boolean
    /** the stock binds the document to this record, on a channel this holder holds (ownBindings) */
    bound: boolean
    /** the counterpart acknowledged the document on the thread and channel of that binding */
    acknowledged: boolean
    /** the document's sender lifetime, as the sending device set it. This
     *  holder transports nothing of it and gives nothing up: past this time
     *  an unacknowledged message is one whose lifetime has passed */
    expiresAt: Millis
  }>
  /** documents adopted before codec 13, with the status of the outbox item while it stands: no record is matched to them */
  legacy: Array<{ digest: string, status: OutboxStatus | null }>
  /** records of a version this library does not read: kept, grounding nothing */
  unread: number
}

export function ownSentView (state: Readonly<HolderState>): OwnSentView {
  const { standing, rel: { verdicts, devices }, names } = readingOf(state.own.records)
  const bindings = ownBindings(state)
  const facts = Object.values(state.own.acks).filter((f) => named(f, names))
  const standsOf = (v: Verdict): OwnSentView['sent'][number]['stands'] => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground'
  const sent: OwnSentView['sent'] = []
  for (const [id, r] of standing) {
    if (r.kind !== 'message.sent') continue
    const v = verdicts.get(id)!
    const b = r.body
    const bind = bindings.get(b.digest)
    const bound = bind !== undefined && bind.record === id
    // (the one order the header leaves out: a document of this holder's own outbox, delivered on that channel)
    const item = Object.hasOwn(state.outbox, b.digest) ? state.outbox[b.digest] : undefined
    const mine = item !== undefined && item.adopted !== true && triasOf(item) === 'delivered' && item.threadId === b.threadId && item.recipient.rkid === b.rkid && item.recipient.keyAgreement === b.keyAgreement
    sent.push({
      record: id, device: r.signer, act: b.act, contactId: b.contactId, digest: b.digest,
      stands: standsOf(v), ...('why' in v ? { why: v.why } : {}),
      envelope: Object.hasOwn(state.own.envelopes, b.envelope),
      bound,
      acknowledged: bound && (mine || facts.some((k) => k.ref === b.digest && k.threadId === bind.threadId && k.rkid === bind.rkid && k.keyAgreement === bind.keyAgreement)),
      expiresAt: b.expiresAt,
    })
  }
  sent.sort((x, y) => (x.record < y.record ? -1 : x.record > y.record ? 1 : 0))
  return {
    devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admit: d.admit })).sort((x, y) => (x.device < y.device ? -1 : 1)),
    sent,
    legacy: state.own.legacy.map((digest) => ({ digest, status: Object.hasOwn(state.outbox, digest) && state.outbox[digest].adopted === true ? triasOf(state.outbox[digest]) : null })),
    unread: Object.keys(state.own.records).filter((k) => k.startsWith('raw:')).length,
  }
}

/** What a commit changed for the sent records of the stock: one event per
 *  record that is new to the view or stands, is bound or is acknowledged
 *  otherwise than before (run by the engine on every commit that changes
 *  the stock, the contacts or the relationships). Nothing of it is stored. */
function changed (before: Readonly<HolderState>, after: Readonly<HolderState>): EventDraft[] {
  if (Object.keys(after.own.records).length === 0) return []
  const was = new Map(ownSentView(before).sent.map((r) => [r.record, r]))
  const out: EventDraft[] = []
  for (const now of ownSentView(after).sent) {
    const w = was.get(now.record)
    if (w !== undefined && w.stands === now.stands && w.bound === now.bound && w.acknowledged === now.acknowledged) continue
    out.push({ type: 'own.assignment', digest: now.digest, record: now.record, stands: now.stands, bound: now.bound, acknowledged: now.acknowledged })
  }
  return out
}

/** The own devices' module createHolder registers. */
export function ownModule (): HolderModule {
  return Object.freeze({
    name: 'own',
    commands: Object.freeze({ [OWN_COMMANDS.take]: takeDef }),
    elsewhere,
    changed,
    retain: retainAcks,
    deadlines: ackDeadlines,
  })
}
void OWN_LOG
