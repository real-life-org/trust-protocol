// login/store-contract — the contract of `LoginStore` (login/store.ts) as
// an exported test suite. A service runs it against its own adapter:
//
//   import { test } from 'node:test'
//   import assert from 'node:assert/strict'
//   import { loginStoreContract } from '@real-life/trust-protocol/testing'
//   loginStoreContract(async () => { const db = await freshDatabase(); return { connect: () => new MyLoginStore(db.connection()) } }, { test, assert })
//
// `open` must answer a fresh, EMPTY stock of rows each call, and `connect`
// a store on a connection of its own to that stock: the suite runs steps
// on two connections at once, and what it asks holds only where the
// database orders them, not where one connection happens to queue them.
// Where the adapter can end a step in the three ways on demand, it gives
// `fail`; the suite then holds the ends too.
//
// What the suite cannot see from outside (that a decision repeated after a
// conflict in the database gets the rows and the time of then) it asks for
// through what every correct adapter shows: among the decisions that
// counted, each saw the write of the one before it, and no time went back.
import { jcs } from '../core.js'
import type { Json } from '../core.js'
import { LoginStoreError, type LoginStore } from './store.js'

export interface LoginStoreStock {
  /** a store on a connection of its own to this stock */
  connect (): LoginStore | Promise<LoginStore>
  /** make the next step on this stock end as said: nothing written; or written, or not, with the answer lost */
  fail? (how: 'failed' | 'unknown-written' | 'unknown-lost'): void
}

/** The slice of node:test and node:assert the suite uses. */
export interface LoginStoreHarness {
  test: (name: string, fn: () => Promise<void>) => unknown
  assert: {
    equal: (actual: unknown, expected: unknown, message?: string) => void
    ok: (value: unknown, message?: string) => void
  }
}

/** canonical text: a comparison that does not hang on the order in which an adapter gives an object's members back */
const j = (x: unknown): string => (x === undefined ? 'undefined' : jcs(x as Json))

export function loginStoreContract (open: () => Promise<LoginStoreStock> | LoginStoreStock, { test, assert }: LoginStoreHarness): void {
  const two = async (): Promise<{ stock: LoginStoreStock, a: LoginStore, b: LoginStore }> => {
    const stock = await open()
    return { stock, a: await stock.connect(), b: await stock.connect() }
  }
  /**
   * A step with a clock of its own that counts, and a check inside the decision: every run of `decide` is handed
   * the clock's last answer, and a run after another (a store that decides again) a later time than the run
   * before. A store that reads its clock too early, or decides again at the time of the run before, throws here.
   */
  const timed = <T>(s: LoginStore, keys: readonly string[], decide: (rows: ReadonlyMap<string, Json>) => { write?: Record<string, Json | null>, result: T }): Promise<T> => {
    let ticks = 0, last = 0
    return s.step(keys, () => ++ticks, (rows, now) => {
      if (now !== ticks) throw new Error(`login store contract: a decision was handed the time ${now}, the clock's last answer was ${ticks}`)
      if (now <= last) throw new Error(`login store contract: a decision was run again at the time ${now} of the run before`)
      last = now
      return decide(rows)
    })
  }
  const rejects = async (p: Promise<unknown>, what: (e: unknown) => boolean, message: string): Promise<void> => {
    let thrown: unknown, threw = false
    try { await p } catch (e) { threw = true; thrown = e }
    assert.ok(threw && what(thrown), `${message}${threw ? `: ${String(thrown)}` : ': it resolved'}`)
  }

  test('login store contract: a fresh stock holds no row; a step sees none and writes what it decides; the other connection reads it', async () => {
    const { a, b } = await two()
    assert.equal(await a.read('x'), undefined)
    assert.equal(await timed(a, ['x'], (rows) => ({ result: rows.size })), 0)
    const r = await a.step(['x', 'y'], () => 5, (rows, now) => ({ write: { x: { n: 1, at: now } }, result: [rows.size, now] }))
    assert.equal(j(r), j([0, 5]))
    assert.equal(j(await b.read('x')), j({ at: 5, n: 1 }))
    assert.equal(await b.read('y'), undefined)
    const seen = await b.step(['x', 'y'], () => 6, (rows) => ({ result: [...rows.keys()] }))
    assert.equal(j(seen), j(['x']))
  })

  test('login store contract: rows are copies, in and out', async () => {
    const { a } = await two()
    const mine = { list: [1, 2], inner: { v: 'a' } }
    await a.step(['x'], () => 1, () => ({ write: { x: mine }, result: null }))
    mine.list.push(3); mine.inner.v = 'changed'
    const first = await a.read('x') as { list: number[], inner: { v: string } }
    assert.equal(j(first), j({ inner: { v: 'a' }, list: [1, 2] }))
    first.list.push(9)
    await a.step(['x'], () => 2, (rows) => { (rows.get('x') as { list: number[] }).list.push(7); return { result: null } })
    assert.equal(j(await a.read('x')), j({ inner: { v: 'a' }, list: [1, 2] }))
  })

  test('login store contract: all or nothing: a decision that throws, a write to a row not named and a value that is no JSON write nothing; null removes a row', async () => {
    const { a } = await two()
    await a.step(['x', 'y'], () => 1, () => ({ write: { x: 1, y: 2 }, result: null }))
    await rejects(a.step(['x', 'y'], () => 2, () => { throw new Error('decided against') }), (e) => e instanceof Error && e.message === 'decided against', 'a decision that throws rejects with what it threw')
    await rejects(a.step(['x'], () => 2, () => ({ write: { x: 10, z: 1 }, result: null })), (e) => e instanceof TypeError, 'a write to a row not named')
    await rejects(a.step(['x', 'y'], () => 2, () => ({ write: { x: 10, y: (() => 1) as unknown as Json }, result: null })), () => true, 'a value that is no JSON')
    // an outcome that cannot be read to its end: the rows are good, the result throws
    await rejects(a.step(['x'], () => 2, () => ({ write: { x: 10 }, get result (): null { throw new Error('no result') } })), (e) => e instanceof Error && e.message === 'no result', 'a result that cannot be read')
    // a result a promise would take for another promise: refused before anything is written, whatever its `then` is
    const thenables: unknown[] = [{ then: (taken: (v: unknown) => void): void => { taken('taken for a promise') } }, { get then (): never { throw new Error('no then') } }, Object.assign((): void => {}, { then: 1 })]
    for (const result of thenables) await rejects(a.step(['x'], () => 2, () => ({ write: { x: 10 }, result })), () => true, 'a result with a member then')
    assert.equal(j([await a.read('x'), await a.read('y')]), j([1, 2]), 'nothing of these steps was written')
    assert.equal(await a.read('z'), undefined)
    await a.step(['x', 'y'], () => 3, () => ({ write: { x: null, y: 3 }, result: null }))
    assert.equal(await a.read('x'), undefined)
    assert.equal(await a.read('y'), 3)
  })

  test('login store contract: the keys of a step: 1 to 16 distinct texts, anything else is the caller\'s error and nothing runs', async () => {
    const { a } = await two()
    let ran = 0
    const decide = (): { result: null } => { ran++; return { result: null } }
    for (const keys of [[], ['x', 'x'], [''], [5], 'x', null, Array.from({ length: 17 }, (_, i) => `k${i}`)]) {
      await rejects(a.step(keys as unknown as string[], () => 1, decide), (e) => e instanceof TypeError, `keys ${j(keys)}`)
    }
    assert.equal(ran, 0)
    await a.step(Array.from({ length: 16 }, (_, i) => `k${i}`), () => 1, decide)
    assert.equal(ran >= 1, true)
  })

  test('login store contract: one after the other on one row, over two connections: every step that counted saw the write of the one before it', async () => {
    const { a, b } = await two()
    const N = 24
    const add = (s: LoginStore): Promise<number> => timed(s, ['counter'], (rows) => {
      const n = (rows.get('counter') as number | undefined) ?? 0
      return { write: { counter: n + 1 }, result: n }
    })
    const seen = await Promise.all(Array.from({ length: N }, (_, i) => add(i % 2 === 0 ? a : b)))
    assert.equal(await a.read('counter'), N, 'no step was lost')
    assert.equal(j([...seen].sort((x, y) => x - y)), j(Array.from({ length: N }, (_, i) => i)), 'each written decision saw another count')
  })

  test('login store contract: a row that does not exist yet: of two steps that would both create it, one does, and the other decides on what it wrote', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      const create = (s: LoginStore, who: string): Promise<string> => timed(s, ['first'], (rows) => {
        const there = rows.get('first') as string | undefined
        return there === undefined ? { write: { first: who }, result: `created by ${who}` } : { result: `found ${there}` }
      })
      const [x, y] = await Promise.all([create(a, 'a'), create(b, 'b')])
      const winner = await a.read('first') as string
      assert.equal(j([x, y].sort()), j([`created by ${winner}`, `found ${winner}`].sort()), `round ${round}`)
    }
  })

  test('login store contract: steps that share one of their rows: two identifiers and one nonce, exactly one spends it; one identifier and two nonces, the second sees the first', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      await a.step(['nonce:n'], () => 1, () => ({ write: { 'nonce:n': { spent: false } }, result: null }))
      const spend = (s: LoginStore, id: string): Promise<boolean> => timed(s, [`id:${id}`, 'nonce:n'], (rows) => {
        const open = (rows.get('nonce:n') as { spent: boolean }).spent === false
        const write: Record<string, Json> = { [`id:${id}`]: { held: true }, 'nonce:n': { spent: true, by: id } }
        return open ? { write, result: true } : { result: false }
      })
      const [x, y] = await Promise.all([spend(a, 'one'), spend(b, 'two')])
      assert.equal([x, y].filter(Boolean).length, 1, `round ${round}: the nonce was spent once`)
      const by = (await a.read('nonce:n') as { by: string }).by
      assert.equal(j([await a.read('id:one') !== undefined, await a.read('id:two') !== undefined]), j([by === 'one', by === 'two']), 'only the identifier of the step that spent it is held')

      const hold = (s: LoginStore, nonce: string, branch: string): Promise<string> => timed(s, ['id:same', `nonce:${nonce}`], (rows) => {
        const held = rows.get('id:same') as { branch: string } | undefined
        return held === undefined ? { write: { 'id:same': { branch } }, result: 'first' } : { result: `second after ${held.branch}` }
      })
      const [p, q] = await Promise.all([hold(a, 'n1', 'A'), hold(b, 'n2', 'B')])
      const kept = (await a.read('id:same') as { branch: string }).branch
      assert.equal(j([p, q].sort()), j(['first', `second after ${kept}`].sort()), `round ${round}: one first contact, the other saw it`)
    }
  })

  test('login store contract: the time is read in the step, after the wait for its rows: of two steps on one row, the one that decides second decides at a time not before the first one\'s end', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      // the time moves on by a hundred with every decision: a step that read its clock when it was called, and
      // then waited for the row, would decide at a time before the end of the step it waited for
      let time = 0
      const stamp = (s: LoginStore, who: string): Promise<{ who: string, now: number, after: string | null, endOfFirst: number | null }> => s.step(['row'], () => time, (rows, now) => {
        const before = rows.get('row') as { by: string, end: number } | undefined
        time += 100
        return { write: { row: { by: who, end: time } }, result: { who, now, after: before?.by ?? null, endOfFirst: before?.end ?? null } }
      })
      const [x, y] = await Promise.all([stamp(a, 'a'), stamp(b, 'b')])
      const second = x.after !== null ? x : y, first = x.after !== null ? y : x
      assert.equal(j([first.after, second.after]), j([null, first.who]), `round ${round}: one decided first, the other on its write`)
      assert.ok(second.now >= (second.endOfFirst as number), `round ${round}: the second step decided at ${second.now}, the first ended at ${String(second.endOfFirst)}`)
    }
  })

  test('login store contract: sweep removes the rows that have run out, and no other', async () => {
    const { a, b } = await two()
    await a.step(['old', 'edge', 'young', 'plain', 'text', 'list'], () => 1, () => ({
      write: { old: { expires: 10 }, edge: { expires: 20 }, young: { expires: 21 }, plain: { v: 1 }, text: 'expires', list: [{ expires: 1 }] }, result: null,
    }))
    assert.equal(await b.sweep(20), 2)
    assert.equal(await a.read('old'), undefined)
    assert.equal(await a.read('edge'), undefined)
    assert.ok(await a.read('young') !== undefined && await a.read('plain') !== undefined && await a.read('text') !== undefined && await a.read('list') !== undefined)
    assert.equal(await b.sweep(20), 0)
  })

  test('login store contract: sweep stands in the order of the steps: a row renewed before the sweep stays, and a step after the sweep finds it gone', async () => {
    for (let round = 0; round < 12; round++) {
      const { a, b } = await two()
      await a.step(['row'], () => 1, () => ({ write: { row: { expires: 10 } }, result: null }))
      const renew = (): Promise<boolean> => a.step(['row'], () => 2, (rows) => (rows.has('row') ? { write: { row: { expires: 1000 } }, result: true } : { result: false }))
      // begun in either order, and the renewal a few turns into the sweep as well
      let renewing: Promise<boolean>, sweeping: Promise<number>
      if (round % 3 === 0) { renewing = renew(); sweeping = b.sweep(50) } else if (round % 3 === 1) { sweeping = b.sweep(50); renewing = renew() } else { sweeping = b.sweep(50); renewing = Promise.resolve().then(renew) }
      const [renewed, swept] = await Promise.all([renewing, sweeping])
      const row = await a.read('row')
      assert.equal(j(row), j(renewed ? { expires: 1000 } : undefined), `round ${round}: renewed ${String(renewed)}, swept ${String(swept)}`)
      assert.equal(swept, renewed ? 0 : 1, `round ${round}`)
    }
  })

  test('login store contract: the three ends of a step (where the adapter can make them): failed wrote nothing; unknown may have, and a reading says which', async () => {
    const { stock, a, b } = await two()
    if (stock.fail === undefined) return
    await a.step(['x'], () => 1, () => ({ write: { x: 0 }, result: null }))
    const bump = (): Promise<number> => a.step(['x'], () => 2, (rows) => ({ write: { x: (rows.get('x') as number) + 1 }, result: 1 }))
    stock.fail('failed')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'failed', 'failed')
    assert.equal(await b.read('x'), 0)
    stock.fail('unknown-lost')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'unknown', 'unknown, lost')
    assert.equal(await b.read('x'), 0)
    stock.fail('unknown-written')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'unknown', 'unknown, written')
    assert.equal(await b.read('x'), 1)
    assert.equal(await bump(), 1)
    assert.equal(await b.read('x'), 2, 'the next step decides on what the lost answer wrote')
  })
}
