// What an act writes over a stock of many contacts: the rows of what it changes, and as many at 100 contacts as at 20.
//     (A document that names contacts, a probe or a star, is one of its kind for every 256 of them.)
//   - inside one relationship: only rows that name that relationship, beside the rows of the act itself, `commitSeq` and
//     `lastWhen`; none of the chains (`entryOrder.heads`, `register.labels`) and none of the facts of recognition;
//   - removing a contact: one row of another relationship, the successor in `entryOrder.heads`;
//   - only the start of the register on an earlier stock, and a removal from a stock whose tuples keep the candidates
//     they were opened with, write rows in proportion to the contacts.
// The bytes: measure-rows-per-act.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CUT, isList } from '../dist/rows-cut.js'
import { jcs } from '../dist/core.js'
import { ACROSS, INSIDE, again, contactOf, namedBy, namesOf, relOf, resting, rowsOfCommit, stockOf, summed } from './rows-per-act-fixture.mjs'

const T = { timeout: 300_000 }
const SIZES = [20, 100]
const LISTS = CUT.filter(isList).map((p) => p.tag)
const F = 'recognition.register.facts'
/** the rows of a commit, those deleted without a text */
const touched = (c) => { const r = rowsOfCommit(c); return [...r.put, ...r.del.map((path) => ({ path }))] }
const tagsOf = (commits) => summed(commits).tags

test('inside one relationship: every row written names it alone, or no relationship; none of a chain or of the facts of recognition; as many at every size', T, async (t) => {
  const counts = {}
  for (const n of SIZES) {
    const s = await stockOf(n), names = namesOf(s)
    assert.equal(names.size, n)
    for (const i of [0, n >> 1, n - 1]) {
      for (const [act, run] of Object.entries(INSIDE)) {
        const commits = await run(s, i), where = `${act}, ${i} of ${n}`
        assert.equal(commits.length, 1, where)
        let own = 0
        for (const row of touched(commits[0])) {
          const { tag } = row.path, about = namedBy(names, row)
          // (the marker of a map that was empty, or is)
          if (row.path.key.length === 0 && !['commitSeq', 'lastWhen'].includes(tag)) { assert.equal(row.text ?? '{}', '{}', `${where}: ${tag}`); continue }
          // (an effect that keeps no acknowledgement names the document received and nothing else)
          if (about.length === 0) assert.ok(['commitSeq', 'lastWhen', 'acts', 'effects'].includes(tag), `${where}: ${tag} names no relationship`)
          else { assert.deepEqual(about, [relOf(i)], `${where}: ${tag}`); own++ }
          assert.ok(!LISTS.includes(tag) && !tag.startsWith('recognition.'), `${where}: ${tag}`)
        }
        assert.ok(own > 0, where)
        // the request: the rows of the cut, the head, the attempt put and those settled, and nothing else
        const r = rowsOfCommit(commits[0]), { adds, settled } = commits[0].logical
        assert.deepEqual([adds, r.rows], [1, r.put.length + r.stale + 2 + settled], where)
        assert.deepEqual(tagsOf(commits), counts[act] ??= tagsOf(commits), `${where}: as at every other size and place`)
      }
    }
  }
  t.diagnostic(JSON.stringify(counts))
})

test('across relationships: what an encounter, a card, a removal, a union and a tick write is the same at every size', T, async (t) => {
  const counts = {}
  for (const n of SIZES) {
    const s = await stockOf(n), at = {}
    for (const act of ['show the card', 'show a connection code', 'encounter', 'remove the oldest contact', 'remove a contact in the middle', 'remove the newest contact', 'a tick that forgets 5 probes']) at[act] = tagsOf(await ACROSS[act](s, n))
    const { all, by } = await again(s)
    assert.deepEqual(Object.keys(by).sort(), ['receive a mapping that unites two relationships', 'receive a probe', 'receive the acknowledgement of a mapping'])
    at['the same person met again'] = tagsOf(all)
    for (const [act, commits] of Object.entries(by)) at[act] = tagsOf(commits)
    for (const [act, tags] of Object.entries(at)) assert.deepEqual(tags, counts[act] ??= tags, `${act}, ${n}`)
  }
  const lists = (act) => Object.fromEntries(Object.entries(counts[act]).filter(([tag]) => LISTS.includes(tag) || tag.startsWith(F)))
  assert.deepEqual(lists('show the card'), { 'register.labels': 1 })
  assert.deepEqual(lists('encounter'), { 'entryOrder.heads': 1, 'register.labels': 1, 'messages.ready': 1, [`${F}.tuples`]: 2 })
  assert.deepEqual(lists('remove the oldest contact'), { 'entryOrder.heads': 2, [`${F}.tuples`]: 1 })
  assert.deepEqual(lists('remove the newest contact'), { 'entryOrder.heads': 1, [`${F}.tuples`]: 1 })
  assert.deepEqual(lists('a tick that forgets 5 probes'), { [`${F}.tuples`]: 5 })
  t.diagnostic(JSON.stringify(counts))
})

test('a pair that comes to rest, is woken, has had its one sending and comes back: its own row in recognition.register.rest and no other, at 3 pairs at rest as at 9', T, async (t) => {
  const R = 'recognition.register.rest', seen = {}
  for (const others of [3, 9]) {
    for (const [name, { pair, lists, commits }] of Object.entries(await resting(await stockOf(20), others))) {
      const rows = commits.flatMap((c) => { const r = rowsOfCommit(c); return [...r.put.map((x) => ['put', x]), ...r.del.map((path) => ['del', { path }])] }).filter(([, r]) => r.path.tag === R).map(([op, r]) => [op, ...r.path.key.map((k) => k === pair), r.text ?? null])
      assert.deepEqual([lists, rows], seen[name] ??= [lists, rows], `${name}, ${others}`)
    }
  }
  t.diagnostic(JSON.stringify(seen))
  const entry = (lists) => jcs(Object.fromEntries(['dormant', 'lapsed', 'awake'].map((k) => [k, lists.includes(k)])))
  const put = (...lists) => [lists, [['put', true, entry(lists)]]]
  assert.deepEqual(seen, {
    'comes to rest': put('lapsed'), 'is woken': put('awake', 'lapsed'), 'its one sending is made': put('lapsed'), 'its document fails': [['lapsed'], []], 'is woken again': put('awake', 'lapsed'), 'its next sending is made': put('lapsed'), 'comes back': [[], [['del', true, null]]],
  })
})

test('removing a contact: the one row of another relationship is its successor in entryOrder.heads', T, async () => {
  const n = 20, s = await stockOf(n), names = namesOf(s)
  for (const [act, i, next] of [['remove the oldest contact', 0, 1], ['remove a contact in the middle', 10, 11], ['remove the newest contact', 19, null]]) {
    const commits = await ACROSS[act](s, n)
    const others = touched(commits[0]).filter((r) => namedBy(names, r).some((id) => id !== relOf(i)))
    // (its predecessor stands in the row too: what it names now)
    assert.deepEqual(others.map((r) => [r.path.tag, ...r.path.key]), next === null ? [] : [['entryOrder.heads', relOf(next)]], act)
    assert.equal(Object.hasOwn(commits[0].next.contacts, contactOf(i)), false)
  }
})

test('in proportion to the contacts: the start of the register on an earlier stock, and a removal from a stock with candidate lists, and exactly these rows', T, async () => {
  for (const n of SIZES) {
    const s = await stockOf(n), start = tagsOf(await ACROSS['the start of the register on an earlier stock'](s, n)), gone = tagsOf(await ACROSS['remove the oldest contact of an earlier stock'](s, n))
    assert.deepEqual([start[`${F}.tuples`], start['recognition.anchors']], [n, n])
    // its own row, and one for every tuple whose list named it: all that were opened after it
    assert.deepEqual([gone[`${F}.tuples`], gone['entryOrder.heads']], [n, 2])
    const rest = Object.entries(gone).filter(([tag]) => tag !== `${F}.tuples`).reduce((k, [, v]) => k + v, 0)
    assert.ok(rest <= 12, `${rest} other rows`)
  }
})
