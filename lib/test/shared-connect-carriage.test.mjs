// shared-connect carriage (shared-connect-carriage.ts): the decisions a transport adapter asks for before
// it acts on a frame. The rules one by one, broken inputs, and generated orders of frames, senders and
// time checked against a small model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sharedConnect as sc, sharedConnectCarriage as cc } from '../dist/index.js'

const MED = { kind: 'tsp-mediator', address: 'did:web:relay.example.org' }
const seed = (n) => new Uint8Array(32).fill(n)
const party = async (n, method) => (await sc.partyFromSeeds(seed(n), seed(n + 100), [MED], 'P' + n, method)).messaging.did
const EXP = 1_800_000_000
const at = (s) => () => s * 1000
const live = EXP + sc.CLOCK_TOLERANCE_S - 1
const dead = EXP + sc.CLOCK_TOLERANCE_S
const TAKEN = { send: [], events: [{ kind: 'proposed' }], finished: false }
const REFUSED = { send: [], events: [{ kind: 'refused', type: 'x', reason: 'proof' }], finished: false }
const IGNORED = { send: [], events: [{ kind: 'ignored', type: 'x', why: 'duplicate' }], finished: false }

test('a first contact is taken while the link lives, with the tolerance, and not after', async () => {
  const a = await party(1, 'peer2')
  for (const [t, ok] of [[EXP - 600, true], [live, true], [dead, false], [dead + 86400, false]]) {
    const g = new cc.CarriageGate({ exp: EXP, now: at(t) })
    const s = await g.sender(a)
    assert.equal(s.ok, true)
    const r = g.opened(s.peer, 'invite')
    assert.equal(r.ok, ok, `t=${t}`)
    if (ok) assert.equal(r.answer, true)
    else assert.equal(r.reason, 'after-expiry')
  }
})

test('a relationship formed while live holds after expiry; an accept (control) forms none', async () => {
  const a = await party(1, 'peer2'), b = await party(2, 'peer2')
  let now = live
  const g = new cc.CarriageGate({ exp: EXP, now: () => now * 1000 })
  const pa = (await g.sender(a)).peer
  assert.deepEqual(g.opened(pa, 'direct'), { ok: true, answer: false })
  assert.equal(g.took(pa, TAKEN), true, 'the flow took the document: the sender is related')
  const pb = (await g.sender(b)).peer
  assert.deepEqual(g.opened(pb, 'control'), { ok: true, answer: false })
  now = dead + 1000
  assert.equal(g.opened((await g.sender(a)).peer, 'direct').ok, true, 'the related sender')
  assert.deepEqual(g.opened((await g.sender(b)).peer, 'direct'), { ok: false, reason: 'after-expiry' }, 'an accept formed no relationship')
})

test('the responder takes its counterpart alone, at any time', async () => {
  const inviter = await party(3, 'peer2'), other = await party(4, 'peer2')
  const g = new cc.CarriageGate({ exp: EXP, counterpart: inviter, now: at(dead + 3600) })
  assert.deepEqual(await g.sender(other), { ok: false, reason: 'not-the-counterpart' })
  const s = await g.sender(inviter)
  assert.equal(s.ok, true)
  assert.deepEqual(g.opened(s.peer, 'direct'), { ok: true, answer: false })
})

test('a short form is read only against a long form whose frame opened here (or the link\'s counterpart)', async () => {
  const long = await party(5, 'peer4'), short = sc.peer4Short(long)
  assert.ok(short && short !== long)
  const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
  assert.deepEqual(await g.sender(short), { ok: false, reason: 'not-a-peer-did' }, 'nothing seen yet')
  // the long form named by a frame that never opened: nothing is learned
  const named = await g.sender(long)
  assert.equal(named.ok, true)
  assert.deepEqual(await g.sender(short), { ok: false, reason: 'not-a-peer-did' }, 'named, not opened')
  assert.equal(g.opened(named.peer, 'invite').ok, true)
  const s = await g.sender(short)
  assert.equal(s.ok, true)
  assert.ok(sc.sameVid(s.peer.did, long))
  // the responder knows the inviter's long form from the link
  const r = new cc.CarriageGate({ exp: EXP, counterpart: long, now: at(live) })
  assert.equal((await r.sender(short)).ok, true)
})

test('opened takes only a peer this gate read, and an allowed kind', async () => {
  const a = await party(1, 'peer2')
  const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
  const other = new cc.CarriageGate({ exp: EXP, now: at(live) })
  const foreign = (await other.sender(a)).peer
  assert.deepEqual(g.opened(foreign, 'invite'), { ok: false, reason: 'not-read' })
  assert.deepEqual(g.opened({ ...foreign }, 'invite'), { ok: false, reason: 'not-read' })
  const mine = (await g.sender(a)).peer
  assert.deepEqual(g.opened(mine, 'bogus'), { ok: false, reason: 'not-read' })
  assert.deepEqual(g.opened(null, 'invite'), { ok: false, reason: 'not-read' })
})

test('at most CARRIAGE_HELD_MAX senders: the next new one is refused full, the held ones go on', async () => {
  const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
  const dids = []
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX + 1; i++) dids.push(await party(10 + i, 'peer2'))
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX; i++) assert.equal(g.opened((await g.sender(dids[i])).peer, 'invite').ok, true)
  assert.deepEqual(g.opened((await g.sender(dids[cc.CARRIAGE_HELD_MAX])).peer, 'invite'), { ok: false, reason: 'full' })
  assert.equal(g.opened((await g.sender(dids[0])).peer, 'direct').ok, true)
})

test('one cap over all senders held: long forms and relationships count together, in either order; a held sender may still become related', async () => {
  const p2 = [], p4 = []
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX; i++) p2.push(await party(200 + i, 'peer2'))
  for (let i = 0; i < 2; i++) p4.push(await party(400 + i, 'peer4'))
  // relationships first: the 65th sender is refused, also by a control frame that would only learn its long form
  {
    const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
    for (const d of p2) assert.equal(g.opened((await g.sender(d)).peer, 'invite').ok, true)
    assert.deepEqual(g.opened((await g.sender(p4[0])).peer, 'control'), { ok: false, reason: 'full' })
    assert.deepEqual(await g.sender(sc.peer4Short(p4[0])), { ok: false, reason: 'not-a-peer-did' }, 'its short form was not learned')
  }
  // long forms first: 63 related, one did:peer:4 learned by a control frame; at the cap it may still relate, a new one may not
  {
    const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
    for (const d of p2.slice(0, cc.CARRIAGE_HELD_MAX - 1)) assert.equal(g.opened((await g.sender(d)).peer, 'invite').ok, true)
    assert.equal(g.opened((await g.sender(p4[0])).peer, 'control').ok, true)
    assert.equal(g.opened((await g.sender(sc.peer4Short(p4[0]))).peer, 'invite').ok, true, 'a known sender becomes related at the cap')
    assert.deepEqual(g.opened((await g.sender(p4[1])).peer, 'control'), { ok: false, reason: 'full' })
    assert.deepEqual(g.opened((await g.sender(p2[cc.CARRIAGE_HELD_MAX - 1])).peer, 'invite'), { ok: false, reason: 'full' })
  }
})

test('a document the flow refused or ignored leaves no trace: no relationship, no long form, no place under the cap', async () => {
  const p4 = await party(500, 'peer4'), short = sc.peer4Short(p4)
  let now = live
  const g = new cc.CarriageGate({ exp: EXP, now: () => now * 1000 })
  const s = await g.sender(p4)
  assert.deepEqual(g.opened(s.peer, 'direct'), { ok: true, answer: false })
  for (const res of [REFUSED, IGNORED, null, {}, { events: 'x' }, { events: [null] }]) assert.equal(g.took(s.peer, res), false)
  assert.deepEqual(await g.sender(short), { ok: false, reason: 'not-a-peer-did' }, 'no long form learned')
  now = dead
  assert.deepEqual(g.opened((await g.sender(p4)).peer, 'direct'), { ok: false, reason: 'after-expiry' }, 'no relationship')
  // capacity: 64 refused documents from 64 senders leave all 64 places free
  const h = new cc.CarriageGate({ exp: EXP, now: at(live) })
  const dids = []
  for (let i = 0; i < cc.CARRIAGE_HELD_MAX; i++) dids.push(await party(600 + i, 'peer2'))
  for (const d of dids) { const x = (await h.sender(d)).peer; h.opened(x, 'direct'); assert.equal(h.took(x, REFUSED), false) }
  for (const d of dids) assert.equal(h.opened((await h.sender(d)).peer, 'invite').ok, true)
  assert.equal(h.took((await h.sender(await party(700, 'peer2'))).peer, TAKEN), false, 'the cap holds for took too')
})

test('a document the flow took relates its sender across the expiry; took only for a peer this gate read', async () => {
  const p4 = await party(501, 'peer4')
  let now = live
  const g = new cc.CarriageGate({ exp: EXP, now: () => now * 1000 })
  const s = await g.sender(p4)
  g.opened(s.peer, 'direct')
  assert.equal(g.took(s.peer, TAKEN), true)
  now = dead + 86400
  const again = await g.sender(sc.peer4Short(p4))
  assert.equal(again.ok, true, 'the short form reads')
  assert.deepEqual(g.opened(again.peer, 'direct'), { ok: true, answer: false })
  const other = new cc.CarriageGate({ exp: EXP, now: at(live) })
  assert.equal(other.took(s.peer, TAKEN), false)
})

test('broken input to sender never throws; a broken constructor input is refused at once', async () => {
  const g = new cc.CarriageGate({ exp: EXP, now: at(live) })
  for (const v of [undefined, null, 42, {}, [], '', 'did:peer:2', 'did:peer:2.Vz', 'did:peer:4', 'did:peer:4zzz', 'did:peer:4zQm:zzz', 'did:key:z6Mk', 'x'.repeat(100000), 'did:peer:4z' + 'a'.repeat(5000)]) {
    assert.deepEqual(await g.sender(v), { ok: false, reason: 'not-a-peer-did' })
  }
  for (const bad of [undefined, {}, { exp: NaN }, { exp: '1' }, { exp: 1, counterpart: 5 }, { exp: 1, now: 3 }]) assert.throws(() => new cc.CarriageGate(bad), TypeError)
})

// Generated orders: frames from three senders (did:peer:2, a did:peer:4 sending its long form first or its
// short form first), of each kind, opened or not, with the clock moving forward through the expiry. The
// model: a frame is taken iff its sender is related or the link lives; a short form reads iff a long-form
// frame of the same sender opened before; an invite or a document taken relates its sender.
test('generated orders agree with the model', async () => {
  const p2 = await party(1, 'peer2'), p4 = await party(2, 'peer4'), q4 = await party(3, 'peer4')
  const senders = [p2, p4, sc.peer4Short(p4), q4, sc.peer4Short(q4)]
  let rnd = 0x2545f491
  const next = (n) => { rnd ^= rnd << 13; rnd ^= rnd >>> 17; rnd ^= rnd << 5; return (rnd >>> 0) % n }
  for (let run = 0; run < 200; run++) {
    let t = EXP - 30
    const g = new cc.CarriageGate({ exp: EXP, now: () => t * 1000 })
    const related = new Set(), learned = new Set()
    for (let step = 0; step < 12; step++) {
      t += next(3) === 0 ? next(120) : 0
      const vid = senders[next(senders.length)]
      const kind = ['invite', 'control', 'direct'][next(3)]
      const opens = next(4) !== 0
      const canon = sc.peer4Short(vid) ?? vid
      const isShort = sc.peer4Short(vid) === vid
      const s = await g.sender(vid)
      const expectRead = !isShort || learned.has(canon)
      assert.equal(s.ok, expectRead, `run ${run} step ${step}: read ${vid.slice(0, 16)}`)
      if (!s.ok || !opens) continue
      const r = g.opened(s.peer, kind)
      const liveNow = t < EXP + sc.CLOCK_TOLERANCE_S
      const taken = related.has(canon) || liveNow
      assert.equal(r.ok, taken, `run ${run} step ${step}: take ${kind} at ${t - EXP}`)
      if (!taken) { assert.equal(r.reason, 'after-expiry'); continue }
      assert.equal(r.answer, kind === 'invite')
      if (kind === 'direct') {
        // the flow machine takes the document or not; only a taken one records the sender
        const accepted = next(2) === 0
        assert.equal(g.took(s.peer, accepted ? TAKEN : (next(2) ? REFUSED : IGNORED)), accepted)
        if (!accepted) continue
      }
      if (kind !== 'control') related.add(canon)
      if (!isShort && sc.peer4Short(vid)) learned.add(canon)
    }
  }
})
