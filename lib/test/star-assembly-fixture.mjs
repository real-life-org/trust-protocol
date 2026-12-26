// star-assembly-fixture — a sender with n contacts and the star it issues to one of them, for
// star-assembly-bound.test.mjs and measure-star-assembly.mjs.
import { jcs } from '../dist/index.js'
import { T0 } from './pair-fixture.mjs'
import { STAR, person, network, openAt, standIns, state, tupleOf } from './star-fixture.mjs'

/** The bytes a value takes in the stored state (its canonical JSON). */
export const bytesOf = (v) => Buffer.byteLength(jcs(v))

/** A with n admitted contacts, B one of them, connected: the chunks of the star A's resume issues to B. `lib`: the
 *  library a person runs, by name (star-fixture.mjs `network`). */
export async function issued (n, { fills = [0x11, 0x12], lib = {} } = {}) {
  const A = await person('A', fills[0]), B = await person('B', fills[1])
  const net = await network([A, B], [[A, B]], {
    lib,
    build: { A: (b) => { standIns(b, n - 1); b.entry('B').contact('B', { anchorHead: B.self }) } },
  })
  const out = (await A.holder.resume(T0)).outbound
  return {
    A, B, net, when: T0 + 1, stars: out.filter((o) => o.type === STAR),
    starIn: async () => tupleOf(await state(B), 'r-A').starIn, rel: async () => (await state(B)).relationships['r-A'],
  }
}

/** The assembly with every chunk of `stars` held, in the form trust/star.ts holds it. */
export async function heldInFull (B, stars) {
  const chunks = {}
  let salt
  for (const o of stars) {
    const { threadId, payload } = await openAt(B, { name: 'A' }, o.envelope)
    salt = payload.body.salt
    chunks[payload.body.seq] = { digest: o.digest, threadId, body: payload.body }
  }
  return { salt, chunks }
}
