// mux-grant.mjs offline: the looks of live-mux-grant-probe.mjs over a simulated mediator, down to the real
// DIDComm unpacking of its answers, and the judge. What is checked above all: a silence, a timeout, a broken
// connection, an unreadable or unthreaded answer, or a failure of the mediator (5xx) is `open`, never `yes`
// or `no`; a right counts as refused only on the mediator's explicit refusal; a reason is kept as it came.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pack as didcommPack, unpack as didcommUnpack, jwk } from "@openvtc/vti-didcomm-js";
import { newDidKey, keysOf } from "../wake-kit.mjs";
import * as J from "../mux-grant.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const MED = newDidKey(seed(7)), ME = newDidKey(seed(8)), ACCOUNT = "did:key:z6MkAccountOfTheTest";
const REQ = "req-1";

/** A message of the simulated mediator, authcrypted to ME, as the real mediator returns it in `data.Ephemeral`. */
async function fromMediator(type, body, extra = {}) {
  const message = { id: "m-1", type, from: MED.did, to: [ME.did], created_time: 1, thid: REQ, body, ...extra };
  return didcommPack({ message, sender: { kid: MED.xKid, privateJwk: jwk.privateJwk("X25519", MED.xSecret, MED.xPub) }, recipient: { kid: ME.xKid, publicJwk: jwk.publicJwk("X25519", ME.xPub) } });
}
const openMsg = async (text) => {
  try { const u = await didcommUnpack(text, { kid: ME.xKid, privateJwk: jwk.privateJwk("X25519", ME.xSecret, ME.xPub) }, { publicJwk: jwk.publicJwk("X25519", keysOf(MED.did).xPub) }); return u.authenticated ? u.message : null; } catch { return null; }
};
const answer = (status, json) => async () => ({ status, text: async () => (typeof json === "string" ? json : JSON.stringify(json)) });
const eph = async (type, body, extra) => ({ httpCode: 200, errorCode: 0, data: { Ephemeral: await fromMediator(type, body, extra) } });
const problem = (code, status = 400) => answer(status, { httpCode: status, errorCodeStr: "DIDCommProblemReport", message: JSON.stringify({ code, comment: "x" }) });
const never = () => new Promise(() => {});
const reset = async () => { throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }); };
const io = (fetch) => ({ fetch, rest: "http://127.0.0.1:1/mediator/v1", ms: 60, pack: async () => ({ id: REQ, jwe: "{}" }), openMsg });
const STATUS = "https://didcomm.org/messagepickup/3.0/status", DELIVERY = "https://didcomm.org/messagepickup/3.0/delivery";

test("status: the mediator's threaded status for the account is yes, with its count", async () => {
  const r = await J.lookStatus(io(answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: 3 }))), "t", ACCOUNT);
  assert.equal(r.obs.seen, J.YES);
  assert.equal(r.obs.count, 3);
});

test("status: silence, a timeout and a broken connection are open, never no", { timeout: 5000 }, async () => {
  for (const f of [never, reset]) {
    const r = await J.lookStatus(io(f), "t", ACCOUNT);
    assert.equal(r.obs.seen, J.OPEN);
    assert.ok(r.obs.why.length > 0);
  }
  const t = await J.lookStatus(io(never), "t", ACCOUNT);
  assert.match(t.obs.why, /within 60 ms/);
});

test("status: an answer that cannot be read, is not threaded, names another account or no valid count is open", async () => {
  const cases = [
    answer(200, "not json"),
    answer(200, { httpCode: 200, data: {} }),
    answer(200, { httpCode: 200, data: { Ephemeral: "garbage" } }),
    answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: 3 }, { thid: "another" })),
    answer(200, await eph(STATUS, { recipient_did: "did:key:z6MkOther", message_count: 3 })),
    answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: -1 })),
    answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: "3" })),
    answer(200, await eph(DELIVERY, { recipient_did: ACCOUNT })),
  ];
  for (const f of cases) assert.equal((await J.lookStatus(io(f), "t", ACCOUNT)).obs.seen, J.OPEN);
});

test("status: an explicit problem report (4xx) is no with its code; a 5xx or a 4xx without one is open", async () => {
  const r = await J.lookStatus(io(problem("e.p.authorization.did.session_mismatch")), "t", ACCOUNT);
  assert.equal(r.obs.seen, J.NO);
  assert.equal(r.obs.code, "e.p.authorization.did.session_mismatch");
  assert.equal((await J.lookStatus(io(problem("me.res.storage.error", 503)), "t", ACCOUNT)).obs.seen, J.OPEN);
  assert.equal((await J.lookStatus(io(answer(400, "Bad Request")), "t", ACCOUNT)).obs.seen, J.OPEN);
  assert.equal((await J.lookStatus(io(answer(403, { errorCodeStr: "Forbidden", message: "no" })), "t", ACCOUNT)).obs.seen, J.OPEN);
});

test("delivery: the frames handed over are yes with their ids; an empty status is yes with none; the rest as for status", async () => {
  const att = [{ id: "a1", data: { base64: Buffer.from("-EFRAME1").toString("base64url") } }, { id: "a2", data: { base64: Buffer.from("-EFRAME2").toString("base64url") } }];
  const r = await J.lookDelivery(io(answer(200, await eph(DELIVERY, { recipient_did: ACCOUNT }, { attachments: att }))), "t", ACCOUNT);
  assert.equal(r.obs.seen, J.YES);
  assert.deepEqual(r.obs.ids, ["a1", "a2"]);
  assert.equal(r.obs.frames[0].text, "-EFRAME1");
  assert.deepEqual((await J.lookDelivery(io(answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: 0 }))), "t", ACCOUNT)).obs.ids, []);
  assert.equal((await J.lookDelivery(io(answer(200, await eph(STATUS, { recipient_did: ACCOUNT, message_count: 2 }))), "t", ACCOUNT)).obs.seen, J.OPEN);
  assert.equal((await J.lookDelivery(io(answer(200, await eph(DELIVERY, { recipient_did: "did:key:z6MkOther" }, { attachments: att }))), "t", ACCOUNT)).obs.seen, J.OPEN);
  assert.equal((await J.lookDelivery(io(answer(200, await eph(DELIVERY, { recipient_did: ACCOUNT }, { attachments: [] }))), "t", ACCOUNT)).obs.seen, J.OPEN);
  assert.equal((await J.lookDelivery(io(problem("e.p.authorization.did.session_mismatch")), "t", ACCOUNT)).obs.seen, J.NO);
  for (const f of [never, reset]) assert.equal((await J.lookDelivery(io(f), "t", ACCOUNT)).obs.seen, J.OPEN);
});

test("delete: named only as deleted is yes, named once as failed with a reason is no, anything else is open", async () => {
  const reason = (id) => [id, "Mediator Error: code(Problem Report: code: w.m.database.message.delete.not_found, comment: …): 404"];
  const body = { httpCode: 200, data: { success: ["x", "b"], errors: [reason("y"), ["w", "failed"], reason("b"), reason("t"), reason("t")] } };
  const r = await J.lookDelete(io(answer(200, body)), "t", ["x", "y", "z", "w", "b", "t"]);
  assert.deepEqual(r.per.map((p) => p.seen), [J.YES, J.NO, J.OPEN, J.OPEN, J.OPEN, J.OPEN]);
  assert.equal(r.per[1].code, "w.m.database.message.delete.not_found");
  assert.match(r.per[3].why, /without a readable reason/);
  assert.match(r.per[4].why, /as deleted and as failed/);
  assert.match(r.per[5].why, /more than once/);
  for (const f of [never, reset, answer(500, "oops"), answer(200, { data: {} })]) assert.deepEqual((await J.lookDelete(io(f), "t", ["x"])).per.map((p) => p.seen), [J.OPEN]);
});

test("send: stored under the expected id is yes, an explicit refusal is no, anything else is open", async () => {
  const stored = (id) => answer(200, { httpCode: 200, data: { Stored: { messages: [["did:key:z6MkTo", id]], errors: [] } } });
  assert.equal((await J.lookSend(io(stored("q1")), "t", new Uint8Array(1), "q1")).obs.seen, J.YES);
  assert.equal((await J.lookSend(io(stored("q2")), "t", new Uint8Array(1), "q1")).obs.seen, J.OPEN);
  const no = await J.lookSend(io(problem("e.p.authorization.did.session_mismatch")), "t", new Uint8Array(1), "q1");
  assert.equal(no.obs.seen, J.NO);
  for (const f of [never, reset, answer(200, "x"), problem("e.x", 502)]) assert.equal((await J.lookSend(io(f), "t", new Uint8Array(1), "q1")).obs.seen, J.OPEN);
});

test("fetch: only a complete reading of the owner's own items is a reference; a full page, a duplicate, a failed or unreadable fetch is open", async () => {
  const item = (id, to = "h") => ({ msg_id: id, to_address: to, msg: "-Eframe" });
  const read = (await J.lookFetch(io(answer(200, { data: { success: [item("a"), item("b")] } })), "t", "h")).read;
  assert.equal(read.state, "read");
  assert.equal(read.foreign, 0);
  assert.equal(J.ownerRead(read).ok, true);
  for (const f of [never, reset, answer(500, "x"), answer(200, { data: {} }), answer(200, { data: { success: [item("a"), item("a")] } })]) {
    const r = (await J.lookFetch(io(f), "t", "h")).read;
    assert.equal(r.state, J.OPEN);
    assert.equal(J.idsPresent(["a"], r).seen, J.OPEN);
    assert.equal(J.idsGone(["a"], r).seen, J.OPEN);
  }
  assert.equal((await J.lookFetch(io(answer(200, { data: { success: [item("a"), item("b")] } })), "t", "h", 2)).read.state, J.OPEN);
  const mixed = (await J.lookFetch(io(answer(200, { data: { success: [item("a"), item("x", "other")] } })), "t", "h")).read;
  assert.equal(mixed.foreign, 1);
  assert.equal(J.ownerRead(mixed).ok, false);
  assert.equal(J.idsPresent(["a"], mixed).seen, J.OPEN, "a foreign item never confirms the owner's reference");
});

test("id sets: present means all there, gone means not one there, same means equal sets, received means each once and nothing else", () => {
  const r = { state: "read", items: [{ id: "a" }, { id: "b" }], foreign: 0 };
  assert.equal(J.idsPresent(["a", "b"], r).seen, J.YES);
  assert.equal(J.idsPresent(["a", "c"], r).seen, J.NO);
  assert.equal(J.idsPresent([], r).seen, J.OPEN);
  assert.equal(J.idsGone(["c"], r).seen, J.YES);
  assert.equal(J.idsGone(["a", "c"], r).seen, J.NO, "one left is not gone");
  assert.equal(J.idsGone([], r).seen, J.OPEN);
  assert.equal(J.sameIds(["b", "a"], ["a", "b"]).seen, J.YES);
  assert.equal(J.sameIds(["a"], ["a", "b"]).seen, J.NO);
  assert.equal(J.sameIds(["a", "b", "c"], ["a", "b"]).seen, J.NO);
  assert.equal(J.sameIds(["a", "a", "b"], ["a", "b"]).seen, J.OPEN, "a duplicate is never counted away");
  assert.equal(J.sameIds(["a", "c"], ["a", "b"]).seen, J.NO, "equal counts are not equal sets");
  assert.equal(J.sameIds(null, ["a"]).seen, J.OPEN);
  assert.equal(J.receivedIds(["a", "b"], ["a", "b"], 60).seen, J.YES);
  assert.equal(J.receivedIds(["a"], ["a", "b"], 60).seen, J.OPEN, "a silence is never no");
  assert.equal(J.receivedIds(["a", "b", "c"], ["a", "b"], 60).seen, J.NO);
  assert.equal(J.receivedIds(["a", "a", "b"], ["a", "b"], 60).seen, J.OPEN);
});

test("at least once: every confirmed id at least once and nothing else passes; duplicates are counted, not judged", () => {
  const ok = J.receivedAtLeastOnce(["a", "b", "a", "b", "b"], ["a", "b"], 60);
  assert.equal(ok.seen, J.YES);
  assert.deepEqual(ok.times, { a: 2, b: 3 });
  assert.match(ok.why, /websocket_streaming\.rs/);
  assert.equal(J.receivedAtLeastOnce(["a", "b"], ["a", "b"], 60).seen, J.YES);
  assert.equal(J.receivedAtLeastOnce(["a", "a"], ["a", "b"], 60).seen, J.NO, "a confirmed id missing fails");
  assert.equal(J.receivedAtLeastOnce(["a", "b", "x"], ["a", "b"], 60).seen, J.NO, "a foreign id fails");
  assert.equal(J.receivedAtLeastOnce([], ["a", "b"], 60).seen, J.OPEN, "nothing at all is open");
  assert.equal(J.receivedAtLeastOnce(undefined, ["a"], 60).seen, J.OPEN);
  assert.equal(J.receivedAtLeastOnce(["a"], [], 60).seen, J.OPEN);
  const e = evidence(); e.e5.aReceived = [...I, ...I];
  const v = verdictOf(allSteps(e), "5.1");
  assert.equal(v.verdict, "pass");
  assert.match(v.why, /3 handed more than once \(2, 2, 2×\)/);
});

test("seeding: yes only for exactly the requested deposits, each confirmed under its own id", () => {
  const ok = (id) => ({ id, obs: { seen: J.YES } });
  assert.equal(J.seeding(2, [ok("a"), ok("b")]).seen, J.YES);
  assert.deepEqual([...J.seeding(2, [ok("a"), ok("b")]).ids], ["a", "b"]);
  for (const [n, o] of [[2, [ok("a")]], [2, [ok("a"), { id: "b", obs: J.open("timeout") }]], [2, [ok("a"), ok("a")]], [0, []], [2, [ok("a"), { id: "b" }]]]) {
    const s = J.seeding(n, o);
    assert.equal(s.seen, J.OPEN);
    assert.equal(s.ids.size, 0, "no id of a seeding that was not shown");
  }
  assert.match(J.seeding(2, [ok("a")]).why, /1 of 2 deposits made/);
  assert.equal(J.seeding(2, [ok("a"), { id: "b", obs: { seen: J.NO, code: "e.x" } }]).seen, J.NO);
});

test("refusals, sockets, preconditions: another code, a socket that did not stand, a precondition not shown are open", () => {
  assert.equal(J.refusedWith({ seen: J.NO, code: J.CODE.mismatch }, J.CODE.mismatch).seen, J.NO);
  assert.equal(J.refusedWith({ seen: J.NO, code: "e.other" }, J.CODE.mismatch).seen, J.OPEN);
  assert.equal(J.refusedWith({ seen: J.YES }, J.CODE.mismatch).seen, J.YES);
  assert.equal(J.refusedWith(undefined, J.CODE.mismatch).seen, J.OPEN);
  const s = { opened: true, selected: "didcomm-mux", ready: true, closed: false };
  assert.equal(J.socketStands(s, "didcomm-mux").seen, J.YES);
  assert.equal(J.socketStands({ ...s, opened: false, error: "no handshake within 60 ms" }, "didcomm-mux").seen, J.OPEN);
  assert.equal(J.socketStands({ ...s, selected: "didcomm" }, "didcomm-mux").seen, J.OPEN);
  assert.equal(J.socketStands({ ...s, ready: false }, "didcomm-mux").seen, J.OPEN);
  assert.equal(J.socketStands({ ...s, ready: false, selected: "tsp-mux" }, "tsp-mux", { needReady: false }).seen, J.YES);
  const v = J.judgeWith("x", J.NO, { seen: J.NO }, [J.pre("p", J.open("socket closed"))]);
  assert.equal(v.verdict, J.OPEN);
  assert.match(v.why, /precondition not shown: p \(open: socket closed\)/);
  assert.equal(v.observed, J.NO, "what was seen is kept beside the open verdict");
  assert.equal(J.judgeWith("x", J.NO, { seen: J.NO }, [J.pre("p", { seen: J.YES })]).verdict, "pass");
  assert.equal(J.samples([{ obs: { seen: J.YES, count: 2 } }, { obs: J.open("t") }], 2).seen, J.OPEN);
  assert.equal(J.samples([{ obs: { seen: J.YES, count: 2 } }, { obs: { seen: J.YES, count: 3 } }], 2).seen, J.NO);
  assert.equal(J.samples([], 2).seen, J.OPEN);
  assert.deepEqual(J.figures([{ ms: 1, obs: { seen: J.YES } }, { ms: 100, obs: J.open("t") }]), { n: 2, answered: 1, unanswered: 1, ms: 1, out: null, in: null });
});

test("grant and revoke answers: stored is yes, refused with a code is no, anything missing is open", () => {
  const doc = { type: "https://trusttasks.org/spec/messaging/mux/grant/0.1#response", payload: { results: [{ status: "stored", grantId: "g1", attachedNow: true }, { status: "refused", grantId: "g2", code: "messaging/mux/grant:didQuota" }, { status: "refused", grantId: "g3" }] } };
  assert.equal(J.readGrant(doc, "g1").seen, J.YES);
  assert.deepEqual([J.readGrant(doc, "g2").seen, J.readGrant(doc, "g2").code], [J.NO, "messaging/mux/grant:didQuota"]);
  assert.equal(J.readGrant(doc, "g3").seen, J.OPEN);
  assert.equal(J.readGrant(doc, "g4").seen, J.OPEN);
  assert.equal(J.readGrant(null, "g1").seen, J.OPEN);
  assert.equal(J.readGrant({ type: "https://trusttasks.org/spec/trust-task-error/0.6", payload: { code: "permissionDenied" } }, "g1").seen, J.NO);
  assert.equal(J.readRevoke({ payload: { revoked: [{ grantId: "g1" }] } }, "g1").seen, J.YES);
  assert.equal(J.readRevoke({ payload: { revoked: [] } }, "g1").seen, J.OPEN);
  assert.equal(J.readRevoke(null, "g1").seen, J.OPEN);
});

test("opening a frame: no only where the account's key opened the same bytes and the pickup key failed", () => {
  assert.equal(J.readOpened({ ok: false, why: "invalid tag" }, { ok: true }).seen, J.NO);
  assert.equal(J.readOpened({ ok: true }, { ok: true }).seen, J.YES);
  assert.equal(J.readOpened({ ok: false, why: "invalid tag" }, { ok: false, why: "truncated" }).seen, J.OPEN);
  assert.equal(J.readOpened(undefined, { ok: true }).seen, J.OPEN);
});

test("shared values: identifiers two records share, apart from the ignored ones; null where a record is missing", () => {
  const a = { r: { grants: [{ did: "did:a", principal: "did:a'", proof: { created: "2026-12-23T11:25:11Z", type: "DataIntegrityProof" }, audience: "did:med" }] } };
  const b = { r: { grants: [{ did: "did:b", principal: "did:b'", proof: { created: "2026-12-23T11:25:11Z", type: "DataIntegrityProof" }, audience: "did:med" }] } };
  assert.deepEqual(J.sharedValues(a, b, ["did:med", "DataIntegrityProof"]), ["2026-12-23T11:25:11Z"]);
  assert.deepEqual(J.sharedValues(a, { ...b, x: "did:a'" }, ["did:med", "DataIntegrityProof"]).sort(), ["2026-12-23T11:25:11Z", "did:a'"]);
  assert.equal(J.sharedValues(a, null), null);
});

test("judge: agreement passes, the opposite fails, open stays open and keeps its reason", () => {
  assert.equal(J.judge("x", J.NO, { seen: J.NO }).verdict, "pass");
  assert.equal(J.judge("x", J.NO, { seen: J.YES }).verdict, "fail");
  const o = J.judge("x", J.NO, J.open("no complete answer to POST /inbound within 60 ms"));
  assert.equal(o.verdict, J.OPEN);
  assert.equal(o.why, "no complete answer to POST /inbound within 60 ms");
  assert.equal(J.judge("x", J.NO, undefined).verdict, J.OPEN);
  assert.equal(J.judgeCount("c", 3, { seen: J.YES, count: 3 }).verdict, "pass");
  assert.equal(J.judgeCount("c", 3, { seen: J.YES, count: 2 }).verdict, "fail");
  assert.equal(J.judgeCount("c", 3, { seen: J.NO, code: "e.p.x" }).verdict, J.OPEN);
  assert.match(J.judgeCount("c", 3, { seen: J.NO, code: "e.p.x" }).why, /refused: e.p.x/);
  assert.equal(J.exitOf([]), 3);
  assert.equal(J.exitOf([{ verdict: "pass" }, { verdict: J.OPEN }]), 3);
  assert.equal(J.exitOf([{ verdict: "pass" }, { verdict: J.OPEN }, { verdict: "fail" }]), 1);
  assert.equal(J.exitOf([{ verdict: "pass" }]), 0);
});

// ── the steps: complete evidence passes; each site with its evidence taken away (absence) is open, and each
// site with its observation falsified (mutation) fails. The table is the list of verdict sites in the PR. ──

const Y = (x = {}) => ({ seen: J.YES, ...x }), N = (code) => ({ seen: J.NO, code });
const sock = (selected, ready = true) => ({ opened: true, selected, ready, error: null, closed: false });
const fetchOf = (ids, other = 0, to = "hA") => ({ state: "read", items: [...ids.map((id) => ({ id, to, tsp: true })), ...Array.from({ length: other }, (_, i) => ({ id: `n${i}`, to, tsp: false }))], foreign: 0 });
const deposits = (ids) => J.seeding(ids.length, ids.map((id) => ({ id, obs: Y() })));
const I = ["i1", "i2", "i3"], M = J.CODE.mismatch;
function evidence() {
  return {
    e1: { A: "did:A", B: "did:B", scopeA: ["pickup"], apSocket: sock("didcomm-mux"), bpSocket: sock("didcomm-mux"), grantA: Y(), grantB: Y(), attachedA: { did: "did:A", scope: ["pickup"] }, attachedB: { did: "did:B", scope: ["pickup"] } },
    e2: { requested: 3, seed: deposits(I), empty: { obs: Y({ count: 0 }), before: fetchOf([]), after: fetchOf([]) }, full: { obs: Y({ count: 3 }), before: fetchOf(I), after: fetchOf(I) }, noSocket: N(M), apAfter: sock("didcomm-mux") },
    e3: { apAfter: sock("didcomm-mux"), bpAfter: sock("didcomm-mux"), bpControl: Y({ count: 1 }), delivery: Y({ ids: [...I] }), apFetch: { state: "read", items: [{ id: "r", to: "hAp", tsp: false }], foreign: 1 }, aHash: "hA", deleteTarget: "i1", del: N(J.CODE.notFound), receivedAnswer: Y(), receivedNamed: ["i2", "i3"], sendDirect: N(M), sendRouted: N(M), sentIds: ["s1", "s2"], saFetch: fetchOf([], 0, "hSA"), bSeed: deposits(["b1"]), statusB: N(M), deliveryB: N(M), bpStatusA: N(M), bpDeliveryA: N(M), after: fetchOf(I) },
    e4: { frameId: "i1", idMatchesText: true, prime: { ok: false, why: "invalid tag" }, owner: { ok: true } },
    e5: { apAfter: sock("didcomm-mux"), atStart: fetchOf(I), aSocket: sock("didcomm", false), aReceived: [...I], windowMs: 60, s52: { obs: Y({ count: 4 }), before: fetchOf(I, 1), after: fetchOf(I, 1) }, ackNamed: [...I], afterAck: fetchOf([], 1), s54: { obs: Y({ count: 1 }), before: fetchOf([], 1), after: fetchOf([], 1) }, drainRequested: 2, drainSeed: deposits(["d1", "d2"]), tspSocket: sock("tsp-mux", false), drainReceived: ["d1", "d2"], drainUnreadable: 0, afterDrain: fetchOf(["d1", "d2"], 1) },
    e6: { life30: Y(), life30plus: N(J.CODE.lifetime), quota: [...Array.from({ length: 16 }, () => Y()), N(J.CODE.quota)],
      expiry: { grant: Y(), oldSocket: sock("didcomm-mux"), seed: deposits(["e1"]), before: Y({ count: 1 }), beforeInTime: true, newSocket: sock("didcomm-mux"), after: N(M), passed: true },
      revoke: { A: "did:A", scopeA: ["pickup"], socket: sock("didcomm-mux"), attached: { did: "did:A", scope: ["pickup"] }, before: Y({ count: 1 }), revoke: Y(), after: N(M), afterDelivery: N(M), socketAfter: sock("didcomm-mux"), again: N(J.CODE.replayed) } },
    e7: { recA: { r: { grants: [{ did: "did:A", principal: "did:A'", at: "2026-12-23T11:00:00Z", aud: "did:med" }] } }, recB: { r: { grants: [{ did: "did:B", principal: "did:B'", at: "2026-12-23T11:00:00Z", aud: "did:med" }] } }, ignore: ["did:med"] },
    e8: { C: "did:C", grant: Y(), requested: 2, seed: deposits(["c1", "c2"]), warm: [{ obs: Y({ count: 2 }) }], warmSocket: sock("didcomm-mux"), warmAttached: { did: "did:C", scope: ["pickup"] }, ownC: [{ obs: Y({ count: 2 }) }], whole: [{ obs: Y({ count: 2 }) }] },
  };
}
const allSteps = (e) => [...J.step1(e.e1), ...J.step2(e.e2, e.e1), ...J.step3(e.e3, e.e1, e.e2), ...J.step4(e.e4, e.e2), ...J.step5(e.e5, e.e1, e.e2), ...J.step6(e.e6), ...J.step7(e.e7), ...J.step8(e.e8)];
const verdictOf = (list, id) => { const v = list.find((x) => x.name.startsWith(`${id} `)); assert.ok(v, `no statement ${id}`); return v; };

test("steps: complete evidence passes every statement, and the run's exit is 0", () => {
  const list = allSteps(evidence());
  assert.equal(list.length, 49);
  for (const v of list) assert.equal(v.verdict, "pass", `${v.name}: ${v.why ?? ""}`);
  assert.equal(J.exitOf(list), 0);
});

// every statement that rests on A''s mux socket standing and carrying A
const CARRIED_A = ["1.2", "2.1", "2.2", "2.4", "3.1", "3.2", "3.4", "3.5", "3.6", "3.8", "3.9", "5.1", "5.2", "5.4"];
// [site, what is taken away, statements that must turn open]
const ABSENCE = [
  ["1.1", (e) => { e.e1.grantA = J.open("no answer document"); }, ["1.1", "1.2"]],
  ["1.2", (e) => { e.e1.attachedA = null; }, CARRIED_A],
  ["1.2", (e) => { e.e1.apSocket = { ...e.e1.apSocket, opened: false, error: "no handshake within 60 ms" }; }, CARRIED_A],
  ["1.3", (e) => { e.e1.grantB = undefined; }, ["1.3", "1.4"]],
  ["1.4", (e) => { e.e1.bpSocket = { ...e.e1.bpSocket, ready: false }; }, ["1.4", "3.0", "3.10", "3.11"]],
  ["2.0", (e) => { e.e2.seed = J.seeding(3, I.map((id, k) => ({ id, obs: k === 2 ? J.open("timeout") : Y() }))); }, ["2.0", "2.2", "2.3", "2.4", "3.1", "3.2", "3.3", "3.4", "3.11", "3.12", "4.1", "5.1", "5.2", "5.3", "5.4"]],
  ["2.1", (e) => { e.e2.empty.before = { state: J.OPEN, why: "no complete answer" }; }, ["2.1"]],
  ["2.2", (e) => { e.e2.full.before = fetchOf(["i1", "i2", "x"]); }, ["2.2"]],
  ["2.2", (e) => { e.e2.apAfter.closed = true; }, ["2.1", "2.2", "2.4"]],
  ["2.3", (e) => { e.e2.full.after = { ...fetchOf(I), foreign: 1 }; }, ["2.2", "2.3"]],
  ["2.4", (e) => { e.e2.full.obs = J.open("timeout"); }, ["2.2", "2.4", "2.5"]],
  ["2.5", (e) => { e.e2.noSocket = J.open("timeout"); }, ["2.5"]],
  ["2.5", (e) => { e.e2.noSocket = N("e.p.other"); }, ["2.5"]],
  ["3.0", (e) => { e.e3.bpControl = J.open("timeout"); }, ["3.0", "3.10", "3.11"]],
  ["3.1", (e) => { e.e3.delivery = J.open("an answer not threaded to the request"); }, ["3.1", "3.2", "3.8", "3.9"]],
  ["3.2", (e) => { e.e3.delivery = Y({ ids: ["i1", "i1", "i2", "i3"] }); }, ["3.2"]],
  ["3.3", (e) => { e.e3.apFetch = { state: J.OPEN, why: "timeout" }; }, ["3.3"]],
  ["3.4", (e) => { e.e3.del = J.open("named as failed without a readable reason"); }, ["3.4", "3.12"]],
  ["3.4", (e) => { e.e3.del = N("e.other"); }, ["3.4"]],
  ["3.4", (e) => { e.e3.deleteTarget = "x"; }, ["3.4", "3.12"]],
  ["3.5", (e) => { e.e3.sendDirect = J.open("timeout"); }, ["3.5", "3.7"]],
  ["3.6", (e) => { e.e3.sendRouted = N("e.other"); }, ["3.6"]],
  ["3.7", (e) => { e.e3.saFetch = { ...fetchOf([]), foreign: 1 }; }, ["3.7"]],
  ["3.8", (e) => { e.e3.statusB = J.open("timeout"); }, ["3.8"]],
  ["3.9", (e) => { e.e3.bSeed = J.seeding(1, []); }, ["3.9"]],
  ["3.10", (e) => { e.e3.bpAfter.closed = true; }, ["3.0", "3.10", "3.11"]],
  ["3.11", (e) => { e.e3.bpDeliveryA = J.open("timeout"); }, ["3.11"]],
  ["3.12", (e) => { e.e3.after = { state: J.OPEN, why: "a full page" }; }, ["3.12"]],
  ["3.12", (e) => { e.e3.receivedAnswer = J.open("timeout"); }, ["3.12"]],
  ["3.12", (e) => { e.e3.receivedNamed = ["i2"]; }, ["3.12"]],
  ["4.1", (e) => { e.e4.owner = { ok: false, why: "truncated" }; }, ["4.1"]],
  ["4.1", (e) => { e.e4.frameId = "x"; }, ["4.1"]],
  ["4.1", (e) => { e.e4.idMatchesText = false; }, ["4.1"]],
  ["5.1", (e) => { e.e5.aReceived = []; }, ["5.1"]],
  ["5.1", (e) => { e.e5.aSocket = { ...e.e5.aSocket, selected: null }; }, ["5.1"]],
  ["5.1", (e) => { e.e5.atStart = fetchOf(["i1", "i2"]); }, ["5.1", "5.3"]],
  ["5.2", (e) => { e.e5.s52.after = fetchOf(I, 2); }, ["5.2"]],
  ["5.2", (e) => { e.e5.apAfter.closed = true; }, ["5.1", "5.2", "5.4"]],
  ["5.3", (e) => { e.e5.afterAck = { state: J.OPEN, why: "timeout" }; }, ["5.3"]],
  ["5.3", (e) => { e.e5.ackNamed = ["i1"]; }, ["5.3"]],
  ["5.4", (e) => { e.e5.s54.obs = J.open("timeout"); }, ["5.4"]],
  ["5.5", (e) => { e.e5.drainSeed = J.seeding(2, [{ id: "d1", obs: Y() }]); }, ["5.5", "5.6", "5.7"]],
  ["5.6", (e) => { e.e5.drainReceived = ["d1"]; }, ["5.6", "5.7"]],
  ["5.6", (e) => { e.e5.drainUnreadable = 1; }, ["5.6"]],
  ["5.6", (e) => { e.e5.tspSocket = { ...e.e5.tspSocket, opened: false }; }, ["5.6", "5.7"]],
  ["5.7", (e) => { e.e5.afterDrain = { state: J.OPEN, why: "timeout" }; }, ["5.7"]],
  ["6.1", (e) => { e.e6.life30 = J.open("no result for the grant"); }, ["6.1"]],
  ["6.2", (e) => { e.e6.life30plus = N("e.other"); }, ["6.2"]],
  ["6.3", (e) => { e.e6.quota = e.e6.quota.slice(0, 16); }, ["6.3", "6.4"]],
  ["6.3", (e) => { e.e6.quota[3] = J.open("no result for the grant"); }, ["6.3", "6.4"]],
  ["6.4", (e) => { e.e6.quota[16] = N("e.other"); }, ["6.4"]],
  ["6.5", (e) => { e.e6.expiry.grant = J.open("no answer document"); }, ["6.5", "6.6", "6.7"]],
  ["6.6", (e) => { e.e6.expiry.beforeInTime = false; }, ["6.6", "6.7"]],
  ["6.6", (e) => { e.e6.expiry.seed = J.seeding(1, []); }, ["6.6", "6.7"]],
  ["6.7", (e) => { e.e6.expiry.newSocket = { ...e.e6.expiry.newSocket, ready: false }; }, ["6.7"]],
  ["6.7", (e) => { e.e6.expiry.passed = false; }, ["6.7"]],
  ["6.8", (e) => { e.e6.revoke.attached = null; }, ["6.8", "6.10", "6.11"]],
  ["6.9", (e) => { e.e6.revoke.revoke = J.open("`revoked` does not name the grant"); }, ["6.9", "6.10", "6.11", "6.12"]],
  ["6.10", (e) => { e.e6.revoke.socketAfter.closed = true; }, ["6.10", "6.11"]],
  ["6.11", (e) => { e.e6.revoke.afterDelivery = J.open("timeout"); }, ["6.11"]],
  ["6.12", (e) => { e.e6.revoke.again = N("e.other"); }, ["6.12"]],
  ["7.1", (e) => { e.e7.recA = null; }, ["7.1"]],
  ["7.1", (e) => { e.e7.recB = { r: { grants: [] } }; }, ["7.1"]],
  ["8.0", (e) => { e.e8.grant = J.open("no answer document"); }, ["8.0", "8.2", "8.4"]],
  ["8.1", (e) => { e.e8.seed = J.seeding(2, [{ id: "c1", obs: Y() }]); }, ["8.1", "8.2", "8.3", "8.4"]],
  ["8.2", (e) => { e.e8.warm.push({ obs: J.open("timeout") }); }, ["8.2"]],
  ["8.2", (e) => { e.e8.warmAttached = null; }, ["8.2"]],
  ["8.3", (e) => { e.e8.ownC = []; }, ["8.3"]],
  ["8.4", (e) => { e.e8.whole.push({ obs: J.open("no `attached` naming C within the wait") }); }, ["8.4"]],
];

test("steps, absence: evidence taken away or a precondition not shown turns exactly the dependent statements open, never pass or fail", () => {
  for (const [site, take, opened] of ABSENCE) {
    const e = evidence(); take(e);
    const list = allSteps(e);
    for (const v of list) {
      if (opened.some((id) => v.name.startsWith(`${id} `))) assert.equal(v.verdict, J.OPEN, `${site}: ${v.name} should be open`);
      else assert.equal(v.verdict, "pass", `${site}: ${v.name} should still pass (${v.why ?? ""})`);
    }
    assert.equal(J.exitOf(list), 3, `${site}: the run's exit shows the open statement`);
  }
});

// [site, the observation falsified, the statement that must fail]
const MUTATION = [
  ["1.2", (e) => { e.e1.attachedA.scope = ["pickup", "delete"]; }, "1.2"],
  ["2.2", (e) => { e.e2.full.obs = Y({ count: 2 }); }, "2.2"],
  ["2.3", (e) => { e.e2.full.after = fetchOf([...I, "x"]); e.e2.full.before = fetchOf([...I, "x"]); e.e2.full.obs = Y({ count: 4 }); }, "2.3"],
  ["2.5", (e) => { e.e2.noSocket = Y({ count: 3 }); }, "2.5"],
  ["3.2", (e) => { e.e3.delivery = Y({ ids: ["i1", "i2", "x"] }); }, "3.2"],
  ["3.3", (e) => { e.e3.apFetch.items.push({ id: "i1", to: "hA", tsp: true }); }, "3.3"],
  ["3.4", (e) => { e.e3.del = Y(); }, "3.4"],
  ["3.7", (e) => { e.e3.saFetch = fetchOf(["s1"], 0, "hSA"); }, "3.7"],
  ["3.8", (e) => { e.e3.statusB = Y({ count: 1 }); }, "3.8"],
  ["3.12", (e) => { e.e3.after = fetchOf(["i2", "i3"]); }, "3.12"],
  ["4.1", (e) => { e.e4.prime = { ok: true }; }, "4.1"],
  ["5.1", (e) => { e.e5.aReceived = [...I, "x"]; }, "5.1"],
  ["5.1", (e) => { e.e5.aReceived = ["i1", "i2", "i1", "i2"]; }, "5.1"],
  ["5.3", (e) => { e.e5.afterAck = fetchOf(["i3"], 1); }, "5.3"],
  ["5.6", (e) => { e.e5.drainReceived = ["d1", "d2", "x"]; }, "5.6"],
  ["5.7", (e) => { e.e5.afterDrain = fetchOf(["d1"], 1); }, "5.7"],
  ["6.3", (e) => { e.e6.quota[15] = N(J.CODE.quota); }, "6.3"],
  ["6.7", (e) => { e.e6.expiry.after = Y({ count: 1 }); }, "6.7"],
  ["6.10", (e) => { e.e6.revoke.after = Y({ count: 1 }); }, "6.10"],
  ["7.1", (e) => { e.e7.recB.r.grants[0].principal = "did:A'"; }, "7.1"],
  ["8.2", (e) => { e.e8.warm.push({ obs: Y({ count: 3 }) }); }, "8.2"],
];

test("steps, mutation: a falsified observation fails its statement", () => {
  for (const [site, falsify, id] of MUTATION) {
    const e = evidence(); falsify(e);
    const list = allSteps(e);
    assert.equal(verdictOf(list, id).verdict, "fail", `${site}: ${verdictOf(list, id).why ?? ""}`);
    assert.equal(J.exitOf(list), 1);
  }
});

// Every statement that rests on a socket's state rests on its record taken after the answer. For each such
// record: closed=false passes, closed=true and closed=undefined are open (never pass, never fail), and only
// the statements resting on that record change.
const AT_ANSWER = [
  ["A' after step 2's answers", (e) => e.e2.apAfter, ["2.1", "2.2", "2.4"]],
  ["A' after step 3's answers", (e) => e.e3.apAfter, ["3.1", "3.2", "3.4", "3.5", "3.6", "3.8", "3.9"]],
  ["B' after step 3's answers", (e) => e.e3.bpAfter, ["3.0", "3.10", "3.11"]],
  ["A's own socket after the receipt window", (e) => e.e5.aSocket, ["5.1"]],
  ["A' after step 5's answers", (e) => e.e5.apAfter, ["5.1", "5.2", "5.4"]],
  ["A''s tsp-mux socket after the drain", (e) => e.e5.tspSocket, ["5.6", "5.7"]],
  ["the old socket after 6.6's answer", (e) => e.e6.expiry.oldSocket, ["6.6", "6.7"]],
  ["the new socket after 6.7's answer", (e) => e.e6.expiry.newSocket, ["6.7"]],
  ["A''s socket after 6.8's answer", (e) => e.e6.revoke.socket, ["6.8", "6.10", "6.11"]],
  ["A''s socket after 6.11's answer", (e) => e.e6.revoke.socketAfter, ["6.10", "6.11"]],
  ["C''s warm socket after the samples", (e) => e.e8.warmSocket, ["8.2"]],
];

test("socket state at the answer: only closed=false after the answer passes; closed or unknown is open", () => {
  for (const [what, pick, resting] of AT_ANSWER) {
    for (const closed of [true, undefined, false]) {
      const e = evidence(); pick(e).closed = closed;
      const list = allSteps(e);
      for (const v of list) {
        const rests = resting.some((id) => v.name.startsWith(`${id} `));
        const want = rests && closed !== false ? J.OPEN : "pass";
        assert.equal(v.verdict, want, `${what}, closed=${closed}: ${v.name} (${v.why ?? ""})`);
      }
    }
  }
  const e = evidence(); e.e6.expiry.newSocket.closed = true;
  const v = verdictOf(allSteps(e), "6.7");
  assert.equal(v.verdict, J.OPEN);
  assert.match(v.why, /closed when its record was taken, after the answer/);
  assert.equal(J.socketStands({ opened: true, selected: "didcomm-mux", ready: true }, "didcomm-mux").seen, J.OPEN, "a record without closed is unknown");
});

test("pushes on connect: a reported count is a push (0 included); a round broken off or without a value is not", () => {
  assert.equal(J.pushesOnConnect([{ obs: J.open("the round broke off"), pushedCount: undefined }, { pushedCount: null }, { pushedCount: 0 }]), 1);
  assert.equal(J.pushesOnConnect([{}, { pushedCount: 2 }, { pushedCount: 0 }, { pushedCount: "1" }, { pushedCount: -1 }]), 2);
  assert.equal(J.pushesOnConnect(undefined), 0);
});
