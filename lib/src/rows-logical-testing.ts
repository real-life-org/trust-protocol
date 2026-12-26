// rows-logical-testing — EXPERIMENTAL, TEST STOCKS ONLY: holders and engines over the logical rows test format
// (engine-logical.ts, rows-logical.ts) in an `InMemoryRecordStore`, exported from `./testing` and nowhere else.
//
// The boundary is that of rows-testing.ts: `createHolder` and `createEngine` refuse a record store; the factories
// here take no record store from their caller, only a stock handle this module made (`logicalStock()`,
// `logicalStockFrom(state)`), which creates its `InMemoryRecordStore` itself. The handle has the shape of a
// `RowsStock` (raw connections, the calls of the engines opened on it, commits begun, the stored state), so that
// tests drive both row formats alike; a commit's call carries the bytes the port measures for it.
//
// `logicalStockFrom(state)` writes a given holder state (decoded first: an older codec is migrated to the current
// one, as a load of the one value would; the format itself holds the current codec only) as rows into a fresh stock, in as many commits as the port's limits need, for loading the
// saved measuring stocks. It is not the move of an installation: no `moving` state, no old value, an empty
// record store only.
//
// `moveToLogicalRows` is that move (rows-move-logical.ts): the one-value stock of a record store, in place. `clearMoveOn`
// clears a move whose mover has ended, at the version the caller observed (rows-clear.ts).
//
// Every entrance that reads or writes rows takes the row key (`rowKey`, rows-key.ts): a non-extractable WebCrypto key
// for HMAC with SHA-256, the host's own. There is no default: an entrance without one refuses with a TypeError, and a
// stock is read only under the key it was written with (`store-row-key`).
//
// The exceptions to that boundary, for an app's measuring harness on its own adapter (an IndexedDB adapter
// against `recordStoreContract`): `writeLogicalStockFrom` writes a state as `logicalStockFrom` does into a record
// store the caller gives, which must be empty, and `createLogicalHolderOn` opens a holder on the format over a
// record store the caller gives; `moveToLogicalRows` and `clearMoveOn` move and clear in one. An installation whose value is
// moved by them has a stock no released library opens. Test stocks only, as everything here: the format is no format a device keeps.
import { decodeState, encodeKeeping } from './codec.js'
import { platformSubtle } from './crypto.js'
import { randomEntropy } from './entropy.js'
import { InMemoryRecordStore } from './record-store-memory.js'
import { loadLogical, writeLogicalStock } from './rows-logical.js'
import { moveLogical } from './rows-move-logical.js'
import type { LogicalMoveOptions, LogicalMoveResult } from './rows-move-logical.js'
import { clearMoveRows } from './rows-clear.js'
import type { ClearOptions, ClearResult } from './rows-clear.js'
import { RowKeys } from './rows-key.js'
import type { RowKeyOptions } from './rows-key.js'
import { logicalRows } from './engine-logical.js'
import type { LogicalOptions } from './engine-logical.js'
import { logged } from './rows-testing.js'
import type { RowsCall } from './rows-testing.js'
import { createEngineOn } from './engine.js'
import type { Engine, EngineOptions, EnginePorts, HolderModule } from './engine.js'
import { createHolderOn } from './holder-api.js'
import type { Holder, HolderOptions } from './holder-api.js'
import type { RecordStore } from './record-store.js'

/** EXPERIMENTAL, test stocks only: a stock of the logical rows test format, made by `logicalStock()` or `logicalStockFrom()`. */
export interface LogicalStock {
  /** a raw connection of its own on the stock: faults, barriers, damage, raw commits */
  connect (): InMemoryRecordStore
  /** the record store calls of the engines opened on this stock, in order; `opening` counts them from 1 */
  readonly calls: RowsCall[]
  /** commits that reached their transaction on this stock */
  readonly commitsBegun: number
  /** the stored state as its rows join (null: the stock is empty), not validated by the codec, read through a
   *  connection of its own under the row key given; a stock the format does not read throws, one
   *  whose head is refused the refusal itself */
  state (options: RowKeyOptions): Promise<unknown>
}

const STOCKS = new WeakMap<object, { root: InMemoryRecordStore, calls: RowsCall[], openings: number }>()

/** EXPERIMENTAL, test stocks only. A fresh, empty stock of the logical rows test format in memory. */
export function logicalStock (): LogicalStock {
  const root = new InMemoryRecordStore()
  const calls: RowsCall[] = []
  const handle: LogicalStock = Object.freeze({
    connect: () => root.connect(),
    calls,
    get commitsBegun () { return root.commitsBegun },
    async state (options: RowKeyOptions): Promise<unknown> {
      const check = await new RowKeys(options, platformSubtle()).check()
      const conn = root.connect()
      try {
        const got = await loadLogical(conn, check, null)
        if (got.kind === 'empty') return null
        if (got.kind === 'head-refused') throw got.refusal
        if (got.kind !== 'loaded') throw new Error(`logical: the stock cannot be read: ${JSON.stringify(got)}`)
        return got.state
      } finally { conn.close() }
    },
  })
  STOCKS.set(handle, { root, calls, openings: 0 })
  return handle
}

/**
 * EXPERIMENTAL, test stocks only. A fresh stock holding `state`: decoded first (as a load of the one value
 * decodes it, an older codec migrated), then written as rows in paged commits under the row key given, no attempt listed.
 */
export async function logicalStockFrom (state: unknown, options: RowKeyOptions): Promise<LogicalStock> {
  const keys = new RowKeys(options, platformSubtle())
  const decoded = encodeKeeping(decodeState(state)).decoded()
  const stock = logicalStock()
  const conn = (STOCKS.get(stock) as { root: InMemoryRecordStore }).root.connect()
  try { await writeLogicalStock(conn, decoded, keys, randomEntropy()) } finally { conn.close() }
  return stock
}

export interface LogicalOpening extends LogicalOptions {
  /** the stock to open; a fresh one by default */
  readonly stock?: LogicalStock
}

/**
 * EXPERIMENTAL, test stocks only: `logicalStockFrom` into a record store the caller gives (an adapter of an app,
 * for its measuring harness), which must be empty. Returns the token and the number of commits.
 */
export async function writeLogicalStockFrom (records: RecordStore, state: unknown, options: RowKeyOptions): Promise<{ version: string, commits: number }> {
  const keys = new RowKeys(options, platformSubtle())
  return writeLogicalStock(records, encodeKeeping(decodeState(state)).decoded(), keys, randomEntropy())
}

/**
 * EXPERIMENTAL, test stocks only: `createLogicalHolder` over a record store the caller gives (an adapter of an app,
 * for its measuring harness) instead of a stock this module made. Its calls are not recorded.
 */
export async function createLogicalHolderOn (records: RecordStore, ports: Omit<EnginePorts, 'store'>, opts: HolderOptions | undefined, options: LogicalOptions): Promise<Holder> {
  // ports that name a store or a record store are refused by createEngineOn, the one place that judges them
  return createHolderOn(logicalRows(records, optionsOf(options)), ports, opts)
}

/**
 * EXPERIMENTAL, test stocks only: move the one-value stock of a record store the caller gives into the logical rows test
 * format, in place, under the row key it is to be opened with (rows-move-logical.ts: the rules, and what a host does with
 * each result). A result value for everything the stock can cause; the old value stays in force until the activation. A
 * `moving` stock is refused: `clearMoveOn` clears it once its mover has ended. The caller sees to it that no other
 * writer runs meanwhile, or bears that the move begins again.
 */
export async function moveToLogicalRows (records: RecordStore, options: Omit<LogicalMoveOptions, 'entropy'> & { readonly entropy?: LogicalMoveOptions['entropy'] }): Promise<LogicalMoveResult> {
  const { rowKey, subtle, onProgress, pageBytes, pageSize, entropy = randomEntropy() } = options ?? {}
  return moveLogical(records, { rowKey, entropy, subtle, onProgress, pageBytes, pageSize })
}

/**
 * EXPERIMENTAL, test stocks only: clear the move the caller observed as `moving` at `expectedMovingVersion`
 * (`records.readHead()`) after its mover ended, and nothing else (rows-clear.ts). `predecessorEnded: true` is the caller's
 * acknowledgement; the token cannot establish it.
 */
export async function clearMoveOn (records: RecordStore, options: ClearOptions): Promise<ClearResult> {
  return clearMoveRows(records, options)
}

/** the options of the format out of what a caller gave: read once; a missing row key is refused by `RowKeys` */
const optionsOf = (o: LogicalOptions | undefined): LogicalOptions => ({ rowKey: o?.rowKey as CryptoKey, predecessorEnded: o?.predecessorEnded === true })

function openingOf (ports: unknown, opening: LogicalOpening): { stock: LogicalStock, records: RecordStore, options: LogicalOptions } {
  if (ports === null || typeof ports !== 'object') throw new TypeError('logical: the ports are an object')
  if ('store' in ports || 'records' in ports) throw new TypeError('logical: the test factories create their record store themselves; the ports name no store')
  const stock = opening?.stock ?? logicalStock()
  const own = STOCKS.get(stock)
  if (own === undefined) throw new TypeError('logical: a stock is one logicalStock() or logicalStockFrom() made')
  const records = logged(own.root.connect(), own.calls, ++own.openings)
  return { stock, records, options: optionsOf(opening) }
}

/** EXPERIMENTAL, test stocks only: `createEngine` over the logical rows test format of a stock this module made. */
export async function createLogicalEngine (ports: Omit<EnginePorts, 'store'>, modules: readonly HolderModule[], opts: EngineOptions | undefined, opening: LogicalOpening): Promise<{ engine: Engine, stock: LogicalStock }> {
  const { stock, records, options } = openingOf(ports, opening)
  return { engine: await createEngineOn(logicalRows(records, options), ports, modules, opts), stock }
}

/** EXPERIMENTAL, test stocks only: `createHolder` over the logical rows test format of a stock this module made. */
export async function createLogicalHolder (ports: Omit<EnginePorts, 'store'>, opts: HolderOptions | undefined, opening: LogicalOpening): Promise<{ holder: Holder, stock: LogicalStock }> {
  const { stock, records, options } = openingOf(ports, opening)
  return { holder: await createHolderOn(logicalRows(records, options), ports, opts), stock }
}
