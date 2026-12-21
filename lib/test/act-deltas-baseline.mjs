// The baselines of act-deltas.test.mjs: what each kind of act changes in the state today, per scenario of
// delta-stock.mjs. Shared with engine-logical-deltas.test.mjs, which pins the rows the logical rows test format
// writes against them.

const BASE = ['commitSeq', 'lastWhen']
/**
 * Today's numbers, per scenario: commits, rows touched (an entry added, removed or changed), rows with an entry
 * rebuilt equal, entries changed and rebuilt equal (a number, or per size where it differs), and the bytes of
 * the entries written (per size).
 */
export const BASELINE = {
  send: { commits: 1, touched: [...BASE, 'acts', 'outbox'], rebuilt: [], entries: 4, rebuiltEqual: 0, bytes: { 5: 1797, 20: 1797, 30: 1797 } },
  // the effect with the acknowledgement, the inbox entry, the rate, the completion record
  receive: { commits: 1, touched: [...BASE, 'effects', 'messages.inbox', 'messages.rates', 'messages.records'], rebuilt: [], entries: 6, rebuiltEqual: 0, bytes: { 5: 1756, 20: 1756, 30: 1756 } },
  'report-accepted': { commits: 1, touched: [...BASE, 'outbox'], rebuilt: [], entries: 3, rebuiltEqual: 0, bytes: { 5: 1365, 20: 1365, 30: 1365 } },
  'receive-receipt': { commits: 1, touched: [...BASE, 'effects', 'outbox'], rebuilt: [], entries: 4, rebuiltEqual: 0, bytes: { 5: 1458, 20: 1458, 30: 1458 } },
  trust: { commits: 1, touched: [...BASE, 'acts', 'contacts', 'duties'], rebuilt: [], entries: 5, rebuiltEqual: 0, bytes: { 5: 879, 20: 879, 30: 879 } },
  // a new contact object for the setting it has (trust/mapping.ts:444, changeSettings): rebuilt equal
  'set-class-same': { commits: 1, touched: [...BASE, 'acts'], rebuilt: ['contacts'], entries: 3, rebuiltEqual: 1, bytes: { 5: 178, 20: 178, 30: 178 } },
  // register.labels is one array of every own pair label, rewritten whole (identity-state.ts:117)
  show: {
    commits: 1, touched: [...BASE, 'acts', 'addresses.keys', 'register.labels', 'register.pairNonces', 'sharedConnect.enactments'], rebuilt: [], entries: 7, rebuiltEqual: 0,
    bytes: { 5: 3008, 20: 3834, 30: 4384 }, // baseline: grows with the stock today
  },
  // eighteen commits of the hub: the ceremony, the probes, the transport's reports. register.labels,
  // entryOrder.heads (trust/continuity.ts:489) and messages.ready (message/holder.ts:360) are whole arrays over
  // every contact, and the new relationship carries the prior candidates (trust/continuity.ts:459)
  encounter: {
    commits: 18,
    touched: [...BASE, 'acts', 'addresses.keys', 'contacts', 'duties', 'effects', 'encounter.records', 'entryOrder.heads', 'messages.ready', 'openings.count', 'openings.led', 'outbox', 'register.labels', 'register.pairNonces', 'relationships'],
    rebuilt: [], entries: 68, rebuiltEqual: 0,
    bytes: { 5: 260530, 20: 281092, 30: 294792 }, // baseline: grows with the stock today
  },
  latch: { commits: 1, touched: [...BASE, 'encounter.challenges'], rebuilt: [], entries: 3, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // nothing due: a commit of the time alone, the whole state written again
  'tick-idle': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // everything past its retention goes in one commit; the ready marks are filtered into a new equal array
  // (message/holder.ts:380)
  'tick-expire': {
    commits: 1, touched: [...BASE, 'acts', 'effects', 'messages.records', 'outbox', 'relationships'], rebuilt: ['messages.ready'], rebuiltEqual: 1,
    entries: { 5: 97, 20: 382, 30: 572 }, // baseline: grows with the stock today
    bytes: { 5: 54789, 20: 241749, 30: 385264 }, // baseline: grows with the stock today
  },
  'resume-idle': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // the held acknowledgement is not offered; resume serialises the whole effect cache twice (engine.ts:1946-1967)
  // and commits the time alone
  'resume-held': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
}

/** The same with the recognition register, where it differs from the plain hub (sizes 5 and 20). */
export const BASELINE_RECOGNITION = {
  // the register's facts and rest are rebuilt by every event the register takes (trust/pair-register.ts:208,
  // settle, and :493): the rest rebuilt equal, the facts once equal and once grown by the new tuple
  encounter: {
    commits: 18,
    touched: [...BASELINE.encounter.touched, 'recognition.anchors', 'recognition.register.facts'],
    rebuilt: ['recognition.register.facts', 'recognition.register.rest'], entries: 73, rebuiltEqual: 4,
    bytes: { 5: 256155, 20: 261974 }, // baseline: grows with the stock today
  },
  'tick-expire': {
    commits: 1, touched: [...BASELINE['tick-expire'].touched, 'recognition.register.facts'], rebuilt: ['messages.ready', 'recognition.register.rest'], rebuiltEqual: 2,
    entries: { 5: 98, 20: 383 }, // baseline: grows with the stock today
    bytes: { 5: 53677, 20: 214297 }, // baseline: grows with the stock today
  },
}

