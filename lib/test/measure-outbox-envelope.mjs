#!/usr/bin/env node
// measure-outbox-envelope — what the outbox weighs with the envelopes of delivered stars and without them (codec
// 17, state.ts ENVELOPE_LEAVES). Not part of `npm test`.
//
//   node test/measure-outbox-envelope.mjs 10 100        (from lib/, after `npm run build`)
//
// A stock that grows: the contacts are admitted one after another, and with each the star goes to everybody who
// is there by then. Every one is taken by a service and reported delivered. After each round the items are
// weighed and the outbox is taken out, so the sum is that of an outbox within the retention. Counted are the stars
// of the contacts who are there, as canonical JSON with their digests; MB is 10^6 bytes.
import { triasOf } from '../dist/state.js'
import { acknowledged, admit, contactOf, stock } from './resume-budget-fixture.mjs'
import { STAR, bytes, hub } from './outbox-envelope-fixture.mjs'
import { measureArgsOrExit } from './measure-args.mjs'

const { sizes } = measureArgsOrExit('usage: node test/measure-outbox-envelope.mjs <contacts> …', {})
const mb = (b) => (b / 1e6).toFixed(3) + ' MB'
for (const n of sizes) {
  const weigh = async (kept) => {
    const st = await stock(n, { open: n })
    let s = st.state, t = st.when, documents = 0, sum = 0
    for (const c of Object.values(s.contacts)) c.settings.groupStar = 'off'
    for (let i = 0; i < n; i++) {
      s = structuredClone(s); await admit(s, i); t += 1000
      const H = await hub(s, 'grow' + i, { kept, invariants: false })
      for (const o of (await H.h.resume(t)).outbound) {
        if (o.type !== STAR || o.recipient.contactId > contactOf(i)) continue
        await H.h.report({ digest: o.digest, status: 'accepted' }, t); await H.h.report({ digest: o.digest, status: 'delivered', late: false }, t)
      }
      s = await H.read()
      for (const [d, it] of Object.entries(s.outbox)) if (it.type === STAR && triasOf(it) === 'delivered') { documents++; sum += bytes({ [d]: it }) - 1 }
      s = { ...acknowledged(s, t), outbox: {} }
    }
    return { documents, sum }
  }
  const before = await weigh(true), after = await weigh(false)
  if (before.documents !== after.documents) throw new Error('the two runs sent different stars')
  console.log(`${n} contacts, growing: ${after.documents} stars delivered; outbox ${mb(before.sum)} with their envelopes, ${mb(after.sum)} without`)
}
