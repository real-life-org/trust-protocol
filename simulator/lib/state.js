// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { channelOf } from './shared-connect.js';
import { TASK_NAMESPACE } from './task-uri.js';
/** The structural state as the opaque one, for the store and the facade. */
export const toOpaque = (s) => s;
/**
 * The acknowledgement of a completed effect, sealed once inside the
 * effect's transaction and re-sent byte-identical on every duplicate
 * (Delivery 4.2, 6.2 stage 4). Acks are outbox-less: no trias. It is
 * unsent until a service takes it (an `accepted` or `delivered` report on
 * its digest), the adapter reports it failed, or its retries end at the
 * horizon (at + horizonMs): `sent` with `sentBy` saying which (Delivery
 * RLTP-DEL-6330). An awaiting-transport report keeps it unsent and records
 * `held`: the adapter has it, resume does not re-offer it, and
 * pendingTransport keeps offering it (RLTP-DEL-6120). Unsent and not held,
 * resume re-offers it on the retry policy like an outbox item (attempt,
 * nextAttemptAt, backoff). Sent or not, it stays retained with its effect
 * until expiresAt, and a redelivery of the document still earns it
 * (duplicate-known, RLTP-DEL-6335).
 */
/** How many lines a holder keeps an answer due for at once, for one document. */
export const ANSWERS_DUE_MAX = 4;
/** An outbox item's trias position (Delivery §6.1): its last step that is
 *  not pre-transport, `submitted` before any. */
export function triasOf(item) {
    for (let i = item.history.length - 1; i >= 0; i--) {
        const s = item.history[i].status;
        if (s !== 'awaiting-transport')
            return s;
    }
    return 'submitted';
}
/**
 * The document types whose outbox item gives up its envelope with the step
 * to `delivered` (receive.ts markDelivered; codec 17): the star and the
 * group star. They are the weight of an outbox, one per contact and change
 * of the view, and nothing asks for the sealed bytes of one again: it is
 * sent to one recipient, by this holder alone, and a view that has to go
 * out once more goes out as a new document. What a late acknowledgement
 * and the star's completion need (digest, type, thread, recipient, history)
 * stays. Every other type keeps its envelope until the item leaves the
 * outbox: a message's sealed original can be asked for after its delivery
 * (a further device of the same person takes it from the state).
 */
export const ENVELOPE_LEAVES = new Set([
    TASK_NAMESPACE + 'star/0.2',
    TASK_NAMESPACE + 'group-star/0.1',
]);
/** Whether an item may stand without its envelope: a delivered document,
 *  late or not, of ENVELOPE_LEAVES. Everything open, and everything
 *  failed, has it. */
export const envelopeMayBeAbsent = (item) => ENVELOPE_LEAVES.has(item.type) && triasOf(item) === 'delivered';
/** The envelope of an item, for whoever hands it out. Every place that
 *  does takes it from here: an item without one is delivered and is never
 *  handed out, so its absence is a programming error, and it throws. */
export function outboxEnvelope(digest, item) {
    if (item.envelope === undefined)
        throw new Error(`outbox: ${digest} has no envelope any more and is never handed out`);
    return item.envelope;
}
/** Whether the item is `accepted` with the feature `held` (Delivery
 *  RLTP-DEL-6140): no horizon ends it, only a valid acknowledgement or a
 *  validated terminal refusal. */
export function heldOf(item) {
    return triasOf(item) === 'accepted' && item.history.some((s) => s.status === 'accepted' && s.held === true);
}
/** Whether an adopted item (OutboxItem.adopted) stands as one can: it was
 *  never handed out here, so its history is one of four, `submitted`,
 *  `submitted, delivered`, `submitted, failed` or `submitted, failed,
 *  delivered` (late), with one attempt and no retry time, and it fails only
 *  by the holder's own give-up (the horizon or its sender lifetime): no
 *  transport reported of it. The one rule for the codec and the invariants. */
export function adoptedStands(item) {
    if (item.attempt !== 1 || item.nextAttemptAt !== undefined)
        return false;
    const h = item.history;
    const first = h[0];
    if (first?.status !== 'submitted' || first.attempt !== 1)
        return false;
    const gaveUp = (s) => s?.status === 'failed' && (s.reason === 'expired-by-adapter-policy' || s.reason === 'task-expired');
    const delivered = (s, late) => s?.status === 'delivered' && s.late === late;
    if (h.length === 1)
        return true;
    if (h.length === 2)
        return delivered(h[1], false) || gaveUp(h[1]);
    return h.length === 3 && gaveUp(h[1]) && delivered(h[2], true);
}
/** A fresh holder's state. */
export function emptyState(codec) {
    return {
        codec,
        commitSeq: '0',
        lastWhen: 0,
        register: { labels: [], pairNonces: {}, carriers: {}, devices: { names: [], revoked: [] }, community: null, lineage: [] },
        addresses: { keys: {}, tombstones: [] },
        contacts: {},
        relationships: {},
        entryOrder: { nextPos: '0', heads: [] },
        openings: { count: 0, led: {} },
        groups: {},
        trustViews: { star: {}, groupStar: {} },
        profile: { body: null, revision: '0' },
        effects: {},
        outbox: {},
        duties: {},
        rotations: {},
        prompts: {},
        acts: {},
        encounter: { challenges: {}, records: {}, introductions: {}, offers: {}, designators: {}, declarations: {} },
        sharedConnect: { enactments: {} },
        logins: { services: {} },
        own: { records: {}, envelopes: {}, acks: {}, legacy: [] },
        joining: { preludes: {}, invites: {}, surfaced: [], declined: [] },
        messages: { blocked: [], rates: {}, ready: [], records: {}, inbox: {} },
        // a holder keeps the recognition register from its first state on: the empty one (pair-register.ts
        // `noRegister`, written out here: this module is below it)
        recognition: { phase: 'active', register: { old: false, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} }, anchors: {} },
    };
}
const CHANNELS = ['scan', 'displayed', 'link', 'sent'];
/** a code read in one place, this side */
export const metByChannel = (channel) => channel === 'scan' || channel === 'displayed';
/** the counterpart's channel from the credential it issued (the one of the four values; null for none, or a value outside them) */
export function theirChannelOf(e) {
    const issue = e.flow.issueTheirs;
    const ch = channelOf(issue?.payload?.vrc);
    return CHANNELS.includes(ch) ? ch : null;
}
/** This side read or showed the code in one place, and the counterpart does not say otherwise. The
 *  own channel is what this holder knows (its camera read a code, or its code was shown and the
 *  person confirmed); the counterpart's statement is a self-report like our own and adds no evidence,
 *  so it is a veto, not a condition: a counterpart that states `link` or `sent` corrects our picture
 *  (the code was passed on), one that states nothing (a profile without the member) leaves it. */
export const metInEnactment = (e) => {
    const theirs = theirChannelOf(e);
    return metByChannel(e.channel) && (theirs === null || metByChannel(theirs));
};
export function sharedConnectIndex(state) {
    const ix = new Map();
    for (const e of Object.values(state.sharedConnect.enactments))
        if (e.contactId !== null)
            ix.set(e.label, e);
    return ix;
}
/** the shared-connect origin of an entry, by the tuples of its relationships (a husk without tuples
 *  says nothing); null when none came from an enactment. A tuple under no enactment (an encounter,
 *  an introduction; a deactivated one too, historical evidence) means the entry met. One derivation
 *  for the contact view and for the trust check (`not-met`). */
export function sharedConnectOriginOf(state, contact, ix = sharedConnectIndex(state)) {
    const own = [];
    let other = false;
    for (const relId of contact.relIds) {
        for (const t of state.relationships[relId]?.tuples ?? []) {
            const e = ix.get(t.ownPairLabel);
            if (e)
                own.push(e);
            else
                other = true;
        }
    }
    if (!own.length)
        return null;
    const oldest = [...own].sort((a, b) => (a.openedAt - b.openedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
    const met = other || own.some(metInEnactment);
    return { enactmentId: oldest.id, channel: oldest.channel, theirChannel: theirChannelOf(oldest), met };
}
/** The most code points a local name keeps. */
export const PETNAME_MAX = 64;
/** A local name as it is kept: NFC, trimmed, 1 to PETNAME_MAX code points; no C0 or C1 control, no bidi
 *  formatting character (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), no line or paragraph
 *  separator; and at least one visible character (a letter, digit, punctuation or symbol), so a name of
 *  zero-width or formatting characters alone cannot stand in front of a visible one. The joiner of an emoji
 *  sequence (U+200D) stays. Null for anything else. The one place the rule is written: the acts and the codec
 *  both ask it. */
export function petnameOf(raw) {
    if (typeof raw !== 'string')
        return null;
    const n = raw.normalize('NFC').trim();
    const len = [...n].length;
    if (len < 1 || len > PETNAME_MAX)
        return null;
    if (/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/u.test(n))
        return null;
    if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(n))
        return null;
    return n;
}
