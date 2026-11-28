// did-log — the entry point `@real-life/trust-protocol/did-log`. Experimental.
//
// A did:webvh 1.0 log (and the same log under did:vh and did:scid:vh:1),
// written through a signing capability and verified without witnesses,
// watchers or a web location. The method's name is a parameter (`Profile`).
// `append`, which writes entries that break the rules, stays in
// did-log/log.ts for tests and is not exported here.
export {
  create, rotate, deactivate, verify, toJsonl, fromJsonl, loginKeys, didOf, didDocument, multikey, rawOfMultikey, keyHash,
} from './did-log/log.js'
export type {
  Profile, Entry, Proof, Version, LogCheck, LoginKey, Signer, CreateOptions, RotateOptions, VerifyOptions,
} from './did-log/log.js'
export { vh, scidVh, webvh, webvhSyntax } from './did-log/profiles.js'
