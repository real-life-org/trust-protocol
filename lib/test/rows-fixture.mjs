// rows-fixture: prepared stocks of the test format (src/rows-format.ts) for
// tests. No write path of the library exists yet; these are ordinary raw
// commits through the port, so a test can also build stocks the format would
// never write.
import { jcs } from '../dist/core.js'
import { ROWS_LOCK, chunkKey, chunksOf, headOf } from '../dist/rows-format.js'

/** The rows of `chunks` under revision 1, from `first` on. */
export const chunkRows = (chunks, first = 0) => chunks.map((value, i) => ({ key: chunkKey(1, first + i), value }))

/** A state as a stock of the test format on an empty store: one `create` with head, chunks and the lock. */
export async function seedRows (records, state) {
  const text = jcs(state)
  const head = await headOf(text, state.codec, state.commitSeq, [])
  const r = await records.commit(null, { kind: 'create', head, lock: ROWS_LOCK, put: chunkRows(chunksOf(text)) })
  if (!r.ok) throw new Error(`seedRows: ${r.reason}`)
  return { version: r.version, text, head, chunks: chunksOf(text) }
}

/** A raw `write` over a records stock through `conn` (a second connection): head and rows as given. */
export async function rewrite (conn, { head, put = [], del = [] }) {
  const top = await conn.readHead()
  if (top.kind !== 'records') throw new Error(`rewrite: a ${top.kind} stock`)
  const r = await conn.commit(top.version, { kind: 'write', head: head ?? top.head, put, del })
  if (!r.ok) throw new Error(`rewrite: ${r.reason}`)
  return r.version
}

/** A padded state-like object whose canonical text has about `bytes` bytes of ASCII. */
export const padded = (bytes, commitSeq = '7', codec = 15) => ({ codec, commitSeq, pad: 'x'.repeat(Math.max(0, bytes - 50)) })
