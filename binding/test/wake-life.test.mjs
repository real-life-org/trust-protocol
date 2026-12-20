// Part C2 of the gateway bench, offline: the readings the probe takes of the gateway (its store
// and sweep settings from its environment, its sweeps and snapshot loads from its log).
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatewaySettings, logEvents, delta } from "../wake-kit.mjs";

test("gatewaySettings: the store file and the sweep TTL the gateway was started with; defaults when unset", () => {
  assert.deepEqual(gatewaySettings(["GATEWAY_STORE_FILE=/var/lib/gateway/s.json", "GATEWAY_UNPROVISIONED_TTL_SECS=60"]), { readable: true, store: "/var/lib/gateway/s.json", ttl: 60 });
  assert.deepEqual(gatewaySettings(["A=1"]), { readable: true, store: null, ttl: 3600 });
  assert.deepEqual(gatewaySettings(["GATEWAY_UNPROVISIONED_TTL_SECS=x"]), { readable: true, store: null, ttl: null });
  assert.deepEqual(gatewaySettings(null), { readable: false, store: null, ttl: null });
});

test("logEvents: the sweeps (with how many were dropped) and snapshot loads after a time; a failed read is no events", () => {
  const read = { ok: true, lines: [
    { at: 900, text: "2026-12-20T00:00:00Z  INFO vti_push_gateway::store: swept handles that were never provisioned dropped=5 ttl_secs=60" },
    { at: 1100, text: "2026-12-20T00:00:01Z  INFO vti_push_gateway::store: swept handles that were never provisioned dropped=2 ttl_secs=60" },
    { at: 1200, text: "2026-12-20T00:00:02Z  INFO vti_push_gateway::store: gateway store loaded from snapshot handles=3 path=/x" },
    { at: 1300, text: "other" },
  ] };
  assert.deepEqual(logEvents(read, 1000), { ok: true, sweeps: [{ at: 1100, dropped: 2 }], loads: [{ at: 1200, handles: 3 }] });
  assert.deepEqual(logEvents({ ok: false, why: "gone" }, 0), { ok: false, why: "gone" });
});

test("delta: a counter that went down (the process restarted) is no difference, not measured", () => {
  const d = delta({ gateway_register_total: 3, other: 1 }, { gateway_register_total: 0, other: 2 });
  assert.match(d.notMeasured, /went down/);
});

// ── preconditions are evidence, not assumptions (astra 19) ─────────────────────────────────────
import { restartEvidence, newDidKey, newPeer2, Party, T } from "../wake-kit.mjs";
import { judgeHeld } from "../wake-judge.mjs";
import { checkAnswer } from "../wake-check.mjs";

test("restartEvidence: a restart is shown by the docker commands succeeding, a new start time, and the gateway up again", () => {
  const good = { stop: { ok: true }, start: 0, startedBefore: "t1", startedAfter: "t2", up: true };
  assert.equal(restartEvidence(good).ok, true);
  for (const [what, bad] of [["stop failed", { stop: { ok: false, why: "x" } }], ["start failed", { start: 1 }], ["the same start", { startedAfter: "t1" }], ["no start time", { startedAfter: undefined }], ["not up", { up: false }]]) {
    assert.equal(restartEvidence({ ...good, ...bad }).ok, false, what);
  }
});

const GWD = newPeer2([{ kind: "didcomm-service", address: "did:peer:2.med" }], { edSecret: new Uint8Array(32).fill(50), xSecret: new Uint8Array(32).fill(51) }).did;
const CI = newDidKey(new Uint8Array(32).fill(52));
const prov = (id, list) => ({ id, type: T.provision, issuer: CI.did, recipient: GWD, issuedAt: "2026-12-20T10:00:00Z", payload: { handle: "h", policy: { allowedTriggers: list } } });
const ans = (d, payload, extra = {}) => ({ id: `urn:uuid:a-${d.id.slice(9)}`, issuedAt: "2026-12-20T10:00:00Z", payload, threadId: d.id, type: `${d.type}#response`, issuer: GWD, recipient: d.issuer, ...extra });
const err = (d, code, message) => ({ id: `urn:uuid:e-${d.id.slice(9)}`, issuedAt: "2026-12-20T10:00:00Z", payload: { code, inResponseTo: { id: d.id, typeUri: d.type }, message, retryable: false }, threadId: d.id, type: "https://trusttasks.org/spec/trust-task-error/0.6", issuer: GWD, recipient: d.issuer });

test("checkAnswer: an unknown handle is taskFailed with the message unknown handle; a rate limit is not", async () => {
  const d = prov("urn:uuid:p9", []);
  assert.deepEqual(await checkAnswer(err(d, "taskFailed", "task failed: unknown handle"), { request: d, gatewayDid: GWD, want: { error: "taskFailed", message: "unknown handle" } }), []);
  assert.ok((await checkAnswer(err(d, "taskFailed", "task failed: rate limit exceeded; retry later"), { request: d, gatewayDid: GWD, want: { error: "taskFailed", message: "unknown handle" } })).length > 0);
});

async function held({ prepStatus = 200, prepAnswer = (d) => ans(d, { handle: "h", policy: { allowedTriggers: d.payload.policy.allowedTriggers } }), facts = [], probeAnswer = (d) => err(d, "taskFailed", "task failed: unknown handle") } = {}) {
  const prep = prov("urn:uuid:p1", [CI.did]), empty = prov("urn:uuid:p2", []), probe = prov("urn:uuid:p3", []);
  const answers = { [prep.id]: [prepAnswer, prepStatus], [empty.id]: [prepAnswer, 200], [probe.id]: [probeAnswer, 200] };
  const fetch = async (u, init) => { const d = JSON.parse(init.body); const [f, s] = answers[d.id]; return new Response(JSON.stringify(f(d)), { status: s }); };
  const C = new Party("C", CI, GWD, { origin: "127.0.0.1:8300", fetch, bodies: true });
  for (const d of [prep, empty, probe]) await C.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d);
  return judgeHeld({ logs: { C: C.log }, http: "C", probe, holds: false, before: [prep, empty], facts, gatewayDid: GWD });
}

test("judgeHeld: the probe is judged only on its preconditions: each provision before it passing G2, each fact shown", async () => {
  assert.equal((await held()).status, "pass");
  assert.equal((await held({ prepStatus: 429 })).status, "open", "a preparatory provision answered 429");
  assert.equal((await held({ facts: [{ name: "a sweep", ok: false, why: "none seen" }] })).status, "open", "no sweep shown");
  assert.equal((await held({ probeAnswer: (d) => err(d, "taskFailed", "task failed: rate limit exceeded; retry later") })).status, "fail", "taskFailed for another reason");
});

test("judgeHeld: a missing precondition comes first: no restart shown and a contradicting probe is open, not fail", async () => {
  const v = await held({ facts: [{ name: "a restart (SIGINT)", ok: false, why: "docker kill exited 1" }], probeAnswer: (d) => ans(d, { handle: "h", policy: { allowedTriggers: [] } }) });
  assert.equal(v.status, "open", v.lines.join(" | "));
});

// ── loop review of c103917: facts that are incomplete are no facts ─────────────────────────────
import { qualifyingSweep } from "../wake-kit.mjs";
test("qualifyingSweep: only a sweep after the registrations have aged past the TTL counts; an earlier, unrelated drop is ignored", () => {
  const ev = (sweeps) => ({ ok: true, sweeps, loads: [] });
  const early = { at: 10_000, dropped: 1 }, late = { at: 120_000, dropped: 2 };
  assert.deepEqual(qualifyingSweep(ev([early, late]), 1_000, 60), { ok: true, at: 120_000, why: "" });
  assert.equal(qualifyingSweep(ev([early]), 1_000, 60).ok, false, "the early drop alone");
  assert.equal(qualifyingSweep(ev([late]), 1_000, null).ok, false, "the TTL unknown");
  assert.equal(qualifyingSweep({ ok: false, why: "x" }, 1_000, 60).ok, false, "the log unreadable");
});
test("restartEvidence: without the start time before, no change is shown", () => {
  assert.equal(restartEvidence({ stop: { ok: true }, start: 0, startedBefore: undefined, startedAfter: "t2", up: true }).ok, false);
});
test("gatewaySettings: an environment that could not be read is unknown, not a gateway without a store", () => {
  assert.equal(gatewaySettings(null).readable, false);
  assert.equal(gatewaySettings(["A=1"]).readable, true);
});

// ── loop review of 72bff11 and CodeRabbit ───────────────────────────────────────────────────────
import { stopGateway } from "../wake-kit.mjs";
import { classifyAnswer } from "../wake-judge.mjs";
/** A recording stub of the docker commands: each answers from `table` by its first argument. */
const stub = (table) => { const calls = []; return { calls, run: (args) => { calls.push(args[0]); return table[args[0]] ?? { status: 0, stdout: "" }; } }; };

test("stopGateway: one checked stop; a failed kill waits for nothing, a failed wait or a container still running is no stop", () => {
  const ok = stub({ kill: { status: 0 }, wait: { status: 0, stdout: "0\n" }, inspect: { status: 0, stdout: "false\n" } });
  assert.deepEqual(stopGateway(ok.run, "gw", "SIGINT"), { ok: true, code: "0", why: "" });
  assert.deepEqual(ok.calls, ["kill", "wait", "inspect"]);
  const killFails = stub({ kill: { status: 1 } });
  assert.equal(stopGateway(killFails.run, "gw", "SIGINT").ok, false);
  assert.deepEqual(killFails.calls, ["kill"], "no wait after a failed kill");
  const killNull = stub({ kill: { status: null } });
  assert.equal(stopGateway(killNull.run, "gw", "SIGINT").ok, false, "a kill without a status is no stop");
  assert.equal(stopGateway(stub({ kill: { status: 0 }, wait: { status: 1, stdout: "" }, inspect: { status: 0, stdout: "false" } }).run, "gw", "SIGINT").ok, false, "a failed wait");
  assert.equal(stopGateway(stub({ kill: { status: 0 }, wait: { status: 0, stdout: "0" }, inspect: { status: 0, stdout: "true" } }).run, "gw", "SIGINT").ok, false, "still running");
});

test("restartEvidence: a stop is shown only by a checked stop record, never by a missing status", () => {
  const good = { stop: { ok: true }, start: 0, startedBefore: "t1", startedAfter: "t2", up: true };
  assert.equal(restartEvidence(good).ok, true);
  assert.equal(restartEvidence({ ...good, stop: { ok: false, why: "kill exited null" } }).ok, false);
  assert.equal(restartEvidence({ ...good, stop: null }).ok, false);
});

test("gatewaySettings: the TTL only as a decimal integer, as the gateway reads it", () => {
  assert.equal(gatewaySettings(["GATEWAY_UNPROVISIONED_TTL_SECS=1e2"]).ttl, null);
  assert.equal(gatewaySettings(["GATEWAY_UNPROVISIONED_TTL_SECS=0x10"]).ttl, null);
  assert.equal(gatewaySettings(["GATEWAY_UNPROVISIONED_TTL_SECS=60"]).ttl, 60);
});

test("classifyAnswer: an observation names the outcome only when G2's rule shows it; otherwise not measured", async () => {
  const d = prov("urn:uuid:c1", [CI.did]);
  const run = async (body) => {
    const fetch = async () => new Response(body, { status: 200 });
    const C = new Party("C", CI, GWD, { origin: "127.0.0.1:8300", fetch, bodies: true });
    await C.post("http://127.0.0.1:8300/trust-tasks", JSON.stringify(d), "application/json", d);
    return classifyAnswer({ logs: { C: C.log }, http: "C", request: d, gatewayDid: GWD, wants: [["held", "success"], ["not held", { error: "taskFailed", message: "unknown handle" }]] });
  };
  assert.equal(await run(JSON.stringify(ans(d, { handle: "h", policy: { allowedTriggers: [CI.did] } }))), "held");
  assert.equal(await run(JSON.stringify(err(d, "taskFailed", "task failed: unknown handle"))), "not held");
  assert.match(await run(JSON.stringify({ ...err(d, "taskFailed", "x"), payload: {} })), /^not measured/, "an answer without a code");
  assert.match(await run("not json"), /^not measured/, "not JSON");
});
