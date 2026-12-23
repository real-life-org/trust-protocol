// A test helper: two relationships as one, the tuple `label` leading, the relationship of `prior` staying —
// unite (trust/unite.ts) addressed by the two tuples' labels, on a state built by hand.
import { unite, tupleByLabel } from '../dist/internal.js'

export function chainTuple (state, label, prior, bound) {
  return unite(state, tupleByLabel(state, prior).rel.id, tupleByLabel(state, label).rel.id, label, bound)
}
