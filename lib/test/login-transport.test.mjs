// login/transport: limitedTransport (https only, no credentials, no IP
// literal, no redirect, size cap while reading, a deadline that ends the
// exchange also when the way to send ignores the signal) and fetchSend over
// a fake fetch. The cases of the port-experimente test bench
// (tests/anmeldung-log.test.ts) that concern these rules, with time under
// the test's control (the test's own timers, or a send that hangs on a promise
// resolved by hand). No network, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LOGIN_LIMITS, limitedTransport, fetchSend } from '../dist/login.js'

const te = new TextEncoder()
/** a body from chunks, counting the calls of next and return */
function counted (chunks, o = {}) {
  const calls = { next: 0, return: 0 }
  let i = 0
  const body = {
    [Symbol.asyncIterator] () {
      return {
        next: async () => { calls.next++; if (o.nextThrows) throw new Error('next'); return i < chunks.length ? { done: false, value: chunks[i++] } : (o.endless ? { done: false, value: chunks[0] } : { done: true, value: undefined }) },
        return: o.returnThrows ? () => { calls.return++; throw new Error('return') } : o.returnHangs ? () => { calls.return++; return new Promise(() => {}) } : async () => { calls.return++; return { done: true, value: undefined } },
      }
    },
  }
  return { body, calls }
}
/** a send that answers once with this head and body and records what it was given */
function answering (head, body) {
  const seen = []
  const send = async (url, r) => { seen.push({ url, r }); return { ...head, body } }
  return { send, seen }
}
/** `p` if it is settled once the microtasks have run (setImmediate is not mocked), else 'still waiting': a test never hangs on a deadline that does not fire */
const settled = (p) => Promise.race([p, new Promise((ok) => setImmediate(() => ok('still waiting')))])
/**
 * setTimeout and clearTimeout under the test's hand, for the length of the test: nothing fires until
 * `tick(ms)` says so. The test's own, so that it runs on every Node the package names (`mock.timers`
 * of node:test changed its form within Node 20). setImmediate stays the platform's.
 */
function fakeTimers (t) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  let now = 0, seq = 0
  const pending = new Map()
  globalThis.setTimeout = (fn, ms = 0) => { const id = ++seq; pending.set(id, { at: now + ms, fn }); return id }
  globalThis.clearTimeout = (id) => { pending.delete(id) }
  t.after(() => { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout })
  return {
    tick (ms) {
      now += ms
      for (const [id, x] of [...pending].sort((a, b) => a[1].at - b[1].at)) if (x.at <= now && pending.delete(id)) x.fn()
    },
    get pending () { return pending.size },
  }
}
const ok200 = (text) => answering({ status: 200, type: 'text/plain' }, counted([te.encode(text)]).body)

test('LOGIN_LIMITS: the profile\'s limits, frozen', () => {
  assert.deepEqual({ ...LOGIN_LIMITS }, { requestBytes: 16384, logBytes: 262144, replyBytes: 16384, timeoutMs: 5000 })
  assert.ok(Object.isFrozen(LOGIN_LIMITS))
})

test('an answer: status, type and the body as text; GET carries Accept, POST the form type and its body; the signal is passed on', async () => {
  const a = ok200('hallo')
  const t = limitedTransport(a.send)
  assert.deepEqual(await t.get('https://dienst.example/r', { maxBytes: 10, accept: 'application/oauth-authz-req+jwt' }), { status: 200, type: 'text/plain', text: 'hallo' })
  const [{ url, r }] = a.seen
  assert.ok(url instanceof URL)
  assert.deepEqual([url.href, r.method, r.headers, 'body' in r, r.signal instanceof AbortSignal], ['https://dienst.example/r', 'GET', { Accept: 'application/oauth-authz-req+jwt' }, false, true])
  const b = ok200('{}')
  assert.equal((await limitedTransport(b.send).post('https://dienst.example/antwort', 'a=1', { maxBytes: 10 })).text, '{}')
  assert.deepEqual([b.seen[0].r.method, b.seen[0].r.headers, b.seen[0].r.body], ['POST', { 'Content-Type': 'application/x-www-form-urlencoded' }, 'a=1'])
  // GET without accept: no headers
  const c = ok200('x')
  await limitedTransport(c.send).get('https://dienst.example/r', { maxBytes: 10 })
  assert.deepEqual(c.seen[0].r.headers, {})
  // a body of exactly maxBytes is taken; a status other than 3xx is handed on
  assert.equal((await limitedTransport(ok200('0123456789').send).get('https://dienst.example/r', { maxBytes: 10 })).text, '0123456789')
  const e = answering({ status: 404, type: 'text/html' }, counted([te.encode('no')]).body)
  assert.deepEqual(await limitedTransport(e.send).get('https://dienst.example/r', { maxBytes: 10 }), { status: 404, type: 'text/html', text: 'no' })
})

test('https only, no credentials, no IP literal: refused before anything is sent (the test bench\'s forms)', async () => {
  let sent = 0
  const t = limitedTransport(async () => { sent++; throw new Error('not reached') })
  assert.deepEqual(await t.get('http://example.com/x', { maxBytes: 10 }), { error: 'not https' })
  assert.deepEqual(await t.post('http://example.com/x', 'a=1', { maxBytes: 10 }), { error: 'not https' })
  assert.deepEqual(await t.get('https://a:b@example.com/x', { maxBytes: 10 }), { error: 'credentials in the URL' })
  assert.deepEqual(await t.get('https://a@example.com/x', { maxBytes: 10 }), { error: 'credentials in the URL' })
  assert.deepEqual(await t.get('https://:b@example.com/x', { maxBytes: 10 }), { error: 'credentials in the URL' })
  const literals = ['https://127.0.0.1/x', 'https://8.8.8.8/x', 'https://8.8.8.8./x', 'https://0x7f000001/x', 'https://127.1/x', 'https://017700000001/x', 'https://0177.0.0.1/x',
    'https://0x7f.0.0.1/x', 'https://2130706433/x', 'https://0x/x', 'https://[::1]/x', 'https://[0:0:0:0:0:0:0:1]/x', 'https://[::ffff:10.0.0.1]/x',
    'https://[::ffff:127.0.0.1]/x', 'https://[2606:4700::1111]/x']
  for (const u of literals) assert.deepEqual([u, await t.get(u, { maxBytes: 10 })], [u, { error: 'an IP address as host' }])
  // where parsers differ, both outcomes are given, and neither reaches the way to send: a percent-encoded address is
  // 127.0.0.1 for a parser that follows the standard and an empty host for Node 20.0
  const encoded = await t.get('https://%31%32%37.0.0.1/x', { maxBytes: 10 })
  assert.ok(['an IP address as host', 'not a host name'].includes(encoded.error), JSON.stringify(encoded))
  // a host with an empty label is no host name, whatever stands around it (the parser keeps 1.2.3.4.. as written)
  for (const u of ['https://1.2.3.4../x', 'https://a..example/x', 'https://dienst.example../x']) {
    const r = await t.get(u, { maxBytes: 10 })
    assert.ok(['not a host name', 'not a URL'].includes(r.error), `${u}: ${JSON.stringify(r)}`)
  }
  assert.equal(sent, 0)
})

test('a name that is not an address is a name: it reaches the way to send', async () => {
  const reached = []
  const t = limitedTransport(async (u) => { reached.push(u.hostname); throw new Error('no connection') })
  const names = ['0x7f.example', '1.2.3.example', '0xlogin.example', '0x10.example', '1e1', 'example.com.', 'dienst.example']
  for (const n of names) assert.deepEqual(await t.get(`https://${n}/x`, { maxBytes: 10 }), { error: 'unreachable' })
  assert.deepEqual(reached, names)
  // a host the URL parser refuses because its last label is a number but no address is not a URL at all
  for (const u of ['https://example.123/x', 'https://a.0x7f/x', 'https://1.2.3.4.5/x', 'https://256.1.1.1/x']) assert.deepEqual([u, await t.get(u, { maxBytes: 10 })], [u, { error: 'not a URL' }])
  assert.equal(reached.length, names.length)
})

test('where URL parsers differ (Node 24 takes xn--a.example, Node 22 refuses it), both outcomes are given', async () => {
  const Real = globalThis.URL
  const decided = (u) => /\/\/xn--a\./.test(String(u))
  class Lenient { constructor (u, base) { if (!decided(u)) return new Real(u, base); return new Real(String(u).replace('xn--a.example', 'xn-a.example')) } }
  class Strict { constructor (u, base) { if (!decided(u)) return new Real(u, base); throw new TypeError('Invalid URL') } }
  for (const [Parser, want] of [[Lenient, 'unreachable'], [Strict, 'not a URL']]) {
    globalThis.URL = Parser
    try {
      const t = limitedTransport(async () => { throw new Error('no connection') })
      assert.deepEqual(await t.get('https://xn--a.example/x', { maxBytes: 10 }), { error: want })
    } finally { globalThis.URL = Real }
  }
  // and the runtime's own parser gives one of the two
  const own = await limitedTransport(async () => { throw new Error('no connection') }).get('https://xn--a.example/x', { maxBytes: 10 })
  assert.ok(['unreachable', 'not a URL'].includes(own.error))
})

test('the deadline ends the exchange when send ignores the signal: no head at all', async (t) => {
  const clock = fakeTimers(t)
  let signal
  const tr = limitedTransport((u, r) => { signal = r.signal; return new Promise(() => {}) }, { timeoutMs: 1000 })
  let done = null
  const p = tr.get('https://dienst.example/x', { maxBytes: 10 }).then((r) => { done = r })
  clock.tick(999)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(done, null)
  assert.equal(signal.aborted, false)
  clock.tick(1)
  await settled(p)
  assert.deepEqual(done, { error: 'timeout' })
  assert.equal(signal.aborted, true)
})

test('the deadline ends the exchange when the body stalls; the reading stops once the deadline has passed', async (t) => {
  const clock = fakeTimers(t)
  let release
  const gate = new Promise((ok) => { release = ok })
  let nexts = 0
  const body = { [Symbol.asyncIterator] () { return { next: async () => { nexts++; if (nexts === 2) await gate; return { done: false, value: new Uint8Array(1) } } } } }
  const tr = limitedTransport(async () => ({ status: 200, type: 'text/plain', body }), { timeoutMs: 1000 })
  const p = tr.get('https://dienst.example/x', { maxBytes: 100 })
  await new Promise((ok) => setImmediate(ok))
  clock.tick(1000)
  assert.deepEqual(await settled(p), { error: 'timeout' })
  // the stalled next resolves later: nothing more is read
  release()
  await new Promise((ok) => setImmediate(ok))
  assert.equal(nexts, 2)
})

test('the deadline with the default of LOGIN_LIMITS.timeoutMs', async (t) => {
  const clock = fakeTimers(t)
  let done = null
  const p = limitedTransport(() => new Promise(() => {})).get('https://dienst.example/x', { maxBytes: 10 }).then((r) => { done = r })
  clock.tick(LOGIN_LIMITS.timeoutMs - 1)
  await Promise.resolve()
  assert.equal(done, null)
  clock.tick(1)
  await settled(p)
  assert.deepEqual(done, { error: 'timeout' })
})

test('a send that heeds the signal and throws at the deadline ends in timeout', async (t) => {
  const clock = fakeTimers(t)
  const tr = limitedTransport((u, r) => new Promise((ok, fail) => { r.signal.addEventListener('abort', () => fail(new Error('aborted'))) }), { timeoutMs: 50 })
  const p = tr.get('https://dienst.example/x', { maxBytes: 10 })
  clock.tick(50)
  assert.deepEqual(await settled(p), { error: 'timeout' })
})

test('too large: the first chunk past the cap ends the exchange; nothing further is read; the signal is set', async () => {
  for (const o of [{}, { returnThrows: true }, { returnHangs: true }, { endless: true }]) {
    const { body, calls } = counted([new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)], o)
    let signal
    const tr = limitedTransport(async (u, r) => { signal = r.signal; return { status: 200, type: 'text/plain', body } })
    assert.deepEqual(await tr.get('https://dienst.example/x', { maxBytes: 10 }), { error: 'too large' })
    assert.deepEqual([JSON.stringify(o), calls.next, calls.return, signal.aborted], [JSON.stringify(o), 3, 1, true])
  }
  // the test bench's: an iterator that never finishes its cleanup and never ends
  const { body } = counted([new Uint8Array(50)], { endless: true, returnHangs: true })
  assert.deepEqual(await limitedTransport(async () => ({ status: 200, type: 'text/plain', body })).get('https://dienst.example/x', { maxBytes: 10 }), { error: 'too large' })
  // a cap of 0 takes only an empty body
  assert.deepEqual(await limitedTransport(answering({ status: 200, type: '' }, counted([]).body).send).get('https://dienst.example/x', { maxBytes: 0 }), { status: 200, type: '', text: '' })
  assert.deepEqual(await limitedTransport(ok200('a').send).get('https://dienst.example/x', { maxBytes: 0 }), { error: 'too large' })
})

test('a redirect is not followed: a 3xx and redirect: true abort and set the signal, without reading the body; status 0 alone is unreachable', async () => {
  for (const [head, want] of [
    [{ status: 300 }, 'a redirect (not followed)'], [{ status: 302 }, 'a redirect (not followed)'], [{ status: 399 }, 'a redirect (not followed)'],
    [{ status: 0, redirect: true }, 'a redirect (not followed)'], [{ status: 200, redirect: true }, 'a redirect (not followed)'],
    [{ status: 0 }, 'unreachable'], [{ status: 0, redirect: 'yes' }, 'unreachable'],
  ]) {
    for (const method of ['get', 'post']) {
      const { body, calls } = counted([te.encode('a')], { endless: true })
      let signal
      const tr = limitedTransport(async (u, r) => { signal = r.signal; return { type: 'text/plain', ...head, body } })
      const r = method === 'get' ? await tr.get('https://dienst.example/x', { maxBytes: 100 }) : await tr.post('https://dienst.example/x', 'a=1', { maxBytes: 100 })
      assert.deepEqual([head, method, r, calls.next, signal.aborted], [head, method, { error: want }, 0, true])
    }
  }
  // 299 and 400 are no redirects
  assert.equal((await limitedTransport(answering({ status: 299, type: '' }, counted([]).body).send).get('https://dienst.example/x', { maxBytes: 1 })).status, 299)
  assert.equal((await limitedTransport(answering({ status: 400, type: '' }, counted([]).body).send).get('https://dienst.example/x', { maxBytes: 1 })).status, 400)
})

test('after an exchange no timer is left running, whatever its end', async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout
  const live = new Set()
  globalThis.setTimeout = (f, ms, ...a) => { const h = realSet(() => { live.delete(h); f(...a) }, ms); live.add(h); return h }
  globalThis.clearTimeout = (h) => { live.delete(h); realClear(h) }
  try {
    const sends = {
      answer: ok200('x').send,
      'too large': ok200('0123456789abc').send,
      redirect: answering({ status: 302, type: '' }, counted([]).body).send,
      unreachable: async () => { throw new Error('x') },
      'next throws': async () => ({ status: 200, type: '', body: counted([], { nextThrows: true }).body }),
    }
    for (const [name, send] of Object.entries(sends)) {
      await limitedTransport(send, { timeoutMs: 60_000 }).get('https://dienst.example/x', { maxBytes: 10 })
      assert.deepEqual([name, live.size], [name, 0])
    }
    // refused before sending: no timer was set at all
    await limitedTransport(sends.answer).get('http://dienst.example/x', { maxBytes: 10 })
    assert.equal(live.size, 0)
  } finally {
    globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear
  }
})

test('a send that throws, answers nonsense, or whose stream breaks ends in a value, never a throw', async () => {
  const bodies = {
    'next throws': counted([], { nextThrows: true }).body,
    'not iterable': {},
    null: null,
    'a string': 'abc',
    'chunks that are text': counted(['abc']).body,
    'chunks that are numbers': counted([1, 2]).body,
    'an iterator whose next answers nothing': { [Symbol.asyncIterator]: () => ({ next: async () => undefined }) },
    'Symbol.asyncIterator throws': { get [Symbol.asyncIterator] () { throw new Error('x') } },
  }
  for (const [name, body] of Object.entries(bodies)) {
    const r = await limitedTransport(async () => ({ status: 200, type: 'text/plain', body })).get('https://dienst.example/x', { maxBytes: 100 })
    assert.deepEqual([name, r], [name, { error: 'unreachable' }])
  }
  const sends = {
    'throws at once': () => { throw new Error('x') },
    rejects: async () => { throw new Error('x') },
    'rejects with nothing': () => Promise.reject(undefined),
    'answers nothing': async () => undefined,
    'answers null': async () => null,
    'answers a number': async () => 42,
    'status as text': async () => ({ status: '200', type: '', body: counted([]).body }),
    'status NaN': async () => ({ status: NaN, type: '', body: counted([]).body }),
    'status 1.5': async () => ({ status: 1.5, type: '', body: counted([]).body }),
    'a head whose getter throws': async () => ({ get status () { throw new Error('x') } }),
    'a Proxy that throws': async () => new Proxy({}, { get () { throw new Error('x') } }),
  }
  for (const [name, send] of Object.entries(sends)) {
    const r = await limitedTransport(send).get('https://dienst.example/x', { maxBytes: 100 })
    assert.deepEqual([name, r], [name, { error: 'unreachable' }])
  }
  // a type that is not text is ''
  assert.equal((await limitedTransport(answering({ status: 200, type: 42 }, counted([]).body).send).get('https://dienst.example/x', { maxBytes: 1 })).type, '')
  // a Node Buffer is a Uint8Array: taken, and copied
  const buf = Buffer.from('abc')
  assert.equal((await limitedTransport(answering({ status: 200, type: '' }, counted([buf]).body).send).get('https://dienst.example/x', { maxBytes: 10 })).text, 'abc')
})

test('broken URLs and options through get and post end in a value, never a throw', async () => {
  let sent = 0
  const t = limitedTransport(async () => { sent++; throw new Error('not reached') })
  const urls = [undefined, null, 42, {}, [], new URL('https://dienst.example/x'), new String('https://dienst.example/x'), '', ' ', 'not a url', 'https://', '//dienst.example/x',
    'javascript:alert(1)', 'file:///etc/passwd', 'data:text/plain,x', 'ftp://dienst.example/x', 'wss://dienst.example/x', 'https://[::1/x', 'https://exa mple.com/x', 'x'.repeat(100_000)]
  for (const u of urls) {
    for (const r of [await t.get(u, { maxBytes: 10 }), await t.post(u, 'a=1', { maxBytes: 10 })]) {
      assert.equal(typeof r.error, 'string', typeof u === 'string' ? u.slice(0, 40) : typeof u)
    }
  }
  for (const maxBytes of [undefined, null, NaN, -1, 1.5, Infinity, '10', 2 ** 53]) {
    assert.deepEqual(await t.get('https://dienst.example/x', { maxBytes }), { error: 'maxBytes is not a size' })
  }
  for (const o of [undefined, null, 42]) assert.deepEqual(await t.get('https://dienst.example/x', o), { error: 'maxBytes is not a size' })
  for (const body of [undefined, null, 42, {}, new String('a=1')]) assert.deepEqual(await t.post('https://dienst.example/x', body, { maxBytes: 10 }), { error: 'the body is not text' })
  for (const accept of [null, 42, {}]) assert.deepEqual(await t.get('https://dienst.example/x', { maxBytes: 10, accept }), { error: 'accept is not text' })
  assert.equal(sent, 0)
})

test('limitedTransport: a send that is not a function, or a timeoutMs that is not a whole number of milliseconds, is the caller\'s error', () => {
  for (const s of [undefined, null, 42, {}]) assert.throws(() => limitedTransport(s), TypeError)
  for (const timeoutMs of [0, -1, NaN, Infinity, 1.5, '100', 2 ** 31]) assert.throws(() => limitedTransport(async () => ({}), { timeoutMs }), TypeError, String(timeoutMs))
  assert.equal(typeof limitedTransport(async () => ({}), { timeoutMs: 1 }).get, 'function')
  assert.ok(Object.isFrozen(limitedTransport(async () => ({}))))
})

// ---- fetchSend

/** a fake fetch: records its calls and answers with `make()` */
function fakeFetch (make) {
  const calls = []
  const f = async (...args) => { calls.push(args); return make() }
  return { f, calls }
}
/** a ReadableStream of these chunks, counting pulls and whether it was cancelled */
function streamOf (chunks) {
  const state = { pulls: 0, cancelled: false }
  let i = 0
  const stream = new ReadableStream({
    pull (c) { state.pulls++; if (i < chunks.length) c.enqueue(chunks[i++]); else c.close() },
    cancel () { state.cancelled = true },
  }, { highWaterMark: 0 })
  return { stream, state }
}

test('fetchSend: the options it gives fetch, exactly', async () => {
  const { f, calls } = fakeFetch(() => new Response('x', { status: 200, headers: { 'content-type': 'text/plain' } }))
  const send = fetchSend(f)
  const signal = new AbortController().signal
  await send(new URL('https://dienst.example/r'), { method: 'GET', headers: { Accept: 'a/b' }, signal })
  await send(new URL('https://dienst.example/antwort'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1', signal })
  const [[u1, o1], [u2, o2]] = calls
  assert.equal(u1, 'https://dienst.example/r')
  assert.deepEqual(Object.keys(o1).sort(), ['cache', 'credentials', 'headers', 'method', 'mode', 'redirect', 'referrerPolicy', 'signal'])
  assert.deepEqual([o1.method, o1.headers, o1.redirect, o1.credentials, o1.cache, o1.referrerPolicy, o1.mode, o1.signal === signal], ['GET', { Accept: 'a/b' }, 'manual', 'omit', 'no-store', 'no-referrer', 'cors', true])
  assert.equal(u2, 'https://dienst.example/antwort')
  assert.deepEqual([o2.method, o2.body, o2.redirect, o2.credentials, o2.cache, o2.referrerPolicy, o2.mode], ['POST', 'a=1', 'manual', 'omit', 'no-store', 'no-referrer', 'cors'])
})

test('fetchSend: an opaque redirect is redirect: true with status 0 and an empty body; through limitedTransport a redirect', async () => {
  const opaque = { type: 'opaqueredirect', status: 0, headers: new Headers(), body: null }
  const send = fetchSend(fakeFetch(() => opaque).f)
  const r = await send(new URL('https://dienst.example/r'), { method: 'GET', headers: {}, signal: new AbortController().signal })
  assert.deepEqual([r.status, r.type, r.redirect], [0, '', true])
  const it = r.body[Symbol.asyncIterator]()
  assert.equal((await it.next()).done, true)
  assert.deepEqual(await limitedTransport(send).get('https://dienst.example/r', { maxBytes: 10 }), { error: 'a redirect (not followed)' })
  // a runtime that shows the 3xx itself (Node's fetch with redirect: manual)
  const shown = fetchSend(fakeFetch(() => new Response(null, { status: 302, headers: { location: 'https://anderer.example/' } })).f)
  assert.deepEqual(await limitedTransport(shown).get('https://dienst.example/r', { maxBytes: 10 }), { error: 'a redirect (not followed)' })
})

test('fetchSend: a response without a body is an empty one; no content-type is \'\'', async () => {
  const send = fetchSend(fakeFetch(() => new Response(null, { status: 204 })).f)
  const r = await limitedTransport(send).get('https://dienst.example/r', { maxBytes: 10 })
  assert.equal(r.status, 204)
  assert.equal(r.text, '')
  const noType = { type: 'basic', status: 200, headers: new Headers(), body: null }
  const head = await fetchSend(fakeFetch(() => noType).f)(new URL('https://dienst.example/r'), { method: 'GET', headers: {}, signal: new AbortController().signal })
  assert.equal(head.type, '')
  assert.deepEqual(await limitedTransport(fetchSend(fakeFetch(() => noType).f)).get('https://dienst.example/r', { maxBytes: 10 }), { status: 200, type: '', text: '' })
})

test('fetchSend: the body is the response\'s stream, read in chunks; past the cap the stream is cancelled and not read further', async () => {
  const chunks = ['ab', 'cd', 'ef', 'gh', 'ij'].map((s) => te.encode(s))
  const whole = streamOf(chunks)
  const send = fetchSend(fakeFetch(() => new Response(whole.stream, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })).f)
  assert.deepEqual(await limitedTransport(send).get('https://dienst.example/r', { maxBytes: 100 }), { status: 200, type: 'text/plain; charset=utf-8', text: 'abcdefghij' })
  const capped = streamOf(chunks)
  const send2 = fetchSend(fakeFetch(() => new Response(capped.stream, { status: 200 })).f)
  assert.deepEqual(await limitedTransport(send2).get('https://dienst.example/r', { maxBytes: 5 }), { error: 'too large' })
  await new Promise((ok) => setImmediate(ok))
  assert.equal(capped.state.cancelled, true)
  assert.equal(capped.state.pulls, 3, 'the third chunk crosses the cap: nothing is pulled after it')
  // never response.text(): a response whose text() would throw is still read through its stream
  const res = new Response(streamOf([te.encode('ok')]).stream, { status: 200 })
  res.text = () => { throw new Error('text() is not used') }
  assert.equal((await limitedTransport(fetchSend(fakeFetch(() => res).f)).get('https://dienst.example/r', { maxBytes: 10 })).text, 'ok')
})

test('fetchSend: a fetch that rejects, or a stream that errors, ends in unreachable through limitedTransport', async () => {
  const rejecting = fetchSend(async () => { throw new TypeError('Failed to fetch') })
  assert.deepEqual(await limitedTransport(rejecting).get('https://dienst.example/r', { maxBytes: 10 }), { error: 'unreachable' })
  const erroring = new ReadableStream({ pull (c) { c.error(new Error('reset')) } })
  assert.deepEqual(await limitedTransport(fetchSend(fakeFetch(() => new Response(erroring, { status: 200 })).f)).get('https://dienst.example/r', { maxBytes: 10 }), { error: 'unreachable' })
  // no fetch at all
  assert.deepEqual(await limitedTransport(fetchSend(null)).get('https://dienst.example/r', { maxBytes: 10 }), { error: 'unreachable' })
})

test('get and post start the exchange before they return: send, and through fetchSend the fetch, are called in the same synchronous step', async () => {
  const hang = new Promise(() => {})
  let calls = 0
  const t = limitedTransport(() => { calls++; return hang }, { timeoutMs: 20 })
  const g = t.get('https://dienst.example/x', { maxBytes: 10 })
  assert.equal(calls, 1, 'get called send before it returned')
  const p = t.post('https://dienst.example/x', 'a=b', { maxBytes: 10 })
  assert.equal(calls, 2, 'post called send before it returned')
  let fetched = 0
  const viaFetch = limitedTransport(fetchSend(() => { fetched++; return hang }), { timeoutMs: 20 })
  const f = viaFetch.post('https://dienst.example/x', 'a=b', { maxBytes: 10 })
  assert.equal(fetched, 1, 'post called fetch before it returned')
  assert.deepEqual(await Promise.all([g, p, f]), [{ error: 'timeout' }, { error: 'timeout' }, { error: 'timeout' }])
})

test('a chunk that is bytes of another realm is read like any other', async () => {
  const vm = await import('node:vm')
  const foreign = vm.runInNewContext('new Uint8Array([104, 105])')
  assert.equal(foreign instanceof Uint8Array, false)
  const { send } = answering({ status: 200, type: 'text/plain' }, counted([foreign]).body)
  assert.deepEqual(await limitedTransport(send).get('https://dienst.example/x', { maxBytes: 10 }), { status: 200, type: 'text/plain', text: 'hi' })
})

// ── nothing is looked at after the deadline; what is measured is what is kept ──

test('after the deadline: a stalled read is told to stop, and the chunk it hands over later is not touched', async (t) => {
  const clock = fakeTimers(t)
  let release, returns = 0, touched = 0
  const gate = new Promise((ok) => { release = ok })
  const lateResult = { get done () { touched++; return false }, get value () { touched++; return new Uint8Array(1) } }
  const body = { [Symbol.asyncIterator] () { return { next: async () => { await gate; return lateResult }, return: async () => { returns++; return { done: true } } } } }
  const p = limitedTransport(async () => ({ status: 200, type: 'text/plain', body }), { timeoutMs: 1000 }).get('https://dienst.example/x', { maxBytes: 100 })
  await new Promise((ok) => setImmediate(ok))
  assert.equal(returns, 0)
  clock.tick(1000)
  assert.deepEqual(await settled(p), { error: 'timeout' })
  assert.equal(returns, 1, 'the deadline told the open stream to stop')
  release()
  await new Promise((ok) => setImmediate(ok))
  assert.equal(touched, 0, 'the late result is not read')
  assert.equal(returns, 1)
})

test('after the deadline: a head that arrives late is not read and its stream is not opened', async (t) => {
  const clock = fakeTimers(t)
  let release, touched = 0
  const gate = new Promise((ok) => { release = ok })
  const head = { get status () { touched++; return 200 }, get type () { touched++; return '' }, get body () { touched++; return counted([]).body }, get redirect () { touched++; return false } }
  const p = limitedTransport(async () => { await gate; return head }, { timeoutMs: 1000 }).get('https://dienst.example/x', { maxBytes: 100 })
  await new Promise((ok) => setImmediate(ok))
  clock.tick(1000)
  assert.deepEqual(await settled(p), { error: 'timeout' })
  release()
  await new Promise((ok) => setImmediate(ok))
  assert.equal(touched, 0)
})

test('what is measured is what is kept: each part of a read is taken once, and a length the object carries does not count', async () => {
  // a result whose value changes between two looks: a small chunk first, a large one after
  let looks = 0
  const shifty = { done: false, get value () { looks++; return looks === 1 ? te.encode('ok') : new Uint8Array(1000) } }
  let i = 0
  const body = { [Symbol.asyncIterator] () { return { next: async () => (i++ === 0 ? shifty : { done: true }) } } }
  assert.deepEqual(await limitedTransport(async () => ({ status: 200, type: '', body })).get('https://dienst.example/x', { maxBytes: 10 }), { status: 200, type: '', text: 'ok' })
  assert.equal(looks, 1)
  // 20 bytes that call themselves 1 byte long
  const lying = new Uint8Array(20)
  Object.defineProperty(lying, 'length', { value: 1 })
  Object.defineProperty(lying, 'byteLength', { value: 1 })
  const { send } = answering({ status: 200, type: '' }, counted([lying]).body)
  assert.deepEqual(await limitedTransport(send).get('https://dienst.example/x', { maxBytes: 10 }), { error: 'too large' })
})

test('empty chunks add nothing and are not kept; a body of nothing but empty chunks ends in a value after a bounded number of reads', async () => {
  const some = counted([new Uint8Array(0), te.encode('a'), new Uint8Array(0), te.encode('b')])
  assert.deepEqual(await limitedTransport(async () => ({ status: 200, type: '', body: some.body })).get('https://dienst.example/x', { maxBytes: 2 }), { status: 200, type: '', text: 'ab' })
  // 5000 empty chunks, then the end: a reader without the bound would take them all and answer 200 (the test ends either way)
  const calls = { next: 0, return: 0 }
  const many = { [Symbol.asyncIterator] () { return { next: async () => (++calls.next <= 5000 ? { done: false, value: new Uint8Array(0) } : { done: true }), return: async () => { calls.return++; return { done: true } } } } }
  assert.deepEqual(await limitedTransport(async () => ({ status: 200, type: '', body: many })).get('https://dienst.example/x', { maxBytes: 2 }), { error: 'unreachable' })
  assert.equal(calls.next, 1025)
  assert.equal(calls.return, 1)
})

test('options whose members throw when read end in a value, for get and for post', async () => {
  const { send, seen } = ok200('x')
  const t = limitedTransport(send)
  const bad = { get maxBytes () { throw new Error('maxBytes') } }
  const badAccept = { maxBytes: 10, get accept () { throw new Error('accept') } }
  assert.deepEqual(await t.get('https://dienst.example/x', bad), { error: 'the options cannot be read' })
  assert.deepEqual(await t.get('https://dienst.example/x', badAccept), { error: 'the options cannot be read' })
  assert.deepEqual(await t.post('https://dienst.example/x', 'a=b', bad), { error: 'the options cannot be read' })
  assert.equal(seen.length, 0)
})

test('fetchSend: the reader gives the stream back, at its end and when it is cancelled', async () => {
  const streamOf = (chunks) => new ReadableStream({ start (c) { for (const x of chunks) c.enqueue(x); c.close() } })
  const whole = streamOf([te.encode('abc')])
  const res = { type: 'basic', status: 200, headers: new Headers(), body: whole }
  assert.deepEqual(await limitedTransport(fetchSend(async () => res)).get('https://dienst.example/x', { maxBytes: 10 }), { status: 200, type: '', text: 'abc' })
  assert.equal(whole.locked, false)
  const big = streamOf([te.encode('abcdef'), te.encode('ghijkl')])
  assert.deepEqual(await limitedTransport(fetchSend(async () => ({ ...res, body: big }))).get('https://dienst.example/x', { maxBytes: 3 }), { error: 'too large' })
  await new Promise((ok) => setImmediate(ok))
  assert.equal(big.locked, false)
})

test('fetchSend: a body nobody reads is never locked: a visible 302, and an answer refused by its status', async () => {
  const stream = () => new ReadableStream({ start (c) { c.enqueue(te.encode('moved')); c.close() } })
  const moved = stream()
  const res = (status, body) => ({ type: 'basic', status, headers: new Headers(), body })
  assert.deepEqual(await limitedTransport(fetchSend(async () => res(302, moved))).get('https://dienst.example/x', { maxBytes: 10 }), { error: 'a redirect (not followed)' })
  assert.equal(moved.locked, false, 'the body of a redirect is not locked')
  // through fetchSend alone: the head is there, the body untouched until someone iterates
  const direct = stream()
  const head = await fetchSend(async () => res(200, direct))(new URL('https://dienst.example/x'), { method: 'GET', headers: {}, signal: new AbortController().signal })
  assert.equal(direct.locked, false)
  const it = head.body[Symbol.asyncIterator]()
  assert.equal(direct.locked, true)
  await it.return()
  assert.equal(direct.locked, false)
})

test('fetchSend: return gives the stream back at once, also when the cancellation never finishes', async () => {
  const stuck = new ReadableStream({ pull () {}, cancel () { return new Promise(() => {}) } })
  const head = await fetchSend(async () => ({ type: 'basic', status: 200, headers: new Headers(), body: stuck }))(new URL('https://dienst.example/x'), { method: 'GET', headers: {}, signal: new AbortController().signal })
  const it = head.body[Symbol.asyncIterator]()
  assert.equal(stuck.locked, true)
  void it.return()
  assert.equal(stuck.locked, false)
})

test('a final result is not looked at beyond done: a chunk, then done with a value that throws, is the chunk', async () => {
  let i = 0
  const last = { done: true, get value () { throw new Error('value of a final result') } }
  const body = { [Symbol.asyncIterator] () { return { next: async () => (i++ === 0 ? { done: false, value: te.encode('ok') } : last) } } }
  assert.deepEqual(await limitedTransport(async () => ({ status: 200, type: '', body })).get('https://dienst.example/x', { maxBytes: 10 }), { status: 200, type: '', text: 'ok' })
})

test('the deadline fires also while every read is answered at once: the loop gives way to the timers', async () => {
  // one byte per read, each answered at once, far below the cap: without giving way, all of it would be read before any timer runs
  let nexts = 0
  const body = { [Symbol.asyncIterator] () { return { next: async () => { nexts++; return nexts <= 200000 ? { done: false, value: new Uint8Array(1) } : { done: true } }, return: async () => ({ done: true }) } } }
  const r = await limitedTransport(async () => ({ status: 200, type: '', body }), { timeoutMs: 1 }).get('https://dienst.example/x', { maxBytes: 1000000 })
  assert.deepEqual(r, { error: 'timeout' })
  assert.ok(nexts < 200000, `reads: ${nexts}`)
})
