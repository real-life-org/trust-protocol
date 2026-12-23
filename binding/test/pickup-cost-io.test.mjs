// The functions of live-pickup-cost-probe.mjs that run on the wire (pickup-cost-io.mjs), over a simulated
// mediator: HTTP answers, sockets and a child process are scripted here, the code under test is the real one.
// Every place that could turn silence, a deadline, a failed connection or an unreadable answer into a yes or a no
// is driven into exactly that, and must come out undetermined, with its own reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { authenticateToMediator } from "@openvtc/vti-didcomm-js";
import { checkedFetch, depositOne, firstSignIn, look, presence, watchAbort, socketControl, LIVE, STATUS } from "../pickup-cost-io.mjs";
import { depositSummary, judgeAbort, judgeAbortStep, setupEstablished, tallyCarried } from "../pickup-cost.mjs";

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
    send (d) { this.sent.push(d); this.emit("sent", JSON.parse(d)); }
    open () { this.readyState = 1; this.emit("open"); }
    deliver (x) { this.emit("message", typeof x === "string" ? x : JSON.stringify(x)); }
    close () { if (this.readyState !== 3) { this.readyState = 3; setImmediate(() => this.emit("close")); } }
  };
}
/** the io the probe hands in, with the mediator simulated: DIDComm as plain JSON, a fixed sign-in */
function fakeIo ({ fetch = timeout, WebSocket = socketClass(() => {}), signIn, checkMs = 250, abortMs = 20 } = {}) {
  let n = 0;
  return {
    WebSocket, sha, isTsp: (t) => t.startsWith("-E"), now: () => performance.now(), checkMs, abortMs, ack: false,
    toMediator: async (_id, _med, type, body) => { const id = `q${++n}`; return { id, packed: JSON.stringify({ id, type, body }) }; },
    fromMediator: async (_id, _med, text) => { try { return JSON.parse(text); } catch { return null; } },
    signIn: signIn ?? (async () => ({ mediator: MED, accessToken: "token" })),
    meter: () => ({ fetch: (url, init) => fetch(url, init), add () {}, bytes: () => ({ out: 0, in: 0 }), close () {} }),
  };
}
const account = (stored = []) => ({ id: { did: DID }, med: MED, token: "token", stored: new Set(stored) });
const statusTo = (req, count, did = DID) => ({ type: STATUS, thid: req.id, body: { recipient_did: did, message_count: count } });

// ── the deposit: the 101st once refused, once without an answer ──────────────────────────────────────────────────
const EXPECTED = "e".repeat(64);
const deposit = (fetch) => depositOne({ fetch }, { mediator: MED, accessToken: "t" }, DID, { bytes: new Uint8Array(4), expected: EXPECTED });
test("deposit #101 with the mediator's refusal (503 and a problem report, as recorded) is refused, with its code", async () => {
  const r = await deposit(async () => answer(503, REFUSAL));
  assert.equal(r.state, "refused"); assert.equal(r.code, "e.p.limits.queue.peer"); assert.equal(r.httpStatus, 503);
});
test("deposit #101: the refusal's body on another status, or under another error type, is undetermined", async () => {
  for (const res of [answer(200, REFUSAL), answer(429, REFUSAL), answer(503, { ...REFUSAL, errorCodeStr: "ServiceUnavailable" })]) assert.equal((await deposit(async () => res)).state, "undetermined");
});
test("deposit: the same Stored body is stored on 200 and undetermined on 503, and the setup is then not established", async () => {
  const body = ok({ Stored: { messages: [[DID, EXPECTED]], errors: [] } });
  const at = async (status, b = body) => { const d = await deposit(async () => answer(status, b)); return [d.state, setupEstablished(depositSummary([{ deposits: [d] }])).established]; };
  assert.deepEqual(await at(200), ["stored", true]);
  assert.deepEqual(await at(503), ["undetermined", false]);
  assert.deepEqual(await at(503, { ...body, httpCode: 503 }), ["undetermined", false]);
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
    const r = await look(fakeIo({ signIn: async () => { throw new Error("ECONNRESET"); } }), method, account([sha("m1")]), "full", 0);
    assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["error"]); assert.match(r.why, /ECONNRESET/);
  }
});

// ── the fetch look and the status look ───────────────────────────────────────────────────────────────────────────
const list = (...msgs) => ok({ success: msgs.map((m) => ({ msg_id: sha(m), to_address: sha(DID), receive_id: "1-0", msg: m })), get_errors: [], delete_errors: [] });
test("fetch look: no answer, a 500 or an unreadable answer is no-answer with the reason; a list is read", async () => {
  for (const [fetch, re] of [[timeout, /no answer read/], [async () => answer(500, { message: "x" }), /status 500/], [async () => answer(200, "nope"), /unreadable/], [async () => answer(200, ok({})), /without a list/], [async () => answer(401, UNAUTHORIZED), /status 401/],
    [async () => answer(503, list("m1")), /HTTP status 503, but the body names 200/], [async () => answer(503, { ...list("m1"), httpCode: 503 }), /neither a success nor an error/],
    [async () => answer(200, ok({ ...list("m1").data, get_errors: [["x", "y"]] })), /may not be whole/]]) {
    const r = await look(fakeIo({ fetch }), "fetch", account([sha("m1")]), "token", 0);
    assert.equal(r.outcome, "no-answer"); assert.match(r.why, re); assert.deepEqual(r.kinds, ["fetch"]);
  }
  assert.equal((await look(fakeIo({ fetch: async () => answer(200, list("m1")) }), "fetch", account([sha("m1")]), "token", 0)).outcome, "mail");
  assert.equal((await look(fakeIo({ fetch: async () => answer(200, list()) }), "fetch", account(), "token", 0)).outcome, "empty");
});
test("status look: no answer, no Ephemeral, or a status not threaded to the request is no-answer; a threaded one is read", async () => {
  let req;
  const io = (reply) => { const x = fakeIo({ fetch: async (_u, init) => { req = JSON.parse(init.body); return reply(); } }); return x; };
  assert.equal((await look(io(timeout), "status", account(), "token", 0)).outcome, "no-answer");
  assert.equal((await look(io(async () => answer(200, ok({}))), "status", account(), "token", 0)).outcome, "no-answer");
  assert.equal((await look(io(async () => answer(200, ok({ Ephemeral: JSON.stringify({ type: STATUS, thid: "other", body: { recipient_did: DID, message_count: 0 } }) }))), "status", account(), "token", 0)).outcome, "no-answer");
  for (const [status, httpCode] of [[503, 200], [503, 503], [200, 503]]) {   // the right status message, on an answer that is no success
    assert.equal((await look(io(async () => answer(status, ok({ Ephemeral: JSON.stringify(statusTo(req, 0)) }, httpCode))), "status", account(), "token", 0)).outcome, "no-answer");
  }
  assert.equal((await look(io(async () => answer(200, ok({ Ephemeral: JSON.stringify(statusTo(req, 0)) }))), "status", account(), "token", 0)).outcome, "empty");
});

// ── the socket look: every reason that applies, none overwritten ─────────────────────────────────────────────────
/** a socket that opens and answers the change with `reply(change)`; frames as given */
const liveSocket = (reply, frames = []) => socketClass((ws) => { ws.on("sent", (m) => { if (m.type === LIVE) { for (const f of frames) ws.deliver(f); const s = reply(m); if (s) ws.deliver(s); } }); ws.open(); });
test("socket: a status naming 2 and no frame within the deadline is no-answer for the frames, not for the status", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 2)) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", 0);
  assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["frames"]);
  assert.match(r.why, /deadline passed: 0 of the 2 frame\(s\) the status names came/); assert.doesNotMatch(r.why, /no status/);
});
test("socket: neither a status nor the frames: both reasons, counted apart", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket(() => null) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", 0);
  assert.equal(r.outcome, "no-answer"); assert.deepEqual(r.kinds, ["status", "frames"]);
  assert.match(r.why, /no status threaded to the change/); assert.match(r.why, /0 of the 2 frame\(s\) stored came/);
});
test("socket: a status not threaded to the change is not taken, and said", async () => {
  const r = await look(fakeIo({ WebSocket: liveSocket(() => ({ type: STATUS, thid: "other", body: { recipient_did: DID, message_count: 0 } })) }), "socket", account(), "token", 0);
  assert.equal(r.outcome, "no-answer"); assert.match(r.why, /1 not threaded to it/);
});
test("socket: one that does not open, or closes early, is no-answer with the socket's reason, never empty", async () => {
  const refused = socketClass((ws) => ws.emit("unexpected-response", {}, { statusCode: 401 }));
  const r1 = await look(fakeIo({ WebSocket: refused }), "socket", account(), "token", 0);
  assert.equal(r1.outcome, "no-answer"); assert.ok(r1.kinds.includes("socket")); assert.match(r1.why, /the socket did not open \(upgrade refused \(401\)\)/);
  const drops = socketClass((ws) => { ws.open(); setImmediate(() => { ws.readyState = 3; ws.emit("close"); }); });
  const r2 = await look(fakeIo({ WebSocket: drops }), "socket", account(), "token", 0);
  assert.equal(r2.outcome, "no-answer"); assert.ok(r2.kinds.includes("socket")); assert.match(r2.why, /closed before the answer was complete/);
});
test("socket: a change that cannot be sent ends the look as no-answer for the socket, with its reason, not a crash", async () => {
  const io = fakeIo({ WebSocket: socketClass((ws) => ws.open()) });
  io.toMediator = async () => { throw new Error("pack failed"); };
  const r = await look(io, "socket", account(), "token", 0);
  assert.equal(r.outcome, "no-answer"); assert.ok(r.kinds.includes("socket")); assert.match(r.why, /the change did not go out \(pack failed\)/);
});
test("socket: the threaded status and all its frames give mail; a status naming 0 gives empty", async () => {
  assert.equal((await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 2), [frame(1), frame(2)]) }), "socket", account([sha(frame(1)), sha(frame(2))]), "token", 0)).outcome, "mail");
  assert.equal((await look(fakeIo({ WebSocket: liveSocket((m) => statusTo(m, 0)) }), "socket", account(), "token", 0)).outcome, "empty");
});

test("redelivery: a fetch look without an answer leaves its ids undetermined, never not seen", async () => {
  const a = account([sha("m1")]);
  const seen = await look(fakeIo({ fetch: async () => answer(200, list("m1")) }), "fetch", a, "token", 0);
  const lost = await look(fakeIo({ fetch: timeout }), "fetch", a, "token", 0);
  const t = tallyCarried(new Map([[0, a.stored]]), [new Map([[0, seen]]), new Map([[0, lost]])]);
  assert.equal(t.seenInPassesMin, 1); assert.equal(t.notSeenInACompleteLook, 0); assert.equal(t.undeterminedIdPasses, 1);
});

// ── presence ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("presence: an account whose fetch gets no answer, or whose sign-in fails, leaves the step open with the reason", async () => {
  const r1 = await presence(fakeIo({ fetch: timeout }), [account([sha("m1")])]);
  assert.equal(r1.verdict, "open"); assert.match(r1.reasons[0], /no answer read/);
  const r2 = await presence(fakeIo({ signIn: async () => { throw new Error("ECONNREFUSED"); } }), [account([sha("m1")])]);
  assert.equal(r2.verdict, "open"); assert.match(r2.reasons[0], /sign-in failed \(ECONNREFUSED\)/);
  assert.equal((await presence(fakeIo({ fetch: async () => answer(200, list("m1")) }), [account([sha("m1")])])).verdict, "pass");
  assert.equal((await presence(fakeIo({ fetch: async () => answer(200, list()) }), [account([sha("m1")])])).verdict, "fail");
});

// ── the abort ────────────────────────────────────────────────────────────────────────────────────────────────────
/** a scripted child process: `script(child)` runs once the watch has started */
function child (script) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stdin = { end () {} }; c.killed = [];
  c.kill = (sig) => { c.killed.push(sig); setImmediate(() => c.emit("exit", null, sig)); };
  setImmediate(() => script(c));
  return c;
}
const accts = [account([sha("m1")])];
const step = async (ch, io = fakeIo()) => { const ev = await watchAbort(io, ch, accts, "[]"); const a = judgeAbort(ev, io.abortMs); return { ev, a, verdict: judgeAbortStep(a, { verdict: "pass", missing: [] }).verdict }; };
test("abort: a child that ends with code 1 before any frame is not-aborted, and the step after it is open", async () => {
  const r = await step(child((c) => c.emit("exit", 1, null)));
  assert.equal(r.a.state, "not-aborted"); assert.equal(r.verdict, "open"); assert.deepEqual(r.ev.exit, { code: 1, signal: null, at: r.ev.exit.at });
});
test("abort: a child that brings no stored test message is given up and undetermined, not an abort", async () => {
  const r = await step(child((c) => c.stdout.emit("data", `frame 0 ${sha("other")}\n`)));
  assert.equal(r.ev.killSentAt, null); assert.ok(r.ev.gaveUpAt >= 499);
  assert.equal(r.a.state, "undetermined"); assert.equal(r.verdict, "open");
});
test("abort: the first stored test message, the kill ABORT_MS later and the end by it are an observed abort", async () => {
  const r = await step(child((c) => c.stdout.emit("data", `frame 0 ${sha("m1")}\n`)));
  assert.equal(r.a.state, "observed"); assert.equal(r.verdict, "pass"); assert.ok(r.ev.killSentAt - r.ev.firstFrameAt >= 19);
});

// ── the control on the socket ────────────────────────────────────────────────────────────────────────────────────
const ctlAcct = () => ({ ...account(), med: MED });
test("control: a socket that does not open, or closes during the wait, is undetermined; open and silent is not answered", async () => {
  const refused = socketClass((ws) => { ws.emit("error", new Error("ECONNREFUSED")); });
  const r0 = await socketControl(fakeIo({ WebSocket: refused }), ctlAcct(), false, 30);
  assert.equal(r0.state, "undetermined"); assert.match(r0.why, /the socket did not open \(ECONNREFUSED\)/);
  const drops = socketClass((ws) => { ws.open(); setTimeout(() => { ws.readyState = 3; ws.emit("close"); }, 5); });
  assert.equal((await socketControl(fakeIo({ WebSocket: drops }), ctlAcct(), false, 30)).state, "undetermined");
  const silent = socketClass((ws) => ws.open());
  assert.equal((await socketControl(fakeIo({ WebSocket: silent }), ctlAcct(), false, 30)).state, "not answered");
});
test("control with live delivery: no status to the change is undetermined; a threaded status to the request is answered", async () => {
  const noChange = socketClass((ws) => ws.open());
  assert.equal((await socketControl(fakeIo({ WebSocket: noChange }), ctlAcct(), true, 30)).state, "undetermined");
  const answers = socketClass((ws) => { ws.on("sent", (m) => ws.deliver(statusTo(m, 1))); ws.open(); });
  assert.equal((await socketControl(fakeIo({ WebSocket: answers }), ctlAcct(), true, 30)).state, "answered");
});
