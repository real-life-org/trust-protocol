// shared-connect carriage: what a transport adapter asks before it acts on a frame of one enactment.
//
// The adapter carries frames (it packs, unpacks, sends); the decisions are made here, once, so that every
// adapter (the reference CLIs, the stdio side, an app's wire) decides the same way:
//
//  - Who sent it: a sender named by its did:peer:2, or by a did:peer:4 in its long form or, after its
//    introduction, its short form. A short form is read against the long forms this enactment has seen in a
//    frame that opened under them, never against one a sender only named (otherwise anyone could fill the
//    store). The responder knows its counterpart from the link and takes frames from it alone.
//  - Whether it is taken: a first contact (a sender with no relationship yet) only while the link is live,
//    its `_exp` plus CLOCK_TOLERANCE_S; a sender with a relationship at any time. A relationship forms with a
//    relationship-forming invite (XRFI), or with a document the flow machine took (`took`), never with one it
//    refused or ignored; the responder's counterpart has one from the start.
//  - When: one clock, read in the step that decides.
//
// The order the adapter keeps: `sender(vid)` before it opens the frame (it needs the sender's keys), then the
// frame opens under `peer.ed`, then `opened(peer, kind)` decides (and, for an invite or a control frame,
// records) in one step. For a document `opened` records nothing: the adapter hands the document to the flow
// machine and passes its result to `took(peer, result)`, which records the sender only if the machine took the
// document. A frame that does not open, and a document the machine refused, leave no trace here.
import { CLOCK_TOLERANCE_S, canonicalVid, parsePeer, peer4Short, sameVid, type Peer2 } from './shared-connect.js'

/** At most this many senders (canonical identities, by a long form or a relationship or both) are held for one
 *  enactment; a frame that would add one more is refused `full`. */
export const CARRIAGE_HELD_MAX = 64

export type CarriageSender =
  | { ok: true, peer: Peer2 }
  | { ok: false, reason: 'not-a-peer-did' | 'not-the-counterpart' }

/** `invite`: a relationship-forming invite (XRFI); `control`: any other control frame (an XRFA); `direct`: a document */
export type CarriageFrameKind = 'invite' | 'control' | 'direct'

export type CarriageFrame =
  /** `answer`: an invite that was taken is answered with an accept (XRFA) */
  | { ok: true, answer: boolean }
  /** `after-expiry`: a sender with no relationship after the link expired; `not-read`: a peer `sender` did not
   *  give; `full`: the enactment holds CARRIAGE_HELD_MAX senders already (invite and control frames; a document's
   *  sender is recorded by `took`, within the same cap) */
  | { ok: false, reason: 'after-expiry' | 'not-read' | 'full' }

export interface CarriageGateInput {
  /** the link's `_exp`, seconds since the epoch: the inviter's own, the one the responder read */
  exp: number
  /** the responder: the link's `_from`, the one sender it takes frames from (a long form when a did:peer:4) */
  counterpart?: string
  /** the clock, milliseconds since the epoch; Date.now when absent */
  now?: () => number
}

export class CarriageGate {
  readonly #exp: number
  readonly #counterpart: string | null
  readonly #now: () => number
  /** long forms of did:peer:4 senders whose frames opened here (and the counterpart's from the link) */
  readonly #known = new Set<string>()
  /** senders in a relationship, canonical form */
  readonly #related = new Set<string>()
  /** every sender held, by a long form or a relationship or both, canonical form: the one cap counts these */
  readonly #held = new Set<string>()
  /** peers this gate gave out from `sender`: `opened` takes no other */
  readonly #given = new WeakSet<Peer2>()

  constructor (input: CarriageGateInput) {
    const exp = input?.exp
    if (typeof exp !== 'number' || !Number.isFinite(exp)) throw new TypeError('CarriageGate: exp must be a finite number of seconds')
    const counterpart = input.counterpart
    if (counterpart !== undefined && typeof counterpart !== 'string') throw new TypeError('CarriageGate: counterpart must be a string')
    const now = input.now ?? Date.now
    if (typeof now !== 'function') throw new TypeError('CarriageGate: now must be a function')
    this.#exp = exp
    this.#now = now
    this.#counterpart = counterpart ?? null
    if (counterpart !== undefined) {
      if (peer4Short(counterpart) !== null && peer4Short(counterpart) !== counterpart) this.#known.add(counterpart)
      this.#related.add(canonicalVid(counterpart))
      this.#held.add(canonicalVid(counterpart))
    }
  }

  /** The enactment's clock, for every other check the adapter makes (the flow machine's `nowMs`). */
  now (): number { return this.#now() }

  /** Whether the link is live now: before `_exp` plus the clock tolerance. */
  live (): boolean { return this.#now() / 1000 < this.#exp + CLOCK_TOLERANCE_S }

  /** Read the sender a frame names, before the frame is opened. Never throws. */
  async sender (vid: unknown): Promise<CarriageSender> {
    let peer: Peer2 | null = null
    try { peer = await parsePeer(vid, this.#known) } catch { peer = null }
    if (!peer) return { ok: false, reason: 'not-a-peer-did' }
    if (this.#counterpart !== null && !sameVid(peer.did, this.#counterpart)) return { ok: false, reason: 'not-the-counterpart' }
    this.#given.add(peer)
    return { ok: true, peer }
  }

  /** A frame from `peer` opened under its key: take it or not, in one step at one reading of the clock; an invite
   *  or a control frame taken is recorded here, a document only by `took`. Call it only for a frame that opened,
   *  with the peer `sender` gave for it. Never throws. */
  opened (peer: Peer2, kind: CarriageFrameKind): CarriageFrame {
    if (!peer || typeof peer !== 'object' || !this.#given.has(peer)) return { ok: false, reason: 'not-read' }
    if (kind !== 'invite' && kind !== 'control' && kind !== 'direct') return { ok: false, reason: 'not-read' }
    const id = canonicalVid(peer.did)
    const related = this.#related.has(id)
    if (!related && !this.live()) return { ok: false, reason: 'after-expiry' }
    // a document: let through, record nothing (took records, after the flow machine took it)
    if (kind === 'direct') return { ok: true, answer: false }
    const long = peer4Short(peer.did) !== null && peer4Short(peer.did) !== peer.did
    const forms = kind === 'invite' && !related
    const learns = long && !this.#known.has(peer.did)
    // one cap over every sender held, whichever store it enters: a sender already held may be learned or related
    if ((forms || learns) && !this.#held.has(id) && this.#held.size >= CARRIAGE_HELD_MAX) return { ok: false, reason: 'full' }
    if (learns) this.#known.add(peer.did)
    if (forms) this.#related.add(id)
    if (forms || learns) this.#held.add(id)
    return { ok: true, answer: kind === 'invite' }
  }

  /** The flow machine's result for a document `opened` let through from `peer`: if the machine took it (no
   *  `refused` and no `ignored` event), the sender's long form and relationship are recorded, within the cap.
   *  True when recorded (or already held). Never throws. */
  took (peer: Peer2, result: unknown): boolean {
    if (!peer || typeof peer !== 'object' || !this.#given.has(peer)) return false
    const events = (result as { events?: unknown } | null | undefined)?.events
    if (!Array.isArray(events)) return false
    if (events.some((e) => !e || typeof e !== 'object' || (e as { kind?: unknown }).kind === 'refused' || (e as { kind?: unknown }).kind === 'ignored')) return false
    const id = canonicalVid(peer.did)
    if (!this.#held.has(id) && this.#held.size >= CARRIAGE_HELD_MAX) return false
    if (peer4Short(peer.did) !== null && peer4Short(peer.did) !== peer.did) this.#known.add(peer.did)
    this.#related.add(id)
    this.#held.add(id)
    return true
  }
}
