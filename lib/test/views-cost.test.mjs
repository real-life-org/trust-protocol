#!/usr/bin/env node
// views-cost: the reads an app makes after every commit find what they need through a lookup built once per read
// (or once per state), not by a scan of all relationships, the whole outbox or all effects per item, with exactly
// the results they gave before.
//
//   husksOf (trust/state.ts): the relationships chained into one, read through a map from a relationship to those
//     chained into it, not by a scan of all relationships per relationship and again per husk. The contact view
//     builds the map once and reads every relationship's chainedFrom through it.
//   tupleByLabel (trust/state.ts): one map from a label to its tuple, the first relationship in id order holding
//     it; the inbox view builds it once instead of sorting and scanning all relationships per message.
//   the contact view: the open anchor-mapping duties by contact and the ready tuples as sets, once per view, not a
//     scan of all duties and of the ready list per contact.
//   deliveryStatusView (views.ts): the outbox items by digest and by threadId, once per state (holder-api.ts: once
//     per committed state, shared by a views object and by the holder's own deliveryStatus), not a filter over the
//     whole outbox per call.
//   the report of an ack and the answered step (engine.ts): the effect that answers for an ack digest through
//     ackEffects, the one rule pendingTransport and the gate use, built once per committed state.
//
// 1. An oracle. The functions below under "the reference" restate the reads as the library formed them before this
//    change, written from that source. Every state the producer test files commit to an InMemoryStore (recorded in
//    child processes with record-commits.mjs preloaded: the recording does not depend on this file's name filter,
//    and it is judged in the awaited setup), and every state the delta stock's hub commits in its scenarios, is
//    read by the library and by the reference: husksOf for every relationship, tupleByLabel for every label the
//    state names, messageChannel for every contact id and alias, the whole contact view, the whole inbox view, and
//    deliveryStatus for every digest and threadId; for the states a holder can open (the pair fixture's two sides,
//    the hub), the holder's own views and deliveryStatus, and a report of every ack digest in every status, one
//    after the other on the state the report before left, and every answer's hand-over. The tests assert that the
//    interesting cases were seen.
//    The contact view is compared whole by jcs; its expected value takes the fields this change computes anew
//    (chainedFrom, trust.pending, canMessage) from the reference and every other field from the library, whose
//    code for them is unchanged: the comparison holds the changed fields and the shape and order of the whole.
// 2. Growth guards without an absolute time bound: each read at N and at 10·N, the ratio of the medians of
//    alternating runs under 30, which the scans exceed (they grow with the square: about 130 to 230 before this
//    change) and the lookups keep (about 10 to 17). The states are grown by copying: the hub's stock with ids of
//    each copy's own, an outbox and an effect cache under digests of each copy's own. The holder's reads go over
//    a store that copies nothing on a read under the version the engine holds (InMemoryStore copies the whole
//    state on every read, which would hide the read measured). Two sizes prove no bound; the sorts that remain
//    stay n log n.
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
import {
  contactsView, contactView, inboxView, deliveryStatusView, husksOf, tupleByLabel, findContact, activeTuple, liveRel, lags,
  triasOf, heldOf, classOfDuty, trusted,
} from '../dist/internal.js'
import { messageChannel } from '../dist/message/holder.js'
import { side, stateOf, noteModule, T0 } from './pair-fixture.mjs'
import { stocks, SCENARIOS, seedOf, HUB } from './delta-stock.mjs'

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// ── the reference: the reads as formed before the change ───────────────

/** trust/state.ts husksOf: a scan of all relationships for `relId`, and again for each husk found */
function refHusksOf (state, relId) {
  const out = []
  const seen = new Set([relId])
  const todo = [relId]
  while (todo.length) {
    const into = todo.pop()
    for (const r of Object.values(state.relationships)) {
      if (r.chainedInto !== into || seen.has(r.id)) continue
      seen.add(r.id); out.push(r.id); todo.push(r.id)
    }
  }
  return out
}

/** trust/state.ts tupleByLabel: the relationships in id order, the first holding a tuple with the label */
function refTupleByLabel (state, label) {
  for (const id of Object.keys(state.relationships).sort()) {
    const rel = state.relationships[id]
    const tuple = rel.tuples.find((t) => t.ownPairLabel === label)
    if (tuple) return { rel, tuple }
  }
  return null
}

/** message/holder.ts messageChannel with channelsOf, blockedRel and tupleReady: lists scanned per call */
function refMessageChannel (state, contactId) {
  const no = (code, ref) => ({ ok: false, code, ...(ref ? { ref } : {}) })
  const c = findContact(state, contactId)
  if (!c) return no('unknown-contact')
  const ids = new Set([c.id, ...c.aliases])
  const all = []
  for (const id of c.relIds) {
    const rel = state.relationships[id]
    const t = rel && liveRel(rel) ? activeTuple(rel) : undefined
    if (t && !t.deactivated && ids.has(t.entryId)) all.push({ rel, tuple: t })
  }
  if (!all.length) return no('no-own-channel', 'RLTP-MSG-5010')
  const open = all.filter((x) => !state.messages.blocked.includes(x.rel.id))
  if (!open.length) return no('blocked', 'RLTP-MSG-5030')
  return open.find((x) => state.messages.ready.includes(x.tuple.ownPairLabel)) ?? no('not-ready', 'RLTP-MSG-5020')
}
/** what a channel answer is, comparable: the refusal, or the relationship and tuple found (by identity) */
const channelKey = (state, r) => ('ok' in r ? `refused ${r.code} ${r.ref ?? ''}` : `${r.rel.id} ${r.rel === state.relationships[r.rel.id]} ${r.rel.tuples.indexOf(r.tuple)}`)

/** views.ts project: trust.pending, with the scan of all duties per contact */
function refPending (state, c) {
  const ids = new Set([c.id, ...c.aliases])
  const own = c.relIds.filter((id) => Object.hasOwn(state.relationships, id)).map((id) => state.relationships[id])
  const rels = [...own, ...Object.values(state.relationships).filter((r) => !own.includes(r) && r.tuples.some((t) => ids.has(t.entryId)))]
  const heads = []
  for (const r of rels) {
    if (r.chainedInto !== null) continue
    const t = activeTuple(r)
    if (t && !t.deactivated && ids.has(t.entryId)) heads.push({ t, lagging: lags(r, rels) })
  }
  const owed = Object.values(state.duties).some((d) => classOfDuty(d) === 'anchorMapping' && d.contactId === c.id)
  return trusted(c) && (owed || heads.some((h) => h.t.mappingOut.body === null || h.lagging))
}

/** the contact view expected: the changed fields from the reference, the others as the library forms them */
function refContactsView (state, got) {
  return got.map((v) => {
    const c = findContact(state, v.id)
    const want = structuredClone(v)
    for (const r of want.relationships) r.chainedFrom = refHusksOf(state, r.id).sort(cmp)
    want.trust.pending = refPending(state, c)
    want.canMessage = !('ok' in refMessageChannel(state, c.id))
    return want
  })
}

/** views.ts inboxView, with tupleByLabel per message */
function refInboxView (state) {
  return Object.values(state.messages.inbox).map((e) => {
    const t = refTupleByLabel(state, e.tuple)
    const c = t ? (findContact(state, t.tuple.entryId) ?? findContact(state, t.rel.contactId)) : undefined
    const b = e.body
    return {
      commitSeq: state.commitSeq, id: e.id, ...(c ? { contactId: c.id } : {}),
      blocked: t !== null && state.messages.blocked.includes(t.rel.id),
      mid: e.mid, text: b.text, ...(b.replyTo !== undefined ? { replyTo: b.replyTo } : {}),
      sentAt: Date.parse(b.sentAt), receivedAt: e.receivedAt, displayAt: e.displayAt,
    }
  }).sort((a, b) => (a.displayAt - b.displayAt) || cmp(a.mid, b.mid) || cmp(a.id, b.id))
}

/** views.ts itemView */
function refItemView (digest, it) {
  const status = triasOf(it)
  const last = it.history[it.history.length - 1]
  let decisive
  for (let i = it.history.length - 1; i >= 0 && !decisive; i--) if (it.history[i].status !== 'awaiting-transport') decisive = it.history[i]
  const v = {
    digest, type: it.type, threadId: it.threadId, contactId: it.recipient.contactId, status,
    attempt: it.attempt, submittedAt: it.history[0]?.at ?? 0, updatedAt: last?.at ?? 0,
  }
  if (last?.status === 'awaiting-transport') v.awaiting = last.reason
  if (decisive?.status === 'delivered') v.late = decisive.late
  if (status === 'accepted' && heldOf(it)) v.held = true
  if (decisive?.status === 'failed') {
    v.reason = decisive.reason
    if (decisive.reason === 'rejected-by-receiver') v.code = decisive.code
  }
  if (it.nextAttemptAt !== undefined) v.nextAttemptAt = it.nextAttemptAt
  return v
}
/** views.ts deliveryStatusView: a filter over the whole outbox per call */
function refDeliveryStatus (state, x) {
  const items = Object.entries(state.outbox)
    .filter(([digest, it]) => digest === x || it.threadId === x)
    .map(([digest, it]) => refItemView(digest, it))
    .sort((a, b) => (a.submittedAt - b.submittedAt) || cmp(a.digest, b.digest))
  return { commitSeq: state.commitSeq, items }
}

/** engine.ts #reportDef, the ack branch (a digest not in the outbox): the scan for the effect. The effects after
 *  the report, or the refusal; `same` where the state stays */
function refReportAck (state, report) {
  const eff = Object.keys(state.effects).find((d) => state.effects[d].ack?.digest === report.digest)
  if (eff === undefined) return { ok: false, code: 'unknown-digest' }
  const e = state.effects[eff]
  const a = e.ack
  if (a.sent) return { same: true }
  const { nextAttemptAt: _, held: _h, ...rest } = a
  let ack
  switch (report.status) {
    case 'awaiting-transport':
      if (a.held === report.reason) return { same: true }
      ack = { ...rest, held: report.reason }
      break
    case 'accepted':
    case 'delivered':
      ack = { ...rest, sent: true, sentBy: 'accepted' }
      break
    case 'failed':
      ack = { ...rest, sent: true, sentBy: 'failed' }
      break
  }
  return { effects: { ...state.effects, [eff]: { ...e, ack } } }
}
/** engine.ts #answeredDef: the scan for the effect */
function refAnswered (state, input) {
  const eff = Object.keys(state.effects).find((d) => state.effects[d].ack?.digest === input.digest)
  if (eff === undefined) return { same: true }
  const a = state.effects[eff].ack
  if (!a.due?.some((d) => d.n === input.n)) return { same: true }
  const { due, ...rest } = a
  const left = due.filter((d) => d.n !== input.n)
  return { effects: { ...state.effects, [eff]: { ...state.effects[eff], ack: left.length ? { ...rest, due: left } : rest } } }
}

// ── the states: recorded while the producer tests run ──────────────────

const A = await side(0x07, 0x03)
const B = await side(0x09, 0x05)
/** relationships chained into others, chains of more than one, entries united; inbox and ready tuples; owed
 *  mapping duties; delivery states, held and retried, acks and answers due */
const PRODUCERS = [
  'recognition-chain.test.mjs', 'encounter-after-chain.test.mjs', 'message-holder.test.mjs', 'trust-duties.test.mjs',
  'transport-custody.test.mjs', 'transport-interleavings.test.mjs', 'delivery-held.test.mjs',
]
/** Run one test file in a process of its own with record-commits.mjs preloaded, recording the states of every
 *  holder: its exit code and the states as JSON lines. Its tests run there, apart from this file's runner and its
 *  name filter. */
function produce (dir, file) {
  const to = join(dir, file + '.jsonl')
  writeFileSync(to, '')
  const env = { ...process.env, RECORD_COMMITS: to, RECORD_COMMITS_ANY: '1' }
  // the child runs its tests itself, not as a subtest reporting to this runner
  delete env.NODE_TEST_CONTEXT
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('./record-commits.mjs', import.meta.url)), fileURLToPath(new URL('./' + file, import.meta.url))], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (b) => { err = (err + b).slice(-4000) })
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ file, code, err, lines: readFileSync(to, 'utf8').split('\n').filter((l) => l.length) })
    })
  })
}
/** The recording runs, each green and with states, or nothing at all: a producer that failed (even after it
 *  recorded) or recorded nothing makes the recording unfit, and the setup throws. Judged here, in the awaited
 *  setup, so that every test of this file stands on it under any name filter. */
function fit (runs) {
  for (const run of runs) {
    if (run.code !== 0) throw new Error(`${run.file} failed in its recording run (exit ${run.code}):\n${run.err}`)
    if (run.lines.length === 0) throw new Error(`${run.file} recorded no state`)
  }
  return runs
}
const runs = fit(await (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'views-cost-'))
  try { return await Promise.all(PRODUCERS.map((f) => produce(dir, f))) } finally { rmSync(dir, { recursive: true, force: true }) }
})())
/** the recorded states, kept as lines and parsed one at a time (all of them at once would be large) */
const recorded = runs.flatMap((run) => run.lines.map((line) => ({ line, from: run.file })))
function * states () {
  for (const r of recorded) {
    const { side: s, state } = JSON.parse(r.line)
    yield { state, side: s, from: r.from }
  }
}

/** the delta stock's hub: its stock at three contacts and every state it commits in the scenarios */
const hubKeys = seedKeys(seedOf(HUB))
const hubStates = []
let hubStock = null
{
  const seen = new Set()
  for await (const stock of stocks([3])) {
    hubStock = stock.hub
    hubStates.push(stock.hub)
    for (const run of Object.values(SCENARIOS)) {
      for (const c of await run(stock)) {
        const key = sha256Hex(jcs(c.next))
        if (!seen.has(key)) { seen.add(key); hubStates.push(c.next) }
      }
    }
  }
}
/** No producer takes in a relationship that had taken others in (a husk with husks of its own), chains in a
 *  circle, or holds one label in two relationships: states derived from each of the first 200 recorded states
 *  that hold a husk. In the first, every husk h gets a relationship chained into it (a copy of h under the id
 *  h + '/n', without tuples); in the second, the relationship a husk went into is chained into that husk in
 *  turn; in the third, that relationship has a copy (below). */
function * derived () {
  let n = 0
  for (const { state: s, from } of states()) {
    const husks = Object.values(s.relationships).filter((r) => r.chainedInto !== null && Object.hasOwn(s.relationships, r.chainedInto))
    if (!husks.length) continue
    if (n++ === 200) return
    const nested = { ...s, relationships: { ...s.relationships } }
    for (const h of husks) nested.relationships[h.id + '/n'] = { ...h, id: h.id + '/n', chainedInto: h.id, tuples: [] }
    yield { state: nested, side: 'derived', from: `${from}, nested husks` }
    const h = husks[0]
    const circle = { ...s, relationships: { ...s.relationships, [h.chainedInto]: { ...s.relationships[h.chainedInto], chainedInto: h.id } } }
    yield { state: circle, side: 'derived', from: `${from}, a circle` }
    // no state holds one label in two relationships: a copy of the relationship a husk went into, under an id
    // that sorts first and enumerates last, so that the id order, not the enumeration order, decides
    const into = s.relationships[h.chainedInto]
    if (into.tuples.length) {
      const twice = { ...s, relationships: { ...s.relationships, ['!' + into.id]: { ...into, id: '!' + into.id, tuples: into.tuples.map((t) => ({ ...t })) } } }
      yield { state: twice, side: 'derived', from: `${from}, a label in two relationships` }
    }
  }
}
function * allStates () {
  yield * states()
  yield * derived()
  for (const state of hubStates) yield { state, side: 'hub', from: 'delta stock' }
}

test('the recording is judged in the setup: a producer that failed after recording, or recorded nothing, makes it unfit', () => {
  // the setup above already passed `fit` for the real runs; here the rule itself, on each way to be unfit
  const good = { file: 'a.test.mjs', code: 0, err: '', lines: ['{}'] }
  assert.equal(fit([good, good]).length, 2)
  assert.throws(() => fit([good, { ...good, file: 'b.test.mjs', code: 7 }]), /b\.test\.mjs failed in its recording run \(exit 7\)/)
  assert.throws(() => fit([good, { ...good, file: 'b.test.mjs', code: null }]), /failed in its recording run/)
  assert.throws(() => fit([{ ...good, file: 'c.test.mjs', lines: [] }, good]), /c\.test\.mjs recorded no state/)
  for (const run of runs) assert.ok(run.code === 0 && run.lines.length > 0)
  console.log(`# recorded: ${runs.map((r) => `${r.file} ${r.lines.length}`).join(', ')}; delta stock ${hubStates.length}`)
})

/** strings, not deepEqual (large values): the first difference, short */
function same (got, want, what) {
  if (got === want) return
  let i = 0
  while (i < got.length && got[i] === want[i]) i++
  assert.fail(`${what}: differs from the reference at ${i}: …${got.slice(Math.max(0, i - 80), i + 80)}… vs …${want.slice(Math.max(0, i - 80), i + 80)}…`)
}

test('husksOf and tupleByLabel are the reference over every recorded state, for every relationship and every label', () => {
  const counts = { states: 0, rels: 0, withHusks: 0, deeper: 0, labels: 0, found: 0, sameLabelTwice: 0 }
  for (const { state: s, from } of allStates()) {
    counts.states++
    for (const id of [...Object.keys(s.relationships), 'r-none']) {
      const got = husksOf(s, id)
      same(jcs(got), jcs(refHusksOf(s, id)), `${from}: husksOf ${id}`)
      counts.rels++
      if (got.length) counts.withHusks++
      if (got.some((h) => s.relationships[h].chainedInto !== id)) counts.deeper++
    }
    const labels = new Set(['pair/none'])
    const held = []
    for (const r of Object.values(s.relationships)) for (const t of r.tuples) { labels.add(t.ownPairLabel); held.push(t.ownPairLabel) }
    if (new Set(held).size !== held.length) counts.sameLabelTwice++
    for (const l of s.messages.ready) labels.add(l)
    for (const l of Object.keys(s.messages.records)) labels.add(l)
    for (const e of Object.values(s.messages.inbox)) labels.add(e.tuple)
    for (const l of labels) {
      const got = tupleByLabel(s, l)
      const want = refTupleByLabel(s, l)
      counts.labels++
      if (want === null) { assert.equal(got, null, `${from}: tupleByLabel ${l}`); continue }
      counts.found++
      assert.ok(got !== null && got.rel === want.rel && got.tuple === want.tuple, `${from}: tupleByLabel ${l}`)
    }
  }
  console.log(`# husksOf, tupleByLabel: ${JSON.stringify(counts)}`)
  assert.ok(counts.withHusks > 100 && counts.deeper > 0 && counts.sameLabelTwice > 0, JSON.stringify(counts))
})

test('the contact view, contact by contact and whole, and messageChannel are the reference over every recorded state', () => {
  const counts = { states: 0, contacts: 0, chainedFrom: 0, chainedFromDeeper: 0, pending: 0, pendingOwed: 0, canMessage: 0, cannot: 0, refusals: {}, aliases: 0 }
  for (const { state: s, from } of allStates()) {
    counts.states++
    const got = contactsView(s)
    same(jcs(got), jcs(refContactsView(s, got)), `${from}: contacts`)
    for (const v of got) {
      const c = findContact(s, v.id)
      counts.contacts++
      for (const id of [c.id, ...c.aliases]) {
        same(jcs(contactView(s, id)), jcs(v), `${from}: contact ${id}`)
        if (id !== c.id) counts.aliases++
        const ch = messageChannel(s, id)
        const want = refMessageChannel(s, id)
        assert.equal(channelKey(s, ch), channelKey(s, want), `${from}: messageChannel ${id}`)
        if ('ok' in want) counts.refusals[want.code] = (counts.refusals[want.code] ?? 0) + 1
      }
      if (v.relationships.some((r) => r.chainedFrom.length)) counts.chainedFrom++
      if (v.relationships.some((r) => r.chainedFrom.length > 1)) counts.chainedFromDeeper++
      if (v.trust.pending) counts.pending++
      if (v.trust.pending && Object.values(s.duties).some((d) => classOfDuty(d) === 'anchorMapping' && d.contactId === c.id)) counts.pendingOwed++
      if (v.canMessage) counts.canMessage++; else counts.cannot++
    }
    assert.equal(contactView(s, 'c-none'), undefined)
    assert.equal(channelKey(s, messageChannel(s, 'c-none')), channelKey(s, refMessageChannel(s, 'c-none')))
  }
  console.log(`# contacts: ${JSON.stringify(counts)}`)
  for (const k of ['chainedFrom', 'chainedFromDeeper', 'pending', 'pendingOwed', 'canMessage', 'cannot', 'aliases']) assert.ok(counts[k] > 0, `no contact with ${k}: ${JSON.stringify(counts)}`)
  for (const k of ['not-ready', 'no-own-channel']) assert.ok(counts.refusals[k] > 0, `no refusal ${k}: ${JSON.stringify(counts)}`)
})

test('the inbox view is the reference over every recorded state', () => {
  const counts = { states: 0, withMessages: 0, messages: 0, withoutTuple: 0, blocked: 0 }
  for (const { state: s, from } of allStates()) {
    counts.states++
    const got = inboxView(s)
    same(jcs(got), jcs(refInboxView(s)), `${from}: inbox`)
    if (got.length) counts.withMessages++
    counts.messages += got.length
    counts.withoutTuple += got.filter((m) => m.contactId === undefined).length
    counts.blocked += got.filter((m) => m.blocked).length
  }
  console.log(`# inbox: ${JSON.stringify(counts)}`)
  assert.ok(counts.withMessages > 20, JSON.stringify(counts))
})

/** every key deliveryStatus can be asked: each digest and threadId of the outbox, and one it does not hold */
const askable = (s) => [...new Set([...Object.keys(s.outbox), ...Object.values(s.outbox).map((it) => it.threadId), 'none'])]

test('deliveryStatus is the reference over every recorded state, for every digest and threadId', () => {
  const counts = { states: 0, asked: 0, items: 0, several: 0, awaiting: 0, held: 0, failed: 0, delivered: 0, retry: 0 }
  for (const { state: s, from } of allStates()) {
    counts.states++
    for (const x of askable(s)) {
      const got = deliveryStatusView(s, x)
      same(jcs(got), jcs(refDeliveryStatus(s, x)), `${from}: deliveryStatus ${x}`)
      counts.asked++
      counts.items += got.items.length
      if (got.items.length > 1) counts.several++
      for (const it of got.items) {
        if (it.awaiting !== undefined) counts.awaiting++
        if (it.held) counts.held++
        if (it.status === 'failed') counts.failed++
        if (it.status === 'delivered') counts.delivered++
        if (it.nextAttemptAt !== undefined) counts.retry++
      }
    }
  }
  console.log(`# deliveryStatus: ${JSON.stringify(counts)}`)
  for (const k of ['several', 'awaiting', 'held', 'failed', 'delivered', 'retry']) assert.ok(counts[k] > 0, `no item with ${k}: ${JSON.stringify(counts)}`)
})

/** A store as ports.ts allows it: the snapshot's state formed on access (a getter), so a read under the version
 *  the engine decoded last copies nothing. InMemoryStore copies the whole state on every read, a cost of that
 *  store that would hide the cost of the read measured. */
class LazyStore {
  #state = null
  #version = null
  #n = 0
  async read () {
    const s = this.#state
    return { version: this.#version, get state () { return structuredClone(s) } }
  }

  async commit (version, next) {
    if (version !== this.#version) return { ok: false, reason: 'conflict' }
    this.#state = structuredClone(next)
    this.#version = `l${++this.#n}`
    return { ok: true, version: this.#version }
  }
}

/** a fresh holder over `state`, resumed where `resume` is true */
async function holderOver (state, keys, { resume = false, lazy = false } = {}) {
  const store = lazy ? new LazyStore() : new InMemoryStore()
  await store.commit(null, structuredClone(state))
  const h = await createHolder({ store, keys }, { modules: [noteModule()] })
  if (resume) {
    try { await h.resume(state.lastWhen) } catch (e) { await h.close(); throw e }
  }
  return h
}
/** the states a holder can be opened over: the pair fixture's sides and the hub */
function * openable () {
  for (const r of allStates()) {
    if (r.side === 'A') yield { ...r, keys: A.keys }
    else if (r.side === 'B') yield { ...r, keys: B.keys }
    else if (r.side === 'hub') yield { ...r, keys: hubKeys }
  }
}

test('the holder\'s deliveryStatus, read from its views and on itself, is the reference over every state a holder opens', async () => {
  const counts = { states: 0, asked: 0, several: 0 }
  for (const { state, keys, from } of openable()) {
    const h = await holderOver(state, keys)
    const s = (await h.snapshot()).state
    const views = await h.views()
    counts.states++
    for (const x of askable(s)) {
      const want = jcs(refDeliveryStatus(s, x))
      same(jcs(views.deliveryStatus(x)), want, `${from}: views().deliveryStatus ${x}`)
      same(jcs(await h.deliveryStatus(x)), want, `${from}: deliveryStatus ${x}`)
      counts.asked++
      if (views.deliveryStatus(x).items.length > 1) counts.several++
    }
    await h.close()
  }
  console.log(`# holder deliveryStatus: ${JSON.stringify(counts)}`)
  assert.ok(counts.states > 100 && counts.asked > 1000, JSON.stringify(counts))
})

test('deliveryStatus answers the state of its commit: a views object keeps its own, the holder answers the next commit', async () => {
  const store = new InMemoryStore()
  await store.commit(null, stateOf(A, B))
  const h = await createHolder({ store, keys: A.keys }, { modules: [noteModule()] })
  await h.resume(T0)
  const out = (await h.act('note.send', {}, T0 + 1)).outbound[0]
  const before = await h.views()
  const status = async () => (await h.deliveryStatus(out.digest)).items.map((i) => i.status)
  assert.deepEqual(before.deliveryStatus(out.digest).items.map((i) => i.status), ['submitted'])
  assert.deepEqual(await status(), ['submitted'])
  assert.deepEqual((await h.deliveryStatus(out.threadId)).items.map((i) => i.digest), [out.digest])
  assert.equal((await h.report({ digest: out.digest, status: 'accepted' }, T0 + 2)).ok, true)
  assert.deepEqual(await status(), ['accepted'])
  assert.deepEqual((await h.views()).deliveryStatus(out.digest).items.map((i) => i.status), ['accepted'])
  assert.deepEqual(before.deliveryStatus(out.digest).items.map((i) => i.status), ['submitted'], 'the earlier views object stays at its commit')
  // a second document on the thread's digest: the next commit's index has it
  const out2 = (await h.act('note.send', {}, T0 + 3)).outbound[0]
  assert.equal((await h.deliveryStatus(out2.digest)).items.length, 1)
  assert.deepEqual(before.deliveryStatus(out2.digest).items, [])
  await h.close()
})

const STATUSES = [
  { status: 'awaiting-transport', reason: 'offline' }, { status: 'awaiting-transport', reason: 'offline' },
  { status: 'awaiting-transport', reason: 'transport-unreachable' }, { status: 'accepted' },
  { status: 'delivered', late: false }, { status: 'failed', reason: 'unroutable' },
]

test('a report of an ack digest and an answer\'s hand-over are the reference over every state a holder opens', async () => {
  const counts = { states: 0, failedResume: 0, reports: 0, unknown: 0, same: 0, held: 0, sent: 0, answered: 0, answeredSame: 0 }
  for (const { state, keys, from } of openable()) {
    // a state of a holder with modules this opening lacks (an encounter's labels) may not resume here: skipped, counted
    let h
    try { h = await holderOver(state, keys, { resume: true }) } catch { counts.failedResume++; continue }
    let s = (await h.snapshot()).state
    counts.states++
    const digests = [...new Set(Object.keys(s.effects).sort().map((d) => s.effects[d].ack?.digest).filter((d) => d !== undefined))]
    let i = 0
    for (const digest of [...digests, sha256Hex('no ack')]) {
      if (Object.hasOwn(s.outbox, digest)) continue
      // each digest twice, in two statuses, on the state the report before left
      for (const r of [STATUSES[i++ % STATUSES.length], STATUSES[i++ % STATUSES.length]]) {
        const report = { digest, ...r }
        const want = refReportAck(s, report)
        const got = await h.report(report, s.lastWhen)
        const next = (await h.snapshot()).state
        counts.reports++
        if (want.ok === false) {
          assert.deepEqual([got.ok, got.code], [false, want.code], `${from}: report ${digest}`)
          same(jcs(next.effects), jcs(s.effects), `${from}: refused report ${digest}`)
          counts.unknown++
        } else {
          assert.equal(got.ok, true, `${from}: report ${digest}`)
          same(jcs(next.effects), jcs(want.same ? s.effects : want.effects), `${from}: report ${JSON.stringify(report)}`)
          if (want.same) counts.same++
          else if (r.status === 'awaiting-transport') counts.held++
          else counts.sent++
        }
        s = next
      }
    }
    // every answer due, handed over: the answered step on the state the one before left
    const v = await h.pendingTransport(s.lastWhen)
    for (const e of v.entries.filter((x) => x.resend !== undefined)) {
      const want = refAnswered(s, { digest: e.digest, n: e.resend })
      assert.equal(await h.handOver(e, s.lastWhen, () => true), true)
      const next = (await h.snapshot()).state
      same(jcs(next.effects), jcs(want.same ? s.effects : want.effects), `${from}: answered ${e.digest}`)
      if (want.same) counts.answeredSame++; else counts.answered++
      s = next
    }
    await h.close()
  }
  console.log(`# reports: ${JSON.stringify(counts)}`)
  for (const k of ['unknown', 'same', 'held', 'sent', 'answered']) assert.ok(counts[k] > 0, `no report with ${k}: ${JSON.stringify(counts)}`)
  assert.ok(counts.states > 10 * counts.failedResume, JSON.stringify(counts))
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
    const doc = { id: randomUUID(), type: 'https://real-life.org/trust-tasks/spec/test-note/0.1', issuer: A.anchor, recipient: B.anchor, threadId: randomUUID(), issuedAt: iso(when), payload: { text: 'n' + i } }
    const r = await h.receive(await seal(doc, B.keyAgreement), when)
    assert.equal(r.disposition, 'unique')
  }
  await h.close()
  return (await store.read()).state
}
const base = await received(30)

test('two effects with an ack of one digest: a report and the answered step change the first in the enumeration order of the engine\'s state', async () => {
  // the engine makes no such pair (an ack names the document it acknowledges, kept under that digest); the codec
  // accepts it
  const keys = Object.keys(base.effects)
  const [d1, d2] = keys.slice(0, 2)
  const e1 = base.effects[d1]
  const e2 = base.effects[d2]
  const due = { ...e2, ack: { ...e2.ack, digest: e1.ack.digest, answers: 1, due: [{ n: 1 }] } }
  // two keys next to each other, stored in the other order: the engine holds the state in canonical order
  const [k1, k2] = [d1 + 'a', d1 + 'z']
  const over = async (first, second) => {
    const effects = { [k2]: second, [k1]: first }
    for (const d of keys.slice(2)) effects[d] = base.effects[d]
    const h = await holderOver({ ...structuredClone(base), effects: structuredClone(effects) }, B.keys, { resume: true })
    const s = (await h.snapshot()).state
    assert.deepEqual(Object.keys(s.effects).filter((d) => d === k1 || d === k2), [k1, k2])
    return { h, s }
  }
  // a report: the first effect's ack is held, the second's stays as it was
  {
    const { h, s } = await over(e1, due)
    const report = { digest: e1.ack.digest, status: 'awaiting-transport', reason: 'offline' }
    const want = refReportAck(s, report)
    await h.report(report, s.lastWhen)
    const next = (await h.snapshot()).state
    same(jcs(next.effects), jcs(want.effects), 'report on a shared digest')
    assert.equal(next.effects[k1].ack.held, 'offline')
    assert.equal(next.effects[k2].ack.held, undefined)
    await h.close()
  }
  // the answered step: the first effect holds the answer due; it is no longer due, the second is untouched
  {
    const { h, s } = await over(due, e1)
    const v = await h.pendingTransport(s.lastWhen)
    const e = v.entries.find((x) => x.digest === e1.ack.digest && x.resend === 1)
    const want = refAnswered(s, { digest: e.digest, n: 1 })
    assert.equal(await h.handOver(e, s.lastWhen, () => true), true)
    const next = (await h.snapshot()).state
    same(jcs(next.effects), jcs(want.effects), 'answered on a shared digest')
    assert.equal(next.effects[k1].ack.due, undefined)
    await h.close()
  }
})

// ── growth guards ───────────────────────────────────────────────────────

const median = (xs) => [...xs].sort((x, y) => x - y)[xs.length >> 1]
/** the medians of `reps` alternating timings of `small` and `large` (so that a load on the machine meets both alike), after one warm-up each */
async function timed (small, large, reps = 7) {
  await small(); await large()
  const ts = { small: [], large: [] }
  for (let i = 0; i < reps; i++) {
    let t = performance.now(); await small(); ts.small.push(performance.now() - t)
    t = performance.now(); await large(); ts.large.push(performance.now() - t)
  }
  const s = median(ts.small)
  const l = median(ts.large)
  return { s, l, ratio: l / s, text: `${s.toFixed(1)} ms, ${l.toFixed(1)} ms, ratio ${(l / s).toFixed(1)}` }
}

/** The hub's stock (3 contacts) `k` times over: each copy's contacts, relationships, encounter records and ready
 *  tuples under ids of its own (the nested parts shared, not copied: the views only read them), and in each copy
 *  two husks, one chained into the copy's first relationship and one into that husk. */
function contactsGrown (k) {
  const b = hubStock
  const s = { ...b, contacts: {}, relationships: {}, encounter: { ...b.encounter, records: {} }, messages: { ...b.messages, ready: [] } }
  const [first] = Object.keys(b.relationships).sort()
  for (let c = 0; c < k; c++) {
    const n = (x) => (c === 0 ? x : `${x}~${c}`)
    for (const r of Object.values(b.relationships)) {
      s.relationships[n(r.id)] = {
        ...r, id: n(r.id), contactId: n(r.contactId), chainedInto: r.chainedInto === null ? null : n(r.chainedInto), activeHead: n(r.activeHead),
        tuples: r.tuples.map((t) => ({ ...t, ownPairLabel: n(t.ownPairLabel), entryId: n(t.entryId) })),
      }
    }
    const r0 = b.relationships[first]
    s.relationships[n(first) + '/h1'] = { ...r0, id: n(first) + '/h1', chainedInto: n(first), contactId: n(r0.contactId), tuples: [] }
    s.relationships[n(first) + '/h2'] = { ...r0, id: n(first) + '/h2', chainedInto: n(first) + '/h1', contactId: n(r0.contactId), tuples: [] }
    for (const ct of Object.values(b.contacts)) s.contacts[n(ct.id)] = { ...ct, id: n(ct.id), aliases: ct.aliases.map(n), relIds: ct.relIds.map(n) }
    for (const [key, rec] of Object.entries(b.encounter.records)) s.encounter.records[n(key)] = { ...rec, label: n(rec.label), relId: n(rec.relId) }
    s.messages.ready.push(...b.messages.ready.map(n))
  }
  return s
}

test('guard against the scans of the contact view: the contacts of 3000 relationships (each copy with a chain of two husks) take less than 30 times the time of 300', async () => {
  const N = 300
  const small = contactsGrown(N / 3)
  const large = contactsGrown(10 * N / 3)
  assert.equal(contactsView(small).length, N)
  assert.equal(contactsView(large).length, 10 * N)
  assert.deepEqual(contactsView(large).find((v) => v.id.endsWith('~7') && v.relationships.some((r) => r.chainedFrom.length)).relationships.flatMap((r) => r.chainedFrom).length, 2)
  const t = await timed(() => contactsView(small), () => contactsView(large))
  console.log(`# contactsView: ${N} contacts, ${10 * N} contacts: ${t.text}`)
  assert.ok(t.ratio < 30, t.text)
})

/** A's state after sending 30 notes, its outbox `k` times over: each copy of an item under a digest and a threadId
 *  of its own */
const sent = await (async () => {
  const store = new InMemoryStore()
  await store.commit(null, stateOf(A, B))
  const h = await createHolder({ store, keys: A.keys }, { modules: [noteModule()] })
  await h.resume(T0)
  for (let i = 0; i < 30; i++) await h.act('note.send', {}, T0 + 1000 * (i + 1))
  await h.close()
  return (await store.read()).state
})()
const uuidOf = (x) => { const h = sha256Hex(x); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}` }
function outboxGrown (k) {
  const outbox = {}
  for (let c = 0; c < k; c++) {
    for (const [d, it] of Object.entries(sent.outbox)) {
      outbox[c === 0 ? d : sha256Hex(`${d}/${c}`)] = c === 0 ? it : { ...it, threadId: uuidOf(`${it.threadId}/${c}`) }
    }
  }
  return { ...structuredClone(sent), outbox: structuredClone(outbox) }
}

test('guard against the scan of the outbox: deliveryStatus of every thread at 3000 outbox items takes less than 30 times its time at 300, from the views and on the holder (over a store that copies nothing on a read under the same version)', async () => {
  const N = 300
  const small = await holderOver(outboxGrown(N / 30), A.keys, { lazy: true })
  const large = await holderOver(outboxGrown(10 * N / 30), A.keys, { lazy: true })
  const threads = async (h) => Object.values((await h.snapshot()).state.outbox).map((it) => it.threadId)
  const ts = await threads(small)
  const tl = await threads(large)
  assert.deepEqual([ts.length, tl.length], [N, 10 * N])
  const all = (h, xs) => async () => {
    const v = await h.views()
    for (const x of xs) assert.equal(v.deliveryStatus(x).items.length, 1)
  }
  const direct = (h, xs) => async () => {
    for (const x of xs) assert.equal((await h.deliveryStatus(x)).items.length, 1)
  }
  const v = await timed(all(small, ts), all(large, tl), 5)
  const d = await timed(direct(small, ts), direct(large, tl), 5)
  console.log(`# deliveryStatus of every thread, ${ts.length} and ${tl.length} items: views ${v.text}; on the holder ${d.text}`)
  assert.ok(v.ratio < 30, `views: ${v.text}`)
  assert.ok(d.ratio < 30, `on the holder: ${d.text}`)
  await small.close()
  await large.close()
})

/** `base`'s effects `k` times over, each copy under a key and an ack digest of its own */
function acksGrown (k) {
  const effects = {}
  for (let c = 0; c < k; c++) {
    for (const [d, e] of Object.entries(base.effects)) {
      effects[c === 0 ? d : sha256Hex(`${d}/${c}`)] = { ...e, ack: { ...e.ack, digest: c === 0 ? e.ack.digest : sha256Hex(`${e.ack.digest}/${c}`) } }
    }
  }
  return { ...structuredClone(base), effects: structuredClone(effects) }
}

test('guard against the scan of the effects per ack: the gate over every ack entry at 3000 unsent acks takes less than 30 times its time at 300 (over a store that copies nothing on a read under the same version)', async () => {
  const N = 300
  const small = await holderOver(acksGrown(N / 30), B.keys, { resume: true, lazy: true })
  const large = await holderOver(acksGrown(10 * N / 30), B.keys, { resume: true, lazy: true })
  const when = base.lastWhen + 3_600_000
  const es = (await small.pendingTransport(when)).entries
  const el = (await large.pendingTransport(when)).entries
  assert.deepEqual([es.length, el.length], [N, 10 * N])
  const gate = (h, entries) => async () => {
    for (const e of entries) assert.equal(await h.mayHandOver(e, when), true)
  }
  const t = await timed(gate(small, es), gate(large, el), 5)
  console.log(`# mayHandOver of every ack entry, ${N} and ${10 * N} acks: ${t.text}`)
  assert.ok(t.ratio < 30, t.text)
  await small.close()
  await large.close()
})
