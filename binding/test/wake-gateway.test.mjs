// The gateway part of the wake bench, offline: the identity file the gateway loads, the Trust Task
// a party sends it over DIDComm through the mediator (opened as the gateway would), and the
// judgement of its effect from the parties' records: a fake socket for DIDComm, a fake gateway
// behind fetch for HTTP, the real recorder. Fixed keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { unpack, jwk, multibase } from "@openvtc/vti-didcomm-js";
import { pack as tspPack } from "@openvtc/vti-tsp-js";
import { Party, newPeer2, newDidKey, keysOf, gatewayIdentity, docKey, signAuthentication, until, echoReport, T } from "../wake-kit.mjs";
import { judgeEffect, judgeSetIssued, judgeAnswer, judgeNotAllowed } from "../wake-judge.mjs";
import { checkAnswer, ERROR } from "../wake-check.mjs";
import { b64uOf } from "../../lib/dist/crypto.js";

const seed = (n) => new Uint8Array(32).fill(n);
const ORIGIN = "127.0.0.1:7039";
const MED = newPeer2([{ kind: "didcomm-service", address: `http://${ORIGIN}/mediator/v1` }], { edSecret: seed(20), xSecret: seed(21) });
const GW = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(22), xSecret: seed(23) });
const C_ID = newDidKey(seed(24));
const AT = "2026-12-18T10:00:00Z";

test("gateway identity: the file's secrets are the keys its DID names, as ed25519-priv and x25519-priv multikeys, under the DID's ids", () => {
  const { did, json } = gatewayIdentity(MED.did, GW);
  const f = JSON.parse(json);
  assert.equal(f.did, did);
  assert.equal(f.mediator, MED.did);
  const k = keysOf(did);
  assert.equal(f.signing.id, k.edVm);
  assert.equal(f.keyAgreement.id, k.xKid);
  const raw = (s) => { assert.equal(s[0], "z"); return multibase.base58btcDecode(s.slice(1)); };
  const sig = raw(f.signing.privateKeyMultibase), agree = raw(f.keyAgreement.privateKeyMultibase);
  assert.deepEqual([...sig.slice(0, 2)], [0x80, 0x26]);
  assert.deepEqual([...agree.slice(0, 2)], [0x82, 0x26]);
  assert.equal(sig.length, 34);
  assert.equal(agree.length, 34);
  assert.deepEqual([...ed25519.getPublicKey(sig.slice(2))], [...k.edPub]);
  assert.deepEqual([...x25519.getPublicKey(agree.slice(2))], [...k.xPub]);
  const service = k.doc.service.find((s) => s.type === "DIDCommMessaging");
  assert.ok(JSON.stringify(service.serviceEndpoint).includes(MED.did), "its DIDComm service names the mediator");
});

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
const priv = (id) => ({ kid: id.xKid, privateJwk: jwk.privateJwk("X25519", id.xSecret, id.xPub) });

test("task: the frame written is a Trust Task envelope authcrypted from the party to the gateway alone, carrying the document as sent (no forward)", async () => {
  const C = await party("C@MG", C_ID);
  const doc = { id: "urn:uuid:p", type: T.provision, issuer: C_ID.did, payload: { handle: "h", policy: { allowedTriggers: [C_ID.did] } } };
  await C.task(GW.did, doc);
  const sent = C.log.filter((e) => e.kind === "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, T.provision);
  assert.equal(C.log.filter((e) => e.kind === "out" && e.qid === sent[0].frame).length, 1, "the socket wrote the frame it names");
  const got = await unpack(C.session.ws.written.at(-1), priv(GW), { publicJwk: jwk.publicJwk("X25519", C_ID.xPub) });
  assert.equal(got.message.type, "https://trusttasks.org/binding/didcomm/0.1/envelope");
  assert.equal(got.message.from, C_ID.did);
  assert.deepEqual(got.message.to, [GW.did]);
  assert.equal(docKey(got.message.body), docKey(doc));
  assert.equal(sent[0].docKey, docKey(doc));
});

// the gateway as a fake behind fetch: each POST answered by the next function, from the document posted
const OTHER = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(26), xSecret: seed(27) });
const wake = (id, handle = "h") => ({ id, type: T.pushWake, issuer: C_ID.did, recipient: GW.did, payload: { handle, v: 1 } });
const registered = (handle = "h", gateway = GW.did) => (d) => gwAnswer(d, { wakeHandle: { gateway, handle } });
const refused = (code) => (d) => gwError(d, code);
const delivered = (d) => gwAnswer(d, { status: "delivered" });
const REGISTER = { id: "urn:uuid:reg", type: T.register, payload: { registration: { platform: "fcm", token: "t" }, controllerVtaDid: C_ID.did } };
const PROVISION = { id: "urn:uuid:p", type: T.provision, issuer: C_ID.did, recipient: GW.did, payload: { handle: "h", policy: { allowedTriggers: [C_ID.did] } } };
async function effect({ answers = [registered(), refused("permissionDenied"), delivered], order = ["register", "before", "provision", "after"], docs: d = {}, taskTo = GW.did, from = C_ID, judged = {}, posted = {} } = {}) {
  const queue = [...answers];
  const fetch = async (u, init) => { let d = {}; try { d = JSON.parse(init.body); } catch { /* a sealed body */ } return new Response(JSON.stringify(queue.shift()(d)), { status: 200 }); };
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  const Cm = await party("C@MG", from);
  const docs = { register: REGISTER, before: wake("urn:uuid:w1"), after: wake("urn:uuid:w2"), provision: PROVISION, ...d };
  for (const step of order) {
    if (step === "provision") await Cm.task(taskTo, docs.provision);
    else if (step === "provision-http") await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(docs.provision), "application/json", docs.provision);
    else if (step === "provision-at-gateway-authenticate") await Ch.post("http://127.0.0.1:8300/authenticate", JSON.stringify(docs.provision), "application/json", docs.provision);
    else if (step === "elsewhere") await Ch.post("http://127.0.0.1:8300/inbound", "sealed", "application/octet-stream", { id: "urn:uuid:sealed" });
    else if (step === "provision-http-labelled") await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(docs.provision), "application/json", { id: "urn:uuid:label", type: "https://example.org/label" });
    else await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(posted[step] ?? docs[step]), "application/json", docs[step]);
  }
  return judgeEffect({ logs: { C: Ch.log, "C@MG": Cm.log }, http: "C", didcomm: "C@MG", gatewayDid: GW.did, mediatorOrigin: ORIGIN, ...docs, ...judged });
}

test("effect: refused before the provision over DIDComm, delivered after it, passes", async () => {
  const v = await effect();
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

test("effect: a wake for the handle delivered before the provision fails", async () => {
  const v = await effect({ answers: [registered(), delivered, delivered] });
  assert.equal(v.status, "fail", v.lines.join(" | "));
});

test("effect: without the evidence it stays open", async () => {
  const cases = {
    "still refused after": { answers: [registered(), refused("permissionDenied"), refused("permissionDenied")] },
    "the provision never written": { order: ["register", "before", "after"] },
    "the second wake before the provision": { order: ["register", "before", "after", "provision"] },
    "the first wake after the provision": { order: ["register", "provision", "before", "after"] },
    "the first wake posted twice": { answers: [registered(), refused("permissionDenied"), refused("permissionDenied"), delivered], order: ["register", "before", "before", "provision", "after"] },
    "the first wake refused for another reason": { answers: [registered(), refused("taskFailed"), delivered] },
    "an answer to another document": { answers: [registered(), (d) => refused("permissionDenied")({ ...d, id: "urn:uuid:x" }), delivered] },
    "a provision over HTTP as well, under another document's label (read from the body)": { answers: [registered(), refused("permissionDenied"), (d) => d, delivered], order: ["register", "before", "provision-http-labelled", "provision", "after"] },
    "a provision posted to the gateway's /authenticate (only the mediator's own logins are skipped)": { answers: [registered(), refused("permissionDenied"), (d) => ({}), delivered], order: ["register", "before", "provision-at-gateway-authenticate", "provision", "after"] },
    "a request elsewhere the judge cannot read": { answers: [registered(), refused("permissionDenied"), (d) => ({}), delivered], order: ["register", "before", "elsewhere", "provision", "after"] },
    "a provision over HTTP as well": { answers: [registered(), refused("permissionDenied"), (d) => d, delivered], order: ["register", "before", "provision-http", "provision", "after"] },
    // the binding of handle, provision, controller and gateway (astra 13)
    "the second wake for another, already allowed handle": { docs: { after: wake("urn:uuid:w2", "h2") } },
    "the first wake for another handle": { docs: { before: wake("urn:uuid:w1", "h2") } },
    "the provision for another handle": { docs: { provision: { ...PROVISION, payload: { ...PROVISION.payload, handle: "h2" } } } },
    "the provision that does not allow the controller": { docs: { provision: { ...PROVISION, payload: { handle: "h", policy: { allowedTriggers: [OTHER.did] } } } } },
    "the provision written to another DID": { taskTo: OTHER.did },
    "the provision written by another party": { from: newDidKey(seed(29)) },
    "the gateway issued another handle": { answers: [registered("h9"), refused("permissionDenied"), delivered] },
    "the register answer names another gateway": { answers: [registered("h", OTHER.did), refused("permissionDenied"), delivered] },
    "no register on record": { answers: [refused("permissionDenied"), delivered], order: ["before", "provision", "after"] },
    "the body posted is not the document judged": { posted: { after: wake("urn:uuid:w2", "h2") } },
    "the provision judged is not the one written": { judged: { provision: { ...PROVISION, payload: { ...PROVISION.payload, policy: { allowedTriggers: [C_ID.did, OTHER.did] } } } } },
  };
  for (const [what, f] of Object.entries(cases)) {
    const v = await effect(f);
    assert.equal(v.status, "open", `${what}: ${v.lines.join(" | ")}`);
  }
});

// ── the set at MG names the handle the gateway issued (gw.echo) ───────────────────────────────
const B_ID = newDidKey(seed(30));
const tsp = async (payload) => b64uOf((await tspPack(new TextEncoder().encode(payload), MED.did, B_ID.did, { senderSigningKey: MED.edSecret, receiverEncryptionKey: B_ID.xPub })).bytes);
const setDoc = (handle = "h", gateway = GW.did) => signAuthentication({ id: "urn:uuid:s", type: T.set, issuer: B_ID.did, recipient: MED.did, issuedAt: AT, payload: { wakeHandle: { gateway, handle } } }, B_ID, { created: AT });
const setAnswer = (q) => signAuthentication({ id: "urn:uuid:sa", type: `${T.set}#response`, threadId: q.id, issuer: MED.did, recipient: B_ID.did, issuedAt: AT, payload: { wakeCapable: true } }, MED, { created: AT });
async function issuedSet({ sent, judged = sent, issued = "h", meanwhile } = {}) {
  const fetch = async (u, init) => new Response(JSON.stringify(registered(issued)(JSON.parse(init.body))), { status: 200 });
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(REGISTER), "application/json", REGISTER);
  const B = await party("B", B_ID);
  await B.send(await sent);
  B.session.ws.onmessage({ data: await tsp(JSON.stringify(await setAnswer(await sent))) });
  await until(() => B.log.some((e) => e.kind === "tsp"), 2000, 5);
  const set = await judged;
  const verdict = judgeSetIssued({ log: B.log, logs: { C: Ch.log, B: B.log }, http: "C", register: REGISTER, set, gatewayDid: GW.did, mediatorDid: MED.did });
  meanwhile?.(set); // the caller changes its input while the judge runs
  return verdict;
}

test("set: the judge works on its inputs as they were when it was called", async () => {
  const v = await issuedSet({ sent: setDoc("h2"), meanwhile: (set) => { set.payload.wakeHandle.handle = "h"; } });
  assert.equal(v.status, "open", v.lines.join(" | "));
});

test("set: the answer to a set naming the handle the gateway issued passes", async () => {
  const v = await issuedSet({ sent: setDoc() });
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

test("set: the document sent under the id is not the one judged fails; another handle or gateway is open", async () => {
  const v = await issuedSet({ sent: setDoc("h2"), judged: setDoc("h") });
  assert.equal(v.status, "fail", v.lines.join(" | "));
  for (const [what, sent] of Object.entries({ "another handle": setDoc("h2"), "another gateway": setDoc("h", OTHER.did) })) {
    const w = await issuedSet({ sent });
    assert.equal(w.status, "open", `${what}: ${w.lines.join(" | ")}`);
  }
});

test("post names the document it carries, or does not post", async () => {
  let called = 0;
  const C = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch: async () => { called++; return new Response("{}"); } });
  await assert.rejects(C.post("http://127.0.0.1:8300/trust-tasks", "{}", "application/json"));
  assert.equal(called, 0);
});

test("send and task: the document recorded is the one in the bytes packed, also when the caller changes it while packing", async () => {
  const B = await party("B", B_ID);
  const doc = await setDoc("h");
  const sending = B.send(doc);
  doc.payload.wakeHandle.handle = "h2"; // replaced while tspPack waits
  await sending;
  const { unpack: tspUnpack } = await import("@openvtc/vti-tsp-js");
  const got = await tspUnpack(new Uint8Array(B.session.ws.written.at(-1)), { receiverDecryptionKey: MED.xSecret, senderSigningKey: B_ID.edPub ?? keysOf(B_ID.did).edPub });
  const inFrame = JSON.parse(new TextDecoder().decode(got.payload));
  const sent = B.log.findLast((e) => e.kind === "sent");
  assert.equal(inFrame.payload.wakeHandle.handle, "h");
  assert.equal(sent.docKey, docKey(inFrame));
  const C = await party("C@MG", C_ID);
  const p = { ...PROVISION, payload: { ...PROVISION.payload } };
  const tasking = C.task(GW.did, p);
  p.payload = { handle: "h2", policy: { allowedTriggers: [C_ID.did] } };
  await tasking;
  const opened = await unpack(C.session.ws.written.at(-1), priv(GW), { publicJwk: jwk.publicJwk("X25519", C_ID.xPub) });
  assert.equal(opened.message.body.payload.handle, "h");
  assert.equal(C.log.findLast((e) => e.kind === "sent").docKey, docKey(opened.message.body));
});

// ── the echo, observed: window from the write, failed reads apart, every line shown ─────────────
test("echo report: the window starts at the request's write; every echo line is shown; a failed read is not zero lines", () => {
  const line = (at, mediator) => ({ at, text: `2026-12-19T00:00:00Z  INFO vti_push_gateway::sender: echo-sender: contentless wake (dev; no real push sent) platform="fcm" mediator="${mediator}" count=0` });
  const notes = echoReport({ ok: true, lines: [line(990, MED.did), line(1000, MED.did), line(1050, OTHER.did), { at: 1060, text: "other" }] }, 1000, { [MED.did]: "MG's DID" });
  const text = notes.join("\n");
  assert.match(text, /3 echo lines/);
  assert.match(text, /1 before the request was written, 2 at or after it/);
  assert.match(text, /-10 ms: platform fcm, mediator MG's DID/);
  assert.match(text, /\+50 ms: platform fcm, mediator did:peer:2/);
  const failed = echoReport({ ok: false, why: "no such container" }, 1000, {}).join("\n");
  assert.match(failed, /could not be read: no such container/);
  assert.doesNotMatch(failed, /\b0 echo lines/);
  assert.match(echoReport({ ok: true, lines: [] }, undefined, {}).join("\n"), /write is not on record/);
});

test("a party that talks to the gateway records each HTTP answer's body as received; one that does not, only the status", async () => {
  const fetch = async () => new Response('{"payload":{"wakeHandle":{"handle":"h"}}}', { status: 200 });
  const C = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  await (await C.post("http://127.0.0.1:8300/trust-tasks", "{}", "application/json", { id: "d1" })).text();
  assert.equal(C.log.find((e) => e.kind === "http-in").body, '{"payload":{"wakeHandle":{"handle":"h"}}}');
  const F = new Party("F", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch });
  await F.post("http://127.0.0.1:8300/trust-tasks", "{}", "application/json", { id: "d1" });
  assert.equal("body" in F.log.find((e) => e.kind === "http-in"), false);
});

// ── G2: the gateway's answers to direct POST /trust-tasks, against its profile ──────────────────
// answers as the gateway writes them (trust-tasks-rs 0.41.2: unsigned; errors trust-task-error/0.6)
const gwAnswer = (req, payload, extra = {}) => ({ id: `urn:uuid:a-${req.id.slice(9)}`, issuedAt: AT, payload, threadId: req.id, type: `${req.type}#response`, ...(req.issuer ? { issuer: GW.did, recipient: req.issuer } : {}), ...extra });
const gwError = (req, code, extra = {}) => ({ id: `urn:uuid:e-${req.id.slice(9)}`, issuedAt: AT, payload: { code, inResponseTo: { id: req.id, typeUri: req.type }, message: "m", retryable: false }, threadId: req.id, type: ERROR.type, ...(req.issuer ? { issuer: GW.did, recipient: req.issuer } : {}), ...extra });
const REG = REGISTER, PROV = PROVISION, WAKE = wake("urn:uuid:w9");
const okReg = gwAnswer(REG, { wakeHandle: { gateway: GW.did, handle: "h" } });
const okProv = gwAnswer(PROV, { handle: "h", policy: { allowedTriggers: [C_ID.did] } });
const okWake = gwAnswer(WAKE, { status: "delivered" });

test("answer profile: the gateway's success and error answers as it writes them pass", async () => {
  for (const [a, req, want] of [[okReg, REG, "success"], [okProv, PROV, "success"], [okWake, WAKE, "success"], [gwError(WAKE, "permissionDenied"), WAKE, { error: "permissionDenied" }], [gwError(REG, "malformedRequest"), REG, { error: "malformedRequest" }]]) {
    assert.deepEqual(await checkAnswer(a, { request: req, gatewayDid: GW.did, want }), [], `${a.type} for ${req.type}`);
  }
});

test("answer profile: each departure gives a reason", async () => {
  const faults = [
    ["a proof", { ...okWake, proof: { type: "DataIntegrityProof" } }, WAKE, "success"],
    ["another thread", { ...okWake, threadId: "urn:uuid:x" }, WAKE, "success"],
    ["the request's id", { ...okWake, id: WAKE.id }, WAKE, "success"],
    ["another issuer", { ...okWake, issuer: OTHER.did }, WAKE, "success"],
    ["another recipient", { ...okWake, recipient: OTHER.did }, WAKE, "success"],
    ["parties for an anonymous request", { ...okReg, issuer: GW.did, recipient: C_ID.did }, REG, "success"],
    ["another type", { ...okWake, type: `${T.provision}#response` }, WAKE, "success"],
    ["an extra member", { ...okWake, extra: 1 }, WAKE, "success"],
    ["an extra payload member", { ...okWake, payload: { status: "delivered", count: 1 } }, WAKE, "success"],
    ["no issuedAt", (({ issuedAt, ...r }) => r)(okWake), WAKE, "success"],
    ["an impossible date", { ...okWake, issuedAt: "2026-02-31T12:00:00Z" }, WAKE, "success"],
    ["not delivered", gwAnswer(WAKE, { status: "tokenUnregistered" }), WAKE, "success"],
    ["another handle", gwAnswer(PROV, { handle: "h2", policy: { allowedTriggers: [C_ID.did] } }), PROV, "success"],
    ["another policy", gwAnswer(PROV, { handle: "h", policy: { allowedTriggers: [OTHER.did] } }), PROV, "success"],
    ["another gateway", gwAnswer(REG, { wakeHandle: { gateway: OTHER.did, handle: "h" } }), REG, "success"],
    ["an error where success is expected", gwError(WAKE, "permissionDenied"), WAKE, "success"],
    ["success where an error is expected", okWake, WAKE, { error: "permissionDenied" }],
    ["another code", gwError(WAKE, "taskFailed"), WAKE, { error: "permissionDenied" }],
    ["no retryable", gwError(WAKE, "permissionDenied", { payload: { code: "permissionDenied", inResponseTo: { id: WAKE.id, typeUri: WAKE.type } } }), WAKE, { error: "permissionDenied" }],
    ["inResponseTo another document", gwError(WAKE, "permissionDenied", { payload: { code: "permissionDenied", inResponseTo: { id: "urn:uuid:x", typeUri: WAKE.type }, retryable: false } }), WAKE, { error: "permissionDenied" }],
    ["inResponseTo another type", gwError(WAKE, "permissionDenied", { payload: { code: "permissionDenied", inResponseTo: { id: WAKE.id, typeUri: T.register }, retryable: false } }), WAKE, { error: "permissionDenied" }],
    ["error of another version", { ...gwError(WAKE, "permissionDenied"), type: "https://trusttasks.org/spec/trust-task-error/0.1" }, WAKE, { error: "permissionDenied" }],
    ["not a document", "x", WAKE, "success"],
  ];
  for (const [what, a, req, want] of faults) {
    const why = await checkAnswer(a, { request: req, gatewayDid: GW.did, want });
    assert.ok(why.length > 0, what);
  }
});

/** C posts `req` to a fake gateway answering `answer(req)` with HTTP `status`; judged from C's record. */
async function answered(req, answer, { want = "success", status = 200, posted = req, twice = false, extra = [], later = [] } = {}) {
  const fetch = async (u, init) => new Response(typeof answer === "function" ? JSON.stringify(answer(JSON.parse(init.body))) : answer, { status });
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  for (const d of [...extra, posted, ...(twice ? [posted] : []), ...later]) await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d);
  return judgeAnswer({ logs: { C: Ch.log }, http: "C", request: req, want, gatewayDid: GW.did });
}

test("answer: the one answer to the request as posted, in the profile, passes", async () => {
  const v = await answered(WAKE, () => okWake);
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

test("answer: a contradiction fails, a gap is open", async () => {
  assert.equal((await answered(WAKE, () => okWake, { status: 400 })).status, "fail", "another HTTP status");
  assert.equal((await answered(WAKE, () => gwError(WAKE, "taskFailed"), { want: { error: "permissionDenied" } })).status, "fail", "another code");
  assert.equal((await answered(WAKE, (d) => (d.id === WAKE.id ? okWake : { ...okReg, id: okWake.id }), { extra: [REG] })).status, "fail", "its id used by another answer");
  assert.equal((await answered(WAKE, () => okWake, { posted: { ...WAKE, payload: { handle: "h2", v: 1 } } })).status, "open", "the body posted is another document");
  assert.equal((await answered(WAKE, () => okWake, { twice: true })).status, "open", "posted twice");
  assert.equal((await answered(WAKE, "not json")).status, "open", "no answer readable");
  // loop review of 58816bc: a second answer under the same thread, to another exchange, is no single answer
  assert.equal((await answered(WAKE, (d) => (d.id === WAKE.id ? okWake : { ...okWake, id: "urn:uuid:other" }), { later: [REG] })).status, "open", "two answers threaded to the request");
  assert.equal((await answered(WAKE, (d) => (d.id === WAKE.id ? okWake : okReg), { later: [REG] })).status, "pass", "control: another exchange with its own answer");
});

// ── G3: refused, after a provision for that handle with C alone took effect ─────────────────────
const O_ID = newDidKey(seed(31));
const PROV_C = { ...PROVISION, recipient: GW.did };
const WAKE_O = { id: "urn:uuid:wo", type: T.pushWake, issuer: O_ID.did, recipient: GW.did, payload: { handle: "h", v: 1 } };
async function notAllowed({ provision = PROV_C, provAnswer = (d) => gwAnswer(d, { handle: d.payload.handle, policy: d.payload.policy }), status = 200, order = ["register", "provision", "wake"] } = {}) {
  const fetch = async (u, init) => { const d = JSON.parse(init.body); return d.type === T.provision ? new Response(JSON.stringify(provAnswer(d)), { status }) : d.type === T.register ? new Response(JSON.stringify(okReg)) : new Response(JSON.stringify(gwError(d, "permissionDenied")), { status: 200 }); };
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  for (const step of order) { const d = step === "provision" ? provision : step === "register" ? REG : WAKE_O; await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d); }
  return judgeNotAllowed({ logs: { C: Ch.log }, http: "C", provision, request: WAKE_O, gatewayDid: GW.did });
}

test("G3: refused after the provision of that handle for C alone passes; without that evidence it is open", async () => {
  assert.equal((await notAllowed()).status, "pass");
  const gaps = {
    "the provision answered 429": { status: 429 },
    "the provision refused": { provAnswer: (d) => gwError(d, "taskFailed") },
    "the provision for another handle": { provision: { ...PROV_C, payload: { handle: "h2", policy: { allowedTriggers: [C_ID.did] } } } },
    "the provision does not list C alone": { provision: { ...PROV_C, payload: { handle: "h", policy: { allowedTriggers: [C_ID.did, O_ID.did] } } } },
    "the provision is not the controller's": { provision: { ...PROV_C, issuer: O_ID.did } },
    "the wake before the provision": { order: ["wake", "provision"] },
    "no provision": { order: ["register", "wake"] },
    // loop review of 58816bc: the provision's answer reuses the registration answer's id, so G2 for it fails
    "the provision's answer id is another document's": { provAnswer: (d) => ({ ...gwAnswer(d, { handle: d.payload.handle, policy: d.payload.policy }), id: okReg.id }) },
  };
  for (const [what, f] of Object.entries(gaps)) {
    const v = await notAllowed(f);
    assert.equal(v.status, "open", `${what}: ${v.lines.join(" | ")}`);
  }
});

test("G3: a missing precondition comes first: the wake delivered while the provision did not take effect is open, not fail", async () => {
  const fetch = async (u, init) => { const d = JSON.parse(init.body); return d.type === T.provision ? new Response(JSON.stringify(gwError(d, "taskFailed")), { status: 200 }) : d.type === T.register ? new Response(JSON.stringify(okReg)) : new Response(JSON.stringify(gwAnswer(d, { status: "delivered" })), { status: 200 }); };
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  for (const d of [REG, PROV_C, WAKE_O]) await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d);
  const v = await judgeNotAllowed({ logs: { C: Ch.log }, http: "C", provision: PROV_C, request: WAKE_O, gatewayDid: GW.did });
  assert.equal(v.status, "open", v.lines.join(" | "));
});
