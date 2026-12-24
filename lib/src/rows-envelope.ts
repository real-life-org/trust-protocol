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
// path (a key segment is any text), so this format does: an entry whose header is larger is refused before the store
// is called (`store-capacity`), whatever the size of its text, so that no entry that could be written small is
// refused once it grows. With that bound every row the cut makes fits a value.
import { jcs } from './core.js'
import { RECORD_LIMITS, recordTextBytes } from './record-store.js'
import { FRAGMENT_BYTES } from './rows-cut.js'
import type { Row } from './rows-cut.js'
import { isAttemptId } from './rows-format.js'
import { addressText } from './rows-key.js'

/** The most bytes of UTF-8 a header has, its line break included. */
export const HEADER_BYTES = RECORD_LIMITS.valueBytes - FRAGMENT_BYTES

const headerText = (address: string, id: string): string => `[${address},${jcs(id)}]`

/** The value of a row, or null where its header would be over HEADER_BYTES. What it returns, `readEnvelope` reads. */
export function envelopeOf (address: string, id: string, text: string): string | null {
  const header = headerText(address, id)
  if (recordTextBytes(header) + 1 > HEADER_BYTES) return null
  const value = `${header}\n${text}`
  if (readEnvelope(value) === null) throw new TypeError('logical: the envelope written would be refused')
  return value
}

/** What a value says: the row of the cut, the text of its address, the id of the commit that wrote it. */
export interface Envelope { readonly address: string, readonly row: Row, readonly id: string }

const isSegments = (x: unknown): x is string[] => Array.isArray(x) && x.length >= 1 && x.every((s) => typeof s === 'string')

/**
 * The envelope of a value, or null where it is none: no line break, a header over HEADER_BYTES, one that is not the
 * canonical JSON of a path (or a fragment's coordinates) and an attempt id and nothing else. The row's text is not
 * judged here (rows-cut.ts `join` judges it), nor are the coordinates beyond being whole numbers.
 */
export function readEnvelope (value: string): Envelope | null {
  const end = value.indexOf('\n')
  if (end < 0) return null
  const header = value.slice(0, end)
  if (recordTextBytes(header) + 1 > HEADER_BYTES) return null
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
  try { address = addressText(row) } catch { return null } // text that is not well-formed has no encoding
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
