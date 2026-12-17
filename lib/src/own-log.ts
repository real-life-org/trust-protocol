// own-log — the entry point `@real-life/trust-protocol/own-log`. EXPERIMENTAL:
// it may change or go without a major version, and no application should
// build on it yet. The private profile `x-own-log/0.1` (own-log/record.ts):
// the records the devices of one person keep for each other, how a set of
// them is judged, and how a holder adopts what a judged record says a sister
// device sent (own-log/adopt.ts).
export { OWN_LOG, OWN_RECORD_BOUND, signingInput, recordId, signRecord, envelopeHash, read, formOf, judge } from './own-log/record.js'
export type { AdmitBody, SentBody, OwnRecord, Unsigned, OwnRoot, Verdict, Judged, Read } from './own-log/record.js'
export { ownRootOf, adoptJudged } from './own-log/adopt.js'
export type { AdoptOutcome } from './own-log/adopt.js'
