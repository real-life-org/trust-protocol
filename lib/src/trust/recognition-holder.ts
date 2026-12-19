// The recognition register in the holder's state (codec 12,
// `HolderState.recognition`), and what a holder that keeps it does
// differently (trust-protocol#271, step 4b-3a-2b).
//
// The switch is the state: a holder whose state carries the register
// follows the rule of trust/recognition.ts, one whose state carries none
// follows Trust 0.31 as before, and nothing but the testing command
// `recognition.begin` ever writes the register into a state. The acts of a
// holder do not create it, so no state an app holds today is touched.
//
// What a holder with the register does in this step, and what it does not
// yet:
//   - a tuple it opens is entered into the register in the commit that
//     opens it (`withOpened`, called by openTuple): its candidates are the
//     heads the register has at that moment (R1)
//   - the continuity mapping 0.1 is not a type it takes (unknown-type), a
//     completed probe of the counterpart is checked, assembled and kept as
//     before but matched against nothing, and so no mapping is ever issued
//     and nothing is ever chained (trust/continuity.ts). It recognises
//     nobody yet: every relationship it holds has the one tuple it opened
//     with, until the step that takes the mapping 0.2
//   - every tuple it holds leads its relationship, so the tick keeps every
//     key as it keeps that of any active head; which keys recognition
//     needs of a tuple that no longer leads (trust/recognition-keys.ts)
//     comes with the step that first deactivates one
//   - a departure is refused (trust/entries.ts): no tuple leaves the
//     register yet
//   - the register names no probe and takes no pair on, and holds no
//     anchor: the first step that has a tuple's keys writes its own anchor,
//     and the rank of two tuples is not asked before
// The invariants (invariants.ts, `recognitionViolations`) hold each of
// these in every commit.

import type { HolderState, Millis, RecognitionState } from '../state.js'
import { commit, noRegister } from './pair-register.js'
import type { Terms } from './pair-register.js'

/** The term of a pair (`key-retention`, Delivery §7: P90D) and the least time between two hand-overs of one
 *  mapping. Fixed for the life of every register (pair-register.ts `Terms`). */
export const RECOGNITION_RETENTION: Millis = 90 * 86_400_000
export const RECOGNITION_GAP: Millis = 86_400_000

/** The terms the holder gives the register. The rank of two tuples is the order of their record anchors, and a
 *  record anchor needs the tuple's own anchor, which no step of this version writes: no relationship here has
 *  two tuples, so no head is chosen among several, and a rank asked for all the same is a fault that must not
 *  pass as an answer. */
export function termsOf (_recognition: Readonly<RecognitionState>): Terms {
  return {
    above: () => { throw new Error('recognition: the rank of two tuples was asked, and no step writes their anchors yet') },
    retention: RECOGNITION_RETENTION,
    gap: RECOGNITION_GAP,
  }
}

/** The state's recognition register with the own anchors of its tuples, or null where the state carries none. */
export function recognitionOf (state: Readonly<HolderState>): RecognitionState | null {
  return state.recognition ?? null
}

/** The state with this recognition register; the state given is left as it is. */
export function withRecognition (state: Readonly<HolderState>, recognition: RecognitionState): HolderState {
  return { ...state, recognition }
}

/** A holder begins to keep the register: the empty one, on a state that never held anyone. A state that keeps
 *  one already comes back as it is; one without a register that holds a relationship or a contact, or what the
 *  earlier rule left behind after them (a document in the outbox, a completed effect, a duty), is not taken
 *  (null). A departure removes relationships and leaves the outbox and the effect cache: a holder that began
 *  after one would send its mapping 0.1 again and answer a known one from the cache. What a holder of the
 *  earlier rule carries over is another step's (trust/recognition-start.ts). */
export function begun (state: Readonly<HolderState>): HolderState | null {
  if (recognitionOf(state) !== null) return state as HolderState
  const held = [state.relationships, state.contacts, state.outbox, state.effects, state.duties]
  if (held.some((x) => Object.keys(x).length > 0)) return null
  return withRecognition(state, { register: noRegister(), anchors: {} })
}

/** The state after the tuple `label`, just opened in it, is entered into the register (`opened`, R1), or the
 *  state as it is where it keeps none. The register names the tuple's candidates, the heads it has now; they
 *  are the labels the tuple was opened with (the active heads of the live relationships), or this throws: two
 *  lists that differ here are a holder whose relationships are not what its register says. */
export function withOpened (state: Readonly<HolderState>, label: string, when: Millis): HolderState {
  const rec = recognitionOf(state)
  if (rec === null) return state as HolderState
  const out = commit(rec.register, { kind: 'opened', tuple: label, namedBy: [] }, when, termsOf(rec), [])
  if (!out.ok || !out.register.facts.tuples.includes(label) || rec.register.facts.tuples.includes(label)) throw new Error(`recognition: the register does not take the tuple ${label} as opened`)
  let tuple: { candidates: readonly string[] } | undefined
  for (const r of Object.values(state.relationships)) for (const t of r.tuples) if (t.ownPairLabel === label) tuple = t
  const named = out.register.facts.candidates[label] ?? []
  if (!tuple || JSON.stringify(tuple.candidates) !== JSON.stringify(named)) throw new Error(`recognition: the tuple ${label} was opened with other candidates than the heads the register has`)
  return withRecognition(state, { ...rec, register: out.register })
}
