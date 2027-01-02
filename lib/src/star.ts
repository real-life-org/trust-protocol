// star — star@2, the blinded star with its 5.2a chunks (Trust Layer 0.31
// §5.1–5.2a, task star/0.2): the pure wire constructions over a raw
// X25519 shared secret (lib Stage 2, PR 4b). The holder's trust module
// (trust/star.ts) builds and receives through these. Byte-compatible with
// the star of vectors/visibility.json (vectors3.test.mjs).
//
//   k     = HKDF(X25519(pairX_sender, pairX_recipient),
//                "rltp/visibility/blind/star/" || senderPair || "/" || recipientPair || "/" || salt)   (5160)
//   entry = HMAC(k, anchor bytes)                                                                       (5010)
//   chunk = { body: { type: "star@2", salt, seq, last, blinded }, proof: { mac: HMAC(k, JCS(body)) } } (5070, 5080)
//
// The union of entries is deduplicated (5050), padded with random values
// of the same form to the next positive multiple of 256, sorted once and
// sliced into chunks of at most 1024 entries (5200, 5220). A star goes to
// every contact at once and an envelope is as long as what it carries:
// without the padding its length would tell a carrier the number of
// contacts, the same at every account of one person, and so which
// accounts are one person's. Here the library departs from 5040, by which
// the union is exactly the deliverable set; a recipient takes a padded
// star as any other, for an entry it does not recognize is a contact it
// does not know. What stays visible is the step.
import { jcs, makeValidator } from './core.js'
import { SCHEMAS } from './schemas.js'
import { hkdf, platformSubtle } from './crypto.js'
import { macKey, macU, macUBy } from './anchor.js'
import { paddedTo } from './padding.js'

const VAL = makeValidator(SCHEMAS)

/** At most this many entries per chunk (5200). */
export const STAR_CHUNK = 1024
/** The entries of a star are padded to a positive multiple of this. */
export const STAR_STEP = 256
/** The Delivery Contract's plaintext limit a chunk's document stays within (5190). */
export const PLAINTEXT_MAX = 65_536

export type StarChunk = { body: { type: 'star@2', salt: string, seq: string, last: boolean, blinded: string[] }, proof: { mac: string } }

/** k of one direction from the pair secret (5160); salt in its wire string form. */
export async function starKeyOf (shared: Uint8Array, sender: string, recipient: string, salt: string, subtle: SubtleCrypto = platformSubtle()): Promise<Uint8Array> {
  if (shared.every((b) => b === 0)) throw new Error('all-zero shared secret (Trust §2.1)')
  return hkdf(shared, `rltp/visibility/blind/star/${sender}/${recipient}/${salt}`, 32, subtle)
}

/** One blinded entry: HMAC(k, anchor) in its u form (5010). */
export const blindAnchor = (k: Uint8Array, anchor: string, subtle?: SubtleCrypto): Promise<string> => macU(k, anchor, subtle)

/** The chunks of one delivery: every anchor once, blinded, padded to the
 *  next positive multiple of STAR_STEP by values from `pad` (32 random
 *  bytes a call, called again where a value collides), sorted once, sliced
 *  by STAR_CHUNK (5010, 5050, 5200, 5220). */
export async function buildStarChunks (k: Uint8Array, salt: string, anchors: Iterable<string>, pad: () => Uint8Array, subtle: SubtleCrypto = platformSubtle()): Promise<StarChunk[]> {
  // the key is imported once for the whole star: an import per anchor is an import per contact and recipient
  const own = new Set(anchors)   // the list as it is at the call, copied before the first await
  const key = await macKey(k, subtle)
  const blinded: string[] = []
  for (const anchor of own) blinded.push(await macUBy(key, anchor, subtle))
  const entries = paddedTo(STAR_STEP, blinded, pad)
  const n = Math.ceil(entries.length / STAR_CHUNK)
  const chunks: StarChunk[] = []
  for (let i = 0; i < n; i++) {
    const body = { type: 'star@2' as const, salt, seq: String(i + 1), last: i === n - 1, blinded: entries.slice(i * STAR_CHUNK, (i + 1) * STAR_CHUNK) }
    chunks.push({ body, proof: { mac: await macUBy(key, jcs(body), subtle) } })
  }
  return chunks
}

/** Is this a schema-valid star@2 chunk (visibility-star.schema.json)? */
export const starChunkOk = (chunk: unknown): boolean =>
  VAL.validate(chunk, SCHEMAS['visibility-star.schema.json']!, SCHEMAS['visibility-star.schema.json']!).length === 0

/** Does the chunk's MAC verify under k (5080)? */
export async function starChunkMacOk (k: Uint8Array, chunk: StarChunk, subtle?: SubtleCrypto): Promise<boolean> {
  return (await macU(k, jcs(chunk.body), subtle)) === chunk.proof.mac
}

/** The assembled union is strictly ascending: sorted and free of
 *  duplicates in one check (5300, 5310). */
export const strictlyAscending = (xs: readonly string[]): boolean => xs.every((x, i) => i === 0 || xs[i - 1]! < x)
