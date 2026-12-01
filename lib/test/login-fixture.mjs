// Shared by the login tests: a service with a did:webvh log on
// dienst.example, verified at the fixture's clock, and Request Objects
// written with jwsSignWith, with a header and claims the test chooses. The
// library writes no Request Object itself (that comes with the verifier
// side for services); the tests write their own here.
import { b64uOf } from '../dist/crypto.js'
import { create, deactivate, rotate, toJsonl, webvh } from '../dist/did-log.js'
import { jwsSignWith, verifyService, CLIENT_ID_PREFIX, REQUEST_TYP, SIOP_AUD } from '../dist/login.js'
import { keyOf, signerOf, at, NOW } from './did-log-fixture.mjs'

export { NOW }
/** The fixture's clock in whole seconds; every default request is issued at this moment. */
export const NOW_S = Math.floor(NOW.getTime() / 1000)
export const HOST = 'dienst.example'
export const ORIGIN = `https://${HOST}`

const te = new TextEncoder()

/**
 * A service: its log (genesis, or genesis and a key change, or deactivated),
 * the key its head signs with, and the handle verifyService issued.
 */
export async function service (o = {}) {
  const profile = webvh(o.host ?? HOST)
  const label = o.label ?? 'login service'
  const [u0, u1, u2, a0, a1] = await Promise.all(['update 0', 'update 1', 'update 2', 'auth 0', 'auth 1'].map((l) => keyOf(`${label} ${l}`)))
  let log = await create({ profile, updateKey: signerOf(u0), next: [u1.pubRaw], authKey: a0.pubRaw, time: o.time ?? at(0) })
  let auth = a0
  if (o.rotated || o.deactivated) {
    log = await rotate(log, { profile, signer: signerOf(u1), next: [u2.pubRaw], authKey: a1.pubRaw, time: at(1) })
    auth = a1
  }
  if (o.deactivated) log = await deactivate(log, { profile, signer: signerOf(u2), time: at(2) })
  const did = log[0].state.id
  const r = await verifyService(did, toJsonl(log), o.now ?? NOW)
  if (!r.ok) throw new Error(`fixture: the service log does not verify: ${r.reason}`)
  return { did, clientId: CLIENT_ID_PREFIX + did, origin: `https://${o.host ?? HOST}`, log, auth, previous: a0, service: r.service, kid: `${did}#key-1` }
}

/** The claims of a valid request of `svc`, issued at NOW_S, with `over` laid over them. */
export function claims (svc, over = {}) {
  return {
    iss: svc.clientId, aud: SIOP_AUD, client_id: svc.clientId,
    response_type: 'id_token', response_mode: 'direct_post', scope: 'openid', id_token_type: 'subject_signed_id_token',
    redirect_uri: `${svc.origin}/antwort`, nonce: 'n-1', state: 's-1',
    client_metadata: { subject_syntax_types_supported: ['did:vh'], client_name: 'Dienst' },
    iat: NOW_S, nbf: NOW_S, exp: NOW_S + 300, ...over,
  }
}

/**
 * A Request Object signed with jwsSignWith: header `typ` and `kid` of the
 * service's head unless `header` says otherwise (a member set to undefined
 * is left out), the claims given, the head's key unless `key` is given.
 */
export async function requestObject (svc, c = claims(svc), o = {}) {
  const header = { typ: REQUEST_TYP, kid: svc.kid, ...(o.header ?? {}) }
  return jwsSignWith(header, c, signerOf(o.key ?? svc.auth).sign)
}

/** A compact JWS over any header and payload text, signed by `key`, past every check of the writer. */
export async function rawJws (header, payloadText, key) {
  const input = `${b64uOf(te.encode(JSON.stringify(header)))}.${b64uOf(te.encode(payloadText))}`
  const sig = await signerOf(key).sign(te.encode(input))
  return `${input}.${b64uOf(sig)}`
}
