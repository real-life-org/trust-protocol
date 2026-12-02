// login/store-contract — the contract of `LoginStore` (login/store.ts) as
// an exported test suite. A service runs it against its own adapter:
//
//   import { test } from 'node:test'
//   import assert from 'node:assert/strict'
//   import { loginStoreContract } from '@real-life/trust-protocol/testing'
//   loginStoreContract(async () => { const db = await freshDatabase(); return { connect: () => new MyLoginStore(db.connection()) } }, { test, assert })
//
// `open` must answer a fresh, EMPTY stock of rows each call, and `connect`
// a store on a connection of its own to that stock: the suite runs
// transactions on two connections at once, and what it asks holds only
// where the database orders them, not where one connection happens to
// queue them. Where the adapter can end a transaction in the three ways on
// demand, it gives `fail`; the suite then holds the ends too.
//
// Every transaction of the suite runs through `counted`: a change that
// returns something else in every run, so that a store that runs it more
// than once and writes an earlier run's rows is found, whatever made it run
// again.
//
// What the suite cannot do from outside: force a conflict inside the
// database, and lose a connection in the middle of a commit. An adapter is
// tested for those against its database.
import { jcs } from '../core.js'
import type { Json } from '../core.js'
import { LoginStoreError, type LoginStore, type RowWrites } from './store.js'

export interface LoginStoreStock {
  /** a store on a connection of its own to this stock */
  connect (): LoginStore | Promise<LoginStore>
  /** make the next transaction on this stock end as said: nothing written; or written, or not, with the answer lost */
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

/** The row under which `counted` notes which run of a change was written. */
const RUN = 'contract/run'

export function loginStoreContract (open: () => Promise<LoginStoreStock> | LoginStoreStock, { test, assert }: LoginStoreHarness): void {
  const two = async (): Promise<{ stock: LoginStoreStock, a: LoginStore, b: LoginStore }> => {
    const stock = await open()
    return { stock, a: await stock.connect(), b: await stock.connect() }
  }
  const rejects = async (p: Promise<unknown>, what: (e: unknown) => boolean, message: string): Promise<void> => {
    let thrown: unknown, threw = false
    try { await p } catch (e) { threw = true; thrown = e }
    assert.ok(threw && what(thrown), `${message}${threw ? `: ${String(thrown)}` : ': it resolved'}`)
  }
  let serial = 0
  /**
   * One transaction whose change also writes, under a row of its own, which run of it this was. After the
   * transaction that row must name the last run: a store that ran the change again and wrote an earlier run's
   * rows is found here. Answers what the last run decided.
   */
  const counted = async <T>(s: LoginStore, keys: readonly string[], change: (rows: ReadonlyMap<string, Json>) => { write?: RowWrites, result: T }): Promise<T> => {
    const mark = `${RUN}/${++serial}`
    let runs = 0, last: T | undefined
    await s.transact([...keys, mark], (rows) => {
      const out = change(rows)
      last = out.result
      return { ...(out.write ?? {}), [mark]: ++runs }
    })
    assert.equal(await s.read(mark), runs, `the rows written are those of run ${runs}, the last one`)
    return last as T
  }

  test('login store contract: a fresh stock holds no row; a transaction sees none and writes what its change returns; the other connection reads it', async () => {
    const { a, b } = await two()
    assert.equal(await a.read('x'), undefined)
    const seen = await counted(a, ['x', 'y'], (rows) => ({ write: { x: { n: 1, at: 5 } }, result: rows.has('x') || rows.has('y') }))
    assert.equal(seen, false)
    assert.equal(j(await b.read('x')), j({ at: 5, n: 1 }))
    assert.equal(await b.read('y'), undefined)
    assert.equal(j(await counted(b, ['x', 'y'], (rows) => ({ result: [rows.has('x'), rows.has('y')] }))), j([true, false]))
    // a change sees the rows it named that exist, and no other row of the stock
    await a.transact(['outside'], () => ({ outside: 123 }))
    let keys: string[] = []
    await b.transact(['x', 'y'], (rows) => { keys = [...rows.keys()].sort(); return {} })
    assert.equal(j(keys), j(['x']), 'the rows a change is handed')
    await b.transact(['y'], (rows) => { keys = [...rows.keys()]; return {} })
    assert.equal(j(keys), j([]), 'no row where none of those named exists')
  })

  test('login store contract: rows are copies, in and out', async () => {
    const { a } = await two()
    const mine = { list: [1, 2], inner: { v: 'a' } }
    await a.transact(['x'], () => ({ x: mine }))
    mine.list.push(3); mine.inner.v = 'changed'
    const first = await a.read('x') as { list: number[], inner: { v: string } }
    assert.equal(j(first), j({ inner: { v: 'a' }, list: [1, 2] }))
    first.list.push(9)
    await a.transact(['x'], (rows) => { (rows.get('x') as { list: number[] }).list.push(7); return {} })
    assert.equal(j(await a.read('x')), j({ inner: { v: 'a' }, list: [1, 2] }))
  })

  test('login store contract: all or nothing: a change that throws, a write to a row not named and a value that is no JSON write nothing; null removes a row', async () => {
    const { a, b } = await two()
    await a.transact(['x', 'y'], () => ({ x: 1, y: 2 }))
    const thrown = new RangeError('decided against')
    await rejects(a.transact(['x', 'y'], () => { throw thrown }), (e) => e === thrown, 'a change that throws rejects with the very error it threw')
    await rejects(a.transact(['x'], (async () => ({ x: 10 })) as unknown as () => RowWrites), (e) => e instanceof TypeError, 'a change that returns a Promise')
    await rejects(a.transact(['x'], () => ({ x: 10, z: 1 })), (e) => e instanceof TypeError, 'a write to a row not named')
    await rejects(a.transact(['x', 'y'], () => ({ x: 10, y: (() => 1) as unknown as Json })), () => true, 'a value that is no JSON')
    await rejects(a.transact(['x', 'y'], () => 5 as unknown as RowWrites), () => true, 'a change that returns no rows')
    assert.equal(j([await b.read('x'), await b.read('y')]), j([1, 2]), 'nothing of these transactions was written')
    assert.equal(await b.read('z'), undefined)
    await a.transact(['x', 'y'], () => ({ x: null, y: 3 }))
    assert.equal(await b.read('x'), undefined)
    assert.equal(await b.read('y'), 3)
  })

  test('login store contract: the keys of a transaction: 1 to 16 distinct texts, anything else is the caller\'s error and nothing runs', async () => {
    const { a } = await two()
    let ran = 0
    const change = (): RowWrites => { ran++; return {} }
    for (const keys of [[], ['x', 'x'], [''], [5], 'x', null, Array.from({ length: 17 }, (_, i) => `k${i}`)]) {
      await rejects(a.transact(keys as unknown as string[], change), (e) => e instanceof TypeError, `keys ${j(keys)}`)
    }
    assert.equal(ran, 0)
    await a.transact(Array.from({ length: 16 }, (_, i) => `k${i}`), change)
    assert.ok(ran >= 1)
  })

  test('login store contract: one after the other on one row, over two connections: every transaction that was written saw the write of the one before it', async () => {
    const { a, b } = await two()
    const N = 24
    const add = (s: LoginStore): Promise<number> => counted(s, ['counter'], (rows) => {
      const n = (rows.get('counter') as number | undefined) ?? 0
      return { write: { counter: n + 1 }, result: n }
    })
    const seen = await Promise.all(Array.from({ length: N }, (_, i) => add(i % 2 === 0 ? a : b)))
    assert.equal(await a.read('counter'), N, 'no transaction was lost')
    assert.equal(j([...seen].sort((x, y) => x - y)), j(Array.from({ length: N }, (_, i) => i)), 'each written run saw another count')
  })

  test('login store contract: a row that does not exist yet: of two transactions that would both create it, one does, and the other runs on what it wrote', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      const create = (s: LoginStore, who: string): Promise<string> => counted(s, ['first'], (rows) => {
        const there = rows.get('first') as string | undefined
        return there === undefined ? { write: { first: who }, result: `created by ${who}` } : { result: `found ${there}` }
      })
      const [x, y] = await Promise.all([create(a, 'a'), create(b, 'b')])
      const winner = await a.read('first') as string
      assert.equal(j([x, y].sort()), j([`created by ${winner}`, `found ${winner}`].sort()), `round ${round}`)
    }
  })

  test('login store contract: transactions that share one of their rows: two identifiers and one nonce, exactly one spends it; one identifier and two nonces, the second sees the first', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      await a.transact(['nonce:n'], () => ({ 'nonce:n': { spent: false } }))
      const spend = (s: LoginStore, id: string): Promise<boolean> => counted(s, [`id:${id}`, 'nonce:n'], (rows) => {
        const open = (rows.get('nonce:n') as { spent: boolean }).spent === false
        const write: Record<string, Json> = { [`id:${id}`]: { held: true }, 'nonce:n': { spent: true, by: id } }
        return open ? { write, result: true } : { result: false }
      })
      const [x, y] = await Promise.all([spend(a, 'one'), spend(b, 'two')])
      assert.equal([x, y].filter(Boolean).length, 1, `round ${round}: the nonce was spent once`)
      // the transaction that said it spent the nonce is the one whose rows are there
      const winner = x ? 'one' : 'two'
      assert.equal(j(await a.read('nonce:n')), j({ spent: true, by: winner }), `round ${round}: the nonce is the winner's`)
      assert.equal(j([await a.read('id:one') !== undefined, await a.read('id:two') !== undefined]), j([winner === 'one', winner === 'two']), 'only the identifier of the transaction that spent it is held')

      const hold = (s: LoginStore, nonce: string, branch: string): Promise<string> => counted(s, ['id:same', `nonce:${nonce}`], (rows) => {
        const held = rows.get('id:same') as { branch: string } | undefined
        return held === undefined ? { write: { 'id:same': { branch } }, result: 'first' } : { result: `second after ${held.branch}` }
      })
      const [p, q] = await Promise.all([hold(a, 'n1', 'A'), hold(b, 'n2', 'B')])
      const kept = (await a.read('id:same') as { branch: string }).branch
      assert.equal(j([p, q].sort()), j(['first', `second after ${kept}`].sort()), `round ${round}: one first contact, the other saw it`)
    }
  })

  test('login store contract: sweep removes the rows under its prefix that have run out, and no other', async () => {
    const { a, b } = await two()
    await a.transact(['s/old', 's/edge', 's/young', 's/plain', 's/text', 's/list'], () => ({ 's/old': { expires: 10 }, 's/edge': { expires: 20 }, 's/young': { expires: 21 }, 's/plain': { v: 1 }, 's/text': 'expires', 's/list': [{ expires: 1 }] }))
    // rows of another prefix that have run out by the same time, one of them a prefix's namesake
    await a.transact(['t/old', 's', 'S/old', 'x/s/old'], () => ({ 't/old': { expires: 1 }, s: { expires: 1 }, 'S/old': { expires: 1 }, 'x/s/old': { expires: 1 } }))
    assert.equal(await b.sweep('s/', 20), 2)
    assert.equal(await a.read('s/old'), undefined)
    assert.equal(await a.read('s/edge'), undefined)
    assert.ok(await a.read('s/young') !== undefined && await a.read('s/plain') !== undefined && await a.read('s/text') !== undefined && await a.read('s/list') !== undefined)
    assert.equal(j([await a.read('t/old'), await a.read('s'), await a.read('S/old'), await a.read('x/s/old')]), j([{ expires: 1 }, { expires: 1 }, { expires: 1 }, { expires: 1 }]), 'no row outside the prefix, whatever its time')
    assert.equal(await b.sweep('s/', 20), 0)
    assert.equal(await b.sweep('t/', 20), 1)
    await rejects(b.sweep('', 20), (e) => e instanceof TypeError, 'a sweep without a prefix')
  })

  test('login store contract: sweep stands in the order of the transactions: a row renewed before the sweep stays, and a transaction after the sweep finds it gone', async () => {
    for (let round = 0; round < 12; round++) {
      const { a, b } = await two()
      await a.transact(['row'], () => ({ row: { expires: 10 } }))
      const renew = (): Promise<boolean> => counted(a, ['row'], (rows) => (rows.has('row') ? { write: { row: { expires: 1000 } }, result: true } : { result: false }))
      // begun in either order, and the renewal a few turns into the sweep as well
      let renewing: Promise<boolean>, sweeping: Promise<number>
      if (round % 3 === 0) { renewing = renew(); sweeping = b.sweep('row', 50) } else if (round % 3 === 1) { sweeping = b.sweep('row', 50); renewing = renew() } else { sweeping = b.sweep('row', 50); renewing = Promise.resolve().then(renew) }
      const [renewed, swept] = await Promise.all([renewing, sweeping])
      assert.equal(j(await a.read('row')), j(renewed ? { expires: 1000 } : undefined), `round ${round}: renewed ${String(renewed)}, swept ${String(swept)}`)
      assert.equal(swept, renewed ? 0 : 1, `round ${round}`)
    }
  })

  test('login store contract: the three ends of a transaction over several rows (where the adapter can make them): failed wrote none of them; unknown may have written all of them, and a reading says which', async () => {
    const { stock, a, b } = await two()
    if (stock.fail === undefined) return
    await a.transact(['x', 'y', 'z'], () => ({ x: 0, y: 0 }))
    const bump = (): Promise<void> => a.transact(['x', 'y', 'z'], (rows) => ({ x: (rows.get('x') as number) + 1, y: (rows.get('y') as number) + 1, z: rows.has('z') ? null : true }))
    const all = async (): Promise<string> => j([await b.read('x'), await b.read('y'), await b.read('z') ?? null])
    stock.fail('failed')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'failed', 'failed')
    assert.equal(await all(), j([0, 0, null]))
    stock.fail('unknown-lost')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'unknown', 'unknown, lost')
    assert.equal(await all(), j([0, 0, null]))
    stock.fail('unknown-written')
    await rejects(bump(), (e) => e instanceof LoginStoreError && e.code === 'unknown', 'unknown, written')
    assert.equal(await all(), j([1, 1, true]), 'all three rows of the lost answer are there')
    await bump()
    assert.equal(await all(), j([2, 2, null]), 'the next transaction runs on what the lost answer wrote')
  })
}
