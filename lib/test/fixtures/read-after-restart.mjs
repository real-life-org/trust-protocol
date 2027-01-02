#!/usr/bin/env node
// A holder opened in a process of its own over a stored state, resumed once: what a restart is for what a process
// remembers (the readings of the kept probes, continuity-mapping.ts `NamesMemo`). Prints what the resume cost in
// MACs and what it left. Arguments: the file of the state (JSON), the seed fill, the time, the library (`this` or
// `0.53`, the published one, which does not know `for` on the duty), and optionally the rkid of a key the key
// provider does not give out (`unknown`) and a second time to resume at, whose MACs are counted apart.
import { readFileSync } from 'node:fs'
const [file, fill, when, lib = 'this', withheld = '', then = ''] = process.argv.slice(2)
const L = lib === 'this'
  ? { ...(await import('../../dist/index.js')), ...(await import('../../dist/testing.js')) }
  : { ...(await import('rltp-0-53')), ...(await import('rltp-0-53/testing')) }
const S = globalThis.crypto.subtle
const calls = { sign: 0 }
const subtle = new Proxy(S, { get: (o, k) => (typeof o[k] !== 'function' ? o[k] : (...x) => { if (k === 'sign') calls.sign++; return o[k](...x) }) })
const store = new L.InMemoryStore()
await store.commit(null, JSON.parse(readFileSync(file, 'utf8')))
const own = L.seedKeys(new Uint8Array(64).fill(Number(fill)))
const keys = new Proxy(own, { get: (o, k) => (k === 'agree' ? (rkid, ...x) => (rkid === withheld ? Promise.resolve({ status: 'unknown' }) : o.agree(rkid, ...x)) : typeof o[k] === 'function' ? o[k].bind(o) : o[k]) })
const h = await L.createHolder({ store, keys, crypto: { subtle, getRandomValues: (x) => globalThis.crypto.getRandomValues(x), randomUUID: () => globalThis.crypto.randomUUID() } }, { modules: [L.continuityTestModule], invariants: true })
const r = await h.resume(Number(when))
const first = calls.sign
const second = then === '' ? null : await h.resume(Number(then))
const s = (await store.read()).state
process.stdout.write(JSON.stringify({ sign: first, signThen: calls.sign - first, nextDueAtThen: second === null ? null : second.nextDueAt ?? null, nextDueAt: r.nextDueAt ?? null, outbound: r.outbound.length, duty: s.duties.recognition ?? null, probes: s.recognition.register.facts.probes, owed: Object.keys(s.recognition.register.facts.owed).sort() }))
