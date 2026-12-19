// The fixed copies under wake-schemas/: unchanged (MANIFEST.json), the registry's payload
// schemas equal to the bundles mediator v0.66.0 ships once their references are inlined, and
// every invalid example of the registry refused by them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { schemas, TASKS, ERROR } from "../wake-check.mjs";

const DIR = new URL("../wake-schemas/", import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, DIR), "utf8"));
const manifest = read("MANIFEST.json");

test("every copy is the file the manifest names, byte for byte", () => {
  assert.equal(manifest.registry.commit, "c0444b8020ce7e37a0e4eacdb3dbb8539cbf7203");
  assert.equal(manifest.mediator.tag, "v0.66.0");
  for (const part of ["registry", "mediator"]) {
    for (const [path, sha] of Object.entries(manifest[part].sha256)) {
      assert.equal(createHash("sha256").update(readFileSync(new URL(path, DIR))).digest("hex"), sha, path);
    }
  }
});

/** A registry schema with every reference to another file inlined under `$defs`, as the
 *  mediator's bundles carry them. */
function inline(path) {
  const root = read(path), defs = {};
  const walk = (node, base) => {
    if (Array.isArray(node)) return node.map((x) => walk(x, base));
    if (!node || typeof node !== "object") return node;
    const out = {};
    for (const [key, v] of Object.entries(node)) {
      if (key === "$ref" && !v.startsWith("#")) {
        const [file, frag] = v.split("#"), name = frag.split("/").at(-1), target = new URL(file, new URL(base, DIR)).href.slice(DIR.href.length);
        if (!(name in defs)) { defs[name] = null; defs[name] = walk(read(target).$defs[name], target); }
        out[key] = `#/$defs/${name}`;
      } else if (key === "$defs" && node === root) for (const [n, d] of Object.entries(v)) defs[n] = walk(d, base);
      else out[key] = walk(v, base);
    }
    return out;
  };
  const body = walk(root, path);
  body.$defs = defs;
  return body;
}
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, canon(x[key])])) : x);
const PATHS = { ring: "push/wake/0.2", request: "messaging/wake/request/0.1", set: "messaging/wake/set/0.1" };

test("the registry's schemas are the ones the mediator ships (request and response)", () => {
  for (const [task, p] of Object.entries(PATHS)) {
    const registry = canon(inline(`registry/specs/${p}/payload.schema.json`));
    const bundle = read(`mediator/${p}.bundle.json`);
    assert.equal(bundle.typeUri, TASKS[task].type);
    assert.equal(JSON.stringify(registry), JSON.stringify(canon(bundle.schema)), p);
    assert.equal(JSON.stringify(canon(registry.$defs)), JSON.stringify(canon(bundle.responseSchema.$defs)), `${p} response`);
    assert.equal(bundle.responseSchema.$ref, "#/$defs/Response");
  }
});

test("every invalid example of the registry is refused", () => {
  const ajv = schemas();
  for (const [task, p] of Object.entries(PATHS)) {
    const examples = read(`registry/specs/${p}/payload.invalid-examples.json`);
    assert.ok(examples.length > 0);
    for (const ex of examples) {
      const validate = ajv.getSchema(ex.variant === "response" ? `${TASKS[task].type}#response` : TASKS[task].type);
      assert.equal(validate(ex.payload), false, `${p} ${ex.variant ?? "request"}: ${ex.note}`);
    }
  }
});

test("formats are checked: a timestamp and a URI that are not", () => {
  const ajv = schemas();
  const envelope = ajv.getSchema(TASKS.request.framework);
  const doc = { id: "urn:uuid:1", type: TASKS.request.type, payload: {} };
  assert.equal(envelope({ ...doc, issuedAt: "2026-12-18T10:00:00Z" }), true);
  assert.equal(envelope({ ...doc, issuedAt: "18.12.2026" }), false);
  assert.equal(envelope({ ...doc, type: "not a uri" }), false);
});

test("the gateway's tasks: every invalid example of the registry is refused (register, provision, trust-task-error 0.6)", () => {
  const ajv = schemas();
  for (const [p, id] of [["push/register/0.2", TASKS.register.type], ["push/provision/0.2", TASKS.provision.type], ["trust-task-error/0.6", ERROR.type]]) {
    const examples = read(`registry/specs/${p}/payload.invalid-examples.json`);
    assert.ok(examples.length > 0);
    for (const ex of examples) assert.equal(ajv.getSchema(ex.variant === "response" ? `${id}#response` : id)(ex.payload), false, `${p} ${ex.variant ?? "request"}: ${ex.note}`);
  }
});
