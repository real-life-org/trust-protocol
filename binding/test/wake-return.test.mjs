// Part C1 of the gateway bench, offline: the answer a test responder writes the way the gateway's
// messaging service does (a forward to the mediator whose next hop is the mediator itself, the
// answer in a base64 attachment, both layers authcrypted to the mediator), and the readings the
// probe takes of the mediator (its relay settings, an account's wake record). Fixed keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unpack, jwk } from "@openvtc/vti-didcomm-js";
import { Party, newPeer2, docKey, relaySettings, wakeRecordOf, delta, waitFor, storeEvidence, counterRise, T } from "../wake-kit.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const ORIGIN = "127.0.0.1:7039";
const MED = newPeer2([{ kind: "didcomm-service", address: `http://${ORIGIN}/mediator/v1` }], { edSecret: seed(40), xSecret: seed(41) });
const T_ID = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(42), xSecret: seed(43) });
class FakeSocket {
  constructor() { this.readyState = 1; this.written = []; setTimeout(() => this.onopen?.(), 0); }
  set onmessage(f) { this._m = f; } get onmessage() { return this._m; }
  send(d) { this.written.push(d); }
  close() { this.readyState = 3; }
}
const medKey = { kid: MED.xKid, privateJwk: jwk.privateJwk("X25519", MED.xSecret, MED.xPub) };
const from = { publicJwk: jwk.publicJwk("X25519", T_ID.xPub) };

test("forwardTask: a forward to the mediator, next hop the mediator, the answer envelope in a base64 attachment, as the gateway's service writes it", async () => {
  const p = new Party("T", T_ID, MED.did, { origin: ORIGIN, WebSocket: FakeSocket });
  p.auth = { mediator: { did: MED.did, kid: MED.xKid, x25519Pub: MED.xPub, wsEndpoint: `ws://${ORIGIN}/mediator/v1/ws` }, accessToken: "t" };
  await p.connect();
  const doc = { id: "urn:uuid:ans", type: `${T.pushWake}#response`, threadId: "urn:uuid:ring", issuer: T_ID.did, recipient: MED.did, payload: { status: "tokenUnregistered" } };
  const sending = p.forwardTask(doc);
  doc.payload.status = "delivered"; // changed while packing: what is written and recorded stays
  await sending;
  const outer = await unpack(p.session.ws.written.at(-1), medKey, from);
  assert.equal(outer.message.type, "https://didcomm.org/routing/2.0/forward");
  assert.deepEqual(outer.message.body, { next: MED.did });
  assert.deepEqual(outer.message.to, [MED.did]);
  const innerJwe = Buffer.from(outer.message.attachments[0].data.base64, "base64url").toString("utf8");
  const inner = await unpack(innerJwe, medKey, from);
  assert.equal(inner.message.type, "https://trusttasks.org/binding/didcomm/0.1/envelope");
  assert.equal(inner.message.from, T_ID.did);
  assert.deepEqual(inner.message.to, [MED.did]);
  assert.equal(inner.message.body.payload.status, "tokenUnregistered");
  const sent = p.log.filter((e) => e.kind === "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].via, "forward");
  assert.equal(sent[0].docKey, docKey(inner.message.body));
  assert.equal(p.log.filter((e) => e.kind === "out" && e.qid === sent[0].frame).length, 1);
});

test("relaySettings: the relay mode and trusted peers the mediator was started with, from its environment; defaults when unset", () => {
  assert.deepEqual(relaySettings(["A=1", "PROCESSOR_FORWARDING_RELAY_MODE=rewrap", "PROCESSOR_FORWARDING_RELAY_TRUSTED_MEDIATORS=did:peer:2.x, did:key:y"]), { mode: "rewrap", trusted: ["did:peer:2.x", "did:key:y"] });
  assert.deepEqual(relaySettings(["A=1"]), { mode: "blind (default)", trusted: [] });
  assert.deepEqual(relaySettings(null), { mode: "unknown", trusted: [] });
});

test("wakeRecordOf: present with its record, absent, or a failed reading, never one for another", () => {
  assert.deepEqual(wakeRecordOf(1, '{"gateway":"did:g","handle":"h","notAllowed":true}'), { state: "present", record: { gateway: "did:g", handle: "h", notAllowed: true } });
  assert.deepEqual(wakeRecordOf(0, ""), { state: "absent" });
  assert.equal(wakeRecordOf({ failed: "x" }, "").state, "failed");
  assert.equal(wakeRecordOf(1, "(error) WRONGTYPE").state, "failed");
});

test("delta: a reading that failed makes the difference not measured, never zeros or totals", () => {
  assert.deepEqual(delta({ "ring:sent": 1 }, { "ring:sent": 3, "ring:answered": 1 }), { "ring:sent": 2, "ring:answered": 1 });
  assert.equal(delta({ unavailable: "429" }, { "ring:sent": 3 }).notMeasured, "before: 429");
  assert.equal(delta({ "ring:sent": 1 }, { unavailable: "429" }).notMeasured, "after: 429");
});

test("waitFor: an event seen, or a timeout said as such", async () => {
  assert.deepEqual(await waitFor(async () => 7, 50, "seven"), { seen: true, value: 7 });
  const late = await waitFor(async () => null, 30, "the gateway's answer");
  assert.equal(late.seen, false);
  assert.match(late.note, /timed out after 30 ms waiting for the gateway's answer/);
});

test("storeEvidence: a stored message is the reading; not yet stored when the wait ended is no reading (open), a failed reading stays one", () => {
  const present = { key: "MSG:a:b", state: "present" }, absent = { key: "MSG:a:b", state: "absent" }, failed = { key: "MSG:a:b", state: "failed", why: "x" };
  assert.deepEqual(storeEvidence(present), [present]);
  assert.deepEqual(storeEvidence(absent), []);
  assert.deepEqual(storeEvidence(failed), [failed]);
});

const seq = (...rs) => { let i = 0; return async () => rs[Math.min(i++, rs.length - 1)]; };
const N = 'gateway_wake_total{outcome="delivered"}';
test("counterRise: a failed first reading is no starting value, the observation is not measured", async () => {
  const r = await counterRise(seq({ unavailable: "429" }, { [N]: 5 }), N, { tries: 1 });
  assert.equal(r.measured, false);
  assert.match(r.note, /not measured/);
});
test("counterRise: a series missing from a valid reading starts at 0, and its first count is a rise", async () => {
  const r = await counterRise(seq({ other: 1 }, { [N]: 1 }), N);
  assert.equal(r.start, 0);
  assert.equal(await r.rose(), true);
});
test("counterRise: a real rise is seen, an unchanged value or a failed later reading is none", async () => {
  const r = await counterRise(seq({ [N]: 5 }, { [N]: 5 }, { unavailable: "429" }, { [N]: 6 }), N);
  assert.equal(r.start, 5);
  assert.equal(await r.rose(), false, "unchanged");
  assert.equal(await r.rose(), false, "a failed reading");
  assert.equal(await r.rose(), true, "risen");
});
