// events — what a holder announces after a commit (lib Stage 2, note §4.4).
//
// A closed union, released only after the commit that caused it, never
// before. Events carry ids, not text: the app renders words from the
// type, and re-reads its views on any event. Events do not survive a
// restart; the act journal keeps them only to answer a repeated actId.
// Pure JSON, like the state that journals them.
import type { Json, JsonObject } from './core.js'
import type { Dec, OutboxStatus, PromptChoice, PromptKind } from './state.js'

/** Fields every event carries. */
export interface EventBase {
  /** unique per event */
  eventId: string
  /** the human act that caused it, if any (note §4.2) */
  actId?: string
  /** commitSeq of the commit that caused it (state.ts), never the store token */
  commitSeq: Dec
}

/** The events an act may cause, and so the act journal may hold. */
export type JournaledEvent = EventBase & (
  | { type: 'contact.added', contactId: string }
  /** a mapping verified on a relationship (6.3) */
  | { type: 'contact.verified', contactId: string, relationshipId: string }
  /** a fresh tuple appended to a chain (6a.4, 6220): the fresh
   *  relationship `from` went into the chain `into`; contactId is the entry
   *  the chain's verifications go to after it */
  | { type: 'contact.chained', contactId: string, from: string, into: string }
  /** entries merged into one (2140): the survivor and the merged ids, now its aliases */
  | { type: 'contact.merged', contactId: string, merged: string[] }
  /** a relationship left a merged entry (2080): the remaining entry's id
   *  (renamed where 2100 says), the leaver's new entry id, the relationship */
  | { type: 'contact.split', contactId: string, leaver: string, relationshipId: string }
  /** relationships departed (2260): removed says the entry went with them */
  | { type: 'contact.departed', contactId: string, relationshipIds: string[], removed: boolean }
  /** the Trust act: anchor-mapping class on (2770) */
  | { type: 'trust.given', contactId: string }
  | { type: 'trust.received', contactId: string }
  /** the pause of 5.4: star and blinded group star off, or back */
  | { type: 'trust.paused', contactId: string, paused: boolean }
  /** the holder is a member: its log confirms the own admission */
  | { type: 'group.joined', groupId: string }
  /** a welcome arrived: the join waits for the log's confirmation */
  | { type: 'group.joining', groupId: string }
  /** a join did not take effect (the admission is not canonical, or a leave defeats it) */
  | { type: 'group.void', groupId: string }
  /** the holder left the group (member.leave) */
  | { type: 'group.left', groupId: string }
  /** a member left, as the log shows it */
  | { type: 'group.departed', groupId: string, member: string }
  | { type: 'prompt.opened', promptId: string, kind: PromptKind }
  /** the human decided a prompt; it is closed (prompts.ts) */
  | { type: 'prompt.decided', promptId: string, kind: PromptKind, choice: PromptChoice }
  /** sender status trias (Delivery §6.1) */
  | { type: 'delivery.status', digest: string, threadId: string, status: OutboxStatus, late?: boolean, held?: true }
  /** contactId null: the holder's own profile */
  | { type: 'profile.updated', contactId: string | null }
  /** the community anchor's rotation completed: the head is this generation (Identity §5.4) */
  | { type: 'anchor.rotated', generation: Dec }
  /** a device name entered the register (Identity §5.5) */
  | { type: 'device.added', name: string }
  /** a device name was marked revoked (Identity §5.5) */
  | { type: 'device.revoked', name: string }
  /** resume found a duty of a registered kind at a version no handler
   *  knows: kept untouched, announced once per resume (engine.ts) */
  | { type: 'duty.unsupported', dutyId: string, kind: string, v: number }
  /** a star (5.2a) completed on a relationship: its accepted snapshot changed */
  | { type: 'star.accepted', contactId: string, relationshipId: string, salt: Dec }
  /** a group star (5.2b) completed on a relationship; sharedGroups may have changed */
  | { type: 'groupStar.accepted', contactId: string, relationshipId: string, salt: Dec }
  /** a card displayed with a fresh own challenge (Encounter 5.3): `card`
   *  is the optical payload to show (Encounter 6) */
  | { type: 'encounter.shown', challenge: string, card: JsonObject }
  /** the scanner's step (5.8 trunk 2–3): `card` is its sent card, the
   *  optical leg's payload where no network carries the bundle */
  | { type: 'encounter.scanned', contactId: string, card: JsonObject }
  /** an enactment record created (5.5), on either side */
  | { type: 'encounter.recorded', contactId: string, relationshipId: string, role: 'scanner' | 'displayer' }
  /** the counterparty's step credential accepted (5.6): the edge now
   *  holds it; mutual when the own one is issued too (4.2) */
  | { type: 'encounter.accepted', contactId: string, relationshipId: string, mutual: boolean }
  /** a group founded by this holder (Access 3.4.1) */
  | { type: 'group.founded', groupId: string }
  /** a member admitted, by its member anchor: by this holder, or as its log shows it */
  | { type: 'group.admitted', groupId: string, member: string }
  /** a vouch@2 issued by this holder for a member anchor (Access 5.3) */
  | { type: 'group.vouched', groupId: string, member: string }
  /** the block of the contact's relationships set or cleared (Message Tasks 6.1) */
  | { type: 'contact.blocked', contactId: string, blocked: boolean }
  /** the person set or cleared the local name of a contact (`trust.rename`) */
  | { type: 'contact.renamed', contactId: string }
  /** a message issued (Message Tasks 5): its mid and its document's digest,
   *  whose sender status deliveryStatus answers */
  | { type: 'message.sent', contactId: string, mid: string, digest: string }
  /** a message accepted into the inbox (4.5), by its inbox id; the contact
   *  of the relationship it arrived on */
  | { type: 'message.received', contactId: string, inboxId: string }
  /** the own devices' stock (own/holder.ts; experimental): what a commit
   *  changed for one act of a device (a row of `ownSent`): how the act
   *  stands, whether the stock binds the document of its assigned statement
   *  to it on a channel this holder holds, and whether the counterpart
   *  acknowledged the document on that channel; `digest` where the row
   *  speaks of one statement. Derived from the state before and after;
   *  nothing of it is stored, and each can change back */
  | { type: 'own.assignment', device: string, act: string, digest?: string, stands: 'assigned' | 'waiting' | 'contradicted' | 'without-ground', bound: boolean, acknowledged: boolean }
  /** the form of codec 13, as a journal of that codec holds it: one event per sent record */
  | { type: 'own.assignment', digest: string, record: string, stands: 'assigned' | 'waiting' | 'contradicted' | 'without-ground', bound: boolean, acknowledged: boolean }
  // ── shared-connect 0.1 (shared-connect-holder.ts): one enactment by its id (the link handle) ──
  /** the code this side shows is written: the inviter's link, under whose `did` it listens; or, after
   *  `sharedconnect.back`, the responder's back-code (in `link`) */
  | { type: 'sharedconnect.shown', id: string, link: string, did: string }
  /** the responder read the link and proposed under `did` */
  | { type: 'sharedconnect.proposed', id: string, did: string }
  /** documents for the counterpart, in order: the app's carrier sends them to `to` */
  | { type: 'sharedconnect.send', id: string, to: string, docs: JsonObject[] }
  /** the inviter's confirmation is open (prompt `sharedconnect:<id>`): `name` as the proposal says, unverified */
  | { type: 'sharedconnect.pending', id: string, promptId: string, name: string | null }
  | { type: 'sharedconnect.accepted', id: string }
  | { type: 'sharedconnect.declined', id: string }
  /** the person set or cleared the local name of another app's party (`sharedconnect.rename`) */
  | { type: 'sharedconnect.renamed', id: string }
  /** the counterpart's credential verified and held in the enactment */
  | { type: 'sharedconnect.credential', id: string, step: 'issue-inviter' | 'issue-responder' }
  /** both credentials and receipts: the enactment is complete; `contactId` when a contact was opened (a card came) */
  | { type: 'sharedconnect.complete', id: string, contactId: string | null }
  /** the counterpart ended the enactment with an error */
  | { type: 'sharedconnect.failed', id: string, code: string }
  /** a document refused or ignored on this enactment, for the diagnostics */
  | { type: 'sharedconnect.refused', id: string, docType: string, reason: string }
)

/** A piece of the work a resume does: what it is and what it is about. `ref`: of a document or an acknowledgement
 *  its digest (of an acknowledgement, that of the document it answers), of a duty or a prompt its id, of a star or
 *  a group star the relationship. `contactId`: the entry of `contacts` the work is toward,
 *  whatever the work is; absent where it is toward none or several (a merge, a rotation, a recipient that is no
 *  contact). `expiry` is a piece of a tick, not of a resume: something whose time is over, `ref` what it is and its id
 *  (`probe:<pair label>`, `key:<rkid>`, `group:<id>`, …; `retain:<module>`: what a module's hook lets go unasked;
 *  tick-room.ts), `contactId` where the row of a relationship holds it. It stays past its time while it is set aside:
 *  a retired key is accepted until it goes. */
export interface WorkPiece { readonly work: 'document' | 'duty' | 'star' | 'groupStar' | 'prompt' | 'ack' | 'expiry', readonly ref: string, readonly contactId?: string }

export type HolderEvent = JournaledEvent
  /** resume, or tick (`work: 'expiry'`), found a piece of work that is larger than one commit of the store carries, and set it aside: it is not
   *  done and stays owed, and the resume completes without it. An act or a document received that has to rewrite
   *  what has grown too large is refused by the store (`store-capacity`), also one about another contact. Announced
   *  when the piece is set aside, and once more after an opening of the holder, not by every resume or tick; the piece is
   *  tried again when what it rewrites has changed, and once a day. No act causes it, so no journal holds it. The
   *  app has nothing to do about it; it may show it */
  | (EventBase & { type: 'work.oversized' } & WorkPiece)

export type HolderEventType = HolderEvent['type']
