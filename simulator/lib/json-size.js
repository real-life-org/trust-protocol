// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// json-size — how long the JSON text of a value is, and whether two values have the same one, without forming the text.
// Private: in no entry point; for resume-room.ts, which asks both of the same large rows once per piece of work,
// and for rows-cut.ts, which asks the second.
//
// What is said here holds of JSON values. A state that holds anything else is refused when it is admitted.
//
// A size is remembered only of an object that cannot change any more: frozen, with everything below it frozen. The
// snapshots of the engine are (util-freeze.ts, rows-diff.ts); what an act, a module or a tick is still making is not,
// and is read again each time, down to the parts it shares with the snapshot. So nobody has to keep from writing into
// an object that was measured, and an object frozen alone, over parts that are not, is never taken for one at rest.
const te = new TextEncoder();
/** the UTF-8 bytes of the JSON text, by an object frozen with everything below it */
const kept = new WeakMap();
/** what JSON.stringify writes otherwise than one byte a character */
const NOT_PLAIN = /[^ !#-[\]-~]/;
const stringBytes = (s) => (NOT_PLAIN.test(s) ? te.encode(JSON.stringify(s)).length : s.length + 2);
/** The length in UTF-8 of `JSON.stringify(value)`, of its canonical text as well: the order of the members is all
 *  that tells the two apart. */
export const jsonBytes = (value) => new Reading().bytes(value);
class Reading {
    /** everything read since the object above began is frozen */
    #rests = true;
    bytes(v) {
        if (typeof v === 'string')
            return stringBytes(v);
        // (an element that has no text is written as null)
        if (typeof v !== 'object' || v === null)
            return (JSON.stringify(v) ?? 'null').length;
        const known = kept.get(v);
        if (known !== undefined)
            return known;
        const above = this.#rests;
        this.#rests = Object.isFrozen(v);
        let n = 0, members = 0;
        if (Array.isArray(v))
            for (const x of v) {
                n += this.bytes(x);
                members++;
            }
        else
            for (const k of Object.keys(v)) {
                const x = v[k];
                if (x !== undefined) {
                    n += stringBytes(k) + 1 + this.bytes(x);
                    members++;
                }
            }
        n += 2 + Math.max(0, members - 1);
        if (this.#rests)
            kept.set(v, n);
        this.#rests &&= above;
        return n;
    }
}
/** Whether two values have the same canonical text. What is the same object is not read. */
export function sameJson(a, b) {
    if (a === b)
        return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null)
        return false;
    if (Array.isArray(a) || Array.isArray(b))
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
    const x = a, y = b;
    let more = 0;
    for (const k of Object.keys(y))
        if (y[k] !== undefined)
            more++;
    for (const k of Object.keys(x)) {
        if (x[k] === undefined)
            continue;
        if (!Object.hasOwn(y, k) || !sameJson(x[k], y[k]))
            return false;
        more--;
    }
    return more === 0;
}
