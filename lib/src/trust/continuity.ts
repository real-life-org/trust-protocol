// trust/continuity — continuity on the holder (lib Stage 2, PR 4c; Trust
// §6a, 6.4): the probe (6a.2), the continuity mapping (6a.4) and the
// chaining it triggers, with the standing duties of 6a.3. Graduated from
// probe/continuity.ts (buildProbe, receiveContinuity, handleProbe,
// handleMapping, flushContinuity, chainTuple) and probe/trust.ts
// (chainAdmission) onto HolderState and the engine; probe/continuity.ts
// stays as it is for the simulators until PR 7. The pure wire forms are
// the root module's (continuity.ts).
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
//
// Spec follow-up 14 (Trust 0.32): 6900 has the record side chain
// "atomically with issuing its choice", and 6a.4 lets it choose freely
// among its matches (a match report MAY inform the choice, 6910); this
// library chooses the first match, in prior-candidate order, that is still
// chainable and whose mapping it can prepare (below). A probe hit is no evidence of the prior relationship: it
// proves knowledge of the prior's counterpart anchor (a photographed card,
// a mediator who saw it in the clear) and of the fresh tuple's k_p, never
// possession of the prior relationship key, which only mac1 proves (6970).
// Chaining on a hit lets anyone who knows a pair anchor take over that
// relationship. This library therefore chains only on a verified mapping
// of the counterpart, mac1 under the prior key: the record side issues its
// choice on a hit and holds it as a candidate (the standing mapping duty,
// 6840); it chains when the counterpart's report or alignment naming the
// chosen prior verifies (6970), which chains on a match report against 6920
// as well. The non-record side already chains only on
// the record side's verified mapping (6900). 6900/6910 need the evidence
// wording against 6970.
//
// Spec follow-up 17 (Trust 0.32, where 2300 freezes the prior-candidate
// set): candidate substitution. Two fresh tuples toward one counterpart
// opened before either chained (a double scan under a transport outage)
// both name the prior P; the later one, F2, also names F1. Where F2's
// traffic arrives first, F2 chains onto P, and F1's only candidate is
// consumed: the record side makes no choice, the non-record side resends
// its report forever, two entries stay. So: when a chaining deactivates P
// as the prior of a chain whose new head is X, every other fresh tuple
// not yet chained whose prior-candidate set names P gets X in P's place
// (same position; substitutePrior, run by chainTuple on its result), and
// what its flow held about P is re-targeted to X as a fresh issuance under
// the next revision, through the mapping duty: the record side's choice
// (`chosen`, an owed `due`) is owed again naming X, X now the chain's head
// and chainable; the non-record side's report or alignment likewise; the
// frozen record prior (6290) follows to X's counterpart anchor. mac1 then
// runs under X's relationship key (6970), which both holders hold, X being
// a verified chained tuple; both sides apply the rule when they themselves
// chain X, so the substituted candidate verifies on both. Transitive: a
// chaining onto X later substitutes again. Only a tuple verified chained
// onto P takes its place (chainTuple runs only on a verified mapping,
// follow-up 14); a third party's fresh tuple never enters another flow's
// candidates, and a probe hit proves nothing as before. A probe built
// before the counterpart substituted still blinds P's anchor: X keeps, in
// this tuple's set, the anchors it replaced in this flow (`replaces`,
// transitively: Y in X's place stands for X and P), and answers a probe
// for its own counterpart anchor and for those (standsFor). This is a
// deviation from 6800, which matches the frozen set only (A19), limited to
// anchors substituted in the tuple's own flow: a tuple opened after a
// chaining completed has no history and matches its frozen candidates
// only, so an attacker who knows an old pair anchor learns no current one
// (stack review round 6: Codex I). A mapping
// naming P that arrives after the substitution is refused (6960); its
// sender re-targets on its own chaining. P's key is not kept for the
// substituted flow: nothing verifies or issues under it there any more.

// What it registers (through trustModule, trust/mapping.ts):
//   tasks   continuity-probe/0.1 (proof absent): the assembly per tuple
//           (6790, the 5.2a rules with `probe` as the salt), the highest
//           completed probe (6690, 6700), the matches against the own
//           prior-candidate set (6800) and what they trigger: the record
//           side's choice, issued but not chained (spec follow-up 14), or
//           the non-record side's match report
//           continuity-mapping/0.1 (proof absent): steps 1–6 of 6940 (to,
//           next, prior in the frozen prior-candidate set, both MACs, the
//           revision rule with the record freeze, 6270, 6290); a record
//           side's mapping chains (6900) and raises the alignment (6850,
//           6930); the non-record side's report or alignment informs the
//           record side's choice (6910) and, verified under the prior key,
//           chains it where it names the chosen relationship (follow-up 14)
//   duty    continuity/1: step `probe` sends the pending probe (6830),
//           step `mapping` produces an owed choice, report or alignment, or
//           resends the last issuance under its revision (6840)
//   acks    a completed probe ends the probe duty; the alignment's
//           delivery ends the alignment duty (6850)
//   failures  a failed probe chunk re-opens the probe duty (a fresh probe,
//           6710, 6830); a failed mapping not yet answered re-opens the
//           mapping duty (6840)
//
// What it exports for tests and the encounter (PR 7): openTuple, the
// fresh tuple with its prior-candidate set frozen (2300) and its pending
// probe (6820, 6830), behind the testing module's non-human command
// continuity.newTuple.
//
// Implementation choices and deviations:
//   - the prior-candidate set is the active-head tuples of every live
//     relationship at tuple creation, in the order their heads were
//     created (entryOrder.heads), the fresh tuple excluded (2300, 6740)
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
//   - the substitution (follow-up 17) applies to every fresh tuple not yet
//     chained, its flow open or not: a flow that has matched nothing yet
//     can still be reached by a late probe or mapping naming the head.
//     `chosen` is final once set except here, where the chosen prior was
//     consumed by another chaining and the choice is owed again on its head
//   - the record side chooses the first match, in prior-candidate order,
//     whose tuple is still the active head of a live relationship and
//     whose mapping it can prepare (a match whose prior relationship key
//     or scope is not available is passed over), and chains on nothing yet. A match report that reaches a record side without a choice is
//     chosen from where its prior is still chainable (6910)
//   - a choice, a report or an alignment whose preparation fails (a key
//     not available) leaves `continuityOut.due` and a mapping duty; the
//     receive still commits (its ack, the assembly, the revision)
//   - every issuance opens the standing mapping duty; while the issuance
//     stands it resends after the backoff (6840): the stored artifact (body
//     and proof) re-sealed in a new document, same revision, a repeat at
//     the receiver (6270), but only when no document of it is still with
//     the outbox (whose retries are byte-identical, Delivery 4.2); a
//     failure of this issuance makes it due as soon as its backoff allows. The record side's choice stands until
//     the counterpart's mapping on the chosen relationship arrives
//     under a higher revision than it held (`aligned`; a repeat answers
//     nothing, 6270, and the report a choice was made from is no answer),
//     the match report until the record side's mapping is verified (6850,
//     6860: it is never produced after), the alignment until its delivery
//     completes (6850), counted by this issuance's documents only (`sent`
//     is per issuance, `align` marks the alignment). The non-record side
//     always aligns with a new issuance under the next revision, even where
//     its report already named the chosen relationship (6930). Residue: a
//     report the record side never saw, arriving first after the choice
//     and naming it, is wire-identical to an alignment without a report
//     before it and counts as the answer
//     The outbox's retries of an issued report run to their horizon like
//     superseded star salts; the record side rejects a lower revision
//   - a tuple keeps two things nothing reads yet (codec 9), for recognition
//     as a rule over facts (trust/recognition.ts): `candidates`, the prior
//     candidates by label as openTuple froze them, which no substitution
//     touches; and `probeIn.kept`, the counterpart's highest completed
//     probe with its blinded values and the time it completed, replaced by
//     the next completed probe and left in place when the tuple is
//     deactivated. Neither is sent, and neither changes what is matched,
//     chosen or chained. What is kept is the last completed probe, not
//     everything a probe ever named: the probe duty builds a retried probe
//     from `priorCandidates` as the substitution left them (prepareProbe),
//     so where a prior was replaced between two probes of one tuple, the
//     later one blinds the head in its place and the receiver keeps that
//     (test/recognition-legacy.test.mjs, "a retried probe"). The stored
//     state now holds a completed probe's blinded values, which it dropped
//     before: whoever reads two stored states of one tuple with two
//     probes sees which values both carry (the candidates; the padding is
//     fresh), without a key. A kept probe leaves with the first tick after
//     KEPT_PROBE_MS since it completed (retainKept): the time the holder
//     keeps an address key nobody used (Delivery §7, P90D). A probe is
//     about 12 KB of blinded values per chunk as stored, and one arrives on every
//     tuple opened
//   - tick keeps the address key of a deactivated prior tuple while a live
//     fresh tuple whose flow is open names it among its prior candidates
//     (continuityKeys, the engine's keepKeys): mac1 needs it (6970)
//   - a prior that a competing chaining took (deactivated, its chain's
//     head another tuple) is refused at the record side's mapping as
//     validation-failed with ref 6900 where the flow still names it (an
//     unchained one had it substituted, follow-up 17, and refuses with
//     6960); a chaining replayed is one append (6230): a record-side
//     mapping on an already chained tuple chains nothing again
//   - the chaining is the union of the two relationships (trust/unite.ts,
//     which states it for two relationships of any size), called with the
//     chain as the one that stays and the fresh tuple leading: it
//     keeps the chain's relationship id (the chain continues);
//     the fresh relationship stays as a husk without tuples, chainedInto
//     the chain, its contactId a chain alias (2090). The chain takes the
//     fresh relationship's place in entryOrder.heads (2180). Chain state
//     carries (2280): links and bindings as the union (6610), a binding
//     conflict kept as two bindings for one anchor, which the binding rule
//     sees: the two entries behind the chain never merge, no merge duty
//     opens, and no mapping touching that anchor verifies on the chain
//     (6118); the chaining itself happens (6900), the earliest anchor as the earlier of the two
//     by generation of the own register lineage (2285), contact memory
//     (the chain's wins key by key, the group-star pairs merged per group
//     with the appended head's winning: chainMemory), the relationship's anchor head (the appended
//     tuple's verified self, else the chain's), firstVerified the earlier;
//     provenance the chain's, except that an enactment chained onto an
//     introduced chain sets it to ceremony, at the chain's time and without
//     the introducer, never downward (8790, 8800: chainProvenance). Tuple
//     state does not migrate (6250): the prior tuple is deactivated with
//     its open assemblies discarded
//     (5360), the fresh tuple keeps its own scopes, so its star baseline
//     is fresh unless it completed a delivery before (5810, 5820)
//   - the entries at chaining: where both relationships hold an entry,
//     the appended tuple keeps its entry and the chain stands behind both
//     (2145) until a merge duty merges them; every entry behind the chain
//     settles its anchor head on what the chain holds (6560), so the
//     appended tuple's entry, which may hold none yet, takes the chain's; where only one holds one,
//     that one takes the other contact as an alias, the settings merged
//     by 2160; where neither does, the chain's contact takes the fresh one
//     as an alias (the chain continues; 2180 decides merges, and this is
//     an append)
//   - after a chaining whose entry has the anchor mapping class on, a
//     class-on duty owes the mapping on the new head (6980) where nothing
//     was issued on it, or where the chain and the tuple were issued under
//     different community anchors (6985); its lineage starts at the
//     chain's earliest anchor (2285). The duty respects lagging (6595):
//     a lagging relationship gets it when it ceases to lag (2850)
//   - at a chaining, the class duties owed on the chain and on the
//     appended relationship (class-on, re-issue, profile) move to the
//     chain under the entry that takes its verifications (2146); several
//     re-issues become one, the most urgent awaited head kept; a class off
//     toward that entry drops its duties (trust/duties.ts moveDuties, the
//     follow rule)
//   - 6465 (the profile on the new head after a chaining): the chaining
//     opens the profile's class-on duty on the chain (trust/duties.ts
//     afterChain), which trust/profile.ts delivers
//   - the class duties of both relationships move to the chain and the
//     follow rule runs over the chaining (trust/duties.ts)
//
// Open point for Trust 0.32 (found by the invariants generator, seed 5 and
// 50; reproduced in test/trust-continuity.test.mjs "one-sided chaining"):
// concurrent re-encounters of one pair race for one prior and leave the
// two holders with different chains. Exact sequence, two fresh pairs x
// and y of A and C, created before either chained, C the record side of
// x, A of y (isRecordSide per fresh pair):
//   1. the probes cross; C, record side of x, matches A's probe on x and
//      chooses its prior (the original tuple, the first match still an
//      active head, 6910), issuing its choice without chaining (follow-up
//      14); A, record side of y, does the same for y. The two choices
//      cross: A chains x on verifying C's (6900, 6220), C chains y on A's
//   2. the reports and alignments follow: A's alignment on x reaches C,
//      the record side of x, naming the prior it chose; its prior is in
//      C's frozen prior-candidate set of x (6960 passes on the snapshot),
//      but C's original tuple is no longer an active head: y took it.
//      Nothing in 6.4 or 6a.4 says onto what C appends; this library
//      refuses it (validation-failed, ref 6900), symmetrically at A for y.
//      Since follow-up 17 the refusal comes earlier, ref 6960: C's chaining
//      of y put y in the original's place in x's candidates (and A's of x
//      in y's), and each record side's re-choice on its own head meets a
//      counterpart already chained onto the original. The race stays
//   3. end state: A's chain is original→x, C's is original→y; C keeps x,
//      A keeps y, as relationships of their own. x's standing mapping duty
//      never ends (6840): 6990's "chained to the record-chosen relationship,
//      or honestly unchained pending transport" is false, nothing is
//      pending. The net still puts C's r-A-x into its entry A (2145)
//   4. C rotates before anything went out on x; its anchor mapping on x
//      carries the lineage from x's own earliest anchor (2285, 6420: per
//      relationship), the new generation, so none. A holds C's earlier
//      generation on its chain, whose head is x: 6170 (an unlinked change
//      of self) refuses it on every re-issue. 6985 does not apply at C: C
//      never chained. (Had C issued on x before rotating, x's earliest
//      anchor would be the earlier generation and the segment would reach
//      A; the divergent chains and the endless duty of step 3 remain.)
// The refusal of step 2 is this library's conservative reading, which 6900
// does not state; the end state violates the progress rules 6870 and
// 6990. What 0.32 needs to decide, either:
//   (a) order competing chainings: one deterministic winner among fresh
//       pairs that choose the same prior (say the lower record anchor),
//       the loser chained after the winner on both sides, so 6960's
//       snapshot verification has a defined append target; then 6990
//       holds, and 6985 covers the loser's head; or
//   (b) widen the lineage: 6420/2285 take the earliest generation issued
//       on any relationship of the entry (2145), not of the relationship
//       — C's r-A-x and r-A are one entry, so the segment from generation
//       1 would reach A — and 6260/6990 name the unchained end state.
// C's earliestAnchor on r-A-x is right by 2285 as written (nothing
// earlier was issued on that relationship); it is the per-relationship
// scope, not the value, that leaves A without the link.
import { iso, jcs, fromB64u } from '../core.js'
import type { Json } from '../core.js'
import { digestBytes, digestDoc } from '../crypto.js'
import { withLabel, withPairNonce } from '../identity-state.js'
import { seal } from '../delivery.js'
import {
  assembleContinuityMapping, blindPrior, buildProbeChunks, continuityMacsOk, continuityMappingOk, isRecordSide, probeChunkMacOk,
  probeChunkOk, probeKeyOf, PROBE_CHUNK,
} from '../continuity.js'
import type { ContinuityMapping, ContinuityMappingBody, ProbeChunk } from '../continuity.js'
import { strictlyAscending } from '../star.js'
import { tupleByRkid } from '../receive.js'
import type { Arrival, ReceivedDocument, TaskDiscarded, TaskRefusal } from '../receive.js'
import type { AckHandler, Applied, CommandDef, DutyHandler, FailureHandler, HolderModule, OutboundDraft, PrepareCtx, Refusal, TaskHandler } from '../engine.js'
import { triasOf } from '../state.js'
import type { ClassOnDuty, Contact, ContinuityDuty, ContinuityOut, Dec, Duty, HolderState, Millis, ReissueMappingDuty, Relationship, Tuple, TupleRef } from '../state.js'
import { emptyTuple } from '../state-builder.js'
import { withOpening } from './openings.js'
import { ADMISSION_BOUND, activeTuple, candidatesOf, entryOf, liveRel, tupleByLabel } from './state.js'
import { assembledBodies, assemblyStep, canComplete, chunkDocument, pairShared } from './star.js'
import { unite } from './unite.js'
import { isKnownDuty } from '../codec.js'
import { earlierRule, phaseOf, recognitionOf } from './recognition-holder.js'
import { applyPending, applyStart, prepareStart, recognitionOpening } from './recognition-begin.js'
import type { StartPrep } from './recognition-begin.js'
import { CONTINUITY_MAPPING_2_TYPE, RECOGNITION_DUTY, issuedFor, mapping2Ack, mapping2Failed, mapping2Task, missingAnchors, namesOn, recognitionDuty, recognitionKeys, termsFor, withDuty, withFlightsEnded, withAlive, withForgotten, withLife, withReleased, lifeMark, withOpened, written } from './recognition-wire.js'
import type { RegisterPrep } from './recognition-wire.js'
import { plan } from './pair-register.js'
import type { Chained } from './unite.js'
import { TASK_NAMESPACE } from '../task-uri.js'

/** The registered task types of 6a (Delivery §4.4, 6810). */
export const CONTINUITY_PROBE_TYPE = TASK_NAMESPACE + 'continuity-probe/0.1'
export const CONTINUITY_MAPPING_TYPE = TASK_NAMESPACE + 'continuity-mapping/0.1'

/** How long a completed probe of the counterpart is kept on its tuple:
 *  the key retention of Delivery §7 (P90D). */
export const KEPT_PROBE_MS = 90 * 86_400_000

/** The testing module's command (./testing). */
export const NEW_TUPLE = 'continuity.newTuple'
/** The testing module's command that makes a holder keep the recognition register (./testing). */
export const RECOGNITION_BEGIN = 'recognition.begin'
/** The testing module's command that ends the earlier rule and leaves the start pending (./testing). */
export const RECOGNITION_PEND = 'recognition.pend'

const inc = (d: Dec): Dec => (BigInt(d) + 1n).toString()
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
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
const mappingDutyId = (label: string): string => `continuity:mapping:${label}`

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

/** A prior the fresh tuple `label` can still be chained onto: a tuple of
 *  another relationship, its live active head. */
const chainable = (state: Readonly<HolderState>, label: string, prior: string): boolean => {
  const p = liveHead(state, prior)
  const t = tupleByLabel(state, label)
  return p !== null && t !== null && p.rel.id !== t.rel.id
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

/** The fresh tuple's continuity flow is still open: no answered
 *  issuance, and something chosen, reported, owed or not yet probed. */
const flowOpen = (t: Readonly<Tuple>): boolean =>
  !t.continuityOut.aligned && (t.continuityOut.chosen !== null || t.continuityIn.recordPrior !== null || t.continuityOut.reported !== null ||
    t.continuityOut.due !== null || !t.probeOut.done || t.probeIn.hwm === '0')

/** The own rkids of deactivated prior tuples that a live fresh tuple with
 *  an open flow still names (2300, 6200): their keys verify mac1 (6970)
 *  and issue it, so tick keeps them (engine keepKeys). */
export function continuityKeys (state: Readonly<HolderState>, when: Millis): string[] {
  // a holder that keeps the recognition register keeps the keys its register counts as there
  // (trust/recognition-wire.ts): no flow of 0.31 runs on it
  if (recognitionOf(state) !== null) return recognitionKeys(state, when)
  // while the start is pending: the key of every held tuple, whatever leads. The start reads a kept probe with
  // the key of its tuple and issues a mapping with both ends of a pair; a key let go before it is lost to it
  if (!earlierRule(state)) return Object.values(state.relationships).flatMap((r) => r.tuples.map((t) => t.rkid))
  const out = new Set<string>()
  let byLabel: Map<string, Tuple> | null = null       // every tuple by its own label, once per call
  for (const rel of Object.values(state.relationships)) {
    if (!liveRel(rel)) continue
    const t = activeTuple(rel)!
    if (!t.priorCandidates.length || !flowOpen(t)) continue
    if (!byLabel) {
      byLabel = new Map()
      for (const r of Object.values(state.relationships)) for (const x of r.tuples) byLabel.set(x.ownPairLabel, x)
    }
    for (const pc of t.priorCandidates) {
      const p = byLabel.get(pc.ownPairLabel)
      if (p && p.deactivated) out.add(p.rkid)
    }
  }
  return [...out]
}

/** The own pair label of the prior-candidate entry whose counterpart anchor is `anchor` (6960). */
const priorOf = (t: Readonly<Tuple>, anchor: string): TupleRef | undefined =>
  t.priorCandidates.find((pc) => pc.counterpartAnchor === anchor && pc.counterpartAnchor !== t.counterpartAnchor && pc.ownPairLabel !== t.ownPairLabel)

/** The counterpart anchors a prior candidate answers a probe for (6800):
 *  its own and those it replaced in this tuple's own flow (follow-up 17,
 *  `replaces`): a probe built before the counterpart's substitution still
 *  blinds the replaced prior's anchor. Never the chain's other deactivated
 *  tuples: a tuple opened after a chaining matches its frozen candidates
 *  only, so an old pair anchor discloses no current one (Codex I). */
const standsFor = (pc: Readonly<TupleRef>): string[] => [pc.counterpartAnchor, ...(pc.replaces ?? [])]

/** Whether the last issuance still stands (6840, 6850, 6860), and the
 *  record side's view of it. */
function issuanceStands (t: Readonly<Tuple>, record: boolean): boolean {
  const o = t.continuityOut
  if (o.body === null) return false
  if (record) return !o.aligned
  if (t.continuityIn.recordPrior === null) return true          // the match report, until the choice is verified
  const chosen = priorOf(t, t.continuityIn.recordPrior)?.ownPairLabel
  return o.align && o.reported === chosen && !o.aligned          // the alignment, until its delivery completes
}

/** The record side of a tuple, read from its last issuance or its prior state. */
const recordOf = (t: Readonly<Tuple>): boolean | null => {
  if (t.continuityOut.chosen !== null) return true
  if (t.continuityOut.reported !== null || t.continuityIn.recordPrior !== null) return false
  return null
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
  const heads = state.entryOrder.heads
  // (the prior candidates of the earlier rule's flow; a holder that keeps the recognition register, or whose
  // start is pending, writes none)
  const priorCandidates: TupleRef[] = !earlierRule(state) ? [] : Object.values(state.relationships)
    .filter((r) => liveRel(r))
    .sort((a, b) => (heads.indexOf(a.id) - heads.indexOf(b.id)) || cmp(a.id, b.id))
    .map((r) => activeTuple(r)!)
    .map((t) => ({ ownPairLabel: t.ownPairLabel, counterpartAnchor: t.counterpartAnchor }))
  // the candidates as the tuple is opened are not written into it: they follow from the holder's openings
  // (trust/openings.ts). A holder that keeps the recognition register writes no prior-candidate set either:
  // that is the list of the earlier rule's flow, which does not run on it, and its probe names the candidates
  const { candidates: _, ...tuple } = emptyTuple({
    ownPairLabel: i.ownPairLabel, counterpartAnchor: i.counterpartAnchor, counterpartKeyAgreement: i.counterpartKeyAgreement, rkid,
    entryId: i.contactId, priorCandidates,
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

// ── the chaining (6220–6250, 2145, 2280, 2285, 6610) ───────────────────

/**
 * The chain append (6220): the fresh tuple `label` becomes the active head
 * of the chain whose active head `prior` is, atomically with that prior's
 * deactivation; chain state carries, tuple state does not (6250): the
 * union of the two relationships under the chain's id, the fresh tuple
 * leading (trust/unite.ts). Returns `already` where this very append is
 * done (6230), `taken` where the prior is no longer chainable.
 */
export function chainTuple (state: Readonly<HolderState>, label: string, prior: string, bound: bigint): Chained | 'already' | 'taken' {
  const fresh = tupleByLabel(state, label)
  const pr = tupleByLabel(state, prior)
  if (!fresh || !pr) return 'taken'
  if (fresh.rel.id === pr.rel.id) return fresh.rel.activeHead === label && pr.tuple.deactivated ? 'already' : 'taken'
  // a strand absorbs no second one (2220): the fresh tuple's relationship is just this tuple
  if (fresh.rel.tuples.length !== 1 || !liveRel(fresh.rel) || fresh.rel.activeHead !== label) return 'taken'
  if (!liveRel(pr.rel) || pr.rel.activeHead !== prior) return 'taken'
  const u = unite(state, pr.rel.id, fresh.rel.id, label, bound)
  // spec follow-up 17 (2300): the new head takes the prior's place in every other unchained flow
  return { ...u, state: substitutePrior(u.state, prior, label) }
}

/**
 * Candidate substitution (spec follow-up 17, 2300): `prior` was just
 * deactivated as the prior of a chaining whose new head is `head`, a tuple
 * verified chained onto it (mac1 under the prior's key, 6970). Every other
 * fresh tuple not yet chained whose prior-candidate set names `prior` gets
 * `head` in its place (same position, a duplicate dropped), and what its
 * flow held about `prior` is re-targeted to `head`, a fresh issuance under
 * the next revision through the mapping duty: the record side's choice is
 * owed again naming `head` (chainable now), the non-record side's report or
 * alignment likewise, the frozen record prior (6290) follows to `head`'s
 * counterpart anchor. The head's entry records in `replaces` the anchors
 * it stands for in this flow (standsFor). Transitive by construction: a chaining onto `head`
 * later substitutes again. Pure: the state only, the duties written into it.
 */
export function substitutePrior (state: HolderState, prior: string, head: string): HolderState {
  const h = tupleByLabel(state, head)
  const p = tupleByLabel(state, prior)
  if (!h || !p) return state
  const sub = (l: string): string => (l === prior ? head : l)
  let next = state
  for (const rel of Object.values(state.relationships)) {
    if (!liveRel(rel) || rel.tuples.length !== 1) continue                        // a strand absorbs no second one (2220)
    const t = rel.tuples[0]
    if (t.ownPairLabel === head || !t.priorCandidates.some((pc) => pc.ownPairLabel === prior)) continue
    // the head in the prior's place, standing for whatever the prior stood for in this flow and for
    // the prior, oldest first (transitive); a head already in the set keeps the first position
    const pc0 = t.priorCandidates.find((pc) => pc.ownPairLabel === prior)!
    const into: TupleRef = { ownPairLabel: head, counterpartAnchor: h.tuple.counterpartAnchor }
    const replaces = new Set<string>()
    for (const pc of t.priorCandidates) if (pc.ownPairLabel === prior || pc.ownPairLabel === head) for (const a of [...(pc.replaces ?? []), pc.counterpartAnchor]) replaces.add(a)
    replaces.delete(into.counterpartAnchor)
    if (replaces.size) into.replaces = [...replaces]
    const priorCandidates: TupleRef[] = []
    for (const pc of t.priorCandidates) {
      const x = pc.ownPairLabel === prior || pc.ownPairLabel === head ? into : pc
      if (!priorCandidates.some((y) => y.ownPairLabel === x.ownPairLabel)) priorCandidates.push(x)
    }
    const o = t.continuityOut
    const rp = t.continuityIn.recordPrior
    let due: Tuple['continuityOut']['due'] = o.due === null ? null
      : o.due.kind === 'choice' ? { kind: 'choice', prior: sub(o.due.prior), alts: [...new Set(o.due.alts.map(sub))].filter((x) => x !== sub(o.due!.prior)) }
      : { kind: o.due.kind, prior: sub(o.due.prior) }
    // the record side re-chooses: its choice on the prior is owed again, on the head
    let chosen = o.chosen
    if (chosen === prior) { chosen = null; due = { kind: 'choice', prior: head, alts: [] } }
    // the non-record side re-reports, or re-aligns, naming the head
    if (o.reported === prior && due === null) due = { kind: rp !== null ? 'align' : 'report', prior: head }
    const recordPrior = rp === pc0.counterpartAnchor ? into.counterpartAnchor : rp
    next = withTuple(next, t.ownPairLabel, (x) => ({
      ...x, priorCandidates, continuityIn: { ...x.continuityIn, recordPrior }, continuityOut: { ...x.continuityOut, chosen, due },
    }))
    if (due !== null && (chosen !== o.chosen || due.kind !== o.due?.kind || due.prior !== o.due.prior)) next = owe(next, t.ownPairLabel, rel.id)
  }
  return next
}

// ── issuing a continuity mapping (6880, 6300) ──────────────────────────

/** A continuity mapping prepared on the fresh tuple `label` naming the
 *  own anchor of tuple `prior`. */
interface Issue {
  label: string
  prior: string
  baseRev: Dec
  rev: Dec
  body: ContinuityMappingBody
  proof: ContinuityMapping['proof']
  outbound: OutboundDraft
}

/** Seal a continuity-mapping/0.1 document on tuple `t`. */
async function mappingDocument (ctx: PrepareCtx, t: Readonly<Tuple>, contactId: string, own: string, m: ContinuityMapping): Promise<OutboundDraft> {
  const S = ctx.crypto.subtle
  const threadId = ctx.entropy.id('thread.id')
  const doc = { id: ctx.entropy.id('doc.id'), type: CONTINUITY_MAPPING_TYPE, issuer: own, recipient: t.counterpartAnchor, threadId, issuedAt: iso(ctx.when), payload: m as unknown as Json }
  const envelope = await seal(doc, t.counterpartKeyAgreement, { ephSeed: ctx.entropy.bytes('seal.eph', 32), nonce: ctx.entropy.bytes('seal.nonce', 12) }, S)
  return { digest: await digestDoc(doc, S), envelope, type: CONTINUITY_MAPPING_TYPE, threadId, recipient: { contactId, rkid: t.rkid, keyAgreement: t.counterpartKeyAgreement } }
}

/** Prepare the next revision of the tuple's continuity mapping naming `prior` (6300). */
async function prepareIssue (ctx: PrepareCtx, label: string, prior: string): Promise<Issue | null> {
  const st = ctx.snapshot
  const at = tupleByLabel(st, label)
  const pr = tupleByLabel(st, prior)
  if (!at || !pr) return null
  const t = at.tuple
  const rev = inc(t.continuityOut.rev)
  if (BigInt(rev) > ADMISSION_BOUND) return null                                  // the scope suspends (2.1, 6870)
  const shNew = await pairShared(ctx, t)
  const shPrior = await pairShared(ctx, pr.tuple)
  if (!shNew || !shPrior) return null
  const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
  const body: ContinuityMappingBody = {
    type: 'continuity-mapping@1', prior: (await ctx.keys.anchorOf(pr.tuple.ownPairLabel)).anchor, next: own, to: t.counterpartAnchor,
    revision: rev, issuedAt: iso(ctx.when),
  }
  const m = await assembleContinuityMapping(body, shPrior, shNew, ctx.crypto.subtle)
  const contactId = entryOf(st, at.rel)?.id ?? at.rel.contactId
  return { label, prior, baseRev: t.continuityOut.rev, rev, body, proof: m.proof, outbound: await mappingDocument(ctx, t, contactId, own, m) }
}

/** Commit an issuance on the state it lands on: revision and body in one
 *  step (6300), the recipient's current entry; null where the scope moved. */
function commitIssue (state: HolderState, p: Issue, set: (o: ContinuityOut) => Partial<ContinuityOut>): { state: HolderState, outbound: OutboundDraft } | null {
  const at = tupleByLabel(state, p.label)
  if (!at || at.tuple.continuityOut.rev !== p.baseRev) return null
  const next = withTuple(state, p.label, (t) => ({
    ...t,
    continuityOut: {
      ...t.continuityOut, rev: p.rev, body: p.body as unknown as Json, proof: p.proof as unknown as Json, sent: [p.outbound.digest], due: null,
      align: t.continuityIn.recordPrior !== null, ...set(t.continuityOut),
    },
  }))
  const after = tupleByLabel(next, p.label)!
  const contactId = entryOf(next, after.rel)?.id ?? p.outbound.recipient.contactId
  return { state: next, outbound: { ...p.outbound, recipient: { ...p.outbound.recipient, contactId } } }
}

/** The standing mapping duty of the tuple (6840, 6850), in the state:
 *  opened (or restarted) at an issuance; its first run schedules the
 *  resend after the backoff. */
const openMapping = (state: HolderState, label: string, relId: string, when: Millis): HolderState =>
  ({ ...state, duties: { ...state.duties, [mappingDutyId(label)]: { kind: 'continuity', v: 1, id: mappingDutyId(label), relId, tuple: label, step: 'mapping', attempt: 1, lastAt: when } } })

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

/**
 * The record side's choice (6900, 6910): the first prepared prior still
 * chainable is issued; where none was prepared but some match is still
 * chainable, the choice is owed (due). It chains with the issuance only on
 * `evidence`: a verified mapping of the counterpart under the prior
 * relationship's key (mac1, 6970), its match report naming that prior. A
 * probe hit alone proves only that the counterpart knows the prior's
 * anchor and shares the fresh tuple's key, never that it holds the prior
 * relationship (spec follow-up 14, header): on a hit the choice is issued
 * and stands as a candidate until that mapping arrives (mappingTask).
 */
function choose (state: HolderState, label: string, matches: readonly string[], issues: readonly Issue[], bound: bigint, when: Millis, evidence: boolean): Applied {
  for (const p of issues) {
    if (!chainable(state, label, p.prior)) continue
    const c = evidence ? chainTuple(state, label, p.prior, bound) : null
    if (typeof c === 'string') continue
    const i = commitIssue(c ? c.state : state, p, () => ({ chosen: p.prior }))
    if (!i) continue
    const after = tupleByLabel(i.state, label)!
    const opened = openMapping(i.state, label, after.rel.id, when)
    return c ? { state: opened, outbound: [i.outbound], events: c.events, duties: c.duties, renames: c.renames } : { state: opened, outbound: [i.outbound] }
  }
  const viable = matches.filter((m) => chainable(state, label, m))
  // every candidate gone: an owed choice dies, honestly unchained (6990)
  if (!viable.length) return { state: withTuple(state, label, (t) => (t.continuityOut.due?.kind === 'choice' ? { ...t, continuityOut: { ...t.continuityOut, due: null } } : t)) }
  const at = tupleByLabel(state, label)!
  const s = withTuple(state, label, (t) => ({ ...t, continuityOut: { ...t.continuityOut, due: { kind: 'choice', prior: viable[0], alts: viable.slice(1) } } }))
  return { state: owe(s, label, at.rel.id) }
}

/** A production owed: the mapping duty, due at once. */
const owe = (state: HolderState, label: string, relId: string): HolderState => {
  const id = mappingDutyId(label)
  const fresh: ContinuityDuty = { kind: 'continuity', v: 1, id, relId, tuple: label, step: 'mapping' }
  const { dueAt: _, ...cur } = (Object.hasOwn(state.duties, id) ? state.duties[id] : fresh) as ContinuityDuty
  return { ...state, duties: { ...state.duties, [id]: cur } }
}

/** The non-record side's match report or alignment (6930): issued, or owed. */
function issueOrOwe (state: HolderState, label: string, prior: string, issue: Issue | null, kind: 'report' | 'align', when: Millis): Applied {
  const at = tupleByLabel(state, label)!
  const i = issue && issue.prior === prior ? commitIssue(state, issue, () => ({ reported: prior, aligned: false })) : null
  if (i) return { state: openMapping(i.state, label, at.rel.id, when), outbound: [i.outbound] }
  const s = withTuple(state, label, (t) => ({ ...t, continuityOut: { ...t.continuityOut, due: { kind, prior } } }))
  return { state: owe(s, label, at.rel.id) }
}

const merge = (a: Applied, b: Applied): Applied => ({
  state: b.state,
  outbound: [...(a.outbound ?? []), ...(b.outbound ?? [])],
  events: [...(a.events ?? []), ...(b.events ?? [])],
  duties: [...(a.duties ?? []), ...(b.duties ?? [])],
  renames: [...(a.renames ?? []), ...(b.renames ?? [])],
})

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
  // 6730, 6740: the own pair anchors of the prior-candidate set, never the fresh tuple's
  const priors: string[] = []
  // (a holder that keeps the recognition register names the candidates of the tuple, by the openings)
  // of those, the ones still held: a candidate that left with its relationship is history and is named to nobody.
  // (The earlier rule names its prior candidates as it did, Trust 6730: a holder without the register is not
  // changed here.)
  const named = earlierRule(st) ? t.priorCandidates.map((pc) => pc.ownPairLabel) : ((held) => candidatesOf(st, t).filter((l) => held.has(l)))(new Set(Object.values(st.relationships).flatMap((r) => r.tuples.map((x) => x.ownPairLabel))))
  for (const l of named) if (l !== t.ownPairLabel) priors.push((await ctx.keys.anchorOf(l)).anchor)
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

type MappingWork =
  | { kind: 'choice', baseRev: Dec, issues: Issue[] }
  | { kind: 'report' | 'align', baseRev: Dec, issue: Issue | null }
  | { kind: 'resend', baseRev: Dec, outbound: OutboundDraft }

async function prepareMappingWork (ctx: PrepareCtx, label: string): Promise<MappingWork | null> {
  const st = ctx.snapshot
  const at = liveHead(st, label)
  if (!at) return null
  const t = at.tuple
  const o = t.continuityOut
  if (o.due?.kind === 'choice') {
    const issues: Issue[] = []
    for (const p of [o.due.prior, ...o.due.alts]) {
      if (!chainable(st, label, p)) continue
      const i = await prepareIssue(ctx, label, p)
      if (i) issues.push(i)
    }
    return { kind: 'choice', baseRev: o.rev, issues }
  }
  if (o.due) return { kind: o.due.kind, baseRev: o.rev, issue: await prepareIssue(ctx, label, o.due.prior) }
  if (o.body === null || o.proof === null) return null
  // 6840: the same artifact under the same revision, in a new document
  const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
  const m = { body: o.body, proof: o.proof } as unknown as ContinuityMapping
  return { kind: 'resend', baseRev: o.rev, outbound: await mappingDocument(ctx, t, entryOf(st, at.rel)?.id ?? at.rel.contactId, own, m) }
}

function continuityDuty (bound: bigint): DutyHandler<ProbeIssue | MappingWork | null> {
  return {
    v: 1,
    prepare: (ctx, duty) => {
      const d = duty as ContinuityDuty
      if (d.step === 'probe') return prepareProbe(ctx, d.tuple)
      // with the recognition register nothing is prepared for a mapping 0.1: no key is asked for one and no
      // entropy drawn, so a port that fails for it cannot fail the resume
      return !earlierRule(ctx.snapshot) ? Promise.resolve(null) : prepareMappingWork(ctx, d.tuple)
    },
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
      if (!earlierRule(state)) return { state: state as HolderState }
      const w = p as MappingWork | null
      const o = t.continuityOut
      if (w === null) return o.due || issuanceStands(t, recordOf(t) ?? false) ? { ok: false, code: 'no-own-channel' } : { state: state as HolderState }
      if (o.rev !== w.baseRev) return 'not-due'
      if (w.kind === 'choice') {
        if (o.chosen !== null || o.due?.kind !== 'choice') return { state: withTuple(state, d.tuple, (x) => ({ ...x, continuityOut: { ...x.continuityOut, due: null } })) }
        // prepared before a substitution re-targeted it (follow-up 17): prepared again
        const owed = [o.due.prior, ...o.due.alts]
        if (w.issues.length && !w.issues.some((i) => owed.includes(i.prior))) return 'not-due'
        const r = choose(state as HolderState, d.tuple, [o.due.prior, ...o.due.alts], w.issues, bound, when, false)
        if (r.outbound?.length) return { ...r, duties: [...(r.duties ?? []), again(1)] }
        // still owed (no key for any candidate): the duty stays; else every candidate is gone
        return tupleByLabel(r.state, d.tuple)!.tuple.continuityOut.due ? { ok: false, code: 'no-own-channel' } : { state: r.state }
      }
      if (w.kind === 'report' || w.kind === 'align') {
        if (o.due?.kind !== w.kind) return { state: state as HolderState }
        // 6860: a match report after the record side's choice is never sent
        if (w.kind === 'report' && t.continuityIn.recordPrior !== null) return { state: withTuple(state, d.tuple, (x) => ({ ...x, continuityOut: { ...x.continuityOut, due: null } })) }
        if (!w.issue) return { ok: false, code: 'no-own-channel' }
        // prepared before a substitution re-targeted it (follow-up 17): prepared again
        if (w.issue.prior !== o.due.prior) return 'not-due'
        const i = commitIssue(state as HolderState, w.issue, () => ({ reported: w.issue!.prior, aligned: false }))
        return i ? { state: i.state, outbound: [i.outbound], duties: [again(1)] } : 'not-due'
      }
      // the resend (6840): while the issuance stands, after the backoff,
      // unless a document of it is still with the outbox
      const record = recordOf(t)
      if (record === null || !issuanceStands(t, record)) return { state: state as HolderState }
      if (when < nextAt(d, ctx.backoff) || o.sent.some((x) => pending(state, x))) return { state: state as HolderState, duties: [again(Math.max(1, attempt), false)] }
      const resend = (w as Extract<MappingWork, { kind: 'resend' }>).outbound
      return {
        state: withTuple(state, d.tuple, (x) => ({ ...x, continuityOut: { ...x.continuityOut, sent: [...x.continuityOut.sent, resend.digest] } })),
        outbound: [resend], duties: [again(attempt + 1)],
      }
    },
  }
}

const delivered = (state: Readonly<HolderState>, digest: string): boolean =>
  Object.hasOwn(state.outbox, digest) && triasOf(state.outbox[digest]) === 'delivered'

/** Still with the outbox: neither delivered nor failed. */
const pending = (state: Readonly<HolderState>, digest: string): boolean =>
  Object.hasOwn(state.outbox, digest) && triasOf(state.outbox[digest]) !== 'delivered' && triasOf(state.outbox[digest]) !== 'failed'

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

/** The alignment delivered: its duty ends (6850). */
const mappingAck: AckHandler = (state, ref) => {
  // once the earlier rule has ended the acknowledgement of a mapping 0.1 completes its delivery and nothing else
  if (!earlierRule(state)) return { state: state as HolderState }
  const at = tupleByRkid(state, state.outbox[ref].recipient.rkid)
  if (!at || !at.tuple.continuityOut.sent.includes(ref)) return { state: state as HolderState }
  const t = at.tuple
  const rp = t.continuityIn.recordPrior
  // only the alignment's own documents (this issuance's `sent`) complete it
  if (rp === null || !t.continuityOut.align || t.continuityOut.reported !== priorOf(t, rp)?.ownPairLabel) return { state: state as HolderState }
  const next = withTuple(state, t.ownPairLabel, (x) => ({ ...x, continuityOut: { ...x.continuityOut, aligned: true } }))
  return { state: t.continuityOut.due ? next : dropDuty(next, mappingDutyId(t.ownPairLabel)) }
}

/** A failed mapping that still stands: the resend is due at once (6840). */
const mappingFailed: FailureHandler = (state, ref, when, { backoff }) => {
  // once the earlier rule has ended a failed mapping 0.1 is not sent again
  if (!earlierRule(state)) return { state: state as HolderState }
  const at = tupleByRkid(state, state.outbox[ref].recipient.rkid)
  if (!at || !liveHead(state, at.tuple.ownPairLabel)) return { state: state as HolderState }
  const t = at.tuple
  const record = recordOf(t)
  if (!t.continuityOut.sent.includes(ref) || record === null || !issuanceStands(t, record)) return { state: state as HolderState }
  if (t.continuityOut.sent.some((x) => pending(state, x))) return { state: state as HolderState }
  const label = t.ownPairLabel
  return { state: dueOnFailure(state as HolderState, { kind: 'continuity', v: 1, id: mappingDutyId(label), relId: at.rel.id, tuple: label, step: 'mapping', attempt: 1 }, when, backoff) }
}

// ── reception: continuity-probe/0.1 (6a.2) ─────────────────────────────

type ProbePlan =
  | { kind: 'repeat' }
  | { kind: 'hold', label: string, assembly: NonNullable<Tuple['probeIn']['assembly']> }
  | { kind: 'discard', label: string, probe: Dec, reason: 'resource-limit' | 'rejected', ref: string }
  | { kind: 'complete', label: string, probe: Dec, blinded: string[], matches: string[], record: boolean, issues: Issue[], recognition?: RegisterPrep }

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
      // 6800: the counterpart anchors of the own prior-candidate set, never the fresh tuple's
      // a holder that keeps the recognition register: the probe is kept as it completed (apply), and what it hits
      // is the rule's to say over the register. Here, with the keys: the held tuples the probe names, the event
      // `probe`, and the mapping 0.2 for every hit the register takes on by it. No choice, no report and no
      // mapping 0.1 follows
      const rec = recognitionOf(st)
      if (rec !== null) {
        const anchors = { ...rec.anchors, ...(await missingAnchors(ctx, rec)) }
        // (the secret of this tuple was agreed above for the chunk's MAC: its names can be read)
        const event = { kind: 'probe' as const, on: label, names: (await namesOn(ctx, st, rec, anchors, label, union)) ?? [] }
        const issued = await issuedFor(ctx, st, anchors, plan(rec.register, event, arrival.when, termsFor(st, anchors)), arrival.when, { [label]: union })
        return { kind: 'complete', label, probe: body.probe, blinded: union, matches: [], record: false, issues: [], recognition: { anchors, event, issued } }
      }
      // while the start is pending the probe is kept as it completed and nothing follows from it: the start reads
      // it (trust/recognition-begin.ts). No candidate is matched, no key of one is asked for
      if (!earlierRule(st)) return { kind: 'complete', label, probe: body.probe, blinded: union, matches: [], record: false, issues: [] }
      const inUnion = new Set(union)
      const matches: string[] = []
      for (const pc of t.priorCandidates) {
        if (pc.ownPairLabel === label || pc.counterpartAnchor === t.counterpartAnchor) continue
        for (const a of standsFor(pc)) {
          if (inUnion.has(await blindPrior(k, a, S))) { matches.push(pc.ownPairLabel); break }
        }
      }
      const record = isRecordSide(own, t.counterpartAnchor)
      const issues: Issue[] = []
      const o = t.continuityOut
      if (matches.length && record && o.chosen === null) {
        for (const m of matches) {
          if (!chainable(st, label, m)) continue
          const i = await prepareIssue(ctx, label, m)
          if (i) issues.push(i)
        }
      } else if (matches.length && !record && o.reported === null && t.continuityIn.recordPrior === null) {
        const m = matches.find((x) => chainable(st, label, x)) ?? matches[0]
        const i = await prepareIssue(ctx, label, m)
        if (i) issues.push(i)
      }
      return { kind: 'complete', label, probe: body.probe, blinded: union, matches, record, issues }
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
      if (!p.matches.length) return { state: next }                                 // 6260: honestly a new relationship
      const t = tupleByLabel(next, p.label)!.tuple
      if (p.record) {
        if (t.continuityOut.chosen !== null) return { state: next }
        return choose(next, p.label, p.matches, p.issues, bound, arrival.when, false)
      }
      if (t.continuityOut.reported !== null || t.continuityIn.recordPrior !== null) return { state: next }
      const m = p.issues[0]?.prior ?? p.matches.find((x) => chainable(next, p.label, x)) ?? p.matches[0]
      return issueOrOwe(next, p.label, m, p.issues[0] ?? null, 'report', arrival.when)
    },
  }
}

// ── reception: continuity-mapping/0.1 (6a.4) ───────────────────────────

interface MappingPlan {
  label: string
  /** the prior tuple the mapping's `prior` names (6960) */
  prior: string
  /** the sender is the record side (2290) */
  senderRecord: boolean
  /** the own anchor of the prior tuple: what an aligned mapping names */
  ownPrior: string
  /** the issuance the verification triggers: the alignment (non-record)
   *  or the choice the match report informs (record) */
  issue: Issue | null
}

function mappingTask (bound: bigint): TaskHandler<ContinuityMapping, MappingPlan> {
  return {
    proof: 'absent',
    // only the earlier rule takes the mapping 0.1: to a holder that keeps the recognition register, or whose start
    // is pending, it is an unknown type, no ack
    applies: (state) => earlierRule(state),
    // step 1 (6940): the schema and a calendar-valid issuedAt
    decode: (payload) => (continuityMappingOk(payload) ? payload as ContinuityMapping : refuse('malformed', 'RLTP-TRU-6940')),
    async prepare (ctx, doc, arrival) {
      if ((doc.ceremony as { enactment?: unknown } | undefined)?.enactment !== undefined) return refuse('validation-failed')
      const st = ctx.snapshot
      const at = arrivalTuple(st, arrival.rkid)
      if (!at) return refuse('validation-failed', 'RLTP-TRU-6240')
      const t = at.tuple
      const b = doc.payload.body
      const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
      // steps 2 and 3 (6950): the tuple it arrived on
      if (b.to !== own || b.next !== t.counterpartAnchor) return refuse('validation-failed', 'RLTP-TRU-6950')
      // step 4 (6960): prior in the frozen prior-candidate set (6200)
      const pc = priorOf(t, b.prior)
      const pr = pc && tupleByLabel(st, pc.ownPairLabel)
      if (!pc || !pr) return refuse('validation-failed', 'RLTP-TRU-6960')
      // step 5 (6970): both secrets non-zero, mac1 under the prior relationship's, mac2 under the new
      const shNew = await pairShared(ctx, t)
      const shPrior = await pairShared(ctx, pr.tuple)
      if (!shNew || !shPrior || !(await continuityMacsOk(doc.payload, shPrior, shNew, ctx.crypto.subtle))) return refuse('validation-failed', 'RLTP-TRU-6970')
      const senderRecord = isRecordSide(b.next, own)
      const ownPrior = (await ctx.keys.anchorOf(pc.ownPairLabel)).anchor
      const o = t.continuityOut
      let issue: Issue | null = null
      // the alignment (6930): a new issuance under the next revision, even
      // where an earlier report already named this relationship
      if (senderRecord && !(o.align && o.reported === pc.ownPairLabel)) issue = await prepareIssue(ctx, t.ownPairLabel, pc.ownPairLabel)
      if (!senderRecord && o.chosen === null && chainable(st, t.ownPairLabel, pc.ownPairLabel)) issue = await prepareIssue(ctx, t.ownPairLabel, pc.ownPairLabel)
      return { label: t.ownPairLabel, prior: pc.ownPairLabel, senderRecord, ownPrior, issue }
    },
    // step 6 (6970): the revision rule with the record freeze, and what follows
    apply (state, prepared, doc, arrival): Applied | TaskRefusal {
      const at = arrivalTuple(state, arrival.rkid)
      if (!at) return refuse('validation-failed', 'RLTP-TRU-6240')
      const p = prepared.value
      const t = at.tuple
      const b = doc.payload.body
      const rev = BigInt(b.revision)
      const cur = BigInt(t.continuityIn.rev)
      if (rev === cur) {
        // a repeat is ignored (6270); another body under it an equivocation
        // a repeat changes nothing, not even an open duty: it answers no choice
        if (t.continuityIn.body === null || jcs(b) !== jcs(t.continuityIn.body)) return refuse('validation-failed', 'RLTP-TRU-6270')
        return { state: state as HolderState }
      }
      if (rev < cur) return refuse('validation-failed', 'RLTP-TRU-6270')
      if (p.senderRecord && t.continuityIn.recordPrior !== null && t.continuityIn.recordPrior !== b.prior) return refuse('validation-failed', 'RLTP-TRU-6290')
      let next = withTuple(state, p.label, (x) => ({
        ...x, continuityIn: { rev: b.revision, body: b as unknown as Json, recordPrior: p.senderRecord ? b.prior : x.continuityIn.recordPrior },
      }))
      if (p.senderRecord) {
        // 6900: the non-record side chains on verifying the record side's mapping
        const c = chainTuple(next, p.label, p.prior, bound)
        if (c === 'taken') return refuse('validation-failed', 'RLTP-TRU-6900')
        let out: Applied = { state: next }
        if (c !== 'already') out = { state: c.state, events: c.events, duties: c.duties, renames: c.renames }
        next = out.state
        // 6850: the report duty ends; the alignment arises in its place (6930)
        const x = tupleByLabel(next, p.label)!.tuple
        if (x.continuityOut.due?.kind === 'report') next = withTuple(next, p.label, (y) => ({ ...y, continuityOut: { ...y.continuityOut, due: null } }))
        // a higher revision of the same choice, already aligned to: nothing new
        if (x.continuityOut.align && x.continuityOut.reported === p.prior) return { ...out, state: next }
        return merge(out, issueOrOwe(next, p.label, p.prior, p.issue, 'align', arrival.when))
      }
      // the non-record side's report or alignment, verified with mac1 under the
      // prior relationship's key (6970): the evidence the record side chains on
      const x = tupleByLabel(next, p.label)!.tuple
      if (x.continuityOut.chosen === null) return choose(next, p.label, [p.prior], p.issue ? [p.issue] : [], bound, arrival.when, true)
      if (x.continuityOut.chosen !== p.prior) return { state: next }
      // the choice made on a hit: chained now (6900), once
      const c = chainTuple(next, p.label, p.prior, bound)
      if (c === 'taken') return refuse('validation-failed', 'RLTP-TRU-6900')
      const out: Applied = c === 'already' ? { state: next } : { state: c.state, events: c.events, duties: c.duties, renames: c.renames }
      // the counterpart's mapping on the chosen relationship, verified under a
      // higher revision than any it held, answers the choice (6840); the
      // report a choice was made from is not its answer
      return { ...out, state: answered(out.state, p.label) }
    },
  }
}

/** The record side's choice answered: its standing duty ends (6840). */
const answered = (state: HolderState, label: string): HolderState =>
  dropDuty(withTuple(state, label, (y) => ({ ...y, continuityOut: { ...y.continuityOut, aligned: true } })), mappingDutyId(label))

// ── what is kept, and until when ───────────────────────────────────────

/** A kept probe leaves once `when` lies after the time it completed plus
 *  KEPT_PROBE_MS; the highest completed sequence (`hwm`) stays. */
export function retainKept (state: Readonly<HolderState>, when: Millis): HolderState {
  // while the start is pending every kept probe stays: the start reads them
  if (phaseOf(state) === 'pending') return state as HolderState
  const over = (t: Readonly<Tuple>): boolean => t.probeIn.kept !== null && t.probeIn.kept.at + KEPT_PROBE_MS < when
  // one copy of the relationships however many let a probe go (a first tick after a long pause lets many)
  let relationships: HolderState['relationships'] | null = null
  for (const rel of Object.values(state.relationships)) {
    if (!rel.tuples.some(over)) continue
    relationships ??= { ...state.relationships }
    relationships[rel.id] = { ...rel, tuples: rel.tuples.map((t) => (over(t) ? { ...t, probeIn: { ...t.probeIn, kept: null } } : t)) }
  }
  if (relationships === null) return state as HolderState
  // a holder that keeps the recognition register forgets what a probe named with the probe, in the same state
  const gone = Object.values(state.relationships).flatMap((r) => r.tuples.filter(over).map((t) => t.ownPairLabel))
  return withForgotten({ ...state, relationships }, gone, when)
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
    // once the earlier rule has ended no document of its mapping is handed over, whatever engine reads the state
    // and whether it has settled it yet (a permission given before that end holds no longer)
    withholds: (state, item) => item.type === CONTINUITY_MAPPING_TYPE && !earlierRule(state),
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
    retain: (state, when) => withDuty(withFlightsEnded(retainKept(state, when), when), when),
    deadlines: keptDeadlines,
    ownRetries: [CONTINUITY_PROBE_TYPE],
    keepKeys: continuityKeys,
    tasks: { [CONTINUITY_PROBE_TYPE]: probeTask(bound, limit), [CONTINUITY_MAPPING_TYPE]: mappingTask(bound), [CONTINUITY_MAPPING_2_TYPE]: mapping2Task(bound) },
    duties: { continuity: continuityDuty(bound), [RECOGNITION_DUTY]: recognitionDuty(bound) },
    acks: { [CONTINUITY_PROBE_TYPE]: probeAck, [CONTINUITY_MAPPING_TYPE]: mappingAck, [CONTINUITY_MAPPING_2_TYPE]: mapping2Ack(bound) },
    failures: { [CONTINUITY_PROBE_TYPE]: probeFailed, [CONTINUITY_MAPPING_TYPE]: mappingFailed, [CONTINUITY_MAPPING_2_TYPE]: mapping2Failed },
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
    // the holder begins to keep the recognition register (trust/recognition-begin.ts): the empty one on a fresh
    // state, the one its state of the earlier rule starts with otherwise; a state that keeps one is left as it is
    [RECOGNITION_BEGIN]: {
      human: false,
      prepare: (ctx: PrepareCtx) => prepareStart(ctx),
      apply: (state: Readonly<HolderState>, prepared: { value: StartPrep | null }, _input: unknown, when: Millis): Applied => applyStart(state, prepared.value, when),
    } satisfies CommandDef<unknown, StartPrep | null>,
    // the earlier rule ends and the start is pending (trust/recognition-begin.ts `applyPending`); a state whose
    // phase is not `off` is left as it is
    [RECOGNITION_PEND]: {
      human: false,
      apply: (state: Readonly<HolderState>): Applied => applyPending(state),
    } satisfies CommandDef<unknown, undefined>,
  }),
})
