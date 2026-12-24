// own-message-taken: what a second device of a person asks of the record
// store when it takes a message (EXPERIMENTAL, as the port is).
//
// The act comes from the model "a device that answers for its own work"
// (real-life-org/port-experimente, src/lab/own-devices/OWN.md: rule 5 for
// taking a message, rule 4 for the channel it makes ready, rule 13 for a
// write and what became of it). Taking a message makes several things
// durable together: that the message id is completed on its channel, the
// line, the text and the original under their digests, the acknowledgement
// that is owed, the outcome of the document, and the release that is owed
// at the mediator. Here that is ONE commit behind the head, and the test
// holds the port to what the model needs of it:
//   - all of the act or nothing, wherever the commit breaks off;
//   - after an answer that did not come, the holder finds out by reading,
//     under one version, and never by writing again blindly;
//   - a plan made on a head that has moved is not written;
//   - a content that is there already is no error of the act;
//   - what is too large for a commit is refused before anything is tried.
//
// What must stand after a commit is worked out here, from the stock read
// before and the plan, BEFORE the plan is handed to the store (which gets a
// copy), and compared with the whole stock (the text of the head, every key
// and every value) right after each end of a commit, before anything else
// is written. A row that has nothing to do with the act stands in the stock
// from the start and must stay as it is.
//
// The reading after a lost answer holds under one condition, the model's
// (rule 13): ONE holder writes, it does nothing else until it has read, and
// its mark names the one attempt that is open. Only then may the next act
// remove the row of the attempt before it. With writers that do not wait
// for one another a missing row says nothing; that would need attempts
// named apart and rows kept until each is cleared, and is not what is
// tested here.
//
// NOT fixed by this test, and free to change: the names of the keys, how the
// act is cut into rows, how many rows it has, their order within the
// commit, and the text of the head. The writer below is the test's own and
// stands for no format of the library.
//
// Every check is a function of "a way to make a store", so that the same
// checks can be run on stores that are wrong on purpose; the last test
// does that, and names for each the check that must catch it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { InMemoryRecordStore } from '../dist/testing.js'
import { RecordStoreError, RECORD_LIMITS, recordCommitRequest } from '../dist/index.js'

// ── the test's own writer (binds nobody) ──────────────────────────────────

const LOCK = '{"lock":"own-message-taken"}'
const BYSTANDER = Object.freeze({ key: 'other/untouched', value: 'stays as it is' })
const headText = (h) => JSON.stringify(h)
const headOf = (text) => JSON.parse(text)
const tryKey = (mark) => `try/${mark}`
const copy = (x) => JSON.parse(JSON.stringify(x))
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** every row of the stock, read in pages under the version of the head, and the head: what is durable */
async function stock (s, limit = 500) {
  const head = await s.readHead()
  const rows = []
  for (let after; ;) {
    const page = await s.scan({ from: '-', limit, ...(after === undefined ? {} : { after }) }, head.version)
    assert.equal(page.ok, true)
    rows.push(...page.rows)
    if (!page.more) break
    after = page.rows.at(-1).key
  }
  return { version: head.version, text: head.head, head: headOf(head.head), rows }
}

/** a store with an installation and one row that no act here touches. The store gets a copy of the request and
 *  must leave it as it was; what then stands is held to values written out here, not to what was handed over. */
async function opened (make) {
  const s = make()
  const r = await hand(s, null, { kind: 'create', head: headText({ n: 0, places: 0, last: null }), lock: LOCK, put: [{ key: BYSTANDER.key, value: BYSTANDER.value }] })
  assert.equal(r.ok, true)
  const now = await stock(s)
  assert.deepEqual({ version: now.version, text: now.text, rows: now.rows }, { version: r.version, text: '{"n":0,"places":0,"last":null}', rows: [{ key: 'other/untouched', value: 'stays as it is' }] }, 'the stock a store starts with')
  return s
}

/** What must stand once a change is written, worked out from the stock before and the change alone. */
function after (before, change) {
  const rows = new Map(before.rows.map((r) => [r.key, r.value]))
  for (const k of change.del ?? []) rows.delete(k)
  for (const r of [...(change.add ?? []), ...(change.put ?? [])]) rows.set(r.key, r.value)
  return { text: change.head, head: headOf(change.head), rows: [...rows].map(([key, value]) => ({ key, value })).sort(byKey) }
}
/** A change is handed to the store as a copy of its own: what the store does with the object it was given does
 *  not reach the plan the test holds, and the store must not change what it was given either. */
async function hand (s, expected, change) {
  const given = copy(change)
  const check = () => assert.ok(isDeepStrictEqual(given, change), 'the request is not changed by the store')
  let r
  try { r = await s.commit(expected, given) } catch (e) { check(); throw e }
  check()
  return r
}
/** the stock is exactly this, right now: the text of the head, every key and every value. Compared row by row, and
 *  the first difference named by its key: a report of the difference of two large stocks fills the memory. */
async function stands (s, want, why, limit) {
  const now = await stock(s, limit)
  assert.equal(now.text, want.text, why)
  for (let i = 0; i < Math.max(now.rows.length, want.rows.length); i++) {
    const a = now.rows[i], b = want.rows[i]
    assert.ok(a !== undefined && b !== undefined && a.key === b.key && a.value === b.value, `${why}: row ${i} is ${a?.key}, should be ${b?.key}`)
  }
  return now.version
}

/** The plan of "a message is taken", made on the stock as read: the rows of the act, the head that then stands
 *  and the mark of the attempt. The mark is written twice in the same commit, in the head and as a row of its
 *  own, so that one reading under one version can say whether the attempt is there. */
async function planTaken (s, m, writer = 'w1') {
  const at = await stock(s)
  const place = at.head.places + 1
  const mark = `${writer}.${at.head.n + 1}`
  const text = `text-${Buffer.from(m.body).toString('hex')}`
  const content = [{ key: `content/${text}`, value: m.body }, { key: `content/${m.digest}`, value: m.original }]
  // a content is kept once under its digest: one that is there already is not added again, and must be the same
  const had = await s.get(content.map((r) => r.key), at.version)
  assert.equal(had.ok, true)
  for (const row of had.rows) assert.equal(row.value, content.find((r) => r.key === row.key).value, 'a content under its digest has one value')
  return {
    before: at,
    expected: at.version,
    mark,
    done: { key: `done/${m.label}.${m.mid}`, value: JSON.stringify({ body: text }) },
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
      put: [{ key: `earned/${m.label}`, value: m.mid }],
      // the row of the attempt before this one has done its work (one holder, which cleared it: see the header)
      ...(at.head.last === null ? {} : { del: [tryKey(at.head.last)] }),
    },
  }
}

/** The holder reads whether its attempt is there: the head and the attempt's row under ONE version. Named in the
 *  head and its row there: it landed. Neither: it did not. One without the other: the stock is not sound. A head
 *  that moved between the two reads means reading again. An error of a read is no answer: it is thrown on, and
 *  nothing is concluded from it. `seen` gets what each read gave. */
async function landed (s, mark, seen = []) {
  for (let n = 0; n < 5; n++) {
    const head = await s.readHead()
    const got = await s.get([tryKey(mark)], head.version)
    seen.push({ version: head.version, get: got.ok ? got.rows.length : got.reason })
    if (!got.ok) continue
    // the one key that was asked for, or nothing: any other answer is no evidence
    assert.ok(got.rows.length === 0 || (got.rows.length === 1 && got.rows[0].key === tryKey(mark)), `the read of ${tryKey(mark)} gave ${JSON.stringify(got.rows.map((r) => r.key))}`)
    const named = headOf(head.head).last === mark, row = got.rows.length === 1
    return named && row ? 'landed' : !named && !row ? 'not landed' : 'damaged'
  }
  throw new Error('the head did not stand still')
}

const M1 = { fetch: 'f1', digest: 'd-m1', mid: 'm1', label: 'pair.1', from: 'peer-1', day: 3, body: 'hello', original: 'sealed:hello' }
const M2 = { fetch: 'f2', digest: 'd-m2', mid: 'm2', label: 'pair.1', from: 'peer-1', day: 3, body: 'hello', original: 'sealed:hello again' }
const unknown = (e) => e instanceof RecordStoreError && e.code === 'unknown'
const failed = (e) => e instanceof RecordStoreError && e.code === 'failed'

// ── the checks, each of a way to make a store ─────────────────────────────

const bigKey = (i) => `big/${String(i).padStart(6, '0')}`

const CHECKS = {
  'a message is taken in one commit: the whole stock is what the plan says, the row that has nothing to do with it stays, and the token is fresh': async (make) => {
    const s = await opened(make)
    const p = await planTaken(s, M1)
    const want = after(p.before, p.change)
    const begun = s.commitsBegun
    const r = await hand(s, p.expected, p.change)
    assert.equal(r.ok, true)
    assert.equal(s.commitsBegun, begun + 1)
    assert.notEqual(r.version, p.expected)
    assert.equal(await stands(s, want, 'after the commit'), r.version)
    assert.ok(want.rows.some((x) => x.key === BYSTANDER.key && x.value === BYSTANDER.value))
    assert.equal(await landed(s, p.mark), 'landed')
  },

  'the commit breaks off after any number of its writes, fails before writing, or meets a full disk: nothing of the act stands, the token is the same, and the same plan then goes through; so for a second act, which also removes a row': async (make) => {
    for (const first of [[], [M1]]) {
      const probe = await opened(make)
      for (const m of first) { const q = await planTaken(probe, m); assert.equal((await hand(probe, q.expected, q.change)).ok, true) }
      const c = (await planTaken(probe, first.length ? M2 : M1)).change
      const n = c.add.length + c.put.length + (c.del ?? []).length + 1          // every row, every removal and the head
      const faults = [{ end: 'failed' }, { end: 'full' }, ...Array.from({ length: n + 2 }, (_, k) => ({ end: 'abort', after: k }))]
      for (const fault of faults) {
        const why = `${first.length} before, ${JSON.stringify(fault)}`
        const s = await opened(make)
        for (const m of first) { const q = await planTaken(s, m); assert.equal((await hand(s, q.expected, q.change)).ok, true) }
        const p = await planTaken(s, first.length ? M2 : M1)
        if (first.length) assert.deepEqual(p.change.del, ['try/w1.1'])
        const want = after(p.before, p.change)
        if (first.length) assert.equal(want.rows.some((x) => x.key === 'try/w1.1'), false)
        s.fail(fault)
        await assert.rejects(hand(s, p.expected, p.change), failed, why)
        // right away, before anything else is written: the stock as it was, under the token it had
        assert.equal(await stands(s, p.before, why), p.before.version, why)
        assert.equal(await landed(s, p.mark), 'not landed')
        // confirmed that nothing was written: the plan still fits its head
        const r = await hand(s, p.expected, p.change)
        assert.equal(r.ok, true, why)
        assert.equal(await stands(s, want, why), r.version)
      }
    }
  },

  'the answer does not come: the holder is told the same whether the act is there or not; right then the stock is the plan whole or the stock as it was; it finds out by reading under one version, and writes again only where it read that nothing landed': async (make) => {
    const told = []
    for (const written of [true, false]) {
      const s = await opened(make)
      const p = await planTaken(s, M1)
      const want = after(p.before, p.change)
      s.fail({ end: 'unknown', written })
      const e = await hand(s, p.expected, p.change).then(() => null, (x) => x)
      assert.ok(unknown(e))
      told.push([e.code, e.message])
      // before the holder does anything: all of the plan, under a fresh token, or nothing of it, under the old one
      const v = await stands(s, written ? want : p.before, `written: ${written}`)
      if (written) assert.notEqual(v, p.expected); else assert.equal(v, p.expected)
      const begun = s.commitsBegun
      const verdict = await landed(s, p.mark)
      assert.equal(verdict, written ? 'landed' : 'not landed')
      assert.equal(s.commitsBegun, begun, 'reading writes nothing')
      if (verdict === 'not landed') assert.equal((await hand(s, p.expected, p.change)).ok, true)
      // (a try against the rule, on purpose: written again blindly where it landed, the plan is a conflict)
      else assert.deepEqual(await hand(s, p.expected, p.change), { ok: false, reason: 'conflict' })
      await stands(s, want, `written: ${written}, at the end`)
    }
    assert.deepEqual(told[0], told[1])
  },

  'the answer does not come and the holder goes down: on another connection to the same stock it has forgotten its mark; the act is found by what it wrote, the message id completed on its channel with its body, and is done only where that is not there': async (make) => {
    for (const written of [true, false]) {
      const first = await opened(make)
      const p = await planTaken(first, M1)
      const want = after(p.before, p.change)
      first.fail({ end: 'unknown', written })
      await assert.rejects(hand(first, p.expected, p.change), unknown)
      const again = first.connect()
      first.close()
      await assert.rejects(first.readHead(), failed)
      // right after reopening, before anything is written
      await stands(again, written ? want : p.before, `written: ${written}, reopened`)
      const done = await again.get([p.done.key])
      assert.equal(done.ok, true)
      // what was read decides, not what the test knows: the completion is there with this body, or it is not there
      const found = done.rows.length === 1
      if (found) assert.deepEqual(done.rows[0], p.done)
      assert.equal(found, written, 'the control: what was read is what was put in')
      if (!found) { const q = await planTaken(again, M1); assert.equal((await hand(again, q.expected, q.change)).ok, true) }
      await stands(again, want, `written: ${written}, at the end`)
    }
  },

  'the reading itself: a head that moves between its two reads is a conflict and is read again; a stock that names an attempt without its row, or has the row without the name, is not sound; an error of a read is no answer': async (make) => {
    // another writer commits between the head and the row: the first get is a conflict, the second reading answers
    const s = await opened(make)
    const other = s.connect()
    const q = await planTaken(other, M2, 'w2')
    let once = true
    const racing = { readHead: async () => { const h = await s.readHead(); if (once) { once = false; assert.equal((await hand(other, q.expected, q.change)).ok, true) } return h }, get: (k, v) => s.get(k, v) }
    const seen = []
    assert.equal(await landed(racing, 'w1.1', seen), 'not landed')
    assert.deepEqual(seen.map((x) => x.get), ['conflict', 0])
    assert.notEqual(seen[0].version, seen[1].version)
    // a version that is no longer the head's is a conflict for a scan too
    assert.deepEqual(await s.scan({ from: '-', limit: 10 }, seen[0].version), { ok: false, reason: 'conflict' })
    // the two unsound stocks, written here by hand
    const t = await opened(make)
    const at = await stock(t)
    const named = await hand(t, at.version, { kind: 'write', head: headText({ n: 1, places: 0, last: 'w1.1' }) })
    assert.equal(await landed(t, 'w1.1'), 'damaged')
    await hand(t, named.version, { kind: 'write', head: headText({ n: 2, places: 0, last: null }), add: [{ key: tryKey('w1.2'), value: '{}' }] })
    assert.equal(await landed(t, 'w1.2'), 'damaged')
    assert.equal(await landed(t, 'w1.9'), 'not landed')
    // a read that fails, and a stock the store itself cannot stand behind: thrown on, never "not landed"
    t.failRead()
    await assert.rejects(landed(t, 'w1.9'), failed)
    t.damage('drop-lock')
    await assert.rejects(landed(t, 'w1.9'), (e) => e instanceof RecordStoreError && e.code === 'damaged')
  },

  'a plan fits the head it was made on: with another commit in between it is a conflict, nothing of it is written, and made anew it goes through': async (make) => {
    const s = await opened(make)
    const old = await planTaken(s, M1)
    // the other commit touches no key of the old plan: only the head tells them apart
    const other = s.connect()
    const mid = await hand(other, old.expected, { kind: 'write', head: headText({ ...old.before.head, n: 1 }), add: [{ key: 'other/between', value: 'x' }] })
    assert.equal(mid.ok, true)
    const before = await stock(s)
    assert.deepEqual(await hand(s, old.expected, old.change), { ok: false, reason: 'conflict' })
    assert.equal(await stands(s, before, 'after the conflict'), mid.version)
    assert.equal(await landed(s, old.mark), 'not landed')
    const anew = await planTaken(s, M1)
    assert.notEqual(anew.mark, old.mark)
    const want = after(before, anew.change)
    const r = await hand(s, anew.expected, anew.change)
    assert.equal(r.ok, true)
    assert.equal(await stands(s, want, 'made anew'), r.version)
  },

  'a content that is there already is no error of the act: a plan that adds it anyway is refused whole and names the key, with the same value or another; made with a look at what is there it goes through and keeps the content once, as it was': async (make) => {
    const s = await opened(make)
    const first = await planTaken(s, M1)
    assert.equal((await hand(s, first.expected, first.change)).ok, true)
    // M2 has the same text under another document
    const good = await planTaken(s, M2)
    const textKey = first.change.add.find((r) => r.key.startsWith('content/text-')).key
    assert.equal(good.change.add.some((r) => r.key === textKey), false)
    for (const value of [M2.body, 'another text']) {
      const blind = { ...good.change, add: [...good.change.add, { key: textKey, value }] }
      assert.deepEqual(await hand(s, good.expected, blind), { ok: false, reason: 'exists', key: textKey }, value)
      assert.equal(await stands(s, good.before, value), good.expected)
    }
    const want = after(good.before, good.change)
    const r = await hand(s, good.expected, good.change)
    assert.equal(r.ok, true)
    assert.notEqual(r.version, good.expected)
    assert.equal(await stands(s, want, 'the second message'), r.version)
    assert.deepEqual((await s.get([textKey])).rows, [{ key: textKey, value: M1.body }])
  },

  'what is too large is refused before anything is tried: one row over the bound of a commit, and a value over its bound; a commit at the bound in rows goes through and is read back whole, row for row': async (make) => {
    const s = await opened(make)
    const at = await stock(s)
    const head = headText({ n: 1, places: 0, last: null })
    const tooMany = { kind: 'write', head, add: Array.from({ length: RECORD_LIMITS.commitRows }, (_, i) => ({ key: bigKey(i), value: String(i) })) }
    const begun = s.commitsBegun
    await assert.rejects(hand(s, at.version, tooMany), TypeError)
    // one value over the bound: a unit that cannot be cut is known to be too large before it is taken
    await assert.rejects(hand(s, at.version, { kind: 'write', head, add: [{ key: 'content/huge', value: 'x'.repeat(RECORD_LIMITS.valueBytes + 1) }] }), TypeError)
    assert.equal(s.commitsBegun, begun)
    assert.equal(await stands(s, at, 'after the refusals'), at.version)
    const many = { ...tooMany, add: tooMany.add.slice(1) }
    assert.equal(many.add.length, RECORD_LIMITS.commitRows - 1)
    const want = after(at, many)
    const rows = await hand(s, at.version, many)                // one row under the bound, and the head
    assert.equal(rows.ok, true)
    assert.equal(await stands(s, want, 'the commit at the bound in rows'), rows.version)
  },
}

/** the same for the bytes of a commit: apart from CHECKS, for a commit at the bound is large and only one store below
 *  is wrong about it */
const BYTES = {
  'one byte over the bound of a commit is refused before anything is tried; a commit at the bound in bytes goes through and is read back whole, row for row': async (make) => {
    const s = await opened(make)
    const at = await stock(s)
    const head = headText({ n: 1, places: 0, last: null })
    const begun = s.commitsBegun
    // bytes: the head, and for every row its key and its value
    const rowBytes = RECORD_LIMITS.valueBytes + bigKey(0).length
    const full = Math.floor((RECORD_LIMITS.commitBytes - head.length) / rowBytes)
    const rest = RECORD_LIMITS.commitBytes - head.length - full * rowBytes - bigKey(0).length
    assert.ok(rest >= 0 && rest <= RECORD_LIMITS.valueBytes)
    const exact = (extra) => ({ kind: 'write', head, add: [...Array.from({ length: full }, (_, i) => ({ key: bigKey(i), value: 'x'.repeat(RECORD_LIMITS.valueBytes) })), { key: bigKey(full), value: 'y'.repeat(rest + extra) }] })
    await assert.rejects(hand(s, at.version, exact(1)), TypeError)
    assert.equal(s.commitsBegun, begun)
    assert.equal(await stands(s, at, 'after the refusal'), at.version)
    const heavy = exact(0), want = after(at, heavy)
    const r = await hand(s, at.version, heavy)
    assert.equal(r.ok, true)
    assert.equal(await stands(s, want, 'the commit at the bound in bytes', 3), r.version) // small pages: a page is bounded by bytes too
  },
}

for (const [name, check] of Object.entries({ ...CHECKS, ...BYTES })) test(name, () => check(() => new InMemoryRecordStore()))

// ── stores that are wrong on purpose ──────────────────────────────────────

/** a connection that passes everything on to the reference, with `over` laid on top; other connections of the
 *  same stock are wrapped the same way */
function wrapped (inner, over) {
  const base = {
    readHead: () => inner.readHead(), get: (k, v) => inner.get(k, v), scan: (r, v) => inner.scan(r, v), commit: (e, c) => inner.commit(e, c),
    close: () => inner.close(), connect: () => wrapped(inner.connect(), over), fail: (f) => inner.fail(f), failRead: () => inner.failRead(), damage: (d) => inner.damage(d),
    get commitsBegun () { return inner.commitsBegun },
  }
  return Object.assign(base, over(inner, base))
}
const WRONG = {
  // keeps another value than it was given under one of the keys
  'another value than was written': [(inner) => ({ commit: (e, c) => inner.commit(e, { ...c, ...(c.add ? { add: c.add.map((r) => (r.key.startsWith('done/') ? { ...r, value: '{}' } : r)) } : {}) }) }),
    'a message is taken in one commit'],
  // an answer that did not come and a commit that did not land, and still one row of it is there
  'a part of a commit that did not land': [(inner) => ({
    commit: async (e, c) => {
      try { return await inner.commit(e, c) } catch (x) {
        const h = await inner.readHead()
        if (x.code === 'unknown' && h.kind === 'records' && h.version === e && c.put?.length) await inner.commit(e, { kind: 'write', head: h.head, put: c.put })
        throw x
      }
    },
  }), 'the answer does not come: the holder is told the same'],
  // reads whatever is there, whichever version was asked for
  'reads that do not hold to the version': [(inner) => ({ get: (k) => inner.get(k), scan: (r) => inner.scan(r) }), 'the reading itself'],
  // writes on whatever head is there
  'no compare-and-swap': [(inner) => ({ commit: async (e, c) => { const h = await inner.readHead(); return inner.commit(h.kind === 'empty' ? null : h.version, c) } }), 'a plan fits the head it was made on'],
  // `add` replaces a row that is there with another value
  '`add` that overwrites': [(inner) => ({
    commit: async (e, c) => {
      if (!c.add?.length || c.add.length > RECORD_LIMITS.getKeys) return inner.commit(e, c)
      const had = new Set((await inner.get(c.add.map((r) => r.key))).rows.map((r) => r.key))
      return inner.commit(e, { ...c, add: c.add.filter((r) => !had.has(r.key)), put: [...(c.put ?? []), ...c.add.filter((r) => had.has(r.key))] })
    },
  }), 'a content that is there already'],
  // says a large commit went through and keeps half of it
  'half of a large commit': [(inner) => ({ commit: (e, c) => inner.commit(e, c.add?.length === RECORD_LIMITS.commitRows - 1 ? { ...c, add: c.add.slice(0, 1000) } : c) }), 'what is too large is refused'],
  // changes the request it was given: forgets what it was to remove, or cuts a long list short
  'a removal dropped from the request it was given': [(inner) => ({ commit: (e, c) => { if (c.del?.length) c.del.length = 0; return inner.commit(e, c) } }), 'the commit breaks off'],
  'a long request cut short in place': [(inner) => ({ commit: (e, c) => { if (c.add?.length === RECORD_LIMITS.commitRows - 1) c.add.splice(1000); return inner.commit(e, c) } }), 'what is too large is refused'],
  // answers a point read with a row that was not asked for (scans are left as they are)
  'another row than the one that was read for': [(inner) => ({ get: async (k, v) => { const r = await inner.get(k, v); return r.ok && r.rows.length === 1 && r.rows[0].key.startsWith('try/') ? { ok: true, rows: [{ key: BYSTANDER.key, value: BYSTANDER.value }] } : r } }), 'a message is taken in one commit'],
  // changes the request of the very first commit in place
  'the first request changed in place': [(inner) => ({ commit: (e, c) => { if (c.kind === 'create' && c.put?.length) c.put[0].value = 'changed'; return inner.commit(e, c) } }), 'a message is taken in one commit'],
  // keeps another text of the head than it was given
  'a head text that is not the text given': [(inner) => ({ commit: (e, c) => inner.commit(e, c.kind === 'write' && c.put?.length ? { ...c, head: c.head + ' ' } : c) }), 'a message is taken in one commit'],
}

test('stores that are wrong on purpose are caught, each by the check that holds what it breaks', async () => {
  for (const [what, [over, by]] of Object.entries(WRONG)) {
    const caught = []
    for (const [name, check] of Object.entries(CHECKS)) {
      const e = await check(() => wrapped(new InMemoryRecordStore(), over)).then(() => null, (x) => x)
      if (e !== null) { assert.ok(e instanceof assert.AssertionError, `${what} / ${name}: a failed comparison, not an error thrown somewhere (${e?.message})`); caught.push(name) }
    }
    assert.ok(caught.some((name) => name.startsWith(by)), `${what}: caught by [${caught.map((n) => n.slice(0, 40)).join(' | ')}], and "${by}" must be among them`)
  }
})

test('a store that loses the last row of a commit large in bytes is caught by the check of the bytes', async () => {
  const large = (c) => (c.add ?? []).reduce((n, r) => n + r.value.length, 0) > 4 * 1024 * 1024
  const loses = (inner) => ({ commit: (e, c) => { recordCommitRequest(e, c); return inner.commit(e, large(c) ? { ...c, add: c.add.slice(0, -1) } : c) } })
  for (const check of Object.values(BYTES)) await assert.rejects(check(() => wrapped(new InMemoryRecordStore(), loses)), (e) => e instanceof assert.AssertionError && /the commit at the bound in bytes: row/.test(e.message))
})
