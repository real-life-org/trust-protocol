// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { envelopeHash, judge } from './record.js';
/** The root of a holder's own log, read from its state: the personal
 *  community and its founding member; null where there is none. */
export function ownRootOf(state) {
    const c = state.register.community;
    if (c === null || !Object.hasOwn(state.groups, c.genesis))
        return null;
    const founder = state.groups[c.genesis].memberAnchor;
    return typeof founder === 'string' ? { group: c.genesis, founder } : null;
}
/** Judges the records and has the holder adopt every sent record with an
 *  effect whose envelope is among `envelopes` (looked up by its hash, never
 *  by position or by what it says of itself). Returns the judgement and
 *  what became of each such record. */
export async function adoptJudged(holder, root, records, envelopes, when, subtle = globalThis.crypto.subtle) {
    const judged = await judge(root, records, subtle);
    const byHash = new Map();
    for (const e of envelopes) {
        try {
            byHash.set(await envelopeHash(e, subtle), { rkid: e.rkid, epk: e.epk, nonce: e.nonce, ciphertext: e.ciphertext });
        }
        catch { /* not an envelope: it is under no hash */ }
    }
    const outcomes = [];
    for (const s of judged.sent) {
        const envelope = byHash.get(s.body.envelope);
        if (envelope === undefined) {
            outcomes.push({ id: s.id, outcome: 'envelope-missing' });
            continue;
        }
        if (envelope.rkid !== s.body.keyAgreement) {
            outcomes.push({ id: s.id, outcome: 'envelope-mismatch' });
            continue;
        }
        const r = await holder.adoptSentMessage({ contactId: s.body.contactId, digest: s.body.digest, threadId: s.body.threadId, rkid: s.body.rkid, envelope, expiresAt: s.body.expiresAt }, { when });
        outcomes.push(r.ok ? { id: s.id, outcome: 'adopted' } : { id: s.id, outcome: 'refused', code: r.code });
    }
    return { judged, outcomes };
}
