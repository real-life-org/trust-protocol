// trust/unite.ts: two relationships of the holder as one, each grown or
// not (Trust 6.4, 6a.4, 2145, 2180, 2280). Pure states from the builder;
// the unions run in every order four tuples allow, under every rank, with
// either relationship staying, and what must hold after each is read from
// the state and judged by the library's own invariants.
//
// The chain append (trust/continuity.ts chainTuple) is one case of it; its
// behaviour is held by trust-continuity, trust-duties, invariants and
// encounter-after-chain, which run unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jcs } from '../dist/index.js'
import { stateBuilder } from '../dist/testing.js'
import {
  unite, chainTuple, stateViolations, transitionViolations, findContact, tupleByLabel, husksOf, liveRel, contactView, chainAliases, freezeDeep,
} from '../dist/internal.js'

const BOUND = 10n ** 18n - 1n
const T0 = 1_700_000_000_000
const NAMES = ['a', 'b', 'c', 'd']
const tup = (n) => ({ ownPairLabel: 'pair/' + n, counterpartAnchor: 'did:key:z' + n, counterpartKeyAgreement: 'z6LS' + n, rkid: 'z6LSown' + n })

/** Four relationships of one tuple each, opened in the order a, b, c, d;
 *  the contacts named in `entries` hold a position. */
function four (entries = []) {
  let b = stateBuilder({ at: T0 })
  for (const n of NAMES) {
    b = b.relationship('r-' + n, { contactId: 'c-' + n, tuples: [tup(n)], provenance: { kind: 'ceremony', at: T0 + NAMES.indexOf(n) } })
    if (entries.includes(n)) b = b.entry('c-' + n)
  }
  return b.build()
}

const live = (s) => Object.values(s.relationships).filter(liveRel)
const labelsOf = (r) => r.tuples.map((t) => t.ownPairLabel).sort()
const mark = (s, id) => contactView(s, id)?.joined

/** One union as a commit would write it: the duties it opens are in the state. */
function commit (s, into, from, head) {
  const before = freezeDeep(structuredClone(s))   // a union that writes into its input throws here
  const u = unite(before, into, from, head, BOUND)
  const state = { ...u.state, commitSeq: String(BigInt(u.state.commitSeq) + 1n), duties: { ...u.state.duties, ...Object.fromEntries(u.duties.map((d) => [d.id, d])) } }
  return { before, state, events: u.events }
}

/** Every permutation of `xs`. */
const perms = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])))

/** Every way to bring the live relationships of `s` together, one union at
 *  a time: which two, and which of them stays. `step` judges each union;
 *  `done` the end. The head is the higher of the two heads under `above`. */
function walk (s, above, step, done) {
  const rs = live(s)
  if (rs.length === 1) { done(s); return 1 }
  let n = 0
  for (const x of rs) {
    for (const y of rs) {
      if (x.id === y.id) continue                       // ordered: x stays, y is taken in
      const head = above(x.activeHead, y.activeHead) ? x.activeHead : y.activeHead
      const c = commit(s, x.id, y.id, head)
      step(c, x, y, head)
      n += walk(c.state, above, step, done)
    }
  }
  return n
}

test('unite: four tuples brought together in every order, under every rank, either relationship staying — one relationship of all four led by the highest, every id that was ever a contact or a relationship still leading to it, no record touched, the invariants kept at every union', () => {
  let runs = 0
  for (const entries of [[], NAMES, ['a', 'c'], ['b'], ['a', 'b', 'd']]) {
    const s0 = four(entries)
    assert.deepEqual(stateViolations(s0), [])
    // every rank where no contact or every contact is an entry; four ranks (each tuple the highest once) between
    const ranks = entries.length % 4 === 0 ? perms(NAMES) : NAMES.map((n, i) => [...NAMES.slice(i + 1), ...NAMES.slice(0, i + 1)])
    for (const rank of ranks) {
      const pos = (l) => rank.indexOf(l.slice('pair/'.length))
      const above = (x, y) => pos(x) > pos(y)
      const top = 'pair/' + rank[3]
      const ends = new Set()
      runs += walk(s0, above, ({ before, state, events }, x, y, head) => {
        const ctx = `entries ${entries} rank ${rank} ${y.id} into ${x.id}`
        const r = state.relationships[x.id]
        // the tuples of both, x's first and each in its order; the head leads and is the only one not deactivated
        assert.deepEqual(r.tuples.map((t) => t.ownPairLabel), [...x.tuples, ...y.tuples].map((t) => t.ownPairLabel), ctx)
        assert.equal(r.activeHead, head, ctx)
        assert.deepEqual(r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel), [head], ctx)
        // the one taken in is a husk of the one that stays
        assert.deepEqual([state.relationships[y.id].tuples.length, state.relationships[y.id].chainedInto], [0, x.id], ctx)
        // the invariants of a state and of a commit
        assert.deepEqual(stateViolations(state), [], ctx)
        assert.deepEqual(transitionViolations(before, state, { kind: 'resume' }), [], ctx)
        // every entry that stood behind either stands behind the one that stays, and its mark moved (ifJoined)
        for (const c of Object.values(before.contacts)) {
          if (!c.relIds.includes(x.id) && !c.relIds.includes(y.id)) continue
          const now = findContact(state, c.id)
          assert.ok(now, `${ctx}: ${c.id} still resolves`)
          assert.ok(now.relIds.includes(x.id) && !now.relIds.includes(y.id), `${ctx}: ${c.id} stands behind the united relationship`)
          assert.notEqual(mark(state, c.id), mark(before, c.id), `${ctx}: the joined mark of ${c.id} moved`)
        }
        // the entry that takes the verifications is the one the event names, and the head names it by its id, no alias
        assert.deepEqual(events.map((e) => [e.type, e.from, e.into]), [['contact.chained', y.id, x.id]], ctx)
        assert.ok(Object.hasOwn(state.contacts, events[0].contactId), ctx)
        assert.equal(r.tuples.find((t) => t.ownPairLabel === head).entryId, events[0].contactId, ctx)
        // a union is no encounter
        assert.equal(state.encounter, before.encounter, ctx)
      }, (s) => {
        const [r] = live(s)
        assert.deepEqual(labelsOf(r), NAMES.map((n) => 'pair/' + n))
        assert.equal(r.activeHead, top, `rank ${rank}: the highest leads, whatever the order`)
        // every id ever held leads here
        for (const n of NAMES) {
          assert.equal(tupleByLabel(s, 'pair/' + n).rel.id, r.id)
          assert.ok(['r-' + n].every((id) => id === r.id || husksOf(s, r.id).includes(id)), `r-${n} is the relationship or one of its husks`)
          const c = findContact(s, 'c-' + n)
          assert.ok(c, `c-${n} resolves`)
          assert.deepEqual(c.relIds, [r.id])
        }
        const shown = Object.values(s.contacts).flatMap((c) => contactView(s, c.id).relationships)
        for (const v of shown) assert.deepEqual(v.chainedFrom, NAMES.map((n) => 'r-' + n).filter((id) => id !== r.id), 'the view names every relationship taken in, those taken in before included')
        assert.deepEqual(chainAliases(s, r.id), NAMES.map((n) => 'c-' + n).filter((id) => id !== r.contactId))
        // who is an entry of its own at the end depends on the positions alone
        ends.add(jcs(Object.keys(s.contacts).length))
      })
      assert.equal(ends.size, 1, `entries ${entries} rank ${rank}: the number of contacts does not depend on the order`)
    }
  }
  assert.equal(runs, (2 * 24 + 3 * 4) * (12 * 6 * 2), 'every order ran')
})

test('unite: chainTuple hands on what unite returns for the chain staying and the fresh tuple leading (its own checks and the candidate substitution aside)', () => {
  for (const entries of [[], ['a'], ['b'], ['a', 'b']]) {
    const s0 = four(entries)
    const c = chainTuple(s0, 'pair/b', 'pair/a', BOUND)
    const u = unite(s0, 'r-a', 'r-b', 'pair/b', BOUND)
    assert.equal(jcs(c.state), jcs(u.state))
    assert.equal(jcs([c.events, c.duties, c.renames]), jcs([u.events, u.duties, u.renames]))
  }
})

test('unite: the united relationship stands where the relationship of its head stood (2180), whichever of the two stays', () => {
  const s0 = four()
  const heads = (into, from, head) => unite(s0, into, from, head, BOUND).state.entryOrder.heads
  assert.deepEqual(s0.entryOrder.heads, ['r-a', 'r-b', 'r-c', 'r-d'])
  assert.deepEqual(heads('r-a', 'r-c', 'pair/c'), ['r-b', 'r-a', 'r-d'], 'the one taken in leads: its place')
  assert.deepEqual(heads('r-a', 'r-c', 'pair/a'), ['r-a', 'r-b', 'r-d'], 'the one that stays leads: its own place')
  assert.deepEqual(heads('r-c', 'r-a', 'pair/a'), ['r-c', 'r-b', 'r-d'])
  assert.deepEqual(heads('r-c', 'r-a', 'pair/c'), ['r-b', 'r-c', 'r-d'])
})

test('unite: what the relationship holds follows the leading side where it is the newer (the counterpart\'s anchor head, the group-star pairs), the one that stays otherwise (2280, 5770)', () => {
  const s0 = stateBuilder({ at: T0 })
    .relationship('r-a', { contactId: 'c-a', tuples: [tup('a')], heldCounterpartHead: 'did:key:zHa', memory: { introducedName: 'Stays', groupMembers: { G1: { member: 'a', memberOp: '1' }, G0: { member: 'a0', memberOp: '1' } } } })
    .relationship('r-b', { contactId: 'c-b', tuples: [tup('b')], heldCounterpartHead: 'did:key:zHb', memory: { introducedName: 'Taken', vouchedBy: 'M', groupMembers: { G1: { member: 'b', memberOp: '2' }, G2: { member: 'b2', memberOp: '1' } } } })
    .build()
  const of = (head) => unite(s0, 'r-a', 'r-b', head, BOUND).state.relationships['r-a']
  const b = of('pair/b'), a = of('pair/a')
  assert.deepEqual([b.heldCounterpartHead, a.heldCounterpartHead], ['did:key:zHb', 'did:key:zHa'])
  assert.deepEqual([b.memory.introducedName, a.memory.introducedName, b.memory.vouchedBy, a.memory.vouchedBy], ['Stays', 'Stays', 'M', 'M'])
  assert.deepEqual(b.memory.groupMembers, { G0: { member: 'a0', memberOp: '1' }, G1: { member: 'b', memberOp: '2' }, G2: { member: 'b2', memberOp: '1' } })
  assert.deepEqual(a.memory.groupMembers, { G0: { member: 'a0', memberOp: '1' }, G1: { member: 'a', memberOp: '1' }, G2: { member: 'b2', memberOp: '1' } })
})

test('unite: a grown relationship behind two entries, taken in — both entries stand behind the one that stays, and each tuple but the head keeps its entry (2145)', () => {
  const s0 = four(NAMES)
  const ab = commit(s0, 'r-a', 'r-b', 'pair/b').state          // behind c-a and c-b
  const s = commit(ab, 'r-c', 'r-a', 'pair/c').state           // taken into r-c, whose head leads
  for (const id of ['c-a', 'c-b', 'c-c']) assert.deepEqual(s.contacts[id].relIds, ['r-c'], id)
  assert.deepEqual(s.relationships['r-c'].tuples.map((t) => [t.ownPairLabel, t.entryId, t.deactivated]),
    [['pair/c', 'c-c', false], ['pair/a', 'c-a', true], ['pair/b', 'c-b', true]])
  assert.deepEqual(stateViolations(s), [])
})

test('unite: a grown relationship without an entry of its own, taken into one with an entry — its contact folds in, and every tuple that named it names the survivor (2160)', () => {
  const ab = commit(four(['c']), 'r-a', 'r-b', 'pair/b').state    // c-b folded into c-a, neither an entry
  assert.deepEqual(ab.relationships['r-a'].tuples.map((t) => t.entryId), ['c-a', 'c-a'])
  for (const head of ['pair/c', 'pair/b']) {
    const s = commit(ab, 'r-c', 'r-a', head).state
    assert.deepEqual(Object.keys(s.contacts).sort(), ['c-c', 'c-d'], head)
    assert.deepEqual(s.contacts['c-c'].aliases.sort(), ['c-a', 'c-b'], head)
    assert.deepEqual(s.relationships['r-c'].tuples.map((t) => [t.ownPairLabel, t.entryId]), [['pair/c', 'c-c'], ['pair/a', 'c-c'], ['pair/b', 'c-c']], head)
    assert.deepEqual(stateViolations(s), [], head)
  }
})

test('unite: two grown relationships that both carry something, the one that stays leading — the block, the wait of a running rotation, the re-issue owed and the first verification are those of the two together (6030, 6596, 2146)', () => {
  const H = 'did:key:zAwaited'
  let s = commit(commit(four(['a', 'c']), 'r-a', 'r-b', 'pair/b').state, 'r-c', 'r-d', 'pair/d').state
  s = structuredClone(s)
  s.relationships['r-a'].firstVerified = '7'; s.relationships['r-c'].firstVerified = '3'
  s.messages.blocked = ['r-c']
  s.contacts['c-a'].settings.anchorMapping = 'on'; s.contacts['c-c'].settings.anchorMapping = 'on'
  s.rotations = { 2: { id: '2', from: '1', to: '2', step: 'log', startedAt: T0, entry: {}, overHead: { genesis: 'uG', empty: true }, awaitHead: { 'r-a': H, 'r-c': null } } }
  s.duties['reissue:r-a'] = { kind: 'reissue-mapping', v: 1, id: 'reissue:r-a', dueAt: T0 + 5000, contactId: 'c-a', relId: 'r-a', awaitHead: H }
  s.duties['reissue:r-c'] = { kind: 'reissue-mapping', v: 1, id: 'reissue:r-c', contactId: 'c-c', relId: 'r-c', awaitHead: null }
  s.duties['continuity:probe:pair/d'] = { kind: 'continuity', v: 1, id: 'continuity:probe:pair/d', relId: 'r-c', tuple: 'pair/d', step: 'probe' }
  const before = structuredClone(s)
  const c = commit(s, 'r-a', 'r-c', 'pair/b')
  const r = c.state.relationships['r-a']
  assert.deepEqual([r.activeHead, r.firstVerified, c.state.entryOrder.heads], ['pair/b', '3', ['r-a']])
  assert.deepEqual(c.state.messages.blocked, ['r-a', 'r-c'], 'the one that stays is blocked where the one taken in was')
  assert.deepEqual(c.state.rotations['2'].awaitHead, { 'r-a': null }, 'due at once where either was')
  const owed = Object.values(c.state.duties).filter((d) => d.kind === 'reissue-mapping')
  assert.deepEqual(owed.map((d) => [d.relId, d.contactId, d.awaitHead, d.dueAt]), [['r-a', 'c-a', null, undefined]], 'one re-issue, under the entry of the leading tuple, at once')
  assert.equal(c.state.duties['continuity:probe:pair/d'].relId, 'r-a')
  assert.deepEqual(transitionViolations(before, c.state, { kind: 'resume' }).filter((v) => v.invariant !== 'owed'), [])
  assert.equal(c.events[0].contactId, 'c-a')
})

test('positions (2180): several unions in one commit — the place that stays is that of the relationship whose head leads the result, through every one of them', () => {
  const s0 = four()                                              // heads r-a, r-b, r-c, r-d
  const one = (s, into, from, head) => unite(s, into, from, head, BOUND).state
  const bump = (s) => ({ ...s, commitSeq: '1' })
  const positions = (after) => transitionViolations(s0, bump(after), { kind: 'resume' }).filter((v) => v.invariant === 'positions')
  // d into c, then c into a, d leading both times: a stands where d stood
  const s2 = one(one(s0, 'r-c', 'r-d', 'pair/d'), 'r-a', 'r-c', 'pair/d')
  assert.deepEqual(s2.entryOrder.heads, ['r-b', 'r-a'])
  assert.deepEqual(positions(s2), [])
  // the same with a leading at the end: its own place
  const s3 = one(one(s0, 'r-c', 'r-d', 'pair/d'), 'r-a', 'r-c', 'pair/a')
  assert.deepEqual(s3.entryOrder.heads, ['r-a', 'r-b'])
  assert.deepEqual(positions(s3), [])
  // and a wrong place is seen
  assert.equal(positions({ ...s2, entryOrder: { ...s2.entryOrder, heads: ['r-a', 'r-b'] } }).length, 1)
  assert.equal(positions({ ...s3, entryOrder: { ...s3.entryOrder, heads: ['r-b', 'r-a'] } }).length, 1)
})

test('messages (6030): a block inherited through two unions of one receive — the relationship that stays, and the one between, are blocked because one taken in was; a block no relationship taken in held is still seen', () => {
  const blockedC = { ...four(), messages: { ...four().messages, blocked: ['r-c'] } }
  const one = (s, into, from, head) => unite(s, into, from, head, BOUND).state
  const both = (s) => ({ ...one(one(s, 'r-b', 'r-c', 'pair/c'), 'r-a', 'r-b', 'pair/c'), commitSeq: '1' })
  const messages = (before, after) => transitionViolations(before, after, { kind: 'receive', disposition: 'unique' }).filter((v) => v.invariant === 'messages')
  const after = both(blockedC)
  assert.deepEqual(after.messages.blocked, ['r-a', 'r-b', 'r-c'])
  assert.deepEqual(messages(blockedC, after), [])
  // nothing taken in was blocked: a block on the one that stays, or on the one between, is no inheritance
  const clean = both(four())
  assert.deepEqual(clean.messages.blocked, [])
  for (const id of ['r-a', 'r-b']) {
    assert.deepEqual(messages(four(), { ...clean, messages: { ...clean.messages, blocked: [id] } }).map((v) => v.detail), [`the block of ${id} set by receive`])
  }
  // only along the way the blocked one went: a takes b, then c — b never took c in, and its block is none it inherited
  const apart = { ...one(one(blockedC, 'r-a', 'r-b', 'pair/b'), 'r-a', 'r-c', 'pair/c'), commitSeq: '1' }
  assert.deepEqual(apart.messages.blocked, ['r-a', 'r-c'])
  assert.deepEqual(messages(blockedC, apart), [])
  assert.deepEqual(messages(blockedC, { ...apart, messages: { ...apart.messages, blocked: ['r-a', 'r-b', 'r-c'] } }).map((v) => v.detail), ['the block of r-b set by receive'])
  // nor does the block of a relationship that went elsewhere justify one: d was blocked, and is not part of this
  const blockedD = { ...four(), messages: { ...four().messages, blocked: ['r-d'] } }
  const other = both(blockedD)
  assert.deepEqual(other.messages.blocked, ['r-d'])
  assert.deepEqual(messages(blockedD, { ...other, messages: { ...other.messages, blocked: ['r-a', 'r-d'] } }).map((v) => v.detail), ['the block of r-a set by receive'])
})

test('husksOf: every relationship taken in, those taken in before included, each once; a state that chains in a circle ends the reading', () => {
  const s0 = four()
  const s1 = commit(commit(s0, 'r-a', 'r-b', 'pair/b').state, 'r-c', 'r-a', 'pair/c').state
  assert.deepEqual([husksOf(s1, 'r-c').sort(), husksOf(s1, 'r-a'), husksOf(s1, 'r-d')], [['r-a', 'r-b'], ['r-b'], []])
  const bent = structuredClone(s1)
  bent.relationships['r-a'].chainedInto = 'r-b'; bent.relationships['r-b'].chainedInto = 'r-a'
  assert.deepEqual([husksOf(bent, 'r-a'), husksOf(bent, 'r-b'), husksOf(bent, 'r-c')], [['r-b'], ['r-a'], []])
  assert.deepEqual([chainAliases(s1, 'r-c'), chainAliases(bent, 'r-a')], [['c-a', 'c-b'], ['c-b']], 'the aliases read the same husks')
  bent.relationships['r-d'].chainedInto = 'r-d'
  assert.deepEqual(husksOf(bent, 'r-d'), [])
})

test('unite: a call that names no two live relationships, or a head of neither, throws and writes nothing', () => {
  const s0 = four()
  const s1 = commit(s0, 'r-a', 'r-b', 'pair/b').state
  assert.throws(() => unite(s0, 'r-a', 'r-a', 'pair/a', BOUND), /not two live relationships/)
  assert.throws(() => unite(s0, 'r-a', 'r-none', 'pair/a', BOUND), /not two live relationships/)
  assert.throws(() => unite(s1, 'r-c', 'r-b', 'pair/c', BOUND), /not two live relationships/, 'a husk')
  assert.throws(() => unite(s0, 'r-a', 'r-b', 'pair/c', BOUND), /active head of neither/)
  assert.throws(() => unite(s1, 'r-a', 'r-c', 'pair/a', BOUND), /active head of neither/, 'a deactivated tuple of one of them')
})
