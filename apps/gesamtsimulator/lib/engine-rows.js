// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// engine-rows — the engine's state in the rows TEST format (rows-format.ts) of a `RecordStore`: the second
// implementation of the persistence seam (engine-persistence.ts). Private: reachable only through the test
// factories of testing.ts (rows-testing.ts), over an `InMemoryRecordStore` they create themselves. A real
// stock is never opened with it: the format cuts the canonical text of the whole state into chunks, so a
// state larger than one commit carries (4 MiB) cannot be written at all.
//
// What it keeps between calls, all of it keyed by the token it belongs to:
//   - the base: token, chunks and head of the stock as this opening last loaded or wrote it; a write diffs
//     against it (rows-write.ts), and a read under its token reads the head only
//   - the writer mark, drawn once per opening (`store.writer`), and the counter of its attempts
//   - the ids of its own attempts whose outcome it knows (ended `ok`, or settled), and, where the factory was
//     told that the predecessor ended, the ids listed when it opened: the only rows it deletes (rows-settle.ts)
//
// Every wait is in `read`, `open`, `prepareWrite` and `settle`; the bound commit starts the adapter's commit
// in its first step and only maps the answer afterwards.
//
// Errors, all InfraError: a read that fails or keeps conflicting is `store-read` (transient, nothing locks); a
// stock that contradicts itself, a head that is no longer this format, an `exists` on a fresh attempt row is
// `store-damaged` (the engine locks); a commit the store confirms as not written is `store-commit`; a request
// over RECORD_LIMITS or over ATTEMPTS_MAX attempts is `store-capacity`, before the store is called.
import { CODEC, decodeState, encodeKeeping } from './codec.js';
import { emptyState } from './state.js';
import { freezeDeep } from './util-freeze.js';
import { InfraError } from './results.js';
import { RecordStoreError, recordCommitRequest } from './record-store.js';
import { ROWS_LOCK, chunkKey, chunksOf, headOf, loadRows, parseHead } from './rows-format.js';
import { attemptFree, attemptId, attemptKey, baseOf, prepareRowsWrite, writerMark } from './rows-write.js';
import { RowsDamaged, attemptUnused, settleRows, settledOwn } from './rows-settle.js';
import { WriteRefused, Whole } from './engine-persistence.js';
const damaged = (why, cause) => new InfraError('store-damaged', `rows: ${why}`, cause === undefined ? undefined : { cause });
const unreadable = (why, cause) => new InfraError('store-read', `rows: ${why}`, cause === undefined ? undefined : { cause });
const isDamage = (e) => e instanceof RowsDamaged || (e instanceof RecordStoreError && e.code === 'damaged');
class Rows {
    #records;
    #entropy;
    #subtle;
    #predecessorEnded;
    #writer = null;
    #counter = 0;
    #base = null;
    /** own attempts whose outcome is known: deleted with their list entry by the next own write */
    #known = new Set();
    /** the ids listed at the opening, taken over (only with predecessorEnded) */
    #orphaned = new Set();
    constructor(records, ctx, options) {
        this.#records = records;
        this.#entropy = ctx.entropy;
        this.#subtle = ctx.subtle;
        this.#predecessorEnded = options.predecessorEnded === true;
    }
    /** loadRows, its throws as `store-read`; `busy` as `store-read` too (transient), `damaged` as `store-damaged` */
    async #load(known) {
        let got;
        try {
            got = await loadRows(this.#records, known, { subtle: this.#subtle });
        }
        catch (e) {
            if (isDamage(e))
                throw damaged('the store says the stock is damaged', e);
            throw unreadable('the stock could not be read', e);
        }
        if (got.kind === 'busy')
            throw unreadable(`busy: the stock changed under each of ${got.attempts} loads`, got);
        if (got.kind === 'damaged')
            throw damaged(got.why, got.cause);
        return got;
    }
    #nextId() {
        return attemptId(this.#writer, this.#counter++);
    }
    async read(known) {
        // the head only, where this opening holds the chunks of the token the engine knows; else everything
        const base = this.#base;
        const got = await this.#load(known !== null && base !== null && base.version === known ? known : null);
        if (got.kind === 'hit')
            return { hit: true, version: got.version };
        if (got.kind !== 'loaded')
            throw damaged(got.kind === 'empty' ? 'the stock is empty after it was opened' : `the stock is no longer of the test format (${got.reason}: ${got.why})`);
        // the base is kept before the engine admits the state: a stock whose state does not decode makes every read
        // throw, and a write needs a read that decoded under the same token, so no write is ever made on such a base
        this.#base = baseOf(got);
        if (known !== null && got.version === known)
            return { hit: true, version: got.version };
        const raw = got.raw;
        return { hit: false, version: got.version, admitted: () => freezeDeep(decodeState(raw)) };
    }
    async open() {
        this.#writer = writerMark(this.#entropy);
        const first = await this.#load(null);
        if (first.kind === 'loaded')
            return this.#take(first);
        if (first.kind === 'refused')
            throw unreadable(`the test format never opens this stock (${first.reason}): ${first.why}`, first);
        if (first.kind !== 'empty')
            throw damaged('a load without a known token answered a hit');
        // empty: one create with the empty state, its first attempt and the lock
        const encoded = encodeKeeping(emptyState(CODEC));
        const state = encoded.decoded();
        const id = this.#nextId();
        const chunks = chunksOf(encoded.text);
        const head = await headOf(encoded.text, state.codec, state.commitSeq, [id], this.#subtle);
        const parsed = parseHead(head);
        if (!parsed.ok)
            throw new TypeError(`rows: the head built would be refused: ${parsed.why}`);
        const change = { kind: 'create', head, lock: ROWS_LOCK, put: chunks.map((value, i) => ({ key: chunkKey(1, i), value })), add: [{ key: attemptKey(id), value: '' }] };
        recordCommitRequest(null, change);
        let cause;
        try {
            const res = await this.#records.commit(null, change);
            if (res.ok) {
                this.#base = Object.freeze({ version: res.version, chunks: Object.freeze(chunks), head: parsed.head });
                this.#known.add(id);
                return;
            }
            cause = res;
        }
        catch (e) {
            cause = e;
        }
        // a conflict, an `exists` or a throw: someone, maybe this call, created it. Read once more and take a stock
        // of this format; whether this create landed or not, its outcome is known from the head
        const again = await this.#load(null);
        if (again.kind !== 'loaded') {
            if (again.kind === 'refused')
                throw unreadable(`the test format never opens this stock (${again.reason}): ${again.why}`, again);
            throw new InfraError('store-commit', 'rows: could not create the stock', { cause });
        }
        this.#known.add(id);
        this.#take(again);
    }
    /** an existing stock of the format: its state must decode; its attempts are carried unless taken over */
    #take(got) {
        decodeState(got.raw);
        this.#base = baseOf(got);
        if (this.#predecessorEnded)
            for (const id of got.head.attempts)
                this.#orphaned.add(id);
    }
    /** the whole next state encoded: this format writes its canonical text in chunks */
    admit(_before, next) { return new Whole(next); }
    async prepareWrite(version, candidate) {
        const { next, encoded } = candidate;
        const base = this.#base;
        if (base === null || version !== base.version)
            throw new Error('rows: a write on a token this opening did not read');
        const records = this.#records;
        const id = this.#nextId();
        const writer = this.#writer;
        const own = settledOwn(base, writer, this.#known);
        const settled = [...own, ...base.head.attempts.filter((a) => this.#orphaned.has(a) && !own.includes(a))];
        // a fresh id the head already lists: another opening wrote under this writer mark. One rule for both
        // places an id can be met (the list here, the store below): the stock is not this opening's to write on
        if (!attemptFree(base, id))
            throw damaged(`the fresh attempt ${id} is listed on the stock already`);
        // the request first (no store call): a request over capacity is refused before the store is asked anything
        const prepared = await prepareRowsWrite({ records, base, encoded, codec: next.codec, commitSeq: next.commitSeq, attempt: id, settled, subtle: this.#subtle });
        if (!prepared.ok) {
            throw new InfraError('store-capacity', prepared.reason === 'capacity'
                ? `rows: a commit of ${prepared.bytes} bytes in ${prepared.rows} rows is over what a record store carries`
                : `rows: the head would list ${prepared.listed} attempts`);
        }
        // then that the fresh id is unused at the base (rows-settle.ts): an `unknown` that wrote nothing must not
        // find old marks of it
        let unused;
        try {
            unused = await attemptUnused(records, base, id);
        }
        catch (e) {
            if (isDamage(e))
                throw damaged('the store says the stock is damaged', e);
            throw unreadable('the fresh attempt could not be checked', e);
        }
        // `stale`: the store moved past the base; the commit on it conflicts, and the engine reads again
        if (unused === 'used')
            throw damaged(`the fresh attempt ${id} is in use on the stock`);
        const call = prepared.call;
        return {
            proof: { kind: 'rows', rows: prepared.proof },
            commit: async () => {
                let res;
                // the adapter's commit begins here, in the first step of this function: nothing before it
                try {
                    res = await call();
                }
                catch (e) {
                    if (e instanceof RecordStoreError && e.code === 'failed')
                        throw new WriteRefused(new InfraError('store-commit', 'rows: the store confirmed that nothing was written', { cause: e }));
                    if (isDamage(e))
                        throw new WriteRefused(damaged('the store says the stock is damaged', e));
                    // unknown: the base may be gone; the attempt is settled before the next operation
                    this.#base = null;
                    throw e;
                }
                if (res.ok) {
                    this.#base = prepared.next(res.version);
                    for (const s of settled) {
                        this.#known.delete(s);
                        this.#orphaned.delete(s);
                    }
                    this.#known.add(id);
                    return { ok: true, version: res.version };
                }
                if (res.reason === 'conflict')
                    return { ok: false, reason: 'conflict' };
                throw new WriteRefused(damaged(`the add of ${res.key} met a row: a fresh attempt never does`));
            },
        };
    }
    async settle(u) {
        if (u.proof.kind !== 'rows')
            throw new Error('rows: an unsettled commit without its attempt');
        const proof = u.proof.rows;
        let end;
        try {
            end = await settleRows(this.#records, proof);
        }
        catch (e) {
            if (isDamage(e))
                throw damaged(`settling the attempt ${proof.attempt}: ${e.message}`, e);
            throw unreadable(`the outcome of the attempt ${proof.attempt} could not be read now; it stays open`, e);
        }
        // known either way: landed, it is listed and goes with the next own write; absent, it is nowhere. The base
        // was dropped when the commit threw, so the next read loads the stock anew
        this.#known.add(proof.attempt);
        return end === 'landed';
    }
}
/** The rows test format over `records` (testing.ts only). */
export const rows = (records, options = {}) => (ctx) => new Rows(records, ctx, options);
