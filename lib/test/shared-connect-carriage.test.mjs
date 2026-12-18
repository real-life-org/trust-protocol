// shared-connect carriage (shared-connect-carriage.ts): the decisions a transport adapter asks for before
// it acts on a frame. One counterpart per enactment, taken at any time; anyone else a first contact, taken while
// the link lives, and only provisionally remembered. The rules one by one, broken inputs, the full boundary with
// real flow machines, and generated orders against a small model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sharedConnect as sc, sharedConnectCarriage as cc, sharedConnectFlow as fl } from '../dist/index.js'
import { rand, b64uOf } from '../dist/crypto.js'

const MED = { kind: 'tsp-mediator', address: 'did:web:relay.example.org' }
const seed = (n) => new Uint8Array(32).fill(n)
const partyOf = (n, method) => sc.partyFromSeeds(seed(n), seed(n + 100), [MED], 'P' + n, method)
const party = async (n, method) => (await partyOf(n, method)).messaging.did
const EXP = 1_800_000_000
const at = (s) => () => s * 1000
const live = EXP + sc.CLOCK_TOLERANCE_S - 1
const dead = EXP + sc.CLOCK_TOLERANCE_S
const PROPOSED = { send: [], events: [{ kind: 'proposed', name: null, relationshipDid: 'did:key:z', proposeId: 'p' }], finished: false }
const REFUSED = { send: [], events: [{ kind: 'refused', type: 'x', reason: 'proof' }], finished: false }

test('a first contact is taken while the link lives, with the tolerance, and not after', async () => {
  const a = await party(1, 'peer2')
  for (const [t, ok] of [[EXP - 600, true], [live, true], [dead, false], [dead + 86400, false]]) {
    const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(t) })
    const s = await g.sender(a)
    assert.equal(s.ok, true)
    const r = g.opened(s.peer, 'invite')
    assert.equal(r.ok, ok, `t=${t}`)
    if (ok) assert.equal(r.answer, true)
    else assert.equal(r.reason, 'after-expiry')
  }
})

test('the inviter\'s counterpart is the sender whose proposal the flow machine took, and only that; then at any time', async () => {
  const a = await party(1, 'peer2'), b = await party(2, 'peer2')
  let now = live
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: () => now * 1000 })
  assert.equal(g.counterpart(), null)
  // an invite, a document the machine refused: nobody is the counterpart
  const pb = (await g.sender(b)).peer
  assert.equal(g.opened(pb, 'invite').ok, true)
  assert.equal(g.took(pb, REFUSED), false)
  const pa = (await g.sender(a)).peer
  assert.equal(g.opened(pa, 'direct').ok, true)
  assert.equal(g.took(pa, PROPOSED), true)
  assert.equal(g.counterpart(), a)
  // a later proposal cannot move the counterpart
  assert.equal(g.took((await g.sender(b)).peer, PROPOSED), false)
  assert.equal(g.counterpart(), a)
  now = dead + 86400
  assert.deepEqual(g.opened((await g.sender(a)).peer, 'direct'), { ok: true, answer: false })
  assert.deepEqual(g.opened((await g.sender(b)).peer, 'invite'), { ok: false, reason: 'after-expiry' })
})

test('took reads the holder\'s result too: sharedconnect.pending pins the counterpart, a refusal does not', async () => {
  const a = await party(1, 'peer2')
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  const pa = (await g.sender(a)).peer
  g.opened(pa, 'direct')
  assert.equal(g.took(pa, { ok: false, code: 'link-invalid' }), false)
  assert.equal(g.took(pa, { ok: true, events: [{ type: 'sharedconnect.received' }] }), false)
  assert.equal(g.took(pa, { ok: true, events: [{ type: 'prompt.opened' }, { type: 'sharedconnect.pending', id: 'e', promptId: 'p', name: null }] }), true)
  assert.equal(g.counterpart(), a)
})

test('the responder takes its counterpart alone, at any time; a gate made again after a restart takes the counterpart it is given', async () => {
  const inviter = await party(3, 'peer2'), other = await party(4, 'peer2')
  const r = new cc.CarriageGate({ role: 'responder', exp: EXP, counterpart: inviter, now: at(dead + 3600) })
  assert.deepEqual(await r.sender(other), { ok: false, reason: 'not-the-counterpart' })
  const s = await r.sender(inviter)
  assert.deepEqual(r.opened(s.peer, 'direct'), { ok: true, answer: false })
  const again = new cc.CarriageGate({ role: 'inviter', exp: EXP, counterpart: other, now: at(dead + 3600) })
  assert.deepEqual(again.opened((await again.sender(other)).peer, 'direct'), { ok: true, answer: false })
  assert.deepEqual(again.opened((await again.sender(inviter)).peer, 'invite'), { ok: false, reason: 'after-expiry' })
})

test('a short form reads against a long form whose frame opened here, or the counterpart\'s', async () => {
  const long = await party(5, 'peer4'), short = sc.peer4Short(long)
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  assert.deepEqual(await g.sender(short), { ok: false, reason: 'not-a-peer-did' }, 'nothing seen yet')
  const named = await g.sender(long)
  assert.deepEqual(await g.sender(short), { ok: false, reason: 'not-a-peer-did' }, 'named, not opened')
  assert.equal(g.opened(named.peer, 'invite').ok, true)
  assert.equal((await g.sender(short)).ok, true)
  const r = new cc.CarriageGate({ role: 'responder', exp: EXP, counterpart: long, now: at(dead) })
  assert.equal((await r.sender(short)).ok, true)
})

test('first contacts are provisional: beyond CARRIAGE_HELD_MAX the least recently used long form goes, nothing is refused, the counterpart\'s stays', async () => {
  const p4 = []
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX + 2; i++) p4.push(await party(200 + i, 'peer4'))
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  const first = (await g.sender(p4[0])).peer
  assert.equal(g.opened(first, 'direct').ok, true); assert.equal(g.took(first, PROPOSED), true)
  for (const d of p4.slice(1)) assert.equal(g.opened((await g.sender(d)).peer, 'invite').ok, true, 'never refused')
  assert.equal((await g.sender(sc.peer4Short(p4[0]))).ok, true, 'the counterpart\'s long form stays')
  assert.equal((await g.sender(sc.peer4Short(p4[1]))).ok, false, 'the least recently used first contact went')
  assert.equal((await g.sender(sc.peer4Short(p4.at(-1)))).ok, true)
})

test('the full boundary with real flow machines: more first contacts than the bound, then a proposal the inviter takes; its delayed issue after the expiry is taken', async () => {
  const inv = await partyOf(10, 'peer2'), resp = await partyOf(11, 'peer4')
  let now = (EXP - 300) * 1000
  const id = sc.challengeOf16(rand(16))
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: () => now })
  const inviter = new fl.Inviter(inv, { id, exp: EXP }, { newId: () => b64uOf(rand(16)) })
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX + 5; i++) assert.equal(g.opened((await g.sender(await party(300 + i, 'peer4'))).peer, 'invite').ok, true)
  const link = await sc.sharedConnectLink({ from: inv.messaging.did, id, exp: EXP }, undefined, EXP - 300)
  const read = await sc.readSharedConnectLink(link, EXP - 300)
  assert.equal(read.ok, true)
  const responder = new fl.Responder(resp, read.link, sc.challengeOf16(rand(16)), 'scan', { newId: () => b64uOf(rand(16)) })
  const rg = new cc.CarriageGate({ role: 'responder', exp: EXP, counterpart: inv.messaging.did, now: () => now })
  const [propose] = (await responder.start(now)).send
  const ps = await g.sender(resp.messaging.did)
  assert.equal(g.opened(ps.peer, 'direct').ok, true)
  const got = await inviter.receive(propose, ps.peer.did, now)
  assert.ok(got.events.some((e) => e.kind === 'proposed'), JSON.stringify(got.events))
  assert.equal(g.took(ps.peer, got), true)
  const accepted = await inviter.accept(now += 1000, 'displayed')
  let back = []
  for (const d of accepted.send) {
    const s = await rg.sender(inv.messaging.did); assert.equal(rg.opened(s.peer, 'direct').ok, true)
    const r = await responder.receive(d, s.peer.did, now += 1000); rg.took(s.peer, r); back.push(...r.send)
  }
  assert.ok(back.length > 0)
  // the responder's documents arrive a day after the link expired, under its short form
  now = (dead + 86400) * 1000
  for (let round = 0; round < 4 && back.length; round++) {
    const out = []
    for (const d of back) {
      const s = await g.sender(sc.peer4Short(resp.messaging.did))
      assert.equal(s.ok, true, 'the short form reads')
      assert.deepEqual(g.opened(s.peer, 'direct'), { ok: true, answer: false }, 'the counterpart after the expiry')
      const r = await inviter.receive(d, s.peer.did, now)
      assert.ok(!r.events.some((e) => e.kind === 'refused'), JSON.stringify(r.events))
      out.push(...r.send)
    }
    back = []
    for (const d of out) { const r = await responder.receive(d, inv.messaging.did, now); back.push(...r.send) }
  }
  assert.equal(inviter.complete, true)
})

test('opened and took take only a peer this gate read, and an allowed kind', async () => {
  const a = await party(1, 'peer2')
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  const other = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  const foreign = (await other.sender(a)).peer
  assert.deepEqual(g.opened(foreign, 'invite'), { ok: false, reason: 'not-read' })
  assert.deepEqual(g.opened({ ...foreign }, 'invite'), { ok: false, reason: 'not-read' })
  assert.equal(g.took(foreign, PROPOSED), false)
  assert.equal(g.counterpart(), null)
  const mine = (await g.sender(a)).peer
  assert.deepEqual(g.opened(mine, 'bogus'), { ok: false, reason: 'not-read' })
  assert.deepEqual(g.opened(null, 'invite'), { ok: false, reason: 'not-read' })
  for (const res of [null, {}, { events: 'x' }, { events: [null, 3] }, REFUSED]) assert.equal(g.took(mine, res), false)
  assert.equal(g.counterpart(), null)
})

test('broken input to sender never throws; a broken constructor input is refused at once', async () => {
  const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: at(live) })
  for (const v of [undefined, null, 42, {}, [], '', 'did:peer:2', 'did:peer:2.Vz', 'did:peer:4', 'did:peer:4zzz', 'did:peer:4zQm:zzz', 'did:key:z6Mk', 'x'.repeat(100000), 'did:peer:4z' + 'a'.repeat(5000)]) {
    assert.deepEqual(await g.sender(v), { ok: false, reason: 'not-a-peer-did' })
  }
  for (const bad of [undefined, {}, { exp: 1 }, { role: 'x', exp: 1 }, { role: 'inviter', exp: NaN }, { role: 'inviter', exp: '1' }, { role: 'inviter', exp: 1, counterpart: 5 }, { role: 'inviter', exp: 1, now: 3 }, { role: 'responder', exp: 1 }]) {
    assert.throws(() => new cc.CarriageGate(bad), TypeError)
  }
})

// Generated orders: frames from four senders (did:peer:2, did:peer:4 in long and short form), of each kind, opened
// or not, documents the machine takes as the proposal or refuses, and the clock through the expiry. The model: a
// frame is taken iff its sender is the counterpart or the link lives; the counterpart is the first sender whose
// proposal was taken; a short form reads iff a long-form frame of that sender was taken before.
test('generated orders agree with the model', async () => {
  const p2 = await party(1, 'peer2'), p4 = await party(2, 'peer4'), q4 = await party(3, 'peer4'), r2 = await party(4, 'peer2')
  const senders = [p2, r2, p4, sc.peer4Short(p4), q4, sc.peer4Short(q4)]
  let rnd = 0x2545f491
  const next = (n) => { rnd ^= rnd << 13; rnd ^= rnd >>> 17; rnd ^= rnd << 5; return (rnd >>> 0) % n }
  for (let run = 0; run < 300; run++) {
    let t = EXP - 30
    const g = new cc.CarriageGate({ role: 'inviter', exp: EXP, now: () => t * 1000 })
    let counterpart = null
    const learned = new Set()
    for (let step = 0; step < 14; step++) {
      t += next(3) === 0 ? next(120) : 0
      const vid = senders[next(senders.length)]
      const kind = ['invite', 'control', 'direct'][next(3)]
      const canon = sc.peer4Short(vid) ?? vid
      const isShort = sc.peer4Short(vid) === vid
      const s = await g.sender(vid)
      assert.equal(s.ok, !isShort || learned.has(canon), `run ${run} step ${step}: read ${vid.slice(0, 16)}`)
      if (!s.ok || next(4) === 0) continue
      const r = g.opened(s.peer, kind)
      const taken = canon === counterpart || t < EXP + sc.CLOCK_TOLERANCE_S
      assert.equal(r.ok, taken, `run ${run} step ${step}: take ${kind} at ${t - EXP}`)
      if (!taken) continue
      if (!isShort && sc.peer4Short(vid)) learned.add(canon)
      if (kind === 'direct') {
        const proposed = next(2) === 0
        const is = g.took(s.peer, proposed ? PROPOSED : REFUSED)
        if (proposed && counterpart === null) counterpart = canon
        assert.equal(is, canon === counterpart, `run ${run} step ${step}: took`)
      }
    }
  }
})
