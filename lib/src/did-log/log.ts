// did-log — a did:webvh 1.0 log, written and verified without witnesses,
// watchers or a web location. Experimental.
//
// The DID string is a template with `{SCID}` and the value of
// `parameters.method` is a setting, so the same code writes and verifies
// `did:webvh:{SCID}:<host>`, `did:vh:{SCID}` and `did:scid:vh:1:{SCID}`
// (see profiles.ts). No name is built in.
//
// Followed:
//   did:webvh 1.0, spec-v1.0/specification.md: "The DID Log File",
//     "Create (Register)", "Read (Resolve)", "Update (Rotate)", "Deactivate",
//     "did:webvh DID Method Parameters", "SCID Generation and Verification",
//     "Entry Hash Generation and Verification", "Authorized Keys",
//     "Pre-Rotation Key Hash Generation and Verification".
//   did:vh (editor's draft at DIF), spec/specification.md: the same sections,
//     where they are stricter (whole seconds, nothing after a deactivating
//     entry, no key authorized after `updateKeys: []`).
// Where this code reads the text one way among several, NOTES.md says so.
//
// Two levels. The writers of the entry point (`create`, `rotate`,
// `deactivate`) return only what `verify` takes under the same profile, else
// they throw. `createUnchecked` and `append` write without that check, for
// tests of the rules; they are not in the entry point.
//
// The caller's objects (options, profile, signer) are read once, when a call
// begins and before anything waits, into the call's own frozen values; after
// that the code does not touch them again.
//
// Writing signs through a capability (`Signer`), never with a private key.
// The module reads no clock and draws no randomness: the caller passes the
// time of every entry it writes and the verifier's clock.

import { anchorOfEd, base58, diSignWith, diVerify, edRawOfAnchor, fromBase58, sha } from '../crypto.js'
import { jcs } from '../core.js'
import { callerInput, elements, isBytes } from '../caller-input.js'
import { namesTwice } from '../json-names.js'

/** What a profile's syntax check answers: why `state.id` fails, or null. */
export type SyntaxProblem = { kind: 'invalid' | 'unsupported', reason: string } | null

/** Which DID method a log is written and verified as. */
export interface Profile {
  /** The DID with the placeholder, e.g. `did:vh:{SCID}`. It must contain
   *  `{SCID}`: without it the DID is not bound to the first entry. */
  did: string
  /** The value of `parameters.method` in the first entry: `<prefix>:<major>.<minor>`. */
  method: string
  /** The names a `parameters` object may carry under this method. */
  parameters: readonly string[]
  /** Whose rules apply where the two texts differ: did:vh asks for whole
   *  seconds and allows no key after `updateKeys: []` without pre-rotation;
   *  did:webvh 1.0 allows fractional seconds, has `portable`, and no such rule. */
  family: 'vh' | 'webvh'
  /** A syntax check of `state.id` beyond the template (did:webvh: the ABNF).
   *  Returns why it fails, or null. It must be a pure function (the same
   *  `id`, the same answer): only then does the writers' promise (what they
   *  return, `verify` takes) hold for a profile of the caller's. The three
   *  profiles that ship with the module meet it. One `verify` asks it at
   *  most once per `id`; a check that throws or answers anything else than
   *  null or `{ kind, reason }` makes the entry invalid. */
  syntax?: (id: string) => SyntaxProblem
}

export interface Proof {
  type: string
  cryptosuite: string
  verificationMethod: string
  created: string
  proofPurpose: string
  proofValue: string
  [k: string]: unknown
}

export interface Entry {
  versionId: string
  versionTime: string
  parameters: Record<string, unknown>
  state: Record<string, unknown>
  proof: Proof[]
}

/** What one verified entry leaves in force. */
export interface Version {
  versionId: string
  versionNumber: number
  versionTime: string
  doc: Record<string, unknown>
  updateKeys: string[]
  nextKeyHashes: string[]
  deactivated: boolean
}

/** `unsupported` is did:vh's `featureNotSupported`: a version or a feature
 *  this code does not build, reported once the rest of the entry verifies
 *  (an unknown version of `method` excepted: such an entry is not processed
 *  further). */
export type LogCheck =
  | { ok: true, did: string, scid: string, log: Entry[], versions: Version[], head: Version }
  | { ok: false, kind: 'invalid' | 'unsupported', at: number, reason: string }

/**
 * The capability that signs an entry: the Ed25519 public key (32 bytes) and
 * a function that answers the raw Ed25519 signature (64 bytes) over the
 * bytes it is given. The private key stays with the caller.
 */
export interface Signer {
  publicKey: Uint8Array
  sign: (bytes: Uint8Array) => Promise<Uint8Array>
}

const PLACEHOLDER = '{SCID}'
const te = new TextEncoder()
const SHA256 = [0x12, 0x20]

/** base58btc(multihash(bytes, SHA-256)), without a multibase prefix. */
async function mh (bytes: Uint8Array, subtle?: SubtleCrypto): Promise<string> {
  return base58(Uint8Array.from([...SHA256, ...await sha(bytes, subtle)]))
}
const isSha256Mh = (s: unknown): boolean => {
  if (typeof s !== 'string') return false
  const b = fromBase58(s)
  return b !== null && b.length === 34 && b[0] === 0x12 && b[1] === 0x20 && base58(b) === s
}
const hashOf = async (o: unknown, subtle?: SubtleCrypto): Promise<string> => mh(te.encode(jcs(o)), subtle)

/** The multikey of an Ed25519 public key: `z` + base58btc(0xed01 || key). */
export const multikey = (pubRaw: Uint8Array): string => anchorOfEd(pubRaw).slice('did:key:'.length)
/** The raw key of an Ed25519 multikey, or null. */
export const rawOfMultikey = (mk: unknown): Uint8Array | null => typeof mk === 'string' ? edRawOfAnchor('did:key:' + mk) : null
/** The pre-rotation hash of a multikey: base58btc(multihash(multikey)). `subtle`: see `subtleOf`. */
export const keyHash = (mk: string, subtle?: SubtleCrypto): Promise<string> => mh(te.encode(mk), subtle)
/** The DID of a log under a profile: the template with the SCID filled in. */
export const didOf = (profile: Profile, scid: string): string => profile.did.replaceAll(PLACEHOLDER, scid)

const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T
const replaceAll = <T>(o: T, from: string, to: string): T => JSON.parse(JSON.stringify(o).replaceAll(from, to)) as T

// ── the call's own values: everything read from the caller once ─────────

/** A profile as a call holds it: read once, checked, frozen. */
interface HeldProfile extends Profile {
  readonly prefix: string
  readonly version: readonly [number, number]
}
const METHOD = /^(.+:)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/

// `read`, `bad` and `elements` (caller-input.ts): a call's input read once, refusals as plain Errors
const { read, bad } = callerInput()
const optionsOf = (who: string, o: unknown): Record<string, unknown> =>
  typeof o === 'object' && o !== null ? o as Record<string, unknown> : bad(who, 'the options are not an object')

/**
 * The WebCrypto handle of a call, from the caller's options: every hash and
 * every signature check of the call runs on it. A holder passes the handle
 * it resolved; without one the platform's is used, at call time. Kept as
 * the caller's object (its methods are called on it), never copied.
 */
function subtleOf (who: string, s: unknown): SubtleCrypto | undefined {
  if (s === undefined) return undefined
  if (typeof s !== 'object' || s === null || typeof (s as SubtleCrypto).digest !== 'function' || typeof (s as SubtleCrypto).importKey !== 'function' || typeof (s as SubtleCrypto).verify !== 'function') bad(who, 'subtle is not a WebCrypto SubtleCrypto')
  return s as SubtleCrypto
}

/** The caller's profile, every field read once, checked and frozen. */
function profileOf (who: string, p: unknown): HeldProfile {
  if (typeof p !== 'object' || p === null) bad(who, 'the profile is not an object')
  const q = p as Record<string, unknown>
  const did = q.did, method = q.method, parameters = q.parameters, family = q.family, syntax = q.syntax
  if (typeof did !== 'string' || !did.includes(PLACEHOLDER)) bad(who, 'profile.did has no {SCID}: without it the DID is not bound to the first entry')
  const m = typeof method === 'string' ? METHOD.exec(method) : null
  if (!m) bad(who, 'profile.method is not of the form <prefix>:<major>.<minor>')
  const names = Array.isArray(parameters) ? elements(parameters) : null
  if (names === null || !names.every((x) => typeof x === 'string')) bad(who, 'profile.parameters is not a list of names')
  if (family !== 'vh' && family !== 'webvh') bad(who, 'profile.family is not vh or webvh')
  if (syntax !== undefined && typeof syntax !== 'function') bad(who, 'profile.syntax is not a function')
  return Object.freeze({
    did: did as string,
    method: method as string,
    parameters: Object.freeze(names as string[]),
    family: family as 'vh' | 'webvh',
    // called with the caller's profile as `this`, like a signer's `sign`
    syntax: syntax === undefined ? undefined : (id: string) => Reflect.apply(syntax as (id: string) => SyntaxProblem, p, [id]),
    prefix: m![1] as string,
    version: Object.freeze([Number(m![2]), Number(m![3])]) as readonly [number, number],
  })
}

/** A copy of a 32-byte public key from the caller's input; throws for anything else. */
function key32 (who: string, name: string, k: unknown): Uint8Array {
  if (!isBytes(k) || k.length !== 32) bad(who, `${name} is not a 32-byte Ed25519 public key`)
  return new Uint8Array(k as Uint8Array)
}
/** The keys of a list from the caller's input, each checked and copied. */
function keys32 (who: string, name: string, ks: unknown): Uint8Array[] {
  if (!Array.isArray(ks)) bad(who, `${name} is not a list of public keys`)
  return elements(ks as unknown[]).map((k, i) => key32(who, `${name}[${i}]`, k))
}
/** The signer from the caller's input: the public key checked and copied,
 *  the sign function read once (and called with the signer as `this`). */
function signerOf (who: string, s: unknown): Signer {
  if (typeof s !== 'object' || s === null) bad(who, 'the signer is not an object')
  const sign = (s as Signer).sign
  if (typeof sign !== 'function') bad(who, 'the signer has no sign function')
  const publicKey = key32(who, 'the signer\'s publicKey', (s as Signer).publicKey)
  return Object.freeze({ publicKey, sign: (bytes: Uint8Array) => Reflect.apply(sign, s, [bytes]) })
}
/** The signer of the unchecked writers: the same reading, without the length check. */
function heldSigner (s: Signer): Signer {
  const sign = s.sign
  const publicKey = new Uint8Array(s.publicKey)
  return Object.freeze({ publicKey, sign: (bytes: Uint8Array) => Reflect.apply(sign, s, [bytes]) })
}
/** The time of an entry the caller writes: a string Date can read. */
function timeOf_ (who: string, t: unknown): string {
  if (typeof t !== 'string' || !Number.isFinite(Date.parse(t))) bad(who, 'time is not a UTC time')
  return t as string
}

/** A DID document with one Ed25519 key for `authentication`. */
export function didDocument (did: string, authKey: Uint8Array): Record<string, unknown> {
  const vm = `${did}#key-1`
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
    id: did,
    verificationMethod: [{ id: vm, type: 'Multikey', controller: did, publicKeyMultibase: multikey(authKey) }],
    authentication: [vm],
  }
}

/**
 * The one rule for which key the login can use, and under which `kid`
 * fragment it finds it. A login verifier reads the key only through this
 * list; `rotate` and `create` check their result against it.
 *
 * An entry of `authentication` (an id or an embedded method) counts when it
 * names a method with
 * - a string `id` that is exactly `<doc.id>#<fragment>`: the document's own
 *   DID, no path, no query, and a fragment that is not empty and has no `?`
 *   or `#` (a token's `kid` is `<did>?versionId=<v>#<fragment>`, and the
 *   verifier looks the key up under `<did>#<fragment>`); a relative id
 *   (`#signing`) is not supported, DID Core 5.2.1 asks the `id` of a
 *   verification method to be a DID URL,
 * - type `Multikey`, controlled by the document's own DID,
 * - a `publicKeyMultibase` that is an Ed25519 key.
 * Anything else (a JWK, another type, controller, curve or id form) is not
 * usable by the login.
 */
export interface LoginKey { fragment: string, id: string, raw: Uint8Array }
export function loginKeys (doc: Record<string, unknown>): LoginKey[] {
  return keysFor(doc, 'authentication')
}
/** The same rule for either relationship of a document: `authentication` for
 *  a login, `assertionMethod` for the proof of a credential. */
export function keysFor (doc: Record<string, unknown>, relationship: 'authentication' | 'assertionMethod'): LoginKey[] {
  const listed = doc[relationship]
  const methods = Array.isArray(doc.verificationMethod) ? doc.verificationMethod as unknown[] : []
  const out: LoginKey[] = []
  for (const entry of Array.isArray(listed) ? listed as unknown[] : []) {
    const vm: any = typeof entry === 'string' ? methods.find((v) => v && typeof v === 'object' && (v as any).id === entry) : entry
    if (!vm || typeof vm.id !== 'string' || typeof doc.id !== 'string' || vm.type !== 'Multikey' || vm.controller !== doc.id) continue
    const m = /^([^?#/]+)#([^?#]+)$/.exec(vm.id)
    if (!m || vm.id !== `${doc.id}#${m[2]}`) continue
    const raw = rawOfMultikey(vm.publicKeyMultibase)
    if (raw && !out.some((k) => k.id === vm.id)) out.push({ fragment: m[2] as string, id: vm.id, raw })
  }
  return out
}

/**
 * The login's postcondition on a written document: the login can use exactly
 * `expect` in `doc`, and at least one key. Throws otherwise. Exported from
 * this file for its direct test, not from the entry point.
 */
export function assertLoginKeys (who: string, doc: Record<string, unknown>, expect: Uint8Array | LoginKey[]): void {
  const got = loginKeys(doc)
  const ok = isBytes(expect)
    ? got.length === 1 && multikey(got[0]!.raw) === multikey(expect)
    : got.length > 0 && got.length === expect.length && got.every((k, i) => k.id === expect[i]!.id && multikey(k.raw) === multikey(expect[i]!.raw))
  if (!ok) throw new Error(`${who}: the login cannot use the resulting document: it must find exactly the expected key under <did>#<fragment> (loginKeys)`)
}

/** Sign an entry (without proof) with eddsa-jcs-2022, proofPurpose assertionMethod.
 *  A signer that fails, however, ends in an Error with the failure as its cause. */
async function signEntry (who: string, body: Omit<Entry, 'proof'>, signer: Signer, created = body.versionTime, subtle?: SubtleCrypto): Promise<Entry> {
  let signed: Omit<Entry, 'proof'> & { proof: Record<string, any> }
  try { signed = await diSignWith(anchorOfEd(signer.publicKey), signer.sign, body, created, subtle) } catch (e) {
    throw new Error(`${who}: the signer failed`, { cause: e })
  }
  const { proof, ...rest } = signed
  return { ...rest, proof: [proof as Proof] }
}

/** The answers of a profile's syntax check, one per `id`, for one call. */
type SyntaxMemo = Map<string, SyntaxProblem | 'failed'>

/**
 * The writers' postcondition: what `create`, `rotate` and `deactivate` return,
 * `verify` takes under the same profile, as the log of the same DID; else they
 * throw with verify's reason and return nothing (also for `unsupported`).
 * `now` is the time of the last written entry: the writer does not know the
 * verifier's clock, so the rule "not in the future" is the consumer's to
 * check; every other rule is checked here. Exported from this file for its
 * direct test, not from the entry point.
 */
export async function assertVerifies (who: string, log: Entry[], profile: Profile, did?: string, memo: SyntaxMemo = new Map(), subtle?: SubtleCrypto): Promise<void> {
  const held = profileOf(who, profile)
  const nowMs = Date.parse((log[log.length - 1] as Entry).versionTime)
  if (!Number.isFinite(nowMs)) bad(who, 'the written log does not verify: the last versionTime is not a time')
  const r = await check(log, { profile: held, nowMs, toleranceSec: 300, did, subtle }, memo)
  if (!r.ok) throw new Error(`${who}: the written log does not verify: ${r.kind} at entry ${r.at + 1}: ${r.reason}`)
}

/**
 * The log a writer continues, verified, as its own copy. The time of its
 * entries is not compared with a clock here (the verifier's clock is the
 * consumer's); every other rule holds, else this throws.
 */
async function continued (who: string, log: unknown, profile: HeldProfile, memo: SyntaxMemo, subtle?: SubtleCrypto): Promise<Extract<LogCheck, { ok: true }>> {
  const r = await check(log, { profile, nowMs: 8.64e15, toleranceSec: 0, subtle }, memo)
  if (!r.ok) throw new Error(`${who}: the log to continue does not verify: ${r.kind} at entry ${r.at + 1}: ${r.reason}`)
  return r
}

export interface CreateOptions {
  profile: Profile
  /** Signs the first entry; its multikey is the first `updateKeys`. */
  updateKey: Signer
  /** The public keys that may sign the next entry (pre-rotation); none turns pre-rotation off. */
  next: Uint8Array[]
  /** Further public keys listed in `updateKeys` after the signing one. */
  moreUpdateKeys?: Uint8Array[]
  /** The key the document lists for `authentication`. */
  authKey: Uint8Array
  /** `versionTime`, UTC. The caller passes the current time (both methods
   *  ask for it); fixed times are for tests only. */
  time: string
  /** The WebCrypto handle the hashes and the check of the result run on; the platform's when absent. */
  subtle?: SubtleCrypto
}

export interface UncheckedCreateOptions extends CreateOptions {
  /** Further parameters of the first entry, as written (for tests of rules). */
  extraParameters?: Record<string, unknown>
}

/** The first entry (Create, steps 1 to 6), signed, without the writers'
 *  postcondition. Not in the entry point `did-log`: with `extraParameters`
 *  or a profile `verify` refuses it writes logs that break the rules. */
export async function createUnchecked (o: UncheckedCreateOptions): Promise<Entry[]> {
  const profileDid = o.profile.did, method = o.profile.method, time = o.time, subtle = o.subtle
  const signer = heldSigner(o.updateKey)
  const next = o.next.map((k) => new Uint8Array(k))
  const more = (o.moreUpdateKeys ?? []).map((k) => new Uint8Array(k))
  const authKey = new Uint8Array(o.authKey)
  const extra = o.extraParameters === undefined ? {} : clone(o.extraParameters)
  const prelim = {
    versionId: PLACEHOLDER,
    versionTime: time,
    parameters: {
      method,
      scid: PLACEHOLDER,
      updateKeys: [signer.publicKey, ...more].map(multikey),
      nextKeyHashes: await Promise.all(next.map((k) => keyHash(multikey(k), subtle))),
      ...extra,
    },
    state: didDocument(profileDid, authKey),
  }
  assertLoginKeys('create', prelim.state, authKey)
  const scid = await hashOf(prelim, subtle)
  const entry = replaceAll(prelim, PLACEHOLDER, scid)
  entry.versionId = `1-${await hashOf(entry, subtle)}`   // versionId here is the SCID: the predecessor of the first entry
  return [await signEntry('create', entry, signer, undefined, subtle)]
}

/** Write the first entry (Create, steps 1 to 6). Every public key must be 32
 *  bytes; the result verifies under `profile`, else this throws. */
export async function create (options: CreateOptions): Promise<Entry[]> {
  const o = read('create', () => {
    const q = optionsOf('create', options)
    if ('extraParameters' in q) bad('create', 'extraParameters is not an option of create')
    const moreUpdateKeys = q.moreUpdateKeys
    return Object.freeze({
      profile: profileOf('create', q.profile),
      updateKey: signerOf('create', q.updateKey),
      next: keys32('create', 'next', q.next),
      moreUpdateKeys: moreUpdateKeys === undefined ? undefined : keys32('create', 'moreUpdateKeys', moreUpdateKeys),
      authKey: key32('create', 'authKey', q.authKey),
      time: timeOf_('create', q.time),
      subtle: subtleOf('create', q.subtle),
    })
  })
  const log = await createUnchecked(o)
  await assertVerifies('create', log, o.profile, didOf(o.profile, log[0]!.parameters.scid as string), new Map(), o.subtle)
  return log
}

export interface AppendOptions {
  /** The parameters of the new entry, as written (`{}` when nothing changes). */
  parameters: Record<string, unknown>
  /** The document of the new version. */
  state: Record<string, unknown>
  signer: Signer
  time: string
  /** The proof's `created`; `time` when absent. */
  created?: string
}

/** One entry after `log`, signed by `signer`, whatever it says. */
async function appendEntry (who: string, log: Entry[], parameters: Record<string, unknown>, state: Record<string, unknown>, signer: Signer, time: string, created?: string, subtle?: SubtleCrypto): Promise<Entry[]> {
  const prev = log[log.length - 1]
  if (!prev) throw new Error(`${who}: empty log`)
  const n = Number(prev.versionId.split('-')[0]) + 1
  const body = { versionId: prev.versionId, versionTime: time, parameters: clone(parameters), state: clone(state) }
  body.versionId = `${n}-${await hashOf(body, subtle)}`
  return [...log, await signEntry(who, body, signer, created, subtle)]
}

/** Append one entry, whatever it says. Nothing is checked here; `verify` does.
 *  Not in the entry point `did-log`: it writes entries that break the rules. */
export async function append (log: Entry[], o: AppendOptions): Promise<Entry[]> {
  return appendEntry('append', log, clone(o.parameters), clone(o.state), heldSigner(o.signer), o.time, o.created)
}

export interface RotateOptions {
  /** The profile the log is written and verified under. */
  profile: Profile
  /** A key whose hash the head committed to; it signs and becomes `updateKeys`. */
  signer: Signer
  /** The keys the new entry commits to; none turns pre-rotation off. */
  next: Uint8Array[]
  /** A new authentication key; unchanged when absent. */
  authKey?: Uint8Array
  /** `versionTime`, UTC: the current time; fixed times are for tests only. */
  time: string
  /** The WebCrypto handle the hashes and the checks run on; the platform's when absent. */
  subtle?: SubtleCrypto
}

/**
 * The head's document with its one authentication key replaced. Every other
 * member (`service`, `alsoKnownAs`, ...) and every other member of the
 * verification method is kept. A document this cannot continue safely, where
 * it is unclear what the key change replaces, is refused with an error:
 * anything but exactly one verification method that `authentication` lists
 * by id, as its only entry. Whether the login can use the result is checked
 * by `rotate` on the new document (`loginKeys`). `authKeyChangeProblem` is
 * that rule, for whoever must know before it signs (not in the entry point).
 */
export function authKeyChangeProblem (doc: Record<string, unknown>): string | null {
  const vms = doc.verificationMethod
  const auth = doc.authentication
  const vm = Array.isArray(vms) && vms.length === 1 ? vms[0] as Record<string, unknown> : undefined
  if (!vm || typeof vm !== 'object' || typeof vm.id !== 'string' || !Array.isArray(auth) || auth.length !== 1 || auth[0] !== vm.id) {
    return 'the document must have exactly one verification method, listed as the only entry of authentication'
  }
  if (loginKeys(doc).length !== 1) {
    return 'the method is not one the login can use (an Ed25519 Multikey controlled by the DID, with the id <did>#<fragment>)'
  }
  return null
}

function withAuthKey (doc: Record<string, unknown>, authKey: Uint8Array): Record<string, unknown> {
  const problem = authKeyChangeProblem(doc)
  if (problem !== null) throw new Error(`rotate: cannot change the authentication key: ${problem}`)
  const vm = (doc.verificationMethod as Array<Record<string, unknown>>)[0] as Record<string, unknown>
  return { ...doc, verificationMethod: [{ ...vm, publicKeyMultibase: multikey(authKey) }] }
}

/**
 * A key change under pre-rotation: the committed key signs and becomes the
 * update key. The log it continues must verify under `profile`; the new
 * document must give the login at least one key (exactly the new one, or
 * without a key change the same keys as before), and the result must verify;
 * else this throws and returns nothing.
 */
export async function rotate (log: Entry[], options: RotateOptions): Promise<Entry[]> {
  const o = read('rotate', () => {
    const q = optionsOf('rotate', options)
    const authKey = q.authKey
    return Object.freeze({
      profile: profileOf('rotate', q.profile),
      signer: signerOf('rotate', q.signer),
      next: keys32('rotate', 'next', q.next),
      authKey: authKey === undefined ? undefined : key32('rotate', 'authKey', authKey),
      time: timeOf_('rotate', q.time),
      subtle: subtleOf('rotate', q.subtle),
    })
  })
  const memo: SyntaxMemo = new Map()
  const before = await continued('rotate', log, o.profile, memo, o.subtle)
  const head = before.head.doc
  const state = o.authKey ? withAuthKey(head, o.authKey) : head
  // no entry whose result the login cannot use, whatever the reason
  assertLoginKeys('rotate', state, o.authKey ?? loginKeys(head))
  const parameters = { updateKeys: [multikey(o.signer.publicKey)], nextKeyHashes: await Promise.all(o.next.map((k) => keyHash(multikey(k), o.subtle))) }
  const out = await appendEntry('rotate', before.log, parameters, state, o.signer, o.time, undefined, o.subtle)
  await assertVerifies('rotate', out, o.profile, before.did, memo, o.subtle)
  return out
}

/** One second after `t`, as written: the fraction kept, `.000` dropped. */
function secondAfter (who: string, t: string): string {
  const ms = Date.parse(t)
  if (!Number.isFinite(ms)) bad(who, 'time is not a UTC time')
  return new Date(ms + 1000).toISOString().replace(/\.000Z$/, 'Z')
}

/**
 * Deactivate. Under pre-rotation this takes two entries (Deactivate): the
 * committed key turns pre-rotation off, then the same key, now the active
 * one, writes `deactivated: true` with `updateKeys: []`. The second entry is
 * one second after `time` (the caller passes the current time; fixed times
 * are for tests only). The log it continues must verify under `profile`, and
 * the whole result must; else this throws and returns nothing, not the first
 * of the two entries either. `loginKeys` is not checked: a deactivated
 * identifier logs no one in.
 */
export async function deactivate (log: Entry[], options: { profile: Profile, signer: Signer, time: string, subtle?: SubtleCrypto }): Promise<Entry[]> {
  const o = read('deactivate', () => {
    const q = optionsOf('deactivate', options)
    return Object.freeze({
      profile: profileOf('deactivate', q.profile),
      signer: signerOf('deactivate', q.signer),
      time: timeOf_('deactivate', q.time),
      subtle: subtleOf('deactivate', q.subtle),
    })
  })
  const memo: SyntaxMemo = new Map()
  const before = await continued('deactivate', log, o.profile, memo, o.subtle)
  const head = before.head.doc
  let out = before.log
  let t = o.time
  if (before.head.nextKeyHashes.length > 0) {
    out = await appendEntry('deactivate', out, { updateKeys: [multikey(o.signer.publicKey)], nextKeyHashes: [] }, head, o.signer, t, undefined, o.subtle)
    t = secondAfter('deactivate', t)
  }
  out = await appendEntry('deactivate', out, { deactivated: true, updateKeys: [] }, head, o.signer, t, undefined, o.subtle)
  await assertVerifies('deactivate', out, o.profile, before.did, memo, o.subtle)
  return out
}

/** The JSON Lines form (one entry per line, `\n` after each). */
export const toJsonl = (log: Entry[]): string => log.map((e) => JSON.stringify(e) + '\n').join('')
/**
 * Read the JSON Lines form, or null. did:webvh 1.0 says each entry has "all
 * extra whitespace removed, a \n character appended, and the result added to
 * the DID Log file" (The DID Log File). It does not mention empty lines, so
 * this is the strict reading: at most one final `\n`, and every other line,
 * an empty or blank one included, must hold a JSON value. Nothing is skipped.
 */
export function fromJsonl (text: string): unknown[] | null {
  try {
    const out: unknown[] = []
    for (const line of (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')) {
      const value: unknown = JSON.parse(line)
      // JSON.parse keeps the last of two equal names silently; the hashes and proofs are over the canonical form (JCS, RFC 8785 3.1: names unique), so a line that says two things is no entry
      if (namesTwice(line)) return null
      out.push(value)
    }
    return out
  } catch { return null }
}

// ── verification ────────────────────────────────────────────────────────

const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|\+00:00)$/
/** An instant: whole seconds in milliseconds, and the fraction's digits. */
interface Instant { ms: number, frac: string }
/** A UTC ISO 8601 time, as an instant, or null. Fractional seconds only
 *  when `fraction` is true (did:webvh); did:vh asks for whole seconds. */
function timeOf (t: unknown, fraction: boolean): Instant | null {
  if (typeof t !== 'string') return null
  const m = TIME.exec(t)
  if (!m || (m[7] !== undefined && !fraction)) return null
  const whole = `${t.slice(0, 19)}Z`
  const ms = Date.parse(whole)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== t.slice(0, 19)) return null
  return { ms, frac: (m[7] ?? '').replace(/0+$/, '') }
}
/** a < b, exactly (the fraction as digits, not as a float). */
function before (a: Instant, b: Instant): boolean {
  if (a.ms !== b.ms) return a.ms < b.ms
  const n = Math.max(a.frac.length, b.frac.length)
  return a.frac.padEnd(n, '0') < b.frac.padEnd(n, '0')
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isHttpUrl = (s: string): boolean => { try { const u = new URL(s); return (u.protocol === 'https:' || u.protocol === 'http:') && u.host !== '' } catch { return false } }
/** did:vh "The witness Parameter" (did:webvh 1.0 states the same): a non-empty
 *  `witnesses` array of objects with a unique (NFC) did:key `id` of an Ed25519
 *  key, and an integer `threshold` from 1 to the number of distinct ids.
 *  Returns what is wrong, or null. */
function witnessProblem (w: Record<string, unknown>): string | null {
  if (!Array.isArray(w.witnesses) || w.witnesses.length === 0) return 'witness.witnesses is not a non-empty array'
  const ids = new Set<string>()
  for (const x of w.witnesses) {
    if (!isObj(x) || typeof x.id !== 'string' || !x.id.startsWith('did:key:') || rawOfMultikey(x.id.slice('did:key:'.length)) === null) return 'a witness id is not a did:key of an Ed25519 key'
    const id = x.id.normalize('NFC')
    if (ids.has(id)) return 'witness ids are not unique'
    ids.add(id)
  }
  if (typeof w.threshold !== 'number' || !Number.isInteger(w.threshold) || w.threshold < 1 || w.threshold > ids.size) return 'witness.threshold is missing or not an integer from 1 to the number of distinct witnesses'
  return null
}
const VERSION_ID = /^([1-9][0-9]*)-([^-]+)$/

/** The version of a well-formed `method` value under the profile's prefix
 *  (did:vh: "`did:vh:` followed by a major and minor version number, each a
 *  non-negative integer with no leading zeros"), or null. */
function versionOf (profile: HeldProfile, method: unknown): [number, number] | null {
  if (typeof method !== 'string' || !method.startsWith(profile.prefix)) return null
  const m = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(method.slice(profile.prefix.length))
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** The profile's syntax answer for `id`, asked at most once per call; a check
 *  that throws or answers anything else than null or `{ kind, reason }` failed. */
function syntaxOf (profile: HeldProfile, id: string, memo: SyntaxMemo): SyntaxProblem | 'failed' {
  const known = memo.get(id)
  if (known !== undefined) return known
  let out: SyntaxProblem | 'failed' = 'failed'
  try {
    const r: unknown = profile.syntax!(id)
    if (r === null) out = null
    else if (isObj(r)) {
      const kind = r.kind, reason = r.reason
      if ((kind === 'invalid' || kind === 'unsupported') && typeof reason === 'string') out = Object.freeze({ kind, reason })
    }
  } catch { out = 'failed' }
  memo.set(id, out)
  return out
}

export interface VerifyOptions {
  profile: Profile
  /** The verifier's clock: a Date with a finite time. */
  now: Date
  /** How far in the future a `versionTime` may lie, in seconds, a finite
   *  number from 0 (spec: SHOULD be at most 5 minutes; 300 when absent). */
  toleranceSec?: number
  /** The DID the caller asked for; when given, the log must be that DID's. */
  did?: string
  /** The WebCrypto handle every hash and every signature check of this call runs on; the platform's when absent. */
  subtle?: SubtleCrypto
}

/** The options of one check, as the call holds them. */
interface CheckOptions { profile: HeldProfile, nowMs: number, toleranceSec: number, did?: string, subtle?: SubtleCrypto }

/**
 * Verify a whole log (Read, "For each entry", steps 1 to 9 without
 * witnesses). The log is valid only if every entry is: a caller that
 * applies peer-to-peer updates asks for the last entry, and a failure at
 * any entry fails that request.
 *
 * The input is copied first (as JSON, the form a log travels in); the
 * result, and every document in it, belongs to that copy and not to the
 * caller's object. Nothing in the log makes this throw: every log ends in
 * `ok`, `invalid` or `unsupported`. Unusable options (a profile, clock,
 * tolerance or DID of the wrong form) are the caller's error and throw a
 * plain Error; they are read once, before anything waits.
 */
export async function verify (raw: unknown, options: VerifyOptions): Promise<LogCheck> {
  const o = read('verify', (): CheckOptions => {
    const q = optionsOf('verify', options)
    const now = q.now, toleranceSec = q.toleranceSec, did = q.did, subtle = subtleOf('verify', q.subtle)
    const nowMs = now instanceof Date ? Date.prototype.getTime.call(now) : NaN
    if (!Number.isFinite(nowMs)) bad('verify', 'now is not a Date with a finite time')
    if (toleranceSec !== undefined && !(typeof toleranceSec === 'number' && Number.isFinite(toleranceSec) && toleranceSec >= 0)) bad('verify', 'toleranceSec is not a finite number from 0')
    if (did !== undefined && typeof did !== 'string') bad('verify', 'did is not a string')
    return Object.freeze({ profile: profileOf('verify', q.profile), nowMs, toleranceSec: (toleranceSec as number | undefined) ?? 300, did: did as string | undefined, subtle })
  })
  return check(raw, o, new Map())
}

/** How deep an entry may nest (the entry itself is level 1). The entries this
 *  module writes have 5 levels; a DID document with services has a few more. */
export const MAX_DEPTH = 32
export function deeperThan (v: unknown, max: number): boolean {
  let level: unknown[] = [v]
  for (let d = 1; level.length > 0; d++) {
    const next: unknown[] = []
    for (const x of level) if (typeof x === 'object' && x !== null) for (const y of Object.values(x)) if (typeof y === 'object' && y !== null) next.push(y)
    if (next.length > 0 && d >= max) return true
    level = next
  }
  return false
}

/** `verify` on options the call already holds. */
async function check (raw: unknown, o: CheckOptions, memo: SyntaxMemo): Promise<LogCheck> {
  const fail = (at: number, reason: string): LogCheck => ({ ok: false, kind: 'invalid', at, reason })
  const unsupported = (at: number, reason: string): LogCheck => ({ ok: false, kind: 'unsupported', at, reason })
  let input: unknown
  try { input = JSON.parse(JSON.stringify(raw)) } catch { return fail(0, 'not a log') }
  if (!Array.isArray(input) || input.length === 0) return fail(0, 'not a log')
  const log = input as Entry[]
  // a rule, so that deep nesting ends in a named result and not in the depth of this runtime's stack
  for (let i = 0; i < log.length; i++) if (deeperThan(log[i], MAX_DEPTH)) return fail(i, `entry is nested deeper than ${MAX_DEPTH} levels`)
  const profile = o.profile, subtle = o.subtle
  const vhRules = profile.family === 'vh'
  // whole milliseconds: the comparison below reads the remainder as digits
  const limitMs = Math.floor(o.nowMs + o.toleranceSec * 1000)
  // "now plus tolerance" as an instant, compared to the fraction like the order of versionTime
  const limit: Instant = { ms: Math.floor(limitMs / 1000) * 1000, frac: String(((limitMs % 1000) + 1000) % 1000).padStart(3, '0').replace(/0+$/, '') }
  const allowed = new Set(profile.parameters)
  const supported = profile.version
  const versions: Version[] = []
  let scid = ''
  let did = ''
  let updateKeys: string[] = []
  let nextKeyHashes: string[] = []
  let prevId = ''
  let prevTime: Instant | null = null
  let deactivated = false
  let noKeys = false
  // did:webvh: set in the first entry, kept until an entry turns it off; only then may a later entry move the DID
  let portable = false

  for (let i = 0; i < log.length; i++) {
    const e = log[i]
    try {
      if (!isObj(e)) return fail(i, 'entry is not an object')
      const keys = Object.keys(e).sort().join(',')
      if (keys !== 'parameters,proof,state,versionId,versionTime') return fail(i, 'entry has other properties than versionId, versionTime, parameters, state, proof')
      const { versionId, versionTime, parameters: p, state, proof } = e as unknown as Entry
      if (deactivated) return fail(i, 'entry after deactivation')
      // did:vh, Authorized Keys: "once an entry sets updateKeys to [] while pre-rotation is not active, every later entry fails"
      if (noKeys) return fail(i, 'no key is authorized after updateKeys [] while pre-rotation was off')

      // 1. parameters; `method` first: an entry with an unknown version is not processed
      if (!isObj(p)) return fail(i, 'parameters is not an object')
      if (i === 0 && !('method' in p)) return fail(i, 'method is missing')
      if ('method' in p && p.method !== profile.method) {
        const v = versionOf(profile, p.method)
        if (!v) return fail(i, `method is not of the form ${profile.prefix}<major>.<minor>`)
        if (i > 0 && (v[0] < supported[0] || (v[0] === supported[0] && v[1] < supported[1]))) return fail(i, 'method changes to a lower version')
        return unsupported(i, `method ${p.method as string} is not supported`)
      }
      for (const [k, v] of Object.entries(p)) {
        if (!allowed.has(k)) return fail(i, `parameter ${k} is not defined for this method`)
        if (v === null) return fail(i, `parameter ${k} is null`)
      }
      if (i === 0) {
        if (typeof p.scid !== 'string') return fail(i, 'scid is missing')
        if (!Array.isArray(p.updateKeys)) return fail(i, 'updateKeys is missing')
      } else if ('scid' in p) return fail(i, 'scid in a later entry')
      if ('updateKeys' in p && !(isStrArr(p.updateKeys) && p.updateKeys.every((k) => rawOfMultikey(k) !== null))) return fail(i, 'updateKeys is not a list of Ed25519 multikeys')
      if ('nextKeyHashes' in p && !(isStrArr(p.nextKeyHashes) && p.nextKeyHashes.every(isSha256Mh))) return fail(i, 'nextKeyHashes is not a list of SHA-256 multihashes')
      if ('ttl' in p && !(Number.isInteger(p.ttl) && (p.ttl as number) >= 0 && (p.ttl as number) <= 2 ** 31 - 1)) return fail(i, 'ttl is not an unsigned integer')
      if ('deactivated' in p && typeof p.deactivated !== 'boolean') return fail(i, 'deactivated is not a boolean')
      // features not built: well-formed values are unsupported, decided once the rest of the entry verifies
      let notBuilt = ''
      if ('portable' in p) {
        if (typeof p.portable !== 'boolean') return fail(i, 'portable is not a boolean')
        if (p.portable && i > 0) return fail(i, 'portable true in a later entry')
        portable = p.portable
      }
      if ('witness' in p) {
        if (!isObj(p.witness)) return fail(i, 'witness is not an object')
        if (Object.keys(p.witness).length > 0) {
          const w = witnessProblem(p.witness)
          if (w) return fail(i, w)
          notBuilt ||= 'witnesses are not supported here'
        }
      }
      if ('watchers' in p) {
        if (!(isStrArr(p.watchers) && p.watchers.every(isHttpUrl))) return fail(i, 'watchers is not a list of http(s) URLs')
        if (p.watchers.length > 0) notBuilt ||= 'watchers are not supported here'
      }

      // 7. pre-rotation, and the keys that may sign this entry
      const prerotation = nextKeyHashes.length > 0
      let active: string[]
      if (i === 0) active = p.updateKeys as string[]
      else if (prerotation) {
        if (!('updateKeys' in p) || !('nextKeyHashes' in p)) return fail(i, 'pre-rotation is active and updateKeys or nextKeyHashes is missing')
        for (const k of p.updateKeys as string[]) if (!nextKeyHashes.includes(await keyHash(k, subtle))) return fail(i, 'an update key was not committed to by the previous entry')
        active = p.updateKeys as string[]
      } else active = updateKeys
      if (active.length === 0) return fail(i, 'no key is authorized to sign this entry')

      // 2. the proof
      if (!Array.isArray(proof) || proof.length !== 1 || !isObj(proof[0])) return fail(i, 'proof is not a list of one proof')
      const pr = proof[0] as Proof
      if (pr.type !== 'DataIntegrityProof') return fail(i, 'proof type is not DataIntegrityProof')
      if (pr.cryptosuite !== 'eddsa-jcs-2022') return fail(i, 'cryptosuite is not eddsa-jcs-2022')
      if (pr.proofPurpose !== 'assertionMethod') return fail(i, 'proofPurpose is not assertionMethod')
      const vm = typeof pr.verificationMethod === 'string' ? pr.verificationMethod : ''
      const mk = vm.startsWith('did:key:') ? vm.slice('did:key:'.length).split('#')[0] as string : ''
      if (vm !== `did:key:${mk}#${mk}` || !active.includes(mk)) return fail(i, 'proof is not by an authorized key')
      const { proof: _p, ...body } = e as unknown as Entry
      if (!await diVerify({ ...body, proof: pr }, undefined, subtle)) return fail(i, 'signature does not verify')

      // 3. versionId
      const m = typeof versionId === 'string' ? VERSION_ID.exec(versionId) : null
      if (!m) return fail(i, 'versionId is not <number>-<entryHash>')
      if (Number(m[1]) !== i + 1) return fail(i, 'version number is not the next one')
      const entryHash = m[2] as string
      if (!isSha256Mh(entryHash)) return fail(i, 'entryHash is not a SHA-256 multihash')

      // 5. the SCID (first entry), before the entry hash, which uses it
      if (i === 0) {
        scid = p.scid as string
        if (!/^[1-9A-HJ-NP-Za-km-z]{46}$/.test(scid) || !isSha256Mh(scid)) return fail(i, 'scid is not a SHA-256 multihash of 46 characters')
        const prelim = replaceAll({ ...body, versionId: PLACEHOLDER }, scid, PLACEHOLDER)
        if (await hashOf(prelim, subtle) !== scid) return fail(i, 'scid does not match the first entry')
        did = didOf(profile, scid)
        if (o.did !== undefined && o.did !== did) return fail(i, 'the log is not the log of this DID')
      }
      if (await hashOf({ ...body, versionId: i === 0 ? scid : prevId }, subtle) !== entryHash) return fail(i, 'entryHash does not match')

      // 4. versionTime
      const t = timeOf(versionTime, !vhRules)
      if (t === null) return fail(i, vhRules ? 'versionTime is not a UTC time in whole seconds' : 'versionTime is not a UTC time')
      if (prevTime !== null && !before(prevTime, t)) return fail(i, 'versionTime is not later than the previous entry\'s')
      if (before(limit, t)) return fail(i, 'versionTime is in the future')

      // 6. the document; an unsupported id only once the id is the DID
      if (!isObj(state)) return fail(i, 'state is not an object')
      const syn = typeof state.id === 'string' && profile.syntax ? syntaxOf(profile, state.id, memo) : null
      const methodName = profile.method.split(':').slice(0, 2).join(':')
      if (syn === 'failed') return fail(i, `state.id: the syntax check of the profile failed`)
      if (syn && syn.kind === 'invalid') return fail(i, `state.id is not a ${methodName} DID: ${syn.reason}`)
      if (state.id !== did) {
        // a DID that moved keeps its SCID and has another location; the move itself (alsoKnownAs, the old location) is not built
        if (portable && typeof state.id === 'string' && state.id.startsWith(`${methodName}:${scid}:`)) return unsupported(i, 'the DID has moved to another location (portable), which is not supported here')
        return fail(i, 'state.id is not the DID')
      }
      if (syn) return unsupported(i, syn.reason)

      if (notBuilt) return unsupported(i, notBuilt)

      // 8. collect
      if (vhRules && !prerotation && Array.isArray(p.updateKeys) && p.updateKeys.length === 0) noKeys = true
      if (Array.isArray(p.updateKeys)) updateKeys = p.updateKeys as string[]
      if (Array.isArray(p.nextKeyHashes)) nextKeyHashes = p.nextKeyHashes as string[]
      if (p.deactivated === true) deactivated = true
      versions.push({ versionId, versionNumber: i + 1, versionTime, doc: state, updateKeys, nextKeyHashes, deactivated })
      prevId = versionId
      prevTime = t
    } catch {
      return fail(i, 'entry cannot be processed')
    }
  }
  return { ok: true, did, scid, log, versions, head: versions[versions.length - 1] as Version }
}
