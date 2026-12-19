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
// decides nothing, and what does not stand by itself (a rendering with a
// signature that does not hold) takes nothing from one that does. Where two
// records contradict each other neither has an effect, and both stay as
// they are: two admissions of one device id or of one key; two sent records
// of one device for one act; and, a rule of this profile's own, two sent
// records for one document, whichever admitted devices signed them and
// whether or not an envelope is at hand (with one seed on every device a
// second claim to a document is a fault somewhere, and nothing here can say
// where). Within this version two records of one act with the same content
// are one record (the id covers every member); telling "the same sending
// said twice" from a contradiction across versions is the next version's.
//
// What is judged is the set handed in, and nothing is remembered: a caller
// that hands in less than it holds gets the judgement of less. The whole
// stock goes in every time.
import { jcs } from '../core.js'
import { base58, digestBytes, edRawOfAnchor, fromBase58 } from '../crypto.js'
import type { Envelope } from '../delivery.js'

export const OWN_LOG = 'x-own-log/0.1'
/** the family of this profile's versions: another version of it is not supported, anything else is malformed */
const FAMILY = /^x-own-log\/\d+\.\d+$/
/** the bytes a record may have in its canonical form, signature included (UTF-8, as JCS writes it) */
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
export const recordId = async (r: Unsigned | OwnRecord, subtle?: SubtleCrypto): Promise<string> => { const bytes = signingInput(r); return 'own:' + await digestBytes(bytes, subtle) }
/** Signs a record with the capability of its signer (a KeyProvider's `sign` under the signer's label). */
export async function signRecord (r: Unsigned, sign: (bytes: Uint8Array) => Promise<Uint8Array>): Promise<OwnRecord> {
  // read before anything waits, with a signature of the right length in its
  // place: what is signed is the copy, and what comes back is what `read` takes
  const draft = read({ ...r, sig: 'z' + '1'.repeat(64) })
  if (draft.form !== 'ok') throw new TypeError(`own-log: not a record of ${OWN_LOG} (${draft.form})`)
  const sig = await sign(draft.bytes)
  if (!(sig instanceof Uint8Array) || sig.length !== 64) throw new TypeError('own-log: the signer gave no Ed25519 signature')
  const signed = { ...draft.record, sig: 'z' + base58(new Uint8Array(sig)) }
  const done = read(signed)
  if (done.form !== 'ok') throw new TypeError(`own-log: the signed record is not one (${done.form})`)
  return done.record
}
/** The hash of an envelope as it was handed out: over its four members, canonically. */
export const envelopeHash = async (e: Envelope, subtle?: SubtleCrypto): Promise<string> =>
  digestBytes(te.encode(jcs({ rkid: e.rkid, epk: e.epk, nonce: e.nonce, ciphertext: e.ciphertext })), subtle)

/** What `read` makes of something handed in as a record. */
export type Read =
  /** `raw`: the whole record in its canonical form, signature included, as it is kept */
  | { form: 'ok', record: OwnRecord, bytes: Uint8Array, raw: string }
  /** another version of this profile: not read further here; `raw` is its canonical form, kept for a reader that knows the version */
  | { form: 'unsupported', v: string, raw: string }
  | { form: 'malformed' }
  | { form: 'oversize' }

/** Reads something handed in as a record, once, for everything that
 *  follows: a copy of it in the closed form of this profile, with the
 *  canonical bytes that are signed. What cannot be written canonically, or
 *  is larger than the bound in its canonical form with its signature, is
 *  not a record. Synchronous: nothing of the caller's is read after this
 *  returns. Never throws. The one way in, for `judge` and for `signRecord`. */
export function read (x: unknown): Read {
  try {
    // the copy first, through the canonical form: what cannot be written so
    // (a lone surrogate, a number that is none) ends here, and everything
    // below, the version included, is read from the copy alone
    const whole = jcs(x)
    const c: unknown = JSON.parse(whole)
    if (!isObj(c) || typeof c.v !== 'string') return { form: 'malformed' }
    if (c.v !== OWN_LOG) {
      if (!FAMILY.test(c.v)) return { form: 'malformed' }
      return te.encode(whole).length > OWN_RECORD_BOUND ? { form: 'oversize' } : { form: 'unsupported', v: c.v, raw: whole }
    }
    if (!keysAre(c, 'v', 'kind', 'group', 'parents', 'signer', 'body', 'sig')) return { form: 'malformed' }
    if (!digest(c.group) || !text(c.signer) || edRawOfAnchor(c.signer) === null || !text(c.sig, 128) || !isObj(c.body)) return { form: 'malformed' }
    if (!Array.isArray(c.parents) || c.parents.length > 1 || !c.parents.every((p) => typeof p === 'string' && ID.test(p))) return { form: 'malformed' }
    const b = c.body
    if (c.kind === 'device.admit') {
      if (c.parents.length !== 0 || !keysAre(b, 'device', 'keyAgreement', 'deviceId', 'attempt')) return { form: 'malformed' }
      if (!text(b.device) || edRawOfAnchor(b.device) === null || !text(b.keyAgreement) || !text(b.deviceId, 64) || !text(b.attempt, 64)) return { form: 'malformed' }
    } else if (c.kind === 'message.sent') {
      if (c.parents.length !== 1 || !keysAre(b, 'act', 'contactId', 'digest', 'threadId', 'rkid', 'keyAgreement', 'envelope', 'expiresAt', 'mid', 'sentAt', 'text')) return { form: 'malformed' }
      if (!text(b.act, 128) || !text(b.contactId) || !digest(b.digest) || !text(b.threadId, 64) || !text(b.rkid) || !text(b.keyAgreement) || !digest(b.envelope) || !Number.isSafeInteger(b.expiresAt) || (b.expiresAt as number) < 0 || !text(b.mid, 64) || !text(b.sentAt, 40) || !digest(b.text)) return { form: 'malformed' }
    } else return { form: 'malformed' }
    if (te.encode(whole).length > OWN_RECORD_BOUND) return { form: 'oversize' }
    const record = c as unknown as OwnRecord
    return { form: 'ok', record, bytes: signingInput(record), raw: whole }
  } catch { return { form: 'malformed' } }
}
/** The form alone (`read`). */
export const formOf = (x: unknown): Read['form'] => read(x).form

async function signatureHolds (r: OwnRecord, bytes: Uint8Array, subtle: SubtleCrypto): Promise<boolean> {
  try {
    const raw = edRawOfAnchor(r.signer)
    const sig = r.sig[0] === 'z' ? fromBase58(r.sig.slice(1)) : null
    if (!raw || !sig || sig.length !== 64 || 'z' + base58(sig) !== r.sig) return false
    const key = await subtle.importKey('raw', raw as BufferSource, { name: 'Ed25519' }, false, ['verify'])
    return await subtle.verify({ name: 'Ed25519' }, key, sig as BufferSource, bytes as BufferSource)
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
  | { status: 'invalid', why: 'malformed' | 'oversize' | 'other-group' | 'signature' | 'not-the-founder' | 'unbound-writer' }
  /** a record that stands, handed in again */
  | { status: 'duplicate' }

export interface Judged {
  /** one per thing handed in, in that order */
  verdicts: Array<{ id: string | null, verdict: Verdict }>
  /** the admitted devices, by device key */
  devices: Record<string, { admit: string, deviceId: string, keyAgreement: string }>
  /** the sent records that have an effect, by id */
  sent: Array<{ id: string, device: string, body: SentBody }>
}

/** Whether one record stands by itself against the root: its community,
 *  its signature, and who may sign an admission. Its id, and the fault or
 *  null. What stands by itself is what a stock keeps; how the records of a
 *  stock stand to each other is `relate`. */
export async function standsAlone (root: OwnRoot, x: Extract<Read, { form: 'ok' }>, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<{ id: string, fault: Extract<Verdict, { status: 'invalid' }> | null }> {
  const group = String(root?.group), founder = String(root?.founder)
  const r = x.record
  const id = 'own:' + await digestBytes(x.bytes, subtle)
  const fault: Extract<Verdict, { status: 'invalid' }> | null = r.group !== group ? { status: 'invalid', why: 'other-group' }
    : !(await signatureHolds(r, x.bytes, subtle)) ? { status: 'invalid', why: 'signature' }
      : r.kind === 'device.admit' && r.signer !== founder ? { status: 'invalid', why: 'not-the-founder' } : null
  return { id, fault }
}

/** How the records of a stock stand to each other: every one of them
 *  stands by itself (`standsAlone`), by its id. Synchronous and pure: a
 *  function of the set. */
export function relate (standing: ReadonlyMap<string, OwnRecord>): { verdicts: Map<string, Verdict>, devices: Judged['devices'], sent: Judged['sent'] } {
  const verdicts = new Map<string, Verdict>()
  for (const id of standing.keys()) verdicts.set(id, { status: 'valid' })
  // admissions: one per device id and one per device key, or none of them
  const admits = [...standing].filter(([, r]) => r.kind === 'device.admit') as Array<[string, Extract<OwnRecord, { kind: 'device.admit' }>]>
  const devices: Judged['devices'] = {}
  for (const [id, r] of admits) {
    if (admits.some(([other, o]) => other !== id && (o.body.deviceId === r.body.deviceId || o.body.device === r.body.device))) { verdicts.set(id, { status: 'conflict', why: 'device' }); continue }
    devices[r.body.device] = { admit: id, deviceId: r.body.deviceId, keyAgreement: r.body.keyAgreement }
  }
  // sent records: the parent is the admission of the signing key
  const sents: Array<[string, Extract<OwnRecord, { kind: 'message.sent' }>]> = []
  for (const [id, r] of standing) {
    if (r.kind !== 'message.sent') continue
    const parent = r.parents[0]
    if (!standing.has(parent)) { verdicts.set(id, { status: 'held', why: 'missing-parent' }); continue }
    if (devices[r.signer]?.admit !== parent) { verdicts.set(id, { status: 'invalid', why: 'unbound-writer' }); continue }
    sents.push([id, r])
  }
  // one record per act of a device, and one per document, or none of them
  const sent: Judged['sent'] = []
  for (const [id, r] of sents) {
    const act = sents.some(([other, o]) => other !== id && o.signer === r.signer && o.body.act === r.body.act)
    const doc = sents.some(([other, o]) => other !== id && o.body.digest === r.body.digest)
    if (act || doc) { verdicts.set(id, { status: 'conflict', why: act ? 'act' : 'document' }); continue }
    sent.push({ id, device: r.signer, body: r.body })
  }
  return { verdicts, devices, sent }
}

/** Judges a set of records against the root. A pure function of the set:
 *  the same records in any order give the same verdict for each. */
export async function judge (root: OwnRoot, handedIn: readonly unknown[], subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<Judged> {
  // everything handed in is read now, before anything waits: from here on only the copies are used
  const fixed: OwnRoot = { group: String(root?.group), founder: String(root?.founder) }
  const reads = handedIn.map((x) => read(x))
  const verdicts: Judged['verdicts'] = []
  // each rendering by itself first. Only what stands by itself is known by its id: a rendering
  // whose signature does not hold takes nothing from one that does
  const at = new Map<string, number>()
  const standing = new Map<string, OwnRecord>()
  for (const [i, x] of reads.entries()) {
    if (x.form === 'unsupported') { verdicts.push({ id: null, verdict: { status: 'held', why: 'unsupported' } }); continue }
    if (x.form !== 'ok') { verdicts.push({ id: null, verdict: { status: 'invalid', why: x.form } }); continue }
    const { id, fault } = await standsAlone(fixed, x, subtle)
    if (fault !== null) { verdicts.push({ id, verdict: fault }); continue }
    if (standing.has(id)) { verdicts.push({ id, verdict: { status: 'duplicate' } }); continue }
    at.set(id, i)
    standing.set(id, x.record)
    verdicts.push({ id, verdict: { status: 'valid' } })   // provisional
  }
  const related = relate(standing)
  for (const [id, v] of related.verdicts) verdicts[at.get(id)!].verdict = v
  return { verdicts, devices: related.devices, sent: related.sent }
}
