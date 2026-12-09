// Recognition across tuples as a rule over facts (Trust 6a; the model and
// its traces: port-experimente src/lab/wiedererkennung, RECOGNITION.md
// R1–R10). Nothing here stores, sends or verifies a key: the facts are
// plain data, and every function answers one question of the rule.
//
// The facts only grow. That is what lets two holders of them (a device
// and its sibling, a state and a log) be brought together by taking the
// union of each list, in any order: nothing is ever taken back, and what
// follows from the facts (the relationships, their heads, what is still
// owed) is read from them and not kept beside them.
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
//   proven      a pair that is united and whose own mapping the
//               counterpart acknowledged (R10)
//   rank        the order of the tuples' record anchors, the smaller of a
//               tuple's two pair anchors by the bytes of the did:key
//               string; the head of a relationship is its tuple of the
//               highest rank (R9)

/** Two tuples, the lower name first, joined by '+' (a pair label holds none). */
export type Pair = string
export const pairOf = (x: string, y: string): Pair => (x < y ? `${x}+${y}` : `${y}+${x}`)
export const tuplesOf = (p: Pair): [string, string] => { const i = p.indexOf('+'); return [p.slice(0, i), p.slice(i + 1)] }

/** What a holder of the facts knows. Every list only grows. */
export interface RecognitionFacts {
  /** the tuples held */
  tuples: readonly string[]
  /** per tuple the person opened: the heads its opening holder held then (R1) */
  candidates: Readonly<Record<string, readonly string[]>>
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
  /** pairs whose own mapping the counterpart acknowledged (R8) */
  acknowledged: readonly Pair[]
}

export const noFacts = (): RecognitionFacts => ({ tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [] })

const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

/** The facts of two holders as one: the union of each list, in either
 *  order the same. Nothing either held is dropped, the tuples named for an
 *  owed pair included. */
export function unionFacts (a: RecognitionFacts, b: RecognitionFacts): RecognitionFacts {
  const lists = (x: Readonly<Record<string, readonly string[]>>, y: Readonly<Record<string, readonly string[]>>): Record<string, string[]> => {
    const out: Record<string, string[]> = {}
    for (const k of sorted([...Object.keys(x), ...Object.keys(y)])) out[k] = sorted([...(x[k] ?? []), ...(y[k] ?? [])])
    return out
  }
  return {
    tuples: sorted([...a.tuples, ...b.tuples]), candidates: lists(a.candidates, b.candidates), probes: lists(a.probes, b.probes),
    united: sorted([...a.united, ...b.united]), owed: lists(a.owed, b.owed), acknowledged: sorted([...a.acknowledged, ...b.acknowledged]),
  }
}

/** The relationships: the tuples held, grouped by the united pairs whose
 *  two tuples are held (R9). Each group sorted, the groups by their first. */
export function relationships (tuples: readonly string[], united: readonly Pair[]): string[][] {
  const group = new Map<string, string>(tuples.map((t) => [t, t]))
  const find = (t: string): string => { const g = group.get(t)!; return g === t ? t : find(g) }
  for (const p of united) { const [x, y] = tuplesOf(p); if (group.has(x) && group.has(y)) group.set(find(x), find(y)) }
  const out = new Map<string, string[]>()
  for (const t of sorted(tuples)) out.set(find(t), [...(out.get(find(t)) ?? []), t])
  return [...out.values()].sort((g, h) => (g[0] < h[0] ? -1 : g[0] > h[0] ? 1 : 0))
}

/** Whether `x` ranks above `y`. */
export type Above = (x: string, y: string) => boolean

/** The head of each relationship: its tuple of the highest rank (R9). */
export const heads = (f: RecognitionFacts, above: Above): string[] =>
  sorted(relationships(f.tuples, f.united).map((g) => g.reduce((x, y) => (above(x, y) ? x : y))))

/** R3: one was a candidate of the other, either way round. */
export const admitted = (f: RecognitionFacts, x: string, y: string): boolean =>
  (f.candidates[x] ?? []).includes(y) || (f.candidates[y] ?? []).includes(x)

/** R10: `named`, listed in the probe on `t`, is a head now (`now`: the
 *  heads of these facts) and a proven pair joins it directly to one of the
 *  own candidates of `t`. A tuple that is no head never hits this way: the
 *  key of a replaced tuple opens nothing. */
export const provenHead = (f: RecognitionFacts, now: readonly string[], t: string, named: string): boolean =>
  now.includes(named) &&
  (f.candidates[t] ?? []).some((c) => f.united.includes(pairOf(c, named)) && f.acknowledged.includes(pairOf(c, named)))

/** The tuple the person sends its mapping over `pair` on: the lowest of
 *  those named for it (one sending per pair, whoever of its holders
 *  sends); undefined where the pair is not taken on. */
export const travelsOn = (f: RecognitionFacts, pair: Pair): string | undefined => sorted(f.owed[pair] ?? [])[0]

/** R4, R5, R10: the pairs the kept probes hit that are not taken on yet,
 *  each with the tuple its mapping travels on (the probe's). Read again
 *  whenever the facts grew. */
export function hits (f: RecognitionFacts, above: Above): Array<{ pair: Pair, via: string }> {
  const out: Array<{ pair: Pair, via: string }> = []
  const found = new Set<Pair>()
  const now = heads(f, above)
  for (const t of sorted(Object.keys(f.probes))) {
    if (!f.tuples.includes(t)) continue
    for (const named of f.probes[t]) {
      if (named === t || !f.tuples.includes(named)) continue
      const pair = pairOf(t, named)
      if (Object.hasOwn(f.owed, pair) || found.has(pair)) continue
      if (admitted(f, t, named) || provenHead(f, now, t, named)) { found.add(pair); out.push({ pair, via: t }) }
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

/** R6, R7: whether the counterpart's mapping over `pair` can be verified
 *  here by the rule: both tuples held, and the pair admitted or its own
 *  mapping taken on (the hit decided, also where the head changed since).
 *  That the mapping proves the keys of both tuples is the holder's to
 *  check. */
export function canVerify (f: RecognitionFacts, pair: Pair): boolean {
  const [x, y] = tuplesOf(pair)
  return f.tuples.includes(x) && f.tuples.includes(y) && (admitted(f, x, y) || Object.hasOwn(f.owed, pair))
}

/** R6: the facts after the counterpart's mapping over `pair`, arrived on
 *  `via`, was verified: the pair united, the own mapping over it taken on
 *  (on `via`, unless another tuple is named for it already). */
export function withUnited (f: RecognitionFacts, pair: Pair, via: string): RecognitionFacts {
  if (!canVerify(f, pair)) throw new Error(`recognition: ${pair} cannot be verified on these facts`)
  return { ...f, united: sorted([...f.united, pair]), owed: Object.hasOwn(f.owed, pair) ? f.owed : { ...f.owed, [pair]: [via] } }
}

/** R8: the pairs whose mapping is still owed: taken on, not acknowledged,
 *  and not settled by a path of proven pairs between its two tuples (the
 *  counterpart holds them in one relationship already). `all`: every
 *  tuple of the two people, held here or not; it must name every tuple
 *  a proven pair ends on, or a path through one left out is not seen. */
export function outstanding (f: RecognitionFacts, all: readonly string[] = f.tuples): Pair[] {
  const proven = f.united.filter((p) => f.acknowledged.includes(p))
  const joined = relationships(all, proven)
  return sorted(Object.keys(f.owed)).filter((p) => !f.acknowledged.includes(p) && !joined.some((g) => tuplesOf(p).every((t) => g.includes(t))))
}
