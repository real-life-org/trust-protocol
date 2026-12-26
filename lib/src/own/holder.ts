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
// apart, unchecked (`raw:<digest>`), in a budget of its own, and grounds
// nothing. The root is the holder's own (`ownRootOf` of the snapshot); no
// caller names one.
//
// Reading again. What a holder kept unchecked, a later library may read:
// every `own.take` (one with nothing handed in too) checks the unchecked
// pieces of a version it reads, before what is handed in:
//   - no record after all (form, community, signature, founder): it leaves
//     the stock, and the result says why. It was never a record; this is
//     the one thing that ever leaves;
//   - a record, and room: the original, unchanged, under its id, of the
//     time of this act: for everything asked of the stock a record is of
//     the time the holder first checked it, not of the time its bytes came
//     (so an acknowledgement whose wait had passed by then stays passed,
//     whether or not tick ran in between);
//   - a record the stock holds already: the unchecked copy leaves;
//   - a record, and the stock at a limit: it stays unchecked, the result
//     names the limit;
//   - the check itself could not be run: it stays unchecked.
// A piece of a version still not read stays as it is.
//
// Records, statements, acts (own-log/record.ts). Records of both versions
// stand in one stock and are judged together. `ownSent` has one row per
// act of a device, with the statements made of it and under each the
// records that say it, each with how it stands by itself; what a row says
// of the document, the binding and the acknowledgement is of the one
// statement assigned to the act, where there is one.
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
import { leaving } from '../tick-room.js'
import type { Room } from '../resume-room.js'
import type { HolderState, Millis, OwnAck, OwnStored, OwnState, OutboxStatus } from '../state.js'
import { triasOf } from '../state.js'
import type { Envelope } from '../delivery.js'
import { jcs } from '../core.js'
import { digestBytes } from '../crypto.js'
import { sentChannel } from '../message/holder.js'
import { OWN_LOG, OWN_LOG_FAMILY, OWN_RECORD_BOUND, envelopeHash, read, relate, standsAlone } from '../own-log/record.js'
import type { OwnRecord, Related, SentBody, Verdict } from '../own-log/record.js'
import { ownRootOf } from '../own-log/root.js'

export const OWN_COMMANDS = Object.freeze({ take: 'own.take' } as const)

/** The stock's limits. `open`: pieces kept unchecked (of a version the
 *  library that took them did not read). `pending`: sent records whose admission is not in the stock.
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
  /** not kept, and nothing is known of it: its check could not be run; hand it in again */
  | { outcome: 'unchecked' }
  /** not kept: the stock is at this limit; hand it in again later */
  | { outcome: 'full', limit: keyof typeof OWN_LIMITS }
/** What became of one piece the stock held unchecked, of a version this
 *  library reads (`raw`: the key it was held under). */
export type RereadOutcome = { raw: string } & (
  /** a record: now in the stock under its id */
  | { outcome: 'kept', key: string }
  /** a record the stock held already: the unchecked copy is gone */
  | { outcome: 'duplicate', key: string }
  /** no record: it left the stock */
  | { outcome: 'invalid', why: string }
  /** a record, and the stock is at this limit: it stays unchecked */
  | { outcome: 'full', limit: keyof typeof OWN_LIMITS }
  /** the check could not be run: it stays unchecked */
  | { outcome: 'unchecked' })
/** `records` and `envelopes`: one per thing handed in, in that order.
 *  `reread`: one per unchecked piece of a version this library reads, by key. */
export interface TakeDetail { records: TakeOutcome[], envelopes: TakeOutcome[], reread: RereadOutcome[] }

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
/** The version of an original kept unchecked, or null where the text is
 *  none: canonical JSON within the bound of a record, naming a version of
 *  the profile's family other than 0.1 (a library that reads only 0.1 keeps
 *  exactly these). Says nothing of whether this library reads the version:
 *  the one reading of an unchecked piece, for the stock and for the codec
 *  of every version. Never throws. */
export function uncheckedVersionOf (raw: string): string | null {
  try {
    const x: unknown = JSON.parse(raw)
    if (x === null || typeof x !== 'object' || Array.isArray(x) || jcs(x) !== raw || bytesOf(raw) > OWN_RECORD_BOUND) return null
    const v = (x as { v?: unknown }).v
    return typeof v === 'string' && OWN_LOG_FAMILY.test(v) && v !== OWN_LOG ? v : null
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
interface Reading { standing: Map<string, OwnRecord>, rel: Related, names: Map<string, Millis>, admitted: boolean }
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

/** What the stock binds a document to: the one statement assigned to an
 *  act of an admitted device (`records`: the grounded records that say it),
 *  with everything the counterpart's acknowledgement is judged on. */
export interface OwnBinding { device: string, act: string, records: string[], contactId: string, threadId: string, rkid: string, keyAgreement: string, envelope: Envelope, expiresAt: Millis }

/** The bindings of a state, by document digest: a pure function of the
 *  stock and of the channels the holder holds. A document is bound where
 *  one statement is assigned to it (own-log `relate`), its envelope is in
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
    // (the reading is remembered: what leaves here is a copy, never one of its lists)
    out.set(b.digest, { device: s.device, act: b.act, records: [...s.records], contactId: ch.contactId, threadId: b.threadId, rkid: b.rkid, keyAgreement: b.keyAgreement, envelope: env, expiresAt: b.expiresAt })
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
function retainAcks (state: Readonly<HolderState>, when: Millis, room?: Room): HolderState {
  const { names } = readingOf(state.own.records)
  const acks = leaving(state.own.acks, ['own', 'acks'], 'ownAck', (f) => !named(f, names) && !waiting(f, names, when), room)
  return acks === state.own.acks ? state as HolderState : { ...state, own: { ...state.own, acks } }
}
function ackDeadlines (state: Readonly<HolderState>): Millis[] {
  const { names } = readingOf(state.own.records)
  return Object.values(state.own.acks).filter((f) => !named(f, names)).map((f) => f.at + ACK_LIMITS.waitMs + 1)
}

type PreparedRecord =
  | { kind: 'standing', key: string, raw: string, v: string, admit: boolean, parent: string | null }
  | { kind: 'open', key: string, raw: string, v: string }
  | { kind: 'invalid', why: string }
  | { kind: 'unchecked' }
type PreparedReread =
  | { raw: string, text: string, kind: 'standing', key: string, v: string, admit: boolean, parent: string | null }
  | { raw: string, text: string, kind: 'invalid', why: string }
  | { raw: string, text: string, kind: 'unchecked' }
type PreparedEnvelope = { kind: 'ok', hash: string, envelope: Envelope, bytes: number } | { kind: 'invalid', why: string }
interface Prepared { records: PreparedRecord[], envelopes: PreparedEnvelope[], reread: PreparedReread[] }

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
      outR.push(fault?.status === 'unchecked' ? { kind: 'unchecked' } : fault != null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null })
    }
    // what the stock holds unchecked and this library reads, by key: checked now
    const reread: PreparedReread[] = []
    for (const [key, s] of Object.entries(ctx.snapshot.own.records).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!key.startsWith('raw:')) continue
      let x: ReturnType<typeof read>
      try { x = read(JSON.parse(s.raw)) } catch { x = { form: 'malformed' } }
      if (x.form === 'unsupported') continue
      if (x.form !== 'ok' || x.raw !== s.raw) { reread.push({ raw: key, text: s.raw, kind: 'invalid', why: x.form === 'ok' ? 'malformed' : x.form }); continue }
      const { id, fault } = await standsAlone(root, x, S)
      reread.push(fault?.status === 'unchecked' ? { raw: key, text: s.raw, kind: 'unchecked' }
        : fault != null ? { raw: key, text: s.raw, kind: 'invalid', why: fault.why }
          : { raw: key, text: s.raw, kind: 'standing', key: id, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null })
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
    return { records: outR, envelopes: outE, reread }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if ((p as Refusal).ok === false) return p as Refusal
    const { records: inR, envelopes: inE, reread: inU } = p as Prepared
    const own = state.own
    // 1 — the stock takes what stands and fits. What it held unchecked and now reads comes first,
    // by key, then what is handed in; of both the admissions before the sent records: a sent
    // record that comes with its admission is not one that waits for it
    const records: Record<string, OwnStored> = { ...own.records }
    let touched = false
    const sizes = (open: boolean): { n: number, bytes: number } => {
      const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open)
      return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) }
    }
    const pending = (): number => [...standingOf(records)].filter(([, r]) => r.kind === 'message.sent' && !Object.hasOwn(records, r.parents[0])).length
    /** the limit a record does not fit, or null */
    const noRoom = (open: boolean, raw: string, waits: boolean): keyof typeof OWN_LIMITS | null => {
      const now = sizes(open)
      if (now.n >= (open ? OWN_LIMITS.open : OWN_LIMITS.records)) return open ? 'open' : 'records'
      if (now.bytes + bytesOf(raw) > (open ? OWN_LIMITS.openBytes : OWN_LIMITS.recordsBytes)) return open ? 'openBytes' : 'recordsBytes'
      return waits && pending() >= OWN_LIMITS.pending ? 'pending' : null
    }
    const detail: TakeDetail = { records: new Array<TakeOutcome>(inR.length), envelopes: [], reread: [] }
    const rereadAt = new Map<number, RereadOutcome>()
    const admitOf = (x: { admit?: boolean }): number => Number(x.admit === true)
    const turns: Array<{ from: 'stock' | 'call', i: number, admit: number }> = [
      ...inU.map((u, i) => ({ from: 'stock' as const, i, admit: admitOf(u as { admit?: boolean }) })),
      ...inR.map((r, i) => ({ from: 'call' as const, i, admit: admitOf(r as { admit?: boolean }) })),
    ]
    turns.sort((a, b) => b.admit - a.admit || Number(a.from === 'call') - Number(b.from === 'call') || a.i - b.i)
    for (const t of turns) {
      if (t.from === 'stock') {
        const u = inU[t.i]
        // (prepared against the snapshot this is applied to; a piece that is not there as it was read is not touched)
        if (!Object.hasOwn(records, u.raw) || records[u.raw].raw !== u.text) continue
        if (u.kind === 'unchecked') { rereadAt.set(t.i, { raw: u.raw, outcome: 'unchecked' }); continue }
        if (u.kind === 'invalid') { delete records[u.raw]; touched = true; rereadAt.set(t.i, { raw: u.raw, outcome: 'invalid', why: u.why }); continue }
        if (Object.hasOwn(records, u.key)) { delete records[u.raw]; touched = true; rereadAt.set(t.i, { raw: u.raw, outcome: 'duplicate', key: u.key }); continue }
        const limit = noRoom(false, u.text, !u.admit && u.parent !== null && !Object.hasOwn(records, u.parent))
        if (limit !== null) { rereadAt.set(t.i, { raw: u.raw, outcome: 'full', limit }); continue }
        delete records[u.raw]
        records[u.key] = { raw: u.text, v: u.v, at: when }
        touched = true
        rereadAt.set(t.i, { raw: u.raw, outcome: 'kept', key: u.key })
        continue
      }
      const i = t.i, r = inR[i]
      if (r.kind === 'invalid') { detail.records[i] = { outcome: 'invalid', why: r.why }; continue }
      if (r.kind === 'unchecked') { detail.records[i] = { outcome: 'unchecked' }; continue }
      if (Object.hasOwn(records, r.key)) { detail.records[i] = { outcome: 'duplicate', key: r.key }; continue }
      const limit = noRoom(r.kind === 'open', r.raw, r.kind === 'standing' && !r.admit && r.parent !== null && !Object.hasOwn(records, r.parent))
      if (limit !== null) { detail.records[i] = { outcome: 'full', limit }; continue }
      records[r.key] = { raw: r.raw, v: r.v, at: when }
      touched = true
      detail.records[i] = { outcome: 'kept', key: r.key }
    }
    detail.reread = [...rereadAt].sort(([a], [b]) => a - b).map(([, o]) => o)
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
      touched = true
      envBytes += e.bytes
      detail.envelopes.push({ outcome: 'kept', key: e.hash })
    }
    // (what this changes for an act is said by `changed` below, run by the engine on the commit)
    return { state: touched ? { ...state, own: { ...own, records, envelopes } } : state as HolderState, detail }
  },
}

type Stands = 'assigned' | 'waiting' | 'contradicted' | 'without-ground'
/** What the stock says of the messages the person's devices sent. */
export interface OwnSentView {
  /** the admitted devices; `admits`: the records of the one admission */
  devices: Array<{ device: string, deviceId: string, admits: string[] }>
  /** one row per act of a device a sent record of the stock names */
  sent: Array<{
    device: string
    act: string
    /** how the act stands in the stock now: one statement is assigned to
     *  it; or none is grounded yet and a record waits for its parent; or
     *  its grounded statements are contradicted (two of the act, or another
     *  act's for the document); or no record of it has a ground */
    stands: Stands
    why?: string
    /** of the one statement assigned to the act; absent where none is
     *  (what each statement says is under `statements`) */
    contactId?: string
    digest?: string
    /** the document's sender lifetime, as the sending device set it. This
     *  holder transports nothing of it and gives nothing up: past this time
     *  an unacknowledged message is one whose lifetime has passed */
    expiresAt?: Millis
    /** the original envelope of the assigned statement is in the stock; false where none is assigned */
    envelope: boolean
    /** the stock binds the document to this act, on a channel this holder holds (ownBindings) */
    bound: boolean
    /** the counterpart acknowledged the document on the thread and channel of that binding */
    acknowledged: boolean
    /** everything said of the act: each statement with the records that say it, and how each record stands by itself */
    statements: Array<{
      body: SentBody
      envelope: boolean
      records: Array<{ id: string, v: string, parent: string, stands: Stands, why?: string }>
    }>
  }>
  /** documents adopted before codec 13, with the status of the outbox item while it stands: no record is matched to them */
  legacy: Array<{ digest: string, status: OutboxStatus | null }>
  /** pieces kept unchecked: grounding nothing */
  unread: number
  /** those pieces by the version they name; a version this library reads is read by the next `takeOwn` */
  unreadVersions: Record<string, number>
}

const standsOf = (v: Verdict): Stands => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground'

export function ownSentView (state: Readonly<HolderState>): OwnSentView {
  const { standing, rel: { verdicts, devices, acts }, names } = readingOf(state.own.records)
  const bindings = ownBindings(state)
  const facts = Object.values(state.own.acks).filter((f) => named(f, names))
  const sent: OwnSentView['sent'] = []
  for (const a of acts) {
    const one = a.statements.find((st) => st.assigned)
    const grounded = a.statements.filter((st) => st.grounded.length > 0)
    const each = a.statements.flatMap((st) => st.records.map((id) => verdicts.get(id)!))
    // the act: assigned by one statement; else contradicted where a statement is grounded; else
    // waiting where a record waits; else without a ground
    const verdict: Verdict = grounded.some((st) => st.assigned) ? { status: 'valid' }
      : grounded.length > 0 ? verdicts.get(grounded[0].grounded[0])!
        : each.find((v) => v.status === 'held') ?? each[0]
    const b = one?.body
    const bind = b === undefined ? undefined : bindings.get(b.digest)
    const bound = bind !== undefined && bind.device === a.device && bind.act === a.act
    // (the one order the header leaves out: a document of this holder's own outbox, delivered on that channel)
    const item = b !== undefined && Object.hasOwn(state.outbox, b.digest) ? state.outbox[b.digest] : undefined
    const mine = item !== undefined && b !== undefined && item.adopted !== true && triasOf(item) === 'delivered' && item.threadId === b.threadId && item.recipient.rkid === b.rkid && item.recipient.keyAgreement === b.keyAgreement
    sent.push({
      device: a.device, act: a.act,
      stands: standsOf(verdict), ...('why' in verdict ? { why: verdict.why } : {}),
      ...(b !== undefined ? { contactId: b.contactId, digest: b.digest, expiresAt: b.expiresAt } : {}),
      envelope: b !== undefined && Object.hasOwn(state.own.envelopes, b.envelope),
      bound,
      acknowledged: bound && (mine || facts.some((k) => k.ref === b!.digest && k.threadId === bind.threadId && k.rkid === bind.rkid && k.keyAgreement === bind.keyAgreement)),
      // (the reading is remembered by the stock's records, and this answer is the caller's: every
      // object and list in it is made here, none is the reading's)
      statements: a.statements.map((st) => ({
        body: { ...st.body },
        envelope: Object.hasOwn(state.own.envelopes, st.body.envelope),
        records: st.records.map((id) => { const v = verdicts.get(id)!, r = standing.get(id)!; return { id, v: r.v, parent: r.parents[0], stands: standsOf(v), ...('why' in v ? { why: v.why } : {}) } }),
      })),
    })
  }
  const unreadVersions: Record<string, number> = {}
  for (const [k, r] of Object.entries(state.own.records).sort(([x], [y]) => (x < y ? -1 : 1))) if (k.startsWith('raw:')) unreadVersions[r.v] = (unreadVersions[r.v] ?? 0) + 1
  return {
    devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admits: [...d.admits] })).sort((x, y) => (x.device < y.device ? -1 : 1)),
    sent,
    legacy: state.own.legacy.map((digest) => ({ digest, status: Object.hasOwn(state.outbox, digest) && state.outbox[digest].adopted === true ? triasOf(state.outbox[digest]) : null })),
    unread: Object.keys(state.own.records).filter((k) => k.startsWith('raw:')).length,
    unreadVersions,
  }
}

/** What a commit changed for the acts the stock's sent records name: one
 *  event per act that is new to the view or stands, is bound or is
 *  acknowledged otherwise than before (run by the engine on every commit
 *  that changes the stock, the contacts or the relationships). A further
 *  record that says what one already said changes none of these and says
 *  nothing. Nothing of it is stored. */
function changed (before: Readonly<HolderState>, after: Readonly<HolderState>): EventDraft[] {
  if (Object.keys(after.own.records).length === 0) return []
  const key = (r: { device: string, act: string }): string => jcs([r.device, r.act])
  const was = new Map(ownSentView(before).sent.map((r) => [key(r), r]))
  const out: EventDraft[] = []
  for (const now of ownSentView(after).sent) {
    const w = was.get(key(now))
    if (w !== undefined && w.stands === now.stands && w.bound === now.bound && w.acknowledged === now.acknowledged) continue
    out.push({ type: 'own.assignment', device: now.device, act: now.act, ...(now.digest !== undefined ? { digest: now.digest } : {}), stands: now.stands, bound: now.bound, acknowledged: now.acknowledged })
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
