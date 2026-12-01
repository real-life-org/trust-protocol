// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// login/token — the ID token of a login as a service reads it.
// Experimental.
//
// `checkIdToken` checks a token against the verified head of the person's
// DID log that came with it: its form, the key, the signature, and every
// claim but the time. It holds no state and reads no clock: whether the
// token is inside its window, and whether its nonce is open, is decided in
// the one step that admits a login, with the time of that step
// (`tokenWindowHolds`). It never throws for what a token or a log says.
//
// The rules are those the wallet side of this library writes by
// (login/holder.ts): `typ` `JWT`; `kid` exactly
// `<DID>?versionId=<head>#key-1`; the head's document names exactly one key
// a login can use, `<DID>#key-1` (`loginKeys`); `iss` and `sub` the DID;
// `aud` the service's whole `client_id`; the nonce of the attempt; `exp`
// exactly `TOKEN_LIFETIME_S` after `iat`.
//
// `readProfileClaims` takes the name and the picture out of a checked
// token, each only where the one rule of login/given.ts takes it.
import { loginKeys } from '../did-log/log.js';
import { jwsRead, jwsVerify } from '../jws.js';
import { freezeDeep } from '../util-freeze.js';
import { givenOf } from './given.js';
import { CLOCK_SKEW_S, ID_TOKEN_TYP, SERVICE_KEY_FRAGMENT, TOKEN_LIFETIME_S } from './profile.js';
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * Check an ID token against the verified head of the log it came with.
 * Caller's errors (a TypeError, before anything waits): a `did`, an
 * `audience` or a `nonce` that is not text or is empty, a `head` that is no
 * verified version. Nothing in `token` makes this throw.
 */
export async function checkIdToken(token, expected) {
    const who = 'checkIdToken';
    if (!isObj(expected))
        throw new TypeError(`${who}: the expectation is not an object`);
    const did = expected.did, head = expected.head, audience = expected.audience, nonce = expected.nonce, subtle = expected.subtle;
    for (const [name, v] of [['did', did], ['audience', audience], ['nonce', nonce]])
        if (typeof v !== 'string' || v === '')
            throw new TypeError(`${who}: ${name} is not text`);
    if (!isObj(head) || typeof head.versionId !== 'string' || !isObj(head.doc) || typeof head.deactivated !== 'boolean')
        throw new TypeError(`${who}: head is not a version of a verified log`);
    const versionId = head.versionId, doc = head.doc, deactivated = head.deactivated;
    const no = (reason) => ({ ok: false, reason });
    try {
        const read = jwsRead(token);
        if (!read.ok)
            return no(read.reason);
        if (read.header.typ !== ID_TOKEN_TYP)
            return no(`typ is not ${ID_TOKEN_TYP}`);
        if (deactivated)
            return no('the DID is deactivated');
        // the one key a login can use at this head, under the fixed fragment: the rule the wallet side writes by
        const usable = loginKeys(doc);
        const key = usable.length === 1 && usable[0].id === `${did}#${SERVICE_KEY_FRAGMENT}` ? usable[0] : null;
        if (key === null)
            return no(`the head does not name exactly one key for the login, #${SERVICE_KEY_FRAGMENT}`);
        if (read.header.kid !== `${did}?versionId=${versionId}#${SERVICE_KEY_FRAGMENT}`)
            return no('kid is not the key of the DID under the head of its log');
        const checked = await jwsVerify(token, key.raw, subtle);
        if (!checked.ok)
            return no(checked.reason);
        const c = checked.payload;
        if (c.iss !== did || c.sub !== did)
            return no('iss and sub are not the DID');
        if (c.aud !== audience)
            return no('another audience');
        if (c.nonce !== nonce)
            return no('another nonce');
        const iat = c.iat, exp = c.exp;
        if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp))
            return no('iat or exp is not a whole number of seconds');
        if (exp !== iat + TOKEN_LIFETIME_S)
            return no(`exp is not ${TOKEN_LIFETIME_S} s after iat`);
        return { ok: true, iat: iat, exp: exp, claims: freezeDeep(c) };
    }
    catch {
        return no('cannot be checked');
    }
}
/**
 * The one rule for the window of a token at a service: at `nowMs`, `iat`
 * lies at most `CLOCK_SKEW_S` ahead and `exp` has not come (half-open, like
 * the window of a request). Asked in the step that admits a login, with
 * the time of that step. Never throws.
 */
export function tokenWindowHolds(t, nowMs) {
    if (t === null || typeof t !== 'object' || !Number.isSafeInteger(t.iat) || !Number.isSafeInteger(t.exp) || !Number.isSafeInteger(nowMs))
        return false;
    const s = Math.floor(nowMs / 1000);
    return t.iat <= s + CLOCK_SKEW_S && s < t.exp;
}
/**
 * The name and the picture of a checked token's claims, each only where
 * the one rule of login/given.ts takes it; what does not fit is left out
 * and the login stands. Never throws; the result is frozen.
 */
export function readProfileClaims(claims) {
    const c = isObj(claims) ? claims : {};
    return givenOf(Object.hasOwn(c, 'name') ? c.name : undefined, Object.hasOwn(c, 'picture') ? c.picture : undefined);
}
