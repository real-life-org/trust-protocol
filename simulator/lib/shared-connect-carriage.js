// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// shared-connect carriage: what a transport adapter asks before it acts on a frame of one enactment.
//
// The adapter carries frames (it packs, unpacks, sends); the decisions are made here, once, so that every
// adapter (the reference CLIs, the stdio side, an app's wire) decides the same way:
//
//  - Who sent it: a sender named by its did:peer:2, or by a did:peer:4 in its long form or, after its
//    introduction, its short form. A short form is read against the long forms this enactment has seen in a
//    frame that opened under them, never against one a sender only named (otherwise anyone could fill the
//    store). The responder knows its counterpart from the link and takes frames from it alone.
//  - Whether it is taken: a first contact (a sender with no relationship yet) only while the link is live,
//    its `_exp` plus CLOCK_TOLERANCE_S; a sender with a relationship at any time. A relationship forms with a
//    relationship-forming invite (XRFI) or a document taken while the link lives; the responder's counterpart
//    has one from the start.
//  - When: one clock, read in the step that decides.
//
// The order the adapter keeps: `sender(vid)` before it opens the frame (it needs the sender's keys), then the
// frame opens under `peer.ed`, then `opened(peer, kind)` decides and records in one step. A frame that does
// not open is never passed to `opened`, so nothing is recorded for it.
import { CLOCK_TOLERANCE_S, canonicalVid, parsePeer, peer4Short, sameVid } from './shared-connect.js';
/** At most this many senders (canonical identities, by a long form or a relationship or both) are held for one
 *  enactment; a frame that would add one more is refused `full`. */
export const CARRIAGE_HELD_MAX = 64;
export class CarriageGate {
    #exp;
    #counterpart;
    #now;
    /** long forms of did:peer:4 senders whose frames opened here (and the counterpart's from the link) */
    #known = new Set();
    /** senders in a relationship, canonical form */
    #related = new Set();
    /** every sender held, by a long form or a relationship or both, canonical form: the one cap counts these */
    #held = new Set();
    /** peers this gate gave out from `sender`: `opened` takes no other */
    #given = new WeakSet();
    constructor(input) {
        const exp = input?.exp;
        if (typeof exp !== 'number' || !Number.isFinite(exp))
            throw new TypeError('CarriageGate: exp must be a finite number of seconds');
        const counterpart = input.counterpart;
        if (counterpart !== undefined && typeof counterpart !== 'string')
            throw new TypeError('CarriageGate: counterpart must be a string');
        const now = input.now ?? Date.now;
        if (typeof now !== 'function')
            throw new TypeError('CarriageGate: now must be a function');
        this.#exp = exp;
        this.#now = now;
        this.#counterpart = counterpart ?? null;
        if (counterpart !== undefined) {
            if (peer4Short(counterpart) !== null && peer4Short(counterpart) !== counterpart)
                this.#known.add(counterpart);
            this.#related.add(canonicalVid(counterpart));
            this.#held.add(canonicalVid(counterpart));
        }
    }
    /** The enactment's clock, for every other check the adapter makes (the flow machine's `nowMs`). */
    now() { return this.#now(); }
    /** Whether the link is live now: before `_exp` plus the clock tolerance. */
    live() { return this.#now() / 1000 < this.#exp + CLOCK_TOLERANCE_S; }
    /** Read the sender a frame names, before the frame is opened. Never throws. */
    async sender(vid) {
        let peer = null;
        try {
            peer = await parsePeer(vid, this.#known);
        }
        catch {
            peer = null;
        }
        if (!peer)
            return { ok: false, reason: 'not-a-peer-did' };
        if (this.#counterpart !== null && !sameVid(peer.did, this.#counterpart))
            return { ok: false, reason: 'not-the-counterpart' };
        this.#given.add(peer);
        return { ok: true, peer };
    }
    /** A frame from `peer` opened under its key: take it or not, and record, in one step at one reading of the
     *  clock. Call it only for a frame that opened, with the peer `sender` gave for it. Never throws. */
    opened(peer, kind) {
        if (!peer || typeof peer !== 'object' || !this.#given.has(peer))
            return { ok: false, reason: 'not-read' };
        if (kind !== 'invite' && kind !== 'control' && kind !== 'direct')
            return { ok: false, reason: 'not-read' };
        const id = canonicalVid(peer.did);
        const related = this.#related.has(id);
        if (!related && !this.live())
            return { ok: false, reason: 'after-expiry' };
        const long = peer4Short(peer.did) !== null && peer4Short(peer.did) !== peer.did;
        const forms = kind !== 'control' && !related;
        const learns = long && !this.#known.has(peer.did);
        // one cap over every sender held, whichever store it enters: a sender already held may be learned or related
        if ((forms || learns) && !this.#held.has(id) && this.#held.size >= CARRIAGE_HELD_MAX)
            return { ok: false, reason: 'full' };
        if (learns)
            this.#known.add(peer.did);
        if (forms)
            this.#related.add(id);
        if (forms || learns)
            this.#held.add(id);
        return { ok: true, answer: kind === 'invite' };
    }
}
