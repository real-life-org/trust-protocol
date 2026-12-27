// lost-answers-app — an app over one holder, on a clock of its own, that calls what the answers it gets tell it to call
// (lost-answers.test.mjs). It keeps the timer contract of README.md ("The timer"): one timer at the earliest time named;
// when it fires, tick and then resume, each again at once while it names the present, what a resume returns sent, the
// timer set anew. Where a commit's outcome is unknown it takes up as after an opening: the reports without an answer
// again, in their order and before any newer one; the act again under its actId and the document received again; then
// tick and resume at the present, without waiting for a time; then what `pendingTransport` names and the transport does
// not have. No script says which call follows which: a time that is named wrongly, or by nobody, leads to other calls.
//
// Two runs over one stock with the same inputs are held against each other (`compare`): one in which every commit is
// answered, and one in which the answer to some is lost, written or not. What counts is not what the calls return but
// when the things that are owed happen.
import { loadRows } from '../dist/rows-format.js'
import { jcs } from '../dist/index.js'
import { triasOf } from '../dist/state.js'
import { DAY } from './resume-budget-fixture.mjs'
import { openOn } from './report-batch-fixture.mjs'

/** calls that follow each other at once, in one round: more than that is a loop without an end */
export const AT_ONCE_MAX = 200
const UNKNOWN = 'unknown-commit-outcome'
class Lost extends Error {}

/** what stands in the store, read past the holder: a snapshot of it would settle a commit of unknown outcome */
const standing = async (over) => (over.store ? (await over.store.read()).state : (await loadRows(over.records.connect(), null)).raw)

const acksOf = (s) => Object.entries(s.effects).flatMap(([d, e]) => (e.ack ? [[e.ack.digest, `ack|${d}`]] : []))

/** the maps whose entries go by themselves, and what an entry is called where its key is drawn */
const LEAVING = { duties: (s) => s.duties, effects: (s) => s.effects, prompts: (s) => s.prompts, acts: (s) => s.acts, outbox: (s) => s.outbox, keys: (s) => s.addresses.keys, names: (s) => Object.fromEntries(Object.entries(s.contacts).filter(([, c]) => c.petname !== undefined)), start: (s) => (s.recognition.phase === 'pending' ? { pending: true } : {}) }

/**
 * One run. `scenario`: `modules`, `budgets`, `retry`, `invariants` of the holder; `cut`, how many reports go into a batch (0: singly);
 * `always`, whether the app goes by `pendingTransport` after every resume, not only where it takes up; `inputs`, what
 * comes from outside: `{ at, reports }`, `{ at, act: [name, ...args] }`, `{ at, receive: envelope }`; `outcome(name, type,
 * n)`, what the transport reports of the n-th attempt of a document, whether it got the ones before or not: `[[delay, report without its digest], …]`.
 * `lose`: by the number of the commit, whether it is written although its answer is lost. `outage`: how long the app
 * waits until it takes up. `reopen`: it does so with a new holder, and so it does after the commits of `feign`, whose
 * answers are not lost. `eager`: reports that come in while it waits are handed in before the ones without an answer.
 */
export async function live (over, scenario, { lose = new Map(), feign = new Set(), outage = 0, reopen = false, eager = false, from, until }) {
  const { modules = [], budgets, retry, cut = 25, always = false, invariants = false, inputs = [], outcome = () => [] } = scenario
  const out = { handed: new Map(), gone: new Map(), over: new Map(), ticks: [], events: [], log: [], sites: [], outages: [], aside: new Set(), openings: 0, takeUps: 0, atOnce: 0, stuck: false, reasons: {}, refused: [], lost: 0, eager: 0 }
  let t = from, timer = null, takeUp = null, order = 0, commits = 0, h, prev = await standing(over), site = null
  const names = new Map([...Object.keys(prev.outbox).map((d) => [d, d]), ...acksOf(prev)]), counts = new Map()
  const coming = inputs.map((x) => ({ ...x, order: order++ })), queue = [], again = [], had = new Set()
  const wakeAt = (due) => { if (due !== undefined) timer = timer === null ? due : Math.min(timer, due) }

  // the store: every commit is counted, and some are not answered
  const { port } = over, commit = port.commit.bind(port)
  /** what the last commit that was written wrote, where one value is written */
  let landed
  port.commit = async (...args) => {
    if (!site) return commit(...args)
    const n = ++commits
    out.sites.push(site.kind)
    // (an answer lost inside a hand-over is not said to the app, so it takes nothing up)
    if (feign.has(n) && site.kind !== 'handOver') site.feigned = true
    if (!lose.has(n)) { const got = await commit(...args); if (got.ok) landed = args[1]; return got }
    out.lost++
    if (lose.get(n) && (await commit(...args)).ok) landed = args[1]
    throw new Error('the answer was lost')
  }

  /** what the store holds now against before: names for new documents, and what has left */
  const observe = async () => {
    if (landed === undefined) return
    const s = over.store ? landed : await standing(over)
    landed = undefined
    const fresh = Object.keys(s.outbox).filter((d) => !names.has(d)).sort((a, b) => { const key = (d) => `${s.outbox[d].recipient.contactId}|${s.outbox[d].type.split('/').slice(-2).join('/')}|${d}`; return key(a) < key(b) ? -1 : 1 })
    for (const d of fresh) {
      const key = `${s.outbox[d].recipient.contactId}|${s.outbox[d].type.split('/').slice(-2).join('/')}`, n = (counts.get(key) ?? 0) + 1
      counts.set(key, n); names.set(d, `${key}|${n}`)
    }
    for (const [d, name] of acksOf(s)) names.set(d, name)
    for (const [map, of] of Object.entries(LEAVING)) for (const k of Object.keys(of(prev))) if (!Object.hasOwn(of(s), k)) note(out.gone, map === 'keys' ? 'keys' : `${map}|${named(k).replace(/^witness:.*/, 'witness')}`)
    // from when on a document is not handed out again: the transport or the other side has it, or it is given up
    for (const [d, it] of Object.entries(s.outbox)) if (!out.over.has(named(d)) && (triasOf(it) !== 'submitted' || it.history.at(-1).status === 'awaiting-transport')) out.over.set(named(d), t)
    for (const [d, { ack }] of Object.entries(s.effects)) if (ack && !out.over.has(`ack|${d}`) && (ack.sent || ack.held !== undefined)) out.over.set(`ack|${d}`, t)
    prev = s
  }
  const note = (map, key) => { if (!map.has(key)) map.set(key, []); map.get(key).push(t) }
  const named = (text) => text.replace(/uEi[A-Za-z0-9_-]+/g, (d) => names.get(d) ?? '(drawn)')

  const open = async () => {
    over.now = t
    if (h) await h.close()
    h = await openOn(over, `app/${out.openings++}`, { modules, budgets, retry, invariants })
    h.subscribe((c) => { for (const { eventId: _e, commitSeq: _c, threadId: _t, ...e } of c.events) { out.events.push([t, e]); if (e.type === 'work.oversized') out.aside.add(commits) } })
  }
  /** one call; its result, `null` where it threw for a reason of its own; a lost answer ends what is being done */
  const call = async (kind, fn) => {
    site = { kind }; over.now = t
    let r = null, threw
    try { r = await fn() } catch (e) { threw = e }
    const { feigned } = site
    site = null
    out.log.push([t, kind, threw ? (threw.code ?? threw.message) : r?.nextDueAt])
    await observe()
    if (threw?.code === UNKNOWN || (feigned && !threw)) {
      out.outages.push([t, t + outage])
      takeUp ??= t + outage
      if (threw) throw new Lost()
    } else if (threw?.code === 'store-capacity') out.refused.push([t, kind])
    else if (threw && kind !== 'tick') throw threw
    return r
  }
  const tolerant = async (fn) => { try { await fn(); return true } catch (e) { if (!(e instanceof Lost)) throw e; return false } }

  const handIn = async (reports) => {
    while (reports.length) {
      const got = await call('report', async () => (cut === 0 ? { taken: 1, results: [await h.report(reports[0], t)] } : h.reportBatch(reports.slice(0, cut), t)))
      reports.splice(0, got?.taken ?? 1)
      for (const r of got?.results ?? []) wakeAt(r.nextDueAt)
    }
  }
  /** a document or an acknowledgement given to the transport; one it has it does not take twice */
  const take = ({ digest, type, attempt, resend }) => {
    const key = `${digest}/${attempt}/${resend ?? ''}`
    if (had.has(key)) return false
    had.add(key)
    const name = named(digest) + (resend === undefined ? '' : `|answer ${resend}`)
    note(out.handed, name)
    for (const [delay, report] of outcome(name, type, attempt)) coming.push({ at: t + delay, reports: [{ digest, ...report, ...(resend === undefined ? {} : { resend }) }], order: order++ })
    return true
  }
  const reconcile = async () => {
    const view = await h.pendingTransport(t)
    if (!view.ok) return
    for (const e of view.entries) if (!had.has(`${e.digest}/${e.attempt}/${e.resend ?? ''}`)) await call('handOver', async () => { await h.handOver(e, t, () => take(e)) })
  }
  /** `op` again and again while it names the present */
  const whileDue = async (op) => {
    for (let n = 1; ; n++) {
      out.atOnce = Math.max(out.atOnce, n)
      if (n > AT_ONCE_MAX) { out.stuck = true; return }
      const r = await call(op, () => h[op](t))
      if (op === 'tick') out.ticks.push([t, r === null])
      for (const o of r?.outbound ?? []) take(o)
      if (r?.nextDueAt !== t) { wakeAt(r?.nextDueAt); return }
    }
  }
  const round = async () => {
    timer = null
    await tolerant(() => whileDue('tick').catch((e) => { out.ticks.push([t, true]); throw e }))
    await whileDue('resume')
    if (always) await reconcile()
  }
  const outer = async (x) => {
    const r = await (x.act ? call(`act ${x.act[0]}`, () => h[x.act[0]](...x.act.slice(1), { when: x.at, actId: `act/${x.order}` })) : call('receive', () => h.receive(x.receive, x.at)))
    if (r?.ok === false) throw new Error(`the act ${x.act[0]}: ${jcs(r)}`)
    wakeAt(r?.nextDueAt)
    for (const o of r?.outbound ?? []) take(o)
  }

  await open()
  const begin = async () => { await round(); await reconcile() }
  for (let steps = 0, first = true; !out.stuck; steps++) {
    if (steps > 5000) { out.stuck = true; break }
    coming.sort((a, b) => a.at - b.at || a.order - b.order)
    if (first) { first = false; await tolerant(begin); continue }
    if (takeUp !== null && takeUp <= Math.min(coming[0]?.at ?? Infinity, timer ?? Infinity)) {
      if (takeUp > until) break
      t = Math.max(t, takeUp); takeUp = null; out.takeUps++
      await tolerant(async () => {
        if (reopen) await open()
        await handIn(queue)
        if (again.length) { await outer({ ...again[0], at: t }); again.shift() }
        await begin()
        // the acts and documents that waited behind it, each with what it makes due
        while (again.length) { await outer({ ...again[0], at: t }); again.shift(); if (timer !== null && timer <= t) await round() }
      })
      continue
    }
    const next = Math.min(coming[0]?.at ?? Infinity, timer ?? Infinity)
    if (next > until) break
    t = Math.max(t, next)
    if (timer === null || (coming[0]?.at ?? Infinity) <= timer) {
      const x = coming.shift()
      if (x.reports) {
        if (eager && queue.length && takeUp !== null) { out.eager++; const newer = [...x.reports]; if (!await tolerant(() => handIn(newer))) queue.push(...newer) } else { queue.push(...x.reports); await tolerant(() => handIn(queue)) }
      // (an act or a document waits behind one without an answer: in another order they are other acts)
      } else if (again.length || !await tolerant(() => outer(x))) again.push(x)
    } else await tolerant(round)
  }
  await h.close()
  delete port.commit
  // (`witness.changed` counts the steps of all documents, which is another number wherever two reports change places)
  out.events = out.events.filter(([, e]) => e.type !== 'witness.changed')
  for (const [d, it] of Object.entries(prev.outbox)) out.reasons[named(d)] = [triasOf(it), it.history.at(-1).status === 'awaiting-transport' ? it.history.at(-1).reason : null]
  out.events = out.events.map(([at, e]) => [at, named(jcs(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'found')))).replace(/\b1\d{12}\b/g, '(time)').replace(/"[A-Za-z0-9_-]{40,}"/g, '"(drawn)"')])
  return out
}

/** shorter than the least delay between two attempts */
const BRIEF = 30_000

/**
 * What a run with lost answers does later than the control run, twice, or not at all. The time a thing may take place at
 * is that of the control run; where that lies after the beginning of an outage (from the call whose answer was lost to
 * the one that takes up), it may be later by the length of the outage, and by nothing else. Without an outage no thing is
 * later by a millisecond. Where retries fall into an outage one takes the place of several: a hand-over of the control
 * run after the first has its counterpart in as many hand-overs by then, or in one between its time and the time allowed,
 * or needs none, because the document is handed out no longer by then.
 * What becomes of a document, and what is said of it, follows from how often it was handed over: that is compared where
 * no retry fits into an outage (`BRIEF`). Each finding is `{ kind, what, want, got }`; `seen` counts what was compared.
 */
export function compare (control, lossy, { from, until, reopened = false }) {
  const found = [], seen = { handed: 0, gone: 0, ticks: 0, events: 0, reasons: 0 }
  const say = (kind, what, want, got) => found.push({ kind, what, want: want === undefined ? null : want - from, got: got === undefined ? null : got - from })
  const allowed = (c) => { let s = 0; for (const [a, b] of [...lossy.outages].sort((x, y) => x[0] - y[0])) if (a <= c + s) s += b - a; return c + s }
  const brief = lossy.outages.reduce((s, [a, b]) => s + b - a, 0) < BRIEF
  if (lossy.stuck) say('endless', 'a call that names the present for ever')
  for (const kind of ['handed', 'gone']) for (const [what, times] of control[kind]) for (const [i, c] of times.entries()) {
    if (c > until) continue
    seen[kind]++
    const got = lossy[kind].get(what)?.[i]
    if (got !== undefined && got <= allowed(c)) continue
    if (kind === 'handed' && ((i > 0 && lossy.handed.get(what)?.some((x) => x >= c && x <= allowed(c))) || lossy.over.get(what) <= allowed(c))) continue
    say(kind === 'handed' ? 'handed over late' : 'done late', `${what}, ${i + 1}`, c, got)
  }
  // a tick that fails is tried once when it is made due, and again when a day has passed (ASIDE_AGAIN); what the timer
  // tries in between, set for something else, nobody is owed
  const failed = control.ticks.filter(([, f]) => f).map(([c]) => c)
  for (const c of failed) {
    if (c > until || failed.some((x) => x < c && x > c - DAY)) continue
    seen.ticks++
    if (!lossy.ticks.some(([x]) => x >= c && x <= allowed(c))) say('tick late', 'a tick that fails', c, lossy.ticks.find(([x]) => x > c)?.[0])
  }
  const fails = (r, end) => r.ticks.filter(([x, f]) => f && x <= end).length
  if (fails(lossy, until) > fails(control, Infinity) + lossy.takeUps + lossy.lost) say('backoff passed by', `${fails(lossy, until)} failing ticks for ${fails(control, Infinity)}`)
  // where a document waits: reports handed in later may go into one batch, which passes over a reason between two; but no
  // reason is said again that the control run left behind
  const waits = (r) => { const m = new Map(); for (const [, e] of r.events) if (e.includes('"teller.waits"')) { const { digest, to } = JSON.parse(e); if (!m.has(digest)) m.set(digest, []); m.get(digest).push(to) } return m }
  const said = waits(control)
  for (const [digest, reasons] of waits(lossy)) { let at = 0; for (const x of reasons) { at = (said.get(digest) ?? []).indexOf(x, at) + 1; if (at === 0) { say('a reason said again', `${digest}: ${jcs(reasons)} for ${jcs(said.get(digest) ?? [])}`); break } } }
  const count = (events, end) => { const m = new Map(); for (const [at, e] of events) if (at <= end && !e.includes('"teller.waits"')) m.set(e, (m.get(e) ?? 0) + 1); return m }
  const all = count(control.events, Infinity), mine = count(lossy.events, Infinity)
  for (const [e, n] of count(lossy.events, until)) { seen.events++; if (n > (brief ? all.get(e) ?? 0 : Math.max(1, all.get(e) ?? 0))) say('event twice', `${n} for ${all.get(e) ?? 0}: ${e.slice(0, 200)}`) }
  // (what another opening committed is announced by nobody)
  if (!reopened && brief) for (const [e, n] of count(control.events, until)) if ((mine.get(e) ?? 0) < n) say('event missing', `${mine.get(e) ?? 0} for ${n}: ${e.slice(0, 200)}`)
  if (brief) for (const [d, r] of Object.entries(control.reasons)) { seen.reasons++; if (jcs(lossy.reasons[d] ?? null) !== jcs(r)) say('state of a document', `${d}: ${jcs(lossy.reasons[d] ?? null)} for ${jcs(r)}`) }
  return { found, seen }
}
