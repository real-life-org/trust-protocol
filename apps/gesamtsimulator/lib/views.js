// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// views — what an app reads: pure projections of the holder's state
// (lib Stage 2, note §4.5).
//
// `state → View`, synchronous, without the engine: every function here
// reads one state and returns fresh, deep-frozen objects that share no
// reference with it, so a UI can keep them and the state stays untouched.
// Each view carries the commitSeq of the state it was read from; views of
// one snapshot belong together. The holder hands them out over its
// snapshot (holder-api.ts); after a `subscribe` announcement the app
// re-reads them. Views never write: whatever ages state (expiry, the
// encounter's aging latch) is an act, never a read.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
//
// Choices this file makes where the note leaves them open:
//   - contacts are listed in entry-commit order (2120); entries without a
//     position (2060) follow, by id. A contact is found by its entry id or
//     by any of its aliases (2140)
//   - provenance and via come from the contact's oldest relationship (by
//     its provenance time, then id): how the person came, not how often
//   - tuples belong to the entry their entryId names (2145): an entry's
//     tuples are those whose entryId is its id or one of its aliases, over
//     its own relationships and any relationship that stands behind two
//     entries. Its heads are the active-head tuples among them of live
//     relationships (not chained into another), not deactivated; under
//     2146 the appended tuple's entry takes the chain's active head
//   - verification is the edge of Encounter 4.2 over all of the entry's
//     tuples, deactivated and older ones included (historical evidence;
//     one edge per relationship, carried along its chain): `outgoing` an
//     own step credential was issued, `incoming` the counterparty's was
//     accepted (5.6), `mutual` both, `met` neither — read from the
//     enactment records of those tuples (encounter/ceremony.ts). An entry
//     with no record at all (built without a ceremony: introduced, or a
//     test state) reads the anchor mappings instead: `outgoing` one was
//     issued (mappingOut), `incoming` one was verified (mappingIn)
//   - displayName: the profile's name (6425), else the self-declared name
//     on the counterparty card of the entry's newest record (Encounter
//     6120: the app binds its own local name to the anchor)
//   - trust.given is the anchor mapping class on (the Trust act, 2770);
//     trust.received a verified anchor mapping from the contact, whose
//     class has no default recipient (2760); trust.paused the pause of 5.4,
//     star and blinded group star both `off` (2780); trust.pending: given,
//     but not yet out on every head (no mapping issued on it, or its
//     relationship lags (6595)), or a re-issue or class-on duty for the
//     anchor mapping is open at a version this library handles (a duty of
//     an unhandled version is opaque, note §2.1). Delivery of the documents is not part of
//     it; deliveryStatus answers that
//   - classes give the setting and whether the class is on toward the
//     contact (2760, 2840); the sealed group star also per group (2830):
//     every group of the holder and every group the contact holds a
//     per-group setting for, by id, with the setting (`default` where none
//     is held) and whether it is on for (group, contact) — the per-group
//     setting first, else the class (trust/group-star.ts sealedOn)
//   - sharedGroups: the union of the groups the last accepted group star
//     on each of the entry's heads hit (5520, trust/group-star.ts), lagging
//     heads included (the group star travels on them, 6595); undefined
//     where no head ever accepted one
//   - sharedContacts: the union of the holder's other contacts (entry ids)
//     one of whose held anchors the last accepted star on each of the
//     entry's heads blinds (6160, trust/star.ts matches), re-matched as the
//     holder comes to hold new anchors (6390); the contact's claim (5.2, no
//     veracity). Undefined where no head holds an accepted star: none was
//     accepted, or the one that was has been let go as over the bound of
//     what a counterpart may make the holder store (trust/star.ts); an
//     app cannot tell the two apart. A star that stands and hits nothing
//     is an empty list, never undefined
//   - a contact's profile (6425): among the verified profile@1 bodies
//     (6b.2) on its heads whose relationship does not lag (6461, 6595),
//     the highest revision, among equal ones the one verified last
//     (highest verifiedSeq); displayName is that profile's name
//   - deliveryStatus(x) lists the outbox items whose digest or threadId is
//     x, by first submission, then digest; an unknown x lists none
//   - relationships: the entry's own (relIds), in that order; chainedFrom
//     the husks chained into each (chainedInto), those taken into them
//     before included, by id; carrierNonce the
//     canonical register entry under the relationship's id;
//     counterpartDeliveryHints the deliveryHints of the counterparty card
//     on the record of the relationship's first tuple, whose relId is the
//     relationship's id (the enactment that opened it): a re-encounter's
//     record names the husk it opened, so its card never replaces the
//     first contact's hints; for a relationship a shared-connect enactment
//     opened (no record), the deliveryHints of the counterparty's card in
//     its issue step, held in the enactment. A chained relationship (a husk) is no
//     RelationshipView of its own, only an id in chainedFrom: it shows no
//     carrierNonce, because no adapter instance runs for it (profile
//     RLTP-VTI-1230); the carrier nonce a husk was opened with is a
//     binding of the relationship it went into (bindings), as long as the
//     key of a tuple opened under it is held: what was deposited there is
//     still fetched
//   - a contact without a relationship breaks an invariant and throws
import { freezeDeep } from './util-freeze.js';
import { heldOf, triasOf, sharedConnectOriginOf, sharedConnectIndex } from './state.js';
import { CLASSES, activeTuple, chainIndex, classOn, findContact, husksOf, joinedMark, lags, trusted as isTrusted, tupleByLabel, tupleIndex } from './trust/state.js';
import { sealedOn } from './trust/group-star.js';
import { classOfDuty } from './trust/duties.js';
import { messageChannel, readySet } from './message/holder.js';
import { canonicalCarrierNonce } from './identity-state.js';
import { cardOfIssue } from './shared-connect.js';
// ── helpers ────────────────────────────────────────────────────────────
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDec = (a, b) => { const x = BigInt(a), y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; };
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
/** The string fields of a profile body that a view shows. */
const profileFields = (body) => {
    const out = {};
    if (!isObj(body))
        return out;
    for (const k of ['name', 'image', 'text'])
        if (typeof body[k] === 'string')
            out[k] = body[k];
    return out;
};
const recordIndex = (state) => {
    const ix = new Map();
    for (const r of Object.values(state.encounter.records))
        ix.set(r.label, r);
    return ix;
};
const entryIndex = (state) => {
    const ix = new Map();
    for (const r of Object.values(state.relationships)) {
        for (const t of r.tuples) {
            let s = ix.get(t.entryId);
            if (!s)
                ix.set(t.entryId, (s = new Set()));
            s.add(r.id);
        }
    }
    return ix;
};
const contactReads = (state) => {
    const owed = new Set();
    for (const d of Object.values(state.duties))
        if (classOfDuty(d) === 'anchorMapping')
            owed.add(d.contactId);
    return { ix: entryIndex(state), rix: recordIndex(state), scix: sharedConnectIndex(state), chains: chainIndex(state), owed, ready: readySet(state) };
};
/** The contact's own relationships, then those holding a tuple of its entry. */
const relationshipsOf = (state, c, ids, ix) => {
    const own = c.relIds.filter((id) => Object.hasOwn(state.relationships, id)).map((id) => state.relationships[id]);
    if (!own.length)
        throw new Error(`views: contact ${c.id} has no relationship`);
    const seen = new Set(own.map((r) => r.id));
    const all = [...own];
    for (const id of ids) {
        for (const rid of ix.get(id) ?? []) {
            if (!seen.has(rid)) {
                seen.add(rid);
                all.push(state.relationships[rid]);
            }
        }
    }
    return { own, all };
};
/** The counterparty card's delivery hints on the record that opened
 *  relationship `r`: the record of its first tuple's label (a chaining
 *  appends, so the first tuple stays the one the relationship opened with),
 *  found in the per-read label index. */
const firstHints = (r, rix, scix) => {
    const first = r.tuples[0];
    const opened = first ? openedBy(first, rix, scix) : undefined;
    return opened && opened.domain === r.id ? opened.hints : undefined;
};
/** The enactment that opened tuple `q`, as far as the state records it: the id of the relationship it opened
 *  (the domain its carrier nonce is held under) and the delivery hints of the counterparty's card. From the
 *  enactment record of the tuple's label, or, for a tuple a shared-connect enactment opened (no record), from
 *  that enactment: the counterparty's card is the one in its issue step, held in the flow snapshot
 *  (shared-connect-holder.ts). Undefined where neither is held: nothing is derived from the label alone. */
const openedBy = (q, rix, scix) => {
    const rec = rix.get(q.ownPairLabel);
    const sce = rec ? undefined : scix.get(q.ownPairLabel);
    if (!rec && !sce)
        return undefined;
    const card = rec ? rec.card : cardOfIssue(sce.flow.issueTheirs);
    const h = card?.deliveryHints;
    return { domain: rec ? rec.relId : 'r-' + sce.label.slice('pair/'.length), hints: Array.isArray(h) && h.length ? h.filter((x) => typeof x === 'string') : undefined };
};
/** The carrier bindings of relationship `r` (CarrierBindingView): its own where it holds a nonce, and one per
 *  tuple that was opened under another domain with a nonce and whose key is held. The binding that sends
 *  first, the others by domain. */
const bindingsOf = (state, r, rix, scix) => {
    const by = new Map();
    const own = canonicalCarrierNonce(state.register, r.id);
    if (own) {
        const hints = firstHints(r, rix, scix);
        by.set(r.id, { domain: r.id, carrierNonce: { nonce: own.nonce, generation: own.generation }, rkids: [], ...(hints ? { counterpartDeliveryHints: hints } : {}), sends: true });
    }
    for (const q of r.tuples) {
        const key = Object.hasOwn(state.addresses.keys, q.rkid) ? state.addresses.keys[q.rkid] : undefined;
        if (!key || key.retiredAt !== undefined)
            continue;
        const opened = openedBy(q, rix, scix);
        if (!opened)
            continue;
        let b = by.get(opened.domain);
        if (!b) {
            // (the entries of another domain are read here only: where they cannot be ranked, a nonce that is no
            // base64url beside another of its generation, there is no binding, and the rest of the view stands)
            let n;
            try {
                n = canonicalCarrierNonce(state.register, opened.domain);
            }
            catch {
                continue;
            }
            if (!n)
                continue;
            b = { domain: opened.domain, carrierNonce: { nonce: n.nonce, generation: n.generation }, rkids: [], ...(opened.hints ? { counterpartDeliveryHints: opened.hints } : {}), sends: false };
            by.set(opened.domain, b);
        }
        b.rkids.push(q.rkid);
    }
    for (const b of by.values())
        b.rkids.sort(cmp);
    return [...by.values()].sort((a, b) => (a.sends === b.sends ? cmp(a.domain, b.domain) : a.sends ? -1 : 1));
};
const relationshipView = (state, r, rix, scix, chains) => {
    const n = canonicalCarrierNonce(state.register, r.id);
    const hints = firstHints(r, rix, scix);
    return {
        id: r.id, tuples: r.tuples.length,
        chainedFrom: husksOf(state, r.id, chains).sort(cmp),
        ...(n ? { carrierNonce: { nonce: n.nonce, generation: n.generation } } : {}),
        ...(hints ? { counterpartDeliveryHints: hints } : {}),
        bindings: bindingsOf(state, r, rix, scix),
    };
};
const project = (state, c, reads) => {
    const { ix, rix, scix } = reads;
    const ids = new Set([c.id, ...c.aliases]);
    const { own, all: rels } = relationshipsOf(state, c, ids, ix);
    const mine = (t) => ids.has(t.entryId);
    const tuples = rels.flatMap((r) => r.tuples.filter(mine));
    const origin = [...own].sort((a, b) => (a.provenance.at - b.provenance.at) || cmp(a.id, b.id))[0];
    const records = tuples.map((t) => rix.get(t.ownPairLabel)).filter((r) => r !== undefined);
    const out = records.length ? records.some((r) => r.out !== null) : tuples.some((t) => t.mappingOut.body !== null);
    const inn = records.length ? records.some((r) => r.in !== null) : tuples.some((t) => t.mappingIn.body !== null);
    const newest = [...records].sort((a, b) => b.at - a.at)[0];
    const introduced = own.map((r) => r.memory.introducedName).find((n) => typeof n === 'string');
    const cardName = typeof newest?.card?.name === 'string' ? newest.card.name : introduced;
    const trusted = isTrusted(c);
    const classes = {};
    for (const cls of CLASSES)
        classes[cls] = { setting: c.settings[cls], on: classOn(cls, c.settings[cls], trusted) };
    const groups = {};
    for (const g of [...new Set([...Object.keys(state.groups), ...Object.keys(c.groupSettings)])].sort(cmp)) {
        groups[g] = { setting: Object.hasOwn(c.groupSettings, g) ? c.groupSettings[g] : 'default', on: sealedOn(c, g) };
    }
    const heads = [];
    for (const r of rels) {
        if (r.chainedInto !== null)
            continue;
        const t = activeTuple(r);
        if (t && !t.deactivated && mine(t))
            heads.push({ r, t, lagging: lags(r, rels) });
    }
    // a class-on or re-issue of the anchor mapping, at a version this library
    // handles (classOfDuty: an unhandled version is opaque and owes nothing here)
    const owed = reads.owed.has(c.id);
    const pending = trusted && (owed || heads.some((h) => h.t.mappingOut.body === null || h.lagging));
    let best;
    for (const { t, lagging } of heads) {
        if (lagging || t.profileIn.body === null)
            continue;
        if (!best || cmpDec(t.profileIn.rev, best.profileIn.rev) > 0 ||
            (cmpDec(t.profileIn.rev, best.profileIn.rev) === 0 && cmpDec(t.profileIn.verifiedSeq, best.profileIn.verifiedSeq) > 0))
            best = t;
    }
    const profile = best ? { revision: best.profileIn.rev, ...profileFields(best.profileIn.body) } : undefined;
    const received = heads.map((h) => h.t.groupStarIn.accepted).filter((a) => a !== null);
    const sharedGroups = received.length ? [...new Set(received.flatMap((a) => a.groups))].sort(cmp) : undefined;
    const stars = heads.map((h) => h.t.starIn.accepted).filter((a) => a !== null);
    const sharedContacts = stars.length ? [...new Set(stars.flatMap((a) => a.matches))].sort(cmp) : undefined;
    const scOrigin = sharedConnectOriginOf(state, c, scix);
    return {
        commitSeq: state.commitSeq,
        id: c.id,
        aliases: [...c.aliases],
        joined: joinedMark(state, c),
        relationships: own.map((r) => relationshipView(state, r, rix, scix, reads.chains)),
        ...((c.petname ?? profile?.name ?? cardName) !== undefined ? { displayName: (c.petname ?? profile?.name ?? cardName) } : {}),
        ...(c.petname !== undefined ? { petname: c.petname } : {}),
        ...(profile?.name !== undefined ? { profileName: profile.name } : {}),
        ...(cardName !== undefined ? { statedName: cardName } : {}),
        provenance: origin.provenance.kind,
        ...(origin.provenance.kind === 'introduced' && origin.provenance.via !== undefined ? { via: origin.provenance.via } : {}),
        ...(scOrigin ? { sharedConnect: scOrigin } : {}),
        verification: out && inn ? 'mutual' : out ? 'outgoing' : inn ? 'incoming' : 'met',
        trust: {
            given: trusted,
            received: tuples.some((t) => t.mappingIn.body !== null),
            paused: c.settings.star === 'off' && c.settings.groupStar === 'off',
            pending,
        },
        classes: { ...classes, sealedGroupStar: { ...classes.sealedGroupStar, groups } },
        ...(sharedGroups ? { sharedGroups } : {}),
        ...(sharedContacts ? { sharedContacts } : {}),
        ...(profile ? { profile } : {}),
        blocked: own.some((r) => state.messages.blocked.includes(r.id)),
        canMessage: !('ok' in messageChannel(state, c.id, reads.ready)),
    };
};
const itemView = (digest, it) => {
    const status = triasOf(it);
    const last = it.history[it.history.length - 1];
    let decisive;
    for (let i = it.history.length - 1; i >= 0 && !decisive; i--)
        if (it.history[i].status !== 'awaiting-transport')
            decisive = it.history[i];
    const v = {
        digest, type: it.type, threadId: it.threadId, contactId: it.recipient.contactId, status,
        attempt: it.attempt, submittedAt: it.history[0]?.at ?? 0, updatedAt: last?.at ?? 0,
    };
    if (last?.status === 'awaiting-transport')
        v.awaiting = last.reason;
    if (decisive?.status === 'delivered')
        v.late = decisive.late;
    if (status === 'accepted' && heldOf(it))
        v.held = true;
    if (decisive?.status === 'failed') {
        v.reason = decisive.reason;
        if (decisive.reason === 'rejected-by-receiver')
            v.code = decisive.code;
    }
    if (it.nextAttemptAt !== undefined)
        v.nextAttemptAt = it.nextAttemptAt;
    return v;
};
// ── the views ──────────────────────────────────────────────────────────
/** Every contact, in entry-commit order (2120), then by id. */
export function contactsView(state) {
    const order = Object.values(state.contacts).sort((a, b) => {
        if (a.pos !== null && b.pos !== null)
            return cmpDec(a.pos, b.pos) || cmp(a.id, b.id);
        if (a.pos !== null)
            return -1;
        if (b.pos !== null)
            return 1;
        return cmp(a.id, b.id);
    });
    const reads = contactReads(state);
    return freezeDeep(order.map((c) => project(state, c, reads)));
}
/** One contact by entry id or alias; undefined if there is none. */
export function contactView(state, id) {
    const c = findContact(state, id);
    return c ? freezeDeep(project(state, c, contactReads(state))) : undefined;
}
/** The members of the holder's groups its contacts proved to be: per group
 *  and member anchor, the contact that proved it by the sealed pair of a
 *  group star (class V, 5580). The pair lies in the relationship's memory
 *  and does not say on which tuple it was checked. So it is named only
 *  while the relationship belongs to one entry: every tuple of it, the
 *  deactivated and older ones included. While a relationship stands behind
 *  two entries that are still apart (2145), which of them gave the proof
 *  is open, and the member is named as neither; once the entries merge it
 *  is named again. Where the proofs for one member point at different
 *  entries, it is named as neither. */
function provenMembers(state) {
    const claims = new Map();
    for (const r of Object.values(state.relationships)) {
        const held = r.memory.groupMembers;
        if (held === null || typeof held !== 'object' || Array.isArray(held))
            continue;
        const entries = new Set(r.tuples.map((t) => findContact(state, t.entryId)?.id));
        const [entry] = entries;
        if (entries.size !== 1 || entry === undefined)
            continue;
        for (const [group, pair] of Object.entries(held)) {
            const member = pair?.member;
            if (typeof member !== 'string')
                continue;
            const of = claims.get(group) ?? new Map();
            of.set(member, (of.get(member) ?? new Set()).add(entry));
            claims.set(group, of);
        }
    }
    const out = new Map();
    for (const [group, of] of claims) {
        const one = new Map();
        for (const [member, entries] of of)
            if (entries.size === 1)
                one.set(member, [...entries][0]);
        out.set(group, one);
    }
    return out;
}
/** The invitations accepted and not yet answered, by group, then inviter. */
export function pendingJoinsView(state) {
    return freezeDeep(Object.values(state.joining.invites)
        .filter((i) => i.status === 'accepted' && !Object.hasOwn(state.groups, i.group))
        .sort((a, b) => cmp(a.group, b.group) || cmp(a.credDigest, b.credDigest))
        .map((i) => ({ commitSeq: state.commitSeq, group: i.group, name: i.name, ...(i.contactId !== undefined ? { contactId: findContact(state, i.contactId)?.id ?? i.contactId } : {}), validUntil: i.validUntil })));
}
/** The holder's groups, by genesis digest. */
export function groupsView(state) {
    // the personal community is the holder's own (Identity §2): a group of one, never shown as a group
    const personal = state.register.community?.genesis;
    const proven = provenMembers(state);
    return freezeDeep(Object.values(state.groups).filter((g) => g.id !== personal).sort((a, b) => cmp(a.id, b.id)).map((g) => ({
        commitSeq: state.commitSeq, id: g.id, name: g.name, phase: g.phase, listed: g.listed, vouchThreshold: g.rules.vouchThreshold,
        members: Object.values(g.roster).sort((a, b) => cmp(a.anchor, b.anchor)).map((m) => {
            const contactId = m.anchor === g.memberAnchor ? undefined : m.contactId ?? proven.get(g.id)?.get(m.anchor);
            return { anchor: m.anchor, ...(m.name !== undefined ? { name: m.name } : {}), ...(contactId !== undefined ? { contactId } : {}), self: m.anchor === g.memberAnchor };
        }),
        pending: Object.values(g.evidence).map((e) => {
            const acc = e.accept.payload?.accept;
            return { member: acc?.subject ?? '', ...(typeof acc?.card?.name === 'string' ? { name: acc.card.name } : {}), vouches: e.vouches.length };
        }).sort((a, b) => cmp(a.member, b.member)),
    })));
}
/** The holder's own profile. */
export function profileView(state) {
    const c = state.register.community;
    return freezeDeep({
        commitSeq: state.commitSeq, revision: state.profile.revision, ...profileFields(state.profile.body),
        ...(c ? { community: { genesis: c.genesis, head: c.head } } : {}),
    });
}
/** The open prompts, by opening time, then id. Expired prompts stay
 *  listed until tick removes them; deciding one is refused. */
export function promptsView(state) {
    // the invitation a group-invite prompt belongs to, by the prompt's id
    const invited = new Map(Object.values(state.joining.invites).map((i) => [i.promptId, i]));
    return freezeDeep(Object.values(state.prompts).sort((a, b) => (a.openedAt - b.openedAt) || cmp(a.id, b.id)).map((p) => {
        const name = p.kind === 'group-invite' ? invited.get(p.id)?.name : undefined;
        return {
            commitSeq: state.commitSeq, id: p.id, kind: p.kind,
            ...(p.contactId !== undefined ? { contactId: p.contactId } : {}),
            ...(p.groupId !== undefined ? { groupId: p.groupId } : {}),
            ...(typeof name === 'string' && name.length > 0 ? { groupName: name } : {}),
            openedAt: p.openedAt,
            ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
        };
    }));
}
/** The outbox items by digest and by threadId, each item once under a key (its digest may be its threadId):
 *  one pass over the outbox. */
export function deliveryIndex(state) {
    const ix = new Map();
    const add = (k, digest) => { const l = ix.get(k); if (l)
        l.push(digest);
    else
        ix.set(k, [digest]); };
    for (const [digest, it] of Object.entries(state.outbox)) {
        add(digest, digest);
        if (it.threadId !== digest)
            add(it.threadId, digest);
    }
    return ix;
}
/** The sender status of the documents whose digest or threadId is `x`. `ix`: deliveryIndex of `state`, when
 *  the caller asks for many. */
export function deliveryStatusView(state, x, ix = deliveryIndex(state)) {
    const items = (ix.get(x) ?? [])
        .map((digest) => itemView(digest, state.outbox[digest]))
        .sort((a, b) => (a.submittedAt - b.submittedAt) || cmp(a.digest, b.digest));
    return freezeDeep({ commitSeq: state.commitSeq, items });
}
/** The inbox (Message Tasks 4.5), ordered by display time, then mid (4430). */
export function inboxView(state) {
    const tuples = tupleIndex(state);
    const out = Object.values(state.messages.inbox).map((e) => {
        const t = tupleByLabel(state, e.tuple, tuples);
        const c = t ? (findContact(state, t.tuple.entryId) ?? findContact(state, t.rel.contactId)) : undefined;
        const b = e.body;
        return {
            commitSeq: state.commitSeq, id: e.id, ...(c ? { contactId: c.id } : {}),
            blocked: t !== null && state.messages.blocked.includes(t.rel.id),
            mid: e.mid, text: b.text, ...(b.replyTo !== undefined ? { replyTo: b.replyTo } : {}),
            sentAt: Date.parse(b.sentAt), receivedAt: e.receivedAt, displayAt: e.displayAt,
        };
    }).sort((a, b) => (a.displayAt - b.displayAt) || cmp(a.mid, b.mid) || cmp(a.id, b.id));
    return freezeDeep(out);
}
