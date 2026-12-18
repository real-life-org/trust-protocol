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

const SPECS = new URL("./wake-schemas/registry/specs/", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, SPECS), "utf8"));
const FILES = [
  "_framework/0.2/framework.schema.json", "_framework/0.4/framework.schema.json",
  "_framework/0.5/trust-task.schema.json", "_framework/0.6/trust-task.schema.json",
  "device/_shared/0.2/device-binding.schema.json", "push/wake/0.2/payload.schema.json",
  "messaging/wake/request/0.1/payload.schema.json", "messaging/wake/set/0.1/payload.schema.json",
];
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Ajv over the fixed copies. A relative `$ref` is resolved against the `$id` of the schema
 *  it stands in, as a validator does; the file it names is registered under that URL too. */
export function schemas() {
  const ajv = new Ajv2020({ strict: false, allowUnionTypes: true, allErrors: true });
  ajv.addFormat("date-time", { validate: (s) => RFC3339.test(s) && !Number.isNaN(Date.parse(s)) });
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
};
// profile: what a document of this kind carries, and nothing else
const SIGNED = ["id", "type", "issuer", "recipient", "issuedAt", "payload", "proof"];
const PROFILE = {
  ring: { required: SIGNED, allowed: [...SIGNED, "x-errorFormat"] },       // the mediator's push/wake (ring.rs)
  answer: { required: [...SIGNED, "threadId"], allowed: [...SIGNED, "threadId"] }, // its #response
};

/**
 * Every reason `doc` is not the document expected: `task` ("ring", "request", "set"), `answer`
 * (true: its `#response`), and the parties: `issuer`, `recipient`, `threadId` (answers).
 */
export async function checkDocument(doc, { task, answer = false, issuer, recipient, threadId }) {
  const t = TASKS[task], why = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["not a document"];
  const envelope = ajv.getSchema(t.framework);
  if (!envelope(doc)) why.push(`envelope: ${ajv.errorsText(envelope.errors)}`);
  const payload = ajv.getSchema(answer ? `${t.type}#response` : t.type);
  if (!payload(doc.payload)) why.push(`payload: ${ajv.errorsText(payload.errors)}`);
  const p = PROFILE[answer ? "answer" : "ring"];
  for (const m of p.required) if (!(m in doc)) why.push(`no ${m}`);
  for (const m of Object.keys(doc)) if (!p.allowed.includes(m)) why.push(`member ${m} is not expected`);
  if (doc.type !== (answer ? `${t.type}#response` : t.type)) why.push(`type ${doc.type}`);
  if (task === "ring" && doc["x-errorFormat"] !== undefined && doc["x-errorFormat"] !== "trust-task-error") why.push("x-errorFormat");
  if (task === "ring" && doc.payload?.mediator !== issuer) why.push("payload.mediator is not the issuer");
  if (doc.issuer !== issuer) why.push("issuer");
  if (doc.recipient !== recipient) why.push("recipient");
  if (answer && doc.threadId !== threadId) why.push("threadId");
  if (!(await verifyProof(doc, issuer))) why.push("proof (authentication, by the issuer)");
  return why;
}

export const PROBLEM_REPORT = "https://didcomm.org/report-problem/2.0/problem-report";
/** Every reason `message` (with the DID that authenticated it) is not the mediator's refusal of
 *  the request `pthid` with a code; the code itself is the caller's to compare. */
export function checkRefusal({ from, message }, { mediatorDid, pthid }) {
  const why = [];
  if (from !== mediatorDid) why.push("not sent by the mediator");
  if (message?.type !== PROBLEM_REPORT) why.push(`type ${message?.type}`);
  if (message?.pthid !== pthid) why.push("pthid is not the request");
  if (typeof message?.body?.code !== "string" || !/^e\.p\./.test(message.body.code)) why.push("no error code");
  return why;
}
