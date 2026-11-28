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
/**
 * `read` and `bad` for one module, with its own register of refusals: a
 * refusal another module made is, to this one, something a caller's getter
 * threw.
 *
 * `read` reads a call's input once and synchronously; an unreadable or
 * unusable one is the caller's error, a plain Error (with the cause of a
 * throwing getter). `bad` refuses an input: a plain Error that this
 * module's `read` passes unchanged.
 */
export function callerInput() {
    const refusals = new WeakSet();
    function read(who, f) {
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
    const bad = (who, what) => { const e = new Error(`${who}: ${what}`); refusals.add(e); throw e; };
    return { read, bad };
}
/** The elements of a caller's list, each index read once, as an array of this module. */
export function elements(list) {
    const n = list.length;
    const out = [];
    for (let i = 0; i < n; i++)
        out.push(list[i]);
    return out;
}
const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
/**
 * Whether `x` is a Uint8Array, of this realm or another (a test runner's
 * context, a frame): the type name the engine keeps for a typed array, read
 * through the intrinsic getter, which no property of `x` can fake. Other
 * typed arrays, DataViews, ArrayBuffers and array-likes are not.
 */
export function isBytes(x) {
    return typeof x === 'object' && x !== null && typedArrayName.call(x) === 'Uint8Array';
}
