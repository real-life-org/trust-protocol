// Recognition across tuples as a rule over facts (Trust 6a; the model and
// its traces: port-experimente src/lab/wiedererkennung, RECOGNITION.md
// R1–R14). Nothing here stores, sends or verifies a key: the facts are
// plain data, and every function answers one question of the rule.
//
// The facts only grow. That is what lets two holders of them (a device
// and its sibling, a state and a log) be brought together by taking the
// union of each list, in any order: nothing is ever taken back, and what
// follows from the facts (the relationships, their heads, what is still
// owed) is read from them and not kept beside them. What rests after the
// time passed (R14) is the one part that is not a growing fact: it is the
// holder's own (`Rest`), kept beside the facts and changed only here.
//
// The words:
//   tuple       one pair of keys between two people, named by its own
//               pair label
//   candidates  fixed when a tuple opens: the heads held then (R1)
//   admitted    a pair of tuples is admitted if one was a candidate of
//               the other, either way round (R3)
//   hit         a probe on a tuple lists another held tuple, and the pair
//               is admitted or the listed tuple is a proven head (R4, R10);
//               a hit unites nothing, the mapping over the pair is taken on
//   united      the counterpart's mapping over a pair was verified (R6)
//   acknowledged the counterpart acknowledged the own mapping over a pair;
//               a fact of its own, set apart from `united` (R11)
//   proven      a pair that is united and acknowledged (R8, R10, R11)
//   chained     a pair an earlier version (Trust 0.31) chained: it joins its
//               tuples into one relationship and proves nothing (R12)
//   gone        a tuple whose keys are gone: a member of its relationship,
//               never a head by a fact, never an end of a mapping (R12)
//   rank        the order of the tuples' record anchors, the smaller of a
//               tuple's two pair anchors by the bytes of the did:key
//               string (R9)
//   head        of a relationship: its tuple of the highest rank among the
//               ends of a pair of it with one of the two facts, or the head
//               its chain had where no pair of it has one (R13)
//   dormant, lapsed  a pair still owed when the time passed rests: dormant
//               where it is united or chained, lapsed where it only ever had
//               a hit; a sign of life wakes it for one sending (R14)

/** Two tuples, the lower name first, joined by '+' (a pair label holds none). */
import { anyNamedAt, candidatesAt, namedAt } from './openings.js'
import type { Openings } from './openings.js'
export type Pair = string
export const pairOf = (x: string, y: string): Pair => (x < y ? `${x}+${y}` : `${y}+${x}`)
export const tuplesOf = (p: Pair): [string, string] => { const i = p.indexOf('+'); return [p.slice(0, i), p.slice(i + 1)] }

/** What a holder of the facts knows. Every list only grows, but for a departure (R15, `withoutTuples`): the
 *  tuples of a relationship leave with everything that names one of them. */
export interface RecognitionFacts {
  /** the tuples held */
  tuples: readonly string[]
  /** per tuple the person opened: the heads its opening holder held then (R1). A tuple without a list here has
   *  its candidates by `openings` */
  candidates: Readonly<Record<string, readonly string[]>>
  /** the holder's openings (trust/openings.ts): what the candidates of a tuple without a list follow from. A
   *  view the holder lays over the facts it keeps; no fact of the register, never stored with it */
  openings?: Readonly<Openings>
  /** per tuple on which the counterpart's probe is kept: the tuples it lists (R2, R5) */
  probes: Readonly<Record<string, readonly string[]>>
  /** pairs united: the counterpart's mapping over them verified (R6) */
  united: readonly Pair[]
  /** pairs over which the person took on its own mapping, each with the
   *  tuples a holder took it on for: the one the probe or the mapping that
   *  caused it arrived on (R4, R6). One holder names one; two that took it
   *  on apart may name two, and both stay (what was issued on a tuple is
   *  bound to it). `travelsOn` says which one the person sends on */
  owed: Readonly<Record<Pair, readonly string[]>>
  /** pairs whose own mapping the counterpart acknowledged (R8, R11) */
  acknowledged: readonly Pair[]
  /** pairs an earlier version chained, each with the tuple that chaining
   *  appended: the one its mapping travels on after the upgrade (R12) */
  chained: Readonly<Record<Pair, string>>
  /** the head each chain of an earlier version had (R13) */
  chainHeads: readonly string[]
  /** tuples whose keys are gone (R12) */
  gone: readonly string[]
}

export const noFacts = (): RecognitionFacts => ({ tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] })

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** The facts of two holders as one: the union of each list, in either
 *  order the same. For facts that only add up, as in the model's sync: a
 *  union carries no departure. A holder that still holds a tuple the other
 *  departed brings it back with everything that names it, and candidates
 *  that follow from a holder's openings come out as lists that may name a
 *  tuple that left. What it gives after a departure is no register to keep. Nothing either held is dropped, the tuples named for an
 *  owed pair included. A chained pair names one appended tuple on both (the
 *  earlier version had one chain); were they to differ, the lower stands. */
export function unionFacts (a: RecognitionFacts, b: RecognitionFacts): RecognitionFacts {
  const lists = (x: Readonly<Record<string, readonly string[]>>, y: Readonly<Record<string, readonly string[]>>): Record<string, string[]> => {
    const out: Record<string, string[]> = {}
    for (const k of sorted([...Object.keys(x), ...Object.keys(y)])) out[k] = sorted([...(x[k] ?? []), ...(y[k] ?? [])])
    return out
  }
  const listed = (f: RecognitionFacts): Record<string, string[]> => Object.fromEntries(sorted([...f.tuples, ...Object.keys(f.candidates)]).map((t) => [t, candidatesIn(f, t)]))
  const chained: Record<Pair, string> = {}
  for (const k of sorted([...Object.keys(a.chained), ...Object.keys(b.chained)])) chained[k] = sorted([a.chained[k], b.chained[k]].filter((t): t is string => t !== undefined))[0]!
  return {
    // (each side's candidates as its own facts say them: a list where a tuple has one, else by that side's
    // openings, which mean nothing on the other side. The union holds lists and no openings)
    tuples: sorted([...a.tuples, ...b.tuples]), candidates: lists(listed(a), listed(b)), probes: lists(a.probes, b.probes),
    united: sorted([...a.united, ...b.united]), owed: lists(a.owed, b.owed), acknowledged: sorted([...a.acknowledged, ...b.acknowledged]),
    chained, chainHeads: sorted([...a.chainHeads, ...b.chainHeads]), gone: sorted([...a.gone, ...b.gone]),
  }
}

/** The tuples grouped by the given pairs whose two tuples are held. Each
 *  group sorted, the groups by their first. */
export function relationships (tuples: readonly string[], united: readonly Pair[]): string[][] {
  const group = new Map<string, string>(tuples.map((t) => [t, t]))
  const find = (t: string): string => { const g = group.get(t)!; return g === t ? t : find(g) }
  for (const p of united) { const [x, y] = tuplesOf(p); if (group.has(x) && group.has(y)) group.set(find(x), find(y)) }
  const out = new Map<string, string[]>()
  for (const t of sorted(tuples)) out.set(find(t), [...(out.get(find(t)) ?? []), t])
  return [...out.values()].sort((g, h) => (g[0] < h[0] ? -1 : g[0] > h[0] ? 1 : 0))
}

/** The relationships of the facts (R9, R12): the tuples held, grouped by
 *  the pairs united and the pairs an earlier version chained. */
export const groups = (f: RecognitionFacts): string[][] => relationships(f.tuples, sorted([...f.united, ...Object.keys(f.chained)]))

/** Whether `x` ranks above `y`. */
export type Above = (x: string, y: string) => boolean

/** The head of each relationship (R13): its tuple of the highest rank
 *  among those not gone that are an end of a pair of it, both tuples in it,
 *  united or acknowledged (one fact is enough; an acknowledgement over
 *  tuples of two relationships gives no head); where none is, the head its
 *  chain had, and without one its tuple of the highest rank. Without a start
 *  carried over and with every acknowledgement together with its union this
 *  is R9. */
export const heads = (f: RecognitionFacts, above: Above): string[] => {
  const facts = sorted([...f.united, ...f.acknowledged])
  const top = (xs: readonly string[]): string => xs.reduce((x, y) => (above(x, y) ? x : y))
  return sorted(groups(f).map((g) => {
    const ends = g.filter((t) => !f.gone.includes(t) && facts.some((p) => tuplesOf(p).includes(t) && tuplesOf(p).every((u) => g.includes(u))))
    return ends.length ? top(ends) : g.find((t) => f.chainHeads.includes(t)) ?? top(g)
  }))
}

/** Whether `named` was a candidate of `tuple` (R1): by the list the tuple has, else by the openings. */
export const namedBy = (f: RecognitionFacts, tuple: string, named: string): boolean =>
  (Object.hasOwn(f.candidates, tuple) ? f.candidates[tuple]!.includes(named) : f.openings !== undefined && namedAt(f.openings, tuple, named))

/** The candidates of `tuple` (R1), a sorted set: the list it has, else the tuples that led when it was opened. */
export const candidatesIn = (f: RecognitionFacts, tuple: string): string[] =>
  (Object.hasOwn(f.candidates, tuple) ? [...f.candidates[tuple]!] : f.openings !== undefined ? candidatesAt(f.openings, tuple) : [])

/** R3: one was a candidate of the other, either way round. */
export const admitted = (f: RecognitionFacts, x: string, y: string): boolean => namedBy(f, x, y) || namedBy(f, y, x)

/** R10: `named`, listed in the probe on `t`, is a head now (`now`: the
 *  heads of these facts) and a proven pair, united and acknowledged, joins
 *  it directly to one of the own candidates of `t`. A tuple that is no head
 *  never hits this way: the key of a replaced tuple opens nothing; a chained
 *  pair proves nothing until both its facts stand. */
export const provenHead = (f: RecognitionFacts, now: readonly string[], t: string, named: string): boolean =>
  now.includes(named) &&
  // (read from the proven pairs with `named`, not from the list of candidates: that one grows with the contacts)
  f.united.some((p) => { const [x, y] = tuplesOf(p); return (x === named || y === named) && f.acknowledged.includes(p) && namedBy(f, t, x === named ? y : x) })

/** The tuple the person sends its mapping over `pair` on: the lowest of
 *  those named for it (one sending per pair, whoever of its holders
 *  sends); undefined where the pair is not taken on. */
export const travelsOn = (f: RecognitionFacts, pair: Pair): string | undefined => sorted(f.owed[pair] ?? [])[0]

/** R4, R10: every pair the kept probe on `t` hits now, taken on or not. A
 *  probe on a tuple whose keys are gone hits nothing, and a tuple whose
 *  keys are gone is never hit (R12). */
export function hitsOn (f: RecognitionFacts, above: Above, t: string, now: readonly string[] = heads(f, above)): Pair[] {
  if (!f.tuples.includes(t) || f.gone.includes(t)) return []
  const out: Pair[] = []
  for (const named of f.probes[t] ?? []) {
    if (named === t || !f.tuples.includes(named) || f.gone.includes(named)) continue
    if (admitted(f, t, named) || provenHead(f, now, t, named)) out.push(pairOf(t, named))
  }
  return sorted(out)
}

/** R4, R5, R10: the pairs the kept probes hit that are not taken on yet,
 *  each with the tuple its mapping travels on (the probe's). Read again
 *  whenever the facts grew. */
export function hits (f: RecognitionFacts, above: Above): Array<{ pair: Pair, via: string }> {
  const out: Array<{ pair: Pair, via: string }> = []
  const found = new Set<Pair>()
  const now = heads(f, above)
  for (const t of sorted(Object.keys(f.probes))) {
    for (const pair of hitsOn(f, above, t, now)) {
      if (Object.hasOwn(f.owed, pair) || found.has(pair)) continue
      found.add(pair); out.push({ pair, via: t })
    }
  }
  return out
}

/** The facts with every hit taken on (R4): the person owes those mappings. */
export function withHits (f: RecognitionFacts, above: Above): RecognitionFacts {
  const found = hits(f, above)
  if (!found.length) return f
  const owed = { ...f.owed }
  for (const h of found) owed[h.pair] = [h.via]
  return { ...f, owed }
}

/** R6, R7, R12: whether the counterpart's mapping over `pair` can be
 *  verified here by the rule: both tuples held, neither gone, and the pair
 *  admitted or its own mapping taken on (the hit decided, also where the
 *  head changed since). That the mapping proves the keys of both tuples is
 *  the holder's to check. */
export function canVerify (f: RecognitionFacts, pair: Pair): boolean {
  const [x, y] = tuplesOf(pair)
  return f.tuples.includes(x) && f.tuples.includes(y) && !f.gone.includes(x) && !f.gone.includes(y) && (admitted(f, x, y) || Object.hasOwn(f.owed, pair))
}

/** R6: the facts after the counterpart's mapping over `pair`, arrived on
 *  `via`, was verified: the pair united, the own mapping over it taken on
 *  (on `via`, unless another tuple is named for it already). */
export function withUnited (f: RecognitionFacts, pair: Pair, via: string): RecognitionFacts {
  if (!canVerify(f, pair)) throw new Error(`recognition: ${pair} cannot be verified on these facts`)
  return { ...f, united: sorted([...f.united, pair]), owed: Object.hasOwn(f.owed, pair) ? f.owed : { ...f.owed, [pair]: [via] } }
}

/** R11: the facts after the counterpart acknowledged the own mapping over `pair`. */
export const withAcknowledged = (f: RecognitionFacts, pair: Pair): RecognitionFacts =>
  (f.acknowledged.includes(pair) ? f : { ...f, acknowledged: sorted([...f.acknowledged, pair]) })

/** R12: the facts after the upgrade. The own mapping is taken on over every
 *  chained pair, on the tuple the chaining appended, and over every pair an
 *  earlier version had a hit on and did not chain (`found`, each with the
 *  tuple its probe came on), where both tuples are held and neither is gone.
 *  A pair taken on already keeps its tuple. */
export function withUpgrade (f: RecognitionFacts, found: Readonly<Record<Pair, string>> = {}): RecognitionFacts {
  const owed = { ...f.owed }
  const keyed = (p: Pair): boolean => tuplesOf(p).every((t) => f.tuples.includes(t) && !f.gone.includes(t))
  for (const [p, via] of [...Object.entries(f.chained), ...Object.entries(found)]) if (keyed(p) && !Object.hasOwn(owed, p)) owed[p] = [via]
  return { ...f, owed }
}

/** After the upgrade: the heads whose probe goes out once more, those not
 *  gone without a kept probe of the counterpart that were opened with a
 *  candidate (RECOGNITION.md, "An upgrade sends the probe once more"). */
export const reprobes = (f: RecognitionFacts, above: Above): string[] => {
  // (a candidate that is held: one that left names nobody a probe could find)
  const held = new Set(f.tuples), gone = new Set(f.gone)
  return heads(f, above).filter((h) => !gone.has(h) && !Object.hasOwn(f.probes, h) && candidatesIn(f, h).some((c) => held.has(c)))
}

/** R15: the facts after the tuples `left` have left, the tuples of whole relationships. They are gone with
 *  everything that names one of them: what they were opened with and the probes kept on them, their names in the
 *  candidates and in the kept probes of the tuples that stay (a kept probe stays, also where it then names
 *  nothing), every pair with such an end (united, owed, acknowledged, chained), and their marks (`gone`,
 *  `chainHeads`). Everything over tuples that stay is as it was: no clock, no key and no reading is involved.
 *  The openings a holder lays over its facts are its history and are not touched. */
export function withoutTuples (f: RecognitionFacts, left: readonly string[]): RecognitionFacts {
  if (!left.some((t) => f.tuples.includes(t))) return f
  const stays = (t: string): boolean => !left.includes(t)
  const whole = (p: Pair): boolean => tuplesOf(p).every(stays)
  const lists = (x: Readonly<Record<string, readonly string[]>>): Record<string, string[]> =>
    Object.fromEntries(Object.entries(x).filter(([t]) => stays(t)).map(([t, xs]) => [t, xs.filter(stays)]))
  return {
    ...f,
    tuples: f.tuples.filter(stays), candidates: lists(f.candidates), probes: lists(f.probes),
    united: f.united.filter(whole), acknowledged: f.acknowledged.filter(whole),
    owed: Object.fromEntries(Object.entries(f.owed).filter(([p]) => whole(p))), chained: Object.fromEntries(Object.entries(f.chained).filter(([p]) => whole(p))),
    chainHeads: f.chainHeads.filter(stays), gone: f.gone.filter(stays),
  }
}

/** R15: what rests after the tuples `left` have left: every pair with such an end rests no more and is woken no more. */
export function restWithout (r: Rest, left: readonly string[]): Rest {
  const whole = (p: Pair): boolean => tuplesOf(p).every((t) => !left.includes(t))
  return [...r.dormant, ...r.lapsed, ...r.awake].every(whole) ? r : { dormant: r.dormant.filter(whole), lapsed: r.lapsed.filter(whole), awake: r.awake.filter(whole) }
}

// ── what rests (R14) ───────────────────────────────────────────────────

/** The holder's resting pairs. Not a growing fact: a pair comes back. */
export interface Rest {
  /** pairs that rest after the time passed: united or chained, keys kept */
  dormant: readonly Pair[]
  /** pairs that rest after the time passed having only had a hit */
  lapsed: readonly Pair[]
  /** resting pairs a sign of life woke: one more sending */
  awake: readonly Pair[]
}

export const noRest = (): Rest => ({ dormant: [], lapsed: [], awake: [] })

const without = (xs: readonly Pair[], p: Pair): Pair[] => xs.filter((x) => x !== p)

/** Whether `pair` rests and no sign of life woke it: it is not sent. */
export const resting = (r: Rest, pair: Pair): boolean => (r.dormant.includes(pair) || r.lapsed.includes(pair)) && !r.awake.includes(pair)

/** R14: a resting pair comes back, owed like any other: it rests no more,
 *  and what a sign of life permitted for it is void. The caller says why:
 *  the counterpart's mapping over it verified, its own acknowledged, or (a
 *  lapsed pair only) a hit of a probe that has just arrived. */
export const back = (r: Rest, pair: Pair): Rest =>
  (r.dormant.includes(pair) || r.lapsed.includes(pair) || r.awake.includes(pair)
    ? { dormant: without(r.dormant, pair), lapsed: without(r.lapsed, pair), awake: without(r.awake, pair) }
    : r)

/** R14: a probe that has just arrived on `t` brings back every lapsed pair
 *  it hits; a kept probe read again does not (call this only on arrival). */
export function afterFreshProbe (f: RecognitionFacts, r: Rest, above: Above, t: string): Rest {
  let out = r
  for (const p of hitsOn(f, above, t)) if (out.lapsed.includes(p)) out = back(out, p)
  return out
}

/** R14: whether a sign of life can wake `pair`: it rests and is not awake. */
export const canWake = (r: Rest, pair: Pair): boolean => (r.dormant.includes(pair) || r.lapsed.includes(pair)) && !r.awake.includes(pair)

/** R14: a sign of life wakes a resting pair for one sending. */
export const woken = (r: Rest, pair: Pair): Rest => (canWake(r, pair) ? { ...r, awake: sorted([...r.awake, pair]) } : r)

/** R14: the one sending a sign of life permitted is done, whatever comes of it. */
export const sent = (r: Rest, pair: Pair): Rest => (r.awake.includes(pair) ? { ...r, awake: without(r.awake, pair) } : r)

/** R8, R12, R14: the pairs whose mapping is still to be sent: taken on, not
 *  acknowledged, not resting unwoken, the keys of both its tuples and of
 *  the tuple it travels on there, and not settled by a path of proven pairs
 *  between its two tuples (the counterpart holds them in one relationship
 *  already). `owed` says a mapping was taken on and keeps saying so; a key
 *  that went since takes the pair out here, woken or not. `all`: every
 *  tuple of the two people, held here or not; it must name every tuple a
 *  proven pair ends on, or a path through one left out is not seen. */
export function outstanding (f: RecognitionFacts, all: readonly string[] = f.tuples, r: Rest = noRest()): Pair[] {
  const proven = f.united.filter((p) => f.acknowledged.includes(p))
  const joined = relationships(all, proven)
  const keyed = (p: Pair): boolean => [...tuplesOf(p), travelsOn(f, p)!].every((t) => !f.gone.includes(t))
  return sorted(Object.keys(f.owed)).filter((p) => !f.acknowledged.includes(p) && !resting(r, p) && keyed(p) && !joined.some((g) => tuplesOf(p).every((t) => g.includes(t))))
}

/** R14: the time has passed. What is still owed rests: dormant where the
 *  pair is united or chained, lapsed where it only had a hit. A woken pair
 *  whose sending the time overtook rests again. A pair with a key gone is
 *  not put to rest: nothing would wake it. `over`: the pairs the time has
 *  passed for (a holder that keeps a term per pair says which; all of them
 *  where it does not). */
export function afterTime (f: RecognitionFacts, r: Rest, all: readonly string[] = f.tuples, over: (p: Pair) => boolean = () => true): Rest {
  let dormant = [...r.dormant], lapsed = [...r.lapsed], awake = [...r.awake]
  for (const p of outstanding(f, all, r)) {
    if (!over(p)) continue
    awake = without(awake, p)
    if (dormant.includes(p) || lapsed.includes(p)) continue
    if (f.united.includes(p) || Object.hasOwn(f.chained, p)) dormant = sorted([...dormant, p])
    else lapsed = sorted([...lapsed, p])
  }
  return { dormant, lapsed, awake }
}
