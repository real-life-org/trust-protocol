// wake-kit.mjs offline, with fixed keys and times: the test-bench `authentication` signer checked
// by the library's diVerify and verifyStep (independent of the kit) and by the kit's verifier,
// for did:key and did:peer:2; what the verifier refuses; and the queue id the probe predicts,
// against node:crypto over the stored qb64 text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { diVerify } from "../../lib/dist/crypto.js";
import { verifyStep } from "../../lib/dist/shared-connect.js";
import { signAuthentication, verifyProof, newDidKey, newPeer2, queueIdOf, localTransport, T } from "../wake-kit.mjs";

const M = "did:web:mediator.example";
const seed = (n) => new Uint8Array(32).fill(n);
const CREATED = "2026-12-18T10:00:00Z";
const doc = (issuer) => ({ id: "urn:uuid:00000000-0000-4000-8000-000000000001", type: T.request, issuer, recipient: M, issuedAt: CREATED, payload: { addressee: "did:key:z6Mkx", msgIds: ["a"] } });
const sign = (d, id, o = {}) => signAuthentication(d, id, { created: CREATED, ...o });
const strip = ({ proof, ...rest }) => rest;

test("did:key: an authentication proof the library's diVerify accepts, and only for its signer", async () => {
  const id = newDidKey(seed(1));
  const signed = await sign(doc(id.did), id);
  assert.equal(signed.proof.proofPurpose, "authentication");
  assert.equal(signed.proof.verificationMethod, `${id.did}#${id.did.slice(8)}`);
  assert.equal(await diVerify(signed, id.did), true);
  assert.equal(await verifyProof(signed, id.did), true);
  const other = newDidKey(seed(2));
  const forged = await sign(strip(signed), id, { key: other.edSecret });
  assert.equal(await verifyProof(await sign(strip(signed), id), id.did), true, "re-signed with the right key");
  assert.equal(await diVerify(forged, id.did), false);
  assert.equal(await verifyProof(forged, id.did), false);
});

test("did:peer:2: signed under #key-1; the library's verifyStep agrees; the wrong key is refused", async () => {
  const id = newPeer2([{ kind: "didcomm-service", address: M }], { edSecret: seed(3), xSecret: seed(4) });
  const signed = await sign(doc(id.did), id);
  assert.equal(signed.proof.verificationMethod, `${id.did}#key-1`);
  assert.equal(await verifyStep(signed), true);
  assert.equal(await verifyProof(signed, id.did), true);
  const forged = await sign(strip(signed), id, { key: seed(5) });
  assert.equal(await verifyStep(forged), false);
  assert.equal(await verifyProof(forged, id.did), false);
});

test("the signer refuses a document that already carries a proof", async () => {
  const id = newDidKey(seed(1));
  await assert.rejects(sign(await sign(doc(id.did), id), id), /already carries a proof/);
});

test("the verifier refuses another purpose, a non-z encoding, a foreign @context and a changed payload", async () => {
  const id = newDidKey(seed(1));
  const asserted = await sign(doc(id.did), id, { purpose: "assertionMethod" });
  assert.equal(await diVerify(asserted, id.did), true, "a valid proof, for another purpose");
  assert.equal(await verifyProof(asserted, id.did), false);
  assert.equal(await verifyProof(asserted, id.did, { purpose: "assertionMethod" }), true);
  const signed = await sign(doc(id.did), id);
  assert.equal(await verifyProof({ ...signed, proof: { ...signed.proof, proofValue: "x" + signed.proof.proofValue.slice(1) } }, id.did), false);
  assert.equal(await verifyProof({ ...signed, proof: { ...signed.proof, "@context": ["https://example.org"] } }, id.did), false);
  assert.equal(await verifyProof({ ...signed, payload: { ...signed.payload, msgIds: ["b"] } }, id.did), false);
  assert.equal(await verifyProof(signed, newDidKey(seed(2)).did), false, "another issuer");
});

test("the predicted queue id is SHA-256 over the base64url text of the inner bytes", async () => {
  for (const n of [1, 2, 3, 100, 4097]) {
    const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
    const text = Buffer.from(bytes).toString("base64url");
    assert.equal(await queueIdOf(bytes), createHash("sha256").update(text, "utf8").digest("hex"));
    assert.notEqual(await queueIdOf(bytes), createHash("sha256").update(bytes).digest("hex"), "not the hash of the binary bytes");
  }
});

test("the transport lets through only its origin, before any call", async () => {
  const calls = [];
  const fetch = async (u) => { calls.push(`fetch ${u}`); return { ok: true }; };
  class Socket { constructor(u) { calls.push(`ws ${u}`); } }
  const t = localTransport("127.0.0.1:7037", { fetch, WebSocket: Socket });
  await t.fetch("http://127.0.0.1:7037/mediator/v1/authenticate/challenge");
  new t.WebSocketImpl("ws://127.0.0.1:7037/mediator/v1/ws");
  assert.deepEqual(calls, ["fetch http://127.0.0.1:7037/mediator/v1/authenticate/challenge", "ws ws://127.0.0.1:7037/mediator/v1/ws"]);
  for (const u of ["http://127.0.0.1:8080/x", "http://127.0.0.2:7037/x", "https://127.0.0.1:7037/x", "http://mediator.web-of-trust.de/x", "http://127.0.0.1:7038/x", "not a url"]) {
    await assert.rejects(t.fetch(u), /is not at/, u);
  }
  for (const u of ["ws://127.0.0.1:8080/ws", "wss://127.0.0.1:7037/ws", "ws://localhost:7037/ws", "http://127.0.0.1:7037/ws"]) {
    assert.throws(() => new t.WebSocketImpl(u), /is not at/, u);
  }
  assert.equal(calls.length, 2, "no refused target reached the real transport");
});
