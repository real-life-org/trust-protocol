// login/state: the rules of `HolderState.logins`. `relate` and `refusal`
// (a verified service log against the head held), `goesOn` (a new state
// after an old one), `violations` (one state), and the two changes `admit`
// and `advance`, in examples and in generated orders of events over a
// service whose log grows, forks and is deactivated.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relate, refusal, goesOn, violations, serviceViolations, MAX_VERSIONS, admit, advance } from '../dist/login/state.js'

const SCID = 'QmfGEUAcMpzo25kF2Rhn8L5FAXysfGnkzjwdKoNPi615XQ'
const OTHER = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'
const DID = `did:webvh:${SCID}:example.com`
const ids = (n, branch = 'a', from = 1) => Array.from({ length: n }, (_, i) => `${i + 1}-${i + 1 >= from ? branch : 'a'}`)
const seen = (n, o = {}) => ({ did: o.did ?? DID, scid: o.scid ?? SCID, versionIds: o.ids ?? ids(n), deactivated: o.deactivated ?? false })
const identity = (n = 1, index = 0, tag = 'me') => ({ log: Array.from({ length: n }, (_, i) => ({ versionId: `${i + 1}-${tag}`, versionTime: '2026-01-01T00:00:00Z', parameters: {}, state: { id: tag }, proof: [{}] })), index })
const EMPTY = { services: {} }
const deepFreeze = (x) => { if (x !== null && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.values(x).forEach(deepFreeze) } return x }
const held = (n, o = {}) => {
  const r = admit(EMPTY, seen(n, o), identity())
  assert.equal(r.ok, true)
  return deepFreeze(r.logins)
}

test('relate: the log held, a continuation, a shorter log, another branch', () => {
  const h = { versions: 3, head: '3-a' }
  assert.equal(relate(h, ids(3)), 'same')
  assert.equal(relate(h, ids(5)), 'extends')
  assert.equal(relate(h, ids(2)), 'behind')
  assert.equal(relate(h, ids(3, 'b', 3)), 'diverges')
  assert.equal(relate(h, ids(5, 'b', 3)), 'diverges', 'a longer log on another branch at the head held')
  assert.equal(relate(h, ids(5, 'b', 4)), 'extends', 'what follows the head held is not compared')
  assert.equal(relate(h, []), 'behind')
})

test('refusal: an unknown service may be answered unless deactivated; a known one under the head held or its continuation', () => {
  assert.equal(refusal(EMPTY, seen(2)), null)
  assert.equal(refusal(EMPTY, seen(2, { deactivated: true })), 'deactivated')
  const s = held(3)
  assert.equal(refusal(s, seen(3)), null)
  assert.equal(refusal(s, seen(4)), null)
  assert.equal(refusal(s, seen(2)), 'newer')
  assert.equal(refusal(s, seen(3, { ids: ids(3, 'b', 2) })), 'newer')
  assert.equal(refusal(s, seen(4, { deactivated: true })), 'deactivated')
  assert.equal(refusal(s, seen(3, { did: `did:webvh:${SCID}:other.example` })), 'moved')
  assert.equal(refusal(s, seen(3, { scid: OTHER, did: `did:webvh:${OTHER}:example.com` })), null, 'another SCID is another service')
  const gone = advance(s, seen(4, { deactivated: true })).logins
  assert.equal(refusal(gone, seen(4, { deactivated: true })), 'deactivated')
  assert.equal(refusal(gone, { ...seen(4), deactivated: false }), 'deactivated', 'the deactivation held decides, whatever the log now says')
  assert.equal(refusal(gone, seen(3)), 'newer', 'the older, active log is behind the head held')
  for (const key of ['__proto__', 'constructor', 'toString']) assert.equal(refusal(EMPTY, seen(1, { scid: key })), null, `${key} is a key like any other`)
})

test('admit: the first confirmation keeps the head and the identifier; a known or deactivated service is not admitted', () => {
  const id = identity(2, 1)
  const r = admit(EMPTY, seen(3), id)
  assert.equal(r.ok, true)
  assert.equal(r.change, 'admitted')
  assert.deepEqual(r.logins, { services: { [SCID]: { did: DID, versions: 3, head: '3-a', identity: id } } })
  assert.notEqual(r.logins.services[SCID].identity.log, id.log, 'the identifier is copied')
  id.log[0].versionId = 'changed'
  assert.equal(r.logins.services[SCID].identity.log[0].versionId, '1-me')
  assert.deepEqual(EMPTY, { services: {} }, 'the state given is not changed')
  assert.deepEqual(admit(r.logins, seen(3), identity(1, 0, 'second')), { ok: false, why: 'known' })
  assert.deepEqual(admit(r.logins, seen(5), identity(1, 0, 'second')), { ok: false, why: 'known' })
  assert.deepEqual(admit(EMPTY, seen(3, { deactivated: true }), identity()), { ok: false, why: 'deactivated' })
  const two = admit(deepFreeze(r.logins), seen(1, { scid: OTHER, did: `did:webvh:${OTHER}:example.com` }), identity())
  assert.deepEqual(Object.keys(two.logins.services).sort(), [SCID, OTHER].sort())
  assert.equal(two.logins.services[SCID], r.logins.services[SCID])
  const proto = admit(EMPTY, seen(1, { scid: '__proto__', did: 'did:webvh:__proto__:example.com' }), identity())
  assert.deepEqual(Object.keys(proto.logins.services), ['__proto__'])
  assert.equal(Object.getPrototypeOf(proto.logins.services), Object.prototype)
})

test('admit: an identifier that breaks the rules of the slice is a defect of the caller and throws; nothing is returned', () => {
  assert.throws(() => admit(EMPTY, seen(1), { log: [], index: 0 }), /the identifier has no log/)
  assert.throws(() => admit(EMPTY, seen(1), identity(1, 1)), /key counter/)
  assert.throws(() => admit(EMPTY, seen(1), { log: [{ ...identity().log[0], versionId: '2-x' }], index: 0 }), /not numbered 1/)
  assert.throws(() => admit(EMPTY, seen(1), { log: [{ versionId: '1-x' }], index: 0 }), /lacks a member of a log entry/)
  assert.throws(() => admit(EMPTY, seen(1, { did: `did:webvh:${OTHER}:example.com` }), identity()), /does not name this SCID/)
})

test('advance: nothing is kept for an unknown service; a known one moves forward only, and a deactivation stays', () => {
  assert.deepEqual(advance(EMPTY, seen(3)), { ok: false, why: 'unknown' })
  assert.deepEqual(advance(EMPTY, seen(3, { deactivated: true })), { ok: false, why: 'unknown' })
  const s = held(3)
  const same = advance(s, seen(3))
  assert.deepEqual([same.ok, same.change], [true, 'none'])
  assert.equal(same.logins, s, 'nothing changed: the same state')
  const on = advance(s, seen(5))
  assert.deepEqual([on.ok, on.change], [true, 'advanced'])
  assert.deepEqual({ ...on.logins.services[SCID], identity: null }, { did: DID, versions: 5, head: '5-a', identity: null })
  assert.equal(on.logins.services[SCID].identity, s.services[SCID].identity, 'the identifier is the one held')
  assert.deepEqual(advance(on.logins, seen(3)), { ok: false, why: 'newer' })
  assert.deepEqual(advance(on.logins, seen(6, { ids: ids(6, 'b', 5) })), { ok: false, why: 'newer' })
  assert.deepEqual(advance(s, seen(4, { did: `did:webvh:${SCID}:other.example` })), { ok: false, why: 'moved' })
  const off = advance(deepFreeze(on.logins), seen(6, { deactivated: true }))
  assert.deepEqual([off.ok, off.change], [true, 'deactivated'])
  assert.deepEqual({ ...off.logins.services[SCID], identity: null }, { did: DID, versions: 6, head: '6-a', deactivated: true, identity: null })
  const after = advance(deepFreeze(off.logins), seen(7))
  assert.deepEqual([after.ok, after.change], [true, 'none'], 'a log beyond a deactivation held changes nothing')
  assert.equal(after.logins, off.logins)
  assert.deepEqual(advance(off.logins, seen(5)), { ok: false, why: 'newer' })
  const here = advance(s, seen(3, { deactivated: true }))
  assert.deepEqual([here.change, here.logins.services[SCID].deactivated, here.logins.services[SCID].head], ['deactivated', true, '3-a'])
})

test('goesOn: each way a state held would go back is named', () => {
  const b = admit(held(3), seen(2, { scid: OTHER, did: `did:webvh:${OTHER}:example.com` }), identity(2, 1)).logins
  const edit = (f) => { const a = structuredClone(b); f(a.services[SCID], a); return goesOn(b, a) }
  assert.deepEqual(goesOn(b, b), [])
  assert.deepEqual(goesOn(b, structuredClone(b)), [])
  assert.deepEqual(goesOn(EMPTY, b), [], 'a new service is no step back')
  assert.match(edit((_, a) => { delete a.services[SCID] })[0], /a service held is gone/)
  assert.match(goesOn(b, EMPTY).join('|'), /gone.*gone/)
  assert.match(edit((s) => { s.did = `did:webvh:${SCID}:other.example` })[0], /the DID changed/)
  assert.match(edit((s) => { s.versions = 2; s.head = '2-a' })[0], /the head went back/)
  assert.match(edit((s) => { s.head = '3-b' })[0], /the head went back/)
  assert.deepEqual(edit((s) => { s.versions = 4; s.head = '4-b' }), [], 'more entries: whether they continue the head only the log shows (advance)')
  assert.deepEqual(edit((s) => { s.deactivated = true }), [])
  const off = advance(b, seen(3, { deactivated: true })).logins
  assert.match(goesOn(off, b)[0], /a deactivation was taken back/)
  assert.match(edit((s) => { s.identity = identity(1, 0, 'second') })[0], /entry 1 of the identifier's log changed/)
  assert.match(edit((s) => { s.identity.log = [] })[0], /the identifier's log got shorter/)
  assert.deepEqual(edit((s) => { s.identity.log.push({ ...s.identity.log[0], versionId: '2-me' }); s.identity.index = 1 }), [])
  assert.match(edit((_, a) => { a.services[OTHER].identity.index = 0 })[0], /the key counter fell/)
  assert.match(edit((_, a) => { a.services[OTHER].identity.log[1].state = { id: 'x' } })[0], /entry 2 of the identifier's log changed/)
  assert.deepEqual(edit((_, a) => { const { versionId, ...rest } = a.services[OTHER].identity.log[1]; a.services[OTHER].identity.log[1] = { ...rest, versionId } }), [], 'the order of members is no change')
})

test('violations: what holds of one state beyond its shape', () => {
  const s = held(3)
  const edit = (f) => { const a = structuredClone(s); f(a.services[SCID], a); return violations(a) }
  assert.deepEqual(violations(s), [])
  assert.deepEqual(violations(EMPTY), [])
  assert.match(edit((x) => { x.did = `did:webvh:${OTHER}:example.com` })[0], /does not name this SCID/)
  assert.match(edit((x) => { x.did = `did:webvh:${SCID}` })[0], /does not name this SCID/)
  assert.match(edit((x) => { x.head = '2-a' })[0], /not the versionId of entry 3/)
  assert.match(edit((x) => { x.head = '3-' })[0], /not the versionId of entry 3/)
  assert.match(edit((x) => { x.versions = 0; x.head = '0-a' })[0], /not the versionId of entry 0/)
  assert.match(edit((x) => { x.deactivated = false })[0], /deactivated is not true/)
  assert.match(edit((x) => { x.identity.log = [] })[0], /no log/)
  assert.match(edit((x) => { x.identity.log.push({ ...x.identity.log[0], versionId: '3-me' }) })[0], /entry 2 .* not numbered 2/)
  assert.match(edit((x) => { x.identity.log[0] = 'text' })[0], /entry 1 .* not numbered 1/)
  assert.match(edit((x) => { x.identity.index = 1 })[0], /key counter/)
  assert.match(edit((x) => { x.identity.index = -1 })[0], /key counter/)
  // an entry has the members of a did-log entry, by kind
  for (const [why, f] of [
    ['no state', (e) => { delete e.state }], ['no proof', (e) => { delete e.proof }], ['an empty proof', (e) => { e.proof = [] }], ['a proof that is no object', (e) => { e.proof = ['x'] }],
    ['parameters an array', (e) => { e.parameters = [] }], ['no versionTime', (e) => { delete e.versionTime }], ['state null', (e) => { e.state = null }],
  ]) assert.match(edit((x) => { f(x.identity.log[0]) })[0], /entry 1 of the identifier's log lacks a member of a log entry/, why)
  assert.match(edit((x) => { x.identity.log[0].versionId = 1 })[0], /not numbered 1/, 'a versionId that is a number')
  // a number of entries no log can have
  assert.deepEqual(edit((x) => { x.versions = MAX_VERSIONS; x.head = `${MAX_VERSIONS}-a` }), [])
  assert.match(edit((x) => { x.versions = MAX_VERSIONS + 1; x.head = `${MAX_VERSIONS + 1}-a` })[0], /not the versionId of entry 4294967296/)
  assert.deepEqual(serviceViolations(SCID, s.services[SCID]), [])
  assert.deepEqual(serviceViolations(OTHER, s.services[SCID]), ['the DID does not name this SCID'], 'the same service under another key')
})

// ── orders of events ───────────────────────────────────────────────────
// One service whose log has a main branch of 6 entries and a fork from entry
// 3 on; either may be shown at any length, with a deactivated head or not,
// under the DID or under another host; a second service beside it. Events
// are drawn in many orders; after every one the properties hold.

const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
const D2 = `did:webvh:${OTHER}:example.com`

test('orders: whatever is shown in whatever order, nothing held goes back, nothing is kept unasked, an identifier is never replaced', () => {
  const kinds = {}
  for (let run = 0; run < 3000; run++) {
    const r = rng(run + 1)
    const pick = (n) => Math.floor(r() * n)
    let state = deepFreeze({ services: {} })
    // the model: per SCID, the longest position held on which branch, deactivated or not, and the identifier's tag
    const model = new Map()
    for (let step = 0; step < 12; step++) {
      const scid = pick(4) === 0 ? OTHER : SCID
      const len = 1 + pick(6)
      const fork = pick(4) === 0
      const s = deepFreeze({
        did: scid === SCID ? (pick(12) === 0 ? `did:webvh:${SCID}:other.example` : DID) : D2,
        scid,
        versionIds: fork ? ids(len, 'b', 3) : ids(len),
        deactivated: pick(5) === 0,
      })
      const tag = `id${run}-${step}`
      const before = state
      const m = model.get(scid)
      let res
      if (pick(3) === 0) {
        res = admit(state, s, deepFreeze(identity(1, 0, tag)))
        if (res.ok) {
          assert.equal(m, undefined, 'admitted only when not held')
          assert.equal(s.deactivated, false, 'never admitted under a deactivated head')
          model.set(scid, { tag })
        } else {
          assert.equal(res.why, m !== undefined ? 'known' : 'deactivated')
        }
      } else {
        res = advance(state, s)
        if (m === undefined) assert.deepEqual(res, { ok: false, why: 'unknown' })
      }
      kinds[res.ok ? res.change : res.why] = (kinds[res.ok ? res.change : res.why] ?? 0) + 1
      if (res.ok) state = deepFreeze(res.logins)
      // nothing is kept for a service the person did not confirm
      assert.deepEqual(Object.keys(state.services).sort(), [...model.keys()].sort())
      // the two rules hold of every result
      assert.deepEqual(goesOn(before, state), [])
      assert.deepEqual(violations(state), [])
      for (const [k, was] of Object.entries(before.services)) {
        const now = state.services[k]
        // no head goes back: the position never falls, and the entry at the old position is the one held
        assert.ok(now.versions >= was.versions)
        if (now !== was) {
          assert.equal(res.ok, true)
          assert.equal(k, s.scid, 'only the service shown changes')
          assert.equal(s.versionIds[was.versions - 1], was.head, 'the log taken carries the head held at its position')
          assert.equal(now.head, s.versionIds[s.versionIds.length - 1])
          assert.equal(now.did, s.did)
          assert.notEqual(was.deactivated, true, 'a service held as deactivated does not change')
        }
        assert.equal(now.did, was.did)
        if (was.deactivated) assert.equal(now.deactivated, true)
        // the identifier is the one written at the confirmation
        assert.equal(now.identity.log[0].versionId, `1-${model.get(k).tag}`)
        assert.equal(now.identity, was.identity)
      }
      // what may be answered: never under a head behind or beside the one held, never for a deactivated service
      const h = state.services[s.scid]
      if (refusal(state, s) === null && h !== undefined) {
        assert.notEqual(h.deactivated, true)
        assert.equal(s.deactivated, false)
        assert.equal(s.versionIds[h.versions - 1], h.head)
      }
    }
  }
  for (const k of ['admitted', 'advanced', 'deactivated', 'none', 'unknown', 'known', 'newer', 'moved']) assert.ok(kinds[k] > 0, `the orders reach ${k}`)
})
