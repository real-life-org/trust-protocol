// trust/unite — two relationships of the holder that are one relationship
// with one counterpart, brought together (Trust 6.4, 6a.4: 6220–6250,
// 2145, 2280, 2285, 6610). Pure: a state in, a state and what the commit
// announces and owes out. Whether the two are one, and which tuple leads,
// is the caller's to know; nothing here verifies, chooses or sends.
//
// Each of the two may have grown: several tuples, the entries it stands
// behind (2145), the relationships it took in before. Today's only caller
// is the chain append of trust/continuity.ts (a fresh relationship of one
// tuple onto a chain, the fresh tuple leading), whose result this
// reproduces field by field.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
//
// What it does, `into` the relationship that stays, `from` the one taken
// in, `head` the active head of one of them:
//   - tuples: those of `into`, then those of `from`, each in its order (the
//     first tuple of `into` stays the one it opened with). `head` leads;
//     the other relationship's head is deactivated, its open assemblies
//     discarded (5360). Tuple state does not migrate (6250)
//   - `from` stays as a husk without tuples, chainedInto `into`, its
//     contactId an alias (2090). What was taken into `from` before stays
//     chained into `from`: the husks of a relationship are read through
//     (trust/state.ts husksOf, trust/entries.ts chainAliases), so every
//     id taken in earlier still leads here
//   - chain state carries (2280): links and bindings as the union (6610),
//     the earliest anchor the earlier by generation of the own lineage
//     (2285), firstVerified the earlier, the counterpart's anchor head the
//     one held on the leading side, else the other's; memory key by key
//     with `into` winning, the group-star pairs merged per group with the
//     leading side's winning (5580, 5770); provenance that of `into`,
//     except that an introduced one taking in an enactment becomes
//     `ceremony` at its own time (8790, 8800)
//   - entryOrder.heads (2180, the creation order of active heads): the
//     united relationship stands where the relationship of `head` stood;
//     the other's place leaves
//   - duties, rotations, the block: the continuity duties of `from` and
//     the awaited heads of a running rotation move to `into` (6596: due at
//     once where either was); `into` is blocked where either was (Message
//     Tasks 6030); the class duties of both move to `into` under the entry
//     that takes its verifications (trust/duties.ts moveDuties)
//   - entries: every entry `from` stood behind stands behind `into`. With
//     Eo the entry of `into` and En that of `from` (trust/state.ts
//     entryOf): where both hold a position, the united relationship stands
//     behind both and the leading tuple's entry takes its verifications
//     (2145, 2146); where one holds none, it folds into the other as an
//     alias (2160 settings), Eo surviving where neither does. The leading
//     tuple's entryId names the entry that takes the verifications; every
//     other tuple keeps its owner: the entry its entryId named, or the
//     one that entry folded into, which the fold writes into every tuple
//     that named it (trust/entries.ts rewriteIdentity). The entries of the
//     two heads settle their anchor heads on what the united relationship
//     holds (6560)
//   - owed after: the anchor mapping on the head where the class is on and
//     nothing went out on it, or the two were issued under different
//     community anchors (6980, 6985); the profile (6465); a merge the
//     entries now admit (2230); the follow rule over the whole (2850)
//   - announces `contact.chained` (from → into) under the entry that takes
//     the verifications
import { blockedRel, withBlocked } from '../message/holder.js'
import type { Json } from '../core.js'
import type { EventDraft, IdentityRename } from '../engine.js'
import type { Contact, Duty, HolderState, Relationship } from '../state.js'
import { isKnownDuty } from '../codec.js'
import { activeTuple, classOnToward, entryOf, findContact, liveRel, unionBindings } from './state.js'
import { discardAssemblies } from './star.js'
import { mergeDutiesAfter, mergeInto, settleHead } from './entries.js'
import { afterChain, classOnDuty, followClasses, moveDuties } from './duties.js'

/** What a union hands the commit: the state, its events, the duties it opens, the identities renamed. */
export type Chained = { state: HolderState, events: EventDraft[], duties: Duty[], renames: IdentityRename[] }

/** The generation order of own community anchors along the register's
 *  lineage (2285): the index of the element leaving the anchor, or the
 *  lineage's length for its end; with no lineage, every anchor is one. */
function generationOf (state: Readonly<HolderState>, anchor: string): number {
  const lin = state.register.lineage as Array<{ body?: { prev?: string, next?: string } }>
  if (!lin.length) return 0
  const at = lin.findIndex((r) => r.body?.prev === anchor)
  if (at >= 0) return at
  return lin[lin.length - 1].body?.next === anchor ? lin.length : Number.MAX_SAFE_INTEGER
}

const earlierAnchor = (state: Readonly<HolderState>, a: string | null, b: string | null): string | null =>
  a === null ? b : b === null ? a : generationOf(state, b) < generationOf(state, a) ? b : a

/** The anchors the holder issued its anchor mapping under on these tuples and relationship. */
const issuedUnder = (r: Readonly<Relationship>): string[] =>
  [r.earliestAnchor, ...r.tuples.map((t) => t.mappingOut.underAnchor)].filter((a): a is string => a !== null)

const mapOf = (x: Json | undefined): Record<string, Json> =>
  (x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, Json> : {})

/** Contact memory of the united relationship (2280): that of `into` wins
 *  key by key (introducedName, vouchedBy with its vouchedPin: what the
 *  relationship that stays established), except the class-V group-star
 *  pairs (5580), merged per group with the leading side's winning, since
 *  its head is the one whose stars are the newer (5770). */
function unitedMemory (into: Readonly<Record<string, Json>>, from: Readonly<Record<string, Json>>, leads: 'into' | 'from'): Record<string, Json> {
  const m: Record<string, Json> = { ...from, ...into }
  if (Object.hasOwn(into, 'groupMembers') || Object.hasOwn(from, 'groupMembers')) {
    const [under, over] = leads === 'from' ? [into, from] : [from, into]
    m.groupMembers = { ...mapOf(under.groupMembers), ...mapOf(over.groupMembers) }
  }
  return m
}

/** The united relationship's provenance (8790, 8800): an introduced one
 *  becomes `ceremony` when the relationship taken in came by an enactment,
 *  at its own time and without the introducer (via and viaPin name the
 *  introduction; the voucher mark and the introduced name are memory and
 *  stay); never downward: a ceremony one stays ceremony, an introduced one
 *  taking in an introduction keeps its own introducer. */
const unitedProvenance = (p0: Relationship['provenance'], pn: Relationship['provenance']): Relationship['provenance'] =>
  p0.kind === 'introduced' && pn.kind === 'ceremony' ? { kind: 'ceremony', at: p0.at } : p0

/**
 * The live relationships `into` and `from` as one, under the id of `into`,
 * led by `head`, the active head of one of the two (see the header). The
 * caller has established that they are one and which tuple leads; a call
 * that names anything else throws.
 */
export function unite (state: Readonly<HolderState>, into: string, from: string, head: string, bound: bigint): Chained {
  const R0 = Object.hasOwn(state.relationships, into) ? state.relationships[into] : undefined
  const Rn = Object.hasOwn(state.relationships, from) ? state.relationships[from] : undefined
  if (!R0 || !Rn || into === from || !liveRel(R0) || !liveRel(Rn)) throw new Error(`unite: ${into} and ${from} are not two live relationships`)
  if (head !== R0.activeHead && head !== Rn.activeHead) throw new Error(`unite: ${head} is the active head of neither ${into} nor ${from}`)
  const leads = head === Rn.activeHead ? 'from' : 'into'
  const [Rh, Ro] = leads === 'from' ? [Rn, R0] : [R0, Rn]
  const replaced = Ro.activeHead
  const t = activeTuple(Rh)!
  const Eo = entryOf(state, R0), En = entryOf(state, Rn)
  const links = [...R0.links]
  for (const l of Rn.links) if (!links.some((x) => x.prev === l.prev && x.next === l.next)) links.push(l)
  const firstVerified = R0.firstVerified === null ? Rn.firstVerified : Rn.firstVerified === null ? R0.firstVerified
    : BigInt(Rn.firstVerified) < BigInt(R0.firstVerified) ? Rn.firstVerified : R0.firstVerified
  const united: Relationship = {
    ...R0,
    tuples: [...R0.tuples, ...Rn.tuples].map((x) => (x.ownPairLabel === replaced ? discardAssemblies({ ...x, deactivated: true }) : x)),
    activeHead: head,
    earliestAnchor: earlierAnchor(state, R0.earliestAnchor, Rn.earliestAnchor),
    links,
    bindings: unionBindings(R0.bindings, Rn.bindings),
    heldCounterpartHead: Rh.heldCounterpartHead ?? Ro.heldCounterpartHead,
    memory: unitedMemory(R0.memory, Rn.memory, leads),
    firstVerified,
    provenance: unitedProvenance(R0.provenance, Rn.provenance),
  }
  const husk: Relationship = {
    ...Rn, tuples: [], chainedInto: R0.id, links: [], bindings: {}, earliestAnchor: null, heldCounterpartHead: null, memory: {},
  }
  // the united relationship stands where the relationship of its head stood (2180)
  const heads = leads === 'from'
    ? state.entryOrder.heads.filter((id) => id !== R0.id).map((id) => (id === Rn.id ? R0.id : id))
    : state.entryOrder.heads.filter((id) => id !== Rn.id)
  // the continuity duties of the relationship taken in move; the class and
  // re-issue duties of both are relocated below, once the entry that takes
  // the verifications is known
  const duties: HolderState['duties'] = {}
  for (const [id, d] of Object.entries(state.duties)) {
    const relId = (d as { relId?: unknown }).relId
    if (relId !== Rn.id || d.kind === 'merge') { duties[id] = d; continue }
    if (d.kind === 'continuity' && isKnownDuty(d)) duties[id] = { ...d, relId: R0.id } as Duty
    else duties[id] = d   // class duties move below (moveDuties); unknown kinds stay as they are
  }
  const rotations: HolderState['rotations'] = {}
  for (const [id, r] of Object.entries(state.rotations)) {
    if (!Object.hasOwn(r.awaitHead, Rn.id)) { rotations[id] = r; continue }
    // the 6596 decision of a running rotation moves like the re-issue
    // duties (moveDuties): one re-issue owed, due at once where either was
    // (null wins), else the wait of the relationship that stays
    const { [Rn.id]: taken, ...awaitHead } = r.awaitHead
    const own = Object.hasOwn(awaitHead, R0.id) ? awaitHead[R0.id] : undefined
    awaitHead[R0.id] = own === undefined ? taken : own === null || taken === null ? null : own
    rotations[id] = { ...r, awaitHead }
  }
  // the block is relationship-level state (Message Tasks 6010, 6030): the
  // one that stays keeps its own and takes that of the one taken in
  const messages = blockedRel(state, Rn.id) && !blockedRel(state, R0.id)
    ? { ...state.messages, blocked: withBlocked(state.messages.blocked, [R0.id], true) }
    : state.messages
  // every entry the relationship taken in stood behind stands behind the united one
  const contacts: HolderState['contacts'] = {}
  for (const [id, c] of Object.entries(state.contacts)) {
    contacts[id] = c.relIds.includes(Rn.id) ? { ...c, relIds: [...new Set(c.relIds.map((x) => (x === Rn.id ? R0.id : x)))] } : c
  }
  let next: HolderState = {
    ...state, relationships: { ...state.relationships, [R0.id]: united, [Rn.id]: husk }, duties, rotations, contacts,
    entryOrder: { ...state.entryOrder, heads }, messages,
  }
  // the entries (2145, 2140)
  let entryId: string
  const out: Duty[] = []
  const renames: IdentityRename[] = []
  if (!Eo || !En || Eo.id === En.id) {
    entryId = (Eo ?? En)!.id
  } else if (Eo.pos !== null && En.pos !== null) {
    // 2145: the united relationship stands behind both entries; the leading tuple's takes its verifications
    entryId = (leads === 'from' ? En : Eo).id
  } else {
    // one entry or none: the other contact folds into it as an alias (2160 settings)
    const survivor = Eo.pos === null && En.pos !== null ? En : Eo
    const gone = survivor === Eo ? En : Eo
    const m = mergeInto(next, next.contacts[survivor.id], survivor.id, [next.contacts[gone.id]], bound)
    next = m.state
    out.push(...(m.duties ?? []))
    renames.push(...(m.renames ?? []))
    entryId = m.survivor
  }
  {
    const r = next.relationships[R0.id]
    next = { ...next, relationships: { ...next.relationships, [R0.id]: { ...r, tuples: r.tuples.map((x) => (x.ownPairLabel === head ? { ...x, entryId } : x)) } } }
  }
  // 6560: the entries behind the two heads settle their anchor heads on
  // what the united relationship holds now, the one that takes its
  // verifications included, which (2145) may hold none of its own yet
  for (const id of new Set([entryId, Eo?.id, En?.id].filter((x): x is string => x !== undefined))) {
    const c = findContact(next, id)
    if (!c) continue
    const settled = settleHead(next, c, united.heldCounterpartHead)
    if (settled !== c) next = { ...next, contacts: { ...next.contacts, [c.id]: settled } }
  }
  next = moveDuties(next, [R0.id, Rn.id], R0.id, entryId)
  // 6980, 6985: the anchor mapping on the head, from the earliest anchor (2285)
  const entry = next.contacts[entryId]
  if (classOnToward(entry, 'anchorMapping')) {
    const anchors = new Set([...issuedUnder(R0), ...issuedUnder(Rn)])
    const differ = issuedUnder(R0).length > 0 && issuedUnder(Rn).length > 0 && anchors.size > 1
    if (t.mappingOut.body === null || differ) out.push(...classOnDuty(next, entryId, R0.id, 'anchorMapping', out))
  }
  // 6465: the profile on the head (trust/duties.ts)
  out.push(...afterChain(next, R0.id, out))
  // 2145: a merge the two entries admit runs after this commit (2230)
  const md = mergeDutiesAfter(state, next, R0.id, { net: false })
  out.push(...md.duties)
  // the follow rule over the whole: the drop of a class off toward the
  // entry now, a class on for the united relationship that was not before (2850)
  const f = followClasses(state, md.state, out)
  return { state: f.state, events: [{ type: 'contact.chained', contactId: entryId, from: Rn.id, into: R0.id }], duties: f.duties, renames }
}
