// rows-write — the write request of the test format (rows-format.ts). Private:
// not exported from any entry point, and nothing in the library calls it yet;
// a later step wraps it into the engine's persistence seam.
//
// A write is prepared, then called. `prepareRowsWrite` does everything that
// waits (the digest of the head) and every check (the request and its size
// with `recordCommitMeasure`, then capacity), and returns a bound call that
// does nothing but start the adapter's commit. So the engine's last check and
// the commit have nothing between them (build rule 20).
//
// One write is one `write` change on the base the caller holds (token,
// chunks and head of its last load or commit):
//
//   put   the chunks whose text differs from the chunk at the same index in
//         the base
//   del   the chunks beyond the new count; the attempt rows the caller names
//         as `settled`
//   add   `a/<attempt>` with an empty value, and the extra rows of an
//         append (areas `l/` and `t/` only)
//   head  `headOf` the new text, its `attempts` the base's list minus
//         `settled`, plus the new attempt
//
// The attempt row and the head's list are the proof of the commit: a commit
// whose answer was lost is settled by reading both under one version
// (settling: the next step). An id in the base's list that the caller does
// not name as settled is carried, never dropped: it may be another writer's
// proof of a commit whose outcome that writer does not know yet.
//
// Attempt ids are `<writer mark>.<counter>`: the mark drawn once per
// opening from the entropy port (`writerMark`, purpose `store.writer`), the
// counter counted by the opening. Within an opening two attempts never share
// an id, by construction; across openings the marks differ by 128 random
// bits. That an id is not in use is checked, not assumed: against the base's
// list here (`attemptFree`); against the store at the base's version by the
// caller before it prepares, and when an opening takes the store over
// (`attemptUnused`, the next step).
import { chunkKey, chunksOf, headOf, isAttemptId, parseHead } from './rows-format.js'
import type { RowsHead, RowsLoad } from './rows-format.js'
import { RECORD_LIMITS, recordCommitMeasure } from './record-store.js'
import type { RecordChange, RecordCommitResult, RecordRow, RecordStore } from './record-store.js'
import type { Encoded } from './codec.js'
import type { Entropy } from './entropy.js'
import type { Dec } from './state.js'

/** What a writer holds from its last load or commit. */
export interface RowsBase {
  readonly version: string
  /** the chunk texts under that version, in order */
  readonly chunks: readonly string[]
  readonly head: RowsHead
}

/** The base of a stock just loaded. */
export function baseOf (load: Extract<RowsLoad, { kind: 'loaded' }>): RowsBase {
  return Object.freeze({ version: load.version, chunks: Object.freeze([...load.chunks]), head: load.head })
}

/** What the attempt rules need of a base, in either row format: its token and the attempts its head lists. */
export interface AttemptBase {
  readonly version: string
  readonly head: { readonly attempts: readonly string[] }
}

/** How many attempts a head lists at most. A write that would list more is refused; no id is displaced for room. */
export const ATTEMPTS_MAX = 64

const WRITER = /^[A-Za-z0-9_-]{1,64}$/ // no '.': the mark ends at the first one

/** A writer mark for one opening: 16 bytes of the entropy port, hex. Drawn by the caller, once per opening. */
export function writerMark (entropy: Entropy): string {
  const b = entropy.bytes('store.writer', 16)
  let out = ''
  for (const x of b) out += x.toString(16).padStart(2, '0')
  return out
}

/** The attempt id of the `counter`-th attempt of the opening with mark `writer`. */
export function attemptId (writer: string, counter: number): string {
  if (typeof writer !== 'string' || !WRITER.test(writer)) throw new TypeError('rows: a writer mark is 1 to 64 of A-Z a-z 0-9 _ -')
  if (!Number.isSafeInteger(counter) || counter < 0) throw new TypeError('rows: an attempt counter is a non-negative safe integer')
  const id = `${writer}.${counter}`
  if (!isAttemptId(id)) throw new TypeError('rows: the attempt id would be no key part')
  return id
}

/** The writer mark of an attempt id, or null where it has none. */
export function writerOf (id: string): string | null {
  const dot = id.indexOf('.')
  if (dot < 1) return null
  const mark = id.slice(0, dot)
  return WRITER.test(mark) && /^(0|[1-9][0-9]*)$/.test(id.slice(dot + 1)) ? mark : null
}

/** The key of an attempt's row. */
export const attemptKey = (id: string): string => `a/${id}`

/** Whether `id` is not listed in the base's head. The store is asked at the base's version by `attemptUnused`. */
export function attemptFree (base: AttemptBase, id: string): boolean {
  return !base.head.attempts.includes(id)
}

/** What tells whether a commit of unknown outcome landed: its attempt, its commitSeq and the token it was made on. */
export interface RowsProof {
  readonly attempt: string
  readonly commitSeq: Dec
  readonly base: string
}

export interface RowsWriteInput {
  readonly records: RecordStore
  readonly base: RowsBase
  /** the new state's canonical text (`encodeKeeping(next)`) */
  readonly encoded: Encoded
  /** the codec and commitSeq of the state `encoded` holds; a reader refuses a head that differs from the content */
  readonly codec: number
  readonly commitSeq: Dec
  /** a fresh id (`attemptId`), not in the base's list */
  readonly attempt: string
  /** ids of the base's list whose outcome this caller knows and owns (`settledOwn`, `orphanedAttempts`): their rows go */
  readonly settled: readonly string[]
  /** rows appended in the same commit; areas `l/` and `t/` only. No engine hook exists: for an internal test */
  readonly extra?: { readonly add?: readonly RecordRow[] }
  readonly subtle?: SubtleCrypto
}

export type RowsWritePrepared =
  | {
    readonly ok: true
    /** starts the adapter's commit; nothing else */
    readonly call: () => Promise<RecordCommitResult>
    readonly proof: RowsProof
    /** the base of the following write, once `call` answered `ok` with `version` */
    readonly next: (version: string) => RowsBase
    readonly bytes: number
    readonly rows: number
  }
  /** over RECORD_LIMITS: no adapter call can carry it */
  | { readonly ok: false, readonly reason: 'capacity', readonly bytes: number, readonly rows: number }
  /** the head would list more than ATTEMPTS_MAX attempts */
  | { readonly ok: false, readonly reason: 'attempts', readonly listed: number }

const EXTRA_AREAS = ['l/', 't/'] as const

/**
 * Prepare one write on `base` (see the header). Every malformed input is a
 * TypeError (a programming fault): an attempt id that is listed already or
 * is no key part, a settled id the base does not list, an extra row outside
 * `l/` and `t/`, a request `recordCommitMeasure` refuses (every malformed one,
 * whatever its size). A request over capacity is the result `capacity`. Nothing is
 * read from or written to the store here.
 */
export async function prepareRowsWrite (input: RowsWriteInput): Promise<RowsWritePrepared> {
  // copy everything before the first wait (build rule 6)
  const records = input.records
  const commit = records.commit
  if (typeof commit !== 'function') throw new TypeError('rows: the store has no commit')
  const base = input.base
  const version = base.version, baseChunks = [...base.chunks], listed = [...base.head.attempts], rev = base.head.rev.s
  const text = input.encoded.text
  const codec = input.codec, commitSeq = input.commitSeq, attempt = input.attempt, subtle = input.subtle
  const settled = [...input.settled]
  const extra = [...(input.extra?.add ?? [])].map((r) => ({ key: r.key, value: r.value }))

  if (typeof version !== 'string') throw new TypeError('rows: a base has a token')
  if (rev !== 1) throw new TypeError('rows: the test format writes revision 1 only')
  if (!isAttemptId(attempt)) throw new TypeError('rows: an attempt id is a key part')
  if (!attemptFree(base, attempt)) throw new TypeError(`rows: the attempt ${attempt} is listed already`)
  const settledSet = new Set(settled)
  if (settledSet.size !== settled.length) throw new TypeError('rows: a settled id stands twice')
  for (const id of settled) if (!listed.includes(id)) throw new TypeError(`rows: the settled id ${String(id)} is not in the base's list`)
  for (const r of extra) {
    if (typeof r.key !== 'string' || !EXTRA_AREAS.some((a) => r.key.startsWith(a))) throw new TypeError(`rows: an extra row is in l/ or t/ only, not ${String(r.key)}`)
  }
  const attempts = [...listed.filter((id) => !settledSet.has(id)), attempt]
  if (attempts.length > ATTEMPTS_MAX) return { ok: false, reason: 'attempts', listed: attempts.length }

  const chunks = chunksOf(text)
  const put: RecordRow[] = []
  for (let i = 0; i < chunks.length; i++) if (chunks[i] !== baseChunks[i]) put.push({ key: chunkKey(rev, i), value: chunks[i] })
  const del: string[] = []
  for (let i = chunks.length; i < baseChunks.length; i++) del.push(chunkKey(rev, i))
  for (const id of settled) del.push(attemptKey(id))
  const head = await headOf(text, codec, commitSeq, attempts, subtle)
  const change: RecordChange = { kind: 'write', head, put, add: [{ key: attemptKey(attempt), value: '' }, ...extra], del }

  // the port's own check of the whole request, which throws for every refusal but capacity, told apart as a result:
  // `recordCommitRequest` is this measure and the two limits, so nothing is left for it to refuse
  const size = recordCommitMeasure(version, change)
  if (size.bytes > RECORD_LIMITS.commitBytes || size.rows > RECORD_LIMITS.commitRows) return { ok: false, reason: 'capacity', bytes: size.bytes, rows: size.rows }

  const parsed = parseHead(head)
  if (!parsed.ok) throw new TypeError(`rows: the head written would be refused: ${parsed.why}`)
  const nextChunks = Object.freeze(chunks)
  const proof: RowsProof = Object.freeze({ attempt, commitSeq, base: version })
  return {
    ok: true,
    call: () => commit.call(records, version, change),
    proof,
    next: (v: string) => Object.freeze({ version: v, chunks: nextChunks, head: parsed.head }),
    bytes: size.bytes,
    rows: size.rows,
  }
}
