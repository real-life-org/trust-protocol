// report-batch-fixture — stocks with every kind of thing a report can be about, drawn sequences of reports over them,
// and one run of a sequence, singly or in batches, in the form two runs are compared in (report-batch.test.mjs,
// measure-report-batch.mjs).
import { readFileSync } from 'node:fs'
import { InMemoryRecordStore, InMemoryStore } from '../dist/testing.js'
import { createHolderOn } from '../dist/holder-api.js'
import { OverCapacity, oneValue } from '../dist/engine-persistence.js'
import { logicalRows } from '../dist/engine-logical.js'
import { rows } from '../dist/engine-rows.js'
import { loadRows } from '../dist/rows-format.js'
import { writeLogicalStock } from '../dist/rows-logical.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { RowKeys } from '../dist/rows-key.js'
import { decodeState, encodeKeeping } from '../dist/codec.js'
import { triasOf } from '../dist/state.js'
import { jcs } from '../dist/index.js'
import { fixedEntropy } from './delta-stock.mjs'
import { ALL, DAY, HOUR, TASK, bounded, draws, holder, hubKeys, stock } from './resume-budget-fixture.mjs'
import { seedRows } from './rows-fixture.mjs'
import { contentsOf, opened, under } from './rows-logical-fixture.mjs'

const MESSAGE = TASK + 'message/0.1'
const REASONS = ['unroutable', 'oversize', 'expired-by-adapter-policy']
const PRE = ['offline', 'transport-unreachable', 'carrier-refused-retriable']

/**
 * A module that makes visible what a batch could lose of its single steps: what a commit changed is said by a count
 * before and after it; a failed message opens a duty under a name that sorts before those there and says the order it
 * found the duties in; the tick's question (`retain`) fails once two messages have failed.
 */
export const witness = {
  name: 'witness',
  commands: {},
  changed (before, after) {
    const n = (s) => Object.values(s.outbox).reduce((sum, it) => sum + it.history.length, 0)
    return [{ type: 'witness.changed', from: n(before), to: n(after) }]
  },
  failures: {
    [MESSAGE]: (state, ref, when, { backoff }) => {
      const id = `witness:${String(999999 - Object.keys(state.duties).length).padStart(6, '0')}`
      return {
        state: { ...state, duties: { ...state.duties, [id]: { kind: 'witness', v: 1, id, ref, dueAt: when + backoff(2) } } },
        events: [{ type: 'witness.failed', digest: ref, found: Object.keys(state.duties).filter((d) => d.startsWith('witness:')) }],
      }
    },
  },
  duties: { witness: { v: 1, apply: (state) => ({ state }) } },
  retain (state) {
    if (Object.keys(state.duties).filter((d) => d.startsWith('witness:')).length > 1) throw new Error('witness: this tick fails')
    return state
  },
}

let handed
/** Documents just handed out for the first time (probes, stars, messages) and unsent acknowledgements, with probes that
 *  open a duty when they fail. */
async function outgoing () {
  const { state, when } = await stock(6, { open: 1, groups: 1, probe: (i) => i % 2 === 0, retries: 12, acks: 8 })
  const H = await holder(state, 'handed', { budget: ALL })
  await H.h.resume(when)
  const s = structuredClone(await H.read())
  // two answers to duplicates are due for one acknowledgement, one for another that was sent
  const acks = Object.values(s.effects).filter((e) => e.ack)
  acks[0].ack.answers = 2; acks[0].ack.due = [{ n: 1 }, { n: 2, via: { domain: 'line', nonce: 'n' } }]
  acks[1].ack.answers = 1; acks[1].ack.due = [{ n: 1 }]; acks[1].ack.sent = true; acks[1].ack.sentBy = 'accepted'; delete acks[1].ack.nextAttemptAt
  return { state: encodeKeeping(decodeState(s)).decoded(), when }
}
/** the stocks: `transport` has documents in every state, an adopted one, and the own devices' records */
export const STOCKS = {
  outgoing: () => (handed ??= outgoing()),
  transport: async () => {
    const j = JSON.parse(readFileSync(new URL('./fixtures/state-v17-transport.json', import.meta.url)))
    const state = decodeState(j.state ?? j)
    return { state, when: state.lastWhen + HOUR }
  },
}

/** One report of `digest`, drawn. */
export function reportOf (rnd, digest) {
  const pick = (xs) => xs[rnd(xs.length)]
  return pick([
    () => ({ digest, status: 'accepted' }), () => ({ digest, status: 'accepted' }), () => ({ digest, status: 'accepted', held: true }),
    () => ({ digest, status: 'delivered', late: rnd(2) === 0 }),
    () => ({ digest, status: 'failed', reason: pick(REASONS) }), () => ({ digest, status: 'failed', reason: pick(REASONS) }),
    () => ({ digest, status: 'failed', reason: 'rejected-by-receiver', code: 'taskFailed' }),
    () => ({ digest, status: 'awaiting-transport', reason: pick(PRE) }),
    () => ({ digest, status: pick(['accepted', 'delivered']), late: false, resend: 1 + rnd(3) }),
    () => ({ digest, status: 'failed', reason: 'unroutable', resend: 1 + rnd(3) }),
    () => ({ digest, status: 'awaiting-transport', reason: 'offline', resend: 1 }),
  ])()
}

/**
 * A drawn sequence over `state`: groups of reports, each group at one time, some times before the last commit's.
 * Digests come from few, so that reports of one thing follow each other; one in twelve is unknown. Where a report says
 * that a document waits, every other time more of the same follow it, now and then after something else.
 */
export function sequence (rnd, state, when, groups) {
  const digests = [...Object.keys(state.outbox), ...Object.values(state.effects).flatMap((e) => (e.ack ? [e.ack.digest] : []))]
  const few = Array.from({ length: 4 + rnd(8) }, () => digests[rnd(digests.length)])
  let t = when
  return Array.from({ length: groups }, () => {
    t += [0, 0, 1, HOUR, 8 * DAY, -2 * HOUR][rnd(6)]
    return {
      when: t,
      reports: Array.from({ length: rnd(14) }, () => {
        const k = rnd(12)
        const r = reportOf(rnd, k === 0 ? 'uEiUnknown' + rnd(3) : k < 9 ? few[rnd(few.length)] : digests[rnd(digests.length)])
        if (r.status !== 'awaiting-transport' || rnd(2)) return [r]
        return [r, ...Array.from({ length: 1 + rnd(3) }, () => (rnd(4) ? { ...r, reason: PRE[rnd(3)] } : reportOf(rnd, r.digest)))]
      }).flat(),
    }
  })
}

/** What two states are compared by: everything but what counts commits. */
export const bare = ({ commitSeq: _c, ...s }) => jcs(s)

/** a connection, with the size of each commit as the port measures it, and how often the head was read */
function tapOf (records) {
  const inner = records.connect(), commits = [], reads = { n: 0 }
  const tap = {
    readHead: () => { reads.n++; return inner.readHead() }, get: (keys, version) => inner.get(keys, version), scan: (range, version) => inner.scan(range, version),
    commit (expected, change) { const { bytes, rows } = recordCommitMeasure(expected, change); commits.push({ bytes, rows }); return inner.commit(expected, change) },
  }
  return { tap, commits, reads }
}

/**
 * The formats a sequence runs over: one value; the logical rows; the chunk rows; one value under a bound on a commit. Each opens a
 * holder on what stands, and says what stands: `text`, compared as it is but for the commitSeq, read past the engine.
 */
export const OVER = {
  async value (state) {
    const store = new InMemoryStore()
    await store.commit(null, state)
    return { port: store, store, on: () => oneValue(store), text: async () => bare((await store.read()).state) }
  },
  async rows (state) {
    const records = new InMemoryRecordStore()
    await writeLogicalStock(records, encodeKeeping(decodeState(state)).decoded(), new RowKeys(under, crypto.subtle), fixedEntropy('writer'))
    const { tap, commits, reads } = tapOf(records)
    return {
      port: tap, records, commits, reads, on: logicalRows(tap, under),
      // the rows themselves, each by its key with its text; the id of the attempt that wrote it is the store's
      async text () {
        const rows = (await contentsOf(records.connect())).rows.filter((r) => r.key.startsWith('r/')).map((r) => ({ key: r.key, ...opened(r.value) }))
        return jcs(rows.filter((r) => r.path.tag !== 'commitSeq').map((r) => [r.key, r.path.tag, r.text]).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
      },
    }
  },
  async chunks (state) {
    const records = new InMemoryRecordStore()
    await seedRows(records.connect(), encodeKeeping(decodeState(state)).decoded())
    const { tap, commits, reads } = tapOf(records)
    return { port: tap, records, commits, reads, on: rows(tap), text: async () => bare((await loadRows(records.connect(), null)).raw) }
  },
  bound: (says) => async (state) => {
    const store = new InMemoryStore(), commits = [], refused = []
    await store.commit(null, state)
    return { port: store, store, commits, refused, on: bounded(store, says, { commits, refused }), text: async () => bare((await store.read()).state) }
  },
  /**
   * One value over a store whose capacity is a script and no size: `carries(changed, before, next)` says whether it carries a
   * commit that changes these of `digests` (their indices) from this state. With one report for each digest, in their
   * order, `changed.length` is how many reports the commit takes. `tried`: what each commit that was formed changed,
   * the version it was formed on, and whether it was carried; `meanwhile(n)` runs before the answer
   * to the n-th. `plain()`: the store without the script, for another opening.
   */
  scripted: (digests, carries, meanwhile) => async (state) => {
    const store = new InMemoryStore(), tried = []
    await store.commit(null, state)
    const on = () => {
      const p = oneValue(store), of = new WeakMap()
      return {
        read: (k) => p.read(k), open: () => p.open(), settle: (u, read) => p.settle(u, read),
        admit (before, next) { const c = p.admit(before, next); of.set(c, { before, next }); return c },
        async prepareWrite (version, candidate) {
          const { before, next } = of.get(candidate)
          const changed = digests.flatMap((d, i) => (before.outbox[d] === next.outbox[d] || jcs(before.outbox[d]) === jcs(next.outbox[d]) ? [] : [i]))
          const one = { changed, version, next, carried: carries(changed, before, next) }
          tried.push(one)
          await meanwhile?.(tried.length)
          if (!one.carried) throw new OverCapacity('the script refuses it')
          return p.prepareWrite(version, candidate)
        },
      }
    }
    return { port: store, store, tried, on, plain: () => oneValue(store), text: async () => bare((await store.read()).state) }
  },
}

/** Lets the answer to the next commit of `over` be lost: after it was written, or instead. Answers how to take it back;
 *  that says whether an answer was lost. */
export function loseNext (over, written) {
  const { port } = over, own = Object.getOwnPropertyDescriptor(port, 'commit'), commit = port.commit.bind(port)
  let lost = false
  const back = () => { if (own) Object.defineProperty(port, 'commit', own); else delete port.commit; return lost }
  port.commit = async (...args) => {
    back(); lost = true
    if (written) await commit(...args)
    throw new Error('the answer was lost')
  }
  return back
}

/** A module that says every change it can see: of where a document waits, of its steps, and of the parts of the state
 *  the hook is run for. Two changes of a document that differ are told apart by `from` and `to`. A message that fails
 *  counts itself in the name of its contact, so a report changes the contacts too. */
export const teller = {
  name: 'teller',
  commands: {},
  changed (before, after) {
    const events = []
    const waits = (it) => { const last = it.history.at(-1); return last.status === 'awaiting-transport' ? last.reason : null }
    if (before.outbox !== after.outbox) for (const [digest, it] of Object.entries(after.outbox)) {
      const was = before.outbox[digest]
      if (waits(was) !== waits(it)) events.push({ type: 'teller.waits', digest, from: waits(was), to: waits(it) })
      if (triasOf(was) !== triasOf(it)) events.push({ type: 'teller.step', digest, from: triasOf(was), to: triasOf(it) })
    }
    for (const [id, c] of Object.entries(after.contacts)) if (before.contacts[id].petname !== c.petname) events.push({ type: 'teller.contact', id, from: before.contacts[id].petname ?? null, to: c.petname })
    for (const part of ['own', 'relationships']) if (jcs(before[part]) !== jcs(after[part])) events.push({ type: 'teller.part', part })
    return events
  },
  failures: {
    [MESSAGE]: (state, ref) => {
      const id = state.outbox[ref].recipient.contactId, c = state.contacts[id]
      return { state: { ...state, contacts: { ...state.contacts, [id]: { ...c, petname: `failed ${1 + Number((c.petname ?? '0').split(' ').at(-1))}` } } } }
    },
  },
}

export const openOn = (over, tag, { modules = [], invariants = true, retry, budgets = { resumeBudget: ALL, tickBudget: ALL } } = {}) =>
  createHolderOn(over.on, { keys: hubKeys, entropy: fixedEntropy(tag), ...(retry ? { retry } : {}) }, { invariants, modules }, budgets)

/** the state a run starts from, read by a holder of its own */
async function firstState (over) {
  const h = await openOn(over, 'first')
  const { state } = await h.snapshot()
  await h.close()
  return state
}
/** the answer to a waiting reason that a batch passed over */
const PASSED = jcs({ ok: true, outbound: [], events: [] })
/**
 * The rule of what a batch passes over, said a second time and from the front: a waiting report of a document whose
 * next report in the same batch is a waiting one again. Of an acknowledgement, what is said of a duplicate's answer
 * (`resend`) is no report of it. By `group/index`.
 */
function passedOver (state, groups, batches) {
  const acks = new Set(Object.values(state.effects).flatMap((e) => (e.ack ? [e.ack.digest] : [])))
  const known = (d) => acks.has(d) || (Object.hasOwn(state.outbox, d) && !state.outbox[d].adopted)
  const past = new Set()
  for (const { group, from, taken } of batches) {
    const part = groups[group].reports.slice(from, from + taken)
    for (const [i, r] of part.entries()) {
      const own = (x) => x.digest === r.digest && !(acks.has(x.digest) && x.resend !== undefined)
      if (r.status !== 'awaiting-transport' || !known(r.digest) || !own(r)) continue
      if (part.slice(i + 1).find(own)?.status === 'awaiting-transport') past.add(`${group}/${from + i}`)
    }
  }
  return past
}

/** a result without the numbers of its commit */
const unnumbered = (r) => jcs(r.ok ? { ...r, events: r.events.map(({ eventId: _e, commitSeq: _c, ...e }) => e) } : r)

/**
 * One run of `groups` over `over`. `cut(k)`: how many of the k reports left go into the next batch; none: singly. A
 * batch that took fewer is followed by one with the rest. `reopen()`: whether the holder is opened anew before a call.
 * `batches`: those of the run in batches this one is compared with; of what a batch passed over nothing is reported
 * singly, and the answer that is expected of it stands in the results.
 */
export async function run (over, groups, { cut, reopen = () => false, modules, tag = 'run', batches: beside } = {}) {
  const past = beside && passedOver(await firstState(over), groups, beside)
  let n = 0, given = 0
  const events = [], results = [], errors = [], heard = [], batches = []
  let h
  const open = async () => {
    if (h) await h.close()
    h = await openOn(over, `${tag}/${n++}`, { modules })
    h.subscribe((c) => { heard.push({ commitSeq: c.commitSeq, ids: c.events.map((e) => e.eventId), seqs: c.events.map((e) => e.commitSeq) }); events.push(...c.events.map(({ eventId: _e, commitSeq: _c, ...e }) => jcs(e))) })
  }
  await open()
  for (const [g, { when, reports }] of groups.entries()) {
    if (!cut) {
      for (const [i, r] of reports.entries()) {
        if (past?.has(`${g}/${i}`)) { results.push(PASSED); continue }
        given++
        if (reopen()) await open()
        try { results.push(unnumbered(await h.report(r, when))) } catch (e) { errors.push(e.code ?? String(e)); results.push('threw') }
      }
      continue
    }
    for (let from = 0; from < reports.length;) {
      if (reopen()) await open()
      const part = reports.slice(from, from + cut(reports.length - from))
      const got = await h.reportBatch(part, when)
      batches.push({ group: g, from, given: part.length, taken: got.taken, results: got.results.length })
      results.push(...got.results.map(unnumbered))
      from += got.taken
    }
  }
  const state = (await h.snapshot()).state
  return { get h () { return h }, open, given, results, errors, events, heard, batches, state, bare: bare(state), text: await over.text() }
}
