// own-message-taken: what a second device of a person asks of the record
// store when it takes a message (EXPERIMENTAL, as the port is).
//
// The act comes from the model "a device that answers for its own work"
// (real-life-org/port-experimente, src/lab/own-devices/OWN.md, rules 4 and
// 13). Taking a message makes several things durable together: that the
// message id is completed on its channel, the line, the text and the
// original under their digests, the acknowledgement that is owed, the
// outcome of the document, and the release that is owed at the mediator.
// Here that is ONE commit behind the head, and the test holds the port to
// what the model needs of it:
//   - all of the act or nothing, wherever the commit breaks off;
//   - after an answer that did not come, the holder finds out by reading,
//     under one version, and never by writing again blindly;
//   - a plan made on a head that has moved is not written;
//   - a content that is there already is no error of the act;
//   - what is too large for a commit is refused before anything is tried.
//
// NOT fixed by this test, and free to change: the names of the keys, how the
// act is cut into rows, how many rows it has, their order within the
// commit, and the text of the head. The writer below is the test's own and
// stands for no format of the library.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore } from '../dist/testing.js'
import { RecordStoreError, RECORD_LIMITS } from '../dist/index.js'

// ── the test's own writer (binds nobody) ──────────────────────────────────

const LOCK = '{"lock":"own-message-taken"}'
const headText = (h) => JSON.stringify(h)
const headOf = (text) => JSON.parse(text)
const tryKey = (mark) => `try/${mark}`

/** every row of the stock, in key order, and the head: what is durable */
async function stock (s) {
  const head = await s.readHead()
  const rows = []
  for (let after; ;) {
    const page = await s.scan({ from: '-', limit: 500, ...(after === undefined ? {} : { after }) }, head.version ?? undefined)
    assert.equal(page.ok, true)
    rows.push(...page.rows)
    if (!page.more) break
    after = page.rows.at(-1).key
  }
  return { version: head.kind === 'records' ? head.version : null, head: head.kind === 'records' ? headOf(head.head) : null, rows }
}

/** a store with an installation, a stock of contacts in place and nothing else */
async function opened () {
  const s = new InMemoryRecordStore()
  const r = await s.commit(null, { kind: 'create', head: headText({ n: 0, places: 0, last: null }), lock: LOCK })
  assert.equal(r.ok, true)
  return s
}

/** The plan of "a message is taken", made on the stock as read: the rows of the act, the head that then stands
 *  and the mark of the attempt. The mark is written twice in the same commit, in the head and as a row of its
 *  own, so that one reading under one version can say whether the attempt is there. */
async function planTaken (s, m, writer = 'w1') {
  const at = await stock(s)
  const place = at.head.places + 1
  const mark = `${writer}.${at.head.n + 1}`
  const text = `text-${m.body.length}-${Buffer.from(m.body).toString('hex').slice(0, 40)}`
  const content = [{ key: `content/${text}`, value: m.body }, { key: `content/${m.digest}`, value: m.original }]
  // a content is kept once under its digest: one that is there already (with the same value) is not added again
  const had = await s.get(content.map((r) => r.key), at.version)
  assert.equal(had.ok, true)
  for (const row of had.rows) assert.equal(row.value, content.find((r) => r.key === row.key).value, 'a content under its digest has one value')
  return {
    expected: at.version,
    mark,
    change: {
      kind: 'write',
      head: headText({ n: at.head.n + 1, places: place, last: mark }),
      add: [
        { key: `done/${m.label}.${m.mid}`, value: JSON.stringify({ body: text }) },
        { key: `entry/${String(place).padStart(6, '0')}`, value: JSON.stringify({ kind: 'got', digest: m.digest, mid: m.mid, label: m.label, text }) },
        ...content.filter((r) => !had.rows.some((x) => x.key === r.key)),
        { key: `owed/${m.digest}`, value: JSON.stringify({ to: m.from, given: 1, at: m.day }) },
        { key: `seen/${m.digest}`, value: JSON.stringify({ outcome: 'taken' }) },
        { key: `task/${m.fetch}.${m.digest}`, value: JSON.stringify({ handed: 1 }) },
        { key: tryKey(mark), value: JSON.stringify({ act: 'taken', fetch: m.fetch, digest: m.digest }) },
      ],
      put: [{ key: `earned/${m.label}`, value: '1' }],
      // the row of the attempt before this one has done its work
      ...(at.head.last === null ? {} : { del: [tryKey(at.head.last)] }),
    },
  }
}

/** The holder reads whether an attempt is there: the head and the attempt's row under ONE version. Named in
 *  the head and its row there: it landed. Neither: it did not. One without the other: the stock is not sound. */
async function landed (s, mark) {
  for (let n = 0; n < 5; n++) {
    const head = await s.readHead()
    const got = await s.get([tryKey(mark)], head.version)
    if (!got.ok) continue                                   // the head moved between the two reads: read again
    const named = headOf(head.head).last === mark, row = got.rows.length === 1
    return named && row ? 'landed' : !named && !row ? 'not landed' : 'damaged'
  }
  throw new Error('the head did not stand still')
}

const M1 = { fetch: 'f1', digest: 'd-m1', mid: 'm1', label: 'pair.1', from: 'peer-1', day: 3, body: 'hello', original: 'sealed:hello' }
const M2 = { fetch: 'f2', digest: 'd-m2', mid: 'm2', label: 'pair.1', from: 'peer-1', day: 3, body: 'hello', original: 'sealed:hello again' }

/** the stock after the act went through undisturbed */
async function undisturbed (...ms) {
  const s = await opened()
  for (const m of ms) { const p = await planTaken(s, m); assert.equal((await s.commit(p.expected, p.change)).ok, true) }
  const { head, rows } = await stock(s)
  return { head, rows }
}
const durable = async (s) => { const { head, rows } = await stock(s); return { head, rows } }

// ── the act ───────────────────────────────────────────────────────────────

test('a message is taken in one commit: every row of the act is there under one version, and the token is fresh', async () => {
  const s = await opened()
  const before = await stock(s)
  const p = await planTaken(s, M1)
  const begun = s.commitsBegun
  const r = await s.commit(p.expected, p.change)
  assert.equal(r.ok, true)
  assert.equal(s.commitsBegun, begun + 1)
  assert.notEqual(r.version, before.version)
  const after = await stock(s)
  assert.equal(after.version, r.version)
  assert.deepEqual(after.rows.map((x) => x.key).sort(), [...p.change.add, ...p.change.put].map((x) => x.key).sort())
  assert.deepEqual(after.head, { n: 1, places: 1, last: 'w1.1' })
  assert.equal(await landed(s, p.mark), 'landed')
})

test('the commit breaks off after any number of its writes, fails before writing, or meets a full disk: nothing of the act stands, the token is the same, and the same plan then goes through to the undisturbed end', async () => {
  const want = await undisturbed(M1)
  const writes = (await planTaken(await opened(), M1)).change
  const n = writes.add.length + writes.put.length + 1          // every row and the head
  const faults = [{ end: 'failed' }, { end: 'full' }, ...Array.from({ length: n + 2 }, (_, after) => ({ end: 'abort', after }))]
  for (const fault of faults) {
    const s = await opened()
    const before = await stock(s)
    const p = await planTaken(s, M1)
    s.fail(fault)
    await assert.rejects(s.commit(p.expected, p.change), (e) => e instanceof RecordStoreError && e.code === 'failed', JSON.stringify(fault))
    assert.deepEqual(await stock(s), before, JSON.stringify(fault))
    assert.equal(await landed(s, p.mark), 'not landed')
    // confirmed that nothing was written: the plan still fits its head
    assert.equal((await s.commit(p.expected, p.change)).ok, true)
    assert.deepEqual(await durable(s), want, JSON.stringify(fault))
  }
})

test('the answer does not come: the holder sees the same whether the act is there or not, finds out by reading under one version, and writes again only where it read that nothing landed', async () => {
  const want = await undisturbed(M1)
  const seen = []
  for (const written of [true, false]) {
    const s = await opened()
    const p = await planTaken(s, M1)
    s.fail({ end: 'unknown', written })
    const e = await s.commit(p.expected, p.change).then(() => null, (x) => x)
    assert.ok(e instanceof RecordStoreError)
    seen.push([e.code, e.message])
    const begun = s.commitsBegun
    const verdict = await landed(s, p.mark)
    assert.equal(verdict, written ? 'landed' : 'not landed')
    assert.equal(s.commitsBegun, begun, 'reading writes nothing')
    if (verdict === 'not landed') assert.equal((await s.commit(p.expected, p.change)).ok, true)
    // written again blindly where it landed, the plan no longer fits its head, and nothing is doubled
    else assert.deepEqual(await s.commit(p.expected, p.change), { ok: false, reason: 'conflict' })
    assert.deepEqual(await durable(s), want, String(written))
  }
  assert.deepEqual(seen[0], seen[1])
  assert.equal(seen[0][0], 'unknown')
})

test('the answer does not come and the holder goes down: opened anew it has forgotten the mark, and the act is found by what it wrote (the message id completed on its channel, with its body)', async () => {
  for (const written of [true, false]) {
    const first = await opened()
    const p = await planTaken(first, M1)
    first.fail({ end: 'unknown', written })
    await assert.rejects(first.commit(p.expected, p.change), (e) => e.code === 'unknown')
    const again = first.connect()
    first.close()
    await assert.rejects(first.readHead(), (e) => e.code === 'failed')
    const done = await again.get([`done/${M1.label}.${M1.mid}`])
    assert.equal(done.ok, true)
    assert.equal(done.rows.length, written ? 1 : 0)
    // the same pickup brought in again: taken now where it was not, and not taken twice where it was
    if (!written) { const q = await planTaken(again, M1); assert.equal((await again.commit(q.expected, q.change)).ok, true) }
    assert.deepEqual(await durable(again), await undisturbed(M1))
  }
})

test('a stock the reading cannot stand behind: the head names an attempt whose row is missing, or the row is there and the head does not name it', async () => {
  const s = await opened()
  const at = await stock(s)
  const named = await s.commit(at.version, { kind: 'write', head: headText({ n: 1, places: 0, last: 'w1.1' }) })
  assert.equal(await landed(s, 'w1.1'), 'damaged')
  await s.commit(named.version, { kind: 'write', head: headText({ n: 2, places: 0, last: null }), add: [{ key: tryKey('w1.2'), value: '{}' }] })
  assert.equal(await landed(s, 'w1.2'), 'damaged')
  assert.equal(await landed(s, 'w1.9'), 'not landed')
})

test('a plan fits the head it was made on: with another commit in between it is a conflict, nothing of it is written, and made anew it goes through', async () => {
  const s = await opened()
  const old = await planTaken(s, M1)
  const other = s.connect()                                     // another connection on the same stock: no cache hides its commit
  const q = await planTaken(other, M2, 'w2')
  assert.equal((await other.commit(q.expected, q.change)).ok, true)
  const before = await stock(s)
  assert.deepEqual(await s.commit(old.expected, old.change), { ok: false, reason: 'conflict' })
  assert.deepEqual(await stock(s), before)
  assert.equal(await landed(s, old.mark), 'not landed')
  const anew = await planTaken(s, M1)
  assert.notDeepEqual(anew.change, old.change)                  // another place, another mark, and the text is there already
  assert.equal((await s.commit(anew.expected, anew.change)).ok, true)
  const end = await stock(s)
  assert.deepEqual(end.head, { n: 2, places: 2, last: 'w1.2' })
  assert.deepEqual(end.rows.filter((r) => r.key.startsWith('entry/')).map((r) => JSON.parse(r.value).mid), ['m2', 'm1'])
  assert.deepEqual(end.rows.filter((r) => r.key.startsWith('try/')).map((r) => r.key), ['try/w1.2'])
})

test('a content that is there already is no error of the act: a plan that adds it anyway is refused whole and names the key; made with a look at what is there it goes through and keeps the content once', async () => {
  const s = await opened()
  const first = await planTaken(s, M1)
  assert.equal((await s.commit(first.expected, first.change)).ok, true)
  // M2 has the same text under another document
  const good = await planTaken(s, M2)
  const textKey = first.change.add.find((r) => r.key.startsWith('content/text-')).key
  assert.equal(good.change.add.some((r) => r.key === textKey), false)
  const blind = { ...good.change, add: [...good.change.add, { key: textKey, value: M2.body }] }
  const before = await stock(s)
  assert.deepEqual(await s.commit(good.expected, blind), { ok: false, reason: 'exists', key: textKey })
  assert.deepEqual(await stock(s), before)
  assert.equal((await s.commit(good.expected, good.change)).ok, true)
  const end = await stock(s)
  assert.equal(end.rows.filter((r) => r.key === textKey).length, 1)
  assert.deepEqual(await durable(s), await undisturbed(M1, M2))
})

test('what is too large is refused before anything is tried: a commit of 2,000 rows and of 4 MiB goes through, one row or one byte more is refused, and so is an original of more than 256 KiB; the stock stands as it was', async () => {
  const s = await opened()
  const at = await stock(s)
  const head = headText({ n: 1, places: 0, last: null })
  const key = (i) => `big/${String(i).padStart(6, '0')}`
  const tooMany = { kind: 'write', head, add: Array.from({ length: RECORD_LIMITS.commitRows }, (_, i) => ({ key: key(i), value: '' })) }
  const begun = s.commitsBegun
  await assert.rejects(s.commit(at.version, tooMany), TypeError)
  // one value over the bound: a unit that cannot be cut is known to be too large before it is taken
  await assert.rejects(s.commit(at.version, { kind: 'write', head, add: [{ key: 'content/huge', value: 'x'.repeat(RECORD_LIMITS.valueBytes + 1) }] }), TypeError)
  // bytes: the head, and for every row its key and its value
  const rowBytes = RECORD_LIMITS.valueBytes + key(0).length
  const full = Math.floor((RECORD_LIMITS.commitBytes - head.length) / rowBytes)
  const rest = RECORD_LIMITS.commitBytes - head.length - full * rowBytes - key(0).length
  assert.ok(rest >= 0 && rest <= RECORD_LIMITS.valueBytes)
  const exact = (extra) => ({ kind: 'write', head, add: [...Array.from({ length: full }, (_, i) => ({ key: key(i), value: 'x'.repeat(RECORD_LIMITS.valueBytes) })), { key: key(full), value: 'x'.repeat(rest + extra) }] })
  await assert.rejects(s.commit(at.version, exact(1)), TypeError)
  assert.equal(s.commitsBegun, begun)
  assert.deepEqual(await stock(s), at)
  const bytes = await s.commit(at.version, exact(0))
  assert.equal(bytes.ok, true)
  const rows = await s.commit(bytes.version, { kind: 'write', head, add: tooMany.add.slice(1).map((r) => ({ key: `more/${r.key.slice(4)}`, value: '' })) })
  assert.equal(rows.ok, true)                                   // 1,999 rows and the head
})
