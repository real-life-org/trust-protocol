// shared-connect carriage: what a transport adapter asks before it acts on a frame of one enactment.
//
// The adapter carries frames (it packs, unpacks, sends); the decisions are made here, once, so that every
// adapter (the reference CLIs, the stdio side, an app's wire) decides the same way. An enactment has one
// counterpart, and everything turns on it:
//
//  - The counterpart: for the responder the link's `_from`, from the start; for the inviter the sender whose
//    proposal the flow machine took, pinned from the machine's own `proposed` event (`took`), so the gate never
//    decides differently from the machine about who it is. The counterpart is taken at any time, also after the
//    link expired, and it occupies no place in the provisional store below.
//  - Anyone else: a first contact, taken only while the link is live (`_exp` plus CLOCK_TOLERANCE_S), and only
//    by the inviter (the responder takes its counterpart alone). What a first contact leaves here is provisional:
//    the long form of a did:peer:4 that sent a frame which opened, kept so its short form reads later, in a store
//    of at most CARRIAGE_HELD_MAX that drops the least recently used. Nothing a first contact does can keep the
//    counterpart out.
//  - When: one clock, read in the step that decides.
//
// The order the adapter keeps: `sender(vid)` before it opens the frame (it needs the sender's keys); the frame
// opens under `peer.ed`; `opened(peer, kind)` decides; a document goes to the flow machine, and its result to
// `took(peer, result)`. A frame that does not open is never passed to `opened`, so it leaves nothing here.
import { CLOCK_TOLERANCE_S, canonicalVid, parsePeer, peer4Short, sameVid, type Peer2 } from './shared-connect.js'

/** At most this many long forms of first contacts are kept (least recently used first out); the counterpart's
 *  is kept apart and never dropped. */
export const CARRIAGE_HELD_MAX = 64

export type CarriageSender =
  | { ok: true, peer: Peer2 }
  | { ok: false, reason: 'not-a-peer-did' | 'not-the-counterpart' }

/** `invite`: a relationship-forming invite (XRFI); `control`: any other control frame (an XRFA); `direct`: a document */
export type CarriageFrameKind = 'invite' | 'control' | 'direct'

export type CarriageFrame =
  /** `answer`: an invite that was taken is answered with an accept (XRFA) */
  | { ok: true, answer: boolean }
  /** `after-expiry`: not the counterpart, and the link expired; `not-read`: a peer `sender` did not give, or no kind */
  | { ok: false, reason: 'after-expiry' | 'not-read' }

export interface CarriageGateInput {
  /** `responder`: frames from the counterpart alone; `inviter`: from the counterpart any time, a first contact
   *  while the link lives */
  role: 'inviter' | 'responder'
  /** the link's `_exp`, seconds since the epoch: the inviter's own, the one the responder read */
  exp: number
  /** the counterpart: the responder's is the link's `_from` (required); the inviter's, where it is known already
   *  (a gate made again after a restart, from the holder's view), else absent until `took` pins it. A long form
   *  when a did:peer:4. */
  counterpart?: string
  /** the clock, milliseconds since the epoch; Date.now when absent */
  now?: () => number
}

const longForm = (did: string): boolean => peer4Short(did) !== null && peer4Short(did) !== did
/** the event that the inviter took a proposal: the flow machine's `proposed`, or the holder's `sharedconnect.pending`
 *  (an adapter over `sharedConnectReceive` hands the holder's result) */
const tookProposal = (e: unknown): boolean => !!e && typeof e === 'object' && ((e as { kind?: unknown }).kind === 'proposed' || (e as { type?: unknown }).type === 'sharedconnect.pending')

export class CarriageGate {
  readonly #role: 'inviter' | 'responder'
  readonly #exp: number
  readonly #now: () => number
  #counterpart: string | null
  /** the counterpart's long form, when it is a did:peer:4 */
  #counterpartLong: string | null = null
  /** long forms of first contacts whose frames opened here, least recently used first */
  readonly #recent = new Map<string, string>()
  /** peers this gate gave out from `sender`: `opened` and `took` take no other */
  readonly #given = new WeakSet<Peer2>()

  constructor (input: CarriageGateInput) {
    const role = input?.role
    if (role !== 'inviter' && role !== 'responder') throw new TypeError("CarriageGate: role must be 'inviter' or 'responder'")
    const exp = input.exp
    if (typeof exp !== 'number' || !Number.isFinite(exp)) throw new TypeError('CarriageGate: exp must be a finite number of seconds')
    const counterpart = input.counterpart
    if (counterpart !== undefined && typeof counterpart !== 'string') throw new TypeError('CarriageGate: counterpart must be a string')
    if (role === 'responder' && counterpart === undefined) throw new TypeError("CarriageGate: the responder's counterpart (the link's _from) is required")
    const now = input.now ?? Date.now
    if (typeof now !== 'function') throw new TypeError('CarriageGate: now must be a function')
    this.#role = role
    this.#exp = exp
    this.#now = now
    this.#counterpart = counterpart ?? null
    if (counterpart !== undefined && longForm(counterpart)) this.#counterpartLong = counterpart
  }

  /** The enactment's clock, for every other check the adapter makes (the flow machine's `nowMs`). */
  now (): number { return this.#now() }

  /** Whether the link is live now: before `_exp` plus the clock tolerance. */
  live (): boolean { return this.#now() / 1000 < this.#exp + CLOCK_TOLERANCE_S }

  /** The counterpart as known so far, or null (the inviter, before the flow machine took a proposal). */
  counterpart (): string | null { return this.#counterpartLong ?? this.#counterpart }

  /** Read the sender a frame names, before the frame is opened. Never throws. */
  async sender (vid: unknown): Promise<CarriageSender> {
    const known = this.#counterpartLong ? [this.#counterpartLong, ...this.#recent.values()] : [...this.#recent.values()]
    let peer: Peer2 | null = null
    try { peer = await parsePeer(vid, known) } catch { peer = null }
    if (!peer) return { ok: false, reason: 'not-a-peer-did' }
    if (this.#role === 'responder' && !sameVid(peer.did, this.#counterpart)) return { ok: false, reason: 'not-the-counterpart' }
    this.#given.add(peer)
    return { ok: true, peer }
  }

  /** A frame from `peer` opened under its key: take it or not, in one step at one reading of the clock. The
   *  counterpart's at any time; anyone else's only while the link lives, and then its long form is kept
   *  provisionally. Call it only for a frame that opened, with the peer `sender` gave for it. Never throws. */
  opened (peer: Peer2, kind: CarriageFrameKind): CarriageFrame {
    if (!peer || typeof peer !== 'object' || !this.#given.has(peer)) return { ok: false, reason: 'not-read' }
    if (kind !== 'invite' && kind !== 'control' && kind !== 'direct') return { ok: false, reason: 'not-read' }
    const counterpart = this.#counterpart !== null && sameVid(peer.did, this.#counterpart)
    if (!counterpart && !this.live()) return { ok: false, reason: 'after-expiry' }
    if (!counterpart) {
      // a first contact: keep its long form, or mark it used where the frame named it by its short form
      const long = longForm(peer.did) ? peer.did : this.#recent.get(canonicalVid(peer.did))
      if (long) this.#remember(long)
    }
    return { ok: true, answer: kind === 'invite' }
  }

  /** The result for a document from `peer`, the flow machine's or the holder's (`sharedConnectReceive`): where it
   *  took this sender's proposal (`proposed`, or the holder's `sharedconnect.pending`), the sender is the inviter's
   *  counterpart from now on. The machine's own decision, so the
   *  two never differ; nothing else here records anything. True when `peer` is the counterpart after the call.
   *  Never throws. */
  took (peer: Peer2, result: unknown): boolean {
    if (!peer || typeof peer !== 'object' || !this.#given.has(peer)) return false
    if (this.#role === 'inviter' && this.#counterpart === null) {
      const events = (result as { events?: unknown } | null | undefined)?.events
      if (Array.isArray(events) && events.some(tookProposal)) {
        this.#counterpart = peer.did
        const long = longForm(peer.did) ? peer.did : [...this.#recent.values()].find((l) => sameVid(l, peer.did)) ?? null
        if (long) { this.#counterpartLong = long; this.#recent.delete(canonicalVid(long)) }
      }
    }
    return this.#counterpart !== null && sameVid(peer.did, this.#counterpart)
  }

  /** keep a first contact's long form, most recently used last; the least recently used goes beyond the bound */
  #remember (long: string): void {
    const id = canonicalVid(long)
    this.#recent.delete(id)
    this.#recent.set(id, long)
    while (this.#recent.size > CARRIAGE_HELD_MAX) this.#recent.delete(this.#recent.keys().next().value as string)
  }
}
