// The functions of live-pickup-cost-probe.mjs that run on the wire (pickup-cost-io.mjs), over a simulated
// mediator: HTTP answers, sockets and a child process are scripted here, the code under test is the real one.
// Every place that could turn silence, a deadline, a failed connection or an unreadable answer into a yes or a no
// is driven into exactly that, and must come out undetermined, with its own reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import http from "node:http";
import { authenticateToMediator } from "@openvtc/vti-didcomm-js";
import { checkedFetch, depositOne, firstSignIn, httpMeter, localMediator, look, readInboxes, watchChild, socketControl, LIVE, STATUS } from "../pickup-cost-io.mjs";
import { tallyCarried } from "../pickup-cost.mjs";
import { conclude, openLog } from "../pickup-cost-log.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const MED = { did: "did:peer:med", restEndpoint: "http://127.0.0.1:1/mediator/v1", wsEndpoint: "ws://127.0.0.1:1/ws" };
const DID = "did:key:zR";
const pair = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
const raw = (x) => new Uint8Array(Buffer.from(x, "base64url"));
const jwkOf = await crypto.subtle.exportKey("jwk", pair.privateKey);
const KEY = { priv: raw(jwkOf.d), pub: raw(jwkOf.x) };
const frame = (n) => `-EAB${"x".repeat(40)}${n}`;            // a TSP frame text (the test of `isTsp` below)
const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
/** the mediator's bodies, as recorded from the test mediator 0.66.0 on 23 December 2026: a success and a problem report */
const ok = (data, httpCode = 200) => ({ sessionId: "s", httpCode, errorCode: 0, errorCodeStr: "NA", message: "Success", data });
const REFUSAL = { sessionId: "s", httpCode: 503, errorCode: 95, errorCodeStr: "DIDCommProblemReport", message: "{\"code\":\"e.p.limits.queue.peer\",\"comment\":\"Too many messages already waiting for this recipient\"}" };
const UNAUTHORIZED = { errorCode: 401, errorCodeStr: "401 Unauthorized", httpCode: 401, message: "Invalid token", sessionId: "UNAUTHORIZED" };
const timeout = () => Promise.reject(new Error("no complete answer within 30 ms"));

/** A scripted socket: `script(ws)` drives it once it exists; `ws.sent` holds what the code sent. */
function socketClass (script) {
  return class FakeSocket extends EventEmitter {
    constructor (url, protocols) { super(); this.url = url; this.protocols = protocols; this.readyState = 0; this.sent = []; setImmediate(() => script(this)); }
    send (d, cb) { this.sent.push(d); cb?.(); this.emit("sent", JSON.parse(d)); }
    open () { this.readyState = 1; this.emit("open"); }
    deliver (x) { this.emit("message", typeof x === "string" ? x : JSON.stringify(x)); }
    close () { if (this.readyState !== 3) { this.readyState = 3; setImmediate(() => this.emit("close")); } }
    terminate () { this.terminated = true; this.close(); }
  };
}
/** the io the probe hands in, with the mediator simulated: DIDComm as plain JSON, a fixed sign-in */
function fakeIo ({ fetch = timeout, WebSocket = socketClass(() => {}), signIn, checkMs = 250, abortMs = 20 } = {}) {
  let n = 0;
  const now = () => performance.now();
  return {
    log: openLog(now), WebSocket, sha, isTsp: (t) => t.startsWith("-E"), now, checkMs, abortMs, ack: false,
    toMediator: async (_id, _med, type, body) => { const id = `q${++n}`; return { id, packed: JSON.stringify({ id, type, body }) }; },
    fromMediator: async (_id, _med, text) => { try { return JSON.parse(text); } catch { return null; } },
    signIn: signIn ?? (async () => ({ mediator: MED, accessToken: "token" })),
    meter: () => ({ fetch: (url, init) => fetch(url, init), add () {}, bytes: () => ({ out: 0, in: 0 }), close () {} }),
  };
}
const account = (stored = []) => ({ key: "g/0", id: { did: DID }, med: MED, token: "token", stored: new Set(stored) });
const TSP_M1 = "-Em1";
const statusTo = (req, count, did = DID) => ({ type: STATUS, thid: req.id, body: { recipient_did: did, message_count: count } });

// ── the deposit: the 101st once refused, once without an answer ──────────────────────────────────────────────────
const EXPECTED = "e".repeat(64);
const deposit = (fetch, io = fakeIo()) => depositOne(io, { fetch }, { mediator: MED, accessToken: "t" }, account(), 101, { bytes: new Uint8Array(4), expected: EXPECTED });
test("deposit #101 with the mediator's refusal (503 and a problem report, as recorded) is refused, with its code", async () => {
  const r = await deposit(async () => answer(503, REFUSAL));
  assert.equal(r.state, "refused"); assert.equal(r.code, "e.p.limits.queue.peer"); assert.equal(r.httpStatus, 503);
});
test("deposit #101: the refusal's body on another status, or under another error type, is undetermined", async () => {
  for (const res of [answer(200, REFUSAL), answer(429, REFUSAL), answer(503, { ...REFUSAL, errorCodeStr: "ServiceUnavailable" })]) assert.equal((await deposit(async () => res)).state, "undetermined");
});
test("deposit: the same Stored body is stored on 200 and undetermined on 503, and the setup is then not established", async () => {
  const body = ok({ Stored: { messages: [[DID, EXPECTED]], errors: [] } });
  const at = async (status, b = body) => { const io = fakeIo(); await firstSignIn(io, { did: DID }, "g/0"); const d = await deposit(async () => answer(status, b), io); return [d.state, conclude(io.log.entries, { kind: "setup", group: "g" }).verdict]; };
  assert.deepEqual(await at(200), ["stored", "pass"]);
  assert.deepEqual(await at(503), ["undetermined", "not run"]);
  assert.deepEqual(await at(503, { ...body, httpCode: 503 }), ["undetermined", "not run"]);
});
test("deposit #101 without an answer is undetermined (it may be stored), never refused", async () => {
  const r = await deposit(timeout);
  assert.equal(r.state, "undetermined"); assert.match(r.why, /no answer read \(no complete answer within 30 ms\)/);
});
test("deposit: an unreadable answer, a Stored answer naming another id, or a 401 is undetermined", async () => {
  assert.equal((await deposit(async () => answer(502, "<html>bad gateway</html>"))).state, "undetermined");
  assert.equal((await deposit(async () => answer(200, ok({ Stored: { messages: [[DID, "f".repeat(64)]], errors: [] } })))).state, "undetermined");
  assert.equal((await deposit(async () => answer(401, UNAUTHORIZED))).state, "undetermined");
});

// ── the setup's sign-in ──────────────────────────────────────────────────────────────────────────────────────────
test("setup sign-in: one that times out, or gives no token, is not shown to succeed and carries its reason", async () => {
  assert.match((await firstSignIn(fakeIo({ signIn: async () => { throw new Error("no complete answer within 30 ms"); } }), { did: DID })).why, /within 30 ms/);
  assert.equal((await firstSignIn(fakeIo({ signIn: async () => ({ mediator: MED }) }), { did: DID })).why, "a sign-in answer without a token");
  assert.ok((await firstSignIn(fakeIo(), { did: DID })).a);
});

const X = "z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc";   // an X25519 key as multibase (did:key test vector)
/** the library's own sign-in over `checkedFetch`, the mediator scripted: the challenge as `c`, the token answer as `t` */
const signInWith = (c, t) => {
  const id = `${MED.did}#k`;
  const resolve = async () => ({ didDocument: { id: MED.did, verificationMethod: [{ id, type: "Multikey", controller: MED.did, publicKeyMultibase: X }], keyAgreement: [id], service: [{ id: "#s", type: "DIDCommMessaging", serviceEndpoint: [{ uri: MED.restEndpoint }] }] } });
  return firstSignIn(fakeIo({ fetch: async (url) => (String(url).endsWith("/challenge") ? c : t), signIn: (_id, m) => authenticateToMediator({ mediatorDid: MED.did, clientDid: DID, clientX25519Private: KEY.priv, clientX25519Public: KEY.pub, fetch: checkedFetch(m), netPolicy: { allowInsecure: true, allowPrivate: true }, resolve }) }), { did: DID });
};
test("setup sign-in: a challenge or a token counts only on a success whose status and body agree", async () => {
  const c = ok({ challenge: "c", session_id: "s" }), t = ok({ access_token: "tok" });
  assert.equal((await signInWith(answer(200, c), answer(200, t))).a?.accessToken, "tok");
  assert.match((await signInWith(answer(503, c), answer(200, t))).why, /HTTP status 503, but the body names 200/);
  assert.match((await signInWith(answer(200, c), answer(503, t))).why, /HTTP status 503, but the body names 200/);
  assert.match((await signInWith(answer(200, c), answer(200, { ...t, httpCode: 503 }))).why, /HTTP status 200, but the body names 503/);
  assert.match((await signInWith(answer(200, c), answer(401, UNAUTHORIZED))).why, /status 401/);
});

// ── a look that throws ──────────────────────────────────────────────────────────────────────────────────────────
test("a look whose full sign-in throws is no-answer with kind error, for every method", async () => {
  for (const method of ["fetch", "status", "socket"]) {
    const r = await look(fakeIo({ signIn: async () => { throw new Error("ECONNRESET"); } }), method, account([sha("m1")]), "full", "matrix");
    assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["error"]); assert.match(r.why, /ECONNRESET/);
  }
});

// ── the fetch look and the status look ───────────────────────────────────────────────────────────────────────────
const list = (...msgs) => ok({ success: msgs.map((m) => ({ msg_id: sha(m), to_address: sha(DID), receive_id: "1-0", msg: m })), get_errors: [], delete_errors: [] });
test("fetch look: no answer, a 500 or an unreadable answer is no-answer with the reason; a list is read", async () => {
  for (const [fetch, re] of [[timeout, /no answer read/], [async () => answer(500, { message: "x" }), /status 500/], [async () => answer(200, "nope"), /unreadable/], [async () => answer(200, ok({})), /without a list/], [async () => answer(401, UNAUTHORIZED), /status 401/],
    [async () => answer(503, list("m1")), /HTTP status 503, but the body names 200/], [async () => answer(503, { ...list("m1"), httpCode: 503 }), /neither a success nor an error/],
    [async () => answer(200, ok({ ...list("m1").data, get_errors: [["x", "y"]] })), /may not be whole/]]) {
    const r = await look(fakeIo({ fetch }), "fetch", account([sha("m1")]), "token", "matrix");
    assert.equal(r.outcome, "no-answer"); assert.match(r.why, re); assert.deepEqual(r.kinds, ["fetch"]);
  }
  assert.equal((await look(fakeIo({ fetch: async () => answer(200, list("m1")) }), "fetch", account([sha("m1")]), "token", "matrix")).outcome, "mail");
  assert.equal((await look(fakeIo({ fetch: async () => answer(200, list()) }), "fetch", account(), "token", "matrix")).outcome, "empty");
});
test("status look: no answer, no Ephemeral, or a status not threaded to the request is no-answer; a threaded one is read", async () => {
  let req;
  const io = (reply) => { const x = fakeIo({ fetch: async (_u, init) => { req = JSON.parse(init.body); return reply(); } }); return x; };
  assert.equal((await look(io(timeout), "status", account(), "token", "matrix")).outcome, "no-answer");
  assert.equal((await look(io(async () => answer(200, ok({}))), "status", account(), "token", "matrix")).outcome, "no-answer");
  assert.equal((await look(io(async () => answer(200, ok({ Ephemeral: JSON.stringify({ type: STATUS, thid: "other", body: { recipient_did: DID, message_count: 0 } }) }))), "status", account(), "token", "matrix")).outcome, "no-answer");
  for (const [status, httpCode] of [[503, 200], [503, 503], [200, 503]]) {   // the right status message, on an answer that is no success
    assert.equal((await look(io(async () => answer(status, ok({ Ephemeral: JSON.stringify(statusTo(req, 0)) }, httpCode))), "status", account(), "token", "matrix")).outcome, "no-answer");
  }
  assert.equal((await look(io(async () => answer(200, ok({ Ephemeral: JSON.stringify(statusTo(req, 0)) }))), "status", account(), "token", "matrix")).outcome, "empty");
});

// ── the socket look: every reason that applies, none overwritten ─────────────────────────────────────────────────
/** a socket that opens and answers the change with `reply(change)`; frames as given */
const liveSocket = (reply, frames = []) => socketClass((ws) => { ws.on("sent", (m) => { if (m.type === LIVE) { for (const f of frames) ws.deliver(f); const s = reply(m); if (s) ws.deliver(s); } }); ws.open(); });
test("socket: a status naming 2 and no frame within the deadline is no-answer for the frames, not for the status", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 2)) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", "matrix");
  assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["frames"]);
  assert.match(r.why, /deadline passed: 0 of the 2 frame\(s\) the status names came/); assert.doesNotMatch(r.why, /no status/);
});
test("socket: neither a status nor the frames: both reasons, counted apart", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket(() => null) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", "matrix");
  assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["status", "frames"]);
  assert.match(r.why, /no status threaded to the change/); assert.match(r.why, /0 of the 2 frame\(s\) stored came/);
});
test("socket: a status not threaded to the change is not taken, and said", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket(() => ({ type: STATUS, thid: "other", body: { recipient_did: DID, message_count: 0 } })) }), "socket", account(), "token", "matrix");
  assert.equal(r.outcome, "no-answer"); assert.match(r.why, /1 not threaded to it/);
});
test("socket: one that does not open, or closes early, is no-answer with the socket's reason, never empty", async () => {
  const refused = socketClass((ws) => ws.emit("unexpected-response", {}, { statusCode: 401 }));
  const r1 = await look(fakeIo({ WebSocket: refused }), "socket", account(), "token", "matrix");
  assert.equal(r1.outcome, "no-answer"); assert.ok(r1.kinds.includes("socket")); assert.match(r1.why, /the socket did not open \(upgrade refused \(401\)\)/);
  const drops = socketClass((ws) => { ws.open(); setImmediate(() => { ws.readyState = 3; ws.emit("close"); }); });
  const r2 = await look(fakeIo({ WebSocket: drops }), "socket", account(), "token", "matrix");
  assert.equal(r2.outcome, "no-answer"); assert.ok(r2.kinds.includes("socket")); assert.match(r2.why, /closed before the answer was complete/);
});
test("socket: a change that cannot be sent ends the look as no-answer for the socket, with its reason, not a crash", async () => {
  const io = fakeIo({ WebSocket: socketClass((ws) => ws.open()) });
  io.toMediator = async () => { throw new Error("pack failed"); };
  const r = await look(io, "socket", account(), "token", "matrix");
  assert.equal(r.outcome, "no-answer"); assert.ok(r.kinds.includes("socket")); assert.match(r.why, /the change did not go out \(pack failed\)/);
});
test("socket: the threaded status and all its frames give mail; a status naming 0 gives empty", async () => {
  assert.equal((await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 2), [frame(1), frame(2)]) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", "matrix")).outcome, "mail");
  assert.equal((await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 0)) }), "socket", account(), "token", "matrix")).outcome, "empty");
});

test("redelivery: a fetch look without an answer leaves its ids undetermined, never not seen", async () => {
  const a = account([sha("m1")]);
  const seen = await look(fakeIo({ fetch: async () => answer(200, list("m1")) }), "fetch", a, "token", "matrix");
  const lost = await look(fakeIo({ fetch: timeout }), "fetch", a, "token", "matrix");
  const t = tallyCarried(new Map([[0, a.stored]]), [new Map([[0, seen]]), new Map([[0, lost]])]);
  assert.equal(t.seenInPassesMin, 1); assert.equal(t.notSeenInACompleteLook, 0); assert.equal(t.undeterminedIdPasses, 1);
});

// ── the inboxes read again ───────────────────────────────────────────────────────────────────────────────────────
test("inbox: a fetch without an answer or a failed sign-in is written with its reason; a list with its ids", async () => {
  const read = async (o) => { const io = fakeIo(o); await readInboxes(io, [account([sha("m1")])], "before"); return io.log.entries.at(-1); };
  const a = await read({ fetch: timeout }); assert.equal(a.state, "no-answer"); assert.match(a.why, /no answer read/);
  const b = await read({ signIn: async () => { throw new Error("ECONNREFUSED"); } }); assert.equal(b.state, "no-answer"); assert.match(b.why, /sign-in failed \(ECONNREFUSED\)/);
  const c = await read({ fetch: async () => answer(200, list("m1")) }); assert.equal(c.state, "read"); assert.deepEqual(c.ids, [sha("m1")]);
  const d = await read({ fetch: async () => answer(200, list()) }); assert.equal(d.state, "read"); assert.deepEqual(d.ids, []);
});

// ── the child ────────────────────────────────────────────────────────────────────────────────────────────────────
/** a scripted child process: `script(child)` runs once the watch has started */
function child (script) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stdin = { end () {} };
  c.kill = (sig) => { c.killed = true; setImmediate(() => { c.emit("exit", null, sig); c.emit("close"); }); };
  c.line = (o) => c.stdout.emit("data", `${JSON.stringify(o)}\n`);
  setImmediate(() => script(c));
  return c;
}
const watch = async (script, o = {}) => { const io = fakeIo(o); await watchChild(io, child(script), "g", "abort", [account([sha("m1")])], "[]"); return io.log.entries; };
test("child: one that ends on its own is written as that, without a kill", async () => {
  assert.deepEqual((await watch((c) => c.emit("exit", 1, null))).map((e) => [e.kind, e.code]), [["end", 1]]);
});
test("child: one that brings no stored test message is killed as given up; unreadable or unknown lines are no entry", async () => {
  const e = await watch((c) => { c.line({ kind: "frame", acct: "g/0", id: sha("other") }); c.line({ kind: "frame", acct: "g/9", id: sha("m1") }); c.line({ kind: "inbox", acct: "g/0", id: sha("m1") }); c.stdout.emit("data", "noise\n"); }, { checkMs: 30 });
  assert.deepEqual(e.map((x) => x.kind), ["frame", "kill", "end"]); assert.equal(e[1].gaveUp, true);
});
test("child: the kill goes out no earlier than the set time after the first stored test message, however the timer fires", async () => {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => real(fn, Math.max(0, ms - 3), ...a);   // timers 3 ms early
  try {
    const e = await watch((c) => c.line({ kind: "frame", acct: "g/0", id: sha("m1") }));
    assert.deepEqual(e.map((x) => x.kind), ["frame", "kill", "end"]); assert.ok(e[1].at - e[0].at >= 20, `${e[1].at - e[0].at}`);
  } finally { globalThis.setTimeout = real; }
});

// ── the acknowledgement of the counter-run ───────────────────────────────────────────────────────────────────────
test("acknowledgement: an entry only where it went out; a send that fails or a refused request leaves none", async () => {
  const acks = async (method, o) => { const io = { ...fakeIo(o), ack: true }; await look(io, method, account([sha("m1")]), "token", "matrix"); return io.log.entries.filter((e) => e.kind === "ack").map((e) => e.id); };
  const http = (ack) => ({ fetch: async (url) => (url.endsWith("/fetch") ? answer(200, list("m1")) : ack) });
  assert.deepEqual(await acks("fetch", http(answer(200, ok({})))), [sha("m1")]);
  assert.deepEqual(await acks("fetch", http(answer(503, REFUSAL))), []);
  const Shows = socketClass((ws) => { ws.on("sent", (m) => { if (m.type === LIVE) { ws.deliver(statusTo(m, 1)); ws.emit("message", TSP_M1); } }); ws.open(); });
  class Fails extends Shows { send (d, cb) { if (cb) return cb(new Error("EPIPE")); super.send(d); } }
  const own = [sha(TSP_M1)], over = async (WebSocket) => { const io = { ...fakeIo({ WebSocket, checkMs: 400 }), ack: true }; const e = await look(io, "socket", account(own), "token", "matrix"); assert.equal(e.outcome, "mail"); return io.log.entries.filter((x) => x.kind === "ack").map((x) => x.id); };
  assert.deepEqual(await over(Shows), own); assert.deepEqual(await over(Fails), []);
});

test("child: what it wrote before its end is read to the end; nothing enters the log once the watch is over", async () => {
  let c0;
  const e = await watch((c) => { c0 = c; c.emit("exit", 1, null); setImmediate(() => { c.line({ kind: "ack", acct: "g/0", id: sha("m1") }); c.emit("close"); }); });
  assert.deepEqual(e.map((x) => x.kind), ["end", "ack"]);
  c0.line({ kind: "ack", acct: "g/0", id: sha("m1") }); c0.emit("exit", 0, null); c0.emit("error", new Error("late")); assert.equal(e.length, 2);
});
test("child: one that cannot be started ends the watch; one whose end is never seen does too, without an end in the log", async () => {
  const a = await watch((c) => c.emit("error", new Error("ENOENT"))); assert.deepEqual(a.map((x) => [x.kind, x.code]), [["end", "ENOENT"]]);
  const b = await watch((c) => { c.kill = () => {}; }, { checkMs: 30 }); assert.deepEqual(b.map((x) => x.kind), ["kill"]);
});
test("child: input that cannot be handed over throws, and the child is killed", async () => {
  const io = fakeIo(), c = child(() => {}); c.stdin.end = () => { throw new Error("EPIPE"); };
  await assert.rejects(watchChild(io, c, "g", "abort", [], "[]"), /EPIPE/); assert.equal(c.killed, true);
  await new Promise((r) => setTimeout(r, 10)); assert.equal(io.log.entries.length, 0);
});

// ── the acknowledgement stays within the look's deadline ─────────────────────────────────────────────────────────
/** a socket that shows m1 and a status of 1; `write(cb)` decides what becomes of the acknowledgement's write */
async function acked (write, checkMs = 60) {
  let ws;
  class Shows extends socketClass((x) => { ws = x; x.on("sent", (m) => { if (m.type === LIVE) { x.deliver(statusTo(m, 1)); x.emit("message", TSP_M1); } }); x.open(); }) { send (d, cb) { if (cb) write(cb); else super.send(d); } }
  const io = { ...fakeIo({ WebSocket: Shows, checkMs }), ack: true }, t = performance.now();
  const e = await look(io, "socket", account([sha(TSP_M1)]), "token", "matrix");
  return { e, took: performance.now() - t, ws, acks: () => io.log.entries.filter((x) => x.kind === "ack").length };
}
test("acknowledgement: a write whose callback never comes ends at the look's deadline; the mail seen stays, the socket is cut", async () => {
  const r = await acked(() => {});
  assert.equal(r.e.outcome, "mail"); assert.match(r.e.ackWhy, /writing the acknowledgement had no end within the deadline of 60 ms/); assert.equal(r.e.acked, undefined);
  assert.equal(r.acks(), 0); assert.equal(r.ws.terminated, true); assert.ok(r.took >= 60 && r.took < 140, `${r.took}`);
});
test("acknowledgement: a callback after the deadline writes no entry", async () => {
  let called = false; const r = await acked((cb) => setTimeout(() => { called = true; cb(); }, 100));
  assert.ok(r.took < 100, `${r.took}`); await new Promise((ok) => setTimeout(ok, 80));
  assert.ok(called); assert.equal(r.acks(), 0); assert.equal(r.e.outcome, "mail");
});
test("acknowledgement: a callback that is late while the timer is later still writes no entry", async () => {
  const r = await acked((cb) => setImmediate(() => { const t = performance.now(); while (performance.now() - t < 80); cb(); }));
  assert.equal(r.acks(), 0); assert.match(r.e.ackWhy, /no end within the deadline/);
});
test("acknowledgement: a write that throws leaves no entry, the mail seen stays, and the socket is closed", async () => {
  const r = await acked(() => { throw new Error("EPIPE"); });
  assert.equal(r.e.outcome, "mail"); assert.equal(r.e.ackWhy, "EPIPE"); assert.equal(r.acks(), 0); assert.equal(r.ws.readyState, 3);
});
test("acknowledgement: the wait after it is cut to what is left of the deadline", async () => {
  const r = await acked((cb) => cb(), 80); assert.equal(r.acks(), 1); assert.equal(r.e.acked, 1); assert.ok(r.took < 130, `${r.took}`);
});
test("acknowledgement over HTTP: one without an end is given up at the deadline and writes no entry", async () => {
  const io = { ...fakeIo({ checkMs: 60, fetch: (url) => (url.endsWith("/fetch") ? Promise.resolve(answer(200, list("m1"))) : new Promise(() => {})) }), ack: true };
  const e = await look(io, "fetch", account([sha("m1")]), "token", "matrix");
  assert.equal(e.outcome, "mail"); assert.match(e.ackWhy, /no end within/); assert.ok(!io.log.entries.some((x) => x.kind === "ack"));
});
test("socket: a frame after the end of the look enters neither the log nor the look; a change packed after it is not sent", async () => {
  let ws; const WebSocket = socketClass((x) => { ws = x; x.open(); });
  const io = fakeIo({ WebSocket, checkMs: 40 }), pack = io.toMediator; io.toMediator = async (...a) => { await new Promise((r) => setTimeout(r, 80)); return pack(...a); };
  const e = await look(io, "socket", account(), "token", "matrix"); const sent = ws.sent.length; ws.emit("message", TSP_M1);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(e.outcome, "no-answer"); assert.equal(sent, 0); assert.equal(ws.sent.length, 0); assert.deepEqual(io.log.entries.map((x) => x.kind), ["look"]);
});
test("status: packing or reading that has no end is given up at the look's deadline", async () => {
  for (const k of ["toMediator", "fromMediator"]) {
    const io = fakeIo({ checkMs: 40, fetch: async (_u, init) => answer(200, ok({ Ephemeral: JSON.stringify(statusTo(JSON.parse(init.body), 0)) })) }); io[k] = () => new Promise(() => {});
    const e = await look(io, "status", account(), "token", "matrix"); assert.equal(e.outcome, "no-answer"); assert.match(e.why, /no end within the deadline/);
  }
});
test("the probe's own HTTP: once a look's connections are closed, no further request goes out", async () => {
  let asked = 0; const s = await serve("127.0.0.1", (_q, r) => { asked++; r.end("{}"); });
  const m = httpMeter({ checkMs: 500, now: () => performance.now() }); m.close();
  try { await assert.rejects(m.fetch(`http://127.0.0.1:${s.address().port}/`), /closed/); assert.equal(asked, 0); } finally { s.closeAllConnections(); s.close(); }
});

// ── the control on the socket ────────────────────────────────────────────────────────────────────────────────────
const control = async (script, live) => { const io = fakeIo({ WebSocket: socketClass(script), checkMs: 60 }); await socketControl(io, account(), live, 30); return [io.log.entries, conclude(io.log.entries, { kind: "control", group: "g/0", live, waitMs: 30 })]; };
test("control: a socket that does not open or closes during the wait shows nothing; open and silent for the whole wait does", async () => {
  const [, a] = await control((ws) => ws.emit("error", new Error("ECONNREFUSED")), false);
  assert.equal(a.verdict, "not run"); assert.match(a.why.join(), /ECONNREFUSED/);
  const [, b] = await control((ws) => { ws.open(); setTimeout(() => { ws.readyState = 3; ws.emit("close"); }, 5); }, false);
  assert.notEqual(b.verdict, "pass"); assert.match(b.why.join(), /closed during the wait/);
  const [f, d] = await control((ws) => { ws.send = (_m, cb) => cb(new Error("EPIPE")); ws.open(); }, false);
  assert.equal(d.verdict, "not run"); assert.ok(!f.some((x) => x.kind === "sent"));
  const [e, c] = await control((ws) => ws.open(), false);
  assert.equal(c.verdict, "pass"); assert.match(c.says, /no status threaded to it within 30 ms/); assert.ok(e.find((x) => x.kind === "waited").ms >= 30);
});
test("control: a write that throws, or whose callback comes after the end, is written as no request; the socket is closed", async () => {
  let ws; const [f, a] = await control((x) => { ws = x; x.send = () => { throw new Error("EPIPE"); }; x.open(); }, false);
  assert.equal(a.verdict, "not run"); assert.match(f.at(-1).why, /EPIPE/); assert.equal(ws.readyState, 3);
  const [g] = await control((x) => { x.send = (_m, cb) => setTimeout(cb, 90); x.open(); }, false);
  await new Promise((r) => setTimeout(r, 60)); assert.deepEqual(g.map((x) => x.kind), ["socket"]);
});
test("control with live delivery: without a status to the change it is not run; a threaded status to the request answers it", async () => {
  const [, a] = await control((ws) => ws.open(), true);
  assert.equal(a.verdict, "not run"); assert.match(a.why.join(), /live-delivery-change/);
  const [, b] = await control((ws) => { ws.on("sent", (m) => ws.deliver(statusTo(m, 1))); ws.open(); }, true);
  assert.equal(b.verdict, "pass"); assert.match(b.says, /^answered/);
  const [, c] = await control((ws) => { ws.on("sent", (m) => ws.deliver(m.type === LIVE ? statusTo(m, 1) : { type: STATUS, body: { recipient_did: DID, message_count: 1 } })); ws.open(); }, true);
  assert.match(c.says, /^no status threaded/); assert.match(c.says, /other messages/);   // a status without a thid answers nothing
});

// ── one deadline for a look, and what is closed at its end ───────────────────────────────────────────────────────
test("deadline: a sign-in that outlasts it ends the look at the deadline, for every method, without a socket being opened", async () => {
  let opened = 0;
  for (const method of ["fetch", "status", "socket"]) {
    const io = fakeIo({ checkMs: 40, signIn: () => new Promise((r) => setTimeout(() => r({ mediator: MED, accessToken: "t" }), 200)), WebSocket: socketClass(() => { opened++; }) });
    const e = await look(io, method, account(), "full", "matrix");
    assert.equal(e.outcome, "no-answer"); assert.match(e.why, /no end within the deadline of 40 ms/); assert.ok(e.ms >= 40 && e.ms < 150, `${e.ms}`);
  }
  assert.equal(opened, 0);
});
test("deadline: the sign-in's time counts for the socket too, and a socket open at the deadline is cut, not only left", async () => {
  let ws;
  const io = fakeIo({ checkMs: 120, signIn: () => new Promise((r) => setTimeout(() => r({ mediator: MED, accessToken: "t" }), 80)), WebSocket: socketClass((x) => { ws = x; x.open(); }) });
  const e = await look(io, "socket", account(), "full", "matrix");
  assert.equal(e.outcome, "no-answer"); assert.match(e.why, /^deadline passed/); assert.ok(e.ms >= 120 && e.ms < 195, `${e.ms}`);
  assert.equal(ws.terminated, true);
});
test("socket: one whose closing handshake gets no answer is cut when the wait for it ends", async () => {
  let ws;
  class Stuck extends socketClass((x) => { ws = x; x.on("sent", (m) => x.deliver(statusTo(m, 0))); x.open(); }) { close () {} terminate () { this.terminated = true; this.readyState = 3; } }
  const e = await look(fakeIo({ WebSocket: Stuck, checkMs: 100 }), "socket", account(), "token", "matrix");
  assert.equal(e.outcome, "empty"); assert.equal(ws.terminated, true); assert.ok(e.ms < 180);
});
const serve = async (host, handler) => { const s = http.createServer(handler); await new Promise((ok, no) => { s.once("error", no); s.listen(0, host, ok); }); return s; };
test("the probe's own HTTP: requests of one look share its deadline; elsewhere each has its own", async () => {
  const s = await serve("127.0.0.1", (_q, r) => setTimeout(() => r.end("{}"), 200));
  const url = `http://127.0.0.1:${s.address().port}/`, now = () => performance.now();
  try {
    const t = now(), one = httpMeter({ checkMs: 320, now }, t + 320);
    assert.equal((await one.fetch(url)).status, 200);
    await assert.rejects(one.fetch(url), /deadline of 320 ms/);
    await assert.rejects(one.fetch(url), /had passed/); one.close();
    const each = httpMeter({ checkMs: 320, now }); await each.fetch(url); await each.fetch(url); each.close();
  } finally { s.closeAllConnections(); s.close(); }
});
test("the probe's own HTTP reaches an IPv6 loopback address", async (t) => {
  let s; try { s = await serve("::1", (_q, r) => r.end("six")); } catch (e) { return t.skip(`no IPv6 loopback here (${e.code})`); }
  const m = httpMeter({ checkMs: 1000, now: () => performance.now() });
  try { assert.equal(await (await m.fetch(`http://[::1]:${s.address().port}/`)).text(), "six"); } finally { m.close(); s.close(); }
});
test("the mediator's DID: only a did:peer:2 with loopback endpoints; any other is refused before it is resolved", async () => {
  let asked = 0;
  const med = (over = {}) => async () => { asked++; return { ...MED, authEndpoint: `${MED.restEndpoint}/authenticate`, ...over }; };
  for (const did of ["did:webvh:abc:example.org", "did:web:localhost", "did:peer:4zQ", "did:key:z6Mk"]) await assert.rejects(localMediator(did, med()), /not resolved/);
  assert.equal(asked, 0);
  assert.equal((await localMediator("did:peer:2.V", med())).did, MED.did);
  for (const k of ["restEndpoint", "authEndpoint", "wsEndpoint"]) await assert.rejects(localMediator("did:peer:2.V", med({ [k]: "https://mediator.example.org/x" })), /not the local test mediator/);
});
