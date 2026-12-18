// wake-kit.mjs offline: the test-bench `authentication` signer checked by the library's diVerify
// (independent of the kit) and by the kit's own verifier, for did:key and did:peer:2; and the
// queue id the probe predicts, against node:crypto over the stored qb64 text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { diVerify } from "../../lib/dist/crypto.js";
import { signAuthentication, verifyProof, newDidKey, newPeer2, queueIdOf, taskDoc, T } from "../wake-kit.mjs";

const M = "did:web:mediator.example";

test("the signer writes an authentication proof that the library's diVerify accepts (did:key)", async () => {
  const id = newDidKey();
  const doc = await taskDoc(T.request, { addressee: "did:key:z6Mkx", msgIds: ["a"] }, id, M);
  assert.equal(doc.proof.proofPurpose, "authentication");
  assert.equal(doc.proof.verificationMethod, `${id.did}#${id.did.slice(8)}`);
  assert.equal(await diVerify(doc, id.did), true);
  assert.equal(await verifyProof(doc, id.did), true);
  const changed = { ...doc, payload: { ...doc.payload, msgIds: ["b"] } };
  assert.equal(await diVerify(changed, id.did), false);
  assert.equal(await verifyProof(changed, id.did), false);
  assert.equal(await verifyProof(doc, newDidKey().did), false, "another issuer");
});

test("the purpose is part of the signed configuration", async () => {
  const id = newDidKey();
  const doc = await taskDoc(T.set, {}, id, M);
  const relabelled = { ...doc, proof: { ...doc.proof, proofPurpose: "assertionMethod" } };
  assert.equal(await diVerify(relabelled, id.did), false);
  const asserted = await taskDoc(T.set, {}, id, M, { sign: { purpose: "assertionMethod" } });
  assert.equal(asserted.proof.proofPurpose, "assertionMethod");
  assert.equal(await diVerify(asserted, id.did), true);
});

test("did:peer:2: signed under #key-1, the Ed25519 key it lists for authentication", async () => {
  const id = newPeer2([{ kind: "didcomm-service", address: M }]);
  const doc = await taskDoc(T.set, {}, id, M);
  assert.equal(doc.proof.verificationMethod, `${id.did}#key-1`);
  assert.equal(await verifyProof(doc, id.did), true);
  const other = newPeer2();
  assert.equal(await verifyProof(await signAuthentication(doc, other, { vm: `${id.did}#key-1` }), id.did), false);
});

test("the predicted queue id is SHA-256 over the base64url text of the inner bytes", async () => {
  for (const n of [1, 2, 3, 100, 4097]) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    const text = Buffer.from(bytes).toString("base64url");
    assert.equal(await queueIdOf(bytes), createHash("sha256").update(text, "utf8").digest("hex"));
    assert.notEqual(await queueIdOf(bytes), createHash("sha256").update(bytes).digest("hex"), "not the hash of the binary bytes");
  }
});
