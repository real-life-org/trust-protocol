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
//   probe-open        they meet again (x); each side sent its probe and
//                     nothing arrived: the probes are in flight, unacknowledged
//   chain-of-three    A also knows D. They meet again twice (x, then y), each
//                     flow run to its end: both hold P→x→y, and A's x and y
//                     were opened naming D's tuple beside C's
//   two-entries       C rotated its community anchor (set by hand, as in
//                     trust-continuity.test.mjs) and trusts the fresh contact
//                     before the probes run: A holds P→x behind two contact
//                     entries (2145), C's re-issue on the new head not yet
//                     arrived
//   scan-open-request the app's ceremony instead of the test command: A
//                     scanned C's card, C confirmed, and C's credential never
//                     reached A; A scanned again, the second encounter was
//                     chained into the first, and C's second request is open
//
// How far these are states a holder writes: every chaining, substitution,
// choice and tombstone is the library's own. All but scan-open-request start
// from a built state with P in place and open the fresh tuples with the test
// command continuity.newTuple (the same openTuple the ceremonies call), under
// ids of their own (`r-C-x`) and without the pair nonce a ceremony records;
// they hold no encounter record. scan-open-request is made by the ceremony
// from an empty state.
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
import { createHolder, seedKeys, digestBytes, communityContext } from '../../dist/index.js'
import { makeAnchorRotation } from '../../dist/anchor.js'
import { InMemoryStore, stateBuilder, continuityTestModule } from '../../dist/testing.js'
import { decodeState, encodeState } from '../../dist/internal.js'
import { isRecordSide } from '../../dist/continuity.js'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'

const CMAP = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const MAPPING = 'https://real-life.org/trust-tasks/spec/anchor-mapping/0.3'
const BUNDLE = 'https://real-life.org/trust-tasks/spec/encounter-bundle/0.1'
export const T0 = Date.UTC(2026, 0, 1, 10, 0, 0)
export const T1 = T0 + 3_600_000
const DAY = 86_400_000

/** Entropy from a counter under SHA-256: deterministic, for these fixtures only. */
export function fixedEntropy (tag) {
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
const FILL_D = 0x5d

/**
 * One scenario's world: A and C with the tuple P between them, holders with
 * fixed entropy, a router that delivers to the owner of an envelope's key
 * (`drop` keeps a document back) and a pump that resumes both until nothing
 * goes out. Pair sides are numbered per scenario, so a scenario's labels do
 * not depend on what ran before it.
 */
/** The library a holder of these scenarios runs on: the published 0.51.0 (the dev dependency `rltp-0-51`), the
 *  last that ran the chaining of Trust 0.31. A scenario takes another per person (`libs`, by name): `NOW` is
 *  this library. */
export const PUBLISHED = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder, continuityTestModule: publishedTesting.continuityTestModule }
export const NOW = { createHolder, InMemoryStore, stateBuilder, continuityTestModule }

export async function world (tag, { withD = false, libs = {} } = {}) {
  const libOf = (name) => libs[name] ?? PUBLISHED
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
  // D is a person A knows and nobody runs: its side of the tuple is keys only
  const D = withD ? { name: 'D', keys: seedKeys(seedOf(FILL_D)) } : null
  if (D) { A.sides.D = await side(A); D.side = await side(D) }
  for (const [p, q] of [[A, C], [C, A]]) {
    const mine = p.sides.P, theirs = q.sides.P
    p.lib = libOf(p.name)
    p.store = new p.lib.InMemoryStore()
    const bld = p.lib.stateBuilder({ at: T0 }).community(p.genesis, '1')
    if (D && p === A) bld.relationship('r-D', { contactId: 'D', tuples: [{ ownPairLabel: A.sides.D.label, counterpartAnchor: D.side.anchor, counterpartKeyAgreement: D.side.keyAgreement, rkid: A.sides.D.keyAgreement }] })
    await p.store.commit(null, bld
      .relationship('r-' + q.name, { contactId: q.name, tuples: [{ ownPairLabel: mine.label, counterpartAnchor: theirs.anchor, counterpartKeyAgreement: theirs.keyAgreement, rkid: mine.keyAgreement }] }).build())
    p.holder = await p.lib.createHolder({ store: p.store, keys: p.keys, entropy: fixedEntropy(`${tag}/${p.name}`) }, { modules: [p.lib.continuityTestModule] })
  }
  const owner = (ka) => both.find((p) => Object.values(p.sides).some((s) => s.keyAgreement === ka))
  const route = async (outbound, when, drop = () => false) => {
    for (const o of outbound) {
      if (drop(o)) continue
      if (D && o.envelope.rkid === D.side.keyAgreement) continue       // D never answers
      const to = owner(o.envelope.rkid)
      if (!to) throw new Error(`${tag}: a document for a key neither holds (${o.type})`)
      const r = await to.holder.receive(o.envelope, when)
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
  const act = (p, name, input, when) => p.holder.act(name, input, when, { actId: `${tag}-act-${++acts}` }).then((r) => must(r, name))
  return { A, C, both, owner, route, pump, meet, act }
}

/** A scenario as it stands after its run: the world, alive, and what the fixture says of it. */
const live = (name, shows, w, record) => ({ name, shows, w, record })

async function fixture (name, shows, w, record) {
  const tuples = {}
  for (const t of Object.keys(w.A.sides)) tuples[t] = { A: w.A.sides[t].label, ...(w.C.sides[t] ? { C: w.C.sides[t].label } : {}) }
  const holders = {}
  for (const p of w.both) holders[p.name] = JSON.parse(encodeState(decodeState((await p.store.read()).state)))
  return JSON.stringify({ name, shows, codec: 8, tuples, record, holders }) + '\n'
}

async function chainClosed (libs) {
  const w = await world('chain-closed', { libs })
  const record = { x: await w.meet('x', T1) }
  await w.pump(T1)
  return live('chain-closed', 'They met again and the flow ran to its end: both hold P→x, head x.', w, record)
}

async function chainKeyGone (libs) {
  const w = await world('chain-key-gone', { libs })
  const TL = T0 + 100 * DAY
  const record = { x: await w.meet('x', TL) }
  await w.pump(TL)
  for (const p of w.both) await p.holder.tick(TL + 1)
  return live('chain-key-gone', 'They met again 100 days later, the flow ran to its end and the retention has run: both hold P→x, and the address key of P is a tombstone on both sides.', w, record)
}

async function oneSideBooked (libs) {
  const w = await world('one-side-booked', { libs })
  const record = { x: await w.meet('x', T1) }
  const R = record.x === 'A' ? w.A : w.C
  // the record side's choice reaches the other side, which chains; its mappings back are lost
  await w.pump(T1, (o) => o.type === CMAP && w.owner(o.envelope.rkid) === R)
  return live('one-side-booked', 'They met again; the record side\'s choice reached the other side, which chained, and nothing came back: one side holds P→x, the record side P and x apart with its choice standing.', w, record)
}

async function flowOpen (libs) {
  const w = await world('flow-open', { libs })
  const record = { x: await w.meet('x', T1) }
  await w.pump(T1, (o) => o.type === CMAP)
  return live('flow-open', 'They met again; the probes crossed and every continuity mapping is still on its way: both hold P and x apart, the record side has chosen.', w, record)
}

async function oneSided (libs) {
  const w = await world('one-sided', { libs })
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
  return live('one-sided', 'They met twice more before anything chained, C the record side of x and A of y; the two choices crossed: A holds P→x and y, C holds P→y and x, and nothing is on its way.', w, record)
}

async function probeOpen (libs) {
  const w = await world('probe-open', { libs })
  const record = { x: await w.meet('x', T1) }
  // each side sends its probe; nothing is delivered
  for (const p of w.both) await p.holder.resume(T1)
  return live('probe-open', 'They met again; each side sent its probe and nothing arrived: both hold P and x apart, the probes in flight and unacknowledged.', w, record)
}

async function chainOfThree (libs) {
  const w = await world('chain-of-three', { withD: true, libs })
  const record = { x: await w.meet('x', T1) }
  await w.pump(T1)
  record.y = await w.meet('y', T1 + DAY)
  await w.pump(T1 + DAY)
  return live('chain-of-three', 'A also knows D. They met again twice, each flow run to its end: both hold P→x→y, head y; A opened x and y naming D\'s tuple beside C\'s.', w, record)
}

async function twoEntries (libs) {
  const w = await world('two-entries', { libs })
  const { A, C } = w
  // C rotates its community anchor to generation 2 (set by hand, without the re-issue rotateAnchor would owe)
  const g = (k) => communityContext(C.seed, C.genesis, k)
  const rot = await makeAnchorRotation(await g(1), await g(2), await g(3))
  const { state, version } = await C.store.read()
  const s = structuredClone(state)
  s.register.community.head = '2'; s.register.lineage = [rot]
  if (!(await C.store.commit(version, s)).ok) throw new Error('two-entries: conflict')
  const record = { x: await w.meet('x', T1) }
  // before the probe runs, C trusts the fresh contact: its anchor mapping under generation 2 reaches A first
  await w.act(C, 'trust.set', { contactId: 'A-x', on: true }, T1)
  const out = (await C.holder.resume(T1)).outbound
  await w.route(out.filter((o) => o.type === MAPPING), T1)
  await w.route(out.filter((o) => o.type !== MAPPING), T1)
  // the flow runs; C's re-issue on the new head, which carries the lineage, is held back
  await w.pump(T1, (o) => o.type === MAPPING)
  return live('two-entries', 'C rotated and trusted the fresh contact before the probes ran: both hold P→x; on A the chain stands behind two contact entries (2145), and C\'s re-issue on the new head has not arrived.', w, record)
}

/** The app's ceremony (encounter-scan) from an empty state: A scans C's card twice; C's credential for the first
 *  encounter never reaches A; the second encounter is chained into the first while C's second request is open. */
async function scanOpenRequest (libs = {}) {
  const tag = 'scan-open-request'
  const TS = T0
  let acts = 0
  const opts = (when, extra = {}) => ({ when, actId: `${tag}-act-${++acts}`, ...extra })
  const people = []
  for (const name of ['A', 'C']) {
    const seed = seedOf(FILLS[name])
    const lib = libs[name] ?? PUBLISHED
    const store = new lib.InMemoryStore()
    await store.commit(null, lib.stateBuilder({ at: TS }).community(await digestBytes(new Uint8Array(32).fill(FILLS[name] ^ 0x40)), '1').build())
    people.push({ name, lib, seed, keys: seedKeys(seed), store, sides: {}, holder: await lib.createHolder({ store, keys: seedKeys(seed), entropy: fixedEntropy(`${tag}/${name}`) }, { modules: [lib.continuityTestModule] }) })
  }
  const [A, C] = people
  const read = async (p) => (await p.store.read()).state
  const settle = async (outbound, when, keep = () => true) => {
    let out = [...outbound]
    for (let r = 0; r < 12; r++) {
      for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
      if (!out.length) return
      while (out.length) {
        const o = out.shift()
        if (!keep(o)) continue
        let to = null
        for (const p of people) if (Object.hasOwn((await read(p)).addresses.keys, o.envelope.rkid)) { to = p; break }
        if (!to) continue
        const got = await to.holder.receive(o.envelope, when)
        if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
      }
    }
  }
  const scan = async (t) => {
    const shown = await C.holder.show(opts(t, { name: 'Cleo' }))
    if (!shown.ok) throw new Error(`${tag}: show: ${shown.code}`)
    const card = shown.events.find((e) => e.type === 'encounter.shown').card
    const sc = await A.holder.scan(card, opts(t + 1000, { name: 'Al' }))
    if (!sc.ok) throw new Error(`${tag}: scan: ${sc.code}`)
    return { card, bundle: sc.outbound.find((o) => o.type === BUNDLE) }
  }
  /** name the one tuple each side holds that has no name yet */
  const nameNew = async (t) => {
    for (const p of people) {
      const labels = Object.values((await read(p)).relationships).flatMap((r) => r.tuples.map((x) => x.ownPairLabel)).filter((l) => !Object.values(p.sides).some((s) => s.label === l))
      if (labels.length !== 1) throw new Error(`${tag}: ${p.name} holds ${labels.length} tuples without a name`)
      p.sides[t] = { label: labels[0] }
    }
  }
  const requests = async () => (await C.holder.prompts()).filter((p) => p.kind === 'encounter-confirm')
  const s1 = await scan(TS)
  const g1 = await C.holder.receive(s1.bundle.envelope, TS + 2000)
  const d1 = await C.holder.decide((await requests())[0].id, 'accept', opts(TS + 3000))
  if (!d1.ok) throw new Error(`${tag}: accept: ${d1.code}`)
  // C's credential never reaches A: every sending of it is lost
  const lost = new Set(d1.outbound.map((o) => o.digest))
  const keep = (o) => !lost.has(o.digest)
  await settle([...g1.outbound, ...d1.outbound], TS + 4000, keep)
  await nameNew('P')
  const s2 = await scan(TS + 600_000)
  const g2 = await C.holder.receive(s2.bundle.envelope, TS + 602_000)
  await nameNew('x')
  let o = [...g2.outbound]
  for (let i = 0; i < 12 && (await C.holder.contacts()).length > 1; i++) { await settle(o, TS + 660_000 + i * 60_000, keep); o = [] }
  if ((await C.holder.contacts()).length !== 1) throw new Error(`${tag}: not chained`)
  await C.holder.resume(TS + 2_000_000)
  if ((await requests()).length !== 1) throw new Error(`${tag}: ${(await requests()).length} requests open`)
  const st = await read(A)
  const tupleA = Object.values(st.relationships).flatMap((r) => r.tuples).find((t) => t.ownPairLabel === A.sides.x.label)
  const own = (await seedKeys(seedOf(FILLS.A)).anchorOf(A.sides.x.label)).anchor
  return live(tag, 'The app\'s ceremony: A scanned C\'s card, C confirmed, and C\'s credential never reached A. A scanned again; the second encounter was chained into the first, and C\'s request for it is open.', { A, C, both: people }, { x: isRecordSide(own, tupleA.counterpartAnchor) ? 'A' : 'C' })
}

export const NAMES = ['chain-closed', 'chain-key-gone', 'one-side-booked', 'flow-open', 'one-sided', 'probe-open', 'chain-of-three', 'two-entries', 'scan-open-request']

/** The scenarios, each a run that returns its world alive (`w`: the two holders over their stores, the keys);
 *  `libs` gives a person another library than the published one (see `PUBLISHED`). */
export const SCENARIOS = {
  'chain-closed': chainClosed, 'chain-key-gone': chainKeyGone, 'one-side-booked': oneSideBooked, 'flow-open': flowOpen, 'one-sided': oneSided,
  'probe-open': probeOpen, 'chain-of-three': chainOfThree, 'two-entries': twoEntries, 'scan-open-request': scanOpenRequest,
}

export async function generate () {
  const out = {}
  for (const name of NAMES) { const s = await SCENARIOS[name](); out[`${name}.json`] = await fixture(s.name, s.shows, s.w, s.record) }
  return out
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
