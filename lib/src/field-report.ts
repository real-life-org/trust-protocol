// A report on a holder's state for the field, with no contents: fixed names and numbers only. No key, no
// identifier, no digest, no name, no text and no time of the state is in it, so that a person can copy it out of
// the app and send it to whoever looks into a fault. Two states with the same counts give the same report.
// Pure: it reads the state it is given, writes nothing and calls no port.

import { CODEC } from './codec.js'
import { stateViolations } from './invariants.js'
import type { HolderState, OpaqueHolderState } from './state.js'
import { dutyOf } from './trust/pair-register.js'
import { phaseOf, recognitionOf } from './trust/recognition-holder.js'
import { LIBRARY_VERSION } from './version.js'

/** The duty kinds a report names. A duty of any other kind (one a later version wrote: its kind is data) is
 *  counted under `other`. */
export const REPORT_DUTY_KINDS = Object.freeze(['reissue-mapping', 'class-on', 'profile', 'continuity', 'merge', 'intro-ack', 'rotation'] as const)
/** The states of a pair in the recognition register, as `dutyOf` names them. */
export const REPORT_PAIR_STATES = Object.freeze(['none', 'hit', 'sent', 'united', 'moot', 'dormant', 'lapsed'] as const)
/** The invariants `stateViolations` names. A violation under any other name is counted under `other`. */
export const REPORT_INVARIANTS = Object.freeze(['addresses', 'assembly', 'baseline', 'bindings', 'commitSeq', 'duties', 'effects', 'encounter', 'entries', 'groups', 'head', 'introductions', 'journal', 'login-goes-on', 'login-state', 'messages', 'openings', 'outbox', 'owed', 'own', 'positions', 'profile', 'recognition', 'register', 'salts', 'tuples'] as const)

export interface FieldReport {
  /** the version of the library that made the report */
  library: string
  /** the state format the library writes, and the one the state names */
  codec: { library: number, state: number }
  recognition: 'off' | 'pending' | 'active'
  counts: {
    contacts: number
    relationships: number
    /** relationships with more than one tuple */
    relationshipsOfSeveral: number
    tuples: number
    groups: number
    /** documents in the outbox */
    outbox: number
    effects: number
    /** acknowledgements kept and not yet sent, and the answers to duplicates that are due */
    acksUnsent: number
    answersDue: number
    duties: Record<typeof REPORT_DUTY_KINDS[number] | 'other', number>
    prompts: number
    rotations: number
    /** with the register (`active`): its pairs by their state */
    pairs?: Record<typeof REPORT_PAIR_STATES[number], number>
  }
  /** the rules the state breaks, by name, each with how often; empty where it breaks none */
  violations: Array<{ invariant: typeof REPORT_INVARIANTS[number] | 'other', count: number }>
}

const zero = <K extends string>(keys: readonly K[]): Record<K, number> => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>

export function fieldReport (opaque: OpaqueHolderState): FieldReport {
  // (an app holds a state only as the opaque type: of a snapshot, or of `decodeState`)
  const state = opaque as unknown as Readonly<HolderState>
  const relationships = Object.values(state.relationships)
  const acks = Object.values(state.effects).flatMap((e) => (e.ack ? [e.ack] : []))
  const duties = zero([...REPORT_DUTY_KINDS, 'other'])
  for (const d of Object.values(state.duties)) duties[(REPORT_DUTY_KINDS as readonly string[]).includes(d.kind) ? d.kind as typeof REPORT_DUTY_KINDS[number] : 'other']++
  const counts: FieldReport['counts'] = {
    contacts: Object.keys(state.contacts).length,
    relationships: relationships.length,
    relationshipsOfSeveral: relationships.filter((r) => r.tuples.length > 1).length,
    tuples: relationships.reduce((n, r) => n + r.tuples.length, 0),
    groups: Object.keys(state.groups).length,
    outbox: Object.keys(state.outbox).length,
    effects: Object.keys(state.effects).length,
    acksUnsent: acks.filter((a) => a.sent !== true).length,
    answersDue: acks.reduce((n, a) => n + (a.due?.length ?? 0), 0),
    duties,
    prompts: Object.keys(state.prompts).length,
    rotations: Object.keys(state.rotations).length,
  }
  const recognition = recognitionOf(state)
  if (recognition !== null) {
    const pairs = zero(REPORT_PAIR_STATES)
    for (const p of Object.keys(recognition.register.pairs)) pairs[dutyOf(recognition.register, p)]++
    counts.pairs = pairs
  }
  const broken = new Map<string, number>()
  for (const v of stateViolations(state)) {
    const name = (REPORT_INVARIANTS as readonly string[]).includes(v.invariant) ? v.invariant : 'other'
    broken.set(name, (broken.get(name) ?? 0) + 1)
  }
  return {
    library: LIBRARY_VERSION,
    codec: { library: CODEC, state: state.codec },
    recognition: phaseOf(state),
    counts,
    violations: [...broken].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([invariant, count]) => ({ invariant: invariant as FieldReport['violations'][number]['invariant'], count })),
  }
}
