// Which tuples recognition still needs the keys of, and until when (Trust
// 6a, rule 6245 of the 0.32 inventory; the register: trust/pair-register.ts).
// Pure. A holder that keeps the register (trust-protocol#271) gives the
// tick these as the keys to keep (`recognitionKeys`, trust/recognition-wire.ts).
// It names no time of its own to its caller: a reason that ends by time
// ends one term after a document was taken or acknowledged, the instant
// the engine names for that document's cache entry, or it holds a tuple
// that leads and is kept anyway.
//
// This answers for recognition alone. That a tuple is the head of its
// relationship, that its address key was shown lately (Delivery §5, the
// minimum retention) or that a ticket still names it is the holder's to
// add: it keeps the union of its own reasons and these. Where the holder's
// openings lie over the facts, a reason that holds two leading tuples for
// each other is not listed: both are kept as leading tuples.
//
// A tuple whose keys are there is held for as long as one of these stands.
// Each is a reason of a pair of tuples, and a pair holds only while the
// keys of both are there: over a pair with a key gone nothing is verified
// and nothing is sent.
//
//   open      another held tuple was a candidate of it or it of that one
//             (R1, R3), and no path of proven pairs joins the two: the
//             counterpart's mapping over them can still come and be
//             verified (`canVerify`), before any hit and long after the
//             probes are done, also where the two are one relationship
//             already through a pair that is not proven. No time ends
//             this; it ends when a path of proven pairs joins them, the
//             line at which the register calls a mapping settled (6845.6).
//             (6245 (i) ends it when the two are one relationship; that
//             lets a key go the register would still verify with.)
//   owed      the own mapping over a pair with it is taken on, has not
//             ended, and the pair is united or chained: to be sent, with
//             Delivery, or dormant and waiting for a sign of life (R14).
//             No time ends this either. A chained pair of a start that has
//             not upgraded counts the same: the upgrade takes it on
//   hit       the own mapping over a pair with it is taken on, has not
//             ended, and the pair only ever had a hit: until one term after
//             the pair's own term is over, resting by then or not. A lapsed
//             pair keeps no key: it is sent on a sign of life only while
//             the keys are there for another reason. The pair's term is
//             read (`since`), not the time it last went to rest: that one
//             moves with every sign of life a counterpart cares to send.
//             A probe that arrives and hits the lapsed pair again does
//             begin its term anew, and with it this. In effect this is
//             the reason of a hit by a proven head (R10): a hit over an
//             admitted pair is held as `open` until a path settles it
//   ended     the own mapping over a pair with it has ended (acknowledged,
//             settled by a path, a key gone): until one term after the later
//             of that end and the last counterpart mapping over the pair
//             that was verified and acknowledged. A repeat that arrives
//             within it is verified and acknowledged again and moves it;
//             one that arrives after the keys were let go is not answered
//
// The holder that lets a key go tells the register so in the same commit
// (`gone`): the pairs with it end there, so nothing is ever due or woken
// over a tuple whose keys are not there, a lapsed pair included.
//
// None of this reads what the clock does to a register (what rests, what
// is awake): the table is the same whether or when the holder told the
// register the time.

import { type Pair, admitted, relationships, tuplesOf } from './recognition.js'
import { leads } from './openings.js'
import type { Register } from './pair-register.js'

/** A tuple recognition holds the keys of, and when its last reason ends: null where no time ends it. */
export interface Hold { tuple: string, until: number | null }

const later = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : Math.max(a, b))

/** Every tuple recognition needs the keys of, by name, each with the time
 *  its last reason ends (see the header). `retention`: the term of a pair,
 *  the one the register is given (`Terms`). Where it is no term (not finite,
 *  or not longer than nothing), every tuple with keys is held without end:
 *  no key is let go on a term nobody can read. */
export function holds (s: Register, retention: number): Hold[] {
  const f = s.facts
  const keyed = (t: string): boolean => f.tuples.includes(t) && !f.gone.includes(t)
  const out = new Map<string, number | null>()
  const hold = (t: string, until: number | null): void => {
    if (keyed(t)) out.set(t, out.has(t) ? later(out.get(t)!, until) : until)
  }
  const list = (): Hold[] => [...out.keys()].sort().map((tuple) => ({ tuple, until: out.get(tuple)! }))
  if (!(Number.isFinite(retention) && retention > 0)) {
    for (const t of f.tuples) hold(t, null)
    return list()
  }
  const both = (x: string, y: string, until: number | null): void => { if (keyed(x) && keyed(y)) { hold(x, until); hold(y, until) } }
  // open: a candidate, either way round, that no path of proven pairs joins it to
  const of = new Map<string, number>()
  relationships(f.tuples, f.united.filter((p) => f.acknowledged.includes(p))).forEach((g, i) => { for (const t of g) of.set(t, i) })
  // (where the holder lays its openings over the facts, two tuples that both lead are passed over: a tuple that
  // leads is kept by the holder whatever this says, and with many contacts nearly every pair is such a pair. A
  // tuple that does not lead is still held for a candidate that leads)
  const o = f.openings
  const open = (x: string, y: string): void => { if (x !== y && of.get(x) !== of.get(y) && admitted(f, x, y)) both(x, y, null) }
  if (o === undefined) { for (const x of f.tuples) for (const y of f.tuples) if (x < y) open(x, y) } else {
    for (const x of f.tuples) if (!leads(o, x)) for (const y of f.tuples) open(x, y)
  }
  // owed before the upgrade took it on: a chained pair
  for (const p of Object.keys(f.chained)) {
    const [x, y] = tuplesOf(p)
    if (!Object.hasOwn(s.pairs, p)) both(x, y, null)
  }
  // the pairs taken on
  for (const p of Object.keys(s.pairs) as Pair[]) {
    const rec = s.pairs[p]!, [x, y] = tuplesOf(p)
    const until = rec.closed !== null
      ? Math.max(rec.closed.at, rec.answered ?? rec.closed.at) + retention
      : f.united.includes(p) || Object.hasOwn(f.chained, p) ? null : rec.since + 2 * retention
    both(x, y, until)
  }
  return list()
}

/** The tuples recognition needs the keys of at `now`: those of `holds`
 *  whose last reason has not ended (at the instant it ends, it has). A
 *  time that is no number ends nothing. */
export const keysKept = (s: Register, now: number, retention: number): string[] =>
  holds(s, retention).filter((h) => h.until === null || !(now >= h.until)).map((h) => h.tuple)
