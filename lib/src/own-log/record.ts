// own-log/record — EXPERIMENTAL. The private profile `x-own-log/0.1`: two
// records the devices of one person keep for each other in the log of the
// person's own community, and how a set of them is judged.
//
//   device.admit   the founding member of the personal community admits a
//                  device: its key, its key for agreement, an id and the
//                  pairing attempt it came from. Signed by the founder's
//                  member anchor.
//   message.sent   a device says it sealed and handed out a message: the
//                  act, the contact, the document's digest, thread and
//                  channel, the hash of the envelope as handed out, its
//                  lifetime. Signed by the device's key; its one parent is
//                  the admission of that key.
//
// A record's id is the digest of the canonical bytes that are signed: every
// member but `sig`. Those bytes hold the profile, the kind, the community
// and everything a holder derives an effect from, so nothing with an effect
// is outside the signature.
//
// What this is not. With one seed on every device (the identity's first
// stage) every device can derive every device key and the founder's: a
// signature here says which device a record is attributed to and binds its
// fields to each other; it proves no exclusive possession. The profile is
// private to the person's own devices, versioned, and no wire standard for
// groups; it differs from Replication §3.4.2 in that the writer is the
// device's key, bound to the member by the admission (the specification
// names the member anchor). Only the admission of a further device is
// built: the founder's own device needs none to read these records.
//
// `judge` is a pure function of the set it is given: the order of arrival
// decides nothing. Where two records contradict each other (two admissions
// of one device id or key, two sent records of one device for one act, two
// for one document) neither has an effect, and both stay as they are.
import { jcs } from '../core.js'
import { base58, digestBytes, edRawOfAnchor, fromBase58 } from '../crypto.js'
import type { Envelope } from '../delivery.js'

export const OWN_LOG = 'x-own-log/0.1'
/** the family of this profile's versions: another version of it is not supported, anything else is malformed */
const FAMILY = /^x-own-log\/\d+\.\d+$/
/** no record of the closed form is larger than this in its canonical form: every member is bounded (a test builds the largest) */
export const OWN_RECORD_BOUND = 4096

export interface AdmitBody { device: string, keyAgreement: string, deviceId: string, attempt: string }
export interface SentBody {
  /** the act of the person on the sending device */
  act: string
  contactId: string
  /** the document's digest, its thread, the own receive key id of the channel and the counterpart's key the envelope is sealed to */
  digest: string
  threadId: string
  rkid: string
  keyAgreement: string
  /** the hash of the envelope as handed out (`envelopeHash`) */
  envelope: string
  /** the document's sender lifetime (ms) */
  expiresAt: number
  mid: string
  sentAt: string
  /** the digest of the text (the text travels apart, or not at all) */
  text: string
}
export type OwnRecord =
  | { v: typeof OWN_LOG, kind: 'device.admit', group: string, parents: string[], signer: string, body: AdmitBody, sig: string }
  | { v: typeof OWN_LOG, kind: 'message.sent', group: string, parents: string[], signer: string, body: SentBody, sig: string }
export type Unsigned = OwnRecord extends infer R ? R extends { sig: string } ? Omit<R, 'sig'> : never : never

const te = new TextEncoder()
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const keysAre = (x: Record<string, unknown>, ...ks: string[]): boolean => Object.keys(x).sort().join(',') === [...ks].sort().join(',')
const text = (x: unknown, max = 256): x is string => typeof x === 'string' && x.length > 0 && x.length <= max
const DIGEST = /^u[A-Za-z0-9_-]{20,128}$/
const ID = /^own:u[A-Za-z0-9_-]{20,128}$/
const digest = (x: unknown): x is string => typeof x === 'string' && DIGEST.test(x)

/** The canonical bytes that are signed and named by the id: the record without `sig`. */
export const signingInput = (r: Unsigned | OwnRecord): Uint8Array => {
  const { v, kind, group, parents, signer, body } = r
  return te.encode(jcs({ v, kind, group, parents, signer, body }))
}
/** A record's id. */
export const recordId = async (r: Unsigned | OwnRecord, subtle?: SubtleCrypto): Promise<string> => 'own:' + await digestBytes(signingInput(r), subtle)
/** Signs a record with the capability of its signer (a KeyProvider's `sign` under the signer's label). */
export async function signRecord (r: Unsigned, sign: (bytes: Uint8Array) => Promise<Uint8Array>): Promise<OwnRecord> {
  return { ...r, sig: 'z' + base58(await sign(signingInput(r))) } as OwnRecord
}
/** The hash of an envelope as it was handed out: over its four members, canonically. */
export const envelopeHash = async (e: Envelope, subtle?: SubtleCrypto): Promise<string> =>
  digestBytes(te.encode(jcs({ rkid: e.rkid, epk: e.epk, nonce: e.nonce, ciphertext: e.ciphertext })), subtle)

/** The form of something handed in as a record: closed, bounded, of this
 *  profile (every member has a length, so the whole has one: OWN_RECORD_BOUND). `unsupported`: another version of this profile, which a later
 *  reader may take; it is kept and has no effect. Never throws. */
export function formOf (x: unknown): 'ok' | 'unsupported' | 'malformed' {
  try {
    if (!isObj(x) || typeof x.v !== 'string') return 'malformed'
    if (x.v !== OWN_LOG) return FAMILY.test(x.v) ? 'unsupported' : 'malformed'
    if (!keysAre(x, 'v', 'kind', 'group', 'parents', 'signer', 'body', 'sig')) return 'malformed'
    if (!digest(x.group) || !text(x.signer) || edRawOfAnchor(x.signer) === null || !text(x.sig, 128) || !isObj(x.body)) return 'malformed'
    if (!Array.isArray(x.parents) || x.parents.length > 1 || !x.parents.every((p) => typeof p === 'string' && ID.test(p))) return 'malformed'
    const b = x.body
    if (x.kind === 'device.admit') {
      if (x.parents.length !== 0 || !keysAre(b, 'device', 'keyAgreement', 'deviceId', 'attempt')) return 'malformed'
      if (!text(b.device) || edRawOfAnchor(b.device) === null || !text(b.keyAgreement) || !text(b.deviceId, 64) || !text(b.attempt, 64)) return 'malformed'
    } else if (x.kind === 'message.sent') {
      if (x.parents.length !== 1 || !keysAre(b, 'act', 'contactId', 'digest', 'threadId', 'rkid', 'keyAgreement', 'envelope', 'expiresAt', 'mid', 'sentAt', 'text')) return 'malformed'
      if (!text(b.act, 128) || !text(b.contactId) || !digest(b.digest) || !text(b.threadId, 64) || !text(b.rkid) || !text(b.keyAgreement) || !digest(b.envelope) || !Number.isSafeInteger(b.expiresAt) || (b.expiresAt as number) < 0 || !text(b.mid, 64) || !text(b.sentAt, 40) || !digest(b.text)) return 'malformed'
    } else return 'malformed'
    return 'ok'
  } catch { return 'malformed' }
}

async function signatureHolds (r: OwnRecord, subtle: SubtleCrypto): Promise<boolean> {
  try {
    const raw = edRawOfAnchor(r.signer)
    const sig = r.sig[0] === 'z' ? fromBase58(r.sig.slice(1)) : null
    if (!raw || !sig || sig.length !== 64 || 'z' + base58(sig) !== r.sig) return false
    const key = await subtle.importKey('raw', raw as BufferSource, { name: 'Ed25519' }, false, ['verify'])
    return await subtle.verify({ name: 'Ed25519' }, key, sig as BufferSource, signingInput(r) as BufferSource)
  } catch { return false }
}

/** Where the records of a person's own log are rooted: the genesis digest
 *  of the personal community, and its founding member's anchor. */
export interface OwnRoot { group: string, founder: string }

export type Verdict =
  | { status: 'valid' }
  /** not judged yet: its parent is not in the set, or it is of another version of this profile */
  | { status: 'held', why: 'missing-parent' | 'unsupported' }
  /** valid by itself and contradicted by another valid record: neither has an effect */
  | { status: 'conflict', why: 'device' | 'act' | 'document' }
  | { status: 'invalid', why: 'malformed' | 'other-group' | 'signature' | 'not-the-founder' | 'unbound-writer' }
  /** the same record again, later in what was handed in */
  | { status: 'duplicate' }

export interface Judged {
  /** one per thing handed in, in that order */
  verdicts: Array<{ id: string | null, verdict: Verdict }>
  /** the admitted devices, by device key */
  devices: Record<string, { admit: string, deviceId: string, keyAgreement: string }>
  /** the sent records that have an effect, by id */
  sent: Array<{ id: string, device: string, body: SentBody }>
}

/** Judges a set of records against the root. A pure function of the set:
 *  the same records in any order give the same verdict for each. */
export async function judge (root: OwnRoot, handedIn: readonly unknown[], subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<Judged> {
  const verdicts: Judged['verdicts'] = []
  const first = new Map<string, { r: OwnRecord, at: number }>()
  for (const [i, x] of handedIn.entries()) {
    const form = formOf(x)
    if (form === 'unsupported') { verdicts.push({ id: null, verdict: { status: 'held', why: 'unsupported' } }); continue }
    if (form !== 'ok') { verdicts.push({ id: null, verdict: { status: 'invalid', why: 'malformed' } }); continue }
    // a copy: what is judged is not what the caller still holds
    const r = JSON.parse(jcs(x)) as OwnRecord
    const id = await recordId(r, subtle)
    if (first.has(id)) { verdicts.push({ id, verdict: { status: 'duplicate' } }); continue }
    first.set(id, { r, at: i })
    verdicts.push({ id, verdict: { status: 'valid' } })   // provisional
  }
  const set = (id: string, verdict: Verdict): void => { verdicts[first.get(id)!.at].verdict = verdict }
  // 1 — each record by itself: the community, the signature, who may sign an admission
  const standing = new Map<string, OwnRecord>()
  for (const [id, { r }] of first) {
    if (r.group !== root.group) { set(id, { status: 'invalid', why: 'other-group' }); continue }
    if (!(await signatureHolds(r, subtle))) { set(id, { status: 'invalid', why: 'signature' }); continue }
    if (r.kind === 'device.admit' && r.signer !== root.founder) { set(id, { status: 'invalid', why: 'not-the-founder' }); continue }
    standing.set(id, r)
  }
  // 2 — admissions: one per device id and one per device key, or none of them
  const admits = [...standing].filter(([, r]) => r.kind === 'device.admit') as Array<[string, Extract<OwnRecord, { kind: 'device.admit' }>]>
  const contradicted = new Set<string>()
  for (const [id, r] of admits) {
    if (admits.some(([other, o]) => other !== id && (o.body.deviceId === r.body.deviceId || o.body.device === r.body.device))) contradicted.add(id)
  }
  const devices: Judged['devices'] = {}
  for (const [id, r] of admits) {
    if (contradicted.has(id)) { set(id, { status: 'conflict', why: 'device' }); continue }
    devices[r.body.device] = { admit: id, deviceId: r.body.deviceId, keyAgreement: r.body.keyAgreement }
  }
  // 3 — sent records: the parent is the admission of the signing key
  const sents: Array<[string, Extract<OwnRecord, { kind: 'message.sent' }>]> = []
  for (const [id, r] of standing) {
    if (r.kind !== 'message.sent') continue
    const parent = r.parents[0]
    if (!first.has(parent)) { set(id, { status: 'held', why: 'missing-parent' }); continue }
    if (devices[r.signer]?.admit !== parent) { set(id, { status: 'invalid', why: 'unbound-writer' }); continue }
    sents.push([id, r])
  }
  // 4 — one record per act of a device, and one per document, or none of them
  const sent: Judged['sent'] = []
  for (const [id, r] of sents) {
    const act = sents.some(([other, o]) => other !== id && o.signer === r.signer && o.body.act === r.body.act)
    const doc = sents.some(([other, o]) => other !== id && o.body.digest === r.body.digest)
    if (act || doc) { set(id, { status: 'conflict', why: act ? 'act' : 'document' }); continue }
    sent.push({ id, device: r.signer, body: r.body })
  }
  return { verdicts, devices, sent }
}
