#!/usr/bin/env node
// The check of how a scenario ends (test/fixtures/recognition-ends.mjs) holds each person against what is
// written out for it. Here it is held itself: a right end passes, and an end falsified in one place fails
// at that place. Each falsification is one a weaker check let pass: a count that fits, two holders that lost
// the same thing, a scenario taken out of the check as a whole.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, contactIds, carry, begins, opened } from './fixtures/begin-bench.mjs'
import { assertEnd, ENDS } from './fixtures/recognition-ends.mjs'

/** The scenario with both sides begun and everything carried. */
async function ended (name) {
  const { w } = await SCENARIOS[name]()
  let t = name === 'chain-key-gone' ? T1 + 101 * DAY : T1 + HOUR
  const shown0 = { A: await contactIds(w.A), C: await contactIds(w.C) }
  for (const p of w.both) await begins(p, t += 1000, `${name}: ${p.name}`)
  for (let k = 0; k < 6; k++) { for (const p of w.both) await p.holder.tick(t += HOUR); await carry(w.both, t) }
  for (let k = 0; k < 4; k++) { for (const p of w.both) await p.holder.tick(t += DAY); await carry(w.both, t) }
  return { w, shown0, t }
}
/** The state of `p` rewritten by `f` in its store, and the holder opened over it. */
async function rewritten (p, f) {
  const { state, version } = await p.store.read()
  assert.equal((await p.store.commit(version, f(structuredClone(state)))).ok, true)
  p.holder = await opened(p)
}
const fails = (promise, part) => assert.rejects(promise, (e) => { assert.ok(String(e.message).includes(part), `${part} in: ${e.message}`); return true })

test('recognition-ends: the right end of every scenario passes, and the head written for it is the one the rule states from the seeds', { timeout: 600_000 }, async () => {
  for (const name of Object.keys(ENDS)) { const e = await ended(name); await assertEnd(e.w, name, e.shown0) }
})

test('recognition-ends: a person that lost its contact fails, also where a key is gone — A removes its contact C (the regular act) before the check: zero contacts on A is no end of chain-key-gone, nor of chain-closed', { timeout: 300_000 }, async () => {
  for (const name of ['chain-key-gone', 'chain-closed']) {
    const e = await ended(name)
    assert.equal((await e.w.A.holder.act('trust.depart', { contactId: 'C' }, e.t + 1000, { actId: `ends-${name}` })).ok, true)
    await fails(assertEnd(e.w, name, e.shown0), 'A holds these relationships')
  }
})

test('recognition-ends: an unrelated contact that left fails — in chain-of-three A removes D before the check; the two that met again still hold each other as written', { timeout: 300_000 }, async () => {
  const e = await ended('chain-of-three')
  assert.equal((await e.w.A.holder.act('trust.depart', { contactId: 'D' }, e.t + 1000, { actId: 'ends-d' })).ok, true)
  await fails(assertEnd(e.w, 'chain-of-three', e.shown0), 'A holds these relationships')
})

test('recognition-ends: both holders back on one tuple fail — in flow-open both sides are written back to the state before they met again (P alone, no x): the same on both sides, and not the end', { timeout: 300_000 }, async () => {
  const e = await ended('flow-open')
  for (const p of e.w.both) {
    await rewritten(p, (s) => {
      const x = p.sides.x.label
      for (const r of Object.values(s.relationships)) { r.tuples = r.tuples.filter((t) => t.ownPairLabel !== x); if (r.activeHead === x) r.activeHead = r.tuples[0]?.ownPairLabel ?? r.activeHead }
      return s
    })
  }
  await fails(assertEnd(e.w, 'flow-open', e.shown0), 'holds these relationships')
})

test('recognition-ends: the other person shown twice fails — in flow-open A\'s contact view shows C and C-x again, with the relationships as they should be', { timeout: 300_000 }, async () => {
  const e = await ended('flow-open')
  const real = e.w.A.holder
  const [c] = await real.contacts()
  e.w.A.holder = Object.create(real, { contacts: { value: async () => [c, { ...c, id: 'C-x' }] } })
  await fails(assertEnd(e.w, 'flow-open', e.shown0), 'A shows these contacts')
})

test('recognition-ends: two contacts that show each other\'s relationship fail — in chain-of-three A\'s view names under C the relationship of D and under D the one of C; the stored state and every count are as they should be', { timeout: 300_000 }, async () => {
  const e = await ended('chain-of-three')
  const real = e.w.A.holder
  const cs = await real.contacts()
  const c = cs.find((x) => x.id === 'C'), d = cs.find((x) => x.id === 'D')
  assert.ok(c && d && c.relationships.length === 1 && d.relationships.length === 1)
  // (the counts the earlier check compared stay: each contact still names one relationship)
  e.w.A.holder = Object.create(real, { contacts: { value: async () => [{ ...c, relationships: [{ ...d.relationships[0], tuples: c.relationships[0].tuples }] }, { ...d, relationships: [{ ...c.relationships[0], tuples: d.relationships[0].tuples }] }] } })
  await fails(assertEnd(e.w, 'chain-of-three', e.shown0), 'A shows the other person once')
})

test('recognition-ends: a head that is not the one the rule states fails — the table names another head for chain-closed, and both holders lead it', { timeout: 300_000 }, async () => {
  const e = await ended('chain-closed')
  const was = ENDS['chain-closed'].head
  ENDS['chain-closed'].head = 'x'
  try { await fails(assertEnd(e.w, 'chain-closed', e.shown0), 'the head the table names is the one the rule states') } finally { ENDS['chain-closed'].head = was }
})
