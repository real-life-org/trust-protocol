// The answer of the store to a commit is lost, at any commit, and the app takes up (README.md, "After a commit of unknown
// outcome"): is anything that is owed done later than without the loss, twice, or not at all? The calls of a run arise
// from the answers it gets (lost-answers-app.mjs), so a time that nobody names, or that an answer nobody got has used up,
// shows as work done late. Each run is held against the same app, stock and inputs with every answer given.
//
// Every observation has three outcomes: nothing is late (yes), something is (no, with what), or the run says nothing
// (undetermined: no answer was lost in it, or the control run does not end). Undetermined fails like no.
//
// Without RLTP_LOST_SWEEP=1 a part of the places and ways is run, chosen so that every kind of call that commits loses an
// answer in every way; with it every commit of every scenario, written and not, in every way, and more drawn runs.
// That takes hours in one process: --test-name-pattern="pieces set aside" runs one scenario, so several run beside each other.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MODES, SCENARIOS, drawnLoss, lostRun, scenario } from './lost-answers-fixture.mjs'

const SWEEP = process.env.RLTP_LOST_SWEEP === '1', T = { timeout: SWEEP ? 7_200_000 : 600_000 }
const ways = Object.keys(MODES)

/** what a run is reported by when something in it is late */
const say = (what, r) => `${what}: ${r.outcome}${r.why ? `, ${r.why}` : ''}\n${r.found.slice(0, 4).map((f) => JSON.stringify(f)).join('\n')}`

for (const name of Object.keys(SCENARIOS)) {
  test(`${name}: one answer lost, written or not: nothing is done later, twice or not at all`, T, async (t) => {
    const { control } = await scenario(name), kinds = [...new Set(control.sites)], n = control.sites.length
    const of = (k) => control.sites.flatMap((s, i) => (s === k ? [i + 1] : [])), runs = []
    let turn = 0
    const take = (at, written, some = [ways[turn++ % ways.length]]) => { for (const way of some) runs.push([at, written, way]) }
    // the sweep, and the scenario of few calls: every commit, in the sweep in every way
    if (SWEEP || n < 40) for (let at = 1; at <= n; at++) for (const written of [true, false]) take(at, written, SWEEP ? ways : undefined)
    else {
      // the first commit of every kind of call, a later one of those with many, in ways that take turns; and what sets a piece aside
      for (const k of kinds) { take(of(k)[0], true); take(of(k)[0], false) }
      for (const k of ['report', 'tick', 'resume']) take(of(k)[of(k).length >> 1], turn % 2 === 0)
      for (const at of control.aside) for (const written of [true, false]) take(at, written, ways.slice(0, 1))
    }
    const seen = { runs: 0, handed: 0, gone: 0, ticks: 0, events: 0, reasons: 0 }
    for (const [at, written, way] of runs) {
      const r = await lostRun(name, new Map([[at, written]]), way), what = `commit ${at} (${control.sites[at - 1]}), ${written ? 'written' : 'not written'}, ${way}`
      assert.equal(r.outcome, 'yes', say(what, r))
      seen.runs++; for (const k of Object.keys(r.seen)) seen[k] += r.seen[k]
    }
    t.diagnostic(JSON.stringify({ commits: n, kinds: kinds.length, ...seen }))
    assert.ok(seen.runs >= 2 * kinds.length && seen.handed > seen.runs, JSON.stringify(seen))
  })

  test(`${name}: many answers lost, also of the calls that take up: nothing is done later, twice or not at all`, T, async (t) => {
    const { control } = await scenario(name), n = control.sites.length
    let lost = 0
    for (let seed = 1; seed <= (SWEEP ? 40 : 2); seed++) {
      const way = ways[seed % 2 ? 0 : 1], r = await lostRun(name, drawnLoss(seed, 2 * n, seed % 3 + 2), way)
      assert.equal(r.outcome, 'yes', say(`seed ${seed}, ${way}`, r))
      lost += r.had.lost
    }
    t.diagnostic(`${lost} answers lost`)
    assert.ok(lost > 10)
  })
}

test('the runs that lose nothing, by the clock and not by another run: a tick that fails is tried when it is made due and then once a day, and nothing else wakes the app', T, async () => {
  const { s, control } = await scenario('a tick that fails, nothing else due')
  const tried = control.ticks.filter(([, failed]) => failed).map(([at]) => at - s.when), first = 3_600_000, day = 24 * first
  assert.deepEqual(tried, tried.map((_, i) => first + i * day))
  assert.equal(tried.length, Math.floor((s.until + s.slack - s.when - first) / day) + 1)
})
