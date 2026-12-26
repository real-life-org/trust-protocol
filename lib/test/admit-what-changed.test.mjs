// Admission by identity (codec.ts `admitFrozenCanonical`, used by engine-logical.ts): an object that already
// passed a validator as part of a deep-frozen tree is not validated by it again, so a commit of the logical rows
// test format validates only what the act changed. What must hold, and how it is held here:
//
// 1. The same verdict as `admitCanonical`, on every state: at every commit of real acts on real holders of the
//    logical format (every scenario of delta-stock.mjs, and generated sequences of acts under fixed seeds, on a
//    stock that keeps the recognition register, as every holder does), both forms admit the diff's state; and on each admitted
//    snapshot a table of falsifications over every part of the cut (a fresh invalid entry in every map, a fresh
//    invalid container in place of every value part beside the unchanged ones, the cross-checks, an earlier Type
//    URI in every place the refusal reads) is refused by both forms with the same error class, code, message and
//    path. Compared field by field, never by deepEqual of a state.
// 2. The memo is kept per validator: every object entry of one map put, as the very same object, into every other
//    map: both forms give the same verdict.
// 3. Nothing is recorded from what is not frozen: a root that is not frozen (the full check, nothing recorded),
//    and a frozen root over containers that are not frozen; each made invalid in place and admitted again.
// 4. A refused admission records nothing and leaves nothing behind: the same tree is refused again, a plain
//    admission afterwards skips nothing, and the next memoising admission of a valid state passes.
// 5. Cross-checks are skipped only for the very same pair of slices that passed them.
// 6. Cost, counted (admitTally: the child validations the combinators ran, `runs`, and those skipped, `hits`), never
//    timed: one send on a stock of n and of 10n contacts runs the same number of validations, at most BOUND, while
//    the plain form grows with n; the first commit after a cold opening likewise.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stocks, SCENARIOS, open } from './delta-stock.mjs'
import { inflate } from './rows-proxy.mjs'
import { diff } from '../dist/rows-diff.js'
import { CutError } from '../dist/rows-cut.js'
import { PARTS } from './rows-generator.mjs'
import { admitCanonical, admitFrozenCanonical, admitTally } from '../dist/codec.js'
import { freezeDeep } from '../dist/util-freeze.js'

const T = { timeout: 600_000 }
/** a task type in the form before Delivery 0.84 */
const EARLIER = 'https://real-life.org/trust-tasks/profile/0.1'
const DAY = 86_400_000

/** what a call threw, as the fields compared: class, name, code, message, path; null when it returned */
function verdict (fn) {
  try { fn(); return null } catch (e) {
    return { cls: e?.constructor?.name, name: e?.name, code: e?.code, message: e?.message, path: e?.path }
  }
}
/** both forms on one tree: plain first (it records nothing), then the memoising one */
function both (tree) {
  return { plain: verdict(() => admitCanonical(tree)), memo: verdict(() => admitFrozenCanonical(tree)) }
}
function assertSame (tree, what) {
  const v = both(tree)
  assert.deepEqual(v.memo, v.plain, `${what}: the memoising form ${JSON.stringify(v.memo)}, the plain form ${JSON.stringify(v.plain)}`)
  return v.plain
}
const tally = () => ({ runs: admitTally.runs, hits: admitTally.hits })
const counted = (fn) => { admitTally.runs = 0; admitTally.hits = 0; fn(); return tally() }

const isRecord = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const get = (o, at) => at.reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), o)
/** `o` with `value` at `at`: the containers on the way copied (fresh), everything else the very objects of `o` */
function setAt (o, [k, ...rest], value) {
  const copy = Array.isArray(o) ? [...o] : { ...o }
  copy[k] = rest.length === 0 ? value : setAt(o[k], rest, value)
  return copy
}
/** several changes in a row */
const change = (o, ...pairs) => pairs.reduce((s, [at, v]) => setAt(s, at, v), o)

/** The diff's state of `next` over the admitted snapshot `before`, or null where the cut refuses `next` (then the
 *  admission is never reached). */
function stateOf (before, next) {
  try { return diff(before, next).state } catch (e) {
    if (e instanceof CutError) return null
    throw e
  }
}

// ── the falsifications ─────────────────────────────────────────────────

/** an outbox item as another device of the person adopted it (codec 10): one attempt, submitted once, with its
 *  envelope (a delivered star has none, and an open item needs one: a stand-in, so the item breaks no other rule) */
const adoptedOf = (item) => {
  const { nextAttemptAt: _n, ...rest } = item
  return { ...rest, envelope: item.envelope ?? { rkid: item.recipient.keyAgreement, epk: 'e', nonce: 'n', ciphertext: 'c' }, adopted: true, attempt: 1, history: [{ status: 'submitted', at: item.history[0].at, attempt: 1 }] }
}
/** an act and an outbox digest it names, or null */
function namedItem (s) {
  for (const [a, act] of Object.entries(s.acts)) for (const d of act.outboundDigests) if (Object.hasOwn(s.outbox, d)) return { a, d }
  return null
}
const sortedWith = (xs, x) => [...xs, x].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0))
/** a valid group of codec 16 with nothing in it */
const groupOf = (id) => ({ id, name: 'G', memberLabel: 'm', rules: { vouchThreshold: '1' }, listed: false, phase: 'member', roster: {}, invitations: {}, evidence: {}, preludes: {}, syncs: {} })
const invitationOf = (threadId, type) => ({ invitee: 'i', keyAgreement: 'k', contactId: 'c', rkid: 'r', threadId, credDigest: 'cd', invite: { type }, validUntil: 1 })
const receivedOf = (credDigest, type) => ({ credDigest, group: 'g', name: 'n', memberLabel: 'm', invite: { type }, promptId: 'p', validUntil: 1, status: 'open', at: 1 })

/**
 * The table: per part of the cut, the falsifications of an admitted snapshot `s`, each `[name, next, kind]`, kind
 * `shape` for the codec's shape, `cross` for a cross-check, `type` for an earlier Type URI.
 */
function falsifications (s) {
  const out = []
  for (const p of PARTS) {
    const c = get(s, p.at)
    if (c === undefined) continue
    if (p.kind === 'map') {
      const keys = Object.keys(c)
      if (keys.length > 0) {
        const e = c[keys[0]]
        // (a) a fresh entry, invalid, beside the unchanged ones
        out.push([`${p.tag}: an entry with an unknown member`, setAt(s, [...p.at, keys[0]], isRecord(e) ? { ...e, zz: 1 } : 42), 'shape'])
      }
      out.push([`${p.tag}: a new entry of the wrong form`, setAt(s, [...p.at, 'zz-new'], p.id !== undefined ? { [p.id]: 'zz-new' } : 42), 'shape'])
    } else if (p.kind === 'map2') {
      const outer = Object.keys(c)
      if (outer.length > 0) {
        const inner = c[outer[0]]
        const ik = Object.keys(inner)
        if (ik.length > 0) out.push([`${p.tag}: an inner entry with an unknown member`, setAt(s, [...p.at, outer[0], ik[0]], isRecord(inner[ik[0]]) ? { ...inner[ik[0]], zz: 1 } : 42), 'shape'])
        out.push([`${p.tag}: a new inner entry of the wrong form`, setAt(s, [...p.at, outer[0], 'zz-new'], 42), 'shape'])
      }
      out.push([`${p.tag}: a new inner map with an entry of the wrong form`, setAt(s, [...p.at, 'zz-new'], { m: 42 }), 'shape'])
    } else if (p.kind === 'set' || p.kind === 'chain' || p.kind === 'flags') {
      // (a list cut by its elements is refused by the cut itself, whatever is wrong with it)
      out.push([`${p.tag}: a value of the wrong form`, setAt(s, p.at, p.kind === 'flags' ? { ...c, dormant: [42] } : [42]), 'shape'])
    } else if (p.kind === 'facts') {
      out.push([`${p.tag}: a list of the wrong form`, setAt(s, [...p.at, 'candidates'], { zz: 42 }), 'shape'])
    } else if (p.kind === 'value') {
      // (b) a fresh container in place of a value part, its siblings unchanged
      out.push([`${p.tag}: a value of the wrong form`, setAt(s, p.at, p.shape === 'array' ? [42] : { zz: 1 }), 'shape'])
    } else if (p.tag !== 'codec') {
      out.push([`${p.tag}: a scalar out of range`, setAt(s, p.at, typeof c === 'number' ? -1 : 'x'), 'shape'])
    }
  }
  // (c) the cross-checks
  const named = namedItem(s)
  if (named !== null) {
    const { a, d } = named
    const adopted = adoptedOf(s.outbox[d])
    out.push(['an act names an adopted outbox item (acts unchanged)', change(s, [['outbox', d], adopted], [['own', 'legacy'], sortedWith(s.own.legacy, d)]), 'cross'])
    const unnamed = s.acts[a].outboundDigests.filter((x) => x !== d)
    out.push(['an adopted outbox item not named in own.legacy', change(s, [['outbox', d], adopted], [['acts', a, 'outboundDigests'], unnamed]), 'cross'])
  }
  out.push(['an own record that does not read', setAt(s, ['own', 'records', 'own:zz'], { raw: 'zz', v: 'x', at: 1 }), 'cross'])
  out.push(['an own acknowledgement fact not under what it was judged on', setAt(s, ['own', 'acks', 'zz'], { ref: 'r', threadId: 't', rkid: 'k', issuer: 'i', keyAgreement: 'ka', at: 1 }), 'cross'])
  out.push(['own.legacy not sorted', setAt(s, ['own', 'legacy'], ['b', 'a']), 'cross'])
  // (d) an earlier Type URI in every place the refusal reads
  // (an item with its envelope: a delivered star without one would, under any other type, break the shape first)
  const d0 = Object.keys(s.outbox).find((d) => s.outbox[d].envelope !== undefined)
  if (d0 !== undefined) out.push(['an outbox item of an earlier type', setAt(s, ['outbox', d0, 'type'], EARLIER), 'type'])
  out.push(['a received invitation of an earlier type', setAt(s, ['joining', 'invites', 'zz'], receivedOf('zz', EARLIER)), 'type'])
  const g = (mod) => setAt(s, ['groups', 'g-zz'], { ...groupOf('g-zz'), ...mod })
  out.push(["a group's invitation of an earlier type", g({ invitations: { t1: invitationOf('t1', EARLIER) } }), 'type'])
  out.push(["a group's evidence whose invite is of an earlier type", g({ evidence: { e1: { invite: { type: EARLIER }, accept: { type: 'x' }, vouches: [], at: 1 } } }), 'type'])
  out.push(["a group's evidence whose accept is of an earlier type", g({ evidence: { e1: { invite: { type: 'x' }, accept: { type: EARLIER }, vouches: [], at: 1 } } }), 'type'])
  return out
}

/** The table on one admitted snapshot: each falsification refused by both forms alike. Returns what was seen. */
function judgeTable (s, seen) {
  assert.equal(verdict(() => admitFrozenCanonical(s)), null, 'the snapshot passes')
  for (const [name, next, kind] of falsifications(s)) {
    const st = stateOf(s, next)
    if (st === null) { seen.cut.add(name); continue }
    const plain = assertSame(st, name)
    assert.notEqual(plain, null, `${name}: refused`)
    if (kind === 'type') assert.equal(plain.code, 'codec-type-uri', `${name}: ${plain.message}`)
    else assert.equal(plain.code, 'shape', `${name}: ${plain.message}`)
    seen.refused.add(name)
    // the snapshot still passes after the refusal, in both forms
    assert.equal(verdict(() => admitFrozenCanonical(s)), null, `${name}: the snapshot still passes`)
  }
}

/** every commit of a holder's run: the diff's state of each, admitted alike by both forms (a valid state) */
function judgeCommits (commits, what) {
  for (const [i, c] of commits.entries()) {
    const st = stateOf(c.before, c.next)
    assert.notEqual(st, null, `${what} #${i}: the cut takes the act's state`)
    assert.equal(assertSame(st, `${what} #${i}`), null, `${what} #${i}: admitted`)
  }
}

/** a deterministic generator (mulberry32) */
function prng (seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A generated sequence of `steps` acts of the hub (and of its last peer towards it) under `seed`. */
async function generated (s, seed, steps) {
  const { H, P, at } = await open(s, `gen-${seed}`)
  const r = prng(seed)
  let t = s.when + 1000
  let lastSent = null
  const ops = {
    async send () { const x = await H.h.sendMessage(s.hubContact, `m${t}`, at(t)); if (x.ok) lastSent = x.outbound[0] },
    async receive () {
      const x = await P.h.sendMessage(s.peerContact, `q${t}`, at(t))
      if (x.ok) await H.h.receive(x.outbound[0].envelope, t + 10)
    },
    async report () { if (lastSent !== null) await H.h.report({ digest: lastSent.digest, status: r() < 0.5 ? 'accepted' : 'delivered' }, t) },
    async tick () { t += Math.floor(r() * 40) * DAY; await H.h.tick(t) },
    async trust () { await H.h.trust(s.hubContact, at(t)) },
    async setClass () { await H.h.setClass(s.hubContact, 'star', ['on', 'off', 'default'][Math.floor(r() * 3)], at(t)) },
    async resume () { await H.h.resume(t) },
  }
  const names = Object.keys(ops)
  for (let i = 0; i < steps; i++) {
    t += 1000 + Math.floor(r() * 60_000)
    await ops[names[Math.floor(r() * names.length)]]()
  }
  return { H, commits: H.commits }
}

const stockOf = async () => { for await (const s of stocks([2], { logical: true })) return { ...s, logical: true } }

test('the same verdict as admitCanonical at every commit of real acts, and on a table of falsifications over every part of the cut', T, async () => {
  const seen = { refused: new Set(), cut: new Set() }
  let commits = 0
  {
    const s = await stockOf()
    judgeTable(s.hub, seen)
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const cs = await run(s)
      judgeCommits(cs, name)
      commits += cs.length
      if (cs.length > 0) judgeTable(diff(cs.at(-1).before, cs.at(-1).next).state, seen)
    }
    for (const seed of [1, 2, 3]) {
      const { H, commits: cs } = await generated(s, seed, 30)
      judgeCommits(cs, `seed ${seed}`)
      commits += cs.length
      // the table on the holder's own snapshot: the very tree its engine admitted last
      judgeTable(await H.snapshot(), seen)
    }
  }
  console.log(`# commits judged: ${commits}; falsifications refused: ${seen.refused.size} kinds; refused by the cut before the admission: ${[...seen.cut].join(", ")}`)
  assert.ok(commits > 100, `commits judged: ${commits}`)
  // the table reached every kind of place: every part of the cut with an entry or a value, every cross-check, every
  // place of the Type-URI refusal (the stock with the register has its maps)
  for (const p of PARTS.filter((q) => q.kind !== 'scalar')) assert.ok([...(['set', 'chain', 'flags'].includes(p.kind) ? seen.cut : seen.refused)].some((n) => n.startsWith(`${p.tag}:`)), `refused at ${p.tag}`)
  for (const n of ['an act names an adopted outbox item (acts unchanged)', 'an adopted outbox item not named in own.legacy', 'an own record that does not read', 'an outbox item of an earlier type', 'a received invitation of an earlier type', "a group's invitation of an earlier type", "a group's evidence whose invite is of an earlier type", "a group's evidence whose accept is of an earlier type"]) assert.ok(seen.refused.has(n), n)
})

test('the memo is kept per validator: an object that passed in one map is judged anew in every other', T, async () => {
  const s = (await stockOf()).hub
  assert.equal(verdict(() => admitFrozenCanonical(s)), null)
  const maps = PARTS.filter((p) => p.kind === 'map' && get(s, p.at) !== undefined)
  let refused = 0, pairs = 0
  for (const from of maps) {
    const m = get(s, from.at)
    const k = Object.keys(m).find((x) => isRecord(m[x]))
    if (k === undefined) continue
    for (const to of maps) {
      if (to === from) continue
      // the very object, recorded under the validator of `from`, now under that of `to`; built by hand, not by the
      // diff (which would take a changed entry over as a new object); frozen along the way, as a snapshot is
      const tree = freezeDeep(setAt(s, [...to.at, k], m[k]))
      const v = assertSame(tree, `${from.tag} → ${to.tag}`)
      pairs++
      if (v !== null) refused++
    }
  }
  assert.ok(pairs > 100 && refused > 100, `pairs ${pairs}, refused ${refused}`)
  // the plainest case named: a contact put as a relationship under its id
  const c = Object.values(s.contacts)[0]
  const tree = freezeDeep(setAt(s, ['relationships', c.id], c))
  const v = assertSame(tree, 'a contact as a relationship')
  assert.equal(v.code, 'shape')
})

test('nothing is recorded from what is not frozen', T, async () => {
  const s = (await stockOf()).hub
  const k = Object.keys(s.contacts)[0]
  // a root that is not frozen: the full check, nothing recorded
  const loose = JSON.parse(JSON.stringify(s))
  assert.equal(verdict(() => admitFrozenCanonical(loose)), null)
  loose.contacts[k].zz = 1
  const v1 = verdict(() => admitFrozenCanonical(loose))
  assert.equal(v1?.path, `$.contacts.${k}.zz`)
  assert.deepEqual(v1, verdict(() => admitCanonical(loose)))
  // a frozen root over containers that are not frozen: only what is frozen is recorded
  const half = Object.freeze(JSON.parse(JSON.stringify(s)))
  assert.equal(verdict(() => admitFrozenCanonical(half)), null)
  half.contacts[k].zz = 1
  const v2 = verdict(() => admitFrozenCanonical(half))
  assert.equal(v2?.path, `$.contacts.${k}.zz`)
  assert.deepEqual(v2, verdict(() => admitCanonical(half)))
  // every container down to the entries frozen, the entries' own members not: an entry that could still change
  // below its surface is not recorded (nor the maps above it)
  const shallow = JSON.parse(JSON.stringify(s))
  for (const slice of Object.values(shallow)) {
    if (slice === null || typeof slice !== 'object') continue
    for (const e of Object.values(slice)) if (e !== null && typeof e === 'object') Object.freeze(e)
    Object.freeze(slice)
  }
  Object.freeze(shallow)
  assert.ok(Object.isFrozen(shallow.contacts[k]) && !Object.isFrozen(shallow.contacts[k].settings))
  assert.equal(verdict(() => admitFrozenCanonical(shallow)), null)
  shallow.contacts[k].settings.star = 'sometimes'
  const v3 = verdict(() => admitFrozenCanonical(shallow))
  assert.equal(v3?.path, `$.contacts.${k}.settings.star`)
  assert.deepEqual(v3, verdict(() => admitCanonical(shallow)))
})

test('a refused admission records nothing and leaves nothing behind', T, async () => {
  const s = (await stockOf()).hub
  assert.equal(verdict(() => admitFrozenCanonical(s)), null)
  const k = Object.keys(s.contacts)[0]
  // refused deep inside a fresh entry: the same tree is refused again, alike
  const bad = diff(s, setAt(s, ['contacts', k, 'settings', 'star'], 'sometimes')).state
  const first = verdict(() => admitFrozenCanonical(bad))
  assert.equal(first?.path, `$.contacts.${k}.settings.star`)
  assert.deepEqual(verdict(() => admitFrozenCanonical(bad)), first)
  assert.deepEqual(verdict(() => admitCanonical(bad)), first)
  // after a refusal, a plain admission skips nothing: it runs every validation the plain form runs on its own
  const fresh = JSON.parse(JSON.stringify(s))
  const alone = counted(() => admitCanonical(fresh))
  assert.deepEqual(verdict(() => admitFrozenCanonical(bad)), first)
  const after = counted(() => admitCanonical(s))
  assert.equal(after.hits, 0, 'the plain form looks nothing up')
  assert.equal(after.runs, alone.runs, 'the plain form runs every validation')
  // and the next memoising admission of a valid state passes, skipping what passed before
  const good = diff(s, setAt(s, ['contacts', k, 'settings', 'star'], 'on')).state
  const c = counted(() => assert.equal(verdict(() => admitFrozenCanonical(good)), null))
  assert.ok(c.hits > 0 && c.runs < alone.runs / 10, JSON.stringify(c))
})

test('a cross-check is skipped only for the very same pair of slices that passed it', T, async () => {
  const s = (await stockOf()).hub
  assert.equal(verdict(() => admitFrozenCanonical(s)), null)
  const { a, d } = namedItem(s)
  const adopted = adoptedOf(s.outbox[d])
  const legacy = sortedWith(s.own.legacy, d)
  // acts unchanged, outbox changed: the act now names an adopted item
  const s1 = diff(s, change(s, [['outbox', d], adopted], [['own', 'legacy'], legacy])).state
  assert.equal(s1.acts, s.acts)
  assert.match(assertSame(s1, 'acts unchanged')?.message ?? '', /names an adopted item/)
  // a valid state with an adopted item no act names
  const unnamed = s.acts[a].outboundDigests.filter((x) => x !== d)
  const v = diff(s, change(s, [['outbox', d], adopted], [['own', 'legacy'], legacy], [['acts', a, 'outboundDigests'], unnamed])).state
  assert.equal(assertSame(v, 'valid with an adopted item'), null)
  // outbox unchanged, acts changed: an act names it
  const s2 = diff(v, setAt(v, ['acts', a, 'outboundDigests'], [...unnamed, d])).state
  assert.equal(s2.outbox, v.outbox)
  assert.match(assertSame(s2, 'outbox unchanged')?.message ?? '', /names an adopted item/)
  // outbox unchanged, own changed: the adopted item no longer named in legacy
  const s3 = diff(v, setAt(v, ['own', 'legacy'], s.own.legacy)).state
  assert.equal(s3.outbox, v.outbox)
  assert.match(assertSame(s3, 'own changed')?.message ?? '', /is not named/)
  // own unchanged, outbox changed: a second adopted item, not named
  const other = Object.keys(v.outbox).find((x) => x !== d && !Object.values(v.acts).some((t) => t.outboundDigests.includes(x)))
  assert.notEqual(other, undefined, 'an outbox item no act names')
  const s4 = diff(v, setAt(v, ['outbox', other], adoptedOf(v.outbox[other]))).state
  assert.equal(s4.own, v.own)
  assert.match(assertSame(s4, 'own unchanged')?.message ?? '', /is not named/)
  // an earlier Type URI in an outbox that changed beside unchanged joining and groups
  const s5 = diff(v, setAt(v, ['outbox', d, 'type'], EARLIER)).state
  assert.equal(assertSame(s5, 'earlier type in a changed outbox')?.code, 'codec-type-uri')
})

/** BOUND: the validations one send runs in the memoising form. What it runs: the members of the containers on the
 *  path of the change (the root's members, those of the wrappers and maps the act replaced, where an unchanged
 *  object entry is one lookup and not a run) and the whole validation of the entries the act wrote (the outbox
 *  item, the act with its event, the message record, the effect). None of it depends on the number of contacts;
 *  the send measured here runs 41. */
const BOUND = 60

test('cost: one send validates a number of values that does not depend on the size of the stock', T, async () => {
  const s = await stockOf()
  const [c] = await SCENARIOS.send(s)
  const at = (copies) => {
    const { before, next } = inflate(c.before, c.next, copies, { ids: true })
    freezeDeep(before)
    // the snapshot before, admitted as the engine admitted it (the commit before, or the cold load)
    assert.equal(verdict(() => admitFrozenCanonical(before)), null)
    const st = diff(before, next).state
    const memo = counted(() => admitFrozenCanonical(st))
    const plain = counted(() => admitCanonical(st))
    return { memo, plain }
  }
  // the stock has 2 contacts: copies 1 is a proxy of 4, copies 19 of 40
  const n = at(1), n10 = at(19)
  assert.equal(n.memo.runs, n10.memo.runs, `runs at n ${n.memo.runs}, at 10n ${n10.memo.runs}`)
  assert.ok(n10.memo.runs <= BOUND, `at most ${BOUND}: ${n10.memo.runs}`)
  assert.ok(n10.plain.runs > 5 * n.plain.runs / 2 && n.plain.runs > 10 * BOUND, `the plain form grows with n: ${n.plain.runs}, ${n10.plain.runs}`)
})

test('cost: the first commit after a cold opening is as cheap (the load filled the memo)', T, async () => {
  const s = await stockOf()
  const first = async (copies) => {
    const hub = inflate(s.hub, s.hub, copies, { ids: true }).before
    const { H, at } = await open({ ...s, hub, size: s.size * (copies + 1) }, `cold-${copies}`)
    admitTally.runs = 0; admitTally.hits = 0
    const r = await H.h.sendMessage(s.hubContact, 'after the opening', at(s.when + 1000))
    const got = tally()
    assert.equal(r.ok, true)
    assert.equal(H.commits.length, 1)
    return got
  }
  const n = await first(1), n10 = await first(19)
  assert.equal(n.runs, n10.runs, `runs at n ${n.runs}, at 10n ${n10.runs}`)
  assert.ok(n10.runs <= BOUND, `at most ${BOUND}: ${n10.runs}`)
})
