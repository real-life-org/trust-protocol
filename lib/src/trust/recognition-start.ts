// The start of the pair register for a holder that comes from the earlier
// version (Trust 0.31, the state of codec 9): what that state says in the
// words of the rule (trust/recognition.ts, R12, R13). Pure; the holder's
// start reads it with the keys (trust/recognition-begin.ts,
// trust-protocol#271).
//
// What is read, and from where:
//   tuples      every tuple of every relationship, by its own pair label
//   candidates  as the tuple keeps them since codec 9 (`Tuple.candidates`),
//               those that are still held: one that left with its
//               relationship is history at the tuple and no name here
//   chained     the earlier version appended a tuple to the head of a
//               chain: each tuple of a relationship after its first, with
//               the one before it, and the appended one as the tuple the
//               mapping over the pair travels on
//   chainHeads  the active head of every relationship of more than one tuple
//   gone        the tuples whose address key is retired: the provider
//               agrees on no secret under it any more
//   probes      per tuple whose kept probe can be used, the held tuples it
//               names. Which those are only the keys say (the probe blinds
//               anchors under a key of the pair): the holder computes them
//               (`keptNames` of continuity-mapping.ts) and gives them here
//
// Nothing of the earlier version's own machine is carried: not what it
// chose or reported, not its mappings or their duties. A hit it had on a
// pair it did not chain is in the start as the probe it kept, or not at
// all (pair-register.ts, `upgraded`).

import type { HolderState } from '../state.js'
import { type RecognitionFacts, noFacts, pairOf } from './recognition.js'
import { type Register, carriedOver } from './pair-register.js'

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** The tuples whose kept probe the start reads, each with the anchors the
 *  holder needs to name what it lists: a probe is kept on the tuple and
 *  the tuple's keys are there. A probe kept on a tuple without keys is
 *  passed over: it hits nothing (R12), and nothing could be issued on it. */
export function keptToName (state: HolderState): Array<{ tuple: string, counterpartAnchor: string, blinded: string[] }> {
  const out: Array<{ tuple: string, counterpartAnchor: string, blinded: string[] }> = []
  for (const rel of Object.values(state.relationships)) {
    for (const t of rel.tuples) {
      if (t.probeIn.kept === null || state.addresses.tombstones.includes(t.rkid)) continue
      out.push({ tuple: t.ownPairLabel, counterpartAnchor: t.counterpartAnchor, blinded: [...t.probeIn.kept.blinded] })
    }
  }
  return out.sort((a, b) => (a.tuple < b.tuple ? -1 : 1))
}

/** The facts the state of the earlier version leaves. `names`: for every
 *  tuple `keptToName` lists, and for no other, the held tuples its kept
 *  probe names. Null where `names` is not that: the start is not built on
 *  a probe nobody read, nor on names for a probe that is not kept. Null
 *  also where a pair label holds a '+' or two tuples share a label. */
export function carriedFacts (state: HolderState, names: Readonly<Record<string, readonly string[]>> = {}): RecognitionFacts | null {
  const tuples: string[] = [], gone: string[] = [], chainHeads: string[] = []
  const candidates: Record<string, string[]> = {}, chained: Record<string, string> = {}
  for (const rel of Object.values(state.relationships)) {
    for (const [i, t] of rel.tuples.entries()) {
      tuples.push(t.ownPairLabel)
      // (the list a tuple keeps; a tuple opened since codec 15 keeps none, and its candidates follow from the
      // openings the holder lays over the facts. The tuple's list is history and may name a tuple that has left
      // since; the register holds the names of tuples held, below)
      if (t.candidates !== undefined) candidates[t.ownPairLabel] = sorted(t.candidates)
      if (state.addresses.tombstones.includes(t.rkid)) gone.push(t.ownPairLabel)
      if (i > 0) chained[pairOf(rel.tuples[i - 1]!.ownPairLabel, t.ownPairLabel)] = t.ownPairLabel
    }
    if (rel.tuples.length > 1) chainHeads.push(rel.activeHead)
  }
  // a candidate that left with its relationship under the earlier rule is no tuple of the register (the labels
  // held, indexed once: the lists together are as long as the square of the tuples)
  const held = new Set(tuples)
  for (const t of Object.keys(candidates)) candidates[t] = candidates[t]!.filter((c) => held.has(c))
  // a pair is written as two labels joined by '+': a label that holds one cannot be told apart in it
  if (tuples.some((t) => t.includes('+')) || held.size !== tuples.length) return null
  const wanted = keptToName(state).map((k) => k.tuple)
  if (names === null || typeof names !== 'object' || JSON.stringify(Object.keys(names).sort()) !== JSON.stringify(wanted)) return null
  const probes: Record<string, string[]> = {}
  for (const t of wanted) {
    const given: unknown = names[t]
    if (!Array.isArray(given)) return null
    // read once, place by place (an empty place of the list is read as one, not passed over): what is checked
    // is what is kept
    const listed: unknown[] = Array.from({ length: given.length }, (_, i) => (given as unknown[])[i])
    if (listed.some((n) => !tuples.includes(n as string) || n === t)) return null
    probes[t] = sorted(listed as string[])
  }
  // (the holder's openings laid over the facts, as `recognitionOf` lays them: the candidates of a tuple that
  // keeps no list)
  return { ...noFacts(), tuples: sorted(tuples), candidates, probes, chained, chainHeads: sorted(chainHeads), gone: sorted(gone), openings: state.openings }
}

/** The register such a holder starts with: its facts carried over, nothing
 *  taken on yet. Its first event is `upgraded`. Null as `carriedFacts`. */
export function carriedRegister (state: HolderState, names: Readonly<Record<string, readonly string[]>> = {}): Register | null {
  const facts = carriedFacts(state, names)
  return facts === null ? null : carriedOver(facts)
}
