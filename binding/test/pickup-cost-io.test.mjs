// What live-pickup-cost-probe.mjs does on the wire (pickup-cost-io.mjs), over a mediator kept in memory whose answers
// can be altered, delayed on a clock the tests set, or lost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { authenticateToMediator } from "@openvtc/vti-didcomm-js";
import { depositOne, each, firstSignIn, httpMeter, localMediator, look, readInbox, STATUS } from "../pickup-cost-io.mjs";
import { conclude, openLog } from "../pickup-cost.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const MED = { did: "did:peer:med", restEndpoint: "http://127.0.0.1:1/mediator/v1", authEndpoint: "http://127.0.0.1:1/authenticate" };
const answer = (status, body) => ({ ok: status === 200, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
/** bodies as recorded from the test mediator 0.66.0 on 23 December 2026 */
const ok = (data) => ({ sessionId: "s", httpCode: 200, errorCode: 0, errorCodeStr: "NA", message: "Success", data });
const REFUSAL = { sessionId: "s", httpCode: 503, errorCode: 95, errorCodeStr: "DIDCommProblemReport", message: "{\"code\":\"e.p.limits.queue.peer\",\"comment\":\"Too many messages already waiting for this recipient\"}" };
const UNAUTHORIZED = { errorCode: 401, errorCodeStr: "401 Unauthorized", httpCode: 401, message: "Invalid token", sessionId: "UNAUTHORIZED" };

/** The io over a mediator in memory. `clock.t` is the time; `slow[step]` is how long a step takes on it ("auth",
 *  "fetch", "status", "deposit", "unpack"); `alter(step, answer)` changes an answer. Boxes: did → Map id → text. */
function simulated ({ slow = {}, alter = (_s, a) => a, checkMs = 40 } = {}) {
  const clock = { t: 0 }, box = new Map(); let n = 0;
  const of = (did) => box.get(did) ?? box.set(did, new Map()).get(did);
  const step = (s, body) => { clock.t += slow[s] ?? 0; return alter(s, answer(200, ok(body))); };
  const fetch = async (url, init) => {
    if (url === MED.authEndpoint) return step("auth", { access_token: init.body });
    const did = init.headers.authorization.slice(7);
    if (url.endsWith("/fetch")) return step("fetch", { success: [...of(did)].map(([id, m]) => ({ msg_id: id, to_address: sha(did), msg: m })), get_errors: [], delete_errors: [] });
    if (init.headers["content-type"] === "application/octet-stream") { const [to, m] = init.body.split("|"); of(to).set(sha(m), m); return step("deposit", { Stored: { messages: [[to, sha(m)]], errors: [] } }); }
    return step("status", { Ephemeral: JSON.stringify({ type: STATUS, thid: JSON.parse(init.body).id, body: { recipient_did: did, message_count: of(did).size } }) });
  };
  const io = {
    log: openLog(), sha, now: () => clock.t, checkMs,
    meter: () => ({ fetch, bytes: () => ({ out: 1, in: 1 }), close () {} }),
    signIn: async (id, f) => ({ mediator: MED, accessToken: (await (await f(MED.authEndpoint, { body: id.did })).text().then(JSON.parse)).data.access_token }),
    toMediator: async () => { const id = `q${++n}`; return { id, packed: JSON.stringify({ id }) }; },
    fromMediator: async (_i, _m, t) => { await null; clock.t += slow.unpack ?? 0; return JSON.parse(t); },
  };
  return { io, of, slow };
}
const account = async (io, key) => { const id = { did: `did:key:${key}` }; return { key, id, stored: new Set(), ...await firstSignIn(io, io.meter(), id, key) }; };
const deposit = (io, acct, text) => depositOne(io, io.meter(), acct, acct, { bytes: `${acct.id.did}|${text}`, expected: sha(text) });
/** two accounts, one with two messages, looked at in every way between two checks; `between` acts before the last */
async function run (o = {}, between = () => {}) {
  const s = simulated(o), { io } = s, accounts = [await account(io, "a"), await account(io, "b")];
  await deposit(io, accounts[0], "m1"); await deposit(io, accounts[0], "m2");
  await each(accounts, 8, (a) => readInbox(io, a, "before"));
  for (const m of ["fetch", "status"]) for (const auth of ["full", "token"]) await each(accounts, 8, (a) => look(io, m, a, auth, 8));
  between(s, accounts);
  await each(accounts, 8, (a) => readInbox(io, a, "after"));
  return ["before", "after"].map((step) => conclude(io.log.entries, step, ["fetch", "status"]).verdict);
}

test("a whole run: the looks find the mail by both ways, and it is still there afterwards", async () => {
  assert.deepEqual(await run(), ["pass", "pass"]);
  const { io } = simulated(), a = await account(io, "a"), b = await account(io, "b"); await deposit(io, a, "m1");
  for (const m of ["fetch", "status"]) for (const auth of ["full", "token"]) { assert.equal((await look(io, m, a, auth, 1)).outcome, "mail"); assert.equal((await look(io, m, b, auth, 1)).outcome, "empty"); }
});
test("a message that is gone after the looks, or lies with another account, fails the check", async () => {
  const id = sha("m1");
  assert.deepEqual(await run({}, ({ of }, [a]) => of(a.id.did).delete(id)), ["pass", "fail"]);
  assert.deepEqual(await run({}, ({ of }, [a, b]) => { of(a.id.did).delete(id); of(b.id.did).set(id, "m1"); }), ["pass", "fail"]);
});

// ── the deadline, in one place, on a clock the test sets (CHECK_MS=40; the timer itself never fires here) ──────
for (const [ms, valid] of [[20, true], [75, false]]) {
  test(`an answer after ${ms} ms ${valid ? "counts" : "does not count"}: look, unpacking, sign-in, deposit, inbox`, async () => {
    const s = simulated(), { io } = s, a = await account(io, "a"); await deposit(io, a, "m0");
    const at = async (step, f) => { s.slow[step] = ms; try { return await f(); } finally { delete s.slow[step]; } };
    for (const [step, m, auth] of [["fetch", "fetch", "token"], ["status", "status", "token"], ["unpack", "status", "token"], ["auth", "fetch", "full"], ["auth", "status", "full"]]) {
      const e = await at(step, () => look(io, m, a, auth, 1));
      assert.equal(e.outcome, valid ? "mail" : "no-answer", `${m} ${step}`); if (!valid) assert.match(e.why, /no end within the deadline of 40 ms/);
    }
    assert.equal((await at("fetch", () => readInbox(io, a, "before"))).state, valid ? "read" : "no-answer");
    const signIns = () => io.log.entries.filter((e) => e.kind === "signin").length, before = signIns();
    if (valid) await at("auth", () => account(io, "b")); else await assert.rejects(at("auth", () => account(io, "b")), /deadline/);
    assert.equal(signIns() - before, valid ? 1 : 0);
    const d = await at("deposit", () => deposit(io, a, "m1"));
    assert.equal(d.state, valid ? "stored" : "undetermined"); assert.equal(a.stored.has(sha("m1")), valid); assert.equal(d.id !== undefined, valid);
  });
}
test("the deadline covers a look as a whole: a sign-in and an answer of 25 ms each are too long together", async () => {
  const s = simulated(), a = await account(s.io, "a"); s.slow.auth = s.slow.fetch = 25;
  assert.equal((await look(s.io, "fetch", a, "full", 1)).outcome, "no-answer"); assert.equal((await look(s.io, "fetch", a, "token", 1)).outcome, "empty");
});
test("an answer or an unpacking that never ends is given up at the deadline", async () => {
  for (const k of ["fetch", "unpack"]) {
    const { io } = simulated(), a = await account(io, "a"), never = () => new Promise(() => {});
    if (k === "fetch") io.meter = () => ({ fetch: never, bytes: () => ({}), close () {} }); else io.fromMediator = never;
    assert.equal((await look(io, "status", a, "token", 1)).outcome, "no-answer", k);
  }
});

// ── answers that say otherwise ───────────────────────────────────────────────────────────────────────────────────
test("looks: a failed request, another status, an unreadable or partial answer is no-answer with its reason", async () => {
  const one = async (method, change) => { let on = false; const { io } = simulated({ alter: (_s, a) => (on ? change(a) : a) }), a = await account(io, "a"); on = true; return look(io, method, a, "token", 1); };
  for (const m of ["fetch", "status"]) for (const [change, re] of [
    [() => { throw new Error("ECONNRESET"); }, /no answer read \(ECONNRESET\)/], [() => answer(401, UNAUTHORIZED), /status 401/], [() => answer(200, "nope"), /unreadable/],
    [(a) => ({ ...a, status: 503 }), /HTTP status 503, but the body names 200/], [() => answer(200, ok({})), /without a list|no readable status/],
  ]) { const e = await one(m, change); assert.equal(e.outcome, "no-answer"); assert.match(e.why, re); }
  assert.match((await one("fetch", () => answer(200, ok({ success: [], get_errors: [["x", "y"]] })))).why, /may not be whole/);
  assert.match((await one("status", () => answer(200, ok({ Ephemeral: JSON.stringify({ type: STATUS, thid: "other", body: { recipient_did: "did:key:a", message_count: 0 } }) })))).why, /not threaded to the request/);
});
test("deposit: the mediator's refusal (503, as recorded) is refused; a success on 503 or a lost answer is undetermined", async () => {
  const one = async (change) => { let on = false; const { io } = simulated({ alter: (_s, a) => (on ? change(a) : a) }), a = await account(io, "a"); on = true; return deposit(io, a, "m1"); };
  const r = await one(() => answer(503, REFUSAL)); assert.equal(r.state, "refused"); assert.equal(r.code, "e.p.limits.queue.peer");
  assert.equal((await one((a) => ({ ...a, status: 503 }))).state, "undetermined");
  assert.equal((await one(() => { throw new Error("ECONNRESET"); })).state, "undetermined");
});

const pair = await crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])).privateKey);
const raw = (x) => new Uint8Array(Buffer.from(x, "base64url"));
test("sign-in through the library: a challenge or a token counts only on a success whose status and body agree", async () => {
  const id = `${MED.did}#k`, X = "z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc";   // an X25519 key as multibase (did:key test vector)
  const resolve = async () => ({ didDocument: { id: MED.did, verificationMethod: [{ id, type: "Multikey", controller: MED.did, publicKeyMultibase: X }], keyAgreement: [id], service: [{ id: "#s", type: "DIDCommMessaging", serviceEndpoint: [{ uri: MED.restEndpoint }] }] } });
  const { io } = simulated({ checkMs: 1000 });
  io.signIn = (_id, fetch) => authenticateToMediator({ mediatorDid: MED.did, clientDid: "did:key:zR", clientX25519Private: raw(pair.d), clientX25519Public: raw(pair.x), fetch, netPolicy: { allowInsecure: true, allowPrivate: true }, resolve });
  const over = (c, t) => firstSignIn(io, { fetch: async (url) => (String(url).endsWith("/challenge") ? c : t), bytes: () => ({}) }, {}, "a");
  const c = ok({ challenge: "c", session_id: "s" }), t = ok({ access_token: "tok" });
  assert.equal((await over(answer(200, c), answer(200, t))).token, "tok");
  for (const [x, y] of [[answer(503, c), answer(200, t)], [answer(200, c), answer(503, t)], [answer(200, c), answer(200, { ...t, httpCode: 503 })], [answer(200, c), answer(401, UNAUTHORIZED)]]) await assert.rejects(over(x, y), /sign-in answer/);
});

// ── the wire itself ──────────────────────────────────────────────────────────────────────────────────────────────
const serve = async (host, handler) => { const s = http.createServer(handler); await new Promise((yes, no) => { s.once("error", no); s.listen(0, host, yes); }); return s; };
test("a real request is cut at the deadline: its connection closes and does not hold up the next deposit", async () => {
  let cut, asked = 0; const closed = new Promise((r) => { cut = r; });
  const s = await serve("127.0.0.1", (q, r) => { if (asked++) r.end(JSON.stringify(ok({ Stored: { messages: [["did:key:a", "e"]], errors: [] } }))); else q.socket.on("close", cut); });
  const m = httpMeter();
  try {
    const { io } = simulated({ checkMs: 150 }), a = await account(io, "a"); io.now = () => performance.now();
    a.med = { ...MED, restEndpoint: `http://127.0.0.1:${s.address().port}` };
    const one = () => depositOne(io, m, a, a, { bytes: "x", expected: "e" });
    assert.equal((await one()).state, "undetermined"); await closed; assert.equal((await one()).state, "stored"); assert.ok(m.bytes().out > 0);
  } finally { m.close(); s.closeAllConnections(); s.close(); }
});
test("an IPv6 loopback address is reached; any other host is not", async (t) => {
  await assert.rejects(httpMeter().fetch("https://mediator.example.org/x"), /not the local test mediator/);
  let s; try { s = await serve("::1", (_q, r) => r.end("six")); } catch (e) { return t.skip(`no IPv6 loopback here (${e.code})`); }
  const m = httpMeter(); try { assert.equal(await (await m.fetch(`http://[::1]:${s.address().port}/`)).text(), "six"); } finally { m.close(); s.close(); }
});
test("the mediator's DID: only a did:peer:2 with loopback endpoints; any other is refused before it is resolved", async () => {
  let asked = 0; const med = (over = {}) => async () => { asked++; return { ...MED, ...over }; };
  for (const did of ["did:webvh:abc:example.org", "did:web:localhost", "did:peer:4zQ", "did:key:z6Mk"]) await assert.rejects(localMediator(did, med()), /not resolved/);
  assert.equal(asked, 0); assert.equal((await localMediator("did:peer:2.V", med())).did, MED.did);
  for (const k of ["restEndpoint", "authEndpoint"]) await assert.rejects(localMediator("did:peer:2.V", med({ [k]: "https://mediator.example.org/x" })), /not the local test mediator/);
});
