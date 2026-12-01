// login — the entry point `@real-life/trust-protocol/login`. Experimental.
//
// Building blocks of the wallet side of the login (SIOPv2-shaped, the
// person's identifier a DID log per service), and no flow: no state across
// calls, no holder act. Each function takes what it needs as arguments, the
// time included, and none fetches on its own.
//
//   jws               the compact JWS, EdDSA with Ed25519 only: jwsSignWith
//                     signs through a capability, jwsRead checks the form,
//                     jwsVerify the signature, edVerify the raw primitive
//   login/service     locate (did:webvh to HTTPS) and verifyService, the one
//                     issuer of a VerifiedService; serviceOf reads one back
//                     and throws for anything else; keyContext, the HKDF info
//                     of the person's keys toward a service
//   login/profile     the profile's fixed values; readLink (the outer link),
//                     checkRequestObject (a Request Object against a
//                     VerifiedService), checkWindow and windowHolds (the one
//                     window rule), subjectSupported, onOrigin
//   login/transport   limitedTransport (https only, no credentials, no IP
//                     literal, no redirect, size and time limits around a
//                     way to send) and fetchSend (the platform's fetch as
//                     that way); LOGIN_LIMITS
//
// The keys themselves come from the KeyProvider (`loginLogKey`; row D8 of
// DEVIATIONS.md); the function that derives from the raw secret is not
// exported here.
export { jwsSignWith, jwsRead, jwsVerify, edVerify } from './jws.js'
export type { JwsRead, JwsCheck, SignBytes } from './jws.js'
export { locate, verifyService, serviceOf, isVerifiedService, keyContext } from './login/service.js'
export type { Location, ServiceFacts, ServiceCheck, VerifiedService, KeyFor } from './login/service.js'
export {
  CLIENT_ID_PREFIX, SIOP_AUD, REQUEST_TYP, REQUEST_MEDIA_TYPE, ID_TOKEN_TYPE, DID_LOG_FIELD, REQUEST_LIFETIME_S, CLOCK_SKEW_S, CLIENT_NAME_MAX, SERVICE_KEY_FRAGMENT, STATE_MAX,
  readLink, checkRequestObject, checkWindow, windowHolds, subjectSupported, namesMethod, onOrigin,
} from './login/profile.js'
export type { RequestClaims, LinkRead, RequestCheck } from './login/profile.js'
export { LOGIN_LIMITS, limitedTransport, fetchSend } from './login/transport.js'
export type { Fetched, Transport, Send } from './login/transport.js'
