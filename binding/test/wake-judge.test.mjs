// The whole way from what a party is handed to the verdict, offline, with fixed keys, times and
// bytes: real TSP frames from a fixed mediator identity go through the recorder (Party.tsp),
// DIDComm messages are logged as the session hands them over, and wake-judge decides. A clean
// run passes; each fault below is caught where it is meant to be, as fail or as open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pack as tspPack } from "@openvtc/vti-tsp-js";
import { Party, newDidKey, newPeer2, signAuthentication, keysOf, T } from "../wake-kit.mjs";
import { judge } from "../wake-judge.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const MED = newPeer2([{ kind: "didcomm-service", address: "http://127.0.0.1:7037/mediator/v1" }], { edSecret: seed(10), xSecret: seed(11) });
const R_ID = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(12), xSecret: seed(13) });
const A_ID = newDidKey(seed(14)), B_ID = newDidKey(seed(15));
const AT = "2026-12-18T10:00:00Z";
const te = new TextEncoder();
const P = "a".repeat(64), WRONG = "b".repeat(64);
const sign = (doc, o = {}) => signAuthentication(doc, MED, { created: AT, ...o });
const req = (id, msgIds) => ({ id, type: T.request, issuer: A_ID.did, recipient: MED.did, issuedAt: AT, payload: { addressee: B_ID.did, msgIds } });
const SET = { id: "urn:uuid:set", type: T.set, issuer: B_ID.did, recipient: MED.did, issuedAt: AT, payload: { wakeHandle: { gateway: R_ID.did, handle: "h-1" } } };
const Q1 = req("urn:uuid:q1", [WRONG]), Q2 = req("urn:uuid:q2", [P]);
const answer = (request, payload = {}, extra = {}) => sign({ id: `urn:uuid:ans-${request.id}`, type: `${request.type}#response`, threadId: request.id, issuer: MED.did, recipient: request.issuer, issuedAt: AT, payload, ...extra });
const ringDoc = (handle = "h-1", id = "urn:uuid:ring-1", o) => sign({ id, type: T.pushWake, issuer: MED.did, recipient: R_ID.did, issuedAt: AT, payload: { handle, v: 1, mediator: MED.did }, "x-errorFormat": "trust-task-error" }, o);

/** A party fed through its recorder, every entry at a fixed time. */
async function fed(id, events) {
  const p = new Party("x", id, MED.did, { origin: "127.0.0.1:7037" });
  p.peers.set(A_ID.did, keysOf(A_ID.did).edPub);
  for (const [t, ev] of events) {
    const n = p.log.length;
    if (ev.raw) await p.tsp(ev.raw);
    else if (ev.answer) await p.tsp((await tspPack(te.encode(JSON.stringify(ev.answer)), MED.did, id.did, { senderSigningKey: MED.edSecret, receiverEncryptionKey: id.xPub })).bytes);
    else if (ev.mail) await p.tsp((await tspPack(te.encode(ev.mail), A_ID.did, id.did, { senderSigningKey: A_ID.edSecret, receiverEncryptionKey: id.xPub })).bytes);
    else if (ev.ring) p.note({ kind: "didcomm", from: ev.from ?? MED.did, qid: ev.qid ?? ev.ring.id, message: { type: "https://trusttasks.org/binding/didcomm/0.1/envelope", body: ev.ring } });
    else if (ev.refusal) p.note({ kind: "didcomm", from: MED.did, qid: `pr-${t}`, message: { type: "https://didcomm.org/report-problem/2.0/problem-report", pthid: ev.refusal.pthid, body: { code: ev.refusal.code } } });
    else p.note(ev);
    for (const e of p.log.slice(n)) e.t = t;
  }
  return p.log;
}

/** The qid case as the probe states it: three windows, the store, B's reception. */
async function qidCase(change = {}) {
  const ring = change.ring ?? [[45, { ring: await ringDoc() }]];
  const logs = {
    A: await fed(A_ID, change.A ?? [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { answer: await answer(Q2) }]]),
    B: await fed(B_ID, change.B ?? [[1, { kind: "open" }], [3, { answer: await answer(SET, { wakeCapable: true }) }], [5, { kind: "close", by: "us" }], [60, { kind: "open" }], [62, { mail: change.mail ?? "carried" }]]),
    R: await fed(R_ID, [[0, { kind: "open" }], ...(change.R ?? []), ...ring]),
  };
  const mailQid = logs.B.find((e) => e.kind === "tsp" && e.from === A_ID.did)?.qid;
  const statements = [
    { kind: "answer", party: "B", request: SET, want: { set: true } },
    { kind: "answer", party: "A", request: Q1, want: "uniform" },
    { kind: "rings", party: "R", receiverDid: R_ID.did, from: 10, to: 30, handles: [] },
    { kind: "answer", party: "A", request: Q2, want: change.want ?? "uniform" },
    { kind: "rings", party: "R", receiverDid: R_ID.did, from: 40, to: 55, handles: ["h-1"] },
    { kind: "stored", id: mailQid, recipient: B_ID.did },
    { kind: "received", party: "B", sender: A_ID.did, qid: change.qid ?? mailQid, from: 58, to: 70 },
  ];
  const evidence = typeof change.evidence === "function" ? change.evidence(mailQid) : change.evidence ?? [{ kind: "store", id: mailQid, recipient: B_ID.did, present: true }];
  return judge({ statements, logs, evidence, from: 0, to: 100, mediatorDid: MED.did });
}

test("a clean run passes", async () => {
  const v = await qidCase();
  assert.equal(v.status, "pass", v.lines.join("\n"));
});

test("loop review, F3 trace: the ring came in a wrong id's window and none for the predicted one: fail", async () => {
  const v = await qidCase({ ring: [[20, { ring: await ringDoc() }]] });
  assert.equal(v.status, "fail");
  assert.ok(v.lines.some((l) => l.includes("beyond the expected")) && v.lines.some((l) => l.includes("no ring for")), v.lines.join("\n"));
});

test("faults that contradict a statement fail", async () => {
  const faults = {
    "the same ring handed twice": { ring: [[45, { ring: await ringDoc() }], [46, { ring: await ringDoc() }]] },
    "a ring for another handle": { ring: [[45, { ring: await ringDoc("h-9") }]] },
    "a second ring document": { ring: [[45, { ring: await ringDoc() }], [47, { ring: await ringDoc("h-1", "urn:uuid:ring-2") }]] },
    "a late ring, after its window": { ring: [[80, { ring: await ringDoc() }]] },
    "a ring proved for assertionMethod": { ring: [[45, { ring: await ringDoc("h-1", "urn:uuid:ring-1", { purpose: "assertionMethod" }) }]] },
    "a ring not sent by the mediator": { ring: [[45, { ring: await ringDoc(), from: A_ID.did }]] },
    "an answer with a payload beside {}": { A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { answer: await answer(Q2, { unexpected: true }) }]] },
    "an answer threaded to nothing asked": { A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { answer: await answer(Q2) }], [43, { answer: await answer(req("urn:uuid:q9", [P])) }]] },
    "two different answers to one request": { A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { answer: await answer(Q2) }], [44, { answer: await answer(Q2, {}, { id: "urn:uuid:other" }) }]] },
    "a refusal where an answer is expected": { A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { refusal: { pthid: Q2.id, code: "e.p.proofInvalid" } }]] },
    "an answer where a refusal is expected": { want: { refusal: "e.p.proofInvalid" } },
    "a refusal with another code": { want: { refusal: "e.p.proofRequired" }, A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }], [42, { refusal: { pthid: Q2.id, code: "e.p.proofInvalid" } }]] },
    "B handed another id than predicted": { qid: "c".repeat(64) },
    "a second mail from A": { B: [[1, { kind: "open" }], [3, { answer: await answer(SET, { wakeCapable: true }) }], [5, { kind: "close", by: "us" }], [60, { kind: "open" }], [62, { mail: "carried" }], [63, { mail: "again" }]] },
    "the store holds nothing": { evidence: (id) => [{ kind: "store", id, recipient: B_ID.did, present: false }] },
  };
  for (const [what, change] of Object.entries(faults)) {
    const v = await qidCase(change);
    assert.equal(v.status, "fail", `${what}: ${v.lines.join(" | ")}`);
  }
});

test("missing evidence is open, never pass", async () => {
  const gaps = {
    "no answer seen": { A: [[0, { kind: "open" }], [12, { answer: await answer(Q1) }]] },
    "R's connection broke in a window without a ring": { R: [[20, { kind: "close", by: "socket" }], [25, { kind: "open" }]] },
    "an error the session reported": { R: [[20, { kind: "error", stage: "unpack", message: "x" }]] },
    "a frame that did not open": { R: [[20, { kind: "unopened", from: "did:x", qid: "q", why: "unknown sender" }]] },
    "the store not read": { evidence: [] },
  };
  for (const [what, change] of Object.entries(gaps)) {
    const v = await qidCase(change);
    assert.equal(v.status, "open", `${what}: ${v.lines.join(" | ")}`);
  }
});

test("the same answer handed twice is one answer, and said so", async () => {
  const raw = (await tspPack(te.encode(JSON.stringify(await answer(SET, { wakeCapable: true }))), MED.did, B_ID.did, { senderSigningKey: MED.edSecret, receiverEncryptionKey: B_ID.xPub })).bytes;
  const v = await qidCase({ B: [[1, { kind: "open" }], [3, { raw }], [5, { kind: "close", by: "us" }], [60, { kind: "open" }], [61, { raw }], [62, { mail: "carried" }]] });
  assert.equal(v.status, "pass", v.lines.join("\n"));
  assert.ok(v.lines.some((l) => l.includes("handed 2×")));
});

test("a recorded value (an HTTP status): equal passes, another fails, none is open", async () => {
  const run = (evidence) => judge({ statements: [{ kind: "evidence", name: "HTTP status", want: 401 }], logs: {}, evidence, from: 0, to: 1, mediatorDid: MED.did });
  assert.equal((await run([{ kind: "evidence", name: "HTTP status", value: 401 }])).status, "pass");
  assert.equal((await run([{ kind: "evidence", name: "HTTP status", value: 200 }])).status, "fail");
  assert.equal((await run([])).status, "open");
});
