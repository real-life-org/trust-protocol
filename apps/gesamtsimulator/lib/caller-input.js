// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// caller-input — reading a caller's input once, for the modules that take
// objects, lists and functions from a host (did-log, jws). Internal: no
// entry point exports it.
//
// A call reads its input once, synchronously, when it begins and before
// anything waits, into its own frozen values; after that it does not touch
// the caller's objects again. `read` runs such a reading and turns whatever
// the caller's getters throw into a plain Error with that cause; a refusal
// made here (`bad`) passes unchanged.
/** This module's refusals of an input, plain Errors; `refusals` knows the ones made here. */
const refusals = new WeakSet();
/** Read a call's input once and synchronously; an unreadable or unusable one
 *  is the caller's error, a plain Error (with the cause of a throwing getter). */
export function read(who, f) {
    let own;
    try {
        return f();
    }
    catch (e) {
        // only a refusal made here passes; what the caller's getters throw is not looked into
        if (typeof e === 'object' && e !== null && refusals.has(e))
            own = e;
        if (own === undefined)
            throw new Error(`${who}: the input cannot be read`, { cause: e });
    }
    throw own;
}
/** Refuse an input: a plain Error that `read` passes unchanged. */
export const bad = (who, what) => { const e = new Error(`${who}: ${what}`); refusals.add(e); throw e; };
/** The elements of a caller's list, each index read once, as an array of this module. */
export function elements(list) {
    const n = list.length;
    const out = [];
    for (let i = 0; i < n; i++)
        out.push(list[i]);
    return out;
}
