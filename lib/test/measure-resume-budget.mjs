#!/usr/bin/env node
// measure-resume-budget — what a budget per `resume` (resume-room.ts) makes of the largest things owed at one
// moment. Not part of `npm test`.
//
//   node test/measure-resume-budget.mjs 300                  (from lib/, after `npm run build`)
//   node test/measure-resume-budget.mjs --logical 300        (over the logical rows test format instead of one value)
//
// Three cases, each undivided and at 3, 8 and 16 MiB (the row budget is the default's throughout):
//   admission   one contact is admitted, everybody else holds and has acknowledged the star before
//   fourth      the fourth such admission, none of the three before acknowledged: a view more under way per contact
//   all kinds   the first star, the first group star and a profile with a picture of 44 kB, to everybody
// Per run: the resumes until none is due at once, the documents, the largest commit in bytes and in rows, and the
// time of all resumes together, by the clock and of the processor (the steadier of the two on a busy machine). The bytes are the texts of the rows put (rows-diff.ts); with `--logical` they are
// what the port measures of the request, which refuses one over RECORD_LIMITS: the run then says `refused`. The
// time is measured on its own opening, invariant checks off, over stores in memory: the disk is not in it.
import { diff } from '../dist/rows-diff.js'
import { RESUME_BUDGET } from '../dist/resume-room.js'
import { recordTextBytes } from '../dist/record-store.js'
import { starView, viewDigest } from '../dist/trust/star.js'
import { stateViolations } from '../dist/invariants.js'
import { tapped, HUB } from './delta-stock.mjs'
import { ALL, HOUR, acknowledged, admit, hubKeys, stock } from './resume-budget-fixture.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { logical, sizes } = measureArgsOrExit('usage: node test/measure-resume-budget.mjs [--logical] <contacts> …', { switches: ['logical'] })
const MIB = 1024 * 1024
const BUDGETS = [['undivided', ALL], ...[3, 8, 16].map((m) => [`${m} MiB`, { bytes: m * MIB, rows: RESUME_BUDGET.rows }])]

/** the resumes of one stock until none is due at once */
async function resumes (state, when, budget, capture, rows = logical) {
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
/** the bytes and rows of one commit */
function size (c) {
  if (logical) return [c.logical.bytes, c.logical.puts + c.logical.dels]
  const { changes } = diff(c.before, c.next)
  return [changes.reduce((sum, x) => sum + (x.op === 'put' ? recordTextBytes(x.text) : 0), 0), changes.length]
}

for (const n of sizes) {
  const steady = async (open) => {
    const s = await stock(n, { open }), state = structuredClone(s.state)
    for (const c of Object.values(state.contacts)) c.settings.groupStar = 'off'
    const view = starView(state), digest = viewDigest(view)
    for (const r of Object.values(state.relationships)) Object.assign(r.tuples[0].starOut, { lastSalt: '1', hwm: '1', snapshot: view, snapshotDigest: digest })
    return { state, when: s.when }
  }
  const cases = {
    async admission () { const s = await steady(1); await admit(s.state, n - 1); return s },
    async fourth () {
      const s = await steady(4)
      for (let k = 4; k > 1; k--) {
        await admit(s.state, n - k)
        s.state = structuredClone((await resumes(s.state, s.when, ALL, false, false)).state)
        s.when += HOUR / 6
      }
      await admit(s.state, n - 1)
      return s
    },
    async 'all kinds' () { return stock(n, { open: 1, groups: 1, trusted: () => true, image: 44_000 }).then((s) => { const state = acknowledged(s.state, s.when); return { state, when: s.when } }) },
  }
  console.log(`\n## ${n} contacts${logical ? ', logical rows' : ''}\n\n| case | budget | resumes | documents | largest commit MB | its rows, most | total ms | processor ms |\n|---|---|---:|---:|---:|---:|---:|---:|`)
  for (const [name, make] of Object.entries(cases)) {
    const s = await make()
    if (stateViolations(s.state).length) throw new Error(`${name}: the stock breaks an invariant`)
    for (const [label, budget] of BUDGETS) {
      try {
        const run = await resumes(s.state, s.when, budget, true), timed = await resumes(s.state, s.when, budget, false)
        const each = run.commits.map(size)
        console.log(`| ${name} | ${label} | ${run.n} | ${run.documents} | ${(Math.max(...each.map((x) => x[0])) / 1e6).toFixed(2)} | ${Math.max(...each.map((x) => x[1]))} | ${timed.ms.toFixed(0)} | ${timed.cpu.toFixed(0)} |`)
      } catch (e) {
        console.log(`| ${name} | ${label} | refused: ${e.code ?? String(e).slice(0, 80)} | | | | | |`)
      }
    }
  }
}
