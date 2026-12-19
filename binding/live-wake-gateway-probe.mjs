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
import { readFileSync } from "node:fs";
import * as k from "./wake-kit.mjs";
import { judgeEffect, judgeSetIssued, judgeAnswer, judgeNotAllowed, settle, summary } from "./wake-judge.mjs";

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
  const c = { parties: {}, statements: [], notes: [], since: new Date().toISOString() };
  c.party = async (name, pid = k.newDidKey()) => (c.parties[name] = await new k.Party(name, pid, MG.did, { origin: MG.origin }).connect());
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
  const ok = (m) => m['gateway_provision_total{outcome="ok"}'] ?? 0;
  const was = ok(await gatewayMetrics());
  await Cm.task(GW.did, provision);
  // the event waited for: the gateway counting an applied provision (its metric; diagnostic, not evidence)
  const counted = await k.until(async () => ok(await gatewayMetrics()) > was, WAIT, 250);
  c.note(`the gateway counted an applied provision after C@MG wrote it: ${Boolean(counted)}`);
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

const tally = summary(judged);
say(`\n${judged.length} statements judged (${tally.pass} pass, ${tally.fail} fail, ${tally.open} open); ${observed.n} observations printed, judged by nobody; ${notRun.length} cases not run`);
if (judged.length === 0) console.error("live-wake-gateway-probe: CASES selects no case");
process.exit(tally.exit);
