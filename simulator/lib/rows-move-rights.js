// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
/** Fresh starts from the old value after the first, before a call gives up (`busy`). */
export const MOVE_RESTARTS = 8;
/** Head readings in one call, in all. */
export const MOVE_STEPS = 256;
/**
 * What a call may clear (the table in the head of this file): one right and one doubt, changed only by the store's answers
 * to this call. Internal; exported for its own test.
 */
export class MoveRights {
    #own = false;
    #unsure = false;
    #activation = false;
    /** a head reading of the main loop */
    headRead(kind) {
        if (kind === 'legacy') {
            this.#own = false;
            this.#unsure = false;
        }
        // only an activation turns `moving` into `records`, and nothing turns it back: a head of any other kind after
        // this call's unknown activation shows that it did not land
        if (kind !== 'records')
            this.#activation = false;
    }
    /** this call's `activate` ended `unknown` */
    activationUnknown() { this.#activation = true; }
    /** whether a `records` head may be this call's own activation: one ended `unknown`, and every head read since
     *  was `records` (while its mover lives, no one else ends this call's move) */
    activationPending() { return this.#activation; }
    /** a `stage` of this call ended; `first`: its first page, on a legacy token */
    staged(end, first) {
        if (end === 'ok')
            this.#own = true;
        else if (end === 'unknown' && first)
            this.#unsure = true;
    }
    /** a `discard` of this call ended; `last`: with `progress: null` */
    discarded(end, last) {
        if (!last || end === 'conflict')
            return;
        this.#own = false;
        if (end === 'unknown')
            this.#unsure = true;
    }
    /** the decision on a `moving` head */
    decide() {
        if (this.#own)
            return 'own';
        if (this.#unsure)
            return 'unsure';
        return 'other';
    }
}
