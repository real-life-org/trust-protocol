// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { metInEnactment, petnameOf, theirChannelOf } from './state.js';
import { jcs, b64uOf, fromB64u } from './core.js';
import { digestBytes } from './crypto.js';
import { withPairNonce, withCarrierNonce, canonicalCarrierNonce } from './identity-state.js';
import { idsOf, offerRefusal, nonceStale } from './encounter/ceremony.js';
import { openTuple } from './trust/continuity.js';
import * as sc from './shared-connect.js';
import { Inviter, Responder, Machine } from './shared-connect-flow.js';
export const SC_COMMANDS = Object.freeze({ show: 'sharedconnect.show', propose: 'sharedconnect.propose', receive: 'sharedconnect.receive', back: 'sharedconnect.back', readBack: 'sharedconnect.readBack', rename: 'sharedconnect.rename' });
export const SC_PROMPT = 'shared-connect-confirm';
export const promptIdOf = (id) => 'sharedconnect:' + id;
/** a declined, failed or never answered enactment is kept this long after it closed (or its link expired);
 *  a complete enactment stays: its flow snapshot holds both signed credentials and the propose they cite,
 *  the only place the holder keeps them (the relationship stores identifiers and keys, no credentials) */
export const RETENTION = 30 * 24 * 3_600_000;
const no = (code, ref) => ({ ok: false, code, ...(ref ? { ref } : {}) });
/** the register with the offer's carrier nonce under the relationship `label` opens, or unchanged without an offer */
const carrierOf = (r, label, carrier) => carrier === undefined ? r : withCarrierNonce(r, idsOf(label).relId, carrier.nonce);
/** `origin` as a bare https origin, as the URL parser reads it: no credentials, no path, no query or fragment,
 *  no port (the link host is a public name); anything else falls back to the default host */
const linkOrigin = (v) => {
    if (typeof v !== 'string')
        return undefined;
    let u;
    try {
        u = new URL(v);
    }
    catch {
        return undefined;
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash)
        return undefined;
    return u.origin === v ? v : undefined;
};
/** the messaging identity of an act: `.A` left out only where the input says `assertion: false` */
const messagingDid = (m, relays, assertion) => assertion === false ? sc.peer2Of(m.ed, m.x, relays, { assertion: false }) : sc.peer2Of(m.ed, m.x, relays);
const isRefusal = (x) => !!x && typeof x === 'object' && x.ok === false;
/** the nonce the messaging identity derives from: the inviter's handle, the responder's own challenge */
const nonceB64Of = (e) => e.role === 'inviter' ? e.id : e.flow.challenge;
const nonceOf = (e) => fromB64u(nonceB64Of(e));
async function partyOf(ctx, e) {
    if (!ctx.keys.sharedConnectMessaging)
        return null;
    const m = await ctx.keys.sharedConnectMessaging(nonceOf(e));
    const own = await ctx.keys.anchorOf(e.label);
    const p = { messaging: { did: e.did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(e.label, h) } };
    if (e.name)
        p.name = e.name;
    return p;
}
/** the options of one preparation: document ids from this holder's entropy; never shared between holders */
const flowOpts = (ctx, carrier) => ({ newId: () => ctx.entropy.id('doc.id'), card: true, ...(carrier ? { deliveryHints: [...carrier.deliveryHints] } : {}) });
const machineOf = (ctx, party, e) => e.role === 'inviter'
    ? new Inviter(party, { id: e.id, exp: e.link.exp }, flowOpts(ctx), e.flow)
    : new Responder(party, e.link, e.flow.challenge, e.channel, flowOpts(ctx), e.flow);
/** The relationship an enactment opens, from the counterpart's card (design (d)): a tuple under the
 *  enactment's pair label, a contact for it. Null where it cannot open (the label's key is not held, or the
 *  relationship or the contact exists). */
function openFor(s, e, theirPair, keyAgreement, when) {
    const ids = idsOf(e.label);
    const rkid = Object.entries(s.addresses.keys).find(([, k]) => k.label === e.label)?.[0];
    if (!rkid || Object.hasOwn(s.relationships, ids.relId) || Object.hasOwn(s.contacts, ids.contactId))
        return null;
    const opened = openTuple(s, { relId: ids.relId, contactId: ids.contactId, ownPairLabel: e.label, counterpartAnchor: theirPair, counterpartKeyAgreement: keyAgreement, provenance: { kind: 'ceremony' } }, rkid, when);
    return { ...opened, contactId: ids.contactId };
}
/** The counterpart's card a completed enactment opens from: the card in its issue; for the responder, where that
 *  issue carries none, the inviter's card from the link it read, verified then, and only for the pair the
 *  acceptance names (the machine already refuses an acceptance for another pair and an issue card with another
 *  key). The inviter takes no such fallback: a card from a back-code opens only at the acceptance and only for a
 *  link shown in person (below in applyStep). Null where there is no card to open from. */
function openingCardOf(e, after, theirPair) {
    const issued = sc.cardOfIssue(after.issueTheirs);
    if (issued || e.role !== 'responder')
        return issued;
    const code = after.codeCard;
    return code && theirPair !== null && code.anchor === theirPair ? code : null;
}
function applyStep(state, step, when, extra = []) {
    const e = state.sharedConnect.enactments[step.id];
    if (!e)
        return no('enactment-unknown');
    if (jcs(e.flow) !== step.before)
        return no('concurrent');
    const after = step.after;
    const events = [...extra];
    let s = state;
    let duties = [];
    let prompts = state.prompts;
    let status = e.status;
    let contactId = e.contactId;
    let theirPair = e.theirPair;
    for (const ev of step.r.events) {
        switch (ev.kind) {
            case 'proposed': {
                const prompt = { id: promptIdOf(e.id), kind: SC_PROMPT, openedAt: when, expiresAt: (e.link.exp + sc.CLOCK_TOLERANCE_S) * 1000 + RETENTION };
                prompts = { ...prompts, [prompt.id]: prompt };
                theirPair = ev.relationshipDid;
                events.push({ type: 'prompt.opened', promptId: prompt.id, kind: SC_PROMPT }, { type: 'sharedconnect.pending', id: e.id, promptId: prompt.id, name: ev.name });
                break;
            }
            case 'accepted':
                theirPair = ev.relationshipDid;
                events.push({ type: 'sharedconnect.accepted', id: e.id });
                break;
            case 'declined':
                status = 'declined';
                events.push({ type: 'sharedconnect.declined', id: e.id });
                break;
            case 'credential':
                events.push({ type: 'sharedconnect.credential', id: e.id, step: ev.step });
                break;
            case 'failed': {
                status = 'failed';
                // the counterpart ended the enactment while the person had not decided: the prompt closes with it,
                // silently (as membership does); `sharedconnect.failed` is the event the app reads, no `prompt.*`
                if (Object.hasOwn(prompts, promptIdOf(e.id))) {
                    prompts = { ...prompts };
                    delete prompts[promptIdOf(e.id)];
                }
                events.push({ type: 'sharedconnect.failed', id: e.id, code: ev.code });
                break;
            }
            case 'refused':
                events.push({ type: 'sharedconnect.refused', id: e.id, docType: ev.type, reason: ev.reason });
                break;
            case 'complete': {
                status = 'complete';
                // design (d): the counterpart's card opens the relationship; without one the credentials stay here
                const card = openingCardOf(e, after, theirPair);
                if (card && theirPair && contactId === null) {
                    const opened = openFor(s, e, theirPair, card.keyAgreement, when);
                    if (opened) {
                        s = opened.state;
                        contactId = opened.contactId;
                        events.push(...(opened.events ?? []));
                        duties = opened.duties ?? [];
                    }
                }
                events.push({ type: 'sharedconnect.complete', id: e.id, contactId });
                break;
            }
            default: break; // held, ignored: nothing to show
        }
    }
    // the offline path, inviter: its camera read the responder's card from a back-code and its person accepted.
    // Only for a link this side showed in person: a sent link carries no card of ours, the other side cannot open
    if (contactId === null && status === 'open' && e.role === 'inviter' && e.channel === 'displayed' && after.accept && after.codeCard && theirPair === after.codeCard.anchor) {
        const opened = openFor(s, e, after.codeCard.anchor, after.codeCard.keyAgreement, when);
        if (opened) {
            s = opened.state;
            contactId = opened.contactId;
            events.push(...(opened.events ?? []));
            duties = opened.duties ?? [];
        }
    }
    // each document goes to the party it names as recipient: the responder always to the inviter; the inviter to the
    // proposer of the enactment, and its answer to a proposal on a spent handle to that proposal's sender. One
    // event per recipient, in the order the machine returned the documents
    if (e.role === 'responder') {
        if (step.r.send.length)
            events.push({ type: 'sharedconnect.send', id: e.id, to: e.link.from, docs: step.r.send });
    }
    else {
        const by = new Map();
        for (const d of step.r.send) {
            const to = String(d.recipient);
            by.set(to, [...(by.get(to) ?? []), d]);
        }
        for (const [to, docs] of by)
            events.push({ type: 'sharedconnect.send', id: e.id, to, docs });
    }
    const next = { ...e, flow: after, status, contactId, theirPair, closedAt: e.closedAt ?? (status !== 'open' ? when : null) };
    return { state: { ...s, prompts, sharedConnect: { enactments: { ...s.sharedConnect.enactments, [e.id]: next } } }, events, duties };
}
const showDef = {
    human: true,
    async prepare(ctx, input) {
        if (!ctx.keys.sharedConnectMessaging)
            return no('keys-missing');
        const offer = offerRefusal(input?.carrier);
        if (offer)
            return offer;
        const relays = Array.isArray(input?.relays) ? input.relays : [];
        const channel = input?.channel === 'sent' ? 'sent' : 'displayed';
        const n32 = ctx.entropy.bytes('founding.nonce', 32);
        const label = 'pair/' + await digestBytes(n32, ctx.crypto.subtle);
        const own = await ctx.keys.anchorOf(label);
        const id16 = ctx.entropy.bytes('challenge', 16);
        const id = sc.challengeOf16(id16);
        const m = await ctx.keys.sharedConnectMessaging(id16);
        const did = messagingDid(m, relays, input?.assertion);
        const nowS = Math.floor(ctx.when / 1000);
        const cap = channel === 'sent' ? sc.MAX_EXP_LINK_S : sc.MAX_EXP_CODE_S;
        const exp = nowS + Math.min(Math.max(60, Math.round((input?.minutes ?? 10) * 60)), cap);
        const name = typeof input?.name === 'string' && input.name.length ? input.name : null;
        const origin = linkOrigin(input?.origin);
        const party = { messaging: { did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(label, h) }, ...(name ? { name } : {}) };
        // a code shown in person carries this side's card (the pair keys; the delivery hints come with the issue
        // step) and the name as its label. Too long, the label goes first: without the card the counterpart can
        // open no contact offline (`no-card`), without the label it only lacks the name. A link without the card
        // is the last form, for a counterpart reached by a carrier
        // `card: false` only for a code that names a relay a reader takes (the relays read back from the identity the
        // code carries, as `relayed` reads them): without one the card in the code is the only way back
        const relayedCode = input?.card === false && ((await sc.parsePeer(did))?.relays.length ?? 0) > 0;
        const card = channel === 'displayed' && !relayedCode ? await sc.issueCard(party, await sc.linkCardChallenge(did, id, exp), nowS * 1000) : undefined;
        // the name as the link carries it (NFC, the one label rule); an invalid name is refused as before, only a
        // valid one that does not fit is dropped
        const shownName = name && channel === 'displayed' ? sc.normalLabel(name) ?? null : undefined;
        if (shownName === null)
            return no('link-invalid');
        const forms = card
            ? [{ card, label: shownName }, { card }, { label: shownName }, {}]
            : [{ label: shownName }, {}];
        let link;
        let linkLabel = null;
        for (const f of forms) {
            try {
                link = await sc.sharedConnectLink({ from: did, id, exp, kind: channel === 'sent' ? 'link' : 'code', ...(f.label ? { label: f.label } : {}), ...(f.card ? { card: f.card } : {}) }, origin, nowS);
                linkLabel = f.label ?? null;
                break;
            }
            catch { /* the next, shorter form */ }
        }
        if (link === undefined)
            return no('link-invalid');
        const flow = new Inviter(party, { id, exp }, flowOpts(ctx, input?.carrier)).snapshot();
        return { label, nonce: b64uOf(n32), rkid: own.keyAgreement, id, did, link, exp, flow, relays, name, linkLabel, channel };
    },
    apply(state, prepared, input, when) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        if (nonceStale(state, input?.carrier, p.nonce))
            return no('carrier-nonce-invalid');
        if (state.register.labels.includes(p.label) || Object.hasOwn(state.sharedConnect.enactments, p.id))
            throw new Error('sharedconnect.show: the label or the handle is not fresh');
        const e = {
            id: p.id, role: 'inviter', label: p.label, did: p.did, relays: p.relays.map((r) => ({ kind: r.kind, address: r.address, ...(r.multiaddrs ? { multiaddrs: [...r.multiaddrs] } : {}) })),
            link: { from: p.did, id: p.id, exp: p.exp, label: p.linkLabel }, channel: p.channel, openedAt: when, closedAt: null, status: 'open',
            flow: p.flow, contactId: null, theirPair: null, name: p.name,
        };
        return {
            state: {
                ...state,
                // the carrier nonce beside the label, under the relationship the label opens (as encounter.show does)
                register: carrierOf(withPairNonce(state.register, p.label, p.nonce), p.label, input?.carrier),
                addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
                sharedConnect: { enactments: { ...state.sharedConnect.enactments, [p.id]: e } },
            },
            events: [{ type: 'sharedconnect.shown', id: p.id, link: p.link, did: p.did }],
        };
    },
};
const proposeDef = {
    human: true,
    async prepare(ctx, input) {
        if (!ctx.keys.sharedConnectMessaging)
            return no('keys-missing');
        if (typeof input?.link !== 'string')
            return no('link-invalid');
        const offer = offerRefusal(input.carrier);
        if (offer)
            return offer;
        const nowS = Math.floor(ctx.when / 1000);
        const read = await sc.readSharedConnectLink(input.link, nowS);
        if (!read.ok)
            return no('link-invalid', read.reason);
        const relays = Array.isArray(input.relays) ? input.relays : [];
        const channel = input.channel === 'link' ? 'link' : 'scan';
        const n32 = ctx.entropy.bytes('founding.nonce', 32);
        const label = 'pair/' + await digestBytes(n32, ctx.crypto.subtle);
        const own = await ctx.keys.anchorOf(label);
        const ch16 = ctx.entropy.bytes('challenge', 16);
        const challenge = sc.challengeOf16(ch16);
        const m = await ctx.keys.sharedConnectMessaging(ch16);
        const did = messagingDid(m, relays, input.assertion);
        const name = typeof input.name === 'string' && input.name.length ? input.name : null;
        const party = { messaging: { did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(label, h) }, ...(name ? { name } : {}) };
        const R = new Responder(party, read.link, challenge, channel, flowOpts(ctx, input.carrier));
        const r = await R.start(ctx.when);
        const link = { from: read.link.from.did, id: read.link.id, exp: read.link.exp, label: read.link.label ?? null };
        return { label, nonce: b64uOf(n32), rkid: own.keyAgreement, id: read.link.id, did, link, flow: R.snapshot(), send: r.send, relays, name, channel };
    },
    apply(state, prepared, input, when) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        if (nonceStale(state, input?.carrier, p.nonce))
            return no('carrier-nonce-invalid');
        if (state.register.labels.includes(p.label))
            throw new Error('sharedconnect.propose: the label is not fresh');
        if (Object.hasOwn(state.sharedConnect.enactments, p.id))
            return no('enactment-closed', state.sharedConnect.enactments[p.id].role === 'responder' ? 'this link was already answered' : 'this is the handle of an own link');
        const e = {
            id: p.id, role: 'responder', label: p.label, did: p.did, relays: p.relays.map((r) => ({ kind: r.kind, address: r.address, ...(r.multiaddrs ? { multiaddrs: [...r.multiaddrs] } : {}) })),
            link: p.link, channel: p.channel, openedAt: when, closedAt: null, status: 'open', flow: p.flow, contactId: null, theirPair: null, name: p.name,
        };
        return {
            state: {
                ...state,
                register: carrierOf(withPairNonce(state.register, p.label, p.nonce), p.label, input?.carrier),
                addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
                sharedConnect: { enactments: { ...state.sharedConnect.enactments, [p.id]: e } },
            },
            events: [{ type: 'sharedconnect.proposed', id: p.id, did: p.did }, { type: 'sharedconnect.send', id: p.id, to: p.link.from, docs: p.send }],
        };
    },
};
// ── receive ────────────────────────────────────────────────────────────
const receiveDef = {
    human: false,
    async prepare(ctx, input) {
        const doc = input?.doc;
        const id = doc?.ceremony?.enactment;
        if (typeof id !== 'string')
            return no('enactment-unknown');
        const e = ctx.snapshot.sharedConnect.enactments[id];
        if (!e)
            return no('enactment-unknown');
        if (typeof input?.sender !== 'string')
            return no('enactment-unknown', 'sender');
        const party = await partyOf(ctx, e);
        if (!party)
            return no('keys-missing');
        const machine = machineOf(ctx, party, e);
        const r = await machine.receive(input.doc, input.sender, ctx.when);
        return { id, before: jcs(e.flow), after: machine.snapshot(), r };
    },
    apply(state, prepared, _input, when) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        return applyStep(state, p, when);
    },
};
/** The person names the counterpart of a complete enactment that opened no contact (another app's party, whose
 *  credentials stay in the enactment), or clears that name: local state only, nothing is sent. An enactment with a
 *  contact is renamed through the contact (`trust.rename`); one that did not complete has no party to name. */
const renameDef = {
    human: true,
    apply(state, _p, input) {
        if (typeof input?.id !== 'string' || (input.name !== null && typeof input.name !== 'string'))
            throw new TypeError('sharedconnect.rename needs {id, name: string | null}');
        const e = state.sharedConnect.enactments[input.id];
        if (!e)
            return no('enactment-unknown');
        if (e.contactId !== null)
            return no('has-contact');
        if (e.status !== 'complete')
            return no('not-complete');
        let name;
        if (input.name !== null) {
            const n = petnameOf(input.name);
            if (n === null)
                return no('bad-name');
            name = n;
        }
        if (name === e.petname)
            return { state: state };
        const { petname: _old, ...rest } = e;
        const next = name === undefined ? rest : { ...rest, petname: name };
        return { state: { ...state, sharedConnect: { enactments: { ...state.sharedConnect.enactments, [e.id]: next } } }, events: [{ type: 'sharedconnect.renamed', id: e.id }] };
    },
};
// ── the offline path: the back-code ────────────────────────────────────
const acceptTaken = (e) => { const a = e.flow.accept; return a !== null && a !== undefined; };
const backDef = {
    human: true,
    async prepare(ctx, input) {
        const e = typeof input?.id === 'string' ? ctx.snapshot.sharedConnect.enactments[input.id] : undefined;
        if (!e || e.role !== 'responder')
            return no('enactment-unknown');
        if (e.status !== 'open')
            return no('enactment-closed');
        // the inviter's acceptance is taken: the proposal is decided, the code is no longer needed, and the contact
        // comes from the inviter's card in its issue step. Not shown, nor shown again
        if (acceptTaken(e))
            return no('not-pending');
        const party = await partyOf(ctx, e);
        if (!party)
            return no('keys-missing');
        const machine = machineOf(ctx, party, e);
        // only a code this side's camera read counts as shown in person; and only a link with the inviter's card
        // lets this side open without a carrier
        if (e.channel !== 'scan')
            return no('not-met');
        // the smaller code was scanned, the full one of the same invitation now: its card, verified by the reader
        if (!machine.codeCard && typeof input.link === 'string') {
            const read = await sc.readSharedConnectLink(input.link, Math.floor(ctx.when / 1000));
            if (read.ok)
                await machine.takeCard(read.link);
        }
        if (!machine.codeCard)
            return no('no-card');
        // the inviter takes the proposal only while its link lives (`expired-link` after): a code shown later
        // would open a contact here that the other side can no longer get
        if (Math.floor(ctx.when / 1000) >= e.link.exp)
            return no('enactment-closed', 'expired');
        // a code too long to show as one QR code is not shown and opens nothing (the proposal's name is signed
        // into it; the enactment stays open and completes by a carrier as it would have). Only that is the
        // refusal: a signer that fails is the key provider's failure and is thrown as every act throws it
        let code;
        try {
            code = await machine.back(linkOrigin(input.origin));
        }
        catch (e) {
            if (e instanceof sc.BackCodeTooLong)
                return no('code-too-long');
            throw e;
        }
        if (code === null)
            return no('no-card');
        return { id: e.id, before: jcs(e.flow), after: machine.snapshot(), code };
    },
    apply(state, prepared, _input, when) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        const e = state.sharedConnect.enactments[p.id];
        if (!e)
            return no('enactment-unknown');
        // the acceptance may have committed after the preparation: named as such, before the generic `concurrent`
        if (acceptTaken(e))
            return no('not-pending');
        if (jcs(e.flow) !== p.before)
            return no('concurrent');
        if (e.status !== 'open')
            return no('enactment-closed');
        const card = p.after.codeCard;
        let s = state;
        let contactId = e.contactId;
        const events = [];
        let duties = [];
        if (contactId === null) {
            const opened = openFor(s, e, card.anchor, card.keyAgreement, when);
            if (opened) {
                s = opened.state;
                contactId = opened.contactId;
                events.push(...(opened.events ?? []));
                duties = opened.duties ?? [];
            }
        }
        events.push({ type: 'sharedconnect.shown', id: e.id, link: p.code, did: e.did });
        const next = { ...e, flow: p.after, contactId, theirPair: e.theirPair ?? card.anchor };
        return { state: { ...s, sharedConnect: { enactments: { ...s.sharedConnect.enactments, [e.id]: next } } }, events, duties };
    },
};
const readBackDef = {
    human: false,
    async prepare(ctx, input) {
        const e = typeof input?.id === 'string' ? ctx.snapshot.sharedConnect.enactments[input.id] : undefined;
        if (!e || e.role !== 'inviter')
            return no('enactment-unknown');
        if (typeof input.code !== 'string')
            return no('link-invalid');
        const party = await partyOf(ctx, e);
        if (!party)
            return no('keys-missing');
        const machine = machineOf(ctx, party, e);
        const r = await machine.receiveBack(input.code, ctx.when);
        return { id: e.id, before: jcs(e.flow), after: machine.snapshot(), r };
    },
    apply(state, prepared, _input, when) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        return applyStep(state, p, when);
    },
};
// ── the inviter's decision ─────────────────────────────────────────────
const confirmDecision = {
    async prepare(ctx, prompt, choice) {
        const id = prompt.id.slice('sharedconnect:'.length);
        const e = ctx.snapshot.sharedConnect.enactments[id];
        if (!e || e.role !== 'inviter')
            return no('enactment-unknown');
        const flow = e.flow;
        if (!flow.propose || flow.accept || flow.decline || flow.failed)
            return no('not-pending');
        const party = await partyOf(ctx, e);
        if (!party)
            return no('keys-missing');
        const machine = machineOf(ctx, party, e);
        const r = choice === 'accept' ? await machine.accept(ctx.when, e.channel) : await machine.decline(ctx.when);
        return { id, before: jcs(e.flow), after: machine.snapshot(), r };
    },
    apply(state, _prompt, _choice, when, prepared) {
        const p = prepared.value;
        if (isRefusal(p))
            return p;
        return applyStep(state, p, when);
    },
};
// ── retention and keys ─────────────────────────────────────────────────
/** when a not complete enactment leaves the state; `null` for a complete one (it stays) and for an open one before any decision */
const leavesAt = (e) => 
// an enactment that opened a relationship stays whatever its end: the contact's `met` is read from its
// channel, and the counterpart's delivery hints from the card of its issue step once that came
e.contactId !== null ? null : e.status === 'open' ? (e.link.exp + sc.CLOCK_TOLERANCE_S) * 1000 + RETENTION
    : e.status === 'complete' ? null
        : e.closedAt === null ? null : e.closedAt + RETENTION;
function retain(state, when) {
    // complete enactments stay (see RETENTION); declined and failed ones leave RETENTION after they closed,
    // never answered ones RETENTION after the link expired (their prompt, if any, expires with them)
    const gone = Object.values(state.sharedConnect.enactments).filter((e) => { const d = leavesAt(e); return d !== null && when >= d; });
    if (!gone.length)
        return state;
    const enactments = { ...state.sharedConnect.enactments };
    for (const e of gone)
        delete enactments[e.id];
    return { ...state, sharedConnect: { enactments } };
}
export function sharedConnectModule() {
    return Object.freeze({
        name: 'shared-connect',
        commands: Object.freeze({ [SC_COMMANDS.show]: showDef, [SC_COMMANDS.propose]: proposeDef, [SC_COMMANDS.receive]: receiveDef, [SC_COMMANDS.back]: backDef, [SC_COMMANDS.readBack]: readBackDef, [SC_COMMANDS.rename]: renameDef }),
        decisions: Object.freeze({ [SC_PROMPT]: confirmDecision }),
        keepKeys: (state) => Object.entries(state.addresses.keys).filter(([, k]) => Object.values(state.sharedConnect.enactments).some((e) => e.label === k.label)).map(([rkid]) => rkid),
        retain,
        deadlines: (state) => Object.values(state.sharedConnect.enactments).map(leavesAt).filter((d) => d !== null),
    });
}
/** see `SharedConnectView.relayed` */
function relayedOf(e) {
    const read = e.role === 'responder' ? e.flow.linkRelayed : undefined;
    if (typeof read === 'boolean')
        return read;
    const p = sc.parsePeer2(e.link.from);
    return p ? p.relays.length > 0 : null;
}
export function sharedConnectView(state) {
    return Object.values(state.sharedConnect.enactments).sort((a, b) => a.openedAt - b.openedAt).map((e) => {
        const f = e.flow;
        const pending = e.role === 'inviter' && f.propose && !f.accept && !f.decline && e.status === 'open';
        return {
            id: e.id, role: e.role, status: e.status, link: e.link, did: e.did,
            nonce: nonceB64Of(e),
            accepted: f.accept !== null && f.accept !== undefined,
            backShown: e.role === 'responder' && f.backShown === true,
            relayed: relayedOf(e),
            theirDid: e.role === 'inviter' ? f.propose?.issuer ?? null : e.link.from,
            theirPair: e.theirPair, name: e.role === 'inviter' ? (f.propose?.payload?.reason ?? null) : e.link.label,
            channel: e.channel, theirChannel: theirChannelOf(e), met: metInEnactment(e), promptId: pending ? promptIdOf(e.id) : null, contactId: e.contactId,
            carrierNonce: canonicalCarrierNonce(state.register, idsOf(e.label).relId)?.nonce ?? null,
            failure: f.failed ? { code: f.failed.code, step: f.failed.step, message: f.failed.message } : null,
            decline: f.decline ? { spent: e.role === 'responder' && sc.isSpentDecline(f.decline), message: sc.declineMessage(f.decline) } : null,
            ...(e.petname !== undefined ? { petname: e.petname } : {}),
            theirCredential: f.issueTheirs?.payload?.vrc ?? null, myCredential: f.issueMine?.payload?.vrc ?? null, outbox: Machine.outboxOf(f), openedAt: e.openedAt, closedAt: e.closedAt,
        };
    });
}
