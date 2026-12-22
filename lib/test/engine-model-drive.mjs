// The drivers of the model comparison (engine-rows-model.test.mjs, engine-logical-model.test.mjs): an engine on a
// row format against the engine on the old `Store` as its model: generated sequences
// (seeded) of acts, repeats, latch writes, views, foreign commits by a second engine, conflicts, faults of the
// record store (`failed`, `unknown` written and not written, `abort after n`, `full`) and failing reads, each
// step run on both. Both sides get the same domain entropy (attempt ids are drawn apart, under `store.writer`)
// and the same acts. Compared at every step: the return or the error code of the step, and every
// announcement of every engine (its commitSeq and events); at the end, after a view on both, the decoded
// state of a fresh opening on each stock.
//
// A fault the old store has no equivalent for is modelled by its outcome: a commit the record store confirms
// as not written (`failed`, `abort`, `full`, answered `store-commit`) is, on the model, a commit that threw
// before writing (answered `unknown-commit-outcome`, settled silently by the next call): the same durable
// state, the same announcements, the same entropy drawn.
//
// What the model cannot judge, and the generator therefore leaves out: a foreign commit between an `unknown`
// of a non-journaled commit (a latch write, a non-human act) and its settling. The old engine settles by
// comparing the whole stored state with the text it wrote, so a foreign commit hides a landed non-journaled
// commit from it; the rows engine finds its attempt (review §9: after a foreign commit the old model is no
// oracle for physical proofs). That case is pinned by engine-rows.test.mjs instead.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createEngine } from '../dist/engine.js'
import { seedKeys, InfraError } from '../dist/index.js'
import { InMemoryStore } from '../dist/testing.js'
import { jcs } from '../dist/core.js'

const keys = seedKeys(new Uint8Array(64).fill(5))
const T0 = Date.parse('2026-12-20T10:00:00Z')

/** Entropy by purpose, from a seed: the same values for the same seed, purpose and count. */
function entropyOf (seed) {
  const count = new Map()
  const next = (purpose, n) => {
    const c = (count.get(purpose) ?? 0) + 1
    count.set(purpose, c)
    const out = new Uint8Array(n)
    for (let i = 0; i < n; i += 32) out.set(createHash('sha256').update(`${seed}/${purpose}/${c}/${i}`).digest().subarray(0, Math.min(32, n - i)), i)
    return out
  }
  return {
    bytes: (purpose, n) => next(purpose, n),
    id (purpose) {
      const b = next(purpose, 16)
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
      const h = Buffer.from(b).toString('hex')
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
    },
  }
}

const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

const revision = (state) => String(BigInt(state.profile.revision) + 1n)
const mod = (hooks) => ({
  name: 'o',
  commands: {
    'o.note': {
      human: true,
      async prepare () { const h = hooks.prepare; hooks.prepare = undefined; if (h) await h() },
      apply: (state, _p, input) => ({ state: { ...state, profile: { body: { ...state.profile.body, note: input.text }, revision: revision(state) } }, events: [{ type: 'profile.updated', contactId: null }] }),
    },
    // non-human, its value drawn from the domain entropy: the same on both sides only if both drew alike
    'o.draw': {
      human: false,
      prepare: async (ctx) => ctx.entropy.id('doc.id'),
      apply: (state, p) => ({ state: { ...state, profile: { body: { ...state.profile.body, drawn: p.value }, revision: revision(state) } } }),
    },
    'o.latch': { human: true, apply: (state) => ({ ok: false, code: 'gate-expired', latch: { ...state } }) },
  },
})

/** The old store with the faults of the model: a commit that throws after or before writing, a read that throws. */
function modelStore (inner) {
  const s = {
    plan: [],
    reads: 0,
    async read () { if (s.reads > 0) { s.reads--; throw new Error('the read failed') } return inner.read() },
    async commit (v, next) {
      const how = s.plan.shift()
      if (how === 'lost') throw new Error('lost before writing')
      const r = await inner.commit(v, next)
      if (how === 'landed') throw new Error('lost after writing')
      return r
    },
  }
  return s
}

/** One side: the engine, a foreign engine on the same stock, and what each announced. */
async function sides (format) {
  const stock = format.stock()
  const inner = new InMemoryStore()
  const store = modelStore(inner)
  const hooksR = {}, hooksM = {}, hooksFR = {}, hooksFM = {}
  const R = (await format.engine({ keys, entropy: entropyOf('main') }, [mod(hooksR)], {}, { stock })).engine
  const M = await createEngine({ store, keys, entropy: entropyOf('main') }, [mod(hooksM)])
  const FR = (await format.engine({ keys, entropy: entropyOf('foreign') }, [mod(hooksFR)], {}, { stock })).engine
  const FM = await createEngine({ store: inner, keys, entropy: entropyOf('foreign') }, [mod(hooksFM)])
  const heard = { R: [], M: [], FR: [], FM: [] }
  for (const [k, e] of Object.entries({ R, M, FR, FM })) e.subscribe((c) => { heard[k].push(jcs(c)) })
  return { stock, inner, store, R, M, FR, FM, hooksR, hooksM, heard }
}

const outcome = async (p) => {
  try { return jcs({ ok: await p }) } catch (e) { return jcs({ error: e instanceof InfraError ? e.code : String(e) }) }
}

/** A generated sequence: [kind, ...] steps. */
function generate (rnd, length) {
  const steps = []
  let notes = 0
  /** a commit of unknown outcome that the journal does not tell (latch, non-human) may stand unsettled */
  let silent = false
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)]
  for (let i = 0; i < length; i++) {
    const kinds = ['note', 'note', 'draw', 'latch', 'view', 'repeat', 'conflict', 'fault', 'fault', 'failRead', ...(silent ? [] : ['foreign'])]
    const k = pick(kinds)
    if (k === 'repeat' && notes === 0) { i--; continue }
    if (k === 'note') steps.push(['note', ++notes])
    else if (k === 'repeat') steps.push(['repeat', 1 + Math.floor(rnd() * notes)])
    else if (k === 'conflict') steps.push(['conflict', ++notes])
    else if (k === 'fault') {
      const fault = pick(['failed', 'unknown-written', 'unknown-lost', 'abort', 'full'])
      const act = pick(['note', 'draw', 'latch'])
      steps.push(['fault', fault, act, act === 'note' ? ++notes : 0])
      silent = fault === 'unknown-written' && act !== 'note'
      continue
    } else if (k === 'failRead') {
      // the call fails before it runs, so an attempt it would have settled stays unsettled
      steps.push(['failRead', pick(['view', 'note']), ++notes])
      continue
    } else steps.push([k])
    silent = false
  }
  return steps
}

/**
 * One generated sequence on `format` ({ stock(), engine(ports, modules, opts, opening) }) and on the model.
 * `restarts`: after every step, a fresh opening on each stock reads the same state (each restart point).
 */
export async function run (format, seed, { restarts = false } = {}) {
  const rnd = mulberry(seed)
  const steps = generate(rnd, 10 + Math.floor(rnd() * 11))
  const w = await sides(format)
  const { stock, store, R, M, FR, FM, hooksR, hooksM, heard } = w
  let when = T0
  const both = async (step, r, m) => {
    const a = await outcome(r()), b = await outcome(m())
    return [a, b]
  }
  const note = (e, i, at) => () => e.act('o.note', { text: `n${i}` }, at, { actId: `a${i}` })
  const acts = {
    note: (e, i, at) => note(e, i, at),
    draw: (e, _i, at) => () => e.act('o.draw', null, at),
    latch: (e, _i, at) => () => e.act('o.latch', null, at, { actId: `l${at}` }),
  }
  for (const [n, step] of steps.entries()) {
    when += 1000
    const label = `seed ${seed} step ${n} ${JSON.stringify(step)} of ${JSON.stringify(steps)}`
    let [a, b] = []
    const [kind] = step
    if (kind === 'note') [a, b] = await both(step, note(R, step[1], when), note(M, step[1], when))
    else if (kind === 'repeat') [a, b] = await both(step, note(R, step[1], when), note(M, step[1], when))
    else if (kind === 'draw') [a, b] = await both(step, acts.draw(R, 0, when), acts.draw(M, 0, when))
    else if (kind === 'latch') [a, b] = await both(step, acts.latch(R, 0, when), acts.latch(M, 0, when))
    else if (kind === 'view') [a, b] = await both(step, () => R.snapshot(), () => M.snapshot())
    else if (kind === 'foreign') {
      [a, b] = await both(step, note(FR, `f${n}`, when), note(FM, `f${n}`, when))
    } else if (kind === 'conflict') {
      const at = when
      hooksR.prepare = async () => { await FR.act('o.note', { text: `c${n}` }, at, { actId: `c${n}` }) }
      hooksM.prepare = async () => { await FM.act('o.note', { text: `c${n}` }, at, { actId: `c${n}` }) }
      ;[a, b] = await both(step, note(R, step[1], when), note(M, step[1], when))
    } else if (kind === 'fault') {
      const [, fault, act, i] = step
      const conn = stock.connect()
      if (fault === 'failed') conn.fail({ end: 'failed' })
      if (fault === 'abort') conn.fail({ end: 'abort', after: 1 + Math.floor(rnd() * 3) })
      if (fault === 'full') conn.fail({ end: 'full' })
      if (fault === 'unknown-written') conn.fail({ end: 'unknown', written: true })
      if (fault === 'unknown-lost') conn.fail({ end: 'unknown', written: false })
      store.plan.push(fault === 'unknown-written' ? 'landed' : 'lost')
      ;[a, b] = await both(step, acts[act](R, i, when), acts[act](M, i, when))
      // modelled by its outcome: confirmed not written on rows, thrown before writing on the old store
      if (['failed', 'abort', 'full'].includes(fault)) {
        assert.deepEqual([a, b], [jcs({ error: 'store-commit' }), jcs({ error: 'unknown-commit-outcome' })], label)
        a = b
      }
    } else if (kind === 'failRead') {
      stock.connect().failRead()
      store.reads++
      const [, op, i] = step
      ;[a, b] = op === 'view'
        ? await both(step, () => R.snapshot(), () => M.snapshot())
        : await both(step, note(R, i, when), note(M, i, when))
    }
    if (kind === 'view') { a = jcs(JSON.parse(a).ok.state); b = jcs(JSON.parse(b).ok.state) }
    if (kind === 'failRead' && step[1] === 'view' && !a.includes('error')) { a = jcs(JSON.parse(a).ok.state); b = jcs(JSON.parse(b).ok.state) }
    assert.equal(a, b, `return: ${label}`)
    assert.deepEqual(heard.R, heard.M, `announcements of the engine: ${label}`)
    assert.deepEqual(heard.FR, heard.FM, `announcements of the foreign engine: ${label}`)
    if (restarts) {
      // a restart here: what a fresh opening on each stock reads (an attempt of unknown outcome is not its own)
      const r = (await format.engine({ keys, entropy: entropyOf(`restart ${n}`) }, [mod({})], {}, { stock })).engine
      const m = await createEngine({ store: w.inner, keys, entropy: entropyOf(`restart ${n}`) }, [mod({})])
      assert.equal(jcs((await r.snapshot()).state), jcs((await m.snapshot()).state), `restart after ${label}`)
      await r.close(); await m.close()
    }
  }
  // settle on both, then a fresh opening on each stock reads the same state
  const ra = await R.snapshot(), ma = await M.snapshot()
  assert.equal(jcs(ra.state), jcs(ma.state), `final view: seed ${seed}`)
  assert.deepEqual(heard.R, heard.M, `final announcements: seed ${seed}`)
  const R2 = (await format.engine({ keys, entropy: entropyOf('again') }, [mod({})], {}, { stock, predecessorEnded: rnd() < 0.5 })).engine
  const M2 = await createEngine({ store: w.inner, keys, entropy: entropyOf('again') }, [mod({})])
  assert.equal(jcs((await R2.snapshot()).state), jcs((await M2.snapshot()).state), `after reopening: seed ${seed}`)
  // and the reopened engine writes: the old attempts it took over or carries stay consistent
  assert.equal(await outcome(R2.act('o.note', { text: 'end' }, when + 1000, { actId: 'end' })), await outcome(M2.act('o.note', { text: 'end' }, when + 1000, { actId: 'end' })))
  return steps
}

/** Every kind of step ran over the sequences, each fault on each kind of act. */
export function coverage (all) {
  const seen = new Map()
  for (const steps of all) for (const s of steps) { const k = s[0] === 'fault' ? `fault:${s[1]}:${s[2]}` : s[0] === 'failRead' ? `failRead:${s[1]}` : s[0]; seen.set(k, (seen.get(k) ?? 0) + 1) }
  for (const f of ['failed', 'unknown-written', 'unknown-lost', 'abort', 'full']) for (const act of ['note', 'draw', 'latch']) assert.ok(seen.get(`fault:${f}:${act}`) > 0, `fault ${f} on ${act}`)
  for (const k of ['note', 'repeat', 'draw', 'latch', 'view', 'foreign', 'conflict', 'failRead:view', 'failRead:note']) assert.ok(seen.get(k) > 0, k)
}
