// own-log — the entry point `@real-life/trust-protocol/own-log`. EXPERIMENTAL:
// it may change or go without a major version, and no application should
// build on it yet. The private profile `x-own-log/0.1` (own-log/record.ts):
// the records the devices of one person keep for each other and how a set
// of them is judged. A holder keeps such records in its own stock
// (Holder.takeOwn, own/holder.ts) and derives from it each time it is asked.
export { OWN_LOG, OWN_LOG_2, OWN_LOG_VERSIONS, OWN_RECORD_BOUND, signingInput, recordId, signRecord, wireOf, envelopeHash, read, formOf, standsAlone, relate, judge } from './own-log/record.js'
export type { AdmitBody, SentBody, OwnRecord, OwnRecord2, OwnWire, OwnLogVersion, Unsigned, OwnRoot, Verdict, Judged, Related, SentStatement, Read } from './own-log/record.js'
export { ownRootOf } from './own-log/root.js'
