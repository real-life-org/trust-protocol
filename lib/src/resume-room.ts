// resume-room — how much one resume, or one tick, may change before it commits (engine.ts, #resumeDef, #tickDef).
// Private: in no entry point. What follows is said of the resume and holds of the tick, whose pieces tick-room.ts
// names.
//
// What is owed at one moment can be more than one commit carries: after one new contact the star goes to every
// contact, and each delivery rewrites a relationship. A persistence that has a bound on a commit says it
// (`Persistence.capacity`), and a resume over it prepares work until its room is full, commits that, and names
// itself due again at once while work is left. Over a persistence without one (the store of one value, which writes
// the whole state with every commit) nothing is divided and nothing is counted: dividing would only write more.
// What is left is what the state says is owed, so nothing is kept about the rounds.
//
// Two bounds, and they answer two questions. The budget (`budgetOf`) says when no further piece is begun. The
// capacity says whether a piece that was formed is taken: one that does not fit beside what the round holds waits
// for the next round, and one that would not fit into a commit of its own is set aside, and the resume completes
// without it. That is all it does: an act or a document received that has to rewrite the same row is refused by the
// store (`store-capacity`), also one about another contact, whose id the row can hold. A piece is taken whole or not
// at all.
//
// The room counts the rows the commit will write, each once, however often a piece of work rewrites it: a row
// is one entry of a map of the state (a relationship, an outbox item), one element of a list the cut takes apart, what
// the facts of recognition say of one tuple or one pair, or one value that is none of these. It is
// written where its canonical text is another one than when the round began, as the rows format decides it
// (rows-diff.ts): one that is another object with the same text costs nothing, whoever made it. A long
// one is several in the store, so it is counted by its fragments, as the rows format makes them, and one that goes by
// every fragment it was stored in. Its size is the UTF-8 length of its JSON form and ROW_OVER for what a store writes
// beside each. The room is asked once per piece of work, also where every piece rewrites the same large row, so it
// forms no text for the answer (json-size.ts). It is an estimate made while preparing, and no store is asked: how far
// it lies from the bytes of a commit is measured in resume-budget.test.mjs, and that it holds every row of one in
// resume-room-count.test.mjs. Not counted are the number and the time of the commit, its head and its attempts, the
// markers of maps that are empty, and some bytes that a new document gets at the commit (its attempt, its first entry of history), which ROW_OVER covers.
// Where it was too low after all, the store refuses the commit, and the engine forms the round again with less of it,
// down to one piece (engine.ts, #within).
//
// How far a round goes past its budget, by construction: by the last piece it began, and by what followed from its
// pieces and was counted after them (`count`). Neither is bounded by the budget. No piece is taken past the capacity;
// what follows is not asked, so the room can hold more than one commit carries. The budget is a quarter of the
// capacity for that: the library's own pieces of a tick have at most one row follow from each (the offer of a prompt,
// the pair of a document in the recognition register) and the duty of recognition from the documents together, so a
// round holds about twice its budget and one piece at most, and passes the capacity only by a piece of about half of
// it. Whatever the room holds, no commit is over the capacity:
// the port measures the whole request and refuses it before the store is asked.
import { jcs } from './core.js'
import { jsonBytes, sameJson } from './json-size.js'
import { CUT, FACTS, FACT_PARTS, FRAGMENT_BYTES, changedEntries, changedFacts, elementsOf, factsBy, fragmentsOf, isList } from './rows-cut.js'
import type { FactPart, Facts, ListPart } from './rows-cut.js'
import type { HolderState } from './state.js'
import type { WorkPiece } from './events.js'

/** How much one commit carries (`Persistence.capacity`), and the budget made of it. */
export interface CommitCapacity { readonly bytes: number, readonly rows: number }
export type ResumeBudget = CommitCapacity

/** The budget over a persistence: a quarter of what one commit of it carries, in bytes and in rows. So a round that
 *  is not yet full takes almost any next piece without coming near the capacity, and there are few rounds. The
 *  distance also carries what is not counted: the head and the attempt rows of the request, the marker of a map that
 *  becomes or ceases to be empty, and what follows from a tick's last piece. Without a capacity there is none. */
export const budgetOf = (capacity: CommitCapacity | undefined): ResumeBudget | undefined =>
  capacity && { bytes: Math.floor(capacity.bytes / 4), rows: Math.floor(capacity.rows / 4) }

/** One piece a round: the least there is. */
export const ONE_PIECE: ResumeBudget = Object.freeze({ bytes: 1, rows: 1 })

/** A piece set aside is tried again when a row of its own is another one, when a view it names was written by
 *  another piece and it fits a commit without it (`moved`), and at this distance in any case: a try costs a sealed
 *  document. */
export const ASIDE_AGAIN = 24 * 3_600_000

/** the path of a row, the attempt that wrote it, an outbox item's history: about this many bytes */
const ROW_OVER = 256

/** The maps of the state whose entries are rows, by dotted path (the maps of rows-cut.ts `CUT`; the two are held
 *  together by resume-budget.test.mjs). The lists cut by their elements and the facts of recognition are rows of
 *  their own as well (`rowsIn`); everything else is one value. */
export const ROW_MAPS: ReadonlySet<string> = new Set([
  'register.pairNonces', 'register.carriers', 'addresses.keys', 'contacts', 'relationships', 'openings.led', 'groups', 'trustViews.star', 'trustViews.groupStar', 'effects', 'outbox', 'duties',
  'rotations', 'prompts', 'acts', 'encounter.challenges', 'encounter.records', 'encounter.introductions', 'encounter.offers', 'encounter.designators',
  'encounter.declarations', 'joining.preludes', 'joining.invites', 'messages.records', 'messages.inbox', 'messages.rates', 'sharedConnect.enactments',
  'logins.services', 'own.records', 'own.envelopes', 'own.acks', 'recognition.anchors', 'recognition.register.pairs',
])
/** the one map of maps among them: a row is an entry of an inner map (rows-cut.ts `map2`) */
const MAP2 = 'messages.records'
/** the lists cut into a row per element (rows-cut.ts), by dotted path */
const ROW_LISTS: ReadonlyMap<string, ListPart> = new Map(CUT.filter(isList).map((p) => [p.tag, p]))
/** what only holds such maps and lists: `register`, `recognition`, `recognition.register`, … */
const WRAPPERS: ReadonlySet<string> = new Set([...ROW_MAPS, ...ROW_LISTS.keys()].flatMap((p) => p.split('.').map((_, i, all) => all.slice(0, i).join('.')).slice(1)))

type Rec = Record<string, unknown>
const NONE: Rec = Object.freeze({})
const memberOf = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined)

/** One changed row: its path (the map's path, then the key), and what it held and will hold; undefined: nothing. */
export type RowChange = readonly [path: readonly string[], before: unknown, after: unknown]

export const pieceKey = (p: WorkPiece): string => `${p.work}\n${p.ref}`

/** A piece set aside: the rows it would rewrite as they were, and when it is tried again at the latest. */
export interface SetAside { readonly piece: WorkPiece, readonly rows: readonly RowChange[], readonly again: number }

const valueAt = (state: Readonly<HolderState>, path: readonly string[]): unknown =>
  path.reduce<unknown>((v, k) => (typeof v === 'object' && v !== null ? memberOf(v as Rec, k) : undefined), state)
/** What the row at a path holds in one state. */
type Rows = (path: readonly string[]) => unknown
/** The rows of `state`. The entries of a list, and those of the facts, are made once, when the first of their rows is
 *  asked for: a piece can name a row for every relationship. For a state that nobody writes into while it is asked. */
export function rowsIn (state: Readonly<HolderState>): Rows {
  const made = new Map<string, ReadonlyMap<string, unknown>>()
  return (path) => {
    const under = path.slice(0, -1), tag = under.join('.')
    let entries = made.get(tag)
    if (entries === undefined) {
      const list = ROW_LISTS.get(tag), part = FACT_PARTS.find((p) => tag === `${FACTS}.${p}`)
      if (list === undefined && part === undefined) return valueAt(state, path)
      entries = list !== undefined ? elementsAt(list, valueAt(state, under)) : entriesAt(part!, valueAt(state, under.slice(0, -1)))
      made.set(tag, entries)
    }
    return entries.get(path.at(-1)!)
  }
}
/** The rows of a list, and those of the facts, by what the cut makes of them; none where there is no list or fact. */
const elementsAt = (list: ListPart, v: unknown): ReadonlyMap<string, unknown> => (v === undefined ? new Map() : elementsOf(list, v))
const entriesAt = (part: FactPart, facts: unknown): ReadonlyMap<string, unknown> => (facts === undefined ? new Map() : factsBy(facts as Facts, part))

/** The maps whose entries stand under the digest of their content: such a row is the same whichever piece writes it. */
const BY_DIGEST: ReadonlySet<string> = new Set(['trustViews.star', 'trustViews.groupStar'])
/** Whether the row is a piece's own. One under the digest of its content is not: a piece names it so that it is
 *  counted, and its arrival by another piece changes nothing of what this one would write but its size. */
const own = (path: readonly string[]): boolean => !BY_DIGEST.has(path.slice(0, -1).join('.'))

/**
 * Whether a piece set aside may fit a commit now, in the state whose rows are `now`: a row of its own is another one
 * than it was (`was`), or a row under the digest of its content that it would have written has come to stand and the
 * piece fits a commit without the rows that stand (it was set aside for its size alone: ResumeRoom.take). Where it is
 * too large without them as well, their arrival is no reason: the try would set it aside again. It is tried in its own
 * time then (ASIDE_AGAIN).
 */
function may (a: SetAside, was: (row: RowChange) => unknown, now: Rows, capacity: CommitCapacity): boolean {
  let arrived = false
  for (const row of a.rows) {
    const before = was(row), is = now(row[0])
    if (own(row[0])) { if (!sameJson(before, is)) return true } else if (before === undefined && is !== undefined) arrived = true
  }
  if (!arrived) return false
  const alone = new Map<string, readonly [number, number]>()
  for (const [path, before, is] of a.rows) if (own(path) || now(path) === undefined) alone.set(path.join('\n'), sizeOf(before, is))
  let bytes = 0, rows = 0
  for (const [b, n] of alone.values()) { bytes += b; rows += n }
  return bytes <= capacity.bytes && rows <= capacity.rows
}

/** Whether a piece set aside may fit now because of a commit that led from `before` to `after`. */
export const moved = (a: SetAside, before: Rows, after: Rows, capacity: CommitCapacity): boolean => may(a, ([path]) => before(path), after, capacity)

/** Whether it may fit in the state of `now` because of whatever came since the piece was formed. */
const stale = (a: SetAside, now: Rows, capacity: CommitCapacity): boolean => may(a, ([, was]) => was, now, capacity)

/** Whether two states hold something else in some row: what a commit of the one over the other would write. */
export const differ = (before: Readonly<HolderState>, after: Readonly<HolderState>): boolean =>
  before !== after && rowsBetween(before, after).length > 0

/** What a handler of the resume sees of the room. */
export interface Room {
  /** no further piece of work is begun in this resume */
  readonly full: boolean
  /** something was left for the next resume, which is due at once */
  readonly left: boolean
  /** May this piece be begun? No: the room is full, and it is left for the next resume, or it stands set aside. */
  begin (piece: WorkPiece): boolean
  /** The piece as formed: may what it changes be made? No: it is left or set aside, and nothing of it may stand. */
  take (piece: WorkPiece, rows: readonly RowChange[]): boolean
  /** What changes with a piece whatever becomes of it: what one that has begun will change, before it is taken as a
   *  whole, or what a piece taken makes necessary. It is refused by nothing here, and where the store refuses the
   *  commit the piece is blamed for it. So never what would change without the piece as well: that is asked for. */
  count (rows: readonly RowChange[]): void
  /** whether this round changes the row: what tells a hook that what it finds follows from a piece of the round */
  holds (path: readonly string[]): boolean
  /** the rows that hold something else in `after` than in `before` */
  changed (before: Readonly<HolderState>, after: Readonly<HolderState>): RowChange[]
}

export class ResumeRoom implements Room {
  readonly #budget: ResumeBudget
  readonly #capacity: CommitCapacity
  /** a room without any bound counts nothing */
  readonly #bounded: boolean
  readonly #state: Rows
  readonly #when: number
  readonly #known: ReadonlyMap<string, SetAside>
  /** the bytes and the rows of each row counted */
  #sizes = new Map<string, readonly [number, number]>()
  /** what each row held when the round began */
  readonly #first = new Map<string, unknown>()
  /** the rows counted since a hook began (`through`) */
  #named = new Set<string>()
  #bytes = 0
  #rows = 0
  #closed = false
  /** no further piece is begun once so many are taken (`through`) */
  #most = Infinity
  /** work was left for want of room: the resume is due again at once */
  left = false
  /** the earliest time a piece that stands set aside is tried again */
  again: number | undefined
  /** the pieces set aside by this resume */
  readonly aside: SetAside[] = []
  /** the pieces known as set aside that this round came to, also inside a hook of which nothing stands: each is
   *  still owed, whatever became of it */
  readonly asked = new Set<string>()
  /** the pieces taken, as they would be set aside */
  readonly taken = new Map<string, SetAside>()

  /** `state`, `when`: of the resume; `known`: the pieces that stand set aside */
  constructor (budget: ResumeBudget | undefined, capacity: CommitCapacity | undefined, state: Readonly<HolderState>, when: number, known: ReadonlyMap<string, SetAside> = new Map()) {
    this.#budget = budget ?? { bytes: Infinity, rows: Infinity }
    this.#capacity = capacity ?? { bytes: Infinity, rows: Infinity }
    this.#bounded = budget !== undefined || capacity !== undefined
    this.#state = rowsIn(state)
    this.#when = when
    this.#known = known
  }

  /** whether anything bounds what is done: without, the work is one piece of any size */
  get bounded (): boolean { return this.#bounded }
  get bytes (): number { return this.#bytes }
  get rows (): number { return this.#rows }
  /** never while nothing was taken: one piece always goes, whatever its size, so the resumes end */
  get full (): boolean { return this.#closed || this.taken.size >= this.#most || (this.#sizes.size > 0 && (this.#bytes >= this.#budget.bytes || this.#rows >= this.#budget.rows)) }

  /** Whether the piece stands set aside, and is not tried by this resume. */
  stands (piece: WorkPiece): boolean {
    if (!this.#known.size) return false
    const key = pieceKey(piece), a = this.#known.get(key)
    if (a !== undefined) this.asked.add(key)
    if (a === undefined || this.#when >= a.again || stale(a, this.#state, this.#capacity)) return false
    this.#soon(a.again)
    return true
  }

  /**
   * Whether the round, which leaves `after`, changed a row of a piece that stands set aside when it has ended: the
   * next one tries that piece, so it is due at once. Asked of the whole transition at its end, since a row can change
   * after the round has passed the piece (a merge renames an acknowledgement, a later piece rewrites the same
   * relationship). A piece set aside by this round is compared as it was formed; one from before, over this round
   * alone, so that one nobody owes any more is not found again and again.
   */
  overtaken (after: Readonly<HolderState>): boolean {
    const now = rowsIn(after)
    if (this.aside.some((a) => stale(a, now, this.#capacity))) return true
    const formed = new Set(this.aside.map((a) => pieceKey(a.piece)))
    for (const [k, a] of this.#known) if (!formed.has(k) && !this.taken.has(k) && moved(a, this.#state, now, this.#capacity)) return true
    return false
  }

  begin (piece: WorkPiece): boolean {
    if (this.stands(piece)) return false
    if (this.full) { this.left = true; return false }
    return true
  }

  take (piece: WorkPiece, rows: readonly RowChange[]): boolean {
    if (!this.#bounded) return true
    const sized = rows.map((r) => [r[0].join('\n'), this.#size(r)] as const)
    const alone = new Map(sized)
    let bytes = 0, count = 0
    for (const [b, n] of alone.values()) { bytes += b; count += n }
    const as: SetAside = { piece, rows, again: this.#when + ASIDE_AGAIN }
    if (this.#over(bytes, count)) { this.aside.push(as); this.#soon(as.again); return false }
    for (const row of alone.keys()) { const had = this.#sizes.get(row); if (had) { bytes -= had[0]; count -= had[1] } }
    if (this.#over(this.#bytes + bytes, this.#rows + count)) { this.#closed = true; this.left = true; return false }
    this.#put(alone)
    this.taken.set(pieceKey(piece), as)
    return true
  }

  count (rows: readonly RowChange[]): void {
    if (this.#bounded) this.#put(new Map(rows.map((r) => [r[0].join('\n'), this.#size(r)] as const)))
  }

  holds (path: readonly string[]): boolean { return this.#sizes.has(path.join('\n')) }

  changed (before: Readonly<HolderState>, after: Readonly<HolderState>): RowChange[] {
    return this.#bounded && before !== after ? rowsBetween(before, after) : []
  }

  /**
   * The state a module's hook makes of `state`. A hook names what it changes: the pieces it asks for, and with
   * `count` what follows from a piece and cannot be refused. What it changed without a word is a piece of its own,
   * `piece`, begun and taken after the others of the hook. Where that does not fit beside them, the hook is run again
   * and may ask for one piece, and then for none: what it asks for waits then, and what it changes unasked goes. Where
   * nothing of that may go, nothing of the hook stands and the room is as it was before it: the piece is left for a
   * later round if the room held something before the hook, and set aside if it was empty, since no round has more
   * room, or if no commit carries it alone.
   */
  through (piece: WorkPiece, state: Readonly<HolderState>, hook: () => HolderState): HolderState {
    if (!this.#bounded) return hook()
    const had = { sizes: new Map(this.#sizes), bytes: this.#bytes, rows: this.#rows, closed: this.#closed, left: this.left, again: this.again, aside: this.aside.length, taken: new Map(this.taken), full: this.full }
    let never = true, unasked: readonly RowChange[] = []
    for (const most of had.full ? [Infinity] : [Infinity, had.taken.size + 1, had.taken.size]) {
      this.#named = new Set()
      this.#most = most
      const next = hook(), rows = this.changed(state, next)
      this.#most = Infinity
      const unnamed = rows.filter(([path]) => !this.#named.has(path.join('\n')))
      // (run again it has to do something: a hook that changes only what it may ask for is no way on)
      const does = most === Infinity || rows.length > 0 || this.aside.length > had.aside
      const stands = unnamed.length > 0 && this.stands(piece)
      // (in what the hook named only the size can be another one by now)
      if (does && (!unnamed.length || (!stands && !had.full && this.take(piece, unnamed)))) {
        this.count(rows)
        // (what waits, waits: no later step begins anything before it)
        if (most !== Infinity && this.left) this.#closed = true
        return next
      }
      if (unnamed.length) { unasked = unnamed; never &&= this.aside.at(-1)?.piece === piece }
      this.#sizes = new Map(had.sizes); this.#bytes = had.bytes; this.#rows = had.rows; this.#closed = had.closed
      this.left = had.left; this.again = had.again; this.aside.length = had.aside
      this.taken.clear(); for (const [k, a] of had.taken) this.taken.set(k, a)
      if (stands) { this.stands(piece); return state as HolderState }
    }
    if (never || had.sizes.size === 0) { this.aside.push({ piece, rows: unasked, again: this.#when + ASIDE_AGAIN }); this.#soon(this.#when + ASIDE_AGAIN) }
    else { this.#closed = true; this.left = true }
    return state as HolderState
  }

  /** what a row costs the commit: from what it held before the first change of it, not before the last */
  #size ([path, was, is]: RowChange): readonly [number, number] {
    const row = path.join('\n')
    if (!this.#first.has(row)) this.#first.set(row, was)
    return sizeOf(this.#first.get(row), is)
  }

  #over (bytes: number, rows: number): boolean { return bytes > this.#capacity.bytes || rows > this.#capacity.rows }
  #soon (t: number): void { this.again = this.again === undefined ? t : Math.min(this.again, t) }
  #put (sizes: ReadonlyMap<string, readonly [number, number]>): void {
    for (const [row, size] of sizes) {
      this.#named.add(row)
      const had = this.#sizes.get(row)
      this.#bytes += size[0] - (had?.[0] ?? 0)
      this.#rows += size[1] - (had?.[1] ?? 0)
      // (a row that is again what it was is not written)
      if (size[1] === 0) this.#sizes.delete(row); else this.#sizes.set(row, size)
    }
  }
}

/** How many rows a store of rows holds a value in: one, or the fragments the rows format cuts it into (rows-cut.ts
 *  `fragmentsOf`). `bytes`: the length of its text, where the caller has it. */
export function storedRows (value: unknown, bytes?: number): number {
  if (value === undefined) return 0
  const n = bytes ?? jsonBytes(value)
  if (n <= FRAGMENT_BYTES) return 1
  // The cut ends a fragment where the next character does not fit, and one takes at most four bytes: every fragment
  // but the last holds FRAGMENT_BYTES or up to three less. Only where these two leave more than one number, a few
  // bytes past a multiple, does the text decide
  const least = Math.ceil(n / FRAGMENT_BYTES), most = Math.ceil(n / (FRAGMENT_BYTES - 3))
  return least === most ? least : fragmentsOf(jcs(value)).length
}

/** What the change of a row costs a commit, in bytes and rows: the text written; every fragment it is written in, and
 *  every one it was stored in where their number is another one or the row goes; nothing where the text is the same. */
function sizeOf (was: unknown, is: unknown): readonly [number, number] {
  if (sameJson(was, is)) return [0, 0]
  if (is === undefined) { const gone = storedRows(was); return [gone * ROW_OVER, gone] }
  const bytes = jsonBytes(is), now = storedRows(is, bytes), had = storedRows(was)
  const rows = now === had ? now : now + had
  return [bytes + rows * ROW_OVER, rows]
}

/** every row that holds something else in `after` than in `before` */
function rowsBetween (before: Readonly<HolderState>, after: Readonly<HolderState>): RowChange[] {
  const out: RowChange[] = []
  members(out, [], before as unknown as Rec, after as unknown as Rec, true)
  return out
}

function members (out: RowChange[], path: readonly string[], before: Rec, after: Rec, wrapper: boolean): void {
  for (const k of Object.keys(after)) {
    const was = memberOf(before, k), is = after[k]
    if (was === is) continue
    const here = [...path, k], tag = here.join('.')
    if (wrapper && tag === MAP2) {
      const olds = (was ?? NONE) as Rec, news = is as Rec
      for (const outer of new Set([...Object.keys(olds), ...Object.keys(news)])) if (memberOf(olds, outer) !== memberOf(news, outer)) members(out, [...here, outer], (memberOf(olds, outer) ?? NONE) as Rec, (memberOf(news, outer) ?? NONE) as Rec, false)
      continue
    }
    const list = wrapper ? ROW_LISTS.get(tag) : undefined
    if (list !== undefined) { for (const [x, a, b] of changedEntries(elementsAt(list, was), elementsAt(list, is))) out.push([[...here, x], a, b]); continue }
    if (wrapper && tag === FACTS) {
      for (const part of FACT_PARTS) for (const [x, a, b] of was === undefined ? changedEntries(new Map(), entriesAt(part, is)) : changedFacts(was as Facts, is as Facts, part)) out.push([[...here, part, x], a, b])
      const had = was === undefined ? undefined : (was as Facts).chainHeads, has = (is as Facts).chainHeads
      if (!sameJson(had, has)) out.push([[...here, 'chainHeads'], had, has])
      continue
    }
    const map = wrapper && ROW_MAPS.has(tag)
    if (map || (wrapper && WRAPPERS.has(tag))) members(out, here, (was ?? NONE) as Rec, is as Rec, !map)
    else if (!sameJson(was, is)) out.push([here, was, is])
  }
  for (const k of Object.keys(before)) if (!Object.hasOwn(after, k) && before[k] !== undefined) out.push([[...path, k], before[k], undefined])
}
