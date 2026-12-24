// rows-tree — the tree over the state rows of the logical rows TEST format (rows-logical.ts): one hash, the root, for
// the set of the pairs (row key, row id) of the family `r`. Private: in no entry point. Pure: it knows no store, no
// head and no envelope; a caller gives it pairs and gets a root.
//
// THE SHAPE is a function of the set of pairs alone, whatever way the tree came to hold it:
//
//   - the top is always split by the first byte of `<h>`, the last segment of a key (rows-key.ts `r/<k>/<h>`): 256
//     children. The group `<k>` places nothing;
//   - below the top a node is a leaf exactly when it holds at most LEAF_PAIRS pairs; else it is split by the next four
//     bits of `<h>`: 16 children. One number for splitting and for merging, no margin between them;
//   - `<h>` has 24 bytes. A node that has used all of them is a leaf whatever it holds: only keys that agree in the
//     whole of `<h>` and differ in their group come there, which no derivation gives, but a damaged stock may.
//
// Four bits and not a byte: the children of the top fill at the same rate and so split almost together, near 65,000
// rows, and a byte would make 256 children of about one pair each out of every one of them. At 90,000 rows a build
// forms some 4,400 digests; split by a byte it would form some 49,000 (test/measure-rows-tree.mjs).
//
// THE ENCODING, all of it. Each hash is one SHA-256 over
//
//   a leaf   the byte 0, then for each pair in the order of the keys (by code unit, the port's order)
//            `<length of key>:<key><length of id>:<id>`, the lengths in decimal; keys and ids are ASCII (rows-key.ts
//            `isRowKey`, rows-format.ts `isAttemptId`), so a length is one of bytes
//   a node   the byte 1, then the 32 bytes of each child's hash, in the order of the children, none left out
//
// and the hash of a leaf without a pair is 32 bytes 0, with no digest formed. The root is the hash of the top, a node
// always, so the empty tree has a root like any other. Its text is base64url without padding, 43 characters. The first
// byte tells a leaf from a node, and the lengths tell where a key ends, so no input is that of two different sets.
//
// WHAT IT BINDS: which rows stand, and for each the commit that wrote it (an id names one written text under a key,
// rows-logical.ts). There is no hash per row, and none over a row's text.
//
// SHA-256 is WebCrypto's. The library's own synchronous one (sha256.ts) stays confined to its one use: over the same
// inputs of a build it took 25 ms where WebCrypto took 1.5 at 13,000 rows, and 69 where it took 30 at 90,000 (Node 24,
// medians; test/measure-rows-tree.mjs), and nothing here has to be synchronous.
import { b64uOf } from './core.js'
import { InfraError } from './results.js'
import { isAttemptId } from './rows-format.js'
import { isRowKey } from './rows-key.js'

/** The most pairs a leaf holds. */
export const LEAF_PAIRS = 256

/** A row as the tree binds it: its key and the id of the commit that wrote it. */
export interface RowPair { readonly key: string, readonly id: string }

/** What a commit changes: the pairs it writes, over the ones that stand under their keys or new, and the keys of the rows
 *  it deletes. */
export interface PairChange { readonly set: readonly RowPair[], readonly del: readonly string[] }

const ROOT = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
/** Whether `x` has the form of a root: the one base64url spelling of 32 bytes. */
export const isTreeRoot = (x: unknown): x is string => typeof x === 'string' && x.length === 43 && ROOT.test(x)

interface Leaf { readonly hash: Uint8Array, readonly size: number, /** in key order */ readonly pairs: readonly RowPair[] }
interface Inner { readonly hash: Uint8Array, readonly size: number, readonly children: readonly TreeNode[] }
type TreeNode = Leaf | Inner

const HASH_BYTES = 32
/** The number of four-bit digits in `<h>`. A node's depth is the number of digits its place has used. */
const DIGITS = 48
const EMPTY: Leaf = Object.freeze({ hash: new Uint8Array(HASH_BYTES), size: 0, pairs: Object.freeze([]) })

/** The one judgement of the form of what comes in, before anything is split, looked up or hashed: so whether a key or an
 *  id is refused depends on it alone and never on the shape. Below it every key has its 32 characters of `<h>`. */
function checkKey (key: unknown): void { if (!isRowKey(key)) throw new TypeError('rows-tree: a key that is no row key') }
function checkPairs (pairs: readonly RowPair[]): void {
  for (const { key, id } of pairs) {
    checkKey(key)
    if (!isAttemptId(id)) throw new TypeError('rows-tree: an id that is no id of a commit')
  }
}

/** the six bits of each character of base64url, by its code */
const SIX_BITS = new Uint8Array(128)
for (const [i, c] of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'].entries()) SIX_BITS[c.charCodeAt(0)] = i

/** The six bits of the character of a key at `at`. */
const sixAt = (key: string, at: number): number => SIX_BITS[key.charCodeAt(at)]

/** The four bits of `<h>` at digit `i`. */
function digitAt (key: string, i: number): number {
  const from = key.lastIndexOf('/') + 1 + Math.floor(i * 4 / 6), used = i * 4 % 6
  return used === 4 ? ((sixAt(key, from) & 3) << 2) | (sixAt(key, from + 1) >> 4) : (sixAt(key, from) >> (2 - used)) & 15
}

/** The child of a node of depth `depth` a key belongs to: two digits at the top, one below it. */
const childOf = (key: string, depth: number): number => (depth === 0 ? digitAt(key, 0) * 16 + digitAt(key, 1) : digitAt(key, depth))
const widthAt = (depth: number): number => (depth === 0 ? 256 : 16)
const below = (depth: number): number => (depth === 0 ? 2 : depth + 1)
/** The one rule for the shape. */
const isLeafOf = (size: number, depth: number): boolean => depth > 0 && (size <= LEAF_PAIRS || depth === DIGITS)

/** The items of a node, for each child its own. */
function split<X> (items: Iterable<X>, keyOf: (x: X) => string, depth: number): X[][] {
  const out: X[][] = Array.from({ length: widthAt(depth) }, () => [])
  for (const x of items) out[childOf(keyOf(x), depth)].push(x)
  return out
}

/** `pairs` in key order; a key that stands twice is a TypeError. */
function inOrder (pairs: readonly RowPair[]): readonly RowPair[] {
  const sorted = [...pairs].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  for (let i = 1; i < sorted.length; i++) if (sorted[i - 1].key === sorted[i].key) throw new TypeError('rows-tree: a key stands twice')
  return sorted
}

const te = new TextEncoder()

/** Everything that hashes, over the caller's WebCrypto. */
class Hasher {
  readonly #subtle: SubtleCrypto
  constructor (subtle: SubtleCrypto) { this.#subtle = subtle }

  /**
   * The one digest, and the one place that maps its failure, for a load and for every writer: `key-provider`, the code the
   * failing HMAC of a row key has (rows-key.ts). It is the same WebCrypto in the same calls, so a host meets one
   * answer to one cause. Not `store-read` or `store-commit`: the store did what it was asked, or was not asked yet;
   * and never damage: nothing was found about the rows.
   */
  async #sha (bytes: Uint8Array): Promise<Uint8Array> {
    try { return new Uint8Array(await this.#subtle.digest('SHA-256', bytes)) } catch (e) {
      throw new InfraError('key-provider', 'logical: a digest of the tree over the rows failed', { cause: e })
    }
  }

  async leaf (of: readonly RowPair[]): Promise<Leaf> {
    if (of.length === 0) return EMPTY
    // a load gives its pairs in key order: sorted only where they are not
    let pairs = of
    for (let i = 1; i < of.length; i++) if (!(of[i - 1].key < of[i].key)) { pairs = inOrder(of); break }
    let text = '\u0000'
    for (const { key, id } of pairs) text += `${key.length}:${key}${id.length}:${id}`
    return { hash: await this.#sha(te.encode(text)), size: pairs.length, pairs }
  }

  async inner (children: readonly TreeNode[]): Promise<Inner> {
    const bytes = new Uint8Array(1 + children.length * HASH_BYTES)
    bytes[0] = 1
    let size = 0
    for (const [i, c] of children.entries()) { bytes.set(c.hash, 1 + i * HASH_BYTES); size += c.size }
    return { hash: await this.#sha(bytes), size, children }
  }

  /** The node of depth `depth` over `pairs`. */
  async build (pairs: readonly RowPair[], depth: number): Promise<TreeNode> {
    if (isLeafOf(pairs.length, depth)) return this.leaf(pairs)
    return this.inner(await Promise.all(split(pairs, (p) => p.key, depth).map((of) => this.build(of, below(depth)))))
  }

  /** The node `node` after a change of keys that all belong to it: the untouched children are the very objects. */
  async update (node: TreeNode, set: readonly RowPair[], del: readonly string[], depth: number): Promise<TreeNode> {
    if (set.length === 0 && del.length === 0) return node
    if ('pairs' in node) {
      const held = new Map(node.pairs.map((p) => [p.key, p]))
      for (const key of del) if (!held.delete(key)) throw new TypeError('rows-tree: a pair to delete that does not stand')
      for (const p of set) held.set(p.key, p)
      return this.build([...held.values()], depth)
    }
    const sets = split(set, (p) => p.key, depth), dels = split(del, (key) => key, depth)
    const children = await Promise.all(node.children.map((c, i) => this.update(c, sets[i], dels[i], below(depth))))
    if (isLeafOf(children.reduce((n, c) => n + c.size, 0), depth)) return this.leaf(children.flatMap(pairsOf))
    return this.inner(children)
  }
}

const pairsOf = (node: TreeNode): readonly RowPair[] => ('pairs' in node ? node.pairs : node.children.flatMap(pairsOf))

/** The tree over one set of pairs. It never changes: `after` gives another one, which shares every node the change does
 *  not touch, so a tree made for a commit is dropped with it. */
export class RowTree {
  readonly #hasher: Hasher
  readonly #top: TreeNode
  /** the root's text */
  readonly root: string
  private constructor (hasher: Hasher, top: TreeNode) { this.#hasher = hasher; this.#top = top; this.root = b64uOf(top.hash) }

  /** the number of pairs */
  get size (): number { return this.#top.size }

  /** The tree over `pairs`, in any order. A key that is no row key, an id that is no id of a commit, or a key twice is a
   *  TypeError; the forms are judged first. */
  static async of (pairs: Iterable<RowPair>, subtle: SubtleCrypto): Promise<RowTree> {
    const all = [...pairs]
    checkPairs(all)
    const hasher = new Hasher(subtle)
    return new RowTree(hasher, await hasher.build(all, 0))
  }

  /** The tree after a change: its root is that of `RowTree.of` over the pairs that then stand. The forms are judged as
   *  in `of`, of the keys deleted too; a key deleted that does not stand, or named twice in the change, is a TypeError
   *  as well. This tree stays as it is. */
  async after (change: PairChange): Promise<RowTree> {
    const { set, del } = change
    checkPairs(set)
    for (const key of del) checkKey(key)
    if (new Set([...del, ...set.map((p) => p.key)]).size !== set.length + del.length) throw new TypeError('rows-tree: a change names a key twice')
    return new RowTree(this.#hasher, await this.#hasher.update(this.#top, set, del, 0))
  }
}

/** The root over `pairs`, from scratch. */
export const rootOf = async (pairs: Iterable<RowPair>, subtle: SubtleCrypto): Promise<string> => (await RowTree.of(pairs, subtle)).root
