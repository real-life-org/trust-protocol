// vectors/login-cases.json through the library's readers: every case is
// taken or refused as the vector says. The conformance runner reads the
// same cases with an oracle of its own (conformance/login.mjs); the stages
// are that oracle's, the library answers with reasons.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readLink, checkRequestObject, verifyService } from '../dist/login.js'
import { checkIdToken, tokenWindowHolds, readAnswerForm } from '../dist/login-service.js'
import { verify, fromJsonl, vh } from '../dist/did-log.js'

const json = (f) => JSON.parse(readFileSync(new URL(`../../vectors/${f}`, import.meta.url), 'utf8'))
const V = json('login.json'), C = json('login-cases.json')
const CLIENT_ID = V.request_object.payload.client_id
const NOW = new Date(V.inputs.time)

test('login-cases: the outer links', () => {
  for (const c of C.links) assert.equal(readLink(c.link, C.app_link).ok, c.accepted, c.id)
})

test('login-cases: the Request Objects, under the service log of the run', async () => {
  const service = await verifyService(V.service_did, V.service_log, NOW)
  assert.equal(service.ok, true)
  for (const c of C.request_objects) {
    const r = await checkRequestObject(c.compact, { clientId: c.outer_client_id ?? CLIENT_ID, service: service.service, nowS: c.at })
    assert.equal(r.ok, c.accepted, `${c.id}${r.ok ? '' : `: ${r.reason}`}`)
  }
})

test('login-cases: the ID tokens, under the person log, the client_id and the nonce of the run', async () => {
  const person = await verify(fromJsonl(V.person_log), { profile: vh, now: NOW })
  assert.equal(person.ok, true)
  for (const c of C.id_tokens) {
    const r = await checkIdToken(c.compact, { did: V.person_did, head: person.head, audience: CLIENT_ID, nonce: V.inputs.nonce })
    assert.equal(r.ok && tokenWindowHolds(r, c.at * 1000), c.accepted, `${c.id}${r.ok ? '' : `: ${r.reason}`}`)
  }
})

test('login-cases: the bodies of the POST', () => {
  for (const c of C.forms) {
    const r = readAnswerForm(c.body)
    assert.equal(r !== null, c.accepted, c.id)
    if (c.accepted) { assert.deepEqual(Object.keys(r), c.fields, c.id); for (const [k, v] of Object.entries(c.values ?? {})) assert.equal(r[k], v, c.id) }
  }
})
