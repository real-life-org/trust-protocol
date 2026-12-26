// What the logical rows test format (src/engine-logical.ts) writes per kind of act, on the scenarios of
// delta-stock.mjs with the hub over the format: per scenario the rows of the cut put and deleted, the attempt rows
// deleted and added, the head, and the bytes of the whole request as the port measures them, beside the bytes the
// one value writes for the same commits (the canonical text of each next state). The entries changed are held to
// the baselines of act-deltas.test.mjs (act-deltas-baseline.mjs): what the cut adds to them are the marker rows of
// maps that become empty or stop being empty.
//
// And restarts: a history built through the engine (a hub that meets and talks to 8 persons) and every scenario on
// it, each commit followed by a cold load of the stock by a fresh opening, which must equal the engine's snapshot.
//
// LOGICAL_DELTAS_PRINT=1 prints the table per scenario and size.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { BASELINE } from './act-deltas-baseline.mjs'
import { diff } from '../dist/rows-diff.js'
import { CUT } from '../dist/rows-cut.js'

const SIZES = [5, 20]
const PRINT = process.env.LOGICAL_DELTAS_PRINT === '1'
const KEYS = new Map(CUT.map((p) => [p.tag, p.kind === 'map2' ? 2 : p.kind === 'scalar' || p.kind === 'value' ? 0 : 1]))

/** per size and scenario: the sums over its commits */
const runs = {}
/** the history with a cold load after every commit */
const history = { commits: 0, loads: 0, differed: [] }

// the setup at the top level: node:test of Node 20.0.0 never runs a top-level `before`
{
  for await (const s of stocks(SIZES, { logical: true })) {
    const out = {}
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const commits = await run({ ...s, logical: true })
      const m = { commits: commits.length, puts: 0, dels: 0, settled: 0, adds: 0, heads: 0, bytes: 0, oneValue: 0, entries: 0, markers: 0 }
      for (const c of commits) {
        m.puts += c.logical.puts; m.dels += c.logical.dels; m.settled += c.logical.settled; m.adds += c.logical.adds; m.heads++
        m.bytes += c.logical.bytes; m.oneValue += c.bytes
        for (const ch of diff(c.before, c.next).changes) {
          if (ch.path.key.length < KEYS.get(ch.path.tag)) m.markers++; else m.entries++
        }
      }
      out[name] = m
    }
    runs[s.size] = out
  }
  for await (const s of stocks([8], { logical: true, checkLoads: true })) {
    history.loads += s.loads.loads
    history.differed.push(...s.loads.differed)
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const commits = await run({ ...s, logical: true, checkLoads: true })
      history.commits += commits.length
      history.scenarioLoads = (history.scenarioLoads ?? 0) + commits.loads.loads
      history.differed.push(...commits.loads.differed.map((d) => `${name} ${d}`))
    }
  }
  if (PRINT) {
    for (const [size, r] of Object.entries(runs)) {
      console.log(`\n${size} contacts\n| scenario | commits | rows put | rows deleted | attempt rows deleted | added | entries | markers | bytes | one value bytes |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`)
      for (const [name, m] of Object.entries(r)) console.log(`| ${name} | ${m.commits} | ${m.puts} | ${m.dels} | ${m.settled} | ${m.adds} | ${m.entries} | ${m.markers} | ${m.bytes} | ${m.oneValue} |`)
    }
  }
}

/**
 * Per scenario, summed over its commits: rows of the cut put and deleted (a number, or per size where it grows),
 * attempt rows deleted (the opening's previous attempt: the scenarios whose setup committed before the act), and
 * the bytes of the requests (keys of 43 characters; each value with its envelope; the root of the rows in each head) and of the one value's
 * texts, per size (within 5 %). Every commit adds its attempt row
 * and writes the head. The stars of the stock are delivered and stand without their envelopes (state.ts
 * ENVELOPE_LEAVES); the last star of every contact stands with its 256 entries, padding among them (star.ts).
 */
const PINS = {
  send: { commits: 1, puts: 4, dels: 0, settled: 0, bytes: { 5: 2521, 20: 2521 }, oneValue: { 5: 370342, 20: 1472170 } },
  // the inbox was empty: its marker goes
  receive: { commits: 1, puts: 6, dels: 1, settled: 0, bytes: { 5: 2925, 20: 2925 }, oneValue: { 5: 370340, 20: 1472168 } },
  'report-accepted': { commits: 1, puts: 3, dels: 0, settled: 1, bytes: { 5: 2025, 20: 2025 }, oneValue: { 5: 370386, 20: 1472214 } },
  'receive-receipt': { commits: 1, puts: 4, dels: 0, settled: 1, bytes: { 5: 2262, 20: 2262 }, oneValue: { 5: 370530, 20: 1472358 } },
  // the duties were empty: their marker goes
  trust: { commits: 1, puts: 5, dels: 1, settled: 0, bytes: { 5: 1819, 20: 1819 }, oneValue: { 5: 369125, 20: 1470953 } },
  // the contact rebuilt equal is not written: equal text, no row
  'set-class-same': { commits: 1, puts: 3, dels: 0, settled: 0, bytes: { 5: 769, 20: 769 }, oneValue: { 5: 368682, 20: 1470510 } },
  // register.labels gets the one label shown
  show: { commits: 1, puts: 7, dels: 1, settled: 0, bytes: { 5: 3962, 20: 3962 }, oneValue: { 5: 371360, 20: 1473188 } },
  // the hub's eighteen commits: the lists that name every contact (register.labels, entryOrder.heads, messages.ready) and
  // the facts of recognition get an entry each
  encounter: { commits: 18, puts: 72, dels: 3, settled: 17, bytes: { 5: 347674, 20: 347678 }, oneValue: { 5: 7850982, 20: 27683922 } },
  latch: { commits: 1, puts: 3, dels: 1, settled: 1, bytes: { 5: 687, 20: 687 }, oneValue: { 5: 369712, 20: 1471539 } },
  'tick-idle': { commits: 1, puts: 2, dels: 0, settled: 0, bytes: { 5: 499, 20: 499 }, oneValue: { 5: 368502, 20: 1470330 } },
  // everything past its retention: one row deleted per entry; the relationships whose tuples change are put whole, and
  // for each probe forgotten the entry of its tuple in the facts of recognition
  'tick-expire': { commits: 1, puts: { 5: 16, 20: 46 }, dels: { 5: 90, 20: 360 }, settled: 0, bytes: { 5: 119803, 20: 476548 }, oneValue: { 5: 142302, 20: 565311 } },
  'resume-idle': { commits: 1, puts: 2, dels: 0, settled: 0, bytes: { 5: 499, 20: 499 }, oneValue: { 5: 368502, 20: 1470330 } },
  'resume-held': { commits: 1, puts: 2, dels: 0, settled: 1, bytes: { 5: 535, 20: 535 }, oneValue: { 5: 370327, 20: 1472155 } },
}

const atSize = (v, size) => (typeof v === 'number' ? v : v[size])
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= expected * 0.05, `${what}: ${actual} bytes, pinned ${expected} (±5 %)`)

for (const name of Object.keys(SCENARIOS)) {
  test(`logical: ${name} — rows put and deleted, the attempt row and the head, bytes against the one value; the entries are the baseline's`, () => {
    const p = PINS[name]
    assert.ok(p, `no pin for ${name}`)
    for (const size of SIZES) {
      const m = runs[size][name]
      const at = `${name} at ${size}`
      assert.equal(m.commits, p.commits, `${at}: commits`)
      assert.equal(m.puts, atSize(p.puts, size), `${at}: rows put`)
      assert.equal(m.dels, atSize(p.dels, size), `${at}: rows deleted`)
      assert.equal(m.settled, p.settled, `${at}: attempt rows deleted`)
      assert.equal(m.adds, p.commits, `${at}: one attempt row per commit`)
      assert.equal(m.heads, p.commits, `${at}: one head per commit`)
      // the entries changed are those the baseline counts; what the cut adds are marker rows
      assert.equal(m.entries, atSize(BASELINE[name].entries, size), `${at}: entries changed, as act-deltas counts them`)
      assert.equal(m.puts + m.dels, m.entries + m.markers, `${at}: one row per entry and marker (no fragments here)`)
      near(m.bytes, p.bytes[size], `${at}: bytes written`)
      near(m.oneValue, p.oneValue[size], `${at}: bytes the one value writes`)
      assert.ok(m.bytes < m.oneValue, `${at}: fewer bytes than the one value`)
    }
  })
}

test('logical: send, receive, trust, show, latch, tick-idle and resume write the same rows and bytes at every size', () => {
  for (const name of ['send', 'receive', 'report-accepted', 'receive-receipt', 'trust', 'set-class-same', 'show', 'latch', 'tick-idle', 'resume-idle', 'resume-held']) {
    const [first, ...rest] = SIZES.map((size) => runs[size][name])
    for (const m of rest) {
      assert.deepEqual([m.puts, m.dels, m.settled, m.bytes], [first.puts, first.dels, first.settled, first.bytes], name)
    }
  }
})

test('logical: after every commit of a history (a hub that met and talked to 8 persons, then every scenario), the cold load of a fresh opening equals the engine\'s snapshot', () => {
  // the hub's commits while the stock was built (each followed by a cold load), and those of the scenarios
  assert.deepEqual(history.differed, [])
  assert.ok(history.loads > 8 * 8, `cold loads while building: ${history.loads}`)
  assert.ok(history.scenarioLoads >= history.commits, 'a cold load after each scenario commit (and after its setup acts)')
  assert.ok(history.commits >= 30, `scenario commits checked: ${history.commits}`)
})
