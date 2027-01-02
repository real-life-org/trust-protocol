// The continuity mapping 0.2 on a holder that keeps the recognition
// register (trust-protocol#271): its reception, its hand-over, and the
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
// Handing over. A mapping, the answer or the one on a hit, is issued and
// kept; the register holds its bytes and names the pair as due. The duty
// `recognition` seals every mapping that is due as a document of the type
// 0.2 on the tuple it travels on and writes the hand-over in the same
// commit (`submit`). The verified acknowledgement proves the pair from
// this side (`delivered`); a failure Delivery reports frees the pair
// (`failed`), and so does a document the outbox let go: a hand-over ends
// with its document. Between two hand-overs of one pair lies the gap. The
// duty stands while a reading is owed or a mapping is to be handed over,
// now or at a time it names, and only its handler ends it. A pair whose
// term ran out rests; a sign of life of the counterpart (`withLife`) lets
// it be handed over once more, and so does a new probe that hits.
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
import { digestDoc } from '../crypto.js'
import { seal } from '../delivery.js'
import { candidatesOf, entryOf } from './state.js'
import type { Json } from '../core.js'
import type { AckHandler, Applied, DutyHandler, EventDraft, FailureHandler, IdentityRename, OutboundDraft, PrepareCtx, TaskHandler } from '../engine.js'
import { tupleByRkid } from '../receive.js'
import { ACK_TYPE } from '../ack.js'
import { MESSAGE_TYPE } from '../message.js'
import type { Alive, TaskRefusal } from '../receive.js'
import type { Duty, HolderState, Millis, RecognitionState, Relationship, Tuple } from '../state.js'
import { triasOf } from '../state.js'
import { isKnownDuty } from '../codec.js'
import { TASK_NAMESPACE } from '../task-uri.js'
import { checkMapping, hitEntry, issueMapping, keptNames, mapping2FormOk, NamesMemo } from '../continuity-mapping.js'
import { turn } from '../util-turn.js'
import type { CheckTuple, Mapping2 } from '../continuity-mapping.js'
import { checkInputOf, commit, departed, due, plan } from './pair-register.js'
import type { Issued, Register, RegisterEvent, Terms, Want } from './pair-register.js'
import { candidatesIn, groups, heads, namedBy, outstanding } from './recognition.js'
import { RECOGNITION_GAP, RECOGNITION_RETENTION, recognitionOf, withRecognition } from './recognition-holder.js'
import { keysKept } from './recognition-keys.js'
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
 * owe is collected. The duties they open are in the state returned, each
 * later step seeing those of the one before, and there alone: `opened`
 * names them for a reader, and no caller hands them to the engine again
 * (it adds what an `Applied` names and refuses a duty that stands).
 */
export interface Projected { state: HolderState, events: EventDraft[], renames: IdentityRename[], opened: Duty[] }
export function projected (state: Readonly<HolderState>, bound: bigint, opts: { unites?: boolean } = {}): Projected {
  const rec = recognitionOf(state)
  if (rec === null) return { state: state as HolderState, events: [], renames: [], opened: [] }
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
      // a step that must not unite (an acknowledgement proves a pair, it joins no relationships) fails here,
      // before anything is united, whoever's entries stand behind the two
      if (opts.unites === false) throw new Error('recognition: a step that unites nothing found two relationships of one group')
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
      // (a duty that sends the probe once more stands as it is, and so does one this library does not know)
      const standing = next.duties[probeDutyOf(head, rel.id).id] as (Duty & { from?: string }) | undefined
      if (!t.probeOut.done && (standing === undefined || (isKnownDuty(standing) && standing.from === undefined))) take({ state: next, events: [], duties: [probeDutyOf(head, rel.id)], renames: [] })
    }
  }
  return { state: next, events, renames, opened: [...opened].filter((id) => Object.hasOwn(next.duties, id)).map((id) => next.duties[id]!) }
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
 * A caller that has no next reading (the start) takes a null for what it is: a mapping it could not take on.
 */
/** A mapping the register asks for cannot be issued: a key of its pair is not there (it does not answer, or a
 *  tuple or an anchor of the pair is not held). The caller says what follows. */
export class KeyMissing extends Error {
  constructor (message: string) { super(message); this.name = 'KeyMissing' }
}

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
      if (!ready) throw new KeyMissing(`recognition: the answer over ${w.pair} cannot be issued, a key of it is not there`)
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

/** What the readings of this process found (NamesMemo): a reading owed after a new tuple computes only what is new. */
export const NAMES_READ_BEFORE = new NamesMemo()

/** The held tuples the probe on `on` names: those whose counterpart anchor it blinds (keptNames), among the
 *  tuples of the register. Without the key of `on`, none. */
export async function namesOn (ctx: PrepareCtx, st: Readonly<HolderState>, rec: Readonly<RecognitionState>, anchors: Readonly<Record<string, string>>, on: string, blinded: readonly string[], held: ReturnType<typeof tuplesByLabel> = tuplesByLabel(st), only: readonly string[] | null = null): Promise<string[] | null> {
  // (`held`: the tuples of `st` by label, from a caller that reads many probes on one state and builds them once;
  // `only`: the tuples to read the probe against, where not all of the register)
  const at = held.get(on), own = anchors[on]
  const shared = at ? await pairShared(ctx, at.tuple) : null
  // without the key of the tuple its probe cannot be read: null, which is not "it names nothing"
  if (!at || !shared || own === undefined) return null
  const others = rec.register.facts.tuples.filter((t) => t !== on && held.has(t) && (only === null || only.includes(t))).map((t) => ({ id: t, counterpart: held.get(t)!.tuple.counterpartAnchor }))
  return keptNames(shared, { own, counterpart: at.tuple.counterpartAnchor }, others, blinded, ctx.crypto.subtle, NAMES_READ_BEFORE)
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
  const p2 = projected(withRecognition(state, { register: out.register, anchors }), bound)
  return { state: withDuty(p2.state, when), events: p2.events, renames: p2.renames }
}

/**
 * An event of the register at a place without keys (a tuple opened, a kept probe let go): every mapping it asks
 * for names an entry and is answered with null, and where it asked for one a reading is owed (the duty, which
 * has the keys, reads again). An answer in clear cannot be asked for here: only a verified mapping and an
 * upgrade take one on, and both have a preparation. `effect`: whether the register is another than the one given
 * (`commit` says it).
 */
export function writtenWithoutKeys (state: Readonly<HolderState>, rec: Readonly<RecognitionState>, event: RegisterEvent, when: Millis, terms: Terms): { state: HolderState, register: Register, effect: boolean } {
  const wants = plan(rec.register, event, when, terms)
  if (wants.some((w) => w.names !== 'entry')) throw new Error('recognition: an answer in clear was asked for at a place without keys')
  const out = commit(rec.register, event, when, terms, wants.map((w) => ({ ...w, artifact: null })))
  if (!out.ok) throw new Error('recognition: the register did not take its own plan')
  const next = withRecognition(state, { ...rec, register: out.register })
  // (no tuple is new by it: the names the register holds stand, the reading issues what they ask for)
  return { state: withDuty(wants.length ? readOwed(next, []) : next, when), register: out.register, effect: out.effect }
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
  // two independent sayings of the same: the tuples that led by the holder's openings when this one was opened,
  // and the heads the rule names on the facts the register had before
  const tuple = tuplesByLabel(state).get(label)?.tuple
  const ruled = heads(rec.register.facts, termsFor(before, rec.anchors).above)
  if (!tuple || JSON.stringify(candidatesOf(state, tuple)) !== JSON.stringify(ruled)) throw new Error(`recognition: the tuple ${label} was opened with other candidates than the heads the register has`)
  return readOwed(out.state, [label])
}

/** R15: the state's register without the tuples `left`, the tuples of whole relationships that leave the holder
 *  (pair-register.ts `departed`), and their own anchors; `docs`: the documents the pairs that go had handed over.
 *  The state as it is where it keeps no register or holds none of them. Only the register is written here: the
 *  relationships, the duties and the outbox are the caller's (the departure itself, trust/entries.ts). */
export function withDeparted (state: Readonly<HolderState>, left: readonly string[]): { state: HolderState, docs: string[] } {
  const rec = recognitionOf(state)
  if (rec === null) return { state: state as HolderState, docs: [] }
  const out = departed(rec.register, left)
  if (out.register === rec.register) return { state: state as HolderState, docs: [] }
  const anchors = Object.fromEntries(Object.entries(rec.anchors).filter(([t]) => !left.includes(t)))
  return { state: withRecognition(state, { register: out.register, anchors }), docs: out.docs }
}

/** The departure of the relationships that held the tuples `left`, at a holder that keeps the register: the state
 *  with them gone from it (`withDeparted`), and the documents to end (`close`): of what the pairs that go had
 *  handed over (their mappings 0.2), those the outbox still has under way. A document the transport already took
 *  may still arrive; nothing here waits for it. The duty of the register is not touched: it runs at the time it
 *  had, finds what is left to hand over, and ends where nothing is. The state as it is, and nothing to end, where
 *  it keeps no register. */
export function departedFrom (state: Readonly<HolderState>, left: readonly string[]): { state: HolderState, close: string[] } {
  const out = withDeparted(state, left)
  if (out.state === state) return { state: state as HolderState, close: [] }
  const close = out.docs.filter((d) => {
    const it = Object.hasOwn(state.outbox, d) ? state.outbox[d] : undefined
    // (a record names its mappings 0.2; the codec does not hold that against the outbox, so a stored state could
    // name another document: only a mapping 0.2 is ended here)
    return it !== undefined && it.type === CONTINUITY_MAPPING_2_TYPE && triasOf(it) !== 'delivered' && triasOf(it) !== 'failed'
  })
  return { state: out.state, close }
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

// ── the duty: reading and handing over ─────────────────────────────────

/** The one duty of a holder with the register (trust-protocol#271). A kind the codec does not know and keeps as
 *  it finds it; only its handler ends it. `read`: the kept probes are to be read again with the keys. `for`, beside
 *  `read`: the tuples opened since the names in the register were read; a kept probe the register has names for is
 *  read against these alone, and its other names stand. Without `for` every kept probe is read against every tuple
 *  (so reads a library that does not know `for`: more work, the same names). It stands while a reading is owed or
 *  the register has a mapping to hand over, now or at a time it names (`dueAt`); a reading with `dueAt` waits: a
 *  kept probe could not be read, its key was not given out. */
export const RECOGNITION_DUTY = 'recognition'
type RecognitionDuty = Duty & { kind: 'recognition', read?: true, for?: readonly string[], dueAt?: Millis }
/** What a reading is owed for: the tuples opened since (`for`), or null for everything. */
type Owed = readonly string[] | null
const labelsOf = (xs: Iterable<string>): string[] => [...new Set(xs)].sort(cmp)
/** The reading the duty `d` owes, or undefined where it owes none. A `for` that is no list of names is none. */
const owedOf = (d: RecognitionDuty | undefined): Owed | undefined => {
  if (d?.read !== true) return undefined
  const f: unknown = d.for
  return Array.isArray(f) && f.every((x) => typeof x === 'string') ? labelsOf(f as string[]) : null
}
/** The duty with a reading owed: at once, or waiting until `dueAt`. */
const readDuty = (owed: Owed, dueAt?: Millis): Duty =>
  ({ kind: RECOGNITION_DUTY, v: 1, id: RECOGNITION_DUTY, read: true, ...(owed === null ? {} : { for: [...owed] }), ...(dueAt === undefined ? {} : { dueAt }) }) as unknown as Duty
const dutyOfState = (state: Readonly<HolderState>): RecognitionDuty | undefined =>
  (Object.hasOwn(state.duties, RECOGNITION_DUTY) ? state.duties[RECOGNITION_DUTY] as RecognitionDuty : undefined)
/** A duty of another kind or version stands under the id: it is another library's, and no writer here replaces it. */
const foreignDuty = (state: Readonly<HolderState>): boolean => {
  const d = Object.hasOwn(state.duties, RECOGNITION_DUTY) ? state.duties[RECOGNITION_DUTY]! : undefined
  return d !== undefined && !(d.kind === RECOGNITION_DUTY && d.v === 1)
}

/** The state with a reading owed, due at once: written by every place that leaves a hit unissued or opens a
 *  tuple a kept probe may name. `opened`: the tuples opened by it (none where only a hit was left unissued), or
 *  null for a reading of everything. They join what a reading was owed for before, and a reading of everything
 *  stays one. An owed reading is never taken back here; the handler ends it. */
export function readOwed (state: Readonly<HolderState>, opened: Owed = null): HolderState {
  if (recognitionOf(state) === null || foreignDuty(state)) return state as HolderState
  const cur = dutyOfState(state), was = owedOf(cur)
  const want = readDuty(was === undefined ? (opened === null ? null : labelsOf(opened)) : (was === null || opened === null ? null : labelsOf([...was, ...opened])))
  if (cur !== undefined && jcs(cur as unknown as Json) === jcs(want as unknown as Json)) return state as HolderState
  return { ...state, duties: { ...state.duties, [RECOGNITION_DUTY]: want } }
}

/**
 * When the register next has a mapping to hand over, as far as the state says: `when` for now, a later time, or
 * null. A pair the rule owes and that does not rest, with no document of it under way: at once if it was never
 * handed over, else one gap after the last time; and a later attempt a sign of life noted, at its time. A pair
 * whose term ran out since the register was last written still counts here: the handler lets the clock act
 * (`time`) and finds nothing to send, once.
 */
export function nextHandOver (state: Readonly<HolderState>, when: Millis): Millis | null {
  const rec = recognitionOf(state)
  if (rec === null) return null
  const { facts: f, rest, pairs } = rec.register
  let at: Millis | null = null
  const sooner = (t: Millis): void => { const x = Math.max(when, t); at = at === null ? x : Math.min(at, x) }
  for (const p of outstanding(f, f.tuples, rest)) {
    const r = Object.hasOwn(pairs, p) ? pairs[p] : undefined
    if (!r || r.out.flight !== null) continue
    sooner(r.out.tried === null ? when : r.out.tried + RECOGNITION_GAP)
  }
  for (const r of Object.values(pairs)) if (r.wakeAt !== null) sooner(r.wakeAt)
  return at
}

/** The duty the state asks for at `when`, or null: a reading owed (kept, with what it is owed for), or a
 *  hand-over now or later. `wait`: the time an owed reading waits for; it runs earlier with a hand-over that is
 *  due before. */
function dutyFor (state: Readonly<HolderState>, when: Millis, read: Owed | undefined, wait?: Millis): Duty | null {
  const at = nextHandOver(state, when)
  if (read !== undefined) return wait === undefined || (at !== null && at <= when) ? readDuty(read) : readDuty(read, at === null ? wait : Math.min(wait, at))
  if (at === null) return null
  return { kind: RECOGNITION_DUTY, v: 1, id: RECOGNITION_DUTY, ...(at > when ? { dueAt: at } : {}) } as unknown as Duty
}

/** The state with the duty it asks for after a write of the register. A duty that stands is never removed here
 *  (only its handler ends it): where nothing is left to do it runs once more and ends. */
export function withDuty (state: Readonly<HolderState>, when: Millis): HolderState {
  if (recognitionOf(state) === null || foreignDuty(state)) return state as HolderState
  const cur = dutyOfState(state)
  const want = dutyFor(state, when, owedOf(cur), cur?.read === true ? cur.dueAt : undefined)
  if (want === null || (cur !== undefined && jcs(cur as unknown as Json) === jcs(want as unknown as Json))) return state as HolderState
  return { ...state, duties: { ...state.duties, [RECOGNITION_DUTY]: want } }
}

/** A mapping prepared for its hand-over: the pair, the bytes it carries, and the sealed document on the tuple
 *  the mapping travels on. */
interface Send { pair: string, artifact: string, outbound: OutboundDraft }
/** What the duty's preparation read, issued and sealed, against the kept probes by tuple with their sequence.
 *  `basis`: the names the register held for each probe that was read against the opened tuples alone, and
 *  `against` those tuples; `unread`: a probe the register has names for could not be read. */
interface DutyPrep { anchors: Record<string, string>, read: { event: RegisterEvent, issued: Issued[], probes: Record<string, string>, basis?: Record<string, readonly string[]>, against?: readonly string[] | null, unread?: boolean } | null, sends: Send[] }

/** The clock acting on the register by `when`, with nothing else (`time`): what rests, rests. */
const settled = (reg: Register, when: Millis, terms: Terms): Register => {
  const out = commit(reg, { kind: 'time' }, when, terms, [])
  if (!out.ok) throw new Error('recognition: the register did not let the time pass')
  return out.register
}

/**
 * The duty's handler. One run is one package: the kept probes read again where a reading is owed (the names of
 * every probe kept on a tuple whose keys are there, from its bytes, then `read` and the mappings it asks for),
 * and every mapping that is due handed over as a document of the type 0.2 on the tuple it travels on, its
 * hand-over written with it (`submit`, before it is known taken: a restart finds the attempt, 6845.10).
 *
 * The commit computes the same on the state it gets, with the same clock, and takes the package only whole: the
 * kept probes are the ones the preparation read (their sequences), the wants the ones it issued for, every
 * mapping still due with the bytes prepared, and after each `submit` the pair's document under way is the one
 * sealed. An earlier duty of the same resume, or a give-up, may have changed the state; then nothing is written
 * and nothing sent, and the duty is owed again at once. It answers Applied in every case, with the duty again
 * where work is left: `not-due` would leave a due duty standing without a timer.
 */
/** The tuples a reading owed for `owed` reads a probe with names against: those of them the register and the
 *  state hold; null where it is owed for everything. */
const againstOf = (owed: Owed, st: Readonly<HolderState>, rec: Readonly<RecognitionState>): string[] | null => {
  if (owed === null) return null
  const held = tuplesByLabel(st)
  return owed.filter((t) => rec.register.facts.tuples.includes(t) && held.has(t))
}

export function recognitionDuty (bound: bigint): DutyHandler<DutyPrep | null> {
  const keptOf = (st: Readonly<HolderState>, rec: Readonly<RecognitionState>): Record<string, string> => {
    const out: Record<string, string> = {}
    // every probe kept on a tuple whose keys the register counts as there: also one the register holds no names
    // for yet (kept by a version that did not name probes)
    for (const [label, x] of tuplesByLabel(st)) if (x.tuple.probeIn.kept !== null && rec.register.facts.tuples.includes(label) && !rec.register.facts.gone.includes(label)) out[label] = x.tuple.probeIn.kept.probe
    return out
  }
  const wantKey = (w: Want): string => jcs([w.pair, w.via, w.other, w.names])
  return {
    v: 1,
    async prepare (ctx, duty, room) {
      const st = ctx.snapshot, rec = recognitionOf(st)
      if (rec === null) return null
      const anchors = withAnchors(rec, await missingAnchors(ctx, rec))
      const terms = termsFor(st, anchors), held = tuplesByLabel(st), S = ctx.crypto.subtle
      let reg = settled(rec.register, ctx.when, terms)
      let read: NonNullable<DutyPrep['read']> | null = null
      const owed = owedOf(duty as RecognitionDuty)
      if (owed !== undefined) {
        const probes = keptOf(st, rec)
        const names: Record<string, string[]> = {}
        const facts = rec.register.facts
        const against = againstOf(owed, st, rec)
        const basis: Record<string, readonly string[]> = {}
        let unread = false
        for (const on of Object.keys(probes).sort(cmp)) {
          const had = Object.hasOwn(facts.probes, on) ? facts.probes[on]! : null
          if (against === null || had === null) {
            // everything, or a probe the register has no names for yet: against every tuple
            const listed = await namesOn(ctx, st, rec, anchors, on, held.get(on)!.tuple.probeIn.kept!.blinded, held)
            if (listed !== null) names[on] = listed
            else if (had !== null) unread = true
          } else {
            // the names the register holds stand; the probe is read against the tuples opened since
            basis[on] = [...had]
            const only = against.filter((t) => t !== on)
            if (only.length === 0) continue
            const listed = await namesOn(ctx, st, rec, anchors, on, held.get(on)!.tuple.probeIn.kept!.blinded, held, only)
            if (listed === null) unread = true
            else names[on] = labelsOf([...had.filter((t) => !only.includes(t) && held.has(t) && facts.tuples.includes(t)), ...listed])
          }
          // the loop turns between two probes: a display draws and an input is heard while a long reading runs.
          // What changes meanwhile the commit finds (it takes the package only whole), and the next reading is short
          await turn()
        }
        const event: RegisterEvent = { kind: 'read', names }
        const issued = await issuedFor(ctx, st, anchors, plan(reg, event, ctx.when, terms), ctx.when)
        const out = commit(reg, event, ctx.when, terms, issued)
        if (!out.ok) throw new Error('recognition: the register did not take the reading it planned')
        reg = out.register
        read = { event, issued, probes, basis, against, unread }
      }
      const sends: Send[] = []
      for (const d of due(reg, ctx.when, terms)) {
        const via = held.get(d.via), own = anchors[d.via]
        if (!via || own === undefined) continue
        // one hand-over always goes; the others wait for the next resume where this one is full: the duty stands
        // again for what is still due (`rest` in apply)
        if (sends.length > 0 && room?.full) break
        const threadId = ctx.entropy.id('thread.id')
        const doc = { id: ctx.entropy.id('doc.id'), type: CONTINUITY_MAPPING_2_TYPE, issuer: own, recipient: via.tuple.counterpartAnchor, threadId, issuedAt: iso(ctx.when), payload: JSON.parse(d.artifact) as Json }
        const envelope = await seal(doc, via.tuple.counterpartKeyAgreement, { ephSeed: ctx.entropy.bytes('seal.eph', 32), nonce: ctx.entropy.bytes('seal.nonce', 12) }, S)
        const digest = await digestDoc(doc, S)
        sends.push({ pair: d.pair, artifact: d.artifact, outbound: { digest, envelope, type: CONTINUITY_MAPPING_2_TYPE, threadId, recipient: { contactId: entryOf(st, via.rel)?.id ?? via.rel.contactId, rkid: via.tuple.rkid, keyAgreement: via.tuple.counterpartKeyAgreement } } })
        room?.count([[['outbox', digest], undefined, sends.at(-1)!.outbound], [['recognition', 'register', 'pairs', d.pair], undefined, reg.pairs[d.pair]]])
      }
      return { anchors, read, sends }
    },
    apply (state, duty, ctx, when) {
      const rec = recognitionOf(state), p = ctx.prepared.value
      // a holder without the register: the duty ends
      if (rec === null) return { state: state as HolderState }
      const owed = owedOf(duty as RecognitionDuty), owes = owed !== undefined
      // (what the reading is owed for stays with it)
      const again = (): Applied => ({ state: state as HolderState, duties: [owes ? readDuty(owed) : { kind: RECOGNITION_DUTY, v: 1, id: RECOGNITION_DUTY } as unknown as Duty] })
      if (p === null || (p.read !== null) !== owes) return again()
      const anchors = withAnchors(rec, p.anchors)
      const terms = termsFor(state, anchors)
      let reg = settled(rec.register, when, terms)
      if (p.read !== null) {
        if (jcs(keptOf(state, rec)) !== jcs(p.read.probes)) return again()
        // a probe read against the opened tuples alone: the names it was added to, and the tuples, are those of now
        if (jcs((p.read.against ?? null) as Json) !== jcs(againstOf(owed!, state, rec) as Json)) return again()
        for (const [on, had] of Object.entries(p.read.basis ?? {})) if (!Object.hasOwn(rec.register.facts.probes, on) || jcs(rec.register.facts.probes[on] as unknown as Json) !== jcs(had as unknown as Json)) return again()
        if (jcs(plan(reg, p.read.event, when, terms).map(wantKey).sort()) !== jcs(p.read.issued.map(wantKey).sort())) return again()
        const out = commit(reg, p.read.event, when, terms, p.read.issued)
        if (!out.ok) return again()
        reg = out.register
      }
      const outbound: OutboundDraft[] = []
      for (const s of p.sends) {
        const d = due(reg, when, terms).find((x) => x.pair === s.pair)
        const via = tuplesByLabel(state).get(d?.via ?? '')
        if (!d || d.artifact !== s.artifact || !via || via.tuple.rkid !== s.outbound.recipient.rkid) return again()
        const out = commit(reg, { kind: 'submit', pair: s.pair, doc: s.outbound.digest }, when, terms, [])
        // a hand-over the register does not take (a document it has seen before) answers ok without one under way
        if (!out.ok || out.register.pairs[s.pair]?.out.flight !== s.outbound.digest) return again()
        reg = out.register
        // the entry of the relationship as it stands now (a union may have moved it since the preparation)
        outbound.push({ ...s.outbound, recipient: { ...s.outbound.recipient, contactId: entryOf(state, via.rel)?.id ?? via.rel.contactId } })
      }
      const next = projected(withRecognition(state, { register: reg, anchors }), bound)
      // what is left: a mapping due that this run did not prepare, or one due later. The engine takes this duty
      // out of the state it gets back, and the successor stands in `duties`
      const { [RECOGNITION_DUTY]: _, ...others } = next.state.duties
      // and a reading that left a probe unread (its key was not given out): owed still, for what it was owed, and
      // waiting, so that a key that stays away turns no wheel
      const rest = dutyFor({ ...next.state, duties: others }, when, p.read?.unread === true ? owed : undefined, when + RECOGNITION_GAP)
      return { state: { ...next.state, duties: others }, events: next.events, renames: next.renames, outbound, duties: rest ? [rest] : [] }
    },
  }
}

// ── acknowledgement, failure, the end of a hand-over ───────────────────

/**
 * The own mapping was acknowledged (a verified delivery-ack of its document): `delivered`. The pair is proven
 * from this side. Its two tuples are ends of a pair now, and where the relationship was led by the head of a
 * chain carried over, the end of the higher rank leads from this commit on (R13): the relationships follow the
 * register here as after a mapping verified (`projected`), with what a head that moves owes. An acknowledgement
 * unites nothing; were the projection to unite, the commit fails. A kept probe may hit now (R10): a step
 * without keys, so that reading is owed. A second acknowledgement of the same document changes nothing.
 */
export function mapping2Ack (bound: bigint): AckHandler {
  return (state, ref, when) => {
    const rec = recognitionOf(state)
    if (rec === null) return { state: state as HolderState }
    const out = writtenWithoutKeys(state, rec, { kind: 'delivered', doc: ref }, when, termsFor(state, rec.anchors))
    const p = projected(out.state, bound, { unites: false })
    return { state: withDuty(p.state, when), events: p.events }
  }
}

/** Delivery gave the own mapping's document up (a failed report, the horizon): `failed`. The pair is free for
 *  another hand-over, one gap after this one. */
export const mapping2Failed: FailureHandler = (state, ref, when) => {
  const rec = recognitionOf(state)
  if (rec === null) return { state: state as HolderState }
  return { state: writtenWithoutKeys(state, rec, { kind: 'failed', doc: ref }, when, termsFor(state, rec.anchors)).state }
}

/**
 * A hand-over ends with its document: where the document a pair has under way is no longer in the outbox (the
 * tick let a terminal item go: one an adapter reported delivered whose verified acknowledgement never came, or
 * one given up), the pair is free again (`failed`). Without this the pair would wait for an acknowledgement of
 * a document nobody holds, and nothing could be handed over for it again. (An acknowledgement of a document the
 * outbox no longer holds is not taken by the reception: there is nothing left to wait for.)
 */
export function withFlightsEnded (state: Readonly<HolderState>, when: Millis): HolderState {
  let next = state as HolderState
  for (;;) {
    const rec = recognitionOf(next)
    if (rec === null) return next
    const lost = Object.values(rec.register.pairs).map((r) => r.out.flight).find((d) => d !== null && !Object.hasOwn(next.outbox, d))
    if (lost === undefined || lost === null) return next
    const out = writtenWithoutKeys(next, rec, { kind: 'failed', doc: lost }, when, termsFor(next, rec.anchors))
    if (out.register.pairs && Object.values(out.register.pairs).some((r) => r.out.flight === lost)) throw new Error('recognition: a hand-over without its document did not end')
    next = out.state
  }
}

// ── the sign of life ───────────────────────────────────────────────────

/**
 * A sign of life: a document of the counterpart this holder took as `unique` on a tuple of the register (a task
 * its handler applied, or a verified acknowledgement of an own document). A duplicate is answered from the cache
 * and a refusal commits nothing, and neither comes here; a document taken a second time after its cache entry
 * went is held back by the time it says it was issued, which must be later than that of the document that last
 * woke the pair or noted an attempt for it (`sign`, the counterpart's clock, kept apart from this holder's), and
 * not more than one gap ahead of this holder's clock. A
 * pair that rests with a tuple in the relationship of the arrival tuple may be handed over once more (`life`):
 * at once, or one gap after the permission before. Run after the handler of the document itself, so a mapping
 * verified or acknowledged in this commit has already ended or brought back its pair. Nothing unites by it and
 * no head moves; where the register stays as it is the state is the one given.
 */
export function withLife (state: Readonly<HolderState>, rkid: string, issued: number | undefined, when: Millis): HolderState {
  const rec = recognitionOf(state)
  if (rec === null) return state as HolderState
  const at = tupleByRkid(state, rkid)
  if (!at) return state as HolderState
  // (a time the register cannot read is an event that does not apply)
  const event: RegisterEvent = issued === undefined ? { kind: 'life', on: at.tuple.ownPairLabel } : { kind: 'life', on: at.tuple.ownPairLabel, issued }
  const out = writtenWithoutKeys(state, rec, event, when, termsFor(state, rec.anchors))
  return out.effect ? out.state : state as HolderState
}

/**
 * What a document says of its own freshness that its proof covers, for the sign of life it is once taken: the
 * time a message was sent (its MAC covers the body, `sentAt` in it), the time an acknowledgement was issued (its
 * proof covers the whole document). Not `issuedAt` of any other document: the MAC of a body does not cover it.
 * Every other type is fresh by what its own handler keeps (a sequence, a revision, a salt): taken a second time
 * it is refused there and never comes here, so it has no mark and is bounded by the gap alone.
 */
export function lifeMark (doc: Readonly<{ type: string, issuedAt: string, payload: unknown }>): number | undefined {
  if (doc.type === MESSAGE_TYPE) return Date.parse((doc.payload as { body?: { sentAt?: string } }).body?.sentAt ?? '')
  if (doc.type === ACK_TYPE) return Date.parse(doc.issuedAt)
  return undefined
}

/**
 * A document refused because its arrival tuple no longer leads (6240), which its handler proved the
 * counterpart's under that tuple's keys: a sign of life all the same. Two sides can lead different tuples of one
 * relationship for a while (one verified the other's mapping, the other did not), and then each refuses what the
 * other sends; were a refused document nothing, neither would ever hand its resting mapping over again.
 *
 * Fresh by what the proof covers: a message by the time it was sent, against the pair's `sign` like any sign of
 * life. A probe by its sequence, against the tuple: one that wakes a pair closes every sequence up to its own
 * on that tuple (`probeIn.lowerBound`), so a second chunk of it, or the same chunk again, is none, also after a
 * restart; were the tuple to lead again, the counterpart's next attempt is a higher sequence (6830).
 * The document stays refused: no acknowledgement, no cache entry, nothing of its content is taken.
 */
export function withAlive (state: Readonly<HolderState>, alive: Readonly<Alive>, when: Millis): HolderState {
  if (recognitionOf(state) === null) return state as HolderState
  const at = tupleByRkid(state, alive.rkid)
  if (!at) return state as HolderState
  if (alive.probe === undefined) return alive.issued === undefined ? state as HolderState : withLife(state, alive.rkid, alive.issued, when)
  const t = at.tuple
  if (BigInt(alive.probe) <= BigInt(t.probeIn.hwm) || BigInt(alive.probe) <= BigInt(t.probeIn.lowerBound)) return state as HolderState
  const woken = withLife(state, alive.rkid, undefined, when)
  if (woken === state) return state as HolderState
  const rel = tupleByRkid(woken, alive.rkid)!.rel
  return { ...woken, relationships: { ...woken.relationships, [rel.id]: { ...rel, tuples: rel.tuples.map((x) => (x.ownPairLabel === t.ownPairLabel ? { ...x, probeIn: { ...x.probeIn, lowerBound: alive.probe! } } : x)) } } }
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
      const list = candidatesIn(f, label)
      const mutual = f.tuples.filter((t) => namedBy(f, t, label))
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

/** The address keys a holder with the register keeps beyond its active heads at `when`: those of the tuples
 *  recognition still needs the keys of (trust/recognition-keys.ts). A tuple that no longer leads is still the
 *  end of a pair: a mapping over it is verified with its key and arrives under it. */
export function recognitionKeys (state: Readonly<HolderState>, when: Millis): string[] {
  const rec = recognitionOf(state)
  if (rec === null) return []
  const kept = new Set(keysKept(rec.register, when, RECOGNITION_RETENTION))
  return [...tuplesByLabel(state).values()].filter((x) => kept.has(x.tuple.ownPairLabel)).map((x) => x.tuple.rkid)
}

/**
 * The tick made the address keys `rkids` tombstones: every tuple of the register among them is counted as gone
 * (`gone`), in the tick's commit, and the probe it kept goes with its key (nothing is read with a key that is
 * not there). A pair with the tuple that had not ended ends there (`key`); nothing is due or woken over it any
 * more. Its candidates stay as opened. No head moves by it: a tuple that leads is live and never among them.
 */
export function withReleased (state: Readonly<HolderState>, rkids: readonly string[], when: Millis): HolderState {
  if (recognitionOf(state) === null) return state as HolderState
  const fell = new Set(rkids)
  let next = state as HolderState
  for (const [label, at] of [...tuplesByLabel(state)].sort(([a], [b]) => cmp(a, b))) {
    if (!fell.has(at.tuple.rkid)) continue
    const rec0 = recognitionOf(next)!
    if (!rec0.register.facts.tuples.includes(label) || rec0.register.facts.gone.includes(label)) continue
    // the probe it kept, and what the register named of it
    const here = tuplesByLabel(next).get(label)!
    if (here.tuple.probeIn.kept !== null) {
      const rel = here.rel
      next = withForgotten({ ...next, relationships: { ...next.relationships, [rel.id]: { ...rel, tuples: rel.tuples.map((t) => (t.ownPairLabel === label ? { ...t, probeIn: { ...t.probeIn, kept: null } } : t)) } } }, [label], when)
    }
    const rec = recognitionOf(next)!
    next = writtenWithoutKeys(next, rec, { kind: 'gone', tuple: label }, when, termsFor(next, rec.anchors)).state
  }
  return next
}
