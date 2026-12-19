// The three judged statements of the wake bench, offline, from the frame on the socket to the
// verdict: a Party connects through a fake WebSocket, real TSP and authcrypt DIDComm frames of a
// fixed mediator identity are handed in at the socket, the real client library (MediatorSession)
// reads them, the recorder writes them down, and wake-judge decides. Fixed keys and documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pack as tspPack } from "@openvtc/vti-tsp-js";
import { pack as didcommPack, jwk } from "@openvtc/vti-didcomm-js";
import { Party, newDidKey, newPeer2, signAuthentication, queueIdOf, didHash, T, until } from "../wake-kit.mjs";
import { judgeQueueId, judgeRings, judgeOutcome, settle, summary } from "../wake-judge.mjs";
import { b64uOf } from "../../lib/dist/crypto.js";

const seed = (n) => new Uint8Array(32).fill(n);
const ORIGIN = "127.0.0.1:7037";
const MED = newPeer2([{ kind: "didcomm-service", address: `http://${ORIGIN}/mediator/v1` }], { edSecret: seed(10), xSecret: seed(11) });
const R_ID = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(12), xSecret: seed(13) });
const A_ID = newDidKey(seed(14)), B_ID = newDidKey(seed(15));
const AT = "2026-12-18T10:00:00Z";
const te = new TextEncoder();
const sign = (doc, o = {}) => signAuthentication(doc, MED, { created: AT, ...o });

/** A socket that opens at once, keeps what is written, and lets the test hand frames in. */
class FakeSocket {
  constructor() { this.readyState = 1; this.written = []; setTimeout(() => this.onopen?.(), 0); }
  set onmessage(f) { this._m = f; } get onmessage() { return this._m; }
  send(d) { this.written.push(d); }
  close() { this.readyState = 3; }
}
async function party(name, id) {
  const p = new Party(name, id, MED.did, { origin: ORIGIN, WebSocket: FakeSocket });
  p.auth = { mediator: { did: MED.did, kid: MED.xKid, x25519Pub: MED.xPub, wsEndpoint: `ws://${ORIGIN}/mediator/v1/ws` }, accessToken: "t" };
  await p.connect();
  return p;
}
const readN = (p, q) => p.log.filter((x) => ["tsp", "didcomm", "unopened", "error"].includes(x.kind) && x.qid === q).length;
const read = (p) => until(() => p.log.filter((e) => e.kind === "in").every((e) => readN(p, e.qid) >= p.log.filter((x) => x.kind === "in" && x.qid === e.qid).length), 2000, 5);
/** Hand a frame in at the socket and wait until the library has read it. */
async function handIn(p, text) { p.session.ws.onmessage({ data: text }); await read(p); }
const tspFrom = async (sender, to, payload) => b64uOf((await tspPack(te.encode(payload), sender.did, to.did, { senderSigningKey: sender.edSecret, receiverEncryptionKey: to.xPub })).bytes);
const didcommFrom = (to, message) => didcommPack({ message, sender: { kid: MED.xKid, privateJwk: jwk.privateJwk("X25519", MED.xSecret, MED.xPub) }, recipient: { kid: to.xKid, publicJwk: jwk.publicJwk("X25519", to.xPub) } });
const logsOf = (...ps) => Object.fromEntries(ps.map((p) => [p.name, p.log]));

// ── outcome ─────────────────────────────────────────────────────────────────────────────────
const request = (id = "urn:uuid:q1") => signAuthentication({ id, type: T.request, issuer: A_ID.did, recipient: MED.did, issuedAt: AT, payload: { addressee: B_ID.did, msgIds: ["a".repeat(64)] } }, A_ID, { created: AT });
const answerTo = (q, payload = {}, extra = {}) => sign({ id: `urn:uuid:ans-${q.id}`, type: `${T.request}#response`, threadId: q.id, issuer: MED.did, recipient: A_ID.did, issuedAt: AT, payload, ...extra });
const refusal = (q, code) => didcommFrom(A_ID, { id: `pr-${q.id}`, type: "https://didcomm.org/report-problem/2.0/problem-report", from: MED.did, to: [A_ID.did], pthid: q.id, created_time: 1, body: { code } });
async function outcome({ before = [], after = [], send = true, want = "uniform", q } = {}) {
  q ??= await request();
  const A = await party("A", A_ID);
  for (const f of before) await handIn(A, await f(q));
  if (send) await A.send(q);
  for (const f of after) await handIn(A, await f(q));
  return judgeOutcome({ log: A.log, logs: logsOf(A), request: q, want, mediatorDid: MED.did });
}
const tspAnswer = (payload, extra) => async (q) => tspFrom(MED, A_ID, JSON.stringify(await answerTo(q, payload, extra)));

test("outcome: the answer after the request passes; a refusal with its code passes", async () => {
  assert.equal((await outcome({ after: [tspAnswer({})] })).status, "pass");
  assert.equal((await outcome({ after: [(q) => refusal(q, "e.p.proofInvalid")], want: { refusal: "e.p.proofInvalid" } })).status, "pass");
});

test("outcome: what contradicts it fails", async () => {
  const faults = {
    "the answer came before the request was written": { before: [tspAnswer({})] },
    "a payload beside {}": { after: [tspAnswer({ unexpected: true })] },
    "an impossible date": { after: [tspAnswer({}, { issuedAt: "2026-02-31T12:00:00Z" })] },
    "a type that is no string": { after: [tspAnswer({}, { type: { toString: 0 } })] },
    "two different answers": { after: [tspAnswer({}), tspAnswer({}, { id: "urn:uuid:other" })] },
    "an answer where a refusal is expected": { after: [tspAnswer({})], want: { refusal: "e.p.proofInvalid" } },
    "another code": { after: [(q) => refusal(q, "e.p.expired")], want: { refusal: "e.p.proofInvalid" } },
    "a refusal where an answer is expected": { after: [(q) => refusal(q, "e.p.proofInvalid")] },
    "the answer's id is its request's": { after: [tspAnswer({}, { id: "urn:uuid:q1" })] },
    "its id used by another document": { after: [tspAnswer({}), async (q) => tspFrom(MED, A_ID, JSON.stringify(await answerTo(await request("urn:uuid:q2"), {}, { id: `urn:uuid:ans-${q.id}` })))] },
  };
  for (const [what, f] of Object.entries(faults)) {
    const v = await outcome(f);
    assert.equal(v.status, "fail", `${what}: ${v.lines.join(" | ")}`);
  }
});

test("outcome: without the evidence it stays open", async () => {
  assert.equal((await outcome({ send: false, after: [tspAnswer({})] })).status, "open", "never sent");
  assert.equal((await outcome({})).status, "open", "no answer");
});

test("the same answer frame handed twice is read once (the library) and judged as one", async () => {
  const q = await request();
  const frame = await tspFrom(MED, A_ID, JSON.stringify(await answerTo(q)));
  const v = await outcome({ q, after: [() => frame, () => frame] });
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

// ── rings ───────────────────────────────────────────────────────────────────────────────────
const RING = { id: "urn:uuid:r1", type: T.pushWake, issuer: MED.did, recipient: R_ID.did, issuedAt: AT, payload: { handle: "h-1", v: 1, mediator: MED.did }, "x-errorFormat": "trust-task-error" };
const ringMsg = async ({ doc = RING, signOpts, outer = {} } = {}) => ({ id: "m1", type: "https://trusttasks.org/binding/didcomm/0.1/envelope", from: MED.did, to: [R_ID.did], created_time: 1, expires_time: 4102444800, body: await sign(doc, signOpts), ...outer });
const STATUS = { id: "s1", type: "https://didcomm.org/messagepickup/3.0/status", from: MED.did, to: [R_ID.did], body: { recipient_did: R_ID.did, live_delivery: true, message_count: 0, total_bytes: 0 } };
async function rings(messages, raw = []) {
  const R = await party("R", R_ID);
  for (const m of messages) await handIn(R, await didcommFrom(R_ID, await m));
  for (const t of raw) await handIn(R, t);
  return judgeRings({ log: R.log, logs: logsOf(R), mediatorDid: MED.did, receiverDid: R_ID.did });
}

test("rings: a pickup status and a ring as the mediator sends them pass", async () => {
  const v = await rings([STATUS, ringMsg()]);
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

test("rings: each departure fails", async () => {
  const faults = {
    "to names another DID": ringMsg({ outer: { to: [A_ID.did] } }),
    "no message id": ringMsg({ outer: { id: undefined } }),
    "expires_time long past": ringMsg({ outer: { expires_time: 1 } }),
    "payload.ext": ringMsg({ doc: { ...RING, payload: { ...RING.payload, ext: { "org.example": { sender: A_ID.did } } } } }),
    "payload.count": ringMsg({ doc: { ...RING, payload: { ...RING.payload, count: 2 } } }),
    "an empty handle": ringMsg({ doc: { ...RING, payload: { ...RING.payload, handle: "" } } }),
    "an assertionMethod proof": ringMsg({ signOpts: { purpose: "assertionMethod" } }),
    "an impossible date": ringMsg({ doc: { ...RING, issuedAt: "2026-02-31T12:00:00Z" } }),
    "a ring under the pickup status type": (async () => ({ ...STATUS, body: await sign(RING) }))(),
    "a status for another DID": { ...STATUS, body: { ...STATUS.body, recipient_did: A_ID.did } },
  };
  for (const [what, m] of Object.entries(faults)) {
    const v = await rings([STATUS, m]);
    assert.equal(v.status, "fail", `${what}: ${v.lines.join(" | ")}`);
  }
});

test("rings: two different rings with one document id fail", async () => {
  const v = await rings([ringMsg(), ringMsg({ doc: { ...RING, payload: { ...RING.payload, handle: "h-2" } } })]);
  assert.equal(v.status, "fail", v.lines.join(" | "));
});

test("rings: how many rings came is not judged; a frame that was never read is open", async () => {
  assert.equal((await rings([STATUS])).status, "pass", "no ring: the count is an observation");
  assert.equal((await rings([ringMsg()], ["{\"not\":\"a jwe\"}"])).status, "open");
});

// ── queue id ────────────────────────────────────────────────────────────────────────────────
async function queueId({ readings, mail = 1, other = false } = {}) {
  const inner = await tspPack(te.encode("carried"), A_ID.did, B_ID.did, { senderSigningKey: A_ID.edSecret, receiverEncryptionKey: B_ID.xPub });
  const predicted = await queueIdOf(inner.bytes);
  const B = await party("B", B_ID);
  B.peers.set(A_ID.did, (await import("../wake-kit.mjs")).keysOf(A_ID.did).edPub);
  if (mail) await handIn(B, other ? await tspFrom(A_ID, B_ID, "carried") : b64uOf(inner.bytes));
  const key = `MSG:${predicted}:${await didHash(B_ID.did)}`;
  readings = typeof readings === "function" ? readings(key) : readings ?? [{ key, state: "present" }];
  return judgeQueueId({ readings, log: B.log, sender: A_ID.did, recipient: B_ID.did, predicted });
}

test("queue id: in the store and handed under the predicted id passes; contradictions fail; gaps are open", async () => {
  assert.equal((await queueId()).status, "pass");
  assert.equal((await queueId({ readings: (key) => [{ key, state: "absent" }] })).status, "fail", "not in the store");
  assert.equal((await queueId({ readings: (key) => [{ key: key.replace(/:[0-9a-f]+$/, ":" + "0".repeat(64)), state: "present" }] })).status, "fail", "another key read");
  assert.equal((await queueId({ other: true })).status, "fail", "handed under another id");
  assert.equal((await queueId({ readings: [{ key: "k", state: "failed", why: "x" }] })).status, "open", "reading failed");
  assert.equal((await queueId({ readings: [{ key: "k", state: "present" }, { key: "k", state: "absent" }] })).status, "open", "read twice");
  assert.equal((await queueId({ mail: 0 })).status, "open", "nothing handed");
});

test("the socket's record comes before the library reads the frame", async () => {
  const A = await party("A", A_ID);
  const q = await request();
  await A.send(q);
  A.session.ws.onmessage({ data: await tspFrom(MED, A_ID, JSON.stringify(await answerTo(q))) });
  assert.equal(A.log.at(-1).kind, "in", "recorded synchronously at the socket");
  await read(A);
  const inn = A.log.find((e) => e.kind === "in" && e.seq > A.log.find((x) => x.kind === "out" && x.seq > 0 && A.log.some((s) => s.kind === "sent" && s.frame === x.qid)).seq);
  const tsp = A.log.find((e) => e.kind === "tsp" && e.doc?.threadId === q.id);
  assert.equal(inn.qid, tsp.qid);
  assert.ok(inn.seq < tsp.seq);
});

test("rings: a frame handed over but not yet read when judged is open", async () => {
  const R = await party("R", R_ID);
  await handIn(R, await didcommFrom(R_ID, await ringMsg()));
  R.session.ws.onmessage({ data: await didcommFrom(R_ID, await ringMsg({ doc: { ...RING, id: "urn:uuid:r2" } })) });
  const v = await judgeRings({ log: R.log, logs: logsOf(R), mediatorDid: MED.did, receiverDid: R_ID.did });
  assert.equal(v.status, "open", v.lines.join(" | "));
  assert.ok(v.lines.some((l) => /came in 1×, read 0×/.test(l)), v.lines.join(" | "));
});

test("rings: each arrival is checked at its own time: the same frame again after its expires_time fails", async () => {
  const R = await party("R", R_ID);
  const frame = await didcommFrom(R_ID, await ringMsg({ outer: { expires_time: Math.floor(Date.now() / 1000) + 1 } }));
  await handIn(R, frame);
  await new Promise((r) => setTimeout(r, 2100));
  await handIn(R, frame);
  const v = await judgeRings({ log: R.log, logs: logsOf(R), mediatorDid: MED.did, receiverDid: R_ID.did });
  assert.equal(v.status, "fail", v.lines.join(" | "));
});

test("a case's statements: announced and not reached is open, judged and not announced fails, and the exit says so", () => {
  const pass = { status: "pass", lines: [] };
  assert.deepEqual(settle(["a", "b"], new Map([["a", pass]]), "it stopped").map((v) => v.status), ["pass", "open"]);
  assert.deepEqual(settle(["a"], new Map(), null).map((v) => v.status), ["open"]);
  assert.deepEqual(settle(["a"], new Map([["a", pass], ["x", pass]]), null).map((v) => v.status), ["pass", "fail"]);
  assert.equal(summary(["pass", "open"]).exit, 3);
  assert.equal(summary(["pass", "fail", "open"]).exit, 1);
  assert.equal(summary(["pass"]).exit, 0);
  assert.equal(summary([]).exit, 2);
});

test("outcome: a second, different answer handed in and not yet read keeps the verdict open; once read it fails", async () => {
  const q = await request();
  const A = await party("A", A_ID);
  await A.send(q);
  await handIn(A, await tspFrom(MED, A_ID, JSON.stringify(await answerTo(q))));
  A.session.ws.onmessage({ data: await tspFrom(MED, A_ID, JSON.stringify(await answerTo(q, {}, { id: "urn:uuid:other" }))) });
  const early = await judgeOutcome({ log: A.log, logs: logsOf(A), request: q, want: "uniform", mediatorDid: MED.did });
  assert.equal(early.status, "open", early.lines.join(" | "));
  await read(A);
  const late = await judgeOutcome({ log: A.log, logs: logsOf(A), request: q, want: "uniform", mediatorDid: MED.did });
  assert.equal(late.status, "fail", late.lines.join(" | "));
});

test("rings: a ring with the document id of a request posted over HTTP fails", async () => {
  const F = new Party("F", newDidKey(seed(16)), MED.did, { origin: ORIGIN, fetch: async () => ({ status: 200 }) });
  await F.post(`http://${ORIGIN}/mediator/v1/inbound`, "{}", "application/didcomm-encrypted+json", await request(RING.id));
  const R = await party("R", R_ID);
  await handIn(R, await didcommFrom(R_ID, await ringMsg()));
  const v = await judgeRings({ log: R.log, logs: logsOf(R, F), mediatorDid: MED.did, receiverDid: R_ID.did });
  assert.equal(v.status, "fail", v.lines.join(" | "));
});

test("outcome: the same answer bytes once before the write and once after fail (DIDComm and TSP)", async () => {
  for (const [want, make] of [[{ refusal: "e.p.proofInvalid" }, (q) => refusal(q, "e.p.proofInvalid")], ["uniform", async (q) => tspFrom(MED, A_ID, JSON.stringify(await answerTo(q)))]]) {
    const q = await request();
    const frame = await make(q);
    const v = await outcome({ q, want, before: [() => frame], after: [() => frame] });
    assert.equal(v.status, "fail", `${JSON.stringify(want)}: ${v.lines.join(" | ")}`);
  }
});

test("rings: the same signed ring in two envelopes is a repeat, not a reused id; other content under its id fails", async () => {
  const m = await ringMsg();
  const again = await rings([m, { ...m, id: "m2" }]);
  assert.equal(again.status, "pass", again.lines.join(" | "));
  const other = await rings([m, await ringMsg({ doc: { ...RING, payload: { ...RING.payload, handle: "h-2" } }, outer: { id: "m2" } })]);
  assert.equal(other.status, "fail", other.lines.join(" | "));
});
