// login/transport — how the wallet reaches a service: GET to read (the
// service's log, the Request Object), POST to send (the answer).
// Experimental.
//
// What this module promises is exactly what `limitedTransport` keeps for
// every exchange, an allow list and nothing wider:
// - the URL is https, without credentials, and its host is a name, not an
//   IP literal;
// - no redirect is followed: a 3xx, or a redirect the platform reports
//   without its status, aborts the exchange;
// - the body is read as a stream and the exchange ends at the first chunk
//   past the size cap, without reading further;
// - the deadline ends the exchange, also when the way to send does not heed
//   the abort signal.
// Not promised: that the name resolves to a globally reachable address.
// Only a fetch that checks the resolved address and binds the connection to
// it can promise that; such a fetch lies outside the library (login
// profile, section 9). `fetchSend` is the platform's `fetch`, which does not.
//
// The module reads no clock (the deadline is a timer) and draws no
// randomness.

/** The profile's limits: Request Object, service log and the service's answer, in bytes; one exchange, in milliseconds. */
export const LOGIN_LIMITS: Readonly<{ requestBytes: number, logBytes: number, replyBytes: number, timeoutMs: number }> =
  Object.freeze({ requestBytes: 16 * 1024, logBytes: 256 * 1024, replyBytes: 16 * 1024, timeoutMs: 5000 })

export type Fetched = { status: number, type: string, text: string }

/** What the wallet uses: GET to read, POST to send. The result, or why not. Never throws. */
export interface Transport {
  get (url: string, o: { maxBytes: number, accept?: string }): Promise<Fetched | { error: string }>
  post (url: string, body: string, o: { maxBytes: number }): Promise<Fetched | { error: string }>
}

/**
 * One raw exchange: the response head and its body as a stream, or a thrown
 * error. `redirect: true` reports a redirect whose status the platform does
 * not show (a `fetch` with `redirect: 'manual'` in a browser).
 */
export type Send = (url: URL, o: { method: 'GET' | 'POST', headers: Record<string, string>, body?: string, signal: AbortSignal }) =>
  Promise<{ status: number, type: string, body: AsyncIterable<Uint8Array>, redirect?: boolean }>

/**
 * Is the host as the URL parser gives it an IP literal? IPv6 is in
 * brackets. For IPv4 it is enough to look at the last label: the WHATWG URL
 * parser (the "ends in a number" rule) hands every host whose last label is
 * a number, decimal, octal or hex, to its IPv4 parser, which either writes
 * it in dotted decimal (0x7f000001, 127.1, 0177.0.0.1 all become 127.0.0.1)
 * or refuses the whole URL. So a host that reaches this point and is an
 * address has a last label of digits only, and a name whose last label is
 * not a number (0x7f.example, 1.2.3.example) stays a name. A trailing dot
 * after a number does not reach this point either: the parser drops it
 * (8.8.8.8. becomes 8.8.8.8) or refuses the URL.
 */
function ipLiteral (hostname: string): boolean {
  if (hostname.startsWith('[')) return true
  const labels = hostname.split('.')
  return /^[0-9]+$/.test(labels[labels.length - 1] as string)
}

const TIMEOUT_RULE = 'timeoutMs is not a whole number of milliseconds from 1 to 2147483647'

/** The rules every exchange keeps, around one way to send. `send` and `timeoutMs` are the caller's; anything else throws a TypeError. */
export function limitedTransport (send: Send, o: { timeoutMs?: number } = {}): Transport {
  if (typeof send !== 'function') throw new TypeError('limitedTransport: send is not a function')
  const timeoutMs = o?.timeoutMs ?? LOGIN_LIMITS.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new TypeError(`limitedTransport: ${TIMEOUT_RULE}`)
  const sendOnce = send

  const exchange = async (url: unknown, method: 'GET' | 'POST', maxBytes: unknown, body?: unknown, accept?: unknown): Promise<Fetched | { error: string }> => {
    if (typeof url !== 'string') return { error: 'not a URL' }
    if (!Number.isSafeInteger(maxBytes) || (maxBytes as number) < 0) return { error: 'maxBytes is not a size' }
    if (method === 'POST' && typeof body !== 'string') return { error: 'the body is not text' }
    if (accept !== undefined && typeof accept !== 'string') return { error: 'accept is not text' }
    const cap = maxBytes as number
    let u: URL
    try { u = new URL(url) } catch { return { error: 'not a URL' } }
    if (u.protocol !== 'https:') return { error: 'not https' }
    if (u.username !== '' || u.password !== '') return { error: 'credentials in the URL' }
    if (ipLiteral(u.hostname)) return { error: 'an IP address as host' }
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // the deadline settles the exchange itself; aborting the signal also lets a way to send that heeds it close its connection
    const deadline = new Promise<{ error: string }>((settle) => { timer = setTimeout(() => { abort.abort(); settle({ error: 'timeout' }) }, timeoutMs) })
    const work = async (): Promise<Fetched | { error: string }> => {
      let it: AsyncIterator<Uint8Array> | undefined
      const stop = (): void => {
        abort.abort()
        // a cleanup that throws or never finishes changes nothing: it is not awaited
        try { Promise.resolve(it?.return?.()).catch(() => {}) } catch { /* nothing */ }
      }
      try {
        const res = await sendOnce(u, {
          method,
          headers: { ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(accept !== undefined ? { Accept: accept as string } : {}) },
          ...(method === 'POST' ? { body: body as string } : {}),
          signal: abort.signal,
        })
        const status: unknown = res?.status, redirect: unknown = res?.redirect, type: unknown = res?.type, stream: unknown = res?.body
        if (typeof status !== 'number' || !Number.isInteger(status)) { abort.abort(); return { error: 'unreachable' } }
        // not followed, and not left open: the exchange is aborted, which closes the connection
        if (redirect === true || (status >= 300 && status < 400)) { abort.abort(); return { error: 'a redirect (not followed)' } }
        if (status === 0) { abort.abort(); return { error: 'unreachable' } }
        it = (stream as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
        const chunks: Uint8Array[] = []
        let size = 0
        // read by hand: at the cap, or once the deadline has passed, the exchange ends at once, without waiting for the iterator's cleanup
        for (;;) {
          if (abort.signal.aborted) { stop(); return { error: 'timeout' } }
          const n = await it.next()
          if (n.done) break
          if (!(n.value instanceof Uint8Array)) { stop(); return { error: 'unreachable' } }
          size += n.value.length
          if (size > cap) { stop(); return { error: 'too large' } }
          chunks.push(new Uint8Array(n.value))
        }
        const bytes = new Uint8Array(size); let at = 0
        for (const c of chunks) { bytes.set(c, at); at += c.length }
        return { status, type: typeof type === 'string' ? type : '', text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) }
      } catch {
        const timedOut = abort.signal.aborted
        stop()
        return { error: timedOut ? 'timeout' : 'unreachable' }
      }
    }
    try { return await Promise.race([work(), deadline]) } finally { clearTimeout(timer) }
  }
  return Object.freeze({
    get: (url: string, r: { maxBytes: number, accept?: string }) => exchange(url, 'GET', r?.maxBytes, undefined, r?.accept),
    post: (url: string, body: string, r: { maxBytes: number }) => exchange(url, 'POST', r?.maxBytes, body),
  })
}

/** A response body as an async iterable over its reader; none is an empty one. Its `return` cancels the stream. */
function chunksOf (body: ReadableStream<Uint8Array> | null): AsyncIterable<Uint8Array> {
  const reader = body ? body.getReader() : null
  return {
    [Symbol.asyncIterator] (): AsyncIterator<Uint8Array> {
      return {
        next: async (): Promise<IteratorResult<Uint8Array>> => {
          if (!reader) return { done: true, value: undefined }
          const r = await reader.read()
          return r.done ? { done: true, value: undefined } : { done: false, value: r.value }
        },
        return: async (): Promise<IteratorResult<Uint8Array>> => {
          if (reader) await reader.cancel()
          return { done: true, value: undefined }
        },
      }
    },
  }
}

/**
 * The platform's `fetch` as a `Send`: no redirect followed (`manual`), no
 * credentials, no cache, no referrer, CORS, the abort signal, the headers
 * and the body given. A browser answers a redirect with an opaque response
 * (`type` `opaqueredirect`, status 0): that is `redirect: true`. The body is
 * the response's stream, never read as a whole here, so the size cap of
 * `limitedTransport` takes effect while it is read.
 */
export function fetchSend (fetchImpl: typeof globalThis.fetch = globalThis.fetch): Send {
  const f = fetchImpl
  return async (url, r) => {
    const res = await f(url.href, {
      method: r.method,
      headers: r.headers,
      ...(r.body !== undefined ? { body: r.body } : {}),
      signal: r.signal,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      mode: 'cors',
    })
    if (res.type === 'opaqueredirect') return { status: 0, type: '', body: chunksOf(null), redirect: true }
    return { status: res.status, type: res.headers.get('content-type') ?? '', body: chunksOf(res.body) }
  }
}
