// state-builder — valid HolderStates for tests, vectors and adapter
// authors (lib Stage 2, note §4.6 ./testing). Not for production holders:
// a real holder's state arises from its acts.
//
// A fluent builder over plain data: anchors, key-agreement keys and labels
// are strings the caller derives (seedKeys(seed).anchorOf(label)), so the
// builder stays synchronous and key-free. build() validates the result
// with the codec (encodeState) and hands out an independent copy; every
// call before it may be chained.
//
//   stateBuilder()
//     .community(genesis, '2')                 register.community
//     .lineage([rotation1to2])                 register.lineage
//     .relationship('r1', { contactId: 'c1', tuples: [{ ownPairLabel,
//        counterpartAnchor, counterpartKeyAgreement, rkid }] })
//                                              the contact (created at
//                                              status 'none' if new), the
//                                              tuple's label in the
//                                              register, its rkid live in
//                                              addresses, the active head
//                                              in entryOrder.heads (2180)
//     .entry('c1')                             an entry commit (2120): the
//                                              next position, 'admitted'
//                                              (or { status: 'pending' })
//     .settings('c1', { anchorMapping: 'on' }) class settings (2810)
//     .duty({ kind: 'class-on', … })           an open duty
//     .with((s) => { … })                      anything else, on the draft
//     .build()
//
// Recognition: the state built keeps the register a holder would keep for
// its relationships (the phase `active`) where that can be said without
// keys: every relationship holds one tuple, opened with no candidates and
// keeping no probe. Any other stock (a chain, candidates, a kept probe) is
// built `pending`, as an earlier version left it: the holder opened over
// it makes the start with its keys in its first resume. A draft whose
// `recognition` was set by `with` is left as set.
import { CODEC, encodeState } from './codec.js'
import { emptyState } from './state.js'
import { carriedFacts } from './trust/recognition-start.js'
import type { Contact, Duty, HolderState, Millis, Relationship, Setting, TrustClass, Tuple } from './state.js'

/** A tuple as the builder takes it: the four keys of 6.4 and the rkid;
 *  every other field may be given, else it starts empty. */
export type TupleSpec = Pick<Tuple, 'ownPairLabel' | 'counterpartAnchor' | 'counterpartKeyAgreement' | 'rkid'> & Partial<Tuple>

/** A relationship as the builder takes it; `activeHead` defaults to the last tuple. */
export type RelationshipSpec = { contactId: string, tuples: TupleSpec[] } & Partial<Omit<Relationship, 'id' | 'contactId' | 'tuples'>>

export interface StateBuilder {
  /** register.community: the personal community's genesis digest and head generation */
  community (genesis: string, head?: string): StateBuilder
  /** register.lineage: the holder's own anchor-rotation@2 artifacts, chain order */
  lineage (rotations: HolderState['register']['lineage']): StateBuilder
  /** a contact, created or merged (fields given replace the held ones) */
  contact (id: string, fields?: Partial<Omit<Contact, 'id'>>): StateBuilder
  /** a relationship with its tuples (see the header) */
  relationship (id: string, spec: RelationshipSpec): StateBuilder
  /** an entry commit for the contact at the next position (2120) */
  entry (contactId: string, opts?: { status?: 'admitted' | 'pending' }): StateBuilder
  /** class settings toward a contact (2810) */
  settings (contactId: string, settings: Partial<Record<TrustClass, Setting>>): StateBuilder
  /** an address key (Delivery §5) */
  address (rkid: string, label: string, lastShown?: Millis): StateBuilder
  duty (d: Duty): StateBuilder
  /** the raw draft, for anything the methods do not cover */
  with (fn: (draft: HolderState) => void): StateBuilder
  /** the validated state, an independent copy */
  build (): HolderState
}

const seqOut = () => ({ lastSalt: '0', exhausted: false, hwm: '0', snapshot: null, snapshotDigest: null, inflight: {} })
const seqIn = () => ({ hwm: '0', lowerBound: '0', assembly: null, accepted: null })

/** A tuple with every per-tuple scope empty (6250: nothing migrates into it). */
export const emptyTuple = (spec: TupleSpec & { entryId: string }): Tuple => ({
  priorCandidates: [], candidates: [],
  starOut: seqOut(), starIn: seqIn(), groupStarOut: seqOut(), groupStarIn: seqIn(),
  probeOut: { seq: '0', inflight: {}, done: false }, probeIn: { hwm: '0', lowerBound: '0', assembly: null, kept: null },
  continuityOut: { rev: '0', body: null, proof: null, sent: [], align: false, chosen: null, reported: null, aligned: false, due: null },
  continuityIn: { rev: '0', body: null, recordPrior: null },
  mappingOut: { rev: '0', body: null, underAnchor: null },
  mappingIn: { rev: '0', body: null, self: null, card: null },
  profileOut: { rev: '0' },
  profileIn: { rev: '0', body: null, verifiedSeq: '0' },
  deactivated: false,
  ...spec,
})

const DEFAULTS: Record<TrustClass, Setting> = { star: 'default', groupStar: 'default', anchorMapping: 'default', sealedGroupStar: 'default', profile: 'default' }

/** A fluent builder of valid HolderStates; `at` is the time it stamps
 *  (provenance, address lastShown), default 0. */
export function stateBuilder (opts: { at?: Millis } = {}): StateBuilder {
  const at = opts.at ?? 0
  const s = emptyState(CODEC)
  const fresh = JSON.stringify(s.recognition)
  const contactOf = (id: string): Contact => {
    if (!Object.hasOwn(s.contacts, id)) {
      s.contacts[id] = { id, pos: null, status: 'none', aliases: [], relIds: [], anchorHead: null, settings: { ...DEFAULTS }, groupSettings: {} }
    }
    return s.contacts[id]
  }
  const b: StateBuilder = {
    community (genesis, head = '1') { s.register.community = { genesis, head }; return b },
    lineage (rotations) { s.register.lineage = structuredClone(rotations); return b },
    contact (id, fields = {}) { Object.assign(contactOf(id), structuredClone(fields)); return b },
    relationship (id, spec) {
      const { contactId, tuples, ...rest } = structuredClone(spec)
      const c = contactOf(contactId)
      if (!c.relIds.includes(id)) c.relIds.push(id)
      const full = tuples.map((t) => emptyTuple({ entryId: contactId, ...t }))
      for (const t of full) {
        if (!s.register.labels.includes(t.ownPairLabel)) s.register.labels.push(t.ownPairLabel)
        if (!Object.hasOwn(s.addresses.keys, t.rkid)) s.addresses.keys[t.rkid] = { label: t.ownPairLabel, lastShown: at }
        // (as a migration counts a tuple it finds: a number, and a stretch that says whether it leads)
        if (!Object.hasOwn(s.openings.led, t.ownPairLabel)) { s.openings.count++; s.openings.led[t.ownPairLabel] = [s.openings.count] }
      }
      s.relationships[id] = {
        id, contactId, tuples: full, activeHead: full[full.length - 1].ownPairLabel,
        earliestAnchor: null, links: [], bindings: {}, heldCounterpartHead: null, memory: {},
        provenance: { kind: 'ceremony', at }, chainedInto: null, firstVerified: null,
        ...rest,
      }
      if (!s.entryOrder.heads.includes(id)) s.entryOrder.heads.push(id)
      return b
    },
    entry (contactId, o = {}) {
      const c = contactOf(contactId)
      c.pos = s.entryOrder.nextPos
      c.status = o.status ?? 'admitted'
      s.entryOrder.nextPos = (BigInt(s.entryOrder.nextPos) + 1n).toString()
      return b
    },
    settings (contactId, settings) { Object.assign(contactOf(contactId).settings, settings); return b },
    address (rkid, label, lastShown = at) { s.addresses.keys[rkid] = { label, lastShown }; return b },
    duty (d) { s.duties[d.id] = structuredClone(d); return b },
    with (fn) { fn(s); return b },
    build () {
      // who leads, as the relationships built say it: a tuple that is deactivated, or that a later call for the
      // same relationship replaced, has a closed stretch
      const leading = new Set(Object.values(s.relationships).flatMap((r) => r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel)))
      for (const [l, b] of Object.entries(s.openings.led)) if (!leading.has(l) && b.length === 1) b.push(b[0]!)
      if (JSON.stringify(s.recognition) === fresh && Object.keys(s.relationships).length > 0) {
        const facts = carriedFacts(s)
        const plain = facts !== null && Object.keys(facts.chained).length === 0 && Object.keys(facts.probes).length === 0 && Object.values(facts.candidates).every((c) => c.length === 0)
        if (plain) {
          const { openings: _, ...kept } = facts
          return JSON.parse(encodeState({ ...s, recognition: { phase: 'active', register: { old: false, facts: kept, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} }, anchors: {} } })) as HolderState
        }
        return JSON.parse(encodeState({ ...s, recognition: { phase: 'pending' } })) as HolderState
      }
      return JSON.parse(encodeState(s)) as HolderState
    },
  }
  return b
}
