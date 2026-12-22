// rows-testing — EXPERIMENTAL, TEST STOCKS ONLY: holders and engines over the rows test format
// (engine-rows.ts) in an `InMemoryRecordStore`, exported from `./testing` and nowhere else.
//
// The boundary: `createHolder` and `createEngine` take a `store` and refuse a `records` member. The only way
// to an engine on rows is here, and it never takes a record store from its caller: `rowsStock()` creates the
// `InMemoryRecordStore` itself, and the factories accept only a stock handle this module made (a WeakMap,
// not a shape a host could imitate). So no host can hand a real adapter, or a real database, to the rows
// format; and the format itself refuses every stock that is not its own before any mutation.
//
// A handle gives tests what they need of the stock: raw connections of their own (faults, barriers, raw
// commits, the old port), the record store calls of the engines opened on it, the commits begun, the stored
// state, and a state seeded as an earlier opening left it.
//
// `moveToRows` moves a one-value stock (written through `connect().oldPort()`) of such a handle into the format
// (rows-move.ts): an explicit call, made before an engine is opened; the factories keep refusing a `legacy` or
// `moving` stock. `clearMove` clears a move whose mover has ended, at the version the caller observed
// (rows-clear.ts).
import { decodeState, encodeKeeping } from './codec.js'
import { InMemoryRecordStore } from './record-store-memory.js'
import { recordCommitMeasure, recordCommitRequest } from './record-store.js'
import type { RecordChange, RecordStore } from './record-store.js'
import { ROWS_LOCK, chunkKey, chunksOf, headOf, loadRows } from './rows-format.js'
import { rows } from './engine-rows.js'
import type { RowsOptions } from './engine-rows.js'
import { moveRows } from './rows-move.js'
import type { MoveOptions, MoveResult } from './rows-move.js'
import { clearMoveRows } from './rows-clear.js'
import type { ClearOptions, ClearResult } from './rows-clear.js'
import { createEngineOn } from './engine.js'
import type { Engine, EngineOptions, EnginePorts, HolderModule } from './engine.js'
import { createHolderOn } from './holder-api.js'
import type { Holder, HolderOptions } from './holder-api.js'

/** One call of an engine's connection to the record store, as it entered the adapter. */
export type RowsCall =
  | { readonly opening: number, readonly op: 'readHead' }
  | { readonly opening: number, readonly op: 'get', readonly keys: readonly string[] }
  | { readonly opening: number, readonly op: 'scan', readonly from: string, readonly after?: string }
  | { readonly opening: number, readonly op: 'commit', readonly kind: RecordChange['kind'], readonly put: readonly string[], readonly add: readonly string[], readonly del: readonly string[], readonly bytes?: number }

/** EXPERIMENTAL, test stocks only: a stock of the rows test format, created by `rowsStock()`. */
export interface RowsStock {
  /** a raw connection of its own on the stock: faults, barriers, damage, raw commits, `oldPort()` */
  connect (): InMemoryRecordStore
  /** the record store calls of the engines opened on this stock, in order; `opening` counts them from 1 */
  readonly calls: RowsCall[]
  /** commits that reached their transaction on this stock (InMemoryRecordStore.commitsBegun) */
  readonly commitsBegun: number
  /** the stored state as raw JSON (null: the stock is empty), read through a connection of its own; a stock
   *  the format does not read throws */
  state (): Promise<unknown>
  /** an empty stock only: put `state` there (decoded and checked first) as an earlier opening left it, with
   *  no attempt listed */
  seed (state: unknown): Promise<void>
}

/** the handles this module made, and their stock's first connection */
const STOCKS = new WeakMap<object, { root: InMemoryRecordStore, calls: RowsCall[], openings: number }>()

/**
 * EXPERIMENTAL, test stocks only. A fresh, empty stock of the rows test format in memory, for
 * `createRowsHolder` and `createRowsEngine`.
 */
export function rowsStock (): RowsStock {
  const root = new InMemoryRecordStore()
  const calls: RowsCall[] = []
  const handle: RowsStock = Object.freeze({
    connect: () => root.connect(),
    calls,
    get commitsBegun () { return root.commitsBegun },
    async state (): Promise<unknown> {
      const conn = root.connect()
      try {
        const got = await loadRows(conn, null)
        if (got.kind === 'empty') return null
        if (got.kind !== 'loaded') throw new Error(`rows: the stock cannot be read: ${JSON.stringify(got)}`)
        return got.raw
      } finally { conn.close() }
    },
    async seed (state: unknown): Promise<void> {
      const encoded = encodeKeeping(decodeState(state))
      const s = encoded.decoded()
      const chunks = chunksOf(encoded.text)
      const head = await headOf(encoded.text, s.codec, s.commitSeq, [])
      const change: RecordChange = { kind: 'create', head, lock: ROWS_LOCK, put: chunks.map((value, i) => ({ key: chunkKey(1, i), value })) }
      recordCommitRequest(null, change)
      const conn = root.connect()
      try {
        const res = await conn.commit(null, change)
        if (!res.ok) throw new Error('rows: seed needs an empty stock')
      } finally { conn.close() }
    },
  })
  STOCKS.set(handle, { root, calls, openings: 0 })
  return handle
}

/** A connection that writes each call into the stock's log as it enters the adapter, and passes it on at once; a
 *  commit with the bytes the port measures for it (absent where the request is malformed). For both row formats. */
export function logged (conn: InMemoryRecordStore, calls: RowsCall[], opening: number): RecordStore {
  const keysOf = (rs: unknown): string[] => (Array.isArray(rs) ? rs.map((r) => (typeof r === 'string' ? r : String((r as { key?: unknown })?.key))) : [])
  return Object.freeze({
    readHead () { calls.push({ opening, op: 'readHead' }); return conn.readHead() },
    get (keys: string[], version?: string) { calls.push({ opening, op: 'get', keys: [...keys] }); return conn.get(keys, version) },
    scan (range: Parameters<RecordStore['scan']>[0], version?: string) {
      calls.push({ opening, op: 'scan', from: range.from, ...(range.after !== undefined ? { after: range.after } : {}) })
      return conn.scan(range, version)
    },
    commit (expected: string | null, change: RecordChange) {
      const c = change as { kind: RecordChange['kind'], put?: unknown, add?: unknown, del?: unknown }
      let bytes: number | undefined
      try { bytes = recordCommitMeasure(expected, change).bytes } catch { bytes = undefined }
      calls.push({ opening, op: 'commit', kind: c.kind, put: keysOf(c.put), add: keysOf(c.add), del: keysOf(c.del), ...(bytes === undefined ? {} : { bytes }) })
      return conn.commit(expected, change)
    },
  })
}

export interface RowsOpening extends RowsOptions {
  /** the stock to open; a fresh one by default */
  readonly stock?: RowsStock
}

function openingOf (ports: unknown, opening: RowsOpening | undefined): { stock: RowsStock, records: RecordStore, options: RowsOptions } {
  if (ports === null || typeof ports !== 'object') throw new TypeError('rows: the ports are an object')
  if ('store' in ports || 'records' in ports) throw new TypeError('rows: the test factories create their record store themselves; the ports name no store')
  const stock = opening?.stock ?? rowsStock()
  const own = STOCKS.get(stock)
  if (own === undefined) throw new TypeError('rows: a stock is one rowsStock() made')
  const records = logged(own.root.connect(), own.calls, ++own.openings)
  return { stock, records, options: { predecessorEnded: opening?.predecessorEnded === true } }
}

/**
 * EXPERIMENTAL, test stocks only: `createEngine` over the rows test format of a stock `rowsStock()` made. The
 * ports are those of `createEngine` without `store`. Rejects, before any mutation, a stock that is not of the
 * format (legacy, moving, another format or mode, damaged).
 */
export async function createRowsEngine (ports: Omit<EnginePorts, 'store'>, modules: readonly HolderModule[], opts?: EngineOptions, opening?: RowsOpening): Promise<{ engine: Engine, stock: RowsStock }> {
  const { stock, records, options } = openingOf(ports, opening)
  return { engine: await createEngineOn(rows(records, options), ports, modules, opts), stock }
}

/**
 * EXPERIMENTAL, test stocks only: `createHolder` over the rows test format of a stock `rowsStock()` made. The
 * ports are those of `createHolder` without `store`. Rejects, before any mutation, a stock that is not of the
 * format (legacy, moving, another format or mode, damaged).
 */
export async function createRowsHolder (ports: Omit<EnginePorts, 'store'>, opts?: HolderOptions, opening?: RowsOpening): Promise<{ holder: Holder, stock: RowsStock }> {
  const { stock, records, options } = openingOf(ports, opening)
  return { holder: await createHolderOn(rows(records, options), ports, opts), stock }
}

/**
 * EXPERIMENTAL, test stocks only: move the one-value stock of a stock `rowsStock()` made into the rows test
 * format (rows-move.ts), on a connection of its own. A result value for everything the stock can cause; the old
 * value stays in force until the activation. A `moving` stock at entry is refused: `clearMove` clears it once its
 * mover has ended.
 */
export async function moveToRows (stock: RowsStock, options: MoveOptions): Promise<MoveResult> {
  const own = STOCKS.get(stock)
  if (own === undefined) throw new TypeError('rows: a stock is one rowsStock() made')
  const conn = own.root.connect()
  try { return await moveRows(conn, options) } finally { conn.close() }
}

/**
 * EXPERIMENTAL, test stocks only: clear the move of a stock `rowsStock()` made that the caller observed as
 * `moving` at `expectedMovingVersion` (`stock.connect().readHead()`) after its mover ended, and nothing else
 * (rows-clear.ts). `predecessorEnded: true` is the caller's acknowledgement; the token cannot establish it.
 */
export async function clearMove (stock: RowsStock, options: ClearOptions): Promise<ClearResult> {
  const own = STOCKS.get(stock)
  if (own === undefined) throw new TypeError('rows: a stock is one rowsStock() made')
  const conn = own.root.connect()
  try { return await clearMoveRows(conn, options) } finally { conn.close() }
}
