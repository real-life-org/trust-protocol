#!/usr/bin/env node
// A message is taken on any tuple of a live relationship whose key is held
// (trust-protocol#271, step 4c: what is under way while two contacts become
// one must not be lost). The two sides of a relationship can lead different
// tuples for a while: one chained or united, the other has not yet. What
// the other sends to the tuple it leads arrives on a tuple that no longer
// leads here; until this step it was refused there (RLTP-TRU-6240) and
// failed at the sender's horizon.
//
// Real holders on the stocks the published 0.51.0 leaves
// (test/fixtures/gen-recognition-legacy.mjs), opened by this library: the
// rule is the same while the start is pending and once the holder keeps the
// recognition register.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, labeledContext, seal, iso, ecdh, xRawOfMk } from '../dist/index.js'
import { messageKeyOf, messageMac, MESSAGE_TYPE, INBOX_BOUND } from '../dist/message.js'
import { continuityTestModule } from '../dist/testing.js'
import * as published from 'rltp-0-51'
import * as publishedTesting from 'rltp-0-51/testing'
import { stateViolations, unite } from '../dist/internal.js'
import { SCENARIOS, T1 } from './fixtures/gen-recognition-legacy.mjs'
import { DAY, HOUR, begins, read, shape, tuplesOf } from './fixtures/begin-bench.mjs'

const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'
const last = (it) => it.history.at(-1)
const relOf = async (p, name) => {
  const s = await read(p)
  const rel = Object.values(s.relationships).find((r) => r.tuples.some((q) => q.ownPairLabel === p.sides[name].label))
  return { rel, contactId: Object.values(s.contacts).find((c) => c.relIds.includes(rel.id)).id }
}
const opened = (p) => createHolder({ store: p.store, keys: p.keys }, { modules: [continuityTestModule], invariants: true })
let n = 0
const say = async (p, contactId, text, when) => {
  const r = await p.holder.sendMessage(contactId, text, { when, actId: `any-tuple-${++n}` })
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200))
  return r.outbound.find((o) => o.type === MESSAGE_TYPE)
}
/** A message as `p` would seal it on its tuple `name`, with a body of the caller's. */
async function crafted (p, name, body, when) {
  const tp = tuplesOf(await read(p)).find((q) => q.ownPairLabel === p.sides[name].label)
  const own = await labeledContext(p.seed, tp.ownPairLabel)
  const key = await messageKeyOf(await ecdh(own.x.priv, xRawOfMk(tp.counterpartKeyAgreement)), own.anchor, tp.counterpartAnchor)
  const doc = { id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: own.anchor, recipient: tp.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(when), payload: { body, proof: { mac: await messageMac(key, body) } } }
  return seal(doc, tp.counterpartKeyAgreement)
}

const OLD = { createHolder: published.createHolder, InMemoryStore: publishedTesting.InMemoryStore, stateBuilder: publishedTesting.stateBuilder, continuityTestModule: publishedTesting.continuityTestModule }
for (const [register, old] of [[true, false], [false, true]]) {
  const who = old ? 'the sender runs 0.51.0, the receiver is opened by this library over the store 0.51.0 wrote' : 'both keep the register'
  const libs = old ? { A: OLD, C: OLD } : undefined
  test(`message on any tuple (${who}): the two lead different tuples — A chained x onto P and leads x; C still holds the two apart and writes on P. A is opened anew and fetches the original twice: the message is taken on P, once in the inbox, with one event; the second arrival is a known document. A\'s acknowledgement reaches C and the message is delivered there`, { timeout: 240_000 }, async () => {
    const { w } = await SCENARIOS['one-side-booked'](libs)
    const record = (await shape(w.A)).length === 1 ? ['A', 'C'] : ['C', 'A']
    const [A, C] = [w[record[0]], w[record[1]]]
    let t = T1 + HOUR
    if (register) { await begins(C, t += 1000, 'C'); await begins(A, t += 1000, 'A') }
    assert.deepEqual([(await shape(A)).map((r) => [r.tuples, r.head]), (await shape(C)).map((r) => r.tuples)], [[[['P', 'x'], 'x']], [['P'], ['x']]], 'A leads x of the two; C holds them apart')
    const { contactId } = await relOf(C, 'P')
    const sent = await say(C, contactId, 'on the tuple you no longer lead', t += 1000)
    A.holder = await opened(A)
    await A.holder.resume(t += 1000)
    const got = await A.holder.receive(sent.envelope, t += 1000)
    assert.deepEqual([got.disposition, got.events.filter((e) => e.type === 'message.received').length, got.outbound.filter((o) => o.type === ACK).length], ['unique', 1, 1])
    const again = await A.holder.receive(sent.envelope, t += 1000)
    assert.deepEqual([again.disposition, again.events ?? []], ['duplicate-known', []])
    const inbox = await A.holder.inbox()
    assert.deepEqual([inbox.map((m) => m.text), stateViolations(await read(A))], [['on the tuple you no longer lead'], []])
    // booked at the tuple it arrived on
    assert.deepEqual(Object.keys((await read(A)).messages.records[A.sides.P.label] ?? {}).length, 1)
    assert.equal((await C.holder.receive(got.outbound.find((o) => o.type === ACK).envelope, t += 1000)).disposition, 'unique')
    assert.equal(last((await read(C)).outbox[sent.digest]).status, 'delivered')
  })

  test(`message on any tuple (${who}): blocked — the same, with A having blocked the contact, opened anew and the original fetched twice: nothing in the inbox and no event either time, and the message is acknowledged and delivered at C all the same`, { timeout: 240_000 }, async () => {
    const { w } = await SCENARIOS['one-side-booked'](libs)
    const record = (await shape(w.A)).length === 1 ? ['A', 'C'] : ['C', 'A']
    const [A, C] = [w[record[0]], w[record[1]]]
    let t = T1 + HOUR
    if (register) { await begins(C, t += 1000, 'C'); await begins(A, t += 1000, 'A') }
    A.holder = await opened(A)
    const mine = await relOf(A, 'x')
    assert.equal((await A.holder.act('message.block', { contactId: mine.contactId, blocked: true }, t += 1000, { actId: `any-tuple-block-${register}-${old}` })).ok, true)
    const sent = await say(C, (await relOf(C, 'P')).contactId, 'to someone who blocked me', t += 1000)
    A.holder = await opened(A)
    await A.holder.resume(t += 1000)
    const got = await A.holder.receive(sent.envelope, t += 1000)
    assert.deepEqual([got.disposition, got.events.filter((e) => e.type === 'message.received'), (await A.holder.inbox()).length], ['unique', [], 0])
    const again = await A.holder.receive(sent.envelope, t += 1000)
    assert.deepEqual([again.disposition, (again.events ?? []).filter((e) => e.type === 'message.received'), (await A.holder.inbox()).length], ['duplicate-known', [], 0], 'fetched a second time: a known document, still nothing shown or announced')
    assert.equal((await C.holder.receive(got.outbound.find((o) => o.type === ACK).envelope, t += 1000)).disposition, 'unique')
    assert.equal(last((await read(C)).outbox[sent.digest]).status, 'delivered')
  })
}

test('message on any tuple: one message is one message for the relationship — the same body under the same mid arrives on the tuple that leads and then on the one that does not: one entry, one event, the second taken with no new effect. Another body under that mid on the other tuple is refused', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + HOUR
  await begins(A, t, 'A')
  const body = { type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(t / 1000) * 1000), text: 'once' }
  const first = await A.holder.receive(await crafted(C, 'x', body, t), t += 1000)
  assert.deepEqual([first.disposition, first.events.filter((e) => e.type === 'message.received').length], ['unique', 1])
  const second = await A.holder.receive(await crafted(C, 'P', body, t), t += 1000)
  assert.deepEqual([second.disposition, second.events.filter((e) => e.type === 'message.received'), (await A.holder.inbox()).length], ['unique', [], 1], 'the same message on the other tuple: taken, no second effect')
  const other = await A.holder.receive(await crafted(C, 'P', { ...body, text: 'twice' }, t), t += 1000)
  assert.deepEqual([other.disposition, other.ref, (await A.holder.inbox()).map((m) => m.text)], ['failed', 'RLTP-MSG-4330', ['once']])
  // the sending time is asked first, on either tuple: another body under the known mid that is too old (4040)
  // or from too far ahead (4050) is refused for its time
  for (const name of ['x', 'P']) {
    for (const [dt, ref] of [[-181 * DAY, 'RLTP-MSG-4040'], [2 * DAY, 'RLTP-MSG-4050']]) {
      const late = await A.holder.receive(await crafted(C, name, { ...body, sentAt: iso(Math.floor((t + dt) / 1000) * 1000), text: 'another body, out of its time' }, t), t += 1000)
      assert.deepEqual([late.disposition, late.ref], ['failed', ref], `${name} ${ref}`)
    }
  }
  assert.deepEqual(stateViolations(await read(A)), [])
})

test('message on any tuple: what it does not open — a message whose MAC does not hold under the keys of the tuple it arrives on; a message on a tuple whose key is gone; a message on a key whose tuple left with its relationship; a message whose issuer is not the counterpart of the tuple it arrives on', { timeout: 240_000 }, async () => {
  // a MAC under the keys of another tuple of the same relationship
  const closed = (await SCENARIOS['chain-closed']()).w
  let t = T1 + HOUR
  await begins(closed.A, t, 'A')
  const body = (text) => ({ type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(t / 1000) * 1000), text })
  const wrong = await (async () => {
    const px = tuplesOf(await read(closed.C)).find((q) => q.ownPairLabel === closed.C.sides.x.label), pp = tuplesOf(await read(closed.C)).find((q) => q.ownPairLabel === closed.C.sides.P.label)
    const ownX = await labeledContext(closed.C.seed, px.ownPairLabel), ownP = await labeledContext(closed.C.seed, pp.ownPairLabel)
    const keyX = await messageKeyOf(await ecdh(ownX.x.priv, xRawOfMk(px.counterpartKeyAgreement)), ownX.anchor, px.counterpartAnchor)
    const b = body('under the wrong keys')
    return seal({ id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: ownP.anchor, recipient: pp.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(t), payload: { body: b, proof: { mac: await messageMac(keyX, b) } } }, pp.counterpartKeyAgreement)
  })()
  const r1 = await closed.A.holder.receive(wrong, t += 1000)
  assert.deepEqual([r1.disposition, r1.ref, (await closed.A.holder.inbox()).length], ['failed', 'RLTP-MSG-4020', 0])
  // the key of the tuple is gone
  const gone = (await SCENARIOS['chain-key-gone']()).w
  let tg = T1 + 101 * DAY
  await begins(gone.A, tg, 'A')
  const r2 = await gone.A.holder.receive(await crafted(gone.C, 'P', { type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(tg / 1000) * 1000), text: 'to a key that is gone' }, tg), tg += 1000)
  assert.deepEqual([r2.disposition, r2.reason, r2.key, (await gone.A.holder.inbox()).length], ['failed', 'decryption-failed', 'retired', 0], 'the envelope is not opened')
  // the relationship left
  const left = (await SCENARIOS['chain-closed']()).w
  await begins(left.A, t, 'A')
  const { contactId } = await relOf(left.A, 'x')
  const env = await crafted(left.C, 'P', body('to someone who let me go'), t)
  assert.equal((await left.A.holder.act('trust.depart', { contactId }, t += 1000, { actId: 'any-tuple-depart' })).ok, true)
  const r3 = await left.A.holder.receive(env, t += 1000)
  assert.deepEqual([r3.disposition, r3.reason, r3.stage, r3.ref, (await left.A.holder.inbox()).length], ['failed', 'validation-failed', 8, undefined, 0], 'the key is still held, and no tuple of a relationship is its own any more')
  // an issuer that is not the counterpart of the arrival tuple, with a MAC that holds under that tuple's keys
  const fromP = tuplesOf(await read(closed.C)).find((q) => q.ownPairLabel === closed.C.sides.P.label), fromX = tuplesOf(await read(closed.C)).find((q) => q.ownPairLabel === closed.C.sides.x.label)
  const ownP = await labeledContext(closed.C.seed, fromP.ownPairLabel), ownX = await labeledContext(closed.C.seed, fromX.ownPairLabel)
  const keyP = await messageKeyOf(await ecdh(ownP.x.priv, xRawOfMk(fromP.counterpartKeyAgreement)), ownP.anchor, fromP.counterpartAnchor)
  const b4 = body('from another anchor')
  const stranger = await seal({ id: crypto.randomUUID(), type: MESSAGE_TYPE, issuer: ownX.anchor, recipient: fromP.counterpartAnchor, threadId: crypto.randomUUID(), issuedAt: iso(t), payload: { body: b4, proof: { mac: await messageMac(keyP, b4) } } }, fromP.counterpartKeyAgreement)
  const r4 = await closed.A.holder.receive(stranger, t += 1000)
  assert.deepEqual([r4.disposition, r4.reason, r4.stage, r4.ref, (await closed.A.holder.inbox()).length], ['failed', 'validation-failed', 8, undefined, 0], 'refused for its issuer, before the MAC is asked')
})

test('message on any tuple: the rates of two relationships that become one are counted together — what the one taken in counted is counted by the one that stays, in order, and it has no entry of its own any more', async () => {
  const { w } = await SCENARIOS['flow-open']()
  await begins(w.A, T1 + HOUR, 'A')
  const s = await read(w.A)
  const [r0, r1] = Object.values(s.relationships).filter((r) => r.tuples.length > 0)
  const rated = { ...s, messages: { ...s.messages, rates: { [r0.id]: { invites: [5], messages: [10, 30] }, [r1.id]: { invites: [], messages: [20] } } } }
  const out = unite(rated, r0.id, r1.id, r0.activeHead, 10n ** 18n - 1n).state
  assert.deepEqual(out.messages.rates, { [r0.id]: { invites: [5], messages: [10, 20, 30] } })
  // none to take over: as it was
  const plain = { ...s, messages: { ...s.messages, rates: { [r0.id]: { invites: [], messages: [10] } } } }
  assert.deepEqual(unite(plain, r0.id, r1.id, r0.activeHead, 10n ** 18n - 1n).state.messages.rates, { [r0.id]: { invites: [], messages: [10] } })
})

test('message on any tuple: a full inbox takes a message it knows on another tuple of the relationship — the inbox of the relationship is at its bound; a message that arrived on the leading tuple comes again on the other: taken, with no new entry; one it does not know is turned away', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const { A, C } = w
  let t = T1 + HOUR
  const body = { type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(t / 1000) * 1000), text: 'known' }
  assert.equal((await A.holder.receive(await crafted(C, 'x', body, t), t += 1000)).disposition, 'unique')
  // the inbox filled to its bound with entries of this relationship (written into the store)
  const { state, version } = await A.store.read()
  const inbox = { ...state.messages.inbox }
  const one = Object.values(inbox)[0]
  for (let i = Object.keys(inbox).length; i < INBOX_BOUND; i++) inbox[`uFill${String(i).padStart(4, '0')}`] = { ...one, id: `uFill${String(i).padStart(4, '0')}`, mid: crypto.randomUUID() }
  assert.equal((await A.store.commit(version, { ...state, messages: { ...state.messages, inbox } })).ok, true)
  A.holder = await opened(A)
  const again = await A.holder.receive(await crafted(C, 'P', body, t), t += 1000)
  assert.deepEqual([again.disposition, (await A.holder.inbox()).length], ['unique', INBOX_BOUND])
  const fresh = await A.holder.receive(await crafted(C, 'P', { ...body, mid: crypto.randomUUID(), text: 'new' }, t), t += 1000)
  assert.deepEqual([fresh.disposition, fresh.reason], ['failed', 'rate-limited'])
})

test('message on any tuple: the flag is the handler\'s to set, true or absent, under the tuple binding and not beside pinned', async () => {
  const { w } = await SCENARIOS['chain-closed']()
  const mod = (task) => ({ name: 'flag-test', tasks: { 'https://real-life.org/trust-tasks/spec/flag-test/0.1': { proof: 'absent', decode: (p) => p, apply: (state) => ({ state }), ...task } } })
  const open = (task) => createHolder({ store: w.A.store, keys: w.A.keys }, { modules: [continuityTestModule, mod(task)] })
  await open({ anyTuple: true })
  await assert.rejects(open({ anyTuple: false }), /anyTuple is true or absent/)
  await assert.rejects(open({ anyTuple: true, pinned: true }), /anyTuple is true or absent/)
  await assert.rejects(open({ anyTuple: true, channel: () => ({ keyAgreement: 'z', contactId: 'c' }) }), /anyTuple is true or absent/)
})

test('message on any tuple: the event and the inbox name the same contact — a relationship that stands behind two contact entries (the chain of two-entries): a message that arrives on the tuple that does not lead is announced for the contact the inbox shows it under', { timeout: 240_000 }, async () => {
  const { w } = await SCENARIOS['two-entries']()
  const { A, C } = w
  let t = T1 + HOUR
  await begins(A, t, 'A')
  assert.equal(Object.keys((await read(A)).contacts).length, 2, 'two entries on A')
  const body = { type: 'message@1', mid: crypto.randomUUID(), sentAt: iso(Math.floor(t / 1000) * 1000), text: 'for which contact?' }
  const got = await A.holder.receive(await crafted(C, 'P', body, t), t += 1000)
  const ev = got.events.filter((e) => e.type === 'message.received')
  const inbox = await A.holder.inbox()
  assert.deepEqual([got.disposition, ev.length, inbox.length], ['unique', 1, 1])
  assert.deepEqual([ev[0].inboxId, ev[0].contactId], [inbox[0].id, inbox[0].contactId])
  assert.equal(ev[0].contactId, tuplesOf(await read(A)).find((q) => q.ownPairLabel === A.sides.P.label).entryId, 'the entry of the tuple it arrived on')
  // and one on the other tuple, for the other entry
  const next = await A.holder.receive(await crafted(C, 'x', { ...body, mid: crypto.randomUUID(), text: 'and this one?' }, t), t += 1000)
  const ev2 = next.events.filter((e) => e.type === 'message.received')
  const shown = (await A.holder.inbox()).find((m) => m.id === ev2[0].inboxId)
  assert.deepEqual([next.disposition, ev2[0].contactId, ev2[0].contactId === ev[0].contactId], ['unique', shown.contactId, false])
  assert.equal(ev2[0].contactId, tuplesOf(await read(A)).find((q) => q.ownPairLabel === A.sides.x.label).entryId)
})
