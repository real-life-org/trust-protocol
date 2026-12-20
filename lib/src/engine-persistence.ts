// engine-persistence — how the engine's state is read, opened, committed and settled (private to the engine).
//
// The engine decides everything: the queue, the acts, the check, the gate, the cache of the decoded state, the
// announcements. This seam only carries the state between the engine and its port, so that a second way of
// keeping it can sit beside the one store value without touching what the engine decides. Nothing here is
// exported from the package.
//
// The engine talks to the seam in four places:
//   - read   (#read):   the stored token and, unless it is the one the engine decoded last, the snapshot itself;
//                       the decode, the cache and "the store holds no state" stay in the engine
//   - open   (load):    initialise an empty stock or check an existing one, once, before the first operation
//   - prepareWrite (#write): everything before the commit; the engine then asks the gate and makes the call
//                       itself, with nothing in between (build rule 20: #write is the one place that commits)
//   - settle (#settle): after a commit threw, whether it landed, from a read the engine makes
//
// `oneValue` is the store port of ports.ts: the whole state as one value under one token.
import { jcs } from './core.js'
import { CODEC, decodeState } from './codec.js'
import type { Encoded } from './codec.js'
import { emptyState, toOpaque } from './state.js'
import type { Dec, HolderState } from './state.js'
import type { CommitResult, Store, StoreSnapshot } from './ports.js'
import type { HolderEvent } from './events.js'
import { InfraError } from './results.js'

/** What a read found. Under the token named as known only that token: the snapshot's state is not looked at
 *  (a store may form it on access, ports.ts). Otherwise the snapshot as the port returned it, not copied, so
 *  that its state is read where the engine reads it and nowhere else. */
export type Stored =
  | { readonly hit: true, readonly version: string }
  | { readonly hit: false, readonly version: string | null, readonly snapshot: StoreSnapshot }

/** What tells a commit of unknown outcome apart, kept from before the commit was called. */
export interface WriteProof { readonly text: string }

/** A commit whose outcome is unknown: what settling needs to tell whether it landed. */
export interface Unsettled { readonly proof: WriteProof, readonly actId?: string, readonly commitSeq: Dec, readonly events: HolderEvent[] }

/** A commit made ready: the call itself, bound, and what is kept as unsettled when it throws. */
export interface PreparedWrite {
  readonly commit: () => Promise<CommitResult>
  readonly proof: WriteProof
}

export interface Persistence {
  /** The stored token, and the snapshot unless the token is `known` (null: nothing is known). A failing read
   *  is InfraError('store-read'). */
  read (known: string | null): Promise<Stored>
  /** Initialise an empty stock with the empty state, or check that the stored one decodes. */
  open (): Promise<void>
  /** Everything a commit needs before it is called. Synchronous: nothing waits between the engine's last
   *  check and the commit. The engine makes the call. */
  prepareWrite (version: string | null, next: HolderState, encoded: Encoded): PreparedWrite
  /** After a commit threw: did it land? Decided from `read`, the engine's own read, so that no
   *  implementation takes a state it holds as proof. A failing read throws, and the commit stays unsettled. */
  settle (unsettled: Unsettled, read: () => Promise<{ state: Readonly<HolderState>, version: string | null }>): Promise<boolean>
}

/** The whole state as one value in a `Store`, under one token. */
class OneValue implements Persistence {
  readonly #store: Store

  constructor (store: Store) { this.#store = store }

  async #readRaw (): Promise<StoreSnapshot> {
    try { return await this.#store.read() } catch (e) { throw new InfraError('store-read', undefined, { cause: e }) }
  }

  async read (known: string | null): Promise<Stored> {
    const snap = await this.#readRaw()
    if (known !== null && snap.version !== null && known === snap.version) return { hit: true, version: snap.version }
    return { hit: false, version: snap.version, snapshot: snap }
  }

  async open (): Promise<void> {
    const snap = await this.#readRaw()
    if (snap.state !== null) { decodeState(snap.state); return }
    let cause: unknown
    try { if ((await this.#store.commit(null, toOpaque(emptyState(CODEC)))).ok) return } catch (e) { cause = e }
    const again = await this.#readRaw()   // conflict or unknown outcome: someone (maybe we) wrote
    if (again.state === null) throw new InfraError('store-commit', 'could not initialise the store', { cause })
    decodeState(again.state)
  }

  prepareWrite (version: string | null, next: HolderState, encoded: Encoded): PreparedWrite {
    const opaque = toOpaque(next)
    return { commit: () => this.#store.commit(version, opaque), proof: { text: encoded.text } }
  }

  async settle (u: Unsettled, read: () => Promise<{ state: Readonly<HolderState>, version: string | null }>): Promise<boolean> {
    const { state } = await read()
    // the journal entry at that commitSeq with these very events: another
    // opening's commit of the same act at the same commitSeq is not this one
    return jcs(state) === u.proof.text ||
      (u.actId !== undefined && Object.hasOwn(state.acts, u.actId) && state.acts[u.actId].commitSeq === u.commitSeq &&
        jcs(state.acts[u.actId].events) === jcs(u.events))
  }
}

export const oneValue = (store: Store): Persistence => new OneValue(store)
