// rows-key — the row keys of the logical rows TEST format (rows-logical.ts): derived, so that a path is not
// readable from a key. A key stays a stable pseudonym of one row and shows which rows are of one collection,
// and how many rows there are and how large they are stays visible. Private: in no entry point.
//
// The HMAC key ("the row key") is the host's: a non-extractable WebCrypto key for HMAC with SHA-256, handed in at every
// entrance (rows.ts, rows-logical-testing.ts). The library never derives it from the identity (a change of identifier or of the seed's keys must not
// rename every row) and has no default for it. A host whose sealing key can change must not let the row key follow it:
// a stock is written and opened under one row key for its whole life (the check value below).
//
// THE THREE DOMAINS. Everything the row key is asked to authenticate, in one place. No input of one domain is an
// input of another: the first character tells them apart, and a path encoding always begins with `[`.
//
//   `[…`       a path: the cut's one encoding (rows-cut.ts `pathText`, `fragText`), as it stands: the row's key
//   `kind:…`   a collection tag alone: the group of a row's key
//   `check:…`  a fixed text, CHECK_TEXT: the check value in the head
//
// A key is `r/<k>/<h>`, `b64u` being base64url without padding, in the alphabet and the length of the port:
//
//   <k>   b64u of the first 6 bytes of HMAC(kind): 8 characters. The rows of one collection stand together, so that
//         an act touches few pages of a store that keeps its rows in key order
//   <h>   b64u of the first 24 bytes of HMAC(path): 32 characters
import { b64uOf } from './core.js'
import { InfraError } from './results.js'
import type { RowPath } from './rows-cut.js'
import { fragText, pathText } from './rows-cut.js'

/** The key prefix of the rows of the cut. */
export const LOGICAL_PREFIX = 'r/'
const ROW_KEY = /^r\/[A-Za-z0-9_-]{8}\/[A-Za-z0-9_-]{32}$/
const CHECK = /^[A-Za-z0-9_-]{32}$/
const KEY_BYTES = 24
const KIND_BYTES = 6
/** What the check value is the HMAC of. A change of the derivation of the keys above (the inputs, the lengths, the
 *  form of a key), like a change of the cut or of the envelope, takes the next VERSION of the family `r` in the head
 *  (rows-logical.ts `judgeHead`): a library of the earlier version then refuses the stock as `store-unsupported`
 *  before it compares a check value, and never as another row key or as damage. This text changes with it, so that
 *  two derivations never share a check value. */
const CHECK_TEXT = 'check:row-key/1'
/** The fewest bits of a row key: under a short one, a key of a stock could be matched to a guessed path by trying them. */
const ROW_KEY_BITS = 256

/** Whether `key` has the form of a derived row key. Whose key it is, only its derivation tells: no load derives. */
export const isRowKey = (key: unknown): key is string => typeof key === 'string' && ROW_KEY.test(key)
/** Whether `x` has the form of a check value. */
export const isKeyCheck = (x: unknown): x is string => typeof x === 'string' && CHECK.test(x)

/** A text of the length of a derived key that is none (a derived key has no dot), another for each `i`: for measuring
 *  a request before its keys are derived. */
export const keyPlaceholder = (i: number): string => LOGICAL_PREFIX + String(i).padStart(41, '.')

/** What names one physical row: a row of the cut, or the address of one. */
export interface Addressed { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number } }
/** The one text of an address: the cut's encoding of the path, with the fragment coordinates for a fragment. */
export const addressText = (row: Addressed): string => (row.frag === undefined ? pathText(row.path) : fragText(row.path, row.frag))

/** What a host hands in for the row keys. */
export interface RowKeyOptions {
  /** a non-extractable WebCrypto key for HMAC with SHA-256 of at least 256 bits that may sign; required, there is no
   *  default */
  readonly rowKey: CryptoKey
}

const te = new TextEncoder()
const refuse = (why: string): never => { throw new TypeError(`logical: ${why}`) }

/** The row key of one opening, judged once when it is made: the one place that derives. */
export class RowKeys {
  readonly #key: CryptoKey
  /** the WebCrypto of the opening: the writers hash the tree over the rows (rows-tree.ts) with it too */
  readonly subtle: SubtleCrypto
  /** the groups already derived, by tag: as many as the cut has tags */
  readonly #kinds = new Map<string, string>()
  #check: string | null = null

  /** A missing or unfit key is a TypeError. */
  constructor (options: RowKeyOptions, subtle: SubtleCrypto) {
    const key: unknown = (options as RowKeyOptions | undefined)?.rowKey
    if (key === undefined || key === null) refuse('a row key is required (a non-extractable CryptoKey for HMAC with SHA-256)')
    const { type, extractable, algorithm, usages } = key as CryptoKey
    const alg = algorithm as HmacKeyAlgorithm | undefined
    if (type !== 'secret' || alg?.name !== 'HMAC' || alg.hash?.name !== 'SHA-256' || !Array.isArray(usages) || !usages.includes('sign')) refuse('the row key is no CryptoKey for HMAC with SHA-256 that may sign')
    if (!(alg!.length >= ROW_KEY_BITS)) refuse(`the row key has fewer than ${ROW_KEY_BITS} bits`)
    if (extractable !== false) refuse('the row key must not be extractable')
    this.#key = key as CryptoKey
    this.subtle = subtle
  }

  async #mac (input: string, bytes: number): Promise<string> {
    let mac: ArrayBuffer
    try { mac = await this.subtle.sign('HMAC', this.#key, te.encode(input)) } catch (e) { throw new InfraError('key-provider', 'logical: the row key could not be used', { cause: e }) }
    return b64uOf(new Uint8Array(mac, 0, bytes))
  }

  /** The check value of this row key, which every head of a stock written under it carries. One HMAC per opening. */
  async check (): Promise<string> {
    this.#check ??= await this.#mac(CHECK_TEXT, KEY_BYTES)
    return this.#check
  }

  /** The key of a NEW row of the collection `tag` with the address text `address`. A row that stands is never
   *  derived again: it is replaced and deleted under the key it was read at. */
  async derive (tag: string, address: string): Promise<string> {
    const h = await this.#mac(address, KEY_BYTES)
    let kind = this.#kinds.get(tag)
    if (kind === undefined) { kind = await this.#mac(`kind:${tag}`, KIND_BYTES); this.#kinds.set(tag, kind) }
    return `${LOGICAL_PREFIX}${kind}/${h}`
  }
}
