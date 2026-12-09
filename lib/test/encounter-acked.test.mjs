#!/usr/bin/env node
// EnactmentRecord.outAcked (codec 8): the record says that the counterpart
// holds the own credential once the document that carried it was
// acknowledged, a verified delivery-ack. An adapter's report of delivery
// says nothing of the kind.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { T0, opts, scanned, settle, communityPerson } from './holder-fixture.mjs'

const records = async (P) => Object.values((await P.read()).encounter.records)
const ACK = 'https://real-life.org/trust-tasks/spec/delivery-ack/0.1'

test('encounter, the own credential acknowledged: the displayer\'s record after the ack of its counter-step document, the scanner\'s after the ack of its bundle; not before', async () => {
  const A = await communityPerson(0xc1), B = await communityPerson(0xd1)
  const s = await scanned(A, B, T0)
  assert.equal((await records(A))[0].outAcked, undefined, 'the bundle is out, not acknowledged')
  const g = await B.h.receive(s.bundle.envelope, T0 + 2000)
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  const d = await B.h.decide(prompt.id, 'accept', opts(T0 + 3000))
  assert.equal((await records(B))[0].outAcked, undefined, 'the counter-step is out, not acknowledged')
  await settle([A, B], [...g.outbound, ...d.outbound], T0 + 4000)
  assert.equal((await records(A))[0].outAcked, true)
  assert.equal((await records(B))[0].outAcked, true)
})

test('encounter, the own credential acknowledged: an adapter\'s report of delivery marks the outbox item and not the record; the ack that follows does', async () => {
  const A = await communityPerson(0xc2), B = await communityPerson(0xd2)
  const s = await scanned(A, B, T0)
  const g = await B.h.receive(s.bundle.envelope, T0 + 2000)
  const prompt = (await B.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  const d = await B.h.decide(prompt.id, 'accept', opts(T0 + 3000))
  const counter = d.outbound[0]
  // the carrier says delivered; Al has not acknowledged
  const rep = await B.h.report({ digest: counter.digest, status: 'delivered' }, T0 + 3500)
  assert.equal(rep.ok, true, JSON.stringify(rep))
  const sB = await B.read()
  assert.equal(sB.outbox[counter.digest].history.at(-1).status, 'delivered')
  assert.equal(Object.values(sB.encounter.records)[0].outAcked, undefined, 'a report is not an acknowledgement')
  // Al takes the document and acknowledges
  const got = await A.h.receive(counter.envelope, T0 + 4000)
  const ack = got.outbound.find((o) => o.type === ACK)
  assert.ok(ack, 'Al acknowledges the counter-step')
  await B.h.receive(ack.envelope, T0 + 5000)
  assert.equal((await records(B))[0].outAcked, true)
})

test('encounter, the own credential acknowledged: the ack of another document on the relationship changes no record', async () => {
  const A = await communityPerson(0xc3), B = await communityPerson(0xd3)
  const s = await scanned(A, B, T0)
  const g = await B.h.receive(s.bundle.envelope, T0 + 2000)
  // everything but Bea's answer to the request is delivered and acknowledged: probes, stars, the bundle's ack
  await settle([A, B], g.outbound, T0 + 3000)
  assert.equal((await records(B))[0].out, null)
  assert.equal((await records(B))[0].outAcked, undefined)
})
