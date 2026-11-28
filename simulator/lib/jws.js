// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// jws — the compact JWS of the login (RFC 7515, section 7.1), EdDSA with
// Ed25519 only (RFC 8037). Experimental.
//
// Writing signs through a capability over raw bytes, never with a private
// key. Reading is strict and never throws: exactly three parts, each
// base64url without padding in its one canonical spelling, header and
// payload JSON objects with no member named twice, `alg` exactly `EdDSA`,
// no `crit` (this code understands no extension, RFC 7515 4.1.11), a
// 64-byte signature. What `jwsSignWith` returns, `jwsRead` takes; else it
// throws and returns nothing.
//
// The module reads no clock and draws no randomness.
import { b64uOf, fromB64u } from './core.js';
import { platformSubtle } from './crypto.js';
import { bad, read } from './caller-input.js';
/**
 * The longest compact JWS `jwsRead` takes, in characters: 256 KiB. The
 * largest body the login profile fetches or answers with is the service's
 * DID log, at most 256 KiB; a Request Object or an ID token is far smaller
 * (16 KiB each). Anything longer is refused before it is split or decoded.
 */
export const JWS_MAX_LENGTH = 256 * 1024;
const te = new TextEncoder();
const B64U = /^[A-Za-z0-9_-]+$/;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const b64uText = (text) => b64uOf(te.encode(text));
/** The bytes of one part, or null: base64url without padding, and the one
 *  spelling of its bytes (re-encoded it gives the same text). */
function partBytes(part) {
    if (!B64U.test(part))
        return null;
    let bytes;
    try {
        bytes = fromB64u(part);
    }
    catch {
        return null;
    }
    return b64uOf(bytes) === part ? bytes : null;
}
/**
 * Whether a JSON text (one JSON.parse took) names a member twice in one
 * object. JSON.parse keeps the last of two equal names silently (RFC 8259
 * 4: "The names within an object SHOULD be unique"); a JWS whose header or
 * payload reads differently in two parsers is refused here. Names are
 * compared after their escapes are decoded (`"a"` and `"\u0061"` are one
 * name). Iterative: the depth of the text does not reach the stack.
 */
function namesTwice(text) {
    const stack = []; // a Set per open object, null per open array
    let atName = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (text[j] !== '"')
                j += text[j] === '\\' ? 2 : 1;
            const top = stack[stack.length - 1];
            if (top && atName) {
                const name = JSON.parse(text.slice(i, j + 1));
                if (top.has(name))
                    return true;
                top.add(name);
                atName = false;
            }
            i = j;
        }
        else if (c === '{') {
            stack.push(new Set());
            atName = true;
        }
        else if (c === '[') {
            stack.push(null);
            atName = false;
        }
        else if (c === '}' || c === ']') {
            stack.pop();
            atName = false;
        }
        else if (c === ',')
            atName = stack[stack.length - 1] instanceof Set;
    }
    return false;
}
/** A JSON object from the bytes of one part, or why not. */
function objectOf(bytes, what) {
    let text;
    // fatal: no replacement of broken UTF-8; ignoreBOM: a byte order mark stays and JSON.parse refuses it
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    }
    catch {
        return `the ${what} is not UTF-8`;
    }
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return `the ${what} is not JSON`;
    }
    if (!isObj(value))
        return `the ${what} is not a JSON object`;
    if (namesTwice(text))
        return `the ${what} names a member twice`;
    return value;
}
/**
 * Split a compact JWS and check its form, without the signature. Nothing in
 * the input makes this throw: every input ends in `ok` or a reason. The
 * result is this call's own: the header and payload are parsed anew, the
 * signing input and the signature are new arrays.
 */
export function jwsRead(compact) {
    const no = (reason) => ({ ok: false, reason });
    try {
        if (typeof compact !== 'string')
            return no('not a string');
        // before anything is split or decoded
        if (compact.length > JWS_MAX_LENGTH)
            return no(`longer than ${JWS_MAX_LENGTH} characters`);
        const parts = compact.split('.');
        if (parts.length !== 3)
            return no('not three parts');
        const [h, p, s] = parts;
        const hb = partBytes(h), pb = partBytes(p), sb = partBytes(s);
        if (hb === null || pb === null || sb === null)
            return no('a part is not base64url without padding');
        const header = objectOf(hb, 'header');
        if (typeof header === 'string')
            return no(header);
        const payload = objectOf(pb, 'payload');
        if (typeof payload === 'string')
            return no(payload);
        if (header.alg !== 'EdDSA')
            return no('alg is not EdDSA');
        if (Object.hasOwn(header, 'crit'))
            return no('crit names an extension this code does not understand');
        if (sb.length !== 64)
            return no('the signature is not 64 bytes');
        return { ok: true, header, payload, signingInput: te.encode(`${h}.${p}`), signature: sb };
    }
    catch {
        return no('cannot be read');
    }
}
/**
 * Raw Ed25519 verification (RFC 8032) on the platform's WebCrypto. Never
 * throws: a key that is not 32 bytes, a signature that is not 64, anything
 * that is not a Uint8Array, or a key WebCrypto refuses is `false`. The
 * three inputs are copied before anything waits.
 */
export async function edVerify(publicKey, bytes, signature) {
    try {
        if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32)
            return false;
        if (!(signature instanceof Uint8Array) || signature.length !== 64)
            return false;
        if (!(bytes instanceof Uint8Array))
            return false;
        const k = new Uint8Array(publicKey), m = new Uint8Array(bytes), sig = new Uint8Array(signature);
        const S = platformSubtle();
        const pub = await S.importKey('raw', k, { name: 'Ed25519' }, false, ['verify']);
        return await S.verify({ name: 'Ed25519' }, pub, sig, m) === true;
    }
    catch {
        return false;
    }
}
/** `jwsRead`, then the signature against a 32-byte Ed25519 public key. Never throws. */
export async function jwsVerify(compact, publicKey) {
    try {
        const r = jwsRead(compact);
        if (!r.ok)
            return r;
        if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32)
            return { ok: false, reason: 'the public key is not 32 bytes' };
        if (!await edVerify(publicKey, r.signingInput, r.signature))
            return { ok: false, reason: 'the signature does not verify' };
        return { ok: true, header: r.header, payload: r.payload };
    }
    catch {
        return { ok: false, reason: 'cannot be verified' };
    }
}
/**
 * Sign a compact JWS: `b64u(JSON(header)).b64u(JSON(payload)).b64u(sig)`.
 * `alg` is set here, as the header's first member; an `alg` in `header`
 * that says anything else, a `crit`, or a header or payload that is not a
 * JSON object is the caller's error. The JSON texts are `JSON.stringify`
 * of the input, members in the order given. Header, payload and `sign` are
 * read once, before anything waits. A `sign` that fails, or answers
 * anything but 64 bytes, ends in an Error (with the failure as its cause);
 * so does a result `jwsRead` would refuse (longer than JWS_MAX_LENGTH, or a
 * member named twice by a `toJSON` of the caller's).
 */
export async function jwsSignWith(header, payload, sign) {
    const who = 'jwsSignWith';
    const o = read(who, () => {
        if (!isObj(header))
            bad(who, 'the header is not an object');
        if (!isObj(payload))
            bad(who, 'the payload is not an object');
        if (typeof sign !== 'function')
            bad(who, 'sign is not a function');
        const headerText = JSON.stringify({ alg: 'EdDSA', ...header });
        const payloadText = JSON.stringify(payload);
        // the texts decide, not the caller's objects: what they say is checked on them
        const h = typeof headerText === 'string' ? JSON.parse(headerText) : undefined;
        const p = typeof payloadText === 'string' ? JSON.parse(payloadText) : undefined;
        if (!isObj(h))
            bad(who, 'the header is not a JSON object');
        if (!isObj(p))
            bad(who, 'the payload is not a JSON object');
        if (h.alg !== 'EdDSA')
            bad(who, 'alg in the header is not EdDSA: this module signs EdDSA only');
        if (Object.hasOwn(h, 'crit'))
            bad(who, 'crit in the header: this module writes no extension');
        return Object.freeze({ input: `${b64uText(headerText)}.${b64uText(payloadText)}`, sign });
    });
    const signBytes = o.sign;
    let sig;
    try {
        sig = await signBytes(te.encode(o.input));
    }
    catch (e) {
        throw new Error(`${who}: the signer failed`, { cause: e });
    }
    if (!(sig instanceof Uint8Array) || sig.length !== 64)
        throw new Error(`${who}: the signer must answer a 64-byte Ed25519 signature`);
    const compact = `${o.input}.${b64uOf(new Uint8Array(sig))}`;
    const back = jwsRead(compact);
    if (!back.ok)
        throw new Error(`${who}: the result does not read as a JWS: ${back.reason}`);
    return compact;
}
