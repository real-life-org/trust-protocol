// @real-life/trust-protocol/testing — tools for tests, vectors and
// adapter authors (lib Stage 2, note §4.6). Not for production holders.
// continuityTestModule opens a fresh tuple directly (continuity.newTuple),
// for tests that need one without a ceremony; holders meet through the
// encounter's acts (show, scan) since PR 7a.
export { InMemoryStore } from './store-memory.js'
export { memoryLog } from './log-memory.js'
export type { MemoryLog } from './log-memory.js'
export { scriptedEntropy } from './entropy.js'
export type { EntropyScript } from './entropy.js'
export { storeContract } from './store-contract.js'
export type { ContractHarness } from './store-contract.js'
export { loginStoreContract } from './login/store-contract.js'
export type { LoginStoreStock, LoginStoreHarness } from './login/store-contract.js'
// experimental: the record store's reference in memory and its suite
export { InMemoryRecordStore } from './record-store-memory.js'
export type { RecordFault, RecordDamage, RecordHold } from './record-store-memory.js'
export { recordStoreContract } from './record-store-contract.js'
export type { RecordStock, RecordStoreConnection, RecordStoreHarness } from './record-store-contract.js'
// experimental, test stocks only: holders and engines over the rows test format in an InMemoryRecordStore the
// factory creates itself (rows-testing.ts), the explicit move of such a stock's one value into that format, and
// the clearing of a move whose mover has ended, at an observed version;
// createHolder and createEngine refuse a record store
export { rowsStock, createRowsHolder, createRowsEngine, moveToRows, clearMove } from './rows-testing.js'
export type { RowsStock, RowsCall, RowsOpening } from './rows-testing.js'
export type { MoveOptions, MoveResult } from './rows-move.js'
export type { ClearOptions, ClearResult } from './rows-clear.js'
// experimental, test stocks only: holders and engines over the logical rows test format (a row of the store per
// row of the cut; a commit writes the rows the act changed), in an InMemoryRecordStore the factory creates itself, and,
// over a record store the caller gives, the move of its one value into that format and the clearing of such a move
export { logicalStock, logicalStockFrom, createLogicalHolder, createLogicalEngine, createLogicalHolderOn, writeLogicalStockFrom, moveToLogicalRows, clearMoveOn } from './rows-logical-testing.js'
export type { LogicalStock, LogicalOpening } from './rows-logical-testing.js'
export type { LogicalOptions } from './engine-logical.js'
export type { LogicalMoveOptions, LogicalMoveProgress, LogicalMoveReason, LogicalMoveResult, LogicalMoveStock } from './rows-move-logical.js'
export type { RowKeyOptions } from './rows-key.js'
export { emptyState } from './state.js'
export { stateBuilder, emptyTuple } from './state-builder.js'
export type { StateBuilder, TupleSpec, RelationshipSpec } from './state-builder.js'
export { freezeDeep } from './util-freeze.js'
export { sampleState, openPromptModule, OPEN_PROMPT } from './fixtures.js'
export { continuityTestModule, NEW_TUPLE } from './trust/continuity.js'
export type { NewTupleInput } from './trust/continuity.js'
export type { OpenPromptInput } from './fixtures.js'
export { stateViolations, transitionViolations, commitViolations } from './invariants.js'
export type { CommitOp, Violation } from './invariants.js'
export { forgeMapping } from './forge.js'
export type { ForgeMappingInput } from './forge.js'
// the live schema bundle (deep-frozen) and the wire-artifact types generated
// from the same schemas (wire.ts): they track the repository's castings, so
// they are test and tooling material, not the pinned root surface
export { SCHEMAS } from './schemas.js'
export type * as wire from './wire.js'
