// padding — the one rule by which a list of blinded values hides how many
// of them mean something: the star (star.ts) and the continuity probe
// (continuity.ts) both pad through here. A padding value is 32 random
// bytes in the MAC encoding, the form of a real value. A carrier sees
// neither. The recipient has the key, but tells a real value only by an
// anchor it already holds; any other it cannot tell from padding, and the
// list is sorted, so the place says nothing either. The bytes come from the caller's `pad`,
// so vectors replay; this module draws none itself.
import { b64uOf } from './crypto.js'

/** A padding value: 32 random bytes in the MAC encoding (6760). */
export const padValue = (bytes: Uint8Array): string => {
  if (bytes.length !== 32) throw new RangeError('a padding value is 32 bytes')
  return 'u' + b64uOf(bytes)
}

/** The distinct `values`, sorted, among padding up to the next positive
 *  multiple of `step`; `pad` is called again where its value is already
 *  there (6760-6780). */
export function paddedTo (step: number, values: Iterable<string>, pad: () => Uint8Array): string[] {
  const all = new Set(values)
  const total = Math.max(1, Math.ceil(all.size / step)) * step
  while (all.size < total) all.add(padValue(pad()))
  return [...all].sort()
}
