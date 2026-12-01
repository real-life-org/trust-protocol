// Shared by the tests of the login on the holder: a holder with the login
// over a store, a clock and a transport under the test's hand, and one
// service that serves its log and its requests. No network.
import assert from 'node:assert/strict'
import { createHolder, seedKeys, InfraError, CODEC } from '../dist/index.js'
import { emptyState } from '../dist/testing.js'
import { toJsonl } from '../dist/did-log.js'
import { serviceOf, REQUEST_MEDIA_TYPE } from '../dist/login.js'
import { admit } from '../dist/login/state.js'
import { attemptKey } from '../dist/login/holder.js'
import { service, claims, requestObject, NOW, ORIGIN } from './login-fixture.mjs'
import { heldStore } from './held-store.mjs'

export const keys = seedKeys(new Uint8Array(64).fill(5))
export const APP = 'https://web-of-trust.de/a'
export const T0 = NOW.getTime()
export const enc = encodeURIComponent
export const LOG_URL = `${ORIGIN}/.well-known/did.jsonl`
export const closed = (e) => e instanceof InfraError && e.code === 'closed'
export const identity = (tag = 'me') => ({ log: [{ versionId: `1-${tag}`, versionTime: '2026-01-01T00:00:00Z', parameters: {}, state: { id: `did:vh:${tag}` }, proof: [{}] }], index: 0 })

/** A holder with the login over the test's store, clock and transport, and one service that serves its log and its requests. */
export async function world (o = {}) {
  const svc = o.svc ?? await service(o.service ?? {})
  const w = { svc, store: o.store ?? heldStore(), clock: { now: o.now ?? T0 }, gets: [], posts: [], requests: new Map(), shown: 0, log: { status: 200, type: 'text/jsonl', text: toJsonl(svc.log) }, onGet: null, reply: { status: 200, type: 'application/json', text: '{}' } }
  if (o.seed) w.store.seed(o.seed)
  w.transport = {
    async get (url, opts) {
      w.gets.push({ url, opts })
      if (w.onGet) await w.onGet(url)
      if (url === LOG_URL) return w.log
      return w.requests.get(url) ?? { status: 404, type: 'text/plain', text: 'not found' }
    },
    post (url, body, opts) {
      w.posts.push({ url, body, opts, at: w.clock.now, stored: w.store.peek(), closed: w.closeCalled === true })
      return Promise.resolve(typeof w.reply === 'function' ? w.reply(url, body) : w.reply)
    },
  }
  // a clock the test can take down: it records each reading after that, and throws
  const now = () => { if (w.clock.off) { w.clock.readOff = (w.clock.readOff ?? 0) + 1; throw new Error('clock offline') } return w.clock.now }
  w.holder = await createHolder({ store: w.store, keys: o.keys ?? keys, ...(o.crypto ? { crypto: o.crypto } : {}) }, { login: { transport: w.transport, now, appLink: APP }, ...(o.holder ?? {}) })
  /** a request of the service under `uri`, and the link that shows it */
  w.show = async (over = {}, opt = {}) => {
    // the address is taken before anything waits: two requests shown at once get two addresses
    const uri = `${ORIGIN}/r/${++w.shown}`
    const c = claims(opt.svc ?? svc, over)
    w.requests.set(uri, { status: 200, type: opt.type ?? REQUEST_MEDIA_TYPE, text: opt.text ?? await requestObject(opt.svc ?? svc, c, opt.sign ?? {}) })
    return `${APP}#client_id=${enc((opt.svc ?? svc).clientId)}&request_uri=${enc(uri)}`
  }
  return w
}
/** a stored state in which the person is logged into `svc` (as the confirmation will leave it) */
export const loggedIn = (svc, id = identity()) => {
  const r = admit({ services: {} }, serviceOf(svc.service), id)
  assert.equal(r.ok, true)
  return { ...emptyState(CODEC), logins: r.logins }
}
export const stored = (w) => w.store.peek()
export const journal = (w) => Object.keys(stored(w).acts)
const subtle = globalThis.crypto.subtle
/** the journal id of the decision about an attempt */
export const decisionIdOf = async (svc, state) => `gated:login:attempt:${await attemptKey(subtle, serviceOf(svc.service).scid, state)}`

/** A WebCrypto handle whose every call of `subtle` is announced to `onCall` first; the work is the platform's. */
export const watchedCrypto = (onCall) => {
  const real = globalThis.crypto
  const subtle = new Proxy(real.subtle, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { onCall(String(k)); return t[k](...a) } : t[k]) })
  return { subtle, getRandomValues: (x) => real.getRandomValues(x), randomUUID: () => real.randomUUID() }
}
