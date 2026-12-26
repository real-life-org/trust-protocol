// rows-move-rights — whose move it is: what a mover may clear, the one rule for the movers of both row formats
// (rows-move.ts, rows-move-logical.ts), and the bounds of a call they share. Private: in no entry point.
//
// Whose move it is. Ownership never rests on an id read from the stock: two callers can draw the same marks, so a
// move id, a writer mark or an attempt id in the progress or the head proves nothing (build rule 10). The call
// holds it in `MoveRights`, changed only by the store's answers to this call and asked at one place (the decision
// on a `moving` head):
//
//   own      may clear rows of this call's stage chain. Set only by a `stage` of this call that ended `ok` (the
//            first on a legacy token it read, each further one on the token the previous returned); released at
//            a head reading of `legacy` and by this call's final `discard` (`progress: null`) ending `ok` or
//            `unknown`.
//   unsure   an `unknown` first `stage` or an `unknown` final `discard`: a `moving` stock found next may be this
//            call's or another mover's, and no read can tell; the call has no right over it. Cleared by a head
//            reading of `legacy`.
//
//   activation  an `activate` of this call ended `unknown`. Decided by the head readings that follow: while they
//            say `records`, it is this call's activation (nothing else ends a move whose mover lives) and is
//            confirmed by its attempt and row under one token; the first head of another kind shows it did not
//            land, and the memory is gone.
//
//   answer to this call                      own          unsure       activation
//   head reading: legacy                     false        false        false
//   head reading: moving, empty              -            -            false
//   head reading: records                    -            -            -
//   stage ok                                 true         -            -
//   stage unknown, first page                -            true         -
//   activate unknown                         -            -            true
//   discard ok, the last (progress null)     false        -            -
//   discard unknown, the last                false        true         -
//   anything else (conflict, other pages)    -            -            -
//
// The decision on a `moving` head: own → clear it; unsure → `fault` (`unknown`); otherwise `refused`
// (`moving`). Among cooperating callers no one else ends a move while its mover lives: other movers refuse it,
// and a cleaner acts only on a version observed after its mover ended. So of two movers on one stock only the one
// whose first `stage` landed on a legacy token can activate; the other's first `stage` conflicts, it holds no
// right over that move, and it ends `refused`, `already` or `busy` (or `fault` where it had changed the stock
// before). Never two `moved`. A raw connection outside this discipline can stage on any `moving` stock: that is
// not prevented by the port.
import type { RecordHead } from './record-store.js'

/** Fresh starts from the old value after the first, before a call gives up (`busy`). */
export const MOVE_RESTARTS = 8
/** Head readings in one call, in all. */
export const MOVE_STEPS = 256

/** How a commit ended: landed, not written (conflict), or not known (unknown). */
export type Sent = { readonly end: 'ok', readonly version: string } | { readonly end: 'conflict' } | { readonly end: 'unknown' }

/** The decision on a `moving` head (see the head of this file). */
export type MovingDecision = 'own' | 'unsure' | 'other'

/**
 * What a call may clear (the table in the head of this file): one right and one doubt, changed only by the store's answers
 * to this call. Internal; exported for its own test.
 */
export class MoveRights {
  #own = false
  #unsure = false
  #activation = false

  /** a head reading of the main loop */
  headRead (kind: RecordHead['kind']): void {
    if (kind === 'legacy') { this.#own = false; this.#unsure = false }
    // only an activation turns `moving` into `records`, and nothing turns it back: a head of any other kind after
    // this call's unknown activation shows that it did not land
    if (kind !== 'records') this.#activation = false
  }

  /** this call's `activate` ended `unknown` */
  activationUnknown (): void { this.#activation = true }

  /** whether a `records` head may be this call's own activation: one ended `unknown`, and every head read since
   *  was `records` (while its mover lives, no one else ends this call's move) */
  activationPending (): boolean { return this.#activation }

  /** a `stage` of this call ended; `first`: its first page, on a legacy token */
  staged (end: Sent['end'], first: boolean): void {
    if (end === 'ok') this.#own = true
    else if (end === 'unknown' && first) this.#unsure = true
  }

  /** a `discard` of this call ended; `last`: with `progress: null` */
  discarded (end: Sent['end'], last: boolean): void {
    if (!last || end === 'conflict') return
    this.#own = false
    if (end === 'unknown') this.#unsure = true
  }

  /** the decision on a `moving` head */
  decide (): MovingDecision {
    if (this.#own) return 'own'
    if (this.#unsure) return 'unsure'
    return 'other'
  }
}
