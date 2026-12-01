// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// login/holder — the login on the holder: opening a request a service
// shows, and deciding it. Experimental.
//
// What one call can cause:
//
//   open(link)       two GETs (the service's log, then the Request Object),
//                    outside the engine's queue; once the holder is closed
//                    `open` begins neither, reads no clock and hands out
//                    nothing (`step`). For a service the person
//                    logged into whose log is now deactivated, the gated act
//                    `login.deactivated`: after a conflict the engine may
//                    begin more than one commit, at most one lands, and
//                    with it a journal entry, commitSeq and lastWhen. No
//                    POST. Nothing else is written and nothing is sent.
//                    Where the store fails that commit (an unknown outcome,
//                    conflicts past the bound), `open` throws the engine's
//                    error, as a decision does; the next `open` reads what
//                    the store then holds.
//   confirm(request, give)
//                    no GET; the gated act `login.confirm`: per attempt of
//                    the engine, of the key provider: for a first login
//                    four keys and two signatures (the first entry of the
//                    identifier's log, the token), for a later one one key
//                    and one signature; commits
//                    begun as above, at most one landing (the journal entry
//                    of the decision; for a first login the service and the
//                    person's identifier toward it, for a later one the
//                    service's head), and after it at most one POST: the
//                    ID token, the `state` and the identifier's log
//                    A key provider that fails, or that does not hold
//                    the key of the identifier kept, is not an answer but
//                    a throw; nothing is written or sent
//   cancel(request)  no GET; the gated act `login.cancel`: commits begun as
//                    above, at most one landing (the journal entry of the
//                    decision, and for a service the person logged into
//                    its head), and after it at most one POST,
//                    `user_cancelled`
//   logins()         a read
//
// A commit that lands is announced to the holder's listeners, as every
// commit is (after the POST of the act has started); and any call of the
// engine first settles a commit of unknown outcome that an earlier call
// left, which may announce that one.
//
// Every commit and every POST goes through `Engine.gated`; this module has
// no other way to the store or to the transport's `post`.
//
// An attempt is what the service calls one: its `state` under the SCID of
// its verified log. The decision about an attempt is kept in the act
// journal, in the commit of the act, under a key the app does not choose:
// a hash of the SCID and the `state`, so that the journal does not say in
// the clear at which service the person decided. The engine keeps the ids
// of gated acts to itself (`GATED_PREFIX`) and marks their journal entries;
// an entry an app's act left under such an id in an earlier journal is told
// apart (`request-blocked`), not taken for a decision. So the engine itself holds
// that an attempt is decided once per store, for as long as the journal
// keeps the act: the same decision again is answered from the journal and
// sends nothing, another decision is refused (`request-decided`), across
// two handles on one request, a restart and a new scan. `open` does not
// show an attempt that is decided, where it gets that far: a service that
// cannot be reached or a request that has run out is refused for that.
//
// From `open` to the POST one rule says whether a checked request may be
// acted on at a time (`actable`): the window of its claims, and the time
// from which the service's verified log holds. A clock set back behind
// either opens nothing. The answer of a confirmation stands under the
// window of its token as well (`iat` up to but excluding `exp`).
//
// The person's identifier toward a service is written at the first
// confirmation and kept in the commit of that act, with the service; every
// later login signs under the identifier kept. Its keys come from the key
// provider (`loginLogKey`), which is handed the verified service of the
// checked request and nothing a caller names.
//
// Name and picture go into the token from the own profile of the state the
// commit follows, never from the caller, each only where the person left
// it on, and only as they were shown when the request was opened
// (`profileGiven`, `profile-changed`).
//
// What a transport answers (to a GET, to the POST) is taken once (`taken`):
// each part read a single time into a value of this module, and that value
// is what is checked and what is used.
//
// A handle is a frozen object with what the app shows; what was checked
// (the verified service, the claims) is kept in a table of this holder and
// reached through the handle alone. After a restart the table is empty.
//
// A service that takes none of the wallet's DID methods gets no error
// response: `open` refuses and nothing is sent or written, so that a scan
// alone never posts and a signed code never fills the journal. (The login
// profile names `subject_syntax_types_not_supported`; it is not sent.)
//
// Every hash and every signature check of the login runs on the WebCrypto
// handle the holder resolved (`ports.crypto`), never on the platform's
// beside it.
//
// The person's identifier is did:vh, fixed.
import { b64uOf, jcs } from '../core.js';
import { isBytes } from '../caller-input.js';
import { create, loginKeys, multikey, toJsonl } from '../did-log/log.js';
import { vh } from '../did-log/profiles.js';
import { jwsSignWith, jwsVerify } from '../jws.js';
import { PROFILE_LIMITS } from '../profile.js';
import { InfraError } from '../results.js';
import { GATED_PREFIX } from '../engine.js';
import { admit, advance, refusal } from './state.js';
import { DID_LOG_FIELD, REQUEST_MEDIA_TYPE, SERVICE_KEY_FRAGMENT, checkRequestObject, onOrigin, readLink, subjectSupported, windowHolds } from './profile.js';
import { locate, serviceOf, verifyService } from './service.js';
import { LOGIN_LIMITS } from './transport.js';
/** The method of the person's identifier toward a service. */
export const SUBJECT_METHOD = 'did:vh';
// ── the attempt ────────────────────────────────────────────────────────
const te = new TextEncoder();
const hashOf = async (subtle, x) => b64uOf(new Uint8Array(await subtle.digest('SHA-256', te.encode(jcs(x)))));
/** The key of an attempt: what the service calls one, under the SCID of its verified log, as a hash of both.
 *  `state` is 1 to 512 visible ASCII characters (`checkRequestObject`), so `jcs` takes it. */
export const attemptKey = (subtle, scid, state) => hashOf(subtle, { scid, state });
/** The key of the act that decides an attempt, and the base of the key of the one that keeps a deactivated head
 *  (`keepDeactivated` takes the first one free in the journal). */
const decisionKey = (attempt) => `login:attempt:${attempt}`;
const deactivationKey = async (subtle, scid, head) => `login:deactivated:${await hashOf(subtle, { head, scid })}`;
// ── name and picture ───────────────────────────────────────────────────
/** Login profile, section 7: the longest picture, in characters of its data URI. */
export const PICTURE_MAX = 100_000;
/**
 * The data URI of a picture: one of the three kinds, and base64 in its one
 * spelling (RFC 4648, section 4), so that it decodes to at least one byte
 * and to nothing else: whole groups of four characters, the last one padded
 * where the bytes do not fill it, and no bits left over in a padded group.
 * Whether the bytes are a picture of the kind named is the service's to
 * check (login profile, section 7).
 */
const PICTURE = /^data:image\/(?:webp|png|jpeg);base64,(?:(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)$/;
/**
 * The one rule for what of an own profile a login can give a service: the
 * name, where it is text within the profile's bound, counted as the
 * profile counts it (code points); the picture, only as
 * `data:image/(webp|png|jpeg);base64,...` whose base64 decodes, of at most
 * `PICTURE_MAX`
 * characters, never a remote address. What does not fit is left out. The
 * handle of an opened request shows this, and the token is written from
 * it. Never throws; the result is frozen.
 */
export function profileGiven(body) {
    const b = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const name = Object.hasOwn(b, 'name') ? b.name : undefined;
    const image = Object.hasOwn(b, 'image') ? b.image : undefined;
    return Object.freeze({
        ...(typeof name === 'string' && name !== '' && [...name].length <= PROFILE_LIMITS.name ? { name } : {}),
        ...(typeof image === 'string' && image.length <= PICTURE_MAX && PICTURE.test(image) ? { picture: image } : {}),
    });
}
// ── the answer ─────────────────────────────────────────────────────────
/** Login profile, section 4: an ID token holds for this long after its `iat`, in seconds. */
export const TOKEN_LIFETIME_S = 300;
/** The last millisecond a did:vh log can write as a `versionTime`: its year has four digits (did-log `timeOf`). */
const LAST_LOG_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/**
 * A time of a preparation at which no answer is prepared: at or past the
 * request's end (the decision is never earlier than its preparation, so it
 * lies outside the window too), or one no log entry can carry.
 */
const tooLate = (claims, ms) => Math.floor(ms / 1000) >= claims.exp || ms > LAST_LOG_MS;
/** A time in whole seconds, as a did:vh log writes it. */
const isoSeconds = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.000Z$/, 'Z');
/** The switches of a confirmation, from its bound input. */
const gives = (input) => {
    const i = input;
    return { name: i?.name === true, picture: i?.picture === true };
};
/**
 * The one rule for "this state takes the confirmation of this checked
 * request": the rule for the service's head (`refusal`), and for what is
 * given of the own profile that it is what the request showed. The
 * preparation asks it before it derives a key, and `apply` decides with it.
 */
function confirmRefusal(state, facts, checked, input) {
    const why = refusal(state.logins, facts);
    if (why !== null)
        return `service-${why}`;
    const now = profileGiven(state.profile.body), give = gives(input);
    if ((give.name && now.name !== checked.profile.name) || (give.picture && now.picture !== checked.profile.picture))
        return 'profile-changed';
    return null;
}
/**
 * A key as a preparation holds it, from what the provider answered: the
 * public key copied, the signing function read once and applied to the
 * object it came on (`Reflect.apply`: nothing is read from the function). What is no key (32 bytes and a function) throws.
 */
function heldKey(who, k) {
    const o = k;
    const publicKey = o?.publicKey, sign = o?.sign;
    if (!isBytes(publicKey) || publicKey.length !== 32 || typeof sign !== 'function')
        throw new Error(`${who}: the key provider answered no key`);
    return Object.freeze({ publicKey: new Uint8Array(publicKey), sign: (bytes) => Reflect.apply(sign, o, [bytes]) });
}
/**
 * The preparation of `login.confirm`, against one state: the person's
 * identifier toward the service (the one held; for a first login its first
 * log entry, written at `ctx.when` under the keys `update 0`, `update 1`
 * and `auth 0`), and the ID token under the head of that identifier's log,
 * signed by its authentication key. `iat` is the second of `ctx.when`.
 *
 * What the provider answers is read once (`heldKey`): the public key is
 * copied, the signing function bound to the object it came on.
 *
 * What it returns the login can use, else it throws: the head of the
 * identifier's log names exactly one key for the login (`loginKeys`, the
 * rule a service's verifier reads the key by), it is the one the provider
 * answered with, and the token verifies under that key as the log names
 * it, not under anything the provider says after it signed.
 */
async function prepareAnswer(ctx, input, carry) {
    const who = 'login.confirm';
    const { facts, checked } = checkedOf(who, input, carry);
    const state = ctx.snapshot;
    if (confirmRefusal(state, facts, checked, input) !== null)
        return { kind: 'none' };
    const provider = ctx.keys;
    if (typeof provider.loginLogKey !== 'function')
        return { kind: 'keys-missing' };
    if (tooLate(checked.claims, ctx.when))
        return { kind: 'late' };
    // the provider is handed the verified service of the checked request, and nothing else names the service
    const key = async (role, index) => heldKey(who, await provider.loginLogKey(checked.service, SUBJECT_METHOD, role, index));
    const subtle = ctx.crypto.subtle;
    const held = Object.hasOwn(state.logins.services, facts.scid) ? state.logins.services[facts.scid].identity : undefined;
    let identity;
    if (held !== undefined)
        identity = held;
    else {
        const [u0, u1, a0] = await Promise.all([key('update', 0), key('update', 1), key('auth', 0)]);
        const log = await create({ profile: vh, updateKey: u0, next: [u1.publicKey], authKey: a0.publicKey, time: isoSeconds(ctx.when), subtle });
        identity = { log: log, index: 0 };
    }
    const auth = await key('auth', identity.index);
    const first = identity.log[0];
    const head = identity.log[identity.log.length - 1];
    const did = first?.state?.id, versionId = head?.versionId;
    if (typeof did !== 'string' || typeof versionId !== 'string' || head?.state === undefined)
        throw new Error(`${who}: the identifier kept for this service has no log to sign under`);
    // what a service's verifier will read: exactly one key for the login at the head, `<DID>#key-1`, and it is the provider's
    const usable = loginKeys(head.state);
    if (usable.length !== 1 || usable[0].id !== `${did}#${SERVICE_KEY_FRAGMENT}` || multikey(usable[0].raw) !== multikey(auth.publicKey)) {
        throw new Error(`${who}: the key provider does not hold the key of the identifier kept for this service`);
    }
    const iat = Math.floor(ctx.when / 1000), exp = iat + TOKEN_LIFETIME_S;
    const own = profileGiven(state.profile.body), give = gives(input);
    const token = await jwsSignWith({ typ: 'JWT', kid: `${did}?versionId=${versionId}#${SERVICE_KEY_FRAGMENT}` }, {
        iss: did, sub: did, aud: checked.claims.client_id, nonce: checked.claims.nonce, iat, exp,
        ...(give.name && own.name !== undefined ? { name: own.name } : {}),
        ...(give.picture && own.picture !== undefined ? { picture: own.picture } : {}),
    }, auth.sign);
    const signed = await jwsVerify(token, usable[0].raw, subtle);
    if (!signed.ok)
        throw new Error(`${who}: the token does not verify under the key of the identifier: ${signed.reason}`);
    return Object.freeze({ kind: 'answer', identity, token, iat, exp });
}
/**
 * The one rule for "this checked request may be acted on at `ms`": the
 * window of its claims holds, and the service's verified log holds (a clock
 * set back behind the time from which it verifies would refuse the log that
 * was taken). `open` asks it when it hands a request out; the engine asks
 * it, as the post's `holds`, at the decision and right before the POST.
 */
const actable = (facts, claims, ms) => windowHolds(claims, ms) && ms >= facts.validFrom;
// ── the gated acts ─────────────────────────────────────────────────────
const refused = (code) => ({ ok: false, code });
const form = (fields) => new URLSearchParams(fields).toString();
/** The verified service of a carry, read through `serviceOf` (it throws for anything this library instance did
 *  not issue), and the attempt it was opened as, held against the bound input. */
function checkedOf(who, input, carry) {
    const checked = carry;
    const facts = serviceOf(checked?.service);
    const attempt = input?.attempt;
    if (typeof checked.attempt !== 'string' || checked.attempt === '' || attempt !== checked.attempt) {
        throw new Error(`${who}: the input does not name the attempt of the checked request`);
    }
    return { facts, checked };
}
/**
 * The gated acts of the login, for `EngineOptions.gate`.
 *
 * `login.confirm`: the person said yes. Under the one rule for the state
 * (`confirmRefusal`); a first login keeps the service with the head it was
 * verified under and the identifier written for it (`admit`), a later one
 * moves the service on to the log that was verified (`advance`) and signs
 * under the identifier kept; then the ID token, the `state` and the
 * identifier's log to the checked `redirect_uri`, within the request's
 * window and the token's.
 *
 * `login.cancel`: the person said no. Under the one rule for the service's
 * head (`refusal`); a service the person logged into moves on to the log
 * that was verified, for one the person never confirmed nothing is kept;
 * then `user_cancelled` to the checked `redirect_uri`, within the
 * request's window.
 *
 * `login.deactivated`: a verified, deactivated head of a service the person
 * logged into is kept, at a time at which its log holds. Nothing is sent.
 * The act decides on the state its commit follows: a head on another
 * branch than the one held is refused as that, and a service held as
 * deactivated already is not written a second time.
 */
export function loginGate() {
    return {
        'login.confirm': {
            prepare: prepareAnswer,
            apply(state, prepared, input, carry) {
                const who = 'login.confirm';
                const { facts, checked } = checkedOf(who, input, carry);
                const no = confirmRefusal(state, facts, checked, input);
                if (no !== null)
                    return refused(no);
                const answer = prepared.value;
                if (answer.kind === 'keys-missing')
                    return refused('keys-missing');
                if (answer.kind === 'late')
                    return refused('outside-window');
                // a preparation is bound to the state it ran against, and this is that state: it takes the confirmation
                if (answer.kind !== 'answer')
                    throw new Error(`${who}: no answer was prepared for a state that takes one`);
                const held = Object.hasOwn(state.logins.services, facts.scid) ? state.logins.services[facts.scid] : undefined;
                // signed under the identifier this commit keeps: the one held, or for a first login the one just written
                if (held !== undefined && answer.identity !== held.identity)
                    throw new Error(`${who}: the answer was not prepared under the identifier held`);
                const step = held === undefined ? admit(state.logins, facts, answer.identity) : advance(state.logins, facts);
                if (!step.ok)
                    throw new Error(`${who}: the state took the confirmation and does not take its change: ${step.why}`);
                const claims = checked.claims;
                const inToken = (ms) => { const s = Math.floor(ms / 1000); return s >= answer.iat && s < answer.exp; };
                return {
                    state: step.logins === state.logins ? state : { ...state, logins: step.logins },
                    post: {
                        url: claims.redirect_uri,
                        body: form({ id_token: answer.token, state: claims.state, [DID_LOG_FIELD]: toJsonl(answer.identity.log) }),
                        maxBytes: LOGIN_LIMITS.replyBytes,
                        holds: (ms) => actable(facts, claims, ms) && inToken(ms),
                    },
                };
            },
        },
        'login.cancel': {
            apply(state, _prepared, input, carry) {
                const { facts, checked } = checkedOf('login.cancel', input, carry);
                const why = refusal(state.logins, facts);
                if (why !== null)
                    return refused(`service-${why}`);
                const step = advance(state.logins, facts);
                const logins = step.ok ? step.logins : state.logins;
                const claims = checked.claims;
                return {
                    state: logins === state.logins ? state : { ...state, logins },
                    post: {
                        url: claims.redirect_uri,
                        body: form({ error: 'user_cancelled', state: claims.state }),
                        maxBytes: LOGIN_LIMITS.replyBytes,
                        holds: (ms) => actable(facts, claims, ms),
                    },
                };
            },
        },
        'login.deactivated': {
            apply(state, _prepared, _input, carry) {
                const facts = serviceOf(carry?.service);
                if (!facts.deactivated)
                    throw new Error('login.deactivated: the verified head is not deactivated');
                // decided here, on the state this commit would follow, whatever was read before the act began
                if (!Object.hasOwn(state.logins.services, facts.scid))
                    return refused('service-unknown');
                // the head shown against the head held: another branch, or under another DID, is said as that
                const why = refusal(state.logins, facts);
                if (why === 'newer' || why === 'moved')
                    return refused(`service-${why}`);
                // held as deactivated already, under a head the shown log carries: nothing to write, and nothing is written
                if (state.logins.services[facts.scid].deactivated === true)
                    return refused('service-deactivated');
                const step = advance(state.logins, facts);
                if (!step.ok)
                    return refused(step.why === 'unknown' ? 'service-unknown' : `service-${step.why}`);
                // nothing is sent, and the act still stands under the time from which the verified log holds
                return { state: { ...state, logins: step.logins }, holds: (ms) => ms >= facts.validFrom };
            },
        },
    };
}
// ── the reply ──────────────────────────────────────────────────────────
/**
 * What a transport answered, as this module's own value: each part read
 * once, so that what is checked is what is used. An error is handed on as
 * its text; a status that is no integer, or anything that is no answer, is
 * the transport's failure (`unreachable`); a type or a text that is no
 * string, or cannot be read, is empty. Never throws; the result is frozen.
 */
export function taken(answer) {
    const failed = Object.freeze({ error: 'unreachable' });
    try {
        if (answer === null || typeof answer !== 'object')
            return failed;
        if ('error' in answer) {
            const error = answer.error;
            return typeof error === 'string' ? Object.freeze({ error }) : failed;
        }
        const status = answer.status;
        if (!Number.isInteger(status))
            return failed;
        const part = (name) => {
            try {
                const v = answer[name];
                return typeof v === 'string' ? v : '';
            }
            catch {
                return '';
            }
        };
        return Object.freeze({ status: status, type: part('type'), text: part('text') });
    }
    catch {
        return failed;
    }
}
/**
 * Read what a service answered to a POST. Never throws. The answer is
 * taken once (`taken`). The return address of a 200 is handed on only
 * where it lies on the service's own origin (`onOrigin`); `did_log_result`
 * and `held_version_id` only where they are text and the status is 400.
 * Anything else in the body is not handed on.
 */
export function readReply(reply, origin) {
    try {
        const r = taken(reply);
        if ('error' in r)
            return { error: r.error };
        let body;
        try {
            body = JSON.parse(r.text);
        }
        catch {
            body = null;
        }
        const b = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
        const own = (k) => (Object.hasOwn(b, k) ? b[k] : undefined);
        const back = own('redirect_uri'), result = own('did_log_result'), held = own('held_version_id');
        return {
            status: r.status,
            ...(r.status === 200 && typeof back === 'string' && onOrigin(origin, back) ? { returnTo: new URL(back).href } : {}),
            // the service's verdict belongs to its refusal, 400, and to no other status
            ...(r.status === 400 && typeof result === 'string' ? { didLogResult: result } : {}),
            ...(r.status === 400 && typeof held === 'string' ? { heldVersionId: held } : {}),
        };
    }
    catch {
        return { error: 'unreachable' };
    }
}
// ── the entry ──────────────────────────────────────────────────────────
const isClosed = (e) => e instanceof InfraError && e.code === 'closed';
/** Type and subtype of a Content-Type, without parameters, in lower case. */
const mediaType = (type) => (typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '');
/**
 * Read the ports of the login: once, before anything is awaited, so that
 * the engine's gate (the POST, the clock) and `open` (the GETs, the clock)
 * use the same transport and the same clock whatever happens to the
 * caller's object afterwards. What is not a transport with `get` and
 * `post`, a clock and an address `readLink` takes is the caller's error.
 */
export function readLoginPorts(ports) {
    const bad = () => { throw new TypeError('login needs a transport with get and post, a clock, and the wallet\'s address'); };
    if (ports === null || typeof ports !== 'object')
        return bad();
    const p = ports;
    const transport = p.transport, now = p.now, appLink = p.appLink;
    if (transport === null || typeof transport !== 'object' || typeof now !== 'function' || typeof appLink !== 'string')
        return bad();
    const get = transport.get, post = transport.post;
    if (typeof get !== 'function' || typeof post !== 'function')
        return bad();
    // an address readLink does not take throws here
    readLink('', appLink);
    return Object.freeze({
        transport: Object.freeze({ get: get.bind(transport), post: post.bind(transport) }),
        now: now.bind(ports),
        appLink,
    });
}
/** The gate of the engine for a holder with the login: the login's acts, its transport and its clock. */
export const loginGateOf = (ports) => ({ defs: loginGate(), transport: ports.transport, now: ports.now });
/** The login of one holder over its engine: the table of opened requests and the two calls. */
export function loginEntry(engine, ports, subtle) {
    const get = ports.transport.get, now = ports.now, address = ports.appLink;
    /** the requests this holder opened */
    const table = new WeakMap();
    const no = (reason, detail) => ({ ok: false, reason, ...(detail !== undefined ? { detail } : {}) });
    const time = () => {
        const t = now();
        if (!Number.isSafeInteger(t) || t < 0)
            throw new TypeError(`the login's clock gave no time: ${String(t)}`);
        return t;
    };
    /** the stored state, or null where the holder is closed */
    const read = async () => {
        try {
            return (await engine.snapshot()).state;
        }
        catch (e) {
            if (isClosed(e))
                return null;
            throw e;
        }
    };
    /**
     * Keep a verified, deactivated head of a service the person logged into: null where the state holds it as
     * deactivated when this returns (by this act or already), or why not. What is kept and what is refused the
     * act decides, on the state its commit follows; here only an id for it is found. The deactivation is a fact
     * of the state, not of the journal: the act runs under an id that is free in the journal as it is read, and
     * where that id is taken by the time the act runs, the journal is read again and another is chosen. The
     * journal is finite, so a free id is found.
     */
    async function keepDeactivated(service, facts) {
        const base = await deactivationKey(subtle, facts.scid, facts.head);
        for (let round = 0; round < 64; round++) {
            const state = await read();
            if (state === null)
                return 'closed';
            let n = 0;
            while (Object.hasOwn(state.acts, GATED_PREFIX + (n === 0 ? base : `${base}:${n}`)))
                n++;
            let r;
            try {
                r = await engine.gated('login.deactivated', { scid: facts.scid, head: facts.head }, { service }, n === 0 ? base : `${base}:${n}`);
            }
            catch (e) {
                if (isClosed(e))
                    return 'closed';
                throw e;
            }
            // kept by this act; or held as deactivated already; or nothing is held for the service any more
            if (r.ok || r.code === 'service-deactivated' || r.code === 'service-unknown')
                return null;
            // the id was taken between the reading and the act: read again
            if (r.code === 'actid-foreign' || r.code === 'actid-conflict')
                continue;
            if (r.code === 'service-newer' || r.code === 'service-moved' || r.code === 'outside-window')
                return r.code;
            throw new Error(`login: the act login.deactivated refused with ${r.code}`);
        }
        throw new Error('login: no free id for the act login.deactivated: the journal keeps changing');
    }
    /** what `step` answers where the holder is closed */
    const CLOSED = Symbol('closed');
    /**
     * The one place at which `open` waits, and at which a waiting reads the
     * clock (as it begins). A closed holder begins nothing
     * (no GET, no reading of the clock, no reading of the state), and where
     * the holder was closed while `open` waited, what came back is dropped:
     * `open` goes on with nothing and answers `closed`, also where the thing
     * it waited for failed because the app took it down with the holder (a
     * transport that rejects, a clock that throws).
     */
    async function step(begin) {
        if (engine.closed)
            return CLOSED;
        let value;
        try {
            value = await begin();
        }
        catch (e) {
            if (engine.closed)
                return CLOSED;
            throw e;
        }
        return engine.closed ? CLOSED : value;
    }
    /**
     * The clock, where `open` reads it in a step of its own (not at the
     * beginning of a waiting, where `step` asks): the same rule without a
     * waiting. Between the end of a waiting and the step of `open` that
     * follows it the holder can be closed, so the holder is asked before the
     * clock is; and the clock is the app's function, so the holder is asked
     * again once it has answered or failed.
     */
    function clock() {
        if (engine.closed)
            return CLOSED;
        let t;
        try {
            t = time();
        }
        catch (e) {
            if (engine.closed)
                return CLOSED;
            throw e;
        }
        return engine.closed ? CLOSED : t;
    }
    async function open(link) {
        const read1 = readLink(link, address);
        if (!read1.ok)
            return no('link-invalid', read1.reason);
        const { clientId, did, requestUri, location } = read1;
        const log = await step(async () => taken(await get(location.logUrl, { maxBytes: LOGIN_LIMITS.logBytes })));
        if (log === CLOSED)
            return no('closed');
        if ('error' in log)
            return no('log-unavailable', log.error);
        if (log.status !== 200)
            return no('log-unavailable', `HTTP ${log.status}`);
        const verified = await step(() => verifyService(did, log.text, new Date(time()), subtle));
        if (verified === CLOSED)
            return no('closed');
        if (!verified.ok)
            return no(verified.kind === 'unsupported' ? 'service-unsupported' : 'service-invalid', verified.reason);
        const service = verified.service;
        const facts = serviceOf(service);
        // the state held against the verified log, before anything else is fetched
        const before = await step(read);
        if (before === CLOSED || before === null)
            return no('closed');
        const standing = refusal(before.logins, facts);
        if (standing === 'newer' || standing === 'moved')
            return no(`service-${standing}`);
        if (facts.deactivated) {
            // a service the person logged into is kept as deactivated at once; for any other nothing is kept
            if (Object.hasOwn(before.logins.services, facts.scid) && before.logins.services[facts.scid].deactivated !== true) {
                const kept = await step(() => keepDeactivated(service, facts));
                if (kept === CLOSED)
                    return no('closed');
                if (kept !== null)
                    return no(kept);
            }
            return no('service-deactivated');
        }
        if (standing !== null)
            return no(`service-${standing}`);
        const fetched = await step(async () => taken(await get(requestUri, { maxBytes: LOGIN_LIMITS.requestBytes, accept: REQUEST_MEDIA_TYPE })));
        if (fetched === CLOSED)
            return no('closed');
        if ('error' in fetched)
            return no('request-unavailable', fetched.error);
        if (fetched.status !== 200)
            return no('request-unavailable', `HTTP ${fetched.status}`);
        if (mediaType(fetched.type) !== REQUEST_MEDIA_TYPE)
            return no('request-unavailable', `served as ${mediaType(fetched.type) || 'no type'}, not as ${REQUEST_MEDIA_TYPE}`);
        // the window is checked at the time after the fetch
        const request = await step(() => checkRequestObject(fetched.text.trim(), { clientId, service, nowS: Math.floor(time() / 1000), subtle }));
        if (request === CLOSED)
            return no('closed');
        if (!request.ok)
            return no('request-invalid', request.reason);
        const claims = request.claims;
        if (!subjectSupported(claims, SUBJECT_METHOD))
            return no('method-unsupported');
        const attempt = await step(() => attemptKey(subtle, facts.scid, claims.state));
        if (attempt === CLOSED)
            return no('closed');
        // the moment the request is handed out: the state as it is now, then the window on the clock read now, with
        // nothing awaited between the two and the return. What happens from here to the decision the decision checks.
        const state = await step(read);
        if (state === CLOSED || state === null)
            return no('closed');
        const entry = Object.hasOwn(state.acts, GATED_PREFIX + decisionKey(attempt)) ? state.acts[GATED_PREFIX + decisionKey(attempt)] : undefined;
        if (entry !== undefined)
            return no(entry.inputHash.startsWith(GATED_PREFIX) ? 'request-decided' : 'request-blocked');
        const still = refusal(state.logins, facts);
        if (still !== null)
            return no(`service-${still}`);
        // at the clock and at the holder's time, which the decision will be held against as well
        const t = clock();
        if (t === CLOSED)
            return no('closed');
        if (!actable(facts, claims, t) || !actable(facts, claims, Math.max(t, state.lastWhen)))
            return no('outside-window');
        const name = claims.client_metadata.client_name;
        // what a confirmation would give of the own profile, as this state holds it
        const profile = profileGiven(state.profile.body);
        const handle = Object.freeze({
            host: new URL(facts.origin).host,
            ...(typeof name === 'string' && name !== '' ? { name } : {}),
            expiresAt: claims.exp * 1000,
            profile,
        });
        table.set(handle, Object.freeze({ service, claims, attempt, profile }));
        return { ok: true, request: handle };
    }
    /** One decision through the gate, and its answer read for the app. */
    async function decide(act, checked, input) {
        const facts = serviceOf(checked.service);
        const r = await engine.gated(act, { attempt: checked.attempt, ...input }, checked, decisionKey(checked.attempt));
        if (!r.ok) {
            // the journal holds another decision about this attempt
            if (r.code === 'actid-conflict')
                return { ok: false, code: 'request-decided' };
            // or an act of the app under its id, from an earlier journal
            if (r.code === 'actid-foreign')
                return { ok: false, code: 'request-blocked' };
            if (r.code === 'service-newer' || r.code === 'service-moved' || r.code === 'service-deactivated' || r.code === 'outside-window' || r.code === 'profile-changed' || r.code === 'keys-missing')
                return { ok: false, code: r.code };
            throw new Error(`login: the act ${act} refused with ${r.code}`);
        }
        const sent = r.sent.state === 'started' ? { state: 'started', reply: readReply(r.sent.reply, facts.origin) } : r.sent;
        return { ok: true, decided: r.replayed ? 'before' : 'now', sent };
    }
    async function cancel(request) {
        const checked = request !== null && typeof request === 'object' ? table.get(request) : undefined;
        if (checked === undefined)
            return { ok: false, code: 'unknown-request' };
        return decide('login.cancel', checked, { decision: 'cancel' });
    }
    async function confirm(request, give) {
        // the switches are read once, before anything waits; each is on unless it is `false`
        if (give !== undefined && (give === null || typeof give !== 'object'))
            throw new TypeError('login.confirm: give is not an object');
        const name = give?.name, picture = give?.picture;
        if ((name !== undefined && typeof name !== 'boolean') || (picture !== undefined && typeof picture !== 'boolean'))
            throw new TypeError('login.confirm: give.name and give.picture are booleans');
        const checked = request !== null && typeof request === 'object' ? table.get(request) : undefined;
        if (checked === undefined)
            return { ok: false, code: 'unknown-request' };
        return decide('login.confirm', checked, { decision: 'confirm', name: name !== false, picture: picture !== false });
    }
    return Object.freeze({ open, confirm, cancel });
}
/** The services the person logged into, in the order of their hosts. */
export function loginsView(state) {
    const out = [];
    for (const s of Object.values(state.logins.services)) {
        const where = locate(s.did);
        const first = s.identity.log[0];
        out.push({
            host: 'error' in where ? s.did : new URL(where.origin).host,
            service: s.did,
            identifier: typeof first?.state?.id === 'string' ? first.state.id : '',
            deactivated: s.deactivated === true,
        });
    }
    return out.sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : a.service < b.service ? -1 : a.service > b.service ? 1 : 0));
}
