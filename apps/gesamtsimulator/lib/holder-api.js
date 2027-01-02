// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// holder-api — createHolder, the facade over the engine (lib Stage 2,
// note §4.1, §4.5). Domain modules (identity, encounter, trust, continuity,
// membership, profile) register with the engine as they graduate; today
// the facade carries the engine's built-ins, the prompts module, the
// encounter module (encounter/ceremony.ts: show, scan, the optical leg, the
// counter-step, the bundle and the credential delivery), the membership
// module (membership/holder.ts: founding, the prelude and invite, the
// accept on a group-invite prompt, admission and welcome, evidence and
// vouches; and the in-library Access over the holder's groups where no
// Access port is given), the introduction module (introduction/holder.ts:
// the three roles of Trust §8 and the mediator's start), the identity module (identity-state.ts: device names, the rotation), the trust
// module (trust/mapping.ts: the Trust act, the class settings, the anchor
// mapping's issuance and reception, the entry commit; trust/star.ts and
// trust/group-star.ts: the star and the group star, reconciled on resume
// and received with their assemblies; trust/entries.ts: merge, split and
// departure; trust/continuity.ts: the continuity probe; trust/recognition-wire.ts:
// the recognition register and the continuity mapping 0.2; trust/profile.ts: profile@1) and the modules given.
//
// The human acts (note §4.2) are typed methods with an options object
// `{when, actId}`; actId is required, minted by the app when the human
// acts, and journaled with the act's result (a repeat with the same actId
// replays it, another input under it is actid-conflict). They wrap `act`
// with the trust module's command names, which stays for modules and
// tests:
//   trust(contactId, opts)                    trust.set {on: true}      human
//   untrust(contactId, opts)                  trust.set {on: false}     human
//   pauseTrust(contactId, paused, opts)       trust.pause               human
//   setClass(contactId, cls, setting, opts)   trust.setClass            human
//   setGroupClass(contactId, groupId, setting, opts)  trust.setGroupClass human
//   merge(contactIds, opts)                   trust.merge               human
//   depart(contactId, opts{relationshipId?})  trust.depart              human
//   rename(contactId, name | null, opts)      trust.rename              human
//   decide(promptId, choice, opts)            prompt.decide             human
//   addDevice(name, opts)                     identity.addDevice        human
//   revokeDevice(name, opts)                  identity.revokeDevice     human
//   rotateAnchor(opts)                        identity.rotate           human
//   setProfile({name, image?, text?}, opts)   profile.set               human
//   show(opts{name?, carrier?})               encounter.show            human
//   scan(card, opts{name?, carrier?})         encounter.scan            human
//   captureSentCard(card, opts)               encounter.capture         human
//   counter(contactId, opts)                  encounter.counter         human
//   foundGroup({name, vouchThreshold?, listed?}, opts)  membership.found human
//   foundPersonalCommunity({name}, opts)     membership.foundPersonal human
//   invite(groupId, contactId, opts)          membership.invite         human
//   leaveGroup(groupId, opts)                 membership.leave          human
//   syncGroups(opts{groupId?})                membership.sync
//   vouchFor(groupId, member, opts{provenance?})  membership.vouch      human
//   introduce(requesterId, targetId, opts)    introduction.introduce    human
//   sendMessage(contactId, text, opts{replyTo?})  message.send         human
//   block(contactId, opts)                    message.block {blocked: true}   human
//   unblock(contactId, opts)                  message.block {blocked: false}  human
//   recover({when})                           trust.recover          not human
//   takeMessages(ids, {when})                 message.take           not human
//   takeOwn({records?, envelopes?}, {when})   own.take               not human (experimental)
// and the read deviceKey(name, contextLabel): the device key of a held,
// unrevoked name under an own anchor context (identity-state.ts); and the
// view ownSent(): what the own devices' stock says of the messages they
// sent (own/holder.ts).
// A missing actId is refused at runtime as actid-missing.
//
// One actId, one result: replay(actId, when) reads the journaled result of
// any of the human acts above (its events: for sendMessage `message.sent`
// with mid and digest; its commit time; its documents and whether a repeat
// would hand them out at `when`), or answers unknown-act. It runs nothing
// and commits nothing, needs no keys, and works on every opening over the
// store. A repeat of the act under the same actId answers the same events
// at any clock, across a lock and a new opening; the journal holds an act
// for the retention max(P90D, retry.horizonMs) after its commit and after
// the last step of each of its documents, in holder time (engine.ts),
// after which the actId is unknown. An app that does not
// know whether an act committed (a crash, an unknown-commit-outcome, a
// lock) asks replay; on unknown-act the act did not commit or has left
// the journal, and only the human decides to act anew.
//
// Reading: the views (views.ts) over one snapshot each, carrying its
// commitSeq. `subscribe` announces every commit with its commitSeq and
// events; the app re-reads the views it shows, and a view read after the
// announcement is at that commitSeq or later. `views()` reads the store
// once and answers every view from that one commit (HolderViews).
//
// Delivery: `receive(env, when)` runs Delivery §6.2 in the core and
// dispatches through the task register (receive.ts); `report` takes the
// adapter's reports (on an ack's digest: accepted or delivered marks it
// sent, failed gives it up, awaiting-transport records that the adapter
// holds it), `reportBatch` several of them in one commit; `resume` re-emits, runs due duties and re-emits unsent acks;
// `tick` expires and retains (engine.ts), and names its own time as
// nextDueAt while it left something for want of room in one commit.
//
// Custody (Delivery 0.84 RLTP-DEL-6120 to 6135): the holder keeps every
// outbound document until a service takes it or the holder gives it up,
// across a lock and the end of a process. One createHolder is one opening.
// After its first resume, `pendingTransport(when)` names what is to be
// handed over: the outbox items neither terminal nor accepted (held ones
// included) and the unsent acks, each with its envelope, its first
// submission and its deadline, none past it. A transport hands over only
// such entries, through `handOver(entry, when, start)`: the check of
// `mayHandOver` and the start of the deposit in one step of the holder's
// queue, true only for an entry this opening issued that is still pending,
// unchanged, before its deadline. A duplicate's stored ack past its retries
// appears once as a `resend` entry (Delivery RLTP-DEL-6330). A document missing from the
// view is no longer to be sent. `await close()` ends the opening at a lock or
// the end of a process (resolved once the running operation finished, the
// moment the next opening may start): every later call rejects with InfraError
// 'closed', mayHandOver answers false, and nothing issued before
// authorizes anything; the next opening is a new createHolder over the
// same store, resumed first.
import { createEngine, createEngineOn } from './engine.js';
import { freezeDeep } from './util-freeze.js';
import { loginEntry, loginGateOf, loginsView, readLoginPorts } from './login/holder.js';
import { DECIDE, collectDecisions, promptsModule } from './prompts.js';
import { InfraError } from './results.js';
import { commitViolations } from './invariants.js';
import { toOpaque } from './state.js';
import { trustModule } from './trust/mapping.js';
import { IDENTITY_COMMANDS, deviceKeyOf, identityModule } from './identity-state.js';
import { PROFILE_SET } from './trust/profile.js';
import { TRUST_COMMANDS } from './trust/mapping.js';
import { ENTRY_COMMANDS } from './trust/entries.js';
import { ENCOUNTER_COMMANDS, encounterModule } from './encounter/ceremony.js';
import { sharedConnectModule, sharedConnectView, SC_COMMANDS } from './shared-connect-holder.js';
import { MEMBERSHIP_COMMANDS, localAccess, membershipModule } from './membership/holder.js';
import { provenanceOf } from './membership/replica.js';
import { INTRODUCTION_COMMANDS, introductionModule } from './introduction/holder.js';
import { MESSAGE_COMMANDS, messageModule } from './message/holder.js';
import { boundPieces, ownModule, ownSentView, OWN_COMMANDS } from './own/holder.js';
import { b64uOf } from './core.js';
import { contactView, contactsView, deliveryIndex, deliveryStatusView, groupsView, inboxView, pendingJoinsView, profileView, promptsView } from './views.js';
/** deliveryIndex of a committed state, built on the first deliveryStatus asked of it and kept while the state
 *  is: the engine hands out the same deep-frozen state until the next commit, which makes a new one, so the
 *  index never outlives the state it was built from and is never stale. A views object and the holder's own
 *  deliveryStatus on one commit share it (an app asks once per open message). */
const deliveryIndexKept = new WeakMap();
const deliveryIndexOf = (state) => {
    // the state's own freeze only: Object.isFrozen of a map of thousands of entries reads every one
    if (!Object.isFrozen(state))
        return deliveryIndex(state);
    let ix = deliveryIndexKept.get(state);
    if (!ix)
        deliveryIndexKept.set(state, (ix = deliveryIndex(state)));
    return ix;
};
/** The views over `state`, each evaluated when called. */
function viewsAt(state, subtle) {
    return Object.freeze({
        commitSeq: state.commitSeq,
        sharedConnect: () => freezeDeep(sharedConnectView(state)),
        contacts: () => freezeDeep(contactsView(state)),
        contact: (id) => freezeDeep(contactView(state, id)),
        groups: () => freezeDeep(groupsView(state)),
        pendingJoins: () => freezeDeep(pendingJoinsView(state)),
        groupProvenance: async (groupId) => {
            const g = typeof groupId === 'string' && Object.hasOwn(state.groups, groupId) ? state.groups[groupId] : undefined;
            return g ? freezeDeep(await provenanceOf(g, subtle)) ?? undefined : undefined;
        },
        profile: () => freezeDeep(profileView(state)),
        prompts: () => freezeDeep(promptsView(state)),
        inbox: () => freezeDeep(inboxView(state)),
        deliveryStatus: (x) => freezeDeep(deliveryStatusView(state, x, deliveryIndexOf(state))),
        logins: () => freezeDeep(loginsView(state)),
        ownSent: () => freezeDeep(ownSentView(state)),
    });
}
/** The offer as act input: N in canonical base64url (bound and journaled with the act). */
const offerInput = (c) => c === undefined ? undefined : {
    nonce: c?.nonce instanceof Uint8Array ? b64uOf(c.nonce) : null,
    deliveryHints: Array.isArray(c?.deliveryHints) ? [...c.deliveryHints] : null,
};
/** A shared-connect act's input with its carrier offer as act input (the same form as show and scan journal). */
const withOffer = (input) => {
    const { carrier, ...rest } = (input ?? {});
    const offer = offerInput(carrier);
    return { ...rest, ...(offer === undefined ? {} : { carrier: offer }) };
};
/** A holder over its ports: `{store, keys, entropy?, log?, access?, retry?, crypto?}`.
 *  The crypto handle (default globalThis.crypto) is resolved and probed
 *  here and also feeds the default entropy; an app that injects one
 *  passes the same handle to seedKeys(seed, crypto). */
export async function createHolder(ports, opts = {}) {
    return holderOver((m, o) => createEngine(ports, m, o), ports, opts);
}
/** Internal, in no entry point: a holder over a persistence of this library other than the store port
 *  (rows.ts, and the rows test factories of testing.ts). `resumeBudget`, `tickBudget`: another budget of one resume, of one
 *  tick, for tests. */
export async function createHolderOn(persistence, ports, opts = {}, engine = {}) {
    return holderOver((m, o) => createEngineOn(persistence, ports, m, { ...o, ...engine }), ports, opts);
}
async function holderOver(engineOf, ports, opts) {
    const modules = [identityModule(), trustModule(), encounterModule(), membershipModule(), introductionModule(), messageModule(), ownModule(), sharedConnectModule(), ...(opts.modules ?? [])];
    const check = opts.invariants === true
        ? (before, after, op) => {
            const v = commitViolations(before, after, op);
            if (v.length)
                throw new InfraError('invariant-violated', `invariants broken by ${op.kind}: ${v.map((x) => `[${x.invariant}] ${x.detail}`).join('; ')}`, { cause: v });
        }
        : undefined;
    // the login's ports are read once, here, before anything is awaited: the gate of the engine and the login's
    // entry get the same transport and the same clock
    const given = opts.login;
    const lp = given === undefined ? undefined : readLoginPorts(given);
    const engine = await engineOf([promptsModule(collectDecisions(modules)), ...modules], { ...(check ? { check } : {}), accessFrom: localAccess, ...(lp ? { gate: loginGateOf(lp) } : {}) });
    // the crypto handle is the one the engine resolved and probed, not a second reading of the ports
    const login = lp === undefined ? undefined : loginEntry(engine, lp, engine.crypto.subtle);
    const read = async () => (await engine.snapshot()).state;
    /** a human act: `when` and actId from the options, a missing actId refused by the engine */
    /** a human act: `when` and actId from the options, each read once; a missing actId is refused by the engine */
    /** `ifJoined` as act input, where the caller gave it (bound and journaled with the act) */
    const mark = (o) => (o?.ifJoined === undefined ? {} : { ifJoined: o.ifJoined });
    const human = (command, input, o) => {
        const when = o?.when, actId = o?.actId;
        return engine.act(command, input, when, actId === undefined ? {} : { actId });
    };
    return Object.freeze({
        act: (command, input, when, o) => engine.act(command, input, when, o),
        decide: (promptId, choice, o) => human(DECIDE, { promptId, choice }, o),
        trust: (contactId, o) => human(TRUST_COMMANDS.set, { contactId, on: true, ...mark(o) }, o),
        untrust: (contactId, o) => human(TRUST_COMMANDS.set, { contactId, on: false, ...mark(o) }, o),
        pauseTrust: (contactId, paused, o) => human(TRUST_COMMANDS.pause, { contactId, paused, ...mark(o) }, o),
        setClass: (contactId, cls, setting, o) => human(TRUST_COMMANDS.setClass, { contactId, cls, setting, ...mark(o) }, o),
        setGroupClass: (contactId, groupId, setting, o) => human(TRUST_COMMANDS.setGroupClass, { contactId, groupId, setting, ...mark(o) }, o),
        merge: (contactIds, o) => human(ENTRY_COMMANDS.merge, { contactIds }, o),
        rename: (contactId, name, o) => human(ENTRY_COMMANDS.rename, { contactId, name }, o),
        depart: (contactId, o) => human(ENTRY_COMMANDS.depart, o?.relationshipId === undefined ? { contactId } : { contactId, relationshipId: o.relationshipId }, o),
        recover: (o) => engine.act(TRUST_COMMANDS.recover, {}, o?.when),
        rotateAnchor: (o) => human(IDENTITY_COMMANDS.rotate, {}, o),
        setProfile: (content, o) => human(PROFILE_SET, content, o),
        show: (o) => {
            const carrier = offerInput(o?.carrier);
            return human(ENCOUNTER_COMMANDS.show, { ...(o?.name === undefined ? {} : { name: o.name }), ...(carrier === undefined ? {} : { carrier }) }, o);
        },
        scan: (card, o) => {
            const carrier = offerInput(o?.carrier);
            return human(ENCOUNTER_COMMANDS.scan, { card, ...(o?.name === undefined ? {} : { name: o.name }), ...(carrier === undefined ? {} : { carrier }) }, o);
        },
        captureSentCard: (card, o) => human(ENCOUNTER_COMMANDS.capture, { card }, o),
        counter: (contactId, o) => human(ENCOUNTER_COMMANDS.counter, { contactId }, o),
        // shared-connect 0.1 (shared-connect-holder.ts)
        sharedConnectShow: (input, o) => human(SC_COMMANDS.show, withOffer(input), o),
        sharedConnectPropose: (input, o) => human(SC_COMMANDS.propose, withOffer(input), o),
        sharedConnectReceive: (doc, sender, when) => engine.act(SC_COMMANDS.receive, { doc, sender }, when),
        sharedConnectBack: (input, o) => human(SC_COMMANDS.back, input, o),
        sharedConnectRename: (id, name, o) => human(SC_COMMANDS.rename, { id, name }, o),
        sharedConnectReadBack: (id, code, when) => engine.act(SC_COMMANDS.readBack, { id, code }, when),
        foundGroup: (g, o) => human(MEMBERSHIP_COMMANDS.found, g, o),
        foundPersonalCommunity: (c, o) => human(MEMBERSHIP_COMMANDS.foundPersonal, c, o),
        invite: (groupId, contactId, o) => human(MEMBERSHIP_COMMANDS.invite, { groupId, contactId }, o),
        leaveGroup: (groupId, o) => human(MEMBERSHIP_COMMANDS.leave, { groupId }, o),
        syncGroups: (o) => engine.act(MEMBERSHIP_COMMANDS.sync, o?.groupId === undefined ? {} : { groupId: o.groupId }, o?.when),
        vouchFor: (groupId, member, o) => human(MEMBERSHIP_COMMANDS.vouch, o?.provenance === undefined ? { groupId, member } : { groupId, member, provenance: o.provenance }, o),
        introduce: (requesterId, targetId, o) => human(INTRODUCTION_COMMANDS.introduce, o?.label === undefined ? { requesterId, targetId } : { requesterId, targetId, label: o.label }, o),
        sendMessage: (contactId, text, o) => human(MESSAGE_COMMANDS.send, o?.replyTo === undefined ? { contactId, text } : { contactId, text, replyTo: o.replyTo }, o),
        takeMessages: (ids, o) => engine.act(MESSAGE_COMMANDS.take, { ids }, o?.when),
        takeOwn: (pieces, o) => {
            // bound here, piece by piece and before the engine reads the whole: one bad piece is that piece's
            let bound;
            try {
                bound = boundPieces(pieces);
            }
            catch (e) {
                return Promise.reject(e);
            }
            return bound === 'own-too-many' ? Promise.resolve({ ok: false, code: 'own-too-many' }) : engine.act(OWN_COMMANDS.take, bound, o?.when);
        },
        ownSent: async () => ownSentView(await read()),
        block: (contactId, o) => human(MESSAGE_COMMANDS.block, { contactId, blocked: true, ...mark(o) }, o),
        unblock: (contactId, o) => human(MESSAGE_COMMANDS.block, { contactId, blocked: false, ...mark(o) }, o),
        addDevice: (name, o) => human(IDENTITY_COMMANDS.addDevice, { name }, o),
        revokeDevice: (name, o) => human(IDENTITY_COMMANDS.revokeDevice, { name }, o),
        deviceKey: async (name, contextLabel) => deviceKeyOf(await read(), ports.keys, name, contextLabel),
        tick: (when) => engine.tick(when),
        resume: (when) => engine.resume(when),
        report: (report, when) => engine.report(report, when),
        reportBatch: (reports, when) => engine.reportBatch(reports, when),
        receive: (env, when, opts) => engine.receive(env, when, opts),
        subscribe: (listener) => engine.subscribe(listener),
        snapshot: async () => {
            const s = await engine.snapshot();
            return Object.freeze({ commitSeq: s.commitSeq, state: toOpaque(s.state) });
        },
        views: async () => viewsAt((await engine.snapshot()).state, engine.crypto.subtle),
        sharedConnect: async () => sharedConnectView(await read()),
        contacts: async () => contactsView(await read()),
        contact: async (id) => contactView(await read(), id),
        groups: async () => groupsView(await read()),
        pendingJoins: async () => pendingJoinsView(await read()),
        groupProvenance: async (groupId) => {
            const s = await read();
            const g = typeof groupId === 'string' && Object.hasOwn(s.groups, groupId) ? s.groups[groupId] : undefined;
            // the engine resolved and probed this handle at creation
            return g ? (await provenanceOf(g, engine.crypto.subtle)) ?? undefined : undefined;
        },
        profile: async () => profileView(await read()),
        prompts: async () => promptsView(await read()),
        inbox: async () => inboxView(await read()),
        deliveryStatus: async (x) => { const s = await read(); return deliveryStatusView(s, x, deliveryIndexOf(s)); },
        replay: (actId, when) => engine.replay(actId, when),
        pendingTransport: (when) => engine.pendingTransport(when),
        mayHandOver: (entry, when) => engine.mayHandOver(entry, when),
        handOver: (entry, when, start) => engine.handOver(entry, when, start),
        ...(login ? { login } : {}),
        logins: async () => loginsView(await read()),
        close: () => engine.close(),
        get closed() { return engine.closed; },
    });
}
