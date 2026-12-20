// The openings of a holder: which tuples led its relationships, and when,
// counted in openings (trust-protocol#271).
//
// A tuple's candidates are the heads the holder had when it opened the
// tuple (R1, 2300). Kept as a list in every tuple, that grows with the
// square of the number of contacts. It follows from two small things: the
// number of the tuple's opening, and for every tuple the stretches in which
// it led a relationship, counted in the same numbers.
//
//   count   the openings so far: the n-th tuple a holder opens is number n
//   led     per own pair label the bounds of the stretches in which the
//           tuple led, flat: [from, until, from, until, …], the last
//           `until` missing while it leads. The first bound is the number
//           of its opening. It leads "at count c" where a stretch has
//           from ≤ c < until: a change after opening k and before opening
//           k + 1 has the bound k, also in the commit of opening k
//
// The candidates of the tuple opened as number n are the tuples that led at
// count n − 1. The entry of a tuple stays when the tuple leaves the holder
// (a departure closes its stretch): a tuple opened before still had it as
// a candidate, and one opened after does not.
//
// A tuple opened before this was kept (codec 14 and earlier) keeps its
// candidates as the list it has; its number says nothing about when it was
// opened, and its stretch begins with what it is at the migration. The list
// has precedence wherever one is there, an empty one too.

export interface Openings {
  /** the openings so far */
  count: number
  /** per own pair label, the bounds of the stretches in which the tuple led */
  led: Record<string, number[]>
}

export const noOpenings = (): Openings => ({ count: 0, led: {} })

const own = (o: object, k: string): boolean => Object.hasOwn(o, k)

/** Whether a tuple with these bounds led at count `c`. */
export function ledAt (bounds: readonly number[], c: number): boolean {
  for (let i = 0; i < bounds.length; i += 2) {
    if (bounds[i]! <= c && (i + 1 >= bounds.length || c < bounds[i + 1]!)) return true
  }
  return false
}

/** Whether the tuple leads now: its last stretch is open. */
export const leads = (o: Readonly<Openings>, label: string): boolean => own(o.led, label) && o.led[label]!.length % 2 === 1

/** The number of the tuple's opening, or null for a label never opened here. */
export const openedAs = (o: Readonly<Openings>, label: string): number | null => (own(o.led, label) ? o.led[label]![0]! : null)

/** The openings after a tuple opens: the next number, and it leads from it. A label is opened once. */
export function withOpening (o: Readonly<Openings>, label: string): Openings {
  if (own(o.led, label)) throw new Error(`openings: ${label} was opened before`)
  const count = o.count + 1
  return { count, led: { ...o.led, [label]: [count] } }
}

/** The openings after `label` stops leading (now, at the count that stands). One that does not lead is left. */
export function withoutLead (o: Readonly<Openings>, label: string): Openings {
  if (!leads(o, label)) return o as Openings
  const b = o.led[label]!
  // a stretch that began at this count and ends at it never was one, unless it is the stretch of the opening:
  // the first bound is the number of the opening and stays
  const next = b.length > 1 && b[b.length - 1] === o.count ? b.slice(0, -1) : [...b, o.count]
  return { count: o.count, led: { ...o.led, [label]: next } }
}

/** The openings after `label` comes to lead (now, at the count that stands). One that leads is left. */
export function withLead (o: Readonly<Openings>, label: string): Openings {
  if (!own(o.led, label)) throw new Error(`openings: ${label} was never opened`)
  if (leads(o, label)) return o as Openings
  const b = o.led[label]!
  // it stopped at this count and leads again at it: the stretch goes on
  const next = b[b.length - 1] === o.count ? b.slice(0, -1) : [...b, o.count]
  return { count: o.count, led: { ...o.led, [label]: next } }
}

/** Whether `named` was a candidate of `tuple` by the openings: it led when `tuple` was opened. */
export function namedAt (o: Readonly<Openings>, tuple: string, named: string): boolean {
  const n = openedAs(o, tuple)
  return n !== null && tuple !== named && own(o.led, named) && ledAt(o.led[named]!, n - 1)
}

/** Whether `tuple` has a candidate at all by the openings (read without building the list). */
export function anyNamedAt (o: Readonly<Openings>, tuple: string): boolean {
  const n = openedAs(o, tuple)
  if (n === null) return false
  for (const l of Object.keys(o.led)) if (l !== tuple && ledAt(o.led[l]!, n - 1)) return true
  return false
}

/** The candidates of `tuple` by the openings: every label that led when it was opened, sorted. */
export function candidatesAt (o: Readonly<Openings>, tuple: string): string[] {
  const n = openedAs(o, tuple)
  if (n === null) return []
  return Object.keys(o.led).filter((l) => l !== tuple && ledAt(o.led[l]!, n - 1)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
