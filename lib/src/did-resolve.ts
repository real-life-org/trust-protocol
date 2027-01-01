// did-resolve — the entry point `@real-life/trust-protocol/did-resolve`.
// Experimental.
//
// From a DID to the Ed25519 keys it names for `authentication` and for
// `assertionMethod`, for did:key, did:peer (0, 2, 4) and did:webvh 1.0. One
// result for all of them, so that a verifier of a credential does not ask
// which method its issuer uses.
//
// The module opens no connection and reads no clock. What a DID does not
// carry itself is named in the result (`needs-log` with the address of the
// log, `needs-long-form`); the caller brings it and calls again. Where it
// takes the log from is its decision: a request to the address tells the
// host of that DID that somebody looks at it, a log that came with the
// credential does not.
//
// What a result does not say:
// - that a log is the newest one. A log cut off after an entry verifies as
//   well, so whoever brings it can withhold a later key change or the end of
//   the DID. `versionId` and `versionTime` name the version that was read.
// - that a key was in force when something was signed: the keys are those of
//   the last entry brought.
// - that the DID is trusted, or that a credential is valid. It is a key.
import { fromJsonl, keysFor, verify } from './did-log/log.js'
import { locate } from './did-log/locate.js'
import { webvh, webvhSyntax } from './did-log/profiles.js'
import { contradictsItself, readMultikey } from './multikey.js'
import { readPeer2, readPeer4, type Peer2Doc, type PeerProblem } from './shared-connect.js'

export type Relationship = 'authentication' | 'assertionMethod'

/** An Ed25519 key of a DID. `id` is `<DID>#<fragment>`, for a did:peer:4 under its short form. */
export interface ResolvedKey { id: string, fragment: string, raw: Uint8Array }

export interface ResolvedDid {
  ok: true
  /** the DID as it was asked for */
  did: string
  method: 'did:key' | 'did:peer' | 'did:webvh'
  /** every writing of the DID that names it: itself, and for a did:peer:4 the short form and the long form that was
   *  checked against it */
  names: readonly string[]
  /** The keys of each relationship that are Ed25519 Multikeys controlled by the DID itself; others (an X25519 or a
   *  post-quantum key, another controller) are left out. Both are empty for a deactivated DID. */
  authentication: ResolvedKey[]
  assertionMethod: ResolvedKey[]
  deactivated: boolean
  /** the version of the log that was read, null for a method without a log */
  versionId: string | null
  versionTime: string | null
}

export type Unresolved =
  /** the DID, or what was brought for it, breaks a rule of its method */
  | { ok: false, kind: 'invalid', reason: string }
  /** well formed as far as it was read, but a method, key type or feature this code does not build */
  | { ok: false, kind: 'unsupported', reason: string }
  /** a did:webvh, and `log` is absent: the text at `logUrl` */
  | { ok: false, kind: 'needs-log', reason: string, logUrl: string }
  /** a short did:peer:4, and its long form is not in `longForms` */
  | { ok: false, kind: 'needs-long-form', reason: string }

export interface ResolveOptions {
  /** The verifier's clock: no entry of a log may lie in its future (5 minutes of tolerance). */
  now: Date
  /** The log of a did:webvh as it is served (JSON Lines). Ignored for a method without a log. */
  log?: string
  /** Long forms of did:peer:4 seen before. */
  longForms?: readonly string[]
  /** The WebCrypto handle; the platform's when absent. */
  subtle?: SubtleCrypto
}

const no = (kind: 'invalid' | 'unsupported', reason: string): Unresolved => ({ ok: false, kind, reason })

/**
 * Resolve a DID. Nothing in the DID, the log or the long forms makes this
 * throw; an unusable `now` is the caller's error and does (TypeError).
 */
export async function resolveDid (did: unknown, options: ResolveOptions): Promise<ResolvedDid | Unresolved> {
  // everything of the caller's is read once, before anything waits
  const { now, log, longForms, subtle } = options
  const nowMs = now instanceof Date ? Date.prototype.getTime.call(now) : NaN
  if (!Number.isFinite(nowMs)) throw new TypeError('resolveDid: now is not a Date with a finite time')
  const known = Array.isArray(longForms) ? (longForms as unknown[]).filter((x): x is string => typeof x === 'string') : []

  if (typeof did !== 'string' || !/^did:[a-z0-9]+:[^/?#\s]+$/.test(did)) return no('invalid', 'not a bare DID')
  if (did.startsWith('did:key:')) return ofOneKey(did, 'did:key', did.slice('did:key:'.length))
  if (did.startsWith('did:peer:0')) return ofOneKey(did, 'did:peer', did.slice('did:peer:0'.length))
  if (did.startsWith('did:peer:2')) return ofPeer(did, did, [did], readPeer2(did))
  if (did.startsWith('did:peer:4')) {
    const r = await readPeer4(did, known, subtle)
    return 'ref' in r ? ofPeer(did, r.ref, [r.ref, r.long], r) : ofPeer(did, did, [], r)
  }
  if (did.startsWith('did:webvh:')) return ofWebvh(did, log, nowMs, subtle)
  return no('unsupported', `${did.split(':', 2).join(':')} is not a method this code resolves`)
}

/** The key of `resolved` that a proof's `verificationMethod` names under `relationship`, or null. The two forms of a
 *  did:peer:4 name the same key. */
export function keyNamed (resolved: ResolvedDid, verificationMethod: unknown, relationship: Relationship): Uint8Array | null {
  if (typeof verificationMethod !== 'string') return null
  const at = verificationMethod.indexOf('#')
  if (at < 0 || !resolved.names.includes(verificationMethod.slice(0, at))) return null
  const fragment = verificationMethod.slice(at + 1)
  return resolved[relationship].find((k) => k.fragment === fragment)?.raw ?? null
}

/** did:key and did:peer:0: the one key is the DID, under every relationship, and its multikey is the fragment. */
function ofOneKey (did: string, method: 'did:key' | 'did:peer', mk: string): ResolvedDid | Unresolved {
  const k = readMultikey(mk)
  if (!k) return no('invalid', `the key of the ${method} is not a base58btc multikey`)
  if (k.kind !== 'ed') return no('unsupported', `the key of the ${method} is not an Ed25519 key`)
  const key = (): ResolvedKey[] => [{ id: `${did}#${mk}`, fragment: mk, raw: new Uint8Array(k.raw) }]
  return { ok: true, did, method, names: [did], authentication: key(), assertionMethod: key(), deactivated: false, versionId: null, versionTime: null }
}

function ofPeer (did: string, ref: string, names: string[], read: { doc: Peer2Doc } | PeerProblem): ResolvedDid | Unresolved {
  if (!('doc' in read)) return { ok: false, kind: read.kind, reason: read.reason }
  // the document with absolute ids, so that the one rule for a key of a document (`keysFor`) reads it
  const { doc } = read
  const absolute = {
    id: ref,
    verificationMethod: doc.verificationMethod.map((m) => ({ ...m, id: ref + m.id, controller: m.controller === did ? ref : m.controller })),
    authentication: doc.authentication.map((id) => ref + id),
    assertionMethod: doc.assertionMethod.map((id) => ref + id),
  }
  return { ok: true, did, method: 'did:peer', names, authentication: keysFor(absolute, 'authentication'), assertionMethod: keysFor(absolute, 'assertionMethod'), deactivated: false, versionId: null, versionTime: null }
}

async function ofWebvh (did: string, log: unknown, nowMs: number, subtle?: SubtleCrypto): Promise<ResolvedDid | Unresolved> {
  const problem = webvhSyntax(did)
  if (problem) return no(problem.kind, problem.reason)
  const where = locate(did)
  if ('error' in where) return no('invalid', where.error)
  if (log === undefined) return { ok: false, kind: 'needs-log', reason: 'a did:webvh resolves only with its log', logUrl: where.logUrl }
  const entries = typeof log === 'string' ? fromJsonl(log) : null
  if (entries === null) return no('invalid', 'the log is not JSON Lines, or a line names a member twice')
  const r = await verify(entries, { profile: webvh(where.rest), now: new Date(nowMs), did, ...(subtle !== undefined ? { subtle } : {}) })
  if (!r.ok) return no(r.kind, `entry ${r.at + 1}: ${r.reason}`)
  const { head } = r
  if (contradictsItself(head.doc)) return no('invalid', `entry ${head.versionNumber}: the document defines a verification method twice, differently`)
  const keys = (rel: Relationship): ResolvedKey[] => head.deactivated ? [] : keysFor(head.doc, rel)
  return { ok: true, did, method: 'did:webvh', names: [did], authentication: keys('authentication'), assertionMethod: keys('assertionMethod'), deactivated: head.deactivated, versionId: head.versionId, versionTime: head.versionTime }
}
