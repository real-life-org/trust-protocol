// delta-stock — deterministic stocks of one holder (the hub) and the acts whose commits the baselines of
// act-deltas.test.mjs and measure-act-deltas.mjs measure.
//
// The hub founded its personal community and met `size` persons through the whole encounter ceremony; with
// every one of them it exchanged a message each way. A transport that hands a document over reports it
// `accepted`, as an adapter does, so that no acknowledgement stays unsent. Seeds, entropy and every `when` are
// fixed: the same size gives the same bytes.
//
// What a commit changed is read at the engine's persistence seam (`admit`, `prepareWrite`): the state the act
// started from is the tree the engine admitted after the commit before (the candidate's `snapshot()`, which the
// engine itself keeps as its next snapshot), and the state it commits is the act's `next`, so object identity
// between the two is the engine's own. A tapped holder runs over createHolderOn (internal, in no entry point) with the
// library's `oneValue` persistence; the store keeps what it is given by reference.
import assert from 'node:assert/strict'
import { seedKeys, digestBytes } from '../dist/index.js'
import { stateBuilder } from '../dist/testing.js'
import { createHolderOn } from '../dist/holder-api.js'
import { oneValue } from '../dist/engine-persistence.js'
import { sha256Hex } from '../dist/sha256.js'
import { InMemoryRecordStore, moveToLogicalRows } from '../dist/testing.js'
import { logicalRows } from '../dist/engine-logical.js'
import { RowKeys } from '../dist/rows-key.js'
import { under } from './rows-logical-fixture.mjs'
import { writeLogicalStock } from '../dist/rows-logical.js'
import { recordCommitMeasure } from '../dist/record-store.js'
import { jcs } from '../dist/core.js'
import { decodeState, encodeKeeping } from '../dist/codec.js'

export const T0 = Date.parse('2026-10-15T09:00:00Z')
export const BUNDLE = 'https://real-life.org/trust-tasks/spec/encounter-bundle/0.1'
export const MED = { kind: 'tsp-mediator', address: 'did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de' }
const DAY = 86_400_000

/** Entropy from a counter under SHA-256 (as the state fixtures' generators do): deterministic per tag. */
export function fixedEntropy (tag) {
  let n = 0
  const bytes = (purpose, k) => {
    const out = []
    while (out.length < k) for (const h of sha256Hex(`${tag}/${purpose}/${n++}`).match(/../g)) out.push(parseInt(h, 16))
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

/** A store that keeps the committed value by reference (the engine never mutates it: it reads its own
 *  admitted tree); copying a state of megabytes on every commit would only measure the copy. */
function refStore (initial = null) {
  let state = initial, version = initial === null ? null : 'r0', n = 0
  return {
    async read () { return { state, version } },
    async commit (v, next) {
      if (v !== version) return { ok: false, reason: 'conflict' }
      state = next; version = `r${++n}`
      return { ok: true, version }
    },
  }
}

/** The key seed of a person numbered `fill`: 64 bytes, distinct for every number below 2^16. */
export const seedOf = (fill) => { const b = new Uint8Array(64).fill(0x5c); b[0] = fill & 0xff; b[1] = fill >> 8; return b }

/**
 * The logical rows test format (engine-logical.ts) over a fresh record store holding `state` (null: empty), its
 * record store wrapped: each commit's request is counted into the last entry of `commits` (`logical`: rows put,
 * deleted and added, and the bytes and rows the port measures). `checkLoads`: after every commit that answered ok, a cold
 * load by a fresh opening of the format on the same records, compared with the candidate's snapshot (`loads`
 * counts them). `moved`: `state` was one value and is moved into the format (rows-move-logical.ts).
 */
async function logicalOver (state, commits, checkLoads, moved) {
  const records = new InMemoryRecordStore()
  // decoded first, as the one value's first read would: a state the builder made is not yet canonical
  if (state !== null && moved) {
    await records.oldPort().commit(null, state)
    assert.equal((await moveToLogicalRows(records.connect(), { ...under, entropy: fixedEntropy('stock-writer') })).kind, 'moved')
  } else if (state !== null) await writeLogicalStock(records, encodeKeeping(decodeState(state)).decoded(), new RowKeys(under, crypto.subtle), fixedEntropy('stock-writer'))
  const conn = records.connect()
  const wrapped = {
    readHead: () => conn.readHead(),
    get: (k, v) => conn.get(k, v),
    scan: (r, v) => conn.scan(r, v),
    commit (v, change) {
      const last = commits.at(-1)
      // rows of the cut written (those that stand put, new ones added) and deleted, attempt rows deleted (settled) and added, and the bytes and all rows of the request (the head among them)
      if (last !== undefined && change.kind === 'write') {
        const { bytes, rows } = recordCommitMeasure(v, change)
        last.logical = {
          puts: change.put.length + change.add.filter((r) => r.key.startsWith('r/')).length, dels: change.del.filter((k) => k.startsWith('r/')).length, settled: change.del.filter((k) => k.startsWith('a/')).length,
          adds: change.add.filter((r) => r.key.startsWith('a/')).length, bytes, rows,
        }
      }
      return conn.commit(v, change)
    },
  }
  /** the cold loads made and every one that differed: recorded here, judged by the test after the run (the
   *  engine catches what its commit throws, so nothing may be asserted inside it) */
  const tap = { loads: 0, differed: [] }
  const of = (ctx) => {
    const p = logicalRows(wrapped, under)(ctx)
    if (!checkLoads) return p
    return {
      capacity: p.capacity, read: (k) => p.read(k), open: () => p.open(), settle: (u, r) => p.settle(u, r), admit: (b, n) => p.admit(b, n),
      async prepareWrite (version, candidate) {
        const w = await p.prepareWrite(version, candidate)
        return {
          proof: w.proof,
          async commit () {
            const res = await w.commit()
            if (res.ok) {
              // a restart right after this commit: a fresh opening's cold load of the stock
              tap.loads++
              try {
                const cold = await logicalRows(records.connect(), under)(ctx).read(null)
                if (cold.version !== res.version) tap.differed.push(`${res.version}: another token ${cold.version}`)
                else if (jcs(cold.admitted()) !== jcs(candidate.snapshot())) tap.differed.push(`${res.version}: the cold load is not the snapshot`)
              } catch (e) { tap.differed.push(`${res.version}: ${e}`) }
            }
            return res
          },
        }
      },
    }
  }
  return { of, tap }
}

/**
 * A holder of the person numbered `fill` over `state` (null: an empty store), its entropy under `tag`. `commits` collects,
 * per commit, `{ before, next, bytes }`: the state the act read, the state it commits, and the bytes of the
 * canonical text written. `before` of the first commit is the snapshot the holder had when `mark()` was last
 * called (or opened with). `logical`: over the logical rows test format instead of the one value (see
 * `logicalOver`); `bytes` is then what the one value would write (the canonical text of the next snapshot) and
 * `logical` what the format wrote. `keys`, `engine`: another person's keys, options of the engine (its resume budget).
 */
export async function tapped (fill, state, tag, { modules = [], capture = true, logical = false, checkLoads = false, keys = seedKeys(seedOf(fill)), engine } = {}) {
  const commits = []
  let base = null
  /** the act's `next` of each candidate the persistence admitted */
  const nexts = new WeakMap()
  const over = logical ? await logicalOver(state, commits, checkLoads, logical === 'moved') : null
  const persistence = (ctx) => {
    if (over !== null) {
      const p = over.of(ctx)
      return {
        capacity: p.capacity,
        read: (known) => p.read(known), open: () => p.open(), settle: (u, read) => p.settle(u, read),
        admit (before, next) { const c = p.admit(before, next); nexts.set(c, next); return c },
        prepareWrite (version, candidate) {
          const tree = candidate.snapshot()
          if (capture) commits.push({ before: base, next: nexts.get(candidate), bytes: Buffer.byteLength(jcs(tree)) })
          base = tree
          return p.prepareWrite(version, candidate)
        },
      }
    }
    const p = oneValue(refStore(state))
    return {
      read: (known) => p.read(known),
      open: () => p.open(),
      settle: (u, read) => p.settle(u, read),
      admit (before, next) {
        const candidate = p.admit(before, next)
        nexts.set(candidate, next)
        return candidate
      },
      prepareWrite (version, candidate) {
        const write = p.prepareWrite(version, candidate)
        // the tree the engine takes as its next snapshot: the same object, snapshot() returns it each time
        const tree = candidate.snapshot()
        // a holder that only builds a stock keeps none of its commits: each holds a whole state
        if (capture) commits.push({ before: base, next: nexts.get(candidate), bytes: Buffer.byteLength(write.proof.text) })
        base = tree
        return write
      },
    }
  }
  const h = await createHolderOn(persistence, { keys, entropy: fixedEntropy(tag) }, { modules }, engine)
  // the cold loads of the logical format, where checked (see `logicalOver`), beside the commits
  if (over !== null) Object.defineProperty(commits, 'loads', { value: over.tap })
  const snapshot = async () => (await h.snapshot()).state
  /** start a new measurement: forget the commits so far, the base is the holder's snapshot now */
  const mark = async () => { commits.length = 0; base = await snapshot() }
  await mark()
  return { h, keys, fill, commits, mark, snapshot, read: snapshot, loads: over?.tap }
}

/** act options with act ids `<prefix>-1`, `<prefix>-2`, …: the ids of a run do not depend on what ran before */
export const actIds = (prefix) => {
  let n = 0
  return (when, extra = {}) => ({ when, actId: `${prefix}-${++n}`, ...extra })
}
const ev = (r, type) => (r.events ?? []).filter((e) => e.type === type)
const ok = (r, what) => { assert.equal(r.ok, true, `${what}: ${JSON.stringify(r).slice(0, 300)}`); return r }

/** Hand `o` over: the sender's transport reports it accepted, then the holder whose addresses hold its rkid receives it. */
async function carry (people, from, o, when) {
  ok(await from.h.report({ digest: o.digest, status: 'accepted' }, when), 'report')
  for (const p of people) {
    if (Object.hasOwn((await p.snapshot()).addresses.keys, o.envelope.rkid)) return { to: p, got: await p.h.receive(o.envelope, when) }
  }
  return null
}

/** Deliver what `outbound` carries and everything it causes, each document reported accepted by its sender. */
export async function settle (people, outbound, when, rounds = 12, keep = () => true) {
  let out = outbound.map((o) => ({ from: o.from, o: o.o }))
  for (let r = 0; r < rounds; r++) {
    for (const p of people) for (const o of (await p.h.resume(when)).outbound) if (keep(o)) out.push({ from: p, o })
    if (!out.length) return
    while (out.length) {
      const { from, o } = out.shift()
      const c = await carry(people, from, o, when)
      if (c && (c.got.disposition === 'unique' || c.got.disposition === 'duplicate-known')) for (const x of c.got.outbound) if (keep(x)) out.push({ from: c.to, o: x })
    }
  }
}
const from = (p, r) => (r.outbound ?? []).map((o) => ({ from: p, o }))

/** H and P meet (P shows, H scans), the whole ceremony settled; P's contact id at H. */
export async function meet (H, P, t, at) {
  const shown = ok(await P.h.show(at(t, { name: 'P' + P.fill })), 'show')
  const card = ev(shown, 'encounter.shown')[0].card
  const sc = ok(await H.h.scan(card, at(t + 1000, { name: 'Hub' })), 'scan')
  const contactId = ev(sc, 'contact.added')[0].contactId
  const bundle = sc.outbound.find((o) => o.type === BUNDLE)
  const got = await P.h.receive(bundle.envelope, t + 2000)
  ok(await H.h.report({ digest: bundle.digest, status: 'accepted' }, t + 2000), 'report')
  const prompt = (await P.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  const d = ok(await P.h.decide(prompt.id, 'accept', at(t + 3000)), 'decide')
  await settle([H, P], [...from(P, got), ...from(P, d)], t + 4000)
  return contactId
}

/** One message each way between H and P (contact ids `atH`, `atP`), settled and taken. */
export async function talk (H, P, atH, atP, t, at) {
  const s1 = ok(await H.h.sendMessage(atH, 'hello from the hub', at(t)), 'send')
  await settle([H, P], from(H, s1), t + 1000)
  const s2 = ok(await P.h.sendMessage(atP, 'hello back', at(t + 2000)), 'send')
  await settle([H, P], from(P, s2), t + 3000)
  for (const X of [H, P]) {
    const ids = (await X.h.inbox()).map((m) => m.id)
    if (ids.length) ok(await X.h.takeMessages(ids, { when: t + 4000 }), 'take')
  }
}

const genesisOf = (name) => digestBytes(new TextEncoder().encode('delta/community/' + name))
/** a person with a personal community, its state seeded (no commit) */
async function communityState (name) {
  return stateBuilder({ at: T0 }).community(await genesisOf(name), '1').build()
}

export const HUB = 1
/** the number of the n-th peer (n from 0) */
const peerFill = (n) => 0x100 + n
const STEP = 60_000

/**
 * Build the hub's stock contact by contact and hand out a copy at each size of `sizes` (ascending): `{ size,
 * hub, peer, peerContact, hubContact, when }` with the states of the hub and of the last peer met (states are
 * frozen trees, shared, never written), the contact ids between them and the time after the last act. The hub
 * keeps the recognition register from its first state on, as every holder does.
 */
export async function * stocks (sizes, { logical = false, checkLoads = false } = {}) {
  const tag = 'hub'
  const H = await tapped(HUB, await communityState('hub'), tag, { capture: false, logical, checkLoads })
  const at = actIds('stock')
  let t = T0 + 1000
  const todo = [...sizes]
  let last = null
  for (let n = 0; todo.length; n++) {
    t += STEP
    const P = await tapped(peerFill(n), null, `peer-${n}`, { capture: false })
    ok(await P.h.foundPersonalCommunity({ name: 'P' + n }, at(t)), 'found')
    const hubContact = await meet(H, P, t, at)
    const peerContact = (await P.h.contacts())[0].id
    await talk(H, P, hubContact, peerContact, t + 10_000, at)
    t += 20_000
    last = { P, hubContact, peerContact }
    if (n + 1 === todo[0]) {
      todo.shift()
      yield { size: n + 1, kept: H.commits.length + last.P.commits.length, loads: H.loads, hub: await H.snapshot(), hubTag: tag, peer: await last.P.snapshot(), peerFill: last.P.fill, hubContact, peerContact, when: t }
    }
  }
}

/** Fresh holders over a copy of a stock: the hub and the last peer, each with its entropy under a tag of its own.
 *  `stock.logical`: the hub over the logical rows test format (`tapped`; `'moved'`: its one value moved into it), `stock.checkLoads` with a cold load after
 *  each of its commits. */
export async function open (stock, name) {
  const at = actIds(name)
  const H = await tapped(HUB, stock.hub, `${stock.hubTag}/${stock.size}/${name}`, { logical: stock.logical ?? false, checkLoads: stock.checkLoads === true })
  const P = await tapped(stock.peerFill, stock.peer, `peer/${stock.size}/${name}`)
  return { H, P, at }
}

/**
 * The scenarios. Each runs on its own copy of the stock and returns the hub's commits of the act it measures
 * (setup acts are made before `mark()`). The latch write and the encounter's commits are the hub's own.
 */
export const SCENARIOS = {
  /** a message sent: one human act */
  async send (s) {
    const { H, at } = await open(s, 'send')
    ok(await H.h.sendMessage(s.hubContact, 'one more', at(s.when + 1000)), 'send')
    return H.commits
  },
  /** a message received: the receive commit with the acknowledgement it caches */
  async receive (s) {
    const { H, P, at } = await open(s, 'receive')
    const sent = ok(await P.h.sendMessage(s.peerContact, 'a question', at(s.when + 1000)), 'send')
    await H.mark()
    const got = await H.h.receive(sent.outbound[0].envelope, s.when + 2000)
    assert.equal(got.disposition, 'unique')
    return H.commits
  },
  /** the own message's acknowledgement arrives: the transport reports it accepted, then the receipt comes */
  async 'report-accepted' (s) {
    const { H, at } = await open(s, 'report-accepted')
    const sent = ok(await H.h.sendMessage(s.hubContact, 'one more', at(s.when + 1000)), 'send')
    await H.mark()
    ok(await H.h.report({ digest: sent.outbound[0].digest, status: 'accepted' }, s.when + 2000), 'report')
    return H.commits
  },
  async 'receive-receipt' (s) {
    const { H, P, at } = await open(s, 'receive-receipt')
    const sent = ok(await H.h.sendMessage(s.hubContact, 'one more', at(s.when + 1000)), 'send')
    ok(await H.h.report({ digest: sent.outbound[0].digest, status: 'accepted' }, s.when + 2000), 'report')
    const got = await P.h.receive(sent.outbound[0].envelope, s.when + 3000)
    const receipt = got.outbound.find((o) => o.type.includes('delivery-ack'))
    await H.mark()
    const r = await H.h.receive(receipt.envelope, s.when + 4000)
    assert.equal(r.disposition, 'unique')
    return H.commits
  },
  /** trust given to the last contact */
  async trust (s) {
    const { H, at } = await open(s, 'trust')
    ok(await H.h.trust(s.hubContact, at(s.when + 1000)), 'trust')
    return H.commits
  },
  /** the same contact's class set to the setting it has: a new act, nothing to change */
  async 'set-class-same' (s) {
    const { H, at } = await open(s, 'set-class-same')
    const r = await H.h.setClass(s.hubContact, 'star', 'default', at(s.when + 1000))
    ok(r, 'setClass')
    return H.commits
  },
  /** a connection code shown (shared connect) */
  async show (s) {
    const { H, at } = await open(s, 'show')
    ok(await H.h.sharedConnectShow({ relays: [MED], name: 'Hub', minutes: 10 }, at(s.when + 1000)), 'show')
    return H.commits
  },
  /** a complete encounter with a new person: every commit of the hub, the reports of its transport included */
  async encounter (s) {
    const { H, at } = await open(s, 'encounter')
    const Q = await tapped(2, null, `q/${s.size}`)
    ok(await Q.h.foundPersonalCommunity({ name: 'Q' }, at(s.when)), 'found')
    await H.mark()
    await meet(H, Q, s.when + 1000, at)
    return H.commits
  },
  /** the encounter's aging latch: a bundle to the hub's shown code arrives after the code aged */
  async latch (s) {
    const { H, at } = await open(s, 'latch')
    const Q = await tapped(3, null, `q2/${s.size}`)
    const shown = ok(await H.h.show(at(s.when + 1000, { name: 'Hub' })), 'show')
    const sc = ok(await Q.h.scan(ev(shown, 'encounter.shown')[0].card, at(s.when + 2000, { name: 'Q' })), 'scan')
    await H.mark()
    const r = await H.h.receive(sc.outbound.find((o) => o.type === BUNDLE).envelope, s.when + 30 * 60_000)
    assert.equal(r.disposition, 'failed')
    return H.commits
  },
  /** a tick with nothing due, a second after the last act */
  async 'tick-idle' (s) {
    const { H } = await open(s, 'tick-idle')
    await H.h.tick(s.when + 1000)
    return H.commits
  },
  /** a tick past every retention (the 180 days of a message record included): outbox items, effects, acts and message records go */
  async 'tick-expire' (s) {
    const { H } = await open(s, 'tick-expire')
    await H.h.tick(s.when + 200 * DAY)
    return H.commits
  },
  /** resume with nothing due, a second after the last act */
  async 'resume-idle' (s) {
    const { H } = await open(s, 'resume-idle')
    await H.h.resume(s.when + 1000)
    return H.commits
  },
  /** resume while one acknowledgement is held by the transport */
  async 'resume-held' (s) {
    const { H, P, at } = await open(s, 'resume-held')
    const sent = ok(await P.h.sendMessage(s.peerContact, 'a question', at(s.when + 1000)), 'send')
    const got = await H.h.receive(sent.outbound[0].envelope, s.when + 2000)
    const receipt = got.outbound.find((o) => o.type.includes('delivery-ack'))
    ok(await H.h.report({ digest: receipt.digest, status: 'awaiting-transport', reason: 'offline' }, s.when + 2000), 'report held')
    await H.mark()
    await H.h.resume(s.when + 3000)
    return H.commits
  },
}
