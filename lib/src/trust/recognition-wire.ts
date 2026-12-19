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
// Reading. The held tuples a counterpart's probe names are written into
// the register in the commit that completes the probe (trust/continuity.ts
// probeTask), and a hit the rule admits is taken on there with its mapping
// issued: it names the entry of that probe (6840), never an own anchor in
// clear. A step without keys (a tuple opened, a probe let go) answers what
// the register asks for with null and owes a reading; the duty has the keys
// and reads again.
//
// A mapping, the answer or the one on a hit, is issued and kept, not sent:
// the register holds its bytes and names the pair as due, and handing it
// over comes with the next step. Until then a holder with the register
// recognises a counterpart that sends it a mapping.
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
import type { Applied, DutyHandler, EventDraft, IdentityRename, PrepareCtx, TaskHandler } from '../engine.js'
import { tupleByRkid } from '../receive.js'
import type { TaskRefusal } from '../receive.js'
import type { Duty, HolderState, Millis, RecognitionState, Relationship, Tuple } from '../state.js'
import { TASK_NAMESPACE } from '../task-uri.js'
import { checkMapping, hitEntry, issueMapping, keptNames, mapping2FormOk } from '../continuity-mapping.js'
import type { CheckTuple, Mapping2 } from '../continuity-mapping.js'
import { checkInputOf, commit, plan } from './pair-register.js'
import type { Issued, Register, RegisterEvent, Terms, Want } from './pair-register.js'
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

/** What a preparation with keys hands its commit: the own anchors it found missing, the event of the register
 *  and the mappings issued for it (one per want of `plan` on the state it read). */
export interface RegisterPrep { anchors: Record<string, string>, event: RegisterEvent, issued: Issued[] }
type MappingPrep = RegisterPrep

/**
 * The mappings the register asks for (`plan`), issued with the keys (6840, 6880): an answer names its tuple in
 * clear (`prior`); a mapping on a hit names the entry of the counterpart's kept probe on the tuple it travels on
 * (`entry`, hitEntry), and where that probe does not carry the entry, or a key of the pair is not there, the
 * want is answered with null: the register leaves the hit for the next reading. `blinded` gives the values of a
 * probe that is not the tuple's kept one yet (the probe completing in this very preparation).
 */
export async function issuedFor (ctx: PrepareCtx, st: Readonly<HolderState>, anchors: Readonly<Record<string, string>>, wants: readonly Want[], when: Millis, blinded: Readonly<Record<string, readonly string[]>> = {}): Promise<Issued[]> {
  const held = tuplesByLabel(st), S = ctx.crypto.subtle
  const secrets = new Map<string, Uint8Array | null>()
  const secretOf = async (t: string): Promise<Uint8Array | null> => {
    if (!secrets.has(t)) { const x = held.get(t); secrets.set(t, !x ? null : await pairShared(ctx, x.tuple)) }
    return secrets.get(t)!
  }
  const out: Issued[] = []
  for (const w of wants) {
    const via = held.get(w.via), other = held.get(w.other)
    const shVia = await secretOf(w.via), shOther = await secretOf(w.other)
    const ownVia = anchors[w.via], ownOther = anchors[w.other]
    const ready = via !== undefined && other !== undefined && shVia !== null && shOther !== null && ownVia !== undefined && ownOther !== undefined
    if (w.names === 'prior') {
      if (!ready) throw new Error(`recognition: the answer over ${w.pair} cannot be issued, a key of it is not there`)
      const m = await issueMapping({ type: 'continuity-mapping@2', prior: ownOther, next: ownVia, to: via.tuple.counterpartAnchor, revision: '1', issuedAt: iso(when) }, shOther, shVia, S)
      out.push({ ...w, artifact: jcs(m as unknown as Json) })
      continue
    }
    const probe = Object.hasOwn(blinded, w.via) ? blinded[w.via]! : via?.tuple.probeIn.kept?.blinded
    const entry = ready && probe ? await hitEntry(shVia, { own: ownVia, counterpart: via.tuple.counterpartAnchor }, other.tuple.counterpartAnchor, probe, S) : null
    if (!ready || entry === null) { out.push({ ...w, artifact: null }); continue }
    const m = await issueMapping({ type: 'continuity-mapping@2', entry, next: ownVia, to: via.tuple.counterpartAnchor, revision: '1', issuedAt: iso(when) }, shOther, shVia, S)
    out.push({ ...w, artifact: jcs(m as unknown as Json) })
  }
  return out
}

/** The held tuples the probe on `on` names: those whose counterpart anchor it blinds (keptNames), among the
 *  tuples of the register. Without the key of `on`, none. */
export async function namesOn (ctx: PrepareCtx, st: Readonly<HolderState>, rec: Readonly<RecognitionState>, anchors: Readonly<Record<string, string>>, on: string, blinded: readonly string[]): Promise<string[] | null> {
  const held = tuplesByLabel(st), at = held.get(on), own = anchors[on]
  const shared = at ? await pairShared(ctx, at.tuple) : null
  // without the key of the tuple its probe cannot be read: null, which is not "it names nothing"
  if (!at || !shared || own === undefined) return null
  const others = rec.register.facts.tuples.filter((t) => t !== on && held.has(t)).map((t) => ({ id: t, counterpart: held.get(t)!.tuple.counterpartAnchor }))
  return keptNames(shared, { own, counterpart: at.tuple.counterpartAnchor }, others, blinded, ctx.crypto.subtle)
}

/**
 * The state after an event of the register that a preparation with keys issued for: the anchors, the register,
 * the relationships as it groups them, and the duty where a reading is owed. Null where the register does not
 * acknowledge a mapping (the caller refuses the document). Throws where what was issued is not what the commit
 * takes on: the engine binds a preparation to the state it read, so that is a fault.
 */
export function written (state: Readonly<HolderState>, p: Readonly<RegisterPrep>, when: Millis, bound: bigint): Applied | null {
  const rec = recognitionOf(state)
  if (rec === null) return null
  const anchors = withAnchors(rec, p.anchors)
  const out = commit(rec.register, p.event, when, termsFor(state, anchors), p.issued)
  if (!out.ok) throw new Error('recognition: what the preparation issued is not what the commit takes on, on the state it read')
  if (p.event.kind === 'mapping' && !out.ack) return null
  return projected(withRecognition(state, { register: out.register, anchors }), bound)
}

/**
 * An event of the register at a place without keys (a tuple opened, a kept probe let go): every mapping it asks
 * for names an entry and is answered with null, and where it asked for one a reading is owed (the duty, which
 * has the keys, reads again). An answer in clear cannot be asked for here: only a verified mapping and an
 * upgrade take one on, and both have a preparation.
 */
export function writtenWithoutKeys (state: Readonly<HolderState>, rec: Readonly<RecognitionState>, event: RegisterEvent, when: Millis, terms: Terms): { state: HolderState, register: Register } {
  const wants = plan(rec.register, event, when, terms)
  if (wants.some((w) => w.names !== 'entry')) throw new Error('recognition: an answer in clear was asked for at a place without keys')
  const out = commit(rec.register, event, when, terms, wants.map((w) => ({ ...w, artifact: null })))
  if (!out.ok) throw new Error('recognition: the register did not take its own plan')
  const next = withRecognition(state, { ...rec, register: out.register })
  return { state: wants.length ? readOwed(next) : next, register: out.register }
}

/** The state after the tuple `label`, just opened in it, is entered into the register (`opened`, R1), or the
 *  state as it is where it keeps none. The register names the tuple's candidates, the heads it has now; they
 *  are the labels the tuple was opened with (the active heads of the live relationships), or this throws: two
 *  lists that differ here are a holder whose relationships are not what its register says. The keys of the new
 *  tuple are not there before this commit, so whether a kept probe names it is read afterwards: a reading is
 *  owed (the duty). `before`: the state the tuple was opened on, for the rank of the tuples held then. */
export function withOpened (state: Readonly<HolderState>, before: Readonly<HolderState>, label: string, when: Millis): HolderState {
  const rec = recognitionOf(state)
  if (rec === null) return state as HolderState
  if (rec.register.facts.tuples.includes(label)) throw new Error(`recognition: the register holds the tuple ${label} already`)
  const out = writtenWithoutKeys(state, rec, { kind: 'opened', tuple: label, namedBy: [] }, when, termsFor(before, rec.anchors))
  if (!out.register.facts.tuples.includes(label)) throw new Error(`recognition: the register does not take the tuple ${label} as opened`)
  const tuple = tuplesByLabel(state).get(label)?.tuple
  const named = out.register.facts.candidates[label] ?? []
  if (!tuple || JSON.stringify(tuple.candidates) !== JSON.stringify(named)) throw new Error(`recognition: the tuple ${label} was opened with other candidates than the heads the register has`)
  return readOwed(out.state)
}

/** A kept probe was let go (retainKept): the register forgets what it named, in the same state. */
export function withForgotten (state: Readonly<HolderState>, labels: readonly string[], when: Millis): HolderState {
  let next = state as HolderState
  for (const on of [...labels].sort(cmp)) {
    const rec = recognitionOf(next)
    if (rec === null || !Object.hasOwn(rec.register.facts.probes, on)) continue
    next = writtenWithoutKeys(next, rec, { kind: 'forgotten', on }, when, termsFor(next, rec.anchors)).state
  }
  return next
}

// ── the duty: a reading the holder owes ────────────────────────────────

/** The one duty of a holder with the register (trust-protocol#271). A kind the codec does not know and keeps as
 *  it finds it; only its handler ends it. `read`: the kept probes are to be read again with the keys. */
export const RECOGNITION_DUTY = 'recognition'
type RecognitionDuty = Duty & { kind: 'recognition', read?: true }
const dutyOfState = (state: Readonly<HolderState>): RecognitionDuty | undefined =>
  (Object.hasOwn(state.duties, RECOGNITION_DUTY) ? state.duties[RECOGNITION_DUTY] as RecognitionDuty : undefined)

/** The state with a reading owed, due at once: written by every place that leaves a hit unissued or opens a
 *  tuple a kept probe may name. An owed reading is never taken back here; the handler ends it. */
export function readOwed (state: Readonly<HolderState>): HolderState {
  if (recognitionOf(state) === null) return state as HolderState
  const cur = dutyOfState(state)
  if (cur?.read === true && cur.dueAt === undefined) return state as HolderState
  const { dueAt: _, ...rest } = (cur ?? { kind: RECOGNITION_DUTY, v: 1, id: RECOGNITION_DUTY }) as RecognitionDuty & { dueAt?: Millis }
  return { ...state, duties: { ...state.duties, [RECOGNITION_DUTY]: { ...rest, read: true } as unknown as Duty } }
}

/** What the duty's preparation read and issued: the kept probes by tuple with the sequence each had. */
interface ReadPrep extends RegisterPrep { probes: Record<string, string> }

/**
 * The duty's handler. Its run reads the kept probes again: the names of every probe kept on a tuple whose keys
 * are there, from its bytes, then `read` on the register and the mappings it asks for. The commit takes the
 * package only on a state whose kept probes are the ones the preparation read (their sequences): an earlier
 * duty of the same resume may have changed the state, and then nothing is written and the reading is owed
 * again at once. It answers Applied in every case, with the duty again where work is left: `not-due` would
 * leave a due duty standing without a timer.
 */
export function recognitionDuty (bound: bigint): DutyHandler<ReadPrep | null> {
  const keptOf = (st: Readonly<HolderState>, rec: Readonly<RecognitionState>): Record<string, string> => {
    const out: Record<string, string> = {}
    // every probe kept on a tuple whose keys the register counts as there: also one the register holds no names
    // for yet (kept by a version that did not name probes)
    for (const [label, x] of tuplesByLabel(st)) if (x.tuple.probeIn.kept !== null && rec.register.facts.tuples.includes(label) && !rec.register.facts.gone.includes(label)) out[label] = x.tuple.probeIn.kept.probe
    return out
  }
  return {
    v: 1,
    async prepare (ctx, duty) {
      const st = ctx.snapshot, rec = recognitionOf(st)
      if (rec === null || (duty as RecognitionDuty).read !== true) return null
      const anchors = withAnchors(rec, await missingAnchors(ctx, rec))
      const held = tuplesByLabel(st), probes = keptOf(st, rec)
      const names: Record<string, string[]> = {}
      for (const on of Object.keys(probes).sort(cmp)) {
        const listed = await namesOn(ctx, st, rec, anchors, on, held.get(on)!.tuple.probeIn.kept!.blinded)
        if (listed !== null) names[on] = listed
      }
      const event: RegisterEvent = { kind: 'read', names }
      const issued = await issuedFor(ctx, st, anchors, plan(rec.register, event, ctx.when, termsFor(st, anchors)), ctx.when)
      return { anchors, event, issued, probes }
    },
    apply (state, duty, ctx, when) {
      const rec = recognitionOf(state), p = ctx.prepared.value
      // a holder without the register, or a duty with nothing owed: it ends
      if (rec === null || (duty as RecognitionDuty).read !== true) return { state: state as HolderState }
      const again = (): Applied => ({ state: state as HolderState, duties: [{ kind: RECOGNITION_DUTY, v: 1, id: RECOGNITION_DUTY, read: true } as unknown as Duty] })
      if (p === null || jcs(keptOf(state, rec)) !== jcs(p.probes)) return again()
      const anchors = withAnchors(rec, p.anchors)
      const terms = termsFor(state, anchors)
      const wants = plan(rec.register, p.event, when, terms)
      const key = (w: Want): string => jcs([w.pair, w.via, w.other, w.names])
      if (jcs(wants.map(key).sort()) !== jcs(p.issued.map(key).sort())) return again()
      const out = written(state, p, when, bound)
      return out ?? again()
    },
  }
}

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
      const issued = await issuedFor(ctx, st, anchors, plan(rec.register, event, arrival.when, termsFor(st, anchors)), arrival.when)
      return { anchors, event, issued }
    },
    apply (state, prepared, _doc, arrival) {
      // the register decides once more against what it holds now (6280): a lower revision, another body under
      // the held one, a pair it cannot verify over. Refused like every other, nothing written
      return written(state, prepared.value, arrival.when, bound) ?? refuse('validation-failed', 'RLTP-TRU-6945')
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
