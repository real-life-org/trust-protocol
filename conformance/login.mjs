// The login profile `x-anmeldung-log/1` (experimental), checked without the
// library: the whole run of vectors/login.json and the keys of
// vectors/login-keys.json recomputed from their inputs, and every case of
// vectors/login-cases.json read by an oracle written here from the
// profile's rules. node:crypto and the shared primitives only.
//
// The oracle reads single inputs: the outer link, a Request Object under a
// service's log, an ID token under a person's log, the body of the POST.
// It holds no state; what needs state (a known service, a held identifier,
// a nonce that was spent, a log that forks) is not in these vectors.
import crypto from 'node:crypto'
import { b58, fromB58, jcs, sha, hkdf, privEd, pubRaw, pubFromRaw, EDS, diVerify } from './lib.mjs'

const PROFILE = 'x-anmeldung-log/1'
const PREFIX = 'decentralized_identifier:'
const SIOP_AUD = 'https://self-issued.me/v2'
const LIMITS = { request: 300, token: 300, skew: 60, state: 512, clientName: 200, jws: 262144, depth: 32 }

const mkOfSeed = (seed) => 'z' + b58(Buffer.concat([Buffer.from([0xed, 1]), pubRaw(privEd(seed))]))
const rawOfMk = (mk) => { const b = typeof mk === 'string' && mk[0] === 'z' ? fromB58(mk.slice(1)) : null; return b && b.length === 34 && b[0] === 0xed && b[1] === 1 ? b.subarray(2) : null }
const mh = (bytes) => b58(Buffer.concat([Buffer.from([0x12, 0x20]), sha(bytes)]))
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const replaceAll = (value, from, to) => JSON.parse(JSON.stringify(value).split(from).join(to))

// ── JSON with every member named once ────────────────────────────────────
/** Does this JSON text (already parsed without error) name a member twice in one object? */
function namesTwice (text) {
  const stack = []
  let i = 0
  const str = () => { let j = i + 1; while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1; const s = JSON.parse(text.slice(i, j + 1)); i = j + 1; return s }
  while (i < text.length) {
    const c = text[i]
    if (c === '{') { stack.push({ names: new Set(), key: true }); i++ } else if (c === '[') { stack.push(null); i++ } else if (c === '}' || c === ']') { stack.pop(); i++ } else if (c === '"') {
      const top = stack[stack.length - 1]
      const s = str()
      if (top && top.key) { if (top.names.has(s)) return true; top.names.add(s); top.key = false }
    } else if (c === ',') { const top = stack[stack.length - 1]; if (top) top.key = true; i++ } else i++
  }
  return false
}

// ── the compact JWS ──────────────────────────────────────────────────────
function part (text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  const bytes = Buffer.from(text, 'base64url')
  return bytes.toString('base64url') === text ? bytes : null
}
function objectOf (bytes) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return null }
  let value
  try { value = JSON.parse(text) } catch { return null }
  return isObj(value) && !namesTwice(text) ? value : null
}
/** The parts of a compact JWS this profile reads, or null (stage `form`). */
function readJws (compact) {
  if (typeof compact !== 'string' || compact.length > LIMITS.jws) return null
  const parts = compact.split('.')
  if (parts.length !== 3) return null
  const [h, p, s] = parts.map(part)
  if (!h || !p || !s) return null
  const header = objectOf(h), payload = objectOf(p)
  if (!header || !payload) return null
  if (header.alg !== 'EdDSA' || 'crit' in header || 'b64' in header) return null
  if (('kid' in header && typeof header.kid !== 'string') || ('typ' in header && typeof header.typ !== 'string')) return null
  if (s.length !== 64) return null
  return { header, payload, input: Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'), signature: s }
}
const signed = (jws, mk) => { const raw = rawOfMk(mk); return raw !== null && crypto.verify(null, jws.input, pubFromRaw(raw, EDS), jws.signature) }

// ── a DID log of one entry, as the run holds two ─────────────────────────
/** The facts of a log of exactly one entry under `didOf(scid)`, or why it is none. */
function firstEntry (logText, didOf) {
  // JSON Lines: at most one final line break, and nothing skipped
  const lines = (logText.endsWith('\n') ? logText.slice(0, -1) : logText).split('\n')
  if (lines.length !== 1) return { error: 'not one entry' }
  let entry
  try { entry = JSON.parse(lines[0]) } catch { return { error: 'not JSON' } }
  if (!isObj(entry) || namesTwice(lines[0])) return { error: 'not an entry with every member named once' }
  const { proof, ...body } = entry
  const scid = body.parameters?.scid
  if (typeof scid !== 'string') return { error: 'no scid' }
  if (mh(Buffer.from(jcs(replaceAll({ ...body, versionId: '{SCID}' }, scid, '{SCID}')), 'utf8')) !== scid) return { error: 'the scid is not the hash of the first entry' }
  const m = /^1-(.+)$/.exec(body.versionId)
  if (!m || mh(Buffer.from(jcs({ ...body, versionId: scid }), 'utf8')) !== m[1]) return { error: 'the entry hash does not match' }
  const did = didOf(scid)
  if (body.state?.id !== did) return { error: 'the document is not that of the DID' }
  if (!Array.isArray(proof) || proof.length !== 1) return { error: 'not one proof' }
  const signer = proof[0].verificationMethod?.split('#')[0]
  if (!body.parameters.updateKeys?.some((k) => signer === `did:key:${k}`)) return { error: 'the proof is not by an update key' }
  if (proof[0].type !== 'DataIntegrityProof' || proof[0].cryptosuite !== 'eddsa-jcs-2022' || proof[0].proofPurpose !== 'assertionMethod' || !diVerify({ ...body, proof: proof[0] }).ok) return { error: 'the proof does not verify' }
  const auth = body.state.authentication, vms = body.state.verificationMethod
  const key = Array.isArray(auth) && auth.length === 1 && Array.isArray(vms) ? vms.find((v) => v.id === auth[0] && v.type === 'Multikey' && v.controller === did) : undefined
  return { did, scid, versionId: body.versionId, body, loginKey: key && key.id === `${did}#key-1` ? key.publicKeyMultibase : null }
}

// ── where a service lives ────────────────────────────────────────────────
/**
 * The HTTPS origin of a service DID, or null where the DID is none this
 * profile resolves: did:webvh 1.0, Method-Specific Identifier and The DID to
 * HTTPS Transformation. A dotted host name of RFC 1123 in ASCII (no IDNA,
 * no IP address), a port from 1 to 65535 as `%3A<port>`, path segments of
 * unreserved characters and percent-encodings that are neither empty nor
 * `.` nor `..`.
 */
function originOf (did) {
  if (typeof did !== 'string' || /[/?#]/.test(did) || !did.startsWith('did:webvh:')) return null
  const [scid, domain, ...segments] = did.slice('did:webvh:'.length).split(':')
  if (!/^[1-9A-HJ-NP-Za-km-z]{46}$/.test(scid ?? '') || domain === undefined) return null
  const m = /^(.*?)(?:%3[Aa]([0-9]{1,5}))?$/.exec(domain)
  if (!m || /%3[Aa]/.test(m[1])) return null
  if (m[2] !== undefined && !(Number(m[2]) >= 1 && Number(m[2]) <= 65535)) return null
  let host
  try { host = decodeURIComponent(m[1]) } catch { return null }
  const labels = host.split('.')
  if (labels.length < 2 || host.length > 253 || !labels.every((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l))) return null
  // the dots that part the labels are written as dots: an encoded one parts nothing
  const written = m[1].split('.')
  if (written.length < 2 || !written.every((l) => /^(?:[A-Za-z0-9-]|%[0-9A-Fa-f]{2})+$/.test(l))) return null
  if (/^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$/.test(labels[labels.length - 1])) return null
  for (const segment of segments) {
    if (!/^(?:[A-Za-z0-9._-]|%[0-9A-Fa-f]{2})+$/.test(segment)) return null
    let d
    try { d = decodeURIComponent(segment) } catch { return null }
    if (d === '.' || d === '..' || /[/\\\u0000]/.test(d) || d.trim() !== d) return null
  }
  try { return new URL(`https://${host.toLowerCase()}${m[2] ? `:${Number(m[2])}` : ''}`).origin } catch { return null }
}
const onOrigin = (origin, uri) => {
  if (typeof uri !== 'string') return false
  let u
  try { u = new URL(uri) } catch { return false }
  return u.protocol === 'https:' && u.origin === origin && u.username === '' && u.password === ''
}

// ── the four readers ─────────────────────────────────────────────────────
/**
 * `name=value` pairs, each part decoded once as
 * application/x-www-form-urlencoded. Two readings, as the profile has two:
 * the outer link is read as a browser reads a form (`lenient`: a percent
 * sign that begins no sequence stays, bytes that are no UTF-8 become the
 * replacement character); the body of the POST strictly (either makes it
 * no form: null).
 */
function decoded (text, lenient) {
  const plus = text.replaceAll('+', ' ')
  if (!lenient) return decodeURIComponent(plus)
  const bytes = []
  for (let i = 0; i < plus.length; i++) {
    if (plus[i] === '%' && /^[0-9A-Fa-f]{2}$/.test(plus.slice(i + 1, i + 3))) { bytes.push(parseInt(plus.slice(i + 1, i + 3), 16)); i += 2 } else bytes.push(...Buffer.from(plus[i] + (plus.charCodeAt(i) >= 0xd800 && plus.charCodeAt(i) <= 0xdbff ? plus[++i] ?? '' : ''), 'utf8'))
  }
  // a byte order mark is a character like any other here: it stays
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.from(bytes))
}
function pairs (text, lenient = false) {
  const out = []
  for (const piece of text.split('&')) {
    const cut = piece.indexOf('=')
    try {
      out.push([decoded(cut < 0 ? piece : piece.slice(0, cut), lenient), decoded(cut < 0 ? '' : piece.slice(cut + 1), lenient), piece])
    } catch { return null }
  }
  return out
}
export function readLink (link, app) {
  if (typeof link !== 'string' || !link.startsWith(`${app}#`)) return false
  const read = pairs(link.slice(app.length + 1), true)
  if (read === null || read.some(([, , piece]) => piece === '')) return false
  if (read.length !== 2 || read.some(([name, value]) => (name !== 'client_id' && name !== 'request_uri') || value === '')) return false
  const fields = Object.fromEntries(read)
  if (Object.keys(fields).length !== 2 || !fields.client_id.startsWith(PREFIX)) return false
  const origin = originOf(fields.client_id.slice(PREFIX.length))
  return origin !== null && onOrigin(origin, fields.request_uri)
}

const windowOf = (c, at) => {
  if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp <= c.iat) return false
  if (c.nbf !== undefined && !Number.isInteger(c.nbf)) return false
  if (c.exp - c.iat > LIMITS.request) return false
  if (c.iat > at + LIMITS.skew || (c.nbf !== undefined && c.nbf > at + LIMITS.skew)) return false
  return at < c.exp
}
/** The stage at which a wallet refuses this Request Object under `service`, or null where it takes it. */
export function readRequest (compact, { service, clientId, at }) {
  const jws = readJws(compact)
  if (!jws) return 'form'
  if (jws.header.typ !== 'oauth-authz-req+jwt' || service.loginKey === null || jws.header.kid !== `${service.did}#key-1`) return 'header'
  if (!signed(jws, service.loginKey)) return 'signature'
  const c = jws.payload, text = (v) => typeof v === 'string' && v !== ''
  const md = c.client_metadata
  const claims =
    c.client_id === clientId && c.client_id === PREFIX + service.did &&
    (!('iss' in c) || typeof c.iss === 'string') && c.aud === SIOP_AUD &&
    !('request' in c) && !('request_uri' in c) && !('response_uri' in c) &&
    c.response_type === 'id_token' && c.response_mode === 'direct_post' && c.scope === 'openid' &&
    typeof c.id_token_type === 'string' && c.id_token_type.split(' ').includes('subject_signed_id_token') &&
    text(c.redirect_uri) && text(c.nonce) && text(c.state) && /^[\x20-\x7e]+$/.test(c.state) && c.state.length <= LIMITS.state &&
    isObj(md) && Array.isArray(md.subject_syntax_types_supported) && md.subject_syntax_types_supported.every((x) => typeof x === 'string') &&
    (!('client_name' in md) || (typeof md.client_name === 'string' && md.client_name.length <= LIMITS.clientName))
  if (!claims || deeper(c, LIMITS.depth)) return 'claims'
  if (!windowOf(c, at)) return 'window'
  return onOrigin(originOf(service.did), c.redirect_uri) ? null : 'origin'
}
/** Is `v` nested deeper than `max` levels (itself level 1)? Asked level by level, without recursion. */
function deeper (v, max) {
  let level = [v]
  for (let d = 1; level.length > 0; d++) {
    const next = level.flatMap((x) => Object.values(x).filter((y) => typeof y === 'object' && y !== null))
    if (next.length > 0 && d >= max) return true
    level = next
  }
  return false
}
/** Has `v` a canonical form (JCS): no lone surrogate in a text or a name, no number that is none (JSON `1e400` reads as one)? `v` is not nested too deep. */
const canonical = (v) => (typeof v === 'string' ? v.isWellFormed() : typeof v === 'number' ? Number.isFinite(v) : typeof v !== 'object' || v === null ? true : Object.entries(v).every(([k, x]) => k.isWellFormed() && canonical(x)))
/** The stage at which a service refuses this ID token under the person's log, or null. */
export function readToken (compact, { person, audience, nonce, at }) {
  const jws = readJws(compact)
  if (!jws) return 'form'
  if (jws.header.typ !== 'JWT' || person.loginKey === null || jws.header.kid !== `${person.did}?versionId=${person.versionId}#key-1`) return 'header'
  if (!signed(jws, person.loginKey)) return 'signature'
  const c = jws.payload
  if (c.iss !== person.did || c.sub !== person.did || c.aud !== audience || c.nonce !== nonce) return 'claims'
  if (!Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.exp !== c.iat + LIMITS.token || deeper(c, LIMITS.depth) || !canonical(c)) return 'claims'
  return c.iat <= at + LIMITS.skew && at < c.exp ? null : 'window'
}
/** The profile's fields of a POST body in the order they come, or null. */
export function readForm (body) {
  if (typeof body !== 'string') return null
  const read = pairs(body)
  if (read === null) return null
  const fields = {}
  for (const [name, value, piece] of read) {
    if (piece === '' || !['state', 'id_token', 'did_log', 'error'].includes(name)) continue
    if (Object.hasOwn(fields, name)) return null
    fields[name] = value
  }
  return fields
}

// ── the suite ────────────────────────────────────────────────────────────
export function runLogin ({ check, J }) {
  const V = J('vectors/login.json'), K = J('vectors/login-keys.json'), C = J('vectors/login-cases.json')
  const hex = (h) => Buffer.from(h, 'hex')
  const enc = encodeURIComponent

  // every list of keys names exactly the keys it is said to: a key left out, or one named twice in place of another, is no list of them
  const named = (list) => list.map((k) => `${k.role}/${k.index}`).sort().join(' ')
  check(named(V.service_derivation) === 'auth/0 update/0 update/1' && named(V.derivation) === 'auth/0 update/0 update/1', 'login: the run derives update/0, update/1 and auth/0 for the service and for the person, each once')
  check(named(K.keys) === 'auth/0 auth/1 update/0 update/1' && new Set(K.keys.map((k) => k.public_key_multibase)).size === 4, 'login-keys: update/0, update/1, auth/0 and auth/1, each once, four keys')
  // the run: the service
  check(V.profile === PROFILE, `login: the run is one of ${PROFILE}`)
  for (const k of V.service_derivation) check(k.hkdf_info === `x-anmeldung-log-service/1/${k.role}/${k.index}` && mkOfSeed(hkdf(hex(V.inputs.service.seed), k.hkdf_info)) === k.public_key_multibase, `login: service key ${k.role}/${k.index} derives from the seed`)
  const service = firstEntry(V.service_log, (scid) => `did:webvh:${scid}:${V.inputs.service.host}`)
  check(!service.error, `login: the service log is the log of its DID${service.error ? ': ' + service.error : ''}`)
  check(service.did === V.service_did && service.scid === V.service_scid, 'login: the service DID and its SCID are those of the log')
  const sk = (role, index) => V.service_derivation.find((k) => k.role === role && k.index === index).public_key_multibase
  check(service.body.parameters.updateKeys[0] === sk('update', 0) && service.loginKey === sk('auth', 0), 'login: the service log names the derived update key and login key')
  check(service.body.parameters.nextKeyHashes[0] === mh(Buffer.from(sk('update', 1), 'utf8')), 'login: the service log is bound to the next update key')
  check(service.body.versionTime === V.inputs.service.log_time, 'login: the service log is of the stated time')
  check(`${originOf(V.service_did)}/.well-known/did.jsonl` === V.service_log_url, 'login: the log lives where the DID says')

  // the run: the request
  const app = C.app_link
  check(V.outer_link === `${app}#client_id=${enc(PREFIX + V.service_did)}&request_uri=${enc(V.request_uri)}`, 'login: the outer link is the wallet address, client_id and request_uri')
  check(readLink(V.outer_link, app), 'login: the outer link is read')
  const ro = readJws(V.request_object.compact)
  check(ro !== null && jcs(ro.header) === jcs(V.request_object.header) && jcs(ro.payload) === jcs(V.request_object.payload), 'login: the Request Object carries the stated header and claims')
  const now = Date.parse(V.inputs.time) / 1000
  check(readRequest(V.request_object.compact, { service, clientId: PREFIX + V.service_did, at: now }) === null, 'login: a wallet takes the Request Object under the service log at the time of the run')
  const rp = V.request_object.payload
  check(rp.nonce === V.inputs.nonce && rp.state === V.inputs.state && rp.iat === now && rp.exp === now + LIMITS.request && V.request_uri.endsWith(`/${V.inputs.request_id}`), 'login: nonce, state, window and request id are the inputs')
  check(rp.client_metadata.client_name === V.inputs.service.name && rp.client_metadata.subject_syntax_types_supported.includes(V.subject_method), 'login: the request names the service and takes the method of the person\'s identifier')

  // the run: the person
  for (const k of V.derivation) {
    const info = jcs({ index: k.index, method: 'did:webvh', profile: PROFILE, purpose: 'login identifier', role: k.role, scid: V.service_scid, subject_method: V.subject_method })
    check(info === k.hkdf_info && mkOfSeed(hkdf(hex(V.inputs.person.secret), info)) === k.public_key_multibase, `login: person key ${k.role}/${k.index} derives from the secret under the service's SCID`)
  }
  const person = firstEntry(V.person_log, (scid) => `${V.subject_method}:${scid}`)
  check(!person.error, `login: the person log is the log of its DID${person.error ? ': ' + person.error : ''}`)
  const pk = (role, index) => V.derivation.find((k) => k.role === role && k.index === index).public_key_multibase
  check(person.did === V.person_did && person.body.parameters.updateKeys[0] === pk('update', 0) && person.loginKey === pk('auth', 0), 'login: the person log names the derived update key and login key')
  check(person.body.parameters.nextKeyHashes[0] === mh(Buffer.from(pk('update', 1), 'utf8')), 'login: the person log is bound to the next update key')
  const expected = { person, audience: PREFIX + V.service_did, nonce: V.inputs.nonce }
  check(readToken(V.id_token.compact, { ...expected, at: now }) === null, 'login: a service takes the ID token under the person log, its client_id and the nonce of the run')
  const tk = readJws(V.id_token.compact)
  check(tk !== null && jcs(tk.header) === jcs(V.id_token.header) && jcs(tk.payload) === jcs(V.id_token.payload), 'login: the ID token carries the stated header and claims')
  check(person.body.versionTime === V.inputs.time && tk !== null && tk.payload.iat === now && tk.payload.exp === now + LIMITS.token, 'login: the person log and the ID token are of the time of the run')
  check(V.post.content_type === 'application/x-www-form-urlencoded' && jcs(readForm(V.post.body)) === jcs({ did_log: V.person_log, id_token: V.id_token.compact, state: V.inputs.state }), 'login: the POST is a form, and its fields read back')
  check(V.service_reply.status === 200 && jcs(V.service_reply.body) === '{}', 'login: the service answers 200 with an empty JSON object (two devices: nothing to return to)')
  check(V.post.url === rp.redirect_uri && V.post.body === `id_token=${enc(V.id_token.compact)}&state=${enc(V.inputs.state)}&did_log=${enc(V.person_log)}`, 'login: the POST goes to redirect_uri with id_token, state and did_log')

  // the keys from the root
  const root = hex(J('vectors/identity-derivation.json').rootIkm)
  const secret = hkdf(root, 'rltp/v1/x-login-log/')
  check(K.service_did === V.service_did && K.subject_method === V.subject_method, 'login-keys: the keys are for the service and the method of the run')
  for (const k of K.keys) {
    const info = jcs({ index: k.index, method: 'did:webvh', profile: PROFILE, purpose: 'login identifier', role: k.role, scid: V.service_scid, subject_method: K.subject_method })
    check(mkOfSeed(hkdf(secret, info)) === k.public_key_multibase, `login-keys: ${k.role}/${k.index} derives from the root`)
  }

  // the cases
  check(C.profile === PROFILE && C.base === 'vectors/login.json', 'login-cases: the cases change the run')
  const judge = (c, stage) => check((stage === null) === c.accepted && (c.accepted || stage === c.stage), `login-cases: ${c.id} (${c.change}) is ${c.accepted ? 'taken' : `refused at ${c.stage}`}${(stage === null) === c.accepted && (c.accepted || stage === c.stage) ? '' : ` — the oracle says ${stage === null ? 'taken' : stage}`}`)
  for (const c of C.links) judge(c, readLink(c.link, app) ? null : 'link')
  for (const c of C.request_objects) judge(c, readRequest(c.compact, { service, clientId: c.outer_client_id ?? PREFIX + V.service_did, at: c.at }))
  for (const c of C.id_tokens) judge(c, readToken(c.compact, { ...expected, at: c.at }))
  for (const c of C.forms) {
    const fields = readForm(c.body)
    judge(c, fields === null ? 'form' : null)
    if (c.accepted) check(JSON.stringify(Object.keys(fields)) === JSON.stringify(c.fields) && Object.entries(c.values ?? {}).every(([k, v]) => fields[k] === v), `login-cases: ${c.id} gives the fields ${c.fields.join(', ')}${c.values ? ' with the stated values' : ''}`)
  }
  // a checker that was never shown to fail proves nothing: each family holds refusals at every stage it names
  const stages = (list) => [...new Set(list.filter((c) => !c.accepted).map((c) => c.stage))].sort().join(' ')
  check(stages(C.request_objects) === 'claims form header origin signature window', 'login-cases: Request Objects are refused at every stage')
  check(stages(C.id_tokens) === 'claims form header signature window', 'login-cases: ID tokens are refused at every stage')
  check([C.links, C.forms].every((list) => list.some((c) => c.accepted) && list.some((c) => !c.accepted)), 'login-cases: links and forms hold both kinds')
}
