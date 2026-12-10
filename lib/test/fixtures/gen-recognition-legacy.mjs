#!/usr/bin/env node
// gen-recognition-legacy — states of codec 8 that two holders of lib 0.42.0
// reach when they meet again under the chaining of Trust 0.31
// (lib/src/trust/continuity.ts), each as the pair of states the two holders
// are left with. They are what a later codec has to take over: a chain that
// closed on both sides, and the states in which the two sides differ.
//
// Two persons, A and C, share the tuple P and trust each other. Then:
//
//   chain-closed      they meet again (x): probe, choice, alignment; both
//                     hold P→x
//   chain-key-gone    the same, 100 days later, and the retention has run:
//                     the address key of P is a tombstone on both sides
//   one-side-booked   they meet again (x); the record side's choice reached
//                     the other side, which chained; nothing came back: one
//                     side holds P→x, the record side P and x apart, its
//                     choice still standing
//   flow-open         they meet again (x); the probes crossed and every
//                     continuity mapping is still on its way: both hold P
//                     and x apart, the record side has chosen
//   one-sided         they meet twice more (x, y) before anything chained,
//                     C the record side of x and A of y; the two choices
//                     crossed: A holds P→x and y, C holds P→y and x, and
//                     nothing is on its way any more (the open point in the
//                     header of continuity.ts)
//
// A fixture is { name, shows, tuples, record, holders }: `tuples` names each
// tuple by the own pair label on either side, `record` the record side of
// each fresh tuple, `holders` the two states as encodeState writes them.
//
//   usage: node test/fixtures/gen-recognition-legacy.mjs           (write)
//          node test/fixtures/gen-recognition-legacy.mjs --check   (compare)
// from lib/, after `npm run build`; test/recognition-legacy.test.mjs runs
// the comparison while codec 8 is the library's. The fixtures of a released
// codec stay as they are.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHolder, seedKeys, digestBytes } from '../../dist/index.js'
import { InMemoryStore, stateBuilder, continuityTestModule } from '../../dist/testing.js'
import { decodeState, encodeState } from '../../dist/internal.js'
import { isRecordSide } from '../../dist/continuity.js'

const CMAP = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const T0 = Date.UTC(2026, 0, 1, 10, 0, 0)
const T1 = T0 + 3_600_000
const DAY = 86_400_000

/** Entropy from a counter under SHA-256: deterministic, for these fixtures only. */
function fixedEntropy (tag) {
  let n = 0
  const bytes = (purpose, k) => {
    const out = []
    while (out.length < k) for (const h of createHash('sha256').update(`${tag}/${purpose}/${n++}`).digest('hex').match(/../g)) out.push(parseInt(h, 16))
    return Uint8Array.from(out.slice(0, k))
  }
  const id = (purpose) => {
    const b = bytes(purpose, 16)
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
  return { bytes, id }
}

/** The seed of a person of these fixtures: 64 bytes of `fill`. */
export const seedOf = (fill) => new Uint8Array(64).fill(fill)
export const FILLS = { A: 0x5a, C: 0x5c }

/**
 * One scenario's world: A and C with the tuple P between them, holders with
 * fixed entropy, a router that delivers to the owner of an envelope's key
 * (`drop` keeps a document back) and a pump that resumes both until nothing
 * goes out. Pair sides are numbered per scenario, so a scenario's labels do
 * not depend on what ran before it.
 */
async function world (tag) {
  let nonce = 0
  const person = async (name) => {
    const seed = seedOf(FILLS[name])
    return { name, seed, keys: seedKeys(seed), genesis: await digestBytes(new Uint8Array(32).fill(FILLS[name] ^ 0x40)), sides: {} }
  }
  const side = async (p) => {
    const n = new Uint8Array(32)
    new DataView(n.buffer).setUint32(0, 0x7000 + nonce++)
    const label = 'pair/' + await digestBytes(n)
    return { label, ...(await p.keys.anchorOf(label)) }
  }
  const A = await person('A'), C = await person('C')
  const both = [A, C]
  A.sides.P = await side(A); C.sides.P = await side(C)
  for (const [p, q] of [[A, C], [C, A]]) {
    const mine = p.sides.P, theirs = q.sides.P
    p.store = new InMemoryStore()
    await p.store.commit(null, stateBuilder({ at: T0 }).community(p.genesis, '1')
      .relationship('r-' + q.name, { contactId: q.name, tuples: [{ ownPairLabel: mine.label, counterpartAnchor: theirs.anchor, counterpartKeyAgreement: theirs.keyAgreement, rkid: mine.keyAgreement }] }).build())
    p.holder = await createHolder({ store: p.store, keys: p.keys, entropy: fixedEntropy(`${tag}/${p.name}`) }, { modules: [continuityTestModule] })
  }
  const owner = (ka) => both.find((p) => Object.values(p.sides).some((s) => s.keyAgreement === ka))
  const route = async (outbound, when, drop = () => false) => {
    for (const o of outbound) {
      if (drop(o)) continue
      const r = await owner(o.envelope.rkid).holder.receive(o.envelope, when)
      if (r.disposition !== 'failed' && r.disposition !== 'discarded') await route(r.outbound, when, drop)
    }
  }
  const pump = async (when, drop) => {
    for (let i = 0; i < 12; i++) {
      const out = []
      for (const p of both) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return
      await route(out, when, drop)
    }
    throw new Error(`${tag}: no quiescence`)
  }
  let acts = 0
  const must = (r, what) => { if (!r.ok) throw new Error(`${tag}: ${what}: ${r.code}`) }
  for (const [p, q] of [[A, C], [C, A]]) must(await p.holder.act('trust.set', { contactId: q.name, on: true }, T0, { actId: `${tag}-act-${++acts}` }), 'trust')
  await pump(T0)
  /** They meet again: the tuple `name`, opened on both sides, with `record` its record side (or whoever it is). */
  const meet = async (name, when, record) => {
    for (;;) {
      const a = await side(A), c = await side(C)
      if (record !== undefined && isRecordSide(a.anchor, c.anchor) !== (record === 'A')) continue
      A.sides[name] = a; C.sides[name] = c
      for (const [p, q, mine, theirs] of [[A, C, a, c], [C, A, c, a]]) {
        must(await p.holder.act('continuity.newTuple', { relId: `r-${q.name}-${name}`, contactId: `${q.name}-${name}`, ownPairLabel: mine.label, counterpartAnchor: theirs.anchor, counterpartKeyAgreement: theirs.keyAgreement }, when, { actId: `${tag}-act-${++acts}` }), 'newTuple')
      }
      return isRecordSide(a.anchor, c.anchor) ? 'A' : 'C'
    }
  }
  return { A, C, both, owner, route, pump, meet }
}

async function fixture (name, shows, w, record) {
  const tuples = {}
  for (const t of Object.keys(w.A.sides)) tuples[t] = { A: w.A.sides[t].label, C: w.C.sides[t].label }
  const holders = {}
  for (const p of w.both) holders[p.name] = JSON.parse(encodeState(decodeState((await p.store.read()).state)))
  return JSON.stringify({ name, shows, codec: 8, tuples, record, holders }) + '\n'
}

async function chainClosed () {
  const w = await world('chain-closed')
  const record = { x: await w.meet('x', T1) }
  await w.pump(T1)
  return fixture('chain-closed', 'They met again and the flow ran to its end: both hold P→x, head x.', w, record)
}

async function chainKeyGone () {
  const w = await world('chain-key-gone')
  const TL = T0 + 100 * DAY
  const record = { x: await w.meet('x', TL) }
  await w.pump(TL)
  for (const p of w.both) await p.holder.tick(TL + 1)
  return fixture('chain-key-gone', 'They met again 100 days later, the flow ran to its end and the retention has run: both hold P→x, and the address key of P is a tombstone on both sides.', w, record)
}

async function oneSideBooked () {
  const w = await world('one-side-booked')
  const record = { x: await w.meet('x', T1) }
  const R = record.x === 'A' ? w.A : w.C
  // the record side's choice reaches the other side, which chains; its mappings back are lost
  await w.pump(T1, (o) => o.type === CMAP && w.owner(o.envelope.rkid) === R)
  return fixture('one-side-booked', 'They met again; the record side\'s choice reached the other side, which chained, and nothing came back: one side holds P→x, the record side P and x apart with its choice standing.', w, record)
}

async function flowOpen () {
  const w = await world('flow-open')
  const record = { x: await w.meet('x', T1) }
  await w.pump(T1, (o) => o.type === CMAP)
  return fixture('flow-open', 'They met again; the probes crossed and every continuity mapping is still on its way: both hold P and x apart, the record side has chosen.', w, record)
}

async function oneSided () {
  const w = await world('one-sided')
  const record = { x: await w.meet('x', T1, 'C'), y: await w.meet('y', T1, 'A') }
  // the probes cross; every continuity mapping is held back: both record sides chose, neither chained
  const held = []
  const hold = (o) => { if (o.type === CMAP) { held.push(o); return true } return false }
  const out = []
  for (const p of w.both) out.push(...(await p.holder.resume(T1)).outbound)
  await w.route(out, T1, hold)
  // the two record choices cross: C's on x reaches A, A's on y reaches C
  const choices = held.filter((o) => o.envelope.rkid === w.A.sides.x.keyAgreement || o.envelope.rkid === w.C.sides.y.keyAgreement)
  if (choices.length !== 2) throw new Error(`one-sided: ${choices.length} choices`)
  await w.route(choices, T1, (o) => !choices.includes(o) && hold(o))
  await w.route(held.filter((o) => !choices.includes(o)), T1 + 1)
  await w.pump(T1 + 2)
  return fixture('one-sided', 'They met twice more before anything chained, C the record side of x and A of y; the two choices crossed: A holds P→x and y, C holds P→y and x, and nothing is on its way.', w, record)
}

export const NAMES = ['chain-closed', 'chain-key-gone', 'one-side-booked', 'flow-open', 'one-sided']

export async function generate () {
  return {
    'chain-closed.json': await chainClosed(), 'chain-key-gone.json': await chainKeyGone(), 'one-side-booked.json': await oneSideBooked(),
    'flow-open.json': await flowOpen(), 'one-sided.json': await oneSided(),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = await generate()
  const check = process.argv.includes('--check')
  const dir = new URL('./recognition-legacy/', import.meta.url)
  if (!check) mkdirSync(dir, { recursive: true })
  let bad = 0
  for (const [f, text] of Object.entries(out)) {
    const at = fileURLToPath(new URL(f, dir))
    if (check) {
      let held = null
      try { held = readFileSync(at, 'utf8') } catch { /* missing */ }
      if (held !== text) { console.error(`${f} differs from the generator's output`); bad++ } else console.log(`${f} reproduces (${text.length} bytes)`)
    } else { writeFileSync(at, text); console.log(`${f} written (${text.length} bytes)`) }
  }
  if (bad) process.exit(1)
}
