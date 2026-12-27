// lost-answers-fixture — the scenarios the app of lost-answers-app.mjs is run over, and the runs in which answers are lost
// (lost-answers.test.mjs). A scenario is a stock, what comes from outside, what the transport reports, and a store.
import { triasOf } from '../dist/state.js'
import { decodeState, encodeKeeping } from '../dist/codec.js'
import { InMemoryStore } from '../dist/testing.js'
import { ALL, DAY, HOUR, bounded, contactOf, draws, holder, peer, stock } from './resume-budget-fixture.mjs'
import { OVER, teller, witness } from './report-batch-fixture.mjs'
import { compare, live } from './lost-answers-app.mjs'

const wait = (digest, reason = 'offline') => ({ digest, status: 'awaiting-transport', reason })
const fail = (digest) => ({ digest, status: 'failed', reason: 'oversize' })
const messagesOf = (state) => Object.keys(state.outbox).filter((d) => triasOf(state.outbox[d]) === 'submitted' && state.outbox[d].type.includes('message/'))
const digestsNumber = (name) => { let x = 7; for (const c of name) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x }

/** what a transport says of a document, by its name and how often it got it: taken, held and taken later, given up,
 *  delivered, or nothing, so that it is handed out again */
const mixed = (name, type, n) => [
  [[5, { status: 'accepted' }], [700, { status: 'delivered', late: false }]],
  [[5, { status: 'awaiting-transport', reason: 'offline' }], [2500, { status: 'awaiting-transport', reason: 'transport-unreachable' }], [9000, { status: 'accepted' }]],
  [],
  [[5, { status: 'awaiting-transport', reason: 'offline' }], [2000, { status: 'awaiting-transport', reason: 'transport-unreachable' }]],
  n > 1 ? [[5, { status: 'failed', reason: 'unroutable' }]] : [],
  [[HOUR, { status: 'accepted' }]],
][digestsNumber(name) % 6]
/** nothing about the stock's own documents, everything else taken */
const taken = () => [[5, { status: 'accepted' }]]

/** one value whose commits carry `rows(time)`, beside the two that every commit writes, its number and its time: the room
 *  of a round does not count those (resume-room.ts). `now`: the app's clock, which the app sets */
const small = (rows) => async (state) => {
  const store = new InMemoryStore()
  await store.commit(null, state)
  const over = { port: store, store, now: 0 }
  over.on = bounded(store, { bytes: 60_000, get rows () { return rows(over.now) } }, { holds: { bytes: 60_000, get rows () { return rows(over.now) + 2 } } })
  return over
}

/** after `from` a tick takes the names of five contacts away, in one piece; after `less` two at a time */
const heavy = (from, less) => ({
  name: 'heavy',
  commands: {},
  deadlines: () => [from],
  retain (state, when) {
    const mine = Object.keys(state.contacts).filter((c) => state.contacts[c].petname?.startsWith('old'))
    if (when < from || mine.length === 0) return state
    const contacts = { ...state.contacts }
    for (const c of mine.slice(0, when < less ? 5 : 2)) { const { petname: _, ...rest } = contacts[c]; contacts[c] = rest }
    return { ...state, contacts }
  },
})

/** every tick fails once two messages have failed, for good */
const stubborn = {
  name: 'stubborn',
  commands: {},
  retain (state) {
    if (Object.values(state.outbox).filter((it) => triasOf(it) === 'failed').length > 1) throw new Error('stubborn: this tick fails')
    return state
  },
}

/** the same stock, its register of recognition not begun: the first resume has steps of its own before it */
const unbegun = ({ state, when }) => ({ state: decodeState({ ...structuredClone(state), recognition: { phase: 'pending' } }), when })

let sent
/** a small stock whose documents were handed out once, with answers due to duplicates (as STOCKS.outgoing, but small: a
 *  run makes many calls, and there are many runs) */
const outgoing = () => (sent ??= (async () => {
  const { state, when } = await stock(3, { open: 1, groups: 1, probe: (i) => i === 0, retries: 5, acks: 2 })
  const H = await holder(state, 'sent', { budget: ALL })
  await H.h.resume(when)
  const s = structuredClone(await H.read()), acks = Object.values(s.effects).filter((e) => e.ack)
  acks[0].ack.answers = 2; acks[0].ack.due = [{ n: 1 }, { n: 2, via: { domain: 'line', nonce: 'n' } }]
  acks[1].ack.answers = 1; acks[1].ack.due = [{ n: 1 }]
  return { state: encodeKeeping(decodeState(s)).decoded(), when }
})())

let arriving
/** documents of two persons on their way to the holder, the first of them twice */
const envelopes = (when) => (arriving ??= Promise.all([1, 2].map(async (i) => (await (await peer(i)).h.resume(when)).outbound[0].envelope)))

/** Every scenario by its name: `{ make, state, when, until, … }` as `live` takes it. */
export const SCENARIOS = {
  /** two messages fail in one batch, by which every tick fails; a third while the day runs */
  async 'a tick that fails, batches' () {
    const { state, when } = await outgoing(), [a, b, c, d] = messagesOf(state)
    return { make: OVER.value, state, when, until: when + 7 * HOUR, modules: [witness], outcome: taken, inputs: [{ at: when + 10, reports: [fail(a), fail(b)] }, { at: when + 110, reports: [wait(c)] }, { at: when + 5 * HOUR, reports: [fail(c), wait(d)] }] }
  },
  async 'a tick that fails, singly' () {
    const { state, when } = await outgoing(), [a, b, c] = messagesOf(state)
    return { make: OVER.value, state, when, until: when + 3 * HOUR, cut: 0, modules: [witness], outcome: taken, inputs: [{ at: when + 10, reports: [fail(a), fail(b), wait(c)] }, { at: when + HOUR, reports: [fail(c)] }] }
  },
  /** the same where nothing else is due: the next try a day later is what the timer is set to, whatever is reported meanwhile */
  async 'a tick that fails, nothing else due' () {
    const { state, when } = await stock(2, { open: 1, starOff: () => true, retries: 4 }), [a, b, c, d] = messagesOf(state)
    return {
      make: OVER.value, state, when, until: when + 3 * DAY, slack: 2 * DAY, modules: [stubborn], outcome: (name) => (name.startsWith('uEi') ? [] : taken()),
      inputs: [{ at: when + 10, reports: [{ digest: d, status: 'accepted' }, wait(c)] }, { at: when + HOUR, reports: [fail(a), fail(b)] }, { at: when + 3 * HOUR, reports: [wait(c, 'transport-unreachable')] }, { at: when + 5 * HOUR, reports: [wait(c)] }, { at: when + 30 * HOUR, reports: [wait(c, 'transport-unreachable')] }],
    }
  },
  async 'a transport of many moods' () {
    const { state, when } = await outgoing()
    return { make: OVER.value, state, when, until: when + 2 * HOUR, modules: [teller], outcome: mixed, cut: 4 }
  },
  async 'the transport view after every resume' () {
    const { state, when } = await outgoing()
    return { make: OVER.chunks, state, when, until: when + HOUR, slack: 3 * HOUR + 60_000, modules: [teller], outcome: mixed, always: true }
  },
  /** acts, and documents received, one of them twice */
  async 'acts and documents received' () {
    const { state, when } = await outgoing(), [one, two] = await envelopes(when)
    return {
      make: OVER.value, state, when, until: when + HOUR, slack: 3 * HOUR + 60_000, outcome: mixed, inputs: [
        { at: when + 1000, act: ['foundGroup', { name: 'Another group' }] }, { at: when + 2000, receive: one }, { at: when + 3000, act: ['setProfile', { name: 'Another' }] },
        { at: when + 4000, receive: one }, { at: when + 5000, receive: two }, { at: when + 6000, act: ['trust', contactOf(1)] }, { at: when + 7000, act: ['depart', contactOf(0)] },
      ],
    }
  },
  /** the steps before the first resume (the register of recognition is begun), over a store that carries little */
  async 'the first opening, small commits' () {
    const { state, when } = unbegun(await stock(5, { open: 1, groups: 1, probe: (i) => i === 1, trusted: (i) => i < 2, image: 0, retries: 6, acks: 4 }))
    return { make: OVER.bound({ bytes: 60_000, rows: 40 }), state, when, until: when + 2 * HOUR, outcome: mixed, budgets: { resumeBudget: { bytes: 6000, rows: 4 }, tickBudget: { bytes: 6000, rows: 2 } } }
  },
  /** commits so small that pieces are set aside, of a resume and of a tick, and tried again a day later */
  async 'pieces set aside' () {
    const { state: s, when } = await stock(5, { open: 1, groups: 1, probe: (i) => i === 1, trusted: (i) => i < 2, image: 0, retries: 4, acks: 2 })
    const state = structuredClone(s)
    for (const c of Object.values(state.contacts)) c.petname = 'old'
    return { make: small(() => 3), state, when, until: when + DAY + 2 * HOUR, modules: [heavy(when + HOUR, when + DAY + HOUR / 2)], outcome: taken, inputs: [{ at: when + 2 * HOUR, act: ['setProfile', { name: 'Another' }] }] }
  },
  /** the same of the resume's own pieces, and of the step before it: a star to each contact, and the start of the register of
   *  recognition, are larger than a commit, until a day later one carries them */
  async 'stars set aside' () {
    const { state, when } = unbegun(await stock(4, { open: 1, groups: 1, probe: (i) => i === 1, retries: 4, acks: 2 }))
    return { make: small((now) => (now < when + DAY - HOUR ? 2 : 60)), state, when, until: when + DAY + 2 * HOUR, outcome: taken, inputs: [{ at: when + 100, reports: [wait(messagesOf(state)[0])] }, { at: when + 2 * HOUR, act: ['rename', contactOf(1), 'Another'] }] }
  },
  /** everything a tick lets go, piece by piece */
  async 'what goes by itself' () {
    const { state, when } = await stock(3, { open: 1, groups: 1, probe: (i) => i === 1, retries: 2, late: 1, acks: 2, lateAcks: 1 })
    return { make: OVER.value, state, when, until: when + 110 * DAY, outcome: (name, type, n) => (n > 3 ? taken() : mixed(name, type, n)), retry: { backoff: () => 5 * DAY, horizonMs: 7 * DAY }, budgets: { tickBudget: { bytes: 1, rows: 1 }, resumeBudget: { bytes: 1, rows: 1 } }, inputs: [{ at: when + DAY, act: ['trust', contactOf(1)] }] }
  },
}

/** the ways an answer is lost beside whether the commit was written */
export const MODES = {
  'taken up at once': { outage: 0 },
  'taken up after 5 s': { outage: 5000 },
  // (only where the commit was written: else the older reports are applied last, which is what their order is for)
  'taken up after 5 s, newer reports before': { outage: 5000, eager: true },
  'taken up after 3 h': { outage: 3 * HOUR },
  'taken up by another opening': { outage: 0, reopen: true },
}

const made = new Map()
/** a scenario with its control run, and one with a holder opened anew at commit `k` */
export function scenario (name) {
  if (!made.has(name)) made.set(name, (async () => {
    // (longer than the longest outage)
    const s = await SCENARIOS[name](), slack = s.slack ?? 4 * HOUR, controls = new Map()
    const run = async (opts) => live(await s.make(s.state), s, { from: s.when, until: s.until + slack, ...opts })
    const control = await run({})
    /** the run it is held against: where another opening takes up, one that opens anew at the same places */
    const against = (at, reopen) => { if (!reopen) return control; const key = at.join(); if (!controls.has(key)) controls.set(key, run({ feign: new Set(at), reopen, outage: 0 })); return controls.get(key) }
    return { s, control, run, against }
  })())
  return made.get(name)
}

/** One run with the answers of `lose` (commit to written or not) lost, held against the one without: what is found, or
 *  `undetermined` with the reason why the run says nothing. */
export async function lostRun (name, lose, mode) {
  const { s, control, run, against } = await scenario(name), way = MODES[mode].eager && [...lose.values()].includes(false) ? { outage: MODES[mode].outage } : MODES[mode]
  const ref = await against([...lose.keys()], way.reopen === true), had = await run({ lose, ...way })
  const why = control.stuck || ref.stuck ? 'the control run does not end' : had.lost === 0 ? 'no answer was lost' : null
  const { found, seen } = compare(ref, had, { from: s.when, until: s.until, reopened: way.reopen === true })
  return { outcome: why ? 'undetermined' : found.length ? 'no' : 'yes', why, found, seen, had, ref, site: had.sites[Math.min(...lose.keys()) - 1] }
}
/** Drawn: each commit's answer lost with a chance of one in `of`. */
export function drawnLoss (seed, n, of) {
  const rnd = draws(seed), lose = new Map()
  for (let k = 1; k <= n; k++) if (rnd(of) === 0) lose.set(k, rnd(3) > 0)
  return lose
}
