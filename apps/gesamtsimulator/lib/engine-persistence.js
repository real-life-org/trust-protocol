// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// engine-persistence — how the engine's state is read, opened, committed and settled (private to the engine).
//
// The engine decides everything: the queue, the acts, the check, the gate, the cache of the decoded state, the
// announcements. This seam only carries the state between the engine and its port, so that a second way of
// keeping it can sit beside the one store value without touching what the engine decides. Nothing here is
// exported from the package.
//
// The engine talks to the seam in five places:
//   - read   (#read):   the stored token and, unless it is the one the engine holds the snapshot of, the stored
//                       state admitted (decoded, validated, deep-frozen); the cache stays in the engine
//   - open   (load):    initialise an empty stock or check an existing one, once, before the first operation
//   - admit  (#run):    the next state of an attempt validated and made into the candidate snapshot, where the
//                       engine encoded it before: before the wake computation and the `check` hook
//   - prepareWrite (#write): everything before the commit, everything that waits included; the engine then
//                       asks the gate and makes the call itself, with nothing in between (build rule 20:
//                       #write is the one place that commits)
//   - settle (#settle): after a commit threw, whether it landed, from a read the engine makes
//
// `oneValue` is the store port of ports.ts: the whole state as one value under one token. `rows`
// (engine-rows.ts) is the rows test format in a record store, reachable only through testing.ts.
import { jcs } from './core.js';
import { CODEC, decodeState, encodeKeeping } from './codec.js';
import { freezeDeep } from './util-freeze.js';
import { emptyState, toOpaque } from './state.js';
import { InfraError } from './results.js';
/**
 * The candidate of both formats today: the whole next state encoded (`encodeKeeping`), validated at once. Its
 * snapshot is the tree parsed from the canonical text, so it is the state `decodeState` returns for that text,
 * with nothing of `next` in it. Not `freezeDeep(next)`: freezeDeep skips an object that is already frozen
 * together with everything below it (an act may hand over a shallowly frozen part), and the act's objects can
 * hold their keys in another order and be shared with what the act returns. The refusal of earlier Type URIs
 * runs in `decoded()`, so only when the snapshot is taken, after the commit (as before this seam took it).
 */
export class Whole {
    next;
    encoded;
    /** validates; an invalid next state is a programming error and throws here */
    constructor(next) { this.next = next; this.encoded = encodeKeeping(next); }
    snapshot() { return freezeDeep(this.encoded.decoded()); }
}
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
        // the snapshot as the port returned it, not copied: its state is read here, twice (a store may form it on
        // access, ports.ts), when the engine admits it and not before
        return {
            hit: false,
            version: snap.version,
            admitted: () => {
                if (snap.state === null)
                    throw new Error('engine: the store holds no state');
                return freezeDeep(decodeState(snap.state));
            },
        };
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
    admit(_before, next) { return new Whole(next); }
    prepareWrite(version, candidate) {
        const opaque = toOpaque(candidate.next);
        return { commit: () => this.#store.commit(version, opaque), proof: { kind: 'text', text: candidate.encoded.text } };
    }
    async settle(u, read) {
        const proof = u.proof;
        if (proof.kind !== 'text')
            throw new Error('oneValue: an unsettled commit without its text');
        const { state } = await read();
        // the journal entry at that commitSeq with these very events: another
        // opening's commit of the same act at the same commitSeq is not this one
        return jcs(state) === proof.text ||
            (u.actId !== undefined && Object.hasOwn(state.acts, u.actId) && state.acts[u.actId].commitSeq === u.commitSeq &&
                jcs(state.acts[u.actId].events) === jcs(u.events));
    }
}
export const oneValue = (store) => new OneValue(store);
