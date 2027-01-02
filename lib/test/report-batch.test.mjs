// Reports in one commit (engine.ts, #runReports): `reportBatch` leaves the state, and gives the answers and the
// events, of the same reports made one by one at the same time, whatever the reports are and however the sequence is
// cut into batches, over one value and over rows. What differs by construction is said by the tests too: one
// commitSeq, one announcement. Large values are compared by their text and never handed to an assertion.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InfraError, REPORT_BATCH_MAX, REPORT_SEARCH_MAX, createHolder, jcs } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { RECORD_LIMITS } from '../dist/record-store.js'
import { DELIVERY_FAILURES, PRE_TRANSPORT_REASONS, RECEIVER_REFUSAL_CODES } from '../dist/ports.js'
import { ATTEMPTS_MAX } from '../dist/rows-write.js'
import { createEngine } from '../dist/engine.js'
import { triasOf } from '../dist/state.js'
import { HOUR, draws, hubKeys, stock } from './resume-budget-fixture.mjs'
import { OVER, STOCKS, bare, loseNext, openOn, run, sequence, teller, witness } from './report-batch-fixture.mjs'

const same = (a, b, what) => assert.ok(a === b, what)
const SEQUENCES = 60
/** the submitted messages of a stock */
const messagesOf = (state) => Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted' && state.outbox[d].type.includes('message/'))

/** the numbers of a run's commits: each announcement under a commitSeq of its own, its events numbered from 0 */
function numbered (r) {
  let last = 0n
  for (const { commitSeq, ids, seqs } of r.heard) {
    assert.ok(BigInt(commitSeq) > last); last = BigInt(commitSeq)
    assert.deepEqual(ids, ids.map((_, i) => `${commitSeq}.${i}`))
    assert.ok(seqs.every((s) => s === commitSeq))
  }
}

for (const [stock, make] of Object.entries(STOCKS)) {
  for (const over of ['value', 'rows', 'chunks']) {
    test(`reports in batches of drawn sizes against the same reports singly, over ${over}, stock ${stock}: the same state, answers and events; one commit and one announcement a batch`, { timeout: 600_000 }, async (t) => {
      const { state, when } = await make()
      const seen = { reports: 0, passed: 0, refused: 0, unchanged: 0, due: 0, failed: 0, witnessed: 0, batches: 0, reopened: 0, commits: [0, 0] }
      for (let seed = 1; seed <= SEQUENCES; seed++) {
        const groups = sequence(draws(seed), state, when, 5)
        const modules = seed % 2 ? [witness] : []
        const size = draws(seed + 1000), again = draws(seed + 2000)
        const reopen = () => seed % 3 === 0 && again(2) === 0 && ++seen.reopened > 0
        const many = await run(await OVER[over](state), groups, { modules, cut: (k) => (seed % 5 === 0 ? k : 1 + size(k)), ...(modules.length ? {} : { reopen }) })
        const one = await run(await OVER[over](state), groups, { modules, batches: many.batches })
        seen.passed += many.batches.reduce((n, b) => n + b.taken, 0) - one.given
        assert.deepEqual(one.errors, [], `seed ${seed}`)
        same(many.bare, one.bare, `seed ${seed}: the state differs`)
        same(many.text, one.text, `seed ${seed}: what the store holds differs`)
        assert.equal(many.results.length, one.results.length)
        for (const [i, r] of one.results.entries()) assert.equal(many.results[i], r, `seed ${seed}: the answer to report ${i}`)
        same(jcs(many.events), jcs(one.events), `seed ${seed}: the events differ`)
        numbered(one); numbered(many)
        for (const b of many.batches) assert.ok(b.taken === b.given && b.results === b.given, `seed ${seed}: over a store without a bound every report is taken`)
        assert.ok(many.heard.length <= many.batches.length, 'at most one commit a batch')
        // what a cold opening reads is what was committed
        await many.open()
        same(bare((await many.h.snapshot()).state), one.bare, `seed ${seed}: the state after an opening`)
        seen.reports += one.results.length; seen.batches += many.batches.length
        seen.commits[0] += one.heard.length; seen.commits[1] += many.heard.length
        for (const r of one.results.map((x) => JSON.parse(x))) {
          if (!r.ok) { seen.refused++; assert.equal(r.code, 'unknown-digest'); continue }
          if (!r.events.length) seen.unchanged++
          if (r.nextDueAt !== undefined) seen.due++
          if (r.events.some((e) => e.status === 'failed')) seen.failed++
          if (r.events.some((e) => e.type === 'witness.failed' && e.found.length > 1)) seen.witnessed++
        }
        await one.h.close(); await many.h.close()
      }
      t.diagnostic(JSON.stringify(seen))
      // the sequences reach what they are for
      assert.ok(seen.passed > 10 && seen.reports > 1500 && seen.refused > 100 && seen.unchanged > 500 && seen.due > 20 && seen.failed > 20 && seen.reopened > 20 && seen.commits[1] < seen.commits[0], JSON.stringify(seen))
      // a failure that met the duties an earlier one had opened: the order in which it finds them is that of a state read
      if (stock === 'outgoing') assert.ok(seen.witnessed > 5 && seen.commits[1] * 2 < seen.commits[0], JSON.stringify(seen))
    })
  }
}

test('each step of a batch is judged as the commit it would have been: the check hook sees every step from the state before it, one commitSeq on, and its throw commits nothing', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [a, b, c] = Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted')
  const store = new InMemoryStore()
  await store.commit(null, state)
  const seen = []
  let refuse = false
  const engine = await createEngine({ store, keys: hubKeys }, [], {
    check (before, next, op) {
      seen.push([op.kind, op.status, BigInt(next.commitSeq) - BigInt(before.commitSeq), [a, b, c].map((d) => next.outbox[d].history.length - before.outbox[d].history.length), Object.isFrozen(before.outbox)])
      if (refuse && op.status === 'failed') throw new Error('refused by the check')
    },
  })
  const reports = [{ digest: a, status: 'accepted' }, { digest: 'uEiUnknown', status: 'accepted' }, { digest: b, status: 'delivered', late: false }, { digest: a, status: 'accepted' }, { digest: c, status: 'failed', reason: 'oversize' }]
  const at = Math.max(when, state.lastWhen)
  assert.equal((await engine.reportBatch(reports, at)).taken, 5)
  assert.deepEqual(seen, [['report', 'accepted', 1n, [1, 0, 0], true], ['report', 'delivered', 1n, [0, 1, 0], true], ['report', 'failed', 1n, [0, 0, 1], true], ['report', undefined, 1n, [1, 1, 1], true]])
  refuse = true
  const d = Object.keys(state.outbox).filter((x) => triasOf(state.outbox[x]) === 'submitted')[3]
  const before = await store.read()
  await assert.rejects(engine.reportBatch([{ digest: a, status: 'delivered', late: false }, { digest: d, status: 'failed', reason: 'oversize' }, { digest: a, status: 'accepted' }], at + 1), /refused by the check/)
  assert.equal((await store.read()).version, before.version)
})

/** what is no report, whatever document it names: `digest` is put in where a form has one */
const MALFORMED = (digest) => [
  { digest }, { digest, status: 'sent' }, { digest, status: 'submitted' }, { digest, status: 'toString' }, { digest, status: null }, { digest, status: ['accepted'] }, { digest, status: () => 1 }, { digest, status: 'sent', resend: 1 },
  { digest, status: 'failed' }, { digest, status: 'failed', reason: 'bored' }, { digest, status: 'failed', reason: 'offline' }, { digest, status: 'failed', reason: 'task-expired' }, { digest, status: 'failed', reason: ['oversize'] },
  { digest, status: 'failed', reason: 'rejected-by-receiver' }, { digest, status: 'failed', reason: 'rejected-by-receiver', code: 'idConflict' },
  { digest, status: 'awaiting-transport' }, { digest, status: 'awaiting-transport', reason: 'x' }, { digest, status: 'awaiting-transport', reason: 'oversize', resend: 1 },
  { digest, status: 'accepted', held: 'yes' }, { digest, status: 'accepted', held: false }, { digest, status: 'delivered', late: 'no' }, { digest, status: 'accepted', resend: 0 }, { digest, status: 'accepted', resend: '1' }, { digest, status: 'delivered', late: false, resend: 1.5 },
  { digest, status: 'accepted', more: 1n }, { digest, status: 'accepted', x: NaN },
]

test('what is no report rejects a single call and the whole batch, whatever document it names and wherever it stands: nothing committed, nothing announced, and the holder goes on', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [x, y, z, done] = messagesOf(state), over = await OVER.value(state), h = await openOn(over, 'none')
  const ack = Object.values(state.effects).find((e) => e.ack && !e.ack.sent).ack.digest
  await h.report({ digest: done, status: 'delivered', late: false }, when)
  let heard = 0
  h.subscribe(() => { heard++ })
  const text = await over.text(), good = [{ digest: x, status: 'accepted' }, { digest: y, status: 'accepted' }]
  const none = [undefined, null, 7, 'text', [], {}, { digest: 1, status: 'accepted' }, { status: 'accepted' }, ...[z, 'uEiUnknown', '__proto__', ack, done].flatMap(MALFORMED)]
  // (what is no JSON value is refused as such, by jcs)
  const not = (e) => /^not a delivery report: |^jcs: |serialize a BigInt/.test(e.message)
  for (const [i, bad] of none.entries()) {
    await assert.rejects(h.report(bad, when), not, `${i}, singly`)
    for (const reports of [[bad, ...good], [good[0], bad, good[1]], [...good, bad]]) await assert.rejects(h.reportBatch(reports, when), not, `${i}, in a batch`)
    assert.equal(heard, 0, String(i))
    same(await over.text(), text, `${i}: something was committed`)
  }
  assert.deepEqual((await h.reportBatch([good[0], { digest: 'uEiUnknown', status: 'accepted' }, good[1]], when)).results.map((r) => r.ok), [true, false, true])
  assert.equal(heard, 1)
})

test('what has the form of a report is stored or answered, never thrown: every status with every reason and code, of a document in every state; late may be missing, and other members are no fault', async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state), ack = Object.values(state.effects).find((e) => e.ack && !e.ack.sent).ack.digest
  const forms = [
    { status: 'accepted' }, { status: 'accepted', held: true }, { status: 'accepted', held: undefined }, { status: 'delivered' }, { status: 'delivered', late: false }, { status: 'delivered', late: true }, { status: 'accepted', resend: 1 },
    ...PRE_TRANSPORT_REASONS.map((reason) => ({ status: 'awaiting-transport', reason })),
    ...DELIVERY_FAILURES.filter((r) => r !== 'rejected-by-receiver').map((reason) => ({ status: 'failed', reason })),
    ...RECEIVER_REFUSAL_CODES.map((code) => ({ status: 'failed', reason: 'rejected-by-receiver', code })),
    { status: 'accepted', since: 'a member of a later form' },
  ]
  assert.ok(forms.length > 20)
  for (const before of [null, { status: 'accepted' }, { status: 'failed', reason: 'oversize' }, { status: 'delivered', late: false }]) for (const form of forms) {
    const over = await OVER.value(state), h = await openOn(over, 'forms')
    if (before) await h.report({ digest: digests[0], ...before }, when)
    const got = await h.reportBatch([digests[0], ack, 'uEiUnknown', '__proto__'].map((digest) => ({ digest, ...form })), when)
    assert.deepEqual(got.results.map((r) => r.ok), [true, true, false, false], JSON.stringify(form))
    if (!before) assert.equal((await h.snapshot()).state.outbox[digests[0]].history.at(-1).status, form.status)
    await h.close()
    await (await openOn(over, 'again')).close()   // what is stored decodes
  }
})

test('a step that no commit could hold ends the batch, also where a later report would have made it good again', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [a, b] = messagesOf(state), id = 'witness:broken'
  const module = { name: 'broken', commands: {}, duties: { witness: { v: 1, apply: (s) => ({ state: s }) } }, failures: { [state.outbox[a].type]: (s, ref, at) => ({ state: { ...s, duties: { ...s.duties, [id]: { kind: 'witness', v: ref === a ? 1.5 : 1, id, ref, dueAt: at + 1000 } } } }) } }
  const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' })
  const over = await OVER.value(state), h = await openOn(over, 'broken', { modules: [module], invariants: false }), text = await over.text()
  await assert.rejects(h.reportBatch([fail(a), fail(b)], when), /at \$\.duties/)
  same(await over.text(), text, 'nothing committed')
  assert.equal((await h.reportBatch([fail(b)], when)).taken, 1)
})

test('the arguments of a batch, and a batch in which nothing holds; reports are bound at the call', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [x, y] = messagesOf(state)
  const over = await OVER.value(state), h = await openOn(over, 'args')
  for (const bad of [undefined, null, {}, 'accepted', { length: 1 }, new Set()]) await assert.rejects(h.reportBatch(bad, when), TypeError)
  for (const bad of [undefined, -1, 1.5, '0']) await assert.rejects(h.reportBatch([], bad), TypeError)
  // nothing to do: no commit, not even of a raised time
  const text = await over.text()
  assert.deepEqual(await h.reportBatch([], when + 1000), { taken: 0, results: [] })
  assert.deepEqual((await h.reportBatch([{ digest: 'uEiUnknown', status: 'accepted' }], when + 1000)).results, [{ ok: false, code: 'unknown-digest' }])
  same(await over.text(), text, 'a batch in which nothing holds commits nothing')
  // bound at the call: what the caller does to its objects later reaches nothing
  const mine = [{ digest: x, status: 'accepted' }], p = h.reportBatch(mine, when)
  mine[0].status = 'failed'; mine.push({ digest: y, status: 'accepted' })
  const got = await p
  assert.equal(got.taken, 1); assert.equal(got.results[0].events[0].status, 'accepted')
  await h.close()
  await assert.rejects(h.reportBatch([], when), { code: 'closed' })
})

test('the times a batch names and leaves: reports that change nothing commit a later time once; the report by which a tick has something to say names the present, the ones around it their own', async () => {
  const { state, when } = await STOCKS.outgoing()
  const over = await OVER.value(state), h = await openOn(over, 'times', { modules: [witness] })
  const [a, b, c, d] = Object.keys(state.outbox).filter((x) => triasOf(state.outbox[x]) === 'submitted' && state.outbox[x].type.includes('message/'))
  const heard = []
  h.subscribe((x) => { heard.push(x.events.length) })
  await h.report({ digest: a, status: 'accepted' }, when)
  const again = await h.reportBatch([{ digest: a, status: 'accepted' }, { digest: 'uEiUnknown', status: 'accepted' }, { digest: a, status: 'awaiting-transport', reason: 'offline' }], when + 5000)
  assert.deepEqual(again.results.map((r) => r.ok), [true, false, true])
  const s = (await h.snapshot()).state
  assert.equal(s.lastWhen, when + 5000)
  assert.equal(heard.length, 2)
  const at = when + 6000, fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' })
  // the witness' tick fails from the second failed message on: that report names it, once
  const r = await h.reportBatch([fail(b), fail(c), fail(d)], at)
  assert.deepEqual(r.results.map((x) => x.nextDueAt - at), [60_000, 0, 60_000])
  assert.equal(heard.length, 3)
})

test('a batch longer than REPORT_BATCH_MAX is taken up to it; the rest is untouched and handed in again', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [d] = Object.keys(state.outbox).filter((x) => triasOf(state.outbox[x]) === 'submitted')
  const h = await createHolder({ store: await (async () => { const s = new InMemoryStore(); await s.commit(null, state); return s })(), keys: hubKeys })
  assert.equal(REPORT_BATCH_MAX, 256)
  const reports = [...Array.from({ length: REPORT_BATCH_MAX }, (_, i) => ({ digest: 'uEiUnknown' + i, status: 'accepted' })), { digest: d, status: 'accepted' }]
  const first = await h.reportBatch(reports, when)
  assert.equal(first.taken, 256); assert.equal(first.results.length, 256)
  assert.equal(triasOf((await h.snapshot()).state.outbox[d]), 'submitted')
  const rest = await h.reportBatch(reports.slice(first.taken), when)
  assert.equal(rest.taken, 1); assert.equal(rest.results[0].events[0].digest, d)
})

test('over a store with a bound on a commit: a batch that does not fit is taken from the front as far as a half of it fits, says so, and handed in again it ends as the single reports do; nothing is committed twice', { timeout: 600_000 }, async (t) => {
  const { state, when } = await STOCKS.outgoing()
  const says = { bytes: 1e6, rows: 5 }
  let partial = 0, whole = 0
  for (let seed = 1; seed <= 20; seed++) {
    const groups = sequence(draws(seed), state, when, 4)
    const over = await OVER.bound(says)(state), many = await run(over, groups, { cut: (k) => k })
    const one = await run(await OVER.bound(says)(state), groups, { batches: many.batches })
    assert.deepEqual(one.errors, [])
    same(many.bare, one.bare, `seed ${seed}: the state differs`)
    same(many.text, one.text, `seed ${seed}: what the store holds differs`)
    assert.deepEqual(many.results, one.results, `seed ${seed}`)
    same(jcs(many.events), jcs(one.events), `seed ${seed}: the events differ`)
    assert.equal(over.commits.length, many.heard.length)
    for (const b of many.batches) { assert.ok(b.taken >= 1 && b.results === b.taken); if (b.taken < b.given) partial++; else whole++ }
  }
  t.diagnostic(JSON.stringify({ partial, whole }))
  assert.ok(partial > 5 && whole > 5, JSON.stringify({ partial, whole }))
})

test('a report larger than a commit alone: the batch is taken up to it at most; as the first it rejects store-capacity as report does, nothing committed, and the others go through', async () => {
  const { state, when } = await STOCKS.outgoing()
  const s = structuredClone(state)
  const [a, b, big, c] = Object.keys(s.outbox).filter((d) => triasOf(s.outbox[d]) === 'submitted' && s.outbox[d].type.includes('message/'))
  s.outbox[big].envelope.ciphertext = 'A'.repeat(60_000)
  const over = await OVER.bound({ bytes: 50_000, rows: 1000 })(s), h = await openOn(over, 'big', { retry: { commitAttempts: 1 } })   // forming the batch smaller is no conflict
  const of = (d) => ({ digest: d, status: 'accepted' })
  await assert.rejects(h.report(of(big), when), { code: 'store-capacity' })
  const got = await h.reportBatch([a, b, big, c].map(of), when)
  assert.deepEqual([got.taken, got.results.length, over.refused.length, over.commits.length], [2, 2, 2, 1])
  const text = await over.text()
  await assert.rejects(h.reportBatch([big, c].map(of), when), { code: 'store-capacity' })
  same(await over.text(), text, 'nothing committed')
  assert.equal((await h.reportBatch([of(c)], when)).taken, 1)
  const end = (await h.snapshot()).state
  assert.deepEqual([a, b, big, c].map((d) => triasOf(end.outbox[d])), ['accepted', 'accepted', 'submitted', 'accepted'])
})

test('over the logical rows a batch whose rows are more than RECORD_LIMITS carry is taken in part', { timeout: 120_000 }, async () => {
  const { state, when } = await STOCKS.outgoing()
  const s = structuredClone(state)
  const digests = Object.keys(s.outbox).filter((d) => triasOf(s.outbox[d]) === 'submitted' && s.outbox[d].type.includes('message/')).slice(0, 9)
  for (const d of digests) s.outbox[d].envelope.ciphertext = 'A'.repeat(4 * 1024 * 1024)
  const over = await OVER.rows(s), h = await openOn(over, 'rows', { invariants: false })
  const reports = digests.map((digest) => ({ digest, status: 'accepted' }))
  const first = await h.reportBatch(reports, when)
  assert.equal(first.taken, 5)
  assert.equal((await h.reportBatch(reports.slice(first.taken), when)).taken, 4)
  const end = (await h.snapshot()).state
  assert.ok(digests.every((d) => triasOf(end.outbox[d]) === 'accepted'))
})

test('a commit that meets another one forms the whole batch again on what stands; one whose outcome is unknown is settled, its events announced once, and the batch made again changes nothing', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [a, b, c] = Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted')
  const inner = new InMemoryStore()
  await inner.commit(null, state)
  let next = null, commits = 0
  const store = { read: () => inner.read(), async commit (v, x) { commits++; const f = next; next = null; return f ? f(v, x) : inner.commit(v, x) } }
  const h = await createHolder({ store, keys: hubKeys }, { invariants: true }), other = await createHolder({ store: inner, keys: hubKeys })
  const heard = []
  h.subscribe((x) => { heard.push(x.events.filter((e) => e.type === 'delivery.status').map((e) => [e.digest, e.status])) })
  next = async (v, x) => { await other.report({ digest: a, status: 'delivered', late: false }, when); return inner.commit(v, x) }
  const reports = [{ digest: a, status: 'accepted' }, { digest: b, status: 'accepted' }]
  const met = await h.reportBatch(reports, when)
  assert.deepEqual(met.results.map((r) => r.events.length), [0, 1], 'the first was ended by the other opening')
  assert.equal(commits, 2)
  assert.deepEqual(heard, [[[b, 'accepted']]])
  next = async (v, x) => { await inner.commit(v, x); throw new Error('the answer was lost') }
  const lost = [{ digest: c, status: 'accepted' }, { digest: b, status: 'delivered', late: false }]
  await assert.rejects(h.reportBatch(lost, when), { code: 'unknown-commit-outcome' })
  assert.equal(heard.length, 1)
  const again = await h.reportBatch(lost, when)
  assert.deepEqual(again.results.map((r) => [r.ok, r.events.length]), [[true, 0], [true, 0]])
  assert.deepEqual(heard.slice(1), [[[c, 'accepted'], [b, 'delivered']]])
  assert.equal(commits, 3)
})

test('a module that says where a document waits: two reasons in one batch whose answer is lost are said as the last one, once, also when the batch is handed in again, at the same time or later', async () => {
  const { state, when } = await STOCKS.outgoing(), [digest] = messagesOf(state)
  const wait = (reason) => ({ digest, status: 'awaiting-transport', reason }), reports = [wait('offline'), wait('transport-unreachable')]
  const said = async (written, later) => {
    const over = await OVER.value(state), h = await openOn(over, 'said', { modules: [teller] }), heard = []
    h.subscribe((c) => { heard.push(...c.events.map((e) => [e.eventId, e.from, e.to])) })
    loseNext(over, written)
    await assert.rejects(h.reportBatch(reports, when), { code: 'unknown-commit-outcome' })
    assert.deepEqual(heard, [], 'nothing is announced before the outcome is known')
    const again = await h.reportBatch(reports, when + later)
    assert.deepEqual(again.results.map((r) => [r.ok, r.events.length]), [[true, 0], [true, written ? 0 : 1]])
    await h.reportBatch(reports, when + later)
    const { state: s } = await h.snapshot()
    assert.equal(s.outbox[digest].history.at(-1).at, written ? when : when + later)
    return heard
  }
  const seq = BigInt(state.commitSeq) + 1n
  for (const written of [true, false]) for (const later of [0, HOUR]) assert.deepEqual(await said(written, later), [[`${seq}.0`, null, 'transport-unreachable']], `${written} ${later}`)
  // singly each reason is said: what the batch leaves out, and what handing it in singly afterwards would say
  const h = await openOn(await OVER.value(state), 'singly', { modules: [teller] }), heard = []
  h.subscribe((c) => { heard.push(...c.events.map((e) => [e.from, e.to])) })
  await h.reportBatch(reports, when)
  for (const r of reports) await h.report(r, when)
  assert.deepEqual(heard, [[null, 'transport-unreachable'], ['transport-unreachable', 'offline'], ['offline', 'transport-unreachable']])
})

for (const format of ['value', 'rows', 'chunks', 'bound']) test(`batches whose answers are lost, over ${format}, written or not, handed in again at the same time or later: every event is announced once, the module's too, and the state is that of batches whose answers came`, { timeout: 600_000 }, async (t) => {
  const seen = { lost: 0, written: 0, divided: 0, waits: 0, contacts: 0, steps: 0 }
  /** the histories without their times */
  const histories = (s) => jcs(Object.fromEntries(Object.entries(s.outbox).map(([d, it]) => [d, it.history.map((x) => [x.status, x.reason ?? null])])))
  for (const [stock, make] of Object.entries(STOCKS)) {
    const { state, when } = await make()
    const open = () => (format === 'bound' ? OVER.bound({ bytes: 1e6, rows: 5 }) : OVER[format])(state)
    /** `lose`: undefined, or whether the commit whose answer is lost was written; each batch of the reports loses one */
    const go = async (reports, later, lose) => {
      const over = await open(), h = await openOn(over, 'lost', { modules: [teller] }), heard = []
      h.subscribe((c) => { heard.push(...c.events.map(({ eventId: _e, commitSeq: _c, ...e }) => e)) })
      for (let rest = reports; rest.length;) {
        let got
        if (lose !== undefined) {
          const back = loseNext(over, lose)
          try { got = await h.reportBatch(rest, when) } catch (e) { assert.equal(e.code, 'unknown-commit-outcome') }
          assert.equal(back(), got === undefined)
          if (got === undefined) { seen.lost++; if (lose) seen.written++ }
        }
        got ??= await h.reportBatch(rest, when + later)
        if (got.taken < rest.length) seen.divided++
        // once more, what was taken: nothing is said, and at the same time nothing is committed
        const n = heard.length, seq = (await h.snapshot()).commitSeq
        for (const at of [when + later, when + later + 1]) {
          const again = await h.reportBatch(rest.slice(0, got.taken), at)
          assert.ok(again.taken === got.taken && again.results.every((r) => !r.ok || r.events.length === 0))
          assert.equal(heard.length, n)
          if (at === when + later) assert.equal((await h.snapshot()).commitSeq, seq)
        }
        rest = rest.slice(got.taken)
      }
      const s = (await h.snapshot()).state, text = await over.text()
      await h.close()
      return { heard, state: s, text }
    }
    for (let seed = 1; seed <= (format === 'value' ? 40 : 15); seed++) {
      const [{ reports }] = sequence(draws(seed + 3000), state, when, 1), what = `${stock}, seed ${seed}`
      for (const later of [0, HOUR]) for (const lose of [true, false]) {
        const ref = await go(reports, later), had = await go(reports, later, lose)
        same(histories(had.state), histories(ref.state), `${what}: the histories differ`)
        if (format !== 'bound') same(jcs(had.heard), jcs(ref.heard), `${what}: the events differ`)
        if (format !== 'bound' && later === 0) same(had.text, ref.text, `${what}: what the store holds differs`)
        // whatever the cut: no step twice, and the reasons said of a document are some of those reported, in order
        const steps = had.heard.filter((e) => e.type === 'delivery.status').map((e) => jcs(e))
        assert.equal(new Set(steps).size, steps.length, `${what}: a step is said twice`)
        for (const digest of new Set(reports.map((r) => r.digest))) {
          const reasons = reports.filter((r) => r.digest === digest && r.status === 'awaiting-transport').map((r) => r.reason)
          let from = 0
          for (const e of had.heard) if (e.type === 'teller.waits' && e.digest === digest && e.to !== null) {
            from = reasons.indexOf(e.to, from) + 1
            assert.ok(from > 0, `${what}: a reason is said again`)
            seen.waits++
          }
        }
        seen.steps += had.heard.filter((e) => e.type === 'teller.step').length
        seen.contacts += had.heard.filter((e) => e.type === 'teller.contact').length
      }
    }
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.lost > 60 && seen.written > 30 && seen.waits > 30 && seen.contacts > 10 && seen.steps > 100, JSON.stringify(seen))
  if (format === 'bound') assert.ok(seen.divided > 30, JSON.stringify(seen))
})

test('a batch taken in part passes over what the reports it took overtake, not what the rest would: the last reason among them stands until the rest comes', async () => {
  const { state, when } = await STOCKS.outgoing(), [a, ...others] = messagesOf(state)
  const over = await OVER.bound({ bytes: 1e6, rows: 5 })(state), h = await openOn(over, 'part', { modules: [teller] }), said = []
  h.subscribe((c) => { said.push(...c.events.filter((e) => e.type === 'teller.waits').map((e) => e.to)) })
  const wait = (reason) => ({ digest: a, status: 'awaiting-transport', reason })
  const more = [...others, ...Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted' && !state.outbox[d].type.includes('message/'))].slice(0, 12)
  assert.equal(more.length, 12)
  const reports = [wait('transport-unreachable'), wait('offline'), ...more.map((digest) => ({ digest, status: 'accepted' })), wait('transport-unreachable')]
  const { taken } = await h.reportBatch(reports, when)
  assert.ok(taken >= 2 && taken < reports.length, String(taken))
  assert.equal((await h.snapshot()).state.outbox[a].history.at(-1).reason, 'offline')
  for (let from = taken; from < reports.length;) from += (await h.reportBatch(reports.slice(from), when)).taken
  assert.deepEqual(said, ['offline', 'transport-unreachable'])
})

test('an acknowledgement waits for its own reports: what is said of the answer to a duplicate overtakes no reason and ends no waiting, and a batch handed in again commits nothing', async () => {
  const { state, when } = await STOCKS.outgoing(), [eff, { ack: { digest } }] = Object.entries(state.effects).find(([, e]) => e.ack?.due && !e.ack.sent)
  const wait = (reason, resend) => ({ digest, status: 'awaiting-transport', reason, ...(resend ? { resend } : {}) })
  for (const [reports, held] of [
    [[wait('offline'), wait('transport-unreachable', 1)], 'offline'],
    [[wait('offline'), { digest, status: 'accepted', resend: 1 }, wait('transport-unreachable')], 'transport-unreachable'],
  ]) {
    const h = await openOn(await OVER.value(state), 'ack')
    await h.reportBatch(reports, when)
    const { state: first, commitSeq } = await h.snapshot()
    assert.equal(first.effects[eff].ack.held, held)
    await h.reportBatch(reports, when)
    assert.equal((await h.snapshot()).commitSeq, commitSeq)
  }
})

test('the timer after an answer that was lost: the batch handed in again names what the reports would name singly, handed in again after the same loss', async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b] = messagesOf(state)
  const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' }), due = []
  for (const written of [true, false]) {
    const over = await OVER.value(state), h = await openOn(over, 'timer', { modules: [witness] })
    loseNext(over, written)
    await assert.rejects(h.reportBatch([fail(a), fail(b)], when), { code: 'unknown-commit-outcome' })
    const batch = (await h.reportBatch([fail(a), fail(b)], when)).results.map((r) => r.nextDueAt)
    const other = await OVER.value(state), g = await openOn(other, 'timer', { modules: [witness] }), singly = []
    for (const d of [a, b]) {
      loseNext(other, written)
      await assert.rejects(g.report(fail(d), when), { code: 'unknown-commit-outcome' })
      singly.push((await g.report(fail(d), when)).nextDueAt)
    }
    assert.deepEqual(batch, singly); due.push(batch.map((x) => x !== undefined))
  }
  assert.deepEqual(due, [[false, false], [true, true]])
})

test('the check hook sees the commit of a batch too, from the state read to the state written: a rule that a commit changes one document at most refuses two of them, with nothing committed, and lets them through singly', async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b] = messagesOf(state)
  const over = await OVER.value(state), seen = [], heard = []
  const engine = await createEngine({ store: over.store, keys: hubKeys }, [], {
    check (before, next, op) {
      const n = Object.keys(next.outbox).filter((d) => next.outbox[d] !== before.outbox[d] && jcs(next.outbox[d]) !== jcs(before.outbox[d])).length
      seen.push([op.status, n, before.commitSeq, bare(next)])
      if (n > 1) throw new Error('more than one document')
    },
  })
  engine.subscribe((c) => { heard.push(c.events.length) })
  const reports = [a, b].map((digest) => ({ digest, status: 'accepted' })), text = await over.text(), { version } = await over.store.read()
  // also where the last report changes nothing
  for (const batch of [reports, [...reports, reports[0]]]) {
    await assert.rejects(engine.reportBatch(batch, when), /more than one document/)
    assert.deepEqual(seen.splice(0).map((x) => x.slice(0, 3)), [['accepted', 1, state.commitSeq], ['accepted', 1, state.commitSeq], [undefined, 2, state.commitSeq]])
  }
  same(await over.text(), text, 'nothing committed'); assert.equal((await over.store.read()).version, version); assert.deepEqual(heard, [])
  // two changes of one document are one of the commit; it is judged on the state that is written
  await engine.reportBatch([{ digest: a, status: 'accepted' }, { digest: a, status: 'delivered', late: false }, { digest: a, status: 'accepted' }], when)
  assert.deepEqual(seen.map((x) => x.slice(0, 2)), [['accepted', 1], ['delivered', 1], [undefined, 1]])
  same(seen.at(-1)[3], await over.text(), 'the check saw what was written')
  // one report that changes something: its step is the commit, judged once
  seen.length = 0
  await engine.reportBatch([{ digest: 'uEiUnknown', status: 'accepted' }, reports[1], reports[1]], when)
  assert.deepEqual(seen.map((x) => x.slice(0, 2)), [['accepted', 1]])
})

test('several waiting steps in a row, as a library before this rule left them: the same reason and every outcome leave them, another reason takes the place of all while the document is submitted', async () => {
  const { state, when } = await STOCKS.outgoing(), s = structuredClone(state), d = messagesOf(s)
  const old = ['offline', 'transport-unreachable', 'offline'].map((reason, i) => ({ status: 'awaiting-transport', at: when - 3 + i, reason }))
  const before = Object.fromEntries(d.map((x) => [x, structuredClone(s.outbox[x].history)]))
  for (const x of d) s.outbox[x].history.push(...old)
  const wait = (reason) => ({ status: 'awaiting-transport', reason })
  const cases = [
    [[wait('offline')], old],
    [[wait('offline'), { status: 'accepted' }], [...old, { status: 'accepted', at: when }]],
    [[{ status: 'accepted' }, wait('transport-unreachable')], [...old, { status: 'accepted', at: when }]],
    [[{ status: 'failed', reason: 'oversize' }], [...old, { status: 'failed', at: when, reason: 'oversize' }]],
    [[{ status: 'delivered', late: false }], [...old, { status: 'delivered', at: when, late: false }]],
    [[wait('transport-unreachable')], [{ ...wait('transport-unreachable'), at: when }]],
    [[wait('transport-unreachable'), { status: 'accepted' }], [{ ...wait('transport-unreachable'), at: when }, { status: 'accepted', at: when }]],
  ]
  const [x] = d
  for (const batch of [true, false]) for (const [reports, after] of cases) {
    const h = await openOn(await OVER.value(s), 'old'), of = reports.map((r) => ({ digest: x, ...r }))
    if (batch) await h.reportBatch(of, when); else for (const r of of) await h.report(r, when)
    assert.deepEqual((await h.snapshot()).state.outbox[x].history, [...before[x], ...after], JSON.stringify(reports))
    await h.close()
  }
})

test('at the bound on the rows of a commit: a batch whose commit has exactly RECORD_LIMITS.commitRows is taken whole, one row less too; with one row more half of it is taken, and nothing larger reaches the store', { timeout: 300_000 }, async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state).slice(0, 4), reports = digests.map((digest) => ({ digest, status: 'failed', reason: 'oversize' }))
  /** a failed message opens so many duties: a row each */
  const opens = (extra) => ({
    name: 'opens', commands: {}, duties: { opened: { v: 1, apply: (s) => ({ state: s }) } },
    failures: {
      [state.outbox[digests[0]].type]: (s, ref, at) => {
        const n = 1000 + (ref === digests[3] ? extra : 0), duties = { ...s.duties }
        for (let i = 0; i < n; i++) { const id = `opened:${ref}:${i}`; duties[id] = { kind: 'opened', v: 1, id, ref, dueAt: at + 1000 } }
        return { state: { ...s, duties } }
      },
    },
  })
  const taken = async (extra) => {
    const over = await OVER.rows(state), h = await openOn(over, 'rows-bound', { modules: [opens(extra)], invariants: false })
    const got = await h.reportBatch(reports, when), first = over.commits.map((c) => c.rows)
    if (got.taken < 4) assert.equal((await h.reportBatch(reports.slice(got.taken), when)).taken, 4 - got.taken)
    const end = (await h.snapshot()).state
    assert.ok(digests.every((d) => triasOf(end.outbox[d]) === 'failed'))
    assert.equal(Object.keys(end.duties).filter((d) => d.startsWith('opened:')).length, 4000 + extra)
    await h.close()
    return { taken: got.taken, rows: first }
  }
  const { rows: [base] } = await taken(0), room = RECORD_LIMITS.commitRows - base
  assert.ok(room > 1, String(base))
  assert.deepEqual(await taken(room - 1), { taken: 4, rows: [RECORD_LIMITS.commitRows - 1] })
  assert.deepEqual(await taken(room), { taken: 4, rows: [RECORD_LIMITS.commitRows] })
  const more = await taken(room + 1)
  assert.equal(more.taken, 2); assert.equal(more.rows.length, 1); assert.ok(more.rows[0] < RECORD_LIMITS.commitRows)
})

test('at the bound on the bytes of a commit: exactly RECORD_LIMITS.commitBytes and one byte less are taken whole; with one byte more half of the batch is taken', { timeout: 300_000 }, async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state).slice(0, 8), reports = digests.map((digest) => ({ digest, status: 'accepted' })), MIB = 1024 * 1024
  const taken = async (length) => {
    const s = structuredClone(state)
    for (const [i, d] of digests.entries()) s.outbox[d].envelope.ciphertext = 'A'.repeat(i < 7 ? 4 * MIB : length)
    const over = await OVER.rows(s), h = await openOn(over, 'bytes-bound', { invariants: false })
    const got = await h.reportBatch(reports, when), first = over.commits.map((c) => c.bytes)
    if (got.taken < 8) assert.equal((await h.reportBatch(reports.slice(got.taken), when)).taken, 8 - got.taken)
    await h.close()
    return { taken: got.taken, bytes: first }
  }
  // (the text of a row in fragments: as long as its characters, but for the header of each fragment, whose number is
  // the same between the second length and the exact one)
  const { bytes: [far] } = await taken(3 * MIB)
  const near = 3 * MIB + (RECORD_LIMITS.commitBytes - far) - 4096
  const { bytes: [close] } = await taken(near)
  const exact = near + RECORD_LIMITS.commitBytes - close
  assert.deepEqual(await taken(exact), { taken: 8, bytes: [RECORD_LIMITS.commitBytes] })
  assert.deepEqual(await taken(exact - 1), { taken: 8, bytes: [RECORD_LIMITS.commitBytes - 1] })
  const more = await taken(exact + 1)
  assert.equal(more.taken, 4); assert.equal(more.bytes.length, 1); assert.ok(more.bytes[0] < RECORD_LIMITS.commitBytes)
})

test('whether a tick has something to do is asked once a batch where it has not; where it has, the report that made it so names the present, as alone; what a later report of the batch undid is not named', async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state).slice(0, 6), failed = (s) => digests.filter((d) => triasOf(s.outbox[d]) === 'failed').length
  let asked = 0
  const module = (over) => ({
    name: 'odd', commands: {},
    retain (s) { asked++; return over(failed(s)) ? { ...s, profile: { ...s.profile, displayName: 'let go' } } : s },
  })
  const open = async (over) => openOn(await OVER.value(state), 'asked', { modules: [module(over)] })
  const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' }), at = when + 1000
  const now = (r) => r.results.map((x) => x.nextDueAt === at)
  const both = async (over, k) => {
    const h = await open(over), g = await open(over), single = []
    for (const d of digests.slice(0, k)) single.push((await h.report(fail(d), at)).nextDueAt === at)
    asked = 0
    const batch = now(await g.reportBatch(digests.slice(0, k).map(fail), at)), n = asked
    await h.close(); await g.close()
    return { single, batch, asked: n }
  }
  const none = await both(() => false, 6)
  assert.deepEqual(none, { single: Array(6).fill(false), batch: Array(6).fill(false), asked: 1 })
  // from the fourth on: that one names it, and no state is asked of twice
  const fourth = await both((n) => n >= 4, 6)
  assert.deepEqual(fourth.single, [false, false, false, true, false, false])
  assert.deepEqual(fourth.batch, fourth.single)
  assert.equal(fourth.asked, 6)
  // odd numbers: each odd one alone; a batch that leaves an odd one says the same, one that leaves an even one nothing
  const odd = await both((n) => n % 2 === 1, 5)
  assert.deepEqual(odd.single, [true, false, true, false, true])
  assert.deepEqual(odd.batch, odd.single)
  const even = await both((n) => n % 2 === 1, 6)
  assert.deepEqual([even.single, even.batch, even.asked], [[true, false, true, false, true, false], Array(6).fill(false), 1])
})

test('several reports of one star in a batch: delivered takes its envelope away, once, and what follows about it changes nothing; the rows are those of single reports', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [star, other] = Object.keys(state.outbox).filter((d) => state.outbox[d].type.endsWith('/star/0.2'))
  const of = (digest, status, more) => ({ digest, status, ...more })
  const reports = [
    of(star, 'accepted'), of(star, 'accepted'), of(star, 'accepted', { held: true }), of(star, 'delivered', { late: false }), of(star, 'delivered', { late: false }), of(star, 'accepted'), of(star, 'failed', { reason: 'unroutable' }), of(star, 'awaiting-transport', { reason: 'offline' }),
    of(other, 'failed', { reason: 'unroutable' }), of(other, 'delivered', { late: true }), of(other, 'delivered', { late: true }),
  ]
  for (const over of ['value', 'rows']) {
    const a = await OVER[over](state), b = await OVER[over](state), h = await openOn(a, 'star'), g = await openOn(b, 'star')
    const single = []
    for (const r of reports) single.push((await h.report(r, when)).events.map((e) => [e.type, e.status]))
    const batch = await g.reportBatch(reports, when)
    assert.deepEqual(batch.results.map((r) => r.events.map((e) => [e.type, e.status])), single)
    assert.deepEqual(batch.results.map((r) => r.events.filter((e) => e.type === 'delivery.status').length), [1, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0])
    same(await b.text(), await a.text(), `over ${over}: what stands differs`)
    const end = (await g.snapshot()).state
    for (const d of [star, other]) assert.deepEqual([Object.hasOwn(end.outbox[d], 'envelope'), end.outbox[d].history.at(-1).status], [false, 'delivered'])
    assert.ok(Object.hasOwn(state.outbox[star], 'envelope'))
    await h.close(); await g.close()
  }
})

test('beside what a budgeted resume set aside: the report of a batch that makes room for the piece names the present, as alone, and the rounds that follow end in the same state', async () => {
  const { state, when } = await STOCKS.outgoing()
  const s = structuredClone(state)
  const big = Object.keys(s.outbox).find((d) => s.outbox[d].type.endsWith('/star/0.2')), [a, b] = messagesOf(s)
  s.outbox[big].envelope.ciphertext = 'A'.repeat(60_000)
  const at = when + HOUR
  const open = async () => {
    const over = await OVER.bound({ bytes: 50_000, rows: 1000 })(s), h = await openOn(over, 'aside', { budgets: {} }), aside = []
    let rounds = 0
    const settle = async () => { for (;;) { rounds++; const r = await h.resume(at); aside.push(...r.events.filter((e) => e.type === 'work.oversized')); if (r.nextDueAt === undefined || r.nextDueAt > at) return } }
    await settle()
    assert.ok(rounds > 1 && aside.length === 1, JSON.stringify({ rounds, aside }))
    return { h, settle, over }
  }
  const reports = [{ digest: a, status: 'accepted' }, { digest: big, status: 'delivered', late: false }, { digest: b, status: 'accepted' }, { digest: big, status: 'accepted' }]
  const one = await open(), many = await open(), single = []
  for (const r of reports) single.push((await one.h.report(r, at)).nextDueAt)
  const got = await many.h.reportBatch(reports, at)
  assert.equal(got.taken, 4)
  assert.deepEqual(got.results.map((r) => r.nextDueAt), single)
  assert.equal(single[1], at); assert.ok(single[0] !== at && single[2] !== at)
  await one.settle(); await many.settle()
  same(bare((await many.h.snapshot()).state), bare((await one.h.snapshot()).state), 'the state after the rounds that follow')
})

test('reports handed in again, singly or as the same batch, at the same time or later: no event a second time, no history grows, and at the same time the state is as it was', { timeout: 300_000 }, async () => {
  const lengths = (s) => jcs(Object.fromEntries(Object.entries(s.outbox).map(([d, it]) => [d, it.history.map((x) => x.status)])))
  let waits = 0
  for (const make of Object.values(STOCKS)) {
    const { state, when } = await make()
    for (let seed = 1; seed <= 40; seed++) {
      const rnd = draws(seed + 500), [{ reports: drawn }] = sequence(rnd, state, when, 1)
      const open = Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted' && !state.outbox[d].adopted), few = [open[rnd(open.length)], open[rnd(open.length)]]
      const reports = [...Array.from({ length: 6 }, () => ({ digest: few[rnd(2)], status: 'awaiting-transport', reason: ['offline', 'transport-unreachable', 'carrier-refused-retriable'][rnd(3)] })), ...drawn]
      waits += reports.filter((r, i) => r.status === 'awaiting-transport' && reports.some((q, j) => j < i && q.digest === r.digest && q.status === r.status && q.reason !== r.reason)).length
      for (const singly of [true, false]) {
        const h = await openOn(await OVER.value(state), 'again')
        const give = async (at) => (singly ? (await reports.reduce(async (all, r) => [...await all, await h.report(r, at)], Promise.resolve([]))) : (await h.reportBatch(reports, at)).results)
        await give(when)
        const first = (await h.snapshot()).state
        for (const at of [when, when, when + HOUR, when + 2 * HOUR]) {
          assert.ok((await give(at)).every((r) => !r.ok || r.events.length === 0), `seed ${seed}: an event a second time`)
          const now = (await h.snapshot()).state
          assert.equal(lengths(now), lengths(first), `seed ${seed}, ${singly ? 'singly' : 'batch'}`)
          if (at === when) same(bare(now), bare(first), `seed ${seed}: the state is another one`)
        }
        await h.close()
      }
    }
  }
  assert.ok(waits > 100, String(waits))
})

test('where a document waits is one step, the last reason: to and fro lets nothing grow, a history that grew before is cut, and what came before and comes after stays', async () => {
  const { state, when } = await STOCKS.outgoing()
  const s = structuredClone(state), [d, grown] = messagesOf(s)
  const wait = (digest, reason) => ({ digest, status: 'awaiting-transport', reason })
  s.outbox[grown].history.push(...['offline', 'transport-unreachable', 'offline'].map((reason) => ({ status: 'awaiting-transport', at: when, reason })))
  const h = await openOn(await OVER.value(s), 'waits'), of = async (x) => (await h.snapshot()).state.outbox[x].history.map((y) => [y.status, y.reason, y.at].filter((z) => z !== undefined))
  await h.resume(when)   // nothing is due yet; what is pending is said only after one
  const first = await of(d)
  for (let i = 1; i <= 4; i++) for (const [j, reason] of ['offline', 'transport-unreachable', 'carrier-refused-retriable'].entries()) {
    const at = when + 10 * i + j
    await h.report(wait(d, reason), at)
    assert.deepEqual(await of(d), [...first, ['awaiting-transport', reason, at]])
    assert.equal([...(await h.pendingTransport(at)).entries].find((e) => e.digest === d).held, reason)
  }
  // the same reason keeps its first time
  await h.report(wait(d, 'carrier-refused-retriable'), when + 100)
  assert.equal((await of(d)).at(-1)[2], when + 42)
  await h.report(wait(grown, 'transport-unreachable'), when + 100)
  assert.deepEqual(await of(grown), [...s.outbox[grown].history.filter((x) => x.status === 'submitted').map((x) => [x.status, x.at]), ['awaiting-transport', 'transport-unreachable', when + 100]])
  await h.report({ digest: d, status: 'accepted' }, when + 101)
  await h.report(wait(d, 'offline'), when + 102)
  assert.deepEqual((await of(d)).map((x) => x[0]), [...first.map((x) => x[0]), 'awaiting-transport', 'accepted'])
})

test('a report names the earlier of its own time and the time for a tick: where the tick fails again within the day, a duty due in a minute is named, not the end of the day', async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state).slice(0, 3), at = when + 1000
  const module = { ...witness, retain (s) { if (digests.filter((d) => triasOf(s.outbox[d]) === 'failed').length % 2) throw new Error('fails at an odd number'); return s } }
  const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' })
  const h = await openOn(await OVER.value(state), 'earlier', { modules: [module] }), g = await openOn(await OVER.value(state), 'earlier', { modules: [module] })
  const single = []
  for (const d of digests) single.push((await h.report(fail(d), at)).nextDueAt - at)
  assert.deepEqual(single, [0, 60_000, 60_000])
  assert.deepEqual((await g.reportBatch(digests.map(fail), at)).results.map((r) => r.nextDueAt - at), single)
})

test('accepted and delivered of a star whose row no commit carries: singly the accepted is refused, together they are one small commit', async () => {
  const { state, when } = await STOCKS.outgoing()
  const s = structuredClone(state), star = Object.keys(s.outbox).find((d) => s.outbox[d].type.endsWith('/star/0.2'))
  s.outbox[star].envelope.ciphertext = 'A'.repeat(60_000)
  const over = await OVER.bound({ bytes: 50_000, rows: 1000 })(s), h = await openOn(over, 'net')
  const both = [{ digest: star, status: 'accepted' }, { digest: star, status: 'delivered', late: false }]
  await assert.rejects(h.report(both[0], when), { code: 'store-capacity' })
  await assert.rejects(h.reportBatch(both.slice(0, 1), when), { code: 'store-capacity' })
  const got = await h.reportBatch(both, when)
  assert.deepEqual([got.taken, got.results.map((r) => r.events[0].status), over.commits.length], [2, ['accepted', 'delivered'], 1])
})

test('what is no report rejects a batch as the last of the first REPORT_BATCH_MAX; after them it is not looked at, and rejects the call that begins with it', async () => {
  const { state, when } = await STOCKS.outgoing()
  const [d] = messagesOf(state), over = await OVER.value(state), h = await openOn(over, 'beyond')
  const fill = (n) => [{ digest: d, status: 'accepted' }, ...Array.from({ length: n - 1 }, (_, i) => ({ digest: 'uEiUnknown' + i, status: 'accepted' }))]
  const none = { digest: d, status: 'sent' }, text = await over.text()
  for (const bad of [none, 1n]) {
    await assert.rejects(h.reportBatch([...fill(REPORT_BATCH_MAX - 1), bad], when), TypeError)
    same(await over.text(), text, 'nothing committed')
  }
  let read = 0
  const beyond = [...fill(REPORT_BATCH_MAX), { get digest () { read++; return d }, status: 'sent' }]
  assert.equal((await h.reportBatch(beyond, when)).taken, REPORT_BATCH_MAX)
  assert.equal(read, 0)
  assert.equal(triasOf((await h.snapshot()).state.outbox[d]), 'accepted')
  await assert.rejects(h.reportBatch(beyond.slice(REPORT_BATCH_MAX), when), TypeError)
  assert.equal(read, 1)
})

test('over the chunk rows, at the bound on the bytes of a commit: exactly RECORD_LIMITS.commitBytes and one byte less are taken whole; with one byte more half of the batch is taken, and the rest goes through after it', { timeout: 300_000 }, async () => {
  const { state, when } = await STOCKS.outgoing()
  const digests = messagesOf(state).slice(0, 4), reports = digests.map((digest) => ({ digest, status: 'failed', reason: 'oversize' })), MIB = 1024 * 1024
  // the format writes the text of the whole state in pieces, so the state grows with each report: a failed message
  // opens a duty of this length, behind those before it, whose pieces stay as they are
  const opens = (length) => ({
    name: 'opens', commands: {}, duties: { zz: { v: 1, apply: (s) => ({ state: s }) } },
    failures: { [state.outbox[digests[0]].type]: (s, ref, at) => { const i = digests.indexOf(ref), id = `zz:${i}`; return { state: { ...s, duties: { ...s.duties, [id]: { kind: 'zz', v: 1, id, ref: 'A'.repeat(i < 3 ? 7 * MIB : length), dueAt: at + 1000 } } } } } },
  })
  const taken = async (length) => {
    const over = await OVER.chunks(state), h = await openOn(over, 'chunks-bound', { modules: [opens(length)], invariants: false })
    over.commits.length = 0
    const got = await h.reportBatch(reports, when), first = over.commits.map((c) => c.bytes)
    if (got.taken < 4) assert.equal((await h.reportBatch(reports.slice(got.taken), when)).taken, 4 - got.taken)
    const end = (await h.snapshot()).state
    assert.ok(digests.every((d) => triasOf(end.outbox[d]) === 'failed'))
    await h.close()
    return { taken: got.taken, bytes: first }
  }
  const { bytes: [far] } = await taken(7 * MIB)
  const near = 7 * MIB + (RECORD_LIMITS.commitBytes - far) - 4096
  const { bytes: [close] } = await taken(near)
  const exact = near + RECORD_LIMITS.commitBytes - close
  assert.deepEqual(await taken(exact), { taken: 4, bytes: [RECORD_LIMITS.commitBytes] })
  assert.deepEqual(await taken(exact - 1), { taken: 4, bytes: [RECORD_LIMITS.commitBytes - 1] })
  const more = await taken(exact + 1)
  assert.equal(more.taken, 2); assert.equal(more.bytes.length, 1); assert.ok(more.bytes[0] < RECORD_LIMITS.commitBytes)
})

for (const format of ['rows', 'chunks']) test(`over ${format}: a commit refused because its head would list too many attempts is no size, so the batch is not formed smaller: refused at once, as a single report, with nothing committed`, { timeout: 300_000 }, async () => {
  const { state, when } = await STOCKS.outgoing()
  const over = await OVER[format](state), of = (digest) => ({ digest, status: 'accepted' })
  // each opening leaves the attempt of its one commit in the head, since nobody says it has ended
  for (let i = 0; i < ATTEMPTS_MAX; i++) {
    const h = await openOn(over, `opening/${i}`)
    await h.report({ digest: messagesOf(state)[0], status: 'awaiting-transport', reason: i % 2 ? 'offline' : 'transport-unreachable' }, when)
    await h.close()
  }
  const h = await openOn(over, 'one too many'), text = await over.text(), reads = async (f) => { const n = over.reads.n; await assert.rejects(f(), (e) => e.code === 'store-capacity' && /attempts/.test(e.message)); return over.reads.n - n }
  await h.snapshot()
  const live = messagesOf(state).slice(2, 10), commits = over.commits.length
  const one = await reads(() => h.report(of(live[0]), when))
  assert.ok(one > 0)
  assert.equal(await reads(() => h.reportBatch(live.map((d) => of(d)), when)), one)
  assert.equal(over.commits.length, commits)
  same(await over.text(), text, 'nothing committed')
})

// Which numbers of reports one commit carries has no order: of four, three may fit where one, two and all do not.

/** every set of numbers from 1 to n */
const subsets = (n) => Array.from({ length: 2 ** n }, (_, bits) => Array.from({ length: n }, (_, i) => i + 1).filter((k) => bits & (1 << (k - 1))))
/** n, its half, a quarter, … 1: the numbers tried first */
const halves = (n) => (n === 1 ? [1] : [n, ...halves(Math.ceil(n / 2))])
/** the order in which the numbers of reports are tried: all, a half, … 1, then the others up to 32 from the largest down */
const order = (n) => [...halves(n), ...Array.from({ length: n }, (_, i) => n - i).filter((k) => k <= 32 && !halves(n).includes(k))]
/** one report for each of `digests`: some fail, so a batch opens duties and gives a tick something to do */
const mixed = (digests) => digests.map((digest, i) => (i % 2 ? { digest, status: 'failed', reason: 'oversize' } : { digest, status: 'accepted' }))
const outcome = (got) => jcs(got.results)

test('by bytes and rows: of four reports only the first three fit one commit, the accepted of a large star and its delivered; they are taken, and the fourth in the next call', async () => {
  const { state, when } = await STOCKS.outgoing(), s = structuredClone(state)
  const [a, b] = Object.keys(s.outbox).filter((d) => s.outbox[d].type.endsWith('/star/0.2'))
  s.outbox[a].envelope.ciphertext = 'A'.repeat(60_000)
  const reports = [{ digest: a, status: 'accepted' }, { digest: 'uEiUnknown', status: 'accepted' }, { digest: a, status: 'delivered', late: false }, { digest: b, status: 'accepted' }]
  const open = async () => { const over = await OVER.bound({ bytes: 50_000, rows: 2 })(s); return { over, h: await openOn(over, 'three') } }
  // what fits, by hand: the row of the star alone is over 50,000 bytes until delivered takes its envelope away, and the
  // other star is a third row
  for (const k of [1, 2]) { const { over, h } = await open(); await assert.rejects(h.reportBatch(reports.slice(0, k), when), { code: 'store-capacity' }, `the first ${k}`); assert.ok(over.refused.every((x) => x.bytes > 60_000)) }
  const three = await (await open()).h.reportBatch(reports.slice(0, 3), when)
  assert.equal(three.taken, 3)
  const { over, h } = await open(), heard = []
  h.subscribe((c) => { heard.push(c.events.map((e) => [e.digest, e.status])) })
  const got = await h.reportBatch(reports, when)
  assert.equal(got.taken, 3); assert.equal(outcome(got), outcome(three))
  assert.deepEqual([over.refused.some((x) => x.rows === 3 && x.bytes < 50_000), over.commits.length, over.commits[0].rows], [true, 1, 2])
  assert.deepEqual(heard, [[[a, 'accepted'], [a, 'delivered']]])
  assert.equal(triasOf((await h.snapshot()).state.outbox[b]), 'submitted')
  assert.equal((await h.reportBatch(reports.slice(3), when)).taken, 1)
  assert.deepEqual(heard.slice(1), [[[b, 'accepted']]])
})

test('whichever numbers of reports a commit carries: one of them is taken, with the state, answers, times and events of those reports alone; store-capacity only where it carries none, after each number was tried once; where halving meets one that fits nothing else is tried', { timeout: 300_000 }, async (t) => {
  const { state, when } = await STOCKS.outgoing(), at = when + 1000, messages = messagesOf(state), seen = { taken: 0, halved: 0, searched: 0, rejected: 0 }
  const cases = [1, 2, 3, 4, 5, 6].flatMap((n) => subsets(n).reverse().map((fits) => [n, fits]))
  for (const k of [1, 2, 4, 5, 7, 10, 11]) cases.push([12, [k]])
  cases.push([12, []], [12, [8, 9]], [12, [1, 11]], [9, [8]], [7, [5, 6]])
  const alone = new Map()
  /** the first k reports as a batch of their own over a store without a bound */
  const reference = async (k) => {
    if (!alone.has(k)) {
      const over = await OVER.value(state), h = await openOn(over, 'prefix', { modules: [witness] }), heard = []
      h.subscribe((c) => { heard.push(c) })
      const got = await h.reportBatch(mixed(messages.slice(0, k)), at)
      alone.set(k, { results: outcome(got), heard: jcs(heard), text: await over.text() })
      await h.close()
    }
    return alone.get(k)
  }
  for (const [n, fits] of cases) {
    const what = `of ${n} fit ${JSON.stringify(fits)}`, reports = mixed(messages.slice(0, n))
    const over = await OVER.scripted(messages, (changed) => fits.includes(changed.length))(state), h = await openOn(over, 'prefix', { modules: [witness], retry: { commitAttempts: 1 } }), heard = []
    h.subscribe((c) => { heard.push(c) })
    const before = await over.text()
    let got = null
    try { got = await h.reportBatch(reports, at) } catch (e) { assert.equal(e.code, 'store-capacity', what) }
    const tried = over.tried.map((x) => x.changed.length)
    assert.equal(new Set(tried).size, tried.length, `${what}: a number was tried twice`)
    if (fits.length === 0) {
      assert.equal(got, null, `${what}: nothing can be taken`)
      assert.deepEqual([...tried].sort((x, y) => x - y), Array.from({ length: n }, (_, i) => i + 1), what)
      same(await over.text(), before, `${what}: something was committed`); assert.equal(heard.length, 0, what)
      seen.rejected++
    } else {
      assert.ok(got !== null, `${what}: rejected, though a commit carries some`)
      assert.ok(fits.includes(got.taken) && got.results.length === got.taken, `${what}: taken ${got.taken}`)
      const ref = await reference(got.taken)
      same(outcome(got), ref.results, `${what}: the answers are not those of the first ${got.taken}`)
      same(jcs(heard), ref.heard, `${what}: the events are not those of the first ${got.taken}`)
      same(await over.text(), ref.text, `${what}: the state is not that of the first ${got.taken}`)
      const first = halves(n).findIndex((k) => fits.includes(k))
      if (first >= 0) { assert.deepEqual(tried, halves(n).slice(0, first + 1), what); seen.halved++ } else { assert.deepEqual(tried.slice(0, halves(n).length), halves(n), what); seen.searched++ }
      seen.taken++
    }
    await h.close()
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.halved > 50 && seen.searched === 13 && seen.rejected === 7, JSON.stringify(seen))
  // the references do tell prefixes apart by their times: the second failure lets a tick fail, and names the present
  assert.ok(new Set([...alone.values()].map((x) => x.results)).size === alone.size && [...alone.values()].some((x) => JSON.parse(x.results).some((r) => r.nextDueAt === at)))
})

test('a number found after the halving: a reason that only the rest would overtake stands and is said, until the rest comes', async () => {
  const { state, when } = await STOCKS.outgoing(), digests = messagesOf(state).slice(0, 5), [a, b, c, d, e] = digests, said = []
  const wait = (reason) => ({ digest: a, status: 'awaiting-transport', reason }), ok = (digest) => ({ digest, status: 'accepted' })
  // the first four of six, tried after 6, 3, 2 and 1
  const over = await OVER.scripted(digests, (changed) => jcs(changed) === '[0,1,2,3]' || !changed.includes(1))(state), h = await openOn(over, 'reason', { modules: [teller] })
  h.subscribe((x) => { said.push(...x.events.filter((e) => e.type === 'teller.waits').map((e) => e.to)) })
  const reports = [ok(b), wait('offline'), ok(c), ok(d), ok(e), wait('transport-unreachable')]
  assert.equal((await h.reportBatch(reports, when)).taken, 4)
  assert.equal((await h.snapshot()).state.outbox[a].history.at(-1).reason, 'offline')
  assert.equal((await h.reportBatch(reports.slice(4), when)).taken, 2)
  assert.deepEqual(said, ['offline', 'transport-unreachable'])
})

test('the answer to a number found after the halving is lost, written or not, and the whole batch is handed in again: every event once, those of the rest only with the rest, and the state of the single reports', { timeout: 300_000 }, async () => {
  const { state, when } = await STOCKS.outgoing(), messages = messagesOf(state)
  const steps = (events) => events.filter((e) => e.type === 'delivery.status').map((e) => [e.digest, e.status])
  for (const [n, k] of [[4, 3], [5, 4], [6, 4], [6, 5], [7, 5], [7, 6]]) for (const written of [true, false]) for (const later of [0, HOUR]) {
    const what = `${k} of ${n}, ${written ? 'written' : 'not written'}, ${later} later`, digests = messages.slice(0, n), reports = mixed(digests)
    // of the first k nothing but all of them together; what stands behind them in any number
    const over = await OVER.scripted(digests, (changed) => (changed[0] === 0 ? changed.length === k : changed.every((i) => i >= k)))(state), h = await openOn(over, 'lost prefix'), heard = []
    h.subscribe((c) => { heard.push(c.events) })
    const back = loseNext(over, written)
    await assert.rejects(h.reportBatch(reports, when), { code: 'unknown-commit-outcome' }, what)
    assert.ok(back(), what); assert.deepEqual(heard, [], what)
    assert.deepEqual(over.tried.at(-1).changed, Array.from({ length: k }, (_, i) => i), what)
    const stored = (await over.store.read()).state
    assert.deepEqual(digests.map((d) => triasOf(stored.outbox[d]) !== 'submitted'), digests.map((_, i) => written && i < k), `${what}: of the rest nothing is applied`)
    const again = await h.reportBatch(reports, when + later)
    assert.ok(written ? again.taken >= k : again.taken === k, `${what}: taken ${again.taken}`)
    assert.ok(again.results.slice(0, k).every((r) => r.ok && r.events.length === (written ? 0 : 1)), what)
    assert.deepEqual(steps(heard[0]), reports.slice(0, k).map((r) => [r.digest, r.status]), what)
    for (let from = again.taken; from < n;) from += (await h.reportBatch(reports.slice(from), when + later)).taken
    assert.deepEqual(steps(heard.flat()), reports.map((r) => [r.digest, r.status]), what)
    const end = (await h.snapshot()).state
    assert.deepEqual(digests.map((d) => end.outbox[d].history.map((x) => x.status).filter((x) => x !== 'submitted')), reports.map((r) => [r.status]), what)
    await h.close()
  }
})

test('another opening commits while the numbers are tried, before each of the attempts: what was refused on the stock that stood before is no reason to reject on the one that stands', { timeout: 300_000 }, async (t) => {
  const { state, when } = await STOCKS.outgoing(), messages = messagesOf(state), n = 4, digests = messages.slice(0, n), other = messages[n], reports = mixed(digests)
  const seen = { taken: 0, rejected: 0, moved: 0 }
  for (const first of [[], [3], [2], [1, 4]]) for (const then of subsets(n)) for (let point = 1; point <= n; point++) {
    const what = `${JSON.stringify(first)}, then ${JSON.stringify(then)}, before attempt ${point}`
    const has = (s) => triasOf(s.outbox[other]) !== 'submitted'
    let rival
    const over = await OVER.scripted(digests, (changed, before) => (has(before) ? then : first).includes(changed.length), async (k) => { if (k === point) { await rival.report({ digest: other, status: 'accepted' }, when); seen.moved++ } })(state)
    rival = await openOn({ on: () => over.plain() }, 'rival')
    const h = await openOn(over, 'moving', { retry: { commitAttempts: 2 } })   // one conflict, counted once
    let got = null
    try { got = await h.reportBatch(reports, when) } catch (e) { assert.equal(e.code, 'store-capacity', what) }
    const last = over.tried.at(-1), here = over.tried.filter((x) => x.version === last.version)
    const end = (await over.store.read()).state, done = digests.filter((d) => triasOf(end.outbox[d]) !== 'submitted').length
    assert.equal(has(end), over.tried.length >= point, `${what}: what the other opening wrote is gone`)
    if (got) { assert.ok(last.carried && last.changed.length === got.taken && done === got.taken, what); seen.taken++ }
    else {
      assert.deepEqual(here.map((x) => x.changed.length).sort(), [1, 2, 3, 4], `${what}: rejected without every number refused on one stock`)
      assert.ok(here.every((x) => !x.carried) && done === 0, what); seen.rejected++
    }
    await h.close(); await rival.close()
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.taken > 150 && seen.rejected > 4 && seen.moved > 150, JSON.stringify(seen))
})

test('a stock that another opening moves before every attempt ends the search: commit-conflict after a limited number of them, nothing committed', async () => {
  const { state, when } = await STOCKS.outgoing(), messages = messagesOf(state), digests = messages.slice(0, 4), other = messages[4]
  let rival
  const over = await OVER.scripted(digests, () => false, async (k) => { assert.ok(k < 100, 'no end'); await rival.report({ digest: other, status: 'awaiting-transport', reason: k % 2 ? 'offline' : 'transport-unreachable' }, when) })(state)
  rival = await openOn({ on: () => over.plain() }, 'rival')
  const h = await openOn(over, 'moving', { retry: { commitAttempts: 3 } })
  await assert.rejects(h.reportBatch(mixed(digests), when), { code: 'commit-conflict' })
  assert.ok(over.tried.length <= 3 + 4, String(over.tried.length))
  const end = (await over.store.read()).state
  assert.ok(digests.every((d) => triasOf(end.outbox[d]) === 'submitted'))
})

// The numbers above REPORT_SEARCH_MAX that are no half are not tried: what the search costs has a limit, and the answer
// says whether every number was refused. The limit is written out here as 32, so that another one is seen.

const many = new Map()
/** `n` messages to report about, one contact */
const manyMessages = (n) => {
  if (!many.has(n)) many.set(n, stock(1, { open: 0, retries: n }).then(({ state, when }) => ({ state, when, messages: messagesOf(state) })))
  return many.get(n)
}
const accepted = (digests) => digests.map((digest) => ({ digest, status: 'accepted' }))
const refusal = async (p, what) => { try { await p } catch (e) { assert.ok(e instanceof InfraError, `${what}: ${e.stack}`); return e.code } assert.fail(`${what}: nothing was refused`) }

test('the search for a number that fits has a limit: every number up to 32 and the halves are tried once each, no other; the refusal is store-capacity exactly where these are all numbers, up to 33 reports, and batch-search-limit where one was not tried, also where that one would have fitted', { timeout: 300_000 }, async (t) => {
  assert.equal(REPORT_SEARCH_MAX, 32)
  // by hand, so that the rule of this test is one too
  assert.deepEqual(order(33), [33, 17, 9, 5, 3, 2, 1, 32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 16, 15, 14, 13, 12, 11, 10, 8, 7, 6, 4])
  assert.deepEqual(order(256), [256, 128, 64, 32, 16, 8, 4, 2, 1, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 15, 14, 13, 12, 11, 10, 9, 7, 6, 5, 3])
  const seen = { halved: 0, searched: 0, proven: 0, limit: 0, between: 0 }
  for (const [n, numbers] of [[1, [1]], [2, [1, 2]], [31, [1, 4, 30, 31]], [32, [1, 3, 31, 32]], [33, [3, 31, 32, 33]], [34, [3, 31, 32, 33, 34]], [64, [3, 31, 32, 33, 40, 63, 64]], [256, [31, 64, 255]]]) {
    const { state, when, messages } = await manyMessages(n)
    assert.equal(messages.length, n)
    for (const fits of [[], ...numbers.map((k) => [k]), ...(n === 64 ? [[12, 40], [39, 40, 41]] : [])]) {
      const what = `of ${n} fit ${JSON.stringify(fits)}`, reports = accepted(messages.slice(0, n)), heard = [], code = n <= 33 ? 'store-capacity' : 'batch-search-limit'
      const over = await OVER.scripted(messages, (changed) => fits.includes(changed.length))(state), h = await openOn(over, 'limit', { invariants: false, retry: { commitAttempts: 1 } })
      h.subscribe((c) => { heard.push(c.events.length) })
      const tries = () => over.tried.map((x) => x.changed.length), hit = order(n).findIndex((k) => fits.includes(k))
      if (hit >= 0) {
        const got = await h.reportBatch(reports, when)
        assert.deepEqual(tries(), order(n).slice(0, hit + 1), what)
        assert.equal(got.taken, order(n)[hit], what); assert.deepEqual(heard, [got.taken], what)
        seen[hit < halves(n).length ? 'halved' : 'searched']++
      } else {
        const text = await over.text()
        assert.equal(await refusal(h.reportBatch(reports, when), what), code, what)
        assert.equal(new Set(order(n)).size === n, code === 'store-capacity', what)
        assert.deepEqual(tries(), order(n), what)
        assert.ok(tries().length <= halves(n).length + 32, what)
        seen[n <= 33 ? 'proven' : 'limit']++
        if (fits.length) seen.between++
        // the same batch again is the same work and the same answer; at most 32 of them prove the capacity
        if (n > 32 && !fits.length) {
          assert.equal(await refusal(h.reportBatch(reports, when), what), code, what)
          assert.deepEqual(tries().slice(order(n).length), order(n), what)
          assert.equal(await refusal(h.reportBatch(reports.slice(0, 32), when), what), 'store-capacity', what)
        }
        same(await over.text(), text, `${what}: something was committed`); assert.deepEqual(heard, [], what)
      }
      await h.close()
    }
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(Object.values(seen).every((k) => k > 2), JSON.stringify(seen))
})

test('a refusal that no smaller commit helps is store-capacity at the first try, of a batch over the limit too', async () => {
  const { state, when, messages } = await manyMessages(64)
  let asked = 0
  const over = await OVER.scripted(messages, () => { asked++; throw new InfraError('store-capacity', 'the head would list too many attempts') })(state), h = await openOn(over, 'attempts', { invariants: false })
  assert.equal(await refusal(h.reportBatch(accepted(messages), when), 'attempts'), 'store-capacity')
  assert.equal(asked, 1)
})

test('after batch-search-limit the reports handed in again at most 32 at a time go through as soon as the store carries some: in order, each event once, the state of the single reports', { timeout: 300_000 }, async () => {
  const { state, when, messages } = await manyMessages(100), reports = accepted(messages), heard = []
  let most = 0
  const over = await OVER.scripted(messages, (changed) => changed.length <= most)(state), h = await openOn(over, 'again', { invariants: false })
  h.subscribe((c) => { heard.push(...c.events.filter((e) => e.type === 'delivery.status').map((e) => e.digest)) })
  assert.equal(await refusal(h.reportBatch(reports, when), 'all'), 'batch-search-limit')
  most = 20
  const taken = []
  for (let from = 0; from < reports.length; from += taken.at(-1)) { taken.push((await h.reportBatch(reports.slice(from, from + 32), when)).taken); assert.ok(taken.at(-1) >= 1) }
  assert.deepEqual(taken, [16, 16, 16, 16, 16, 20])
  assert.deepEqual(heard, messages)
  const plain = await OVER.value(state), g = await openOn(plain, 'again', { invariants: false })
  for (const r of reports) await g.report(r, when)
  same(await over.text(), await plain.text(), 'the state is not that of the single reports')
})

test('another opening commits while a batch over the limit is tried: it is rejected for its size only where every number up to 32 and each half was refused on the stock that stands; a stock that keeps moving ends in commit-conflict', { timeout: 300_000 }, async (t) => {
  const { state, when, messages } = await manyMessages(41), seen = { taken: 0, limit: 0, both: 0 }
  const has = (s, other) => triasOf(s.outbox[other]) !== 'submitted'
  for (const n of [33, 40]) {
    const digests = messages.slice(0, n), other = messages[n], reports = accepted(digests), h0 = halves(n).length, all = order(n).length
    for (const then of [[], [n], [Math.ceil(n / 2)], [31], [n - 3], [1]]) for (const point of [1, 2, h0 - 1, h0, h0 + 1, 20, all]) {
      const what = `of ${n}, nothing, then ${JSON.stringify(then)}, before attempt ${point}`
      let rival
      const over = await OVER.scripted(digests, (changed, before) => has(before, other) && then.includes(changed.length), async (k) => { if (k === point) await rival.report({ digest: other, status: 'accepted' }, when) })(state)
      rival = await openOn({ on: () => over.plain() }, 'rival', { invariants: false })
      const h = await openOn(over, 'moving', { invariants: false, retry: { commitAttempts: 2 } })
      let got = null
      try { got = await h.reportBatch(reports, when) } catch (e) { assert.equal(e.code, n === 33 ? 'store-capacity' : 'batch-search-limit', `${what}: ${e.stack}`) }
      const last = over.tried.at(-1), here = over.tried.filter((x) => x.version === last.version).map((x) => x.changed.length)
      const end = (await over.store.read()).state, done = digests.filter((d) => has(end, d)).length
      assert.equal(new Set(here).size, here.length, `${what}: a number was tried twice on one stock`)
      assert.ok(here.every((k) => order(n).includes(k)), `${what}: ${here}`)
      if (got) { assert.ok(then.includes(got.taken) && done === got.taken && last.carried, what); seen.taken++ }
      else {
        assert.deepEqual([...here].sort((x, y) => x - y), [...order(n)].sort((x, y) => x - y), `${what}: rejected without every half and every number up to 32 refused on one stock`)
        assert.ok(done === 0, what); seen.limit++
        if (over.tried.length > here.length) seen.both++
      }
      await h.close(); await rival.close()
    }
    // it moves before every attempt
    let rival
    const over = await OVER.scripted(digests, () => false, async (k) => { assert.ok(k < 200, 'no end'); await rival.report({ digest: other, status: 'awaiting-transport', reason: k % 2 ? 'offline' : 'transport-unreachable' }, when) })(state)
    rival = await openOn({ on: () => over.plain() }, 'rival', { invariants: false })
    const h = await openOn(over, 'moving', { invariants: false, retry: { commitAttempts: 3 } })
    assert.equal(await refusal(h.reportBatch(reports, when), `${n}, moving`), 'commit-conflict')
    assert.ok(over.tried.length <= h0 + 3, `${n}: ${over.tried.length}`)
    const end = (await over.store.read()).state
    assert.ok(digests.every((d) => !has(end, d)), `${n}: something was committed`)
    await h.close(); await rival.close()
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.taken > 40 && seen.limit > 10 && seen.both > 10, JSON.stringify(seen))
})

/** A failed message opens a duty that says where every document waited that the handler met, so what it leaves depends
 *  on reasons that a later report may overtake; each change says the reasons too. */
const reader = {
  name: 'reader', commands: {}, duties: { reader: { v: 1, apply: (state) => ({ state }) } },
  changed: (before, after) => [{ type: 'reader.changed', from: reader.waits(before), to: reader.waits(after) }],
  waits: (s) => Object.entries(s.outbox).flatMap(([d, it]) => it.history.filter((x) => x.status === 'awaiting-transport').map((x) => `${d} ${x.reason} ${x.at}`)).sort().join(),
}

// What is applied for the numbers tried. Of two waiting reasons about one document the later overtakes the one before, and
// where a failure handler runs between the two, what it read depends on the number: such a number is walked for itself.

const waits = (digests, reason) => digests.map((digest) => ({ digest, status: 'awaiting-transport', reason }))
const fails = (digest) => ({ digest, status: 'failed', reason: 'unroutable' })
/** batches with reasons on both sides of a failure handler, before all of them and behind, twice, and close together; and
 *  without a handler, each overtaken once, or of three documents to and fro */
const around = (m, count) => {
  const some = m.slice(0, count), [f, g] = m.slice(count)
  return {
    between: [...waits(some, 'offline'), fails(f), ...waits(some, 'transport-unreachable')],
    before: [fails(f), ...waits(some, 'offline'), ...waits(some, 'transport-unreachable')],
    behind: [...waits(some, 'offline'), ...waits(some, 'transport-unreachable'), fails(f)],
    twice: [...waits(some, 'offline'), fails(f), ...waits(some, 'transport-unreachable'), fails(g), ...waits(some, 'carrier-refused-retriable')],
    close: [...waits(some.slice(0, 8), 'offline'), fails(f), ...waits(some.slice(0, 8), 'transport-unreachable'), fails(g), ...waits(some, 'offline')],
    none: [...waits(some, 'offline'), ...waits(some, 'transport-unreachable')],
    often: Array.from({ length: 2 * count }, (_, i) => waits([some[i % 3]], PRE_TRANSPORT_REASONS[(i % 3 + Math.floor(i / 3)) % PRE_TRANSPORT_REASONS.length])[0]),
  }
}

test('where a failure handler runs between two waiting reasons, a number tried costs at most one walk over its own reports, and nothing is applied for a length that is not tried; also where the stock moves after the halving', { timeout: 300_000 }, async (t) => {
  const { state, when, messages } = await manyMessages(128), type = state.outbox[messages[0]].type, said = {}
  const spent = async (reports, code, moves = false) => {
    let handled = 0, changed = 0, rival
    const counter = { name: 'counter', commands: {}, changed: () => { changed++; return [] }, failures: { [type]: (s) => { handled++; return { state: s } } } }
    const point = halves(reports.length).length + 3
    const over = await OVER.scripted([], () => false, async (i) => { if (moves && i === point) await rival.report({ digest: messages[127], status: 'accepted' }, when) })(state)
    rival = await openOn({ on: () => over.plain() }, 'rival', { invariants: false })
    const h = await openOn(over, 'count', { invariants: false, modules: [counter] })
    assert.equal(await refusal(h.reportBatch(reports, when), 'count'), code)
    assert.equal(over.tried.length, order(reports.length).length + (moves ? point : 0))
    await h.close(); await rival.close()
    return { handled, changed }
  }
  // 255 and 128 have the handler in them; every other number tried ends before it
  const probe = around(messages, 127).between
  assert.equal(probe.length, 255)
  assert.deepEqual(said.probe = await spent(probe, 'batch-search-limit'), { handled: 2, changed: 256 })
  for (const count of [40, 12]) for (const moves of [false, true]) for (const [where, reports] of Object.entries(around(messages, count))) {
    const n = reports.length, stocks = moves ? 2 : 1, got = said[`${where} ${count}${moves ? ', moved' : ''}`] = await spent(reports, n <= 33 ? 'store-capacity' : 'batch-search-limit', moves)
    const tried = order(n), handlers = (k) => reports.slice(0, k).filter((r) => r.status === 'failed').length, sum = (xs) => xs.reduce((a, b) => a + b, 0)
    // on each stock one walk for each number, and the states formed once beside them
    assert.ok(got.changed <= stocks * sum(tried), `${where} ${count}: ${JSON.stringify(got)}`)
    assert.ok(got.handled <= stocks * (sum(tried.map(handlers)) + handlers(n)), `${where} ${count}: ${JSON.stringify(got)}`)
  }
  t.diagnostic(JSON.stringify(said))
})

test('what is offered for the numbers of a long batch with overtaken reasons around failure handlers is the state of those reports alone, the halves above 32 too, before another opening commits and after', { timeout: 300_000 }, async (t) => {
  const { state, when, messages } = await manyMessages(41), other = messages[40], type = state.outbox[messages[0]].type, seen = { offered: 0, large: 0 }
  // what the handler leaves depends on every reason it met
  const reads = { ...reader, failures: { [type]: (s, ref, at) => { const id = `reader:${ref}`; return { state: { ...s, duties: { ...s.duties, [id]: { kind: 'reader', v: 1, id, ref, met: reader.waits(s), dueAt: at + 60_000 } } } } } } }
  const open = (over, tag) => openOn(over, tag, { invariants: false, modules: [reads] })
  const moved = await (async () => { const h = await open(await OVER.value(state), 'rival'); await h.report({ digest: other, status: 'accepted' }, when); const s = (await h.snapshot()).state; await h.close(); return s })()
  for (const [where, reports] of Object.entries(around(messages, 34))) {
    const n = reports.length, numbers = order(n), alone = new Map()
    for (const [on, s] of [['before', state], ['after', moved]]) for (const k of numbers) {
      const over = await OVER.value(s), h = await open(over, 'alone')
      await h.reportBatch(reports.slice(0, k), when); alone.set(`${on} ${k}`, await over.text()); await h.close()
    }
    const point = halves(n).length + 3
    let rival
    const over = await OVER.scripted([], () => false, async (i) => { if (i === point) await rival.report({ digest: other, status: 'accepted' }, when) })(state)
    rival = await openOn({ on: () => over.plain() }, 'rival', { invariants: false, modules: [reads] })
    const h = await open(over, 'numbers')
    assert.equal(await refusal(h.reportBatch(reports, when), where), 'batch-search-limit')
    // after the move the number tried then, and from the largest down the others
    const next = numbers[point], again = [...numbers].sort((a, b) => b - a).filter((k) => k !== next)
    const expected = [...numbers.slice(0, point).map((k) => `before ${k}`), ...[next, ...again].map((k) => `after ${k}`)]
    assert.equal(over.tried.length, expected.length, where)
    for (const [i, x] of over.tried.entries()) {
      same(bare(x.next), alone.get(expected[i]), `${where} of ${n}, attempt ${i + 1}: not the state of ${expected[i]} alone`)
      seen.offered++; if (i >= point && +expected[i].split(' ')[1] > 32) seen.large++
    }
    await h.close(); await rival.close()
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.offered > 250 && seen.large > 8, JSON.stringify(seen))
})

test('every number of reports against those reports alone: what is offered to the store for it, and where it is taken the state, answers, events and times, with overtaken reasons, repeats, unknown documents, acknowledgements and failures among them; also where another opening commits between two numbers', { timeout: 600_000 }, async (t) => {
  const seen = { batches: 0, overtaken: 0, tried: 0, taken: 0, moved: 0, read: 0 }
  const { state: plain, when } = await STOCKS.outgoing(), [lead, , other] = messagesOf(plain), type = plain.outbox[lead].type
  const read = { ...reader, failures: { [type]: (s, ref, at) => { const id = `reader:${ref}`, w = reader.waits(s); if (w) seen.read++; return { state: { ...s, duties: { ...s.duties, [id]: { kind: 'reader', v: 1, id, ref, met: w, dueAt: at + 60_000 } } } } } } }
  // some documents wait already, so that a reason can be the one that stood
  let state = plain
  {
    const over = await OVER.value(plain), h = await openOn(over, 'waiting')
    await h.reportBatch(messagesOf(plain).slice(3, 7).map((digest) => ({ digest, status: 'awaiting-transport', reason: 'offline' })), when)
    state = (await h.snapshot()).state; await h.close()
  }
  for (let seed = 1; seed <= 40; seed++) {
    const rnd = draws(seed + 7000), waiting = messagesOf(plain).slice(3, 7), ack = Object.values(state.effects).find((e) => e.ack?.due && !e.ack.sent)?.ack.digest
    const at = when + (seed % 2 ? 0 : 1000), modules = [[read], [witness], [teller], []][seed % 4], moving = seed % 3 === 0
    const more = Array.from({ length: 5 + rnd(6) }, () => {
      const digest = [...waiting, ...waiting, ack ?? waiting[0], 'uEiUnknown', messagesOf(plain)[7]][rnd(11)], k = rnd(10)
      if (k < 6) return { digest, status: 'awaiting-transport', reason: PRE_TRANSPORT_REASONS[rnd(PRE_TRANSPORT_REASONS.length)] }
      if (digest === ack && k < 8) return { digest, status: 'accepted', resend: 1 + rnd(2) }
      return k < 9 ? { digest: messagesOf(plain)[7 + rnd(4)], status: 'failed', reason: 'oversize' } : { digest, status: 'accepted' }
    })
    const reports = [{ digest: lead, status: 'accepted' }, ...more], n = reports.length
    seen.batches++
    if (reports.some((x, i) => x.status === 'awaiting-transport' && reports.slice(i + 1).find((y) => y.digest === x.digest)?.status === 'awaiting-transport')) seen.overtaken++
    /** the stock after the other opening's commit, and what the first k reports alone come to on either */
    const rivalled = await (async () => { const over = await OVER.value(state), h = await openOn(over, 'rival'); await h.report({ digest: other, status: 'accepted' }, when); const s = (await h.snapshot()).state; await h.close(); return s })()
    const alone = async (on) => Promise.all(Array.from({ length: n }, async (_, i) => {
      const over = await OVER.value(on), h = await openOn(over, 'alone', { modules }), heard = []
      h.subscribe((c) => { heard.push(c) })
      const got = await h.reportBatch(reports.slice(0, i + 1), at), text = await over.text()
      await h.close()
      return { results: outcome(got), heard: jcs(heard), text }
    }))
    const before = await alone(state), after = moving ? await alone(rivalled) : null, at2 = order(n)
    for (const k of [...Array.from({ length: n }, (_, i) => i + 1), null]) {
      const what = `seed ${seed}, ${k} of ${n}`, point = moving ? 1 + rnd(n) : 0
      const moved = (s) => triasOf(s.outbox[other]) !== 'submitted'
      let rival
      const over = await OVER.scripted([], (_c, from, next) => k !== null && bare(next) === (moved(from) ? after : before)[k - 1].text, async (i) => { if (i === point) { await rival.report({ digest: other, status: 'accepted' }, when); seen.moved++ } })(state)
      rival = await openOn({ on: () => over.plain() }, 'rival')
      const h = await openOn(over, 'alone', { modules }), heard = []
      h.subscribe((c) => { heard.push(c) })
      let got = null
      try { got = await h.reportBatch(reports, at) } catch (e) { assert.equal(e.code, 'store-capacity', `${what}: ${e.stack}`) }
      // what was offered on the stock that stands at the end, in the order of the numbers; the one taken may be asked twice
      const last = over.tried.at(-1).version, offered = over.tried.filter((x) => x.version === last).map((x) => bare(x.next)), ref = moved((await over.store.read()).state) && over.tried.length > point ? after : before
      if (!moving) {
        for (const [i, text] of offered.entries()) same(text, ref[at2[Math.min(i, got ? at2.indexOf(got.taken) : n)] - 1].text, `${what}: offered as number ${at2[i]}, attempt ${i + 1}`)
      } else for (const text of offered) assert.ok(ref.some((x) => x.text === text), `${what}: what was offered is no number of the reports on the stock that stands`)
      seen.tried += offered.length
      if (k === null) { assert.equal(got, null, what); assert.deepEqual([...new Set(offered)].sort(), [...new Set(ref.map((x) => x.text))].sort(), `${what}: not every number was offered`) }
      else {
        assert.ok(got, `${what}: rejected`)
        same(ref[got.taken - 1].text, ref[k - 1].text, `${what}: taken ${got.taken}`)
        same(outcome(got), ref[got.taken - 1].results, `${what}: the answers`)
        same(jcs(heard), ref[got.taken - 1].heard, `${what}: the events`)
        same(await over.text(), ref[got.taken - 1].text, `${what}: the state`)
        seen.taken++
      }
      await h.close(); await rival.close()
    }
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.overtaken > 20 && seen.taken > 300 && seen.moved > 50 && seen.read > 100, JSON.stringify(seen))
})

test('a batch of which no number fits applies each report once for all numbers, and with reasons overtaken a few times, not once for each number', async () => {
  const { state, when } = await STOCKS.outgoing(), messages = messagesOf(state)
  const applied = async (reports) => {
    let n = 0
    const counter = { name: 'counter', commands: {}, changed: () => { n++; return [] } }
    const h = await openOn(await OVER.scripted([], () => false)(state), 'count', { modules: [counter] })
    await assert.rejects(h.reportBatch(reports, when), { code: 'store-capacity' })
    await h.close()
    return n
  }
  assert.equal(await applied(messages.map((digest) => ({ digest, status: 'accepted' }))), messages.length)
  const wait = (reason) => (digest) => ({ digest, status: 'awaiting-transport', reason })
  const twice = [...messages.map(wait('offline')), ...messages.map(wait('transport-unreachable'))], n = await applied(twice)
  assert.ok(n <= 2 * twice.length, `${n} for ${twice.length}`)
})

test('a number whose reports leave the stock as it is needs no commit and is taken: a reason overtaken by the one that stood', async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b] = messagesOf(state)
  const over = await OVER.scripted([], () => false)(state), h = await openOn(await OVER.value(state), 'stood')
  const wait = (reason) => ({ digest: a, status: 'awaiting-transport', reason })
  await h.reportBatch([wait('offline')], when)
  await over.store.commit((await over.store.read()).version, (await h.snapshot()).state)
  const g = await openOn(over, 'stood'), text = await over.text()
  const got = await g.reportBatch([wait('transport-unreachable'), { digest: 'uEiUnknown', status: 'accepted' }, wait('offline'), { digest: b, status: 'accepted' }], when)
  assert.deepEqual([got.taken, got.results.map((r) => r.ok)], [3, [true, false, true]])
  same(await over.text(), text, 'something was committed')
})

test('an acknowledgement of which a reason is overtaken, and in between the answer to a duplicate ends: for every number that one answer alone is no longer due', async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b, c] = messagesOf(state), digest = Object.values(state.effects).find((e) => e.ack?.due?.length === 2 && !e.ack.sent).ack.digest
  const wait = (reason) => ({ digest, status: 'awaiting-transport', reason }), ok = (d) => ({ digest: d, status: 'accepted' })
  const reports = [ok(a), wait('offline'), { digest, status: 'accepted', resend: 1 }, wait('transport-unreachable'), ok(b), ok(c)], alone = []
  for (let k = 1; k <= 6; k++) { const over = await OVER.value(state), h = await openOn(over, 'alone'); await h.reportBatch(reports.slice(0, k), when); alone.push(await over.text()) }
  const over = await OVER.scripted([], () => false)(state), h = await openOn(over, 'duplicate')
  await assert.rejects(h.reportBatch(reports, when), { code: 'store-capacity' })
  assert.deepEqual(over.tried.map((x) => alone.indexOf(bare(x.next)) + 1), [6, 3, 2, 1, 5, 4])
})
