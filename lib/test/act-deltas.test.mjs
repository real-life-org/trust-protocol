// Baselines for the holder state as rows (step 1 of the fine sketch "the holder state as rows", section 12.10):
// what each kind of act changes in the state, entry by entry, on the engine as it is, and how large the entries
// are. Measured at the engine's persistence seam (delta-stock.mjs) over the logical cut of state-delta.mjs:
// per commit, the entries added, removed and changed, and those rebuilt equal (a new object with the same
// canonical bytes), against the state the act read.
//
// Stocks: one hub that met 5, 20 and 30 persons through the whole encounter ceremony and exchanged a message
// each way with each (the largest size is 30, not 60: building the stock encodes the whole state on every
// commit and 60 contacts alone take about 30 s; measure-act-deltas.mjs prints the same tables for any size);
// and a hub that keeps the recognition register (`recognition.begin` before its first contact) at 5 and 20.
//
// The pins are today's numbers. What a later format must keep: the rows touched and the entries changed by
// send, receive, trust and show do not grow with the stock. Lines marked `// baseline: grows with the stock
// today` are what the later work is to bring down; flip them when it does. Bytes are pinned within 5 %.
//
// ACT_DELTAS_PRINT=1 prints the table per scenario and size.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { CODEC, decodeState, encodeState } from '../dist/codec.js'
import { emptyState } from '../dist/state.js'
import { openTuple } from '../dist/trust/continuity.js'
import { stocks, SCENARIOS } from './delta-stock.mjs'
import { INVENTORY, unclassified, stateDelta, summarize, largestEntries, bytesOf } from './state-delta.mjs'

const SIZES = [5, 20, 30]
const R_SIZES = [5, 20]
const PRINT = process.env.ACT_DELTAS_PRINT === '1'

/** per series and size: the summary of every scenario, the largest entries, the hub's state */
const runs = { plain: {}, recognition: {} }

// the setup runs at the top level, before any test is registered: node:test of Node 20.0.0 never runs a `before`
// hook at the top level of a file (20.0 is the smallest version the package names)
{
  for (const [series, sizes, recognition] of [['plain', SIZES, false], ['recognition', R_SIZES, true]]) {
    for await (const s of stocks(sizes, { recognition })) {
      const scenarios = {}
      for (const [name, run] of Object.entries(SCENARIOS)) scenarios[name] = summarize(await run(s))
      runs[series][s.size] = { scenarios, largest: largestEntries(s.hub), hub: s.hub, kept: s.kept }
    }
  }
  if (PRINT) {
    for (const [series, bySize] of Object.entries(runs)) {
      for (const [size, r] of Object.entries(bySize)) {
        console.log(`\n${series}, ${size} contacts\n| scenario | commits | state bytes | bytes changed | entries changed | rebuilt equal |\n|---|---:|---:|---:|---:|---:|`)
        for (const [name, m] of Object.entries(r.scenarios)) console.log(`| ${name} | ${m.commits} | ${m.stateBytes} | ${m.bytesChanged} | ${m.entriesChanged} | ${m.rebuiltEqual} |`)
      }
    }
  }
}

// ── the inventory ──────────────────────────────────────────────────────

const FIXTURES = readdirSync(new URL('./fixtures/', import.meta.url)).filter((f) => /^state-v[0-9]+.*\.json$/.test(f)).sort()
/** fixtures `decodeState` refuses, with the code it refuses them by (a Type URI in a form before Delivery 0.84) */
const REFUSED_FIXTURES = { 'state-v3-lib-0.8.json': 'codec-type-uri' }

test('the inventory classifies every part of the empty state, of every fixture as decoded, and of the stocks', () => {
  assert.deepEqual(unclassified(emptyState(CODEC)), [])
  for (const f of FIXTURES) {
    const text = readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8')
    // the one fixture today's codec refuses has no state to classify; any other fixture must decode
    if (Object.hasOwn(REFUSED_FIXTURES, f)) {
      assert.throws(() => decodeState(text), (e) => e.code === REFUSED_FIXTURES[f], f)
      continue
    }
    assert.deepEqual(unclassified(decodeState(text)), [], f)
  }
  for (const f of Object.keys(REFUSED_FIXTURES)) assert.ok(FIXTURES.includes(f), `${f} is named as refused and is no fixture`)
  for (const bySize of Object.values(runs)) for (const r of Object.values(bySize)) assert.deepEqual(unclassified(r.hub), [])
  // the richest fixture holds the optional register
  assert.ok(INVENTORY.some((r) => r.path.startsWith('recognition.')))
})

test('a part the inventory does not know is named: a new field at the root, in a wrapper, in the register', () => {
  const s = emptyState(CODEC)
  assert.deepEqual(unclassified({ ...s, extra: 1 }), ['extra'])
  assert.deepEqual(unclassified({ ...s, messages: { ...s.messages, extra: {} } }), ['messages.extra'])
  assert.deepEqual(unclassified({ ...s, recognition: { phase: 'active', anchors: {}, register: { facts: {}, rest: {}, pairs: {}, old: false, more: [] } } }), ['recognition.register.more'])
  // a wrapper that is not an object is not walked into: it is named
  assert.deepEqual(unclassified({ ...s, own: [] }), ['own'])
})

test('stateDelta counts by identity first, then by canonical bytes: added, removed, changed, rebuilt equal; map2 per inner entry', () => {
  const a = emptyState(CODEC)
  const keep = { id: 'k', v: 1 }
  a.contacts = { k: keep, gone: { id: 'gone' }, same: { id: 'same', v: [1] }, diff: { id: 'diff', v: 1 } }
  a.messages.records = { t: { m1: { bodyDigest: 'd', sentAt: 1 }, m2: { bodyDigest: 'e', sentAt: 2 } } }
  const b = { ...a, contacts: { k: keep, same: { id: 'same', v: [1] }, diff: { id: 'diff', v: 2 }, fresh: { id: 'fresh' } }, messages: { ...a.messages, records: { t: { m1: a.messages.records.t.m1 }, u: { m3: { bodyDigest: 'f', sentAt: 3 } } } } }
  const d = stateDelta(a, b)
  assert.deepEqual(Object.keys(d).sort(), ['contacts', 'messages.records'])
  assert.deepEqual([d.contacts.added, d.contacts.removed, d.contacts.changed, d.contacts.rebuiltEqual], [1, 1, 1, 1])
  assert.equal(d.contacts.addedBytes, bytesOf({ id: 'fresh' }))
  assert.equal(d.contacts.changedBytes, bytesOf({ id: 'diff', v: 2 }))
  assert.equal(d.contacts.rebuiltBytes, bytesOf({ id: 'same', v: [1] }))
  assert.deepEqual([d['messages.records'].added, d['messages.records'].removed, d['messages.records'].changed], [1, 1, 0])
  // a container that is the same object is not looked into; a scalar compares by value
  assert.deepEqual(stateDelta(a, { ...a, commitSeq: '1' }), { commitSeq: { added: 0, removed: 0, changed: 1, rebuiltEqual: 0, addedBytes: 0, removedBytes: 0, changedBytes: 3, rebuiltBytes: 0 } })
  // a value row rebuilt with equal bytes
  assert.equal(stateDelta(a, { ...a, messages: { ...a.messages, ready: [...a.messages.ready] } })['messages.ready'].rebuiltEqual, 1)
})

// ── per act: what a commit changes ─────────────────────────────────────

const BASE = ['commitSeq', 'lastWhen']
/**
 * Today's numbers, per scenario: commits, rows touched (an entry added, removed or changed), rows with an entry
 * rebuilt equal, entries changed and rebuilt equal (a number, or per size where it differs), and the bytes of
 * the entries written (per size).
 */
const BASELINE = {
  send: { commits: 1, touched: [...BASE, 'acts', 'outbox'], rebuilt: [], entries: 4, rebuiltEqual: 0, bytes: { 5: 1797, 20: 1797, 30: 1797 } },
  // the effect with the acknowledgement, the inbox entry, the rate, the completion record
  receive: { commits: 1, touched: [...BASE, 'effects', 'messages.inbox', 'messages.rates', 'messages.records'], rebuilt: [], entries: 6, rebuiltEqual: 0, bytes: { 5: 1756, 20: 1756, 30: 1756 } },
  'report-accepted': { commits: 1, touched: [...BASE, 'outbox'], rebuilt: [], entries: 3, rebuiltEqual: 0, bytes: { 5: 1365, 20: 1365, 30: 1365 } },
  'receive-receipt': { commits: 1, touched: [...BASE, 'effects', 'outbox'], rebuilt: [], entries: 4, rebuiltEqual: 0, bytes: { 5: 1458, 20: 1458, 30: 1458 } },
  trust: { commits: 1, touched: [...BASE, 'acts', 'contacts', 'duties'], rebuilt: [], entries: 5, rebuiltEqual: 0, bytes: { 5: 879, 20: 879, 30: 879 } },
  // a new contact object for the setting it has (trust/mapping.ts:444, changeSettings): rebuilt equal
  'set-class-same': { commits: 1, touched: [...BASE, 'acts'], rebuilt: ['contacts'], entries: 3, rebuiltEqual: 1, bytes: { 5: 178, 20: 178, 30: 178 } },
  // register.labels is one array of every own pair label, rewritten whole (identity-state.ts:117)
  show: {
    commits: 1, touched: [...BASE, 'acts', 'addresses.keys', 'register.labels', 'register.pairNonces', 'sharedConnect.enactments'], rebuilt: [], entries: 7, rebuiltEqual: 0,
    bytes: { 5: 3008, 20: 3834, 30: 4384 }, // baseline: grows with the stock today
  },
  // eighteen commits of the hub: the ceremony, the probes, the transport's reports. register.labels,
  // entryOrder.heads (trust/continuity.ts:489) and messages.ready (message/holder.ts:360) are whole arrays over
  // every contact, and the new relationship carries the prior candidates (trust/continuity.ts:459)
  encounter: {
    commits: 18,
    touched: [...BASE, 'acts', 'addresses.keys', 'contacts', 'duties', 'effects', 'encounter.records', 'entryOrder.heads', 'messages.ready', 'openings.count', 'openings.led', 'outbox', 'register.labels', 'register.pairNonces', 'relationships'],
    rebuilt: [], entries: 68, rebuiltEqual: 0,
    bytes: { 5: 260530, 20: 281092, 30: 294792 }, // baseline: grows with the stock today
  },
  latch: { commits: 1, touched: [...BASE, 'encounter.challenges'], rebuilt: [], entries: 3, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // nothing due: a commit of the time alone, the whole state written again
  'tick-idle': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // everything past its retention goes in one commit; the ready marks are filtered into a new equal array
  // (message/holder.ts:380)
  'tick-expire': {
    commits: 1, touched: [...BASE, 'acts', 'effects', 'messages.records', 'outbox', 'relationships'], rebuilt: ['messages.ready'], rebuiltEqual: 1,
    entries: { 5: 97, 20: 382, 30: 572 }, // baseline: grows with the stock today
    bytes: { 5: 54789, 20: 241749, 30: 385264 }, // baseline: grows with the stock today
  },
  'resume-idle': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
  // the held acknowledgement is not offered; resume serialises the whole effect cache twice (engine.ts:1946-1967)
  // and commits the time alone
  'resume-held': { commits: 1, touched: BASE, rebuilt: [], entries: 2, rebuiltEqual: 0, bytes: { 5: 18, 20: 18, 30: 18 } },
}

/** The same with the recognition register, where it differs from the plain hub (sizes 5 and 20). */
const BASELINE_RECOGNITION = {
  // the register's facts and rest are rebuilt by every event the register takes (trust/pair-register.ts:208,
  // settle, and :493): the rest rebuilt equal, the facts once equal and once grown by the new tuple
  encounter: {
    commits: 18,
    touched: [...BASELINE.encounter.touched, 'recognition.anchors', 'recognition.register.facts'],
    rebuilt: ['recognition.register.facts', 'recognition.register.rest'], entries: 73, rebuiltEqual: 4,
    bytes: { 5: 256155, 20: 261974 }, // baseline: grows with the stock today
  },
  'tick-expire': {
    commits: 1, touched: [...BASELINE['tick-expire'].touched, 'recognition.register.facts'], rebuilt: ['messages.ready', 'recognition.register.rest'], rebuiltEqual: 2,
    entries: { 5: 98, 20: 383 }, // baseline: grows with the stock today
    bytes: { 5: 53677, 20: 214297 }, // baseline: grows with the stock today
  },
}

const sorted = (xs) => [...xs].sort()
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= expected * 0.05, `${what}: ${actual} bytes, pinned ${expected} (±5 %)`)
const atSize = (v, size) => (typeof v === 'number' ? v : v[size])

for (const [series, base, sizes] of [['plain', BASELINE, SIZES], ['recognition', { ...BASELINE, ...BASELINE_RECOGNITION }, R_SIZES]]) {
  for (const name of Object.keys(SCENARIOS)) {
    test(`${series}: ${name} — rows touched, entries changed and rebuilt equal, bytes written`, () => {
      const b = base[name]
      assert.ok(b, `no baseline for ${name}`)
      for (const size of sizes) {
        const m = runs[series][size].scenarios[name]
        const at = `${name} at ${size}`
        assert.equal(m.commits, b.commits, `${at}: commits`)
        assert.deepEqual(m.touched, sorted(b.touched), `${at}: rows touched`)
        assert.deepEqual(m.rebuilt, sorted(b.rebuilt), `${at}: rows rebuilt equal`)
        assert.equal(m.entriesChanged, atSize(b.entries, size), `${at}: entries changed`)
        assert.equal(m.rebuiltEqual, atSize(b.rebuiltEqual, size), `${at}: entries rebuilt equal`)
        near(m.bytesChanged, b.bytes[size], `${at}: bytes changed`)
      }
    })
  }
}

test('two keys of an inner map stay apart: (a, b/c) and (a/b, c) are two entries, and a change of either is seen (review 403)', () => {
  const withRecords = (first, second) => decodeState(encodeState({ ...emptyState(CODEC), messages: { ...emptyState(CODEC).messages, records: { a: { 'b/c': { bodyDigest: second, sentAt: 2 } }, 'a/b': { c: { bodyDigest: first, sentAt: 1 } } } } }))
  const s0 = withRecords('first', 'second')
  assert.equal(largestEntries(s0)['messages.records'].count, 2)
  for (const [s1, key, entry] of [[withRecords('first', 'changed'), ['a', 'b/c'], { bodyDigest: 'changed', sentAt: 2 }], [withRecords('changed', 'second'), ['a/b', 'c'], { bodyDigest: 'changed', sentAt: 1 }]]) {
    const d = stateDelta(s0, s1)['messages.records']
    assert.ok(d, `a change of ${JSON.stringify(key)} is seen`)
    assert.equal(d.changed, 1)
    assert.equal(d.changedBytes, bytesOf(entry))
    assert.equal(d.added + d.removed, 0)
    // the other entry: decoded anew, so another object with the same bytes
    assert.equal(d.rebuiltEqual, 1)
    assert.ok(summarize([{ before: s0, next: s1, bytes: 0 }]).touched.includes('messages.records'))
  }
})

test('building a stock keeps none of its commits (each would hold a whole state)', () => {
  for (const bySize of Object.values(runs)) for (const r of Object.values(bySize)) assert.equal(r.kept, 0)
})

test('send, receive, trust and show touch the same rows and change the same number of entries at every size', () => {
  for (const name of ['send', 'receive', 'report-accepted', 'receive-receipt', 'trust', 'show']) {
    const [first, ...rest] = SIZES.map((size) => runs.plain[size].scenarios[name])
    for (const m of rest) {
      assert.deepEqual(m.touched, first.touched, name)
      assert.equal(m.entriesChanged, first.entriesChanged, name)
      assert.equal(m.rebuiltEqual, first.rebuiltEqual, name)
    }
  }
})

test('a commit writes the whole state today: its bytes grow with the stock while the entries changed do not', () => {
  // the number the new format has to reach per commit is `bytes changed`; today every commit writes `state bytes`
  const send = SIZES.map((size) => runs.plain[size].scenarios.send)
  for (let i = 1; i < send.length; i++) assert.ok(send[i].stateBytes > send[i - 1].stateBytes * 1.4, 'the state grows') // baseline: grows with the stock today
  for (const m of send) assert.ok(m.bytesChanged < 2000 && m.stateBytes > 300_000)
})

// ── entry sizes ────────────────────────────────────────────────────────

/** The largest canonical entry per row, in bytes, today (within 5 %). Rows not named are below 100 bytes. */
const LARGEST = {
  plain: {
    5: { relationships: 23328, outbox: 17386, 'encounter.records': 4362, effects: 1651, acts: 1463, contacts: 324, 'register.labels': 276, 'entryOrder.heads': 261, 'messages.ready': 276 },
    20: { relationships: 25593, outbox: 17386, 'encounter.records': 4362, effects: 1651, acts: 1467, contacts: 324, 'register.labels': 1101, 'entryOrder.heads': 1041, 'messages.ready': 1101 },
    30: { relationships: 27103, outbox: 17386, 'encounter.records': 4362, effects: 1651, acts: 1467, contacts: 324, 'register.labels': 1651, 'entryOrder.heads': 1561, 'messages.ready': 1651 },
  },
  recognition: {
    5: { relationships: 22725, outbox: 17386, 'encounter.records': 4362, effects: 1651, acts: 1463, contacts: 324, 'register.labels': 276, 'entryOrder.heads': 261, 'messages.ready': 276, 'recognition.register.facts': 683 },
    20: { relationships: 22725, outbox: 17386, 'encounter.records': 4362, effects: 1651, acts: 1467, contacts: 324, 'register.labels': 1101, 'entryOrder.heads': 1041, 'messages.ready': 1101, 'recognition.register.facts': 2378 },
  },
}
/** the rows whose largest entry grows with the number of contacts today */
const GROWING = {
  // the prior candidates of the earlier rule: every head the holder had when the tuple was opened (trust/continuity.ts:459)
  plain: ['relationships', 'register.labels', 'entryOrder.heads', 'messages.ready'], // baseline: grows with the stock today
  recognition: ['register.labels', 'entryOrder.heads', 'messages.ready', 'recognition.register.facts'], // baseline: grows with the stock today
}

test('the largest entry per row at each size, and which rows grow with the stock', () => {
  for (const [series, bySize] of Object.entries(LARGEST)) {
    for (const [size, rows] of Object.entries(bySize)) {
      const got = runs[series][size].largest
      for (const [path, bytes] of Object.entries(rows)) near(got[path].bytes, bytes, `${series} ${size} ${path}`)
      for (const [path, e] of Object.entries(got)) if (!Object.hasOwn(rows, path)) assert.ok(e.bytes < 100, `${series} ${size} ${path}: ${e.bytes} bytes, not pinned`)
    }
    const sizes = Object.keys(bySize).map(Number).sort((a, b) => a - b)
    const small = runs[series][sizes[0]].largest, large = runs[series][sizes.at(-1)].largest
    const grew = Object.keys(large).filter((p) => small[p] !== undefined && large[p].bytes >= 100 && large[p].bytes > small[p].bytes * 1.05).sort()
    assert.deepEqual(grew, sorted(GROWING[series]), series)
  }
})

test('with the recognition register a relationship does not grow with the stock; without it, it does', () => {
  const r5 = runs.recognition[5].largest.relationships.bytes, r20 = runs.recognition[20].largest.relationships.bytes
  assert.equal(r20, r5, 'the register: no prior candidates in a tuple')
  const p5 = runs.plain[5].largest.relationships.bytes, p30 = runs.plain[30].largest.relationships.bytes
  assert.ok(p30 > p5 + 25 * 140, `without the register the prior candidates grow: ${p5} → ${p30}`) // baseline: grows with the stock today
  // every relationship of the register's hub is the same size, the plain hub's differ by when they were opened
  assert.equal(new Set(Object.values(runs.recognition[20].hub.relationships).map(bytesOf)).size, 1)
})

test('the codec accepts a relationship above 256 KiB (the review\'s boundary witness: six tuples of 300 under one relationship)', () => {
  let s = emptyState(CODEC)
  for (let i = 1; i <= 300; i++) {
    s = openTuple(s, { ownPairLabel: String(i).padStart(52, 'a'), counterpartAnchor: String(i).padStart(56, 'b'), counterpartKeyAgreement: 'x' + i, relId: 'r' + i, contactId: 'c' + i }, 'k' + i, i).state
  }
  const r = s.relationships.r300
  for (let i = 299; i >= 295; i--) { r.tuples.push(...s.relationships['r' + i].tuples); s.relationships['r' + i].tuples = [] }
  const text = encodeState(s)
  const back = decodeState(text)
  const bytes = bytesOf(back.relationships.r300)
  assert.equal(bytes, 275_646)
  assert.ok(bytes > 256 * 1024)
  assert.equal(r.tuples.length, 6)
})
