// forgotten-stock — a stock of a holder whose kept probes all go in one tick, with or without the candidate lists
// that tuples opened before codec 15 keep, and one of a holder with many pairs taken on, some of whose mappings are
// given up at the next resume (measure-forgotten-probes.mjs, forgotten-probes.test.mjs).
import { sha256Hex } from '../dist/sha256.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { stateViolations } from '../dist/invariants.js'
import { DAY, HOUR, TASK, hubKeys, stock } from './resume-budget-fixture.mjs'

const value = (t) => 'u' + Buffer.from(sha256Hex(t), 'hex').toString('base64url')

/** `n` contacts met one after the other, a probe kept on each tuple, completed `at`; it names no held tuple.
 *  `lists`: every tuple keeps the list of those held when it was opened, n(n−1)/2 names in all, as the tuple and as
 *  the register hold it. Returns the state and a time at which every probe goes. */
export async function keptStock (n, { lists = true } = {}) {
  const s = await stock(n)
  const state = structuredClone(s.state), facts = state.recognition.register.facts, before = []
  for (const id of Object.keys(state.relationships).sort()) {
    const t = state.relationships[id].tuples[0], l = t.ownPairLabel
    if (lists) { t.candidates = [...before].sort(); facts.candidates[l] = [...before].sort() }
    before.push(l)
    t.probeIn.hwm = '1'
    t.probeIn.kept = { probe: '1', blinded: Array.from({ length: 256 }, (_, i) => value(`${l}/${i}`)).sort(), at: s.when }
    facts.probes[l] = []
  }
  const out = decodeState(encodeState({ ...state, lastWhen: s.when }))
  const bad = stateViolations(out)
  if (bad.length) throw new Error('the stock breaks an invariant: ' + JSON.stringify(bad.slice(0, 2)).slice(0, 600))
  return { state: out, when: s.when + 91 * DAY }
}

/** `n` contacts and `pairs` pairs of their tuples taken on by a hit, every one handed over: the first `ended` with a
 *  document under way that is past the outbox's horizon, so the next resume gives it up. Returns the state and the
 *  time of that resume. The pairs are constructed, the documents copies of a real one. */
export async function givenUpStock (n, pairs, ended) {
  const s = await stock(n, { late: ended }), state = structuredClone(s.state), reg = state.recognition.register, f = reg.facts
  const docs = Object.keys(state.outbox).filter((d) => d.startsWith('uEiLate')).sort()
  const all = f.tuples.flatMap((y, i) => f.tuples.slice(0, i).map((x) => [x, y])).slice(0, pairs)
  if (docs.length !== ended || all.length !== pairs) throw new Error('the stock is too small for what is asked')
  for (const [i, [x, y]] of all.entries()) {
    const p = `${x}+${y}`, doc = docs[i] ?? null
    f.owed[p] = [y]
    reg.pairs[p] = {
      since: s.when - 9 * DAY, by: 'hit', held: null, answered: null, redeliver: 'none', woke: null, wakeAt: null, sign: null, closed: null,
      out: { artifact: JSON.stringify({ type: 'continuity-mapping@2', i, pad: 'x'.repeat(600) }), docs: [doc ?? `uEiOld${i}`], flight: doc, tried: s.when - (doc ? 8 * DAY : HOUR) },
    }
    if (doc === null) continue
    const rel = Object.values(state.relationships).find((r) => r.tuples[0].ownPairLabel === y), t = rel.tuples[0], it = state.outbox[doc]
    Object.assign(it, { type: TASK + 'continuity-mapping/0.2', recipient: { contactId: rel.contactId, rkid: t.rkid, keyAgreement: t.counterpartKeyAgreement } })
    it.envelope.rkid = t.counterpartKeyAgreement
  }
  state.duties.recognition = { kind: 'recognition', v: 1, id: 'recognition', dueAt: s.when + DAY }
  for (const t of f.tuples) state.recognition.anchors[t] = (await hubKeys.anchorOf(t)).anchor
  const out = decodeState(encodeState(state)), bad = stateViolations(out)
  if (bad.length) throw new Error('the stock breaks an invariant: ' + JSON.stringify(bad.slice(0, 2)).slice(0, 600))
  return { state: out, when: s.when, docs }
}
