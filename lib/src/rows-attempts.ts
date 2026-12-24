// rows-attempts — the part of a persistence over a `RecordStore` that both row formats share: the attempts of
// one opening and the ownership rule for their rows (rows-settle.ts), the check that a fresh attempt is unused,
// the bound commit with the mapping of its ends, and settling a commit of unknown outcome. Private: used by the
// rows test format (engine-rows.ts) and the logical rows test format (engine-logical.ts), one implementation for
// both, so that the two formats cannot decide differently who deletes an attempt row or whether a lost commit
// landed (build rule 4). What differs between the formats is only how a head lists its attempts
// (`HeadAttempts`) and how a write is formed.
//
// What an opening keeps here:
//   - the writer mark, drawn once per opening (`store.writer`), and the counter of its attempts
//   - the ids of its own attempts whose outcome it knows (ended `ok`, created, or settled), and, where the
//     factory was told that the predecessor ended, the ids listed when it opened: the only rows it deletes
//
// Errors, all InfraError, under the format's label: a read that fails is `store-read` (transient, nothing locks);
// a contradiction or the store's own `damaged` is `store-damaged` (the engine locks); a commit the store confirms
// as not written is `store-commit`, thrown as `WriteRefused` so that nothing is settled.
import { InfraError } from './results.js'
import { RecordStoreError } from './record-store.js'
import type { RecordCommitResult, RecordStore } from './record-store.js'
import type { Entropy } from './entropy.js'
import type { CommitResult } from './ports.js'
import { attemptFree, attemptId, writerMark } from './rows-write.js'
import type { AttemptBase, RowsProof } from './rows-write.js'
import { HeadRefused, RowsDamaged, attemptUnused, settleRows, settledOwn } from './rows-settle.js'
import type { HeadAttempts } from './rows-settle.js'
import { WriteRefused } from './engine-persistence.js'
import type { Unsettled } from './engine-persistence.js'

/** The errors of a format, under its label (`rows`, `logical`). */
export interface FormatErrors {
  readonly label: string
  damaged (why: string, cause?: unknown): InfraError
  unreadable (why: string, cause?: unknown): InfraError
}

export function formatErrors (label: string): FormatErrors {
  return {
    label,
    damaged: (why, cause) => new InfraError('store-damaged', `${label}: ${why}`, cause === undefined ? undefined : { cause }),
    unreadable: (why, cause) => new InfraError('store-read', `${label}: ${why}`, cause === undefined ? undefined : { cause }),
  }
}

/** whether an error says the stock is damaged: the settling's contradiction or the store's own `damaged` */
export const isDamage = (e: unknown): boolean => e instanceof RowsDamaged || (e instanceof RecordStoreError && e.code === 'damaged')

/** A write begun: its fresh attempt and the listed ids it deletes. */
export interface AttemptStart { readonly id: string, readonly settled: readonly string[] }

/** The attempts of one opening on one stock (see the head of this file). */
export class AttemptLedger {
  readonly #errors: FormatErrors
  readonly #predecessorEnded: boolean
  #writer: string | null = null
  #counter = 0
  /** own attempts whose outcome is known: deleted with their list entry by the next own write */
  readonly #known = new Set<string>()
  /** the ids listed at the opening, taken over (only with predecessorEnded) */
  readonly #orphaned = new Set<string>()

  constructor (errors: FormatErrors, predecessorEnded: boolean) {
    this.#errors = errors
    this.#predecessorEnded = predecessorEnded
  }

  /** Draw the writer mark: once, when the opening begins, before anything waits. */
  draw (entropy: Entropy): void { this.#writer = writerMark(entropy) }

  /** The next attempt id of this opening. */
  nextId (): string { return attemptId(this.#writer as string, this.#counter++) }

  /** An attempt of this opening whose outcome is known (a create that stands). */
  know (id: string): void { this.#known.add(id) }

  /** An existing stock taken at the opening: its listed attempts are taken over where the predecessor ended. */
  takeOver (attempts: readonly string[]): void {
    if (this.#predecessorEnded) for (const id of attempts) this.#orphaned.add(id)
  }

  /**
   * A write on `base` begins: a fresh id, and the ids of the base's list this write deletes (its own whose outcome
   * it knows, and those taken over). A fresh id the head lists already means another opening wrote under this
   * writer mark: the stock is not this opening's to write on (`store-damaged`). One rule for both places an id can
   * be met (the list here, the store in `checkUnused`).
   */
  begin (base: AttemptBase): AttemptStart {
    const id = this.nextId()
    const own = settledOwn(base, this.#writer as string, this.#known)
    const settled = [...own, ...base.head.attempts.filter((a) => this.#orphaned.has(a) && !own.includes(a))]
    if (!attemptFree(base, id)) throw this.#errors.damaged(`the fresh attempt ${id} is listed on the stock already`)
    return { id, settled }
  }

  /** That the fresh id is unused at the base (rows-settle.ts): an `unknown` that wrote nothing must not find old
   *  marks of it. `stale` (the store moved past the base) passes: the commit conflicts and the engine reads again. */
  async checkUnused (records: RecordStore, base: AttemptBase, id: string): Promise<void> {
    let unused: Awaited<ReturnType<typeof attemptUnused>>
    try { unused = await attemptUnused(records, base, id) } catch (e) {
      if (isDamage(e)) throw this.#errors.damaged('the store says the stock is damaged', e)
      throw this.#errors.unreadable('the fresh attempt could not be checked', e)
    }
    if (unused === 'used') throw this.#errors.damaged(`the fresh attempt ${id} is in use on the stock`)
  }

  /**
   * The engine's commit of a prepared write: `call` starts the adapter's commit in the first step, and nothing
   * before it. Its ends: `ok` (the settled ids are gone, the fresh one is known, `landed` installs the new base),
   * a conflict, a confirmed `failed` or `damaged` (WriteRefused: nothing stands), an `exists` (damage, nothing
   * written: under the token of the base neither the fresh attempt row nor a new row of the format can stand), and
   * every other throw an unknown outcome (`lost` drops the base; the engine settles).
   */
  bind (call: () => Promise<RecordCommitResult>, start: AttemptStart, landed: (version: string) => void, lost: () => void): () => Promise<CommitResult> {
    const errors = this.#errors
    return async () => {
      let res: RecordCommitResult
      try { res = await call() } catch (e) {
        if (e instanceof RecordStoreError && e.code === 'failed') throw new WriteRefused(new InfraError('store-commit', `${errors.label}: the store confirmed that nothing was written`, { cause: e }))
        if (isDamage(e)) throw new WriteRefused(errors.damaged('the store says the stock is damaged', e))
        lost()
        throw e
      }
      if (res.ok) {
        landed(res.version)
        for (const s of start.settled) { this.#known.delete(s); this.#orphaned.delete(s) }
        this.#known.add(start.id)
        return { ok: true, version: res.version }
      }
      if (res.reason === 'conflict') return { ok: false, reason: 'conflict' }
      throw new WriteRefused(errors.damaged(`the add of ${res.key} met a row where the stock as it was read has none`))
    }
  }

  /** Whether a commit that threw landed, from the store alone (rows-settle.ts), the head read by `attemptsOf`. Known
   *  either way afterwards. */
  async settle (records: RecordStore, u: Unsettled, attemptsOf: HeadAttempts): Promise<boolean> {
    if (u.proof.kind !== 'rows') throw new Error(`${this.#errors.label}: an unsettled commit without its attempt`)
    const proof: RowsProof = u.proof.rows
    let end: 'landed' | 'absent'
    try { end = await settleRows(records, proof, attemptsOf) } catch (e) {
      if (e instanceof HeadRefused) throw e.error
      if (isDamage(e)) throw this.#errors.damaged(`settling the attempt ${proof.attempt}: ${(e as Error).message}`, e)
      throw this.#errors.unreadable(`the outcome of the attempt ${proof.attempt} could not be read now; it stays open`, e)
    }
    // known either way: landed, it is listed and goes with the next own write; absent, it is nowhere. The base
    // was dropped when the commit threw, so the next read loads the stock anew
    this.#known.add(proof.attempt)
    return end === 'landed'
  }
}
