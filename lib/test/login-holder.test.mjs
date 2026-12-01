// login/holder: the login on the holder, without the confirmation (which
// follows): `open` reads and checks what a service shows, `cancel` decides
// an attempt, a deactivated service the person logged into is kept as
// such. An attempt is decided once per store: over two handles, a second
// serialisation of the same attempt, a restart and a new scan, a commit of
// unknown outcome. Nothing is written or sent for what the person did not
// decide. A store, a clock and a transport under the test's hand; no
// network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHolder, seedKeys, InfraError, CODEC } from '../dist/index.js'
import { emptyState } from '../dist/testing.js'
import { toJsonl, create, deactivate, webvh } from '../dist/did-log.js'
import { serviceOf, verifyService, REQUEST_MEDIA_TYPE, CLIENT_ID_PREFIX } from '../dist/login.js'
import { admit } from '../dist/login/state.js'
import { attemptKey, readReply, loginGate } from '../dist/login/holder.js'
import { service, claims, requestObject, NOW, NOW_S, ORIGIN } from './login-fixture.mjs'
import { keyOf, signerOf, at as day } from './did-log-fixture.mjs'
import { heldStore } from './held-store.mjs'

const keys = seedKeys(new Uint8Array(64).fill(5))
const APP = 'https://web-of-trust.de/a'
const T0 = NOW.getTime()
const enc = encodeURIComponent
const LOG_URL = `${ORIGIN}/.well-known/did.jsonl`
const closed = (e) => e instanceof InfraError && e.code === 'closed'
const identity = (tag = 'me') => ({ log: [{ versionId: `1-${tag}`, versionTime: '2026-01-01T00:00:00Z', parameters: {}, state: { id: `did:vh:${tag}` }, proof: [{}] }], index: 0 })

/** A holder with the login over the test's store, clock and transport, and one service that serves its log and its requests. */
async function world (o = {}) {
  const svc = o.svc ?? await service(o.service ?? {})
  const w = { svc, store: o.store ?? heldStore(), clock: { now: o.now ?? T0 }, gets: [], posts: [], requests: new Map(), log: { status: 200, type: 'text/jsonl', text: toJsonl(svc.log) }, onGet: null, reply: { status: 200, type: 'application/json', text: '{}' } }
  if (o.seed) w.store.seed(o.seed)
  w.transport = {
    async get (url, opts) {
      w.gets.push({ url, opts })
      if (w.onGet) await w.onGet(url)
      if (url === LOG_URL) return w.log
      return w.requests.get(url) ?? { status: 404, type: 'text/plain', text: 'not found' }
    },
    post (url, body, opts) {
      w.posts.push({ url, body, opts, at: w.clock.now, stored: w.store.peek() })
      return Promise.resolve(typeof w.reply === 'function' ? w.reply() : w.reply)
    },
  }
  // a clock the test can take down: it records each reading after that, and throws
  const now = () => { if (w.clock.off) { w.clock.readOff = (w.clock.readOff ?? 0) + 1; throw new Error('clock offline') } return w.clock.now }
  w.holder = await createHolder({ store: w.store, keys, ...(o.crypto ? { crypto: o.crypto } : {}) }, { login: { transport: w.transport, now, appLink: APP }, ...(o.holder ?? {}) })
  /** a request of the service under `uri`, and the link that shows it */
  w.show = async (over = {}, opt = {}) => {
    const uri = `${ORIGIN}/r/${w.requests.size + 1}`
    const c = claims(opt.svc ?? svc, over)
    w.requests.set(uri, { status: 200, type: opt.type ?? REQUEST_MEDIA_TYPE, text: opt.text ?? await requestObject(opt.svc ?? svc, c, opt.sign ?? {}) })
    return `${APP}#client_id=${enc((opt.svc ?? svc).clientId)}&request_uri=${enc(uri)}`
  }
  return w
}
/** a stored state in which the person is logged into `svc` (as the confirmation will leave it) */
const loggedIn = (svc, id = identity()) => {
  const r = admit({ services: {} }, serviceOf(svc.service), id)
  assert.equal(r.ok, true)
  return { ...emptyState(CODEC), logins: r.logins }
}
const stored = (w) => w.store.peek()
const journal = (w) => Object.keys(stored(w).acts)
const subtle = globalThis.crypto.subtle
/** the journal id of the decision about an attempt */
const decisionIdOf = async (svc, state) => `gated:login:attempt:${await attemptKey(subtle, serviceOf(svc.service).scid, state)}`

test('open: a valid request is handed out as a frozen handle with the host, the service\'s name and its end; two GETs, nothing written, nothing sent', async () => {
  const w = await world()
  const version = w.store.version()
  const r = await w.holder.login.open(await w.show())
  assert.deepEqual(r, { ok: true, request: { host: 'dienst.example', name: 'Dienst', expiresAt: (NOW_S + 300) * 1000 } })
  assert.ok(Object.isFrozen(r.request))
  assert.deepEqual(w.gets.map((g) => [g.url, g.opts]), [[LOG_URL, { maxBytes: 262144 }], [`${ORIGIN}/r/1`, { maxBytes: 16384, accept: REQUEST_MEDIA_TYPE }]])
  assert.deepEqual([w.store.version(), w.store.begun, w.posts.length], [version, 1, 0], 'the one commit is the empty state of a new store')
  // no name where the service gives none
  const bare = await w.holder.login.open(await w.show({ state: 's-2', client_metadata: { subject_syntax_types_supported: ['did'] } }))
  assert.deepEqual(Object.keys(bare.request).sort(), ['expiresAt', 'host'])
})

test('open: every refusal is a value with its reason; nothing is written, nothing is sent, and after a refused link nothing is fetched', async () => {
  const w = await world()
  const begun = w.store.begun
  const reason = async (link) => { const r = await w.holder.login.open(link); assert.equal(r.ok, false); return r.reason }
  const good = await w.show()
  // the link
  for (const bad of [undefined, null, 5, '', 'openid://?x=1', good.replace('#', '?'), `${good}&x=1`, good.replace('request_uri', 'request')]) assert.equal(await reason(bad), 'link-invalid')
  assert.equal(w.gets.length, 0)
  // the log
  w.log = { error: 'unreachable' }; assert.equal(await reason(good), 'log-unavailable')
  w.log = { status: 404, type: 'text/plain', text: '' }; assert.equal(await reason(good), 'log-unavailable')
  w.log = { status: 200, type: 'text/jsonl', text: 'not a log' }; assert.equal(await reason(good), 'service-invalid')
  const other = await service({ label: 'another service', host: 'dienst.example' })
  w.log = { status: 200, type: 'text/jsonl', text: toJsonl(other.log) }; assert.equal(await reason(good), 'service-invalid', 'the log of another DID')
  w.log = { status: 200, type: 'text/jsonl', text: toJsonl(w.svc.log) }
  // the Request Object
  assert.equal(await reason(good.replace(enc('/r/1'), enc('/r/none'))), 'request-unavailable')
  assert.equal(await reason(await w.show({ state: 'a' }, { type: 'text/plain' })), 'request-unavailable', 'not served as a Request Object')
  assert.equal(await reason(await w.show({ state: 'b' }, { type: '' })), 'request-unavailable')
  assert.equal((await w.holder.login.open(await w.show({ state: 'c' }, { type: 'Application/OAuth-Authz-Req+JWT; charset=utf-8' }))).ok, true, 'type and subtype, whatever the case and the parameters')
  assert.equal(await reason(await w.show({ state: 'd' }, { sign: { key: await keyOf('someone else') } })), 'request-invalid')
  assert.equal(await reason(await w.show({ state: 'e' }, { text: 'not a jws' })), 'request-invalid')
  // a valid Request Object under another status than 200 is not one
  const refusedUri = `${ORIGIN}/r/refused`
  w.requests.set(refusedUri, { status: 404, type: REQUEST_MEDIA_TYPE, text: await requestObject(w.svc, claims(w.svc, { state: 'e2' })) })
  assert.equal(await reason(`${APP}#client_id=${enc(w.svc.clientId)}&request_uri=${enc(refusedUri)}`), 'request-unavailable')
  assert.equal(await reason(await w.show({ state: 'f', redirect_uri: 'https://elsewhere.example/antwort' })), 'request-invalid')
  assert.equal(await reason(await w.show({ state: 'g', iat: NOW_S - 400, nbf: NOW_S - 400, exp: NOW_S - 100 })), 'request-invalid', 'expired')
  // a state that is no visible ASCII: a refusal, never a throw
  for (const state of ['\ud800', 'zu\u00fcrich', 'a\nb', 'x'.repeat(513)]) assert.equal(await reason(await w.show({ state })), 'request-invalid', JSON.stringify(state).slice(0, 20))
  // the method
  assert.equal(await reason(await w.show({ state: 'h', client_metadata: { subject_syntax_types_supported: ['did:web', 'did:key'] } })), 'method-unsupported')
  assert.deepEqual([w.store.begun, w.posts.length, journal(w).length], [begun, 0, 0], 'nothing written, nothing sent: no error response without the person')
})

test('open: the request runs out between its check and the moment it is handed out', async () => {
  const w = await world()
  const link = await w.show()
  // the state is read twice in open; the clock passes the end before the second reading
  let reads = 0
  w.store.gate = async (what) => { if (what === 'read' && ++reads === 2) w.clock.now = T0 + 300_000 }
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'outside-window' })
})

test('open: a service the person logged into is held against its log: a log behind is refused, a deactivated head is kept at once; for a service never confirmed nothing is kept', async () => {
  // logged in under the rotated log; the service shows its first entry alone
  const rotated = await service({ rotated: true })
  const first = await service()
  const w = await world({ svc: first, seed: loggedIn(rotated) })
  const version = w.store.version()
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'service-newer' })
  assert.equal(w.gets.length, 1, 'the Request Object is not fetched')
  assert.equal(w.store.version(), version)
  // logged in; the service is deactivated
  const gone = await service({ deactivated: true })
  const d = await world({ svc: gone, seed: loggedIn(first) })
  const begun = d.store.begun
  assert.deepEqual(await d.holder.login.open(await d.show()), { ok: false, reason: 'service-deactivated' })
  const kept = stored(d).logins.services[serviceOf(gone.service).scid]
  assert.deepEqual([kept.deactivated, kept.versions, kept.head], [true, serviceOf(gone.service).versions, serviceOf(gone.service).head])
  assert.equal(kept.identity.log[0].versionId, '1-me', 'the person\'s identifier stays')
  assert.deepEqual([d.store.begun - begun, d.posts.length, d.gets.length], [1, 0, 1], 'one commit, no POST, the Request Object not fetched')
  // again: held as deactivated, nothing more is written
  assert.deepEqual(await d.holder.login.open(await d.show()), { ok: false, reason: 'service-deactivated' })
  assert.equal(d.store.begun - begun, 1)
  // and the same service active again (an older copy of its log): the deactivation held decides
  d.log = { status: 200, type: 'text/jsonl', text: toJsonl(first.log) }
  assert.deepEqual(await d.holder.login.open(await d.show()), { ok: false, reason: 'service-newer' })
  // never confirmed: a deactivated service leaves nothing
  const u = await world({ svc: gone })
  const ub = u.store.begun
  assert.deepEqual(await u.holder.login.open(await u.show()), { ok: false, reason: 'service-deactivated' })
  assert.deepEqual([u.store.begun - ub, stored(u).logins.services, journal(u)], [0, {}, []])
})

test('open: a deactivated log on another branch than the one held is a log that does not continue it: refused as that, and nothing is kept', async () => {
  // logged in under the rotated log; shown: the first entry, deactivated from there (another branch from entry 2 on)
  const rotated = await service({ rotated: true }), first = await service()
  const u1 = await keyOf('login service update 1')
  const branch = await deactivate(first.log, { profile: webvh('dienst.example'), signer: signerOf(u1), time: day(3) })
  const w = await world({ svc: first, seed: loggedIn(rotated) })
  w.log = { status: 200, type: 'text/jsonl', text: toJsonl(branch) }
  const version = w.store.version()
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'service-newer' })
  assert.equal(w.store.version(), version)
  assert.equal(stored(w).logins.services[serviceOf(rotated.service).scid].deactivated, undefined)
})

test('open: the state is held against the verified log again in the moment the request is handed out', { timeout: 20_000 }, async () => {
  // logged in; open A fetches the first entry of the log. While A fetches its Request Object, the holder takes the
  // rotated log through another attempt. A's log is then behind the head held: A is not handed out.
  const first = await service(), rotated = await service({ rotated: true })
  const w = await world({ svc: first, seed: loggedIn(first) })
  const a = await w.show({ state: 'a' })
  const b = await w.show({ state: 'b' }, { svc: rotated })
  let inner = false
  w.onGet = async (url) => {
    if (url !== `${ORIGIN}/r/1` || inner) return
    inner = true
    w.log = { status: 200, type: 'text/jsonl', text: toJsonl(rotated.log) }
    const other = await w.holder.login.open(b)
    assert.equal(other.ok, true)
    assert.equal((await w.holder.login.cancel(other.request)).decided, 'now')
  }
  assert.deepEqual(await w.holder.login.open(a), { ok: false, reason: 'service-newer' })
  assert.equal(stored(w).logins.services[serviceOf(first.service).scid].versions, 2)
})

test('cancel: one commit, then user_cancelled to the checked redirect_uri; the decision is in the journal, nothing is kept for a service never confirmed', async () => {
  const w = await world()
  w.reply = { status: 200, type: 'application/json', text: '{"ok":true}' }
  const { request } = await w.holder.login.open(await w.show())
  const begun = w.store.begun
  const r = await w.holder.login.cancel(request)
  assert.deepEqual(r, { ok: true, decided: 'now', sent: { state: 'started', reply: { status: 200 } } })
  assert.deepEqual(w.posts.map((p) => [p.url, p.body, p.opts]), [[`${ORIGIN}/antwort`, 'error=user_cancelled&state=s-1', { maxBytes: 16384 }]])
  const id = await decisionIdOf(w.svc, 's-1')
  assert.match(id, /^gated:login:attempt:[A-Za-z0-9_-]{43}$/, 'a hash: the journal names neither the service nor the state in the clear')
  assert.deepEqual(journal(w), [id])
  assert.equal(JSON.stringify(stored(w).acts).includes(serviceOf(w.svc.service).scid), false)
  assert.ok(Object.hasOwn(w.posts[0].stored.acts, id), 'at the POST the decision is stored')
  assert.deepEqual(stored(w).logins.services, {})
  assert.equal(w.store.begun - begun, 1)
})

test('cancel: a service the person logged into moves on to the log that was verified', async () => {
  const first = await service(), rotated = await service({ rotated: true })
  const w = await world({ svc: rotated, seed: loggedIn(first) })
  const { request } = await w.holder.login.open(await w.show())
  assert.equal(stored(w).logins.services[serviceOf(first.service).scid].versions, 1, 'open moves nothing')
  await w.holder.login.cancel(request)
  const kept = stored(w).logins.services[serviceOf(first.service).scid]
  assert.deepEqual([kept.versions, kept.head], [2, serviceOf(rotated.service).head])
  assert.equal(w.posts.length, 1)
})

test('an attempt is decided once: over two handles, a second serialisation of the same attempt, a restart and a new scan', async () => {
  const w = await world()
  const link = await w.show()
  const h1 = (await w.holder.login.open(link)).request
  const h2 = (await w.holder.login.open(link)).request
  assert.notEqual(h1, h2)
  assert.equal((await w.holder.login.cancel(h1)).decided, 'now')
  const commits = w.store.commits
  // the second handle on the same request: the same decision again, answered from the journal
  assert.deepEqual(await w.holder.login.cancel(h2), { ok: true, decided: 'before', sent: { state: 'unknown' } })
  assert.deepEqual(await w.holder.login.cancel(h1), { ok: true, decided: 'before', sent: { state: 'unknown' } })
  assert.deepEqual([w.posts.length, w.store.commits], [1, commits], 'one POST, no further commit')
  // a new scan of the same code: not shown again
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'request-decided' })
  // another signed form of the same attempt (the same state, another nonce and time)
  assert.deepEqual(await w.holder.login.open(await w.show({ nonce: 'n-2', iat: NOW_S + 1, nbf: NOW_S + 1, exp: NOW_S + 200 })), { ok: false, reason: 'request-decided' })
  // a restart: a new holder over the same store, an empty table
  const again = await world({ svc: w.svc, store: w.store })
  again.requests = w.requests
  assert.deepEqual(await again.holder.login.cancel(h1), { ok: false, code: 'unknown-request' }, 'the handle of another opening')
  assert.deepEqual(await again.holder.login.open(link), { ok: false, reason: 'request-decided' })
  assert.equal(again.posts.length, 0)
  // another attempt of the same service is another attempt
  const other = await again.holder.login.open(await again.show({ state: 's-other' }))
  assert.equal(other.ok, true)
  assert.equal((await again.holder.login.cancel(other.request)).decided, 'now')
  assert.equal(again.posts.length, 1)
})

test('the ids of login acts are the engine\'s: an act of the app under the prefix is refused; an entry an app left there in an earlier journal blocks the attempt and is not taken for a decision', async () => {
  const w = await world()
  const { request } = await w.holder.login.open(await w.show())
  const id = await decisionIdOf(w.svc, 's-1')
  const commits = w.store.commits
  for (const actId of [id, 'gated:', 'gated:login:deactivated:x']) {
    assert.deepEqual(await w.holder.setProfile({ name: 'A' }, { when: T0, actId }), { ok: false, code: 'actid-reserved' })
    assert.deepEqual(await w.holder.act('profile.set', { name: 'A' }, T0, { actId }), { ok: false, code: 'actid-reserved' })
  }
  assert.equal(w.store.commits, commits)
  assert.equal((await w.holder.login.cancel(request)).decided, 'now')
  assert.equal(w.posts.length, 1)
  // an earlier journal: an app's act stands under the id of another attempt
  assert.equal((await w.holder.setProfile({ name: 'A' }, { when: T0, actId: 'app-act' })).ok, true)
  const other = await decisionIdOf(w.svc, 's-other')
  const link = await w.show({ state: 's-other' })
  const opened = await w.holder.login.open(link)
  assert.equal(opened.ok, true)
  w.store.outside((st) => { st.acts[other] = { ...st.acts['app-act'], actId: other }; return st })
  assert.deepEqual(await w.holder.login.cancel(opened.request), { ok: false, code: 'request-blocked' })
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'request-blocked' })
  assert.equal(w.posts.length, 1, 'nothing is sent for it')
})

test('the keeping of a deactivation does not depend on which ids the journal holds: whatever stands under its id and the ones after it, the deactivation is kept', async () => {
  const first = await service(), gone = await service({ deactivated: true })
  const facts = serviceOf(gone.service)
  const b64u = (bytes) => Buffer.from(bytes).toString('base64url')
  const base = `gated:login:deactivated:${b64u(new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ head: facts.head, scid: facts.scid })))))}`
  // an earlier journal in which acts of the app stand under the id and its next eleven
  const w = await world({ svc: gone, seed: loggedIn(first) })
  assert.equal((await w.holder.setProfile({ name: 'A' }, { when: T0, actId: 'app-act' })).ok, true)
  w.store.outside((st) => { for (let n = 0; n < 12; n++) { const id = n === 0 ? base : `${base}:${n}`; st.acts[id] = { ...st.acts['app-act'], actId: id } } return st })
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'service-deactivated' })
  assert.equal(stored(w).logins.services[facts.scid].deactivated, true)
  assert.ok(Object.hasOwn(stored(w).acts, `${base}:12`), 'kept under the first id that is free')
  // the id is taken between the reading of the journal and the act: read again, another id
  const r = await world({ svc: gone, seed: loggedIn(first) })
  assert.equal((await r.holder.setProfile({ name: 'A' }, { when: T0, actId: 'app-act' })).ok, true)
  let reads = 0
  r.store.gate = async (what) => {
    // open reads, keepDeactivated reads, then the act reads: before that third reading the id is taken
    if (what === 'read' && ++reads === 3) r.store.outside((st) => { st.acts[base] = { ...st.acts['app-act'], actId: base }; return st })
  }
  assert.deepEqual(await r.holder.login.open(await r.show()), { ok: false, reason: 'service-deactivated' })
  assert.equal(stored(r).logins.services[facts.scid].deactivated, true)
  assert.ok(Object.hasOwn(stored(r).acts, `${base}:1`))
})

test('the deactivation act decides on the state its commit follows: a head another scan has kept meanwhile is not written a second time, and a head on another branch than the one kept meanwhile is said as that', async () => {
  const first = await service(), gone = await service({ deactivated: true })
  const scid = serviceOf(first.service).scid
  const facts = serviceOf(gone.service)
  // what another scan's commit leaves, put there between this scan's search for an id and its act (the readings
  // of one open of a deactivated head: open, the search, the act)
  const meanwhile = (w, edit) => { let reads = 0; w.store.gate = async (what) => { if (what === 'read' && ++reads === 3) w.store.outside((st) => { edit(st.logins.services[scid]); return st }) } }

  // the same head, kept by the other scan: this one writes nothing and says deactivated
  const w = await world({ svc: gone, seed: loggedIn(first) })
  meanwhile(w, (svc) => { svc.versions = facts.versions; svc.head = facts.head; svc.deactivated = true })
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'service-deactivated' })
  assert.deepEqual([w.store.begun - begun, journal(w)], [0, []], 'no second commit and no journal entry for a deactivation that is held')

  // another deactivated head of the same service, on another branch: this scan's head is not on the branch held
  const x = await world({ svc: gone, seed: loggedIn(first) })
  meanwhile(x, (svc) => { svc.versions = 3; svc.head = '3-another-branch'; svc.deactivated = true })
  const xb = x.store.begun
  assert.deepEqual(await x.holder.login.open(await x.show()), { ok: false, reason: 'service-newer' })
  assert.equal(x.store.begun, xb)
  // the same scan again says the same
  x.store.gate = null
  assert.deepEqual(await x.holder.login.open(await x.show()), { ok: false, reason: 'service-newer' })
})

test('a deactivation is kept only at a time at which its log verifies: a clock set back before the act keeps nothing', async () => {
  // a deactivated log whose last entry is 300 s ahead of the clock: at the verifier's bound
  const [u0, u1, a0] = await Promise.all(['update 0', 'update 1', 'auth 0'].map((l) => keyOf(`bound ${l}`)))
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const p = webvh('dienst.example')
  const active = await create({ profile: p, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: iso(T0 - 86_400_000) })
  // deactivate writes two entries a second apart: the head lies at T0 + 300 s
  const gone = await deactivate(active, { profile: p, signer: signerOf(u1), time: iso(T0 + 299_000) })
  const did = active[0].state.id
  const va = await verifyService(did, toJsonl(active), NOW), vg = await verifyService(did, toJsonl(gone), NOW)
  assert.deepEqual([va.ok, vg.ok, serviceOf(vg.service).validFrom], [true, true, T0])
  const svc = { did, clientId: CLIENT_ID_PREFIX + did, origin: ORIGIN, log: gone, auth: a0, service: vg.service, kid: `${did}#key-1` }
  const w = await world({ svc, seed: loggedIn({ service: va.service }) })
  const scid = serviceOf(va.service).scid
  // open verifies at T0; the clock is set back by a millisecond as the act reads the state
  let reads = 0
  w.store.gate = async (what) => { if (what === 'read' && ++reads === 3) w.clock.now = T0 - 1 }
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'outside-window' })
  assert.equal(stored(w).logins.services[scid].deactivated, undefined, 'nothing kept at a time at which a fresh open would refuse this log')
  // inside the bound it is kept
  w.store.gate = null
  w.clock.now = T0
  assert.deepEqual(await w.holder.login.open(await w.show()), { ok: false, reason: 'service-deactivated' })
  assert.equal(stored(w).logins.services[scid].deactivated, true)
})

test('a commit of unknown outcome: the call throws and sent nothing; the next open of the same code says whether the attempt is decided', async () => {
  for (const how of ['throw-landed', 'throw-lost']) {
    const w = await world()
    const link = await w.show()
    const { request } = await w.holder.login.open(link)
    w.store.plan = [how]
    await assert.rejects(w.holder.login.cancel(request), (e) => e instanceof InfraError && e.code === 'unknown-commit-outcome')
    assert.equal(w.posts.length, 0, how)
    const next = await w.holder.login.open(link)
    if (how === 'throw-landed') {
      assert.deepEqual(next, { ok: false, reason: 'request-decided' })
      assert.deepEqual(await w.holder.login.cancel(request), { ok: true, decided: 'before', sent: { state: 'unknown' } })
      assert.equal(w.posts.length, 0, 'decided, and whether it was sent is not known: nothing is sent now')
    } else {
      assert.equal(next.ok, true)
      assert.equal((await w.holder.login.cancel(next.request)).sent.state, 'started')
      assert.equal(w.posts.length, 1)
    }
  }
})

test('the decision checks again: a window that ran out, a service that moved on meanwhile, a handle that is none', async () => {
  // the window
  const w = await world()
  const { request } = await w.holder.login.open(await w.show())
  w.clock.now = T0 + 300_000
  assert.deepEqual(await w.holder.login.cancel(request), { ok: false, code: 'outside-window' })
  assert.deepEqual([w.posts.length, journal(w)], [0, []], 'nothing written, nothing sent')
  // the service: logged in, opened under the first entry; then the holder takes the rotated log through another attempt
  const first = await service(), rotated = await service({ rotated: true })
  const s = await world({ svc: first, seed: loggedIn(first) })
  const old = (await s.holder.login.open(await s.show({ state: 'old' }))).request
  s.log = { status: 200, type: 'text/jsonl', text: toJsonl(rotated.log) }
  const fresh = (await s.holder.login.open(await s.show({ state: 'new' }, { svc: rotated }))).request
  assert.equal((await s.holder.login.cancel(fresh)).decided, 'now')
  assert.deepEqual(await s.holder.login.cancel(old), { ok: false, code: 'service-newer' })
  assert.equal(s.posts.length, 1)
  // handles
  for (const h of [undefined, null, 'x', {}, { ...request }, structuredClone(request), Object.freeze({ host: 'dienst.example', expiresAt: 1 })]) {
    assert.deepEqual(await w.holder.login.cancel(h), { ok: false, code: 'unknown-request' })
  }
})

test('close(): open asks before each GET and answers closed; a decision after it rejects closed; nothing begins', async () => {
  // closed while the log is fetched: the Request Object is not fetched
  const w = await world()
  const link = await w.show()
  w.onGet = async () => { void w.holder.close() }
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'closed' })
  assert.equal(w.gets.length, 1)
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'closed' })
  assert.equal(w.gets.length, 1, 'no GET of a closed holder')
  // closed while the state is read after the log: that reading completes, and the Request Object is not fetched
  const m = await world()
  const ml = await m.show()
  let reads = 0
  m.store.gate = async (what) => { if (what === 'read' && ++reads === 1) void m.holder.close() }
  assert.deepEqual(await m.holder.login.open(ml), { ok: false, reason: 'closed' })
  assert.equal(m.gets.length, 1, 'only the log was fetched')
  // closed between open and the decision
  const c = await world()
  const { request } = await c.holder.login.open(await c.show())
  const begun = c.store.begun
  await c.holder.close()
  await assert.rejects(c.holder.login.cancel(request), closed)
  assert.deepEqual([c.store.begun - begun, c.posts.length], [0, 0])
  // closed while the Request Object is fetched: the second reading of the state answers closed
  const r = await world()
  const l = await r.show()
  r.onGet = async (url) => { if (url !== LOG_URL) void r.holder.close() }
  assert.deepEqual(await r.holder.login.open(l), { ok: false, reason: 'closed' })
})

/** A WebCrypto handle whose every call of `subtle` is announced to `onCall` first; the work is the platform's. */
const watchedCrypto = (onCall) => {
  const real = globalThis.crypto
  const subtle = new Proxy(real.subtle, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { onCall(String(k)); return t[k](...a) } : t[k]) })
  return { subtle, getRandomValues: (x) => real.getRandomValues(x), randomUUID: () => real.randomUUID() }
}

test('close() at every place at which open waits: open answers closed, and from then on reads no clock, begins no GET and no commit, and hands out nothing', { timeout: 120_000 }, async () => {
  const first = await service(), gone = await service({ deactivated: true })
  // a request of a service never seen; and the deactivated head of a service the person logged into, which open keeps through the gate
  const scenarios = {
    fresh: { make: (o) => world(o), expect: (r) => r.ok === true },
    deactivated: { make: (o) => world({ ...o, svc: gone, seed: loggedIn(first) }), expect: (r) => r.reason === 'service-deactivated' },
  }
  for (const [name, sc] of Object.entries(scenarios)) {
    /** one open, with the holder closed and its clock taken down at the `closeAt`-th waiting of a port, or
     *  `later` microtasks after it: between the end of a waiting and the step of open that follows it */
    const run = async (closeAt, later = 0) => {
      let calls = 0, at = null, w = null
      const down = () => {
        void w.holder.close()
        w.clock.off = true
        at = { gets: w.gets.length, begun: w.store.begun }
      }
      const wait = () => {
        if (w === null || ++calls !== closeAt) return
        if (later === 0) { down(); return }
        let left = later
        const turn = () => { if (--left === 0) down(); else queueMicrotask(turn) }
        queueMicrotask(turn)
      }
      // the holder is built before `w` is set: what it calls while it is built does not count
      const built = await sc.make({ crypto: watchedCrypto(wait) })
      const link = await built.show()
      built.onGet = async () => { wait() }
      built.store.gate = async () => { wait() }
      w = built
      let result, thrown
      try { result = await w.holder.login.open(link) } catch (e) { thrown = e }
      return { calls, at, w, result, thrown }
    }
    const whole = await run(Infinity)
    assert.equal(whole.thrown, undefined)
    assert.ok(sc.expect(whole.result), `${name}: undisturbed, ${JSON.stringify(whole.result)}`)
    assert.ok(whole.calls > 10, `${name}: the waitings of one open are counted (${whole.calls})`)
    const wrong = []
    let handedOut = 0
    for (let k = 1; k <= whole.calls; k++) {
      for (let later = 0; later <= 24; later++) {
        const r = await run(k, later), at = `${k}+${later}`
        if (r.thrown !== undefined) wrong.push(`${at}: threw ${r.thrown.message}`)
        // closed at the waiting itself, open answers closed; closed some microtasks later, open may have ended before
        else if (later === 0 ? r.result.reason !== 'closed' : !(r.result.reason === 'closed' || sc.expect(r.result))) wrong.push(`${at}: answered ${JSON.stringify(r.result)}`)
        else if (r.result.reason !== 'closed') handedOut++
        // open ended before the holder was closed
        if (r.at === null) { if (later === 0) wrong.push(`${at}: never reached`); continue }
        if ((r.w.clock.readOff ?? 0) !== 0) wrong.push(`${at}: the clock was read ${r.w.clock.readOff} times after close()`)
        if (r.w.gets.length !== r.at.gets) wrong.push(`${at}: a GET began after close()`)
        if (r.w.store.begun !== r.at.begun) wrong.push(`${at}: a commit began after close()`)
        if (r.w.posts.length !== 0) wrong.push(`${at}: a POST`)
      }
    }
    assert.deepEqual(wrong, [], `${name}: ${whole.calls} waitings`)
    // the delays reach past the end of open: some runs end before the holder is closed
    assert.ok(handedOut > 0, `${name}: no run ended before close()`)
  }
})

test('a transport the app took down with the holder: a GET that rejects after close() is answered closed, one that rejects on an open holder is the transport\'s error', async () => {
  const w = await world()
  const link = await w.show()
  w.onGet = async () => { throw new Error('socket gone') }
  await assert.rejects(w.holder.login.open(link), /socket gone/)
  w.onGet = async () => { void w.holder.close(); throw new Error('socket gone') }
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'closed' })
})

test('a clock set back behind the time from which the service\'s log verifies opens nothing: not a new open, not the decision of a request opened before', async () => {
  // a service whose one entry is 300 s ahead of the clock: within the verifier's tolerance now, and not one second earlier
  const [u0, u1, a0] = await Promise.all(['update 0', 'update 1', 'auth 0'].map((l) => keyOf(`ahead ${l}`)))
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const log = await create({ profile: webvh('dienst.example'), updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: iso(T0 + 300_000) })
  const did = log[0].state.id
  const v = await verifyService(did, toJsonl(log), NOW)
  assert.equal(v.ok, true, v.reason)
  assert.equal(serviceOf(v.service).validFrom, T0)
  const svc = { did, clientId: CLIENT_ID_PREFIX + did, origin: ORIGIN, log, auth: a0, service: v.service, kid: `${did}#key-1` }
  const w = await world({ svc })
  const link = await w.show()
  const first = await w.holder.login.open(link)
  assert.equal(first.ok, true)
  w.clock.now = T0 - 1000
  const again = await w.holder.login.open(link)
  assert.deepEqual([again.ok, again.reason], [false, 'service-invalid'])
  assert.deepEqual(await w.holder.login.cancel(first.request), { ok: false, code: 'outside-window' })
  assert.deepEqual([w.posts.length, journal(w)], [0, []])
  // back inside both: it goes
  w.clock.now = T0
  assert.equal((await w.holder.login.cancel(first.request)).sent.state, 'started')
})

test('open hands out nothing that is unusable in that moment: the holder\'s time past the end, the holder closed by the clock at its last reading', async () => {
  // the holder's time stands at the end of the window (a tick), the clock is inside it
  const w = await world()
  const link = await w.show()
  await w.holder.tick(T0 + 300_000)
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'outside-window' })
  // the clock closes the holder at the reading of the hand-out
  const store = heldStore()
  const svc = await service()
  let holder, readings = 0, closeAt = Infinity
  const requests = new Map()
  const transport = { async get (url) { return url === LOG_URL ? { status: 200, type: 'text/jsonl', text: toJsonl(svc.log) } : requests.get(url) }, post () { throw new Error('never') } }
  holder = await createHolder({ store, keys }, { login: { transport, now: () => { if (++readings === closeAt) void holder.close(); return T0 }, appLink: APP } })
  requests.set(`${ORIGIN}/r/1`, { status: 200, type: REQUEST_MEDIA_TYPE, text: await requestObject(svc, claims(svc)) })
  const l = `${APP}#client_id=${enc(svc.clientId)}&request_uri=${enc(`${ORIGIN}/r/1`)}`
  // the readings of one open: for the log, for the Request Object, at the hand-out
  assert.equal((await holder.login.open(l)).ok, true)
  assert.equal(readings, 3)
  readings = 0; closeAt = 3
  assert.deepEqual(await holder.login.open(l), { ok: false, reason: 'closed' })
  // a clock that closes the holder and then fails, at each of its readings: closed, not the clock's error
  for (const at of [1, 2, 3]) {
    let n = 0, h = null
    h = await createHolder({ store: heldStore(), keys }, { login: { transport, now: () => { if (++n === at) { void h.close(); throw new Error('clock offline') } return T0 }, appLink: APP } })
    assert.deepEqual(await h.login.open(l), { ok: false, reason: 'closed' }, `reading ${at}`)
  }
})

test('the keeping of a deactivation is answered by what the act said: a holder closed on the way answers closed, and nothing is kept', async () => {
  const first = await service(), gone = await service({ deactivated: true })
  const w = await world({ svc: gone, seed: loggedIn(first) })
  const link = await w.show()
  // the state is read by open, by the search for an id, and then by the act: the holder is closed as the act reads
  let reads = 0
  w.store.gate = async (what) => { if (what === 'read' && ++reads === 3) void w.holder.close() }
  const begun = w.store.begun
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'closed' })
  assert.equal(w.store.begun, begun)
  assert.equal(stored(w).logins.services[serviceOf(first.service).scid].deactivated, undefined)
})

test('the keeping of a deactivation is answered by what the act said: where the head held has moved past the log shown meanwhile, that is the answer', async () => {
  const first = await service(), gone = await service({ deactivated: true })
  const scid = serviceOf(first.service).scid
  const w = await world({ svc: gone, seed: loggedIn(first) })
  const link = await w.show()
  // between open's reading and the act's, another writer puts a head there that the shown log does not carry
  let reads = 0
  w.store.gate = async (what) => {
    if (what === 'read' && ++reads === 3) w.store.outside((st) => { st.logins.services[scid] = { ...st.logins.services[scid], versions: 9, head: '9-elsewhere' }; return st })
  }
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'service-newer' })
  assert.equal(stored(w).logins.services[scid].deactivated, undefined)
})

test('the login\'s ports are read once, before anything is awaited: what happens to the caller\'s object afterwards changes nothing', async () => {
  const svc = await service()
  const used = []
  const mk = (name) => ({ async get (url) { used.push(`${name} get`); return url === LOG_URL ? { status: 200, type: 'text/jsonl', text: toJsonl(svc.log) } : { status: 200, type: REQUEST_MEDIA_TYPE, text: await requestObject(svc, claims(svc)) } }, post () { used.push(`${name} post`); return Promise.resolve({ status: 200, type: '', text: '{}' }) } })
  const reads = { transport: 0, now: 0, appLink: 0 }
  const a = mk('A')
  const login = { get transport () { reads.transport++; return this.t }, t: a, get now () { reads.now++; return this.n }, n: () => T0, get appLink () { reads.appLink++; return this.l }, l: APP }
  const store = heldStore()
  // the caller changes its object while the holder is being built (the store is read then)
  store.gate = async () => { login.t = mk('B'); login.n = () => NaN; login.l = 'https://elsewhere.example/b' }
  const holder = await createHolder({ store, keys }, { login })
  assert.deepEqual(reads, { transport: 1, now: 1, appLink: 1 })
  store.gate = null
  a.get = async () => { used.push('A replaced'); return { error: 'x' } }
  const opened = await holder.login.open(`${APP}#client_id=${enc(svc.clientId)}&request_uri=${enc(`${ORIGIN}/r/1`)}`)
  assert.equal(opened.ok, true)
  assert.equal((await holder.login.cancel(opened.request)).sent.state, 'started')
  assert.deepEqual(used, ['A get', 'A get', 'A post'])
  // the crypto handle is the engine's: the ports are read for it once, when the engine is built
  let cryptoReads = 0
  const counted = { store: heldStore(), keys, get crypto () { cryptoReads++; return globalThis.crypto } }
  const viaEngine = await createHolder(counted, { login: { transport: mk('C'), now: () => T0, appLink: APP } })
  assert.equal((await viaEngine.login.open(`${APP}#client_id=${enc(svc.clientId)}&request_uri=${enc(`${ORIGIN}/r/1`)}`)).ok, true)
  assert.equal(cryptoReads, 1)
  // what is no login is refused before the store is touched
  const untouched = heldStore()
  await assert.rejects(createHolder({ store: untouched, keys }, { login: { transport: { get () {} }, now: () => T0, appLink: APP } }), TypeError)
  assert.deepEqual([untouched.reads, untouched.begun], [0, 0])
})

test('readReply: the status; a return address only on the service\'s origin; the service\'s verdict only as text; nothing else, and never a throw', () => {
  const j = (status, body) => ({ status, type: 'application/json', text: JSON.stringify(body) })
  assert.deepEqual(readReply(j(200, { redirect_uri: `${ORIGIN}/zurueck?code=1`, other: 1 }), ORIGIN), { status: 200, returnTo: `${ORIGIN}/zurueck?code=1` })
  assert.deepEqual(readReply(j(200, { redirect_uri: 'https://elsewhere.example/x' }), ORIGIN), { status: 200 })
  assert.deepEqual(readReply(j(200, { redirect_uri: `http://dienst.example/x` }), ORIGIN), { status: 200 })
  assert.deepEqual(readReply(j(200, { redirect_uri: `https://a:b@dienst.example/x` }), ORIGIN), { status: 200 })
  assert.deepEqual(readReply(j(400, { error: 'invalid_request', did_log_result: 'stale', held_version_id: '2-x', redirect_uri: `${ORIGIN}/x` }), ORIGIN), { status: 400, didLogResult: 'stale', heldVersionId: '2-x' })
  assert.deepEqual(readReply(j(400, { did_log_result: 5, held_version_id: {} }), ORIGIN), { status: 400 })
  // the verdict belongs to the refusal 400 and to no other status
  for (const status of [401, 403, 500, 503, 204]) assert.deepEqual(readReply(j(status, { did_log_result: 'stale', held_version_id: '2-x', redirect_uri: `${ORIGIN}/x` }), ORIGIN), { status })
  assert.deepEqual(readReply({ status: 200, type: 'text/html', text: '<html>' }, ORIGIN), { status: 200 })
  assert.deepEqual(readReply({ status: 200, type: '', text: '[1]' }, ORIGIN), { status: 200 })
  assert.deepEqual(readReply({ status: 200, type: '', text: '{"__proto__":{"redirect_uri":"https://dienst.example/x"}}' }, ORIGIN), { status: 200 })
  assert.deepEqual(readReply({ error: 'timeout' }, ORIGIN), { error: 'timeout' })
  // what is no reply of a transport is the transport's failure, exactly
  for (const bad of [null, undefined, 5, 'x', {}, [], { status: '200', text: '{}' }, { status: 200.5, text: '{}' }, { error: 7 }]) {
    assert.deepEqual(readReply(bad, ORIGIN), { error: 'unreachable' }, JSON.stringify(bad))
  }
  // a status with a body that cannot be used is that status, and nothing from the body
  for (const bare of [{ status: 200 }, { status: 200, text: 5 }, { status: 200, get text () { throw new Error('x') } }]) {
    assert.deepEqual(readReply(bare, ORIGIN), { status: 200 })
  }
})

test('what a transport answers is read once: an answer whose parts change between two readings means one thing, in a reply to a POST and in both fetches of open', async () => {
  /** an object whose member `name` answers the next of `values` at each reading, the last one from then on */
  const shifting = (o, name, values) => { let i = 0; Object.defineProperty(o, name, { enumerable: true, get: () => values[Math.min(i++, values.length - 1)] }); return o }
  const body = JSON.stringify({ redirect_uri: `${ORIGIN}/zurueck`, did_log_result: 'stale' })
  // the status read first decides everything that is handed on
  assert.deepEqual(readReply(shifting({ type: 'application/json', text: body }, 'status', [400, 400, 200, 400, 400]), ORIGIN), { status: 400, didLogResult: 'stale' })
  assert.deepEqual(readReply(shifting({ type: 'application/json', text: body }, 'status', [200, 400]), ORIGIN), { status: 200, returnTo: `${ORIGIN}/zurueck` })
  assert.deepEqual(readReply(shifting({}, 'error', ['timeout', 37]), ORIGIN), { error: 'timeout' })
  assert.deepEqual(readReply(shifting({}, 'error', [37, 'timeout']), ORIGIN), { error: 'unreachable' })
  // through cancel
  const c = await world()
  const { request } = await c.holder.login.open(await c.show())
  c.reply = () => shifting({}, 'error', ['timeout', 37])
  assert.deepEqual((await c.holder.login.cancel(request)).sent, { state: 'started', reply: { error: 'timeout' } })
  // the service's log: a status that reads 500, then 200
  const w = await world()
  const link = await w.show()
  w.log = shifting({ type: 'text/jsonl', text: w.log.text }, 'status', [500, 200])
  assert.deepEqual(await w.holder.login.open(link), { ok: false, reason: 'log-unavailable', detail: 'HTTP 500' })
  // the Request Object: a type that reads as another one, then as the right one
  const m = await world()
  const ml = await m.show()
  const served = m.requests.get(`${ORIGIN}/r/1`)
  m.requests.set(`${ORIGIN}/r/1`, shifting({ status: 200, text: served.text }, 'type', ['text/plain', REQUEST_MEDIA_TYPE]))
  assert.deepEqual(await m.holder.login.open(ml), { ok: false, reason: 'request-unavailable', detail: `served as text/plain, not as ${REQUEST_MEDIA_TYPE}` })
})

test('logins(): the services the person logged into; a holder without login has none of the calls', async () => {
  const first = await service()
  const w = await world({ seed: loggedIn(first) })
  assert.deepEqual(await w.holder.logins(), [{ host: 'dienst.example', service: first.did, identifier: 'did:vh:me', deactivated: false }])
  const plain = await createHolder({ store: heldStore(), keys })
  assert.equal(plain.login, undefined)
  assert.deepEqual(await plain.logins(), [])
  await assert.rejects(w.holder.act('login.cancel', {}, T0, { actId: 'x' }), /unknown command login\.cancel/)
  // the ports of the login, when the holder is built
  const t = { get () {}, post () {} }
  for (const login of [null, {}, { transport: t, now: () => T0 }, { transport: t, now: () => T0, appLink: 'https://w.example/a#x' }, { transport: {}, now: () => T0, appLink: APP }, { transport: { post () {} }, now: () => T0, appLink: APP }, { transport: t, appLink: APP }]) {
    await assert.rejects(createHolder({ store: heldStore(), keys }, { login }), TypeError)
  }
})

test('the gated acts read the verified service themselves: a carry that is not one this library issued, or that names another attempt, throws in apply', async () => {
  const defs = loginGate()
  const state = emptyState(CODEC)
  const svc = await service()
  const good = { service: svc.service, claims: Object.freeze(claims(svc)), attempt: await attemptKey(subtle, serviceOf(svc.service).scid, 's-1') }
  const applied = defs['login.cancel'].apply(state, {}, { attempt: good.attempt, decision: 'cancel' }, good, T0)
  assert.equal(typeof applied.post.url, 'string')
  // the post's own rule: the window of the claims and the time from which the service's log holds
  assert.deepEqual([applied.post.holds(T0), applied.post.holds(T0 + 300_000), applied.post.holds(serviceOf(svc.service).validFrom - 1)], [true, false, false])
  assert.throws(() => defs['login.cancel'].apply(state, {}, { attempt: good.attempt }, { ...good, service: { ...serviceOf(svc.service) } }, T0), TypeError)
  assert.throws(() => defs['login.cancel'].apply(state, {}, { attempt: 'another' }, good, T0), /does not name the attempt/)
  assert.throws(() => defs['login.cancel'].apply(state, {}, { attempt: good.attempt }, { ...good, attempt: '' }, T0), /does not name the attempt/)
  assert.throws(() => defs['login.deactivated'].apply(state, {}, {}, { service: svc.service }, T0), /not deactivated/)
  const gone = await service({ deactivated: true })
  assert.deepEqual(defs['login.deactivated'].apply(state, {}, {}, { service: gone.service }, T0), { ok: false, code: 'service-unknown' })
  // for a service the person logged into: the new state, under the time from which the log holds
  const known = { ...state, logins: loggedIn(await service()).logins }
  const kept = defs['login.deactivated'].apply(known, {}, {}, { service: gone.service }, T0)
  const from = serviceOf(gone.service).validFrom
  assert.deepEqual([kept.state.logins.services[serviceOf(gone.service).scid].deactivated, kept.holds(from), kept.holds(from - 1), kept.post], [true, true, false, undefined])
  // held as deactivated already: refused, so that nothing is written a second time
  assert.deepEqual(defs['login.deactivated'].apply(kept.state, {}, {}, { service: gone.service }, T0), { ok: false, code: 'service-deactivated' })
})
