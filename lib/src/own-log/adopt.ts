// own-log/adopt — EXPERIMENTAL. From judged records to the holder: every
// sent record that has an effect, and whose envelope is at hand under the
// hash the record names, is adopted (Holder.adoptSentMessage). Everything
// the holder takes on the caller's word there (digest, thread, lifetime) is
// read from a record whose signature and admission were judged, and the
// envelope is the one the record's hash names.
import type { Envelope } from '../delivery.js'
import type { HolderState, Millis } from '../state.js'
import type { ActResult } from '../results.js'
import { envelopeHash, judge } from './record.js'
import type { Judged, OwnRoot } from './record.js'

/** The root of a holder's own log, read from its state: the personal
 *  community and its founding member; null where there is none. */
export function ownRootOf (state: Readonly<HolderState>): OwnRoot | null {
  const c = state.register.community
  if (c === null || !Object.hasOwn(state.groups, c.genesis)) return null
  const founder = state.groups[c.genesis].memberAnchor
  return typeof founder === 'string' ? { group: c.genesis, founder } : null
}

export type AdoptOutcome =
  | { id: string, outcome: 'adopted' }
  /** the record stands, the envelope it names is not at hand: nothing is adopted, and nothing is complete */
  | { id: string, outcome: 'envelope-missing' }
  /** the envelope at hand is not sealed to the key the record names */
  | { id: string, outcome: 'envelope-mismatch' }
  | { id: string, outcome: 'refused', code: string }

/** What the holder is asked for. */
interface Adopter { adoptSentMessage: (sent: { contactId: string, digest: string, threadId: string, rkid: string, envelope: Envelope, expiresAt: Millis }, opts: { when: Millis }) => Promise<ActResult> }

/** Judges the records and has the holder adopt every sent record with an
 *  effect whose envelope is among `envelopes` (looked up by its hash, never
 *  by position or by what it says of itself). Returns the judgement and
 *  what became of each such record. */
export async function adoptJudged (holder: Adopter, root: OwnRoot, records: readonly unknown[], envelopes: readonly Envelope[], when: Millis, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<{ judged: Judged, outcomes: AdoptOutcome[] }> {
  const judged = await judge(root, records, subtle)
  const byHash = new Map<string, Envelope>()
  for (const e of envelopes) {
    try { byHash.set(await envelopeHash(e, subtle), { rkid: e.rkid, epk: e.epk, nonce: e.nonce, ciphertext: e.ciphertext }) } catch { /* not an envelope: it is under no hash */ }
  }
  const outcomes: AdoptOutcome[] = []
  for (const s of judged.sent) {
    const envelope = byHash.get(s.body.envelope)
    if (envelope === undefined) { outcomes.push({ id: s.id, outcome: 'envelope-missing' }); continue }
    if (envelope.rkid !== s.body.keyAgreement) { outcomes.push({ id: s.id, outcome: 'envelope-mismatch' }); continue }
    const r = await holder.adoptSentMessage({ contactId: s.body.contactId, digest: s.body.digest, threadId: s.body.threadId, rkid: s.body.rkid, envelope, expiresAt: s.body.expiresAt }, { when })
    outcomes.push(r.ok ? { id: s.id, outcome: 'adopted' } : { id: s.id, outcome: 'refused', code: r.code })
  }
  return { judged, outcomes }
}
