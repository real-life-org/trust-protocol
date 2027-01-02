// A base58btc multikey, read once for every DID method that carries one: which key it is, `other` for a key type this
// library does not read, null where it is no multikey. A known type with a key of another length is no multikey: it is
// broken, not unsupported.
import { fromBase58, jcs } from './core.js'

export type ReadMultikey = { kind: 'ed' | 'x', raw: Uint8Array } | { kind: 'other' }

export function readMultikey (value: string): ReadMultikey | null {
  const bytes = value[0] === 'z' ? fromBase58(value.slice(1)) : null
  if (!bytes || bytes.length < 3) return null
  const kind = bytes[1] !== 0x01 ? null : bytes[0] === 0xed ? 'ed' : bytes[0] === 0xec ? 'x' : null
  if (kind === null) return { kind: 'other' }
  return bytes.length === 34 ? { kind, raw: bytes.subarray(2) } : null
}

const DEFINES = ['verificationMethod', 'authentication', 'assertionMethod', 'keyAgreement', 'capabilityInvocation', 'capabilityDelegation']
/** Whether a DID document gives one method id two different definitions, in `verificationMethod` or embedded in any
 *  relationship. Which key such an id names is not said, so no reader may choose one. The same definition written
 *  twice, and any number of references, are fine. */
export function contradictsItself (doc: Record<string, unknown>): boolean {
  const seen = new Map<string, string>()
  for (const member of DEFINES) for (const m of Array.isArray(doc[member]) ? doc[member] as unknown[] : []) {
    if (typeof m !== 'object' || m === null || typeof (m as { id?: unknown }).id !== 'string') continue
    const written = (m as { id: string }).id
    const id = written[0] === '#' && typeof doc.id === 'string' ? doc.id + written : written
    const definition = jcs({ ...m, id })
    if ((seen.get(id) ?? definition) !== definition) return true
    seen.set(id, definition)
  }
  return false
}
