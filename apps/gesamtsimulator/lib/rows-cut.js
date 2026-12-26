// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// rows-cut — the lossless cut of a holder state into logical rows, and its join (fine sketch "the holder state as
// rows", 12.2, 12.5 and 12.6; step 4 of 12.10). Private: in no entry point, and nothing uses it yet. No physical
// keys, no row ids, no tree (the diff of two states is rows-diff.ts, by this table): what a row IS, logically, and
// that cutting and joining lose nothing.
//
// One table (`CUT`) is the single place that says how a state is cut and joined; `cut` and `join` are generic over
// it. Each row kind has a stable tag (a fixed text, today equal to the dotted path of the field in state.ts, so
// that a later rename of a field moves no row: the tag stays and `at` changes), where it sits in the state, its
// kind and, for keyed collections, the field that repeats the key (the codec's `keyed`):
//
//   scalar  one small value at `at` (a number or a decimal text), a row of its own so that the rows every commit
//           rewrites (`commitSeq`, `lastWhen`) are tiny
//   value   one entry: the whole part at `at`, an array with its order exactly as it stands
//   map     a record: one row per key (key segments: 1)
//   map2    a record of records: one row per (outer key, inner key) (key segments: 2)
//
// Every object on the way to a row is a wrapper (the root, `register`, `messages`, `recognition.register`, …).
// A wrapper has exactly the members the table names; a member is optional when every row below it is optional
// and its wrapper is not optional as a whole. The optional members of one wrapper stand together: all are there or
// none is (so `recognition` always holds its phase, and its register and anchors are there together or not at
// all; which phase holds them is the codec's to say).
//
// Presence. A map that is present and empty is a marker row: its path with no key segment and the text `{}`; a
// non-empty map has none. In a map of maps an inner map that is present and empty is a marker row at [outer]
// with the text `{}`. An absent optional part has no row. A value row carries its value whatever it is, the empty
// array included. So absent, present-empty and present-with-entries are three different sets of rows, and a
// marker beside entries of the same map is a contradiction `join` refuses.
//
// Fragments. A row's text is the canonical JSON (`jcs`) of its entry. An entry whose text is longer than
// FRAGMENT_BYTES of UTF-8 is cut into n ≥ 2 fragments by the one cut rule of the rows (rows-format.ts
// `cutByBytes`: greedy by whole code points), each a row with the same path and `frag: { i, n }`. There is
// exactly one valid fragmentation of a text; `join` holds the fragments to it.
//
// Path encoding. `pathText` (canonical JSON of [tag, ...key]) and `fragText` (canonical JSON of
// [[tag, ...key], i, n]) are the one encoding of a logical path; rows-key.ts derives the physical key of a row from it.
//
// `cut` runs on the ORIGINAL object and checks, before it projects anything, what a flat table would erase:
// unknown and missing members, a record that is an array and the other way round, symbol keys, non-enumerable
// own properties, accessors, exotic containers, `undefined`, keys that are not well-formed Unicode. Each member
// is read once, by its descriptor. What lies inside an entry is not the cut's: it is carried whole as `jcs`
// writes it (which refuses what is not JSON), and judged by the codec. `join` returns what the rows say, in the
// enumeration order `JSON.parse(jcs(state))` has, and does not validate with the codec or migrate: the caller
// admits the state. What `join` cannot see by itself: a map entry whose row is missing (completeness of a set of
// rows is the tree's, in a later step).
//
// Every refusal is a `CutError` with a code, a class (`unknown`: a part or version this library does not know,
// reported only when nothing else is wrong; `malformed`: everything else) and the path, `$`-rooted and dotted as
// the codec names it. Nothing a state or a row list can contain makes `cut` or `join` throw anything else: both
// take what they are given over once, whole, at the boundary, into owned data (`owned` for every value `cut` writes, `readRows` for `join`; a read that fails is `unreadable`, and the
// value it threw is never looked at), and judge only that. `unknown` is one verdict (`Verdict`): a tag, a member
// or a version this cut does not know, in a row or a member that is otherwise well-formed JSON.
import { jcs } from './core.js';
import { cutByBytes } from './rows-format.js';
/** The version of the cut this library writes and reads. It is the one number for everything a reader of state rows must
 *  know, the version of the family `r` of the logical rows (rows-logical.ts), and rises with any of it: version 3 is
 *  the cut of codec 17, whose state has the views of the star and the group star as parts of their own
 *  (`trustViews`); its rows are bound by the root of a tree, as those of version 2 were (the cut of codecs 15 and
 *  16). No device has stored version 1 or 2; they are unknown here. */
export const CUT_VERSION = 3;
/** The most bytes of UTF-8 a row's text carries (a value of the record store carries 256 KiB). */
export const FRAGMENT_BYTES = 192 * 1024;
const UNKNOWN = new Set(['version-unknown', 'unknown-member', 'unknown-tag']);
/** A state or a row list the cut refuses. `kind`: `unknown` for a part or version this library does not know. */
export class CutError extends Error {
    code;
    kind;
    path;
    constructor(code, path, message) {
        super(`${code} at ${path}: ${message}`);
        this.name = 'CutError';
        this.code = code;
        this.kind = UNKNOWN.has(code) ? 'unknown' : 'malformed';
        this.path = path;
    }
}
// ── the table ──────────────────────────────────────────────────────────
const part = (tag, kind, extra = {}) => Object.freeze({ tag, at: Object.freeze(tag.split('.')), kind, optional: extra.optional === true, ...(extra.id !== undefined ? { id: extra.id } : {}), ...(extra.shape !== undefined ? { shape: extra.shape } : {}) });
const ARRAY = { shape: 'array' };
const RECORD = { shape: 'record' };
const OPT = { optional: true };
/** The cut of version 3 (codec 17: every field of state.ts). */
export const CUT = Object.freeze([
    part('codec', 'scalar'),
    part('commitSeq', 'scalar'),
    part('lastWhen', 'scalar'),
    part('profile', 'value', RECORD),
    part('register.labels', 'value', ARRAY),
    part('register.pairNonces', 'map'),
    part('register.carriers', 'map'),
    part('register.devices', 'value', RECORD),
    part('register.community', 'value'),
    part('register.lineage', 'value', ARRAY),
    part('addresses.keys', 'map'),
    part('addresses.tombstones', 'value', ARRAY),
    part('contacts', 'map', { id: 'id' }),
    part('relationships', 'map', { id: 'id' }),
    part('entryOrder.nextPos', 'scalar'),
    part('entryOrder.heads', 'value', ARRAY),
    part('openings.count', 'scalar'),
    part('openings.led', 'map'),
    part('groups', 'map', { id: 'id' }),
    // a view once, under its digest: the row a delivery to many recipients shares
    part('trustViews.star', 'map'),
    part('trustViews.groupStar', 'map'),
    part('effects', 'map'),
    part('outbox', 'map'),
    part('duties', 'map', { id: 'id' }),
    part('rotations', 'map', { id: 'id' }),
    part('prompts', 'map', { id: 'id' }),
    part('acts', 'map', { id: 'actId' }),
    part('encounter.challenges', 'map', { id: 'value' }),
    part('encounter.records', 'map', { id: 'own' }),
    part('encounter.introductions', 'map', { id: 'key' }),
    part('encounter.offers', 'map', { id: 'id' }),
    part('encounter.designators', 'map'),
    part('encounter.declarations', 'map'),
    part('joining.preludes', 'map'),
    part('joining.invites', 'map', { id: 'credDigest' }),
    part('joining.surfaced', 'value', ARRAY),
    part('joining.declined', 'value', ARRAY),
    part('messages.records', 'map2'),
    part('messages.inbox', 'map', { id: 'id' }),
    part('messages.rates', 'map'),
    part('messages.ready', 'value', ARRAY),
    part('messages.blocked', 'value', ARRAY),
    part('sharedConnect.enactments', 'map', { id: 'id' }),
    part('logins.services', 'map'),
    part('own.records', 'map'),
    part('own.envelopes', 'map'),
    part('own.acks', 'map'),
    part('own.legacy', 'value', ARRAY),
    // the phase is always there; the register and the anchors only while it is `active`
    part('recognition.phase', 'scalar'),
    part('recognition.anchors', 'map', OPT),
    part('recognition.register.pairs', 'map', OPT),
    part('recognition.register.facts', 'value', { ...RECORD, ...OPT }),
    part('recognition.register.rest', 'value', { ...RECORD, ...OPT }),
    part('recognition.register.old', 'scalar', OPT),
]);
/** For rows-diff.ts. */
export const isPart = (m) => Object.hasOwn(m, 'kind');
/** Whether the member `name` of the wrapper `node` may be lacking, where `has` says which of its members are
 *  there: it is one of the wrapper's optional members and none of them is there. The optional members of one
 *  wrapper stand together, all or none; `cut`, `join` and every other walk of the table ask here. */
export const mayBeLacking = (node, name, has) => {
    if (!node.mayLack.has(name))
        return false;
    for (const other of node.mayLack)
        if (has(other))
            return false;
    return true;
};
function tableOf(parts) {
    const under = (at) => parts.filter((p) => at.every((k, i) => p.at[i] === k));
    const allOptional = (at) => under(at).every((p) => p.optional);
    /** a member is optional when everything below it is and its wrapper is not optional as a whole */
    const optionalAt = (at) => allOptional(at) && (at.length === 1 || !allOptional(at.slice(0, -1)));
    const build = (at) => {
        const members = new Map();
        const mayLack = new Set();
        for (const p of under(at)) {
            const name = p.at[at.length];
            if (members.has(name))
                continue;
            members.set(name, p.at.length === at.length + 1 ? p : build([...at, name]));
            if (optionalAt([...at, name]))
                mayLack.add(name);
        }
        return { at, members, mayLack };
    };
    const byTag = new Map(parts.map((p) => [p.tag, p]));
    if (byTag.size !== parts.length)
        throw new TypeError('rows-cut: a tag stands twice');
    return { root: build([]), byTag };
}
const TABLES = new Map([[CUT_VERSION, tableOf(CUT)]]);
/** The table of a cut version; `version-unknown` for any other value. For rows-diff.ts. */
export function tableFor(version) {
    // the version is never formatted: it may be anything
    const t = typeof version === 'number' ? TABLES.get(version) : undefined;
    if (t === undefined)
        throw new CutError('version-unknown', '$', 'no cut of this version');
    return t;
}
// ── paths and fragments ────────────────────────────────────────────────
/** The one text encoding of a logical path: canonical JSON of [tag, ...key]. */
export const pathText = (path) => jcs([path.tag, ...path.key]);
/** The one text encoding of a fragment: canonical JSON of [[tag, ...key], i, n]. */
export const fragText = (path, frag) => jcs([[path.tag, ...path.key], frag.i, frag.n]);
/** The canonical fragmentation of a row text: one piece when it fits in FRAGMENT_BYTES, else n ≥ 2. */
export const fragmentsOf = (text) => cutByBytes(text, FRAGMENT_BYTES);
/** The path as the codec names it: `$`, then `.segment` for each. For rows-diff.ts. */
export const show = (segments) => '$' + segments.map((k) => '.' + k).join('');
/** Whether two row lists are the same, row for row. */
export function rowsEqual(a, b) {
    if (a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i], y = b[i];
        if (pathText(x.path) !== pathText(y.path) || x.text !== y.text)
            return false;
        if ((x.frag === undefined) !== (y.frag === undefined))
            return false;
        if (x.frag !== undefined && (x.frag.i !== y.frag.i || x.frag.n !== y.frag.n))
            return false;
    }
    return true;
}
// ── reading at the boundary ────────────────────────────────────────────
// Everything foreign (the state, the row list) is read here and only here, each value once, into owned data. A read
// that fails (a proxy's trap, a revoked proxy, a getter that throws) is `unreadable`; the value thrown is never
// looked at, so nothing it is can escape. Everything after works on owned data, outside any catch.
const wellFormed = (s) => s.isWellFormed();
/** one reflective read of a foreign value: what it gives, or `unreadable` at `at` (a path, or a function that
 *  forms it: formed only for the refusal) */
function read(at, what, fn) {
    try {
        return fn();
    }
    catch {
        throw new CutError('unreadable', typeof at === 'string' ? at : at(), `${what} could not be read`);
    }
}
const isPlainProto = (proto) => proto === Object.prototype || proto === null;
/**
 * The own members of a plain record, each read once by its descriptor: refuses anything that is not a plain
 * record (an array, null, a primitive, a function, a container of another prototype), and symbol keys,
 * non-enumerable members, accessors, `undefined` and keys that are not well-formed Unicode.
 */
/** For rows-diff.ts too. */
export function membersOf(o, at) {
    const where = show(at);
    if (o === null || typeof o !== 'object' || read(where, 'the value', () => Array.isArray(o)))
        throw new CutError('not-object', where, 'a record expected');
    if (!isPlainProto(read(where, 'the prototype', () => Object.getPrototypeOf(o))))
        throw new CutError('not-object', where, 'a plain record expected (an exotic container)');
    const keys = read(where, 'the members', () => Reflect.ownKeys(o));
    const out = [];
    for (const k of keys) {
        if (typeof k === 'symbol')
            throw new CutError('not-json', where, 'a symbol key');
        if (!wellFormed(k))
            throw new CutError('not-json', where, 'a key that is not well-formed Unicode');
        // the member's path is formed only for a refusal: this runs once per entry of every map a commit replaced
        const d = read(() => show([...at, k]), 'the member', () => Object.getOwnPropertyDescriptor(o, k));
        if (d === undefined)
            throw new CutError('unreadable', show([...at, k]), 'a member that is listed and not there');
        if (!d.enumerable)
            throw new CutError('not-json', show([...at, k]), 'a non-enumerable own property');
        if (!Object.hasOwn(d, 'value'))
            throw new CutError('not-json', show([...at, k]), 'an accessor');
        if (d.value === undefined)
            throw new CutError('not-json', show([...at, k]), 'undefined');
        out.push([k, d.value]);
    }
    return out;
}
/**
 * A foreign value taken over once, whole, into owned plain data: every container is read once by its
 * descriptors (never by a getter, never enumerated twice), every primitive is judged, and what comes back shares
 * nothing with the caller. A read that fails is `unreadable`; what is no JSON (an accessor, a hole, a symbol key,
 * `undefined`, a function, a BigInt, a number that is not finite, text that is not well-formed, a container of
 * another prototype, a list with a member beside its elements, a cycle, a nesting deeper than the stack carries)
 * is `not-json`. Everything after works on the copy alone. The one take-over, for `cut` and rows-diff.ts.
 */
export function owned(v, at) {
    // every read of the caller's value inside is guarded and ends as a CutError, so anything else that comes out
    // is the walk's own end: a value nested deeper than the stack carries
    try {
        return ownedIn(v, at, new Set());
    }
    catch (e) {
        if (e instanceof CutError)
            throw e;
        throw new CutError('not-json', show(at), 'nested too deep');
    }
}
function ownedIn(v, at, above) {
    if (v === null || typeof v === 'boolean')
        return v;
    if (typeof v === 'string') {
        if (!wellFormed(v))
            throw new CutError('not-json', show(at), 'text that is not well-formed Unicode');
        return v;
    }
    if (typeof v === 'number') {
        if (!Number.isFinite(v))
            throw new CutError('not-json', show(at), 'a number that is not finite');
        return v;
    }
    if (typeof v !== 'object')
        throw new CutError('not-json', show(at), 'no JSON value');
    const where = show(at);
    if (above.has(v))
        throw new CutError('not-json', where, 'a cycle');
    const array = read(where, 'the value', () => Array.isArray(v));
    const proto = read(where, 'the prototype', () => Object.getPrototypeOf(v));
    if (array ? proto !== Array.prototype : !isPlainProto(proto))
        throw new CutError('not-json', where, 'a container of another prototype');
    above.add(v);
    let out;
    if (array) {
        const length = read(where, 'the length', () => Object.getOwnPropertyDescriptor(v, 'length'))?.value;
        if (!Number.isSafeInteger(length) || length < 0)
            throw new CutError('unreadable', where, 'a list without a length');
        // a list holds its elements and its length and nothing else: a further own member (a name, a symbol) has
        // no place in JSON and would vanish in the text
        const keys = read(where, 'the members', () => Reflect.ownKeys(v));
        if (keys.length !== length + 1)
            throw new CutError('not-json', where, 'a list with a member that is no element (or with a hole)');
        const list = [];
        for (let i = 0; i < length; i++) {
            const here = [...at, String(i)];
            const d = read(() => show(here), 'the member', () => Object.getOwnPropertyDescriptor(v, String(i)));
            if (d === undefined)
                throw new CutError('not-json', show(here), 'a hole');
            if (!Object.hasOwn(d, 'value'))
                throw new CutError('not-json', show(here), 'an accessor');
            if (d.value === undefined)
                throw new CutError('not-json', show(here), 'undefined');
            list.push(ownedIn(d.value, here, above));
        }
        out = list;
    }
    else {
        out = record(membersOf(v, at).map(([k, x]) => [k, ownedIn(x, [...at, k], above)]), at);
    }
    above.delete(v);
    return out;
}
/** the canonical text of owned data (`owned`): nothing of the caller is read here. For rows-diff.ts too. */
export function textOf(own, at) {
    try {
        return jcs(own);
    }
    catch {
        throw new CutError('not-json', show(at), 'no JSON value');
    }
}
/** The form the table names at the top of a value row, for `cut` (on the state) and `join` (on the parsed text):
 *  one rule for both (and rows-diff.ts). */
export function checkShape(p, v, where) {
    if (p.shape === undefined)
        return;
    const array = read(where, 'the value', () => Array.isArray(v));
    if (p.shape === 'array') {
        if (!array || read(where, 'the prototype', () => Object.getPrototypeOf(v)) !== Array.prototype)
            throw new CutError('not-array', where, 'an array expected');
        return;
    }
    if (v === null || typeof v !== 'object' || array || !isPlainProto(read(where, 'the prototype', () => Object.getPrototypeOf(v))))
        throw new CutError('not-object', where, 'a plain record expected');
}
/** An entry of a map whose table names an id field carries its key there: one rule for `cut` (on the owned copy),
 *  `join` (on the parsed text) and rows-diff.ts. `own` is owned or parsed data, never a caller's object. */
export function checkId(p, key, own, where) {
    if (p.id === undefined)
        return;
    if (own === null || typeof own !== 'object' || Array.isArray(own) || !Object.hasOwn(own, p.id) || own[p.id] !== key) {
        throw new CutError('id-differs', where, `the entry's ${p.id} is not its key`);
    }
}
/**
 * The one verdict of a refusal (build rule 9). Something malformed is the answer as soon as it is found; an
 * unknown part (a member, a tag) is held until everything else has been judged and is the answer only then.
 * For rows-diff.ts too.
 */
export class Verdict {
    #unknown = null;
    unknown(e) { this.#unknown ??= e; }
    /** after everything else was judged: the unknown part, if one was found */
    settle() { if (this.#unknown !== null)
        throw this.#unknown; }
}
// ── cut ────────────────────────────────────────────────────────────────
/** The rows of one entry: its path, and its text as one row or as its canonical fragments; frozen. The one place
 *  that makes rows (cut, and rows-diff.ts for what changed). */
export function rowsOf(tag, key, text) {
    const path = Object.freeze({ tag, key: Object.freeze([...key]) });
    const parts = fragmentsOf(text);
    if (parts.length === 1)
        return [Object.freeze({ path, text })];
    return parts.map((t, i) => Object.freeze({ path, frag: Object.freeze({ i, n: parts.length }), text: t }));
}
function emit(out, tag, key, text) {
    const rows = rowsOf(tag, key, text);
    const pt = pathText(rows[0].path);
    for (const row of rows)
        out.push({ pt, row });
}
/** A scalar or value part of `cut` and rows-diff.ts: taken over once; the form and the text judged on the copy. */
export function partText(p, v) {
    const own = owned(v, p.at);
    checkShape(p, own, show(p.at));
    return textOf(own, p.at);
}
/** A map entry of `cut` and rows-diff.ts: taken over once, its id checked on the copy, its canonical text. */
export function entryText(p, key, v) {
    const at = [...p.at, ...key];
    const own = owned(v, at);
    if (key.length === 1)
        checkId(p, key[0], own, show(at));
    return textOf(own, at);
}
function cutPart(p, v, out) {
    if (p.kind === 'scalar' || p.kind === 'value') {
        emit(out, p.tag, [], partText(p, v));
        return;
    }
    const entries = membersOf(v, p.at);
    if (entries.length === 0) {
        emit(out, p.tag, [], '{}');
        return;
    }
    for (const [k, e] of entries) {
        if (p.kind === 'map') {
            emit(out, p.tag, [k], entryText(p, [k], e));
            continue;
        }
        const inner = membersOf(e, [...p.at, k]);
        if (inner.length === 0) {
            emit(out, p.tag, [k], '{}');
            continue;
        }
        for (const [j, x] of inner)
            emit(out, p.tag, [k, j], entryText(p, [k, j], x));
    }
}
/**
 * Cut a state into its rows, in the order of their `pathText` (fragments by index). Refuses with a `CutError`
 * (see the head of this file); an unknown member is the answer only when nothing else is wrong.
 */
export function cut(state, version = CUT_VERSION) {
    const table = tableFor(version);
    const out = [];
    const verdict = new Verdict();
    const walk = (node, o) => {
        const have = new Map(membersOf(o, node.at));
        for (const [k, v] of have) {
            if (node.members.has(k))
                continue;
            // what this cut does not know is unknown only if it is JSON; else the state is malformed
            owned(v, [...node.at, k]);
            verdict.unknown(new CutError('unknown-member', show([...node.at, k]), 'a member the cut does not know'));
        }
        for (const [name, m] of node.members) {
            if (!have.has(name)) {
                if (mayBeLacking(node, name, (k) => have.has(k)))
                    continue;
                throw new CutError('missing', show([...node.at, name]), 'a member the cut requires');
            }
            const v = have.get(name);
            if (isPart(m))
                cutPart(m, v, out);
            else
                walk(m, v);
        }
    };
    walk(table.root, state);
    verdict.settle();
    // a stable sort: the fragments of one path stay in their order
    out.sort((a, b) => (a.pt < b.pt ? -1 : a.pt > b.pt ? 1 : 0));
    return out.map((x) => x.row);
}
/** an object that is not an array, read safely */
const isRecordAt = (x, where) => x !== null && typeof x === 'object' && !read(where, 'the value', () => Array.isArray(x));
/** a member of a foreign object, read once */
const field = (o, k, where) => read(where, `the member ${k}`, () => o[k]);
function readRow(r, index) {
    const where = `rows[${index}]`;
    const bad = (why) => { throw new CutError('row-malformed', where, why); };
    if (!isRecordAt(r, where))
        return bad('a row is an object');
    const path = field(r, 'path', where), frag = field(r, 'frag', where), text = field(r, 'text', where);
    if (!isRecordAt(path, where))
        return bad('a path is an object');
    const tag = field(path, 'tag', where), keyIn = field(path, 'key', where);
    if (typeof tag !== 'string' || !wellFormed(tag))
        return bad('a tag is well-formed text');
    if (keyIn === null || typeof keyIn !== 'object' || !read(where, 'the key', () => Array.isArray(keyIn)))
        return bad('a key is a list');
    const length = read(where, 'the key', () => keyIn.length);
    if (!Number.isSafeInteger(length) || length < 0)
        return bad('a key is a list');
    const key = [];
    for (let i = 0; i < length; i++) {
        const k = read(where, 'a key segment', () => keyIn[i]);
        if (typeof k !== 'string' || !wellFormed(k))
            return bad('a key segment is well-formed text');
        key.push(k);
    }
    if (typeof text !== 'string' || !wellFormed(text))
        return bad('a row text is well-formed text');
    let f = null;
    if (frag !== undefined) {
        if (!isRecordAt(frag, where))
            return bad('fragment coordinates are an object');
        const i = field(frag, 'i', where), n = field(frag, 'n', where);
        if (!Number.isSafeInteger(i) || !Number.isSafeInteger(n))
            return bad('fragment coordinates are whole numbers');
        f = { i: i, n: n };
    }
    return { tag, key, frag: f, text, at: show([tag, ...key]) };
}
/** How deep `inOrder` follows a value; a deeper one is left to `jcs`. */
const ORDER_DEPTH = 64;
/** Whether every record in a parsed JSON value enumerates its members in the order `jcs` writes them (ascending
 *  UTF-16 units), down to `depth` levels of containers; false for a value nested deeper. */
function inOrder(v, depth) {
    if (v === null || typeof v !== 'object')
        return true;
    if (depth === 0)
        return false;
    if (Array.isArray(v)) {
        for (const x of v)
            if (typeof x === 'object' && !inOrder(x, depth - 1))
                return false;
        return true;
    }
    let last = null;
    for (const k of Object.keys(v)) {
        if (last !== null && last >= k)
            return false;
        last = k;
        const x = v[k];
        if (typeof x === 'object' && !inOrder(x, depth - 1))
            return false;
    }
    return true;
}
/**
 * Whether `text` is the canonical form (`jcs`) of `value`, which was parsed from it. The answer is always that of
 * `jcs(value) === text`; throws where `jcs` throws.
 *
 * Most texts are judged without `jcs`. On what `JSON.parse` returned, `JSON.stringify` differs from `jcs` in three
 * things only: it writes members in enumeration order (excluded by `inOrder`), a string that is not well-formed as
 * an escape `\ud…` where `jcs` throws (excluded where the text holds no such escape), and a number that is not
 * finite (`1e999`) as `null` where `jcs` throws (then it is not the text). Where all three are excluded and it
 * gives the text, `jcs` gives it too. Everything else, a value nested deeper than ORDER_DEPTH included (`jcs` may
 * end on the stack), is judged by `jcs` itself: no text is refused here.
 */
function isCanonical(text, value) {
    if (!text.includes('\\ud') && inOrder(value, ORDER_DEPTH) && JSON.stringify(value) === text)
        return true;
    return jcs(value) === text;
}
/** The row list read once, row by row, into owned data. */
function readRows(rows) {
    if (rows === null || typeof rows !== 'object' || !read('rows', 'the list', () => Array.isArray(rows)))
        throw new CutError('row-malformed', 'rows', 'a list of rows expected');
    const length = read('rows', 'the list', () => rows.length);
    if (!Number.isSafeInteger(length) || length < 0)
        throw new CutError('row-malformed', 'rows', 'a list of rows expected');
    const out = [];
    for (let i = 0; i < length; i++)
        out.push(readRow(read(`rows[${i}]`, 'the row', () => rows[i]), i));
    return out;
}
/** a record with members inserted in the order `jcs` writes them, so that it enumerates as the parsed text does
 *  (integer-like keys first, as JavaScript lists them); `__proto__` becomes an own member. Two entries for one
 *  member are refused, never one written over the other. */
function record(entries, at) {
    const o = {};
    const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [k, v] of sorted) {
        if (Object.hasOwn(o, k))
            throw new CutError('duplicate', show([...at, k]), 'two rows for one member');
        Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    return o;
}
/**
 * Join rows into a state: refuses (CutError) what is not the cut of some state, then builds the state, observably
 * identical to `JSON.parse(jcs(state))` of the state they were cut from. No codec, no migration. A map entry whose
 * row is missing is not seen here (see the head of this file).
 */
export function join(rows, version = CUT_VERSION) {
    const table = tableFor(version);
    const verdict = new Verdict();
    // group by path: one plain row, or the fragments of one text
    const groups = new Map();
    for (const r of readRows(rows)) {
        const pt = pathText({ tag: r.tag, key: r.key });
        let g = groups.get(pt);
        if (g === undefined) {
            g = { tag: r.tag, key: r.key, at: r.at, plain: null, frags: new Map() };
            groups.set(pt, g);
        }
        if (r.frag === null) {
            if (g.plain !== null || g.frags.size > 0)
                throw new CutError('duplicate', r.at, 'the same path twice');
            g.plain = r.text;
        }
        else {
            if (g.plain !== null)
                throw new CutError('duplicate', r.at, 'the same path twice (a row and fragments)');
            if (g.frags.has(r.frag.i))
                throw new CutError('duplicate', r.at, `fragment ${r.frag.i} twice`);
            g.frags.set(r.frag.i, r);
        }
    }
    const gathered = new Map();
    for (const g of groups.values()) {
        // the text: a plain row within the bound, or the canonical fragmentation of one text
        let text;
        if (g.plain !== null) {
            if (fragmentsOf(g.plain).length !== 1)
                throw new CutError('fragment', g.at, `a row text over ${FRAGMENT_BYTES} bytes is not cut into fragments`);
            text = g.plain;
        }
        else {
            const fs = [...g.frags.values()];
            const n = fs[0].frag.n;
            if (n < 2)
                throw new CutError('fragment', g.at, 'a fragmented text has at least two fragments');
            if (fs.some((f) => f.frag.n !== n))
                throw new CutError('fragment', g.at, 'fragments of one text with differing counts');
            if (fs.some((f) => f.frag.i < 0 || f.frag.i >= n))
                throw new CutError('fragment', g.at, 'a fragment index out of range');
            if (fs.length !== n)
                throw new CutError('fragment', g.at, `${fs.length} of ${n} fragments`);
            const parts = [];
            for (let i = 0; i < n; i++)
                parts.push(g.frags.get(i).text);
            text = parts.join('');
            const canonical = fragmentsOf(text);
            if (canonical.length !== n || canonical.some((c, i) => c !== parts[i]))
                throw new CutError('fragment', g.at, 'the fragments are not the canonical cut of their text');
        }
        // the text is the canonical form of what it parses to (no white space, no member twice, numbers as jcs writes
        // them): judged for every row, an unknown tag included, before the tag is looked up
        let value;
        try {
            value = JSON.parse(text);
        }
        catch {
            throw new CutError('not-canonical', g.at, 'the row text is no JSON');
        }
        let canonical;
        try {
            canonical = isCanonical(text, value);
        }
        catch {
            throw new CutError('not-canonical', g.at, 'the row text has no canonical form');
        }
        if (!canonical)
            throw new CutError('not-canonical', g.at, 'the row text is not the canonical form of its content');
        const p = table.byTag.get(g.tag);
        if (p === undefined) {
            verdict.unknown(new CutError('unknown-tag', g.at, 'a tag the cut does not know'));
            continue;
        }
        const k = g.key.length;
        const max = p.kind === 'map' ? 1 : p.kind === 'map2' ? 2 : 0;
        if (k > max)
            throw new CutError('key-count', g.at, `a ${p.kind} row has at most ${max} key segments`);
        let got = gathered.get(p);
        if (got === undefined) {
            got = { marker: false, entries: new Map(), inner: new Map() };
            gathered.set(p, got);
        }
        if (p.kind === 'scalar' || p.kind === 'value') {
            checkShape(p, value, g.at);
            got.value = value;
            continue;
        }
        const isMarker = k < max;
        if (isMarker && text !== '{}')
            throw new CutError('not-marker', g.at, 'a row with fewer key segments than an entry is the marker {}');
        if (k === 0) {
            got.marker = true;
            continue;
        }
        if (p.kind === 'map') {
            checkId(p, g.key[0], value, g.at);
            got.entries.set(g.key[0], value);
            continue;
        }
        let inner = got.inner.get(g.key[0]);
        if (inner === undefined) {
            inner = { marker: false, entries: new Map() };
            got.inner.set(g.key[0], inner);
        }
        if (k === 1)
            inner.marker = true;
        else
            inner.entries.set(g.key[1], value);
    }
    // contradictions: a marker beside entries of the same map
    for (const [p, got] of gathered) {
        if (got.marker && (got.entries.size > 0 || got.inner.size > 0))
            throw new CutError('contradiction', show(p.at), 'an empty marker beside entries');
        for (const [k, inner] of got.inner)
            if (inner.marker && inner.entries.size > 0)
                throw new CutError('contradiction', show([...p.at, k]), 'an empty marker beside entries');
    }
    const present = (node) => [...node.members.values()].some((m) => (isPart(m) ? gathered.has(m) : present(m)));
    const build = (node) => {
        const out = [];
        const has = (m) => (isPart(m) ? gathered.has(m) : present(m));
        for (const [name, m] of node.members) {
            if (!has(m)) {
                if (mayBeLacking(node, name, (k) => has(node.members.get(k))))
                    continue;
                throw new CutError('missing', show([...node.at, name]), 'a part the cut requires has no row');
            }
            if (!isPart(m)) {
                out.push([name, build(m)]);
                continue;
            }
            const got = gathered.get(m);
            if (m.kind === 'scalar' || m.kind === 'value')
                out.push([name, got.value]);
            else if (m.kind === 'map')
                out.push([name, record(got.entries, m.at)]);
            else
                out.push([name, record([...got.inner].map(([k, inner]) => [k, record(inner.entries, [...m.at, k])]), m.at)]);
        }
        return record(out, node.at);
    };
    const state = build(table.root);
    verdict.settle();
    return state;
}
