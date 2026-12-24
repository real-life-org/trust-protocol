// rows-tree-model — the tree over the state rows of the logical rows test format, formed apart from the library: from
// scratch, with node:crypto, by the rule as src/rows-tree.ts states it and in the plainest way (the bytes of `<h>`
// decoded, a filter per child). The tests hold the library's root to it.
import { createHash } from 'node:crypto'

const sha = (bytes) => createHash('sha256').update(bytes).digest()
const EMPTY = Buffer.alloc(32)
/** the hexadecimal digits of the 24 bytes of `<h>` */
const digits = (key) => Buffer.from(key.split('/').at(-1), 'base64url').toString('hex')

const hex = (n, width) => n.toString(16).padStart(width, '0')
function hashOf (pairs, prefix) {
  if (pairs.length === 0) return EMPTY
  if (pairs.length <= 256 || prefix.length === 48) {
    const sorted = [...pairs].sort((a, b) => (a.key < b.key ? -1 : 1))
    return sha(Buffer.from('\u0000' + sorted.map(({ key, id }) => `${key.length}:${key}${id.length}:${id}`).join('')))
  }
  return node(pairs, prefix, 1)
}
function node (pairs, prefix, width) {
  const children = Array.from({ length: 16 ** width }, (_, i) => prefix + hex(i, width))
  return sha(Buffer.concat([Buffer.from([1]), ...children.map((p) => hashOf(pairs.filter(({ key }) => digits(key).startsWith(p)), p))]))
}

/** the root of a set of pairs { key, id }, base64url */
export const modelRoot = (pairs) => node(pairs, '', 2).toString('base64url')
