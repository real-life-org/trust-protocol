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
//   - open   (load):    initialise an empty stock or check an existing one, once, before the first operation;
//                       what it admitted, under the token it read it at, the engine keeps as its cache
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
import { CODEC, admitFrozenCanonical, decodeState, encodeKeeping } from './codec.js';
import { CutError } from './rows-cut.js';
import { diff } from './rows-diff.js';
import { freezeDeep } from './util-freeze.js';
import { emptyState, toOpaque } from './state.js';
import { InfraError } from './results.js';
/**
 * The candidate of both formats today: the whole next state encoded (`encodeKeeping`), validated at once. Its
 * snapshot is the tree parsed from the canonical text, so it is the state `decodeState` returns for that text,
 * with nothing of `next` in it. Not `freezeDeep(next)`: freezeDeep skips an object that is already frozen
 * together with everything below it (an act may hand over a shallowly frozen part), and the act's objects can
 * hold their keys in another order and be shared with what the act returns. The refusal of earlier Type URIs
 * runs in `encodeKeeping`, so in `admit`, before the commit: such a state is never written.
 */
export class Whole {
    next;
    encoded;
    /** validates; an invalid next state is a programming error and throws here */
    constructor(next) { this.next = next; this.encoded = encodeKeeping(next); }
    snapshot() { return freezeDeep(this.encoded.decoded()); }
}
/**
 * The next state of an attempt taken over by what differs from `before` (an admitted snapshot): the state is canonical,
 * deep-frozen, detached from `next` and validated, the state `Whole` would give, at the cost of what changed. The
 * admission of the logical rows format (engine-logical.ts), and in every format that of the states between the reports
 * of one batch (engine.ts, #runReports), which no store sees.
 */
export function steppedTo(before, next) {
    let d;
    try {
        d = diff(before, next);
    }
    catch (e) {
        // the codec's refusal of the same state, where it has one: its error and path
        if (e instanceof CutError)
            encodeKeeping(next);
        throw e;
    }
    // the diff's state shares every unchanged subtree with `before`, which an earlier admission admitted: only what
    // changed is validated again (codec.ts `admitFrozenCanonical`, the same verdict as `admitCanonical`)
    admitFrozenCanonical(d.state);
    return d;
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
/**
 * Thrown by `prepareWrite` for a commit larger than the store carries, before the store was asked anything: nothing
 * of it stands. A class of its own because a smaller commit may pass: the one refusal a resume and a tick answer by
 * doing less (engine.ts, #within). To a caller it is the InfraError it extends.
 */
export class OverCapacity extends InfraError {
    constructor(message) { super('store-capacity', message); }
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
    /** The stored state as it was read, decoded once: the engine's first read under the same token decodes
     *  nothing. An opening that created the stock hands over nothing (`Opened`). */
    async open() {
        const snap = await this.#readRaw();
        const stored = snap.state; // looked at once: a store may form it on access (ports.ts)
        if (stored !== null)
            return OneValue.#opened(snap.version, stored);
        let cause;
        try {
            if ((await this.#store.commit(null, toOpaque(emptyState(CODEC)))).ok)
                return null;
        }
        catch (e) {
            cause = e;
        }
        const again = await this.#readRaw(); // conflict or unknown outcome: someone (maybe we) wrote
        const state = again.state;
        if (state === null)
            throw new InfraError('store-commit', 'could not initialise the store', { cause });
        return OneValue.#opened(again.version, state);
    }
    /** `stored` decoded and frozen under the token it was read at; a store that names no token for a state it
     *  holds has nothing a later read could be compared with, so nothing is handed over (the decode is the check). */
    static #opened(version, stored) {
        const state = freezeDeep(decodeState(stored));
        return version === null ? null : { version, state };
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
