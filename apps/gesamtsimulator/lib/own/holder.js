// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { triasOf } from '../state.js';
import { ACK_TYPE } from '../ack.js';
import { jcs, toU } from '../core.js';
import { digestBytes } from '../crypto.js';
import { adoptable } from '../message/holder.js';
import { envelopeHash, read, relate, standsAlone } from '../own-log/record.js';
import { ownRootOf } from '../own-log/root.js';
export const OWN_COMMANDS = Object.freeze({ take: 'own.take' });
/** The stock's limits. `open`: records of a version this library does not read. */
export const OWN_LIMITS = Object.freeze({
    records: 128, recordsBytes: 512 * 1024,
    open: 32, openBytes: 128 * 1024,
    envelopes: 32, envelopeBytes: 64 * 1024, envelopesBytes: 2 * 1024 * 1024,
    acks: 256,
    /** records, and envelopes, in one call */
    perCall: 64,
});
const te = new TextEncoder();
const bytesOf = (s) => te.encode(s).length;
const no = (code) => ({ ok: false, code });
/** A copy of the four members of something handed in as an envelope, each read once, or null. */
function envelopeCopy(e) {
    try {
        if (e === null || typeof e !== 'object' || Array.isArray(e))
            return null;
        const x = e;
        const c = { rkid: x.rkid, epk: x.epk, nonce: x.nonce, ciphertext: x.ciphertext };
        return typeof c.rkid === 'string' && typeof c.epk === 'string' && typeof c.nonce === 'string' && typeof c.ciphertext === 'string' ? c : null;
    }
    catch {
        return null;
    }
}
/** The record a stored original is, or null: its text parses, reads as a
 *  record of this profile, and is its canonical form. The one reading of a
 *  stored record, for the stock and for the codec. Never throws. */
export function ownRecordOf(raw) {
    try {
        const r = read(JSON.parse(raw));
        return r.form === 'ok' && r.raw === raw ? r.record : null;
    }
    catch {
        return null;
    }
}
/** The records of a version this library reads, parsed from the stock, by id. */
function standingOf(records) {
    const out = new Map();
    for (const [key, s] of Object.entries(records)) {
        if (key.startsWith('raw:'))
            continue;
        // (what the stock holds under an id was read as a record when it was kept, and the codec
        // reads it again when the state is loaded: ownStockReads)
        const r = ownRecordOf(s.raw);
        if (r !== null)
            out.set(key, r);
    }
    return out;
}
const takeDef = {
    human: false,
    async prepare(ctx, input) {
        const records = input?.records ?? [], envelopes = input?.envelopes ?? [];
        if (!Array.isArray(records) || !Array.isArray(envelopes))
            throw new TypeError('own.take needs {records?: unknown[], envelopes?: unknown[]}');
        if (records.length > OWN_LIMITS.perCall || envelopes.length > OWN_LIMITS.perCall)
            return no('own-too-many');
        const root = ownRootOf(ctx.snapshot);
        if (root === null)
            return no('no-community');
        // everything handed in is read now, before anything waits
        const reads = records.map((x) => read(x));
        const copies = envelopes.map(envelopeCopy);
        const S = ctx.crypto.subtle;
        const outR = [];
        for (const x of reads) {
            if (x.form === 'unsupported') {
                outR.push({ kind: 'open', key: 'raw:' + await digestBytes(te.encode(x.raw), S), raw: x.raw, v: x.v });
                continue;
            }
            if (x.form !== 'ok') {
                outR.push({ kind: 'invalid', why: x.form });
                continue;
            }
            const { id, fault } = await standsAlone(root, x, S);
            outR.push(fault !== null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v });
        }
        const outE = [];
        for (const e of copies) {
            if (e === null) {
                outE.push({ kind: 'invalid', why: 'malformed' });
                continue;
            }
            let canonical;
            try {
                canonical = jcs(e);
            }
            catch {
                outE.push({ kind: 'invalid', why: 'malformed' });
                continue;
            }
            const bytes = bytesOf(canonical);
            if (bytes > OWN_LIMITS.envelopeBytes) {
                outE.push({ kind: 'invalid', why: 'oversize' });
                continue;
            }
            outE.push({ kind: 'ok', hash: await envelopeHash(e, S), envelope: e, bytes });
        }
        return { records: outR, envelopes: outE };
    },
    apply(state, prepared, _input, when) {
        const p = prepared.value;
        if (p.ok === false)
            return p;
        const { records: inR, envelopes: inE } = p;
        const own = state.own;
        // 1 — the stock takes what stands and fits; nothing leaves it
        const records = { ...own.records };
        const size = (open) => {
            const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open);
            return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) };
        };
        const detail = { records: [], envelopes: [] };
        for (const r of inR) {
            if (r.kind === 'invalid') {
                detail.records.push({ outcome: 'invalid', why: r.why });
                continue;
            }
            if (Object.hasOwn(records, r.key)) {
                detail.records.push({ outcome: 'duplicate', key: r.key });
                continue;
            }
            const open = r.kind === 'open';
            const now = size(open);
            const [maxN, maxB] = open ? [OWN_LIMITS.open, OWN_LIMITS.openBytes] : [OWN_LIMITS.records, OWN_LIMITS.recordsBytes];
            if (now.n >= maxN) {
                detail.records.push({ outcome: 'full', limit: open ? 'open' : 'records' });
                continue;
            }
            if (now.bytes + bytesOf(r.raw) > maxB) {
                detail.records.push({ outcome: 'full', limit: open ? 'openBytes' : 'recordsBytes' });
                continue;
            }
            records[r.key] = { raw: r.raw, v: r.v, at: when };
            detail.records.push({ outcome: 'kept', key: r.key });
        }
        const envelopes = { ...own.envelopes };
        let envBytes = Object.values(envelopes).reduce((a, e) => a + bytesOf(jcs(e.envelope)), 0);
        for (const e of inE) {
            if (e.kind === 'invalid') {
                detail.envelopes.push({ outcome: 'invalid', why: e.why });
                continue;
            }
            if (Object.hasOwn(envelopes, e.hash)) {
                detail.envelopes.push({ outcome: 'duplicate', key: e.hash });
                continue;
            }
            if (Object.keys(envelopes).length >= OWN_LIMITS.envelopes) {
                detail.envelopes.push({ outcome: 'full', limit: 'envelopes' });
                continue;
            }
            if (envBytes + e.bytes > OWN_LIMITS.envelopesBytes) {
                detail.envelopes.push({ outcome: 'full', limit: 'envelopesBytes' });
                continue;
            }
            envelopes[e.hash] = { envelope: e.envelope, at: when };
            envBytes += e.bytes;
            detail.envelopes.push({ outcome: 'kept', key: e.hash });
        }
        // 2 — how the records stand to each other now: the whole stock, anew
        const standing = standingOf(records);
        const { sent } = relate(standing);
        const assigned = new Map(sent.map((s) => [s.id, s]));
        // 3 — an adoption whose ground is gone is withdrawn: every document a stored sent record
        // names that no assigned record names any more, where an adopted item stands for it
        const named = new Set(sent.map((s) => s.body.digest));
        const unadopt = [];
        const events = [];
        for (const [id, r] of standing) {
            if (r.kind !== 'message.sent' || assigned.has(id))
                continue;
            const d = r.body.digest;
            if (named.has(d) || unadopt.includes(d))
                continue;
            if (Object.hasOwn(state.outbox, d) && state.outbox[d].adopted === true && records[id].filed !== undefined) {
                unadopt.push(d);
                events.push({ type: 'own.assignment', digest: d, record: id, assigned: false });
            }
        }
        // 4 — a document assigned to an act, with its envelope there, is adopted: once
        const adopted = [];
        for (const s of sent) {
            if (records[s.id].filed !== undefined)
                continue;
            const env = Object.hasOwn(envelopes, s.body.envelope) ? envelopes[s.body.envelope].envelope : undefined;
            if (env === undefined || env.rkid !== s.body.keyAgreement)
                continue;
            const a = adoptable(state, { contactId: s.body.contactId, digest: s.body.digest, threadId: s.body.threadId, rkid: s.body.rkid, envelope: env, expiresAt: s.body.expiresAt }, when);
            if (!a.ok || !('draft' in a))
                continue;
            adopted.push(a.draft);
            records[s.id] = { ...records[s.id], filed: when };
            events.push({ type: 'own.assignment', digest: s.body.digest, record: s.id, assigned: true });
        }
        const changed = Object.keys(records).length !== Object.keys(own.records).length || Object.keys(envelopes).length !== Object.keys(own.envelopes).length || adopted.length > 0;
        return {
            state: changed ? { ...state, own: { ...own, records, envelopes } } : state,
            ...(adopted.length ? { adopted } : {}), ...(unadopt.length ? { unadopt } : {}), ...(events.length ? { events } : {}),
            detail,
        };
    },
};
/** A verified acknowledgement of the counterpart for a document a stored
 *  sent record names is kept as a fact (run by the engine for every
 *  accepted acknowledgement, in its transaction). */
function keepAck(state, doc, arrival) {
    if (doc.type !== ACK_TYPE)
        return state;
    const given = doc.payload?.ref;
    const ref = toU(given) ?? (typeof given === 'string' ? given : null);
    if (ref === null || Object.hasOwn(state.own.acks, arrival.digest) || Object.keys(state.own.acks).length >= OWN_LIMITS.acks)
        return state;
    const names = [...standingOf(state.own.records).values()].some((r) => r.kind === 'message.sent' && r.body.digest === ref);
    if (!names)
        return state;
    return { ...state, own: { ...state.own, acks: { ...state.own.acks, [arrival.digest]: { ref, threadId: arrival.threadId, rkid: arrival.rkid, issuer: String(doc.issuer), at: arrival.when } } } };
}
export function ownSentView(state) {
    const standing = standingOf(state.own.records);
    const { verdicts, devices } = relate(standing);
    const acked = new Set(Object.values(state.own.acks).map((a) => a.ref));
    const standsOf = (v) => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground';
    const sent = [];
    for (const [id, r] of standing) {
        if (r.kind !== 'message.sent')
            continue;
        const v = verdicts.get(id);
        const item = Object.hasOwn(state.outbox, r.body.digest) && state.outbox[r.body.digest].adopted === true ? state.outbox[r.body.digest] : undefined;
        sent.push({
            record: id, device: r.signer, act: r.body.act, contactId: r.body.contactId, digest: r.body.digest,
            stands: standsOf(v), ...('why' in v ? { why: v.why } : {}),
            envelope: Object.hasOwn(state.own.envelopes, r.body.envelope),
            status: item ? triasOf(item) : null,
            acknowledged: acked.has(r.body.digest),
        });
    }
    sent.sort((a, b) => (a.record < b.record ? -1 : a.record > b.record ? 1 : 0));
    return {
        devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admit: d.admit })).sort((a, b) => (a.device < b.device ? -1 : 1)),
        sent,
        unread: Object.keys(state.own.records).filter((k) => k.startsWith('raw:')).length,
    };
}
/** The own devices' module createHolder registers. */
export function ownModule() {
    return Object.freeze({
        name: 'own',
        commands: Object.freeze({ [OWN_COMMANDS.take]: takeDef }),
        accepted: keepAck,
    });
}
