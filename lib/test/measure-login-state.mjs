#!/usr/bin/env node
// measure-login-state — what the logins slice (codec 7) costs as it grows.
// Not part of npm test. From lib/, after `npm run build`:
//
//   node test/measure-login-state.mjs
//
// For 10, 100 and 1000 services: the state of test/fixtures/state-v10.json
// plus N services, each with a real service log (webvh('dienst.example'),
// verified with verifyService) and a real identifier (a did:vh log under
// the keys of loginLogKey), written with admit alone. Printed per N: the
// size of encodeState in bytes; the median of 20 runs of encodeState and of
// decodeState; goesOn over the whole slice against a structural copy of it
// (no service shares a reference, so every service and every entry of its
// identifier is compared) and violations over the whole slice; and the
// median of 20 commits of a cheap human act (the own profile) by a holder
// over this state through the InMemoryStore, without and with the runtime
// check of the invariants. No deepEqual on these states.
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { createHolder, seedKeys, decodeState as decodeOpaque } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { decodeState, encodeState } from '../dist/internal.js'
import { serviceOf } from '../dist/login.js'
import { admit, goesOn, violations } from '../dist/login/state.js'
import { serviceLog, identityFor } from './fixtures/gen-state-v10.mjs'

const SIZES = [10, 100, 1000]
const RUNS = 20
const SEED = new Uint8Array(64).fill(0xa1)
const BASE = decodeState(readFileSync(new URL('./fixtures/state-v10.json', import.meta.url), 'utf8'))

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
const time = (fn) => { const t = performance.now(); fn(); return performance.now() - t }
const timeAsync = async (fn) => { const t = performance.now(); await fn(); return performance.now() - t }

/** N services with their identifiers, as admit writes them; built once for the largest N. */
async function servicesOf (n) {
  const keys = seedKeys(SEED)
  const out = []
  for (let i = 0; i < n; i++) {
    const { service } = await serviceLog(`measure ${i}`)
    out.push({ seen: serviceOf(service), identity: await identityFor(keys, service) })
  }
  return out
}

async function commitTimes (state, invariants) {
  const store = new InMemoryStore()
  if (!(await store.commit(null, decodeOpaque(encodeState(state)))).ok) throw new Error('seed commit')
  const h = await createHolder({ store, keys: seedKeys(SEED) }, { invariants })
  const times = []
  for (let i = 0; i < RUNS; i++) {
    const when = state.lastWhen + 1 + i
    times.push(await timeAsync(async () => {
      const r = await h.setProfile({ name: `A ${i}` }, { when, actId: `measure-${invariants ? 'i' : 'p'}-${i}` })
      if (!r.ok) throw new Error('setProfile ' + r.code)
    }))
  }
  return median(times)
}

const t0 = performance.now()
const all = await servicesOf(Math.max(...SIZES))
const built = performance.now() - t0
const rows = []
for (const n of SIZES) {
  let logins = BASE.logins
  for (const { seen, identity } of all.slice(0, n)) {
    const r = admit(logins, seen, identity)
    if (!r.ok) throw new Error('admit ' + r.why)
    logins = r.logins
  }
  const state = { ...BASE, logins }
  const text = encodeState(state)
  if (Object.keys(decodeState(text).logins.services).length !== n + Object.keys(BASE.logins.services).length) throw new Error('services lost')
  const copy = structuredClone(logins)
  const broken = goesOn(logins, copy).length + violations(copy).length
  if (broken !== 0) throw new Error('the slice breaks its rules')
  rows.push({
    n,
    bytes: Buffer.byteLength(text),
    encode: median(Array.from({ length: RUNS }, () => time(() => encodeState(state)))),
    decode: median(Array.from({ length: RUNS }, () => time(() => decodeState(text)))),
    goesOn: median(Array.from({ length: RUNS }, () => time(() => goesOn(logins, copy)))),
    violations: median(Array.from({ length: RUNS }, () => time(() => violations(copy)))),
    commit: await commitTimes(state, false),
    commitInv: await commitTimes(state, true),
  })
}

const ms = (x) => x.toFixed(2)
const head = ['services added', 'encodeState bytes', 'encode ms', 'decode ms', 'goesOn ms', 'violations ms', 'commit ms', 'commit ms (invariants)']
const body = rows.map((r) => [String(r.n), String(r.bytes), ms(r.encode), ms(r.decode), ms(r.goesOn), ms(r.violations), ms(r.commit), ms(r.commitInv)])
const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)))
const line = (cells) => '| ' + cells.map((c, i) => c.padStart(width[i])).join(' | ') + ' |'
console.log(`base: test/fixtures/state-v10.json (${Buffer.byteLength(encodeState(BASE))} bytes, ${Object.keys(BASE.logins.services).length} services); medians of ${RUNS} runs; Node ${process.version}`)
console.log(`building ${all.length} services with their identifiers took ${(built / 1000).toFixed(1)} s`)
console.log(line(head))
console.log('|' + width.map((w) => '-'.repeat(w + 2)).join('|') + '|')
for (const b of body) console.log(line(b))
