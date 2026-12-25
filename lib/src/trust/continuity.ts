// trust/continuity — the continuity probe on the holder (Trust §6a.2,
// 6a.3) and what the recognition register needs of a tuple: its opening,
// the probe it sends and the probe it keeps. What a probe hits, and what
// follows from a hit, is the register's (trust/recognition.ts,
// trust/recognition-wire.ts): two tuples become one relationship by the
// continuity mapping 0.2, not here. The pure wire forms are the root
// module's (continuity.ts).
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
//
// The chaining of §6a.4 (continuity-mapping/0.1 with the record side's
// choice, the match report and the alignment) is not run by this library.
// Its type stays in the task register as one no holder takes
// (`retiredMapping`), its documents are never handed over (`withholds`),
// and a mapping duty a state of the published 0.51.0 still holds ends
// without a document (the duty handler; trust/recognition-begin.ts ends
// them before the first resume tries anything again). The members of a
// tuple that flow wrote (`priorCandidates`, `continuityIn`,
// `continuityOut`) are part of the tuple's form and are written empty.
//
// What it registers (through trustModule, trust/mapping.ts):
//   tasks   continuity-probe/0.1 (proof absent): the assembly per tuple
//           (6790, the 5.2a rules with `probe` as the salt) and the highest
//           completed probe (6690, 6700), kept as it arrived; with the
//           register, the held tuples it names and the mapping 0.2 for
//           every hit the register takes on by it, in the same commit;
//           while the start is pending nothing follows from it
//           continuity-mapping/0.1: refused as an unknown type
//           continuity-mapping/0.2: trust/recognition-wire.ts
//   duty    continuity/1, step `probe`: sends the pending probe (6830)
//   acks    a completed probe ends the probe duty
//   failures  a failed probe chunk re-opens the probe duty (a fresh probe,
//           6710, 6830)
//   opening, withholds, released, accepted, alive, retain, deadlines,
//           keepKeys: see continuityParts
//
// What it exports for tests and the encounter: openTuple, the fresh tuple
// with its pending probe (6820, 6830), behind the testing module's
// non-human command continuity.newTuple.
//
// Implementation choices:
//   - a probe is pending from the tuple's creation (6820) and goes out on
//     the next resume (the next available delivery contact). The probe
//     duty stands until a probe completes: after each send it is due again
//     after the holder's retry backoff (DutyCtx.backoff, growing with its
//     attempt) and then sends a fresh probe, next sequence, fresh padding
//     (6710, 6830). The outbox never reproduces a probe (ownRetries); a
//     failed chunk of the current probe (report, give-up) makes the duty
//     due as soon as its backoff allows, max(when, lastAt +
//     backoff(attempt)), never earlier; a superseded probe's failure
//     touches nothing
//   - a probe names the own pair anchors of the tuple's candidates: the
//     tuples that led the holder's relationships when this one was
//     opened, by the openings (trust/openings.ts), and of those the ones
//     it still holds
//   - `probeIn.kept` is the counterpart's highest completed probe with its
//     blinded values and the time it completed, replaced by the next
//     completed probe and left in place when the tuple no longer leads.
//     It is never sent. The stored state so holds a completed probe's
//     blinded values: whoever reads two stored states of one tuple with
//     two probes sees which values both carry (the candidates; the padding
//     is fresh), without a key. A kept probe leaves with the first tick
//     after KEPT_PROBE_MS since it completed (retainKept): the time the
//     holder keeps an address key nobody used (Delivery §7, P90D); while
//     the start of the register is pending every kept probe stays. A
//     probe is about 12 KB of blinded values per chunk as stored, and one
//     arrives on every tuple opened
//   - tick keeps the address keys the register counts as there
//     (continuityKeys, the engine's keepKeys); while the start is pending,
//     the key of every held tuple
import { fromB64u } from '../core.js'
import type { Json } from '../core.js'
import { digestBytes } from '../crypto.js'
import { withLabel, withPairNonce } from '../identity-state.js'
import { buildProbeChunks, probeChunkMacOk, probeChunkOk, probeKeyOf, PROBE_CHUNK } from '../continuity.js'
import type { ProbeChunk } from '../continuity.js'
import { strictlyAscending } from '../star.js'
import { tupleByRkid } from '../receive.js'
import type { TaskDiscarded, TaskRefusal } from '../receive.js'
import type { AckHandler, Applied, CommandDef, DutyHandler, FailureHandler, HolderModule, OutboundDraft, PrepareCtx, Refusal, TaskHandler } from '../engine.js'
import { expiry } from '../tick-room.js'
import type { Room } from '../resume-room.js'
import type { Contact, ContinuityDuty, Dec, HolderState, Millis, Relationship, Tuple } from '../state.js'
import { emptyTuple } from '../state-builder.js'
import { withOpening } from './openings.js'
import { ADMISSION_BOUND, candidatesOf, entryOf, liveRel, tupleByLabel } from './state.js'
import { assembledBodies, assemblyStep, chunkDocument, pairShared } from './star.js'
import { isKnownDuty } from '../codec.js'
import { phaseOf, recognitionOf } from './recognition-holder.js'
import { recognitionOpening } from './recognition-begin.js'
import { CONTINUITY_MAPPING_2_TYPE, RECOGNITION_DUTY, issuedFor, mapping2Ack, mapping2Failed, mapping2Task, missingAnchors, namesOn, recognitionDuty, recognitionKeys, termsFor, withDuty, withFlightsEnded, withAlive, withForgotten, withLife, withReleased, lifeMark, withOpened, written } from './recognition-wire.js'
import type { RegisterPrep } from './recognition-wire.js'
import { plan } from './pair-register.js'
import { TASK_NAMESPACE } from '../task-uri.js'

/** The registered task types of 6a (Delivery §4.4, 6810). */
export const CONTINUITY_PROBE_TYPE = TASK_NAMESPACE + 'continuity-probe/0.1'
export const CONTINUITY_MAPPING_TYPE = TASK_NAMESPACE + 'continuity-mapping/0.1'

/** How long a completed probe of the counterpart is kept on its tuple:
 *  the key retention of Delivery §7 (P90D). */
export const KEPT_PROBE_MS = 90 * 86_400_000

/** The testing module's command (./testing). */
export const NEW_TUPLE = 'continuity.newTuple'

const inc = (d: Dec): Dec => (BigInt(d) + 1n).toString()
const refuse = (reason: TaskRefusal['reason'], ref?: string): TaskRefusal => ({ ok: false, reason, ...(ref ? { ref } : {}) })
const probeDutyId = (label: string): string => `continuity:probe:${label}`
/** The continuity duty of this library that stands under `id`, or undefined: none stands, or one of a kind or
 *  version it does not know (another library's, kept as it is: never read, rewritten or removed here). */
const ownDuty = (state: Readonly<HolderState>, id: string): ContinuityDuty | undefined => {
  const d = Object.hasOwn(state.duties, id) ? state.duties[id]! : undefined
  return d !== undefined && isKnownDuty(d) && d.kind === 'continuity' ? d : undefined
}
/** A duty this library does not know stands under `id`. */
const foreignAt = (state: Readonly<HolderState>, id: string): boolean => Object.hasOwn(state.duties, id) && ownDuty(state, id) === undefined
/** The probe duty of the tuple `label` of relationship `relId`: owed from its creation (6820), and again by a
 *  tuple that comes to lead without a completed probe (trust/recognition-wire.ts). */
export const probeDutyOf = (label: string, relId: string): ContinuityDuty => ({ kind: 'continuity', v: 1, id: probeDutyId(label), relId, tuple: label, step: 'probe' })

// ── reads ──────────────────────────────────────────────────────────────

/** The tuple `label` if it is the active head of a live relationship. */
function liveHead (state: Readonly<HolderState>, label: string): { rel: Relationship, tuple: Tuple } | null {
  const at = tupleByLabel(state, label)
  if (!at || !liveRel(at.rel) || at.rel.activeHead !== label) return null
  return at
}

/** The arrival tuple, if it is the active head of a live relationship (6190, 6240). */
function arrivalTuple (state: Readonly<HolderState>, rkid: string): { rel: Relationship, tuple: Tuple } | null {
  const at = tupleByRkid(state, rkid)
  if (!at || !liveRel(at.rel) || at.rel.activeHead !== at.tuple.ownPairLabel) return null
  return at
}

/** The tuple `label` with `fn` applied, wherever it lives. */
function withTuple (state: Readonly<HolderState>, label: string, fn: (t: Tuple) => Tuple): HolderState {
  const at = tupleByLabel(state, label)
  if (!at) throw new Error(`continuity: no tuple ${label}`)
  const tuples = at.rel.tuples.map((t) => (t.ownPairLabel === label ? fn(t) : t))
  return { ...state, relationships: { ...state.relationships, [at.rel.id]: { ...at.rel, tuples } } }
}

/** The first sequence that fulfils the tuple's probe duty where its probe goes out once more
 *  (`ContinuityDuty.from`), or null: no such duty stands. */
const probeFrom = (state: Readonly<HolderState>, label: string): bigint | null => {
  const d = ownDuty(state, probeDutyId(label))
  return d?.step !== 'probe' || d.from === undefined ? null : BigInt(d.from)
}

/** A probe is owed until one completed (6830), and once more where its duty says so. */
const probeOwed = (state: Readonly<HolderState>, t: Readonly<Tuple>): boolean => !t.probeOut.done || probeFrom(state, t.ownPairLabel) !== null

/** The address keys the tick keeps for recognition (engine keepKeys). */
export function continuityKeys (state: Readonly<HolderState>, when: Millis): string[] {
  // a holder that keeps the recognition register keeps the keys its register counts as there
  // (trust/recognition-wire.ts)
  if (recognitionOf(state) !== null) return recognitionKeys(state, when)
  // while the start is pending: the key of every held tuple, whatever leads. The start reads a kept probe with
  // the key of its tuple and issues a mapping with both ends of a pair; a key let go before it is lost to it
  return Object.values(state.relationships).flatMap((r) => r.tuples.map((t) => t.rkid))
}

// ── a fresh tuple (2300, 6820) ─────────────────────────────────────────

export interface NewTupleInput {
  relId: string
  contactId: string
  ownPairLabel: string
  counterpartAnchor: string
  counterpartKeyAgreement: string
  provenance?: { kind: 'ceremony' | 'introduced', via?: string, viaPin?: string }
  /** the 32-byte relationship nonce the pair label digests (Identity
   *  §6.1), base64url; where given, the register records it beside the
   *  label, and the label must be pair/<multihash(nonce)> */
  nonce?: string
}

/**
 * A fresh tuple toward a counterpart as its own relationship and contact
 * (Encounter §4.4: fresh-always), its prior-candidate set frozen now
 * (2300), its own rkid live, its probe pending (6820, 6830).
 */
export function openTuple (state: Readonly<HolderState>, i: NewTupleInput, rkid: string, when: Millis): Applied {
  if (Object.hasOwn(state.relationships, i.relId)) throw new Error(`${NEW_TUPLE}: relationship ${i.relId} exists`)
  if (Object.hasOwn(state.contacts, i.contactId) || Object.values(state.contacts).some((c) => c.aliases.includes(i.contactId))) throw new Error(`${NEW_TUPLE}: contact ${i.contactId} exists`)
  if (tupleByLabel(state, i.ownPairLabel)) throw new Error(`${NEW_TUPLE}: label ${i.ownPairLabel} is in use`)
  // the candidates as the tuple is opened are not written into it: they follow from the holder's openings
  // (trust/openings.ts), and its probe names them. The prior-candidate set of the tuple's form stays empty
  const { candidates: _, ...tuple } = emptyTuple({
    ownPairLabel: i.ownPairLabel, counterpartAnchor: i.counterpartAnchor, counterpartKeyAgreement: i.counterpartKeyAgreement, rkid,
    entryId: i.contactId, priorCandidates: [],
  })
  const rel: Relationship = {
    id: i.relId, contactId: i.contactId, tuples: [tuple], activeHead: i.ownPairLabel, earliestAnchor: null, links: [], bindings: {},
    heldCounterpartHead: null, memory: {}, chainedInto: null, firstVerified: null,
    provenance: { kind: i.provenance?.kind ?? 'ceremony', ...(i.provenance?.via !== undefined ? { via: i.provenance.via } : {}), ...(i.provenance?.viaPin !== undefined ? { viaPin: i.provenance.viaPin } : {}), at: when },
  }
  const contact: Contact = {
    id: i.contactId, pos: null, status: 'none', aliases: [], relIds: [i.relId], anchorHead: null,
    settings: { star: 'default', groupStar: 'default', anchorMapping: 'default', sealedGroupStar: 'default', profile: 'default' }, groupSettings: {},
  }
  const duty = probeDutyOf(i.ownPairLabel, i.relId)
  return {
    // a holder that keeps the recognition register enters the tuple there in this commit (R1)
    state: withOpened({
      ...state,
      register: i.nonce === undefined ? withLabel(state.register, i.ownPairLabel) : withPairNonce(state.register, i.ownPairLabel, i.nonce),
      addresses: { ...state.addresses, keys: { ...state.addresses.keys, [rkid]: { label: i.ownPairLabel, lastShown: when } } },
      contacts: { ...state.contacts, [i.contactId]: contact },
      relationships: { ...state.relationships, [i.relId]: rel },
      entryOrder: { ...state.entryOrder, heads: [...state.entryOrder.heads, i.relId] },
      openings: withOpening(state.openings, i.ownPairLabel),
    }, state, i.ownPairLabel, when),
    events: [{ type: 'contact.added', contactId: i.contactId }],
    duties: [duty],
  }
}

// ── the standing probe duty (6830) ─────────────────────────────────────

/** The earliest time the standing duty may send again: the backoff after its last send. */
const nextAt = (d: Readonly<ContinuityDuty>, backoff: (attempt: number) => number): Millis =>
  Math.min((d.lastAt ?? 0) + Math.max(0, Math.ceil(backoff(Math.max(1, d.attempt ?? 1)))), Number.MAX_SAFE_INTEGER)

/** A failure (6830/6840) makes the standing duty due as soon as its
 *  backoff allows, never earlier: max(when, lastAt + backoff(attempt)). */
const dueOnFailure = (state: HolderState, d: ContinuityDuty, when: Millis, backoff: (attempt: number) => number): HolderState => {
  if (foreignAt(state, d.id)) return state
  const cur = ownDuty(state, d.id) ?? d
  const dueAt = cur.lastAt === undefined ? when : Math.max(when, nextAt(cur, backoff))
  return cur.dueAt === dueAt ? state : { ...state, duties: { ...state.duties, [d.id]: { ...cur, dueAt } } }
}

const dropDuty = (state: HolderState, id: string): HolderState => {
  if (ownDuty(state, id) === undefined) return state
  const { [id]: _, ...duties } = state.duties
  return { ...state, duties }
}

// ── the probe sender (6a.2, 6830) ──────────────────────────────────────

interface ProbeIssue { label: string, baseSeq: Dec, seq: Dec, outbound: OutboundDraft[] }

async function prepareProbe (ctx: PrepareCtx, label: string): Promise<ProbeIssue | null> {
  const st = ctx.snapshot
  const at = liveHead(st, label)
  if (!at || !probeOwed(st, at.tuple)) return null
  const t = at.tuple
  const seq = inc(t.probeOut.seq)
  if (BigInt(seq) > ADMISSION_BOUND) return null                                  // 6680, the scope suspends
  const shared = await pairShared(ctx, t)
  if (!shared) return null
  const S = ctx.crypto.subtle
  const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
  // the own pair anchors of the tuple's candidates, by the openings (trust/openings.ts), never the fresh
  // tuple's; of those, the ones still held: a candidate that left with its relationship is history and is named
  // to nobody
  const held = new Set(Object.values(st.relationships).flatMap((r) => r.tuples.map((x) => x.ownPairLabel)))
  const priors: string[] = []
  for (const l of candidatesOf(st, t)) if (held.has(l) && l !== t.ownPairLabel) priors.push((await ctx.keys.anchorOf(l)).anchor)
  const k = await probeKeyOf(shared, own, t.counterpartAnchor, S)
  const chunks = await buildProbeChunks(k, seq, priors.filter((a) => a !== own), () => ctx.entropy.bytes('pad', 32), S)
  // one probe = one thread (Delivery §4.4)
  const threadId = ctx.entropy.id('thread.id')
  const contactId = entryOf(st, at.rel)?.id ?? at.rel.contactId
  const outbound: OutboundDraft[] = []
  for (const c of chunks) outbound.push(await chunkDocument(ctx, CONTINUITY_PROBE_TYPE, own, t, contactId, threadId, c as unknown as Json))
  return { label, baseSeq: t.probeOut.seq, seq, outbound }
}

// ── the duty (6830–6850) ───────────────────────────────────────────────

function continuityDuty (): DutyHandler<ProbeIssue | null> {
  return {
    v: 1,
    // nothing is prepared for a mapping duty of the earlier rule: no key is asked for one and no entropy drawn
    prepare: (ctx, duty) => ((duty as ContinuityDuty).step === 'probe' ? prepareProbe(ctx, (duty as ContinuityDuty).tuple) : Promise.resolve(null)),
    apply (state, duty, ctx, when): Applied | Refusal | 'not-due' {
      const d = duty as ContinuityDuty
      const at = liveHead(state, d.tuple)
      if (!at) return { state: state as HolderState }                              // per-tuple duties die with the tuple (6250)
      const t = at.tuple
      const p = ctx.prepared.value
      const attempt = d.attempt ?? 0
      // the standing duty stays, due again after the backoff (6830, 6840)
      // sent now (`sent`), or only rescheduled from the last send
      const again = (n: number, sent = true): ContinuityDuty => {
        const { dueAt: _, ...rest } = d
        const lastAt = sent ? when : (d.lastAt ?? when)
        const next: ContinuityDuty = { ...rest, relId: at.rel.id, attempt: n, lastAt }
        return { ...next, dueAt: Math.max(when, nextAt(next, ctx.backoff)) }
      }
      if (d.step === 'probe') {
        if (!probeOwed(state, t)) return { state: state as HolderState }
        const q = p as ProbeIssue | null
        if (q === null) return { ok: false, code: BigInt(t.probeOut.seq) >= ADMISSION_BOUND ? 'scope-exhausted' : 'no-own-channel' }
        if (t.probeOut.seq !== q.baseSeq) return 'not-due'
        // 6680: the sequence and the outbox in one commit, before the send;
        // every send is a fresh probe (6710), never the outbox's reproduction
        const inflight: Tuple['probeOut']['inflight'] = {}
        for (const [s, f] of Object.entries(t.probeOut.inflight)) if (f.digests.some((x) => Object.hasOwn(state.outbox, x))) inflight[s] = f
        inflight[q.seq] = { digests: q.outbound.map((o) => o.digest), acked: [] }
        return {
          state: withTuple(state, d.tuple, (x) => ({ ...x, probeOut: { ...x.probeOut, seq: q.seq, inflight } })),
          outbound: q.outbound, duties: [again(attempt + 1)],
        }
      }
      // a mapping duty left from the earlier rule ends here: the mapping 0.1 is neither issued nor sent again
      return { state: state as HolderState }
    },
  }
}

// ── acks and failures ──────────────────────────────────────────────────

/** A probe's chunks all acked: the probe completed and the duty ends (6830). */
const probeAck: AckHandler = (state, ref) => {
  const at = tupleByRkid(state, state.outbox[ref].recipient.rkid)
  if (!at) return { state: state as HolderState }
  const o = at.tuple.probeOut
  const hit = Object.entries(o.inflight).find(([, f]) => f.digests.includes(ref))
  if (!hit) return { state: state as HolderState }
  const [seq, f] = hit
  const acked = f.acked.includes(ref) ? f.acked : [...f.acked, ref]
  // a probe sent before the one that goes out once more completes nothing: its acknowledgement is recorded
  const from = probeFrom(state, at.tuple.ownPairLabel)
  const done = f.digests.every((x) => acked.includes(x)) && (from === null || BigInt(seq) >= from)
  const next = withTuple(state, at.tuple.ownPairLabel, (t) => ({
    ...t, probeOut: done ? { ...t.probeOut, inflight: {}, done: true } : { ...t.probeOut, inflight: { ...t.probeOut.inflight, [seq]: { ...f, acked } } },
  }))
  return { state: done ? dropDuty(next, probeDutyId(at.tuple.ownPairLabel)) : next }
}

/** A failed probe chunk: the fresh probe is due at once (6710, 6830). */
const probeFailed: FailureHandler = (state, ref, when, { backoff }) => {
  const at = tupleByRkid(state, state.outbox[ref].recipient.rkid)
  if (!at || !liveHead(state, at.tuple.ownPairLabel) || !probeOwed(state, at.tuple)) return { state: state as HolderState }
  // only the current probe's failure counts; a superseded one's touches nothing
  if (!(at.tuple.probeOut.inflight[at.tuple.probeOut.seq]?.digests ?? []).includes(ref)) return { state: state as HolderState }
  const label = at.tuple.ownPairLabel
  return { state: dueOnFailure(state as HolderState, { kind: 'continuity', v: 1, id: probeDutyId(label), relId: at.rel.id, tuple: label, step: 'probe' }, when, backoff) }
}

// ── reception: continuity-probe/0.1 (6a.2) ─────────────────────────────

type ProbePlan =
  | { kind: 'repeat' }
  | { kind: 'hold', label: string, assembly: NonNullable<Tuple['probeIn']['assembly']> }
  | { kind: 'discard', label: string, probe: Dec, reason: 'resource-limit' | 'rejected', ref: string }
  | { kind: 'complete', label: string, probe: Dec, blinded: string[], recognition?: RegisterPrep }

const maxDec = (a: Dec, b: Dec): Dec => (BigInt(a) >= BigInt(b) ? a : b)

function probeTask (bound: bigint, limit: number): TaskHandler<ProbeChunk, ProbePlan> {
  return {
    proof: 'absent',
    // stage 7: the closed chunk schema, exactly 256 entries (6670)
    decode: (payload) => (probeChunkOk(payload) ? payload as ProbeChunk : refuse('malformed', 'RLTP-TRU-6670')),
    // the proof alone, for a chunk refused because its tuple no longer leads: the MAC of 6670 under the probe key
    // of the arrival tuple, of a probe above everything that tuple completed, closed or took as a sign of life
    async evidence (ctx, doc, arrival) {
      if ((doc.ceremony as { enactment?: unknown } | undefined)?.enactment !== undefined) return null
      const at = tupleByRkid(ctx.snapshot, arrival.rkid)
      if (!at) return null
      const t = at.tuple, probe = BigInt(doc.payload.body.probe)
      if (probe <= BigInt(t.probeIn.hwm) || probe <= BigInt(t.probeIn.lowerBound)) return null
      const shared = await pairShared(ctx, t)
      if (!shared) return null
      const S = ctx.crypto.subtle
      const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
      const k = await probeKeyOf(shared, t.counterpartAnchor, own, S)
      return (await probeChunkMacOk(k, doc.payload, S)) ? { probe: doc.payload.body.probe } : null
    },
    async prepare (ctx, doc, arrival) {
      if ((doc.ceremony as { enactment?: unknown } | undefined)?.enactment !== undefined) return refuse('validation-failed')
      const st = ctx.snapshot
      const at = arrivalTuple(st, arrival.rkid)
      if (!at) return refuse('validation-failed', 'RLTP-TRU-6240')
      const t = at.tuple
      const body = doc.payload.body
      const probe = BigInt(body.probe)
      if (probe <= BigInt(t.probeIn.hwm)) return refuse('validation-failed', 'RLTP-TRU-6700')
      if (probe <= BigInt(t.probeIn.lowerBound)) return refuse('validation-failed', 'RLTP-TRU-5366')
      if (t.probeIn.assembly && probe < BigInt(t.probeIn.assembly.salt)) return refuse('validation-failed', 'RLTP-TRU-5340')
      const shared = await pairShared(ctx, t)
      if (!shared) return refuse('validation-failed', 'RLTP-TRU-6670')
      const S = ctx.crypto.subtle
      const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
      // k_p of the sender's direction (6720)
      const k = await probeKeyOf(shared, t.counterpartAnchor, own, S)
      if (!(await probeChunkMacOk(k, doc.payload, S))) return refuse('validation-failed', 'RLTP-TRU-6670')
      const label = t.ownPairLabel
      const step = assemblyStep(t.probeIn.assembly, body.probe, body as unknown as { seq: Dec, last: boolean } & Record<string, Json>, doc.threadId, arrival.digest, limit)
      if (step.kind === 'limit') return { kind: 'discard', label, probe: body.probe, reason: 'resource-limit', ref: 'RLTP-TRU-5365' }
      if (step.kind === 'repeat') return { kind: 'repeat' }
      if (step.kind === 'reject') return { kind: 'discard', label, probe: body.probe, reason: 'rejected', ref: step.ref }
      if (step.kind === 'hold') return { kind: 'hold', label, assembly: step.assembly }
      const union = assembledBodies(step.chunks, step.last).flatMap((b) => b.blinded as string[])
      if (union.length !== Number(step.last) * PROBE_CHUNK || !strictlyAscending(union)) return { kind: 'discard', label, probe: body.probe, reason: 'rejected', ref: 'RLTP-TRU-6760' }
      // a holder that keeps the recognition register: the probe is kept as it completed (apply), and what it hits
      // is the rule's to say over the register. Here, with the keys: the held tuples the probe names, the event
      // `probe`, and the mapping 0.2 for every hit the register takes on by it
      const rec = recognitionOf(st)
      if (rec !== null) {
        const anchors = { ...rec.anchors, ...(await missingAnchors(ctx, rec)) }
        // (the secret of this tuple was agreed above for the chunk's MAC: its names can be read)
        const event = { kind: 'probe' as const, on: label, names: (await namesOn(ctx, st, rec, anchors, label, union)) ?? [] }
        const issued = await issuedFor(ctx, st, anchors, plan(rec.register, event, arrival.when, termsFor(st, anchors)), arrival.when, { [label]: union })
        return { kind: 'complete', label, probe: body.probe, blinded: union, recognition: { anchors, event, issued } }
      }
      // while the start is pending the probe is kept as it completed and nothing follows from it: the start reads
      // it (trust/recognition-begin.ts). No candidate is matched, no key of one is asked for
      return { kind: 'complete', label, probe: body.probe, blinded: union }
    },
    apply (state, prepared, _doc, arrival): Applied | TaskDiscarded {
      const p = prepared.value
      if (p.kind === 'repeat') return { state: state as HolderState }
      if (p.kind === 'hold') return { state: withTuple(state, p.label, (t) => ({ ...t, probeIn: { ...t.probeIn, assembly: p.assembly } })) }
      if (p.kind === 'discard') {
        // 5365, 5366: the assembly dropped, its probe the lower bound; the completed one stays
        return { discarded: true, reason: p.reason, ref: p.ref, state: withTuple(state, p.label, (t) => ({ ...t, probeIn: { ...t.probeIn, assembly: null, lowerBound: maxDec(t.probeIn.lowerBound, p.probe) } })) }
      }
      // 6690: the highest completed probe, in the completing chunk's commit, and kept as it arrived:
      // what it blinds is looked up today against the candidates of this moment and never again
      const next = withTuple(state, p.label, (t) => ({ ...t, probeIn: { ...t.probeIn, hwm: p.probe, assembly: null, kept: { probe: p.probe, blinded: p.blinded, at: arrival.when } } }))
      // with the register: the names of the probe that is kept from this commit on, and what it hits, in this commit
      if (p.recognition !== undefined) {
        const out = written(next, p.recognition, arrival.when, bound)
        if (out === null) throw new Error('recognition: the register did not take a completed probe')
        return out
      }
      return { state: next }
    },
  }
}

// ── continuity-mapping/0.1 ─────────────────────────────────────────────

/** The mapping of the earlier rule: no holder takes it, to each it is an unknown type, no ack. It stays in the
 *  task register so that one a holder completed under that rule is refused as a fresh one is, and not answered
 *  from the cache (receive.ts, `applies`). */
const retiredMapping: TaskHandler<Json, null> = {
  proof: 'absent',
  applies: () => false,
  decode: () => refuse('malformed'),
  prepare: () => Promise.resolve(refuse('validation-failed')),
  apply: (state) => ({ state: state as HolderState }),
}

// ── what is kept, and until when ───────────────────────────────────────

/** A kept probe leaves once `when` lies after the time it completed plus
 *  KEPT_PROBE_MS; the highest completed sequence (`hwm`) stays. */
export function retainKept (state: Readonly<HolderState>, when: Millis, room?: Room): HolderState {
  // while the start is pending every kept probe stays: the start reads them
  if (phaseOf(state) === 'pending') return state as HolderState
  const over: Array<[string, Relationship]> = []
  for (const rel of Object.values(state.relationships)) for (const t of rel.tuples) if (t.probeIn.kept !== null && t.probeIn.kept.at + KEPT_PROBE_MS < when) over.push([t.ownPairLabel, rel])
  // one copy of the relationships however many let a probe go (a first tick after a long pause lets many)
  const rows = new Map<string, Relationship>()
  // a holder that keeps the recognition register forgets what a probe named with the probe, in the same state and,
  // where a tick is cut, in the same commit: a register that names what no probe says is broken
  let next = state as HolderState
  for (const [label, held] of over.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const piece = expiry('probe', label, held.contactId)
    if (room && !room.begin(piece)) continue
    const rel = rows.get(held.id) ?? held
    const row = { ...rel, tuples: rel.tuples.map((t) => (t.ownPairLabel === label ? { ...t, probeIn: { ...t.probeIn, kept: null } } : t)) }
    const forgot = withForgotten(next, [label], when)
    if (room && !room.take(piece, [[['relationships', rel.id], rel, row], ...room.changed(next, forgot)])) continue
    rows.set(rel.id, row)
    next = forgot
  }
  return rows.size ? { ...next, relationships: { ...state.relationships, ...Object.fromEntries(rows) } } : state as HolderState
}

/** When retainKept lets a probe go (the timer contract). */
export function keptDeadlines (state: Readonly<HolderState>): Millis[] {
  if (phaseOf(state) === 'pending') return []
  const out: Millis[] = []
  for (const rel of Object.values(state.relationships)) for (const t of rel.tuples) if (t.probeIn.kept !== null) out.push(t.probeIn.kept.at + KEPT_PROBE_MS + 1)
  return out
}

// ── the module's parts ─────────────────────────────────────────────────

/** What trustModule registers for continuity. */
export function continuityParts (bound: bigint, limit: number): Pick<HolderModule, 'tasks' | 'duties' | 'acks' | 'failures' | 'ownRetries' | 'keepKeys' | 'retain' | 'deadlines' | 'accepted' | 'alive' | 'heedsAlive' | 'released' | 'opening' | 'withholds'> {
  return {
    // a holder whose start is pending: what the earlier rule left is ended, and the start is tried, before every
    // resume (trust/recognition-begin.ts)
    opening: recognitionOpening,
    // no document of the earlier rule's mapping is handed over, whatever engine reads the state and whether it
    // has settled it yet (a permission given before holds no longer)
    withholds: (_state, item) => item.type === CONTINUITY_MAPPING_TYPE,
    // a holder with the register: a tuple whose address key the tick let go is gone for the register too
    released: withReleased,
    // a holder with the register: every document taken on a tuple is a sign of life of its counterpart
    // (a type without a mark of its own counts where its handler took something new: one that takes the same
    // document again and changes nothing is no sign of life a second time)
    accepted: (state, doc, arrival, took) => { const mark = lifeMark(doc); return mark === undefined && !took ? state as HolderState : withLife(state, arrival.rkid, mark, arrival.when) },
    heedsAlive: (state) => recognitionOf(state) !== null,
    // and a document refused because its tuple no longer leads, which its handler proved the counterpart's
    alive: withAlive,
    // the kept probes, then (a holder with the register) the hand-overs whose document the outbox let go, and the
    // duty where a mapping is to be handed over and none stands (a state the version before wrote)
    // Only the probes are cut (tick-room.ts): what a document that left here ends goes with it, for the register names
    // no document the outbox does not hold. A tick that left something does not set that duty: with a probe that
    // stands only for want of room the register can have a mapping to hand over that it has not once the probe is
    // gone, and a duty set is ended by its handler alone. What writes the register sets the duty itself
    // A hand-over that ends follows from the document (`count`), and with it the duty that its write sets: no commit
    // writes the register and leaves a mapping to hand over without one (invariants.ts). Where no hand-over ends a
    // duty that is missing was missing before, whatever else goes: the hook says nothing of it, so it is a piece of
    // its own (`retain:trust`)
    retain: (state, when, room) => {
      const kept = retainKept(state, when, room), ended = withFlightsEnded(kept, when)
      room?.count(room.changed(kept, ended))
      return room?.left ? ended : withDuty(ended, when)
    },
    deadlines: keptDeadlines,
    ownRetries: [CONTINUITY_PROBE_TYPE],
    keepKeys: continuityKeys,
    tasks: { [CONTINUITY_PROBE_TYPE]: probeTask(bound, limit), [CONTINUITY_MAPPING_TYPE]: retiredMapping, [CONTINUITY_MAPPING_2_TYPE]: mapping2Task(bound) },
    duties: { continuity: continuityDuty(), [RECOGNITION_DUTY]: recognitionDuty(bound) },
    acks: { [CONTINUITY_PROBE_TYPE]: probeAck, [CONTINUITY_MAPPING_2_TYPE]: mapping2Ack(bound) },
    failures: { [CONTINUITY_PROBE_TYPE]: probeFailed, [CONTINUITY_MAPPING_2_TYPE]: mapping2Failed },
  }
}

/**
 * The testing module (./testing): its non-human command continuity.newTuple
 * opens a fresh tuple the way the encounter will (PR 7), with the rkid
 * the KeyProvider derives for its label.
 */
export const continuityTestModule: HolderModule = Object.freeze({
  name: 'continuity-test',
  commands: Object.freeze({
    [NEW_TUPLE]: {
      human: false,
      async prepare (ctx: PrepareCtx, input: NewTupleInput) {
        // Identity §6.1: the label digests the 32 nonce bytes
        if (input.nonce !== undefined) {
          const n = fromB64u(input.nonce)
          if (n.length !== 32 || 'pair/' + await digestBytes(n, ctx.crypto.subtle) !== input.ownPairLabel) throw new TypeError(`${NEW_TUPLE}: the label is not pair/<multihash(nonce)> of a 32-byte nonce`)
        }
        return (await ctx.keys.anchorOf(input.ownPairLabel)).keyAgreement
      },
      apply: (state: Readonly<HolderState>, prepared: { value: string }, input: NewTupleInput, when: Millis) => openTuple(state, input, prepared.value, when),
    } satisfies CommandDef<NewTupleInput, string>,
  }),
})
