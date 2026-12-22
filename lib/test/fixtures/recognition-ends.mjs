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
 *  beside (relationships with others, as { contact, tuples, head }: under which contact, which tuples, which
 *  head); the ids of the contacts each shows, or 'as before'
 *  where the scenario's ids are not names (the app's ceremony derives them). */
export const ENDS = {
  'chain-closed': one('P', ['P', 'x']),
  'chain-key-gone': one('x', ['P', 'x'], { gone: ['P'] }),
  'one-side-booked': one('P', ['P', 'x']),
  'flow-open': one('P', ['P', 'x']),
  'one-sided': one('y', ['P', 'x', 'y']),
  'probe-open': one('P', ['P', 'x']),
  'chain-of-three': one('y', ['P', 'x', 'y'], { others: { A: [{ contact: 'D', tuples: ['D'], head: 'D' }], C: [] }, contacts: { A: ['C', 'D'], C: ['A'] } }),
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
  // what each contact shows: every relationship it names, resolved against the stored relationship of that id
  // (its tuples and its head), so that a contact that names another's relationship is seen as that
  const stored = (id) => { const r = Object.hasOwn(s.relationships, id) ? s.relationships[id] : undefined; return r === undefined ? { tuples: [`no relationship ${id}`], head: null } : { tuples: r.tuples.map((t) => nameOf(p, t.ownPairLabel)).sort(), head: nameOf(p, r.activeHead) } }
  const view = (await p.holder.contacts()).map((c) => ({ id: c.id, relationships: c.relationships.map((r) => ({ ...stored(r.id), shown: r.tuples })).sort((a, b) => cmp(a.tuples.join(), b.tuples.join())) })).sort((a, b) => cmp(a.id, b.id))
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
    const want = [shared, ...end.others[p.name].map(({ tuples, head }) => ({ tuples, head }))].sort((a, b) => cmp(a.tuples.join(), b.tuples.join()))
    assert.deepEqual(h.rels, want, `${what}: ${p.name} holds these relationships, each with these tuples and this head`)
    const ids = end.contacts === 'as before' ? [...before[p.name]].sort() : [...end.contacts[p.name]].sort()
    assert.deepEqual(h.view.map((c) => c.id), ids, `${what}: ${p.name} shows these contacts`)
    // the contact of the other person carries the one relationship with every shared tuple; any other contact
    // its own, unchanged
    const other = end.contacts === 'as before' ? ids[0] : peer[p.name]
    assert.deepEqual(h.view.find((c) => c.id === other), { id: other, relationships: [{ ...shared, shown: shared.tuples.length }] }, `${what}: ${p.name} shows the other person once, with the one relationship of every shared tuple and its head`)
    // and everyone else under its own contact, with its own relationship: these tuples, this head
    const beside = end.others[p.name]
    assert.deepEqual(h.view.filter((c) => c.id !== other), [...beside].sort((a, b) => cmp(a.contact, b.contact)).map((o) => ({ id: o.contact, relationships: [{ tuples: o.tuples, head: o.head, shown: o.tuples.length }] })), `${what}: ${p.name} shows everyone else as written, each with its own relationship`)
    assert.deepEqual(h.gone, [...end.gone].sort(), `${what}: the keys ${p.name} let go`)
    assert.deepEqual(stateViolations(h.s), [], `${what}: ${p.name}`)
  }
}

// ── how each scenario starts ───────────────────────────────────────────

const chain = (extra = {}) => ({ probes: { x: ['P'] }, owed: { 'P+x': ['x'] }, again: [], gone: [], ...extra })
const both = (start) => ({ A: start, C: start })
/** What a holder of each scenario takes on when it begins to keep the register on the state the scenario left,
 *  at the scenario's time, before the other side did anything: the tuples each kept probe names, the pairs it
 *  owes a mapping over (the two tuples in the order of their names) with the tuple the mapping travels on, the
 *  heads whose probe goes out once more, the tuples whose key is gone. Written out from what the scenario is
 *  (who met whom, which documents arrived); `begins` holds a start against it, and derives nothing of it from
 *  the register or from the library's reading of a probe. */
export const STARTS = {
  // both hold the chain P→x: the probe kept on x names P, and the mapping over the chained pair travels on x
  'chain-closed': both(chain()),
  // the key of P is gone on both sides: the probe on x still names P, and nothing can be issued over the pair
  'chain-key-gone': both(chain({ owed: {}, gone: ['P'] })),
  // A chained, C holds the two apart; each kept the other's probe on x
  'one-side-booked': both(chain()),
  'flow-open': both(chain()),
  // three tuples, the further meetings booked crosswise: the probe on y names both others, the one on x names P
  'one-sided': both({ probes: { x: ['P'], y: ['P', 'x'] }, owed: { 'P+x': ['x'], 'P+y': ['y'], 'x+y': ['y'] }, again: [], gone: [] }),
  // neither probe arrived: nothing is named, and the head sends its probe once more
  'probe-open': both({ probes: {}, owed: {}, again: ['x'], gone: [] }),
  // a chain of three: each probe names the tuple that led when its own was opened
  'chain-of-three': both({ probes: { x: ['P'], y: ['x'] }, owed: { 'P+x': ['x'], 'x+y': ['y'] }, again: [], gone: [] }),
  'two-entries': both(chain()),
  // the app's ceremony: the first tuple keeps a probe too, which names nothing
  'scan-open-request': both(chain({ probes: { P: [], x: ['P'] } })),
}

/** The start of `p` as its state says it, in the names of its world, for the comparison with STARTS. */
export function startShown (p, s) {
  const n = (l) => nameOf(p, l)
  const f = s.recognition.register.facts
  const pair = (k) => k.split('+').map(n).sort().join('+')
  return {
    probes: Object.fromEntries(Object.entries(f.probes).map(([k, v]) => [n(k), v.map(n).sort()]).sort(([a], [b]) => cmp(a, b))),
    owed: Object.fromEntries(Object.entries(f.owed).map(([k, v]) => [pair(k), v.map(n).sort()]).sort(([a], [b]) => cmp(a, b))),
    again: Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => n(d.tuple)).sort(),
    gone: f.gone.map(n).sort(),
  }
}
