// login/store: the stock of rows in memory against the contract of
// LoginStore; wrong adapters against the same suite, each failing where it
// is wrong; and `step`, which reads the clock and decides inside the
// adapter's transaction.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loginStoreContract } from '../dist/testing.js'
import { memoryLoginStock, rowCopy, rowExpired, rowWrites, step, stepKeys, LoginStoreError, STEP_KEYS_MAX } from '../dist/login/store.js'

const memory = () => { const stock = memoryLoginStock(); return { connect: () => stock.connect(), fail: (how) => { stock.plan.push(how) } } }
loginStoreContract(memory, { test, assert })

/** the names of the contract's tests an adapter fails */
const run = async (adapter) => {
  const failed = [], started = []
  loginStoreContract(adapter, { test: (name, fn) => { started.push(fn().then(() => {}, () => { failed.push(name.replace(/^login store contract: /, '')) })) }, assert })
  await Promise.all(started)
  return failed
}
const turn = () => new Promise((ok) => setImmediate(ok))

test('the contract finds wrong adapters, each where it is wrong, and the stock in memory nowhere', async () => {
  // reads, waits, writes: its transactions are not ordered
  const racy = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    return {
      connect: () => ({
        ...inner,
        async transact (keys, change) {
          const seen = new Map()
          for (const k of keys) { const v = await inner.read(k); if (v !== undefined) seen.set(k, v) }
          await turn()
          const writes = change(seen)
          await inner.transact(keys, () => writes)
        },
      }),
    }
  }
  // runs the change again, as after a conflict, and writes what the first run returned
  const firstRun = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    return { connect: () => ({ ...inner, transact: (keys, change) => inner.transact(keys, (rows) => { const first = change(new Map(rows)); change(rows); return first }) }) }
  }
  // its sweep reads what has run out, waits, and removes it without looking again
  const blindSweep = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    const keysSeen = new Set()
    return {
      connect: () => ({
        ...inner,
        transact: (keys, change) => { if (Array.isArray(keys)) for (const k of keys) keysSeen.add(k); return inner.transact(keys, change) },
        async sweep (prefix, now) {
          if (typeof prefix !== 'string' || prefix === '') throw new TypeError('prefix')
          const out = []
          for (const k of keysSeen) { if (!k.startsWith(prefix)) continue; const row = await inner.read(k); if (row !== undefined && rowExpired(row, now)) out.push(k) }
          await turn()
          for (const k of out) await inner.transact([k], () => ({ [k]: null }))
          return out.length
        },
      }),
    }
  }
  // writes row by row, and a failure between two rows leaves the first one written
  const halfWritten = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    let failing = null
    return {
      fail: (how) => { failing = how },
      connect: () => ({
        ...inner,
        async transact (keys, change) {
          const how = failing; failing = null
          if (how === null) return inner.transact(keys, change)
          let writes
          await inner.transact(keys, (rows) => { writes = Object.entries(change(rows)); return {} })
          if (how === 'failed' && writes.length > 0) await inner.transact([writes[0][0]], () => ({ [writes[0][0]]: writes[0][1] }))
          if (how === 'unknown-written') await inner.transact(keys, () => Object.fromEntries(writes.slice(0, 1)))
          throw new LoginStoreError(how === 'failed' ? 'failed' : 'unknown')
        },
      }),
    }
  }
  const racyFailed = await run(racy)
  for (const part of ['one after the other on one row', 'a row that does not exist yet', 'transactions that share one of their rows']) {
    assert.ok(racyFailed.some((n) => n.startsWith(part)), `the contract fails the racy adapter at: ${part} (${racyFailed.join(' | ').slice(0, 200)})`)
  }
  const firstFailed = await run(firstRun)
  assert.ok(firstFailed.length >= 5, `the adapter that writes its first run fails wherever the suite counts runs: ${firstFailed.length}`)
  assert.deepEqual((await run(blindSweep)).map((n) => n.slice(0, 28)), ['sweep stands in the order of'], 'the adapter with the blind sweep fails at the sweep, and nowhere else')
  assert.deepEqual((await run(halfWritten)).map((n) => n.slice(0, 26)), ['the three ends of a transa'], 'the adapter that writes row by row fails at the ends, and nowhere else')
  // hands every change a row it did not name
  const tooMany = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    return { connect: () => ({ ...inner, transact: (keys, change) => inner.transact(keys, (rows) => change(new Map([...rows, ['outside', 123]]))) }) }
  }
  assert.deepEqual((await run(tooMany)).map((n) => n.slice(0, 26)), ['a fresh stock holds no row'], 'the adapter that hands out other rows fails at the rows a change sees')
  // sweeps the whole stock, whatever prefix it is asked for
  const wideSweep = () => {
    const stock = memoryLoginStock(), inner = stock.connect()
    return { connect: () => ({ ...inner, sweep: async (prefix, now) => { if (prefix === '') throw new TypeError('prefix'); let n = 0; for (const p of ['s', 'S', 't', 'x', 'r']) n += await inner.sweep(p, now); return n } }) }
  }
  assert.deepEqual((await run(wideSweep)).map((n) => n.slice(0, 30)), ['sweep removes the rows under i'], 'the adapter that sweeps beyond its prefix fails there, and nowhere else')
  assert.deepEqual(await run(memory), [])
})

test('step: the clock is read and the decision made inside the transaction, in every run; the rows and the result are those of the last run', async () => {
  const stock = memoryLoginStock(), inner = stock.connect()
  // a store that runs every change three times, as after two conflicts, and commits the last run
  const thrice = { ...inner, transact: (keys, change) => inner.transact(keys, (rows) => { change(new Map(rows)); change(new Map(rows)); return change(rows) }) }
  let time = 100
  const seen = []
  const r = await step(thrice, ['x'], () => (time += 10), (rows, now) => { seen.push(now); return { write: { x: now }, result: `decided at ${now}` } })
  assert.deepEqual([seen, r, await inner.read('x')], [[110, 120, 130], 'decided at 130', 130])
  // the clock is not read before the store runs the change: a step that waits for its turn decides at the time after the wait
  let go
  const waiting = { ...inner, transact: async (keys, change) => { await new Promise((ok) => { go = ok }); return inner.transact(keys, change) } }
  const late = step(waiting, ['x'], () => time, (rows, now) => ({ result: now }))
  await turn()
  time = 5000
  go()
  assert.equal(await late, 5000)
  // nothing of an outcome is written where any of it fails: a row not named, a value that is no JSON, a decision or a clock that throws
  for (const [clock, decide] of [
    [() => 1, () => ({ write: { y: 1 }, result: 0 })],
    [() => 1, () => ({ write: { x: () => 1 }, result: 0 })],
    [() => 1, () => { throw new Error('no') }],
    [() => { throw new Error('no clock') }, () => ({ write: { x: 0 }, result: 0 })],
    [() => 1, () => null],
  ]) await assert.rejects(step(inner, ['x'], clock, decide))
  assert.equal(await inner.read('x'), 130)
  // what is checked is what is written: a row that reads as another value the second time
  let asked = 0
  const shifting = { get x () { return ++asked } }
  assert.equal(await step(inner, ['x'], () => 1, () => ({ write: shifting, result: 'done' })), 'done')
  assert.deepEqual([await inner.read('x'), asked], [1, 1], 'read once, and that value written')
  // the result is handed back as the step's own copy, taken inside the run: one that cannot be copied, or that a
  // promise would take for another promise, writes nothing
  const hostile = [{ get then () { throw new Error('no then') } }, () => 1, undefined, { a: undefined }]
  for (const result of hostile) await assert.rejects(step(inner, ['x'], () => 1, () => ({ write: { x: 'written with a hostile result' }, result })), undefined, String(typeof result))
  assert.equal(await inner.read('x'), 1)
  // an object that hides its members and throws when asked for `then`: what comes back is the copy, which has none
  const veiled = new Proxy({}, { has: () => false, get: (t, k) => { if (k === 'then') throw new Error('asked for then'); return undefined } })
  assert.deepEqual(await step(inner, ['y'], () => 1, () => ({ result: veiled })), {})
  const own = { claims: { name: 'A' }, list: [1] }
  const back = await step(inner, ['y'], () => 1, () => ({ result: own }))
  assert.deepEqual(back, own)
  assert.notEqual(back, own)
  // a result with a member `then` that is no function is data, and comes back as that
  assert.deepEqual(await step(inner, ['y'], () => 1, () => ({ result: { then: 5 } })), { then: 5 })
  // a clock or a decision that begins another step on the same stock: the stock in memory runs one transaction at
  // a time and refuses the one begun inside another, so no write is lost
  const other = stock.connect()
  await inner.transact(['n'], () => ({ n: 0 }))
  const bump = (s, clock) => step(s, ['n'], clock, (rows) => ({ write: { n: rows.get('n') + 1 }, result: rows.get('n') }))
  let inside
  const outer = await bump(inner, () => { inside = bump(other, () => 1); return 1 })
  await assert.rejects(inside, /inside another/)
  assert.deepEqual([outer, await inner.read('n')], [0, 1])
  assert.equal(await bump(other, () => 1), 1)
  // a planned end is kept for the next transaction that runs, not used up by one that is refused for nesting
  stock.plan.push(undefined, 'failed')
  let nested
  await bump(inner, () => { nested = bump(other, () => 1); return 1 })
  await assert.rejects(nested, /inside another/)
  await assert.rejects(bump(inner, () => 1), (e) => e instanceof LoginStoreError && e.code === 'failed')
  // a decision written as an async function decides nothing
  await assert.rejects(step(inner, ['x'], () => 1, async () => ({ write: { x: 7 }, result: 0 })))
  // the store's ends are the step's
  stock.plan.push('failed', 'unknown-written')
  await assert.rejects(step(inner, ['x'], () => 1, () => ({ write: { x: 1 }, result: 0 })), (e) => e instanceof LoginStoreError && e.code === 'failed')
  await assert.rejects(step(inner, ['x'], () => 1, () => ({ write: { x: 2 }, result: 0 })), (e) => e instanceof LoginStoreError && e.code === 'unknown')
  assert.equal(await inner.read('x'), 2)
  // a store that resolves without running the change is a defect, said as that
  await assert.rejects(step({ ...inner, transact: async () => {} }, ['x'], () => 1, () => ({ result: 0 })), /without running its change/)
  await assert.rejects(step(inner, [], () => 1, () => ({ result: 0 })), TypeError)
})

test('the helpers of an adapter: keys, copies, writes, expiry', () => {
  assert.deepEqual(stepKeys(['a', 'b']), ['a', 'b'])
  assert.equal(STEP_KEYS_MAX, 16)
  assert.deepEqual(rowCopy({ b: 1, a: [true, null] }), { a: [true, null], b: 1 })
  for (const bad of [() => 1, NaN, Infinity, undefined, { a: undefined }, 5n]) assert.throws(() => rowCopy(bad), undefined, String(bad))
  assert.deepEqual(rowWrites(['a', 'b'], { a: { x: 1 }, b: null }), [['a', { x: 1 }], ['b', null]])
  assert.deepEqual(rowWrites(['a'], {}), [])
  for (const bad of [null, 5, [], { c: 1 }, { a: () => 1 }, Promise.resolve({ a: 1 }), new Map([['a', 1]]), new (class Rows { a = 1 })()]) assert.throws(() => rowWrites(['a'], bad))
  assert.deepEqual(rowWrites(['a'], Object.assign(Object.create(null), { a: 1 })), [['a', 1]])
  assert.deepEqual([rowExpired({ expires: 5 }, 5), rowExpired({ expires: 6 }, 5), rowExpired({ expires: '5' }, 9), rowExpired(null, 9), rowExpired([{ expires: 1 }], 9), rowExpired('x', 9)], [true, false, false, false, false, false])
  const e = new LoginStoreError('unknown')
  assert.ok(e instanceof Error && e.code === 'unknown' && e.name === 'LoginStoreError')
})

test('a row and a result are copied with each member read once: a value that reads differently the second time is copied as it was checked', async () => {
  const { rowCopy } = await import('../dist/login/store.js')
  // a member that is there at the first reading and not at the second; a member that counts its readings
  let first = 0, second = 0
  const shifty = { get n () { return ++first === 1 ? 1 : undefined }, deep: { get m () { return ++second } } }
  assert.deepEqual(rowCopy(shifty), { n: 1, deep: { m: 1 } })
  assert.deepEqual([first, second], [1, 1])
})
