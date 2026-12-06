// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// login/service — the service a person logs into, as the wallet checks it
// before anything derives from it. Experimental.
//
// `locate` turns a did:webvh into the HTTPS location of its log (did:webvh
// 1.0, "The DID to HTTPS Transformation"). `verifyService` reads that log
// and verifies it as the log of exactly that DID (`verify` of did-log under
// the did:webvh profile of the DID's host and path). For a log it takes,
// and only then, it issues a `VerifiedService`: an empty frozen object
// whose meaning (DID, SCID, origin, head, ...) is kept in a map of this
// module instance. `serviceOf` reads that meaning back and throws for
// anything this instance did not issue: an object built by hand, a
// structured clone, a Proxy around a handle, a handle of a second copy of
// the library. So no SCID from the text of a link, and no service a host
// assembles, reaches the derivation of the person's keys (`keyContext`,
// `KeyProvider.loginLogKey`), and that at run time, not only in the type.
//
// The module reads no clock (the caller passes the verifier's) and draws no
// randomness.
import { jcs } from '../core.js';
import { fromJsonl, loginKeys, multikey, verify } from '../did-log/log.js';
import { webvh, webvhSyntax } from '../did-log/profiles.js';
/** The name of the login profile; it is part of the derivation context. */
export const LOGIN_PROFILE = 'x-anmeldung-log/1';
/**
 * did:webvh 1.0, The DID to HTTPS Transformation: the HTTPS URL of the log and
 * the origin it lives on. IDNA is not done (such a domain is refused, as in
 * the did:webvh profile of did-log). No URL parser is asked: the origin is
 * built as text (`https://`, the host in lower case, the port the DID names
 * unless it is 443). Never throws: whatever the syntax check refuses is an error
 * value.
 */
export function locate(did) {
    if (typeof did !== 'string')
        return { error: 'not a DID' };
    if (did.includes('/') || did.includes('?') || did.includes('#'))
        return { error: 'not a bare DID' };
    try {
        const problem = webvhSyntax(did);
        if (problem)
            return { error: `not a did:webvh this code resolves: ${problem.reason}` };
        const [scidText, domain, ...segments] = did.slice('did:webvh:'.length).split(':');
        const m = /^(.*?)(?:%3[Aa]([0-9]{1,5}))?$/.exec(domain);
        if (!m)
            return { error: 'not a did:webvh this code resolves: the domain is not a host name' };
        const host = decodeURIComponent(m[1]).toLowerCase();
        // the port of https is not written: an origin has one writing
        const port = m[2] !== undefined && Number(m[2]) !== 443 ? `:${Number(m[2])}` : '';
        // every character but the unreserved ones stays percent-encoded: `%21` in the DID is `%21` in the URL, not `!`
        const path = segments.map((s) => encodeURIComponent(decodeURIComponent(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
        // The origin is this text and nothing a URL parser makes of it: the host as the DID names it, in lower
        // case, and the port the DID names in decimal (443, the port of https, is left out). What the syntax check took is an ASCII host name; a
        // label that begins with `xn--` is a label like any other here, and whether it is Punycode a resolver
        // takes is not judged. So the same DID has the same origin on every engine.
        const origin = `https://${host}${port}`;
        const logUrl = path ? `${origin}/${path}/did.jsonl` : `${origin}/.well-known/did.jsonl`;
        return { origin, logUrl, rest: did.slice('did:webvh:'.length + scidText.length + 1), scidText };
    }
    catch {
        return { error: 'not a did:webvh this code resolves: its host or a path segment cannot be read' };
    }
}
/** The handles this module instance issued, and what each stands for. */
const issued = new WeakMap();
/**
 * Verify a service's DID log (JSON Lines) as the log of `did`, at the
 * verifier's clock `now`. Nothing in `did` or `logText` makes this throw:
 * every input ends in `ok`, `invalid` or `unsupported`. `now` must be a Date
 * with a finite time; anything else is the caller's error and throws a
 * TypeError, before anything waits. A deactivated head is `ok` too, with
 * `deactivated: true` (whether anything derives for it is the deriving
 * side's rule). Only this function issues a `VerifiedService`, and only
 * for a log `verify` takes. `subtle` is the WebCrypto handle every hash and
 * signature check runs on (a holder passes the one it resolved); without
 * one the platform's is used.
 */
export async function verifyService(did, logText, now, subtle) {
    const nowMs = now instanceof Date ? Date.prototype.getTime.call(now) : NaN;
    if (!Number.isFinite(nowMs))
        throw new TypeError('verifyService: now is not a Date with a finite time');
    const no = (kind, reason) => ({ ok: false, kind, reason });
    try {
        if (typeof did !== 'string')
            return no('invalid', 'the DID is not a string');
        const where = locate(did);
        const notBuilt = 'error' in where && did.startsWith('did:webvh:') && webvhSyntax(did)?.kind === 'unsupported';
        if ('error' in where && !notBuilt)
            return no('invalid', where.error);
        if (typeof logText !== 'string')
            return no('invalid', 'the log is not text');
        const entries = fromJsonl(logText);
        if (entries === null)
            return no('invalid', 'the log is not JSON Lines, or a line names a member twice');
        // a DID this code does not resolve (IDNA) is unsupported only once the log holds otherwise: verify decides that order
        const rest = 'error' in where ? did.slice(did.indexOf(':', 'did:webvh:'.length) + 1) : where.rest;
        const r = await verify(entries, { profile: webvh(rest), now: new Date(nowMs), did, ...(subtle !== undefined ? { subtle } : {}) });
        if (!r.ok)
            return no(r.kind, `entry ${r.at + 1}: ${r.reason}`);
        if ('error' in where)
            return no('unsupported', where.error);
        const service = Object.freeze(Object.create(null));
        issued.set(service, Object.freeze({
            did: r.did,
            scid: r.scid,
            method: 'did:webvh',
            origin: where.origin,
            logUrl: where.logUrl,
            versionIds: Object.freeze(r.versions.map((v) => v.versionId)),
            versions: r.versions.length,
            head: r.head.versionId,
            deactivated: r.head.deactivated,
            // a deactivated DID keeps the document of its last head, but signs nothing any more
            validFrom: validFromOf(r.head.versionTime),
            authenticationEntries: Array.isArray(r.head.doc.authentication) ? r.head.doc.authentication.length : 0,
            keys: Object.freeze(r.head.deactivated ? [] : loginKeys(r.head.doc).map((k) => Object.freeze({ id: k.id, multikey: multikey(k.raw) }))),
        }));
        return { ok: true, service, head: r.head, deactivated: r.head.deactivated };
    }
    catch {
        return no('invalid', 'the log cannot be processed');
    }
}
/** The tolerance `verify` gives a `versionTime` ahead of the verifier's clock (its default), in ms. */
const FUTURE_TOLERANCE_MS = 300_000;
/**
 * The earliest verifier time at which a head with this `versionTime` is not
 * "in the future", in the reading `verify` gives a time (did-log/log.ts
 * `timeOf`, `before`): the whole second, and the fraction as digits with
 * its trailing zeros dropped. The log holds at a time `now` in whole
 * milliseconds exactly when `versionTime <= now + tolerance`, so the bound
 * is the time rounded up to the millisecond, less the tolerance.
 */
export function validFromOf(versionTime) {
    const whole = Date.parse(`${versionTime.slice(0, 19)}Z`);
    const frac = (/\.(\d+)(?:Z|\+00:00)$/.exec(versionTime)?.[1] ?? '').replace(/0+$/, '');
    const ms = Number(frac.slice(0, 3).padEnd(3, '0'));
    return whole + ms + (frac.length > 3 ? 1 : 0) - FUTURE_TOLERANCE_MS;
}
/** What a handle this module instance issued stands for. Throws a TypeError for anything else. */
export function serviceOf(handle) {
    const facts = typeof handle === 'object' && handle !== null ? issued.get(handle) : undefined;
    if (facts === undefined)
        throw new TypeError('serviceOf: not a VerifiedService issued by verifyService of this library instance');
    return facts;
}
/** Whether this module instance issued `x` (`verifyService`). */
export const isVerifiedService = (x) => typeof x === 'object' && x !== null && issued.has(x);
/**
 * The derivation context of one key of the person's login identifier toward
 * one service, the HKDF info string: the JCS of a fixed set of members, so
 * every value is delimited and no two contexts share an encoding. `scid`
 * must come from a verified log of the service DID (`serviceOf`);
 * `subjectMethod` is the method of the person's identifier (`did:vh`), so
 * two methods never share keys. A pure function; `jcs` refuses what is not
 * JSON (and throws).
 */
export function keyContext(k, role, index) {
    return jcs({ index, method: k.method, profile: LOGIN_PROFILE, purpose: 'login identifier', role, scid: k.scid, subject_method: k.subjectMethod });
}
