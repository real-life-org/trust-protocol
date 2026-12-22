// How each scenario of gen-recognition-legacy.mjs ends once both sides keep the recognition register and
// everything was carried: written out here per person, and read from nothing the holders say.
//
// The tuples two people share are those the scenario made (the names in both worlds' `sides`); which of them
// leads is said here by name and held against the rule's statement, computed from the seeds alone (`rankHead`:
// of the tuples whose keys are held, the one whose record anchor, the smaller of its two pair anchors, is the
// highest); what else a person holds (A's contact D) stands as it stood. A check that passes because both
// holders lost the same thing, or because a count happens to fit, is none: `assertEnd` compares each person with
// this table, tuple by tuple and contact by contact.
import assert from 'node:assert/strict'
import { labeledContext } from '../../dist/index.js'
import { stateViolations } from '../../dist/internal.js'

const one = (head, tuples, extra = {}) => ({ head, tuples, gone: [], others: { A: [], C: [] }, contacts: { A: ['C'], C: ['A'] }, ...extra })
/** Per scenario: the tuples A and C share and the one that leads; the tuples whose key is gone; what each holds
 *  beside (relationships with others, as { tuples, head }); the ids of the contacts each shows, or 'as before'
 *  where the scenario's ids are not names (the app's ceremony derives them). */
export const ENDS = {
  'chain-closed': one('P', ['P', 'x']),
  'chain-key-gone': one('x', ['P', 'x'], { gone: ['P'] }),
  'one-side-booked': one('P', ['P', 'x']),
  'flow-open': one('P', ['P', 'x']),
  'one-sided': one('y', ['P', 'x', 'y']),
  'probe-open': one('P', ['P', 'x']),
  'chain-of-three': one('y', ['P', 'x', 'y'], { others: { A: [{ tuples: ['D'], head: 'D' }], C: [] }, contacts: { A: ['C', 'D'], C: ['A'] } }),
  'two-entries': one('P', ['P', 'x']),
  'scan-open-request': one('x', ['P', 'x'], { contacts: 'as before' }),
}

const peer = { A: 'C', C: 'A' }
const nameOf = (p, label) => Object.entries(p.sides).find(([, t]) => t.label === label)?.[0] ?? label
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** The tuple that leads by the rule's statement, from the seeds alone: no state and no function of the register
 *  is asked. */
export async function rankHead (w, name) {
  const end = ENDS[name]
  let best = null
  for (const t of end.tuples) {
    if (end.gone.includes(t)) continue
    const own = (await labeledContext(w.A.seed, w.A.sides[t].label)).anchor, other = (await labeledContext(w.C.seed, w.C.sides[t].label)).anchor
    const record = own < other ? own : other
    if (best === null || record > best.record) best = { t, record }
  }
  return best.t
}

/** What `p` holds and shows, read from its store and its contact view and from nothing else. */
async function held (p) {
  const s = (await p.store.read()).state
  const rels = Object.values(s.relationships).filter((r) => r.tuples.length > 0)
    .map((r) => ({ tuples: r.tuples.map((t) => nameOf(p, t.ownPairLabel)).sort(), head: nameOf(p, r.activeHead) })).sort((a, b) => cmp(a.tuples.join(), b.tuples.join()))
  const view = (await p.holder.contacts()).map((c) => ({ id: c.id, tuples: c.relationships.reduce((n, r) => n + r.tuples, 0), relationships: c.relationships.length })).sort((a, b) => cmp(a.id, b.id))
  const gone = Object.values(s.relationships).flatMap((r) => r.tuples).filter((t) => s.addresses.tombstones.includes(t.rkid)).map((t) => nameOf(p, t.ownPairLabel)).sort()
  return { s, rels, view, gone }
}

/** The scenario `name` has ended on both sides of `w` as the table says. `before` gives, per person, the contact
 *  ids shown before anything began (`{ A: [...], C: [...] }`), for the scenarios whose ids the table does not name. */
export async function assertEnd (w, name, before, what = name) {
  const end = ENDS[name]
  assert.ok(end, `no end written for ${name}`)
  assert.equal(await rankHead(w, name), end.head, `${what}: the head the table names is the one the rule states`)
  for (const p of [w.A, w.C]) {
    const h = await held(p)
    const shared = { tuples: [...end.tuples].sort(), head: end.head }
    const want = [shared, ...end.others[p.name]].sort((a, b) => cmp(a.tuples.join(), b.tuples.join()))
    assert.deepEqual(h.rels, want, `${what}: ${p.name} holds these relationships, each with these tuples and this head`)
    const ids = end.contacts === 'as before' ? [...before[p.name]].sort() : [...end.contacts[p.name]].sort()
    assert.deepEqual(h.view.map((c) => c.id), ids, `${what}: ${p.name} shows these contacts`)
    // the contact of the other person carries the one relationship with every shared tuple; any other contact
    // its own, unchanged
    const other = end.contacts === 'as before' ? ids[0] : peer[p.name]
    assert.deepEqual(h.view.find((c) => c.id === other), { id: other, tuples: end.tuples.length, relationships: 1 }, `${what}: ${p.name} shows the other person once, with every tuple`)
    for (const c of h.view) if (c.id !== other) assert.deepEqual([c.tuples, c.relationships], [1, 1], `${what}: ${p.name} shows ${c.id} as it was`)
    assert.deepEqual(h.gone, [...end.gone].sort(), `${what}: the keys ${p.name} let go`)
    assert.deepEqual(stateViolations(h.s), [], `${what}: ${p.name}`)
  }
}
