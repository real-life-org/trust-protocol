// rows-envelope — the value of a row of the logical rows TEST format (rows-logical.ts), and the table of the rows
// that stand. Private: in no entry point.
//
// A value is one text: a header, one line break, the row's text exactly as the cut gives it (for a fragment, the
// fragment). The header is the canonical JSON of `[path, id]`: `path` as the cut encodes it (rows-key.ts
// `addressText`), `id` the attempt id of the commit that wrote the row (rows-write.ts). JSON writes a line break in a
// text as an escape, so the first line break ends the header, and the text needs no escaping: it is framed.
//
// Size. A fragment's text has at most FRAGMENT_BYTES (rows-cut.ts), a value at most RECORD_LIMITS.valueBytes; what
// lies between is the header's, line break included: HEADER_BYTES, 64 KiB. Neither the cut nor the codec bounds a
// path (a key segment is any text), so this format does, by PATH_BYTES: the bytes of `pathText`, the path alone. The
// attempt id and the fragment coordinates change over the life of an entry (a later commit, another writer, a text
// that grows into fragments), so the bound does not look at them; the header keeps a fixed room for the largest the
// format can write (ENVELOPE_RESERVE). An entry whose path is over the bound is refused before the store is called
// (`store-capacity`), always; one within it is never refused for its path, and every row the cut makes of it fits a
// value.
import { jcs } from './core.js'
import { RECORD_LIMITS, recordTextBytes } from './record-store.js'
import { FRAGMENT_BYTES, pathText } from './rows-cut.js'
import type { Row, RowPath } from './rows-cut.js'
import { ATTEMPT_ID_MAX, isAttemptId } from './rows-format.js'
import { addressText } from './rows-key.js'

/** The most bytes of UTF-8 a header has, its line break included. */
export const HEADER_BYTES = RECORD_LIMITS.valueBytes - FRAGMENT_BYTES

const COORDINATE = String(Number.MAX_SAFE_INTEGER).length
/**
 * What a header has at most beside its path, `[[<path>,<i>,<n>],"<id>"]` and the line break: 280 bytes.
 *
 *   the frame         `[` `,` `]` and the line break                                        4
 *   the id            ATTEMPT_ID_MAX characters of ASCII that JSON does not escape, quoted  238 + 2
 *   the coordinates   `[` `,` `,` `]` and two whole numbers up to the largest safe integer  4 + 2 * 16
 */
export const ENVELOPE_RESERVE = 4 + (ATTEMPT_ID_MAX + 2) + (4 + 2 * COORDINATE)
/** The most bytes of UTF-8 the path of a row has, as `pathText` writes it: 65,256. */
export const PATH_BYTES = HEADER_BYTES - ENVELOPE_RESERVE

/** The one judgement of a path's size, for writing and reading. */
const pathFits = (path: RowPath): boolean => recordTextBytes(pathText(path)) <= PATH_BYTES

const headerText = (address: string, id: string): string => `[${address},${jcs(id)}]`

/** The value of a row and the text of its address, or null where its path is over PATH_BYTES. What it returns,
 *  `readEnvelope` reads. */
export function envelopeOf (row: Row, id: string): { readonly address: string, readonly value: string } | null {
  if (!pathFits(row.path)) return null
  const address = addressText(row)
  const value = `${headerText(address, id)}\n${row.text}`
  if (readEnvelope(value) === null) throw new TypeError('logical: the envelope written would be refused')
  return { address, value }
}

/** What a value says: the row of the cut, the text of its address, the id of the commit that wrote it. */
export interface Envelope { readonly address: string, readonly row: Row, readonly id: string }

const isSegments = (x: unknown): x is string[] => Array.isArray(x) && x.length >= 1 && x.every((s) => typeof s === 'string')

/**
 * The envelope of a value, or null where it is none: no line break, a header that is not the canonical
 * JSON of a path (or a fragment's coordinates) and an attempt id and nothing else, a path over PATH_BYTES. The row's
 * text is not judged here (rows-cut.ts `join` judges it), nor are the coordinates beyond being whole numbers.
 */
export function readEnvelope (value: string): Envelope | null {
  const end = value.indexOf('\n')
  if (end < 0) return null
  const header = value.slice(0, end)
  let h: unknown
  try { h = JSON.parse(header) } catch { return null }
  if (!Array.isArray(h) || h.length !== 2) return null
  const [at, id] = h as unknown[]
  if (!isAttemptId(id) || !Array.isArray(at)) return null
  const text = value.slice(end + 1)
  let row: Row
  if (isSegments(at)) row = { path: { tag: at[0], key: at.slice(1) }, text }
  else {
    const [path, i, n] = at as unknown[]
    if (at.length !== 3 || !isSegments(path) || !Number.isSafeInteger(i) || !Number.isSafeInteger(n)) return null
    row = { path: { tag: path[0], key: path.slice(1) }, frag: { i: i as number, n: n as number }, text }
  }
  // the one encoding: a path has one address text, so two rows of one path are found by it
  let address: string
  try {
    if (!pathFits(row.path)) return null
    address = addressText(row)
  } catch { return null } // text that is not well-formed has no encoding
  return headerText(address, id) === header ? { address, row, id } : null
}

/** Where a row stands: the key it was read or written at, and the id of the commit that wrote it. */
export interface RowPlace { readonly key: string, readonly id: string }

/** What one commit changes in the table. */
export interface TableChange { readonly set: ReadonlyArray<readonly [address: string, place: RowPlace]>, readonly gone: readonly string[] }

/** The rows of a stock under one token, by the text of their address: made by a load or a create, moved on by each
 *  own commit that answered `ok` (`apply`, once, in place: a table of 13,000 rows is not copied per commit). */
export class RowTable {
  readonly #rows = new Map<string, RowPlace>()
  get size (): number { return this.#rows.size }
  get (address: string): RowPlace | undefined { return this.#rows.get(address) }
  /** Adds a row of a stock being read or created; false where the address stands already. */
  add (address: string, place: RowPlace): boolean {
    if (this.#rows.has(address)) return false
    this.#rows.set(address, place)
    return true
  }
  apply (change: TableChange): void {
    for (const a of change.gone) this.#rows.delete(a)
    for (const [a, p] of change.set) this.#rows.set(a, p)
  }
}
