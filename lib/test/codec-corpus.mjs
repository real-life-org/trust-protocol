// codec-corpus — the accept and reject corpus of the state codec: what today's `decodeState` and `encodeState`
// say about every stored fixture and about single mutations of states from real act sequences. A baseline for
// any later admission path (step 1 of the fine sketch "the holder state as rows", section 12.10): it must say
// the same about every case, the same bytes where it accepts, the same class, code and path where it refuses.
//
// The cases are generated from tables, not written one by one: the bases (below), the sites of the inventory
// of state-delta.mjs (every row and every wrapper), the arrays the codec requires unique or sorted, and the
// codec's cross checks (review 11.2), each mutated in the ways MUTATIONS lists. Their outcomes today are kept
// in fixtures/codec-corpus/outcomes.json, written by fixtures/gen-codec-corpus.mjs; codec-corpus.test.mjs holds the
// codec to them.
//
// corpusCases() yields `{ name, kind, input, via, expect }`: `input()` builds a fresh input each call (some are
// in-memory objects with exotic properties, which no text can carry), `via` is 'decode' (decodeState(input()))
// or 'encode' (encodeState(input())), `expect` the recorded outcome, or undefined for a case the file does not
// hold yet. An outcome is `{ ok: true, sha256 }` with the SHA-256 of the canonical text (decode: of the decoded
// state; encode: of the text written), or `{ ok: false, error, code, path }`.
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { decodeState, encodeState } from '../dist/codec.js'
import { jcs } from '../dist/core.js'
import { pairOf } from '../dist/trust/recognition.js'
import { viewDigest } from '../dist/trust/star.js'
import { MEMBERS as INVENTORY, MEMBER_WRAPPERS as WRAPPERS } from './state-delta.mjs'
import { stocks, open, MED } from './delta-stock.mjs'

const FIXTURES = new URL('./fixtures/', import.meta.url)
export const EXPECTED = new URL('./fixtures/codec-corpus/outcomes.json', import.meta.url)

// ── outcomes ───────────────────────────────────────────────────────────

const sha = (text) => createHash('sha256').update(text).digest('hex')

/** What the codec says about a case today. */
export function outcomeOf (c) {
  try {
    const text = c.via === 'decode' ? jcs(decodeState(c.input())) : encodeState(c.input())
    return { ok: true, sha256: sha(text) }
  } catch (e) {
    return { ok: false, error: e?.name ?? typeof e, ...(e?.code !== undefined ? { code: e.code } : {}), ...(e?.path !== undefined ? { path: e.path } : {}), ...(e?.name === 'StateCodecError' ? {} : { message: String(e?.message) }) }
  }
}

// ── the bases ──────────────────────────────────────────────────────────

/**
 * States of real act sequences at the current codec, smallest first. The fixtures of codec 17 (their generator
 * runs real holders: encounters, messages both ways, trust, a group, an introduction, logins, open prompts and
 * duties, transport in custody, the own devices' stock with an adopted item in `legacy`, the recognition
 * register), and `live`: a hub of delta-stock.mjs after one encounter and a message each way, that then showed
 * an encounter code (an open challenge) and a connection code (an open shared-connect enactment), which no
 * fixture holds.
 */
async function bases () {
  const out = []
  for (const name of ['register', 'open', 'transport', '', 'recognition']) {
    const file = `state-v17${name ? '-' + name : ''}.json`
    out.push({ name: name || 'v17', state: decodeState(readFileSync(new URL(file, FIXTURES), 'utf8')) })
  }
  for await (const s of stocks([1])) {
    const { H, at } = await open(s, 'corpus')
    await H.h.show(at(s.when + 1000, { name: 'Hub' }))
    await H.h.sharedConnectShow({ relays: [MED], name: 'Hub', minutes: 10 }, at(s.when + 2000))
    out.push({ name: 'live', state: JSON.parse(jcs(await H.snapshot())) })
  }
  return out.sort((a, b) => jcs(a.state).length - jcs(b.state).length)
}

// ── paths ──────────────────────────────────────────────────────────────

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const own = (o, k) => o !== null && typeof o === 'object' && Object.hasOwn(o, k)
/** an own data property, also for `__proto__` */
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
const at = (s, path) => { let v = s; for (const k of path) { if (!own(v, k)) return undefined; v = v[k] } return v }
const parentOf = (s, path) => at(s, path.slice(0, -1))
const show = (path) => path.map((k) => (typeof k === 'number' ? `[${k}]` : `.${k}`)).join('').slice(1)

/**
 * The first concrete path of a pattern whose value satisfies `ok`, in the order the canonical text has them:
 * `*` stands for any key of a record, `[]` for any element of an array. Undefined where the state has none.
 */
function resolve (s, pattern, ok = () => true) {
  const walk = (v, i, out) => {
    if (i === pattern.length) return ok(v) ? out : undefined
    const k = pattern[i]
    if (k === '*' || k === '[]') {
      if (k === '*' ? !isObj(v) : !Array.isArray(v)) return undefined
      for (const key of k === '*' ? Object.keys(v) : v.keys()) { const r = walk(v[key], i + 1, [...out, key]); if (r) return r }
      return undefined
    }
    return own(v, k) ? walk(v[k], i + 1, [...out, k]) : undefined
  }
  return walk(s, 0, [])
}

// ── the tables ─────────────────────────────────────────────────────────

const split = (p) => p.split('.')
/** the top-level fields of a state of codec 17 and the fields of every wrapper */
const childrenOf = (w) => [...new Set(INVENTORY.filter((r) => r.path.startsWith(w + '.')).map((r) => r.path.slice(w.length + 1).split('.')[0]))].map((k) => [...split(w), k])
const FIELDS = [...[...new Set(INVENTORY.map((r) => split(r.path)[0]))].map((k) => [k]), ...WRAPPERS.flatMap(childrenOf)]
/** the keyed collections and maps of the inventory */
const MAPS = INVENTORY.filter((r) => r.kind === 'map' || r.kind === 'map2').map((r) => ({ path: split(r.path), id: r.id }))
const OBJECT_SITES = [[], ...WRAPPERS.map(split)]

/** the arrays the codec requires to be sets (`unique`) or sorted sets (`sorted`), as patterns */
const ARRAYS = [
  ['register.labels', 'unique'], ['register.devices.names', 'unique'], ['register.devices.revoked', 'unique'],
  ['addresses.tombstones', 'unique'], ['entryOrder.heads', 'unique'],
  ['contacts.*.aliases', 'unique'], ['contacts.*.relIds', 'unique'], ['relationships.*.bindings.*', 'unique'],
  ['duties.*.entryIds', 'unique'],
  ['relationships.*.tuples.[].candidates', 'sorted', true], ['relationships.*.tuples.[].probeIn.kept.blinded', 'sorted'],
  ['joining.surfaced', 'sorted'], ['joining.declined', 'sorted'], ['messages.blocked', 'sorted'], ['messages.ready', 'sorted'],
  ['own.legacy', 'sorted'],
  ['recognition.register.facts.tuples', 'sorted'], ['recognition.register.facts.united', 'sorted'],
  ['recognition.register.facts.acknowledged', 'sorted'], ['recognition.register.facts.chainHeads', 'sorted'],
  ['recognition.register.facts.gone', 'sorted'], ['recognition.register.facts.candidates.*', 'sorted'],
  ['recognition.register.facts.probes.*', 'sorted'], ['recognition.register.facts.owed.*', 'sorted'],
  ['recognition.register.rest.dormant', 'sorted'], ['recognition.register.rest.lapsed', 'sorted'], ['recognition.register.rest.awake', 'sorted'],
  ['recognition.register.pairs.*.out.docs', 'unique'],
  // an array the codec keeps as a list: no rule, the control
  ['acts.*.outboundDigests', 'none'],
].map(([p, rule, optional = false]) => ({ pattern: p.split('.'), rule, optional }))

/** where a state holds a document's type (codec.ts refuseEarlierTypeUris) */
const TYPE_SITES = ['outbox.*.type', 'joining.invites.*.invite.type', 'groups.*.invitations.*.invite.type', 'groups.*.evidence.*.invite.type', 'groups.*.evidence.*.accept.type'].map((p) => p.split('.'))

/** where a number may stand, and the numbers tried there */
const NUMBER_SITES = [['lastWhen'], ['openings', 'count'], ['profile', 'body']]
const SPECIAL_KEYS = { proto: '__proto__', constructor: 'constructor', empty: '', numeric: '123', surrogate: '\ud800' }

/** The mutation kinds, each with what it does (the corpus file counts cases per kind). */
export const MUTATIONS = {
  fixture: 'a stored fixture of any codec, as written',
  'remove-field': 'a top-level field or a field of a wrapper removed',
  'record-to-array': 'a record (row, map or wrapper) replaced by an empty array',
  'array-to-record': 'an array replaced by an empty record',
  'unknown-field': 'a field no codec names, at the root, in a wrapper, or in the first entry of a collection',
  'empty-collection': 'a collection or array made empty',
  'empty-inner-map': 'messages.records with an inner map that is empty',
  'key-differs': 'the first entry of a collection under another key than its own',
  'special-key': 'an entry under __proto__, constructor, the empty string, a numeric-looking key, a lone surrogate',
  'surrogate-value': 'a lone surrogate in a string value',
  number: 'a non-canonical or unsafe number where a number may stand',
  exotic: 'an undefined, symbol-keyed or non-enumerable property on the in-memory object',
  duplicate: 'an array the codec requires unique or sorted with its first element twice',
  order: 'an array the codec requires unique or sorted, in another order',
  'type-uri': 'a document type in the form before Delivery 0.84 where the state holds one',
  cross: 'a cross check of the codec violated (review 11.2), one case per rule and side',
}

// ── generation ─────────────────────────────────────────────────────────

/** The case list without outcomes: `{ name, kind, base, via, input }`; `uncovered` names what no base can carry. */
export async function generate () {
  const B = await bases()
  const cases = [], uncovered = []
  const both = (kind, name, base, input) => { for (const via of ['decode', 'encode']) cases.push({ name: `${kind}/${name}@${base.name}/${via}`, kind, via, input }) }
  /** the first base (smallest first) for which `has` holds */
  const baseWith = (has) => B.find((b) => { try { return has(b.state) } catch { return false } })
  /** a fresh copy of a base, mutated by `fn(copy)` */
  const mutated = (base, fn) => () => { const s = structuredClone(base.state); fn(s); return s }
  /** why no base gives an entry of the collection at `path` */
  const noEntry = (path) => (baseWith((s) => isObj(at(s, path)) && Object.keys(at(s, path)).length > 0) ? 'its entries are no records' : 'empty in every base')

  // fixtures: every stored state, through the migration chain
  for (const f of readdirSync(FIXTURES).filter((x) => /^state-v[0-9]+.*\.json$/.test(x)).sort()) {
    const text = readFileSync(new URL(f, FIXTURES), 'utf8')
    cases.push({ name: `fixture/${f}/decode`, kind: 'fixture', via: 'decode', input: () => text })
  }
  for (const b of B) both('fixture', 'base', b, () => structuredClone(b.state))

  // remove a field; replace a record by an array and an array by a record
  for (const path of FIELDS) {
    const base = baseWith((s) => at(s, path) !== undefined)
    if (!base) { uncovered.push(`remove-field ${show(path)}`); continue }
    both('remove-field', show(path), base, mutated(base, (s) => { delete parentOf(s, path)[path.at(-1)] }))
  }
  const shaped = [...new Set([...FIELDS, ...MAPS.map((m) => m.path)].map(show))].map(split)
  for (const path of shaped) {
    const base = baseWith((s) => at(s, path) !== undefined && typeof at(s, path) === 'object' && at(s, path) !== null)
    if (!base) continue
    const v = at(base.state, path)
    if (Array.isArray(v)) both('array-to-record', show(path), base, mutated(base, (s) => { parentOf(s, path)[path.at(-1)] = {} }))
    else both('record-to-array', show(path), base, mutated(base, (s) => { parentOf(s, path)[path.at(-1)] = [] }))
  }

  // unknown fields: the root, every wrapper, the first entry of every collection
  for (const path of OBJECT_SITES) {
    const base = baseWith((s) => isObj(at(s, path)))
    if (!base) { uncovered.push(`unknown-field ${show(path) || '$'}`); continue }
    both('unknown-field', show(path) || '$', base, mutated(base, (s) => { (path.length ? at(s, path) : s)['x-unknown'] = 1 }))
  }
  for (const m of MAPS) {
    const pattern = [...m.path, '*', ...(show(m.path) === 'messages.records' ? ['*'] : [])]
    const base = baseWith((s) => resolve(s, pattern, isObj) !== undefined)
    if (!base) { uncovered.push(`unknown-field ${show(m.path)} entry: ${noEntry(m.path)}`); continue }
    const p = resolve(base.state, pattern, isObj)
    both('unknown-field', `${show(m.path)}.<entry>`, base, mutated(base, (s) => { at(s, p)['x-unknown'] = 1 }))
  }

  // empty collections and arrays; the inner map the cut would erase
  for (const m of MAPS) {
    const base = baseWith((s) => isObj(at(s, m.path)) && Object.keys(at(s, m.path)).length > 0)
    if (!base) { uncovered.push(`empty-collection ${show(m.path)} (empty in every base)`); continue }
    both('empty-collection', show(m.path), base, mutated(base, (s) => { parentOf(s, m.path)[m.path.at(-1)] = {} }))
  }
  for (const r of INVENTORY.filter((x) => x.kind === 'value')) {
    const path = split(r.path)
    const base = baseWith((s) => Array.isArray(at(s, path)) && at(s, path).length > 0)
    if (base) both('empty-collection', r.path, base, mutated(base, (s) => { parentOf(s, path)[path.at(-1)] = [] }))
  }
  for (const b of B) both('empty-inner-map', 'messages.records.x', b, mutated(b, (s) => { s.messages.records.x = {} }))
  {
    const base = baseWith((s) => Object.keys(s.messages.records).length > 0)
    both('empty-inner-map', 'messages.records.<label>', base, mutated(base, (s) => { s.messages.records[Object.keys(s.messages.records)[0]] = {} }))
  }

  // keys: another key than the entry's own; special keys
  for (const m of MAPS) {
    const base = baseWith((s) => isObj(at(s, m.path)) && Object.keys(at(s, m.path)).length > 0)
    if (!base) { uncovered.push(`key-differs, special-key ${show(m.path)} (empty in every base)`); continue }
    const first = Object.keys(at(base.state, m.path))[0]
    both('key-differs', show(m.path), base, mutated(base, (s) => {
      const c = at(s, m.path)
      const v = c[first]; delete c[first]; put(c, first + '-x', v)
    }))
    for (const [kname, key] of Object.entries(SPECIAL_KEYS)) {
      both('special-key', `${show(m.path)}.${kname}`, base, mutated(base, (s) => {
        const c = at(s, m.path)
        const v = structuredClone(c[first])
        if (m.id !== undefined && isObj(v)) v[m.id] = key
        put(c, key, v)
      }))
    }
  }

  // lone surrogates in values
  {
    const v = (base, name, fn) => both('surrogate-value', name, base, mutated(base, fn))
    const b1 = baseWith(() => true)
    v(b1, 'profile.body', (s) => { s.profile.body = { name: 'a\ud800' } })
    const b2 = baseWith((s) => Object.keys(s.outbox).length > 0)
    v(b2, 'outbox.<entry>.threadId', (s) => { s.outbox[Object.keys(s.outbox)[0]].threadId = '\udc00' })
    const b3 = baseWith((s) => Object.keys(s.acts).length > 0)
    v(b3, 'acts.<entry>.inputHash', (s) => { s.acts[Object.keys(s.acts)[0]].inputHash = 'x\ud83d' })
  }

  // numbers: as text (1.0, -0, beyond 2^53) and as values (-0, 2^53, a fraction)
  {
    const base = baseWith(() => true)
    for (const path of NUMBER_SITES) {
      for (const [name, token] of Object.entries({ 'one-point-zero': '1.0', 'minus-zero': '-0', 'exponent': '1e3', 'unsafe': '9007199254740993' })) {
        cases.push({
          name: `number/${show(path)}.text-${name}@${base.name}/decode`, kind: 'number', via: 'decode',
          input: () => { const s = structuredClone(base.state); parentOf(s, path)[path.at(-1)] = '@@N@@'; return JSON.stringify(s).replace('"@@N@@"', token) },
        })
      }
      for (const [name, value] of Object.entries({ 'minus-zero': -0, unsafe: 2 ** 53, fraction: 0.5 })) {
        both('number', `${show(path)}.value-${name}`, base, mutated(base, (s) => { parentOf(s, path)[path.at(-1)] = value }))
      }
    }
  }

  // exotic properties on the in-memory object: the root, the wrappers, the first entry of every collection;
  // and the field recognition undefined (optional up to codec 15, required with its phase from codec 16 on)
  {
    const sites = [...OBJECT_SITES.map((p) => ({ name: show(p) || '$', pattern: p })), ...MAPS.map((m) => ({ name: `${show(m.path)}.<entry>`, pattern: [...m.path, '*'] }))]
    for (const site of sites) {
      const base = baseWith((s) => resolve(s, site.pattern, isObj) !== undefined)
      if (!base) { uncovered.push(`exotic ${site.name}: ${noEntry(site.pattern.slice(0, -1))}`); continue }
      const p = resolve(base.state, site.pattern, isObj)
      both('exotic', `${site.name}.undefined`, base, mutated(base, (s) => { (p.length ? at(s, p) : s)['x-undefined'] = undefined }))
      both('exotic', `${site.name}.symbol`, base, mutated(base, (s) => { (p.length ? at(s, p) : s)[Symbol('x')] = 1 }))
      both('exotic', `${site.name}.non-enumerable`, base, mutated(base, (s) => { Object.defineProperty(p.length ? at(s, p) : s, 'x-hidden', { value: 1, enumerable: false }) }))
    }
    const base = baseWith(() => true)
    both('exotic', 'field.recognition.undefined', base, mutated(base, (s) => { s.recognition = undefined }))
  }

  // arrays the codec requires unique or sorted: the first element twice; another order
  for (const a of ARRAYS) {
    const name = a.pattern.join('.')
    const filled = (n) => (x) => Array.isArray(x) && x.length >= n
    const dupBase = baseWith((s) => resolve(s, a.pattern, filled(1)) !== undefined)
    const ordBase = baseWith((s) => resolve(s, a.pattern, filled(2)) !== undefined)
    if (dupBase) {
      const dp = resolve(dupBase.state, a.pattern, filled(1))
      both('duplicate', `${name}.${a.rule}`, dupBase, mutated(dupBase, (s) => { const x = at(s, dp); x.push(structuredClone(x[0])) }))
    }
    if (ordBase) {
      const op = resolve(ordBase.state, a.pattern, filled(2))
      both('order', `${name}.${a.rule}`, ordBase, mutated(ordBase, (s) => { at(s, op).reverse() }))
    } else if (dupBase) {
      // one element: a string that sorts before it, after it
      const op = resolve(dupBase.state, a.pattern, filled(1))
      both('order', `${name}.${a.rule}`, dupBase, mutated(dupBase, (s) => { const x = at(s, op); x.push(x[0].slice(0, -1)) }))
    }
    if (dupBase && ordBase) continue
    // no base holds the array filled: synthetic strings where the array (empty) or its record stands, or where
    // the field is optional
    const where = a.pattern.at(-1) === '*' ? a.pattern.slice(0, -1) : a.pattern
    const fits = (x) => (a.pattern.at(-1) === '*' ? isObj(x) : Array.isArray(x))
    let sBase = baseWith((s) => resolve(s, where, fits) !== undefined)
    let sp = sBase && resolve(sBase.state, where, fits)
    if (!sBase && a.optional) {
      sBase = baseWith((s) => resolve(s, a.pattern.slice(0, -1), isObj) !== undefined)
      sp = sBase && [...resolve(sBase.state, a.pattern.slice(0, -1), isObj), a.pattern.at(-1)]
    }
    if (!sBase) { uncovered.push(`duplicate, order ${name}: no base holds it`); continue }
    // a copy per call: every `input()` builds an input of its own
    const synth = (xs) => mutated(sBase, (s) => { if (a.pattern.at(-1) === '*') at(s, sp).x = [...xs]; else parentOf(s, sp)[sp.at(-1)] = [...xs] })
    if (!dupBase) both('duplicate', `${name}.${a.rule}.synthetic`, sBase, synth(['x', 'x']))
    if (!dupBase) both('order', `${name}.${a.rule}.synthetic`, sBase, synth(['b', 'a']))
  }

  // the Type URIs of the form before Delivery 0.84, where the state holds a document's type
  // (never the type of a star: a delivered one has no envelope, and under another type it is refused for that first)
  const aType = (x) => typeof x === 'string' && !/\/(group-)?star\//.test(x)
  for (const pattern of TYPE_SITES) {
    const base = baseWith((s) => resolve(s, pattern, aType) !== undefined)
    if (!base) { uncovered.push(`type-uri ${pattern.join('.')}: no base holds it`); continue }
    const p = resolve(base.state, pattern, aType)
    both('type-uri', pattern.join('.'), base, mutated(base, (s) => { parentOf(s, p)[p.at(-1)] = at(s, p).replace('/trust-tasks/spec/', '/trust-tasks/') }))
  }

  crossChecks(B, both, uncovered)
  return { cases, uncovered, bases: B.map((b) => b.name) }
}

/** The cross checks of review 11.2, each violated, from both sides where a rule has two. */
function crossChecks (B, both, uncovered) {
  const by = (name) => B.find((b) => b.name === name)
  const T = by('transport'), R = by('recognition'), V = by('v17')
  const c = (base, name, fn) => both('cross', name, base, () => { const s = structuredClone(base.state); fn(s); return s })
  const adopted = (s) => Object.keys(s.outbox).find((d) => s.outbox[d].adopted === true)
  const journaled = (s) => Object.values(s.acts).flatMap((a) => a.outboundDigests).find((d) => Object.hasOwn(s.outbox, d) && s.outbox[d].adopted !== true)

  // adoptedNotJournaled: an act names an adopted item; an item an act names becomes adopted
  c(T, 'adopted-named-by-an-act', (s) => { Object.values(s.acts)[0].outboundDigests.push(adopted(s)) })
  c(T, 'an-act-item-made-adopted', (s) => {
    const d = journaled(s), it = s.outbox[d]
    it.adopted = true; it.attempt = 1; delete it.nextAttemptAt; it.history = [{ status: 'submitted', at: it.history[0].at, attempt: 1 }]
    s.own.legacy = [...s.own.legacy, d].sort()
  })
  // ownStockReads: legacy misses an adopted item; legacy names an item that is gone (allowed); unsorted legacy
  c(T, 'legacy-misses-an-adopted-item', (s) => { s.own.legacy = s.own.legacy.filter((d) => d !== adopted(s)) })
  c(T, 'legacy-names-an-item-gone', (s) => { delete s.outbox[adopted(s)] })
  c(T, 'legacy-names-an-item-not-adopted', (s) => { const d = journaled(s); s.own.legacy = [...s.own.legacy, d].sort() })
  // the own records: an unchecked piece whose version is not the one named; a record of the profile under a key
  // that is neither own: nor raw:; a record of the profile whose version is not its own; an acknowledgement fact
  // under another key
  const keyOf = (s, prefix) => Object.keys(s.own.records).find((k) => k.startsWith(prefix))
  c(T, 'own-raw-version-not-named', (s) => { s.own.records[keyOf(s, 'raw:')].v = 'x-own-log/0.9' })
  c(T, 'own-record-under-another-prefix', (s) => { const k = keyOf(s, 'own:'); put(s.own.records, 'mine:' + k.slice(4), s.own.records[k]); delete s.own.records[k] })
  c(T, 'own-record-version-not-its-own', (s) => { const k = keyOf(s, 'own:'); s.own.records[k].v = s.own.records[k].v === 'x-own-log/0.1' ? 'x-own-log/0.2' : 'x-own-log/0.1' })
  c(T, 'own-record-raw-not-canonical', (s) => { const k = keyOf(s, 'own:'); s.own.records[k].raw = ' ' + s.own.records[k].raw })
  c(T, 'own-ack-under-another-key', (s) => { const k = Object.keys(s.own.acks)[0]; put(s.own.acks, k + ' ', s.own.acks[k]); delete s.own.acks[k] })

  // the views of the star and the group star (codec.ts viewsStand): a view stands under its digest, and what a
  // sender side names stands; a view no sender side names is allowed
  const starNamed = (s) => Object.values(s.relationships).flatMap((r) => r.tuples).map((t) => t.starOut.snapshotDigest).find((d) => d !== null)
  const groupNamed = (s) => Object.values(s.relationships).flatMap((r) => r.tuples).map((t) => t.groupStarOut.snapshotDigest).find((d) => d !== null)
  if (V === undefined || starNamed(V.state) === undefined || groupNamed(V.state) === undefined) uncovered.push('cross views (no base with a baseline of each kind)')
  else {
    c(V, 'star-view-not-under-its-digest', (s) => { s.trustViews.star[starNamed(s)] = [] })
    c(V, 'star-view-named-does-not-stand', (s) => { delete s.trustViews.star[starNamed(s)] })
    c(V, 'star-view-under-another-key', (s) => { const d = starNamed(s); put(s.trustViews.star, 'ab'.repeat(32), s.trustViews.star[d]); delete s.trustViews.star[d] })
    c(V, 'star-view-no-side-names', (s) => { const v = [{ member: 'c-none', head: 'did:key:zNone' }]; put(s.trustViews.star, viewDigest(v), v) })
    c(V, 'group-star-view-not-under-its-digest', (s) => { s.trustViews.groupStar[groupNamed(s)] = [{ group: 'uNone', mode: 'digest' }] })
    c(V, 'group-star-view-named-does-not-stand', (s) => { delete s.trustViews.groupStar[groupNamed(s)] })
    c(V, 'star-view-among-the-group-star', (s) => { const d = starNamed(s); put(s.trustViews.groupStar, d, []); delete s.trustViews.star[d] })
  }

  // the recognition register (codec.ts `recognition`): one case per rule of the review's list
  if (R?.state.recognition?.phase !== 'active') { uncovered.push('cross recognition (no base with the register)'); return }
  const reg = (s) => s.recognition.register
  const f = (s) => reg(s).facts
  const [t1, t2] = R.state.recognition.register.facts.tuples
  const q = pairOf(t1, t2)
  const ghost = 'pair/ghost'
  const r = (name, fn) => c(R, `recognition-${name}`, fn)
  // the tuples and what names them
  r('tuple-label-with-plus', (s) => { f(s).tuples = [...f(s).tuples, 'pair/a+b'].sort() })
  r('tuple-label-empty', (s) => { f(s).tuples = ['', ...f(s).tuples] })
  r('tuple-label-inherited-name', (s) => { f(s).tuples = [...f(s).tuples, 'constructor'].sort() })
  r('candidates-key-not-a-tuple', (s) => { f(s).candidates[ghost] = [] })
  r('candidates-name-themselves', (s) => { f(s).candidates[t1] = [t1] })
  r('candidates-name-no-tuple', (s) => { f(s).candidates[t1] = [ghost] })
  r('anchors-key-not-a-tuple', (s) => { s.recognition.anchors[ghost] = 'did:key:x' })
  r('probes-key-not-a-tuple', (s) => { f(s).probes[ghost] = [t1] })
  r('probes-name-themselves', (s) => { f(s).probes[t2] = [t2] })
  r('probes-name-no-tuple', (s) => { f(s).probes[t2] = [ghost] })
  r('gone-names-no-tuple', (s) => { f(s).gone = [ghost] })
  r('chain-heads-name-no-tuple', (s) => { f(s).chainHeads = [ghost] })
  r('chained-key-not-in-canonical-order', (s) => { f(s).chained[`${t2}+${t1}`] = t1 })
  r('chained-key-names-no-tuple', (s) => { f(s).chained[pairOf(t1, ghost)] = t1 })
  r('chained-value-not-an-end', (s) => { f(s).chained[q] = ghost })
  r('owed-key-names-no-tuple', (s) => { f(s).owed[pairOf(t1, ghost)] = [t1]; reg(s).pairs[pairOf(t1, ghost)] = structuredClone(reg(s).pairs[q]) })
  r('owed-value-not-an-end', (s) => { f(s).owed[q] = [ghost] })
  // pairs exactly the keys of owed, from both sides
  r('a-pair-record-without-owed', (s) => { delete f(s).owed[q]; reg(s).rest.lapsed = [] })
  r('owed-without-a-pair-record', (s) => { delete reg(s).pairs[q]; reg(s).rest.lapsed = [] })
  r('united-names-a-pair-not-owed', (s) => { f(s).united = [pairOf(t1, ghost)] })
  r('acknowledged-names-a-pair-not-owed', (s) => { f(s).acknowledged = [pairOf(t1, ghost)] })
  r('old-with-a-pair-taken-on', (s) => { reg(s).old = true })
  // the rest lists and the records
  r('dormant-names-no-record', (s) => { reg(s).rest.dormant = [pairOf(t1, ghost)] })
  r('lapsed-names-a-closed-record', (s) => { reg(s).pairs[q].closed = { at: 1, why: 'path' } })
  r('dormant-and-lapsed-not-apart', (s) => { reg(s).rest.dormant = [q] })
  r('awake-not-resting', (s) => { reg(s).rest.lapsed = []; reg(s).rest.awake = [q]; reg(s).pairs[q].woke = 1 })
  r('awake-never-woken', (s) => { reg(s).rest.awake = [q] })
  r('wake-at-on-a-pair-not-resting', (s) => { reg(s).rest.lapsed = []; reg(s).pairs[q].wakeAt = 1 })
  r('wake-at-on-an-awake-pair', (s) => { reg(s).rest.awake = [q]; reg(s).pairs[q].woke = 1; reg(s).pairs[q].wakeAt = 1 })
  r('held-without-united', (s) => { reg(s).pairs[q].held = { revision: '1', body: 'b' }; reg(s).pairs[q].answered = 1 })
  r('united-without-held', (s) => { f(s).united = [q] })
  r('answered-without-held', (s) => { reg(s).pairs[q].answered = 1 })
  r('sign-without-woke', (s) => { reg(s).pairs[q].sign = 1 })
  // the documents of the pairs: unique across pairs, flight among the own, tried exactly when one went out
  r('a-document-of-two-pairs', (s) => {
    const t3 = 'pair/zzz'
    f(s).tuples = [...f(s).tuples, t3].sort()
    const q2 = pairOf(t1, t3)
    f(s).owed[q2] = [t3]
    reg(s).pairs[q2] = structuredClone(reg(s).pairs[q])
  })
  r('flight-not-an-own-document', (s) => { reg(s).pairs[q].out.flight = 'another-doc' })
  r('tried-without-a-document', (s) => { reg(s).pairs[q].out.docs = [] })
  r('a-document-without-tried', (s) => { reg(s).pairs[q].out.tried = null })
  r('document-name-inherited', (s) => { reg(s).pairs[q].out.docs = ['toString'] })
}

/** The cases with their recorded outcomes (fixtures/codec-corpus/outcomes.json). */
export async function * corpusCases () {
  const expected = JSON.parse(readFileSync(EXPECTED, 'utf8')).cases
  const { cases } = await generate()
  for (const c of cases) yield { name: c.name, kind: c.kind, input: c.input, via: c.via, expect: expected[c.name] }
}
