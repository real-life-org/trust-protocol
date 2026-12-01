// The login on the holder, in drawn orders: several attempts at one service,
// each opened more than once, confirmed, declined, or both; the own profile
// changed in between; the service changing its key or deactivating itself
// between two fetches; a clock that runs forward and back; conflicts and
// commits of unknown outcome; close(). Every read and commit of the store,
// every key of the provider and every signature of such a key, every GET
// and every answer to a POST is a pause the run releases in a drawn order. The transport, the store and
// the key provider only record; everything is judged after the run.
//
//   W1  every POST lies in the window of its request, at both ends, on the
//       clock at the moment of the POST; one with a token in the token's too
//   W2  every POST goes to the redirect_uri of the checked request; at that
//       moment the store holds the service neither as deactivated nor under
//       a head the log the request was checked under does not carry
//   W3  every token names the head of the identifier the store holds at the
//       moment of the POST, is signed by the key of that head, and comes
//       with that identifier's log; name and picture are those the handle
//       showed, each only where the call left it on
//   W4  between any two states the store held one after the other, the
//       slice of the logins goes on (`goesOn`)
//   W5  a service never gets a second identifier
//   W6  at most one POST per attempt, and exactly the call that says
//       `started` sent it
//   W7  the key provider is asked only with a verified service
//   W8  no call throws, but for what the store did (closed, a commit of
//       unknown outcome, conflicts past the bound)
//   W9  no POST after close(), and no commit of a login act begun after it
//   and nothing is kept for a service unless the store wrote the commit of a
//   confirmation: judged on the states the store came to hold, so a commit
//   of unknown outcome counts as what it was, written or lost
//
// What these orders do not reach, by their construction: a second service
// (every attempt is at one SCID and one redirect_uri); two openings that
// both wait for the service's log (an opening begins only once the one
// before it has fetched the log, so that the test knows which log each
// request was checked under); a key provider that answers wrongly (held by
// login-confirm.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHolder, InfraError } from '../dist/index.js'
import { jcs } from '../dist/core.js'
import { fromJsonl, loginKeys, toJsonl, verify, vh } from '../dist/did-log.js'
import { isVerifiedService, jwsRead, jwsVerify, serviceOf, windowHolds, REQUEST_MEDIA_TYPE } from '../dist/login.js'
import { goesOn, refusal } from '../dist/login/state.js'
import { attemptKey } from '../dist/login/holder.js'
import { service, claims, requestObject, NOW_S, ORIGIN } from './login-fixture.mjs'
import { heldStore } from './held-store.mjs'
import { keys, APP, T0, enc, LOG_URL } from './login-world.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const IMAGE = JSON.parse(readFileSync(join(here, '..', '..', 'vectors', 'profile.json'), 'utf8')).inputs.body.image
const tickTurn = () => new Promise((ok) => setImmediate(ok))
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
const FAR = new Date('2100-01-01T00:00:00Z')
const subtle = globalThis.crypto.subtle

test('orders: whatever pauses where, W1 to W9 hold', { timeout: 300_000 }, async () => {
  // one service in three states of its log: as founded, after a key change, deactivated (each log continues the one before)
  const logs = [await service(), await service({ rotated: true }), await service({ deactivated: true })]
  const facts = logs.map((s) => serviceOf(s.service))
  const scid = facts[0].scid
  const outcomes = {}
  const count = (k) => { outcomes[k] = (outcomes[k] ?? 0) + 1 }
  for (let run = 0; run < 400; run++) {
    const where = `run ${run}`
    const r = rng(run + 1)
    const pick = (n) => Math.floor(r() * n)
    const store = heldStore()
    const clock = { now: T0 }
    const world = { closeCalled: false, inWrite: 0, served: 0, opening: null, begunAfterClose: [] }
    const held = []
    const hold = (label) => new Promise((go) => { held.push({ label, go }) })
    const posts = [], keyCalls = [], states = [], opens = [], calls = [], others = []
    const requests = new Map()

    const transport = {
      async get (url) {
        if (url === LOG_URL) {
          // the opens of a run begin one after the other up to this point, so this fetch is the last begun one's
          const mine = world.opening
          const served = world.served
          mine.served = served
          world.opening = null
          await hold('get')
          return { status: 200, type: 'text/jsonl', text: toJsonl(logs[served].log) }
        }
        await hold('get')
        return requests.get(url) ?? { status: 404, type: '', text: '' }
      },
      post (url, body) {
        posts.push({ url, body, at: clock.now, closeCalled: world.closeCalled, stored: store.peek() })
        return hold('reply').then(() => ({ status: 200, type: 'application/json', text: '{}' }))
      },
    }
    const watched = {
      ...keys,
      async loginLogKey (svc, method, role, index) {
        keyCalls.push({ verified: isVerifiedService(svc), scid: isVerifiedService(svc) ? serviceOf(svc).scid : null })
        await hold('key')
        const k = await keys.loginLogKey(svc, method, role, index)
        return { publicKey: k.publicKey, sign: async (bytes) => { await hold('sign'); return k.sign(bytes) } }
      },
    }
    const holder = await createHolder({ store, keys: watched, retry: { commitAttempts: 2 } }, { login: { transport, now: () => clock.now, appLink: APP } })
    assert.equal((await holder.setProfile({ name: 'N0', image: IMAGE }, { when: T0, actId: 'p-0' })).ok, true)
    states.push(store.peek())
    // from here a read and a commit are held before they run, and a commit once more after it wrote
    const inner = store.commit
    store.gate = (what) => hold(what)
    store.commit = async (v, next) => {
      if (world.closeCalled) world.begunAfterClose.push(Object.keys(next.acts).filter((id) => !Object.hasOwn(store.peek().acts, id)))
      // every state the store came to hold, also where the commit then failed in the dark
      const landed = store.commits
      let res
      try { res = await inner(v, next) } finally { if (store.commits !== landed) states.push(store.peek()) }
      world.inWrite++
      try { await hold('written') } finally { world.inWrite-- }
      return res
    }

    // three attempts, each with a window of its own around the start of the run
    const attempts = [1, 2, 3].map((n) => {
      const iat = NOW_S - pick(3)
      return { state: `s-${n}`, uri: `${ORIGIN}/r/${n}`, iat, exp: NOW_S + 2 + pick(25), link: null }
    })
    const pending = []
    const decide = (o, kind, give) => {
      const c = { att: o.att, open: o, kind, give, done: false }
      calls.push(c)
      const p = kind === 'confirm' ? holder.login.confirm(o.result.request, give) : holder.login.cancel(o.result.request)
      p.then((res) => { c.done = true; c.result = res }, (e) => { c.done = true; c.error = e })
    }
    const startOpen = (att) => {
      const o = { att, done: false, served: null }
      // the one opening that has not fetched the service's log yet; only its own fetch or its own end frees the place
      world.opening = o
      opens.push(o)
      ;(async () => {
        // the service signs the request with the key of the log it serves at this moment; a second opening of an
        // attempt may meet another signed form of it
        if (att.link === null || pick(3) === 0) {
          const svc = logs[world.served]
          const c = claims(svc, { state: att.state, nonce: `n-${att.state}`, iat: att.iat, nbf: att.iat, exp: att.exp, client_metadata: { subject_syntax_types_supported: ['did:vh'], client_name: `Dienst ${pick(1000)}` } })
          requests.set(att.uri, { status: 200, type: REQUEST_MEDIA_TYPE, text: await requestObject(svc, c) })
          att.link = `${APP}#client_id=${enc(svc.clientId)}&request_uri=${enc(att.uri)}`
        }
        return holder.login.open(att.link)
      })().then((res) => {
        o.done = true; o.result = res; if (world.opening === o) world.opening = null
        if (!res.ok) { count(`open:${res.reason}`); return }
        count('open:ok')
        // one or two decisions per handle, sometimes the same one twice
        const give = () => ({ name: pick(2) === 0, picture: pick(2) === 0 })
        const first = pick(3) === 0 ? ['cancel'] : ['confirm', give()]
        pending.push(() => decide(o, ...first))
        if (pick(2) === 0) pending.push(() => decide(o, ...(pick(2) === 0 ? first : pick(2) === 0 ? ['cancel'] : ['confirm', give()])))
      }, (e) => { o.done = true; o.error = e; if (world.opening === o) world.opening = null })
    }
    const other = (begin) => { const c = { done: false }; others.push(c); begin().then(() => { c.done = true }, (e) => { c.done = true; c.error = e }) }
    for (const att of attempts) { pending.push({ open: att }); if (pick(2) === 0) pending.push({ open: att }) }
    pending.push(() => other(() => holder.setProfile({ name: 'N1', image: IMAGE }, { when: clock.now, actId: 'p-1' })))
    pending.push(() => other(() => holder.setProfile({ name: 'N1' }, { when: clock.now, actId: 'p-2' })))
    pending.push(() => other(() => holder.tick(clock.now)))

    const closeAt = pick(4) === 0 ? 10 + pick(120) : -1
    // in half of the runs the service changes its key while the attempts are under way
    const rotateAt = pick(2) === 0 ? 10 + pick(80) : -1
    const busy = () => pending.length > 0 || opens.some((o) => !o.done) || calls.some((c) => !c.done) || others.some((c) => !c.done)
    for (let step = 0; step < 1500 && busy(); step++) {
      await tickTurn()
      if (step === rotateAt && world.served === 0) { world.served = 1; continue }
      if (step === closeAt) { world.closeCalled = true; void holder.close(); count('close'); continue }
      const choice = pick(16)
      if (pending.length > 0 && (choice < 3 || held.length === 0)) {
        const i = pick(pending.length)
        const next = pending[i]
        // an opening begins only once the one before it has fetched the service's log
        if (typeof next !== 'function') { if (world.opening !== null) { if (held.length > 0) held.splice(pick(held.length), 1)[0].go(); continue } pending.splice(i, 1); startOpen(next.open); continue }
        pending.splice(i, 1); next(); continue
      }
      if (choice === 3) { clock.now += pick(700); continue }
      if (choice === 4 && pick(3) === 0) { clock.now = Math.max(0, clock.now - pick(1500)); count('clock back'); continue }
      // the service moves on: a key change, a deactivation; or an old copy of its log is served again
      if (choice === 5 && pick(4) === 0) { world.served = pick(5) === 0 ? pick(2) : world.served === 0 ? 1 : pick(4) === 0 ? 2 : world.served; continue }
      if (choice === 6 && pick(8) === 0) { store.plan.push(['conflict', 'throw-landed', 'throw-lost'][pick(3)]); continue }
      if (held.length > 0) held.splice(pick(held.length), 1)[0].go()
    }
    // let everything that still waits run out, by the clock on the wall (signatures end on the platform's schedule)
    for (const until = Date.now() + 20_000; busy() && Date.now() < until;) {
      // one pass over what is left: an opening that has to wait for the one before it stays for the next round
      for (const next of pending.splice(0)) { if (typeof next === 'function') next(); else if (world.opening === null) startOpen(next.open); else pending.push(next) }
      while (held.length > 0) held.shift().go()
      await new Promise((ok) => setTimeout(ok, 1))
    }
    assert.ok(!busy(), `${where}: a call never ended`)

    // W8
    // an open throws only where the commit that keeps a deactivated head failed in the store
    for (const o of opens) {
      if (o.error === undefined) continue
      assert.ok(o.error instanceof InfraError && ['unknown-commit-outcome', 'commit-conflict'].includes(o.error.code) && o.served === 2, `${where}: W8 open threw ${o.error}`)
      count(`open:${o.error.code}`)
    }
    for (const c of calls) {
      if (c.error === undefined) continue
      assert.ok(c.error instanceof InfraError && ['closed', 'unknown-commit-outcome', 'commit-conflict'].includes(c.error.code), `${where}: W8 ${c.kind} threw ${c.error}`)
      count(`${c.kind}:${c.error.code}`)
    }
    // W9: once close() was called, no commit that would write the decision of a login act begins
    assert.deepEqual(world.begunAfterClose.flat().filter((id) => id.startsWith('gated:')), [], `${where}: W9 a commit of a login act began after close()`)
    // W7
    assert.ok(keyCalls.every((k) => k.verified && k.scid === scid), `${where}: W7`)
    // W4, W5
    let identifier = null
    for (let i = 0; i < states.length; i++) {
      if (i > 0) assert.deepEqual(goesOn(states[i - 1].logins, states[i].logins), [], `${where}: W4 at commit ${i}`)
      const s = states[i].logins.services[scid]
      if (s === undefined) { assert.equal(identifier, null, `${where}: W5 a service kept is gone`); continue }
      const did = s.identity.log[0].state.id
      if (identifier === null) identifier = did
      assert.equal(did, identifier, `${where}: W5 a second identifier`)
    }

    for (const p of posts) {
      const form = new URLSearchParams(p.body)
      const att = attempts.find((a) => a.state === form.get('state'))
      const kind = form.has('id_token') ? 'confirm' : 'cancel'
      // W6, per POST: exactly one call of this attempt says it started one, and it is of this kind
      const said = calls.filter((c) => c.att === att && c.result?.ok === true && c.result.sent.state === 'started')
      assert.equal(said.length, 1, `${where}: W6 ${att.state} posted, and ${said.length} calls say so`)
      const call = said[0]
      assert.equal(call.kind, kind, `${where}: W6`)
      count(`${kind}:started`)
      if (call.open.served === 1) count('started under a changed key')
      // W9
      assert.equal(p.closeCalled, false, `${where}: W9 a POST after close()`)
      // W1: the window of the request as the service signed it for this attempt
      const window = { iat: att.iat, nbf: att.iat, exp: att.exp }
      assert.ok(windowHolds(window, p.at), `${where}: W1 ${att.state} posted at ${p.at - T0} ms, window ${att.iat - NOW_S} to ${att.exp - NOW_S} s`)
      // W2
      assert.equal(p.url, `${ORIGIN}/antwort`, `${where}: W2`)
      assert.ok(call.open.served !== null, `${where}: the test knows which log the request of this call was checked under`)
      const checkedUnder = facts[call.open.served]
      assert.equal(refusal(p.stored.logins, checkedUnder), null, `${where}: W2 at the POST the store refuses the log the request was checked under (${call.open.served})`)
      if (kind === 'cancel') { assert.deepEqual([...form.keys()], ['error', 'state']); assert.equal(form.get('error'), 'user_cancelled'); continue }
      // W3
      assert.deepEqual([...form.keys()], ['id_token', 'state', 'did_log'], `${where}: W3`)
      const kept = p.stored.logins.services[scid]
      assert.ok(kept !== undefined, `${where}: W3 a token, and the store holds no identifier`)
      const sent = fromJsonl(form.get('did_log'))
      assert.deepEqual(sent.map(jcs), kept.identity.log.map(jcs), `${where}: W3 the log sent is not the one held`)
      const v = await verify(sent, { profile: vh, now: FAR })
      assert.equal(v.ok, true, `${where}: W3 the log does not verify`)
      const token = jwsRead(form.get('id_token'))
      assert.equal(token.ok, true)
      assert.equal(token.header.kid, `${v.did}?versionId=${v.head.versionId}#key-1`, `${where}: W3 kid`)
      assert.equal((await jwsVerify(form.get('id_token'), loginKeys(v.head.doc)[0].raw)).ok, true, `${where}: W3 signature`)
      const t = token.payload
      assert.deepEqual([t.iss, t.sub, t.aud, t.nonce], [v.did, v.did, logs[0].clientId, `n-${att.state}`], `${where}: W3 claims`)
      // W1, the token's window
      const s = Math.floor(p.at / 1000)
      assert.ok(s >= t.iat && s < t.exp && t.exp - t.iat === 300, `${where}: W1 the token's window: posted at second ${s - NOW_S}, iat ${t.iat - NOW_S}`)
      // W3, name and picture: what the handle showed, where the call left it on
      const shown = call.open.result.request.profile
      assert.deepEqual([t.name, t.picture], [call.give.name ? shown.name : undefined, call.give.picture ? shown.picture : undefined], `${where}: W3 name and picture`)
      if (t.name !== undefined) count('with name')
    }
    // W6: at most one POST per attempt; a call that says it started one has one
    for (const att of attempts) {
      const n = posts.filter((p) => new URLSearchParams(p.body).get('state') === att.state).length
      assert.ok(n <= 1, `${where}: W6 ${n} POSTs for ${att.state}`)
      assert.equal(calls.filter((c) => c.att === att && c.result?.ok === true && c.result.sent.state === 'started').length, n, `${where}: W6 ${att.state}`)
    }
    for (const c of calls) {
      if (c.result === undefined) continue
      if (!c.result.ok) count(`${c.kind}:${c.result.code}`)
      else if (c.result.decided === 'before') count('decided before')
      else if (c.result.sent.state !== 'started') count(`${c.kind}:${c.result.sent.state}:${c.result.sent.why ?? ''}`)
    }
    // nothing is kept for a service the person did not confirm
    // judged on what the store wrote (`states`: every state it came to hold, also one whose commit then failed in
    // the dark), not on what a call was told: a commit of unknown outcome may have been written or lost
    const idOf = new Map()
    for (const att of attempts) idOf.set(`gated:login:attempt:${await attemptKey(subtle, scid, att.state)}`, att)
    const decidedNow = (c) => c.result?.ok === true && c.result.decided === 'now'
    // a call that says it decided has its decision in the journal the store holds
    for (const c of calls.filter(decidedNow)) {
      const id = [...idOf].find(([, att]) => att === c.att)[0]
      assert.ok(Object.hasOwn(store.peek().acts, id), `${where}: ${c.kind} of ${c.att.state} says it decided, and the journal does not hold it`)
    }
    const kept = states.findIndex((st) => st.logins.services[scid] !== undefined)
    if (kept === -1) {
      // no commit ever wrote the service: no confirmation may say it decided, whatever else the calls were told
      assert.equal(calls.some((c) => c.kind === 'confirm' && decidedNow(c)), false, `${where}: a confirmation says it decided, and the store never held the service`)
      assert.equal(Object.keys(store.peek().logins.services).length, 0, `${where}: a service is kept`)
      if (calls.some((c) => c.kind === 'confirm' && c.error?.code === 'unknown-commit-outcome')) count('a confirmation lost in the dark, nothing kept')
    } else {
      // the commit that first kept the service wrote the decision of exactly one attempt, and a confirmation of that
      // attempt was written: its call says so, or ended in the dark. No declining wrote it
      const added = Object.keys(states[kept].acts).filter((id) => !Object.hasOwn(states[kept - 1].acts, id))
      assert.equal(added.length, 1, `${where}: the commit that first kept the service wrote ${added.length} journal entries`)
      const att = idOf.get(added[0])
      assert.ok(att !== undefined, `${where}: the commit that first kept the service is no decision of an attempt (${added[0]})`)
      const mine = calls.filter((c) => c.att === att)
      assert.ok(mine.some((c) => c.kind === 'confirm' && (decidedNow(c) || c.error?.code === 'unknown-commit-outcome')), `${where}: a service is kept, and no confirmation of ${att.state} was written`)
      assert.equal(mine.some((c) => c.kind === 'cancel' && decidedNow(c)), false, `${where}: the service was first kept by an attempt a declining decided`)
      if (!mine.some((c) => c.kind === 'confirm' && decidedNow(c))) count('a confirmation landed in the dark, the service kept')
    }
  }
  if (process.env.ORDERS_OUTCOMES) console.log(JSON.stringify(outcomes))
  // what the orders must reach to mean anything. Outcomes that a run reaches a handful of times (a confirmation
  // refused because the service moved on, a deactivated head kept) are not asked for here: how often they come
  // depends on when the platform's signatures end, and login-confirm.test.mjs and login-holder.test.mjs hold them
  for (const k of ['open:ok', 'open:closed', 'open:request-decided', 'confirm:started', 'cancel:started', 'started under a changed key', 'with name', 'decided before', 'confirm:request-decided', 'cancel:request-decided', 'confirm:profile-changed', 'confirm:outside-window', 'confirm:unknown-commit-outcome', 'confirm:closed', 'a confirmation lost in the dark, nothing kept', 'a confirmation landed in the dark, the service kept', 'close', 'clock back']) {
    assert.ok(outcomes[k] > 0, `the orders reach ${k}: ${JSON.stringify(outcomes)}`)
  }
})
