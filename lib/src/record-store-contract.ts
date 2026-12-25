// record-store-contract — the contract of `RecordStore` (record-store.ts) as
// an exported test suite. EXPERIMENTAL, like the port. An adapter author runs
// it against the adapter:
//
//   import { test } from 'node:test'
//   import assert from 'node:assert/strict'
//   import { recordStoreContract } from '@real-life/trust-protocol/testing'
//   recordStoreContract(async () => { const db = await freshDatabase(); return { connect: () => new MyRecordStore(db) } }, { test, assert })
//
// `open` answers a fresh, EMPTY stock each call; `connect` a store on a
// connection of its own to that stock (with `close()` where the adapter can
// close one: the suite closes and connects again, a reopening). What the
// adapter's driver can do beyond that it offers as hooks: the old port on
// the same stock, the ends of the next commit, a failing read, barriers and
// damage. A case that needs a hook the driver does not offer is reported as
// skipped, "not checked", never passed.
//
// After every outcome the suite reads the head, the token and every row of
// the stock, those the commit concerned and those it did not, through the
// second connection or a reopened one, and compares them with its own model.
// Every value names its key (`<key>#<n>`), so a value read under another key
// is seen as that.
//
// The cases of a commit at the limits (19b to 19g) take real commits of
// RECORD_LIMITS.commitBytes and .commitRows: a driver whose database lives in
// memory needs room for one such stock, and a harness with a time limit per
// case a few seconds more for a sealing adapter. That such a commit is one
// transaction is held to by reading the whole stock (head, every row, the
// old port's value) through the second connection while it runs: the old one
// under the old token, the new one under the token the commit returns. That
// can miss a short gap, and a driver that gives one connection twice has the
// case reported as not checked. The outcomes that write nothing need the hook
// `fail` (19e), the kinds `create`, `stage`, `discard` and `activate` the
// hook `oldPort` (19f, 19g).
//
// What the suite cannot force from outside: a synchronous error after an
// accepted write, a request error, an abort after the last request's success
// in the database itself, a real quota end, a lost connection, a restart,
// sealed rows moved between keys and databases, real exclusivity of the
// host. An adapter is tested for those against its database and host.
import { jcs } from './core.js'
import type { Json } from './core.js'
import type { Store } from './ports.js'
import type { OpaqueHolderState } from './state.js'
import { RECORD_LIMITS, RecordStoreError, recordCommitMeasure, recordTextBytes } from './record-store.js'
import type { RecordChange, RecordCommitResult, RecordHead, RecordRow, RecordScanRange, RecordStore } from './record-store.js'
import type { RecordDamage, RecordFault, RecordHold } from './record-store-memory.js'

/** A connection the suite can close; without `close` a reopening only connects again. */
export type RecordStoreConnection = RecordStore & { close? (): unknown }

/** One fresh stock and what its driver can do with it. */
export interface RecordStock {
  /** a store on a connection of its own to this stock */
  connect (): RecordStoreConnection | Promise<RecordStoreConnection>
  /** the old port (`Store`) on this stock: an older library's reader and writer of the legacy value */
  oldPort? (): Store | Promise<Store>
  /** make the next commit on this stock end as said */
  fail? (fault: RecordFault): void
  /** make the next read call on this stock fail (`failed`) */
  failRead? (): void
  /** a barrier at the next read call or commit on this stock, between its version check and its row fetch where an
   *  adapter has a gap there, else before its transaction */
  hold? (point: 'read' | 'commit'): RecordHold
  /** damage the stock as only a fault outside the port could */
  damage? (what: RecordDamage): void | Promise<void>
}

/** The slice of node:test and node:assert the suite uses. A test context with `skip` marks a case not checked. */
export interface RecordStoreHarness {
  test: (name: string, fn: (t?: { skip?: (message?: string) => void }) => Promise<void>) => unknown
  assert: {
    equal: (actual: unknown, expected: unknown, message?: string) => void
    ok: (value: unknown, message?: string) => void
  }
}

const j = (x: unknown): string => (x === undefined ? 'undefined' : jcs(x as Json))
/** a value that names its key */
const val = (key: string, n = 0): string => `${key}#${n}`
const row = (key: string, n = 0): RecordRow => ({ key, value: val(key, n) })
/** the lock the suite hands over: canonical JSON text */
const LOCK = '{"lock":"record-store-contract"}'
const LEGACY = { codec: 1, stock: 'legacy' }
const LEGACY2 = { codec: 1, stock: 'legacy, written again' }
/** the lowest key there is */
const LOWEST = '-'
const byCodeUnit = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0)
const isError = (code: 'failed' | 'unknown' | 'damaged') => (e: unknown): boolean =>
  (e instanceof RecordStoreError || (e as { name?: unknown } | null)?.name === 'RecordStoreError') && (e as RecordStoreError).code === code
const isTypeError = (e: unknown): boolean => e instanceof TypeError
const turns = async (n: number): Promise<void> => { for (let i = 0; i < n; i++) await Promise.resolve() }
/** small deterministic numbers for generated cases */
const seeded = (seed: number) => (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }

export function recordStoreContract (open: () => Promise<RecordStock> | RecordStock, { test, assert }: RecordStoreHarness): void {
  const T = (name: string, fn: (t?: { skip?: (message?: string) => void }) => Promise<void>): void => { test(`record store contract ${name}`, fn) }
  const two = async (): Promise<{ stock: RecordStock, a: RecordStoreConnection, b: RecordStoreConnection }> => {
    const stock = await open()
    return { stock, a: await stock.connect(), b: await stock.connect() }
  }
  const reopen = async (stock: RecordStock, s: RecordStoreConnection): Promise<RecordStoreConnection> => {
    if (typeof s.close === 'function') await s.close()
    return stock.connect()
  }
  /** a case that needs hooks the driver does not offer: not checked, said as that */
  const needs = (t: { skip?: (message?: string) => void } | undefined, stock: RecordStock, hooks: Array<keyof RecordStock>): boolean => {
    const missing = hooks.filter((h) => typeof stock[h] !== 'function')
    if (missing.length === 0) return true
    t?.skip?.(`not checked: the driver offers no ${missing.join(', ')}`)
    return false
  }
  const rejects = async (p: Promise<unknown>, what: (e: unknown) => boolean, message: string): Promise<void> => {
    let thrown: unknown, threw = false
    try { await p } catch (e) { threw = true; thrown = e }
    assert.ok(threw && what(thrown), `${message}${threw ? `: ${String(thrown)}` : ': it resolved'}`)
  }
  /** the tokens of one case: every successful commit gives one it never gave */
  const tokenBook = () => {
    const seen = new Set<string>()
    return {
      fresh (v: unknown, message: string): string {
        assert.ok(typeof v === 'string', `${message}: a token is text`)
        assert.ok(!seen.has(v as string), `${message}: the token is fresh (${String(v)})`)
        seen.add(v as string)
        return v as string
      },
      note (v: string): void { seen.add(v) },
      has: (v: string): boolean => seen.has(v),
    }
  }
  /** a commit that must succeed: a rejection is a failed assertion at this step, not a throw somewhere */
  const committed = async (p: Promise<RecordCommitResult> | RecordCommitResult, message: string): Promise<string> => {
    let r: RecordCommitResult
    try { r = await p } catch (e) { assert.ok(false, `${message}: the commit succeeds (it rejects: ${String(e)})`); throw e }
    assert.ok(r.ok, `${message}: the commit succeeds (${j(r)})`)
    return (r as { version: string }).version
  }
  /** how a page is larger than the port allows, or null: `limit` rows, and `pageBytes` in keys and values, but for the
   *  one row a page always has. A page may stop before either: then it says more. */
  const pageOver = (limit: number, rows: readonly RecordRow[]): string | null => {
    if (rows.length > limit) return `a page is over its limit: ${rows.length} rows where ${limit} were asked`
    const bytes = rows.reduce((n, x) => n + recordTextBytes(x.key) + recordTextBytes(x.value), 0)
    return rows.length <= 1 || bytes <= RECORD_LIMITS.pageBytes ? null : `a page is over ${RECORD_LIMITS.pageBytes} bytes: ${bytes} in ${rows.length} rows`
  }
  /**
   * How a page differs from what the port promises of it, or null. `stock`: every row of the stock, in key order. The
   * page begins with the first row of its range, goes on row by row in key order, keeps its two bounds, and says more
   * exactly where the range has a further row; so an empty page never says more.
   */
  const pageDiffers = (stock: readonly RecordRow[], range: RecordScanRange, page: { rows: readonly RecordRow[], more: boolean }): string | null => {
    const { from, to, after, limit } = range
    const first = stock.findIndex((r) => r.key >= from && (after === undefined || r.key > after))
    const start = first < 0 ? stock.length : first
    const beyond = to === undefined ? -1 : stock.findIndex((r) => r.key >= to)
    const end = Math.max(start, beyond < 0 ? stock.length : beyond)
    for (const [i, x] of page.rows.entries()) {
      const y = start + i < end ? stock[start + i] : undefined
      if (y === undefined || x.key !== y.key || x.value !== y.value) return `the rows are not all there and no other: ${x.key} stands where ${y === undefined ? 'no row' : y.key} should`
    }
    const over = pageOver(limit, page.rows)
    if (over !== null) return over
    const left = end - start - page.rows.length
    if (left > 0 && page.rows.length === 0) return `the rows are not all there: an empty page where ${left} are left`
    if (left > 0 && page.more !== true) return `the rows are not all there: a page does not say more where ${left} are left`
    return left > 0 || page.more === false ? null : 'a page says more where no further row is in the range'
  }
  /** every row of the stock, page by page, without a version; nothing else may be running */
  const everyRow = async (s: RecordStore, message: string): Promise<RecordRow[]> => {
    const out: RecordRow[] = []
    let after: string | undefined
    // as many full pages as one commit fills, twice; a scan that never ends is told by that
    for (let pages = 0; pages < 100 + 2 * Math.ceil(RECORD_LIMITS.commitRows / RECORD_LIMITS.scanLimit); pages++) {
      const r = await s.scan(after === undefined ? { from: LOWEST, limit: RECORD_LIMITS.scanLimit } : { from: LOWEST, after, limit: RECORD_LIMITS.scanLimit })
      assert.ok(r.ok, `${message}: a scan without version answers rows`)
      if (!r.ok) return out
      assert.ok(r.rows.length > 0 || (pages === 0 && !r.more), `${message}: a page says more exactly where a further row is`)
      const over = pageOver(RECORD_LIMITS.scanLimit, r.rows)
      assert.ok(over === null, `${message}: ${String(over)}`)
      out.push(...r.rows)
      if (!r.more) return out
      after = r.rows[r.rows.length - 1].key
    }
    assert.ok(false, `${message}: the scan ends`)
    return out
  }
  /** the whole stock against the model: every row concerned and not concerned */
  const rowsAre = async (s: RecordStore, model: ReadonlyMap<string, string>, message: string): Promise<void> => {
    const have = (await everyRow(s, message)).map((r) => [r.key, r.value])
    const want = [...model].sort((x, y) => byCodeUnit(x[0], y[0]))
    assert.equal(j(have), j(want), `${message}: the rows of the stock`)
  }
  const headIs = async (s: RecordStore, want: RecordHead, message: string): Promise<void> => {
    const h = await s.readHead()
    assert.equal(j(h), j(want), `${message}: the head`)
  }
  const tokenOf = async (s: RecordStore): Promise<string | null> => {
    const h = await s.readHead()
    return h.kind === 'empty' ? null : h.version
  }
  const create = async (s: RecordStore, tokens: ReturnType<typeof tokenBook>, head = 'h0', put: RecordRow[] = [], message = 'create'): Promise<string> =>
    tokens.fresh(await committed(s.commit(null, { kind: 'create', head, lock: LOCK, put }), message), message)
  /** the old port reads the lock: as the text handed over, or as its JSON */
  const isLock = (state: unknown): boolean => (typeof state === 'string' ? state : j(state)) === LOCK
  const write = (head: string, parts: { put?: RecordRow[], add?: RecordRow[], del?: string[] } = {}): RecordChange => ({ kind: 'write', head, ...parts })
  const apply = (model: Map<string, string>, parts: { put?: RecordRow[], add?: RecordRow[], del?: string[] }): void => {
    for (const r of [...(parts.put ?? []), ...(parts.add ?? [])]) model.set(r.key, r.value)
    for (const k of parts.del ?? []) model.delete(k)
  }

  T('1: append only: the rows are readable, the token is new, and both are there after reopening', async () => {
    const { stock, a, b } = await two()
    const tokens = tokenBook()
    const model = new Map<string, string>()
    let v = await create(a, tokens)
    for (const step of [['l/a/000001', 'l/a/000002'], ['l/a/000003']]) {
      const parts = { add: step.map((k) => row(k)) }
      v = tokens.fresh(await committed(a.commit(v, write('h0', parts)), '1: an append with the same head text'), '1: an append with the same head text')
      apply(model, parts)
      await headIs(b, { kind: 'records', version: v, head: 'h0' }, '1: after the append, read by the other connection')
      await rowsAre(b, model, '1: after the append, read by the other connection')
    }
    const a2 = await reopen(stock, a)
    await headIs(a2, { kind: 'records', version: v, head: 'h0' }, '1: after reopening')
    await rowsAre(a2, model, '1: after reopening')
  })

  T('2: an append and a state change with an abort injected after every write: both or neither', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['fail'])) return
    const tokens = tokenBook()
    const model = new Map<string, string>([['s/1', val('s/1')], ['l/a/1', val('l/a/1')]])
    const v = await create(a, tokens, 'h0', [row('s/1'), row('l/a/1')])
    const parts = { put: [row('s/1', 1)], add: [row('l/a/2')] }
    for (let n = 0; n <= 6; n++) {
      stock.fail!({ end: 'abort', after: n })
      await rejects(a.commit(v, write('h1', parts)), isError('failed'), `2: an abort after ${n} writes ends failed`)
      await headIs(b, { kind: 'records', version: v, head: 'h0' }, `2: an abort after ${n} writes leaves the head and the token`)
      await rowsAre(b, model, `2: an abort after ${n} writes leaves neither`)
    }
    const w = tokens.fresh(await committed(a.commit(v, write('h1', parts)), '2: without a fault'), '2: without a fault')
    apply(model, parts)
    await headIs(b, { kind: 'records', version: w, head: 'h1' }, '2: without a fault')
    await rowsAre(b, model, '2: without a fault: both')
  })

  T('3: two commits prepared on the same token: one wins, nothing of the loser is visible, the loser adds its keys in its retry', async () => {
    for (let round = 0; round < 8; round++) {
      const { a, b } = await two()
      const tokens = tokenBook()
      const v = await create(a, tokens, 'h0', [row('s/x')])
      const ofA = { put: [row('s/x', 1)], add: [row('l/a/A')] }
      const ofB = { put: [row('s/x', 2)], add: [row('l/a/B')] }
      const pa = a.commit(v, write('hA', ofA))
      const pb = turns(round).then(() => b.commit(v, write('hB', ofB)))
      const [x, y] = await Promise.all([pa, pb])
      assert.equal([x, y].filter((r) => r.ok).length, 1, `3: round ${round}: exactly one of two commits on one token succeeds (${j([x, y])})`)
      const aWon = x.ok
      const loser = aWon ? y : x
      assert.equal(j(loser), j({ ok: false, reason: 'conflict' }), `3: round ${round}: the loser is a conflict`)
      const won = tokens.fresh(await committed(aWon ? x : y, '3'), `3: round ${round}: the winner's token`)
      const model = new Map([['s/x', val('s/x')]])
      apply(model, aWon ? ofA : ofB)
      await headIs(b, { kind: 'records', version: won, head: aWon ? 'hA' : 'hB' }, `3: round ${round}: the winner's head`)
      await rowsAre(b, model, `3: round ${round}: nothing of the loser is visible`)
      const retry = aWon ? { add: ofB.add } : { add: ofA.add }
      const again = tokens.fresh(await committed((aWon ? b : a).commit(won, write('hR', retry)), `3: round ${round}: the loser's retry`), `3: round ${round}: the retry`)
      apply(model, retry)
      await headIs(a, { kind: 'records', version: again, head: 'hR' }, `3: round ${round}: after the retry`)
      await rowsAre(a, model, `3: round ${round}: the loser's keys after its retry`)
    }
  })

  T('4: two creates from null at once, one wins; then A, B, A with identical text and reopening: every token is new, every older token conflicts', async () => {
    for (let round = 0; round < 4; round++) {
      const { a, b } = await two()
      const [x, y] = await Promise.all([a.commit(null, { kind: 'create', head: 'ha', lock: LOCK }), turns(round).then(() => b.commit(null, { kind: 'create', head: 'hb', lock: LOCK }))])
      assert.equal([x, y].filter((r) => r.ok).length, 1, `4: round ${round}: one of two creates succeeds (${j([x, y])})`)
      assert.equal(j(x.ok ? y : x), j({ ok: false, reason: 'conflict' }), `4: round ${round}: the other is a conflict`)
      await headIs(a, { kind: 'records', version: await committed(x.ok ? x : y, '4'), head: x.ok ? 'ha' : 'hb' }, `4: round ${round}: the winner's head`)
    }
    const { stock, a } = await two()
    const tokens = tokenBook()
    const all: string[] = []
    let s = a
    let v = await create(s, tokens, 'A')
    all.push(v)
    for (const [i, text] of ['B', 'A', 'A', 'B', 'A'].entries()) {
      s = await reopen(stock, s)
      v = tokens.fresh(await committed(s.commit(v, write(text)), `4: commit ${i + 2}`), `4: commit ${i + 2} (${text}) after reopening`)
      all.push(v)
    }
    const last = await stock.connect()
    for (const old of [null, ...all.slice(0, -1)]) {
      assert.equal(j(await last.commit(old, write('stale'))), j({ ok: false, reason: 'conflict' }), `4: the older token ${String(old)} conflicts`)
    }
    await headIs(last, { kind: 'records', version: v, head: 'A' }, '4: no stale commit changed the head or the token')
  })

  T('4b: a create and an old-port write from empty at once: one wins', async (t) => {
    for (let round = 0; round < 4; round++) {
      const { stock, a } = await two()
      if (!needs(t, stock, ['oldPort'])) return
      const old = await stock.oldPort!()
      const [x, y] = await Promise.all([a.commit(null, { kind: 'create', head: 'h0', lock: LOCK }), turns(round).then(() => old.commit(null, LEGACY as unknown as OpaqueHolderState))])
      assert.equal([x.ok, y.ok].filter(Boolean).length, 1, `4b: round ${round}: one of the create and the old write succeeds (${j([x, y])})`)
      const h = await a.readHead()
      assert.equal(h.kind, x.ok ? 'records' : 'legacy', `4b: round ${round}: the state of the winner`)
    }
  })

  T('5: add meets a row: exists with the first such key and nothing written; a stale token wins over an occupied add; a collision after a put and a del leaves nothing', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const model = new Map<string, string>()
    const first = { put: [row('s/1'), row('s/2')], add: [row('c/1'), row('c/2')] }
    const v0 = await create(a, tokens)
    const v1 = tokens.fresh(await committed(a.commit(v0, write('h1', first)), '5'), '5')
    apply(model, first)
    const occupied = await a.commit(v1, write('h2', { add: [row('c/new'), row('c/2', 9), row('c/1', 9)] }))
    assert.equal(j(occupied), j({ ok: false, reason: 'exists', key: 'c/2' }), '5: exists names the first added key that has a row')
    await headIs(b, { kind: 'records', version: v1, head: 'h1' }, '5: exists writes nothing')
    await rowsAre(b, model, '5: exists writes nothing, and add never overwrites')
    const mixed = await a.commit(v1, write('h2', { put: [row('s/1', 5)], del: ['s/2'], add: [row('c/3'), row('c/1', 5)] }))
    assert.equal(j(mixed), j({ ok: false, reason: 'exists', key: 'c/1' }), '5: a collision after a put and a del')
    await headIs(b, { kind: 'records', version: v1, head: 'h1' }, '5: a collision after a put and a del')
    await rowsAre(b, model, '5: a collision after a put and a del leaves nothing standing')
    const v2 = tokens.fresh(await committed(b.commit(v1, write('h2', { put: [row('s/1', 1)], del: ['nothing/here'] })), '5: put replaces, del of a missing key'), '5')
    apply(model, { put: [row('s/1', 1)] })
    const stale = await a.commit(v1, write('h3', { add: [row('c/1', 7)] }))
    assert.equal(j(stale), j({ ok: false, reason: 'conflict' }), '5: a stale token and an occupied add: conflict, not exists')
    await headIs(b, { kind: 'records', version: v2, head: 'h2' }, '5: the stale commit wrote nothing')
    await rowsAre(b, model, '5: put replaced, del of a missing key was no error, the stale commit wrote nothing')
  })

  T('6: a late place: …/000000000007 committed before …/000000000005, a scan answers them in key order', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    let v = await create(a, tokens)
    for (const p of ['000000000007', '000000000005', '000000000006']) v = tokens.fresh(await committed(a.commit(v, write('h', { add: [row(`l/w/x/${p}`)] })), '6'), '6')
    const r = await b.scan({ from: 'l/w/x/', to: 'l/w/x0', limit: 10 })
    assert.equal(j(r), j({ ok: true, rows: ['5', '6', '7'].map((d) => row(`l/w/x/00000000000${d}`)), more: false }), '6: the places in key order')
    const firstPage = await b.scan({ from: 'l/w/x/', to: 'l/w/x0', limit: 1 }, v)
    assert.equal(j(firstPage), j({ ok: true, rows: [row('l/w/x/000000000005')], more: true }), '6: the first page with limit 1')
  })

  T('7: unknown outcome: the commit rejects unknown; reopened, the attempt row is there exactly when it was written, and stays so after a foreign commit and another reopening', async (t) => {
    for (const written of [true, false]) {
      const { stock, a, b } = await two()
      if (!needs(t, stock, ['fail'])) return
      const tokens = tokenBook()
      const v0 = await create(a, tokens)
      const v1 = tokens.fresh(await committed(a.commit(v0, write('h1', { put: [row('s/1')] })), '7'), '7')
      // read as a library does before it commits
      assert.equal(j(await a.get(['a/att1', 's/1'])), j({ ok: true, rows: [row('s/1')] }), '7: before the attempt')
      stock.fail!({ end: 'unknown', written })
      await rejects(a.commit(v1, write('h2', { add: [row('a/att1')], put: [row('s/1', 1)] })), isError('unknown'), `7 (written ${String(written)}): the commit rejects unknown`)
      const model = new Map([['s/1', val('s/1')]])
      if (written) apply(model, { add: [row('a/att1')], put: [row('s/1', 1)] })
      const settle = async (s: RecordStore, where: string): Promise<string> => {
        const h = await s.readHead()
        const got = await s.get(['a/att1', 's/1'])
        assert.ok(h.kind === 'records' && got.ok, `${where}: readable`)
        const there = got.ok && got.rows.some((r) => r.key === 'a/att1')
        const moved = h.kind === 'records' && h.version !== v1
        assert.equal(j({ there, moved }), j({ there: written, moved: written }), `${where}: the attempt row and the token tell the same, and what was written`)
        assert.equal(j(got.ok && got.rows), j(written ? [row('a/att1'), row('s/1', 1)] : [row('s/1')]), `${where}: the rows of the attempt`)
        return (h as { version: string }).version
      }
      const a2 = await reopen(stock, a)
      const v2 = await settle(a2, `7 (written ${String(written)}): reopened`)
      await settle(b, `7 (written ${String(written)}): the other connection`)
      if (written) {
        tokens.fresh(v2, '7: the written attempt has a fresh token')
        assert.equal(j(await a2.commit(v1, write('again'))), j({ ok: false, reason: 'conflict' }), '7: the token before the written attempt conflicts')
      }
      const v3 = tokens.fresh(await committed(b.commit(v2, write('h3', { add: [row('f/1')] })), '7: a foreign commit'), '7: a foreign commit')
      apply(model, { add: [row('f/1')] })
      const a3 = await reopen(stock, a2)
      const h = await a3.readHead()
      assert.equal(h.kind === 'records' && h.version, v3, `7 (written ${String(written)}): after the foreign commit and reopening: the head`)
      await rowsAre(a3, model, `7 (written ${String(written)}): after the foreign commit and reopening, the same answer`)
    }
  })

  T('7b: a failed read rejects failed and changes nothing: the next read answers the same', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['failRead'])) return
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', [row('s/1')])
    for (const read of [() => a.readHead(), () => a.get(['s/1']), () => a.scan({ from: LOWEST, limit: 5 }), () => a.get(['s/1'], v)]) {
      stock.failRead!()
      await rejects(read(), isError('failed'), '7b: the failed read')
      await headIs(b, { kind: 'records', version: v, head: 'h0' }, '7b: after the failed read')
      await rowsAre(a, new Map([['s/1', val('s/1')]]), '7b: after the failed read')
    }
  })

  T('8: a scan without version over a range that only grows, up to a key bound taken at the start, answers exactly the rows up to it', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const place = (n: number): string => `l/a/${String(n).padStart(6, '0')}`
    let v = await create(a, tokens, 'h0', Array.from({ length: 9 }, (_, i) => row(place(i + 1))))
    const bound = place(9)
    const got: RecordRow[] = []
    let after: string | undefined, n = 10
    for (let pages = 0; pages < 20; pages++) {
      const range: RecordScanRange = { from: 'l/a/', to: `${bound}-`, limit: 2 }
      if (after !== undefined) range.after = after
      const r = await b.scan(range)
      assert.ok(r.ok, '8: a page')
      if (!r.ok) return
      got.push(...r.rows)
      assert.equal(j([r.rows.length <= 2, r.more]), j([true, got.length < 9]), '8: a page keeps its limit and says more exactly where a further row is up to the bound')
      // meanwhile the range grows above the bound, and other rows change
      v = tokens.fresh(await committed(a.commit(v, write('h0', { add: [row(place(n++))], put: [row('s/1', n)] })), '8: a commit between pages'), '8')
      if (!r.more) break
      after = r.rows[r.rows.length - 1].key
    }
    assert.equal(j(got), j(Array.from({ length: 9 }, (_, i) => row(place(i + 1)))), '8: exactly the rows up to the bound')
  })

  T('9: a del of rows and the add of their replacement in one commit, aborted after every write: the old rows or the new one', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['fail'])) return
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', [row('s/old/1'), row('s/old/2')])
    const model = new Map([['s/old/1', val('s/old/1')], ['s/old/2', val('s/old/2')]])
    const parts = { del: ['s/old/1', 's/old/2'], add: [row('s/new')] }
    for (let n = 0; n <= 6; n++) {
      stock.fail!({ end: 'abort', after: n })
      await rejects(a.commit(v, write('h1', parts)), isError('failed'), `9: an abort after ${n} writes`)
      await rowsAre(b, model, `9: an abort after ${n} writes leaves the old rows`)
    }
    tokens.fresh(await committed(a.commit(v, write('h1', parts)), '9'), '9')
    apply(model, parts)
    await rowsAre(b, model, '9: without a fault, the new row alone')
  })

  T('10: a full disk and a failure before writing: failed, nothing written, readable, a later commit succeeds', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['fail'])) return
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', [row('s/1')])
    const model = new Map([['s/1', val('s/1')]])
    for (const fault of [{ end: 'full' }, { end: 'failed' }] as RecordFault[]) {
      stock.fail!(fault)
      await rejects(a.commit(v, write('h1', { put: [row('s/1', 1)], add: [row('s/2')] })), isError('failed'), `10: ${fault.end} ends failed`)
      await headIs(b, { kind: 'records', version: v, head: 'h0' }, `10: ${fault.end}: nothing written, readable`)
      await rowsAre(b, model, `10: ${fault.end}: nothing written`)
    }
    tokens.fresh(await committed(a.commit(v, write('h1', { put: [row('s/1', 1)] })), '10: the later commit'), '10: the later commit')
  })

  /** every change kind, for the refusals by state */
  const kinds = (): Record<RecordChange['kind'], RecordChange> => ({
    write: write('hx'),
    create: { kind: 'create', head: 'hx', lock: LOCK },
    stage: { kind: 'stage', progress: 'px' },
    discard: { kind: 'discard', progress: null },
    activate: { kind: 'activate', head: 'hx', lock: LOCK },
  })
  const misfits = async (s: RecordStore, token: string | null, fitting: Array<RecordChange['kind']>, where: string): Promise<void> => {
    const before = await s.readHead()
    for (const [kind, change] of Object.entries(kinds())) {
      if (fitting.includes(kind as RecordChange['kind'])) continue
      await rejects(s.commit(token, change), isTypeError, `11: a ${kind} on ${where} is refused`)
      assert.equal(j(await s.readHead()), j(before), `11: the refused ${kind} on ${where} wrote nothing`)
    }
  }

  T('11: readHead first; empty and records; a change kind that does not fit the state is refused; a create on a store that is not empty conflicts', async () => {
    const { a, b } = await two()
    await headIs(a, { kind: 'empty' }, '11: a fresh stock')
    await misfits(a, null, ['create'], 'empty')
    const tokens = tokenBook()
    const v = await create(a, tokens)
    await headIs(b, { kind: 'records', version: v, head: 'h0' }, '11: after create')
    await misfits(b, v, ['write'], 'records')
    assert.equal(j(await b.commit(null, kinds().create)), j({ ok: false, reason: 'conflict' }), '11: a create on records conflicts')
  })

  T('11b: legacy and moving: readHead says so; a change kind that does not fit is refused', async (t) => {
    const { stock, a } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const old = await stock.oldPort!()
    assert.ok((await old.commit(null, LEGACY as unknown as OpaqueHolderState)).ok, '11b: the old port writes the legacy value')
    const h = await a.readHead()
    assert.ok(h.kind === 'legacy' && j(h.state) === j(LEGACY), `11b: legacy (${j(h)})`)
    const lv = (h as { version: string }).version
    await misfits(a, lv, ['stage'], 'legacy')
    const mv = await committed(a.commit(lv, { kind: 'stage', progress: 'p1' }), '11b: stage')
    const m = await a.readHead()
    assert.equal(j(m), j({ kind: 'moving', version: mv, state: LEGACY, progress: 'p1' }), '11b: moving')
    await misfits(a, mv, ['stage', 'discard', 'activate'], 'moving')
  })

  T('12: a legacy stock moves: staged in pages, read back with the version, activated; an old-port write conflicts every prepared step; after the switch the old port finds the lock; after discard(null) the token is new', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const tokens = tokenBook()
    const old = await stock.oldPort!()
    const o1 = await old.commit(null, LEGACY as unknown as OpaqueHolderState)
    assert.ok(o1.ok, '12: the old port writes')
    const legacy = await a.readHead()
    assert.ok(legacy.kind === 'legacy', '12: legacy')
    const l0 = tokens.fresh((legacy as { version: string }).version, '12: the legacy token')
    const m1 = tokens.fresh(await committed(a.commit(l0, { kind: 'stage', progress: 'p1', put: [row('s/1/a'), row('s/1/b')] }), '12: stage page 1'), '12: stage page 1')
    await headIs(b, { kind: 'moving', version: m1, state: LEGACY, progress: 'p1' }, '12: after stage page 1')
    const seenOld = await old.read()
    assert.equal(j([seenOld.state, seenOld.version]), j([LEGACY, o1.ok && o1.version]), '12: stage never touches the old value')
    const m2 = tokens.fresh(await committed(a.commit(m1, { kind: 'stage', progress: 'p2', put: [row('s/1/c')] }), '12: stage page 2'), '12: stage page 2')
    const staged = [row('s/1/a'), row('s/1/b'), row('s/1/c')]
    assert.equal(j(await b.get(staged.map((r) => r.key), m2)), j({ ok: true, rows: staged }), '12: read back with the version')
    assert.equal(j(await b.scan({ from: 's/', to: 's0', limit: 10 }, m2)), j({ ok: true, rows: staged, more: false }), '12: scanned back with the version')
    // an older library writes its value now
    const o2 = await old.commit(o1.ok ? o1.version : null, LEGACY2 as unknown as OpaqueHolderState)
    assert.ok(o2.ok, '12: the old port can still write while the move is prepared')
    const after = await b.readHead()
    assert.ok(after.kind === 'moving' && j(after.state) === j(LEGACY2) && after.progress === 'p2', `12: moving, with the old port's value (${j(after)})`)
    const m3 = tokens.fresh((after as { version: string }).version, '12: the old-port write changes the token')
    const conflict = j({ ok: false, reason: 'conflict' })
    assert.equal(j(await a.commit(m2, { kind: 'stage', progress: 'p3', put: [row('s/1/d')] })), conflict, '12: after an old-port write, a prepared stage conflicts')
    assert.equal(j(await b.get(['s/1/a'], m2)), conflict, '12: after an old-port write, a read with the version conflicts')
    assert.equal(j(await b.scan({ from: 's/', limit: 10 }, m2)), conflict, '12: after an old-port write, a scan with the version conflicts')
    assert.equal(j(await a.commit(m2, { kind: 'activate', head: 'h1', lock: LOCK })), conflict, '12: after an old-port write, activate conflicts')
    assert.equal(j(await a.commit(m2, { kind: 'discard', progress: null, del: staged.map((r) => r.key) })), conflict, '12: after an old-port write, discard conflicts')
    // the library discards and plans anew
    const d1 = tokens.fresh(await committed(a.commit(m3, { kind: 'discard', progress: 'p-gone', del: ['s/1/a'] }), '12: discard a page'), '12: discard a page')
    const d2 = tokens.fresh(await committed(a.commit(d1, { kind: 'discard', progress: null, del: ['s/1/b', 's/1/c'] }), '12: discard(null)'), '12: discard(null): the legacy token never had before')
    await headIs(b, { kind: 'legacy', version: d2, state: LEGACY2 }, '12: legacy again after discard(null)')
    await rowsAre(b, new Map(), '12: no row after discard(null)')
    const n1 = tokens.fresh(await committed(a.commit(d2, { kind: 'stage', progress: 'q1', put: [row('s/2/a')] }), '12: a new move'), '12: a new move')
    const act = tokens.fresh(await committed(a.commit(n1, { kind: 'activate', head: 'h1', lock: LOCK, put: [row('s/2/b')] }), '12: activate'), '12: activate')
    await headIs(b, { kind: 'records', version: act, head: 'h1' }, '12: records after activate')
    await rowsAre(b, new Map([['s/2/a', val('s/2/a')], ['s/2/b', val('s/2/b')]]), '12: the rows after activate')
    const lockSeen = await old.read()
    assert.ok(isLock(lockSeen.state), `12: after the switch the old port finds the lock (${j(lockSeen.state)})`)
    assert.ok(lockSeen.version !== (o2.ok && o2.version), '12: the lock has a version of its own')
    assert.equal(j(await old.commit(o2.ok ? o2.version : null, LEGACY as unknown as OpaqueHolderState)), conflict, '12: an old-port write prepared before the switch conflicts')
    await headIs(b, { kind: 'records', version: act, head: 'h1' }, '12: the conflicting old write changed nothing')
  })

  T('12b: a move aborted after each page, after the check, at the switch, during discard, and after the switch: the stock stays as it was and the old value readable', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['oldPort', 'fail'])) return
    const old = await stock.oldPort!()
    assert.ok((await old.commit(null, LEGACY as unknown as OpaqueHolderState)).ok, '12b: legacy')
    const tokens = tokenBook()
    const aborted = async (token: string, change: RecordChange, where: string): Promise<void> => {
      const before = j(await b.readHead())
      const rows = await everyRow(b, where)
      for (const n of [0, 1, 2, 5]) {
        stock.fail!({ end: 'abort', after: n })
        await rejects(a.commit(token, change), isError('failed'), `12b: ${where}: an abort after ${n} writes`)
        assert.equal(j(await b.readHead()), before, `12b: ${where}: an abort after ${n} writes leaves the head`)
        assert.equal(j(await everyRow(b, where)), j(rows), `12b: ${where}: an abort after ${n} writes leaves the rows`)
        const oldState = (await old.read()).state
        assert.ok(before.includes('"records"') ? isLock(oldState) : j(oldState) === j(LEGACY), `12b: ${where}: the old value is readable (${j(oldState)})`)
      }
    }
    const l0 = (await a.readHead() as { version: string }).version
    await aborted(l0, { kind: 'stage', progress: 'p1', put: [row('s/a'), row('s/b')] }, 'the first page')
    const m1 = tokens.fresh(await committed(a.commit(l0, { kind: 'stage', progress: 'p1', put: [row('s/a'), row('s/b')] }), '12b'), '12b')
    await aborted(m1, { kind: 'stage', progress: 'p2', put: [row('s/c')] }, 'a later page')
    const m2 = tokens.fresh(await committed(a.commit(m1, { kind: 'stage', progress: 'p2', put: [row('s/c')] }), '12b'), '12b')
    assert.ok((await b.get(['s/a', 's/b', 's/c'], m2)).ok, '12b: the check reads')
    await aborted(m2, { kind: 'activate', head: 'h1', lock: LOCK, put: [row('s/d')] }, 'the switch')
    await aborted(m2, { kind: 'discard', progress: null, del: ['s/a', 's/b', 's/c'] }, 'a discard')
    const act = tokens.fresh(await committed(a.commit(m2, { kind: 'activate', head: 'h1', lock: LOCK }), '12b: activate'), '12b: activate')
    await aborted(act, write('h2', { put: [row('s/a', 1)], del: ['s/b'] }), 'after the switch')
  })

  /** a damaged stock: readHead, every read and every commit reject `damaged`, and nothing is created over it */
  const damagedEverywhere = async (s: RecordStore, token: string | null, where: string): Promise<void> => {
    await rejects(s.readHead(), isError('damaged'), `${where}: readHead rejects damaged`)
    await rejects(s.get(['s/1']), isError('damaged'), `${where}: a get rejects damaged`)
    await rejects(s.scan({ from: LOWEST, limit: 10 }), isError('damaged'), `${where}: a scan rejects damaged`)
    if (token !== null) {
      await rejects(s.get(['s/1'], token), isError('damaged'), `${where}: a get with the version rejects damaged`)
      await rejects(s.commit(token, write('h9', { put: [row('s/9')] })), isError('damaged'), `${where}: a write rejects damaged`)
    }
    await rejects(s.commit(null, { kind: 'create', head: 'h9', lock: LOCK }), isError('damaged'), `${where}: a create over it rejects damaged`)
    await rejects(s.readHead(), isError('damaged'), `${where}: readHead still rejects damaged, nothing was written`)
  }

  T('13: a head whose lock an old-port write replaced is damaged: readHead, reads and commits reject damaged, never empty, nothing is created over it', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', [row('s/1')])
    const old = await stock.oldPort!()
    const lock = await old.read()
    assert.ok(isLock(lock.state), '13: the old port finds the lock after create')
    assert.ok((await old.commit(lock.version, LEGACY as unknown as OpaqueHolderState)).ok, '13: a raw old port replaces the lock')
    await damagedEverywhere(b, v, '13: a head without the lock')
    const a2 = await reopen(stock, a)
    await damagedEverywhere(a2, v, '13: a head without the lock, reopened')
  })

  T('13b: a head without the lock, the lock without a head (damaged, not legacy), rows without either: readHead, reads and commits reject damaged', async (t) => {
    const cases: Array<[RecordDamage, string]> = [['drop-lock', 'records'], ['drop-head', 'records'], ['stray-row', 'empty'], ['stray-row', 'legacy']]
    for (const [what, on] of cases) {
      const { stock, a, b } = await two()
      if (!needs(t, stock, on === 'legacy' ? ['damage', 'oldPort'] : ['damage'])) return
      let token: string | null = null
      if (on === 'records') token = await create(a, tokenBook(), 'h0', [row('s/1')])
      if (on === 'legacy') {
        assert.ok((await (await stock.oldPort!()).commit(null, LEGACY as unknown as OpaqueHolderState)).ok, '13b: legacy')
        token = (await a.readHead() as { version: string }).version
      }
      await stock.damage!(what)
      await damagedEverywhere(b, token, `13b: ${what} on ${on}`)
    }
  })

  T('14: get: the hits in the order asked, a gap left out, an empty text and a leading U+FEFF kept; two stocks with the same key do not mix', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const kept = [row('g/1'), row('g/2'), row('g/3'), { key: 'g/empty', value: '' }, { key: 'g/bom', value: '\uFEFFbom' }, { key: 'g/wide', value: 'ä€😀' }]
    const v = await create(a, tokens, 'h0', kept)
    const ask = ['g/3', 'g/1', 'g/missing', 'g/empty', 'g/2', 'g/bom', 'g/wide']
    const want = { ok: true, rows: [row('g/3'), row('g/1'), { key: 'g/empty', value: '' }, row('g/2'), { key: 'g/bom', value: '\uFEFFbom' }, { key: 'g/wide', value: 'ä€😀' }] }
    assert.equal(j(await b.get(ask)), j(want), '14: the hits of a get, each under its key, in the order asked')
    assert.equal(j(await b.get(ask, v)), j(want), '14: the same with the version')
    assert.equal(j(await b.get([])), j({ ok: true, rows: [] }), '14: a get of nothing')
    const page = await b.scan({ from: 'g/', to: 'g0', limit: 10 })
    assert.equal(j(page.ok && page.rows.find((r) => r.key === 'g/empty')), j({ key: 'g/empty', value: '' }), '14: a scan keeps the empty text')
    const other = await open()
    const o = await other.connect()
    await create(o, tokenBook(), 'h0', [row('g/1', 7)])
    assert.equal(j(await o.get(['g/1', 'g/2'])), j({ ok: true, rows: [row('g/1', 7)] }), '14: the other stock answers its own row')
    assert.equal(j(await b.get(['g/1'])), j({ ok: true, rows: [row('g/1')] }), '14: this stock answers its own row')
  })

  T('15: scan: limit 1, exactly full, one more, one more only outside the range, after naming no row, digits, capitals, underscore, a key that is a prefix of another, no to; generated ranges against a model', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const keys = ['-', '-a', '.', '/', '0', '00', '09', '1', '9', 'A', 'AZ', 'B', 'Z', '_', '_a', 'a', 'a-', 'a.', 'a/', 'a/b', 'a0', 'a9', 'aA', 'aZ', 'a_', 'aa', 'ab', 'b', 'z', 'zz']
    const rnd = seeded(15)
    const shuffled = [...keys].sort(() => rnd() - 0.5)
    const distinct = '15: keys that differ by case, digits or punctuation are distinct keys'
    let v = await create(a, tokens, 'h0', shuffled.slice(0, 10).map((k) => row(k)), distinct)
    v = tokens.fresh(await committed(a.commit(v, write('h0', { add: shuffled.slice(10, 20).map((k) => row(k)) })), distinct), distinct)
    v = tokens.fresh(await committed(a.commit(v, write('h0', { put: shuffled.slice(20).map((k) => row(k)) })), distinct), distinct)
    const sorted = [...keys].sort(byCodeUnit)
    const model = (r: RecordScanRange): { ok: true, rows: RecordRow[], more: boolean } => {
      const hits = sorted.filter((k) => k >= r.from && (r.to === undefined || k < r.to) && (r.after === undefined || k > r.after))
      return { ok: true, rows: hits.slice(0, r.limit).map((k) => row(k)), more: hits.length > r.limit }
    }
    const named: Array<[string, RecordScanRange]> = [
      ['digits', { from: '0', to: 'A', limit: 10 }],
      ['capitals and underscore', { from: 'A', to: 'a', limit: 10 }],
      ['a key that is a prefix of another', { from: 'a/', to: 'a/c', limit: 5 }],
      ['limit 1', { from: 'a', limit: 1 }],
      ['exactly full', { from: 'a', to: 'a0', limit: 5 }],
      ['one more', { from: 'a', to: 'a0', limit: 4 }],
      ['one more only outside the range', { from: 'a/', to: 'a0', limit: 2 }],
      ['after naming no row', { from: 'A', after: 'a1', limit: 3 }],
      ['after below from', { from: 'a', after: 'A', limit: 2 }],
      ['after at or beyond to', { from: 'a', to: 'a9', after: 'a9', limit: 2 }],
      ['from equals to', { from: 'a', to: 'a', limit: 2 }],
      ['no to', { from: 'aZ', limit: 10 }],
    ]
    for (const [name, range] of named) {
      assert.equal(j(await b.scan(range)), j(model(range)), `15: ${name}`)
      assert.equal(j(await b.scan(range, v)), j(model(range)), `15: ${name}, with the version`)
    }
    for (const limit of [1, 2, 3, 7]) {
      const got: string[] = []
      let after: string | undefined
      for (let pages = 0; pages < 40; pages++) {
        const range = after === undefined ? { from: '0', to: 'b', limit } : { from: '0', to: 'b', after, limit }
        const r = await b.scan(range, pages % 2 === 0 ? v : undefined)
        assert.equal(j(r), j(model(range)), `15: paging with limit ${limit}, page ${pages + 1}: it continues after the last key, exclusively`)
        if (!r.ok) break
        got.push(...r.rows.map((x) => x.key))
        if (!r.more) break
        after = r.rows[r.rows.length - 1].key
      }
      assert.equal(j(got), j(sorted.filter((k) => k >= '0' && k < 'b')), `15: paging with limit ${limit} continues after the last key, exclusively`)
    }
    const pick = (): string => (rnd() < 0.7 ? keys[Math.floor(rnd() * keys.length)] : ['a1', 'A0', '_b', '-0', 'zzz', '/a', 'Za'][Math.floor(rnd() * 7)])
    for (let i = 0; i < 300; i++) {
      const range: RecordScanRange = { from: pick(), limit: 1 + Math.floor(rnd() * 6) }
      if (rnd() < 0.6) range.to = pick()
      if (rnd() < 0.5) range.after = pick()
      if (range.to !== undefined && range.from > range.to) continue
      assert.equal(j(await b.scan(range, rnd() < 0.5 ? v : undefined)), j(model(range)), `15: a generated range ${j(range)}`)
    }
  })

  T('16: a write between pages, also before an empty page: the later page conflicts; reads begun around a commit each see one complete stock', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', ['p/1', 'p/2', 'p/3', 'q/1', 'q/2'].map((k) => row(k)))
    const page1 = await a.scan({ from: 'p/', to: 'p0', limit: 2 }, v)
    assert.equal(j(page1), j({ ok: true, rows: [row('p/1'), row('p/2')], more: true }), '16: the first page')
    const w = tokens.fresh(await committed(b.commit(v, write('h1', { put: [row('x/1')] })), '16: a write between pages'), '16')
    const conflict = j({ ok: false, reason: 'conflict' })
    assert.equal(j(await a.scan({ from: 'p/', to: 'p0', after: 'p/2', limit: 2 }, v)), conflict, '16: a later page after a write between pages conflicts')
    assert.equal(j(await a.scan({ from: 'p/', to: 'p0', after: 'p/3', limit: 2 }, v)), conflict, '16: an empty later page after a write between pages conflicts')
    assert.equal(j(await a.get(['p/3'], v)), conflict, '16: a get with the old version conflicts')
    // a read begun some turns before a commit lands sees the stock before it or after it, never a mix
    let token = w, n = 1
    for (let k = 0; k < 8; k++) {
      const before = [row('q/1', n - 1), row('q/2', n - 1)]
      const plain = b.get(['q/1', 'q/2'])
      const versioned = b.get(['q/1', 'q/2'], token)
      const range = { from: 'q/', to: 'q0', limit: 5 }
      const plainScan = b.scan(range), versionedScan = b.scan(range, token)
      const commit = turns(k).then(() => a.commit(token, write('h1', { put: [row('q/1', n), row('q/2', n)] })))
      const [p, q, ps, qs, c] = await Promise.all([plain, versioned, plainScan, versionedScan, commit])
      const after = [row('q/1', n), row('q/2', n)]
      assert.ok(p.ok && (j(p.rows) === j(before) || j(p.rows) === j(after)), `16: turn ${k}: a get without version sees one complete stock (${j(p)})`)
      assert.ok(!q.ok || j(q.rows) === j(before), `16: turn ${k}: a get with the version that answers rows answers those of that version (${j(q)})`)
      const page = (rows: RecordRow[]): string => j({ ok: true, rows, more: false })
      assert.ok(j(ps) === page(before) || j(ps) === page(after), `16: turn ${k}: a scan without version sees one complete stock (${j(ps)})`)
      assert.ok(!qs.ok || j(qs) === page(before), `16: turn ${k}: a scan with the version that answers rows answers those of that version (${j(qs)})`)
      token = tokens.fresh(await committed(c, `16: turn ${k}`), `16: turn ${k}`)
      n++
    }
  })

  T('16b: a write at the barrier between the version check and the row fetch: conflict', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['hold'])) return
    const tokens = tokenBook()
    let v = await create(a, tokens, 'h0', [row('p/1'), row('p/2')])
    const reads: Array<[string, (token: string) => Promise<unknown>]> = [
      ['a get', (token) => a.get(['p/1', 'p/2'], token)],
      ['a scan', (token) => a.scan({ from: 'p/', to: 'p0', limit: 5 }, token)],
      ['an empty later page', (token) => a.scan({ from: 'p/', to: 'p0', after: 'p/2', limit: 5 }, token)],
    ]
    for (const [i, [name, read]] of reads.entries()) {
      const hold = stock.hold!('read')
      const pending = read(v)
      await hold.reached
      v = tokens.fresh(await committed(b.commit(v, write('h0', { put: [row('p/1', i + 1)] })), '16b'), '16b')
      hold.release()
      assert.equal(j(await pending), j({ ok: false, reason: 'conflict' }), `16b: ${name} with a write at the barrier conflicts`)
    }
  })

  T('17: the request is the caller\'s at the call: changed right after it, nothing stored changes; what is handed out is a copy', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const v0 = await create(a, tokens, 'h0', [row('m/0')])
    const put = [row('m/1')], add = [row('m/2')], del = ['m/0']
    const change = { kind: 'write', head: 'h1', put, add, del } as RecordChange & { head: string }
    const pending = a.commit(v0, change)
    put[0].key = 'm/9'; put[0].value = 'changed'; put.push(row('m/8')); add[0].value = 'changed'; add.push(row('m/7')); del[0] = 'm/6'; del.push('m/1')
    change.head = 'changed'
    const v1 = tokens.fresh(await committed(pending, '17: the commit'), '17: the commit')
    await headIs(b, { kind: 'records', version: v1, head: 'h1' }, '17: the commit wrote what was asked at the call')
    await rowsAre(b, new Map([['m/1', val('m/1')], ['m/2', val('m/2')]]), '17: the commit wrote what was asked at the call')
    const keys = ['m/1', 'm/2']
    const got = b.get(keys, v1)
    keys[0] = 'm/2'; keys.push('m/0')
    assert.equal(j(await got), j({ ok: true, rows: [row('m/1'), row('m/2')] }), '17: the get read the keys asked at the call')
    const range: RecordScanRange = { from: 'm/', to: 'm0', limit: 1 }
    const scanned = b.scan(range, v1)
    range.from = 'm/2'; range.limit = 5; range.to = 'm/2'
    assert.equal(j(await scanned), j({ ok: true, rows: [row('m/1')], more: true }), '17: the scan read the range asked at the call')
    const handed = await b.get(['m/1'])
    if (handed.ok) handed.rows[0].value = 'changed outside'
    const page = await b.scan({ from: 'm/', limit: 5 })
    if (page.ok) page.rows[0].value = 'changed outside'
    assert.equal(j(await a.get(['m/1'])), j({ ok: true, rows: [row('m/1')] }), '17: a row handed out is a copy')
  })

  T('17b: legacy.state handed out is a copy, and the old value is the caller\'s at the old port\'s call', async (t) => {
    const { stock, a: c } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const legacy = { codec: 1, list: [1, 2] }
    const written = (await stock.oldPort!()).commit(null, legacy as unknown as OpaqueHolderState)
    legacy.list.push(9)
    assert.ok((await written).ok, '17b: legacy')
    const h = await c.readHead()
    ;(h as { state: { list: number[] } }).state.list.push(3)
    const again = await c.readHead()
    assert.equal(j((again as { state: unknown }).state), j({ codec: 1, list: [1, 2] }), '17b: legacy.state handed out is a copy')
  })

  T('18: malformed requests are refused with a TypeError and write nothing: the alphabet, 0 and 241 characters, a key twice in every combination of lists, limits, from > to, ill-formed text', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const v = await create(a, tokens, 'h0', [row('k/1')])
    const unchanged = async (where: string): Promise<void> => {
      await headIs(b, { kind: 'records', version: v, head: 'h0' }, `18: ${where}: nothing written`)
      await rowsAre(b, new Map([['k/1', val('k/1')]]), `18: ${where}: nothing written`)
    }
    const badKeys: unknown[] = ['', 'x'.repeat(241), 'a b', 'ä', 'a*', 'a\n', 'a+b', 'a:b', 5, null]
    for (const k of badKeys) {
      const name = j(typeof k === 'string' && k.length > 20 ? `${k.length} characters` : k)
      await rejects(a.commit(v, write('h1', { put: [{ key: k as string, value: 'v' }] })), isTypeError, `18: put under the key ${name}`)
      await rejects(a.commit(v, write('h1', { add: [{ key: k as string, value: 'v' }] })), isTypeError, `18: add under the key ${name}`)
      await rejects(a.commit(v, write('h1', { del: [k as string] })), isTypeError, `18: del of the key ${name}`)
      await rejects(a.get([k as string]), isTypeError, `18: get of the key ${name}`)
      await rejects(a.scan({ from: k as string, limit: 1 }), isTypeError, `18: scan from ${name}`)
      if (k !== null) await rejects(a.scan({ from: 'a', to: k as string, limit: 1 }), isTypeError, `18: scan to ${name}`)
      if (k !== null) await rejects(a.scan({ from: 'a', after: k as string, limit: 1 }), isTypeError, `18: scan after ${name}`)
    }
    await unchanged('keys outside the alphabet or the length')
    const twice: Array<[string, { put?: RecordRow[], add?: RecordRow[], del?: string[] }]> = [
      ['put and put', { put: [row('d/1'), row('d/1', 1)] }],
      ['put and add', { put: [row('d/1')], add: [row('d/1', 1)] }],
      ['put and del', { put: [row('d/1')], del: ['d/1'] }],
      ['add and add', { add: [row('d/1'), row('d/1', 1)] }],
      ['add and del', { add: [row('d/1')], del: ['d/1'] }],
      ['del and del', { del: ['k/1', 'k/1'] }],
    ]
    for (const [name, parts] of twice) await rejects(a.commit(v, write('h1', parts)), isTypeError, `18: a key twice: ${name}`)
    await rejects(a.get(['k/1', 'k/1']), isTypeError, '18: a key twice in a get')
    await unchanged('a key twice')
    for (const limit of [0, 501, 1.5, NaN, Infinity, -1, '3', undefined]) await rejects(a.scan({ from: 'a', limit: limit as number }), isTypeError, `18: the limit ${String(limit)}`)
    await rejects(a.scan({ from: 'b', to: 'a', limit: 1 }), isTypeError, '18: from > to')
    for (const [name, bad] of [['a lone high surrogate', '\uD800'], ['a lone low surrogate', 'a\uDC00b'], ['a number', 5]]) {
      await rejects(a.commit(v, write('h1', { put: [{ key: 'u/1', value: bad as string }] })), isTypeError, `18: a value that is ${name}`)
      await rejects(a.commit(v, write(bad as string)), isTypeError, `18: a head that is ${name}`)
    }
    for (const change of [null, 'write', { kind: 'nope' }, { kind: 'write' }, { kind: 'write', head: 'h', lock: LOCK }, { kind: 'discard', progress: null, put: [] }, { kind: 'stage' }, { kind: 'write', head: 'h', put: [null] }, { kind: 'write', head: 'h', put: row('k/2') }]) {
      await rejects(a.commit(v, change as unknown as RecordChange), isTypeError, `18: the change ${j(change)}`)
    }
    await rejects(a.commit(5 as unknown as string, write('h1')), isTypeError, '18: a token that is no text')
    await unchanged('limits, from > to, ill-formed text, changes of no kind')
    assert.ok((await a.scan({ from: 'k', to: 'k', limit: RECORD_LIMITS.scanLimit })).ok, '18: from = to and the limit 500 are valid')
    assert.ok((await a.get(['x'.repeat(240), 'x'])).ok, '18: keys of 240 and of 1 character are valid')
  })

  /** a text of exactly `bytes` UTF-8 bytes, of letters and of two, three and four bytes per code point */
  const wideText = (bytes: number): string => {
    const unit = 'aaaaé€😀' // 13 bytes, 8 UTF-16 units
    return unit.repeat(Math.floor(bytes / 13)) + 'a'.repeat(bytes % 13)
  }
  const sameText = (x: unknown, y: string): boolean => x === y

  const { commitBytes, commitRows, valueBytes, getKeys, pageBytes } = RECORD_LIMITS
  /** a size of RECORD_LIMITS as it is said */
  const sizeText = (bytes: number): string => (bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${bytes / 1024} KiB`)

  T(`19: capacity: a value of ${sizeText(valueBytes)} with multi-byte characters`, async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    const big = wideText(RECORD_LIMITS.valueBytes)
    const v = await create(a, tokens)
    tokens.fresh(await committed(a.commit(v, write('h1', { put: [{ key: 'c/v', value: big }] })), `19: a value of ${sizeText(valueBytes)}`), '19')
    const r = await b.get(['c/v'])
    assert.ok(r.ok && r.rows.length === 1 && sameText(r.rows[0].value, big), `19: a value of ${sizeText(valueBytes)} is kept exactly`)
  })

  // The cases of a commit work at the full RECORD_LIMITS: an act is one commit, and whether the adapter's database
  // takes that much in one transaction shows only when it is asked to. Each holds the adapter to one sentence: at every
  // moment the stock is the old one whole or the new one whole, each under its own token. A stock is everything the
  // port shows of it (`Whole`), and one function compares it (`differs`), while the commit runs, after it, and after a
  // commit that was refused or aborted. Rows are read page by page and dropped, so the suite holds the request and one
  // page.

  /** a stock as every reader must see it: the head without its token, every row in key order, and what the old port
   *  reads where the driver offers one: the lock, or the old value under its version */
  interface Whole { readonly head: object, readonly rows: readonly RecordRow[], readonly old: 'lock' | { state: unknown, version: string | null } }
  const rowsWith = (rows: readonly RecordRow[], parts: { put?: RecordRow[], add?: RecordRow[], del?: string[] }): RecordRow[] => {
    const model = new Map(rows.map((r) => [r.key, r.value]))
    apply(model, parts)
    return [...model].map(([key, value]) => ({ key, value })).sort((x, y) => byCodeUnit(x.key, y.key))
  }
  const tokenIn = (h: RecordHead): string | null => (h.kind === 'empty' ? null : h.version)

  const getDiffers = (want: Whole, ask: readonly string[], rows: readonly RecordRow[]): string | null => {
    const model = new Map(want.rows.map((r) => [r.key, r.value]))
    const hits = ask.filter((k) => model.has(k))
    return rows.length === hits.length && rows.every((x, i) => x.key === hits[i] && x.value === model.get(x.key)) ? null : 'a get answers other rows than a scan'
  }
  const oldDiffers = (want: Whole, o: { state: unknown, version: string | null }): string | null =>
    (want.old === 'lock' ? isLock(o.state) : j([o.state, o.version]) === j([want.old.state, want.old.version])) ? null : 'the old port reads something else beside it'

  /**
   * How the stock differs from `want` under the token of `head`, just read through `s`: null where it is `want` whole.
   * `ask`: keys to read by a `get` too. `version`: the token of `head`, or undefined to read without one. `next`: the stock a running commit may turn this one into, null where none may.
   *
   * What was read is judged as it was read; no later look excuses it. A read with `version` that answers rows answers
   * the stock of that version (record-store.ts, "reads"), wherever the head is by then. Only two answers are not bound
   * to the token: a conflict, and a read without a version (every read of an empty stock, the old port). They are right
   * beside another token only where the head has indeed moved on, and the second must then be of `next`. In that case
   * the look ends without a finding: undefined.
   */
  const differs = async (s: Pick<RecordStore, 'readHead' | 'get' | 'scan'>, head: RecordHead, want: Whole, ask: readonly string[], old: Store | null, version: string | undefined, next: Whole | null): Promise<string | null | undefined> => {
    const token = tokenIn(head)
    const { version: _, ...shown } = head as { version?: string }
    if (j(shown) !== j(want.head)) return `the head is not its own (${j(shown).slice(0, 80)})`
    const moved = async (): Promise<boolean> => next !== null && tokenIn(await s.readHead()) !== token
    const conflict = async (): Promise<string | undefined> => (version !== undefined && await moved() ? undefined : version === undefined ? 'a read without a version conflicts' : 'a read conflicts while the head has its token')
    /** a difference in what was read without a version, unless it is right for `next` and the head has moved on */
    const unbound = async (difference: string, ofNext: (next: Whole) => string | null): Promise<string | undefined> =>
      (next !== null && ofNext(next) === null && await moved() ? undefined : difference)
    let after: string | undefined
    for (let more = true; more;) {
      const range: RecordScanRange = after === undefined ? { from: LOWEST, limit: RECORD_LIMITS.scanLimit } : { from: LOWEST, after, limit: RECORD_LIMITS.scanLimit }
      const r = await s.scan({ ...range }, version)
      if (!r.ok) return conflict()
      const difference = pageDiffers(want.rows, range, r)
      if (difference !== null) return version === undefined ? unbound(difference, (w) => pageDiffers(w.rows, range, r)) : difference
      if (r.rows.length > 0) after = r.rows[r.rows.length - 1].key
      more = r.more
    }
    if (ask.length > 0) {
      const g = await s.get([...ask], version)
      if (!g.ok) return conflict()
      const difference = getDiffers(want, ask, g.rows)
      if (difference !== null) return version === undefined ? unbound(difference, (w) => getDiffers(w, ask, g.rows)) : difference
    }
    if (old !== null) {
      const o = await old.read()
      const difference = oldDiffers(want, o)
      if (difference !== null) return unbound(difference, (w) => oldDiffers(w, o))
    }
    return null
  }

  /** the versions a stock is read with under `token`: the token and none; an empty stock has only none */
  const versionsOf = (token: string | null): Array<string | undefined> => (token === null ? [undefined] : [token, undefined])
  /** right now, with nothing running, the stock is `want` under exactly `token`, read with the version and without */
  const stands = async (s: RecordStore, want: Whole, token: string | null, ask: readonly string[], old: Store | null, message: string): Promise<void> => {
    const head = await s.readHead()
    assert.ok(tokenIn(head) === token, `${message}: the head has the token of the stock (${String(tokenIn(head))}, not ${String(token)})`)
    for (const version of versionsOf(token)) {
      const difference = await differs(s, head, want, ask, old, version, null)
      assert.ok(difference === null, `${message}: ${version === undefined ? 'read without a version: ' : ''}${String(difference)}`)
    }
  }

  interface Two { a: RecordStore, b: RecordStore, old: Store | null }
  /** one key of each kind of row a change concerns, for a `get`: untouched, replaced, added, deleted */
  const askOf = (before: Whole, change: RecordChange): string[] => {
    const c = change as { put?: RecordRow[], add?: RecordRow[], del?: string[] }
    return [...new Set([before.rows[0]?.key, c.put?.[0]?.key, c.put?.[c.put.length - 1]?.key, c.add?.[0]?.key, c.add?.[c.add.length - 1]?.key, c.del?.[0], c.del?.[c.del.length - 1]])].filter((k) => k !== undefined)
  }
  /**
   * `commit`, just begun on a stock that is `before` under `v`, watched through the second connection to its end: each
   * look reads the head and then the whole stock, under the token shown and without a version, and holds it to `before` under `v` and to
   * `after` under any other token (null: the commit is to write nothing, so there is none). A database shows a gap
   * between two transactions only to who looks in time, so this can miss a short one. Between two looks a macrotask, or
   * an adapter that waits on a timer would never get its turn. Answers the other tokens the head was seen with, at any
   * read of it, and the first finding.
   */
  const watched = async ({ a, b, old }: Two, commit: Promise<unknown>, v: string | null, before: Whole, after: Whole | null, ask: readonly string[]): Promise<{ others: Array<string | null>, wrong: string | null }> => {
    let ended = false
    const end = commit.then(() => { ended = true }, () => { ended = true })
    let wrong: string | null = null
    const others = new Set<string | null>()
    const look: Pick<RecordStore, 'readHead' | 'get' | 'scan'> = {
      async readHead () {
        const head = await b.readHead()
        const token = tokenIn(head)
        if (token !== v) others.add(token)
        else if (others.size > 0) wrong ??= 'the head has the old token again after another'
        return head
      },
      get: (keys, version) => b.get(keys, version),
      scan: (range, version) => b.scan(range, version),
    }
    while (a !== b && !ended) {
      try {
        const head = await look.readHead()
        const isOld = tokenIn(head) === v
        const want = isOld ? before : after
        if (wrong === null && want !== null) {
          for (const version of versionsOf(tokenIn(head))) {
            const difference = await differs(look, head, want, ask, old, version, isOld ? after : null)
            if (typeof difference === 'string') wrong ??= `under ${isOld ? 'the old token the old stock' : 'the final token the new stock'}: ${difference}`
            if (difference !== null) break
          }
        }
      } catch (e) { wrong ??= `a read answers (it rejects: ${String(e)})` }
      await new Promise<void>((go) => { setTimeout(go, 0) })
    }
    await end
    return { others: [...others], wrong }
  }
  /** the commit `change` on `v` turns `before` into `after` as one: watched while it runs, and after it the stock is
   *  `after` under the token returned, the only other one seen */
  const committedWhole = async (two: Two, v: string | null, change: RecordChange, before: Whole, after: Whole, message: string): Promise<string> => {
    const ask = askOf(before, change)
    const commit = Promise.resolve(two.a.commit(v, change))
    const { others, wrong } = await watched(two, commit, v, before, after, ask)
    const version = await committed(commit, message)
    assert.ok(others.every((t) => t === version), `${message}: one transaction: while it runs the head has the old token or the final one`)
    assert.ok(wrong === null, `${message}: one transaction: while it runs, ${String(wrong)}`)
    await stands(two.b, after, version, ask, two.old, `${message}: after it`)
    return version
  }
  /** the commit `change` on `expected` ends as `outcome` holds it to, and the stock is `before` under `v` while it runs
   *  and after it */
  const refusedWhole = async (two: Two, v: string, expected: string, change: RecordChange, before: Whole, outcome: (commit: Promise<RecordCommitResult>) => Promise<void>, message: string): Promise<void> => {
    const ask = askOf(before, change)
    const commit = Promise.resolve(two.a.commit(expected, change))
    const { others, wrong } = await watched(two, commit, v, before, null, ask)
    await outcome(commit)
    await stands(two.b, before, v, ask, two.old, `${message}: after it`)
    assert.ok(others.length === 0, `${message}: nothing is written: while it runs the head keeps its token`)
    assert.ok(wrong === null, `${message}: nothing is written: while it runs, ${String(wrong)}`)
  }
  /** a full commit is held to its end on one connection too, but then nothing looks at it while it runs */
  const unwatched = (t: { skip?: (message?: string) => void } | undefined, { a, b }: Two): void => {
    if (a === b) t?.skip?.('not checked: the driver gives one connection twice, so nothing reads while the full commit runs')
  }

  /** keys under `area`, padded so that their order is that of the rows */
  const keysIn = (area: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${area}${String(i).padStart(String(n).length, '0')}`)
  /** a value of exactly `bytes` that begins with its key; `wide`: half of it in characters of three bytes */
  const valueOf = (key: string, bytes: number, wide: boolean): string => {
    const body = wide ? '€'.repeat(Math.floor((bytes - key.length) / 6)) : ''
    return key + body + 'x'.repeat(bytes - key.length - 3 * body.length)
  }
  type Limit = 'bytes' | 'rows' | 'both'
  interface Parts { put: RecordRow[], add: RecordRow[], del: string[] }
  /**
   * The rows of a change that, with its `texts` (head, lock, progress), measures exactly `limit`: `replace` and new
   * rows under `area` put, further new ones added, `del` deleted. Every eighth value is wide, so that a request full in
   * bytes has fewer UTF-16 units than bytes.
   */
  const fullOf = (limit: Limit, texts: string[], area: string, replace: string[], del: string[]): Parts => {
    // full in bytes: less than a full value each, so that there is room for the keys and for one byte more
    const n = limit === 'bytes' ? Math.ceil(commitBytes / (valueBytes - 64)) : commitRows - texts.length - del.length
    const keys = [...replace, ...keysIn(area, n - replace.length)]
    let rows = keys.map((k) => row(k, 1))
    if (limit !== 'rows') {
      const room = commitBytes - [...texts, ...keys, ...del].reduce((sum, x) => sum + x.length, 0)
      const each = Math.min(valueBytes, Math.floor(room / n))
      let spare = room - each * n // spread over the first rows, where a value has room for it
      rows = keys.map((key, i) => {
        const more = Math.min(spare, valueBytes - each, Math.ceil(spare / (n - i)))
        spare -= more
        return { key, value: valueOf(key, each + more, i % 8 === 0) }
      })
    }
    const cut = Math.max(replace.length, Math.floor(n / 3))
    return { put: rows.slice(0, cut), add: rows.slice(cut), del }
  }
  const isFull = (change: RecordChange, limit: Limit, message: string): void => {
    const { bytes, rows } = recordCommitMeasure(null, change)
    assert.ok((limit === 'rows' || bytes === commitBytes) && (limit === 'bytes' || rows === commitRows), `${message}: the request measures its limit (${bytes} bytes, ${rows} rows)`)
  }
  /** the change with its last added value replaced */
  const lastAdd = (p: Parts, value: (v: string) => string): Parts => ({ ...p, add: p.add.map((r, i) => (i === p.add.length - 1 ? { key: r.key, value: value(r.value) } : r)) })

  /** a records stock with rows a full commit leaves alone, replaces and deletes; and the commit's parts */
  const REPLACED = keysIn('c/put/', 5), DELETED = keysIn('c/del/', 5)
  const seededStock = async (message: string): Promise<{ stock: RecordStock, two: Two, tokens: ReturnType<typeof tokenBook>, v: string, before: Whole }> => {
    const { stock, a, b } = await two()
    const tokens = tokenBook()
    const put = ['b/0', ...REPLACED, ...DELETED, 'z/0'].map((k) => row(k))
    const v = await create(a, tokens, 'o', put, message)
    return { stock, two: { a, b, old: typeof stock.oldPort === 'function' ? await stock.oldPort() : null }, tokens, v, before: { head: { kind: 'records', head: 'o' }, rows: rowsWith([], { put }), old: 'lock' } }
  }

  /**
   * Reads at their own limits of a stock too large for one page, with the version and without: as many keys as a `get`
   * takes, in the reverse order and some without a row (a `get` has no bound in bytes); and ranges with both ends at
   * the border of a page, where a page cut by its bounds meets one ended by the range.
   */
  const readable = async (s: RecordStore, stock: Whole, token: string, message: string): Promise<void> => {
    const keys = stock.rows.map((r) => r.key)
    const ask = [...DELETED, ...keys].slice(0, getKeys).reverse()
    // the rows a page can hold from the fourth on
    let fit = 0
    for (let bytes = 0; fit < RECORD_LIMITS.scanLimit; fit++) {
      const { key, value } = stock.rows[3 + fit]
      bytes += recordTextBytes(key) + recordTextBytes(value)
      if (bytes > pageBytes) break
    }
    const limit = RECORD_LIMITS.scanLimit
    const ranges: Array<[string, RecordScanRange]> = [
      ['a range of exactly one full page', { from: keys[3], to: keys[3 + fit], limit }],
      ['a range of one row more', { from: keys[3], to: keys[4 + fit], limit }],
      ['a range entered by after, of one full page and one row', { from: LOWEST, to: keys[4 + fit], after: keys[2], limit }],
      ['a range that begins behind after', { from: keys[3], to: keys[4 + fit], after: keys[1], limit }],
      ['a range that ends at after', { from: LOWEST, to: keys[3 + fit], after: keys[2 + fit], limit }],
      ['the end of the stock', { from: LOWEST, after: keys[keys.length - 1], limit }],
    ]
    for (const version of versionsOf(token)) {
      const how = `${message}: ${version === undefined ? 'without a version' : 'with the version'}`
      const g = await s.get([...ask], version)
      assert.ok(g.ok && getDiffers(stock, ask, g.rows) === null, `${how}: a get of ${ask.length} keys answers every row, in the order asked`)
      for (const [name, range] of ranges) {
        let after = range.after
        for (let more = true; more;) {
          const page: RecordScanRange = after === undefined ? range : { ...range, after }
          const r = await s.scan({ ...page }, version)
          const difference = r.ok ? pageDiffers(stock.rows, page, r) : 'a conflict'
          assert.ok(difference === null, `${how}: ${name}: ${String(difference)}`)
          if (!r.ok) return
          if (r.rows.length > 0) after = r.rows[r.rows.length - 1].key
          more = r.more
        }
      }
    }
  }

  /** a full `write`: what is over is refused and leaves the stock, the commit goes through as one */
  const carries = async (t: { skip?: (message?: string) => void } | undefined, limit: Limit, over: (p: Parts) => Array<[string, Parts]>, message: string): Promise<void> => {
    const { two, tokens, v, before } = await seededStock(message)
    const parts = fullOf(limit, ['h'], 'c/new/', REPLACED, DELETED)
    isFull(write('h', parts), limit, message)
    for (const [name, more] of over(parts)) {
      await refusedWhole(two, v, v, write('h', more), before, (c) => rejects(c, isTypeError, `${message}: ${name} is refused`), `${message}: ${name}`)
    }
    const after: Whole = { head: { kind: 'records', head: 'h' }, rows: rowsWith(before.rows, parts), old: 'lock' }
    const version = tokens.fresh(await committedWhole(two, v, write('h', parts), before, after, message), message)
    await readable(two.b, after, version, message)
    unwatched(t, two)
  }
  const oneByteMore = (p: Parts): [string, Parts] => ['one byte over', lastAdd(p, (v) => `${v}x`)]

  T(`19b: capacity: a commit of ${sizeText(commitBytes)} in large rows is one transaction; one byte more is refused and nothing is written`, async (t) => {
    await carries(t, 'bytes', (p) => [oneByteMore(p)], '19b: a commit full in bytes')
  })

  T(`19c: capacity: a commit of ${commitRows} rows is one transaction; one more is refused and nothing is written; and a get of ${getKeys} keys`, async (t) => {
    await carries(t, 'rows', (p) => [['one row over', { ...p, add: [...p.add, row('c/s')] }]], '19c: a commit full in rows')
  })

  T(`19d: capacity: a commit at both limits, ${sizeText(commitBytes)} in ${commitRows} rows, is one transaction; one byte or one row more is refused`, async (t) => {
    // one row more in the same bytes: its key taken from the last value
    const extra = { key: 'c/s', value: '' }
    const oneRowMore = (p: Parts): [string, Parts] => { const less = lastAdd(p, (v) => v.slice(0, -extra.key.length)); return ['one row over', { ...less, add: [...less.add, extra] }] }
    await carries(t, 'both', (p) => [oneByteMore(p), oneRowMore(p)], '19d: a commit full in both')
  })

  T('19e: capacity: a full commit that conflicts, meets a row with its last add, or aborts after half or nearly all of its writes leaves the old stock', async (t) => {
    const { stock, two, tokens, v, before } = await seededStock('19e')
    if (!needs(t, stock, ['fail'])) return
    const answers = (want: RecordCommitResult, message: string) => async (c: Promise<RecordCommitResult>): Promise<void> => { assert.equal(j(await c), j(want), message) }
    const inRows = fullOf('rows', ['h'], 'c/new/', REPLACED, DELETED)
    await refusedWhole(two, v, `${v}-`, write('h', inRows), before, answers({ ok: false, reason: 'conflict' }, '19e: a full commit on another token conflicts'), '19e: a conflict')
    const met = { ...inRows, add: [...inRows.add.slice(0, -1), row('z/0', 1)] }
    await refusedWhole(two, v, v, write('h', met), before, answers({ ok: false, reason: 'exists', key: 'z/0' }, '19e: a full commit whose last add meets a row'), '19e: an add that meets a row')
    for (const [limit, parts] of [['bytes', fullOf('bytes', ['h'], 'c/new/', REPLACED, DELETED)], ['rows', inRows]] as Array<[Limit, Parts]>) {
      const { rows: writes } = recordCommitMeasure(null, write('h', parts))
      for (const after of [Math.ceil(writes / 2), writes - 1]) {
        const message = `19e: a commit full in ${limit}, aborted after ${after} of ${writes} writes`
        stock.fail!({ end: 'abort', after })
        await refusedWhole(two, v, v, write('h', parts), before, (c) => rejects(c, isError('failed'), `${message} ends failed`), message)
      }
    }
    tokens.fresh(await committed(two.a.commit(v, write('h', { put: [row('c/new/1')] })), '19e: a commit after the aborted ones'), '19e')
    unwatched(t, two)
  })

  T('19f: capacity: a full create is one transaction: head, lock and rows', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const all: Two = { a, b, old: await stock.oldPort!() }
    const { put, add } = fullOf('both', ['h', LOCK], 'c/new/', [], [])
    const change: RecordChange = { kind: 'create', head: 'h', lock: LOCK, put, add }
    isFull(change, 'both', '19f')
    await committedWhole(all, null, change, { head: { kind: 'empty' }, rows: [], old: { state: null, version: null } }, { head: { kind: 'records', head: 'h' }, rows: rowsWith([], { put, add }), old: 'lock' }, '19f: a full create')
    unwatched(t, all)
  })

  T('19g: capacity: the steps of a move, each full, are one transaction each: stage, discard, stage at both limits, activate; head, progress, old value or lock, and rows', async (t) => {
    const { stock, a, b } = await two()
    if (!needs(t, stock, ['oldPort'])) return
    const old = await stock.oldPort!()
    const all: Two = { a, b, old }
    const o = await old.commit(null, LEGACY as unknown as OpaqueHolderState)
    assert.ok(o.ok, '19g: the old port writes')
    const value = { state: LEGACY as unknown, version: o.ok ? o.version : null }
    const tokens = tokenBook()
    let v = tokens.fresh(await tokenOf(b), '19g: the legacy token')
    let now: Whole = { head: { kind: 'legacy', state: LEGACY }, rows: [], old: value }
    const step = async (change: RecordChange, limit: Limit, head: object, beside: Whole['old']): Promise<void> => {
      const message = `19g: a full ${change.kind}`
      isFull(change, limit, message)
      const next: Whole = { head, rows: rowsWith(now.rows, change as Partial<Parts>), old: beside }
      v = tokens.fresh(await committedWhole(all, v, change, now, next, message), message)
      now = next
    }
    const keys = (n: number): string[] => now.rows.slice(0, n).map((r) => r.key)
    await step({ kind: 'stage', progress: 'p', ...fullOf('rows', ['p'], 's/1/', [], []) }, 'rows', { kind: 'moving', state: LEGACY, progress: 'p' }, value)
    await step({ kind: 'discard', progress: null, del: keys(commitRows) }, 'rows', { kind: 'legacy', state: LEGACY }, value)
    await step({ kind: 'stage', progress: 'q', ...fullOf('both', ['q'], 's/2/', [], []) }, 'both', { kind: 'moving', state: LEGACY, progress: 'q' }, value)
    // replaces a few of the staged rows, deletes a half, adds others
    const some = keys(Math.floor(commitRows / 2))
    await step({ kind: 'activate', head: 'h', lock: LOCK, ...fullOf('rows', ['h', LOCK], 's/3/', some.slice(0, 5), some.slice(5)) }, 'rows', { kind: 'records', head: 'h' }, 'lock')
    unwatched(t, all)
  })

  T('19: capacity: a page cut by bytes says more, and the next page goes on', async () => {
    const { a, b } = await two()
    const tokens = tokenBook()
    let v = await create(a, tokens)
    const value = '€'.repeat(Math.floor(RECORD_LIMITS.valueBytes / 3))
    const keys = Array.from({ length: 20 }, (_, i) => `c/p/${String(i).padStart(2, '0')}`)
    for (const part of [keys.slice(0, 10), keys.slice(10)]) v = tokens.fresh(await committed(a.commit(v, write('h', { add: part.map((key) => ({ key, value })) })), '19: the big rows'), '19')
    const stock = keys.map((key) => ({ key, value }))
    for (const version of [v, undefined]) {
      let after: string | undefined
      let pages = 0
      for (let more = true; more; pages++) {
        const range: RecordScanRange = after === undefined ? { from: 'c/p/', limit: RECORD_LIMITS.scanLimit } : { from: 'c/p/', after, limit: RECORD_LIMITS.scanLimit }
        const r = await b.scan({ ...range }, version)
        const difference = r.ok ? pageDiffers(stock, range, r) : 'a conflict'
        assert.ok(difference === null, `19: the big rows ${version === undefined ? 'without a version' : 'with the version'}: page ${pages + 1}: ${String(difference)}`)
        if (!r.ok) return
        after = r.rows[r.rows.length - 1].key
        more = r.more
      }
      assert.ok(pages > 1, '19: the big rows take more than one page')
    }
  })
}
