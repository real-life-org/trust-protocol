// own-early-receipt: the counterpart's acknowledgement of what another own device sent reaches this holder before the
// sent record and the envelope do. Does the holder take it, keep it, and know with the record and the envelope that the
// counterpart has the message?
//
// Every case runs on two phones at once, from one state, with the same inputs at the same times: one over the one value
// (`createHolder`), one over the logical rows (`createHolderOnRecords` of `./rows`, which apps use; own-stock.test.mjs runs
// its `rows` cases on the chunk format, where a fact has no row of its own). After every step both have answered the
// same and hold the same state. The fact's key is long (five identifiers, own/holder.ts `ackFactKey`): it must fit
// however the format names its rows.
//
// The phones are closed and opened again over what they stored; what is kept is read from the store, not from the holder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder } from '../dist/index.js'
import { jcs } from '../dist/core.js'
import { signRecord, envelopeHash, recordId } from '../dist/own-log.js'
import { InMemoryRecordStore, InMemoryStore } from '../dist/testing.js'
import { createHolderOnRecords, moveToRecords } from '../dist/rows.js'
import { ok, unsigned, world } from './own-fixture.mjs'
import { contentsOf, opened, rowKey } from './rows-logical-fixture.mjs'

const DAY = 86_400_000
/** the most characters of a record key, which a key written out of the fact's own key would be over */
const KEY_MAX = 240

/** the phone over the one value: `read` reads what the store holds */
async function onValue (keys, state) {
  const store = new InMemoryStore()
  await store.commit(null, state)
  const open = async () => ({ h: await createHolder({ store, keys }, { invariants: true }) })
  return { ...(await open()), open, read: async () => (await store.read()).state }
}

/** the phone over rows, its one value moved there as an app does; `ackRows`: the rows of the acknowledgements (the
 *  row that says an empty collection is there is none) */
async function onRows (keys, state) {
  const root = new InMemoryRecordStore()
  await root.connect().oldPort().commit(null, state)
  assert.equal((await moveToRecords(root.connect(), { rowKey })).kind, 'moved')
  const open = async () => ({ h: await createHolderOnRecords(root.connect(), { rowKey, predecessorEnded: true }, { keys }, { invariants: true }) })
  const ackRows = async () => {
    const { kind, rows } = await contentsOf(root.connect())
    assert.equal(kind, 'records')
    return rows.filter((r) => r.key.startsWith('r/')).map((r) => ({ key: r.key, ...opened(r.value) })).filter((r) => r.path.tag === 'own.acks' && r.path.key.length > 0)
  }
  // (what the store holds: a holder of its own over the rows, for this reading alone)
  const read = async () => { const { h } = await open(); try { return (await h.snapshot()).state } finally { await h.close() } }
  return { ...(await open()), open, read, ackRows }
}

/** What a call answers, or what it threw: `threw` is no answer, and never equal to one. */
const answerOf = async (call) => { try { return await call() } catch (e) { return { threw: `${e.code ?? e.name}: ${e.message}` } } }

/** Whether the phone knows that the counterpart has what `device` sent by `act`: `yes`, it holds the acknowledgement;
 *  `undetermined`, it knows the message and no acknowledgement of it; `no`, it does not know the message. */
async function knows (h, device, act) {
  const row = (await h.ownSent()).sent.find((s) => s.device === device && s.act === act)
  return row === undefined ? 'no' : row.acknowledged ? 'yes' : 'undetermined'
}

/** The phone of `W` on both stores. Each call goes to both, and the answer is the one both gave. */
async function phones (W) {
  const state = await W.T.read()
  const names = ['one value', 'rows']
  const pair = [await onValue(W.T.keys, structuredClone(state)), await onRows(W.T.keys, structuredClone(state))]
  /** `call` on both; what is compared is the whole of what each answered, `part` only picks what the case looks at */
  async function both (step, call, part = (g) => g) {
    const got = []
    for (const P of pair) got.push(await call(P))
    assert.deepEqual({ step, [names[1]]: got[1] }, { step, [names[1]]: got[0] }, 'rows answer as the one value does')
    return part(got[0])
  }
  async function same (step) {
    const [a, b] = [await answerOf(() => pair[0].read()), await answerOf(() => pair[1].read())]
    assert.deepEqual([step, a.threw, b.threw], [step, undefined, undefined], 'both stores can be read')
    assert.ok(jcs(a) === jcs(b), `${step}: both stores hold the same state`)
  }
  return {
    /** the acknowledgement is handed in: the disposition, or what was thrown */
    async receives (step, ack, when) {
      const r = await both(step, (P) => answerOf(() => P.h.receive(ack.envelope, when)), (g) => g.threw ?? [g.disposition, (g.outbound ?? []).length])
      await same(step)
      return r
    },
    async takes (step, pieces, when) {
      const r = await both(step, (P) => answerOf(() => P.h.takeOwn(pieces, { when })), (g) => g.threw ?? [...ok(g).detail.records, ...g.detail.envelopes].map((x) => x.outcome))
      await same(step)
      return r
    },
    /** `call`: resume or tick, which the host calls as time passes */
    async asks (call, step, when) {
      const r = await both(step, (P) => answerOf(() => P.h[call](when)), (g) => g.threw ?? 'answered')
      await same(step)
      return r
    },
    knows: (step, device, act) => both(step, (P) => knows(P.h, device, act)),
    /** the documents whose acknowledgement the stores hold; on rows each has one row of its own */
    async kept (step) {
      const facts = await both(step, async (P) => Object.entries((await P.read()).own.acks).map(([key, f]) => [key, f.ref]))
      const rows = await pair[1].ackRows()
      assert.deepEqual([step, rows.map((r) => r.path.key)], [step, facts.map(([key]) => [key])], 'a row for each fact')
      for (const r of rows) assert.ok(r.key.length <= KEY_MAX && r.path.key[0].length > KEY_MAX, `${step}: a fact whose own key no record key could carry`)
      return facts.map(([, ref]) => ref)
    },
    async reopen (step) {
      for (const P of pair) { await P.h.close(); Object.assign(P, await P.open()) }
      await same(step)
    },
    async close () { for (const P of pair) await P.h.close() },
  }
}

test('the acknowledgement comes first: it is taken and kept, through an opening too; the sent record alone leaves it undetermined, with the envelope the phone knows that the friend has the message', async () => {
  const W = await world(0xa1)
  const { o, record } = await W.write('hello', 'writing-1')
  const P = await phones(W)
  const asked = (step) => P.knows(step, W.dk.device, 'writing-1')
  assert.deepEqual(await P.takes('admission', { records: [W.admit] }, W.tick()), ['kept'])
  const ack = await W.acknowledged(o)
  assert.deepEqual(await P.receives('early acknowledgement', ack, W.tick()), ['unique', 0])
  assert.deepEqual([await P.kept('taken'), await asked('taken')], [[o.digest], 'no'])
  await P.reopen('opened again')
  assert.deepEqual([await P.kept('opened again'), await asked('opened again')], [[o.digest], 'no'])
  assert.deepEqual(await P.receives('the same again', ack, W.tick()), ['duplicate-known', 0])
  assert.deepEqual(await P.takes('sent record', { records: [record] }, W.tick()), ['kept'])
  assert.equal(await asked('sent record'), 'undetermined')
  assert.deepEqual(await P.takes('envelope', { envelopes: [o.envelope] }, W.tick()), ['kept'])
  assert.equal(await asked('envelope'), 'yes')
  await P.reopen('opened at the end')
  assert.deepEqual([await P.kept('opened at the end'), await asked('opened at the end')], [[o.digest], 'yes'])
  await P.close()
})

test('the acknowledgement comes last, the phone opened again before it: undetermined, then yes', async () => {
  const W = await world(0xa2)
  const { o, record } = await W.write('hello', 'writing-1')
  const P = await phones(W)
  assert.deepEqual(await P.takes('all but the acknowledgement', { records: [W.admit, record], envelopes: [o.envelope] }, W.tick()), ['kept', 'kept', 'kept'])
  assert.equal(await P.knows('before', W.dk.device, 'writing-1'), 'undetermined')
  const ack = await W.acknowledged(o)
  await P.reopen('opened again')
  assert.deepEqual(await P.receives('acknowledgement', ack, W.tick()), ['unique', 0])
  assert.deepEqual([await P.kept('after'), await P.knows('after', W.dk.device, 'writing-1')], [[o.digest], 'yes'])
  await P.close()
})

test('no device is admitted: the early acknowledgement is refused and nothing of it is kept; with everything else later it stays undetermined', async () => {
  const W = await world(0xa3)
  const { o, record } = await W.write('hello', 'writing-1')
  const P = await phones(W)
  assert.deepEqual(await P.receives('early acknowledgement', await W.acknowledged(o), W.tick()), ['failed', 0])
  assert.deepEqual(await P.kept('refused'), [])
  await P.takes('everything else', { records: [W.admit, record], envelopes: [o.envelope] }, W.tick())
  assert.equal(await P.knows('everything else', W.dk.device, 'writing-1'), 'undetermined')
  await P.close()
})

for (const [days, found] of [[29, 'yes'], [31, 'undetermined']]) {
  test(`the sent record and the envelope come ${days} days after the acknowledgement: ${found}`, async () => {
    const W = await world(0xa4)
    const { o, record } = await W.write('hello', 'writing-1')
    const P = await phones(W)
    const asked = (step) => P.knows(step, W.dk.device, 'writing-1')
    await P.takes('admission', { records: [W.admit] }, W.tick())
    const ack = await W.acknowledged(o)
    assert.deepEqual(await P.receives('early acknowledgement', ack, W.tick()), ['unique', 0])
    await P.reopen('opened again')
    assert.equal(await P.asks('resume', 'later', W.tick(days * DAY)), 'answered')
    // (past its time it stands until a tick lets it go, and counts no more: own/holder.ts, the header)
    assert.deepEqual(await P.kept('later'), [o.digest])
    assert.deepEqual(await P.takes('record and envelope', { records: [record], envelopes: [o.envelope] }, W.tick()), ['kept', 'kept'])
    assert.equal(await asked('record and envelope'), found)
    assert.equal(await P.asks('tick', 'tick', W.tick()), 'answered')
    assert.deepEqual([await P.kept('tick'), await asked('tick')], [found === 'yes' ? [o.digest] : [], found])
    // the friend is handed the envelope again and gives the acknowledgement it gave: the phone knows it, and no more than before
    const again = await W.acknowledged(o)
    assert.equal(again.digest, ack.digest)
    assert.deepEqual(await P.receives('the same again', again, W.tick()), ['duplicate-known', 0])
    await P.reopen('opened at the end')
    assert.equal(await asked('opened at the end'), found)
    await P.close()
  })
}

test('laptop and tablet each sent by an act of the same name, and only the laptop\'s message is acknowledged, before the phone knows of either: yes for the laptop\'s, undetermined for the tablet\'s', async () => {
  const W = await world(0xa5)
  const one = await W.write('from the laptop', 'writing-1')
  // (one holder seals for both; what the tablet sent is what the tablet signs)
  const two = await W.write('from the tablet', 'writing-2')
  const byTablet = await signRecord({ ...unsigned(two.record), signer: W.tk.device, parents: [await recordId(W.admitTablet)], body: { ...two.record.body, act: 'writing-1' } }, W.byTablet)
  assert.notEqual(await envelopeHash(one.o.envelope), await envelopeHash(two.o.envelope))
  const P = await phones(W)
  await P.takes('admissions', { records: [W.admit, W.admitTablet] }, W.tick())
  assert.deepEqual(await P.receives('early acknowledgement', await W.acknowledged(one.o), W.tick()), ['unique', 0])
  await P.reopen('opened again')
  assert.deepEqual(await P.takes('both messages', { records: [one.record, byTablet], envelopes: [one.o.envelope, two.o.envelope] }, W.tick()), ['kept', 'kept', 'kept', 'kept'])
  assert.deepEqual(await P.kept('both messages'), [one.o.digest])
  assert.deepEqual([await P.knows('laptop', W.dk.device, 'writing-1'), await P.knows('tablet', W.tk.device, 'writing-1'), await P.knows('no such act', W.dk.device, 'writing-2')], ['yes', 'undetermined', 'no'])
  await P.close()
})
