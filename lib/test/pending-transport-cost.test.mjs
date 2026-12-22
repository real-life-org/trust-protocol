#!/usr/bin/env node
// pending-transport-cost: holder.pendingTransport finds the effect of each
// ack digest through a lookup built once per call, not by a scan of all
// effects per ack (acks times effects), with exactly the entries, in the
// order, it named before (Delivery RLTP-DEL-6120, 6330, 6335).
//
// 1. An oracle: `reference` below re-states the transport set as the engine
//    formed it with the scan. Every state the transport tests
//    (transport-custody, transport-interleavings, delivery-held) commit to an
//    InMemoryStore, and every state the delta stock's hub commits in its
//    scenarios, is opened by a fresh holder (with the default horizon and
//    with a horizon of one day); after its resume its pendingTransport is
//    compared with the reference over the engine's snapshot, at `when`
//    values around every deadline in it (before lastWhen, at and past each
//    notAfter, the horizon, an effect's expiresAt, each nextAttemptAt). The
//    three test files export no drivers: the setup runs each in a child
//    process with record-commits.mjs preloaded, which records the states
//    there, so the recording does not depend on this file's name filter and
//    no hook lives in this process.
// 2. Two effects carrying an ack of one digest: the engine never makes them
//    (an ack document names the received document's digest as `ref`, and
//    the effect is kept under that digest), but the codec accepts such a
//    state. The first effect in the enumeration order of the engine's state
//    answers for the digest, in the view and at the gate.
// 3. A guard that the quadratic scan does not come back: the time of
//    pendingTransport at 10·N unsent acks is less than 30 times the time at
//    N (the scan gave about 100, the lookup about 10). Two sizes prove no
//    bound; the sorts of the outbox and the effect keys stay n log n.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHolder, seal, iso, seedKeys } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { sha256Hex } from '../dist/sha256.js'
import { ENGINE_DEFAULTS } from '../dist/engine.js'
import { side, stateOf, noteModule, NOTE, ACK, T0, DAY } from './pair-fixture.mjs'
import { stocks, SCENARIOS, seedOf, HUB } from './delta-stock.mjs'

// ── the reference: the transport set as formed before the change ──────

const refTrias = (it) => {
  for (let i = it.history.length - 1; i >= 0; i--) if (it.history[i].status !== 'awaiting-transport') return it.history[i].status
  return 'submitted'
}
const refHeld = (it) => refTrias(it) === 'accepted' && it.history.some((s) => s.status === 'accepted' && s.held === true)
const refNotAfter = (it, horizonMs) => {
  if (!it.history.length || refHeld(it)) return null
  const expiry = Math.min(it.history[0].at + horizonMs, Number.MAX_SAFE_INTEGER)
  return it.expiresAt !== undefined ? Math.min(it.expiresAt, expiry) : expiry
}
function refEntryOf (state, kind, digest, when, horizonMs, resend) {
  if (kind === 'document') {
    if (!Object.hasOwn(state.outbox, digest)) return null
    const it = state.outbox[digest]
    if (it.adopted === true) return null
    if (refTrias(it) !== 'submitted') return null
    const notAfter = refNotAfter(it, horizonMs)
    if (notAfter === null || when >= notAfter) return null
    const last = it.history[it.history.length - 1]
    return structuredClone({
      digest, kind, envelope: it.envelope, type: it.type, threadId: it.threadId, recipient: it.recipient, attempt: it.attempt, since: it.history[0].at, notAfter,
      ...(last.status === 'awaiting-transport' ? { held: last.reason } : it.nextAttemptAt !== undefined ? { nextAttemptAt: it.nextAttemptAt } : {}),
    })
  }
  // the scan: the first effect, in the enumeration order of `effects`, whose ack has the digest
  for (const d of Object.keys(state.effects)) {
    const a = state.effects[d].ack
    if (a === null || a.digest !== digest) continue
    if (resend !== undefined) {
      if (a.answerDue !== true || a.answers !== resend || when >= state.effects[d].expiresAt) return null
      return structuredClone({
        digest, kind, envelope: a.envelope, type: ACK, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at,
        notAfter: state.effects[d].expiresAt, resend,
      })
    }
    const notAfter = Math.min(a.at + horizonMs, Number.MAX_SAFE_INTEGER)
    if (a.sent || when >= notAfter) return null
    return structuredClone({
      digest, kind, envelope: a.envelope, type: ACK, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at, notAfter,
      ...(a.held !== undefined ? { held: a.held } : a.nextAttemptAt !== undefined ? { nextAttemptAt: a.nextAttemptAt } : {}),
    })
  }
  return null
}
function reference (state, when, horizonMs) {
  const out = []
  const order = Object.keys(state.outbox).sort((a, b) =>
    ((state.outbox[a].nextAttemptAt ?? 0) - (state.outbox[b].nextAttemptAt ?? 0)) || (a < b ? -1 : a > b ? 1 : 0))
  for (const d of order) {
    const e = refEntryOf(state, 'document', d, when, horizonMs)
    if (e) out.push(e)
  }
  for (const d of Object.keys(state.effects).sort()) {
    const a = state.effects[d].ack
    if (a === null) continue
    const e = refEntryOf(state, 'ack', a.digest, when, horizonMs)
    if (e) out.push(e)
  }
  for (const d of Object.keys(state.effects).sort()) {
    const a = state.effects[d].ack
    if (a === null || a.answerDue !== true) continue
    const e = refEntryOf(state, 'ack', a.digest, when, horizonMs, a.answers)
    if (e) out.push(e)
  }
  return out
}

// ── the states: recorded while the transport tests run ─────────────────

const A = await side(0x07, 0x03)
const B = await side(0x09, 0x05)
const PRODUCERS = ['transport-custody.test.mjs', 'transport-interleavings.test.mjs', 'delivery-held.test.mjs']
/** Run one transport test file in a process of its own with record-commits.mjs preloaded: its exit code and the
 *  states it recorded. Its tests run there, apart from this file's runner and its name filter. */
function produce (dir, file) {
  const to = join(dir, file + '.jsonl')
  writeFileSync(to, '')
  const env = { ...process.env, RECORD_COMMITS: to }
  // the child runs its tests itself, not as a subtest reporting to this runner
  delete env.NODE_TEST_CONTEXT
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('./record-commits.mjs', import.meta.url)), fileURLToPath(new URL('./' + file, import.meta.url))], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (b) => { err = (err + b).slice(-4000) })
    child.on('error', reject)
    child.on('close', (code) => {
      const lines = readFileSync(to, 'utf8').split('\n').filter((l) => l.length)
      resolve({ file, code, err, states: lines.map((l) => JSON.parse(l)) })
    })
  })
}
/** The recording runs, each green and with states, or nothing at all: a producer that failed (even after it
 *  recorded) or recorded nothing makes the recording unfit, and the setup throws. Judged here, in the awaited
 *  setup, so that every test of this file stands on it under any name filter. */
function fit (runs) {
  for (const run of runs) {
    if (run.code !== 0) throw new Error(`${run.file} failed in its recording run (exit ${run.code}):\n${run.err}`)
    if (run.states.length === 0) throw new Error(`${run.file} recorded no state`)
  }
  return runs
}
const runs = fit(await (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pending-transport-cost-'))
  try { return await Promise.all(PRODUCERS.map((f) => produce(dir, f))) } finally { rmSync(dir, { recursive: true, force: true }) }
})())
/** distinct states by what the transport set reads (outbox, effects, lastWhen), each with what opens it */
const recorded = new Map()
for (const run of runs) {
  for (const { side: s, state } of run.states) {
    const key = sha256Hex(jcs({ o: state.outbox, e: state.effects, w: state.lastWhen }))
    if (!recorded.has(key)) recorded.set(key, { state, keys: s === 'A' ? A.keys : B.keys, modules: () => [noteModule()], from: run.file })
  }
}

test('the recording is judged in the setup: a producer that failed after recording, or recorded nothing, makes it unfit', () => {
  // the setup above already passed `fit` for the real runs; here the rule itself, on each way to be unfit
  const good = { file: 'a.test.mjs', code: 0, err: '', states: [{}] }
  assert.equal(fit([good, good]).length, 2)
  assert.throws(() => fit([good, { ...good, file: 'b.test.mjs', code: 7 }]), /b\.test\.mjs failed in its recording run \(exit 7\)/)
  assert.throws(() => fit([good, { ...good, file: 'b.test.mjs', code: null }]), /failed in its recording run/)
  assert.throws(() => fit([{ ...good, file: 'c.test.mjs', states: [] }, good]), /c\.test\.mjs recorded no state/)
  for (const run of runs) assert.ok(run.code === 0 && run.states.length > 0)
  console.log(`# recorded: ${runs.map((r) => `${r.file} ${r.states.length}`).join(', ')}; ${recorded.size} distinct`)
})

/** the `when` values around every deadline of `s` under `horizonMs`: one before, at, one after; at most `cap`, evenly picked */
function whensOf (s, horizonMs, cap = 16) {
  const at = new Set([s.lastWhen - 1, s.lastWhen])
  const around = (t) => { if (Number.isFinite(t)) for (const x of [t - 1, t, t + 1]) at.add(x) }
  for (const it of Object.values(s.outbox)) {
    if (it.history.length) around(it.history[0].at + horizonMs)
    around(it.expiresAt); around(it.nextAttemptAt)
  }
  for (const e of Object.values(s.effects)) {
    around(e.expiresAt)
    if (e.ack) { around(e.ack.at + horizonMs); around(e.ack.nextAttemptAt) }
  }
  const all = [...at].filter((t) => t >= 0 && t <= Number.MAX_SAFE_INTEGER).sort((x, y) => x - y)
  if (all.length <= cap) return all
  return Array.from({ length: cap }, (_, i) => all[Math.round(i * (all.length - 1) / (cap - 1))])
}

const counts = { states: 0, compared: 0, entries: 0, heldAck: 0, sentAck: 0, retryAck: 0, answerDue: 0, resendEntry: 0, heldDoc: 0, retryDoc: 0, beforeLastWhen: 0, pastAckNotAfter: 0, pastEffectExpiry: 0, pastDocNotAfter: 0, failedResume: 0 }

/** a fresh holder over `state` under `horizonMs`: after its resume, its view at every `when` is the reference's over the stored state */
async function compare (rec, horizonMs) {
  const store = new InMemoryStore()
  await store.commit(null, structuredClone(rec.state))
  const h = await createHolder({ store, keys: rec.keys, retry: { horizonMs, backoff: ENGINE_DEFAULTS.backoff } }, { modules: rec.modules() })
  try { await h.resume(rec.state.lastWhen) } catch { counts.failedResume++; return }
  // the state as the engine holds it (decoded: its enumeration order is the engine's, not the store's)
  const { state: s, commitSeq } = await h.snapshot()
  counts.states++
  const acks = Object.values(s.effects).map((e) => e.ack).filter((a) => a !== null)
  if (acks.some((a) => a.held !== undefined)) counts.heldAck++
  if (acks.some((a) => a.sent)) counts.sentAck++
  if (acks.some((a) => !a.sent && a.held === undefined && a.nextAttemptAt !== undefined)) counts.retryAck++
  if (acks.some((a) => a.answerDue === true)) counts.answerDue++
  const items = Object.values(s.outbox)
  if (items.some((it) => it.history.length && it.history[it.history.length - 1].status === 'awaiting-transport')) counts.heldDoc++
  if (items.some((it) => refTrias(it) === 'submitted' && it.nextAttemptAt !== undefined)) counts.retryDoc++
  for (const when of whensOf(s, horizonMs)) {
    const v = await h.pendingTransport(when)
    assert.equal(v.ok, true)
    assert.equal(v.commitSeq, commitSeq)
    const at = Math.max(when, s.lastWhen)
    assert.equal(v.at, at)
    const want = jcs(reference(s, at, horizonMs))
    const got = jcs(v.entries)
    // strings, not deepEqual (large values): the first difference, short
    if (got !== want) {
      let i = 0
      while (i < got.length && got[i] === want[i]) i++
      assert.fail(`${rec.from}, horizon ${horizonMs}, when ${when}: the view differs from the reference at ${i}: …${got.slice(Math.max(0, i - 80), i + 80)}… vs …${want.slice(Math.max(0, i - 80), i + 80)}…`)
    }
    counts.compared++
    counts.entries += v.entries.length
    if (v.entries.some((e) => e.resend !== undefined)) counts.resendEntry++
    if (when < s.lastWhen) counts.beforeLastWhen++
    if (acks.some((a) => !a.sent && at >= a.at + horizonMs)) counts.pastAckNotAfter++
    if (Object.values(s.effects).some((e) => e.ack?.answerDue === true && at >= e.expiresAt)) counts.pastEffectExpiry++
    if (items.some((it) => refTrias(it) === 'submitted' && refNotAfter(it, horizonMs) !== null && at >= refNotAfter(it, horizonMs))) counts.pastDocNotAfter++
  }
  await h.close()
}

test('pendingTransport is the reference over every state the transport tests commit, at every deadline', async () => {
  const recs = [...recorded.values()]
  assert.ok(recs.length > 500, `only ${recs.length} states recorded`)
  for (const rec of recs) for (const horizonMs of [ENGINE_DEFAULTS.horizonMs, DAY]) await compare(rec, horizonMs)
  // the oracle covered every kind of entry and every deadline
  for (const k of ['heldAck', 'sentAck', 'retryAck', 'answerDue', 'resendEntry', 'heldDoc', 'retryDoc', 'beforeLastWhen', 'pastAckNotAfter', 'pastEffectExpiry', 'pastDocNotAfter']) {
    assert.ok(counts[k] > 0, `no comparison with ${k}: ${JSON.stringify(counts)}`)
  }
  assert.equal(counts.failedResume, 0, JSON.stringify(counts))
  console.log(`# transport tests: ${recs.length} states, ${JSON.stringify(counts)}`)
})

test('pendingTransport is the reference over every state the delta stock\'s hub commits in its scenarios', async () => {
  for (const k of Object.keys(counts)) counts[k] = 0
  const keys = seedKeys(seedOf(HUB))
  const hub = new Map()
  for await (const stock of stocks([3])) {
    hub.set('stock', { state: stock.hub, keys, modules: () => [], from: 'delta stock' })
    for (const [name, run] of Object.entries(SCENARIOS)) {
      for (const c of await run(stock)) {
        const key = sha256Hex(jcs({ o: c.next.outbox, e: c.next.effects, w: c.next.lastWhen }))
        if (!hub.has(key)) hub.set(key, { state: c.next, keys, modules: () => [], from: `delta stock, ${name}` })
      }
    }
  }
  assert.ok(hub.size > 10, `only ${hub.size} states`)
  for (const rec of hub.values()) for (const horizonMs of [ENGINE_DEFAULTS.horizonMs, DAY]) await compare(rec, horizonMs)
  assert.equal(counts.failedResume, 0, JSON.stringify(counts))
  assert.ok(counts.heldAck > 0 && counts.retryAck > 0 && counts.sentAck > 0, JSON.stringify(counts))
  console.log(`# delta stock: ${hub.size} states, ${JSON.stringify(counts)}`)
})

// ── states with unsent acks, from the engine's own receive ─────────────

/** B's state after receiving `m` notes from A through the engine: m effects, each with an unsent ack */
async function received (m) {
  const store = new InMemoryStore()
  await store.commit(null, stateOf(B, A))
  const h = await createHolder({ store, keys: B.keys }, { modules: [noteModule()] })
  await h.resume(T0)
  for (let i = 0; i < m; i++) {
    const when = T0 + 1000 + i * 1000
    const doc = { id: randomUUID(), type: NOTE, issuer: A.anchor, recipient: B.anchor, threadId: randomUUID(), issuedAt: iso(when), payload: { text: 'n' + i } }
    const r = await h.receive(await seal(doc, B.keyAgreement), when)
    assert.equal(r.disposition, 'unique')
  }
  await h.close()
  return (await store.read()).state
}
/** a holder over `state` with its effects as given (enumeration order kept), resumed */
async function holderOver (state) {
  const store = new InMemoryStore()
  await store.commit(null, state)
  const h = await createHolder({ store, keys: B.keys }, { modules: [noteModule()] })
  await h.resume(state.lastWhen)
  return { h, store }
}

const base = await received(30)

test('two effects with an ack of one digest: the codec accepts the state; the first effect in the enumeration order of the engine\'s state answers for the digest, in the view and at the gate', async () => {
  // the engine makes no such pair: an ack names the document it acknowledges, kept under that digest
  const keys = Object.keys(base.effects)
  assert.equal(new Set(keys.map((d) => base.effects[d].ack.digest)).size, keys.length)
  const [d1, d2] = keys.slice(0, 2)
  const e1 = base.effects[d1]
  const e2 = base.effects[d2]
  const one = () => ({ ...e1, ack: { ...e1.ack, held: 'offline' } })
  const due = { ...e2, ack: { ...e2.ack, digest: e1.ack.digest, answers: 1, answerDue: true } }
  // two keys that sort next to each other; stored in the other order: the engine holds the state as it
  // decodes it, in canonical order, so the stored order does not decide
  const [k1, k2] = [d1 + 'a', d1 + 'z']
  const holding = async (first, second) => {
    const effects = { [k2]: second, [k1]: first }
    for (const d of keys.slice(2)) effects[d] = base.effects[d]
    const o = await holderOver({ ...structuredClone(base), effects: structuredClone(effects) })
    const { state: s } = await o.h.snapshot()
    assert.deepEqual(Object.keys(s.effects).filter((d) => d === k1 || d === k2), [k1, k2])
    const v = await o.h.pendingTransport(s.lastWhen)
    assert.equal(jcs(v.entries), jcs(reference(s, s.lastWhen, ENGINE_DEFAULTS.horizonMs)))
    return { h: o.h, s, shared: v.entries.filter((e) => e.digest === e1.ack.digest) }
  }
  // the first holds the held ack: both effects name it, twice; the second's answer due is no entry, the first has none
  const a = await holding(one(), due)
  assert.deepEqual(a.shared.map((e) => [e.held ?? null, e.resend ?? null]), [['offline', null], ['offline', null]])
  for (const e of a.shared) assert.equal(jcs(e.envelope), jcs(e1.ack.envelope))
  assert.equal(await a.h.mayHandOver(a.shared[0], a.s.lastWhen), true)
  await a.h.close()
  // the first holds the ack with its answer due: both effects name it, and its answer is an entry
  const b = await holding(due, one())
  assert.deepEqual(b.shared.map((e) => [e.held ?? null, e.resend ?? null]), [[null, null], [null, null], [null, 1]])
  for (const e of b.shared) assert.equal(jcs(e.envelope), jcs(e2.ack.envelope))
  assert.equal(await b.h.mayHandOver(b.shared[2], b.s.lastWhen), true)
  assert.equal(await b.h.mayHandOver(b.shared[0], b.s.lastWhen), true)
  await b.h.close()
})

/** `base`'s effects `k` times over, each copy under a key and an ack digest of its own */
function grown (k) {
  const effects = {}
  for (let c = 0; c < k; c++) {
    for (const [d, e] of Object.entries(base.effects)) {
      effects[c === 0 ? d : sha256Hex(`${d}/${c}`)] = { ...e, ack: { ...e.ack, digest: c === 0 ? e.ack.digest : sha256Hex(`${e.ack.digest}/${c}`) } }
    }
  }
  return { ...structuredClone(base), effects: structuredClone(effects) }
}
const N = 300
const small = await holderOver(grown(N / 30))
const large = await holderOver(grown(10 * N / 30))
const median = (xs) => [...xs].sort((x, y) => x - y)[xs.length >> 1]

test(`guard against the quadratic scan: pendingTransport at ${10 * N} unsent acks takes less than 30 times its time at ${N}`, async () => {
  const when = base.lastWhen + 3_600_000
  const time = async (h, n) => {
    const t = performance.now()
    const v = await h.pendingTransport(when)
    const ms = performance.now() - t
    assert.equal(v.entries.length, n)
    return ms
  }
  await time(small.h, N); await time(large.h, 10 * N)
  // alternating, so that a load on the machine meets both sizes alike
  const ts = { small: [], large: [] }
  for (let i = 0; i < 7; i++) {
    ts.small.push(await time(small.h, N))
    ts.large.push(await time(large.h, 10 * N))
  }
  const ratio = median(ts.large) / median(ts.small)
  console.log(`# pendingTransport: ${N} acks ${median(ts.small).toFixed(1)} ms, ${10 * N} acks ${median(ts.large).toFixed(1)} ms, ratio ${ratio.toFixed(1)}`)
  assert.ok(ratio < 30, `ratio ${ratio.toFixed(1)}: ${median(ts.small).toFixed(1)} ms at ${N}, ${median(ts.large).toFixed(1)} ms at ${10 * N}`)
  await small.h.close()
  await large.h.close()
})
