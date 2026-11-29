// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// login/transport — how the wallet reaches a service: GET to read (the
// service's log, the Request Object), POST to send (the answer).
// Experimental.
//
// What this module promises is exactly what `limitedTransport` keeps for
// every exchange, an allow list and nothing wider:
// - the URL is https, without credentials, and its host is a name: not
//   empty, without an empty label, and not an IP literal;
// - a redirect the way to send reports is not followed: a 3xx, or a
//   redirect the platform reports without its status, aborts the exchange
//   (`fetchSend` asks the platform not to follow any; another way to send
//   that follows one by itself and reports the last answer cannot be told
//   from a direct answer);
// - the body is read as a stream and the exchange ends at the first chunk
//   past the size cap the caller names for this exchange, without reading
//   further; what is measured is what is kept;
// - the deadline ends the exchange, also when the way to send does not heed
//   the abort signal: the caller has its answer, an open stream is told to
//   stop, and whatever the way to send hands over afterwards is dropped
//   unread. What a way to send does on its own after that (a connection it
//   keeps, code that never yields) is not in this module's hands.
// The size caps and the deadline are arguments: `LOGIN_LIMITS` has the
// profile's values, and the caller passes the one that fits each exchange.
// Not promised: that the name resolves to a globally reachable address.
// Only a fetch that checks the resolved address and binds the connection to
// it can promise that; such a fetch lies outside the library (login
// profile, section 9). `fetchSend` is the platform's `fetch`, which does not.
//
// `get` and `post` call the way to send before they return, with nothing
// awaited in between: whoever checks something and then calls `post` in
// the same synchronous step has the request started under that check.
//
// The module reads no clock (the deadline is a timer) and draws no
// randomness.
import { isBytes } from '../caller-input.js';
/** The profile's limits: Request Object, service log and the service's answer, in bytes; one exchange, in milliseconds. */
export const LOGIN_LIMITS = Object.freeze({ requestBytes: 16 * 1024, logBytes: 256 * 1024, replyBytes: 16 * 1024, timeoutMs: 5000 });
/**
 * Why the host of a parsed URL is not a name this module connects to, or
 * null. The rule does not rest on what a URL parser has normalised:
 * - a host that is empty, or has an empty label other than one trailing dot
 *   (`a..b`, `.a`, `1.2.3.4..`), is no host name (an early Node 20 gives an
 *   empty host for a percent-encoded address);
 * - IPv6 is in brackets;
 * - IPv4 by the WHATWG URL rule "ends in a number": the last label, one
 *   trailing dot aside, is digits only or `0x` with hex digits. A parser
 *   that follows the standard has written every such host in dotted decimal
 *   already (0x7f000001, 127.1, 0177.0.0.1 all become 127.0.0.1) or refused
 *   the URL; one that has not is refused here all the same.
 * A name whose last label is not a number (0x7f.example, 1.2.3.example)
 * stays a name.
 */
function hostProblem(hostname) {
    if (hostname.startsWith('['))
        return 'an IP address as host';
    const name = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
    const labels = name.split('.');
    if (labels.includes(''))
        return 'not a host name';
    return /^([0-9]+|0[xX][0-9a-fA-F]*)$/.test(labels[labels.length - 1]) ? 'an IP address as host' : null;
}
/** The byte length the engine keeps for a typed array, read through the intrinsic getter: no property of the object can change it. */
const byteLengthOf = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength').get;
/** After how many reads the loop gives way to the timers once. */
const YIELD_EVERY = 256;
/** How many empty chunks one body may hand over. */
const MAX_EMPTY_CHUNKS = 1024;
const TIMEOUT_RULE = 'timeoutMs is not a whole number of milliseconds from 1 to 2147483647';
/** The rules every exchange keeps, around one way to send. `send` and `timeoutMs` are the caller's; anything else throws a TypeError. */
export function limitedTransport(send, o = {}) {
    if (typeof send !== 'function')
        throw new TypeError('limitedTransport: send is not a function');
    const timeoutMs = o?.timeoutMs ?? LOGIN_LIMITS.timeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
        throw new TypeError(`limitedTransport: ${TIMEOUT_RULE}`);
    const sendOnce = send;
    const exchange = async (url, method, options, body) => {
        // the options are read once, here, so that whatever they are ends in a value
        let maxBytes, accept;
        try {
            maxBytes = options?.maxBytes;
            accept = method === 'GET' ? options?.accept : undefined;
        }
        catch {
            return { error: 'the options cannot be read' };
        }
        if (typeof url !== 'string')
            return { error: 'not a URL' };
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
            return { error: 'maxBytes is not a size' };
        if (method === 'POST' && typeof body !== 'string')
            return { error: 'the body is not text' };
        if (accept !== undefined && typeof accept !== 'string')
            return { error: 'accept is not text' };
        const cap = maxBytes;
        let u;
        try {
            u = new URL(url);
        }
        catch {
            return { error: 'not a URL' };
        }
        if (u.protocol !== 'https:')
            return { error: 'not https' };
        if (u.username !== '' || u.password !== '')
            return { error: 'credentials in the URL' };
        const host = hostProblem(u.hostname);
        if (host !== null)
            return { error: host };
        const abort = new AbortController();
        let it;
        // the exchange is over: by its result, or by the deadline. Nothing that arrives afterwards is looked at.
        let over = false;
        /** End the exchange: the signal is set and a stream that is open is told to stop. Its cleanup is not awaited: one that throws or never finishes changes nothing. */
        const stop = () => {
            over = true;
            abort.abort();
            const open = it;
            it = undefined;
            try {
                Promise.resolve(open?.return?.()).catch(() => { });
            }
            catch { /* nothing */ }
        };
        let timer;
        // the deadline settles the exchange itself and stops the reading; a way to send that heeds the signal closes its connection
        const deadline = new Promise((settle) => { timer = setTimeout(() => { stop(); settle({ error: 'timeout' }); }, timeoutMs); });
        const late = { error: 'timeout' };
        const work = async () => {
            try {
                const res = await sendOnce(u, {
                    method,
                    headers: { ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(accept !== undefined ? { Accept: accept } : {}) },
                    ...(method === 'POST' ? { body: body } : {}),
                    signal: abort.signal,
                });
                // a head that arrives after the deadline is not read, and its stream is not opened
                if (over)
                    return late;
                const status = res?.status, redirect = res?.redirect, type = res?.type, stream = res?.body;
                if (typeof status !== 'number' || !Number.isInteger(status)) {
                    stop();
                    return { error: 'unreachable' };
                }
                // not followed, and not left open: the exchange is aborted, which closes the connection
                if (redirect === true || (status >= 300 && status < 400)) {
                    stop();
                    return { error: 'a redirect (not followed)' };
                }
                if (status === 0) {
                    stop();
                    return { error: 'unreachable' };
                }
                const reader = stream[Symbol.asyncIterator]();
                it = reader;
                const chunks = [];
                let size = 0, empty = 0;
                // read by hand: at the cap the exchange ends at once, without waiting for the iterator's cleanup
                for (let reads = 1;; reads++) {
                    // reads that are answered at once never let a timer run: every so often the loop gives way, so that the deadline can fire
                    if (reads % YIELD_EVERY === 0) {
                        await new Promise((go) => { setTimeout(go, 0); });
                        if (over)
                            return late;
                    }
                    const n = await reader.next();
                    // what a read hands over after the deadline is dropped: not measured, not copied, not put together
                    if (over)
                        return late;
                    // `done` first, as iteration does: the value of a final result is not looked at. Then the value, once:
                    // what is measured is what is copied.
                    if (n?.done)
                        break;
                    const value = n?.value;
                    if (!isBytes(value)) {
                        stop();
                        return { error: 'unreachable' };
                    }
                    // the length the engine keeps for the array, not a property the object may carry
                    const length = byteLengthOf.call(value);
                    if (length === 0) {
                        // an empty chunk adds nothing and is not kept; a stream of nothing but empty chunks would never reach the cap
                        if (++empty > MAX_EMPTY_CHUNKS) {
                            stop();
                            return { error: 'unreachable' };
                        }
                        continue;
                    }
                    size += length;
                    if (size > cap) {
                        stop();
                        return { error: 'too large' };
                    }
                    chunks.push(new Uint8Array(value));
                }
                over = true;
                it = undefined;
                const bytes = new Uint8Array(size);
                let at = 0;
                for (const c of chunks) {
                    bytes.set(c, at);
                    at += c.length;
                }
                return { status, type: typeof type === 'string' ? type : '', text: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
            }
            catch {
                const timedOut = over || abort.signal.aborted;
                stop();
                return { error: timedOut ? 'timeout' : 'unreachable' };
            }
        };
        try {
            return await Promise.race([work(), deadline]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    return Object.freeze({
        get: (url, r) => exchange(url, 'GET', r),
        post: (url, body, r) => exchange(url, 'POST', r, body),
    });
}
/**
 * A response body as an async iterable; none is an empty one. The reader is
 * taken when the iteration is opened, not before: a body nobody reads (a
 * redirect, an answer that is refused by its head) is never locked. Its
 * `return` cancels the stream and gives it back at once, without waiting
 * for the cancellation to finish.
 */
function chunksOf(body) {
    return {
        [Symbol.asyncIterator]() {
            const reader = body ? body.getReader() : null;
            return {
                next: async () => {
                    if (!reader)
                        return { done: true, value: undefined };
                    const r = await reader.read();
                    if (!r.done)
                        return { done: false, value: r.value };
                    reader.releaseLock();
                    return { done: true, value: undefined };
                },
                return: async () => {
                    if (reader) {
                        const cancelled = reader.cancel();
                        try {
                            reader.releaseLock();
                        }
                        catch { /* a platform that keeps the lock while a read is pending */ }
                        await cancelled.catch(() => { });
                    }
                    return { done: true, value: undefined };
                },
            };
        },
    };
}
/**
 * The platform's `fetch` as a `Send`: no redirect followed (`manual`), no
 * credentials, no cache, no referrer, CORS, the abort signal, the headers
 * and the body given. A browser answers a redirect with an opaque response
 * (`type` `opaqueredirect`, status 0): that is `redirect: true`. The body is
 * the response's stream, never read as a whole here, so the size cap of
 * `limitedTransport` takes effect while it is read.
 */
export function fetchSend(fetchImpl = globalThis.fetch) {
    const f = fetchImpl;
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
        });
        if (res.type === 'opaqueredirect')
            return { status: 0, type: '', body: chunksOf(null), redirect: true };
        return { status: res.status, type: res.headers.get('content-type') ?? '', body: chunksOf(res.body) };
    };
}
