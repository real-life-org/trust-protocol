#!/usr/bin/env node
// Generates vectors/continuity-mapping-2.json — the wire vector of
// continuity-mapping@2 (Trust 0.32 inventory 6840, 6880, 6940–6970, 6280,
// 6945; F-2 (ii); cases after inventory E-1 to E-5). The receiver's check
// is a pure function of the cases' inputs (lib/src/continuity-mapping.ts,
// checkMapping); the task continuity-mapping/0.2 is not registered yet.
//
// Two holders A and C, each tuple a pair context per side from a relationship
// nonce (Identity: label pair/<multihash(nonce)>, seeds HKDF(IKM,
// "rltp/anchor/{ed,x}/" || label)), IKM of vectors/identity-derivation.json.
// Every MAC and blinded entry below is computed here with node:crypto,
// independently of the library: deterministic, no clock, no randomness.
//
//   k_p   = HKDF(X25519(arrival), "rltp/visibility/blind/probe/" || probeSender || "/" || probeRecipient)   (6720)
//   entry = "u" || b64u(HMAC(k_p, receiver's own pair anchor of the named tuple))                       (6730, 6880)
//   mac1  = "u" || b64u(HMAC(HKDF(X25519(named), "rltp/visibility/mac/cont1"), JCS(body)))              (6880)
//   mac2  = "u" || b64u(HMAC(HKDF(X25519(arrival), "rltp/visibility/mac/cont2"), JCS(body)))            (6880)
//
//   usage: node scripts/gen-continuity-mapping-2-vector.mjs [--check]   (from repo root)
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'vectors/continuity-mapping-2.json')
const CHECK = process.argv.includes('--check')
const J = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'))
const assert = (c, m) => { if (!c) { console.error(`gen-continuity-mapping-2-vector: ${m}`); process.exit(1) } }

// ── primitives (Trust 2.1) ───────────────────────────────────────────────
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const b58 = (b) => { let n = BigInt('0x' + Buffer.from(b).toString('hex')), s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n } for (const x of b) { if (x === 0) s = '1' + s; else break } return s }
const jcs = (o) => Array.isArray(o) ? '[' + o.map(jcs).join(',') + ']'
  : (o && typeof o === 'object') ? '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + jcs(o[k])).join(',') + '}'
  : JSON.stringify(o)
const sha = (b) => crypto.createHash('sha256').update(b).digest()
const hkdf = (ikm, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), 32))
const hmacU = (k, s) => 'u' + crypto.createHmac('sha256', k).update(Buffer.from(s, 'utf8')).digest('base64url')
const privEd = (seed) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' })
const privX = (seed) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), seed]), format: 'der', type: 'pkcs8' })
const pubRaw = (priv) => { const s = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }); return s.subarray(s.length - 32) }
const ecdh = (a, b) => crypto.diffieHellman({ privateKey: privX(a), publicKey: crypto.createPublicKey(privX(b)) })

const IKM = Buffer.from(J('vectors/identity-derivation.json').rootIkm, 'hex')
const context = (nonceHex) => {
  const label = 'pair/u' + Buffer.concat([Buffer.from([0x12, 0x20]), sha(Buffer.from(nonceHex, 'hex'))]).toString('base64url')
  const ed = hkdf(IKM, 'rltp/anchor/ed/' + label), x = hkdf(IKM, 'rltp/anchor/x/' + label)
  return { nonce: nonceHex, label, x, anchor: 'did:key:z' + b58(Buffer.concat([Buffer.from([0xed, 0x01]), pubRaw(privEd(ed))])) }
}

// ── tuples ───────────────────────────────────────────────────────────────
// Each tuple: A's and C's pair context. The record anchor of a tuple is
// the smaller of its two pair anchors (2290); `variant` steps the nonces
// until a case's rank order holds, and the vector records the nonces.
const T = {}
const tuple = (id, variant = 0) => {
  const n = (side) => sha(Buffer.from(`continuity-mapping-2/${id}/${side}/${variant}`, 'utf8')).toString('hex')
  const A = context(n('A')), C = context(n('C'))
  const shared = ecdh(A.x, C.x)
  assert(shared.equals(ecdh(C.x, A.x)) && !shared.every((b) => b === 0), `tuple ${id}: X25519`)
  T[id] = { id, A, C, shared, record: A.anchor < C.anchor ? A.anchor : C.anchor }
  return T[id]
}
/** the first variant of `id` whose record anchor relates to `than`'s as `lower` says */
const ranked = (id, than, lower) => {
  for (let v = 0; v < 64; v++) {
    const t = tuple(id, v)
    if ((t.record < T[than].record) === lower) return t
  }
  assert(false, `no variant of ${id} ranks as asked`)
}
const other = (side) => (side === 'A' ? 'C' : 'A')

// E-1: σ and τ, set (1) σ's record anchor smaller, set (2) τ's
tuple('sigma1'); ranked('tau1', 'sigma1', false)
tuple('sigma2'); ranked('tau2', 'sigma2', true)
// E-2, E-3, E-4: a 0.31 chain P0 → P1 (head P1) and a fresh τ; set (2) flips τ against P1
tuple('P0'); tuple('P1'); ranked('tau', 'P1', false); ranked('tauR', 'P1', true)
// E-5: β with α1 and α2 in A's frozen list of β
tuple('alpha1'); tuple('alpha2'); tuple('beta')
// R6: ρ paired with τ outside the candidate relation
tuple('rho')

// ── the mapping, built by the sender ─────────────────────────────────────
const NOW = '2026-11-01T12:00:00Z'
const kp = (t, probeSender) => hkdf(t.shared, `rltp/visibility/blind/probe/${t[probeSender].anchor}/${t[other(probeSender)].anchor}`)
/** the entry of `receiver`'s own probe on `arrival` for the named tuple */
const entryOf = (receiver, arrival, named) => hmacU(kp(T[arrival], receiver), T[named][receiver].anchor)
const macs = (named, arrival, body) => ({
  mac1: hmacU(hkdf(T[named].shared, 'rltp/visibility/mac/cont1'), jcs(body)),
  mac2: hmacU(hkdf(T[arrival].shared, 'rltp/visibility/mac/cont2'), jcs(body)),
})
/** sender → its counterpart, on `arrival`, naming `named` by `form` */
const mapping = (sender, arrival, named, form, revision = '1', over = {}) => {
  const receiver = other(sender)
  const name = form === 'entry' ? { entry: entryOf(receiver, arrival, named) } : { prior: T[named][sender].anchor }
  const body = { type: 'continuity-mapping@2', ...name, next: T[arrival][sender].anchor, to: T[arrival][receiver].anchor, revision, issuedAt: NOW, ...over }
  for (const k of Object.keys(over)) if (over[k] === undefined) delete body[k]
  return { body, proof: macs(named, arrival, body) }
}
/** the intermediates of one issued mapping, for byte-level replay */
const intermediates = (sender, arrival, named, m) => {
  const receiver = other(sender)
  const out = { jcs: jcs(m.body), mac1Key: hkdf(T[named].shared, 'rltp/visibility/mac/cont1').toString('hex'), mac2Key: hkdf(T[arrival].shared, 'rltp/visibility/mac/cont2').toString('hex') }
  if ('entry' in m.body) out.kp = kp(T[arrival], receiver).toString('hex')
  return out
}

// ── cases ────────────────────────────────────────────────────────────────
// input.* names tuples by id; the test builds each tuple as the receiver
// holds it: { own: receiver's anchor, counterpart: sender's anchor,
// shared }. `fixture` changes it: keysGone (shared null), zero (an all-zero
// secret), alias ({ id, of, keep: 'own' | 'counterpart' }: a further tuple
// carrying one anchor of `of`, for the ambiguity cases).
const cases = []
const ok = (other, named, kind = 'new') => ({ ok: true, other, named, kind })
const REF = (step) => ({ ok: false, step })
const add = (name, rules, receiver, input, artifact, expect, extra = {}) =>
  cases.push({ name, rules, receiver, input: { list: [], mutual: [], takenOver: [], held: [], ...input }, artifact, expect, ...extra })
const pos = (name, rules, sender, arrival, named, form, input, extra = {}) => {
  const m = mapping(sender, arrival, named, form)
  add(name, rules, other(sender), { arrival, ...input }, m, ok(named, form), { issued: { sender, arrival, named, form, ...intermediates(sender, arrival, named, m) }, ...extra })
  return m
}

// E-1 (6802, 6806, 6960, 6880, 6970; H-1 to H-4): A opened σ before τ, C τ before σ
for (const [s, t, set] of [['sigma1', 'tau1', 1], ['sigma2', 'tau2', 2]]) {
  const rank = `set (${set}): record anchor of ${T[s].record < T[t].record ? 'σ' : 'τ'} smaller`
  pos(`E-1(c) set ${set}: C's mapping on the hit, on τ, entry naming σ; A resolves it in its own list of τ`, ['6840', '6960', '6970'], 'C', t, s, 'entry', { list: [s] }, { note: rank })
  pos(`E-1(c) set ${set}: A's answer on τ, prior naming σ; C resolves it only as a mutual candidate (6802)`, ['6802', '6960'], 'A', t, s, 'prior', { mutual: [s] }, { note: rank })
  add(`E-1(f) set ${set}: the same answer where σ is neither in C's list of τ nor a mutual candidate`, ['6960', '6945'], 'C', { arrival: t }, mapping('A', t, s, 'prior'), REF(4))
  add(`E-4(n) set ${set}: an entry naming a tuple that is only a mutual candidate of the arrival tuple`, ['6960', '6945'], 'C', { arrival: t, mutual: [s] }, mapping('A', t, s, 'entry'), REF(4))
}

// E-2 and E-3 (6840, 6880, 6975): the hit mappings over {τ, P1} both ways, both rank orders
for (const [t, set] of [['tau', 1], ['tauR', 2]]) {
  const rank = `set (${set}): record anchor of ${T[t].record < T.P1.record ? 'τ' : 'P1'} smaller; mac1 stays under P1 and mac2 under τ in either order`
  pos(`E-2 set ${set}: A's mapping on its hit, on τ, entry naming P1`, ['6840', '6880', '6970'], 'A', t, 'P1', 'entry', { list: ['P1'] }, { note: rank })
  pos(`E-2 set ${set}: C's mapping on its hit, on τ, entry naming P1`, ['6840', '6880', '6970'], 'C', t, 'P1', 'entry', { list: ['P1'] }, { note: rank })
  pos(`E-3(b) set ${set}: C's answer on τ, prior naming P1 from the list`, ['6840', '6960'], 'C', t, 'P1', 'prior', { list: ['P1'] }, { note: rank })
}

// E-4 (6940–6970, 6945): at A, C's mapping on τ over P1, before the union
const base = { arrival: 'tau', list: ['P1'] }
const forged = (form, over, named = 'P1') => mapping('C', 'tau', named, form, '1', over)
add('E-4(a): to is not A\'s anchor of τ (MACs over the changed body)', ['6950'], 'A', base, forged('entry', { to: T.P1.A.anchor }), REF(2))
add('E-4: next is not C\'s anchor of τ', ['6950'], 'A', base, forged('entry', { next: T.P1.C.anchor }), REF(3))
add('E-4: reflected, next and to swapped', ['6950'], 'A', base, forged('entry', { next: T.tau.A.anchor, to: T.tau.C.anchor }), REF(2))
add('E-4: arrived on another tuple than the one it names in next and to', ['6950'], 'A', { arrival: 'tauR', list: ['P1'] }, forged('prior', {}), REF(2))
add('E-4(b): prior outside the candidate relation (P0, keyed)', ['6960'], 'A', { ...base, tuplesAlso: ['P0'] }, mapping('C', 'tau', 'P0', 'prior'), REF(4))
add('E-4(n): entry for an anchor outside A\'s frozen list of τ (P0)', ['6960'], 'A', { ...base, tuplesAlso: ['P0'] }, mapping('C', 'tau', 'P0', 'entry'), REF(4))
add('E-4(c): prior is the arrival tuple itself (listed too, so only the self-exclusion refuses it)', ['6960'], 'A', { ...base, list: ['P1', 'tau'] }, { ...(() => { const b = { type: 'continuity-mapping@2', prior: T.tau.C.anchor, next: T.tau.C.anchor, to: T.tau.A.anchor, revision: '1', issuedAt: NOW }; return { body: b, proof: macs('tau', 'tau', b) } })() }, REF(4))
{
  const b = mapping('C', 'tau', 'P1', 'entry').body
  const pad = 'u' + sha(Buffer.from('continuity-mapping-2/padding', 'utf8')).toString('base64url')
  const swapDir = hmacU(kp(T.tau, 'C'), T.P1.A.anchor)
  const otherCarrier = hmacU(kp(T.tauR, 'A'), T.P1.A.anchor)
  const otherSide = hmacU(kp(T.tau, 'A'), T.P1.C.anchor)
  for (const [what, entry] of [['a padding value', pad], ['the entry under k_p of the other direction (C\'s own probe)', swapDir], ['the entry under another carrier\'s k_p', otherCarrier], ['the counterpart anchor blinded instead of the own', otherSide]]) {
    const bb = { ...b, entry }
    add(`E-4(n): entry is ${what}`, ['6960', '6945'], 'A', base, { body: bb, proof: macs('P1', 'tau', bb) }, REF(4))
  }
}
{
  const m = mapping('C', 'tau', 'P1', 'entry')
  const k1tau = hmacU(hkdf(T.tau.shared, 'rltp/visibility/mac/cont1'), jcs(m.body))
  const k2p1 = hmacU(hkdf(T.P1.shared, 'rltp/visibility/mac/cont2'), jcs(m.body))
  add('E-4(d): mac1 under the arrival tuple\'s key', ['6970'], 'A', base, { body: m.body, proof: { ...m.proof, mac1: k1tau } }, REF(5))
  add('E-4(e): mac2 wrong (under the named tuple)', ['6970'], 'A', base, { body: m.body, proof: { ...m.proof, mac2: k2p1 } }, REF(5))
  add('E-4: mac1 and mac2 swapped', ['6970'], 'A', base, { body: m.body, proof: { mac1: m.proof.mac2, mac2: m.proof.mac1 } }, REF(5))
  add('E-4(f): the named tuple\'s ECDH output is all-zero', ['6970'], 'A', { ...base, fixture: { zero: ['P1'] } }, m, REF(5))
  add('E-4(f): the arrival tuple\'s ECDH output is all-zero', ['6970'], 'A', { ...base, fixture: { zero: ['tau'] } }, m, REF(5))
  add('E-4: the named tuple\'s keys are gone (6245 ended)', ['6970', '6245'], 'A', { ...base, fixture: { keysGone: ['P1'] } }, m, REF(5))
  add('E-4(o): entry swapped for prior, old MACs kept', ['6880'], 'A', base, { body: (({ entry, ...r }) => ({ ...r, prior: T.P1.C.anchor }))(m.body), proof: m.proof }, REF(5))
  add('E-4(q): two tuples of A\'s list carry the anchor the entry blinds', ['6960'], 'A', { ...base, list: ['P1', 'P1x'], fixture: { alias: [{ id: 'P1x', of: 'P1', keep: 'own' }] } }, m, REF(4))
  add('E-4: a prior that two tuples of the relation carry', ['6960'], 'A', { ...base, mutual: ['P1x'], fixture: { alias: [{ id: 'P1x', of: 'P1', keep: 'counterpart' }] } }, mapping('C', 'tau', 'P1', 'prior'), REF(4))
  // step 6
  const pair = ['P1', 'tau'].sort()
  const p2 = mapping('C', 'tau', 'P1', 'entry', '2')
  add('E-4(g): a lower revision in the pair scope', ['6270', '6280'], 'A', { ...base, held: [{ pair, revision: '2', body: jcs(p2.body) }] }, m, REF(6))
  add('E-4(h): the same revision, another body', ['6270'], 'A', { ...base, held: [{ pair, revision: '1', body: jcs(mapping('C', 'tau', 'P1', 'entry', '1', { issuedAt: '2026-11-01T12:00:01Z' }).body) }] }, m, REF(6))
  add('E-4(k): the same revision and body in a new document: a repeat', ['6970', '6975.3'], 'A', { ...base, held: [{ pair, revision: '1', body: jcs(m.body) }] }, m, ok('P1', 'entry', 'repeat'))
  add('E-4: a higher revision', ['6270'], 'A', { ...base, held: [{ pair, revision: '1', body: jcs(m.body) }] }, p2, ok('P1', 'entry'))
  add('E-4: a revision held for another pair does not bound this one (6280)', ['6280'], 'A', { ...base, held: [{ pair: ['P0', 'tau'], revision: '9', body: '{}' }] }, m, ok('P1', 'entry'))
}
// step 1: the closed form
{
  const m = mapping('C', 'tau', 'P1', 'entry')
  const reMac = (b) => ({ body: b, proof: macs('P1', 'tau', b) })
  const both = { ...m.body, prior: T.P1.C.anchor }
  const none = (({ entry, ...r }) => r)(m.body)
  for (const [what, art] of [
    ['both entry and prior (E-4(o))', reMac(both)],
    ['neither entry nor prior (E-4(o))', reMac(none)],
    ['type continuity-mapping@1', reMac({ ...m.body, type: 'continuity-mapping@1' })],
    ['an extra member in the body', reMac({ ...m.body, via: T.P1.C.anchor })],
    ['an extra member in the proof', { ...m, proof: { ...m.proof, mac3: m.proof.mac1 } }],
    ['revision "0"', reMac({ ...m.body, revision: '0' })],
    ['revision with a leading zero', reMac({ ...m.body, revision: '01' })],
    ['issuedAt on 29 February of a common year (calendar check)', reMac({ ...m.body, issuedAt: '2027-02-29T12:00:00Z' })],
    ['an entry of 31 bytes', reMac({ ...m.body, entry: 'u' + Buffer.alloc(31, 7).toString('base64url') })],
    ['an entry in base64 with padding', reMac({ ...m.body, entry: Buffer.alloc(32, 7).toString('base64') })],
    ['a prior that is not a did:key', reMac({ ...none, prior: 'did:web:example.org' })],
  ]) add(`E-4 step 1: ${what}`, ['6940', '6880'], 'A', base, art, REF(1))
}

// E-5 (6280, 6970): two pairs on one carrier, entry and prior in one scope
{
  const in5 = { arrival: 'beta', list: ['alpha1', 'alpha2'] }
  const m1 = mapping('C', 'beta', 'alpha1', 'entry'), m2 = mapping('C', 'beta', 'alpha2', 'entry')
  const p1 = mapping('C', 'beta', 'alpha1', 'prior')
  cases.push({ name: 'E-5(a): two pairs on β, each revision 1, in both orders: both new', rules: ['6280', '6970'], receiver: 'A', sequence: true, input: { ...in5, mutual: [], takenOver: [], held: [] },
    orders: [[m1, m2], [m2, m1]], expect: [ok('alpha1', 'entry'), ok('alpha2', 'entry')] })
  cases.push({ name: 'E-5(b): entry and prior over {β, α1}, revision 1, other body: the second refused, in both orders', rules: ['6280', '6270'], receiver: 'A', sequence: true, input: { ...in5, mutual: [], takenOver: [], held: [] },
    orders: [[m1, p1], [p1, m1]], expect: 'first-new-second-refused' })
}

// R6 and 6200
add('R6: an answer naming ρ, a pair whose duty was taken up before, outside the candidate relation', ['R6', '6960'], 'A', { arrival: 'tau', list: ['P1'], takenOver: ['rho'] }, mapping('C', 'tau', 'rho', 'prior'), ok('rho', 'prior'))
add('R6: the same without the record of the duty taken up', ['R6', '6960'], 'A', { arrival: 'tau', list: ['P1'], tuplesAlso: ['rho'] }, mapping('C', 'tau', 'rho', 'prior'), REF(4))
add('R6: an entry never resolves over a taken-up pair', ['R6', '6960'], 'A', { arrival: 'tau', list: ['P1'], takenOver: ['rho'] }, mapping('C', 'tau', 'rho', 'entry'), REF(4))

// ── the vector ───────────────────────────────────────────────────────────
const tuples = {}
for (const t of Object.values(T)) tuples[t.id] = { A: { relationshipNonce: t.A.nonce, label: t.A.label, anchor: t.A.anchor }, C: { relationshipNonce: t.C.nonce, label: t.C.label, anchor: t.C.anchor }, shared: t.shared.toString('hex'), recordAnchor: t.record }
const vector = {
  description: 'continuity-mapping@2 (Trust 0.32 inventory 6840, 6880, 6940–6970, 6280, 6945; F-2 (ii)): body { type, entry | prior, next, to, revision, issuedAt }, proof { mac1, mac2 }. HKDF-SHA-256 with empty salt, 32 bytes; HMAC-SHA-256 in the "u" + base64url form. k_p = HKDF(X25519(arrival tuple), "rltp/visibility/blind/probe/" || probe sender anchor || "/" || probe recipient anchor); entry = HMAC(k_p of the receiver\'s sending direction, the receiver\'s own pair anchor of the named tuple); mac1 = HMAC(HKDF(X25519(named tuple), "rltp/visibility/mac/cont1"), JCS(body)); mac2 = HMAC(HKDF(X25519(arrival tuple), "rltp/visibility/mac/cont2"), JCS(body)). Each case is the receiver\'s check: input names tuples by id, each held by the receiver as { own: its anchor, counterpart: the sender\'s anchor, shared }; `fixture` changes that view (keysGone, zero, alias; tuplesAlso adds tuples outside every list). Every refusal is one value (6945); `step` names the step that refuses it. Unregistered: the task continuity-mapping/0.2 is not taken up by the library yet. Regenerate: node scripts/gen-continuity-mapping-2-vector.mjs (deterministic).',
  source: 'BIP-39 test mnemonic of vectors/identity-derivation.json; each tuple side is a distinct pair context from the listed relationship nonce',
  now: NOW,
  tuples,
  cases,
}
const text = JSON.stringify(vector, null, 2) + '\n'
if (CHECK) {
  assert(readFileSync(OUT, 'utf8') === text, 'vectors/continuity-mapping-2.json is stale; regenerate it')
  console.log('gen-continuity-mapping-2-vector: up to date')
} else {
  writeFileSync(OUT, text)
  console.log(`gen-continuity-mapping-2-vector: ${cases.length} cases written`)
}
