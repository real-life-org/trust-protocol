// login-service — the entry point `@real-life/trust-protocol/login-service`.
// Experimental.
//
// Building blocks of the service's side of a login (the side that asks a
// person to log in and checks the answer), and no flow yet: no state
// across calls. Each function takes what it needs as arguments, the time
// included.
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
//
// The service's own DID log is written with `./did-log` and verified with
// `verifyService` of `./login`; a person's log is verified with `verify`
// of `./did-log` under the profile `vh`.
export { windowFrom, signRequestObject, loginLink } from './login/issue.js'
export type { AttemptWindow, RequestOptions } from './login/issue.js'
export { checkIdToken, tokenWindowHolds, readProfileClaims } from './login/token.js'
export type { TokenCheck, TokenExpectation } from './login/token.js'
export { PICTURE_MAX, nameTaken, pictureTaken, pictureKind, pictureDimensions, pngDimensions, givenOf } from './login/given.js'
export type { LoginProfile, PictureKind } from './login/given.js'
export { loginResponseHeaders, LOGIN_SERVICE_LIMITS } from './login/http.js'
export type { LoginResponseKind } from './login/http.js'
export { ID_TOKEN_TYP, TOKEN_LIFETIME_S } from './login/profile.js'
