// shared-connect over vrc/relationships/propose/0.2 (registry #1624): the responder proposing in 0.2, the
// inviter answering in the version it is asked in, a decline as the response `accept: false`, a proposal on a
// spent handle answered with a decline in its version, both decline forms read, the response forms 0.2 forbids,
// a response in the other version, and the back-code carrying the version.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sharedConnect as sc, sharedConnectFlow as fl } from '../dist/index.js'
import { hkdf } from '../dist/crypto.js'

const te = new TextEncoder()
const seed = (label) => hkdf(te.encode('shared-connect propose 0.2 test seed'), label)
const MED = { kind: 'tsp-mediator', address: 'did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de' }
const T0 = Date.parse('2026-12-18T10:00:00Z')
let n = 0
const newId = () => 'id-' + String(++n).padStart(4, '0')
const challenge = async (label) => sc.challengeOf16(await hkdf(te.encode('challenge'), label, 16))
const kinds = (r) => r.events.map((e) => e.kind)
const R02 = sc.TASK_PROPOSE_02 + '#response'

async function setup (version = '0.2', o = {}) {
  const inviter = await sc.partyFromSeeds(await seed('inv/msg'), await seed('inv/pair'), [MED], 'Anton')
  const responder = await sc.partyFromSeeds(await seed('res/msg'), await seed('res/pair'), [MED], 'Day')
  const id = await challenge('inviter'), ch = await challenge('responder'), exp = Math.floor(T0 / 1000) + 600
  const link = await sc.sharedConnectLink({ from: inviter.messaging.did, id, exp, label: 'Anton' }, undefined, Math.floor(T0 / 1000))
  const read = await sc.readSharedConnectLink(link, Math.floor(T0 / 1000)); assert.ok(read.ok)
  const I = new fl.Inviter(inviter, { id, exp }, { newId })
  const R = new fl.Responder(responder, read.link, ch, 'scan', { newId, proposeVersion: version, ...o })
  return { inviter, responder, id, ch, exp, read, I, R }
}

test('propose 0.2: a full enactment, the inviter answering in 0.2', async () => {
  const { inviter, responder, I, R } = await setup('0.2')
  let t = T0
  const p = await R.start(t); assert.equal(p.send[0].type, sc.TASK_PROPOSE_02)
  assert.deepEqual(kinds(await I.receive(p.send[0], responder.messaging.did, t += 1000)), ['proposed'])
  const acc = await I.accept(t += 1000, 'displayed')
  assert.deepEqual(acc.send.map((d) => d.type), [R02, sc.TASK_ISSUE])
  assert.deepEqual(acc.send[0].payload, { accept: true, relationshipDid: inviter.pair.anchor })
  const a = await R.receive(acc.send[0], inviter.messaging.did, t += 1000)
  assert.deepEqual(kinds(a), ['accepted'])
  const i = await R.receive(acc.send[1], inviter.messaging.did, t += 1000)
  const ri = await I.receive(a.send[0], responder.messaging.did, t += 1000)
  assert.deepEqual(kinds(await I.receive(i.send[0], responder.messaging.did, t += 1000)), ['receipted', 'complete'])
  assert.deepEqual(kinds(await R.receive(ri.send[0], inviter.messaging.did, t += 1000)), ['receipted', 'complete'])
  // the proposal redelivered: the 0.2 acceptance goes out again
  const re = await I.receive(p.send[0], responder.messaging.did, t += 1000)
  assert.deepEqual(re.send.map((d) => d.type), [R02, sc.TASK_ISSUE])
})

test('propose 0.2: the decline is the response accept: false; the responder reads it, with and without a reason', async () => {
  for (const reason of [undefined, 'Not now, sorry.']) {
    const { inviter, responder, I, R } = await setup('0.2')
    let t = T0
    const p = await R.start(t)
    await I.receive(p.send[0], responder.messaging.did, t += 1000)
    const d = await I.decline(t += 1000, reason)
    assert.equal(d.send.length, 1); assert.equal(d.send[0].type, R02)
    assert.deepEqual(d.send[0].payload, reason === undefined ? { accept: false } : { accept: false, reason })
    assert.equal(d.send[0].threadId, p.send[0].id); assert.equal(d.send[0].ceremony.step, 'propose')
    const got = await R.receive(d.send[0], inviter.messaging.did, t += 1000)
    assert.deepEqual(got.events, [{ kind: 'declined', message: reason ?? null, spent: false }]); assert.ok(got.finished && R.declined)
    // again: a duplicate
    assert.deepEqual(kinds(await R.receive(d.send[0], inviter.messaging.did, t += 1000)), ['ignored'])
    // the proposal again at the inviter: the decline again
    assert.deepEqual((await I.receive(p.send[0], responder.messaging.did, t += 1000)).send.map((x) => x.type), [R02])
  }
})

test('propose 0.2: a proposal on a spent handle is answered accept: false in its version; nothing is kept', async () => {
  const { inviter, responder, I, R, id } = await setup('0.1')
  let t = T0
  const p = await R.start(t)
  await I.receive(p.send[0], responder.messaging.did, t += 1000)
  const other = await sc.partyFromSeeds(await seed('x/msg'), await seed('x/pair'), [MED], 'X')
  const before = JSON.stringify(I.snapshot())
  for (const version of ['0.2', '0.1']) {
    const p2 = await sc.propose(other, inviter.messaging.did, id, await challenge('x' + version), t, undefined, version)
    const r2 = await I.receive(p2, other.messaging.did, t += 1000)
    assert.deepEqual(kinds(r2), ['refused']); assert.equal(r2.events[0].reason, 'second-propose')
    assert.equal(r2.send.length, 1); assert.equal(r2.send[0].recipient, other.messaging.did); assert.equal(r2.send[0].threadId, p2.id)
    // marked as the answer to a spent handle, so the proposer's app tells it from a person's decline
    const mark = { [sc.RLTP_EXT]: { spent: true } }
    if (version === '0.2') assert.deepEqual([r2.send[0].type, r2.send[0].payload], [R02, { accept: false, reason: sc.SPENT_REASON, ext: mark }])
    else assert.deepEqual([r2.send[0].type, r2.send[0].payload.code, r2.send[0].payload.message, r2.send[0].payload.details], [sc.TASK_ERROR, sc.DECLINE_CODE, sc.SPENT_REASON, mark])
    assert.equal(sc.isSpentDecline(r2.send[0]), true)
    // the proposer's machine reads it as a decline that is spent
    const R2 = new fl.Responder(other, { from: inviter.messaging.did, id, exp: Math.floor(T0 / 1000) + 600, label: null }, p2.id, 'scan', { newId }, { role: 'responder', link: { from: inviter.messaging.did, id, exp: Math.floor(T0 / 1000) + 600, label: null }, challenge: p2.id, channel: 'scan', propose: p2, accept: null, decline: null, failed: null, issueMine: null, issueTheirs: null, receiptMine: null, receiptTheirs: null, held: [] })
    assert.deepEqual((await R2.receive(r2.send[0], inviter.messaging.did, t)).events, [{ kind: 'declined', message: sc.SPENT_REASON, spent: true }])
    assert.equal(await sc.checkDecline(r2.send[0], p2, inviter.messaging.did, t), null)
    assert.equal(sc.declineMessage(r2.send[0]), sc.SPENT_REASON)
  }
  assert.equal(JSON.stringify(I.snapshot()), before, 'the answers changed nothing')
  // the first proposal is still the one the person decides on
  assert.equal(I.pending.relationshipDid, responder.pair.anchor)
  // a proposal that does not check (another handle, a forged signature, after the link) is not answered
  const pOther = await sc.propose(other, inviter.messaging.did, await challenge('elsewhere'), await challenge('y'), t, undefined, '0.2')
  const rOther = await I.receive(pOther, other.messaging.did, t += 1000)
  assert.deepEqual([rOther.send.length, rOther.events[0].reason], [0, 'enactment'])
  const p4 = await sc.propose(other, inviter.messaging.did, id, await challenge('z'), t, undefined, '0.2')
  const forged = { ...p4, payload: { ...p4.payload, relationshipDid: responder.pair.anchor } }
  const rForged = await I.receive(forged, other.messaging.did, t += 1000)
  assert.deepEqual([rForged.send.length, rForged.events[0].reason], [0, 'proof'])
  const late = await I.receive(p4, other.messaging.did, (Math.floor(T0 / 1000) + 600 + sc.CLOCK_TOLERANCE_S) * 1000)
  assert.deepEqual([late.send.length, late.events[0].reason], [0, 'expired-link'])
  // a sender that is not the TSP sender is refused before any check
  const rIss = await I.receive(p4, responder.messaging.did, t += 1000)
  assert.deepEqual([rIss.send.length, rIss.events[0].reason], [0, 'issuer'])
})

test('propose 0.2: a 0.1 counterparty\'s declined error is read as the decline of a 0.2 proposal', async () => {
  const { inviter, responder, I, R } = await setup('0.2')
  let t = T0
  const p = await R.start(t)
  // the inviter answers in the error form whatever the version (a 0.1 counterparty that reads 0.2 proposals)
  const err = await sc.decline(inviter, { ...p.send[0], type: sc.TASK_PROPOSE }, t += 1000, newId(), 'no')
  assert.equal(err.type, sc.TASK_ERROR)
  // its inResponseTo names the 0.1 type, which the reader does not hold against it
  const got = await R.receive(err, inviter.messaging.did, t += 1000)
  assert.deepEqual(got.events, [{ kind: 'declined', message: 'no', spent: false }])
  void I
})

test('propose 0.2: response forms 0.2 forbids, and a response in the other version, are refused', async () => {
  const { inviter, responder, I, R } = await setup('0.2')
  let t = T0
  const p = await R.start(t)
  await I.receive(p.send[0], responder.messaging.did, t += 1000)
  const acc = (await I.accept(t += 1000, 'displayed')).send[0]
  const resign = async (doc, payload, type = doc.type) => {
    const { proof, ...rest } = doc
    return sc.signStep(inviter.messaging, { ...rest, type, payload }, rest.issuedAt)
  }
  const bad = [
    [{ accept: true }, 'payload'],
    [{ accept: true, relationshipDid: inviter.pair.anchor, reason: 'x' }, 'payload'],
    [{ accept: 'true', relationshipDid: inviter.pair.anchor }, 'payload'],
    [{ relationshipDid: inviter.pair.anchor }, 'payload'],
    [{ accept: true, relationshipDid: inviter.pair.anchor, extra: 1 }, 'payload'],
  ]
  for (const [payload, why] of bad) assert.equal(await sc.checkAccept(await resign(acc, payload), p.send[0], inviter.messaging.did, t), why, JSON.stringify(payload))
  const badDecline = [
    { accept: false, relationshipDid: inviter.pair.anchor },
    { accept: false, witnessed: false },
    { accept: false, reason: '' },
    { accept: false, reason: 'x'.repeat(1025) },
  ]
  for (const payload of badDecline) assert.equal(await sc.checkDecline(await resign(acc, payload), p.send[0], inviter.messaging.did, t), 'payload', JSON.stringify(payload))
  assert.equal(await sc.checkDecline(await resign(acc, { accept: false, reason: 'x'.repeat(1024) }), p.send[0], inviter.messaging.did, t), null)
  // the other version: a 0.1 acceptance or a 0.2 decline for a proposal of the other version
  assert.equal(await sc.checkAccept(await resign(acc, acc.payload, sc.TASK_PROPOSE + '#response'), p.send[0], inviter.messaging.did, t), 'type')
  const p01 = { ...p.send[0], type: sc.TASK_PROPOSE }
  assert.equal(await sc.checkDecline(await resign(acc, { accept: false }), p01, inviter.messaging.did, t), 'type')
  // an acceptance read as a decline is not one, and the responder takes the real one afterwards
  assert.equal(await sc.checkDecline(acc, p.send[0], inviter.messaging.did, t), 'not-a-decline')
  assert.deepEqual(kinds(await R.receive(acc, inviter.messaging.did, t += 1000)), ['accepted'])
})

test('propose 0.2: the back-code carries the version and rebuilds the proposal exactly; an unknown version reads as no code', async () => {
  for (const version of ['0.1', '0.2']) {
    const { inviter, responder, id, R } = await setup(version, { card: true })
    const p = (await R.start(T0)).send[0]
    const code = sc.backCodeOf(p)
    assert.equal(code.includes('&v=0.2'), version === '0.2')
    const read = await sc.readBackCode(code, { did: inviter.messaging.did, id })
    assert.equal(JSON.stringify(read.propose), JSON.stringify(p))
    assert.equal(await sc.checkPropose(read.propose, { did: inviter.messaging.did, id, exp: Math.floor(T0 / 1000) + 600 }, T0 + 1000), null)
    if (version === '0.2') {
      assert.equal(await sc.readBackCode(code.replace('&v=0.2', '&v=0.3'), { did: inviter.messaging.did, id }), null)
      assert.equal(await sc.readBackCode(code.replace('&v=0.2', ''), { did: inviter.messaging.did, id }).then((r) => r && sc.checkPropose(r.propose, { did: inviter.messaging.did, id, exp: Math.floor(T0 / 1000) + 600 }, T0 + 1000)), 'proof', 'without v the rebuilt 0.1 proposal does not verify')
    }
    void responder
  }
})
