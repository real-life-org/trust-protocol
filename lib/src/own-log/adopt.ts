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

/** A copy of the four members of something handed in as an envelope, each
 *  read once, or null where one of them is no string. */
function envelopeCopy (e: unknown): Envelope | null {
  try {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return null
    const x = e as Record<string, unknown>
    const c = { rkid: x.rkid, epk: x.epk, nonce: x.nonce, ciphertext: x.ciphertext }
    return typeof c.rkid === 'string' && typeof c.epk === 'string' && typeof c.nonce === 'string' && typeof c.ciphertext === 'string' ? c as Envelope : null
  } catch { return null }
}

/** Judges the records and has the holder adopt every sent record with an
 *  effect whose envelope is among `envelopes` (looked up by its hash, never
 *  by position or by what it says of itself). Returns the judgement, what
 *  became of each such record, and `nextDueAt`: the earliest time the
 *  holder named for the documents it adopted in this call (the timer
 *  contract of every holder act: the application calls `tick` and `resume`
 *  then, and an adopted document that got no acknowledgement is given up),
 *  absent where it named none.
 *
 *  The caller answers for two things. The root is the holder's own
 *  (`ownRootOf` of its state): a root from anywhere else makes its founder
 *  the authority. And the records are the whole stock it holds: nothing is
 *  remembered here between calls, so a contradiction is seen only among
 *  what is handed in together. */
export async function adoptJudged (holder: Adopter, root: OwnRoot, records: readonly unknown[], envelopes: readonly unknown[], when: Millis, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<{ judged: Judged, outcomes: AdoptOutcome[], nextDueAt?: Millis }> {
  // copies of everything before anything waits: the envelope that is hashed is the one that is handed on
  const copies = envelopes.map(envelopeCopy).filter((e): e is Envelope => e !== null)
  const fixedRoot: OwnRoot = { group: String(root?.group), founder: String(root?.founder) }
  const stock = [...records]
  const judged = await judge(fixedRoot, stock, subtle)
  const byHash = new Map<string, Envelope>()
  for (const e of copies) {
    try { byHash.set(await envelopeHash(e, subtle), e) } catch { /* not writable canonically: it is under no hash */ }
  }
  const outcomes: AdoptOutcome[] = []
  let nextDueAt: Millis | undefined
  for (const s of judged.sent) {
    const envelope = byHash.get(s.body.envelope)
    if (envelope === undefined) { outcomes.push({ id: s.id, outcome: 'envelope-missing' }); continue }
    if (envelope.rkid !== s.body.keyAgreement) { outcomes.push({ id: s.id, outcome: 'envelope-mismatch' }); continue }
    const r = await holder.adoptSentMessage({ contactId: s.body.contactId, digest: s.body.digest, threadId: s.body.threadId, rkid: s.body.rkid, envelope: { ...envelope }, expiresAt: s.body.expiresAt }, { when })
    outcomes.push(r.ok ? { id: s.id, outcome: 'adopted' } : { id: s.id, outcome: 'refused', code: r.code })
    if (r.ok && typeof r.nextDueAt === 'number' && Number.isSafeInteger(r.nextDueAt)) nextDueAt = nextDueAt === undefined ? r.nextDueAt : Math.min(nextDueAt, r.nextDueAt)
  }
  return { judged, outcomes, ...(nextDueAt !== undefined ? { nextDueAt } : {}) }
}
