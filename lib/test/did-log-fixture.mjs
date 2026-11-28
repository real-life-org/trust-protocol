// Shared by did-log.test.mjs and did-log-scenarios.test.mjs: test keys from
// fixed labels, fixed times, and the flows of a login identifier's log. The
// labels and times are those of the port-experimente test bench
// (src/lab/kennung-log/scenarios.ts), so the logs are the same byte for byte.
import { createHash } from 'node:crypto'
import { edFromSeed } from '../dist/crypto.js'
import { create, rotate } from '../dist/did-log.js'

/** A key pair from a label (test keys; nothing secret). */
export const keyOf = (label) => edFromSeed(new Uint8Array(createHash('sha256').update(`kennung-log test key: ${label}`).digest()))

/** The signing capability of a key pair: its public key and a raw Ed25519 signature. */
export const signerOf = (kp) => ({
  publicKey: kp.pubRaw,
  sign: async (bytes) => new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, kp.priv, bytes)),
})

export const T0 = Date.parse('2026-11-01T10:00:00Z')
export const at = (day) => new Date(T0 + day * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
export const NOW = new Date('2026-11-20T00:00:00Z')

/** A person's identifier as one device holds it: the profile, the log, the
 *  key the head committed to, and the authentication key of the head.
 *  `write` is `create`, or `createUnchecked` for a log `verify` refuses. */
export async function genesis (profile, who = 'owner', write = create) {
  const [u0, u1, a0] = await Promise.all([keyOf(`${who} update 0`), keyOf(`${who} update 1`), keyOf(`${who} auth 0`)])
  return { profile, log: await write({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: at(0) }), next: u1, auth: a0 }
}

/** The key change: the committed key signs, commits to a new one, and the
 *  document gets a new authentication key. `as` names whose new keys they are. */
export async function change (h, as, n, day) {
  const [next, auth] = await Promise.all([keyOf(`${as} update ${n + 1}`), keyOf(`${as} auth ${n}`)])
  return { profile: h.profile, log: await rotate(h.log, { profile: h.profile, signer: signerOf(h.next), next: [next.pubRaw], authKey: auth.pubRaw, time: at(day) }), next, auth }
}
