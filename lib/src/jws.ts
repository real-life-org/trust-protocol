// jws — the compact JWS of the login (RFC 7515, section 7.1), EdDSA with
// Ed25519 only (RFC 8037). Experimental.
//
// Writing signs through a capability over raw bytes, never with a private
// key. Reading is strict and never throws: exactly three parts, each
// base64url without padding in its one canonical spelling, header and
// payload JSON objects with no member named twice, `alg` exactly `EdDSA`,
// no `crit` (this code understands no extension, RFC 7515 4.1.11), a
// 64-byte signature. What `jwsSignWith` returns, `jwsRead` takes; else it
// throws and returns nothing.
//
// The module reads no clock and draws no randomness.

import { b64uOf, fromB64u } from './core.js'
import { platformSubtle } from './crypto.js'
import { callerInput, isBytes } from './caller-input.js'
import { namesTwice } from './json-names.js'

const { read, bad } = callerInput()

/**
 * The longest compact JWS `jwsRead` takes, in characters: 256 KiB. The
 * largest body the login profile fetches or answers with is the service's
 * DID log, at most 256 KiB; a Request Object or an ID token is far smaller
 * (16 KiB each). Anything longer is refused before it is split or decoded.
 */
export const JWS_MAX_LENGTH = 256 * 1024
/** 64 bytes in base64url without padding. */
const SIGNATURE_CHARS = 86

/** A capability that answers the raw Ed25519 signature (64 bytes) over the bytes it is given. */
export type SignBytes = (bytes: Uint8Array) => Promise<Uint8Array>

export type JwsRead =
  | { ok: true, header: Record<string, unknown>, payload: Record<string, unknown>, signingInput: Uint8Array, signature: Uint8Array }
  | { ok: false, reason: string }

export type JwsCheck =
  | { ok: true, header: Record<string, unknown>, payload: Record<string, unknown> }
  | { ok: false, reason: string }

const te = new TextEncoder()
const B64U = /^[A-Za-z0-9_-]+$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const b64uText = (text: string): string => b64uOf(te.encode(text))

/** The bytes of one part, or null: base64url without padding, and the one
 *  spelling of its bytes (re-encoded it gives the same text). */
function partBytes (part: string): Uint8Array | null {
  if (!B64U.test(part)) return null
  let bytes: Uint8Array
  try { bytes = fromB64u(part) } catch { return null }
  return b64uOf(bytes) === part ? bytes : null
}

/**
 * The one rule for a header this module reads or writes, or why not: `alg`
 * exactly `EdDSA`; no `crit` (RFC 7515 4.1.11: an extension not understood
 * makes the JWS invalid, and this code understands none); no `b64` (RFC
 * 7797 asks for `crit` with it, so it cannot be honoured here, and ignoring
 * it would read a payload another reader takes unencoded); `kid` and `typ`,
 * where present, strings (RFC 7515 4.1.4, 4.1.9).
 */
function headerProblem (header: Record<string, unknown>): string | null {
  if (header.alg !== 'EdDSA') return 'alg is not EdDSA'
  if (Object.hasOwn(header, 'crit')) return 'crit names an extension this code does not understand'
  if (Object.hasOwn(header, 'b64')) return 'b64 is an extension this code does not understand'
  if (Object.hasOwn(header, 'kid') && typeof header.kid !== 'string') return 'kid is not a string'
  if (Object.hasOwn(header, 'typ') && typeof header.typ !== 'string') return 'typ is not a string'
  return null
}

/** A JSON object from the bytes of one part, or why not. */
function objectOf (bytes: Uint8Array, what: string): Record<string, unknown> | string {
  let text: string
  // fatal: no replacement of broken UTF-8; ignoreBOM: a byte order mark stays and JSON.parse refuses it
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return `the ${what} is not UTF-8` }
  let value: unknown
  try { value = JSON.parse(text) } catch { return `the ${what} is not JSON` }
  if (!isObj(value)) return `the ${what} is not a JSON object`
  if (namesTwice(text)) return `the ${what} names a member twice`
  return value
}

/**
 * Split a compact JWS and check its form, without the signature. Nothing in
 * the input makes this throw: every input ends in `ok` or a reason. The
 * result is this call's own: the header and payload are parsed anew, the
 * signing input and the signature are new arrays.
 */
export function jwsRead (compact: unknown): JwsRead {
  const no = (reason: string): JwsRead => ({ ok: false, reason })
  try {
    if (typeof compact !== 'string') return no('not a string')
    // before anything is split or decoded
    if (compact.length > JWS_MAX_LENGTH) return no(`longer than ${JWS_MAX_LENGTH} characters`)
    const parts = compact.split('.')
    if (parts.length !== 3) return no('not three parts')
    const [h, p, s] = parts as [string, string, string]
    const hb = partBytes(h), pb = partBytes(p), sb = partBytes(s)
    if (hb === null || pb === null || sb === null) return no('a part is not base64url without padding')
    const header = objectOf(hb, 'header')
    if (typeof header === 'string') return no(header)
    const payload = objectOf(pb, 'payload')
    if (typeof payload === 'string') return no(payload)
    const problem = headerProblem(header)
    if (problem) return no(problem)
    if (sb.length !== 64) return no('the signature is not 64 bytes')
    return { ok: true, header, payload, signingInput: te.encode(`${h}.${p}`), signature: sb }
  } catch {
    return no('cannot be read')
  }
}

/**
 * Raw Ed25519 verification (RFC 8032) on `subtle`, the WebCrypto handle a
 * holder resolved, or without one on the platform's. Never throws: a key
 * that is not 32 bytes, a signature that is not 64, anything that is not a
 * Uint8Array, a key WebCrypto refuses, or no WebCrypto at all is `false`.
 * The three inputs are copied before anything waits.
 */
export async function edVerify (publicKey: unknown, bytes: unknown, signature: unknown, subtle?: SubtleCrypto): Promise<boolean> {
  try {
    if (!isBytes(publicKey) || publicKey.length !== 32) return false
    if (!isBytes(signature) || signature.length !== 64) return false
    if (!isBytes(bytes)) return false
    const k = new Uint8Array(publicKey), m = new Uint8Array(bytes), sig = new Uint8Array(signature)
    const S = subtle ?? platformSubtle()
    const pub = await S.importKey('raw', k, { name: 'Ed25519' }, false, ['verify'])
    return await S.verify({ name: 'Ed25519' }, pub, sig, m) === true
  } catch {
    return false
  }
}

/** `jwsRead`, then the signature against a 32-byte Ed25519 public key, on `subtle` (see `edVerify`). Never throws. */
export async function jwsVerify (compact: unknown, publicKey: unknown, subtle?: SubtleCrypto): Promise<JwsCheck> {
  try {
    const r = jwsRead(compact)
    if (!r.ok) return r
    if (!isBytes(publicKey) || publicKey.length !== 32) return { ok: false, reason: 'the public key is not 32 bytes' }
    if (!await edVerify(publicKey, r.signingInput, r.signature, subtle)) return { ok: false, reason: 'the signature does not verify' }
    return { ok: true, header: r.header, payload: r.payload }
  } catch {
    return { ok: false, reason: 'cannot be verified' }
  }
}

/**
 * Sign a compact JWS: `b64u(JSON(header)).b64u(JSON(payload)).b64u(sig)`.
 * `alg` is set here, as the header's first member; an `alg` in `header`
 * that says anything else, a `crit`, or a header or payload that is not a
 * JSON object is the caller's error. The JSON texts are `JSON.stringify`
 * of the input, members in the order given. Header, payload and `sign` are
 * read once, before anything waits. A `sign` that fails, or answers
 * anything but 64 bytes, ends in an Error (with the failure as its cause);
 * so does a result `jwsRead` would refuse (longer than JWS_MAX_LENGTH, or a
 * member named twice by a `toJSON` of the caller's).
 */
export async function jwsSignWith (header: Record<string, unknown>, payload: Record<string, unknown>, sign: SignBytes): Promise<string> {
  const who = 'jwsSignWith'
  const o = read(who, () => {
    if (!isObj(header)) bad(who, 'the header is not an object')
    if (!isObj(payload)) bad(who, 'the payload is not an object')
    if (typeof sign !== 'function') bad(who, 'sign is not a function')
    const givenText = JSON.stringify({ alg: 'EdDSA', ...header })
    const payloadText = JSON.stringify(payload)
    // the texts decide, not the caller's objects: what they say is checked on them
    const h: unknown = typeof givenText === 'string' ? JSON.parse(givenText) : undefined
    const p: unknown = typeof payloadText === 'string' ? JSON.parse(payloadText) : undefined
    if (!isObj(h)) bad(who, 'the header is not a JSON object')
    if (!isObj(p)) bad(who, 'the payload is not a JSON object')
    const problem = headerProblem(h as Record<string, unknown>)
    if (problem) bad(who, `the header: ${problem}`)
    // `alg` first, whatever the other members are called: JSON.stringify puts integer-like names before it, and a toJSON of the caller's may order as it likes
    const { alg: _alg, ...others } = h as Record<string, unknown>
    const othersText = JSON.stringify(others)
    const headerText = othersText === '{}' ? '{"alg":"EdDSA"}' : `{"alg":"EdDSA",${othersText.slice(1)}`
    const input = `${b64uText(headerText)}.${b64uText(payloadText)}`
    // before the signer is asked: a result the reader would refuse for its length is not signed
    if (input.length + 1 + SIGNATURE_CHARS > JWS_MAX_LENGTH) bad(who, `the result would be longer than ${JWS_MAX_LENGTH} characters`)
    return Object.freeze({ input, sign })
  })
  const signBytes = o.sign
  let sig: unknown
  try { sig = await signBytes(te.encode(o.input)) } catch (e) {
    throw new Error(`${who}: the signer failed`, { cause: e })
  }
  if (!isBytes(sig) || sig.length !== 64) throw new Error(`${who}: the signer must answer a 64-byte Ed25519 signature`)
  const compact = `${o.input}.${b64uOf(new Uint8Array(sig))}`
  const back = jwsRead(compact)
  if (!back.ok) throw new Error(`${who}: the result does not read as a JWS: ${back.reason}`)
  return compact
}
