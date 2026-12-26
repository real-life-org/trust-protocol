#!/usr/bin/env node
// resume, step 3 (acks still unsent): the effect cache is copied only at
// an assignment, and whether resume changed it is decided by whether an
// assignment happened, not by canonicalising the whole cache twice. Two
// tests: the canonicalisation one resume does with one held and one
// future ack does not grow with the number of effects; and over generated
// stocks and clocks, resume does exactly what the loop it replaced did
// (that loop is kept below as the reference, verbatim but for its inputs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEngine, ENGINE_DEFAULTS } from '../dist/engine.js'
import { seedKeys, CODEC, jcs } from '../dist/index.js'
import { InMemoryStore, scriptedEntropy, emptyState } from '../dist/testing.js'
import { ACK_TYPE } from '../dist/ack.js'

const keys = seedKeys(new Uint8Array(64).fill(3))
const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc'
const OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'
const T0 = Date.parse('2026-10-14T12:00:00Z')
const H = ENGINE_DEFAULTS.horizonMs
const DAY = 86_400_000
const REASONS = ['offline', 'transport-unreachable', 'carrier-refused-retriable']

const ack = (i, fields) => ({
  digest: `uAck${i}`, envelope: { rkid: KA, epk: `e${i}`, nonce: `n${i}`, ciphertext: 'c'.repeat(160) + i },
  threadId: `t${i}`, recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, at: T0, attempt: 1, sent: false, ...fields,
})

/** A store holding `effects` at lastWhen, counting begun commits. */
const seeded = async (effects, lastWhen = T0) => {
  const store = new InMemoryStore()
  const s = emptyState(CODEC)
  s.lastWhen = lastWhen
  s.effects = effects
  assert.equal((await store.commit(null, s)).ok, true)
  const commit = store.commit.bind(store)
  store.commits = 0
  store.commit = (v, next) => { store.commits++; return commit(v, next) }
  return store
}
const engineOn = (store, retry) => createEngine({ store, keys, entropy: scriptedEntropy({}), ...(retry ? { retry } : {}) }, [])

/** The characters JSON.stringify writes while `fn` runs (jcs writes every key and leaf through it). */
const countingStringified = async (fn) => {
  const stringify = JSON.stringify
  let n = 0
  JSON.stringify = function (...args) {
    const r = stringify.apply(this, args)
    if (typeof r === 'string') n += r.length
    return r
  }
  try { await fn() } finally { JSON.stringify = stringify }
  return n
}

test('resume: one held and one future unsent ack do not make resume canonicalise the effect cache — the cost does not grow with the stock', async () => {
  const cost = async (n) => {
    const effects = {}
    for (let i = 0; i < n - 2; i++) effects[`uE${String(i).padStart(5, '0')}`] = { ack: ack(i, { sent: true, sentBy: 'accepted' }), expiresAt: T0 + 30 * DAY }
    effects.uHeld = { ack: ack('h', { held: 'offline' }), expiresAt: T0 + 30 * DAY }
    effects.uLater = { ack: ack('l', { attempt: 2, nextAttemptAt: T0 + 60_000 }), expiresAt: T0 + 30 * DAY }
    const store = await seeded(effects)
    const e = await engineOn(store)
    await e.snapshot()
    let r
    const chars = await countingStringified(async () => { r = await e.resume(T0) })
    assert.deepEqual([r.outbound.length, r.events.length, r.nextDueAt], [0, 0, T0 + 60_000], 'nothing released; the future ack is next')
    assert.equal(store.commits, 0, 'nothing to commit')
    return chars
  }
  const small = await cost(10)
  const large = await cost(1000)
  assert.ok(large <= small, `characters canonicalised by one resume: ${small} at N = 10, ${large} at N = 1,000`)
})

// ── the reference: step 3 of resume as it stood before (lib 0.51.0) ────

const dueAt = (when, delay) => {
  const d = Number.isNaN(delay) ? 0 : Math.max(0, Math.ceil(delay))
  return Math.min(when + d, Number.MAX_SAFE_INTEGER)
}
const ackOutbound = (a, attempt) => structuredClone({ digest: a.digest, envelope: a.envelope, type: ACK_TYPE, threadId: a.threadId, recipient: a.recipient, attempt })

/** The loop as it was, on an effect cache alone: the cache after it, the release list, the due times, and whether it replaced the cache. */
function step3Before (curEffects, when, p) {
  const dues = []
  const due = (t) => dues.push(t)
  const cur = { effects: curEffects }
  let changed = false
  const release = []
  let effects = null
  for (const d of Object.keys(cur.effects).sort()) {
    const a = cur.effects[d].ack
    if (!a || a.sent) continue
    const expiry = Math.min(a.at + p.horizonMs, Number.MAX_SAFE_INTEGER)
    effects ??= { ...cur.effects }
    if (when >= expiry) {
      const { nextAttemptAt: _, held: _h, ...rest } = a
      effects[d] = { ...cur.effects[d], ack: { ...rest, sent: true, sentBy: 'horizon' } }
      continue
    }
    due(expiry)
    if (a.held !== undefined) continue
    if (a.nextAttemptAt !== undefined && a.nextAttemptAt > when) { due(a.nextAttemptAt); continue }
    const attempt = a.attempt + 1
    const nextAttemptAt = dueAt(when, p.backoff(attempt))
    effects[d] = { ...cur.effects[d], ack: { ...a, attempt, nextAttemptAt } }
    release.push(ackOutbound(a, attempt))
    due(nextAttemptAt)
  }
  if (effects && jcs(effects) !== jcs(cur.effects)) { cur.effects = effects; changed = true }
  return { effects: cur.effects, release, dues, changed }
}

// ── generated stocks and clocks ────────────────────────────────────────

const prng = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const KINDS = ['none', 'sent', 'due', 'due-now', 'future', 'held', 'at-horizon', 'past-horizon']

/** One generated scenario: a clock, a retry policy, and a stock of effects of every kind. */
const scenario = (rnd) => {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)]
  const int = (n) => Math.floor(rnd() * n)
  const policies = [
    { name: 'default', retry: undefined, p: { horizonMs: H, backoff: ENGINE_DEFAULTS.backoff } },
    { name: 'zero', retry: { backoff: () => 0, horizonMs: 3 * DAY }, p: { horizonMs: 3 * DAY, backoff: () => 0 } },
    { name: 'fractional', retry: { backoff: (n) => n * 1.5, horizonMs: 2 * DAY }, p: { horizonMs: 2 * DAY, backoff: (n) => n * 1.5 } },
  ]
  const pol = pick(policies)
  const hz = pol.p.horizonMs
  const lastWhen = T0
  const when = T0 + pick([0, 0, 1, int(hz), hz + int(DAY)])
  const effects = {}
  const n = int(7)
  for (let i = 0; i < n; i++) {
    const kind = pick(KINDS)
    const extra = {}
    if (rnd() < 0.3) { extra.answers = 1 + int(3); if (rnd() < 0.5) extra.due = [{ n: extra.answers }] }
    const attempt = 1 + int(5)
    let a
    switch (kind) {
      case 'none': a = null; break
      case 'sent': a = ack(i, { sent: true, sentBy: pick(['accepted', 'failed', 'horizon']), attempt, ...(rnd() < 0.3 ? { nextAttemptAt: when + int(DAY) } : {}), ...extra }); break
      case 'due': a = ack(i, { at: when - int(hz), attempt, ...(rnd() < 0.5 ? { nextAttemptAt: when - int(hz / 2) } : {}), ...extra }); break
      case 'due-now': a = ack(i, { at: when - int(hz), attempt, nextAttemptAt: when, ...extra }); break
      case 'future': a = ack(i, { at: when - int(hz), attempt, nextAttemptAt: when + 1 + int(DAY), ...extra }); break
      case 'held': a = ack(i, { at: when - int(hz), attempt, held: pick(REASONS), ...(rnd() < 0.5 ? { nextAttemptAt: when + int(2 * DAY) - DAY } : {}), ...extra }); break
      case 'at-horizon': a = ack(i, { at: when - hz, attempt, ...(rnd() < 0.5 ? { held: pick(REASONS) } : {}), ...(rnd() < 0.5 ? { nextAttemptAt: when + int(DAY) } : {}), ...extra }); break
      case 'past-horizon': a = ack(i, { at: when - hz - 1 - int(DAY), attempt, ...(rnd() < 0.5 ? { held: pick(REASONS) } : {}), ...(rnd() < 0.5 ? { nextAttemptAt: when - int(DAY) } : {}), ...extra }); break
    }
    if (a && a.at < 0) a.at = 0
    if (a && a.nextAttemptAt !== undefined && a.nextAttemptAt < 0) a.nextAttemptAt = 0
    effects[`u${pick(['A', 'B', 'C'])}${i}`] = { ack: a, expiresAt: pick([when + 1 + int(30 * DAY), when, when - 1, T0 + 40 * DAY]) }
  }
  return { pol, lastWhen, when, effects, kinds: n }
}

test('resume: over generated stocks of effects and clocks, the returned value, release, next due time, events, commit and stored state are those of the loop it replaced', async () => {
  const rnd = prng(0x5eed)
  let assigned = 0, quiet = 0, committed = 0
  for (let k = 0; k < 300; k++) {
    const sc = scenario(rnd)
    const label = `scenario ${k}: ${JSON.stringify({ policy: sc.pol.name, when: sc.when - T0 })}`
    const store = await seeded(structuredClone(sc.effects), sc.lastWhen)
    const before = (await store.read()).state
    const e = await engineOn(store, sc.pol.retry)
    const seen = []
    e.subscribe?.((c) => seen.push(...c.events))
    const r = await e.resume(sc.when)
    const ref = step3Before(before.effects, sc.when, sc.p ?? sc.pol.p)
    // the next due time: step 3's dues and the expiry work tick does (nothing else is in these stocks), a second on
    // where some of it is over
    const ex = Object.values(ref.effects).map((x) => (x.expiresAt > sc.when ? x.expiresAt : sc.when + 1000))
    const all = [...ref.dues, ...ex]
    const nextDueAt = all.length ? Math.min(...all) : undefined
    const commits = ref.changed || sc.when !== sc.lastWhen ? 1 : 0
    assert.equal(r.nextDueAt, nextDueAt, `${label}: nextDueAt`)
    assert.equal(r.events.length, 0, `${label}: events`)
    assert.equal(seen.length, 0, `${label}: announced events`)
    assert.equal(jcs(r.outbound), jcs(ref.release), `${label}: released, in order`)
    assert.equal(store.commits, commits, `${label}: commits`)
    const after = (await store.read()).state
    const expected = commits ? { ...before, effects: ref.effects, lastWhen: sc.when, commitSeq: String(BigInt(before.commitSeq) + 1n) } : before
    assert.equal(jcs(after), jcs(expected), `${label}: stored state`)
    if (ref.changed) assigned++
    else if (ref.release.length === 0 && Object.values(before.effects).some((x) => x.ack && !x.ack.sent)) quiet++
    if (commits) committed++
  }
  // the generator reaches every branch: an assignment, unsent acks with none, and both commit outcomes
  assert.ok(assigned > 30 && quiet > 30 && committed > 30 && committed < 300, JSON.stringify({ assigned, quiet, committed }))
})
