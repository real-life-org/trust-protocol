// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// padding — the one rule by which a list of blinded values hides how many
// of them mean something: the star (star.ts) and the continuity probe
// (continuity.ts) both pad through here. A padding value is 32 random
// bytes in the MAC encoding, the form of a real value. A carrier sees
// neither. The recipient has the key, but tells a real value only by an
// anchor it already holds; any other it cannot tell from padding, and the
// list is sorted, so the place says nothing either. The bytes come from the caller's `pad`,
// so vectors replay; this module draws none itself.
import { b64uOf } from './crypto.js';
/** A padding value: 32 random bytes in the MAC encoding (6760). */
export const padValue = (bytes) => {
    if (bytes.length !== 32)
        throw new RangeError('a padding value is 32 bytes');
    return 'u' + b64uOf(bytes);
};
/** So many values in a row that are already there, and `pad` is no source
 *  of random bytes: 32 of them do not repeat even once. */
const REPEATS = 16;
/** The distinct `values`, sorted, among padding up to the next positive
 *  multiple of `step`; `pad` is called again where its value is already
 *  there (6760-6780). It throws where `pad` keeps repeating itself: the
 *  bytes come from the host, and a source that has failed must not hold
 *  the holder in a loop. */
export function paddedTo(step, values, pad) {
    const all = new Set(values);
    const total = Math.max(1, Math.ceil(all.size / step)) * step;
    for (let repeats = 0; all.size < total;) {
        const before = all.size;
        all.add(padValue(pad()));
        repeats = all.size > before ? 0 : repeats + 1;
        if (repeats === REPEATS)
            throw new Error(`padding: ${REPEATS} values in a row were already there`);
    }
    return [...all].sort();
}
