// login/http — what the login profile asks of a service's HTTP answers, as
// data and one pure function. Experimental. The library runs no server; the
// service's HTTP part sets these headers and keeps these limits, and a test
// there holds them.
//
// A wallet in a browser or a WebView reads three answers of a service
// across origins (login profile, section 9):
//   the DID log         public: readable from every origin
//   the Request Object  whoever can read it knows its random address and
//                       so the link: readable from every origin, not stored
//   the answer to the   carries the one-time code of the way back: readable
//   POST                only from the origins of the wallets the service
//                       supports, never from every origin, and not stored
// All three requests are simple requests (a GET with an Accept header; a
// POST of a form without credentials): there is no preflight to answer.

/** The three answers of a service a wallet reads. */
export type LoginResponseKind = 'log' | 'request' | 'answer'

/** Limits of the service's side of one exchange (login profile, section 7 and 12). */
export const LOGIN_SERVICE_LIMITS: Readonly<{ answerBytes: number, readTimeoutMs: number }> =
  Object.freeze({
    /** the longest body of a POST the service takes, in bytes of the form as sent; a longer one is refused before it is read to its end */
    answerBytes: 256 * 1024,
    /** how long the service reads the body of a POST */
    readTimeoutMs: 5000,
  })

/**
 * The headers of one answer that concern who may read it and whether it is
 * kept: `Access-Control-Allow-Origin`, `Vary` and `Cache-Control`.
 * `requestOrigin` is the `Origin` header of the request (absent for a
 * request that is not cross-origin); `walletOrigins` are the origins of
 * the wallets the service supports, each exactly as that wallet sends it
 * (`https://wallet.example`, `capacitor://localhost`). For the
 * answer to the POST the origin is allowed only where it is exactly one of
 * them, and the answer always varies by `Origin`, so that a shared cache
 * never serves one wallet's allowance to another origin. Never throws: an
 * origin or a list that is not what it should be allows nothing.
 */
export function loginResponseHeaders (kind: LoginResponseKind, requestOrigin?: unknown, walletOrigins?: unknown): Record<string, string> {
  if (kind === 'log') return { 'Access-Control-Allow-Origin': '*' }
  if (kind === 'request') return { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
  if (kind !== 'answer') throw new TypeError('loginResponseHeaders: the kind is log, request or answer')
  const out: Record<string, string> = { 'Cache-Control': 'no-store', Vary: 'Origin' }
  let allowed = false
  try {
    const list = Array.isArray(walletOrigins) ? [...walletOrigins] as unknown[] : []
    allowed = typeof requestOrigin === 'string' && list.some((o) => typeof o === 'string' && o === requestOrigin && ORIGIN.test(o))
  } catch { allowed = false }
  if (allowed) out['Access-Control-Allow-Origin'] = requestOrigin as string
  return out
}

/**
 * What can stand in a list of wallet origins: a scheme, `://`, and a host
 * with or without a port, and nothing else: no path, no query, no
 * fragment, no credentials, no blank. `*` and `null` are none.
 *
 * The host's own spelling is not judged here. Which origin is a wallet's
 * the service decides by listing it, and a request is allowed only where
 * its `Origin` is exactly a listed entry; this rule only keeps out what is
 * no origin at all. A grammar of host names would shut out origins that
 * browsers and WebViews do send (`capacitor://localhost` on iOS, a host
 * with an underscore on a development machine, a host with the dot at its
 * end), and would add nothing to an exact match.
 */
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#@\\]+$/
