// shared-connect 0.1: the flow of one enactment, for either role, as a step
// machine without a transport (design/interop/shared-connect-app-modell, B1).
//
// The machine takes the documents a carrier delivered (already opened; the
// caller passes the TSP sender it verified, and every branch checks the
// document's issuer against it before anything else) and answers with the
// documents to send and the events the person's app shows. It holds
// documents that arrive out of order, answers a redelivery with the same
// documents it sent the first time, keeps the handle single-use, and refuses
// what the checks of shared-connect.ts refuse. The inviter waits for the
// person between the propose and the acceptance (`accept()` / `decline()`);
// the responder confirmed when it read the link, so it proposes on `start()`
// and issues as soon as the acceptance is in. A decline is written in the
// version of the proposal: the response `accept: false` for propose 0.2, the
// registry's trust-task-error `vrc/relationships/propose:declined` for 0.1;
// both forms are read. A proposal on a handle that is already spent is
// answered the same way and changes nothing here (one link, one person).
// Ids come from the caller (`newId`), never from here.
//
// Persistence: `snapshot()` is the whole state as plain JSON for the holder's
// store (it carries the other side's documents, name included: holder state,
// never a log). The caller persists the snapshot BEFORE it sends what a call
// returned, and `outbox()` names the own documents to send again after a
// restart; so a crash between state and wire resends, never re-decides. Every
// call changes state only after everything it builds exists (a throw leaves
// the state as it was). Calls on one machine are serialised internally;
// `snapshot()` is not, so take it between calls, as the persistence rule says.
import * as sc from './shared-connect.js'
import { jcs } from './core.js'
import type { Party, ReadLink, StepRefusal, Channel } from './shared-connect.js'

export type Step = 'issue-inviter' | 'issue-responder'
export type FlowEvent =
  | { kind: 'proposed', name: string | null, relationshipDid: string, proposeId: string }
  | { kind: 'accepted', relationshipDid: string }
  /** `spent`: the inviter's answer to a proposal on a handle already used, as an RLTP inviter marks it; false for a person's decline */
  | { kind: 'declined', message: string | null, spent: boolean }
  /** the other side ended the enactment with a trust-task-error that is not a decline (a refused credential, say) */
  | { kind: 'failed', code: string, step: string, message: string | null }
  /** the counterpart's credential; `card`: its RLTP card from the issue's ext, verified, or null */
  | { kind: 'credential', vrc: any, step: Step, card: any | null }
  | { kind: 'receipted', step: Step }
  | { kind: 'complete' }
  | { kind: 'refused', type: string, reason: StepRefusal | 'before-propose' | 'before-issue' | 'second-propose' | 'issuer' | 'back-code' }
  | { kind: 'held', type: string }
  | { kind: 'ignored', type: string, why: 'duplicate' | 'not-a-step' | 'after-decision' | 'held-full' }

/** `send`: documents for the other side, in order; `finished`: nothing more will be sent or taken
 *  (complete, declined, or ended by the other side's error: `failed`). */
export interface FlowResult { send: any[], events: FlowEvent[], finished: boolean }
/** `statedDigest: false`: the own issue carries no `vrcDigestMultibase` (see `issue()`). */
/** `credentialProfile: 'dtg'`: the own credential in the bare DTG form (see `credential()`). */
/** `digestBase: 'z'`: the own digests in base58btc for a counterpart that compares the string (see `digestIn()`). */
/** `card: true`: the own issue carries the pair's card in the RLTP ext (needs `party.pair.keyAgreement`). */
/** `deliveryHints`: this side's delivery hints for the card (with `card`); kept in the snapshot from the
 *  machine's first construction, so a restored machine issues the same card without them in its options. */
/** `proposeVersion`: the version the responder proposes in (default '0.1'); the inviter answers in the version it is asked in. */
export interface FlowOptions { newId: () => string, proposeVersion?: sc.ProposeVersion, statedDigest?: boolean, credentialProfile?: 'rltp' | 'dtg', digestBase?: 'u' | 'z', card?: boolean, deliveryHints?: string[] }
/** What the inviter's app shows while it waits for the person. */
export interface Pending { propose: any, name: string | null, relationshipDid: string }

/** `codeCard`: the counterpart's card this side read from a code (the responder from the link, the inviter from
 *  the back-code), verified when the code was read. The acceptance and the issue of the counterpart must agree
 *  with it: the same pair anchor, the same key agreement key. */
interface Common { deliveryHints?: string[], codeCard?: any, propose: any, accept: any, decline: any, failed: { code: string, step: string, message: string | null } | null, issueMine: any, issueTheirs: any, receiptMine: any, receiptTheirs: any, held: any[] }
export interface InviterSnapshot extends Common { role: 'inviter', id: string, exp: number }
/** `backShown`: this side showed its proposal back as a code (`back()`). `linkRelayed`: the link's `from`
 *  names at least one relay (`Peer2.relays`), as resolved when the link was read; absent in a snapshot written
 *  before the field existed or from a stored link (a did:peer:4 is resolved asynchronously, not on restore). */
export interface ResponderSnapshot extends Common { role: 'responder', link: { from: string, id: string, exp: number, label: string | null }, challenge: string, channel: Channel, backShown?: boolean, linkRelayed?: boolean }

/** held documents: one per id, at most this many (a peer the handle admitted, before the decision) */
const HELD_MAX = 8
/** one document, whatever order its members are written in (a store may reorder them; a back-code rebuilds) */
const same = (a: any, b: any): boolean => { try { return jcs(a) === jcs(b) } catch { return false } }
const result = (send: any[] = [], events: FlowEvent[] = [], finished = false): FlowResult => ({ send, events, finished })
const empty = (): Common => ({ propose: null, accept: null, decline: null, failed: null, issueMine: null, issueTheirs: null, receiptMine: null, receiptTheirs: null, held: [] })
const typeOf = (doc: any): string => (typeof doc?.type === 'string' ? doc.type : 'untyped')
const hold = (s: Common, doc: any): FlowEvent => {
  if (s.held.some((h) => h.id === doc.id)) return { kind: 'ignored', type: typeOf(doc), why: 'duplicate' }
  if (s.held.length >= HELD_MAX) return { kind: 'ignored', type: typeOf(doc), why: 'held-full' }
  s.held.push(doc); return { kind: 'held', type: typeOf(doc) }
}

/** the card of an issue against the card read from a code: the same key agreement key, or no card on either side */
const cardAgrees = (s: Common, issueDoc: any): boolean => {
  const c = sc.cardOfIssue(issueDoc)
  return !s.codeCard || !c || c.keyAgreement === s.codeCard.keyAgreement
}

export abstract class Machine<S extends Common> {
  protected s: S
  private chain: Promise<unknown> = Promise.resolve()
  /** the machine owns a copy of what it was given: a restored snapshot may be frozen (holder state) */
  constructor (protected readonly party: Party, s: S, protected readonly o: FlowOptions) { this.s = JSON.parse(JSON.stringify(s)) }
  /** the party as the card is issued for it: with the delivery hints the snapshot keeps */
  protected get cardParty (): Party { return this.s.deliveryHints?.length ? { ...this.party, deliveryHints: this.s.deliveryHints } : this.party }
  /** one call at a time: two documents arriving together are handled one after another */
  protected serial<T> (f: () => Promise<T>): Promise<T> { const p = this.chain.then(f, f); this.chain = p.catch(() => {}); return p }
  snapshot (): S { return JSON.parse(JSON.stringify(this.s)) }
  /** both credentials and both receipts are in */
  get complete (): boolean { return !!(this.s.issueTheirs && this.s.receiptTheirs) }
  /** complete, declined, or ended by the other side's error: nothing more to send or take */
  get finished (): boolean { return this.complete || !!this.s.decline || !!this.s.failed }
  /** the other side's error that ended the enactment, if any */
  get failure (): { code: string, step: string, message: string | null } | null { return this.s.failed ?? null }
  get declined (): boolean { return !!this.s.decline }
  /** the own documents the other side may still be waiting for: everything so far while the enactment runs;
   *  after `complete` only our receipt (the other side's receipt may have arrived before ours left, #182);
   *  after our decline the decline; after the other side's `failed` nothing */
  outbox (): any[] {
    if (this.s.failed) return []
    if (this.complete) return [this.s.receiptMine].filter((d) => d)
    return [this.ownDocs(), this.s.issueMine, this.s.receiptMine].flat().filter((d) => d)
  }
  protected abstract ownDocs (): any[]
  /** `outbox()` of a stored snapshot, without a party: what a holder resends after a restart */
  static outboxOf (s: InviterSnapshot | ResponderSnapshot): any[] {
    if (s.failed) return []
    const complete = !!(s.issueTheirs && s.receiptTheirs)
    if (complete) return [s.receiptMine].filter((d) => d)
    const own = s.role === 'inviter' ? [s.accept, s.decline] : [s.propose]
    return [own, s.issueMine, s.receiptMine].flat().filter((d) => d)
  }
  /** a trust-task-error of the other side in our thread ends the enactment (`failed`), unless the flow
   *  read it as a decline before; anything else is not a step */
  protected async takeError (doc: any, expect: { threadId: string, enactment: string, issuerDid: string }, nowMs: number): Promise<FlowResult> {
    const type = typeOf(doc)
    const r = await sc.checkError(doc, { ...expect, myDid: this.party.messaging.did }, nowMs)
    if (r === 'not-an-error') return result([], [{ kind: 'ignored', type, why: 'not-a-step' }])
    if (typeof r === 'string') return result([], [{ kind: 'refused', type, reason: r }])
    if (this.s.failed) return result([], [{ kind: 'ignored', type, why: 'duplicate' }], true)
    if (this.complete || this.s.decline) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
    this.s.failed = r; this.s.held = []
    return result([], [{ kind: 'failed', ...r }], true)
  }
}

/** The inviter: showed the link `{id, exp}`; its messaging identity is the link's `_from`. */
export class Inviter extends Machine<InviterSnapshot> {
  constructor (party: Party, link: { id: string, exp: number }, o: FlowOptions, restore?: InviterSnapshot) {
    if (restore && restore.role !== 'inviter') throw new Error('not an inviter snapshot')
    super(party, restore ?? { role: 'inviter', id: link.id, exp: link.exp, ...empty(), ...(o.deliveryHints?.length ? { deliveryHints: [...o.deliveryHints] } : {}) }, o)
  }
  protected ownDocs (): any[] { return [this.s.accept, this.s.decline] }
  /** the propose the person has to answer, or null */
  get pending (): Pending | null {
    const s = this.s
    if (!s.propose || s.accept || s.decline || s.failed) return null
    return { propose: s.propose, name: s.propose.payload.reason ?? null, relationshipDid: s.propose.payload.relationshipDid }
  }
  get theirPair (): string | null { return this.s.propose?.payload.relationshipDid ?? null }
  get theirDid (): string | null { return this.s.propose?.issuer ?? null }

  /** a document the carrier delivered; `peerDid` is the TSP sender the caller verified */
  receive (doc: any, peerDid: string, nowMs: number): Promise<FlowResult> { return this.serial(() => this.take(doc, peerDid, nowMs)) }
  private async take (doc: any, peerDid: string, nowMs: number): Promise<FlowResult> {
    const s = this.s, type = typeOf(doc), me = this.party.messaging.did
    if (!sc.sameVid(doc?.issuer, peerDid)) return result([], [{ kind: 'refused', type, reason: 'issuer' }])
    if (sc.isProposeType(type) && s.propose && !(doc.id === s.propose.id && same(doc, s.propose))) {
      // the handle is spent: a proposal that checks (the same link, live, signed by its sender) is answered with a
      // decline in its version, so its sender learns the code is used; nothing of it is kept here
      const r = await sc.checkPropose(doc, { did: me, id: s.id, exp: s.exp }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }], this.finished)
      const answer = await sc.decline(this.party, doc, nowMs, this.o.newId(), sc.SPENT_REASON, { spent: true })
      return result([answer], [{ kind: 'refused', type, reason: 'second-propose' }], this.finished)
    }
    if (s.propose && !sc.sameVid(doc.issuer, s.propose.issuer)) return result([], [{ kind: 'refused', type, reason: 'issuer' }])
    if (sc.isProposeType(type)) {
      if (s.propose) {
        // a redelivery: what we answered goes out again (nothing while the person has not decided)
        return result(s.accept ? [s.accept, s.issueMine] : s.decline ? [s.decline] : [], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      }
      const r = await sc.checkPropose(doc, { did: me, id: s.id, exp: s.exp }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      s.propose = doc
      return result([], [{ kind: 'proposed', name: doc.payload.reason ?? null, relationshipDid: doc.payload.relationshipDid, proposeId: doc.id }])
    }
    if (type === sc.TASK_ISSUE) {
      if (!s.propose) return result([], [{ kind: 'refused', type, reason: 'before-propose' }])
      if (s.issueTheirs) return result(same(doc, s.issueTheirs) ? [s.receiptMine] : [], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      if (!s.accept) {
        // only after a lost acceptance can the responder's issue come first; held until the person decided
        if (s.decline || s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
        return result([], [hold(s, doc)])
      }
      if (s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
      const r = await sc.checkIssue(doc, {
        issuerDid: s.propose.issuer, myDid: me, threadId: s.propose.id, enactment: s.id, step: 'issue-responder',
        issuerPair: s.propose.payload.relationshipDid, myPair: this.party.pair.anchor, propose: s.propose,
      }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      if (!cardAgrees(s, doc)) return result([], [{ kind: 'refused', type, reason: 'card' }])
      const receipt = await sc.receipt(this.party, doc, nowMs, this.o.newId(), { digestBase: this.o.digestBase })
      s.issueTheirs = doc; s.receiptMine = receipt
      s.held = s.held.filter((h) => h.id !== doc.id) // a held copy taken now is no longer held
      const events: FlowEvent[] = [{ kind: 'credential', vrc: doc.payload.vrc, step: 'issue-responder', card: sc.cardOfIssue(doc) }]
      if (this.complete) events.push({ kind: 'complete' })
      return result([receipt], events, this.finished)
    }
    if (type === sc.TASK_ISSUE + '#response') {
      if (!s.propose) return result([], [{ kind: 'refused', type, reason: 'before-propose' }])
      if (!s.issueMine) return result([], [{ kind: 'refused', type, reason: 'before-issue' }])
      if (s.receiptTheirs) return result([], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      if (s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
      const r = await sc.checkReceipt(doc, s.issueMine, { issuerDid: s.propose.issuer, myDid: me }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      s.receiptTheirs = doc
      const events: FlowEvent[] = [{ kind: 'receipted', step: 'issue-inviter' }]
      if (this.complete) events.push({ kind: 'complete' })
      return result([], events, this.finished)
    }
    // the responder's error in our thread (a refused credential): the enactment ends
    if (!s.propose) return result([], [{ kind: 'ignored', type, why: 'not-a-step' }])
    return this.takeError(doc, { threadId: s.propose.id, enactment: s.id, issuerDid: s.propose.issuer }, nowMs)
  }

  /** the responder's back-code, read by this side's camera: its proposal, taken as if a carrier had delivered
   *  it, and its card, kept where the code carries one. A code whose proposal is the one already taken (it came
   *  by a carrier first) still gives its card. */
  receiveBack (code: string, nowMs: number): Promise<FlowResult> {
    return this.serial(async () => {
      const s = this.s
      // an enactment that ended takes nothing from a code, and answers nothing
      if (this.finished) return result([], [{ kind: 'ignored', type: sc.TASK_PROPOSE, why: 'after-decision' }], true)
      const read = await sc.readBackCode(code, { did: this.party.messaging.did, id: s.id })
      if (!read) return result([], [{ kind: 'refused', type: sc.TASK_PROPOSE, reason: 'back-code' }])
      // the card of the code against the card of an issue taken before: the same key, whichever came first
      const issued = sc.cardOfIssue(s.issueTheirs)
      if (read.card && issued && issued.keyAgreement !== read.card.keyAgreement) return result([], [{ kind: 'refused', type: sc.TASK_PROPOSE, reason: 'card' }])
      const r = await this.take(read.propose, read.propose.issuer, nowMs)
      if (read.card && !s.codeCard && s.propose && same(s.propose, read.propose)) s.codeCard = read.card
      return r
    })
  }

  /** the person accepts: the acceptance and our credential go out; held documents are taken afterwards.
   *  `channel` is this side's own observation: `displayed` for a code shown in person, `sent` for a link sent. */
  accept (nowMs: number, channel: Channel): Promise<FlowResult> { return this.serial(() => this.doAccept(nowMs, channel)) }
  private async doAccept (nowMs: number, channel: Channel): Promise<FlowResult> {
    const s = this.s
    if (!s.propose || s.accept || s.decline || s.failed) throw new Error('nothing to accept')
    const p = s.propose
    // everything built first, the state set once all of it exists
    const accept = await sc.accept(this.party, p, nowMs, this.o.newId())
    const vrc = await sc.credential(this.party, p.payload.relationshipDid, p, channel, nowMs, { profile: this.o.credentialProfile })
    const card = this.o.card ? await sc.issueCard(this.cardParty, s.id, nowMs) : undefined
    const issueMine = await sc.issue(this.party, p.issuer, p.id, s.id, 'issue-inviter', vrc, nowMs, this.o.newId(), { statedDigest: this.o.statedDigest, digestBase: this.o.digestBase, ...(card ? { card } : {}) })
    Object.assign(s, { accept, issueMine })
    const out = result([accept, issueMine], [{ kind: 'accepted', relationshipDid: p.payload.relationshipDid }])
    // held documents one by one; one that throws stays held (it leaves on a successful later take or a decision)
    for (const h of [...s.held]) {
      try { const r = await this.take(h, p.issuer, nowMs); out.send.push(...r.send); out.events.push(...r.events) } catch { continue }
      s.held = s.held.filter((x) => x !== h)
    }
    out.finished = this.finished
    return out
  }

  /** the person declines: the registry's error document goes out; the handle stays spent */
  decline (nowMs: number, message?: string): Promise<FlowResult> { return this.serial(() => this.doDecline(nowMs, message)) }
  private async doDecline (nowMs: number, message?: string): Promise<FlowResult> {
    const s = this.s
    if (!s.propose || s.accept || s.decline || s.failed) throw new Error('nothing to decline')
    const doc = await sc.decline(this.party, s.propose, nowMs, this.o.newId(), message)
    s.decline = doc; s.held = []
    return result([doc], [{ kind: 'declined', message: message ?? null, spent: false }], true)
  }
}

/** The responder: read the link, the person confirmed; `challenge` is its fresh 16-byte value (also the
 *  nonce of its encounter seeds). */
export class Responder extends Machine<ResponderSnapshot> {
  constructor (party: Party, link: ReadLink | ResponderSnapshot['link'], challenge: string, channel: Channel, o: FlowOptions, restore?: ResponderSnapshot) {
    if (restore && restore.role !== 'responder') throw new Error('not a responder snapshot')
    const l = typeof (link as ReadLink).from === 'object' ? { from: (link as ReadLink).from.did, id: link.id, exp: link.exp, label: (link as ReadLink).label ?? null } : link as ResponderSnapshot['link']
    const read = typeof (link as ReadLink).from === 'object' ? link as ReadLink : undefined
    const card = read?.card
    super(party, restore ?? { role: 'responder', link: l, challenge, channel, ...empty(), ...(o.deliveryHints?.length ? { deliveryHints: [...o.deliveryHints] } : {}), ...(card ? { codeCard: card } : {}), ...(read ? { linkRelayed: read.from.relays.length > 0 } : {}) }, o)
  }
  /** the inviter's card from the link, or null */
  get codeCard (): any | null { return this.s.codeCard ?? null }

  /** The inviter's card from another rendering of the same invitation, read later: a scanner that read the smaller
   *  code (no card) and then the full one of the same invitation (`sharedConnect.compactLink`). Taken only from a
   *  link this library's reader verified (its card bound to identity, handle and expiry) whose identity, handle and
   *  expiry are this enactment's, only while this side holds no card yet, and only where it agrees with what this
   *  side already received: the acceptance names the card's pair anchor, an issue that carries a card carries the
   *  same key agreement key (the checks `receive` makes in the other order). In the same queue as `receive`, so a
   *  document arriving meanwhile is judged before or after it, never beside it. True when this side holds that card
   *  now. Nothing else changes: the proposal stays as sent. */
  takeCard (read: ReadLink): Promise<boolean> {
    return this.serial(async () => {
      const s = this.s
      if (!read || !read.card || !read.from || typeof read.from.did !== 'string') return false
      if (!sc.sameVid(read.from.did, s.link.from) || read.id !== s.link.id || read.exp !== s.link.exp) return false
      const card = read.card
      if (s.codeCard) return s.codeCard.anchor === card.anchor && s.codeCard.keyAgreement === card.keyAgreement
      if (s.accept && s.accept.payload?.relationshipDid !== card.anchor) return false
      const issued = s.issueTheirs ? sc.cardOfIssue(s.issueTheirs) : null
      if (issued && issued.keyAgreement !== card.keyAgreement) return false
      s.codeCard = card
      return true
    })
  }

  /** the proposal shown back as a code, with this side's card (the offline path). Only for a code this side's
   *  camera read (`scan`) that carried the inviter's card, and with a card of its own (`card: true`): otherwise
   *  null. The card is issued at the proposal's time, so the same code comes out every time. Throws
   *  `BackCodeTooLong`, and leaves the state as it was, when the code would pass `BACK_BUDGET` (a long name in the
   *  proposal); a failure of the signer is thrown as it is. */
  back (origin?: string): Promise<string | null> {
    return this.serial(async () => {
      const s = this.s
      if (!s.propose || s.channel !== 'scan' || !s.codeCard || !this.o.card || !this.party.pair.keyAgreement) return null
      // an enactment that ended shows nothing; one that completed has nothing left to show
      if (this.finished) return null
      // the card of a code is the bare card: the pair keys, no delivery hints (they come with the issue step)
      const code = sc.backCodeOf(s.propose, origin, await sc.issueCard(this.party, await sc.backCardChallenge(s.propose.issuer, s.challenge, s.link.id), Date.parse(s.propose.issuedAt)))
      s.backShown = true
      return code
    })
  }
  protected ownDocs (): any[] { return [this.s.propose] }
  /** the inviter's pair: from its acceptance, before that from its card once this side showed its code back */
  get theirPair (): string | null { return this.s.accept?.payload.relationshipDid ?? (this.s.backShown ? this.s.codeCard?.anchor ?? null : null) }
  get theirDid (): string { return this.s.link.from }

  /** the proposal (once; a restart sends the same one again) */
  start (nowMs: number): Promise<FlowResult> {
    return this.serial(async () => {
      const s = this.s
      if (!s.propose) s.propose = await sc.propose(this.party, s.link.from, s.link.id, s.challenge, nowMs, undefined, this.o.proposeVersion)
      return result([s.propose], [])
    })
  }

  receive (doc: any, peerDid: string, nowMs: number): Promise<FlowResult> { return this.serial(() => this.take(doc, peerDid, nowMs)) }
  private async take (doc: any, peerDid: string, nowMs: number): Promise<FlowResult> {
    const s = this.s, type = typeOf(doc), me = this.party.messaging.did
    if (!sc.sameVid(peerDid, s.link.from) || !sc.sameVid(doc?.issuer, s.link.from)) return result([], [{ kind: 'refused', type, reason: 'issuer' }])
    if (!s.propose) return result([], [{ kind: 'refused', type, reason: 'before-propose' }])
    // a 0.2 response `accept: false` is the decline: taken where the error form of a decline is taken, below
    if (sc.isProposeResponseType(type) && doc?.payload?.accept !== false) {
      if (s.accept) return result(same(doc, s.accept) ? [s.issueMine] : [], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      if (s.decline || s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
      const r = await sc.checkAccept(doc, s.propose, s.link.from, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      // the acceptance names the pair whose card the link carried
      if (s.codeCard && doc.payload.relationshipDid !== s.codeCard.anchor) return result([], [{ kind: 'refused', type, reason: 'card' }])
      const vrc = await sc.credential(this.party, doc.payload.relationshipDid, s.propose, s.channel, nowMs, { profile: this.o.credentialProfile })
      const card = this.o.card ? await sc.issueCard(this.cardParty, s.challenge, nowMs) : undefined
      const issueMine = await sc.issue(this.party, s.link.from, s.propose.id, s.link.id, 'issue-responder', vrc, nowMs, this.o.newId(), { statedDigest: this.o.statedDigest, digestBase: this.o.digestBase, ...(card ? { card } : {}) })
      Object.assign(s, { accept: doc, issueMine })
      const out = result([issueMine], [{ kind: 'accepted', relationshipDid: doc.payload.relationshipDid }])
      for (const h of [...s.held]) {
        try { const r2 = await this.take(h, peerDid, nowMs); out.send.push(...r2.send); out.events.push(...r2.events) } catch { continue }
        s.held = s.held.filter((x) => x !== h)
      }
      out.finished = this.finished
      return out
    }
    if (type === sc.TASK_ISSUE) {
      if (s.issueTheirs) return result(same(doc, s.issueTheirs) ? [s.receiptMine] : [], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      if (!s.accept) return result([], [s.decline || s.failed ? { kind: 'ignored', type, why: 'after-decision' } : hold(s, doc)], this.finished)
      if (s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
      const r = await sc.checkIssue(doc, {
        issuerDid: s.link.from, myDid: me, threadId: s.propose.id, enactment: s.link.id, step: 'issue-inviter',
        issuerPair: s.accept.payload.relationshipDid, myPair: this.party.pair.anchor, propose: s.propose,
      }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      if (!cardAgrees(s, doc)) return result([], [{ kind: 'refused', type, reason: 'card' }])
      const receipt = await sc.receipt(this.party, doc, nowMs, this.o.newId(), { digestBase: this.o.digestBase })
      s.issueTheirs = doc; s.receiptMine = receipt
      s.held = s.held.filter((h) => h.id !== doc.id)
      const events: FlowEvent[] = [{ kind: 'credential', vrc: doc.payload.vrc, step: 'issue-inviter', card: sc.cardOfIssue(doc) }]
      if (this.complete) events.push({ kind: 'complete' })
      return result([receipt], events, this.finished)
    }
    if (type === sc.TASK_ISSUE + '#response') {
      if (s.receiptTheirs) return result([], [{ kind: 'ignored', type, why: 'duplicate' }], this.finished)
      if (!s.issueMine) return result([], [s.decline || s.failed ? { kind: 'ignored', type, why: 'after-decision' } : hold(s, doc)], this.finished)
      if (s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], true)
      const r = await sc.checkReceipt(doc, s.issueMine, { issuerDid: s.link.from, myDid: me }, nowMs)
      if (r) return result([], [{ kind: 'refused', type, reason: r }])
      s.receiptTheirs = doc
      s.held = s.held.filter((h) => h.id !== doc.id)
      const events: FlowEvent[] = [{ kind: 'receipted', step: 'issue-responder' }]
      if (this.complete) events.push({ kind: 'complete' })
      return result([], events, this.finished)
    }
    // the inviter's decline (the 0.2 response `accept: false`, or a trust-task-error on step propose with the
    // decline code, in either version); any other error code ends the enactment as failed; anything else is
    // not a step
    const d = await sc.checkDecline(doc, s.propose, s.link.from, nowMs)
    if (d === null) {
      if (s.accept || s.failed) return result([], [{ kind: 'ignored', type, why: 'after-decision' }], this.finished)
      if (s.decline) return result([], [{ kind: 'ignored', type, why: 'duplicate' }], true)
      s.decline = doc; s.held = []
      return result([], [{ kind: 'declined', message: sc.declineMessage(doc), spent: sc.isSpentDecline(doc) }], true)
    }
    if (d !== 'not-a-decline') return result([], [{ kind: 'refused', type, reason: d }])
    return this.takeError(doc, { threadId: s.propose.id, enactment: s.link.id, issuerDid: s.link.from }, nowMs)
  }
}
