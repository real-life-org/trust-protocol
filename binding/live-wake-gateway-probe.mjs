#!/usr/bin/env node
// live-wake-gateway-probe.mjs — part 2 of the wake bench, part A: the real push gateway
// (OpenVTC/vti-push-gateway a29632a, unchanged, echo sender) beside a local test mediator MG
// (binding/test-gateway/, binding/README.md "Waking, part 2: the gateway").
//
// Judged (wake-judge.mjs), pass, fail or open:
//   effect    the gateway is logged in at MG and receives over DIDComm: a push/provision the
//             controller C writes to the gateway's DID at MG (and sends no other way) takes
//             effect: C's wake over HTTP is refused before it and delivered after it (gw.login)
//   set       B's wake/set naming the gateway's DID and a handle it issued has one answer after
//             it: wakeCapable true                                               (gw.echo)
// Observed, with limits, judged by nobody (gw.echo): the register and provision answers over
// HTTP, and the echo sender's lines in the gateway's log after A's wake request. The echo logs
// only platform, mediator and count, never the handle, v or a document id, and reports every
// wake delivered (sender.rs): which handle a line belongs to, and what a device would receive,
// are not observable here.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID=… node live-wake-gateway-probe.mjs   (MEDIATOR_DID: MG's)
//   GATEWAY_IDENTITY=test-gateway/secrets/gateway-identity.json (default)
//   DOCKER="flatpak-spawn --host docker"   for `docker exec` / `docker logs`
//
// Every party's network ways are bound before the first contact (wake-kit localTransport): to
// 127.0.0.1:7039 (MG) for the parties at MG, to 127.0.0.1:8300 (the gateway's POST /trust-tasks)
// for the controller C, which also logs in at MG as C@MG.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import * as k from "./wake-kit.mjs";
import { judgeEffect, judgeSetIssued, judgeAnswer, judgeNotAllowed, judgeQueueId, judgeHeld, classifyAnswer, settle, summary } from "./wake-judge.mjs";
import { depositAddressing } from "../lib/dist/adapters/vti-mediator.js";
import { pack as tspPack, packRouted } from "@openvtc/vti-tsp-js";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") { console.log("live-wake-gateway-probe: skipped (set RLTP_LIVE_MEDIATOR=1)"); process.exit(0); }
const env = process.env;
const docker = (env.DOCKER ?? "docker").split(" ");
const say = (s) => console.log(s);
// only the public half of the identity file is read: the gateway's DID and the mediator it names
const identity = JSON.parse(readFileSync(env.GATEWAY_IDENTITY ?? new URL("./test-gateway/secrets/gateway-identity.json", import.meta.url), "utf8"));
if (!env.MEDIATOR_DID || identity.mediator !== env.MEDIATOR_DID) { console.error("live-wake-gateway-probe: MEDIATOR_DID must be MG's, the mediator the gateway's identity names"); process.exit(2); }
const MG = { name: "MG", did: env.MEDIATOR_DID, origin: "127.0.0.1:7039", container: "mediator-gw", redis: "mediator-gw-redis", port: 7039 };
const GW = { did: identity.did, origin: "127.0.0.1:8300", url: "http://127.0.0.1:8300/trust-tasks", container: "mediator-gw-gateway" };
const QUIET = Number(env.QUIET_MS ?? 3000), WAIT = 15000;
const T0 = k.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (s) => Buffer.byteLength(s);
say(`MG: ${MG.origin}, DID ${bytes(MG.did)} B; gateway: DID ${bytes(GW.did)} B, POST ${GW.url}`);
// the variant this run measures, from the environment MG was started with (part C1)
const inspected = spawnSync(docker[0], [...docker.slice(1), "inspect", "--format", "{{json .Config.Env}}", MG.container], { encoding: "utf8" });
let mgEnv = null;
try { mgEnv = JSON.parse(inspected.stdout); } catch { /* reported below */ }
const RELAY = k.relaySettings(mgEnv);
say(`MG relay mode: ${RELAY.mode}; trusted relay peers: ${RELAY.trusted.length ? RELAY.trusted.map((d) => (d === GW.did ? "the gateway's DID" : d.slice(0, 40))).join(", ") : "none"}${mgEnv ? "" : ` (environment not readable: ${inspected.stderr?.trim().slice(0, 80)})`}`);

const gatewayMetrics = async () => { try { return Object.fromEntries([...(await k.scrape(GW.container, 9300, "/metrics", docker)).matchAll(/^(gateway_\w+(?:\{[^}]*\})?) (\d+)/gm)].map(([, n, v]) => [n, Number(v)])); } catch (e) { return { unavailable: e.message.slice(0, 80) }; } };
const mediatorMetrics = async () => { try { return await k.metrics(MG.container, docker, MG.port); } catch (e) { return { unavailable: e.message.slice(0, 80) }; } };

const line = (party, { seq, t, at, kind, doc, message, body, ...rest }) => `      #${String(seq).padStart(4)} +${(t - T0).toFixed(0).padStart(6)} ms ${party.padEnd(2)} ${kind} ${JSON.stringify({
  ...rest, ...(doc ? { type: doc.type, threadId: doc.threadId, payload: doc.payload } : {}),
  ...(message ? { type: message.type, thid: message.thid, pthid: message.pthid, code: message.body?.code } : {}), ...(body !== undefined && kind === "http-in" ? { body } : {}) })}`;

const selected = env.CASES ? env.CASES.split(",") : null;
const judged = [], observed = { n: 0 }, notRun = [];
/** A case announces its statements before it begins; each gets a verdict, also when the case
 *  stops early (open); its records are printed either way. */
async function kase(id, title, announced, fn) {
  if (selected && !selected.some((p) => id.startsWith(p))) { notRun.push(id); return; }
  // restarts and the rollback stop and rewind the gateway: only on an explicit selection
  // (CASES=restart…) of a disposable gateway, never in an unfiltered run
  if (id.startsWith("restart.") && !selected?.some((p) => p.startsWith("restart") && id.startsWith(p))) { notRun.push(`${id} (select it explicitly)`); return; }
  const c = { parties: {}, statements: [], notes: [], since: new Date().toISOString() };
  // a party's record is never replaced: a second party under a taken name gets the next free one
  const free = (name) => { let n = name; for (let i = 2; c.parties[n]; i++) n = `${name}${i}`; return n; };
  c.party = async (name, pid = k.newDidKey()) => { const n = free(name); return (c.parties[n] = await new k.Party(n, pid, MG.did, { origin: MG.origin }).connect()); };
  c.judge = (name, run) => c.statements.push({ name, run });
  c.note = (s) => c.notes.push(s);
  const before = { med: await mediatorMetrics(), gw: await gatewayMetrics() };
  let error = null;
  try { await fn(c); } catch (e) { error = e; }
  for (const p of Object.values(c.parties)) p.close();
  const readAll = (p) => p.log.filter((e) => e.kind === "in").every((e) => p.log.filter((x) => ["tsp", "didcomm", "unopened", "error"].includes(x.kind) && x.qid === e.qid).length >= p.log.filter((x) => x.kind === "in" && x.qid === e.qid).length);
  await k.until(() => Object.values(c.parties).every(readAll), 2000, 50);
  const logs = Object.fromEntries(Object.entries(c.parties).map(([n, p]) => [n, p.log]));
  say(`\n${id}: ${title}`);
  if (error) say(`   the case did not finish: ${error.message}`);
  const reached = new Map();
  for (const s of c.statements) reached.set(s.name, await s.run(logs));
  for (const v of settle(announced, reached, error?.message)) {
    judged.push(v.status);
    say(`   ${{ pass: "✓", fail: "✗", open: "?" }[v.status]} ${v.status.toUpperCase()}  ${v.name}${v.lines.length ? ` — ${v.lines.join("; ")}` : ""}`);
  }
  say("   observed, not judged:");
  for (const n of c.notes) { observed.n++; say(`      ${n}`); }
  observed.n += 2;
  say(`      metrics of MG: ${JSON.stringify(k.delta(before.med, await mediatorMetrics()))}`);
  say(`      metrics of the gateway: ${JSON.stringify(k.delta(before.gw, await gatewayMetrics()))}`);
  const all = Object.entries(c.parties).flatMap(([n, p]) => p.log.map((e) => [n, e])).sort((a, b) => a[1].seq - b[1].seq);
  for (const [n, e] of all) { observed.n++; say(line(n, e)); }
}
const next = (p, mark, pred, ms = WAIT) => k.until(() => p.log.find((e) => e.seq > mark && pred(e)), ms);
const lastSeq = (p) => p.log.at(-1)?.seq ?? 0;
const answerOf = (id) => (e) => (e.kind === "tsp" && e.doc?.threadId === id) || (e.kind === "didcomm" && e.message?.pthid === id);
/** POST `doc` to the gateway as C; print the answer's type, thread and payload; return it parsed. */
const posting = (c, C) => async (doc) => {
  const res = await C.post(GW.url, JSON.stringify(doc), "application/json", doc);
  const text = C.log.filter((e) => e.kind === "http-in").at(-1)?.body;
  let answer = null;
  try { answer = JSON.parse(text); } catch { /* recorded as text */ }
  c.note(`${doc.type.split("/spec/")[1]} → HTTP ${res.status}: ${answer ? JSON.stringify({ type: answer.type, threadId: answer.threadId, payload: answer.payload, proof: "proof" in answer }).replace(/did:peer:[^"]+/g, "did:peer:…") : text?.slice(0, 160)}`);
  return answer;
};
const token = () => `rltp-test-${k.hex(crypto.getRandomValues(new Uint8Array(16)))}`;
/** How often MG logged refusing a forwarded message since `since` (its JSON log), or why its log could not be read. */
async function refusals(since) {
  const r = await k.readLog(MG.container, since, docker);
  return r.ok ? `${r.lines.filter((l) => l.text.includes("recipient is not accepting forwarded messages")).length}×` : `unknown, its log could not be read: ${r.why}`;
}
/** When the frame that carried `doc` was written on `p`'s socket (wall clock), if on record. */
const writtenAt = (p, doc) => { const sent = p.log.find((e) => e.kind === "sent" && e.docId === doc.id); return p.log.find((e) => e.kind === "out" && e.qid === sent?.frame)?.at; };
async function send(p, doc) { const mark = lastSeq(p); await p.send(doc); await next(p, mark, answerOf(doc.id), 5000); return doc; }

// ── B7: the gateway's identity, login and reception ──────────────────────────────────────────
const EFFECT_S = "effect: a push/provision C sends to the gateway's DID over DIDComm through MG, and by no other way, takes effect: C's wake refused before it (permissionDenied), delivered after it";
await kase("gw.login", "the gateway is logged in at MG and acts on a DIDComm message it takes from there", [EFFECT_S], async (c) => {
  const service = k.keysOf(GW.did).doc.service?.find((s) => s.type === "DIDCommMessaging");
  c.note(`the gateway's DID (${bytes(GW.did)} B) names as its DIDCommMessaging service ${JSON.stringify(service?.serviceEndpoint)?.includes(MG.did) ? "MG's DID" : JSON.stringify(service?.serviceEndpoint)?.slice(0, 80)}; MG's DID: ${bytes(MG.did)} B`);
  // the runtime network has no way out: a connection from the gateway's namespace to a
  // documentation address (192.0.2.1, TEST-NET-1, never routed) must fail at once
  const out = spawnSync(docker[0], [...docker.slice(1), "exec", GW.container, "timeout", "3", "bash", "-c", "exec 3<>/dev/tcp/192.0.2.1/80"], { encoding: "utf8" });
  c.note(`a connection from the gateway's namespace to 192.0.2.1:80: ${out.status === 0 ? "opened" : out.status === 124 ? "timed out (a route exists)" : `refused: ${(out.stderr || "").trim().split("\n").at(-1)?.slice(0, 100)}`}`);
  const acct = await k.account(MG.redis, GW.did, docker);
  c.note(`the gateway's account at MG: ${acct.state}${acct.role !== undefined ? ` (role ${acct.role}, ACLS ${acct.acls})` : ""}${acct.why ? ` (${acct.why})` : ""}`);
  const C = (c.parties.C = new k.Party("C", k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  const Cm = await c.party("C@MG", C.id);
  const post = posting(c, C);
  const register = { id: `urn:uuid:${crypto.randomUUID()}`, type: k.T.register, payload: { registration: { platform: "fcm", token: token() }, controllerVtaDid: C.id.did } };
  const reg = await post(register);
  const handle = reg?.payload?.wakeHandle?.handle;
  if (typeof handle !== "string") throw new Error("no handle in the register answer");
  const before = await k.taskDoc(k.T.pushWake, { handle, v: 1 }, C.id, GW.did);
  await post(before);
  const provision = await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: [C.id.did] } }, C.id, GW.did);
  // the event waited for: the gateway counting an applied provision (its metric; diagnostic, not
  // evidence), from a valid starting value read before the write
  const rise = await k.counterRise(gatewayMetrics, 'gateway_provision_total{outcome="ok"}');
  await Cm.task(GW.did, provision);
  const counted = rise.measured ? await k.waitFor(rise.rose, WAIT, "the gateway counting an applied provision") : { seen: false, note: rise.note };
  c.note(`the gateway counted an applied provision after C@MG wrote it: ${counted.seen ? "seen" : counted.note}`);
  const after = await k.taskDoc(k.T.pushWake, { handle, v: 1 }, C.id, GW.did);
  await post(after);
  c.judge(EFFECT_S, (logs) => judgeEffect({ logs, http: "C", didcomm: "C@MG", gatewayDid: GW.did, mediatorOrigin: MG.origin, register, provision, before, after }));
  c.note(`MG refused delivering a forwarded message (its log, since the case began): ${await refusals(c.since)}`);
  const log = await k.readLog(GW.container, "1970-01-01T00:00:00Z", docker);
  if (!log.ok) c.note(`the gateway's log could not be read: ${log.why}`);
  for (const l of (log.lines ?? []).filter((l) => / WARN /.test(l.text) && !/^\S+\s+WARN vti_push_gateway::tsp/.test(l.text))) c.note(`gateway log: ${l.text.replace(/did:peer:\S+/g, "did:peer:…").slice(0, 200)}`);
});

// ── G1, observed: register, provision, set at MG, a wake request, the echo ───────────────────
const SET_S = "set: B's wake/set naming the gateway and its handle has one answer after it, wakeCapable true";
await kase("gw.echo", "a handle registered, provisioned for MG and set at MG; A's wake request; the echo sender's lines", [SET_S], async (c) => {
  const C = (c.parties.C = new k.Party("C", k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  c.note(`controller C: did:key, ${bytes(C.id.did)} B (the gateway takes at most 512 for controllerVtaDid)`);
  const post = posting(c, C);
  const register = { id: `urn:uuid:${crypto.randomUUID()}`, type: k.T.register, payload: { registration: { platform: "fcm", token: token() }, controllerVtaDid: C.id.did } };
  const reg = await post(register);
  const handle = reg?.payload?.wakeHandle?.handle;
  if (typeof handle !== "string") throw new Error("no handle in the register answer");
  c.note(`the answer names as gateway ${reg.payload.wakeHandle.gateway === GW.did ? "the gateway's DID" : JSON.stringify(reg.payload.wakeHandle.gateway).slice(0, 80)}`);
  await post(await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: [MG.did] } }, C.id, GW.did));
  const B = await c.party("B");
  const set = await send(B, await k.taskDoc(k.T.set, { wakeHandle: { gateway: GW.did, handle } }, B.id, MG.did));
  B.close();
  c.judge(SET_S, (logs) => judgeSetIssued({ log: logs.B, logs, http: "C", register, set, gatewayDid: GW.did, mediatorDid: MG.did }));
  const A = await c.party("A");
  const dep = await A.deposit(B.id.did, "mail");
  const request = await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, A.id, MG.did);
  await send(A, request);
  // the window starts when the request's frame was written on A's socket; every echo line of the
  // case is printed, before and after it, and a log that could not be read is said so
  const at = writtenAt(A, request);
  await k.until(async () => { const r = await k.readLog(GW.container, c.since, docker); return !r.ok || r.lines.some((l) => l.text.includes("echo-sender:") && l.at >= at); }, WAIT, 250);
  await sleep(QUIET);
  for (const n of k.echoReport(await k.readLog(GW.container, c.since, docker), at, { [MG.did]: "MG's DID" })) c.note(n);
  c.note(`MG refused delivering a forwarded message (its log, since the request was written): ${Number.isFinite(at) ? await refusals(new Date(at).toISOString()) : "no window"}`);
});

// ── G2: the gateway's answers to direct POST /trust-tasks; G3: a wake from a DID not allowed ────
const G2 = (what) => `G2 ${what}: the gateway's one answer, as received, is in its answer profile`;
const G2_CASES = [G2("register"), G2("register with a malformed token (malformedRequest)"), G2("provision by the controller"), G2("provision by another DID (permissionDenied)"), G2("wake by an allowed trigger (delivered)"), G2("wake without a proof (proofRequired)")];
/** C's documents for the gateway: a registration, and signed (or unsigned) tasks to its DID. */
const regDoc = (C, token) => ({ id: `urn:uuid:${crypto.randomUUID()}`, type: k.T.register, payload: { registration: { platform: "fcm", token }, controllerVtaDid: C.id.did } });
await kase("gw.answers", "the gateway's answers to C's own requests, success and refusal, each against its answer profile", G2_CASES, async (c) => {
  const C = (c.parties.C = new k.Party("C", k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  const O = k.newDidKey(), post = posting(c, C);
  const ask = async (name, request, want) => { await post(request); c.judge(name, (logs) => judgeAnswer({ logs, http: "C", request, want, gatewayDid: GW.did })); return C.log.filter((e) => e.kind === "http-in").at(-1)?.body; };
  const reg = regDoc(C, token());
  const handle = JSON.parse(await ask(G2_CASES[0], reg, "success") ?? "null")?.payload?.wakeHandle?.handle;
  await ask(G2_CASES[1], regDoc(C, "not a token!"), { error: "malformedRequest" });
  if (typeof handle !== "string") throw new Error("no handle in the register answer");
  await ask(G2_CASES[2], await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: [C.id.did, C.id.did] } }, C.id, GW.did), "success");
  await ask(G2_CASES[3], await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: [O.did] } }, O, GW.did), { error: "permissionDenied" });
  await ask(G2_CASES[4], await k.taskDoc(k.T.pushWake, { handle, v: 1 }, C.id, GW.did), "success");
  await ask(G2_CASES[5], await k.taskDoc(k.T.pushWake, { handle, v: 1 }, C.id, GW.did, { sign: null }), { error: "proofRequired" });
});

const G3 = "G3: after the provision of the handle for C alone took effect, a validly signed direct push/wake from another DID is refused (permissionDenied), the answer in the profile";
await kase("gw.notallowed", "a handle provisioned for C alone; O, not on its allowlist, asks the gateway to wake it", [G3], async (c) => {
  const C = (c.parties.C = new k.Party("C", k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  const O = k.newDidKey(), post = posting(c, C);
  const handle = (await post(regDoc(C, token())))?.payload?.wakeHandle?.handle;
  if (typeof handle !== "string") throw new Error("no handle in the register answer");
  const provision = await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: [C.id.did] } }, C.id, GW.did);
  await post(provision);
  const request = await k.taskDoc(k.T.pushWake, { handle, v: 1 }, O, GW.did);
  await post(request);
  c.judge(G3, (logs) => judgeNotAllowed({ logs, http: "C", provision, request, gatewayDid: GW.did }));
  // observed: echo lines after O's request was written (none expected; the echo names no handle)
  const at = C.log.find((e) => e.kind === "http-out" && e.body === JSON.stringify(request))?.at;
  await sleep(QUIET);
  for (const n of k.echoReport(await k.readLog(GW.container, c.since, docker), at, { [MG.did]: "MG's DID" })) c.note(n);
});

// ── C1: the way back of the gateway's answers (B4, B4b), per variant ────────────────────────────
const RING_OUTCOMES = ["sent", "send_failed", "answered", "not_allowed", "token_unregistered"];
/** MG's ring counters, each by name (0 when not counted), and its other counters as they changed. */
const counted = (d) => d.notMeasured ? `nothing, not measured (${d.notMeasured})` : `${RING_OUTCOMES.map((o) => `${o} ${d[`ring:${o}`] ?? 0}`).join(", ")}; requests ${JSON.stringify(Object.fromEntries(Object.entries(d).filter(([n]) => n.startsWith("req:"))))}`;
/** What one ring and the answer to it did: MG's counters and B's wake record, then, after the
 *  per-addressee wait (15 s, limits.rs), what a next request from a new sender meets. */
async function ringAndNext(c, B, ringed, label) {
  const m0 = await mediatorMetrics();
  const seen = await ringed();
  c.note(`${label}: ${seen.seen ? "seen" : seen.note}`);
  await sleep(QUIET);
  const m1 = await mediatorMetrics();
  c.note(`after it, MG counted ${counted(k.delta(m0, m1))}; it logged ${await refusals(c.since)} refused forwards since the case began`);
  const rec = await k.wakeRecord(MG.redis, B.id.did, docker);
  c.note(`B's wake record at MG after the answer: ${rec.state}${rec.record ? ` (handle ${rec.record.handle?.slice(0, 8)}…, notAllowed ${rec.record.notAllowed})` : ""}${rec.why ? ` (${rec.why})` : ""}`);
  await sleep(16000);
  const A2 = await c.party("A2");
  const dep = await A2.deposit(B.id.did, "mail 2");
  const m2 = await mediatorMetrics();
  await send(A2, await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, A2.id, MG.did));
  await sleep(QUIET); // no event to wait for: whether MG rings is what is measured
  c.note(`the next request (A2, 16 s later): MG counted ${counted(k.delta(m2, await mediatorMetrics()))}`);
}
/** B at MG with handle `handle` at `gateway`, then offline. */
async function wakeableAt(c, gateway, handle) {
  const B = await c.party("B");
  await send(B, await k.taskDoc(k.T.set, { wakeHandle: { gateway, handle } }, B.id, MG.did));
  B.close();
  return B;
}
/** A deposits for B and asks MG to wake B; waits for `seen` (bounded) and says whether it came. */
async function ask(c, B, seen, what) {
  const A = await c.party("A");
  const dep = await A.deposit(B.id.did, "mail");
  await send(A, await k.taskDoc(k.T.request, { addressee: B.id.did, msgIds: [dep.predicted] }, A.id, MG.did));
  return k.waitFor(seen, WAIT, what);
}
/** The ring is asked for; the gateway's counter `name` rising from a valid start read before is
 *  the event waited for. Without a valid start the observation is not measured (the request is
 *  still sent: MG's counters are measured on their own). */
async function askCounted(c, B, name, what) {
  const rise = await k.counterRise(gatewayMetrics, name);
  if (rise.measured) return ask(c, B, rise.rose, what);
  await ask(c, B, async () => true, what);
  return { seen: false, note: rise.note };
}
const provisioned = async (c, allowed) => {
  const C = (c.parties.C = new k.Party("C", k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  const post = posting(c, C);
  const handle = (await post(regDoc(C, token())))?.payload?.wakeHandle?.handle;
  if (typeof handle !== "string") throw new Error("no handle in the register answer");
  await post(await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: allowed(C) } }, C.id, GW.did));
  return handle;
};
await kase("ret.delivered", `the gateway answers a ring delivered (MG: ${RELAY.mode})`, [], async (c) => {
  const handle = await provisioned(c, () => [MG.did]);
  const B = await wakeableAt(c, GW.did, handle);
  await ringAndNext(c, B, () => askCounted(c, B, 'gateway_wake_total{outcome="delivered"}', "the gateway counting a delivered wake"), "the gateway counting a delivered wake for the ring");
});
await kase("ret.not_allowed", `the gateway answers a ring permissionDenied: MG is not on the handle's allowlist (MG: ${RELAY.mode})`, [], async (c) => {
  const handle = await provisioned(c, (C) => [C.id.did]);
  const B = await wakeableAt(c, GW.did, handle);
  await ringAndNext(c, B, () => askCounted(c, B, 'gateway_wake_total{outcome="not_allowed"}', "the gateway counting a refused wake"), "the gateway counting a refused wake (permissionDenied) for the ring");
});
await kase("ret.token", `a marked test responder T, not the gateway, stands in as gateway and answers a ring tokenUnregistered, sent as the gateway sends (MG: ${RELAY.mode}; ${RELAY.trusted.length ? "T is not on its trusted relay list: the negative control" : "no trusted relay list set"})`, [], async (c) => {
  const Tr = await c.party("T", k.newPeer2([{ kind: "didcomm-service", address: MG.did }]));
  const B = await wakeableAt(c, Tr.id.did, `h-${crypto.randomUUID().slice(0, 8)}`);
  await ringAndNext(c, B, async () => {
    const got = await ask(c, B, () => Tr.log.some((e) => e.kind === "didcomm" && e.message?.body?.type === k.T.pushWake), "a ring at T");
    const ring = Tr.log.find((e) => e.kind === "didcomm" && e.message?.body?.type === k.T.pushWake)?.message?.body;
    if (!ring) throw new Error(`no ring reached T: ${got.note}`);
    c.note(`T received a ring for ${ring.payload?.handle} from ${ring.issuer === MG.did ? "MG" : ring.issuer?.slice(0, 40)}`);
    await Tr.forwardTask({ id: `urn:uuid:${crypto.randomUUID()}`, type: `${k.T.pushWake}#response`, threadId: ring.id, issuedAt: new Date().toISOString().slice(0, 19) + "Z", issuer: Tr.id.did, recipient: MG.did, payload: { status: "tokenUnregistered" } });
    return { seen: true };
  }, "T's tokenUnregistered written");
  const reports = Tr.log.filter((e) => e.kind === "didcomm" && e.message?.type?.includes("problem-report")).map((e) => e.message.body?.code);
  c.note(`problem reports to T: ${reports.length ? reports.join(", ") : "none"}`);
});
const QID = "queue id: an authenticated routed deposit at MG is stored under the predicted id and handed to B under it";
await kase("ret.tsp", `counter-checks of TSP relays (MG: ${RELAY.mode})`, [QID], async (c) => {
  const B = await c.party("B");
  B.close();
  const A = await c.party("A");
  const dep = await A.deposit(B.id.did, "routed mail", "routed");
  // the deposit is written on A's socket; wait (bounded) for the store to hold it before B collects
  let last = null;
  const kept = await k.waitFor(async () => { last = await k.stored(MG.redis, dep.predicted, B.id.did, docker); return last.state !== "absent"; }, WAIT, "MG storing the deposit");
  if (!kept.seen) c.note(kept.note);
  const readings = k.storeEvidence(last);
  B.peers.set(A.id.did, k.keysOf(A.id.did).edPub);
  const mark = B.log.at(-1)?.seq ?? 0;
  await B.connect();
  await k.until(() => B.log.find((e) => e.seq > mark && e.kind === "tsp" && e.from === A.id.did), WAIT);
  await sleep(QUIET);
  c.judge(QID, (logs) => judgeQueueId({ readings, log: logs.B, sender: A.id.did, recipient: B.id.did, predicted: dep.predicted }));
  // an anonymous routed TSP message posted to /inbound without a session: the trusted relay list applies to these (tsp.rs)
  const F = k.newPeer2([{ kind: "didcomm-service", address: MG.did }]);
  const Fp = (c.parties.F = new k.Party("F", F, MG.did, { origin: MG.origin }));
  const addr = depositAddressing("routed", F.did, B.id.did, MG.did);
  const inner = await tspPack(new TextEncoder().encode("anonymous routed mail"), addr.inner.sender, addr.inner.receiver, { senderSigningKey: F.edSecret, receiverEncryptionKey: B.id.xPub });
  const outer = (await packRouted(inner.bytes, [...addr.outer.route], addr.outer.sender, addr.outer.receiver, { senderSigningKey: F.edSecret, receiverEncryptionKey: k.keysOf(MG.did).xPub })).bytes;
  const res = await Fp.post(`${B.auth.mediator.restEndpoint}/inbound`, outer, "application/octet-stream", { id: "urn:uuid:anonymous-routed", type: "tsp/routed" });
  const held = await k.stored(MG.redis, await k.queueIdOf(inner.bytes), B.id.did, docker);
  c.note(`F's anonymous routed message to B via MG: HTTP ${res.status}; stored for B: ${held.state}${held.why ? ` (${held.why})` : ""}`);
});

// ── C2: the life of a registration (B1), restarts of the gateway (B3), and the counter-flows (B3b) ─
const gwInspect = spawnSync(docker[0], [...docker.slice(1), "inspect", "--format", "{{json .Config.Env}}", GW.container], { encoding: "utf8" });
let gwEnv = null;
try { gwEnv = JSON.parse(gwInspect.stdout); } catch { /* reported below */ }
const GWSET = k.gatewaySettings(gwEnv);
say(`gateway store: ${GWSET.store ?? "none (in memory)"}; unprovisioned TTL ${GWSET.ttl ?? "unknown"} s`);
const dk = (...args) => spawnSync(docker[0], [...docker.slice(1), ...args], { encoding: "utf8" });
/** docker commands for stopGateway: arguments and spawn options (a bounded wait). */
const run = (args, opts = {}) => spawnSync(docker[0], [...docker.slice(1), ...args], { encoding: "utf8", ...opts });
/** C, a controller over HTTP, with its own handles: register, provision, and the existence probe
 *  (a provision with the list the handle should hold: unchanged it spends nothing and is answered
 *  with the handle; a handle the gateway does not hold is answered taskFailed). */
function controller(c, name = "C") {
  const C = (c.parties[name] = new k.Party(name, k.newDidKey(), MG.did, { origin: GW.origin, bodies: true }));
  const post = posting(c, C);
  return {
    C,
    registered: new Map(), // handle → the registration that issued it
    async register() { const doc = regDoc(C, token()); const h = (await post(doc))?.payload?.wakeHandle?.handle; if (typeof h !== "string") throw new Error("no handle in the register answer"); this.registered.set(h, doc); return h; },
    provision: async (handle, list) => { const doc = await k.taskDoc(k.T.provision, { handle, policy: { allowedTriggers: list } }, C.id, GW.did); await post(doc); return doc; },
    wake: async (handle) => { const doc = await k.taskDoc(k.T.pushWake, { handle, v: 1 }, C.id, GW.did); await post(doc); return doc; },
  };
}
/** Stop the gateway with `signal` and start it again; when it is up, what it loaded. */
/** Stop the gateway with `signal` (or not, when it is already stopped) and start it again. Returns
 *  the restart as a recorded fact (restartEvidence) and the time of the stop. */
async function restartGateway(c, signal, { stop: earlier, startedBefore: before } = {}) {
  const startedAt = () => dk("inspect", "--format", "{{.State.StartedAt}}", GW.container).stdout.trim() || undefined;
  const startedBefore = before ?? startedAt();
  const at = Date.now();
  // the one checked stop, or the record of the checked stop made before (the rollback)
  const stop = earlier ?? k.stopGateway(run, GW.container, signal);
  if (!stop.ok) { // not shown stopped: nothing started, no restart shown
    const fact = { name: `a restart (${signal})`, ...k.restartEvidence({ stop, start: null, startedBefore, startedAfter: startedBefore, up: false }) };
    c.note(`gateway not stopped by ${signal}: ${fact.why}`);
    return { fact, at };
  }
  const code = stop.code;
  const start = dk("start", GW.container).status;
  const up = await k.waitFor(async () => { const r = await k.readLog(GW.container, new Date(at).toISOString(), docker); return r.ok && r.lines.some((l) => l.text.includes("vti-push-gateway up")); }, WAIT, "the gateway up again");
  const ev = k.logEvents(await k.readLog(GW.container, new Date(at).toISOString(), docker), at);
  const fact = { name: `a restart (${signal})`, ...k.restartEvidence({ stop, start, startedBefore, startedAfter: startedAt(), up: up.seen }) };
  c.note(`gateway stopped by ${signal} (exit ${code || "unknown"}), started: ${up.seen ? "up" : up.note}; restart shown: ${fact.ok || fact.why}; ${ev.ok ? (ev.loads.length ? `loaded ${ev.loads.map((l) => l.handles).join(", ")} handles from its snapshot` : "no snapshot loaded") : `log not readable: ${ev.why}`}`);
  await sleep(QUIET); // its mediator listener logs in after "up"; the ring waits in its queue meanwhile
  return { fact, at };
}
const HOLDS = (what) => `${what}: the gateway answers the existence probe (a provision with its list unchanged) as for a handle it holds`;
const GONE = (what) => `${what}: the gateway answers the existence probe taskFailed with "unknown handle", as for a handle it does not hold`;
/** The existence probe, judged on its preconditions (judgeHeld): the documents it rests on and
 *  the facts recorded (a sweep, a restart, a time). */
const probe = async (c, ctl, name, handle, list, holds, { before = [], facts = [] } = {}) => {
  const doc = await ctl.provision(handle, list);
  const pre = [ctl.registered.get(handle), ...before].filter(Boolean);
  c.judge(name, (logs) => judgeHeld({ logs, http: "C", probe: doc, holds, before: pre, facts, gatewayDid: GW.did }));
};
/** A G2 verdict on a document C posted, for a note (an observation resting on it says so). */
const g2 = async (ctl, doc) => (await judgeAnswer({ logs: { C: ctl.C.log }, http: "C", request: doc, want: "success", gatewayDid: GW.did })).status;

const B1_S = [GONE("B1 never provisioned, after a sweep"), GONE("B1 provisioned, then emptied, after a sweep"), HOLDS("B1 provisioned, after a sweep"), HOLDS("B1 provisioned, after one more sweep period")];
await kase("life.sweep", `three handles registered together: never provisioned, emptied, provisioned; the sweep (TTL ${GWSET.ttl} s, every 60 s)`, B1_S, async (c) => {
  const ctl = controller(c);
  const t0 = Date.now();
  const [h0, he, hp] = [await ctl.register(), await ctl.register(), await ctl.register()];
  const registeredAt = Date.now(); // the three are older than the TTL from registeredAt + TTL on
  const pe1 = await ctl.provision(he, [MG.did]);
  const pe2 = await ctl.provision(he, []);
  const pp = await ctl.provision(hp, [MG.did]);
  const prepared = Date.now();
  // the sweep that counts: one that dropped handles after these registrations aged past the TTL
  // (an earlier drop, of another run's handles, is not it); with an unknown TTL there is none
  const read = async () => k.qualifyingSweep(k.logEvents(await k.readLog(GW.container, new Date(t0).toISOString(), docker), t0), registeredAt, GWSET.ttl);
  const swept = GWSET.ttl ? await k.waitFor(async () => { const q = await read(); return q.ok ? q : null; }, (GWSET.ttl + 130) * 1000, "a sweep after the registrations aged past the TTL") : { seen: false, note: "the TTL is unknown" };
  const sweptAt = swept.value?.at;
  c.note(swept.seen ? `the qualifying sweep: +${Math.round((sweptAt - t0) / 1000)} s after the registrations began` : swept.note);
  const sweep = { name: "a sweep after the registrations aged past the TTL, after the preparations", ok: swept.seen && sweptAt >= prepared, why: swept.seen ? "it came before the preparations ended" : swept.note };
  await probe(c, ctl, B1_S[0], h0, [], false, { facts: [sweep] });
  await probe(c, ctl, B1_S[1], he, [], false, { before: [pe1, pe2], facts: [sweep] });
  await probe(c, ctl, B1_S[2], hp, [MG.did], true, { before: [pp], facts: [sweep] });
  // what MG does with a swept handle: wake/set and the next request
  const B = await wakeableAt(c, GW.did, h0);
  c.note(`MG's wake record for B, set to the swept handle: ${(await k.wakeRecord(MG.redis, B.id.did, docker)).state}`);
  await ringAndNext(c, B, () => askCounted(c, B, 'gateway_wake_total{outcome="unknown_handle"}', "the gateway counting a wake for a handle it does not hold"), "the gateway counting the ring for the swept handle as unknown");
  if (sweptAt) await sleep(Math.max(0, 61000 - (Date.now() - sweptAt)));
  const later = { name: "61 s after the sweep", ok: Boolean(sweptAt) && Date.now() - sweptAt >= 61000, why: sweptAt ? "too early" : "no sweep seen" };
  await probe(c, ctl, B1_S[3], hp, [MG.did], true, { before: [pp], facts: [sweep, later] });
});

const UNKNOWN = { error: "taskFailed", message: "unknown handle" };
/** An observation's outcome by G2's rule (classifyAnswer), or "not measured". */
const classify = (ctl, doc, wants) => classifyAnswer({ logs: { [ctl.C.name]: ctl.C.log }, http: ctl.C.name, request: doc, gatewayDid: GW.did, wants });
const B3_NO = GONE("B3 a provisioned handle after a clean restart without a store");
const B3_ST = [HOLDS("B3 a provisioned handle after a clean restart (SIGINT) with the store"), HOLDS("B3 a provisioned handle written 2 s before a crash (SIGKILL), with the store")];
if (!GWSET.readable) await kase("restart.unknown", "the gateway's store mode could not be read: no restart", [B3_NO], async () => { throw new Error(`the gateway's environment is not readable: ${gwInspect.stderr?.trim().slice(0, 100)}`); });
else if (!GWSET.store) await kase("restart.nostore", "a handle set at MG; the gateway restarted cleanly without a store; MG rings it", [B3_NO], async (c) => {
  const ctl = controller(c);
  const h = await ctl.register();
  const p = await ctl.provision(h, [MG.did]);
  const B = await wakeableAt(c, GW.did, h);
  const r = await restartGateway(c, "SIGINT");
  await probe(c, ctl, B3_NO, h, [MG.did], false, { before: [p], facts: [r.fact] });
  const rec = await k.wakeRecord(MG.redis, B.id.did, docker);
  c.note(`MG's wake record for B after the restart: ${rec.state}${rec.record ? `, the same handle ${rec.record.handle === h}` : ""}`);
  await ringAndNext(c, B, () => askCounted(c, B, 'gateway_wake_total{outcome="unknown_handle"}', "the gateway counting a wake for a handle it does not hold"), "the gateway counting the ring as unknown handle (taskFailed)");
});
else await kase("restart.store", "the gateway with its store: clean restart, crash, crash right after a write", B3_ST, async (c) => {
  const ctl = controller(c);
  const h = await ctl.register();
  const p = await ctl.provision(h, [MG.did]);
  const r1 = await restartGateway(c, "SIGINT");
  await probe(c, ctl, B3_ST[0], h, [MG.did], true, { before: [p], facts: [r1.fact] });
  const hc = await ctl.register();
  const pc = await ctl.provision(hc, [MG.did]);
  const written = Date.now();
  await sleep(2000); // the snapshot is written at most once a second (GATEWAY_SNAPSHOT_FLUSH_MS)
  const r2 = await restartGateway(c, "SIGKILL");
  await probe(c, ctl, B3_ST[1], hc, [MG.did], true, { before: [pc], facts: [r2.fact, { name: "2 s between the provision and the crash", ok: r2.at - written >= 2000, why: `${r2.at - written} ms` }] });
  const hq = await ctl.register();
  await ctl.provision(hq, [MG.did]);
  await restartGateway(c, "SIGKILL"); // at once: observed
  const q = await ctl.provision(hq, [MG.did]);
  c.note(`a handle provisioned just before a crash, by G2's rule: ${await classify(ctl, q, [["held", "success"], ["not held (unknown handle)", UNKNOWN]])}`);
});

if (GWSET.readable && GWSET.store) await kase("restart.rollback", "an older snapshot put back (B3b), on a disposable gateway: the store's host file shown, one checked stop, the old file, a start, the allowlist read by a wake; then the newer snapshot put back the same way", [], async (c) => {
  // the file written must be the store the container uses: a mount of exactly this directory
  let mounts = null;
  try { mounts = JSON.parse(dk("inspect", "--format", "{{json .Mounts}}", GW.container).stdout); } catch { /* unreadable */ }
  const map = k.storeMapping(mounts, GWSET.store, realpathSync(new URL("./test-gateway/state/", import.meta.url).pathname));
  if (!map.ok) { c.note(`the older snapshot: not measured, the host file is not shown to be the gateway's store (${map.why}); nothing written`); return; }
  const file = map.hostFile;
  const ctl = controller(c);
  const h = await ctl.register();
  await ctl.provision(h, [MG.did]);
  await sleep(2000); // flushed at most once a second
  const old = readFileSync(file);
  await ctl.provision(h, [ctl.C.id.did]);
  const h2 = await ctl.register();
  const startedAt = () => dk("inspect", "--format", "{{.State.StartedAt}}", GW.container).stdout.trim() || undefined;
  /** One checked stop; then the store as it is (the newer registry, complete after the clean
   *  stop) is kept, `bytes` written, the gateway started: the kept bytes, or why nothing was written. */
  const swap = async (bytes, label) => {
    let startedBefore;
    const r = await k.replaceStore({
      stop: () => { startedBefore = startedAt(); return k.stopGateway(run, GW.container, "SIGINT"); },
      read: () => readFileSync(file),
      write: (b) => writeFileSync(file, b, { mode: 0o600 }),
      start: async (stop) => { const x = await restartGateway(c, "SIGINT", { stop, startedBefore }); return { ok: x.fact.ok, why: x.fact.why }; },
    }, bytes);
    return r.ok ? r : { ...r, why: `${label}: ${r.why}` };
  };
  const back = await swap(old, "the older snapshot");
  if (!back.ok) {
    c.note(`${back.why}; not measured`);
    if (back.kept) c.note(`WARNING: the older snapshot was written; this gateway may hold the older registry: take it down (docker compose down -v)`);
    return;
  }
  const kept = back.kept;
  // the measurement, and in any case after it the newer snapshot put back (withRestore)
  const { error, restored } = await k.withRestore(async () => {
    // the policy read without writing: C's wake is allowed only by the newer allowlist
    c.note(`C's wake for h after the older snapshot, by G2's rule: ${await classify(ctl, await ctl.wake(h), [["refused permissionDenied (the older allowlist)", { error: "permissionDenied" }], ["delivered (the newer allowlist)", "success"]])}`);
    c.note(`the handle registered after the snapshot, by G2's rule: ${await classify(ctl, await ctl.provision(h2, []), [["held", "success"], ["not held (unknown handle)", UNKNOWN]])}`);
  }, () => swap(kept, "putting the newer snapshot back"));
  if (error) c.note(`the measurement after the older snapshot stopped: ${error}`);
  c.note(restored.ok ? "the newer snapshot is put back: checked stop, written, restart shown" : `WARNING: the newer snapshot could NOT be put back (${restored.why}); this gateway now holds the older registry: take it down (docker compose down -v, then remove test-gateway/state/gateway-store.json)`);
});

await kase("life.flows", "counter-flows to E4/E5: an unknown handle set at MG; the allowlist restored without a new set; a late set after the clear", [], async (c) => {
  const ctl = controller(c);
  const Bu = await wakeableAt(c, GW.did, `never-issued-${crypto.randomUUID().slice(0, 8)}`);
  const ru = await k.wakeRecord(MG.redis, Bu.id.did, docker);
  c.note(`a handle the gateway never issued, set at MG: wake record ${ru.state} (the set's answer is in B's record above)`);
  const h = await ctl.register();
  await ctl.provision(h, [ctl.C.id.did]);
  const B = await wakeableAt(c, GW.did, h);
  await ringAndNext(c, B, async () => {
    const r = await askCounted(c, B, 'gateway_wake_total{outcome="not_allowed"}', "the gateway counting a refused wake");
    const restored = await ctl.provision(h, [MG.did]); // the allowlist restored at the gateway, no new wake/set
    c.note(`the restoring provision, by G2's rule: ${await g2(ctl, restored)}`);
    return r;
  }, "refused while MG was not allowed; then the allowlist restored at the gateway");
  // a late set after the clear: the set signed first, the clear sent, then the earlier set
  const late = await k.taskDoc(k.T.set, { wakeHandle: { gateway: GW.did, handle: h } }, B.id, MG.did);
  await B.connect();
  await send(B, await k.taskDoc(k.T.set, {}, B.id, MG.did));
  const cleared = await k.wakeRecord(MG.redis, B.id.did, docker);
  await send(B, late);
  const after = await k.wakeRecord(MG.redis, B.id.did, docker);
  B.close();
  c.note(`a late set after the clear: record after the clear ${cleared.state}, after the late set ${after.state}${after.record ? ` (the same handle ${after.record.handle === h})` : ""}`);
});

await kase("life.d3", "D3: an installation with one handle on three accounts deregisters (each account cleared, the handle emptied); another is interrupted after the first account", [], async (c) => {
  for (const [label, full] of [["full", true], ["interrupted", false]]) {
    const ctl = controller(c, `C-${label}`);
    const h = await ctl.register();
    await ctl.provision(h, [MG.did]);
    const Bs = [];
    for (let i = 0; i < 3; i++) Bs.push(await wakeableAt(c, GW.did, h));
    for (const [i, B] of Bs.entries()) {
      if (!full && i > 0) break;
      await B.connect();
      await send(B, await k.taskDoc(k.T.set, {}, B.id, MG.did));
      B.close();
    }
    if (full) c.note(`${label}: the emptying provision, by G2's rule: ${await g2(ctl, await ctl.provision(h, []))}`);
    const recs = [];
    for (const B of Bs) recs.push((await k.wakeRecord(MG.redis, B.id.did, docker)).state);
    c.note(`${label}: MG's wake records of the three accounts: ${recs.join(", ")}`);
    const m0 = await mediatorMetrics();
    await ask(c, Bs[1], async () => true, "-");
    await sleep(QUIET);
    c.note(`${label}: a request for the second account: MG counted ${counted(k.delta(m0, await mediatorMetrics()))}`);
  }
});

// ── C3: channel change (B2), open mode (B5), four handles per channel (B5b), Web Push hosts (B6) ─
const WPHOSTS = k.webpushHosts(gwEnv);
say(`gateway Web Push hosts: ${WPHOSTS ? WPHOSTS.join(", ") : "unknown (environment not readable)"}`);
/** A judged statement about a registration or request posted by C: its own expectation, after its
 *  preconditions (judgeHeld with want). */
const expect = (c, ctl, name, doc, want, { before = [], facts = [] } = {}) => c.judge(name, (logs) => judgeHeld({ logs, http: ctl.C.name, probe: doc, want, before, facts, gatewayDid: GW.did }));
const regWith = async (c, ctl, registration) => { const doc = { id: `urn:uuid:${crypto.randomUUID()}`, type: k.T.register, payload: { registration, controllerVtaDid: ctl.C.id.did } }; const a = await posting(c, ctl.C)(doc); return { doc, handle: a?.payload?.wakeHandle?.handle }; };

await kase("chan.rotate", "B2: a channel change: a new token, a new handle set at MG; what stays of the old handle at the gateway and at MG; and one change interrupted before MG", [], async (c) => {
  const ctl = controller(c);
  const h1 = await ctl.register();
  await ctl.provision(h1, [MG.did]);
  const B = await wakeableAt(c, GW.did, h1);
  const h2 = await ctl.register(); // the new token: another registration under the same controller
  await ctl.provision(h2, [MG.did]);
  await B.connect();
  await send(B, await k.taskDoc(k.T.set, { wakeHandle: { gateway: GW.did, handle: h2 } }, B.id, MG.did));
  B.close();
  const rec = await k.wakeRecord(MG.redis, B.id.did, docker);
  c.note(`MG's wake record after the change: ${rec.state}${rec.record ? `, the new handle ${rec.record.handle === h2}, the old one ${rec.record.handle === h1}` : ""}`);
  c.note(`the old handle at the gateway after the change, by G2's rule: ${await classify(ctl, await ctl.provision(h1, [MG.did]), [["still held (provisioned)", "success"], ["not held (unknown handle)", UNKNOWN]])}`);
  // interrupted: the new handle registered and provisioned, MG not told; MG rings the old one
  const Bi = await wakeableAt(c, GW.did, h1);
  await ringAndNext(c, Bi, () => askCounted(c, Bi, 'gateway_wake_total{outcome="delivered"}', "the gateway counting a delivered wake"), "interrupted change: MG rings the old handle, the gateway delivers it");
});

const B5_S = [`B5 a foreign controller's registration (open mode): answered with a handle`, `B5 its provision of its own handle with itself as trigger: answered`, `B5 its wake: delivered`];
await kase("open.foreign", "B5: open mode: the startup warning and the limits the gateway reports; a foreign controller F registers, provisions itself and wakes", B5_S, async (c) => {
  const log = await k.readLog(GW.container, "1970-01-01T00:00:00Z", docker);
  if (!log.ok) c.note(`the gateway's log could not be read: ${log.why}`);
  for (const l of (log.lines ?? []).filter((l) => /OPEN MODE|handle registry limits|rate limits/.test(l.text))) c.note(`gateway log: ${l.text.replace(/did:peer:\S+/g, "did:peer:…").slice(0, 220)}`);
  const open = { name: "the gateway in open mode (GATEWAY_ALLOWED_CONTROLLERS=*)", ...k.openMode(gwEnv) };
  const F = controller(c, "F");
  const r = await regWith(c, F, { platform: "fcm", token: token() });
  expect(c, F, B5_S[0], r.doc, "success", { facts: [open] });
  if (typeof r.handle !== "string") throw new Error("no handle for F");
  const pv = await F.provision(r.handle, [F.C.id.did]);
  expect(c, F, B5_S[1], pv, "success", { before: [r.doc], facts: [open] });
  expect(c, F, B5_S[2], await F.wake(r.handle), "success", { before: [r.doc, pv], facts: [open] });
});

const B5B_S = ["B5b a fifth handle on one push token (two controllers hold four) is refused: taskFailed, too many handles for this push token", "B5b after one of the four was emptied and swept, a new registration on the token is answered with a handle"];
await kase("limit.token", `B5b: four handles per push token, across controllers; a fifth; one emptied; the sweep (TTL ${GWSET.ttl} s)`, B5B_S, async (c) => {
  const T1 = token(), C1 = controller(c, "C"), C2 = controller(c, "C2"), C3 = controller(c, "C3");
  const t0 = Date.now();
  const regs = [];
  for (const ctl of [C1, C1, C2, C2]) regs.push({ ctl, ...(await regWith(c, ctl, { platform: "fcm", token: T1 })) });
  const registeredAt = Date.now();
  if (regs.some((x) => typeof x.handle !== "string")) throw new Error("not all four registrations gave a handle");
  const provs = [];
  for (const x of regs.slice(0, 3)) provs.push(await x.ctl.provision(x.handle, [MG.did]));
  const fifth = await regWith(c, C3, { platform: "fcm", token: T1 });
  const four = regs.map((x) => ({ doc: x.doc, http: x.ctl.C.name }));
  const distinct = { name: "four distinct handles", ok: new Set(regs.map((x) => x.handle)).size === 4, why: "handles repeat" };
  expect(c, C3, B5B_S[0], fifth.doc, { error: "taskFailed", message: "too many handles for this push token" }, { before: four, facts: [distinct] });
  const e1 = await C2.provision(regs[3].handle, [MG.did]);
  const e2 = await C2.provision(regs[3].handle, []);
  const clearedAt = Date.now(); // the sweep that counts comes after the expiry and after this
  const early = await regWith(c, C3, { platform: "fcm", token: T1 });
  c.note(`a registration on the token after one was emptied, before the sweep, by G2's rule: ${await classify(C3, early.doc, [["answered with a handle", "success"], ["refused: too many handles", { error: "taskFailed", message: "too many handles for this push token" }]])}`);
  const read = async () => k.qualifyingSweep(k.logEvents(await k.readLog(GW.container, new Date(t0).toISOString(), docker), t0), registeredAt, GWSET.ttl, clearedAt);
  const swept = GWSET.ttl ? await k.waitFor(async () => { const q = await read(); return q.ok ? q : null; }, (GWSET.ttl + 130) * 1000, "a sweep after the registrations aged past the TTL") : { seen: false, note: "the TTL is unknown" };
  // the emptied handle itself is gone: its existence probe is a precondition, expected unknown
  const gone = await C2.provision(regs[3].handle, []);
  const after = await regWith(c, C3, { platform: "fcm", token: T1 });
  const prepared = [...four, ...provs.map((d, i) => ({ doc: d, http: regs[i].ctl.C.name })), { doc: e1, http: C2.C.name }, { doc: e2, http: C2.C.name }, { doc: gone, http: C2.C.name, want: UNKNOWN }];
  expect(c, C3, B5B_S[1], after.doc, "success", { before: prepared, facts: [distinct, { name: "a sweep after the expiry and the emptying", ok: swept.seen, why: swept.note }] });
  c.note(`the first four: registrations, by G2's rule: ${(await Promise.all(regs.map((x) => classify(x.ctl, x.doc, [["handle", "success"]])))).join(", ")}; provisions: ${(await Promise.all(provs.map((d, i) => classify(regs[i].ctl, d, [["ok", "success"]])))).join(", ")}; emptying: ${await classify(C2, e1, [["ok", "success"]])}, ${await classify(C2, e2, [["ok", "success"]])}`);
});

const B6_S = ["B6 a Web Push subscription at an allowed synthetic host (push.example.org, P-256 key and auth) is answered with a handle", "B6 a subscription at a host not on the list is refused: malformedRequest", "B6 a subscription URL without keys is refused: malformedRequest"];
await kase("hosts.webpush", "B6: Web Push registrations: an allowed synthetic host, a host not allowed, a URL without keys; no push is sent (echo sender)", B6_S, async (c) => {
  const ctl = controller(c);
  const { createECDH, randomBytes } = await import("node:crypto");
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const keys = { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  // matched as the gateway matches its list (hostAllowed); an unknown list is no precondition
  const allowed = { name: "push.example.org is on the gateway's list", ok: k.hostAllowed(WPHOSTS, "push.example.org") === true, why: `the list is ${WPHOSTS ? WPHOSTS.join(",") : "unknown"}` };
  const notListed = { name: "push.not-listed.example is not on the gateway's list", ok: k.hostAllowed(WPHOSTS, "push.not-listed.example") === false, why: `the list is ${WPHOSTS ? WPHOSTS.join(",") : "unknown"}` };
  const a = await regWith(c, ctl, { platform: "webpush", endpoint: "https://push.example.org/x", keys });
  expect(c, ctl, B6_S[0], a.doc, "success", { facts: [allowed] });
  const b = await regWith(c, ctl, { platform: "webpush", endpoint: "https://push.not-listed.example/x", keys });
  expect(c, ctl, B6_S[1], b.doc, { error: "malformedRequest" }, { facts: [notListed] });
  const u = await regWith(c, ctl, { platform: "webpush", endpoint: "https://push.example.org/x" });
  expect(c, ctl, B6_S[2], u.doc, { error: "malformedRequest" });
  if (typeof a.handle === "string") {
    const pv = await ctl.provision(a.handle, [ctl.C.id.did]);
    c.note(`a wake for the Web Push handle (the echo sender, no push sent), by G2's rule: ${await classify(ctl, await ctl.wake(a.handle), [["delivered", "success"]])} (provision: ${await classify(ctl, pv, [["ok", "success"]])})`);
  }
});

const tally = summary(judged);
say(`\n${judged.length} statements judged (${tally.pass} pass, ${tally.fail} fail, ${tally.open} open); ${observed.n} observations printed, judged by nobody; ${notRun.length} cases not run`);
if (judged.length === 0) console.error("live-wake-gateway-probe: CASES selects no case");
process.exit(tally.exit);
