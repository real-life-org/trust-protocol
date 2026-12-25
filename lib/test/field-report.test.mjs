#!/usr/bin/env node
// The report for the field (src/field-report.ts): fixed names and numbers, nothing of the state's contents.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { decodeState, fieldReport, LIBRARY_VERSION, REPORT_DUTY_KINDS, REPORT_INVARIANTS, REPORT_PAIR_STATES } from '../dist/index.js'
import { stateViolations } from '../dist/invariants.js'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { HOUR, begins, read } from './fixtures/begin-bench.mjs'

/** every string in `x`, keys included */
const strings = (x, out = new Set()) => {
  if (typeof x === 'string') out.add(x)
  else if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (!Array.isArray(x)) out.add(k); strings(v, out) }
  return out
}
/** the words a report may hold: its own member names and the fixed lists */
const WORDS = new Set([
  'library', 'codec', 'state', 'recognition', 'counts', 'violations', 'invariant', 'count', 'pending', 'active', 'other',
  'contacts', 'relationships', 'relationshipsOfSeveral', 'tuples', 'groups', 'outbox', 'effects', 'acksUnsent', 'answersDue', 'duties', 'prompts', 'rotations', 'pairs',
  ...REPORT_DUTY_KINDS, ...REPORT_PAIR_STATES, ...REPORT_INVARIANTS, LIBRARY_VERSION,
])
/** Holds a report against the state it was made from: every string in it is a fixed word, every other leaf a
 *  count, and nothing the state holds as a string of some length is in its text. */
function withoutContents (report, state, what) {
  for (const s of strings(report)) assert.ok(WORDS.has(s), `${what}: "${s}" is no fixed word of a report`)
  const leaves = (x) => (x !== null && typeof x === 'object' ? Object.values(x).flatMap(leaves) : [x])
  for (const l of leaves(report)) assert.ok(typeof l === 'string' || (Number.isSafeInteger(l) && l >= 0), `${what}: ${String(l)} is neither a word nor a count`)
  const text = JSON.stringify(report)
  for (const s of strings(state)) if (s.length >= 8 && !WORDS.has(s)) assert.equal(text.includes(s), false, `${what}: the report holds "${s.slice(0, 24)}" of the state`)
}

/** A stock of the published library as this library reads it: migrated, the start pending. */
const decoded = async (p) => decodeState(JSON.stringify(await read(p)))

/** the states of both people of a scenario (a stock of the published library), before the start and after it */
async function states (name) {
  const { w } = await SCENARIOS[name]()
  const out = []
  for (const p of w.both) out.push([`${name} ${p.name} before`, await decoded(p)])
  let t = T1 + HOUR
  for (const p of w.both) await begins(p, t += 1000, `${name}: ${p.name}`)
  for (const p of w.both) out.push([`${name} ${p.name} begun`, await read(p)])
  return out
}

test('field-report: the version it names is the package\'s', () => {
  assert.equal(LIBRARY_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
})

test('field-report: every invariant the library names in a violation is a word of the report (none is counted as "other" unknown to it)', () => {
  const named = new Set()
  const scan = (dir) => { for (const f of readdirSync(dir, { withFileTypes: true })) { if (f.isDirectory()) scan(new URL(`${f.name}/`, dir)); else if (f.name.endsWith('.ts')) for (const m of readFileSync(new URL(f.name, dir), 'utf8').matchAll(/invariant: '([^']+)'/g)) named.add(m[1]) } }
  scan(new URL('../src/', import.meta.url))
  assert.ok(named.size > 10)
  assert.deepEqual([...named].filter((n) => !REPORT_INVARIANTS.includes(n)), [])
})

test('field-report: over the states of the recognition scenarios, before and after the start — only fixed words and counts, nothing of the state; the phase, the formats and the counts are the state\'s; the same state gives the same report, and the state is not written', { timeout: 600_000 }, async () => {
  let active = 0, several = 0
  for (const name of ['flow-open', 'chain-closed', 'chain-of-three', 'chain-key-gone']) {
    for (const [what, state] of await states(name)) {
      const before = JSON.stringify(state)
      const r = fieldReport(state)
      withoutContents(r, state, what)
      assert.deepEqual(fieldReport(structuredClone(state)), r, `${what}: the same again`)
      assert.equal(JSON.stringify(state), before, `${what}: the state is as it was`)
      const rels = Object.values(state.relationships)
      assert.deepEqual([r.library, r.codec, r.recognition], [LIBRARY_VERSION, { library: 17, state: state.codec }, state.recognition.phase], what)
      assert.deepEqual([r.counts.contacts, r.counts.relationships, r.counts.tuples, r.counts.outbox, r.counts.effects], [Object.keys(state.contacts).length, rels.length, rels.reduce((n, x) => n + x.tuples.length, 0), Object.keys(state.outbox).length, Object.keys(state.effects).length], what)
      assert.equal(Object.values(r.counts.duties).reduce((n, x) => n + x, 0), Object.keys(state.duties).length, `${what}: every duty counted once`)
      assert.equal(Object.hasOwn(r.counts, 'pairs'), r.recognition === 'active', `${what}: the pairs exactly with the register`)
      if (r.recognition === 'active') { active++; assert.equal(Object.values(r.counts.pairs).reduce((n, x) => n + x, 0), Object.keys(state.recognition.register.pairs).length, what) }
      several += r.counts.relationshipsOfSeveral
      assert.deepEqual(r.violations, [], what)
    }
  }
  assert.ok(active >= 4 && several >= 1, 'the scenarios reach a register and a relationship of several tuples')
})

test('field-report: what the state names by its data is counted under a fixed word — a duty of a kind this version does not know, a broken rule (its name and how often, never its detail), acknowledgements unsent and answers due', async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const state = await decoded(w.A)
  // a duty of another version: its kind is data
  state.duties['secret-duty-id-0001'] = { kind: 'kind-from-elsewhere-with-a-name', v: 9, id: 'secret-duty-id-0001', note: 'private-note-of-the-duty' }
  // a block that names no relationship: a broken rule whose detail names the id
  state.messages.blocked = [...state.messages.blocked, 'relationship-id-that-is-private', 'another-private-relationship-id']
  const violations = stateViolations(state)
  assert.ok(violations.some((v) => v.detail.includes('relationship-id-that-is-private')), 'the detail names the id')
  const r = fieldReport(state)
  withoutContents(r, state, 'rewritten')
  assert.equal(r.counts.duties.other, 1)
  assert.deepEqual(r.violations.find((v) => v.invariant === 'messages'), { invariant: 'messages', count: 2 })
  assert.equal(r.violations.reduce((n, v) => n + v.count, 0), violations.length, 'every violation counted once')
  // acknowledgements: over a state that keeps some
  const acks = Object.values(state.effects).flatMap((e) => (e.ack ? [e.ack] : []))
  assert.ok(acks.length > 0)
  assert.equal(r.counts.acksUnsent, acks.filter((a) => a.sent !== true).length)
  const oneSent = structuredClone(state)
  Object.assign(Object.values(oneSent.effects).find((e) => e.ack && e.ack.sent !== true).ack, { sent: true, sentBy: 'accepted' })
  assert.equal(fieldReport(oneSent).counts.acksUnsent, r.counts.acksUnsent - 1, 'a sent one is not counted')
  const withDue = structuredClone(state)
  const a = Object.values(withDue.effects).find((e) => e.ack).ack
  a.answers = 2; a.due = [{ n: 1, via: { domain: 'private-domain.example', nonce: 'private-nonce-of-a-line' } }, { n: 2 }]
  const d = fieldReport(withDue)
  withoutContents(d, withDue, 'with answers due')
  assert.equal(d.counts.answersDue, r.counts.answersDue + 2)
})

test('field-report: the lists of fixed words cannot be changed by who imports them — each is frozen, and a report names the same duty kinds, pair states and invariants whatever was tried on them', () => {
  for (const list of [REPORT_DUTY_KINDS, REPORT_PAIR_STATES, REPORT_INVARIANTS]) {
    assert.ok(Object.isFrozen(list))
    assert.throws(() => list.pop(), TypeError)
    assert.throws(() => { list[0] = 'changed' }, TypeError)
  }
  // (said here, not read from the lists)
  assert.deepEqual([...REPORT_DUTY_KINDS], ['reissue-mapping', 'class-on', 'profile', 'continuity', 'merge', 'intro-ack', 'rotation'])
  assert.deepEqual([...REPORT_PAIR_STATES], ['none', 'hit', 'sent', 'united', 'moot', 'dormant', 'lapsed'])
  assert.equal(REPORT_INVARIANTS.length, 26)
})
