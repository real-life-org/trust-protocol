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
  unite, lead, chainTuple, standingRequest, newestHeads, stateViolations, transitionViolations, findContact, tupleByLabel, husksOf, liveRel, contactView, chainAliases, freezeDeep,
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

// ── lead: another tuple of one relationship leads it ───────────────────

/** A head move as a commit would write it. */
function move (s, relId, head) {
  const before = freezeDeep(structuredClone(s))
  const u = lead(before, relId, head)
  const state = u.state === before ? before : { ...u.state, commitSeq: String(BigInt(u.state.commitSeq) + 1n), duties: { ...u.state.duties, ...Object.fromEntries(u.duties.map((d) => [d.id, d])) } }
  return { before, state, out: u }
}

/** What a tuple holds of its own (6250): everything but whether it leads and its open assemblies. */
const ownOf = (t) => jcs({ ...t, deactivated: null, starIn: { ...t.starIn, assembly: null }, groupStarIn: { ...t.groupStarIn, assembly: null }, probeIn: { ...t.probeIn, assembly: null } })

test('lead: after every union of four tuples, in every order, each tuple of the united relationship is made to lead in turn — it alone is not deactivated, the relationship keeps its id, its place, its husks and the order of its tuples, no tuple loses what it holds, the entry the leading tuple names takes the verifications, and the invariants hold at every move', () => {
  let moves = 0, entryMoved = 0, back = 0
  for (const entries of [[], NAMES, ['a', 'c'], ['b']]) {
    const rank = NAMES
    const pos = (l) => rank.indexOf(l.slice('pair/'.length))
    walk(four(entries), (x, y) => pos(x) > pos(y), ({ state }, x) => {
      let s = state
      const labels = s.relationships[x.id].tuples.map((t) => t.ownPairLabel)
      // every tuple in turn, and the first once more at the end: a tuple that led before leads again
      for (const head of [...labels, labels[0]]) {
        const ctx = `entries ${entries} ${x.id} ${labels} → ${head}`
        const was = s.relationships[x.id]
        const m = move(s, x.id, head)
        const r = m.state.relationships[x.id]
        if (was.activeHead === head) { assert.equal(m.out.state, m.before, `${ctx}: a head that leads already changes nothing`); assert.deepEqual(m.out.duties, []); continue }
        moves++
        if (was.tuples.find((t) => t.ownPairLabel === head).deactivated && labels.indexOf(head) < labels.indexOf(was.activeHead)) back++
        assert.equal(r.activeHead, head, ctx)
        assert.deepEqual(r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel), [head], ctx)
        assert.deepEqual(r.tuples.map((t) => t.ownPairLabel), labels, `${ctx}: the order of the tuples`)
        assert.deepEqual(r.tuples.map(ownOf), was.tuples.map(ownOf), `${ctx}: what each tuple holds`)
        for (const k of ['id', 'contactId', 'chainedInto', 'earliestAnchor', 'heldCounterpartHead', 'firstVerified']) assert.equal(r[k], was[k], `${ctx}: ${k}`)
        for (const k of ['links', 'bindings', 'memory', 'provenance']) assert.equal(jcs(r[k]), jcs(was[k]), `${ctx}: ${k}`)
        assert.deepEqual(m.state.entryOrder, m.before.entryOrder, `${ctx}: its place (2180)`)
        assert.deepEqual(husksOf(m.state, x.id), husksOf(m.before, x.id), ctx)
        assert.deepEqual(Object.keys(m.state.relationships), Object.keys(m.before.relationships), ctx)
        assert.deepEqual([m.out.events, m.out.renames], [[], []], `${ctx}: it announces nothing`)
        // outbox, encounter records and every other relationship are the objects they were
        for (const k of ['outbox', 'encounter', 'effects', 'addresses', 'register', 'messages', 'rotations', 'contacts']) assert.equal(m.state[k], m.before[k], `${ctx}: ${k}`)
        for (const id of Object.keys(m.before.relationships)) if (id !== x.id) assert.equal(m.state.relationships[id], m.before.relationships[id], `${ctx}: ${id}`)
        // the entry the leading tuple names takes the verifications; every class duty owed on the relationship is owed under it
        const entry = findContact(m.state, r.tuples.find((t) => t.ownPairLabel === head).entryId)
        if (entry.id !== findContact(m.before, was.tuples.find((t) => t.ownPairLabel === was.activeHead).entryId).id) entryMoved++
        for (const d of Object.values(m.state.duties)) if (d.relId === x.id && d.contactId !== undefined && d.kind !== 'merge') assert.equal(d.contactId, entry.id, `${ctx}: duty ${d.id}`)
        assert.deepEqual(stateViolations(m.state), [], ctx)
        assert.deepEqual(transitionViolations(m.before, m.state, { kind: 'receive' }), [], ctx)
        s = m.state
      }
    }, () => {})
  }
  assert.ok(moves > 1000 && entryMoved > 0 && back > 0, `moves ${moves}, with another entry taking the verifications ${entryMoved}, back to a tuple that led before ${back}`)
})

test('lead: the tuple that led loses its open assemblies, each the lower bound from then on, and nothing else (5360, 5366); the tuple that leads keeps the sequences and bounds it had', () => {
  const s0 = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state
  const asm = { salt: '7', threadId: 't', chunks: {}, last: null }
  const withTuples = (s, f) => ({ ...s, relationships: { ...s.relationships, 'r-a': { ...s.relationships['r-a'], tuples: s.relationships['r-a'].tuples.map(f) } } })
  const s1 = withTuples(s0, (t) => (t.ownPairLabel === 'pair/b'
    ? { ...t, starIn: { ...t.starIn, hwm: '5', assembly: asm }, groupStarIn: { ...t.groupStarIn, assembly: asm }, probeIn: { ...t.probeIn, hwm: '2', assembly: asm } }
    : { ...t, starIn: { ...t.starIn, hwm: '3', lowerBound: '4' } }))
  const r = move(s1, 'r-a', 'pair/a').state.relationships['r-a']
  const [a, b] = r.tuples
  assert.deepEqual([b.deactivated, b.starIn.assembly, b.groupStarIn.assembly, b.probeIn.assembly, b.starIn.hwm, b.probeIn.hwm], [true, null, null, null, '5', '2'])
  // what the open assemblies were collecting is the lower bound now (5366): a later chunk of it completes nothing when the tuple leads again
  assert.deepEqual([b.starIn.lowerBound, b.groupStarIn.lowerBound, b.probeIn.lowerBound], ['7', '7', '7'])
  assert.deepEqual([a.deactivated, a.starIn.hwm, a.starIn.lowerBound], [false, '3', '4'])
})

test('lead: the anchor mapping is owed on the head where its class is on and nothing went out on it, or what went out there was issued under another community anchor than on the tuple that led (6980, 6985); where the same anchor stands on both, nothing is owed', () => {
  const base = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state
  const issued = (s, under) => ({ ...s, duties: {}, relationships: { ...s.relationships, 'r-a': { ...s.relationships['r-a'], tuples: s.relationships['r-a'].tuples.map((t) => ({ ...t, mappingOut: under[t.ownPairLabel] === null ? t.mappingOut : { rev: '1', body: { n: 1 }, underAnchor: under[t.ownPairLabel] } })) } } })
  const owes = (s) => move(s, 'r-a', 'pair/a').out.duties.filter((d) => d.kind === 'class-on' && d.cls === 'anchorMapping').length
  const on = (s) => ({ ...s, contacts: Object.fromEntries(Object.entries(s.contacts).map(([id, c]) => [id, { ...c, status: 'admitted', settings: { ...c.settings, anchorMapping: 'on' } }])) })
  const counts = [{ 'pair/a': null, 'pair/b': 'did:x:1' }, { 'pair/a': 'did:x:1', 'pair/b': 'did:x:2' }, { 'pair/a': 'did:x:1', 'pair/b': 'did:x:1' }].map((u) => owes(on(issued(base, u))))
  assert.deepEqual(counts, [1, 1, 0], 'nothing out: owed; another anchor: owed; the same anchor on both: nothing')
})

test('lead: behind two entries, a class duty owed on the relationship is owed under the entry of the tuple that leads now, each time the head moves (2146)', () => {
  const s0 = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state
  const on = { ...s0, duties: {}, contacts: Object.fromEntries(Object.entries(s0.contacts).map(([id, c]) => [id, ['c-a', 'c-b'].includes(id) ? { ...c, status: 'admitted', settings: { ...c.settings, anchorMapping: 'on' } } : c])) }
  const owed = (s) => Object.values(s.duties).filter((d) => d.kind === 'class-on' && d.cls === 'anchorMapping' && d.relId === 'r-a').map((d) => d.contactId)
  const s1 = move(on, 'r-a', 'pair/a').state
  assert.deepEqual(owed(s1), ['c-a'])
  const s2 = move(s1, 'r-a', 'pair/b').state
  assert.deepEqual(owed(s2), ['c-b'], 'the same duty, under the other entry')
  assert.deepEqual(stateViolations(s2), [])
})

test('lead: a head that moves verifies nothing — two entries behind the relationship with different anchor heads keep them, and no merge is owed', () => {
  const s0 = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state
  const s1 = { ...s0, duties: {}, contacts: { ...s0.contacts, 'c-a': { ...s0.contacts['c-a'], status: 'admitted', anchorHead: 'did:h:1' }, 'c-b': { ...s0.contacts['c-b'], status: 'admitted', anchorHead: 'did:h:2' } },
    relationships: { ...s0.relationships, 'r-a': { ...s0.relationships['r-a'], heldCounterpartHead: 'did:h:2', links: [] } } }
  assert.deepEqual(stateViolations(s1), [], 'before')
  let s = s1
  for (const head of ['pair/a', 'pair/b']) {
    const m = move(s, 'r-a', head)
    // each entry keeps the anchor head verified for it: compared with the state before, not with a value written here
    for (const id of ['c-a', 'c-b']) assert.equal(m.state.contacts[id].anchorHead, m.before.contacts[id].anchorHead, `${head}: ${id}`)
    assert.deepEqual([m.state.contacts['c-a'].anchorHead, m.state.contacts['c-b'].anchorHead], ['did:h:1', 'did:h:2'], head)
    assert.deepEqual(Object.values(m.state.duties).filter((d) => d.kind === 'merge'), [], head)
    assert.deepEqual(stateViolations(m.state), [], `${head}: the state checker takes it`)
    assert.deepEqual(transitionViolations(m.before, m.state, { kind: 'receive' }), [], head)
    s = m.state
  }
  // the checker still refuses a relationship's head that no entry behind it answers with any head
  const lost = { ...s, contacts: { ...s.contacts, 'c-a': { ...s.contacts['c-a'], anchorHead: null }, 'c-b': { ...s.contacts['c-b'], anchorHead: null } } }
  assert.deepEqual(stateViolations(lost).map((x) => x.invariant), ['head'])
})

test('the head invariant (6560) with two entries behind one relationship: only the relationship that carries the head is set aside — an entry that lost a head its own relationship holds is refused, also where the other entry holds that head through a relationship of its own', () => {
  const heads = (s) => stateViolations(s).filter((x) => x.invariant === 'head').map((x) => x.detail.split(':')[0])
  const s0 = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state           // r-a behind c-a and c-b, pair/b leading: it feeds c-b
  const own = (s, relId, contactId, held) => ({ ...s, relationships: { ...s.relationships, [relId]: { ...s.relationships[relId], heldCounterpartHead: held, tuples: s.relationships[relId].tuples.map((t) => ({ ...t, entryId: contactId })) } } })
  const withContacts = (s, heads) => ({ ...s, contacts: { 'c-a': { ...s.contacts['c-a'], relIds: ['r-a', 'r-c'], anchorHead: heads.a }, 'c-b': { ...s.contacts['c-b'], relIds: ['r-a', 'r-d'], anchorHead: heads.b } } })
  // the shared relationship holds no head; each entry holds H through a relationship of its own
  const base = own(own(s0, 'r-c', 'c-a', 'did:h:H'), 'r-d', 'c-b', 'did:h:H')
  assert.deepEqual(heads(withContacts(base, { a: 'did:h:H', b: 'did:h:H' })), [])
  assert.deepEqual(heads(withContacts(base, { a: 'did:h:H', b: null })), ['c-b'], 'c-b lost H: that c-a holds it through r-c excuses nothing')
  assert.deepEqual(heads(withContacts(base, { a: 'did:h:H', b: 'did:h:other' })), ['c-b'])
  // the shared relationship holds a head verified for c-a; c-b still owes the head of its own relationship
  const shared = { ...base, relationships: { ...base.relationships, 'r-a': { ...base.relationships['r-a'], heldCounterpartHead: 'did:h:1' } } }
  assert.deepEqual(heads(withContacts(shared, { a: 'did:h:1', b: 'did:h:H' })), [])
  assert.deepEqual(heads(withContacts(shared, { a: 'did:h:1', b: null })), ['c-b'], 'the head of r-d is still asked of c-b')
  // the other entry holds a verified successor of the shared relationship's head (H1 → H2 on a relationship of its own):
  // the shared relationship is set aside all the same, and beside it the loss of a head is still seen
  const linked = (s) => ({ ...s, relationships: { ...s.relationships, 'r-c': { ...s.relationships['r-c'], heldCounterpartHead: 'did:h:2', links: [{ prev: 'did:h:1', next: 'did:h:2' }] } } })
  const succ = linked(own(shared, 'r-d', 'c-b', null))
  assert.deepEqual(heads(withContacts(succ, { a: 'did:h:2', b: null })), [], 'c-a holds H2, which follows H1: H1 is not asked of c-b')
  assert.deepEqual(heads(withContacts(succ, { a: 'did:h:2', b: 'did:h:old' })), [], 'and c-b keeps what was verified for it')
  assert.deepEqual(heads(withContacts(linked(shared), { a: 'did:h:2', b: null })), ['c-b'], 'the head of r-d is still asked of c-b')
  // beside a relationship set aside, the entry's own relationship holds H2 and proves H0 → H2: the entry holds H2, or a
  // head that relationship knows nothing of, never the head H2 follows, and never none
  const ownLinked = { ...succ, relationships: { ...succ.relationships, 'r-d': { ...succ.relationships['r-d'], heldCounterpartHead: 'did:h:2', links: [{ prev: 'did:h:0', next: 'did:h:2' }] } } }
  assert.deepEqual(heads(withContacts(ownLinked, { a: 'did:h:2', b: 'did:h:2' })), [])
  assert.deepEqual(heads(withContacts(ownLinked, { a: 'did:h:2', b: 'did:h:0' })), ['c-b'], 'H0 is superseded on the entry\'s own relationship')
  assert.deepEqual(heads(withContacts(ownLinked, { a: 'did:h:2', b: null })), ['c-b'])
  assert.deepEqual(heads(withContacts(ownLinked, { a: 'did:h:2', b: 'did:h:old' })), [], 'a head verified for it elsewhere, which its own relationship does not know')
  // also without the link H1 → H2: for which entry H1 was verified the state does not say
  assert.deepEqual(heads(withContacts({ ...succ, relationships: { ...succ.relationships, 'r-c': { ...succ.relationships['r-c'], links: [] } } }, { a: 'did:h:2', b: null })), [])
  // and where no other entry holds a head, the shared relationship is read as before
  assert.deepEqual(heads(withContacts(shared, { a: null, b: 'did:h:x' })), ['c-b'], 'no other entry holds a head: neither the head of r-a nor that of r-d')
  assert.deepEqual(heads(withContacts(shared, { a: null, b: 'did:h:1' })), [])
  // the other entry holds a head of its own that neither follows nor precedes the shared one: still set aside
  assert.deepEqual(heads(withContacts(shared, { a: 'did:h:H', b: 'did:h:H' })), [])
  assert.deepEqual(heads(withContacts(shared, { a: 'did:h:H', b: null })), ['c-b'], 'and the head of r-d is still asked of c-b')
})

test('the head invariant (6560) through a union and a head move: an entry that holds H3 keeps it when two relationships of its own unite under the tuple that holds H2 (the united one holds H2 and the links to H3) and the shared relationship then moves its head to it; H1, behind the head held and the newest known, is refused', () => {
  const heads = (s) => stateViolations(s).filter((x) => x.invariant === 'head').map((x) => x.detail.split(':')[0])
  const R = commit(four(NAMES), 'r-a', 'r-b', 'pair/a').state            // R = r-a behind c-a and c-b, pair/a leading: it feeds c-a
  const rel = (s, id, held, links, entryId) => ({ ...s, relationships: { ...s.relationships, [id]: { ...s.relationships[id], heldCounterpartHead: held, links, ...(entryId ? { tuples: s.relationships[id].tuples.map((t) => ({ ...t, entryId })) } : {}) } } })
  let s = rel(rel(rel(R, 'r-a', 'did:h:1', []), 'r-c', 'did:h:2', [{ prev: 'did:h:1', next: 'did:h:2' }], 'c-b'), 'r-d', 'did:h:3', [{ prev: 'did:h:2', next: 'did:h:3' }], 'c-b')
  s = { ...s, duties: {}, contacts: { 'c-a': { ...s.contacts['c-a'], anchorHead: 'did:h:1' }, 'c-b': { ...s.contacts['c-b'], relIds: ['r-a', 'r-c', 'r-d'], anchorHead: 'did:h:3' } },
    relationships: { ...s.relationships, 'r-c': { ...s.relationships['r-c'], contactId: 'c-b' }, 'r-d': { ...s.relationships['r-d'], contactId: 'c-b' } } }
  assert.deepEqual(heads(s), [], 'before')
  const u = unite(s, 'r-c', 'r-d', 'pair/c', BOUND).state
  assert.deepEqual([u.relationships['r-c'].heldCounterpartHead, u.relationships['r-c'].links.length, u.contacts['c-b'].anchorHead], ['did:h:2', 2, 'did:h:3'], 'the united relationship holds H2 and both links; c-b keeps H3')
  assert.deepEqual(heads(u), [], 'united')
  const m = lead(u, 'r-a', 'pair/b').state
  assert.deepEqual([m.contacts['c-a'].anchorHead, m.contacts['c-b'].anchorHead], ['did:h:1', 'did:h:3'])
  assert.deepEqual(heads(m), [], 'after the head moved to the tuple of c-b')
  // H2, the head the united relationship holds, is taken as it is without anything set aside; H1 is behind both
  assert.deepEqual(heads({ ...m, contacts: { ...m.contacts, 'c-b': { ...m.contacts['c-b'], anchorHead: 'did:h:2' } } }), [])
  assert.deepEqual(heads({ ...m, contacts: { ...m.contacts, 'c-b': { ...m.contacts['c-b'], anchorHead: 'did:h:1' } } }), ['c-b'], 'H1 is superseded along the links')
  assert.deepEqual(heads({ ...m, contacts: { ...m.contacts, 'c-b': { ...m.contacts['c-b'], anchorHead: null } } }), ['c-b'])
})

test('the head invariant (6560) over generated runs: four relationships with heads and links drawn from one chain of anchors, behind four to two entries, then unions and head moves in a drawn order — the state checker takes every state on the way, and a head move changes no entry\'s anchor head', () => {
  const heads = (s) => stateViolations(s).filter((x) => x.invariant === 'head').map((x) => x.detail)
  const H = [0, 1, 2, 3].map((i) => 'did:h:' + i)
  const picture = (s) => jcs({ rels: live(s).map((r) => [r.id, r.activeHead, r.heldCounterpartHead, r.links.map((l) => l.prev.slice(-1) + '>' + l.next.slice(-1)).join(' '), r.tuples.map((t) => t.ownPairLabel + '@' + t.entryId).join(' ')]), contacts: Object.values(s.contacts).map((c) => [c.id, c.anchorHead, c.relIds.join(' ')]) })
  let runs = 0, unions = 0, moves = 0, shared = 0, two = 0
  for (let seed = 1; seed <= 1500; seed++) {
    let x = seed * 2654435761 >>> 0
    const rnd = (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n) }
    let s = four(NAMES)
    for (const n of NAMES) {
      // a relationship holds a head of the chain or none, and the links up to it from a drawn start
      const top = rnd(5) - 1, from = top < 0 ? 0 : rnd(top + 1)
      const links = []
      for (let i = from; i < top; i++) links.push({ prev: H[i], next: H[i + 1] })
      const held = top < 0 ? null : H[top]
      s = { ...s, relationships: { ...s.relationships, ['r-' + n]: { ...s.relationships['r-' + n], heldCounterpartHead: held, links } }, contacts: { ...s.contacts, ['c-' + n]: { ...s.contacts['c-' + n], anchorHead: held } } }
    }
    // some entries stand for two relationships from the start: the later one's contact is gone, its relationship names
    // the earlier entry, which holds a newest head of the two
    for (const gone of ['c', 'd']) {
      const keep = [null, 'a', 'b'][rnd(3)]
      if (keep === null) continue
      const r = s.relationships['r-' + gone], { ['c-' + gone]: _, ...contacts } = s.contacts
      const rels = { ...s.relationships, [r.id]: { ...r, contactId: 'c-' + keep, tuples: r.tuples.map((t) => ({ ...t, entryId: 'c-' + keep })) } }
      const relIds = [...contacts['c-' + keep].relIds, r.id]
      const newest = newestHeads(relIds.map((id) => rels[id]))
      contacts['c-' + keep] = { ...contacts['c-' + keep], relIds, anchorHead: newest.length ? newest[rnd(newest.length)] : null }
      s = { ...s, relationships: rels, contacts, entryOrder: s.entryOrder }
      two++
    }
    assert.deepEqual(heads(s), [], `seed ${seed}: the start`)
    runs++
    for (let step = 0; step < 8; step++) {
      const rs = live(s)
      const ctx = `seed ${seed} step ${step}`
      if (rs.length > 1 && rnd(2) === 0) {
        const a = rs[rnd(rs.length)], b = rs.filter((r) => r.id !== a.id)[rnd(rs.length - 1)]
        s = commit(s, a.id, b.id, rnd(2) ? a.activeHead : b.activeHead).state
        unions++
        assert.deepEqual(heads(s), [], `${ctx}: after ${b.id} into ${a.id}`)
      } else {
        const r = rs[rnd(rs.length)], head = r.tuples[rnd(r.tuples.length)].ownPairLabel
        if (head === r.activeHead) continue
        const m = move(s, r.id, head)
        moves++
        if (Object.values(m.state.contacts).filter((c) => c.relIds.includes(r.id)).length > 1) shared++
        for (const c of Object.values(m.before.contacts)) assert.equal(m.state.contacts[c.id]?.anchorHead, c.anchorHead, `${ctx}: ${c.id} keeps its anchor head through the move`)
        assert.deepEqual(heads(m.state), [], `${ctx}: after ${r.id} led by ${head} ${picture(m.state)}`)
        s = m.state
      }
    }
  }
  assert.ok(runs === 1500 && unions > 300 && moves > 300 && shared > 100 && two > 100, `runs ${runs}, entries of two relationships ${two}, unions ${unions}, moves ${moves}, of them behind two entries ${shared}`)
})

test('lead: a tuple that leads again is not deactivated, so by the tuple alone its open request would take a confirmation again; standingRequest names at most one request of the relationship and does not change with the head', () => {
  const s0 = commit(four(NAMES), 'r-a', 'r-b', 'pair/b').state
  const rec = (label, tCh, own) => ({ own, label, role: 'displayer', out: null, tCh })
  const s1 = { ...s0, encounter: { ...s0.encounter, records: { ca: rec('pair/a', 10, 'ca'), cb: rec('pair/b', 20, 'cb') } } }
  const s2 = move(s1, 'r-a', 'pair/a').state
  assert.equal(s2.relationships['r-a'].tuples.find((t) => t.ownPairLabel === 'pair/a').deactivated, false, 'the older tuple leads again')
  assert.equal(standingRequest(s1, 'r-a').own, 'cb')
  assert.equal(standingRequest(s2, 'r-a').own, 'cb', 'the newest request stands, whichever tuple leads')
})

test('lead: a call that names no live relationship, or no tuple of it, throws and writes nothing', () => {
  const s0 = four()
  const s1 = commit(s0, 'r-a', 'r-b', 'pair/b').state
  assert.throws(() => lead(s0, 'r-none', 'pair/a'), /no live relationship/)
  assert.throws(() => lead(s1, 'r-b', 'pair/b'), /no live relationship/, 'a husk')
  assert.throws(() => lead(s1, 'r-a', 'pair/c'), /no tuple of/)
})
