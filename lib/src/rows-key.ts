// rows-key — the row keys of the logical rows TEST format (rows-logical.ts): derived, so that a path is not
// readable from a key. A key stays a stable pseudonym of one row (and, in the grouped form, of its collection), and how
// many rows there are and how large they are stays visible. Private: in no entry point.
//
// The HMAC key ("the row key") is the host's: a non-extractable WebCrypto key for HMAC with SHA-256, handed in at the
// test factory. The library never derives it from the identity (a change of identifier or of the seed's keys must not
// rename every row) and has no default for it. A host whose sealing key can change must not let the row key follow it:
// a stock is written and opened under one row key for its whole life (the check value below).
//
// THE THREE DOMAINS. Everything the row key is asked to authenticate, in one place. No input of one domain is an
// input of another: the first character tells them apart, and a path encoding always begins with `[`.
//
//   `[…`       a path: the cut's one encoding (rows-cut.ts `pathText`, `fragText`), as it stands: the row's key
//   `kind:…`   a collection tag alone: the group of a row's key (KEY_FORM `grouped` only)
//   `check:…`  a fixed text naming how keys are formed: the check value in the head
//
// Keys, `b64u` being base64url without padding, both forms in the alphabet and the length of the port:
//
//   flat     r/<h>         <h> = b64u of the first 24 bytes of HMAC(path): 32 characters
//   grouped  r/<k>/<h>     <k> = b64u of the first 6 bytes of HMAC(kind): 8 characters
//
// The check value covers the form too: a stock written in one form is refused under the other, so that no
// writer mixes them in one stock. A load does not derive, so a row under a key of the other form is not found by it (the
// limits at the head of rows-logical.ts).
import { b64uOf } from './core.js'
import { InfraError } from './results.js'
import type { RowPath } from './rows-cut.js'
import { fragText, pathText } from './rows-cut.js'

export type KeyForm = 'flat' | 'grouped'

/**
 * THE ONE PLACE OF THE CHOICE between the two key forms. Both are built only to be measured against each other in
 * the browser (rows of one collection standing together against rows scattered over the pages of the adapter); the
 * decision follows that measurement, and a later change deletes the other form with this switch, the option
 * `keyForm` of the test factories and the branch in `RowKeys.derive`.
 */
export const KEY_FORM: KeyForm = 'flat'

/** The key prefix of the rows of the cut. */
export const LOGICAL_PREFIX = 'r/'
const ROW_KEY = /^r\/(?:[A-Za-z0-9_-]{8}\/)?[A-Za-z0-9_-]{32}$/
const CHECK = /^[A-Za-z0-9_-]{32}$/
const KEY_BYTES = 24
const KIND_BYTES = 6
/** The fewest bits of a row key: under a short one, a key of a stock could be matched to a guessed path by trying them. */
const ROW_KEY_BITS = 256

/** Whether `key` has the form of a derived row key. Whose key it is, only its derivation tells: no load derives. */
export const isRowKey = (key: string): boolean => ROW_KEY.test(key)
/** Whether `x` has the form of a check value. */
export const isKeyCheck = (x: unknown): x is string => typeof x === 'string' && CHECK.test(x)

/** What names one physical row: a row of the cut, or the address of one. */
export interface Addressed { readonly path: RowPath, readonly frag?: { readonly i: number, readonly n: number } }
/** The one text of an address: the cut's encoding of the path, with the fragment coordinates for a fragment. */
export const addressText = (row: Addressed): string => (row.frag === undefined ? pathText(row.path) : fragText(row.path, row.frag))

/** What a host hands in for the row keys; `keyForm` only for the measurement (KEY_FORM). */
export interface RowKeyOptions {
  /** a non-extractable WebCrypto key for HMAC with SHA-256 of at least 256 bits that may sign; required, there is no
   *  default */
  readonly rowKey: CryptoKey
  readonly keyForm?: KeyForm
}

const te = new TextEncoder()
const refuse = (why: string): never => { throw new TypeError(`logical: ${why}`) }

/** The row key of one opening, judged once when it is made: the one place that derives. */
export class RowKeys {
  readonly #key: CryptoKey
  readonly #form: KeyForm
  readonly #subtle: SubtleCrypto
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
    const form: unknown = options.keyForm ?? KEY_FORM
    if (form !== 'flat' && form !== 'grouped') refuse('a key form is flat or grouped')
    this.#key = key as CryptoKey
    this.#form = form as KeyForm
    this.#subtle = subtle
  }

  async #mac (input: string, bytes: number): Promise<string> {
    let mac: ArrayBuffer
    try { mac = await this.#subtle.sign('HMAC', this.#key, te.encode(input)) } catch (e) { throw new InfraError('key-provider', 'logical: the row key could not be used', { cause: e }) }
    return b64uOf(new Uint8Array(mac, 0, bytes))
  }

  /** The check value of this row key, which every head of a stock written under it carries. One HMAC per opening. */
  async check (): Promise<string> {
    this.#check ??= await this.#mac(`check:row-key/${this.#form}`, KEY_BYTES)
    return this.#check
  }

  /** A text of the length of a derived key that is none (a derived key has no dot), another for each `i`: for
   *  measuring a request before its keys are derived. */
  placeholder (i: number): string {
    return LOGICAL_PREFIX + String(i).padStart(this.#form === 'flat' ? 32 : 41, '.')
  }

  /** The key of a NEW row of the collection `tag` with the address text `address`. A row that stands is never
   *  derived again: it is replaced and deleted under the key it was read at. */
  async derive (tag: string, address: string): Promise<string> {
    const h = await this.#mac(address, KEY_BYTES)
    if (this.#form === 'flat') return LOGICAL_PREFIX + h
    let kind = this.#kinds.get(tag)
    if (kind === undefined) { kind = await this.#mac(`kind:${tag}`, KIND_BYTES); this.#kinds.set(tag, kind) }
    return `${LOGICAL_PREFIX}${kind}/${h}`
  }
}
