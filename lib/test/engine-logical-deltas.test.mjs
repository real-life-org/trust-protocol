// What the logical rows test format (src/engine-logical.ts) writes per kind of act, on the scenarios of
// delta-stock.mjs with the hub over the format: per scenario the rows of the cut put and deleted, the attempt rows
// deleted and added, the head, and the bytes of the whole request as the port measures them, beside the bytes the
// one value writes for the same commits (the canonical text of each next state). The entries changed are held to
// the baselines of act-deltas.test.mjs (act-deltas-baseline.mjs): what the cut adds to them are the marker rows of
// maps that become empty or stop being empty.
//
// And restarts: a history built through the engine (a hub that meets and talks to 8 persons) and every scenario on
// it, each commit followed by a cold load of the stock by a fresh opening, which must equal the engine's snapshot;
// in both forms of the row keys (rows-key.ts).
//
// LOGICAL_DELTAS_PRINT=1 prints the table per scenario and size.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { BASELINE } from './act-deltas-baseline.mjs'
import { diff } from '../dist/rows-diff.js'
import { CUT } from '../dist/rows-cut.js'
import { FORMS } from './rows-logical-fixture.mjs'

const SIZES = [5, 20]
const PRINT = process.env.LOGICAL_DELTAS_PRINT === '1'
const KEYS = new Map(CUT.map((p) => [p.tag, p.kind === 'map' ? 1 : p.kind === 'map2' ? 2 : 0]))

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
  for (const keyForm of FORMS) for await (const s of stocks([8], { logical: true, checkLoads: true, keyForm })) {
    history.loads += s.loads.loads
    history.differed.push(...s.loads.differed.map((d) => `${keyForm} ${d}`))
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const commits = await run({ ...s, logical: true, checkLoads: true, keyForm })
      history.commits += commits.length
      history.scenarioLoads = (history.scenarioLoads ?? 0) + commits.loads.loads
      history.differed.push(...commits.loads.differed.map((d) => `${keyForm} ${name} ${d}`))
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
 * the bytes of the requests (keys of 34 characters, KEY_FORM; each value with its envelope) and of the one value's
 * texts, per size (within 5 %). Every commit adds its attempt row
 * and writes the head.
 */
const PINS = {
  send: { commits: 1, puts: 4, dels: 0, settled: 0, bytes: { 5: 2391, 20: 2391 }, oneValue: { 5: 377374, 20: 1524252 } },
  // the inbox was empty: its marker goes
  receive: { commits: 1, puts: 6, dels: 1, settled: 0, bytes: { 5: 2768, 20: 2768 }, oneValue: { 5: 377372, 20: 1524250 } },
  'report-accepted': { commits: 1, puts: 3, dels: 0, settled: 1, bytes: { 5: 1904, 20: 1904 }, oneValue: { 5: 377418, 20: 1524296 } },
  'receive-receipt': { commits: 1, puts: 4, dels: 0, settled: 1, bytes: { 5: 2132, 20: 2132 }, oneValue: { 5: 377562, 20: 1524440 } },
  // the duties were empty: their marker goes
  trust: { commits: 1, puts: 5, dels: 1, settled: 0, bytes: { 5: 1671, 20: 1671 }, oneValue: { 5: 376157, 20: 1523035 } },
  // the contact rebuilt equal is not written: equal text, no row
  'set-class-same': { commits: 1, puts: 3, dels: 0, settled: 0, bytes: { 5: 648, 20: 648 }, oneValue: { 5: 375714, 20: 1522592 } },
  // register.labels is one value row over every own pair label: its bytes grow with the stock
  show: { commits: 1, puts: 7, dels: 1, settled: 0, bytes: { 5: 4018, 20: 4843 }, oneValue: { 5: 378392, 20: 1525270 } },
  // the hub's eighteen commits; whole arrays over every contact (register.labels, entryOrder.heads, messages.ready)
  // and the recognition register's facts grow with the stock
  encounter: { commits: 18, puts: 72, dels: 3, settled: 17, bytes: { 5: 268901, 20: 274727 }, oneValue: { 5: 7745992, 20: 27962166 } },
  latch: { commits: 1, puts: 3, dels: 1, settled: 1, bytes: { 5: 557, 20: 557 }, oneValue: { 5: 376744, 20: 1523621 } },
  'tick-idle': { commits: 1, puts: 2, dels: 0, settled: 0, bytes: { 5: 387, 20: 387 }, oneValue: { 5: 375534, 20: 1522412 } },
  // everything past its retention: one row deleted per entry; the relationships whose tuples change are put whole
  'tick-expire': { commits: 1, puts: { 5: 12, 20: 27 }, dels: { 5: 90, 20: 360 }, settled: 0, bytes: { 5: 58278, 20: 230223 }, oneValue: { 5: 82110, 20: 325082 } },
  'resume-idle': { commits: 1, puts: 2, dels: 0, settled: 0, bytes: { 5: 387, 20: 387 }, oneValue: { 5: 375534, 20: 1522412 } },
  'resume-held': { commits: 1, puts: 2, dels: 0, settled: 1, bytes: { 5: 423, 20: 423 }, oneValue: { 5: 377359, 20: 1524237 } },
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

test('logical: send, receive, trust, latch, tick-idle and resume write the same rows and bytes at every size', () => {
  for (const name of ['send', 'receive', 'report-accepted', 'receive-receipt', 'trust', 'set-class-same', 'latch', 'tick-idle', 'resume-idle', 'resume-held']) {
    const [first, ...rest] = SIZES.map((size) => runs[size][name])
    for (const m of rest) {
      assert.deepEqual([m.puts, m.dels, m.settled, m.bytes], [first.puts, first.dels, first.settled, first.bytes], name)
    }
  }
})

test('logical: after every commit of a history (a hub that met and talked to 8 persons, then every scenario), the cold load of a fresh opening equals the engine\'s snapshot', () => {
  // the hub's commits while the stock was built (each followed by a cold load), and those of the scenarios
  assert.deepEqual(history.differed, [])
  assert.ok(history.loads > 2 * 8 * 8, `cold loads while building: ${history.loads}`)
  assert.ok(history.scenarioLoads >= history.commits, 'a cold load after each scenario commit (and after its setup acts)')
  assert.ok(history.commits >= 60, `scenario commits checked: ${history.commits}`)
})
