#!/usr/bin/env node
// continuity-mapping-2 (Trust 0.32 inventory 6840, 6880, 6940–6970, 6280,
// 6945; trust-protocol#271 step 4b-1): the @2 mapping issued and checked as
// pure functions against vectors/continuity-mapping-2.json, whose MACs and
// entries are computed with node:crypto, not with the library. A holder takes
// continuity-mapping/0.2 where its state keeps the recognition register.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { jcs } from '../dist/index.js'
import { checkMapping, issueMapping, hitEntry, mapping2FormOk, REFUSED, pairKey } from '../dist/continuity-mapping.js'
import { continuityMappingOk } from '../dist/continuity.js'
import { continuityParts } from '../dist/trust/continuity.js'
import { emptyState, CODEC, withRecognition } from '../dist/internal.js'
import { noRegister } from '../dist/trust/pair-register.js'

const V = JSON.parse(readFileSync(new URL('../../vectors/continuity-mapping-2.json', import.meta.url), 'utf8'))
const VIS = JSON.parse(readFileSync(new URL('../../vectors/visibility.json', import.meta.url), 'utf8'))
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)))
const other = (side) => (side === 'A' ? 'C' : 'A')

/** The receiver's view of the tuples a case names (see the vector's description). */
function inputOf (c, held = c.input.held) {
  const me = c.receiver, them = other(me)
  const view = (id) => ({ own: V.tuples[id][me].anchor, counterpart: V.tuples[id][them].anchor, shared: hex(V.tuples[id].shared) })
  const fx = c.input.fixture ?? {}
  const tuples = {}
  const ids = new Set([c.input.arrival, ...c.input.list, ...c.input.mutual, ...c.input.takenOver, ...(c.input.tuplesAlso ?? [])])
  for (const id of ids) if (V.tuples[id]) tuples[id] = view(id)
  for (const a of fx.alias ?? []) {
    const src = view(a.of)
    const fresh = view('rho')
    tuples[a.id] = a.keep === 'own' ? { ...fresh, own: src.own } : { ...fresh, counterpart: src.counterpart }
  }
  for (const id of fx.keysGone ?? []) tuples[id] = { ...tuples[id], shared: null }
  for (const id of fx.zero ?? []) tuples[id] = { ...tuples[id], shared: new Uint8Array(32) }
  return { arrival: c.input.arrival, tuples, list: [...c.input.list], mutual: [...c.input.mutual], takenOver: [...c.input.takenOver], held: structuredClone(held) }
}

const single = V.cases.filter((c) => !c.sequence)

test('continuity-mapping@2: every case of the vector ends as it states, every refusal the one value (6945)', async () => {
  assert.ok(single.length >= 50)
  for (const c of single) {
    const r = await checkMapping({ ...inputOf(c), artifact: c.artifact })
    if (!c.expect.ok) {
      assert.equal(r, REFUSED, c.name)
      continue
    }
    assert.equal(r.ok, true, c.name)
    assert.equal(r.other, c.expect.other, c.name)
    assert.equal(r.arrival, c.input.arrival, c.name)
    assert.equal(r.named, c.expect.named, c.name)
    assert.equal(r.kind, c.expect.kind, c.name)
    assert.deepEqual(r.pair, pairKey(c.expect.other, c.input.arrival), c.name)
    assert.equal(r.body, jcs(c.artifact.body), c.name)
  }
})

test('continuity-mapping@2: each refusal case passes once its one defect is undone, so it reached the step it names', async () => {
  // the refusals of steps 4 to 6 that only the fixture causes: the same artifact without it passes
  const byFixture = single.filter((c) => !c.expect.ok && (c.input.fixture || c.input.held.length > 0))
  assert.ok(byFixture.length >= 6)
  for (const c of byFixture) {
    const plain = { ...c, input: { ...c.input, fixture: undefined, held: [], list: c.input.list.filter((x) => x !== 'P1x'), mutual: c.input.mutual.filter((x) => x !== 'P1x') } }
    const r = await checkMapping({ ...inputOf(plain), artifact: c.artifact })
    assert.equal(r.ok, true, c.name)
  }
  // a refusal at step 4 by membership: the same artifact passes with the named tuple listed or taken up
  for (const c of single.filter((x) => !x.expect.ok && x.expect.step === 4 && x.artifact.body.prior && !x.input.fixture)) {
    const named = Object.keys(V.tuples).find((id) => V.tuples[id][other(c.receiver)].anchor === c.artifact.body.prior)
    if (named === c.input.arrival) continue
    const r = await checkMapping({ ...inputOf({ ...c, input: { ...c.input, takenOver: [named] } }), artifact: c.artifact })
    assert.equal(r.ok, true, c.name)
  }
})

test('continuity-mapping@2: issueMapping and hitEntry reproduce every issued case byte for byte; the MAC keys stay with their tuples in both rank orders', async () => {
  const issued = single.filter((c) => c.issued)
  assert.ok(issued.length >= 10)
  for (const c of issued) {
    const { sender, arrival, named, form } = c.issued
    const sh = (id) => hex(V.tuples[id].shared)
    let body = c.artifact.body
    if (form === 'entry') {
      // the sender holds the receiver's kept probe on the arrival tuple: its own anchors as the receiver blinded them
      const receiver = other(sender)
      const blinded = [c.artifact.body.entry, 'u' + Buffer.alloc(32, 1).toString('base64url')]
      const e = await hitEntry(sh(arrival), { own: V.tuples[arrival][sender].anchor, counterpart: V.tuples[arrival][receiver].anchor }, V.tuples[named][receiver].anchor, blinded)
      assert.equal(e, c.artifact.body.entry, c.name)
      assert.equal(await hitEntry(sh(arrival), { own: V.tuples[arrival][sender].anchor, counterpart: V.tuples[arrival][receiver].anchor }, V.tuples[named][receiver].anchor, blinded.slice(1)), null, 'no entry the kept probe does not carry')
      body = { ...body, entry: e }
    }
    const m = await issueMapping(body, sh(named), sh(arrival))
    assert.equal(jcs(m), jcs(c.artifact), c.name)
    assert.equal(jcs(m.body), c.issued.jcs)
  }
  const ranks = new Set(issued.filter((c) => c.note).map((c) => c.note.slice(0, 40)))
  assert.ok(ranks.size >= 4, 'both rank orders of E-1 and E-2 are in the vector')
})

test('continuity-mapping@2: two pairs on one carrier and entry against prior in one scope, in both arrival orders (6280, E-5)', async () => {
  for (const c of V.cases.filter((x) => x.sequence)) {
    for (const order of c.orders) {
      let held = []
      const results = []
      for (const art of order) {
        const r = await checkMapping({ ...inputOf(c, held), artifact: art })
        results.push(r)
        if (r.ok) held = [...held.filter((h) => jcs(h.pair) !== jcs(r.pair)), { pair: r.pair, revision: r.revision, body: r.body }]
      }
      if (c.expect === 'first-new-second-refused') {
        assert.equal(results[0].ok && results[0].kind, 'new', c.name)
        assert.equal(results[1], REFUSED, c.name)
      } else {
        const got = results.map((r) => r.other).sort()
        assert.deepEqual(got, c.expect.map((e) => e.other).sort(), c.name)
        assert.ok(results.every((r) => r.ok && r.kind === 'new'), c.name)
      }
    }
  }
})

test('continuity-mapping@2: broken input of any shape ends in the refusal, never a throw (Bauregel 11)', async () => {
  const good = single.find((c) => c.expect.ok && c.artifact.body.entry)
  const input = inputOf(good)
  const broken = [
    undefined, null, 7, 'x', [], {},
    { ...input, artifact: undefined }, { ...input, artifact: null }, { ...input, artifact: [] },
    { ...input, artifact: { body: null, proof: null } },
    { ...input, artifact: { ...good.artifact, body: { ...good.artifact.body, revision: 1 } } },
    { ...input, artifact: good.artifact, tuples: null },
    { ...input, artifact: good.artifact, tuples: { [input.arrival]: null } },
    { ...input, artifact: good.artifact, tuples: { ...input.tuples, [input.arrival]: { ...input.tuples[input.arrival], shared: [1, 2, 3] } } },
    { ...input, artifact: good.artifact, tuples: { ...input.tuples, [input.arrival]: { ...input.tuples[input.arrival], shared: new Uint8Array(31).fill(1) } } },
    { ...input, artifact: good.artifact, list: null },
    { ...input, artifact: good.artifact, list: [1] },
    { ...input, artifact: good.artifact, mutual: 'P1' },
    { ...input, artifact: good.artifact, held: null },
    { ...input, artifact: good.artifact, held: [null] },
    { ...input, artifact: good.artifact, held: [{ pair: ['a'], revision: '1', body: '' }] },
    { ...input, artifact: good.artifact, held: [{ pair: ['a', 'b'], revision: '0', body: '' }] },
    { ...input, artifact: good.artifact, held: [{ pair: ['a', 'b'], revision: 1, body: '' }] },
    { ...input, artifact: good.artifact, arrival: 5 },
    { ...input, artifact: good.artifact, arrival: 'nowhere' },
    { ...input, artifact: good.artifact, tuples: { ...input.tuples, P1: { own: 1, counterpart: 'x', shared: null } } },
    Object.defineProperty({ ...input }, 'artifact', { get () { throw new Error('getter') } }),
  ]
  for (const [i, b] of broken.entries()) assert.equal(await checkMapping(b), REFUSED, `broken input ${i}`)
  assert.equal((await checkMapping({ ...input, artifact: good.artifact })).ok, true, 'the unbroken input passes')
})

test('continuity-mapping@2: the input is copied before the first await (Bauregel 6)', async () => {
  const good = single.find((c) => c.expect.ok && c.artifact.body.entry)
  const input = { ...inputOf(good), artifact: structuredClone(good.artifact) }
  const p = checkMapping(input)
  // change everything the caller handed over while the check awaits
  input.artifact.body.to = input.artifact.body.next
  input.tuples[input.arrival].shared.fill(0)
  input.list.length = 0
  const r = await p
  assert.equal(r.ok, true)
  assert.equal(r.body, jcs(good.artifact.body))
})

test('continuity-mapping@2: what step 1 checks is what is kept: every field of the input is read once (Bauregel 5, 6)', async () => {
  const good = single.find((c) => c.expect.ok && c.artifact.body.entry)
  const base = inputOf(good)
  const forged = { ...good.artifact, body: { ...good.artifact.body, to: good.artifact.body.next } }
  /** a getter that answers `first` once and `later` after that */
  const flip = (first, later) => { let n = 0; return { get () { return n++ === 0 ? first : later } } }
  const a = Object.defineProperty({ ...base }, 'artifact', { ...flip(good.artifact, forged), enumerable: true })
  const r = await checkMapping(a)
  assert.equal(r.ok, true)
  assert.equal(r.body, jcs(good.artifact.body), 'the body checked is the body kept')
  const t = { ...base.tuples }
  t[base.arrival] = Object.defineProperty({ ...base.tuples[base.arrival] }, 'own', { ...flip(42, base.tuples[base.arrival].own), enumerable: true })
  assert.equal(await checkMapping({ ...base, artifact: good.artifact, tuples: t }), REFUSED, 'a field that failed its check is not read again')
})

/** C's mapping on τ over P1 by entry under `revision`, issued with the vector's secrets */
async function e2At (revision) {
  const c = single.find((x) => x.name.startsWith('E-2 set 1: C\'s mapping'))
  const m = await issueMapping({ ...c.artifact.body, revision }, hex(V.tuples.P1.shared), hex(V.tuples.tau.shared))
  return { c, m }
}

test('continuity-mapping@2: two different standings for one pair refuse the mapping, in either order and orientation; the same standing twice does not (6280)', async () => {
  const { c, m } = await e2At('5')
  const s8 = { revision: '8', body: jcs((await e2At('8')).m.body) }
  const s3 = { revision: '3', body: jcs((await e2At('3')).m.body) }
  const pairs = [['P1', 'tau'], ['tau', 'P1']]
  for (const [p, q] of [[pairs[0], pairs[0]], [pairs[0], pairs[1]], [pairs[1], pairs[0]], [pairs[1], pairs[1]]]) {
    for (const held of [[{ pair: p, ...s8 }, { pair: q, ...s3 }], [{ pair: p, ...s3 }, { pair: q, ...s8 }]]) {
      assert.equal(await checkMapping({ ...inputOf(c, held), artifact: m }), REFUSED, `revision 5 against 8 and 3, ${JSON.stringify(held.map((h) => [h.pair, h.revision]))}`)
    }
    assert.equal(await checkMapping({ ...inputOf(c, [{ pair: p, ...s8 }, { pair: q, ...s8 }]), artifact: m }), REFUSED, 'revision 5 below 8, held twice')
    const r = await checkMapping({ ...inputOf(c, [{ pair: p, ...s3 }, { pair: q, ...s3 }]), artifact: m })
    assert.equal(r.ok && r.kind, 'new', 'revision 5 above 3, held twice')
  }
  // the same revision with another body for one pair contradicts as well
  const s3b = { revision: '3', body: s8.body }
  assert.equal(await checkMapping({ ...inputOf(c, [{ pair: pairs[0], ...s3 }, { pair: pairs[1], ...s3b }]), artifact: m }), REFUSED)
  // standings of other pairs never contradict this one
  const r = await checkMapping({ ...inputOf(c, [{ pair: pairs[0], ...s3 }, { pair: ['P0', 'tau'], ...s8 }]), artifact: m })
  assert.equal(r.ok && r.kind, 'new')
})

test('continuity-mapping@2: hitEntry reads the kept probe before it awaits (Bauregel 6)', async () => {
  const c = single.find((x) => x.issued && x.issued.form === 'entry')
  const { sender, arrival, named } = c.issued
  const receiver = other(sender)
  const blinded = [c.artifact.body.entry]
  const p = hitEntry(hex(V.tuples[arrival].shared), { own: V.tuples[arrival][sender].anchor, counterpart: V.tuples[arrival][receiver].anchor }, V.tuples[named][receiver].anchor, blinded)
  blinded.length = 0
  assert.equal(await p, c.artifact.body.entry)
  const late = []
  const q = hitEntry(hex(V.tuples[arrival].shared), { own: V.tuples[arrival][sender].anchor, counterpart: V.tuples[arrival][receiver].anchor }, V.tuples[named][receiver].anchor, late)
  late.push(c.artifact.body.entry)
  assert.equal(await q, null, 'an entry added while it awaits is not read')
})

test('continuity-mapping@2: the issuer takes only the secrets the receiver verifies under: 32 bytes, not all zero (6970)', async () => {
  const { m } = await e2At('1')
  const good = hex(V.tuples.tau.shared)
  for (const bad of [new Uint8Array(31).fill(1), new Uint8Array(33).fill(1), new Uint8Array(32), [...good]]) {
    await assert.rejects(issueMapping(m.body, bad, good), RangeError)
    await assert.rejects(issueMapping(m.body, good, bad), RangeError)
  }
})

test('continuity-mapping@2: each candidate list is read once; what is checked is what is used (list, mutual, takenOver; #288)', async () => {
  const cases = [
    ['list', single.find((c) => c.name.startsWith('E-1(c) set 1: C\'s mapping'))],
    ['mutual', single.find((c) => c.name.startsWith('E-1(c) set 1: A\'s answer'))],
    ['takenOver', single.find((c) => c.name.startsWith('R6: an answer naming'))],
  ]
  for (const [field, c] of cases) {
    assert.ok(c && c.expect.ok, field)
    const input = inputOf(c)
    const id = input[field][0]
    let reads = 0
    // a list whose element answers the named tuple once and another id after that
    const flipping = Object.defineProperty([...input[field]], 0, { get () { return reads++ === 0 ? id : 'nowhere' }, enumerable: true })
    const r = await checkMapping({ ...input, [field]: flipping, artifact: c.artifact })
    assert.equal(r.ok, true, `${field}: the id checked is the id used`)
    assert.equal(r.other, c.expect.other, field)
    assert.equal(reads, 1, `${field}: read once`)
  }
})

test('continuity-mapping@2: the versions stay apart, and a holder takes /0.2 only where its state carries the recognition register (while its start is pending the type is unknown); /0.1 it takes on no state', async () => {
  const at2 = single.find((c) => c.expect.ok).artifact
  assert.equal(mapping2FormOk(at2), true)
  assert.equal(continuityMappingOk(at2), false, 'an @2 mapping fails the @1 check')
  assert.equal(continuityMappingOk(VIS.artifacts.continuityMapping), true)
  assert.equal(mapping2FormOk(VIS.artifacts.continuityMapping), false, 'an @1 mapping fails the @2 check')
  const tasks = Object.keys(continuityParts(64n, 64).tasks)
  assert.ok(tasks.some((t) => t.endsWith('/continuity-mapping/0.1')))
  const parts = continuityParts(64n, 64).tasks
  const v1 = parts[tasks.find((t) => t.endsWith('/continuity-mapping/0.1'))], v2 = parts[tasks.find((t) => t.endsWith('/continuity-mapping/0.2'))]
  const fresh = emptyState(CODEC), pending = { ...fresh, recognition: { phase: 'pending' } }, keeps = withRecognition(pending, { register: noRegister(), anchors: {} })
  assert.deepEqual([v1.applies(pending), v2.applies(pending)], [false, false], 'a state whose start is pending')
  assert.deepEqual([v1.applies(keeps), v2.applies(keeps)], [false, true], 'a state with the register')
  assert.deepEqual([v1.applies(fresh), v2.applies(fresh)], [false, true], 'a fresh state keeps the register')
})
