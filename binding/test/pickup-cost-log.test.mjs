// The verdicts of live-pickup-cost-probe.mjs (pickup-cost-log.mjs): drawn from the log of what was sent, received and
// seen, in one place. The logs here are written by the probe's real functions (pickup-cost-io.mjs) over a mediator
// kept in memory, which stores, hands out and deletes. The general counter-test takes a log on which everything
// passes, removes one kind of entry, and no check that stood on it may still pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { depositOne, fetchAll, firstSignIn, look, readInboxes, watchChild, socketControl, LIVE, RECEIVED, STATUS, STATUS_REQ } from "../pickup-cost-io.mjs";
import { judgeFetch } from "../pickup-cost.mjs";
import { claimsOf, conclude, finish, lineOf, openLog, readSettings } from "../pickup-cost-log.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const MED = { did: "did:peer:2.V", restEndpoint: "http://127.0.0.1:1", wsEndpoint: "ws://127.0.0.1:1" };
const PEER = "did:peer:2.Vz6Mk";
const settings = (over = {}) => { const r = readSettings({ MEDIATOR_DID: PEER, ...over }); assert.equal(r.error, undefined); return { ...r.settings, ABORT_MS: 15, CONTROL_MS: 15 }; };
const ok = (data) => ({ status: 200, text: async () => JSON.stringify({ httpCode: 200, errorCode: 0, errorCodeStr: "NA", data }) });

/** A mediator in memory, and the io over it. `lose`: deposits (by number) whose answer is lost though stored;
 *  `deaf`: acknowledgements are taken and ignored. */
function mediator ({ lose = [], deaf = false, now = () => performance.now(), ABORT = 15 } = {}) {
  const box = new Map(); let n = 0, deposits = 0;
  const of = (did) => box.get(did) ?? box.set(did, new Map()).get(did);
  const status = (did, req) => ({ type: STATUS, thid: req.id, body: { recipient_did: did, message_count: of(did).size } });
  const drop = (did, ids) => { if (!deaf) for (const id of ids) of(did).delete(id); };
  const fetch = async (url, init) => {
    const did = init.headers.authorization.slice(7);
    if (url.endsWith("/fetch")) return ok({ success: [...of(did)].map(([id, msg]) => ({ msg_id: id, msg, to_address: sha(did), receive_id: "1-0" })), get_errors: [], delete_errors: [] });
    if (init.headers["content-type"] === "application/octet-stream") {
      const { to, text } = JSON.parse(init.body); of(to).set(sha(text), text);
      if (lose.includes(++deposits)) throw new Error("no complete answer within the deadline");
      return ok({ Stored: { messages: [[to, sha(text)]], errors: [] } });
    }
    const m = JSON.parse(init.body);
    if (m.type === RECEIVED) { drop(did, m.body.message_id_list); return ok({}); }
    return ok({ Ephemeral: JSON.stringify(status(did, m)) });
  };
  class Socket extends EventEmitter {
    constructor (_u, [bearer]) { super(); this.did = bearer.slice(7); this.readyState = 0; this.live = false; setImmediate(() => { this.readyState = 1; this.emit("open"); }); }
    send (d, cb) {
      const m = JSON.parse(d); cb?.();
      if (m.type === LIVE) { this.live = true; this.emit("message", JSON.stringify(status(this.did, m))); for (const t of of(this.did).values()) this.emit("message", t); }
      if (m.type === STATUS_REQ && this.live) this.emit("message", JSON.stringify(status(this.did, m)));
      if (m.type === RECEIVED) drop(this.did, m.body.message_id_list);
    }
    close () { if (this.readyState !== 3) { this.readyState = 3; setImmediate(() => this.emit("close")); } }
    terminate () { this.close(); }
  }
  return (log, ack) => ({
    log, ack, WebSocket: Socket, sha, now, checkMs: 400, abortMs: ABORT, isTsp: (t) => t.startsWith("-E"),
    toMediator: async (_i, _m, type, body) => { const id = `q${++n}`; return { id, packed: JSON.stringify({ id, type, body }) }; },
    fromMediator: async (_i, _m, t) => JSON.parse(t),
    signIn: async (id) => ({ mediator: MED, accessToken: id.did }),
    meter: () => ({ fetch, add () {}, bytes: () => ({ out: 1, in: 1 }), close () {} }),
  });
}
/** The run of the probe over it, step by step, by its settings. */
async function run (S, o = {}) {
  const log = openLog(() => performance.now()), make = mediator({ ...o, ABORT: S.ABORT_MS }), io = make(log, S.ACK !== null);
  const account = async (key) => { const id = { did: `did:key:${key}` }; const { a } = await firstSignIn(io, id, key); return { key, id, med: a.mediator, token: a.accessToken, stored: new Set() }; };
  const deposit = async (acct, count) => { for (let k = 1; k <= count; k++) { const text = `-E${acct.key}#${k}`; await depositOne(io, io.meter(), { mediator: MED, accessToken: "s" }, acct, k, { bytes: JSON.stringify({ to: acct.id.did, text }), expected: sha(text) }); } };
  for (const n of S.COUNTS) {
    const g = String(n), accounts = []; for (let i = 0; i < n; i++) accounts.push(await account(`${g}/${i}`));
    for (let i = 0; i < n; i += S.MAIL_EVERY) await deposit(accounts[i], S.MAIL_PER);
    await readInboxes(io, accounts, "before");
    if (S.ACK === null || S.ACK === "child") {
      const c = new EventEmitter(); let dead = false; c.stdout = new EventEmitter();
      c.kill = (sig) => { dead = true; setImmediate(() => { c.emit("exit", null, sig); c.emit("close"); }); };
      const cio = make({ add: (kind, f) => { if (!dead && (kind === "frame" || kind === "ack")) c.stdout.emit("data", `${JSON.stringify({ kind, acct: f.acct, id: f.id })}\n`); return f; } }, S.ACK === "child");
      c.stdin = { end: async () => { while (!dead) { for (const a of accounts) await look(cio, "socket", a, "token", "abort"); await new Promise((r) => setTimeout(r, 2)); } } };
      await watchChild(io, c, g, "abort", accounts, "");
      await readInboxes(io, accounts, "abort");
    }
    if (S.ACK === "child") continue;
    for (const m of S.METHODS) for (const auth of S.AUTH) for (const a of accounts) await look(io, m, a, auth, "matrix", { group: g });
    await readInboxes(io, accounts, "matrix");
  }
  for (const c of claimsOf(S).apart) {
    const a = await account(c.group);
    if (c.kind === "control") { await deposit(a, 1); await socketControl(io, a, c.live, c.waitMs); continue; }
    await deposit(a, Number(c.group.split(" ")[1]));
    const { ids, ...f } = judgeFetch(sha(a.id.did), a.stored, await fetchAll(io, io.meter(), a.med, a.token));
    log.add("look", { acct: a.key, step: "boundary", method: "fetch", ...f });
    await look(io, "status", a, "token", "boundary"); await look(io, "socket", a, "token", "boundary");
  }
  return log.entries;
}
const all = (log, S) => { const c = claimsOf(S); return { judged: c.judged.map((x) => conclude(log, x)), apart: c.apart.map((x) => conclude(log, x)) }; };

const S = settings({ COUNTS: "4", EDGE: "3" });
const green = await run(S);
test("a whole run: every check passes, stands on named entries, and the end names the checks and nothing beyond", () => {
  const { judged, apart } = all(green, S);
  for (const c of [...judged, ...apart]) { assert.equal(c.verdict, "pass", lineOf(green, c)); assert.ok(c.rests.length); }
  const e = finish(judged);
  assert.equal(e.exit, 0); assert.match(e.text, /at these checks: presence before looking \(4\), presence after the killed child \(4\), presence after the looks \(4\)\./);
  assert.doesNotMatch(e.text, /every look/);
});
test("the general counter-test: without one kind of entry, no check that stood on it passes, nor does the run", () => {
  const { judged, apart } = all(green, S);
  const kinds = new Set(green.map((e) => e.kind));
  assert.deepEqual([...kinds].sort(), ["change", "deposit", "end", "frame", "inbox", "kill", "look", "reply", "sent", "signin", "socket", "waited"]);
  const claims = claimsOf(S), every = [...claims.judged, ...claims.apart], before = [...judged, ...apart];
  for (const kind of kinds) {
    const less = green.filter((e) => e.kind !== kind); let hit = 0;
    every.forEach((c, i) => {
      if (!before[i].rests.some((n) => green[n - 1].kind === kind)) return;
      hit++; const r = conclude(less, c);
      assert.notEqual(r.verdict, "pass", `${c.name} without ${kind}`); assert.ok(r.why.length, `${c.name} without ${kind} gives no reason`);
    });
    assert.ok(hit, `no check stands on ${kind}`);
    if (judged.some((c) => c.rests.some((n) => green[n - 1].kind === kind))) assert.notEqual(finish(claims.judged.map((c) => conclude(less, c))).exit, 0, kind);
  }
});
test("the same for one account and for one step: an inbox not read, a method that looked at nothing, no log at all", () => {
  const without = (f) => finish(claimsOf(S).judged.map((c) => conclude(green.filter((e) => !f(e)), c)));
  assert.equal(without((e) => e.kind === "inbox" && e.acct === "4/2" && e.step === "matrix").exit, 3);
  for (const m of ["fetch", "socket", "status"]) assert.equal(without((e) => e.kind === "look" && e.method === m && e.step === "matrix").exit, 3, m);
  assert.equal(without((e) => e.kind === "sent" && e.k === 2 && e.acct === "4/0").exit, 3);
  const none = finish(claimsOf(S).judged.map((c) => conclude([], c))); assert.equal(none.exit, 3); assert.equal(finish([]).exit, 3);
});
test("a deposit without an entry of its answer, or with an undetermined or refused one, leaves setup and presence without a pass", () => {
  const is = (e) => e.kind === "deposit" && e.acct === "4/0" && e.k === 2, setup = { kind: "setup", name: "setup", group: "4" };
  const [presence] = claimsOf(S).judged;
  const both = (log) => [setup, presence].map((c) => conclude(log, c).verdict);
  assert.deepEqual(both(green), ["pass", "pass"]);
  assert.deepEqual(both(green.filter((e) => !is(e))), ["not run", "not run"]);
  for (const state of ["undetermined", "refused"]) assert.deepEqual(both(green.map((e) => (is(e) ? { ...e, state, id: undefined, why: "timeout", code: "x" } : e))), ["open", "open"], state);
});
test("an inbox read before the looks says nothing about after them", () => {
  const looks = green.filter((e) => e.kind === "look" && e.step === "matrix"), late = { ...looks[0], n: 1e6 };
  assert.equal(conclude([...green, late], claimsOf(S).judged[2]).verdict, "not run");
});
test("looks that all went unanswered are no looks: the check after them is open", () => {
  const log = green.map((e) => (e.kind === "look" && e.method === "socket" ? { ...e, outcome: "no-answer" } : e));
  const r = conclude(log, claimsOf(S).judged[2]);
  assert.equal(r.verdict, "open"); assert.match(r.why[0], /no socket look at 4\/0 had a whole answer/);
});

// ── the presence check ───────────────────────────────────────────────────────────────────────────────────────────
const edit = (f) => conclude(green.map((e) => (e.kind === "inbox" && e.step === "before" ? f(e) ?? e : e)), claimsOf(S).judged[0]);
test("presence: a message gone fails and names the account; an inbox not read leaves it open; crosswise inboxes fail", () => {
  const r = edit((e) => (e.acct === "4/0" ? { ...e, ids: e.ids.slice(1) } : null));
  assert.equal(r.verdict, "fail"); assert.match(r.why[0], /1 stored message not in the inbox of 4\/0/); assert.match(r.says, /^3 of 4/);
  assert.equal(edit((e) => (e.acct === "4/0" ? { ...e, state: "no-answer", ids: [], why: "timeout" } : null)).verdict, "open");
  assert.equal(edit((e) => (e.acct === "4/0" ? { ...e, state: "foreign", ids: [], why: "for another" } : null)).verdict, "fail");
  const ids = (a) => green.find((e) => e.kind === "inbox" && e.step === "before" && e.acct === a).ids;
  assert.equal(edit((e) => ({ ...e, ids: e.acct === "4/0" ? ids("4/3") : e.acct === "4/3" ? ids("4/0") : e.ids })).verdict, "fail");
});

// ── the abort ────────────────────────────────────────────────────────────────────────────────────────────────────
test("abort: a kill 0.1 ms early, one given up, or a child that ended otherwise is no observed abort", () => {
  const c = claimsOf(S).judged[1], first = green.find((e) => e.kind === "frame" && e.step === "abort");
  const as = (f) => conclude(green.map((e) => f(e) ?? e), c);
  assert.equal(as((e) => (e.kind === "kill" ? { ...e, at: first.at + 15 } : null)).verdict, "pass");
  const early = as((e) => (e.kind === "kill" ? { ...e, at: first.at + 14.9 } : null)); assert.equal(early.verdict, "open"); assert.match(early.why[0], /14\.9 ms after/);
  assert.notEqual(as((e) => (e.kind === "kill" ? { ...e, gaveUp: true } : null)).verdict, "pass");
  assert.equal(as((e) => (e.kind === "end" ? { ...e, signal: null, code: 1 } : null)).verdict, "open");
});

// ── the counter-run ──────────────────────────────────────────────────────────────────────────────────────────────
for (const ACK of ["child", "fetch", "socket"]) {
  test(`counter-run ACK=${ACK}: acknowledged messages are gone and the presence check fails; without the acknowledgements it was not run`, async () => {
    const s = { ...settings({ ACK, COUNTS: "4" }), ABORT_MS: 400 }, log = await run(s), claims = claimsOf(s).judged;
    const [before, counter] = claims.map((c) => conclude(log, c));
    assert.equal(before.verdict, "pass"); assert.equal(counter.verdict, "pass", lineOf(log, counter)); assert.match(counter.says, /4 of 4 stored messages acknowledged, 4 of these gone; the presence check: FAIL, 0 of 4/);
    assert.equal(finish([before, counter]).exit, 1); assert.match(finish([before, counter]).text, /COUNTER-RUN SHOWN/);
    const less = claims.map((c) => conclude(log.filter((e) => e.kind !== "ack"), c));
    assert.equal(less[1].verdict, "not run"); assert.equal(finish(less).exit, 3); assert.doesNotMatch(finish(less).text, /PASS|COUNTER-RUN SHOWN/);
  });
}
test("counter-run: acknowledgements the mediator ignores show no loss, and that is not a pass", async () => {
  const s = settings({ ACK: "fetch", COUNTS: "4" }), log = await run(s, { deaf: true });
  const cs = claimsOf(s).judged.map((c) => conclude(log, c));
  assert.equal(cs[1].verdict, "open"); assert.match(cs[1].why.join(), /still there/); assert.equal(finish(cs).exit, 3);
});

// ── the boundary ─────────────────────────────────────────────────────────────────────────────────────────────────
test("boundary: ids are compared for a fetch and a socket, only a count for a status", () => {
  const r = conclude(green, claimsOf(S).apart[0]);
  assert.match(r.says, /fetch shows 3 of the 3 shown stored by id, no other; status names 3, as many as shown stored \(a count, no ids\); socket shows 3 of the 3/);
  assert.doesNotMatch(r.says, /exactly/);
});
test("boundary: a deposit whose answer was lost leaves open how many wait, also where the message is there", async () => {
  const s = { ...settings({ COUNTS: "1", EDGE: "3" }), MAIL_PER: 1 };
  const log = await run(s, { lose: [3] });                    // 1 deposit of the group, then the second of the boundary
  const r = conclude(log, claimsOf(s).apart[0]);
  assert.equal(r.verdict, "open"); assert.match(r.why[0], /how many wait is open: 1 deposit undetermined/);
  assert.match(r.says, /^2 stored, 0 refused, 1 undetermined \(first not confirmed: #2, undetermined/); assert.match(r.says, /fetch shows 2 of the 2 shown stored by id and 1 more; status names 3, 2 shown stored/);
});
test("boundary: a refused deposit is named as not stored, with its code", () => {
  const log = green.map((e) => (e.kind === "deposit" && e.acct === "edge 3" && e.k === 3 ? { ...e, state: "refused", id: undefined, code: "e.p.limits.queue.peer", httpStatus: 503 } : e));
  assert.match(conclude(log, claimsOf(S).apart[0]).says, /1 refused, 0 undetermined \(first not stored: #3, refused e\.p\.limits\.queue\.peer, HTTP 503\)/);
});

// ── the settings ─────────────────────────────────────────────────────────────────────────────────────────────────
test("settings: what would leave a check empty or shows nothing is refused before anything runs", () => {
  const err = (env) => readSettings({ MEDIATOR_DID: PEER, ...env }).error;
  assert.equal(err({}), undefined); assert.equal(err({ EDGE: "" }), undefined); assert.equal(err({ ACK: "socket", COUNTS: "10" }), undefined);
  for (const env of [{ COUNTS: "" }, { METHODS: "" }, { AUTH: "" }, { PARALLEL: "" }, { COUNTS: "0" }, { COUNTS: "10,10" }, { MAIL_PER: "0" }, { MAIL_PER: "100" }, { MAIL_EVERY: "0" }, { CHECK_MS: "0" }, { MSG_BYTES: "1.5" }, { ABORT_MS: "0" }, { SOCKET_STATUS: "0" }]) assert.ok(err(env), JSON.stringify(env));
  for (const env of [{ ACK: "1" }, { ACK: "status" }, { ACK: "" }, { ACK: "fetch", METHODS: "status" }, { ACK: "child", EDGE: "" }]) assert.match(err(env) ?? "", /ACK/, JSON.stringify(env));
  for (const did of [undefined, "did:webvh:x:example.org", "did:peer:4z"]) assert.match(readSettings({ MEDIATOR_DID: did }).error, /did:peer:2/);
});
