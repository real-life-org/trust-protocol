// Shared by login-self.test.mjs and login-attempts.test.mjs: a service's keys from labels with a record of
// everything asked of them, the first entry of its log, and a store whose steps and reads a test can hold.
import assert from 'node:assert/strict'
import { create, toJsonl, webvh } from '../dist/did-log.js'
import { createHash } from 'node:crypto'
import { vh } from '../dist/did-log.js'
import { verifyService, serviceOf, readLink, checkRequestObject, jwsSignWith } from '../dist/login.js'
import { memoryLoginStock } from '../dist/login/store.js'
import { createLoginService, LOGIN_PATHS } from '../dist/login/attempts.js'
import { keyOf, signerOf } from './did-log-fixture.mjs'

export const HOST = 'dienst.example'
export const T0 = Date.parse('2026-12-02T10:00:00Z')
export const iso = (ms) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')

/** The service's keys from labels, with a record of everything asked of them: 'update 1' for the capability, 'sign update 1' for a signature. */
export function keysOf (who = 'service') {
  const calls = []
  const hooks = { sign: null, key: null }
  const one = (role) => async (n) => {
    calls.push(`${role} ${n}`)
    if (hooks.key) await hooks.key(`${role} ${n}`)
    const s = signerOf(await keyOf(`${who} ${role} ${n}`))
    return { publicKey: s.publicKey, sign: async (bytes) => { calls.push(`sign ${role} ${n}`); if (hooks.sign) await hooks.sign(`${role} ${n}`); return s.sign(bytes) } }
  }
  return { keys: { update: one('update'), auth: one('auth') }, calls, hooks, signs: () => calls.filter((c) => c.startsWith('sign')) }
}
export const pub = async (label) => (await keyOf(label)).pubRaw

/** The first entry of a service's log, as its operator writes it. */
export async function genesisOf (who = 'service', time = iso(T0 - 60_000)) {
  const log = await create({ profile: webvh(HOST), updateKey: signerOf(await keyOf(`${who} update 0`)), next: [await pub(`${who} update 1`)], authKey: await pub(`${who} auth 0`), time })
  return { log, text: toJsonl(log), did: log[0].state.id }
}

/** A store whose steps and reads a test can hold: `gate.transact` and `gate.read` are awaited before each, `gate.after` after a step was written and before its caller hears of it. */
export function gated (store) {
  const gate = { transact: null, after: null, read: null, transacts: 0, reads: 0, writes: [] }
  return {
    gate,
    store: {
      transact: async (keys, change) => {
        gate.transacts++
        if (gate.transact) await gate.transact(keys)
        // `after` hears of every step that may have been written, one whose end is not known among them
        // (`writes` records what each run of a change handed the store: the keys of its rows)
        try { await store.transact(keys, (rows) => { const out = change(rows); gate.writes.push(Object.keys(out)); return out }) } catch (e) { if (gate.after) await gate.after(keys, e); throw e }
        if (gate.after) await gate.after(keys)
      },
      read: async (key) => { gate.reads++; if (gate.read) await gate.read(key); return store.read(key) },
      sweep: (prefix, now) => store.sweep(prefix, now),
    },
  }
}
/** A pause a test opens: `wait()` resolves once `open()` was called; `reached` resolves once someone waits. */
export function pause () {
  let open, arrived
  const opened = new Promise((r) => { open = r }), reached = new Promise((r) => { arrived = r })
  return { wait: () => { arrived(); return opened }, open, reached }
}

export const SELF = (g) => `login/${encodeURIComponent('decentralized_identifier:' + g.did)}/self`
/** What a wallet makes of the log served: verified at T0 as the log of the DID. */
export async function served (service, g, now = T0) {
  const check = await verifyService(g.did, await service.didLog(), new Date(now))
  assert.equal(check.ok, true, check.reason)
  return serviceOf(check.service)
}
export const settled = (p) => { const s = { done: false }; p.then(() => { s.done = true }, () => { s.done = true }); return s }
export const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

// ── the whole service (login/attempts) ──────────────────────────────────
export const APP = 'https://wallet.example/login'
export const ORIGIN = `https://${HOST}`
export const S0 = Math.floor(T0 / 1000)

/** One instance of the whole service on a stock, with its own record of keys and random bytes, its clock and its gate. */
export function instance (g, stock, o = {}) {
  const k = o.keysOf ?? keysOf(o.who)
  const clock = o.clock ?? { now: T0 }
  const s = gated(stock.connect())
  const drawn = []
  let n = o.seed ?? 0
  const random = o.random ?? ((bytes) => { drawn.push(bytes); const b = new Uint8Array(bytes); new DataView(b.buffer).setUint32(0, ++n); b[15] = o.tag ?? 0; return b })
  const options = { did: g.did, keys: k.keys, now: () => (typeof clock.now === 'function' ? clock.now() : clock.now), store: s.store, profile: vh, random, appLink: APP, name: 'Dienst', ...(o.limit !== undefined ? { limit: o.limit } : {}) }
  return { service: createLoginService(options), k, clock, gate: s.gate, drawn, options }
}
export const scope = (g) => SELF(g).slice(0, -'self'.length)
export const rowsOf = async (stock, g, started) => {
  const raw = stock.connect()
  const attempt = await raw.read(`${scope(g)}attempt/${started.state}`)
  return { attempt, nonce: attempt && await raw.read(`${scope(g)}nonce/${attempt.nonce}`), request: attempt && await raw.read(`${scope(g)}request/${attempt.requestId}`), try: await raw.read(`${scope(g)}try/${started.attempt}`), started: await raw.read(`${scope(g)}started`) }
}
/** What a wallet makes of a link at a time: the link read, the request fetched, checked against the log served. Its claims, or why not. */
export async function wallet (service, g, started, now) {
  const link = readLink(started.link, APP)
  if (!link.ok) return { error: `link: ${link.reason}` }
  if (link.requestUri !== started.requestUri || !link.requestUri.startsWith(ORIGIN + LOGIN_PATHS.request)) return { error: 'the link names another request' }
  const jwt = await service.requestObject(link.requestUri.slice((ORIGIN + LOGIN_PATHS.request).length))
  if (jwt === null) return { error: 'the request is not served' }
  const log = await verifyService(g.did, await service.didLog(), new Date(now))
  if (!log.ok) return { error: `log: ${log.reason}` }
  if (log.deactivated) return { error: 'the service is deactivated' }
  const check = await checkRequestObject(jwt, { clientId: link.clientId, service: log.service, nowS: Math.floor(now / 1000) })
  return check.ok ? { claims: check.claims, head: serviceOf(log.service).head } : { error: `request: ${check.reason}` }
}
export const opened = async (o = {}) => { const g = await genesisOf(), stock = memoryLoginStock(), a = instance(g, stock, o); await a.service.open({ log: g.text }); a.k.calls.length = 0; a.gate.transacts = 0; return { g, stock, a } }

/** The bytes the test's random source answers at its n-th call (with the instance's tag). */
export const drawnBytes = (n, tag = 0) => { const b = new Uint8Array(16); new DataView(b.buffer).setUint32(0, n); b[15] = tag; return b }
/** The id a start makes of 16 bytes and a serial: their SHA-256 with the kind, cut to 16 bytes (login/attempts `draw`). */
export const madeId = (kind, serial, bytes) => createHash('sha256').update(`login ${kind} ${serial} `).update(bytes).digest().subarray(0, 16).toString('base64url')

/** A person's wallet toward a service: the answer it posts for a started attempt, as the fields of the form. */
export async function answerOf (service, g, started, person, o = {}) {
  const w = await wallet(service, g, started, o.now ?? T0)
  if (w.error) throw new Error(`the wallet does not take the link: ${w.error}`)
  const did = person.log[0].state.id, head = person.log[person.log.length - 1].versionId
  const iat = Math.floor((o.now ?? T0) / 1000)
  const claims = { iss: did, sub: did, aud: 'decentralized_identifier:' + g.did, nonce: w.claims.nonce, iat, exp: iat + 300, ...(o.claims ?? {}) }
  const token = await jwsSignWith({ typ: 'JWT', kid: `${did}?versionId=${head}#key-1` }, claims, signerOf(o.key ?? person.auth).sign)
  return { state: started.state, id_token: token, did_log: person.log.map((e) => JSON.stringify(e) + '\n').join('') }
}
