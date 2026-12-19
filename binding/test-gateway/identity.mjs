#!/usr/bin/env node
// The gateway's identity file (vti-push-gateway src/identity.rs): a did:peer:2 whose
// DIDCommMessaging service names the test mediator, with its Ed25519 and X25519 secrets as
// multibase multicodec keys and their verification-method ids. Written owner-only.
//   node test-gateway/identity.mjs <mediator DID> <file>
import { writeFileSync } from "node:fs";
import { gatewayIdentity } from "../wake-kit.mjs";

const [mediatorDid, file] = process.argv.slice(2);
if (!mediatorDid || !file) { console.error("usage: identity.mjs <mediator DID> <file>"); process.exit(2); }
const { did, json } = gatewayIdentity(mediatorDid);
writeFileSync(file, json, { mode: 0o600, flag: "wx" });
console.log(`${did} (${Buffer.byteLength(did)} bytes)`);
