#!/usr/bin/env node
// Codec 16: the field `recognition` is required and carries its phase
// (trust/recognition-holder.ts; trust-protocol#271, step 4c). `off`, the
// holder runs the earlier rule; `pending`, the earlier rule has ended and
// the start is pending (test/recognition-pending.test.mjs); `active`, the
// holder keeps the register.
//
// - MIGRATIONS[15] writes `off` for a state without the register and
//   `active` with the same register and anchors for one with it.
// - The validator of codec 16 takes the three closed forms alone.
// - A pending state goes through encodeState and decodeState and back.
// - The phase never goes back in a commit (`transitionViolations`).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MIGRATIONS, VALIDATORS, decodeState, encodeState, StateCodecError, phaseOf, recognitionOf, withRecognition } from '../dist/internal.js'
import { stateBuilder, transitionViolations } from '../dist/testing.js'
import { noRegister } from '../dist/trust/pair-register.js'
import { jcs } from '../dist/core.js'

const T0 = Date.parse('2026-12-21T09:00:00Z')
const read = (f) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'))
const errOf = (state) => { try { VALIDATORS[16](structuredClone(state)); return null } catch (e) { if (e instanceof StateCodecError) return e; throw e } }
const BASE = stateBuilder({ at: T0 }).build()
const ACTIVE = withRecognition(BASE, { register: noRegister(), anchors: {} })
const PENDING = { ...BASE, recognition: { phase: 'pending' } }

test('recognition-phase: MIGRATIONS[15] writes off for a state without the register and active, with the same register and anchors, for one with it', () => {
  const plain = read('state-v15.json'), held = read('state-v15-recognition.json')
  assert.equal(Object.hasOwn(plain, 'recognition'), false)
  const off = MIGRATIONS[15](plain)
  assert.deepEqual([off.codec, off.recognition], [16, { phase: 'off' }])
  assert.equal(phaseOf(decodeState(jcs(plain))), 'off')
  const active = MIGRATIONS[15](held)
  assert.equal(active.codec, 16)
  assert.deepEqual(Object.keys(active.recognition).sort(), ['anchors', 'phase', 'register'])
  assert.equal(active.recognition.phase, 'active')
  assert.equal(jcs(active.recognition.register), jcs(held.recognition.register))
  assert.equal(jcs(active.recognition.anchors), jcs(held.recognition.anchors))
  const back = decodeState(jcs(held))
  assert.equal(phaseOf(back), 'active')
  assert.equal(jcs(recognitionOf(back).anchors), jcs(held.recognition.anchors))
})

test('recognition-phase: the validator of codec 16 takes off, pending and active with the register; it refuses an unknown phase, off or pending with a further member, active without the register or the anchors, and no field', () => {
  assert.equal(phaseOf(BASE), 'off', 'a fresh state is off')
  for (const [why, s] of [['off', BASE], ['pending', PENDING], ['active', ACTIVE]]) assert.equal(errOf(s), null, why)
  const refused = [
    ['an unknown phase', { ...BASE, recognition: { phase: 'started' } }, '$.recognition.phase'],
    ['no phase', { ...BASE, recognition: {} }, '$.recognition.phase'],
    ['off with the register', { ...BASE, recognition: { phase: 'off', register: noRegister() } }, '$.recognition.register'],
    ['off with anchors', { ...BASE, recognition: { phase: 'off', anchors: {} } }, '$.recognition.anchors'],
    ['pending with the register', { ...BASE, recognition: { phase: 'pending', register: noRegister() } }, '$.recognition.register'],
    ['pending with a further member', { ...BASE, recognition: { phase: 'pending', at: T0 } }, '$.recognition.at'],
    ['active without the register', { ...BASE, recognition: { phase: 'active', anchors: {} } }, '$.recognition.register'],
    ['active without the anchors', { ...BASE, recognition: { phase: 'active', register: noRegister() } }, '$.recognition.anchors'],
    ['active with a further member', { ...ACTIVE, recognition: { ...ACTIVE.recognition, extra: 1 } }, '$.recognition.extra'],
  ]
  for (const [why, s, path] of refused) {
    const e = errOf(s)
    assert.ok(e, `${why} is refused`)
    assert.deepEqual([e.code, e.path], ['shape', path], why)
  }
  const { recognition: _, ...without } = BASE
  assert.deepEqual([errOf(without)?.code, errOf(without)?.path], ['shape', '$.recognition'], 'the field is required')
})

test('recognition-phase: a pending state encodes and decodes and back, byte for byte; a holder reads no register from it', () => {
  const text = encodeState(PENDING)
  const back = decodeState(text)
  assert.deepEqual(back.recognition, { phase: 'pending' })
  assert.equal(phaseOf(back), 'pending')
  assert.equal(recognitionOf(back), null)
  assert.equal(encodeState(back), text)
})

test('recognition-phase: the phase never goes back in a commit — active to off, active to pending and pending to off are violations; equal phases, off to pending, off to active and pending to active are not', () => {
  const next = (x) => ({ ...x, commitSeq: String(BigInt(BASE.commitSeq) + 1n) })
  const said = (before, after) => transitionViolations(before, next(after), { kind: 'resume' }).filter((v) => v.invariant === 'recognition').map((v) => v.detail)
  assert.deepEqual(said(ACTIVE, BASE), ['the register left the state'])
  assert.deepEqual(said(ACTIVE, PENDING), ['the register left the state'])
  assert.deepEqual(said(PENDING, BASE), ['the phase went back from pending to off'])
  for (const [why, before, after] of [['off', BASE, BASE], ['pending', PENDING, PENDING], ['active', ACTIVE, ACTIVE], ['off to pending', BASE, PENDING], ['off to active', BASE, ACTIVE], ['pending to active', PENDING, ACTIVE]]) {
    assert.deepEqual(said(before, after), [], why)
  }
})
