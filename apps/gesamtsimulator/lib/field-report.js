// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// A report on a holder's state for the field, with no contents: fixed names and numbers only. No key, no
// identifier, no digest, no name, no text and no time of the state is in it, so that a person can copy it out of
// the app and send it to whoever looks into a fault. Two states with the same counts give the same report.
// Pure: it reads the state it is given, writes nothing and calls no port.
import { CODEC } from './codec.js';
import { stateViolations } from './invariants.js';
import { dutyOf } from './trust/pair-register.js';
import { phaseOf, recognitionOf } from './trust/recognition-holder.js';
import { LIBRARY_VERSION } from './version.js';
/** The duty kinds a report names. A duty of any other kind (one a later version wrote: its kind is data) is
 *  counted under `other`. */
export const REPORT_DUTY_KINDS = Object.freeze(['reissue-mapping', 'class-on', 'profile', 'continuity', 'merge', 'intro-ack', 'rotation']);
/** The states of a pair in the recognition register, as `dutyOf` names them. */
export const REPORT_PAIR_STATES = Object.freeze(['none', 'hit', 'sent', 'united', 'moot', 'dormant', 'lapsed']);
/** The invariants `stateViolations` names. A violation under any other name is counted under `other`. */
export const REPORT_INVARIANTS = Object.freeze(['addresses', 'assembly', 'baseline', 'bindings', 'commitSeq', 'duties', 'effects', 'encounter', 'entries', 'groups', 'head', 'introductions', 'journal', 'login-goes-on', 'login-state', 'messages', 'openings', 'outbox', 'owed', 'own', 'positions', 'profile', 'recognition', 'register', 'salts', 'tuples']);
const zero = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
export function fieldReport(opaque) {
    // (an app holds a state only as the opaque type: of a snapshot, or of `decodeState`)
    const state = opaque;
    const relationships = Object.values(state.relationships);
    const acks = Object.values(state.effects).flatMap((e) => (e.ack ? [e.ack] : []));
    const duties = zero([...REPORT_DUTY_KINDS, 'other']);
    for (const d of Object.values(state.duties))
        duties[REPORT_DUTY_KINDS.includes(d.kind) ? d.kind : 'other']++;
    const counts = {
        contacts: Object.keys(state.contacts).length,
        relationships: relationships.length,
        relationshipsOfSeveral: relationships.filter((r) => r.tuples.length > 1).length,
        tuples: relationships.reduce((n, r) => n + r.tuples.length, 0),
        groups: Object.keys(state.groups).length,
        outbox: Object.keys(state.outbox).length,
        effects: Object.keys(state.effects).length,
        acksUnsent: acks.filter((a) => a.sent !== true).length,
        answersDue: acks.reduce((n, a) => n + (a.due?.length ?? 0), 0),
        duties,
        prompts: Object.keys(state.prompts).length,
        rotations: Object.keys(state.rotations).length,
    };
    const recognition = recognitionOf(state);
    if (recognition !== null) {
        const pairs = zero(REPORT_PAIR_STATES);
        for (const p of Object.keys(recognition.register.pairs))
            pairs[dutyOf(recognition.register, p)]++;
        counts.pairs = pairs;
    }
    const broken = new Map();
    for (const v of stateViolations(state)) {
        const name = REPORT_INVARIANTS.includes(v.invariant) ? v.invariant : 'other';
        broken.set(name, (broken.get(name) ?? 0) + 1);
    }
    return {
        library: LIBRARY_VERSION,
        codec: { library: CODEC, state: state.codec },
        recognition: phaseOf(state),
        counts,
        violations: [...broken].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([invariant, count]) => ({ invariant: invariant, count })),
    };
}
