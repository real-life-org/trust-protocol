// login/keys — the keys of the person's login identifier toward one service.
// Internal: `seedKeys` (keys-seed.ts) derives through it; no entry point
// exports it, because `keyFromSecret` takes the raw secret.
//
// DEVIATION D8, EXPERIMENTAL: the derivation lies outside the label registry
// of Identity §6.1. In the library the secret is
//   HKDF-SHA-256(root, salt empty, info = LOGIN_LOG_PREFIX, 32)
// (keys-seed.ts); one key is
//   HKDF-SHA-256(secret, salt empty, info = keyContext, 32)
// as an Ed25519 seed (RFC 8032), with keyContext from login/service.ts. The
// test bench's vector (port-experimente, src/lab/anmeldung-log/vector.json)
// takes the secret as an input; `keyFromSecret` reproduces it.

import { edFromSeed, hkdf } from '../crypto.js'
import { keyContext, serviceOf } from './service.js'

/** The two roles of a key of the login identifier: an update key of its log, or the key the login signs with. */
export type LoginKeyRole = 'update' | 'auth'

/** A key of the login identifier as the provider hands it out: the public key and a signing capability over raw bytes. */
export interface LoginLogKey {
  readonly publicKey: Uint8Array
  readonly sign: (bytes: Uint8Array) => Promise<Uint8Array>
}

/** did:<method-name>, optionally followed by `:`-separated segments of letters, digits, `.`, `_`, `-` (no `%`, no `/`, `?`, `#`, no template). */
const SUBJECT_METHOD = /^did:[a-z0-9]+(?::[A-Za-z0-9._-]+)*$/

/**
 * The derivation context of one request to `loginLogKey`, checked
 * synchronously; the caller's error throws (a TypeError or a RangeError):
 * a `service` this library instance did not issue (`serviceOf`), a
 * deactivated service, a `subjectMethod` that is not `did:<name>` or
 * `did:<name>:...` without `{`, a `role` other than `update` or `auth`, an
 * `index` that is not a safe integer from 0.
 */
export function loginKeyContext (service: unknown, subjectMethod: unknown, role: unknown, index: unknown): string {
  const who = 'loginLogKey'
  const facts = serviceOf(service)
  if (facts.deactivated) throw new RangeError(`${who}: the service is deactivated: no key is derived for it`)
  if (typeof subjectMethod !== 'string') throw new TypeError(`${who}: subjectMethod is not a string`)
  if (!SUBJECT_METHOD.test(subjectMethod)) throw new RangeError(`${who}: subjectMethod is not did:<name> or did:<name>:...`)
  if (typeof role !== 'string') throw new TypeError(`${who}: role is not a string`)
  if (role !== 'update' && role !== 'auth') throw new RangeError(`${who}: role is not update or auth`)
  if (typeof index !== 'number') throw new TypeError(`${who}: index is not a number`)
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError(`${who}: index is not a safe integer from 0`)
  return keyContext({ method: facts.method, scid: facts.scid, subjectMethod }, role, index)
}

/**
 * The key of one derivation context under a secret: HKDF-SHA-256(secret,
 * salt empty, info = context, 32) as an Ed25519 seed. The private key stays
 * in the returned closure. For `seedKeys` and the vector test only.
 */
export async function keyFromSecret (secret: Uint8Array, context: string, subtle: SubtleCrypto): Promise<{ publicKey: Uint8Array, sign: (bytes: Uint8Array) => Promise<Uint8Array> }> {
  const { priv, pubRaw } = await edFromSeed(await hkdf(secret, context, 32, subtle), subtle)
  const sign = async (bytes: Uint8Array): Promise<Uint8Array> => new Uint8Array(await subtle.sign({ name: 'Ed25519' }, priv, new Uint8Array(bytes)))
  return { publicKey: pubRaw, sign }
}
