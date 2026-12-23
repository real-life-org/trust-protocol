// The start of the recognition register on the state a holder has
// (trust-protocol#271, step 4b-3c c-2b): a preparation with the keys and a
// commit without them. One transition for whoever begins: the testing
// command `recognition.begin` today, the migration of a holder of the
// earlier rule later.
//
// Three states it may meet:
//   - one that keeps the register: left as it is
//   - a fresh one (no relationship, contact, outbox item, effect or duty):
//     the empty register (trust/recognition-holder.ts `begun`)
//   - any other: the state of the earlier rule, carried over
//     (trust/recognition-start.ts) and upgraded in the same commit. That
//     includes a state without tuples that still holds what the earlier
//     rule left behind after a departure.
//
// What the commit of a carried start does, and nothing else:
//   1. the register: the facts the state leaves, the own pair anchor of
//      every tuple (also one whose key is gone: the rank needs it), the
//      names its kept probes list, `upgraded`, and the mapping 0.2 over
//      every chained pair and every hit of a kept probe, issued
//   2. the earlier rule's machine ends: its mapping duties leave, and
//      every mapping 0.1 of this holder that is still under way is closed
//      by the engine (`Applied.close`). What it chose, reported and
//      issued stays in the tuples as data
//   3. the probe goes out once more on every head the register names for
//      it (pair-register.ts `reprobe`): its duty stands with the first
//      sequence that fulfils it (`ContinuityDuty.from`, one above the
//      tuple's), eight heads an hour. The tuple's probe state is not
//      touched: what it sent stays in flight, what it completed stays
//      completed. The hours order the starts; a probe sent before that
//      fails makes the duty due at once
//   A duty of a version this library does not know is left as it is; where
//   one stands under an id the start needs (the probe duty of a head that is
//   to probe once more, the duty that hands the mappings over), the start
//   fails and nothing is committed: the earlier rule's machine is not ended
//   where what replaces it could not run.
//   4. the duty that hands the mappings over
// No relationship, contact or head moves by the start: the relationships
// are the object they were, and the register groups the tuples as they
// are grouped. Two contacts become one later, when a mapping is verified.

import type { Applied, PrepareCtx } from '../engine.js'
import type { ContinuityDuty, Dec, HolderState, Millis } from '../state.js'
import { isKnownDuty } from '../codec.js'
import { keptNames } from '../continuity-mapping.js'
import { triasOf } from '../state.js'
import { commit, plan } from './pair-register.js'
import type { Issued } from './pair-register.js'
import { begun, phaseOf, recognitionOf, withRecognition } from './recognition-holder.js'
import { carriedRegister, keptToName } from './recognition-start.js'
import { KeyMissing, RECOGNITION_DUTY, issuedFor, nextHandOver, termsFor, withDuty } from './recognition-wire.js'
import { InfraError } from '../results.js'
import { pairShared } from './star.js'

/** The task type of the earlier rule's mapping (trust/continuity.ts registers it). */
const MAPPING_1 = 'https://real-life.org/trust-tasks/spec/continuity-mapping/0.1'
const HOUR: Millis = 3_600_000
/** The probes that go out once more start eight an hour: a probe is some 17,000 characters in the outbox. */
export const REPROBES_AN_HOUR = 8

/** What the preparation hands the commit; null where the state needs none (it keeps the register, or is fresh). */
export interface StartPrep { anchors: Record<string, string>, names: Record<string, string[]>, issued: Issued[] }

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const tuplesOf = (state: Readonly<HolderState>) => Object.keys(state.relationships).sort(cmp).flatMap((id) => state.relationships[id]!.tuples.map((tuple) => ({ rel: state.relationships[id]!, tuple })))

/** With the keys: the anchors, the names of the kept probes, and the mappings the upgrade takes on. Throws where a
 *  kept probe cannot be read (the key of its tuple does not answer, though it is not retired): the start is not
 *  built on a probe nobody read. */
export async function prepareStart (ctx: PrepareCtx): Promise<StartPrep | null> {
  const st = ctx.snapshot
  if (recognitionOf(st) !== null || begun(st) !== null) return null
  const held = tuplesOf(st)
  const anchors: Record<string, string> = {}
  for (const { tuple } of held) anchors[tuple.ownPairLabel] = (await ctx.keys.anchorOf(tuple.ownPairLabel)).anchor
  const names: Record<string, string[]> = {}
  for (const k of keptToName(st as HolderState)) {
    const at = held.find((x) => x.tuple.ownPairLabel === k.tuple)!
    const shared = await pairShared(ctx, at.tuple)
    if (!shared) throw new StartBlocked(`recognition: the probe kept on ${k.tuple} cannot be read, the key of the tuple does not answer`, ctx.when + START_UNREAD_MS)
    const others = held.filter((x) => x.tuple.ownPairLabel !== k.tuple).map((x) => ({ id: x.tuple.ownPairLabel, counterpart: x.tuple.counterpartAnchor }))
    names[k.tuple] = await keptNames(shared, { own: anchors[k.tuple]!, counterpart: k.counterpartAnchor }, others, k.blinded, ctx.crypto.subtle)
  }
  const reg = carriedRegister(st as HolderState, names)
  if (reg === null) throw new StartBlocked('recognition: the state of the earlier rule cannot be carried over (a pair label holds a +, or two tuples share one)', null)
  const wants = plan(reg, { kind: 'upgraded' }, ctx.when, termsFor(st, anchors))
  try {
    return { anchors, names, issued: await issuedFor(ctx, st, anchors, wants, ctx.when) }
  } catch (e) {
    // (the mapping over a chained pair needs both its keys: where one does not answer the start waits, as for a
    // kept probe it cannot read. A mapping over a hit that could not be issued comes back as null, and the commit
    // does not start on it: `applyStart`)
    if (e instanceof KeyMissing) throw new StartBlocked(e.message, ctx.when + START_UNREAD_MS)
    throw e
  }
}

/** The duties of the state without those of the earlier rule's mapping (a duty of a version this library does
 *  not know is another library's: it stays as it is). */
const withoutMappingDuties = (state: Readonly<HolderState>): HolderState['duties'] =>
  Object.fromEntries(Object.entries(state.duties).filter(([, d]) => !(isKnownDuty(d) && d.kind === 'continuity' && d.step === 'mapping')))

/** The documents of a mapping 0.1 that are still under way: the engine ends each in the commit that names them. */
const mappingsUnderWay = (state: Readonly<HolderState>): string[] => Object.keys(state.outbox).sort(cmp).filter((d) => {
  const it = state.outbox[d]!
  return it.type === MAPPING_1 && triasOf(it) !== 'delivered' && triasOf(it) !== 'failed'
})

/** The start cannot be made on this state now. `again` says when to come back for it: a time, where what is in
 *  the way may pass (a key that does not answer), or null where only another state changes it (a stock that
 *  cannot be carried over, a duty of another library where the start needs one). The holder waits meanwhile
 *  (`phaseOf`). */
export class StartBlocked extends Error {
  readonly again: Millis | null
  constructor (message: string, again: Millis | null) { super(message); this.name = 'StartBlocked'; this.again = again }
}
/** An attempt at the start that was given up asked a port for something more. Never leaves this file. */
class StartOver extends Error {}
/** `port` as an attempt at the start may use it: every call asks `ended` first, which throws once the attempt
 *  is over. What is no function is handed on as it is. */
function untilOver<T extends object> (port: T, ended: () => void, answered: () => void = () => {}): T {
  if (port === undefined || port === null) return port
  const out: Record<string, unknown> = {}
  // (own members and those of a class the port may be an instance of; a port is a plain bundle of functions)
  for (let o: object | null = port; o !== null && o !== Object.prototype; o = Object.getPrototypeOf(o) as object | null) {
    for (const name of Object.getOwnPropertyNames(o)) {
      if (name === 'constructor' || Object.hasOwn(out, name)) continue
      const v = (port as Record<string, unknown>)[name]
      out[name] = typeof v !== 'function' ? v : (...args: unknown[]) => {
        ended()
        const r = (v as (...a: unknown[]) => unknown).apply(port, args)
        // (an answer, also a failing one, is the port answering: the attempt's time starts anew)
        if (r !== null && typeof r === 'object' && typeof (r as PromiseLike<unknown>).then === 'function') (r as PromiseLike<unknown>).then(answered, answered)
        else answered()
        return r
      }
    }
  }
  return out as T
}

/** How long a holder waits before it tries the start again by itself: after a port failed, and after a key did
 *  not answer for a probe it keeps. Every resume tries anyway; these only name a time to come back at. */
export const START_RETRY_MS: Millis = 10 * 60_000
/** How long the start waits for one answer of the key store, the entropy or the crypto handle in a resume (wall
 *  time, not the holder's clock). The time starts anew with every answer: a start whose ports go on answering
 *  runs to its end however many tuples it reads, and one whose port stops answering is given up. */
export const START_WAIT_MS = 10_000
export const START_UNREAD_MS: Millis = 86_400_000

/** What is left of the earlier rule's mapping on a state where that rule has ended: its duties leave and its
 *  documents under way end (`close`). Nothing where the rule still runs, and nothing where nothing is left. */
function settled (state: Readonly<HolderState>): Applied {
  if (phaseOf(state) === 'off') return { state: state as HolderState }
  const duties = withoutMappingDuties(state), close = mappingsUnderWay(state)
  const left = Object.keys(duties).length !== Object.keys(state.duties).length
  return { state: left ? { ...state, duties } : state as HolderState, ...(close.length ? { close } : {}) }
}

/** What a holder settles before every resume (engine `HolderModule.opening`), each in a commit of its own:
 *
 *  `recognition.settle`: on a state whose start is pending, what the earlier rule's mapping left is ended (a
 *  state a migration wrote holds it still). No key is asked: it cannot fail, and it runs before the outbox
 *  tries anything again, so no document of the earlier rule is handed over once that rule has ended.
 *
 *  `recognition.start`: on a state whose start is pending, the whole start, or nothing. Where it cannot be made
 *  (a port fails, a key does not answer for a kept probe or for a mapping to issue, the stock cannot be carried
 *  over, a duty of another library stands where the start needs one) the state stays as it is, the phase
 *  `pending`, and the resume goes on: the start holds nothing else up. The next resume tries again on the state
 *  it finds; where waiting may help the step names a time. */
export const recognitionOpening = {
  'recognition.settle': {
    human: false,
    apply: (state: Readonly<HolderState>): Applied => (phaseOf(state) === 'pending' ? settled(state) : { state: state as HolderState }),
  },
  'recognition.start': {
    human: false,
    async prepare (ctx: PrepareCtx): Promise<StartTry> {
      if (phaseOf(ctx.snapshot) !== 'pending') return { kind: 'none' }
      // no port is given longer than START_WAIT_MS for an answer: one that never answers does not hold the resume
      // up. The time is per answer, not for the attempt: the anchors are read one after another and every attempt
      // begins with the first, so a bound on the whole would leave a holder with many tuples, or a slow key
      // store, pending for good. When the time is over the attempt is over with it: it asks its ports nothing
      // more, also where a call that was outstanding answers later (the ports it was handed refuse from then on),
      // so nothing of an attempt runs on beside the resume that gave it up or beside a later attempt
      let over = false
      const ended = (): void => { if (over) throw new StartOver() }
      let timer: ReturnType<typeof setTimeout> | undefined
      let done = false
      let giveUp: (t: StartTry) => void = () => {}
      const late = new Promise<StartTry>((resolve) => { giveUp = resolve })
      const wait = (): void => {
        clearTimeout(timer)
        if (!over && !done) timer = setTimeout(() => { over = true; giveUp({ kind: 'later', again: ctx.when + START_RETRY_MS }) }, START_WAIT_MS)
      }
      const attempt: PrepareCtx = Object.freeze({ ...ctx, keys: untilOver(ctx.keys, ended, wait), entropy: untilOver(ctx.entropy, ended, wait), crypto: { ...ctx.crypto, subtle: untilOver(ctx.crypto.subtle, ended, wait) } })
      wait()
      const made = prepareStart(attempt).then((prep): StartTry => ({ kind: 'ready', prep }), (e: unknown): StartTry => {
        // (an attempt that was given up ends here, whatever it met after that)
        if (over) return { kind: 'later', again: ctx.when + START_RETRY_MS }
        // what leaves a start pending is said where it arises (`StartBlocked`), and a port that fails is the
        // engine's InfraError, or WebCrypto's OperationError (the operation failed, not its arguments: those are
        // a TypeError or a DataError): for these the resume goes on. Anything else is a fault and fails the resume
        if (e instanceof StartBlocked) return { kind: 'later', again: e.again }
        if (e instanceof InfraError || (e as { name?: unknown } | null)?.name === 'OperationError') return { kind: 'later', again: ctx.when + START_RETRY_MS }
        throw e
      })
      try { return await Promise.race([made, late]) } finally { done = true; clearTimeout(timer) }
    },
    apply (state: Readonly<HolderState>, prepared: { value: StartTry }, _input: undefined, when: Millis): Applied {
      const p = prepared.value
      if (phaseOf(state) !== 'pending' || p.kind === 'none') return { state: state as HolderState }
      if (p.kind === 'later') return { state: state as HolderState, ...(p.again !== null ? { nextDueAt: Math.max(p.again, when + 1) } : {}) }
      try {
        return applyStart(state, p.prep, when)
      } catch (e) {
        if (e instanceof StartBlocked) return { state: state as HolderState, ...(e.again !== null ? { nextDueAt: Math.max(e.again, when + 1) } : {}) }
        throw e
      }
    },
  },
} as const
type StartTry = { kind: 'none' } | { kind: 'ready', prep: StartPrep | null } | { kind: 'later', again: Millis | null }

/** The earlier rule ends and the start is pending: the phase is `pending`, the duties of a mapping 0.1 leave, and
 *  the documents of one that are under way are ended (`close`). No key is needed and nothing is read: this is
 *  the part of the start that cannot fail. What the start reads stays as it is (the tuples, their candidates,
 *  the kept probes, the keys; `phaseOf` says what the holder does meanwhile). A state whose phase is not `off`
 *  is left as it is. */
export function applyPending (state: Readonly<HolderState>): Applied {
  if (phaseOf(state) !== 'off') return { state: state as HolderState }
  const close = mappingsUnderWay(state)
  return { state: { ...state, duties: withoutMappingDuties(state), recognition: { phase: 'pending' } }, ...(close.length ? { close } : {}) }
}

/** The commit (see the header). Throws where what was prepared is not what this state takes: the engine binds a
 *  preparation to the state it read, so that is a fault. */
export function applyStart (state: Readonly<HolderState>, prep: StartPrep | null, when: Millis): Applied {
  if (recognitionOf(state) !== null) return { state: state as HolderState }
  const fresh = begun(state)
  if (fresh !== null) return { state: fresh }
  if (prep === null) throw new Error('recognition: the start was prepared on another state')
  const reg = carriedRegister(state as HolderState, prep.names)
  if (reg === null) throw new Error('recognition: the names prepared are not those of the probes this state keeps')
  // the start takes on every mapping it is to hand over, or it is not made: one that could not be issued (a key
  // of its pair does not answer, or the probe does not carry the entry the register reads from it) leaves the
  // start pending. A start that went on without it would be complete in name only: nothing reads the probe again
  // for it, also once the key answers
  if (prep.issued.some((i) => i.artifact === null)) throw new StartBlocked('recognition: a mapping the start is to take on could not be issued', when + START_UNREAD_MS)
  const out = commit(reg, { kind: 'upgraded' }, when, termsFor(state, prep.anchors), prep.issued)
  if (!out.ok) throw new Error('recognition: what the preparation issued is not what the start takes on')
  // 1, 2: the register; the duties of the earlier rule's mapping leave
  // (a duty of a version this library does not know is another library's: it stays as it is, here and below)
  const duties = withoutMappingDuties(state)
  // 3: the probe once more, in the order of the labels, eight an hour
  const held = tuplesOf(state)
  for (const [i, h] of [...out.reprobe].sort(cmp).entries()) {
    const at = held.find((x) => x.tuple.ownPairLabel === h)!
    const from: Dec = (BigInt(at.tuple.probeOut.seq) + 1n).toString()
    const id = `continuity:probe:${h}`
    if (Object.hasOwn(duties, id) && !isKnownDuty(duties[id]!)) throw new StartBlocked(`recognition: the start cannot begin, a duty of a version this library does not know stands where the probe of ${h} is to go out once more (${id})`, null)
    duties[id] = { kind: 'continuity', v: 1, id, relId: at.rel.id, tuple: h, step: 'probe', from, dueAt: when + Math.floor(i / REPROBES_AN_HOUR) * HOUR } satisfies ContinuityDuty
  }
  // 4
  const next = withDuty(withRecognition({ ...state, duties }, { register: out.register, anchors: prep.anchors }), when)
  // the earlier rule's machine is not ended where what replaces it could not run: the register has a mapping to
  // hand over, and under the id of the duty that does it stands one this library does not know
  if (nextHandOver(next, when) !== null && !(next.duties[RECOGNITION_DUTY]?.kind === RECOGNITION_DUTY && next.duties[RECOGNITION_DUTY].v === 1)) throw new StartBlocked('recognition: the start cannot begin, a duty this library does not know stands where the duty that hands the mappings over is to stand', null)
  // (nothing moves by the start: the relationships and contacts are the objects they were, and the register a
  // state starts with groups the tuples as its relationships hold them, each chain under its active head; the
  // rules of the commit hold both, invariants.ts)
  const close = mappingsUnderWay(state)
  return { state: next, ...(close.length ? { close } : {}) }
}
