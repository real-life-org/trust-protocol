#!/usr/bin/env node
// HolderState codec (lib Stage 2, PR 1): the state is pure JSON under a
// codec version; decodeState validates by hand, rejects an unknown or
// higher codec and every invalid shape with a typed error, and lets
// duty kinds it does not know pass through unchanged.
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { CODEC, decodeState, encodeState, sameState, StateCodecError, MIGRATIONS, isKnownDuty } from '../dist/internal.js'
import { jcs } from '../dist/index.js'
import { emptyState } from '../dist/testing.js'
import { decodeChain } from '../dist/codec.js'
import { ackFactKey } from '../dist/own/holder.js'
import { viewDigest } from '../dist/trust/star.js'
import { inlined, tabled } from './views-form.mjs'

const DK = 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK'
const KA = 'z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc'          // counterpart key
const OWN = 'z6LSownOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwnOwn'         // own rkid of the tuple
const OWN_LABEL = 'pair/uEiOwnLabel'
const D1 = 'uEiDYLnFbXqm2cwuJWuk9yNzRmlzWDpCTH6yA_4aP_1z_RA'

/** the two views the full state keeps, each under its digest */
const STAR_VIEW = [{ member: 'c1', head: DK }]
const GROUP_VIEW = [{ group: D1, mode: 'digest' }, { group: 'uG2', mode: 'sealed', member: DK, memberOp: 'uOp' }]
const H1 = viewDigest(STAR_VIEW), H2 = viewDigest(GROUP_VIEW)

/** A state with every collection populated once. */
const fullState = () => {
  const s = emptyState(CODEC)
  s.commitSeq = '3'
  s.lastWhen = 1760000000000
  s.register.labels.push('pair/' + D1, 'group/' + D1)
  s.register.pairNonces['pair/' + D1] = 'AAAA'
  s.register.carriers.r1 = [{ nonce: 'AAAA', generation: '1' }]
  s.register.devices.names.push('laptop')
  s.register.community = { genesis: D1, head: '2' }
  s.register.lineage.push({ type: 'anchor-rotation@2', prev: DK, next: DK, proof: { proofValue: 'z' } })
  s.addresses.keys[KA] = { label: 'pair/' + D1, lastShown: 1760000000000 }
  s.addresses.tombstones.push('z6LSold')
  s.contacts.c1 = {
    id: 'c1', pos: '0', status: 'admitted', aliases: [], relIds: ['r1'], anchorHead: DK,
    settings: { star: 'default', groupStar: 'default', anchorMapping: 'on', sealedGroupStar: 'default', profile: 'off' },
    groupSettings: { [D1]: 'on' },
  }
  s.entryOrder = { nextPos: '1', heads: ['r1'] }
  s.relationships.r1 = {
    id: 'r1', contactId: 'c1', activeHead: 'pair/' + D1, earliestAnchor: null,
    links: [{ prev: DK, next: DK }], bindings: { [DK]: [D1] }, heldCounterpartHead: DK,
    memory: { name: 'Bo' }, provenance: { kind: 'ceremony', at: 1760000000000 }, chainedInto: null, firstVerified: null,
    tuples: [{
      ownPairLabel: 'pair/' + D1, counterpartAnchor: DK, counterpartKeyAgreement: KA, rkid: OWN, entryId: 'c1',
      priorCandidates: [{ ownPairLabel: 'pair/old', counterpartAnchor: DK }],
      candidates: ['pair/old'],
      starOut: { lastSalt: '2', exhausted: false, hwm: '1', snapshotDigest: H1, inflight: { 2: { viewDigest: H1, digests: ['d'], acked: [] } } },
      starIn: { hwm: '0', lowerBound: '0', assembly: null, accepted: { salt: '1', blinded: ['b'], matches: ['c2'] } },
      groupStarOut: { lastSalt: '1', exhausted: false, hwm: '0', snapshotDigest: null, inflight: { 1: { viewDigest: H2, digests: ['d'], acked: ['d'] } } },
      groupStarIn: { hwm: '0', lowerBound: '0', assembly: { salt: '2', chunks: { 0: { x: 1 } } }, accepted: { salt: '1', entries: [{ d: 'ud', c: 'uc' }], groups: ['ug'] } },
      probeOut: { seq: '0', inflight: {}, done: false }, probeIn: { hwm: '1', lowerBound: '0', assembly: null, kept: { probe: '1', blinded: ['uBa', 'uBb'], at: 5 } },
      continuityOut: { rev: '1', body: { prior: DK }, proof: null, sent: [], align: false, chosen: DK, reported: null, aligned: false, due: { kind: 'choice', prior: DK, alts: [] } },
      continuityIn: { rev: '1', body: { prior: DK }, recordPrior: DK },
      mappingOut: { rev: '0', body: null, underAnchor: null },
      mappingIn: { rev: '0', body: null, self: null, card: null },
      profileOut: { rev: '0' },
      profileIn: { rev: '0', body: null, verifiedSeq: '0' },
      deactivated: false,
    }],
  }
  s.groups[D1] = { id: D1, memberLabel: 'pair/' + D1, rules: { vouchThreshold: '1' }, listed: true, name: 'G', roster: {}, phase: 'member', invitations: {}, evidence: {}, preludes: {}, syncs: {}, memberAnchor: DK, memberOp: 'oid:uOp' }
  s.profile = { body: { name: 'Al' }, revision: '1' }
  s.effects.uDigest = { ack: { digest: 'uAck', envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: 'c' }, threadId: 't', recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, at: 1, attempt: 2, nextAttemptAt: 5, sent: false }, expiresAt: 1770000000000 }
  s.effects.uSent = { ack: { digest: 'uAck2', envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: 'c' }, threadId: 't', recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA }, at: 1, attempt: 1, sent: true, sentBy: 'horizon' }, expiresAt: 1770000000000 }
  s.effects.uTerminal = { ack: null, expiresAt: 1770000000000 }
  s.outbox.uOut = {
    type: 'https://real-life.org/trust-tasks/spec/star/0.2', threadId: '7d0f0e1c-2a3b-4c5d-8e9f-0a1b2c3d4e5f',
    recipient: { contactId: 'c1', rkid: OWN, keyAgreement: KA },
    envelope: { rkid: KA, epk: 'e', nonce: 'n', ciphertext: 'c' },
    attempt: 2, history: [
      { status: 'submitted', at: 1, attempt: 1 },
      { status: 'awaiting-transport', at: 1, reason: 'offline' },
      { status: 'failed', at: 2, reason: 'rejected-by-receiver', code: 'wrongRecipient' },
      { status: 'submitted', at: 3, attempt: 2 },
      { status: 'accepted', at: 3 },
      { status: 'accepted', at: 3, held: true },
      { status: 'failed', at: 3, reason: 'rejected-by-receiver', code: 'permissionDenied' },
      { status: 'submitted', at: 3, attempt: 2 },
      { status: 'failed', at: 4, reason: 'expired-by-adapter-policy' },
      { status: 'delivered', at: 5, late: true },
    ],
    nextAttemptAt: 5,
  }
  s.duties.d1 = { kind: 'reissue-mapping', v: 1, id: 'd1', contactId: 'c1', relId: 'r1', awaitHead: null }
  s.duties.d2 = { kind: 'class-on', v: 1, id: 'd2', contactId: 'c1', relId: 'r1', cls: 'profile' }
  s.duties.d3 = { kind: 'profile', v: 1, id: 'd3', contactId: 'c1', relId: 'r1', rev: '1' }
  s.duties.d4 = { kind: 'continuity', v: 1, id: 'd4', relId: 'r1', tuple: 'pair/' + D1, step: 'probe' }
  s.duties.d5 = { kind: 'merge', v: 1, id: 'd5', entryIds: ['c1', 'c2'], relId: 'r1', witness: { heads: { c1: DK, c2: DK }, superseded: { c1: [], c2: [] } } }
  s.rotations.g2 = {
    id: 'g2', from: '1', to: '2', step: 'log', startedAt: 3,
    entry: { op: 'anchor.rotate', rotation: { type: 'anchor-rotation@2', proof: { proofValue: 'z' } } },
    overHead: { genesis: D1, entryId: 'uE1', gen: 1, next: DK, commit: 'uC' },
    awaitHead: { r1: null, r2: DK },
  }
  s.prompts.p1 = { id: 'p1', kind: 'group-invite', groupId: D1, openedAt: 4 }
  s.acts.a1 = { actId: 'a1', inputHash: 'uHash', commitSeq: '3', outboundDigests: ['uOut'], at: 4,
    events: [{ type: 'trust.given', eventId: 'e1', actId: 'a1', commitSeq: '3', contactId: 'c1' }] }
  s.encounter = {
    challenges: { ch1: { value: 'ch1', tCh: 5, label: 'pair/' + D1, card: { version: 'rltp-card/0.25' } } },
    records: {
      ch0: {
        ceremony: 'encounter-scan@0.25', own: 'ch0', tCh: 4, peer: 'chP', counterpart: DK, card: { anchor: DK }, bind: 'uB', at: 4,
        label: 'pair/' + D1, relId: 'r1', role: 'displayer', out: null, in: { digest: 'uC', credential: { issuer: DK } },
        thread: '7d0f0e1c-2a3b-4c5d-8e9f-0a1b2c3d4e5f', bundleDigest: 'uBd', threads: { t2: 'uBd2' }, sentCard: null, counterPending: false,
      },
    },
    introductions: {},
    offers: {},
    designators: {},
    declarations: {},
  }
  s.groups[D1].roster = { [DK]: { anchor: DK, op: D1, keyAgreement: KA, name: 'Bo', addedAt: 3, contactId: 'c1', rkid: OWN } }
  s.groups[D1].invitations = { t3: { invitee: 'did:key:z6MkInvitee', keyAgreement: KA, contactId: 'c1', rkid: OWN, threadId: 't3', credDigest: 'uCred', invite: { type: 'x' }, validUntil: 9 } }
  s.groups[D1].evidence = { uAcc: { invite: { type: 'x' }, accept: { type: 'y' }, vouches: [{ issuer: DK }], at: 6 } }
  s.joining = {
    preludes: { [D1 + ' ' + DK]: { group: D1, inviter: DK, contactId: 'c1', rkid: OWN, memberLabel: 'group/' + D1, at: 2 } },
    invites: { uCred2: { credDigest: 'uCred2', group: D1, name: 'G', contactId: 'c1', rkid: OWN, memberLabel: 'group/' + D1, invite: { type: 'x' }, promptId: 'p1', validUntil: 9, status: 'accepted', acceptDigest: 'uAcc', at: 3 } },
    surfaced: ['uCred2'],
    declined: ['uDeclined'],
  }
  s.messages = {
    blocked: ['r1'], rates: { r1: { invites: [5], messages: [6, 7] } }, ready: [OWN_LABEL],
    records: { [OWN_LABEL]: { 'a1b2c3d4-0000-4000-8000-000000000001': { bodyDigest: 'uBody', sentAt: 4 } } },
    inbox: { uDoc: { id: 'uDoc', tuple: OWN_LABEL, mid: 'a1b2c3d4-0000-4000-8000-000000000001', body: { type: 'message@1' }, receivedAt: 5, displayAt: 4 } },
  }
  s.trustViews = { star: { [H1]: structuredClone(STAR_VIEW) }, groupStar: { [H2]: structuredClone(GROUP_VIEW) } }
  // the openings: the one tuple held, opened as number 1, leads (what MIGRATIONS[14] gives a state of codec 14 too)
  s.openings = { count: 1, led: { ['pair/' + D1]: [1] } }
  // a stock an earlier version wrote (candidates, a kept probe): its recognition register is not kept yet, the start
  // is pending (what MIGRATIONS[15] gives a state of codec 15 without the register)
  s.recognition = { phase: 'pending' }
  s.logins = {
    services: {
      QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ: {
        did: 'did:webvh:QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ:example.com', versions: 2, head: '2-a', deactivated: true,
        identity: { log: [{ versionId: '1-me', versionTime: '2026-01-01T00:00:00Z', parameters: {}, proof: [{}], state: { id: 'did:vh:me' } }], index: 0 },
      },
    },
  }
  return s
}

const EMPTY_OWN = { records: {}, envelopes: {}, acks: {}, legacy: [] }
/** the full state's openings */
const OPENED = () => JSON.parse(encodeState(fullState())).openings
/** the full state in the form of codec 16: every view at the sender sides that name it, no `trustViews` */
const before17 = (codec) => ({ ...inlined(JSON.parse(encodeState(fullState()))), codec })
/** the full state in the form of codec 15: no phase of recognition (the full state's is pending, which codec 15
 *  holds as no field) */
const before16 = (codec) => { const { recognition: _r, ...x } = before17(codec); return x }
/** the full state in the form of codec 13 or 14: no openings (its tuple keeps its list of candidates) */
const before15 = (codec) => { const { openings: _p, ...x } = before16(codec); return x }
/** the full state in the form of an earlier codec (9 to 12): no stock of the own devices, no openings */
const before13 = (codec) => { const { own: _o, ...x } = before15(codec); return x }
const asEleven = () => before13(11)
/** the full state in the form of codec 13, 14, 15, 16 or 17 */
const asCodec = (codec) => (codec >= 17 ? { ...JSON.parse(encodeState(fullState())), codec } : codec === 16 ? before17(codec) : codec === 15 ? before16(codec) : before15(codec))
const mutate = (f) => { const raw = JSON.parse(encodeState(fullState())); f(raw); return raw }
const codeOf = (fn) => { try { fn() } catch (e) { assert.ok(e instanceof StateCodecError, 'typed error, got ' + e); return e.code } assert.fail('did not throw') }

test('codec: CODEC is 17; codec 3 to 16 are read through their migrations (3 → 4 the version alone, 4 → 5 the groups, 5 → 6 the shared-connect slice, 6 → 7 the logins slice, 7 → 8 the version alone, 8 → 9 the candidates as opened and no kept probe, 9 → 10, 10 → 11 and 11 → 12 the version alone, 12 → 13 an empty stock of the own devices, every adopted item named in legacy, 13 → 14 the version alone, 14 → 15 the openings, the lists of candidates kept, 15 → 16 the phase of recognition, 16 → 17 every view once under its digest); codec 1 and 2 states are codec-unknown, a clean cut', () => {
  assert.equal(CODEC, 17)
  assert.deepEqual(Object.keys(MIGRATIONS), ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16'])
  const seventeen = JSON.parse(encodeState(fullState()))
  const sixteen = before17(16)
  // 16 → 17: the views leave the sender sides and stand once under their digests
  const sides = (x) => { const [t] = x.relationships.r1.tuples; return [t.starOut, t.groupStarOut] }
  assert.deepEqual(sides(sixteen).map((o) => [o.snapshot, Object.values(o.inflight).map((f) => f.view)]), [[STAR_VIEW, [STAR_VIEW]], [null, [GROUP_VIEW]]], 'the form of codec 16 keeps the content at the baseline and at every salt')
  assert.equal(Object.hasOwn(sixteen, 'trustViews'), false)
  assert.equal(jcs(MIGRATIONS[16](sixteen)), jcs(seventeen), 'MIGRATIONS[16] sets the version and moves the views alone')
  assert.equal(encodeState(decodeState(sixteen)), jcs(seventeen), 'a codec-16 state becomes codec 17 and nothing else changes')
  assert.equal(jcs(tabled({ ...sixteen, codec: 17 })), jcs(seventeen), 'said from the two forms alone')
  assert.deepEqual(seventeen.trustViews, { star: { [H1]: STAR_VIEW }, groupStar: { [H2]: GROUP_VIEW } }, 'the star view two places named stands once')
  assert.deepEqual(sides(seventeen).map((o) => [Object.hasOwn(o, 'snapshot'), o.snapshotDigest, Object.values(o.inflight).map((f) => [Object.hasOwn(f, 'view'), f.viewDigest])]), [[false, H1, [[false, H1]]], [false, null, [[false, H2]]]])
  assert.equal(codeOf(() => decodeState({ ...seventeen, codec: 16 })), 'shape', 'trustViews is no field of codec 16')
  assert.equal(codeOf(() => decodeState({ ...sixteen, codec: 17 })), 'shape', 'the content at a sender side is no field of codec 17')
  assert.deepEqual(seventeen.recognition, { phase: 'pending' }, 'the full state keeps no register')
  const fifteen = before16(15)
  assert.equal(encodeState(decodeState(fifteen)), jcs(seventeen), 'a codec-15 state becomes codec 17 with the phase pending and nothing else changes')
  assert.equal(jcs(MIGRATIONS[15](fifteen)), jcs(sixteen), 'MIGRATIONS[15] sets the version and the phase pending alone')
  // from on a continuity duty: no field of codec 15, optional at codec 16, a canonical decimal string
  const withFrom = (codec, from) => { const x = structuredClone(asCodec(codec)); x.duties.d4.from = from; return x }
  assert.equal(seventeen.duties.d4.kind, 'continuity', 'the full state holds a continuity duty')
  assert.equal(codeOf(() => decodeState(withFrom(15, '2'))), 'shape', 'from is no field of codec 15')
  assert.equal(encodeState(decodeState(withFrom(17, '2'))), jcs(withFrom(17, '2')), 'from is taken at codec 17 and comes back as it went')
  assert.equal(decodeState(withFrom(16, '2')).duties.d4.from, '2', 'and at codec 16')
  assert.equal(decodeState(encodeState(decodeState(withFrom(17, '2')))).duties.d4.from, '2', 'encoded and decoded again, from is what it was')
  for (const bad of ['02', '-1', '', 2, null]) assert.equal(codeOf(() => decodeState(withFrom(17, bad))), 'shape', `from ${JSON.stringify(bad)} is no canonical decimal string`)
  const fourteen = before15(14)
  assert.equal(encodeState(decodeState(fourteen)), jcs(seventeen), 'a codec-14 state becomes codec 17 with its openings and nothing else changes')
  assert.equal(jcs(MIGRATIONS[14](fourteen)), jcs(fifteen), 'MIGRATIONS[14] adds the openings alone: the tuple numbered 1, its stretch open; its list of candidates as it is')
  const thirteen = { ...fourteen, codec: 13 }
  assert.equal(encodeState(decodeState(thirteen)), jcs(seventeen), 'a codec-13 state becomes codec 17 with its openings and nothing else changes')
  assert.equal(jcs(MIGRATIONS[13](thirteen)), jcs(fourteen), 'MIGRATIONS[13] changes the version alone')
  // the openings: no field of codec 14, required from codec 15 on
  assert.equal(codeOf(() => decodeState({ ...fourteen, openings: OPENED() })), 'shape', 'openings is no field of codec 14')
  assert.equal(codeOf(() => decodeState(before15(15))), 'shape', 'the openings are required at codec 15')
  assert.equal(codeOf(() => decodeState(before15(16))), 'shape', 'the openings are required at codec 16')
  { const { openings: _p, ...x } = seventeen; assert.equal(codeOf(() => decodeState(x)), 'shape', 'the openings are required at codec 17') }
  const twelve = before13(12)
  assert.equal(encodeState(decodeState(twelve)), jcs(seventeen), 'a codec-12 state becomes codec 17 with an empty stock and its openings and nothing else changed')
  assert.equal(jcs(MIGRATIONS[12](twelve)), jcs(thirteen), 'MIGRATIONS[12] adds the empty stock alone')
  const eleven = asEleven()
  assert.equal(encodeState(decodeState(eleven)), jcs(seventeen), 'a codec-11 state becomes codec 17 with an empty stock and its openings and nothing else changed')
  assert.equal(jcs(MIGRATIONS[11](eleven)), jcs(twelve), 'MIGRATIONS[11] changes the version alone')
  const ten = { ...eleven, codec: 10 }
  assert.equal(encodeState(decodeState(ten)), jcs(seventeen), 'a codec-10 state becomes codec 17 with an empty stock and its openings and nothing else changed')
  assert.equal(jcs(MIGRATIONS[10](ten)), jcs(eleven), 'MIGRATIONS[10] changes the version alone')
  const nine = { ...ten, codec: 9 }
  assert.equal(encodeState(decodeState(nine)), jcs(seventeen), 'a codec-9 state becomes codec 17 with an empty stock and its openings and nothing else changed')
  assert.equal(jcs(MIGRATIONS[9](nine)), jcs(ten), 'MIGRATIONS[9] changes the version alone')
  const tuplesOf = (x) => Object.values(x.relationships).flatMap((r) => r.tuples)
  // the codec-8 form of the full state: no tuple carries candidates or a kept probe
  const eight = structuredClone({ ...nine, codec: 8 })
  for (const t of tuplesOf(eight)) { delete t.candidates; delete t.probeIn.kept }
  // what MIGRATIONS[8] makes of it: every tuple's candidates are the sorted labels of its prior-candidate set (none of
  // them names `replaces`), no probe is kept
  assert.ok(tuplesOf(eight).every((t) => t.priorCandidates.every((pc) => pc.replaces === undefined)), 'the full state names no replaces')
  assert.ok(tuplesOf(nine).some((t) => t.probeIn.kept !== null), 'the full state keeps a probe')
  const asNine = structuredClone(nine)
  for (const t of tuplesOf(asNine)) { t.candidates = t.priorCandidates.map((pc) => pc.ownPairLabel).sort(); t.probeIn.kept = null }
  assert.ok(tuplesOf(asNine).some((t) => t.candidates.length > 0), 'a tuple of the full state has candidates')
  assert.equal(jcs(MIGRATIONS[8](eight)), jcs(asNine), 'MIGRATIONS[8]: candidates from the prior-candidate set, kept null')
  const asCurrent = tabled({ ...asNine, codec: 17, own: EMPTY_OWN, openings: OPENED(), recognition: { phase: 'pending' } })
  assert.equal(encodeState(decodeState(eight)), jcs(asCurrent), 'a codec-8 state becomes codec 17 through the migrations')
  // candidates and kept: no fields of codec 8, required at codec 9 to 14, candidates optional from codec 15 on, with their rules
  const tupleEdit = (base, f) => { const x = structuredClone(base); f(tuplesOf(x)[0]); return x }
  assert.equal(codeOf(() => decodeState(tupleEdit(eight, (t) => { t.candidates = [] }))), 'shape', 'candidates is no field of codec 8')
  assert.equal(codeOf(() => decodeState(tupleEdit(eight, (t) => { t.probeIn.kept = null }))), 'shape', 'kept is no field of codec 8')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { delete t.candidates }))), 'shape', 'candidates is required at codec 9')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { delete t.probeIn.kept }))), 'shape', 'kept is required at codec 9')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { t.candidates = ['pair/z', 'pair/a'] }))), 'shape', 'unsorted candidates')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { t.candidates = ['pair/a', 'pair/a'] }))), 'shape', 'a candidate twice')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { t.candidates = [t.ownPairLabel] }))), 'shape', 'a tuple naming itself')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { t.probeIn.kept.blinded = ['uBb', 'uBa'] }))), 'shape', 'a kept probe with unsorted blinded values')
  assert.equal(codeOf(() => decodeState(tupleEdit(nine, (t) => { t.probeIn.kept.extra = 1 }))), 'shape', 'a kept probe with a further member')
  assert.equal(decodeState(tupleEdit(nine, (t) => { t.candidates = []; t.probeIn.kept = null })).codec, 17, 'no candidates and no kept probe are taken')
  assert.equal(codeOf(() => decodeState(tupleEdit(fourteen, (t) => { delete t.candidates }))), 'shape', 'candidates is required at codec 14')
  assert.equal(Object.hasOwn(tuplesOf(decodeState(tupleEdit(fifteen, (t) => { delete t.candidates })))[0], 'candidates'), false, 'a tuple at codec 15 may keep no list')
  for (const [why, c] of [['unsorted candidates', ['pair/z', 'pair/a']], ['a candidate twice', ['pair/a', 'pair/a']]]) assert.equal(codeOf(() => decodeState(tupleEdit(fifteen, (t) => { t.candidates = c }))), 'shape', `${why} at codec 15`)
  const seven = { ...eight, codec: 7 }
  assert.equal(encodeState(decodeState(seven)), jcs(asCurrent), 'a codec-7 state becomes codec 17 through codec 8, 9, 10, 11, 12, 13, 14, 15 and 16')
  assert.equal(jcs(MIGRATIONS[7](seven)), jcs(eight), 'MIGRATIONS[7] changes the version alone')
  // outAcked on an encounter record: taken from codec 8 on, refused at codec 7, only as true
  const [own] = Object.keys(eight.encounter.records)
  // beside an own credential (the full state's record holds none: one is put there, shaped as the counterpart's)
  const acked = (codec, v) => { const x = structuredClone({ ...eight, codec }); const r = x.encounter.records[own]; r.out = structuredClone(r.in); r.outAcked = v; return x }
  assert.equal(decodeState(acked(8, true)).encounter.records[own].outAcked, true, 'outAcked: true is taken at codec 8')
  assert.equal(codeOf(() => decodeState(acked(7, true))), 'shape', 'outAcked is no field of codec 7')
  assert.equal(codeOf(() => decodeState(acked(8, false))), 'shape', 'outAcked: false is refused at codec 8')
  const bare = acked(8, true); bare.encounter.records[own].out = null; bare.encounter.records[own].counterPending = false
  assert.equal(codeOf(() => decodeState(bare)), 'shape', 'outAcked beside no own credential is refused')
  assert.equal(Object.keys(seven.logins.services).length, 1, 'the full state holds a service')
  const { logins: _l, ...asSix } = { ...seven, codec: 6 }
  const migrated = { ...asCurrent, logins: { services: {} } }
  assert.equal(encodeState(decodeState(asSix)), jcs(migrated), 'a codec-6 state becomes codec 17 with an empty logins slice')
  assert.equal(codeOf(() => decodeState({ ...seven, codec: 6 })), 'shape', 'logins is no field of codec 6')
  const { logins: _l2, sharedConnect: _sc, ...five } = { ...seven, codec: 5 }
  assert.equal(encodeState(decodeState(five)), jcs(migrated), 'a codec-5 state becomes codec 17 with empty shared-connect and logins slices')
  // a codec-4 state: its groups without phase and syncs, with the genesis of the earlier form
  const four = { ...five, codec: 4, groups: Object.fromEntries(Object.entries(five.groups).map(([id, { phase: _p, syncs: _s, ...g }]) => [id, { ...g, genesis: { type: 'group-genesis@probe' } }])) }
  assert.equal(encodeState(decodeState(four)), jcs(migrated), 'a codec-4 state becomes codec 17: its groups members without a log, the earlier genesis gone, the slices empty')
  assert.equal(codeOf(() => decodeState({ ...five, codec: 4 })), 'shape', 'phase is no field of a codec-4 group')
  assert.equal(codeOf(() => decodeState({ ...structuredClone(four), codec: 3 })), 'shape', 'held is no field of codec 3')
  for (const it of Object.values(four.outbox)) it.history = it.history.filter((x) => x.held === undefined)
  const three = { ...four, codec: 3 }
  assert.equal(jcs(MIGRATIONS[3](three)), jcs(four), 'a codec-3 state becomes codec 4 with nothing else changed')
  assert.equal(decodeState(three).codec, 17)
  for (const c of [1, 2]) assert.equal(codeOf(() => decodeState({ ...nine, codec: c })), 'codec-unknown', `codec ${c}`)
})

test('codec 10: an outbox item may be adopted, only as true: one attempt, no retry time, exactly one submitted step, no accepted or awaiting-transport step; no field of codec 9', () => {
  const ten = asEleven()
  const S = { status: 'submitted', at: 1, attempt: 1 }
  /** the full state with the outbox item uOut adopted, as the engine files it, then edited */
  const adopted = (f = () => {}, codec = 10) => {
    const x = structuredClone({ ...ten, codec })
    const it = x.outbox.uOut
    it.attempt = 1; it.history = [structuredClone(S)]; delete it.nextAttemptAt; it.adopted = true
    // (no act issued it: the act that named it names nothing)
    for (const a of Object.values(x.acts)) a.outboundDigests = a.outboundDigests.filter((d) => d !== 'uOut')
    f(it, x); return x
  }
  assert.equal(decodeState(adopted()).outbox.uOut.adopted, true, 'adopted: true is taken at codec 10')
  assert.deepEqual([10, 11, 12].map((c) => decodeState(adopted(() => {}, c)).own.legacy), [['uOut'], ['uOut'], ['uOut']], 'read as codec 17, the adopted item of codec 10, 11 or 12 is named in legacy, and nothing else')
  // two adopted items, in the outbox in descending order: MIGRATIONS[12] names both in legacy, sorted, and leaves the items as they are
  const two = adopted((it, x) => { x.outbox = { uZz: structuredClone(it), uOut: it } }, 12)
  assert.deepEqual(Object.keys(two.outbox), ['uZz', 'uOut'], 'the outbox names the later digest first')
  const moved = MIGRATIONS[12](structuredClone(two))
  assert.deepEqual(moved.own, { records: {}, envelopes: {}, acks: {}, legacy: ['uOut', 'uZz'] }, 'MIGRATIONS[12]: legacy sorted, the stock otherwise empty')
  assert.equal(jcs(moved.outbox), jcs(two.outbox), 'MIGRATIONS[12]: the adopted items unchanged')
  assert.equal(jcs(decodeState(structuredClone(two)).outbox), jcs(two.outbox), 'decoded, the adopted items are unchanged')
  assert.equal(decodeState(adopted((it) => { it.history.push({ status: 'delivered', at: 2, late: false }) })).outbox.uOut.history.length, 2, 'a delivered step is taken')
  assert.equal(decodeState(adopted((it) => { it.history.push({ status: 'failed', at: 2, reason: 'task-expired' }) })).outbox.uOut.history.length, 2, 'a failed step is taken')
  const gaveUp = { status: 'failed', at: 2, reason: 'expired-by-adapter-policy' }
  assert.equal(decodeState(adopted((it) => { it.history.push(gaveUp, { status: 'delivered', at: 3, late: true }) })).outbox.uOut.history.length, 3, 'given up, then delivered late, is taken')
  const cases = [
    ['an act that names it as its own', (_it, x) => { Object.values(x.acts)[0].outboundDigests.push('uOut') }],
    ['a first step of attempt 2', (it) => { it.history[0].attempt = 2 }],
    ['delivered late without a give-up', (it) => { it.history.push({ status: 'delivered', at: 2, late: true }) }],
    ['delivered on time after a give-up', (it) => { it.history.push(gaveUp, { status: 'delivered', at: 3, late: false }) }],
    ['a failure a transport reports', (it) => { it.history.push({ status: 'failed', at: 2, reason: 'unroutable' }) }],
    ['a refusal by the receiver', (it) => { it.history.push({ status: 'failed', at: 2, reason: 'rejected-by-receiver', code: 'taskFailed' }) }],
    ['a step after delivered', (it) => { it.history.push({ status: 'delivered', at: 2, late: false }, gaveUp) }],
    ['two give-ups', (it) => { it.history.push(gaveUp, { ...gaveUp, at: 3 }) }],
    ['attempt 2', (it) => { it.attempt = 2 }],
    ['a retry time', (it) => { it.nextAttemptAt = 5 }],
    ['an accepted step', (it) => { it.history.push({ status: 'accepted', at: 2 }) }],
    ['an awaiting-transport step', (it) => { it.history.push({ status: 'awaiting-transport', at: 2, reason: 'offline' }) }],
    ['two submitted steps', (it) => { it.history.push({ status: 'submitted', at: 2, attempt: 1 }) }],
    ['adopted false', (it) => { it.adopted = false }],
  ]
  for (const [why, edit] of cases) assert.equal(codeOf(() => decodeState(adopted(edit))), 'shape', `${why} is refused at codec 10`)
  assert.equal(codeOf(() => decodeState(adopted(() => {}, 9))), 'shape', 'adopted is no field of codec 9')
})

test('codec 11: a shared-connect enactment may carry a petname as petnameOf keeps it; not at codec 10; sharedconnect.renamed is journaled', () => {
  const eleven = asEleven()
  const enactment = { id: 'e1', role: 'inviter', label: 'pair/1', did: 'did:peer:2.x', relays: [], link: { from: 'did:peer:2.x', id: 'e1', exp: 1, label: null }, channel: 'displayed', openedAt: 1, closedAt: 2, status: 'complete', flow: {}, contactId: null, theirPair: null, name: null }
  const withE = (petname, codec = 11) => { const x = structuredClone({ ...eleven, codec }); x.sharedConnect = { enactments: { e1: { ...enactment, ...(petname === undefined ? {} : { petname }) } } }; return x }
  assert.equal(decodeState(withE(undefined)).sharedConnect.enactments.e1.petname, undefined, 'optional')
  assert.equal(decodeState(withE('Kim')).sharedConnect.enactments.e1.petname, 'Kim')
  for (const bad of [' Kim', '', 'x'.repeat(65), 'a\u202eb', 7]) assert.equal(codeOf(() => decodeState(withE(bad))), 'shape', JSON.stringify(bad))
  assert.equal(codeOf(() => decodeState(withE('Kim', 10))), 'shape', 'petname is no field of an enactment at codec 10')
  const ev = structuredClone(eleven)
  ev.acts.a1.events.push({ type: 'sharedconnect.renamed', eventId: 'e2', actId: 'a1', commitSeq: '3', id: 'e1' })
  assert.equal(decodeState(ev).acts.a1.events[1].type, 'sharedconnect.renamed')
})

test('codec 11: a contact may carry a petname as petnameOf keeps it; a name it would not keep is refused; no field of codec 10; 10 → 11 the version alone', () => {
  const eleven = asEleven()
  const named = (name, codec = 11) => { const x = structuredClone({ ...eleven, codec }); x.contacts.c1.petname = name; return x }
  assert.equal(decodeState(named('Mama')).contacts.c1.petname, 'Mama', 'a petname is taken at codec 11')
  assert.equal(decodeState(named('Ömer \u{1F600}')).contacts.c1.petname, 'Ömer \u{1F600}', 'any letters and symbols')
  assert.equal(decodeState(named('x'.repeat(64))).contacts.c1.petname.length, 64, '64 code points are taken')
  assert.equal([...decodeState(named('\u{1F600}'.repeat(64))).contacts.c1.petname].length, 64, '64 code points beyond the BMP are taken')
  assert.equal(decodeState(eleven).contacts.c1.petname, undefined, 'none is taken: the field is optional')
  const refused = [
    ['  Mama', 'surrounding white space'],
    ['Mama\n', 'a trailing newline'],
    ['', 'the empty name'],
    ['x'.repeat(65), '65 code points'],
    ['\u{1F600}'.repeat(65), '65 code points beyond the BMP'],
    ['a\u202eb', 'a bidi override'],
    ['a\u2066b', 'a bidi isolate'],
    ['\u061c', 'an Arabic letter mark alone'],
    ['Mama\u061c', 'an Arabic letter mark beside a name'],
    ['\u200b', 'a zero-width space alone'],
    ['a\u0000b', 'a C0 control'],
    ['a\u0085b', 'a C1 control'],
    ['e\u0301', 'a name not in NFC'],
    [7, 'a number'],
    [null, 'null'],
  ]
  for (const [name, why] of refused) assert.equal(codeOf(() => decodeState(named(name))), 'shape', `${why} is refused`)
  assert.equal(codeOf(() => decodeState(named('Mama', 10))), 'shape', 'petname is no field of codec 10')
  const ten = { ...eleven, codec: 10 }
  assert.equal(jcs(MIGRATIONS[10](ten)), jcs(eleven), 'MIGRATIONS[10] changes the version alone')
  assert.equal(encodeState(decodeState(ten)), jcs(tabled({ ...eleven, codec: 17, own: EMPTY_OWN, openings: OPENED(), recognition: { phase: 'pending' } })), 'a codec-10 state decodes as codec 17 (through 11, 12, 13, 14, 15 and 16), nothing else changed but the empty stock, the openings and the phase pending')
  // the journaled event of the act
  const ev = structuredClone(eleven)
  ev.acts.a1.events.push({ type: 'contact.renamed', eventId: 'e2', actId: 'a1', commitSeq: '3', contactId: 'c1' })
  assert.equal(decodeState(ev).acts.a1.events[1].type, 'contact.renamed', 'contact.renamed is a journaled event')
  ev.acts.a1.events[1].name = 'Mama'
  assert.equal(codeOf(() => decodeState(ev)), 'shape', 'contact.renamed carries no name')
})

/** a record as a real run made it (the transport fixture of codec 13) */
const REAL_RECORD = Object.entries(JSON.parse(readFileSync(new URL('./fixtures/state-v13-transport.json', import.meta.url), 'utf8')).own.records).find(([k]) => k.startsWith('own:'))[1].raw

test('codec 13 on: the stock of the own devices is required, empty on a migrated state; a stored record, envelope or acknowledgement with a missing or a further member is refused, a form or a document at an acknowledgement too; an acknowledgement is kept under what it was judged on; legacy is sorted, names each digest once and every adopted item; no field of codec 11 or 12; own.assignment is a journaled event', () => {
  const thirteen = JSON.parse(encodeState(fullState()))   // (of the current codec)
  assert.equal(jcs(thirteen.own), jcs(EMPTY_OWN), 'the full state holds an empty stock')
  const FACT = { ref: 'uOut', threadId: 't1', rkid: 'z6LSrkid', issuer: 'did:key:z6Mk', keyAgreement: 'z6LSka', at: 3 }
  const A1 = ackFactKey(FACT)
  const E = { rkid: 'z6LSrkid', epk: 'uEpk', nonce: 'uNonce', ciphertext: 'uCipher' }
  const stocked = () => {
    const x = structuredClone(thirteen)
    x.own = {
      records: { 'own:uR1': { raw: REAL_RECORD, v: 'x-own-log/0.1', at: 1 }, 'raw:uR2': { raw: '{"v":"x-own-log/0.2"}', v: 'x-own-log/0.2', at: 1 } },
      envelopes: { uE1: { envelope: structuredClone(E), at: 1 } },
      acks: { [A1]: structuredClone(FACT) },
      legacy: ['uAaa', 'uDone'],
    }
    return x
  }
  assert.equal(jcs(decodeState(stocked()).own), jcs(stocked().own), 'a filled stock is taken as it is')
  // what the stock holds under a record id reads as a record of the profile, in its canonical form; of an unread version, as JSON
  for (const [why, edit] of [
    ['a record whose text is no JSON', (o) => { o.records['own:uR1'].raw = '{' }],
    ['a record that is none of the profile', (o) => { o.records['own:uR1'].raw = '{"v":"x-own-log/0.1"}' }],
    ['a record not in its canonical form', (o) => { o.records['own:uR1'].raw = ' ' + REAL_RECORD }],
    ['a record of an unread version whose text is no JSON', (o) => { o.records['raw:uR2'].raw = '{' }],
    ['a record under neither kind of key', (o) => { o.records.other = o.records['own:uR1']; delete o.records['own:uR1'] }],
  ]) { const x = stocked(); edit(x.own); assert.equal(codeOf(() => decodeState(x)), 'shape', `${why} is refused`) }
  const cases = [
    ['a record without raw', (o) => { delete o.records['own:uR1'].raw }],
    ['a record without v', (o) => { delete o.records['raw:uR2'].v }],
    ['a record without at', (o) => { delete o.records['own:uR1'].at }],
    ['a record with a further member', (o) => { o.records['own:uR1'].verdict = 'valid' }],
    ['a record with filed', (o) => { o.records['own:uR1'].filed = 2 }],
    ['an envelope without at', (o) => { delete o.envelopes.uE1.at }],
    ['an envelope with a further member', (o) => { o.envelopes.uE1.record = 'own:uR1' }],
    ['an envelope without its nonce', (o) => { delete o.envelopes.uE1.envelope.nonce }],
    ['an envelope with a further member of its own', (o) => { o.envelopes.uE1.envelope.extra = 'x' }],
    ['an acknowledgement without issuer', (o) => { delete o.acks[A1].issuer }],
    ['an acknowledgement with a further member', (o) => { o.acks[A1].payload = {} }],
    ['an acknowledgement without keyAgreement', (o) => { delete o.acks[A1].keyAgreement }],
    ['an acknowledgement with the proof form it was judged in', (o) => { o.acks[A1].form = 'mac' }],
    ['an acknowledgement with its document', (o) => { o.acks[A1].doc = { type: 'delivery-ack' } }],
    ['an acknowledgement under the key of its digest', (o) => { o.acks.uOut = o.acks[A1]; delete o.acks[A1] }],
    ...['ref', 'threadId', 'rkid', 'keyAgreement', 'issuer'].map((m) => [`an acknowledgement whose ${m} is not that of its key`, (o) => { o.acks[A1][m] += 'x' }]),
    ['an acknowledgement under the key in another order', (o) => { o.acks[jcs([FACT.ref, FACT.threadId, FACT.rkid, FACT.issuer, FACT.keyAgreement])] = o.acks[A1]; delete o.acks[A1] }],
    ['legacy unsorted', (o) => { o.legacy = ['uDone', 'uAaa'] }],
    ['a digest twice in legacy', (o) => { o.legacy = ['uAaa', 'uAaa', 'uDone'] }],
    ['legacy naming a digest by a number', (o) => { o.legacy = [1] }],
    ['legacy as a map', (o) => { o.legacy = { uDone: { legacy: true } } }],
    ['a stock without legacy', (o) => { delete o.legacy }],
    ['a stock with adoptions', (o) => { o.adoptions = {} }],
    ['a stock without envelopes', (o) => { delete o.envelopes }],
    ['a further member of the stock', (o) => { o.assignments = {} }],
  ]
  for (const [why, edit] of cases) { const x = stocked(); edit(x.own); assert.equal(codeOf(() => decodeState(x)), 'shape', `${why} is refused`) }
  // every adopted outbox item is named in legacy; a digest in legacy without an item is taken (its item ended)
  const adoptedOut = (names) => { const x = stocked(); const it = x.outbox.uOut; it.attempt = 1; it.history = [{ status: 'submitted', at: 1, attempt: 1 }]; delete it.nextAttemptAt; it.adopted = true; for (const a of Object.values(x.acts)) a.outboundDigests = a.outboundDigests.filter((d) => d !== 'uOut'); x.own.legacy = names; return x }
  assert.equal(decodeState(adoptedOut(['uAaa', 'uDone', 'uOut'])).outbox.uOut.adopted, true, 'an adopted item named in legacy is taken')
  assert.equal(codeOf(() => decodeState(adoptedOut(['uAaa', 'uDone']))), 'shape', 'an adopted item legacy does not name is refused')
  const { own: _o, ...without } = thirteen
  // (codec 15 holds the phase pending as no field)
  const { recognition: _r, ...withoutBefore16 } = inlined(without)
  const { openings: _p, ...withoutBefore15 } = withoutBefore16
  assert.equal(codeOf(() => decodeState(without)), 'shape', 'the stock is required at codec 17')
  assert.equal(codeOf(() => decodeState({ ...inlined(without), codec: 16 })), 'shape', 'the stock is required at codec 16')
  assert.equal(codeOf(() => decodeState({ ...withoutBefore16, codec: 15 })), 'shape', 'the stock is required at codec 15')
  assert.equal(codeOf(() => decodeState({ ...withoutBefore15, codec: 14 })), 'shape', 'the stock is required at codec 14')
  assert.equal(codeOf(() => decodeState({ ...withoutBefore15, codec: 13 })), 'shape', 'the stock is required at codec 13')
  assert.equal(codeOf(() => decodeState({ ...asEleven(), own: EMPTY_OWN })), 'shape', 'own is no field of codec 11')
  assert.equal(codeOf(() => decodeState({ ...before13(12), own: EMPTY_OWN })), 'shape', 'own is no field of codec 12')
  // the journaled event of own.take
  const ev = structuredClone(thirteen)
  ev.acts.a1.events.push({ type: 'own.assignment', eventId: 'e2', actId: 'a1', commitSeq: '3', digest: 'uOut', record: 'own:uR1', stands: 'waiting', bound: false, acknowledged: false })
  assert.equal(decodeState(ev).acts.a1.events[1].type, 'own.assignment', 'own.assignment is a journaled event')
  for (const s of ['assigned', 'contradicted', 'without-ground']) { const x = structuredClone(ev); x.acts.a1.events[1].stands = s; assert.equal(decodeState(x).acts.a1.events[1].stands, s, `stands ${s} is taken`) }
  for (const [why, edit] of [['without stands', (e) => { delete e.stands }], ['stands of another word', (e) => { e.stands = 'valid' }], ['without bound', (e) => { delete e.bound }], ['bound as text', (e) => { e.bound = 'yes' }], ['without acknowledged', (e) => { delete e.acknowledged }], ['acknowledged as text', (e) => { e.acknowledged = 'no' }], ['with assigned', (e) => { e.assigned = true }], ['with adopted', (e) => { e.adopted = false }], ['with a further member', (e) => { e.envelope = 'uE1' }]]) {
    const x = structuredClone(ev); edit(x.acts.a1.events[1])
    assert.equal(codeOf(() => decodeState(x)), 'shape', `an own.assignment ${why} is refused`)
  }
  // the event is one of codec 13 on: a state of an earlier codec that journals it is not read (no such state holds a stock)
  const old = asEleven(); old.acts.a1.events.push(structuredClone(ev.acts.a1.events[1]))
  assert.equal(codeOf(() => decodeState(old)), 'shape')
})

/** a record of x-own-log/0.2 as a real run made it (the transport fixture of codec 14), with its id */
const [REAL_ID_2, REAL_RECORD_2] = Object.entries(JSON.parse(readFileSync(new URL('./fixtures/state-v14-transport.json', import.meta.url), 'utf8')).own.records).filter(([k, r]) => k.startsWith('own:') && r.v === 'x-own-log/0.2').map(([k, r]) => [k, r.raw])[0]

test('codec 14 on: a record of x-own-log/0.2 is read under its id; codec 13 reads none there (a library of codec 13 read 0.1 alone)', () => {
  const withRecord = (codec, v = 'x-own-log/0.2') => ({ ...asCodec(codec), own: { ...EMPTY_OWN, records: { [REAL_ID_2]: { raw: REAL_RECORD_2, v, at: 1 } } } })
  assert.equal(JSON.parse(REAL_RECORD_2).v, 'x-own-log/0.2')
  for (const c of [14, 15, 16, 17]) assert.equal(decodeState(withRecord(c)).own.records[REAL_ID_2].raw, REAL_RECORD_2, `codec ${c} reads it`)
  assert.equal(codeOf(() => decodeState(withRecord(13))), 'shape', 'codec 13 does not')
  for (const c of [14, 15, 16, 17]) assert.equal(codeOf(() => decodeState(withRecord(c, 'x-own-log/0.1'))), 'shape', `codec ${c}: under the version it is of, and no other`)
  // and the 0.1 record of codec 13 is read by all four
  const one = (codec) => ({ ...asCodec(codec), own: { ...EMPTY_OWN, records: { 'own:uR1': { raw: REAL_RECORD, v: 'x-own-log/0.1', at: 1 } } } })
  for (const c of [13, 14, 15, 16, 17]) assert.equal(decodeState(one(c)).own.records['own:uR1'].v, 'x-own-log/0.1', `codec ${c} reads a record of 0.1`)
})

test('codec 13 on: under raw: a piece of another version than 0.1 is kept unchecked, whether this library reads the version or not, whether it is a record of it or not; not a record of 0.1, nothing that is not canonical, nothing over the bound of a record, nothing under a version it does not name', () => {
  const piece = (codec, raw, v) => ({ ...asCodec(codec), own: { ...EMPTY_OWN, records: { 'raw:uP': { raw, v, at: 1 } } } })
  const forged = jcs({ ...JSON.parse(REAL_RECORD_2), claims: { ...JSON.parse(REAL_RECORD_2).claims, contactId: 'c-someone-else' } })
  const newer = jcs({ ...JSON.parse(REAL_RECORD_2), v: 'x-own-log/0.3' })
  const taken = [
    ['a record of 0.2', REAL_RECORD_2, 'x-own-log/0.2'],
    ['a record of 0.2 whose signature does not hold', forged, 'x-own-log/0.2'],
    ['a piece of 0.2 that is no record', '{"anything":1,"v":"x-own-log/0.2"}', 'x-own-log/0.2'],
    ['a piece of 0.3', newer, 'x-own-log/0.3'],
  ]
  const refused = [
    ['a record of 0.1', REAL_RECORD, 'x-own-log/0.1'],
    ['a record of 0.1 named as of 0.2', REAL_RECORD, 'x-own-log/0.2'],
    ['a record of 0.2 not in its canonical form', ' ' + REAL_RECORD_2, 'x-own-log/0.2'],
    ['a piece of 0.2 with its members out of order', '{"v":"x-own-log/0.2","anything":1}', 'x-own-log/0.2'],
    ['a piece over the bound of a record', jcs({ pad: 'x'.repeat(4096), v: 'x-own-log/0.2' }), 'x-own-log/0.2'],
    ['a record of 0.2 named as of 0.3', REAL_RECORD_2, 'x-own-log/0.3'],
    ['a piece of 0.3 named as of 0.2', newer, 'x-own-log/0.2'],
    ['a piece of no version of the profile', '{"v":"x-other/0.2"}', 'x-other/0.2'],
    ['text that is no JSON', '{', 'x-own-log/0.2'],
  ]
  for (const c of [13, 14, 15, 16, 17]) {
    for (const [why, raw, v] of taken) assert.equal(decodeState(piece(c, raw, v)).own.records['raw:uP'].raw, raw, `codec ${c}: ${why} is kept`)
    for (const [why, raw, v] of refused) assert.equal(codeOf(() => decodeState(piece(c, raw, v))), 'shape', `codec ${c}: ${why} is refused`)
  }
  assert.ok(new TextEncoder().encode(jcs({ pad: 'x'.repeat(4096), v: 'x-own-log/0.2' })).length > 4096)
  assert.ok(new TextEncoder().encode(REAL_RECORD_2).length <= 4096)
})

test('codec 14 on: own.assignment is journaled in the form of codec 14 (device, act, digest where the act has one) and in that of codec 13 (digest, record); codec 13 takes its own form alone; neither takes both groups of fields at once, nor neither, nor half of one', () => {
  const base = { type: 'own.assignment', eventId: 'e2', actId: 'a1', commitSeq: '3', stands: 'assigned', bound: true, acknowledged: false }
  const journal = (codec, e) => { const x = asCodec(codec); x.acts.a1.events.push({ ...base, ...e }); return x }
  const of13 = { digest: 'uOut', record: 'own:uR1' }
  const of14 = { device: DK, act: 'writing-1', digest: 'uOut' }
  const { digest: _d, ...of14bare } = of14
  for (const c of [14, 15, 16, 17]) for (const [why, e] of [['of codec 13', of13], ['of codec 14', of14], ['of codec 14 without a digest', of14bare]]) assert.equal(jcs(decodeState(journal(c, e)).acts.a1.events[1]), jcs({ ...base, ...e }), `codec ${c} takes an assignment ${why}`)
  assert.equal(decodeState(journal(13, of13)).acts.a1.events[1].record, 'own:uR1', 'codec 13 takes its own form')
  for (const [why, e] of [['of codec 14', of14], ['of codec 14 without a digest', of14bare]]) assert.equal(codeOf(() => decodeState(journal(13, e))), 'shape', `codec 13 refuses an assignment ${why}`)
  const broken = [
    ['with both groups of fields', { ...of13, ...of14 }],
    ['with a record beside device and act', { ...of14, record: 'own:uR1' }],
    ['with a device beside digest and record', { ...of13, device: DK }],
    ['with neither group', {}],
    ['with a digest alone', { digest: 'uOut' }],
    ['with a record alone', { record: 'own:uR1' }],
    ['with a device but no act', { device: DK, digest: 'uOut' }],
    ['with an act but no device', { act: 'writing-1', digest: 'uOut' }],
    ['with an act that is no text', { ...of14, act: 7 }],
  ]
  for (const c of [13, 14, 15, 16, 17]) for (const [why, e] of broken) assert.equal(codeOf(() => decodeState(journal(c, e))), 'shape', `codec ${c} refuses an assignment ${why}`)
})

test('codec: a codec without a validator (0) is codec-unknown', () => {
  const raw = { ...emptyState(CODEC), codec: 0 }
  assert.equal(codeOf(() => decodeState(raw)), 'codec-unknown')
  assert.equal(codeOf(() => decodeState(JSON.stringify(raw))), 'codec-unknown', 'as text too')
})

test('codec: empty state round-trips as identity on jcs', () => {
  const s = emptyState(CODEC)
  const enc = encodeState(s)
  assert.equal(enc, jcs(s))
  assert.ok(sameState(decodeState(JSON.parse(enc)), s))
  assert.equal(encodeState(decodeState(enc)), enc)            // string input too
})

test('codec: a fully populated state round-trips as identity on jcs', () => {
  const s = fullState()
  const enc = encodeState(s)
  const back = decodeState(JSON.parse(enc))
  assert.equal(jcs(back), jcs(s))
  assert.equal(encodeState(back), enc)
})

test('codec: decodeState returns an independent copy', () => {
  const raw = JSON.parse(encodeState(fullState()))
  const s = decodeState(raw)
  s.contacts.c1.aliases.push('x')
  assert.deepEqual(raw.contacts.c1.aliases, [])
})

test('codec: a higher codec is rejected, never read best-effort', () => {
  const raw = { ...emptyState(CODEC), codec: CODEC + 1 }
  assert.equal(codeOf(() => decodeState(raw)), 'codec-newer')
})

test('codec: a codec that is not a non-negative integer is rejected', () => {
  for (const codec of [-1, 0.5, '0', null]) assert.equal(codeOf(() => decodeState({ ...emptyState(CODEC), codec })), 'codec-unknown')
  const { codec, ...noCodec } = emptyState(CODEC)
  assert.equal(codeOf(() => decodeState(noCodec)), 'codec-unknown')
})

test('codec: missing, extra and mistyped fields are rejected with a path', () => {
  const missing = JSON.parse(encodeState(fullState())); delete missing.register
  assert.equal(codeOf(() => decodeState(missing)), 'shape')
  try { decodeState(missing) } catch (e) { assert.equal(e.path, '$.register') }
  const deep = JSON.parse(encodeState(fullState())); delete deep.relationships.r1.tuples[0].starOut.hwm
  try { decodeState(deep); assert.fail('accepted') } catch (e) { assert.equal(e.code, 'shape'); assert.equal(e.path, '$.relationships.r1.tuples[0].starOut.hwm') }
  const extra = JSON.parse(encodeState(fullState())); extra.contacts.c1.ui = 'glyph'
  assert.equal(codeOf(() => decodeState(extra)), 'shape')
  const counter = JSON.parse(encodeState(fullState())); counter.profile.revision = 1
  assert.equal(codeOf(() => decodeState(counter)), 'shape')
  const lead = JSON.parse(encodeState(fullState())); lead.profile.revision = '01'
  assert.equal(codeOf(() => decodeState(lead)), 'shape')
  const setting = JSON.parse(encodeState(fullState())); setting.contacts.c1.settings.star = 'maybe'
  assert.equal(codeOf(() => decodeState(setting)), 'shape')
  const badKnown = JSON.parse(encodeState(fullState())); delete badKnown.duties.d2.cls
  assert.equal(codeOf(() => decodeState(badKnown)), 'shape')
})

test('codec: non-JSON input is rejected', () => {
  assert.equal(codeOf(() => decodeState('{not json')), 'not-json')
  const s = emptyState(CODEC); s.contacts = new Map()
  assert.equal(codeOf(() => decodeState(s)), 'not-json')
  const u = emptyState(CODEC); u.profile.body = undefined
  assert.equal(codeOf(() => decodeState(u)), 'not-json')
  assert.equal(codeOf(() => decodeState([])), 'shape')
})

test('codec: an unknown duty kind (or a newer version of a known one) survives load unchanged', () => {
  const s = fullState()
  s.duties.f1 = { kind: 'future-thing', v: 3, id: 'f1', payload: { a: [1, 'b'] } }
  s.duties.f2 = { kind: 'profile', v: 9, id: 'f2', whatever: true }
  const back = decodeState(JSON.parse(encodeState(s)))
  assert.deepEqual(back.duties.f1, s.duties.f1)
  assert.deepEqual(back.duties.f2, s.duties.f2)
  assert.equal(isKnownDuty(back.duties.f1), false)
  assert.equal(isKnownDuty(back.duties.f2), false)
  assert.equal(isKnownDuty(back.duties.d1), true)
  assert.equal(encodeState(back), encodeState(s))
  // the passthrough still needs its envelope: kind, v, id
  const bad = JSON.parse(encodeState(s)); delete bad.duties.f1.v
  assert.equal(codeOf(() => decodeState(bad)), 'shape')
  const keyed = JSON.parse(encodeState(s)); keyed.duties.f1.id = 'other'
  assert.equal(codeOf(() => decodeState(keyed)), 'shape')
})

test('codec: encodeState refuses an invalid state', () => {
  const s = emptyState(CODEC); s.lastWhen = -1
  assert.throws(() => encodeState(s), StateCodecError)
})

test('codec: inherited names are not fields — constructor, toString, __proto__ are rejected', () => {
  for (const k of ['constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(codeOf(() => decodeState(mutate((r) => { r.profile[k] = 123 }))), 'shape', k)
  }
  const text = encodeState(fullState()).replace('"profile":{', '"profile":{"__proto__":123,')
  assert.ok(Object.hasOwn(JSON.parse(text).profile, '__proto__'))
  assert.equal(codeOf(() => decodeState(text)), 'shape')
  // a required field is never satisfied by the prototype chain
  const noBody = mutate((r) => { delete r.profile.body })
  Object.setPrototypeOf(noBody.profile, { body: null })
  assert.equal(codeOf(() => decodeState(noBody)), 'not-json')
})

test('codec: the envelope is sealed to the counterpart key, the own rkid differs', () => {
  const s = decodeState(encodeState(fullState()))
  const item = s.outbox.uOut
  assert.notEqual(item.recipient.rkid, item.envelope.rkid)
  assert.equal(item.envelope.rkid, item.recipient.keyAgreement)
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.outbox.uOut.envelope.rkid = OWN }))), 'shape')
})

test('codec: the group-star domain is typed — sealed carries member and memberOp, digest carries neither', () => {
  const view = (r) => r.trustViews.groupStar[H2]
  // the path too: the item is what is refused, not the digest its changed content no longer has
  const at = (f) => { try { decodeState(mutate(f)) } catch (e) { assert.ok(e instanceof StateCodecError, 'typed error, got ' + e); return [e.code, e.path] } assert.fail('did not throw') }
  assert.deepEqual(at((r) => { delete view(r)[1].memberOp }), ['shape', `$.trustViews.groupStar.${H2}[1].memberOp`])
  assert.deepEqual(at((r) => { view(r)[0].member = DK }), ['shape', `$.trustViews.groupStar.${H2}[0].member`])
  assert.deepEqual(at((r) => { view(r)[0].mode = 'blinded' }), ['shape', `$.trustViews.groupStar.${H2}[0].mode`])
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.relationships.r1.tuples[0].groupStarIn.accepted = { salt: '1', blinded: ['b'] } }))), 'shape')
})

test('codec: a salt scope that issued its maximum is representable (2600)', () => {
  const s = decodeState(mutate((r) => { Object.assign(r.relationships.r1.tuples[0].starOut, { lastSalt: '999999999999999999', exhausted: true }) }))
  assert.equal(s.relationships.r1.tuples[0].starOut.exhausted, true)
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.relationships.r1.tuples[0].starOut.lastSalt = '1000000000000000000' }))), 'shape')
  assert.equal(codeOf(() => decodeState(mutate((r) => { delete r.relationships.r1.tuples[0].starOut.exhausted }))), 'shape')
})

test('codec: delivery history has pre-transport reports and no fifth failure reason', () => {
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.outbox.uOut.history.push({ status: 'failed', at: 9, reason: 'give-up' }) }))), 'shape')
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.outbox.uOut.history.push({ status: 'awaiting-transport', at: 9, reason: 'later' }) }))), 'shape')
})

test('codec: rotation keeps its append closure; journal and events carry commitSeq', () => {
  assert.equal(codeOf(() => decodeState(mutate((r) => { delete r.rotations.g2.overHead }))), 'shape')
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.rotations.g2.overHead = { genesis: D1, empty: true, gen: 1 } }))), 'shape')
  assert.ok(decodeState(mutate((r) => { r.rotations.g2.overHead = { genesis: D1, empty: true } })))
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.acts.a1.commitSeq = 'v3' }))), 'shape')
  assert.equal(codeOf(() => decodeState(mutate((r) => { r.acts.a1.events[0].version = 'v3' }))), 'shape')
  assert.equal(codeOf(() => decodeState(mutate((r) => { delete r.commitSeq }))), 'shape')
})

// ── the migration contract, driven by a fake chain (nothing of it in src) ──
const fakeChain = (calls) => {
  const need = (field, codec) => (raw) => {
    if (raw.codec !== codec || typeof raw[field] !== 'number') throw new StateCodecError('shape', `codec ${codec} needs ${field}`, '$.' + field)
  }
  return {
    codec: 2,
    validators: { 0: need('a', 0), 1: need('b', 1), 2: need('c', 2) },
    migrations: {
      0: (s) => { calls.push(0); return { codec: 1, b: s.a + 1 } },
      1: (s) => { calls.push(1); return { codec: 2, c: s.b * 10 } },
    },
  }
}

test('codec: migrations run step by step between validated states', () => {
  const calls = []
  assert.deepEqual(decodeChain({ codec: 0, a: 1 }, fakeChain(calls)), { codec: 2, c: 20 })
  assert.deepEqual(calls, [0, 1])
  assert.deepEqual(decodeChain(JSON.stringify({ codec: 1, b: 5 }), fakeChain([])), { codec: 2, c: 50 })
})

test('codec: an invalid input is refused before its first migration runs', () => {
  const calls = []
  assert.equal(codeOf(() => decodeChain({ codec: 0, b: 1 }, fakeChain(calls))), 'shape')
  assert.deepEqual(calls, [])
})

test('codec: a migration step that produces an invalid state stops the chain', () => {
  const calls = []
  const chain = fakeChain(calls)
  chain.migrations[0] = (s) => { calls.push(0); return { codec: 1, a: s.a } }
  assert.equal(codeOf(() => decodeChain({ codec: 0, a: 1 }, chain)), 'shape')
  assert.deepEqual(calls, [0])
  const skip = fakeChain([])
  skip.migrations[0] = () => ({ codec: 2, c: 1 })
  assert.equal(codeOf(() => decodeChain({ codec: 0, a: 1 }, skip)), 'shape')
})

test('codec: a codec without validator or migration is unknown', () => {
  const noVal = fakeChain([]); delete noVal.validators[1]
  assert.equal(codeOf(() => decodeChain({ codec: 0, a: 1 }, noVal)), 'codec-unknown')
  const noMig = fakeChain([]); delete noMig.migrations[1]
  assert.equal(codeOf(() => decodeChain({ codec: 0, a: 1 }, noMig)), 'codec-unknown')
  assert.equal(codeOf(() => decodeChain({ codec: 3 }, fakeChain([]))), 'codec-newer')
})

test('codec 5: a log record whose key is not its envelope id is refused at decode, not at the next exchange', async () => {
  const s = JSON.parse(encodeState(fullState()))
  const [gid] = Object.keys(s.groups)
  const env = { id: 'oid:' + 'B'.repeat(43), op: 'group.genesis' }
  const log = (accepted) => ({ 'x-rltp-access-stage': 1, genesisDigest: gid, accepted, held: {}, repairs: {} })
  s.groups[gid].log = log({ [env.id]: env })
  assert.equal(decodeState(s).groups[gid].log.accepted[env.id].id, env.id, 'keyed by its id: taken')
  s.groups[gid].log = log({ ['oid:' + 'A'.repeat(43)]: env })
  assert.equal(codeOf(() => decodeState(s)), 'shape')
  s.groups[gid].log = { ...log({ [env.id]: env }), held: { ['oid:' + 'C'.repeat(43)]: { env, reason: 'unsupported', source: 'x', since: 1, bytes: 1 } } }
  assert.equal(codeOf(() => decodeState(s)), 'shape', 'a held entry too')
})

test('codec 16: a stored ack keeps the answers due as a list (due) and may name its line (via); answerDue is no member of codec 16, and codec 15 keeps it', () => {
  const ack = (edit, codec = 17) => { const x = codec === 17 ? JSON.parse(encodeState(fullState())) : before16(codec); edit(x.effects.uDigest.ack); return x }
  const path = (fn) => { try { fn(); return null } catch (e) { assert.ok(e instanceof StateCodecError, 'typed error, got ' + e); return [e.code, e.path] } }
  const at = '$.effects.uDigest.ack'
  const line = { domain: 'relay.example', nonce: 'n1' }
  // taken
  for (const [why, edit] of [
    ['one answer due', (a) => { a.answers = 2; a.due = [{ n: 2 }] }],
    ['two answers due, each for its own line', (a) => { a.answers = 3; a.due = [{ n: 2, via: line }, { n: 3 }] }],
    ['two lines that differ in the nonce alone', (a) => { a.answers = 3; a.due = [{ n: 2, via: line }, { n: 3, via: { ...line, nonce: 'n2' } }] }],
    ['via on the ack', (a) => { a.via = line }],
    ['via of 512 characters', (a) => { a.via = { domain: 'd'.repeat(512), nonce: 'n'.repeat(512) } }],
    ['answers without due', (a) => { a.answers = 2 }],
    ['four answers due, each for its own line', (a) => { a.answers = 5; a.due = [1, 2, 3, 4].map((n) => ({ n, via: { ...line, nonce: `n${n}` } })) }],
  ]) {
    const x = ack(edit)
    assert.equal(path(() => decodeState(x)), null, why)
    assert.equal(encodeState(decodeState(x)), jcs(x), `${why}: comes back as it went`)
  }
  // refused
  for (const [why, edit, where] of [
    ['answerDue', (a) => { a.answers = 2; a.answerDue = true }, `${at}.answerDue`],
    ['an empty due', (a) => { a.answers = 2; a.due = [] }, `${at}.due`],
    ['five answers due', (a) => { a.answers = 5; a.due = [1, 2, 3, 4, 5].map((n) => ({ n, via: { ...line, nonce: `n${n}` } })) }, `${at}.due`],
    ['due without answers', (a) => { a.due = [{ n: 1 }] }, `${at}.answers`],
    ['a number above answers', (a) => { a.answers = 2; a.due = [{ n: 3 }] }, `${at}.due[0].n`],
    ['descending numbers', (a) => { a.answers = 3; a.due = [{ n: 3, via: line }, { n: 2 }] }, `${at}.due[1].n`],
    ['the same number twice', (a) => { a.answers = 3; a.due = [{ n: 2, via: line }, { n: 2 }] }, `${at}.due[1].n`],
    ['two entries for the same line', (a) => { a.answers = 3; a.due = [{ n: 2, via: line }, { n: 3, via: { ...line } }] }, `${at}.due[1]`],
    ['two entries without a line', (a) => { a.answers = 3; a.due = [{ n: 2 }, { n: 3 }] }, `${at}.due[1]`],
    ['an entry with a further member', (a) => { a.answers = 2; a.due = [{ n: 2, at: 1 }] }, `${at}.due[0].at`],
    ['n zero', (a) => { a.answers = 2; a.due = [{ n: 0 }] }, `${at}.due[0].n`],
    ['a via with an empty domain', (a) => { a.via = { ...line, domain: '' } }, `${at}.via.domain`],
    ['a via with an empty nonce', (a) => { a.via = { ...line, nonce: '' } }, `${at}.via.nonce`],
    ['a via over 512 characters', (a) => { a.via = { ...line, domain: 'd'.repeat(513) } }, `${at}.via.domain`],
    ['a via on a due entry over 512 characters', (a) => { a.answers = 2; a.due = [{ n: 2, via: { ...line, nonce: 'n'.repeat(513) } }] }, `${at}.due[0].via.nonce`],
    ['a via without its nonce', (a) => { a.via = { domain: line.domain } }, `${at}.via.nonce`],
  ]) assert.deepEqual(path(() => decodeState(ack(edit))), ['shape', where], why)
  // codec 15 keeps answerDue and knows neither due nor via
  assert.equal(path(() => decodeState(ack((a) => { a.answers = 2; a.answerDue = true }, 15))), null, 'answerDue at codec 15')
  assert.deepEqual(path(() => decodeState(ack((a) => { a.answers = 2; a.due = [{ n: 2 }] }, 15))), ['shape', `${at}.due`], 'due is no member of codec 15')
  assert.deepEqual(path(() => decodeState(ack((a) => { a.via = line }, 15))), ['shape', `${at}.via`], 'via is no member of codec 15')
})
