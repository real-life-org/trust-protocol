#!/usr/bin/env node
// The reading a holder owes after a tuple was opened names the tuple (`for` on the duty): a kept probe the register
// has names for is read against the opened tuples alone, and its other names stand. After a restart nothing is
// remembered of earlier readings, so this is what the first encounter after a start costs. A duty without `for`
// reads everything, as a library before this one does with a duty that has it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { jcs } from '../dist/index.js'
import { continuityTestModule } from '../dist/testing.js'
import { stateViolations } from '../dist/internal.js'
import { readOwed, recognitionDuty } from '../dist/trust/recognition-wire.js'
import { T0, settle, met, person, scanned } from './holder-fixture.mjs'

const DAY = 86_400_000
const FILL = 0xc1
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const holder = (fill) => person(fill, { modules: [continuityTestModule] })
const DUTY = { kind: 'recognition', v: 1, id: 'recognition' }
const dir = mkdtempSync(join(tmpdir(), 'rltp-read-for-'))
let files = 0
/** The state resumed once at `when` in a process of its own (a restart), by this library or the published 0.53.0. */
function restarted (state, when, lib = 'this', withheld = '', then = '') {
  const file = join(dir, `state-${++files}.json`)
  writeFileSync(file, JSON.stringify(state))
  return JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/read-after-restart.mjs', import.meta.url)), file, String(FILL), String(when), lib, withheld, String(then)], { encoding: 'utf8' }))
}
const owing = (s, duty) => ({ ...s, duties: { ...s.duties, recognition: { ...DUTY, ...duty } } })
const withNames = (s, probes) => ({ ...s, recognition: { ...s.recognition, register: { ...s.recognition.register, facts: { ...s.recognition.register.facts, probes } } } })

/** A met three people twice each: six tuples, a probe kept on each, three of them naming the other tuple of the
 *  same person; every name read, no duty. `t`: a time after it. */
let world = null
async function stock () {
  if (world !== null) return world
  const A = await holder(FILL), others = [await holder(0xc2), await holder(0xc3), await holder(0xc4)]
  let t = T0 + 1000
  for (const B of others) { await met(A, B, t); await settle([A, B], [], t += 60_000); await met(A, B, t += 120_000); await settle([A, B], [], t += 60_000) }
  const s = await A.read(), f = s.recognition.register.facts
  assert.deepEqual([Object.keys(s.duties), f.tuples.length, Object.keys(f.probes).length, Object.values(f.probes).filter((n) => n.length === 1).length], [[], 6, 6, 3], 'the stock of the test')
  return (world = { s, f, t: t + 1000, A, others })
}

test('the reading names what it is owed for: the tuples opened join, whatever the order, and a reading of everything stays one', async () => {
  const { s } = await stock()
  const of = (x) => x.duties.recognition
  assert.deepEqual(of(readOwed(s, ['b'])), { ...DUTY, read: true, for: ['b'] })
  assert.deepEqual(of(readOwed(s, [])), { ...DUTY, read: true, for: [] }, 'a hit left unissued: owed, for no tuple')
  assert.deepEqual(of(readOwed(s)), { ...DUTY, read: true }, 'everything')
  // every order of the same openings gives one duty
  const steps = [['b'], ['a', 'c'], [], ['b', 'a']]
  const orders = steps.flatMap((x, i) => steps.flatMap((y, j) => steps.flatMap((z, k) => (new Set([i, j, k]).size === 3 ? [[x, y, z]] : []))))
  for (const order of orders) {
    const all = [...new Set(order.flat())].sort(cmp)
    assert.deepEqual(of(order.reduce((x, labels) => readOwed(x, labels), s)), { ...DUTY, read: true, for: all }, JSON.stringify(order))
    for (let at = 0; at <= order.length; at++) {
      const withAll = [...order.slice(0, at), null, ...order.slice(at)]
      assert.deepEqual(of(withAll.reduce((x, labels) => readOwed(x, labels), s)), { ...DUTY, read: true }, 'everything among them: everything')
    }
  }
  const once = readOwed(s, ['a'])
  assert.equal(readOwed(once, ['a']), once, 'the same again: the state as it is')
  assert.equal(readOwed(once, []), once)
  // a reading that waits, and a hand-over that is due later: owed at once
  assert.deepEqual(of(readOwed(owing(s, { read: true, for: ['a'], dueAt: 5 }), ['b'])), { ...DUTY, read: true, for: ['a', 'b'] })
  assert.deepEqual(of(readOwed(owing(s, { read: true, dueAt: 5 }), ['b'])), { ...DUTY, read: true })
  assert.deepEqual(of(readOwed(owing(s, { dueAt: 5 }), ['b'])), { ...DUTY, read: true, for: ['b'] })
  // a duty of another library under the id is not replaced
  const foreign = owing(s, { v: 2, read: true })
  assert.equal(readOwed(foreign, ['b']), foreign)
})

test('a tuple opened owes a reading for it, and a second one opened before the reading joins', { timeout: 120_000 }, async () => {
  const A = await holder(0xd1), B = await holder(0xd2)
  let t = T0 + 1000
  const first = await scanned(B, A, t), second = await scanned(B, A, t += 1000)
  const labels = async () => Object.values((await A.read()).relationships).flatMap((r) => r.tuples.map((q) => q.ownPairLabel))
  assert.equal((await A.h.receive(first.bundle.envelope, t += 1000)).disposition, 'unique')
  const one = await labels()
  assert.deepEqual((await A.read()).duties.recognition, { ...DUTY, read: true, for: one })
  assert.equal((await A.h.receive(second.bundle.envelope, t += 1000)).disposition, 'unique')
  const two = await labels()
  assert.equal(two.length, 2)
  assert.deepEqual((await A.read()).duties.recognition, { ...DUTY, read: true, for: [...two].sort(cmp) })
  await A.h.resume(t += 1000)
  const s = await A.read()
  assert.equal(s.duties.recognition?.read, undefined, 'read')
  assert.deepEqual(stateViolations(s), [])
})

test('after a restart a reading owed for one tuple reads each kept probe against that tuple, and a reading of everything against every tuple; both leave the same', { timeout: 120_000 }, async () => {
  const { s, f, t } = await stock()
  const x = Object.keys(f.probes).sort(cmp).find((l) => f.probes[l].length === 0)          // a tuple another one's probe names
  const namer = Object.keys(f.probes).find((l) => f.probes[l].includes(x))
  // the names as they stood before `x` was read: nothing names it yet
  const before = withNames(s, { ...f.probes, [namer]: [] })
  const none = restarted(s, t)
  const all = restarted(owing(before, { read: true }), t)
  const one = restarted(owing(before, { read: true, for: [x] }), t)
  assert.deepEqual([one.probes, one.owed, one.duty], [f.probes, Object.keys(f.owed).sort(cmp), all.duty], 'owed for the tuple: the names as a reading of everything leaves them')
  assert.deepEqual(all.probes, f.probes)
  // per kept probe one MAC that names the reading, then one per tuple it is read against
  const P = Object.keys(f.probes).length, T = f.tuples.length
  assert.equal(all.sign - none.sign >= P * (T - 1), true, `everything: every probe against every other tuple (${all.sign - none.sign} MACs)`)
  assert.equal(one.sign - none.sign <= 2 * P + 8, true, `for one tuple: one tuple per probe, beside what the mapping costs (${one.sign - none.sign} MACs)`)
  assert.equal(all.sign - one.sign >= P * (T - 2), true, `the difference is the tuples not opened (${all.sign - one.sign})`)
  // owed for no tuple: nothing is read, the names stand (also the one that lags: it is not this reading's)
  const nothing = restarted(owing(before, { read: true, for: [] }), t)
  assert.deepEqual([nothing.probes, nothing.duty], [before.recognition.register.facts.probes, null])
  assert.equal(nothing.sign - none.sign <= 4, true, `for no tuple: no probe is read (${nothing.sign - none.sign} MACs)`)
})

test('a name the register holds for a tuple a reading is owed for is read again, not kept: a probe that does not name it loses it', { timeout: 120_000 }, async () => {
  const { s, f, t } = await stock()
  const [on, other] = Object.keys(f.probes).sort(cmp).filter((l) => f.probes[l].length === 0)
  // the register claims the probe on `on` names `other`; its bytes do not
  const wrong = withNames(s, { ...f.probes, [on]: [other] })
  assert.deepEqual(restarted(owing(wrong, { read: true, for: [other] }), t).probes, f.probes, 'owed for it: read from the bytes')
  assert.deepEqual(restarted(owing(wrong, { read: true }), t).probes, f.probes, 'everything: the same')
  assert.deepEqual(restarted(owing(wrong, { read: true, for: [on] }), t).probes[on], [other], 'owed for another tuple: the name stands')
})

test('a probe the register has no names for is read against every tuple, whatever the reading is owed for', { timeout: 120_000 }, async () => {
  const { s, f, t } = await stock()
  const namer = Object.keys(f.probes).find((l) => f.probes[l].length === 1)
  const { [namer]: _, ...rest } = f.probes
  for (const owed of [[], [namer], [f.probes[namer][0]]]) assert.deepEqual(restarted(owing(withNames(s, rest), { read: true, for: owed }), t).probes, f.probes, JSON.stringify(owed))
})

test('a library that does not know what a reading is owed for reads everything and ends the duty; a duty without it is read by this one as before', { timeout: 120_000 }, async () => {
  const { s, f, t } = await stock()
  const x = Object.keys(f.probes).sort(cmp).find((l) => f.probes[l].length === 0)
  const namer = Object.keys(f.probes).find((l) => f.probes[l].includes(x))
  const before = withNames(s, { ...f.probes, [namer]: [] })
  // the duty stood across the restart with `for`, and the published library opens the state
  const old = restarted(owing(before, { read: true, for: [x] }), t, '0.53')
  assert.deepEqual([old.probes, old.owed, old.duty], [f.probes, Object.keys(f.owed).sort(cmp), null])
  // owed for a tuple that is not the one opened: this library leaves the lagging name, the published one reads all
  const other = Object.keys(f.probes).sort(cmp).find((l) => l !== x && l !== namer)
  assert.deepEqual(restarted(owing(before, { read: true, for: [other] }), t, '0.53').probes, f.probes)
  // a reading that waits stands for the published library until its time, then it reads everything
  const waiting = owing(before, { read: true, for: [x], dueAt: t + DAY })
  assert.deepEqual(restarted(waiting, t, '0.53').duty, waiting.duties.recognition)
  const late = restarted(waiting, t + DAY, '0.53')
  assert.deepEqual([late.probes, late.duty], [f.probes, null])
  // and the duty the published library writes, which names no tuple
  assert.deepEqual(restarted(owing(before, { read: true }), t).probes, f.probes)
  // a `for` that is no list of names is read as none: everything
  for (const bad of ['x', [1], { a: 1 }, null]) assert.deepEqual(restarted(owing(before, { read: true, for: bad }), t).probes, f.probes, JSON.stringify(bad))
})

test('the reading that was prepared is taken only on the names and the tuples it was prepared on, and what it is owed for stays with the duty', async () => {
  const { s, f, t } = await stock()
  const x = Object.keys(f.probes).sort(cmp).find((l) => f.probes[l].length === 0)
  const state = owing(s, { read: true, for: [x] })
  const duty = recognitionDuty(10n ** 18n - 1n)
  const probes = Object.fromEntries(Object.values(s.relationships).flatMap((r) => r.tuples).filter((q) => q.probeIn.kept).map((q) => [q.ownPairLabel, q.probeIn.kept.probe]))
  const prep = (more) => ({ prepared: { value: { anchors: {}, read: { event: { kind: 'read', names: f.probes }, issued: [], probes, basis: f.probes, against: [x], unread: false, ...more }, sends: [] } } })
  const again = [{ ...DUTY, read: true, for: [x] }]
  const fits = duty.apply(state, state.duties.recognition, prep({}), t)
  assert.deepEqual([fits.duties ?? [], jcs(fits.state.recognition)], [[], jcs(s.recognition)], 'as prepared: taken, the duty ends')
  const namer = Object.keys(f.probes).find((l) => f.probes[l].length === 1)
  for (const [name, more] of [
    ['other names than the register holds', { basis: { ...f.probes, [namer]: [] } }],
    ['names for a probe the register has none for', { basis: { ...f.probes, 'pair/none': [] } }],
    ['other tuples than are opened', { against: [] }],
    ['everything', { against: null }],
  ]) {
    const r = duty.apply(state, state.duties.recognition, prep(more), t)
    assert.equal(r.state, state, name + ': the state as it was')
    assert.deepEqual(r.duties, again, name + ': owed again, for the same')
  }
  assert.deepEqual(duty.apply(state, state.duties.recognition, { prepared: { value: null } }, t).duties, again)
})

test('a kept probe whose key is not given out: the reading stays owed for what it was owed and waits a day; it turns no wheel, and reads when the key is there', { timeout: 120_000 }, async () => {
  const { s, f, t } = await stock()
  const x = Object.keys(f.probes).sort(cmp).find((l) => f.probes[l].length === 0)
  const namer = Object.keys(f.probes).find((l) => f.probes[l].includes(x))
  const rkid = Object.values(s.relationships).flatMap((r) => r.tuples).find((q) => q.ownPairLabel === namer).rkid
  const before = withNames(s, { ...f.probes, [namer]: [] })
  const plain = restarted(s, t, 'this', '', t + 1000)
  for (const owed of [{ for: [x] }, {}]) {
    const state = owing(before, { read: true, ...owed })
    const r = restarted(state, t, 'this', rkid, t + 1000)
    assert.deepEqual(r.duty, { ...DUTY, read: true, ...owed, dueAt: t + DAY }, 'owed still, for the same, in a day')
    assert.deepEqual(r.probes, before.recognition.register.facts.probes, 'the names of the unread probe stand')
    // the holder is told to resume when it would be without the duty, or in a day: never at once for the reading
    assert.deepEqual([r.nextDueAt, r.nextDueAtThen], [Math.min(plain.nextDueAt ?? Infinity, t + DAY), Math.min(plain.nextDueAtThen ?? Infinity, t + DAY)])
    assert.equal(plain.nextDueAt > t + 1000, true, 'and that is later than the second resume')
    assert.equal(r.signThen, plain.signThen, 'a resume a second later reads nothing')
    // the stored duty, a day later, still without the key: once more, and waiting again
    const waiting = owing(before, r.duty)
    const still = restarted(waiting, t + DAY, 'this', rkid, t + DAY + 1000)
    assert.deepEqual(still.duty, { ...DUTY, read: true, ...owed, dueAt: t + 2 * DAY })
    // with the key: read
    const given = restarted(waiting, t + DAY)
    assert.deepEqual([given.probes, given.duty], [f.probes, null])
    // before its time nothing runs, with the key or without
    assert.deepEqual(restarted(waiting, t + 1000).duty, r.duty)
  }
  // a probe the register has no names for leaves nothing waiting: the next reading reads it against everything anyway
  const { [namer]: _, ...rest } = f.probes
  assert.deepEqual(restarted(owing(withNames(s, rest), { read: true, for: [x] }), t, 'this', rkid).duty, null)
})
