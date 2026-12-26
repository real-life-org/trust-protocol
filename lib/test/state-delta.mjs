// state-delta — what one commit changes in a HolderState, entry by entry, measured on the logical cut the
// review of the holder rows names (.agents plans: astra-aufteilung-antwort, 11.1): every top-level field and
// every keyed collection, each with its key. INVENTORY is that table as data and the one place a test reads it;
// `unclassified` names every part of a state the table does not cover, so a new state field fails
// act-deltas.test.mjs until it is classified.
//
// For two states (the one an act read and the one it commits) `stateDelta` gives per row: entries added,
// removed, changed (their canonical bytes differ), and rebuilt equal (a new object at the same place with the
// same canonical bytes), with the canonical bytes of each group. An entry that is the same object in both is
// unchanged and costs one comparison; a container that is the same object is skipped whole.
import { jcs } from '../dist/core.js'

/**
 * The cut. `kind`:
 *   scalar  one value compared by value (a number or a string)
 *   value   one entry: the whole part at `path`
 *   map     a record keyed by `key` (the entry's own field `id` repeats it where the codec says so)
 *   map2    a record of records: one entry per (outer key, inner key)
 *   set     a list in ascending order: one entry per element
 *   chain   a list in an order of its own: one entry per element, what it says being the element before it
 *   flags   a record of lists over the same names: one entry per name, saying of each list whether it holds it
 * `facts`: the part is not a member of the state but one side of the facts of recognition (`factsBy`).
 * `optional`: the part may be absent (the register of recognition, held only where the phase is active).
 */
export const INVENTORY = Object.freeze([
  { path: 'codec', kind: 'scalar' },
  { path: 'commitSeq', kind: 'scalar' },
  { path: 'lastWhen', kind: 'scalar' },
  { path: 'profile', kind: 'value' },
  { path: 'register.labels', kind: 'chain' },
  { path: 'register.pairNonces', kind: 'map', key: 'pair label' },
  { path: 'register.carriers', kind: 'map', key: 'relationship id' },
  { path: 'register.devices', kind: 'value' },
  { path: 'register.community', kind: 'value' },
  { path: 'register.lineage', kind: 'value' },
  { path: 'addresses.keys', kind: 'map', key: 'rkid' },
  { path: 'addresses.tombstones', kind: 'chain' },
  { path: 'contacts', kind: 'map', key: 'contact id', id: 'id' },
  { path: 'relationships', kind: 'map', key: 'relationship id', id: 'id' },
  { path: 'entryOrder.nextPos', kind: 'scalar' },
  { path: 'entryOrder.heads', kind: 'chain' },
  { path: 'openings.count', kind: 'scalar' },
  { path: 'openings.led', kind: 'map', key: 'pair label' },
  { path: 'groups', kind: 'map', key: 'group genesis digest', id: 'id' },
  { path: 'trustViews.star', kind: 'map', key: 'view digest' },
  { path: 'trustViews.groupStar', kind: 'map', key: 'view digest' },
  { path: 'effects', kind: 'map', key: 'received document digest' },
  { path: 'outbox', kind: 'map', key: 'issued document digest' },
  { path: 'duties', kind: 'map', key: 'duty id', id: 'id' },
  { path: 'rotations', kind: 'map', key: 'rotation id', id: 'id' },
  { path: 'prompts', kind: 'map', key: 'prompt id', id: 'id' },
  { path: 'acts', kind: 'map', key: 'act id', id: 'actId' },
  { path: 'encounter.challenges', kind: 'map', key: 'challenge value', id: 'value' },
  { path: 'encounter.records', kind: 'map', key: 'own challenge value', id: 'own' },
  { path: 'encounter.introductions', kind: 'map', key: 'introduction key', id: 'key' },
  { path: 'encounter.offers', kind: 'map', key: 'offer id', id: 'id' },
  { path: 'encounter.designators', kind: 'map', key: 'designator' },
  { path: 'encounter.declarations', kind: 'map', key: 'declaration key' },
  { path: 'joining.preludes', kind: 'map', key: 'genesis and inviter' },
  { path: 'joining.invites', kind: 'map', key: 'credential digest', id: 'credDigest' },
  { path: 'joining.surfaced', kind: 'value' },
  { path: 'joining.declined', kind: 'value' },
  { path: 'messages.records', kind: 'map2', key: 'tuple label, message id' },
  { path: 'messages.inbox', kind: 'map', key: 'inbox id', id: 'id' },
  { path: 'messages.rates', kind: 'map', key: 'relationship id' },
  { path: 'messages.ready', kind: 'set' },
  { path: 'messages.blocked', kind: 'set' },
  { path: 'sharedConnect.enactments', kind: 'map', key: 'enactment id', id: 'id' },
  { path: 'logins.services', kind: 'map', key: 'SCID' },
  { path: 'own.records', kind: 'map', key: 'own: or raw: record key' },
  { path: 'own.envelopes', kind: 'map', key: 'envelope hash' },
  { path: 'own.acks', kind: 'map', key: 'acknowledgement fact key' },
  { path: 'own.legacy', kind: 'value' },
  { path: 'recognition.phase', kind: 'scalar' },
  { path: 'recognition.anchors', kind: 'map', key: 'pair label', optional: true },
  { path: 'recognition.register.pairs', kind: 'map', key: 'pair', optional: true },
  { path: 'recognition.register.facts.tuples', kind: 'map', key: 'pair label', optional: true, facts: 'tuples' },
  { path: 'recognition.register.facts.pairs', kind: 'map', key: 'pair', optional: true, facts: 'pairs' },
  { path: 'recognition.register.facts.chainHeads', kind: 'value', optional: true },
  { path: 'recognition.register.rest', kind: 'flags', key: 'pair', optional: true },
  { path: 'recognition.register.old', kind: 'scalar', optional: true },
])

/** The inventory by the members the state has, not by how they are cut: a list is one value, and so are the facts of
 *  recognition. */
export const MEMBERS = Object.freeze(INVENTORY.flatMap((r) => {
  if (r.path.startsWith('recognition.register.facts.')) return r.facts === 'tuples' ? [{ path: 'recognition.register.facts', kind: 'value', optional: true }] : []
  return [['set', 'chain', 'flags'].includes(r.kind) ? { path: r.path, kind: 'value', ...(r.optional ? { optional: true } : {}) } : r]
}))

const wrappersOf = (rows) => Object.freeze([...new Set(rows.flatMap((r) => {
  const parts = r.path.split('.')
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('.'))
}))])
/** the wrappers: objects that only hold rows (every path that is a proper prefix of a row's path), and those that hold
 *  only members */
export const WRAPPERS = wrappersOf(INVENTORY), MEMBER_WRAPPERS = wrappersOf(MEMBERS)

/** the members of the facts that are rows by tuple and by pair */
const FACT_LISTS = ['tuples', 'candidates', 'probes', 'gone', 'united', 'owed', 'acknowledged', 'chained']
const ROWS = new Set(INVENTORY.map((r) => r.path))
const WRAPPER_SET = new Set(WRAPPERS)
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const get = (s, path) => { let v = s; for (const k of path.split('.')) { if (!isObj(v) || !Object.hasOwn(v, k)) return undefined; v = v[k] } return v }
/** The facts of recognition by tuple or by pair, written apart from the library's own (rows-cut.ts `factsBy`). */
export function factsBy (side, f) {
  return side === 'tuples' ? byName({ held: f.tuples, gone: f.gone }, { candidates: f.candidates, probes: f.probes }) : byName({ united: f.united, acknowledged: f.acknowledged }, { owed: f.owed, chained: f.chained })
}
/** What each name has in the lists and records that can hold it. */
export function byName (lists, records = {}) {
  const names = new Set([...Object.values(lists).flat(), ...Object.values(records).flatMap((r) => Object.keys(r))])
  const out = {}
  for (const n of names) {
    const e = {}
    for (const [k, xs] of Object.entries(lists)) e[k] = xs.includes(n)
    for (const [k, r] of Object.entries(records)) if (Object.hasOwn(r, n)) e[k] = r[n]
    Object.defineProperty(out, n, { value: e, enumerable: true, writable: true, configurable: true })
  }
  return out
}
/** the part of an inventory row in a state */
const partOf = (s, row) => {
  if (row.facts === undefined) return get(s, row.path)
  const f = get(s, 'recognition.register.facts')
  return f === undefined ? undefined : factsBy(row.facts, f)
}
export const bytesOf = (x) => Buffer.byteLength(jcs(x))

/** Every part of `state` the inventory does not classify: a field that is neither a row nor a wrapper. */
export function unclassified (state) {
  const out = []
  const walk = (o, prefix) => {
    for (const k of Object.keys(o)) {
      const p = prefix ? `${prefix}.${k}` : k
      if (ROWS.has(p) || (prefix === 'recognition.register.facts' && FACT_LISTS.includes(k))) continue
      if (WRAPPER_SET.has(p) && isObj(o[k])) { walk(o[k], p); continue }
      out.push(p)
    }
  }
  walk(state, '')
  return out
}

/** the entries of a row as a Map key → value (a scalar or value row has one entry under '') */
function entriesOf (row, part) {
  if (part === undefined) return new Map()
  if (row.kind === 'scalar' || row.kind === 'value') return new Map([['', part]])
  if (row.kind === 'map') return new Map(Object.entries(part))
  if (row.kind === 'set') return new Map(part.map((x) => [x, true]))
  if (row.kind === 'flags') return new Map(Object.entries(byName(part)))
  if (row.kind === 'chain') return new Map(part.map((x, i) => [x, i ? part[i - 1] : null]))
  const m = new Map()
  // both keys kept apart: a joined text would make (a, b/c) and (a/b, c) one entry
  for (const [a, inner] of Object.entries(part)) for (const [b, v] of Object.entries(inner)) m.set(JSON.stringify([a, b]), v)
  return m
}

/**
 * The delta of one commit. Per row of INVENTORY: `{ added, removed, changed, rebuiltEqual }` (counts) and their
 * canonical bytes (`addedBytes`, `removedBytes`: the entry gone, `changedBytes`: the new entry,
 * `rebuiltBytes`), and `container`: 'same' (the part is the same object), 'new' (a new object), 'absent'.
 * Rows with nothing in any group are left out.
 */
export function stateDelta (before, after) {
  const rows = {}
  for (const row of INVENTORY) {
    const a = partOf(before, row), b = partOf(after, row)
    if (a === undefined && b === undefined) continue
    const d = { added: 0, removed: 0, changed: 0, rebuiltEqual: 0, addedBytes: 0, removedBytes: 0, changedBytes: 0, rebuiltBytes: 0 }
    if (a !== b) {
      if (row.kind === 'scalar') {
        if (a === undefined) { d.added = 1; d.addedBytes = bytesOf(b) } else if (b === undefined) { d.removed = 1; d.removedBytes = bytesOf(a) } else { d.changed = 1; d.changedBytes = bytesOf(b) }
      } else {
        const ea = entriesOf(row, a), eb = entriesOf(row, b)
        for (const [k, v] of eb) {
          if (!ea.has(k)) { d.added++; d.addedBytes += bytesOf(v); continue }
          const old = ea.get(k)
          // (what the facts or flags say of a name is made here: the same text is no entry rebuilt)
          if (old === v || ((row.facts !== undefined || row.kind === 'flags') && jcs(old) === jcs(v))) continue
          const nb = jcs(v)
          if (nb === jcs(old)) { d.rebuiltEqual++; d.rebuiltBytes += Buffer.byteLength(nb) } else { d.changed++; d.changedBytes += Buffer.byteLength(nb) }
        }
        for (const [k, v] of ea) if (!eb.has(k)) { d.removed++; d.removedBytes += bytesOf(v) }
      }
    }
    if (d.added + d.removed + d.changed + d.rebuiltEqual > 0) rows[row.path] = d
  }
  return rows
}

/**
 * The summary of a list of commits (`{ before, next, bytes }` as delta-stock.mjs taps them): the rows touched
 * (an entry added, removed or changed), the rows with an entry rebuilt equal, and the totals over all commits.
 */
export function summarize (commits) {
  const touched = new Set(), rebuilt = new Set()
  const sum = { commits: commits.length, stateBytes: 0, entriesChanged: 0, bytesChanged: 0, rebuiltEqual: 0, rebuiltBytes: 0 }
  const perRow = {}
  for (const c of commits) {
    sum.stateBytes = Math.max(sum.stateBytes, c.bytes)
    for (const [path, d] of Object.entries(stateDelta(c.before, c.next))) {
      const n = d.added + d.removed + d.changed
      if (n > 0) touched.add(path)
      if (d.rebuiltEqual > 0) rebuilt.add(path)
      sum.entriesChanged += n
      sum.bytesChanged += d.addedBytes + d.changedBytes
      sum.rebuiltEqual += d.rebuiltEqual
      sum.rebuiltBytes += d.rebuiltBytes
      const r = (perRow[path] ??= { entries: 0, bytes: 0, rebuiltEqual: 0 })
      r.entries += n; r.bytes += d.addedBytes + d.changedBytes; r.rebuiltEqual += d.rebuiltEqual
    }
  }
  return { ...sum, touched: [...touched].sort(), rebuilt: [...rebuilt].sort(), perRow }
}

/** The largest canonical entry per row of a state, in bytes, with its key. */
export function largestEntries (state) {
  const out = {}
  for (const row of INVENTORY) {
    const part = partOf(state, row)
    if (part === undefined) continue
    let best = null
    for (const [k, v] of entriesOf(row, part)) {
      const n = bytesOf(v)
      if (best === null || n > best.bytes) best = { key: k, bytes: n }
    }
    if (best !== null) out[row.path] = { ...best, count: entriesOf(row, part).size }
  }
  return out
}
