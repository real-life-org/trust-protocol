// own-fixture: two real holders over one seed for the own devices' tests.
// The phone T founded its community, met the friend B and admitted the
// laptop; L is a holder over a copy of T's store from then.
import assert from 'node:assert/strict'
import { InMemoryStore, rowsStock } from '../dist/testing.js'
import { communityLabel, digestBytes } from '../dist/index.js'
import { OWN_LOG, envelopeHash, ownRootOf, recordId, signRecord } from '../dist/own-log.js'
import { T0, met, opts, person } from './holder-fixture.mjs'

export const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r }
export const MSG = 'https://real-life.org/trust-tasks/spec/message/0.1'
const te = new TextEncoder()
export const perms = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])))
/** a message's sentAt as the holder writes it: the sender's clock in whole seconds (Message Tasks 3030) */
export const sentAtOf = (when) => new Date(Math.floor(when / 1000) * 1000).toISOString().replace('.000Z', 'Z')
export const unsigned = ({ sig, ...r }) => r
export const status = async (P, digest) => (await P.h.deliveryStatus(digest)).items.map((i) => i.status)

/** `rows` (per call): the phone T and the laptop L run on the rows test format (holder-fixture.mjs) */
export async function world (fill, { rows = false } = {}) {
  let clock = T0 + 1_000_000
  const tick = (n = 10_000) => (clock += n)
  const T = { ...(await person(fill, rows ? { rows: true } : {})), fill }
  ok(await T.h.foundPersonalCommunity({ name: 'T' }, opts(T0)))
  const B = await person(fill + 1)
  ok(await B.h.foundPersonalCommunity({ name: 'B' }, opts(T0)))
  const { a } = await met(T, B, T0 + 10_000)
  ok(await T.h.addDevice('laptop', opts(tick())))
  ok(await T.h.addDevice('tablet', opts(tick())))
  const root = ownRootOf(await T.read())
  const context = communityLabel(root.group, 1)
  const dk = ok(await T.h.deviceKey('laptop', context))
  const tk = ok(await T.h.deviceKey('tablet', context))
  const founderLabel = (await T.read()).groups[root.group].memberLabel
  const byFounder = (b) => T.keys.sign(founderLabel, b)
  const byLaptop = (b) => T.keys.sign(dk.label, b)
  const byTablet = (b) => T.keys.sign(tk.label, b)
  const admitOf = (k, deviceId, attempt) => signRecord({ v: OWN_LOG, kind: 'device.admit', group: root.group, parents: [], signer: root.founder, body: { device: k.device, keyAgreement: k.keyAgreement, deviceId, attempt } }, byFounder)
  const admit = await admitOf(dk, 'dev-laptop', 'pair-1')
  const admitTablet = await admitOf(tk, 'dev-tablet', 'pair-2')
  let L
  if (rows) {
    const stock = rowsStock()
    await stock.seed(await T.read())
    L = { ...(await person(fill, { rows: stock })), fill }
  } else {
    const store = new InMemoryStore()
    await store.commit(null, (await T.store.read()).state)
    L = { ...(await person(fill, { store })), fill }
  }
  /** the laptop writes: its holder seals, and the laptop signs what it sent */
  async function write (text, act) {
    const sent = ok(await L.h.sendMessage(a.id, text, opts(tick(), { actId: act })))
    const o = sent.outbound.find((x) => x.type === MSG)
    const said = sent.events.find((e) => e.type === 'message.sent')
    const item = (await L.read()).outbox[o.digest]
    const body = {
      act, contactId: a.id, digest: o.digest, threadId: o.threadId, rkid: o.recipient.rkid, keyAgreement: o.envelope.rkid,
      envelope: await envelopeHash(o.envelope), expiresAt: item.expiresAt, mid: said.mid, sentAt: sentAtOf(clock), text: await digestBytes(te.encode(text)),
    }
    const record = await signRecord({ v: OWN_LOG, kind: 'message.sent', group: root.group, parents: [await recordId(admit)], signer: dk.device, body }, byLaptop)
    return { o, record }
  }
  /** the friend takes an envelope and gives its acknowledgement */
  async function acknowledged (o) {
    const got = await B.h.receive(o.envelope, tick())
    return got.outbound.find((x) => x.type.includes('delivery-ack'))
  }
  /** the phone opened again over its store */
  const reopen = async (P) => ({ ...(await person(fill, rows ? { rows: P.stock } : { store: P.store })), fill })
  return { T, L, B, a, root, dk, tk, admit, admitTablet, admitOf, byFounder, byLaptop, byTablet, write, acknowledged, reopen, tick, now: () => clock, context }
}

/** Acknowledgements as the counterpart of the channel `rkid` makes them, for any thread and document: sealed to
 *  T, under the channel's key unless another is given. */
export async function forger (T, rkid, tick) {
  const { ackDocument, ackKeyOf, macAck } = await import('../dist/ack.js')
  const { seal } = await import('../dist/delivery.js')
  const { xRawOfMk } = await import('../dist/crypto.js')
  const s = await T.read()
  const tuple = Object.values(s.relationships).flatMap((r) => r.tuples).find((x) => x.rkid === rkid)
  const label = s.addresses.keys[rkid].label
  const mine = (await T.keys.anchorOf(label)).anchor
  const shared = (await T.keys.agree(rkid, xRawOfMk(tuple.counterpartKeyAgreement), () => ({ status: 'live', label }))).shared
  let n = 0
  return async ({ issuer = tuple.counterpartAnchor, key, threadId, ref }) => {
    const doc = await macAck(ackDocument({ id: `00000000-0000-4000-8000-${rkid.length % 10}${String(++n).padStart(11, '0')}`, issuer, recipient: mine, threadId, issuedAt: new Date(tick()).toISOString(), ref }), key ?? await ackKeyOf(shared, issuer, mine))
    return seal(doc, rkid)
  }
}
