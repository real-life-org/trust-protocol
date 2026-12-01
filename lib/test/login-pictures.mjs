// Shared by the login tests: small pictures of the three kinds a login
// carries, as data URIs, and the parts to build broken ones from.
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
/** a WebP of 8 x 8 (the profile vector's picture) */
export const WEBP = JSON.parse(readFileSync(join(here, '..', '..', 'vectors', 'profile.json'), 'utf8')).inputs.body.image

export const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
/** one PNG chunk: length, type, data, and four bytes in the place of the CRC (the readers do not compute it) */
export const chunk = (type, data = []) => [...u32(data.length), ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0]
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
export const ihdr = (width, height) => chunk('IHDR', [...u32(width), ...u32(height), 8, 6, 0, 0, 0])
/** the bytes of a PNG from its chunks */
export const pngBytes = (...chunks) => Uint8Array.from([...PNG_SIGNATURE, ...chunks.flat()])
/** a PNG of the given size: IHDR, one IDAT, IEND */
export const png = (width = 8, height = 8) => `data:image/png;base64,${b64(pngBytes(ihdr(width, height), chunk('IDAT', [1, 2, 3]), chunk('IEND')))}`
export const PNG = png()

/** a JPEG header of the given size: SOI, one SOF0 with one component, SOS */
export const jpegBytes = (width = 8, height = 8) => Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00, 0xff, 0xda, 0x00, 0x02])
export const jpeg = (width = 8, height = 8) => `data:image/jpeg;base64,${b64(jpegBytes(width, height))}`
export const JPEG = jpeg()
