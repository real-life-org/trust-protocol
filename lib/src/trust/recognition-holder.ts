// The recognition register in the holder's state (codec 12): the field
// `HolderState.recognition` read and set, nothing else. Nothing in the
// library uses these two functions yet (trust-protocol#271, step
// 4b-3a-2a): no path writes the field and no path reads it, and a holder
// of this version does not open a state that carries it (engine.ts). The
// codec checks the field's form (codec.ts); what ties it to the rest of
// the holder comes with the step that writes it.

import type { HolderState, RecognitionState } from '../state.js'

/** The state's recognition register with the own anchors of its tuples, or null where the state carries none. */
export function recognitionOf (state: Readonly<HolderState>): RecognitionState | null {
  return state.recognition ?? null
}

/** The state with this recognition register; the state given is left as it is. */
export function withRecognition (state: Readonly<HolderState>, recognition: RecognitionState): HolderState {
  return { ...state, recognition }
}
