// login/state — what the holder keeps per service the person logged into
// (`HolderState.logins`), and the rules of its change. Experimental.
//
// Of a service the holder keeps the head of its DID log, not the log:
// `versions` entries, the last of them with the `versionId` `head`. A
// `versionId` is chained to the content of every entry before it (the
// proofs are not part of the hash; the verifier checks them apart), so a
// log that was verified continues the head held exactly when it has at
// least `versions` entries and its entry number `versions` carries `head`
// (`relate`). The log itself is fetched and verified again at every login.
//
// Three rules, each at one place:
//
//   relate, refusal   how a verified log stands to the head held, and
//                     whether a request checked under it may be answered
//   goesOn            whether a new state of the slice may follow an old
//                     one: no service disappears, no head goes back, a
//                     deactivation stays, an identifier is never replaced
//   admit, advance    the only two ways the slice changes; each checks a
//                     changed slice with `goesOn` and `violations` before
//                     it returns it, and throws if the result breaks them
//                     (a defect of this module or of the identifier the
//                     caller wrote, never an answer to a service's input)
//
// The codec runs `serviceViolations` on every state it reads or writes
// (codec.ts, validator 7), so a state that loads is one these rules can
// continue.
//
// Nothing is kept for a service the person did not confirm: `advance` only
// looks a service up, `admit` is the confirmation. So what a link or a host
// names never fills the state.
//
// Pure and synchronous: no clock, no randomness, no key, no transport. The
// functions never change what they are given.

import { jcs } from '../core.js'
import type { LoginIdentity, LoginService, LoginsState } from '../state.js'
import type { ServiceFacts } from './service.js'

/** What these rules read of a verified service log (`serviceOf` of a `VerifiedService`). */
export type Seen = Pick<ServiceFacts, 'did' | 'scid' | 'versionIds' | 'deactivated'>

/** How a verified log stands to a head held. `behind` is a log shorter than the one held: with only
 *  the head kept it cannot be told from a log on another branch, and is refused the same way. */
export type Relation = 'same' | 'extends' | 'behind' | 'diverges'

/** The one rule for "the verified log is the one held or continues it". */
export function relate (held: Readonly<{ versions: number, head: string }>, versionIds: readonly string[]): Relation {
  if (versionIds.length < held.versions) return 'behind'
  if (versionIds[held.versions - 1] !== held.head) return 'diverges'
  return versionIds.length === held.versions ? 'same' : 'extends'
}

const heldOf = (logins: Readonly<LoginsState>, scid: string): LoginService | undefined =>
  Object.hasOwn(logins.services, scid) ? logins.services[scid] : undefined

/** Why a request checked under `seen` may not be answered, or null. */
export type Refusal =
  /** the verified head, or the head held, is deactivated */
  | 'deactivated'
  /** the verified log is not the one held and does not continue it */
  | 'newer'
  /** the SCID is held under another DID */
  | 'moved'

/**
 * The one rule for the state held against a verified service log: may a
 * request checked under `seen` be answered? An unknown service may, unless
 * its head is deactivated. A known one may if `seen` names the DID held, its
 * log is the one held or continues it, and neither head is deactivated.
 * Every gate before the transport asks this function, and `admit` and
 * `advance` decide with it.
 */
export function refusal (logins: Readonly<LoginsState>, seen: Seen): Refusal | null {
  const held = heldOf(logins, seen.scid)
  if (held !== undefined) {
    if (held.did !== seen.did) return 'moved'
    const r = relate(held, seen.versionIds)
    if (r === 'behind' || r === 'diverges') return 'newer'
    if (held.deactivated === true) return 'deactivated'
  }
  return seen.deactivated ? 'deactivated' : null
}

// ── what holds of one state ────────────────────────────────────────────

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const versionIdAt = (entry: unknown): unknown => (isObject(entry) ? entry.versionId : undefined)
/** The members of a did-log entry, by kind (did-log/log.ts `Entry`); what they say only `verify` judges. */
const entryShaped = (e: unknown): boolean => isObject(e) && typeof e.versionTime === 'string' && isObject(e.parameters) && isObject(e.state) &&
  Array.isArray(e.proof) && e.proof.length > 0 && e.proof.every(isObject)
/** No log has more entries than an array has elements; a greater number held could never be reached (`relate`). */
export const MAX_VERSIONS = 2 ** 32 - 1
const numbered = (versionId: unknown, n: number): boolean => typeof versionId === 'string' && versionId.startsWith(`${n}-`) && versionId.length > `${n}-`.length

/**
 * What holds of one service of the slice beyond its shape (the codec checks
 * the shape, then this): it stands under the SCID its DID names, its head is
 * the `versionId` of entry `versions`, its identifier has a log of entries
 * numbered from 1, each with the members of a did-log entry, and a key
 * counter no greater than the number of entries after the first. Returns the
 * breaches.
 */
export function serviceViolations (scid: string, s: Readonly<LoginService>): string[] {
  const out: string[] = []
  if (!s.did.startsWith(`did:webvh:${scid}:`)) out.push('the DID does not name this SCID')
  if (!Number.isSafeInteger(s.versions) || s.versions < 1 || s.versions > MAX_VERSIONS || !numbered(s.head, s.versions)) out.push(`the head is not the versionId of entry ${s.versions}`)
  if (s.deactivated !== undefined && s.deactivated !== true) out.push('deactivated is not true')
  const id = s.identity
  if (!Array.isArray(id.log) || id.log.length < 1) return [...out, 'the identifier has no log']
  const off = id.log.findIndex((e, i) => !numbered(versionIdAt(e), i + 1))
  if (off !== -1) out.push(`entry ${off + 1} of the identifier's log is not numbered ${off + 1}`)
  const bare = id.log.findIndex((e) => !entryShaped(e))
  if (bare !== -1) out.push(`entry ${bare + 1} of the identifier's log lacks a member of a log entry`)
  if (!Number.isSafeInteger(id.index) || id.index < 0 || id.index > id.log.length - 1) out.push('the key counter is not between 0 and the entries after the first')
  return out
}

/** `serviceViolations` of every service of the slice, each named by its SCID, in the order of the keys. */
export function violations (logins: Readonly<LoginsState>): string[] {
  return Object.keys(logins.services).sort().flatMap((scid) => serviceViolations(scid, logins.services[scid] as LoginService).map((d) => `${scid}: ${d}`))
}

// ── what holds between two states ──────────────────────────────────────

const sameEntry = (a: unknown, b: unknown): boolean => a === b || jcs(a) === jcs(b)

function identityGoesOn (before: Readonly<LoginIdentity>, after: Readonly<LoginIdentity>): string | null {
  if (after === before) return null
  if (after.index < before.index) return 'the key counter fell'
  if (after.log !== before.log) {
    if (after.log.length < before.log.length) return "the identifier's log got shorter"
    for (let i = 0; i < before.log.length; i++) if (!sameEntry(before.log[i], after.log[i])) return `entry ${i + 1} of the identifier's log changed`
  }
  return null
}

/**
 * The one rule for "a new state may follow an old one". Every service held
 * is still held, under the same DID; its head has not gone back (fewer
 * entries, or another `versionId` at the same number); a deactivation
 * stays; its identifier is the one held or continues it, entry for entry,
 * with no lower key counter. Returns the breaches, in the order of the keys.
 *
 * That a head with more entries continues the one held cannot be read from
 * two states: only the verified log shows it (`relate`), and `advance` is
 * the one place that moves a head.
 */
export function goesOn (before: Readonly<LoginsState>, after: Readonly<LoginsState>): string[] {
  const out: string[] = []
  if (after.services === before.services) return out
  for (const scid of Object.keys(before.services).sort()) {
    const b = before.services[scid] as LoginService
    const a = heldOf(after, scid)
    if (a === b) continue
    if (a === undefined) { out.push(`${scid}: a service held is gone`); continue }
    if (a.did !== b.did) out.push(`${scid}: the DID changed`)
    if (a.versions < b.versions || (a.versions === b.versions && a.head !== b.head)) out.push(`${scid}: the head went back`)
    if (b.deactivated === true && a.deactivated !== true) out.push(`${scid}: a deactivation was taken back`)
    const id = identityGoesOn(b.identity, a.identity)
    if (id !== null) out.push(`${scid}: ${id}`)
  }
  return out
}

// ── the two changes ────────────────────────────────────────────────────

/** A change of the slice: the new slice and what changed, or why nothing did. */
export type Step<Change extends string, Why extends string> =
  | { ok: true, logins: LoginsState, change: Change }
  | { ok: false, why: Why }

/** The postcondition of both changes, run on every slice they changed: it follows the state before and holds by itself. */
function settled (who: string, before: Readonly<LoginsState>, after: LoginsState): LoginsState {
  const broken = [...goesOn(before, after), ...violations(after)]
  if (broken.length > 0) throw new Error(`login/state ${who}: the result breaks the rules of the slice: ${broken[0]}`)
  return after
}

const headOf = (seen: Seen): { versions: number, head: string } => ({ versions: seen.versionIds.length, head: seen.versionIds[seen.versionIds.length - 1] as string })

/**
 * The person confirms the first login at a service: the service is kept
 * with the head it was verified under, and the identifier written for it.
 * Only for a service not held (`known`: an identifier is never replaced)
 * whose head is not deactivated. `identity` is copied.
 */
export function admit (logins: Readonly<LoginsState>, seen: Seen, identity: Readonly<LoginIdentity>): Step<'admitted', 'known' | 'deactivated'> {
  if (heldOf(logins, seen.scid) !== undefined) return { ok: false, why: 'known' }
  if (refusal(logins, seen) !== null) return { ok: false, why: 'deactivated' }
  const service: LoginService = {
    did: seen.did,
    ...headOf(seen),
    identity: { log: structuredClone(identity.log) as LoginIdentity['log'], index: identity.index },
  }
  // defineProperty writes an own member whatever the key is: `scid` is a key, never a path (`__proto__`)
  const services: Record<string, LoginService> = { ...logins.services }
  Object.defineProperty(services, seen.scid, { value: service, enumerable: true, writable: true, configurable: true })
  return { ok: true, logins: settled('admit', logins, { services }), change: 'admitted' }
}

/**
 * A verified log of a service that is held: the head moves to it if it
 * continues the one held, and a deactivated head is kept as such. For a
 * service not held nothing is kept (`unknown`), a deactivation neither. A
 * log that is not the one held and does not continue it changes nothing
 * (`newer`), nor does one under another DID (`moved`). A service held as
 * deactivated stays as it is.
 */
export function advance (logins: Readonly<LoginsState>, seen: Seen): Step<'none' | 'advanced' | 'deactivated', 'unknown' | 'newer' | 'moved'> {
  const held = heldOf(logins, seen.scid)
  if (held === undefined) return { ok: false, why: 'unknown' }
  const why = refusal(logins, seen)
  if (why === 'newer' || why === 'moved') return { ok: false, why }
  if (held.deactivated === true) return { ok: true, logins: logins as LoginsState, change: 'none' }
  const moves = relate(held, seen.versionIds) === 'extends'
  if (!moves && !seen.deactivated) return { ok: true, logins: logins as LoginsState, change: 'none' }
  const service: LoginService = { ...held, ...headOf(seen), ...(seen.deactivated ? { deactivated: true as const } : {}) }
  const after: LoginsState = { services: { ...logins.services, [seen.scid]: service } }
  return { ok: true, logins: settled('advance', logins, after), change: seen.deactivated ? 'deactivated' : 'advanced' }
}
