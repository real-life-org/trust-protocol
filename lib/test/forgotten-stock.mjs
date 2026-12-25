// forgotten-stock — a stock of a holder whose kept probes all go in one tick, with or without the candidate lists
// that tuples opened before codec 15 keep (measure-forgotten-probes.mjs, forgotten-probes.test.mjs).
import { sha256Hex } from '../dist/sha256.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { stateViolations } from '../dist/invariants.js'
import { DAY, stock } from './resume-budget-fixture.mjs'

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
