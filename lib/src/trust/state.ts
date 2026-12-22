// trust/state — pure reads of the Trust Layer over HolderState (lib Stage 2,
// PR 4a, 4c): the class resolution of Section 2a, the trusted set (2020),
// the entry's relationships and anchor head (2145, 6560), lagging (6595),
// the entry a relationship's verifications go to (2145, 2146) and the
// head rule and binding rule of the net (6530–6605). No crypto, no engine; views.ts and the trust module read through here,
// so the two cannot disagree.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
import type { Contact, HolderState, Relationship, Setting, TrustClass, Tuple } from '../state.js'

/** The deliverable set's bound, 10¹⁸−1 (2050): the wire-integer domain. */
import { candidatesAt, withLead, withoutLead } from './openings.js'
export const ADMISSION_BOUND = 10n ** 18n - 1n

/** The five classes, in the table's order (2720). */
export const CLASSES: readonly TrustClass[] = Object.freeze(['star', 'groupStar', 'anchorMapping', 'sealedGroupStar', 'profile'])

/** 2760: star and blinded group star go to every contact, the anchor
 *  mapping to none, sealed group star and profile to the trusted contacts. */
export const classOn = (cls: TrustClass, setting: Setting, isTrusted: boolean): boolean => {
  if (setting !== 'default') return setting === 'on'
  if (cls === 'star' || cls === 'groupStar') return true
  if (cls === 'anchorMapping') return false
  return isTrusted
}

/** 2020: a trusted contact is one toward which the anchor mapping class is
 *  on; its default is no contact (2760), so only `on` makes one. */
export const trusted = (c: Readonly<Contact>): boolean => c.settings.anchorMapping === 'on'

/** Whether `cls` is on toward the contact (2760, 2840). */
export const classOnToward = (c: Readonly<Contact>, cls: TrustClass): boolean => classOn(cls, c.settings[cls], trusted(c))

/** The relationship's active-head tuple (6.4). */
export const activeTuple = (r: Readonly<Relationship>): Tuple | undefined => r.tuples.find((t) => t.ownPairLabel === r.activeHead)

/** A contact by entry id or alias (2140). */
export const findContact = (state: Readonly<HolderState>, id: string): Contact | undefined => {
  if (Object.hasOwn(state.contacts, id)) return state.contacts[id]
  return Object.values(state.contacts).find((c) => c.aliases.includes(id))
}

/** The entry's own relationships (Contact.relIds), as present in the state. */
export const entryRelationships = (state: Readonly<HolderState>, c: Readonly<Contact>): Relationship[] =>
  c.relIds.filter((id) => Object.hasOwn(state.relationships, id)).map((id) => state.relationships[id])

/** What the entry is made of, as a mark to compare and not to read: its
 *  ids (an entry merged into it becomes an alias, 2140), its relationships
 *  with the number of tuples each holds (a relationship chained onto one
 *  adds a tuple, 6a.4), and, where a relationship stands behind another
 *  entry too (2145), that entry's ids: a block is the relationship's
 *  (Message Tasks 6020), so what is joined into the other entry reaches
 *  this one. Nothing a setting, a block or a document does changes it. It
 *  says what the entry is made of now, not what happened to it: an entry
 *  whose joined-in part left again (2260) has the mark it had before. */
export const joinedMark = (state: Readonly<HolderState>, c: Readonly<Contact>): string => {
  const sorted = (xs: string[]): string[] => xs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const own = new Set([c.id, ...c.aliases])
  const rels = entryRelationships(state, c)
  const others = new Set<string>()
  for (const r of rels) for (const t of r.tuples) if (!own.has(t.entryId)) others.add(t.entryId)
  const behind = [...others].map((id) => { const o = findContact(state, id); return o ? sorted([o.id, ...o.aliases]).join(' ') : id })
  return JSON.stringify([sorted([...own]), sorted(rels.map((r) => `${r.id}#${r.tuples.length}`)), sorted(behind)])
}

/** `ifJoined` of a contact act, where given: the contact's mark as the
 *  caller read it. */
export const needIfJoined = (x: unknown): string | undefined => {
  if (x !== undefined && typeof x !== 'string') throw new TypeError('ifJoined must be a contact\'s joined mark')
  return x
}

/** A lifting act (a block cleared, a pause ended, trust given, a class set
 *  to anything but off) on a mark read before something was joined into
 *  the contact: its caller did not see what the join brought (the entry is
 *  blocked where one of the two was, Message Tasks 6030; a class is off
 *  where one held off, 2160), so the act is refused. A restricting act
 *  holds for the contact as it is now and asks nothing. */
export const joinedSince = (state: Readonly<HolderState>, c: Readonly<Contact>, ifJoined: string | undefined): boolean =>
  ifJoined !== undefined && ifJoined !== joinedMark(state, c)

/**
 * Whether a relationship lags in its entry (Section 2, 6595): its anchor
 * head is held in the entry as superseded, the `prev` of a link one of
 * the entry's relationships holds. `entry` is the entry's relationships,
 * `r` among them or not. A relationship with no anchor head never lags.
 */
export const lags = (r: Readonly<Relationship>, entry: readonly Readonly<Relationship>[]): boolean =>
  r.heldCounterpartHead !== null && entry.some((o) => o.links.some((l) => l.prev === r.heldCounterpartHead))

/** The candidates of a tuple as it was opened, a sorted set: the list it keeps where it keeps one (a tuple
 *  opened before codec 15), else the tuples that led when it was opened, by the holder's openings. */
export const candidatesOf = (state: Readonly<HolderState>, tuple: Readonly<Tuple>): string[] =>
  (tuple.candidates !== undefined ? [...tuple.candidates] : candidatesAt(state.openings, tuple.ownPairLabel))

/** The state with its openings saying who leads now: a tuple that leads a relationship (its one tuple that is
 *  not deactivated) has an open stretch, every other label a closed one. Called by every step that changes who
 *  leads or removes tuples (a union, a head that moves, a departure); the opening itself writes its own. */
export function withLeads (state: Readonly<HolderState>): HolderState {
  const leading = new Set<string>()
  for (const r of Object.values(state.relationships)) for (const t of r.tuples) if (!t.deactivated) leading.add(t.ownPairLabel)
  let o = state.openings
  for (const label of Object.keys(o.led).sort()) o = leading.has(label) ? withLead(o, label) : withoutLead(o, label)
  return o === state.openings ? state as HolderState : { ...state, openings: o }
}

/** own pair label → the tuple's place (tupleIndex) */
export type TupleIndex = ReadonlyMap<string, { rel: Relationship, tuple: Tuple }>

/** Every tuple's place by its own pair label: the first relationship in id order holding a tuple with the
 *  label, its first such tuple (deactivated ones included). One pass over the relationships. */
export function tupleIndex (state: Readonly<HolderState>): TupleIndex {
  const ix = new Map<string, { rel: Relationship, tuple: Tuple }>()
  for (const id of Object.keys(state.relationships).sort()) {
    const rel = state.relationships[id]
    for (const tuple of rel.tuples) if (!ix.has(tuple.ownPairLabel)) ix.set(tuple.ownPairLabel, { rel, tuple })
  }
  return ix
}

/** Every tuple's place: the relationship holding the tuple with own pair
 *  label `label` (deactivated ones included), as tupleIndex places it.
 *  `ix`: tupleIndex of `state`, when the caller looks up many. */
export function tupleByLabel (state: Readonly<HolderState>, label: string, ix: TupleIndex = tupleIndex(state)): { rel: Relationship, tuple: Tuple } | null {
  return ix.get(label) ?? null
}

/** A live relationship: not chained into another, its active head not deactivated. */
export const liveRel = (r: Readonly<Relationship>): boolean => {
  const t = activeTuple(r)
  return r.chainedInto === null && t !== undefined && !t.deactivated
}

/** The husks taken into `relId` (6a.4), those taken into them before
 *  included: a relationship that had taken others in and is then taken in
 *  itself keeps them chained into it, so its husks are read through.
 *  Each once, `relId` itself never (a state that chains in a circle ends
 *  the reading, it does not loop). `ix`: chainIndex of `state`, when the
 *  caller reads the husks of many. */
export function husksOf (state: Readonly<HolderState>, relId: string, ix: ChainIndex = chainIndex(state)): string[] {
  const out: string[] = []
  const seen = new Set([relId])
  const todo = [relId]
  while (todo.length) {
    const into = todo.pop()!
    for (const id of ix.get(into) ?? []) {
      if (seen.has(id)) continue
      seen.add(id); out.push(id); todo.push(id)
    }
  }
  return out
}

/** relationship id → the ids of the relationships chained into it (chainIndex) */
export type ChainIndex = ReadonlyMap<string, readonly string[]>

/** The relationships chained into each, in the enumeration order of
 *  `state.relationships`: one pass over them. */
export function chainIndex (state: Readonly<HolderState>): ChainIndex {
  const ix = new Map<string, string[]>()
  for (const r of Object.values(state.relationships)) {
    if (r.chainedInto === null) continue
    const into = ix.get(r.chainedInto)
    if (into) into.push(r.id); else ix.set(r.chainedInto, [r.id])
  }
  return ix
}

/**
 * The entry a relationship's verifications go to (2145): the one its
 * active tuple's entryId names, by id or alias, else the one its own
 * identity (contactId) names. Where a relationship stands behind two
 * entries, this is the appended tuple's (2146).
 */
export const entryOf = (state: Readonly<HolderState>, rel: Readonly<Relationship>): Contact | undefined => {
  const t = activeTuple(rel)
  return (t && findContact(state, t.entryId)) ?? findContact(state, rel.contactId)
}

/** The entry's relationships whose verifications go to it (2145): all of
 *  them, except one that stands behind two entries and feeds the other. */
export const feeding = (state: Readonly<HolderState>, c: Readonly<Contact>): Relationship[] =>
  entryRelationships(state, c).filter((r) => entryOf(state, r)?.id === c.id)

/** The newest of `heads` along `links` (6560): those from which no other
 *  head is reachable. One where every pair of heads lies on one chain. */
export function newestOf (heads: readonly string[], links: ReadonlyArray<{ prev: string, next: string }>): string[] {
  const next = new Map<string, string[]>()
  for (const l of links) next.set(l.prev, [...(next.get(l.prev) ?? []), l.next])
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>()
    const todo = [...(next.get(from) ?? [])]
    while (todo.length) {
      const n = todo.pop()!
      if (n === to) return true
      if (!seen.has(n)) { seen.add(n); todo.push(...(next.get(n) ?? [])) }
    }
    return false
  }
  const hs = [...new Set(heads)]
  return hs.filter((h) => !hs.some((o) => o !== h && reaches(h, o)))
}

/**
 * The newest anchor heads of a set of relationships (6560): the heads from
 * which no other head is reachable along the links they hold. One entry's
 * relationships yield exactly one where the head rule and the binding rule
 * admitted every merge (6605); a manual merge (6640) may yield more until
 * its split (2080).
 */
export function newestHeads (rels: readonly Readonly<Relationship>[]): string[] {
  return newestOf(rels.map((r) => r.heldCounterpartHead).filter((h): h is string => h !== null), rels.flatMap((r) => r.links))
}

/** What an entry holds as superseded (6540): every prev of a link one of its relationships holds. */
export const supersededIn = (rels: readonly Readonly<Relationship>[]): Set<string> =>
  new Set(rels.flatMap((r) => r.links.map((l) => l.prev)))

/** A relationship's verified anchor set (6a.1 rung 2): its self and every anchor of its links. */
export const anchorSet = (r: Readonly<Relationship>): Set<string> => {
  const out = new Set<string>()
  if (r.heldCounterpartHead !== null) out.add(r.heldCounterpartHead)
  for (const l of r.links) { out.add(l.prev); out.add(l.next) }
  return out
}

/**
 * The binding rule (6605), entry against entry: a relationship of the one
 * and a relationship of the other hold different pre-rotation bindings
 * for one anchor both hold, or links from one prev to different nexts (a
 * held link fixes the binding of its prev, 6610). Compared relationship by
 * relationship, never combined (6610).
 */
export function conflicts (as: readonly Readonly<Relationship>[], bs: readonly Readonly<Relationship>[]): boolean {
  for (const a of as) {
    for (const b of bs) {
      // within one relationship too: a chain holding two bindings for one anchor (6610)
      if (a.links.some((l) => b.links.some((m) => l.prev === m.prev && l.next !== m.next))) return true
      for (const [anchor, commits] of Object.entries(a.bindings)) {
        const other = Object.hasOwn(b.bindings, anchor) ? b.bindings[anchor] : []
        if (new Set([...commits, ...other]).size > 1) return true
      }
    }
  }
  return false
}

/** The union of two binding records (6610), each list sorted and distinct. */
export function unionBindings (a: Readonly<Record<string, string[]>>, b: Readonly<Record<string, string[]>>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [k, v] of [...Object.entries(a), ...Object.entries(b)]) out[k] = [...new Set([...(out[k] ?? []), ...v])].sort()
  return out
}

/**
 * The head rule (6530, 6540) for relationship `r` against entry `x`
 * (relationships `xs`): (a) r's anchor head is x's or the lineage r holds
 * carries x's as a prev, and (b) x does not hold r's anchor head as
 * superseded, nor r's own entry x's (`ownSuperseded`). For the incoming
 * relationship the caller passes the links its entry held before the
 * verified mapping's lineage joined them: only what the committed mapping
 * newly carries connects (the 6590 rationale; trust/entries.ts).
 */
export const joins = (r: Readonly<Relationship>, x: Readonly<Contact>, xs: readonly Readonly<Relationship>[], ownSuperseded: ReadonlySet<string>): boolean =>
  r.heldCounterpartHead !== null && x.anchorHead !== null &&
  (r.heldCounterpartHead === x.anchorHead || r.links.some((l) => l.prev === x.anchorHead)) &&
  !supersededIn(xs).has(r.heldCounterpartHead) && !ownSuperseded.has(x.anchorHead)
