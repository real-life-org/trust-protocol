// record-store: the reference store in memory against the contract of
// RecordStore (experimental); its old port against the old Store contract;
// what the reference adds for tests (refusals before anything is attempted,
// closing, the hooks); and a seeded sequence of commits over two connections
// and the old port against a small model of states and tokens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore, recordStoreContract, storeContract } from '../dist/testing.js'
import { runContract } from './record-store-run.mjs'
import { RecordStoreError, RECORD_LIMITS, recordCommitRequest, recordGetRequest, recordScanRequest, recordKindFits, recordTextBytes } from '../dist/index.js'

recordStoreContract(() => new InMemoryRecordStore(), { test, assert })

// the old port on a stock is a Store: it passes the old contract on a fresh stock
storeContract(() => new InMemoryRecordStore().oldPort(), { test, assert })

test('a driver without hooks: the cases that need one are reported as not checked, the others pass', async () => {
  const { failed, skipped } = await runContract(() => { const s = new InMemoryRecordStore(); return { connect: () => s.connect() } })
  assert.deepEqual([...failed.keys()], [])
  assert.deepEqual(skipped.sort(), ['10', '11b', '12', '12b', '13', '13b', '16b', '17b', '19e', '19f', '19g', '2', '4b', '7', '7b', '9'].sort())
  // and a driver that gives one connection to all: the look at a full commit while it runs is not made, which is reported
  // (the cases that close or reopen a connection need one of their own)
  const same = await runContract(() => { const s = new InMemoryRecordStore(); return { connect: () => s, oldPort: () => s.oldPort() } })
  assert.deepEqual([[...same.failed.keys()], same.skipped].map((ids) => ids.filter((id) => id.startsWith('19'))), [[], ['19b', '19c', '19d', '19e', '19f', '19g']])
  const full = await runContract(() => new InMemoryRecordStore())
  assert.deepEqual([[...full.failed.keys()], full.skipped], [[], []])
})

test('a malformed request is refused before anything is attempted: no commit begins, no read waits', async () => {
  const s = new InMemoryRecordStore()
  const r = await s.commit(null, { kind: 'create', head: 'h', lock: '{}' })
  const begun = s.commitsBegun
  for (const bad of [
    [r.version, { kind: 'write', head: 'h', put: [{ key: 'a b', value: 'v' }] }],
    [r.version, { kind: 'write', head: 'h', put: [{ key: 'a', value: 'v' }], del: ['a'] }],
    [r.version, { kind: 'write', head: '\uD800' }],
    [r.version, { kind: 'write', head: 'h', put: [{ key: 'a', value: 'x'.repeat(RECORD_LIMITS.valueBytes + 1) }] }],
    [r.version, { kind: 'write', head: 'h', add: Array.from({ length: RECORD_LIMITS.commitRows }, (_, i) => ({ key: `k${i}`, value: '' })) }],
  ]) await assert.rejects(s.commit(...bad), TypeError)
  assert.equal(s.commitsBegun, begun)
  // a kind that does not fit is decided in the transaction, after the token, and writes nothing
  await assert.rejects(s.commit(r.version, { kind: 'stage', progress: 'p' }), /does not fit a records stock/)
  assert.equal(s.commitsBegun, begun + 1)
  assert.equal((await s.readHead()).version, r.version)
  // a request with a member that reads differently the second time: read once
  let reads = 0
  const shifting = { get key () { return ++reads === 1 ? 'k/1' : 'k/2' }, value: 'v' }
  const w = await s.commit(r.version, { kind: 'write', head: 'h', put: [shifting] })
  assert.deepEqual([reads, (await s.get(['k/1', 'k/2'], w.version)).rows], [1, [{ key: 'k/1', value: 'v' }]])
})

test('the checks of a request for adapters: own copies, the rules of the contract', () => {
  const put = [{ key: 'a', value: 'v' }]
  const req = recordCommitRequest('t', { kind: 'write', head: 'h', put })
  put[0].value = 'changed'
  assert.deepEqual([req.put[0].value, req.kind, req.head, req.lock, req.progress, req.add, req.del], ['v', 'write', 'h', null, null, [], []])
  assert.ok(Object.isFrozen(req) && Object.isFrozen(req.put))
  assert.equal(recordCommitRequest(null, { kind: 'discard', progress: null }).progress, null)
  assert.deepEqual(recordGetRequest(['b', 'a'], 'v'), { keys: ['b', 'a'], version: 'v' })
  assert.deepEqual(recordScanRequest({ from: 'a', limit: 3 }), { range: { from: 'a', limit: 3 }, version: undefined })
  assert.throws(() => recordScanRequest({ from: 'a', limit: 3, extra: 1 }), TypeError)
  assert.throws(() => recordGetRequest(Array.from({ length: 501 }, (_, i) => `k${i}`)), TypeError)
  assert.throws(() => recordGetRequest(['a'], null), TypeError)
  assert.deepEqual(['write', 'create', 'stage', 'discard', 'activate'].map((k) => ['empty', 'legacy', 'moving', 'records'].filter((s) => recordKindFits(k, s))),
    [['records'], ['empty'], ['legacy', 'moving'], ['moving'], ['moving']])
  assert.deepEqual(['', 'a', 'é', '€', '😀', '\uFEFF'].map(recordTextBytes), [0, 1, 2, 3, 4, 3])
  const e = new RecordStoreError('failed', undefined, { cause: 'x' })
  assert.ok(e instanceof Error && e.name === 'RecordStoreError' && e.code === 'failed' && e.cause === 'x')
})

test('closing a connection: its calls reject failed, the stock and the other connections stay', async () => {
  const a = new InMemoryRecordStore(), b = a.connect()
  const r = await a.commit(null, { kind: 'create', head: 'h', lock: '{}', put: [{ key: 'k', value: 'v' }] })
  a.close()
  for (const call of [() => a.readHead(), () => a.get(['k']), () => a.scan({ from: 'a', limit: 1 }), () => a.commit(r.version, { kind: 'write', head: 'h' })]) {
    await assert.rejects(call(), (e) => e instanceof RecordStoreError && e.code === 'failed')
  }
  assert.deepEqual(await b.readHead(), { kind: 'records', version: r.version, head: 'h' })
  const again = b.connect()
  assert.deepEqual((await again.get(['k'])).rows, [{ key: 'k', value: 'v' }])
})

test('a seeded sequence of commits over two connections and the old port, against a model of states and tokens', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    let x = seed
    const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 }
    const a = new InMemoryRecordStore(), b = a.connect(), old = a.oldPort()
    const conns = [a, b]
    const tokens = new Set()
    /** the model: the state, the rows, the old value */
    let kind = 'empty', rows = new Map(), oldValue = null
    const known = [null]
    for (let step = 0; step < 60; step++) {
      const s = conns[Math.floor(rnd() * 2)]
      const head = await s.readHead()
      assert.equal(head.kind, kind, `seed ${seed} step ${step}: the state`)
      const token = head.kind === 'empty' ? null : head.version
      // sometimes an older token, which must conflict and change nothing
      const stale = rnd() < 0.2 && known.length > 1 ? known[Math.floor(rnd() * (known.length - 1))] : token
      const key = `k/${Math.floor(rnd() * 6)}`
      const kinds = { empty: ['create'], legacy: ['stage'], moving: ['stage', 'discard', 'activate'], records: ['write'] }[kind]
      const ck = kinds[Math.floor(rnd() * kinds.length)]
      if (rnd() < 0.15 && kind !== 'records') {
        const o = await old.read()
        const r = await old.commit(o.version, { step })
        assert.ok(r.ok)
        oldValue = { step }
        if (kind === 'empty') kind = 'legacy'
        const h = await s.readHead()
        assert.ok(!tokens.has(h.version) && !known.includes(h.version), 'an old-port write gives the stock a new token')
        known.push(h.version)
        continue
      }
      let change
      if (ck === 'create') change = { kind: 'create', head: `h${step}`, lock: '{"lock":1}', put: [{ key, value: `${step}` }] }
      if (ck === 'write') change = rnd() < 0.5 ? { kind: 'write', head: 'same', put: [{ key, value: `${step}` }] } : { kind: 'write', head: 'same', del: [key] }
      if (ck === 'stage') change = { kind: 'stage', progress: `p${step}`, put: [{ key, value: `${step}` }] }
      if (ck === 'discard') change = { kind: 'discard', progress: null, del: [...rows.keys()] }
      if (ck === 'activate') change = { kind: 'activate', head: `h${step}`, lock: '{"lock":1}' }
      const r = await s.commit(stale, change)
      if (stale !== token) {
        assert.deepEqual(r, { ok: false, reason: 'conflict' })
        assert.equal((await b.readHead()).version ?? null, token, 'no negative outcome changes the token')
        continue
      }
      assert.ok(r.ok, `seed ${seed} step ${step}: ${ck}`)
      assert.ok(!tokens.has(r.version) && !known.includes(r.version), `seed ${seed} step ${step}: a fresh token`)
      tokens.add(r.version); known.push(r.version)
      for (const p of change.put ?? []) rows.set(p.key, p.value)
      for (const d of change.del ?? []) rows.delete(d)
      kind = { create: 'records', write: 'records', stage: 'moving', discard: 'legacy', activate: 'records' }[ck]
      const seen = await (s === a ? b : a).scan({ from: '-', limit: 500 }, r.version)
      assert.deepEqual(seen.rows, [...rows].sort((p, q) => (p[0] < q[0] ? -1 : 1)).map(([k, v]) => ({ key: k, value: v })), `seed ${seed} step ${step}: the rows`)
      const o = await old.read()
      if (kind === 'records') assert.equal(o.state, '{"lock":1}')
      else assert.deepEqual(o.state, oldValue)
    }
  }
})
