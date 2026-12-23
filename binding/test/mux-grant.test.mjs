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

test("status: silence, a timeout and a broken connection are open, never no", async () => {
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

test("delete: named as deleted is yes, named as failed is no, named nowhere or no readable answer is open", async () => {
  const body = { httpCode: 200, data: { success: ["x"], errors: [["y", "Mediator Error: code(Problem Report: code: w.m.database.message.delete.not_found, comment: …): 404"]] } };
  const r = await J.lookDelete(io(answer(200, body)), "t", ["x", "y", "z"]);
  assert.deepEqual(r.per.map((p) => p.seen), [J.YES, J.NO, J.OPEN]);
  assert.equal(r.per[1].code, "w.m.database.message.delete.not_found");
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

test("fetch and presence: only a complete reading decides; a full page, a failed or unreadable fetch is open", async () => {
  const item = (id, to = "h") => ({ msg_id: id, to_address: to, msg: "-Eframe" });
  const read = (await J.lookFetch(io(answer(200, { data: { success: [item("a"), item("b")] } })), "t", "h")).read;
  assert.equal(read.state, "read");
  assert.equal(J.presence(new Set(["a", "b"]), read).verdict, "pass");
  assert.equal(J.presence(new Set(["a", "c"]), read).verdict, "fail");
  for (const f of [never, reset, answer(500, "x"), answer(200, { data: {} })]) {
    const r = (await J.lookFetch(io(f), "t", "h")).read;
    assert.equal(r.state, J.OPEN);
    assert.equal(J.presence(new Set(["a"]), r).verdict, J.OPEN);
  }
  const full = (await J.lookFetch(io(answer(200, { data: { success: [item("a"), item("b")] } })), "t", "h", 2)).read;
  assert.equal(full.state, J.OPEN);
  assert.equal(read.foreign, 0);
  assert.equal((await J.lookFetch(io(answer(200, { data: { success: [item("a", "other")] } })), "t", "h")).read.foreign, 1);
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
