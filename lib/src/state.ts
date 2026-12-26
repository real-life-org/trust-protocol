// state — the holder's whole state as data (lib Stage 2, note §2.1).
//
// Pure JSON under a codec version (codec.ts): no CryptoKeys, promises,
// closures, glyphs or human text. Counters are canonical decimal
// strings, maps are records keyed by strings, sets are arrays, times
// are integer milliseconds. Everything open (duties, outbox, rotations,
// prompts, the act journal) lives here, so a restart loses nothing.
// Keys are not state (Identity 9.3); the KeyProvider derives them.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md);
// Identity §n is identity-layer.md, Delivery §n delivery-contract.md.
import type { Json, JsonObject } from './core.js'
import { channelOf } from './shared-connect.js'
import type { Envelope } from './delivery.js'
import { TASK_NAMESPACE } from './task-uri.js'
import type { JournaledEvent } from './events.js'
import type { DeliveryFailure, LogHead, PreTransportReason, ReceiverRefusalCode, Recipient } from './ports.js'
import type { Register as PairRegister } from './trust/pair-register.js'

/** Canonical decimal integer: "0" or no leading zero, at most 18 digits (2.1). */
export type Dec = string
/** Unpadded base64url bytes. */
export type B64u = string
/** Milliseconds since the epoch, a non-negative safe integer. */
export type Millis = number

declare const OPAQUE: unique symbol

/**
 * The holder's state at the consumer boundary (note §4.5): opaque. Store
 * adapters persist it as JSON and hand it back; apps never read inside it
 * and use the views (holder methods) instead. At runtime it is the
 * structural HolderState below, which only ./internal exposes.
 */
export interface OpaqueHolderState { readonly [OPAQUE]: 'HolderState' }

/** The structural state as the opaque one, for the store and the facade. */
export const toOpaque = (s: Readonly<HolderState>): OpaqueHolderState => s as unknown as OpaqueHolderState

import type { Openings } from './trust/openings.js'
export interface HolderState {
  /** state format version (codec.ts) */
  codec: number
  /** engine-owned commit sequence, +1 on every commit; journal and events
   *  carry it. The store's version token is for CAS only (ports.ts). */
  commitSeq: Dec
  /** highest `when` seen; a lower `when` is raised to it (note §4.7) */
  lastWhen: Millis
  register: Register
  addresses: Addresses
  /** keyed by entry id (= Contact.id) */
  contacts: Record<string, Contact>
  /** keyed by relationship id */
  relationships: Record<string, Relationship>
  entryOrder: EntryOrder
  /** which tuples led the holder's relationships, counted in openings: what a tuple's candidates follow from
   *  (trust/openings.ts, codec 15) */
  openings: Openings
  /** keyed by group genesis digest */
  groups: Record<string, Group>
  /** the views of the star and the group star that a tuple's baseline or in-flight delivery names, each once */
  trustViews: TrustViews
  profile: OwnProfile
  /** completed-effect cache, keyed by document digest (Delivery §6.2 stage 4/9) */
  effects: Record<string, Effect>
  /** issued documents, keyed by document digest */
  outbox: Record<string, OutboxItem>
  /** open duties, keyed by duty id */
  duties: Record<string, Duty>
  /** running rotations, keyed by rotation id */
  rotations: Record<string, Rotation>
  /** open decisions of the human, keyed by prompt id */
  prompts: Record<string, Prompt>
  /** act journal, keyed by actId (note §4.2) */
  acts: Record<string, ActRecord>
  encounter: EncounterState
  /** groups on the way in: the preludes answered and the invitations
   *  received, before a welcome makes them groups (Membership 3.5, 3.1) */
  joining: Joining
  /** Message Tasks 0.2 on the holder: the block of relationships and the
   *  rates per relationship (message/holder.ts) */
  messages: MessagesState
  /** shared-connect 0.1 on the holder (shared-connect-holder.ts): the enactments this holder opened or
   *  joined, each with its flow snapshot, until complete, declined or failed and then retained */
  sharedConnect: SharedConnectState
  /** the services the person logged into, keyed by SCID: the head of each service's DID log and the
   *  person's identifier toward it (login/state.ts). Experimental; no act fills it yet */
  logins: LoginsState
  /** the stock of the person's own devices' records (own/holder.ts; experimental) */
  own: OwnState
  /** the recognition register and its phase (codec 16, trust/recognition-holder.ts): `pending`, the start is
   *  pending (a state a version without the register wrote, until the resume that starts it; `phaseOf` says what a
   *  holder does meanwhile); `active`, the holder keeps the register. A holder begins `active`, with the empty
   *  register (trust-protocol#271) */
  recognition: Recognition
}

/** The phase of recognition in the holder's state (codec 16), with the register where it is kept. */
export type Recognition =
  | { phase: 'pending' }
  | ({ phase: 'active' } & RecognitionState)

/** What a holder keeps for recognition across its tuples (codec 12): the pair register (trust/pair-register.ts)
 *  and, per tuple the register holds (keyed by its own pair label), the own pair anchor of that tuple. */
export interface RecognitionState {
  register: PairRegister
  anchors: Record<string, string>
}

/** One shared-connect enactment on the holder. `flow` is the step machine's snapshot
 *  (shared-connect-flow.ts); `label` the own pair label of the relationship it opens; `did` the own
 *  messaging identity; `link` the trigger link as read or written. */
export interface SharedConnectEnactment {
  id: string
  role: 'inviter' | 'responder'
  label: string
  did: string
  relays: Array<{ kind: string, address: string, multiaddrs?: string[] }>
  link: { from: string, id: string, exp: number, label: string | null }
  channel: 'scan' | 'displayed' | 'link' | 'sent'
  openedAt: Millis
  /** when the enactment left `open` (complete, declined, failed); retention of a closed enactment counts from here */
  closedAt: Millis | null
  status: 'open' | 'complete' | 'declined' | 'failed'
  flow: Record<string, Json>
  contactId: string | null
  theirPair: string | null
  name: string | null
  /** the person's own local name for the counterpart of an enactment that opened no contact (another app's party,
   *  whose credentials stay here), codec 11: as `Contact.petname`, local and never sent */
  petname?: string
}
export interface SharedConnectState { enactments: Record<string, SharedConnectEnactment> }

// ── login: what is kept per service ────────────────────────────────────

/** The person's identifier toward one service: its DID log (did-log) as written, and the counter of
 *  the key that holds (the `index` of `KeyProvider.loginLogKey`). Never replaced: the log stays or is
 *  continued, the counter never falls (login/state.ts). */
export interface LoginIdentity {
  log: Array<Record<string, Json>>
  index: number
}
/** One service the person logged into, under the SCID of its verified DID log. Of the service only
 *  the head is kept: the number of entries of the log last taken and the `versionId` of the last
 *  one, which is chained to the content of every entry before it. `deactivated` is written once and stays. */
export interface LoginService {
  did: string
  versions: number
  head: string
  deactivated?: true
  identity: LoginIdentity
}
/** The services the person logged into, keyed by SCID (login/state.ts). An entry arises only when
 *  the person confirms a login, never from what a link or a host names. */
export interface LoginsState { services: Record<string, LoginService> }

// ── Message Tasks: the block and the rates ─────────────────────────────

/** What Message Tasks 0.2 keeps on the holder (message/holder.ts). The
 *  time mark of RLTP-MSG-4060 is `lastWhen`: it never falls, every commit
 *  writes it, and the CAS commits only on the state it was read with. */
export interface MessagesState {
  /** the relationships under a block (Message Tasks 6.1): chain-level
   *  state of a relationship (Trust 2280), by relationship id, sorted */
  blocked: string[]
  /** per relationship id: the times at which documents counted against a
   *  rate were accepted, inside the last 24 hours (Message Tasks 4.2):
   *  new message/0.1 document digests (4110) and invitations with a
   *  credential digest new to the holder (4115, Membership RLTP-MT-3105) */
  rates: Record<string, Rates>
  /** the own pair labels of the tuples that are ready (5.1, 5020): a
   *  document whose issuer is the counterpart was accepted on them; sorted */
  ready: string[]
  /** the completion record (4.4), per tuple (own pair label) and inbound
   *  direction: mid → the body's digest and its sentAt */
  records: Record<string, Record<string, MessageRecord>>
  /** the inbox (4.5): messages accepted and not yet taken over by the
   *  application, by the accepted document's digest */
  inbox: Record<string, InboxEntry>
}

/** The acceptance times a rate counts, oldest first. */
export interface Rates { invites: Millis[], messages: Millis[] }

/** One completion-record entry (RLTP-MSG-4310). */
export interface MessageRecord { bodyDigest: string, sentAt: Millis }

/** One inbox entry (RLTP-MSG-4410): the body unchanged, the t_ref of its
 *  acceptance and the display time min(sentAt, receivedAt), fixed then. */
export interface InboxEntry {
  /** the accepted document's digest */
  id: string
  /** the own pair label of the arrival tuple */
  tuple: string
  mid: string
  /** the message@1 body as it arrived */
  body: JsonObject
  receivedAt: Millis
  displayAt: Millis
}

// ── Identity ───────────────────────────────────────────────────────────

/** The label register (Identity §2, §6.3): every set grows only. */
export interface Register {
  /** canonical labels ever used (Identity §6.1) */
  labels: string[]
  /** pair label → its 32-byte relationship nonce (Identity §6.1) */
  pairNonces: Record<string, B64u>
  /** relationship id → carrier-nonce entries; canonical is the highest
   *  generation, then the smallest nonce (Identity §7a.3) */
  carriers: Record<string, CarrierNonce[]>
  /** device names and revocation marks, both monotone (Identity §5.5) */
  devices: { names: string[], revoked: string[] }
  /** the personal community: genesis digest and head generation (Identity §5.4) */
  community: { genesis: string, head: Dec } | null
  /** every signed anchor-rotation@2 the holder produced, chain order;
   *  the source of the lineage segments of 6420 */
  lineage: AnchorRotation[]
}

/** A signed anchor-rotation@2 artifact (Trust §6.5). */
export type AnchorRotation = JsonObject

export interface CarrierNonce { nonce: B64u, generation: Dec }

/** Key-agreement addresses and their lifecycle (Delivery §5). */
export interface Addresses {
  /** rkid → the label it derives under and when it was last shown */
  keys: Record<string, AddressKey>
  /** retired rkids, kept forever; never shrinks */
  tombstones: string[]
}

export interface AddressKey { label: string, lastShown: Millis, retiredAt?: Millis }

// ── Contacts: the entries of the deliverable set ──────────────────────

/** The five trust classes (2720). */
export type TrustClass = 'star' | 'groupStar' | 'anchorMapping' | 'sealedGroupStar' | 'profile'
/** One setting per class and contact (2810). */
export type Setting = 'default' | 'on' | 'off'

/** A contact, i.e. one entry of the deliverable set (2120, 2140). */
export interface Contact {
  /** entry id: the surviving relationship identity (2100, 2140) */
  id: string
  /** entry-commit position (2120); null while no entry is committed (2060) */
  pos: Dec | null
  /** 'none' before the first verified mapping, 'pending' at a full set (2250) */
  status: 'none' | 'admitted' | 'pending'
  /** identities merged into this entry (2140) */
  aliases: string[]
  relIds: string[]
  /** the entry's anchor head (5610) */
  anchorHead: string | null
  /** per trust class (2810, merged by 2160) */
  settings: Record<TrustClass, Setting>
  /** sealed group star per group genesis (2830) */
  groupSettings: Record<string, Setting>
  /** the name this holder's person gives the contact (codec 11): local, never sent, never a claim about the
   *  contact; absent when none was given. 1 to 64 code points in NFC, no control characters (`petnameOf`) */
  petname?: string
}

/** Two orders, kept apart. */
export interface EntryOrder {
  /** next entry-commit position (2120) */
  nextPos: Dec
  /** relationship ids by creation of their active head, oldest first (2180) */
  heads: string[]
}

// ── Relationships and tuples ───────────────────────────────────────────

/** A holder-local chain of tuples with one active head, plus chain state (2280). */
export interface Relationship {
  id: string
  contactId: string
  /** chain order, oldest first */
  tuples: Tuple[]
  /** ownPairLabel of the active tuple */
  activeHead: string
  /** earliest community anchor a mapping was issued under here (2285) */
  earliestAnchor: string | null
  /** links held from verified lineages (6610) */
  links: Array<{ prev: string, next: string }>
  /** anchor → every pre-rotation binding held for it, sorted (6610: the
   *  union over the mappings verified on any tuple of the chain; two where
   *  a chaining joined tuples that disagree, a conflict the binding rule
   *  sees, 6605) */
  bindings: Record<string, string[]>
  /** the counterpart's anchor head as last verified */
  heldCounterpartHead: string | null
  /** contact memory and evidence (2280) */
  memory: Record<string, Json>
  /** via: the introducer's contact; viaPin: the own pair label toward it
   *  the act was pinned to (8270), which a split follows (2080) */
  provenance: { kind: 'ceremony' | 'introduced', via?: string, viaPin?: string, at: Millis }
  /** set when this chain was appended into another (6a.4): the fresh
   *  relationship whose tuple a chaining appended to `chainedInto` stays as
   *  a husk without tuples, its id resolving to the chain and its contactId
   *  a chain alias of it (2090) */
  chainedInto: string | null
  /** commitSeq of the first verification commit on this relationship
   *  (2190): its place in entry-commit order among the relationships of
   *  one entry (2100); null before any */
  firstVerified: Dec | null
}

/** One pair context toward one counterpart: per-tuple state (2280). */
export interface Tuple {
  /** own `pair/…` label; identifies the tuple */
  ownPairLabel: string
  counterpartAnchor: string
  /** the counterpart's key-agreement Multikey, sealed to */
  counterpartKeyAgreement: string
  /** own key-agreement Multikey of this tuple (Delivery §5) */
  rkid: string
  /** the entry this tuple's verifications go to (2145) */
  entryId: string
  /** the prior-candidate set of the chaining of Trust §6a.4, which this
   *  library does not run: empty on a tuple it opens; a state of an
   *  earlier version may hold one, and nothing reads it but the
   *  migrations and the invariants */
  priorCandidates: TupleRef[]
  /** the own pair labels of the tuples that led the holder's
   *  relationships when this tuple was opened, a sorted set: written once and never changed after.
   *  For a tuple opened before codec 9 the migration reads the set from
   *  what is left (codec.ts, MIGRATIONS[8]). From codec 15 on only a tuple
   *  opened before that codec has it: the candidates of a later one follow
   *  from the holder's openings (`candidatesOf`, trust/state.ts). Where it
   *  is there it holds, an empty set too */
  candidates?: string[]
  starOut: StarOut
  starIn: StarIn
  /** the group star's own scope and domain (5730) */
  groupStarOut: GroupStarOut
  groupStarIn: GroupStarIn
  /** 6a.2: the own probe sequence of this tuple direction (6680), the
   *  probes in flight and whether one completed (its delivery acked) */
  probeOut: ProbeOut
  probeIn: { hwm: Dec, lowerBound: Dec, assembly: Assembly | null, kept: KeptProbe | null }
  /** 6a.4: own continuity-mapping issuance (6300) and the open work on it */
  continuityOut: ContinuityOut
  /** 6a.4: verified continuity mapping; recordPrior frozen by 6290 */
  continuityIn: { rev: Dec, body: Json | null, recordPrior: string | null }
  /** issued anchor mapping (6300) and the anchor it was issued under */
  mappingOut: { rev: Dec, body: Json | null, underAnchor: string | null }
  /** verified anchor mapping, its self and card */
  mappingIn: { rev: Dec, body: Json | null, self: string | null, card: Json | null }
  /** the profile revision last issued in this tuple's scope (6300, 6450):
   *  the one counter's value it went out under, "0" before any */
  profileOut: { rev: Dec }
  /** verified profile (6b.2) */
  profileIn: { rev: Dec, body: Json | null, verifiedSeq: Dec }
  deactivated: boolean
}

/** A frozen reference to one tuple: its own pair label and the counterpart
 *  anchor; in a prior-candidate set, `replaces` holds the counterpart
 *  anchors of the candidates it took the place of in this tuple's flow
 *  (spec follow-up 17), transitively, absent where none */
export interface TupleRef { ownPairLabel: string, counterpartAnchor: string, replaces?: string[] }

/** Continuity work the tuple still owes (today's contMappingDue): the
 *  record side's choice (with the remaining alternatives), the non-record
 *  side's match report, or the alignment re-issue. */
export type ContinuityDue =
  | { kind: 'choice', prior: string, alts: string[] }
  | { kind: 'report', prior: string }
  | { kind: 'align', prior: string }

/** The counterpart's highest completed probe on a tuple, as it arrived
 *  (6690): its sequence, the blinded values of all its chunks in their
 *  ascending order, and when its last chunk was taken. Kept from codec 9
 *  on, so that a tuple held later can still be looked up in it; null
 *  before a probe completed and for a probe completed before codec 9.
 *  Nothing reads it yet */
export interface KeptProbe { probe: Dec, blinded: string[], at: Millis }

/** A probe's sender state (6680, 6830). */
export interface ProbeOut {
  /** last assigned probe sequence, "0" before the first */
  seq: Dec
  /** probe → its chunks' digests and those acked */
  inflight: Record<string, { digests: string[], acked: string[] }>
  /** a probe completed: the standing probe duty ends (6830) */
  done: boolean
}

export interface ContinuityOut {
  /** last issued revision and body (6300/6310) */
  rev: Dec
  body: Json | null
  /** the MACs of the last issued body: a resend (6840) re-seals the same
   *  artifact without the prior tuple's key */
  proof: Json | null
  /** digests of the documents that carried the last issued body: this
   *  issuance's alone, reset by the next (an ack of an earlier issuance
   *  completes nothing of a later one) */
  sent: string[]
  /** the last issuance is the non-record side's alignment: issued after
   *  the record side's mapping was verified (6930) */
  align: boolean
  /** record side: the prior it chose, final once set (contChosen) */
  chosen: string | null
  /** non-record side: the match it reported (contReported) */
  reported: string | null
  /** an alignment re-issue was acknowledged (contAligned) */
  aligned: boolean
  due: ContinuityDue | null
}

/** Sender side of one reconciled sequence over view elements V (5.4):
 *  the salt scope, the baseline automaton and what is in flight. */
export interface SeqOut<V> {
  /** last issued salt, "0" before the first (5690) */
  lastSalt: Dec
  /** the scope issued its maximum and issues nothing further (2600/2610) */
  exhausted: boolean
  /** high-water mark H, highest completed salt (5630) */
  hwm: Dec
  /** the digest of the snapshot S completed at H, or null where none is (5630): SHA-256 hex of JCS(S), the
   *  comparison key of the reconciliation (trust/star.ts viewDigest). The snapshot itself stands once in
   *  `HolderState.trustViews`, under this digest */
  snapshotDigest: string | null
  /** salt → the digest of the view sent under it (the view stands in `HolderState.trustViews`), and its chunks'
   *  digests (5660) */
  inflight: Record<string, { viewDigest: string, digests: string[], acked: string[] }>
}

/** The views the sender sides name (codec 17): per artifact, a view once under its digest (trust/star.ts
 *  viewDigest), however many tuples and salts name it. Every digest a `SeqOut` of the artifact names is a key
 *  here, and every key is the digest of its view. A view no scope names any more may stand: it leaves with the
 *  next production of its artifact and with the tick (trust/star.ts namedViews). */
export interface TrustViews {
  star: Record<string, StarPair[]>
  groupStar: Record<string, GroupStarItem[]>
}

/** Receiver side of one chunked sequence (5.2a): A is what an accepted
 *  salt leaves behind. */
export interface SeqIn<A> {
  hwm: Dec
  lowerBound: Dec
  assembly: Assembly | null
  accepted: A | null
}

/** One star reconciliation pair (member, anchor head of its entry) (5610). */
export interface StarPair { member: string, head: string }
export type StarOut = SeqOut<StarPair>
/** A completed star as the receiver keeps it (trust/star.ts): its salt,
 *  the whole assembled union of blinded values (sorted), and the entry ids
 *  of the holder's contacts one of whose held anchors it carries (6160),
 *  re-matched whenever the holder comes to hold new anchors. */
export type StarIn = SeqIn<{ salt: Dec, blinded: string[], matches: string[] }>

/** One group-star domain element (5730): member and memberOp present for
 *  sealed entries only, and a change of either diverges (5770). */
export type GroupStarItem =
  | { group: string, mode: 'digest' }
  | { group: string, mode: 'sealed', member: string, memberOp: string }
export type GroupStarOut = SeqOut<GroupStarItem>
/** A completed group star as the receiver keeps it (trust/group-star.ts):
 *  its salt, the whole assembled union of entries {d, c}, and the holder's
 *  groups whose d it holds (5520), sorted; a group joined later is matched
 *  against the union (groupStarRematch). */
export type GroupStarIn = SeqIn<{ salt: Dec, entries: Array<{ d: string, c: string }>, groups: string[] }>

/** A chunked document under assembly: chunk index → chunk. */
export interface Assembly { salt: Dec, chunks: Record<string, Json> }

// ── Groups, profile ────────────────────────────────────────────────────

export interface Group {
  /** genesis digest: the group's identity (Access 3.2) */
  id: string
  /** the group's name, as its genesis names it */
  name: string
  /** the group DID, its address, never its identity (Membership 2.3) */
  did?: string
  /** where the holder stands (access stage 1): `joining` from the welcome
   *  until the log confirms the own admission, `member`, `void` for a join
   *  that did not take effect, `left` after the own member.leave. Only a
   *  member authors operations, is listed, and answers as the group */
  phase: GroupPhase
  /** the authority log (Access 3.1) as this holder holds it; absent on a
   *  group held as a fact alone (a state of codec 4, a built state): such
   *  a group takes part in no exchange and issues no invitation */
  log?: GroupLogState
  /** own member context label in this group: the founding pair label for
   *  the founder (Access 3.4.1), group/<digest> for a member (5.1) */
  memberLabel: string
  /** group rules are group state, never entropy (note §3) */
  rules: { vouchThreshold: Dec }
  /** listed in the blinded group star (5.2b per-group switch) */
  listed: boolean
  /** the own member anchor in G (the anchor of memberLabel) and the oid
   *  naming its canonical admission, or the genesis where the holder
   *  founded G (5400). Required on a listed group (codec.ts): membership
   *  sets them on join; only an unlisted group may lack them. */
  memberAnchor?: string
  memberOp?: string
  /** the current members by member anchor: the materialization of `log`
   *  (Access 3.5), with what the holder knows locally of each (the contact
   *  of an invitation edge, since when). While joining: the members the
   *  welcome named, for display alone */
  roster: Record<string, RosterEntry>
  /** invitations this holder issued and not yet saw answered, by thread
   *  (Membership 3.1: the invite opens its thread) */
  invitations: Record<string, OpenInvitation>
  /** consent pairs held toward an admission, by the accept document's
   *  digest, with the vouches for it (Membership 3.4, Access 4.2) */
  evidence: Record<string, Evidence>
  /** preludes this holder sent for the group and awaits the answer of, by
   *  thread: the contact and the own rkid of the tuple it went on */
  preludes: Record<string, { contactId: string, rkid: string, at: Millis }>
  /** the own accept's document digest, where the holder joined by one:
   *  the vouches for it bind it (Access 5.3) */
  acceptDigest?: string
  /** own x-access-sync requests awaiting their page, by thread: the
   *  contact and the own tuple key each went on */
  syncs: Record<string, { contactId: string, rkid: string, at: Millis, want?: string[] }>
  /** the member whose welcome brought the holder in, with the contact and
   *  the own tuple key its invitation was attributed to (absent: none) */
  issuer?: { anchor: string, contactId?: string, rkid?: string }
  /** while joining: when an unconfirmed join becomes void */
  joinUntil?: Millis
  /** left or void: when the standing ended; after the horizon the holder
   *  keeps the entry (name, phase) and lets the log and the roster go */
  endedAt?: Millis
}

export type GroupPhase = 'joining' | 'member' | 'void' | 'left'

/** The stored authority log of a group at stage 1 (access/log.ts GroupLog
 *  with the repairs of access/exchange.ts): accepted envelopes by
 *  operation id, held entries by id, and the stage mark, which is local
 *  and outside every envelope. */
export interface GroupLogState {
  'x-rltp-access-stage': 1
  genesisDigest: string
  accepted: Record<string, JsonObject>
  held: Record<string, { env: JsonObject, reason: 'missing-parent' | 'ineligible' | 'joining' | 'unsupported', source: string, since: Millis, bytes: number }>
  repairs: Record<string, { source: string, since: Millis, active: boolean, tried?: string[] }>
}

/** A member as this holder knows it (Membership 2.6: the enclosed card). */
export interface RosterEntry {
  /** member anchor */
  anchor: string
  /** the oid of its canonical admission: its member.add, or the genesis
   *  for the founder (Access 3.3); empty while the holder is joining */
  op: string
  /** its card's key agreement: what a document to it is sealed to */
  keyAgreement: string
  /** its card's display name, self-declared (Encounter 6120) */
  name?: string
  addedAt: Millis
  /** the contact this holder knows the member as, where it does */
  contactId?: string
  /** with contactId: the own rkid of the tuple that named the member as
   *  that contact (its invitation's prelude), which a split follows (2080) */
  rkid?: string
}

/** An invitation issued (Membership 3.1): the invite document as sent. */
export interface OpenInvitation {
  /** the invitee's member anchor (credentialSubject.id) */
  invitee: string
  /** the invitee's member key agreement, from the prelude */
  keyAgreement: string
  contactId: string
  /** the own rkid of the tuple the prelude went on, which a split follows (2080) */
  rkid: string
  threadId: string
  /** the invitation's identity: its credential digest (RLTP-MT-2180) */
  credDigest: string
  invite: JsonObject
  validUntil: Millis
}

/** A consent pair held toward an admission (Membership 3.4). */
export interface Evidence {
  /** the invite and the accept documents, complete */
  invite: JsonObject
  accept: JsonObject
  /** vouch@2 credentials for this accept, at most 16 (3805) */
  vouches: JsonObject[]
  at: Millis
}

/** Groups on the way in (Membership 1.2, 3.1, 3.2). */
export interface Joining {
  /** preludes answered, by `<genesis digest> <inviter member anchor>`:
   *  which contact asked as which inviter, so the invite that follows from
   *  that anchor is surfaced as that contact's */
  /** by (group, inviter): the contact and the own rkid of the tuple the
   *  prelude arrived on, the binding a later prelude is held against */
  preludes: Record<string, { group: string, inviter: string, contactId: string, rkid: string, memberLabel: string, at: Millis }>
  /** invitations received, by credential digest */
  invites: Record<string, ReceivedInvite>
  /** the credential digest of every invitation surfaced, for as long as
   *  the holder exists (RLTP-MT-3130), sorted */
  surfaced: string[]
  /** the register of declined invitations: the credential digest of every
   *  invitation declined under a block, holder-wide and for as long as the
   *  holder exists (Message Tasks 6.4, RLTP-MT-3115), sorted */
  declined: string[]
}

/** An invitation received (Membership 3.1), surfaced as a group-invite prompt. */
export interface ReceivedInvite {
  credDigest: string
  /** genesis digest */
  group: string
  name: string
  /** the contact of the relationship its prelude binding attributed it to
   *  (RLTP-MT-3100); absent for an invitation attributed to none */
  contactId?: string
  /** the own rkid of the tuple its prelude arrived on, which a split
   *  follows (2080); absent with contactId */
  rkid?: string
  memberLabel: string
  /** the invite document, complete */
  invite: JsonObject
  promptId: string
  validUntil: Millis
  status: 'open' | 'accepted' | 'declined' | 'joined'
  /** the accept's document digest, once sent */
  acceptDigest?: string
  at: Millis
}

/** The holder's own profile: one revision counter (6450). */
export interface OwnProfile { body: Json | null, revision: Dec }

// ── Delivery: effects and outbox ───────────────────────────────────────

/** A completed effect with its retained ack (null for a terminal
 *  document): the cache entry and the ack commit together at stage 9 and
 *  expire together at expiresAt = commit + key-retention (Delivery 4.2, §7). */
export interface Effect { ack: StoredAck | null, expiresAt: Millis }

/**
 * The acknowledgement of a completed effect, sealed once inside the
 * effect's transaction and re-sent byte-identical on every duplicate
 * (Delivery 4.2, 6.2 stage 4). Acks are outbox-less: no trias. It is
 * unsent until a service takes it (an `accepted` or `delivered` report on
 * its digest), the adapter reports it failed, or its retries end at the
 * horizon (at + horizonMs): `sent` with `sentBy` saying which (Delivery
 * RLTP-DEL-6330). An awaiting-transport report keeps it unsent and records
 * `held`: the adapter has it, resume does not re-offer it, and
 * pendingTransport keeps offering it (RLTP-DEL-6120). Unsent and not held,
 * resume re-offers it on the retry policy like an outbox item (attempt,
 * nextAttemptAt, backoff). Sent or not, it stays retained with its effect
 * until expiresAt, and a redelivery of the document still earns it
 * (duplicate-known, RLTP-DEL-6335).
 */
/** How many lines a holder keeps an answer due for at once, for one document. */
export const ANSWERS_DUE_MAX = 4

export interface StoredAck {
  /** the ack document's digest; report() on it marks the ack sent */
  digest: string
  /** sealed to recipient.keyAgreement, as first emitted */
  envelope: Envelope
  threadId: string
  recipient: Recipient
  /** commit time of the effect, the first emission; the horizon counts from it */
  at: Millis
  /** emissions on the retry schedule so far (duplicates' re-sends excluded) */
  attempt: number
  /** next re-offer while unsent */
  nextAttemptAt?: Millis
  sent: boolean
  /** why it counts as sent (present exactly when sent): a service took it,
   *  the adapter reported it failed, or its retries ended at the horizon */
  sentBy?: 'accepted' | 'failed' | 'horizon'
  /** unsent and held by the adapter: its last report was awaiting-transport */
  held?: PreTransportReason
  /** the line the document arrived on, where the app named one: the ack and its retries go back there */
  via?: Via
  /** the duplicates' answers granted so far (Delivery RLTP-DEL-6330): each
   *  stage-4 duplicate arriving while none is due grants the next */
  answers?: number
  /** the duplicates' answers that are due (Delivery RLTP-DEL-6330), each granted under its own number and, where
   *  the duplicate's arrival named one, for its own line; replaces `answerDue` (codec 16). Absent where none is due;
   *  never empty; numbers ascending, each ≤ answers, no two for the same line (two without a line count as the same).
   *  Granted, its hand-over not yet begun; kept across a lock, apart from the retries and `sent` (present with
   *  `answers`) */
  due?: Array<{ n: number, via?: Via }>
}

export type { Via } from './ports.js'
import type { Via } from './ports.js'

export type OutboxStatus = 'submitted' | 'accepted' | 'delivered' | 'failed'

/** One step of an item's history. `awaiting-transport` is a pre-transport
 *  report, not a trias state (Delivery §6.1). A report with another reason,
 *  while the document is still submitted, takes the place of every waiting
 *  step since the last other step; one with the same reason, and an outcome,
 *  leave what stands. So a history written with this rule holds at most
 *  one waiting step after each submission; one written before it may keep
 *  several in a row, also under an outcome. The holder's own give-up
 *  (RetryPolicy) is recorded as failed(expired-by-adapter-policy). */
export type OutboxStep =
  | { status: 'submitted', at: Millis, attempt: number }
  | { status: 'awaiting-transport', at: Millis, reason: PreTransportReason }
  /** held: the counterpart answered with a validated next step — the
   *  document arrived and waits there (Delivery RLTP-DEL-6140) */
  | { status: 'accepted', at: Millis, held?: true }
  | { status: 'delivered', at: Millis, late: boolean }
  | { status: 'failed', at: Millis, reason: Exclude<DeliveryFailure, 'rejected-by-receiver'> | 'task-expired' }
  | { status: 'failed', at: Millis, reason: 'rejected-by-receiver', code: ReceiverRefusalCode }

export interface OutboxItem {
  type: string
  threadId: string
  recipient: Recipient
  /** the envelope as last sent; retries resend it. Its rkid is
   *  recipient.keyAgreement, never the own recipient.rkid. Absent for a
   *  delivered document of ENVELOPE_LEAVES (codec 17), and only there
   *  (envelopeMayBeAbsent); a reader takes it through outboxEnvelope. */
  envelope?: Envelope
  attempt: number
  /** history, oldest first (Delivery §6.1) */
  history: OutboxStep[]
  nextAttemptAt?: Millis
  /** the sender lifetime its type declares (Delivery RLTP-DEL-7020):
   *  from then on failed(task-expired), never handed out again (6110, 6115) */
  expiresAt?: Millis
  /** an item of a state written before codec 13: a document another device
   *  of the same person sealed and handed out, held here to judge the
   *  counterpart's acknowledgement. No such item is made any more (what the
   *  own devices sent is in the stock, state.own, and nothing derived from
   *  it is stored); those that exist stay until they are terminal and
   *  retained, and are never handed out: resume does not re-emit one,
   *  pendingTransport and the answerable set do not name it, a report of it
   *  is refused. It is given up as any item is, and a valid acknowledgement
   *  makes it delivered, late after that, by the step every item takes
   *  (receive.ts markDelivered; ENVELOPE_LEAVES holds for it too). */
  adopted?: true
}

// ── Duties ─────────────────────────────────────────────────────────────

/** Re-issue of the anchor mapping after a rotation (6370): due now, or
 *  waiting until the relationship presents `awaitHead` (6596). */
export interface ReissueMappingDuty { kind: 'reissue-mapping', v: 1, id: string, dueAt?: Millis, contactId: string, relId: string, awaitHead: string | null }
/** Send a class's current artifact on a relationship it turned on for (2850). */
export interface ClassOnDuty { kind: 'class-on', v: 1, id: string, dueAt?: Millis, contactId: string, relId: string, cls: TrustClass }
/** Deliver profile revision `rev` on a relationship (6455). */
export interface ProfileDuty { kind: 'profile', v: 1, id: string, dueAt?: Millis, contactId: string, relId: string, rev: Dec }
/** Continuity resend on a tuple (6830–6850). */
export interface ContinuityDuty {
  kind: 'continuity', v: 1, id: string, dueAt?: Millis, relId: string, tuple: string, step: 'probe' | 'mapping'
  /** sends so far under this standing duty (the issuance counts) */
  attempt?: number
  /** when the last of them was sent: the next is due no earlier than
   *  lastAt + backoff(attempt), a failure included */
  lastAt?: Millis
  /** a probe step whose probe goes out once more (the start of the recognition register on a state of the
   *  earlier rule): the first sequence that fulfils the duty. A probe below it, sent before, completes
   *  nothing of it; the duty stands though the tuple completed one (`probeOut.done`). */
  from?: Dec
}

/** The persisted continuation of a merge (2230): the verification has
 *  committed; these entries merge in one later atomic step. */
export interface MergeDuty {
  kind: 'merge', v: 1, id: string, dueAt?: Millis, entryIds: string[], relId: string
  /** what the merge was admitted against (6540, 6550, 6605): each entry's
   *  anchor head, and per entry the other entries' heads it then held as
   *  superseded. The duty runs only while this still holds */
  witness: { heads: Record<string, string>, superseded: Record<string, string[]> }
}

/** The mediator's one ack of an act, at t_received + ack-delay (Trust 8640). */
export interface IntroAckDuty { kind: 'intro-ack', v: 1, id: string, dueAt?: Millis, act: string }

/** Step 2 of a running rotation (identity-state.ts): its log append, on
 *  resume, until the log holds the entry; after a failure due again after
 *  the retry backoff (attempt, lastAt). */
export interface RotationDuty { kind: 'rotation', v: 1, id: string, dueAt?: Millis, rotationId: string, attempt?: number, lastAt?: Millis }

// Every duty may carry `dueAt`: resume runs it only from then on and
// counts it into nextDueAt (engine.ts).

export type KnownDuty = ReissueMappingDuty | ClassOnDuty | ProfileDuty | ContinuityDuty | MergeDuty | RotationDuty | IntroAckDuty
/** A duty of a kind (or version) this library does not know: kept as is. */
export interface UnknownDuty { kind: string, v: number, id: string, [field: string]: Json }
/** Narrow with isKnownDuty (codec.ts) before switching on `kind`. */
export type Duty = KnownDuty | UnknownDuty

// ── Rotations, prompts, acts, encounter ────────────────────────────────

/**
 * A running rotation (identity-state.ts); steps in order: register, then
 * log, then duties. Step 1 commits the register's label and the whole
 * append closure with step 'log', so a restart repeats or recognizes
 * exactly that append (Log.append idempotence); the completion commits the
 * head, the lineage and the re-issue duties and removes the record.
 * 'register' and 'duties' name no state a commit leaves behind today.
 */
export interface Rotation {
  /** the generation it moves to, as a decimal string */
  id: string
  from: Dec
  to: Dec
  step: 'register' | 'log' | 'duties'
  startedAt: Millis
  /** the anchor.rotate body, incl. the signed anchor-rotation@2 */
  entry: Json
  /** the log head the entry is appended over */
  overHead: LogHead
  /** relationship id → anchor head the re-issue waits for, null = due at
   *  once; decided at the label commit (6596) */
  awaitHead: Record<string, string | null>
}

export type PromptKind = 'encounter-confirm' | 'group-invite' | 'introduction' | 'shared-connect-confirm'
/** The human's answer to a prompt (prompts.ts). */
export type PromptChoice = 'accept' | 'decline'

export interface Prompt {
  id: string
  kind: PromptKind
  contactId?: string
  groupId?: string
  openedAt: Millis
  expiresAt?: Millis
}

/** One journaled human act (note §4.2). */
export interface ActRecord {
  actId: string
  /** digest(JCS(name, input)) */
  inputHash: string
  /** commitSeq of the act's commit */
  commitSeq: Dec
  outboundDigests: string[]
  events: JournaledEvent[]
  /** commit time, for retention like effects */
  at: Millis
}

/** Open challenges, enactment records and introduction acts (note §2.1). */
export interface EncounterState {
  /** own challenge values still held open (Encounter 5.3), by value */
  challenges: Record<string, OwnChallenge>
  /** enactment records (5.5), by the own challenge value: the consumed-
   *  challenge history, kept for the life of the relation (5360) */
  records: Record<string, EnactmentRecord>
  /** introduction acts (Trust §8), by `<role>:<act id>`: per role (8320) */
  introductions: Record<string, IntroAct>
  /** introductions offered to this holder by a mediator, by prompt id */
  offers: Record<string, IntroOffer>
  /** the mediator's target designators (8610): designator → contact id */
  designators: Record<string, string>
  /** registry declarations held (Delivery §4.4), by `<issuer> <role>` */
  declarations: Record<string, HeldDeclaration>
}

/** The roles of an introduction act (Trust §8). */
export type IntroRole = 'requester' | 'mediator' | 'target'

/** One role's view of one introduction act (8.1): its own lifecycle,
 *  its pins and what 8200 retains, until the absolute lifetime (8310). */
export interface IntroAct {
  /** `<role>:<act>` */
  key: string
  act: string
  role: IntroRole
  /** requester: sent, acked, completed, failed; mediator: received,
   *  forwarded, completed; target: received, consented, refused (8330–8380) */
  status: 'sent' | 'acked' | 'completed' | 'failed' | 'received' | 'forwarded' | 'consented' | 'refused'
  /** the request's issuedAt: the act's lifetime datum (8090) */
  issuedAt: Millis
  /** the request artifact and its card; the reply and its card (8200) */
  request: JsonObject
  requestCard: JsonObject
  reply: JsonObject | null
  replyCard: JsonObject | null
  /** the pinned tuples, by own pair label (8270): the requester's and the
   *  target's toward the mediator, the mediator's toward each side */
  pins: { requester?: string, target?: string, mediator?: string }
  /** the threads: the request's (requester ↔ mediator) and the forward's (mediator ↔ target) */
  threads: { request: string, forward?: string }
  /** requester: its send (t_sent); mediator: entering received; target: the forward's arrival */
  at: Millis
  /** the ack-delay the role computes with (8.4, Delivery §4.4) */
  ackDelayMs: number
  /** the own fresh pair label of the act (requester, target) */
  ownLabel: string | null
  /** mediator: the one ack value produced (8640) */
  ack: JsonObject | null
  /** mediator: the reply forwarded and the vouchers sent (8360) */
  replyForwarded: boolean
  vouchersSent: boolean
  /** requester, target: a voucher held pending its reply (8770) */
  pendingVoucher: JsonObject | null
  /** requester, target: the accepted voucher, retained until the absolute
   *  lifetime for the duplicate rule (8200, 8260) */
  voucher: JsonObject | null
  vouched: boolean
  /** target: the prompt asking for consent */
  promptId: string | null
  /** requester: the target's name as the offer carried it */
  peerName?: string
}

/** An introduction offered by a mediator (this library's offer form). */
export interface IntroOffer {
  /** the prompt's id */
  id: string
  mediatorContactId: string
  /** the own pair label toward the mediator, pinned at send (8270) */
  pin: string
  /** the mediator's opaque designator of the target (8610) */
  target: string
  /** a label the mediator's human typed in the introduce act */
  label?: string
  at: Millis
}

/** A registry declaration held for an (issuer, role) (Delivery §4.4). */
export interface HeldDeclaration { issuer: string, role: string, revision: Dec, constants: Record<string, string>, at: Millis }

/** An own challenge value issued on a displayed card (5.3). */
export interface OwnChallenge {
  value: string
  /** issuance time t_ch */
  tCh: Millis
  /** the fresh pair label the card is shown under (4.4) */
  label: string
  /** the displayed card: the optical payload */
  card: JsonObject
}

/** A step credential with its credential digest (5.6 step 8). */
export interface HeldCredential { digest: string, credential: JsonObject }

/** The enactment record (5.5), keyed by the own challenge value. Its
 *  tuple is the relationship `relId` under the own pair label `label`. */
export interface EnactmentRecord {
  ceremony: string
  /** the own challenge value (the record key) and its issuance time */
  own: string
  tCh: Millis
  /** the counterparty's challenge value */
  peer: string
  /** the counterparty anchor and its card as received */
  counterpart: string
  card: JsonObject
  /** the enactment binding (5.4) */
  bind: string
  /** local time of the enactment */
  at: Millis
  label: string
  relId: string
  /** who scanned (sent the bundle) and who displayed */
  role: 'scanner' | 'displayer'
  /** the own step credential issued, and the counterparty's accepted,
   *  per direction (5.6 step 8) */
  out: HeldCredential | null
  in: HeldCredential | null
  /** the thread of the bundle that opened the exchange and that bundle's
   *  digest (Delivery 4.1); null on the displayer until a bundle landed */
  thread: string | null
  bundleDigest: string | null
  /** later threads used under this record: a re-issued bundle's (its
   *  digest) or a standalone delivery's, threadId → document digest */
  threads: Record<string, string>
  /** the scanner's sent card: the optical leg's payload (5.8) */
  sentCard: JsonObject | null
  /** the displayer issued its counter credential on the optical leg
   *  before the bundle landed: its document waits for the thread (5780) */
  counterPending: boolean
  /** the counterpart acknowledged the document that carried the own
   *  credential (`out`): a verified delivery-ack, never an adapter's
   *  report; set by the encounter module's ack handler */
  outAcked?: true
}

/** An outbox item's trias position (Delivery §6.1): its last step that is
 *  not pre-transport, `submitted` before any. */
export function triasOf (item: Readonly<OutboxItem>): OutboxStatus {
  for (let i = item.history.length - 1; i >= 0; i--) {
    const s = item.history[i].status
    if (s !== 'awaiting-transport') return s
  }
  return 'submitted'
}

/**
 * The document types whose outbox item gives up its envelope with the step
 * to `delivered` (receive.ts markDelivered; codec 17): the star and the
 * group star. They are the weight of an outbox, one per contact and change
 * of the view, and nothing asks for the sealed bytes of one again: it is
 * sent to one recipient, by this holder alone, and a view that has to go
 * out once more goes out as a new document. What a late acknowledgement
 * and the star's completion need (digest, type, thread, recipient, history)
 * stays. Every other type keeps its envelope until the item leaves the
 * outbox: a message's sealed original can be asked for after its delivery
 * (a further device of the same person takes it from the state).
 */
export const ENVELOPE_LEAVES: ReadonlySet<string> = new Set([
  TASK_NAMESPACE + 'star/0.2',
  TASK_NAMESPACE + 'group-star/0.1',
])

/** Whether an item may stand without its envelope: a delivered document,
 *  late or not, of ENVELOPE_LEAVES. Everything open, and everything
 *  failed, has it. */
export const envelopeMayBeAbsent = (item: Readonly<OutboxItem>): boolean =>
  ENVELOPE_LEAVES.has(item.type) && triasOf(item) === 'delivered'

/** The envelope of an item, for whoever hands it out. Every place that
 *  does takes it from here: an item without one is delivered and is never
 *  handed out, so its absence is a programming error, and it throws. */
export function outboxEnvelope (digest: string, item: Readonly<OutboxItem>): Envelope {
  if (item.envelope === undefined) throw new Error(`outbox: ${digest} has no envelope any more and is never handed out`)
  return item.envelope
}

/** Whether the item is `accepted` with the feature `held` (Delivery
 *  RLTP-DEL-6140): no horizon ends it, only a valid acknowledgement or a
 *  validated terminal refusal. */
export function heldOf (item: Readonly<OutboxItem>): boolean {
  return triasOf(item) === 'accepted' && item.history.some((s) => s.status === 'accepted' && s.held === true)
}

// ── the own devices' stock (own/holder.ts; experimental) ───────────────

/** One record of the profile x-own-log as it was handed in: the whole
 *  signed original in its canonical form, of whatever version it came in
 *  (`v`). Kept where it stands by itself (form, community, signature),
 *  under its id; or, of a version the library that took it did not read,
 *  under `raw:<digest of raw>`, unchecked: such a one grounds nothing, and
 *  the next `own.take` of a library that reads its version checks it
 *  (own/holder.ts). */
export interface OwnStored { raw: string, v: string, at: Millis }
/** That the counterpart acknowledged a document this holder has no outbox
 *  item of, verified: a fact, and all of it is what the acknowledgement was
 *  judged on: the document (`ref`), the thread, the own receive key id it
 *  arrived on, the issuer and the counterpart key of that tuple; `at`, when
 *  the last acknowledgement judged on exactly that was accepted. Kept under
 *  those five (own/holder.ts ackFactKey), so two acknowledgements judged on
 *  the same are one fact. Which sent record it speaks of is asked of the
 *  stock each time; nothing here says. */
export interface OwnAck { ref: string, threadId: string, rkid: string, issuer: string, keyAgreement: string, at: Millis }
/** The stock: records and original envelopes (by `envelopeHash`) stay as
 *  they came, and the acknowledgements are facts; nothing here is a
 *  judgement, and nothing derived is stored. What is kept unchecked leaves
 *  by `own.take` alone, which reads it: a record is then in the stock under
 *  its id, and what is no record is gone. How the records stand to each
 *  other, which document is bound to which act, and whether it was
 *  acknowledged, is derived from the stock whenever it is asked (own-log
 *  `relate`, own/holder.ts `ownBindings`, `ownSentView`). `legacy`: the
 *  digests of the outbox items adopted before codec 13 (OutboxItem.adopted),
 *  sorted; no record is ever bound to one of them, also after its item is
 *  gone. */
export interface OwnState {
  records: Record<string, OwnStored>
  envelopes: Record<string, { envelope: Envelope, at: Millis }>
  acks: Record<string, OwnAck>
  legacy: string[]
}

/** Whether an adopted item (OutboxItem.adopted) stands as one can: it was
 *  never handed out here, so its history is one of four, `submitted`,
 *  `submitted, delivered`, `submitted, failed` or `submitted, failed,
 *  delivered` (late), with one attempt and no retry time, and it fails only
 *  by the holder's own give-up (the horizon or its sender lifetime): no
 *  transport reported of it. The one rule for the codec and the invariants. */
export function adoptedStands (item: Readonly<OutboxItem>): boolean {
  if (item.attempt !== 1 || item.nextAttemptAt !== undefined) return false
  const h = item.history
  const first = h[0]
  if (first?.status !== 'submitted' || first.attempt !== 1) return false
  const gaveUp = (s: OutboxStep | undefined): boolean => s?.status === 'failed' && (s.reason === 'expired-by-adapter-policy' || s.reason === 'task-expired')
  const delivered = (s: OutboxStep | undefined, late: boolean): boolean => s?.status === 'delivered' && s.late === late
  if (h.length === 1) return true
  if (h.length === 2) return delivered(h[1], false) || gaveUp(h[1])
  return h.length === 3 && gaveUp(h[1]) && delivered(h[2], true)
}

/** A fresh holder's state. */
export function emptyState (codec: number): HolderState {
  return {
    codec,
    commitSeq: '0',
    lastWhen: 0,
    register: { labels: [], pairNonces: {}, carriers: {}, devices: { names: [], revoked: [] }, community: null, lineage: [] },
    addresses: { keys: {}, tombstones: [] },
    contacts: {},
    relationships: {},
    entryOrder: { nextPos: '0', heads: [] },
    openings: { count: 0, led: {} },
    groups: {},
    trustViews: { star: {}, groupStar: {} },
    profile: { body: null, revision: '0' },
    effects: {},
    outbox: {},
    duties: {},
    rotations: {},
    prompts: {},
    acts: {},
    encounter: { challenges: {}, records: {}, introductions: {}, offers: {}, designators: {}, declarations: {} },
    sharedConnect: { enactments: {} },
    logins: { services: {} },
    own: { records: {}, envelopes: {}, acks: {}, legacy: [] },
    joining: { preludes: {}, invites: {}, surfaced: [], declined: [] },
    messages: { blocked: [], rates: {}, ready: [], records: {}, inbox: {} },
    // a holder keeps the recognition register from its first state on: the empty one (pair-register.ts
    // `noRegister`, written out here: this module is below it)
    recognition: { phase: 'active', register: { old: false, facts: { tuples: [], candidates: {}, probes: {}, united: [], owed: {}, acknowledged: [], chained: {}, chainHeads: [], gone: [] }, rest: { dormant: [], lapsed: [], awake: [] }, pairs: {} }, anchors: {} },
  }
}

// ── shared-connect origin of a contact ─────────────────────────────────

/** The channel of a shared-connect enactment as one side states it in its credential (shared-connect
 *  0.1 §3): `scan` / `displayed` a code read in one place, `link` / `sent` a link opened elsewhere. */
export type SharedConnectChannel = SharedConnectEnactment['channel']

/** What the contact book shows of a shared-connect contact: the enactment that opened it (the
 *  oldest, where several tuples of the entry came from enactments), this side's channel in it,
 *  the counterpart's channel as its credential states it (null where the credential names
 *  none, a foreign profile), and whether the entry met. An entry met when any of its tuples
 *  came from an encounter or an introduction, or from an enactment in which this side read or
 *  showed the code in one place and the counterpart does not state a link (`metInEnactment`); what
 *  either side states is its own report, not proof of co-presence. */
export interface SharedConnectOrigin { enactmentId: string, channel: SharedConnectChannel, theirChannel: SharedConnectChannel | null, met: boolean }

const CHANNELS: readonly SharedConnectChannel[] = ['scan', 'displayed', 'link', 'sent']
/** a code read in one place, this side */
export const metByChannel = (channel: SharedConnectChannel): boolean => channel === 'scan' || channel === 'displayed'

/** the counterpart's channel from the credential it issued (the one of the four values; null for none, or a value outside them) */
export function theirChannelOf (e: Readonly<SharedConnectEnactment>): SharedConnectChannel | null {
  const issue = (e.flow as { issueTheirs?: { payload?: { vrc?: unknown } } }).issueTheirs
  const ch = channelOf(issue?.payload?.vrc)
  return (CHANNELS as readonly unknown[]).includes(ch) ? ch as SharedConnectChannel : null
}

/** This side read or showed the code in one place, and the counterpart does not say otherwise. The
 *  own channel is what this holder knows (its camera read a code, or its code was shown and the
 *  person confirmed); the counterpart's statement is a self-report like our own and adds no evidence,
 *  so it is a veto, not a condition: a counterpart that states `link` or `sent` corrects our picture
 *  (the code was passed on), one that states nothing (a profile without the member) leaves it. */
export const metInEnactment = (e: Readonly<SharedConnectEnactment>): boolean => {
  const theirs = theirChannelOf(e)
  return metByChannel(e.channel) && (theirs === null || metByChannel(theirs))
}

/** own pair label → the shared-connect enactment that opened a relationship under it. The label
 *  is the tuple's identity (2280): a merge, a split, a rename of the entry and a chaining by
 *  continuity (6a.4, which moves the tuple and swaps the relationship id) leave it as it is,
 *  where the enactment's `contactId` and the entry's `relIds` do not. */
export type SharedConnectIndex = Map<string, SharedConnectEnactment>
export function sharedConnectIndex (state: Readonly<HolderState>): SharedConnectIndex {
  const ix: SharedConnectIndex = new Map()
  for (const e of Object.values(state.sharedConnect.enactments)) if (e.contactId !== null) ix.set(e.label, e)
  return ix
}

/** the shared-connect origin of an entry, by the tuples of its relationships (a husk without tuples
 *  says nothing); null when none came from an enactment. A tuple under no enactment (an encounter,
 *  an introduction; a deactivated one too, historical evidence) means the entry met. One derivation
 *  for the contact view and for the trust check (`not-met`). */
export function sharedConnectOriginOf (state: Readonly<HolderState>, contact: Readonly<Contact>, ix: SharedConnectIndex = sharedConnectIndex(state)): SharedConnectOrigin | null {
  const own: SharedConnectEnactment[] = []
  let other = false
  for (const relId of contact.relIds) {
    for (const t of state.relationships[relId]?.tuples ?? []) {
      const e = ix.get(t.ownPairLabel)
      if (e) own.push(e); else other = true
    }
  }
  if (!own.length) return null
  const oldest = [...own].sort((a, b) => (a.openedAt - b.openedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0]
  const met = other || own.some(metInEnactment)
  return { enactmentId: oldest.id, channel: oldest.channel, theirChannel: theirChannelOf(oldest), met }
}

/** The most code points a local name keeps. */
export const PETNAME_MAX = 64
/** A local name as it is kept: NFC, trimmed, 1 to PETNAME_MAX code points; no C0 or C1 control, no bidi
 *  formatting character (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), no line or paragraph
 *  separator; and at least one visible character (a letter, digit, punctuation or symbol), so a name of
 *  zero-width or formatting characters alone cannot stand in front of a visible one. The joiner of an emoji
 *  sequence (U+200D) stays. Null for anything else. The one place the rule is written: the acts and the codec
 *  both ask it. */
export function petnameOf (raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const n = raw.normalize('NFC').trim()
  const len = [...n].length
  if (len < 1 || len > PETNAME_MAX) return null
  if (/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/u.test(n)) return null
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(n)) return null
  return n
}
