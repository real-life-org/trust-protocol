// resume-room — how much one resume may change before it commits (engine.ts, #resumeDef). Private: in no entry
// point.
//
// What is owed at one moment can be more than one commit carries: after one new contact the star goes to every
// contact, and each delivery rewrites a relationship. A persistence that has a bound on a commit says it
// (`Persistence.capacity`), and a resume over it prepares work until its room is full, commits that, and names
// itself due again at once while work is left. Over a persistence without one (the store of one value, which writes
// the whole state with every commit) nothing is divided and nothing is counted: dividing would only write more.
// What is left is what the state says is owed, so nothing is kept about the rounds.
//
// The budget (`budgetOf`) says when no further piece is begun. A piece is taken whole, so a commit may exceed the
// budget by its last piece.
//
// The room counts the rows the commit will change, each once, however often a piece of work rewrites it: a row
// is one entry of a map of the state (a relationship, an outbox item), or one value that is not such a map. Its
// size is the UTF-8 length of its JSON form and ROW_OVER for what a store writes beside it. It is an estimate
// made while preparing, and no store is asked: how far it lies from the bytes of a commit is measured in
// resume-budget.test.mjs.
import type { HolderState } from './state.js'

/** How much one commit carries (`Persistence.capacity`), and the budget made of it. */
export interface CommitCapacity { readonly bytes: number, readonly rows: number }
export type ResumeBudget = CommitCapacity

/** The budget over a persistence: a quarter of what one commit of it carries, in bytes and in rows. So a round that
 *  is not yet full takes almost any next piece without coming near the capacity, and there are few rounds. Without a
 *  capacity there is none. */
export const budgetOf = (capacity: CommitCapacity | undefined): ResumeBudget | undefined =>
  capacity && { bytes: Math.floor(capacity.bytes / 4), rows: Math.floor(capacity.rows / 4) }

/** the path of a row, the attempt that wrote it, an outbox item's history: about this many bytes */
const ROW_OVER = 256
/** a row longer than this is stored in several (rows-cut.ts FRAGMENT_BYTES; held together by resume-budget.test.mjs) */
export const ROW_PIECE = 192 * 1024

/** The maps of the state whose entries are rows, by dotted path (the maps of rows-cut.ts `CUT`; the two are held
 *  together by resume-budget.test.mjs). Everything else is one value. */
export const ROW_MAPS: ReadonlySet<string> = new Set([
  'register.pairNonces', 'register.carriers', 'addresses.keys', 'contacts', 'relationships', 'openings.led', 'groups', 'effects', 'outbox', 'duties',
  'rotations', 'prompts', 'acts', 'encounter.challenges', 'encounter.records', 'encounter.introductions', 'encounter.offers', 'encounter.designators',
  'encounter.declarations', 'joining.preludes', 'joining.invites', 'messages.records', 'messages.inbox', 'messages.rates', 'sharedConnect.enactments',
  'logins.services', 'own.records', 'own.envelopes', 'own.acks', 'recognition.anchors', 'recognition.register.pairs',
])
/** what only holds such maps: `register`, `recognition`, `recognition.register`, … */
const WRAPPERS: ReadonlySet<string> = new Set([...ROW_MAPS].flatMap((p) => p.split('.').map((_, i, all) => all.slice(0, i).join('.')).slice(1)))

const te = new TextEncoder()
type Rec = Record<string, unknown>
const NONE: Rec = Object.freeze({})
const memberOf = (o: Rec, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined)

/** One changed row: its path (the map's path, then the key), and what it held and will hold; undefined: nothing. */
export type RowChange = readonly [path: readonly string[], before: unknown, after: unknown]

/** What a handler of the resume sees of the room. */
export interface Room {
  /** no further piece of work is begun in this resume */
  readonly full: boolean
  /** something was left for the next resume, which is due at once */
  readonly left: boolean
  /** May this piece be begun? No: the room is full, and it is left for the next resume. */
  begin (): boolean
  /** what a piece that has begun will change */
  count (rows: readonly RowChange[]): void
}

export class ResumeRoom implements Room {
  readonly #budget: ResumeBudget
  /** a room without any bound counts nothing */
  readonly #bounded: boolean
  /** the bytes and the rows of each row counted */
  #sizes = new Map<string, readonly [number, number]>()
  #bytes = 0
  #rows = 0
  /** work was left for want of room: the resume is due again at once */
  left = false
  constructor (budget: ResumeBudget | undefined) {
    this.#budget = budget ?? { bytes: Infinity, rows: Infinity }
    this.#bounded = budget !== undefined
  }

  get bytes (): number { return this.#bytes }
  get rows (): number { return this.#rows }
  /** never while nothing was taken: one piece always goes, whatever its size, so the resumes end */
  get full (): boolean { return this.#sizes.size > 0 && (this.#bytes >= this.#budget.bytes || this.#rows >= this.#budget.rows) }

  begin (): boolean {
    if (this.full) this.left = true
    return !this.left
  }

  count (rows: readonly RowChange[]): void {
    if (this.#bounded) this.#put(new Map(rows.map((r) => [r[0].join('\n'), sizeOf(r[2])] as const)))
  }

  /** every row in which `after` is another object than `before` */
  changed (before: Readonly<HolderState>, after: Readonly<HolderState>): RowChange[] {
    const out: RowChange[] = []
    if (this.#bounded && before !== after) members(out, [], before as unknown as Rec, after as unknown as Rec, true)
    return out
  }

  #put (sizes: ReadonlyMap<string, readonly [number, number]>): void {
    for (const [row, size] of sizes) {
      const had = this.#sizes.get(row)
      this.#bytes += size[0] - (had?.[0] ?? 0)
      this.#rows += size[1] - (had?.[1] ?? 0)
      this.#sizes.set(row, size)
    }
  }
}

function sizeOf (value: unknown): readonly [number, number] {
  const bytes = value === undefined ? 0 : te.encode(JSON.stringify(value)).length
  return [bytes + ROW_OVER, 1 + Math.floor(bytes / ROW_PIECE)]
}

function members (out: RowChange[], path: readonly string[], before: Rec, after: Rec, wrapper: boolean): void {
  for (const k of Object.keys(after)) {
    const was = memberOf(before, k), is = after[k]
    if (was === is) continue
    const here = [...path, k], tag = here.join('.')
    const map = wrapper && ROW_MAPS.has(tag)
    if (map || (wrapper && WRAPPERS.has(tag))) members(out, here, (was ?? NONE) as Rec, is as Rec, !map)
    else out.push([here, was, is])
  }
  for (const k of Object.keys(before)) if (!Object.hasOwn(after, k)) out.push([[...path, k], before[k], undefined])
}
