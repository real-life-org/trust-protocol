// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { triasOf } from '../state.js';
import { ACK_TYPE, ackProofForm } from '../ack.js';
import { jcs, toU } from '../core.js';
import { digestBytes } from '../crypto.js';
import { MESSAGE_TYPE } from '../message.js';
import { sentChannel } from '../message/holder.js';
import { OWN_LOG, envelopeHash, read, relate, standsAlone } from '../own-log/record.js';
import { ownRootOf } from '../own-log/root.js';
export const OWN_COMMANDS = Object.freeze({ take: 'own.take' });
/** The stock's limits. `open`: records of a version this library does not
 *  read. `pending`: sent records whose admission is not in the stock.
 *  `loose`: envelopes no sent record of the stock names. */
export const OWN_LIMITS = Object.freeze({
    records: 128, recordsBytes: 512 * 1024,
    open: 32, openBytes: 128 * 1024,
    pending: 32,
    envelopes: 32, envelopeBytes: 64 * 1024, envelopesBytes: 2 * 1024 * 1024,
    loose: 8,
    /** records, and envelopes, in one call */
    perCall: 64,
});
const te = new TextEncoder();
const bytesOf = (s) => te.encode(s).length;
const no = (code) => ({ ok: false, code });
/** What `takeOwn` hands the engine: every piece copied by itself, once and
 *  now, so that one piece that cannot be written canonically (or a hole in
 *  the list) is that piece's fault alone; and nothing of a call that hands
 *  in more than a call takes is read at all. Synchronous. */
export function boundPieces(pieces) {
    const p = pieces;
    const list = (x) => {
        if (x === undefined)
            return [];
        if (!Array.isArray(x))
            throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}');
        if (x.length > OWN_LIMITS.perCall)
            return 'own-too-many';
        const out = [];
        for (let i = 0; i < x.length; i++) {
            try {
                out.push(JSON.parse(jcs(x[i] === undefined ? null : x[i])));
            }
            catch {
                out.push(null);
            }
        }
        return out;
    };
    if (p === null || typeof p !== 'object')
        throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}');
    const records = list(p.records);
    if (records === 'own-too-many')
        return records;
    const envelopes = list(p.envelopes);
    if (envelopes === 'own-too-many')
        return envelopes;
    return { records, envelopes };
}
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
/** The version of a stored original of a version this library does not
 *  read, or null where the text is no such record in its canonical form. */
export function unreadVersionOf(raw) {
    try {
        const r = read(JSON.parse(raw));
        return r.form === 'unsupported' && r.raw === raw ? r.v : null;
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
/** The bindings of a state, by document digest: a pure function of the
 *  stock and of the channels the holder holds. A document is bound where
 *  one sent record is assigned to it (own-log `relate`), its envelope is in
 *  the stock under the hash the record names and sealed to the key it
 *  names, and the channel is one of the holder's (message `sentChannel`).
 *  The one rule for adopting, withdrawing, the view and the invariants. */
export function ownBindings(state, own = state.own) {
    const out = new Map();
    for (const s of relate(standingOf(own.records)).sent) {
        const b = s.body;
        const env = Object.hasOwn(own.envelopes, b.envelope) ? own.envelopes[b.envelope].envelope : undefined;
        if (env === undefined || env.rkid !== b.keyAgreement)
            continue;
        const ch = sentChannel(state, { contactId: b.contactId, threadId: b.threadId, rkid: b.rkid, envelope: env });
        if (!ch.ok)
            continue;
        out.set(b.digest, { record: s.id, contactId: ch.contactId, threadId: b.threadId, rkid: b.rkid, keyAgreement: b.keyAgreement, envelope: env, expiresAt: b.expiresAt });
    }
    return out;
}
/** Whether an adopted outbox item is the document of this binding, in every member. */
const itemIs = (it, b) => it.adopted === true && it.type === MESSAGE_TYPE && it.threadId === b.threadId && it.recipient.contactId === b.contactId && it.recipient.rkid === b.rkid && it.recipient.keyAgreement === b.keyAgreement
    && it.expiresAt === b.expiresAt && it.envelope.rkid === b.envelope.rkid && it.envelope.epk === b.envelope.epk && it.envelope.nonce === b.envelope.nonce && it.envelope.ciphertext === b.envelope.ciphertext;
/** Where a state's adoptions do not stand on their ground (the invariant
 *  of the stock; empty for every state the holder writes): an adopted item
 *  without its entry; an adopted item of a record that the stock does not
 *  bind to that record now, or binds otherwise. */
export function ownMisfits(state) {
    const out = [];
    const bindings = ownBindings(state);
    for (const [d, it] of Object.entries(state.outbox)) {
        if (it.adopted !== true)
            continue;
        const a = Object.hasOwn(state.own.adoptions, d) ? state.own.adoptions[d] : undefined;
        if (a === undefined) {
            out.push(`${d}: an adopted item without its entry in the stock`);
            continue;
        }
        if ('legacy' in a)
            continue;
        const b = bindings.get(d);
        if (b === undefined || b.record !== a.record || !itemIs(it, b))
            out.push(`${d}: an adopted item the stock does not bind to its record`);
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
            outR.push(fault !== null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null });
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
        // 1 — the stock takes what stands and fits; nothing leaves it. Admissions first: a sent
        // record handed in with its admission is not one that waits for it
        const records = { ...own.records };
        const sizes = (open) => {
            const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open);
            return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) };
        };
        const pending = () => [...standingOf(records)].filter(([, r]) => r.kind === 'message.sent' && !Object.hasOwn(records, r.parents[0])).length;
        const detail = { records: new Array(inR.length), envelopes: [] };
        const order = [...inR.keys()].sort((a, b) => Number(inR[b].admit === true) - Number(inR[a].admit === true) || a - b);
        for (const i of order) {
            const r = inR[i];
            if (r.kind === 'invalid') {
                detail.records[i] = { outcome: 'invalid', why: r.why };
                continue;
            }
            if (Object.hasOwn(records, r.key)) {
                detail.records[i] = { outcome: 'duplicate', key: r.key };
                continue;
            }
            const open = r.kind === 'open';
            const now = sizes(open);
            const [maxN, maxB] = open ? [OWN_LIMITS.open, OWN_LIMITS.openBytes] : [OWN_LIMITS.records, OWN_LIMITS.recordsBytes];
            if (now.n >= maxN) {
                detail.records[i] = { outcome: 'full', limit: open ? 'open' : 'records' };
                continue;
            }
            if (now.bytes + bytesOf(r.raw) > maxB) {
                detail.records[i] = { outcome: 'full', limit: open ? 'openBytes' : 'recordsBytes' };
                continue;
            }
            if (r.kind === 'standing' && !r.admit && r.parent !== null && !Object.hasOwn(records, r.parent) && pending() >= OWN_LIMITS.pending) {
                detail.records[i] = { outcome: 'full', limit: 'pending' };
                continue;
            }
            records[r.key] = { raw: r.raw, v: r.v, at: when };
            detail.records[i] = { outcome: 'kept', key: r.key };
        }
        const envelopes = { ...own.envelopes };
        let envBytes = Object.values(envelopes).reduce((a, e) => a + bytesOf(jcs(e.envelope)), 0);
        const namedHashes = () => new Set([...standingOf(records).values()].flatMap((r) => (r.kind === 'message.sent' ? [r.body.envelope] : [])));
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
            const named = namedHashes();
            if (!named.has(e.hash) && Object.keys(envelopes).filter((h) => !named.has(h)).length >= OWN_LIMITS.loose) {
                detail.envelopes.push({ outcome: 'full', limit: 'loose' });
                continue;
            }
            envelopes[e.hash] = { envelope: e.envelope, at: when };
            envBytes += e.bytes;
            detail.envelopes.push({ outcome: 'kept', key: e.hash });
        }
        // 2 — the adoptions are brought to what the stock binds now (the one rule: ownBindings)
        const stock = { ...own, records, envelopes };
        const bindings = ownBindings(state, stock);
        const adoptions = { ...own.adoptions };
        const unadopt = [];
        for (const [d, a] of Object.entries(own.adoptions)) {
            if ('legacy' in a)
                continue;
            const b = bindings.get(d);
            const it = Object.hasOwn(state.outbox, d) ? state.outbox[d] : undefined;
            // the entry stays while the same record grounds it, and its item, where there is one, is that binding's
            if (b !== undefined && b.record === a.record && (it === undefined || itemIs(it, b)))
                continue;
            delete adoptions[d];
            if (it !== undefined && it.adopted === true)
                unadopt.push(d);
        }
        const adopted = [];
        const events = [];
        for (const [d, b] of bindings) {
            // held or finished for this record, adopted before there was a stock, or a document of this holder's own
            if (Object.hasOwn(adoptions, d) || (Object.hasOwn(state.outbox, d) && !unadopt.includes(d)))
                continue;
            if (b.expiresAt <= when)
                continue;
            const acknowledged = Object.values(own.acks).some((k) => k.ref === d && k.threadId === b.threadId && k.rkid === b.rkid && k.keyAgreement === b.keyAgreement);
            adopted.push({
                digest: d, type: MESSAGE_TYPE, threadId: b.threadId, expiresAt: b.expiresAt,
                envelope: { rkid: b.envelope.rkid, epk: b.envelope.epk, nonce: b.envelope.nonce, ciphertext: b.envelope.ciphertext },
                recipient: { contactId: b.contactId, rkid: b.rkid, keyAgreement: b.keyAgreement },
                ...(acknowledged ? { acknowledged: true } : {}),
            });
            adoptions[d] = { record: b.record };
            if (acknowledged)
                events.push({ type: 'delivery.status', digest: d, threadId: b.threadId, status: 'delivered', late: false });
        }
        // 3 — what changed for a sent record is said: whether the stock assigns its document, and whether an item stands for it
        const standsBefore = standsNow(state, own, state.outbox, new Set()), standsAfter = standsNow(state, { ...stock, adoptions }, state.outbox, new Set(unadopt), new Set(adopted.map((x) => x.digest)));
        for (const [id, now] of standsAfter) {
            const was = standsBefore.get(id) ?? { digest: now.digest, assigned: false, adopted: false };
            if (was.assigned !== now.assigned || was.adopted !== now.adopted)
                events.push({ type: 'own.assignment', digest: now.digest, record: id, assigned: now.assigned, adopted: now.adopted });
        }
        const changed = Object.keys(records).length !== Object.keys(own.records).length || Object.keys(envelopes).length !== Object.keys(own.envelopes).length || jcs(adoptions) !== jcs(own.adoptions);
        return {
            state: changed ? { ...state, own: { ...own, records, envelopes, adoptions } } : state,
            ...(adopted.length ? { adopted } : {}), ...(unadopt.length ? { unadopt } : {}), ...(events.length ? { events } : {}),
            detail,
        };
    },
};
/** Per sent record of a stock: its document, whether the stock assigns it
 *  to an act, and whether an adopted item stands for it. */
function standsNow(state, own, outbox, gone, filed = new Set()) {
    const standing = standingOf(own.records);
    const assigned = new Set(relate(standing).sent.map((s) => s.id));
    const out = new Map();
    for (const [id, r] of standing) {
        if (r.kind !== 'message.sent')
            continue;
        const d = r.body.digest;
        const a = Object.hasOwn(own.adoptions, d) ? own.adoptions[d] : undefined;
        const mine = a !== undefined && 'record' in a && a.record === id;
        out.set(id, { digest: d, assigned: assigned.has(id), adopted: mine && (filed.has(d) || (Object.hasOwn(outbox, d) && outbox[d].adopted === true && !gone.has(d))) });
    }
    void state;
    return out;
}
/** A verified acknowledgement of the counterpart for a document this
 *  holder adopted from the stock is kept as a fact, with what it was
 *  judged on (run by the engine for every accepted acknowledgement, in its
 *  transaction, after the item is delivered). One fact per document,
 *  thread and channel: a further acknowledgement of the same says nothing
 *  new, so the facts are bounded by the bindings the stock ever had. */
function keepAck(state, doc, arrival) {
    if (doc.type !== ACK_TYPE)
        return state;
    const given = doc.payload?.ref;
    const ref = toU(given) ?? (typeof given === 'string' ? given : null);
    if (ref === null || !Object.hasOwn(state.outbox, ref) || !Object.hasOwn(state.own.adoptions, ref))
        return state;
    const it = state.outbox[ref], a = state.own.adoptions[ref];
    if (it.adopted !== true || 'legacy' in a || Object.hasOwn(state.own.acks, arrival.digest))
        return state;
    const same = Object.values(state.own.acks).some((k) => k.ref === ref && k.threadId === it.threadId && k.rkid === it.recipient.rkid && k.keyAgreement === it.recipient.keyAgreement);
    if (same)
        return state;
    const form = ackProofForm(doc);
    if (form === null)
        return state;
    const fact = { ref, threadId: it.threadId, rkid: it.recipient.rkid, issuer: String(doc.issuer), keyAgreement: it.recipient.keyAgreement, form, at: arrival.when, doc: JSON.parse(jcs(doc)) };
    return { ...state, own: { ...state.own, acks: { ...state.own.acks, [arrival.digest]: fact } } };
}
export function ownSentView(state) {
    const standing = standingOf(state.own.records);
    const { verdicts, devices } = relate(standing);
    const standsOf = (v) => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground';
    const sent = [];
    for (const [id, r] of standing) {
        if (r.kind !== 'message.sent')
            continue;
        const v = verdicts.get(id);
        const b = r.body;
        const a = Object.hasOwn(state.own.adoptions, b.digest) ? state.own.adoptions[b.digest] : undefined;
        const item = a !== undefined && 'record' in a && a.record === id && Object.hasOwn(state.outbox, b.digest) && state.outbox[b.digest].adopted === true ? state.outbox[b.digest] : undefined;
        sent.push({
            record: id, device: r.signer, act: b.act, contactId: b.contactId, digest: b.digest,
            stands: standsOf(v), ...('why' in v ? { why: v.why } : {}),
            envelope: Object.hasOwn(state.own.envelopes, b.envelope),
            status: item ? triasOf(item) : null,
            acknowledged: Object.values(state.own.acks).some((k) => k.ref === b.digest && k.threadId === b.threadId && k.rkid === b.rkid && k.keyAgreement === b.keyAgreement),
        });
    }
    sent.sort((x, y) => (x.record < y.record ? -1 : x.record > y.record ? 1 : 0));
    return {
        devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admit: d.admit })).sort((x, y) => (x.device < y.device ? -1 : 1)),
        sent,
        legacy: Object.entries(state.own.adoptions).filter(([, a]) => 'legacy' in a).map(([d]) => d).sort(),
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
void OWN_LOG;
