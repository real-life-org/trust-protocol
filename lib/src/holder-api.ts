// holder-api — createHolder, the facade over the engine (lib Stage 2,
// note §4.1, §4.5). Domain modules (identity, encounter, trust, continuity,
// membership, profile) register with the engine as they graduate; today
// the facade carries the engine's built-ins, the prompts module, the
// encounter module (encounter/ceremony.ts: show, scan, the optical leg, the
// counter-step, the bundle and the credential delivery), the membership
// module (membership/holder.ts: founding, the prelude and invite, the
// accept on a group-invite prompt, admission and welcome, evidence and
// vouches; and the in-library Access over the holder's groups where no
// Access port is given), the introduction module (introduction/holder.ts:
// the three roles of Trust §8 and the mediator's start), the identity module (identity-state.ts: device names, the rotation), the trust
// module (trust/mapping.ts: the Trust act, the class settings, the anchor
// mapping's issuance and reception, the entry commit; trust/star.ts and
// trust/group-star.ts: the star and the group star, reconciled on resume
// and received with their assemblies; trust/entries.ts: merge, split and
// departure; trust/continuity.ts: the continuity probe; trust/recognition-wire.ts:
// the recognition register and the continuity mapping 0.2; trust/profile.ts: profile@1) and the modules given.
//
// The human acts (note §4.2) are typed methods with an options object
// `{when, actId}`; actId is required, minted by the app when the human
// acts, and journaled with the act's result (a repeat with the same actId
// replays it, another input under it is actid-conflict). They wrap `act`
// with the trust module's command names, which stays for modules and
// tests:
//   trust(contactId, opts)                    trust.set {on: true}      human
//   untrust(contactId, opts)                  trust.set {on: false}     human
//   pauseTrust(contactId, paused, opts)       trust.pause               human
//   setClass(contactId, cls, setting, opts)   trust.setClass            human
//   setGroupClass(contactId, groupId, setting, opts)  trust.setGroupClass human
//   merge(contactIds, opts)                   trust.merge               human
//   depart(contactId, opts{relationshipId?})  trust.depart              human
//   rename(contactId, name | null, opts)      trust.rename              human
//   decide(promptId, choice, opts)            prompt.decide             human
//   addDevice(name, opts)                     identity.addDevice        human
//   revokeDevice(name, opts)                  identity.revokeDevice     human
//   rotateAnchor(opts)                        identity.rotate           human
//   setProfile({name, image?, text?}, opts)   profile.set               human
//   show(opts{name?, carrier?})               encounter.show            human
//   scan(card, opts{name?, carrier?})         encounter.scan            human
//   captureSentCard(card, opts)               encounter.capture         human
//   counter(contactId, opts)                  encounter.counter         human
//   foundGroup({name, vouchThreshold?, listed?}, opts)  membership.found human
//   foundPersonalCommunity({name}, opts)     membership.foundPersonal human
//   invite(groupId, contactId, opts)          membership.invite         human
//   leaveGroup(groupId, opts)                 membership.leave          human
//   syncGroups(opts{groupId?})                membership.sync
//   vouchFor(groupId, member, opts{provenance?})  membership.vouch      human
//   introduce(requesterId, targetId, opts)    introduction.introduce    human
//   sendMessage(contactId, text, opts{replyTo?})  message.send         human
//   block(contactId, opts)                    message.block {blocked: true}   human
//   unblock(contactId, opts)                  message.block {blocked: false}  human
//   recover({when})                           trust.recover          not human
//   takeMessages(ids, {when})                 message.take           not human
//   takeOwn({records?, envelopes?}, {when})   own.take               not human (experimental)
// and the read deviceKey(name, contextLabel): the device key of a held,
// unrevoked name under an own anchor context (identity-state.ts); and the
// view ownSent(): what the own devices' stock says of the messages they
// sent (own/holder.ts).
// A missing actId is refused at runtime as actid-missing.
//
// One actId, one result: replay(actId, when) reads the journaled result of
// any of the human acts above (its events: for sendMessage `message.sent`
// with mid and digest; its commit time; its documents and whether a repeat
// would hand them out at `when`), or answers unknown-act. It runs nothing
// and commits nothing, needs no keys, and works on every opening over the
// store. A repeat of the act under the same actId answers the same events
// at any clock, across a lock and a new opening; the journal holds an act
// for the retention max(P90D, retry.horizonMs) after its commit and after
// the last step of each of its documents, in holder time (engine.ts),
// after which the actId is unknown. An app that does not
// know whether an act committed (a crash, an unknown-commit-outcome, a
// lock) asks replay; on unknown-act the act did not commit or has left
// the journal, and only the human decides to act anew.
//
// Reading: the views (views.ts) over one snapshot each, carrying its
// commitSeq. `subscribe` announces every commit with its commitSeq and
// events; the app re-reads the views it shows, and a view read after the
// announcement is at that commitSeq or later. `views()` reads the store
// once and answers every view from that one commit (HolderViews).
//
// Delivery: `receive(env, when)` runs Delivery §6.2 in the core and
// dispatches through the task register (receive.ts); `report` takes the
// adapter's reports (on an ack's digest: accepted or delivered marks it
// sent, failed gives it up, awaiting-transport records that the adapter
// holds it), `reportBatch` several of them in one commit; `resume` re-emits, runs due duties and re-emits unsent acks;
// `tick` expires and retains (engine.ts), and names its own time as
// nextDueAt while it left something for want of room in one commit.
//
// Custody (Delivery 0.84 RLTP-DEL-6120 to 6135): the holder keeps every
// outbound document until a service takes it or the holder gives it up,
// across a lock and the end of a process. One createHolder is one opening.
// After its first resume, `pendingTransport(when)` names what is to be
// handed over: the outbox items neither terminal nor accepted (held ones
// included) and the unsent acks, each with its envelope, its first
// submission and its deadline, none past it. A transport hands over only
// such entries, through `handOver(entry, when, start)`: the check of
// `mayHandOver` and the start of the deposit in one step of the holder's
// queue, true only for an entry this opening issued that is still pending,
// unchanged, before its deadline. A duplicate's stored ack past its retries
// appears once as a `resend` entry (Delivery RLTP-DEL-6330). A document missing from the
// view is no longer to be sent. `await close()` ends the opening at a lock or
// the end of a process (resolved once the running operation finished, the
// moment the next opening may start): every later call rejects with InfraError
// 'closed', mayHandOver answers false, and nothing issued before
// authorizes anything; the next opening is a new createHolder over the
// same store, resumed first.
import { createEngine, createEngineOn } from './engine.js'
import type { PersistenceOf } from './engine-persistence.js'
import { freezeDeep } from './util-freeze.js'
import { loginEntry, loginGateOf, loginsView, readLoginPorts } from './login/holder.js'
import type { HolderLogin, LoginPorts, LoginView } from './login/holder.js'
import type { CommitListener, Engine, EngineOptions, EnginePorts, HolderModule, TransportEntry, TransportRefusal, TransportView } from './engine.js'
import type { DeliveryReport, Via } from './ports.js'
import { DECIDE, collectDecisions, promptsModule } from './prompts.js'
import type { ActResult, ReceiveResult, ReplayResult, ReportBatchResult, ResumeResult } from './results.js'
import { InfraError } from './results.js'
import { commitViolations } from './invariants.js'
import type { CommitOp } from './invariants.js'
import type { HolderState } from './state.js'
import { toOpaque } from './state.js'
import { trustModule } from './trust/mapping.js'
import { IDENTITY_COMMANDS, deviceKeyOf, identityModule } from './identity-state.js'
import type { DeviceKeyResult } from './identity-state.js'
import { PROFILE_SET } from './trust/profile.js'
import type { ProfileContent } from './profile.js'
import type { Dec, Millis, OpaqueHolderState, PromptChoice, Setting, TrustClass } from './state.js'
import { TRUST_COMMANDS } from './trust/mapping.js'
import { ENTRY_COMMANDS } from './trust/entries.js'
import { ENCOUNTER_COMMANDS, encounterModule } from './encounter/ceremony.js'
import { sharedConnectModule, sharedConnectView, SC_COMMANDS, type ShowInput, type ProposeInput, type ReceiveInput, type BackInput, type ReadBackInput, type SharedConnectView } from './shared-connect-holder.js'
import { MEMBERSHIP_COMMANDS, localAccess, membershipModule } from './membership/holder.js'
import { provenanceOf } from './membership/replica.js'
import { INTRODUCTION_COMMANDS, introductionModule } from './introduction/holder.js'
import { MESSAGE_COMMANDS, messageModule } from './message/holder.js'
import { boundPieces, ownModule, ownSentView, OWN_COMMANDS, type OwnSentView } from './own/holder.js'
import type { Json } from './core.js'
import { b64uOf } from './core.js'
import { contactView, contactsView, deliveryIndex, deliveryStatusView, groupsView, inboxView, pendingJoinsView, profileView, promptsView } from './views.js'
import type { DeliveryIndex } from './views.js'
import type { ContactView, DeliveryStatusView, GroupView, InboxMessageView, PendingJoinView, ProfileView, PromptView } from './views.js'

/** All views over one committed state, read from the store once (`Holder.views()`).
 *  Each method evaluates its view on that state when called; no call reads the
 *  store again, groupProvenance included. Bound to its commit: after later
 *  commits every method still answers the state at `commitSeq`. It keeps that
 *  whole state alive, so a caller holds it only while it computes. The object
 *  and every answer are deep-frozen. */
export interface HolderViews {
  readonly commitSeq: Dec
  sharedConnect (): readonly SharedConnectView[]
  contacts (): readonly ContactView[]
  /** by entry id or alias */
  contact (id: string): ContactView | undefined
  groups (): readonly GroupView[]
  pendingJoins (): readonly PendingJoinView[]
  /** as `Holder.groupProvenance`; asynchronous for WebCrypto, still at `commitSeq` */
  groupProvenance (groupId: string): Promise<Readonly<Record<string, readonly string[]>> | undefined>
  profile (): ProfileView
  prompts (): readonly PromptView[]
  inbox (): readonly InboxMessageView[]
  /** by document digest or threadId */
  deliveryStatus (digestOrThreadId: string): DeliveryStatusView
  logins (): readonly LoginView[]
  /** as `Holder.ownSent` (experimental) */
  ownSent (): OwnSentView
}

/** deliveryIndex of a committed state, built on the first deliveryStatus asked of it and kept while the state
 *  is: the engine hands out the same deep-frozen state until the next commit, which makes a new one, so the
 *  index never outlives the state it was built from and is never stale. A views object and the holder's own
 *  deliveryStatus on one commit share it (an app asks once per open message). */
const deliveryIndexKept = new WeakMap<object, DeliveryIndex>()
const deliveryIndexOf = (state: Readonly<HolderState>): DeliveryIndex => {
  // the state's own freeze only: Object.isFrozen of a map of thousands of entries reads every one
  if (!Object.isFrozen(state)) return deliveryIndex(state)
  let ix = deliveryIndexKept.get(state)
  if (!ix) deliveryIndexKept.set(state, (ix = deliveryIndex(state)))
  return ix
}

/** The views over `state`, each evaluated when called. */
function viewsAt (state: Readonly<HolderState>, subtle: SubtleCrypto): HolderViews {
  return Object.freeze({
    commitSeq: state.commitSeq,
    sharedConnect: () => freezeDeep(sharedConnectView(state)),
    contacts: () => freezeDeep(contactsView(state)),
    contact: (id: string) => freezeDeep(contactView(state, id)),
    groups: () => freezeDeep(groupsView(state)),
    pendingJoins: () => freezeDeep(pendingJoinsView(state)),
    groupProvenance: async (groupId: string) => {
      const g = typeof groupId === 'string' && Object.hasOwn(state.groups, groupId) ? state.groups[groupId] : undefined
      return g ? freezeDeep(await provenanceOf(g, subtle)) ?? undefined : undefined
    },
    profile: () => freezeDeep(profileView(state)),
    prompts: () => freezeDeep(promptsView(state)),
    inbox: () => freezeDeep(inboxView(state)),
    deliveryStatus: (x: string) => freezeDeep(deliveryStatusView(state, x, deliveryIndexOf(state))),
    logins: () => freezeDeep(loginsView(state)),
    ownSent: () => freezeDeep(ownSentView(state)),
  })
}

/** The committed state and its commitSeq; the state is opaque (note §4.5):
 *  apps read the views, store tooling may persist it. */
export interface HolderSnapshot { commitSeq: Dec, state: OpaqueHolderState }

export interface HolderOptions {
  /** domain modules to register beside the built-ins, the prompts and the trust module */
  modules?: readonly HolderModule[]
  /** testing mode: check the invariants of invariants.ts on every commit,
   *  before the store's CAS; a violation throws InfraError
   *  'invariant-violated' (cause: the violations) and nothing commits */
  invariants?: boolean
  /** the login at services (login/holder.ts, experimental): the way to reach a service, the clock (one time
   *  base with the `when` of the other calls) and the wallet's address. Without it the holder has no `login` */
  login?: LoginPorts
}

/** The options of a human act (note §4.2): its time and the actId the app
 *  mints when the human acts. */
export interface HumanActOptions { when: Millis, actId: string }

/** A human act on a contact. `ifJoined`: the contact's `joined` mark as the
 *  caller read it (ContactView.joined). An act that lifts (unblock, the
 *  pause ended, trust, a class or group class not off) is then refused
 *  with contact-joined while the contact is made of something else than
 *  the mark says (an entry or a relationship joined in since, or one that
 *  left): its caller did not see what the join brought. An act that
 *  restricts runs whatever the mark says. Without it nothing is asked. The
 *  mark holds no history: where what was joined in has left again, it is
 *  the mark from before and the act runs. */
export interface ContactActOptions extends HumanActOptions { ifJoined?: string }

/** A carrier offer for the card of show or scan: the relationship's
 *  carrier nonce N, 32 bytes the app draws fresh (Identity §7a.3), and the
 *  delivery hints it built from N for the card (at least one; Encounter
 *  6090: at most eight, each at most 512 characters; their form is the carrier
 *  profile's, e.g. the VTI mediator adapter profile §1b). The library
 *  signs the hints into the card, records N in the register under the
 *  relationship the card opens, and interprets neither. */
export interface CarrierOffer { nonce: Uint8Array, deliveryHints: readonly string[] }

/** The offer as act input: N in canonical base64url (bound and journaled with the act). */
const offerInput = (c: CarrierOffer | undefined): Record<string, Json> | undefined => c === undefined ? undefined : {
  nonce: c?.nonce instanceof Uint8Array ? b64uOf(c.nonce) : null,
  deliveryHints: Array.isArray(c?.deliveryHints) ? [...c.deliveryHints] : null,
}

/** A shared-connect act's input with its carrier offer as act input (the same form as show and scan journal). */
const withOffer = <T extends { carrier?: CarrierOffer }>(input: T): Record<string, Json> => {
  const { carrier, ...rest } = (input ?? {}) as T
  const offer = offerInput(carrier)
  return { ...(rest as Record<string, Json>), ...(offer === undefined ? {} : { carrier: offer }) }
}

export interface Holder {
  /** any registered command by name, for modules and tests; apps use the typed acts */
  act (command: string, input: unknown, when: Millis, opts?: { actId?: string }): Promise<ActResult>
  /** the human's decision on an open prompt: a human act under the app's
   *  actId (note §4.2); a missing actId is also refused at runtime */
  decide (promptId: string, choice: PromptChoice, opts: HumanActOptions): Promise<ActResult>
  /** the Trust act: the anchor mapping class on toward the contact (2770); human */
  trust (contactId: string, opts: ContactActOptions): Promise<ActResult>
  /** trust withdrawn: the anchor mapping class off (2840, 2850); human */
  untrust (contactId: string, opts: ContactActOptions): Promise<ActResult>
  /** the pause of 5.4: star and blinded group star off, or back to default; human */
  pauseTrust (contactId: string, paused: boolean, opts: ContactActOptions): Promise<ActResult>
  /** one class's setting toward the contact (2780, 2810); human */
  setClass (contactId: string, cls: TrustClass, setting: Setting, opts: ContactActOptions): Promise<ActResult>
  /** the sealed group star's setting for one group toward the contact (2830); human */
  setGroupClass (contactId: string, groupId: string, setting: Setting, opts: ContactActOptions): Promise<ActResult>
  /** the manual merge (6640): at most one of them holds an entry; human */
  merge (contactIds: string[], opts: HumanActOptions): Promise<ActResult>
  /** the person's own local name for a contact (`null` clears it): kept here, never sent; refused `bad-name` for
   *  an empty name, one over PETNAME_MAX code points, or one with control characters */
  rename (contactId: string, name: string | null, opts: HumanActOptions): Promise<ActResult>
  /** departure (2260): the entry, the relationships of an alias, or one
   *  relationship (relationshipId); human */
  depart (contactId: string, opts: HumanActOptions & { relationshipId?: string }): Promise<ActResult>
  /** 2240: entries re-commit from verified mappings recovered without them; not human */
  recover (opts: { when: Millis }): Promise<ActResult>
  /** a device name into the register before any key derived from it is presented (Identity §5.5); human */
  addDevice (name: string, opts: HumanActOptions): Promise<ActResult>
  /** the name's revocation mark: never removed, the name never given again (Identity §5.5); human */
  revokeDevice (name: string, opts: HumanActOptions): Promise<ActResult>
  /** the community anchor's rotation (Identity §5.4): step 1 (label,
   *  closure, 6596 decided) when none runs, else step 2 of the running one
   *  through the Log port; resume carries step 2 on its own (identity-state.ts) */
  rotateAnchor (opts: HumanActOptions): Promise<ActResult>
  /** the own profile (Trust 6b): validated (6430, 6435, 6475), the next
   *  revision of the one counter (6450), delivered on every relationship
   *  the profile class is on for (6455); human */
  setProfile (content: ProfileContent, opts: HumanActOptions): Promise<ActResult>
  /** a displayed card with a fresh own challenge under a fresh pair
   *  anchor (Encounter 5.3, 4.4): the event encounter.shown carries the
   *  card to display; `name` the card's display name (default: the own
   *  profile's); `carrier` the delivery hints the card carries and the
   *  carrier nonce of the relationship it opens (card-invalid with ref
   *  RLTP-ENC-6090, carrier-nonce-invalid); human */
  show (opts: HumanActOptions & { name?: string, carrier?: CarrierOffer }): Promise<ActResult>
  /** the scanner's step on a displayed card (Encounter 5.8): the record,
   *  the fresh tuple, the bundle; encounter.scanned carries the sent card
   *  for the optical leg; `carrier` as with show, its hints in the sent
   *  card; human */
  scan (card: Json, opts: HumanActOptions & { name?: string, carrier?: CarrierOffer }): Promise<ActResult>
  /** the optical leg (Encounter 5.8, 5710): a sent card shown by the scanner; human */
  captureSentCard (card: Json, opts: HumanActOptions): Promise<ActResult>
  /** the counter-step toward a contact met as displayer (Encounter 5.8 step 4); human */
  counter (contactId: string, opts: HumanActOptions): Promise<ActResult>
  /** shared-connect 0.1 (shared-connect-holder.ts): the inviter's link under a fresh pair label and messaging identity */
  sharedConnectShow (input: Omit<ShowInput, 'carrier'> & { carrier?: CarrierOffer }, opts: HumanActOptions): Promise<ActResult>
  /** the responder: the link read, the proposal made (its documents in the event sharedconnect.send) */
  sharedConnectPropose (input: Omit<ProposeInput, 'carrier'> & { carrier?: CarrierOffer }, opts: HumanActOptions): Promise<ActResult>
  /** a shared-connect document the carrier delivered, opened, with the TSP sender it verified */
  sharedConnectReceive (doc: unknown, sender: string, when: Millis): Promise<ActResult>
  /** the responder, without a carrier: its proposal shown back as a code with its card (the event
   *  sharedconnect.shown carries the back-code in `link`); the contact opens from the inviter's card in the
   *  link. Refused as `not-met` for a link this side did not scan, as `no-card` for a link without a card, as
   *  `code-too-long` when the code would not fit one QR code (nothing opens, the enactment stays open) */
  sharedConnectBack (input: BackInput, opts: HumanActOptions): Promise<ActResult>
  /** the inviter's camera read a back-code for the link `id`: the proposal as if a carrier had delivered it
   *  (the confirmation opens); with the responder's card in the code the contact opens when the person accepts */
  sharedConnectReadBack (id: string, code: string, when: Millis): Promise<ActResult>
  /** the person's own local name for another app's party: a complete enactment that opened no contact (`null`
   *  clears it); refused `has-contact` (rename the contact), `not-complete`, `bad-name` */
  sharedConnectRename (id: string, name: string | null, opts: HumanActOptions): Promise<ActResult>
  /** a group founded under a fresh pair anchor (Access 3.4.1); its rule
   *  vouchThreshold (default "1") is group state; event group.founded; human */
  foundGroup (group: { name: string, vouchThreshold?: string, listed?: boolean }, opts: HumanActOptions): Promise<ActResult>
  /** the holder's personal community founded (Identity §2, §5.4, §9.3): an
   *  ordinary group under a fresh pair anchor whose genesis digest names
   *  the community anchor group/<D>; the Trust act needs it (no-community).
   *  Once (already-founded); the group is out of the groups view and the
   *  group star, and takes no invitation; event group.founded; human */
  foundPersonalCommunity (community: { name: string }, opts: HumanActOptions): Promise<ActResult>
  /** invite a contact into a group: the prelude, then the invite on its
   *  answer (Membership 1.2, 3.1); the contact decides on a group-invite
   *  prompt; human */
  invite (groupId: string, contactId: string, opts: HumanActOptions): Promise<ActResult>
  /** leave a group: the own member.leave, effective at once and sent along
   *  the invitation edges; the group stays in the view as `left`. Refused
   *  for the personal community and where the holder is no member
   *  (not-yet-canonical); event group.left; human */
  leaveGroup (groupId: string, opts: HumanActOptions): Promise<ActResult>
  /** ask every member the holder invited or was invited by for the
   *  operations it lacks (x-access-sync), in one group or in all; while a
   *  join is unconfirmed, the welcome's issuer again. Call it when the app
   *  comes back online; not a human act */
  syncGroups (opts: { when: Millis, groupId?: string }): Promise<ActResult>
  /** the mediator's act (Trust §8, this library's start of it): the
   *  requester gets an offer naming the target by an opaque designator and
   *  at most the `label` the human types here, with the mediator's
   *  ack-delay declaration; the requester decides on an
   *  `introduction` prompt, the target on another; human */
  introduce (requesterId: string, targetId: string, opts: HumanActOptions & { label?: string }): Promise<ActResult>
  /** a vouch@2 for a member anchor whose consent pair this holder holds
   *  (Access 5.3, Membership 3.4); human */
  vouchFor (groupId: string, member: string, opts: HumanActOptions & { provenance?: 'met' | 'introduced' }): Promise<ActResult>
  /** a text message to the contact (Message Tasks 3, 5): 1 to 4096 code
   *  points, replyTo the mid of an earlier message of the relationship. It
   *  goes on a ready, unblocked relationship (canMessage); otherwise refused
   *  as not-ready, blocked or no-own-channel, and the app keeps it unsent.
   *  Event message.sent {mid, digest}; deliveryStatus(digest) is its sender
   *  status. Undelivered, it ends as failed(expired-by-adapter-policy) at
   *  the retry horizon (P7D by default, P90D at most), before its sender
   *  lifetime sentAt + P179D: failed(task-expired) is not reached for a
   *  message under any horizon the engine admits; human */
  sendMessage (contactId: string, text: string, opts: HumanActOptions & { replyTo?: string }): Promise<ActResult>
  /** the inbox entries the app has durably taken over leave the inbox
   *  (4420); their completion record stays (4350); not human */
  takeMessages (ids: string[], opts: { when: Millis }): Promise<ActResult>
  /** EXPERIMENTAL (own devices; may change or go without a major
   *  version): hands the holder records of the profile x-own-log (of 0.1
   *  or 0.2, as `signRecord` returns them) and original envelopes of what
   *  the person's other devices sent, in any order and any number of
   *  times. The holder keeps what stands by itself and derives the rest
   *  each time it is asked (`ownSent`); it files no outbox item and
   *  transports nothing of them. Every call, one with nothing handed in
   *  too, first reads what the stock kept unchecked and this library
   *  reads. `detail` (TakeDetail) says what became of each thing handed in
   *  and of each piece read again; events `own.assignment`, one per act of
   *  a device whose row changed. Refusals:
   *  no-community (the holder founded no personal community),
   *  own-too-many; not human */
  takeOwn (pieces: { records?: readonly unknown[], envelopes?: readonly unknown[] }, opts: { when: Millis }): Promise<ActResult>
  /** EXPERIMENTAL: what the stock says of the messages the person's
   *  devices sent: one row per act of a device, with how the act stands,
   *  the document of its assigned statement, whether the envelope is
   *  there, whether the stock binds the document to the act, and whether
   *  the counterpart acknowledged it; under it every statement made of the
   *  act with the records that say it, each with its version and how it
   *  stands by itself; the admitted devices, and the pieces kept unchecked
   *  by version */
  ownSent (): Promise<OwnSentView>
  /** the block (Message Tasks 6): set on every relationship of the
   *  contact's entry. Messages, invitations and the holder's own offers on
   *  them stop; the protocol steps owed continue; the contact observes
   *  nothing it would not without the block. Event contact.blocked; human */
  block (contactId: string, opts: ContactActOptions): Promise<ActResult>
  /** the block cleared on every relationship of the entry: nothing that
   *  was discarded under it reappears (6510); human */
  unblock (contactId: string, opts: ContactActOptions): Promise<ActResult>
  /** the device key of a held, unrevoked device name under an own anchor
   *  context (Identity §5.5); reads, changes nothing */
  deviceKey (name: string, contextLabel: string): Promise<DeviceKeyResult>
  tick (when: Millis): Promise<ActResult>
  resume (when: Millis): Promise<ResumeResult>
  /** the transport's report about one document. A value that is not of the form of a `DeliveryReport` rejects with a
   *  TypeError, whatever document it names: a status, a reason, a refusal's code outside their sets, `held` that is not
   *  true, a `late` that is no boolean (it may be missing), a `resend` that is no positive whole number. Members the form
   *  does not know are ignored. A report of a document the holder has no entry for is the result `unknown-digest`.
   *  After `unknown-commit-outcome` it is handed in again as a batch is (`reportBatch`) */
  report (report: DeliveryReport, when: Millis): Promise<ActResult>
  /** several reports in one commit, for an app whose transport reports many at once: applied in order, all at `when`,
   *  each with the result `report` would have given it in that place, and with the same events. Two things that only
   *  stood between two reports are not said: a waiting reason (`awaiting-transport`) whose next report in the batch
   *  about the same document is a waiting reason again is answered `ok`, and the rest is as if it had not been
   *  reported: the last one counts, a module derives no event from the others, and a module's hook that runs for a
   *  report between the two (a failure handler) and reads where that other document waits finds what stood before: what
   *  it writes of it can differ from what it writes after single reports, and nothing else of the state does; and a
   *  tick's work that one report makes and a later one of the batch undoes is named by no `nextDueAt`. What differs from as
   *  many calls of `report`: one commitSeq for all (the events' ids count on under it), one announcement to
   *  subscribers, and nothing of the holder runs in between. Each result names its own `nextDueAt`; the earliest is
   *  the batch's.
   *  A refused report (`unknown-digest`) is a result and stops nothing. `taken` says how many were taken, from the
   *  front: at most `REPORT_BATCH_MAX`, and fewer where one commit of the store does not carry them all (then the
   *  first half, a quarter, and so on: not necessarily as many as would fit). Hand the rest in again. The size is that
   *  of the one commit: `accepted` and `delivered` of a star whose row alone is too large are taken together, where
   *  `report` refuses the `accepted`.
   *  It rejects, with nothing committed, where one of the first `REPORT_BATCH_MAX` is no report, as `report` does,
   *  whatever document it names and before anything is applied (the caller's error;
   *  what stands after them is not looked at, and rejects the call it is handed in with), where no commit carries even
   *  the first report (`store-capacity`), or where the store fails. `report`, one by one, then says which it is.
   *  After a commit of unknown outcome (`unknown-commit-outcome`), of `report` too, hand the same reports in again, in
   *  the same order, at the same time or a later one, before any newer report about the same documents; then call `tick`
   *  and `resume` at the present, and hand over what `pendingTransport` names (so after that error from any call: the
   *  times and the documents of a lost answer are repeated by none). If the commit was written, its events are announced
   *  once, before the next call runs, and the same opening does not apply the reports again: a newer report that came in
   *  between all the same stands, and each is answered `ok`, or refused as it was, with no events and no `nextDueAt`. The
   *  same reports are those that say the same in the same order (`digest`, `status`, `resend`, the `reason` of `failed`
   *  and `awaiting-transport`, the `code` of `rejected-by-receiver`, the `held` of `accepted`; nothing else is compared),
   *  handed in whole, in pieces from the front, or with others behind them, which are then not taken yet (`taken`). Until
   *  they come, an equal report is taken for them. The holder remembers the last eight such commits, each until its
   *  reports are handed in again and none after `close`; beyond eight the reports of the oldest are applied again, and
   *  can take the place of a newer waiting reason. If the commit was not written, and in another opening of the store or
   *  beside another writer, where nothing is known of the first time, the reports are applied to what stands: what is
   *  there already changes nothing and is said in no event, those a module derives included, but a waiting reason takes
   *  the place of a newer one.
   *  Where another opening of the store commits meanwhile, the whole batch is formed again, a limited number of times
   *  (`commit-conflict` then), which is one more reason for small ones.
   *  Where the question whether a tick has something to do fails (a module's hook throws) the holder remembers it for
   *  a day; one that fails only between two reports of a batch is not remembered, so a later report may name the
   *  present where after single reports it would name that day's end.
   *  The reports of a batch are applied without a pause, in a time that grows with their number and with the number
   *  of contacts: an app that has to stay responsive meanwhile hands in batches of 10 to 25 and
   *  lets its event loop turn between them, which saves most of what one large batch saves */
  reportBatch (reports: readonly DeliveryReport[], when: Millis): Promise<ReportBatchResult>
  /** an arriving envelope, as the app's transport delivered it (non-human,
   *  no actId; idempotent over the document digest) */
  /** `opts.via`: the line the envelope arrived on (engine.ts `receive`) */
  receive (env: unknown, when: Millis, opts?: { via?: Via }): Promise<ReceiveResult>
  /** after every commit: its commitSeq and events, the cue to re-read the views */
  subscribe (listener: CommitListener): () => void
  snapshot (): Promise<HolderSnapshot>
  /** every view from one read of the store, all at one commit (HolderViews): for a caller that needs
   *  several views together */
  views (): Promise<HolderViews>
  /** the shared-connect enactments: open confirmations, documents to resend, held credentials */
  sharedConnect (): Promise<SharedConnectView[]>
  contacts (): Promise<ContactView[]>
  /** by entry id or alias */
  contact (id: string): Promise<ContactView | undefined>
  groups (): Promise<GroupView[]>
  /** the invitations accepted and not yet answered by their inviters: no
   *  group stands for them in `groups()` yet */
  pendingJoins (): Promise<PendingJoinView[]>
  /** who invited whom (Membership RLTP-MT-3400, RLTP-MT-8070): per member
   *  anchor of the group's current members, the member anchors whose signed
   *  invites its canonical admissions enclose, read from the log; several
   *  where two members admitted the same person at once, none for the
   *  founder. An inviter may have left since and is then no entry of
   *  `GroupView.members`. undefined for an unknown group or one without a log */
  groupProvenance (groupId: string): Promise<Record<string, string[]> | undefined>
  profile (): Promise<ProfileView>
  prompts (): Promise<PromptView[]>
  /** the messages accepted and not yet taken over (Message Tasks 4.5),
   *  by display time; event message.received announces each */
  inbox (): Promise<InboxMessageView[]>
  /** by document digest or threadId */
  deliveryStatus (digestOrThreadId: string): Promise<DeliveryStatusView>
  /** the journaled result of the human act `actId` (any of the acts above:
   *  for sendMessage its `message.sent` event with `mid` and `digest`), or
   *  `{ok: false, code: 'unknown-act'}`; a pure read that never runs the
   *  act, never mints a mid, commits nothing. The question an app asks
   *  after a crash or a lock instead of repeating the act blind */
  replay (actId: string, when: Millis): Promise<ReplayResult>
  /** what the holder keeps for transport at `when`, after this opening's
   *  first completed resume (else `{ok: false, code: 'not-resumed'}`) */
  pendingTransport (when: Millis): Promise<TransportView | TransportRefusal>
  /** right before a hand-over: whether this opening's `entry` may go now */
  mayHandOver (entry: TransportEntry, when: Millis): Promise<boolean>
  /** the hand-over: the same check, then `start()` (which starts the
   *  deposit synchronously and says whether it did) inside the holder's
   *  queue; true when both said yes */
  handOver (entry: TransportEntry, when: Millis, start: () => boolean): Promise<boolean>
  /** the login at services, where the holder was built with `login` (experimental): `open(link)` reads and
   *  checks a request a service shows, `cancel(request)` says no to it. An attempt is decided once */
  readonly login?: HolderLogin
  /** the services the person logged into */
  logins (): Promise<LoginView[]>
  /** ends this opening (a lock, the end of a process); resolves once the
   *  operation running at the call has finished: after that the opening
   *  commits nothing more, and the next opening may start */
  close (): Promise<void>
  readonly closed: boolean
}

/** A holder over its ports: `{store, keys, entropy?, log?, access?, retry?, crypto?}`.
 *  The crypto handle (default globalThis.crypto) is resolved and probed
 *  here and also feeds the default entropy; an app that injects one
 *  passes the same handle to seedKeys(seed, crypto). */
export async function createHolder (ports: EnginePorts, opts: HolderOptions = {}): Promise<Holder> {
  return holderOver((m, o) => createEngine(ports, m, o), ports, opts)
}

/** Internal, in no entry point: a holder over a persistence of this library other than the store port
 *  (rows.ts, and the rows test factories of testing.ts). `resumeBudget`, `tickBudget`: another budget of one resume, of one
 *  tick, for tests. */
export async function createHolderOn (persistence: PersistenceOf, ports: Omit<EnginePorts, 'store'>, opts: HolderOptions = {}, engine: Pick<EngineOptions, 'resumeBudget' | 'tickBudget'> = {}): Promise<Holder> {
  return holderOver((m, o) => createEngineOn(persistence, ports, m, { ...o, ...engine }), ports, opts)
}

async function holderOver (engineOf: (modules: HolderModule[], o: EngineOptions) => Promise<Engine>, ports: Omit<EnginePorts, 'store'>, opts: HolderOptions): Promise<Holder> {
  const modules = [identityModule(), trustModule(), encounterModule(), membershipModule(), introductionModule(), messageModule(), ownModule(), sharedConnectModule(), ...(opts.modules ?? [])]
  const check = opts.invariants === true
    ? (before: Readonly<HolderState>, after: Readonly<HolderState>, op: CommitOp) => {
        const v = commitViolations(before, after, op)
        if (v.length) throw new InfraError('invariant-violated', `invariants broken by ${op.kind}: ${v.map((x) => `[${x.invariant}] ${x.detail}`).join('; ')}`, { cause: v })
      }
    : undefined
  // the login's ports are read once, here, before anything is awaited: the gate of the engine and the login's
  // entry get the same transport and the same clock
  const given: unknown = opts.login
  const lp = given === undefined ? undefined : readLoginPorts(given)
  const engine = await engineOf([promptsModule(collectDecisions(modules)), ...modules], { ...(check ? { check } : {}), accessFrom: localAccess, ...(lp ? { gate: loginGateOf(lp) } : {}) })
  // the crypto handle is the one the engine resolved and probed, not a second reading of the ports
  const login = lp === undefined ? undefined : loginEntry(engine, lp, engine.crypto.subtle)
  const read = async () => (await engine.snapshot()).state
  /** a human act: `when` and actId from the options, a missing actId refused by the engine */
  /** a human act: `when` and actId from the options, each read once; a missing actId is refused by the engine */
  /** `ifJoined` as act input, where the caller gave it (bound and journaled with the act) */
  const mark = (o: ContactActOptions | undefined): { ifJoined?: string } => (o?.ifJoined === undefined ? {} : { ifJoined: o.ifJoined })
  const human = (command: string, input: unknown, o: HumanActOptions | undefined) => {
    const when = o?.when as Millis, actId = o?.actId
    return engine.act(command, input, when, actId === undefined ? {} : { actId })
  }
  return Object.freeze({
    act: (command: string, input: unknown, when: Millis, o?: { actId?: string }) => engine.act(command, input, when, o),
    decide: (promptId: string, choice: PromptChoice, o: HumanActOptions) => human(DECIDE, { promptId, choice }, o),
    trust: (contactId: string, o: ContactActOptions) => human(TRUST_COMMANDS.set, { contactId, on: true, ...mark(o) }, o),
    untrust: (contactId: string, o: ContactActOptions) => human(TRUST_COMMANDS.set, { contactId, on: false, ...mark(o) }, o),
    pauseTrust: (contactId: string, paused: boolean, o: ContactActOptions) => human(TRUST_COMMANDS.pause, { contactId, paused, ...mark(o) }, o),
    setClass: (contactId: string, cls: TrustClass, setting: Setting, o: ContactActOptions) => human(TRUST_COMMANDS.setClass, { contactId, cls, setting, ...mark(o) }, o),
    setGroupClass: (contactId: string, groupId: string, setting: Setting, o: ContactActOptions) =>
      human(TRUST_COMMANDS.setGroupClass, { contactId, groupId, setting, ...mark(o) }, o),
    merge: (contactIds: string[], o: HumanActOptions) => human(ENTRY_COMMANDS.merge, { contactIds }, o),
    rename: (contactId: string, name: string | null, o: HumanActOptions) => human(ENTRY_COMMANDS.rename, { contactId, name }, o),
    depart: (contactId: string, o: HumanActOptions & { relationshipId?: string }) =>
      human(ENTRY_COMMANDS.depart, o?.relationshipId === undefined ? { contactId } : { contactId, relationshipId: o.relationshipId }, o),
    recover: (o: { when: Millis }) => engine.act(TRUST_COMMANDS.recover, {}, o?.when as Millis),
    rotateAnchor: (o: HumanActOptions) => human(IDENTITY_COMMANDS.rotate, {}, o),
    setProfile: (content: ProfileContent, o: HumanActOptions) => human(PROFILE_SET, content, o),
    show: (o: HumanActOptions & { name?: string, carrier?: CarrierOffer }) => {
      const carrier = offerInput(o?.carrier)
      return human(ENCOUNTER_COMMANDS.show, { ...(o?.name === undefined ? {} : { name: o.name }), ...(carrier === undefined ? {} : { carrier }) }, o)
    },
    scan: (card: Json, o: HumanActOptions & { name?: string, carrier?: CarrierOffer }) => {
      const carrier = offerInput(o?.carrier)
      return human(ENCOUNTER_COMMANDS.scan, { card, ...(o?.name === undefined ? {} : { name: o.name }), ...(carrier === undefined ? {} : { carrier }) }, o)
    },
    captureSentCard: (card: Json, o: HumanActOptions) => human(ENCOUNTER_COMMANDS.capture, { card }, o),
    counter: (contactId: string, o: HumanActOptions) => human(ENCOUNTER_COMMANDS.counter, { contactId }, o),
    // shared-connect 0.1 (shared-connect-holder.ts)
    sharedConnectShow: (input: Omit<ShowInput, 'carrier'> & { carrier?: CarrierOffer }, o: HumanActOptions) => human(SC_COMMANDS.show, withOffer(input), o),
    sharedConnectPropose: (input: Omit<ProposeInput, 'carrier'> & { carrier?: CarrierOffer }, o: HumanActOptions) => human(SC_COMMANDS.propose, withOffer(input), o),
    sharedConnectReceive: (doc: unknown, sender: string, when: Millis) => engine.act(SC_COMMANDS.receive, { doc, sender } satisfies ReceiveInput, when),
    sharedConnectBack: (input: BackInput, o: HumanActOptions) => human(SC_COMMANDS.back, input, o),
    sharedConnectRename: (id: string, name: string | null, o: HumanActOptions) => human(SC_COMMANDS.rename, { id, name }, o),
    sharedConnectReadBack: (id: string, code: string, when: Millis) => engine.act(SC_COMMANDS.readBack, { id, code } satisfies ReadBackInput, when),
    foundGroup: (g: { name: string, vouchThreshold?: string, listed?: boolean }, o: HumanActOptions) => human(MEMBERSHIP_COMMANDS.found, g, o),
    foundPersonalCommunity: (c: { name: string }, o: HumanActOptions) => human(MEMBERSHIP_COMMANDS.foundPersonal, c, o),
    invite: (groupId: string, contactId: string, o: HumanActOptions) => human(MEMBERSHIP_COMMANDS.invite, { groupId, contactId }, o),
    leaveGroup: (groupId: string, o: HumanActOptions) => human(MEMBERSHIP_COMMANDS.leave, { groupId }, o),
    syncGroups: (o: { when: Millis, groupId?: string }) => engine.act(MEMBERSHIP_COMMANDS.sync, o?.groupId === undefined ? {} : { groupId: o.groupId }, o?.when as Millis),
    vouchFor: (groupId: string, member: string, o: HumanActOptions & { provenance?: 'met' | 'introduced' }) =>
      human(MEMBERSHIP_COMMANDS.vouch, o?.provenance === undefined ? { groupId, member } : { groupId, member, provenance: o.provenance }, o),
    introduce: (requesterId: string, targetId: string, o: HumanActOptions & { label?: string }) =>
      human(INTRODUCTION_COMMANDS.introduce, o?.label === undefined ? { requesterId, targetId } : { requesterId, targetId, label: o.label }, o),
    sendMessage: (contactId: string, text: string, o: HumanActOptions & { replyTo?: string }) =>
      human(MESSAGE_COMMANDS.send, o?.replyTo === undefined ? { contactId, text } : { contactId, text, replyTo: o.replyTo }, o),
    takeMessages: (ids: string[], o: { when: Millis }) => engine.act(MESSAGE_COMMANDS.take, { ids }, o?.when as Millis),
    takeOwn: (pieces: { records?: readonly unknown[], envelopes?: readonly unknown[] }, o: { when: Millis }) => {
      // bound here, piece by piece and before the engine reads the whole: one bad piece is that piece's
      let bound: ReturnType<typeof boundPieces>
      try { bound = boundPieces(pieces) } catch (e) { return Promise.reject(e) }
      return bound === 'own-too-many' ? Promise.resolve({ ok: false as const, code: 'own-too-many' as const }) : engine.act(OWN_COMMANDS.take, bound, o?.when as Millis)
    },
    ownSent: async () => ownSentView(await read()),
    block: (contactId: string, o: ContactActOptions) => human(MESSAGE_COMMANDS.block, { contactId, blocked: true, ...mark(o) }, o),
    unblock: (contactId: string, o: ContactActOptions) => human(MESSAGE_COMMANDS.block, { contactId, blocked: false, ...mark(o) }, o),
    addDevice: (name: string, o: HumanActOptions) => human(IDENTITY_COMMANDS.addDevice, { name }, o),
    revokeDevice: (name: string, o: HumanActOptions) => human(IDENTITY_COMMANDS.revokeDevice, { name }, o),
    deviceKey: async (name: string, contextLabel: string) => deviceKeyOf(await read(), ports.keys, name, contextLabel),
    tick: (when: Millis) => engine.tick(when),
    resume: (when: Millis) => engine.resume(when),
    report: (report: DeliveryReport, when: Millis) => engine.report(report, when),
    reportBatch: (reports: readonly DeliveryReport[], when: Millis) => engine.reportBatch(reports, when),
    receive: (env: unknown, when: Millis, opts?: { via?: Via }) => engine.receive(env, when, opts),
    subscribe: (listener: CommitListener) => engine.subscribe(listener),
    snapshot: async (): Promise<HolderSnapshot> => {
      const s = await engine.snapshot()
      return Object.freeze({ commitSeq: s.commitSeq, state: toOpaque(s.state) })
    },
    views: async (): Promise<HolderViews> => viewsAt((await engine.snapshot()).state, engine.crypto.subtle),
    sharedConnect: async () => sharedConnectView(await read()),
    contacts: async () => contactsView(await read()),
    contact: async (id: string) => contactView(await read(), id),
    groups: async () => groupsView(await read()),
    pendingJoins: async () => pendingJoinsView(await read()),
    groupProvenance: async (groupId: string) => {
      const s = await read()
      const g = typeof groupId === 'string' && Object.hasOwn(s.groups, groupId) ? s.groups[groupId] : undefined
      // the engine resolved and probed this handle at creation
      return g ? (await provenanceOf(g, engine.crypto.subtle)) ?? undefined : undefined
    },
    profile: async () => profileView(await read()),
    prompts: async () => promptsView(await read()),
    inbox: async () => inboxView(await read()),
    deliveryStatus: async (x: string) => { const s = await read(); return deliveryStatusView(s, x, deliveryIndexOf(s)) },
    replay: (actId: string, when: Millis) => engine.replay(actId, when),
    pendingTransport: (when: Millis) => engine.pendingTransport(when),
    mayHandOver: (entry: TransportEntry, when: Millis) => engine.mayHandOver(entry, when),
    handOver: (entry: TransportEntry, when: Millis, start: () => boolean) => engine.handOver(entry, when, start),
    ...(login ? { login } : {}),
    logins: async () => loginsView(await read()),
    close: () => engine.close(),
    get closed () { return engine.closed },
  })
}
