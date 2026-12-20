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

// ── astra 21 ───────────────────────────────────────────────────────────────────────────────────
import { hostAllowed, openMode, withRestore } from "../wake-kit.mjs";
test("hostAllowed: as the gateway matches (lowercase, exact or *.suffix, @default the built-in list); an unknown list is unknown", () => {
  assert.equal(hostAllowed(["@default", "PUSH.EXAMPLE.ORG"], "push.example.org"), true);
  assert.equal(hostAllowed(["PUSH.NOT-LISTED.EXAMPLE"], "push.not-listed.example"), true);
  assert.equal(hostAllowed(["*.example"], "push.not-listed.example"), true);
  assert.equal(hostAllowed(["*.example"], "example"), false);
  assert.equal(hostAllowed(["@default"], "push.example.org"), false);
  assert.equal(hostAllowed(["@default"], "x.notify.windows.com"), true);
  assert.equal(hostAllowed(null, "push.example.org"), null);
});
test("openMode: shown only by a readable environment with GATEWAY_ALLOWED_CONTROLLERS exactly *", () => {
  assert.equal(openMode(["GATEWAY_ALLOWED_CONTROLLERS=*"]).ok, true);
  assert.equal(openMode(["GATEWAY_ALLOWED_CONTROLLERS=did:key:z6Mk"]).ok, false);
  assert.equal(openMode(["A=1"]).ok, false);
  assert.equal(openMode(null).ok, false);
});
test("withRestore: the restore runs also when the measurement throws, and says whether it succeeded", async () => {
  const calls = [];
  const r = await withRestore(async () => { calls.push("measure"); throw new Error("socket closed"); }, async () => { calls.push("restore"); return { ok: true }; });
  assert.deepEqual(calls, ["measure", "restore"]);
  assert.equal(r.error, "socket closed");
  assert.equal(r.restored.ok, true);
  const bad = await withRestore(async () => 1, async () => { throw new Error("stop failed"); });
  assert.equal(bad.restored.ok, false);
  assert.match(bad.restored.why, /stop failed/);
});
test("judgeHeld: preconditions posted by other parties are judged from their own records", async () => {
  const GW = newPeer2([{ kind: "didcomm-service", address: "did:peer:2.m" }], { edSecret: new Uint8Array(32).fill(70), xSecret: new Uint8Array(32).fill(71) }).did;
  const C = newDidKey(new Uint8Array(32).fill(72)), D = newDidKey(new Uint8Array(32).fill(73));
  const prov = { id: "urn:uuid:p7", type: T.provision, issuer: D.did, recipient: GW, issuedAt: "2026-12-20T10:00:00Z", payload: { handle: "h", policy: { allowedTriggers: [D.did] } } };
  const ok = { id: "urn:uuid:a7", issuedAt: "2026-12-20T10:00:00Z", payload: { handle: "h", policy: { allowedTriggers: [D.did] } }, threadId: prov.id, type: `${T.provision}#response`, issuer: GW, recipient: D.did };
  const reg = { id: "urn:uuid:r7", type: T.register, payload: { registration: { platform: "fcm", token: "t" }, controllerVtaDid: C.did } };
  const regOk = { id: "urn:uuid:ra7", issuedAt: "2026-12-20T10:00:00Z", payload: { wakeHandle: { gateway: GW, handle: "h2" } }, threadId: reg.id, type: `${T.register}#response` };
  const run = async (status) => {
    const pd = new Party("D", D, GW, { origin: "127.0.0.1:8300", fetch: async () => new Response(JSON.stringify(ok), { status }), bodies: true });
    await pd.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(prov), "application/json", prov);
    const pc = new Party("C", C, GW, { origin: "127.0.0.1:8300", fetch: async () => new Response(JSON.stringify(regOk)), bodies: true });
    await pc.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(reg), "application/json", reg);
    return judgeHeld({ logs: { C: pc.log, D: pd.log }, http: "C", probe: reg, want: "success", before: [{ doc: prov, http: "D" }], gatewayDid: GW });
  };
  assert.equal((await run(200)).status, "pass");
  assert.equal((await run(429)).status, "open", "the other party's provision answered 429");
});

// ── loop review of 09b0136 ──────────────────────────────────────────────────────────────────────
import { qualifyingSweep, replaceStore } from "../wake-kit.mjs";
test("qualifyingSweep: with a time it must not precede (the clearing), a drop after expiry but before it is not the sweep", () => {
  const ev = { ok: true, sweeps: [{ at: 2500, dropped: 1 }, { at: 4000, dropped: 1 }], loads: [] };
  assert.equal(qualifyingSweep(ev, 1000, 1, 3000).at, 4000);
  assert.equal(qualifyingSweep({ ...ev, sweeps: [{ at: 2500, dropped: 1 }] }, 1000, 1, 3000).ok, false);
});
test("replaceStore: a failed stop writes nothing and starts nothing; otherwise stop, keep, write, start in that order", async () => {
  const calls = [];
  const rec = (name, v) => (...a) => { calls.push(name); return typeof v === "function" ? v(...a) : v; };
  const failed = await replaceStore({ stop: rec("stop", { ok: false, why: "kill exited 1" }), read: rec("read", "new"), write: rec("write"), start: rec("start", async () => ({ ok: true })) }, "old");
  assert.equal(failed.ok, false);
  assert.deepEqual(calls, ["stop"]);
  calls.length = 0;
  const done = await replaceStore({ stop: rec("stop", { ok: true }), read: rec("read", "new"), write: rec("write"), start: rec("start", async () => ({ ok: true })) }, "old");
  assert.deepEqual(calls, ["stop", "read", "write", "start"]);
  assert.equal(done.kept, "new");
  assert.equal(done.ok, true);
});
test("withRestore: an exception from either observation still restores", async () => {
  for (const at of [0, 1]) {
    const calls = [];
    const r = await withRestore(async () => { calls.push("wake"); if (at === 0) throw new Error("wake failed"); calls.push("probe"); throw new Error("probe failed"); }, async () => { calls.push("restore"); return { ok: true }; });
    assert.equal(calls.at(-1), "restore", `throw at observation ${at}`);
    assert.ok(r.error);
  }
});
test("judgeHeld: a precondition with an expectation of its own (the swept handle no longer held)", async () => {
  const GW = newPeer2([{ kind: "didcomm-service", address: "did:peer:2.m" }], { edSecret: new Uint8Array(32).fill(80), xSecret: new Uint8Array(32).fill(81) }).did;
  const C = newDidKey(new Uint8Array(32).fill(82));
  const probeDoc = { id: "urn:uuid:p8", type: T.provision, issuer: C.did, recipient: GW, issuedAt: "2026-12-20T10:00:00Z", payload: { handle: "h", policy: { allowedTriggers: [] } } };
  const reg = { id: "urn:uuid:r8", type: T.register, payload: { registration: { platform: "fcm", token: "t" }, controllerVtaDid: C.did } };
  const regOk = { id: "urn:uuid:ra8", issuedAt: "2026-12-20T10:00:00Z", payload: { wakeHandle: { gateway: GW, handle: "h2" } }, threadId: reg.id, type: `${T.register}#response` };
  const run = async (probeAnswer) => {
    const answers = { [probeDoc.id]: probeAnswer, [reg.id]: regOk };
    const p = new Party("C", C, GW, { origin: "127.0.0.1:8300", fetch: async (u, i) => new Response(JSON.stringify(answers[JSON.parse(i.body).id])), bodies: true });
    for (const d of [probeDoc, reg]) await p.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d);
    return judgeHeld({ logs: { C: p.log }, http: "C", probe: reg, want: "success", before: [{ doc: probeDoc, want: { error: "taskFailed", message: "unknown handle" } }], gatewayDid: GW });
  };
  const unknown = { id: "urn:uuid:e8", issuedAt: "2026-12-20T10:00:00Z", payload: { code: "taskFailed", inResponseTo: { id: probeDoc.id, typeUri: probeDoc.type }, message: "task failed: unknown handle", retryable: false }, threadId: probeDoc.id, type: "https://trusttasks.org/spec/trust-task-error/0.6", issuer: GW, recipient: C.did };
  assert.equal((await run(unknown)).status, "pass");
  assert.equal((await run({ id: "urn:uuid:a8", issuedAt: "2026-12-20T10:00:00Z", payload: { handle: "h", policy: { allowedTriggers: [] } }, threadId: probeDoc.id, type: `${T.provision}#response`, issuer: GW, recipient: C.did })).status, "open", "the handle still held");
});
