// rows-per-act-fixture — stocks of many contacts and the acts whose rows are counted over them, each commit measured
// over the logical rows test format (rows-per-act.test.mjs, measure-rows-per-act.mjs).
//
// The stock is that of resume-budget-fixture.mjs: `n` persons met and admitted, real keys, a person on the other side of
// every one of them. No star is on, but where an act says so: what a star sends to every contact is work of a resume, not of the act.
import assert from 'node:assert/strict'
import { diff } from '../dist/rows-diff.js'
import { pathText } from '../dist/rows-cut.js'
import { decodeState, encodeState } from '../dist/codec.js'
import { continuityTestModule } from '../dist/testing.js'
import { actIds, HUB, MED, settle, tapped } from './delta-stock.mjs'
import { ALL, DAY, contactOf, holder, hubKeys, peer, peerKeys, relOf } from './resume-budget-fixture.mjs'
import { LATE, aged, checked, ready, starless } from './tick-budget-fixture.mjs'

export { contactOf, relOf }
const ok = (r, what) => { assert.equal(r.ok, true, `${what}: ${JSON.stringify(r).slice(0, 300)}`); return r }
const ev = (r, type) => (r.events ?? []).filter((e) => e.type === type)

/** The rows of the cut a commit put and deleted, and the bytes and all rows of its request. */
export function rowsOfCommit (c) {
  const changes = diff(c.before, c.next).changes
  const put = changes.flatMap((x) => (x.op === 'put' ? x.rows : [])), del = changes.flatMap((x) => (x.op === 'put' ? [] : [x.path])), stale = changes.reduce((k, x) => k + x.stale.length, 0)
  return { put, del, stale, bytes: c.logical.bytes, rows: c.logical.rows }
}
/** a sum over commits: rows of the cut put and deleted, bytes of the requests, and per tag the rows written */
export function summed (commits) {
  const out = { commits: commits.length, puts: 0, dels: 0, bytes: 0, tags: {} }
  for (const c of commits.map(rowsOfCommit)) {
    out.puts += c.put.length; out.dels += c.stale; out.bytes += c.bytes
    for (const p of [...c.put.map((r) => r.path), ...c.del]) out.tags[p.tag] = (out.tags[p.tag] ?? 0) + 1
  }
  return out
}

const stocks = new Map()
/** no star on, everyone takes messages, and the register holds the own anchor of every tuple, as after its first probe */
async function settled (state) {
  const s = ready(starless(state))
  for (const r of Object.values(s.relationships)) for (const t of r.tuples) s.recognition.anchors[t.ownPairLabel] = (await hubKeys.anchorOf(t.ownPairLabel)).anchor
  return checked(s)
}
/** `n` persons met and admitted */
export const stockOf = (n) => { if (!stocks.has(n)) stocks.set(n, aged({}, { contacts: n }).then(settled)); return stocks.get(n) }
/** the i-th person, who takes messages too */
const person = async (i) => { const P = await peer(i); return holder(ready(await P.read()), 'person/' + i, { keys: peerKeys, budget: ALL }) }
export const WHEN = LATE - 125 * DAY
export async function hub (state, tag) {
  const H = await tapped(HUB, state, tag, { logical: true, keys: hubKeys, modules: [continuityTestModule], engine: { resumeBudget: ALL, tickBudget: ALL } })
  await H.mark()
  return { H, at: actIds(tag) }
}

/** The acts inside the relationship with the person `i`: each returns the commits of the act alone. */
export const INSIDE = {
  async send (s, i) { const { H, at } = await hub(s, 'send'); ok(await H.h.sendMessage(contactOf(i), 'hello', at(WHEN)), 'send'); return H.commits },
  async 'report delivered' (s, i) {
    const { H, at } = await hub(s, 'report'), o = ok(await H.h.sendMessage(contactOf(i), 'hello', at(WHEN)), 'send').outbound[0]
    await H.mark()
    ok(await H.h.report({ digest: o.digest, status: 'delivered', late: false }, WHEN + 1), 'report')
    return H.commits
  },
  async 'receive a message' (s, i) {
    const { H } = await hub(s, 'receive'), P = await person(i)
    const o = ok(await P.h.sendMessage('hub', 'news', { when: WHEN, actId: 'news' }), 'news').outbound[0]
    assert.equal((await H.h.receive(o.envelope, WHEN + 1)).disposition, 'unique')
    return H.commits
  },
  async 'receive an acknowledgement' (s, i) {
    const { H, at } = await hub(s, 'receipt'), P = await person(i), o = ok(await H.h.sendMessage(contactOf(i), 'hello', at(WHEN)), 'send').outbound[0]
    ok(await H.h.report({ digest: o.digest, status: 'accepted' }, WHEN + 1), 'report')
    const got = await P.h.receive(o.envelope, WHEN + 2)
    await H.mark()
    assert.equal((await H.h.receive(got.outbound[0].envelope, WHEN + 3)).disposition, 'unique')
    return H.commits
  },
  async rename (s, i) { const { H, at } = await hub(s, 'rename'); ok(await H.h.rename(contactOf(i), 'Another name', at(WHEN)), 'rename'); return H.commits },
  async 'give trust' (s, i) { const { H, at } = await hub(s, 'trust'); ok(await H.h.trust(contactOf(i), at(WHEN)), 'trust'); return H.commits },
  async 'take trust back' (s, i) {
    const { H, at } = await hub(s, 'untrust')
    ok(await H.h.trust(contactOf(i), at(WHEN)), 'trust')
    await H.mark()
    ok(await H.h.untrust(contactOf(i), at(WHEN + 1)), 'untrust')
    return H.commits
  },
  async 'set a class' (s, i) { const { H, at } = await hub(s, 'class'); ok(await H.h.setClass(contactOf(i), 'star', 'default', at(WHEN)), 'setClass'); return H.commits },
  async 'send what trust owes' (s, i) {
    const { H, at } = await hub(s, 'mapping')
    ok(await H.h.trust(contactOf(i), at(WHEN)), 'trust')
    await H.mark()
    const out = (await H.h.resume(WHEN + 1)).outbound
    assert.equal(out.length, 1)
    return H.commits
  },
}

/** Q shows, the hub scans, all of it settled; what the hub received is noted by type. */
async function meets (H, Q, t, at) {
  const card = ev(ok(await Q.h.show(at(t, { name: 'Q' })), 'show'), 'encounter.shown')[0].card
  const sc = ok(await H.h.scan(card, at(t + 1000, { name: 'Hub' })), 'scan'), bundle = sc.outbound[0]
  ok(await H.h.report({ digest: bundle.digest, status: 'accepted' }, t + 2000), 'report')
  const got = await Q.h.receive(bundle.envelope, t + 2000), prompt = (await Q.h.prompts()).find((p) => p.kind === 'encounter-confirm')
  const d = ok(await Q.h.decide(prompt.id, 'accept', at(t + 3000)), 'decide')
  await settle([H, Q], [...got.outbound, ...d.outbound].map((o) => ({ from: Q, o })), t + 4000)
}
async function stranger (tag, at) {
  const Q = await tapped(2, null, tag, { modules: [continuityTestModule], capture: false })
  ok(await Q.h.foundPersonalCommunity({ name: 'Q' }, at(WHEN)), 'found')
  return Q
}
/** an earlier version's stock: the start of the register still pending, every tuple with the candidates it was opened with */
export function pendingOf (s) {
  const order = s.entryOrder.heads.map((id) => s.relationships[id].tuples[0].ownPairLabel), old = structuredClone(s)
  old.recognition = { phase: 'pending' }
  old.openings = { count: 0, led: {} }
  for (const [i, id] of s.entryOrder.heads.entries()) { const t = old.relationships[id].tuples[0]; t.candidates = order.slice(0, i).sort(); t.priorCandidates = [] }
  return decodeState(encodeState(old))
}

/** The acts that touch more than one relationship, or none. */
export const ACROSS = {
  async 'show the card' (s) { const { H, at } = await hub(s, 'show'); ok(await H.h.show(at(WHEN, { name: 'Hub' })), 'show'); return H.commits },
  async 'show a connection code' (s) { const { H, at } = await hub(s, 'code'); ok(await H.h.sharedConnectShow({ relays: [MED], name: 'Hub', minutes: 10 }, at(WHEN)), 'show'); return H.commits },
  async encounter (s) {
    const { H, at } = await hub(s, 'encounter'), Q = await stranger('q', at)
    await H.mark()
    await meets(H, Q, WHEN + 1000, at)
    return H.commits
  },
  async 'remove the oldest contact' (s) { const { H, at } = await hub(s, 'oldest'); ok(await H.h.depart(contactOf(0), at(WHEN)), 'depart'); return H.commits },
  async 'remove a contact in the middle' (s, n) { const { H, at } = await hub(s, 'middle'); ok(await H.h.depart(contactOf(n >> 1), at(WHEN)), 'depart'); return H.commits },
  async 'remove the newest contact' (s, n) { const { H, at } = await hub(s, 'newest'); ok(await H.h.depart(contactOf(n - 1), at(WHEN)), 'depart'); return H.commits },
  async 'a tick that forgets 5 probes' (s, n) {
    const { H } = await hub(await settled(await aged({ probe: 5 }, { contacts: n })), 'probes')
    await H.h.tick(LATE)
    return H.commits
  },
  async 'the start of the register on an earlier stock' (s) { const { H } = await hub(pendingOf(s), 'start'); await H.h.resume(WHEN); return H.commits.slice(0, 1) },
  async 'remove the oldest contact of an earlier stock' (s) {
    const { H, at } = await hub(pendingOf(s), 'oldest-earlier')
    await H.h.resume(WHEN)
    await H.mark()
    ok(await H.h.depart(contactOf(0), at(WHEN + 1)), 'depart')
    return H.commits
  },
}

/** The same person met again: two tuples in two relationships that become one. The commits of the second meeting at the
 *  hub, by the type of what it received in each (`act` for its own calls). */
export async function again (s) {
  const { H, at } = await hub(s, 'again'), Q = await stranger('q-again', at)
  await meets(H, Q, WHEN + 1000, at)
  await H.mark()
  const receive = H.h.receive, resume = H.h.resume, types = new Map(), by = []
  const note = (r) => { for (const o of r.outbound ?? []) types.set(o.digest, o.type); return r }
  const wrapped = {
    ...H, h: { ...H.h, resume: async (t) => note(await resume(t)), async receive (e, t) {
      const from = H.commits.length, had = await H.snapshot(), r = await receive(e, t), now = await H.snapshot()
      const f = (x) => x.recognition.register.facts, live = (x) => Object.values(x.relationships).filter((q) => q.tuples.length).length
      const kind = live(now) < live(had) ? 'receive a mapping that unites two relationships' : f(now).acknowledged.length > f(had).acknowledged.length ? 'receive the acknowledgement of a mapping' : Object.keys(f(now).probes).length > Object.keys(f(had).probes).length ? 'receive a probe' : null
      if (kind) by.push([kind, H.commits.slice(from)])
      return r
    } },
  }
  let t = WHEN + DAY
  await meets(wrapped, Q, t, at)
  for (let k = 0; k < 3; k++) await settle([wrapped, Q], [], t += 60_000)
  return { all: H.commits, by: Object.fromEntries(by) }
}

/** The texts that name the relationship with each contact: its ids, and every key and anchor of its tuples. */
export function namesOf (s) {
  const out = new Map()
  for (const c of Object.values(s.contacts)) for (const id of c.relIds) out.set(id, [c.id, id, ...s.relationships[id].tuples.flatMap((t) => [t.ownPairLabel, t.rkid, t.counterpartAnchor, t.counterpartKeyAgreement])])
  return out
}
/** The relationships of `s` that a row (a path, or a row with its text) names. */
export function namedBy (names, { path, text = '' }) {
  const said = pathText(path) + text
  return [...names].filter(([, xs]) => xs.some((x) => said.includes(x))).map(([id]) => id)
}
