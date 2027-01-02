// Reports whose commit was written while the store's answer was lost (engine.ts, #handIn). Within one opening they are not
// applied again when they are handed in again: a report made in between stands, and no event is said twice. The answer
// names no time: what is due then is named by the calls of the app that takes up (lost-answers.test.mjs). A run with lost
// answers is held against the same calls with none lost (report-retry-fixture.mjs): state, events with their ids and
// answers are the same but for the times. In another opening nothing is known of the first time; what holds there is said
// by tests of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jcs } from '../dist/index.js'
import { triasOf } from '../dist/state.js'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString, writeHeapSnapshot } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { DAY, HOUR, draws, peer } from './resume-budget-fixture.mjs'
import { OVER, STOCKS, loseNext, openOn, sequence, teller, witness } from './report-batch-fixture.mjs'
import { against } from './report-retry-fixture.mjs'

const T = { timeout: 600_000 }
/** RLTP_LOST_SWEEP=1: with every pair of calls in between, not only every single one */
const SWEEP = process.env.RLTP_LOST_SWEEP === '1'
const BOUND = { bytes: 1e6, rows: 5 }
const FORMATS = { value: OVER.value, rows: OVER.rows, chunks: OVER.chunks, bound: OVER.bound(BOUND) }
const UNKNOWN = { code: 'unknown-commit-outcome' }
const messagesOf = (state) => Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted' && state.outbox[d].type.includes('message/'))
const wait = (digest, reason = 'offline') => ({ digest, status: 'awaiting-transport', reason })
const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' })
const take = (digest) => ({ digest, status: 'accepted' })
/** the next answer lost, the call made: it rejects as of unknown outcome */
async function lost (over, written, call) {
  const back = loseNext(over, written)
  await assert.rejects(call(), UNKNOWN)
  assert.equal(back(), true)
}
const reasonOf = async (h, d) => (await h.snapshot()).state.outbox[d].history.at(-1).reason
/** `reports` until all are taken; the results */
async function all (h, reports, when) {
  const results = []
  while (results.length < reports.length) results.push(...(await h.reportBatch(reports.slice(results.length), when)).results)
  return results
}

for (const [format, make] of Object.entries(FORMATS)) for (const single of [false, true]) {
  const how = `over ${format}, ${single ? 'report' : 'reportBatch'}`
  test(`${how}: a report handed in again after its commit was written does not take the place of a newer one, and no event is said twice; where it was not written it is a first one`, T, async () => {
    const { state, when } = await STOCKS.outgoing(), [d] = messagesOf(state)
    for (const written of [true, false]) {
      const over = await make(state), h = await openOn(over, 'newer', { modules: [teller] }), said = []
      h.subscribe((c) => { said.push(...c.events.map((e) => [e.from, e.to])) })
      const give = (r, at) => (single ? h.report(r, at) : h.reportBatch([r], at).then((x) => x.results[0]))
      await lost(over, written, () => give(wait(d), when))
      assert.deepEqual((await give(wait(d, 'transport-unreachable'), when + 1)).events.length, 1)
      const again = await give(wait(d), when + 2)
      assert.deepEqual([again.ok, again.events.length], [true, written ? 0 : 1])
      assert.equal(await reasonOf(h, d), written ? 'transport-unreachable' : 'offline')
      assert.deepEqual(said, written ? [[null, 'offline'], ['offline', 'transport-unreachable']] : [[null, 'transport-unreachable'], ['transport-unreachable', 'offline']])
      // the retry raised no time
      assert.equal((await h.snapshot()).state.lastWhen, when + (written ? 1 : 2))
      // it was answered once: the same again is a new report
      assert.equal((await give(wait(d, 'transport-unreachable'), when + 3)).events.length, written ? 0 : 1)
      assert.equal((await give(wait(d), when + 4)).events.length, 1)
      assert.equal(await reasonOf(h, d), 'offline')
      await h.close()
    }
  })

  test(`${how}: handed in again after its commit was written a report names no time and says no event, and answering it changes nothing of what the next call names; where it was not written it names what a first one names`, T, async () => {
    const { state, when } = await STOCKS.outgoing(), [a, b] = messagesOf(state), reports = [fail(a), fail(b)]
    for (const written of [true, false]) for (const first of ['retry', 'resume']) {
      const over = await make(state), h = await openOn(over, 'timer', { modules: [witness] }), g = await openOn(await make(state), 'timer', { modules: [witness] })
      const want = single ? [await g.report(reports[0], when), await g.report(reports[1], when)] : await all(g, reports, when)
      if (single) await h.report(reports[0], when)
      await lost(over, written, () => (single ? h.report(reports[1], when) : h.reportBatch(reports, when)))
      const retry = () => (single ? h.report(reports[1], when).then((x) => [x]) : all(h, reports, when))
      // every tick fails from the second failed message on (witness): the first call that is asked says so, a second
      // after its own time where it is a resume, and what was not handed over is not taken for said
      const early = first === 'resume' ? await h.resume(when) : undefined
      const bounded = format === 'bound' && !single
      if (early && written && !bounded) assert.equal(early.nextDueAt, when + 1000)
      const got = await retry()
      if (written && !bounded) assert.deepEqual(got, got.map(() => ({ ok: true, outbound: [], events: [] })))
      if (!written && !early) assert.deepEqual(got.map((x) => x.nextDueAt), (single ? want.slice(1) : want).map((x) => x.nextDueAt))
      if (!early && written && !bounded) assert.equal((await h.resume(when)).nextDueAt, when + 1000)
      await h.close(); await g.close()
    }
  })
}

test('what is taken for the reports of a lost answer: the same reports in the same order, whole, in pieces from the front, and with more behind them; nothing else', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b, c, d] = messagesOf(state), reports = [fail(a), wait(b), fail(c), { digest: 'uEiUnknown', status: 'accepted' }]
  /** the reports lost, then a newer one of b, then what is handed in; whether the newer one stands, and what is answered */
  const go = async (...pieces) => {
    const over = await OVER.value(state), h = await openOn(over, 'equal', { modules: [witness] })
    await lost(over, true, () => h.reportBatch(reports, when))
    await h.report(wait(b, 'transport-unreachable'), when + 1)
    const got = []
    for (const p of pieces) { const { taken, results } = await h.reportBatch(p, when + 2); got.push([taken, ...results.map((r) => (r.ok ? r.nextDueAt ?? null : r.code))]) }
    return { stands: await reasonOf(h, b) === 'transport-unreachable', got }
  }
  const whole = [4, null, null, null, 'unknown-digest']
  assert.deepEqual(await go(reports), { stands: true, got: [whole] })
  assert.deepEqual(await go(...reports.map((r) => [r])), { stands: true, got: [[1, null], [1, null], [1, null], [1, 'unknown-digest']] })
  assert.deepEqual(await go(reports.slice(0, 2), reports.slice(2)), { stands: true, got: [[2, null, null], [2, null, 'unknown-digest']] })
  // the first of a longer hand-in are answered; the rest is not applied, and comes with the next call
  const more = await go([...reports, fail(d)], [fail(d)])
  assert.equal(more.stands, true)
  assert.deepEqual(more.got[0], whole); assert.equal(more.got[1][0], 1); assert.ok(more.got[1][1] > 0)
  // an empty hand-in is none of it
  assert.deepEqual(await go([], reports), { stands: true, got: [[0], whole] })
  // neither the order of the members counts, nor an undefined one, nor one the form does not know
  assert.equal((await go([fail(a), { since: 1, reason: 'offline', digest: b, held: undefined, status: 'awaiting-transport' }, fail(c), reports[3]])).stands, true)
  for (const other of [[wait(b), fail(a), fail(c)], [fail(a), wait(b, 'carrier-refused-retriable'), fail(c)], [wait(b)]]) assert.equal((await go(other)).stands, false, jcs(other))
})

test('two reports are the same where the holder goes by the same in them: for each member of the form, one that differs in it alone is another report', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [d, other] = messagesOf(state)
  const refused = { digest: d, status: 'failed', reason: 'rejected-by-receiver', code: 'taskFailed' }
  /** whether `again` is taken for `given`: what it is about waits offline meanwhile, which only an answer from memory leaves */
  const same = async (given, again) => {
    const over = await OVER.value(state), h = await openOn(over, 'same'), before = (await h.snapshot()).state.commitSeq
    await lost(over, true, () => h.reportBatch([wait(d), given], when))
    const answered = await h.reportBatch([wait(d), again], when + 1), after = (await h.snapshot()).state
    // applied it raises the holder's time; answered from memory it does not
    assert.equal(answered.taken, 2); assert.notEqual(after.commitSeq, before)
    return after.lastWhen === when
  }
  const known = { digest: other, status: 'accepted' }
  for (const [given, again, want] of [
    [known, { ...known }, true], [known, { ...known, held: true }, false], [known, { ...known, digest: d }, false], [known, { ...known, resend: 1 }, false],
    [{ ...known, resend: 1 }, { ...known, resend: 2 }, false], [known, { digest: other, status: 'delivered', late: false }, false], [known, { ...known, unknown: 1, reason: 'offline', code: 'x' }, true],
    [{ digest: other, status: 'delivered', late: false }, { digest: other, status: 'delivered', late: true }, true], [{ digest: other, status: 'delivered', late: false }, { digest: other, status: 'delivered' }, true],
    [wait(other), wait(other, 'transport-unreachable'), false], [fail(other), { ...fail(other), reason: 'unroutable' }, false],
    [refused, { ...refused, code: 'malformedRequest' }, false], [refused, { ...refused }, true], [fail(other), { ...fail(other), code: 'taskFailed' }, true],
  ]) assert.equal(await same(given, again), want, jcs([given, again]))
})

test('over a store with a bound on a commit: of a batch that did not fit, what the lost commit took is answered, and the rest is applied by the next call, whether all of it is handed in again or only as much', T, async () => {
  const { state, when } = await STOCKS.outgoing(), digests = messagesOf(state).slice(0, 8), reports = digests.map((d) => wait(d))
  const { taken } = await (await openOn(await FORMATS.bound(state), 'part')).reportBatch(reports, when)
  assert.ok(taken > 0 && taken < 8, String(taken))
  for (const again of [reports, reports.slice(0, taken)]) {
    const over = await FORMATS.bound(state), h = await openOn(over, 'part')
    await lost(over, true, () => h.reportBatch(reports, when))
    await all(h, digests.slice(0, taken).map((d) => wait(d, 'transport-unreachable')), when + 1)
    assert.equal((await h.reportBatch(again, when + 2)).taken, taken)
    for (const d of digests.slice(0, taken)) assert.equal(await reasonOf(h, d), 'transport-unreachable')
    assert.equal(triasOf((await h.snapshot()).state.outbox[digests[taken]]), 'submitted')
    assert.deepEqual((await h.reportBatch(reports.slice(taken, taken + 1), when + 2)).results, [{ ok: true, outbound: [], events: [] }])
    assert.equal(await reasonOf(h, digests[taken]), 'offline')
  }
})

test('several answers lost, none handed in again yet: each is answered, the oldest that fits first; of more than eight the oldest are remembered no longer', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b, ...others] = messagesOf(state)
  const over = await OVER.value(state), h = await openOn(over, 'several', { modules: [witness] })
  for (const d of [a, b]) await lost(over, true, () => h.reportBatch([wait(others[0]), fail(d)], when))
  assert.deepEqual((await h.report(wait(others[0]), when)).events, [])
  const none = { ok: true, outbound: [], events: [] }
  assert.deepEqual(await h.report(fail(a), when), none)
  assert.deepEqual((await h.reportBatch([wait(others[0]), fail(b)], when + 1)).results, [none, none])
  assert.equal((await h.snapshot()).state.lastWhen, when)      // neither was applied
  await h.close()
  const nine = others.slice(0, 9)
  assert.equal(nine.length, 9)
  const store = await OVER.value(state), g = await openOn(store, 'nine')
  for (const d of nine) await lost(store, true, () => g.report(wait(d), when))
  for (const d of nine) await g.report(wait(d, 'transport-unreachable'), when + 1)
  for (const d of nine) await g.report(wait(d), when + 2)
  const reasons = await Promise.all(nine.map((d) => reasonOf(g, d)))
  assert.deepEqual(reasons, ['offline', ...Array(8).fill('transport-unreachable')])
})

test('calls made beside each other: a report that waits behind the one whose answer is lost runs, and the retry behind both changes nothing', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [d] = messagesOf(state), over = await OVER.value(state), h = await openOn(over, 'beside')
  loseNext(over, true)
  const first = h.report(wait(d), when), second = h.report(wait(d, 'transport-unreachable'), when)
  await assert.rejects(first, UNKNOWN); await second
  await h.report(wait(d), when)
  assert.equal(await reasonOf(h, d), 'transport-unreachable')
})

test('the limit: while reports of a lost answer are not handed in again, equal ones are taken for them, whatever was meant', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [d] = messagesOf(state), over = await OVER.value(state), h = await openOn(over, 'limit')
  await lost(over, true, () => h.report(wait(d), when))
  await h.report(wait(d, 'transport-unreachable'), when + 1)
  await h.report(wait(d), when + 2)                       // the document waits offline anew
  assert.equal(await reasonOf(h, d), 'transport-unreachable')
  await h.report(wait(d), when + 2)                       // and the retry: applied, it says what was meant
  assert.equal(await reasonOf(h, d), 'offline')
})

test('nothing of a lost answer is kept once the holder has closed, whether it was settled before or not', T, async (t) => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc'), { state, when } = await STOCKS.outgoing(), over = await OVER.value(state)
  /** how many strings in the heap hold what is remembered of a report about `mark` */
  const kept = async (mark) => {
    gc()
    // (a file: under Node 20.0 the stream of getHeapSnapshot does not end)
    const dir = mkdtempSync(join(tmpdir(), 'rltp-heap-'))
    let heap
    try { heap = readFileSync(writeHeapSnapshot(join(dir, 'kept.heapsnapshot'))) } finally { rmSync(dir, { recursive: true, force: true }) }
    const looked = `\\"${mark}\\",\\"accepted\\"`
    let n = 0
    for (let i = heap.indexOf(looked); i >= 0; i = heap.indexOf(looked, i + looked.length)) n++
    return n
  }
  const holders = []
  for (const settled of [true, false]) {
    const mark = `uEiMarked${settled ? 'Settled' : 'Open'}`, h = await openOn(over, mark)
    holders.push(h)
    await lost(over, true, () => h.reportBatch([wait(messagesOf(state)[0], settled ? 'offline' : 'transport-unreachable'), { digest: mark, status: 'accepted' }], when))
    if (settled) await h.snapshot()
    assert.ok(await kept(mark) > 0, 'it is not found while it is kept: the test sees nothing')
    await h.close()
    assert.equal(await kept(mark), 0)
  }
  t.diagnostic(`${holders.length} closed holders, still referenced`)
})

// ── every order of a small script, and drawn ones ────────────────────────────────────────────────────────────────────

let arriving
/** envelopes on their way to the holder of the stock `outgoing` */
const envelopes = (when) => (arriving ??= Promise.all([1, 2].map(async (i) => (await (await peer(i)).h.resume(when)).outbound[0].envelope)))

test('enumerated: a lost answer, no other call or one (two in the sweep), the reports handed in again, whole or cut: the same as with no answer lost', T, async (t) => {
  const { state, when } = await STOCKS.outgoing(), [a, b, c] = messagesOf(state), env = await envelopes(when)
  const lose = [[wait(a)], [fail(a)], [wait(a), fail(b), wait(a, 'transport-unreachable')], [take(a), { digest: a, status: 'delivered', late: false }, fail(b)]]
  const other = [
    ...[[wait(a, 'carrier-refused-retriable')], [{ digest: a, status: 'accepted', held: true }], [{ digest: a, status: 'delivered' }], [fail(c)], [{ digest: b, status: 'delivered' }, wait(a, 'carrier-refused-retriable'), take(c)]].map((reports) => ({ do: 'reports', reports })),
    { do: 'tick' }, { do: 'resume' }, { do: 'handOver' }, { do: 'receive', of: 0 },
  ]
  const none = [[]], one = other.map((x) => [x]), two = other.flatMap((x) => other.map((y) => [x, y]))
  const seen = { scripts: 0, lost: 0, written: 0, answered: 0, between: 0, events: 0 }
  for (const reports of lose) for (const written of [true, false]) for (const module of [witness, teller]) for (const between of [...none, ...one, ...(SWEEP && module === witness && reports[0].status === 'awaiting-transport' ? two : [])]) {
    for (const { later, cut, more } of between.length === 2 ? [{ later: 5000 }] : [{ later: 0 }, { later: HOUR }, { later: 5000, cut: 1 }, { later: 5000, cut: 2 }, { later: 5000, more: [fail(c), take(b)] }].slice(module === witness ? 0 : 3)) {
      const script = [{ do: 'reports', reports, when, lose: written, after: between.length, again: when + later, cut, more }, ...between.map((x, i) => ({ ...x, when: when + 1000 * (i + 1) }))]
      const { differs, had, ref } = await against(() => OVER.value(state), script, { modules: [module], envelopes: env })
      assert.equal(differs, null, JSON.stringify(script))
      seen.scripts++; seen.lost += had.seen.lost; seen.written += had.seen.written; seen.between += had.seen.between
      seen.answered += ref.answered; seen.events += ref.events.length
    }
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(seen.lost === seen.scripts && seen.written * 2 === seen.lost && seen.scripts > (SWEEP ? 800 : 200) && seen.answered > 200 && seen.events > 200, JSON.stringify(seen))
})

/** a script drawn over `state`: about half of its hand-ins lose an answer; what stands to be handed in again is never equal
 *  to a report handed in before it is (the limit above) */
function drawn (rnd, state, when) {
  const script = [], owed = []
  let t = when
  const free = (reports) => { const texts = reports.map(jcs); return !owed.some((o) => o.texts.some((x) => texts.includes(x))) }
  for (let n = 5 + rnd(6), tries = 0; n > 0 && tries < 200; tries++) {
    t += [0, 0, 1, 1000, HOUR, 8 * DAY, -HOUR][rnd(7)]
    let step
    if (rnd(5) < 3) {
      const [{ reports }] = sequence(rnd, state, when, 1), more = rnd(4) === 0 ? sequence(rnd, state, when, 1)[0].reports.slice(0, 3) : []
      if (reports.length === 0 || !free([...reports, ...more])) continue
      step = { do: 'reports', reports, when: t, ...(rnd(4) === 0 ? { single: true } : {}) }
      if (rnd(3)) Object.assign(step, { lose: rnd(3) > 0, after: rnd(4), again: t + [0, 1, HOUR, 9 * DAY][rnd(4)], more, ...(rnd(2) ? { cut: 1 + rnd(4) } : {}) })
      if (step.single) step.reports = reports.slice(0, 1)
    } else step = rnd(4) === 0 ? { do: 'receive', of: rnd(2), when: t } : { do: ['tick', 'resume', 'handOver'][rnd(3)], when: t }
    script.push(step); n--
    if (step.lose !== undefined) owed.push({ texts: [...step.reports, ...step.more].map(jcs), left: step.after + 1 })
    for (const o of [...owed]) if (--o.left <= 0) owed.splice(owed.indexOf(o), 1)
  }
  return script
}

for (const [format, make] of Object.entries(FORMATS)) for (const [stock, of] of Object.entries(STOCKS)) {
  test(`drawn, over ${format}, stock ${stock}: answers lost at any commit of reports, written or not, any calls until they are handed in again: the same as with none lost`, T, async (t) => {
    const { state, when } = await of(), env = stock === 'outgoing' ? await envelopes(when) : []
    const seen = { scripts: 0, lost: 0, written: 0, answered: 0, between: 0, events: 0 }
    for (let seed = 1; seed <= (format === 'value' ? 150 : 50); seed++) {
      const script = drawn(draws(seed + 7000), state, when).filter((s) => s.do !== 'receive' || env.length > 0)
      const { differs, had, ref } = await against(() => make(state), script, { modules: seed % 2 ? [witness] : [teller], envelopes: env })
      assert.equal(differs, null, `seed ${seed}`)
      seen.scripts++; seen.lost += had.seen.lost; seen.written += had.seen.written; seen.between += had.seen.between
      seen.answered += ref.answered; seen.events += ref.events.length
    }
    t.diagnostic(JSON.stringify(seen))
    assert.ok(seen.lost > seen.scripts && seen.written > 30 && seen.answered > 60 && seen.between > 30 && seen.events > 100, JSON.stringify(seen))
  })
}

// ── another opening ──────────────────────────────────────────────────────────────────────────────────────────────────

/** a failed message opens a duty due in 7 ms: earlier than anything else a resume names */
const timed = { name: 'timed', commands: {}, duties: { timed: { v: 1, apply: () => 'not-due' } }, failures: { [Object.keys(witness.failures)[0]]: (s, ref, when) => ({ state: { ...s, duties: { ...s.duties, [`timed:${ref}`]: { kind: 'timed', v: 1, id: `timed:${ref}`, ref, dueAt: when + 7 } } } }) } }

for (const [format, make] of Object.entries(FORMATS)) test(`another opening over ${format}: reports handed in again before any newer one leave the state of a run without loss; what was committed is said in no event and named in no time there, and the resume after them names it`, T, async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b, c] = messagesOf(state), reports = [wait(a), fail(b), fail(c)], modules = [timed]
  for (const written of [true, false]) {
    const over = await make(state), h = await openOn(over, 'first', { modules })
    const back = loseNext(over, written)
    await assert.rejects(h.reportBatch(reports, when), UNKNOWN); back()
    await h.close()
    const g = await openOn(over, 'second', { modules }), heard = []
    g.subscribe((x) => { heard.push(...x.events) })
    const results = await all(g, reports, when)
    const ref = await make(state), one = await openOn(ref, 'ref', { modules })
    const without = await all(one, reports, when)
    assert.ok(await over.text() === await ref.text(), 'the state differs')
    assert.deepEqual(without.map((r) => r.nextDueAt), [undefined, when + 7, when + 7])
    if (!written) assert.deepEqual(results.map((r) => r.nextDueAt), [undefined, when + 7, when + 7])
    else if (format !== 'bound') { assert.deepEqual(results.map((r) => r.nextDueAt), [undefined, undefined, undefined]); assert.deepEqual(heard, []) }
    assert.equal((await g.resume(when)).nextDueAt, when + 7)
    // a newer report first, and the retry takes its place: nothing is remembered here
    await g.report(wait(a, 'transport-unreachable'), when + 1); await g.reportBatch(reports.slice(0, 1), when + 2)
    assert.equal(await reasonOf(g, a), 'offline')
    await g.close(); await one.close()
  }
})

test('another opening that ran its resume before the lost commit landed: the reports handed in again there name no time, and only a resume after them does', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [a] = messagesOf(state), over = await OVER.value(state), modules = [timed]
  const h = await openOn(over, 'first', { modules }), commit = over.port.commit
  let land
  over.port.commit = async (...x) => { delete over.port.commit; land = () => commit.apply(over.port, x); throw new Error('the answer was lost') }
  await assert.rejects(h.report(fail(a), when), UNKNOWN)
  await h.close()
  const g = await openOn(over, 'second', { modules }), begun = await g.resume(when)
  assert.ok(begun.nextDueAt > when + 7)
  // (a resume that changed something would have ended the commit on its way: over this stock at this time it changes nothing)
  assert.equal((await land()).ok, true)
  assert.equal((await g.report(fail(a), when)).nextDueAt, undefined)
  assert.equal((await g.resume(when)).nextDueAt, when + 7)
})

test('what a batch passes over is seen by no handler: a failure handler that copies where another document waits writes the reason before the batch, singly the one between; the rest of the state, and the document itself, are the same', T, async () => {
  const { state, when } = await STOCKS.outgoing(), [a, b] = messagesOf(state), type = state.outbox[b].type
  const waits = (it) => { const last = it.history.at(-1); return last.status === 'awaiting-transport' ? last.reason : last.status }
  const copier = { name: 'copier', commands: {}, failures: { [type]: (s, ref) => { const id = s.outbox[ref].recipient.contactId; return { state: { ...s, contacts: { ...s.contacts, [id]: { ...s.contacts[id], petname: waits(s.outbox[a]) } } } } } } }
  const run = async (reports, singly) => {
    const over = await OVER.value(state), h = await openOn(over, 'copier', { modules: [copier] })
    if (singly) for (const r of reports) await h.report(r, when); else await h.reportBatch(reports, when)
    const s = structuredClone((await h.snapshot()).state), id = s.outbox[b].recipient.contactId, copied = s.contacts[id].petname
    delete s.contacts[id].petname; delete s.commitSeq
    return { copied, rest: jcs(s) }
  }
  const passed = [wait(a), fail(b), wait(a, 'transport-unreachable')], batch = await run(passed, false), singly = await run(passed, true)
  assert.deepEqual([batch.copied, singly.copied], ['submitted', 'offline'])
  assert.ok(batch.rest === singly.rest, 'the rest of the state differs')
  // a reason that is not passed over is seen: the last one, one that an outcome follows, and the document's own
  for (const reports of [[wait(a), wait(a, 'transport-unreachable'), fail(b)], [wait(a), fail(b), take(a)], [wait(a), fail(b), take(a), wait(a)]]) {
    const x = await run(reports, false), y = await run(reports, true)
    assert.equal(x.copied, y.copied); assert.notEqual(x.copied, 'submitted'); assert.ok(x.rest === y.rest)
  }
})
