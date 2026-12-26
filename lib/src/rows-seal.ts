// rows-seal — what stands for the canonical text of a state where the text itself is not kept (rows-move-logical.ts): its
// length and a SHA-256 over it. Private: in no entry point.
//
// The text is never formed whole, for it is the size of the stock (twice that once a character is not Latin-1): it is
// written in pieces of about PIECE characters, each hashed for itself, and the seal's hash is the SHA-256 of the pieces'
// hashes, one after the other. A piece is well-formed text and its UTF-8 names it, and the pieces, one after the other, are
// the text; so two states of one seal have one canonical text, unless SHA-256 has a collision.
import { jcs } from './core.js'
import { InfraError } from './results.js'

export interface TextSeal {
  /** the length of the canonical text, in UTF-16 units */
  readonly length: number
  /** the SHA-256 over the SHA-256 of each piece, in hexadecimal */
  readonly hash: string
}

const PIECE = 1 << 20
/** How deep a tree is written member by member; what stands below is written by `jcs` in one. The entries of the cut's maps
 *  stand two or three members deep (rows-cut.ts). */
const DEPTH = 3

const te = new TextEncoder()
const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)

/** `jcs(tree)` in parts, for a `tree` that is JSON data already (a decoded or a joined state: plain records and arrays). What
 *  `jcs` refuses beside that is not judged here. */
export function* canonicalParts (tree: unknown, depth: number = DEPTH): Generator<string, void, void> {
  if (depth === 0 || !isRecord(tree)) { yield jcs(tree); return }
  let before = '{'
  for (const k of Object.keys(tree).sort()) {
    yield `${before}${jcs(k)}:`
    yield* canonicalParts(tree[k], depth - 1)
    before = ','
  }
  yield before === '{' ? '{}' : '}'
}

/** The seal of the canonical text of `tree`. A WebCrypto that fails is `key-provider`, as in rows-tree.ts. Each hash is
 *  waited for, so the event loop turns between two pieces. */
export async function sealOf (tree: unknown, subtle: SubtleCrypto): Promise<TextSeal> {
  const sha = async (bytes: Uint8Array): Promise<Uint8Array> => {
    try { return new Uint8Array(await subtle.digest('SHA-256', bytes)) } catch (e) {
      throw new InfraError('key-provider', 'logical: a digest of the canonical text failed', { cause: e })
    }
  }
  const hashes: Uint8Array[] = []
  let parts: string[] = [], size = 0, length = 0
  const piece = async (): Promise<void> => {
    const bytes = te.encode(parts.join(''))
    parts = []
    length += size
    size = 0
    hashes.push(await sha(bytes))
  }
  for (const part of canonicalParts(tree)) {
    parts.push(part)
    size += part.length
    if (size >= PIECE) await piece()
  }
  await piece()
  const all = new Uint8Array(hashes.length * 32)
  for (const [i, h] of hashes.entries()) all.set(h, i * 32)
  return { length, hash: [...await sha(all)].map((b) => b.toString(16).padStart(2, '0')).join('') }
}

export const sameSeal = (a: TextSeal, b: TextSeal): boolean => a.length === b.length && a.hash === b.hash
