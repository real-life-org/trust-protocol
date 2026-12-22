// The start of the recognition register on the state a holder has
// (trust-protocol#271, step 4b-3c c-2b): a preparation with the keys and a
// commit without them. One transition for whoever begins: the testing
// command `recognition.begin` today, the migration of a holder of the
// earlier rule later.
//
// Three states it may meet:
//   - one that keeps the register: left as it is
//   - a fresh one (no relationship, contact, outbox item, effect or duty):
//     the empty register (trust/recognition-holder.ts `begun`)
//   - any other: the state of the earlier rule, carried over
//     (trust/recognition-start.ts) and upgraded in the same commit. That
//     includes a state without tuples that still holds what the earlier
//     rule left behind after a departure.
//
// What the commit of a carried start does, and nothing else:
//   1. the register: the facts the state leaves, the own pair anchor of
//      every tuple (also one whose key is gone: the rank needs it), the
//      names its kept probes list, `upgraded`, and the mapping 0.2 over
//      every chained pair and every hit of a kept probe, issued
//   2. the earlier rule's machine ends: its mapping duties leave, and
//      every mapping 0.1 of this holder that is still under way is closed
//      by the engine (`Applied.close`). What it chose, reported and
//      issued stays in the tuples as data
//   3. the probe goes out once more on every head the register names for
//      it (pair-register.ts `reprobe`): its duty stands with the first
//      sequence that fulfils it (`ContinuityDuty.from`, one above the
//      tuple's), eight heads an hour. The tuple's probe state is not
//      touched: what it sent stays in flight, what it completed stays
//      completed. The hours order the starts; a probe sent before that
//      fails makes the duty due at once
//   A duty of a version this library does not know is left as it is; where
//   one stands under an id the start needs (the probe duty of a head that is
//   to probe once more, the duty that hands the mappings over), the start
//   fails and nothing is committed: the earlier rule's machine is not ended
//   where what replaces it could not run.
//   4. the duty that hands the mappings over
// No relationship, contact or head moves by the start: the relationships
// are the object they were, and the register groups the tuples as they
// are grouped. Two contacts become one later, when a mapping is verified.

import type { Applied, PrepareCtx } from '../engine.js'
import type { ContinuityDuty, Dec, HolderState, Millis } from '../state.js'
import { isKnownDuty } from '../codec.js'
import { keptNames } from '../continuity-mapping.js'
import { triasOf } from '../state.js'
import { commit, plan } from './pair-register.js'
import type { Issued } from './pair-register.js'
import { begun, phaseOf, recognitionOf, withRecognition } from './recognition-holder.js'
import { carriedRegister, keptToName } from './recognition-start.js'
import { RECOGNITION_DUTY, issuedFor, nextHandOver, termsFor, withDuty } from './recognition-wire.js'
import { pairShared } from './star.js'

/** The task type of the earlier rule's mapping (trust/continuity.ts registers it). */
const MAPPING_1 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const HOUR: Millis = 3_600_000
/** The probes that go out once more start eight an hour: a probe is some 17,000 characters in the outbox. */
export const REPROBES_AN_HOUR = 8

/** What the preparation hands the commit; null where the state needs none (it keeps the register, or is fresh). */
export interface StartPrep { anchors: Record<string, string>, names: Record<string, string[]>, issued: Issued[] }

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const tuplesOf = (state: Readonly<HolderState>) => Object.keys(state.relationships).sort(cmp).flatMap((id) => state.relationships[id]!.tuples.map((tuple) => ({ rel: state.relationships[id]!, tuple })))

/** With the keys: the anchors, the names of the kept probes, and the mappings the upgrade takes on. Throws where a
 *  kept probe cannot be read (the key of its tuple does not answer, though it is not retired): the start is not
 *  built on a probe nobody read. */
export async function prepareStart (ctx: PrepareCtx): Promise<StartPrep | null> {
  const st = ctx.snapshot
  if (recognitionOf(st) !== null || begun(st) !== null) return null
  const held = tuplesOf(st)
  const anchors: Record<string, string> = {}
  for (const { tuple } of held) anchors[tuple.ownPairLabel] = (await ctx.keys.anchorOf(tuple.ownPairLabel)).anchor
  const names: Record<string, string[]> = {}
  for (const k of keptToName(st as HolderState)) {
    const at = held.find((x) => x.tuple.ownPairLabel === k.tuple)!
    const shared = await pairShared(ctx, at.tuple)
    if (!shared) throw new Error(`recognition: the probe kept on ${k.tuple} cannot be read, the key of the tuple does not answer`)
    const others = held.filter((x) => x.tuple.ownPairLabel !== k.tuple).map((x) => ({ id: x.tuple.ownPairLabel, counterpart: x.tuple.counterpartAnchor }))
    names[k.tuple] = await keptNames(shared, { own: anchors[k.tuple]!, counterpart: k.counterpartAnchor }, others, k.blinded, ctx.crypto.subtle)
  }
  const reg = carriedRegister(st as HolderState, names)
  if (reg === null) throw new Error('recognition: the state of the earlier rule cannot be carried over (a pair label holds a +, or two tuples share one)')
  const wants = plan(reg, { kind: 'upgraded' }, ctx.when, termsFor(st, anchors))
  return { anchors, names, issued: await issuedFor(ctx, st, anchors, wants, ctx.when) }
}

/** The duties of the state without those of the earlier rule's mapping (a duty of a version this library does
 *  not know is another library's: it stays as it is). */
const withoutMappingDuties = (state: Readonly<HolderState>): HolderState['duties'] =>
  Object.fromEntries(Object.entries(state.duties).filter(([, d]) => !(isKnownDuty(d) && d.kind === 'continuity' && d.step === 'mapping')))

/** The documents of a mapping 0.1 that are still under way: the engine ends each in the commit that names them. */
const mappingsUnderWay = (state: Readonly<HolderState>): string[] => Object.keys(state.outbox).sort(cmp).filter((d) => {
  const it = state.outbox[d]!
  return it.type === MAPPING_1 && triasOf(it) !== 'delivered' && triasOf(it) !== 'failed'
})

/** The earlier rule ends and the start is pending: the phase is `pending`, the duties of a mapping 0.1 leave, and
 *  the documents of one that are under way are ended (`close`). No key is needed and nothing is read: this is
 *  the part of the start that cannot fail. What the start reads stays as it is (the tuples, their candidates,
 *  the kept probes, the keys; `phaseOf` says what the holder does meanwhile). A state whose phase is not `off`
 *  is left as it is. */
export function applyPending (state: Readonly<HolderState>): Applied {
  if (phaseOf(state) !== 'off') return { state: state as HolderState }
  const close = mappingsUnderWay(state)
  return { state: { ...state, duties: withoutMappingDuties(state), recognition: { phase: 'pending' } }, ...(close.length ? { close } : {}) }
}

/** The commit (see the header). Throws where what was prepared is not what this state takes: the engine binds a
 *  preparation to the state it read, so that is a fault. */
export function applyStart (state: Readonly<HolderState>, prep: StartPrep | null, when: Millis): Applied {
  if (recognitionOf(state) !== null) return { state: state as HolderState }
  const fresh = begun(state)
  if (fresh !== null) return { state: fresh }
  if (prep === null) throw new Error('recognition: the start was prepared on another state')
  const reg = carriedRegister(state as HolderState, prep.names)
  if (reg === null) throw new Error('recognition: the names prepared are not those of the probes this state keeps')
  const out = commit(reg, { kind: 'upgraded' }, when, termsFor(state, prep.anchors), prep.issued)
  if (!out.ok) throw new Error('recognition: what the preparation issued is not what the start takes on')
  // 1, 2: the register; the duties of the earlier rule's mapping leave
  // (a duty of a version this library does not know is another library's: it stays as it is, here and below)
  const duties = withoutMappingDuties(state)
  // 3: the probe once more, in the order of the labels, eight an hour
  const held = tuplesOf(state)
  for (const [i, h] of [...out.reprobe].sort(cmp).entries()) {
    const at = held.find((x) => x.tuple.ownPairLabel === h)!
    const from: Dec = (BigInt(at.tuple.probeOut.seq) + 1n).toString()
    const id = `continuity:probe:${h}`
    if (Object.hasOwn(duties, id) && !isKnownDuty(duties[id]!)) throw new Error(`recognition: the start cannot begin, a duty of a version this library does not know stands where the probe of ${h} is to go out once more (${id})`)
    duties[id] = { kind: 'continuity', v: 1, id, relId: at.rel.id, tuple: h, step: 'probe', from, dueAt: when + Math.floor(i / REPROBES_AN_HOUR) * HOUR } satisfies ContinuityDuty
  }
  // 4
  const next = withDuty(withRecognition({ ...state, duties }, { register: out.register, anchors: prep.anchors }), when)
  // the earlier rule's machine is not ended where what replaces it could not run: the register has a mapping to
  // hand over, and under the id of the duty that does it stands one this library does not know
  if (nextHandOver(next, when) !== null && !(next.duties[RECOGNITION_DUTY]?.kind === RECOGNITION_DUTY && next.duties[RECOGNITION_DUTY].v === 1)) throw new Error('recognition: the start cannot begin, a duty this library does not know stands where the duty that hands the mappings over is to stand')
  // (nothing moves by the start: the relationships and contacts are the objects they were, and the register a
  // state starts with groups the tuples as its relationships hold them, each chain under its active head; the
  // rules of the commit hold both, invariants.ts)
  const close = mappingsUnderWay(state)
  return { state: next, ...(close.length ? { close } : {}) }
}
