// A base58btc multikey, read once for every DID method that carries one: which key it is, `other` for a key type this
// library does not read, null where it is no multikey. A known type with a key of another length is no multikey: it is
// broken, not unsupported.
import { fromBase58 } from './core.js'

export type ReadMultikey = { kind: 'ed' | 'x', raw: Uint8Array } | { kind: 'other' }

export function readMultikey (value: string): ReadMultikey | null {
  const bytes = value[0] === 'z' ? fromBase58(value.slice(1)) : null
  if (!bytes || bytes.length < 3) return null
  const kind = bytes[1] !== 0x01 ? null : bytes[0] === 0xed ? 'ed' : bytes[0] === 0xec ? 'x' : null
  if (kind === null) return { kind: 'other' }
  return bytes.length === 34 ? { kind, raw: bytes.subarray(2) } : null
}
