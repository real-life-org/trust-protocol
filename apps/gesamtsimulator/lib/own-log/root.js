// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
/** The root of a holder's own log: the personal community and its founding
 *  member; null where the holder founded none. */
export function ownRootOf(state) {
    const c = state.register.community;
    if (c === null || !Object.hasOwn(state.groups, c.genesis))
        return null;
    const founder = state.groups[c.genesis].memberAnchor;
    return typeof founder === 'string' ? { group: c.genesis, founder } : null;
}
