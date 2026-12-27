// How much work the cut says it does (rows-cut.ts `cutPieces`, util-turn.ts): every entry a stock may hold any number of
// counts, whatever kind of part it stands in, so who cuts in turns lets the event loop turn over any of them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeState } from '../dist/codec.js'
import { cut, cutPieces } from '../dist/rows-cut.js'
import { TURN_WORK, inTurns } from '../dist/util-turn.js'

const N = 25_000, LENGTH = 52
const name = (p, i) => p + String(i).padStart(LENGTH - p.length, '0')
const names = (p, n = N) => Array.from({ length: n }, (_, i) => name(p, i))
const record = (keys, of) => Object.fromEntries(keys.map((k, i) => [k, of(k, i)]))
const base = decodeState(((j) => j.state ?? j)(JSON.parse(readFileSync(new URL('./fixtures/state-v17-transport.json', import.meta.url)))))
/** the base with the recognition register active, `more` in its facts and its lists of pairs at rest */
const facts = (more = {}, rest = {}) => ({ ...base, recognition: { phase: 'active', anchors: {}, register: { pairs: {}, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [], ...more }, rest: { dormant: [], lapsed: [], awake: [], ...rest }, old: 0 } } })

/** the steps of the cut and the work they say */
function measured (state) {
  let steps = 0, work = 0
  for (const g = cutPieces(state); ;) { const x = g.next(); if (x.done) return { steps, work, rows: x.value.length }; assert.ok(Number.isSafeInteger(x.value) && x.value >= 0); steps++; work += x.value }
}
/** how often `inTurns` let the event loop turn: each time by a message channel of its own (util-turn.ts `turn`) */
async function turns (state) {
  const own = globalThis.MessageChannel
  let n = 0
  globalThis.MessageChannel = class extends own { constructor () { super(); n++ } }
  try { return { rows: (await inTurns(cutPieces(state))).length, n } } finally { globalThis.MessageChannel = own }
}

/** [what grows, the state with N of it, the state without, the work of one: the characters of its name as the list or the
 *  record is read, of its key (but of a map, whose texts alone count) and of its text] */
const GROWS = [
  ['a chain: register.labels', { ...base, register: { ...base.register, labels: names('l') } }, { ...base, register: { ...base.register, labels: [] } }, LENGTH + LENGTH + (LENGTH + 2)],
  ['a set: messages.ready', { ...base, messages: { ...base.messages, ready: names('r') } }, { ...base, messages: { ...base.messages, ready: [] } }, LENGTH + LENGTH + 'true'.length],
  ['flags: the pairs at rest', facts({}, { dormant: names('d') }), facts(), LENGTH + LENGTH + '{"awake":false,"dormant":true,"lapsed":false}'.length],
  ['the facts of recognition by tuple', facts({ tuples: names('t') }), facts(), LENGTH + LENGTH + '{"gone":false,"held":true}'.length],
  ['the facts of recognition by pair', facts({ acknowledged: names('p') }), facts(), LENGTH + LENGTH + '{"acknowledged":true,"united":false}'.length],
  ['the facts of recognition: a record', facts({ probes: record(names('q'), (_, i) => [name('c', i)]) }), facts(), LENGTH + LENGTH + `{"gone":false,"held":false,"probes":["${name('c', 0)}"]}`.length],
  ['a map of maps with empty ones inside: messages.records', { ...base, messages: { ...base.messages, records: record(names('m'), () => ({})) } }, { ...base, messages: { ...base.messages, records: {} } }, LENGTH],
  ['a map: addresses.keys', { ...base, addresses: { ...base.addresses, keys: record(names('k'), () => ({ label: 'x'.repeat(LENGTH), lastShown: 1 })) } }, { ...base, addresses: { ...base.addresses, keys: {} } }, JSON.stringify({ label: 'x'.repeat(LENGTH), lastShown: 1 }).length],
]
for (const [what, many, few, each] of GROWS) test(`the work of the cut grows with ${what}: a step for each entry, its names and its text as work, and a turn of the event loop for each TURN_WORK`, { timeout: 120_000 }, async (t) => {
  const a = measured(few), b = measured(many), { n, rows } = await turns(many)
  t.diagnostic(JSON.stringify({ rows: b.rows, steps: [a.steps, b.steps], work: [a.work, b.work], turns: n }))
  assert.ok(b.rows - a.rows >= N - 1 && rows === b.rows)
  assert.ok(b.steps - a.steps >= N - 1, `${b.steps - a.steps} steps`)
  // (the first of a chain names no other, and the marker of the empty part is gone)
  assert.ok(Math.abs(b.work - a.work - N * each) <= LENGTH, `${b.work - a.work} of work for ${N * each}`)
  // between two turns TURN_WORK is done, and at most one step more: the largest is a whole list read
  assert.ok(n >= 1 && (n + 1) * (TURN_WORK + N * LENGTH) > b.work, `${n} turns for ${b.work}`)
})

test('a list is work when it is read, before its first row; a value is work by its text', () => {
  const labels = names('l'), g = cutPieces({ ...base, register: { ...base.register, labels } }), most = Math.max(...g)
  assert.equal(most, N * LENGTH)
  const surfaced = [name('s', 1).repeat(5000)]
  assert.equal(Math.max(...cutPieces({ ...base, joining: { ...base.joining, surfaced } })), JSON.stringify(surfaced).length)
  assert.equal(cut(base).length, measured(base).rows)
})
