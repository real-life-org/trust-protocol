// login-service — the entry point `@real-life/trust-protocol/login-service`.
// Experimental.
//
// The service's side of a login (the side that asks a person to log in and
// checks the answer): building blocks without state, each taking what it
// needs as arguments, the time included; and the verifier, which keeps the
// state of each person's identifier and of each nonce in a store and
// decides a login in one step; and the service's own identifier, its
// did:webvh log kept in the same store, with the start of an attempt and
// the request a wallet fetches, the wallet's answer, giving up, and the
// handing of the admitted login to the browser that began the attempt.
//
//   login/issue   windowFrom (the window of an attempt), signRequestObject
//                 (the signed request, through a signing capability) and
//                 loginLink (the outer link); each checks its result with
//                 the function the wallet side reads it by
//   login/token   checkIdToken (a token against the verified head of the
//                 log it came with, everything but the time),
//                 tokenWindowHolds (the time), readProfileClaims (name and
//                 picture)
//   login/given   the one rule for a name and a picture that go with a
//                 login, on both sides: nameTaken, pictureTaken (form,
//                 content, size), pictureDimensions, pngDimensions
//   login/http    who may read which answer of the service, and its limits:
//                 loginResponseHeaders, LOGIN_SERVICE_LIMITS
//   login/store   LoginStore, the contract of what a service keeps (a
//                 transaction over named rows), and memoryLoginStock; the suite that
//                 holds an adapter to the contract is loginStoreContract
//                 of `./testing`
//   login/verifier createVerifier: issueNonce, login, holding
//   login/self    the service's own log, kept in the store: open, didLog,
//                 rotateKey, deactivate
//   login/attempts createLoginService: those four, and start (an attempt:
//                 a signed request behind a link), requestObject, receive
//                 (the wallet's answer; receiveForm takes it off the wire
//                 and answers what goes back on it), forget, collect and
//                 redeem (the admitted login, handed out once), sweep
//
// The service's own DID log is written with `./did-log` and verified with
// `verifyService` of `./login`; a person's log is verified with `verify`
// of `./did-log` under the profile `vh`.
export { windowFrom, signRequestObject, requestLength, loginLink } from './login/issue.js'
export type { AttemptWindow, RequestOptions } from './login/issue.js'
export { checkIdToken, tokenWindowHolds, readProfileClaims } from './login/token.js'
export type { TokenCheck, TokenExpectation } from './login/token.js'
export { PICTURE_MAX, nameTaken, pictureTaken, pictureKind, pictureDimensions, pngDimensions, givenOf } from './login/given.js'
export type { LoginProfile, PictureKind } from './login/given.js'
export { loginResponseHeaders, LOGIN_SERVICE_LIMITS } from './login/http.js'
export type { LoginResponseKind } from './login/http.js'
export { ID_TOKEN_TYP, TOKEN_LIFETIME_S } from './login/profile.js'
export { LoginStoreError, memoryLoginStock, stepKeys, rowWrites, rowCopy, rowExpired, STEP_KEYS_MAX } from './login/store.js'
export type { LoginStore, Change, RowWrites, LoginStoreErrorCode, MemoryLoginStock } from './login/store.js'
export { createVerifier, EVIDENCE_MAX, IDENTIFIER_LOG_MAX, NONCE_MAX } from './login/verifier.js'
export type { Verifier, VerifierOptions, Held, LoginResult, Admitted } from './login/verifier.js'
export type { ServiceSelf, SelfOptions, ServiceKeys, ServiceState, KeyChange } from './login/self.js'
export { createLoginService, readAnswerForm, LOGIN_PATHS, ATTEMPTS_MAX, BINDING_MAX, CODE_LIFETIME_MS, PICKUP_LIFETIME_MS } from './login/attempts.js'
export type { LoginService, LoginServiceOptions, LoginMode, Started, WalletAnswer, Received, Forgotten, Collected, Redeemed, HandedLogin, LoginReplyOnWire } from './login/attempts.js'
