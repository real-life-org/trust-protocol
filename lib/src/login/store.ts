// login/store — what a service keeps for logins, and the one way it
// changes: a step over named rows. Experimental.
//
// A row is a JSON value under a text key, in the canonical form's domain
// (JCS, RFC 8785: no lone surrogate in a text or a name, no number that is
// none); rows and the result of a step are copied through that form, and a
// value outside it is refused. The service's side of the login
// keeps the state of a person's identifier, a nonce, an attempt and what an
// admitted login hands out as rows, and changes them only in steps, so that
// what belongs together (admit a login, spend its nonce, end its attempt,
// keep the identifier's log) is written together or not at all.
//
// Two parts, cut so that an adapter on a database has as little as possible
// to get wrong.
//
// `LoginStore` is what an adapter implements. Its `transact(keys, change)`
// has one task: run `change` in one transaction over the rows named, and
// write what it returns. The adapter is handed no clock and no result, and
// decides nothing.
//
//   named rows    `change` gets each row named as it is committed (its own
//                 copy), or not at all where there is none.
//   one after     two transactions that name a row in common never both run
//   the other     `change` on the state before the other's write: the run
//                 that is committed for the later one has seen what the
//                 earlier one wrote. This holds for a row that does not
//                 exist yet (two transactions that would both create it),
//                 and across two connections.
//   the last run  a store may run `change` more than once (after a conflict
//                 in the database), each time with the rows of then. What
//                 it writes is what the run it commits returned, and no
//                 earlier run's.
//   all or        the rows `change` returns are written together or not at
//   nothing       all; `null` removes a row. A write to a row that was not
//                 named, a value that is no JSON and a `change` that
//                 throws write nothing.
//   three ends    `transact` resolves once it is written; or it rejects
//                 with `LoginStoreError('failed')`: nothing was written; or
//                 with `LoginStoreError('unknown')`: it may have been
//                 written (the answer of the database was lost).
//   `sweep`       removes the rows under a prefix of their keys that have
//                 run out at a time, and no row outside that prefix: who
//                 sweeps judges by its own clock, and only its own rows.
//                 It stands in the same order as the transactions: a row
//                 a transaction has renewed before the sweep reaches it
//                 stays, and a transaction after the sweep finds the row
//                 gone.
//
// The suite `loginStoreContract` (login/store-contract.ts) holds an adapter
// to this with two connections on one stock of data. What it cannot force
// from outside is a conflict inside the database and a connection lost in
// the middle of a commit over several rows; whoever writes an adapter tests
// those against the database itself.
//
// `step(store, keys, clock, decide)` is what the library's own modules use,
// on any `LoginStore`. Inside the adapter's transaction it reads the clock
// and then decides, in every run; so a decision is always made at the time
// of its own run, never at the time the step was called or of a run before,
// and the result handed back is the result of the last run. `decide` is
// synchronous, does no I/O, and changes nothing outside what it returns: a
// store may run it more than once, and nothing can take back what a run did
// beside its rows. Neither it nor the clock may use the store: what a
// transaction begun inside another one comes to is not part of the
// contract (the stock in memory refuses it).
//
// A row whose value is an object with a number under `expires` is removed
// by `sweep(prefix, now)` once `expires <= now`, where its key begins with
// `prefix`. Nothing else removes a row.

import { jcs } from '../core.js'
import type { Json } from '../core.js'

/** The rows a change writes: `null` removes one. */
export type RowWrites = Readonly<Record<string, Json | null>>

/** What an adapter runs inside its transaction: from the rows that exist among those named, the rows to write. */
export type Change = (rows: ReadonlyMap<string, Json>) => RowWrites

export type LoginStoreErrorCode =
  /** nothing was written */
  | 'failed'
  /** it may have been written: its end is not known */
  | 'unknown'

export class LoginStoreError extends Error {
  readonly code: LoginStoreErrorCode
  constructor (code: LoginStoreErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? (code === 'failed' ? 'the transaction was not written' : 'the end of the transaction is not known'), options)
    this.name = 'LoginStoreError'
    this.code = code
  }
}

/** How many rows one transaction may name. */
export const STEP_KEYS_MAX = 16

/** What an adapter implements; see the header. */
export interface LoginStore {
  /** One transaction over the rows named (1 to `STEP_KEYS_MAX` distinct keys, each text and not empty). */
  transact (keys: readonly string[], change: Change): Promise<void>
  /** One row as it is committed (a copy), outside any transaction; undefined where there is none. */
  read (key: string): Promise<Json | undefined>
  /** Remove every row whose key begins with `prefix` (text, not empty) and whose value is an object with a
   *  number `expires <= now`; answers how many. */
  sweep (prefix: string, now: number): Promise<number>
}

/** The keys of a transaction, read once and checked: the caller's error throws a TypeError. */
export function stepKeys (keys: unknown): string[] {
  if (!Array.isArray(keys)) throw new TypeError('login store: the keys of a transaction are a list')
  const own = [...keys] as unknown[]
  if (own.length < 1 || own.length > STEP_KEYS_MAX) throw new TypeError(`login store: a transaction names 1 to ${STEP_KEYS_MAX} rows`)
  if (!own.every((k) => typeof k === 'string' && k !== '')) throw new TypeError('login store: a key is text and not empty')
  if (new Set(own).size !== own.length) throw new TypeError('login store: a transaction names each row once')
  return own as string[]
}

/** A JSON value as its own copy; what is no JSON (a cycle, a function, a number that is none) throws. */
export const rowCopy = (v: unknown): Json => JSON.parse(jcs(v as Json)) as Json

/** Whether a row has run out at `now`: an object with a number `expires <= now`. */
export const rowExpired = (row: Json, now: number): boolean =>
  row !== null && typeof row === 'object' && !Array.isArray(row) && typeof row.expires === 'number' && row.expires <= now

/**
 * The rows a change returned, checked against the keys of its transaction
 * and copied, for an adapter to write: a row that was not named, or a
 * value that is no JSON, throws (and so nothing is written).
 */
export function rowWrites (keys: readonly string[], writes: unknown): Array<[string, Json | null]> {
  if (writes === null || typeof writes !== 'object' || Array.isArray(writes)) throw new TypeError('login store: a change returns an object of rows')
  // a plain object of rows and nothing else: a Promise (a change written as an async function) has no rows to
  // read, and would be taken for "nothing to write"
  const proto: unknown = Object.getPrototypeOf(writes)
  if (proto !== Object.prototype && proto !== null) throw new TypeError('login store: a change returns a plain object of rows (it is synchronous: not a Promise)')
  const out: Array<[string, Json | null]> = []
  for (const key of Object.keys(writes)) {
    if (!keys.includes(key)) throw new TypeError(`login store: the change writes the row ${JSON.stringify(key)}, which was not named`)
    const value = (writes as Record<string, unknown>)[key]
    out.push([key, value === null ? null : rowCopy(value)])
  }
  return out
}

/**
 * A caller's store as a module holds it: each method read once and called
 * on the store it came on. Anything that is no `LoginStore` is the caller's
 * error (a TypeError named after `who`).
 */
export function storeOf (who: string, store: unknown): LoginStore {
  if (store === null || typeof store !== 'object') throw new TypeError(`${who}: store is not a LoginStore`)
  const from = store as Record<string, unknown>
  const transactOf: unknown = from.transact, readOf: unknown = from.read, sweepOf: unknown = from.sweep
  if (typeof transactOf !== 'function' || typeof readOf !== 'function' || typeof sweepOf !== 'function') throw new TypeError(`${who}: store is not a LoginStore`)
  return {
    transact: (keys, change) => Reflect.apply(transactOf, store, [keys, change]) as Promise<void>,
    read: (key) => Reflect.apply(readOf, store, [key]) as Promise<Json | undefined>,
    sweep: (prefix, at) => Reflect.apply(sweepOf, store, [prefix, at]) as Promise<number>,
  }
}

/**
 * A caller's clock as a module holds it: `nowOf` called on `self`, and its
 * answer a time in whole milliseconds from 0 that a Date can hold (at most
 * 8.64e15), else a TypeError: every time a step decides at is one a log can
 * be verified at.
 */
export function clockOf (who: string, nowOf: unknown, self: unknown): () => number {
  if (typeof nowOf !== 'function') throw new TypeError(`${who}: now is not a function`)
  return () => {
    const t: unknown = Reflect.apply(nowOf, self, [])
    if (!Number.isSafeInteger(t) || (t as number) < 0 || (t as number) > 8.64e15) throw new TypeError(`${who}: the clock gave no time: ${String(t)}`)
    return t as number
  }
}

// ── the step of the library's own modules ──────────────────────────────

/** What a step decides: the rows to write (`null` removes one), and its result. */
export interface StepOutcome<T> {
  write?: RowWrites
  result: T
}

/** The decision of a step: pure, synchronous, without I/O. `rows` holds the rows that exist among those named. */
export type Decide<T> = (rows: ReadonlyMap<string, Json>, now: number) => StepOutcome<T>

/**
 * One step on a store: inside the store's transaction, the clock is read
 * and `decide` is run with its answer, every time the store runs the
 * change; the rows of the last run are what the store writes, and its
 * result is what is handed back. The result is a JSON value and comes back
 * as the step's own copy, taken inside the run: so nothing of it is read
 * after the write, and a result that is no JSON writes nothing. Rejections
 * are the store's (`LoginStoreError`), or what `decide` or the clock threw
 * (nothing was written then). The store's method is called on the store.
 * Neither `clock` nor `decide` may use the store.
 */
export async function step<T> (store: LoginStore, keys: readonly string[], clock: () => number, decide: Decide<T>): Promise<T> {
  const named = stepKeys(keys)
  let last: { result: T } | undefined
  await store.transact(named, (rows) => {
    const now = clock()
    const outcome = decide(rows, now)
    if (outcome === null || typeof outcome !== 'object') throw new TypeError('login store: decide returns { write?, result }')
    // Everything of the outcome is taken here, inside the run, once, as the step's own values: what fails writes
    // nothing, and what was checked is what the store is handed and what the caller gets back.
    const given = outcome.write
    const writes = Object.fromEntries(rowWrites(named, given === undefined ? {} : given))
    last = { result: rowCopy(outcome.result) as T }
    return writes
  })
  if (last === undefined) throw new Error('login store: the store resolved a transaction without running its change')
  return last.result
}

// ── a stock in memory ──────────────────────────────────────────────────

/**
 * A stock of rows in memory, for tests and for a service of one process
 * that may lose its logins with a restart. `connect()` gives a store on
 * the stock; every store on one stock sees the same rows. A transaction
 * runs without a pause, so the contract holds by construction. `plan` lets
 * a test end the next transactions in one of the three ways.
 */
export interface MemoryLoginStock {
  connect (): LoginStore
  /** how the next transactions end: 'failed' (nothing written), 'unknown-written' or 'unknown-lost' (both reject
   *  `unknown`); `undefined` lets one pass as usual */
  plan: Array<'failed' | 'unknown-written' | 'unknown-lost' | undefined>
  /** how many rows the stock holds */
  size (): number
}

export function memoryLoginStock (): MemoryLoginStock {
  const rows = new Map<string, string>()
  /** a transaction is running: its change must not begin another one on this stock */
  let running = false
  const stock: MemoryLoginStock = {
    plan: [],
    size: () => rows.size,
    connect (): LoginStore {
      return {
        async transact (keys: readonly string[], change: Change): Promise<void> {
          const named = stepKeys(keys)
          // no await from here to the end: one transaction
          if (running) throw new Error('login store: a transaction was begun inside another one')
          const how = stock.plan.shift()
          if (how === 'failed') throw new LoginStoreError('failed')
          if (how === 'unknown-lost') throw new LoginStoreError('unknown')
          const seen = new Map<string, Json>()
          for (const k of named) { const text = rows.get(k); if (text !== undefined) seen.set(k, JSON.parse(text) as Json) }
          // everything is taken before the first row changes
          let writes: Array<[string, Json | null]>
          running = true
          try { writes = rowWrites(named, change(seen)) } finally { running = false }
          for (const [k, v] of writes) { if (v === null) rows.delete(k); else rows.set(k, jcs(v)) }
          if (how === 'unknown-written') throw new LoginStoreError('unknown')
        },
        async read (key: string): Promise<Json | undefined> {
          const text = rows.get(key)
          return text === undefined ? undefined : JSON.parse(text) as Json
        },
        async sweep (prefix: string, now: number): Promise<number> {
          if (typeof prefix !== 'string' || prefix === '') throw new TypeError('login store: the prefix of a sweep is text and not empty')
          if (running) throw new Error('login store: a sweep was begun inside a transaction')
          let n = 0
          for (const [k, text] of rows) if (k.startsWith(prefix) && rowExpired(JSON.parse(text) as Json, now)) { rows.delete(k); n++ }
          return n
        },
      }
    },
  }
  return stock
}
