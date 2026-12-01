// login/given — what of a person's profile a login carries: the name and
// the picture. One rule for both sides. The wallet writes into a token only
// what this rule takes of the own profile (login/holder.ts, `profileGiven`),
// and a service reads out of a verified token only what this rule takes
// (login/token.ts, `readProfileClaims`). So a name or a picture the wallet
// shows as given is one the service uses, and the other way round.
// Experimental.
//
// The name: text, not empty, at most 64 code points (the bound of the own
// profile, counted as the profile counts it).
//
// The picture, three checks, each of its own:
//   its form      a data URI of one of three kinds, base64 in its one
//                 spelling (RFC 4648, section 4), at most PICTURE_MAX
//                 characters; never a remote address
//   its content   the bytes are a single still picture of the kind named
//                 (JPEG and WebP as profile.ts reads them; PNG here), read
//                 from the header alone, nothing is decoded
//   its size      every dimension the header declares within 1024 x 1024
//                 (for an extended WebP the canvas and the frame)
// A picture that fails one of them is left out; nothing else depends on it.
// (An own profile takes base64 in any spelling that decodes; a picture
// stored in another spelling than the one of RFC 4648 is left out here.)
//
// What a service does with them is its own to hold: the name is put out as
// text only, the picture as a picture only, and an account is found by the
// verified `sub` of the token, never by either (login profile, section 7).
//
// Pure; nothing here throws.

import { isBytes } from '../caller-input.js'
import { PROFILE_LIMITS, imageDimensions, imageWithinBounds, type Dimensions, type ImageDimensions } from '../profile.js'

/** Login profile, section 7: the longest picture, in characters of its data URI. */
export const PICTURE_MAX = 100_000

export type PictureKind = 'webp' | 'png' | 'jpeg'

/**
 * The form of a picture's data URI: one of the three kinds, and base64 in
 * its one spelling (RFC 4648, section 4), so that it decodes to at least
 * one byte and to nothing else: whole groups of four characters, the last
 * one padded where the bytes do not fill it, and no bits left over in a
 * padded group.
 */
const PICTURE = /^data:image\/(webp|png|jpeg);base64,(?:(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)$/

/** The kind a picture's data URI names, where its form is taken (see `PICTURE`, `PICTURE_MAX`); else null. */
export function pictureKind (uri: unknown): PictureKind | null {
  if (typeof uri !== 'string' || uri.length > PICTURE_MAX) return null
  const m = PICTURE.exec(uri)
  return m === null ? null : m[1] as PictureKind
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const u32be = (b: Uint8Array, o: number): number => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0
const typeAt = (b: Uint8Array, o: number): string => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!)

/**
 * PNG (W3C PNG, third edition, 5.2 to 5.6): the signature; then chunks,
 * each within the data (length, type, data, CRC), up to the end. The first
 * is IHDR with 13 bytes and no other is; the last is IEND, empty, and
 * nothing follows it; at least one IDAT lies between. An animation (acTL,
 * fcTL, fdAT) is no single still picture. The dimensions are those of IHDR:
 * the raster as stored, before any orientation a viewer applies (eXIf).
 * The CRCs are not computed and nothing is inflated: this reads what the
 * file declares, as the readers of profile.ts do.
 */
export function pngDimensions (bytes: Uint8Array): Dimensions | null {
  // its own copy, of the length the copy has: nothing the caller's array says or does later counts
  if (!isBytes(bytes)) return null
  let b: Uint8Array
  // an array whose buffer was handed away cannot be copied
  try { b = new Uint8Array(bytes) } catch { return null }
  if (b.length < 8 + 25 + 12 + 12 || PNG_SIGNATURE.some((x, i) => b[i] !== x)) return null
  let size: Dimensions | null = null
  let data = false
  for (let o = 8; ;) {
    if (o + 12 > b.length) return null
    const length = u32be(b, o), type = typeAt(b, o + 4), end = o + 12 + length
    if (length > 0x7fffffff || end > b.length) return null
    if (o === 8) {
      if (type !== 'IHDR' || length !== 13) return null
      size = { width: u32be(b, o + 8), height: u32be(b, o + 12) }
    } else if (type === 'IHDR') return null
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') return null
    if (type === 'IDAT') data = true
    if (type === 'IEND') return length === 0 && end === b.length && data ? size : null
    o = end
  }
}

/** The bytes of base64 text whose form `PICTURE` took. */
function bytesOf (base64: string): Uint8Array | null {
  try {
    const bin = atob(base64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch { return null }
}

/**
 * The dimensions the header of a picture declares, where its form is taken
 * and its bytes are a single still picture of the kind it names; else null.
 */
export function pictureDimensions (uri: unknown): ImageDimensions | null {
  try {
    const kind = pictureKind(uri)
    if (kind === null) return null
    if (kind !== 'png') return imageDimensions(uri as string)
    const bytes = bytesOf((uri as string).slice('data:image/png;base64,'.length))
    return bytes === null ? null : pngDimensions(bytes)
  } catch { return null }
}

/** The one rule for "this picture goes with a login": its form, its content and its size (see the header). */
export function pictureTaken (uri: unknown): uri is string {
  return imageWithinBounds(pictureDimensions(uri))
}

/** The one rule for "this name goes with a login": text, not empty, at most 64 code points. */
export function nameTaken (name: unknown): name is string {
  return typeof name === 'string' && name !== '' && [...name].length <= PROFILE_LIMITS.name
}

/** An own member of an object, read once; undefined where there is none, where it cannot be read, or where
 *  `o` is no plain object. */
export function own (o: unknown, name: string): unknown {
  try {
    return o !== null && typeof o === 'object' && !Array.isArray(o) && Object.hasOwn(o, name) ? (o as Record<string, unknown>)[name] : undefined
  } catch { return undefined }
}

/** What a login carries of a profile. Frozen. */
export interface LoginProfile { readonly name?: string, readonly picture?: string }

/** A name and a picture, each kept only where its rule takes it. Never throws; the result is frozen. */
export function givenOf (name: unknown, picture: unknown): LoginProfile {
  return Object.freeze({
    ...(nameTaken(name) ? { name } : {}),
    ...(pictureTaken(picture) ? { picture } : {}),
  })
}
