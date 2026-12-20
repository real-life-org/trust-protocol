// wake-check.mjs — the one document checker of the wake test bench (dev only).
//
// A document is taken only if four things hold:
//   1. the registry's schemas: the framework envelope its task names and the task's
//      payload (request) or `$defs.Response` (`#response`), from the fixed copies in
//      wake-schemas/ (trustoverip/dtgwg-trust-tasks-tf c0444b80, MANIFEST.json);
//   2. a small profile per task and role: the members that must be there, the members
//      that may (nothing else), the exact `type`;
//   3. its proof: eddsa-jcs-2022 for `authentication` by its issuer (wake-kit verifyProof);
//   4. its parties and relations: issuer, recipient, and the request it answers.
// A refusal comes as a DIDComm problem report, which `checkRefusal` checks on its own.
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import { verifyProof } from "./wake-kit.mjs";
import { calOK } from "../lib/dist/core.js";

const SPECS = new URL("./wake-schemas/registry/specs/", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, SPECS), "utf8"));
const FILES = [
  "_framework/0.2/framework.schema.json", "_framework/0.4/framework.schema.json",
  "_framework/0.5/trust-task.schema.json", "_framework/0.6/trust-task.schema.json",
  "device/_shared/0.2/device-binding.schema.json", "push/wake/0.2/payload.schema.json",
  "messaging/wake/request/0.1/payload.schema.json", "messaging/wake/set/0.1/payload.schema.json",
  "push/register/0.2/payload.schema.json", "push/provision/0.2/payload.schema.json", "trust-task-error/0.6/payload.schema.json",
];

/** Ajv over the fixed copies. A relative `$ref` is resolved against the `$id` of the schema
 *  it stands in, as a validator does; the file it names is registered under that URL too. */
export function schemas() {
  const ajv = new Ajv2020({ strict: false, allowUnionTypes: true, allErrors: true });
  // the library's timestamp reader (calOK): UTC (`Z` or `+00:00`), whole calendar check, so
  // 2026-02-31 is no date; narrower than RFC 3339, and what the mediator writes
  ajv.addFormat("date-time", { validate: calOK });
  ajv.addFormat("uri", { validate: (s) => { try { return /^[a-z][a-z0-9+.-]*:/i.test(s) && Boolean(new URL(s)); } catch { return false; } } });
  const byUrl = new Map();
  const visit = (file) => {
    const schema = read(file);
    const refs = JSON.stringify(schema).match(/"\$ref":"[^"#][^"]*"/g) ?? [];
    for (const r of refs) {
      const rel = r.slice(8, -1).split("#")[0];
      const url = new URL(rel, schema.$id).href, target = new URL(rel, new URL(file, SPECS)).pathname.split("/specs/")[1];
      if (!byUrl.has(url)) { byUrl.set(url, { ...read(target), $id: url }); visit(target); }
    }
    return schema;
  };
  for (const f of FILES) ajv.addSchema(visit(f));
  for (const s of byUrl.values()) if (!ajv.getSchema(s.$id)) ajv.addSchema(s);
  return ajv;
}
const ajv = schemas();

export const TASKS = {
  ring: { type: "https://trusttasks.org/spec/push/wake/0.2", framework: "https://trusttasks.org/spec/trust-task/0.5.0", response: false },
  request: { type: "https://trusttasks.org/spec/messaging/wake/request/0.1", framework: "https://trusttasks.org/spec/trust-task/0.6.0", response: true },
  set: { type: "https://trusttasks.org/spec/messaging/wake/set/0.1", framework: "https://trusttasks.org/spec/trust-task/0.6.0", response: true },
  register: { type: "https://trusttasks.org/spec/push/register/0.2", framework: "https://trusttasks.org/spec/trust-task/0.5.0", response: true },
  provision: { type: "https://trusttasks.org/spec/push/provision/0.2", framework: "https://trusttasks.org/spec/trust-task/0.5.0", response: true },
};
/** The framework's error response, the version trust-tasks-rs 0.41.2 writes. */
export const ERROR = { type: "https://trusttasks.org/spec/trust-task-error/0.6", framework: "https://trusttasks.org/spec/trust-task/0.6.0" };
// profile: what a document of this kind carries, and nothing else
const SIGNED = ["id", "type", "issuer", "recipient", "issuedAt", "payload", "proof"];
const PROFILE = {
  // the mediator's push/wake (ring.rs push_wake_document): handle, v, mediator, urgency — no ext,
  // no count, nothing about the request
  ring: { required: SIGNED, allowed: [...SIGNED, "x-errorFormat"], payload: { required: ["handle", "v", "mediator"], allowed: ["handle", "v", "mediator", "urgency"] } },
  answer: { required: [...SIGNED, "threadId"], allowed: [...SIGNED, "threadId"] }, // its #response
};
/** Shown in a reason whatever the value is, and never throwing. */
export const show = (x) => { try { return JSON.stringify(x)?.slice(0, 80) ?? String(typeof x); } catch { return typeof x; } };
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/**
 * Every reason `doc` is not the document expected: `task` ("ring", "request", "set"), `answer`
 * (true: its `#response`), and the parties: `issuer`, `recipient`, `threadId` (answers).
 * Total: any JSON value gives reasons, never a throw.
 */
export async function checkDocument(doc, opts) {
  try { return await check(doc, opts); } catch (e) { return [`unreadable: ${show(e?.message)}`]; }
}
async function check(doc, { task, answer = false, issuer, recipient, threadId }) {
  const t = TASKS[task], why = [];
  if (!isObject(doc)) return ["not a document"];
  const envelope = ajv.getSchema(t.framework);
  if (!envelope(doc)) why.push(`envelope: ${ajv.errorsText(envelope.errors)}`);
  const payload = ajv.getSchema(answer ? `${t.type}#response` : t.type);
  if (!payload(doc.payload)) why.push(`payload: ${ajv.errorsText(payload.errors)}`);
  const p = PROFILE[answer ? "answer" : "ring"];
  for (const m of p.required) if (!(m in doc)) why.push(`no ${m}`);
  for (const m of Object.keys(doc)) if (!p.allowed.includes(m)) why.push(`member ${show(m)} is not expected`);
  if (doc.type !== (answer ? `${t.type}#response` : t.type)) why.push(`type ${show(doc.type)}`);
  if (p.payload) {
    const pl = isObject(doc.payload) ? doc.payload : {};
    for (const m of p.payload.required) if (!(m in pl)) why.push(`payload has no ${m}`);
    for (const m of Object.keys(pl)) if (!p.payload.allowed.includes(m)) why.push(`payload member ${show(m)} is not expected`);
  }
  if (task === "ring" && doc["x-errorFormat"] !== undefined && doc["x-errorFormat"] !== "trust-task-error") why.push("x-errorFormat");
  if (task === "ring" && doc.payload?.mediator !== issuer) why.push("payload.mediator is not the issuer");
  if (doc.issuer !== issuer) why.push("issuer");
  if (doc.recipient !== recipient) why.push("recipient");
  if (answer && doc.threadId !== threadId) why.push("threadId");
  if (!(await verifyProof(doc, issuer))) why.push("proof (authentication, by the issuer)");
  return why;
}

export const ENVELOPE = "https://trusttasks.org/binding/didcomm/0.1/envelope";
/** Every reason a DIDComm message R was handed (with the DID that authenticated it and the
 *  unix second it arrived) is not a valid ring: the outer message (sender, `to` = R alone, type,
 *  a message id, `expires_time` after its arrival) and the document inside. */
export async function checkRing({ from, message }, { mediatorDid, receiverDid, arrived }) {
  const why = [];
  if (!isObject(message)) return ["not a message"];
  if (from !== mediatorDid) why.push("not sent by the mediator");
  if (message.from !== mediatorDid) why.push("from is not the mediator");
  if (!Array.isArray(message.to) || message.to.length !== 1 || message.to[0] !== receiverDid) why.push(`to ${show(message.to)}`);
  if (message.type !== ENVELOPE) why.push(`type ${show(message.type)}`);
  if (typeof message.id !== "string" || message.id.length === 0) why.push("no message id");
  if (!Number.isInteger(message.expires_time) || message.expires_time <= arrived) why.push(`expires_time ${show(message.expires_time)}`);
  return [...why, ...(await checkDocument(message.body, { task: "ring", issuer: mediatorDid, recipient: receiverDid }))];
}

export const PROBLEM_REPORT = "https://didcomm.org/report-problem/2.0/problem-report";
/** Every reason `message` (with the DID that authenticated it) is not the mediator's refusal of
 *  the request `pthid` with a code; the code itself is the caller's to compare. */
export function checkRefusal({ from, message }, { mediatorDid, pthid }) {
  const why = [];
  if (!isObject(message)) return ["not a message"];
  if (from !== mediatorDid) why.push("not sent by the mediator");
  if (message?.type !== PROBLEM_REPORT) why.push(`type ${show(message?.type)}`);
  if (message?.pthid !== pthid) why.push("pthid is not the request");
  if (typeof message?.body?.code !== "string" || !/^e\.p\./.test(message.body.code)) why.push("no error code");
  return why;
}

/** The gateway's answer profile (vti-push-gateway a29632a over trust-tasks-rs 0.41.2): unsigned;
 *  issuer (the gateway) and recipient (the requester) exactly when the request named an issuer. */
const ANSWER = { required: ["id", "type", "threadId", "issuedAt", "payload"], parties: ["issuer", "recipient"] };
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
/** Every reason `doc` is not the gateway's answer to `request` posted directly: `want` "success"
 *  (the task's #response, with its result: the handle of this gateway, the policy as asked, the
 *  wake delivered) or { error: code } (trust-task-error/0.6 naming the request). Total. */
export async function checkAnswer(doc, opts) {
  try { return await answer(doc, opts); } catch (e) { return [`unreadable: ${show(e?.message)}`]; }
}
async function answer(doc, { request, gatewayDid, want }) {
  if (!isObject(doc)) return ["not a document"];
  const task = Object.values(TASKS).find((t) => t.type === request.type) ?? TASKS.ring;
  const ok = want === "success", why = [];
  const envelope = ajv.getSchema(ok ? task.framework : ERROR.framework);
  if (!envelope(doc)) why.push(`envelope: ${ajv.errorsText(envelope.errors)}`);
  const payload = ajv.getSchema(ok ? `${request.type}#response` : ERROR.type);
  if (!payload(doc.payload)) why.push(`payload: ${ajv.errorsText(payload.errors)}`);
  const named = typeof request.issuer === "string";
  for (const m of ANSWER.required) if (!(m in doc)) why.push(`no ${m}`);
  for (const m of Object.keys(doc)) if (!ANSWER.required.includes(m) && !(named && ANSWER.parties.includes(m))) why.push(`member ${show(m)} is not expected`);
  if (doc.type !== (ok ? `${request.type}#response` : ERROR.type)) why.push(`type ${show(doc.type)}`);
  if (doc.threadId !== request.id) why.push("threadId");
  if (doc.id === request.id) why.push("its id is the request's");
  if (named && doc.issuer !== gatewayDid) why.push("issuer");
  if (named && doc.recipient !== request.issuer) why.push("recipient");
  const p = isObject(doc.payload) ? doc.payload : {};
  if (!ok) {
    if (p.code !== want.error) why.push(`code ${show(p.code)}`);
    if (want.message !== undefined && !(typeof p.message === "string" && p.message.includes(want.message))) why.push(`message ${show(p.message)}`);
    if (p.inResponseTo?.id !== request.id || p.inResponseTo?.typeUri !== request.type) why.push("inResponseTo");
  } else if (request.type === TASKS.register.type) {
    if (p.wakeHandle?.gateway !== gatewayDid) why.push("wakeHandle.gateway");
  } else if (request.type === TASKS.provision.type) {
    if (p.handle !== request.payload?.handle) why.push("handle");
    if (!sameList(p.policy?.allowedTriggers, [...new Set(request.payload?.policy?.allowedTriggers)])) why.push("policy");
  } else if (request.type === TASKS.ring.type) {
    if (p.status !== "delivered") why.push(`status ${show(p.status)}`);
  } else why.push(`no profile for ${show(request.type)}`);
  return why;
}
