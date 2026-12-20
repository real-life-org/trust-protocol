// record-store-memory — the reference `RecordStore` in memory. EXPERIMENTAL.
//
// One stock, any number of connections on it (`connect()`), each closed on
// its own; the stock outlives every connection, so closing one and
// connecting again is a reopening. Volatile: durable only for later readers
// of this stock in this process.
//
// Every method copies and checks its request first (record-store.ts), then
// waits a turn as a database would, then runs its transaction without a
// pause. So copies before the first wait, one complete stock per read and
// all or nothing hold by construction, and a test can interleave other
// connections at the wait.
//
// For tests the stock also offers what a database does on its own: the old
// port on the same stock (`oldPort()`, a `Store` whose value and version are
// the legacy stock, written as an older library would), the ends of the next
// commits (`fail`), a failing read (`failRead`), barriers at a call's wait
// (`hold`), damage the port cannot cause and after which every call rejects
// `damaged` (`damage`), and the number of
// commits that reached their transaction (`commitsBegun`).
import type { CommitResult, Store, StoreSnapshot } from './ports.js'
import type { OpaqueHolderState } from './state.js'
import {
  RECORD_LIMITS, RecordStoreError, recordCommitRequest, recordGetRequest, recordKindFits, recordScanRequest, recordTextBytes,
} from './record-store.js'
import type {
  RecordChange, RecordCommitRequest, RecordCommitResult, RecordGetResult, RecordHead, RecordKey, RecordRow, RecordScanRange,
  RecordScanResult, RecordStore,
} from './record-store.js'

/** How the next commit on a stock ends. */
export type RecordFault =
  /** fails before writing: `failed` */
  | { end: 'failed' }
  /** the answer is lost: `unknown`; `written` says whether the commit stands */
  | { end: 'unknown', written: boolean }
  /** the transaction aborts after `after` of its writes were accepted (all of them, where `after` is no smaller):
   *  nothing stands, `failed` */
  | { end: 'abort', after: number }
  /** the disk is full: nothing stands, `failed`; the next commit is not affected */
  | { end: 'full' }

/** Damage the port cannot cause: after it the stock is damaged (`RecordStoreError('damaged')`). */
export type RecordDamage =
  /** a records stock loses its lock (the old value goes): a head without the lock */
  | 'drop-lock'
  /** a records stock loses its head (the lock stays): the lock without a head, never a legacy stock */
  | 'drop-head'
  /** a row appears beside no head and no move (on an empty or a legacy stock): rows without either */
  | 'stray-row'

/** A barrier: the next call of its kind on the stock stops at its wait until released. */
export interface RecordHold {
  /** resolves once a call has reached the barrier */
  readonly reached: Promise<void>
  release (): void
}

/** the old value; `lock` is the mark beside it that tells the lock this store wrote from a legacy value, without
 *  reading the text (an adapter keeps such a mark where older readers ignore it) */
interface Old { state: unknown, version: string, lock: boolean }
type State = { kind: RecordHead['kind'], token: string | null } | { damaged: string }

const turn = (): Promise<void> => Promise.resolve().then(() => undefined)

/** The common stock of every connection. */
class Stock {
  seq = 0
  head: { text: string, version: string } | null = null
  old: Old | null = null
  progress: string | null = null
  /** the move's own part of the legacy token; kept after a discard so the legacy token never comes back */
  meta: string | null = null
  rows = new Map<RecordKey, string>()
  #sorted: RecordKey[] | null = null
  faults: RecordFault[] = []
  readFaults = 0
  holds: Record<'read' | 'commit', Array<{ reach: () => void, released: Promise<void> }>> = { read: [], commit: [] }
  commitsBegun = 0

  fresh (): string { return `r${++this.seq}` }

  sorted (): RecordKey[] {
    if (this.#sorted === null) this.#sorted = [...this.rows.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return this.#sorted
  }

  set (key: RecordKey, value: string | undefined): void {
    if (value === undefined) this.rows.delete(key); else this.rows.set(key, value)
    this.#sorted = null
  }

  state (): State {
    const { head, old, progress } = this
    if (head !== null) {
      if (old === null || !old.lock) return { damaged: 'a head without the lock' }
      if (progress !== null) return { damaged: 'a head beside a move in progress' }
      return { kind: 'records', token: head.version }
    }
    if (old !== null && old.lock) return { damaged: 'the lock without a head' }
    if (progress !== null) {
      if (old === null) return { damaged: 'a move without the legacy value' }
      return { kind: 'moving', token: this.legacyToken() }
    }
    if (this.rows.size > 0) return { damaged: 'rows without a head, a lock or a move' }
    if (old !== null) return { kind: 'legacy', token: this.legacyToken() }
    return { kind: 'empty', token: null }
  }

  legacyToken (): string { return `${(this.old as Old).version}+${this.meta ?? 'o'}` }

  async wait (point: 'read' | 'commit'): Promise<void> {
    await turn()
    const hold = this.holds[point].shift()
    if (hold !== undefined) { hold.reach(); await hold.released }
  }
}

const damaged = (why: string): RecordStoreError => new RecordStoreError('damaged', `record store: the stock is damaged: ${why}`)

export class InMemoryRecordStore implements RecordStore {
  readonly #stock: Stock
  #closed = false

  /** A connection on a fresh, empty stock, or on the stock of `on`. */
  constructor (on?: InMemoryRecordStore) {
    this.#stock = on === undefined ? new Stock() : on.#stock
  }

  /** Another connection on this stock. */
  connect (): InMemoryRecordStore { return new InMemoryRecordStore(this) }

  /** Close this connection: every later call on it rejects `failed`; the stock and other connections stay. */
  close (): void { this.#closed = true }

  /** How the next commits on this stock end, in order. */
  fail (fault: RecordFault): void { this.#stock.faults.push(fault) }

  /** The next read call on this stock (readHead, get, scan) fails: `failed`. */
  failRead (): void { this.#stock.readFaults++ }

  /** A barrier at the wait of the next read call or commit on this stock. */
  hold (point: 'read' | 'commit'): RecordHold {
    let reach!: () => void, release!: () => void
    const reached = new Promise<void>((ok) => { reach = ok })
    const released = new Promise<void>((ok) => { release = ok })
    this.#stock.holds[point].push({ reach, released })
    return { reached, release }
  }

  /** Damage the stock as only a fault outside the port could. */
  damage (what: RecordDamage): void {
    const s = this.#stock
    if (what === 'drop-lock') s.old = null
    else if (what === 'drop-head') s.head = null
    else s.set('stray', 'stray')
  }

  /** How many commits reached their transaction (after the request was checked). */
  get commitsBegun (): number { return this.#stock.commitsBegun }

  /**
   * The old port on this stock: a `Store` over the legacy value and its own
   * version, as an older library reads and writes it. After a `create` or an
   * `activate` it reads the lock (the text as handed over) under a version of
   * its own, and a commit through it replaces whatever is there, the lock
   * included, as an old adapter would.
   */
  oldPort (): Store {
    const stock = this.#stock
    return {
      async read (): Promise<StoreSnapshot> {
        await turn()
        const old = stock.old
        return old === null ? { state: null, version: null } : { state: old.lock ? old.state : structuredClone(old.state), version: old.version }
      },
      async commit (version: string | null, next: OpaqueHolderState): Promise<CommitResult> {
        const copy: unknown = structuredClone(next)
        await turn()
        if (version !== (stock.old?.version ?? null)) return { ok: false, reason: 'conflict' }
        stock.old = { state: copy, version: stock.fresh(), lock: false }
        return { ok: true, version: stock.old.version }
      },
    }
  }

  #open (): void { if (this.#closed) throw new RecordStoreError('failed', 'record store: the connection is closed') }

  async #beginRead (): Promise<Stock> {
    const s = this.#stock
    await s.wait('read')
    this.#open()
    if (s.readFaults > 0) { s.readFaults--; throw new RecordStoreError('failed', 'record store: the read failed') }
    const st = s.state()
    if ('damaged' in st) throw damaged(st.damaged)
    return s
  }

  /** whether a versioned read may go on: the token read in the same transaction as the rows */
  static #versionHolds (s: Stock, version: string | undefined): boolean {
    if (version === undefined) return true
    const st = s.state()
    if ('damaged' in st) throw damaged(st.damaged)
    return st.token === version
  }

  async readHead (): Promise<RecordHead> {
    this.#open()
    const s = await this.#beginRead()
    const st = s.state()
    if ('damaged' in st) throw damaged(st.damaged)
    switch (st.kind) {
      case 'empty': return { kind: 'empty' }
      case 'records': return { kind: 'records', version: st.token as string, head: (s.head as { text: string }).text }
      case 'legacy': return { kind: 'legacy', version: st.token as string, state: structuredClone((s.old as Old).state) }
      case 'moving': return { kind: 'moving', version: st.token as string, state: structuredClone((s.old as Old).state), progress: s.progress as string }
    }
  }

  async get (keys: RecordKey[], version?: string): Promise<RecordGetResult> {
    this.#open()
    const req = recordGetRequest(keys, version)
    const s = await this.#beginRead()
    if (!InMemoryRecordStore.#versionHolds(s, req.version)) return { ok: false, reason: 'conflict' }
    const rows: RecordRow[] = []
    for (const key of req.keys) { const value = s.rows.get(key); if (value !== undefined) rows.push({ key, value }) }
    return { ok: true, rows }
  }

  async scan (range: RecordScanRange, version?: string): Promise<RecordScanResult> {
    this.#open()
    const { range: r, version: v } = recordScanRequest(range, version)
    const s = await this.#beginRead()
    if (!InMemoryRecordStore.#versionHolds(s, v)) return { ok: false, reason: 'conflict' }
    const inRange = (k: RecordKey): boolean => k >= r.from && (r.to === undefined || k < r.to) && (r.after === undefined || k > r.after)
    const rows: RecordRow[] = []
    let bytes = 0, more = false
    for (const key of s.sorted()) {
      if (r.to !== undefined && key >= r.to) break
      if (!inRange(key)) continue
      const value = s.rows.get(key) as string
      const size = recordTextBytes(key) + recordTextBytes(value)
      if (rows.length === r.limit || (rows.length > 0 && bytes + size > RECORD_LIMITS.pageBytes)) { more = true; break }
      rows.push({ key, value })
      bytes += size
    }
    return { ok: true, rows, more }
  }

  async commit (expected: string | null, change: RecordChange): Promise<RecordCommitResult> {
    this.#open()
    const req = recordCommitRequest(expected, change)
    const s = this.#stock
    await s.wait('commit')
    this.#open()
    // from here to the end no pause: one transaction
    s.commitsBegun++
    const st = s.state()
    if ('damaged' in st) throw damaged(st.damaged)
    const fault = s.faults.shift()
    if (fault?.end === 'failed') throw new RecordStoreError('failed', 'record store: the commit failed before writing')
    if (fault?.end === 'unknown' && !fault.written) throw new RecordStoreError('unknown')
    const outcome = InMemoryRecordStore.#transact(s, req, fault)
    if (fault?.end === 'unknown') throw new RecordStoreError('unknown')
    return outcome
  }

  static #transact (s: Stock, req: RecordCommitRequest, fault: RecordFault | undefined): RecordCommitResult {
    const st = s.state()
    if ('damaged' in st) throw damaged(st.damaged)
    if (req.expected !== st.token) return { ok: false, reason: 'conflict' }
    if (!recordKindFits(req.kind, st.kind)) throw new TypeError(`record store: a ${req.kind} does not fit a ${st.kind} stock`)
    for (const r of req.add) if (s.rows.has(r.key)) return { ok: false, reason: 'exists', key: r.key }
    if (req.kind === 'discard' && req.progress === null) {
      const left = s.rows.size - req.del.filter((k) => s.rows.has(k)).length
      if (left > 0) throw new TypeError(`record store: a discard that ends the move leaves no row (${left} would remain)`)
    }
    // the writes, in order, each undone where the transaction aborts
    const before = { head: s.head, old: s.old, progress: s.progress, meta: s.meta }
    const touched = new Map<RecordKey, string | undefined>()
    const writes: Array<() => void> = []
    let version: string
    if (req.kind === 'write' || req.kind === 'create' || req.kind === 'activate') {
      version = s.fresh()
      const head = { text: req.head as string, version }
      writes.push(() => { s.head = head; s.progress = null; s.meta = null })
      if (req.lock !== null) { const lock: Old = { state: req.lock, version: s.fresh(), lock: true }; writes.push(() => { s.old = lock }) }
    } else {
      const meta = s.fresh()
      writes.push(() => { s.progress = req.progress; s.meta = meta })
      version = '' // the legacy token, known once the meta is written
    }
    const row = (key: RecordKey, value: string | undefined) => (): void => { if (!touched.has(key)) touched.set(key, s.rows.get(key)); s.set(key, value) }
    for (const r of req.put) writes.push(row(r.key, r.value))
    for (const r of req.add) writes.push(row(r.key, r.value))
    for (const k of req.del) writes.push(row(k, undefined))
    const stop = fault?.end === 'abort' ? fault.after : fault?.end === 'full' ? 1 : Infinity
    for (let i = 0; i < writes.length && i < stop; i++) writes[i]()
    if (stop !== Infinity) {
      s.head = before.head; s.old = before.old; s.progress = before.progress; s.meta = before.meta
      for (const [k, v] of touched) s.set(k, v)
      throw new RecordStoreError('failed', fault?.end === 'full' ? 'record store: the disk is full' : 'record store: the transaction aborted', { cause: fault })
    }
    if (version === '') version = s.legacyToken()
    return { ok: true, version }
  }
}
