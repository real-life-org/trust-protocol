// Part C2 of the gateway bench, offline: the readings the probe takes of the gateway (its store
// and sweep settings from its environment, its sweeps and snapshot loads from its log).
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatewaySettings, logEvents, delta } from "../wake-kit.mjs";

test("gatewaySettings: the store file and the sweep TTL the gateway was started with; defaults when unset", () => {
  assert.deepEqual(gatewaySettings(["GATEWAY_STORE_FILE=/var/lib/gateway/s.json", "GATEWAY_UNPROVISIONED_TTL_SECS=60"]), { store: "/var/lib/gateway/s.json", ttl: 60 });
  assert.deepEqual(gatewaySettings(["A=1"]), { store: null, ttl: 3600 });
  assert.deepEqual(gatewaySettings(null), { store: null, ttl: null });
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
