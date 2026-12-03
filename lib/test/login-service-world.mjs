// Shared by login-self.test.mjs and login-attempts.test.mjs: a service's keys from labels with a record of
// everything asked of them, the first entry of its log, and a store whose steps and reads a test can hold.
import assert from 'node:assert/strict'
import { create, toJsonl, webvh } from '../dist/did-log.js'
import { verifyService, serviceOf } from '../dist/login.js'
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
  const gate = { transact: null, after: null, read: null, transacts: 0, reads: 0 }
  return {
    gate,
    store: {
      transact: async (keys, change) => {
        gate.transacts++
        if (gate.transact) await gate.transact(keys)
        // `after` hears of every step that may have been written, one whose end is not known among them
        try { await store.transact(keys, change) } catch (e) { if (gate.after) await gate.after(keys, e); throw e }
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
