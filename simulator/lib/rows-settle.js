// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// rows-settle — the proof of an attempt of the row formats (the test format,
// rows-format.ts and rows-write.ts, and the logical rows test format,
// rows-logical.ts): whether a commit whose answer was lost landed, who may
// delete an attempt row, and the check that an id is unused. Private: not
// exported from any entry point; rows-attempts.ts uses it for both formats,
// which differ only in how a head lists its attempts (`HeadAttempts`).
//
// The proof of an attempt is two marks written in its commit: the row
// `a/<id>` and the id in the head's `attempts`. Settling reads both under
// one version, from the store only, never from a state the caller holds:
//
//   listed, row present        landed
//   not listed, no row         absent
//   one without the other      damaged (a contradiction: never landed or absent)
//
// The proof stays true only while nobody removes it before its owner knows
// the outcome. So the ownership rule, for every writer of the format:
//
//   A writer deletes an attempt row, with its list entry, only in its own
//   next commit and only for an id whose outcome it knows: its own
//   attempts that ended `ok` or were settled (`settledOwn`), or, in a new
//   opening, the ids listed when it took the store over, and only when the
//   predecessor's end is certain (`orphanedAttempts`; the host's exclusive
//   right is that certainty, outside this module). Every other listed id is
//   carried: it may be another writer's proof of a commit it has not
//   settled yet. `prepareRowsWrite` deletes exactly what it is told and
//   carries the rest.
//
// The limit: a second raw connection that deletes rows freely, outside this
// rule, cannot be proved against; once both marks of an attempt are gone,
// `absent` is all the store can say.
//
// The other false answer is an id that was in use before the attempt: an
// `unknown` that wrote nothing would find the old marks. Ids are unique by
// construction within an opening (rows-write.ts), and before a write the
// caller checks the fresh id against the base's list (`attemptFree`) and
// the store at the base's version (`attemptUnused`): this `get` belongs to
// the caller's preparation of each write (with an opening, the first).
import { parseHead } from './rows-format.js';
import { attemptFree, attemptKey, writerOf } from './rows-write.js';
/** The attempts of a head of the test format (rows-format.ts). */
export const rowsHeadAttempts = (headText) => {
    const parsed = parseHead(headText);
    return parsed.ok ? { ok: true, attempts: parsed.head.attempts } : { ok: false, why: parsed.why };
};
/** How often settling starts again from the head after a read conflict before it gives up (still open). */
export const SETTLE_RESTARTS = 8;
/** Settling could not decide now: the attempt stays unsettled, and a later call tries again. */
export class RowsStillOpen extends Error {
    code = 'still-open';
    constructor(message, options) { super(message, options); this.name = 'RowsStillOpen'; }
}
/** The stock contradicts the proof, or is not a stock of this format: no answer is true. */
export class RowsDamaged extends Error {
    code = 'damaged';
    constructor(message) { super(message); this.name = 'RowsDamaged'; }
}
/** The format refuses the head with an error of its own (`error`: another row key, a library this one does not know):
 *  no damage, and the attempt stays unsettled. */
export class HeadRefused extends Error {
    error;
    constructor(error) { super(error.message); this.name = 'HeadRefused'; this.error = error; }
}
/**
 * Whether the commit behind `proof` landed. Throws `RowsStillOpen` after
 * SETTLE_RESTARTS conflicts, `RowsDamaged` on a contradiction, `HeadRefused`
 * where the format refuses the head, and every error of a read as it is
 * (`RecordStoreError`): in each the attempt stays unsettled.
 */
export async function settleRows(records, proof, attemptsOf = rowsHeadAttempts) {
    const id = proof.attempt, base = proof.base;
    const key = attemptKey(id);
    for (let a = 0; a <= SETTLE_RESTARTS; a++) {
        const top = await records.readHead();
        if (top.kind !== 'records')
            throw new RowsDamaged(`rows: settling found a ${top.kind} stock where a records stock was written`);
        const parsed = attemptsOf(top.head);
        if (!parsed.ok && parsed.refusal !== undefined)
            throw new HeadRefused(parsed.refusal);
        if (!parsed.ok)
            throw new RowsDamaged(`rows: settling found a head this format does not read: ${parsed.why}`);
        const got = await records.get([key], top.version);
        if (!got.ok)
            continue;
        const listed = parsed.attempts.includes(id);
        const present = got.rows.some((r) => r.key === key);
        // the token the attempt was made on: nothing was written since, so the attempt did not land
        if (top.version === base) {
            if (listed || present)
                throw new RowsDamaged(`rows: the attempt ${id} has a mark on the stock it was made on`);
            return 'absent';
        }
        if (listed && present)
            return 'landed';
        if (!listed && !present)
            return 'absent';
        throw new RowsDamaged(listed ? `rows: the attempt ${id} is listed without its row` : `rows: the row of the attempt ${id} stands without a listing`);
    }
    throw new RowsStillOpen(`rows: settling met ${SETTLE_RESTARTS + 1} conflicts; the attempt ${id} stays open`);
}
/**
 * The ids of the base's list this writer may delete in its next write: its
 * own (`writer`'s mark) whose outcome it knows (`known`). An id of another
 * mark is never among them, whatever `known` says.
 */
export function settledOwn(base, writer, known) {
    const k = new Set(known);
    return base.head.attempts.filter((id) => k.has(id) && writerOf(id) === writer);
}
/**
 * The ids a new opening takes over, to delete with its next write: every
 * id listed in the head it opened on, but only when the caller states that
 * the predecessor's end is certain (`predecessorEnded: true`); without that
 * statement nothing is taken over and everything is carried.
 */
export function orphanedAttempts(base, options) {
    if (options.predecessorEnded !== true)
        return [];
    return [...base.head.attempts];
}
/**
 * Whether `id` is unused: not listed in the base's head and without a row
 * at the base's version. `used`: the id is refused (an `unknown` that wrote
 * nothing would find the old marks and look landed). `stale`: the store has
 * moved past the base; the write would conflict anyway. A read error is
 * thrown as it is.
 */
export async function attemptUnused(records, base, id) {
    if (!attemptFree(base, id))
        return 'used';
    const key = attemptKey(id);
    const got = await records.get([key], base.version);
    if (!got.ok)
        return 'stale';
    return got.rows.some((r) => r.key === key) ? 'used' : 'unused';
}
