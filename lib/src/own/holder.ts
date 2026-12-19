// own/holder — EXPERIMENTAL. The stock of the person's own devices' records
// in the holder (state.own), and what follows from it.
//
// Three things are kept apart:
//   1. a document and its original envelope are in the stock;
//   2. the counterpart's verified acknowledgement of that document is a
//      fact (state.own.acks), whatever comes later;
//   3. the stock as it stands assigns the document to one act of an
//      admitted device.
// (3) is derived, each time, from the whole stock (own-log `relate`): the
// records are kept as they came, and nothing stored here is a judgement.
// An adopted outbox item (state.ts OutboxItem.adopted) of a document a sent
// record names is derived too: it is filed when (3) holds and the envelope
// is there, and it is withdrawn when (3) no longer holds, also where it
// was delivered. (1) and (2) stay.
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
// What is equal whatever the order of arrival: the stock, how its records
// stand to each other, the assignments, and what can still follow from
// them. What is not: events already given, times, and an acknowledgement
// that came while no adopted item stood for its document (it is refused as
// before; holding it back is the next part).
//
// Limits, stated and not yet measured against use: OWN_LIMITS. A piece over
// a limit is not kept and says so in the result; the sender keeps its copy.
// Nothing is dropped to make room.
import type { CommandDef, EventDraft, HolderModule, OutboundDraft, Refusal } from '../engine.js'
import type { HolderState, Millis, OwnStored, OwnState, OutboxStatus } from '../state.js'
import { triasOf } from '../state.js'
import type { Envelope } from '../delivery.js'
import type { Arrival, ReceivedDocument } from '../receive.js'
import { ACK_TYPE } from '../ack.js'
import { jcs, toU } from '../core.js'
import { digestBytes } from '../crypto.js'
import { adoptable } from '../message/holder.js'
import { envelopeHash, read, relate, standsAlone } from '../own-log/record.js'
import type { OwnRecord, Verdict } from '../own-log/record.js'
import { ownRootOf } from '../own-log/root.js'

export const OWN_COMMANDS = Object.freeze({ take: 'own.take' } as const)

/** The stock's limits. `open`: records of a version this library does not read. */
export const OWN_LIMITS = Object.freeze({
  records: 128, recordsBytes: 512 * 1024,
  open: 32, openBytes: 128 * 1024,
  envelopes: 32, envelopeBytes: 64 * 1024, envelopesBytes: 2 * 1024 * 1024,
  acks: 256,
  /** records, and envelopes, in one call */
  perCall: 64,
})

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

/** A copy of the four members of something handed in as an envelope, each read once, or null. */
function envelopeCopy (e: unknown): Envelope | null {
  try {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return null
    const x = e as Record<string, unknown>
    const c = { rkid: x.rkid, epk: x.epk, nonce: x.nonce, ciphertext: x.ciphertext }
    return typeof c.rkid === 'string' && typeof c.epk === 'string' && typeof c.nonce === 'string' && typeof c.ciphertext === 'string' ? c as Envelope : null
  } catch { return null }
}

type PreparedRecord =
  | { kind: 'standing', key: string, raw: string, v: string }
  | { kind: 'open', key: string, raw: string, v: string }
  | { kind: 'invalid', why: string }
type PreparedEnvelope = { kind: 'ok', hash: string, envelope: Envelope, bytes: number } | { kind: 'invalid', why: string }
interface Prepared { records: PreparedRecord[], envelopes: PreparedEnvelope[] }

/** The record a stored original is, or null: its text parses, reads as a
 *  record of this profile, and is its canonical form. The one reading of a
 *  stored record, for the stock and for the codec. Never throws. */
export function ownRecordOf (raw: string): OwnRecord | null {
  try {
    const r = read(JSON.parse(raw))
    return r.form === 'ok' && r.raw === raw ? r.record : null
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
      outR.push(fault !== null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v })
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
    // 1 — the stock takes what stands and fits; nothing leaves it
    const records: Record<string, OwnStored> = { ...own.records }
    const size = (open: boolean): { n: number, bytes: number } => {
      const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open)
      return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) }
    }
    const detail: TakeDetail = { records: [], envelopes: [] }
    for (const r of inR) {
      if (r.kind === 'invalid') { detail.records.push({ outcome: 'invalid', why: r.why }); continue }
      if (Object.hasOwn(records, r.key)) { detail.records.push({ outcome: 'duplicate', key: r.key }); continue }
      const open = r.kind === 'open'
      const now = size(open)
      const [maxN, maxB] = open ? [OWN_LIMITS.open, OWN_LIMITS.openBytes] : [OWN_LIMITS.records, OWN_LIMITS.recordsBytes]
      if (now.n >= maxN) { detail.records.push({ outcome: 'full', limit: open ? 'open' : 'records' }); continue }
      if (now.bytes + bytesOf(r.raw) > maxB) { detail.records.push({ outcome: 'full', limit: open ? 'openBytes' : 'recordsBytes' }); continue }
      records[r.key] = { raw: r.raw, v: r.v, at: when }
      detail.records.push({ outcome: 'kept', key: r.key })
    }
    const envelopes: OwnState['envelopes'] = { ...own.envelopes }
    let envBytes = Object.values(envelopes).reduce((a, e) => a + bytesOf(jcs(e.envelope)), 0)
    for (const e of inE) {
      if (e.kind === 'invalid') { detail.envelopes.push({ outcome: 'invalid', why: e.why }); continue }
      if (Object.hasOwn(envelopes, e.hash)) { detail.envelopes.push({ outcome: 'duplicate', key: e.hash }); continue }
      if (Object.keys(envelopes).length >= OWN_LIMITS.envelopes) { detail.envelopes.push({ outcome: 'full', limit: 'envelopes' }); continue }
      if (envBytes + e.bytes > OWN_LIMITS.envelopesBytes) { detail.envelopes.push({ outcome: 'full', limit: 'envelopesBytes' }); continue }
      envelopes[e.hash] = { envelope: e.envelope, at: when }
      envBytes += e.bytes
      detail.envelopes.push({ outcome: 'kept', key: e.hash })
    }
    // 2 — how the records stand to each other now: the whole stock, anew
    const standing = standingOf(records)
    const { sent } = relate(standing)
    const assigned = new Map(sent.map((s) => [s.id, s]))
    // 3 — an adoption whose ground is gone is withdrawn: every document a stored sent record
    // names that no assigned record names any more, where an adopted item stands for it
    const named = new Set(sent.map((s) => s.body.digest))
    const unadopt: string[] = []
    const events: EventDraft[] = []
    for (const [id, r] of standing) {
      if (r.kind !== 'message.sent' || assigned.has(id)) continue
      const d = r.body.digest
      if (named.has(d) || unadopt.includes(d)) continue
      if (Object.hasOwn(state.outbox, d) && state.outbox[d].adopted === true && records[id].filed !== undefined) {
        unadopt.push(d)
        events.push({ type: 'own.assignment', digest: d, record: id, assigned: false })
      }
    }
    // 4 — a document assigned to an act, with its envelope there, is adopted: once
    const adopted: OutboundDraft[] = []
    for (const s of sent) {
      if (records[s.id].filed !== undefined) continue
      const env = Object.hasOwn(envelopes, s.body.envelope) ? envelopes[s.body.envelope].envelope : undefined
      if (env === undefined || env.rkid !== s.body.keyAgreement) continue
      const a = adoptable(state, { contactId: s.body.contactId, digest: s.body.digest, threadId: s.body.threadId, rkid: s.body.rkid, envelope: env, expiresAt: s.body.expiresAt }, when)
      if (!a.ok || !('draft' in a)) continue
      adopted.push(a.draft)
      records[s.id] = { ...records[s.id], filed: when }
      events.push({ type: 'own.assignment', digest: s.body.digest, record: s.id, assigned: true })
    }
    const changed = Object.keys(records).length !== Object.keys(own.records).length || Object.keys(envelopes).length !== Object.keys(own.envelopes).length || adopted.length > 0
    return {
      state: changed ? { ...state, own: { ...own, records, envelopes } } : state as HolderState,
      ...(adopted.length ? { adopted } : {}), ...(unadopt.length ? { unadopt } : {}), ...(events.length ? { events } : {}),
      detail,
    }
  },
}

/** A verified acknowledgement of the counterpart for a document a stored
 *  sent record names is kept as a fact (run by the engine for every
 *  accepted acknowledgement, in its transaction). */
function keepAck (state: Readonly<HolderState>, doc: ReceivedDocument, arrival: Arrival): HolderState {
  if (doc.type !== ACK_TYPE) return state as HolderState
  const given = (doc.payload as { ref?: unknown } | null)?.ref
  const ref = toU(given) ?? (typeof given === 'string' ? given : null)
  if (ref === null || Object.hasOwn(state.own.acks, arrival.digest) || Object.keys(state.own.acks).length >= OWN_LIMITS.acks) return state as HolderState
  const names = [...standingOf(state.own.records).values()].some((r) => r.kind === 'message.sent' && r.body.digest === ref)
  if (!names) return state as HolderState
  return { ...state, own: { ...state.own, acks: { ...state.own.acks, [arrival.digest]: { ref, threadId: arrival.threadId, rkid: arrival.rkid, issuer: String(doc.issuer), at: arrival.when } } } }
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
    /** the holder's status of the document, where an adopted item stands for it */
    status: OutboxStatus | null
    /** the counterpart acknowledged the document: a fact, whatever the assignment */
    acknowledged: boolean
  }>
  /** records of a version this library does not read: kept, grounding nothing */
  unread: number
}

export function ownSentView (state: Readonly<HolderState>): OwnSentView {
  const standing = standingOf(state.own.records)
  const { verdicts, devices } = relate(standing)
  const acked = new Set(Object.values(state.own.acks).map((a) => a.ref))
  const standsOf = (v: Verdict): OwnSentView['sent'][number]['stands'] => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground'
  const sent: OwnSentView['sent'] = []
  for (const [id, r] of standing) {
    if (r.kind !== 'message.sent') continue
    const v = verdicts.get(id)!
    const item = Object.hasOwn(state.outbox, r.body.digest) && state.outbox[r.body.digest].adopted === true ? state.outbox[r.body.digest] : undefined
    sent.push({
      record: id, device: r.signer, act: r.body.act, contactId: r.body.contactId, digest: r.body.digest,
      stands: standsOf(v), ...('why' in v ? { why: v.why } : {}),
      envelope: Object.hasOwn(state.own.envelopes, r.body.envelope),
      status: item ? triasOf(item) : null,
      acknowledged: acked.has(r.body.digest),
    })
  }
  sent.sort((a, b) => (a.record < b.record ? -1 : a.record > b.record ? 1 : 0))
  return {
    devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admit: d.admit })).sort((a, b) => (a.device < b.device ? -1 : 1)),
    sent,
    unread: Object.keys(state.own.records).filter((k) => k.startsWith('raw:')).length,
  }
}

/** The own devices' module createHolder registers. */
export function ownModule (): HolderModule {
  return Object.freeze({
    name: 'own',
    commands: Object.freeze({ [OWN_COMMANDS.take]: takeDef }),
    accepted: keepAck,
  })
}
