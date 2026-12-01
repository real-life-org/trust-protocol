// login/store: the stock of rows in memory against the contract of
// LoginStore, and what the contract leaves to the adapter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loginStoreContract } from '../dist/testing.js'
import { memoryLoginStock, rowCopy, rowExpired, stepKeys, stepWrites, LoginStoreError, STEP_KEYS_MAX } from '../dist/login/store.js'

loginStoreContract(() => {
  const stock = memoryLoginStock()
  return { connect: () => stock.connect(), fail: (how) => { stock.plan.push(how) } }
}, { test, assert })

test('the contract finds an adapter that does not order its steps: one that reads, waits and writes loses steps', async () => {
  // a wrong adapter on the memory stock: the row is read before a pause and written after it
  const racy = () => {
    const stock = memoryLoginStock()
    const inner = stock.connect()
    return {
      connect: () => ({
        ...inner,
        async step (keys, clock, decide) {
          const seen = new Map()
          for (const k of keys) { const v = await inner.read(k); if (v !== undefined) seen.set(k, v) }
          await new Promise((ok) => setImmediate(ok))
          const out = decide(seen, clock())
          await inner.step(keys, clock, () => ({ write: out.write ?? {}, result: null }))
          return out.result
        },
      }),
    }
  }
  // another wrong adapter: its steps are ordered, but it reads the clock before it waits for its turn
  const early = () => {
    const stock = memoryLoginStock()
    const inner = stock.connect()
    let turn = 0
    return {
      connect: () => ({
        ...inner,
        async step (keys, clock, decide) {
          const now = clock()
          // later callers get their turn sooner
          for (let i = 0; i < 20 - Math.min(19, turn++); i++) await new Promise((ok) => setImmediate(ok))
          return inner.step(keys, () => now, (rows) => decide(rows, now))
        },
      }),
    }
  }
  const run = async (adapter) => {
    const failed = []
    loginStoreContract(adapter, { test: (name, fn) => fn().then(() => {}, () => { failed.push(name) }), assert })
    await new Promise((ok) => setTimeout(ok, 400))
    return failed
  }
  const racyFailed = await run(racy)
  for (const part of ['one after the other on one row', 'a row that does not exist yet', 'steps that share one of their rows']) {
    assert.ok(racyFailed.some((n) => n.includes(part)), `the contract fails the racy adapter at: ${part} (${racyFailed.length} failed)`)
  }
  const earlyFailed = await run(early)
  assert.deepEqual(earlyFailed.map((n) => n.replace(/^login store contract: /, '').slice(0, 34)), ['the time is read in the step: the '], 'the adapter with the early clock fails at the time, and nowhere else')
})

test('the helpers of an adapter: keys, copies, writes, expiry', () => {
  assert.deepEqual(stepKeys(['a', 'b']), ['a', 'b'])
  assert.equal(STEP_KEYS_MAX, 16)
  assert.deepEqual(rowCopy({ b: 1, a: [true, null] }), { a: [true, null], b: 1 })
  for (const bad of [() => 1, NaN, Infinity, undefined, { a: undefined }, 5n]) assert.throws(() => rowCopy(bad), undefined, String(bad))
  assert.deepEqual(stepWrites(['a', 'b'], { write: { a: { x: 1 }, b: null }, result: 0 }), [['a', { x: 1 }], ['b', null]])
  assert.deepEqual(stepWrites(['a'], { result: 0 }), [])
  for (const bad of [null, 5, { write: null }, { write: [] }, { write: { c: 1 } }]) assert.throws(() => stepWrites(['a'], bad), TypeError)
  assert.deepEqual([rowExpired({ expires: 5 }, 5), rowExpired({ expires: 6 }, 5), rowExpired({ expires: '5' }, 9), rowExpired(null, 9), rowExpired([{ expires: 1 }], 9), rowExpired('x', 9)], [true, false, false, false, false, false])
  const e = new LoginStoreError('unknown')
  assert.ok(e instanceof Error && e.code === 'unknown' && e.name === 'LoginStoreError')
})
