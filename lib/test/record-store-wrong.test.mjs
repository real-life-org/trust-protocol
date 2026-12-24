// record-store: deliberately wrong adapters, each a wrapper of the reference
// in memory that breaks one promise of the contract, run against the suite.
// Each must fail at the comparison that holds that promise: the case named
// and a failed assertion whose message names the comparison, not an error
// thrown somewhere.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore } from '../dist/testing.js'
import { RecordStoreError, RECORD_LIMITS, recordCommitRequest } from '../dist/index.js'
import { runContract } from './record-store-run.mjs'

const turn = () => new Promise((ok) => setImmediate(ok))
const tokenOf = (h) => (h.kind === 'empty' ? null : h.version)

/** A driver over a fresh reference stock whose connections `wrap` changes; `hooks` may replace the driver's hooks. */
const wrong = (wrap, hooks = () => ({})) => () => {
  const inner = new InMemoryRecordStore()
  const ctx = { inner, old: inner.oldPort(), shared: new Map() }
  return {
    connect: () => {
      const c = inner.connect()
      const base = {
        readHead: () => c.readHead(), get: (k, v) => c.get(k, v), scan: (r, v) => c.scan(r, v), commit: (e, ch) => c.commit(e, ch), close: () => c.close(),
      }
      return { ...base, ...wrap(c, ctx, base) }
    },
    oldPort: () => ctx.old,
    fail: (f) => inner.fail(f),
    failRead: () => inner.failRead(),
    hold: (p) => inner.hold(p),
    damage: (w) => inner.damage(w),
    ...hooks(ctx),
  }
}

/** tokens as the wrong adapter hands them out: `out` from the inner token, `back` to it */
const translated = (c, out, back) => ({
  readHead: async () => { const h = await c.readHead(); return h.kind === 'empty' ? h : { ...h, version: out(h.version, h) } },
  get: (k, v) => c.get(k, v === undefined ? v : back(v)),
  scan: (r, v) => c.scan(r, v === undefined ? v : back(v)),
  commit: async (e, ch) => {
    const r = await c.commit(e === null ? null : back(e), ch)
    if (!r.ok) return r
    return { ok: true, version: out(r.version, await c.readHead()) }
  },
})

/** the rows a change writes, in the order of the writes after the head */
const writesOf = (ch) => [...(ch.put ?? []).map((r) => ['put', r]), ...(ch.add ?? []).map((r) => ['add', r]), ...(ch.del ?? []).map((k) => ['del', k])]
const partOf = (ch, n) => {
  const part = { ...ch, put: [], add: [], del: [] }
  for (const [kind, x] of writesOf(ch).slice(0, n)) part[kind].push(x)
  if (ch.kind === 'create' || ch.kind === 'discard') delete part.del
  if (ch.kind === 'discard') { delete part.put; delete part.add }
  return part
}

const lengthOf = (x) => (typeof x === 'string' ? Buffer.byteLength(x) : 0)
/** the bytes of a change, as the port counts them; `length`: how a text is measured */
const sizeOf = (ch, length = lengthOf) => length(ch.head) + length(ch.lock) + writesOf(ch).reduce((n, [kind, x]) => n + (kind === 'del' ? length(x) : length(x?.key) + length(x?.value)), 0)
const isLarge = (ch) => typeof ch?.kind === 'string' && [ch.put ?? [], ch.add ?? [], ch.del ?? []].every(Array.isArray) && (sizeOf(ch) > 4 * 1024 * 1024 || writesOf(ch).length > 2000)
/** a change as two, each valid in its turn: the writes `pick` takes (else the first half), and the others. Where the
 *  kind allows it, the first has the head, the lock and the progress of the whole already. */
const asTwo = (ch, pick) => {
  const all = writesOf(ch), n = Math.floor(all.length / 2), parts = [{ put: [], add: [], del: [] }, { put: [], add: [], del: [] }]
  for (const [i, w] of all.entries()) parts[(pick === undefined ? i < n : pick(w[0])) ? 0 : 1][w[0]].push(w[1])
  const [one, two] = parts
  if (ch.kind === 'discard') return [{ kind: 'discard', progress: ch.progress ?? 'p', del: one.del }, { ...ch, del: two.del }]
  if (ch.kind === 'create') return [{ ...ch, put: one.put, add: one.add }, { kind: 'write', head: ch.head, put: two.put, add: two.add }]
  if (ch.kind === 'activate') return [{ ...ch, ...one }, { kind: 'write', head: ch.head, ...two }]
  return [{ ...ch, ...one }, { ...ch, ...two }]
}
const pause = () => new Promise((ok) => setTimeout(ok, 5))
/** a connection that writes a large change as two commits, a database's time apart, once `check` lets it pass */
const inParts = (c, check = () => {}) => ({
  async commit (e, ch) {
    if (!isLarge(ch)) return c.commit(e, ch)
    check(e, ch)
    const [first, rest] = asTwo(ch)
    const r = await c.commit(e, first)
    if (!r.ok) return r
    await pause()
    return c.commit(r.version, rest)
  },
})
/** `translated` over a map from inner to outer tokens that the adapter changes */
const relabelled = (c, m) => translated(c, (t) => m.get(t) ?? t, (o) => { for (const [i, x] of m) if (x === o) return i; return o })
const onceRenamed = (ctx, read) => (ctx.renamed === undefined ? read() : ctx.renamed.then(read))
/** the same, but the token the head had is shown until the second commit has ended */
const rowsBeforeToken = (c, ctx, between = pause) => {
  const m = ctx.shared, base = relabelled(c, m)
  return {
    // a read waits while the first part is written and its token renamed, so that none meets the token in between
    readHead: () => onceRenamed(ctx, () => base.readHead()),
    get: (k, v) => onceRenamed(ctx, () => base.get(k, v)),
    scan: (r, v) => onceRenamed(ctx, () => base.scan(r, v)),
    async commit (e, ch) {
      if (!isLarge(ch) || ch.kind !== 'write') return base.commit(e, ch)
      recordCommitRequest(e, ch)
      const [first, rest] = asTwo(ch)
      // a commit that will not go through is left whole
      const { rows } = await c.get(ch.add.slice(-1).map((x) => x.key))
      if (ctx.planned || rows.length > 0) return base.commit(e, ch)
      let done
      ctx.renamed = new Promise((ok) => { done = () => { ctx.renamed = undefined; ok() } })
      const r = await c.commit(e, { ...first, head: (await c.readHead()).head })
      if (!r.ok) { done(); return r }
      m.set(r.version, e)
      const next = between()
      done()
      await next
      return c.commit(r.version, rest)
    },
  }
}
/** the middle of a large commit: it lasts until `late` was asked for an answer in it, a second at most, so a suite that
 *  does not look, or a driver with one connection, does not hang */
const middle = (ctx) => {
  const mid = ctx.mid = {}
  mid.ended = new Promise((ok) => { mid.end = () => { ctx.mid = undefined; ok() } })
  return new Promise((ok) => { const timer = setTimeout(ok, 1000); mid.asked = () => { clearTimeout(timer); ok() } })
}
/** a read that, where it begins in the middle of a commit, answers `change` of what it read, and only once the commit has
 *  ended */
const late = async (ctx, read, change = (x) => x) => {
  const mid = ctx.mid
  const x = await read()
  if (mid === undefined) return x
  mid.asked()
  await mid.ended
  return change(x)
}
/** a sound commit that waits in its middle */
const slowly = (c, ctx) => async (e, ch) => {
  if (!isLarge(ch)) return c.commit(e, ch)
  recordCommitRequest(e, ch)
  await middle(ctx)
  try { return await c.commit(e, ch) } finally { ctx.mid.end() }
}
/** the rows of an answer without the first */
const firstLost = (r) => (r.ok ? { ...r, rows: r.rows.slice(1) } : r)
/** a large change as two commits under one token, the final one, shown from the first on. The state between them lasts
 *  until a reader has scanned under that token and read the head again, a second at most: so a suite that looks has
 *  seen it, and one that does not look, or a driver with one connection, does not hang. */
const finalTokenEarly = (pick) => (c, ctx) => {
  const m = ctx.shared, base = relabelled(c, m)
  return {
    ...base,
    readHead () { if (ctx.gap?.scanned) ctx.gap.end(); return base.readHead() },
    async scan (r, v) { const x = await base.scan(r, v); if (ctx.gap !== undefined && v === ctx.gap.token) ctx.gap.scanned = true; return x },
    async commit (e, ch) {
      if (!isLarge(ch) || ch.progress === null) return base.commit(e, ch)
      recordCommitRequest(e, ch)
      const [first, rest] = asTwo(ch, pick)
      const inner = [...m].find(([, o]) => o === e)?.[0] ?? e
      const r = await c.commit(inner, first)
      if (!r.ok) return r
      const token = `whole:${r.version}`
      m.set(r.version, token)
      await new Promise((ok) => { const timer = setTimeout(ok, 1000); ctx.gap = { token, scanned: false, end: () => { clearTimeout(timer); ok() } } })
      ctx.gap = undefined
      const s = await c.commit(r.version, rest)
      m.delete(r.version)
      if (!s.ok) return s
      m.set(s.version, token)
      return { ok: true, version: token }
    },
  }
}
const FULL = ['19b', '19c', '19d']
const PAGES = [...FULL, '19f', '19g']
/** the last page that has a row says more in the scans of 500 that `which` names by their version; the next is empty */
const lastSaysMore = (which) => (c) => ({
  scan: async (r, v) => { const x = await c.scan(r, v); return x.ok && r.limit === 500 && which(v) && x.rows.length > 0 ? { ...x, more: true } : x },
})
/** a later page of such a scan holds the one after it too */
const twoAsOne = (which) => (c) => ({
  async scan (r, v) {
    const x = await c.scan(r, v)
    if (!x.ok || !x.more || r.limit !== 500 || r.after === undefined || !which(v)) return x
    const y = await c.scan({ ...r, after: x.rows.at(-1).key }, v)
    return y.ok ? { ...y, rows: [...x.rows, ...y.rows] } : y
  },
})
/** an adapter that changes a large request, once it is checked, before it writes it */
const changed = (change) => (c) => ({ commit: async (e, ch) => { recordCommitRequest(e, ch); return c.commit(e, isLarge(ch) ? change(ch) : ch) } })

const WRONG = {
  // compares the token, waits, then commits on whatever token is current: no compare-and-swap
  'checks the token before the transaction': [wrong((c) => ({
    async commit (e, ch) {
      if (tokenOf(await c.readHead()) !== e) return { ok: false, reason: 'conflict' }
      await turn()
      return c.commit(tokenOf(await c.readHead()), ch)
    },
  })), '3', 'exactly one of two commits on one token succeeds'],
  // numbers its tokens per connection: a reopened connection starts again at 1
  'resets a counter': [wrong((c, ctx) => {
    let n = 0
    const outOf = ctx.shared
    const backOf = (ctx.back ??= new Map())
    return translated(c, (t) => { if (!outOf.has(t)) { const o = `c${++n}`; outOf.set(t, o); backOf.set(o, t) } return outOf.get(t) }, (o) => backOf.get(o) ?? o)
  }), '4', 'the token is fresh'],
  // its token is the head text
  'takes the content as token': [wrong((c, ctx) => {
    const back = ctx.shared
    return translated(c, (t, h) => { const o = h.kind === 'records' ? `text:${h.head}` : t; back.set(o, t); return o }, (o) => back.get(o) ?? o)
  }), '4', 'the token is fresh'],
  // looks for occupied adds before the compare-and-swap
  'reports exists before conflict': [wrong((c) => ({
    async commit (e, ch) {
      const add = (ch.add ?? []).map((r) => r.key)
      if (add.length > 0) { const g = await c.get(add); const hit = add.find((k) => g.rows.some((r) => r.key === k)); if (hit !== undefined) return { ok: false, reason: 'exists', key: hit } }
      return c.commit(e, ch)
    },
  })), '5', 'a stale token and an occupied add: conflict, not exists'],
  // an abort after n writes leaves the head and the first n - 1 rows standing
  'leaves the prefix of an aborted commit': [wrong((c, ctx) => ({
    async commit (e, ch) {
      const f = ctx.planned; ctx.planned = undefined
      if (f === undefined) return c.commit(e, ch)
      const n = f.end === 'full' ? 1 : f.after
      if (n > 0) await c.commit(e, partOf(ch, n - 1))
      throw new RecordStoreError('failed')
    },
  }), (ctx) => ({ fail: (f) => { if (f.end === 'abort' || f.end === 'full') ctx.planned = f; else ctx.inner.fail(f) } })), '2', 'leaves the head and the token'],
  // add as put
  'add that overwrites': [wrong((c) => ({
    commit: (e, ch) => c.commit(e, ch.add === undefined || ch.kind === 'discard' ? ch : { ...ch, put: [...(ch.put ?? []), ...ch.add], add: [] }),
  })), '5', 'exists names the first added key that has a row'],
  // takes the success of its last request for the transaction's: an abort after every request is reported ok
  'reports success at the last request': [wrong((c, ctx) => ({
    async commit (e, ch) {
      const f = ctx.planned; ctx.planned = undefined
      if (f !== undefined) ctx.inner.fail(f)
      try { return await c.commit(e, ch) } catch (err) {
        if (f?.end === 'abort' && f.after >= 1 + writesOf(ch).length + (ch.lock === undefined ? 0 : 1)) return { ok: true, version: `${e}'` }
        throw err
      }
    },
  }), (ctx) => ({ fail: (f) => { ctx.planned = f } })), '2', 'ends failed'],
  // a lost answer reported as failed: nothing written, it claims
  'reports failed before the final outcome': [wrong((c) => ({
    async commit (e, ch) {
      try { return await c.commit(e, ch) } catch (err) { if (err instanceof RecordStoreError && err.code === 'unknown') throw new RecordStoreError('failed'); throw err }
    },
  })), '7', 'the commit rejects unknown'],
  // waits before it reads the request
  'copies after the first wait': [wrong((c) => ({
    commit: async (e, ch) => { await turn(); return c.commit(e, ch) },
    get: async (k, v) => { await turn(); return c.get(k, v) },
    scan: async (r, v) => { await turn(); return c.scan(r, v) },
  })), '17', 'wrote what was asked at the call'],
  // more when the page is full, whether or not a further row exists
  'takes more from the page length': [wrong((c) => ({
    scan: async (r, v) => { const x = await c.scan(r, v); return x.ok ? { ...x, more: x.rows.length === r.limit } : x },
  })), '15', 'exactly full'],
  // continues at the last key, not after it
  'reads after inclusively': [wrong((c) => ({
    scan: (r, v) => {
      if (r.after === undefined) return c.scan(r, v)
      const { after, ...rest } = r
      return c.scan({ ...rest, from: after > r.from ? after : r.from }, v)
    },
  })), '15', 'exclusively'],
  // orders by localeCompare
  'orders by localeCompare': [wrong((c) => ({
    async scan (r, v) {
      if (v !== undefined && tokenOf(await c.readHead()) !== v) return { ok: false, reason: 'conflict' }
      const all = []
      let after
      for (;;) { const p = await c.scan(after === undefined ? { from: '-', limit: 500 } : { from: '-', after, limit: 500 }); all.push(...p.rows); if (!p.more) break; after = p.rows.at(-1).key }
      const hits = all.filter((x) => x.key.localeCompare(r.from) >= 0 && (r.to === undefined || x.key.localeCompare(r.to) < 0) && (r.after === undefined || x.key.localeCompare(r.after) > 0))
        .sort((x, y) => x.key.localeCompare(y.key))
      return { ok: true, rows: hits.slice(0, r.limit), more: hits.length > r.limit }
    },
  })), '15', 'digits'],
  // checks the version, then reads the rows in a second transaction (its barrier stands in the gap)
  'reads the rows in a second transaction': [wrong((c, ctx) => {
    const gap = async () => { const h = ctx.holds.shift(); if (h) { h.reach(); await h.released } }
    return {
      async get (k, v) { if (v !== undefined && tokenOf(await c.readHead()) !== v) return { ok: false, reason: 'conflict' }; await gap(); return c.get(k) },
      async scan (r, v) { if (v !== undefined && tokenOf(await c.readHead()) !== v) return { ok: false, reason: 'conflict' }; await gap(); return c.scan(r) },
    }
  }, (ctx) => {
    ctx.holds = []
    return { hold: () => { let reach, release; const reached = new Promise((ok) => { reach = ok }); const released = new Promise((ok) => { release = ok }); ctx.holds.push({ reach, released }); return { reached, release } } }
  }), '16b', 'with a write at the barrier conflicts'],
  // checks the version on a first page only
  'checks the version on the first page only': [wrong((c) => ({
    scan: (r, v) => c.scan(r, r.after === undefined ? v : undefined),
  })), '16', 'a later page after a write between pages conflicts'],
  // keeps what it read for every connection of the stock, and keeps it after a lost answer
  'reads from an old cache after unknown': [wrong((c, ctx) => {
    const cache = ctx.shared
    return {
      async get (keys, v) {
        if (v !== undefined) return c.get(keys, v)
        const missing = keys.filter((k) => !cache.has(k))
        const r = await c.get(missing)
        if (!r.ok) return r
        for (const k of missing) cache.set(k, r.rows.find((x) => x.key === k)?.value ?? null)
        return { ok: true, rows: keys.filter((k) => cache.get(k) !== null).map((k) => ({ key: k, value: cache.get(k) })) }
      },
      async commit (e, ch) {
        const r = await c.commit(e, ch)
        if (r.ok) { for (const x of [...(ch.put ?? []), ...(ch.add ?? [])]) cache.set(x.key, x.value); for (const k of ch.del ?? []) cache.set(k, null) }
        return r
      },
    }
  }), '7', 'the attempt row and the token tell the same'],
  // takes a key in any case as the same key
  'normalises keys': [wrong((c) => {
    const low = (k) => (typeof k === 'string' ? k.toLowerCase() : k)
    const rows = (l) => l?.map((x) => (x && typeof x === 'object' ? { ...x, key: low(x.key) } : x))
    return {
      get: (k, v) => c.get(Array.isArray(k) ? k.map(low) : k, v),
      scan: (r, v) => c.scan(r && typeof r === 'object' ? { ...r, from: low(r.from), ...(r.to === undefined ? {} : { to: low(r.to) }), ...(r.after === undefined ? {} : { after: low(r.after) }) } : r, v),
      commit: (e, ch) => c.commit(e, ch && typeof ch === 'object' ? { ...ch, ...(ch.put ? { put: rows(ch.put) } : {}), ...(ch.add ? { add: rows(ch.add) } : {}), ...(ch.del ? { del: ch.del.map(low) } : {}) } : ch),
    }
  }), '15', 'keys that differ by case, digits or punctuation are distinct keys'],
  // drops a key it saw before, in a get and in a commit
  'deduplicates keys': [wrong((c) => {
    return {
      get: (k, v) => c.get(Array.isArray(k) ? [...new Set(k)] : k, v),
      commit: (e, ch) => {
        if (!ch || typeof ch !== 'object') return c.commit(e, ch)
        const seen = new Set()
        const keep = (k) => { if (seen.has(k)) return false; seen.add(k); return true }
        const out = { ...ch }
        for (const l of ['put', 'add']) if (Array.isArray(ch[l])) out[l] = ch[l].filter((x) => !x || keep(x.key))
        if (Array.isArray(ch.del)) out.del = ch.del.filter(keep)
        return c.commit(e, out)
      },
    }
  }), '18', 'a key twice'],
  // cuts a page by UTF-16 code units
  'counts UTF-16': [wrong((c) => ({
    async scan (r, v) {
      const rows = []
      let units = 0, after = r.after
      for (;;) {
        const p = await c.scan({ ...r, limit: 1, ...(after === undefined ? {} : { after }) }, v)
        if (!p.ok) return p
        if (p.rows.length === 0) return { ok: true, rows, more: false }
        const x = p.rows[0], size = x.key.length + x.value.length
        if (rows.length === r.limit || (rows.length > 0 && units + size > RECORD_LIMITS.pageBytes)) return { ok: true, rows, more: true }
        rows.push(x); units += size; after = x.key
      }
    },
  })), '19', 'a page is over'],
  // carries what the limits were before an act of a large installation was one commit
  'has no room for a large commit in bytes': [wrong((c) => ({
    commit: async (e, ch) => { recordCommitRequest(e, ch); if (sizeOf(ch) > 4 * 1024 * 1024) throw new RecordStoreError('failed'); return c.commit(e, ch) },
  })), '19b', 'the commit succeeds'],
  'has no room for a large commit in rows': [wrong((c) => ({
    commit: async (e, ch) => { recordCommitRequest(e, ch); if (writesOf(ch).length > 2000) throw new RecordStoreError('failed'); return c.commit(e, ch) },
  })), '19c', 'the commit succeeds'],
  'has no room for a commit large in both': [wrong((c) => ({
    commit: async (e, ch) => { recordCommitRequest(e, ch); if (sizeOf(ch) > 4 * 1024 * 1024 && writesOf(ch).length > 2000) throw new RecordStoreError('failed'); return c.commit(e, ch) },
  })), '19d', 'the commit succeeds'],
  // takes a commit whatever its size
  'takes a commit over the limit in bytes': [wrong((c) => inParts(c)), '19b', 'one byte over is refused'],
  'takes a commit over the limit in rows': [wrong((c) => inParts(c)), '19c', 'one row over is refused'],
  // holds a commit to the bytes by its UTF-16 units
  'measures a commit in UTF-16 units': [wrong((c) => inParts(c, (e, ch) => {
    if (sizeOf(ch, (x) => x?.length ?? 0) > RECORD_LIMITS.commitBytes || writesOf(ch).length >= RECORD_LIMITS.commitRows) throw new TypeError('too large')
  })), '19b', 'one byte over is refused'],
  // refuses what is over the limits and writes a large commit in two transactions
  'writes a large commit as two': [wrong((c) => inParts(c, recordCommitRequest)), FULL, 'the old token or the final one'],
  'writes a large create as two': [wrong((c) => inParts(c, recordCommitRequest)), '19f', 'the old token or the final one'],
  'writes a large step of a move as two': [wrong((c) => inParts(c, recordCommitRequest)), '19g', 'the old token or the final one'],
  'writes a large discard as two': [wrong((c) => { const p = inParts(c, recordCommitRequest); return { commit: (e, ch) => (ch?.kind === 'discard' ? p : c).commit(e, ch) } }), '19g', 'a full discard: one transaction: while it runs the head has the old token or the final one'],
  'writes rows of a large commit before its token moves': [wrong((c, ctx) => rowsBeforeToken(c, ctx), (ctx) => ({ fail: (f) => { ctx.planned = true; ctx.inner.fail(f) } })), FULL, 'under the old token the old stock: the rows are not all there'],
  // the same, and the second connection answers a scan of the state between only once the commit has ended
  'answers rows of a large commit under the old token, late': [wrong((c, ctx) => {
    const p = rowsBeforeToken(c, ctx, () => middle(ctx))
    return {
      ...p,
      commit: async (e, ch) => { try { return await p.commit(e, ch) } finally { ctx.mid?.end() } },
      scan: (r, v) => onceRenamed(ctx, () => late(ctx, () => p.scan(r, v))),
    }
  }, (ctx) => ({ fail: (f) => { ctx.planned = true; ctx.inner.fail(f) } })), FULL, 'under the old token the old stock: the rows are not all there'],
  'answers a get that leaves out a row while a large commit runs, late': [wrong((c, ctx) => ({
    commit: slowly(c, ctx),
    get: (k, v) => late(ctx, () => c.get(k, v), firstLost),
  })), FULL, 'under the old token the old stock: a get answers other rows than a scan'],
  'answers rows that nobody wrote in an empty stock while a large create runs, late': [wrong((c, ctx) => ({
    commit: slowly(c, ctx),
    scan: (r, v) => late(ctx, () => c.scan(r, v), (x) => ({ ...x, rows: [{ key: 'b/0', value: 'b/0#1' }] })),
  })), '19f', 'under the old token the old stock: the rows are not all there'],
  'shows the old port another value while a large step of a move runs, late': [wrong((c, ctx) => ({ commit: slowly(c, ctx) }), (ctx) => ({
    oldPort: () => ({ read: () => late(ctx, () => ctx.old.read(), (x) => ({ ...x, state: { other: 1 } })), commit: (v, state) => ctx.old.commit(v, state) }),
  })), ['19f', '19g'], 'under the old token the old stock: the old port reads something else'],
  'refuses the reads under the token of the head while a large commit runs': [wrong((c, ctx) => ({
    commit: slowly(c, ctx),
    scan: async (r, v) => { if (!ctx.mid || v === undefined) return c.scan(r, v); if (ctx.refused) ctx.mid.asked(); ctx.refused = true; return { ok: false, reason: 'conflict' } },
  })), FULL, 'under the old token the old stock: a read conflicts while the head has its token'],
  'shows the old head again after the new one of a large commit': [wrong((c, ctx) => ({
    async commit (e, ch) {
      if (!isLarge(ch)) return c.commit(e, ch)
      const was = await c.readHead()
      const r = await c.commit(e, ch)
      if (!r.ok) return r
      ctx.heads = [await c.readHead(), was]
      const asked = middle(ctx)
      await asked
      ctx.mid.end()
      return r
    },
    async readHead () { if (!ctx.mid) return c.readHead(); if (ctx.heads.length === 0) { ctx.mid.asked(); return c.readHead() } return ctx.heads.shift() },
  })), FULL, 'the head has the old token again after another'],
  'shows a part of a large commit that then aborts': [wrong((c, ctx) => ({
    commit: slowly(c, ctx),
    scan: async (r, v) => { const x = await c.scan(r, v); if (!ctx.mid || !ctx.planned) return x; ctx.mid.asked(); return firstLost(x) },
  }), (ctx) => ({ fail: (f) => { ctx.planned = true; ctx.inner.fail(f) } })), '19e', 'nothing is written: while it runs, under the old token the old stock: the rows are not all there'],
  // shows the final token over a part of the commit
  'shows the final token before all rows of a large commit stand': [wrong(finalTokenEarly()), FULL, 'under the final token the new stock: the rows are not all there'],
  'shows the final token before a large commit has deleted': [wrong(finalTokenEarly((kind) => kind !== 'del')), FULL, 'under the final token the new stock: the rows are not all there'],
  'shows the final token before a large commit has replaced': [wrong(finalTokenEarly((kind) => kind !== 'put')), FULL, 'under the final token the new stock: the rows are not all there'],
  'shows the final token before all rows of a large create stand': [wrong(finalTokenEarly()), '19f', 'under the final token the new stock: the rows are not all there'],
  'shows the final token before all rows of a large stage stand': [wrong(finalTokenEarly()), '19g', 'under the final token the new stock: the rows are not all there'],
  'shows the final token before all rows of a large activate stand': [wrong((c, ctx) => {
    const p = finalTokenEarly()(c, ctx)
    return { ...p, commit: (e, ch) => (ch?.kind === 'activate' ? p : c).commit(e, ch) }
  }), '19g', 'a full activate: one transaction: while it runs, under the final token the new stock: the rows are not all there'],
  // keeps every row of a large commit and something else beside them than it was given
  'stores another head with a large commit': [wrong(changed((ch) => ({ ...ch, head: 'X' }))), FULL, 'the head is not its own'],
  'stores another head with a large create': [wrong(changed((ch) => ({ ...ch, head: 'X' }))), '19f', 'the head is not its own'],
  'stores another progress with a large stage': [wrong(changed((ch) => (ch.kind === 'stage' ? { ...ch, progress: 'X' } : ch))), '19g', 'the head is not its own'],
  'stores another lock with a large create': [wrong(changed((ch) => ({ ...ch, lock: '{"lock":"X"}' }))), '19f', 'the old port reads something else'],
  'stores another lock with a large activate': [wrong(changed((ch) => (ch.kind === 'activate' ? { ...ch, lock: '{"lock":"X"}' } : ch))), '19g', 'the old port reads something else'],
  // (the row is hidden, not deleted: one write more would be over a limit)
  'removes a row a large commit does not name': [wrong((c, ctx) => {
    const without = (r) => (r.ok && ctx.gone ? { ...r, rows: r.rows.filter((x) => x.key !== 'b/0') } : r)
    return {
      commit: async (e, ch) => { const r = await c.commit(e, ch); if (r.ok && isLarge(ch)) ctx.gone = true; return r },
      get: async (k, v) => without(await c.get(k, v)),
      scan: async (r, v) => without(await c.scan(r, v)),
    }
  }), FULL, 'stands where b/0 should'],
  'answers a token that is not the one of the head after a large commit': [wrong((c) => ({
    commit: async (e, ch) => { const r = await c.commit(e, ch); return r.ok && isLarge(ch) ? { ok: true, version: `${r.version}'` } : r },
  })), FULL, 'the head has the'],
  'leaves a row of a large commit out of a get': [wrong((c, ctx) => ({
    commit: async (e, ch) => { const r = await c.commit(e, ch); if (r.ok && isLarge(ch)) ctx.lost = writesOf(ch)[0][1].key; return r },
    get: async (k, v) => { const r = await c.get(k, v); return r.ok ? { ...r, rows: r.rows.filter((x) => x.key !== ctx.lost) } : r },
  })), FULL, 'a get answers other rows than a scan'],
  // an abort of a large commit leaves what was written before it
  'leaves the prefix of an aborted large commit': [wrong((c, ctx) => ({
    async commit (e, ch) {
      const f = ctx.planned; ctx.planned = undefined
      if (f === undefined || !isLarge(ch)) { if (f !== undefined) ctx.inner.fail(f); return c.commit(e, ch) }
      await c.commit(e, partOf(ch, f.after - 1))
      throw new RecordStoreError('failed')
    },
  }), (ctx) => ({ fail: (f) => { if (f.end === 'abort') ctx.planned = f; else ctx.inner.fail(f) } })), '19e', 'the head has the token of the stock'],
  // finds the occupied add of a large commit after it wrote the others
  'leaves the rows before an occupied add of a large commit': [wrong((c) => ({
    commit: async (e, ch) => { const r = await c.commit(e, ch); if (!r.ok && r.reason === 'exists' && isLarge(ch)) await c.commit(e, { ...ch, add: ch.add.filter((x) => x.key !== r.key) }); return r },
  })), '19e', '19e: an add that meets a row: after it: the head has the token of the stock'],
  // says a large commit went through and keeps the first writes of it
  'keeps the first writes of a large commit': [wrong(changed((ch) => partOf(ch, 2000))), '19c', 'the rows are not all there'],
  'loses the last write of a large commit': [wrong(changed((ch) => partOf(ch, writesOf(ch).length - 1))), FULL, 'the rows are not all there'],
  // pages at their borders: each with the version alone, and without one alone
  'says more on the last page with a version': [wrong(lastSaysMore((v) => v !== undefined)), PAGES, 'a page says more where no further row is in the range'],
  'says more on the last page without a version': [wrong(lastSaysMore((v) => v === undefined)), PAGES, 'a page says more where no further row is in the range'],
  'answers two pages as one with a version': [wrong(twoAsOne((v) => v !== undefined)), PAGES, 'a page is over'],
  'answers two pages as one without a version': [wrong(twoAsOne((v) => v === undefined)), PAGES, 'a page is over'],
  'goes on behind the end of the range in a full page': [wrong((c) => ({
    scan: (r, v) => { if (r?.limit !== 500 || r.to === undefined) return c.scan(r, v); const { to, ...rest } = r; return c.scan(rest, v) },
  })), FULL, 'a range of exactly one full page: a page says more where no further row is in the range'],
  'cuts a get at the bytes of a page': [wrong((c) => ({
    get: async (k, v) => {
      const x = await c.get(k, v)
      let n = 0
      return x.ok ? { ...x, rows: x.rows.filter((r) => (n += lengthOf(r.key) + lengthOf(r.value)) <= RECORD_LIMITS.pageBytes) } : x
    },
  })), '19b', 'keys answers every row'],
  'mixes two stocks in a scan without a version': [wrong((c) => ({
    scan: async (r, v) => {
      if (v !== undefined) return c.scan(r, v)
      const x = await c.scan(r)
      await turn()
      const y = await c.scan(r)
      return { ...y, rows: y.rows.map((z, i) => (i === 0 && x.rows[0]?.key === z.key ? x.rows[0] : z)) }
    },
  })), '16', 'a scan without version sees one complete stock'],
  'mixes two stocks in a scan without a version while a large commit runs': [wrong((c, ctx) => ({
    commit: slowly(c, ctx),
    scan: async (r, v) => { const x = await c.scan(r, v); if (!ctx.mid || v !== undefined) return x; ctx.mid.asked(); return firstLost(x) },
  })), FULL, 'under the old token the old stock: the rows are not all there'],
  // hands the values of the first two hits out under each other's key
  'swaps values between keys': [wrong((c) => ({
    async get (k, v) {
      const r = await c.get(k, v)
      if (!r.ok || r.rows.length < 2) return r
      const [x, y, ...rest] = r.rows
      return { ok: true, rows: [{ key: x.key, value: y.value }, { key: y.key, value: x.value }, ...rest] }
    },
  })), '14', 'each under its key'],
  // reads an empty text as no row
  'loses the empty text': [wrong((c) => ({
    get: async (k, v) => { const r = await c.get(k, v); return r.ok ? { ...r, rows: r.rows.filter((x) => x.value !== '') } : r },
    scan: async (k, v) => { const r = await c.scan(k, v); return r.ok ? { ...r, rows: r.rows.filter((x) => x.value !== '') } : r },
  })), '14', 'each under its key'],
  // replaces the old value by a lock already on the first staged page
  'locks on the first staged page': [wrong((c, ctx) => ({
    async commit (e, ch) {
      const was = await c.readHead()
      const r = await c.commit(e, ch)
      if (!r.ok || ch.kind !== 'stage' || was.kind !== 'legacy') return r
      const o = await ctx.old.read()
      await ctx.old.commit(o.version, '{"lock":"early"}')
      return { ok: true, version: tokenOf(await c.readHead()) }
    },
  })), '12', 'after stage page 1'],
  // on a legacy or moving stock compares only the move's part of the token
  'checks only the progress, not the old value\'s version': [wrong((c) => ({
    async commit (e, ch) {
      const h = await c.readHead()
      const part = (t) => (typeof t === 'string' ? t.split('+')[1] : t)
      if ((h.kind === 'legacy' || h.kind === 'moving') && part(e) === part(h.version)) e = h.version
      return c.commit(e, ch)
    },
  })), '12', 'after an old-port write, a prepared stage conflicts'],
  // after discard(null) hands out the token the legacy stock had before the move
  'lets the old token return after discard': [wrong((c, ctx) => {
    const m = ctx.shared // inner -> outer
    const back = (o) => { for (const [i, x] of m) if (x === o) return i; return o }
    return {
      ...translated(c, (t) => m.get(t) ?? t, back),
      async readHead () { const h = await c.readHead(); if (h.kind === 'legacy' && !ctx.first) ctx.first = h.version; return h.kind === 'empty' ? h : { ...h, version: m.get(h.version) ?? h.version } },
      async commit (e, ch) {
        const r = await c.commit(e === null ? null : back(e), ch)
        if (r.ok && ch.kind === 'discard' && ch.progress === null && ctx.first) { m.set(r.version, ctx.first); return { ok: true, version: ctx.first } }
        return r.ok ? { ok: true, version: m.get(r.version) ?? r.version } : r
      },
    }
  }), '12', 'discard(null): the legacy token never had before'],
  // reads a store it cannot read as empty
  'treats a missing head as empty': [wrong((c) => ({
    readHead: async () => { try { return await c.readHead() } catch { return { kind: 'empty' } } },
  })), '13', 'a head without the lock: readHead rejects damaged'],
  // refuses the head of a damaged stock, but answers a read without version as if its rows were absent
  'reads a damaged stock as absent rows': [wrong((c) => ({
    get: async (k, v) => { try { return await c.get(k, v) } catch (e) { if (v !== undefined || !(e instanceof RecordStoreError && e.code === 'damaged')) throw e; return { ok: true, rows: [] } } },
  })), '13', 'a head without the lock: a get rejects damaged'],
  // reports a damaged stock as a failure that may pass
  'reports a damaged stock as failed': [wrong((c) => {
    const as = (f) => async (...args) => { try { return await f(...args) } catch (e) { if (e instanceof RecordStoreError && e.code === 'damaged') throw new RecordStoreError('failed'); throw e } }
    return { readHead: as(() => c.readHead()), get: as((k, v) => c.get(k, v)), scan: as((r, v) => c.scan(r, v)), commit: as((e, ch) => c.commit(e, ch)) }
  }), '13', 'a head without the lock: readHead rejects damaged'],
  // takes the lock without a head for a legacy value
  'reads the lock without a head as legacy': [wrong((c, ctx) => ({
    readHead: async () => {
      try { return await c.readHead() } catch (e) {
        const o = await ctx.old.read()
        if (o.version === null) throw e
        return { kind: 'legacy', version: `${o.version}+o`, state: o.state }
      }
    },
  })), '13b', 'drop-head on records: readHead rejects damaged'],
}

for (const [name, [open, ids, comparison]] of Object.entries(WRONG)) for (const id of [ids].flat()) {
  test(`the record store contract fails the adapter that ${name}, at case ${id}: ${comparison}`, async () => {
    const { failed } = await runContract(open, id)
    const e = failed.get(id)
    assert.ok(e !== undefined, `case ${id} fails`)
    assert.equal(e.code, 'ERR_ASSERTION', `case ${id} fails at an assertion, not by a throw: ${String(e)}`)
    assert.ok(e.message.includes(comparison), `case ${id} fails at "${comparison}": ${e.message.split('\n')[0]}`)
  })
}
