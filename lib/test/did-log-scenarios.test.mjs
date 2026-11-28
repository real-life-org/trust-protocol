// did-log: the measured table of the port-experimente test bench
// (src/lab/kennung-log/scenarios.ts and scenarios.expected.json), without the
// service's verifier, which is not part of the library. Keys come from fixed
// labels and times are fixed, so every log is the same on every run (Ed25519
// is deterministic): a change of a rule or of the format shows as a diff
// against test/did-log-scenarios.expected.json.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { anchorOfEd, diSignWith } from '../dist/crypto.js'
import { deactivate, didDocument, keyHash, multikey, toJsonl, verify, vh, scidVh, webvh } from '../dist/did-log.js'
import { append, createUnchecked } from '../dist/did-log/log.js'
import { keyOf, signerOf, at, NOW, genesis, change } from './did-log-fixture.mjs'

const EXPECTED = JSON.parse(readFileSync(new URL('./did-log-scenarios.expected.json', import.meta.url), 'utf8'))
const te = new TextEncoder()

// ── tampering ───────────────────────────────────────────────────────────

const TAMPERS = [
  ['versionId: another version number', (e) => { e.versionId = e.versionId.replace(/^\d+/, (n) => String(Number(n) + 1)) }],
  ['versionId: another entry hash', (e) => { e.versionId = e.versionId.slice(0, -1) + (e.versionId.endsWith('a') ? 'b' : 'a') }],
  ['versionTime: one second later', (e) => { e.versionTime = new Date(Date.parse(e.versionTime) + 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') }],
  ['versionTime: with fractional seconds', (e) => { e.versionTime = e.versionTime.replace('Z', '.000Z') }],
  ['parameters.method: another method', (e) => { e.parameters.method = 'did:webvh:0.5' }],
  ['parameters.scid: another value', (e) => { e.parameters.scid = 'QmQADVkZYexfLuZ6yiQt1tQjxU6nJgFuC4nDncYd4g4uxy' }],
  ['parameters.updateKeys: another key', (e) => { e.parameters.updateKeys = ['z6MkqgiHDj17BY9qa7KiFioFTPLWheArRS8JKPGMeApvEqPk'] }],
  ['parameters.nextKeyHashes: another hash', (e) => { e.parameters.nextKeyHashes = ['QmQADVkZYexfLuZ6yiQt1tQjxU6nJgFuC4nDncYd4g4uxy'] }],
  ['parameters: portable true added', (e) => { e.parameters.portable = true }],
  ['parameters: an unknown parameter added', (e) => { e.parameters.extra = 1 }],
  ['state.id: another DID', (e) => { e.state.id = e.state.id.slice(0, -1) + (e.state.id.endsWith('a') ? 'b' : 'a') }],
  ['state: another authentication key', (e) => { e.state.verificationMethod[0].publicKeyMultibase = 'z6MkqgiHDj17BY9qa7KiFioFTPLWheArRS8JKPGMeApvEqPk' }],
  ['proof.proofValue: one character changed', (e) => { const v = e.proof[0].proofValue; e.proof[0].proofValue = v.slice(0, 5) + (v[5] === 'a' ? 'b' : 'a') + v.slice(6) }],
  ['proof.verificationMethod: another key', (e) => { e.proof[0].verificationMethod = 'did:key:z6MkqgiHDj17BY9qa7KiFioFTPLWheArRS8JKPGMeApvEqPk#z6MkqgiHDj17BY9qa7KiFioFTPLWheArRS8JKPGMeApvEqPk' }],
  ['proof.cryptosuite: ecdsa-jcs-2019', (e) => { e.proof[0].cryptosuite = 'ecdsa-jcs-2019' }],
  ['proof.proofPurpose: authentication', (e) => { e.proof[0].proofPurpose = 'authentication' }],
  ['proof.created: another time', (e) => { e.proof[0].created = '2026-10-01T00:00:00Z' }],
  ['proof: the proof twice', (e) => { e.proof = [e.proof[0], e.proof[0]] }],
  ['proof: an object, not a list', (e) => { e.proof = e.proof[0] }],
  ['entry: an extra property', (e) => { e.extra = 1 }],
]

/** A three-entry log (genesis, a key change, a second key change) under a profile, for tampering. */
async function threeEntries (profile) {
  const o1 = await genesis(profile)
  const o2 = await change(o1, 'owner', 1, 1)
  return (await change(o2, 'owner', 2, 2)).log
}

/** Each tampering, applied once to the first and once to the second entry. */
async function tampered (profile) {
  const base = await threeEntries(profile)
  const out = []
  for (const [field, f] of TAMPERS) for (const i of [0, 1]) {
    const log = structuredClone(base)
    f(log[i])
    out.push({ field, entry: i + 1, log })
  }
  const gap = structuredClone(base); gap.splice(1, 1)
  out.push({ field: 'log: the second of three entries removed', entry: 2, log: gap })
  const swap = structuredClone(base); [swap[1], swap[2]] = [swap[2], swap[1]]
  out.push({ field: 'log: second and third entry swapped', entry: 2, log: swap })
  return out
}

/** Re-sign an entry with `key`, as someone who holds an authorized key would after changing it. */
async function resign (e, key) {
  const { proof: _p, ...body } = e
  const s = signerOf(key)
  const { proof, ...rest } = await diSignWith(anchorOfEd(key.pubRaw), s.sign, body, e.proof[0]?.created ?? e.versionTime)
  return { ...rest, proof: [proof] }
}

async function tamperTable () {
  const reasons = {}
  let rejected = 0, reSigned = 0, reSignedRejected = 0
  const signers = await Promise.all([keyOf('owner update 0'), keyOf('owner update 1')])
  const cases = await tampered(vh)
  const why = (r) => r.ok ? 'accepted' : `entry ${r.at + 1}: ${r.reason}`
  for (const c of cases) {
    const r = await verify(c.log, { profile: vh, now: NOW })
    if (!r.ok) rejected++
    let again = 'not applicable'
    if (!c.field.startsWith('proof') && !c.field.startsWith('log:')) {
      const log = structuredClone(c.log)
      log[c.entry - 1] = await resign(log[c.entry - 1], signers[c.entry - 1])
      const r2 = await verify(log, { profile: vh, now: NOW })
      reSigned++
      if (!r2.ok) reSignedRejected++
      again = why(r2)
    }
    reasons[`${c.field} (entry ${c.entry})`] = { 'as changed': why(r), 're-signed by the key that signed the entry': again }
  }
  return { cases: cases.length, rejected, reSigned, reSignedRejected, reasons }
}

/** Entries written and signed by an authorized key that break one rule of
 *  the method: the hash chain holds, the rule decides. */
async function rules () {
  const o1 = await genesis(vh)
  const did = o1.log[0].state.id
  const [n2, u0] = await Promise.all([keyOf('owner update 2'), keyOf('owner update 0')])
  const committed = { updateKeys: [multikey(o1.next.pubRaw)], nextKeyHashes: [await keyHash(multikey(n2.pubRaw))] }
  const next = (parameters, time = at(1), state = o1.log[0].state) =>
    append(o1.log, { parameters, state, signer: signerOf(o1.next), time, created: at(1) })
  const cases = {
    'versionTime equal to the previous entry\'s': next(committed, at(0)),
    'versionTime before the previous entry\'s': next(committed, at(-1)),
    'versionTime with fractional seconds': next(committed, at(1).replace('Z', '.500Z')),
    'versionTime without a zone': next(committed, at(1).replace('Z', '')),
    'versionTime in a non-UTC zone': next(committed, at(1).replace('Z', '+01:00')),
    'versionTime six minutes after the verifier\'s clock': next(committed, new Date(NOW.getTime() + 360_000).toISOString().replace(/\.\d{3}Z$/, 'Z')),
    'versionTime four minutes after the verifier\'s clock': next(committed, new Date(NOW.getTime() + 240_000).toISOString().replace(/\.\d{3}Z$/, 'Z')),
    'the first entry with fractional seconds': createUnchecked({ profile: vh, updateKey: signerOf(u0), next: [o1.next.pubRaw], authKey: o1.auth.pubRaw, time: at(0).replace('Z', '.500Z') }),
    'nextKeyHashes left out under pre-rotation': next({ updateKeys: committed.updateKeys }),
    'scid in a later entry': next({ ...committed, scid: o1.log[0].parameters.scid }),
    'method repeated in a later entry': next({ ...committed, method: vh.method }),
    'method changed in a later entry': next({ ...committed, method: 'did:vh:1.1' }),
    'portable false under did:vh': next({ ...committed, portable: false }),
    'a witness configured': next({ ...committed, witness: { threshold: 1, witnesses: [{ id: 'did:key:' + multikey(n2.pubRaw) }] } }),
    'a parameter set to null': next({ ...committed, ttl: null }),
    'ttl as a string': next({ ...committed, ttl: '3600' }),
    'state.id another DID': next(committed, at(1), didDocument(did.replace('did:vh:', 'did:vh:x'), o1.auth.pubRaw)),
    'an entry after updateKeys [] that set new nextKeyHashes, pre-rotation off': (async () => {
      const off = await next({ updateKeys: committed.updateKeys, nextKeyHashes: [] })
      const empty = await append(off, { parameters: { updateKeys: [], nextKeyHashes: committed.nextKeyHashes }, state: o1.log[0].state, signer: signerOf(o1.next), time: at(2) })
      return append(empty, { parameters: { updateKeys: [multikey(n2.pubRaw)], nextKeyHashes: [] }, state: o1.log[0].state, signer: signerOf(n2), time: at(3) })
    })(),
    'method did:vh:99.0 in a later entry': next({ ...committed, method: 'did:vh:99.0' }),
    'method did:vh:0.9 in a later entry': next({ ...committed, method: 'did:vh:0.9' }),
    'a watcher': next({ ...committed, watchers: ['https://watcher.example'] }),
    'an entry after updateKeys [] without pre-rotation': (async () => {
      const off = await next({ updateKeys: committed.updateKeys, nextKeyHashes: [] })
      const empty = await append(off, { parameters: { updateKeys: [] }, state: o1.log[0].state, signer: signerOf(o1.next), time: at(2) })
      return append(empty, { parameters: { updateKeys: [multikey(n2.pubRaw)], nextKeyHashes: [] }, state: o1.log[0].state, signer: signerOf(n2), time: at(3) })
    })(),
    'deactivated true in one entry under pre-rotation, update keys kept': next({ ...committed, deactivated: true }),
  }
  const out = {}
  for (const [name, log] of Object.entries(cases)) {
    const r = await verify(await log, { profile: vh, now: NOW })
    out[name] = r.ok ? `valid (${r.versions.length} entries)` : `${r.kind} at entry ${r.at + 1}: ${r.reason}`
  }
  return out
}

/** The same kind of entries under did:webvh, where its text differs from did:vh's. */
async function webvhRules () {
  const p = webvh('example.com')
  const o1 = await genesis(p)
  const st = o1.log[0].state
  const [n2, u0] = await Promise.all([keyOf('owner update 2'), keyOf('owner update 0')])
  const committed = { updateKeys: [multikey(o1.next.pubRaw)], nextKeyHashes: [await keyHash(multikey(n2.pubRaw))] }
  const next = (parameters, time = at(1)) => append(o1.log, { parameters, state: st, signer: signerOf(o1.next), time, created: at(1) })
  const empty = { ...webvh(''), did: 'did:webvh:{SCID}:' }
  const first = (profile, extra) => createUnchecked({ profile, updateKey: signerOf(u0), next: [o1.next.pubRaw], authKey: o1.auth.pubRaw, time: at(0), ...extra })
  const cases = {
    'versionTime with fractional seconds': [p, next(committed, at(1).replace('Z', '.500Z'))],
    'the first entry with fractional seconds': [p, first(p, { time: at(0).replace('Z', '.500Z') })],
    'an empty host': [empty, first(empty)],
    'a host without a dot': [webvh('localhost'), first(webvh('localhost'))],
    'portable true in the first entry': [p, first(p, { extraParameters: { portable: true } })],
    'portable false in a later entry': [p, next({ ...committed, portable: false })],
    'portable true in a later entry': [p, next({ ...committed, portable: true })],
    'a watcher': [p, next({ ...committed, watchers: ['https://watcher.example'] })],
    'watchers: not a URL': [p, next({ ...committed, watchers: ['not a URL'] })],
    'method did:webvh:1.1 in a later entry': [p, next({ ...committed, method: 'did:webvh:1.1' })],
    'an entry after updateKeys [] that set new nextKeyHashes, pre-rotation off': [p, (async () => {
      const off = await next({ updateKeys: committed.updateKeys, nextKeyHashes: [] })
      const e = await append(off, { parameters: { updateKeys: [], nextKeyHashes: committed.nextKeyHashes }, state: st, signer: signerOf(o1.next), time: at(2) })
      return append(e, { parameters: { updateKeys: [multikey(n2.pubRaw)], nextKeyHashes: [] }, state: st, signer: signerOf(n2), time: at(3) })
    })()],
  }
  const out = {}
  for (const [name, [profile, log]] of Object.entries(cases)) {
    const r = await verify(await log, { profile, now: NOW })
    out[name] = r.ok ? `valid (${r.versions.length} entries)` : `${r.kind} at entry ${r.at + 1}: ${r.reason}`
  }
  return out
}

// ── names and sizes ─────────────────────────────────────────────────────

const PROFILES = { 'did:webvh (example.com)': webvh('example.com'), 'did:vh': vh, 'did:scid:vh:1': scidVh }

/** The same keys and times under the three names, and each log verified under each name. */
async function threeNames () {
  const dids = {}
  const logs = {}
  for (const [name, p] of Object.entries(PROFILES)) { logs[name] = (await genesis(p)).log; dids[name] = logs[name][0].state.id }
  const scids = new Set(Object.values(logs).map((l) => l[0].parameters.scid))
  const crossCheck = {}
  for (const [a, log] of Object.entries(logs)) for (const [b, p] of Object.entries(PROFILES)) {
    const r = await verify(log, { profile: p, now: NOW })
    crossCheck[`written as ${a}, verified as ${b}`] = r.ok ? 'valid' : `invalid: ${r.reason}`
  }
  return { dids, distinctScids: scids.size, crossCheck }
}

/** Bytes per entry in JSON Lines form (one Ed25519 key in the document). */
async function sizes () {
  const out = {}
  for (const [name, p] of Object.entries(PROFILES)) {
    const o1 = await genesis(p)
    const o2 = await change(o1, 'owner', 1, 1)
    const log = await deactivate(o2.log, { profile: p, signer: signerOf(o2.next), time: at(2) })
    out[`${name}: genesis, key change, pre-rotation off, deactivation`] = log.map((e) => te.encode(toJsonl([e])).length)
  }
  return out
}

test('did-log scenarios: tampered entries (42 per name, 26 re-signed), as measured', async () => {
  assert.deepEqual(await tamperTable(), EXPECTED['tampered entries'])
  for (const p of [webvh('example.com'), vh, scidVh]) {
    const cases = await tampered(p)
    assert.equal(cases.length, 42)
    for (const c of cases) assert.equal((await verify(c.log, { profile: p, now: NOW })).ok, false, `${c.field} (entry ${c.entry})`)
  }
})

test('did-log scenarios: 23 rule entries under did:vh, as measured', async () => {
  assert.deepEqual(await rules(), EXPECTED['rules, broken by an entry an authorized key wrote'])
})

test('did-log scenarios: 11 rule entries under did:webvh, as measured', async () => {
  assert.deepEqual(await webvhRules(), EXPECTED['rules under did:webvh where its text differs'])
})

test('did-log scenarios: the same keys under three names give three SCIDs, each valid under its own name only', async () => {
  assert.deepEqual(await threeNames(), EXPECTED['the same keys under three names'])
})

test('did-log scenarios: sizes in JSON Lines, as measured', async () => {
  assert.deepEqual(await sizes(), EXPECTED.sizes)
})
