#!/usr/bin/env node
// measure-star-assembly — what the star of a sender with n contacts is on the wire, and what its receiver stores
// for it: the open assembly with every chunk held (the most an honest star takes there), and the accepted star
// after the last one (the union of blinded values, padded to a multiple of 256). The bound of trust/star.ts
// (STAR_ASSEMBLY_BYTES, ASSEMBLY_LIMIT.star) rests on these figures. Not part of `npm test`.
//
//   node test/measure-star-assembly.mjs 300 1000 3000 10000            (from lib/, after `npm run build`)
//
// The sender is a holder with n admitted contacts, the recipient one of them; it issues the star in its resume,
// and the recipient takes the chunks through `receive`, the last one last. Bytes are those of the canonical JSON
// (JCS) of the part, as the stored state carries it.
import { measureArgsOrExit } from './measure-args.mjs'
import { ASSEMBLY_LIMIT, STAR_ASSEMBLY_BYTES } from '../dist/trust/star.js'
import { STAR_STEP } from '../dist/star.js'
import { bytesOf, heldInFull, issued } from './star-assembly-fixture.mjs'

const { sizes } = measureArgsOrExit('usage: node test/measure-star-assembly.mjs <contacts> …')

console.log(`bound: ${STAR_ASSEMBLY_BYTES} bytes, ${ASSEMBLY_LIMIT.star} chunks\n`)
console.log('| contacts | chunks | envelopes on the wire, bytes | all chunks held, bytes | open before the last chunk, bytes | accepted star, bytes | relationship after, bytes | issue, ms | receive, ms |')
console.log('|---|---|---|---|---|---|---|---|---|')
for (const n of sizes) {
  let t = performance.now()
  const { B, stars, starIn, rel, when } = await issued(n)
  const issue = performance.now() - t
  const held = bytesOf(await heldInFull(B, stars))
  let open = 0
  t = performance.now()
  for (const o of stars) {
    const r = await B.holder.receive(o.envelope, when)
    if (r.disposition !== 'unique') throw new Error(`a chunk was not taken: ${JSON.stringify(r)}`)
    const inn = await starIn()
    if (inn.assembly !== null) open = Math.max(open, bytesOf(inn.assembly))
  }
  const receive = performance.now() - t
  const done = await starIn()
  if (done.accepted?.blinded.length !== Math.ceil(n / STAR_STEP) * STAR_STEP) throw new Error(`the star of ${n} contacts was not received whole`)
  console.log(`| ${n} | ${stars.length} | ${stars.reduce((a, o) => a + bytesOf(o.envelope), 0)} | ${held} | ${open} | ${bytesOf(done.accepted)} | ${bytesOf(await rel())} | ${issue.toFixed(0)} | ${receive.toFixed(0)} |`)
}
