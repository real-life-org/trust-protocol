// shared-connect 0.1: connect two people across apps, on two registry
// Trust Tasks (vrc/relationships/propose 0.1, vrc/relationships/issue 0.1)
// and one ceremony definition, started by a VTI trigger link whose
// `_from` is a per-encounter did:peer:2 carrying the inviter's relays.
//
// Shape agreed with Consensual (Geb, NAOMS) and Keyring, November 2026:
// trustoverip/dtgwg-trust-tasks-tf#1034 (revision of 5 November) and
// trustoverip/dtgwg-vti-spec#86 (Brendan Miller, 4 and 6 November).
//
//   inviter   shows the link as a code (or sends it): _from, _id, _exp, _type
//   responder scans, PROPOSES (it is the only one who can speak first):
//             propose → inviter's relay; id = responder's challenge
//   inviter   accepts (propose#response) and issues (issue)
//   responder issues (issue); each issue is receipted (issue#response)
//
// Identifiers, two layers on each side (RLTP Identity §7a; Keyring's VRC
// path; Consensual's did:key + messaging identity):
//   A. the pairwise identifier that signs the credential: a did:key
//      (`relationshipDid`), stable for the life of the relationship;
//   B. the per-encounter messaging identity with the relays: a did:peer:2
//      (`issuer`/`recipient` of every step document, `_from` of the link).
//
// Enactment = the link's `_id` (the inviter's challenge) on every step;
// threadId = the propose id (the responder's challenge), as issue 0.1
// requires. The binding each side writes into its credential covers both.
//
// Offline: the responder shows its propose back as a code in a
// RECONSTRUCTION form (what the inviter does not already hold); the
// inviter rebuilds the document from its own state and verifies the proof.
// A code shown in person also carries its side's card (the pair's X25519
// key under the pair anchor), the link the inviter's and the back-code the
// responder's: after the two codes each side holds the other's pair keys,
// and the acceptance, the credentials and the receipts follow by a carrier.
//
// Both did:peer:2 and did:peer:4 are read and written as the messaging
// identity (the long form of did:peer:4 in the link and on a propose; the
// short form where the long form was seen). Known gap: `relationshipDid`
// must be an Ed25519 key, as a `did:key` or a `did:peer:0`; the two
// spellings of the same key are not equated (an issuer that proposed as
// did:peer:0 issues as did:peer:0); another method is refused as
// `unsupported-pair-did`. The library keeps no replay state: a propose seen twice is the caller's to
// absorb (the CLIs do, by the propose id).

import { jcs, base58, fromBase58, b64uOf, fromB64u, calOK, iso, sameDigest } from './core.js'
// DigestMultibase values (vrcDigestMultibase, enactmentBinding) are compared over their decoded
// multihash bytes with core's strict sameDigest (TT §4.9.3 / §6.6): base58btc and base64url both
// occur (Keyring writes z, we write u), canonical spelling only, an undecodable string is unequal.
export { sameDigest }
import { sha, cat, digestDoc, anchorOfEd, mkOfX, edRawOfAnchor, xRawOfMk, diSign, diSignWith, diVerify, edFromSeed, xFromSeed, hkdf, type Signer, type KeyPair } from './crypto.js'
import { CRED_CONTEXT, cardBody, cardOk } from './encounter.js'
import { contradictsItself, readMultikey } from './multikey.js'

const te = new TextEncoder()
const td = new TextDecoder()
const S = () => globalThis.crypto.subtle

// ── constants ───────────────────────────────────────────────────────────
export const CEREMONY_URI = 'https://trusttasks.org/ceremony/shared-connect/0.1'
export const FLOW_PATH = '/vti/flow/shared-connect/0.1'
export const LINK_ORIGIN = 'https://link.trustoverip.org'
export const FLOW_URI = LINK_ORIGIN + FLOW_PATH
export const LINK_PATH = '/t'
export const TASK_PROPOSE = 'https://trusttasks.org/spec/vrc/relationships/propose/0.1'
/** propose 0.2 (registry #1624, after dtgwg-trust-tasks-spec#37): the same request; the response always
 *  carries `accept`, and a decline is the response `accept: false` (optional `reason`), not an error. Both
 *  versions are read; a side answers in the version of the proposal it answers, and proposes in the version
 *  its caller chose (0.1 by default, while counterparts still read only 0.1). */
export const TASK_PROPOSE_02 = 'https://trusttasks.org/spec/vrc/relationships/propose/0.2'
export type ProposeVersion = '0.1' | '0.2'
export const PROPOSE_TYPES: readonly string[] = Object.freeze([TASK_PROPOSE, TASK_PROPOSE_02])
export const isProposeType = (t: unknown): boolean => typeof t === 'string' && PROPOSE_TYPES.includes(t)
export const isProposeResponseType = (t: unknown): boolean => typeof t === 'string' && t.endsWith('#response') && isProposeType(t.slice(0, -'#response'.length))
/** the type a proposal of `version` is written in */
export const proposeTypeOf = (version: ProposeVersion = '0.1'): string => version === '0.2' ? TASK_PROPOSE_02 : TASK_PROPOSE
/** the type the answer to `proposeDoc` is written in: its own version */
export const responseTypeOf = (proposeDoc: any): string => proposeDoc.type + '#response'
export const TASK_ISSUE = 'https://trusttasks.org/spec/vrc/relationships/issue/0.1'
/** Codes shown in person: at most 10 minutes (5 min challenge + clock tolerance). Links: at most 7 days. */
export const MAX_EXP_CODE_S = 10 * 60
export const MAX_EXP_LINK_S = 7 * 24 * 3600
/** Clock tolerance on `_exp`, `expiresAt` and `issuedAt` (seconds). */
export const CLOCK_TOLERANCE_S = 60
/** Producer budget for a link that travels (characters); about 450 for a code shown in person. */
export const LINK_BUDGET = 990
/** `_label`: at most 64 code points after NFC normalisation, display only. */
export const LABEL_MAX_CODEPOINTS = 64
/** Reader limit of VTI-LNK-020 step 1 (code points). */
export const READER_LIMIT = 1536

/** The ceremony's three steps. A step is a request with its response (Trust Tasks §4.11.2): the
 *  acceptance belongs to `propose`, each receipt to the issue it answers. */
export type Step = 'propose' | 'issue-inviter' | 'issue-responder'
export type Channel = 'scan' | 'link' | 'displayed' | 'sent'
export type RelayKind = 'tsp-mediator' | 'tsp-libp2p' | 'nostr-relay' | 'didcomm-service'
/** A place to reach a side. For `tsp-libp2p` the address is the libp2p peer ID and `multiaddrs` lists where to dial it (Trust Stackers). */
export interface Relay { kind: RelayKind | string, address: string, multiaddrs?: string[] }

// ── challenges ──────────────────────────────────────────────────────────
/** Exactly 16 random bytes, canonical unpadded base64url: 22 characters, last one in A/Q/g/w (VTI-LNK-033). */
export const challengeOf16 = (bytes16: Uint8Array): string => {
  if (bytes16.length !== 16) throw new Error('a shared-connect challenge is exactly 16 bytes')
  return b64uOf(bytes16)
}
export const canonicalChallenge = (c: unknown): c is string =>
  typeof c === 'string' && /^[A-Za-z0-9_-]{21}[AQgw]$/.test(c)

// ── did:peer:2 (DIF Peer DID method, numalgo 2) ─────────────────────────
// did:peer:2 ( . <purpose><multibase key> | . S<base64url(service)> )+
// Purpose codes: A assertionMethod, E keyAgreement, V authentication,
// I capabilityInvocation, D capabilityDelegation. Keys are numbered in order
// of appearance (#key-1, #key-2, …), each segment one verification method,
// even when two segments carry the same key. Services carry the spec's
// abbreviations: t (type), s (serviceEndpoint), r (routingKeys), a (accept);
// the type 'dm' expands to 'DIDCommMessaging'. Both spellings in use for TSP
// are read: 'TSPTransport' with a string endpoint (VTA, Keyring) and 'tsp'
// with {uri} (TSP reference). We write 'TSPTransport' with a string.
//
// This ceremony's producers write `.V<ed>.A<ed>.E<x>`: the Ed25519 key under
// authentication (the step proofs) and under assertionMethod (what a VTI
// reader looks for, VTI-LNK-052), the X25519 key for TSP.

export interface Peer2Service { id: string, type: string, serviceEndpoint: unknown, routingKeys?: string[], accept?: string[] }
export interface Peer2Method { id: string, type: 'Multikey', controller: string, publicKeyMultibase: string }
export interface Peer2Doc {
  id: string
  verificationMethod: Peer2Method[]
  authentication: string[]
  assertionMethod: string[]
  keyAgreement: string[]
  capabilityInvocation: string[]
  capabilityDelegation: string[]
  service: Peer2Service[]
}
export interface Peer2 {
  did: string
  /** the form key ids are written under: the DID itself for did:peer:2, the short form for did:peer:4 */
  ref: string
  /** the Ed25519 key under `authentication` (the TSP signing key) */
  ed: Uint8Array
  /** the X25519 key under `keyAgreement` (the TSP decryption key) */
  x: Uint8Array
  doc: Peer2Doc
  relays: Relay[]
}

type Relationship = 'authentication' | 'assertionMethod' | 'keyAgreement' | 'capabilityInvocation' | 'capabilityDelegation'
const PURPOSE: Record<string, Relationship> = { V: 'authentication', A: 'assertionMethod', E: 'keyAgreement', I: 'capabilityInvocation', D: 'capabilityDelegation' }
const SERVICE_TYPE_OF: Record<string, RelayKind> = { TSPTransport: 'tsp-mediator', tsp: 'tsp-mediator', NostrRelay: 'nostr-relay', DIDCommMessaging: 'didcomm-service' }
const RELAY_TYPE_OF: Record<string, string> = { 'tsp-mediator': 'TSPTransport', 'tsp-libp2p': 'TSPTransport', 'nostr-relay': 'NostrRelay', 'didcomm-service': 'DIDCommMessaging' }

const expandEndpoint = (e: unknown): unknown => {
  if (Array.isArray(e)) return e.map(expandEndpoint)
  if (e && typeof e === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(e as Record<string, unknown>)) out[k === 'a' ? 'accept' : k === 'r' ? 'routingKeys' : k] = v
    return out
  }
  return e
}
function expandService (raw: Record<string, unknown>, n: number): Peer2Service {
  const t = raw.t ?? raw.type
  const type = t === 'dm' ? 'DIDCommMessaging' : String(t)
  const s: Peer2Service = { id: n === 0 ? '#service' : '#service-' + n, type, serviceEndpoint: expandEndpoint(raw.s ?? raw.serviceEndpoint) }
  const r = raw.r ?? raw.routingKeys; if (Array.isArray(r)) s.routingKeys = r.map(String)
  const a = raw.a ?? raw.accept; if (Array.isArray(a)) s.accept = a.map(String)
  return s
}
const endpointUri = (e: unknown): string | null => {
  if (typeof e === 'string') return e
  if (Array.isArray(e)) return endpointUri(e[0])
  if (e && typeof e === 'object' && typeof (e as any).uri === 'string') return (e as any).uri
  return null
}
const multikeyOf = (value: string): { kind: 'ed' | 'x', raw: Uint8Array } | null => {
  const k = readMultikey(value)
  return k && k.kind !== 'other' ? k : null
}

/** The relays a peer DID names, from its service entries. `TSPTransport` (or `tsp`) with a string or
 *  `{uri}` endpoint is a mediator (the VTA family, the TSP reference); with a `{peerId, multiaddrs}`
 *  endpoint it is a libp2p peer (Trust Stackers). Unknown types and shapes are skipped. */
function relaysOf (services: Peer2Service[]): Relay[] {
  const relays: Relay[] = []
  for (const s of services) {
    const kind = SERVICE_TYPE_OF[s.type]; if (!kind) continue
    const e = s.serviceEndpoint as any
    if (kind === 'tsp-mediator' && e && typeof e === 'object' && !Array.isArray(e) && typeof e.peerId === 'string') {
      const multiaddrs = Array.isArray(e.multiaddrs) ? e.multiaddrs.filter((m: unknown) => typeof m === 'string') : []
      relays.push({ kind: 'tsp-libp2p', address: e.peerId, multiaddrs })
      continue
    }
    const address = endpointUri(e)
    if (address) relays.push({ kind, address })
  }
  return relays
}

/** Render this ceremony's did:peer:2: `.V<ed>.A<ed>.E<x>` plus one `.S` per relay. With
 *  `{ assertion: false }` the `.A` segment is left out (`.V<ed>.E<x>`, 50 characters shorter): the
 *  step proofs are under `authentication`, so the ceremony needs only that relationship. */
export function peer2Of (edPub: Uint8Array, xPub: Uint8Array, relays: Relay[] = [], opts: { assertion?: boolean } = {}): string {
  const ed = anchorOfEd(edPub).slice('did:key:'.length)
  let did = 'did:peer:2.V' + ed + (opts.assertion === false ? '' : '.A' + ed) + '.E' + mkOfX(xPub)
  for (const r of relays) {
    const t = RELAY_TYPE_OF[r.kind] ?? r.kind
    const s = r.kind === 'tsp-libp2p' ? { peerId: r.address, multiaddrs: r.multiaddrs ?? [] } : r.address
    did += '.S' + b64uOf(te.encode(JSON.stringify({ t, s })))
  }
  return did
}

/** Why a peer DID has no document here: `invalid` breaks the method's text, `unsupported` is a key this code does
 *  not read, `needs-long-form` a did:peer:4 short form whose long form is not known. */
export interface PeerProblem { kind: 'invalid' | 'unsupported' | 'needs-long-form', reason: string }
const peerProblem = (kind: PeerProblem['kind'], reason: string): PeerProblem => ({ kind, reason })

/** The document of a did:peer:2 (DIF numalgo 2), whatever keys it lists. Never throws. */
export function readPeer2 (did: string): { doc: Peer2Doc } | PeerProblem {
  if (!did.startsWith('did:peer:2.') || /[^A-Za-z0-9._:-]/.test(did)) return peerProblem('invalid', 'not a did:peer:2')
  const doc: Peer2Doc = { id: did, verificationMethod: [], authentication: [], assertionMethod: [], keyAgreement: [], capabilityInvocation: [], capabilityDelegation: [], service: [] }
  let serviceN = 0
  let unread = false
  for (const p of did.slice('did:peer:2.'.length).split('.')) {
    const purpose = p[0], value = p.slice(1)
    if (purpose in PURPOSE) {
      const k = readMultikey(value)
      if (!k) return peerProblem('invalid', 'a key of the did:peer:2 is not a base58btc multikey')
      if (k.kind === 'other') { unread = true; continue }
      if ((purpose === 'E') !== (k.kind === 'x')) return peerProblem('invalid', 'a key of the did:peer:2 stands under a purpose its type cannot have')
      const id = '#key-' + (doc.verificationMethod.length + 1)
      doc.verificationMethod.push({ id, type: 'Multikey', controller: did, publicKeyMultibase: value })
      doc[PURPOSE[purpose]].push(id)
    } else if (purpose === 'S') {
      // also where the service nests deeper than this runtime's stack
      try {
        const obj: unknown = JSON.parse(td.decode(fromB64u(value)))
        for (const o of Array.isArray(obj) ? obj : [obj]) {
          if (!o || typeof o !== 'object') return peerProblem('invalid', 'a service of the did:peer:2 is not an object')
          doc.service.push(expandService(o as Record<string, unknown>, serviceN++))
        }
      } catch { return peerProblem('invalid', 'a service of the did:peer:2 cannot be read') }
    } else return peerProblem('invalid', 'a segment of the did:peer:2 has no known purpose')
  }
  // keys are numbered over all segments, so one that is not read would shift the ids of the others
  return unread ? peerProblem('unsupported', 'a key of the did:peer:2 is neither Ed25519 nor X25519') : { doc }
}

/** Parse and resolve a did:peer:2 locally, by DIF numalgo 2. Null when it is not
 *  one this ceremony can use: exactly one Ed25519 key under `authentication` and
 *  exactly one X25519 key under `keyAgreement` (further segments are read, not refused). */
export function parsePeer2 (did: unknown): Peer2 | null {
  const read = typeof did === 'string' ? readPeer2(did) : null
  if (!read || !('doc' in read)) return null
  const { doc } = read
  if (doc.authentication.length !== 1 || doc.keyAgreement.length !== 1) return null
  const keyOf = (id: string) => multikeyOf(doc.verificationMethod.find((m) => m.id === id)!.publicKeyMultibase)!
  return { did: doc.id, ref: doc.id, ed: keyOf(doc.authentication[0]).raw, x: keyOf(doc.keyAgreement[0]).raw, doc, relays: relaysOf(doc.service) }
}

/** The Ed25519 method of a peer DID listed under `purpose`, or null. */
export function peer2MethodFor (peer: Peer2, purpose: 'authentication' | 'assertionMethod'): { id: string, raw: Uint8Array } | null {
  for (const id of peer.doc[purpose]) {
    const vm = peer.doc.verificationMethod.find((m) => m.id === id); if (!vm) continue
    const k = multikeyOf(vm.publicKeyMultibase); if (k?.kind === 'ed') return { id: peer.ref + id, raw: k.raw }
  }
  return null
}

// ── did:peer:4 (DIF Peer DID method, numalgo 4) ─────────────────────────
// Long form did:peer:4<hash>:<encoded document>, short form did:peer:4<hash>.
// encoded document = 'z' + base58btc(varint 0x0200 (json) || utf8(JSON without
// whitespace)); hash = 'z' + base58btc(0x12 0x20 || sha2-256(utf8(encoded
// document))). The input document has no root id, and relative ids. A short
// form resolves only against a long form seen before (`known`).
// This ceremony's producers write the input document
// { verificationMethod: [ed #key-1, x #key-2], authentication, assertionMethod: [#key-1],
//   keyAgreement: [#key-2], service: [{ id: '#service[-n]', type, serviceEndpoint }] }.

const JSON_CODEC = Uint8Array.from([0x80, 0x04])
const sha256Of = async (s: string) => sha(te.encode(s))

/** Render this ceremony's did:peer:4 (long form). */
export async function peer4Of (edPub: Uint8Array, xPub: Uint8Array, relays: Relay[] = [], opts: { assertion?: boolean } = {}): Promise<string> {
  const input = {
    verificationMethod: [
      { id: '#key-1', type: 'Multikey', publicKeyMultibase: anchorOfEd(edPub).slice('did:key:'.length) },
      { id: '#key-2', type: 'Multikey', publicKeyMultibase: mkOfX(xPub) },
    ],
    authentication: ['#key-1'],
    ...(opts.assertion === false ? {} : { assertionMethod: ['#key-1'] }),
    keyAgreement: ['#key-2'],
    service: relays.map((r, n) => ({ id: n === 0 ? '#service' : '#service-' + n, type: RELAY_TYPE_OF[r.kind] ?? r.kind, serviceEndpoint: r.kind === 'tsp-libp2p' ? { peerId: r.address, multiaddrs: r.multiaddrs ?? [] } : r.address })),
  }
  const encoded = 'z' + base58(cat(JSON_CODEC, te.encode(JSON.stringify(input))))
  const hash = 'z' + base58(cat(Uint8Array.from([0x12, 0x20]), await sha256Of(encoded)))
  return 'did:peer:4' + hash + ':' + encoded
}

/** The short form of a did:peer:4 (long or short); null for anything else. */
export const peer4Short = (did: unknown): string | null => {
  if (typeof did !== 'string' || !did.startsWith('did:peer:4z')) return null
  const i = did.indexOf(':', 'did:peer:4'.length)
  return i < 0 ? did : did.slice(0, i)
}
/** One identity, two spellings: did:peer:4 compares by its short form, anything else as written. */
export const canonicalVid = (did: string): string => peer4Short(did) ?? did
export const sameVid = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && canonicalVid(a) === canonicalVid(b)

/** A method's controller as written: '' where none is named (the DID itself then), '?' for what is no name. */
const controllerOf = (c: unknown): string => c === undefined ? '' : typeof c === 'string' && c !== '' ? c : '?'
const relationOf = (doc: Record<string, any>, rel: Relationship, methods: Map<string, Peer2Method>): string[] | null => {
  const out: string[] = []
  if (doc[rel] !== undefined && !Array.isArray(doc[rel])) return null
  for (const r of doc[rel] ?? []) {
    if (typeof r === 'string') { if (!r.startsWith('#')) return null; out.push(r) }
    else if (r && typeof r === 'object' && typeof r.id === 'string' && r.id.startsWith('#')) {
      methods.set(r.id, { id: r.id, type: typeof r.type === 'string' ? r.type : 'Multikey', controller: controllerOf(r.controller), publicKeyMultibase: typeof r.publicKeyMultibase === 'string' ? r.publicKeyMultibase : '' }); out.push(r.id)
    } else return null
  }
  return out
}

/** The document of a did:peer:4 (long form, or a short form whose long form is in `known`), whatever keys it lists,
 *  with `ref`, the short form, under which key ids are written, and `long`, the long form whose hash was checked. Nothing in the DID makes this throw. */
export async function readPeer4 (did: string, known: Iterable<string> = [], subtle?: SubtleCrypto): Promise<{ doc: Peer2Doc, ref: string, long: string } | PeerProblem> {
  const short = peer4Short(did); if (!short) return peerProblem('invalid', 'not a did:peer:4')
  const hash = fromBase58(short.slice('did:peer:4z'.length))
  if (!hash || hash.length !== 34 || hash[0] !== 0x12 || hash[1] !== 0x20) return peerProblem('invalid', 'the hash of the did:peer:4 is not a SHA-256 multihash')
  let long = did
  if (long === short) { long = ''; for (const k of known) if (k !== short && peer4Short(k) === short) { long = k; break } }
  if (!long) return peerProblem('needs-long-form', 'the short form of a did:peer:4 resolves only with its long form')
  const encoded = long.slice(short.length + 1)
  if (encoded[0] !== 'z' || 'z' + base58(cat(Uint8Array.from([0x12, 0x20]), await sha(te.encode(encoded), subtle))) !== short.slice('did:peer:4'.length)) return peerProblem('invalid', 'the hash of the did:peer:4 is not that of its document')
  let doc: Peer2Doc | null = null
  try { doc = peer4Doc(did, encoded) } catch { /* a document nested deeper than this runtime's stack */ }
  return doc ? { doc, ref: short, long } : peerProblem('invalid', 'the document of the did:peer:4 is not of the form the method gives it')
}
/** The document in the encoded part of a long form, its hash checked before; null for a form the method does not have. */
function peer4Doc (did: string, encoded: string): Peer2Doc | null {
  const bytes = fromBase58(encoded.slice(1))
  if (!bytes || bytes[0] !== 0x80 || bytes[1] !== 0x04) return null
  let input: Record<string, any>
  try { input = JSON.parse(td.decode(bytes.subarray(2))) } catch { return null }
  if (!input || typeof input !== 'object' || Array.isArray(input) || 'id' in input) return null
  if (contradictsItself(input)) return null
  // the hash binds the bytes, not the shape: every field is untrusted JSON until checked
  if (input.verificationMethod !== undefined && !Array.isArray(input.verificationMethod)) return null
  if (input.service !== undefined && !Array.isArray(input.service)) return null
  // methods of other kinds (a JWK, a post-quantum key as the Trust Stackers write) are kept by id so
  // relationships can name them; only Ed25519 and X25519 Multikeys are ever selected below
  const methods = new Map<string, Peer2Method>()
  for (const vm of input.verificationMethod ?? []) {
    if (!vm || typeof vm !== 'object' || typeof vm.id !== 'string' || !vm.id.startsWith('#')) return null
    const mb = typeof vm.publicKeyMultibase === 'string' ? vm.publicKeyMultibase : ''
    methods.set(vm.id, { id: vm.id, type: typeof vm.type === 'string' ? vm.type as any : 'Multikey', controller: controllerOf(vm.controller), publicKeyMultibase: mb })
  }
  const doc: Peer2Doc = { id: did, verificationMethod: [], authentication: [], assertionMethod: [], keyAgreement: [], capabilityInvocation: [], capabilityDelegation: [], service: [] }
  for (const rel of ['authentication', 'assertionMethod', 'keyAgreement', 'capabilityInvocation', 'capabilityDelegation'] as Relationship[]) {
    const refs = relationOf(input, rel, methods); if (!refs) return null
    doc[rel] = refs
  }
  // a controller that is named is another one: the document cannot hold the DID, which is made from its hash
  doc.verificationMethod = [...methods.values()].map((m) => ({ ...m, controller: m.controller === '' ? did : m.controller }))
  let n = 0
  for (const s of input.service ?? []) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null
    const e = expandService(s as Record<string, unknown>, n)
    doc.service.push({ ...e, id: typeof s.id === 'string' ? s.id : e.id }); n++
  }
  return doc
}

/** Parse and resolve a did:peer:4 locally (long form, or a short form whose long form is in `known`).
 *  Null when the hash does not match the document, or it is not one this ceremony can use. */
export async function parsePeer4 (did: unknown, known: Iterable<string> = []): Promise<Peer2 | null> {
  try { return await parsePeer4Strict(did, known) } catch { return null }
}
async function parsePeer4Strict (did: unknown, known: Iterable<string>): Promise<Peer2 | null> {
  const read = typeof did === 'string' ? await readPeer4(did, known) : null
  if (!read || !('doc' in read)) return null
  const { doc, ref } = read
  // choose, do not count: the first Ed25519 key under authentication and the first X25519 key under
  // keyAgreement; further keys under either (a did:scid identity key, a post-quantum key) are left alone
  const keyOf = (id: string) => { const m = doc.verificationMethod.find((v) => v.id === id); return m ? multikeyOf(m.publicKeyMultibase) : null }
  const pick = (ids: string[], kind: 'ed' | 'x') => { for (const id of ids) { const k = keyOf(id); if (k?.kind === kind) return k } return null }
  const ed = pick(doc.authentication, 'ed'), x = pick(doc.keyAgreement, 'x')
  if (!ed || !x) return null
  const relays = relaysOf(doc.service)
  return { did: doc.id, ref, ed: ed.raw, x: x.raw, doc, relays }
}

/** A peer DID this ceremony can use: did:peer:2, or did:peer:4 (long form, or short with its long form in `known`). */
export async function parsePeer (did: unknown, known: Iterable<string> = []): Promise<Peer2 | null> {
  if (typeof did !== 'string') return null
  if (did.startsWith('did:peer:2.')) return parsePeer2(did)
  if (did.startsWith('did:peer:4')) return parsePeer4(did, known)
  return null
}

// ── a card in a code (the offline path) ─────────────────────────────────
// A code can carry its side's card (`issueCard`) in a RECONSTRUCTION form, so that the side that reads
// the code holds the pair keys of the side that shows it without a carrier: the link carries the
// inviter's card, the back-code the responder's. What travels, under names without the reserved `_`
// (a reader that does not know them passes over them, VTI-LNK-011):
//   rel   the pair anchor (a did:key); in the back-code it is the propose's relationshipDid too
//   t     the card's challenge.issuedAt and proof.created, as epoch seconds; in the back-code the
//         propose's issuedAt too
//   ka    the pair's X25519 key agreement Multikey
//   csig  the proofValue of the card
// The card of a code carries no delivery hints: nothing is delivered without a carrier, and the card of
// the issue step brings them when there is one.
// The card's challenge binds it to its code, so a card copied into another code fails its proof: a digest
// over the code's `_from`, its `_id` and what else fixes the enactment, the link's `_exp` (`linkCardChallenge`)
// or, in the back-code, the inviter's handle (`backCardChallenge`). The pair key thereby states which
// messaging identity and which enactment it stands behind; a card under another `_from`, a link whose expiry
// was changed, and a back-code's card shown for another link fail. The card rebuilt passes the check of a
// card of the issue step (`cardOk`).
/** The challenge of the card in a link: 16 bytes of sha-256 over the JCS of the ceremony, `_from`, `_id` and `_exp`. */
export const linkCardChallenge = async (from: string, id: string, exp: number): Promise<string> =>
  challengeOf16((await sha(te.encode(jcs({ ceremony: CEREMONY_URI, exp, from, id })))).subarray(0, 16))
/** The challenge of the card in a back-code: the same digest over the ceremony, the responder's `_from`, the
 *  propose's id and the enactment (the inviter's handle, which the back-code does not carry). */
export const backCardChallenge = async (from: string, id: string, enactment: string): Promise<string> =>
  challengeOf16((await sha(te.encode(jcs({ ceremony: CEREMONY_URI, enactment, from, id })))).subarray(0, 16))
/** Producer budget for a back-code that carries a card (characters; the code is ASCII, so bytes): one QR code
 *  a camera reads from a phone's screen, far inside the 2953 bytes of the largest QR code. The proposal's name
 *  is signed and cannot be left out, so a code beyond the budget is not written. */
export const BACK_BUDGET = 1200
/** What `backCodeOf` throws for a code beyond `BACK_BUDGET`: told apart from every other failure by its class. */
export class BackCodeTooLong extends Error {
  constructor (readonly length: number) { super('back-code of ' + length + ' characters exceeds the budget of ' + BACK_BUDGET) }
}
const CARD_NAMES = ['rel', 't', 'ka', 'csig']
const cardParams = (card: Record<string, any>): string => {
  if (card.deliveryHints !== undefined || card.name !== undefined) throw new Error('the card of a code carries the pair keys and its challenge, nothing else')
  return '&ka=' + card.keyAgreement + '&csig=' + card.proof.proofValue
}

/** Rebuild and verify the card a code carries; `challenge` is the code's `_id`. Null when a part is
 *  missing or malformed, or the card does not pass `cardOk`. */
async function cardFromParams (p: Map<string, string>, challenge: string): Promise<Record<string, any> | null> {
  const rel = p.get('rel'), t = p.get('t'), ka = p.get('ka'), csig = p.get('csig')
  if (!rel || !rel.startsWith('did:key:') || !ka || !csig || !/^[1-9][0-9]{0,11}$/.test(t ?? '')) return null
  const when = iso(Number(t) * 1000)
  const card = {
    ...cardBody({ anchor: rel, keyAgreement: ka }, { challenge: { value: challenge, issuedAt: when } }),
    proof: { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022', created: when, verificationMethod: rel + '#' + rel.slice('did:key:'.length), proofPurpose: 'assertionMethod', proofValue: csig },
  }
  try { if ((await cardOk(card)) !== null) return null } catch { return null }
  return card
}

// ── trigger link (VTI chapter 07a) ──────────────────────────────────────
export interface LinkFields {
  from: string
  id: string
  /** epoch seconds */
  exp: number
  /** `code` (shown in person, at most 10 minutes) or `link` (sent, at most 7 days); default `code` */
  kind?: 'code' | 'link'
  label?: string
  /** `_type` as rendered; default: path form on the shared host, absolute elsewhere (VTI-LNK-042) */
  type?: string
  /** the inviter's card (`issueCard` over `linkCardChallenge(from, id, exp)`), for a code shown in person: the reader holds the
   *  inviter's pair keys from the code alone (the offline path) */
  card?: Record<string, any>
}

const LABEL_FORBIDDEN = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]')
/** The one label rule, applied by writer and reader alike: NFC, 1 to 64 code points, no control, bidi, zero-width or line
 *  characters. Percent-encoded that is at most 768 bytes, which the link budget absorbs. */
export const normalLabel = (label: unknown): string | null => {
  if (typeof label !== 'string') return null
  const n = label.normalize('NFC')
  const len = [...n].length
  if (len === 0 || len > LABEL_MAX_CODEPOINTS || LABEL_FORBIDDEN.test(n)) return null
  return n
}

/** The same invitation without the card: a code about a third shorter (a smaller QR code), one enactment in two
 *  renderings. Read with this library's own reader and written again from what it read, on the link's own origin:
 *  identity, handle, expiry, name and flow as before, the card parameters left out. Null where there may be no such
 *  rendering: a link that does not read (or has expired at `nowS`), one without a card, and one whose identity
 *  names no relay a reader takes (its card is then the only way back). Never throws. */
export async function compactLink (link: string, nowS: number = Math.floor(Date.now() / 1000)): Promise<string | null> {
  try {
    const read = await readSharedConnectLink(link, nowS)
    if (!read.ok || !read.link.card || read.link.from.relays.length === 0) return null
    const origin = new URL(link).origin
    return await sharedConnectLink({ from: read.link.from.did, id: read.link.id, exp: read.link.exp, kind: 'code', ...(read.link.label ? { label: read.link.label } : {}) }, origin, nowS)
  } catch { return null }
}

/** Render the link. `exp` in epoch seconds; `nowS` is what the expiry caps are measured against. */
export async function sharedConnectLink (f: LinkFields, origin = LINK_ORIGIN, nowS: number = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!canonicalChallenge(f.id)) throw new Error('_id must be a canonical 16-byte challenge')
  if (!(await parsePeer(f.from)) || f.from === peer4Short(f.from)) throw new Error('_from must be a did:peer:2 or a long-form did:peer:4 this ceremony can use')
  const cap = (f.kind ?? 'code') === 'code' ? MAX_EXP_CODE_S : MAX_EXP_LINK_S
  if (!Number.isInteger(f.exp) || f.exp <= nowS || f.exp - nowS > cap) throw new Error(`_exp must lie within the next ${cap} seconds`)
  const type = f.type ?? (origin === LINK_ORIGIN ? FLOW_PATH : FLOW_URI)
  let frag = '_from=' + f.from + '&_id=' + f.id + '&_exp=' + f.exp + '&_type=' + type
  if (f.card !== undefined) {
    // a card travels only in a code shown in person, as the name does
    if ((f.kind ?? 'code') !== 'code') throw new Error('a card is for codes shown in person, not for sent links')
    if (f.card.challenge?.value !== await linkCardChallenge(f.from, f.id, f.exp)) throw new Error('the card of a link carries linkCardChallenge(_from, _id, _exp) as its challenge')
    const t = Math.floor(Date.parse(f.card.challenge.issuedAt) / 1000)
    frag += '&rel=' + f.card.anchor + '&t=' + t + cardParams(f.card)
  }
  if (f.label !== undefined) {
    // a name travels only in a code shown in person: a sent link is forwardable (Brendan, #86)
    if ((f.kind ?? 'code') !== 'code') throw new Error('_label is for codes shown in person, not for sent links')
    const l = normalLabel(f.label); if (l === null) throw new Error('_label: 1 to 64 code points, no control characters')
    frag += '&_label=' + encodeURIComponent(l)
  }
  const link = origin + LINK_PATH + '#' + frag
  if (link.length > LINK_BUDGET) throw new Error('link exceeds the shared-connect budget of ' + LINK_BUDGET + ' characters')
  return link
}

export type LinkRefusal =
  | 'too-long' | 'not-https' | 'bad-host' | 'no-fragment' | 'repeated-param' | 'missing-from' | 'bad-from'
  | 'missing-id' | 'bad-id' | 'missing-type' | 'unknown-flow' | 'unsupported-vid' | 'missing-exp' | 'bad-exp' | 'expired' | 'bad-card'
/** `card`: the inviter's card the link carried, verified (its proof under its anchor, its challenge the link's `_id`). */
export interface ReadLink { from: Peer2, id: string, exp: number, type: string, label?: string, card?: Record<string, any>, params: Map<string, string> }

/** Parse a fragment into one value per name. Null on a repeated reserved name; a repeat of an
 *  unknown name keeps the first value (VTI-LNK-011: unknown names are ignored). */
function fragmentParams (hash: string, strict = false): Map<string, string> | null {
  const params = new Map<string, string>()
  for (const kv of hash.split('&')) {
    if (!kv) continue
    const eq = kv.indexOf('='); const k = eq < 0 ? kv : kv.slice(0, eq); const v = eq < 0 ? '' : kv.slice(eq + 1)
    if (params.has(k)) { if (strict || k.startsWith('_')) return null; continue }
    params.set(k, v)
  }
  return params
}

/** Read a shared-connect link. Checks in the order of VTI-LNK-020: length, scheme, host,
 *  fragment, duplicates, `_from`, `_id`, `_type` (the flow as a whole URI, VTI-LNK-040 to 043),
 *  the contact, expiry. The reader stops at the first failure. */
export async function readSharedConnectLink (link: string, nowS: number = Math.floor(Date.now() / 1000)): Promise<{ ok: true, link: ReadLink } | { ok: false, reason: LinkRefusal }> {
  if ([...link].length > READER_LIMIT) return { ok: false, reason: 'too-long' }
  let url: URL
  try { url = new URL(link) } catch { return { ok: false, reason: 'not-https' } }
  if (url.protocol !== 'https:') return { ok: false, reason: 'not-https' }
  // VTI-LNK-060 host rules: no userinfo, no explicit port (a dev link on a port is refused too)
  if (!url.hostname || url.username || url.password || url.port) return { ok: false, reason: 'bad-host' }
  if (url.hash.length < 2) return { ok: false, reason: 'no-fragment' }
  const params = fragmentParams(url.hash.slice(1))
  if (!params) return { ok: false, reason: 'repeated-param' }
  const from = params.get('_from'); if (from === undefined) return { ok: false, reason: 'missing-from' }
  if (!/^did:[a-z0-9]+:/.test(from)) return { ok: false, reason: 'bad-from' }
  const id = params.get('_id'); if (id === undefined) return { ok: false, reason: 'missing-id' }
  if (!canonicalChallenge(id)) return { ok: false, reason: 'bad-id' }
  const type = params.get('_type'); if (type === undefined) return { ok: false, reason: 'missing-type' }
  // VTI-LNK-041/043: the flow is the whole URI; the path form resolves against the link's own origin
  const flow = type.startsWith('/') ? url.origin + type : type
  if (flow !== FLOW_URI) return { ok: false, reason: 'unknown-flow' }
  // a short-form did:peer:4 cannot be resolved by a first-time reader: only the long form is a contact
  const peer = from === peer4Short(from) ? null : await parsePeer(from)
  if (!peer) return { ok: false, reason: 'unsupported-vid' }
  const expS = params.get('_exp'); if (expS === undefined) return { ok: false, reason: 'missing-exp' }
  if (!/^[1-9][0-9]{0,11}$/.test(expS)) return { ok: false, reason: 'bad-exp' }
  const exp = Number(expS)
  if (exp - nowS > MAX_EXP_LINK_S + CLOCK_TOLERANCE_S) return { ok: false, reason: 'bad-exp' }
  if (nowS >= exp) return { ok: false, reason: 'expired' }
  const out: ReadLink = { from: peer, id, exp, type: flow, params }
  // the inviter's card, where the link carries one (`csig`): a card that does not verify refuses the link
  if (params.has('csig')) {
    // the card's names are ours: one value each (a second value another reader might take instead)
    const names = url.hash.slice(1).split('&').map((kv) => kv.split('=')[0])
    if (CARD_NAMES.some((n) => names.filter((x) => x === n).length > 1)) return { ok: false, reason: 'bad-card' }
    const card = await cardFromParams(params, await linkCardChallenge(from, id, exp))
    if (!card) return { ok: false, reason: 'bad-card' }
    out.card = card
  }
  const rawLabel = params.get('_label')
  if (rawLabel !== undefined) {
    let decoded: string | null = null
    try { decoded = decodeURIComponent(rawLabel) } catch { /* dropped */ }
    const l = normalLabel(decoded); if (l !== null) out.label = l
  }
  return { ok: true, link: out }
}

// ── step documents (Trust Task envelopes) ───────────────────────────────
/** The messaging identity that signs steps: its DID and either the Ed25519 key or a signing callback over the
 *  hash data (a KeyProvider or the app's wire holds the key; modules never see it). */
export type StepSigner = { did: string, ed: { priv: CryptoKey } } | { did: string, sign: (hashData: Uint8Array) => Promise<Uint8Array> }
/** The pairwise identifier that signs the credential and the card: its anchor and the key or a callback; `keyAgreement`
 *  (the X25519 Multikey of the pair, from the register) is needed to write the card of the issue step. */
export type PairSigner = (Signer | { anchor: string, sign: (hashData: Uint8Array) => Promise<Uint8Array> }) & { keyAgreement?: string }
const signWith = async (ctx: { ed?: { priv: CryptoKey }, sign?: (h: Uint8Array) => Promise<Uint8Array> }, hashData: Uint8Array): Promise<Uint8Array> =>
  'sign' in ctx && ctx.sign ? ctx.sign(hashData) : new Uint8Array(await S().sign({ name: 'Ed25519' }, (ctx as { ed: { priv: CryptoKey } }).ed.priv, hashData))
export interface Ceremony { enactment: string, step: Step, definition?: string, definitionDigest?: string, terminal?: boolean }

/** Sign a step document under `authentication` with the did:peer:2's authentication key (eddsa-jcs-2022). */
export async function signStep<T extends Record<string, any>> (ctx: StepSigner, doc: T, created: string): Promise<T & { proof: Record<string, any> }> {
  const peer = await parsePeer(ctx.did); if (!peer) throw new Error('signStep: the signer is not a peer DID this ceremony can use')
  const vm = peer2MethodFor(peer, 'authentication')!
  const cfg: Record<string, any> = { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022', created, verificationMethod: vm.id, proofPurpose: 'authentication' }
  if ('@context' in doc) cfg['@context'] = doc['@context']
  const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(doc))))
  const sig = await signWith(ctx, hashData)
  return { ...doc, proof: { ...cfg, proofValue: 'z' + base58(sig) } }
}

/** Verify a step document's proof: the verification method belongs to the document's
 *  issuer (a peer DID), is listed under the proof's purpose (`authentication` or
 *  `assertionMethod`, TT §4.7.3) and is an Ed25519 key; canonical proofValue; the
 *  proof repeats the document's @context when there is one. */
export async function verifyStep (doc: any, known: Iterable<string> = []): Promise<boolean> {
  const { proof, ...rest } = doc ?? {}
  if (!proof || typeof proof.proofValue !== 'string' || typeof proof.verificationMethod !== 'string') return false
  if (proof.type !== 'DataIntegrityProof' || proof.cryptosuite !== 'eddsa-jcs-2022') return false
  if (proof.proofPurpose !== 'authentication' && proof.proofPurpose !== 'assertionMethod') return false
  if (typeof proof.created !== 'string' || !calOK(proof.created)) return false
  if (typeof rest.issuer !== 'string') return false
  const vmDid = proof.verificationMethod.split('#')[0]
  if (!sameVid(vmDid, rest.issuer)) return false
  // the method id may use the long or the short form of a did:peer:4 (DIF resolves relative ids
  // against the long form; we write the short form); a long-form method id resolves the issuer too
  const peer = await parsePeer(rest.issuer, [...known, vmDid]); if (!peer) return false
  const fragment = proof.verificationMethod.slice(vmDid.length)
  if (!peer.doc[proof.proofPurpose as 'authentication' | 'assertionMethod'].includes(fragment)) return false
  const vm = peer.doc.verificationMethod.find((m) => m.id === fragment); if (!vm) return false
  const key = multikeyOf(vm.publicKeyMultibase); if (key?.kind !== 'ed') return false
  if ('@context' in rest && jcs(proof['@context'] ?? null) !== jcs(rest['@context'])) return false
  if (proof.proofValue[0] !== 'z') return false
  const sig = fromBase58(proof.proofValue.slice(1))
  if (!sig || sig.length !== 64 || 'z' + base58(sig) !== proof.proofValue) return false
  const { proofValue, ...cfg } = proof
  const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(rest))))
  const pub = await S().importKey('raw', key.raw, { name: 'Ed25519' }, false, ['verify'])
  return S().verify({ name: 'Ed25519' }, pub, sig, hashData)
}

export interface Party {
  /** B: the per-encounter messaging identity (a peer DID) and its signing key */
  messaging: StepSigner
  /** A: the pairwise identifier that issues the credential (did:key), with its key or a signing callback */
  pair: PairSigner
  /** display name, optional; travels in the propose `reason` (the inviter's in the link's `_label`) */
  name?: string
  /** this side's delivery hints for the relationship the ceremony opens (Encounter 6080, 6090), signed into
   *  the card of the issue step; absent without a carrier offer */
  deliveryHints?: string[]
}

/** The responder's proposal. `responderChallenge` becomes the document id. */
export async function propose (responder: Party, inviterDid: string, enactment: string, responderChallenge: string, nowMs: number, expiresMs?: number, version: ProposeVersion = '0.1') {
  if (!canonicalChallenge(responderChallenge) || !canonicalChallenge(enactment)) throw new Error('challenges must be canonical 16-byte values')
  const when = iso(nowMs)
  // the propose opens the exchange: its threadId is its own id, the thread every later document names
  // (SPEC §4.9; Keyring's inviter requires it on the opening document too)
  const doc: Record<string, any> = {
    id: responderChallenge, type: proposeTypeOf(version), threadId: responderChallenge,
    issuer: responder.messaging.did, recipient: inviterDid, issuedAt: when,
    ceremony: { enactment, step: 'propose' } as Ceremony,
    payload: { relationshipDid: responder.pair.anchor } as Record<string, any>,
  }
  if (expiresMs !== undefined) doc.expiresAt = iso(expiresMs)
  if (responder.name !== undefined) {
    const reason = responder.name.normalize('NFC')
    if ([...reason].length < 1 || [...reason].length > 500) throw new Error('propose reason: 1 to 500 code points')
    doc.payload.reason = reason
  }
  return signStep(responder.messaging, doc, when)
}

/** The inviter's acceptance (propose#response). `id`: a fresh document id the caller draws (Entropy port).
 *  The response payload is closed (`accept`, `relationshipDid`, `witnessed`, `ext`): the inviter's name
 *  travels in the link's `_label`, not here. */
export async function accept (inviter: Party, proposeDoc: any, nowMs: number, id: string) {
  const when = iso(nowMs)
  const doc = {
    id, type: responseTypeOf(proposeDoc), threadId: proposeDoc.id,
    issuer: inviter.messaging.did, recipient: proposeDoc.issuer, issuedAt: when,
    ceremony: { enactment: proposeDoc.ceremony.enactment, step: 'propose' } as Ceremony,
    payload: { accept: true, relationshipDid: inviter.pair.anchor },
  }
  return signStep(inviter.messaging, doc, when)
}

/** A decline, in the version of the proposal it answers. propose 0.2: the response `accept: false`, no
 *  pairwise identifier, `reason` where the caller gives one (1 to 1024 code points). propose 0.1 §4 ("a decline
 *  is an error response, not a message type"): trust-task-error/0.5 in the propose's thread with the code
 *  `vrc/relationships/propose:declined`, the reason as its `message`. The same function answers a proposal on a
 *  handle already spent (`SPENT_REASON`). */
export const TASK_ERROR = 'https://trusttasks.org/spec/trust-task-error/0.5'
export const DECLINE_CODE = 'vrc/relationships/propose:declined'
/** trust-task-error versions a decline is read in (0.2 to 0.6, as the VTI mediator profile reads them). */
const ERROR_TYPES = new Set(['0.2', '0.3', '0.4', '0.5', '0.6'].map((v) => 'https://trusttasks.org/spec/trust-task-error/' + v))
export const SPENT_REASON = 'This code has already been used.'
/** The marker an RLTP inviter puts on its answer to a proposal on a spent handle, so the proposer's app can tell
 *  it from a person's decline: `{ spent: true }` under RLTP's namespace, in the 0.2 response's `ext` and the 0.1
 *  error's `details`. Signed with the document; a counterpart that does not write it reads as a person's decline. */
export async function decline (inviter: Party, proposeDoc: any, nowMs: number, id: string, message?: string, opts: { spent?: boolean } = {}) {
  if (message !== undefined && ([...message].length < 1 || [...message].length > 1024)) throw new Error('decline reason: 1 to 1024 code points')
  const when = iso(nowMs)
  const head = {
    id, threadId: proposeDoc.id,
    issuer: inviter.messaging.did, recipient: proposeDoc.issuer, issuedAt: when,
    ceremony: { enactment: proposeDoc.ceremony.enactment, step: 'propose' } as Ceremony,
  }
  const mark = opts.spent ? { [RLTP_EXT]: { spent: true } } : undefined
  const doc = proposeDoc.type === TASK_PROPOSE_02
    ? { ...head, type: responseTypeOf(proposeDoc), payload: { accept: false, ...(message !== undefined ? { reason: message } : {}), ...(mark ? { ext: mark } : {}) } }
    : { ...head, type: TASK_ERROR, payload: { code: DECLINE_CODE, retryable: false, inResponseTo: { typeUri: proposeDoc.type, id: proposeDoc.id }, ...(message !== undefined ? { message } : {}), ...(mark ? { details: mark } : {}) } }
  return signStep(inviter.messaging, doc, when)
}
/** The free text of a decline, either form: the 0.2 response's `reason`, the 0.1 error's `message`. */
/** Is a (checked) decline the inviter's answer to a proposal on a spent handle, as an RLTP inviter marks it? */
export const isSpentDecline = (doc: any): boolean => {
  const holder = isProposeResponseType(doc?.type) ? doc?.payload?.ext : doc?.payload?.details
  return isObj(holder) && isObj(holder[RLTP_EXT]) && holder[RLTP_EXT].spent === true
}
export const declineMessage = (doc: any): string | null => (isProposeResponseType(doc?.type) ? doc.payload?.reason : doc?.payload?.message) ?? null
/** Is `doc` a trust-task-error of the other side in this enactment's thread? Envelope (any error version
 *  read), parties, thread, enactment, then the proof; `step` is the step it names. Any other document is
 *  `not-an-error`. The flow reads a decline from it (code `DECLINE_CODE` on step `propose`) and every other
 *  code as the other side ending the enactment. */
export async function checkError (doc: any, expect: { threadId: string, enactment: string, issuerDid: string, myDid: string }, nowMs: number = Date.now()): Promise<{ code: string, step: string, message: string | null } | StepRefusal | 'not-an-error'> {
  if (!isObj(doc) || typeof doc.type !== 'string' || !ERROR_TYPES.has(doc.type)) return 'not-an-error'
  const e = envelopeRefusal(doc, doc.type, nowMs); if (e) return e
  if (!sameVid(doc.issuer, expect.issuerDid)) return 'issuer'
  if (!sameVid(doc.recipient, expect.myDid)) return 'recipient'
  if (doc.threadId !== expect.threadId) return 'thread'
  if (doc.ceremony.enactment !== expect.enactment || typeof doc.ceremony.step !== 'string') return 'enactment'
  if (!(await verifyStep(doc, [expect.issuerDid]))) return 'proof'
  return { code: doc.payload.code, step: doc.ceremony.step, message: doc.payload.message ?? null }
}
/** Is `doc` the inviter's decline of this side's propose? Either the response `accept: false` in the version of the
 *  proposal (propose 0.2), or a checked error on step `propose` with the decline code, which is read whatever the
 *  version of the proposal (propose 0.2, Changes from 0.1: a 0.1 counterparty's `declined` error is a decline). */
export async function checkDecline (doc: any, proposeDoc: any, inviterDid: string, nowMs: number = Date.now()): Promise<StepRefusal | 'not-a-decline' | null> {
  if (isProposeResponseType(doc?.type)) {
    if (!isObj(doc.payload) || doc.payload.accept !== false) return 'not-a-decline'
    if (doc.type !== responseTypeOf(proposeDoc)) return 'type'
    const e = envelopeRefusal(doc, doc.type, nowMs); if (e) return e
    if (!sameVid(doc.issuer, inviterDid)) return 'issuer'
    if (!sameVid(doc.recipient, proposeDoc.issuer)) return 'recipient'
    if (doc.threadId !== proposeDoc.id) return 'thread'
    if (doc.ceremony.enactment !== proposeDoc.ceremony.enactment || doc.ceremony.step !== 'propose') return 'enactment'
    if (!(await verifyStep(doc, [inviterDid]))) return 'proof'
    return null
  }
  const r = await checkError(doc, { threadId: proposeDoc.id, enactment: proposeDoc.ceremony.enactment, issuerDid: inviterDid, myDid: proposeDoc.issuer }, nowMs)
  if (r === 'not-an-error') return 'not-a-decline'
  if (typeof r === 'string') return r
  return r.code === DECLINE_CODE && r.step === 'propose' ? null : 'not-a-decline'
}

/** The enactment binding both credentials carry: over the ceremony URI and both challenges (Encounter 5.4). */
export const binding = (inviterChallenge: string, responderChallenge: string): Promise<string> =>
  digestDoc({ ceremony: CEREMONY_URI, challenges: [inviterChallenge, responderChallenge].sort() })

/** This side's credential about the other (RLTP encounter profile with `channel`). The hint type
 *  `EncounterCredential` is set only for this side's own observation of an encounter: `scan` (the
 *  responder captured the code with its camera) or `displayed` (the inviter showed it as a code).
 *  Over a link (`link`, `sent`) the credential is a plain `RelationshipCredential`. */
/** The credential cites the enactment with the DTG spec's own members (Trust Task Context Binding):
 *  `taskContext` is the id of the propose (the document that opened the exchange; also the responder's
 *  challenge) and `taskDigestMultibase` the task digest of that propose (JCS without the proof, sha-256,
 *  base58btc, as the DTG spec requires of issuers). Both credentials of one enactment cite the same propose,
 *  so a third party pairs them without the transport, and holds the propose as outcome evidence. The one
 *  member DTG has no term for, `channel` (the issuer's own observation), is a full IRI under RLTP's
 *  namespace in `credentialSubject`; proposed to the DTG registry context. No vendor context. */
export const RLTP_IRI = 'https://real-life.org/rltp/v1#'
export const CHANNEL_IRI = RLTP_IRI + 'channel'
/** The task digest of a Trust Task document (TT §4.9.3): JCS over the document without its top-level proof. */
export const taskDigest = async (doc: any, base: 'u' | 'z' = 'z'): Promise<string> => { const { proof, ...rest } = doc ?? {}; return digestIn(rest, base) }
/** The issuer's channel of a credential, under the IRI or the earlier short name. Both present with
 *  different values is a contradiction in a signed document and reads as `conflict`, never as either (#185). */
export const channelOf = (vrc: any): unknown => {
  const cs = vrc?.credentialSubject
  const a = cs && Object.hasOwn(cs, CHANNEL_IRI) ? cs[CHANNEL_IRI] : undefined
  const b = cs && Object.hasOwn(cs, 'channel') ? cs.channel : undefined
  if (a !== undefined && b !== undefined && a !== b) return 'conflict'
  // a member that is present but null (or any non-string) is a value, not an absence: it fails the value check
  return a !== undefined ? a : b
}
/** `profile: 'dtg'` leaves out `channel` and the citation (a probe). */
export async function credential (me: Party, subjectPair: string, proposeDoc: any, channel: Channel, nowMs: number, opts: { profile?: 'rltp' | 'dtg' } = {}) {
  const when = iso(nowMs)
  const bare = opts.profile === 'dtg'
  const body = {
    '@context': CRED_CONTEXT.slice(0, 2),
    type: ['VerifiableCredential', 'DTGCredential', 'RelationshipCredential'],
    issuer: me.pair.anchor,
    issuerScope: 'pairwise',
    ...(bare ? {} : { taskContext: proposeDoc.id, taskDigestMultibase: await taskDigest(proposeDoc) }),
    validFrom: when,
    credentialSubject: bare ? { id: subjectPair } : { id: subjectPair, [CHANNEL_IRI]: channel },
  }
  return 'sign' in me.pair && me.pair.sign ? diSignWith(me.pair.anchor, me.pair.sign, body as Record<string, any>, when) : diSign(me.pair as Signer, body, when)
}

/** The RLTP card of the issue step (design (d), 9 November 2026): the pair's X25519 key, signed under the pair anchor,
 *  with this side's own challenge of the ceremony (the inviter's link handle, the responder's propose id), so the key is
 *  bound to the anchor (Identity §8.4 A3) and to the enactment; with `me.deliveryHints` also this side's delivery
 *  hints, as the card of encounter-scan carries them (Encounter 6080). Travels in `ext["org.real-life.rltp"].card` of the
 *  issue; a counterpart that does not read it (Keyring) loses nothing. Needs `pair.keyAgreement`. */
export async function issueCard (me: Party, ownChallenge: string, nowMs: number): Promise<Record<string, any>> {
  if (!me.pair.keyAgreement) throw new Error('issueCard: the pair has no keyAgreement Multikey')
  const when = iso(nowMs)
  const body = cardBody({ anchor: me.pair.anchor, keyAgreement: me.pair.keyAgreement }, { ...(me.deliveryHints?.length ? { deliveryHints: me.deliveryHints } : {}), challenge: { value: ownChallenge, issuedAt: when } })
  const sign = 'sign' in me.pair && me.pair.sign ? me.pair.sign : async (h: Uint8Array) => new Uint8Array(await S().sign({ name: 'Ed25519' }, (me.pair as Signer).ed.priv, h))
  return diSignWith(me.pair.anchor, sign, body as unknown as Record<string, any>, when)
}
export const RLTP_EXT = 'org.real-life.rltp'
/** The card an issue document carries in its RLTP ext, or null. */
export const cardOfIssue = (doc: any): any | null => doc?.payload?.ext?.[RLTP_EXT]?.card ?? null

/** The delivery of a credential (vrc/relationships/issue 0.1). */
/** A DigestMultibase over `doc` in the chosen base: base64url (`u`, ours) or base58btc (`z`, Keyring's). Both
 *  conform; a counterpart that compares the string needs its own spelling until it compares bytes. */
export const digestIn = async (doc: unknown, base: 'u' | 'z' = 'u'): Promise<string> => {
  const u = await digestDoc(doc)
  return base === 'z' ? 'z' + base58(fromB64u(u.slice(1))) : u
}

/** `statedDigest: false` leaves `vrcDigestMultibase` off (issue 0.1 makes it a SHOULD): for a counterpart that
 *  compares the stated digest as a string in another base (Keyring, November 2026) until it compares bytes. */
export async function issue (me: Party, recipientDid: string, threadId: string, enactment: string, step: 'issue-inviter' | 'issue-responder', vrc: any, nowMs: number, id: string, opts: { statedDigest?: boolean, digestBase?: 'u' | 'z', card?: Record<string, any> } = {}) {
  const when = iso(nowMs)
  const doc = {
    id, type: TASK_ISSUE, threadId,
    issuer: me.messaging.did, recipient: recipientDid, issuedAt: when,
    ceremony: { enactment, step, ...(step === 'issue-responder' ? { terminal: true } : {}) } as Ceremony,
    payload: { vrc, ...(opts.statedDigest === false ? {} : { vrcDigestMultibase: await digestIn(vrc, opts.digestBase) }), ...(opts.card ? { ext: { [RLTP_EXT]: { card: opts.card } } } : {}) },
  }
  return signStep(me.messaging, doc, when)
}

/** The receipt (issue#response): the digest computed over the credential AS STORED. */
export async function receipt (me: Party, issueDoc: any, nowMs: number, id: string, opts: { digestBase?: 'u' | 'z' } = {}) {
  const when = iso(nowMs)
  const doc = {
    id, type: TASK_ISSUE + '#response', threadId: issueDoc.threadId,
    issuer: me.messaging.did, recipient: issueDoc.issuer, issuedAt: when,
    ceremony: { enactment: issueDoc.ceremony.enactment, step: issueDoc.ceremony.step } as Ceremony,
    payload: { vrcDigestMultibase: await digestIn(issueDoc.payload.vrc, opts.digestBase) },
  }
  return signStep(me.messaging, doc, when)
}

// ── the pairwise identifier (relationshipDid) ──────────────────────────
// An Ed25519 `did:key`, or the same key as `did:peer:0` (numalgo 0 is a
// did:key under another method name; Keyring writes it). Both resolve locally. The two spellings
// are not equated: a credential's issuer must be written as the relationshipDid was.
export const pairKeyOf = (did: unknown): Uint8Array | null => {
  if (typeof did !== 'string') return null
  if (did.startsWith('did:key:')) return edRawOfAnchor(did)
  if (did.startsWith('did:peer:0z')) return edRawOfAnchor('did:key:' + did.slice('did:peer:0'.length))
  return null
}

/** Verify a credential issued by a pairwise identifier: `did:key` through the library's
 *  diVerify; `did:peer:0` with the same proof rules (eddsa-jcs-2022, assertionMethod, the
 *  verification method under the issuer, @context repeated, canonical proofValue). */
export async function verifyPairCredential (vrc: any, issuerPair: string): Promise<boolean> {
  if (issuerPair.startsWith('did:key:')) return diVerify(vrc, issuerPair)
  const raw = pairKeyOf(issuerPair); if (!raw) return false
  const { proof, ...rest } = vrc ?? {}
  if (!proof || proof.type !== 'DataIntegrityProof' || proof.cryptosuite !== 'eddsa-jcs-2022' || proof.proofPurpose !== 'assertionMethod') return false
  if (typeof proof.created !== 'string' || !calOK(proof.created) || typeof proof.verificationMethod !== 'string') return false
  // Credo and Keyring write the absolute id of the one key: did:peer:0<mk>#<mk>
  if (proof.verificationMethod !== issuerPair + '#' + issuerPair.slice('did:peer:0'.length) || rest.issuer !== issuerPair) return false
  if ('@context' in rest && jcs(proof['@context'] ?? null) !== jcs(rest['@context'])) return false
  if (typeof proof.proofValue !== 'string' || proof.proofValue[0] !== 'z') return false
  const sig = fromBase58(proof.proofValue.slice(1))
  if (!sig || sig.length !== 64 || 'z' + base58(sig) !== proof.proofValue) return false
  const { proofValue, ...cfg } = proof
  const hashData = cat(await sha(te.encode(jcs(cfg))), await sha(te.encode(jcs(rest))))
  const pub = await S().importKey('raw', raw, { name: 'Ed25519' }, false, ['verify'])
  return S().verify({ name: 'Ed25519' }, pub, sig, hashData)
}

// ── checks the receiving side runs ──────────────────────────────────────
export type StepRefusal =
  | 'type' | 'envelope' | 'payload' | 'issuer-not-peer' | 'issuer' | 'recipient' | 'enactment' | 'thread'
  | 'expired-link' | 'expired' | 'not-fresh' | 'proof'
  | 'challenge-form' | 'unsupported-pair-did' | 'accept-flag' | 'card' | 'vrc-citation' | 'vrc-channel'
  | 'vrc-proof' | 'vrc-issuer' | 'vrc-subject' | 'vrc-digest'

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const closed = (o: Record<string, any>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k))
const optBool = (v: unknown) => v === undefined || typeof v === 'boolean'
const optExt = (v: unknown) => v === undefined || isObj(v)

/** The envelope (TT §4.2) and the payload shape of the task (§7.2 item 2), before any signature work.
 *  `window`: the freshness window on `issuedAt` in ms, where the step has one. */
function envelopeRefusal (doc: any, expectType: string, nowMs: number): StepRefusal | null {
  if (!isObj(doc) || doc.type !== expectType) return 'type'
  if (typeof doc.id !== 'string' || doc.id.length === 0 || doc.id.length > 256) return 'envelope'
  if (typeof doc.issuer !== 'string' || typeof doc.recipient !== 'string') return 'envelope'
  if (typeof doc.issuedAt !== 'string' || !calOK(doc.issuedAt)) return 'envelope'
  if (doc.expiresAt !== undefined && (typeof doc.expiresAt !== 'string' || !calOK(doc.expiresAt))) return 'envelope'
  // the step as the counterpart named it: a name, never a text (the machines check it against the ceremony's)
  if (!isObj(doc.ceremony) || !canonicalChallenge(doc.ceremony.enactment) || typeof doc.ceremony.step !== 'string' || doc.ceremony.step.length === 0 || doc.ceremony.step.length > 64) return 'envelope'
  if (doc.threadId !== undefined && typeof doc.threadId !== 'string') return 'envelope'
  if (!isObj(doc.payload)) return 'payload'
  const p = doc.payload
  switch (expectType) {
    case TASK_PROPOSE:
    case TASK_PROPOSE_02:
      if (!closed(p, ['relationshipDid', 'witnessed', 'reason', 'ext']) || typeof p.relationshipDid !== 'string' || !optBool(p.witnessed) || !optExt(p.ext)) return 'payload'
      if (p.reason !== undefined && (typeof p.reason !== 'string' || [...p.reason].length < 1 || [...p.reason].length > 500)) return 'payload'
      break
    case TASK_PROPOSE + '#response':
      if (!closed(p, ['accept', 'relationshipDid', 'witnessed', 'ext']) || typeof p.relationshipDid !== 'string' || !optBool(p.witnessed) || !optExt(p.ext)) return 'payload'
      if (p.accept !== true) return 'accept-flag'
      break
    case TASK_PROPOSE_02 + '#response':
      // 0.2: `accept` always; an acceptance names the pairwise identifier and gives no reason, a decline names
      // neither identifier nor witnessing and may give a reason (1 to 1024 code points)
      if (!closed(p, ['accept', 'relationshipDid', 'witnessed', 'reason', 'ext']) || typeof p.accept !== 'boolean' || !optBool(p.witnessed) || !optExt(p.ext)) return 'payload'
      if (p.accept && (typeof p.relationshipDid !== 'string' || p.reason !== undefined)) return 'payload'
      if (!p.accept && (p.relationshipDid !== undefined || p.witnessed !== undefined)) return 'payload'
      if (p.reason !== undefined && (typeof p.reason !== 'string' || [...p.reason].length < 1 || [...p.reason].length > 1024)) return 'payload'
      break
    case TASK_ISSUE:
      if (!closed(p, ['vrc', 'vrcDigestMultibase', 'ext']) || !isObj(p.vrc) || !optExt(p.ext)) return 'payload'
      if (p.vrcDigestMultibase !== undefined && typeof p.vrcDigestMultibase !== 'string') return 'payload'
      break
    case TASK_ISSUE + '#response':
      if (!closed(p, ['vrcDigestMultibase', 'ext']) || typeof p.vrcDigestMultibase !== 'string' || !optExt(p.ext)) return 'payload'
      break
    default:
      // a trust-task-error (the decline): the members of its registry schema, code and retryable required
      if (ERROR_TYPES.has(expectType)) {
        // the code is a registry code (`<task>:<reason>`), bounded like an id; the message free text up to 1024 code points
        if (!closed(p, ['code', 'retryable', 'inResponseTo', 'message', 'retryAfter', 'details']) || typeof p.code !== 'string' || p.code.length === 0 || p.code.length > 256 || typeof p.retryable !== 'boolean') return 'payload'
        if (p.message !== undefined && (typeof p.message !== 'string' || [...p.message].length > 1024)) return 'payload'
        // inResponseTo as the registry schema has it: {typeUri, id?}, nothing else
        if (p.inResponseTo !== undefined && (!isObj(p.inResponseTo) || !closed(p.inResponseTo, ['typeUri', 'id']) || typeof p.inResponseTo.typeUri !== 'string' || p.inResponseTo.typeUri.length === 0 || (p.inResponseTo.id !== undefined && (typeof p.inResponseTo.id !== 'string' || p.inResponseTo.id.length === 0)))) return 'payload'
        if (p.details !== undefined && !isObj(p.details)) return 'payload'
      }
  }
  // TT §4.2: a document is not acted on when now ≥ expiresAt; the clock tolerance works in the document's favour
  if (doc.expiresAt !== undefined && nowMs >= Date.parse(doc.expiresAt) + CLOCK_TOLERANCE_S * 1000) return 'expired'
  // no step is dated in the future beyond the tolerance
  if (Date.parse(doc.issuedAt) > nowMs + CLOCK_TOLERANCE_S * 1000) return 'not-fresh'
  return null
}

/** Check a propose the inviter received for its own link (`_id`, `exp`, own did:peer:2).
 *  The link's `_exp` bounds the handle: a propose for an expired `_id` is refused. The document has
 *  no age gate of its own: a code shown in person lives at most 10 minutes, so its `_exp` bounds the
 *  age as well; a link sent in a message is answered while the inviter may be offline, and its
 *  propose is taken whenever it arrives before `_exp` (issuedAt in the future and the propose's own
 *  expiresAt are still refused). */
export async function checkPropose (doc: any, me: { did: string, id: string, exp: number }, nowMs: number): Promise<StepRefusal | null> {
  const e = envelopeRefusal(doc, isProposeType(doc?.type) ? doc.type : TASK_PROPOSE, nowMs); if (e) return e
  if (nowMs >= (me.exp + CLOCK_TOLERANCE_S) * 1000) return 'expired-link'
  if (!(await parsePeer(doc.issuer))) return 'issuer-not-peer'
  if (!sameVid(doc.recipient, me.did)) return 'recipient'
  if (doc.ceremony.enactment !== me.id || doc.ceremony.step !== 'propose') return 'enactment'
  if (!canonicalChallenge(doc.id)) return 'challenge-form'
  if (!pairKeyOf(doc.payload.relationshipDid)) return 'unsupported-pair-did'
  if (!(await verifyStep(doc))) return 'proof'
  return null
}

/** Check an acceptance the responder received for its own propose.
 *  No freshness window: the acceptance answers in the thread of a propose this side made moments ago,
 *  and a late one changes nothing, so an inbox fetched late or an inviter that was offline when the
 *  propose arrived still completes (issuedAt in the future and expiresAt are still refused). */
export async function checkAccept (doc: any, proposeDoc: any, inviterDid: string, nowMs: number = Date.now()): Promise<StepRefusal | null> {
  const e = envelopeRefusal(doc, responseTypeOf(proposeDoc), nowMs); if (e) return e
  if (doc.payload.accept !== true) return 'accept-flag'
  if (!sameVid(doc.issuer, inviterDid)) return 'issuer'
  if (!sameVid(doc.recipient, proposeDoc.issuer)) return 'recipient'
  if (doc.threadId !== proposeDoc.id) return 'thread'
  if (doc.ceremony.enactment !== proposeDoc.ceremony.enactment || doc.ceremony.step !== 'propose') return 'enactment'
  if (!pairKeyOf(doc.payload.relationshipDid)) return 'unsupported-pair-did'
  if (!(await verifyStep(doc, [inviterDid]))) return 'proof'
  return null
}

export interface IssueExpectation { issuerDid: string, myDid: string, threadId: string, enactment: string, step: 'issue-inviter' | 'issue-responder', issuerPair: string, myPair: string, /** the propose of this enactment, the document the credential cites */ propose: any }

/** Check an issue document: envelope, then the credential against the accepted proposal.
 *  No freshness window: the inviter's credential may follow long after the acceptance. */
export async function checkIssue (doc: any, expect: IssueExpectation, nowMs: number = Date.now()): Promise<StepRefusal | null> {
  const e = envelopeRefusal(doc, TASK_ISSUE, nowMs); if (e) return e
  if (!sameVid(doc.issuer, expect.issuerDid)) return 'issuer'
  if (!sameVid(doc.recipient, expect.myDid)) return 'recipient'
  if (doc.threadId !== expect.threadId) return 'thread'
  if (doc.ceremony.enactment !== expect.enactment || doc.ceremony.step !== expect.step) return 'enactment'
  if (!(await verifyStep(doc, [expect.issuerDid]))) return 'proof'
  const vrc = doc.payload.vrc
  if (vrc.issuer !== expect.issuerPair) return 'vrc-issuer'
  if (!(await verifyPairCredential(vrc, expect.issuerPair))) return 'vrc-proof'
  if (vrc.credentialSubject?.id !== expect.myPair) return 'vrc-subject'
  if (doc.payload.vrcDigestMultibase !== undefined && !sameDigest(doc.payload.vrcDigestMultibase, await digestDoc(vrc))) return 'vrc-digest'
  // profile checks for a credential of this ceremony's RLTP profile; other
  // profiles (Consensual's, Keyring's) carry their own members and pass here
  // the citation (DTG Trust Task Context Binding): the propose of this enactment, by id and task digest
  if (vrc.taskContext !== undefined && vrc.taskContext !== expect.threadId) return 'vrc-citation'
  if (vrc.taskDigestMultibase !== undefined && !sameDigest(vrc.taskDigestMultibase, await taskDigest(expect.propose))) return 'vrc-citation'
  // the RLTP channel, when present, is one of the four values (and not two spellings that disagree)
  const ch = channelOf(vrc)
  if (ch !== undefined && !['scan', 'displayed', 'link', 'sent'].includes(ch as string)) return 'vrc-channel'
  // the RLTP card in ext (design (d)): under the issuer's pair anchor, with the issuer's own challenge
  const card = cardOfIssue(doc)
  if (card !== null) {
    const theirChallenge = expect.step === 'issue-inviter' ? expect.enactment : expect.threadId
    if ((await cardOk(card)) !== null || card.anchor !== expect.issuerPair || card.challenge?.value !== theirChallenge || card.sentTo !== undefined || card.boundTo !== undefined) return 'card'
  }
  return null
}

/** Check a receipt (issue#response) for an issue this side sent. */
export async function checkReceipt (doc: any, sentIssue: any, expect: { issuerDid: string, myDid: string }, nowMs: number = Date.now()): Promise<StepRefusal | null> {
  const e = envelopeRefusal(doc, TASK_ISSUE + '#response', nowMs); if (e) return e
  if (!sameVid(doc.issuer, expect.issuerDid)) return 'issuer'
  if (!sameVid(doc.recipient, expect.myDid)) return 'recipient'
  if (doc.threadId !== sentIssue.threadId) return 'thread'
  if (doc.ceremony.enactment !== sentIssue.ceremony.enactment || doc.ceremony.step !== sentIssue.ceremony.step) return 'enactment'
  if (!sameDigest(doc.payload.vrcDigestMultibase, await digestDoc(sentIssue.payload.vrc))) return 'vrc-digest'
  if (!(await verifyStep(doc, [expect.issuerDid]))) return 'proof'
  return null
}

// ── the offline back-code ───────────────────────────────────────────────
// The responder shows its propose as a code. Only what the inviter does
// not hold travels: the responder's did:peer:2 (_from), the propose id
// (_id), relationshipDid (rel), issuedAt as epoch seconds (t), the name
// (n) and the signature (sig). recipient, type, step, enactment and the
// proof configuration are rebuilt from the inviter's own state, so a code
// replayed under another `_id` or to another inviter fails its proof. The
// same code shown twice to the same inviter rebuilds the same document;
// absorbing that is the caller's (by the propose id). The link's `_exp`
// bounds the code too: checkPropose refuses it once `_id` has expired.
export const BACK_PATH = FLOW_PATH + '/back'

/** `card`: the responder's card (`issueCard` over `backCardChallenge(issuer, id, enactment)`, at the propose's issuedAt), so the inviter
 *  holds the responder's pair keys from the code alone. */
export function backCodeOf (proposeDoc: any, origin = LINK_ORIGIN, card?: Record<string, any>): string {
  if (proposeDoc.expiresAt !== undefined) throw new Error('a propose shown as a code carries no expiresAt; the link\'s _exp bounds the handle')
  if (proposeDoc.proof.created !== proposeDoc.issuedAt) throw new Error('back-code form: proof.created must equal issuedAt')
  if (card !== undefined && (card.anchor !== proposeDoc.payload.relationshipDid || card.challenge?.issuedAt !== proposeDoc.issuedAt || card.proof?.created !== proposeDoc.issuedAt)) throw new Error('back-code form: the card is the proposer\'s, at the propose\'s issuedAt')
  const t = Math.floor(Date.parse(proposeDoc.issuedAt) / 1000)
  if (!isProposeType(proposeDoc.type)) throw new Error('back-code form: a propose of a version this library writes')
  let frag = '_from=' + proposeDoc.issuer + '&_id=' + proposeDoc.id + '&_type=' + (origin === LINK_ORIGIN ? BACK_PATH : LINK_ORIGIN + BACK_PATH) + '&rel=' + proposeDoc.payload.relationshipDid + '&t=' + t
  // the version of the proposal, where it is not 0.1 (a code without `v` is a 0.1 proposal, as every earlier code)
  if (proposeDoc.type === TASK_PROPOSE_02) frag += '&v=0.2'
  if (proposeDoc.payload.reason !== undefined) frag += '&n=' + encodeURIComponent(proposeDoc.payload.reason)
  if (card !== undefined) frag += cardParams(card)
  frag += '&sig=' + proposeDoc.proof.proofValue
  const code = origin + LINK_PATH + '#' + frag
  if (card !== undefined && code.length > BACK_BUDGET) throw new BackCodeTooLong(code.length)
  return code
}

/** Read a back-code: the propose rebuilt (the caller then runs checkPropose) and the responder's card where the
 *  code carries one, verified. Null when the code is not a well-formed back-code (same grammar as the link:
 *  https, one value per name), or its card does not verify. */
export async function readBackCode (code: string, me: { did: string, id: string }): Promise<{ propose: any, card: Record<string, any> | null } | null> {
  let url: URL
  try { url = new URL(code) } catch { return null }
  if (url.protocol !== 'https:' || url.hash.length < 2) return null
  const p = fragmentParams(url.hash.slice(1), true); if (!p) return null // every name of the back-code is ours: one value each
  const type = p.get('_type'); if (type === undefined) return null
  if ((type.startsWith('/') ? url.origin + type : type) !== LINK_ORIGIN + BACK_PATH) return null
  const from = p.get('_from'), id = p.get('_id'), rel = p.get('rel'), t = p.get('t'), sig = p.get('sig')
  const peer = from && from !== peer4Short(from) ? await parsePeer(from) : null
  if (!peer || !canonicalChallenge(id) || !rel || !/^did:/.test(rel) || !/^[1-9][0-9]{0,11}$/.test(t ?? '') || !sig || sig[0] !== 'z') return null
  const vm = peer2MethodFor(peer, 'authentication'); if (!vm) return null
  const v = p.get('v'); if (v !== undefined && v !== '0.2') return null
  const when = iso(Number(t) * 1000)
  const doc: Record<string, any> = {
    id, type: v === '0.2' ? TASK_PROPOSE_02 : TASK_PROPOSE, threadId: id, issuer: peer.did, recipient: me.did, issuedAt: when,
    ceremony: { enactment: me.id, step: 'propose' },
    payload: { relationshipDid: rel } as Record<string, any>,
  }
  const n = p.get('n')
  if (n !== undefined) { try { doc.payload.reason = decodeURIComponent(n) } catch { return null } }
  doc.proof = { type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022', created: when, verificationMethod: vm.id, proofPurpose: 'authentication', proofValue: sig }
  let card: Record<string, any> | null = null
  if (p.has('csig')) { card = await cardFromParams(p, await backCardChallenge(peer.did, id, me.id)); if (!card) return null }
  return { propose: doc, card }
}

/** Rebuild the propose from a back-code; the caller then runs checkPropose. Null when the code
 *  is not a well-formed back-code. */
export async function proposeFromBackCode (code: string, me: { did: string, id: string }): Promise<any | null> {
  return (await readBackCode(code, me))?.propose ?? null
}

// ── parties from seeds (deterministic; for vectors, tests and the CLI) ──
export interface PartyKeys extends Party { x: KeyPair, peer: Peer2 }

/** Build a party from two 32-byte seeds: the messaging identity (Ed + X derived from `msgSeed`) and the pair anchor. */
export async function partyFromSeeds (msgSeed: Uint8Array, pairSeed: Uint8Array, relays: Relay[], name?: string, method: 'peer2' | 'peer4' = 'peer2', opts: { assertion?: boolean } = {}): Promise<PartyKeys> {
  const ed = await edFromSeed(await hkdf(msgSeed, 'shared-connect/messaging/ed25519'))
  const x = await xFromSeed(await hkdf(msgSeed, 'shared-connect/messaging/x25519'))
  const pairEd = await edFromSeed(pairSeed)
  const did = method === 'peer4' ? await peer4Of(ed.pubRaw, x.pubRaw, relays, opts) : peer2Of(ed.pubRaw, x.pubRaw, relays, opts)
  const peer = (await parsePeer(did))!
  const p: PartyKeys = { messaging: { did, ed: { priv: ed.priv } }, pair: { anchor: anchorOfEd(pairEd.pubRaw), ed: { priv: pairEd.priv } }, x, peer }
  if (name !== undefined) p.name = name
  return p
}

export { xRawOfMk }
