// continuity-mapping@2 — the mapping of the set model (Trust 0.32 inventory
// 6840, 6880, 6940–6970, 6280; F-2 (ii)): issued and checked as pure
// functions over raw X25519 shared secrets. A holder takes the task
// continuity-mapping/0.2 only where its state carries the recognition
// register (trust/recognition-wire.ts, trust-protocol#271); for every
// other holder the type is unknown. Vectors:
// vectors/continuity-mapping-2.json.
//
//   body  = { type: "continuity-mapping@2", entry | prior, next, to, revision, issuedAt }
//   entry = HMAC(k_p, a): the entry of the receiver's own probe on the
//           arrival tuple that the sender matched; k_p of the receiver's
//           sending direction (6720), a the receiver's own pair anchor of
//           the named tuple (6730)
//   prior = the sender's own pair anchor of the named tuple, in the clear
//   mac1  = HMAC(HKDF(ECDH(named tuple), "rltp/visibility/mac/cont1"), JCS(body))
//   mac2  = HMAC(HKDF(ECDH(arrival tuple), "rltp/visibility/mac/cont2"), JCS(body))
//
// `next` and `to` name the arrival tuple (the sender's and the receiver's
// pair anchor), `entry` or `prior` the other tuple of the pair, whichever
// is older or ranks higher. A mapping on a hit names by `entry`, an answer
// to a verified counterpart mapping and the redelivery over a migrated
// edge by `prior` (6840).
import { jcs, makeValidator, calOK } from './core.js'
import { SCHEMAS } from './schemas.js'
import { macU, macKey, macUBy } from './anchor.js'
import { probeKeyOf, blindPrior, continuityMacKeys } from './continuity.js'
import type { VisibilityContinuityMapping2 } from './wire.js'

const VAL = makeValidator(SCHEMAS)
const SCHEMA = 'visibility-continuity-mapping-2.schema.json'

export const CONTINUITY_MAPPING_2 = 'continuity-mapping@2'

export type Mapping2 = VisibilityContinuityMapping2
export type Mapping2Body = Mapping2['body']

/** Step 1 of 6940: the closed @2 form with exactly one of `entry` and
 *  `prior`, and a calendar-valid `issuedAt`. Never throws. */
export function mapping2FormOk (m: unknown): m is Mapping2 {
  try {
    return VAL.validate(m, SCHEMAS[SCHEMA]!, SCHEMAS[SCHEMA]!).length === 0 && calOK((m as Mapping2).body.issuedAt)
  } catch {
    return false
  }
}

const zero = (b: Uint8Array): boolean => b.every((x) => x === 0)
const secretOk = (b: unknown): b is Uint8Array => b instanceof Uint8Array && b.length === 32 && !zero(b)
/** An own copy of a secret, or null if it is not bytes (Bauregel 6: `new Uint8Array`, never `.slice()`). */
const copySecret = (b: unknown): Uint8Array | null => (b instanceof Uint8Array ? new Uint8Array(b) : null)
/** One snapshot of a list from outside, each element read exactly once; every
 *  check runs on the snapshot, never on the list again (Bauregel 5, 6). */
const snapshot = (x: unknown): unknown[] | null => (Array.isArray(x) ? Array.from(x as unknown[]) : null)
const strings = (x: unknown): string[] | null => {
  const s = snapshot(x)
  return s !== null && s.every((v) => typeof v === 'string') ? s as string[] : null
}

/**
 * The issuer's mapping over `body`: mac1 under the secret of the named
 * tuple, mac2 under that of the arrival tuple (6880). Its postcondition is
 * the receiver's step 1; the rest of the receiver's decision (its candidate
 * relation, its revision history) the issuer cannot know.
 */
export async function issueMapping (body: Mapping2Body, sharedNamed: Uint8Array, sharedArrival: Uint8Array, subtle?: SubtleCrypto): Promise<Mapping2> {
  const b = JSON.parse(jcs(body)) as Mapping2Body
  const named = copySecret(sharedNamed), arrival = copySecret(sharedArrival)
  // the receiver refuses any other secret at step 5 (6970): the issuer takes none it could not verify under
  if (!secretOk(named) || !secretOk(arrival)) throw new RangeError('issueMapping: each pair secret is 32 bytes, not all zero (6970)')
  const { k1, k2 } = await continuityMacKeys(named, arrival, subtle)
  const msg = jcs(b)
  const m: Mapping2 = { body: b, proof: { mac1: await macU(k1, msg, subtle), mac2: await macU(k2, msg, subtle) } }
  if (!mapping2FormOk(m)) throw new Error('issueMapping: the mapping does not pass step 1 of 6940')
  return m
}

/**
 * The `entry` a mapping on a hit names (6840, 6880): the counterpart's probe
 * on the arrival tuple blinded its own pair anchors under k_p of its sending
 * direction; the entry for the matched tuple is HMAC(k_p, that tuple's
 * counterpart anchor). Returned only if the kept probe carries it, so a hit
 * the probe does not confirm yields no mapping (never a guess, never a
 * `prior` in its place).
 */
export async function hitEntry (
  sharedArrival: Uint8Array,
  arrival: { own: string, counterpart: string },
  matchedCounterpart: string,
  blinded: readonly string[],
  subtle?: SubtleCrypto,
): Promise<string | null> {
  // everything copied before the first await (Bauregel 6): the probe checked is the probe read
  const shared = copySecret(sharedArrival)
  const own = arrival.own, counterpart = arrival.counterpart
  const kept = new Set((snapshot(blinded) ?? []).filter((x) => typeof x === 'string'))
  if (!secretOk(shared) || typeof own !== 'string' || typeof counterpart !== 'string' || typeof matchedCounterpart !== 'string') return null
  const k = await probeKeyOf(shared, counterpart, own, subtle)
  const e = await blindPrior(k, matchedCounterpart, subtle)
  return kept.has(e) ? e : null
}

/** What a reading is told apart by begins with this: no anchor does, so it is never the MAC of an entry. */
const NAMES_READ = 'rltp/probe-read\n'
const MEMO_ANCHORS = 1 << 14, MEMO_READINGS = 1 << 12

/**
 * What `keptNames` found, kept for as long as the process lives: per reading (one probe under one key) and
 * counterpart anchor, whether the probe names it. Whether a probe names an anchor follows from the key, the probe
 * and the anchor alone, so an answer kept is the answer computed; a holder that reads its kept probes again
 * after a new tuple then computes only what the new tuple adds. It holds no secret and no entry of a probe: a
 * reading is named by a MAC under the probe key, an anchor by a number, an answer by a bit. Past its bounds it
 * forgets everything and fills again.
 */
export class NamesMemo {
  #anchors = new Map<string, number>()
  #readings = new Map<string, { seen: Uint8Array, hit: Uint8Array }>()
  /** true or false as read before; undefined where this was not read. */
  get (reading: string, anchor: string): boolean | undefined {
    const i = this.#anchors.get(anchor), r = this.#readings.get(reading)
    if (i === undefined || r === undefined || (i >> 3) >= r.seen.length || (r.seen[i >> 3]! & (1 << (i & 7))) === 0) return undefined
    return (r.hit[i >> 3]! & (1 << (i & 7))) !== 0
  }
  set (reading: string, anchor: string, hit: boolean): void {
    if ((!this.#anchors.has(anchor) && this.#anchors.size >= MEMO_ANCHORS) || (!this.#readings.has(reading) && this.#readings.size >= MEMO_READINGS)) { this.#anchors.clear(); this.#readings.clear() }
    let i = this.#anchors.get(anchor)
    if (i === undefined) { i = this.#anchors.size; this.#anchors.set(anchor, i) }
    let r = this.#readings.get(reading)
    if (r === undefined) { r = { seen: new Uint8Array(0), hit: new Uint8Array(0) }; this.#readings.set(reading, r) }
    if ((i >> 3) >= r.seen.length) {
      const n = Math.max(32, 2 * ((i >> 3) + 1)), seen = new Uint8Array(n), was = new Uint8Array(n)
      seen.set(r.seen); was.set(r.hit); r.seen = seen; r.hit = was
    }
    r.seen[i >> 3]! |= 1 << (i & 7)
    if (hit) r.hit[i >> 3]! |= 1 << (i & 7)
    else r.hit[i >> 3]! &= ~(1 << (i & 7))
  }
}

/**
 * The held tuples a kept probe names: those whose counterpart anchor the
 * probe on the arrival tuple blinds. The same test as `hitEntry`, for every
 * tuple at once: a tuple is named exactly where `hitEntry` gives its entry.
 * The probe key is that of the arrival tuple alone, so it is derived and
 * imported once, and each held tuple costs one MAC, one after the other; a
 * holder that starts its register reads every kept probe against every
 * tuple it holds. With `memo`, what an earlier reading under it found is taken from there, at the cost of one
 * more MAC per probe (over the probe, which names the reading).
 * `held`: the other tuples the holder holds, each by its local identity and
 * the counterpart's anchor of it. Never throws; without a usable secret it
 * names nothing.
 */
export async function keptNames (
  sharedArrival: Uint8Array,
  arrival: { own: string, counterpart: string },
  held: ReadonlyArray<{ id: string, counterpart: string }>,
  blinded: readonly string[],
  subtle?: SubtleCrypto,
  memo?: NamesMemo,
): Promise<string[]> {
  // everything copied before the first await (Bauregel 6)
  const list: Array<{ id: string, counterpart: string }> = []
  for (const h of snapshot(held) ?? []) {
    if (h === null || typeof h !== 'object') continue
    const id: unknown = (h as { id: unknown }).id, counterpart: unknown = (h as { counterpart: unknown }).counterpart
    if (typeof id === 'string' && typeof counterpart === 'string') list.push({ id, counterpart })
  }
  const probe = [...(snapshot(blinded) ?? [])], shared = copySecret(sharedArrival), at = { own: arrival.own, counterpart: arrival.counterpart }
  const kept = new Set(probe.filter((x) => typeof x === 'string'))
  if (!secretOk(shared) || typeof at.own !== 'string' || typeof at.counterpart !== 'string' || kept.size === 0 || list.length === 0) return []
  const k = await macKey(await probeKeyOf(shared, at.counterpart, at.own, subtle), subtle)
  // one MAC at a time: a crypto provider that carries few operations at once must not see them all together,
  // or a start would fail on the same load at every attempt
  const out: string[] = []
  // what was read before is not read again: the reading is told apart by the key and the probe together
  const read = memo ? await macUBy(k, NAMES_READ + [...kept].sort().join('\n'), subtle) : null
  for (const h of list) {
    let hit = read === null ? undefined : memo!.get(read, h.counterpart)
    if (hit === undefined) {
      hit = kept.has(await macUBy(k, h.counterpart, subtle))
      if (read !== null) memo!.set(read, h.counterpart, hit)
    }
    if (hit) out.push(h.id)
  }
  return [...new Set(out)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

// ── the receiver's check (6940 steps 1 to 6) ───────────────────────────

/** An own tuple as the check sees it: its stable local identity, both pair
 *  anchors, and the raw X25519 secret of its pair keys, or null where the
 *  keys are gone (such a tuple is never resolved, 6245, C.1 Übergang (3)). */
export interface CheckTuple { own: string, counterpart: string, shared: Uint8Array | null }

/** What the counterpart last had accepted over one pair: the revision and
 *  the JCS of the body (6280: per sender and resolved pair). */
export interface HeldMapping { pair: readonly [string, string], revision: string, body: string }

export interface CheckInput {
  /** the artifact as received, unchecked */
  artifact: unknown
  /** the local identity of the tuple the mapping arrived on */
  arrival: string
  /** the own tuples the check may read, by local identity */
  tuples: Readonly<Record<string, CheckTuple>>
  /** the arrival tuple's frozen candidate list (2300): `entry` resolves only here */
  list: readonly string[]
  /** the tuples whose own frozen list names the arrival tuple (6802) */
  mutual: readonly string[]
  /** tuples paired with the arrival tuple whose duty was ever taken up
   *  (R6; its own record, not `duty !== none`) */
  takenOver: readonly string[]
  /** what this counterpart had last accepted, at most one standing per
   *  unordered pair; two different entries for one pair, in whichever
   *  order or orientation, refuse the mapping */
  held: readonly HeldMapping[]
}

export type CheckResult =
  | { ok: false }
  | { ok: true, pair: readonly [string, string], other: string, arrival: string, named: 'entry' | 'prior', kind: 'new' | 'repeat', revision: string, body: string }

/** Every refusal of steps 1 to 6 is this one value (6945). */
export const REFUSED: CheckResult = Object.freeze({ ok: false as const })

/** The unordered pair of two local identities, the scope key of 6280. */
export const pairKey = (a: string, b: string): readonly [string, string] => (a < b ? [a, b] : [b, a])

const scopeKey = (p: readonly [string, string]): string => JSON.stringify(p)

type Own = { own: string, counterpart: string, shared: Uint8Array | null }

/** The caller's input, copied before the first await (Bauregel 6); step 1
 *  is checked on the copy, so what is checked is what is kept. */
function copyInput (input: CheckInput): { m: Mapping2, arrival: string, tuples: Map<string, Own>, list: string[], mutual: string[], takenOver: string[], held: Map<string, { revision: string, body: string }> } | null {
  if (input === null || typeof input !== 'object') return null
  const copy: unknown = JSON.parse(jcs(input.artifact))
  if (!mapping2FormOk(copy)) return null
  const m = copy
  const arrival: unknown = input.arrival
  if (typeof arrival !== 'string') return null
  const tuples = new Map<string, Own>()
  const given: unknown = input.tuples
  if (given === null || typeof given !== 'object') return null
  for (const [id, t] of Object.entries(given as Record<string, CheckTuple>)) {
    if (t === null || typeof t !== 'object') return null
    // each field read once: what is checked is what is kept
    const own: unknown = t.own, counterpart: unknown = t.counterpart, shared: unknown = t.shared
    if (typeof own !== 'string' || typeof counterpart !== 'string') return null
    if (shared !== null && !(shared instanceof Uint8Array)) return null
    tuples.set(id, { own, counterpart, shared: shared === null ? null : new Uint8Array(shared) })
  }
  const list = strings(input.list), mutual = strings(input.mutual), takenOver = strings(input.takenOver)
  const heldIn = snapshot(input.held)
  if (!list || !mutual || !takenOver || !heldIn) return null
  const held = new Map<string, { revision: string, body: string }>()
  for (const h of heldIn as HeldMapping[]) {
    if (h === null || typeof h !== 'object') return null
    const pair = snapshot(h.pair), revision: unknown = h.revision, body: unknown = h.body
    if (pair === null || pair.length !== 2) return null
    const [a, b] = pair
    if (typeof a !== 'string' || typeof b !== 'string' || typeof revision !== 'string' || !/^[1-9][0-9]{0,17}$/.test(revision) || typeof body !== 'string') return null
    // one standing per sender and unordered pair (6280): two entries for one pair contradict each other
    // unless they are the same, and a contradiction is refused, never decided by input order
    const key = scopeKey(pairKey(a, b)), prev = held.get(key)
    if (prev && (prev.revision !== revision || prev.body !== body)) return null
    held.set(key, { revision, body })
  }
  return { m, arrival, tuples, list, mutual, takenOver, held }
}

/**
 * The receiver's check of a continuity-mapping@2, steps 1 to 6 of 6940, in
 * order. The calling reception has already checked the envelope, the exact
 * task URI and the recipient and issuer binding of the delivery document;
 * this check certifies none of that. It reads no state of its own: the
 * candidate relation, the key material and the revision history are its
 * input, and its result is the resolved pair with `new` or `repeat`, or the
 * one refusal for every step (6945). Activeness of a tuple is not read: a
 * deactivated tuple whose keys are kept is checked like a head (6200).
 * Never throws.
 */
export async function checkMapping (input: CheckInput, subtle?: SubtleCrypto): Promise<CheckResult> {
  let c: ReturnType<typeof copyInput>
  try {
    c = copyInput(input)
  } catch {
    return REFUSED
  }
  // step 1 (6940): the closed form, exactly one of entry and prior
  if (c === null) return REFUSED
  const { m, arrival } = c
  const at = c.tuples.get(arrival)
  if (!at || !secretOk(at.shared)) return REFUSED
  const b = m.body
  // steps 2 and 3 (6950): the tuple it arrived on
  if (b.to !== at.own || b.next !== at.counterpart) return REFUSED
  try {
    // step 4 (6960): exactly one other tuple
    let other: string | null = null
    if ('entry' in b) {
      const k = await probeKeyOf(at.shared, at.own, at.counterpart, subtle)
      const found = new Set<string>()
      for (const id of new Set(c.list)) {
        const t = c.tuples.get(id)
        if (!t || id === arrival) continue
        if ((await blindPrior(k, t.own, subtle)) === b.entry) found.add(id)
      }
      if (found.size !== 1) return REFUSED
      other = [...found][0]!
    } else {
      const found = new Set<string>()
      for (const id of new Set([...c.list, ...c.mutual, ...c.takenOver])) {
        const t = c.tuples.get(id)
        if (!t || id === arrival) continue
        if (t.counterpart === b.prior) found.add(id)
      }
      if (found.size !== 1) return REFUSED
      other = [...found][0]!
    }
    const named = c.tuples.get(other)!
    // step 5 (6970): both secrets non-zero; mac1 under the named tuple, mac2 under the arrival tuple
    if (!secretOk(named.shared)) return REFUSED
    const { k1, k2 } = await continuityMacKeys(named.shared, at.shared, subtle)
    const msg = jcs(b)
    if ((await macU(k1, msg, subtle)) !== m.proof.mac1) return REFUSED
    if ((await macU(k2, msg, subtle)) !== m.proof.mac2) return REFUSED
    // step 6 (6970, 6270, 6280): the revision rule within the resolved pair's scope
    const pair = pairKey(other, arrival)
    const h = c.held.get(scopeKey(pair))
    const rev = BigInt(b.revision)
    let kind: 'new' | 'repeat' = 'new'
    if (h) {
      const cur = BigInt(h.revision)
      if (rev < cur) return REFUSED
      if (rev === cur) {
        if (h.body !== msg) return REFUSED
        kind = 'repeat'
      }
    }
    return { ok: true, pair, other, arrival, named: 'entry' in b ? 'entry' : 'prior', kind, revision: b.revision, body: msg }
  } catch {
    return REFUSED
  }
}
