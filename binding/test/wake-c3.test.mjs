// Part C3 of the gateway bench, offline: the mapping from the gateway's store to the host file the
// rollback writes, the allowed Web Push hosts read from the gateway's environment, and a judged
// answer with an expectation of its own after shown preconditions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { storeMapping, webpushHosts, newDidKey, newPeer2, Party, T } from "../wake-kit.mjs";
import { judgeHeld } from "../wake-judge.mjs";

test("storeMapping: the host file is the gateway's store only when a mount of exactly the host directory holds it", () => {
  const mounts = [{ Source: "/h/test-gateway/state", Destination: "/var/lib/gateway" }, { Source: "/h/secrets/k", Destination: "/etc/gateway/store.key" }];
  assert.deepEqual(storeMapping(mounts, "/var/lib/gateway/gateway-store.json", "/h/test-gateway/state"), { ok: true, hostFile: "/h/test-gateway/state/gateway-store.json", why: "" });
  assert.equal(storeMapping(mounts, "/var/lib/gateway/gateway-store.json", "/elsewhere/state").ok, false, "another host directory");
  assert.equal(storeMapping([], "/var/lib/gateway/gateway-store.json", "/h/test-gateway/state").ok, false, "no mount");
  assert.equal(storeMapping(mounts, null, "/h/test-gateway/state").ok, false, "no store");
  assert.equal(storeMapping(null, "/var/lib/gateway/gateway-store.json", "/h/test-gateway/state").ok, false, "mounts not readable");
});

test("webpushHosts: the allowed Web Push hosts the gateway was started with; @default stands for the built-in list; unreadable is unknown", () => {
  assert.deepEqual(webpushHosts(["GATEWAY_WEBPUSH_ALLOWED_HOSTS=@default,push.example.org"]), ["@default", "push.example.org"]);
  assert.deepEqual(webpushHosts(["A=1"]), ["@default"]);
  assert.equal(webpushHosts(null), null);
});

test("judgeHeld: an expectation of its own (want) after shown preconditions", async () => {
  const GW = newPeer2([{ kind: "didcomm-service", address: "did:peer:2.m" }], { edSecret: new Uint8Array(32).fill(60), xSecret: new Uint8Array(32).fill(61) }).did;
  const C = newDidKey(new Uint8Array(32).fill(62));
  const reg = { id: "urn:uuid:r5", type: T.register, payload: { registration: { platform: "fcm", token: "t" }, controllerVtaDid: C.did } };
  const err = { id: "urn:uuid:e5", issuedAt: "2026-12-20T10:00:00Z", payload: { code: "taskFailed", inResponseTo: { id: reg.id, typeUri: reg.type }, message: "task failed: too many handles for this push token", retryable: false }, threadId: reg.id, type: "https://trusttasks.org/spec/trust-task-error/0.6" };
  const p = new Party("C", C, GW, { origin: "127.0.0.1:8300", fetch: async () => new Response(JSON.stringify(err)), bodies: true });
  await p.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(reg), "application/json", reg);
  const judgeIt = (want, facts = []) => judgeHeld({ logs: { C: p.log }, http: "C", probe: reg, want, facts, gatewayDid: GW });
  assert.equal((await judgeIt({ error: "taskFailed", message: "too many handles" })).status, "pass");
  assert.equal((await judgeIt("success")).status, "fail");
  assert.equal((await judgeIt("success", [{ name: "x", ok: false, why: "y" }])).status, "open");
});
