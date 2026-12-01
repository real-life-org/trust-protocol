// login/store — what a service keeps for logins, and the one way it
// changes: a step over named rows. Experimental.
//
// A row is a JSON value under a text key. The service's side of the login
// keeps the state of a person's identifier, a nonce, an attempt and what an
// admitted login hands out as rows, and changes them only in steps, so that
// what belongs together (admit a login, spend its nonce, end its attempt,
// keep the identifier's log) is written together or not at all.
//
// The contract of `step`, which an adapter on a database must keep (the
// suite `loginStoreContract` of login/store-contract.ts holds it, with two
// connections on one stock of data):
//
//   named rows    the step names the rows it reads and may write. `decide`
//                 gets each of them as it is committed (its own copy), or
//                 not at all where there is none.
//   one after     two steps that name a row in common never both decide on
//   the other     the state before the other's write: the decision that
//                 counts for the later one has seen what the earlier one
//                 wrote. This holds for a row that does not exist yet (two
//                 steps that would both create it), and across two
//                 connections.
//   the time      `clock` is called inside the step, once the rows are the
//                 step's, and its answer is handed to `decide`. A store
//                 that runs `decide` again (after a conflict) calls the
//                 clock again; only the last decision counts, for the
//                 rows and for the result. So a step that waited for its
//                 rows decides at the time after the wait, never at the
//                 time it was called.
//   all or        what `decide` returns under `write` is written together
//   nothing       or not at all; `null` removes a row. A write to a row the
//                 step did not name, and a `decide` that throws, write
//                 nothing.
//   three ends    the step resolves with the result of the decision that
//                 was written (read before the write; a result with a
//                 member `then` is refused, see `stepResult`); or it
//                 rejects with `LoginStoreError('failed')`:
//                 nothing was written; or with
//                 `LoginStoreError('unknown')`: it may have been written
//                 (the answer of the database was lost). After `unknown` a
//                 caller reads what holds; it never assumes either.
//   `decide`      is synchronous, does no I/O and changes nothing outside
//                 what it returns: a store may run it more than once, and
//                 no store can take back what a run did beside its rows.
//                 That is the caller's to keep. It must not keep what it
//                 is given, and it returns its own values.
//   `sweep`       stands in the same order as the steps: a row a step has
//                 renewed before the sweep reaches it stays, and a step
//                 after the sweep finds the row gone.
//
// A row whose value is an object with a number under `expires` is removed
// by `sweep(now)` once `expires <= now`. Nothing else removes a row.

import { jcs } from '../core.js'
import type { Json } from '../core.js'

/** What a step returns: the rows to write (`null` removes one), and the result of the step. */
export interface StepOutcome<T> {
  write?: Readonly<Record<string, Json | null>>
  result: T
}

/** The decision of a step: pure, synchronous, without I/O. `rows` holds the rows that exist among those named. */
export type Decide<T> = (rows: ReadonlyMap<string, Json>, now: number) => StepOutcome<T>

export type LoginStoreErrorCode =
  /** the step wrote nothing */
  | 'failed'
  /** the step may have been written: its end is not known */
  | 'unknown'

export class LoginStoreError extends Error {
  readonly code: LoginStoreErrorCode
  constructor (code: LoginStoreErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? (code === 'failed' ? 'the step was not written' : 'the end of the step is not known'), options)
    this.name = 'LoginStoreError'
    this.code = code
  }
}

/** How many rows one step may name. */
export const STEP_KEYS_MAX = 16

export interface LoginStore {
  /** One step over the rows named (1 to `STEP_KEYS_MAX` distinct keys, each text and not empty); see the header. */
  step<T> (keys: readonly string[], clock: () => number, decide: Decide<T>): Promise<T>
  /** One row as it is committed (a copy), outside any step; undefined where there is none. */
  read (key: string): Promise<Json | undefined>
  /** Remove every row whose value is an object with a number `expires <= now`; answers how many. */
  sweep (now: number): Promise<number>
}

/** The keys of a step, read once and checked: the caller's error throws a TypeError. */
export function stepKeys (keys: unknown): string[] {
  if (!Array.isArray(keys)) throw new TypeError('login store: the keys of a step are a list')
  const own = [...keys] as unknown[]
  if (own.length < 1 || own.length > STEP_KEYS_MAX) throw new TypeError(`login store: a step names 1 to ${STEP_KEYS_MAX} rows`)
  if (!own.every((k) => typeof k === 'string' && k !== '')) throw new TypeError('login store: a key is text and not empty')
  if (new Set(own).size !== own.length) throw new TypeError('login store: a step names each row once')
  return own as string[]
}

/** A JSON value as its own copy; what is no JSON (a cycle, a function, a number that is none) throws. */
export const rowCopy = (v: unknown): Json => JSON.parse(jcs(v as Json)) as Json

/** Whether a row has run out at `now`: an object with a number `expires <= now`. */
export const rowExpired = (row: Json, now: number): boolean =>
  row !== null && typeof row === 'object' && !Array.isArray(row) && typeof row.expires === 'number' && row.expires <= now

/**
 * The writes of an outcome, checked against the keys of its step and
 * copied: a write to a row the step did not name, or a value that is no
 * JSON, throws (and so the step writes nothing).
 */
export function stepWrites (keys: readonly string[], outcome: unknown): Array<[string, Json | null]> {
  if (outcome === null || typeof outcome !== 'object') throw new TypeError('login store: decide returns { write?, result }')
  const write: unknown = (outcome as { write?: unknown }).write
  if (write === undefined) return []
  if (write === null || typeof write !== 'object' || Array.isArray(write)) throw new TypeError('login store: write is an object of rows')
  const out: Array<[string, Json | null]> = []
  for (const key of Object.keys(write)) {
    if (!keys.includes(key)) throw new TypeError(`login store: the step writes the row ${JSON.stringify(key)}, which it did not name`)
    const value = (write as Record<string, unknown>)[key]
    out.push([key, value === null ? null : rowCopy(value)])
  }
  return out
}

/**
 * The result of an outcome, read once, before anything is written. A
 * result with a member `then` is refused (a TypeError, and so the step
 * writes nothing): handed back through a promise it would be taken for
 * another promise, and whatever its `then` does would happen after the
 * write.
 */
export function stepResult<T> (outcome: StepOutcome<T>): T {
  const result: unknown = outcome.result
  if (result !== null && (typeof result === 'object' || typeof result === 'function') && 'then' in result) throw new TypeError('login store: the result of a step has a member then')
  return result as T
}

/**
 * A stock of rows in memory, for tests and for a service of one process
 * that may lose its logins with a restart. `connect()` gives a store on
 * the stock; every store on one stock sees the same rows. A step runs
 * without a pause, so the contract holds by construction. `plan` lets a
 * test end the next steps in one of the three ways.
 */
export interface MemoryLoginStock {
  connect (): LoginStore
  /** how the next steps end: 'failed' (nothing written), 'unknown-written' or 'unknown-lost' (both reject `unknown`) */
  plan: Array<'failed' | 'unknown-written' | 'unknown-lost'>
  /** how many rows the stock holds */
  size (): number
}

export function memoryLoginStock (): MemoryLoginStock {
  const rows = new Map<string, string>()
  const stock: MemoryLoginStock = {
    plan: [],
    size: () => rows.size,
    connect (): LoginStore {
      return {
        async step<T> (keys: readonly string[], clock: () => number, decide: Decide<T>): Promise<T> {
          const named = stepKeys(keys)
          // no await from here to the end: one step
          const how = stock.plan.shift()
          if (how === 'failed') throw new LoginStoreError('failed')
          if (how === 'unknown-lost') throw new LoginStoreError('unknown')
          const now = clock()
          const seen = new Map<string, Json>()
          for (const k of named) { const text = rows.get(k); if (text !== undefined) seen.set(k, JSON.parse(text) as Json) }
          const outcome = decide(seen, now)
          // everything of the outcome is taken before the first row changes: what fails here wrote nothing
          const writes = stepWrites(named, outcome)
          const result = stepResult(outcome)
          for (const [k, v] of writes) { if (v === null) rows.delete(k); else rows.set(k, jcs(v)) }
          if (how === 'unknown-written') throw new LoginStoreError('unknown')
          return result
        },
        async read (key: string): Promise<Json | undefined> {
          const text = rows.get(key)
          return text === undefined ? undefined : JSON.parse(text) as Json
        },
        async sweep (now: number): Promise<number> {
          let n = 0
          for (const [k, text] of rows) if (rowExpired(JSON.parse(text) as Json, now)) { rows.delete(k); n++ }
          return n
        },
      }
    },
  }
  return stock
}
