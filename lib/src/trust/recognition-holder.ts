// The recognition register in the holder's state (codec 12,
// `HolderState.recognition`), and what a holder that keeps it does
// differently (trust-protocol#271, step 4b-3a-2b).
//
// The switch is the state's phase (codec 16): a holder whose state is
// `active` keeps the register and follows the rule of trust/recognition.ts,
// one whose state is `off` follows Trust 0.31 as before, one whose state
// is `pending` waits for the start (`phaseOf` below; only the testing
// command `recognition.pend` writes that phase), and nothing but the testing
// command `recognition.begin` ever writes the register into a state: the empty one
// on a fresh state, the start of the state the earlier rule left on any
// other (trust/recognition-begin.ts). The acts of a holder do not create
// it, so no state an app holds today is touched.
//
// What a holder with the register does, and what it does not yet:
//   - a tuple it opens is entered into the register in the commit that
//     opens it (trust/recognition-wire.ts `withOpened`, called by
//     openTuple): its candidates are the heads the register has at that
//     moment (R1)
//   - the continuity mapping 0.1 is not a type it takes (unknown-type), and
//     a completed probe of the counterpart is checked, assembled and kept
//     as before but matched against nothing (trust/continuity.ts)
//   - it takes the continuity mapping 0.2, unites the relationships its
//     register groups and lets the tuple the rule names lead
//     (trust/recognition-wire.ts)
//   - a departure (trust/entries.ts) takes the tuples of the relationships
//     that leave out of the register in its commit, with everything that
//     names one of them, and ends the mappings of their pairs that are
//     still under way (R15; pair-register.ts `departed`)
//   - the tick keeps the address key of a tuple that no longer leads for
//     as long as recognition needs it (trust/recognition-keys.ts), and
//     the tuple whose key it lets go is gone for the register in the same
//     commit, with the probe it kept (`withReleased`)
//   - a probe that completes is named in the register in the commit that
//     keeps it, a hit is taken on with the mapping 0.2 issued for it, and
//     a tuple opened later is read against the kept probes by the duty
//     (trust/recognition-wire.ts)
//   - the duty hands every mapping that is due over as a document of the
//     type 0.2, again after a failure and one gap; two holders with the
//     register recognise each other. A pair whose term ran out rests,
//     and a document taken from the counterpart on a tuple of its
//     relationship lets it be handed over once more (the sign of life),
//     where it is fresher than the one that last did so for the pair, by
//     what its proof covers, and not more than a day ahead of this
//     holder's clock; so does a document refused because its tuple no
//     longer leads, where its handler proves it the counterpart's
// The invariants (invariants.ts, `recognitionViolations`,
// `recognitionTransition`) hold the register against the relationships in
// every state and every commit.

import type { HolderState, Millis, Recognition, RecognitionState } from '../state.js'
import { noRegister } from './pair-register.js'

/** The term of a pair (`key-retention`, Delivery §7: P90D) and the least time between two hand-overs of one
 *  mapping. Fixed for the life of every register (pair-register.ts `Terms`). */
export const RECOGNITION_RETENTION: Millis = 90 * 86_400_000
export const RECOGNITION_GAP: Millis = 86_400_000

/** The phase of recognition in the state (codec 16): `off` (the earlier rule), `pending` (the earlier rule has
 *  ended and the start is pending), or `active` (the holder keeps the register).
 *
 *  While the start is pending the holder waits for it and loses nothing the start reads:
 *    - no mapping is taken, 0.1 or 0.2, fresh or known (an unknown type; an acknowledgement earned before stays
 *      to be fetched), none is issued, and the documents of a mapping 0.1 that were under way ended with the
 *      earlier rule (trust/recognition-begin.ts `applyPending`);
 *    - a probe that completes is kept with its sequence and acknowledged, and nothing follows from it: the
 *      start reads it;
 *    - a tuple is opened as a holder with the register opens it (no prior candidates; its probe names the
 *      candidates the openings give), since the earlier rule's flow will not run on it;
 *    - the tick lets no address key of a held tuple go and no kept probe: the start reads the probes with the
 *      keys, and issues a mapping with both ends of a pair;
 *    - a sign of life is none yet, and everything else (messages, encounters, a contact removed, transport) is
 *      as it was. */
export function phaseOf (state: Readonly<HolderState>): Recognition['phase'] {
  return state.recognition.phase
}

/** The earlier rule's machine runs on this state (the mapping 0.1, its choice, report and alignment): only while
 *  the phase is `off`. */
export const earlierRule = (state: Readonly<HolderState>): boolean => phaseOf(state) === 'off'

/** The register as the state stores it, with the own anchors of its tuples, where the phase is `active`, or null:
 *  without the phase and without the openings laid over. For the rules that compare what two states store. */
export function storedRecognitionOf (state: Readonly<HolderState>): RecognitionState | null {
  const rec = state.recognition
  if (rec.phase !== 'active') return null
  return { register: rec.register, anchors: rec.anchors }
}

/** The state's recognition register with the own anchors of its tuples where the phase is `active`, or null. */
export function recognitionOf (state: Readonly<HolderState>): RecognitionState | null {
  const rec = storedRecognitionOf(state)
  if (rec === null) return null
  // the holder's openings laid over the facts: the candidates of a tuple that keeps no list follow from them
  return { ...rec, register: { ...rec.register, facts: { ...rec.register.facts, openings: state.openings } } }
}

/** The state with this recognition register, its phase `active`; the state given is left as it is. */
export function withRecognition (state: Readonly<HolderState>, recognition: RecognitionState): HolderState {
  // (the openings are the state's own, laid over the facts by `recognitionOf`: not stored with the register)
  const { openings: _, ...facts } = recognition.register.facts
  return { ...state, recognition: { phase: 'active', register: { ...recognition.register, facts }, anchors: recognition.anchors } }
}

/** A holder begins to keep the register on a state that never held anyone: the empty one. A state that keeps
 *  one already comes back as it is; one without a register that holds a relationship or a contact, or what the
 *  earlier rule left behind after them (a document in the outbox, a completed effect, a duty), is not fresh
 *  (null): it begins as the start it gives, with the earlier rule's machine ended (trust/recognition-begin.ts). */
export function begun (state: Readonly<HolderState>): HolderState | null {
  if (recognitionOf(state) !== null) return state as HolderState
  const held = [state.relationships, state.contacts, state.outbox, state.effects, state.duties]
  if (held.some((x) => Object.keys(x).length > 0)) return null
  return withRecognition(state, { register: noRegister(), anchors: {} })
}
