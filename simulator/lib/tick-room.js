// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
/** A piece of a tick: what lets something go, by its id; `contactId` where it stands in the row of a relationship. */
export const expiry = (what, id, contactId) => ({ work: 'expiry', ref: `${what}:${id}`, ...(contactId !== undefined ? { contactId } : {}) });
/** Whether a piece may go: it is begun and taken, or there is no room to ask (a hook called without one). */
export const goes = (room, piece, rows) => room === undefined || (room.begin(piece) && room.take(piece, rows));
/** The map at `path` without the entries that are `over` and that may go, each a piece of its own; the same object
 *  where none goes. `beside`: the other rows of the piece of an entry, and what is noted once it went. */
export function leaving(map, path, what, over, room, beside) {
    const gone = new Set();
    for (const [k, x] of Object.entries(map)) {
        if (!over(x, k))
            continue;
        const more = beside?.(x);
        if (!goes(room, expiry(what, k), [[[...path, k], x, undefined], ...(more?.rows ?? [])]))
            continue;
        gone.add(k);
        more?.gone();
    }
    return without(map, gone);
}
/** (`fromEntries` defines, it does not assign: a key such as `__proto__`, an app's actId, stays an own member) */
export const without = (map, gone) => (gone.size === 0 ? map : Object.fromEntries(Object.entries(map).filter(([k]) => !gone.has(k))));
