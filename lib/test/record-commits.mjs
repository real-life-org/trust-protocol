// record-commits: a module preloaded (`node --import`) into a process that runs one test file, for
// pending-transport-cost.test.mjs and views-cost.test.mjs. It wraps InMemoryStore.prototype.commit in that process
// and appends committed states to the file RECORD_COMMITS names, one JSON line `{ side, state }` per state.
//
// By default only the states of the pair fixture's two sides (side 'A' or 'B': whose pair key the state holds),
// distinct by what the transport set reads: outbox, effects, lastWhen. With RECORD_COMMITS_ANY=1 the states of
// every holder (side 'A', 'B' or null), distinct by the whole state.
import { appendFileSync } from 'node:fs'
import { InMemoryStore } from '../dist/testing.js'
import { jcs } from '../dist/core.js'
import { sha256Hex } from '../dist/sha256.js'
import { side } from './pair-fixture.mjs'

const to = process.env.RECORD_COMMITS
if (!to) throw new Error('record-commits: RECORD_COMMITS names no file')
const any = process.env.RECORD_COMMITS_ANY === '1'
const A = (await side(0x07, 0x03)).keyAgreement
const B = (await side(0x09, 0x05)).keyAgreement
const seen = new Set()
const commit = InMemoryStore.prototype.commit
InMemoryStore.prototype.commit = async function (version, next) {
  const r = await commit.call(this, version, next)
  if (r.ok && next !== null && typeof next === 'object' && next.outbox && next.effects) {
    const keys = next.addresses?.keys ?? {}
    const s = Object.hasOwn(keys, A) ? 'A' : Object.hasOwn(keys, B) ? 'B' : null
    if (s !== null || any) {
      const key = sha256Hex(any ? jcs(next) : jcs({ o: next.outbox, e: next.effects, w: next.lastWhen }))
      if (!seen.has(key)) { seen.add(key); appendFileSync(to, JSON.stringify({ side: s, state: next }) + '\n') }
    }
  }
  return r
}
