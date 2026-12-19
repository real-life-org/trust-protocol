// wake-check.mjs: every document the bench takes passes schema, profile, proof and parties;
// each departure is named. Fixed keys and times.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDocument, checkRefusal } from "../wake-check.mjs";
import { signAuthentication, newDidKey, newPeer2, T } from "../wake-kit.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const MED = newPeer2([{ kind: "didcomm-service", address: "http://127.0.0.1:7037/mediator/v1" }], { edSecret: seed(10), xSecret: seed(11) });
const R = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(12), xSecret: seed(13) });
const A = newDidKey(seed(14));
const AT = "2026-12-18T10:00:00Z";
const sign = (d, o = {}) => signAuthentication(d, MED, { created: AT, ...o });
const RING = { id: "urn:uuid:r1", type: T.pushWake, issuer: MED.did, recipient: R.did, issuedAt: AT, payload: { handle: "h-1", v: 1, mediator: MED.did }, "x-errorFormat": "trust-task-error" };
const ANSWER = { id: "urn:uuid:a1", type: `${T.request}#response`, threadId: "urn:uuid:q1", issuer: MED.did, recipient: A.did, issuedAt: AT, payload: {} };
const ring = { task: "ring", issuer: MED.did, recipient: R.did };
const ans = { task: "request", answer: true, issuer: MED.did, recipient: A.did, threadId: "urn:uuid:q1" };
const without = (o, key) => { const { [key]: _, ...rest } = o; return rest; };

test("a ring and an answer as the mediator sends them pass", async () => {
  assert.deepEqual(await checkDocument(await sign(RING), ring), []);
  assert.deepEqual(await checkDocument(await sign(ANSWER), ans), []);
  const set = { ...ANSWER, type: `${T.set}#response`, payload: { wakeCapable: true } };
  assert.deepEqual(await checkDocument(await sign(set), { ...ans, task: "set" }), []);
});

test("each departure of a ring is named", async () => {
  const bad = {
    "no issuedAt": without(RING, "issuedAt"), "no recipient": without(RING, "recipient"),
    "an extra member": { ...RING, reason: "approval" }, "a payload member beyond the binding's": { ...RING, payload: { ...RING.payload, sender: A.did } },
    "another mediator field": { ...RING, payload: { ...RING.payload, mediator: A.did } }, "v 2": { ...RING, payload: { ...RING.payload, v: 2 } },
    "another receiver": { ...RING, recipient: A.did }, "another type": { ...RING, type: T.request }, "a bad timestamp": { ...RING, issuedAt: "18.12.2026" },
    "an empty handle": { ...RING, payload: { ...RING.payload, handle: "" } },
  };
  for (const [what, doc] of Object.entries(bad)) assert.notDeepEqual(await checkDocument(await sign(doc), ring), [], what);
  assert.notDeepEqual(await checkDocument(await sign(RING, { purpose: "assertionMethod" }), ring), [], "assertionMethod");
  assert.notDeepEqual(await checkDocument(RING, ring), [], "unsigned");
});

test("each departure of an answer is named", async () => {
  const bad = {
    "a payload beside {}": { ...ANSWER, payload: { unexpected: true } }, "no threadId": without(ANSWER, "threadId"),
    "another thread": { ...ANSWER, threadId: "urn:uuid:other" }, "another recipient": { ...ANSWER, recipient: MED.did },
    "an extra member": { ...ANSWER, ext: { "org.example": {} } },
    "no id": without(ANSWER, "id"), "no issuedAt": without(ANSWER, "issuedAt"),
  };
  for (const [what, doc] of Object.entries(bad)) assert.notDeepEqual(await checkDocument(await sign(doc), ans), [], what);
  const set = { ...ANSWER, type: `${T.set}#response`, payload: { wakeCapable: "yes" } };
  assert.notDeepEqual(await checkDocument(await sign(set), { ...ans, task: "set" }), [], "wakeCapable not a boolean");
});

test("a refusal: from the mediator, a problem report for the request, with a code", () => {
  const ok = { from: MED.did, message: { type: "https://didcomm.org/report-problem/2.0/problem-report", pthid: "urn:uuid:q1", body: { code: "e.p.proofInvalid" } } };
  assert.deepEqual(checkRefusal(ok, { mediatorDid: MED.did, pthid: "urn:uuid:q1" }), []);
  assert.notDeepEqual(checkRefusal({ ...ok, from: A.did }, { mediatorDid: MED.did, pthid: "urn:uuid:q1" }), []);
  assert.notDeepEqual(checkRefusal(ok, { mediatorDid: MED.did, pthid: "urn:uuid:q2" }), []);
  assert.notDeepEqual(checkRefusal({ ...ok, message: { ...ok.message, body: {} } }, { mediatorDid: MED.did, pthid: "urn:uuid:q1" }), []);
});

test("any JSON value gives reasons, never a throw", async () => {
  const odd = [null, [], "x", 1, true, { type: { toString: 0 } }, { payload: [] }, { proof: "x" }, { proof: { proofValue: 5, verificationMethod: {} } },
    { id: {}, type: [], issuer: 1, recipient: null, issuedAt: {}, payload: { handle: {}, v: "1", mediator: [] } }, JSON.parse("[".repeat(50) + "]".repeat(50))];
  for (const doc of odd) {
    for (const opts of [ring, ans]) {
      const why = await checkDocument(doc, opts);
      assert.ok(Array.isArray(why) && why.length > 0, JSON.stringify(doc)?.slice(0, 40));
    }
  }
  const refusalWhy = checkRefusal({ from: MED.did, message: { type: { toString: 0 }, pthid: [], body: "x" } }, { mediatorDid: MED.did, pthid: "q" });
  assert.ok(refusalWhy.length > 0);
});
