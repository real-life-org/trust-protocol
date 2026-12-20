#!/usr/bin/env node
// gen-state-v14 — the golden fixtures of codec 14 (lib/src/codec.ts, the
// release after 0.50.0), each encodeState's canonical text of one holder's
// state after a deterministic run (fixed seeds, entropy and `when`s):
//
//   state-v14.json           holder A after three holders A, B, C ran
//                            two encounters, trust both ways between A and
//                            B with their stars, a group A founds and B
//                            joins, an introduction of B to C by A, three
//                            messages between A and B (one taken over, one
//                            in A's inbox), A's anchor rotation over its
//                            log, the profiles; two services A
//                            logged into (`logins`), one of them
//                            deactivated; the encounter records whose
//                            own credential was acknowledged carry `outAcked`;
//                            the tuple A opened with C names the tuple with
//                            B among its candidates as opened (`candidates`),
//                            and each tuple keeps the counterpart's
//                            completed probe (`probeIn.kept`); A calls
//                            B "Mama" (`petname`, trust.rename)
//   state-v14-open.json      holder D with work open: an encounter-confirm
//                            prompt, a group-invite prompt with its
//                            joining invite and prelude binding, the class-on
//                            duty of a trust act not yet resumed, a rotation
//                            at step 2 (its log append due); and the block
//                            (Message Tasks 6): D blocked F, and F's second
//                            invitation was declined into the register
//   state-v14-transport.json holder B with transport in custody (Delivery
//                            0.83 RLTP-DEL-6120, 6330): A's messages to B,
//                            B's acks held (awaiting-transport), accepted,
//                            failed and unsent; B's own message held
//                            by the adapter, and a second one accepted
//                            and held at the recipient (Delivery 0.85
//                            RLTP-DEL-6140); B met A and C, founded its
//                            personal community and admitted its laptop;
//                            the own devices' stock (`own`, own.take): the
//                            admission (x-own-log/0.1); the laptop's first
//                            message to A said in both versions (two
//                            records of one act), its second in a sent
//                            record of 0.2 whose parent is the admission of
//                            0.1, its message to C in a record of 0.2, each
//                            with its envelope and no outbox item; A's
//                            acknowledgement of the first, a fact in
//                            `own.acks`; a piece of a version this library
//                            does not read (x-own-log/0.3) under raw:; an
//                            envelope of a third message to A without a
//                            record; B left C (trust.depart), which
//                            journals an own.assignment of the laptop's
//                            act toward C, of the form of codec 14; and a
//                            fourth message of the laptop as a state of
//                            codec 12 held it, an adopted outbox item
//                            (`adopted`) named in `own.legacy` — no act
//                            makes one, so the generator places it as the
//                            migration from codec 12 leaves it
//   state-v14-register.json  holder G's register and addresses: a
//                            tombstone (a displayed code's key past the
//                            retention), a revoked device name beside a
//                            held one, and carrier entries — the holder
//                            writes none yet, so the generator places them
//                            as a carrier adapter's register would
//                            (Identity §7a.3)
//   state-v14-recognition.json  state-v14.json with the recognition
//                            register (codec 12): no path of the library
//                            writes it yet, so the generator places it,
//                            built with the register's own plan and
//                            commit over A's tuples (each opened, a probe
//                            on the later one naming the earlier, the hit
//                            taken on, its mapping handed over and the
//                            time past its term), with the own anchor of
//                            each tuple; the mapping's bytes are a
//                            stand-in, as the register never reads them
//
//   state-v13-lib-0.50.json  a state of codec 13 as the published library
//                            0.50.0 (the dev dependency rltp-0-50) wrote
//                            it: holder B of 0.50.0 met A, founded its
//                            personal community and admitted its laptop;
//                            its stock holds the admission and a sent
//                            record of the laptop under x-own-log/0.1 and,
//                            unchecked under raw:, a valid sent record of
//                            0.2, the same record with its contact changed
//                            (its signature does not hold) and a piece of
//                            0.3; B then left A, which journals an
//                            own.assignment of the form of codec 13. The
//                            migration test opens it with this library
//
// It ran with the library as it was at codec 14 and does not run with
// today's: a tuple this library opens keeps no list of candidates, which
// the generator reads on holder A's state. Its fixtures stay as it wrote
// them; npm test does not run it.
//
//   usage: node test/fixtures/gen-state-v14.mjs           (write)
//          node test/fixtures/gen-state-v14.mjs --check   (compare)
// from lib/, after `npm run build`; test/codec-fixture.test.mjs runs the
// comparison in npm test. The fixtures of a released codec stay as they
// are; a later codec gets its own fixtures and a migration test. The
// fixtures of codecs 3 to 13 (state-v3*.json to state-v13*.json) are kept as
// they were written; this library writes none of them (state-v13-lib-0.50.json
// is written by 0.50.0, here).
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as lib from '../../dist/index.js'
import * as libTesting from '../../dist/testing.js'
import * as old from 'rltp-0-50'
import * as oldTesting from 'rltp-0-50/testing'
import * as oldInternal from 'rltp-0-50/internal'
import { seedKeys, digestBytes, communityLabel } from '../../dist/index.js'
import { OWN_LOG, OWN_LOG_2, envelopeHash, ownRootOf, recordId, signRecord } from '../../dist/own-log.js'
import { decodeState, encodeState, withRecognition } from '../../dist/internal.js'
import { commit, noRegister, plan } from '../../dist/trust/pair-register.js'
import { ackFactKey } from '../../dist/own/holder.js'
import { sha256Hex } from '../../dist/sha256.js'
import { create, deactivate, rotate, toJsonl, vh, webvh } from '../../dist/did-log.js'
import { serviceOf, verifyService } from '../../dist/login.js'
import { admit, advance } from '../../dist/login/state.js'
import { keyOf, signerOf, at as day, NOW } from '../did-log-fixture.mjs'

const T0 = Date.parse('2026-10-15T09:00:00Z')
/** the library a holder runs: this one, or the published 0.50.0 */
const NEW = { ...lib, ...libTesting }
const OLD = { ...old, ...oldTesting }

/** Entropy from a counter under SHA-256: deterministic, for this fixture only. */
function fixedEntropy (tag) {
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

let acts = 0
const at = (when, extra = {}) => ({ when, actId: 'fixture-' + (++acts), ...extra })

async function holder (name, fill, L = NEW) {
  const store = new L.InMemoryStore()
  await store.commit(null, L.stateBuilder({ at: T0 }).community(await genesisOf(name), '1').build())
  const p = await over(name, fill, store, name, L)
  const r = await p.h.setProfile({ name }, at(T0))
  if (!r.ok) throw new Error('setProfile ' + r.code)
  return p
}

const genesisOf = (name) => digestBytes(new TextEncoder().encode('fixture/community/' + name))

/** A holder of person `name` over `store`; `tag` names its entropy (a second device of the person takes its own). */
async function over (name, fill, store, tag, L = NEW) {
  const keys = L.seedKeys(new Uint8Array(64).fill(fill))
  const h = await L.createHolder({ store, keys, log: L.memoryLog(await genesisOf(name)), entropy: fixedEntropy(tag) }, { invariants: true })
  return { name, h, store, keys, read: async () => (await store.read()).state }
}

const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.code}`); return r }
const event = (r, type) => r.events.find((e) => e.type === type)

/** Deliver until nothing moves: resume every holder, route by the rkid's owner. */
async function settle (people, outbound, when) {
  const out = [...outbound]
  for (let round = 0; round < 16; round++) {
    for (const p of people) { await p.h.tick(when); out.push(...(await p.h.resume(when)).outbound) }
    if (!out.length) return
    while (out.length) {
      const o = out.shift()
      let to = null
      for (const p of people) if (Object.hasOwn((await p.read()).addresses.keys, o.envelope.rkid)) { to = p; break }
      if (!to) throw new Error('no owner for ' + o.type)
      const got = await to.h.receive(o.envelope, when)
      if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
    }
  }
  throw new Error('settle did not converge')
}

async function meet (people, scanner, displayer, when) {
  const shown = must(await displayer.h.show(at(when, { name: displayer.name })), 'show')
  const sc = must(await scanner.h.scan(event(shown, 'encounter.shown').card, at(when + 1000, { name: scanner.name })), 'scan')
  await settle(people, sc.outbound, when + 2000)
  const [prompt] = (await displayer.h.prompts()).filter((x) => x.kind === 'encounter-confirm')
  const d = must(await displayer.h.decide(prompt.id, 'accept', at(when + 3000)), 'confirm')
  await settle(people, d.outbound, when + 4000)
  return { atScanner: event(sc, 'contact.added').contactId, atDisplayer: prompt.contactId }
}

async function main () {
  const A = await holder('A', 0xa1), B = await holder('B', 0xb2), C = await holder('C', 0xc3)
  const all = [A, B, C]
  const ab = await meet(all, A, B, T0 + 60_000)             // B shows, A scans
  const ac = await meet(all, C, A, T0 + 120_000)            // A shows, C scans
  must(await A.h.trust(ab.atScanner, at(T0 + 180_000)), 'trust A→B')
  must(await B.h.trust(ab.atDisplayer, at(T0 + 180_000)), 'trust B→A')
  await settle(all, [], T0 + 181_000)
  const f = must(await A.h.foundGroup({ name: 'Garden' }, at(T0 + 240_000)), 'found')
  const groupId = event(f, 'group.founded').groupId
  await settle(all, must(await A.h.invite(groupId, ab.atScanner, at(T0 + 241_000)), 'invite').outbound, T0 + 242_000)
  const [inv] = await B.h.prompts()
  await settle(all, must(await B.h.decide(inv.id, 'accept', at(T0 + 243_000)), 'accept').outbound, T0 + 244_000)
  const intro = must(await A.h.introduce(ab.atScanner, ac.atDisplayer, at(T0 + 300_000, { label: 'C' })), 'introduce')
  await settle(all, intro.outbound, T0 + 301_000)
  const [rq] = await B.h.prompts()
  await settle(all, must(await B.h.decide(rq.id, 'accept', at(T0 + 302_000)), 'request').outbound, T0 + 303_000)
  const [ct] = await C.h.prompts()
  await settle(all, must(await C.h.decide(ct.id, 'accept', at(T0 + 304_000)), 'consent').outbound, T0 + 305_000)
  await settle(all, [], T0 + 340_000)                       // the mediator's ack at t_received + ack-delay
  // messages (Message Tasks 0.1): A writes B, B answers; A takes the answer
  // over, then B writes again — one record entry taken over, one in the inbox
  await settle(all, must(await A.h.sendMessage(ab.atScanner, 'See you at the stall.', at(T0 + 350_000)), 'message A→B').outbound, T0 + 351_000)
  await settle(all, must(await B.h.sendMessage(ab.atDisplayer, 'Bis gleich am Stand.', at(T0 + 352_000)), 'message B→A').outbound, T0 + 353_000)
  must(await A.h.takeMessages((await A.h.inbox()).map((m) => m.id), { when: T0 + 354_000 }), 'take')
  await settle(all, must(await B.h.sendMessage(ab.atDisplayer, 'Und danach?', at(T0 + 355_000)), 'message B→A 2').outbound, T0 + 356_000)
  must(await A.h.rotateAnchor(at(T0 + 400_000)), 'rotate')
  await settle(all, [], T0 + 401_000)
  // A's own local name for B (codec 11): kept by A alone, never sent
  // (its own act id, so the fixtures keep the act ids of codec 10)
  must(await A.h.rename(ab.atScanner, 'Mama', { when: T0 + 402_000, actId: 'fixture-rename' }), 'rename')
  // the generator writes the `logins` slice, built with admit and advance
  // alone, into the state the run left. The run itself left the records of
  // A's encounters acknowledged (`outAcked`): B and C acknowledged the bundles
  const { version, state } = await A.store.read()
  if (!Object.values(state.encounter.records).some((r) => r.outAcked === true)) throw new Error('no record acknowledged')
  // the run also left the tuple A opened with C its candidates as opened, and each tuple the counterpart's completed probe
  const tuples = Object.values(state.relationships).flatMap((r) => r.tuples)
  if (!tuples.some((t) => t.candidates.length > 0)) throw new Error('no tuple with candidates')
  if (!tuples.some((t) => t.probeIn.kept !== null)) throw new Error('no probe kept')
  if (state.contacts[ab.atScanner]?.petname !== 'Mama') throw new Error('no petname')
  if (!(await A.store.commit(version, { ...state, logins: await loginsOf(seedKeys(new Uint8Array(64).fill(0xa1))) })).ok) throw new Error('fixture commit')
  return encodeState(await A.read())
}

const SERVICE = webvh('dienst.example')
const verified = async (log) => {
  const r = await verifyService(SERVICE.did.replace('{SCID}', log[0].parameters.scid), toJsonl(log), NOW)
  if (!r.ok) throw new Error(`verifyService: ${r.reason}`)
  return r.service
}

/** A service's log under webvh('dienst.example'), its keys from `name`: the first entry, verified. */
export async function serviceLog (name) {
  const [u0, u1, a0] = await Promise.all(['update 0', 'update 1', 'auth 0'].map((l) => keyOf(`service ${name} ${l}`)))
  const log = await create({ profile: SERVICE, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: day(0) })
  return { log, next: u1, service: await verified(log) }
}

/** The person's identifier toward a verified service: a did:vh log of one entry under the keys of loginLogKey. */
export async function identityFor (keys, service) {
  const [u0, u1, a0] = await Promise.all([keys.loginLogKey(service, 'did:vh', 'update', 0), keys.loginLogKey(service, 'did:vh', 'update', 1), keys.loginLogKey(service, 'did:vh', 'auth', 0)])
  const log = await create({ profile: vh, updateKey: u0, next: [u1.publicKey], authKey: a0.publicKey, time: day(1) })
  return { log: JSON.parse(JSON.stringify(log)), index: 0 }
}

const step = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.why}`); return r.logins }

/** Two services the person logged into: one as first verified, one rotated and then deactivated. */
async function loginsOf (keys) {
  let logins = { services: {} }
  const one = await serviceLog('one')
  logins = step(admit(logins, serviceOf(one.service), await identityFor(keys, one.service)), 'admit one')
  const two = await serviceLog('two')
  logins = step(admit(logins, serviceOf(two.service), await identityFor(keys, two.service)), 'admit two')
  const u2 = await keyOf('service two update 2')
  const rotated = await rotate(two.log, { profile: SERVICE, signer: signerOf(two.next), next: [u2.pubRaw], time: day(2) })
  logins = step(advance(logins, serviceOf(await verified(rotated))), 'advance two')
  const gone = await deactivate(rotated, { profile: SERVICE, signer: signerOf(u2), time: day(3) })
  logins = step(advance(logins, serviceOf(await verified(gone))), 'deactivate two')
  return logins
}

async function open () {
  const D = await holder('D', 0xd4), E = await holder('E', 0xe5), F = await holder('F', 0xf6)
  const all = [D, E, F]
  const fd = await meet(all, D, F, T0 + 60_000)                      // F shows, D scans
  const g = must(await F.h.foundGroup({ name: 'Choir' }, at(T0 + 120_000)), 'found')
  // F invites D: prelude and invite delivered, D has not decided
  await settle(all, must(await F.h.invite(event(g, 'group.founded').groupId, fd.atDisplayer, at(T0 + 121_000)), 'invite').outbound, T0 + 122_000)
  // D blocks F; F invites D into a second group: the prelude answered, the
  // invitation declined silently into the register (Message Tasks 6.4)
  must(await D.h.block(fd.atScanner, at(T0 + 123_000)), 'block')
  const g2 = must(await F.h.foundGroup({ name: 'Band' }, at(T0 + 124_000)), 'found 2')
  await settle(all, must(await F.h.invite(event(g2, 'group.founded').groupId, fd.atDisplayer, at(T0 + 125_000)), 'invite 2').outbound, T0 + 126_000)
  // D shows, E scans: the bundle lands, D has not confirmed
  const shown = must(await D.h.show(at(T0 + 180_000, { name: 'D' })), 'show')
  const sc = must(await E.h.scan(event(shown, 'encounter.shown').card, at(T0 + 181_000, { name: 'E' })), 'scan')
  for (const o of sc.outbound) await D.h.receive(o.envelope, T0 + 182_000)
  // D trusts F; the class-on duty waits for the next resume
  must(await D.h.trust(fd.atScanner, at(T0 + 183_000)), 'trust')
  // D's rotation: step 1 committed, the log append (step 2) due
  must(await D.h.rotateAnchor(at(T0 + 184_000)), 'rotate')
  return encodeState(await D.read())
}

async function register () {
  const G = await holder('G', 0x97), H = await holder('H', 0x98)
  must(await G.h.show(at(T0, { name: 'G' })), 'show')               // never scanned
  const gh = await meet([G, H], G, H, T0 + 60_000)
  must(await G.h.addDevice('laptop', at(T0 + 61_000)), 'addDevice laptop')
  must(await G.h.addDevice('phone', at(T0 + 62_000)), 'addDevice phone')
  must(await G.h.revokeDevice('laptop', at(T0 + 63_000)), 'revokeDevice')
  await G.h.tick(T0 + 100 * 86_400_000)                             // the displayed code's key: a tombstone
  const { version, state } = await G.store.read()
  const s = structuredClone(state)
  const relId = (await G.h.contact(gh.atScanner)).relationships[0].id
  const nonce = (n) => Buffer.from(createHash('sha256').update('fixture/carrier/' + n).digest()).toString('base64url')
  s.register.carriers[relId] = [{ nonce: nonce(1), generation: '1' }, { nonce: nonce(2), generation: '2' }]
  if (!(await G.store.commit(version, s)).ok) throw new Error('carriers commit')
  return encodeState(await G.read())
}

/** A holder of person `name` that founded its personal community (Identity §5.4) by its own act: the root of its own devices' records. */
async function personal (name, fill, L = NEW) {
  const store = new L.InMemoryStore()
  const keys = L.seedKeys(new Uint8Array(64).fill(fill))
  const h = await L.createHolder({ store, keys, entropy: fixedEntropy(name) }, { invariants: true })
  const p = { name, h, store, keys, read: async () => (await store.read()).state }
  must(await h.foundPersonalCommunity({ name }, at(T0)), 'foundPersonalCommunity')
  must(await h.setProfile({ name }, at(T0)), 'setProfile')
  return p
}

async function transport () {
  const A = await holder('A', 0xa1), B = await personal('B', 0xb2), C = await holder('C', 0xc3)
  const ab = await meet([A, B, C], A, B, T0 + 60_000)
  const bc = await meet([A, B, C], C, B, T0 + 70_000)
  const ackOf = async (text, when) => {
    const m = must(await A.h.sendMessage(ab.atScanner, text, at(when)), 'message')
    const got = await B.h.receive(m.outbound[0].envelope, when + 1000)
    if (got.disposition !== 'unique') throw new Error('message ' + got.disposition)
    return got.outbound[0].digest
  }
  const held = await ackOf('one', T0 + 100_000)
  const accepted = await ackOf('two', T0 + 110_000)
  const failed = await ackOf('three', T0 + 120_000)
  await ackOf('four', T0 + 130_000)
  must(await B.h.report({ digest: held, status: 'awaiting-transport', reason: 'offline' }, T0 + 140_000), 'report held')
  must(await B.h.report({ digest: accepted, status: 'accepted' }, T0 + 141_000), 'report accepted')
  must(await B.h.report({ digest: failed, status: 'failed', reason: 'oversize' }, T0 + 142_000), 'report failed')
  // the duplicates' answers (RLTP-DEL-6330): one due, one handed over
  const msgs = []
  for (const [d, it] of Object.entries((await A.read()).outbox)) if (it.type.endsWith('/message/0.1')) msgs.push(it)
  for (const it of msgs.slice(1, 3)) await B.h.receive(it.envelope, T0 + 143_000)
  await B.h.resume(T0 + 144_000)
  const v = await B.h.pendingTransport(T0 + 144_000)
  const answer = v.entries.filter((e) => e.resend !== undefined)[0]
  if (!answer || !(await B.h.handOver(answer, T0 + 144_000, () => true))) throw new Error('answer')
  const own = must(await B.h.sendMessage(ab.atDisplayer, 'offline', at(T0 + 150_000)), 'message B→A')
  must(await B.h.report({ digest: own.outbound[0].digest, status: 'awaiting-transport', reason: 'transport-unreachable' }, T0 + 151_000), 'report own')
  const parked = must(await B.h.sendMessage(ab.atDisplayer, 'parked', at(T0 + 160_000)), 'message B→A, held')
  must(await B.h.report({ digest: parked.outbound[0].digest, status: 'accepted' }, T0 + 161_000), 'report parked accepted')
  must(await B.h.report({ digest: parked.outbound[0].digest, status: 'accepted', held: true }, T0 + 162_000), 'report parked held')
  // B's laptop: B admits it; a second holder of the same seed over a copy of
  // B's store writes A four times and C once, and the laptop signs sent
  // records: the first message to A in both versions, the second to A and the
  // one to C in x-own-log/0.2, each naming the admission of 0.1 as its parent.
  // B takes the admission, the records, the envelopes but that of the fourth,
  // and a piece of x-own-log/0.3 into its stock (own.take); the third envelope
  // stays without a record. No outbox item is made of any. A takes the first
  // and acknowledges it to B: the acknowledgement a fact of the stock
  must(await B.h.addDevice('laptop', at(T0 + 165_000)), 'addDevice laptop')
  const root = ownRootOf(await B.read())
  const dk = must(await B.h.deviceKey('laptop', communityLabel(root.group, 1)), 'deviceKey')
  const founderLabel = (await B.read()).groups[root.group].memberLabel
  const admit = await signRecord({ v: OWN_LOG, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: dk.device, keyAgreement: dk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-1' } }, (b) => B.keys.sign(founderLabel, b))
  const admitId = await recordId(admit)
  const copy = new NEW.InMemoryStore()
  if (!(await copy.commit(null, await B.read())).ok) throw new Error('copy commit')
  const B2 = await over('B', 0xb2, copy, 'B2')
  const sent = []
  for (const [text, when, to] of [['from the laptop', T0 + 170_000, ab.atDisplayer], ['from the laptop, again', T0 + 171_000, ab.atDisplayer], ['from the laptop, unrecorded', T0 + 172_000, ab.atDisplayer], ['from the laptop, before the stock', T0 + 172_500, ab.atDisplayer], ['from the laptop, to C', T0 + 172_700, bc.atDisplayer]]) {
    const act = 'laptop-' + (sent.length + 1)
    const r = must(await B2.h.sendMessage(to, text, at(when, { actId: act })), 'message B2')
    const o = r.outbound.find((x) => x.type.endsWith('/message/0.1'))
    const said = event(r, 'message.sent')
    const body = {
      act, contactId: to, digest: o.digest, threadId: o.threadId, rkid: o.recipient.rkid, keyAgreement: o.envelope.rkid,
      envelope: await envelopeHash(o.envelope), expiresAt: (await B2.read()).outbox[o.digest].expiresAt, mid: said.mid,
      sentAt: new Date(when).toISOString(), text: await digestBytes(new TextEncoder().encode(text)),
    }
    const record = (v) => signRecord({ v, kind: 'message.sent', group: root.group, parents: [admitId], signer: dk.device, body }, (b) => B.keys.sign(dk.label, b))
    sent.push({ o, when, act, r1: await record(OWN_LOG), r2: await record(OWN_LOG_2) })
  }
  const [first, second, , fourth, toC] = sent
  const newer = { ...first.r1, v: 'x-own-log/0.3' }
  const taken = must(await B.h.takeOwn({ records: [admit, first.r1, first.r2, second.r2, toC.r2, newer], envelopes: [first, second, sent[2], toC].map((s) => s.o.envelope) }, { when: T0 + 173_000 }), 'takeOwn')
  if (!taken.detail.records.every((x) => x.outcome === 'kept') || !taken.detail.envelopes.every((x) => x.outcome === 'kept') || taken.detail.reread.length !== 0) throw new Error('takeOwn: ' + JSON.stringify(taken.detail))
  const got = await A.h.receive(first.o.envelope, T0 + 174_000)
  if (got.disposition !== 'unique') throw new Error('laptop message ' + got.disposition)
  for (const o of got.outbound) await B.h.receive(o.envelope, T0 + 175_000)
  // B leaves C: the laptop's act toward C is no longer bound, and the act journals it
  const left = must(await B.h.depart(bc.atDisplayer, at(T0 + 176_000)), 'depart C')
  const journaled = left.events.filter((e) => e.type === 'own.assignment')
  if (journaled.length !== 1 || journaled[0].device !== dk.device || journaled[0].act !== toC.act || journaled[0].digest !== toC.o.digest || journaled[0].bound !== false || 'record' in journaled[0]) throw new Error('depart: ' + JSON.stringify(journaled))
  const s = await B.read()
  if (!Object.values(s.acts).some((a) => a.events.some((e) => e.type === 'own.assignment' && e.act === toC.act))) throw new Error('the assignment is not journaled')
  for (const x of sent) if (Object.hasOwn(s.outbox, x.o.digest)) throw new Error('an outbox item of a laptop message')
  const facts = Object.values(s.own.acks)
  // the fact is what the acknowledgement was judged on, kept under it, and nothing more
  if (facts.length !== 1 || Object.keys(s.own.acks)[0] !== ackFactKey(facts[0]) || Object.keys(facts[0]).sort().join() !== 'at,issuer,keyAgreement,ref,rkid,threadId' || facts[0].ref !== first.o.digest || facts[0].threadId !== first.o.threadId || facts[0].rkid !== first.o.recipient.rkid || facts[0].keyAgreement !== first.o.envelope.rkid || !Object.values(s.relationships).some((r) => r.tuples.some((t) => t.counterpartAnchor === facts[0].issuer))) throw new Error('no acknowledgement fact in the stock')
  const unchecked = Object.entries(s.own.records).filter(([k]) => k.startsWith('raw:'))
  if (unchecked.length !== 1 || unchecked[0][1].v !== 'x-own-log/0.3' || Object.keys(s.own.envelopes).length !== 4) throw new Error('stock')
  const seen = await B.h.ownSent()
  const row = (x) => seen.sent.find((r) => r.act === x.act)
  const versions = (x) => row(x).statements.map((st) => st.records.map((r) => r.v).sort().join())
  if (seen.sent.length !== 3 || !row(first)?.bound || !row(first).acknowledged || versions(first).join('|') !== `${OWN_LOG},${OWN_LOG_2}` ||
    !row(second)?.bound || row(second).acknowledged || versions(second).join('|') !== OWN_LOG_2 ||
    row(toC)?.stands !== 'assigned' || row(toC).bound || versions(toC).join('|') !== OWN_LOG_2) throw new Error('ownSent: ' + JSON.stringify(seen.sent))
  // the fourth: an item adopted before codec 13, as MIGRATIONS[12] leaves it —
  // one attempt, one submitted step, no retry, its digest in own.legacy
  const was = (await B2.read()).outbox[fourth.o.digest]
  const { version } = await B.store.read()
  const legacy = {
    type: was.type, recipient: was.recipient, threadId: was.threadId, envelope: was.envelope, attempt: 1,
    history: [{ status: 'submitted', at: fourth.when + 1, attempt: 1 }], expiresAt: was.expiresAt, adopted: true,
  }
  if (!(await B.store.commit(version, { ...s, outbox: { ...s.outbox, [fourth.o.digest]: legacy }, own: { ...s.own, legacy: [fourth.o.digest] } })).ok) throw new Error('legacy commit')
  const after = await B.h.ownSent()
  if (after.legacy.length !== 1 || after.legacy[0].digest !== fourth.o.digest || after.legacy[0].status !== 'submitted' || after.sent.length !== 3) throw new Error('ownSent legacy: ' + JSON.stringify(after.legacy))
  return encodeState(await B.read())
}

/** B of the published library 0.50.0 (codec 13), its stock with records of 0.1 and, unchecked, of 0.2 and 0.3; then it left A. */
async function lib050 () {
  const A = await holder('A', 0xa1, OLD), B = await personal('B', 0xb2, OLD)
  const ab = await meet([A, B], A, B, T0 + 60_000)
  must(await B.h.addDevice('laptop', at(T0 + 100_000)), 'addDevice laptop')
  const root = ownRootOf(await B.read())
  const dk = must(await B.h.deviceKey('laptop', OLD.communityLabel(root.group, 1)), 'deviceKey')
  const founderLabel = (await B.read()).groups[root.group].memberLabel
  const admit = await signRecord({ v: OWN_LOG, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: dk.device, keyAgreement: dk.keyAgreement, deviceId: 'dev-laptop', attempt: 'pair-1' } }, (b) => B.keys.sign(founderLabel, b))
  const copy = new OLD.InMemoryStore()
  if (!(await copy.commit(null, await B.read())).ok) throw new Error('copy commit')
  const B2 = await over('B', 0xb2, copy, 'B2', OLD)
  const sent = []
  for (const [text, when, v] of [['from the laptop', T0 + 110_000, OWN_LOG], ['from the laptop, in 0.2', T0 + 111_000, OWN_LOG_2]]) {
    const act = 'laptop-' + (sent.length + 1)
    const r = must(await B2.h.sendMessage(ab.atDisplayer, text, at(when, { actId: act })), 'message B2')
    const o = r.outbound.find((x) => x.type.endsWith('/message/0.1'))
    const said = event(r, 'message.sent')
    const body = {
      act, contactId: ab.atDisplayer, digest: o.digest, threadId: o.threadId, rkid: o.recipient.rkid, keyAgreement: o.envelope.rkid,
      envelope: await envelopeHash(o.envelope), expiresAt: (await B2.read()).outbox[o.digest].expiresAt, mid: said.mid,
      sentAt: new Date(when).toISOString(), text: await digestBytes(new TextEncoder().encode(text)),
    }
    sent.push({ o, record: await signRecord({ v, kind: 'message.sent', group: root.group, parents: [await recordId(admit)], signer: dk.device, body }, (b) => B.keys.sign(dk.label, b)) })
  }
  const [one, two] = sent
  const forged = { ...two.record, claims: { ...two.record.claims, contactId: 'c-someone-else' } }
  const newer = { ...two.record, v: 'x-own-log/0.3' }
  const taken = must(await B.h.takeOwn({ records: [admit, one.record, two.record, forged, newer], envelopes: sent.map((x) => x.o.envelope) }, { when: T0 + 112_000 }), 'takeOwn')
  if (!taken.detail.records.every((x) => x.outcome === 'kept')) throw new Error('takeOwn: ' + JSON.stringify(taken.detail))
  const s = await B.read()
  if (s.codec !== 13 || Object.keys(s.own.records).filter((k) => k.startsWith('raw:')).length !== 3) throw new Error('stock of 0.50.0')
  // B leaves A: the laptop's first message is no longer bound, and the act journals it in the form of codec 13
  const left = must(await B.h.depart(ab.atDisplayer, at(T0 + 113_000)), 'depart A')
  const journaled = left.events.filter((e) => e.type === 'own.assignment')
  if (journaled.length !== 1 || journaled[0].record !== await recordId(one.record) || journaled[0].bound !== false || 'device' in journaled[0]) throw new Error('depart: ' + JSON.stringify(journaled))
  return oldInternal.encodeState(await B.read())
}

/** A's state with a recognition register over its tuples, built by the register's own transitions. */
async function recognition (text) {
  const state = decodeState(text)
  const labels = Object.values(state.relationships).flatMap((r) => r.tuples.map((t) => t.ownPairLabel)).sort()
  if (labels.length < 2) throw new Error('recognition: two tuples expected')
  const terms = { above: (x, y) => x > y, retention: 90 * 86_400_000, gap: 60_000 }
  let reg = noRegister(), now = T0 + 500_000
  const step = (e, artifact = () => 'fixture: a mapping\'s bytes stand-in') => {
    const issued = plan(reg, e, now, terms).map((w) => ({ ...w, artifact: artifact(w) }))
    const out = commit(reg, e, now, terms, issued)
    if (!out.ok) throw new Error('recognition: ' + e.kind)
    reg = out.register
    now += 1000
  }
  for (const tuple of labels) step({ kind: 'opened', tuple, namedBy: [] })
  const [first, later] = labels
  step({ kind: 'probe', on: later, names: [first] })
  const pair = Object.keys(reg.pairs)[0]
  if (!pair) throw new Error('recognition: no pair taken on')
  step({ kind: 'submit', pair, doc: 'fixture-doc-1' })
  step({ kind: 'failed', doc: 'fixture-doc-1' })
  now += terms.retention
  step({ kind: 'time' })
  if (!reg.rest.lapsed.includes(pair)) throw new Error('recognition: the pair does not rest')
  const keys = seedKeys(new Uint8Array(64).fill(0xa1))
  const anchors = {}
  for (const label of labels) anchors[label] = (await keys.anchorOf(label)).anchor
  return encodeState(withRecognition(state, { register: reg, anchors }))
}

/** Every fixture file and its text. */
export async function generate () {
  acts = 0
  const main14 = await main()
  return { 'state-v14.json': main14, 'state-v14-open.json': await open(), 'state-v14-register.json': await register(), 'state-v14-transport.json': await transport(), 'state-v14-recognition.json': await recognition(main14), 'state-v13-lib-0.50.json': await lib050() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = await generate()
  const check = process.argv.includes('--check')
  let bad = 0
  for (const [f, text] of Object.entries(out)) {
    const at = fileURLToPath(new URL('./' + f, import.meta.url))
    if (check) {
      let held = null
      try { held = readFileSync(at, 'utf8') } catch { /* missing */ }
      if (held !== text) { console.error(`${f} differs from the generator's output`); bad++ } else console.log(`${f} reproduces (${text.length} bytes)`)
    } else { writeFileSync(at, text); console.log(`${f} written (${text.length} bytes)`) }
  }
  if (bad) process.exit(1)
}
