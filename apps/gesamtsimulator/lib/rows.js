// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// @real-life/trust-protocol/rows — EXPERIMENTAL: a holder over the rows of a `RecordStore` (record-store.ts) instead of
// the one value of a `Store`: opening it, moving a one-value stock into rows, and clearing a move whose mover has ended.
//
// WHAT EXPERIMENTAL MEANS HERE. The format has a test name (`test-logical-4`, rows-logical.ts). A library with a later cut
// or with another name of the format does not read a stock written now: it refuses it (`store-unsupported`) and writes
// nothing. There is no migration between test formats, and none back into the one value. So a host puts no stock into
// rows that it cannot do without.
//
// THE ORDER for a host, before a holder is opened and with no other writer of the stock running:
//
//   1. the state of the stock: `(await records.readHead()).kind`. The port says it; nothing here is needed for it
//        empty     open: the opening creates the stock
//        records   open
//        legacy    the one value: move, then open; or open the one value over its `Store` as before
//        moving    the one value with rows of a move beside it: once the mover has ended, clear at the version read, then as
//                  `legacy`. The one value can be opened as before here too
//   2. `moveToRecords`, for `legacy`. Its result says in `stock.next` what the host does (rows-move-logical.ts, WHAT A HOST
//      DOES WITH A RESULT): `open-rows`, `later`, `stop`
//   3. `createHolderOnRecords`. It refuses `legacy` and `moving` (`store-read`) and never moves by itself
//
// The three calls take the record store first, then their options. The row key is the host's (rows-key.ts): one key for the
// whole life of a stock, the same in the move and in every opening. A stock under another one is refused.
//
// This entry holds none of the helpers of `./testing`: no store in memory, no scripted entropy, not the chunk format
// (test/rows-entry.test.mjs walks its imports). The port, its error, its limits and its checks are in the root.
import { logicalOptions, logicalRows } from './engine-logical.js';
import { randomEntropy } from './entropy.js';
import { createHolderOn } from './holder-api.js';
import { clearMoveRows } from './rows-clear.js';
import { moveLogical } from './rows-move-logical.js';
const CALLS = ['readHead', 'get', 'scan', 'commit'];
/** A record store has the four calls of the port: anything else in its place is the caller's error. */
function recordStoreGiven(records) {
    const given = records;
    if (CALLS.some((c) => typeof given?.[c] !== 'function'))
        throw new TypeError(`rows: the first argument is a RecordStore (${CALLS.join(', ')})`);
    return records;
}
/**
 * EXPERIMENTAL. `createHolder` over the rows of `records`; `ports` are those of `createHolder` without `store`. An empty
 * stock is created. Every other stock but one of this format, codec and row key is refused before anything is written,
 * with an `InfraError`: `store-read` (`legacy`, `moving`, a failed read), `store-row-key`, `store-unsupported`,
 * `store-damaged`; a stock of another codec with the codec's `StateCodecError`. A missing or unfit row key is a TypeError.
 */
export async function createHolderOnRecords(records, options, ports, opts) {
    // ports that name a store or a record store are refused by createEngineOn, the one place that judges them
    return createHolderOn(logicalRows(recordStoreGiven(records), logicalOptions(options)), ports, opts);
}
/**
 * EXPERIMENTAL. Move the one value of `records` into rows, in place (rows-move-logical.ts states the rules). The old value
 * stays in force until the one commit that activates the rows. Everything the stock can cause is a result, whose `stock`
 * says what stands now and what comes next. A `moving` stock is refused, and the whole old value decoded for it: call
 * again at a later start, never in a loop. The caller sees to it that no other writer runs meanwhile, or bears that the
 * move begins again.
 */
export async function moveToRecords(records, options) {
    const { rowKey, subtle, onProgress, entropy = randomEntropy() } = options ?? {};
    return moveLogical(recordStoreGiven(records), { rowKey, entropy, subtle, onProgress });
}
/**
 * EXPERIMENTAL. Clear the move observed as `moving` at `expectedMovingVersion` (`records.readHead()`) after its mover
 * ended, and nothing else (rows-clear.ts); the one value stays in force. `predecessorEnded: true` is the caller's
 * statement; the version cannot establish it.
 */
export async function clearMoveToRecords(records, options) {
    const { expectedMovingVersion, predecessorEnded } = options ?? {};
    return clearMoveRows(recordStoreGiven(records), { expectedMovingVersion, predecessorEnded });
}
