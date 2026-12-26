// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
import { leaving } from '../tick-room.js';
import { triasOf } from '../state.js';
import { jcs } from '../core.js';
import { digestBytes } from '../crypto.js';
import { sentChannel } from '../message/holder.js';
import { OWN_LOG, OWN_LOG_FAMILY, OWN_RECORD_BOUND, envelopeHash, read, relate, standsAlone } from '../own-log/record.js';
import { ownRootOf } from '../own-log/root.js';
export const OWN_COMMANDS = Object.freeze({ take: 'own.take' });
/** The stock's limits. `open`: pieces kept unchecked (of a version the
 *  library that took them did not read). `pending`: sent records whose admission is not in the stock.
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
/** The limits of the acknowledgement facts, each of one own receive key
 *  id (the channel a fact arrived on). `waiting`: facts alive that no sent
 *  record names on that channel; `waitMs`: how long such a fact waits for
 *  its record. `perDocument`: facts alive of one document a sent record
 *  names on that channel. */
export const ACK_LIMITS = Object.freeze({ waiting: 8, perDocument: 8, waitMs: 30 * 24 * 60 * 60 * 1000 });
const te = new TextEncoder();
const bytesOf = (s) => te.encode(s).length;
const no = (code) => ({ ok: false, code });
/** What `takeOwn` hands the engine: every piece copied by itself, once and
 *  now, so that one piece that cannot be written canonically (or a hole in
 *  the list) is that piece's fault alone; and nothing of a call that hands
 *  in more than a call takes is read at all. Synchronous. */
export function boundPieces(pieces) {
    const p = pieces;
    if (p === null || typeof p !== 'object')
        throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}');
    // both lists and their lengths first, each read once: nothing of a piece is read before both
    // counts are known to fit, and no more places are read than were counted then
    const lists = [];
    for (const x of [p.records, p.envelopes]) {
        if (x === undefined) {
            lists.push({ list: [], n: 0 });
            continue;
        }
        if (!Array.isArray(x))
            throw new TypeError('takeOwn needs {records?: unknown[], envelopes?: unknown[]}');
        lists.push({ list: x, n: x.length });
    }
    if (lists.some((l) => l.n > OWN_LIMITS.perCall))
        return 'own-too-many';
    const copy = ({ list, n }) => {
        const out = [];
        // (each piece is read from the list once)
        for (let i = 0; i < n; i++) {
            try {
                const piece = list[i];
                out.push(JSON.parse(jcs(piece === undefined ? null : piece)));
            }
            catch {
                out.push(null);
            }
        }
        return out;
    };
    return { records: copy(lists[0]), envelopes: copy(lists[1]) };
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
/** The version of an original kept unchecked, or null where the text is
 *  none: canonical JSON within the bound of a record, naming a version of
 *  the profile's family other than 0.1 (a library that reads only 0.1 keeps
 *  exactly these). Says nothing of whether this library reads the version:
 *  the one reading of an unchecked piece, for the stock and for the codec
 *  of every version. Never throws. */
export function uncheckedVersionOf(raw) {
    try {
        const x = JSON.parse(raw);
        if (x === null || typeof x !== 'object' || Array.isArray(x) || jcs(x) !== raw || bytesOf(raw) > OWN_RECORD_BOUND)
            return null;
        const v = x.v;
        return typeof v === 'string' && OWN_LOG_FAMILY.test(v) && v !== OWN_LOG ? v : null;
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
const readings = new WeakMap();
const nameKey = (digest, rkid) => jcs([digest, rkid]);
function readingOf(records) {
    const known = readings.get(records);
    if (known !== undefined)
        return known;
    const standing = standingOf(records);
    const names = new Map();
    let admitted = false;
    for (const [key, r] of standing) {
        if (r.kind === 'device.admit')
            admitted = true;
        if (r.kind !== 'message.sent')
            continue;
        const k = nameKey(r.body.digest, r.body.rkid), at = records[key].at, was = names.get(k);
        if (was === undefined || at < was)
            names.set(k, at);
    }
    const reading = { standing, rel: relate(standing), names, admitted };
    readings.set(records, reading);
    return reading;
}
/** The bindings of a state, by document digest: a pure function of the
 *  stock and of the channels the holder holds. A document is bound where
 *  one statement is assigned to it (own-log `relate`), its envelope is in
 *  the stock under the hash the record names and sealed to the key it
 *  names, and the channel is one of the holder's (message `sentChannel`).
 *  A document adopted before codec 13 (`legacy`) is bound to no record.
 *  The one rule for the view and the events. */
export function ownBindings(state) {
    const own = state.own;
    const out = new Map();
    for (const s of readingOf(own.records).rel.sent) {
        const b = s.body;
        if (own.legacy.includes(b.digest))
            continue;
        const env = Object.hasOwn(own.envelopes, b.envelope) ? own.envelopes[b.envelope].envelope : undefined;
        if (env === undefined || env.rkid !== b.keyAgreement)
            continue;
        const ch = sentChannel(state, { contactId: b.contactId, threadId: b.threadId, rkid: b.rkid, envelope: env });
        if (!ch.ok)
            continue;
        // (the reading is remembered: what leaves here is a copy, never one of its lists)
        out.set(b.digest, { device: s.device, act: b.act, records: [...s.records], contactId: ch.contactId, threadId: b.threadId, rkid: b.rkid, keyAgreement: b.keyAgreement, envelope: env, expiresAt: b.expiresAt });
    }
    return out;
}
/** The key a fact is kept under: what it was judged on. */
export const ackFactKey = (f) => jcs([f.ref, f.threadId, f.rkid, f.keyAgreement, f.issuer]);
/** A fact a sent record names in time, on the channel it arrived on: it stays, and it counts. */
const named = (f, names) => {
    const at = names.get(nameKey(f.ref, f.rkid));
    return at !== undefined && at <= f.at + ACK_LIMITS.waitMs;
};
/** A fact no record names in time, still waiting for one at `when`. */
const waiting = (f, names, when) => !named(f, names) && f.at + ACK_LIMITS.waitMs >= when;
/** Whether a fact is alive at `when` in a stock (the header): the one rule
 *  for the view, the limits, retention and the invariants. */
export const ackAlive = (own, f, when) => {
    const { names } = readingOf(own.records);
    return named(f, names) || waiting(f, names, when);
};
/** The acknowledgements of documents this holder has no outbox item of
 *  (engine.ts ElsewhereAcks). */
const elsewhere = {
    admits(state, ref) {
        // (an admission that stands by itself, however it stands among the others: records never leave, so this never turns back)
        return !state.own.legacy.includes(ref) && readingOf(state.own.records).admitted;
    },
    keep(state, fact, when) {
        const own = state.own;
        const { names } = readingOf(own.records);
        const key = ackFactKey(fact);
        const now = { ref: fact.ref, threadId: fact.threadId, rkid: fact.rkid, issuer: fact.issuer, keyAgreement: fact.keyAgreement, at: when };
        const held = Object.hasOwn(own.acks, key) ? own.acks[key] : undefined;
        // judged on the same as one that is alive: the same fact, now of this time
        if (held === undefined || !(named(held, names) || waiting(held, names, when))) {
            // a new one: both limits are of the channel it arrived on, so no other counterpart's
            // acknowledgements take its room; and since at most `waiting` wait on a channel, no more
            // than that become named at once when their record comes
            const alive = Object.values(own.acks).filter((f) => f.rkid === fact.rkid && (named(f, names) || waiting(f, names, when)));
            const full = named(now, names)
                ? alive.filter((f) => f.ref === fact.ref && named(f, names)).length >= ACK_LIMITS.perDocument
                : alive.filter((f) => !named(f, names)).length >= ACK_LIMITS.waiting;
            if (full)
                return 'full';
        }
        return { state: { ...state, own: { ...own, acks: { ...own.acks, [key]: now } } } };
    },
};
/** tick: the facts that are not alive go (the header). */
function retainAcks(state, when, room) {
    const { names } = readingOf(state.own.records);
    const acks = leaving(state.own.acks, ['own', 'acks'], 'ownAck', (f) => !named(f, names) && !waiting(f, names, when), room);
    return acks === state.own.acks ? state : { ...state, own: { ...state.own, acks } };
}
function ackDeadlines(state) {
    const { names } = readingOf(state.own.records);
    return Object.values(state.own.acks).filter((f) => !named(f, names)).map((f) => f.at + ACK_LIMITS.waitMs + 1);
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
            outR.push(fault?.status === 'unchecked' ? { kind: 'unchecked' } : fault != null ? { kind: 'invalid', why: fault.why } : { kind: 'standing', key: id, raw: x.raw, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null });
        }
        // what the stock holds unchecked and this library reads, by key: checked now
        const reread = [];
        for (const [key, s] of Object.entries(ctx.snapshot.own.records).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (!key.startsWith('raw:'))
                continue;
            let x;
            try {
                x = read(JSON.parse(s.raw));
            }
            catch {
                x = { form: 'malformed' };
            }
            if (x.form === 'unsupported')
                continue;
            if (x.form !== 'ok' || x.raw !== s.raw) {
                reread.push({ raw: key, text: s.raw, kind: 'invalid', why: x.form === 'ok' ? 'malformed' : x.form });
                continue;
            }
            const { id, fault } = await standsAlone(root, x, S);
            reread.push(fault?.status === 'unchecked' ? { raw: key, text: s.raw, kind: 'unchecked' }
                : fault != null ? { raw: key, text: s.raw, kind: 'invalid', why: fault.why }
                    : { raw: key, text: s.raw, kind: 'standing', key: id, v: x.record.v, admit: x.record.kind === 'device.admit', parent: x.record.parents[0] ?? null });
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
        return { records: outR, envelopes: outE, reread };
    },
    apply(state, prepared, _input, when) {
        const p = prepared.value;
        if (p.ok === false)
            return p;
        const { records: inR, envelopes: inE, reread: inU } = p;
        const own = state.own;
        // 1 — the stock takes what stands and fits. What it held unchecked and now reads comes first,
        // by key, then what is handed in; of both the admissions before the sent records: a sent
        // record that comes with its admission is not one that waits for it
        const records = { ...own.records };
        let touched = false;
        const sizes = (open) => {
            const of = Object.entries(records).filter(([k]) => k.startsWith('raw:') === open);
            return { n: of.length, bytes: of.reduce((a, [, s]) => a + bytesOf(s.raw), 0) };
        };
        const pending = () => [...standingOf(records)].filter(([, r]) => r.kind === 'message.sent' && !Object.hasOwn(records, r.parents[0])).length;
        /** the limit a record does not fit, or null */
        const noRoom = (open, raw, waits) => {
            const now = sizes(open);
            if (now.n >= (open ? OWN_LIMITS.open : OWN_LIMITS.records))
                return open ? 'open' : 'records';
            if (now.bytes + bytesOf(raw) > (open ? OWN_LIMITS.openBytes : OWN_LIMITS.recordsBytes))
                return open ? 'openBytes' : 'recordsBytes';
            return waits && pending() >= OWN_LIMITS.pending ? 'pending' : null;
        };
        const detail = { records: new Array(inR.length), envelopes: [], reread: [] };
        const rereadAt = new Map();
        const admitOf = (x) => Number(x.admit === true);
        const turns = [
            ...inU.map((u, i) => ({ from: 'stock', i, admit: admitOf(u) })),
            ...inR.map((r, i) => ({ from: 'call', i, admit: admitOf(r) })),
        ];
        turns.sort((a, b) => b.admit - a.admit || Number(a.from === 'call') - Number(b.from === 'call') || a.i - b.i);
        for (const t of turns) {
            if (t.from === 'stock') {
                const u = inU[t.i];
                // (prepared against the snapshot this is applied to; a piece that is not there as it was read is not touched)
                if (!Object.hasOwn(records, u.raw) || records[u.raw].raw !== u.text)
                    continue;
                if (u.kind === 'unchecked') {
                    rereadAt.set(t.i, { raw: u.raw, outcome: 'unchecked' });
                    continue;
                }
                if (u.kind === 'invalid') {
                    delete records[u.raw];
                    touched = true;
                    rereadAt.set(t.i, { raw: u.raw, outcome: 'invalid', why: u.why });
                    continue;
                }
                if (Object.hasOwn(records, u.key)) {
                    delete records[u.raw];
                    touched = true;
                    rereadAt.set(t.i, { raw: u.raw, outcome: 'duplicate', key: u.key });
                    continue;
                }
                const limit = noRoom(false, u.text, !u.admit && u.parent !== null && !Object.hasOwn(records, u.parent));
                if (limit !== null) {
                    rereadAt.set(t.i, { raw: u.raw, outcome: 'full', limit });
                    continue;
                }
                delete records[u.raw];
                records[u.key] = { raw: u.text, v: u.v, at: when };
                touched = true;
                rereadAt.set(t.i, { raw: u.raw, outcome: 'kept', key: u.key });
                continue;
            }
            const i = t.i, r = inR[i];
            if (r.kind === 'invalid') {
                detail.records[i] = { outcome: 'invalid', why: r.why };
                continue;
            }
            if (r.kind === 'unchecked') {
                detail.records[i] = { outcome: 'unchecked' };
                continue;
            }
            if (Object.hasOwn(records, r.key)) {
                detail.records[i] = { outcome: 'duplicate', key: r.key };
                continue;
            }
            const limit = noRoom(r.kind === 'open', r.raw, r.kind === 'standing' && !r.admit && r.parent !== null && !Object.hasOwn(records, r.parent));
            if (limit !== null) {
                detail.records[i] = { outcome: 'full', limit };
                continue;
            }
            records[r.key] = { raw: r.raw, v: r.v, at: when };
            touched = true;
            detail.records[i] = { outcome: 'kept', key: r.key };
        }
        detail.reread = [...rereadAt].sort(([a], [b]) => a - b).map(([, o]) => o);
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
            touched = true;
            envBytes += e.bytes;
            detail.envelopes.push({ outcome: 'kept', key: e.hash });
        }
        // (what this changes for an act is said by `changed` below, run by the engine on the commit)
        return { state: touched ? { ...state, own: { ...own, records, envelopes } } : state, detail };
    },
};
const standsOf = (v) => v.status === 'valid' ? 'assigned' : v.status === 'held' ? 'waiting' : v.status === 'conflict' ? 'contradicted' : 'without-ground';
export function ownSentView(state) {
    const { standing, rel: { verdicts, devices, acts }, names } = readingOf(state.own.records);
    const bindings = ownBindings(state);
    const facts = Object.values(state.own.acks).filter((f) => named(f, names));
    const sent = [];
    for (const a of acts) {
        const one = a.statements.find((st) => st.assigned);
        const grounded = a.statements.filter((st) => st.grounded.length > 0);
        const each = a.statements.flatMap((st) => st.records.map((id) => verdicts.get(id)));
        // the act: assigned by one statement; else contradicted where a statement is grounded; else
        // waiting where a record waits; else without a ground
        const verdict = grounded.some((st) => st.assigned) ? { status: 'valid' }
            : grounded.length > 0 ? verdicts.get(grounded[0].grounded[0])
                : each.find((v) => v.status === 'held') ?? each[0];
        const b = one?.body;
        const bind = b === undefined ? undefined : bindings.get(b.digest);
        const bound = bind !== undefined && bind.device === a.device && bind.act === a.act;
        // (the one order the header leaves out: a document of this holder's own outbox, delivered on that channel)
        const item = b !== undefined && Object.hasOwn(state.outbox, b.digest) ? state.outbox[b.digest] : undefined;
        const mine = item !== undefined && b !== undefined && item.adopted !== true && triasOf(item) === 'delivered' && item.threadId === b.threadId && item.recipient.rkid === b.rkid && item.recipient.keyAgreement === b.keyAgreement;
        sent.push({
            device: a.device, act: a.act,
            stands: standsOf(verdict), ...('why' in verdict ? { why: verdict.why } : {}),
            ...(b !== undefined ? { contactId: b.contactId, digest: b.digest, expiresAt: b.expiresAt } : {}),
            envelope: b !== undefined && Object.hasOwn(state.own.envelopes, b.envelope),
            bound,
            acknowledged: bound && (mine || facts.some((k) => k.ref === b.digest && k.threadId === bind.threadId && k.rkid === bind.rkid && k.keyAgreement === bind.keyAgreement)),
            // (the reading is remembered by the stock's records, and this answer is the caller's: every
            // object and list in it is made here, none is the reading's)
            statements: a.statements.map((st) => ({
                body: { ...st.body },
                envelope: Object.hasOwn(state.own.envelopes, st.body.envelope),
                records: st.records.map((id) => { const v = verdicts.get(id), r = standing.get(id); return { id, v: r.v, parent: r.parents[0], stands: standsOf(v), ...('why' in v ? { why: v.why } : {}) }; }),
            })),
        });
    }
    const unreadVersions = {};
    for (const [k, r] of Object.entries(state.own.records).sort(([x], [y]) => (x < y ? -1 : 1)))
        if (k.startsWith('raw:'))
            unreadVersions[r.v] = (unreadVersions[r.v] ?? 0) + 1;
    return {
        devices: Object.entries(devices).map(([device, d]) => ({ device, deviceId: d.deviceId, admits: [...d.admits] })).sort((x, y) => (x.device < y.device ? -1 : 1)),
        sent,
        legacy: state.own.legacy.map((digest) => ({ digest, status: Object.hasOwn(state.outbox, digest) && state.outbox[digest].adopted === true ? triasOf(state.outbox[digest]) : null })),
        unread: Object.keys(state.own.records).filter((k) => k.startsWith('raw:')).length,
        unreadVersions,
    };
}
/** What a commit changed for the acts the stock's sent records name: one
 *  event per act that is new to the view or stands, is bound or is
 *  acknowledged otherwise than before (run by the engine on every commit
 *  that changes the stock, the contacts or the relationships). A further
 *  record that says what one already said changes none of these and says
 *  nothing. Nothing of it is stored. */
function changed(before, after) {
    if (Object.keys(after.own.records).length === 0)
        return [];
    const key = (r) => jcs([r.device, r.act]);
    const was = new Map(ownSentView(before).sent.map((r) => [key(r), r]));
    const out = [];
    for (const now of ownSentView(after).sent) {
        const w = was.get(key(now));
        if (w !== undefined && w.stands === now.stands && w.bound === now.bound && w.acknowledged === now.acknowledged)
            continue;
        out.push({ type: 'own.assignment', device: now.device, act: now.act, ...(now.digest !== undefined ? { digest: now.digest } : {}), stands: now.stands, bound: now.bound, acknowledged: now.acknowledged });
    }
    return out;
}
/** The own devices' module createHolder registers. */
export function ownModule() {
    return Object.freeze({
        name: 'own',
        commands: Object.freeze({ [OWN_COMMANDS.take]: takeDef }),
        elsewhere,
        changed,
        retain: retainAcks,
        deadlines: ackDeadlines,
    });
}
void OWN_LOG;
