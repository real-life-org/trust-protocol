// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// login — the entry point `@real-life/trust-protocol/login`. Experimental.
//
// Three building blocks of the wallet side of the login (SIOPv2-shaped, the
// person's identifier a DID log per service), and no flow yet: no state, no
// holder act, no transport, no check of a Request Object beyond `jwsVerify`.
//
//   jws               the compact JWS, EdDSA with Ed25519 only: jwsSignWith
//                     signs through a capability, jwsRead checks the form,
//                     jwsVerify the signature, edVerify the raw primitive
//   login/service     locate (did:webvh to HTTPS) and verifyService, the one
//                     issuer of a VerifiedService; serviceOf reads one back
//                     and throws for anything else; keyContext, the HKDF info
//                     of the person's keys toward a service
//
// The keys themselves come from the KeyProvider (`loginLogKey`; row D8 of
// DEVIATIONS.md); the function that derives from the raw secret is not
// exported here.
export { jwsSignWith, jwsRead, jwsVerify, edVerify } from './jws.js';
export { locate, verifyService, serviceOf, isVerifiedService, keyContext } from './login/service.js';
