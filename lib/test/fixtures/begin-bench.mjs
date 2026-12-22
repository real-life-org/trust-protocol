// The bench of the tests of a holder that begins to keep the recognition register on a state of the earlier rule
// (test/recognition-begin.test.mjs, test/recognition-versions.test.mjs): reading the worlds of
// gen-recognition-legacy.mjs, carrying documents between their holders, and the start with its second reader.
import assert from 'node:assert/strict'
import { createHolder, labeledContext, ecdh } from '../../dist/index.js'
import { xRawOfMk } from '../../dist/crypto.js'
import { hitEntry } from '../../dist/continuity-mapping.js'
import { continuityTestModule } from '../../dist/testing.js'
import { decodeState, stateViolations } from '../../dist/internal.js'
import { termsFor } from '../../dist/trust/recognition-wire.js'
import { withHits, withUpgrade } from '../../dist/trust/recognition.js'
import { candidatesOf } from '../../dist/trust/state.js'

export const DAY = 86_400_000, HOUR = 3_600_000
export const MAPPING_1 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
export const open = (it) => !['delivered', 'failed'].includes(it.history.at(-1).status)
export const read = async (p) => (await p.store.read()).state
export const tuplesOf = (s) => Object.values(s.relationships).flatMap((r) => r.tuples)
export const nameOf = (p, label) => Object.entries(p.sides).find(([, t]) => t.label === label)?.[0] ?? label
/** The relationships of a holder in the names of its world: per relationship the tuples and the one that leads. */
export const shape = async (p) => Object.values((await read(p)).relationships).filter((r) => r.tuples.length > 0)
  .map((r) => ({ tuples: r.tuples.map((t) => nameOf(p, t.ownPairLabel)).sort(), head: nameOf(p, r.activeHead) })).sort((a, b) => (a.head < b.head ? -1 : 1))
export const contactIds = async (p) => (await p.holder.contacts()).map((c) => c.id).sort()

/** Every document the holders have to hand over is carried until nothing goes out; one for a key neither holds
 *  (a person nobody runs) is lost. `drop` loses more. */
export async function carry (people, when, drop = () => false) {
  for (let round = 0; round < 16; round++) {
    const out = []
    for (const p of people) out.push(...(await p.holder.resume(when)).outbound)
    if (!out.length) return
    while (out.length) {
      const o = out.shift()
      if (drop(o)) continue
      let to = null
      for (const p of people) if (Object.hasOwn((await read(p)).addresses.keys, o.envelope.rkid)) { to = p; break }
      if (!to) continue
      const got = await to.holder.receive(o.envelope, when)
      if (got.disposition === 'unique' || got.disposition === 'duplicate-known') out.push(...got.outbound)
    }
  }
  throw new Error('carry: no quiescence')
}
const ACK_TYPE = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
/** `from` writes `text` to its contact `contactId`, and `to` is handed the envelope. What happened is read at both
 *  ends and returned, nothing of it taken from what the sender believes: `on`, the tuple the envelope travels
 *  on (the name of the side of `to` whose key it is addressed to); what `to` answered (`disposition`, `ref`);
 *  `inbox`, how many entries of `to`'s inbox carry the text, and `under`, the contact `to` shows them under;
 *  `status`, the sender's last word on the document once the acknowledgement, if one came, was handed back.
 *  A message counts as arrived where `inbox` is 1, not where an acknowledgement came. */
export async function said (from, to, contactId, text, when, actId) {
  const sent = await from.holder.sendMessage(contactId, text, { when, actId })
  assert.equal(sent.ok, true, `${actId}: ${JSON.stringify(sent).slice(0, 200)}`)
  const doc = sent.outbound.find((o) => o.type.endsWith('/message/0.1'))
  assert.ok(doc, `${actId}: a message goes out`)
  const at = tuplesOf(await read(to)).find((q) => q.rkid === doc.envelope.rkid)
  const on = at ? nameOf(to, at.ownPairLabel) : null
  const got = await to.holder.receive(doc.envelope, when + 1000)
  const ack = (got.outbound ?? []).find((o) => o.type === ACK_TYPE)
  if (ack) await from.holder.receive(ack.envelope, when + 2000)
  const entries = (await to.holder.inbox()).filter((m) => m.text === text)
  const status = (await read(from)).outbox[doc.digest].history.at(-1).status
  return { on, disposition: got.disposition, ...(got.ref !== undefined ? { ref: got.ref } : {}), inbox: entries.length, under: entries.map((m) => m.contactId), status, digest: doc.digest }
}
/** The message `text` is in the inbox of `to` exactly once, under the contact `under`: what "arrived" means for a
 *  message that was kept and delivered later. A count alone, or the sender's status, does not say where it is shown. */
export async function arrivedOnce (to, text, under, what) {
  const found = (await to.holder.inbox()).filter((m) => m.text === text).map((m) => m.contactId)
  assert.deepEqual(found, [under], `${what}: the message is in the inbox of ${to.name} once, under ${under}`)
}
export const opened = (p) => createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule], invariants: true })

/** `p` begins at `when`, by the resume of this library opened over its stock: nothing of its relationships, contacts and heads moves, the rules hold, the earlier
 *  rule's machine is ended, and the holder opens again. `start` is what the start is to take on, written out
 *  (fixtures/recognition-ends.mjs STARTS): where it is given the start is held against it, and a mapping is
 *  issued over every pair it names and over no other. The reading with the keys below uses the library's own
 *  entry function and rule (it would agree with a library that reads wrongly); the written start does not. */
export async function begins (p, when, what, start) {
  p.holder = await opened(p)
  const before = { state: await read(p), shape: await shape(p), contacts: await contactIds(p) }
  assert.equal(decodeState(JSON.stringify(before.state)).recognition.phase, 'pending', `${what}: the stock of the earlier rule opens with its start pending`)
  const r = await p.holder.resume(when)
  const s = await read(p)
  assert.equal(s.recognition.phase, 'active', `${what}: the resume made the start`)
  assert.deepEqual([await shape(p), await contactIds(p)], [before.shape, before.contacts], `${what}: nothing moved`)
  // (that the commit of the start writes no relationship and no contact is a rule of that commit, held by the
  // holder opened with its invariants; the resume around it runs what else is due, a mapping to send again for one)
  const frame = (st) => [Object.fromEntries(Object.entries(st.relationships).map(([id, r]) => [id, { contactId: r.contactId, activeHead: r.activeHead, chainedInto: r.chainedInto, tuples: r.tuples.map((q) => [q.ownPairLabel, q.deactivated, q.rkid, q.counterpartAnchor]) }])), Object.fromEntries(Object.entries(st.contacts).map(([id, c]) => [id, { pos: c.pos, status: c.status, aliases: c.aliases, relIds: c.relIds }])), st.entryOrder]
  assert.deepEqual(frame(s), frame(before.state), `${what}: no relationship, tuple, contact or entry comes, goes or changes its place`)
  assert.deepEqual(stateViolations(s), [], what)
  assert.deepEqual([Object.values(s.duties).filter((d) => d.kind === 'continuity' && d.step === 'mapping'), Object.values(s.outbox).filter((it) => it.type === MAPPING_1 && open(it))], [[], []], `${what}: the earlier rule's machine is ended`)
  assert.deepEqual(s.recognition.register.facts.tuples, tuplesOf(s).map((t) => t.ownPairLabel).sort(), what)
  if (start !== undefined) {
    const { startShown } = await import('./recognition-ends.mjs')
    assert.deepEqual(startShown(p, s), start, `${what}: the start as it is written out`)
    const issued = Object.entries(s.recognition.register.pairs).filter(([, r]) => typeof r.out.artifact === 'string').map(([k]) => k.split('+').map((l) => nameOf(p, l)).sort().join('+')).sort()
    assert.deepEqual(issued, Object.keys(start.owed).sort(), `${what}: a mapping is issued over every pair owed, and over no other`)
  }
  // a second reader with the keys, written here: every anchor held is the tuple's own, and the names the
  // register starts with are those the kept bytes give (the entry of each other tuple's counterpart anchor under
  // the probe's key), for every tuple that keeps a probe and whose key is there, and for no other
  const f = s.recognition.register.facts, named = {}
  for (const q of tuplesOf(s)) {
    const ctx = await labeledContext(p.seed, q.ownPairLabel)
    assert.equal(s.recognition.anchors[q.ownPairLabel], ctx.anchor, `${what}: the own anchor of ${nameOf(p, q.ownPairLabel)}`)
    if (q.probeIn.kept === null || s.addresses.tombstones.includes(q.rkid)) continue
    const shared = await ecdh(ctx.x.priv, xRawOfMk(q.counterpartKeyAgreement))
    const listed = []
    for (const u of tuplesOf(s)) if (u !== q && (await hitEntry(shared, { own: ctx.anchor, counterpart: q.counterpartAnchor }, u.counterpartAnchor, q.probeIn.kept.blinded)) !== null) listed.push(u.ownPairLabel)
    named[q.ownPairLabel] = listed.sort()
  }
  assert.deepEqual(f.probes, named, `${what}: the names of the kept probes`)
  // what the start takes on, by the rule over the facts as this reader has them: the mapping over every chained
  // pair with both keys and over every hit of a kept probe, and nothing else
  const facts = { ...f, owed: {}, united: [], acknowledged: [], probes: named, openings: s.openings }
  const above = termsFor(before.state, s.recognition.anchors).above
  for (const [pair, via] of Object.entries(f.chained)) if (pair.split('+').every((l) => !f.gone.includes(l))) assert.deepEqual(f.owed[pair], [via], `${what}: the mapping over the chained pair is taken on`)
  assert.deepEqual(Object.keys(f.owed).sort(), Object.keys(withHits(withUpgrade(facts), above).owed).sort(), `${what}: the mappings taken on`)
  for (const pair of Object.keys(f.owed)) assert.ok(typeof s.recognition.register.pairs[pair]?.out.artifact === 'string', `${what}: the mapping over ${pair} is issued`)
  // the probe once more: the duty of every head that is not gone, keeps no probe of its counterpart and was
  // opened with a candidate, from the sequence above the one the tuple sent, and of no other tuple
  const again = Object.values(before.state.relationships).filter((r) => r.tuples.length > 0).map((r) => ({ r, q: r.tuples.find((x) => x.ownPairLabel === r.activeHead) }))
    .filter(({ q }) => !s.addresses.tombstones.includes(q.rkid) && !Object.hasOwn(named, q.ownPairLabel) && candidatesOf(before.state, q).length > 0)
  assert.deepEqual(Object.values(s.duties).filter((d) => d.from !== undefined).map((d) => [d.id, d.kind, d.step, d.tuple, d.relId, d.from]).sort(),
    again.map(({ r, q }) => [`continuity:probe:${q.ownPairLabel}`, 'continuity', 'probe', q.ownPairLabel, r.id, String(BigInt(q.probeOut.seq) + 1n)]).sort(), `${what}: the probes that go out once more`)
  p.holder = await opened(p)
  return { before, result: r }
}
