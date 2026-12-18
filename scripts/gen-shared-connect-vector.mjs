#!/usr/bin/env node
// Generates vectors/shared-connect.json: one complete enactment of the
// shared connection ceremony on registry Trust Tasks (shared-connect 0.1,
// trustoverip/dtgwg-trust-tasks-tf#1034 as revised on 5 November 2026;
// the link per trustoverip/dtgwg-vti-spec#86): the inviter's did:peer:2 and
// link, the responder's did:peer:2, the propose, the acceptance, both
// credentials with their issue documents and receipts, the enactment
// citation of the propose, the offline back-code of the propose, and the two codes with their cards. Everything is derived
// from two fixed seeds and fixed timestamps, so a second implementation
// reproduces every byte except where it uses its own keys.
//
//   usage: node scripts/gen-shared-connect-vector.mjs [--check]
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sharedConnect as sc } from '../lib/dist/index.js'
import { hkdf, xFromSeed, mkOfX } from '../lib/dist/crypto.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')
const FILE = join(ROOT, 'vectors/shared-connect.json')
const te = new TextEncoder()

const SEED = te.encode('rltp shared-connect vector seed 2026-11')
const seed = (label) => hkdf(SEED, label)
const fixedId = async (label) => sc.challengeOf16(await hkdf(SEED, 'id/' + label, 16))
const T = (s) => Date.parse('2026-11-07T10:00:' + s + 'Z')

const MED = { kind: 'tsp-mediator', address: 'wss://mediator.web-of-trust.de' }
const NOSTR = { kind: 'nostr-relay', address: 'wss://nostr.myceli.al' }

const inviter = await sc.partyFromSeeds(await seed('inviter/messaging'), await seed('inviter/pair'), [MED, NOSTR], 'Anton')
const responder = await sc.partyFromSeeds(await seed('responder/messaging'), await seed('responder/pair'), [MED], 'Day')

const inviterChallenge = sc.challengeOf16(Array.from({ length: 16 }, (_, i) => i))
const responderChallenge = sc.challengeOf16(Array.from({ length: 16 }, (_, i) => 0xf0 + i))
const exp = Math.floor(T('00') / 1000) + 600

const nowS = Math.floor(T('00') / 1000)
const link = (await sc.sharedConnectLink({ from: inviter.messaging.did, id: inviterChallenge, exp, label: 'Anton' }, undefined, nowS))
const read = (await sc.readSharedConnectLink(link, nowS))
if (!read.ok) throw new Error('link does not read: ' + read.reason)

const propose = await sc.propose(responder, read.link.from.did, read.link.id, responderChallenge, T('05'), undefined, '0.2')
const accept = await sc.accept(inviter, propose, T('07'), await fixedId('accept'))
const taskDigest = await sc.taskDigest(propose)
const vrcInviter = await sc.credential(inviter, propose.payload.relationshipDid, propose, 'displayed', T('07'))
const issueInviter = await sc.issue(inviter, propose.issuer, propose.id, inviterChallenge, 'issue-inviter', vrcInviter, T('07'), await fixedId('issue-inviter'))
const receiptInviter = await sc.receipt(responder, issueInviter, T('08'), await fixedId('receipt-inviter'))
const vrcResponder = await sc.credential(responder, accept.payload.relationshipDid, propose, 'scan', T('09'))
const issueResponder = await sc.issue(responder, inviter.messaging.did, propose.id, inviterChallenge, 'issue-responder', vrcResponder, T('09'), await fixedId('issue-responder'))
const receiptResponder = await sc.receipt(inviter, issueResponder, T('10'), await fixedId('receipt-responder'))
const backCode = sc.backCodeOf(propose)

// every check the receiving sides run must pass on the vector itself
const fail = (what) => { throw new Error('vector does not pass its own checks: ' + what) }
const me = { did: inviter.messaging.did, id: inviterChallenge, exp }
if (await sc.checkPropose(propose, me, T('06')) !== null) fail('propose')
if (await sc.checkAccept(accept, propose, inviter.messaging.did, T('08')) !== null) fail('accept')
if (await sc.checkIssue(issueInviter, { issuerDid: inviter.messaging.did, myDid: responder.messaging.did, threadId: propose.id, enactment: inviterChallenge, step: 'issue-inviter', issuerPair: inviter.pair.anchor, myPair: responder.pair.anchor, propose }, T('08')) !== null) fail('issue-inviter')
if (await sc.checkIssue(issueResponder, { issuerDid: responder.messaging.did, myDid: inviter.messaging.did, threadId: propose.id, enactment: inviterChallenge, step: 'issue-responder', issuerPair: responder.pair.anchor, myPair: inviter.pair.anchor, propose }, T('10')) !== null) fail('issue-responder')
if (await sc.checkReceipt(receiptInviter, issueInviter, { issuerDid: responder.messaging.did, myDid: inviter.messaging.did }, T('09')) !== null) fail('receipt-inviter')
if (await sc.checkReceipt(receiptResponder, issueResponder, { issuerDid: inviter.messaging.did, myDid: responder.messaging.did }, T('11')) !== null) fail('receipt-responder')
const rebuilt = (await sc.proposeFromBackCode(backCode, { did: inviter.messaging.did, id: inviterChallenge }))
if (JSON.stringify(rebuilt) !== JSON.stringify(propose)) fail('back-code')

// must-fail: what a reader or a receiving side refuses, with the expected reason
const otherDidKey = 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK'
const linkCases = [
  { name: 'repeated reserved name', link: link + '&_id=' + inviterChallenge, reason: 'repeated-param' },
  { name: 'the flow path on another host (VTI-LNK-043)', link: link.replace('https://link.trustoverip.org/t', 'https://example.org/t'), reason: 'unknown-flow' },
  { name: 'another flow', link: link.replace('/vti/flow/shared-connect/0.1', '/vti/flow/sign-in/0.1'), reason: 'unknown-flow' },
  { name: 'a did:key contact', link: link.replace(/_from=did:peer:2[^&]*/, '_from=' + otherDidKey), reason: 'unsupported-vid' },
  { name: '_id of 21 characters', link: link.replace('_id=' + inviterChallenge, '_id=' + inviterChallenge.slice(1)), reason: 'bad-id' },
  { name: '_exp beyond seven days', link: link.replace('_exp=' + exp, '_exp=' + (nowS + 8 * 86400)), reason: 'bad-exp' },
  { name: 'expired (read at _exp)', link, at: exp, reason: 'expired' },
  { name: 'http', link: link.replace('https://', 'http://'), reason: 'not-https' },
]
for (const c of linkCases) { const r = (await sc.readSharedConnectLink(c.link, c.at ?? nowS)); if (r.ok || r.reason !== c.reason) fail('link case ' + c.name + ': ' + (r.ok ? 'ok' : r.reason)) }
const lateProposeAt = (exp + 120) * 1000
const latePropose = await sc.propose(responder, inviter.messaging.did, inviterChallenge, responderChallenge, lateProposeAt, undefined, '0.2')
const proposeCases = [
  { name: 'propose for another inviter (recipient)', doc: propose, me: { ...me, did: responder.messaging.did }, at: T('06'), reason: 'recipient' },
  { name: 'propose under another _id (enactment)', doc: propose, me: { ...me, id: responderChallenge }, at: T('06'), reason: 'enactment' },
  { name: 'propose after the link expired, itself fresh', doc: latePropose, me, at: lateProposeAt + 1000, reason: 'expired-link' },
  { name: 'propose that arrives sixteen minutes after the code was shown: no age gate of its own, the link expired', doc: propose, me, at: T('05') + 16 * 60_000, reason: 'expired-link' },
  { name: 'propose with a changed name (proof)', doc: { ...propose, payload: { ...propose.payload, reason: 'Dan' } }, me, at: T('06'), reason: 'proof' },
  { name: 'propose with an unknown payload member', doc: { ...propose, payload: { ...propose.payload, extra: true } }, me, at: T('06'), reason: 'payload' },
]
for (const c of proposeCases) { const r = await sc.checkPropose(c.doc, c.me, c.at); if (r !== c.reason) fail('propose case ' + c.name + ': ' + r) }
const acceptWithReason = { ...accept, payload: { ...accept.payload, reason: 'Anton' } }
if (await sc.checkAccept(acceptWithReason, propose, inviter.messaging.did, T('08')) !== 'payload') fail('accept with reason')
const backCases = [
  { name: 'back-code with a repeated name', code: backCode + '&rel=' + otherDidKey },
  { name: 'back-code on another host with the path form', code: backCode.replace('https://link.trustoverip.org/t', 'https://example.org/t') },
]
for (const c of backCases) if ((await sc.proposeFromBackCode(c.code, me)) !== null) fail(c.name)
const backTampered = backCode.replace('n=Day', 'n=Dan')
if (await sc.checkPropose((await sc.proposeFromBackCode(backTampered, me)), me, T('06')) !== 'proof') fail('back-code tampered')

// the offline path: the link with the inviter's card, the back-code with the responder's. The pair's X25519 key
// derives from its own seed; the cards are the cards of the issue step, over each side's own challenge
const pairX = async (who) => mkOfX((await xFromSeed(await seed(who + '/pair/x25519'))).pubRaw)
const inviterC = { ...inviter, pair: { ...inviter.pair, keyAgreement: await pairX('inviter') } }
const responderC = { ...responder, pair: { ...responder.pair, keyAgreement: await pairX('responder') } }
const linkChallenge = await sc.linkCardChallenge(inviter.messaging.did, inviterChallenge, exp)
const cardInviter = await sc.issueCard(inviterC, linkChallenge, T('00'))
const backChallenge = await sc.backCardChallenge(responder.messaging.did, responderChallenge, inviterChallenge)
const cardResponder = await sc.issueCard(responderC, backChallenge, T('05'))
const linkCard = await sc.sharedConnectLink({ from: inviter.messaging.did, id: inviterChallenge, exp, label: 'Anton', card: cardInviter }, undefined, nowS)
const readCard = await sc.readSharedConnectLink(linkCard, nowS)
if (!readCard.ok || JSON.stringify(readCard.link.card) !== JSON.stringify(cardInviter)) fail('link with card')
const backCard = sc.backCodeOf(propose, undefined, cardResponder)
const readBack = await sc.readBackCode(backCard, me)
if (!readBack || JSON.stringify(readBack.propose) !== JSON.stringify(propose) || JSON.stringify(readBack.card) !== JSON.stringify(cardResponder)) fail('back-code with card')
const offlineLinkCases = [
  { name: 'link whose card names another key agreement key (the card\'s proof)', link: linkCard.replace('&ka=' + cardInviter.keyAgreement, '&ka=' + cardResponder.keyAgreement), reason: 'bad-card' },
  { name: 'link whose card was made for another handle', link: linkCard.replace('_id=' + inviterChallenge, '_id=' + responderChallenge), reason: 'bad-card' },
  { name: 'link whose expiry was changed (the card is over _from, _id and _exp)', link: linkCard.replace('_exp=' + exp, '_exp=' + (exp - 1)), reason: 'bad-card' },
  { name: 'link whose card stands under another messaging identity', link: linkCard.replace(inviter.messaging.did, responder.messaging.did), reason: 'bad-card' },
  { name: 'link with a second key agreement key', link: linkCard + '&ka=' + cardResponder.keyAgreement, reason: 'bad-card' },
  { name: 'link with the proof of a card and no key', link: linkCard.replace('&ka=' + cardInviter.keyAgreement, ''), reason: 'bad-card' },
]
for (const c of offlineLinkCases) { const r = await sc.readSharedConnectLink(c.link, nowS); if (r.ok || r.reason !== c.reason) fail('offline link case ' + c.name) }
const offlineBackCases = [
  { name: 'back-code whose card names another key agreement key', code: backCard.replace('&ka=' + cardResponder.keyAgreement, '&ka=' + cardInviter.keyAgreement) },
  { name: 'back-code whose card is the one of the link', code: backCard.replace('&ka=' + cardResponder.keyAgreement, '&ka=' + cardInviter.keyAgreement).replace('&csig=' + cardResponder.proof.proofValue, '&csig=' + cardInviter.proof.proofValue) },
]
for (const c of offlineBackCases) if ((await sc.readBackCode(c.code, me)) !== null) fail(c.name)

// the same enactment with did:peer:4 messaging identities (long form in the link and on the propose)
const inviter4 = await sc.partyFromSeeds(await seed('inviter/messaging'), await seed('inviter/pair'), [MED, NOSTR], 'Anton', 'peer4')
const responder4 = await sc.partyFromSeeds(await seed('responder/messaging'), await seed('responder/pair'), [MED], 'Day', 'peer4')
const link4 = (await sc.sharedConnectLink({ from: inviter4.messaging.did, id: inviterChallenge, exp, kind: 'link' }, undefined, nowS))
const propose4 = await sc.propose(responder4, inviter4.messaging.did, inviterChallenge, responderChallenge, T('05'), undefined, '0.2')
const accept4 = await sc.accept(inviter4, propose4, T('07'), await fixedId('accept'))
const vrcInviter4 = await sc.credential(inviter4, propose4.payload.relationshipDid, propose4, 'displayed', T('07'))
const issueInviter4 = await sc.issue(inviter4, propose4.issuer, propose4.id, inviterChallenge, 'issue-inviter', vrcInviter4, T('07'), await fixedId('issue-inviter'))
const me4 = { did: inviter4.messaging.did, id: inviterChallenge, exp }
if (await sc.checkPropose(propose4, me4, T('06')) !== null) fail('propose (peer4)')
if (await sc.checkAccept(accept4, propose4, inviter4.messaging.did, T('08')) !== null) fail('accept (peer4)')
if (await sc.checkIssue(issueInviter4, { issuerDid: inviter4.messaging.did, myDid: responder4.messaging.did, threadId: propose4.id, enactment: inviterChallenge, step: 'issue-inviter', issuerPair: inviter4.pair.anchor, myPair: responder4.pair.anchor, propose: propose4 }, T('08')) !== null) fail('issue-inviter (peer4)')

// propose 0.2 (registry #1624): the decline is the response; the response forms 0.2 forbids; the back-code of
// an unknown version. And the 0.1 forms a reader still takes (a counterparty that speaks 0.1): the same proposal
// in 0.1, its acceptance, and its decline as the trust-task-error `declined`
const decline = await sc.decline(inviter, propose, T('07'), await fixedId('decline'), 'Not now.')
if (await sc.checkDecline(decline, propose, inviter.messaging.did, T('08')) !== null) fail('decline')
// the answer to a proposal on a spent handle: a decline marked under RLTP's namespace (here for the same proposal, to
// show the form; on the wire it answers a second proposal)
const spentAnswer = await sc.decline(inviter, propose, T('07'), await fixedId('decline-spent'), sc.SPENT_REASON, { spent: true })
if (await sc.checkDecline(spentAnswer, propose, inviter.messaging.did, T('08')) !== null || !sc.isSpentDecline(spentAnswer) || sc.isSpentDecline(decline)) fail('spent answer')
const resigned = async (doc, payload, type = doc.type) => { const { proof, ...rest } = doc; return sc.signStep(inviter.messaging, { ...rest, type, payload }, rest.issuedAt) }
const responseCases = [
  { name: 'acceptance without relationshipDid', doc: await resigned(accept, { accept: true }), check: 'accept', reason: 'payload' },
  { name: 'acceptance in the 0.1 response type for a 0.2 proposal', doc: await resigned(accept, accept.payload, sc.TASK_PROPOSE + '#response'), check: 'accept', reason: 'type' },
  { name: 'decline naming a relationshipDid', doc: await resigned(decline, { accept: false, relationshipDid: inviter.pair.anchor }), check: 'decline', reason: 'payload' },
  { name: 'decline answering on witnessing', doc: await resigned(decline, { accept: false, witnessed: false }), check: 'decline', reason: 'payload' },
  { name: 'decline with a reason of 1025 code points', doc: await resigned(decline, { accept: false, reason: 'x'.repeat(1025) }), check: 'decline', reason: 'payload' },
  { name: 'decline with a changed reason (proof)', doc: { ...decline, payload: { ...decline.payload, reason: 'Never.' } }, check: 'decline', reason: 'proof' },
]
for (const c of responseCases) {
  const r = c.check === 'accept' ? await sc.checkAccept(c.doc, propose, inviter.messaging.did, T('08')) : await sc.checkDecline(c.doc, propose, inviter.messaging.did, T('08'))
  if (r !== c.reason) fail('response case ' + c.name + ': ' + r)
}
const backCodeUnknown = backCode.replace('&v=0.2', '&v=0.3')
if ((await sc.proposeFromBackCode(backCodeUnknown, me)) !== null) fail('back-code with an unknown version')
const propose01 = await sc.propose(responder, read.link.from.did, read.link.id, responderChallenge, T('05'), undefined, '0.1')
const accept01 = await sc.accept(inviter, propose01, T('07'), await fixedId('accept-01'))
const decline01 = await sc.decline(inviter, propose01, T('07'), await fixedId('decline-01'), 'Not now.')
const backCode01 = sc.backCodeOf(propose01)
if (await sc.checkPropose(propose01, me, T('06')) !== null) fail('propose 0.1')
if (await sc.checkAccept(accept01, propose01, inviter.messaging.did, T('08')) !== null) fail('accept 0.1')
if (await sc.checkDecline(decline01, propose01, inviter.messaging.did, T('08')) !== null) fail('decline 0.1')
// a 0.1 counterparty's declined error is read as the decline of the 0.2 proposal too (propose 0.2, Changes from 0.1)
if (await sc.checkDecline(decline01, propose, inviter.messaging.did, T('08')) !== null) fail('a 0.1 declined error read as the decline of the 0.2 proposal')
if (JSON.stringify(await sc.proposeFromBackCode(backCode01, me)) !== JSON.stringify(propose01)) fail('back-code 0.1')

const out = {
  description: 'One enactment of the shared connection ceremony (shared-connect 0.1) on the registry tasks vrc/relationships/propose 0.2 and vrc/relationships/issue 0.1 (the 0.1 forms of propose in `propose01`), started by a VTI trigger link whose _from is the inviter\'s per-encounter did:peer:2 carrying its relays as services. The responder proposes (its challenge is the propose id and the threadId of every later document); ceremony.enactment is the link\'s _id (the inviter\'s challenge) on every step. Step documents are signed under authentication by #key-1 of the issuer\'s did:peer:2 (eddsa-jcs-2022); credentials are signed by the pairwise did:key (relationshipDid) under assertionMethod, with the document @context repeated in the proof; they carry the two registry contexts only and cite the propose with the DTG members taskContext (its id) and taskDigestMultibase (its task digest, base58btc), plus the issuer\'s channel as the IRI https://real-life.org/rltp/v1#channel. The back-code is the responder\'s propose in reconstruction form for the offline path: recipient, type, step, enactment and the proof configuration are rebuilt from the inviter\'s own state. Keys derive from fixed seeds and the challenges are fixed bytes; Ed25519 is deterministic, so a second implementation with the same seeds reproduces every byte, link, back-code and proofValues included, and one with its own keys verifies the proofs instead. `mustFail` lists what a reader or a receiving side refuses, with the expected reason. Generated by scripts/gen-shared-connect-vector.mjs; lib/test/shared-connect-vector.test.mjs verifies every proof and check.',
  ceremony: sc.CEREMONY_URI,
  flow: sc.FLOW_URI,
  seeds: { note: 'hkdf(sha-256, ikm = utf8 of `seed`, no salt, info = label); messaging keys: Ed25519 from hkdf(msgSeed, "shared-connect/messaging/ed25519"), X25519 from hkdf(msgSeed, "shared-connect/messaging/x25519"); pair anchor: Ed25519 from the pair seed directly', seed: 'rltp shared-connect vector seed 2026-11', labels: { inviter: ['inviter/messaging', 'inviter/pair'], responder: ['responder/messaging', 'responder/pair'] } },
  challenges: { inviter: inviterChallenge, responder: responderChallenge },
  citation: { taskContext: propose.id, taskDigestMultibase: taskDigest },
  inviter: { messaging: inviter.messaging.did, document: inviter.peer.doc, relays: inviter.peer.relays, relationshipDid: inviter.pair.anchor },
  responder: { messaging: responder.messaging.did, document: responder.peer.doc, relays: responder.peer.relays, relationshipDid: responder.pair.anchor },
  link: { value: link, length: link.length, read: { from: read.link.from.did, id: read.link.id, exp: read.link.exp, type: read.link.type, label: read.link.label } },
  steps: { propose, accept, 'issue-inviter': issueInviter, 'receipt-inviter': receiptInviter, 'issue-responder': issueResponder, 'receipt-responder': receiptResponder },
  backCode: { value: backCode, length: backCode.length, rebuilds: 'steps.propose' },
  offline: {
    note: 'The two codes of the offline path. Each carries its side\'s card in reconstruction form: rel (the pair anchor; in the back-code also the relationshipDid of the propose), t (challenge.issuedAt and proof.created of the card as epoch seconds; in the back-code also the issuedAt of the propose), ka (keyAgreement) and csig (the proofValue of the card); the card of a code carries no deliveryHints and no name. The card\'s challenge value binds it to its code: the first 16 bytes (base64url) of sha-256 over the JCS of {ceremony, exp, from, id} with the link\'s _exp (a number), _from and _id (`linkChallenge`), and in the back-code of {ceremony, enactment, from, id} with the inviter\'s handle, the back-code\'s _from and its _id (`backChallenge`). The reader rebuilds the card (version rltp-card/0.25, eddsa-jcs-2022 under assertionMethod of the anchor, no @context) and verifies it; a card that does not verify refuses the code. The pair X25519 keys derive from hkdf(seed, "<side>/pair/x25519"). The link is the one of `link` with the card added; the back-code rebuilds `steps.propose`.',
    linkChallenge,
    backChallenge,
    inviter: { keyAgreement: cardInviter.keyAgreement, card: cardInviter },
    responder: { keyAgreement: cardResponder.keyAgreement, card: cardResponder },
    link: { value: linkCard, length: linkCard.length },
    backCode: { value: backCard, length: backCard.length, rebuilds: 'steps.propose' },
    mustFail: {
      links: offlineLinkCases.map((c) => ({ name: c.name, link: c.link, readAt: nowS, reason: c.reason })),
      backCodes: offlineBackCases.map((c) => ({ name: c.name, code: c.code, result: 'not a back-code' })),
    },
  },
  peer4: {
    note: 'The same keys, challenges and times with did:peer:4 messaging identities: the long form in the link and as issuer/recipient; key ids under the short form. The pairwise did:key and the credentials are unchanged in kind. A link with a long-form did:peer:4 is over the in-person size of about 450 characters, so it is rendered as a sent link (kind link, 990 characters at most).',
    inviter: { messaging: inviter4.messaging.did, short: sc.peer4Short(inviter4.messaging.did), document: inviter4.peer.doc, relays: inviter4.peer.relays },
    responder: { messaging: responder4.messaging.did, short: sc.peer4Short(responder4.messaging.did), document: responder4.peer.doc, relays: responder4.peer.relays },
    link: { value: link4, length: link4.length },
    steps: { propose: propose4, accept: accept4, 'issue-inviter': issueInviter4 },
  },
  decline: {
    note: 'The inviter\'s decline of steps.propose: the propose 0.2 response with accept: false, no relationshipDid, no witnessed, and an optional reason of 1 to 1024 code points. A proposal on a handle already spent is answered the same way. `mustFail` lists response forms 0.2 forbids, with the reason the check returns.',
    document: decline,
    spent: { note: 'An RLTP inviter answers a proposal on a handle already used with a decline marked {spent: true} under org.real-life.rltp: in the 0.2 response\'s ext, in the 0.1 error\'s details. A reader that does not know the mark takes it as a decline.', document: spentAnswer },
    mustFail: responseCases.map((c) => ({ name: c.name, document: c.doc, check: c.check, reason: c.reason })),
  },
  propose01: {
    note: 'The same enactment in vrc/relationships/propose/0.1, as a counterparty still speaking 0.1 writes it: the request differs only in its type; the acceptance is the 0.1 response; a decline is the trust-task-error vrc/relationships/propose:declined (its message the free text). A reader takes both versions and answers in the version of the proposal it answers. The back-code of a 0.1 proposal carries no v; the one of a 0.2 proposal adds v=0.2, and a code with another v is not a back-code.',
    steps: { propose: propose01, accept: accept01, decline: decline01 },
    backCode: { value: backCode01, length: backCode01.length, rebuilds: 'propose01.steps.propose' },
    mustFail: { backCodes: [{ name: 'back-code naming an unknown version', code: backCodeUnknown, result: 'not a back-code' }] },
  },
  mustFail: {
    links: linkCases.map((c) => ({ name: c.name, link: c.link, readAt: c.at ?? nowS, reason: c.reason })),
    propose: proposeCases.map((c) => ({ name: c.name, document: c.doc, me: c.me, at: new Date(c.at).toISOString().replace(/\.\d{3}Z$/, 'Z'), reason: c.reason })),
    accept: [{ name: 'acceptance with a reason member (closed response payload)', document: acceptWithReason, reason: 'payload' }],
    backCodes: [...backCases.map((c) => ({ name: c.name, code: c.code, result: 'not a back-code' })), { name: 'back-code with a changed name', code: backTampered, reason: 'proof' }],
  },
}
const rendered = JSON.stringify(out, null, 2) + '\n'
if (CHECK) {
  if (!existsSync(FILE) || rendered !== readFileSync(FILE, 'utf8')) { console.error('vectors/shared-connect.json: DIFFERS from its generation'); process.exit(1) }
  console.log('vectors/shared-connect.json reproduces byte for byte')
} else {
  writeFileSync(FILE, rendered)
  console.log('vectors/shared-connect.json written (link ' + link.length + ' chars, back-code ' + backCode.length + ' chars)')
}
