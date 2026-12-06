// login/profile — the fixed values of the login profile and the reading of
// what a service hands the wallet: the outer link (QR code or app link) and
// the signed Request Object. Experimental.
//
// The profile is SIOPv2 (draft 13) with named rules taken from OpenID4VP 1.0
// and RFC 9101; the port-experimente test bench (src/lab/anmeldung-log,
// NOTES.md) has the table of where each rule comes from.
//
// - `readLink`: the link is exactly the wallet's address, `#`, and a
//   fragment with exactly `client_id` and `request_uri`, each once and not
//   empty, read once as application/x-www-form-urlencoded; the service DID a
//   did:webvh that `locate` takes; `request_uri` an https URL without
//   credentials on exactly the DID's origin. Nothing is fetched.
// - `checkRequestObject`: the Request Object against a `VerifiedService`.
//   The DID, its origin and its keys come from `serviceOf`, never from the
//   caller. Form and header rule are those of `jwsRead`; `typ` is
//   `oauth-authz-req+jwt`, `kid` the id of the one key the service's head
//   names, `<DID>#key-1`. Then the claims, rule by rule, the window last but one and the
//   origin of `redirect_uri` last (the order of the test bench's wallet).
// - `checkWindow` and `windowHolds`: the one rule for the window of an
//   attempt, half-open, `exp` excluded.
// - `subjectSupported`: whether the service takes the wallet's DID method.
// - `onOrigin`: the one rule for "an https URL without credentials on
//   exactly this origin", used for `request_uri` and `redirect_uri`.
//
// Nothing here holds state, reads a clock (the time is always an argument)
// or draws randomness. Whatever reads input from outside never throws: every
// input ends in a value. A TypeError is the caller's error: an `appLink`
// with a query or fragment, a service this library instance did not issue,
// a time that is not a safe integer.

import { jwsRead, jwsVerify } from '../jws.js'
import { rawOfMultikey, deeperThan, MAX_DEPTH } from '../did-log/log.js'
import { freezeDeep } from '../util-freeze.js'
import { locate, serviceOf, type Location, type ServiceFacts, type VerifiedService } from './service.js'

/** OpenID4VP 1.0, Client Identifier Prefixes. */
export const CLIENT_ID_PREFIX = 'decentralized_identifier:'
/** SIOPv2, `aud` of a Request Object, static discovery. */
export const SIOP_AUD = 'https://self-issued.me/v2'
/** RFC 9101 9.4.1; OpenID4VP 1.0: Wallets MUST NOT process Request Objects with another `typ`. */
export const REQUEST_TYP = 'oauth-authz-req+jwt'
/** RFC 9101 4: the media type a Request Object is served as. */
export const REQUEST_MEDIA_TYPE = 'application/oauth-authz-req+jwt'
/** SIOPv2, `id_token_type`. */
export const ID_TOKEN_TYPE = 'subject_signed_id_token'
/** Profile rule: the form field of the answer that carries the person's DID log, as JSON Lines (did.jsonl). */
export const DID_LOG_FIELD = 'did_log'
/** Login profile, section 4: the `typ` of an ID token. */
export const ID_TOKEN_TYP = 'JWT'
/** Login profile, section 4: an ID token holds for exactly this long after its `iat`, in seconds. */
export const TOKEN_LIFETIME_S = 300
/** Profile rules for the Request Object's time window, in seconds. */
export const REQUEST_LIFETIME_S = 300
export const CLOCK_SKEW_S = 60
/** Profile rule: a service signs its requests with the one `authentication` key of its DID document, `<DID>#key-1`. */
export const SERVICE_KEY_FRAGMENT = 'key-1'
/** RFC 6749 A.5: `state` is 1*VSCHAR (visible ASCII). Profile rule: at most this many characters. It names the
 *  attempt to the service and, in the wallet, the attempt in the act journal. */
export const STATE_MAX = 512
const STATE = /^[\x20-\x7e]+$/
/** Profile rule: the longest `client_metadata.client_name`, in UTF-16 code units. */
export const CLIENT_NAME_MAX = 200

/** The claims of the Request Object this profile reads. */
export interface RequestClaims {
  iss?: string
  aud: string
  client_id: string
  response_type: 'id_token'
  response_mode: 'direct_post'
  scope: 'openid'
  id_token_type: string
  redirect_uri: string
  nonce: string
  state: string
  client_metadata: { subject_syntax_types_supported: string[], client_name?: string }
  iat: number
  nbf?: number
  exp: number
  [k: string]: unknown
}

/**
 * Is `uri` an https URL on exactly `origin` (scheme, host and port, as
 * `locate` writes an origin), written as that origin? Anything else is
 * not. Never throws.
 */
export function onOrigin (origin: unknown, uri: unknown): boolean {
  return typeof placed(origin, uri) === 'object'
}

/**
 * The one rule behind `onOrigin`: the text itself where it is a URL on
 * `origin`, or why not. Decided on the text alone, by no URL parser: it is
 * visible ASCII without a backslash, begins with the origin character for
 * character, and then ends or goes on with `/`, `?` or `#`. What a parser
 * would mend into such a URL (capitals in scheme or host, `https:host`, a
 * tab, a blank in front, a backslash, a default port, a host in other
 * letters that maps to this one) is elsewhere: parsers do not mend alike,
 * and where the wallet sends its answer must not depend on the engine.
 */
const ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?$/
function placed (origin: unknown, uri: unknown): { href: string } | 'not a URL' | 'elsewhere' {
  // an origin as `locate` writes one, and nothing else: https, a host name in lower case, a port in decimal that is not 443
  if (typeof origin !== 'string' || !ORIGIN.test(origin) || origin.endsWith(':443') || Number(/:([0-9]+)$/.exec(origin)?.[1] ?? 1) > 65535) return 'not a URL'
  if (typeof uri !== 'string' || !/^[\x21-\x7e]+$/.test(uri) || uri.includes('\\')) return 'not a URL'
  if (!/^https:\/\/[^/?#]/.test(uri)) return uri.startsWith('http://') ? 'elsewhere' : 'not a URL'
  if (!uri.startsWith(origin)) return 'elsewhere'
  const next = uri.charAt(origin.length)
  return next === '' || next === '/' || next === '?' || next === '#' ? { href: uri } : 'elsewhere'
}

/**
 * The one reading of `name=value` pairs as application/x-www-form-urlencoded
 * in this profile, for the fragment of the outer link and for the body of
 * the wallet's POST alike: the text is split at `&`, each part at its first
 * `=`, and name and value are decoded once (`+` is a blank, `%2B` a plus).
 * A percent sign that begins no sequence, or bytes that are no UTF-8, make
 * the text no form: null. (The platform's own form reader mends both, and
 * not every engine mends them alike: what a link or an answer says must not
 * depend on the engine that reads it.) An empty part is given as it is
 * (`['', '']`); what it means is the caller's rule. Never throws.
 */
export function formPairs (text: unknown): Array<[name: string, value: string]> | null {
  if (typeof text !== 'string') return null
  const out: Array<[string, string]> = []
  for (const part of text.split('&')) {
    const cut = part.indexOf('=')
    try {
      out.push([decodeURIComponent((cut === -1 ? part : part.slice(0, cut)).replaceAll('+', ' ')), decodeURIComponent((cut === -1 ? '' : part.slice(cut + 1)).replaceAll('+', ' '))])
    } catch { return null }
  }
  return out
}

export type LinkRead =
  | { ok: true, clientId: string, did: string, requestUri: string, location: Location }
  | { ok: false, reason: string }

/**
 * Read the outer link. `appLink` is the wallet's address without query and
 * fragment (the library does not fix it); one with `#` or `?` is the
 * caller's error and throws a TypeError. Nothing in `link` makes this throw.
 * The result's `requestUri` is the text of the link, the one that was
 * checked; the result is frozen.
 */
export function readLink (link: unknown, appLink: string): LinkRead {
  if (typeof appLink !== 'string' || appLink === '' || appLink.includes('#') || appLink.includes('?')) {
    throw new TypeError('readLink: appLink is not the wallet\'s address without query and fragment')
  }
  const no = (reason: string): LinkRead => ({ ok: false, reason })
  try {
    if (typeof link !== 'string' || !link.startsWith(appLink + '#')) return no('not a login link')
    const fragment = link.slice(appLink.length + 1)
    // one reading as application/x-www-form-urlencoded, by the profile's own reader (`formPairs`)
    const pairs = fragment === '' ? [] : formPairs(fragment)
    if (pairs === null) return no('the fragment is not form-encoded')
    const names = pairs.map(([n]) => n)
    const all = (name: string): string[] => pairs.filter(([n]) => n === name).map(([, v]) => v)
    if (names.includes('request')) return no('a request by value is not accepted')
    if (fragment.split('&').includes('') && fragment !== '') return no('an empty parameter')
    if (names.some((n) => n !== 'client_id' && n !== 'request_uri')) return no('a parameter other than client_id and request_uri')
    const requestUri = all('request_uri')[0], clientId = all('client_id')[0]
    if (!requestUri) return no('no request_uri: an unsigned request is not accepted')
    if (!clientId) return no('no client_id')
    if (all('client_id').length !== 1 || all('request_uri').length !== 1) return no('a parameter is given twice')
    if (!clientId.startsWith(CLIENT_ID_PREFIX)) return no('client_id has no decentralized_identifier prefix')
    const did = clientId.slice(CLIENT_ID_PREFIX.length)
    if (!did.startsWith('did:webvh:')) return no('the service DID is not a did:webvh')
    const where = locate(did)
    if ('error' in where) return no(where.error)
    const at = placed(where.origin, requestUri)
    if (at === 'not a URL') return no('request_uri is not a URL')
    if (at === 'elsewhere') return no('request_uri is not on the origin of the service DID')
    return Object.freeze({ ok: true as const, clientId, did, requestUri: at.href, location: Object.freeze({ ...where }) })
  } catch {
    return no('not a login link')
  }
}

/**
 * The key a service signs its requests with, by the profile's rule: the
 * document of the head has exactly one entry for `authentication`, counted
 * as written (an entry a login cannot use counts too), it is a key a login
 * can use, and its id is `<DID>#key-1`. Null where the head names no such
 * key (a deactivated service has none). The wallet checks a request against
 * it, and a service holds its own head to it before it signs.
 */
export function requestKeyOf (facts: ServiceFacts): { readonly id: string, readonly multikey: string } | null {
  return facts.authenticationEntries === 1 && facts.keys.length === 1 && facts.keys[0]!.id === `${facts.did}#${SERVICE_KEY_FRAGMENT}` ? facts.keys[0]! : null
}

export type RequestCheck =
  | { ok: true, claims: Readonly<RequestClaims> }
  | { ok: false, reason: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Check a Request Object against a verified service at `nowS` (whole
 * seconds). Every parameter the wallet acts on comes from the signed
 * claims; `clientId` (from the outer link) is only compared (RFC 9101 6.3),
 * and must be that of the service. Caller's errors, before anything else:
 * `nowS` not a safe integer, and a `service` this library instance did not
 * issue (`serviceOf`), both a TypeError. Nothing in `jwt` or `clientId`
 * makes this throw. "Not supported" is not decided here
 * (`subjectSupported`). The claims are this call's own, deeply frozen.
 * `subtle` is the WebCrypto handle the signature is checked on (a holder
 * passes the one it resolved); without one the platform's is used.
 */
export async function checkRequestObject (jwt: unknown, o: { clientId: string, service: VerifiedService, nowS: number, subtle?: SubtleCrypto }): Promise<RequestCheck> {
  if (!isObj(o)) throw new TypeError('checkRequestObject: the options are not an object')
  const nowS: unknown = o.nowS, handle: unknown = o.service, clientId: unknown = o.clientId, subtle = o.subtle
  if (!Number.isSafeInteger(nowS)) throw new TypeError('checkRequestObject: nowS is not a safe integer')
  const facts = serviceOf(handle)
  const no = (reason: string): RequestCheck => ({ ok: false, reason })
  try {
    const read = jwsRead(jwt)
    if (!read.ok) return no(read.reason)
    if (read.header.typ !== REQUEST_TYP) return no(`typ is not ${REQUEST_TYP}`)
    // OpenID4VP 1.0: the key is identified by `kid` in the DID document, and `kid` is the id of `requestKeyOf`.
    const key = requestKeyOf(facts)
    if (key === null) return no(`the service DID does not name exactly one authentication key, #${SERVICE_KEY_FRAGMENT}, at its current head`)
    if (read.header.kid !== key.id) return no('kid is not the key of the service DID at its current head')
    const checked = await jwsVerify(jwt, rawOfMultikey(key.multikey), subtle)
    if (!checked.ok) return no(checked.reason)
    const c = checked.payload
    const has = (k: string): boolean => Object.hasOwn(c, k)
    // The claims are handed on and walked by other code (frozen here, shown, kept with the decision): so they are
    // taken only within the depth an ID token's claims may have, asked without recursion. Without the bound,
    // whether a deeply nested request is taken would depend on how deep the engine's stack is.
    if (deeperThan(c, MAX_DEPTH)) return no(`a claim is nested deeper than ${MAX_DEPTH} levels`)
    if (c.client_id !== clientId) return no('client_id outside and inside differ')
    if (c.client_id !== CLIENT_ID_PREFIX + facts.did) return no('client_id is not that of the verified service')
    // every claim handed on as typed (`RequestClaims`) is checked for its type here; `iss` is written by the service and otherwise ignored
    if (has('iss') && typeof c.iss !== 'string') return no('iss is not text')
    if (c.aud !== SIOP_AUD) return no(`aud is not ${SIOP_AUD}`)
    if (has('request') || has('request_uri')) return no('a Request Object must not hold request or request_uri')
    if (has('response_uri')) return no('response_uri is not part of this profile (redirect_uri with direct_post)')
    if (c.response_type !== 'id_token') return no('response_type is not id_token')
    if (c.response_mode !== 'direct_post') return no('response_mode is not direct_post')
    if (c.scope !== 'openid') return no('scope is not openid')
    if (typeof c.id_token_type !== 'string' || !c.id_token_type.split(' ').includes(ID_TOKEN_TYPE)) return no(`id_token_type does not ask for ${ID_TOKEN_TYPE}`)
    for (const k of ['redirect_uri', 'nonce', 'state'] as const) if (typeof c[k] !== 'string' || c[k] === '') return no(`${k} is missing`)
    if (!STATE.test(c.state as string) || (c.state as string).length > STATE_MAX) return no(`state is not 1 to ${STATE_MAX} visible ASCII characters`)
    const md = c.client_metadata
    if (!isObj(md) || !Array.isArray(md.subject_syntax_types_supported) || !md.subject_syntax_types_supported.every((x) => typeof x === 'string')) return no('client_metadata.subject_syntax_types_supported is missing')
    if (Object.hasOwn(md, 'client_name') && typeof md.client_name !== 'string') return no('client_metadata.client_name is not text')
    if (typeof md.client_name === 'string' && md.client_name.length > CLIENT_NAME_MAX) return no(`client_metadata.client_name is longer than ${CLIENT_NAME_MAX} characters`)
    // the window, its form included, is one rule (`checkWindow`)
    const late = checkWindow(c as unknown as RequestClaims, nowS as number)
    if (late) return no(late)
    const back = placed(facts.origin, c.redirect_uri)
    if (back === 'not a URL') return no('redirect_uri is not a URL')
    if (back === 'elsewhere') return no('redirect_uri is not on the HTTPS origin of the service DID')
    return { ok: true, claims: freezeDeep(c) as Readonly<RequestClaims> }
  } catch {
    return no('cannot be checked')
  }
}

/**
 * The one rule for the window of a login attempt: why it does not hold at
 * `nowS` (whole seconds), or null. The window is half-open, `iat` (with
 * skew) up to but excluding `exp`: RFC 7519 4.1.4, "the expiration time on or
 * after which the JWT MUST NOT be accepted for processing ... the current
 * date/time MUST be before the expiration date/time". The form of the window
 * is part of the rule: `exp` later than `iat`, and at most
 * `REQUEST_LIFETIME_S` after it. `checkRequestObject` decides with this
 * function and nothing beside it. Never throws: a window whose `iat` or
 * `exp` is not an integer, an `nbf` that is there and not an integer, or a
 * time that is not a safe integer never holds.
 */
export function checkWindow (c: Pick<RequestClaims, 'iat' | 'exp' | 'nbf'>, nowS: number): string | null {
  try {
    if (!isObj(c)) return 'not a window'
    const iat: unknown = c.iat, exp: unknown = c.exp, nbf: unknown = c.nbf
    if (!Number.isInteger(iat) || !Number.isInteger(exp)) return 'iat or exp is missing'
    if ((exp as number) <= (iat as number)) return 'exp is not later than iat'
    if (nbf !== undefined && !Number.isInteger(nbf)) return 'nbf is not a number'
    if ((exp as number) - (iat as number) > REQUEST_LIFETIME_S) return 'valid for longer than this profile allows'
    if (!Number.isSafeInteger(nowS)) return 'the time is not a whole number of seconds'
    if ((iat as number) > nowS + CLOCK_SKEW_S || (nbf !== undefined && (nbf as number) > nowS + CLOCK_SKEW_S)) return 'not yet valid'
    if (nowS >= (exp as number)) return 'expired'
    return null
  } catch {
    return 'not a window'
  }
}

/** Does the window hold at `nowMs` (milliseconds): `checkWindow` at the whole second. Never throws. */
export const windowHolds = (w: Pick<RequestClaims, 'iat' | 'exp' | 'nbf'>, nowMs: number): boolean =>
  typeof nowMs === 'number' && checkWindow(w, Math.floor(nowMs / 1000)) === null

/**
 * SIOPv2, subject_syntax_types_supported: is `entry` a value that names
 * what a service takes for a person's identifier: `did` (any method), or
 * `did:` with a method's name in lower case and nothing after it. The
 * values `subjectSupported` can match, and no other.
 */
export const namesMethod = (entry: unknown): entry is string => typeof entry === 'string' && (entry === 'did' || /^did:[a-z0-9]+$/.test(entry))

/**
 * SIOPv2, subject_syntax_types_supported: does the service take the
 * wallet's DID method? Yes when the list holds `did`, or `did:` with the
 * method's name, without a further `:` part (`did:vh` for `did:vh`,
 * `did:scid` for `did:scid:vh:1`, `did:webvh` for `did:webvh`). Never
 * throws: claims without such a list, or a method that is not `did:<name>`
 * with a lower-case name, give false.
 */
export function subjectSupported (claims: unknown, method: unknown): boolean {
  try {
    if (typeof method !== 'string' || !/^did:[a-z0-9]+(:|$)/.test(method)) return false
    const syntax = method.split(':').slice(0, 2).join(':')
    if (!isObj(claims)) return false
    const md: unknown = claims.client_metadata
    if (!isObj(md)) return false
    const list: unknown = md.subject_syntax_types_supported
    if (!Array.isArray(list)) return false
    const own = [...list]
    return own.every((x) => typeof x === 'string') && (own.includes('did') || own.includes(syntax))
  } catch {
    return false
  }
}
