// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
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
//   - prepareWrite (#write): everything before the commit, everything that waits included; the engine then
//                       asks the gate and makes the call itself, with nothing in between (build rule 20:
//                       #write is the one place that commits)
//   - settle (#settle): after a commit threw, whether it landed, from a read the engine makes
//
// `oneValue` is the store port of ports.ts: the whole state as one value under one token. `rows`
// (engine-rows.ts) is the rows test format in a record store, reachable only through testing.ts.
import { jcs } from './core.js';
import { CODEC, decodeState } from './codec.js';
import { emptyState, toOpaque } from './state.js';
import { InfraError } from './results.js';
/**
 * Thrown by a prepared commit whose end is known and is no commit: nothing of it stands, nothing is to be
 * settled, and the engine throws `error` as it is (`store-commit`, `store-damaged`). Only a persistence of this
 * library makes one; a store port's own throw stays an unknown outcome.
 */
export class WriteRefused extends Error {
    error;
    constructor(error) { super(error.message); this.name = 'WriteRefused'; this.error = error; }
}
/** The whole state as one value in a `Store`, under one token. */
class OneValue {
    #store;
    constructor(store) { this.#store = store; }
    async #readRaw() {
        try {
            return await this.#store.read();
        }
        catch (e) {
            throw new InfraError('store-read', undefined, { cause: e });
        }
    }
    async read(known) {
        const snap = await this.#readRaw();
        if (known !== null && snap.version !== null && known === snap.version)
            return { hit: true, version: snap.version };
        return { hit: false, version: snap.version, snapshot: snap };
    }
    async open() {
        const snap = await this.#readRaw();
        if (snap.state !== null) {
            decodeState(snap.state);
            return;
        }
        let cause;
        try {
            if ((await this.#store.commit(null, toOpaque(emptyState(CODEC)))).ok)
                return;
        }
        catch (e) {
            cause = e;
        }
        const again = await this.#readRaw(); // conflict or unknown outcome: someone (maybe we) wrote
        if (again.state === null)
            throw new InfraError('store-commit', 'could not initialise the store', { cause });
        decodeState(again.state);
    }
    prepareWrite(version, next, encoded) {
        const opaque = toOpaque(next);
        return { commit: () => this.#store.commit(version, opaque), proof: { text: encoded.text } };
    }
    async settle(u, read) {
        const { state } = await read();
        // the journal entry at that commitSeq with these very events: another
        // opening's commit of the same act at the same commitSeq is not this one
        return jcs(state) === u.proof.text ||
            (u.actId !== undefined && Object.hasOwn(state.acts, u.actId) && state.acts[u.actId].commitSeq === u.commitSeq &&
                jcs(state.acts[u.actId].events) === jcs(u.events));
    }
}
export const oneValue = (store) => new OneValue(store);
