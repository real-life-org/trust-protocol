// login/issue — what a service writes for a login: the window of an
// attempt, the signed Request Object, and the outer link. Experimental.
//
// Each writer checks its result with the function the wallet side of this
// library reads it by (`checkRequestObject`, `readLink`), and throws
// instead of returning what that reader refuses: a service built on this
// module never hands out a request the wallet side of the same library
// turns down for its form.
//
// The Request Object is signed through a capability over raw bytes; the
// key stays with the service. Its `kid` and `client_id` come from the
// verified log of the service's own DID (`VerifiedService`), never from
// text. The module reads no clock (the time is an argument) and draws no
// randomness (nonce and state are arguments).

import { jwsSignWith, type SignBytes } from '../jws.js'
import {
  CLIENT_ID_PREFIX, ID_TOKEN_TYPE, REQUEST_LIFETIME_S, REQUEST_TYP, SERVICE_KEY_FRAGMENT, SIOP_AUD,
  checkRequestObject, namesMethod, readLink, type RequestClaims,
} from './profile.js'
import { serviceOf, type VerifiedService } from './service.js'
import { LOGIN_LIMITS } from './transport.js'

/** The window of one attempt: the request's `iat`, `nbf` and `exp`, and with them the life of its nonce. */
export interface AttemptWindow { readonly iat: number, readonly nbf: number, readonly exp: number }

/**
 * The one place the window of an attempt is made: from one moment, `iat`
 * and `nbf` its second, `exp` `REQUEST_LIFETIME_S` later (half-open, as
 * `checkWindow` reads it). A time that is not a non-negative safe integer
 * of milliseconds is the caller's error.
 */
export function windowFrom (nowMs: number): AttemptWindow {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new TypeError('windowFrom: the time is not a non-negative integer of milliseconds')
  const iat = Math.floor(nowMs / 1000)
  return Object.freeze({ iat, nbf: iat, exp: iat + REQUEST_LIFETIME_S })
}

/** What a service says in one Request Object beside what the profile fixes. */
export interface RequestOptions {
  /** the verified log of the service's own DID, as `verifyService` issued it: the DID, its origin and its key come from here */
  service: VerifiedService
  /** where the answer is posted: an https URL on the origin of the service's DID */
  redirectUri: string
  nonce: string
  /** names the attempt: 1 to 512 visible ASCII characters */
  state: string
  window: AttemptWindow
  /** the DID methods the service takes for a person's identifier, e.g. `['did:vh']`: at least one, each `did` or `did:<name>` */
  subjectSyntaxTypes: readonly string[]
  /** the name the service gives itself, at most 200 characters */
  clientName?: string
  /** signs with the key the head of the service's log names for `authentication`, `<DID>#key-1` */
  sign: SignBytes
  /** the WebCrypto handle the result is checked on; the platform's when absent */
  subtle?: SubtleCrypto
}

/** The claims of a request, in their fixed order. */
function claimsOf (clientId: string, redirectUri: unknown, nonce: unknown, state: unknown, supported: unknown[], clientName: unknown, iat: unknown, nbf: unknown, exp: unknown): Record<string, unknown> {
  return {
    iss: clientId,
    aud: SIOP_AUD,
    client_id: clientId,
    response_type: 'id_token',
    response_mode: 'direct_post',
    scope: 'openid',
    id_token_type: ID_TOKEN_TYPE,
    redirect_uri: redirectUri,
    nonce,
    state,
    client_metadata: { subject_syntax_types_supported: supported, ...(clientName !== undefined ? { client_name: clientName } : {}) },
    iat,
    nbf,
    exp,
  }
}

/**
 * Write and sign a Request Object. The header is `typ`
 * `oauth-authz-req+jwt` and `kid` `<DID>#key-1`; the claims are those of
 * the login profile, in a fixed order, with the options' values.
 *
 * The result is checked with `checkRequestObject` against the same
 * verified service, at the first second of its window; what that refuses
 * (a `state` or a name too long, a `redirect_uri` elsewhere, a window of
 * another form, a signature by another key than the head's, a service
 * whose head names no such key) ends in an Error with its reason, and
 * nothing is returned. So does a request longer than a wallet fetches
 * (`LOGIN_LIMITS.requestBytes`). Refused before the signer is asked: a
 * window that is not exactly one `windowFrom` makes (from a time it takes,
 * with its `nbf` and its `exp`), and a list of methods that is empty or
 * holds an entry that names none (`namesMethod`). The options are read once, before anything waits.
 */
export async function signRequestObject (options: RequestOptions): Promise<{ jwt: string, claims: Readonly<RequestClaims> }> {
  const who = 'signRequestObject'
  if (options === null || typeof options !== 'object') throw new TypeError(`${who}: the options are not an object`)
  const service = options.service, redirectUri = options.redirectUri, nonce = options.nonce, state = options.state
  const w = options.window, types = options.subjectSyntaxTypes, clientName = options.clientName, sign = options.sign, subtle = options.subtle
  const facts = serviceOf(service)
  if (w === null || typeof w !== 'object') throw new TypeError(`${who}: the window is not an object`)
  const iat = w.iat, nbf = w.nbf, exp = w.exp
  if (!Array.isArray(types)) throw new TypeError(`${who}: subjectSyntaxTypes is not a list`)
  const supported = [...types] as unknown[]
  if (typeof sign !== 'function') throw new TypeError(`${who}: sign is not a function`)
  const clientId = CLIENT_ID_PREFIX + facts.did
  // the claims as the data they are written as, taken once: what is measured and checked below is what is signed
  // (a value of the caller's that writes itself differently each time it is asked cannot say two things)
  let claims: Record<string, unknown>
  try { claims = JSON.parse(JSON.stringify(claimsOf(clientId, redirectUri, nonce, state, supported, clientName, iat, nbf, exp))) as Record<string, unknown> } catch { throw new TypeError(`${who}: the options are not JSON data`) }
  // What can be known before the signer is asked is refused before it is asked.
  // One window for an attempt, the one `windowFrom` makes: from a time it takes, with its `nbf` and its `exp`
  let made: AttemptWindow | null
  try { made = typeof iat === 'number' ? windowFrom(iat * 1000) : null } catch { made = null }
  if (made === null || made.iat !== iat || made.nbf !== nbf || made.exp !== exp) throw new Error(`${who}: not a request of this service: its window is not one windowFrom makes`)
  // a request a wallet can open names at least one method, and nothing that is none
  if (supported.length === 0) throw new Error(`${who}: not a request a wallet takes: it names no method for a person's identifier`)
  for (const entry of supported) if (!namesMethod(entry)) throw new Error(`${who}: not a request a wallet takes: ${JSON.stringify(entry)} is not the name of a DID method (did, or did:<name>)`)
  // nor is a request longer than a wallet fetches: its length is known before it is signed
  const header = { typ: REQUEST_TYP, kid: `${facts.did}#${SERVICE_KEY_FRAGMENT}` }
  const length = signedLength(header, claims)
  if (length === null || length > LOGIN_LIMITS.requestBytes) throw new Error(`${who}: not a request a wallet takes: longer than the ${LOGIN_LIMITS.requestBytes} bytes a wallet fetches`)
  const jwt = await jwsSignWith(header, claims, sign)
  const read = await checkRequestObject(jwt, { clientId, service, nowS: made.iat, ...(subtle !== undefined ? { subtle } : {}) })
  if (!read.ok) throw new Error(`${who}: the result is not a request the wallet takes: ${read.reason}`)
  // the length that was held before the signature is the length of what was signed
  if (jwt.length !== length) throw new Error(`${who}: the result is not the request that was measured: ${jwt.length} characters, not ${length}`)
  return { jwt, claims: read.claims }
}

/** The length of the compact JWS of a header and claims once signed (EdDSA), in characters, or null where they are no JSON. */
function signedLength (header: Record<string, unknown>, claims: Record<string, unknown>): number | null {
  try {
    const b64 = (text: string): number => Math.ceil(new TextEncoder().encode(text).length * 4 / 3)
    return b64(JSON.stringify({ alg: 'EdDSA', ...header })) + 1 + b64(JSON.stringify(claims)) + 1 + 86
  } catch { return null }
}

/**
 * How long the signed request of a service would be, in characters, for
 * the values a service fixes once (its DID, where the answer goes, its
 * name, the methods it takes) and a nonce, a state and a window of the
 * form `windowFrom` makes: the same length `signRequestObject` holds
 * against `LOGIN_LIMITS.requestBytes` before it asks the signer. For a
 * service to know, when it is made, that its requests will fit.
 */
export function requestLength (o: { did: string, redirectUri: string, nonce: string, state: string, window: AttemptWindow, subjectSyntaxTypes: readonly string[], clientName?: string }): number | null {
  const clientId = CLIENT_ID_PREFIX + o.did
  return signedLength({ typ: REQUEST_TYP, kid: `${o.did}#${SERVICE_KEY_FRAGMENT}` }, claimsOf(clientId, o.redirectUri, o.nonce, o.state, [...o.subjectSyntaxTypes], o.clientName, o.window.iat, o.window.nbf, o.window.exp))
}

/**
 * The outer link a service shows (as a QR code or a link): the wallet's
 * address, `#`, and `client_id` and `request_uri`. Checked with `readLink`:
 * the result reads back as a login link of that wallet with exactly this
 * `client_id` and this `request_uri`, else this throws (a `request_uri`
 * that is not on the origin of the service's DID, or not in the form the
 * URL parser writes; a `client_id` that names no did:webvh).
 */
export function loginLink (appLink: string, clientId: string, requestUri: string): string {
  const who = 'loginLink'
  if (typeof clientId !== 'string' || typeof requestUri !== 'string') throw new TypeError(`${who}: client_id and request_uri are text`)
  const link = `${appLink}#${new URLSearchParams({ client_id: clientId, request_uri: requestUri }).toString()}`
  const read = readLink(link, appLink)
  if (!read.ok) throw new Error(`${who}: the result is not a link the wallet takes: ${read.reason}`)
  if (read.clientId !== clientId || read.requestUri !== requestUri) throw new Error(`${who}: the result is not a link the wallet takes: it reads back as another client_id or request_uri`)
  return link
}

export { CLIENT_ID_PREFIX }
