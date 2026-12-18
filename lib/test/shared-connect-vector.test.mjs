// vectors/shared-connect.json: every proof verifies, every receiving-side
// check passes, the link and the back-code read back to the documents, and
// every must-fail case fails for the stated reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sharedConnect as sc } from '../dist/index.js'
import { diVerify } from '../dist/crypto.js'

const V = JSON.parse(readFileSync(new URL('../../vectors/shared-connect.json', import.meta.url), 'utf8'))
const S = V.steps
const t = (s) => Date.parse(s)
const me = { did: V.inviter.messaging, id: V.challenges.inviter, exp: V.link.read.exp }

test('shared-connect vector: identifiers and link', async () => {
  assert.equal(V.ceremony, sc.CEREMONY_URI)
  assert.deepEqual(sc.parsePeer2(V.inviter.messaging).doc, V.inviter.document)
  assert.deepEqual(sc.parsePeer2(V.responder.messaging).relays, V.responder.relays)
  const r = (await sc.readSharedConnectLink(V.link.value, V.link.read.exp - 1))
  assert.ok(r.ok)
  assert.equal(r.link.from.did, V.inviter.messaging); assert.equal(r.link.id, V.challenges.inviter); assert.equal(r.link.label, 'Anton')
  assert.ok(V.link.value.length <= 450)
})

test('shared-connect vector: every step verifies and passes its check', async () => {
  for (const k of Object.keys(S)) assert.ok(await sc.verifyStep(S[k]), k)
  assert.equal(await sc.checkPropose(S.propose, me, t(S.propose.issuedAt) + 1000), null)
  assert.equal(await sc.checkAccept(S.accept, S.propose, V.inviter.messaging, t(S.accept.issuedAt) + 1000), null)
  assert.deepEqual(V.citation, { taskContext: S.propose.id, taskDigestMultibase: await sc.taskDigest(S.propose) })
  assert.equal(await sc.checkIssue(S['issue-inviter'], { issuerDid: V.inviter.messaging, myDid: V.responder.messaging, threadId: S.propose.id, enactment: V.challenges.inviter, step: 'issue-inviter', issuerPair: V.inviter.relationshipDid, myPair: V.responder.relationshipDid, propose: S.propose }, t(S['issue-inviter'].issuedAt) + 1000), null)
  assert.equal(await sc.checkIssue(S['issue-responder'], { issuerDid: V.responder.messaging, myDid: V.inviter.messaging, threadId: S.propose.id, enactment: V.challenges.inviter, step: 'issue-responder', issuerPair: V.responder.relationshipDid, myPair: V.inviter.relationshipDid, propose: S.propose }, t(S['issue-responder'].issuedAt) + 1000), null)
  assert.equal(await sc.checkReceipt(S['receipt-inviter'], S['issue-inviter'], { issuerDid: V.responder.messaging, myDid: V.inviter.messaging }, t(S['receipt-inviter'].issuedAt) + 1000), null)
  assert.equal(await sc.checkReceipt(S['receipt-responder'], S['issue-responder'], { issuerDid: V.inviter.messaging, myDid: V.responder.messaging }, t(S['receipt-responder'].issuedAt) + 1000), null)
  for (const k of ['issue-inviter', 'issue-responder']) {
    assert.ok(await diVerify(S[k].payload.vrc))
    assert.equal(S['receipt-' + k.slice(6)].payload.vrcDigestMultibase, S[k].payload.vrcDigestMultibase)
    assert.equal(S[k].threadId, S.propose.id); assert.equal(S[k].ceremony.enactment, V.challenges.inviter)
  }
  assert.deepEqual(Object.keys(S.accept.payload).sort(), ['accept', 'relationshipDid'])
  assert.equal(sc.channelOf(S['issue-inviter'].payload.vrc), 'displayed')
  assert.equal(sc.channelOf(S['issue-responder'].payload.vrc), 'scan')
  assert.deepEqual(S['issue-inviter'].payload.vrc['@context'], ['https://www.w3.org/ns/credentials/v2', 'https://registry.trustoverip.org/dtg/context/v1'], 'two registry contexts only')
  assert.ok(!S['issue-inviter'].payload.vrc.type.includes('EncounterCredential'))
})

test('shared-connect vector: the back-code rebuilds the propose', async () => {
  assert.deepEqual((await sc.proposeFromBackCode(V.backCode.value, me)), S.propose)
})

test('shared-connect vector: every must-fail case fails for its reason', async () => {
  for (const c of V.mustFail.links) {
    const r = (await sc.readSharedConnectLink(c.link, c.readAt))
    assert.ok(!r.ok && r.reason === c.reason, c.name + ': ' + (r.ok ? 'ok' : r.reason))
  }
  for (const c of V.mustFail.propose) assert.equal(await sc.checkPropose(c.document, c.me, t(c.at)), c.reason, c.name)
  for (const c of V.mustFail.accept) assert.equal(await sc.checkAccept(c.document, S.propose, V.inviter.messaging, t(S.accept.issuedAt) + 1000), c.reason, c.name)
  for (const c of V.mustFail.backCodes) {
    const rebuilt = (await sc.proposeFromBackCode(c.code, me))
    if (c.result === 'not a back-code') assert.equal(rebuilt, null, c.name)
    else assert.equal(await sc.checkPropose(rebuilt, me, t(S.propose.issuedAt) + 1000), c.reason, c.name)
  }
})

test('shared-connect vector: the codes of the offline path carry cards that rebuild and verify', async () => {
  const O = V.offline, S = V.steps
  const me = { did: V.inviter.messaging, id: V.challenges.inviter }
  const nowS = V.link.read.exp - 600
  const read = await sc.readSharedConnectLink(O.link.value, nowS)
  assert.equal(read.ok, true); assert.deepEqual(read.link.card, O.inviter.card)
  assert.equal(read.link.card.challenge.value, O.linkChallenge); assert.equal(await sc.linkCardChallenge(V.inviter.messaging, V.challenges.inviter, V.link.read.exp), O.linkChallenge); assert.equal(read.link.card.anchor, V.inviter.relationshipDid)
  assert.equal(O.link.value.length, O.link.length); assert.ok(O.link.length <= sc.LINK_BUDGET)
  // without the card's names it is the plain link
  assert.equal(O.link.value.replace(/&rel=[^&]*&t=[^&]*&ka=[^&]*&csig=[^&]*/, ''), V.link.value)
  const back = await sc.readBackCode(O.backCode.value, me)
  assert.deepEqual(back.propose, S.propose); assert.deepEqual(back.card, O.responder.card)
  assert.equal(back.card.challenge.value, O.backChallenge); assert.equal(await sc.backCardChallenge(V.responder.messaging, V.challenges.responder, V.challenges.inviter), O.backChallenge); assert.equal(back.card.anchor, V.responder.relationshipDid)
  assert.equal(sc.backCodeOf(S.propose, undefined, O.responder.card), O.backCode.value)
  for (const c of O.mustFail.links) assert.deepEqual(await sc.readSharedConnectLink(c.link, c.readAt), { ok: false, reason: c.reason }, c.name)
  for (const c of O.mustFail.backCodes) assert.equal(await sc.readBackCode(c.code, me), null, c.name)
})

test('shared-connect vector: the did:peer:4 variant resolves and passes its checks', async () => {
  const P = V.peer4
  for (const side of [P.inviter, P.responder]) {
    const p = await sc.parsePeer(side.messaging)
    assert.deepEqual(p.doc, side.document); assert.equal(p.ref, side.short); assert.deepEqual(p.relays, side.relays)
  }
  const r = await sc.readSharedConnectLink(P.link.value, V.link.read.exp - 1)
  assert.ok(r.ok); assert.equal(r.link.from.did, P.inviter.messaging)
  const me4 = { did: P.inviter.messaging, id: V.challenges.inviter, exp: V.link.read.exp }
  assert.equal(await sc.checkPropose(P.steps.propose, me4, t(P.steps.propose.issuedAt) + 1000), null)
  assert.equal(await sc.checkAccept(P.steps.accept, P.steps.propose, P.inviter.messaging, t(P.steps.accept.issuedAt) + 1000), null)
})


test('shared-connect vector: propose 0.2 decline and must-fail responses; the 0.1 forms a reader still takes', async () => {
  const P = V.steps.propose
  assert.equal(P.type, sc.TASK_PROPOSE_02); assert.equal(S.accept.type, sc.TASK_PROPOSE_02 + '#response')
  assert.ok(await sc.verifyStep(V.decline.document))
  assert.deepEqual(V.decline.document.payload, { accept: false, reason: 'Not now.' })
  assert.equal(await sc.checkDecline(V.decline.document, P, V.inviter.messaging, t(V.decline.document.issuedAt) + 1000), null)
  assert.equal(await sc.checkDecline(S.accept, P, V.inviter.messaging, t(S.accept.issuedAt) + 1000), 'not-a-decline')
  assert.equal(await sc.checkAccept(V.decline.document, P, V.inviter.messaging, t(V.decline.document.issuedAt) + 1000), 'accept-flag')
  for (const c of V.decline.mustFail) {
    const at = t(c.document.issuedAt) + 1000
    const r = c.check === 'accept' ? await sc.checkAccept(c.document, P, V.inviter.messaging, at) : await sc.checkDecline(c.document, P, V.inviter.messaging, at)
    assert.equal(r, c.reason, c.name)
  }
  assert.ok(await sc.verifyStep(V.decline.spent.document))
  assert.equal(await sc.checkDecline(V.decline.spent.document, P, V.inviter.messaging, t(V.decline.spent.document.issuedAt) + 1000), null)
  assert.equal(sc.isSpentDecline(V.decline.spent.document), true); assert.equal(sc.isSpentDecline(V.decline.document), false)
  assert.deepEqual(V.decline.spent.document.payload.ext, { [sc.RLTP_EXT]: { spent: true } })
  assert.ok(V.backCode.value.includes('&v=0.2'))
  const O = V.propose01, Q = O.steps
  for (const k of Object.keys(Q)) assert.ok(await sc.verifyStep(Q[k]), k)
  assert.deepEqual({ ...Q.propose, type: undefined, proof: undefined }, { ...P, type: undefined, proof: undefined }, 'the request differs only in its type')
  assert.equal(Q.propose.type, sc.TASK_PROPOSE); assert.equal(Q.accept.type, sc.TASK_PROPOSE + '#response'); assert.equal(Q.decline.type, sc.TASK_ERROR)
  assert.equal(await sc.checkPropose(Q.propose, me, t(Q.propose.issuedAt) + 1000), null)
  assert.equal(await sc.checkAccept(Q.accept, Q.propose, V.inviter.messaging, t(Q.accept.issuedAt) + 1000), null)
  assert.equal(await sc.checkDecline(Q.decline, Q.propose, V.inviter.messaging, t(Q.decline.issuedAt) + 1000), null)
  assert.equal(await sc.checkDecline(Q.decline, P, V.inviter.messaging, t(Q.decline.issuedAt) + 1000), null, 'a 0.1 declined error declines the 0.2 proposal too')
  assert.equal(await sc.checkAccept(Q.accept, P, V.inviter.messaging, t(Q.accept.issuedAt) + 1000), 'type', 'a 0.1 acceptance does not answer a 0.2 proposal')
  assert.ok(!O.backCode.value.includes('&v='))
  assert.equal(JSON.stringify(await sc.proposeFromBackCode(O.backCode.value, me)), JSON.stringify(Q.propose))
  for (const c of O.mustFail.backCodes) assert.equal(await sc.proposeFromBackCode(c.code, me), null, c.name)
})
