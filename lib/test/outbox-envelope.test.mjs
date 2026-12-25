// The envelope of a delivered star (codec 17, state.ts ENVELOPE_LEAVES): an outbox item of a star or a group star
// gives up its sealed envelope with the step to `delivered`, and nothing else of it. What is open or failed keeps
// it, and so does every other type of document.
//
// - Nothing a host or a counterpart sees depends on it: drawn orders of sending, answers, late answers, reports,
//   give-ups, retention, repeats and reopenings are run on the library and on the same library whose store puts
//   the envelopes back, over the one-value store and over the logical rows. Every answer is compared, and the states
//   but for those envelopes.
// - What needs the item after its delivery (the star's completion, a late acknowledgement, its retention) needs the
//   digest and the item, not the envelope.
// - An envelope that is not there is never handed out: a delivered item is no candidate at any place that hands
//   out, and an open item without its envelope, which the codec refuses, stops each of these places with an error.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CODEC, VALIDATORS, decodeState, encodeState } from '../dist/codec.js'
import { oneValue } from '../dist/engine-persistence.js'
import { createHolderOn } from '../dist/holder-api.js'
import { stateViolations, transitionViolations } from '../dist/invariants.js'
import { ENVELOPE_LEAVES, envelopeMayBeAbsent, outboxEnvelope, triasOf } from '../dist/state.js'
import { STAR_TYPE, canComplete } from '../dist/trust/star.js'
import { GROUP_STAR_TYPE } from '../dist/trust/group-star.js'
import { jcs } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { NOTE } from './pair-fixture.mjs'
import { fixedEntropy } from './delta-stock.mjs'
import { DAY, HOUR, admit, contactOf, differs, draws, hubKeys, relOf, stock } from './resume-budget-fixture.mjs'
import { inlined } from './views-form.mjs'
import { GSTAR, STAR, bytes, hub, isStar, person, sendModule, trimmed } from './outbox-envelope-fixture.mjs'

const T = { timeout: 600_000 }
const PEERS = 3
const same = (a, b, what) => { const d = differs(jcs(a), jcs(b)); assert.equal(d, null, `${what}: ${d}`) }
const clone = (x) => structuredClone(x)
const statuses = (it) => it.history.map((h) => h.status)
/** the items of a state that have no envelope */
const bare = (s) => Object.entries(s.outbox).filter(([, it]) => it.envelope === undefined).map(([d]) => d)

test('the types that give up their envelope are the star and the group star, and only a delivered one may stand without it', () => {
  assert.deepEqual([...ENVELOPE_LEAVES].sort(), [GROUP_STAR_TYPE, STAR_TYPE].sort())
  const it = (type, ...steps) => ({ type, history: steps.map((status) => ({ status })) })
  for (const [item, may] of [
    [it(STAR, 'submitted'), false], [it(STAR, 'submitted', 'awaiting-transport'), false], [it(STAR, 'submitted', 'accepted'), false], [it(STAR, 'submitted', 'failed'), false],
    [it(STAR, 'submitted', 'delivered'), true], [it(GSTAR, 'submitted', 'failed', 'delivered'), true], [it(NOTE, 'submitted', 'delivered'), false],
  ]) assert.equal(envelopeMayBeAbsent(item), may, `${item.type} ${statuses(item)}`)
})

// ── the items, one status at a time ────────────────────────────────────

/** a hub with `n` contacts, its first stars and group stars handed out */
async function sent (tag, { n = 2, modules = [sendModule()], ...o } = {}) {
  const st = await stock(n, { open: 0 })
  const H = await hub(st.state, tag, { modules, ...o })
  const out = (await H.h.resume(st.when)).outbound.filter((d) => isStar(d.type))
  assert.equal(out.length, 2 * n, 'a star and a group star for each contact')
  return { H, out, t: st.when, st }
}

test('submitted, awaiting transport, accepted, held and failed keep the envelope as it was; delivered gives it up and keeps every other member; delivered after failed gives it up too', T, async () => {
  for (const type of [STAR, GSTAR]) {
    const { H, out, t } = await sent('status/' + type, { n: 5 })
    const d = out.filter((o) => o.type === type)
    const reports = [
      [{ status: 'awaiting-transport', reason: 'offline' }], [{ status: 'accepted' }], [{ status: 'accepted', held: true }], [{ status: 'failed', reason: 'unroutable' }],
      [{ status: 'accepted' }, { status: 'delivered', late: false }],
    ]
    const first = (await H.read()).outbox
    for (const [i, rs] of reports.entries()) for (const r of rs) await H.h.report({ digest: d[i].digest, ...r }, t + 1)
    const s = await H.read()
    for (const [i, rs] of reports.entries()) {
      const was = first[d[i].digest], it = s.outbox[d[i].digest]
      const { nextAttemptAt: _a, history: _h, envelope, ...rest } = was
      const { nextAttemptAt: _b, history, envelope: now, ...left } = it
      same(left, rest, `${type} ${JSON.stringify(rs)}: the other members`)
      assert.equal(history.length, 1 + rs.length)
      if (i < 4) same(now, envelope, `${type} ${JSON.stringify(rs)}: the envelope`)
      else assert.equal(Object.hasOwn(it, 'envelope'), false, `${type} delivered: the member is not there`)
    }
    // the failed one is acknowledged late
    const back = await (await person(3)).receive(d[3].envelope, t + 2)
    const late = await H.h.receive(back.outbound.find((o) => o.type.includes('delivery-ack')).envelope, t + 3)
    assert.deepEqual(late.events.map((e) => [e.type, e.status, e.late]), [['delivery.status', 'delivered', true]])
    assert.equal(Object.hasOwn((await H.read()).outbox[d[3].digest], 'envelope'), false, `${type}: delivered late, without its envelope`)
  }
})

test('every other type keeps its envelope with its delivery, by an acknowledgement and by a report', T, async () => {
  const { H, t } = await sent('note', { n: 2 })
  const P = await person(0)
  const sends = []
  for (const i of [0, 1]) sends.push((await H.h.act('doc.send', { type: NOTE, rel: relOf(i), text: 'n' + i }, t + 1, { actId: 'n' + i })).outbound[0])
  for (const o of (await P.receive(sends[0].envelope, t + 2)).outbound) await H.h.receive(o.envelope, t + 3)
  await H.h.report({ digest: sends[1].digest, status: 'delivered', late: false }, t + 3)
  const s = await H.read()
  for (const o of sends) {
    assert.equal(triasOf(s.outbox[o.digest]), 'delivered')
    same(s.outbox[o.digest].envelope, o.envelope, 'the envelope of a note')
  }
})

test('an item delivered before (its envelope beside it) stays as it is: under ticks, resumes, reports, another acknowledgement and a reopening, until the retention takes it; and beside it a star delivered now has none', T, async () => {
  const st = await stock(2, { open: 0 })
  const K = await hub(st.state, 'before', { kept: true })
  const t = st.when, P = await person(0), Q = await person(1)
  const out = (await K.h.resume(t)).outbound
  const [mine, other] = [out.find((o) => o.type === STAR && o.recipient.contactId === contactOf(0)), out.find((o) => o.type === STAR && o.recipient.contactId === contactOf(1))]
  const ack = (await P.receive(mine.envelope, t + 1)).outbound[0]
  await K.h.receive(ack.envelope, t + 2)
  const before = await K.read(), old = before.outbox[mine.digest]
  assert.equal(triasOf(old), 'delivered'); same(old.envelope, mine.envelope, 'the stock of before')
  assert.equal(encodeState(decodeState(encodeState(before))), encodeState(before), 'a state the codec takes')
  const H = await hub(clone(before), 'now')
  await H.h.tick(t + 3); await H.h.resume(t + 4)
  await H.h.report({ digest: mine.digest, status: 'delivered', late: false }, t + 5)
  await H.h.report({ digest: mine.digest, status: 'failed', reason: 'unroutable' }, t + 5)
  await H.h.receive(ack.envelope, t + 6)
  await H.h.receive((await Q.receive(other.envelope, t + 7)).outbound[0].envelope, t + 8)
  await H.reopen(); await H.h.tick(t + 9)
  const s = await H.read()
  same(s.outbox[mine.digest], old, 'the item delivered before')
  assert.deepEqual([triasOf(s.outbox[other.digest]), Object.hasOwn(s.outbox[other.digest], 'envelope')], ['delivered', false])
  await H.h.tick(t + 91 * DAY)
  const end = await H.read()
  assert.deepEqual([Object.hasOwn(end.outbox, mine.digest), Object.hasOwn(end.outbox, other.digest)], [false, false], 'the retention takes both')
})

// ── what needs the item after its delivery ─────────────────────────────

test('the star\'s completion needs the digest and the item: reported delivered it has no envelope and the salt is in flight still, no star is sent anew, a tick keeps the salt, and the late acknowledgement completes it', T, async () => {
  const { H, out, t } = await sent('complete', { n: 1 })
  const star = out.find((o) => o.type === STAR), P = await person(0)
  const ack = (await P.receive(star.envelope, t + 1)).outbound[0]
  await H.h.report({ digest: star.digest, status: 'delivered', late: false }, t + 2)
  const side = async () => (await H.read()).relationships[relOf(0)].tuples[0].starOut
  assert.deepEqual(bare(await H.read()), [star.digest])
  assert.deepEqual([(await side()).hwm, Object.keys((await side()).inflight)], ['0', ['1']], 'a report completes nothing (5660)')
  assert.equal(canComplete(await H.read(), (await side()).inflight[1]), true)
  // (the same salt with its item gone, or failed, cannot)
  const s = clone(await H.read())
  s.outbox[star.digest].history.push({ status: 'failed', at: t, reason: 'unroutable' })
  assert.equal(canComplete(s, (await side()).inflight[1]), false)
  delete s.outbox[star.digest]
  assert.equal(canComplete(s, (await side()).inflight[1]), false)
  // no new salt while it can complete, and the tick keeps it: canComplete and retainedInflight, through the holder
  assert.deepEqual((await H.h.resume(t + HOUR)).outbound.filter((o) => o.type === STAR), [])
  await H.h.tick(t + 8 * DAY)
  assert.deepEqual([(await side()).lastSalt, Object.keys((await side()).inflight)], ['1', ['1']])
  await H.h.receive(ack.envelope, t + 9 * DAY)
  assert.deepEqual([(await side()).hwm, (await side()).inflight], ['1', {}], 'completed by the acknowledgement')
  assert.deepEqual(bare(await H.read()), [star.digest])
})

test('a report on a delivered document, one with `resend` too, changes nothing and has nothing sent again: no resume, no transport entry and no answerable entry names it, and an entry issued before its delivery goes no more', T, async () => {
  const { H, out, t } = await sent('resend', { n: 1 })
  const star = out.find((o) => o.type === STAR), P = await person(0)
  const entry = (await H.h.pendingTransport(t)).entries.find((e) => e.digest === star.digest)
  assert.equal(await H.h.mayHandOver(entry, t), true)
  await H.h.receive((await P.receive(star.envelope, t + 1)).outbound[0].envelope, t + 2)
  const was = (await H.read()).outbox
  const reports = [{ status: 'awaiting-transport', reason: 'offline' }, { status: 'accepted' }, { status: 'accepted', held: true }, { status: 'delivered', late: false }, { status: 'delivered', late: true }, { status: 'failed', reason: 'unroutable' }, { status: 'failed', reason: 'rejected-by-receiver', code: 'taskFailed' }]
  for (const r of reports) {
    for (const resend of [undefined, 1, 2]) {
      const x = await H.h.report({ digest: star.digest, ...r, ...(resend ? { resend } : {}) }, t + 3)
      assert.deepEqual([x.ok, x.outbound, x.events], [true, [], []], JSON.stringify([r, resend]))
    }
  }
  same((await H.read()).outbox, was, 'the outbox after the reports')
  let started = 0
  assert.equal(await H.h.mayHandOver(entry, t + 4), false)
  assert.equal(await H.h.handOver(entry, t + 4, () => { started++; return true }), false)
  assert.equal(started, 0)
  // every retry of what is open comes due in these times, and its give-up; the delivered star comes with none of them
  let seen = 0
  for (const w of [HOUR, DAY, 3 * DAY, 8 * DAY, 20 * DAY]) {
    const again = (await H.h.resume(t + w)).outbound, p = await H.h.pendingTransport(t + w)
    seen += again.length
    assert.deepEqual([...again, ...p.entries, ...p.answerable].filter((o) => o.digest === star.digest), [], `after ${w} ms`)
    for (const o of [...again, ...p.entries, ...p.answerable]) assert.equal(typeof o.envelope.ciphertext, 'string')
  }
  assert.ok(seen > 0, 'something was sent again')
})

test('a repeated act whose document is a delivered star hands out what is live alone and gives the same state and events; replay says it is live no more; the journal keeps its item until both leave', T, async () => {
  for (const rows of [false, true]) {
    const run = async (kept) => {
      const st = await stock(2, { open: 0 })
      const H = await hub(st.state, 'repeat', { rows, kept, modules: [sendModule()] }), t = st.when, said = []
      const inp = { type: STAR, rel: relOf(0), text: 'x' }
      const first = await H.h.act('doc.send', inp, t, { actId: 'k' })
      assert.equal(first.outbound.length, 1)
      const again = await H.h.act('doc.send', inp, t + 1, { actId: 'k' })
      same(again.outbound[0].envelope, first.outbound[0].envelope, 'while it is open, byte for byte')
      await H.h.report({ digest: first.outbound[0].digest, status: 'delivered', late: false }, t + 2)
      const s = await H.read()
      assert.equal(bare(s).length, kept ? 0 : 1)
      for (const reopen of [false, true]) {
        if (reopen) await H.reopen()
        const x = await H.h.act('doc.send', inp, t + 3, { actId: 'k' })
        assert.deepEqual([x.ok, x.outbound], [true, []]); same(x.events, first.events, 'the events of the act')
        const r = await H.h.replay('k', t + 3)
        assert.deepEqual(r.result.outbound, [{ digest: first.outbound[0].digest, live: false }])
        said.push(x, r)
      }
      same(await H.read(), s, 'the state after the repeats')
      await H.h.tick(t + 89 * DAY); assert.equal(Object.keys((await H.read()).acts).length, 1)
      await H.h.tick(t + 91 * DAY); assert.deepEqual([Object.keys((await H.read()).acts), Object.keys((await H.read()).outbox)], [[], []])
      return { said, s: trimmed(s) }
    }
    same(await run(false), await run(true), `rows ${rows}: with the envelopes and without them`)
  }
})

// ── an envelope that is not there is never handed out ──────────────────

/** a hub over one value whose reads, once `blind(digest)` was said, give the stored state with the envelope of that
 *  open item gone: a state the codec refuses, so no store can hold it */
async function doctored (tag, { n = 1 } = {}) {
  const st = await stock(n, { open: 0 }), store = new InMemoryStore()
  await store.commit(null, st.state)
  let gone = null
  const persistence = () => {
    const p = oneValue(store)
    return {
      read: async (known) => {
        if (gone === null) return p.read(known)
        const r = await p.read(null)
        return { hit: false, version: r.version, admitted: () => { const s = clone(r.admitted()); delete s.outbox[gone].envelope; return s } }
      },
      open: () => p.open(), settle: (u, read) => p.settle(u, read), prepareWrite: (v, c) => p.prepareWrite(v, c), admit: (b, x) => p.admit(b, x),
    }
  }
  const h = await createHolderOn(persistence, { keys: hubKeys, entropy: fixedEntropy(tag) }, { modules: [sendModule()] })
  return { h, t: st.when, blind: (d) => { gone = d } }
}

test('each place that hands out an envelope stops with an error where an open item has none: the retry of a resume, the transport entries, the gate, the answerable entries, the repeat of an act', T, async () => {
  const NONE = /has no envelope any more and is never handed out/
  assert.throws(() => outboxEnvelope('u1', { type: STAR, history: [] }), NONE)
  const starOf = async (x) => (await x.h.resume(x.t)).outbound.find((o) => o.type === STAR).digest
  const a = await doctored('retry'); a.blind(await starOf(a))
  await assert.rejects(a.h.resume(a.t + HOUR), NONE, 'the retry')
  const b = await doctored('entries'); b.blind(await starOf(b))
  await assert.rejects(b.h.pendingTransport(b.t + 1), NONE, 'the transport entries')
  const c = await doctored('gate'), d = await starOf(c)
  const entry = (await c.h.pendingTransport(c.t)).entries.find((e) => e.digest === d)
  c.blind(d)
  await assert.rejects(c.h.mayHandOver(entry, c.t + 1), NONE, 'the gate')
  await assert.rejects(c.h.handOver(entry, c.t + 1, () => true), NONE, 'the hand-over')
  const e = await doctored('answerable'), f = await starOf(e)
  await e.h.report({ digest: f, status: 'accepted' }, e.t + 1)
  assert.deepEqual((await e.h.pendingTransport(e.t + 1)).answerable.map((x) => x.digest), [f])
  e.blind(f)
  await assert.rejects(e.h.pendingTransport(e.t + 1), NONE, 'the answerable entries')
  const g = await doctored('repeat'), inp = { type: STAR, rel: relOf(0), text: 'x' }
  g.blind((await g.h.act('doc.send', inp, g.t, { actId: 'k' })).outbound[0].digest)
  await assert.rejects(g.h.act('doc.send', inp, g.t + 1, { actId: 'k' }), NONE, 'the repeat of an act')
})

test('engine.ts reads an outbox item\'s envelope through outboxEnvelope alone: its import and four places', () => {
  const src = readFileSync(new URL('../src/engine.ts', import.meta.url), 'utf8')
  assert.equal(/\bit\.envelope\b|\bitem\.envelope\b|outbox\[[^\]]+\]\.envelope/.test(src), false)
  assert.equal(src.match(/\boutboxEnvelope\b/g).length, 5)
})

// ── the codec and the invariants ───────────────────────────────────────

/** a state with a star in each status and a delivered note */
async function mixed () {
  const { H, out, t } = await sent('mixed', { n: 5 })
  const stars = out.filter((o) => o.type === STAR)
  await H.h.report({ digest: stars[1].digest, status: 'accepted' }, t + 1)
  await H.h.report({ digest: stars[2].digest, status: 'failed', reason: 'unroutable' }, t + 1)
  await H.h.report({ digest: stars[3].digest, status: 'delivered', late: false }, t + 1)
  const note = (await H.h.act('doc.send', { type: NOTE, rel: relOf(0), text: 'n' }, t + 1, { actId: 'n' })).outbound[0]
  await H.h.report({ digest: note.digest, status: 'delivered', late: false }, t + 2)
  const at = { submitted: stars[0].digest, accepted: stars[1].digest, failed: stars[2].digest, delivered: stars[3].digest, note: note.digest }
  return { s: await H.read(), at, envelope: stars[3].envelope }
}

test('the codec: a delivered star without its envelope reads and writes back byte for byte; with it, as an item of before, too; an absent or a partial envelope is refused everywhere else, with its path; codec 16 refuses an absent one at a delivered star', T, async () => {
  const { s, at, envelope } = await mixed()
  assert.deepEqual(bare(s), [at.delivered])
  assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s))
  const edit = (f) => { const x = clone(s); f(x.outbox); return x }
  const whole = edit((o) => { o[at.delivered].envelope = envelope })
  assert.equal(encodeState(decodeState(encodeState(whole))), encodeState(whole))
  const refused = (x, d, member, why) => {
    for (const [how, f] of [['decode', () => decodeState(clone(x))], ['encode', () => encodeState(clone(x))]]) {
      assert.throws(f, (e) => { assert.deepEqual([e.code, e.path], ['shape', `$.outbox.${d}.envelope${member}`], `${why}, ${how}`); return true }, `${why}, ${how}`)
    }
  }
  for (const k of ['submitted', 'accepted', 'failed', 'note']) refused(edit((o) => { delete o[at[k]].envelope }), at[k], '', `${k} without an envelope`)
  // no step after a delivery opens an item again; one that did would need its envelope
  refused(edit((o) => { o[at.delivered].history.push({ status: 'accepted', at: s.lastWhen }) }), at.delivered, '', 'accepted after delivered')
  for (const k of ['submitted', 'delivered', 'note']) {
    for (const m of ['rkid', 'epk', 'nonce', 'ciphertext']) {
      refused(edit((o) => { o[at[k]].envelope = clone(envelope); o[at[k]].envelope.rkid = o[at[k]].recipient.keyAgreement; delete o[at[k]].envelope[m] }), at[k], '.' + m, `${k}: no ${m}`)
    }
    refused(edit((o) => { o[at[k]].envelope = { epk: envelope.epk, rkid: o[at[k]].recipient.keyAgreement } }), at[k], '.nonce', `${k}: one member of three`)
    refused(edit((o) => { o[at[k]].envelope = null }), at[k], '', `${k}: null`)
  }
  // codec 16 has it always
  const v16 = JSON.parse(readFileSync(new URL('./fixtures/state-v16.json', import.meta.url), 'utf8'))
  const d = Object.keys(v16.outbox).find((k) => v16.outbox[k].type === STAR && triasOf(v16.outbox[k]) === 'delivered')
  VALIDATORS[16](v16)
  delete v16.outbox[d].envelope
  assert.throws(() => VALIDATORS[16](v16), (e) => e.path === `$.outbox.${d}.envelope`)
})

test('an envelope that is there is judged as codec 16 judged it: every defect of it has the same answer under both codecs, at a star and at another type, open and delivered; a stock of codec 16 with an empty member loads, writes back and is run on', T, async () => {
  const v16 = JSON.parse(readFileSync(new URL('./fixtures/state-v16.json', import.meta.url), 'utf8'))
  const v17 = JSON.parse(encodeState(decodeState(clone(v16))))
  const said = (n, x) => { try { VALIDATORS[n](x); return null } catch (e) { return [e.code, e.path, e.message] } }
  const pick = (f) => { const d = Object.keys(v16.outbox).find((k) => f(v16.outbox[k])); assert.ok(d); return d }
  const delivered = (it) => triasOf(it) === 'delivered'
  const at = [pick((it) => it.type === STAR && delivered(it)), pick((it) => it.type === GSTAR && delivered(it)), pick((it) => !isStar(it.type) && delivered(it))]
  const members = ['rkid', 'epk', 'nonce', 'ciphertext']
  const defects = [
    ['none', () => {}, true], ['null', (o) => { o.envelope = null }, false], ['a text', (o) => { o.envelope = 'x' }, false], ['no member', (o) => { o.envelope = {} }, false],
    ['a member more', (o) => { o.envelope.more = 1 }, false], ['another recipient', (o) => { o.envelope.rkid += 'x' }, false],
    ...members.flatMap((m) => [[`no ${m}`, (o) => { delete o.envelope[m] }, false], [`${m} a number`, (o) => { o.envelope[m] = 1 }, false], [`${m} empty`, (o) => { o.envelope[m] = '' }, m !== 'rkid']]),
  ]
  const open = (o) => { o.history = [o.history[0]]; delete o.adopted }
  for (const d of at) for (const status of ['delivered', 'open']) for (const [what, f, ok] of defects) {
    const [a, b] = [[16, v16], [17, v17]].map(([n, base]) => { const x = clone(base); if (status === 'open') open(x.outbox[d]); f(x.outbox[d]); return said(n, x) })
    assert.deepEqual(b, a, `${v16.outbox[d].type}, ${status}: ${what}`)
    assert.equal(a === null, ok, `${v16.outbox[d].type}, ${status}: ${what}: ${a}`)
  }
  // the stock itself: such an item in it, decoded through the migration and held open
  const { state, when } = await stock(1, { open: 0 })
  const old = { ...inlined(clone(state)), codec: 16 }
  const item = { type: NOTE, threadId: 'th', recipient: { contactId: contactOf(0), rkid: 'r', keyAgreement: 'k' }, envelope: { rkid: 'k', epk: '', nonce: '', ciphertext: '' }, attempt: 1, history: [{ status: 'submitted', at: when - 1, attempt: 1 }, { status: 'delivered', at: when - 1, late: false }] }
  old.outbox = { ...old.outbox, 'uEiEmpty': item, 'uEiEmptyStar': { ...clone(item), type: STAR } }
  const s = decodeState(JSON.stringify(old))
  same([s.outbox.uEiEmpty, s.outbox.uEiEmptyStar], [item, { ...item, type: STAR }], 'as they were')
  assert.equal(encodeState(decodeState(encodeState(s))), encodeState(s))
  const H = await hub(s, 'empty')
  await H.h.resume(when); await H.h.tick(when + 1)
  same((await H.read()).outbox.uEiEmpty, item, 'after a resume and a tick')
})

test('an adopted star goes the same way: open and given up it keeps its envelope, delivered by an acknowledgement, late too, it has none; no report delivers it, and nothing hands it out', T, async () => {
  for (const type of [STAR, GSTAR]) for (const late of [false, true]) {
    const { H: H0, out, t } = await sent(`adopted/${type}/${late}`, { n: 1 })
    const o = out.find((x) => x.type === type), s = clone(await H0.read())
    // the item as a state before codec 13 may hold it: another device of the person handed it out
    const { nextAttemptAt: _n, ...it } = s.outbox[o.digest]
    s.outbox[o.digest] = { ...it, adopted: true }
    s.own.legacy = [o.digest]
    const H = await hub(s, 'after')
    const mine = async () => (await H.read()).outbox[o.digest]
    const at = late ? t + 40 * DAY : t + HOUR
    const r = await H.h.resume(at)
    assert.equal(r.outbound.some((x) => x.digest === o.digest), false)
    same((await mine()).envelope, it.envelope, 'open or given up: the envelope')
    assert.deepEqual(statuses(await mine()), late ? ['submitted', 'failed'] : ['submitted'])
    assert.deepEqual(await H.h.report({ digest: o.digest, status: 'delivered', late: false }, at), { ok: false, code: 'unknown-digest' })
    same((await mine()).envelope, it.envelope, 'after the report')
    const ack = (await (await person(0)).receive(o.envelope, t + 1)).outbound.find((x) => x.type.includes('delivery-ack'))
    assert.deepEqual((await H.h.receive(ack.envelope, at + 1)).events.map((e) => [e.type, e.status, e.late]), [['delivery.status', 'delivered', late]])
    const end = await mine()
    assert.deepEqual([Object.hasOwn(end, 'envelope'), end.adopted, end.history.at(-1)], [false, true, { status: 'delivered', at: at + 1, late }])
    const p = await H.h.pendingTransport(at + 2)
    assert.equal([...p.entries, ...p.answerable].some((x) => x.digest === o.digest), false)
    const now = encodeState(await H.read())
    assert.equal(encodeState(decodeState(now)), now)
  }
})

test('states of codec 16 load, their delivered stars with the envelopes they have', () => {
  let n = 0
  for (const f of ['', '-open', '-register', '-transport', '-recognition']) {
    const text = readFileSync(new URL(`./fixtures/state-v16${f}.json`, import.meta.url), 'utf8'), raw = JSON.parse(text), s = decodeState(text)
    assert.equal(s.codec, CODEC)
    same(s.outbox, raw.outbox, `state-v16${f}.json: the outbox`)
    n += Object.values(s.outbox).filter((it) => isStar(it.type) && triasOf(it) === 'delivered' && it.envelope !== undefined).length
  }
  assert.ok(n > 0, 'delivered stars with their envelopes')
})

test('the invariants: an envelope leaves with the delivery of a star, there always, and nowhere else', T, async () => {
  const { s, at, envelope } = await mixed()
  const outbox = (x) => x.filter((v) => v.invariant === 'outbox').map((v) => v.detail)
  assert.deepEqual(outbox(stateViolations(s)), [])
  const next = (f) => { const x = clone(s); f(x.outbox); return x }
  const step = (o, d, h) => { o[d].history.push(h); delete o[d].nextAttemptAt }
  const go = (f) => outbox(transitionViolations(s, next(f), { kind: 'report' }))
  const when = s.lastWhen
  for (const k of ['submitted', 'accepted', 'failed']) {
    assert.deepEqual(outbox(stateViolations(next((o) => { delete o[at[k]].envelope }))), [`${at[k]}: ${k}, and it has no envelope`])
    assert.deepEqual(go((o) => { delete o[at[k]].envelope }), [`${at[k]}: its envelope left without its delivery`])
    assert.deepEqual(go((o) => { o[at[k]].envelope.epk += 'x' }), [`${at[k]}: its envelope changed`])
    assert.deepEqual(go((o) => { step(o, at[k], { status: 'delivered', at: when, late: k === 'failed' }) }), [`${at[k]}: delivered, and its envelope stayed`])
    assert.deepEqual(go((o) => { step(o, at[k], { status: 'delivered', at: when, late: k === 'failed' }); delete o[at[k]].envelope }), [])
  }
  assert.deepEqual(go((o) => { step(o, at.submitted, { status: 'accepted', at: when }); delete o[at.submitted].envelope }), [`${at.submitted}: its envelope left without its delivery`])
  assert.deepEqual(go((o) => { delete o[at.note].envelope }), [`${at.note}: its envelope left without its delivery`])
  assert.deepEqual(outbox(stateViolations(next((o) => { delete o[at.note].envelope }))), [`${at.note}: delivered, and it has no envelope`])
  assert.deepEqual(go((o) => { o[at.delivered].envelope = envelope }), [`${at.delivered}: its envelope changed`])
  // an item delivered before keeps what it has
  const old = next((o) => { o[at.delivered].envelope = envelope })
  assert.deepEqual([outbox(stateViolations(old)), outbox(transitionViolations(old, old, { kind: 'tick' }))], [[], []])
  assert.deepEqual(outbox(transitionViolations(old, s, { kind: 'tick' })), [`${at.delivered}: its envelope left without its delivery`])
})

// ── drawn orders ───────────────────────────────────────────────────────

const RUNS = Number(process.env.OUTBOX_RUNS ?? 36), STEPS = 45
const OPS = ['resume', 'resume', 'resume', 'toPeer', 'toPeer', 'toPeer', 'toPeer', 'toPeer', 'toHub', 'toHub', 'toHub', 'toHub', 'toHub', 'report', 'report', 'report', 'tick', 'hours', 'hours', 'days', 'far', 'changed', 'changed', 'act', 'act', 'act', 'repeat', 'pending', 'pending', 'hand', 'status', 'peerSends', 'views', 'reopen']
const seen = {}
const note = (k, n = 1) => { seen[k] = (seen[k] ?? 0) + n }

/** one drawn order on one hub: every answer, and after every step the state but for the envelopes a delivered star
 *  may have; `most`: the largest outbox */
async function play (seed, start, o) {
  const pick = draws(seed), of = (xs) => xs[pick(xs.length)]
  const H = await hub(start.state, `run/${seed}`, { ...o, modules: [sendModule()] })
  const people = []
  for (let i = 0; i < PEERS; i++) people.push(await person(i))
  const trace = [], docs = [], acks = [], back = [], entries = [], ids = []
  let t = start.when, left = start.n, most = 0
  const say = (op, x) => { trace.push([op, x === undefined ? null : JSON.parse(JSON.stringify(x))]); return x }
  const guard = async (op, f) => { try { return say(op, await f()) } catch (e) { say(op, `${e.name}: ${e.message}`) } }
  const file = (out) => { for (const d of out ?? []) (d.type.includes('delivery-ack') ? back : docs).push(d) }
  for (let k = 0; k < STEPS; k++) {
    const op = k === 0 ? 'resume' : of(OPS)
    if (op === 'resume') file((await guard(op, () => H.h.resume(t)))?.outbound)
    else if (op === 'toPeer' || op === 'peerSends') {
      if (op === 'peerSends') {
        const i = pick(PEERS)
        for (const d of (await people[i].resume(t)).outbound) acks.push(d)
        continue
      }
      const near = docs.filter((d) => Number(d.recipient.contactId.slice(1)) < PEERS)
      if (!near.length) continue
      const d = pick(2) ? of(near) : near.at(-1), r = await people[Number(d.recipient.contactId.slice(1))].receive(d.envelope, t)
      say(op, r); acks.push(...(r.outbound ?? []))
    } else if (op === 'toHub') { if (acks.length) file((await guard(op, () => H.h.receive(of(acks).envelope, t)))?.outbound) } else if (op === 'report') {
      const all = [...docs, ...docs, ...back]
      if (!all.length) continue
      const d = of(all), r = of([{ status: 'accepted' }, { status: 'accepted' }, { status: 'accepted', held: true }, { status: 'delivered', late: false }, { status: 'failed', reason: 'unroutable' }, { status: 'failed', reason: 'rejected-by-receiver', code: 'taskFailed' }, { status: 'awaiting-transport', reason: 'offline' }])
      const resend = pick(3) === 0 ? { resend: 1 + pick(2) } : {}
      await guard(op, () => H.h.report({ digest: d.digest, ...r, ...resend }, t))
    } else if (op === 'tick') await guard(op, () => H.h.tick(t))
    else if (op === 'hours') t += pick(20 * HOUR)
    else if (op === 'days') t += pick(8 * DAY)
    else if (op === 'far') t += pick(5) === 0 ? 60 * DAY + pick(60 * DAY) : pick(3 * DAY)
    else if (op === 'changed') {
      // the view changes: a contact nobody plays leaves, or gets another setting; or a group is founded
      if (left > PEERS && pick(2)) { const c = contactOf(--left); await guard(op, () => H.h.depart(c, { when: t, actId: 'd' + k })) } else await guard(op, () => H.h.foundGroup({ name: 'g' + k }, { when: t, actId: 'g' + k }))
    } else if (op === 'act') {
      const inp = { type: of([STAR, GSTAR, NOTE]), rel: relOf(pick(PEERS)), text: 'a' + k }, id = 'a' + k
      ids.push([id, inp]); file((await guard(op, () => H.h.act('doc.send', inp, t, { actId: id })))?.outbound)
    } else if (op === 'repeat') {
      if (!ids.length) continue
      const [id, inp] = of(ids)
      await guard(op, () => H.h.act('doc.send', inp, t, { actId: id })); await guard('replay', () => H.h.replay(id, t))
    } else if (op === 'pending') { const p = await guard(op, () => H.h.pendingTransport(t)); if (p?.ok) entries.push(...p.entries) } else if (op === 'hand') {
      if (!entries.length) continue
      const e = of(entries); let started = 0
      await guard(op, () => H.h.mayHandOver(e, t)); await guard(op, () => H.h.handOver(e, t, () => { started++; return true })); say('started', started)
    } else if (op === 'status') { if (docs.length) { await guard(op, () => H.h.deliveryStatus(of(docs).digest)) } } else if (op === 'views') { const v = await H.h.views(); say(op, v) } else if (op === 'reopen') { await H.reopen(); file((await guard(op, () => H.h.resume(t)))?.outbound) }
    const s = await H.read()
    say('state', trimmed(s))
    const now = Object.values(s.outbox)
    most = Math.max(most, bytes(s.outbox))
    if (!o.kept) {
      note('steps')
      for (const it of now) if (it.history.at(-1).at === s.lastWhen && triasOf(it) === 'delivered') { note(`delivered ${it.type.split('/').slice(-2)[0]}${it.history.at(-1).late ? ' late' : ''}`) } else if (triasOf(it) === 'failed') note('failed ' + it.history.at(-1).reason)
      for (const it of now) if (isStar(it.type) && triasOf(it) === 'delivered') assert.equal(it.envelope, undefined, `seed ${seed}, step ${k}`)
    } else for (const it of now) assert.notEqual(it.envelope, undefined, `seed ${seed}, step ${k}: the other hub keeps every envelope`)
    if (k % 9 === 8) assert.equal(encodeState(decodeState(encodeState(s))) === encodeState(s), true, `seed ${seed}, step ${k}: the state reads and writes back`)
  }
  return { trace, most }
}

test(`${RUNS} drawn orders of ${STEPS} steps over three contacts who answer and three who do not: the same answers, transport, views and states as with the envelopes kept, over the one value and over the logical rows; only the outbox is smaller`, { timeout: 1_800_000 }, async (t) => {
  const start = await stock(PEERS + 3, { open: 0 })
  let lighter = 0
  for (let seed = 1; seed <= RUNS; seed++) {
    for (const rows of seed % 4 === 0 ? [false, true] : [false]) {
      const kept = await play(seed, start, { rows, kept: true })
      const now = await play(seed, start, { rows })
      const what = `seed ${seed}, rows ${rows}`
      for (let i = 0; i < Math.max(kept.trace.length, now.trace.length); i++) {
        const a = jcs(kept.trace[i] ?? null), b = jcs(now.trace[i] ?? null)
        if (a !== b) assert.fail(`${what}: answer ${i} (${now.trace[i]?.[0]}) differs from the run with the envelopes kept: ${differs(a, b)}`)
      }
      assert.ok(now.most <= kept.most, what)
      if (now.most < kept.most) lighter++
    }
  }
  t.diagnostic(JSON.stringify(seen))
  assert.ok(lighter > RUNS / 2, `${lighter} runs with a smaller outbox`)
  for (const k of ['delivered star', 'delivered star late', 'delivered group-star', 'delivered test-note', 'failed unroutable', 'failed expired-by-adapter-policy']) assert.ok(seen[k] > 0, `${k}: ${JSON.stringify(seen)}`)
})

// ── sizes ──────────────────────────────────────────────────────────────

test('ten contacts admitted one after another, every star and group star acknowledged: what the outbox keeps of each is what it kept before without the envelope', T, async (t) => {
  const n = 10, weigh = async (kept) => {
    const st = await stock(n, { open: n }), people = []
    let s = st.state, w = st.when
    for (let i = 0; i < n; i++) {
      s = clone(s); await admit(s, i); people.push(await person(i)); w += HOUR
      const H = await hub(s, 'ten' + i, { kept })
      for (const o of (await H.h.resume(w)).outbound.filter((x) => isStar(x.type))) {
        const j = Number(o.recipient.contactId.slice(1))
        for (const a of (await (people[j] ??= await person(j)).receive(o.envelope, w)).outbound) await H.h.receive(a.envelope, w)
      }
      s = await H.read()
    }
    return s
  }
  const before = await weigh(true), after = await weigh(false)
  const items = Object.values(before.outbox).filter((it) => isStar(it.type))
  assert.ok(items.every((it) => triasOf(it) === 'delivered'))
  const envelopes = items.reduce((m, it) => m + Buffer.byteLength(',"envelope":' + jcs(it.envelope)), 0)
  same(after, trimmed(before), 'the state but for the envelopes')
  assert.equal(bytes(after.outbox), bytes(before.outbox) - envelopes)
  t.diagnostic(`${items.length} stars and group stars: outbox ${bytes(before.outbox)} bytes with their envelopes, ${bytes(after.outbox)} without`)
  assert.ok(bytes(after.outbox) * 3 < bytes(before.outbox), 'less than a third')
})
