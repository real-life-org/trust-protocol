// move-schedules — a deterministic scheduler for the two moves (src/rows-move.ts, and `format: 'logical'` in a
// configuration: src/rows-move-logical.ts) and their recovery
// (src/rows-clear.ts): actors (movers, cleaners, one old-port writer) on one stock of the reference store, run one
// store operation at a time, and every schedule within a bound enumerated by replay.
//
// Granularity: each store call of an actor is one step (readHead, get, scan, commit by kind; the old port's read
// and its conditional write are two steps). Between two steps of an actor lies only private computation, so the
// cut after a transaction and before its result is delivered is the same cut as before the actor's next call, and
// is not enumerated twice. A delayed start is a schedule like any other: an actor's first step is its first
// store call. At each commit the schedule may also choose `unknown` (written or not written; with `failed: true` in the
// configuration also `failed`), at most `unknowns` times per run.
//
// Bound: schedules with at most `switches` preemptions (a step of another actor while the last one is still
// waiting); a switch forced by an actor's end does not count. Every schedule within the bound is run, each from
// a fresh stock, by depth-first replay of prefixes.
//
// The old-port writer is an older library: it reads, and writes only over what it can read; it refuses the lock
// (codec-newer) and writes nothing over it. A write whose read came before the activation is still attempted.
//
// Every step is judged from a transaction history kept apart from the actors' own view: the stock before and
// after the step (head, rows, old value) read through a connection of the scheduler, and the actor that ran it.
// Row origin is tracked per key from that history, never from marks. Checked after every step and every run:
//
//   rows       a row is removed or overwritten only by the actor that wrote it, or, for a row of the initial
//              leftover, by a cleaner (whose discards run on its observed version chain: checked at each commit)
//   activation at most one; every `moved` result is the activation of that actor; the activated content is the
//              canonical form of the old value in force at the activation
//   old value  the latest accepted old bytes (a malformed value included) until the activation, the lock after it;
//              an old-port write after the activation is rejected
//   results    every result a value; `refused` and `already` (and a `stopped` without `changed`) only for an actor
//              none of whose commits was accepted or may have been (`ok` or `unknown`); at most one `cleared`
//   told       where a result says what is in force (`stock.inForce`) and whether rows are left, it is what the stock was when
//              the store last answered that actor
//   bound      no run takes more than STEP_CAP steps
import { jcs } from '../dist/core.js'
import { decodeState, encodeState } from '../dist/internal.js'
import { rowsStock, scriptedEntropy } from '../dist/testing.js'
import { ROWS_LOCK, chunkKey, loadRows } from '../dist/rows-format.js'
import { stageProgress } from '../dist/rows-move.js'
import { loadLogical } from '../dist/rows-logical.js'
import { checkOf, envelope, key, rowKey } from './rows-logical-fixture.mjs'

const STEP_CAP = 400
const DIST = process.env.RLTP_MOVE_DIST ?? new URL('../dist/', import.meta.url).href
const { moveRows } = await import(new URL('rows-move.js', DIST).href)
let moveLogical = null
try { ({ moveLogical } = await import(new URL('rows-move-logical.js', DIST).href)) } catch { /* a build without it */ }
/** per format: the mover, a row of a leftover, and the canonical text of an activated stock (null: it does not load) */
const FORMATS = {
  chunks: {
    move: (port, options) => moveRows(port, options),
    left: (i) => ({ key: chunkKey(1, i), value: `{${i}` }),
    text: async (conn) => { const got = await loadRows(conn, null); return got.kind === 'loaded' ? got.text : null },
  },
  logical: {
    move: (port, options) => moveLogical(port, { rowKey, ...options }),
    left: (i) => ({ key: key('contacts', `left-${i}`), value: envelope({ path: { tag: 'contacts', key: [`left-${i}`] } }, '{}') }),
    text: async (conn) => { const got = await loadLogical(conn, checkOf(), null); return got.kind === 'loaded' ? jcs(got.state) : null },
  },
}
let clearMoveRows = null
try { ({ clearMoveRows } = await import(new URL('rows-clear.js', DIST).href)) } catch { /* a build without the cleaner */ }
export const hasCleaner = clearMoveRows !== null

const ent = (n) => scriptedEntropy({ 'store.writer': new Uint8Array(16).fill(n) })
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }

/** One run of `config` under the choices `schedule`; returns the decision points after the prefix and any violation. */
async function runOnce (config, schedule) {
  const format = FORMATS[config.format ?? 'chunks']
  const stock = rowsStock()
  const obs = stock.connect()
  const old = obs.oldPort()
  const value = config.value
  await old.commit(null, value)
  const origin = new Map()
  let observed = null
  if (config.start === 'leftover') {
    const top = await obs.readHead()
    const n = config.leftRows ?? 1
    const put = Array.from({ length: n }, (_, i) => format.left(i))
    await obs.commit(top.version, { kind: 'stage', progress: stageProgress('dead', n, 'f'.repeat(64), n), put })
    for (const r of put) origin.set(r.key, 'leftover')
    observed = (await obs.readHead()).version
  }

  const snap = async () => {
    const top = await obs.readHead()
    const rows = new Map()
    let after
    for (;;) {
      const p = await obs.scan(after === undefined ? { from: '-', limit: 500 } : { from: '-', after, limit: 500 })
      for (const r of p.rows) rows.set(r.key, r.value)
      if (!p.more) break
      after = p.rows[p.rows.length - 1].key
    }
    const o = await old.read()
    return { kind: top.kind, version: top.version ?? null, rows, old: o.state, oldVersion: o.version, oldText: typeof o.state === 'string' ? o.state : jcs(o.state) }
  }

  const procs = config.actors.map((spec, id) => ({ id, spec, pending: null, done: false, result: undefined, error: undefined, ready: deferred(), accepted: 0, chain: spec.kind === 'cleaner' ? [observed] : null }))
  const violation = { message: null }
  const fail = (m) => { if (violation.message === null) violation.message = m }

  const gated = (p, op, info, fn) => new Promise((resolve, reject) => { p.pending = { op, info, fn, resolve, reject }; p.ready.resolve() })
  const portOf = (p) => {
    const conn = stock.connect()
    return {
      readHead: () => gated(p, 'readHead', {}, () => conn.readHead()),
      get: (k, v) => gated(p, 'get', {}, () => conn.get(k, v)),
      scan: (r, v) => gated(p, 'scan', {}, () => conn.scan(r, v)),
      commit: (x, c) => gated(p, `commit:${c.kind}`, { expected: x, change: c }, () => conn.commit(x, c)),
    }
  }
  for (const p of procs) {
    const s = p.spec
    let body
    if (s.kind === 'mover') {
      const port = portOf(p)
      body = () => format.move(port, { entropy: ent(s.mark), ...(s.options ?? {}) })
    } else if (s.kind === 'cleaner') {
      const port = portOf(p)
      body = () => clearMoveRows(port, { expectedMovingVersion: observed, predecessorEnded: true, ...(s.options ?? {}) })
    } else {
      body = async () => {
        const r = await gated(p, 'oldRead', {}, () => old.read())
        // an older library refuses the lock as newer than itself (codec-newer) and writes nothing over it
        if (r.state === ROWS_LOCK) return { ok: false, reason: 'lock' }
        return gated(p, 'oldCommit', { version: r.version }, () => old.commit(r.version, s.value))
      }
    }
    Promise.resolve().then(body).then((r) => { p.result = r; p.done = true; p.ready.resolve() }, (e) => { p.error = e; p.done = true; p.ready.resolve() })
  }
  for (const p of procs) await p.ready.promise

  let state = await snap()
  let oldBytes = typeof value === 'string' ? value : jcs(value)
  let activation = null
  const points = []
  const log = []
  let prev = -1, switches = 0, unknowns = 0
  for (let pos = 0; ; pos++) {
    const alive = procs.filter((p) => !p.done)
    if (alive.length === 0) break
    if (pos >= STEP_CAP) { fail(`more than ${STEP_CAP} steps`); break }
    const prevAlive = prev >= 0 && !procs[prev].done
    let choice
    if (pos < schedule.length) choice = schedule[pos]
    else choice = { a: prevAlive ? prev : alive[0].id }
    const p = procs[choice.a]
    if (p === undefined || p.done) { fail(`schedule names an actor that is not waiting at ${pos}`); break }
    if (pos >= schedule.length) {
      points.push({ pos, prev, prevAlive, alive: alive.map((q) => q.id), ops: Object.fromEntries(alive.map((q) => [q.id, q.pending.op])), switches, unknowns, chosen: choice })
    }
    if (prevAlive && choice.a !== prev) switches++
    if (choice.f) unknowns++
    prev = choice.a
    const pend = p.pending
    p.pending = null
    p.ready = deferred()
    if (choice.f) obs.fail(choice.f === 'no' ? { end: 'failed' } : { end: 'unknown', written: choice.f === 'uw' })
    let out, err
    try { out = await pend.fn() } catch (e) { err = e }
    const before = state
    try { state = await snap() } catch (e) { fail(`the stock cannot be read after ${p.spec.kind}${p.id}:${pend.op}: ${e.message}`); if (err !== undefined) pend.reject(err); else pend.resolve(out); break }
    const end = err !== undefined ? (err.code ?? 'error') : (out?.ok === false ? out.reason : 'ok')
    p.lastKind = state.kind
    log.push(`${p.spec.kind[0]}${p.id}:${pend.op}${choice.f ? `(${choice.f})` : ''}=${end}`)
    if (pend.op.startsWith('commit:') && (end === 'ok' || end === 'unknown')) p.accepted++
    // the cleaner's chain: each discard on the version its previous successful discard returned
    if (p.spec.kind === 'cleaner' && pend.op.startsWith('commit:')) {
      if (pend.info.expected !== p.chain[p.chain.length - 1]) fail(`cleaner ${p.id} committed off its observed chain`)
      if (end === 'ok') p.chain.push(out.version)
    }
    // rows: removed or overwritten only by their writer, or a leftover row by a cleaner
    const who = `${p.spec.kind}${p.id}`
    for (const [k, v] of before.rows) {
      const o = origin.get(k)
      const removed = !state.rows.has(k), overwritten = state.rows.has(k) && state.rows.get(k) !== v
      if (!removed && !overwritten) continue
      // `historical`: for running this scheduler against the build before the split, where a mover holding the
      // statement cleared the leftover itself; never set for the current build
      const allowed = o === p.id || (o === 'leftover' && (p.spec.kind === 'cleaner' || (config.historical === true && p.spec.options?.predecessorEnded === true)))
      if (!allowed) fail(`${who} ${removed ? 'removed' : 'overwrote'} ${k} of ${o === 'leftover' ? 'the leftover' : `actor ${o}`}`)
      if (removed) origin.delete(k)
    }
    for (const [k, v] of state.rows) if (!before.rows.has(k) || before.rows.get(k) !== v) origin.set(k, p.id)
    // activation
    if (before.kind !== 'records' && state.kind === 'records') {
      if (activation !== null) fail('a second activation')
      let text = null
      try { text = encodeState(decodeState(before.old)) } catch { fail('activated over an old value that does not decode') }
      activation = { actor: p.id, text }
    }
    // the old value
    if (pend.op === 'oldCommit') {
      if (end === 'ok') {
        if (before.kind === 'records') fail('an old-port write after the activation was accepted')
        oldBytes = typeof p.spec.value === 'string' ? p.spec.value : jcs(p.spec.value)
      } else if (before.kind !== 'records' && pend.info.version === before.oldVersion) fail('a current old-port write was rejected')
    }
    if (state.kind === 'records') { if (state.old !== ROWS_LOCK) fail('the lock does not stand after the activation') } else if (state.oldText !== oldBytes) fail('the latest accepted old value is not what the old port reads')
    // deliver
    if (err !== undefined) pend.reject(err); else pend.resolve(out)
    await p.ready.promise
  }

  // results
  const results = procs.map((p) => p.result)
  for (const p of procs) {
    if (p.error !== undefined) { fail(`actor ${p.id} threw: ${p.error?.message ?? p.error}`); continue }
    const r = p.result
    if (p.spec.kind === 'writer') continue
    if (r === undefined || typeof r !== 'object' || typeof r.kind !== 'string') { fail(`actor ${p.id}: no result value`); continue }
    const nothing = r.kind === 'refused' || r.kind === 'already' || (r.kind === 'stopped' && r.changed === false)
    if (nothing && p.accepted > 0) fail(`actor ${p.id} reported ${r.kind} after ${p.accepted} accepted commits`)
    if (r.kind === 'stopped' && r.changed === false && p.accepted > 0) fail(`actor ${p.id}: stopped without change after an accepted commit`)
    // what a mover says is in force is what the stock was when the store last answered it
    if (config.format === 'logical' && p.spec.kind === 'mover' && typeof r.stock?.inForce !== 'string') fail(`actor ${p.id} says nothing of the stock`)
    if (r.stock !== undefined) {
      const { inForce, leftover } = r.stock
      if (inForce !== 'unknown' && inForce !== { records: 'rows', empty: 'none' }[p.lastKind] && !(inForce === 'old-value' && ['legacy', 'moving'].includes(p.lastKind))) fail(`actor ${p.id} says ${inForce} in force, the stock was ${p.lastKind}`)
      if (leftover === false && p.lastKind === 'moving') fail(`actor ${p.id} says that nothing is left, the stock was moving`)
    }
    if (r.kind === 'moved' && (activation === null || activation.actor !== p.id)) fail(`actor ${p.id} reported moved without its own activation`)
  }
  if (results.filter((r) => r?.kind === 'cleared').length > 1) fail('two cleaners cleared')
  if (activation !== null && activation.text !== null) {
    if ((await format.text(obs)) !== activation.text) fail('the activated content is not the canonical form of the source at the activation')
  }
  return { points, log, results: results.map((r) => (r === undefined ? null : [r.kind, r.reason ?? null])), violation: violation.message, schedule }
}

/**
 * Every schedule of `config` with at most `switches` preemptions and `unknowns` injected unknown outcomes; stops
 * collecting after `maxViolations`. Returns the number of runs, the violations (each with its step log) and the
 * time taken.
 */
export async function explore (config, { switches = 2, unknowns = 0, maxViolations = 1, maxRuns = Infinity } = {}) {
  const t0 = Date.now()
  const stack = [[]]
  let runs = 0
  const violations = []
  while (stack.length > 0 && runs < maxRuns) {
    const prefix = stack.pop()
    const r = await runOnce(config, prefix)
    runs++
    if (r.violation !== null) {
      violations.push({ message: r.violation, log: r.log, results: r.results })
      if (violations.length >= maxViolations) break
    }
    const choices = [...prefix]
    for (const pt of r.points) {
      for (const b of pt.alive) {
        const commit = pt.ops[b].startsWith('commit:')
        for (const f of commit && pt.unknowns < unknowns ? [undefined, 'uw', 'un', ...(config.failed === true ? ['no'] : [])] : [undefined]) {
          if (b === pt.chosen.a && f === pt.chosen.f) continue
          const sw = pt.switches + (pt.prevAlive && b !== pt.prev ? 1 : 0)
          if (sw > switches) continue
          stack.push([...choices.slice(0, pt.pos), f ? { a: b, f } : { a: b }])
        }
      }
      choices[pt.pos] = pt.chosen
    }
  }
  return { runs, violations, ms: Date.now() - t0, complete: stack.length === 0 }
}
