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
  // another wrong adapter: its steps are ordered, in the order they were called, but each reads its clock when it
  // is called and not when its turn comes
  const early = () => {
    const stock = memoryLoginStock()
    const inner = stock.connect()
    let queue = Promise.resolve()
    return {
      connect: () => ({
        ...inner,
        step (keys, clock, decide) {
          const now = clock()
          const mine = queue.then(() => new Promise((ok) => setImmediate(ok))).then(() => inner.step(keys, () => now, (rows) => decide(rows, now)))
          queue = mine.then(() => {}, () => {})
          return mine
        },
      }),
    }
  }
  // a third: its sweep reads what has run out, waits, and removes it without looking again
  const blindSweep = () => {
    const stock = memoryLoginStock()
    const inner = stock.connect()
    const keysSeen = new Set()
    return {
      connect: () => ({
        ...inner,
        step: (keys, clock, decide) => { if (Array.isArray(keys)) for (const k of keys) keysSeen.add(k); return inner.step(keys, clock, decide) },
        async sweep (now) {
          const out = []
          for (const k of keysSeen) { const row = await inner.read(k); if (row !== undefined && rowExpired(row, now)) out.push(k) }
          await new Promise((ok) => setImmediate(ok))
          for (const k of out) await inner.step([k], () => now, () => ({ write: { [k]: null }, result: null }))
          return out.length
        },
      }),
    }
  }
  /** the names of the contract's tests an adapter fails */
  const run = async (adapter) => {
    const failed = [], started = []
    loginStoreContract(adapter, { test: (name, fn) => { started.push(fn().then(() => {}, () => { failed.push(name.replace(/^login store contract: /, '')) })) }, assert })
    await Promise.all(started)
    return failed
  }
  const racyFailed = await run(racy)
  for (const part of ['one after the other on one row', 'a row that does not exist yet', 'steps that share one of their rows']) {
    assert.ok(racyFailed.some((n) => n.startsWith(part)), `the contract fails the racy adapter at: ${part} (${racyFailed.length} failed)`)
  }
  assert.deepEqual((await run(early)).map((n) => n.slice(0, 28)), ['the time is read in the step'], 'the adapter with the early clock fails at the time, and nowhere else')
  assert.deepEqual((await run(blindSweep)).map((n) => n.slice(0, 28)), ['sweep stands in the order of'], 'the adapter with the blind sweep fails at the sweep, and nowhere else')
  // a fourth: it reads its clock once the rows are its own, and decides twice at that one time
  const staleRetry = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    return { connect: () => ({ ...inner, step: (keys, clock, decide) => inner.step(keys, clock, (rows, now) => { decide(new Map(rows), now); return decide(rows, now) }) }) }
  }
  const staleFailed = await run(staleRetry)
  assert.ok(staleFailed.length > 0 && staleFailed.every((n) => n.includes('one after the other') || n.includes('the time is read') || n.includes('does not exist yet') || n.includes('share one of their rows') || n.includes('a fresh stock')), `the adapter that decides again at the old time fails: ${staleFailed.join(' | ').slice(0, 200)}`)
  // and the stock in memory fails nowhere
  assert.deepEqual(await run(() => { const stock = memoryLoginStock(); return { connect: () => stock.connect(), fail: (how) => { stock.plan.push(how) } } }), [])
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
