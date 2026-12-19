// own-log/root — EXPERIMENTAL. Where the records of a person's own log are
// rooted, read from a holder's state.
import type { HolderState } from '../state.js'
import type { OwnRoot } from './record.js'

/** The root of a holder's own log: the personal community and its founding
 *  member; null where the holder founded none. */
export function ownRootOf (state: Readonly<HolderState>): OwnRoot | null {
  const c = state.register.community
  if (c === null || !Object.hasOwn(state.groups, c.genesis)) return null
  const founder = state.groups[c.genesis].memberAnchor
  return typeof founder === 'string' ? { group: c.genesis, founder } : null
}
