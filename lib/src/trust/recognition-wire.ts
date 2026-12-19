// The continuity mapping 0.2 on a holder that keeps the recognition
// register (trust-protocol#271, step 4b-3a-3a): its reception, and the
// register projected onto the holder's relationships.
//
// A holder with the register takes `continuity-mapping/0.2` (one without
// answers unknown-type as for any type it does not know). The mapping is
// checked by `checkMapping` (continuity-mapping.ts, steps 1 to 6 of 6940)
// against what the register holds; every refusal is the one refusal of
// 6945, with no acknowledgement. A mapping that verifies is one event of
// the register (`mapping`), and the commit that writes it also writes, in
// this order: the own anchors the preparation found missing, the own
// mapping the register takes on in answer, and the relationships as the
// register now groups the tuples (`projected`). There is no state
// "verified, not united" (2230).
//
// The answer is issued and kept, not sent: the register holds its bytes
// and names the pair as due, and the duty that hands it over comes with
// the next step, as do the names of kept probes. Until then a holder
// with the register recognises a counterpart that sends it a mapping, and
// does not answer.
//
// Projection. The register is the truth about which tuples are one
// relationship and which leads; the relationships are its projection.
// While two relationships hold tuples of one group they are united
// (trust/unite.ts), the one opened earlier staying (its `provenance.at`,
// then its id: an order no union changes, so the id that stays does not
// depend on the order mappings arrived in); then the tuple the rule names
// leads (`lead`). A tuple that comes to lead without a completed probe of
// its own owes one, in the same commit. Which contact id survives a union
// of relationships whose entries hold no position can still depend on the
// order of arrival; every id ever given keeps resolving (2090).
//
// Rank (R9, R13): the order of the tuples' record anchors, the record
// anchor of a tuple the smaller of its two pair anchors as `did:key`
// strings. The own anchor of a tuple is not in the state until a step with
// its keys writes it; every preparation here completes the anchors of all
// tuples of the register first, and a rank asked for a tuple without one
// throws.
import { iso, jcs } from '../core.js'
import type { Json } from '../core.js'
import type { Applied, EventDraft, IdentityRename, PrepareCtx, TaskHandler } from '../engine.js'
import { tupleByRkid } from '../receive.js'
import type { TaskRefusal } from '../receive.js'
import type { Duty, HolderState, RecognitionState, Relationship, Tuple } from '../state.js'
import { TASK_NAMESPACE } from '../task-uri.js'
import { checkMapping, issueMapping, mapping2FormOk } from '../continuity-mapping.js'
import type { CheckTuple, Mapping2 } from '../continuity-mapping.js'
import { checkInputOf, commit, plan } from './pair-register.js'
import type { Issued, RegisterEvent, Terms } from './pair-register.js'
import { groups, heads } from './recognition.js'
import { RECOGNITION_GAP, RECOGNITION_RETENTION, recognitionOf, withRecognition } from './recognition-holder.js'
import { probeDutyOf } from './continuity.js'
import { pairShared } from './star.js'
import { lead, unite } from './unite.js'

export const CONTINUITY_MAPPING_2_TYPE = TASK_NAMESPACE + 'continuity-mapping/0.2'

const refuse = (reason: TaskRefusal['reason'], ref?: string): TaskRefusal => ({ ok: false, reason, ...(ref ? { ref } : {}) })
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Every tuple the holder holds, by its own pair label. */
function tuplesByLabel (state: Readonly<HolderState>): Map<string, { rel: Relationship, tuple: Tuple }> {
  const out = new Map<string, { rel: Relationship, tuple: Tuple }>()
  for (const id of Object.keys(state.relationships).sort()) for (const tuple of state.relationships[id]!.tuples) out.set(tuple.ownPairLabel, { rel: state.relationships[id]!, tuple })
  return out
}

/** The terms the holder gives the register on this state, with these own anchors: the rank by record anchor. */
export function termsFor (state: Readonly<HolderState>, anchors: Readonly<Record<string, string>>): Terms {
  const held = tuplesByLabel(state)
  const record = (t: string): string => {
    const own = Object.hasOwn(anchors, t) ? anchors[t] : undefined, at = held.get(t)
    if (own === undefined || !at) throw new Error(`recognition: the rank of ${t} was asked, and its own anchor is not held`)
    return own < at.tuple.counterpartAnchor ? own : at.tuple.counterpartAnchor
  }
  return { above: (x, y) => record(x) > record(y), retention: RECOGNITION_RETENTION, gap: RECOGNITION_GAP }
}

/** The own anchors of the register's tuples that the state does not hold yet, from the keys. */
export async function missingAnchors (ctx: PrepareCtx, rec: Readonly<RecognitionState>): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const t of rec.register.facts.tuples) if (!Object.hasOwn(rec.anchors, t)) out[t] = (await ctx.keys.anchorOf(t)).anchor
  return out
}

/** The anchors with those found: one a tuple has is never another afterwards. */
function withAnchors (rec: Readonly<RecognitionState>, found: Readonly<Record<string, string>>): Record<string, string> {
  const anchors: Record<string, string> = { ...rec.anchors }
  for (const t of Object.keys(found).sort(cmp)) {
    if (!rec.register.facts.tuples.includes(t)) continue
    if (Object.hasOwn(anchors, t)) { if (anchors[t] !== found[t]) throw new Error(`recognition: another own anchor for ${t} than the one held`) } else anchors[t] = found[t]!
  }
  return anchors
}

/**
 * The holder's relationships as its register groups the tuples and names
 * the heads (see the header). Pure; the state given holds the register and
 * every anchor the rank needs. What the unions and head moves announce and
 * owe is collected; the duties they open are in the state returned as
 * well, each later step seeing those of the one before.
 */
export function projected (state: Readonly<HolderState>, bound: bigint): Applied {
  const rec = recognitionOf(state)
  if (rec === null) return { state: state as HolderState }
  const f = rec.register.facts
  const leaders = heads(f, termsFor(state, rec.anchors).above)
  let next = state as HolderState
  const events: EventDraft[] = [], renames: IdentityRename[] = [], opened = new Set<string>()
  const take = (r: { state: HolderState, events: EventDraft[], duties: Duty[], renames: IdentityRename[] }): void => {
    const duties = { ...r.state.duties }
    for (const d of r.duties) { duties[d.id] = d; opened.add(d.id) }
    next = { ...r.state, duties }
    events.push(...r.events); renames.push(...r.renames)
  }
  const earlier = (a: Relationship, b: Relationship): number => (a.provenance.at - b.provenance.at) || cmp(a.id, b.id)
  for (const g of groups(f)) {
    const head = leaders.find((h) => g.includes(h))
    if (head === undefined) throw new Error('recognition: a group of the register has no head')
    for (;;) {
      const owners = [...new Set(g.map((t) => tuplesByLabel(next).get(t)?.rel.id))]
      if (owners.some((id) => id === undefined)) throw new Error('recognition: the register holds a tuple no relationship holds')
      if (owners.length < 2) break
      const [into, from] = owners.map((id) => next.relationships[id!]!).sort(earlier) as [Relationship, Relationship]
      // unite takes the active head of one of the two; where the rule's head is neither, the one that stays leads
      // for the moment and the head moves below
      take(unite(next, into.id, from.id, head === from.activeHead || head === into.activeHead ? head : into.activeHead, bound))
    }
    const rel = tuplesByLabel(next).get(head)!.rel
    if (rel.activeHead !== head) {
      take(lead(next, rel.id, head))
      // the probe of a tuple that leads now and never completed one: its duty ended when it was deactivated
      const t = tuplesByLabel(next).get(head)!.tuple
      if (!t.probeOut.done) take({ state: next, events: [], duties: [probeDutyOf(head, rel.id)], renames: [] })
    }
  }
  return { state: next, events, renames, duties: [...opened].filter((id) => Object.hasOwn(next.duties, id)).map((id) => next.duties[id]!) }
}

/** What the preparation of a mapping hands its commit. */
interface MappingPrep { anchors: Record<string, string>, event: RegisterEvent, issued: Issued[] }

/** The task continuity-mapping/0.2 of a holder with the register (see the header). */
export function mapping2Task (bound: bigint): TaskHandler<Mapping2, MappingPrep> {
  return {
    proof: 'absent',
    // a holder without the register does not take the type: unknown-type, as before this step
    applies: (state) => recognitionOf(state) !== null,
    // the mapping names its tuples itself and may arrive on one that does not lead (6200): the binding to the
    // arrival tuple and its counterpart is the reception's, the check below resolves the pair
    pinned: true,
    decode: (payload) => (mapping2FormOk(payload) ? payload : refuse('malformed', 'RLTP-TRU-6940')),
    async prepare (ctx, doc, arrival) {
      if ((doc.ceremony as { enactment?: unknown } | undefined)?.enactment !== undefined) return refuse('validation-failed')
      const st = ctx.snapshot
      const rec = recognitionOf(st), at = tupleByRkid(st, arrival.rkid)
      if (rec === null || !at) return refuse('validation-failed', 'RLTP-TRU-6945')
      const f = rec.register.facts, label = at.tuple.ownPairLabel
      if (!f.tuples.includes(label)) return refuse('validation-failed', 'RLTP-TRU-6945')
      const anchors = withAnchors(rec, await missingAnchors(ctx, rec))
      const held = tuplesByLabel(st)
      const mine = checkInputOf(rec.register, label)
      const list = [...(f.candidates[label] ?? [])]
      const mutual = f.tuples.filter((t) => (f.candidates[t] ?? []).includes(label))
      const secrets = new Map<string, Uint8Array | null>()
      // (a tuple whose key is a tombstone agrees on nothing: the provider answers retired, the secret is null)
      const secretOf = async (t: string): Promise<Uint8Array | null> => {
        if (!secrets.has(t)) { const x = held.get(t); secrets.set(t, !x ? null : await pairShared(ctx, x.tuple)) }
        return secrets.get(t)!
      }
      const tuples: Record<string, CheckTuple> = {}
      for (const t of new Set([label, ...list, ...mutual, ...mine.takenOver])) {
        const x = held.get(t)
        if (x && Object.hasOwn(anchors, t)) tuples[t] = { own: anchors[t]!, counterpart: x.tuple.counterpartAnchor, shared: await secretOf(t) }
      }
      const res = await checkMapping({ artifact: doc.payload, arrival: label, tuples, list, mutual, takenOver: mine.takenOver, held: mine.held }, ctx.crypto.subtle)
      // every refusal of the check is this one (6945)
      if (!res.ok) return refuse('validation-failed', 'RLTP-TRU-6945')
      const event: RegisterEvent = { kind: 'mapping', other: res.other, arrival: label, revision: res.revision, body: res.body }
      const issued: Issued[] = []
      for (const w of plan(rec.register, event, arrival.when, termsFor(st, anchors))) {
        // the answer to a verified mapping names its tuple in clear (6840). A hit to take on would name an entry
        // of a kept probe, and this step names no probe
        if (w.names !== 'prior') throw new Error('recognition: a mapping on a hit was asked for, and no kept probe is named yet')
        const via = held.get(w.via), other = held.get(w.other)
        const shVia = await secretOf(w.via), shOther = await secretOf(w.other)
        if (!via || !other || !shVia || !shOther) throw new Error(`recognition: the answer over ${w.pair} cannot be issued, a key of it is not there`)
        const m = await issueMapping({
          type: 'continuity-mapping@2', prior: anchors[w.other]!, next: anchors[w.via]!, to: via.tuple.counterpartAnchor, revision: '1', issuedAt: iso(arrival.when),
        }, shOther, shVia, ctx.crypto.subtle)
        issued.push({ ...w, artifact: jcs(m as unknown as Json) })
      }
      return { anchors, event, issued }
    },
    apply (state, prepared, _doc, arrival) {
      const rec = recognitionOf(state)
      if (rec === null) return refuse('validation-failed', 'RLTP-TRU-6945')
      const p = prepared.value
      const anchors = withAnchors(rec, p.anchors)
      const out = commit(rec.register, p.event, arrival.when, termsFor(state, anchors), p.issued)
      if (!out.ok) throw new Error('recognition: what the preparation issued is not what the commit takes on, on the state it read')
      // the register decides once more against what it holds now (6280): a lower revision, another body under
      // the held one, a pair it cannot verify over. Refused like every other, nothing written
      if (!out.ack) return refuse('validation-failed', 'RLTP-TRU-6945')
      return projected(withRecognition(state, { register: out.register, anchors }), bound)
    },
  }
}

/** The address keys a holder with the register keeps beyond its active heads: those of every tuple of the
 *  register whose keys it counts as there. A tuple that no longer leads is still the end of a pair: a mapping
 *  over it is verified with its key and arrives under it. Which of them the rule still needs, and until when,
 *  is trust/recognition-keys.ts, with the step that lets one go. */
export function recognitionKeys (state: Readonly<HolderState>): string[] {
  const rec = recognitionOf(state)
  if (rec === null) return []
  const gone = new Set(rec.register.facts.gone)
  return [...tuplesByLabel(state).values()].filter((x) => !gone.has(x.tuple.ownPairLabel)).map((x) => x.tuple.rkid)
}
