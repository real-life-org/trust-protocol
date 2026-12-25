#!/usr/bin/env node
// measure-resume-budget — what the bound on a commit (resume-room.ts) makes of the largest things owed at one
// moment, over the logical rows test format. Not part of `npm test`.
//
//   node test/measure-resume-budget.mjs 300                  (from lib/, after `npm run build`)
//
// Three cases, each without a budget, so that a round takes what one commit carries, and with the one that the
// format's capacity gives (a quarter of RECORD_LIMITS' commit):
//   admission   one contact is admitted, everybody else holds and has acknowledged the star before
//   fourth      the fourth such admission, none of the three before acknowledged: a view more under way per contact
//               (left out below four contacts)
//   all kinds   the first star, the first group star and a profile with a picture of 44 kB, to everybody
// Per run: the resumes until none is due at once, the documents, the largest commit in bytes and in rows, both as
// the port measures the whole request (attempt rows and the head among them), and the time of all resumes together, by the clock and of the processor (the steadier of
// the two on a busy machine). The time is measured on its own opening,
// invariant checks off, over a store in memory: the disk is not in it. The store of one value is not here: over it
// a resume is one commit.
import { RECORD_LIMITS } from '../dist/record-store.js'
import { starView, viewDigest } from '../dist/trust/star.js'
import { stateViolations } from '../dist/invariants.js'
import { tapped, HUB } from './delta-stock.mjs'
import { ALL, HOUR, acknowledged, admit, hubKeys, stock } from './resume-budget-fixture.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { sizes } = measureArgsOrExit('usage: node test/measure-resume-budget.mjs <contacts> …   (the case "fourth" needs four contacts and is left out below)', {})
const MIB = 1024 * 1024

/** the resumes of one stock until none is due at once; `rows`: over the logical rows, else over one value */
async function resumes (state, when, budget, { capture = false, rows = true } = {}) {
  const over = await tapped(HUB, state, 'measure', { capture, logical: rows, keys: hubKeys, engine: { resumeBudget: budget } })
  let documents = 0, n = 0
  const t0 = performance.now(), c0 = process.cpuUsage()
  for (;;) {
    const r = await over.h.resume(when)
    n++; documents += r.outbound.length
    if (r.nextDueAt !== when) break
  }
  return { n, documents, ms: performance.now() - t0, cpu: Object.values(process.cpuUsage(c0)).reduce((a, b) => a + b) / 1000, commits: over.commits, state: await over.h.snapshot().then((s) => s.state) }
}

for (const n of sizes) {
  const steady = async (open) => {
    const s = await stock(n, { open }), state = structuredClone(s.state)
    for (const c of Object.values(state.contacts)) c.settings.groupStar = 'off'
    const view = starView(state), digest = viewDigest(view)
    for (const r of Object.values(state.relationships)) Object.assign(r.tuples[0].starOut, { lastSalt: '1', hwm: '1', snapshotDigest: digest })
    state.trustViews.star[digest] = view
    return { state, when: s.when }
  }
  const cases = {
    async admission () { const s = await steady(1); await admit(s.state, n - 1); return s },
    async fourth () {
      const s = await steady(4)
      for (let k = 4; k > 1; k--) {
        await admit(s.state, n - k)
        s.state = structuredClone((await resumes(s.state, s.when, ALL, { rows: false })).state)
        s.when += HOUR / 6
      }
      await admit(s.state, n - 1)
      return s
    },
    async 'all kinds' () { return stock(n, { open: 1, groups: 1, trusted: () => true, image: 44_000 }).then((s) => { const state = acknowledged(s.state, s.when); return { state, when: s.when } }) },
  }
  console.log(`\n## ${n} contacts; one commit carries ${RECORD_LIMITS.commitBytes / MIB} MiB in ${RECORD_LIMITS.commitRows} rows\n\n| case | budget | resumes | documents | largest commit MB | its rows, most | total ms | processor ms |\n|---|---|---:|---:|---:|---:|---:|---:|`)
  for (const [name, make] of Object.entries(cases)) {
    if (name === 'fourth' && n < 4) { console.log('| fourth | left out: it needs four contacts | | | | | | |'); continue }
    const s = await make()
    if (stateViolations(s.state).length) throw new Error(`${name}: the stock breaks an invariant`)
    for (const [label, budget] of [['none', ALL], ['a quarter', undefined]]) {
      try {
        const run = await resumes(s.state, s.when, budget, { capture: true }), timed = await resumes(s.state, s.when, budget)
        const each = run.commits.map((c) => [c.logical.bytes, c.logical.rows])
        console.log(`| ${name} | ${label} | ${run.n} | ${run.documents} | ${(Math.max(...each.map((x) => x[0])) / 1e6).toFixed(2)} | ${Math.max(...each.map((x) => x[1]))} | ${timed.ms.toFixed(0)} | ${timed.cpu.toFixed(0)} |`)
      } catch (e) {
        console.log(`| ${name} | ${label} | refused: ${e.code ?? String(e).slice(0, 80)} | | | | | |`)
      }
    }
  }
}
