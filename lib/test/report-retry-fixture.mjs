// report-retry-fixture — one run of a script of calls in which the store's answer to some commits of reports is lost, and
// the run it is held against: the same calls, none lost (report-retry.test.mjs).
//
// A step of a script is a call at a time: `{ do: 'reports', reports, when, single?, lose?, after?, again?, cut?, more? }`,
// `tick`, `resume`, `handOver` (of every acknowledgement a duplicate asked for) or `receive` (`of`: which envelope).
// `lose`: the answer to its commit is lost, the commit written (true) or not (false). The reports are then handed in again
// after `after` further steps, at `again`, in batches of `cut` (none: all at once), with the new reports `more` behind them.
import { jcs } from '../dist/index.js'
import { loseNext, openOn } from './report-batch-fixture.mjs'

/** an answer without the time it names: that is another one where an answer before it was lost, and what follows from
 *  the times is compared in lost-answers.test.mjs */
const untimed = ({ nextDueAt: _, ...r }) => r
const unsaid = (r) => (r.ok ? { ...untimed(r), events: [] } : r)

async function opened (over, modules) {
  const h = await openOn(over, 'retry', { modules }), events = [], answers = []
  h.subscribe((c) => { for (const e of c.events) events.push(jcs(e)) })
  return { h, events, answers }
}
/** one call that is no hand-in of reports; its answer is noted */
async function call (run, step, envelopes) {
  const { h, answers } = run
  if (step.do === 'handOver') {
    const view = await h.pendingTransport(step.when)
    answers.push(jcs(view.ok ? [...view.entries].map((e) => [e.digest, e.resend ?? null, e.held ?? null, e.attempt]) : view))
    for (const e of view.ok ? [...view.entries].filter((x) => x.resend !== undefined) : []) answers.push(jcs(await h.handOver(e, step.when, () => true)))
    return
  }
  let r
  try { r = step.do === 'receive' ? await h.receive(envelopes[step.of], step.when) : await h[step.do](step.when) } catch (e) {
    answers.push(`threw: ${e.message}`)   // a tick whose hook throws (witness)
    return
  }
  answers.push(jcs(untimed(r)))
}
const handIn = async (h, reports, when, single) => (single ? { taken: 1, results: [await h.report(reports[0], when)] } : h.reportBatch(reports, when))

async function ended (run, over) {
  await run.h.snapshot()        // what is unsettled is settled
  const text = await over.text()
  await run.h.close()
  return { events: run.events, answers: run.answers, text }
}

/**
 * The script as an app runs it. `trace`: the calls that count, for `straight`: a call whose answer was lost and that was
 * written stands at its place, and what was handed in again after it names it (`of`, and `from`, the first report of the
 * piece); one that was not written stands only where it was handed in again.
 */
export async function lossy (over, script, { modules = [], envelopes = [] } = {}) {
  const run = await opened(over, modules), { h } = run, trace = [], owed = [], seen = { lost: 0, written: 0, answered: 0, between: 0 }
  const push = (entry) => { trace.push(entry); return entry }
  /** all of `reports`, in pieces */
  const give = async (reports, when, { single, cut, of } = {}) => {
    for (let from = 0; from < reports.length;) {
      const part = reports.slice(from, from + (single ? 1 : cut ?? reports.length)), got = await handIn(h, part, when, single)
      push({ do: 'reports', reports: part, when, single, of, from, got })
      from += got.taken
    }
  }
  const again = async (o) => give([...o.step.reports, ...(o.step.more ?? [])], o.step.again ?? o.step.when, { single: o.step.single, cut: o.step.cut, of: o.entry })
  for (const step of script) {
    if (step.do !== 'reports') { push(step); await call(run, step, envelopes) } else if (step.lose === undefined) await give(step.reports, step.when, step)
    else {
      const back = loseNext(over, step.lose), part = step.single ? step.reports.slice(0, 1) : step.reports
      let got
      try { got = await handIn(h, part, step.when, step.single) } catch (e) { if (e.code !== 'unknown-commit-outcome') throw e }
      if (back() !== (got === undefined)) throw new Error('an answer was lost and the call resolved')
      if (got !== undefined) {   // nothing was committed
        push({ do: 'reports', reports: part, when: step.when, single: step.single, got })
        await give([...step.reports.slice(got.taken), ...(step.more ?? [])], step.when, { single: step.single })
      } else {
        seen.lost++; if (step.lose) seen.written++
        const entry = step.lose ? push({ do: 'reports', reports: part, when: step.when, single: step.single, lost: true }) : undefined
        owed.push({ step, entry, left: (step.after ?? 0) + 1 })
      }
    }
    for (const o of [...owed]) if (--o.left <= 0) { owed.splice(owed.indexOf(o), 1); await again(o) } else seen.between++
  }
  for (const o of owed) await again(o)
  return { ...await ended(run, over), trace, seen }
}

/**
 * The calls of a trace with no answer lost, in the order of this run. What was handed in again for a call that stands is not
 * called: the answers to it have to be those of the call.
 */
export async function straight (over, { trace }, { modules = [], envelopes = [] } = {}) {
  const run = await opened(over, modules), stood = new Map(), faults = []
  for (const step of trace) {
    if (step.do !== 'reports') { await call(run, step, envelopes); continue }
    const first = step.of === undefined ? undefined : stood.get(step.of)
    if (first !== undefined && step.from < first.taken) {
      if (step.from + step.got.taken > first.taken) faults.push(`a piece answered beyond what the commit took: ${step.from}+${step.got.taken} of ${first.taken}`)
      for (const [i, r] of step.got.results.entries()) {
        if (jcs(r) !== jcs(unsaid(first.results[step.from + i]))) faults.push(`report ${step.from + i}: ${jcs(r)} for ${jcs(first.results[step.from + i])}`)
        first.answered++
      }
      continue
    }
    const got = await handIn(run.h, step.reports, step.when, step.single)
    if (step.lost) { stood.set(step, { ...got, answered: 0 }); continue }
    if (jcs(got.results.map(untimed)) !== jcs(step.got.results.map(untimed)) || got.taken !== step.got.taken) faults.push(`${jcs(step.got)} for ${jcs(got)}`)
  }
  for (const f of stood.values()) if (f.answered !== f.taken) faults.push(`${f.answered} of ${f.taken} reports answered`)
  return { ...await ended(run, over), faults, answered: [...stood.values()].reduce((n, f) => n + f.answered, 0) }
}

/** Both runs over stores of `make`, and in what they differ: nothing, or the first of the observations that does. */
export async function against (make, script, opts) {
  const had = await lossy(await make(), script, opts), ref = await straight(await make(), had, opts)
  const differs = ref.faults[0] ?? (had.text !== ref.text ? 'the state'
    : jcs(had.events) !== jcs(ref.events) ? `the events: ${had.events.length} for ${ref.events.length}`
      : jcs(had.answers) !== jcs(ref.answers) ? 'the answers of the other calls' : null)
  return { differs, had, ref }
}
