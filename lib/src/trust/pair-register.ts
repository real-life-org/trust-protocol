// The pair register: recognition over time, for one holder on one device
// (Trust 6a, table 6845; the model: port-experimente
// src/lab/wiedererkennung, RECOGNITION.md R1–R14). A pure transition:
// nothing here stores, sends or holds a key.
//
// The rule is `recognition.ts`. Every question of the rule (which tuples
// are one relationship, which is the head, what a kept probe hits, what is
// still owed, what rests) is asked there and never answered a second time
// here. The register adds what the rule has no word for: the time a pair's
// term began, the counterpart's last verified mapping with its revision,
// the bytes of the own mapping with the documents it went out in, and the
// sign of life.
//
// The duty of a pair (table 6845: none, hit, sent, united, moot, and the
// two that rest) is read from the facts, never kept beside them: a kept
// duty would be a second truth next to what the rule says (`dutyOf`).
//
// One event, two calls. `plan` names the mappings the event makes the
// holder take on; the holder issues them with its keys; `commit` runs the
// same transition again and writes only if what was issued is exactly what
// it takes on, pair, travelling tuple and naming (6817, 6845.1: no pair is
// taken on without its bytes). Both are the one function `advance`.
//
// Time acts at one place (`settle`): every event is applied to the register
// as the clock has left it by the event's `now`, and `due` reads it so. A
// `time` event is that and nothing more. Mappings are taken on only by an
// event that changes the facts or brings a probe (`opened`, `probe`,
// `mapping`, `delivered`, `upgraded`), or by `read`, the holder's word to
// read the kept probes again: `plan` names nothing for any other.
//
// A hand-over is decided before it happens: `submit` is committed with the
// document's reference in the transaction that gives the document to
// Delivery, so a restart finds the attempt and asks Delivery what became
// of it (6845.10). Its end is `delivered` or `failed`.
//
// Not here: departure, the union of two devices' registers, which keys to
// keep (6245: trust/recognition-keys.ts reads this register for it), and
// the start carried over from the earlier version's state (`carriedOver`
// takes the facts; building them is trust/recognition-start.ts).

import { jcs } from '../core.js'
import {
  type Above, type Pair, type RecognitionFacts, type Rest,
  afterFreshProbe, afterTime, back, canVerify, canWake, groups, heads, hitsOn, noFacts, noRest, outstanding, pairOf, reprobes, sent,
  restWithout, travelsOn, tuplesOf, withAcknowledged, withUnited, withUpgrade, withoutTuples, woken,
} from './recognition.js'

/** What the register holds for a pair the person took its mapping on over. */
export interface PairRecord {
  /** when the pair's term began, set by what `by` says and by nothing else */
  since: number
  /** `hit`: taken on by a hit; `verified`: the counterpart's mapping first
   *  verified; `carried`: taken on at the upgrade */
  by: 'hit' | 'verified' | 'carried'
  /** the counterpart's last verified mapping over the pair (6280) */
  held: { revision: string, body: string } | null
  /** when a counterpart mapping over the pair was last verified and acknowledged (6245 (ii)) */
  answered: number | null
  /** the own mapping: its bytes, the documents it went out in, the one
   *  still with Delivery, and when it was last handed over */
  out: { artifact: string, docs: string[], flight: string | null, tried: number | null }
  /** why the classes sent on the head go out once more when the own mapping is acknowledged (6845.0) */
  redeliver: 'none' | 'union' | 'head-change'
  /** when a sign of life last permitted a sending, and one later attempt noted */
  woke: number | null
  wakeAt: number | null
  /** the latest time a document that gave the pair a permission, or noted an attempt for it, says it was
   *  issued: the counterpart's clock, kept apart from `woke` (this holder's). No document issued at or
   *  before it is a sign of life for the pair again */
  sign: number | null
  /** when and why the duty ended for good, the first reason standing:
   *  acknowledged, settled by a path of proven pairs, or a key gone */
  closed: { at: number, why: 'acknowledged' | 'path' | 'key' } | null
}

export interface Register {
  /** a start carried over from the earlier version that has not upgraded: only `upgraded` acts on it */
  old: boolean
  facts: RecognitionFacts
  rest: Rest
  /** one record per pair in `facts.owed`, and for no other */
  pairs: Readonly<Record<Pair, PairRecord>>
}

export const noRegister = (): Register => ({ old: false, facts: noFacts(), rest: noRest(), pairs: {} })

/** R15, a departure: the register without the tuples `left` (the tuples of whole relationships; the holder says
 *  which), and the documents the pairs that go with them had handed over (`docs`: for the holder to end what is
 *  still under way). The facts lose them as `withoutTuples` says, every pair with such an end loses its record and
 *  its rest. No event of the register: the clock is not read, nothing is settled, no kept probe is read again, so
 *  every record, term, flight and rest of a pair of tuples that stay is exactly what it was. */
export function departed (s: Register, left: readonly string[]): { register: Register, docs: string[] } {
  const facts = withoutTuples(s.facts, left)
  if (facts === s.facts) return { register: s, docs: [] }
  const whole = (p: Pair): boolean => tuplesOf(p).every((t) => !left.includes(t))
  const docs = Object.entries(s.pairs).filter(([p]) => !whole(p)).flatMap(([, r]) => r.out.docs)
  return {
    register: { ...s, facts, rest: restWithout(s.rest, left), pairs: Object.fromEntries(Object.entries(s.pairs).filter(([p]) => whole(p))) },
    // (a document carries one pair: none is named twice)
    docs: docs.sort(),
  }
}

/** The register of a holder coming from the earlier version: its facts as
 *  that version left them (`chained`, `chainHeads`, `gone`, the kept
 *  probes), nothing owed yet. `upgraded` is its first event. A hit that
 *  version had on a pair it did not chain is in these facts as the probe
 *  it kept, or not at all. */
export const carriedOver = (facts: RecognitionFacts): Register => ({ old: true, facts: { ...facts, owed: {}, united: [], acknowledged: [] }, rest: noRest(), pairs: {} })

/** What the holder gives with every call: the rank of the tuples, the term
 *  of a pair (`key-retention`) and the least time between two hand-overs of
 *  one mapping. The holder owes the register what it cannot check: the same
 *  terms for the life of a register (a term that changes between two calls
 *  moves deadlines already passed), a rank that is a pure function, a clock
 *  that never goes back (`now` of a call is not below that of the call
 *  before), and a register it got from `commit` or read back unchanged. */
export interface Terms { above: Above, retention: number, gap: number }

/** The terms read once: a rank, a term that is finite and longer than nothing, a gap that is finite and
 *  not negative; null otherwise (then no call does anything). A term of no length is no term: a pair taken
 *  on under it would be owed and past its deadline in the same instant. */
function readTerms (t: Terms): Terms | null {
  try {
    const above = t.above, retention = t.retention, gap = t.gap
    return typeof above === 'function' && Number.isFinite(retention) && retention > 0 && Number.isFinite(gap) && gap >= 0 ? { above, retention, gap } : null
  } catch {
    return null
  }
}

export type RegisterEvent =
  /** a tuple opened; `namedBy`: the tuples whose kept probe names it */
  | { kind: 'opened', tuple: string, namedBy: readonly string[] }
  /** a complete probe of a new sequence arrived on `on`, naming these held tuples */
  | { kind: 'probe', on: string, names: readonly string[] }
  /** the kept probes are read again, with the tuples each names now: `names` per tuple that keeps a probe. For
   *  the holder to say after a step that could not issue (a tuple opened, an acknowledgement: no keys there),
   *  or when a kept probe names a tuple it did not name before (the tuple was opened since). The names of each
   *  tuple given replace what the register held for it, also where it held none: the holder names only tuples
   *  that keep a probe (the register does not see the bytes), among them one it kept before the register named
   *  probes at all. No term begins anew by it and no lapsed pair comes back (that is a probe that arrives, R14) */
  | { kind: 'read', names: Readonly<Record<string, readonly string[]>> }
  /** the probe kept on `on` is dropped */
  | { kind: 'forgotten', on: string }
  /** a counterpart mapping over `other` and `arrival` passed `checkMapping` in this delivery */
  | { kind: 'mapping', other: string, arrival: string, revision: string, body: string }
  /** the own mapping over `pair` is handed to Delivery as document `doc`: committed with the hand-over, before it is known taken */
  | { kind: 'submit', pair: Pair, doc: string }
  /** the delivery proof for document `doc` was verified */
  | { kind: 'delivered', doc: string }
  /** Delivery gave up on document `doc` */
  | { kind: 'failed', doc: string }
  /** a sign of life of the counterpart on tuple `on`, judged fresh by the reception; `issued`: when the
   *  document says it was issued. A pair is not woken, and no attempt noted for it, by a document issued no
   *  later than the one that last did either (`sign`): one document, or any number issued before, wakes a
   *  pair once, whatever the two clocks say of each other; nor by one issued more than one gap after now */
  | { kind: 'life', on: string, issued?: number }
  /** the keys of a tuple are gone */
  | { kind: 'gone', tuple: string }
  /** the upgrade of a start carried over */
  | { kind: 'upgraded' }
  /** the clock moved */
  | { kind: 'time' }

/** A mapping the holder has to issue for the event: over `via` and `other`,
 *  sent on `via`, naming `other` by the matched `entry` of the kept probe
 *  on `via` or by its `prior` in clear (6840). */
export interface Want { pair: Pair, via: string, other: string, names: 'entry' | 'prior' }

/** A mapping issued for a `Want`: the want, and the bytes. For a want
 *  that names `entry`, null where the kept probe does not carry the entry
 *  (`hitEntry` gives none): the hit is not taken on in that direction, and
 *  the rest of the event stands. Where the probes on both tuples of a pair
 *  hit it, `plan` names both directions and the pair is taken on in the
 *  first (by the name of the travelling tuple) that has bytes. A mapping
 *  that names `prior` always has its bytes. */
export interface Issued extends Want { artifact: string | null }

export type Outcome =
  /** what was issued is not what the event takes on: plan again */
  | { ok: false }
  | {
    ok: true
    register: Register
    /** true exactly if the register changed */
    effect: boolean
    /** a `mapping` only: acknowledge it */
    ack: boolean
    /** pairs whose acknowledgement makes the classes sent on the head due once more, each with the reason */
    redeliver: Array<{ pair: Pair, why: 'union' | 'head-change' }>
    /** `upgraded` only: the heads whose probe goes out once more */
    reprobe: string[]
  }

const REVISION = /^[1-9][0-9]{0,17}$/
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
/** A name the register takes: a non-empty well-formed string that no plain object inherits (a tuple
 *  named `toString` would read a function where a list is kept). */
const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && !LONE.test(x) && !(x in Object.prototype)
/** The elements of an array from outside, each index read once: not what its iterator chooses to give. */
const items = (x: readonly unknown[]): unknown[] => Array.from({ length: x.length }, (_, i) => x[i])
const strs = (x: readonly string[]): string[] => [...new Set(x)].sort()
/** A list an event must carry: an array of names and nothing else, or null. A list that is missing or
 *  holds anything but a name is not an empty list: only `[]` says that nothing is listed. */
const names = (x: unknown): string[] | null => { if (!Array.isArray(x)) return null; const xs = items(x); return xs.every(str) ? strs(xs) : null }
const own = (o: object, k: string): boolean => Object.hasOwn(o, k)

/** Whether the pair, were it woken, would be sent: it rests, and nothing but its rest keeps it back. */
const wakes = (f: RecognitionFacts, r: Rest, p: Pair): boolean => canWake(r, p) && outstanding(f, f.tuples, woken(r, p)).includes(p)

/** The one place that says when a pair's sending ends: a woken pair is
 *  measured by its permission alone (its term is long over), any other by
 *  its term. At that instant it is over. */
const until = (rec: PairRecord, awake: boolean, t: Terms): number => (awake ? rec.woke ?? rec.since : rec.since) + t.retention

/** What the clock alone has done by `now`, the one place time acts: a
 *  later attempt a sign of life noted becomes a permission when its time
 *  has come; a pair whose term is over, or whose permission was not used
 *  within one, rests (R14). Every event is applied to the register as the
 *  clock left it, and `due` reads it so: what an event does never depends
 *  on whether or when the holder told the register the time before. What
 *  it writes is the instant itself (a permission begins at the time noted),
 *  so settling late is settling at every instant between. */
function settle (f: RecognitionFacts, rest: Rest, held: Readonly<Record<Pair, PairRecord>>, now: number, t: Terms): { rest: Rest, pairs: Record<Pair, PairRecord> } {
  let r = rest
  const pairs: Record<Pair, PairRecord> = { ...held }
  for (const p of Object.keys(pairs)) {
    const rec = pairs[p]!
    if (rec.wakeAt === null || now < rec.wakeAt) continue
    // (a note stands only for a pair at rest that a sign of life could wake: whatever ends that drops the note)
    // the permission begins when its time came, not when the register is first told: seen late, it is no longer
    r = woken(r, p)
    pairs[p] = { ...rec, woke: rec.wakeAt, wakeAt: null }
  }
  const before = r
  r = afterTime(f, r, f.tuples, (p) => own(pairs, p) && now >= until(pairs[p]!, before.awake.includes(p), t))
  return { rest: r, pairs }
}

/** Whether the own mapping over `p` may be handed over, on a register the
 *  clock has settled: owed by the rule (so not at rest unless woken), no
 *  document of it with Delivery, the gap since the last hand-over kept.
 *  `due` reads it for the holder, `submit` asks it again. */
function dueNow (f: RecognitionFacts, r: Rest, pairs: Readonly<Record<Pair, PairRecord>>, p: Pair, now: number, t: Terms): boolean {
  if (!own(pairs, p)) return false
  const rec = pairs[p]!
  if (rec.out.flight !== null) return false
  if (rec.out.tried !== null && now < rec.out.tried + t.gap) return false
  return outstanding(f, f.tuples, r).includes(p)
}

/** The event as the register takes it: every field read once into plain
 *  data and checked (what is checked is what is kept), or null for an event
 *  it cannot read. An event that cannot be read is an event that does not
 *  apply. */
function readEvent (e: unknown): RegisterEvent | null {
  try {
    if (e === null || typeof e !== 'object') return null
    // its own fields only: what an event inherits is not what it says
    const x: Record<string, unknown> = {}
    for (const k of ['kind', 'tuple', 'namedBy', 'on', 'names', 'doc', 'pair', 'other', 'arrival', 'revision', 'body', 'issued']) if (own(e, k)) x[k] = (e as Record<string, unknown>)[k]
    const kind = x.kind
    if (kind === 'time' || kind === 'upgraded') return { kind }
    if (kind === 'opened') { const tuple = x.tuple, namedBy = names(x.namedBy); return str(tuple) && !tuple.includes('+') && namedBy ? { kind, tuple, namedBy } : null }
    if (kind === 'probe') { const on = x.on, listed = names(x.names); return str(on) && listed ? { kind, on, names: listed } : null }
    if (kind === 'read') {
      const given = x.names
      if (given === null || typeof given !== 'object' || Array.isArray(given)) return null
      const read: Record<string, string[]> = {}
      for (const on of Object.keys(given).sort()) {
        const listed = names((given as Record<string, unknown>)[on])
        if (!str(on) || !listed) return null
        read[on] = listed
      }
      return { kind, names: read }
    }
    if (kind === 'forgotten') { const on = x.on; return str(on) ? { kind, on } : null }
    if (kind === 'life') {
      const on = x.on, issued = x.issued
      // a time the register keeps (`sign`): whole milliseconds from 1970 on, as the state stores a time
      if (!str(on) || (issued !== undefined && !(typeof issued === 'number' && Number.isSafeInteger(issued) && issued >= 0))) return null
      return issued === undefined ? { kind, on } : { kind, on, issued }
    }
    if (kind === 'gone') { const tuple = x.tuple; return str(tuple) ? { kind, tuple } : null }
    if (kind === 'delivered' || kind === 'failed') { const doc = x.doc; return str(doc) ? { kind, doc } : null }
    if (kind === 'submit') { const pair = x.pair, doc = x.doc; return str(pair) && str(doc) ? { kind, pair, doc } : null }
    if (kind === 'mapping') {
      const other = x.other, arrival = x.arrival, revision = x.revision, body = x.body
      return str(other) && str(arrival) && str(body) && str(revision) && REVISION.test(revision) ? { kind, other, arrival, revision, body } : null
    }
    return null
  } catch {
    return null
  }
}

/** Whether the event `e` left other facts (`f`) than those it was given (`was`). The facts are the large part of a
 *  register (the candidates and the openings grow with the contacts), so they are never read as a whole here: what
 *  the event did says it. An event that leaves the facts alone hands on the very object. One that makes another
 *  changes them by it: it adds a tuple, a pair or a mark that was not there, or takes out a kept probe's names that
 *  were. `probe` and `read` can write again what stood, and what they write is the names of the probes they give:
 *  those are compared by value, and nothing else.
 *  For `upgraded` this may say "moved" where the value is the same: `withUpgrade` always gives a new object, also
 *  where it takes nothing on. That is without consequence for the two readers of the answer: the kept probes are read
 *  at `upgraded` in any case, and `effect` is true because `old` ends with it. Nothing else may read the answer
 *  (`Step.moved`) without settling that case first. */
function factsMoved (was: RecognitionFacts, f: RecognitionFacts, e: RegisterEvent): boolean {
  if (f === was) return false
  const on = e.kind === 'probe' ? [e.on] : e.kind === 'read' ? Object.keys(e.names) : null
  // (`read` passes over a tuple the register does not hold: its names stand as they stood)
  return on === null || on.some((t) => own(was.probes, t) !== own(f.probes, t) || (own(f.probes, t) && jcs(was.probes[t]) !== jcs(f.probes[t])))
}

/** Whether two registers hold the same records: by identity first, so that only a record that was replaced is read. */
function samePairs (a: Register['pairs'], b: Register['pairs']): boolean {
  const ps = Object.keys(a)
  return ps.length === Object.keys(b).length && ps.every((p) => own(b, p) && (a[p] === b[p] || jcs(a[p]) === jcs(b[p])))
}

interface Step {
  register: Register
  /** whether the event changed the facts (`factsMoved`); a pair `commit` takes on is not in it */
  moved: boolean
  taken: Want[]
  fresh: Record<Pair, { by: PairRecord['by'], held: PairRecord['held'], redeliver: PairRecord['redeliver'] }>
  ack: boolean
  redeliver: Array<{ pair: Pair, why: 'union' | 'head-change' }>
  reprobe: string[]
}

/** The transition. The pairs it takes on are in `taken`; their records are
 *  written by `commit`, which has the bytes. */
function advance (s: Register, given: unknown, now: number, terms: Terms): Step {
  const e = readEvent(given), t = readTerms(terms)
  const fresh: Step['fresh'] = {}
  const out: Step = { register: s, moved: false, taken: [], fresh, ack: false, redeliver: [], reprobe: [] }
  if (!Number.isFinite(now) || t === null) return out
  // first what the clock has done by now, then the event. The records are the given ones: a record is replaced and
  // never written into, here and in `commit`, so one that stays as it is stays the same object (`samePairs`)
  const settled = settle(s.facts, s.rest, s.pairs, now, t)
  let f = s.facts, r = settled.rest, old = s.old
  const pairs = settled.pairs
  // an event that does not apply leaves the block: the time has passed all the same
  let applied = false
  ev: {
  if (e === null || (old && e.kind !== 'upgraded')) break ev

  if (e.kind === 'opened') {
    if (f.tuples.includes(e.tuple)) break ev
    const probes = { ...f.probes }
    for (const k of e.namedBy) if (own(probes, k) && k !== e.tuple) probes[k] = strs([...probes[k]!, e.tuple])
    // its candidates are the heads held now (R1): written as a list, or, where the holder lays its openings
    // over the facts, not written at all (they follow from the openings, which the holder wrote with the tuple)
    f = { ...f, tuples: strs([...f.tuples, e.tuple]), ...(f.openings === undefined ? { candidates: { ...f.candidates, [e.tuple]: heads(f, t.above) } } : {}), probes }
  } else if (e.kind === 'probe') {
    if (!f.tuples.includes(e.on)) break ev
    // the probe kept on a tuple is the one that arrived last: what it lists replaces what the one before
    // listed, so a hit is always a hit of the probe the holder has (and can take the `entry` from)
    f = { ...f, probes: { ...f.probes, [e.on]: e.names.filter((n) => n !== e.on) } }
    // a lapsed pair the arriving probe hits is taken on anew, its term begins again (R14)
    const after = afterFreshProbe(f, r, t.above, e.on)
    for (const p of r.lapsed) if (!after.lapsed.includes(p) && pairs[p]) pairs[p] = { ...pairs[p]!, since: now, by: 'hit', wakeAt: null }
    r = after
  } else if (e.kind === 'read') {
    // names of tuples the register does not hold are no names of a kept probe: the event does not apply
    if (Object.values(e.names).some((ns) => ns.some((n) => !f.tuples.includes(n)))) break ev
    const probes = { ...f.probes }
    for (const on of Object.keys(e.names)) if (f.tuples.includes(on)) probes[on] = e.names[on]!.filter((n) => n !== on)
    f = { ...f, probes }
  } else if (e.kind === 'forgotten') {
    if (!own(f.probes, e.on)) break ev
    const probes = { ...f.probes }
    delete probes[e.on]
    f = { ...f, probes }
  } else if (e.kind === 'mapping') {
    const p = pairOf(e.other, e.arrival), rec = pairs[p], held = rec?.held ?? null
    // the revision rule once more, against what is held now (6280): the check decided on what it was given
    if (held) {
      const cur = BigInt(held.revision), rev = BigInt(e.revision)
      if (rev < cur || (rev === cur && held.body !== e.body)) break ev
    }
    if (!canVerify(f, p)) break ev
    const proof = { revision: e.revision, body: e.body }
    if (!f.united.includes(p)) {
      // the first verification (6975.2, 6975.3): the pair united, its own term, a resting duty back
      const before = { groups: groups(f).length, heads: jcs(heads(f, t.above)) }
      f = withUnited(f, p, e.arrival)
      r = back(r, p)
      const why = f.acknowledged.includes(p) ? 'none' : groups(f).length !== before.groups ? 'union' : jcs(heads(f, t.above)) !== before.heads ? 'head-change' : 'none'
      if (rec) pairs[p] = { ...rec, since: now, by: 'verified', held: proof, answered: now, redeliver: why, wakeAt: null }
      else fresh[p] = { by: 'verified', held: proof, redeliver: why }
    } else {
      // a repeat or a higher revision: acknowledged again; a resting duty gets one sending, its term stays
      pairs[p] = { ...rec!, held: proof, answered: now }
      if (wakes(f, r, p)) { r = woken(r, p); pairs[p] = { ...pairs[p]!, woke: now, wakeAt: null } }
    }
    out.ack = true
  } else if (e.kind === 'submit') {
    if (Object.values(pairs).some((x) => x.out.docs.includes(e.doc))) break ev
    if (!dueNow(f, r, pairs, e.pair, now, t)) break ev
    const rec = pairs[e.pair]!
    pairs[e.pair] = { ...rec, out: { ...rec.out, docs: [...rec.out.docs, e.doc], flight: e.doc, tried: now } }
    r = sent(r, e.pair)
  } else if (e.kind === 'delivered') {
    const p = Object.keys(pairs).find((k) => pairs[k]!.out.docs.includes(e.doc))
    if (p === undefined) break ev
    let rec = pairs[p]!
    if (rec.out.flight === e.doc) rec = { ...rec, out: { ...rec.out, flight: null } }
    if (!f.acknowledged.includes(p)) {
      f = withAcknowledged(f, p)
      if (rec.redeliver !== 'none') out.redeliver.push({ pair: p, why: rec.redeliver })
      rec = { ...rec, redeliver: 'none' }
    }
    pairs[p] = rec
  } else if (e.kind === 'failed') {
    const p = Object.keys(pairs).find((k) => pairs[k]!.out.flight === e.doc)
    if (p === undefined) break ev
    pairs[p] = { ...pairs[p]!, out: { ...pairs[p]!.out, flight: null } }
  } else if (e.kind === 'life') {
    if (!f.tuples.includes(e.on) || f.gone.includes(e.on)) break ev
    const mine = groups(f).find((g) => g.includes(e.on)) ?? []
    for (const p of strs([...r.dormant, ...r.lapsed])) {
      const rec = pairs[p]
      if (!rec || !tuplesOf(p).some((x) => mine.includes(x)) || !wakes(f, r, p)) continue
      if (e.issued !== undefined && rec.sign !== null && e.issued <= rec.sign) continue
      // a document that says it was issued more than one gap after now is no sign of life: the time kept
      // (`sign`) is never further ahead of this holder's clock than that, so a counterpart whose clock was
      // ahead and is set right counts again after one gap at most
      if (e.issued !== undefined && e.issued > now + t.gap) continue
      const sign = e.issued ?? rec.sign
      if (rec.woke !== null && now < rec.woke + t.gap) pairs[p] = { ...rec, wakeAt: rec.wakeAt ?? rec.woke + t.gap, sign }
      else { r = woken(r, p); pairs[p] = { ...rec, woke: now, wakeAt: null, sign } }
    }
  } else if (e.kind === 'gone') {
    if (!f.tuples.includes(e.tuple) || f.gone.includes(e.tuple)) break ev
    f = { ...f, gone: strs([...f.gone, e.tuple]) }
  } else if (e.kind === 'upgraded') {
    if (!old) break ev
    old = false
    // the mapping over every chained pair is taken on (R12). A hit the earlier version had and did not
    // chain is not carried as such: where its probe is kept, the rule reads it below like any kept probe,
    // and where it is not, no `entry` could be issued for it (6840) and a probe that arrives later hits by
    // the rule. So every mapping an upgrade plans can be issued
    const before = f
    f = withUpgrade(f)
    for (const p of Object.keys(f.owed)) if (!own(before.owed, p)) fresh[p] = { by: 'carried', held: null, redeliver: 'none' }
    out.reprobe = reprobes(f, t.above)
  } else if (e.kind !== 'time') break ev
  applied = true
  }

  out.moved = applied && factsMoved(s.facts, f, e!)
  // the kept probes are read again where the event changed the facts, at the upgrade, when a probe arrives
  // and when the holder says so (`read`) (R5, R10); what they hit is taken on. The clock alone, and an event that does not apply or
  // changes nothing, read nothing: a hit that was left out for want of its bytes waits for the next such
  // event, and no term begins with a tick
  const reads = !old && applied && (e!.kind === 'probe' || e!.kind === 'read' || e!.kind === 'upgraded' || out.moved)
  // a mapping the event itself took on (verified, or over a chained pair): it names `prior`
  for (const p of Object.keys(f.owed).sort()) {
    if (own(s.facts.owed, p)) continue
    const via = travelsOn(f, p)!, [x, y] = tuplesOf(p)
    out.taken.push({ pair: p, via, other: via === x ? y : x, names: 'prior' })
  }
  // every hit (R4, R10) on a pair not taken on, in every direction a kept probe gives it: the mapping names
  // the `entry` of the probe on the tuple it travels on, and which probe carries one only the issuer knows.
  // `commit` takes the pair on in the first direction that was issued
  if (reads) {
    const now = heads(f, t.above)
    for (const via of Object.keys(f.probes).sort()) {
      for (const p of hitsOn(f, t.above, via, now)) {
        // not what is taken on already, and not what a path of proven pairs has settled before it ever was
        // (6845.6 from `none`): no mapping would be sent over it, so none is asked for and none is recorded
        if (own(f.owed, p) || !outstanding({ ...f, owed: { ...f.owed, [p]: [via] } }, f.tuples, noRest()).includes(p)) continue
        const [x, y] = tuplesOf(p)
        fresh[p] ??= { by: 'hit', held: null, redeliver: 'none' }
        out.taken.push({ pair: p, via, other: via === x ? y : x, names: 'entry' })
      }
    }
  }
  out.taken.sort((a, b) => (a.pair + ' ' + a.via < b.pair + ' ' + b.via ? -1 : 1))
  out.register = { old, facts: f, rest: r, pairs }
  return out
}

/** The mappings the event makes the holder take on, to be issued before `commit`. */
export const plan = (s: Register, e: RegisterEvent, now: number, t: Terms): Want[] => advance(s, e, now, t).taken

/** What was issued, each field read once: what is checked is what is kept. Null where it is not a list
 *  of complete records. */
function snapshot (issued: unknown): Issued[] | null {
  if (!Array.isArray(issued)) return null
  const out: Issued[] = []
  for (const i of items(issued)) {
    if (i === null || typeof i !== 'object') return null
    const x = i as Record<string, unknown>, get = (k: string): unknown => (own(x, k) ? x[k] : undefined)
    const pair = get('pair'), via = get('via'), other = get('other'), names = get('names'), artifact = get('artifact')
    if (!str(pair) || !str(via) || !str(other) || (names !== 'entry' && names !== 'prior')) return null
    if (artifact === null) { if (names !== 'entry') return null } else if (typeof artifact !== 'string' || artifact.length === 0 || LONE.test(artifact)) return null
    out.push({ pair, via, other, names, artifact })
  }
  return out
}

/** The register after the event. `issued`: every mapping `plan` named for
 *  this event on this register, with its bytes (or null, see `Issued`), and
 *  no other; where they are not that, `{ ok: false }`. Never throws
 *  on an event; an event that does not apply does nothing but let the time
 *  pass. */
export function commit (s: Register, e: RegisterEvent, now: number, t: Terms, issued: readonly Issued[] = []): Outcome {
  const step = advance(s, e, now, t)
  let given: Issued[] | null
  try { given = snapshot(issued) } catch { given = null }
  const want = (w: Want): string => jcs([w.pair, w.via, w.other, w.names])
  if (given === null || jcs(given.map(want).sort()) !== jcs(step.taken.map(want).sort())) return { ok: false }
  const pairs: Record<Pair, PairRecord> = { ...step.register.pairs }
  // the pairs taken on here, each with the tuple its mapping travels on
  const owed: Record<Pair, readonly string[]> = {}
  for (const w of step.taken) {
    if (own(pairs, w.pair)) continue
    const a = step.fresh[w.pair]!, artifact = given.find((i) => i.pair === w.pair && i.via === w.via)!.artifact
    // a hit whose entry cannot be issued in this direction is not taken on in it; with none issued it is a
    // hit again at the next reading
    if (artifact === null) continue
    owed[w.pair] = [w.via]
    pairs[w.pair] = { since: now, by: a.by, held: a.held, answered: a.held ? now : null, out: { artifact, docs: [], flight: null, tried: null }, redeliver: a.redeliver, woke: null, wakeAt: null, sign: null, closed: null }
  }
  // a duty that ended for good (acknowledged, a path, a key gone) says when and why, once: nothing brings
  // it back, it rests no more and no later attempt stays noted. This is the one place a duty ends
  const was = step.register.facts
  const f = Object.keys(owed).length ? { ...was, owed: { ...was.owed, ...owed } } : was, open = outstanding(f, f.tuples, noRest())
  let rest = step.register.rest
  for (const p of Object.keys(pairs)) {
    if (pairs[p]!.closed !== null || open.includes(p)) continue
    const why = f.acknowledged.includes(p) ? 'acknowledged' : tuplesOf(p).some((x) => f.gone.includes(x)) ? 'key' : 'path'
    pairs[p] = { ...pairs[p]!, closed: { at: now, why }, wakeAt: null }
    rest = back(rest, p)
  }
  const register: Register = { ...step.register, facts: f, rest, pairs }
  // a pair taken on here is a new record; beside the facts and the records, everything by value
  const effect = step.moved || !samePairs(register.pairs, s.pairs) || jcs({ ...register, facts: null, pairs: null }) !== jcs({ ...s, facts: null, pairs: null })
  return { ok: true, register, effect, ack: step.ack, redeliver: step.redeliver, reprobe: step.reprobe }
}

/** The own mappings to hand over now, each with the tuple it travels on
 *  and its bytes: read on the register as the clock has left it by `now`. */
export function due (s: Register, now: number, terms: Terms): Array<{ pair: Pair, via: string, artifact: string }> {
  const t = readTerms(terms)
  if (!Number.isFinite(now) || t === null) return []
  const { rest, pairs } = settle(s.facts, s.rest, s.pairs, now, t)
  return Object.keys(pairs).sort().filter((p) => dueNow(s.facts, rest, pairs, p, now, t)).map((p) => ({ pair: p, via: travelsOn(s.facts, p)!, artifact: pairs[p]!.out.artifact }))
}

/** The duty of a pair as table 6845 names it, read from the facts: `none`
 *  (not taken on; a pair a path settled before any hit on it is never taken
 *  on by a hit and stays `none`),
 *  `united` (acknowledged, or settled by a path), `moot` (a key went
 *  first; an acknowledgement after it sets its fact and leaves the duty
 *  moot), `dormant` and `lapsed` (resting, R14), `sent` (a document with
 *  Delivery), `hit` (to be handed over). */
export function dutyOf (s: Register, p: Pair): 'none' | 'hit' | 'sent' | 'united' | 'moot' | 'dormant' | 'lapsed' {
  const rec = s.pairs[p]
  if (!rec || !own(s.pairs, p)) return 'none'
  if (rec.closed) return rec.closed.why === 'key' ? 'moot' : 'united'
  if (rec.out.flight !== null) return 'sent'
  if (!s.rest.awake.includes(p)) { if (s.rest.dormant.includes(p)) return 'dormant'; if (s.rest.lapsed.includes(p)) return 'lapsed' }
  return 'hit'
}

/** What `checkMapping` is given of this register for a mapping arriving on
 *  `arrival`: the counterpart's standing per pair (6280), and the tuples
 *  paired with `arrival` whose mapping was ever taken on (R6). */
export function checkInputOf (s: Register, arrival: string): { held: Array<{ pair: readonly [string, string], revision: string, body: string }>, takenOver: string[] } {
  const held = Object.keys(s.pairs).sort().filter((p) => s.pairs[p]!.held !== null).map((p) => ({ pair: tuplesOf(p), ...s.pairs[p]!.held! }))
  const takenOver = Object.keys(s.facts.owed).filter((p) => tuplesOf(p).includes(arrival)).map((p) => tuplesOf(p).find((x) => x !== arrival)!).sort()
  return { held, takenOver }
}
