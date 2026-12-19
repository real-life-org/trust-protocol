// The gateway part of the wake bench, offline: the identity file the gateway loads, the Trust Task
// a party sends it over DIDComm through the mediator (opened as the gateway would), and the
// judgement of its effect from the parties' records: a fake socket for DIDComm, a fake gateway
// behind fetch for HTTP, the real recorder. Fixed keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { pack as didcommPack, unpack, jwk, multibase } from "@openvtc/vti-didcomm-js";
import { Party, newPeer2, newDidKey, keysOf, gatewayIdentity, docKey, T } from "../wake-kit.mjs";
import { judgeEffect } from "../wake-judge.mjs";

const seed = (n) => new Uint8Array(32).fill(n);
const ORIGIN = "127.0.0.1:7039";
const MED = newPeer2([{ kind: "didcomm-service", address: `http://${ORIGIN}/mediator/v1` }], { edSecret: seed(20), xSecret: seed(21) });
const GW = newPeer2([{ kind: "didcomm-service", address: MED.did }], { edSecret: seed(22), xSecret: seed(23) });
const C_ID = newDidKey(seed(24));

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
const pub = (id) => ({ kid: id.xKid, publicJwk: jwk.publicJwk("X25519", id.xPub) });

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
const wake = (id) => ({ id, type: T.pushWake, issuer: C_ID.did, recipient: GW.did, payload: { handle: "h", v: 1 } });
const refused = (code) => (d) => ({ id: `e-${d.id}`, type: "https://trusttasks.org/spec/trust-task-error/0.6", threadId: d.id, payload: { code } });
const delivered = (d) => ({ id: `r-${d.id}`, type: `${T.pushWake}#response`, threadId: d.id, payload: { status: "delivered" } });
async function effect({ answers = [refused("permissionDenied"), delivered], order = ["before", "provision", "after"], extra = [] } = {}) {
  const queue = [...answers];
  const fetch = async (u, init) => new Response(JSON.stringify(queue.shift()(JSON.parse(init.body))), { status: 200 });
  const Ch = new Party("C", C_ID, MED.did, { origin: "127.0.0.1:8300", fetch, bodies: true });
  const Cm = await party("C@MG", C_ID);
  const docs = { before: wake("urn:uuid:w1"), after: wake("urn:uuid:w2"), provision: { id: "urn:uuid:p", type: T.provision, issuer: C_ID.did, payload: { handle: "h", policy: { allowedTriggers: [C_ID.did] } } } };
  for (const step of [...order, ...extra]) {
    if (step === "provision") await Cm.task(GW.did, docs.provision);
    else if (step === "provision-http") await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(docs.provision), "application/json", docs.provision);
    else await Ch.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(docs[step]), "application/json", docs[step]);
  }
  return judgeEffect({ logs: { C: Ch.log, "C@MG": Cm.log }, http: "C", didcomm: "C@MG", ...docs });
}

test("effect: refused before the provision over DIDComm, delivered after it, passes", async () => {
  const v = await effect();
  assert.equal(v.status, "pass", v.lines.join(" | "));
});

test("effect: a wake delivered before the provision fails", async () => {
  const v = await effect({ answers: [delivered, delivered] });
  assert.equal(v.status, "fail", v.lines.join(" | "));
});

test("effect: without the evidence it stays open", async () => {
  const cases = {
    "still refused after": { answers: [refused("permissionDenied"), refused("permissionDenied")] },
    "the provision never written": { order: ["before", "after"] },
    "the second wake before the provision": { order: ["before", "after", "provision"] },
    "the first wake after the provision": { order: ["provision", "before", "after"] },
    "the first wake posted twice": { answers: [refused("permissionDenied"), refused("permissionDenied"), delivered], order: ["before", "before", "provision", "after"] },
    "the first wake refused for another reason": { answers: [refused("taskFailed"), delivered] },
    "an answer to another document": { answers: [(d) => refused("permissionDenied")({ ...d, id: "urn:uuid:x" }), delivered] },
    "a provision over HTTP as well": { answers: [refused("permissionDenied"), (d) => d, delivered], order: ["before", "provision-http", "provision", "after"] },
  };
  for (const [what, f] of Object.entries(cases)) {
    const v = await effect(f);
    assert.equal(v.status, "open", `${what}: ${v.lines.join(" | ")}`);
  }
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
