// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// own-log/record — EXPERIMENTAL. The private profile `x-own-log`, in its
// versions 0.1 and 0.2: two records the devices of one person keep for each
// other in the log of the person's own community, and how a set of them is
// judged.
//
//   device.admit   the founding member of the personal community admits a
//                  device: its key, its key for agreement, an id and the
//                  pairing attempt it came from. Signed by the founder's
//                  member anchor.
//   message.sent   a device says it sealed and handed out a message: the
//                  act, the contact, the document's digest, thread and
//                  channel, the hash of the envelope as handed out, its
//                  lifetime. Signed by the device's key; its one parent is
//                  the admission of that key.
//
// A record's id is the digest of the canonical bytes that are signed: every
// member but the signature. Those bytes hold the profile, the kind, the
// community and everything a holder derives an effect from, so nothing with
// an effect is outside the signature.
//
// Two versions, one reading. Version 0.2 says the same two things in another
// encoding: other member names (`type`, `community`, `prev`, `by`, `claims`,
// `proof`), other kind names (`admit`, `sent`), one member of the content
// under another name (`expiresAtMs`), and signed bytes that begin with the
// version and a line feed. So a record of 0.2 has other signed bytes and
// another id than a record of 0.1 that says the same. `read` takes either
// and gives one form (`OwnRecord`, in the names of 0.1, with the version it
// came in); everything after `read` works on that form. A record names its
// parent by the parent's id, whatever version the parent is of: the original
// is kept as it came, so an id never changes.
//
// Record, statement, act. What a record says, apart from its version, its
// parent and its signature, is its statement: for an admission the content,
// for a sent record the signing device and the content. Two records with
// the same statement say one thing twice (a device that completes a record
// again after it was updated writes it in the new version, and the old one
// may be on its way already). A sent record is grounded where its own parent
// is in the set and is an admission of its signing key that stands; a
// statement is grounded where one of its records is. The act is the signing
// device and the act's name: two grounded statements of one act contradict
// each other.
//
// What this is not. With one seed on every device (the identity's first
// stage) every device can derive every device key and the founder's: a
// signature here says which device a record is attributed to and binds its
// fields to each other; it proves no exclusive possession. The profile is
// private to the person's own devices, versioned, and no wire standard for
// groups; it differs from Replication §3.4.2 in that the writer is the
// device's key, bound to the member by the admission (the specification
// names the member anchor). Only the admission of a further device is
// built: the founder's own device needs none to read these records.
//
// `judge` is a pure function of the set it is given: the order of arrival
// decides nothing, and what does not stand by itself (a rendering with a
// signature that does not hold) takes nothing from one that does. Where two
// statements contradict each other neither has an effect, and all their
// records stay as they are: two admissions of one device id or of one key
// with other content; two grounded statements of one device for one act;
// and, a rule of this profile's own, two grounded statements for one
// document, whichever admitted devices signed them and whether or not an
// envelope is at hand (with one seed on every device a second claim to a
// document is a fault somewhere, and nothing here can say where). The rule
// of the document runs over every grounded statement, those of a
// contradicted act included.
//
// What is judged is the set handed in, and nothing is remembered: a caller
// that hands in less than it holds gets the judgement of less. The whole
// stock goes in every time.
import { jcs } from '../core.js';
import { base58, digestBytes, edRawOfAnchor, fromBase58 } from '../crypto.js';
export const OWN_LOG = 'x-own-log/0.1';
export const OWN_LOG_2 = 'x-own-log/0.2';
/** the versions `read` reads */
export const OWN_LOG_VERSIONS = Object.freeze([OWN_LOG, OWN_LOG_2]);
/** the family of this profile's versions: another version of it is not supported, anything else is malformed */
export const OWN_LOG_FAMILY = /^x-own-log\/\d+\.\d+$/;
/** the bytes a record may have in its canonical form, signature included (UTF-8, as JCS writes it) */
export const OWN_RECORD_BOUND = 4096;
const te = new TextEncoder();
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const keysAre = (x, ...ks) => Object.keys(x).sort().join(',') === [...ks].sort().join(',');
const text = (x, max = 256) => typeof x === 'string' && x.length > 0 && x.length <= max;
const DIGEST = /^u[A-Za-z0-9_-]{20,128}$/;
const ID = /^own:u[A-Za-z0-9_-]{20,128}$/;
const digest = (x) => typeof x === 'string' && DIGEST.test(x);
const KIND_2 = { 'device.admit': 'admit', 'message.sent': 'sent' };
/** A record of 0.2 on the wire, without its proof, from the read form. */
const wire2 = (r) => {
    const claims = { ...r.body };
    if (r.kind === 'message.sent') {
        claims.expiresAtMs = claims.expiresAt;
        delete claims.expiresAt;
    }
    return { v: OWN_LOG_2, type: KIND_2[r.kind], community: r.group, prev: r.parents, by: r.signer, claims };
};
/** A signed record as it travels, from the read form. */
export const wireOf = (r) => (r.v === OWN_LOG_2 ? { ...wire2(r), proof: r.sig } : r);
/** The read form of a record of 0.2 on the wire, unchecked (`read` checks). */
const fromWire2 = (c) => {
    const claims = isObj(c.claims) ? { ...c.claims } : c.claims;
    if (c.type === 'sent' && isObj(claims)) {
        // (a content under the name of 0.1 is none of 0.2)
        if (Object.hasOwn(claims, 'expiresAt'))
            return { v: c.v, kind: null };
        claims.expiresAt = claims.expiresAtMs;
        delete claims.expiresAtMs;
    }
    return { v: c.v, kind: c.type === 'admit' ? 'device.admit' : c.type === 'sent' ? 'message.sent' : null, group: c.community, parents: c.prev, signer: c.by, body: claims, sig: c.proof };
};
/** A draft or a record in the read form, from a draft, a read record or a record on the wire. */
const readFormOf = (r) => (r.v === OWN_LOG_2 && Object.hasOwn(r, 'claims') ? fromWire2(r) : r);
/** The canonical bytes that are signed and named by the id: the record
 *  without its signature, in the encoding of its version. */
export const signingInput = (x) => {
    const r = readFormOf(x);
    if (r.v === OWN_LOG_2)
        return te.encode(OWN_LOG_2 + '\n' + jcs(wire2(r)));
    const { v, kind, group, parents, signer, body } = r;
    return te.encode(jcs({ v, kind, group, parents, signer, body }));
};
/** A record's id. */
export const recordId = async (r, subtle) => { const bytes = signingInput(r); return 'own:' + await digestBytes(bytes, subtle); };
/** Signs a record with the capability of its signer (a KeyProvider's
 *  `sign` under the signer's label), in the version the draft names. The
 *  draft is in the read form; what comes back is the record as it travels. */
export async function signRecord(r, sign) {
    // read before anything waits, with a signature of the right length in its
    // place: what is signed is the copy, and what comes back is what `read` takes
    const draft = read(wireOf({ ...r, sig: 'z' + '1'.repeat(64) }));
    if (draft.form !== 'ok')
        throw new TypeError(`own-log: not a record of ${String(r?.v)} (${draft.form})`);
    const sig = await sign(draft.bytes);
    if (!(sig instanceof Uint8Array) || sig.length !== 64)
        throw new TypeError('own-log: the signer gave no Ed25519 signature');
    const signed = wireOf({ ...draft.record, sig: 'z' + base58(new Uint8Array(sig)) });
    const done = read(signed);
    if (done.form !== 'ok')
        throw new TypeError(`own-log: the signed record is not one (${done.form})`);
    return signed;
}
/** The hash of an envelope as it was handed out: over its four members, canonically. */
export const envelopeHash = async (e, subtle) => digestBytes(te.encode(jcs({ rkid: e.rkid, epk: e.epk, nonce: e.nonce, ciphertext: e.ciphertext })), subtle);
/** Reads something handed in as a record, once, for everything that
 *  follows: a copy of it in the read form, checked against the closed form
 *  of its version, with the canonical bytes that are signed. What cannot be written canonically, or
 *  is larger than the bound in its canonical form with its signature, is
 *  not a record. Synchronous: nothing of the caller's is read after this
 *  returns. Never throws. The one way in, for `judge` and for `signRecord`. */
export function read(x) {
    try {
        // the copy first, through the canonical form: what cannot be written so
        // (a lone surrogate, a number that is none) ends here, and everything
        // below, the version included, is read from the copy alone
        const whole = jcs(x);
        const outer = JSON.parse(whole);
        if (!isObj(outer) || typeof outer.v !== 'string')
            return { form: 'malformed' };
        if (outer.v !== OWN_LOG && outer.v !== OWN_LOG_2) {
            if (!OWN_LOG_FAMILY.test(outer.v))
                return { form: 'malformed' };
            return te.encode(whole).length > OWN_RECORD_BOUND ? { form: 'oversize' } : { form: 'unsupported', v: outer.v, raw: whole };
        }
        // the closed form of the version, then one form for both
        let c;
        if (outer.v === OWN_LOG_2) {
            if (!keysAre(outer, 'v', 'type', 'community', 'prev', 'by', 'claims', 'proof'))
                return { form: 'malformed' };
            c = fromWire2(outer);
        }
        else {
            if (!keysAre(outer, 'v', 'kind', 'group', 'parents', 'signer', 'body', 'sig'))
                return { form: 'malformed' };
            c = outer;
        }
        if (!digest(c.group) || !text(c.signer) || edRawOfAnchor(c.signer) === null || !text(c.sig, 128) || !isObj(c.body))
            return { form: 'malformed' };
        if (!Array.isArray(c.parents) || c.parents.length > 1 || !c.parents.every((p) => typeof p === 'string' && ID.test(p)))
            return { form: 'malformed' };
        const b = c.body;
        if (c.kind === 'device.admit') {
            if (c.parents.length !== 0 || !keysAre(b, 'device', 'keyAgreement', 'deviceId', 'attempt'))
                return { form: 'malformed' };
            if (!text(b.device) || edRawOfAnchor(b.device) === null || !text(b.keyAgreement) || !text(b.deviceId, 64) || !text(b.attempt, 64))
                return { form: 'malformed' };
        }
        else if (c.kind === 'message.sent') {
            if (c.parents.length !== 1 || !keysAre(b, 'act', 'contactId', 'digest', 'threadId', 'rkid', 'keyAgreement', 'envelope', 'expiresAt', 'mid', 'sentAt', 'text'))
                return { form: 'malformed' };
            if (!text(b.act, 128) || !text(b.contactId) || !digest(b.digest) || !text(b.threadId, 64) || !text(b.rkid) || !text(b.keyAgreement) || !digest(b.envelope) || !Number.isSafeInteger(b.expiresAt) || b.expiresAt < 0 || !text(b.mid, 64) || !text(b.sentAt, 40) || !digest(b.text))
                return { form: 'malformed' };
        }
        else
            return { form: 'malformed' };
        if (te.encode(whole).length > OWN_RECORD_BOUND)
            return { form: 'oversize' };
        const record = c;
        return { form: 'ok', record, bytes: signingInput(record), raw: whole };
    }
    catch {
        return { form: 'malformed' };
    }
}
/** The form alone (`read`). */
export const formOf = (x) => read(x).form;
/** Whether the signature holds; null where that could not be found out
 *  (the verification itself failed: nothing is known of the record). */
async function signatureHolds(r, bytes, subtle) {
    let raw, sig;
    try {
        raw = edRawOfAnchor(r.signer);
        sig = r.sig[0] === 'z' ? fromBase58(r.sig.slice(1)) : null;
        if (!raw || !sig || sig.length !== 64 || 'z' + base58(sig) !== r.sig)
            return false;
    }
    catch {
        return false;
    }
    try {
        const key = await subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
        return await subtle.verify({ name: 'Ed25519' }, key, sig, bytes);
    }
    catch {
        return null;
    }
}
/** Whether one record stands by itself against the root: its community,
 *  its signature, and who may sign an admission. Its id, and the fault or
 *  null. The fault is `unchecked` where the signature could not be verified
 *  at all: nothing is known of the record then, it neither stands nor is it
 *  shown to be none, and every caller says so (the one answer for a piece
 *  handed in, a piece read again and `judge`). What stands by itself is
 *  what a stock keeps; how the records of a stock stand to each other is
 *  `relate`. */
export async function standsAlone(root, x, subtle = globalThis.crypto.subtle) {
    const group = String(root?.group), founder = String(root?.founder);
    const r = x.record;
    const id = 'own:' + await digestBytes(x.bytes, subtle);
    if (r.group !== group)
        return { id, fault: { status: 'invalid', why: 'other-group' } };
    const holds = await signatureHolds(r, x.bytes, subtle);
    if (holds !== true)
        return { id, fault: holds === null ? { status: 'unchecked' } : { status: 'invalid', why: 'signature' } };
    return { id, fault: r.kind === 'device.admit' && r.signer !== founder ? { status: 'invalid', why: 'not-the-founder' } : null };
}
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** How the records of a stock stand to each other: every one of them
 *  stands by itself (`standsAlone`), by its id, in the read form.
 *  Synchronous and pure: a function of the set, whatever versions its
 *  records came in. */
export function relate(standing) {
    const verdicts = new Map();
    for (const id of standing.keys())
        verdicts.set(id, { status: 'valid' });
    // admissions: the records with one content are one admission. One admission per device id and
    // per device key, or none of them
    const admissions = new Map();
    for (const [id, r] of standing) {
        if (r.kind !== 'device.admit')
            continue;
        const k = jcs(r.body), a = admissions.get(k);
        if (a === undefined)
            admissions.set(k, { body: r.body, ids: [id] });
        else
            a.ids.push(id);
    }
    const devices = {};
    for (const [k, a] of admissions) {
        if ([...admissions].some(([other, o]) => other !== k && (o.body.deviceId === a.body.deviceId || o.body.device === a.body.device))) {
            for (const id of a.ids)
                verdicts.set(id, { status: 'conflict', why: 'device' });
            continue;
        }
        devices[a.body.device] = { admits: [...a.ids].sort(cmp), deviceId: a.body.deviceId, keyAgreement: a.body.keyAgreement };
    }
    // sent records, each by its own parent: an admission of the signing key that stands. The records
    // with one signer and one content are one statement
    const statements = new Map();
    for (const [id, r] of standing) {
        if (r.kind !== 'message.sent')
            continue;
        const k = jcs([r.signer, r.body]);
        let st = statements.get(k);
        if (st === undefined)
            statements.set(k, st = { device: r.signer, body: r.body, records: [], grounded: [], assigned: false });
        st.records.push(id);
        const parent = r.parents[0];
        if (!standing.has(parent)) {
            verdicts.set(id, { status: 'held', why: 'missing-parent' });
            continue;
        }
        if (!Object.hasOwn(devices, r.signer) || !devices[r.signer].admits.includes(parent)) {
            verdicts.set(id, { status: 'invalid', why: 'unbound-writer' });
            continue;
        }
        st.grounded.push(id);
    }
    // one grounded statement per act of a device, and one per document, or none of them: the rule
    // of the document over every grounded statement, those of a contradicted act included
    const grounded = [...statements.values()].filter((st) => st.grounded.length > 0);
    const sent = [];
    for (const st of statements.values()) {
        st.records.sort(cmp);
        st.grounded.sort(cmp);
    }
    for (const st of grounded) {
        const act = grounded.some((o) => o !== st && o.device === st.device && o.body.act === st.body.act);
        const doc = grounded.some((o) => o !== st && o.body.digest === st.body.digest);
        if (act || doc) {
            for (const id of st.grounded)
                verdicts.set(id, { status: 'conflict', why: act ? 'act' : 'document' });
            continue;
        }
        st.assigned = true;
        sent.push({ records: st.grounded, device: st.device, body: st.body });
    }
    sent.sort((x, y) => cmp(x.records[0], y.records[0]));
    const acts = new Map();
    for (const st of statements.values()) {
        const k = jcs([st.device, st.body.act]), a = acts.get(k);
        if (a === undefined)
            acts.set(k, { device: st.device, act: st.body.act, statements: [st] });
        else
            a.statements.push(st);
    }
    for (const a of acts.values())
        a.statements.sort((x, y) => cmp(x.records[0], y.records[0]));
    return { verdicts, devices, sent, acts: [...acts].sort(([x], [y]) => cmp(x, y)).map(([, a]) => a) };
}
/** Judges a set of records against the root. A pure function of the set:
 *  the same records in any order give the same verdict for each. */
export async function judge(root, handedIn, subtle = globalThis.crypto.subtle) {
    // everything handed in is read now, before anything waits: from here on only the copies are used
    const fixed = { group: String(root?.group), founder: String(root?.founder) };
    const reads = handedIn.map((x) => read(x));
    const verdicts = [];
    // each rendering by itself first. Only what stands by itself is known by its id: a rendering
    // whose signature does not hold takes nothing from one that does
    const at = new Map();
    const standing = new Map();
    for (const [i, x] of reads.entries()) {
        if (x.form === 'unsupported') {
            verdicts.push({ id: null, verdict: { status: 'held', why: 'unsupported' } });
            continue;
        }
        if (x.form !== 'ok') {
            verdicts.push({ id: null, verdict: { status: 'invalid', why: x.form } });
            continue;
        }
        const { id, fault } = await standsAlone(fixed, x, subtle);
        if (fault !== null) {
            verdicts.push({ id, verdict: fault });
            continue;
        }
        if (standing.has(id)) {
            verdicts.push({ id, verdict: { status: 'duplicate' } });
            continue;
        }
        at.set(id, i);
        standing.set(id, x.record);
        verdicts.push({ id, verdict: { status: 'valid' } }); // provisional
    }
    const related = relate(standing);
    for (const [id, v] of related.verdicts)
        verdicts[at.get(id)].verdict = v;
    return { verdicts, devices: related.devices, sent: related.sent };
}
