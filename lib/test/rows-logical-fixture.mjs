// rows-logical-fixture — row keys and envelopes of the logical rows test format for tests, formed apart from the
// library: the derivation with node:crypto and the texts with JSON.stringify, so that a test that names a row by
// `key(...)` or writes one by `envelope(...)` also holds the library to the format (rows-key.ts, rows-envelope.ts).
import { createHmac, webcrypto } from 'node:crypto'

/** the row key of the tests, and another one; the raw bytes stand here because these are tests */
export const RAW = new Uint8Array(32).fill(0x4b)
export const OTHER_RAW = new Uint8Array(32).fill(0x4c)
export const hmacKey = (raw, { extractable = false, usages = ['sign'], hash = 'SHA-256' } = {}) => webcrypto.subtle.importKey('raw', raw, { name: 'HMAC', hash }, extractable, usages)
export const rowKey = await hmacKey(RAW)
export const otherRowKey = await hmacKey(OTHER_RAW)
/** the options every entrance of the format takes */
export const under = Object.freeze({ rowKey })

const mac = (raw, input, bytes) => createHmac('sha256', raw).update(input, 'utf8').digest().subarray(0, bytes).toString('base64url')
/** the text of an address: [tag, ...key], or [[tag, ...key], i, n] for a fragment */
export const addressOf = ({ path, frag }) => JSON.stringify(frag === undefined ? [path.tag, ...path.key] : [[path.tag, ...path.key], frag.i, frag.n])
/** the record key of a row of the cut */
export const keyOf = (row, { raw = RAW } = {}) =>
  `r/${mac(raw, `kind:${row.path.tag}`, 6)}/${mac(raw, addressOf(row), 24)}`
export const key = (tag, ...k) => keyOf({ path: { tag, key: k } })
export const checkOf = ({ raw = RAW } = {}) => mac(raw, 'check:row-key/1', 24)

/** the value of a row: its header, a line break, its text */
export const envelope = (row, text, id = 'test.0') => `[${addressOf(row)},${JSON.stringify(id)}]\n${text}`
/** a record row of the format */
export const record = (tag, k, text, id) => ({ key: key(tag, ...k), value: envelope({ path: { tag, key: k } }, text, id) })
/** what a value says, for looking at written rows */
export function opened (value) {
  const end = value.indexOf('\n')
  const [at, id] = JSON.parse(value.slice(0, end))
  const frag = Array.isArray(at[0]) ? { i: at[1], n: at[2] } : undefined
  const [tag, ...k] = frag ? at[0] : at
  return { path: { tag, key: k }, ...(frag ? { frag } : {}), id, text: value.slice(end + 1) }
}

/** the calls of a load of a small stock: the head; one scan of one row in each of the three gaps around the families `a`
 *  and `r`; the rows of `a`; the rows of `r` */
export const LOAD = Object.freeze(['readHead', 'scan', 'scan', 'scan', 'scan', 'scan'])

/** Head, token and every row of a stock, attempts included, read through `conn`. */
export async function contentsOf (conn) {
  const top = await conn.readHead()
  const rows = []
  let after
  for (;;) {
    const p = await conn.scan(after === undefined ? { from: '-', limit: 500 } : { from: '-', after, limit: 500 })
    rows.push(...p.rows)
    if (!p.more) break
    after = p.rows[p.rows.length - 1].key
  }
  return { kind: top.kind, version: top.version, head: top.head ?? null, rows }
}
