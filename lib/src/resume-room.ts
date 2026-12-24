// resume-room — how much one resume may change before it commits (engine.ts, #resumeDef). Private: in no entry
// point.
//
// What is owed at one moment can be more than one commit should carry: after one new contact the star goes to
// every contact, and each delivery rewrites a relationship. A resume therefore prepares work until its room is
// full, commits that, and names itself due again at once while work is left (nextDueAt = `when`). What is left
// is what the state says is owed, so nothing is kept about the rounds.
//
// The room counts the rows the commit will change, each once, however often a piece of work rewrites it: a row
// is one entry of a map of the state (a relationship, an outbox item), or one value that is not such a map. Its
// size is the UTF-8 length of its JSON form and ROW_OVER for what a store writes beside it. It is an estimate
// made while preparing, to stop in time, and no store is asked: how far it lies from the bytes of a commit is
// measured in resume-budget.test.mjs.
//
// The room is asked before a piece of work and never refuses one that has begun: a piece is taken whole, and a
// commit may exceed the budget by its last piece. An empty room is never full, so one piece always goes through,
// whatever its size.
import type { HolderState } from './state.js'

export interface ResumeBudget { readonly bytes: number, readonly rows: number }

/** One resume changes about this much. Enough that ordinary work (a few messages, a new picture to a hundred
 *  contacts) is one commit, and a small part of what a record store is to carry, so that an estimate that is off
 *  by a factor, and one large last piece, still fit. */
export const RESUME_BUDGET: ResumeBudget = Object.freeze({ bytes: 8 * 1024 * 1024, rows: 1024 })

/** the path of a row, the attempt that wrote it, an outbox item's history: about this many bytes */
const ROW_OVER = 256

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

/** What a handler of the resume sees of the room. */
export interface Room {
  /** no further piece of work is begun in this resume */
  readonly full: boolean
  /** the row at `path` (the map's path, then the key) will hold `value`; undefined: it goes */
  take (path: readonly string[], value: unknown): void
}

export class ResumeRoom implements Room {
  readonly #budget: ResumeBudget
  readonly #sizes = new Map<string, number>()
  #bytes = 0

  constructor (budget: ResumeBudget) { this.#budget = budget }

  get bytes (): number { return this.#bytes }
  get rows (): number { return this.#sizes.size }
  get full (): boolean { return this.#sizes.size > 0 && (this.#bytes >= this.#budget.bytes || this.#sizes.size >= this.#budget.rows) }

  take (path: readonly string[], value: unknown): void {
    const row = path.join('\n')
    const size = ROW_OVER + (value === undefined ? 0 : te.encode(JSON.stringify(value)).length)
    this.#bytes += size - (this.#sizes.get(row) ?? 0)
    this.#sizes.set(row, size)
  }

  /** every row in which `after` is another object than `before` */
  changed (before: Readonly<HolderState>, after: Readonly<HolderState>): void {
    if (before !== after) this.#members([], before as unknown as Rec, after as unknown as Rec, true)
  }

  #members (at: readonly string[], before: Rec, after: Rec, wrapper: boolean): void {
    for (const k of Object.keys(after)) {
      const was = memberOf(before, k), is = after[k]
      if (was === is) continue
      const path = [...at, k], tag = path.join('.')
      const map = wrapper && ROW_MAPS.has(tag)
      if (map || (wrapper && WRAPPERS.has(tag))) this.#members(path, (was ?? NONE) as Rec, is as Rec, !map)
      else this.take(path, is)
    }
    for (const k of Object.keys(before)) if (!Object.hasOwn(after, k)) this.take([...at, k], undefined)
  }
}
