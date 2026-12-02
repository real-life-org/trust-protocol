// login/token — the ID token of a login as a service reads it.
// Experimental.
//
// `checkIdToken` checks a token against the verified head of the person's
// DID log that came with it: its form, the key, the signature, and every
// claim but the time. It holds no state and reads no clock: whether the
// token is inside its window, and whether its nonce is open, is decided in
// the one step that admits a login, with the time of that step
// (`tokenWindowHolds`). It never throws for what a token or a log says.
//
// The rules are those the wallet side of this library writes by
// (login/holder.ts): `typ` `JWT`; `kid` exactly
// `<DID>?versionId=<head>#key-1`; the head's document names exactly one key
// a login can use, `<DID>#key-1` (`loginKeys`); `iss` and `sub` the DID;
// `aud` the service's whole `client_id`; the nonce of the attempt; `exp`
// exactly `TOKEN_LIFETIME_S` after `iat`; and the claims canonical JSON
// (JCS) of at most 32 levels, so that what is handed on can be kept and
// copied.
//
// `readProfileClaims` takes the name and the picture out of a checked
// token, each only where the one rule of login/given.ts takes it.

import { jcs } from '../core.js'
import type { Json } from '../core.js'
import { MAX_DEPTH, deeperThan, loginKeys, type Version } from '../did-log/log.js'
import { jwsRead, jwsVerify } from '../jws.js'
import { freezeDeep } from '../util-freeze.js'
import { givenOf, own, type LoginProfile } from './given.js'
import { CLOCK_SKEW_S, ID_TOKEN_TYP, SERVICE_KEY_FRAGMENT, TOKEN_LIFETIME_S } from './profile.js'

export type TokenCheck =
  /** everything but the time holds: the token's window in whole seconds, and its claims (this call's own, deeply frozen) */
  | { ok: true, iat: number, exp: number, claims: Readonly<Record<string, unknown>> }
  | { ok: false, reason: string }

/** What a token is checked against. */
export interface TokenExpectation {
  /** the person's DID, as `verify` of did-log returned it for the log that came with the token */
  did: string
  /** the head of that verified log */
  head: Version
  /** the service's whole `client_id` */
  audience: string
  /** the nonce of the attempt this answer is for, as the service issued it */
  nonce: string
  /** the WebCrypto handle the signature is checked on; the platform's when absent */
  subtle?: SubtleCrypto
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Check an ID token against the verified head of the log it came with.
 * That `did` and `head` are what `verify` of did-log returned for that log
 * is the caller's to hold: a version cannot be told from an object built to
 * look like one, and this function does not try. Caller's errors (a
 * TypeError, before anything waits): a `did`, an `audience` or a `nonce`
 * that is not text or is empty, a `head` without a `versionId`, a document
 * and `deactivated`. Nothing in `token` makes this throw.
 */
export async function checkIdToken (token: unknown, expected: TokenExpectation): Promise<TokenCheck> {
  const who = 'checkIdToken'
  if (!isObj(expected)) throw new TypeError(`${who}: the expectation is not an object`)
  const did: unknown = expected.did, head: unknown = expected.head, audience: unknown = expected.audience, nonce: unknown = expected.nonce, subtle = expected.subtle
  for (const [name, v] of [['did', did], ['audience', audience], ['nonce', nonce]] as const) if (typeof v !== 'string' || v === '') throw new TypeError(`${who}: ${name} is not text`)
  if (!isObj(head)) throw new TypeError(`${who}: head is not a version of a log`)
  // each part read once: what is checked is what decides
  const versionId: unknown = head.versionId, doc: unknown = head.doc, deactivated: unknown = head.deactivated
  if (typeof versionId !== 'string' || !isObj(doc) || typeof deactivated !== 'boolean') throw new TypeError(`${who}: head is not a version of a log`)
  const no = (reason: string): TokenCheck => ({ ok: false, reason })
  try {
    const read = jwsRead(token)
    if (!read.ok) return no(read.reason)
    if (read.header.typ !== ID_TOKEN_TYP) return no(`typ is not ${ID_TOKEN_TYP}`)
    if (deactivated) return no('the DID is deactivated')
    // the one key a login can use at this head, under the fixed fragment: the rule the wallet side writes by
    const usable = loginKeys(doc)
    const key = usable.length === 1 && usable[0]!.id === `${did as string}#${SERVICE_KEY_FRAGMENT}` ? usable[0]! : null
    if (key === null) return no(`the head does not name exactly one key for the login, #${SERVICE_KEY_FRAGMENT}`)
    if (read.header.kid !== `${did as string}?versionId=${versionId}#${SERVICE_KEY_FRAGMENT}`) return no('kid is not the key of the DID under the head of its log')
    const checked = await jwsVerify(token, key.raw, subtle)
    if (!checked.ok) return no(checked.reason)
    const c = checked.payload
    if (c.iss !== did || c.sub !== did) return no('iss and sub are not the DID')
    if (c.aud !== audience) return no('another audience')
    if (c.nonce !== nonce) return no('another nonce')
    const iat: unknown = c.iat, exp: unknown = c.exp
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return no('iat or exp is not a whole number of seconds')
    if ((exp as number) !== (iat as number) + TOKEN_LIFETIME_S) return no(`exp is not ${TOKEN_LIFETIME_S} s after iat`)
    // The claims are handed on, kept in rows and copied, inside other values and by code that walks them: so they
    // are taken only within the depth an entry of a log may have (asked without recursion), and only as canonical
    // JSON (a lone surrogate, for one, is JSON text and has no canonical form).
    if (deeperThan(c, MAX_DEPTH)) return no(`a claim is nested deeper than ${MAX_DEPTH} levels`)
    try { jcs(c as Json) } catch { return no('a claim is not canonical JSON') }
    return { ok: true, iat: iat as number, exp: exp as number, claims: freezeDeep(c) as Readonly<Record<string, unknown>> }
  } catch {
    return no('cannot be checked')
  }
}

/**
 * The one rule for the window of a token at a service: at `nowMs`, `iat`
 * lies at most `CLOCK_SKEW_S` ahead and `exp` has not come (half-open, like
 * the window of a request). Asked in the step that admits a login, with
 * the time of that step. Never throws.
 */
export function tokenWindowHolds (t: { iat: number, exp: number }, nowMs: number): boolean {
  try {
    if (t === null || typeof t !== 'object') return false
    const iat: unknown = t.iat, exp: unknown = t.exp
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || !Number.isSafeInteger(nowMs)) return false
    const s = Math.floor(nowMs / 1000)
    return (iat as number) <= s + CLOCK_SKEW_S && s < (exp as number)
  } catch {
    return false
  }
}

/**
 * The name and the picture of a checked token's claims, each only where
 * the one rule of login/given.ts takes it; what does not fit is left out
 * and the login stands. Never throws; the result is frozen.
 */
export function readProfileClaims (claims: unknown): LoginProfile {
  return givenOf(own(claims, 'name'), own(claims, 'picture'))
}
